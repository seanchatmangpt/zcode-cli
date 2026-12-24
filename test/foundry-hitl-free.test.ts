import { describe, expect, mock, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  checkChatman5Structural,
  checkReceiptIntegrity,
} from "../scripts/validate-receipts.ts";
import { createZcodeAgentExecutor } from "../src/adapters/zcode-executor.ts";

function initTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "zcode-hitl-free-"));
  writeFileSync(join(dir, "state.txt"), "broken\n");
  const gitOpts = { cwd: dir, timeout: 15_000 };
  execFileSync("git", ["init"], gitOpts);
  execFileSync("git", ["config", "user.email", "foundry@local"], gitOpts);
  execFileSync("git", ["config", "user.name", "Foundry"], gitOpts);
  execFileSync("git", ["add", "-A"], gitOpts);
  execFileSync("git", ["commit", "-m", "initial"], gitOpts);
  return dir;
}

describe("HITL-free foundry loop (Chicago zero-mock)", () => {
  test("zcode foundry --dry-run CLI subprocess runs cleanly on a real repo", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      // Honest standing: dry-run sandbox is PARTIAL_ALIVE (exit 2, never fake ALIVE exit 0).
      expect(r.status).toBe(2);
      const parsed = JSON.parse(r.stdout) as { mode: string; repos: Array<{ aggregateStanding: string }> };
      expect(parsed.mode).toBe("dry-run");
      expect(parsed.repos[0]?.aggregateStanding).toBe("PARTIAL_ALIVE");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("ERRC RAISE (Fix-20-ValidateReceipts): rejects malformed replay.commands and non-enum standing values", () => {
    const baseReceipt = {
      identity: {
        subject: "WO-20",
        repo: "zcode-cli",
        subject_sha: "a".repeat(40),
        base_sha: "b".repeat(40),
      },
      authority: {
        ceiling: "CONSTRUCT",
        grant: "lease-1",
        actor: "foundry",
      },
      consequence: {
        commits: [],
        files_changed: ["scripts/validate-receipts.ts"],
        remote_effects: [],
      },
      replay: {
        commands: [{ cmd: "bun test", exit: 0 }],
      },
      standing: {
        value: "ALIVE",
        derived_from: "bun test @ aaaa",
      },
    };

    // Valid baseline passes both structural and integrity checks
    expect(checkChatman5Structural(baseReceipt)).toEqual([]);
    expect(
      checkReceiptIntegrity("synthetic.json", {
        raw: JSON.stringify(baseReceipt),
        shaExists: () => true,
      }),
    ).toEqual([]);

    // 1. Non-enum standing value rejected by checkChatman5Structural
    const badStanding = {
      ...baseReceipt,
      standing: { value: "MOSTLY_FINE", derived_from: "bun test" },
    };
    const standingErrs = checkChatman5Structural(badStanding);
    expect(standingErrs.some((e) => e.includes("standing.value") && e.includes("MOSTLY_FINE"))).toBe(true);

    // 2. Non-record entry in replay.commands rejected by both structural and integrity checks
    const nonRecordCmd = {
      ...baseReceipt,
      replay: { commands: ["bun test"] },
    };
    expect(
      checkChatman5Structural(nonRecordCmd).some((e) => e.includes("replay.commands[0]: must be an object")),
    ).toBe(true);
    const nonRecordFindings = checkReceiptIntegrity("synthetic.json", {
      raw: JSON.stringify(nonRecordCmd),
      shaExists: () => true,
    });
    expect(nonRecordFindings.some((f) => f.rule === "MALFORMED_REPLAY_COMMAND")).toBe(true);

    // 3. Non-integer exit (e.g. string "0" or float 0.5) and empty cmd rejected by both checks
    const badExitCmd = {
      ...baseReceipt,
      replay: { commands: [{ cmd: "", exit: "0" }] },
    };
    const badExitErrs = checkChatman5Structural(badExitCmd);
    expect(badExitErrs.some((e) => e.includes("replay.commands[0].cmd"))).toBe(true);
    expect(badExitErrs.some((e) => e.includes("replay.commands[0].exit"))).toBe(true);
    const badExitFindings = checkReceiptIntegrity("synthetic.json", {
      raw: JSON.stringify(badExitCmd),
      shaExists: () => true,
    });
    expect(badExitFindings.filter((f) => f.rule === "MALFORMED_REPLAY_COMMAND").length).toBe(2);
  });

  test("G06-G12 default foundry candidates.jsonl includes valid targetFile scope for --live mode", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      const autoCandidatesPath = join(repo, ".sjira", "foundry-out", "candidates.jsonl");
      expect(existsSync(autoCandidatesPath)).toBe(true);
      const row = JSON.parse(readFileSync(autoCandidatesPath, "utf8").trim()) as {
        id: string;
        targetFile?: string;
      };
      expect(typeof row.targetFile).toBe("string");
      expect(row.targetFile!.length).toBeGreaterThan(0);
      expect(row.targetFile).toBe("state.txt");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);
});

describe("A12 audit: foundry flag parsing + zcode-executor backpressure/timeout (real subprocesses)", () => {
  test("fail-closed: unknown foundry flag is refused, never silently dropped", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--no-autocommit", "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      // Pre-fix this typo was silently dropped and the dry-run ran to
      // completion (stdout summary, empty stderr); refusal must preempt it.
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: unknown flag: --no-autocommit");
      expect(r.stdout).toBe("");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("zcode-executor timeout: real SIGTERM kill yields exitCode 124 + transportBackpressure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-timeout-"));
    try {
      // Real long-lived child: stays alive until the executor's stall timer
      // SIGTERMs it (node has no default SIGTERM handler, so it dies).
      const sleeper = join(dir, "sleeper.js");
      writeFileSync(sleeper, "setTimeout(() => {}, 30000);\n");
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: sleeper,
        runtimeBin: "node",
        timeoutMs: 300,
        maxTurns: 1
      });
      const outcome = await exec({ id: "t-timeout", label: "timeout probe", silent: false, objectType: "WorkOrder" });
      expect(outcome.ok).toBe(false);
      expect(outcome.exitCode).toBe(124);
      expect(outcome.transportBackpressure).toBe(true);
      expect(outcome.errorSignature).toBe("t-timeout:transport_backpressure");
      expect(outcome.detail).toBe("zcode-agent-timeout");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor backpressure classification on real nonzero exits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-bp-"));
    try {
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "child.js"),
        runtimeBin: "node",
        maxTurns: 1
      });
      const t = { id: "t-bp", label: "bp probe", silent: false, objectType: "WorkOrder" };

      // Transport-flavored failure (rate-limit signature on stderr) -> AIMD re-queue signal.
      writeFileSync(join(dir, "child.js"), "console.error('ProviderBusinessError rate_limit_error 429'); process.exit(3);\n");
      const bp = await exec(t);
      expect(bp.ok).toBe(false);
      expect(bp.exitCode).toBe(3);
      expect(bp.transportBackpressure).toBe(true);
      expect(bp.errorSignature).toBe("t-bp:transport_backpressure");

      // Plain non-transport failure -> no backpressure signal, no signature.
      writeFileSync(join(dir, "child.js"), "console.error('plain compile failure'); process.exit(3);\n");
      const ctrl = await exec(t);
      expect(ctrl.ok).toBe(false);
      expect(ctrl.exitCode).toBe(3);
      expect(ctrl.transportBackpressure).toBeFalsy();
      expect(ctrl.errorSignature).toBeUndefined();

      // Context-gating boundary (A12): a file:line citation of a transport-looking
      // code must NOT classify as backpressure — that is the exact false-positive
      // the classifier exists to prevent (a real work failure routed into the
      // AIMD re-queue instead of court remediation).
      writeFileSync(join(dir, "child.js"), "console.error('compile failed at src/foo.ts:429:7'); process.exit(3);\n");
      const fileLine = await exec(t);
      expect(fileLine.ok).toBe(false);
      expect(fileLine.exitCode).toBe(3);
      expect(fileLine.transportBackpressure).toBeFalsy();
      expect(fileLine.errorSignature).toBeUndefined();

      // Paren-citation boundary (A12, falsified 2026-12-14): the unconditional
      // `(1302)` arm classified MSVC-style `file(line)` work failures as
      // transport backpressure; only the square-bracketed `[1302]` provider
      // convention stays unconditional. A paren citation is a work event.
      writeFileSync(
        join(dir, "child.js"),
        "console.error('fatal error at src/foo.cpp(1302): undefined symbol'); process.exit(3);\n"
      );
      const parenCite = await exec(t);
      expect(parenCite.ok).toBe(false);
      expect(parenCite.exitCode).toBe(3);
      expect(parenCite.transportBackpressure).toBeFalsy();
      expect(parenCite.errorSignature).toBeUndefined();

      // Anti-vacuity twin: genuine paren-form transport WITH context still
      // classifies (keyword within 8 non-word chars) — the fix removed the
      // collision, not the convention's coverage.
      writeFileSync(join(dir, "child.js"), "console.error('provider error (1302) during stream'); process.exit(3);\n");
      const parenCtx = await exec(t);
      expect(parenCtx.ok).toBe(false);
      expect(parenCtx.transportBackpressure).toBe(true);
      expect(parenCtx.errorSignature).toBe("t-bp:transport_backpressure");

      // The square-bracketed `[1302]` provider convention stays UNCONDITIONAL
      // (witnessed rate-kill signature; no syntax collision with diagnostics).
      writeFileSync(join(dir, "child.js"), "console.error('[1302] rate-kill on agent07'); process.exit(3);\n");
      const bracket = await exec(t);
      expect(bracket.ok).toBe(false);
      expect(bracket.transportBackpressure).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor spawn failure (ENOENT/EACCES) is a local refusal, never transport backpressure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-spawnerr-"));
    try {
      let exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "unused.js"),
        runtimeBin: "definitely-missing-a12-runtime",
        maxTurns: 1
      });
      const t = { id: "t-spawnerr", label: "spawn-error probe", silent: false, objectType: "WorkOrder" };

      // A12 falsifier (2026-12-18): spawn failure is a LOCAL misconfiguration
      // (missing runtime binary, bad permissions), not a transport event. If it
      // ever classified as transportBackpressure, the AIMD re-queue would retry
      // forever against a binary that cannot exist — backpressure machinery
      // inverted into an infinite loop. The promise must also RESOLVE (an
      // unhandled 'error' event or an unset promise would stall the foundry
      // loop without any receipt-bearing outcome).
      const enoent = await exec(t);
      expect(enoent.ok).toBe(false);
      expect(enoent.exitCode).toBe(2);
      expect(enoent.transportBackpressure).toBeFalsy();
      expect(enoent.errorSignature).toBeUndefined();
      // Diagnostic preserved on the outcome (証: no silent error swallowing).
      expect(enoent.detail).toContain("spawn failed");

      // EACCES boundary: the binary EXISTS but is not executable — same local
      // refusal class, same fail-closed shape.
      const notExec = join(dir, "not-executable.js");
      writeFileSync(notExec, "process.exit(0);\n");
      chmodSync(notExec, 0o644);
      exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "unused.js"),
        runtimeBin: notExec,
        maxTurns: 1
      });
      const eacces = await exec(t);
      expect(eacces.ok).toBe(false);
      expect(eacces.exitCode).toBe(2);
      expect(eacces.transportBackpressure).toBeFalsy();
      expect(eacces.errorSignature).toBeUndefined();
      expect(eacces.detail).toContain("spawn failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor: child that exits before the stall timer is never misclassified as timeout backpressure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-exited-"));
    const errSpy = mock((_fmt?: unknown) => {});
    const origErr = console.error;
    console.error = errSpy;
    try {
      // Real orphaned-pipe scenario: the child exits 0 at ~400ms but a
      // grandchild inheriting the stdout write end keeps `close` from firing, so
      // the run force-finishes via the drain guard. Pre-fix falsifier
      // (witnessed): the stall timer (600ms) fired on the ALREADY-EXITED child,
      // set timedOut, and the drain guard then classified the successful run as
      // exit 124 + transportBackpressure — a false transport event feeding the
      // AIMD re-queue against a transport event that never happened.
      const child = join(dir, "child.js");
      writeFileSync(
        child,
        [
          "const { spawn } = require('node:child_process');",
          "spawn(process.execPath, ['-e', 'setTimeout(() => { console.log(\\'late-grandchild\\'); }, 3000)'], { stdio: ['ignore', 'inherit', 'inherit'] }).unref();",
          "setTimeout(() => process.exit(0), 400);"
        ].join("\n") + "\n"
      );
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: child,
        runtimeBin: "node",
        timeoutMs: 600,
        maxTurns: 1
      });
      const outcome = await exec({ id: "t-exited", label: "exited-before-timeout probe", silent: false, objectType: "WorkOrder" });
      expect(outcome.ok).toBe(true);
      expect(outcome.exitCode).toBe(0);
      expect(outcome.transportBackpressure).toBeFalsy();
      expect(outcome.detail).toBe("zcode-agent-ok");
      // The grandchild writes into the (already ended) log stream after the
      // drain guard finished the run: that is post-finish data intentionally
      // dropped, not lost telemetry — no spurious "telemetry degraded"
      // disclosure on a normally-completed transition.
      await new Promise((r) => setTimeout(r, 3400));
      const warnings = errSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((s) => s.includes("telemetry degraded"));
      expect(warnings.length).toBe(0);
    } finally {
      console.error = origErr;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor stall-vs-exit callback inversion (node host): natural exit 0 within the deadline is never misclassified as 124 backpressure", () => {
    // A12 audit falsifier (witnessed 2026-12-14, node parent): the child
    // self-exits 0 at ~50ms — well within the 150ms stall cap — but the
    // harness blocks its loop across the deadline, and node (libuv) runs the
    // timers phase before poll on unblock, ordering the stall callback BEFORE
    // the pending exit callback (measured: timer@527 | exit@544). Pre-fix, the
    // real module then reported {ok:false, exitCode:124,
    // transportBackpressure:true, detail:"zcode-agent-timeout"} for a run that
    // completed successfully — a transport event that never happened, feeding
    // the AIMD re-queue. bun (this test host) delivers exit before due timers
    // (measured: exit@507 | timer@509), so the inversion only reproduces under
    // the production host (node, as bin/zcode.js runs) — the witness therefore
    // executes the real module in a real node subprocess (zero mocks).
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-inversion-"));
    try {
      const child = join(dir, "child.js");
      writeFileSync(child, "setTimeout(() => { console.log('DONE'); process.exit(0); }, 50);\n");
      const harness = join(dir, "harness.mts");
      writeFileSync(
        harness,
        [
          `import { createZcodeAgentExecutor } from ${JSON.stringify(resolve(import.meta.dir, "../src/adapters/zcode-executor.ts"))};`,
      `const exec = createZcodeAgentExecutor({`,
      `  workspaceDir: ${JSON.stringify(dir)},`,
      `  zcodeBin: ${JSON.stringify(child)},`,
      `  runtimeBin: "node",`,
      // Calibration law (A12 2026-12-18): the child must beat the stall cap by a
      // margin exceeding node startup jitter under concurrent lane load — at
      // cap=150 the observed ~100ms headroom was consumed by startup latency
      // (witnessed: full-suite run SIGTERMed the child mid-startup, a TRUE
      // timeout misread by this pin as the misclassification it guards). The
      // busy-wait must still cross the deadline so the stall callback fires
      // while blocked — that ordering is the whole subject of the pin.
      `  timeoutMs: 1000,`,
      `  maxTurns: 1`,
      `});`,
      `const p = exec({ id: "t-inversion", label: "stall-vs-exit inversion probe", silent: false, objectType: "WorkOrder" });`,
      `// Block the loop across the 1000ms deadline: the child exits at ~50ms;`,
      `// on unblock node orders the due stall timer before the pending exit.`,
      `const busyUntil = Date.now() + 1500;`,
      `while (Date.now() < busyUntil) {}`,
          `const outcome = await p;`,
          `console.log("OUTCOME " + JSON.stringify(outcome));`
        ].join("\n") + "\n"
      );
      const r = spawnSync("node", ["--experimental-strip-types", harness], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.stderr).not.toContain("Error");
      const outcomeLine = r.stdout
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.startsWith("OUTCOME "));
      expect(outcomeLine).toBeDefined();
      const outcome = JSON.parse(outcomeLine!.slice("OUTCOME ".length)) as {
        ok: boolean;
        exitCode: number;
        transportBackpressure: boolean;
      };
      // The child completed successfully (exit 0 at ~50ms << 150ms cap): the
      // delivered natural exit code 0 is decisive, whatever order the stall
      // and exit callbacks ran in.
      expect(outcome.ok).toBe(true);
      expect(outcome.exitCode).toBe(0);
      expect(outcome.transportBackpressure).toBeFalsy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  test("fail-closed receipt: non-string workflow id must not crash `zcode run` without a receipt", () => {
    // Pre-fix falsifier (witnessed 2026-12-08): {"id": 123} reached
    // `(doc.id || "workflow").replace(...)` at src/run-cli.ts:106 — outside the
    // fail-closed guard — and the uncaught TypeError exited 1 with NO
    // run_receipt.json, violating the receipt contract at run-cli.ts:109-113.
    const dir = mkdtempSync(join(tmpdir(), "zcode-hitl-free-id-"));
    const outDir = join(dir, "out");
    try {
      // Valid powl (tau = silent transition, no executor invocation) is required
      // to pass JSON.parse + validatePowlTree and reach the unguarded dirId line.
      writeFileSync(join(dir, "wf.json"), `{"id": 123, "powl": {"kind": "tau", "id": "t1"}}\n`);
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "run", join(dir, "wf.json"), "--out-dir", outDir], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      // Fail-closed contract: the CLI must produce a receipt, not die without one.
      expect(r.stderr).not.toContain("TypeError");
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout) as { schema: string; standing: string; outDir: string };
      expect(parsed.schema).toBe("zcode.powl.run_receipt/1");
      expect(parsed.standing).toBe("ALIVE");
      const receiptPath = join(outDir, "run_receipt.json");
      expect(existsSync(receiptPath)).toBe(true);
      const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as { standing: string };
      expect(receipt.standing).toBe("ALIVE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: dot-segment workflow id ('..' / '.') cannot traverse out of .sjira/run-out", () => {
    // A12 audit falsifier (witnessed 2026-12-14): the character sanitizer keeps
    // dot segments (only legal chars), so id ".." resolved run-out/.. -> .sjira/
    // and wrote run_receipt.json OUTSIDE .sjira/run-out (two such runs silently
    // overwrite each other's receipts), while "." aliased run-out itself. Both
    // must fall back to the neutral "workflow" directory.
    const dir = mkdtempSync(join(tmpdir(), "zcode-run-a12-dotseg-"));
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const cases = [
        { id: "..", file: "wf-dotdot.json" },
        { id: ".", file: "wf-dot.json" }
      ];
      for (const c of cases) {
        writeFileSync(join(dir, c.file), `{"id": "${c.id}", "powl": {"kind": "tau", "id": "t1"}}\n`);
        const r = spawnSync("bun", [binPath, "run", join(dir, c.file)], {
          cwd: dir,
          encoding: "utf8",
          timeout: 15_000
        });
        expect(r.status).toBe(0);
        // Receipt must land INSIDE run-out/<dirId>/, never at .sjira/ or the
        // run-out root (the traversal/collision classes).
        expect(existsSync(join(dir, ".sjira", "run_receipt.json"))).toBe(false);
        expect(existsSync(join(dir, ".sjira", "run-out", "run_receipt.json"))).toBe(false);
        expect(existsSync(join(dir, ".sjira", "run-out", "workflow", "run_receipt.json"))).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: unreadable zcode-cli.toml is refused by --all, never crashed un-receipted", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zcode-foundry-a12-toml-"));
    const repo = initTempGitRepo();
    try {
      // A directory named zcode-cli.toml passes existsSync but throws EISDIR on
      // readFileSync (witnessed 2026-12-08 crash at foundry-cli.ts:30 via the
      // --all path: raw stack trace, no summary JSON, no receipt).
      mkdirSync(join(scratch, "zcode-cli.toml"));
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--all", "--dry-run"], {
        cwd: scratch,
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: cannot read zcode-cli.toml for --all");
      expect(r.stdout).toBe("");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("zcode-executor receipt survives unwritable transition log (fail-loud, not fail-dead)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-log-"));
    const logDir = join(dir, "logs");
    mkdirSync(logDir);
    chmodSync(logDir, 0o555); // read-only dir: real EACCES on the async log open
    const errSpy = mock((_fmt?: unknown) => {});
    const origErr = console.error;
    console.error = errSpy;
    try {
      writeFileSync(join(dir, "child.js"), "console.log('ok stdout'); process.exit(0);\n");
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "child.js"),
        runtimeBin: "node",
        logDir,
        maxTurns: 1
      });
      // Pre-fix under node the unhandled stream 'error' crashed rc=1 with the
      // outcome never landing; the receipt contract must survive log loss.
      const t = { id: "t-logloss", label: "log-loss probe", silent: false, objectType: "WorkOrder" };
      const outcome = await exec(t);
      expect(outcome.ok).toBe(true);
      expect(outcome.exitCode).toBe(0);
      expect(outcome.detail).toBe("zcode-agent-ok");
      // Fail-loud contract: the telemetry loss is disclosed on stderr exactly once.
      expect(errSpy.mock.calls.length).toBe(1);
      expect(String(errSpy.mock.calls[0]?.[0])).toContain("telemetry degraded");
    } finally {
      console.error = origErr;
      chmodSync(logDir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor transition log captures child output on the happy path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-logok-"));
    const logDir = join(dir, "logs");
    try {
      writeFileSync(join(dir, "child.js"), "console.log('marker-ok'); process.exit(0);\n");
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "child.js"),
        runtimeBin: "node",
        logDir,
        maxTurns: 1
      });
      const t = { id: "t-logok", label: "log-ok probe", silent: false, objectType: "WorkOrder" };
      const outcome = await exec(t);
      expect(outcome.ok).toBe(true);
      // Real file content: the per-transition log must carry the child's stdout.
      const logText = readFileSync(join(logDir, "t-logok.log"), "utf8");
      expect(logText).toContain("marker-ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed receipt: invalid orchestrator knob yields BLOCKED receipt, not crash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-hitl-free-knob-"));
    const outDir = join(dir, "out");
    try {
      // SignatureRetryLimiter refuses maxRetriesPerSignature < 1 with a typed
      // ComplianceRefusalError; run-cli's fail-closed guard must convert that
      // refusal into a BLOCKED run_receipt.json instead of an un-receipted crash.
      writeFileSync(
        join(dir, "wf.json"),
        `{"id": "knob-probe", "powl": {"kind": "tau", "id": "t1"}, "orchestrator": {"maxRetriesPerSignature": 0}}\n`
      );
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "run", join(dir, "wf.json"), "--out-dir", outDir], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      const receiptPath = join(outDir, "run_receipt.json");
      expect(existsSync(receiptPath)).toBe(true);
      const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as { standing: string };
      expect(receipt.standing).toBe("BLOCKED");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: unexpected positional argument to foundry is refused, never silently dropped", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      // Pre-fix the stray positional fell through the parser: a multi-repo
      // intent (`--repo r1 r2`) silently narrowed to one repo behind a green
      // summary. `zcode run` already refuses extras; foundry must mirror it.
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--repo", repo, "repo-two"], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: unexpected extra argument: repo-two");
      expect(r.stdout).toBe("");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("fail-closed: --timeout-ms beyond the node timer cap is refused (would collapse to 1 ms SIGTERM)", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      // Pre-fix falsifier: node collapses timer delays > 2^31-1 ms to 1 ms, so
      // a huge "never time out" knob silently became "SIGTERM every invocation
      // instantly" (exit 124 on every transition, loop never advances).
      const r = spawnSync(
        "bun",
        [binPath, "foundry", "--dry-run", "--timeout-ms", "2147483648", "--repo", repo],
        {
          cwd: resolve(import.meta.dir, ".."),
          encoding: "utf8",
          timeout: 15_000
        }
      );
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: --timeout-ms must be <= 2147483647");
      expect(r.stdout).toBe("");
      // Boundary acceptance: exactly the cap is a legal value and must reach
      // the honest dry-run standing instead of the argument refusal.
      const ok = spawnSync(
        "bun",
        [binPath, "foundry", "--dry-run", "--timeout-ms", "2147483647", "--repo", repo],
        {
          cwd: resolve(import.meta.dir, ".."),
          encoding: "utf8",
          timeout: 15_000
        }
      );
      expect(ok.status).toBe(2);
      expect(ok.stderr).not.toContain("--timeout-ms");
      const parsed = JSON.parse(ok.stdout) as { repos: Array<{ aggregateStanding: string }> };
      expect(parsed.repos[0]?.aggregateStanding).toBe("PARTIAL_ALIVE");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 40_000);

  test("fail-closed: --timeout-ms 0 is the documented disable, not an argument refusal", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      // Contract (foundry-cli.ts --timeout-ms): exactly 0 disables the stall
      // cap. A regression that refuses 0 would silently force every fleet run
      // back under the 30-minute default; one that treats 0 as falsy-missing
      // would do the same behind the `?? 1_800_000` fallback.
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--timeout-ms", "0", "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).not.toContain("timeout-ms");
      const parsed = JSON.parse(r.stdout) as { repos: Array<{ aggregateStanding: string }> };
      expect(parsed.repos[0]?.aggregateStanding).toBe("PARTIAL_ALIVE");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("zcode run parse refusals: forbidden --dry-run, unknown flag, valueless --out-dir, extra positional", () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-run-a12-parse-"));
    try {
      // Audit falsifier (A12): `zcode run`'s parse-refusal boundaries had zero
      // subprocess coverage — a regression here silently restores the
      // dropped-safety-flag class (a refused intent silently running LIVE).
      writeFileSync(join(dir, "wf.json"), `{"id": "parse-probe", "powl": {"kind": "tau", "id": "t1"}}\n`);
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const spawnRun = (extraArgs: string[]) =>
        spawnSync("bun", [binPath, "run", join(dir, "wf.json"), ...extraArgs], {
          cwd: resolve(import.meta.dir, ".."),
          encoding: "utf8",
          timeout: 15_000
        });

      // 1. --dry-run is forbidden: executions must be live, refusal preempts any run.
      const dr = spawnRun(["--dry-run"]);
      expect(dr.status).toBe(2);
      expect(dr.stderr).toContain("--dry-run is forbidden");
      expect(dr.stdout).toBe("");

      // 2. Unknown flag (mistyped --dry_run) refused, never silently dropped.
      const unk = spawnRun(["--dry_run"]);
      expect(unk.status).toBe(2);
      expect(unk.stderr).toContain("Error: unknown flag: --dry_run");
      expect(unk.stdout).toBe("");

      // 3. --out-dir with no value refused, never silently defaulted.
      const noVal = spawnRun(["--out-dir"]);
      expect(noVal.status).toBe(2);
      expect(noVal.stderr).toContain("Error: --out-dir requires a value");

      // 4. Flag-like --out-dir value refused: swallowing "--dry-run" as a path
      //    would convert the forbidden intent into a junk dir and run live
      //    (regression bites on exit status + refusal message, never silently).
      const flagLike = spawnRun(["--out-dir", "--dry-run"]);
      expect(flagLike.status).toBe(2);
      expect(flagLike.stderr).toContain("Error: --out-dir requires a value");

      // 5. Extra positional refused: a second workflow path would silently
      //    narrow a two-workflow intent to one behind a green receipt.
      const extra = spawnRun([join(dir, "wf2.json")]);
      expect(extra.status).toBe(2);
      expect(extra.stderr).toContain("Error: unexpected extra argument:");
      expect(extra.stdout).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25_000);

  test("zcode-executor continuation survives >512KiB output (sessionId captured from head window)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-head-"));
    try {
      // First invocation: sessionId in the stream-json init line FIRST, then
      // 600 KiB of stream output that evicts it from the 512 KiB tail, then the
      // max-turns failure at the end. Second invocation (--resume): exits 0.
      const child = join(dir, "child.js");
      writeFileSync(
        child,
        [
          "const fs = require('fs');",
          "if (fs.existsSync('resumed.marker')) { console.log('resumed-ok'); process.exit(0); }",
          "fs.writeFileSync('resumed.marker', '1');",
          "console.log('{\"type\":\"system\",\"sessionId\":\"sess-a12-head\"}');",
          "process.stdout.write('x'.repeat(600 * 1024) + '\\n');",
          "console.log('error_max_turns: Reached maximum number of turns');",
          // exitCode (not process.exit): process.exit with ~536KiB still queued on
          // the pipe discards the max-turns line (witnessed 2026-12-09: grep -c
          // error_max_turns = 0 through a pipe), so the executor honestly saw a
          // truncated plain failure and never resumed. Letting node flush makes
          // the fixture deterministic on any runtime.
          "process.exitCode = 3;"
        ].join("\n") + "\n"
      );
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: child,
        runtimeBin: "node",
        maxTurns: 1,
        maxContinuations: 1
      });
      const t = { id: "t-head", label: "head-window probe", silent: false, objectType: "WorkOrder" };
      const outcome = await exec(t);
      // Pre-fix, the 600 KiB tail evicted the init line: sessionId was never
      // captured, the resume continuation silently never ran (exactly one
      // child invocation, ok=false with no marker file).
      expect(existsSync(join(dir, "resumed.marker"))).toBe(true);
      expect(outcome.ok).toBe(true);
      expect(outcome.exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor timeout never routes into --resume continuation (backpressure ≠ max-turns)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-tmo-resume-"));
    try {
      // Boundary: a run that emits the sessionId AND an error_max_turns line,
      // then hangs. The close handler must classify the SIGTERM timeout FIRST
      // (exit 124 backpressure → AIMD re-queue); a resume continuation here
      // would resurrect a run the transport already rejected.
      const child = join(dir, "child.js");
      writeFileSync(
        child,
        [
          "const fs = require('fs');",
          "if (fs.existsSync('started.marker')) {",
          "  fs.writeFileSync('resumed.marker', '1'); console.log('resumed-ok'); process.exit(0);",
          "}",
          "fs.writeFileSync('started.marker', '1');",
          "console.log('{\"type\":\"system\",\"sessionId\":\"sess-a12-tmo\"}');",
          "console.log('error_max_turns: Reached maximum number of turns');",
          "setInterval(() => {}, 1000);"
        ].join("\n") + "\n"
      );
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: child,
        runtimeBin: "node",
        timeoutMs: 300,
        maxTurns: 1,
        maxContinuations: 1
      });
      const outcome = await exec({ id: "t-tmo-resume", label: "timeout-vs-resume probe", silent: false, objectType: "WorkOrder" });
      expect(outcome.ok).toBe(false);
      expect(outcome.exitCode).toBe(124);
      expect(outcome.transportBackpressure).toBe(true);
      expect(outcome.errorSignature).toBe("t-tmo-resume:transport_backpressure");
      expect(outcome.detail).toBe("zcode-agent-timeout");
      // The resume branch (started.marker present on a second invocation) must
      // never have run: transport backpressure is not a max-turns continuation.
      expect(existsSync(join(dir, "resumed.marker"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor SIGKILL escalation reaps a SIGTERM-immune child (never stalls the loop)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-sigkill-"));
    try {
      // A zombie that traps SIGTERM must still die: the stall timer escalates
      // to SIGKILL after the 2s grace instead of waiting forever (a loop stall
      // is the exact un-receipted hang the timeout cap exists to prevent).
      writeFileSync(
        join(dir, "child.js"),
        "process.on('SIGTERM', () => {});\nsetInterval(() => {}, 1000);\n"
      );
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "child.js"),
        runtimeBin: "node",
        // 1000ms, not 300ms: under concurrent lane load the child's SIGTERM
        // handler registration can lag past a 300ms stall (witnessed 2026-12-14:
        // SIGTERM beat handler install, default action killed the child at
        // ~354ms, and the grace-honored lower bound failed — a startup race,
        // not a ladder regression). 1000ms keeps the trap deterministic.
        timeoutMs: 1000,
        maxTurns: 1
      });
      const t0 = Date.now();
      const outcome = await exec({ id: "t-sigkill", label: "sigkill escalation probe", silent: false, objectType: "WorkOrder" });
      const elapsed = Date.now() - t0;
      expect(outcome.ok).toBe(false);
      expect(outcome.exitCode).toBe(124);
      expect(outcome.transportBackpressure).toBe(true);
      // Lower bound proves SIGTERM was tried first (grace honored); skipping
      // straight to SIGKILL would finish in ~1000ms.
      expect(elapsed).toBeGreaterThanOrEqual(2900);
      // Upper bound proves the ladder terminates instead of hanging forever.
      expect(elapsed).toBeLessThan(10_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor timeoutMs factory guard: overflow/negative/NaN refused, 0 is a legal disable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-capguard-"));
    try {
      // Audit falsifier (A12): the factory owns the timer, so the cap guard
      // lives here (zcode-executor.ts) independent of the CLI's parse guard.
      // Refusals fire before any spawn/log side effect (no logDir passed).
      for (const bad of [Number.NaN, -1, 2_147_483_648, Infinity]) {
        expect(() =>
          createZcodeAgentExecutor({
            workspaceDir: dir,
            zcodeBin: join(dir, "unused.js"),
            runtimeBin: "node",
            timeoutMs: bad,
            maxTurns: 1
          })
        ).toThrow(/must be a finite number in \[0, 2147483647\]/);
      }

      // Boundary acceptance: exactly the cap is legal.
      const child = join(dir, "child.js");
      writeFileSync(child, "process.exit(0);\n");
      expect(() =>
        createZcodeAgentExecutor({
          workspaceDir: dir,
          zcodeBin: child,
          runtimeBin: "node",
          timeoutMs: 2_147_483_647,
          maxTurns: 1
        })
      ).not.toThrow();

      // timeoutMs: 0 disables the cap — a real ~400ms child must finish ok. A
      // regression that turns 0 into a timer would SIGTERM instantly (exit 124,
      // ok=false), silently inverting "never time out" into "kill every run".
      writeFileSync(child, "setTimeout(() => process.exit(0), 400);\n");
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: child,
        runtimeBin: "node",
        timeoutMs: 0,
        maxTurns: 1
      });
      const outcome = await exec({ id: "t-disable", label: "disable probe", silent: false, objectType: "WorkOrder" });
      expect(outcome.ok).toBe(true);
      expect(outcome.exitCode).toBe(0);
      expect(outcome.detail).toBe("zcode-agent-ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: --out-dir colliding with a regular file is disclosed, never crashed silent", () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-run-a12-outfile-"));
    try {
      // Deep receipt fallback (run-cli.ts): when even the BLOCKED run_receipt.json
      // cannot be written (outDir is a regular file), the CLI must exit 2 with a
      // stderr disclosure naming the receipt loss — no uncaught stack, empty
      // stdout, and the collided file left intact.
      const collision = join(dir, "collision");
      writeFileSync(collision, "regular file\n");
      writeFileSync(join(dir, "wf.json"), `{"id": "file-collision", "powl": {"kind": "tau", "id": "t1"}}\n`);
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "run", join(dir, "wf.json"), "--out-dir", collision], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("could not be written");
      expect(r.stderr).not.toContain("TypeError");
      expect(readFileSync(collision, "utf8")).toBe("regular file\n");
      expect(existsSync(join(collision, "run_receipt.json"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: --all keeps a missing _dir fleet row as BLOCKED, never silently narrows the fleet", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zcode-foundry-a12-fleet-"));
    const repo = initTempGitRepo();
    try {
      // Pre-fix falsifier (witnessed 2026-12-10): parseAllReposFromToml filtered
      // rows with existsSync, so a `_dir` row whose path does not exist silently
      // vanished — a two-row fleet ran as one repo behind a summary JSON with no
      // BLOCKED row (the same silent-narrowing class as stray positionals).
      writeFileSync(
        join(scratch, "zcode-cli.toml"),
        `a_dir = "${repo}"\nmissing_dir = "${join(scratch, "does-not-exist")}"\n`
      );
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--all", "--dry-run"], {
        cwd: scratch,
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      const parsed = JSON.parse(r.stdout) as {
        repos: Array<{ repo: string; aggregateStanding: string; detail?: string }>;
      };
      // BOTH fleet rows must appear: the existing repo honestly PARTIAL_ALIVE,
      // the missing one receipted BLOCKED with the reason — never dropped.
      expect(parsed.repos.length).toBe(2);
      const byRepo = new Map(parsed.repos.map((s) => [s.repo, s]));
      expect(byRepo.get(repo)?.aggregateStanding).toBe("PARTIAL_ALIVE");
      const missing = byRepo.get(join(scratch, "does-not-exist"));
      expect(missing?.aggregateStanding).toBe("BLOCKED");
      expect(missing?.detail).toContain("repo does not exist");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("fail-closed: --all without a zcode-cli.toml is refused, never silently degraded to cwd", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zcode-foundry-a12-notoml-"));
    try {
      // Pre-fix falsifier (witnessed 2026-12-10): a missing TOML returned [],
      // repos fell back to cwd, and the "run the fleet" intent silently became a
      // single-repo cwd run behind a green-ish summary JSON.
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--all", "--dry-run"], {
        cwd: scratch,
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: cannot read zcode-cli.toml for --all");
      expect(r.stderr).toContain("not found at");
      expect(r.stdout).toBe("");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 25_000);

  test("fail-closed: numeric flags with invalid values get the precise validator refusal, never 'requires a value'", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      // Inner-Krampus falsifier (A12): flagValue gated flag-like tokens BEFORE
      // the numeric validators, so `--max-cycles -3` was refused with the
      // misleading "requires a value" although a value WAS supplied (just
      // invalid). Numeric candidates can never be swallowed as a path — the
      // validator accepts or refuses the whole invocation — so the candidate
      // reaches the validator and the refusal names the actual token.
      const cases: Array<{ args: string[]; msg: string }> = [
        { args: ["--max-cycles", "-3"], msg: "Error: --max-cycles expects a positive integer, got: -3" },
        { args: ["--max-turns", "1.5"], msg: "Error: --max-turns expects a positive integer, got: 1.5" },
        { args: ["--timeout-ms", "-1"], msg: "Error: --timeout-ms expects a non-negative integer, got: -1" }
      ];
      for (const c of cases) {
        const r = spawnSync("bun", [binPath, "foundry", "--dry-run", ...c.args, "--repo", repo], {
          cwd: resolve(import.meta.dir, ".."),
          encoding: "utf8",
          timeout: 15_000
        });
        expect(r.status).toBe(2);
        expect(r.stderr).toContain(c.msg);
        expect(r.stdout).toBe("");
      }
      // A value-taking flag with NOTHING after it still gets "requires a value"
      // (nothing was supplied to validate) — the strict end-of-args guard keeps
      // that case, and the swallowed-flag class (`--repo --all`) stays with
      // flagValue for non-numeric flags.
      const noVal = spawnSync("bun", [binPath, "foundry", "--dry-run", "--repo", repo, "--max-cycles"], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(noVal.status).toBe(2);
      expect(noVal.stderr).toContain("Error: --max-cycles requires a value");
      expect(noVal.stdout).toBe("");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("fail-closed: --all over a valid zcode-cli.toml with no *_dir rows is refused, never silently degraded to cwd", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zcode-foundry-a12-emptyfleet-"));
    const repo = initTempGitRepo();
    try {
      // A12 audit falsifier (witnessed 2026-12-13): parseAllReposFromToml only
      // throws on a MISSING toml; a valid but rowless one returned [], repos
      // fell back to cwd, and the fleet intent silently became a cwd run
      // behind the summary JSON — the same degradation class refused for the
      // missing-toml case, one gate later.
      writeFileSync(join(scratch, "zcode-cli.toml"), `[adapters.sjira]\nfoo = "bar"\n`);
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--all", "--dry-run"], {
        cwd: scratch,
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: --all resolved to an empty fleet");
      expect(r.stderr).toContain("no *_dir rows");
      expect(r.stdout).toBe("");

      // Boundary: explicit repos survive the empty merge — `--all --repo X`
      // with the same rowless toml must run X, not refuse.
      const ok = spawnSync("bun", [binPath, "foundry", "--all", "--dry-run", "--repo", repo], {
        cwd: scratch,
        encoding: "utf8",
        timeout: 15_000
      });
      expect(ok.status).toBe(2);
      expect(ok.stderr).not.toContain("empty fleet");
      const parsed = JSON.parse(ok.stdout) as { repos: Array<{ repo: string; aggregateStanding: string }> };
      expect(parsed.repos.length).toBe(1);
      expect(parsed.repos[0]?.repo).toBe(repo);
      expect(parsed.repos[0]?.aggregateStanding).toBe("PARTIAL_ALIVE");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  }, 40_000);

  test("fail-closed: a repeated --repo path runs the fleet once, never doubled", () => {
    const repo = initTempGitRepo();
    try {
      // A12 audit falsifier (witnessed 2026-12-13): the --all merge dedupes
      // (`!repos.includes(r)`) but explicit parse did not, so `--repo X
      // --repo X` produced two identical fleet rows — in live mode a duplicate
      // agent loop whose second pass overwrites the first's receipts.
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--repo", repo, "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      const parsed = JSON.parse(r.stdout) as { repos: Array<{ repo: string }> };
      expect(parsed.repos.length).toBe(1);
      expect(parsed.repos[0]?.repo).toBe(repo);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("fail-closed: fleet rows sharing a basename get distinct receipt namespaces under --out-dir", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zcode-foundry-a12-basename-"));
    const repo1 = initTempGitRepo();
    const repo2 = initTempGitRepo();
    try {
      // A12 audit falsifier (witnessed 2026-12-15): two fleet rows sharing a
      // basename (/p1/team, /p2/team) previously shared outDirOverride/<basename>
      // — the second row silently overwrote the first's ledger/sink/loop
      // receipts and both summary rows cited the identical loopReceipt path
      // (the same silent-overwrite class as the repeated-`--repo` dedupe).
      // The post-dedupe namespacing in runFoundryCommand must keep the first
      // row's plain basename and send a colliding row to basename + "_" +
      // sanitized full path, with every claimed receipt path real on disk.
      mkdirSync(join(scratch, "p1"), { recursive: true });
      mkdirSync(join(scratch, "p2"), { recursive: true });
      renameSync(repo1, join(scratch, "p1", "team"));
      renameSync(repo2, join(scratch, "p2", "team"));
      const team1 = join(scratch, "p1", "team");
      const team2 = join(scratch, "p2", "team");
      const outDir = join(scratch, "out");
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync(
        "bun",
        [binPath, "foundry", "--dry-run", "--repo", team1, "--repo", team2, "--out-dir", outDir],
        {
          cwd: resolve(import.meta.dir, ".."),
          encoding: "utf8",
          timeout: 15_000
        }
      );
      expect(r.status).toBe(2);
      const parsed = JSON.parse(r.stdout) as { repos: Array<{ repo: string; loopReceipt: string }> };
      expect(parsed.repos.length).toBe(2);
      const row1 = parsed.repos[0];
      const row2 = parsed.repos[1];
      expect(row1?.repo).toBe(team1);
      expect(row2?.repo).toBe(team2);
      // First colliding row keeps the plain basename; the next falls back to
      // basename + "_" + sanitized full repo path. Distinctness is the
      // invariant: no two rows may ever cite the same receipt tree.
      expect(row1?.loopReceipt).toBe(join(outDir, "team", "loop_receipt.json"));
      expect(row2?.loopReceipt).not.toBe(row1?.loopReceipt);
      const fallbackDir = join(outDir, `team_${team2.replace(/[^a-zA-Z0-9._-]+/g, "_")}`);
      expect(row2?.loopReceipt).toBe(join(fallbackDir, "loop_receipt.json"));
      expect(existsSync(row1!.loopReceipt)).toBe(true);
      expect(existsSync(row2!.loopReceipt)).toBe(true);

      // Boundary: a ONE-repo fleet with --out-dir keeps receipts directly under
      // the override (namespacing follows the post-dedupe fleet size) — no
      // phantom basename subdir behind a one-row summary.
      const single = spawnSync(
        "bun",
        [binPath, "foundry", "--dry-run", "--repo", team1, "--out-dir", join(scratch, "out-single")],
        {
          cwd: resolve(import.meta.dir, ".."),
          encoding: "utf8",
          timeout: 15_000
        }
      );
      expect(single.status).toBe(2);
      const singleParsed = JSON.parse(single.stdout) as { repos: Array<{ loopReceipt: string }> };
      expect(singleParsed.repos[0]?.loopReceipt).toBe(join(scratch, "out-single", "loop_receipt.json"));
      expect(existsSync(singleParsed.repos[0]!.loopReceipt)).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 40_000);

  test("zcode-executor: a transport-classified max-turns run never routes into --resume (rate-kill erasure)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-rate-resume-"));
    try {
      // A12 audit falsifier (witnessed 2026-12-15, zcode-executor.ts): a run
      // emitting sessionId + error_max_turns + a `[1302]` rate-kill resumed,
      // and the resumed outcome then reported transportBackpressure:false —
      // the transport signal was erased from the returned value, so the AIMD
      // re-queue never saw the rate-kill. The guard is the
      // `!outcome.transportBackpressure` clause in the continuation loop; the
      // timeout test cannot pin it (a timeout outcome always carries
      // hitMaxTurns:false), so the combined signal on a NATURAL exit is the
      // only subject that exercises the clause. Anti-vacuity twin: the byte
      // -identical fixture WITHOUT the `[1302]` line must resume — flipping
      // the transport line flips the resume behavior, proving the marker
      // mechanism and that the transport clause is the deciding gate.
      const transportChild = join(dir, "child-transport.js");
      writeFileSync(
        transportChild,
        [
          "const fs = require('fs');",
          `if (fs.existsSync('started-transport.marker')) {`,
          `  fs.writeFileSync('resumed-transport.marker', '1'); console.log('resumed-ok'); process.exit(0);`,
          `}`,
          "fs.writeFileSync('started-transport.marker', '1');",
          `console.log('{"type":"system","sessionId":"sess-a12-rate"}');`,
          `console.log('error_max_turns: Reached maximum number of turns');`,
          `console.error('[1302] rate-kill on agent07');`,
          // exitCode (not process.exit): keeps the stderr rate-kill line flushed
          // through the pipe (same witnessed truncation lesson as t-head above).
          "process.exitCode = 3;"
        ].join("\n") + "\n"
      );
      const execTransport = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: transportChild,
        runtimeBin: "node",
        maxTurns: 1,
        maxContinuations: 1
      });
      const outcome = await execTransport({
        id: "t-rate-resume",
        label: "rate-kill-vs-resume probe",
        silent: false,
        objectType: "WorkOrder"
      });
      expect(outcome.ok).toBe(false);
      expect(outcome.exitCode).toBe(3);
      expect(outcome.transportBackpressure).toBe(true);
      expect(outcome.errorSignature).toBe("t-rate-resume:transport_backpressure");
      // The resume branch (started marker present on a second invocation) must
      // never have run: the transport layer rejected the run; --resume may not
      // resurrect it and launder the signal.
      expect(existsSync(join(dir, "resumed-transport.marker"))).toBe(false);

      // Anti-vacuity twin: identical fixture minus the `[1302]` line — a plain
      // max-turns failure MUST route into --resume and come back ok.
      const plainChild = join(dir, "child-plain.js");
      writeFileSync(
        plainChild,
        [
          "const fs = require('fs');",
          `if (fs.existsSync('started-plain.marker')) {`,
          `  fs.writeFileSync('resumed-plain.marker', '1'); console.log('resumed-ok'); process.exit(0);`,
          `}`,
          "fs.writeFileSync('started-plain.marker', '1');",
          `console.log('{"type":"system","sessionId":"sess-a12-rate-plain"}');`,
          `console.log('error_max_turns: Reached maximum number of turns');`,
          "process.exitCode = 3;"
        ].join("\n") + "\n"
      );
      const execPlain = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: plainChild,
        runtimeBin: "node",
        maxTurns: 1,
        maxContinuations: 1
      });
      const plainOutcome = await execPlain({
        id: "t-rate-resume-plain",
        label: "plain max-turns resume probe",
        silent: false,
        objectType: "WorkOrder"
      });
      expect(existsSync(join(dir, "resumed-plain.marker"))).toBe(true);
      expect(plainOutcome.ok).toBe(true);
      expect(plainOutcome.exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: --all keeps single-quoted *_dir rows in the fleet, never silently narrows", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zcode-foundry-a12-sqtoml-"));
    const repo = initTempGitRepo();
    try {
      // A12 audit falsifier (witnessed 2026-12-21): parseAllReposFromToml matched
      // only double-quoted rows, but the repo's own TOML parser accepts
      // single-quoted literal strings (parseLiteralString, src/compliance/config.ts)
      // — a `b_dir = '...'` row was invisible to the fleet parser and silently
      // narrowed --all behind a green summary (red probe: 2 rows -> 1 summary
      // row, the single-quoted row got no BLOCKED row). Both quote styles must
      // enter the fleet; a missing single-quoted path still receipts BLOCKED
      // (parity with the double-quoted missing-row law above).
      const missing = join(scratch, "sq-missing");
      writeFileSync(
        join(scratch, "zcode-cli.toml"),
        `a_dir = "${repo}"\nb_dir = '${missing}'\n`
      );
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--all", "--dry-run"], {
        cwd: scratch,
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      const parsed = JSON.parse(r.stdout) as {
        repos: Array<{ repo: string; aggregateStanding: string; detail?: string }>;
      };
      expect(parsed.repos.length).toBe(2);
      const byRepo = new Map(parsed.repos.map((s) => [s.repo, s]));
      expect(byRepo.get(repo)?.aggregateStanding).toBe("PARTIAL_ALIVE");
      const missingRow = byRepo.get(missing);
      expect(missingRow?.aggregateStanding).toBe("BLOCKED");
      expect(missingRow?.detail).toContain("repo does not exist");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("fail-closed: whitespace-only --verify-cmd is refused at parse, never a cryptic BLOCKED row", () => {
    const repo = initTempGitRepo();
    try {
      // foundry-cli.ts: a whitespace-only --verify-cmd tokenizes to zero
      // commands, so `[[]]` would construct a repo-verifier court whose first
      // live post-transition run throws ERR_INVALID_ARG_TYPE on
      // spawnSync(undefined, ...). The guard refuses at parse time; this pin
      // keeps the refusal ahead of any agent transition burn.
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--verify-cmd", "   ", "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: --verify-cmd requires a non-empty command");
      expect(r.stdout).toBe("");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);
});
