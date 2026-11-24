import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createCompositeExecutor } from "../src/adapters/executors/composite-executor.ts";
import { createZcodeAgentExecutor } from "../src/adapters/zcode-executor.ts";
import { executePowlWithTokenReplay, type PowlNode } from "../src/powl-ocel-orchestrator.ts";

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
  });

  test("ZcodeAgentExecutor auto-resumes with --resume <sessionId> on error_max_turns", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "zcode-resume-"));
    const fakeBin = join(tmp, "fake-zcode.mjs");
    writeFileSync(
      fakeBin,
      [
        "const args = process.argv.slice(2);",
        "const resumeIdx = args.indexOf('--resume');",
        "if (resumeIdx >= 0 && args[resumeIdx + 1] === 'sess_test_123') {",
        "  console.log(JSON.stringify({ type: 'turn.completed', sessionId: 'sess_test_123' }));",
        "  process.exit(0);",
        "}",
        "console.log(JSON.stringify({ type: 'turn.failed', sessionId: 'sess_test_123' }));",
        "console.error('Error: Reached maximum number of turns (4).');",
        "process.exit(1);"
      ].join("\n")
    );

    try {
      const exec = createZcodeAgentExecutor({
        workspaceDir: tmp,
        zcodeBin: fakeBin,
        runtimeBin: "node",
        maxTurns: 4,
        maxContinuations: 1
      });
      const res = await exec({
        id: "t_demo",
        activityId: "demo",
        label: "Demo resume",
        silent: false,
        objectType: "Artifact"
      });
      expect(res.ok).toBe(true);
      expect(res.exitCode).toBe(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
