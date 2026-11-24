import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  executeA2aTransition,
  executeCommandTransition,
  executeHttpTransition,
  executeMcpTransition,
  type WorkflowDocument
} from "../src/adapters/executors/index.ts";

const ROOT = resolve(import.meta.dir, "..");
const ZCODE_JS = join(ROOT, "bin", "zcode.js");

const INLINE_MCP_SERVER = `
const readline = require("readline");
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05" } }) + "\\n");
  } else if (msg.method === "tools/call") {
    const fail = msg.params?.arguments?.fail === true;
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { isError: fail, content: [{ type: "text", text: fail ? "boom" : "ok" }] }
    }) + "\\n");
    process.exit(0);
  }
});
`;

describe("Universal MCP / A2A / HTTP / Command POWL runners (Chicago zero-mock)", () => {
  test("McpToolExecutor runs real stdio JSON-RPC 2.0 server and fails closed on isError=true", async () => {
    const ok = await executeMcpTransition({
      kind: "mcp",
      command: ["node", "-e", INLINE_MCP_SERVER],
      tool: "health_check",
      arguments: { fail: false }
    });
    expect(ok.ok).toBe(true);
    expect(ok.exitCode).toBe(0);
    expect(ok.detail).toContain("mcp:health_check:sha256=");

    const refused = await executeMcpTransition({
      kind: "mcp",
      command: ["node", "-e", INLINE_MCP_SERVER],
      tool: "health_check",
      arguments: { fail: true }
    });
    expect(refused.ok).toBe(false);
    expect(refused.exitCode).toBe(1);
    expect(refused.detail).toContain("isError=true");
  });

  test("A2aTaskExecutor discovers Agent Card, executes tasks/send, and signals 429 backpressure", async () => {
    let calls = 0;
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/.well-known/agent.json") {
          return Response.json({ name: "specialist-agent", version: "1.0.0" });
        }
        calls += 1;
        if (calls === 1) {
          return new Response("rate limited", { status: 429 });
        }
        const body = (await req.json()) as { id: string };
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { id: body.id, status: { state: "completed" } }
        });
      }
    });

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const bp = await executeA2aTransition({
        kind: "a2a",
        url: baseUrl,
        verifyAgentCard: true,
        message: "audit invoice #42"
      });
      expect(bp.ok).toBe(false);
      expect(bp.transportBackpressure).toBe(true);

      const ok = await executeA2aTransition({
        kind: "a2a",
        url: baseUrl,
        verifyAgentCard: true,
        message: "audit invoice #42"
      });
      expect(ok.ok).toBe(true);
      expect(ok.exitCode).toBe(0);
      expect(ok.detail).toContain("a2a:completed:sha256=");
    } finally {
      server.stop(true);
    }
  });

  test("Hybrid POWL workflow (cmd -> mcp -> a2a -> http) runs end-to-end via `node bin/zcode.js run --live`", async () => {
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/.well-known/agent.json") {
          return Response.json({ name: "a2a-peer" });
        }
        if (url.pathname === "/webhook") {
          return Response.json({ received: true });
        }
        const body = (await req.json()) as { id: string };
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { id: body.id, status: { state: "completed" } }
        });
      }
    });

    const tmp = mkdtempSync(join(tmpdir(), "zcode-hybrid-run-"));
    const wfPath = join(tmp, "workflow.json");
    const outDir = join(tmp, "out");
    const baseUrl = `http://127.0.0.1:${server.port}`;

    const doc: WorkflowDocument = {
      id: "hybrid-ops-demo",
      powl: {
        kind: "partial_order",
        id: "hybrid-ops-demo",
        children: [
          { kind: "activity", id: "step-cmd", label: "Deterministic check", objectType: "Artifact" },
          { kind: "activity", id: "step-mcp", label: "MCP tool call", objectType: "Artifact" },
          { kind: "activity", id: "step-a2a", label: "A2A specialist delegation", objectType: "Artifact" },
          { kind: "activity", id: "step-http", label: "Webhook notify", objectType: "Artifact" }
        ],
        order: [
          ["step-cmd", "step-mcp"],
          ["step-mcp", "step-a2a"],
          ["step-a2a", "step-http"]
        ]
      },
      executors: {
        "step-cmd": { kind: "cmd", command: ["node", "-e", "console.log('ok')"] },
        "step-mcp": { kind: "mcp", command: ["node", "-e", INLINE_MCP_SERVER], tool: "fetch_data" },
        "step-a2a": { kind: "a2a", url: baseUrl, verifyAgentCard: true, message: "classify risk" },
        "step-http": { kind: "http", url: `${baseUrl}/webhook`, method: "POST", body: { ok: true } }
      }
    };
    writeFileSync(wfPath, JSON.stringify(doc, null, 2));

    try {
      const proc = Bun.spawn(["node", ZCODE_JS, "run", wfPath, "--live", "--out-dir", outDir], {
        cwd: ROOT,
        stdout: "pipe",
        stderr: "pipe"
      });
      const [status, stdout] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text()
      ]);
      expect(status).toBe(0);
      const summary = JSON.parse(stdout) as {
        standing: string;
        fitness: number;
        soundTermination: boolean;
      };
      expect(summary.standing).toBe("ALIVE");
      expect(summary.fitness).toBe(1);
      expect(summary.soundTermination).toBe(true);
      expect(existsSync(join(outDir, "run_receipt.json"))).toBe(true);
      expect(existsSync(join(outDir, "ocel", "workflow.ocel.json"))).toBe(true);
    } finally {
      server.stop(true);
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("HttpTransitionExecutor and CommandTransitionExecutor fail closed on non-2xx / non-zero exit", async () => {
    const cmdFail = await executeCommandTransition({ kind: "cmd", command: ["node", "-e", "process.exit(3)"] });
    expect(cmdFail.ok).toBe(false);
    expect(cmdFail.exitCode).toBe(3);

    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("bad", { status: 500 })
    });
    try {
      const httpFail = await executeHttpTransition({ kind: "http", url: `http://127.0.0.1:${server.port}` });
      expect(httpFail.ok).toBe(false);
      expect(httpFail.exitCode).toBe(1);
    } finally {
      server.stop(true);
    }
  });
});
