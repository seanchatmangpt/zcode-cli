/**
 * MCP (Model Context Protocol) JSON-RPC 2.0 transition executor.
 *
 * Supports both stdio MCP servers (spawned with shell: false) and HTTP JSON-RPC
 * MCP endpoints. Maps 429/503/timeouts to transportBackpressure for Kingman/AIMD
 * and fails closed when result.isError === true or JSON-RPC returns an error.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import type { ExecutionOutcome } from "../../powl-ocel-orchestrator.ts";
import type { McpTransitionSpec } from "./types.ts";

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string | null;
  result?: {
    isError?: boolean;
    content?: unknown;
    [k: string]: unknown;
  };
  error?: { code?: number; message?: string };
}

export async function executeMcpTransition(spec: McpTransitionSpec): Promise<ExecutionOutcome> {
  const timeoutMs = spec.timeoutMs ?? 30_000;
  if (spec.url) {
    return await executeMcpHttp(spec, timeoutMs);
  }
  if (spec.command && spec.command.length > 0) {
    return await executeMcpStdio(spec, timeoutMs);
  }
  return {
    ok: false,
    exitCode: 2,
    detail: "mcp executor requires either `command` (stdio) or `url` (HTTP)"
  };
}

async function executeMcpHttp(spec: McpTransitionSpec, timeoutMs: number): Promise<ExecutionOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const payload = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: spec.tool, arguments: spec.arguments ?? {} }
    };
    const res = await fetch(spec.url!, {
      method: "POST",
      headers: { "content-type": "application/json", ...(spec.headers ?? {}) },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    if (res.status === 429 || res.status === 503) {
      return {
        ok: false,
        exitCode: 1,
        transportBackpressure: true,
        detail: `mcp http backpressure (${res.status})`
      };
    }
    if (!res.ok) {
      return { ok: false, exitCode: 1, detail: `mcp http ${res.status}: ${text.slice(0, 400)}` };
    }
    return evaluateMcpJsonRpc(text, spec.tool);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /abort|timeout/i.test(msg);
    return {
      ok: false,
      exitCode: 1,
      transportBackpressure: isTimeout,
      detail: `mcp http error: ${msg}`
    };
  } finally {
    clearTimeout(timer);
  }
}

async function executeMcpStdio(spec: McpTransitionSpec, timeoutMs: number): Promise<ExecutionOutcome> {
  const [bin, ...args] = spec.command!;
  return await new Promise<ExecutionOutcome>((resolve) => {
    const child = spawn(bin!, args, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: false
    });

    let buf = "";
    let stderr = "";
    let settled = false;

    const finish = (outcome: ExecutionOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {
        // already exited
      }
      resolve(outcome);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        exitCode: 1,
        transportBackpressure: true,
        detail: `mcp stdio timeout after ${timeoutMs}ms (${spec.tool})`
      });
    }, timeoutMs);

    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });

    child.stdout.on("data", (chunk) => {
      buf += String(chunk);
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as JsonRpcResponse;
          if (parsed.id === 2) {
            finish(evaluateMcpJsonRpc(trimmed, spec.tool));
            return;
          }
        } catch {
          // ignore non-JSON log lines
        }
      }
    });

    child.on("error", (err) => {
      finish({ ok: false, exitCode: 2, detail: `mcp stdio spawn error: ${err.message}` });
    });

    child.on("close", (code) => {
      if (!settled) {
        finish({
          ok: false,
          exitCode: code ?? 1,
          detail: `mcp stdio closed before response (code ${code}): ${stderr.slice(-400)}`
        });
      }
    });

    // Send initialize + notifications/initialized + tools/call as newline-delimited JSON-RPC 2.0 (rmcp compatible)
    const initMsg = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "zcode-cli", version: "27.1.1" }
      }
    });
    const initializedNote = JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
      params: {}
    });
    const callMsg = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: spec.tool, arguments: spec.arguments ?? {} }
    });
    child.stdin.write(`${initMsg}\n${initializedNote}\n${callMsg}\n`);
  });
}

function evaluateMcpJsonRpc(raw: string, tool: string): ExecutionOutcome {
  let parsed: JsonRpcResponse;
  try {
    parsed = JSON.parse(raw) as JsonRpcResponse;
  } catch {
    return { ok: false, exitCode: 1, detail: `mcp invalid JSON response: ${raw.slice(0, 300)}` };
  }
  if (parsed.error) {
    return {
      ok: false,
      exitCode: 1,
      detail: `mcp rpc error (${parsed.error.code ?? "?"}): ${parsed.error.message ?? "unknown"}`
    };
  }
  if (parsed.result?.isError) {
    return {
      ok: false,
      exitCode: 1,
      detail: `mcp tool ${tool} returned isError=true: ${JSON.stringify(parsed.result.content ?? "").slice(0, 300)}`
    };
  }
  const sha = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  return {
    ok: true,
    exitCode: 0,
    detail: `mcp:${tool}:sha256=${sha}`
  };
}
