import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { WorkflowDocument } from "../src/adapters/executors/index.ts";

const ROOT = resolve(import.meta.dir, "..");
const ZCODE_JS = join(ROOT, "bin", "zcode.js");
const EXAMPLES_DIR = join(ROOT, "examples", "workflows");

/**
 * Bind template placeholder endpoints to a real local HTTP server that speaks
 * MCP JSON-RPC 2.0 (`/mcp`), A2A (`/.well-known/agent.json` + `tasks/send`),
 * and REST/webhook endpoints, and replaces external scanner binaries with real
 * local `node -e` commands. Zero --dry-run.
 */
function bindTemplateToLiveServices(
  doc: WorkflowDocument,
  baseUrl: string,
  failHttp = false
): WorkflowDocument {
  const bound: WorkflowDocument = structuredClone(doc);
  for (const [id, spec] of Object.entries(bound.executors)) {
    if (spec.kind === "mcp") {
      spec.url = `${baseUrl}/mcp`;
      delete spec.command;
    } else if (spec.kind === "a2a") {
      spec.url = baseUrl;
      if (spec.fallbackUrls) spec.fallbackUrls = [baseUrl];
    } else if (spec.kind === "http") {
      spec.url = failHttp ? `${baseUrl}/fail` : `${baseUrl}/ok`;
      spec.expectedStatus = [200];
    } else if (spec.kind === "cmd") {
      if (spec.command[0] === "gitleaks" || spec.command[0] === "trivy") {
        spec.command = ["node", "-e", `console.log('${id}:clean')`];
      }
    }
  }
  return bound;
}

describe("Live Chicago JTBD workflow templates (zero --dry-run)", () => {
  const files = readdirSync(EXAMPLES_DIR)
    .filter((f) => f.endsWith(".json") && !f.startsWith("08-"))
    .sort();

  test("ships all 6 JTBD workflow templates", () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
  });

  test("refuses --dry-run fail-closed (exit 2)", async () => {
    const proc = Bun.spawn(["node", ZCODE_JS, "run", join(EXAMPLES_DIR, files[0]!), "--dry-run"], {
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe"
    });
    const status = await proc.exited;
    expect(status).toBe(2);
  });

  for (const file of files) {
    test(`${file} executes LIVE against real local MCP/A2A/HTTP/Cmd services -> ALIVE + OCEL 2.0 + Mermaid`, async () => {
      const server = Bun.serve({
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          if (url.pathname === "/.well-known/agent.json") {
            return Response.json({ name: `live-a2a-${file}`, version: "1.0.0" });
          }
          if (url.pathname === "/ok") {
            return Response.json({ ok: true });
          }
          if (url.pathname === "/fail") {
            return new Response("upstream failure", { status: 500 });
          }
          if (url.pathname === "/mcp") {
            const body = (await req.json()) as { id: number; params?: { name?: string } };
            return Response.json({
              jsonrpc: "2.0",
              id: body.id,
              result: { isError: false, content: [{ type: "text", text: `ok:${body.params?.name}` }] }
            });
          }
          const body = (await req.json()) as { id: string };
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: { id: body.id, status: { state: "completed" } }
          });
        }
      });

      const tmp = mkdtempSync(join(tmpdir(), "zcode-live-jtbd-"));
      const wfPath = join(tmp, file);
      const outDir = join(tmp, "out");
      const raw = JSON.parse(readFileSync(join(EXAMPLES_DIR, file), "utf8")) as WorkflowDocument;
      writeFileSync(wfPath, JSON.stringify(bindTemplateToLiveServices(raw, `http://127.0.0.1:${server.port}`), null, 2));

      try {
        const proc = Bun.spawn(["node", ZCODE_JS, "run", wfPath, "--out-dir", outDir], {
          cwd: ROOT,
          stdout: "pipe",
          stderr: "pipe"
        });
        const [status, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
        expect(status).toBe(0);
        const summary = JSON.parse(stdout) as {
          standing: string;
          fitness: number;
          soundTermination: boolean;
          mermaidPath: string;
        };
        expect(summary.standing).toBe("ALIVE");
        expect(summary.fitness).toBe(1);
        expect(summary.soundTermination).toBe(true);
        expect(existsSync(join(outDir, "run_receipt.json"))).toBe(true);
        expect(existsSync(join(outDir, "ocel", "workflow.ocel.json"))).toBe(true);
        expect(existsSync(summary.mermaidPath)).toBe(true);
        expect(readFileSync(summary.mermaidPath, "utf8")).toContain("flowchart LR");
      } finally {
        server.stop(true);
        rmSync(tmp, { recursive: true, force: true });
      }
    });
  }

  test("anti-vacuity: live HTTP 500 causes zcode run to fail closed with REFUSED (exit 1)", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("boom", { status: 500 })
    });
    const tmp = mkdtempSync(join(tmpdir(), "zcode-live-refuse-"));
    const wfPath = join(tmp, "refuse.json");
    const outDir = join(tmp, "out");
    const raw = JSON.parse(readFileSync(join(EXAMPLES_DIR, "02-incident-response-aimd.json"), "utf8")) as WorkflowDocument;
    writeFileSync(wfPath, JSON.stringify(bindTemplateToLiveServices(raw, `http://127.0.0.1:${server.port}`, true), null, 2));

    try {
      const proc = Bun.spawn(["node", ZCODE_JS, "run", wfPath, "--out-dir", outDir], {
        cwd: ROOT,
        stdout: "pipe",
        stderr: "pipe"
      });
      const [status, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
      expect(status).toBe(1);
      const summary = JSON.parse(stdout) as { standing: string };
      expect(summary.standing).toBe("REFUSED");
    } finally {
      server.stop(true);
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
