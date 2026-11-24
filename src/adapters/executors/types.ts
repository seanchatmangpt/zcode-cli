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
  /** HTTP JSON-RPC MCP endpoint URL (mutually exclusive with command) */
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
  timeoutMs?: number;
}

export interface CommandTransitionSpec {
  kind: "cmd";
  command: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface ZcodeTransitionSpec {
  kind: "zcode";
  workspaceDir: string;
  maxTurns?: number;
  repoInstructions?: string;
}

export type TransitionSpec =
  | McpTransitionSpec
  | A2aTransitionSpec
  | HttpTransitionSpec
  | CommandTransitionSpec
  | ZcodeTransitionSpec;

export interface WorkflowDocument {
  id: string;
  powl: PowlNode;
  /** Map from POWL activityId (or transition id) -> TransitionSpec */
  executors: Record<string, TransitionSpec>;
}

export type TransitionExecutorFn = (t: Transition) => Promise<ExecutionOutcome>;
