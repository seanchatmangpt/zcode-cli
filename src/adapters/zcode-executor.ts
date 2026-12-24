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
  /** Optional wall-clock cap (ms) per agent invocation; on expiry the child is
   *  SIGTERM'd (then SIGKILL'd) and the outcome carries transportBackpressure=true. */
  timeoutMs?: number;
}

/**
 * Transport backpressure classifier. Bare numeric codes (429/503/1302) are
 * context-gated: a plain compile failure citing `src/foo.ts:429:7` or
 * `big.ts:1302:5` must NOT be classified as transport backpressure (that would
 * route a real work failure into the AIMD re-queue instead of court
 * remediation). Codes match only in explicit transport contexts: bracketed
 * `[1302]`/`(1302)` (provider convention), "error code 1302", or a
 * status/code/error/http/provider word within 8 non-word chars of the code,
 * or the code followed by its status text (Too Many Requests / Service
 * Unavailable). ProviderBusinessError / rate_limit_error / ECONNRESET-class
 * tokens stay unconditional: they are unambiguous transport signatures.
 *
 * Only the SQUARE-bracketed `[1302]` is an unconditional convention marker:
 * the parenthesized `(1302)` arm was removed (falsified 2026-12-14, A12 —
 * `fatal error at src/foo.cpp(1302): undefined symbol`, a plain work failure,
 * classified as transport backpressure because MSVC-style `file(line)`
 * diagnostics collide with the paren convention; it fed the AIMD re-queue
 * against a work event). Paren-form transport codes keep full coverage through
 * the keyword arm (`provider error (1302)` matches) and the status-text arm;
 * square brackets cannot collide with compiler diagnostics, so the witnessed
 * `[1302]` rate-kill signature stays unconditional.
 */
const TRANSPORT_BACKPRESSURE_RE =
  /ProviderBusinessError|rate_limit_error|UND_ERR_CONNECT_TIMEOUT|ECONNRESET|ETIMEDOUT|rate.?limit|\[\s*1302\s*\]|\berror\s+code\s*:?\s*1302\b|(?:\bstatus(?:_?code)?|\bcode|\berror|\bhttp|\bprovider)\W{0,8}"?\s*(?:429|503|1302)\b|\b(?:429|503)\b\W{0,8}(?:too\s+many\s+requests|service\s+unavailable)/i;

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

/**
 * Bounded head window: stream-json emits the init line (carrying sessionId) at
 * the very START of stdout, but a long run can push >512 KiB behind it and
 * evict it from the tail buffer — silently losing `--resume` continuation on
 * error_max_turns. sessionId is therefore matched against a bounded head
 * window first, with the tail kept as fallback.
 */
const STREAM_HEAD_CHARS = 64 * 1024;
const appendHead = (buf: string, text: string): string =>
  buf.length >= STREAM_HEAD_CHARS ? buf : (buf + text).slice(0, STREAM_HEAD_CHARS);

/**
 * node's `close` event waits for the child's stdio streams to close, not just
 * for the process to exit: a grandchild that inherited the pipe write end (an
 * agent's lingering `bun test` / dev server) keeps it open after the direct
 * child is dead, so `close` never fires and the run promise stalls the foundry
 * loop with the timeout cap already spent (witnessed under node: `exit` at
 * 143ms, `close` never, watchdog hang — bun emits `close` promptly, so the
 * defect only bites the production node host). After `exit`, this bounded
 * grace force-finishes the run from the buffers already held; a normal
 * `close` clears the guard via `finish()`.
 */
const ORPHAN_PIPE_DRAIN_GRACE_MS = 2_000;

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
  // Fail-closed cap guard (mirrors `zcode foundry` --timeout-ms parsing): node
  // collapses setTimeout delays > 2^31-1 ms to 1 ms, so an overflowing
  // timeoutMs silently becomes "SIGTERM every invocation instantly", reported
  // as exit 124 + transportBackpressure — AIMD would re-queue against a
  // transport event that never happened. Negative / non-finite values are the
  // same inversion class (they silently disable the cap). The CLI guard at the
  // call site is not enough: this module owns the timer, so the refusal lives
  // here too. 0 stays legal (documented disable).
  if (opts.timeoutMs !== undefined) {
    const t = opts.timeoutMs;
    if (!Number.isFinite(t) || t < 0 || t > 2_147_483_647) {
      throw new Error(
        `createZcodeAgentExecutor: timeoutMs must be a finite number in [0, 2147483647] (node timer cap; larger delays collapse to 1 ms and instantly SIGTERM every invocation), got: ${t}`
      );
    }
  }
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

    // Fail-loud, not fail-dead: an unwritable transition log (EACCES/ENOENT on
    // the async open) emits an unhandled 'error' event that hard-crashes the
    // node process mid-transition (witnessed 2026-12-08: rc=1, outcome never
    // lands, foundry loop dies without a receipt). Disclose the loss on stderr
    // once, skip further writes, and let the run outcome still land.
    let logUsable = logStream !== null;
    if (logStream) {
      logStream.on("error", (err) => {
        if (!logUsable) return;
        logUsable = false;
        console.error(
          `warn: transition log ${safeId}.log unwritable; telemetry degraded: ${err instanceof Error ? err.message : String(err)}`
        );
      });
    }

    return new Promise<SingleRunResult>((resolveRun) => {
      let settled = false;
      let timedOut = false;
      let stallTimer: ReturnType<typeof setTimeout> | undefined;
      let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
      let drainGuardTimer: ReturnType<typeof setTimeout> | undefined;
      let exitCodeSeen: number | null | undefined;

      const finish = (res: SingleRunResult) => {
        if (settled) return;
        settled = true;
        if (stallTimer) clearTimeout(stallTimer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        if (drainGuardTimer) clearTimeout(drainGuardTimer);
        if (logStream && logUsable) logStream.end();
        // Post-finish writes are intentionally dropped, never disclosed: a
        // grandchild inheriting the pipe write end can deliver stdout data after
        // end(), and a write-after-end 'error' here would announce "telemetry
        // degraded" on a normally-completed transition. Only pre-finish log
        // failures are fail-loud disclosures.
        logUsable = false;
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
      let stdoutHead = "";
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
        stdoutHead = appendHead(stdoutHead, text);
        if (logStream && logUsable) logStream.write(text);
        // Match against accumulated buffers, not the raw chunk: stream-json
        // may split `"sessionId": "…"` across a chunk boundary. Head window
        // first (the init line lives at stream start and is evicted from the
        // tail on long runs), tail as fallback for later emission orders.
        if (!sessionId) {
          const m = stdoutHead.match(SESSION_ID_RE) ?? stdout.match(SESSION_ID_RE);
          if (m?.[1]) sessionId = m[1];
        }
      });
      child.stderr.on("data", (chunk) => {
        const text = String(chunk);
        stderr = appendTail(stderr, text);
        if (logStream && logUsable) logStream.write(text);
      });

      // Shared end-of-run classification: used by both `close` (normal path)
      // and the orphan-pipe drain guard (grandchild holds the pipe write end).
      const handleEnd = (code: number | null | undefined) => {
        // A delivered natural exit code is decisive over a fired stall callback:
        // when the host loop is blocked across the deadline, node (libuv) runs
        // the timers phase BEFORE the pending exit callback (witnessed:
        // timer@527 | exit@544 for a child that exited 0 at ~50ms), so the
        // stall callback can set timedOut on a child that had already finished
        // its work. The 124 transport classification is lawful only when the
        // child was actually killed by the ladder (code === null, signal
        // delivered); a synthetic 124 from a natural exit would feed the AIMD
        // re-queue against a transport event that never happened.
        if (timedOut && code === null) {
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
      };

      child.on("exit", (code) => {
        exitCodeSeen = code;
        // The stall/escalation ladder guards a hung CHILD, not a hung pipe: once
        // `exit` fires the direct child is dead, so the timer must be disarmed
        // here — `finish()` only runs on `close`, and a grandchild holding the
        // pipe write end can defer `close` past the stall deadline (witnessed:
        // exit at 400ms, stall at 600ms fired on the already-exited pid, set
        // `timedOut`, and the drain guard then classified a successful run as
        // exit 124 + transportBackpressure — a transport event that never
        // happened, feeding the AIMD re-queue).
        if (stallTimer) clearTimeout(stallTimer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        // The direct child is dead; if `close` never arrives because an
        // inherited-pipe grandchild still holds the write end, force-finish
        // after the grace window instead of stalling the loop forever.
        if (!settled) {
          drainGuardTimer = setTimeout(() => handleEnd(exitCodeSeen), ORPHAN_PIPE_DRAIN_GRACE_MS);
        }
      });

      child.on("close", (code) => {
        handleEnd(code);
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

    // Backpressure ≠ max-turns (witnessed 2026-12-15, A12 Bell-6 falsifier: a
    // run emitting sessionId + error_max_turns + a `[1302]` rate-kill resumed,
    // and the resumed outcome then reported transportBackpressure:false — the
    // transport signal was erased from the returned value, so the AIMD re-queue
    // never saw the rate-kill). A transport-classified run is rejected by the
    // transport layer and re-queued upstream; `--resume` may not resurrect it —
    // same law already pinned for the timeout path (hitMaxTurns:false there).
    while (
      !opts.minimalFlags &&
      !result.outcome.ok &&
      result.hitMaxTurns &&
      !result.outcome.transportBackpressure &&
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
