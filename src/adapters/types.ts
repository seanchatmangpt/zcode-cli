/**
 * Clean-room I/O & court plugin seam for zcode-cli v26.11.20.
 *
 * Core orchestrator stays domain-agnostic (PowlNode + TransitionExecutor only).
 * Ecosystem rules (sjira / marketplace / igniter / castle) live behind these
 * adapters as transition pre/post conditions. Authority ceiling is CONSTRUCT —
 * protected DO never lives in zcode-cli.
 *
 * See docs/sjira/v26.11.20/ard/ZCODE-CLI-SPEC-26.11.20.md Appendix E.
 */

import type { PowlNode } from "../powl-ocel-orchestrator.ts";

/** Machine exit taxonomy (Explore + Exploit).
 *  0 = PASS, 1 = FAIL_REFUSED, 2 = SUBJECT_MISSING, 3 = LOUD_SKIP.
 *  Standing contract (`standingFromExit`): 1 → REFUSED, 2 → BLOCKED, 3 → UNVERIFIED,
 *  0 → ALIVE / PARTIAL_ALIVE (sandbox) — fail-closed, never fake ALIVE.
 *  Severity dominance (`worstExitCode`): 1 > 2 > 3 > 0.
 *  Scope: this 0–3 vocabulary types court/preflight verdicts (PreflightResult,
 *  CourtVerdict, validateWriteScope) — NOT executor outcomes.
 *  `ExecutionOutcome.exitCode` (powl-ocel-orchestrator.ts) is a raw process code
 *  (arbitrary child exit-code passthrough; 124 = zcode stall timeout) and lives
 *  outside this taxonomy; it is interpreted by the courts, never normalized by
 *  the executors. */
export type ExitCode = 0 | 1 | 2 | 3;

/** Honest standing — never narrate sandbox/missing-seal as live ALIVE.
 *  Producer split: `standingFromExit` derives ALIVE/PARTIAL_ALIVE/REFUSED/BLOCKED/UNVERIFIED
 *  from ExitCode; TIMED_OUT/UNKNOWN/UNSUPPORTED arrive only from upstream work-order state
 *  (sjira-io candidate normalization), never synthesized from a passing exit. */
export type Standing =
  | "ALIVE"
  | "PARTIAL_ALIVE"
  | "REFUSED"
  | "BLOCKED"
  | "UNVERIFIED"
  | "TIMED_OUT"
  | "UNKNOWN"
  | "UNSUPPORTED";

/** Hard authority ceiling for the zcode-cli engine. ABI invariant: deliberately
 *  NOT unified with `AloopAuthorityCeiling` (receipt-sink.ts) — the engine
 *  ceiling excludes "DO" (protected DO never lives in zcode-cli), while the
 *  ALOOP receipt vocabulary admits "DO" because a receipt may record DO earned
 *  downstream through BRCE. Merging the two types would widen the engine
 *  ceiling to DO — fail-open. Never consumed as a runtime union here; it pins
 *  the header law above as a type. */
export type AuthorityCeiling = "OBSERVE" | "SELECT" | "CONSTRUCT";

export interface PreflightResult {
  ok: boolean;
  exitCode: ExitCode;
  detail: string;
}

export interface TransitionReceipt {
  cycleId: string;
  workOrderId: string;
  /** Raw executor standing as observed at transition completion (pre-court). */
  outcome: Standing;
  /** Final honest standing after courts/adapters; authoritative for ledger admission. */
  standing: Standing;
  sha256Receipt: string;
  detail?: string;
  baseSha?: string;
  ocelSha256?: string;
  artifactDigests?: Record<string, string>;
  twinParity?: Record<string, string>;
}

export interface CourtVerdict {
  exitCode: ExitCode;
  standing: Standing;
  diagnostics: string[];
  artifactDigests: Record<string, string>;
}

/**
 * Work-order source: ingress frontier → POWL, egress ledger/receipt.
 * Implemented by adapters/sjira-io.ts (and future sources).
 */
export interface WorkOrderSourceAdapter {
  readonly name: string;
  preflightVerify(): Promise<PreflightResult>;
  /** Compiles SJIRA_CANDIDATES / `ggen sjira frontier` → PartialOrder(V, ≺). */
  ingestFrontier(): Promise<PowlNode>;
  /** Appends SJIRA_LEDGER + loop_receipt.json (honest standing). */
  recordOutcome(receipt: TransitionReceipt): Promise<void>;
}

/**
 * Transition court: write-scope pre-condition + post-transition verification.
 * Implemented by marketplace-court, igniter-sync, castle-publish.
 */
export interface TransitionCourtAdapter {
  readonly name: string;
  validateWriteScope(files: string[]): Promise<ExitCode>;
  verifyPostTransition(workspaceDir: string): Promise<CourtVerdict>;
}

export interface AdapterRegistry {
  sources: WorkOrderSourceAdapter[];
  courts: TransitionCourtAdapter[];
}

/** Severity-dominance aggregate: REFUSED (1) > BLOCKED (2) > UNVERIFIED (3) > PASS (0).
 *  Deliberately NOT Math.max — collapse order follows the anti-fake-ALIVE taxonomy. */
export function worstExitCode(codes: readonly ExitCode[]): ExitCode {
  if (codes.includes(1)) return 1;
  if (codes.includes(2)) return 2;
  if (codes.includes(3)) return 3;
  return 0;
}

/** Map court/source failures into honest standing (anti-fake-ALIVE).
 *  Precedence invariant: `opts.blocked` dominates ALL exit codes (even 1/REFUSED —
 *  a caller-asserted BLOCKED is stronger than a derived REFUSED); `unverified` and
 *  `sandbox` apply only on a passing exit (0), in that order, before defaulting to
 *  ALIVE. */
export function standingFromExit(
  exitCode: ExitCode,
  opts: { sandbox?: boolean; unverified?: boolean; blocked?: boolean } = {}
): Standing {
  if (opts.blocked) return "BLOCKED";
  if (exitCode === 1) return "REFUSED";
  if (exitCode === 2) return "BLOCKED";
  if (exitCode === 3) return "UNVERIFIED";
  if (opts.unverified) return "UNVERIFIED";
  if (opts.sandbox) return "PARTIAL_ALIVE";
  return "ALIVE";
}
