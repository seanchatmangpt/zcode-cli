import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createCompositeExecutor } from "../src/adapters/executors/composite-executor.ts";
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
      `setTimeout(()=>{ fs.appendFileSync(${JSON.stringify(traceFile)}, JSON.stringify({id:'${name}',ev:'end',t:Date.now()})+'\\n'); }, 250);`;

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
  }, 15_000);
});
