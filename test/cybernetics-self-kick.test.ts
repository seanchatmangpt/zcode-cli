import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  acquireExclusiveTickLock,
  runSelfKickTick,
  verifySelfKickChain
} from "../scripts/cybernetics-self-kick.ts";

function cleanupTree(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) cleanupTree(full);
    else unlinkSync(full);
  }
  rmdirSync(dir);
}

describe("Zero-LLM Self-Kicking Cybernetics Heartbeat (zero mocks)", () => {
  test("algedonic stop file halts immediately without spawning", () => {
    const tmp = mkdtempSync(join(tmpdir(), "cyber-kick-stop-"));
    try {
      const stopFile = join(tmp, "FMAM_STOP");
      const outDir = join(tmp, "out");
      writeFileSync(stopFile, "stop\n");

      let spawned = false;
      const rec = runSelfKickTick({
        outDir,
        stopPath: stopFile,
        findCoordinatorPids: () => [],
        findChildPids: () => [],
        spawnCoordinator: () => {
          spawned = true;
          return 99999;
        }
      });

      expect(rec.standing).toBe("ALGEDONIC_HALT");
      expect(rec.spawned_pid).toBeNull();
      expect(spawned).toBe(false);
      expect(verifySelfKickChain(join(outDir, "self-kick.ndjson"))).toEqual({
        ok: true,
        count: 1,
        head: rec.sha256
      });
    } finally {
      cleanupTree(tmp);
    }
  });

  test("live coordinator with fresh wave log returns ALIVE_IN_FLIGHT and refuses duplicate kick", () => {
    const tmp = mkdtempSync(join(tmpdir(), "cyber-kick-live-"));
    try {
      const outDir = join(tmp, "out");
      const logDir = join(outDir, "wave-1", "phase-b", "logs");
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(logDir, "A10.log"), "NICE_SEAL\n");

      let spawned = false;
      const rec = runSelfKickTick({
        outDir,
        stopPath: join(tmp, "NO_STOP"),
        findCoordinatorPids: () => [4242],
        findChildPids: () => [],
        spawnCoordinator: () => {
          spawned = true;
          return 99999;
        }
      });

      expect(rec.standing).toBe("ALIVE_IN_FLIGHT");
      expect(rec.spawned_pid).toBeNull();
      expect(spawned).toBe(false);
    } finally {
      cleanupTree(tmp);
    }
  });

  test("absent coordinator kicks once, chains SHA-256 receipts, and CONVERGED_TWICE verifies DARK_NOMINAL", () => {
    const tmp = mkdtempSync(join(tmpdir(), "cyber-kick-chain-"));
    try {
      const outDir = join(tmp, "out");
      const stopPath = join(tmp, "NO_STOP");

      // Tick 1: absent coordinator -> KICKED
      const r1 = runSelfKickTick({
        outDir,
        stopPath,
        nowMs: 1_700_000_000_000,
        findCoordinatorPids: () => [],
        findChildPids: () => [],
        spawnCoordinator: () => 5150
      });
      expect(r1.standing).toBe("KICKED");
      expect(r1.spawned_pid).toBe(5150);

      // Tick 2: stalled coordinator (>600s and 0 children) -> STALL_REAPED_REKICK
      const logDir = join(outDir, "wave-1", "phase-b", "logs");
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(logDir, "A01.log"), "old\n");
      const logMtimeMs = statSync(join(logDir, "A01.log")).mtimeMs;

      const terminated: number[] = [];
      const r2 = runSelfKickTick({
        outDir,
        stopPath,
        nowMs: logMtimeMs + 700_000,
        stallThresholdSec: 600,
        findCoordinatorPids: () => [5150],
        findChildPids: () => [],
        terminatePid: (pid) => terminated.push(pid),
        spawnCoordinator: () => 6160
      });
      expect(terminated).toEqual([5150]);
      expect(r2.standing).toBe("STALL_REAPED_REKICK");
      expect(r2.spawned_pid).toBe(6160);
      expect(r2.prev_sha256).toBe(r1.sha256);

      // Tick 3: CONVERGED_TWICE + healthy gates -> DARK_NOMINAL without spawn
      writeFileSync(join(outDir, "sovereign-ledger.json"), JSON.stringify({ status: "CONVERGED_TWICE" }));
      let spawnedOnNominal = false;
      const r3 = runSelfKickTick({
        outDir,
        stopPath,
        nowMs: logMtimeMs + 750_000,
        findCoordinatorPids: () => [],
        findChildPids: () => [],
        verifyGates: () => ({ ok: true, detail: "gen-ocel + tai OK" }),
        spawnCoordinator: () => {
          spawnedOnNominal = true;
          return 7777;
        }
      });
      expect(r3.standing).toBe("DARK_NOMINAL");
      expect(spawnedOnNominal).toBe(false);
      expect(r3.prev_sha256).toBe(r2.sha256);

      const ndjsonPath = join(outDir, "self-kick.ndjson");
      expect(verifySelfKickChain(ndjsonPath)).toEqual({
        ok: true,
        count: 3,
        head: r3.sha256
      });

      // Anti-vacuity: 1-byte tamper breaks the hash chain
      const tampered = readFileSync(ndjsonPath, "utf8").replace("KICKED", "HACKED");
      writeFileSync(ndjsonPath, tampered);
      expect(verifySelfKickChain(ndjsonPath).ok).toBe(false);
    } finally {
      cleanupTree(tmp);
    }
  });

  test("acquireExclusiveTickLock reaps dead-PID stale lock and blocks live holder", () => {
    const tmp = mkdtempSync(join(tmpdir(), "cyber-kick-lock-"));
    try {
      const lockPath = join(tmp, "self-kick.lock");
      writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999 }));
      const release = acquireExclusiveTickLock(lockPath);
      try {
        expect(() => acquireExclusiveTickLock(lockPath)).toThrow("SELF_KICK_LOCK_HELD");
      } finally {
        release();
      }
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      cleanupTree(tmp);
    }
  });
});
