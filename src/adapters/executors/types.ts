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
  /** Stdio MCP server command, e.g. ["node", "server.js"] */
  command?: string[];
  /** HTTP JSON-RPC MCP endpoint URL (takes precedence over `command`; exactly one of the two is required) */
  url?: string;
  /** Optional HTTP headers (e.g. Authorization) */
  headers?: Record<string, string>;
  /** MCP tool name to invoke via tools/call */
  tool: string;
  /** Arguments passed to tools/call */
  arguments?: Record<string, unknown>;
  /** Per-call timeout in ms (default 30_000) */
  timeoutMs?: number;
}

export interface A2aTransitionSpec {
  kind: "a2a";
  /** Primary A2A peer base URL (e.g. http://127.0.0.1:4000) */
  url: string;
  /** Optional failover peer URLs */
  fallbackUrls?: string[];
  /** Optional Agent Card discovery check (/.well-known/agent.json) before send */
  verifyAgentCard?: boolean;
  /** Optional JSON-RPC path (default "/a2a" or "/" if url already has a path) */
  rpcPath?: string;
  /** Task message text sent to tasks/send */
  message: string;
  /** Optional metadata attached to tasks/send */
  metadata?: Record<string, unknown>;
  /** Optional HTTP headers */
  headers?: Record<string, string>;
  /** Per-call timeout in ms (default 30_000) */
  timeoutMs?: number;
}

export interface HttpTransitionSpec {
  kind: "http";
  url: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: unknown;
  /** Accepted HTTP status codes (default: any 2xx) */
  expectedStatus?: number[];
  /** Per-call timeout in ms (default 30_000) */
  timeoutMs?: number;
}

export interface CommandTransitionSpec {
  kind: "cmd";
  command: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Per-call timeout in ms (default 60_000); timeout emits exitCode 1 + transportBackpressure=true. */
  timeoutMs?: number;
  /**
   * Optional relative path/dir write scope(s) for disjoint parallel execution in one checkout.
   * Scopes are normalized relative to `cwd` (glob `**` suffixes stripped; parent/absolute → `*`).
   * Absent or empty defaults to repo-wide `"*"` (serializes against all other writers).
   */
  writeScope?: string[];
  /** When true, bypasses write-scope lease serialization (pure read/verify step). */
  readOnly?: boolean;
}

export interface ZcodeTransitionSpec {
  kind: "zcode";
  workspaceDir: string;
  maxTurns?: number;
  repoInstructions?: string;
  /** Optional relative path/dir write scope(s); defaults to `[transition.targetFile]` or repo-wide `"*"`. */
  writeScope?: string[];
  /** When true, runs without acquiring a workspace write lease. */
  readOnly?: boolean;
  /**
   * When true, spawns `zcode -p "<prompt>"` with ZERO extra CLI flags or arguments
   * (also disables automatic `--resume <sessionId>` continuation on error_max_turns).
   */
  minimalFlags?: boolean;
  /** Optional stall timeout in ms; on trigger the child is killed and the outcome is
   *  exitCode 124 + transportBackpressure=true for AIMD re-queue. */
  timeoutMs?: number;
}

export type TransitionSpec =
  | McpTransitionSpec
  | A2aTransitionSpec
  | HttpTransitionSpec
  | CommandTransitionSpec
  | ZcodeTransitionSpec;

/**
 * Online AIMD / retry orchestration knobs forwarded to `executePowlWithTokenReplay`
 * (`OcelPowlRunOptions`) for `zcode run`-style concurrent transitions.
 */
export interface WorkflowOrchestratorConfig {
  /** Starting AIMD WIP; clamped to [1, maxWip ?? 64]. Ignored when the run sets `workspaceDir`
   *  (lease-scoped concurrency then owns parallelism and WIP is pinned to 1). */
  initialWip?: number;
  /** Upper WIP ceiling for the AIMD controller. */
  maxWip?: number;
  /** Bounded retries per stable failure signature (direct-run fallback: 3; foundry runner: 6). */
  maxRetriesPerSignature?: number;
  /** Exponential cooldown base in ms after transportBackpressure (429/timeout) before re-queue
   *  (direct-run fallback: 0; foundry runner: 5000). */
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
