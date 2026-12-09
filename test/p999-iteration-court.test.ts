import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { copyIfChanged, relocateWithStats } from "../scripts/gen-ocel.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");

describe("sub5s p99.9 iteration court & write-if-changed physics (zero mocks)", () => {
  test("copyIfChanged preserves mtime when bytes match and updates when bytes differ", () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-copyifchanged-"));
    try {
      const src = join(dir, "src.ts");
      const dst = join(dir, "dst.ts");
      const v1 = "// projection v1\nexport const X = 1;\n";
      const v2 = "// projection v2\nexport const X = 2;\n";
      writeFileSync(src, v1, "utf8");

      // Initial write must create dest and return true
      expect(copyIfChanged(src, dst)).toBe(true);
      expect(readFileSync(dst, "utf8")).toBe(v1);

      // Pin historical mtime on dst so sub-millisecond clock resolution cannot mask a rewrite
      const pastDate = new Date(1_700_000_000_000);
      utimesSync(dst, pastDate, pastDate);
      const pinnedMtime = statSync(dst).mtimeMs;

      // Identical bytes must skip write and preserve exact mtimeMs
      expect(copyIfChanged(src, dst)).toBe(false);
      expect(statSync(dst).mtimeMs).toBe(pinnedMtime);

      // Distinct bytes must overwrite and return true
      writeFileSync(src, v2, "utf8");
      expect(copyIfChanged(src, dst)).toBe(true);
      expect(readFileSync(dst, "utf8")).toBe(v2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("relocateWithStats skips rewriting unchanged generated artifacts on second pass", () => {
    const packWork = mkdtempSync(join(tmpdir(), "zcode-packwork-"));
    const outDir = mkdtempSync(join(tmpdir(), "zcode-packout-"));
    try {
      const mapping: Record<string, string> = {
        "src/pi_ocel_tap/ts/tap.ts": "ocel.ts",
        "src/st_fsm/fsm.ts": "loop.ts",
        "src/es/chain.ts": "receipt.ts",
        "schemas/shacl_projection.schema.json": "schemas.json",
        "src/pi_ocel_tap/py/tap.py": "py/ocel.py",
        "src/st_fsm/fsm.py": "py/loop.py",
        "src/es/chain.py": "py/receipt.py",
      };
      for (const [from, to] of Object.entries(mapping)) {
        const dest = join(packWork, from);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, readFileSync(join(REPO_ROOT, "src", "generated", to)));
      }

      const pass1 = relocateWithStats(packWork, outDir);
      expect(pass1.updated.length).toBe(7);
      expect(pass1.skipped.length).toBe(0);

      const pass2 = relocateWithStats(packWork, outDir);
      expect(pass2.updated.length).toBe(0);
      expect(pass2.skipped.length).toBe(7);
    } finally {
      rmSync(packWork, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test("anti-vacuity: p999_build_court.py gate fails closed with 0xE532 / GATE_P999_EXCEEDED on budget overrun", () => {
    const res = spawnSync(
      "python3",
      [
        join(REPO_ROOT, "scripts", "p999_build_court.py"),
        "gate",
        "--budget-ms",
        "1",
        "--label",
        "anti-vacuity-overrun",
        "--",
        "python3",
        "-c",
        "import time; time.sleep(0.05)",
      ],
      { cwd: REPO_ROOT, encoding: "utf8" }
    );
    expect(res.status).not.toBe(0);
    expect(`${res.stdout}\n${res.stderr}`).toContain("0xE532");
    expect(`${res.stdout}\n${res.stderr}`).toContain("GATE_P999_EXCEEDED");
  });

  test("sub5s-p999-iteration-court.js passes node --check and --verify-topology (100 lanes 40/20/20/20)", () => {
    const jsPath = join(REPO_ROOT, "scripts", "sub5s-p999-iteration-court.js");
    const chk = spawnSync("node", ["--check", jsPath], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(chk.status).toBe(0);

    const topo = spawnSync("node", [jsPath, "--verify-topology"], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(topo.status).toBe(0);
    expect(topo.stdout).toContain('"totalLanes":100');
    expect(topo.stdout).toContain('"1":40,"2":20,"3":20,"4":20');
  });

  test("Justfile exposes sole-interface fast-loop, frozen-gate, p999-court, p999-smoke, and constitution-gates", () => {
    expect(existsSync(join(REPO_ROOT, "Justfile"))).toBe(true);
    const jlist = spawnSync("just", ["--list"], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(jlist.status).toBe(0);
    for (const recipe of ["fast-loop", "frozen-gate", "p999-court", "p999-smoke", "constitution-gates"]) {
      expect(jlist.stdout).toContain(recipe);
    }
  });
});
