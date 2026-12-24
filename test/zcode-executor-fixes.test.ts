import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createCompositeExecutor } from "../src/adapters/executors/composite-executor.ts";
import { executePowlWithTokenReplay, type PowlNode } from "../src/powl-ocel-orchestrator.ts";
import { createZcodeAgentExecutor, type ZcodeExecutorOptions } from "../src/adapters/zcode-executor.ts";

describe("zcode-cli structural fixes (Chicago zero-mock)", () => {
  test("CompositeExecutor serializes concurrent cmd transitions sharing the same cwd", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "zcode-lock-"));
    const traceFile = join(tmp, "trace.log");
    const script = (name: string) =>
      `const fs=require('fs'); fs.appendFileSync(${JSON.stringify(traceFile)}, '${name}:start\\n'); setTimeout(()=>{ fs.appendFileSync(${JSON.stringify(traceFile)}, '${name}:end\\n'); }, 80);`;

    const powl: PowlNode = {
      kind: "partial_order",
      id: "same-cwd-lock-test",
      children: [
        { kind: "activity", id: "a", label: "Writer A", objectType: "Artifact" },
        { kind: "activity", id: "b", label: "Writer B", objectType: "Artifact" }
      ],
      order: []
    };

    try {
      const exec = createCompositeExecutor({
        executors: {
          a: { kind: "cmd", cwd: tmp, command: ["node", "-e", script("A")] },
          b: { kind: "cmd", cwd: tmp, command: ["node", "-e", script("B")] }
        }
      });
      const run = await executePowlWithTokenReplay(powl, exec);
      expect(run.replay.fitness).toBe(1);

      const lines = readFileSync(traceFile, "utf8").trim().split("\n");
      expect(lines.length).toBe(4);
      // Strict non-overlap: either A finishes before B starts, or B finishes before A starts
      const nonOverlapping =
        (lines[0] === "A:start" && lines[1] === "A:end" && lines[2] === "B:start" && lines[3] === "B:end") ||
        (lines[0] === "B:start" && lines[1] === "B:end" && lines[2] === "A:start" && lines[3] === "A:end");
      expect(nonOverlapping).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    // Transport budget 30s (witnessed 2026-12-12: under the coordinator's
    // concurrent multi-file suite these two serialized node spawns starved
    // past the 5s default — a timeout, not a serialization verdict; alone the
    // file runs in ~7s total). The falsifier is the strict non-overlap pair
    // assertion above: complete serialization still finishes far inside this
    // budget and FAILS on the ordering assertion, so the wider window only
    // removes false transport kills, never false admits.
  }, 30_000);

  test("CompositeExecutor does not serialize transitions across distinct workspace dirs (mutex is per-cwd)", async () => {
    const root = mkdtempSync(join(tmpdir(), "zcode-multiws-"));
    const wsA = join(root, "ws-a");
    const wsB = join(root, "ws-b");
    const traceFile = join(root, "trace.ndjson");
    mkdirSync(wsA, { recursive: true });
    mkdirSync(wsB, { recursive: true });
    const script = (name: string) =>
      `const fs=require('fs');` +
      `fs.appendFileSync(${JSON.stringify(traceFile)}, JSON.stringify({id:'${name}',ev:'start',t:Date.now()})+'\\n');` +
      // 1200ms hold: same measured law as autonomic-swarm's peak-WIP test —
      // child boot spread under fleet load exceeded the former 160ms window
      // and produced false serialization verdicts (wave-3 flake). A 250ms
      // critical section carries the identical false-overlap hazard when the
      // coordinator runs its Phase C suite concurrently; 1200ms dwarfs
      // realistic boot jitter while the >0ms overlap assertion still refuses
      // any workspace-global mutex.
      `setTimeout(()=>{ fs.appendFileSync(${JSON.stringify(traceFile)}, JSON.stringify({id:'${name}',ev:'end',t:Date.now()})+'\\n'); }, 1200);`;

    const powl: PowlNode = {
      kind: "partial_order",
      id: "distinct-cwd-parallel",
      children: [
        { kind: "activity", id: "a", label: "Writer A", objectType: "Artifact" },
        { kind: "activity", id: "b", label: "Writer B", objectType: "Artifact" }
      ],
      order: []
    };

    try {
      const exec = createCompositeExecutor({
        executors: {
          a: { kind: "cmd", cwd: wsA, command: ["node", "-e", script("A")] },
          b: { kind: "cmd", cwd: wsB, command: ["node", "-e", script("B")] }
        }
      });
      const run = await executePowlWithTokenReplay(powl, exec, { initialWip: 2, maxWip: 2 });
      expect(run.replay.fitness).toBe(1);

      const events = readFileSync(traceFile, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { id: string; ev: string; t: number });
      expect(events).toHaveLength(4);
      const tOf = (id: string, ev: string): number => {
        const hit = events.find((e) => e.id === id && e.ev === ev);
        if (!hit) throw new Error(`missing ${id}:${ev} in trace`);
        return hit.t;
      };
      // Genuine concurrency: the two critical sections overlap in wall time.
      // A workspace-global mutex would force overlapMs <= 0.
      const overlapMs =
        Math.min(tOf("A", "end"), tOf("B", "end")) - Math.max(tOf("A", "start"), tOf("B", "start"));
      expect(overlapMs).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    // Transport budget 60s (witnessed 2026-12-12: the former 15s budget was
    // killed at 15.8s by the coordinator's concurrent multi-file suite, while
    // the same test runs in ~1.8s in isolation — a transport starvation, not
    // a concurrency verdict). Same measured law as autonomic-swarm's 12-spawn
    // peak-WIP test. The falsifier is the overlapMs > 0 assertion above: a
    // workspace-global mutex forces overlapMs <= 0 and FAILS regardless of
    // the window, so the budget only removes false transport kills.
  }, 60_000);

  test("ZcodeAgentExecutor auto-resumes exactly once on error_max_turns: the resumed invocation carries the captured sessionId and the fixed continuation prompt, and its outcome is the returned one", async () => {
    const ws = mkdtempSync(join(tmpdir(), "zcode-resume-"));
    const argvLog = join(ws, "argv.ndjson");
    // Real child process (zero mocks): logs its argv per invocation, then
    // fails with the runtime's max-turns signature UNLESS resumed — in which
    // case it exits 0, proving the loop surfaced the RESUME run's outcome.
    const resumeShim = join(ws, "resume-shim.mjs");
    writeFileSync(
      resumeShim,
      [
        "import { appendFileSync } from 'node:fs';",
        `appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
        "if (process.argv.includes('--resume')) { process.exit(0); }",
        "console.log(JSON.stringify({ type: 'system', sessionId: 'sess_resume_probe' }));",
        "console.error('Reached maximum number of turns (2).');",
        "process.exit(1);"
      ].join("\n")
    );

    try {
      const exec = createZcodeAgentExecutor({
        workspaceDir: ws,
        runtimeBin: "node",
        zcodeBin: resumeShim,
        maxTurns: 2
      });
      const outcome = await exec({
        id: "resume_1",
        activityId: "resume_1",
        label: "resume probe",
        silent: false,
        objectType: "Artifact"
      });

      const invocations = readFileSync(argvLog, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as string[]);
      // Default continuation budget is 1: exactly initial + one resume, never
      // an unbounded retry storm against a permanently maxed-out agent.
      expect(invocations).toHaveLength(2);
      expect(invocations[0]!.includes("--resume")).toBe(false);

      expect(outcome.ok).toBe(true);
      expect(outcome.exitCode).toBe(0);
      expect(outcome.detail).toBe("zcode-agent-ok");

      const resumeArgs = invocations[1]!;
      expect(resumeArgs[0]).toBe("--cwd");
      expect(resumeArgs[1]).toBe(ws);
      expect(resumeArgs.includes("--resume")).toBe(true);
      const resumeIdx = resumeArgs.indexOf("--resume");
      expect(resumeArgs[resumeIdx + 1]).toBe("sess_resume_probe");
      const promptIdx = resumeArgs.indexOf("-p");
      // The resume carries the fixed repair instruction, not the original
      // work-order prompt — a resumed agent that re-reads its old brief would
      // deterministically hit the same turn ceiling again.
      expect(resumeArgs[promptIdx + 1]!.startsWith("Continue from where you left off")).toBe(true);
      expect(resumeArgs[promptIdx + 1]).not.toContain("resume probe");
      // Full-flag resume shape: the loop never silently downgrades to
      // minimalFlags for continuations (mode/output-format/max-turns kept).
      expect(resumeArgs.includes("--mode")).toBe(true);
      expect(resumeArgs.includes("yolo")).toBe(true);
      expect(resumeArgs.includes("--output-format")).toBe(true);
      expect(resumeArgs.includes("stream-json")).toBe(true);
      expect(resumeArgs.includes("--max-turns")).toBe(true);
      expect(resumeArgs[resumeArgs.indexOf("--max-turns") + 1]).toBe("2");
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  }, 15_000);

  test("ZcodeAgentExecutor resume guards are real: finite budget, sessionId requirement, max-turns-only trigger, minimalFlags suppression", async () => {
    const root = mkdtempSync(join(tmpdir(), "zcode-resume-guards-"));

    // Shared always-failing shim: logs argv, emits a sessionId, fails with the
    // max-turns signature every time — the budget probe subject.
    const alwaysFailShim = join(root, "always-fail.mjs");
    const mkArgvLog = (name: string) => join(root, `${name}.ndjson`);
    writeFileSync(
      alwaysFailShim,
      [
        "import { appendFileSync } from 'node:fs';",
        `const log = process.env.A16_ARGV_LOG;`,
        `appendFileSync(log, JSON.stringify(process.argv.slice(2)) + '\\n');`,
        "console.log(JSON.stringify({ type: 'system', sessionId: 'sess_guard_probe' }));",
        "console.error('Reached maximum number of turns (2).');",
        "process.exit(1);"
      ].join("\n")
    );
    // No-session shim: same failure signature but never emits a sessionId.
    const noSessionShim = join(root, "no-session.mjs");
    const noSessionLog = mkArgvLog("no-session");
    writeFileSync(
      noSessionShim,
      [
        "import { appendFileSync } from 'node:fs';",
        `appendFileSync(${JSON.stringify(noSessionLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
        "console.error('Reached maximum number of turns (2).');",
        "process.exit(1);"
      ].join("\n")
    );
    // Plain-failure shim: exit 1 with an ordinary error plus a sessionId —
    // proves resume is max-turns-conditional, not any-failure-conditional.
    const plainFailShim = join(root, "plain-fail.mjs");
    const plainFailLog = mkArgvLog("plain-fail");
    writeFileSync(
      plainFailShim,
      [
        "import { appendFileSync } from 'node:fs';",
        `appendFileSync(${JSON.stringify(plainFailLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
        "console.log(JSON.stringify({ type: 'system', sessionId: 'sess_guard_probe' }));",
        "console.error('boom: ordinary non-max-turns failure');",
        "process.exit(1);"
      ].join("\n")
    );
    // Minimal-flags shim: same max-turns failure; argv OVERWRITTEN per run so
    // the surviving log is the exact invocation shape of the single run.
    const minimalShim = join(root, "minimal-fail.mjs");
    const minimalLog = mkArgvLog("minimal");
    writeFileSync(
      minimalShim,
      [
        "import { writeFileSync } from 'node:fs';",
        `writeFileSync(${JSON.stringify(minimalLog)}, JSON.stringify(process.argv.slice(2)));`,
        "console.log(JSON.stringify({ type: 'system', sessionId: 'sess_guard_probe' }));",
        "console.error('Reached maximum number of turns (2).');",
        "process.exit(1);"
      ].join("\n")
    );

    const runProbe = async (shim: string, argvLog: string, extra: Record<string, unknown> = {}) => {
      const exec = createZcodeAgentExecutor({
        workspaceDir: root,
        runtimeBin: "node",
        zcodeBin: shim,
        maxTurns: 2,
        env: { A16_ARGV_LOG: argvLog },
        ...extra
      });
      return exec({
        id: "guard_probe",
        activityId: "guard_probe",
        label: "resume guard probe",
        silent: false,
        objectType: "Artifact"
      });
    };
    const invocationsOf = (argvLog: string): string[][] =>
      readFileSync(argvLog, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as string[]);

    try {
      // (1) Default budget with a permanently failing lane: initial + exactly
      // one resume, then the loop gives up — budget finite, storm impossible.
      const budgetLog = mkArgvLog("budget");
      const budgetOutcome = await runProbe(alwaysFailShim, budgetLog);
      expect(invocationsOf(budgetLog)).toHaveLength(2);
      expect(budgetOutcome.ok).toBe(false);
      expect(budgetOutcome.exitCode).toBe(1);
      expect(budgetOutcome.detail).toContain("Reached maximum number of turns");

      // (2) maxContinuations: 0 disables resume entirely: a single invocation,
      // no --resume anywhere.
      const zeroBudgetLog = mkArgvLog("zero-budget");
      await runProbe(alwaysFailShim, zeroBudgetLog, { maxContinuations: 0 });
      const zeroBudgetInvocations = invocationsOf(zeroBudgetLog);
      expect(zeroBudgetInvocations).toHaveLength(1);
      expect(zeroBudgetInvocations[0]!.includes("--resume")).toBe(false);

      // (3) No sessionId captured -> no resume: there is nothing to resume
      // INTO, and the loop must not fabricate a fresh session as a substitute.
      await runProbe(noSessionShim, noSessionLog);
      expect(invocationsOf(noSessionLog)).toHaveLength(1);

      // (4) Ordinary failure with a live sessionId -> no resume: the
      // continuation is a max-turns repair, not a blanket error retrier.
      await runProbe(plainFailShim, plainFailLog);
      expect(invocationsOf(plainFailLog)).toHaveLength(1);

      // (5) minimalFlags: true suppresses resume even on a max-turns failure:
      // the strictly-two-argument invocation shape is a transport contract,
      // and a continuation would violate it.
      await runProbe(minimalShim, minimalLog, { minimalFlags: true });
      const minimalInvocations = invocationsOf(minimalLog);
      expect(minimalInvocations).toHaveLength(1);
      expect(minimalInvocations[0]).toHaveLength(2);
      expect(minimalInvocations[0]![0]).toBe("-p");
      expect(minimalInvocations[0]![1]).toContain("guard_probe");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
});
