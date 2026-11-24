import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const ZCODE_JS = join(ROOT, "bin", "zcode.js");
const EXAMPLES_DIR = join(ROOT, "examples", "workflows");

describe("Runnable JTBD workflow templates (examples/workflows/*.json)", () => {
  const files = readdirSync(EXAMPLES_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  test("ships all 6 JTBD workflow templates", () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });

  for (const file of files) {
    test(`${file} compiles to a sound Workflow Net and passes dry-run replay`, () => {
      const outDir = mkdtempSync(join(tmpdir(), "zcode-jtbd-"));
      try {
        const r = spawnSync(
          "node",
          [ZCODE_JS, "run", join(EXAMPLES_DIR, file), "--dry-run", "--out-dir", outDir],
          { cwd: ROOT, encoding: "utf8" }
        );
        // Honest standing: dry-run exits 2 (PARTIAL_ALIVE) with fitness === 1.0
        expect(r.status).toBe(2);
        const summary = JSON.parse(r.stdout) as {
          standing: string;
          fitness: number;
          soundTermination: boolean;
        };
        expect(summary.standing).toBe("PARTIAL_ALIVE");
        expect(summary.fitness).toBe(1);
        expect(summary.soundTermination).toBe(true);
        expect(existsSync(join(outDir, "run_receipt.json"))).toBe(true);
        expect(existsSync(join(outDir, "ocel", "workflow.ocel.json"))).toBe(true);
      } finally {
        rmSync(outDir, { recursive: true, force: true });
      }
    });
  }
});
