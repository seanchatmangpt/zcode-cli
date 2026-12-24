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
   *  taking the stdio path). A stdio spawn failure (e.g. ENOENT) maps to
   *  exitCode 2 — same subject-missing class as cmd (→ BLOCKED standing,
   *  never REFUSED). A stdio server that closes before answering the
   *  tools/call surfaces the raw child exit code (`code ?? 1`, `ok:false`,
   *  no transportBackpressure) — 0 on a clean early exit, i.e. the one
   *  ok/exitCode-divergent arm in the executor set (mcp-executor.ts
   *  close-before-response). */
  command?: string[];
  /** HTTP JSON-RPC MCP endpoint URL. One of `url` or `command` is required
   *  (neither → SUBJECT_MISSING exitCode 2 → BLOCKED standing per the ExitCode
   *  taxonomy); if both are set, `url` wins. */
  url?: string;
  /** Optional HTTP headers (e.g. Authorization); applies only to the `url`
   *  (HTTP) transport — inert under stdio (`command`). */
  headers?: Record<string, string>;
  /** MCP tool name to invoke via tools/call. Result-level fail-closed law
   *  (mcp-executor.ts): a 200-OK reply whose JSON-RPC body carries an `error`
   *  member or whose `result.isError === true` maps to exitCode 1
   *  (refusal-class) — transport success never upgrades a failed tool result
   *  to PASS; malformed/non-JSON replies likewise exitCode 1. */
  tool: string;
  /** Arguments passed to tools/call */
  arguments?: Record<string, unknown>;
  /** Per-call timeout in ms (default 30_000); on expiry the request is aborted and the
   *  outcome carries exitCode 1 + transportBackpressure=true for AIMD re-queue. The
   *  HTTP transport aborts an in-flight request (a completed response is never
   *  mis-read as a timeout); the stdio transport is child-process
   *  first-settler-wins like cmd — a server delivering its close in the same
   *  event-loop tick as the deadline can lose to the timer and be reported as a
   *  timeout (mcp-executor.ts has no decisive-exit guard). */
  timeoutMs?: number;
}

/** A2A (Agent-to-Agent) JSON-RPC peer transition, executed by
 *  `src/adapters/executors/a2a-executor.ts`. Fail-closed on task terminal
 *  states: an HTTP-200 tasks/send reply whose `status.state` is `failed`,
 *  `canceled`, or `rejected` is exitCode 1 (refusal-class, no
 *  transportBackpressure) — transport flags carry only transport events.
 *  Any other state passes (absent state defaults to "completed"). */
export interface A2aTransitionSpec {
  kind: "a2a";
  /** Primary A2A peer base URL (e.g. http://127.0.0.1:4000) */
  url: string;
  /** Optional failover peer URLs, tried in declaration order after `url`
   *  (first peer whose outcome is ok wins; when every peer fails, the LAST
   *  peer's outcome is returned, backpressure flag included only if that
   *  final attempt carried it). */
  fallbackUrls?: string[];
  /** Optional Agent Card discovery check (/.well-known/agent.json) before send.
   *  Failure classification (a2a-executor.ts): non-ok card or missing/malformed
   *  `card.name` → exitCode 1 without transportBackpressure (refusal-class);
   *  card 429/503 → exitCode 1 + transportBackpressure=true (AIMD re-queue).
   *  The card fetch shares the per-peer `timeoutMs` budget with tasks/send. */
  verifyAgentCard?: boolean;
  /** Optional JSON-RPC path appended to the peer base URL (leading slashes
   *  stripped). No default: when absent the request POSTs to the base URL
   *  verbatim (trailing slashes stripped) — no path is auto-appended. */
  rpcPath?: string;
  /** Task message text sent to tasks/send */
  message: string;
  /** Optional metadata attached to tasks/send */
  metadata?: Record<string, unknown>;
  /** Optional HTTP headers; applied to BOTH the agent-card discovery fetch and
   *  the tasks/send POST (a2a-executor.ts passes them on every request it makes). */
  headers?: Record<string, string>;
  /** Per-peer-attempt timeout in ms (default 30_000); on expiry the request is aborted and
   *  the outcome carries exitCode 1 + transportBackpressure=true for AIMD re-queue. NOT a
   *  whole-transition budget: each peer attempt (`url`, then `fallbackUrls` in order) gets
   *  a fresh timer (worst-case wall time ≈ timeoutMs × (1 + fallbackUrls.length)), and
   *  within one peer the optional agent-card discovery shares this single budget with
   *  tasks/send (a2a-executor.ts starts one timer per peer, never reset between fetches). */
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
   *  standing, never REFUSED. A child killed by an external signal (`close`
   *  with null code) reports exitCode 1 (refusal-class, no
   *  transportBackpressure) — this executor's own timeout settles first with
   *  exitCode 1 + backpressure, so the null-code arm never fires for timer
   *  kills. */
  command: string[];
  /** Child working directory. Dual role: spawn cwd AND the lease workspace root —
   *  write leasing happens only when this is set (composite-executor.ts router
   *  skips `withWriteScopeLeases` for cwd-less specs; `writeScope` is resolved
   *  against this dir). */
  cwd?: string;
  /** Extra child environment variables layered over the parent process env. */
  env?: Record<string, string>;
  /** Per-call timeout in ms (default 60_000); on expiry the child is killed (SIGTERM)
   *  and the outcome emits exitCode 1 + transportBackpressure=true. Classification is
   *  first-settler-wins: unlike the zcode executor's decisive-exit invariant, a child
   *  that delivers its natural exit in the same event-loop tick as the deadline can
   *  lose to the timer (node runs timers before pending exit callbacks — witnessed
   *  timer@527 | exit@544 for a child that exited 0 at ~50ms, zcode-executor.ts) and
   *  be reported exit 1 + transportBackpressure even though the work completed
   *  (command-executor.ts listens only on `close`, no exitCodeSeen guard). */
  timeoutMs?: number;
  /**
   * Optional relative path/dir write scope(s) for disjoint parallel execution in one checkout.
   * Honored only when a write lease is actually acquired (`cwd` set and `readOnly` false —
   * the router at composite-executor.ts skips leasing otherwise, making this field inert).
   * Scopes are normalized relative to `cwd` (glob `**`/`*` suffixes stripped; interior-glob
   * or escaping paths — parent `..` or absolute outside the workspace — widen to repo-wide
   * `"*"`; absolute paths inside the workspace relativize to their concrete scope — never
   * fail-open under-overlap; on case-insensitive filesystems (darwin/win32) scopes are
   * case-folded so "Src/x" and "src/x" cannot lease past each other).
   * Scope identity is physical, not literal (lease-lock.ts): each scope is realpath-folded
   * (leaf, else longest existing ancestor, else literal spelling) so symlink aliases inside
   * the tree are ONE scope, and a fold that escapes `cwd` widens to repo-wide `"*"`
   * fail-closed; normalized scopes are deduped + sorted.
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
   *  attempted — only when the child's stream emitted a `sessionId` AND the run was
   *  not classified transport backpressure (zcode-executor.ts resume loop: a
   *  `[1302]`-class rate-kill is rejected and re-queued by the AIMD layer, never
   *  resurrected via `--resume`); `minimalFlags` disables continuation entirely. */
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
   * Only the runtime's internal CLI flags are dropped — the child's OS-level cwd is
   * still `workspaceDir` via the spawn option (zcode-executor.ts `spawn(..., { cwd })`),
   * so the session keeps editing the leased checkout under minimalFlags; the dropped
   * `--cwd` flag is redundant with it, not the sole cwd carrier. */
  minimalFlags?: boolean;
  /** Optional stall timeout in ms; on trigger the child is SIGTERM'd (then SIGKILL'd after
   *  2s) and the outcome is exitCode 124 + transportBackpressure=true for AIMD re-queue.
   *  Decisive-exit invariant: the stall ladder is disarmed the moment the child's `exit`
   *  event fires, and 124 is classified only when the kill actually landed (natural
   *  `code === null`) — a child that delivers its real exit at the deadline keeps that
   *  exit code, never a synthesized 124 (zcode-executor.ts `handleEnd`); this bounds
   *  124 + transportBackpressure to genuine kills so the AIMD re-queue never fires
   *  against a transport event that did not happen.
   *  No default: absent or 0 means no stall kill (unbounded wait). Negative, non-finite,
   *  or > 2147483647 (node timer cap) values are REFUSED at executor construction
   *  (zcode-executor.ts), never silently disabled. Containment: through the composite
   *  router (composite-executor.ts) that construction throw rejects only the offending
   *  transition's promise — the orchestrator catches it as a `step_exception` step
   *  failure (powl-ocel-orchestrator.ts), never an unhandled rejection or run kill. */
  timeoutMs?: number;
}

/** Discriminated union on `kind`. ABI invariant: each member's `kind` literal is 1:1 with
 *  `ExecutorKind` and executor routing keys off `kind` (composite-executor.ts) — adding a
 *  member requires extending both, never reusing a `kind` literal.
 *  Timeout validation asymmetry: ONLY `ZcodeTransitionSpec.timeoutMs` is refused at
 *  executor construction (negative/non-finite/> 2147483647). The mcp/a2a/http/cmd
 *  `timeoutMs` fields pass unvalidated into setTimeout — negative, non-finite, or
 *  > 2147483647 values collapse to an immediate fire under node, surfacing as an
 *  instant transport timeout (exitCode 1 + transportBackpressure), never as an
 *  unbounded wait.
 *  Timeout classification asymmetry: fetch-based transports (mcp http, a2a, http)
 *  abort an in-flight request on expiry, so a completed response is never mis-read
 *  as a timeout; child-process transports (cmd, mcp stdio) are first-settler-wins —
 *  the timer can pre-empt a same-tick natural exit. Only zcode carries the
 *  decisive-exit invariant (a delivered natural exit beats a fired stall timer).
 *  Write-lease asymmetry: ONLY CommandTransitionSpec and ZcodeTransitionSpec carry
 *  `writeScope`/`readOnly` — leasing is router-owned (composite-executor.ts
 *  `withWriteScopeLeases`) and member-scoped; mcp/a2a/http never lease. cmd leases
 *  only when `cwd` is set (cwd-less specs skip `withWriteScopeLeases` entirely);
 *  zcode always leases against `workspaceDir` unless `readOnly`.
 *  Spawn-failure classification: every child-process transport maps a spawn
 *  error (ENOENT class) to exitCode 2 — subject-missing → BLOCKED standing,
 *  never REFUSED (command-executor.ts, mcp-executor.ts stdio, zcode-executor.ts
 *  — each via `child.on("error")`). The fetch-based transports have no spawn
 *  path: connection failures surface as exitCode 1, backpressure-flagged only
 *  when the error message is a timeout/abort (mcp/a2a/http catch arms).
 *  Close/null-code classification: cmd and mcp stdio map a signal-killed
 *  child's `close` (null code; each executor's own timeout path settles
 *  first, so this arm fires only for EXTERNAL kills) to `code ?? 1` →
 *  exitCode 1, refusal-class, no transportBackpressure. The mcp stdio arm
 *  doubles as the close-before-reply path and is the one ok/exitCode-divergent
 *  arm: `ok:false` even on a clean early exit 0 (see McpTransitionSpec.command). */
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
  /** Starting AIMD WIP; when set, clamped to [1, maxWip ?? 64] (clamp applies
   *  only to an explicitly-set value — powl-ocel-orchestrator.ts). Absent → the
   *  KingmanScheduler-derived initial WIP (OcelPowlRunOptions default). Ignored
   *  when the run sets `workspaceDir` (lease-scoped concurrency then owns
   *  parallelism and WIP is pinned to 1). */
  initialWip?: number;
  /** Upper WIP ceiling for the AIMD controller (default: the KingmanScheduler
   *  ceiling in `OcelPowlRunOptions`; pinned to 1 when the run sets `workspaceDir`). */
  maxWip?: number;
  /** Bounded retries per stable failure signature (direct-run fallback: 3
   *  [powl-ocel-orchestrator.ts SignatureRetryLimiter]; `zcode run` CLI fallback: 6
   *  [run-cli.ts]). Validation invariant: a non-integer or < 1 value is REFUSED
   *  at run start — the SignatureRetryLimiter constructor throws
   *  (src/compliance/transactional-net.ts), failing the run fail-closed, never
   *  clamped or silently defaulted. */
  maxRetriesPerSignature?: number;
  /** Exponential cooldown base in ms after transportBackpressure (429/timeout) before re-queue
   *  (direct-run fallback: 0 [powl-ocel-orchestrator.ts]; `zcode run` CLI fallback: 2000
   *  [run-cli.ts]). */
  backpressureCooldownMs?: number;
}

export interface WorkflowDocument {
  id: string;
  powl: PowlNode;
  /** Map from POWL activityId (or transition id) -> TransitionSpec. The composite
   *  router (composite-executor.ts) resolves a transition's spec as
   *  `executors[activityId ?? id] ?? executors[id]`; a transition matching no key
   *  is a routing gap, not a runtime fallback — it fails with SUBJECT_MISSING
   *  exitCode 2 (→ BLOCKED standing per the ExitCode taxonomy in
   *  ../types.ts), never a silent skip. */
  executors: Record<string, TransitionSpec>;
  /** Optional online AIMD / retry orchestration settings for `zcode run`. */
  orchestrator?: WorkflowOrchestratorConfig;
}

/** Executor seam consumed by the POWL orchestrator: one async invocation per
 *  transition returning the raw ExecutionOutcome (courts interpret `exitCode` —
 *  it is never normalized by an executor; see the ExitCode scope note in
 *  ../types.ts). Routing and write-lease acquisition live in
 *  composite-executor.ts, never inside the fn. */
export type TransitionExecutorFn = (t: Transition) => Promise<ExecutionOutcome>;
