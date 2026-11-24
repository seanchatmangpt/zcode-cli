/**
 * Deterministic HTTP / Webhook / GraphQL transition executor (zero LLM COGS).
 */

import { createHash } from "node:crypto";

import type { ExecutionOutcome } from "../../powl-ocel-orchestrator.ts";
import type { HttpTransitionSpec } from "./types.ts";

export async function executeHttpTransition(spec: HttpTransitionSpec): Promise<ExecutionOutcome> {
  const timeoutMs = spec.timeoutMs ?? 30_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const method = spec.method ?? (spec.body !== undefined ? "POST" : "GET");
    const headers: Record<string, string> = { ...(spec.headers ?? {}) };
    let body: string | undefined;
    if (spec.body !== undefined) {
      if (typeof spec.body === "string") {
        body = spec.body;
      } else {
        body = JSON.stringify(spec.body);
        if (!headers["content-type"] && !headers["Content-Type"]) {
          headers["content-type"] = "application/json";
        }
      }
    }

    const res = await fetch(spec.url, { method, headers, body, signal: controller.signal });
    const text = await res.text();

    if (res.status === 429 || res.status === 503) {
      return {
        ok: false,
        exitCode: 1,
        transportBackpressure: true,
        detail: `http backpressure (${res.status})`
      };
    }

    const allowed = spec.expectedStatus
      ? spec.expectedStatus.includes(res.status)
      : res.status >= 200 && res.status < 300;

    if (!allowed) {
      return {
        ok: false,
        exitCode: 1,
        detail: `http ${method} ${spec.url} returned ${res.status}: ${text.slice(0, 300)}`
      };
    }

    const sha = createHash("sha256").update(text).digest("hex").slice(0, 16);
    return {
      ok: true,
      exitCode: 0,
      detail: `http:${res.status}:sha256=${sha}`
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /abort|timeout/i.test(msg);
    return {
      ok: false,
      exitCode: 1,
      transportBackpressure: isTimeout,
      detail: `http error: ${msg}`
    };
  } finally {
    clearTimeout(timer);
  }
}
