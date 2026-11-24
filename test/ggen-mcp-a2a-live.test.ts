import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const ZCODE_JS = join(ROOT, "bin", "zcode.js");
const GGEN_MCP_BIN = "/Users/sac/ggen/target/debug/ggen-mcp";
const WORKFLOW = join(ROOT, "examples", "workflows", "07-ggen-mcp-live.json");

describe("Live zcode run <-> real ~/ggen ggen-mcp binary (Chicago zero-mock)", () => {
  test("executes real ggen-mcp stdio tools via `node bin/zcode.js run` -> ALIVE + OCEL 2.0 + Mermaid", async () => {
    if (!existsSync(GGEN_MCP_BIN)) {
      console.warn(`LOUD_SKIP: ${GGEN_MCP_BIN} not built (run cargo build -p ggen-mcp --bin ggen-mcp in ~/ggen)`);
      return;
    }

    const outDir = mkdtempSync(join(tmpdir(), "zcode-ggen-mcp-live-"));
    try {
      const proc = Bun.spawn(["node", ZCODE_JS, "run", WORKFLOW, "--out-dir", outDir], {
        cwd: ROOT,
        stdout: "pipe",
        stderr: "pipe"
      });
      const [status, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text()
      ]);
      if (status !== 0) {
        throw new Error(`zcode run failed (exit ${status}): ${stderr || stdout}`);
      }
      const summary = JSON.parse(stdout) as {
        standing: string;
        fitness: number;
        soundTermination: boolean;
        ocelPath: string;
        mermaidPath: string;
      };
      expect(summary.standing).toBe("ALIVE");
      expect(summary.fitness).toBe(1);
      expect(summary.soundTermination).toBe(true);
      expect(existsSync(summary.ocelPath)).toBe(true);
      expect(existsSync(summary.mermaidPath)).toBe(true);
      expect(readFileSync(summary.mermaidPath, "utf8")).toContain("flowchart LR");
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
