#!/usr/bin/env bun
import { mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertOcelFilesToFlamegraph } from "./ocel-to-flamegraph.ts";
import {
  effectiveWipLimit,
  initialAimdTransportState,
  stepAimdTransport,
} from "../src/transport-telemetry.ts";

const args = process.argv.slice(2);
let durationSec = 90;
let batchSizeArg = 4;
let outDir = resolve("out/zai-profile");
let fromLogsDir: string | null = null;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--duration-sec" && args[i + 1]) {
    durationSec = Number(args[++i]);
  } else if (args[i] === "--batch-size" && args[i + 1]) {
    batchSizeArg = Math.max(1, Number(args[++i]));
  } else if (args[i] === "--out" && args[i + 1]) {
    outDir = resolve(args[++i]);
  } else if (args[i] === "--from-logs" && args[i + 1]) {
    fromLogsDir = resolve(args[++i]);
  }
}

if (fromLogsDir) {
  const files = readdirSync(fromLogsDir)
    .filter((f) => f.startsWith("xaas-dispatch-") && f.endsWith(".log"))
    .map((f) => join(fromLogsDir!, f));
  if (files.length === 0) {
    console.error(`FAIL-CLOSED: no live xaas-dispatch-*.log files found in ${fromLogsDir}`);
    process.exit(2);
  }
  const summary = convertOcelFilesToFlamegraph(files, outDir);
  console.log("=== Z.AI Live Max-Usage Scorecard (from live dispatch logs) ===");
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
}

// Fail-closed: live Z.AI probe requires ZAI_API_KEY
const apiKey = process.env.ZAI_API_KEY?.trim();
if (!apiKey) {
  console.error("FAIL-CLOSED (exit 2): ZAI_API_KEY is missing or empty. Refusing to mock api.z.ai.");
  process.exit(2);
}

mkdirSync(outDir, { recursive: true });
const deadline = Date.now() + durationSec * 1000;
let aimd = initialAimdTransportState();
const traceFiles: string[] = [];
let waveNo = 0;

interface ParsedTurnOutcome {
  ttftMs: number;
  tokens: number;
  is429: boolean;
  isTimeout: boolean;
  sessionId: string | null;
  durMs: number;
}

function parseWorkerStdout(stdout: string, fallbackDurMs: number): ParsedTurnOutcome {
  let ttftMs = fallbackDurMs;
  let tokens = 0;
  let sessionId: string | null = null;
  let is429 = false;
  let isTimeout = false;

  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof obj.sessionId === "string" && !sessionId) sessionId = obj.sessionId;
      const payload = (obj.payload as Record<string, unknown> | undefined) ?? obj;
      const type = String(payload.type ?? obj.type ?? "");
      if (type === "model_request_completed" || type === "model_request") {
        const contentMs = Number(
          payload.timeToFirstContentMs ?? payload.timeToFirstProviderEventMs ?? fallbackDurMs
        );
        if (Number.isFinite(contentMs) && contentMs > 0) ttftMs = contentMs;
        const usage = (payload.usage as Record<string, unknown> | undefined) ?? {};
        tokens += Number(usage.totalTokens ?? 0);
        const status = Number(payload.statusCode ?? payload.status ?? 200);
        const errStr = JSON.stringify(payload.error ?? "");
        if (status === 429 || errStr.includes("429") || errStr.includes("1302")) is429 = true;
        if (errStr.includes("TIMEOUT") || errStr.includes("ETIMEDOUT")) isTimeout = true;
      } else if (type === "error" || payload.error) {
        const errStr = JSON.stringify(payload.error ?? payload);
        if (errStr.includes("429") || errStr.includes("1302")) is429 = true;
        if (errStr.includes("TIMEOUT") || errStr.includes("ETIMEDOUT")) isTimeout = true;
      }
    } catch {
      // ignore non-JSON lines
    }
  }
  return { ttftMs, tokens, is429, isTimeout, sessionId, durMs: fallbackDurMs };
}

async function runZcodeTurn(prompt: string, resumeSessionId: string | null): Promise<{ stdout: string; outcome: ParsedTurnOutcome }> {
  const argv = ["node", resolve("bin/zcode.js"), "--prompt", prompt, "--output-format", "stream-json"];
  if (resumeSessionId) {
    argv.push("--resume", resumeSessionId);
  }
  const t0 = Date.now();
  const proc = Bun.spawn(argv, {
    env: { ...process.env, ZCODE_OCEL: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(proc.stdout).text();
  await proc.exited;
  const durMs = Date.now() - t0;
  return { stdout, outcome: parseWorkerStdout(stdout, durMs) };
}

while (Date.now() < deadline) {
  waveNo += 1;
  // Unbounded-until-pressured: Wave 1 launches all demandBatchSize workers immediately!
  const batchSize = effectiveWipLimit(aimd, batchSizeArg);

  const settled = await Promise.allSettled(
    Array.from({ length: batchSize }, async (_, idx) => {
      const workerTag = `wave${waveNo}-worker${idx + 1}`;
      const logFile = join(outDir, `${workerTag}.log`);
      traceFiles.push(logFile);

      // Turn 1 (cold prefill)
      const turn1 = await runZcodeTurn("Reply with OK only.", null);
      let combinedLog = turn1.stdout;
      let warmOutcome = turn1.outcome;
      let turnIndex = 1;

      // Turn 2 (warm cache via --resume) if time remains so warm TTFT is measured separately
      if (turn1.outcome.sessionId && Date.now() < deadline) {
        const turn2 = await runZcodeTurn("Reply with OK2 only.", turn1.outcome.sessionId);
        combinedLog += "\n" + turn2.stdout;
        warmOutcome = turn2.outcome;
        turnIndex = 2;
      }

      await Bun.write(logFile, combinedLog);
      return { turnIndex, outcome: warmOutcome };
    })
  );

  const results = settled
    .filter((r): r is PromiseFulfilledResult<{ turnIndex: number; outcome: ParsedTurnOutcome }> => r.status === "fulfilled")
    .map((r) => r.value);

  if (results.length === 0) break;

  const ttfts = results.map((r) => r.outcome.ttftMs).sort((a, b) => a - b);
  const p50 = ttfts[Math.floor(ttfts.length * 0.5)] ?? 0;
  const p95 = ttfts[Math.min(ttfts.length - 1, Math.floor(ttfts.length * 0.95))] ?? p50;
  const rate429 = results.filter((r) => r.outcome.is429).length;
  const timeouts = results.filter((r) => r.outcome.isTimeout).length;
  const tokens = results.reduce((a, r) => a + r.outcome.tokens, 0);
  const avgDur = results.reduce((a, r) => a + r.outcome.durMs, 0) / results.length;
  const maxTurnIdx = Math.max(...results.map((r) => r.turnIndex));

  const next = stepAimdTransport(
    aimd,
    {
      provider: "zai",
      model_requests: results.length,
      turn_index: maxTurnIdx,
      ttft_ms_p50: p50,
      ttft_ms_p95: p95,
      connect_ms_max: 0,
      rate_limit_429_count: rate429,
      timeout_count: timeouts,
      retry_after_ms_max: 0,
      rpm_remaining_ratio: null,
      tpm_remaining_ratio: null,
      tokens_consumed: tokens,
      turn_duration_ms: avgDur,
      local_aimd_suggestion: aimd.wApi,
    },
    batchSize,
    Date.now()
  );
  aimd = next.state;
}

const summary = convertOcelFilesToFlamegraph(traceFiles, outDir);
console.log("=== Z.AI Live Max-Usage Scorecard ===");
console.log(JSON.stringify({ ...summary, final_aimd_state: aimd }, null, 2));
