/**
 * Live ZCode headless agent executor for the Gall's Law foundry loop.
 *
 * Spawns `bin/zcode.js --cwd <workspaceDir> -p <prompt> --mode yolo --output-format stream-json --max-turns <N>`
 * with non-interactive stdin (`ignore`), `ZCODE_OCEL=1` telemetry tap, per-transition
 * log files, automatic `--resume <sessionId>` continuation on `error_max_turns`,
 * and Kingman/AIMD transport backpressure detection.
 */

import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ExecutionOutcome, Transition } from "../powl-ocel-orchestrator.ts";

export interface ZcodeExecutorOptions {
  workspaceDir: string;
  /** Path to zcode launcher script (defaults to repo's bin/zcode.js or bin/zcode.ts). */
  zcodeBin?: string;
  /** Runtime executable (defaults to "node" for .js or "bun" for .ts). */
  runtimeBin?: string;
  /** Max agent turns per invocation (default 12). */
  maxTurns?: number;
  /** Automatic `--resume <sessionId>` continuations on `error_max_turns` (default 1). */
  maxContinuations?: number;
  /** Directory to write per-transition logs. */
  logDir?: string;
  /** Extra context appended to every transition prompt (e.g., verify commands). */
  repoInstructions?: string;
  /** Optional map of transitionId -> prior court diagnostics for remediation cycles. */
  priorDiagnostics?: Map<string, string>;
  /** Extra environment variables passed to the spawned agent. */
  env?: Record<string, string | undefined>;
  /** When true, invokes `zcode -p "<prompt>"` with ZERO extra CLI flags or arguments. */
  minimalFlags?: boolean;
  /** Optional stall timeout in ms; emits transportBackpressure=true when triggered. */
  timeoutMs?: number;
}

const TRANSPORT_BACKPRESSURE_RE =
  /ProviderBusinessError|rate_limit_error|\b1302\b|UND_ERR_CONNECT_TIMEOUT|ECONNRESET|ETIMEDOUT|\b429\b|\b503\b|rate.?limit/i;

const MAX_TURNS_RE = /error_max_turns|Reached maximum number of turns/i;
const SESSION_ID_RE = /"sessionId"\s*:\s*"([^"]+)"/;

/**
 * In-memory tail window for stdout/stderr classification. Full-fidelity output
 * still lands in the per-transition log file; only the classification tail is
 * retained in memory so long stream-json runs cannot grow the heap unbounded.
 */
const STREAM_TAIL_CHARS = 512 * 1024;

const appendTail = (buf: string, text: string): string => {
  const next = buf + text;
  return next.length > STREAM_TAIL_CHARS ? next.slice(next.length - STREAM_TAIL_CHARS) : next;
};

export function resolveDefaultZcodeBin(): { runtimeBin: string; scriptPath: string } {
  const here = dirname(fileURLToPath(import.meta.url));
  const bundledJs = join(here, "zcode.js");
  if (existsSync(bundledJs)) {
    return { runtimeBin: "node", scriptPath: bundledJs };
  }
  const repoRoot = resolve(here, "../..");
  const jsBin = join(repoRoot, "bin", "zcode.js");
  if (existsSync(jsBin)) {
    return { runtimeBin: "node", scriptPath: jsBin };
  }
  const tsBin = join(repoRoot, "bin", "zcode.ts");
  if (existsSync(tsBin)) {
    return { runtimeBin: "bun", scriptPath: tsBin };
  }
  const argv1 = process.argv[1] ? resolve(process.argv[1]) : tsBin;
  return { runtimeBin: argv1.endsWith(".ts") ? "bun" : "node", scriptPath: argv1 };
}

export function buildTransitionPrompt(
  t: Transition,
  opts: Pick<ZcodeExecutorOptions, "workspaceDir" | "repoInstructions" | "priorDiagnostics">
): string {
  const lines: string[] = [
    `Autonomous HITL-free foundry transition: ${t.activityId ?? t.id}`,
    `Label: ${t.label}`,
    `Workspace: ${opts.workspaceDir}`
  ];
  if (t.targetFile) {
    lines.push(`Target file: ${t.targetFile}`);
  }
  if (opts.repoInstructions) {
    lines.push(`Repository verification contract: ${opts.repoInstructions}`);
  }
  const prior = opts.priorDiagnostics?.get(t.activityId ?? t.id) ?? opts.priorDiagnostics?.get(t.id);
  if (prior) {
    lines.push(`Prior court refusal diagnostics (fix these exact failures):\n${prior}`);
  }
  lines.push(
    "Complete this work order cleanly in the workspace. Do not ask interactive questions. " +
      "Run the relevant verification commands before finishing."
  );
  return lines.join("\n");
}

interface SingleRunResult {
  outcome: ExecutionOutcome;
  sessionId?: string;
  hitMaxTurns: boolean;
}

export function createZcodeAgentExecutor(
  opts: ZcodeExecutorOptions
): (t: Transition) => Promise<ExecutionOutcome> {
  const resolved = resolveDefaultZcodeBin();
  const scriptPath = opts.zcodeBin ?? resolved.scriptPath;
  const runtimeBin =
    opts.runtimeBin ?? (scriptPath.endsWith(".ts") ? "bun" : resolved.runtimeBin);
  const maxTurns = opts.maxTurns ?? 12;
  const maxContinuations = opts.maxContinuations ?? 1;

  if (opts.logDir) {
    mkdirSync(opts.logDir, { recursive: true });
  }

  const runOnce = (args: string[], safeId: string): Promise<SingleRunResult> => {
    const logStream = opts.logDir
      ? createWriteStream(join(opts.logDir, `${safeId}.log`), { flags: "a" })
      : null;

    return new Promise<SingleRunResult>((resolveRun) => {
      let settled = false;
      let timedOut = false;
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      let forceKillTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (res: SingleRunResult) => {
        if (settled) return;
        settled = true;
        if (stallTimer) clearTimeout(stallTimer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        logStream?.end();
        resolveRun(res);
      };

      const child = spawn(runtimeBin, args, {
        cwd: opts.workspaceDir,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          ZCODE_OCEL: "1",
          ...(opts.env ?? {})
        }
      });

      let stderr = "";
      let stdout = "";
      let sessionId: string | undefined;

      if (opts.timeoutMs && opts.timeoutMs > 0) {
        stallTimer = setTimeout(() => {
          timedOut = true;
          try {
            child.kill("SIGTERM");
          } catch {
            // ignore
          }
          forceKillTimer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
          }, 2000);
        }, opts.timeoutMs);
      }

      child.stdout.on("data", (chunk) => {
        const text = String(chunk);
        stdout = appendTail(stdout, text);
        logStream?.write(text);
        // Match against the accumulated buffer, not the raw chunk: stream-json
        // may split `"sessionId": "…"` across a chunk boundary.
        if (!sessionId) {
          const m = stdout.match(SESSION_ID_RE);
          if (m?.[1]) sessionId = m[1];
        }
      });
      child.stderr.on("data", (chunk) => {
        const text = String(chunk);
        stderr = appendTail(stderr, text);
        logStream?.write(text);
      });

      child.on("close", (code) => {
        if (timedOut) {
          finish({
            outcome: {
              ok: false,
              exitCode: 124,
              transportBackpressure: true,
              errorSignature: `${safeId}:transport_backpressure`,
              detail: "zcode-agent-timeout"
            },
            sessionId,
            hitMaxTurns: false
          });
          return;
        }
        const exitCode = code ?? 1;
        const combined = `${stderr}\n${stdout}`;
        const transportBackpressure = exitCode !== 0 && TRANSPORT_BACKPRESSURE_RE.test(combined);
        const hitMaxTurns = exitCode !== 0 && MAX_TURNS_RE.test(combined);
        const detail =
          exitCode === 0
            ? "zcode-agent-ok"
            : (stderr.trim() || stdout.trim() || `zcode exited ${exitCode}`).slice(-800);
        finish({
          outcome: {
            ok: exitCode === 0,
            exitCode,
            transportBackpressure,
            ...(transportBackpressure ? { errorSignature: `${safeId}:transport_backpressure` } : {}),
            detail
          },
          sessionId,
          hitMaxTurns
        });
      });

      child.on("error", (err) => {
        finish({
          outcome: {
            ok: false,
            exitCode: 2,
            transportBackpressure: false,
            detail: `spawn failed: ${err.message}`
          },
          hitMaxTurns: false
        });
      });
    });
  };

  return async (t: Transition): Promise<ExecutionOutcome> => {
    const prompt = buildTransitionPrompt(t, opts);
    const safeId = (t.activityId ?? t.id).replace(/[^a-zA-Z0-9._-]+/g, "_");
    const baseArgs = opts.minimalFlags
      ? [scriptPath, "-p", prompt]
      : [
          scriptPath,
          "--cwd",
          opts.workspaceDir,
          "-p",
          prompt,
          "--mode",
          "yolo",
          "--output-format",
          "stream-json",
          "--max-turns",
          String(maxTurns)
        ];

    let result = await runOnce(baseArgs, safeId);
    let continuations = 0;

    while (
      !opts.minimalFlags &&
      !result.outcome.ok &&
      result.hitMaxTurns &&
      result.sessionId &&
      continuations < maxContinuations
    ) {
      continuations += 1;
      const resumeArgs = [
        scriptPath,
        "--cwd",
        opts.workspaceDir,
        "--resume",
        result.sessionId,
        "-p",
        "Continue from where you left off and finish the remaining edits and verification.",
        "--mode",
        "yolo",
        "--output-format",
        "stream-json",
        "--max-turns",
        String(maxTurns)
      ];
      result = await runOnce(resumeArgs, safeId);
    }

    return result.outcome;
  };
}
