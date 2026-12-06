import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  checkChatman5Structural,
  checkReceiptIntegrity,
} from "../scripts/validate-receipts.ts";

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
