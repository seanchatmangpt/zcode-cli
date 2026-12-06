import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ZCODE_ROOT = resolve(import.meta.dir, "..");
const ZCODE_JS = join(ZCODE_ROOT, "bin", "zcode.js");
const WORKFLOW_JSON = join(ZCODE_ROOT, "examples", "workflows", "10-aleph-v27-dflss-black-belt.json");

const FMAM_ROOT = "/Users/sac/fmam";
const WASM_PATH = join(FMAM_ROOT, "dist", "fmam.wasm");
const CLI_PATH = join(FMAM_ROOT, "wrappers", "cli", "fmam.mjs");
const WORKBOOK_DIR = join(FMAM_ROOT, "docs", "dflss-workbook");
const RUNNER_PATH = join(WORKBOOK_DIR, "run_workbook.mjs");
const LABS_DIR = join(WORKBOOK_DIR, "labs");

const STUB_WASM_BYTES = 124_913;
const FLOOR_BYTES = 50 * 1024 * 1024;

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const d of tempDirs) {
    rmSync(d, { recursive: true, force: true });
  }
});

describe("Aleph v27.1.1 DfLSS Black Belt Workbook + live zcode run (zero mocks)", () => {
  test("real dist/fmam.wasm subject exists and meets Gate-0 floor", () => {
    expect(existsSync(WASM_PATH)).toBe(true);
    const sz = statSync(WASM_PATH).size;
    expect(sz).not.toBe(STUB_WASM_BYTES);
    expect(sz).toBeGreaterThanOrEqual(FLOOR_BYTES);
  });

  test("ships all 48 lab JSON files (47 active ops 0x0410..0x043F + 0x042F canary) across day01..day10", () => {
    const ops = new Set<number>();
    let totalFiles = 0;
    for (let d = 1; d <= 10; d += 1) {
      const dayDir = join(LABS_DIR, `day${String(d).padStart(2, "0")}`);
      expect(existsSync(dayDir)).toBe(true);
      const files = readdirSync(dayDir).filter((f) => f.endsWith(".json"));
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) {
        totalFiles += 1;
        const m = f.match(/^0x([0-9a-fA-F]{4})-/);
        expect(m).not.toBeNull();
        ops.add(Number.parseInt(m![1]!, 16));
      }
    }
    expect(totalFiles).toBe(48);
    expect(ops.size).toBe(48);
    for (let op = 0x0410; op <= 0x043f; op += 1) {
      expect(ops.has(op)).toBe(true);
    }
  });

  test("run_workbook.mjs --all executes all 47 active ops, verifies 0x042F->0xE501 canary, 0x043F ALIVE, 0xE503 tamper & CLI verify", () => {
    const outDir = makeTmp("aleph-workbook-all-");
    const run = spawnSync("node", [RUNNER_PATH, "--all", "--out", outDir], {
      cwd: FMAM_ROOT,
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    const receipt = JSON.parse(run.stdout) as {
      standing: string;
      activeOpcodesExecuted: number;
      canary0x042FRefused: boolean;
      determinismVerified: boolean;
      capstoneVerdict: string;
      capstoneReceiptBlake3: string;
      tamper0xE503Refused: boolean;
      phaseCounts: Record<string, number>;
      executed: Array<{
        op: string;
        status: string;
        verifyStatus?: string;
        receipt_blake3?: string;
        canaryRefused?: boolean;
      }>;
    };

    expect(receipt.standing).toBe("ALIVE");
    expect(receipt.activeOpcodesExecuted).toBe(47);
    expect(receipt.canary0x042FRefused).toBe(true);
    expect(receipt.determinismVerified).toBe(true);
    expect(receipt.capstoneVerdict).toBe("ALIVE");
    expect(receipt.capstoneReceiptBlake3).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt.tamper0xE503Refused).toBe(true);
    expect(receipt.phaseCounts).toEqual({
      define: 4,
      measure: 12,
      explore: 15,
      develop: 13,
      implement: 2,
    });

    for (const row of receipt.executed) {
      if (row.op === "0x042F") {
        expect(row.status).toBe("0xE501");
        expect(row.canaryRefused).toBe(true);
      } else {
        expect(row.status).toBe("0x0000");
        expect(row.verifyStatus).toBe("0x0000");
        expect(row.receipt_blake3).toMatch(/^[0-9a-f]{64}$/);
      }
    }

    const capstonePath = join(outDir, "capstone.fmam");
    expect(existsSync(capstonePath)).toBe(true);
    const cliVerify = spawnSync("node", [CLI_PATH, "verify", capstonePath], {
      cwd: FMAM_ROOT,
      encoding: "utf8",
    });
    expect(cliVerify.status).toBe(0);
    expect(cliVerify.stdout.trim()).toBe("ALIVE");
  });

  test("live `zcode run` executes 10-aleph-v27-dflss-black-belt.json -> ALIVE + fitness=1 + OCEL 2.0 + Mermaid", () => {
    const outDir = makeTmp("aleph-zcode-run-");
    const run = spawnSync("node", [ZCODE_JS, "run", WORKFLOW_JSON, "--out-dir", outDir], {
      cwd: ZCODE_ROOT,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(run.status).toBe(0);
    const summary = JSON.parse(run.stdout) as {
      standing: string;
      exitCode: number;
      fitness: number;
      soundTermination: boolean;
      ocelPath: string;
      mermaidPath: string;
    };
    expect(summary.standing).toBe("ALIVE");
    expect(summary.exitCode).toBe(0);
    expect(summary.fitness).toBe(1);
    expect(summary.soundTermination).toBe(true);
    expect(existsSync(join(outDir, "run_receipt.json"))).toBe(true);
    expect(existsSync(summary.ocelPath)).toBe(true);
    expect(existsSync(summary.mermaidPath)).toBe(true);
    expect(readFileSync(summary.mermaidPath, "utf8")).toContain("flowchart LR");
  });
});
