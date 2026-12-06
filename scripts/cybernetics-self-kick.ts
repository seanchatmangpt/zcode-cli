#!/usr/bin/env bun
/**
 * Zero-LLM Self-Kicking Cybernetics Heartbeat (`com.sac.cybernetics-kick`)
 *
 * Runs every 300s under macOS launchd with zero LLM involvement on the loop edge:
 *   - Order 0 Conservation: /tmp/FMAM_STOP algedonic halt, O_EXCL tick lock with
 *     dead-PID reaping, and SHA-256 hash-chained self-kick.ndjson receipt trail.
 *   - Order 1 Homeostasis: skips duplicate kicks when run-operation-0xdec25.ts is
 *     actively progressing; reaps & re-kicks only on stall (>600s + 0 zcode children)
 *     or premature exit; verifies DARK_NOMINAL when CONVERGED_TWICE holds.
 */

import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { join, resolve } from "node:path";

export const ZCODE_ROOT = resolve(import.meta.dir, "..");
export const DEFAULT_TAI_ROOT = "/Users/sac/tai";
export const DEFAULT_STOP_PATH = "/tmp/FMAM_STOP";
export const GENESIS_SHA256 = "0".repeat(64);
export const STALL_THRESHOLD_SEC = 600;

export type SelfKickStanding =
  | "ALGEDONIC_HALT"
  | "DARK_NOMINAL"
  | "DRIFT_REKICK"
  | "ALIVE_IN_FLIGHT"
  | "STALL_REAPED_REKICK"
  | "KICKED";

export interface SelfKickTickRecord {
  seq: number;
  timestamp: string;
  standing: SelfKickStanding;
  coordinator_pids: number[];
  zcode_child_pids: number[];
  latest_log_age_s: number | null;
  spawned_pid: number | null;
  detail: string;
  prev_sha256: string;
  sha256: string;
}

export interface SelfKickOptions {
  repoRoot?: string;
  taiRoot?: string;
  outDir?: string;
  stopPath?: string;
  stallThresholdSec?: number;
  nowMs?: number;
  findCoordinatorPids?: () => number[];
  findChildPids?: () => number[];
  verifyGates?: () => { ok: boolean; detail: string };
  spawnCoordinator?: (outDir: string, repoRoot: string) => number;
  terminatePid?: (pid: number) => void;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function pgrepPids(pattern: string): number[] {
  const res = spawnSync("pgrep", ["-f", pattern], { encoding: "utf8" });
  if (res.status !== 0 || !res.stdout) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => Number.parseInt(line.trim(), 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
}

export function acquireExclusiveTickLock(lockPath: string): () => void {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, "wx");
      writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      closeSync(fd);
      return () => {
        try {
          unlinkSync(lockPath);
        } catch {
          // ignore already released
        }
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "EEXIST") throw err;
      try {
        const raw = JSON.parse(readFileSync(lockPath, "utf8")) as { pid?: number };
        if (raw.pid && isPidAlive(raw.pid)) {
          throw new Error(`SELF_KICK_LOCK_HELD pid=${raw.pid}`);
        }
        unlinkSync(lockPath);
      } catch (inner) {
        if (inner instanceof Error && inner.message.startsWith("SELF_KICK_LOCK_HELD")) {
          throw inner;
        }
        try {
          unlinkSync(lockPath);
        } catch {
          // ignore
        }
      }
    }
  }
  throw new Error("SELF_KICK_LOCK_CONTENTION");
}

export function computeLatestWaveLogAgeSec(outDir: string, nowMs = Date.now()): number | null {
  if (!existsSync(outDir)) return null;
  let newestMs = -1;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile() && st.mtimeMs > newestMs) {
        newestMs = st.mtimeMs;
      }
    }
  };
  for (const entry of readdirSync(outDir)) {
    if (entry.startsWith("wave-")) {
      const wavePath = join(outDir, entry);
      try {
        if (statSync(wavePath).isDirectory()) walk(wavePath);
      } catch {
        // ignore transient files
      }
    }
  }
  if (newestMs < 0) return null;
  return Math.max(0, Math.round((nowMs - newestMs) / 1000));
}

export function computeRecordSha256(
  fields: Omit<SelfKickTickRecord, "sha256">
): string {
  const canonical = JSON.stringify({
    seq: fields.seq,
    timestamp: fields.timestamp,
    standing: fields.standing,
    coordinator_pids: fields.coordinator_pids,
    zcode_child_pids: fields.zcode_child_pids,
    latest_log_age_s: fields.latest_log_age_s,
    spawned_pid: fields.spawned_pid,
    detail: fields.detail,
    prev_sha256: fields.prev_sha256
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function verifySelfKickChain(ndjsonPath: string): { ok: boolean; count: number; head: string } {
  if (!existsSync(ndjsonPath)) return { ok: true, count: 0, head: GENESIS_SHA256 };
  const lines = readFileSync(ndjsonPath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let expectedPrev = GENESIS_SHA256;
  let seq = 0;
  for (const line of lines) {
    seq += 1;
    const rec = JSON.parse(line) as SelfKickTickRecord;
    if (rec.seq !== seq || rec.prev_sha256 !== expectedPrev) {
      return { ok: false, count: seq, head: expectedPrev };
    }
    const { sha256, ...rest } = rec;
    const actual = computeRecordSha256(rest);
    if (actual !== sha256) {
      return { ok: false, count: seq, head: expectedPrev };
    }
    expectedPrev = sha256;
  }
  return { ok: true, count: seq, head: expectedPrev };
}

function appendHashChainedRecord(
  ndjsonPath: string,
  payload: Omit<SelfKickTickRecord, "seq" | "prev_sha256" | "sha256">
): SelfKickTickRecord {
  let prev = GENESIS_SHA256;
  let seq = 1;
  if (existsSync(ndjsonPath)) {
    const lines = readFileSync(ndjsonPath, "utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length > 0) {
      const last = JSON.parse(lines[lines.length - 1]!) as SelfKickTickRecord;
      prev = last.sha256;
      seq = last.seq + 1;
    }
  }
  const unsigned: Omit<SelfKickTickRecord, "sha256"> = {
    seq,
    ...payload,
    prev_sha256: prev
  };
  const record: SelfKickTickRecord = {
    ...unsigned,
    sha256: computeRecordSha256(unsigned)
  };
  const fd = openSync(ndjsonPath, "a");
  try {
    writeFileSync(fd, `${JSON.stringify(record)}\n`);
  } finally {
    closeSync(fd);
  }
  return record;
}

export function defaultVerifyGates(repoRoot: string, taiRoot: string): { ok: boolean; detail: string } {
  const ocel = spawnSync("bun", ["scripts/gen-ocel.ts", "--check"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 60_000
  });
  if (ocel.status !== 0) {
    return {
      ok: false,
      detail: `gen-ocel --check rc=${ocel.status}: ${(ocel.stderr || ocel.stdout || "").trim().slice(-200)}`
    };
  }
  if (existsSync(join(taiRoot, "lib", "tai", "viable_cli_governor", "operation_dec25.ex"))) {
    const beam = spawnSync(
      "elixir",
      ["-r", "lib/tai/viable_cli_governor/operation_dec25.ex", "scripts/run_operation_dec25.exs"],
      {
        cwd: taiRoot,
        encoding: "utf8",
        timeout: 60_000
      }
    );
    if (beam.status !== 0) {
      return {
        ok: false,
        detail: `tai operation_dec25 rc=${beam.status}: ${(beam.stderr || beam.stdout || "").trim().slice(-200)}`
      };
    }
  }
  return { ok: true, detail: "gen-ocel + tai operation_dec25 OK" };
}

export function defaultSpawnCoordinator(outDir: string, repoRoot: string): number {
  mkdirSync(outDir, { recursive: true });
  const logPath = join(outDir, "coordinator-kicked.log");
  const outFd = openSync(logPath, "a");
  try {
    const child = spawn(
      "bun",
      ["scripts/run-operation-0xdec25.ts", "--out-dir", outDir],
      {
        cwd: repoRoot,
        detached: true,
        stdio: ["ignore", outFd, outFd]
      }
    );
    child.unref();
    if (!child.pid) {
      throw new Error("spawnCoordinator produced no PID");
    }
    return child.pid;
  } finally {
    closeSync(outFd);
  }
}

export function runSelfKickTick(opts: SelfKickOptions = {}): SelfKickTickRecord {
  const repoRoot = opts.repoRoot ?? ZCODE_ROOT;
  const taiRoot = opts.taiRoot ?? DEFAULT_TAI_ROOT;
  const outDir = opts.outDir ?? join(repoRoot, "out", "operation-0xdec25");
  const stopPath = opts.stopPath ?? DEFAULT_STOP_PATH;
  const stallThresholdSec = opts.stallThresholdSec ?? STALL_THRESHOLD_SEC;
  const nowMs = opts.nowMs ?? Date.now();
  const findCoordinatorPids =
    opts.findCoordinatorPids ?? (() => pgrepPids("scripts/run-operation-0xdec25\\.ts"));
  const findChildPids = opts.findChildPids ?? (() => pgrepPids("bin/zcode\\.js"));
  const verifyGates = opts.verifyGates ?? (() => defaultVerifyGates(repoRoot, taiRoot));
  const spawnCoordinator = opts.spawnCoordinator ?? defaultSpawnCoordinator;
  const terminatePid =
    opts.terminatePid ??
    ((pid: number) => {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // already dead
      }
    });

  mkdirSync(outDir, { recursive: true });
  const releaseLock = acquireExclusiveTickLock(join(outDir, "self-kick.lock"));
  const ndjsonPath = join(outDir, "self-kick.ndjson");

  try {
    const timestamp = new Date(nowMs).toISOString();
    const coordPids = findCoordinatorPids();
    const childPids = findChildPids();
    const logAgeSec = computeLatestWaveLogAgeSec(outDir, nowMs);

    if (existsSync(stopPath)) {
      return appendHashChainedRecord(ndjsonPath, {
        timestamp,
        standing: "ALGEDONIC_HALT",
        coordinator_pids: coordPids,
        zcode_child_pids: childPids,
        latest_log_age_s: logAgeSec,
        spawned_pid: null,
        detail: `algedonic stop file present at ${stopPath}`
      });
    }

    const ledgerPath = join(outDir, "sovereign-ledger.json");
    let ledgerStatus: string | undefined;
    if (existsSync(ledgerPath)) {
      try {
        const parsed = JSON.parse(readFileSync(ledgerPath, "utf8")) as { status?: string };
        ledgerStatus = parsed.status;
      } catch {
        ledgerStatus = undefined;
      }
    }

    if (ledgerStatus === "CONVERGED_TWICE" && coordPids.length === 0) {
      const gate = verifyGates();
      if (gate.ok) {
        return appendHashChainedRecord(ndjsonPath, {
          timestamp,
          standing: "DARK_NOMINAL",
          coordinator_pids: coordPids,
          zcode_child_pids: childPids,
          latest_log_age_s: logAgeSec,
          spawned_pid: null,
          detail: gate.detail
        });
      }
      const spawnedPid = spawnCoordinator(outDir, repoRoot);
      return appendHashChainedRecord(ndjsonPath, {
        timestamp,
        standing: "DRIFT_REKICK",
        coordinator_pids: coordPids,
        zcode_child_pids: childPids,
        latest_log_age_s: logAgeSec,
        spawned_pid: spawnedPid,
        detail: `post-convergence drift detected (${gate.detail}); re-kicked pid=${spawnedPid}`
      });
    }

    if (coordPids.length > 0) {
      const activeProgress =
        childPids.length > 0 || logAgeSec === null || logAgeSec <= stallThresholdSec;
      if (activeProgress) {
        return appendHashChainedRecord(ndjsonPath, {
          timestamp,
          standing: "ALIVE_IN_FLIGHT",
          coordinator_pids: coordPids,
          zcode_child_pids: childPids,
          latest_log_age_s: logAgeSec,
          spawned_pid: null,
          detail: `coordinator active pids=[${coordPids.join(",")}] zcode_children=${childPids.length} log_age_s=${logAgeSec}`
        });
      }
      for (const pid of coordPids) terminatePid(pid);
      const spawnedPid = spawnCoordinator(outDir, repoRoot);
      return appendHashChainedRecord(ndjsonPath, {
        timestamp,
        standing: "STALL_REAPED_REKICK",
        coordinator_pids: coordPids,
        zcode_child_pids: childPids,
        latest_log_age_s: logAgeSec,
        spawned_pid: spawnedPid,
        detail: `reaped stalled coordinator pids=[${coordPids.join(",")}] (log_age_s=${logAgeSec}) and re-kicked pid=${spawnedPid}`
      });
    }

    const spawnedPid = spawnCoordinator(outDir, repoRoot);
    return appendHashChainedRecord(ndjsonPath, {
      timestamp,
      standing: "KICKED",
      coordinator_pids: coordPids,
      zcode_child_pids: childPids,
      latest_log_age_s: logAgeSec,
      spawned_pid: spawnedPid,
      detail: `no active coordinator found (prior ledger=${ledgerStatus ?? "none"}); kicked pid=${spawnedPid}`
    });
  } finally {
    releaseLock();
  }
}

if (import.meta.main) {
  const rec = runSelfKickTick();
  console.log(JSON.stringify(rec));
  process.exit(0);
}
