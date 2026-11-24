import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  runFoundryLoop,
  SjiraWorkOrderSource,
  type CourtVerdict,
  type ExitCode,
  type TransitionCourtAdapter
} from "../src/adapters/index.ts";

const ROOT = resolve(import.meta.dir, "..");
const ZCODE_JS = join(ROOT, "bin", "zcode.js");

function initTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "zcode-docs-court-"));
  writeFileSync(join(dir, "state.txt"), "broken\n");
  execFileSync("git", ["init"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "docs@local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "DocsCourt"], { cwd: dir });
  execFileSync("git", ["add", "state.txt"], { cwd: dir });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir });
  return dir;
}

describe("Executable Diátaxis capabilities court (real bin/zcode.js)", () => {
  test("Tutorial 1: foundry --dry-run emits PARTIAL_ALIVE (exit 2) and all documented receipt/OCEL artifacts", () => {
    const repo = initTempRepo();
    const outDir = join(repo, "out");
    const candidates = join(repo, "candidates.jsonl");
    writeFileSync(
      candidates,
      `${JSON.stringify({
        id: "WO-FIX-STATE",
        label: "Update state.txt to ok",
        objectType: "WorkOrder",
        targetFile: "state.txt",
        standing: "UNKNOWN"
      })}\n`
    );

    try {
      const r = spawnSync(
        "node",
        [ZCODE_JS, "foundry", "--dry-run", "--repo", repo, "--candidates", candidates, "--out-dir", outDir],
        { cwd: ROOT, encoding: "utf8" }
      );
      expect(r.status).toBe(2);
      const summary = JSON.parse(r.stdout) as {
        mode: string;
        repos: Array<{ aggregateStanding: string; loopReceipt: string }>;
      };
      expect(summary.mode).toBe("dry-run");
      expect(summary.repos[0]?.aggregateStanding).toBe("PARTIAL_ALIVE");

      for (const rel of [
        "loop_receipt.json",
        "ledger.jsonl",
        "ocel/cycle-1/powl-tree.json",
        "ocel/cycle-1/workflow.ocel.json",
        "ocel/cycle-1/replay-conformance.json"
      ]) {
        const p = join(outDir, rel);
        expect(existsSync(p)).toBe(true);
        if (rel.endsWith(".json")) {
          expect(() => JSON.parse(readFileSync(p, "utf8"))).not.toThrow();
        }
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("How-to: custom TransitionCourtAdapter refuses broken state and admits fixed state", async () => {
    const repo = initTempRepo();
    const outDir = join(repo, "out");
    const candidates = join(repo, "candidates.jsonl");
    writeFileSync(
      candidates,
      `${JSON.stringify({
        id: "WO-CUSTOM",
        label: "Pass custom court",
        objectType: "WorkOrder",
        targetFile: "state.txt",
        standing: "UNKNOWN"
      })}\n`
    );

    class StateOkCourt implements TransitionCourtAdapter {
      readonly name = "state-ok-court";
      async validateWriteScope(files: string[]): Promise<ExitCode> {
        return files.every((f) => !f.startsWith("vendor/")) ? 0 : 1;
      }
      async verifyPostTransition(workspaceDir: string): Promise<CourtVerdict> {
        const ok = readFileSync(join(workspaceDir, "state.txt"), "utf8").trim() === "ok";
        return {
          exitCode: ok ? 0 : 1,
          standing: ok ? "ALIVE" : "REFUSED",
          diagnostics: ok ? [] : ["state.txt != ok"],
          artifactDigests: {}
        };
      }
    }

    try {
      const source = new SjiraWorkOrderSource({
        cwd: repo,
        candidatesPath: candidates,
        ledgerPath: join(outDir, "ledger.jsonl"),
        outDir,
        enforceMinGgenAncestor: false
      });

      const refused = await runFoundryLoop({
        source,
        courts: [new StateOkCourt()],
        workspaceDir: repo,
        dryRun: false,
        maxCycles: 1,
        executor: async () => ({ ok: true, exitCode: 0, detail: "noop" })
      });
      expect(refused.aggregateStanding).toBe("REFUSED");
      expect(refused.exitCode).toBe(1);

      const admitted = await runFoundryLoop({
        source,
        courts: [new StateOkCourt()],
        workspaceDir: repo,
        dryRun: false,
        maxCycles: 1,
        executor: async () => {
          writeFileSync(join(repo, "state.txt"), "ok\n");
          return { ok: true, exitCode: 0, detail: "fixed" };
        }
      });
      expect(admitted.aggregateStanding).toBe("ALIVE");
      expect(admitted.exitCode).toBe(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("Reference: all documented subcommands respond cleanly", () => {
    const foundry = spawnSync("node", [ZCODE_JS, "foundry", "--help"], {
      cwd: ROOT,
      encoding: "utf8"
    });
    expect(foundry.status).toBe(0);
    expect(foundry.stdout).toContain("zcode foundry");

    const comp = spawnSync("node", [ZCODE_JS, "compliance", "info"], {
      cwd: ROOT,
      encoding: "utf8"
    });
    expect(comp.status).toBe(0);

    for (const sub of ["gall", "evidence", "parts"]) {
      const r = spawnSync("node", [ZCODE_JS, sub, "--help"], {
        cwd: ROOT,
        encoding: "utf8"
      });
      expect([0, 2]).toContain(r.status ?? -1);
      expect(`${r.stdout}${r.stderr}`.trim().length).toBeGreaterThan(0);
    }
  });

  test("How-to: compliance subcommands documented in enable-compliance-and-ocel-audit.md match real CLI", () => {
    const r = spawnSync("node", [ZCODE_JS, "compliance"], {
      cwd: ROOT,
      encoding: "utf8"
    });
    const out = `${r.stdout}\n${r.stderr}`;
    for (const sub of ["info", "risk-register", "annex-iv", "assess", "doc", "deployer-check", "fria-export"]) {
      expect(out).toContain(sub);
    }
  });
});
