import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createCompositeExecutor,
  resolveLeaseDir,
  withWriteScopeLeases
} from "../src/adapters/executors/composite-executor.ts";
import { createZcodeAgentExecutor } from "../src/adapters/zcode-executor.ts";
import { executePowlWithTokenReplay, type PowlNode } from "../src/powl-ocel-orchestrator.ts";
import { projectToXaasOcel2 } from "../src/run-cli.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.ZCODE_LEASE_DIR;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Autonomic multi-agent orchestration (zero mocks)", () => {
  test("12 concurrent disjoint writeScope transitions on one canonical workspaceDir reach >= 10 peak WIP", async () => {
    const ws = makeTempDir("autonomic-ws-");
    const leaseDir = makeTempDir("autonomic-leases-");
    process.env.ZCODE_LEASE_DIR = leaseDir;

    const metricsFile = join(ws, "concurrency.ndjson");
    const script = (id: string) =>
      `const fs=require('fs'),p=${JSON.stringify(metricsFile)};` +
      `fs.appendFileSync(p,JSON.stringify({id:'${id}',ev:'start',t:Date.now()})+'\\n');` +
      // 1200ms hold: the invariant under test is that the LEASE LAYER does not
      // serialize disjoint scopes — not spawn-boot latency. Under fleet load,
      // child boot spread exceeded the former 160ms window and produced false
      // serialization verdicts (wave-3 flake); 1200ms dwarfs realistic boot
      // jitter while the >=10-of-12 threshold still refuses any serialization.
      `setTimeout(()=>{fs.appendFileSync(p,JSON.stringify({id:'${id}',ev:'end',t:Date.now()})+'\\n');},1200);`;

    const children: PowlNode[] = [];
    const executors: Record<string, any> = {};
    for (let i = 1; i <= 12; i += 1) {
      const id = `lane-${String(i).padStart(2, "0")}`;
      children.push({ kind: "activity", id, label: `Disjoint ${id}`, objectType: "Artifact" });
      executors[id] = {
        kind: "cmd",
        cwd: ws,
        writeScope: [`lanes/${id}.txt`],
        command: ["node", "-e", script(id)]
      };
    }

    const powl: PowlNode = { kind: "partial_order", id: "disjoint-12", children, order: [] };
    const exec = createCompositeExecutor({ executors });
    const run = await executePowlWithTokenReplay(powl, exec, {
      initialWip: 12,
      maxWip: 12
    });

    expect(run.replay.fitness).toBe(1);
    expect(run.replay.soundTermination).toBe(true);

    const events = readFileSync(metricsFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { id: string; ev: string });
    let cur = 0;
    let peak = 0;
    for (const e of events) {
      cur += e.ev === "start" ? 1 : -1;
      if (cur > peak) peak = cur;
    }
    expect(peak).toBeGreaterThanOrEqual(10);
    // Transport budget 60s (witnessed wave-4 defect: the coordinator's
    // concurrent 13-file suite starved these 12 node spawns past the former
    // 25s budget — a timeout, not a serialization verdict). The falsifier is
    // the peak>=10 + fitness=1 pair above: complete serialization still
    // finishes far inside this budget and FAILS on the peak assertion, so the
    // wider window only removes false transport kills, never false admits.
  }, 60_000);

  test("overlapping writeScope serializes while readOnly runs concurrently", async () => {
    const ws = makeTempDir("autonomic-overlap-");
    const leaseDir = makeTempDir("autonomic-overlap-leases-");
    process.env.ZCODE_LEASE_DIR = leaseDir;

    const traceFile = join(ws, "trace.log");
    const rec = (id: string, delayMs: number) =>
      `const fs=require('fs'),p=${JSON.stringify(traceFile)};` +
      `fs.appendFileSync(p,'${id}:start\\n');` +
      `setTimeout(()=>{fs.appendFileSync(p,'${id}:end\\n');},${delayMs});`;

    // 400ms writer holds (witnessed wave-3 flake law: child boot spread under
    // fleet load exceeded the former 160ms window) — the RO-overlap assertion
    // is index-ordered, so a read-only child that boots after both serialized
    // writers drain would read as a false serialization verdict. The widened
    // window dwarfs boot jitter without weakening any ordering assertion.
    const exec = createCompositeExecutor({
      executors: {
        w_dir: {
          kind: "cmd",
          cwd: ws,
          writeScope: ["otp/lib/**"],
          command: ["node", "-e", rec("W_DIR", 400)]
        },
        w_file: {
          kind: "cmd",
          cwd: ws,
          writeScope: ["otp/lib/fmam_otp/quarantine.ex"],
          command: ["node", "-e", rec("W_FILE", 400)]
        },
        ro_1: { kind: "cmd", cwd: ws, readOnly: true, command: ["node", "-e", rec("RO1", 380)] },
        ro_2: { kind: "cmd", cwd: ws, readOnly: true, command: ["node", "-e", rec("RO2", 380)] }
      }
    });

    // Activity ids must equal the executor keys above — the POWL is the
    // dispatch topology, the executor map is the fleet; the replay walks the
    // union.
    const powl: PowlNode = {
      kind: "partial_order",
      id: "overlap-serialize-readonly",
      children: [
        { kind: "activity", id: "w_dir", label: "Writer dir scope", objectType: "Artifact" },
        { kind: "activity", id: "w_file", label: "Writer file scope", objectType: "Artifact" },
        { kind: "activity", id: "ro_1", label: "Read-only 1", objectType: "Artifact" },
        { kind: "activity", id: "ro_2", label: "Read-only 2", objectType: "Artifact" }
      ],
      order: []
    };

    const run = await executePowlWithTokenReplay(powl, exec, { initialWip: 4, maxWip: 4 });
    expect(run.replay.fitness).toBe(1);

    const lines = readFileSync(traceFile, "utf8").trim().split("\n");
    const wEvents = lines.filter((l) => l.startsWith("W_"));
    expect(wEvents.length).toBe(4);
    const serialized =
      (wEvents[0] === "W_DIR:start" && wEvents[1] === "W_DIR:end" && wEvents[2] === "W_FILE:start") ||
      (wEvents[0] === "W_FILE:start" && wEvents[1] === "W_FILE:end" && wEvents[2] === "W_DIR:start");
    expect(serialized).toBe(true);

    // At least one read-only activity overlaps in flight before both writers end
    const firstWriterEnd = Math.min(lines.indexOf("W_DIR:end"), lines.indexOf("W_FILE:end"));
    expect(lines.indexOf("RO1:start")).toBeLessThan(firstWriterEnd);
  }, 15_000);

  test("cross-process lease blocks live holder and reaps stale dead-PID lease file", async () => {
    const ws = makeTempDir("autonomic-xproc-");
    const leaseDir = makeTempDir("autonomic-xproc-leases-");
    process.env.ZCODE_LEASE_DIR = leaseDir;
    const targetLeaseSubdir = resolveLeaseDir(ws);
    mkdirSync(targetLeaseSubdir, { recursive: true });

    // Stale dead PID lease must be reaped automatically without blocking
    const stalePath = join(targetLeaseSubdir, "999999-stale.lease.json");
    writeFileSync(
      stalePath,
      JSON.stringify({
        id: "999999-stale",
        pid: 999999,
        scopes: ["scripts/release_dry_run.sh"],
        transitionId: "stale-tx",
        workspaceDir: ws,
        acquiredAt: new Date().toISOString()
      })
    );

    const ranAfterStaleReap = await withWriteScopeLeases(
      ws,
      ["scripts/release_dry_run.sh"],
      "check-reap",
      async () => !existsSync(stalePath)
    );
    expect(ranAfterStaleReap).toBe(true);

    // Spawn a real external node child that writes a live external lease for 180ms
    const extScript = `
      const fs = require('fs'), path = require('path');
      const p = path.join(${JSON.stringify(targetLeaseSubdir)}, process.pid + '-ext.lease.json');
      fs.writeFileSync(p, JSON.stringify({
        id: process.pid + '-ext',
        pid: process.pid,
        scopes: ['crates/fmam-core'],
        transitionId: 'ext-holder',
        workspaceDir: ${JSON.stringify(ws)},
        acquiredAt: new Date().toISOString()
      }));
      console.log('HELD');
      setTimeout(() => { try { fs.unlinkSync(p); } catch { /* lease already reaped — best-effort fixture cleanup */ } process.exit(0); }, 200);
    `;
    const child = spawn("node", ["-e", extScript], { stdio: ["ignore", "pipe", "inherit"] });
    const childClosed = new Promise<void>((r) => child.once("close", () => r()));
    await new Promise<void>((resolveReady) => {
      child.stdout.on("data", (d) => {
        if (String(d).includes("HELD")) resolveReady();
      });
    });

    const t0 = Date.now();
    await withWriteScopeLeases(
      ws,
      ["crates/fmam-core/src/lib.rs"],
      "wait-for-ext",
      async () => "ok"
    );
    const elapsedMs = Date.now() - t0;
    expect(elapsedMs).toBeGreaterThanOrEqual(130);
    await childClosed;
  }, 15_000);

  test("429 [1302] on stdout triggers AIMD wip_backoff, cooldown, automatic re-queue, and ALIVE completion", async () => {
    const ws = makeTempDir("autonomic-429-");
    const leaseDir = makeTempDir("autonomic-429-leases-");
    process.env.ZCODE_LEASE_DIR = leaseDir;

    const shimPath = join(ws, "fake-zcode-429.mjs");
    const stateDir = join(ws, "shim-state");
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(
      shimPath,
      [
        "import { existsSync, mkdirSync, writeFileSync } from 'node:fs';",
        "import { join } from 'node:path';",
        "const args = process.argv.slice(2);",
        "const pIdx = args.indexOf('-p');",
        "const prompt = pIdx >= 0 ? args[pIdx + 1] : '';",
        "const idMatch = prompt.match(/transition:\\s*(\\S+)/);",
        "const id = idMatch ? idMatch[1] : 'unknown';",
        `const seenFile = join(${JSON.stringify(stateDir)}, id + '.seen');`,
        "if (!existsSync(seenFile)) {",
        "  writeFileSync(seenFile, '1');",
        "  console.log('ProviderBusinessError: [1302][Rate limit reached for requests]');",
        "  console.log('  responseStatus: 429');",
        "  process.exit(1);",
        "}",
        "console.log('ok ' + id);"
      ].join("\n")
    );

    const children: PowlNode[] = [];
    for (let i = 1; i <= 12; i += 1) {
      children.push({
        kind: "activity",
        id: `t_${i}`,
        label: `Transition ${i}`,
        objectType: "Artifact"
      });
    }
    const powl: PowlNode = { kind: "partial_order", id: "aimd-429-12", children, order: [] };

    const exec = createZcodeAgentExecutor({
      workspaceDir: ws,
      runtimeBin: "node",
      zcodeBin: shimPath,
      minimalFlags: true
    });

    const run = await executePowlWithTokenReplay(powl, exec, {
      initialWip: 12,
      maxWip: 12,
      maxRetriesPerSignature: 4,
      backpressureCooldownMs: 40
    });

    expect(run.replay.fitness).toBe(1);
    expect(run.replay.soundTermination).toBe(true);
    const backoffs = run.ocel.events.filter((e) => e.type === "wip_backoff");
    expect(backoffs.length).toBe(12);
    const minNewWip = Math.min(
      ...backoffs.map((e) => Number(e.attributes.find((a) => a.name === "new_wip")?.value ?? "99"))
    );
    expect(minNewWip).toBeLessThan(12);
  }, 20_000);

  test("minimalFlags: true passes strictly ['-p', prompt] with zero extra CLI flags and timeoutMs triggers backpressure", async () => {
    const ws = makeTempDir("autonomic-minflags-");
    const argvPath = join(ws, "argv.json");
    const shimOk = join(ws, "argv-shim.mjs");
    writeFileSync(
      shimOk,
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(argvPath)}, JSON.stringify(process.argv.slice(2)));`
    );

    const execOk = createZcodeAgentExecutor({
      workspaceDir: ws,
      runtimeBin: "node",
      zcodeBin: shimOk,
      minimalFlags: true
    });
    const resOk = await execOk({
      id: "min_1",
      activityId: "min_1",
      label: "Minimal flags test",
      objectType: "Artifact",
      silent: false
    });
    expect(resOk.ok).toBe(true);
    const argv = JSON.parse(readFileSync(argvPath, "utf8")) as string[];
    expect(argv.length).toBe(2);
    expect(argv[0]).toBe("-p");
    expect(argv[1]).toContain("min_1");

    const stallShim = join(ws, "stall-shim.mjs");
    writeFileSync(stallShim, "setTimeout(() => process.exit(0), 5000);");
    const execStall = createZcodeAgentExecutor({
      workspaceDir: ws,
      runtimeBin: "node",
      zcodeBin: stallShim,
      minimalFlags: true,
      timeoutMs: 80
    });
    const resStall = await execStall({
      id: "stall_1",
      activityId: "stall_1",
      label: "Stall timeout test",
      objectType: "Artifact",
      silent: false
    });
    expect(resStall.ok).toBe(false);
    expect(resStall.exitCode).toBe(124);
    expect(resStall.transportBackpressure).toBe(true);
  }, 15_000);

  test("projectToXaasOcel2 emits closed-vocabulary ocel:* keys with object and event attributes", () => {
    const projected = projectToXaasOcel2({
      objectTypes: [{ name: "Workflow", attributes: [{ name: "standing", type: "string" }] }],
      eventTypes: [{ name: "transition_completed", attributes: [{ name: "transition", type: "string" }] }],
      objects: [
        {
          id: "wf:1",
          type: "Workflow",
          attributes: [{ name: "standing", value: "ALIVE", time: "2026-11-28T00:00:00.000Z" }],
          relationships: [{ objectId: "art:1", qualifier: "contains" }]
        },
        {
          id: "art:1",
          type: "Artifact",
          attributes: [{ name: "standing", value: "ALIVE", time: "2026-11-28T00:00:00.000Z" }],
          relationships: []
        }
      ],
      events: [
        {
          id: "e_00001",
          type: "transition_completed",
          time: "2026-11-28T00:00:00.000Z",
          attributes: [{ name: "transition", value: "t1" }],
          relationships: [{ objectId: "wf:1", qualifier: "workflow" }]
        }
      ]
    });

    expect(Object.keys(projected).sort()).toEqual([
      "ocel:eventTypes",
      "ocel:events",
      "ocel:objectTypes",
      "ocel:objects"
    ]);
    expect(projected["ocel:objectTypes"]).toEqual([{ name: "Workflow" }]);
    expect(projected["ocel:eventTypes"]).toEqual([{ name: "transition_completed" }]);
    expect(projected["ocel:objects"]).toEqual([
      {
        id: "wf:1",
        type: "Workflow",
        attributes: { standing: "ALIVE" },
        relationships: [{ objectId: "art:1", qualifier: "contains" }]
      },
      {
        id: "art:1",
        type: "Artifact",
        attributes: { standing: "ALIVE" }
      }
    ]);
    expect(projected["ocel:events"]).toEqual([
      {
        id: "e_00001",
        type: "transition_completed",
        time: "2026-11-28T00:00:00.000Z",
        attributes: { transition: "t1" },
        relationships: [{ objectId: "wf:1", qualifier: "workflow" }]
      }
    ]);
  });
});
