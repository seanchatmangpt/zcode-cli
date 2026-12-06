#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

interface PerfettoEvent {
  name: string;
  cat?: string;
  ph: "M" | "X" | "C" | "I" | "b" | "e";
  ts?: number;
  dur?: number;
  pid: number;
  tid?: number;
  s?: "g" | "p" | "t";
  args?: Record<string, unknown>;
}

interface ParsedRequest {
  workerId: string;
  turnIndex: number;
  startUs: number;
  durationMs: number;
  connectMs: number;
  ttftMs: number;
  streamMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  status429: boolean;
  timeout: boolean;
  retryAfterMs: number;
  rpmRatio: number | null;
  tpmRatio: number | null;
}

interface ParsedToolCall {
  workerId: string;
  name: string;
  startUs: number;
  durationMs: number;
  blocked: boolean;
}

function escapeXml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderFlameSvg(
  title: string,
  unit: string,
  folded: Map<string, { value: number; count: number }>
): string {
  const entries = [...folded.entries()].filter(([, v]) => v.value > 0);
  const total = entries.reduce((acc, [, v]) => acc + v.value, 0) || 1;

  // Build level -> merged boxes
  const maxDepth = entries.reduce((m, [k]) => Math.max(m, k.split(";").length), 1);
  const width = 1200;
  const rowH = 22;
  const padTop = 44;
  const padBottom = 24;
  const height = padTop + (maxDepth + 1) * rowH + padBottom;

  // Aggregate by prefix at each depth
  const prefixTotals = new Map<string, { value: number; count: number }>();
  for (const [stack, meta] of entries) {
    const parts = stack.split(";");
    for (let d = 1; d <= parts.length; d++) {
      const key = parts.slice(0, d).join(";");
      const cur = prefixTotals.get(key) ?? { value: 0, count: 0 };
      cur.value += meta.value;
      cur.count += meta.count;
      prefixTotals.set(key, cur);
    }
  }

  const palette = ["#e05a47", "#e8833a", "#f0ad4e", "#5cb85c", "#428bca", "#8e6bbf"];
  const rects: string[] = [];

  // Root bar
  const rootY = height - padBottom - rowH;
  rects.push(
    `<g><title>all: ${total.toFixed(1)} ${unit} (100.0%)</title>` +
      `<rect x="10" y="${rootY}" width="${width - 20}" height="${rowH - 2}" rx="2" fill="#334155"/>` +
      `<text x="16" y="${rootY + 14}" fill="#f8fafc" font-size="11" font-family="monospace">all (${total.toFixed(1)} ${unit})</text></g>`
  );

  // Lay out children recursively
  function layout(parentKey: string | null, depth: number, xStart: number, availW: number) {
    const children: Array<[string, string, { value: number; count: number }]> = [];
    for (const [key, meta] of prefixTotals.entries()) {
      const parts = key.split(";");
      if (parts.length !== depth) continue;
      const parent = depth === 1 ? null : parts.slice(0, depth - 1).join(";");
      if (parent === parentKey) {
        children.push([key, parts[parts.length - 1], meta]);
      }
    }
    children.sort((a, b) => b[2].value - a[2].value);

    let x = xStart;
    const y = rootY - depth * rowH;
    for (const [key, label, meta] of children) {
      const w = (meta.value / total) * (width - 20);
      if (w >= 1.5) {
        const pct = ((meta.value / total) * 100).toFixed(1);
        const color = palette[(depth + label.length) % palette.length];
        const shortLabel = w > 55 ? `${label} (${pct}%)` : w > 28 ? label.slice(0, 6) : "";
        rects.push(
          `<g><title>${escapeXml(key)}: ${meta.value.toFixed(1)} ${unit} (${pct}%, calls=${meta.count})</title>` +
            `<rect x="${x.toFixed(1)}" y="${y}" width="${Math.max(1, w - 1).toFixed(1)}" height="${rowH - 2}" rx="2" fill="${color}"/>` +
            (shortLabel
              ? `<text x="${(x + 4).toFixed(1)}" y="${y + 14}" fill="#ffffff" font-size="11" font-family="monospace">${escapeXml(shortLabel)}</text>`
              : "") +
            `</g>`
        );
        layout(key, depth + 1, x, w);
      }
      x += w;
    }
  }

  layout(null, 1, 10, width - 20);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#0f172a"/>
  <text x="14" y="26" fill="#f8fafc" font-size="16" font-weight="bold" font-family="system-ui, sans-serif">${escapeXml(title)}</text>
  ${rects.join("\n  ")}
</svg>\n`;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

export function convertOcelFilesToFlamegraph(inputFiles: string[], outDir: string) {
  mkdirSync(outDir, { recursive: true });

  const requests: ParsedRequest[] = [];
  const toolCalls: ParsedToolCall[] = [];
  const rawWipSamples: Array<{ tsUs: number; wip: number; inFlight: number; courtQ: number; lambdaAlive: number }> = [];

  for (const file of inputFiles) {
    const content = readFileSync(file, "utf8");
    const workerId = file.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "worker-1";

    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }

      const payload = (obj.payload as Record<string, unknown> | undefined) ?? obj;
      const type = String(payload.type ?? obj.type ?? obj.event_type ?? "");
      const tsMs =
        typeof obj.timestamp === "number"
          ? obj.timestamp
          : typeof payload.timestamp === "string"
            ? Date.parse(payload.timestamp)
            : Date.now();
      const tsUs = Math.round(tsMs * 1000);

      if (type === "model_request_completed" || type === "model_request") {
        const durationMs = Number(payload.durationMs ?? payload.duration_ms ?? 0);
        const ttftMs = Number(
          payload.timeToFirstContentMs ?? payload.ttft_ms ?? payload.timeToFirstProviderEventMs ?? 0
        );
        const connectMs = Number(payload.timeToFirstProviderEventMs ?? payload.connect_ms ?? 0);
        const streamMs = Math.max(0, durationMs - Math.max(ttftMs, connectMs));
        const usage = (payload.usage as Record<string, unknown> | undefined) ?? {};
        const promptTokens = Number(usage.inputTokens ?? payload.prompt_tokens ?? 0);
        const completionTokens = Number(usage.outputTokens ?? payload.completion_tokens ?? 0);
        const totalTokens = Number(usage.totalTokens ?? promptTokens + completionTokens);
        const status = Number(payload.statusCode ?? payload.status ?? 200);
        const errStr = JSON.stringify(payload.error ?? "");
        const status429 = status === 429 || errStr.includes("429") || errStr.includes("1302");
        const timeout = errStr.includes("TIMEOUT") || errStr.includes("timeout");

        requests.push({
          workerId,
          turnIndex: 0,
          startUs: Math.max(0, tsUs - Math.round(durationMs * 1000)),
          durationMs,
          connectMs,
          ttftMs: Math.max(0, ttftMs - connectMs),
          streamMs,
          promptTokens,
          completionTokens,
          totalTokens,
          status429,
          timeout,
          retryAfterMs: Number(payload.retryAfterMs ?? 0),
          rpmRatio: typeof payload.rpm_remaining_ratio === "number" ? payload.rpm_remaining_ratio : null,
          tpmRatio: typeof payload.tpm_remaining_ratio === "number" ? payload.tpm_remaining_ratio : null,
        });
      } else if (type === "tool.updated" || payload.toolName) {
        const dur = Number(payload.durationMs ?? 0);
        if (dur > 0 && typeof payload.toolName === "string") {
          toolCalls.push({
            workerId,
            name: payload.toolName,
            startUs: Math.max(0, tsUs - Math.round(dur * 1000)),
            durationMs: dur,
            blocked: payload.outcome === "blocked",
          });
        }
      } else if (type === "aimd.sample") {
        rawWipSamples.push({
          tsUs,
          wip: Number(payload.w_api ?? 1),
          inFlight: Number(payload.in_flight ?? 1),
          courtQ: Number(payload.q_verify ?? 0),
          lambdaAlive: Number(payload.lambda_alive_per_min ?? 0),
        });
      }
    }
  }

  requests.sort((a, b) => a.startUs - b.startUs);

  const workerTurnCount = new Map<string, number>();
  for (const r of requests) {
    const idx = (workerTurnCount.get(r.workerId) ?? 0) + 1;
    workerTurnCount.set(r.workerId, idx);
    r.turnIndex = idx;
  }

  const traceEvents: PerfettoEvent[] = [
    { name: "process_name", ph: "M", pid: 1, args: { name: "Z.AI Transport & Worker Lanes" } },
    { name: "process_name", ph: "M", pid: 2, args: { name: "AIMD / WaveLoop Counters" } },
  ];

  const workerTid = new Map<string, number>();
  const getTid = (w: string): number => {
    const existing = workerTid.get(w);
    if (existing) return existing;
    const tid = workerTid.size + 1;
    workerTid.set(w, tid);
    traceEvents.push({ name: "thread_name", ph: "M", pid: 1, tid, args: { name: w } });
    return tid;
  };

  const timeFolded = new Map<string, { value: number; count: number }>();
  const tokenFolded = new Map<string, { value: number; count: number }>();
  const addFolded = (map: Map<string, { value: number; count: number }>, stack: string, v: number) => {
    const cur = map.get(stack) ?? { value: 0, count: 0 };
    cur.value += v;
    cur.count += 1;
    map.set(stack, cur);
  };

  const ttftHistory: number[] = [];
  const warmTtftHistory: number[] = [];
  let firstSoft: Record<string, unknown> | null = null;
  let firstSevere: Record<string, unknown> | null = null;
  let peakInFlight = 0;
  let peakRpm60s = 0;
  let peakTpm60s = 0;

  for (const r of requests) {
    const tid = getTid(r.workerId);
    const tokPerSec = r.streamMs > 0 ? Number(((r.completionTokens / r.streamMs) * 1000).toFixed(1)) : 0;

    traceEvents.push({
      name: "model_request",
      cat: "zai",
      ph: "X",
      pid: 1,
      tid,
      ts: r.startUs,
      dur: Math.round(r.durationMs * 1000),
      args: {
        prompt_tokens: r.promptTokens,
        completion_tokens: r.completionTokens,
        tok_per_sec: tokPerSec,
      },
    });

    if (r.connectMs > 0) {
      traceEvents.push({
        name: "tcp_tls_connect",
        cat: "zai",
        ph: "X",
        pid: 1,
        tid,
        ts: r.startUs,
        dur: Math.round(r.connectMs * 1000),
      });
      addFolded(timeFolded, `${r.workerId};turn;model_request;tcp_tls_connect`, r.connectMs);
    }

    if (r.ttftMs > 0) {
      traceEvents.push({
        name: "ttft_wait",
        cat: "zai",
        ph: "X",
        pid: 1,
        tid,
        ts: r.startUs + Math.round(r.connectMs * 1000),
        dur: Math.round(r.ttftMs * 1000),
      });
      addFolded(timeFolded, `${r.workerId};turn;model_request;ttft_wait`, r.ttftMs);
    }

    if (r.streamMs > 0) {
      traceEvents.push({
        name: "token_stream",
        cat: "zai",
        ph: "X",
        pid: 1,
        tid,
        ts: r.startUs + Math.round((r.connectMs + r.ttftMs) * 1000),
        dur: Math.round(r.streamMs * 1000),
        args: { tok_per_sec: tokPerSec, total_tokens: r.totalTokens },
      });
      addFolded(timeFolded, `${r.workerId};turn;model_request;token_stream`, r.streamMs);
    }

    if (r.totalTokens > 0) {
      addFolded(tokenFolded, `${r.workerId};turn;model_request;prompt_tokens`, r.promptTokens);
      addFolded(tokenFolded, `${r.workerId};turn;model_request;completion_tokens`, r.completionTokens);
    }

    const totalTtft = r.ttftMs + r.connectMs;
    ttftHistory.push(totalTtft);
    if (r.turnIndex >= 2) {
      warmTtftHistory.push(totalTtft);
    }
    const p50 = percentile(ttftHistory.slice(-20), 50);
    const p95 = percentile(ttftHistory.slice(-20), 95);
    const warmP95 = percentile(warmTtftHistory.slice(-20), 95);

    // Compute concurrent in-flight and rolling 60s RPM/TPM at r.startUs
    const inFlight = requests.filter(
      (o) => o.startUs <= r.startUs && o.startUs + o.durationMs * 1000 >= r.startUs
    ).length;
    peakInFlight = Math.max(peakInFlight, inFlight);

    const windowStartUs = r.startUs - 60_000_000;
    const windowReqs = requests.filter((o) => o.startUs >= windowStartUs && o.startUs <= r.startUs);
    const rpm60s = windowReqs.length;
    const tpm60s = windowReqs.reduce((acc, o) => acc + o.totalTokens, 0);
    peakRpm60s = Math.max(peakRpm60s, rpm60s);
    peakTpm60s = Math.max(peakTpm60s, tpm60s);

    traceEvents.push({
      name: "TTFT_ms",
      ph: "C",
      pid: 2,
      ts: r.startUs,
      args: { ttft_p50: p50, ttft_p95: p95, warm_ttft_p95: warmP95 },
    });
    traceEvents.push({
      name: "WIP",
      ph: "C",
      pid: 2,
      ts: r.startUs,
      args: { in_flight: inFlight },
    });
    traceEvents.push({
      name: "ZAI_Rate",
      ph: "C",
      pid: 2,
      ts: r.startUs,
      args: {
        rpm_rolling_60s: rpm60s,
        tpm_rolling_60s: tpm60s,
        ...(r.rpmRatio !== null ? { rpm_remaining_ratio: r.rpmRatio } : {}),
        ...(r.tpmRatio !== null ? { tpm_remaining_ratio: r.tpmRatio } : {}),
      },
    });

    if (r.status429 || r.timeout) {
      traceEvents.push({
        name: r.status429 ? "HTTP 429" : "UND_ERR_CONNECT_TIMEOUT",
        cat: "fault",
        ph: "I",
        s: "g",
        pid: 2,
        ts: r.startUs,
        args: { in_flight: inFlight, retry_after_ms: r.retryAfterMs },
      });
      if (!firstSevere) {
        firstSevere = { wip: inFlight, retry_after_ms: r.retryAfterMs, status429: r.status429 };
      }
    } else if (r.turnIndex >= 2 && warmP95 > 4000 && !firstSoft) {
      traceEvents.push({
        name: "SOFT_TTFT_KNEE",
        cat: "aimd",
        ph: "I",
        s: "g",
        pid: 2,
        ts: r.startUs,
        args: { in_flight: inFlight, warm_ttft_ms_p95: warmP95, turn_index: r.turnIndex },
      });
      firstSoft = { wip: inFlight, ttft_ms_p95: warmP95, turn_index: r.turnIndex };
    }
  }

  for (const tc of toolCalls) {
    const tid = getTid(tc.workerId);
    traceEvents.push({
      name: `tool:${tc.name}`,
      cat: "tool",
      ph: "X",
      pid: 1,
      tid,
      ts: tc.startUs,
      dur: Math.round(tc.durationMs * 1000),
      args: { blocked: tc.blocked },
    });
    addFolded(timeFolded, `${tc.workerId};turn;tool_call;${tc.name}`, tc.durationMs);
  }

  for (const s of rawWipSamples) {
    traceEvents.push({
      name: "WIP",
      ph: "C",
      pid: 2,
      ts: s.tsUs,
      args: { w_api: s.wip, in_flight: s.inFlight },
    });
    traceEvents.push({
      name: "Throughput",
      ph: "C",
      pid: 2,
      ts: s.tsUs,
      args: { q_verify: s.courtQ, lambda_alive_per_min: s.lambdaAlive },
    });
  }

  const perfettoPath = join(outDir, "zai_max_usage.perfetto.json");
  const foldedPath = join(outDir, "zai_max_usage.folded");
  const timeSvgPath = join(outDir, "zai_time.svg");
  const tokensSvgPath = join(outDir, "zai_tokens.svg");
  const summaryPath = join(outDir, "zai_max_usage_summary.json");

  writeFileSync(perfettoPath, JSON.stringify({ traceEvents }, null, 2));
  writeFileSync(
    foldedPath,
    [...timeFolded.entries()].map(([k, v]) => `${k} ${Math.round(v.value)}`).join("\n") + "\n"
  );
  writeFileSync(timeSvgPath, renderFlameSvg("Z.AI Live Max Usage — Wall-Clock Time (ms)", "ms", timeFolded));
  writeFileSync(tokensSvgPath, renderFlameSvg("Z.AI Live Max Usage — Tokens Consumed", "tok", tokenFolded));

  const totalConnect = requests.reduce((a, r) => a + r.connectMs, 0);
  const totalTtft = requests.reduce((a, r) => a + r.ttftMs, 0);
  const totalStream = requests.reduce((a, r) => a + r.streamMs, 0);
  const totalTool = toolCalls.reduce((a, t) => a + t.durationMs, 0);
  const totalWall = totalConnect + totalTtft + totalStream + totalTool || 1;

  const summary = {
    input_files: inputFiles.length,
    model_requests: requests.length,
    warm_requests: warmTtftHistory.length,
    tool_calls: toolCalls.length,
    peak_in_flight: peakInFlight,
    peak_rpm_60s: peakRpm60s,
    peak_tpm_60s: peakTpm60s,
    ttft_ms_p50: percentile(ttftHistory, 50),
    ttft_ms_p95: percentile(ttftHistory, 95),
    warm_ttft_ms_p50: warmTtftHistory.length > 0 ? percentile(warmTtftHistory, 50) : null,
    warm_ttft_ms_p95: warmTtftHistory.length > 0 ? percentile(warmTtftHistory, 95) : null,
    total_tokens: requests.reduce((a, r) => a + r.totalTokens, 0),
    rate_limit_429_count: requests.filter((r) => r.status429).length,
    timeout_count: requests.filter((r) => r.timeout).length,
    first_soft_knee: firstSoft,
    first_severe_ceiling: firstSevere,
    wall_clock_breakdown_pct: {
      connect_pct: Number(((totalConnect / totalWall) * 100).toFixed(1)),
      ttft_pct: Number(((totalTtft / totalWall) * 100).toFixed(1)),
      stream_pct: Number(((totalStream / totalWall) * 100).toFixed(1)),
      tool_pct: Number(((totalTool / totalWall) * 100).toFixed(1)),
    },
    artifacts: {
      perfetto: resolve(perfettoPath),
      folded: resolve(foldedPath),
      time_svg: resolve(timeSvgPath),
      tokens_svg: resolve(tokensSvgPath),
    },
  };

  writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
  return summary;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let outDir = resolve("out/zai-profile");
  const inputs: string[] = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out" && args[i + 1]) {
      outDir = resolve(args[++i]);
    } else {
      inputs.push(resolve(args[i]));
    }
  }

  if (inputs.length === 0) {
    console.error("Usage: bun scripts/ocel-to-flamegraph.ts [--out DIR] <ocel-or-dispatch-log>...");
    process.exit(2);
  }

  const summary = convertOcelFilesToFlamegraph(inputs, outDir);
  console.log(JSON.stringify(summary, null, 2));
}
