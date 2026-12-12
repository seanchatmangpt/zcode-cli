/**
 * Pluggable non-coding & hybrid transition executor types for zcode-cli.
 *
 * Keeps powl-ocel-orchestrator.ts domain-agnostic while enabling MCP, A2A,
 * HTTP/Webhook, Shell/WASM Command, and ZCode coding transitions in one POWL tree.
 */

import type { ExecutionOutcome, PowlNode, Transition } from "../../powl-ocel-orchestrator.ts";

export type ExecutorKind = "mcp" | "a2a" | "http" | "cmd" | "zcode";

export interface McpTransitionSpec {
  kind: "mcp";
  /** Stdio MCP server command, e.g. ["node", "server.js"]. An explicitly empty
   *  array (`[]`) counts as absent (mcp-executor requires non-empty before
   *  taking the stdio path). */
  command?: string[];
  /** HTTP JSON-RPC MCP endpoint URL. One of `url` or `command` is required
   *  (neither → SUBJECT_MISSING exitCode 2 → BLOCKED standing per the ExitCode
   *  taxonomy); if both are set, `url` wins. */
  url?: string;
  /** Optional HTTP headers (e.g. Authorization); applies only to the `url`
   *  (HTTP) transport — inert under stdio (`command`). */
  headers?: Record<string, string>;
  /** MCP tool name to invoke via tools/call */
  tool: string;
  /** Arguments passed to tools/call */
  arguments?: Record<string, unknown>;
  /** Per-call timeout in ms (default 30_000); on expiry the request is aborted and the
   *  outcome carries exitCode 1 + transportBackpressure=true for AIMD re-queue. */
  timeoutMs?: number;
}

export interface A2aTransitionSpec {
  kind: "a2a";
  /** Primary A2A peer base URL (e.g. http://127.0.0.1:4000) */
  url: string;
  /** Optional failover peer URLs, tried in declaration order after `url`
   *  (first peer whose outcome is ok wins; when every peer fails, the LAST
   *  peer's outcome is returned, backpressure flag included only if that
   *  final attempt carried it). */
  fallbackUrls?: string[];
  /** Optional Agent Card discovery check (/.well-known/agent.json) before send */
  verifyAgentCard?: boolean;
  /** Optional JSON-RPC path appended to the peer base URL (leading slashes
   *  stripped). No default: when absent the request POSTs to the base URL
   *  verbatim (trailing slashes stripped) — no path is auto-appended. */
  rpcPath?: string;
  /** Task message text sent to tasks/send */
  message: string;
  /** Optional metadata attached to tasks/send */
  metadata?: Record<string, unknown>;
  /** Optional HTTP headers */
  headers?: Record<string, string>;
  /** Per-call timeout in ms (default 30_000); on expiry the request is aborted and the
   *  outcome carries exitCode 1 + transportBackpressure=true for AIMD re-queue. */
  timeoutMs?: number;
}

export interface HttpTransitionSpec {
  kind: "http";
  /** Request target URL */
  url: string;
  /** HTTP method; defaults to POST when `body` is set, otherwise GET */
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Optional HTTP headers (e.g. Authorization) */
  headers?: Record<string, string>;
  /** Request body: strings sent raw; other values JSON-encoded with
   *  `content-type: application/json` auto-set when absent */
  body?: unknown;
  /** Accepted HTTP status codes (default: any 2xx). Precedence invariant: a
   *  429/503 response short-circuits to exitCode 1 + transportBackpressure
   *  BEFORE this list is consulted — listing them here never makes them
   *  acceptable outcomes. */
  expectedStatus?: number[];
  /** Per-call timeout in ms (default 30_000); on expiry the request is aborted and the
   *  outcome carries exitCode 1 + transportBackpressure=true for AIMD re-queue. */
  timeoutMs?: number;
}

export interface CommandTransitionSpec {
  kind: "cmd";
  /** argv-style command spawned directly with `shell: false` (command-executor.ts):
   *  `command[0]` is the executable, the rest are args — no shell interpolation.
   *  Absent or empty → SUBJECT_MISSING exitCode 2 per the ExitCode taxonomy.
   *  A spawn failure (e.g. nonexistent binary / ENOENT) also maps to exitCode 2
   *  (`child.on("error")`), not exitCode 1 — subject-missing class → BLOCKED
   *  standing, never REFUSED. */
  command: string[];
  /** Child working directory. Dual role: spawn cwd AND the lease workspace root —
   *  write leasing happens only when this is set (composite-executor.ts router
   *  skips `withWriteScopeLeases` for cwd-less specs; `writeScope` is resolved
   *  against this dir). */
  cwd?: string;
  /** Extra child environment variables layered over the parent process env. */
  env?: Record<string, string>;
  /** Per-call timeout in ms (default 60_000); on expiry the child is killed (SIGTERM)
   *  and the outcome emits exitCode 1 + transportBackpressure=true. */
  timeoutMs?: number;
  /**
   * Optional relative path/dir write scope(s) for disjoint parallel execution in one checkout.
   * Honored only when a write lease is actually acquired (`cwd` set and `readOnly` false —
   * the router at composite-executor.ts skips leasing otherwise, making this field inert).
   * Scopes are normalized relative to `cwd` (glob `**`/`*` suffixes stripped; parent/absolute
   * or interior-glob paths widen to repo-wide `"*"` — never fail-open under-overlap; on
   * case-insensitive filesystems (darwin/win32) scopes are case-folded so "Src/x" and "src/x"
   * cannot lease past each other).
   * Absent or empty defaults to repo-wide `"*"` (serializes against all other writers).
   */
  writeScope?: string[];
  /** When true, bypasses write-scope lease serialization (pure read/verify step).
   *  Leases are acquired against `cwd`: a cmd spec without `cwd` never leases. */
  readOnly?: boolean;
}

/** Child zcode coding-agent transition, executed by `src/adapters/zcode-executor.ts`
 *  (`createZcodeAgentExecutor`; note: one directory above the other executors).
 *  Leasing is owned by the composite-executor.ts router, not the executor itself. */
export interface ZcodeTransitionSpec {
  kind: "zcode";
  /** Child agent workspace. Dual role: the spawned zcode session's checkout AND
   *  the lease workspace root (`writeScope` is resolved against it). */
  workspaceDir: string;
  /** Agent turn budget forwarded to the child (default 12). When the child stops
   *  with `error_max_turns`, one automatic `--resume <sessionId>` continuation is
   *  attempted (only when the child's stream emitted a `sessionId`) unless
   *  `minimalFlags` disables it. */
  maxTurns?: number;
  /** Optional verification contract embedded in the child prompt as a
   *  `Repository verification contract: <repoInstructions>` line. */
  repoInstructions?: string;
  /** Optional relative path/dir write scope(s), resolved against `workspaceDir`
   *  (same normalize/`*`-widening rules as cmd scopes). Absent →
   *  `[transition.targetFile]` when the transition has a targetFile, else
   *  repo-wide `"*"`; explicitly empty (`[]`) → repo-wide `"*"` (never
   *  `[transition.targetFile]`, never fail-open). */
  writeScope?: string[];
  /** When true, runs without acquiring a workspace write lease. */
  readOnly?: boolean;
  /**
   * When true, spawns `zcode -p "<prompt>"` with ZERO extra CLI flags or arguments
   * (also disables automatic `--resume <sessionId>` continuation on error_max_turns).
   */
  minimalFlags?: boolean;
  /** Optional stall timeout in ms; on trigger the child is SIGTERM'd (then SIGKILL'd after
   *  2s) and the outcome is exitCode 124 + transportBackpressure=true for AIMD re-queue.
   *  No default: absent or 0 means no stall kill (unbounded wait). Negative, non-finite,
   *  or > 2147483647 (node timer cap) values are REFUSED at executor construction
   *  (zcode-executor.ts), never silently disabled. */
  timeoutMs?: number;
}

/** Discriminated union on `kind`. ABI invariant: each member's `kind` literal is 1:1 with
 *  `ExecutorKind` and executor routing keys off `kind` (composite-executor.ts) — adding a
 *  member requires extending both, never reusing a `kind` literal. */
export type TransitionSpec =
  | McpTransitionSpec
  | A2aTransitionSpec
  | HttpTransitionSpec
  | CommandTransitionSpec
  | ZcodeTransitionSpec;

/**
 * Online AIMD / retry orchestration knobs for `zcode run`-style concurrent transitions.
 * Forwarded field-for-field into `OcelPowlRunOptions` by the `zcode run` CLI path
 * (`src/run-cli.ts`), which owns the CLI fallbacks below; `executePowlWithTokenReplay`
 * (`src/powl-ocel-orchestrator.ts`) owns the direct-run fallbacks.
 */
export interface WorkflowOrchestratorConfig {
  /** Starting AIMD WIP; clamped to [1, maxWip ?? 64]. Ignored when the run sets `workspaceDir`
   *  (lease-scoped concurrency then owns parallelism and WIP is pinned to 1). */
  initialWip?: number;
  /** Upper WIP ceiling for the AIMD controller (default: the KingmanScheduler
   *  ceiling in `OcelPowlRunOptions`; pinned to 1 when the run sets `workspaceDir`). */
  maxWip?: number;
  /** Bounded retries per stable failure signature (direct-run fallback: 3
   *  [powl-ocel-orchestrator.ts SignatureRetryLimiter]; `zcode run` CLI fallback: 6
   *  [run-cli.ts]). */
  maxRetriesPerSignature?: number;
  /** Exponential cooldown base in ms after transportBackpressure (429/timeout) before re-queue
   *  (direct-run fallback: 0 [powl-ocel-orchestrator.ts]; `zcode run` CLI fallback: 2000
   *  [run-cli.ts]). */
  backpressureCooldownMs?: number;
}

export interface WorkflowDocument {
  id: string;
  powl: PowlNode;
  /** Map from POWL activityId (or transition id) -> TransitionSpec */
  executors: Record<string, TransitionSpec>;
  /** Optional online AIMD / retry orchestration settings for `zcode run`. */
  orchestrator?: WorkflowOrchestratorConfig;
}

export type TransitionExecutorFn = (t: Transition) => Promise<ExecutionOutcome>;
