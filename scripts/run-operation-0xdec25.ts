#!/usr/bin/env bun
/**
 * Operation 0xDEC25 ("Checking It Twice") — 20-Agent Recursive Cybernetic POWL 2.0 Coordinator
 *
 * Orchestrates up to MAX_WAVES = 6 waves of live headless `zcode` agents across
 * strictly disjoint Exclusive Chimney Leases on /Users/sac/zcode-cli, executing
 * all 4 cybernetic orders inside every agent (6-Bell Internal Cybernetic Cycle)
 * and halting only when Santa's Two-Pass Stopping Criterion achieves 2 consecutive
 * SILENT_NIGHT_CLEAN waves with byte-identical fixed-point digests.
 */

import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  anyScopeOverlaps,
  createCompositeExecutor
} from "./../src/adapters/executors/composite-executor.ts";
import type { TransitionSpec, WorkflowDocument } from "../src/adapters/executors/types.ts";
import { ocelToMermaid } from "../src/ocel-mermaid.ts";
import {
  executePowlWithTokenReplay,
  validatePowlTree,
  type OcelPowlRunResult,
  type PowlActivity,
  type PowlNode
} from "../src/powl-ocel-orchestrator.ts";
import { projectToXaasOcel2 } from "../src/run-cli.ts";

export const REPO_ROOT = resolve(import.meta.dir, "..");
export const MAX_WAVES = 6;

export const ALLOWED_AGENT_TYPES = [
  "Plan",
  "Explore",
  "ggen-author",
  "elixir-core",
  "ash-resource",
  "liveview",
  "python-shim",
  "test-author",
  "skeptic"
] as const;

export type AllowedAgentType = (typeof ALLOWED_AGENT_TYPES)[number];

export interface CyberneticAgentSpec {
  id: string;
  phase: "A" | "B" | "D";
  agentType: AllowedAgentType;
  roleName: string;
  readOnly: boolean;
  writeScope: string[];
  verifyCmd?: string;
  taskBrief: string;
}

export interface AgentTomlReceipt {
  ok: boolean;
  lane_id: string;
  agent_type?: string;
  leased_paths: string[];
  homomorphic_invariant: string;
  blind_spot_checked: string;
  verification_cmd_rc: number;
  gift_status: "NICE_SEAL" | "COAL_REFUSAL";
  reason?: string;
}

export interface PhaseCCheckResult {
  name: string;
  command: string[];
  exitCode: number;
  elapsedMs: number;
  ok: boolean;
  outputTail: string;
}

export interface PhaseCResult {
  ok: boolean;
  elapsedMs: number;
  genOcelPass1Sha256: string;
  genOcelPass2Sha256: string;
  projectionZeroByteDiff: boolean;
  fixedPointSha256: string;
  checks: PhaseCCheckResult[];
  newJunkFiles: string[];
}

export const SIX_BELL_INTRA_AGENT_PROMPT = `MANDATORY INTRA-AGENT 6-BELL INTERNAL CYBERNETIC CYCLE:

  [BELL 1 — INTERNAL S5 (THE POLARIS NORTH STAR & ALGEDONIC CORD)]
  Anchor to sovereign identity: truth over convenience, fail-closed refusal over silent drift.
  If an upstream dependency or requirement is contradictory or unsafe, pull the Silver Algedonic
  Sleigh Bell immediately (emit gift_status = "COAL_REFUSAL" with file:line proof) rather than
  fabricating filler.

  [BELL 2 — INTERNAL S4 + CONANT-ASHBY GOOD REGULATOR (STARLIGHT SCOUT)]
  Never act blindly. Read exact file:line ground truth in your leased boundary and adjacent seams
  first. Construct a compact homomorphic model of your subsystem:
  - Inputs & invariants -> Transformation law -> Expected observable post-state.
  Ensure your internal variety matches disturbance variety (Ashby's Law: V_regulator >= V_disturbance).

  [BELL 3 — SECOND-ORDER VON FOERSTER MIRROR (OBSERVING THE OBSERVER)]
  Interrogate your own blind spots before touching disk:
  "Where am I tempted to approximate, hardcode, or mirror a flawed assumption? If my change came
  from an adversary trying to sneak naughty coal past CI, how would it fail under boundary stress?"
  Autopoietic Rule: Fix the generative specification/ontology/template—never hand-patch downstream
  generated artifacts (src/generated/* is strictly read-only).

  [BELL 4 — INTERNAL S3 & S2 (WORKBENCH BARGAIN & SILENT NIGHT DAMPING)]
  - S3 Resource Bargain (Little's Law, L = lambda * W): Minimize tool round-trips and test scope
    (run ONLY your targeted bun test files; never run bun run build or full-repo suites inside a lane).
  - S2 Anti-Oscillation Lease: Mutate ONLY paths inside your assigned Exclusive Chimney Lease.
    Zero cross-lane file touches. Practice Dark Cockpit ("All is calm, all is bright"): suppress
    verbose prose; emit dense telemetry.

  [BELL 5 — INTERNAL S1 (AUTONOMIC TOYMAKING / PROJECTION)]
  Execute the minimal, exact, mechanical-sympathy implementation or audit within your leased boundary.

  [BELL 6 — INTERNAL S3* (INNER KRAMPUS — CHECKING IT TWICE)]
  Before reporting NICE_SEAL, drop your authorial bias and attempt one genuine falsification of
  your own work (boundary value, refusal path, or idempotence re-run). Emit a compact fenced
  toml receipt block at the very end of your response with these exact keys:
  lane_id = "<your id>"
  agent_type = "<your agentType>"
  leased_paths = ["..."]
  homomorphic_invariant = "..."
  blind_spot_checked = "..."
  verification_cmd_rc = 0
  gift_status = "NICE_SEAL" # or "COAL_REFUSAL"

HEARTH SAFETY LAWS (STRICT):
- Use rg or python3; avoid bare grep.
- NEVER run rm -rf, git commit, git push, git checkout, git reset, or any git command (Coordinator owns git).
- NEVER create git worktrees or edit src/generated/*.
- Zero mocks, zero vacuous assertions (expect(true).toBe(true)), zero silent error swallowing.`;

export const AGENT_ROSTER: readonly CyberneticAgentSpec[] = [
  // Phase A — Dusk Recon & Lease Lock (Wave 1 Only, readOnly)
  {
    id: "A01",
    phase: "A",
    agentType: "Plan",
    roleName: "FATHER CHRISTMAS / VSM S4-S3 ARCHITECT",
    readOnly: true,
    writeScope: [],
    taskBrief:
      "Read scripts/run-operation-0xdec25.ts and workflows/operation-0xdec25-north-pole-20-agents.json. Verify repository topology and confirm all 13 Phase B Chimney Leases (A05..A17) are pairwise disjoint and non-overlapping. Do NOT edit any files."
  },
  {
    id: "A02",
    phase: "A",
    agentType: "Explore",
    roleName: "STARLIGHT REINDEER SCOUT 1 (CORE ABIS & POWL)",
    readOnly: true,
    writeScope: [],
    taskBrief:
      "Perform a read-only file:line census of src/powl-ocel-orchestrator.ts and src/adapters/executors/* (types, composite-executor, lease-lock, zcode-executor). Report exact invariants and any boundary hazards. Do NOT edit any files."
  },
  {
    id: "A03",
    phase: "A",
    agentType: "Explore",
    roleName: "STARLIGHT REINDEER SCOUT 2 (ONTOLOGIES & PROJECTIONS)",
    readOnly: true,
    writeScope: [],
    taskBrief:
      "Perform a read-only file:line census of ontology/*.ttl, scripts/gen-ocel.ts, src/generated/, HANDWRITTEN.md, and package.json scripts. Verify projection integrity rules. Do NOT edit any files."
  },
  {
    id: "A04",
    phase: "A",
    agentType: "Explore",
    roleName: "STARLIGHT REINDEER SCOUT 3 (BUILD BUDGETS & FALSIFIERS)",
    readOnly: true,
    writeScope: [],
    verifyCmd: "bun test test/compliance-discover.test.ts",
    taskBrief:
      "Perform a read-only census of current test failures and refusal codes by running `bun test test/compliance-discover.test.ts` and inspecting src/compliance/kingman-scheduler.ts and src/compliance/ocel-discover.ts around the observed failure. Report exact file:line root cause. Do NOT edit any files."
  },

  // Phase B — Midnight Workshop Partial Order (13 disjoint write-scoped agents)
  {
    id: "A05",
    phase: "B",
    agentType: "ggen-author",
    roleName: "WAFER ELF A05 (ABI & EXECUTOR SCHEMAS)",
    readOnly: false,
    writeScope: ["src/adapters/executors/types.ts", "src/adapters/types.ts"],
    verifyCmd: "bun test test/autonomic-swarm-orchestrator.test.ts",
    taskBrief:
      "Audit src/adapters/executors/types.ts and src/adapters/types.ts for ABI/contract consistency (TransitionSpec, WorkflowOrchestratorConfig, readOnly, writeScope, minimalFlags, timeoutMs). Fix any missing docs/invariants only inside your lease if needed; verify with `bun test test/autonomic-swarm-orchestrator.test.ts`."
  },
  {
    id: "A06",
    phase: "B",
    agentType: "ggen-author",
    roleName: "WAFER ELF A06 (REFUSAL CROSSWALK & CLEAN-ROOM GUARDS)",
    readOnly: false,
    writeScope: ["src/compliance/config.ts", "src/adapters/clean-room-drift.ts"],
    verifyCmd: "bun test test/compliance-config.test.ts test/adapters.test.ts",
    taskBrief:
      "Audit refusal paths and fail-closed guards in src/compliance/config.ts and src/adapters/clean-room-drift.ts (ensuring git* sync cmds stay refused and config parsing stays prototype-pollution guarded). Verify with `bun test test/compliance-config.test.ts test/adapters.test.ts`."
  },
  {
    id: "A07",
    phase: "B",
    agentType: "ggen-author",
    roleName: "WAFER ELF A07 (KINGMAN & AIMD GEOMETRY)",
    readOnly: false,
    writeScope: ["src/compliance/kingman-scheduler.ts", "src/transport-telemetry.ts"],
    verifyCmd: "bun test test/compliance-discover.test.ts test/compliance-transactional-kingman.test.ts",
    taskBrief:
      "Inspect src/compliance/kingman-scheduler.ts (`finiteMax` fallback when `maxWip` is Infinity) and `test/compliance-discover.test.ts` line ~397 where `kingmanEq.rho` returned `0.5` instead of `< 0.5` for `n=2` equal-timestamp events. Fix the root cause cleanly inside `src/compliance/kingman-scheduler.ts` without breaking unbounded `maxWip` or any Kingman tests. Verify BOTH `bun test test/compliance-discover.test.ts test/compliance-transactional-kingman.test.ts` exit 0."
  },
  {
    id: "A08",
    phase: "B",
    agentType: "ggen-author",
    roleName: "WAFER ELF A08 (LOCK-FREE SCHEDULING & LEASES)",
    readOnly: false,
    writeScope: ["src/adapters/executors/lease-lock.ts", "src/adapters/executors/composite-executor.ts"],
    verifyCmd: "bun test test/autonomic-swarm-orchestrator.test.ts test/zcode-executor-fixes.test.ts",
    taskBrief:
      "Audit path-scope overlap resolution and O_EXCL stale-PID lease reaping in src/adapters/executors/lease-lock.ts and composite-executor.ts. Verify with `bun test test/autonomic-swarm-orchestrator.test.ts test/zcode-executor-fixes.test.ts`."
  },
  {
    id: "A09",
    phase: "B",
    agentType: "ggen-author",
    roleName: "WAFER ELF A09 (CRYPTOGRAPHIC RECEIPTS & PROVENANCE)",
    readOnly: false,
    writeScope: ["src/adapters/receipt-sink.ts", "src/compliance/disclosure.ts", "src/compliance/redactor.ts"],
    verifyCmd: "bun test test/compliance-redactor.test.ts test/compliance-art50.test.ts",
    taskBrief:
      "Audit fail-closed non-admit receipt honesty, secret redaction, and Art. 50 disclosure sidecar sealing inside your leased paths. Verify with `bun test test/compliance-redactor.test.ts test/compliance-art50.test.ts`."
  },
  {
    id: "A10",
    phase: "B",
    agentType: "ggen-author",
    roleName: "WAFER ELF A10 (OCEL 2.0, A* ALIGNMENT & OCPN)",
    readOnly: false,
    writeScope: [
      "src/compliance/ocel2.ts",
      "src/compliance/conformance.ts",
      "src/compliance/ocpn.ts",
      "src/compliance/ocel-discover.ts"
    ],
    verifyCmd: "bun test test/compliance-ocel2.test.ts test/compliance-alignment.test.ts",
    taskBrief:
      "Audit OCEL 2.0 validation, A* conformance, and OCPN/OC-DFG discovery invariants inside your leased paths (coordinate mentally with A07 on Kingman rho without touching kingman-scheduler.ts). Verify with `bun test test/compliance-ocel2.test.ts test/compliance-alignment.test.ts`."
  },
  {
    id: "A11",
    phase: "B",
    agentType: "ggen-author",
    roleName: "WAFER ELF A11 (MARKETPLACE & SJIRA CONTRACTS)",
    readOnly: false,
    writeScope: [
      "src/adapters/marketplace-court.ts",
      "src/adapters/igniter-sync.ts",
      "src/adapters/sjira-io.ts"
    ],
    verifyCmd: "bun test test/adapters-chicago.test.ts test/sjira-adapter.test.ts",
    taskBrief:
      "Audit marketplace court predicates, igniter sync checks, and sjira-io standing honesty inside your leased paths. Verify with `bun test test/adapters-chicago.test.ts test/sjira-adapter.test.ts`."
  },
  {
    id: "A12",
    phase: "B",
    agentType: "ggen-author",
    roleName: "WAFER ELF A12 (CLI & SELF-HOST POWL PIPELINE)",
    readOnly: false,
    writeScope: ["src/run-cli.ts", "src/foundry-cli.ts", "src/adapters/zcode-executor.ts"],
    verifyCmd: "bun test test/foundry-hitl-free.test.ts",
    taskBrief:
      "Audit `zcode run`, `zcode foundry`, and `zcode-executor.ts` backpressure/timeout/receipt paths inside your leased paths. Verify with `bun test test/foundry-hitl-free.test.ts`."
  },
  {
    id: "A13",
    phase: "B",
    agentType: "elixir-core",
    roleName: "TURNSTILE ARTIFICER A13 (OCEL TAP & CONFIG BRIDGE)",
    readOnly: false,
    writeScope: ["src/ocel-tap.ts", "src/runtime-config-bridge.ts"],
    verifyCmd: "bun test test/ocel-redaction.test.ts test/runtime-config.test.ts",
    taskBrief:
      "Audit OCEL tap ingest-time redaction, dual-log join sealing, and runtime config bridge boundaries inside your leased paths. Verify with `bun test test/ocel-redaction.test.ts test/runtime-config.test.ts`."
  },
  {
    id: "A14",
    phase: "B",
    agentType: "elixir-core",
    roleName: "TURNSTILE ARTIFICER A14 (GALL-WORK & PROVIDER BACKOFF)",
    readOnly: false,
    writeScope: ["src/gall-work.ts", "src/provider-backoff.ts"],
    verifyCmd: "bun test test/gall-work.test.ts",
    taskBrief:
      "Audit gall-work lease lifecycle, stripConstructChildEnv, and 429/1302 provider-backoff refusal paths inside your leased paths. Verify with `bun test test/gall-work.test.ts`."
  },
  {
    id: "A15",
    phase: "B",
    agentType: "ash-resource",
    roleName: "CHIMNEY REACTOR ENGINEER A15 (POWL & TRANSACTIONAL NET)",
    readOnly: false,
    writeScope: ["src/powl-ocel-orchestrator.ts", "src/compliance/transactional-net.ts"],
    verifyCmd: "bun test test/powl-ocel-orchestrator.test.ts test/powl-token-conservation.test.ts",
    taskBrief:
      "Audit POWL v2 WF-net token conservation, AIMD backpressure re-queue, and transactional Saga compensation inside your leased paths. Verify with `bun test test/powl-ocel-orchestrator.test.ts test/powl-token-conservation.test.ts`."
  },
  {
    id: "A16",
    phase: "B",
    agentType: "test-author",
    roleName: "CRASH-SLED RIGGER A16 (POWL & 0xDEC25 FALSIFIERS)",
    readOnly: false,
    writeScope: [
      "test/autonomic-swarm-orchestrator.test.ts",
      "test/zcode-executor-fixes.test.ts",
      "test/powl-ocel-orchestrator.test.ts",
      "test/operation-0xdec25-cybernetics.test.ts"
    ],
    verifyCmd:
      "bun test test/autonomic-swarm-orchestrator.test.ts test/zcode-executor-fixes.test.ts test/powl-ocel-orchestrator.test.ts test/operation-0xdec25-cybernetics.test.ts",
    taskBrief:
      "Audit and strengthen zero-mock Chicago-school falsification tests in `test/operation-0xdec25-cybernetics.test.ts` (and verify the other 3 POWL/executor test files). Ensure zero mocks, zero vacuous assertions, and strict falsifiers for 20-agent roster, disjoint leases, TOML receipt fail-closed parsing, and Two-Pass stopping criterion."
  },
  {
    id: "A17",
    phase: "B",
    agentType: "test-author",
    roleName: "CRASH-SLED RIGGER A17 (COMPLIANCE & RECEIPT FALSIFIERS)",
    readOnly: false,
    writeScope: [
      "test/compliance-discover.test.ts",
      "test/compliance-alignment.test.ts",
      "test/validate-receipts-integrity.test.ts"
    ],
    verifyCmd:
      "bun test test/compliance-alignment.test.ts test/validate-receipts-integrity.test.ts test/compliance-discover.test.ts",
    taskBrief:
      "Audit zero-mock Chicago compliance, alignment, and receipt-integrity falsifiers inside your leased paths. Do NOT weaken or relax any existing assertions (including `kingmanEq.rho < 0.5`). Verify with `bun test test/compliance-alignment.test.ts test/validate-receipts-integrity.test.ts test/compliance-discover.test.ts`."
  },

  // Phase D — The Krampus S3* Court (Read-Only Blind Audit)
  {
    id: "A18",
    phase: "D",
    agentType: "skeptic",
    roleName: "KRAMPUS S3* A18 (PHYSICS, ABI & RECEIPT CONSERVATION)",
    readOnly: true,
    writeScope: [],
    taskBrief:
      "STRICTLY READ-ONLY AUDIT. Inspect the latest Phase C report JSON (`out/operation-0xdec25/wave-*/phase-c.json`), OCEL token conservation/fitness, build timings, and receipt integrity. Verify every Phase C check exited 0 and no runtime/ABI bloat was introduced. Emit `COAL_REFUSAL` with file:line if any check failed or receipt conservation broke."
  },
  {
    id: "A19",
    phase: "D",
    agentType: "skeptic",
    roleName: "KRAMPUS S3* A19 (DOCTRINE, ZERO-MOCK & COAL SCANNER)",
    readOnly: true,
    writeScope: [],
    taskBrief:
      "STRICTLY READ-ONLY AUDIT. Use `rg` to scan `scripts/run-operation-0xdec25.ts`, `test/operation-0xdec25-cybernetics.test.ts`, `workflows/operation-0xdec25-north-pole-20-agents.json`, and `src/compliance/kingman-scheduler.ts` for mocks (`mockall`, `jest.fn`, `vi.fn`, `spyOn`), vacuous tests (`expect(true).toBe(true)`), `rm -rf`, skipped gates, or drift in `src/generated/` / `HANDWRITTEN.md`. Emit `COAL_REFUSAL` with file:line if any coal is found."
  },
  {
    id: "A20",
    phase: "D",
    agentType: "skeptic",
    roleName: "KRAMPUS S3* A20 (IDEMPOTENCE & SEAM BIJECTIVITY)",
    readOnly: true,
    writeScope: [],
    taskBrief:
      "STRICTLY READ-ONLY AUDIT. Inspect `out/operation-0xdec25/wave-*/phase-c.json` and `workflows/operation-0xdec25-north-pole-20-agents.json` to verify: (1) Phase B write scopes are pairwise disjoint, (2) `gen-ocel.ts --check` pass-1 SHA-256 == pass-2 SHA-256 (0 changed bytes), and (3) if a prior clean wave exists, fixed-point digests match byte-for-bit. Emit `COAL_REFUSAL` if any mismatch or missing proof exists."
  }
];

export function formatAgentPrompt(
  spec: CyberneticAgentSpec,
  wave: number,
  priorDiagnostics?: string
): string {
  const leaseText = spec.readOnly
    ? "READ-ONLY (zero repository file edits permitted)"
    : spec.writeScope.join(", ");

  const lines = [
    `OPERATION 0xDEC25 — WAVE ${wave} — AGENT ${spec.id} (${spec.roleName})`,
    `agentType = "${spec.agentType}"`,
    `Exclusive Chimney Lease: ${leaseText}`,
    "",
    SIX_BELL_INTRA_AGENT_PROMPT,
    "",
    `ASSIGNED TASK FOR ${spec.id}:`,
    spec.taskBrief
  ];
  if (spec.verifyCmd) {
    lines.push(`Targeted Verification Command: ${spec.verifyCmd}`);
  }
  if (priorDiagnostics) {
    lines.push("", `PRIOR WAVE REPAIR TICKET (fix these exact defects):`, priorDiagnostics);
  }
  return lines.join("\n");
}

function unquoteTomlString(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseTomlStringArray(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, "").replace(/\]$/, "").trim();
  if (!inner) return [];
  const items: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|([^,\s]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    const val = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (val) items.push(val);
  }
  return items;
}

function extractCandidateTomlBlocks(logText: string): string[] {
  const blocks: string[] = [];
  const fencedRe = /```(?:toml)?\s*\n([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = fencedRe.exec(logText)) !== null) {
    if (m[1] && /lane_id\s*=/.test(m[1]) && /gift_status\s*=/.test(m[1])) {
      blocks.push(m[1]);
    }
  }
  if (blocks.length > 0) return blocks;

  // Fallback for unfenced TOML tail in stdout
  const lines = logText.split(/\r?\n/);
  let current: string[] = [];
  for (const line of lines) {
    if (/^\s*(lane_id|agent_type|leased_paths|homomorphic_invariant|blind_spot_checked|verification_cmd_rc|gift_status)\s*=/.test(line)) {
      current.push(line);
    } else if (current.length > 0 && line.trim() === "") {
      blocks.push(current.join("\n"));
      current = [];
    }
  }
  if (current.length > 0) blocks.push(current.join("\n"));
  return blocks.filter((b) => /lane_id\s*=/.test(b) && /gift_status\s*=/.test(b));
}

export function parseAgentTomlReceipt(logText: string): AgentTomlReceipt {
  const blocks = extractCandidateTomlBlocks(logText);
  if (blocks.length === 0) {
    return {
      ok: false,
      lane_id: "UNKNOWN",
      leased_paths: [],
      homomorphic_invariant: "",
      blind_spot_checked: "",
      verification_cmd_rc: 1,
      gift_status: "COAL_REFUSAL",
      reason: "missing TOML receipt block with lane_id and gift_status"
    };
  }

  const block = blocks[blocks.length - 1]!;
  const kv = new Map<string, string>();
  for (const rawLine of block.split(/\r?\n/)) {
    // Strip TOML comments only outside double/single quotes
    let inDouble = false;
    let inSingle = false;
    let cut = rawLine.length;
    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i]!;
      if (ch === '"' && !inSingle && rawLine[i - 1] !== "\\") inDouble = !inDouble;
      else if (ch === "'" && !inDouble) inSingle = !inSingle;
      else if (ch === "#" && !inDouble && !inSingle) {
        cut = i;
        break;
      }
    }
    const clean = rawLine.slice(0, cut).trim();
    if (!clean) continue;
    const eqIdx = clean.indexOf("=");
    if (eqIdx === -1) continue;
    const key = clean.slice(0, eqIdx).trim();
    const val = clean.slice(eqIdx + 1).trim();
    kv.set(key, val);
  }

  const requiredKeys = [
    "lane_id",
    "leased_paths",
    "homomorphic_invariant",
    "blind_spot_checked",
    "verification_cmd_rc",
    "gift_status"
  ];
  for (const k of requiredKeys) {
    if (!kv.has(k)) {
      return {
        ok: false,
        lane_id: kv.has("lane_id") ? unquoteTomlString(kv.get("lane_id")!) : "UNKNOWN",
        leased_paths: [],
        homomorphic_invariant: "",
        blind_spot_checked: "",
        verification_cmd_rc: 1,
        gift_status: "COAL_REFUSAL",
        reason: `missing required TOML receipt key: ${k}`
      };
    }
  }

  const laneId = unquoteTomlString(kv.get("lane_id")!);
  const agentType = kv.has("agent_type") ? unquoteTomlString(kv.get("agent_type")!) : undefined;
  const leasedPaths = parseTomlStringArray(kv.get("leased_paths")!);
  const invariant = unquoteTomlString(kv.get("homomorphic_invariant")!);
  const blindSpot = unquoteTomlString(kv.get("blind_spot_checked")!);
  const rcRaw = kv.get("verification_cmd_rc")!;
  const rcNum = Number.parseInt(rcRaw, 10);
  // Strict TOML dec_int admission gate: parseInt alone coerces leading-digit
  // garbage ("0.5" -> 0, "0abc" -> 0, "0e0" -> 0, "+0.9" -> 0, "0x00" -> 0),
  // which would admit a receipt whose verification_cmd_rc was never a lawful
  // integer exit code. Canonical decimal integers only (no leading zeros, no
  // fraction/exponent/hex forms); parseInt keeps numeric reporting for
  // refused-but-numeric literals (-1 reports -1, 007 reports 7).
  const rcIsLawfulInteger = /^[+-]?(0|[1-9]\d*)$/.test(rcRaw) && Number.isFinite(rcNum);
  const giftStatusRaw = unquoteTomlString(kv.get("gift_status")!);

  if (
    !laneId ||
    !invariant ||
    !blindSpot ||
    !rcIsLawfulInteger ||
    (giftStatusRaw !== "NICE_SEAL" && giftStatusRaw !== "COAL_REFUSAL")
  ) {
    return {
      ok: false,
      lane_id: laneId || "UNKNOWN",
      ...(agentType ? { agent_type: agentType } : {}),
      leased_paths: leasedPaths,
      homomorphic_invariant: invariant,
      blind_spot_checked: blindSpot,
      verification_cmd_rc: Number.isFinite(rcNum) ? rcNum : 1,
      gift_status: "COAL_REFUSAL",
      reason: "malformed TOML receipt field values"
    };
  }

  const ok = giftStatusRaw === "NICE_SEAL" && rcNum === 0;
  const effectiveGiftStatus: "NICE_SEAL" | "COAL_REFUSAL" = ok ? "NICE_SEAL" : "COAL_REFUSAL";
  return {
    ok,
    lane_id: laneId,
    ...(agentType ? { agent_type: agentType } : {}),
    leased_paths: leasedPaths,
    homomorphic_invariant: invariant,
    blind_spot_checked: blindSpot,
    verification_cmd_rc: rcNum,
    gift_status: effectiveGiftStatus,
    ...(!ok ? { reason: `gift_status=${giftStatusRaw} verification_cmd_rc=${rcNum}` } : {})
  };
}

export function verifyRosterInvariants(roster: readonly CyberneticAgentSpec[] = AGENT_ROSTER): void {
  if (roster.length !== 20) {
    throw new Error(`Expected exactly 20 agents, got ${roster.length}`);
  }
  const seenIds = new Set<string>();
  const phaseBWriters: CyberneticAgentSpec[] = [];

  for (const a of roster) {
    if (seenIds.has(a.id)) {
      throw new Error(`Duplicate agent id: ${a.id}`);
    }
    seenIds.add(a.id);
    if (!ALLOWED_AGENT_TYPES.includes(a.agentType)) {
      throw new Error(`REFUSED[GENERALIST_AGENT]: ${a.id} has disallowed agentType=${a.agentType}`);
    }
    if ((a.phase === "A" || a.phase === "D") && (!a.readOnly || a.writeScope.length > 0)) {
      throw new Error(`Phase ${a.phase} agent ${a.id} must be readOnly with empty writeScope`);
    }
    if (a.phase === "B") {
      if (a.readOnly || a.writeScope.length === 0) {
        throw new Error(`Phase B agent ${a.id} must have non-empty writeScope`);
      }
      phaseBWriters.push(a);
    }
  }

  for (let i = 0; i < phaseBWriters.length; i += 1) {
    for (let j = i + 1; j < phaseBWriters.length; j += 1) {
      const x = phaseBWriters[i]!;
      const y = phaseBWriters[j]!;
      if (anyScopeOverlaps(x.writeScope, y.writeScope)) {
        throw new Error(
          `CHIMNEY_LEASE_OVERLAP: ${x.id} (${x.writeScope.join(",")}) overlaps ${y.id} (${y.writeScope.join(",")})`
        );
      }
    }
  }
}

export function buildWavePowlDocument(options: {
  wave: number;
  includePhaseA?: boolean;
  phaseBIds?: string[];
  includePhaseD?: boolean;
  priorDiagnostics?: Record<string, string>;
  workspaceDir?: string;
}): WorkflowDocument {
  verifyRosterInvariants(AGENT_ROSTER);
  const workspaceDir = options.workspaceDir ?? REPO_ROOT;
  const includePhaseA = options.includePhaseA ?? options.wave === 1;
  const includePhaseD = options.includePhaseD ?? true;
  const phaseBSet = options.phaseBIds ? new Set(options.phaseBIds) : null;

  const phaseAAgents = includePhaseA ? AGENT_ROSTER.filter((a) => a.phase === "A") : [];
  const phaseBAgents = AGENT_ROSTER.filter(
    (a) => a.phase === "B" && (phaseBSet === null || phaseBSet.has(a.id))
  );
  const phaseDAgents = includePhaseD ? AGENT_ROSTER.filter((a) => a.phase === "D") : [];

  const toActivity = (a: CyberneticAgentSpec): PowlActivity => ({
    kind: "activity",
    id: a.id,
    label: `[${a.agentType}] ${a.roleName}`,
    objectType: "CyberneticElf",
    activityKind: a.readOnly ? "readonly" : "mutating",
    ...(a.writeScope.length > 0 ? { fileScope: a.writeScope } : {})
  });

  const children: PowlNode[] = [];
  const order: Array<[string, string]> = [];

  if (phaseAAgents.length > 0) {
    children.push({
      kind: "partial_order",
      id: "phase-a-dusk-recon",
      children: phaseAAgents.map(toActivity),
      order: []
    });
  }
  if (phaseBAgents.length > 0) {
    children.push({
      kind: "partial_order",
      id: "phase-b-midnight-workshop",
      children: phaseBAgents.map(toActivity),
      order: []
    });
    if (phaseAAgents.length > 0) {
      order.push(["phase-a-dusk-recon", "phase-b-midnight-workshop"]);
    }
  }
  if (phaseDAgents.length > 0) {
    children.push({
      kind: "partial_order",
      id: "phase-d-krampus-audit",
      children: phaseDAgents.map(toActivity),
      order: []
    });
    if (phaseBAgents.length > 0) {
      order.push(["phase-b-midnight-workshop", "phase-d-krampus-audit"]);
    } else if (phaseAAgents.length > 0) {
      order.push(["phase-a-dusk-recon", "phase-d-krampus-audit"]);
    }
  }

  const powl: PowlNode = {
    kind: "partial_order",
    id: `operation-0xdec25-wave-${options.wave}`,
    children,
    order
  };
  validatePowlTree(powl);

  const executors: Record<string, TransitionSpec> = {};
  for (const a of [...phaseAAgents, ...phaseBAgents, ...phaseDAgents]) {
    executors[a.id] = {
      kind: "zcode",
      workspaceDir,
      minimalFlags: true,
      timeoutMs: 300_000,
      readOnly: a.readOnly,
      ...(a.writeScope.length > 0 ? { writeScope: a.writeScope } : {}),
      repoInstructions: formatAgentPrompt(a, options.wave, options.priorDiagnostics?.[a.id])
    };
  }

  return {
    id: `operation-0xdec25-wave-${options.wave}`,
    orchestrator: {
      initialWip: 4,
      maxWip: 6,
      maxRetriesPerSignature: 6,
      backpressureCooldownMs: 5000
    },
    powl,
    executors
  };
}

export function evaluateSilentNightClean(
  phaseC: Pick<PhaseCResult, "ok" | "projectionZeroByteDiff">,
  krampusReceipts: readonly AgentTomlReceipt[],
  newJunkFiles: readonly string[]
): boolean {
  if (!phaseC.ok || !phaseC.projectionZeroByteDiff) return false;
  if (newJunkFiles.length > 0) return false;
  if (krampusReceipts.length !== 3) return false;
  return krampusReceipts.every((r) => r.ok && r.gift_status === "NICE_SEAL");
}

function hashDirectoryTree(dir: string): string {
  const hash = createHash("sha256");
  const walk = (cur: string) => {
    const entries = readdirSync(cur).sort();
    for (const entry of entries) {
      const full = join(cur, entry);
      const st = statSync(full);
      const rel = full.slice(dir.length + 1);
      if (st.isDirectory()) {
        hash.update(`D:${rel}\n`);
        walk(full);
      } else {
        hash.update(`F:${rel}:${st.size}\n`);
        hash.update(readFileSync(full));
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return hash.digest("hex");
}

function gitPorcelainSet(cwd: string): Set<string> {
  const out = execFileSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" });
  return new Set(
    out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
  );
}

const PHASE_C_TEST_FILES = [
  "test/powl-ocel-orchestrator.test.ts",
  "test/autonomic-swarm-orchestrator.test.ts",
  "test/zcode-executor-fixes.test.ts",
  "test/compliance-alignment.test.ts",
  "test/compliance-discover.test.ts",
  "test/compliance-transactional-kingman.test.ts",
  "test/compliance-config.test.ts",
  "test/compliance-redactor.test.ts",
  "test/compliance-art50.test.ts",
  "test/ocel-redaction.test.ts",
  "test/validate-receipts-integrity.test.ts",
  "test/handwritten-residue.test.ts",
  "test/operation-0xdec25-cybernetics.test.ts"
];

function runTimedCommand(name: string, command: string[], cwd: string): PhaseCCheckResult {
  const start = performance.now();
  const res = spawnSync(command[0]!, command.slice(1), {
    cwd,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024
  });
  const elapsedMs = Math.round(performance.now() - start);
  const exitCode = res.status ?? 1;
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim();
  return {
    name,
    command,
    exitCode,
    elapsedMs,
    ok: exitCode === 0,
    outputTail: combined.slice(-2000)
  };
}

function runPhaseCFireplaceGate(
  waveDir: string,
  baselineStatus: Set<string>,
  allowedNewPrefixes: string[]
): PhaseCResult {
  const t0 = performance.now();
  const checks: PhaseCCheckResult[] = [];

  const genCheck1 = runTimedCommand("gen-ocel-pass-1", ["bun", "scripts/gen-ocel.ts", "--check"], REPO_ROOT);
  checks.push(genCheck1);
  const hash1 = hashDirectoryTree(join(REPO_ROOT, "src", "generated"));

  const genCheck2 = runTimedCommand("gen-ocel-pass-2", ["bun", "scripts/gen-ocel.ts", "--check"], REPO_ROOT);
  checks.push(genCheck2);
  const hash2 = hashDirectoryTree(join(REPO_ROOT, "src", "generated"));

  checks.push(runTimedCommand("typecheck", ["bun", "run", "typecheck"], REPO_ROOT));
  checks.push(runTimedCommand("build", ["bun", "run", "build"], REPO_ROOT));
  checks.push(runTimedCommand("chicago-gate-suite", ["bun", "test", ...PHASE_C_TEST_FILES], REPO_ROOT));

  const currentStatus = gitPorcelainSet(REPO_ROOT);
  const newJunkFiles: string[] = [];
  for (const entry of currentStatus) {
    if (baselineStatus.has(entry)) continue;
    const pathPart = entry.slice(2).trim();
    const allowed = allowedNewPrefixes.some((p) => pathPart === p || pathPart.startsWith(p));
    if (!allowed) {
      newJunkFiles.push(entry);
    }
  }

  const projectionZeroByteDiff = genCheck1.ok && genCheck2.ok && hash1 === hash2;
  const ok = checks.every((c) => c.ok) && projectionZeroByteDiff && newJunkFiles.length === 0;
  const elapsedMs = Math.round(performance.now() - t0);

  const fpHash = createHash("sha256");
  fpHash.update(hash2);
  const wfPath = join(REPO_ROOT, "workflows", "operation-0xdec25-north-pole-20-agents.json");
  if (existsSync(wfPath)) fpHash.update(readFileSync(wfPath));
  for (const c of checks) {
    fpHash.update(`${c.name}:${c.exitCode}\n`);
  }
  const fixedPointSha256 = fpHash.digest("hex");

  const result: PhaseCResult = {
    ok,
    elapsedMs,
    genOcelPass1Sha256: hash1,
    genOcelPass2Sha256: hash2,
    projectionZeroByteDiff,
    fixedPointSha256,
    checks,
    newJunkFiles
  };
  writeFileSync(join(waveDir, "phase-c.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

async function runWorkflowSubset(
  doc: WorkflowDocument,
  waveDir: string,
  subLabel: string
): Promise<{ run: OcelPowlRunResult; receipts: Record<string, AgentTomlReceipt> }> {
  const subDir = join(waveDir, subLabel);
  const logDir = join(subDir, "logs");
  const ocelDir = join(subDir, "ocel");
  mkdirSync(logDir, { recursive: true });
  mkdirSync(ocelDir, { recursive: true });

  // Override agent prompt dynamically to use full formatted prompt without changing executor types
  const customDoc: WorkflowDocument = {
    ...doc,
    executors: Object.fromEntries(
      Object.entries(doc.executors).map(([k, v]) => [k, v])
    )
  };
  const executor = createCompositeExecutor({
    executors: customDoc.executors,
    logDir
  });

  const run = await executePowlWithTokenReplay(customDoc.powl, executor, {
    outputDir: ocelDir,
    initialWip: customDoc.orchestrator?.initialWip ?? 4,
    maxWip: customDoc.orchestrator?.maxWip ?? 6,
    maxRetriesPerSignature: customDoc.orchestrator?.maxRetriesPerSignature ?? 6,
    backpressureCooldownMs: customDoc.orchestrator?.backpressureCooldownMs ?? 5000
  });

  writeFileSync(join(ocelDir, "workflow.ocel.mmd"), ocelToMermaid(run.ocel, run.workflowId));
  writeFileSync(
    join(ocelDir, "workflow.xaas-ocel2.json"),
    `${JSON.stringify(projectToXaasOcel2(run.ocel), null, 2)}\n`
  );

  const receipts: Record<string, AgentTomlReceipt> = {};
  for (const id of Object.keys(customDoc.executors)) {
    const lp = join(logDir, `${id}.log`);
    const text = existsSync(lp) ? readFileSync(lp, "utf8") : "";
    receipts[id] = parseAgentTomlReceipt(text);
  }
  return { run, receipts };
}

function mapFailuresToPhaseBLanes(
  phaseC: PhaseCResult,
  phaseBReceipts: Record<string, AgentTomlReceipt>,
  krampusReceipts: Record<string, AgentTomlReceipt>
): Record<string, string> {
  const diagnostics: Record<string, string> = {};
  const failedPhaseCText = phaseC.checks
    .filter((c) => !c.ok)
    .map((c) => `[${c.name} rc=${c.exitCode}]\n${c.outputTail}`)
    .join("\n\n");

  const krampusCoals = Object.entries(krampusReceipts)
    .filter(([, r]) => !r.ok || r.gift_status !== "NICE_SEAL")
    .map(([id, r]) => `${id}: ${r.reason ?? r.gift_status}`)
    .join("; ");

  for (const [id, r] of Object.entries(phaseBReceipts)) {
    if (!r.ok || r.gift_status !== "NICE_SEAL") {
      diagnostics[id] = `Prior receipt failed (${r.reason ?? r.gift_status}).`;
    }
  }

  if (failedPhaseCText || krampusCoals) {
    const combined = [failedPhaseCText, krampusCoals].filter(Boolean).join("\n");
    for (const a of AGENT_ROSTER.filter((x) => x.phase === "B")) {
      const mentions = a.writeScope.some((p) => combined.includes(p)) || combined.includes(a.id);
      if (mentions) {
        diagnostics[a.id] = [diagnostics[a.id], combined].filter(Boolean).join("\n");
      }
    }
    if (Object.keys(diagnostics).length === 0) {
      for (const fallback of ["A07", "A15", "A16", "A17"]) {
        diagnostics[fallback] = combined;
      }
    }
  }
  return diagnostics;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const workflowOutPath = join(REPO_ROOT, "workflows", "operation-0xdec25-north-pole-20-agents.json");

  if (argv.includes("--emit-workflow")) {
    const doc = buildWavePowlDocument({ wave: 1, includePhaseA: true, includePhaseD: true });
    mkdirSync(join(REPO_ROOT, "workflows"), { recursive: true });
    writeFileSync(workflowOutPath, `${JSON.stringify(doc, null, 2)}\n`);
    console.log(`EMITTED ${workflowOutPath}`);
    return 0;
  }

  let outDir = join(REPO_ROOT, "out", "operation-0xdec25");
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out-dir" && argv[i + 1]) {
      outDir = resolve(argv[i + 1]!);
      i += 1;
    }
  }
  mkdirSync(outDir, { recursive: true });

  // Emit canonical 20-agent workflow before wave 1
  const fullDoc = buildWavePowlDocument({ wave: 1, includePhaseA: true, includePhaseD: true });
  writeFileSync(workflowOutPath, `${JSON.stringify(fullDoc, null, 2)}\n`);

  const baselineStatus = gitPorcelainSet(REPO_ROOT);
  const allowedNewPrefixes = [
    "out/operation-0xdec25/",
    "scripts/run-operation-0xdec25.ts",
    "workflows/operation-0xdec25-north-pole-20-agents.json",
    "test/operation-0xdec25-cybernetics.test.ts",
    "HANDWRITTEN.md"
  ];

  const waveSummaries: Array<Record<string, unknown>> = [];
  const allAgentReceipts: Record<string, AgentTomlReceipt> = {};
  let consecutiveCleanWaves = 0;
  let priorDiagnostics: Record<string, string> = {};
  let activePhaseBIds: string[] = AGENT_ROSTER.filter((a) => a.phase === "B").map((a) => a.id);

  for (let wave = 1; wave <= MAX_WAVES; wave += 1) {
    const waveDir = join(outDir, `wave-${wave}`);
    mkdirSync(waveDir, { recursive: true });
    const isConfirmationWave = consecutiveCleanWaves === 1;

    let phaseAReceipts: Record<string, AgentTomlReceipt> = {};
    let phaseBReceipts: Record<string, AgentTomlReceipt> = {};

    if (wave === 1) {
      const docA = buildWavePowlDocument({
        wave,
        includePhaseA: true,
        phaseBIds: [],
        includePhaseD: false
      });
      const resA = await runWorkflowSubset(docA, waveDir, "phase-a");
      phaseAReceipts = resA.receipts;
      Object.assign(allAgentReceipts, phaseAReceipts);
    }

    if (!isConfirmationWave && activePhaseBIds.length > 0) {
      const docB = buildWavePowlDocument({
        wave,
        includePhaseA: false,
        phaseBIds: activePhaseBIds,
        includePhaseD: false,
        priorDiagnostics
      });
      const resB = await runWorkflowSubset(docB, waveDir, "phase-b");
      phaseBReceipts = resB.receipts;
      Object.assign(allAgentReceipts, phaseBReceipts);
    }

    const phaseC = runPhaseCFireplaceGate(waveDir, baselineStatus, allowedNewPrefixes);

    const docD = buildWavePowlDocument({
      wave,
      includePhaseA: false,
      phaseBIds: [],
      includePhaseD: true,
      priorDiagnostics: {
        A18: `Inspect Phase C gate at ${join(waveDir, "phase-c.json")} (wave ${wave}).`,
        A19: `Scan modified/new files for wave ${wave}.`,
        A20: `Verify wave ${wave} projection byte-identity and cross-wave digest.`
      }
    });
    const resD = await runWorkflowSubset(docD, waveDir, "phase-d");
    const krampusReceipts = resD.receipts;
    Object.assign(allAgentReceipts, krampusReceipts);

    const krampusList = ["A18", "A19", "A20"].map((id) => krampusReceipts[id]!);
    const phaseBAllNice = Object.values(phaseBReceipts).every(
      (r) => r.ok && r.gift_status === "NICE_SEAL"
    );
    const silentNightClean =
      evaluateSilentNightClean(phaseC, krampusList, phaseC.newJunkFiles) && phaseBAllNice;

    if (silentNightClean) {
      consecutiveCleanWaves += 1;
    } else {
      consecutiveCleanWaves = 0;
    }

    waveSummaries.push({
      wave,
      isConfirmationWave,
      silentNightClean,
      consecutiveCleanWaves,
      fixedPointSha256: phaseC.fixedPointSha256,
      phaseCElapsedMs: phaseC.elapsedMs,
      phaseCOk: phaseC.ok,
      projectionZeroByteDiff: phaseC.projectionZeroByteDiff,
      newJunkFiles: phaseC.newJunkFiles,
      phaseAReceipts,
      phaseBReceipts,
      krampusReceipts
    });

    console.log(
      `[WAVE ${wave}] silentNightClean=${silentNightClean} consecutive=${consecutiveCleanWaves} phaseC=${phaseC.ok} (${phaseC.elapsedMs}ms) digest=${phaseC.fixedPointSha256.slice(0, 12)}`
    );

    if (consecutiveCleanWaves >= 2) {
      break;
    }

    if (!silentNightClean) {
      priorDiagnostics = mapFailuresToPhaseBLanes(phaseC, phaseBReceipts, krampusReceipts);
      activePhaseBIds = Object.keys(priorDiagnostics);
      if (activePhaseBIds.length === 0) {
        activePhaseBIds = ["A07", "A15", "A16", "A17"];
      }
    }
  }

  const convergedTwice = consecutiveCleanWaves >= 2;
  const niceSealCount = AGENT_ROSTER.filter(
    (a) => allAgentReceipts[a.id]?.ok && allAgentReceipts[a.id]?.gift_status === "NICE_SEAL"
  ).length;
  const finalWave = waveSummaries[waveSummaries.length - 1]!;
  const ledger = {
    schema: "zcode.operation-0xdec25.sovereign-ledger/1",
    operation: "0xDEC25",
    status: convergedTwice ? "CONVERGED_TWICE" : "ALGEDONIC_HALT",
    wavesExecuted: waveSummaries.length,
    consecutiveCleanWaves,
    fixedPointSha256: finalWave.fixedPointSha256,
    niceSealCount,
    totalAgents: AGENT_ROSTER.length,
    allAgentReceipts,
    waves: waveSummaries
  };

  writeFileSync(join(outDir, "sovereign-ledger.json"), `${JSON.stringify(ledger, null, 2)}\n`);
  const mdLines = [
    "# Operation 0xDEC25 — Christmas Morning Sovereign Ledger",
    "",
    `- **Status**: \`${ledger.status}\``,
    `- **Waves Executed**: ${ledger.wavesExecuted}`,
    `- **Consecutive Clean Waves**: ${ledger.consecutiveCleanWaves}`,
    `- **Fixed-Point SHA-256**: \`${ledger.fixedPointSha256}\``,
    `- **Nice-Seal Tally**: ${niceSealCount}/${AGENT_ROSTER.length}`,
    "",
    "## Agent Receipts",
    "",
    "| Agent | Type | Phase | RC | Gift Status | Blind Spot Checked |",
    "| --- | --- | --- | --- | --- | --- |"
  ];
  for (const a of AGENT_ROSTER) {
    const r = allAgentReceipts[a.id];
    mdLines.push(
      `| ${a.id} | \`${a.agentType}\` | ${a.phase} | ${r ? r.verification_cmd_rc : 1} | \`${r ? r.gift_status : "COAL_REFUSAL"}\` | ${(r?.blind_spot_checked ?? r?.reason ?? "missing").replace(/\|/g, "/")} |`
    );
  }
  writeFileSync(join(outDir, "sovereign-ledger.md"), `${mdLines.join("\n")}\n`);
  console.log(JSON.stringify({
    operation: ledger.operation,
    status: ledger.status,
    wavesExecuted: ledger.wavesExecuted,
    fixedPointSha256: ledger.fixedPointSha256,
    niceSealCount: `${niceSealCount}/${AGENT_ROSTER.length}`
  }, null, 2));

  return convergedTwice ? 0 : 1;
}

if (import.meta.main) {
  const code = await main();
  process.exit(code);
}
