/**
 * A2A (Agent-to-Agent) JSON-RPC transition executor.
 *
 * Supports optional Agent Card discovery (`/.well-known/agent.json`),
 * `tasks/send` dispatch, failover across `fallbackUrls`, and Kingman/AIMD
 * transport backpressure on 429/503/timeouts.
 */

import { createHash, randomUUID } from "node:crypto";

import type { ExecutionOutcome } from "../../powl-ocel-orchestrator.ts";
import type { A2aTransitionSpec } from "./types.ts";

interface A2aJsonRpcResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: {
    id?: string;
    status?: { state?: string; message?: unknown };
    artifacts?: unknown[];
  };
  error?: { code?: number; message?: string };
}

export async function executeA2aTransition(spec: A2aTransitionSpec): Promise<ExecutionOutcome> {
  const urls = [spec.url, ...(spec.fallbackUrls ?? [])];
  let lastOutcome: ExecutionOutcome = { ok: false, exitCode: 2, detail: "a2a: no peer urls configured" };

  for (const baseUrl of urls) {
    const outcome = await executeA2aSinglePeer(baseUrl, spec);
    if (outcome.ok) return outcome;
    lastOutcome = outcome;
    // If transport backpressure on primary and no fallback succeeds, preserve backpressure flag.
  }
  return lastOutcome;
}

async function executeA2aSinglePeer(
  baseUrl: string,
  spec: A2aTransitionSpec
): Promise<ExecutionOutcome> {
  const timeoutMs = spec.timeoutMs ?? 30_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const trimmedBase = baseUrl.replace(/\/+$/, "");

    if (spec.verifyAgentCard) {
      const cardRes = await fetch(`${trimmedBase}/.well-known/agent.json`, {
        headers: spec.headers,
        signal: controller.signal
      });
      if (cardRes.status === 429 || cardRes.status === 503) {
        return {
          ok: false,
          exitCode: 1,
          transportBackpressure: true,
          detail: `a2a agent-card backpressure (${cardRes.status})`
        };
      }
      if (!cardRes.ok) {
        return {
          ok: false,
          exitCode: 1,
          detail: `a2a agent-card discovery failed (${cardRes.status})`
        };
      }
      const card = (await cardRes.json()) as { name?: string };
      if (!card || typeof card.name !== "string") {
        return { ok: false, exitCode: 1, detail: "a2a agent-card missing name" };
      }
    }

    const rpcUrl = spec.rpcPath
      ? `${trimmedBase}/${spec.rpcPath.replace(/^\/+/, "")}`
      : trimmedBase;
    const taskId = `task_${randomUUID()}`;
    const payload = {
      jsonrpc: "2.0",
      id: taskId,
      method: "tasks/send",
      params: {
        id: taskId,
        message: {
          role: "user",
          parts: [{ type: "text", text: spec.message }]
        },
        metadata: spec.metadata ?? {}
      }
    };

    const res = await fetch(rpcUrl, {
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
        detail: `a2a peer backpressure (${res.status})`
      };
    }
    if (!res.ok) {
      return { ok: false, exitCode: 1, detail: `a2a http ${res.status}: ${text.slice(0, 400)}` };
    }

    let parsed: A2aJsonRpcResponse;
    try {
      parsed = JSON.parse(text) as A2aJsonRpcResponse;
    } catch {
      return { ok: false, exitCode: 1, detail: `a2a invalid JSON: ${text.slice(0, 300)}` };
    }

    if (parsed.error) {
      return {
        ok: false,
        exitCode: 1,
        detail: `a2a rpc error (${parsed.error.code ?? "?"}): ${parsed.error.message ?? "unknown"}`
      };
    }

    const state = parsed.result?.status?.state ?? "completed";
    if (state === "failed" || state === "canceled" || state === "rejected") {
      return {
        ok: false,
        exitCode: 1,
        detail: `a2a task ${taskId} terminal state=${state}`
      };
    }

    const sha = createHash("sha256").update(text).digest("hex").slice(0, 16);
    return {
      ok: true,
      exitCode: 0,
      detail: `a2a:${state}:sha256=${sha}`
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /abort|timeout/i.test(msg);
    return {
      ok: false,
      exitCode: 1,
      transportBackpressure: isTimeout,
      detail: `a2a error: ${msg}`
    };
  } finally {
    clearTimeout(timer);
  }
}
