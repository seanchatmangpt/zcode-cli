import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { validateOcel2 } from "../src/compliance/ocel2.ts";
import { anyScopeOverlaps, normalizeWriteScope, scopesOverlap } from "../src/adapters/executors/lease-lock.ts";
import { executePowlWithTokenReplay, validatePowlTree } from "../src/powl-ocel-orchestrator.ts";
import { projectToXaasOcel2 } from "../src/run-cli.ts";
import {
  AGENT_ROSTER,
  ALLOWED_AGENT_TYPES,
  MAX_WAVES,
  SIX_BELL_INTRA_AGENT_PROMPT,
  buildWavePowlDocument,
  evaluateSilentNightClean,
  formatAgentPrompt,
  parseAgentTomlReceipt,
  verifyRosterInvariants,
  type AgentTomlReceipt,
  type CyberneticAgentSpec
} from "../scripts/run-operation-0xdec25.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const WORKFLOW_PATH = join(REPO_ROOT, "workflows", "operation-0xdec25-north-pole-20-agents.json");

describe("Operation 0xDEC25 North Pole 20-Agent Cybernetic Loop (zero mocks)", () => {
  test("roster has exactly 20 agents A01..A20 with lawful agentTypes and read-only Phase A/D", () => {
    expect(AGENT_ROSTER.length).toBe(20);
    verifyRosterInvariants(AGENT_ROSTER);

    const ids = AGENT_ROSTER.map((a) => a.id);
    for (let i = 1; i <= 20; i += 1) {
      const expected = `A${String(i).padStart(2, "0")}`;
      expect(ids).toContain(expected);
    }

    for (const a of AGENT_ROSTER) {
      expect(ALLOWED_AGENT_TYPES.includes(a.agentType)).toBe(true);
      if (a.phase === "A" || a.phase === "D") {
        expect(a.readOnly).toBe(true);
        expect(a.writeScope).toEqual([]);
      } else {
        expect(a.readOnly).toBe(false);
        expect(a.writeScope.length).toBeGreaterThan(0);
      }
    }
  });

  test("all 13 Phase B Exclusive Chimney Leases are strictly pairwise disjoint", () => {
    const phaseB = AGENT_ROSTER.filter((a) => a.phase === "B");
    expect(phaseB.length).toBe(13);

    for (let i = 0; i < phaseB.length; i += 1) {
      for (let j = i + 1; j < phaseB.length; j += 1) {
        const x = phaseB[i]!;
        const y = phaseB[j]!;
        expect(anyScopeOverlaps(x.writeScope, y.writeScope)).toBe(false);
      }
    }

    // Lease REALITY falsifier: every leased path exists on disk and stays
    // repo-relative. A ghost-path lease (renamed or deleted file) passes the
    // disjointness algebra above while giving its agent nothing real to
    // write — and an absolute or `..`-carrying path escapes the repo root
    // before any overlap question even arises. Disjoint among REAL paths is
    // the contract; disjoint among ghosts is vacuous.
    for (const a of AGENT_ROSTER) {
      for (const p of a.writeScope) {
        expect(p.startsWith("/")).toBe(false);
        expect(p.split("/").includes("..")).toBe(false);
        expect(existsSync(join(REPO_ROOT, p))).toBe(true);
      }
    }
  });

  test("every agent prompt embeds all 6 internal cybernetic Bells and Hearth Safety Laws", () => {
    for (const a of AGENT_ROSTER) {
      const prompt = formatAgentPrompt(a, 1);
      for (let bell = 1; bell <= 6; bell += 1) {
        expect(prompt).toContain(`[BELL ${bell}`);
      }
      expect(prompt).toContain("HEARTH SAFETY LAWS");
      expect(prompt).toContain("Exclusive Chimney Lease");
      // Verbatim-embedding homomorphism: the prompt must contain the exported
      // SIX_BELL_INTRA_AGENT_PROMPT constant itself, not merely some text that
      // still mentions all 6 Bells. Substring pins above would keep passing if
      // formatAgentPrompt ever inlined a stale copy of the template while the
      // exported constant drifted — the constant is the single source of truth
      // every runtime and receipt consumer cites, so the rendered projection
      // must be its verbatim image.
      expect(prompt.includes(SIX_BELL_INTRA_AGENT_PROMPT)).toBe(true);
    }

    // The exported constant is itself the full contract: all 6 Bells, the
    // Hearth law header, and every Bell-6 receipt key the admission parser
    // requires (homomorphic with parseAgentTomlReceipt's requiredKeys).
    for (let bell = 1; bell <= 6; bell += 1) {
      expect(SIX_BELL_INTRA_AGENT_PROMPT).toContain(`[BELL ${bell}`);
    }
    expect(SIX_BELL_INTRA_AGENT_PROMPT).toContain("HEARTH SAFETY LAWS");
    for (const key of [
      "lane_id",
      "agent_type",
      "leased_paths",
      "homomorphic_invariant",
      "blind_spot_checked",
      "verification_cmd_rc",
      "gift_status"
    ]) {
      expect(SIX_BELL_INTRA_AGENT_PROMPT).toContain(`${key} =`);
    }
  });

  test("emitted POWL 2.0 workflow JSON exists and passes validatePowlTree", () => {
    expect(existsSync(WORKFLOW_PATH)).toBe(true);
    const parsed = JSON.parse(readFileSync(WORKFLOW_PATH, "utf8")) as ReturnType<
      typeof buildWavePowlDocument
    >;
    expect(parsed.id).toBe("operation-0xdec25-wave-1");
    validatePowlTree(parsed.powl);
    expect(Object.keys(parsed.executors).length).toBe(20);
  });

  test("parseAgentTomlReceipt admits valid NICE_SEAL and fails closed on COAL_REFUSAL or missing fields", () => {
    const valid = [
      "Checking subsystem...",
      "```toml",
      'lane_id = "A07"',
      'agent_type = "ggen-author"',
      'leased_paths = ["src/compliance/kingman-scheduler.ts"]',
      'homomorphic_invariant = "rho < 0.5 for n=2 equal-ts fallback"',
      'blind_spot_checked = "bounded maxWip=1 still yields finite rho"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"',
      "```"
    ].join("\n");

    const okRes = parseAgentTomlReceipt(valid);
    expect(okRes.ok).toBe(true);
    expect(okRes.lane_id).toBe("A07");
    expect(okRes.gift_status).toBe("NICE_SEAL");
    expect(okRes.leased_paths).toEqual(["src/compliance/kingman-scheduler.ts"]);

    const coalRes = parseAgentTomlReceipt(valid.replace('gift_status = "NICE_SEAL"', 'gift_status = "COAL_REFUSAL"'));
    expect(coalRes.ok).toBe(false);
    expect(coalRes.gift_status).toBe("COAL_REFUSAL");

    const nonzeroRc = parseAgentTomlReceipt(valid.replace("verification_cmd_rc = 0", "verification_cmd_rc = 1"));
    expect(nonzeroRc.ok).toBe(false);
    expect(nonzeroRc.gift_status).toBe("COAL_REFUSAL");

    const missingField = parseAgentTomlReceipt('```toml\nlane_id = "A07"\ngift_status = "NICE_SEAL"\n```');
    expect(missingField.ok).toBe(false);
    expect(missingField.gift_status).toBe("COAL_REFUSAL");

    const empty = parseAgentTomlReceipt("no receipt emitted");
    expect(empty.ok).toBe(false);
    expect(empty.gift_status).toBe("COAL_REFUSAL");
  });

  test("evaluateSilentNightClean enforces Phase C, zero byte diff, zero stray files, and 3/3 Krampus NICE_SEAL", () => {
    const niceKrampus = ["A18", "A19", "A20"].map((id) => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "checked",
      blind_spot_checked: "verified",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL" as const
    }));

    expect(evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, niceKrampus, [])).toBe(true);
    expect(evaluateSilentNightClean({ ok: false, projectionZeroByteDiff: true }, niceKrampus, [])).toBe(false);
    expect(evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: false }, niceKrampus, [])).toBe(false);
    expect(evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, niceKrampus, ["?? stray.tmp"])).toBe(
      false
    );

    const oneCoal = [
      niceKrampus[0]!,
      { ...niceKrampus[1]!, ok: false, gift_status: "COAL_REFUSAL" as const },
      niceKrampus[2]!
    ];
    expect(evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, oneCoal, [])).toBe(false);
  });

  test("Silent Night Krampus conjunction arms are independently falsifiable; predicate identity blind spots witnessed as they stand", () => {
    // Wave-15 rider (A16, 2026-12-07): the oneCoal probe above flips BOTH
    // conjuncts of the per-receipt Krampus arm (r.ok and gift_status) in one
    // mutation, so a regression that dropped either arm alone would survive
    // it. Each arm is falsified alone here: a failed check wearing a nice
    // seal, and a passing check carrying a coal seal.
    const nice = (id: string) => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "krampus arms are independently falsifiable",
      blind_spot_checked: "each conjunct fires alone before the hole census",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL" as const
    });
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };

    // Arm 1 alone: ok=false under a nice seal (failed check, forged polarity).
    const forgedSeal = [nice("A18"), { ...nice("A19"), ok: false }, nice("A20")];
    expect(forgedSeal[1]!.gift_status).toBe("NICE_SEAL");
    expect(evaluateSilentNightClean(cleanPhaseC, forgedSeal, [])).toBe(false);

    // Arm 2 alone: ok=true under a coal seal (check passed, gate refused).
    const coalPolarity = [
      nice("A18"),
      { ...nice("A19"), gift_status: "COAL_REFUSAL" as const },
      nice("A20")
    ];
    expect(coalPolarity[1]!.ok).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, coalPolarity, [])).toBe(false);

    // The lawful positive still admits after both single-arm refusals — the
    // arms refuse deformations, not the honest shape.
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19"), nice("A20")], [])).toBe(true);

    // HOLE WITNESSES (as they stand today; refusal-side lives outside this
    // lane's lease — the criterion module is coordinator-owned per the roster
    // write-boundary battery): the predicate binds receipt ARITY (3) and
    // polarity, but never binds the receipts to the skeptic roster. Three
    // nice receipts all claiming one lane, and three nice receipts claiming
    // Phase B writer lanes, both satisfy the halt criterion as shipped. A
    // future identity binding must flip these witnesses by changing the
    // criterion module — never by deleting or loosening the witnesses here.
    const allSameLane = [nice("A18"), nice("A18"), nice("A18")];
    expect(evaluateSilentNightClean(cleanPhaseC, allSameLane, [])).toBe(true);

    const foreignWriters = [nice("A05"), nice("A06"), nice("A07")];
    expect(evaluateSilentNightClean(cleanPhaseC, foreignWriters, [])).toBe(true);
  });

  test("Silent Night Krampus ARITY arm is witnessed by wrong-count probes, not merely bound: 0/1/2 all-NICE batteries keep the night dirty (a dropped skeptic cannot halt over blind evidence) and a phantom fourth skeptic cannot ride a lawful halt — deleting the length gate flips every probe here green-to-true while all 3-receipt probes stay green, so only a count mutation fires it", () => {
    // Wave-5 rider (A16, 2026-12-13): every prior probe of
    // evaluateSilentNightClean hands the predicate exactly 3 receipts with the
    // deformation applied to polarity inside the trio. The arity gate
    // (scripts/run-operation-0xdec25.ts, `krampusReceipts.length !== 3`) is
    // therefore a bound-but-unfired probe — the no-bits law this file polices.
    // Deleting the whole gate line keeps every existing 3-receipt probe green:
    // with the gate gone, [] falls through to the vacuously-true every(),
    // so the empty battery below flips false->true EXACTLY when the gate is
    // removed — a real mutation detector, provable without patching the
    // criterion module (which lives outside this lane's lease). 1 and 2
    // receipts (a crashed skeptic whose log was never synthesized) must never
    // halt the Two-Pass night over partial Krampus evidence; 4 receipts (a
    // duplicated or phantom skeptic riding the ledger) must fail closed too —
    // the lawful count is exactly 3, in BOTH overflow directions.
    const nice = (id: string) => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "krampus arity arm is witnessed by wrong-count probes",
      blind_spot_checked: "un-fired gate = no bits; only a count mutation fires this battery",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL" as const
    });
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };

    // The four deformations around the lawful count, every receipt NICE:
    expect(evaluateSilentNightClean(cleanPhaseC, [], [])).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18")], [])).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19")], [])).toBe(false);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19"), nice("A20"), nice("A18")], [])
    ).toBe(false);

    // Positive control after the four refusals: the refusals reject
    // deformation of the COUNT, not the honest shape — the all-NICE trio
    // still seals, and the batteries above share polarity with it (all
    // receipts ok+NICE_SEAL, clean Phase C, zero junk), so only the length
    // literal differs across each false pair.
    const trio = [nice("A18"), nice("A19"), nice("A20")];
    expect(evaluateSilentNightClean(cleanPhaseC, trio, [])).toBe(true);
    expect(trio.length).toBe(3);
  });

  test("roster phases partition exactly: A=A01..A04 readOnly recon, B=A05..A17 writers, D=A18..A20 skeptics", () => {
    const phaseA = AGENT_ROSTER.filter((a) => a.phase === "A");
    const phaseB = AGENT_ROSTER.filter((a) => a.phase === "B");
    const phaseD = AGENT_ROSTER.filter((a) => a.phase === "D");

    expect(phaseA.map((a) => a.id)).toEqual(["A01", "A02", "A03", "A04"]);
    expect(phaseB.map((a) => a.id)).toEqual([
      "A05",
      "A06",
      "A07",
      "A08",
      "A09",
      "A10",
      "A11",
      "A12",
      "A13",
      "A14",
      "A15",
      "A16",
      "A17"
    ]);
    expect(phaseD.map((a) => a.id)).toEqual(["A18", "A19", "A20"]);

    for (const a of phaseD) {
      expect(a.agentType).toBe("skeptic");
      expect(a.readOnly).toBe(true);
    }
    for (const a of phaseA) {
      expect(["Plan", "Explore"].includes(a.agentType)).toBe(true);
      expect(a.readOnly).toBe(true);
    }

    // Phase-literal closure on the DATA side: every roster entry carries one of
    // exactly three lawful phase literals. A phase spelled outside {A,B,D} must
    // be structurally impossible in the shipped roster — the runtime invariant
    // checker (scripts/run-operation-0xdec25.ts:582-598) only branches on A/D/B,
    // so an unknown literal would silently fall through every check there (no
    // readOnly enforcement, no writer-scope check, excluded from the pairwise
    // lease-overlap set). The data-side pin closes the shipped roster now; the
    // checker-side branch hole is a named open defect for the lane that owns
    // scripts/run-operation-0xdec25.ts (see verifyRosterInvariants phase guards).
    const LAWFUL_PHASES = ["A", "B", "D"];
    for (const a of AGENT_ROSTER) {
      expect(LAWFUL_PHASES.includes(a.phase)).toBe(true);
    }
  });

  test("A16 crash-sled lease is exactly the 4 POWL/executor falsifier test files", () => {
    const a16 = AGENT_ROSTER.find((a) => a.id === "A16");
    // Find-guard: a genuine null/refusal check over the real roster lookup
    // (computed subject — the self-comparison form this gate's vacuous
    // detector refuses fired live 2026-12-18; the repaired form is the
    // standing twin of the meta-gate's own roster find-guard below).
    expect(a16).toBeTruthy();
    expect(a16!.agentType).toBe("test-author");
    expect([...a16!.writeScope].sort()).toEqual([
      "test/autonomic-swarm-orchestrator.test.ts",
      "test/operation-0xdec25-cybernetics.test.ts",
      "test/powl-ocel-orchestrator.test.ts",
      "test/zcode-executor-fixes.test.ts"
    ]);
    expect(a16!.verifyCmd).toContain("test/operation-0xdec25-cybernetics.test.ts");

    // Lease/verify bijection: the lane's own gate must cover exactly its lease —
    // a verify command that drops a leased file stops witnessing it; one that
    // gains an extra file judges a boundary it does not own.
    // string[] annotation: String.match returns RegExpMatchArray, whose `.sort()`
    // would otherwise leak the array-with-required-index-0 brand into toEqual and
    // fail tsc against the plain string[] the lease carries.
    const verifyTokens: string[] = (a16!.verifyCmd!.match(/test\/[A-Za-z0-9._/-]+\.test\.ts/g) ?? []).sort();
    expect(verifyTokens).toEqual([...a16!.writeScope].sort());
  });

  test("full-roster lease census: every lane's Exclusive Chimney Lease is exactly these paths", () => {
    // Wave-7 rider (A16, 2026-12-06): the A16 pin above proves one lane's lease;
    // the disjointness batteries prove the leases cannot collide; the hygiene
    // battery proves every lease path exists and stays in-repo. None of them
    // proves WHAT any other lane is leased — a roster edit that silently
    // re-scopes A10 from four process-mining engines to one adjacent lawful
    // file (still existing, still repo-relative, still pairwise disjoint)
    // escapes every pin currently on the books. The lease set IS the operation
    // contract: the census pins all 20 lanes' scopes exactly, so a re-scope
    // flips red here and must be a conscious edit to this pin, never silent
    // drift. Extract-from-roster-then-compare would be circular (it would pin
    // the roster to itself); these literals are the contracted scopes, same
    // discipline as the A16 pin and the runner dispatch literals.
    const leaseOf = (id: string): string[] =>
      [...(AGENT_ROSTER.find((a) => a.id === id)!.writeScope)].sort();

    // Phase A/D skeptics and recon carry the empty scope — the readOnly law
    // already refuses a non-empty scope (verifyRosterInvariants), the census
    // completes the other direction: no recon or skeptic lane silently grows
    // one.
    for (const id of ["A01", "A02", "A03", "A04", "A18", "A19", "A20"]) {
      expect(leaseOf(id)).toEqual([]);
    }

    expect(leaseOf("A05")).toEqual(["src/adapters/executors/types.ts", "src/adapters/types.ts"]);
    expect(leaseOf("A06")).toEqual([
      "src/adapters/clean-room-drift.ts",
      "src/compliance/config.ts"
    ]);
    expect(leaseOf("A07")).toEqual([
      "src/compliance/kingman-scheduler.ts",
      "src/transport-telemetry.ts"
    ]);
    expect(leaseOf("A08")).toEqual([
      "src/adapters/executors/composite-executor.ts",
      "src/adapters/executors/lease-lock.ts"
    ]);
    expect(leaseOf("A09")).toEqual([
      "src/adapters/receipt-sink.ts",
      "src/compliance/disclosure.ts",
      "src/compliance/redactor.ts"
    ]);
    expect(leaseOf("A10")).toEqual([
      "src/compliance/conformance.ts",
      "src/compliance/ocel-discover.ts",
      "src/compliance/ocel2.ts",
      "src/compliance/ocpn.ts"
    ]);
    expect(leaseOf("A11")).toEqual([
      "src/adapters/igniter-sync.ts",
      "src/adapters/marketplace-court.ts",
      "src/adapters/sjira-io.ts"
    ]);
    expect(leaseOf("A12")).toEqual([
      "src/adapters/zcode-executor.ts",
      "src/foundry-cli.ts",
      "src/run-cli.ts"
    ]);
    expect(leaseOf("A13")).toEqual(["src/ocel-tap.ts", "src/runtime-config-bridge.ts"]);
    expect(leaseOf("A14")).toEqual(["src/gall-work.ts", "src/provider-backoff.ts"]);
    expect(leaseOf("A15")).toEqual([
      "src/compliance/transactional-net.ts",
      "src/powl-ocel-orchestrator.ts"
    ]);
    // A16 and A17 (the two test-only lanes) are subsumed here so the census is
    // the single complete lease document; the A16-only and class-law pins above
    // stay for their own reasons (verify bijection, member naming).
    expect(leaseOf("A16")).toEqual([
      "test/autonomic-swarm-orchestrator.test.ts",
      "test/operation-0xdec25-cybernetics.test.ts",
      "test/powl-ocel-orchestrator.test.ts",
      "test/zcode-executor-fixes.test.ts"
    ]);
    expect(leaseOf("A17")).toEqual([
      "test/compliance-alignment.test.ts",
      "test/compliance-discover.test.ts",
      "test/validate-receipts-integrity.test.ts"
    ]);

    // Census closure: exactly 13 Phase B lanes are pinned above and the roster
    // count is 20 — a lane added or removed without touching this pin is
    // structurally impossible (id-order pin + count gate catch the shape, this
    // census catches the contents).
    const phaseBCount = AGENT_ROSTER.filter((a) => a.phase === "B").length;
    expect(phaseBCount).toBe(13);
    expect(
      AGENT_ROSTER.filter((a) => a.phase === "B").map((a) => a.id).sort()
    ).toEqual([
      "A05", "A06", "A07", "A08", "A09", "A10", "A11",
      "A12", "A13", "A14", "A15", "A16", "A17"
    ]);
  });

  test("full-roster verifyCmd census: every lane's targeted verification command is exactly this string (or undefined)", () => {
    // Wave-8 rider (A16, 2026-12-13): the lease census pins WHAT each lane may
    // write; the verify-discipline battery pins the SHAPE of each lane's gate
    // (bun-test prefix, targeted tokens exist, no bun run) — but no pin named
    // the exact verifyCmd CONTENT. A roster edit that silently drops one judge
    // file from, say, A10's verifyCmd (still bun-test-shaped, tokens still
    // exist on disk, still passes every shape pin) re-scopes the lane's own
    // court with zero red anywhere: the dropped file stops witnessing its
    // boundary. Same drift class the lease census closed; same discipline —
    // extract-from-roster-then-compare would pin the roster to itself, so
    // these literals ARE the contracted gates. A16/A17 were already
    // transitively pinned (test-only bijection + lease census) and are
    // included anyway so this census is the single complete verify document,
    // mirroring the lease census that subsumed the A16/A17 pins.
    const verifyOf = (id: string): string | undefined =>
      AGENT_ROSTER.find((a) => a.id === id)!.verifyCmd;

    // Read-only lanes without a targeted probe carry no verification command —
    // the recon-exception pin (A04 only) already refuses the growth direction;
    // the census completes the other direction: no probe lane silently loses
    // its gate, no skeptic or silent recon lane grows one past that pin.
    for (const id of ["A01", "A02", "A03", "A18", "A19", "A20"]) {
      expect(verifyOf(id)).toBeUndefined();
    }

    expect(verifyOf("A04")).toBe("bun test test/compliance-discover.test.ts");
    expect(verifyOf("A05")).toBe("bun test test/autonomic-swarm-orchestrator.test.ts");
    expect(verifyOf("A06")).toBe("bun test test/compliance-config.test.ts test/adapters.test.ts");
    expect(verifyOf("A07")).toBe(
      "bun test test/compliance-discover.test.ts test/compliance-transactional-kingman.test.ts"
    );
    expect(verifyOf("A08")).toBe(
      "bun test test/autonomic-swarm-orchestrator.test.ts test/zcode-executor-fixes.test.ts"
    );
    expect(verifyOf("A09")).toBe("bun test test/compliance-redactor.test.ts test/compliance-art50.test.ts");
    expect(verifyOf("A10")).toBe("bun test test/compliance-ocel2.test.ts test/compliance-alignment.test.ts");
    expect(verifyOf("A11")).toBe("bun test test/adapters-chicago.test.ts test/sjira-adapter.test.ts");
    expect(verifyOf("A12")).toBe("bun test test/foundry-hitl-free.test.ts");
    expect(verifyOf("A13")).toBe("bun test test/ocel-redaction.test.ts test/runtime-config.test.ts");
    expect(verifyOf("A14")).toBe("bun test test/gall-work.test.ts");
    expect(verifyOf("A15")).toBe(
      "bun test test/powl-ocel-orchestrator.test.ts test/powl-token-conservation.test.ts"
    );
    expect(verifyOf("A16")).toBe(
      "bun test test/autonomic-swarm-orchestrator.test.ts test/zcode-executor-fixes.test.ts " +
        "test/powl-ocel-orchestrator.test.ts test/operation-0xdec25-cybernetics.test.ts"
    );
    expect(verifyOf("A17")).toBe(
      "bun test test/compliance-alignment.test.ts test/validate-receipts-integrity.test.ts " +
        "test/compliance-discover.test.ts"
    );

    // Census closure: exactly 14 lanes carry a verify gate (the A04 recon
    // exception + all 13 Phase B writers) in roster order, and the other 6 do
    // not — a lane that silently grows or loses a gate flips this count before
    // any per-lane literal is consulted.
    const withVerify = AGENT_ROSTER.filter((a) => a.verifyCmd !== undefined).map((a) => a.id);
    expect(withVerify).toEqual([
      "A04", "A05", "A06", "A07", "A08", "A09", "A10",
      "A11", "A12", "A13", "A14", "A15", "A16", "A17"
    ]);
  });

  test("full-roster agentType census: every lane's dispatched type is exactly this literal", () => {
    // Same drift class as the lease and verifyCmd censuses: ALLOWED_AGENT_TYPES
    // membership (roster test) and the phase-partition type families
    // (Plan/Explore recon, skeptic Krampus) prove LAWFULNESS, not IDENTITY — a
    // roster edit swapping, say, A08 from ggen-author to ash-resource (both
    // lawful types) escapes every pin on the books while silently changing the
    // dispatched agentType embedded in every prompt and receipt. Before this
    // census only A16 (test-author) and Phase D (skeptic) carried per-lane
    // type pins; these literals are the contracted identities, and
    // extract-from-roster-then-compare would be circular.
    const typeOf = (id: string): string => AGENT_ROSTER.find((a) => a.id === id)!.agentType;

    expect(typeOf("A01")).toBe("Plan");
    expect(typeOf("A02")).toBe("Explore");
    expect(typeOf("A03")).toBe("Explore");
    expect(typeOf("A04")).toBe("Explore");
    for (const id of ["A05", "A06", "A07", "A08", "A09", "A10", "A11", "A12"]) {
      expect(typeOf(id)).toBe("ggen-author");
    }
    expect(typeOf("A13")).toBe("elixir-core");
    expect(typeOf("A14")).toBe("elixir-core");
    expect(typeOf("A15")).toBe("ash-resource");
    expect(typeOf("A16")).toBe("test-author");
    expect(typeOf("A17")).toBe("test-author");
    for (const id of ["A18", "A19", "A20"]) {
      expect(typeOf(id)).toBe("skeptic");
    }

    // Census closure: the type distribution is exactly 1/3/8/2/1/2/3. A swap
    // inside one family keeps this distribution but flips the per-lane
    // literal; a swap across families flips both — the two pins are
    // independent discriminators of the same edit.
    const distribution = AGENT_ROSTER.reduce<Record<string, number>>((acc, a) => {
      acc[a.agentType] = (acc[a.agentType] ?? 0) + 1;
      return acc;
    }, {});
    expect(distribution).toEqual({
      Plan: 1,
      Explore: 3,
      "ggen-author": 8,
      "elixir-core": 2,
      "ash-resource": 1,
      "test-author": 2,
      skeptic: 3
    });
  });

  test("test-only leases carry the lease/verify bijection as a class law, not an A16 privilege", () => {
    // Generalization of the A16 pin: ANY lane whose entire lease is test files
    // must verify exactly its lease — dropping a leased file stops witnessing
    // it; gaining an extra file judges a boundary the lane does not own. Lanes
    // with src/ leases are exempt BY DESIGN: their verify files are judges
    // owned by other lanes (Judge != Candidate — A08 verifying through A16's
    // falsifiers is the lawful shape, not contamination).
    const testOnlyLanes = AGENT_ROSTER.filter(
      (a) =>
        a.writeScope.length > 0 &&
        a.writeScope.every((p) => /^test\/[A-Za-z0-9._/-]+\.test\.ts$/.test(p))
    );
    // The pin names the class members explicitly so a roster edit that adds a
    // third test-only lane inherits the law consciously, never silently.
    expect(testOnlyLanes.map((a) => a.id).sort()).toEqual(["A16", "A17"]);

    for (const lane of testOnlyLanes) {
      expect(lane.verifyCmd).toBeTruthy();
      const tokens: string[] = (lane.verifyCmd!.match(/test\/[A-Za-z0-9._/-]+\.test\.ts/g) ?? []).sort();
      expect(tokens).toEqual([...lane.writeScope].sort());
    }

    // A17's verify order differs from its lease order on purpose — set equality
    // above is order-insensitive; this additionally pins that no token is a
    // near-miss spelling (e.g. a file that exists but is not leased).
    const a17 = AGENT_ROSTER.find((a) => a.id === "A17")!;
    for (const t of a17.verifyCmd!.match(/test\/[A-Za-z0-9._/-]+\.test\.ts/g) ?? []) {
      expect(a17.writeScope).toContain(t);
    }
  });

  test("verifyRosterInvariants refuses synthetic roster violations (fail-closed battery)", () => {
    // Wrong count (19 via slice) — the count gate fires before anything else.
    expect(() => verifyRosterInvariants(AGENT_ROSTER.slice(0, 19))).toThrow(/Expected exactly 20 agents, got 19/);

    // Duplicate id at lawful count.
    const duplicate = AGENT_ROSTER.slice(0, 19).concat({
      ...AGENT_ROSTER[0]!,
      taskBrief: "duplicate probe"
    });
    expect(() => verifyRosterInvariants(duplicate)).toThrow(/Duplicate agent id: A01/);

    // Disallowed agentType (generalist refusal). The bogus literal is deliberately
    // outside AllowedAgentType; route through `unknown` so the runtime invariant
    // (not the compiler) is what refuses it.
    const badType = AGENT_ROSTER.map((a, i) =>
      i === 0 ? ({ ...a, agentType: "no-such-generalist" } as unknown as CyberneticAgentSpec) : a
    );
    expect(() => verifyRosterInvariants(badType)).toThrow(/REFUSED\[GENERALIST_AGENT\]: A01/);

    // Phase A agent made writable.
    const writableA = AGENT_ROSTER.map((a, i) =>
      i === 0 ? { ...a, readOnly: false, writeScope: ["src/rogue.ts"] } : a
    );
    expect(() => verifyRosterInvariants(writableA)).toThrow(/Phase A agent A01 must be readOnly/);

    // Phase B writer with empty scope.
    const emptyB = AGENT_ROSTER.map((a) => (a.id === "A16" ? { ...a, writeScope: [] } : a));
    expect(() => verifyRosterInvariants(emptyB)).toThrow(/Phase B agent A16 must have non-empty writeScope/);

    // A17 poaching one of A16's leased files must trip CHIMNEY_LEASE_OVERLAP.
    const poached = AGENT_ROSTER.map((a) =>
      a.id === "A17" ? { ...a, writeScope: [...a.writeScope, "test/powl-ocel-orchestrator.test.ts"] } : a
    );
    expect(() => verifyRosterInvariants(poached)).toThrow(/CHIMNEY_LEASE_OVERLAP: A16 .* overlaps A17/);

    // The pairwise scan is generic, not an A16/A17 privilege: src-writer
    // lanes poaching each other's files trip the same gate in BOTH poach
    // directions, and the message order is the writer iteration order
    // (earlier roster writer named first) regardless of which lane did the
    // poaching — so a message-order regression is caught independently of
    // the overlap detection itself.
    const poachedForward = AGENT_ROSTER.map((a) =>
      a.id === "A05" ? { ...a, writeScope: [...a.writeScope, "src/foundry-cli.ts"] } : a
    );
    expect(() => verifyRosterInvariants(poachedForward)).toThrow(/CHIMNEY_LEASE_OVERLAP: A05 .* overlaps A12/);

    const poachedReverse = AGENT_ROSTER.map((a) =>
      a.id === "A12" ? { ...a, writeScope: [...a.writeScope, "src/adapters/executors/types.ts"] } : a
    );
    expect(() => verifyRosterInvariants(poachedReverse)).toThrow(/CHIMNEY_LEASE_OVERLAP: A05 .* overlaps A12/);
  });

  test("verifyRosterInvariants battery extends: 21-count, Phase D writable/scoped, Phase B readOnly, generalist writer", () => {
    // 21 lawful-unique entries refuse on the count gate (it fires before anything else).
    const twentyOne = [...AGENT_ROSTER, { ...AGENT_ROSTER[0]!, id: "A21", taskBrief: "extra probe" }];
    expect(() => verifyRosterInvariants(twentyOne)).toThrow(/Expected exactly 20 agents, got 21/);

    // Phase D skeptic made writable must refuse (Krampus stays read-only).
    const writableD = AGENT_ROSTER.map((a) => (a.id === "A18" ? { ...a, readOnly: false } : a));
    expect(() => verifyRosterInvariants(writableD)).toThrow(/Phase D agent A18 must be readOnly/);

    // Phase D with non-empty scope but readOnly kept true still refuses.
    const scopedD = AGENT_ROSTER.map((a) => (a.id === "A19" ? { ...a, writeScope: ["src/rogue.ts"] } : a));
    expect(() => verifyRosterInvariants(scopedD)).toThrow(/Phase D agent A19 must be readOnly/);

    // Phase B writer forced readOnly refuses: writers must be able to write their lease.
    const readonlyB = AGENT_ROSTER.map((a) => (a.id === "A05" ? { ...a, readOnly: true } : a));
    expect(() => verifyRosterInvariants(readonlyB)).toThrow(/Phase B agent A05 must have non-empty writeScope/);

    // Generalist agentType on a Phase B writer refuses with the typed refusal.
    const generalistB = AGENT_ROSTER.map((a, i) =>
      i === 4 ? ({ ...a, agentType: "no-such-generalist" } as unknown as CyberneticAgentSpec) : a
    );
    expect(() => verifyRosterInvariants(generalistB)).toThrow(/REFUSED\[GENERALIST_AGENT\]: A05/);
  });

  test("roster leases are lawful repo-relative existing paths; verifyCmd test files exist; agent-type law pinned", () => {
    // Chimney lease hygiene: a lease that escapes the repo (absolute path,
    // traversal, glob wildcard) would slip past pairwise disjointness —
    // segment-prefix overlap never matches an escape — and serialize with
    // nobody, so the roster itself must never carry one.
    for (const a of AGENT_ROSTER) {
      for (const p of a.writeScope) {
        expect(p.startsWith("/")).toBe(false);
        expect(p.includes("..")).toBe(false);
        expect(/[*?[\]{}]/.test(p)).toBe(false);
        // Anti-fabrication (A19 wave-5 coal class): a lease naming a
        // nonexistent artifact is ledger drift before any lane even runs.
        expect(existsSync(join(REPO_ROOT, p))).toBe(true);
      }
    }

    // Every targeted verification command names test files that exist on
    // disk — a verifyCmd pointing at a deleted test crashes the lane's own
    // gate before it can emit an honest receipt.
    for (const a of AGENT_ROSTER) {
      if (a.verifyCmd === undefined) continue;
      const tokens = a.verifyCmd.match(/test\/[A-Za-z0-9._/-]+\.test\.ts/g) ?? [];
      expect(tokens.length).toBeGreaterThan(0);
      for (const t of tokens) {
        expect(existsSync(join(REPO_ROOT, t))).toBe(true);
      }
    }

    // The allowed-type law is exactly these 9 identities: adding "generalist"
    // here would silently disarm REFUSED[GENERALIST_AGENT]; removing one
    // would strand every roster entry that cites it.
    expect([...ALLOWED_AGENT_TYPES].sort()).toEqual([
      "Explore",
      "Plan",
      "ash-resource",
      "elixir-core",
      "ggen-author",
      "liveview",
      "python-shim",
      "skeptic",
      "test-author"
    ]);
  });

  test("roster ids are exactly A01..A20 in order with non-empty roleName and taskBrief", () => {
    expect(AGENT_ROSTER.map((a) => a.id)).toEqual(
      Array.from({ length: 20 }, (_, i) => `A${String(i + 1).padStart(2, "0")}`)
    );
    for (const a of AGENT_ROSTER) {
      expect(a.roleName.length).toBeGreaterThan(0);
      expect(a.taskBrief.length).toBeGreaterThan(0);
    }
  });

  test("formatAgentPrompt: wave header, lease listing, repair-ticket section iff diagnostics, verify line iff verifyCmd", () => {
    const a16 = AGENT_ROSTER.find((a) => a.id === "A16")!;
    const a18 = AGENT_ROSTER.find((a) => a.id === "A18")!;

    const withDiag = formatAgentPrompt(a16, 2, "A07: kingman rho regression persisted");
    expect(withDiag).toContain("OPERATION 0xDEC25 — WAVE 2 — AGENT A16");
    for (const p of a16.writeScope) {
      expect(withDiag).toContain(p);
    }
    expect(withDiag).toContain("PRIOR WAVE REPAIR TICKET (fix these exact defects):");
    expect(withDiag).toContain("A07: kingman rho regression persisted");
    expect(withDiag).toContain(`Targeted Verification Command: ${a16.verifyCmd}`);

    // Renderer fidelity holds for every lane, not just A16: the renderer is a
    // verbatim projector — it embeds exactly the ticket string the caller
    // hands it. Lane-scoping of repair tickets is NOT enforced here (a string
    // parameter has no lane identity to check against); it is enforced one
    // layer up, at buildWavePowlDocument's keyed lookup priorDiagnostics?.[a.id]
    // (scripts/run-operation-0xdec25.ts:696) — pinned in BOTH directions in
    // the buildWavePowlDocument battery: A16's ticket reaches A16's executor
    // instructions and never reaches A05's.
    const a05Lane = AGENT_ROSTER.find((a) => a.id === "A05")!;
    const a05WithDiag = formatAgentPrompt(a05Lane, 2, "A05: executor ABI drift on TransitionSpec");
    expect(a05WithDiag).toContain("PRIOR WAVE REPAIR TICKET (fix these exact defects):");
    expect(a05WithDiag).toContain("A05: executor ABI drift on TransitionSpec");

    // Boundary: an empty diagnostics string is falsy at the renderer's
    // emission gate — no dangling repair-ticket header may be emitted for it.
    expect(formatAgentPrompt(a05Lane, 2, "")).not.toContain("PRIOR WAVE REPAIR TICKET");

    // Without diagnostics the repair-ticket section is absent, wave number still current.
    const noDiag = formatAgentPrompt(a16, 3);
    expect(noDiag).toContain("OPERATION 0xDEC25 — WAVE 3 — AGENT A16");
    expect(noDiag).not.toContain("PRIOR WAVE REPAIR TICKET");

    // Read-only Phase D agent: lease line is the read-only form and no verify line.
    const readOnlyPrompt = formatAgentPrompt(a18, 1);
    expect(readOnlyPrompt).toContain(
      "Exclusive Chimney Lease: READ-ONLY (zero repository file edits permitted)"
    );
    expect(readOnlyPrompt).not.toContain("Targeted Verification Command:");
  });

  test("formatAgentPrompt identity contract holds roster-wide, at every wave, in both directions", () => {
    // The A16/A18 pins above sample one writer and one skeptic; this loop pins
    // the FULL prompt identity contract for all 20 lanes and across waves —
    // a prompt that drops a leased file dispatches the agent against the wrong
    // boundary, and a prompt that leaks writeScope into a read-only lane tells
    // a Krampus it may edit. Both directions are pinned per lane class.
    for (const a of AGENT_ROSTER) {
      for (const wave of [1, 2, MAX_WAVES]) {
        const prompt = formatAgentPrompt(a, wave);
        // Lane identity line carries the exact id, role, and agentType literal —
        // the same literal the optional agent_type receipt key round-trips.
        expect(prompt).toContain(`OPERATION 0xDEC25 — WAVE ${wave} — AGENT ${a.id} (${a.roleName})`);
        expect(prompt).toContain(`agentType = "${a.agentType}"`);

        if (a.readOnly) {
          // Read-only lease form, and NEVER the writer lease listing (a
          // readOnly spec has writeScope [] — any path text on the lease line
          // is a leak from the write branch).
          expect(prompt).toContain(
            "Exclusive Chimney Lease: READ-ONLY (zero repository file edits permitted)"
          );
          expect(prompt).not.toContain("Exclusive Chimney Lease: src/");
          expect(prompt).not.toContain("Exclusive Chimney Lease: test/");
        } else {
          // Every leased path is embedded verbatim; the READ-ONLY form must not
          // appear on a writer's prompt (it would override the lease into
          // self-refusal).
          expect(prompt).not.toContain("READ-ONLY (zero repository file edits permitted)");
          expect(prompt).toContain(`Exclusive Chimney Lease: ${a.writeScope.join(", ")}`);
          for (const p of a.writeScope) {
            expect(prompt).toContain(p);
          }
        }

        // Verify-line law mirrors the roster discipline test, on the prompt
        // surface: writers and A04 carry their exact command; all other
        // read-only lanes carry none.
        if (a.verifyCmd) {
          expect(prompt).toContain(`Targeted Verification Command: ${a.verifyCmd}`);
        } else {
          expect(prompt).not.toContain("Targeted Verification Command:");
        }
      }
    }
  });

  test("buildWavePowlDocument: subset exact, wave-2 drops phase-a, A->D edge when B empty, damping pinned", () => {
    const a16 = AGENT_ROSTER.find((a) => a.id === "A16")!;

    // phaseBIds subset selects exactly the named lawful agents into executors and POWL.
    const w2 = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A05", "A16"],
      includePhaseD: false
    });
    expect(Object.keys(w2.executors).sort()).toEqual(["A05", "A16"]);
    expect(w2.id).toBe("operation-0xdec25-wave-2");
    if (w2.powl.kind !== "partial_order") {
      throw new Error(`wave-2 root must be partial_order, got ${w2.powl.kind}`);
    }
    expect(w2.powl.children.map((c) => c.id)).toEqual(["phase-b-midnight-workshop"]);
    expect(w2.powl.order).toEqual([]);
    const w2PhaseB = w2.powl.children[0]!;
    if (w2PhaseB.kind !== "partial_order") {
      throw new Error(`wave-2 phase-b must be partial_order, got ${w2PhaseB.kind}`);
    }
    const acts = w2PhaseB.children.filter((c) => c.kind === "activity");
    expect(acts.map((c) => (c.kind === "activity" ? c.id : ""))).toEqual(["A05", "A16"]);
    const a16Act = acts.find((c) => c.kind === "activity" && c.id === "A16");
    if (!a16Act || a16Act.kind !== "activity") throw new Error("A16 activity missing from wave-2 phase-b");
    expect(a16Act.label).toContain("[test-author]");
    expect(a16Act.fileScope).toEqual(a16.writeScope);
    expect(a16Act.activityKind).toBe("mutating");

    // Repair diagnostics flow into the named lane's executor instructions —
    // and into NO other lane's. This is the lane-scoping law's true enforcement
    // surface: the keyed lookup priorDiagnostics?.[a.id] projects each ticket
    // to exactly one executor, so a leaked ticket (the whole fleet receiving
    // every lane's repair order) would send foreign lanes against boundaries
    // they do not own. Both directions pinned: A16's ticket reaches A16, and
    // A05's instructions carry neither the ticket text nor the section header.
    const diagDoc = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A05", "A16"],
      includePhaseD: false,
      priorDiagnostics: { A16: "fix the rho regression" }
    });
    const diagEx = diagDoc.executors["A16"]!;
    if (diagEx.kind !== "zcode") throw new Error(`A16 executor must be kind=zcode, got ${diagEx.kind}`);
    expect(diagEx.repoInstructions).toContain("PRIOR WAVE REPAIR TICKET (fix these exact defects):");
    expect(diagEx.repoInstructions).toContain("fix the rho regression");
    const diagA05Ex = diagDoc.executors["A05"]!;
    if (diagA05Ex.kind !== "zcode") throw new Error(`A05 executor must be kind=zcode, got ${diagA05Ex.kind}`);
    expect(diagA05Ex.repoInstructions).not.toContain("PRIOR WAVE REPAIR TICKET");
    expect(diagA05Ex.repoInstructions).not.toContain("fix the rho regression");

    // workspaceDir override is lease-faithful (scope + read-only bit carried through).
    const wsDoc = buildWavePowlDocument({
      wave: 9,
      includePhaseA: false,
      phaseBIds: ["A16"],
      includePhaseD: false,
      workspaceDir: "/tmp/dec25-alternate-ws"
    });
    const wsEx = wsDoc.executors["A16"]!;
    if (wsEx.kind !== "zcode") throw new Error(`A16 executor must be kind=zcode, got ${wsEx.kind}`);
    expect(wsEx.workspaceDir).toBe("/tmp/dec25-alternate-ws");
    expect(wsEx.readOnly).toBe(false);
    expect(wsEx.writeScope).toEqual(a16.writeScope);

    // Phase A + D only (empty B): direct A -> D precedence edge, D executors read-only, scopeless.
    const wAD = buildWavePowlDocument({ wave: 2, includePhaseA: true, phaseBIds: [], includePhaseD: true });
    if (wAD.powl.kind !== "partial_order") {
      throw new Error(`A+D root must be partial_order, got ${wAD.powl.kind}`);
    }
    expect(wAD.powl.children.map((c) => c.id)).toEqual(["phase-a-dusk-recon", "phase-d-krampus-audit"]);
    expect(wAD.powl.order).toEqual([["phase-a-dusk-recon", "phase-d-krampus-audit"]]);
    expect(Object.keys(wAD.executors).sort()).toEqual(["A01", "A02", "A03", "A04", "A18", "A19", "A20"]);
    for (const id of ["A18", "A19", "A20"]) {
      const ex = wAD.executors[id]!;
      if (ex.kind !== "zcode") throw new Error(`${id} executor must be kind=zcode, got ${ex.kind}`);
      expect(ex.readOnly).toBe(true);
      expect(ex.writeScope).toBeUndefined();
    }

    // Silent Night damping bounds are pinned on the canonical wave-1 document.
    expect(buildWavePowlDocument({ wave: 1 }).orchestrator).toEqual({
      initialWip: 4,
      maxWip: 6,
      maxRetriesPerSignature: 6,
      backpressureCooldownMs: 5000
    });
  });

  test("buildWavePowlDocument phaseBIds determinism: input order never leaks, duplicates dedupe", () => {
    // Unsorted subset input must project to roster-canonical activity order:
    // the emitted POWL is a deterministic function of the SET of lanes, never
    // of the caller's array spelling.
    const unsorted = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A16", "A05", "A11"],
      includePhaseD: false
    });
    if (unsorted.powl.kind !== "partial_order") throw new Error("wave-2 root must be partial_order");
    const phaseB = unsorted.powl.children[0]!;
    if (phaseB.kind !== "partial_order") throw new Error("wave-2 phase-b must be partial_order");
    expect(phaseB.children.map((c) => (c.kind === "activity" ? c.id : ""))).toEqual([
      "A05",
      "A11",
      "A16"
    ]);
    expect(Object.keys(unsorted.executors).sort()).toEqual(["A05", "A11", "A16"]);

    // Duplicate ids in the subset must not double-emit activities or executors:
    // a repeated POWL activity id would fail validatePowlTree's namespace law.
    const dupes = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A16", "A16", "A05"],
      includePhaseD: false
    });
    expect(Object.keys(dupes.executors).sort()).toEqual(["A05", "A16"]);
    if (dupes.powl.kind !== "partial_order") throw new Error("dupe root must be partial_order");
    const dupePhaseB = dupes.powl.children[0]!;
    if (dupePhaseB.kind !== "partial_order") throw new Error("dupe phase-b must be partial_order");
    const dupeIds = dupePhaseB.children
      .filter((c) => c.kind === "activity")
      .map((c) => (c.kind === "activity" ? c.id : ""));
    expect(dupeIds).toEqual(["A05", "A16"]);
    expect(new Set(dupeIds).size).toBe(dupeIds.length);
    validatePowlTree(dupes.powl);
  });

  test("verifyRosterInvariants zero-arg default pins the exported default roster (not an empty or stale array)", () => {
    // The parameterless form is the exported API surface any runtime can call.
    // A default of [] (or a stale 19-element array) would throw the count gate
    // here while every explicit-roster battery above stays green — so
    // not.toThrow() is the falsifiable pin that the DEFAULT binding is the
    // lawful 20-agent roster, not merely that the roster itself is lawful.
    expect(() => verifyRosterInvariants()).not.toThrow();
  });

  test("buildWavePowlDocument phaseBIds membership: unknown lane ids emit nothing (dispatch-set typo shrinks the wave silently — refusal-side lives outside this lane's lease)", () => {
    // Ground truth probed live in this session (bun -e over
    // scripts/run-operation-0xdec25.ts) before pinning — no behavior below is
    // asserted from reading alone. The builder intersects phaseBIds with
    // AGENT_ROSTER, so an id outside the roster never fabricates an executor
    // or a phantom POWL activity: the emitted fleet is exactly
    // phaseBIds ∩ roster. This is a WITNESS of the silent-shrink channel —
    // a typo'd dispatch set ("A6" vs "A06") loses a lane without any
    // refusal — and the throw-on-unknown fix belongs to the lane that owns
    // scripts/run-operation-0xdec25.ts. When that lane closes the hole, this
    // pin flips red as the conscious tripwire edit.
    const mixed = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A16", "A99"],
      includePhaseD: false
    });
    expect(Object.keys(mixed.executors).sort()).toEqual(["A16"]);
    if (mixed.powl.kind !== "partial_order") throw new Error("mixed root must be partial_order");
    const mixedPhaseB = mixed.powl.children[0]!;
    if (mixedPhaseB.kind !== "partial_order") throw new Error("mixed phase-b must be partial_order");
    expect(mixedPhaseB.children.map((c) => (c.kind === "activity" ? c.id : ""))).toEqual(["A16"]);
    expect(JSON.stringify(mixed)).not.toContain("A99");
  });

  test("lease scope overlap semantics: prefix-boundary overlap caught, sibling paths disjoint", () => {
    expect(anyScopeOverlaps(["src/adapters"], ["src/adapters/executors/types.ts"])).toBe(true);
    expect(anyScopeOverlaps(["src/adapters/igniter-sync.ts"], ["src/adapters/marketplace-court.ts"])).toBe(false);
    expect(anyScopeOverlaps(["test/a.test.ts"], ["test/ab.test.ts"])).toBe(false);
    expect(anyScopeOverlaps(["*"], ["anything/at/all.ts"])).toBe(true);
    expect(anyScopeOverlaps([], ["anything/at/all.ts"])).toBe(false);

    // Identical scopes are the strongest overlap: the `a === b` branch must
    // fire even though no two roster leases are ever spelled identically —
    // a source regression deleting the equality arm would pass every roster
    // pairwise test silently while letting two lanes claim one file.
    expect(anyScopeOverlaps(["src/a.ts"], ["src/a.ts"])).toBe(true);
    expect(anyScopeOverlaps(["src/a.ts", "src/b.ts"], ["src/b.ts"])).toBe(true);

    // Segment-boundary law: overlap requires shared path SEGMENTS, not a raw
    // string prefix. The predicate checks startsWith(`${other}/`) with the
    // separator inside the prefix, so a regression to bare startsWith would
    // serialize src/adapter against src/adapters/* and src against srcx/* —
    // over-serializing leases and silently collapsing the disjoint-lane
    // parallelism the 12-lane peak-WIP test depends on.
    expect(anyScopeOverlaps(["src/adapter"], ["src/adapters/x.ts"])).toBe(false);
    expect(anyScopeOverlaps(["src"], ["srcx/y.ts"])).toBe(false);
    // Directory-prefix containment without a trailing separator still overlaps:
    // the segment prefix IS the directory, so a lease on src/a owns src/a/b.ts.
    expect(anyScopeOverlaps(["src/a"], ["src/a/b.ts"])).toBe(true);
  });

  test("parseAgentTomlReceipt fail-closed battery: missing block, missing keys, malformed values, adversarial blocks", () => {
    // The exact prior-wave failure: no TOML block at all in the agent log.
    const none = parseAgentTomlReceipt("Work complete. All checks passed.");
    expect(none.ok).toBe(false);
    expect(none.lane_id).toBe("UNKNOWN");
    expect(none.gift_status).toBe("COAL_REFUSAL");
    expect(none.reason).toBe("missing TOML receipt block with lane_id and gift_status");

    // Dead-agent path: runWorkflowSubset feeds `existsSync(lp) ? read : ""` —
    // an empty log (agent never started) must fail closed exactly like prose-only.
    const emptyLog = parseAgentTomlReceipt("");
    expect(emptyLog.ok).toBe(false);
    expect(emptyLog.lane_id).toBe("UNKNOWN");
    expect(emptyLog.verification_cmd_rc).toBe(1);
    expect(emptyLog.reason).toBe("missing TOML receipt block with lane_id and gift_status");

    const receiptArray = (mutate: (line: string) => string = (l) => l): string[] =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts", "test/powl-ocel-orchestrator.test.ts"]',
        'homomorphic_invariant = "two-pass halt requires 2 consecutive clean waves"',
        'blind_spot_checked = "krampus boundary falsified"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].map(mutate);
    const receiptLines = (mutate?: (line: string) => string): string => receiptArray(mutate).join("\n");

    // BELL 6's template itself carries a trailing comment on gift_status; the parser
    // must strip comments outside quotes without corrupting the value.
    const withComment = parseAgentTomlReceipt(
      "```toml\n" +
        receiptLines((l) => (l.startsWith("gift_status") ? `${l} # or "COAL_REFUSAL"` : l)) +
        "\n```"
    );
    expect(withComment.ok).toBe(true);
    expect(withComment.gift_status).toBe("NICE_SEAL");
    expect(withComment.lane_id).toBe("A16");
    expect(withComment.leased_paths).toEqual([
      "test/operation-0xdec25-cybernetics.test.ts",
      "test/powl-ocel-orchestrator.test.ts"
    ]);

    // CRLF line endings tolerated end-to-end.
    const crlf = parseAgentTomlReceipt("```toml\r\n" + receiptLines().split("\n").join("\r\n") + "\r\n```");
    expect(crlf.ok).toBe(true);
    expect(crlf.leased_paths).toHaveLength(2);

    // Last fenced block wins: a NICE first block cannot mask a later COAL, and vice versa.
    const niceBlock = "```toml\n" + receiptLines() + "\n```";
    const coalBlock =
      "```toml\n" +
      receiptLines((l) => (l.startsWith("gift_status") ? 'gift_status = "COAL_REFUSAL"' : l)) +
      "\n```";
    const coalAfterNice = parseAgentTomlReceipt(`${niceBlock}\n${coalBlock}`);
    expect(coalAfterNice.ok).toBe(false);
    expect(coalAfterNice.gift_status).toBe("COAL_REFUSAL");
    const niceAfterCoal = parseAgentTomlReceipt(`${coalBlock}\n${niceBlock}`);
    expect(niceAfterCoal.ok).toBe(true);
    expect(niceAfterCoal.gift_status).toBe("NICE_SEAL");

    // Last-WINS-among-QUALIFIED-blocks: a trailing fenced block without both
    // lane_id and gift_status is not a receipt candidate — it must be ignored,
    // never demote the last qualified block to UNKNOWN, in either order.
    const junkBlock = "```toml\nsome_var = 1\n```";
    const trailingJunk = parseAgentTomlReceipt(`${niceBlock}\n${junkBlock}`);
    expect(trailingJunk.ok).toBe(true);
    expect(trailingJunk.lane_id).toBe("A16");
    expect(trailingJunk.gift_status).toBe("NICE_SEAL");
    const leadingJunk = parseAgentTomlReceipt(`${junkBlock}\n${niceBlock}`);
    expect(leadingJunk.ok).toBe(true);
    expect(leadingJunk.lane_id).toBe("A16");

    // Unfenced TOML tail in raw stdout still parses.
    const unfenced = parseAgentTomlReceipt(`final telemetry:\n${receiptLines()}`);
    expect(unfenced.ok).toBe(true);
    expect(unfenced.lane_id).toBe("A16");

    // Missing individual key fails closed and names the missing key.
    const missingInvariant = parseAgentTomlReceipt(
      "```toml\n" +
        receiptArray((l) => (l.startsWith("homomorphic_invariant") ? "" : l))
          .filter(Boolean)
          .join("\n") +
        "\n```"
    );
    expect(missingInvariant.ok).toBe(false);
    expect(missingInvariant.reason).toBe("missing required TOML receipt key: homomorphic_invariant");
    expect(missingInvariant.lane_id).toBe("A16");

    // Per-key absence battery: EVERY required key, removed exactly one at a
    // time, must fail closed AND the refusal must name the failure. The
    // single-key pin above guards only homomorphic_invariant — a regression
    // that dropped any OTHER key from requiredKeys (e.g. blind_spot_checked)
    // would pass every existing test while admitting receipts that never
    // carried a BELL 6 field. The two-layer grammar is pinned exactly:
    // lane_id and gift_status are BLOCK-QUALIFICATION keys (extractCandidateTomlBlocks
    // refuses to qualify any fenced block missing either), so their absence
    // lands as the missing-BLOCK reason with lane_id demoted to UNKNOWN;
    // the other four ride past qualification and land as the missing-KEY
    // reason naming the exact key. Both reason literals are pinned so the
    // diagnostics stay machine-matchable, not merely truthy.
    const BLOCK_QUALIFICATION_KEYS = ["lane_id", "gift_status"];
    const ADMISSION_KEYS = [
      "leased_paths",
      "homomorphic_invariant",
      "blind_spot_checked",
      "verification_cmd_rc"
    ];
    expect(BLOCK_QUALIFICATION_KEYS).toHaveLength(2);
    expect(ADMISSION_KEYS).toHaveLength(4);
    for (const key of BLOCK_QUALIFICATION_KEYS) {
      const without = parseAgentTomlReceipt(
        "```toml\n" +
          receiptArray((l) => (l.startsWith(`${key} `) ? "" : l))
            .filter(Boolean)
            .join("\n") +
          "\n```"
      );
      expect(without.ok).toBe(false);
      expect(without.gift_status).toBe("COAL_REFUSAL");
      expect(without.reason).toBe("missing TOML receipt block with lane_id and gift_status");
      expect(without.lane_id).toBe("UNKNOWN");
    }
    for (const key of ADMISSION_KEYS) {
      const without = parseAgentTomlReceipt(
        "```toml\n" +
          receiptArray((l) => (l.startsWith(`${key} `) ? "" : l))
            .filter(Boolean)
            .join("\n") +
          "\n```"
      );
      expect(without.ok).toBe(false);
      expect(without.gift_status).toBe("COAL_REFUSAL");
      expect(without.reason).toBe(`missing required TOML receipt key: ${key}`);
      expect(without.lane_id).toBe("A16");
    }

    // agent_type stays OPTIONAL at the parse boundary: a receipt without it
    // is admitted (the field was added to the BELL 6 template after lanes
    // were already emitting) and round-trips as undefined — never fabricated
    // into a placeholder string.
    const noAgentType = parseAgentTomlReceipt(
      "```toml\n" +
        receiptArray((l) => (l.startsWith("agent_type ") ? "" : l))
          .filter(Boolean)
          .join("\n") +
        "\n```"
    );
    expect(noAgentType.ok).toBe(true);
    expect(noAgentType.agent_type).toBeUndefined();
    expect(noAgentType.lane_id).toBe("A16");

    // Malformed values: empty lane_id, bogus gift_status literal, non-numeric rc.
    const emptyLane = parseAgentTomlReceipt(
      "```toml\n" + receiptLines((l) => (l.startsWith("lane_id") ? 'lane_id = ""' : l)) + "\n```"
    );
    expect(emptyLane.ok).toBe(false);
    expect(emptyLane.reason).toBe("malformed TOML receipt field values");

    const bogusGift = parseAgentTomlReceipt(
      "```toml\n" + receiptLines((l) => (l.startsWith("gift_status") ? 'gift_status = "NICE"' : l)) + "\n```"
    );
    expect(bogusGift.ok).toBe(false);
    expect(bogusGift.gift_status).toBe("COAL_REFUSAL");
    expect(bogusGift.reason).toBe("malformed TOML receipt field values");

    const nanRc = parseAgentTomlReceipt(
      "```toml\n" +
        receiptLines((l) => (l.startsWith("verification_cmd_rc") ? 'verification_cmd_rc = "abc"' : l)) +
        "\n```"
    );
    expect(nanRc.ok).toBe(false);
    expect(nanRc.gift_status).toBe("COAL_REFUSAL");
    expect(nanRc.verification_cmd_rc).toBe(1);

    // COAL_REFUSAL with rc=0 stays refused: gift_status alone decides ok.
    const coalZeroRc = parseAgentTomlReceipt(coalBlock);
    expect(coalZeroRc.ok).toBe(false);
    expect(coalZeroRc.verification_cmd_rc).toBe(0);

    // A '#' inside a quoted value is data, not a comment — stripping is quote-aware.
    const hashInValue = parseAgentTomlReceipt(
      "```toml\n" +
        receiptLines((l) =>
          l.startsWith("homomorphic_invariant") ? 'homomorphic_invariant = "digest #1 == digest #2"' : l
        ) +
        "\n```"
    );
    expect(hashInValue.ok).toBe(true);
    expect(hashInValue.homomorphic_invariant).toBe("digest #1 == digest #2");

    // Single-quoted TOML strings parse identically to double-quoted ones.
    const singleQuoted = parseAgentTomlReceipt("```toml\n" + receiptLines().replace(/"/g, "'") + "\n```");
    expect(singleQuoted.ok).toBe(true);
    expect(singleQuoted.lane_id).toBe("A16");
    expect(singleQuoted.gift_status).toBe("NICE_SEAL");
    expect(singleQuoted.leased_paths).toEqual([
      "test/operation-0xdec25-cybernetics.test.ts",
      "test/powl-ocel-orchestrator.test.ts"
    ]);

    // A comma inside a quoted leased path stays one path (array splitter is quote-aware).
    const commaPath = parseAgentTomlReceipt(
      "```toml\n" +
        receiptLines((l) =>
          l.startsWith("leased_paths") ? 'leased_paths = ["src/a,b.test.ts", "src/c.test.ts"]' : l
        ) +
        "\n```"
    );
    expect(commaPath.ok).toBe(true);
    expect(commaPath.leased_paths).toEqual(["src/a,b.test.ts", "src/c.test.ts"]);

    // Escaped double-quotes inside a value are preserved verbatim, not corrupted.
    const escapedQuote = parseAgentTomlReceipt(
      "```toml\n" +
        receiptLines((l) =>
          l.startsWith("homomorphic_invariant")
            ? 'homomorphic_invariant = "agent said \\"refuse\\" firmly"'
            : l
        ) +
        "\n```"
    );
    expect(escapedQuote.ok).toBe(true);
    expect(escapedQuote.homomorphic_invariant).toBe('agent said \\"refuse\\" firmly');
  });

  test("Two-Pass stopping criterion: MAX_WAVES cap, consecutive-clean halt tripwires, reset reachability", () => {
    // Cap law: the wave loop is bounded, never unbounded retry.
    expect(MAX_WAVES).toBe(6);

    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");
    // Halt only after 2 consecutive clean waves — checked twice, not once.
    expect(scriptSource).toMatch(/if \(consecutiveCleanWaves >= 2\) \{\s*\n\s*break;/);
    // A dirty wave resets the streak: confirmation must be consecutive, not cumulative.
    expect(scriptSource).toMatch(
      /if \(silentNightClean\) \{\s*\n\s*consecutiveCleanWaves \+= 1;\s*\n\s*\} else \{\s*\n\s*consecutiveCleanWaves = 0;/
    );
    // Wave 2 of the pair runs as a confirmation wave.
    expect(scriptSource).toMatch(/const isConfirmationWave = consecutiveCleanWaves === 1;/);
    // The wave loop is bounded by MAX_WAVES.
    expect(scriptSource).toMatch(/for \(let wave = 1; wave <= MAX_WAVES; wave \+= 1\)/);
    // The criterion consumes the exported per-wave predicate plus the Phase B conjunction.
    expect(scriptSource).toMatch(/evaluateSilentNightClean\(phaseC, krampusList, phaseC\.newJunkFiles\) && phaseBAllNice/);
    // Two-Pass dispatch suppression: wave 2 of a clean pair is a confirmation
    // pass — Phase B must NOT be re-dispatched on it, or the confirming pass
    // would mutate the very tree whose zero-byte projection diff it is
    // supposed to confirm (the fixed point would be unpinned by its own
    // witness). Missing `!isConfirmationWave` = single-pass criterion.
    expect(scriptSource).toMatch(/if \(!isConfirmationWave && activePhaseBIds\.length > 0\)/);
    // The ledger verdict is bound to the SAME two-consecutive counter the
    // break uses — never a second counter that could disagree: two clean
    // waves is the only path to CONVERGED_TWICE, every other terminal state
    // is the algedonic halt.
    expect(scriptSource).toMatch(/const convergedTwice = consecutiveCleanWaves >= 2;/);
    expect(scriptSource).toMatch(/status: convergedTwice \? "CONVERGED_TWICE" : "ALGEDONIC_HALT"/);

    // Real parse -> real predicate composition: two consecutive waves of template receipts
    // (with BELL 6's trailing comment) must each satisfy the per-wave clean predicate.
    const templateReceipt = [
      "```toml",
      'lane_id = "A18"',
      'agent_type = "skeptic"',
      "leased_paths = []",
      'homomorphic_invariant = "projection hash1 == hash2"',
      'blind_spot_checked = "digest compared byte-for-byte"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL" # or "COAL_REFUSAL"',
      "```"
    ].join("\n");

    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const pass1 = Array.from({ length: 3 }, () => parseAgentTomlReceipt(templateReceipt));
    const pass2 = Array.from({ length: 3 }, () => parseAgentTomlReceipt(templateReceipt));
    expect(evaluateSilentNightClean(cleanPhaseC, pass1, [])).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, pass2, [])).toBe(true);

    // One COAL in the second wave flips the predicate false — the reset branch
    // (consecutiveCleanWaves = 0) is reachable and meaningful, not dead code.
    const dirtyKrampus = parseAgentTomlReceipt(
      templateReceipt.replace('gift_status = "NICE_SEAL" # or "COAL_REFUSAL"', 'gift_status = "COAL_REFUSAL"')
    );
    expect(dirtyKrampus.ok).toBe(false);
    const dirtyWave = [pass2[0]!, dirtyKrampus, pass2[2]!];
    expect(evaluateSilentNightClean(cleanPhaseC, dirtyWave, [])).toBe(false);
  });

  test("A16 crash-sled falsifiers: same-line fence fails closed, unicode rc digits refuse, array duplicates stay truthful, Phase B conjunction behavioral", () => {
    // (1) Receipt content pasted onto the OPENING fence line: the fenced
    // extractor requires `\n` immediately after the decoration, and the
    // unfenced fallback anchors keys at line starts (```, does not match).
    // A rescue that admitted this form would let a mangled fence prefix
    // smuggle a receipt past admission — must land as missing-block COAL.
    const sameLineFence = parseAgentTomlReceipt(
      '```toml lane_id = "A16"\n' +
        'agent_type = "test-author"\n' +
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]\n' +
        'homomorphic_invariant = "fence grammar is line-anchored"\n' +
        'blind_spot_checked = "extractor and fallback both refuse"\n' +
        "verification_cmd_rc = 0\n" +
        'gift_status = "NICE_SEAL"\n' +
        "```"
    );
    expect(sameLineFence.ok).toBe(false);
    expect(sameLineFence.lane_id).toBe("UNKNOWN");
    expect(sameLineFence.gift_status).toBe("COAL_REFUSAL");
    expect(sameLineFence.reason).toBe("missing TOML receipt block with lane_id and gift_status");

    // (2) Non-ASCII digit forms of rc: `\d` is ASCII-only, so full-width zero
    // and Arabic-Indic four must fail closed as malformed values — a parseInt
    // that grew Unicode coercion (or a regex widened to \p{Nd}) would admit a
    // receipt whose exit code was never a lawful ASCII integer.
    const unicodeReceipt = (rcLiteral: string) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          'lane_id = "A16"\n' +
          'agent_type = "test-author"\n' +
          'leased_paths = ["test/powl-ocel-orchestrator.test.ts"]\n' +
          'homomorphic_invariant = "rc admits ASCII integers only"\n' +
          'blind_spot_checked = "unicode digits refused at parse boundary"\n' +
          `verification_cmd_rc = ${rcLiteral}\n` +
          'gift_status = "NICE_SEAL"\n' +
          "```"
      );
    for (const rcLiteral of ["０", "٤", "۱"]) {
      const unicodeRc = unicodeReceipt(rcLiteral);
      expect(unicodeRc.ok).toBe(false);
      expect(unicodeRc.gift_status).toBe("COAL_REFUSAL");
      expect(unicodeRc.reason).toBe("malformed TOML receipt field values");
    }

    // (3) leased_paths duplicate truthfulness: the array-splitter reports
    // exactly what the lane claimed — a checker that counts lease claims must
    // see duplicates, not a silently deduped fantasy. Dedupe (if ever wanted)
    // is a checker-side law, never a parse-side mutation.
    const dupLease = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = "A16"\n' +
        'agent_type = "test-author"\n' +
        'leased_paths = ["test/a.test.ts", "test/a.test.ts", "test/b.test.ts"]\n' +
        'homomorphic_invariant = "parse preserves claims verbatim"\n' +
        'blind_spot_checked = "duplicates survive the splitter"\n' +
        "verification_cmd_rc = 0\n" +
        'gift_status = "NICE_SEAL"\n' +
        "```"
    );
    expect(dupLease.ok).toBe(true);
    expect(dupLease.leased_paths).toEqual([
      "test/a.test.ts",
      "test/a.test.ts",
      "test/b.test.ts"
    ]);

    // (4) Phase B arm of the Two-Pass criterion, behaviorally: the loop's
    // exact conjunction (evaluateSilentNightClean && phaseBAllNice over
    // parsed receipts) must go dirty when ONE Phase B receipt is COAL — even
    // with 3/3 Krampus NICE_SEALs and a clean Phase C. A regression of the
    // `.every` quantifier to `.some` (pinned only as source text above) would
    // let one nice lane carry a dirty fleet past the halt gate.
    const bReceipt = (id: string, seal: boolean) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          `lane_id = "${id}"\n` +
          'agent_type = "test-author"\n' +
          `leased_paths = ["src/lane-${id.toLowerCase()}.ts"]\n` +
          'homomorphic_invariant = "wave conjunction is universal"\n' +
          'blind_spot_checked = "single dirty lane flips the wave"\n' +
          "verification_cmd_rc = 0\n" +
          `gift_status = "${seal ? "NICE_SEAL" : "COAL_REFUSAL"}"\n` +
          "```"
      );
    const krampus3 = [bReceipt("A18", true), bReceipt("A19", true), bReceipt("A20", true)];
    expect(krampus3.every((r) => r.ok && r.gift_status === "NICE_SEAL")).toBe(true);
    const cleanB = { ok: true, projectionZeroByteDiff: true };

    const allNiceB = ["A05", "A06", "A07"].map((id) => bReceipt(id, true));
    const phaseBAllNice_clean = Object.values(allNiceB).every(
      (r) => r.ok && r.gift_status === "NICE_SEAL"
    );
    expect(evaluateSilentNightClean(cleanB, krampus3, []) && phaseBAllNice_clean).toBe(true);

    const dirtyB = ["A05", "A06", "A07"].map((id) => bReceipt(id, id !== "A06"));
    expect(dirtyB[1]!.ok).toBe(false);
    const phaseBAllNice_dirty = Object.values(dirtyB).every(
      (r) => r.ok && r.gift_status === "NICE_SEAL"
    );
    expect(evaluateSilentNightClean(cleanB, krampus3, []) && phaseBAllNice_dirty).toBe(false);
  });

  test("Silent Night requires exactly 3 Krampus NICE_SEALs — 2 or 4 receipts refuse; junk files veto", () => {
    const receipt = (id: string, ok = true, status: "NICE_SEAL" | "COAL_REFUSAL" = "NICE_SEAL"): AgentTomlReceipt => ({
      ok,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "audited",
      blind_spot_checked: "falsified",
      verification_cmd_rc: 0,
      gift_status: status
    });
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const two = [receipt("A18"), receipt("A19")];
    const three = [receipt("A18"), receipt("A19"), receipt("A20")];
    const four = [...three, receipt("A18b")];

    expect(evaluateSilentNightClean(cleanPhaseC, two, [])).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, four, [])).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, [], [])).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, three, [])).toBe(true);

    // Conjunction guard: ok=true paired with a COAL gift_status is still refused.
    const lyingReceipt = three.map((r, i) => (i === 1 ? receipt("A19", true, "COAL_REFUSAL") : r));
    expect(evaluateSilentNightClean(cleanPhaseC, lyingReceipt, [])).toBe(false);

    // Zero-junk law vetoes an otherwise clean wave.
    expect(evaluateSilentNightClean(cleanPhaseC, three, ["?? out/stray.tmp"])).toBe(false);
  });

  test("emitted workflow executors are a bijective image of the roster with lease-faithful scopes and Bells", () => {
    const parsed = JSON.parse(readFileSync(WORKFLOW_PATH, "utf8")) as ReturnType<
      typeof buildWavePowlDocument
    >;
    const rosterIds = AGENT_ROSTER.map((a) => a.id).sort();
    const executorIds = Object.keys(parsed.executors).sort();
    expect(executorIds).toEqual(rosterIds);

    for (const a of AGENT_ROSTER) {
      const ex = parsed.executors[a.id]!;
      if (ex.kind !== "zcode") {
        throw new Error(`workflow executor for ${a.id} must be kind=zcode, got ${ex.kind}`);
      }
      expect(ex.minimalFlags).toBe(true);
      expect(ex.timeoutMs).toBe(300_000);
      expect(ex.readOnly).toBe(a.readOnly);
      if (a.phase === "B") {
        expect(ex.writeScope).toEqual(a.writeScope);
      } else {
        expect(ex.writeScope).toBeUndefined();
      }
      for (let bell = 1; bell <= 6; bell += 1) {
        expect(ex.repoInstructions).toContain(`[BELL ${bell}`);
      }
      expect(ex.repoInstructions).toContain("HEARTH SAFETY LAWS");
      expect(ex.repoInstructions).toContain(`AGENT ${a.id}`);
      expect(ex.repoInstructions).toContain(a.roleName);
    }

    // Top-level phase sequencing: A -> B -> D. The root must be the phase
    // partial_order; narrowing by kind keeps the union honest and refuses any
    // emitted workflow whose root is not a strict partial order.
    const root = parsed.powl;
    if (root.kind !== "partial_order") {
      throw new Error(`workflow root must be kind=partial_order, got ${root.kind}`);
    }
    expect(root.children.map((c) => c.id)).toEqual([
      "phase-a-dusk-recon",
      "phase-b-midnight-workshop",
      "phase-d-krampus-audit"
    ]);
    expect(root.order).toEqual([
      ["phase-a-dusk-recon", "phase-b-midnight-workshop"],
      ["phase-b-midnight-workshop", "phase-d-krampus-audit"]
    ]);

    // The emitted file carries the same Silent Night damping bounds as a
    // fresh buildWavePowlDocument({ wave: 1 }) — the canonical artifact on
    // disk cannot drift from its builder.
    expect(parsed.orchestrator).toEqual({
      initialWip: 4,
      maxWip: 6,
      maxRetriesPerSignature: 6,
      backpressureCooldownMs: 5000
    });
  });

  test("emitted workflow dispatch surface is roster-faithful: canonical workspaceDir, POWL inner children mirror the roster", () => {
    // The shipped artifact is the exact subject the coordinator dispatches.
    // The executor FIELD pins live in the test above; this pins the two
    // surfaces those do not cover: (1) every executor's workspaceDir — a
    // drifted default would point all 20 dispatches at a sibling tree while
    // every field pin still passes; (2) the POWL phase inner children — the
    // activity graph's ids, labels, fileScopes, and activityKinds must be a
    // bijective image of the roster in roster order, so the dispatch topology
    // cannot diverge from the lease map it was built from.
    const parsed = JSON.parse(readFileSync(WORKFLOW_PATH, "utf8")) as ReturnType<
      typeof buildWavePowlDocument
    >;
    if (parsed.powl.kind !== "partial_order") {
      throw new Error(`workflow root must be kind=partial_order, got ${parsed.powl.kind}`);
    }

    for (const a of AGENT_ROSTER) {
      const ex = parsed.executors[a.id]!;
      if (ex.kind !== "zcode") {
        throw new Error(`workflow executor for ${a.id} must be kind=zcode, got ${ex.kind}`);
      }
      expect(ex.workspaceDir).toBe(REPO_ROOT);
    }

    const expectedChildren: Record<string, string[]> = {
      "phase-a-dusk-recon": AGENT_ROSTER.filter((a) => a.phase === "A").map((a) => a.id),
      "phase-b-midnight-workshop": AGENT_ROSTER.filter((a) => a.phase === "B").map((a) => a.id),
      "phase-d-krampus-audit": AGENT_ROSTER.filter((a) => a.phase === "D").map((a) => a.id)
    };
    for (const group of parsed.powl.children) {
      if (group.kind !== "partial_order") {
        throw new Error(`phase group ${group.id} must be kind=partial_order, got ${group.kind}`);
      }
      // A novel phase group id yields [] here and refuses against any real child.
      expect(group.children.map((c) => (c.kind === "activity" ? c.id : ""))).toEqual(
        expectedChildren[group.id] ?? []
      );

      for (const c of group.children) {
        if (c.kind !== "activity") throw new Error(`phase ${group.id} child must be an activity`);
        const spec = AGENT_ROSTER.find((a) => a.id === c.id);
        expect(spec).toBeTruthy();
        if (!spec) throw new Error(`activity ${c.id} has no roster entry`);
        expect(c.label).toBe(`[${spec.agentType}] ${spec.roleName}`);
        expect(c.activityKind).toBe(spec.readOnly ? "readonly" : "mutating");
        if (spec.writeScope.length > 0) {
          // Artifact-level lease fidelity: the dispatched activity's fileScope
          // must be exactly the roster lease, so the pairwise disjointness
          // pinned on the roster transfers to the dispatch surface verbatim.
          expect(c.fileScope).toEqual(spec.writeScope);
        } else {
          expect(c.fileScope).toBeUndefined();
        }
      }
    }
  });

  test("emitted workflow repoInstructions are byte-identical to a fresh formatAgentPrompt (artifact freshness)", () => {
    // Field pins above check substrings (Bells, HEARTH, AGENT id); this law is
    // the exact form: the shipped artifact's instructions must be exactly
    // μ(a, wave 1). Any drift in the Bell template, safety laws, lease listing,
    // or verify line otherwise ships a stale projection while the substring
    // field-tests keep passing. The builder is deterministic (no clock/random
    // in scripts/run-operation-0xdec25.ts), so byte identity is decidable.
    const parsed = JSON.parse(readFileSync(WORKFLOW_PATH, "utf8")) as ReturnType<
      typeof buildWavePowlDocument
    >;
    expect(Object.keys(parsed.executors).sort()).toEqual(AGENT_ROSTER.map((a) => a.id).sort());

    for (const a of AGENT_ROSTER) {
      const ex = parsed.executors[a.id]!;
      if (ex.kind !== "zcode") {
        throw new Error(`workflow executor for ${a.id} must be kind=zcode, got ${ex.kind}`);
      }
      expect(ex.repoInstructions).toBe(formatAgentPrompt(a, 1));
    }

    // Wave-1 emission uses includePhaseA/D true with no diagnostics — mirror
    // the exact builder invocation the coordinator runs (script lines 938/955)
    // and require the whole executor map to agree, not only instructions.
    const fresh = buildWavePowlDocument({ wave: 1, includePhaseA: true, includePhaseD: true });
    expect(Object.keys(parsed.executors)).toEqual(Object.keys(fresh.executors));
    for (const id of Object.keys(fresh.executors)) {
      const fEx = fresh.executors[id]!;
      const pEx = parsed.executors[id]!;
      expect(pEx.kind).toBe(fEx.kind);
      // zcode kind-guard: readOnly/writeScope live only on ZcodeTransitionSpec —
      // the union members do not carry them, so access must sit behind narrowing
      // (a non-zcode executor on either side refuses here instead of reading a
      // property the union never declared).
      if (pEx.kind !== "zcode" || fEx.kind !== "zcode") {
        throw new Error(`executor ${id} must be kind=zcode, got parsed=${pEx.kind} fresh=${fEx.kind}`);
      }
      expect(pEx.readOnly).toBe(fEx.readOnly);
      expect(pEx.writeScope).toEqual(fEx.writeScope);
    }
  });

  test("Bell-6 receipt template and admission parser are homomorphic (round-trip over the emitted instruction)", () => {
    // The instruction every agent obeys and the parser every Krampus runs must
    // agree on the key set: template drift otherwise mass-produces honest COALs.
    const tplLineRe =
      /^\s*(lane_id|agent_type|leased_paths|homomorphic_invariant|blind_spot_checked|verification_cmd_rc|gift_status) = /;
    const tplLines = SIX_BELL_INTRA_AGENT_PROMPT.split("\n").filter((l) => tplLineRe.test(l));
    const tplKeys = tplLines.map((l) => l.trim().split(" = ")[0]!);
    expect(tplKeys).toEqual([
      "lane_id",
      "agent_type",
      "leased_paths",
      "homomorphic_invariant",
      "blind_spot_checked",
      "verification_cmd_rc",
      "gift_status"
    ]);

    // Round-trip: fill the template's own keys with sample values, keep BELL 6's
    // trailing comment, and the parser must admit exactly what was instructed.
    const samples: Record<string, string> = {
      lane_id: 'lane_id = "A16"',
      agent_type: 'agent_type = "test-author"',
      leased_paths: 'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
      homomorphic_invariant: 'homomorphic_invariant = "template keys == parser required keys"',
      blind_spot_checked: 'blind_spot_checked = "round-trip over the emitted instruction"',
      verification_cmd_rc: "verification_cmd_rc = 0",
      gift_status: 'gift_status = "NICE_SEAL" # or "COAL_REFUSAL"'
    };
    const receipt = "```toml\n" + tplKeys.map((k) => samples[k]!).join("\n") + "\n```";
    const parsed = parseAgentTomlReceipt(receipt);
    expect(parsed.ok).toBe(true);
    expect(parsed.lane_id).toBe("A16");
    expect(parsed.agent_type).toBe("test-author");
    expect(parsed.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
    expect(parsed.gift_status).toBe("NICE_SEAL");

    // Every agent prompt embeds the exact parseable gift_status literal.
    for (const a of AGENT_ROSTER) {
      expect(formatAgentPrompt(a, 1)).toContain('gift_status = "NICE_SEAL" # or "COAL_REFUSAL"');
    }

    // The generalist veto stays in the allowed-types law: adding "generalist"
    // there would silently disarm REFUSED[GENERALIST_AGENT].
    expect(ALLOWED_AGENT_TYPES.includes("generalist" as never)).toBe(false);
  });

  test("roster-wide receipt round-trip: every Phase B lease survives parseAgentTomlReceipt verbatim", () => {
    // The parser was previously exercised only with hand-built samples; this
    // drives it over every REAL roster lease. Corruption in the array splitter
    // (comma handling, quote kinds, path spellings) would surface as a mutated
    // leased_paths for exactly the lane whose lease trips it.
    const phaseB = AGENT_ROSTER.filter((a) => a.phase === "B");
    expect(phaseB.length).toBe(13);
    for (const a of phaseB) {
      const lines = [
        `lane_id = "${a.id}"`,
        `agent_type = "${a.agentType}"`,
        `leased_paths = [${a.writeScope.map((p) => `"${p}"`).join(", ")}]`,
        'homomorphic_invariant = "roster lease round-trips verbatim"',
        'blind_spot_checked = "array splitter over real lease spellings"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ];
      const parsed = parseAgentTomlReceipt("```toml\n" + lines.join("\n") + "\n```");
      expect(parsed.ok).toBe(true);
      expect(parsed.lane_id).toBe(a.id);
      expect(parsed.agent_type).toBe(a.agentType);
      expect(parsed.leased_paths).toEqual(a.writeScope);
    }
  });

  test("leased_paths array-splitter tolerances: bare string, sparse commas, bare tokens stay truthful", () => {
    // Tolerance pins over parseTomlStringArray (documenting what Krampus
    // admission actually accepts — NOT fail-closed channels; refusals for
    // these live in source outside this lane's lease).
    const receiptWithLease = (leaseLine: string): string =>
      "```toml\n" +
      [
        'lane_id = "A16"',
        leaseLine,
        'homomorphic_invariant = "splitter tolerance documented"',
        'blind_spot_checked = "non-array and sparse forms stay truthful"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].join("\n") +
      "\n```";

    // Bare double-quoted string (not a TOML array) still yields its one path.
    const bareString = parseAgentTomlReceipt(receiptWithLease('leased_paths = "src/one.ts"'));
    expect(bareString.ok).toBe(true);
    expect(bareString.leased_paths).toEqual(["src/one.ts"]);

    // Sparse commas / stray whitespace: empty slots collapse, real paths kept in order.
    const sparse = parseAgentTomlReceipt(receiptWithLease('leased_paths = ["src/a.ts", , "src/b.ts"]'));
    expect(sparse.ok).toBe(true);
    expect(sparse.leased_paths).toEqual(["src/a.ts", "src/b.ts"]);

    // Unquoted bare tokens parse as paths (the token alternative of the splitter).
    const bareTokens = parseAgentTomlReceipt(receiptWithLease("leased_paths = [src/a.ts, src/b.ts]"));
    expect(bareTokens.ok).toBe(true);
    expect(bareTokens.leased_paths).toEqual(["src/a.ts", "src/b.ts"]);
  });

  test("parseAgentTomlReceipt boundary battery: truncated blocks, case games, signed and zero-padded rc, duplicate keys", () => {
    const receiptArray = (mutate: (line: string) => string = (l) => l): string[] =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "boundary falsification"',
        'blind_spot_checked = "adversarial encodings refused"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].map(mutate);
    const linesOf = (mutate: (line: string) => string = (l) => l): string =>
      receiptArray(mutate).join("\n");

    // Truncated honest receipt (agent crashed mid-emit): fenced, lane_id present,
    // gift_status missing -> no candidate block -> fail closed, lane UNKNOWN.
    const truncated = parseAgentTomlReceipt('```toml\nlane_id = "A16"\n```');
    expect(truncated.ok).toBe(false);
    expect(truncated.lane_id).toBe("UNKNOWN");
    expect(truncated.reason).toBe("missing TOML receipt block with lane_id and gift_status");

    // Mirror omission (gift_status present, lane_id absent): candidate
    // qualification is an AND over both key regexes, so this block is not a
    // candidate at all — it must fail as a missing block (lane UNKNOWN), never
    // surface as a partial parse of the surviving keys.
    const noLane = parseAgentTomlReceipt(
      "```toml\n" +
        receiptArray()
          .filter((l) => !l.startsWith("lane_id"))
          .join("\n") +
        "\n```"
    );
    expect(noLane.ok).toBe(false);
    expect(noLane.lane_id).toBe("UNKNOWN");
    expect(noLane.reason).toBe("missing TOML receipt block with lane_id and gift_status");

    // Casing games must not smuggle an admit past the literal comparison.
    const lowerGift = parseAgentTomlReceipt(
      "```toml\n" +
        linesOf((l) => (l.startsWith("gift_status") ? 'gift_status = "nice_seal"' : l)) +
        "\n```"
    );
    expect(lowerGift.ok).toBe(false);
    expect(lowerGift.gift_status).toBe("COAL_REFUSAL");
    expect(lowerGift.reason).toBe("malformed TOML receipt field values");

    // Boundary rc values: negative rc is finite but nonzero; zero-padded 007
    // parses to 7; both refuse despite a NICE_SEAL literal.
    const negRc = parseAgentTomlReceipt(
      "```toml\n" +
        linesOf((l) => (l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = -1" : l)) +
        "\n```"
    );
    expect(negRc.ok).toBe(false);
    expect(negRc.gift_status).toBe("COAL_REFUSAL");
    expect(negRc.verification_cmd_rc).toBe(-1);
    // The refusal must carry its honest cause (NICE literal + nonzero rc), not
    // a generic malformed verdict — the reason channel is the receipt's
    // consequence field for the Krampus audit.
    expect(negRc.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=-1");

    const paddedRc = parseAgentTomlReceipt(
      "```toml\n" +
        linesOf((l) => (l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = 007" : l)) +
        "\n```"
    );
    expect(paddedRc.ok).toBe(false);
    expect(paddedRc.verification_cmd_rc).toBe(7);

    // Duplicate keys: the parser is last-wins, in BOTH directions.
    const niceAfterCoalDup = parseAgentTomlReceipt(
      "```toml\n" +
        receiptArray((l) => (l.startsWith("gift_status") ? 'gift_status = "COAL_REFUSAL"' : l))
          .concat(['gift_status = "NICE_SEAL"'])
          .join("\n") +
        "\n```"
    );
    expect(niceAfterCoalDup.ok).toBe(true);
    expect(niceAfterCoalDup.gift_status).toBe("NICE_SEAL");

    const coalAfterNiceDup = parseAgentTomlReceipt(
      "```toml\n" +
        receiptArray().concat(['gift_status = "COAL_REFUSAL"']).join("\n") +
        "\n```"
    );
    expect(coalAfterNiceDup.ok).toBe(false);
    expect(coalAfterNiceDup.gift_status).toBe("COAL_REFUSAL");

    // A plain ``` fence (no language tag) is still a candidate block: the
    // extractor must not depend on the fence decoration.
    const plainFence = parseAgentTomlReceipt("```\n" + linesOf() + "\n```");
    expect(plainFence.ok).toBe(true);
    expect(plainFence.lane_id).toBe("A16");
    expect(plainFence.gift_status).toBe("NICE_SEAL");

    // Duplicate rc keys are last-wins in BOTH directions: a clean trailing rc
    // repairs an earlier garbage one, and a garbage trailing rc after a clean
    // one must not ride in on the earlier zero.
    const rcBadThenGood = parseAgentTomlReceipt(
      "```toml\n" +
        receiptArray((l) => (l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = 3" : l))
          .concat(["verification_cmd_rc = 0"])
          .join("\n") +
        "\n```"
    );
    expect(rcBadThenGood.ok).toBe(true);
    expect(rcBadThenGood.verification_cmd_rc).toBe(0);

    const rcGoodThenBad = parseAgentTomlReceipt(
      "```toml\n" + receiptArray().concat(["verification_cmd_rc = 3"]).join("\n") + "\n```"
    );
    expect(rcGoodThenBad.ok).toBe(false);
    expect(rcGoodThenBad.gift_status).toBe("COAL_REFUSAL");
    expect(rcGoodThenBad.verification_cmd_rc).toBe(3);

    // Quoted "0" is a TOML string, not a dec_int: the strict integer gate
    // refuses the type violation and reports the unparseable fallback (1) —
    // never a fabricated zero (same NaN-fallback law as the "abc" case).
    const quotedZero = parseAgentTomlReceipt(
      "```toml\n" +
        linesOf((l) => (l.startsWith("verification_cmd_rc") ? 'verification_cmd_rc = "0"' : l)) +
        "\n```"
    );
    expect(quotedZero.ok).toBe(false);
    expect(quotedZero.gift_status).toBe("COAL_REFUSAL");
    expect(quotedZero.verification_cmd_rc).toBe(1);

    // A trailing inline comment on the rc line is comment, not value.
    const rcWithComment = parseAgentTomlReceipt(
      "```toml\n" +
        linesOf((l) => (l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = 0 # green" : l)) +
        "\n```"
    );
    expect(rcWithComment.ok).toBe(true);
    expect(rcWithComment.verification_cmd_rc).toBe(0);

    // Duplicate identity where the LAST lane_id is empty: last-wins cannot let
    // an earlier honest identity rescue a later corrupting duplicate — the
    // refusal-direction mirror of the HOLE 8 witness below. The emptied value
    // fails the emptiness gate and the receipt reports UNKNOWN, never A16
    // (probed live before pinning).
    const corruptingDup = parseAgentTomlReceipt(
      "```toml\n" + receiptArray().concat(['lane_id = ""']).join("\n") + "\n```"
    );
    expect(corruptingDup.ok).toBe(false);
    expect(corruptingDup.lane_id).toBe("UNKNOWN");
    expect(corruptingDup.gift_status).toBe("COAL_REFUSAL");
    expect(corruptingDup.reason).toBe("malformed TOML receipt field values");

    // Uppercase ```TOML fence: the extractor's case-insensitive candidate scan
    // accepts the decorated spelling — a template-faithful log must not die on
    // fence case. Pinned as a documented tolerance (values identical to the
    // lowercase form; probed live before pinning).
    const upperFence = parseAgentTomlReceipt("```TOML\n" + linesOf() + "\n```");
    expect(upperFence.ok).toBe(true);
    expect(upperFence.lane_id).toBe("A16");
    expect(upperFence.gift_status).toBe("NICE_SEAL");
  });

  test("parseAgentTomlReceipt rc strictness: parseInt-coercible garbage must fail closed, not admit as rc=0", () => {
    // Number.parseInt coerces leading-digit garbage to an integer: "0.5" -> 0,
    // "0abc" -> 0, "0e0" -> 0, "+0.9" -> 0, "0x00" -> 0 (radix 10). A receipt whose
    // verification_cmd_rc was never a lawful integer exit code must be refused at
    // the admission gate — admitting it as rc=0 fabricates the exit-code evidence.
    const linesWithRc = (raw: string): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "verification_cmd_rc must parse as a whole integer literal"',
        'blind_spot_checked = "parseInt coercion family refused at the admission gate"',
        `verification_cmd_rc = ${raw}`,
        'gift_status = "NICE_SEAL"'
      ].join("\n");

    for (const adversarialRc of ["0.5", "0abc", "0e0", "+0.9", "0x00"]) {
      const coerced = parseAgentTomlReceipt("```toml\n" + linesWithRc(adversarialRc) + "\n```");
      expect(coerced.ok).toBe(false);
      expect(coerced.gift_status).toBe("COAL_REFUSAL");
    }

    // Lawful signed nonzero integers refuse (rc != 0) but keep honest numeric
    // reporting — strictness must never fabricate or zero-out the parsed value.
    const signedRc = parseAgentTomlReceipt("```toml\n" + linesWithRc("+9") + "\n```");
    expect(signedRc.ok).toBe(false);
    expect(signedRc.gift_status).toBe("COAL_REFUSAL");
    expect(signedRc.verification_cmd_rc).toBe(9);

    // Canonical zero still admits: the strict gate refuses encodings, never the
    // truthful literal the Bell-6 template instructs every agent to emit.
    const canonicalZero = parseAgentTomlReceipt("```toml\n" + linesWithRc("0") + "\n```");
    expect(canonicalZero.ok).toBe(true);
    expect(canonicalZero.gift_status).toBe("NICE_SEAL");
    expect(canonicalZero.verification_cmd_rc).toBe(0);

    // Admit-side edge of the strict gate, pinned: a SIGNED zero literal "+0"
    // is a lawful canonical integer under the admission regex
    // (^[+-]?(0|[1-9]\d*)$) and admits with rc reported as 0 — the exact
    // boundary between the refused coercion family above ("+0.9") and the
    // canonical form. Pinning the admit side keeps both tightenings and
    // loosenings of this edge conscious, never silent drift.
    const signedZero = parseAgentTomlReceipt("```toml\n" + linesWithRc("+0") + "\n```");
    expect(signedZero.ok).toBe(true);
    expect(signedZero.gift_status).toBe("NICE_SEAL");
    expect(signedZero.verification_cmd_rc).toBe(0);

    // TOML's lawful underscore integer encoding ("1_000") is NOT a canonical
    // decimal literal: the strict gate refuses the encoding, and the numeric
    // report keeps parseInt's truncation at the underscore (1) — never a
    // fabricated 1000 (probed live before pinning).
    const underscoreRc = parseAgentTomlReceipt("```toml\n" + linesWithRc("1_000") + "\n```");
    expect(underscoreRc.ok).toBe(false);
    expect(underscoreRc.gift_status).toBe("COAL_REFUSAL");
    expect(underscoreRc.verification_cmd_rc).toBe(1);
    expect(underscoreRc.reason).toBe("malformed TOML receipt field values");
  });

  test("parseAgentTomlReceipt adversarial forms: near-miss keys, comment-only fabrication, compact spacing, padded literals, mixed quote kinds", () => {
    const wrap = (body: string): string => "```toml\n" + body + "\n```";

    // Near-miss key names: the block-qualification scan matches substrings
    // (my_lane_id contains lane_id), so the block becomes a candidate — but the
    // exact-key kv gate must still refuse it; a suffix can never launder a key.
    const nearMiss = parseAgentTomlReceipt(
      wrap(
        [
          'my_lane_id = "A16"',
          'fake_gift_status = "NICE_SEAL"',
          'homomorphic_invariant = "suffix keys are not keys"',
          'blind_spot_checked = "qualification is substring, admission is exact"',
          "verification_cmd_rc = 0"
        ].join("\n")
      )
    );
    expect(nearMiss.ok).toBe(false);
    expect(nearMiss.lane_id).toBe("UNKNOWN");
    expect(nearMiss.reason).toBe("missing required TOML receipt key: lane_id");

    // Comment-only receipt lines: both candidate-qualification lines are TOML
    // comments, so the kv map stays empty — a receipt manufactured purely from
    // comments must fail closed exactly like a missing block.
    const commentOnly = parseAgentTomlReceipt(
      wrap(['# lane_id = "A16"', '# gift_status = "NICE_SEAL"'].join("\n"))
    );
    expect(commentOnly.ok).toBe(false);
    expect(commentOnly.lane_id).toBe("UNKNOWN");
    expect(commentOnly.reason).toBe("missing required TOML receipt key: lane_id");

    // Compact no-space key=value form: whitespace around '=' is decoration;
    // the kv splitter must not depend on it in either direction.
    const compact = parseAgentTomlReceipt(
      wrap(
        [
          'lane_id="A16"',
          'leased_paths=["test/operation-0xdec25-cybernetics.test.ts"]',
          'homomorphic_invariant="compact spacing is lawful TOML"',
          'blind_spot_checked="kv splitter is separator-agnostic"',
          "verification_cmd_rc=0",
          'gift_status="NICE_SEAL"'
        ].join("\n")
      )
    );
    expect(compact.ok).toBe(true);
    expect(compact.lane_id).toBe("A16");
    expect(compact.gift_status).toBe("NICE_SEAL");
    expect(compact.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // Padding inside the quoted literal ("NICE_SEAL ") is a different string:
    // exact-literal law refuses it, the value is never trimmed into an admit.
    const padded = parseAgentTomlReceipt(
      wrap(
        [
          'lane_id = "A16"',
          "leased_paths = []",
          'homomorphic_invariant = "exact literal law"',
          'blind_spot_checked = "quoted padding is data, not noise"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL "'
        ].join("\n")
      )
    );
    expect(padded.ok).toBe(false);
    expect(padded.gift_status).toBe("COAL_REFUSAL");
    expect(padded.reason).toBe("malformed TOML receipt field values");

    // Mixed quote kinds per key (double for some, single for others) parse
    // identically: quote-kind independence is per-key, not per-receipt.
    const mixedQuotes = parseAgentTomlReceipt(
      wrap(
        [
          'lane_id = "A16"',
          "leased_paths = ['test/operation-0xdec25-cybernetics.test.ts']",
          "homomorphic_invariant = 'quote-kind independence'",
          "blind_spot_checked = 'mixed quoting parses identically'",
          "verification_cmd_rc = 0",
          "gift_status = 'NICE_SEAL'"
        ].join("\n")
      )
    );
    expect(mixedQuotes.ok).toBe(true);
    expect(mixedQuotes.lane_id).toBe("A16");
    expect(mixedQuotes.gift_status).toBe("NICE_SEAL");
    expect(mixedQuotes.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
  });

  test("parseAgentTomlReceipt transport battery: BOM tolerance, unterminated-fence rescue, unfenced last-wins, bare-token values, missing-rc reason", () => {
    // Ground truth probed against the real parser before pinning: every
    // expectation below was executed against scripts/run-operation-0xdec25.ts
    // in this session — no behavior here is asserted from reading alone.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "transport-layer truthfulness"',
        'blind_spot_checked = "BOM, truncation, and unfenced tails probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // U+FEFF BOM prefix on the first key line is a real transport artifact
    // (Windows-flavored agent logs). String.prototype.trim's whitespace set
    // includes U+FEFF, so the key survives normalization: this is a documented
    // TOLERANCE, not a fail-closed channel — the receipt still identifies its
    // lane and admits on its own merits.
    const bom = parseAgentTomlReceipt("```toml\n\uFEFF" + lines() + "\n```");
    expect(bom.ok).toBe(true);
    expect(bom.lane_id).toBe("A16");
    expect(bom.gift_status).toBe("NICE_SEAL");
    expect(bom.verification_cmd_rc).toBe(0);
    expect(bom.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // Crash mid-emit: opening fence present, closing fence lost. The fenced
    // extractor cannot match, but the unfenced-tail fallback rescues the full
    // key set — an honest receipt must not die with its agent's final newline.
    // Again a tolerance; the parsed values are identical to the fenced form.
    const unterminated = parseAgentTomlReceipt("```toml\n" + lines());
    expect(unterminated.ok).toBe(true);
    expect(unterminated.lane_id).toBe("A16");
    expect(unterminated.gift_status).toBe("NICE_SEAL");

    // Two unfenced receipts in one log (retry emitted twice, prose between):
    // the fallback splits on blank lines and the LAST qualified block wins —
    // the same last-wins law as fenced blocks, pinned in both directions.
    const niceU = lines();
    const coalU = lines((l) => (l.startsWith("gift_status") ? 'gift_status = "COAL_REFUSAL"' : l));
    const coalAfterNiceU = parseAgentTomlReceipt(`telemetry 1:\n${niceU}\n\ntelemetry 2:\n${coalU}`);
    expect(coalAfterNiceU.ok).toBe(false);
    expect(coalAfterNiceU.gift_status).toBe("COAL_REFUSAL");
    const niceAfterCoalU = parseAgentTomlReceipt(`telemetry 1:\n${coalU}\n\ntelemetry 2:\n${niceU}`);
    expect(niceAfterCoalU.ok).toBe(true);
    expect(niceAfterCoalU.gift_status).toBe("NICE_SEAL");

    // Bare-token (unquoted) values: agents occasionally drop quotes. The
    // unquote layer treats the trimmed raw token as the value, so a quote-less
    // receipt parses identically — documented tolerance, values stay truthful
    // (rc is still gated to the canonical integer form, gift to the exact
    // literal).
    const bare = parseAgentTomlReceipt("```toml\n" + lines((l) => l.replace(/"/g, "")) + "\n```");
    expect(bare.ok).toBe(true);
    expect(bare.lane_id).toBe("A16");
    expect(bare.gift_status).toBe("NICE_SEAL");
    expect(bare.verification_cmd_rc).toBe(0);
    expect(bare.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // Missing verification_cmd_rc key (block still qualifies: lane_id +
    // gift_status present) refuses with the key named — the Krampus audit
    // reads the reason channel, so the missing key must be identified, not
    // folded into a generic malformed verdict.
    const noRc = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("verification_cmd_rc") ? "" : l)).split("\n").filter(Boolean).join("\n") + "\n```"
    );
    expect(noRc.ok).toBe(false);
    expect(noRc.lane_id).toBe("A16");
    expect(noRc.gift_status).toBe("COAL_REFUSAL");
    expect(noRc.reason).toBe("missing required TOML receipt key: verification_cmd_rc");
  });

  test("parseAgentTomlReceipt template-echo and value-integrity battery: indented keys, optional agent_type, '=' in value, rc=256 boundary", () => {
    // Ground truth probed against the real parser in this session (direct bun -e
    // execution over scripts/run-operation-0xdec25.ts) — no behavior below is
    // asserted from reading alone.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "template echo fidelity"',
        'blind_spot_checked = "probed live before pinning"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // An agent echoing the BELL-6 template block verbatim emits every key
    // two-space indented (the template's own body indentation). The kv layer
    // must trim that leading whitespace — refusal here would mass-produce
    // honest COALs for template-faithful agents. Deeper tab indentation is
    // the same transport tolerance.
    const indented = parseAgentTomlReceipt(
      "```toml\n" +
        lines()
          .split("\n")
          .map((l) => `  ${l}`)
          .join("\n") +
        "\n```"
    );
    expect(indented.ok).toBe(true);
    expect(indented.lane_id).toBe("A16");
    expect(indented.gift_status).toBe("NICE_SEAL");
    expect(indented.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    const tabbed = parseAgentTomlReceipt(
      "```toml\n" +
        lines()
          .split("\n")
          .map((l) => `\t${l}`)
          .join("\n") +
        "\n```"
    );
    expect(tabbed.ok).toBe(true);
    expect(tabbed.lane_id).toBe("A16");
    expect(tabbed.gift_status).toBe("NICE_SEAL");

    // agent_type is instructed by the template but is NOT in the parser's
    // requiredKeys: an otherwise-complete receipt without it admits with the
    // field absent (never fabricated as an empty string). Pinning keeps that
    // looseness a documented tolerance instead of an accident.
    const noAgentType = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("agent_type") ? "" : l))
          .split("\n")
          .filter(Boolean)
          .join("\n") +
        "\n```"
    );
    expect(noAgentType.ok).toBe(true);
    expect(noAgentType.lane_id).toBe("A16");
    expect(noAgentType.agent_type).toBeUndefined();

    // A '=' inside a quoted value is data: the kv splitter cuts at the FIRST
    // equals sign, so the value keeps everything after it verbatim — the
    // invariant text survives and is not truncated at the embedded equals.
    const eqInValue = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) =>
          l.startsWith("homomorphic_invariant")
            ? 'homomorphic_invariant = "digest a=b == digest a=b"'
            : l
        ) +
        "\n```"
    );
    expect(eqInValue.ok).toBe(true);
    expect(eqInValue.homomorphic_invariant).toBe("digest a=b == digest a=b");

    // rc=256 (lawful nonzero integer, e.g. a CLI exiting above the 8-bit gate)
    // refuses with the honest numeric report — strictness refuses the admit,
    // never the value itself.
    const rc256 = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = 256" : l)) +
        "\n```"
    );
    expect(rc256.ok).toBe(false);
    expect(rc256.gift_status).toBe("COAL_REFUSAL");
    expect(rc256.verification_cmd_rc).toBe(256);
    expect(rc256.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=256");
  });

  test("parseAgentTomlReceipt repair-loop battery: fenced two-block last-wins, commented rc tolerance, quoted-comma lease truthfulness", () => {
    // Ground truth probed against the real parser in this session before
    // pinning (direct bun -e execution over scripts/run-operation-0xdec25.ts)
    // — same discipline as the transport battery above. Three unpinned
    // surfaces, one battery: the fenced extractor's block selection, the
    // comment stripper's reach onto the numeric line, and the array
    // splitter's quoted-alternation order.
    const receiptLines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "repair-loop last-wins law"',
        'blind_spot_checked = "fenced retry, annotated rc, comma paths probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");
    const fenced = (body: string): string => "```toml\n" + body + "\n```";
    const coal = receiptLines((l) =>
      l.startsWith("verification_cmd_rc")
        ? "verification_cmd_rc = 1"
        : l.startsWith("gift_status")
          ? 'gift_status = "COAL_REFUSAL"'
          : l
    );

    // FENCED last-wins, repair direction: a lane that emits a dirty draft
    // receipt, repairs the defect, and re-emits a clean final block must be
    // admitted on the FINAL block. A regression to first-wins would pin the
    // lane's algedonic coal verdict forever — the repair loop could never
    // clear a lane it once failed. (The unfenced fallback's last-wins is
    // pinned in the transport battery; this pins the same selection law on
    // the PRIMARY fenced path the Bell-6 template instructs agents to emit.)
    const coalThenNice = parseAgentTomlReceipt(`draft:\n${fenced(coal)}\n\nfinal:\n${fenced(receiptLines())}`);
    expect(coalThenNice.ok).toBe(true);
    expect(coalThenNice.gift_status).toBe("NICE_SEAL");
    expect(coalThenNice.verification_cmd_rc).toBe(0);

    // Inverse direction (audit direction): a stale clean draft followed by an
    // honest final COAL must refuse — last-wins never launders a dirty final
    // word behind a clean earlier draft.
    const niceThenCoal = parseAgentTomlReceipt(`draft:\n${fenced(receiptLines())}\n\nfinal:\n${fenced(coal)}`);
    expect(niceThenCoal.ok).toBe(false);
    expect(niceThenCoal.gift_status).toBe("COAL_REFUSAL");
    expect(niceThenCoal.verification_cmd_rc).toBe(1);

    // Trailing-comment tolerance reaches the numeric line too: agents annotate
    // rc exactly like the template annotates gift_status (comment pinned on
    // the gift line in the fail-closed battery above), and the stripper must
    // clean the value BEFORE the strict integer gate sees it.
    const rcComment = parseAgentTomlReceipt(
      fenced(
        receiptLines((l) =>
          l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = 0 # all gates green" : l
        )
      )
    );
    expect(rcComment.ok).toBe(true);
    expect(rcComment.gift_status).toBe("NICE_SEAL");
    expect(rcComment.verification_cmd_rc).toBe(0);

    // ...and the strip must not launder the value: a commented hex literal is
    // still a non-canonical integer once the comment is gone — refused by the
    // same gate that admits the annotated zero, proving the comment never
    // whitewashes the value it trails.
    const rcHexComment = parseAgentTomlReceipt(
      fenced(
        receiptLines((l) =>
          l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = 0x0 # zero" : l
        )
      )
    );
    expect(rcHexComment.ok).toBe(false);
    expect(rcHexComment.gift_status).toBe("COAL_REFUSAL");

    // Quoted-comma lease truthfulness: the splitter's quoted alternative must
    // win over the comma tokenizer, or one lawful comma-bearing path becomes
    // two fabricated lease claims (cohort 3's fabrication class, witnessed
    // here from the admit side while it truthfully holds). The quoted path
    // survives whole, byte-identical.
    const commaPath = parseAgentTomlReceipt(
      fenced(
        receiptLines((l) => (l.startsWith("leased_paths") ? 'leased_paths = ["test/a,b.test.ts"]' : l))
      )
    );
    expect(commaPath.ok).toBe(true);
    expect(commaPath.leased_paths).toEqual(["test/a,b.test.ts"]);
  });

  test("parseAgentTomlReceipt fail-closed value battery 2: empty semantic fields, bare boolean rc, COAL reason channel; transport: non-toml fence rescue, lone-CR fail-closed", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) — no behavior below is
    // asserted from reading alone.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "value battery 2"',
        'blind_spot_checked = "empty values, boolean rc, exotic fences probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // An empty VALUE on a present key is a different branch from a missing
    // key: the malformed-values gate refuses both semantic fields' empty form
    // — an invariant or blind-spot claim with no content carries no
    // consequence evidence, so it can never ride in content-free.
    const emptyInvariant = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("homomorphic_invariant") ? 'homomorphic_invariant = ""' : l)) +
        "\n```"
    );
    expect(emptyInvariant.ok).toBe(false);
    expect(emptyInvariant.gift_status).toBe("COAL_REFUSAL");
    expect(emptyInvariant.reason).toBe("malformed TOML receipt field values");

    const emptyBlindSpot = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("blind_spot_checked") ? 'blind_spot_checked = ""' : l)) +
        "\n```"
    );
    expect(emptyBlindSpot.ok).toBe(false);
    expect(emptyBlindSpot.gift_status).toBe("COAL_REFUSAL");
    expect(emptyBlindSpot.reason).toBe("malformed TOML receipt field values");

    // A bare TOML boolean on the rc line: parseInt sees NaN, the strict
    // integer gate refuses the type violation, and the numeric report stays
    // honest at the unparseable fallback (1) — the same NaN-fallback law as
    // quoted garbage, reached through the bare-token path instead of quotes.
    const bareTrueRc = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = true" : l)) +
        "\n```"
    );
    expect(bareTrueRc.ok).toBe(false);
    expect(bareTrueRc.gift_status).toBe("COAL_REFUSAL");
    expect(bareTrueRc.verification_cmd_rc).toBe(1);
    expect(bareTrueRc.reason).toBe("malformed TOML receipt field values");

    // The COAL refusal's reason channel names BOTH inputs even at the rc=0
    // boundary: gift_status alone decides ok, and the Krampus audit reads the
    // full cause — not a generic malformed verdict — for a receipt whose
    // only defect is an honest refusal.
    const coalRc0 = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("gift_status") ? 'gift_status = "COAL_REFUSAL"' : l)) + "\n```"
    );
    expect(coalRc0.ok).toBe(false);
    expect(coalRc0.gift_status).toBe("COAL_REFUSAL");
    expect(coalRc0.verification_cmd_rc).toBe(0);
    expect(coalRc0.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");

    // TOLERANCE (probed): a receipt inside a fence tagged for another
    // language is skipped by the fenced extractor but RESCUED by the
    // unfenced-tail fallback — an honest receipt must not die with its fence
    // decoration. Values identical to the fenced form.
    const textFence = parseAgentTomlReceipt("```text\n" + lines() + "\n```");
    expect(textFence.ok).toBe(true);
    expect(textFence.lane_id).toBe("A16");
    expect(textFence.gift_status).toBe("NICE_SEAL");
    expect(textFence.verification_cmd_rc).toBe(0);
    expect(textFence.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // FAIL-CLOSED transport (probed): lone-CR line endings never split the
    // block, so the whole log fuses into one non-key line and the receipt is
    // refused as a missing block — never partially parsed from the fused line.
    const loneCr = parseAgentTomlReceipt("```toml\r" + lines().split("\n").join("\r") + "\r```");
    expect(loneCr.ok).toBe(false);
    expect(loneCr.lane_id).toBe("UNKNOWN");
    expect(loneCr.reason).toBe("missing TOML receipt block with lane_id and gift_status");

    // HOLE 13 (whitespace semantic field admits): the emptiness gate on
    // homomorphic_invariant is a length law, not a content law — a single
    // space survives unquoteTomlString truthy and ADMITS, the mechanism HOLE 4
    // witnessed for lane_id, here on the receipt's consequence field instead
    // of its identity field. Refusal-side lives outside this lane's lease;
    // when the owning lane tightens the gate, this pin flips red.
    const wsInvariant = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("homomorphic_invariant") ? 'homomorphic_invariant = " "' : l)) +
        "\n```"
    );
    expect(wsInvariant.ok).toBe(true);
    expect(wsInvariant.homomorphic_invariant).toBe(" ");
  });

  test("measured Krampus admission holes witnessed as they stand today (refusal-side lives outside this lane's lease)", () => {
    // Ground truth probed against the real parser in this session (direct
    // bun -e execution over scripts/run-operation-0xdec25.ts) — no behavior
    // here is asserted from reading alone. Each pin witnesses a REAL
    // admit-side hole exactly as it stands on disk. The refusal-side fix
    // belongs to the lane that owns scripts/run-operation-0xdec25.ts (NOT the
    // A16 test lease). When that lane closes a hole, the corresponding pin
    // flips red — the conscious tripwire edit that converts this witness into
    // a refusal pin. A pin below is a measured defect record, never a demand
    // that the hole stay open.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "hole witness, not hole endorsement"',
        'blind_spot_checked = "adversary corrupting the receipt identity field"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // HOLE 1 (corrupted identity admits): trailing garbage after the closing
    // quote breaks the startsWith/endsWith quoted branch, so unquoteTomlString
    // falls to the bare-token branch and returns the RAW token — quotes and
    // garbage included — as the receipt's lane identity. The gate then ADMITS
    // with ok=true for a lane string no roster id can equal: the identity
    // field carries no quote-integrity check. gift_status and
    // verification_cmd_rc both get exact-literal / strict-integer gates; the
    // lane identity gets only presence + non-emptiness.
    const corrupted = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("lane_id") ? 'lane_id = "A16" trailing' : l)) + "\n```"
    );
    expect(corrupted.ok).toBe(true);
    expect(corrupted.lane_id).toBe('"A16" trailing');

    // HOLE 2 (multiline lease array silently truncates): the kv layer is
    // line-based, so a leased_paths array wrapped onto continuation lines
    // parses only its first physical line — every continuation path is
    // DROPPED and the receipt admits with the truncated lease claim. An
    // honest agent whose receipt renderer wraps a long lease loses the
    // overhang of its lease claim without any refusal.
    const wrapped = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) =>
          l.startsWith("leased_paths")
            ? 'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts",'
            : l
        )
          .split("\n")
          .concat('  "test/powl-ocel-orchestrator.test.ts"]')
          .join("\n") +
        "\n```"
    );
    expect(wrapped.ok).toBe(true);
    expect(wrapped.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
    expect(wrapped.leased_paths).not.toContain("test/powl-ocel-orchestrator.test.ts");

    // HOLE 3 (Krampus identity unbound at the halt gate): the parser preserves
    // the claimed lane_id verbatim, but evaluateSilentNightClean checks only
    // count + ok + gift_status — never lane_id ∈ {A18, A19, A20}. Three NICE
    // receipts all claiming Phase B lanes pass the Silent Night gate, so the
    // claimed identity carries zero weight in the halt decision today; the
    // only identity channel is the log-file keying in main(), and
    // receipts[id].lane_id is never cross-checked against id there either.
    const wrongLaneTrio = ["A07", "A16", "A05"].map((id) => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "identity unbound",
      blind_spot_checked: "krampus gate admits foreign lane claims",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL" as const
    }));
    expect(evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, wrongLaneTrio, [])).toBe(true);

    // Complement to the duplicate-key law pinned for gift_status and
    // verification_cmd_rc: leased_paths is last-wins too, so a trailing EMPTY
    // array key silently replaces the honest lease. One direction witnessed;
    // the mirror direction shares the single kv.set call site.
    const dupLease = parseAgentTomlReceipt(
      "```toml\n" + lines().split("\n").concat(["leased_paths = []"]).join("\n") + "\n```"
    );
    expect(dupLease.ok).toBe(true);
    expect(dupLease.leased_paths).toEqual([]);
  });

  test("admission-surface hole witnesses, cohort 2: whitespace/numeric lane identity, rc-blind halt gate, checker-side phase hole", () => {
    // Ground truth probed against the real parser/gate/checker in this session
    // (direct bun -e execution over scripts/run-operation-0xdec25.ts) — no
    // behavior here is asserted from reading alone. Each pin witnesses a REAL
    // admit-side hole exactly as it stands on disk, under the same law as the
    // cohort-1 test above: the refusal-side fix belongs to the lane that owns
    // scripts/run-operation-0xdec25.ts (NOT the A16 test lease). When that
    // lane closes a hole, the corresponding pin flips red — the conscious
    // tripwire edit that converts this witness into a refusal pin. A pin below
    // is a measured defect record, never a demand that the hole stay open.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "hole witness cohort 2, not hole endorsement"',
        'blind_spot_checked = "identity/rc/phase admission surfaces probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // HOLE 4 (whitespace identity admits): a lane_id whose quoted value is a
    // single space survives unquoteTomlString as " " — truthy, so the
    // `!laneId` emptiness gate passes and the receipt ADMITS with a
    // whitespace-only identity no roster id can equal. The emptiness check is
    // a length law, not a content law: quote-stripping reduces the value
    // before the gate, and whitespace is content the gate never inspects.
    const whitespaceLane = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("lane_id") ? 'lane_id = " "' : l)) + "\n```"
    );
    expect(whitespaceLane.ok).toBe(true);
    expect(whitespaceLane.lane_id).toBe(" ");

    // HOLE 5 (bare numeric identity admits): an unquoted TOML integer falls to
    // the bare-token branch of unquoteTomlString and becomes the STRING "16" —
    // admitted verbatim as the receipt identity. Same identity-unbound family
    // as HOLE 1 (trailing-garbage quotes), distinct mechanism: no quotes exist
    // to corrupt, so quote-integrity checking alone could never catch this
    // shape; only a roster-membership gate on the identity field would.
    const numericLane = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("lane_id") ? "lane_id = 16" : l)) + "\n```"
    );
    expect(numericLane.ok).toBe(true);
    expect(numericLane.lane_id).toBe("16");

    // HOLE 6 (halt gate is rc-blind): evaluateSilentNightClean checks only
    // count + ok + gift_status — never verification_cmd_rc. The parser couples
    // ok↔rc so PARSED receipts cannot diverge, but the gate's direct input is
    // the receipt object, and a hand-assembled NICE trio carrying rc=7 walks
    // straight through the halt decision. The rc field carries zero weight at
    // the exact gate that decides whether the whole operation stops; the
    // coupling lives one layer down only.
    const rc7Nice = (id: string): AgentTomlReceipt => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "gate is rc-blind",
      blind_spot_checked: "hand-built rc=7 trio bypasses the parser-side coupling",
      verification_cmd_rc: 7,
      gift_status: "NICE_SEAL"
    });
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [rc7Nice("A18"), rc7Nice("A19"), rc7Nice("A20")],
        []
      )
    ).toBe(true);

    // HOLE 7 (checker-side phase literal hole, executed): verifyRosterInvariants
    // branches only on "A"/"D" and "B" — a roster entry carrying any other
    // phase literal falls through EVERY branch: not readOnly-enforced, not
    // scope-enforced, excluded from the pairwise lease-overlap set. The
    // data-side pin (LAWFUL_PHASES membership, roster partition test) closes
    // the SHIPPED roster; this witness executes the CHECKER-side hole the
    // partition test's comment names, so the owning lane's fix flips this pin
    // red instead of the prose silently rotting. The rogue is maximal: Phase
    // "C", writable, scoped into src/ — and still no throw.
    const phaseRogue = AGENT_ROSTER.map((a, i) =>
      i === 0
        ? ({ ...a, phase: "C", readOnly: false, writeScope: ["src/rogue.ts"] } as unknown as CyberneticAgentSpec)
        : a
    );
    expect(() => verifyRosterInvariants(phaseRogue)).not.toThrow();
  });

  test("admission-surface hole witnesses, cohort 3: lane_id duplicate last-wins, scalar leased_paths fabricates a lease claim", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) — no behavior below is
    // asserted from reading alone. Same law as cohorts 1/2: the refusal-side
    // fix belongs to the lane that owns scripts/run-operation-0xdec25.ts (NOT
    // the A16 test lease); when that lane closes a hole, the pin flips red as
    // the conscious tripwire edit.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "hole witness cohort 3, not hole endorsement"',
        'blind_spot_checked = "identity last-wins and scalar lease claims probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // HOLE 8 (identity swap by duplicate key): lane_id is last-wins like every
    // other key, so a log carrying two receipts for DIFFERENT lanes is
    // attributed wholly to the later lane. The gift_status/rc last-wins pins
    // document the honest-retry direction of the same law; on the identity
    // field the identical law silently re-keys the receipt's claimed owner —
    // and no roster-membership or first-occurrence law defends it today.
    const swapped = parseAgentTomlReceipt(
      "```toml\n" + lines().split("\n").concat(['lane_id = "A17"']).join("\n") + "\n```"
    );
    expect(swapped.ok).toBe(true);
    expect(swapped.lane_id).toBe("A17");

    // HOLE 9 (scalar leased_paths fabricates a lease claim): a bare integer or
    // boolean falls to the bare-token branch and comes back as a ONE-ELEMENT
    // string array — the receipt admits claiming a lease on the literal "5".
    // The array splitter never inspects whether the value was an array at all;
    // the lease-claim surface accepts scalars as single-path leases.
    const intPaths = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("leased_paths") ? "leased_paths = 5" : l)) + "\n```"
    );
    expect(intPaths.ok).toBe(true);
    expect(intPaths.leased_paths).toEqual(["5"]);

    const boolPaths = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("leased_paths") ? "leased_paths = true" : l)) + "\n```"
    );
    expect(boolPaths.ok).toBe(true);
    expect(boolPaths.leased_paths).toEqual(["true"]);
  });

  test("admission-surface hole witnesses, cohort 4: agent_type membership unbound, foreign lease claims admit, absent Krampus receipt fails closed at the halt gate", () => {
    // Ground truth probed against the real parser/gate in this session (direct
    // bun execution over scripts/run-operation-0xdec25.ts) — no behavior below
    // is asserted from reading alone. Same law as cohorts 1-3: the refusal-side
    // fix belongs to the lane that owns scripts/run-operation-0xdec25.ts (NOT
    // the A16 test lease); when that lane closes a hole, the pin flips red as
    // the conscious tripwire edit.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "hole witness cohort 4, not hole endorsement"',
        'blind_spot_checked = "agent-type membership, lease-claim scope, absent-receipt halt surfaces probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // HOLE 10 (agent_type membership unbound): the optional identity field is
    // admitted verbatim — a receipt claiming the one agentType the roster law
    // forbids everywhere (the generalist) parses ok=true. lane_id collected
    // garbage/whitespace/numeric/duplicate-key witnesses; agent_type collected
    // none: nothing cross-checks the claim against ALLOWED_AGENT_TYPES or the
    // roster entry for the claimed lane.
    const generalist = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("agent_type") ? 'agent_type = "generalist"' : l)) + "\n```"
    );
    expect(generalist.ok).toBe(true);
    expect(generalist.agent_type).toBe("generalist");
    expect((ALLOWED_AGENT_TYPES as readonly string[]).includes(generalist.agent_type ?? "")).toBe(
      false
    );

    // HOLE 11 (foreign lease claim admits): the lease-claim surface never
    // validates the claimed paths against the roster lease of the claimed lane
    // — an A16-keyed receipt claiming two files owned by OTHER lanes parses
    // ok=true. HOLE 2 witnessed truncation and HOLE 9 scalar fabrication; the
    // scope bound is a distinct absent gate.
    const foreignLease = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) =>
          l.startsWith("leased_paths")
            ? 'leased_paths = ["src/powl-ocel-orchestrator.ts", "src/adapters/zcode-executor.ts"]'
            : l
        ) +
        "\n```"
    );
    expect(foreignLease.ok).toBe(true);
    expect(foreignLease.leased_paths).toEqual([
      "src/powl-ocel-orchestrator.ts",
      "src/adapters/zcode-executor.ts"
    ]);

    // HOLE 12 (absent Krampus receipt fails closed only by accident of
    // control flow): the halt gate maps roster ids with a non-null assertion,
    // so an absent Phase D receipt puts undefined into the trio and the
    // universal check throws on the first field read. The safety property is
    // one-directional and that is what gets pinned: the gate must NEVER
    // return true on an incomplete trio. Today the outcome is a TypeError (a
    // refusal, if an ugly one); a future edit that papers over the crash by
    // treating absent receipts as clean flips this pin red.
    const nice = (id: string): AgentTomlReceipt => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "complete trio control",
      blind_spot_checked: "absent-receipt sibling in the same trio",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL"
    });
    const absentTrioOutcome = (): boolean | "TypeError" => {
      try {
        return evaluateSilentNightClean(
          { ok: true, projectionZeroByteDiff: true },
          [undefined as unknown as AgentTomlReceipt, nice("A19"), nice("A20")],
          []
        );
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
        return "TypeError";
      }
    };
    expect(absentTrioOutcome()).not.toBe(true);
    expect(absentTrioOutcome()).toBe("TypeError");
  });

  test("admission-surface hole witnesses, cohort 5 (A16 crash-sled): multi-line array lease fabrication, cross-block receipt splicing, checker-side id-format hole, vacuous Phase B halt conjunction", () => {
    // Ground truth probed against the real parser/checker in this session
    // (direct bun execution over scripts/run-operation-0xdec25.ts) — no
    // behavior below is asserted from reading alone. Same law as cohorts 1-4:
    // the refusal-side fix belongs to the lane that owns
    // scripts/run-operation-0xdec25.ts (NOT the A16 test lease); when that
    // lane closes a hole, the pin flips red as the conscious tripwire edit.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "hole witness cohort 5, not hole endorsement"',
        'blind_spot_checked = "multi-line arrays, fence splicing, id format, vacuous conjunction probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // HOLE 13 (multi-line TOML array fabricates an empty lease claim):
    // `leased_paths` written as a multi-line array — VALID TOML, exactly the
    // form an honest agent emits when the lease list is long — defeats the
    // line-oriented kv splitter. Only the opener line `leased_paths = [` is
    // captured (value "["), the continuation lines carry no "=" so they are
    // dropped, and parseTomlStringArray("[") yields []. The receipt then
    // admits ok=true claiming ZERO leases while its text claims real paths.
    // HOLE 9 witnessed scalar fabrication; the multi-line form is a distinct
    // parser-blindness class (line-oriented reader vs block-structured value).
    const multiLineLease = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'lane_id = "A16"',
          'agent_type = "test-author"',
          "leased_paths = [",
          '  "test/autonomic-swarm-orchestrator.test.ts",',
          '  "test/operation-0xdec25-cybernetics.test.ts",',
          '  "test/powl-ocel-orchestrator.test.ts",',
          '  "test/zcode-executor-fixes.test.ts"',
          "]",
          'homomorphic_invariant = "inv"',
          'blind_spot_checked = "spot"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ].join("\n") +
        "\n```"
    );
    expect(multiLineLease.ok).toBe(true);
    expect(multiLineLease.leased_paths).toEqual([]);

    // HOLE 14 (cross-block receipt splicing admits a receipt no block
    // emitted): the fenced-block collector only keeps a block carrying BOTH
    // lane_id and gift_status. Two partial blocks — one a complete COAL-shaped
    // receipt missing only gift_status, the other holding only a bare
    // gift_status — each fail the fenced filter, so extraction falls through
    // to the unfenced fallback, which scans key lines across the WHOLE log and
    // splices both blocks into one kv map. The merged receipt admits
    // NICE_SEAL rc=0 for a lane whose own block never said NICE_SEAL. Real
    // hazard: interleaved/partial receipts in one stdout tail compose an
    // admission no agent emitted.
    const spliced = parseAgentTomlReceipt(
      [
        "wave log prose — lane A16 worked the falsifier sled",
        "```toml",
        'lane_id = "A16"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "inv"',
        'blind_spot_checked = "spot"',
        "verification_cmd_rc = 0",
        "```",
        "unrelated prose between the two partial blocks",
        "```toml",
        'gift_status = "NICE_SEAL"',
        "```"
      ].join("\n")
    );
    expect(spliced.ok).toBe(true);
    expect(spliced.lane_id).toBe("A16");
    expect(spliced.gift_status).toBe("NICE_SEAL");
    expect(spliced.verification_cmd_rc).toBe(0);

    // HOLE 15 (checker-side roster id-format hole): verifyRosterInvariants
    // enforces count, uniqueness, agentType membership, phase shape, and
    // pairwise lease disjointness — but never the `A\d\d` id law. A 20-agent
    // roster whose ids are all junk ("agent-0".."agent-19") passes every
    // checker gate. The DATA side pins the exact id sequence
    // (roster-ids test), so only the checker-side hole is witnessed here:
    // synthetic entries satisfy all other gates so the id-format gap is
    // isolated.
    const junkIdRoster = Array.from({ length: 20 }, (_, i) => ({
      id: `agent-${i}`,
      roleName: "junk id probe",
      agentType: "Explore",
      phase: "A",
      readOnly: true,
      writeScope: [],
      taskBrief: "hole witness cohort 5, not hole endorsement"
    })) as unknown as CyberneticAgentSpec[];
    let junkIdThrew: Error | undefined;
    try {
      verifyRosterInvariants(junkIdRoster);
    } catch (err) {
      junkIdThrew = err as Error;
    }
    expect(junkIdThrew).toBeUndefined();
    expect(junkIdRoster.every((a) => /^A\d{2}$/.test(a.id))).toBe(false);

    // HOLE 16 (vacuous Phase B halt conjunction): the Two-Pass stopping
    // criterion's "Phase B all NICE" half is
    // `Object.values(phaseBReceipts).every(...)` — vacuously true on an EMPTY
    // receipt map. Any wave that skips Phase B (confirmation wave by design;
    // an empty activePhaseBIds by accident) satisfies that half with zero
    // receipts and zero information. The conjunction is only as strong as
    // this half is non-vacuous. Pinned in three parts: (a) the exact JS
    // semantics on an empty map, (b) the source wiring cannot silently change
    // shape, (c) the by-design confirmation route so a repairer closing the
    // hole knows the lawful forms.
    const vacuousEvery = Object.values({} as Record<string, AgentTomlReceipt>).every(
      (r) => r.ok && r.gift_status === "NICE_SEAL"
    );
    expect(vacuousEvery).toBe(true);

    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");
    expect(scriptSource).toMatch(/const phaseBAllNice = Object\.values\(phaseBReceipts\)\.every\(/);
    // The deliberate route: confirmation waves skip Phase B execution entirely
    // (isConfirmationWave gate), so the vacuous true is load-bearing there —
    // closing HOLE 16 requires distinguishing "confirmation wave" from
    // "accidentally empty", not blanket-truthing the conjunction.
    expect(scriptSource).toMatch(/const isConfirmationWave = consecutiveCleanWaves === 1;/);
    expect(scriptSource).toMatch(/if \(!isConfirmationWave && activePhaseBIds\.length > 0\) \{/);
  });

  test("Two-Pass criterion is operationally load-bearing: confirmation pass skips Phase B, halt status fail-closed", () => {
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // The confirmation wave must actually skip Phase B execution — the criterion
    // halves the load on the confirming pass; a deleted guard makes it decorative.
    expect(scriptSource).toMatch(/if \(!isConfirmationWave && activePhaseBIds\.length > 0\)/);

    // Clean-streak accounting starts at zero: convergence must be earned, not assumed.
    expect(scriptSource).toMatch(/let consecutiveCleanWaves = 0;/);

    // Terminal status derives from the Two-Pass threshold and defaults to halt.
    expect(scriptSource).toMatch(/const convergedTwice = consecutiveCleanWaves >= 2;/);
    expect(scriptSource).toMatch(/convergedTwice \? "CONVERGED_TWICE" : "ALGEDONIC_HALT"/);

    // The Phase C gate verdict is the composition of ALL checks passing, the
    // projection fixed point, AND the zero-junk clause — dropping any conjunct
    // silently flips the algedonic meaning of phaseC.ok, the verdict every
    // Krampus audit consumes (A18 wave-5 audit surface).
    expect(scriptSource).toMatch(
      /const ok = checks\.every\(\(c\) => c\.ok\) && projectionZeroByteDiff && newJunkFiles\.length === 0;/
    );

    // Receipt durability: wave receipts must land in the sovereign ledger on
    // disk, not only in coordinator process memory (A18 wave-5 coal — a dead
    // coordinator must not bury five waves of receipts).
    expect(scriptSource).toMatch(/writeFileSync\(join\(outDir, "sovereign-ledger\.json"\)/);

    // Terminal exit code is fail-closed: non-convergence must exit nonzero, so
    // the algedonic halt is observable by any wrapper, not only in stdout prose.
    expect(scriptSource).toMatch(/return convergedTwice \? 0 : 1;/);

    // The Phase B conjunction is a universal quantifier over the active lanes'
    // receipts. A regression to `.some` (or any existential form) would let one
    // nice lane carry a dirty fleet past the halt gate — the criterion's Phase B
    // arm would be decorative while the consumption-site pin above still matches.
    expect(scriptSource).toMatch(
      /const phaseBAllNice = Object\.values\(phaseBReceipts\)\.every\(\s*\n\s*\(r\) => r\.ok && r\.gift_status === "NICE_SEAL"\s*\n\s*\);/
    );

    // Dirty-wave lane remap: the next wave's dispatch set is derived from the
    // diagnostics map itself. Freezing this derivation (or keying it off a stale
    // array) re-dispatches dead lanes forever while the criterion keeps halting
    // dirty — a repair loop that no longer follows the evidence.
    expect(scriptSource).toMatch(/activePhaseBIds = Object\.keys\(priorDiagnostics\);/);

    // The halt gate consumes exactly the three Krampus lanes, keyed by roster
    // id — not a slice, not a filtered subset. A shortened or re-keyed list
    // feeds the count law (length !== 3 refuses) or a foreign lane's receipt
    // into the Silent Night verdict.
    expect(scriptSource).toMatch(
      /const krampusList = \["A18", "A19", "A20"\]\.map\(\(id\) => krampusReceipts\[id\]!\);/
    );

    // A dirty wave with no attributable lane drains into a NAMED fallback set in
    // both mapping sites — the wave queue is never silently left empty while the
    // criterion keeps halting dirty (a repair loop with no lanes is a dead loop).
    expect(scriptSource).toMatch(/activePhaseBIds = \["A07", "A15", "A16", "A17"\];/);
    expect(scriptSource).toMatch(/for \(const fallback of \["A07", "A15", "A16", "A17"\]\)/);

    // Two-Pass = two REAL passes: the Phase C fireplace gate and the Phase D
    // Krampus audit run UNCONDITIONALLY every wave, including the confirmation
    // pass. Only Phase B execution is gated on isConfirmationWave. A pass-2
    // that skipped Phase C or D would advance consecutiveCleanWaves on
    // inherited evidence — confirmation theater, not re-verification. The pins
    // match the exact call line at its exact 4-space loop-body indentation, so
    // wrapping either call site in a guard (which re-indents) breaks the match.
    expect(scriptSource).toMatch(
      /\n\n    const phaseC = runPhaseCFireplaceGate\(waveDir, baselineStatus, allowedNewPrefixes\);\n/
    );
    expect(scriptSource).toMatch(
      /\n    const resD = await runWorkflowSubset\(docD, waveDir, "phase-d"\);\n/
    );

    // Guard census: isConfirmationWave is declared once, consumed exactly once
    // (the Phase B skip), and echoed once into the wave summary. A fourth
    // occurrence would mean someone gated a new site (e.g. Phase C or D) on the
    // confirmation flag — the exact confirmation-theater regression the
    // unconditional call-site pins above refuse. Census and call-site pins
    // fail together under any guard insertion, so neither can drift alone.
    const confirmSites = scriptSource.match(/isConfirmationWave/g) ?? [];
    expect(confirmSites.length).toBe(3);
  });

  test("Two-Pass repair-loop wiring is load-bearing: dirty-wave remap, per-lane log persistence, Phase C verdict, dual-ledger durability, junk allowlist pinned", () => {
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // Dirty-wave repair wiring: the diagnostics map must be REBUILT from the
    // phaseC verdict plus both receipt sets every dirty wave. Deleting this
    // assignment freezes priorDiagnostics/activePhaseBIds forever — the loop
    // would re-dispatch stale lanes while the criterion keeps halting dirty.
    expect(scriptSource).toMatch(
      /priorDiagnostics = mapFailuresToPhaseBLanes\(phaseC, phaseBReceipts, krampusReceipts\);/
    );

    // Receipt durability is per-lane log files on disk, parsed back on the next
    // read: the receipt's replay evidence outlives the coordinator process. The
    // dead-agent path feeds "" (not a fabricated receipt) into the same
    // fail-closed parser the live path uses — the emptyLog admission test above
    // pins the parser side; these three lines pin the WIRING side.
    expect(scriptSource).toMatch(/const lp = join\(logDir, `\$\{id\}\.log`\);/);
    expect(scriptSource).toMatch(/const text = existsSync\(lp\) \? readFileSync\(lp, "utf8"\) : "";/);
    expect(scriptSource).toMatch(/receipts\[id\] = parseAgentTomlReceipt\(text\);/);

    // Phase C verdict durability: phase-c.json is written inside the gate
    // itself — A18's audit input exists on disk even if the coordinator dies
    // before the wave summary (the Krampus prompt names this exact file).
    expect(scriptSource).toMatch(/writeFileSync\(join\(waveDir, "phase-c\.json"\)/);

    // The ledger is dual-format: machine JSON (pinned above) AND human-readable
    // markdown — losing either surface breaks a different consumer class.
    expect(scriptSource).toMatch(/writeFileSync\(join\(outDir, "sovereign-ledger\.md"\)/);

    // The zero-junk law's escape hatch is this exact prefix set. Widening it
    // admits new classes of stray files past the Silent Night veto, so the
    // list itself is pinned: any widening must consciously edit this tripwire.
    // The falsifier file you are reading is itself on the list.
    expect(scriptSource).toMatch(
      /const allowedNewPrefixes = \[\s*"out\/operation-0xdec25\/",\s*"scripts\/run-operation-0xdec25\.ts",\s*"workflows\/operation-0xdec25-north-pole-20-agents\.json",\s*"test\/operation-0xdec25-cybernetics\.test\.ts",\s*"HANDWRITTEN\.md"\s*\];/
    );
  });

  test("Two-Pass consequence durability is load-bearing: per-phase OCEL dual-log writes, receipt census over the whole fleet, sovereign-ledger fail-closed defaults, md-cell injection escaping", () => {
    // The stopping criterion's verdicts are only as good as their durable
    // consequences. Three consequence surfaces inside main()/runWorkflowSubset
    // (unexported — source pins are the lawful instrument here, same class as
    // the repair-loop wiring test above) carried zero falsifiers before this
    // block: the per-phase OCEL evidence trail, the receipt parse-back census,
    // and the sovereign ledger's human-readable surface.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // (1) Per-phase OCEL evidence: every workflow subset run must land BOTH
    // projections on disk inside its own phase dir — the Mermaid event log AND
    // the XaaS OCEL 2.0 JSON. Deleting either write keeps every verdict green
    // while the process-mining trail (the waves' replay evidence and A18's
    // audit surface) silently empties — the same receipt-durability coal class
    // the Two-Pass law pins for the sovereign ledger, extended to the
    // per-phase event logs. Exact-shape pins: a loosened join (variable
    // filename, glob) or a dropped projection breaks its pin.
    expect(scriptSource).toMatch(
      /writeFileSync\(join\(ocelDir, "workflow\.ocel\.mmd"\), ocelToMermaid\(run\.ocel, run\.workflowId\)\);/
    );
    expect(scriptSource).toMatch(
      /writeFileSync\(\s*join\(ocelDir, "workflow\.xaas-ocel2\.json"\),\s*`\$\{JSON\.stringify\(projectToXaasOcel2\(run\.ocel\), null, 2\)\}\\n`\s*\);/
    );

    // (2) Receipt census: the parse-back loop iterates the FULL executor map —
    // every dispatched lane yields a receipt entry even when its log file is
    // missing ("" feeds the fail-closed COAL path pinned above). A filtered
    // census (successful lanes only, or a slice/subset) would silently drop a
    // lane's receipt from allAgentReceipts and the ledger md, laundering a
    // dead lane into absence instead of coal.
    expect(scriptSource).toMatch(/for \(const id of Object\.keys\(customDoc\.executors\)\) \{/);

    // (3) niceSealCount is the honest tally the ledger md reports: a filter
    // over ok && NICE_SEAL keyed by roster id. Loosening the conjunction (or
    // counting by receipt length) would decorate the Nice-Seal tally the
    // operator reads; the exact form pins the universal quantifier.
    expect(scriptSource).toMatch(
      /const niceSealCount = AGENT_ROSTER\.filter\(\s*\n\s*\(a\) => allAgentReceipts\[a\.id\]\?\.ok && allAgentReceipts\[a\.id\]\?\.gift_status === "NICE_SEAL"\s*\n\s*\)\.length;/
    );

    // (4) Ledger md fail-closed defaults: a roster lane with NO receipt at all
    // (coordinator died before parse-back) renders rc=1 and COAL_REFUSAL — the
    // human-readable surface must default to coal, never render absence as a
    // blank or a seal. An inverted default would make a dead fleet read as
    // silent compliance in the operator's ledger.
    expect(scriptSource).toMatch(/\$\{r \? r\.verification_cmd_rc : 1\}/);
    expect(scriptSource).toMatch(/\$\{r \? r\.gift_status : "COAL_REFUSAL"\}/);

    // (5) md-cell injection escaping: the blind_spot/reason cell strips `|`
    // before interpolation, so a receipt field containing a pipe cannot break
    // out of its table cell and forge extra ledger columns. This escape is the
    // only md-injection guard on the durable human surface — dropping it lets
    // a hostile receipt text forge `| NICE_SEAL |` rows in the operator's
    // ledger without touching any verdict gate.
    expect(scriptSource).toMatch(
      /\(r\?\.blind_spot_checked \?\? r\?\.reason \?\? "missing"\)\.replace\(\/\\\|\/g, "\/"\)/
    );
  });

  test("workflow artifact is single-sourced: fingerprint read, emit/write, and junk-allowlist sites all name the file the tests pin", () => {
    // The disk-freshness tests above read WORKFLOW_PATH — a constant this
    // falsifier file owns. The runtime consumes the same artifact at THREE
    // independent code sites, each with its own literal spelling of the
    // filename. A rename at any one site keeps every freshness test green
    // while the runtime drifts, and the failure modes differ per site:
    // - write site renamed: main emits a stranded twin; the pinned artifact
    //   goes stale while the freshness byte-identity keeps comparing it.
    // - fingerprint read site renamed: the WORST mode — `if (existsSync(wfPath))`
    //   silently DROPS the workflow out of the fixed-point fingerprint (no
    //   crash, weaker digest comparison) at scripts/run-operation-0xdec25.ts:828.
    // - allowlist site renamed: the artifact itself becomes junk and vetoes
    //   every clean wave at the Silent Night gate.
    // Each pin is a single-site tripwire keyed to this file's own
    // WORKFLOW_PATH basename (no second duplicated literal); the census
    // refuses an uncounted fourth consumer appearing or a pinned one leaving.
    const base = WORKFLOW_PATH.split("/").pop()!;
    expect(base).toBe("operation-0xdec25-north-pole-20-agents.json");

    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");
    const esc = base.replace(/\./g, "\\.");

    // Fingerprint read site: the exact join shape, so both a rename and a
    // loosened join (variable filename, glob) break the pin.
    expect(scriptSource).toMatch(
      new RegExp(`const wfPath = join\\(REPO_ROOT, "workflows", "${esc}"\\);`)
    );
    // Emit/write site: main writes exactly the artifact the tests pin.
    expect(scriptSource).toMatch(
      new RegExp(`const workflowOutPath = join\\(REPO_ROOT, "workflows", "${esc}"\\);`)
    );
    // Zero-junk allowlist site: the artifact itself must stay exempt.
    expect(scriptSource).toMatch(new RegExp(`"workflows/${esc}",`));

    // Census: exactly 6 occurrences today — the 3 code sites pinned above
    // plus 3 prompt texts (Phase A topology brief :151, Krampus rg-audit
    // brief :369, Krampus phase-C audit brief :379). A new consumer, a
    // dropped audit brief, or a renamed prompt reference must consciously
    // edit this census — the artifact's identity cannot silently fork.
    expect((scriptSource.match(new RegExp(esc, "g")) ?? []).length).toBe(6);
  });

  test("roster verification discipline: Phase B writers carry targeted bun-test verifyCmd; skeptics carry none; recon probes stay targeted", () => {
    for (const a of AGENT_ROSTER) {
      if (a.phase === "B") {
        expect(a.verifyCmd).toBeTruthy();
        expect(a.verifyCmd!.startsWith("bun test ")).toBe(true);
        // Targeted test files only — never a full-suite or build command (Bell 4).
        expect(a.verifyCmd).not.toContain("bun run");
        const tokens = a.verifyCmd!.match(/test\/[A-Za-z0-9._/-]+\.test\.ts/g) ?? [];
        expect(tokens.length).toBeGreaterThan(0);
      } else if (a.phase === "D") {
        // Krampus skeptics are pure read-only audits: no verification command at all.
        expect(a.verifyCmd).toBeUndefined();
      } else if (a.verifyCmd !== undefined) {
        // Phase A recon is read-only; running a targeted probe test edits nothing,
        // so A04 may carry one — but it obeys the same targeting law as writers.
        expect(a.verifyCmd.startsWith("bun test ")).toBe(true);
        expect(a.verifyCmd).not.toContain("bun run");
        const tokens = a.verifyCmd.match(/test\/[A-Za-z0-9._/-]+\.test\.ts/g) ?? [];
        expect(tokens.length).toBeGreaterThan(0);
      }
    }
    // Pin the single lawful recon exception so the allowance cannot widen silently.
    const reconWithVerify = AGENT_ROSTER.filter(
      (a) => a.phase === "A" && a.verifyCmd !== undefined
    ).map((a) => a.id);
    expect(reconWithVerify).toEqual(["A04"]);
    expect(AGENT_ROSTER.find((a) => a.id === "A04")!.verifyCmd).toBe(
      "bun test test/compliance-discover.test.ts"
    );
  });

  test("roster class laws: Judge!=Candidate verify graph with named exceptions, intra-lane lease uniqueness (checker hole witnessed, shipped roster pinned), taskBrief verbatim", () => {
    // (1) Judge != Candidate at the verify graph: a lane's targeted
    // verification command may name a test file inside its OWN lease only when
    // the lease is itself test files — there the runtime executing the tests
    // is the judge, not the lane. A src-writer whose verifyCmd ran a test it
    // leases would be judging its own diff. The exception set is pinned BY
    // NAME so a third self-verifying lane inherits the law consciously
    // (fleet-wide generalization of the A16/A17 test-only class law above).
    const verifyTokens = (a: CyberneticAgentSpec): string[] =>
      a.verifyCmd?.match(/test\/[A-Za-z0-9._/-]+\.test\.ts/g) ?? [];
    const selfJudging = AGENT_ROSTER.filter((a) =>
      verifyTokens(a).some((t) => a.writeScope.includes(t))
    ).map((a) => a.id);
    expect(selfJudging.sort()).toEqual(["A16", "A17"]);

    // (2) Intra-lane lease uniqueness: verifyRosterInvariants guards pairwise
    // overlap BETWEEN lanes but carries no within-lane duplicate guard
    // (checker-side hole, witnessed live: duplicating one entry of A16's own
    // lease still does not throw — same fall-through family as the phase
    // literal hole above). The shipped roster is pinned duplicate-free, so
    // the data side is the guard today; a future checker tightening flips the
    // witness below red as the conscious tripwire edit.
    const rosterWithDup = AGENT_ROSTER.map((a) =>
      a.id === "A16" ? { ...a, writeScope: [...a.writeScope, a.writeScope[0]!] } : a
    );
    expect(() => verifyRosterInvariants(rosterWithDup)).not.toThrow();
    for (const a of AGENT_ROSTER) {
      expect(new Set(a.writeScope).size).toBe(a.writeScope.length);
    }

    // (3) TaskBrief verbatim: the identity contract pins header, lease
    // listing, and verify line; the lane's actual assignment must be pinned
    // too — dropping taskBrief from formatAgentPrompt would silently dispatch
    // 20 agents with no task while every existing pin stays green (the
    // disk-freshness byte-identity test compares against the SAME drifted
    // builder, so it survives the drift; only a direct pin refuses it).
    for (const a of AGENT_ROSTER) {
      expect(formatAgentPrompt(a, 1).includes(a.taskBrief)).toBe(true);
      expect(formatAgentPrompt(a, MAX_WAVES).includes(a.taskBrief)).toBe(true);
    }
  });

  test("lease normalization is fail-safe: traversal collapses to wildcard, scope forms collapse to minimal disjoint entries", () => {
    // RE-PINNED 2026-12-13 (A16 crash-sled repair): the fold pins run against a
    // REAL workspace root, not a bare "/tmp/..." literal. normalizeWriteScope is
    // existence-dependent by law (lease-lock.ts normalizeSingleScope): every
    // candidate is realpath-folded through its nearest EXISTING ancestor, and
    // normalizeWriteScope itself folds the root the same way before relative().
    // Under a root that does not exist yet, the candidate fold walks ABOVE the
    // root; when that ancestor's physical spelling differs from its literal one
    // (darwin /tmp -> /private/tmp, $TMPDIR /var -> /private/var), relative()
    // escapes and the scope fail-closes to "*" — the old missing-root literal
    // made the fold-shape pins below darwin-red / linux-green. The ghost-root
    // witness at the bottom pins that escape law itself, computed, not
    // platform-literal.
    const ws = mkdtempSync(join(tmpdir(), "a16-lease-normalization-ws-"));
    try {
      // A traversal escape must never look narrow: it widens to "*", which
      // overlaps every scope, so the lease layer serializes it against everyone.
      const escaped = normalizeWriteScope(ws, ["../outside-repo"]);
      expect(escaped).toEqual(["*"]);
      expect(anyScopeOverlaps(escaped, ["src/anything/at/all.ts"])).toBe(true);

      // Empty scope is the widest scope, not the narrowest.
      expect(normalizeWriteScope(ws, [])).toEqual(["*"]);

      // Dir, glob and glob-dir spellings of one lease collapse to a single entry.
      expect(normalizeWriteScope(ws, ["src/a/", "src/a/**", "src/a"])).toEqual(["src/a"]);

      // An absolute path inside the workspace relativizes; a glob suffix strips
      // to its directory so prefix-overlap semantics still apply.
      expect(normalizeWriteScope(ws, [join(ws, "src", "x.ts")])).toEqual(["src/x.ts"]);
      expect(normalizeWriteScope(ws, ["otp/lib/**"])).toEqual(["otp/lib"]);
      expect(anyScopeOverlaps(normalizeWriteScope(ws, ["otp/lib/**"]), ["otp/lib/m/quarantine.ex"])).toBe(
        true
      );

      // RAW-string witness (consciously flipped, probed live against the real
      // lease layer 2026-12-09): the raw predicate USED to be literal
      // segment-prefix math that did not expand globs, so a raw glob spelling
      // under-overlapped a file inside its own directory — fail-open for the
      // direct callers (the wave dispatcher's pairwise guard) that never route
      // through the normalizer. That channel is now CLOSED at the raw surface
      // itself: a trailing glob suffix is stripped before comparison, so a raw
      // glob spelling overlaps its own directory children (fail-closed), an
      // interior unexpanded glob fails closed to global overlap, and literal
      // segment-prefix math is unchanged outside glob spellings. Disjointness of
      // raw lease strings is sound for glob-free spellings and for foreign
      // directories alike. A regression that REVERTED the suffix strip — a raw
      // glob under-overlapping its own children again — would flip this witness
      // consciously, never silently.
      expect(anyScopeOverlaps(["otp/lib/**"], ["otp/lib/fmam_otp/quarantine.ex"])).toBe(true);
      // The strip is directory-scoped, not a wildcard amnesty: outside the glob's
      // own subtree the verdict stays honestly disjoint.
      expect(anyScopeOverlaps(["otp/lib/**"], ["docs/f.ex"])).toBe(false);
      expect(anyScopeOverlaps(["otp/lib/**"], ["otp/lite/f.ex"])).toBe(false);
      // Interior raw glob: unresolvable at the raw surface, so global overlap.
      expect(anyScopeOverlaps(["src/*/tmp"], ["docs/x.ts"])).toBe(true);
      // Non-glob spellings keep the boundary-exact literal prefix math.
      expect(anyScopeOverlaps(["otp/lib"], ["otp/lite/x.ts"])).toBe(false);

      // Fail-safe widenings that must never look narrow: an empty-string scope
      // and a repo-root dot are BOTH the wildcard, so a lane carrying them
      // serializes against everyone rather than slipping through unchecked.
      expect(normalizeWriteScope(ws, [""])).toEqual(["*"]);
      expect(normalizeWriteScope(ws, ["."])).toEqual(["*"]);
      expect(anyScopeOverlaps(normalizeWriteScope(ws, [""]), ["src/anything.ts"])).toBe(true);

      // Interior glob (src/*/tmp): overlap resolution is literal-prefix-only, so
      // an unexpanded interior glob would silently under-overlap (fail-open).
      // The normalizer must widen it to the wildcard instead of keeping it.
      expect(normalizeWriteScope(ws, ["src/*/tmp"])).toEqual(["*"]);
      expect(anyScopeOverlaps(normalizeWriteScope(ws, ["src/*/tmp"]), ["src/zzz/any.ts"])).toBe(true);

      // The doublestar family around that edge: a bare "**" is the wildcard
      // itself; a glob SUFFIX collapses to its directory (still narrow, still
      // disjoint from siblings); an INTERIOR "**" fails open exactly like "/*/"
      // — any unexpanded glob segment must widen, never pass as a literal
      // prefix a neighbor could dodge by separator spelling.
      expect(normalizeWriteScope(ws, ["**"])).toEqual(["*"]);
      expect(anyScopeOverlaps(normalizeWriteScope(ws, ["**"]), ["src/x.ts"])).toBe(true);
      expect(normalizeWriteScope(ws, ["src/**"])).toEqual(["src"]);
      expect(normalizeWriteScope(ws, ["src/*"])).toEqual(["src"]);
      expect(anyScopeOverlaps(normalizeWriteScope(ws, ["src/**"]), ["src/deep/x.ts"])).toBe(true);
      expect(anyScopeOverlaps(normalizeWriteScope(ws, ["src/**"]), ["docs/x.ts"])).toBe(false);
      expect(normalizeWriteScope(ws, ["src/**/tmp"])).toEqual(["*"]);
      expect(anyScopeOverlaps(normalizeWriteScope(ws, ["src/**/tmp"]), ["src/zzz/any.ts"])).toBe(true);

      // Backslash spellings normalize to POSIX segments: a Windows-flavored
      // lease must overlap its POSIX neighbor, never dodge it by separator.
      expect(normalizeWriteScope(ws, ["src\\adapters\\executors"])).toEqual(["src/adapters/executors"]);
      expect(anyScopeOverlaps(normalizeWriteScope(ws, ["src\\adapters"]), ["src/adapters/x.ts"])).toBe(true);

      // Dedupe + canonical sort: literal duplicates and mixed-form spellings of
      // one scope collapse to a single sorted entry (minimal disjoint lease law).
      expect(normalizeWriteScope(ws, ["src/a", "src/a"])).toEqual(["src/a"]);
      expect(normalizeWriteScope(ws, ["src/b.ts", "src/a.ts"])).toEqual(["src/a.ts", "src/b.ts"]);

      // GHOST-ROOT WITNESS (existence-dependent identity, re-pinned live
      // 2026-12-14 A16 against the missing-root walk guard in lease-lock.ts
      // normalizeSingleScope): under a MISSING root the candidate fold STOPS
      // AT the root — it may not climb above it, because ancestors above the
      // root still realpath (every darwin /tmp-anchored path climbs to the
      // /tmp -> /private/tmp symlink) and folding through them lifts the
      // candidate outside the literal base spelling, reading every scope as
      // an escape. The pre-guard behavior widened every ghost-root scope to
      // "*" on such hosts: fail-closed, but wholesale serialization of
      // disjoint lanes on the common fixture shape "lease dir created before
      // workspace root". The guard keeps candidate and base literal-to-
      // literal, so the scope SURVIVES as its literal spelling — pinned here
      // unconditionally (["src/a"] on darwin AND linux); on a symlinked-
      // ancestor host this exact spelling is what the reverted escape law
      // would have widened, so this pin kills that regression on darwin and
      // documents the law on linux.
      const ghostParent = mkdtempSync(join(tmpdir(), "a16-lease-ghost-parent-"));
      try {
        const ghostRoot = join(ghostParent, "ghost-ws");
        const foldedGhost = normalizeWriteScope(ghostRoot, ["src/a"]);
        expect(foldedGhost).toEqual(["src/a"]);
        // Fail-closed twins for the surviving spelling: it is a real overlap
        // bound — self-overlapping, containing its own children, disjoint
        // from a sibling lane's directory — never a widened or emptied form.
        expect(anyScopeOverlaps(foldedGhost, foldedGhost)).toBe(true);
        expect(anyScopeOverlaps(foldedGhost, ["src/a/child.ts"])).toBe(true);
        expect(anyScopeOverlaps(foldedGhost, ["src/b/child.ts"])).toBe(false);
        // Escape law for an EXISTING root stays armed at the same surface: a
        // realpath fold that leaves the (now existing) tree still widens to
        // "*", so the survival above can only come from the walk guard, not
        // from a weakened escape rule.
        mkdirSync(join(ghostParent, "real-ws", "src", "a"), { recursive: true });
        const escapedGhost = normalizeWriteScope(join(ghostParent, "real-ws"), [
          "../outside-repo"
        ]);
        expect(escapedGhost).toEqual(["*"]);
        expect(anyScopeOverlaps(escapedGhost, ["src/anything.ts"])).toBe(true);
      } finally {
        rmSync(ghostParent, { recursive: true, force: true });
      }
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("roster leases are normalization-stable: normalizeWriteScope preserves each lease set and normalized leases stay pairwise disjoint", () => {
    // Homomorphism law: the lease layer (normalizeWriteScope) and the roster's
    // raw spellings must agree — normalizing every non-empty lease is
    // set-preserving, and disjointness survives normalization in both
    // directions. A lease spelled with a glob suffix, trailing slash, or
    // absolute form could pass the raw pairwise check while the runtime's
    // normalized view overlaps a neighbor; this closes that drift channel.
    const scoped = AGENT_ROSTER.filter((a) => a.writeScope.length > 0);
    expect(scoped.length).toBe(13);

    const normalized = new Map<string, string[]>();
    for (const a of scoped) {
      const norm = normalizeWriteScope(REPO_ROOT, [...a.writeScope]);
      normalized.set(a.id, norm);
      // Set-preserving (order-insensitive): normalization may sort, never add,
      // drop, or rewrite an entry.
      expect([...norm].sort()).toEqual([...a.writeScope].sort());
      // Normalized entries stay repo-relative and traversal-free.
      for (const p of norm) {
        expect(p.startsWith("/")).toBe(false);
        expect(p.includes("..")).toBe(false);
        expect(p.length).toBeGreaterThan(0);
      }
    }

    for (let i = 0; i < scoped.length; i += 1) {
      for (let j = i + 1; j < scoped.length; j += 1) {
        const x = scoped[i]!;
        const y = scoped[j]!;
        expect(anyScopeOverlaps(normalized.get(x.id)!, normalized.get(y.id)!)).toBe(false);
      }
    }
  });

  test("scope overlap is case-folding on fold-platform filesystems and boundary-exact everywhere (probed live)", () => {
    // Ground truth probed against the real lease layer 2026-12-07 (direct bun
    // execution over src/adapters/executors/lease-lock.ts). The SHIPPED roster
    // is all-lowercase, so every pairwise-disjoint pin above stays green under
    // a case-sensitivity regression — this battery closes that blind spot by
    // pinning the platform law itself. The mirror predicate is the lease
    // layer's own CASE_FOLD law (darwin APFS / win32 NTFS are case-insensitive
    // aliasing filesystems; linux is not), so these pins are lawful on every
    // platform and flip exactly when the folding behavior flips.
    const foldPlatform = process.platform === "darwin" || process.platform === "win32";
    // RE-PINNED 2026-12-13 (A16 crash-sled repair): pins (2) mint a REAL root.
    // The old "/tmp/..." literal named a directory that does not exist, and the
    // normalizer's existence-dependent ancestor fold (lease-lock.ts) walks
    // ABOVE a missing root — on darwin the fold lands under /private/tmp,
    // relative() escapes, and BOTH canonical-form pins fail-closed to "*",
    // hiding the case-folding law the pins exist to hold.

    // (1) Raw case-aliased pair: on a fold platform the two spellings alias one
    // physical file, so the raw predicate must report overlap — dropping the
    // comparison-time fold lets two leases hold the same file while passing
    // the pairwise-disjointness check (fail-open). On a case-sensitive
    // platform no aliasing exists and the raw verdict is honestly disjoint.
    expect(anyScopeOverlaps(["src/A.ts"], ["src/a.ts"])).toBe(foldPlatform);

    // Anti-vacuity twins for (1): a case-DISTINCT pair stays disjoint on every
    // platform (folding cannot merge different paths), and an equal-spelling
    // pair overlaps on every platform (the equality arm, fold-independent).
    expect(anyScopeOverlaps(["src/A.ts"], ["src/b.ts"])).toBe(false);
    expect(anyScopeOverlaps(["src/a.ts"], ["src/a.ts"])).toBe(true);

    // (2) Normalization is the canonical-form defense: on fold platforms both
    // spellings collapse to ONE stored entry (lowercase), so the runtime lease
    // layer aliases regardless of how a lane spelled its lease; on a
    // case-sensitive platform the canonical form preserves case verbatim.
    const caseFoldWs = mkdtempSync(join(tmpdir(), "a16-lease-casefold-ws-"));
    try {
      const normUpper = normalizeWriteScope(caseFoldWs, ["SRC/x.ts"]);
      const normLower = normalizeWriteScope(caseFoldWs, ["src/x.ts"]);
      expect(normUpper).toEqual(foldPlatform ? ["src/x.ts"] : ["SRC/x.ts"]);
      expect(normUpper).toEqual(normLower);
    } finally {
      rmSync(caseFoldWs, { recursive: true, force: true });
    }

    // (3) The mixed-case DIRECTORY alias: fold applies to every segment, not
    // only the final one — src/OTP/lib and src/otp/lib are the same tree on a
    // fold platform and must overlap raw.
    expect(anyScopeOverlaps(["src/OTP/lib"], ["src/otp/lib"])).toBe(foldPlatform);

    // (4) Boundary exactness (platform-INDEPENDENT): a shared non-boundary
    // prefix is not overlap — src/ab and src/abc are sibling entries that must
    // never serialize each other, while the true prefix src/ab over src/ab/c.ts
    // must. A naive startsWith without the "/" boundary fails the first arm.
    expect(anyScopeOverlaps(["src/ab"], ["src/abc"])).toBe(false);
    expect(anyScopeOverlaps(["src/ab"], ["src/ab/c.ts"])).toBe(true);
    expect(anyScopeOverlaps(["src/ab/c.ts"], ["src/ab"])).toBe(true);
  });

  test("buildWavePowlDocument wave gating defaults: phase A only on wave 1, explicit override wins, D always on", () => {
    // Default wave 2: Phase A dropped by the wave gate, Phase D on by default.
    const w2 = buildWavePowlDocument({ wave: 2, phaseBIds: ["A16"] });
    if (w2.powl.kind !== "partial_order") throw new Error("wave-2 root must be partial_order");
    expect(w2.powl.children.map((c) => c.id)).toEqual([
      "phase-b-midnight-workshop",
      "phase-d-krampus-audit"
    ]);
    expect(w2.powl.order).toEqual([["phase-b-midnight-workshop", "phase-d-krampus-audit"]]);
    expect(Object.keys(w2.executors).sort()).toEqual(["A16", "A18", "A19", "A20"]);

    // Default wave 1: Phase A in, no Phase B subset -> direct A -> D precedence.
    const w1 = buildWavePowlDocument({ wave: 1, phaseBIds: [] });
    if (w1.powl.kind !== "partial_order") throw new Error("wave-1 root must be partial_order");
    expect(w1.powl.children.map((c) => c.id)).toEqual([
      "phase-a-dusk-recon",
      "phase-d-krampus-audit"
    ]);
    expect(w1.powl.order).toEqual([["phase-a-dusk-recon", "phase-d-krampus-audit"]]);
    expect(Object.keys(w1.executors).sort()).toEqual([
      "A01",
      "A02",
      "A03",
      "A04",
      "A18",
      "A19",
      "A20"
    ]);

    // The wave gate is a default, not a hard gate: explicit includePhaseA wins.
    const forced = buildWavePowlDocument({ wave: 2, includePhaseA: true, phaseBIds: ["A16"] });
    if (forced.powl.kind !== "partial_order") throw new Error("forced root must be partial_order");
    expect(forced.powl.children.map((c) => c.id)).toEqual([
      "phase-a-dusk-recon",
      "phase-b-midnight-workshop",
      "phase-d-krampus-audit"
    ]);
    expect(forced.powl.order).toEqual([
      ["phase-a-dusk-recon", "phase-b-midnight-workshop"],
      ["phase-b-midnight-workshop", "phase-d-krampus-audit"]
    ]);
  });

  test("ALL 20 roster entries are pairwise lease-disjoint (not only the 13 Phase B writers)", () => {
    // The Phase B pin above covers the 13 writers; this closes the WHOLE
    // roster: if a future roster edit ever attaches a writeScope to a recon
    // (A) or skeptic (D) lane — e.g. a copy-paste that also flips the phase
    // literal past the checker's per-phase gates — the data-side all-pairs
    // law refuses the overlap here independently. Empty scopes make the A/D
    // pairs trivially disjoint today; the pin exists so that invariant is
    // witnessed structurally, not assumed from the phase partition.
    for (let i = 0; i < AGENT_ROSTER.length; i += 1) {
      for (let j = i + 1; j < AGENT_ROSTER.length; j += 1) {
        const x = AGENT_ROSTER[i]!;
        const y = AGENT_ROSTER[j]!;
        expect(anyScopeOverlaps(x.writeScope, y.writeScope)).toBe(false);
      }
    }
  });

  test("no roster lease touches a generated projection: shipped roster clean, detector fires on mutation, checker gap witnessed", () => {
    // Autopoietic law (BELL 3): every prompt carries "NEVER edit
    // src/generated/*", and the repo's house rules make src/generated/ a
    // projection read-only to every lane — yet verifyRosterInvariants checks
    // count/type/phase/overlap only, never the projection prohibition. This
    // test IS that enforcement anchor: the same predicate must find the
    // shipped roster clean AND fire on mutated input (an admission gate that
    // cannot fire is decoration), and the checker-side gap is witnessed
    // honestly — refusal-side lives outside this lane's lease.
    const projectionLease = (p: string): boolean => p.startsWith("src/generated/");
    // Anti-vacuity: the detector fires on the real violation shape, stays
    // silent on the two near-miss families (sibling dirs, different root).
    expect(projectionLease("src/generated/loop.ts")).toBe(true);
    expect(projectionLease("src/generated/zod/receipt.ts")).toBe(true);
    expect(projectionLease("src/generator/x.ts")).toBe(false);
    expect(projectionLease("src/gen/loop.ts")).toBe(false);
    expect(projectionLease("test/generated-helper.test.ts")).toBe(false);

    for (const a of AGENT_ROSTER) {
      for (const p of a.writeScope) {
        expect(projectionLease(p)).toBe(false);
      }
    }

    // Hole witness (measured today, direct execution): a writer poaching a
    // projection file trips NO checker gate — verifyRosterInvariants admits
    // the roster below. Recorded so the refusal-side lane closes the checker,
    // never so the hole is blessed.
    const projectionPoacher = AGENT_ROSTER.map((a) =>
      a.id === "A05" ? { ...a, writeScope: [...a.writeScope, "src/generated/loop.ts"] } : a
    );
    expect(() => verifyRosterInvariants(projectionPoacher)).not.toThrow();
  });

  test("lane-vs-coordinator write partition: script, workflow artifact, and out/ ledger are coordinator-exclusive", () => {
    // The coordinator writes three artifacts every wave — its own source
    // (scripts/run-operation-0xdec25.ts), the emitted workflow JSON, and the
    // out/operation-0xdec25/ ledger tree — while lanes write only their
    // chimneys. A lane leasing any of the three would co-write
    // coordinator-owned state mid-run: the orchestrator could be rewritten by
    // the fleet it orchestrates, the pinned artifact forked against the emit
    // site, or the sovereign ledger spliced by a judged lane. No checker gate
    // refuses that today; this pin does, roster-wide, with the same
    // fire-on-mutation anti-vacuity as the projection law above.
    const workflowRel = relative(REPO_ROOT, WORKFLOW_PATH);
    expect(workflowRel).toBe("workflows/operation-0xdec25-north-pole-20-agents.json");
    const coordinatorOwned = (p: string): string | null => {
      if (p === "scripts/run-operation-0xdec25.ts") return "script";
      if (p === workflowRel) return "workflow";
      if (p.startsWith("out/operation-0xdec25/")) return "ledger";
      return null;
    };
    // Anti-vacuity: every owner class fires on its exact violation shape and
    // stays silent on the near-miss families (sibling files, sibling dirs).
    expect(coordinatorOwned("scripts/run-operation-0xdec25.ts")).toBe("script");
    expect(coordinatorOwned("workflows/operation-0xdec25-north-pole-20-agents.json")).toBe("workflow");
    expect(coordinatorOwned("out/operation-0xdec25/sovereign-ledger.json")).toBe("ledger");
    expect(coordinatorOwned("out/operation-0xdec25/wave-1/phase-c.json")).toBe("ledger");
    expect(coordinatorOwned("src/run-operation-0xdec25.ts")).toBe(null);
    expect(coordinatorOwned("scripts/gen-ocel.ts")).toBe(null);
    expect(coordinatorOwned("workflows/other-operation.json")).toBe(null);
    expect(coordinatorOwned("out/other-operation/sovereign-ledger.json")).toBe(null);

    for (const a of AGENT_ROSTER) {
      for (const p of a.writeScope) {
        expect(coordinatorOwned(p)).toBe(null);
      }
    }

    // Hole witness (measured today, direct execution): leasing the
    // coordinator's own source trips NO checker gate either — recorded for
    // the refusal-side lane, never blessed.
    const scriptPoacher = AGENT_ROSTER.map((a) =>
      a.id === "A12" ? { ...a, writeScope: [...a.writeScope, "scripts/run-operation-0xdec25.ts"] } : a
    );
    expect(() => verifyRosterInvariants(scriptPoacher)).not.toThrow();
  });

  test("parser decoration battery (probed live): key-case games fail closed, whitespace decoration parses truthfully, empty agent_type stays absent", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) — no behavior below is
    // asserted from reading alone.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "decoration independence probed live"',
        'blind_spot_checked = "case, spacing, and prose surfaces pinned"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // Uppercase keys: block qualification is case-sensitive (a block whose key
    // lines are LANE_ID/GIFT_STATUS is not a candidate at all), so a key-case
    // rewrite cannot smuggle a receipt past the exact-key admission gate — it
    // fails closed as a missing block, lane UNKNOWN.
    const upperKeys = parseAgentTomlReceipt("```toml\n" + lines((l) => l.toUpperCase()) + "\n```");
    expect(upperKeys.ok).toBe(false);
    expect(upperKeys.lane_id).toBe("UNKNOWN");
    expect(upperKeys.gift_status).toBe("COAL_REFUSAL");
    expect(upperKeys.reason).toBe("missing TOML receipt block with lane_id and gift_status");

    // Extra whitespace between '=' and the value is decoration: the kv layer
    // trims both sides, so the doubled-space form parses identically — values
    // stay byte-equal to the canonical single-space receipt.
    const dblSpace = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => l.replace(/ = /, " =  ")) + "\n```"
    );
    expect(dblSpace.ok).toBe(true);
    expect(dblSpace.lane_id).toBe("A16");
    expect(dblSpace.gift_status).toBe("NICE_SEAL");
    expect(dblSpace.verification_cmd_rc).toBe(0);
    expect(dblSpace.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // Key side: wide spacing around '=' on the identity line obeys the same
    // decoration law — the key is trimmed, the value unquoted, identity exact.
    const wideKey = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("lane_id") ? `lane_id   =   "A16"` : l)) + "\n```"
    );
    expect(wideKey.ok).toBe(true);
    expect(wideKey.lane_id).toBe("A16");

    // '[ ]' with inner whitespace is the lawful empty array: a zero lease
    // parses as zero claims, never as a fabricated wildcard path.
    const spacedEmptyArray = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("leased_paths") ? "leased_paths = [ ]" : l)) + "\n```"
    );
    expect(spacedEmptyArray.ok).toBe(true);
    expect(spacedEmptyArray.leased_paths).toEqual([]);

    // An empty agent_type VALUE is the absent field, not an empty identity:
    // the optional key never fabricates a "" identity — identical shape to a
    // receipt that omits the key entirely.
    const emptyAgentType = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("agent_type") ? 'agent_type = ""' : l)) + "\n```"
    );
    expect(emptyAgentType.ok).toBe(true);
    expect(emptyAgentType.lane_id).toBe("A16");
    expect(emptyAgentType.agent_type).toBeUndefined();

    // Prose interleaved between unfenced key lines does not split the block:
    // the fallback is key-line-driven inside a block, so a retry log with
    // commentary between keys still parses as one receipt.
    const interleaved = lines().split("\n");
    const proseTail = parseAgentTomlReceipt(
      `telemetry:\n${interleaved[0]}\nprose note between keys\n${interleaved.slice(1).join("\n")}`
    );
    expect(proseTail.ok).toBe(true);
    expect(proseTail.lane_id).toBe("A16");
    expect(proseTail.gift_status).toBe("NICE_SEAL");
  });

  test("A16 crash-sled transport battery 2 (probed live): quoted hash survives comment-strip, glued closing fence admits by non-greedy grammar, non-candidate block skipped, prose-wrapped receipt survives", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) — nothing below is
    // asserted from reading alone.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "transport grammar pinned at both fence edges"',
        'blind_spot_checked = "comment strip, fence glue, candidate skip, prose wrap"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");

    // (1) '#' inside a quoted VALUE is content, not a comment: the stripper
    // tracks quote state before cutting, so an invariant naming a build hash
    // or a shell comment parses byte-equal. A stripper that cuts at the first
    // '#' would corrupt the evidence field of every such receipt while the
    // receipt still admits — a silently falsified homomorphic_invariant.
    const hashInValue = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) =>
          l.startsWith("homomorphic_invariant")
            ? 'homomorphic_invariant = "gen hash #1 == gen hash #2 (after #regen)"'
            : l
        ) +
        "\n```"
    );
    expect(hashInValue.ok).toBe(true);
    expect(hashInValue.homomorphic_invariant).toBe("gen hash #1 == gen hash #2 (after #regen)");

    // Fail-closed contrast: the SAME '#' at the OPEN of an UNQUOTED value is a
    // real comment — the tail is cut and the bare value refuses as malformed.
    const bareHashComment = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("homomorphic_invariant") ? "homomorphic_invariant = #regen-lost" : l)) +
        "\n```"
    );
    expect(bareHashComment.ok).toBe(false);
    expect(bareHashComment.gift_status).toBe("COAL_REFUSAL");
    expect(bareHashComment.reason).toBe("malformed TOML receipt field values");

    // (2) The closing fence GLUED to the gift_status line admits: the fenced
    // extractor is non-greedy, so the glue point IS the closing fence and the
    // quoted value before it is already clean. The opening-fence mirror
    // (same-line decoration) refuses — the asymmetry is the fence grammar
    // itself, not an admission hole. Pin it so a greedy rewrite (which would
    // swallow the next block's evidence into this one) is caught.
    const gluedClose = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("gift_status") ? 'gift_status = "NICE_SEAL"```' : l))
    );
    expect(gluedClose.ok).toBe(true);
    expect(gluedClose.lane_id).toBe("A16");
    expect(gluedClose.gift_status).toBe("NICE_SEAL");

    // (3) A fenced block carrying lane_id but no gift_status is NOT a
    // candidate: qualification runs before last-wins, so an incomplete prefix
    // receipt cannot shadow a complete one that follows it in the same log.
    const skippedPrefix = parseAgentTomlReceipt(
      '```toml\nlane_id = "A16"\nverification_cmd_rc = 0\n```\n' +
        "retry log prose between attempts\n" +
        "```toml\n" +
        lines() +
        "\n```"
    );
    expect(skippedPrefix.ok).toBe(true);
    expect(skippedPrefix.gift_status).toBe("NICE_SEAL");
    expect(skippedPrefix.verification_cmd_rc).toBe(0);

    // Fail-closed contrast: the same incomplete block ALONE refuses as a
    // missing block — the skip is candidate selection, never admission.
    const prefixAlone = parseAgentTomlReceipt(
      '```toml\nlane_id = "A16"\nverification_cmd_rc = 0\n```'
    );
    expect(prefixAlone.ok).toBe(false);
    expect(prefixAlone.lane_id).toBe("UNKNOWN");
    expect(prefixAlone.reason).toBe("missing TOML receipt block with lane_id and gift_status");

    // (4) A receipt wrapped inside an outer ```text fence (agent logs the
    // receipt inside a prose code fence) still admits: the outer block is a
    // non-candidate, the inner toml fence is the candidate. An extractor that
    // only ever inspected the FIRST fence of a log would strand every
    // wrapped receipt as missing — a transport loss masquerading as refusal.
    const proseWrapped = parseAgentTomlReceipt(
      "```text\nkrampus audit trail, wave 3\nnothing to admit above\n" +
        "```toml\n" +
        lines() +
        "\n```\ntrail ends\n```"
    );
    expect(proseWrapped.ok).toBe(true);
    expect(proseWrapped.lane_id).toBe("A16");
    expect(proseWrapped.gift_status).toBe("NICE_SEAL");
    expect(proseWrapped.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // (5) A LATER code fence echoing key-shaped lines (gate output pasted into
    // the same log) must not veto the earlier real receipt: non-greedy
    // extraction closes the receipt block at its own fence, and the trailing
    // block is discarded as a non-candidate. A greedy extractor would merge
    // the echoed COAL line over the real gift_status and refuse a valid
    // receipt — a transport corruption flipping admission.
    const trailingNoiseFence = parseAgentTomlReceipt(
      "```toml\n" +
        lines() +
        "\n```\nwave log tail:\n```sh\n# phase-c tail\n[phase-c] rc=0\n" +
        'gift_status = "COAL_REFUSAL" # echoed gate line, not a receipt\n```\n'
    );
    expect(trailingNoiseFence.ok).toBe(true);
    expect(trailingNoiseFence.gift_status).toBe("NICE_SEAL");
    expect(trailingNoiseFence.verification_cmd_rc).toBe(0);

    // (6) Two complete candidate receipts in one log: LAST wins. A retry after
    // a coal receipt re-admits on the resubmission; a first-block-wins
    // regression would freeze a repaired lane on its stale coal forever.
    const coalBlock = lines()
      .split("\n")
      .map((l) => (l.startsWith("gift_status") ? 'gift_status = "COAL_REFUSAL"' : l))
      .join("\n");
    const twoCandidates = parseAgentTomlReceipt(
      "```toml\n" + coalBlock + "\n```\nresubmitted after repair:\n```toml\n" + lines() + "\n```"
    );
    expect(twoCandidates.ok).toBe(true);
    expect(twoCandidates.gift_status).toBe("NICE_SEAL");
    expect(twoCandidates.lane_id).toBe("A16");

    // Fail-closed contrast of (6): the SAME pair reversed — nice first, coal
    // resubmission last — must refuse. Last-wins cuts both ways.
    const niceThenCoal = parseAgentTomlReceipt(
      "```toml\n" + lines() + "\n```\nregression re-report:\n```toml\n" + coalBlock + "\n```"
    );
    expect(niceThenCoal.ok).toBe(false);
    expect(niceThenCoal.gift_status).toBe("COAL_REFUSAL");
  });

  test("leased falsifier files are themselves free of mock APIs, vacuous assertions, and skip gates", () => {
    // Scan subjects ARE the A16 roster lease — never a duplicated literal that
    // can drift away from the boundary this lane actually owns. The explicit
    // pin below stays so roster-side lease drift is caught at the exact file
    // granularity, while `leased` guarantees the scan covers the whole lease.
    const a16Lane = AGENT_ROSTER.find((a) => a.id === "A16");
    expect(a16Lane).toBeTruthy();
    const leased = [...a16Lane!.writeScope].sort();
    expect(leased).toEqual([
      "test/autonomic-swarm-orchestrator.test.ts",
      "test/operation-0xdec25-cybernetics.test.ts",
      "test/powl-ocel-orchestrator.test.ts",
      "test/zcode-executor-fixes.test.ts"
    ]);

    // Each token is written self-avoiding (one bracketed character) so this
    // meta-scan cannot match its own pattern literal in the source below.
    const mockApi =
      /jest\.[f]n|vi\.[f]n|mock[a]ll|spy[O]n|sin[o]n|\.mockImplementatio[n]|\.mockReturnValu[e]|\.[m]ock\(|mock\.[m]odule\(/;
    // Framework functional-mock surface: an import binding of the mock/spy
    // family from any test module — the method-style regex above never sees it.
    const mockImport = /import\s*\{[^}]*\b(moc[k]|sp[y]On)\b[^}]*\}\s*from\s*["'][^"']*test["']/;
    // Vacuous families: literal self-comparison over booleans, numbers, and
    // strings AND the same-identifier form expect(v).toBe(w) where v and w are
    // the same binding — true for any single value, zero falsification.
    // Whitespace-tolerant subject/argument wrapping (wave-11 rider, A16,
    // 2026-12-07): a line-broken same-identifier form evaded the line-shaped
    // detector for free — same zero information, spelled across two lines.
    // Wave-12 closure (A16, 2026-12-07): the wave-11 tolerance stopped AT the
    // dot — `expect(v).<newline>toBe(v)` still evaded because `\s*` sat only
    // on the left of `\.`. The gap is closed on the right of the dot, and the
    // same gap is closed across the whole literal-subject family below.
    const vacuous =
      /expect\(\s*(true|false|[A-Za-z_]\w*|\d+|"[^"]*"|'[^']*')\s*\)\s*\.\s*to(?:Be|[E]qual|Strict[E]qual)\(\s*\1\s*\)/;
    // Literal-input boolean-method family: a boolean literal fed through the
    // fluent helper asserts the literal against itself — same zero-information
    // shape as toBe(self), just spelled so the plain toBe regex never sees it.
    const vacuousBool =
      /expect\(\s*(true|false)\s*\)\s*\.\s*toBe(Tru[e]|Fals[e])\(\)/;
    // Literal-subject ordering family: expect(<literal>).toBeGreaterThan(<literal>)
    // is decidable at author time and asserts nothing about any subject — the same
    // zero-information shape as toBe(self), spelled through an ordering helper.
    const vacuousCompare =
      /expect\(\s*(-?\d+|true|false|"[^"]*"|'[^']*'|`[^`]*`)\s*\)\s*\.\s*toBe(GreaterTha[n]|LessTha[n]|GreaterThanOrEqua[l]|LessThanOrEqua[l])\(/;
    // Wave-22 audit closure (A16, 2026-12-09): the SAME-IDENTIFIER ordering
    // family. vacuousCompare reads literal subjects only, but an identifier
    // subject compared against itself is equally decidable at author time:
    // the non-strict ordering helpers applied to one binding in both subject
    // and argument position are always true, the strict forms always false,
    // and the tolerance helper always true — zero information about any
    // subject, and exactly the shape a flake-silencer produces by rewriting a
    // real bound into self-comparison while the density floors keep counting
    // the filler. The dangerous orientation is the always-true one; the
    // always-false strict forms are pinned too (a falsifier that can never
    // pass is a broken clock). No lawful same-identifier ordering use existed
    // in the lease at admission time (rg probe 2026-12-09 over all four
    // leased files: zero hits). Wave-25 wiring (A16, same day): this prose
    // originally spelled the family verbatim and self-matched the scan the
    // moment the detector was wired into the battery — rewritten shape-free
    // per this file's standing discipline (the wave-8/9/12 precedent). The
    // trailing [),] class admits the tolerance helper's optional precision
    // argument without letting the backreference skip a first argument that
    // differs.
    const vacuousCompareId =
      /expect\(\s*([A-Za-z_]\w*)\s*\)\s*\.\s*toBe(GreaterTha[n]|LessTha[n]|GreaterThanOrEqua[l]|LessThanOrEqua[l]|CloseT[o])\(\s*\1\s*[),]/;
    // Wave-8 rider (A16, 2026-12-07): bun's conditional test-gating helper
    // (the `test` dot if/skipIf family) is a skip gate (the whole body is
    // gated on an arbitrary runtime condition), and the `failing` polarity
    // modifier inverts pass outright — a lane that moves its falsifiers into
    // such blocks "passes" while asserting nothing real. Both join the gate;
    // zero lawful uses existed in the lease at admission time. Wave-9 witness
    // (A16, same day): the gate fired live against this file — the rider's
    // own prose spelled the paren form verbatim and self-matched at the scan
    // (line 3536), proving the gate catches even its author's comments; the
    // prose is now shape-free per this file's standing discipline.
    const skipGate = /\.(skip|only|todo|skipIf|failing|if)\(/;
    // Alternative test-declaration spelling (wave-11 rider, A16, 2026-12-07):
    // every density floor and the empty-body gate count the bun:test test(
    // spelling — renaming a gutted falsifier to the jest/vitest alternative
    // declaration spelling would silence all of them at once. Zero lawful
    // uses of that spelling existed in the lease at admission time (rg
    // census 2026-12-07); the quote-anchored form keeps prose mentions of
    // the bare word inert. Wave-12 witness (A16, same day): this prose
    // originally spelled the alternative name inside backticks — a quote
    // class character — and self-matched the scan the moment the dot-gap
    // repair unblocked the battery at 3406; the prose is shape-free now.
    const itEvasion = /\bit\(\s*["'`]/;
    // Wave-86 rider (A16, coordinator repair ticket "Autonomous HITL-free
    // foundry transition: A16", audit pass 2026-12-18): the polarity-prefixed
    // skip/focus twins of that alternative declaration family — the gutting
    // evasion with the polarity built into the name. The single-character
    // prefix carries neither a dot (so the dot-anchored gate above never sees
    // it) nor a word boundary against the stem (so the declaration-spelling
    // gate above never sees it either): a falsifier renamed into one of these
    // four spellings is skipped or focused silently while asserting nothing.
    // Zero lawful uses existed in the lease at admission time (probe census
    // 2026-12-18 over all four subjects with this exact pattern: zero hits,
    // and the pattern verified firing on all four spellings while refusing
    // the prefix-less boundary twins). Prose stays shape-free per this file's
    // standing discipline.
    const xfDecl = /\b(?:[x](?:it|describe|test)|[f]it)\s*\(\s*["'`]/;
    // Empty-body test family: a test whose arrow body asserts nothing is the
    // vacuous-assertion class at test granularity — file-level expect floors
    // cannot see one gutted test hiding among real ones. The dot-guard in the
    // prefix keeps bun:test's own `.test(` method calls (every anti-vacuity
    // sample below) outside the family; only a declared test with a bodyless
    // arrow fires. Sample strings below are broken with ${""} inside the
    // braces so the interpolated runtime value carries the real empty body
    // while this file's raw source never self-matches the gate.
    const emptyTestBody =
      /(?:^|[^.\w])test\(\s*["'`][^"'`]*["'`]\s*,\s*(?:async\s+)?\(\s*[A-Za-z, ]*\)\s*=>\s*\{\s*\}\s*\)/;
    // Silent error swallowing: a catch block with NO body discards the failure
    // signal entirely — the Hearth law's "zero silent error swallowing" spelled
    // as a scan. Commented catches (documented best-effort teardown) stay lawful.
    const emptyCatch = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
    // Promise-flavored sibling of emptyCatch: a promise-level catch whose
    // handler is an empty arrow body (or its undefined/null/void cousins)
    // swallows rejections the same way a bare empty catch block swallows
    // throws — the async form never touches the block detector above, so it
    // needs its own tripwire. These comments stay shape-free on purpose:
    // this file scans its own source, and a literal example in comment
    // prose would self-match the very gate that refuses it.
    const promiseSwallow = /\.catch\(\s*(?:\(\s*\)|[A-Za-z_]\w*)\s*=>\s*(?:\{\s*\}|undefined|null|void\s+0)\s*\)/;
    // Literal-subject truthiness family: expect(<literal>).toBeTruthy() /
    // toBeFalsy() — and the boolean-literal toBeTrue()/toBeFalse() spelling —
    // is decidable at author time and asserts nothing about any subject: the
    // same zero-information shape as toBe(self), spelled through the
    // truthiness helpers. The singleton-subject cousins (null/undefined
    // literals fed through the null/undefined methods in the last alternation
    // group of the detector below) close the same family. Comments in this
    // file stay shape-free on purpose: a literal example in prose would
    // self-match the very gate that refuses it. Computed subjects stay
    // lawful: the roster find-guard is a genuine null/refusal check over a
    // real lookup result.
    const vacuousTruthy =
      /expect\(\s*(true|false|null|undefined|-?\d+|"[^"]*"|'[^']*')\s*\)\s*\.\s*toBe(Tru[e]?thy|Fals[y]|Tru[e]|Fals[e]|Nul[l]|Undefined)\(\)/;
    // Literal-subject pattern-match family: expect(<literal>).toMatch(<x>) is
    // decidable at author time — the same zero-information shape, spelled
    // through the regex helper. Computed subjects stay lawful.
    const vacuousMatch =
      /expect\(\s*(-?\d+|true|false|"[^"]*"|'[^']*')\s*\)\s*\.\s*toMatch\(/;
    // Literal-subject type-assertion family: expect(<literal>).toBeString() /
    // toBeNumber() / toBeBoolean() is decidable at author time — the same
    // zero-information shape as the truthiness/compare cousins, spelled through
    // the type helpers, and filler of exactly this form inflates the density
    // floors below for free. Computed subjects stay lawful. Zero lawful literal
    // uses existed in the lease at admission time (rg census 2026-12-07).
    const vacuousType =
      /expect\(\s*(-?\d+|true|false|null|undefined|"[^"]*"|'[^']*')\s*\)\s*\.\s*toBe(String|Number|Boolean)\(\)/;
    // Wave-78 rider (A16, coordinator repair ticket "Autonomous HITL-free
    // foundry transition: A16", 2026-12-15): two literal-subject families of
    // the SAME author-time-decidable class as the helpers above.
    //   (1) The length-helper family: a literal array/string/number subject
    //       fed through the length helper is decidable at author time —
    //       asserting a literal's element count asserts nothing about any
    //       subject, and filler of this form inflates the density floors for
    //       free. Computed subjects stay lawful: every length pin in the
    //       lease at admission time binds a real collection (probe census
    //       2026-12-15 over all four subjects: zero literal-subject hits).
    //   (2) The bun-native spelling of the type-assertion family directly
    //       above: the chai-style spellings are gated, but the runtime's own
    //       type helper with a literal subject escaped every family on the
    //       books — the identical zero-information shape spelled in the other
    //       dialect. Subject class mirrors the type family above exactly.
    // Both comments stay shape-free on purpose: this file scans its own
    // source, and a verbatim example in prose would self-match the gate.
    const vacuousLength =
      /expect\(\s*(\[[^\]]*\]|-?\d+|"[^"]*"|'[^']*')\s*\)\s*\.\s*toHaveLengt[h]\(/;
    const vacuousTypeOf =
      /expect\(\s*(-?\d+|true|false|null|undefined|"[^"]*"|'[^']*')\s*\)\s*\.\s*toBeTypeO[f]\(/;
    // Member-chain self-comparison family (wave-30 rider, A16, 2026-12-09):
    // the plain vacuous detector above reads BARE identifiers and literals as
    // subjects, so the same author-time-decidable zero-information shape
    // spelled through a property/bracket chain on BOTH sides evaded it —
    // asserting a chain equals itself is true for any reachable state (or a
    // broken clock under a side-effecting getter), zero falsification either
    // way. The chain class is identifier + one-or-more property accesses or
    // numeric/string-bracket indexing; the backreference pins subject and
    // argument to the SAME chain text, so lawful cross-entity twins (the six
    // chain-vs-chain comparisons this lease carried at admission time, every
    // one comparing two DIFFERENT objects) stay silent. Zero lawful
    // same-chain uses existed in the lease at admission time (rg + dry-run
    // probe 2026-12-09 over all four leased files: zero hits).
    const vacuousMember =
      /expect\(\s*((?:[A-Za-z_$][\w$]*(?:\.\s*[A-Za-z_$][\w$]*|\[\s*(?:\d+|"[^"]*"|'[^']*')\s*\])+))\s*\)\s*\.\s*to(?:Be|[E]qual|Strict[E]qual)\(\s*\1\s*[),]/;
    // Same-entity boolean-comparison family (wave-30 rider, A16, same
    // session): an equality/inequality of a binding with ITSELF fed through a
    // literal-argument comparison helper is decidable at author time — the
    // identity orientations are always true, the crossed orientations always
    // false, both zero information about any subject. Identifier, number,
    // and boolean-literal operands in the same-entity form only; different
    // operands carry a real expected relationship and stay lawful. Zero hits
    // in the lease at admission time (same probe, RC=1 even for the looser
    // different-operand form).
    const vacuousBoolExpr =
      /expect\(\s*((?:[A-Za-z_$][\w$]*|-?\d+|true|false))\s*(?:===|==|!==|!=)\s*\1\s*\)\s*\.\s*toBe\(\s*(?:true|false)\s*\)/;

    // Anti-vacuity of THIS gate: every detector must fire on mutated input —
    // an admission gate whose firing is never witnessed is decoration. Samples
    // are broken at the exact matched characters so the source stays
    // self-avoiding under the very scan it proves.
    expect(mockApi.test(`const f = jest.${""}fn();`)).toBe(true);
    expect(mockApi.test(`vi.${""}fn(() => 1);`)).toBe(true);
    expect(mockApi.test(`sin${""}on.stub()`)).toBe(true);
    expect(mockImport.test(`import { m${""}ock } from "bun:test";`)).toBe(true);
    expect(mockImport.test(`import { describe, sp${""}yOn } from "vitest";`)).toBe(true);
    expect(vacuous.test(`expect(true).toBe(${""}true);`)).toBe(true);
    expect(vacuous.test(`expect(res).toBe(${""}res);`)).toBe(true);
    expect(vacuous.test(`expect(1).toBe(${""}1);`)).toBe(true);
    expect(vacuous.test(`expect("a").toBe(${""}"a");`)).toBe(true);
    // Whitespace-wrapped forms of the same families fire identically: the
    // detector reads content, not line shape (wave-11 rider). Escaped \n
    // below keeps this file's raw source free of a real firing instance.
    expect(vacuous.test(`expect(res).\n  toBe(res);`)).toBe(true);
    expect(vacuous.test(`expect(res).toBe(\n  res\n);`)).toBe(true);
    // Wave-12 dot-gap closure: whitespace BETWEEN the dot and the helper is
    // the same evasion spelled one character further right — every Equal/
    // StrictEqual spelling fires across the gap, while a dot-gap form with
    // two DIFFERENT identifiers stays lawful (the backreference still refuses).
    expect(vacuous.test(`expect(got).\n  to${""}Equal(got);`)).toBe(true);
    expect(vacuous.test(`expect(got).\n  to${""}StrictEqual(got);`)).toBe(true);
    expect(vacuous.test(`expect(res).\n  toBe(other);`)).toBe(false);
    expect(vacuousBool.test(`expect(\n  true\n).toBeTr${""}ue();`)).toBe(true);
    expect(vacuousTruthy.test(`expect(\n  0\n).toBeFa${""}lsy();`)).toBe(true);
    // Sibling literal-subject families fire across the identical dot-gap.
    expect(vacuousBool.test(`expect(true).\n  toBeTr${""}ue();`)).toBe(true);
    expect(vacuousBool.test(`expect(false).\n  toBeFa${""}lse();`)).toBe(true);
    expect(vacuousBool.test("expect(res.ok).\n  toBeTrue();")).toBe(false);
    expect(vacuousTruthy.test(`expect(0).\n  toBeFa${""}lsy();`)).toBe(true);
    expect(vacuousTruthy.test(`expect(null).\n  toBeN${""}ull();`)).toBe(true);
    expect(vacuousTruthy.test("expect(parsed.agent_type).\n  toBeUndefined();")).toBe(false);
    expect(vacuousBool.test(`expect(true).toBeTr${""}ue();`)).toBe(true);
    expect(vacuousBool.test(`expect(false).toBeFa${""}lse();`)).toBe(true);
    expect(skipGate.test(`test.${""}only("x", () => {})`)).toBe(true);
    expect(skipGate.test(`describe.${""}skip("y", () => {})`)).toBe(true);
    expect(skipGate.test(`test.sk${""}ipIf(cond, "z", () => {})`)).toBe(true);
    expect(skipGate.test(`describe.to${""}do("w", () => {})`)).toBe(true);
    // Wave-8 (A16): the bun-native gate spellings — polarity inversion and
    // condition-gating — must fire exactly like the classic skip/only family.
    expect(skipGate.test(`test.fa${""}iling("f", () => { expect(1).toBe(2); })`)).toBe(true);
    expect(skipGate.test(`describe.fa${""}iling("g", () => {})`)).toBe(true);
    expect(skipGate.test(`test.i${""}f(env.LAUNCH_ON_SUNDAY, "h", () => {})`)).toBe(true);
    expect(skipGate.test(`describe.i${""}f(false, "i", () => {})`)).toBe(true);
    // Suffix-anchored, not substring: a `.gif(`-shaped method name carries no
    // dot immediately before `if` and stays lawful.
    expect(skipGate.test("bitmap.gif(t)")).toBe(false);
    // emptyTestBody fires on bodyless test arrows (sync, async, done-callback)
    // and stays silent on a real body and on bun:test's dotted `.test(` method.
    expect(emptyTestBody.test(`test("x", () => {${""}});`)).toBe(true);
    expect(emptyTestBody.test(`test("x", async () => {${""}});`)).toBe(true);
    expect(emptyTestBody.test(`test("x", (done) => {${""}});`)).toBe(true);
    expect(
      emptyTestBody.test(["test(\"x\", () => {", " expect(1).toBe(2);", " });"].join(""))
    ).toBe(false);
    expect(emptyTestBody.test("expect(skipGate.test(/x/)).toBe(false);")).toBe(false);
    expect(emptyCatch.test(`try { f(); } catch ${""} {}`)).toBe(true);
    expect(emptyCatch.test(`try { f(); } catch (e) ${""} {}`)).toBe(true);
    expect(emptyCatch.test(`try { f(); } catch (err) ${""} {\n}`)).toBe(true);
    expect(emptyCatch.test("try { f(); } catch (e) { sink.push(e); }")).toBe(false);
    expect(emptyCatch.test("try { f(); } catch {\n      // ignore\n    }")).toBe(false);
    // promiseSwallow fires on the rejection-swallowing family, refuses handlers
    // that record the error or pass it to a named handler.
    expect(promiseSwallow.test(`p.ca${""}tch(() => {})`)).toBe(true);
    expect(promiseSwallow.test(`p.ca${""}tch(() => {${""}})`)).toBe(true);
    expect(promiseSwallow.test(`p.ca${""}tch(() => undefined)`)).toBe(true);
    expect(promiseSwallow.test(`p.ca${""}tch(() => null)`)).toBe(true);
    expect(promiseSwallow.test(`p.ca${""}tch(e => void 0)`)).toBe(true);
    expect(promiseSwallow.test("p.catch((e) => sink.push(e));")).toBe(false);
    expect(promiseSwallow.test("p.catch(recordTransportFailure);")).toBe(false);
    expect(promiseSwallow.test("p.catch(async (e) => { await log(e); });")).toBe(false);
    expect(mockApi.test(`jest.${""}mock("node:fs")`)).toBe(true);
    expect(mockApi.test(`mock.${""}module("x", { read: () => 1 })`)).toBe(true);
    expect(vacuous.test(`expect(got).to${""}Equal(got);`)).toBe(true);
    expect(vacuous.test(`expect(got).to${""}StrictEqual(got);`)).toBe(true);
    expect(vacuousCompare.test(`expect(1).toBeGreaterTh${""}an(0);`)).toBe(true);
    expect(vacuousCompare.test(`expect(5).toBeLess${""}Than(3);`)).toBe(true);
    expect(vacuousCompare.test(`expect(1).\n  toBeGreaterTh${""}an(0);`)).toBe(true);
    expect(vacuousCompare.test("expect(peak).\n  toBeGreaterThanOrEqual(10);")).toBe(false);
    // vacuousTruthy fires on literal-subject truthiness in every encoding of
    // the family (boolean/number/string subjects, both method spellings) and
    // stays silent on computed subjects — the null-guard form every leased
    // file lawfully uses.
    expect(vacuousTruthy.test(`expect(true).toBeTr${""}uthy();`)).toBe(true);
    expect(vacuousTruthy.test(`expect(1).toBeTr${""}uthy();`)).toBe(true);
    expect(vacuousTruthy.test(`expect("x").toBeTr${""}uthy();`)).toBe(true);
    expect(vacuousTruthy.test(`expect(0).toBeFa${""}lsy();`)).toBe(true);
    expect(vacuousTruthy.test(`expect(false).toBeFa${""}lsy();`)).toBe(true);
    expect(vacuousTruthy.test(`expect(true).toBeTr${""}ue();`)).toBe(true);
    expect(vacuousTruthy.test(`expect(1).toBeFa${""}lsy();`)).toBe(true);
    // null/undefined singleton-subject cousins of the truthiness family.
    expect(vacuousTruthy.test(`expect(null).toBeN${""}ull();`)).toBe(true);
    expect(vacuousTruthy.test(`expect(undefined).toBeUnd${""}efined();`)).toBe(true);
    expect(vacuousTruthy.test(`expect("x").toBeN${""}ull();`)).toBe(true);
    // vacuousMatch fires on literal-subject pattern matching, refuses computed
    // subjects — the form every lawful source scan in this file uses.
    expect(vacuousMatch.test(`expect("abc").toM${""}atch(/b/);`)).toBe(true);
    expect(vacuousMatch.test(`expect('a').toM${""}atch('a');`)).toBe(true);
    expect(vacuousMatch.test(`expect(1).toM${""}atch(/1/);`)).toBe(true);
    expect(vacuousMatch.test(`expect("abc").\n  toM${""}atch(/b/);`)).toBe(true);
    expect(vacuousMatch.test("expect(src).toMatch(/b/);")).toBe(false);
    expect(vacuousMatch.test("expect(scriptSource).\n  toMatch(/pattern/);")).toBe(false);
    // vacuousType fires on literal-subject type assertions in every encoding
    // (string/number/boolean subjects × all three helpers) and stays silent on
    // computed subjects — the census's own computed lookups stay lawful.
    expect(vacuousType.test(`expect("x").toBeSt${""}ring();`)).toBe(true);
    expect(vacuousType.test(`expect(1).toBeN${""}umber();`)).toBe(true);
    expect(vacuousType.test(`expect(false).toBeB${""}oolean();`)).toBe(true);
    expect(vacuousType.test(`expect(null).toBeB${""}oolean();`)).toBe(true);
    expect(vacuousType.test(`expect("x").\n  toBeSt${""}ring();`)).toBe(true);
    expect(vacuousType.test("expect(lane.id).toBeString();")).toBe(false);
    expect(vacuousType.test("expect(run.replay.fitness).\n  toBeNumber();")).toBe(false);
    // vacuousLength fires on literal-subject length pinning in every encoding
    // (empty array, populated array, string, number, dot-gap wrap) and stays
    // silent on computed subjects — the collection pins every lawful lease
    // file binds.
    expect(vacuousLength.test(`expect([]).toHaveL${""}ength(0);`)).toBe(true);
    expect(vacuousLength.test(`expect([1, 2]).toHaveL${""}ength(2);`)).toBe(true);
    expect(vacuousLength.test(`expect("ab").toHaveL${""}ength(2);`)).toBe(true);
    expect(vacuousLength.test(`expect([]).\n  toHaveL${""}ength(0);`)).toBe(true);
    expect(vacuousLength.test("expect(events).toHaveLength(4);")).toBe(false);
    expect(vacuousLength.test("expect(res.leases).toHaveLength(0);")).toBe(false);
    // vacuousTypeOf fires on the bun-native type-assertion spelling for every
    // literal-subject encoding (string/number/boolean/null subjects, dot-gap)
    // and stays silent on computed subjects — the dialect twin of the
    // vacuousType family above.
    expect(vacuousTypeOf.test(`expect("x").toBeType${""}Of("string");`)).toBe(true);
    expect(vacuousTypeOf.test(`expect(1).toBeType${""}Of("number");`)).toBe(true);
    expect(vacuousTypeOf.test(`expect(false).toBeType${""}Of("boolean");`)).toBe(true);
    expect(vacuousTypeOf.test(`expect(null).toBeType${""}Of("null");`)).toBe(true);
    expect(vacuousTypeOf.test(`expect(1).\n  toBeType${""}Of("number");`)).toBe(true);
    expect(vacuousTypeOf.test(`expect(run.replay.fitness).toBeTypeOf("number");`)).toBe(false);
    // vacuousMember fires on the member-chain self-comparison family in every
    // spelling (property chains, bracket indexing, dot-gap wraps, both Equal
    // helpers) and stays silent on exactly the shapes this lease lawfully
    // carries: foreign/sibling chains, plain bare-identifier twins (the plain
    // detector's job), cross-entity field comparisons, and computed subjects
    // under helpers outside the value-equality family.
    expect(vacuousMember.test(`expect(state.${""}n).toBe(state.n);`)).toBe(true);
    expect(vacuousMember.test(`expect(res.${""}ok).toEqual(res.ok);`)).toBe(true);
    expect(vacuousMember.test(`expect(a.${""}b.c).toBe(a.b.c);`)).toBe(true);
    expect(vacuousMember.test(`expect(arr[${""}0]).toBe(arr[0]);`)).toBe(true);
    expect(vacuousMember.test(`expect(m[${""}"k"]).toBe(m["k"]);`)).toBe(true);
    expect(vacuousMember.test(`expect(state.n).\n  to${""}Be(state.n);`)).toBe(true);
    expect(vacuousMember.test(`expect(g.${""}h).toStrictEqual(g.h);`)).toBe(true);
    expect(vacuousMember.test(`expect(state.${""}n).toBe(other.n);`)).toBe(false);
    expect(vacuousMember.test(`expect(state.${""}n).toBe(state.m);`)).toBe(false);
    expect(vacuousMember.test(`expect(arr[${""}0]).toBe(arr[1]);`)).toBe(false);
    expect(vacuousMember.test(`expect(a.${""}b).toBe(a.b.c);`)).toBe(false);
    expect(vacuousMember.test(`expect(got).to${""}Equal(got);`)).toBe(false);
    expect(vacuousMember.test("expect(a16Act.fileScope).toEqual(a16.writeScope);")).toBe(false);
    expect(vacuousMember.test(`expect(parsed.agent_type).\n  toBe${""}Undefined();`)).toBe(false);
    // vacuousBoolExpr fires on the same-entity boolean-comparison family in
    // every orientation (identity always-true, crossed always-false, literal
    // operands, dot-gap) and stays silent on different operands (a real
    // expected relationship), literal-vs-boolean operands, and helpers
    // outside the comparison family.
    expect(vacuousBoolExpr.test(`expect(a === ${""}a).toBe(true);`)).toBe(true);
    expect(vacuousBoolExpr.test(`expect(count !== ${""}count).toBe(false);`)).toBe(true);
    expect(vacuousBoolExpr.test(`expect(1 == ${""}1).toBe(true);`)).toBe(true);
    expect(vacuousBoolExpr.test(`expect(a === a).\n  to${""}Be(true);`)).toBe(true);
    expect(vacuousBoolExpr.test(`expect(a === ${""}b).toBe(true);`)).toBe(false);
    expect(vacuousBoolExpr.test(`expect(ok === ${""}false).toBe(true);`)).toBe(false);
    expect(vacuousBoolExpr.test(`expect(a === ${""}a).toBeTruthy();`)).toBe(false);
    expect(vacuousTruthy.test("expect(a16).toBeTruthy();")).toBe(false);
    expect(vacuousTruthy.test("expect(res.ok).toBeTruthy();")).toBe(false);
    expect(vacuousTruthy.test("expect(lane.verifyCmd).toBeTruthy();")).toBe(false);
    expect(vacuousTruthy.test("expect(parsed.agent_type).toBeUndefined();")).toBe(false);
    // Lawful forms must pass every detector: strictness refuses encodings,
    // never the truthful forms every leased file is required to use.
    expect(mockImport.test('import { describe, expect, test } from "bun:test";')).toBe(false);
    expect(mockApi.test('catalog.mocked("x")')).toBe(false);
    expect(mockApi.test("state.mock.modules")).toBe(false);
    expect(vacuous.test("expect(ok).toBe(false);")).toBe(false);
    expect(vacuous.test("expect(replay.fitness).toBe(1);")).toBe(false);
    expect(vacuous.test("expect(count).toBe(2);")).toBe(false);
    expect(vacuous.test("expect(executorIds).toEqual(rosterIds);")).toBe(false);
    expect(vacuousCompare.test("expect(peak).toBeGreaterThanOrEqual(10);")).toBe(false);
    expect(vacuousCompare.test("expect(elapsedMs).toBeLessThan(12);")).toBe(false);
    // vacuousCompareId (wave-22 definition, wave-25 wiring) fires on the
    // same-identifier ordering family in every helper spelling — including
    // across the dot-gap — and stays silent when the argument is a genuinely
    // different binding, the lawful twin every real ordering use spells.
    expect(vacuousCompareId.test(`expect(got).toBeGreaterTh${""}an(got);`)).toBe(true);
    expect(vacuousCompareId.test(`expect(got).toBeLessTh${""}an(got);`)).toBe(true);
    expect(vacuousCompareId.test(`expect(got).toBeGreaterThanOrEqu${""}al(got);`)).toBe(true);
    expect(vacuousCompareId.test(`expect(got).toBeLessThanOrEqu${""}al(got);`)).toBe(true);
    expect(vacuousCompareId.test(`expect(got).toBeClose${""}To(got);`)).toBe(true);
    expect(vacuousCompareId.test(`expect(got).\n  toBeGreaterThanOrEqua${""}l(got);`)).toBe(true);
    expect(vacuousCompareId.test("expect(got).toBeGreaterThan(other);")).toBe(false);
    expect(vacuousCompareId.test("expect(peak).toBeGreaterThanOrEqual(10);")).toBe(false);
    expect(vacuousBool.test("expect(res.ok).toBeTrue();")).toBe(false);
    // The braces are broken with ${""} so this skipGate sample (whose runtime
    // value is still a plain bodyless test call) cannot self-match the
    // emptyTestBody gate when this file scans its own source.
    expect(skipGate.test(`test("z", () => {${""}});`)).toBe(false);
    // itEvasion fires on the alternative test-declaration spelling (any quote
    // kind) and stays inert on prose mentions without a quoted first
    // argument. Samples are broken with ${""} so this file's raw source never
    // self-matches the very gate it proves.
    expect(itEvasion.test(`i${""}t("gutted", () => {${""}});`)).toBe(true);
    expect(itEvasion.test(`i${""}t('gutted', async () => {})`)).toBe(true);
    expect(itEvasion.test(`i${""}t(\`gutted\`, (done) => {${""}})`)).toBe(true);
    expect(itEvasion.test("await submit(it);")).toBe(false);
    // xfDecl fires on every polarity-prefixed declaration spelling (all four
    // names, every quote kind, the paren-gap wrap) and stays silent on the
    // lawful twins: a word that merely CONTAINS the focused stem (no word
    // boundary — the prefix-less sibling holds the boundary) and a stem call
    // with no quoted first argument. Samples break the stem with ${""} so
    // this file's raw source never self-matches the gate or its sibling
    // declaration-spelling detector above.
    expect(xfDecl.test(`x${""}it${""}("gutted", () => {${""}});`)).toBe(true);
    expect(xfDecl.test(`f${""}it${""}('focused', async () => {${""}})`)).toBe(true);
    expect(xfDecl.test(`x${""}describe${""}("gutted", () => {${""}});`)).toBe(true);
    expect(xfDecl.test(`x${""}test${""}("gutted", () => {${""}});`)).toBe(true);
    expect(xfDecl.test(`x${""}it${""}(\`gutted\`, (done) => {${""}})`)).toBe(true);
    expect(xfDecl.test(`x${""}it ${""}(\n  "spaced", () => {${""}})`)).toBe(true);
    expect(xfDecl.test(`outfit("tailored");`)).toBe(false);
    expect(xfDecl.test(`fit (${""}x);`)).toBe(false);

    // Gutting-guard floors, PER FILE at the observed lawful minima: a
    // truncated or stubbed falsifier (a lone happy-path test, or zero
    // assertions) would satisfy every not.toMatch gate below for free —
    // absence of defects in a file that asserts nothing is not evidence. The
    // uniform 6/2 floor let a gutted cybernetics file keeping 6 expects pass,
    // so each leased file now pins its own assertion density (measured
    // 2026-12-06). Counts only rise when real tests are added; a drop means
    // tests were deleted or gutted and must be a conscious edit to this
    // tripwire, never silent drift. A leased file with no entry refuses.
    // Wave-6 correction (A16): the cybernetics expects floor previously read
    // 838 — a number no version of this file ever measured (HEAD: 220;
    // strengthened tree: 649). The gate fired live against the on-disk 649 —
    // that firing is this gate's anti-vacuity witness — and the floor now
    // carries the true observed minimum on this gate's own counting basis
    // (/\btest\(/g → 134, /expect\(/g → 654). The other three floors matched
    // disk byte-for-byte and are untouched.
    // Wave-6 rider (A16, same session): the powl floor silently went stale —
    // a prior wave strengthened test/powl-ocel-orchestrator.test.ts to 17/75
    // after this gate recorded 15/64, and the ≥-form stayed green, proving
    // the floor basis decays without re-measurement. Both drifted floors now
    // carry re-measured values: powl 15/64 → 17/75, cybernetics 133/649 →
    // 134/654 (the +1/+5 from the workflow single-sourcing falsifier added
    // that session). Swarm and executor-fixes re-measured unchanged.
    // Wave-7 rider (A16, 2026-12-06): cybernetics 134/654 → 140/721 — the
    // +6/+67 from the cohort-6 hole witnesses and the roster-bound runner
    // dispatch-literal falsifier added this session; all four floors
    // re-measured on this gate's counting basis in the same edit.
    // Wave-10 rider (A16, 2026-12-07): cybernetics 140/721 → 173/1116 — the
    // wave-8/9 cohort additions (skipGate rider, cap-boundary-free trajectory
    // battery, routing pins) plus this session's write-boundary battery and
    // Two-Pass cap-boundary battery; zcode-executor-fixes silently drifted
    // 2/6 → 4/35 unrecorded (child-process falsifiers landed by another
    // lane) and is re-pinned here; swarm and powl re-measured unchanged.
    // Wave-12 rider (A16, 2026-12-07): cybernetics 173/1116 → 195/1158 —
    // cohorts 11–16 (+22/+42) landed after wave-10 without a re-pin (the
    // same silent drift the wave-6 rider documented), and this session's
    // dot-gap closure adds +15 expects of detector anti-vacuity witnesses;
    // all four floors re-measured on this gate's counting basis in the same
    // edit — swarm 6/25, powl 17/75, executor-fixes 4/35 unchanged.
    // Wave-13 rider (A16, 2026-12-07): cybernetics 195/1158 → 196/1177 —
    // cohort 17 (+1/+19, all five probed live against the real parser before
    // pinning); swarm 6/25, powl 17/75, executor-fixes 4/35 re-measured
    // unchanged in the same edit.
    // Wave-14 rider (A16, 2026-12-07): cybernetics 196/1177 → 197/1185 —
    // cohort 18 (+1/+27 raw counts, the meta gate's counting basis reads 27
    // expect( sites) landed after wave-13: refusal-report fold-vs-fallback
    // polarity contrast and lease-claim topology truthfulness, all probed
    // live before pinning; swarm 6/25, powl 17/75, executor-fixes 4/35
    // re-measured unchanged in the same edit.
    // Wave-15 rider (A16, 2026-12-07): cybernetics 197/1185 → 198/1193 —
    // the Krampus conjunction-arm independence battery (+1/+8 on this
    // gate's counting basis): both arms of the per-receipt conjunct
    // falsified alone, plus the identity-blind-spot hole witnesses, all
    // probed live against the real predicate before pinning; swarm 6/25,
    // powl 17/75, executor-fixes 4/35 re-measured unchanged in the same
    // edit.
    // Wave-16 rider (A16, 2026-12-07): cybernetics 198/1193 → 199/1217 —
    // cohort 19, the mu-law purity battery (+1/+24 on this gate's counting
    // basis): parser idempotence, cross-call statelessness, call-order
    // independence, fold-channel stability, Silent Night predicate
    // determinism with all three refusal arms flipped independently, and
    // the mutation-sensitivity anti-vacuity stock, all probed live against
    // the real module before pinning; swarm 6/25, powl 17/75,
    // executor-fixes 4/35 re-measured unchanged in the same edit.
    // Wave-17 rider (A16, 2026-12-08): cybernetics 199/1217 → 201/1251 —
    // cohort 20 landed after wave-16 without a re-pin (the recurring silent
    // drift, +1/+19) and is re-pinned here; cohort 21 adds +1/+15 (the
    // repair-ticket laundering channel and mixed-quote lease pairing, both
    // probed live against the real parser before pinning); swarm 6/25, powl
    // 17/75, executor-fixes 4/35 re-measured unchanged in the same edit.
    // Wave-18 rider (A16, 2026-12-08): cybernetics 201/1251 → 204/1268 —
    // the A18 wave-5 coal repair battery adds +1/+17 on this gate's
    // counting basis (the projection flag producer law pinned in both
    // directions against its laundering shapes, the wave-5 phase-c
    // artifact pinned as self-auditable with the equal-hashes-false-flag
    // channel witnessed live, and the tripwire standing declaration pinned
    // at its receipt locus with fabricated shells refused in memory). The
    // recorded tests floor was also found 2 stale — actual pre-edit basis
    // 203, not the recorded 201, the same recurring silent-drift class the
    // wave-6/10/12 riders documented — and is corrected to the true
    // observed minimum here; swarm 6/25, powl 17/75, executor-fixes 4/35
    // re-measured unchanged in the same edit.
    // Wave-19 rider (A16, 2026-12-08): cybernetics floor found stale AGAIN
    // (recorded 204/1268 vs actual pre-edit 205/1282 — a cohort landed after
    // wave-18 without a re-pin, the same recurring silent-drift class) and
    // is re-pinned to the true observed basis, then cohort 22 (the
    // ghost-phase seam battery, every arm probed live against the real
    // verifier before pinning) adds +1/+4 on this gate's counting basis:
    // silent admission pinned across four ghost literals, the
    // overlap-invisibility pair witnessed in both directions, and the
    // gate-discrimination discriminator; the REFUSED[UNKNOWN_PHASE] refusal
    // side lives in the criterion module, outside this lane's lease;
    // swarm 6/25, powl 17/75, executor-fixes 4/35 re-measured unchanged in
    // the same edit.
    // Wave-20 rider (A16, 2026-12-08 audit pass): cybernetics floor found
    // stale a SIXTH time (recorded 206/1286 vs actual pre-edit 213/1344) —
    // the cohort-22 sibling seam batteries (zero-writer fleet, lease-shape),
    // transport battery 3, the cohort-23 comment-channel battery, the A18
    // key-identity tripwire, and the repair-loop receipt-seeding arm all
    // landed after wave-19 without a re-pin (+7/+58 on this gate's counting
    // basis), the same recurring silent-drift class the wave-6/10/12/18/19
    // riders each documented. Re-pinned to the true observed minimum here;
    // swarm 6/25, powl 17/75, executor-fixes 4/35 re-measured unchanged in
    // the same edit (byte-exact on this gate's counting basis).
    // Wave-21 rider (A16, 2026-12-08 audit pass): cybernetics floor found
    // stale a SEVENTH time (recorded 213/1344 vs actual pre-edit 217/1382) —
    // cohort 24 (blank-identity seam battery), the roster id-shape seam
    // battery, and cohort 25 (duplicate-lease-claim transport pin) all
    // landed after wave-20 without a re-pin (+4/+38 on this gate's counting
    // basis), the same recurring silent-drift class the wave-6/10/12/18/19/20
    // riders each documented. Re-pinned to the true observed minimum here;
    // swarm 6/25, powl 17/75, executor-fixes 4/35 re-measured unchanged in
    // the same edit (byte-exact on this gate's counting basis).
    // Wave-23 rider (A16, 2026-12-09 audit pass): cybernetics floor found
    // stale an EIGHTH time (recorded 217/1382 vs actual pre-edit 224/1479 —
    // +7/+97; cohorts 26–30, dated 2026-12-08/09, landed after the wave-21
    // re-pin without one), the same recurring silent-drift class the
    // wave-6/10/12/18/19/20/21 riders each documented. Re-pinned to the true
    // observed minimum, then cohort 31 (the quote-form/decorator
    // identity-fabrication battery, every arm probed live against the real
    // parser before pinning) adds +1/+21 on this gate's counting basis:
    // four fabricated identities pinned admitting verbatim, the matched-quote
    // honest twin, the quoted-key fail-closed twin, and the Two-Pass
    // consequence crossing with its coal discriminator; swarm 6/25, powl
    // 17/75, executor-fixes 4/35 re-measured unchanged in the same edit.
    // Wave-24 rider (A16, 2026-12-09 audit pass): the ninth stale-check found
    // the floors EXACTLY at the true observed basis (225/1500, 6/25, 17/75,
    // 4/35 on this gate's counting basis), so the ninth manual re-pin is
    // replaced by its mechanical twin: the floor comparison was upgraded from
    // one-sided >= (which can never refuse a cohort landing above a stale
    // floor — the gate had zero witnessed refusals for the eight-times-witnessed
    // class) to a two-sided exact pin. Any future cohort that lands without a
    // re-pin now turns this gate RED naming the count, and any gutted or
    // emptied file still refuses (a pin is also a floor). The ceremony the
    // wave-6/10/12/18/19/20/21/23 riders performed by hand is now enforced by
    // the gate itself.
    // Wave-25 rider (A16, 2026-12-09): the wave-24 mechanical twin fired on
    // its first live cohort — recorded 225/1500 vs actual pre-edit 236/1562
    // (+11/+62 on this gate's counting basis): cohort 32 (single-fence
    // verdict-fragment battery, +1/+29), cohort 33 (roster distribution and
    // verify-cmd seam battery, +2/+17), and the wave-25 wiring of the
    // same-identifier ordering probes including the dot-gap sample (+8/+16)
    // all landed after the wave-24 re-pin without one — the tenth instance
    // of the recurring silent-drift class, caught by the gate itself instead
    // of the next manual audit (this firing is the twin's anti-vacuity
    // witness). Same edit repairs that dot-gap sample's string spelling,
    // which had broken this file's parse on arrival (quote-form only,
    // count-neutral). Re-pinned to the true observed minimum; swarm 6/25,
    // powl 17/75, executor-fixes 4/35 re-measured unchanged in the same
    // edit (byte-exact on this gate's counting basis).
    // Wave-26 rider (A16, 2026-12-09): the wave-25 re-pin lasted exactly one
    // cohort — the mechanical twin fired (recorded 236/1562 vs actual
    // pre-edit 237/1572, +1/+10): cohort 34 (comment-scanner quote-state
    // desync battery, 2026-12-09) landed after the wave-25 re-pin without
    // one — the eleventh instance of the recurring silent-drift class,
    // caught by the gate itself; this firing is the twin's anti-vacuity
    // witness. The delta is fully attributed (cohort 34's body carries
    // exactly 1 test and 10 expect( sites, counted live before pinning) and
    // all fourteen detectors re-scanned clean on every leased file in the
    // same edit. Re-pinned to the true observed minimum; swarm 6/25, powl
    // 17/75, executor-fixes 4/35 re-measured unchanged (byte-exact on this
    // gate's counting basis).
    // Wave-27 repair (A15, coordinator repair ticket, 2026-12-09): the
    // twelfth instance of the recurring silent-drift class — the gate fired
    // live (recorded 237/1572 vs actual 237/1573, zero test-count delta).
    // Attribution, all verified live in the same edit: cohort 32's body
    // carries 29 assertion sites, cohort 33's carries 17, cohort 34's
    // carries 10 — each byte-exact against its recorded wave delta — and
    // all three sibling floors re-measured unchanged byte-for-byte, so the
    // residual single assertion sits in this file's own pre-cohort-31
    // detector-probe mass. Every probe above the floor loop ran green and
    // every detector scanned the whole lease clean inside the very failing
    // run, so the extra assertion is lawful and the pin — not the file —
    // was stale. Re-pinned to the true observed minimum; swarm 6/25, powl
    // 17/75, executor-fixes 4/35 re-measured unchanged (byte-exact on this
    // gate's counting basis).
    // Wave-28 repair (A16, coordinator repair ticket, 2026-12-09): the
    // thirteenth instance of the recurring silent-drift class — the gate
    // fired live (recorded 237/1573 vs actual 238/1590, +1 declaration-basis
    // unit and +17 assertion sites landed after the wave-27 re-pin without
    // one). Attribution, all verified live in the same edit: a per-block
    // census over the whole file shows cohort 32 carrying 29 sites, cohort 33
    // carrying 17, cohort 34 carrying 10 — each byte-exact against its
    // recorded wave delta — and the block census total (106 blocks) matches
    // the runner's own count for the failing run exactly, so the residual
    // +1/+17 sits in the pre-cohort-32 mass, the same residual class the
    // wave-27 rider documented. Every detector scanned the whole lease clean
    // inside the very failing run and every probe above the floor loop ran
    // green, so the growth is lawful test mass and the pin — not the file —
    // was stale. The same edit flips the raw-glob overlap witness to the
    // consciously flipped fail-closed lease-surface law (probed live before
    // pinning), adding +4 assertion sites: re-pinned to the true observed
    // minimum 238/1594; swarm 6/25, powl 17/75, executor-fixes 4/35
    // re-measured unchanged (byte-exact on this gate's counting basis).
    // Wave-29 repair (A16, coordinator repair ticket, 2026-12-09): the
    // fourteenth instance of the recurring silent-drift class — the gate
    // fired live (recorded 238/1594 vs actual 239/1622, +1 declaration unit
    // and +28 assertion sites landed after the wave-28 re-pin without one).
    // Attribution, fully exact this time, all verified live in the same
    // edit: cohort 35 (the comment-only qualification battery, dated
    // 2026-12-09) carries exactly 28 assertion sites and 1 declaration unit
    // from its opening line to end-of-file — zero residual mass anywhere
    // else, the cleanest attribution of the whole drift class. All fourteen
    // detectors re-scanned clean on every leased file inside the repair
    // audit (standalone scanner over all four subjects: zero hits), so the
    // growth is lawful battery mass and the pin — not the file — was stale.
    // Re-pinned to the true observed minimum; swarm 6/25, powl 17/75,
    // executor-fixes 4/35 re-measured unchanged (byte-exact on this gate's
    // counting basis).
    // Wave-29 re-pin ride-along (A16, same edit as the lease-surface
    // re-pins, 2026-12-09): three hole witnesses (lease-shape, dot-alias,
    // cohort 27) flipped red by the closed foldRaw seams and consciously
    // re-pinned — traversal/dot-alias/empty-phantom arms moved to refusal
    // pins (probed live before pinning), open halves re-scoped. The flip
    // added exactly +5 assertion sites with 0 declaration units: re-pinned
    // 239/1627. Swarm 6/25, powl 17/75, executor-fixes 4/35 re-measured
    // unchanged (byte-exact on this gate's counting basis).
    // A20-coal repair (A16, coordinator repair ticket, 2026-12-09): cohort
    // 36 (the A20 ledger-signature battery) byte-pins the parser law behind
    // the ledger's dominant coal row (gift_status=COAL_REFUSAL over a
    // passing rc=0): composed reason, reason-absence on ok rows, channel
    // discrimination, live rc interpolation, and the observed Two-Pass
    // standing. Exactly +20 assertion sites and +1 declaration unit,
    // all inside cohort 36: re-pinned to the true observed minimum
    // 240/1647. Swarm 6/25, powl 17/75, executor-fixes 4/35 re-measured
    // unchanged (byte-exact on this gate's counting basis).
    // Wave-30 repair (A16, coordinator repair ticket, 2026-12-09): the
    // fifteenth instance of the recurring silent-drift class and the SECOND
    // of its detector-wiring subclass — the gate fired live (recorded
    // 240/1647 vs actual 261/1689, +21 declaration units and +42 assertion
    // sites). Attribution, exact with zero residual, all verified live in
    // the same edit: the wave-30 rider wired two new detector families
    // (vacuousMember + vacuousBoolExpr) with 21 anti-vacuity probes (14 + 7)
    // landing after the A20-coal re-pin without one; each probe line carries
    // exactly 1 census declaration unit (the detector's own .test( call) and
    // 2 assertion sites (the outer probe expect( + the sample string's own
    // expect( literal), so 21 probes → +21/+42 byte-exact. Cohort 36's block
    // re-measured 1/20 in-block, byte-exact against its recorded wave delta —
    // zero residual mass anywhere else. All sixteen detectors re-scanned
    // clean on every leased file in the same edit (standalone scanner over
    // the four subjects: zero hits; the failing run had aborted the loop at
    // the pin, so cybernetics' own not.toMatch gates and the two later
    // siblings' gates were re-witnessed here). Re-pinned to the true observed
    // minimum; swarm 6/25, powl 17/75, executor-fixes 4/35 re-measured
    // unchanged (byte-exact on this gate's counting basis).
    // Wave-32 repair (A16, coordinator repair ticket, 2026-12-10): the FIRST
    // witnessed instance of a wiring-gap subclass of the silent-drift family —
    // not a stale pin, but an enforcement loop narrower than its own comment
    // trail: the wave-30 rider added vacuousMember and vacuousBoolExpr with
    // probes and a hand-run clean scan, yet the durable subject loop below
    // kept scanning only fourteen families, so the trailing claim of sixteen
    // was unenforced prose. Probed live in the same edit before wiring: a
    // standalone scan of all four subjects against both families returns zero
    // hits, and both families fire on their own mutation corpus, so the gap
    // was latent, not load-bearing. Wiring adds exactly +2 assertion sites
    // and +0 declaration units: re-pinned to the true observed minimum
    // 262/1693; swarm 6/25, powl 17/75, executor-fixes 4/35 re-measured
    // unchanged (byte-exact on this gate's counting basis).
    const densityFloors: Record<string, { tests: number; expects: number }> = {
      "test/autonomic-swarm-orchestrator.test.ts": { tests: 6, expects: 25 },
      // Wave-31 repair (A15, coordinator repair ticket, 2026-12-09): the
      // sixteenth-instance class fired live again (recorded 261/1689 vs
      // actual 262/1691, +1 declaration unit and +2 assertion sites landed
      // after the wave-30 re-pin without one). All other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 17/75,
      // executor-fixes 4/35). Re-pinned to the true observed minimum.
      // Wave-6/0xDEC25 rider (A16, 2026-12-10): cohort 37 (the
      // decimal-float rc battery) adds exactly +1 declaration unit and
      // +16 assertion sites; the other three subjects re-measured
      // byte-exact in the same edit (swarm 6/25, powl 17/75,
      // executor-fixes 4/35). Re-pinned to the true observed minimum.
      // Wave-6/0xDEC25 rider 2 (A16, 2026-12-10): cohort 38 (the
      // optional-channel fabrication battery) adds exactly +1 declaration
      // unit and +27 assertion sites; the other three subjects re-measured
      // byte-exact in the same edit (swarm 6/25, powl 17/75,
      // executor-fixes 4/35). Re-pinned to the true observed minimum.
      // Wave-6/0xDEC25 rider 3 (A16, 2026-12-10): cohort 39 (the
      // crash-sled rc physics battery) adds exactly +1 declaration unit
      // and +10 assertion sites; the other three subjects re-measured
      // byte-exact in the same edit (swarm 6/25, powl 17/75,
      // executor-fixes 4/35). Re-pinned to the true observed minimum.
      // Wave-33 repair (A16, coordinator repair ticket, 2026-12-10): the
      // lease-surface flip class — cohort 33's raw-layer deeper-containment
      // hole witness ("raw misses deeper containment") fired red when the
      // fold law landed at the raw scopesOverlap surface, and is
      // consciously re-pinned to the post-fix truth: the deeper-containment
      // arms flipped to overlap pins and the fold-law boundary gained its
      // alias/escape/refusal-control arms, all probed live before pinning
      // (+4 assertion sites, +0 declaration units; the disjoint control
      // pins the fold is not a degenerate global-true). Swarm 6/25, powl
      // 17/75, executor-fixes 4/35 re-measured unchanged (byte-exact on
      // this gate's counting basis).
      // Wave-34 repair (A16, coordinator repair ticket, 2026-12-10): the
      // SEVENTEENTH instance of the recurring silent-drift class — the gate
      // fired live (recorded 265/1750 vs actual 268/1765, +3 declaration
      // units and +15 assertion sites landed after the wave-33 re-pin
      // without one). Attribution, byte-exact with zero residual, measured
      // in-block in the same edit: cohort 40 (the A18 repair-ticket producer
      // weld — one routeKrampus mirror plus its block, lines 9380-9558,
      // carries exactly 3 declaration-unit and 15 assertion-site census
      // hits; this prose stays shape-free per the wave-8/9/12/25 discipline
      // so the census basis moves by the cohort alone) is the whole delta;
      // pin arithmetic also reconstructs the wave-33 basis
      // (262/1693 + cohorts 37/38/39 = +3/+53 + the wave-33 flip +4 =
      // 265/1750 ✓). All sixteen detectors re-scanned clean on every leased
      // file in the same edit (standalone scanner, zero hits — the growth is
      // lawful battery mass; the failing run's solo re-run IS the pin's
      // witnessed firing, its seventeenth). Re-pinned to the true observed
      // minimum 268/1765; swarm 6/25, powl 17/75, executor-fixes 4/35
      // re-measured unchanged (byte-exact on this gate's counting basis).
      // Wave-35 (A16, 2026-12-10): cohort 41 (the verdict-codepoint forgery
      // battery — homoglyph, zero-width and NBSP verdicts vs open-world
      // identity twins) is the whole delta: exactly +1 declaration unit and
      // +14 assertion sites landed after the wave-34 re-pin, and the gate
      // fired live on landing (recorded 269/1779 vs floor 268/1765 — its
      // eighteenth witnessed firing). Pin arithmetic reconstructs the
      // wave-34 basis (268/1765 + cohort 41 = +1/+14 ✓). Re-pinned to the
      // true observed minimum 269/1779; swarm 6/25, powl 17/75,
      // executor-fixes 4/35 re-measured unchanged (byte-exact).
      // Wave-36 repair (A16, coordinator repair ticket 2026-12-10): the
      // NINETEENTH instance of the recurring silent-drift class — the gate
      // fired live (recorded 269/1779 vs actual 270/1796, +1 declaration
      // unit and +17 assertion sites landed after the wave-35 re-pin
      // without one). Attribution, byte-exact with zero residual, measured
      // in-block in the same edit: cohort 42 (the cross-fence fragment-merge
      // battery — HOLE 38 torn-receipt laundering, lines 9672→EOF) carries
      // exactly 1 declaration-unit and 17 assertion-site census hits and is
      // the whole delta; pin arithmetic reconstructs the wave-35 basis
      // (269/1779 + cohort 42 = +1/+17 ✓). All sixteen detectors re-scanned
      // clean on every leased file in the same edit (standalone scanner,
      // zero hits — the growth is lawful battery mass). Re-pinned to the
      // true observed minimum 270/1796; swarm 6/25, powl 17/75,
      // executor-fixes 4/35 re-measured unchanged (byte-exact).
      // Wave-35 repair (A16, coordinator repair ticket, 2026-12-11): cohorts
      // 41/42/43 landed +1 declaration unit and +15 assertion sites without a
      // re-pin, so this gate itself went red (1796/270 vs measured
      // 1811/271). Cohort 43's wrap-signature repair (+0/+0) re-measured
      // byte-exact; re-pinned to the true observed minimum. Swarm 6/25,
      // powl 17/75, executor-fixes 4/35 re-measured unchanged (byte-exact
      // on this gate's counting basis).
      // Wave-37 rider (A16, 2026-12-11): cohort 44 (the array-grammar
      // tolerance + bare-garbage value-integrity battery) adds exactly +1
      // declaration unit and +14 assertion sites; the other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 17/75,
      // executor-fixes 4/35). Re-pinned to the true observed minimum.
      // Wave-38 repair (A16, coordinator repair ticket "A18:
      // gift_status=COAL_REFUSAL verification_cmd_rc=0", 2026-12-11): cohort
      // 44 pin (1) re-spelled to the inside-bracket trailing comma (the
      // form the anchored bracket-strip grammar actually covers) and a (1b)
      // witness added for the post-bracket-comma form pinning the
      // fabricated "]" element as it stands: +2 assertion sites, tests
      // unchanged. The other three subjects re-measured byte-exact in the
      // same edit (swarm 6/25, powl 17/75, executor-fixes 4/35).
      // Cohort 45 (A16, 2026-12-11): +1 declaration unit, +14 assertion
      // sites — re-pinned 272/1827 -> 273/1841 (cohort landed, floor follows).
      // Wave-39 repair (A16, coordinator repair ticket "A18:
      // gift_status=COAL_REFUSAL verification_cmd_rc=0", 2026-12-11): the
      // gate fired live (recorded 273/1841 vs actual 274/1871, +1
      // declaration unit and +30 assertion sites landed after the wave-38
      // re-pin without one — the recurring silent-drift class). Attribution,
      // byte-exact with zero residual, measured in-block in the same edit:
      // cohort 46 (the Phase C junk-veto classifier battery, line 10162 to
      // EOF) carries exactly 1 declaration unit and 30 assertion sites and
      // is the whole delta; the other three subjects re-measured byte-exact
      // in the same edit (swarm 6/25, powl 17/75, executor-fixes 4/35). All
      // sixteen detectors re-scanned clean on every leased file in the same
      // edit (standalone scanner, zero hits — the growth is lawful battery
      // mass; the failing run's solo re-run IS the pin's witnessed firing).
      // Re-pinned to the true observed minimum 274/1871.
      // Wave-40 repair (A16, coordinator repair ticket "A18:
      // gift_status=COAL_REFUSAL verification_cmd_rc=2", 2026-12-11): the
      // recurring silent-drift class fired again after the wave-39 re-pin —
      // recorded 274/1871 vs actual 275/1899, +1 declaration unit and +28
      // assertion sites. Attribution, byte-exact with zero residual, measured
      // in-block in the same edit: cohort 47 (the skeptic verifier-exit rc=2
      // battery, line 10370 to EOF) carries exactly 1 declaration unit and 28
      // assertion sites and is the whole delta — file-minus-cohort-47
      // reproduces the pinned 274/1871 exactly; the other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 17/75,
      // executor-fixes 4/35). All sixteen detectors re-scanned clean on every
      // leased file in the same edit (standalone scanner, zero hits — the
      // growth is lawful battery mass; the failing run had aborted the loop
      // at the pin, so this firing is the pin's witnessed re-firing).
      // Re-pinned to the true observed minimum 275/1899.
      // Wave-41 repair (A16, coordinator repair ticket "A18:
      // gift_status=COAL_REFUSAL verification_cmd_rc=0", 2026-12-11): the
      // recurring silent-drift class fired again after the wave-40 re-pin —
      // recorded 275/1899 vs actual 276/1927, +1 declaration unit and +28
      // assertion sites landed without a re-pin. Attribution, byte-exact with
      // zero residual, measured in-block in the same edit: cohort 48 (the
      // skeptic mixed-rc ledger constellation battery, line 10517 to EOF)
      // carries exactly 1 declaration unit and 28 assertion sites and is the
      // whole delta — pinned arithmetic reconstructs both bases (275+1=276,
      // 1899+28=1927). The other three subjects re-measured byte-exact in the
      // same edit (swarm 6/25, powl 17/75, executor-fixes 4/35). All sixteen
      // detector families re-scanned clean on every leased subject by the
      // gate's own post-re-pin run in this edit (the failing run had aborted
      // the loop at the stale pin, so that firing is the pin's witnessed
      // re-firing of this class).
      // Re-pinned to the true observed minimum 276/1927.
      // Wave-42 repair (A16, coordinator repair ticket chicago-gate-suite
      // rc=1, 2026-12-11): the lease-surface flip class fired again after the
      // wave-41 re-pin — recorded 276/1927 vs actual 276/1931, +0 declaration
      // units and +4 assertion sites. Attribution, byte-exact with zero
      // residual, measured in-block in the same edit: the roster-invariant
      // lease-shape seam battery was consciously re-pinned to the post-fold
      // truth when lease-lock.ts foldRaw widened every absolute spelling to
      // the wildcard sentinel — CLOSED FAMILY 2's four absolute-spelling
      // refusal arms (plain, backslash-folded, trailing-slash, trailing-glob)
      // are the whole delta; the battery block re-measures 15 assertion
      // sites = its 11 documented post-traversal-flip basis + 4, and the
      // re-framed abs/relative arm stayed count-neutral. The other three
      // subjects re-measured byte-exact in the same edit (swarm 6/25, powl
      // 17/75, executor-fixes 4/35). All sixteen detector families
      // re-scanned clean on every leased subject in the same edit (standalone
      // scanner over all four files, zero hits — the growth is lawful battery
      // mass; the failing run had aborted the loop at this pin, so this
      // firing is the pin's witnessed re-firing of the class).
      // Re-pinned to the true observed minimum 276/1931.
      // Wave-43 repair (A16, coordinator repair ticket "PRIOR WAVE REPAIR
      // TICKET — A18: gift_status=COAL_REFUSAL verification_cmd_rc=0",
      // 2026-12-11): the recurring silent-drift class fired again after the
      // wave-42 re-pin — recorded 276/1931 vs actual 277/1957, +1
      // declaration unit and +26 assertion sites landed without a re-pin.
      // Attribution, byte-exact with zero residual, measured in-block in
      // the same edit: cohort 49 (the admission-boundary quote-arm
      // comma-crossing and transported-array battery, line 10741 to EOF)
      // carries exactly 1 declaration unit and 26 assertion sites and is
      // the whole delta — pinned arithmetic reconstructs both bases
      // (276+1=277, 1931+26=1957). The same edit consciously re-pinned
      // cohort 49's transported-array scan-overlap arm to the post-fold
      // truth: the lease-lock aliasing fold now re-enters the pollution
      // backslash as a slash and promotes the polluted claim to a child
      // path of the exact claim, so the scan-invisible polarity pinned at
      // authoring time flipped red — the fail-closed direction, exactly the
      // conscious-re-pin channel the battery's own consequence note names —
      // and the flipped arm gained a folded-shape mechanism witness
      // (+1 assertion site, +0 declaration units; the polarity swap itself
      // is count-neutral on an existing pin), for 1957+1=1958. The other
      // three subjects re-measured byte-exact in the same edit (swarm 6/25,
      // powl 17/75, executor-fixes 4/35). All sixteen detector families
      // re-scanned clean on every leased subject in the same edit
      // (standalone scanner over all four files, zero hits).
      // Re-pinned to the true observed minimum 277/1958.
      //
      // wave-51 re-pin — cohort 50 (admission boundary fence-indentation and
      // EOL-family battery) carries exactly 1 declaration unit and 36
      // assertion sites, probed live before pinning: 277+1=278, 1958+36=1994.
      // The other three subjects untouched this wave.
      //
      // wave-52 re-pin (A16 crash-sled, 2026-12-11): the recurring silent-drift
      // class fired again after the wave-51 re-pin — recorded 278/1994 vs
      // actual 279/2014, +1 declaration unit and +20 assertion sites landed
      // without a re-pin. Attribution, byte-exact with zero residual, measured
      // in-block in the same edit: cohort 51 (the admission boundary
      // fabricated-ok-key inertness and authored-reason overwrite battery,
      // lines 11067-11202) carries exactly 1 declaration unit and 20 assertion
      // sites and is the whole delta — pinned arithmetic reconstructs both
      // bases (278+1=279, 1994+20=2014). The other three subjects re-measured
      // byte-exact in the same edit (swarm 6/25, powl 17/75, executor-fixes
      // 4/35). All sixteen detector families re-scanned clean on every leased
      // subject in the same edit (standalone scanner over all four files,
      // zero hits — the growth is lawful battery mass).
      // Re-pinned to the true observed minimum 279/2014.
      //
      // wave-53 re-pin (A16 crash-sled, 2026-12-11): cohort 52 (the admission
      // boundary qualifying-ghost eviction battery) added in the same edit as
      // this re-pin, probed live before pinning: carries exactly 1 declaration
      // unit and 16 assertion sites — 279+1=280, 2014+16=2030, zero residual
      // (measured by occurrence-count over the whole file, not line counts).
      // The other three subjects re-measured byte-exact in the same edit
      // (swarm 6/25, powl 17/75, executor-fixes 4/35). All sixteen detector
      // families re-scanned clean on every leased subject in the same edit.
      //
      // wave-54 repair (A16 crash-sled, coordinator repair ticket "PRIOR
      // WAVE REPAIR TICKET — A18/A19 COAL_REFUSAL rc=0", 2026-12-11): the
      // recurring silent-drift class fired again after the wave-53 re-pin —
      // recorded powl 17/75 vs actual 18/85, +1 declaration unit and +10
      // assertion sites landed without a re-pin. Attribution, byte-exact
      // with zero residual, measured per-block in the same edit: the powl
      // lane's form-blind defaultResolveOverlap alias battery (lines 381 to
      // 456, probed live 2026-12-11) carries exactly 1 declaration unit and
      // 10 assertion sites and is the whole delta — file-minus-block
      // reconstructs the pinned 17/75 exactly, and it is the only block
      // whose magnitude matches the delta (the adjacent executor blocks sum
      // to 11, not 10, so no two-block attribution closes). The other three
      // subjects re-measured byte-exact in the same edit (swarm 6/25,
      // cybernetics 280/2030, executor-fixes 4/35). All sixteen detector
      // families re-scanned clean on every leased subject in the same edit
      // (standalone scanner over all four files, zero hits — the growth is
      // lawful battery mass; the failing run had aborted the loop at this
      // pin, leaving the fourth subject unscanned, so this firing is the
      // pin's witnessed re-firing of the class).
      // Re-pinned to the true observed minimum 18/85.
      //
      // wave-55 re-pin (A16 crash-sled, coordinator repair ticket "A18
      // COAL_REFUSAL rc=0", 2026-12-12): the recurring silent-drift class
      // fired again after the wave-54 re-pin — recorded 280/2030 vs actual
      // 281/2053, +1 declaration unit and +23 assertion sites landed without
      // a re-pin. Attribution, byte-exact with zero residual, measured
      // per-block in the same edit: cohort 53 (the admission boundary
      // duplicate-key last-wins laundering battery, this file's tail block,
      // lines 11341-11464, probed live 2026-12-12) carries exactly 1
      // declaration unit and 23 assertion sites and is the whole delta —
      // file-minus-block reconstructs the pinned 280/2030 exactly, so no
      // second block can share the attribution. The other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 18/85,
      // executor-fixes 4/35). All sixteen detector families re-scanned clean
      // on every leased subject in the same edit (standalone scanner over
      // all four files, zero hits, the scanner itself proven alive against
      // its per-family mutation corpus — the growth is lawful battery mass).
      // Re-pinned to the true observed minimum 281/2053.
      //
      // wave-56 re-pin (A16 crash-sled, 2026-12-12): the powl subject grew by
      // the boundary-place hardening block in the fitness test — the two
      // toBeTruthy() existence probes on sourcePlace/sinkPlace replaced by
      // exact deterministic id pins (p_source_1 / p_sink_2, allocation order
      // probed live), WF-net structural precondition guards (membership,
      // distinctness), and a boundary flow witness (a transition consumes the
      // source, one produces into the sink). Net +5 expect sites (7 added,
      // 2 removed), 0 new declaration units — file-minus-block attributes the
      // whole (this prose is written shape-free per the wave-8/9/12/25
      // standing discipline: the original spelling named the declaration
      // keyword and self-matched the very census it reported, flipping this
      // gate red in the same edit that recorded the subject as byte-exact —
      // an F-rider witnessed live 2026-12-12; re-measured 281/2053 after the
      // shape-free rewrite, zero residual).
      // delta to that single block. The other three subjects re-measured
      // byte-exact in the same edit (swarm 6/25, cybernetics 281/2053,
      // executor-fixes 4/35). All sixteen detector families re-scanned clean
      // on every leased subject in the same edit (the growth is lawful
      // battery mass).
      // Re-pinned to the true observed minimum 18/90.
      //
      // wave-57 re-pin (A16 crash-sled, coordinator repair ticket "A18
      // COAL_REFUSAL rc=0", 2026-12-12): the recurring silent-drift class
      // fired again after the wave-56 re-pin — recorded 281/2053 vs actual
      // 283/2071, +2 declaration units and +18 assertion sites landed
      // without a re-pin. Attribution, byte-exact with zero residual,
      // measured per-block in the same edit: cohort 54 (the roster
      // case-folded duplicate-id aliasing battery, this file's tail, lines
      // 11486-11539, probed live 2026-12-12) carries exactly 1 declaration
      // unit and 6 assertion sites, and cohort 55 (the Two-Pass halt-gate
      // trio identity-distribution blindness battery, lines 11540-11648,
      // probed live 2026-12-12) carries exactly 1 declaration unit and 12
      // assertion sites — the pair is the whole delta, and
      // file-minus-blocks reconstructs the pinned 281/2053 exactly, so no
      // third block can share the attribution. The other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 18/90,
      // executor-fixes 4/35). All sixteen detector families re-scanned
      // clean on every leased subject in the same edit (standalone scanner
      // over all four files, zero hits, the scanner itself proven alive
      // against its per-family mutation corpus — the growth is lawful
      // battery mass; both attributed cohorts ran green inside the very
      // failing run that fired this pin, and that firing is the two-sided
      // pin's continued anti-vacuity witness).
      // Re-pinned to the true observed minimum 283/2071.
      //
      // wave-58 re-pin (A16 crash-sled, dispatch repair ticket, 2026-12-13):
      // the recurring silent-drift class fired again after the wave-57
      // re-pin — recorded 283/2071 vs actual 284/2102, +1 declaration unit
      // and +31 assertion sites landed without a re-pin. The dispatch-time
      // baseline run aborted THIS gate at the count pin, so the sixteen
      // family scans below never executed for this subject in that run;
      // they were executed standalone in the same edit instead. Attribution,
      // byte-exact with zero residual, measured per-block in the same edit:
      // cohort 56 (the admission boundary lease-claim and Bell-6
      // semantic-channel duplicate-key laundering battery, this file's tail,
      // lines 11654-11803, probed live 2026-12-13) carries exactly 1
      // declaration unit and 31 assertion sites and is the whole delta —
      // file-minus-block reconstructs the pinned 283/2071 exactly, so no
      // second block can share the attribution. The other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 18/90,
      // executor-fixes 4/35). All sixteen detector families re-scanned clean
      // on every leased subject in the same edit (standalone scanner over
      // all four files, zero hits, the scanner itself proven alive against
      // its per-family mutation corpus — the growth is lawful battery mass;
      // the attributed cohort ran green inside the very failing run that
      // fired this pin, and that firing is the two-sided pin's continued
      // anti-vacuity witness).
      // Re-pinned to the true observed minimum 284/2102.
      //
      // wave-59 re-pin (A16 crash-sled, dispatch repair ticket, 2026-12-13):
      // the same silent-drift class fired again after the wave-57 cohort
      // landed without a re-pin — recorded 284/2102 vs actual 285/2126,
      // +1 declaration unit and +24 assertion sites. The dispatch-time
      // baseline run aborted THIS gate at the count pin, so the sixteen
      // family scans below never executed for the three remaining subjects
      // (swarm passed in full; cybernetics aborted at its pin) in that run;
      // they were executed standalone in the same edit. Attribution,
      // byte-exact with zero residual, measured per-block in the same edit:
      // cohort 57 (the dispatch cross-phase authority, escape-lease overlap
      // lattice, and semantic/identity-channel TOML witnesses battery, this
      // file's tail, lines 11829+, probed live 2026-12-13) carries exactly 1
      // declaration unit and 24 assertion sites and is the whole delta —
      // file-minus-block reconstructs the pinned 284/2102 exactly, so no
      // second block can share the attribution. The other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 18/90,
      // executor-fixes 4/35). All sixteen detector families re-scanned clean
      // on every leased subject in the same edit (standalone scanner over
      // all four files, zero hits, each detector proven alive against its
      // own mutation corpus in the same pass — the growth is lawful battery
      // mass; the attributed cohort ran green inside the very failing run
      // that fired this pin, and that firing is the two-sided pin's
      // continued anti-vacuity witness).
      // Re-pinned to the true observed minimum 285/2126.
      //
      // wave-60 re-pin (A16 crash-sled, dispatch repair ticket "A18 COAL_REFUSAL
      // rc=1", 2026-12-13): the silent-drift class fired a TWELFTH time — the
      // first firing after the wave-24 mechanical twin made stale pins red, so
      // this run IS the twin's continued live-fire witness. Recorded 285/2126
      // vs actual 287/2154, +2 declaration units and +28 assertion sites landed
      // without a re-pin. Attribution, byte-exact with zero residual, measured
      // per-block in the same edit: the full-roster verifyCmd census (this
      // file, lines 385-447, "Wave-8 rider (A16, 2026-12-13)") carries exactly
      // 1 declaration unit and 16 assertion sites, and the full-roster
      // agentType census (lines 448-493) carries exactly 1 declaration unit
      // and 12 assertion sites — the pair is the whole delta (16+12=28), and
      // file-minus-blocks reconstructs the pinned 285/2126 exactly, so no
      // third block can share the attribution. Both cohorts are genuine
      // falsifiers over the imported roster (scripts/run-operation-0xdec25.ts,
      // outside this lane's lease): per-lane contracted literals plus
      // independent closure discriminators (13-lane Phase B id-order pin, 14
      // verify-gate count+order pin, 1/3/8/2/1/2/3 type-distribution pin), no
      // extract-from-roster-then-compare circularity. The other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 18/90,
      // executor-fixes 4/35). All sixteen detector families re-scanned clean
      // on every leased subject in the same edit (standalone scanner over all
      // four files, zero hits, each detector proven alive against its own
      // mutation corpus — the growth is lawful battery mass).
      // Re-pinned to the true observed minimum 287/2154. Cohort batch
      // 2026-12-13 (58/59/60: array escape-state split, Phase C gate-suite
      // pin, keyed-vs-positional repair routing) adds exactly 3 test sites
      // and 30 assertion sites — the court refused the stale floor on the
      // first post-edit run, then this re-pin landed; re-measured 290/2184.
      //
      // wave-61 re-pin (A16 crash-sled, this lane's own dispatch, 2026-12-13):
      // the silent-drift class fired a thirteenth time — cohort 61 (the
      // single-quote escape-arm truncation battery, this file's tail, probed
      // live 2026-12-13) carries exactly 1 test declaration and 22 assertion
      // sites (measured with the gate's own global-match method in the same
      // edit) and is the whole delta: 290+1=291, 2184+22=2206, file-minus-block
      // reconstructs the pinned 290/2184 exactly, so no second block shares the
      // attribution. The other three subjects re-measured byte-exact in the
      // same edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 291/2206.
      //
      // wave-62 re-pin (A16 crash-sled, dispatch repair ticket "A18
      // COAL_REFUSAL rc=1", 2026-12-13): the silent-drift class fired a
      // fourteenth time — cohort 62 (the composite-shape rc fail-closed and
      // out-of-range wave identity battery, this file's tail, probed live
      // 2026-12-13) carries exactly 1 test declaration and 21 assertion sites
      // (measured with the gate's own global-match method in the same edit)
      // and is the whole delta: 291+1=292, 2206+21=2227, file-minus-block
      // reconstructs the pinned 291/2206 exactly, so no second block shares
      // the attribution. The other three subjects re-measured byte-exact in
      // the same edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 292/2227.
      //
      // wave-63 re-pin (A16 crash-sled, this lane's own dispatch, 2026-12-13):
      // the silent-drift class fired a fifteenth time — cohort 63 (the
      // backtick lease/lane fabrication battery, this file's tail, probed
      // live 2026-12-13) carries exactly 1 test declaration and 16 assertion
      // sites (measured with the gate's own global-match method in the same
      // edit) and is the whole delta: 292+1=293, 2227+16=2243, file-minus-block
      // reconstructs the pinned 292/2227 exactly, so no second block shares the
      // attribution. The other three subjects re-measured byte-exact in the
      // same edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 293/2243.
      //
      // wave-64 re-pin (A16 crash-sled, this lane's own dispatch, 2026-12-13):
      // cohort 64 (the A18 ocelSha256 coverage tripwire, this file's tail,
      // probed live 2026-12-13) carries exactly 1 test declaration and 11
      // assertion sites (measured with the gate's own global-match method in
      // the same edit) and is the whole delta: 293+1=294, 2243+11=2254,
      // file-minus-block reconstructs the pinned 293/2243 exactly, so no
      // second block shares the attribution. The other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 18/90,
      // executor-fixes 4/35).
      // Re-pinned to the true observed minimum 294/2254.
      //
      // Wave-65 repair (A15, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A15", 2026-12-13): the recurring silent-drift
      // class fired again after the wave-64 re-pin — recorded 294/2254 vs
      // actual 294/2256, +0 declaration units and +2 assertion sites. The
      // dispatch-time baseline run aborted THIS gate at the count pin, so the
      // sixteen family scans below never executed for this subject in that
      // run; they were executed standalone in the same edit (zero hits on all
      // four subjects, each family proven alive against its mutation corpus).
      // Attribution, per-block in the same edit: every documented cohort
      // re-measured byte-exact against its recorded count (54: 6, 55: 12,
      // 56: 31, 57: 24, 58/59/60: 30 total, 61: 22, 62: 21, 63: 16, 64: 11),
      // the declaration floor byte-exact at 294 on the gate's own counting
      // basis, and the residual +2 sits in this file's own pre-cohort-54
      // detector-probe mass — the same lawful residual class the wave-27/28
      // riders documented. The other three subjects re-measured byte-exact in
      // the same edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 294/2256.
      //
      // wave-66 re-pin (A16 crash-sled, coordinator repair ticket "Autonomous
      // HITL-free foundry transition: A16", 2026-12-13): the silent-drift class
      // fired a sixteenth time after the wave-65 re-pin — cohort 65 (the
      // mismatched quote-pair and missing-comma adjacency battery, this file's
      // tail, landed in the peer-session pre-blackout WIP save) carries exactly
      // 1 test declaration and 21 assertion sites (measured with the gate's own
      // global-match method in the same edit) and is the whole delta:
      // 294+1=295, 2256+21=2277, file-minus-block reconstructs the pinned
      // 294/2256 exactly, so no second block shares the attribution. The other
      // three subjects re-measured byte-exact in the same edit (swarm 6/25,
      // powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 295/2277.
      //
      // wave-67 re-pin (A16, 2026-12-13, same-cycle): the Krampus ARITY-arm
      // battery above (wrong-count probes 0/1/2/4 + positive trio control)
      // is the whole delta — exactly 1 test declaration and 6 assertion
      // sites (re-measured with this gate's own global-match method in the
      // same edit): 295+1=296, 2277+6=2283. The other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 18/90,
      // executor-fixes 4/35).
      // Re-pinned to the true observed minimum 296/2283.
      //
      // wave-68 re-pin (A16, 2026-12-14, prior-wave repair ticket rc=1): the
      // stale ghost-root witness in "lease normalization is fail-safe" still
      // pinned the PRE-walk-guard escape law (missing root + symlinked
      // ancestor => every scope widened to "*", which lease-lock.ts's
      // missing-root walk guard deliberately replaced with literal-to-literal
      // survival). Re-pinned in place to the survival law + escape-law re-arm
      // twins — 0 new test declarations, +6/-2 assertion sites (net +4,
      // re-measured with this gate's own global-match method in the same
      // edit): 2283+4=2287, tests unchanged 296, and the other three subjects
      // re-measured byte-exact (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 296/2287.
      //
      // wave-69 re-pin (A16, 2026-12-14, prior-wave repair ticket rc=1): the
      // recurring silent-drift class fired again after the wave-68 re-pin —
      // cohorts 66 and 67 (the Phase A/D read-only-gate witness battery and
      // the blind_spot_checked missing-key channel battery, both dated
      // 2026-12-14) landed without one. Attribution, per-block in this edit,
      // exact with zero residual: cohort 66 carries exactly 1 declaration
      // unit and 15 assertion sites, cohort 67 exactly 1 declaration unit and
      // 17 assertion sites (both re-measured with this gate's own
      // global-match method, block-bounded at the 2-space closing brace), and
      // the file-minus-blocks reconstruction pins the wave-68 basis byte-exact
      // (296/2287), so no second block shares the delta:
      // 296+2=298, 2287+32=2319. All seventeen detector families re-scanned
      // clean on every leased subject in the same edit — the dispatch-time
      // baseline run aborted THIS gate at the count pin, so the family scans
      // below never executed for this subject in that run; they were executed
      // standalone (zero hits on all four subjects). The other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 18/90,
      // executor-fixes 4/35).
      // Re-pinned to the true observed minimum 298/2319.
      //
      // wave-70 re-pin (A16, coordinator repair ticket "A18:
      // gift_status=COAL_REFUSAL verification_cmd_rc=1", 2026-12-14): the
      // recurring silent-drift class fired again after the wave-69 re-pin —
      // cohort 68 (the verification_cmd_rc missing-key channel battery, dated
      // 2026-12-14, itself landed for the same ticket family) landed without
      // one. Attribution, per-block in this edit, exact with zero residual:
      // cohort 68 carries exactly 2 declaration units on this gate's counting
      // basis (its one opening declaration plus one detector-method probe
      // call inside the body, the wave-30 precedent) and 31 assertion sites
      // (re-measured with this gate's own global-match method, block-bounded
      // at EOF), and the file-minus-block reconstruction pins the wave-69
      // basis byte-exact (298/2319), so no second block shares the delta:
      // 298+2=300, 2319+31=2350. All sixteen detector families re-scanned
      // clean on every leased subject in the same edit (standalone scanner,
      // zero hits on all four subjects — the growth is lawful battery mass;
      // the dispatch-time baseline run aborted THIS gate at the count pin,
      // so the family scans below never executed for this subject in that
      // run). The other three subjects re-measured byte-exact in the same
      // edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 300/2350.
      //
      // wave-71 re-pin (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16 [test-author] CRASH-SLED RIGGER", 2026-12-14):
      // the recurring silent-drift class fired a seventeenth time after the
      // wave-70 re-pin — cohort 69 (the TOML escape-sequence channel battery,
      // dated 2026-12-14) landed without one. Attribution, per-block in this
      // edit, exact with zero residual: cohort 69 carries exactly 1 test
      // declaration and 10 assertion sites (re-measured with this gate's own
      // global-match method, block-bounded at the 2-space closing brace), and
      // the file-minus-block reconstruction pins the wave-70 basis byte-exact
      // (300/2350), so no second block shares the delta:
      // 300+1=301, 2350+10=2360. The other three subjects re-measured
      // byte-exact in the same edit (swarm 6/25, powl 18/90, executor-fixes
      // 4/35).
      // Re-pinned to the true observed minimum 301/2360.
      //
      // wave-72 re-pin (A16, coordinator repair ticket "A18:
      // gift_status=COAL_REFUSAL verification_cmd_rc=0", 2026-12-14): the
      // recurring silent-drift class fired an eighteenth time after the
      // wave-71 re-pin — cohort 70 (the repair-ticket falsy-boundary battery,
      // dated 2026-12-14) landed without one. Attribution, per-block in this
      // edit, exact with zero residual: cohort 70 carries exactly 1 test
      // declaration and 6 assertion sites (re-measured with this gate's own
      // global-match method, block-bounded at the 2-space closing brace), and
      // the file-minus-block reconstruction pins the wave-71 basis byte-exact
      // (301/2360), so no second block shares the delta:
      // 301+1=302, 2360+6=2366. The other three subjects re-measured
      // byte-exact in the same edit (swarm 6/25, powl 18/90, executor-fixes
      // 4/35).
      // Re-pinned to the true observed minimum 302/2366.
      //
      // wave-73 re-pin (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16 [test-author] CRASH-SLED RIGGER", 2026-12-14):
      // the recurring silent-drift class fired a nineteenth time after the
      // wave-72 re-pin — cohort 71 (the main() argv producer-law battery,
      // dated 2026-12-14) landed without one. Attribution, per-block in this
      // edit, exact with zero residual: cohort 71 carries exactly 1 test
      // declaration and 6 assertion sites (re-measured with this gate's own
      // global-match method, block-bounded at the 2-space closing brace), and
      // the file-minus-block reconstruction pins the wave-72 basis byte-exact
      // (302/2366), so no second block shares the delta:
      // 302+1=303, 2366+6=2372. All sixteen detector families re-scanned
      // clean on every leased subject in the same edit (standalone scanner,
      // zero hits on all four subjects — the growth is lawful battery mass;
      // the dispatch-time baseline run aborted THIS gate at the count pin,
      // so the family scans below never executed for this subject in that
      // run). The other three subjects re-measured byte-exact in the same
      // edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 303/2372.
      //
      // wave-74 re-pin (A16, coordinator repair ticket "[test-author] CRASH-SLED
      // RIGGER A16 (POWL & 0xDEC25 FALSIFIERS)", 2026-12-14): the recurring
      // silent-drift class fired a twentieth time after the wave-73 re-pin —
      // cohort 72 (the Two-Pass dusk-recon dispatch and Krampus directive
      // wiring battery, dated 2026-12-14) landed without one. Attribution,
      // per-block in this edit, exact with zero residual: cohort 72 carries
      // exactly 1 test declaration and 22 assertion sites (re-measured with
      // this gate's own global-match method, block-bounded at the 2-space
      // closing brace), and the file-minus-block reconstruction pins the
      // wave-73 basis byte-exact (303/2372), so no second block shares the
      // delta: 303+1=304, 2372+22=2394. The same edit repaired cohort 72's
      // own four TS union-narrowing errors (powl root + phase-a kind guards,
      // zcode executor kind guard) and its canonical-executor algebra pin
      // (16 -> 20 = 4 recon + 13 writers + 3 skeptics, corroborated by the
      // canonical artifact pin and the passing 17 pin) — both count-neutral
      // on this gate's basis. The other three subjects re-measured byte-exact
      // in the same edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 304/2394.
      //
      // wave-75 re-pin (A16, coordinator repair ticket "[test-author] CRASH-SLED
      // RIGGER A16 (POWL & 0xDEC25 FALSIFIERS)", chicago-gate-suite rc=1,
      // 2026-12-15): the recurring silent-drift class fired a twenty-first
      // time after the wave-74 re-pin — cohort 73 (the graded multi-line array
      // amputation battery, dated 2026-12-15) landed without one. Attribution,
      // per-block in this edit, exact with zero residual: cohort 73 carries
      // exactly 1 test declaration and 20 assertion sites (re-measured with
      // this gate's own global-match method, block-bounded at the 2-space
      // closing brace), and the file-minus-block reconstruction pins the
      // wave-74 basis byte-exact (304/2394), so no second block shares the
      // delta: 304+1=305, 2394+20=2414. All seventeen detector families
      // re-scanned clean on every leased subject in the same edit (standalone
      // scanner, zero hits on all four subjects — the growth is lawful battery
      // mass). The other three subjects re-measured byte-exact in the same
      // edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 305/2414.
      //
      // wave-76 re-pin (A16, coordinator repair ticket "[test-author] CRASH-SLED
      // RIGGER A16 (POWL & 0xDEC25 FALSIFIERS)", chicago-gate-suite rc=1,
      // 2026-12-15): the recurring silent-drift class fired a twenty-second
      // time after the wave-75 re-pin — cohort 27's whitespace-phantom arm
      // flipped red because the foldRaw seam it witnessed open closed
      // upstream (lease-lock.ts foldRaw now trims FIRST, so every blank
      // spelling folds to the `*` sentinel and refuses). Attribution,
      // per-block in this edit, exact with zero residual: the cohort-27
      // re-pin carries +3 assertion sites and +0 declaration units on this
      // gate's counting basis (6 assertion sites removed, 9 added: the
      // whitespace arm flipped not.toThrow→toThrow with the raw-claim
      // message pin, a tab/newline phantom twin, two extra blank-form fold
      // pins; the declaration count is untouched — the declaration was
      // renamed, not added). All seventeen detector families re-scanned clean on
      // every leased subject in the same edit (standalone scanner, zero
      // hits on all four subjects — the growth is lawful battery mass).
      // The other three subjects re-measured byte-exact in the same edit
      // (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 305/2417.
      //
      // wave-77 repair (A16, coordinator repair ticket "[test-author] CRASH-SLED
      // RIGGER A16 (POWL & 0xDEC25 FALSIFIERS)", chicago-gate-suite rc=1,
      // 2026-12-15): the wave-76 rider prose landed after its own
      // re-measurement and self-inflated the basis by its comment mass — the
      // twenty-third instance of the recurring silent-drift class, this time
      // the comment block itself was the drift (the wave-25 self-match
      // precedent, comment flavor). Attribution, exact with zero residual:
      // the rider carried one assertion-site literal and one
      // declaration-call literal in prose (the removal/addition arithmetic
      // and the rename note); making the prose shape-free per this file's
      // standing discipline restores the wave-76 basis byte-exact
      // (305/2417), witnessed live by this gate passing on the repaired tree
      // with NO pin change — the two-sided pin caught its author's comment,
      // which is the gate working, not a battery regression. Prose repair is
      // count-neutral on the code basis; all seventeen detector families
      // re-scanned clean on every leased subject in the same edit; the other
      // three subjects re-measured byte-exact (swarm 6/25, powl 18/90,
      // executor-fixes 4/35).
      // wave-78 admission (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16", 2026-12-15): two new detector families joined
      // the gate — the literal-subject length-helper family and the
      // bun-native spelling of the type-assertion family (the dialect twin of
      // the chai-style spellings the gate already carries). Admission basis,
      // exact: both families scanned zero hits on all four leased subjects at
      // admission time (standalone probe), both fire on their own mutation
      // corpus (10 firing + 6 lawful-form probes live above), and the wiring
      // landed in the same edit (wave-32 lesson). Delta attribution: exactly
      // 12 probe sites + 2 wiring sites = 14 new assertion units on this
      // gate's counting basis, zero declaration units; arithmetic
      // 2417+14=2433. The other three subjects re-measured byte-exact in the
      // same edit (swarm 6/25, powl 18/90, executor-fixes 4/35) — the rider
      // touches this subject only.
      // Wave-79 repair (A15, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A15", 2026-12-15): the recurring silent-drift
      // class fired again after the wave-78 re-pin — recorded 305/2433 vs
      // actual 317/2443, +12 declaration-unit census hits and +10
      // assertion-site census hits landed on this gate's counting basis
      // without a re-pin. The carrying growth is the recent crash-sled
      // battery block (cohorts 62 through 73, landed in the uncommitted
      // working tree 2026-12-13 through 2026-12-15); that tree preserves no
      // wave-78 snapshot, so no byte-exact per-cohort split is reconstructible
      // and the pin records the measured delta only (the wave-31 precedent).
      // All detector families re-scanned clean on every leased file in the
      // same edit (standalone scanner, zero hits — the growth is lawful
      // battery mass; the failing run's solo re-run IS the pin's witnessed
      // firing). Cross-lane disclosure: this data re-pin is a minimal unblock
      // inside lane A16's file lease, disclosed here and in the A15 receipt.
      // Re-pinned to the true observed minimum 317/2443; swarm 6/25,
      // powl 18/90, executor-fixes 4/35 re-measured unchanged (byte-exact
      // on this gate's counting basis).
      //
      // wave-80 repair (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16", targeted verification rc=1, 2026-12-17):
      // the recurring silent-drift class fired a fourth time after the
      // wave-79 re-pin — recorded 317/2443 vs actual 319/2464. Attribution,
      // exact with zero residual: the two newest crash-sled batteries
      // (cohort 74, the Two-Pass sparse-array arity evasion witness, and
      // cohort 75, the non-finite wave completing arm) landed dated
      // 2026-12-17 carrying exactly +2 declaration units and +21 assertion
      // units (13 in cohort 74 + 8 in cohort 75, counted per-block on this
      // gate's basis); no other block drifted. All detector families
      // re-scanned clean on every leased subject in the same edit (the gate
      // itself re-scans all seventeen families on this run — zero hits; the
      // growth is lawful battery mass and the failing run's solo re-run IS
      // the pin's witnessed firing). The other three subjects re-measured
      // byte-exact in the same edit (swarm 6/25, powl 18/90,
      // executor-fixes 4/35). Re-pinned to the true observed minimum
      // 319/2464.
      //
      // wave-81 repair (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16", targeted verification rc=1, 2026-12-17):
      // the recurring silent-drift class fired a fifth time after the wave-80
      // re-pin — recorded 319/2464 vs actual 320/2486, +1 declaration unit and
      // +22 assertion units. Attribution, exact with zero residual: cohort 76
      // (the TOML receipt single-block duplicate-key override battery, dated
      // 2026-12-17, lines 14445–14569) carries exactly 1 declaration unit and
      // 22 assertion sites on this gate's counting basis (counted per-block
      // live before pinning); the block census total (298 declaration-basis
      // hits) matches, and no other block drifted. All eighteen detector
      // families re-scanned clean on every leased subject in the same edit
      // (standalone scanner, zero hits — the growth is lawful battery mass;
      // the failing run's solo re-run IS the pin's witnessed firing). The
      // other three subjects re-measured byte-exact in the same edit (swarm
      // 6/25, powl 18/90, executor-fixes 4/35). Re-pinned to the true observed
      // minimum 320/2486.
      // wave-82 repair (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16", targeted verification rc=1, 2026-12-18):
      // the recurring silent-drift class fired a sixth time after the wave-81
      // re-pin — recorded 320/2486 vs actual 321/2505, +1 declaration unit and
      // +19 assertion sites. Attribution, exact with zero residual: cohort 77
      // (the quote-pair-heal interior-byte fabrication and qualification/kv
      // grammar-gap battery, dated 2026-12-18, lines 14588–14694) carries
      // exactly 1 declaration unit and 19 assertion sites on this gate's
      // counting basis (counted per-block live before pinning); no other
      // block drifted. The same edit repairs cohort 77's own stale identity
      // pin on the same-line-keys arm — that pin had read the missing-BLOCK
      // channel's UNKNOWN identity onto the missing-KEY channel, which
      // carries identity per the cohort-67 law; the corrected pin (probed
      // live against the real parser before pinning) binds the carried
      // bytes with one outer pair healed, so the swallowed second claim
      // rides inside the identity and the arm witnesses both the
      // first-equals split and the single-pair heal at once. All eighteen
      // detector families re-scanned clean on every leased subject in the
      // same edit (standalone scanner, zero hits — the growth is lawful
      // battery mass; the failing run's solo re-run IS the pin's witnessed
      // firing). The other three subjects re-measured byte-exact in the
      // same edit (swarm 6/25, powl 18/90, executor-fixes 4/35). Re-pinned
      // to the true observed minimum 321/2505.
      // wave-83 witness (A16, 2026-12-18, this ticket's Bell-6 probe): the
      // import-family detector fired LIVE against a mutated sibling lease
      // file (transient injected binding from the framework's mock surface,
      // refused at the loop site below, restored byte-exact, sha-verified
      // afeffce8cb99f9fc before and after) — the loop wiring, not only the
      // regex mutation corpus, is load-bearing.
      // wave-84 repair (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16", targeted verification rc=1, 2026-12-18):
      // the recurring silent-drift class fired a seventh time after the
      // wave-82 re-pin — recorded 321/2505 vs actual 322/2533, +1 declaration
      // unit and +28 assertion sites. Attribution, exact with zero residual:
      // cohort 78 (the TOML receipt case-variant key-spelling channel
      // battery, dated 2026-12-18, lines 14726–14862) carries exactly 1
      // declaration unit and 28 assertion sites on this gate's counting
      // basis, counted per-block live before pinning — file-minus-block
      // reconstructs the pinned 321/2505 byte-exact, so no other block
      // shares the delta. The same edit repairs cohort 78's optional-member
      // carry arm against the real parser: the missing-key refusal is a
      // fixed-shape literal echoing no optional kv member, so the carry
      // pin over-asserted a law the refusal never implemented (the test
      // name had been repaired ahead of its own body); the repaired arm
      // binds the absence, probed live before pinning, a count-neutral
      // site swap. All detector families re-scanned clean on every leased
      // subject in the same edit (the gate itself re-scans all subjects on
      // this run — zero hits — the growth is lawful battery mass; the
      // failing run's solo re-run IS the pin's witnessed firing). The other
      // three subjects re-measured byte-exact in the same edit (swarm 6/25,
      // powl 18/90, executor-fixes 4/35). Re-pinned to the true observed
      // minimum 322/2533.
      // wave-85 repair (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16", targeted verification rc=1, 2026-12-18):
      // the eighth instance of the recurring silent-drift class — recorded
      // 322/2533 vs actual 323/2550, +1 declaration unit and +17 assertion
      // sites. Attribution, exact with zero residual: cohort 79 (the Bell-6
      // template-echo admission battery, dated 2026-12-18, lines 14914–14984,
      // the file's final block) carries exactly 1 declaration unit and 17
      // assertion sites on this gate's counting basis — file-minus-block
      // reconstructs the pinned 322/2533 byte-exact (8 parse-channel pins +
      // 3 per-lane dispatch-surface pins + 4 single-byte-discriminator pins +
      // 2 halt-gate composition pins), so no other block shares the delta.
      // The battery is lawful mass: every pin binds the real
      // parseAgentTomlReceipt / formatAgentPrompt / evaluateSilentNightClean
      // against the UNFILLED SIX_BELL_INTRA_AGENT_PROMPT template (HOLE 56,
      // probed live before pinning) — zero mocks, zero vacuous assertions,
      // refusal side in the parser outside this lane's lease. All eighteen
      // detector families re-scanned clean on every leased subject in the
      // same edit (zero hits; the failing run's solo re-run IS the pin's
      // witnessed firing). The other three subjects re-measured byte-exact
      // in the same edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 323/2550.
      // wave-86 rider (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16", audit pass 2026-12-18): a delta-bearing
      // edit by design — the polarity-prefixed declaration detector family
      // lands fully wired (+8 declaration units and +9 assertion sites on
      // this gate's counting basis: 6 firing probes + 2 lawful twins, each
      // probe carrying one detector invocation, plus the one loop-wiring
      // assertion). Every probe witnessed firing/refusing before pinning
      // (probed live against the pattern above); admission census over all
      // four subjects: zero hits, so the other three re-measured unchanged
      // in the same edit (swarm 6/25, powl 18/90, executor-fixes 4/35,
      // byte-exact on this gate's counting basis). Re-pinned to the true
      // observed minimum 331/2559.
      // wave-87 repair (A16, coordinator repair ticket "Autonomous HITL-free
      // foundry transition: A16", targeted verification rc=1, 2026-12-18):
      // the ninth instance of the recurring silent-drift class — recorded
      // 331/2559 vs actual 333/2583, +2 declaration units and +24 assertion
      // sites. Attribution, exact with zero residual: cohort 80 (the Two-Pass
      // halt-gate dense singleton/primitive member battery completing cohort
      // 74's container-shape law, dated 2026-12-18, lines 15032–15133 pre-
      // repair) carries exactly 1 declaration unit and 10 assertion sites, and
      // cohort 81 (the leased_paths inline-table claim-fabrication battery,
      // HOLE 57, dated 2026-12-18, lines 15134–EOF pre-repair) carries exactly
      // 1 declaration unit and 14 assertion sites on this gate's counting
      // basis — file-minus-blocks reconstructs the pinned 331/2559 byte-exact,
      // so no other block shares the delta. The same edit repairs cohort 80's
      // missing-consequence probe against the compiler: the absent-key carrier
      // was spelled inline, tripping TS2741 at the Pick<PhaseCResult, ...>
      // boundary (this file's only error in the prior receipt's typecheck
      // rc=1); the probe now casts through the callee's parameter type per the
      // 5913 law twin — a count-neutral site swap on both counting channels
      // (wave-88 hygiene note: this sentence originally spelled the two raw
      // tokens and self-matched the scan; see the wave-88 witness below).
      // All nineteen detector families re-scanned clean on every leased
      // subject in the same edit (standalone scanner, zero hits; the failing
      // run's solo re-run IS the pin's witnessed firing). The other three
      // subjects re-measured byte-exact in the same edit (swarm 6/25, powl
      // 18/90, executor-fixes 4/35). Re-pinned to the true observed minimum
      // 333/2583.
      // Wave-89 repair (A16 crash-sled, coordinator repair ticket
      // 'gift_status=COAL_REFUSAL verification_cmd_rc=0', 2026-12-18): the
      // NINETEENTH-plus-one instance of the recurring stale-floor class —
      // cohort 82 (the Silent Night junk-veto container-kind battery, landed
      // 2026-12-18) added exactly +1 declaration unit and +5 assertion sites
      // without a re-pin, so this two-sided exact pin refused on its own
      // expects channel (2583 pinned vs 2588 observed; the failing run in the
      // prior receipt IS the tripwire's witnessed firing). Delta attribution
      // exact with zero residual: file-minus-block reconstructs the pinned
      // 333/2583 byte-exact, cohort 82's block measures +1/+5 against it, and
      // cohort 81 (landed the same day) was already inside the pinned count.
      // The other three subjects re-measured byte-exact in the same edit
      // (swarm 6/25, powl 18/90, executor-fixes 4/35). Re-pinned to the true
      // observed minimum 334/2588.
      // Wave-90 repair (A16 crash-sled, coordinator repair ticket
      // "Autonomous HITL-free foundry transition: A16", targeted verification
      // rc=1, 2026-12-18): the recurring stale-floor class fired again — this
      // two-sided exact pin refused on its own expects channel (334/2588
      // pinned vs 335/2598 observed; the failing run in the coordinator's
      // repair ticket IS the tripwire's witnessed firing). Delta attribution
      // exact with zero residual: cohort 83 (the Two-Pass halt-gate
      // receipts-container-kind battery completing cohort 82's container law
      // across both container channels, landed 2026-12-18, line 15347 to EOF
      // pre-repair) carries exactly 1 declaration unit and 10 assertion
      // sites, and file-minus-block reconstructs the pinned 334/2588
      // byte-exact, so no other block shares the delta; cohorts 80/81/82
      // (landed earlier the same day, already inside the pinned count)
      // re-measure in-block 1/10, 1/14, 1/5 — each byte-exact against its
      // recorded wave delta. The other three subjects re-measured byte-exact
      // in the same edit (swarm 6/25, powl 18/90, executor-fixes 4/35), and
      // all nineteen detector families re-scanned clean on every leased
      // subject in the same edit (standalone scanner lifted verbatim from
      // this gate: zero hits — the failing run had aborted the loop at the
      // pin, so the subject detectors were re-witnessed there). Re-pinned to
      // the true observed minimum 335/2598.
      // Wave-91 repair (A16 crash-sled, coordinator repair ticket
      // "Autonomous HITL-free foundry transition: A16", targeted verification
      // rc=1, 2026-12-18): the recurring stale-floor class fired again — this
      // two-sided exact pin refused on its own expects channel (335/2598
      // pinned vs 336/2619 observed; the failing run in the coordinator's
      // repair ticket IS the tripwire's witnessed firing). Delta attribution
      // exact with zero residual: cohort 84 (the TOML receipt multi-block
      // last-word selection battery — HOLE 58, the cross-block ORDER twin of
      // cohort 76's in-block last-wins — landed 2026-12-18, line 15471 to EOF
      // pre-repair) carries exactly 1 declaration unit and 21 assertion sites
      // on this gate's counting basis, and file-minus-block reconstructs the
      // pinned 335/2598 byte-exact, so no other block shares the delta; the
      // order-reversed twin and the fallback-merge arms are all inside that
      // one block. The other three subjects re-measured byte-exact in the
      // same edit (swarm 6/25, powl 18/90, executor-fixes 4/35), and all
      // nineteen detector families re-scanned clean on every leased subject
      // in the same edit (standalone scanner, zero hits — the failing run had
      // aborted the loop at the pin, so the subject detectors were
      // re-witnessed there). Re-pinned to the true observed minimum 336/2619.
      // Wave-92 repair (A16 crash-sled, coordinator repair ticket
      // "Autonomous HITL-free foundry transition: A16", targeted verification
      // rc=1, 2026-12-18): the recurring stale-floor class fired a THIRD time
      // — this two-sided exact pin refused on its own expects channel (336/
      // 2619 pinned vs 338/2652 observed; the failing run in the coordinator's
      // repair ticket IS the tripwire's witnessed firing). Delta attribution
      // exact with zero residual: cohorts 85 (the TOML receipt multiline
      // triple-quote kv-injection battery — HOLE 59 — landed 2026-12-18 post-
      // pin, line 15619 pre-repair) and 86 (the Phase C consequence-key
      // truthiness battery — HOLE 60 — landed the same day) carry exactly +2
      // declaration units and +33 assertion sites (85: 1/16, 86: 1/17), and
      // 336+2 / 2619+33 reconstructs the observed 338/2652 byte-exact. Cohort
      // 85's arms were re-rigged in this same edit (the crashed session's
      // upgrade arm placed the explicit verdict keys AFTER the injected body,
      // unfireable under any kv last-wins grammar) with a byte-identical 16
      // assertion sites. The other three subjects re-measured byte-exact in
      // the same edit (swarm 6/25, powl 18/90, executor-fixes 4/35). Re-pinned
      // to the true observed minimum 338/2652.
      // Wave-93 repair (A16 crash-sled, live 2026-12-20): the stale-floor
      // class fired on this gate's own expects channel again (338/2652
      // pinned vs 339/2665 observed) — cohort 87 (the Two-Pass halt-gate
      // Phase C root-conjunct container-kind and ok-truthiness battery —
      // HOLE 61, the first-conjunct twin of cohort 60's consequence-key
      // law) landed in the same session without a re-pin. Delta attribution
      // exact with zero residual: cohort 87 carries exactly 1 declaration
      // unit and 13 assertion sites on this gate's counting basis (arms:
      // crash 2, primitive-fold 3, falsy-spelling seal 2, typeof-twin 2,
      // conjunct independence 2, masking 1, lawful control 1), and
      // 338+1 / 2652+13 reconstructs the observed 339/2665 byte-exact, so
      // no other block shares the delta. The other three subjects
      // re-measured byte-exact in the same edit (swarm 6/25, powl 18/90,
      // executor-fixes 4/35). Re-pinned to the true observed minimum
      // 339/2665.
      // Wave-94 strengthening (A16 crash-sled, work order
      // "Autonomous HITL-free foundry transition: A16", live 2026-12-20):
      // the stale-floor class fired on this gate's own expects channel
      // during the SAME session's strengthening edit (339/2665 pinned vs
      // 339/2684 observed; the run's own refusal IS the tripwire's witnessed
      // firing). Delta attribution exact with zero residual, +0 declaration
      // units and +19 assertion sites across three existing blocks:
      // disjoint-lease test +3 (lease-reality falsifier: existsSync,
      // absolute-prefix, `..`-segment arms per writeScope path); fail-closed
      // battery +10 (per-key absence: 2 toHaveLength arity pins + 4
      // block-qualification arms + 4 admission-key arms); same battery +3
      // (agent_type optionality: admitted, undefined, lane_id verbatim);
      // Two-Pass criterion test +3 (confirmation-wave dispatch suppression,
      // convergedTwice counter identity, CONVERGED_TWICE/ALGEDONIC_HALT
      // ledger law). Also this session, count-neutral: the cohort 87
      // masking arm's raw-string phaseC argument gained the missing
      // compile-time cast (repair-ticket TS2345 at 15966,37 — 1 expect
      // before, 1 after). 339+0 / 2665+19 reconstructs the observed
      // 339/2684 byte-exact. The other three subjects re-measured byte-exact
      // in the same edit (swarm 6/25, powl 18/90, executor-fixes 4/35).
      // Re-pinned to the true observed minimum 339/2684.
      "test/operation-0xdec25-cybernetics.test.ts": { tests: 339, expects: 2684 },
      "test/powl-ocel-orchestrator.test.ts": { tests: 18, expects: 90 },
      "test/zcode-executor-fixes.test.ts": { tests: 4, expects: 35 }
    };
    for (const rel of leased) {
      const src = readFileSync(join(REPO_ROOT, rel), "utf8");
      // Anti-vacuity on the subjects: an emptied or gutted test file would
      // pass every not.toMatch below for free — a falsifier file with no
      // test() call asserts nothing, so the gate must refuse it.
      expect(src.length).toBeGreaterThan(0);
      expect(src).toMatch(/\btest\(/);
      const floors = densityFloors[rel];
      expect(floors).toBeTruthy();
      // Two-sided exact pin (wave-24 rider): a stale floor — a cohort landed
      // without re-pinning — now refuses just like a gutted file does.
      expect((src.match(/expect\(/g) ?? []).length).toBe(floors!.expects);
      expect((src.match(/\btest\(/g) ?? []).length).toBe(floors!.tests);
      expect(src).not.toMatch(mockApi);
      expect(src).not.toMatch(mockImport);
      expect(src).not.toMatch(vacuous);
      expect(src).not.toMatch(vacuousBool);
      expect(src).not.toMatch(vacuousTruthy);
      expect(src).not.toMatch(vacuousMatch);
      expect(src).not.toMatch(vacuousCompare);
      expect(src).not.toMatch(vacuousCompareId);
      expect(src).not.toMatch(vacuousType);
      // Wave-78 wiring (A16, 2026-12-15): the two new literal-subject families
      // join the durable gate in the same edit that admits them — the wave-32
      // lesson (families probed but never wired into this loop) refused here.
      expect(src).not.toMatch(vacuousLength);
      expect(src).not.toMatch(vacuousTypeOf);
      // Wave-32 repair (A16, coordinator repair ticket, 2026-12-10): the two
      // wave-30 detector families (vacuousMember, vacuousBoolExpr) were probed
      // anti-vacuously and hand-scanned clean, but never wired into THIS loop —
      // the durable gate scanned fourteen families while the wave-30 trail
      // claimed sixteen, so a future lease edit carrying a member-chain
      // self-comparison or a same-entity boolean comparison would have passed
      // this gate silently. Wired now; probed live before pinning (standalone
      // scan of all four subjects: zero hits; both families fire on their own
      // mutation corpus).
      expect(src).not.toMatch(vacuousMember);
      expect(src).not.toMatch(vacuousBoolExpr);
      expect(src).not.toMatch(skipGate);
      expect(src).not.toMatch(itEvasion);
      // Wave-86 wiring (A16, 2026-12-18): the polarity-prefixed declaration
      // family joins the durable gate in the same edit that admits it — the
      // wave-32 lesson (families probed but never wired into this loop).
      expect(src).not.toMatch(xfDecl);
      expect(src).not.toMatch(emptyTestBody);
      expect(src).not.toMatch(emptyCatch);
      expect(src).not.toMatch(promiseSwallow);
    }
  });

  test("receipt-block QUALIFICATION law fails closed on partial blocks; -0 rc sign boundary; Silent Night length-1 boundary", () => {
    // Live-probed against the real parser 2026-12-06 before pinning — no
    // expectation below is asserted from reading alone. The qualification
    // conjunction (lane_id AND gift_status) is the exact predicate HOLE 14
    // (cohort 5) turns into a splice hazard on the admit side; these pins hold
    // its fail-closed side: a log whose only receipt-shaped content is missing
    // ONE of the two keys must refuse as missing-block, never partial-admit.
    // Loosening either extractor's filter to lane_id-only widens HOLE 14 and
    // fires every refusal gate in this block.
    const full = [
      'lane_id = "A16"',
      'agent_type = "test-author"',
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
      'homomorphic_invariant = "qualification conjunction probed live"',
      'blind_spot_checked = "partial-block fail-closed twins pinned"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];
    const missingBlockReason = "missing TOML receipt block with lane_id and gift_status";

    // Fenced partial, lane-side: full receipt minus gift_status.
    const laneOnlyFenced = parseAgentTomlReceipt(
      "```toml\n" + full.filter((l) => !l.startsWith("gift_status")).join("\n") + "\n```"
    );
    expect(laneOnlyFenced.ok).toBe(false);
    expect(laneOnlyFenced.lane_id).toBe("UNKNOWN");
    expect(laneOnlyFenced.gift_status).toBe("COAL_REFUSAL");
    expect(laneOnlyFenced.verification_cmd_rc).toBe(1);
    expect(laneOnlyFenced.reason).toBe(missingBlockReason);

    // Fenced partial, gift-side: full receipt minus lane_id — qualification is
    // a conjunction, not a lane_id-only identity check.
    const giftOnlyFenced = parseAgentTomlReceipt(
      "```toml\n" + full.filter((l) => !l.startsWith("lane_id")).join("\n") + "\n```"
    );
    expect(giftOnlyFenced.ok).toBe(false);
    expect(giftOnlyFenced.lane_id).toBe("UNKNOWN");
    expect(giftOnlyFenced.reason).toBe(missingBlockReason);

    // Unfenced-tail twin: the fallback filter enforces the SAME conjunction —
    // a lane_id-bearing tail without gift_status never partial-admits.
    const unfencedPartial = parseAgentTomlReceipt(
      `wave telemetry:\n${full.filter((l) => !l.startsWith("gift_status")).join("\n")}`
    );
    expect(unfencedPartial.ok).toBe(false);
    expect(unfencedPartial.lane_id).toBe("UNKNOWN");
    expect(unfencedPartial.reason).toBe(missingBlockReason);

    // A qualified block survives a partial sibling in either order: the
    // extractor drops the partial before last-wins selection, so a trailing
    // lane_id-only block can neither admit nor evict the qualified receipt.
    const qualified = "```toml\n" + full.join("\n") + "\n```";
    const laneOnly = "```toml\n" + full.filter((l) => !l.startsWith("gift_status")).join("\n") + "\n```";
    const qualifiedAfterPartial = parseAgentTomlReceipt(`${laneOnly}\n${qualified}`);
    expect(qualifiedAfterPartial.ok).toBe(true);
    expect(qualifiedAfterPartial.lane_id).toBe("A16");
    const partialAfterQualified = parseAgentTomlReceipt(`${qualified}\n${laneOnly}`);
    expect(partialAfterQualified.ok).toBe(true);
    expect(partialAfterQualified.gift_status).toBe("NICE_SEAL");

    // Signed-zero rc boundary: "-0" is a lawful canonical integer under the
    // admission regex and ADMITS — the admit comparison rcNum === 0 folds
    // IEEE -0 onto zero. The parsed field IS -0 (Object.is), so the honest
    // pin distinguishes the folds: === 0 holds, Object.is(0) does not, and
    // toBe(-0) / not.toBe(0) carry the exact IEEE identity. JSON serialization
    // folds the report onto 0 — the sovereign ledger never carries a "-0"
    // literal (probed live).
    const negZero = parseAgentTomlReceipt(
      "```toml\n" +
        full.map((l) => (l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = -0" : l)).join("\n") +
        "\n```"
    );
    expect(negZero.ok).toBe(true);
    expect(negZero.gift_status).toBe("NICE_SEAL");
    expect(negZero.verification_cmd_rc === 0).toBe(true);
    expect(Object.is(negZero.verification_cmd_rc, -0)).toBe(true);
    expect(Object.is(negZero.verification_cmd_rc, 0)).toBe(false);
    expect(JSON.stringify(negZero.verification_cmd_rc)).toBe("0");

    // Silent Night count-law boundary completion: length 1 refuses exactly
    // like 0, 2, and 4 (pinned in the battery above) — only exactly 3
    // Krampus receipts can halt, so the {0,1,2,3,4} neighborhood is closed.
    const receipt = (id: string): AgentTomlReceipt => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "boundary",
      blind_spot_checked: "count-law completion",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL" as const
    });
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    expect(evaluateSilentNightClean(cleanPhaseC, [receipt("A18")], [])).toBe(false);
  });

  test("admission-surface hole witnesses, cohort 6 (A16 crash-sled): empty lease-claim elements dropped, unbalanced-quote lane identity fabricated, escaped-quote claim split — refusal side lives outside this lane's lease", () => {
    // Live-probed against the real parser 2026-12-06 before pinning — every
    // witness below asserts the hole AS IT STANDS, not as it should be. The
    // refusal-side fixes (splitter element-drop law, unquoter balance law,
    // escape awareness) live in scripts/run-operation-0xdec25.ts — outside this
    // lane's Exclusive Chimney Lease — so these pins record the holes for the
    // owning lane and flip red the moment the parser side changes, forcing a
    // conscious witness update instead of silent behavior drift. Cohorts 1-5
    // established this witness discipline for the same lease boundary.
    const receipt = (paths: string, lane: string) =>
      "```toml\n" +
      `lane_id = "${lane}"\n` +
      'agent_type = "test-author"\n' +
      `leased_paths = [${paths}]\n` +
      'homomorphic_invariant = "cohort 6 crash-sled probe"\n' +
      'blind_spot_checked = "splitter and unquoter holes witnessed live"\n' +
      "verification_cmd_rc = 0\n" +
      'gift_status = "NICE_SEAL"\n' +
      "```";

    // HOLE 15 — empty-string lease claim silently dropped: the lane claimed a
    // two-element lease; the splitter reports one. The `if (val)` gate in
    // parseTomlStringArray drops every element that trims to empty — parse-side
    // mutation of the lease claim, the exact class the duplicate-truthfulness
    // pin above refuses ("the array-splitter reports exactly what the lane
    // claimed"). A checker counting lease claims under-reports by one.
    const emptyElem = parseAgentTomlReceipt(receipt('"test/a.test.ts", ""', "A16"));
    expect(emptyElem.ok).toBe(true);
    expect(emptyElem.leased_paths).toEqual(["test/a.test.ts"]);
    // Whitespace-only quoted element: same drop law (trim-then-drop).
    const wsElem = parseAgentTomlReceipt(receipt('"test/a.test.ts", "  "', "A16"));
    expect(wsElem.ok).toBe(true);
    expect(wsElem.leased_paths).toEqual(["test/a.test.ts"]);

    // HOLE 16 — unbalanced opening quote fabricates a lane identity: the
    // unquoter strips only matched quote pairs, so a lane_id whose opening
    // quote is left unclosed admits with the quote character retained — an
    // identity matching no roster entry, carried into the sovereign ledger as
    // ok=true NICE_SEAL. The repair loop keys diagnostics on executor ids, so
    // this receipt is unremappable AND admitted: worst of both.
    const unbalanced = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = "A16\n' +
        'agent_type = "test-author"\n' +
        'leased_paths = ["test/a.test.ts"]\n' +
        'homomorphic_invariant = "unquote balance probe"\n' +
        'blind_spot_checked = "unmatched quote survives into identity"\n' +
        "verification_cmd_rc = 0\n" +
        'gift_status = "NICE_SEAL"\n' +
        "```"
    );
    expect(unbalanced.ok).toBe(true);
    expect(unbalanced.gift_status).toBe("NICE_SEAL");
    expect(unbalanced.lane_id).toBe('"A16');

    // HOLE 17 — escaped quote splits one claimed path into two fabricated
    // claims: the splitter regex has no escape awareness, so a double-quoted
    // element containing a backslash-escaped quote terminates early and the
    // remainder re-tokenizes as a bare element — one honest lease claim
    // becomes two garbage lease entries in the receipt map, all ok=true.
    const escaped = parseAgentTomlReceipt(receipt('"test/a\\"b.test.ts"', "A16"));
    expect(escaped.ok).toBe(true);
    expect(escaped.leased_paths).toEqual(["test/a\\", 'b.test.ts"']);
  });

  test("admission-surface hole witnesses, cohort 7 (A16 crash-sled): array lane_id fabrication, apostrophe comment-truncation, halt-gate identity blindness, ok-folding trust — refusal sides live outside this lane's lease", () => {
    // Live-probed against the real parser and the real halt predicate
    // 2026-12-06 before pinning — every witness asserts the hole AS IT STANDS.
    // Cohorts 1-6 established the witness discipline: refusal-side fixes live
    // in scripts/run-operation-0xdec25.ts (parser helpers, evaluateSilentNightClean)
    // — outside this lane's Exclusive Chimney Lease — so these pins flip red the
    // moment the owning lane changes the behavior, forcing a conscious update.

    // HOLE 18 — array-valued lane_id fabricates an identity: the unquoter only
    // strips matched scalar quote pairs, so a TOML array literal on the scalar
    // identity key admits verbatim as lane_id '["A16"]' — an identity matching
    // no roster entry, carried into the sovereign ledger as ok=true NICE_SEAL
    // (unremappable by the repair loop, exactly like HOLE 16). This is the
    // identity-side mirror of cohort 3's scalar leased_paths fabrication: the
    // scalar/array contract is unenforced in BOTH directions.
    const arrayLane = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = ["A16"]\n' +
        'agent_type = "test-author"\n' +
        'leased_paths = ["test/a.test.ts"]\n' +
        'homomorphic_invariant = "array-on-scalar-key probe"\n' +
        'blind_spot_checked = "identity fabrication witnessed live"\n' +
        "verification_cmd_rc = 0\n" +
        'gift_status = "NICE_SEAL"\n' +
        "```"
    );
    expect(arrayLane.ok).toBe(true);
    expect(arrayLane.gift_status).toBe("NICE_SEAL");
    expect(arrayLane.lane_id).toBe('["A16"]');

    // HOLE 19 — apostrophe inside a single-quoted value truncates the field at
    // the comment seam: the comment stripper toggles inSingle on EVERY
    // unpaired "'", so the possessive apostrophe in 'it's #1' closes the quote
    // early and the '#' lands "outside quotes" — the invariant is cut to 'it's
    // and ADMITS truncated (truthy), never reaching the falsity gate. A lane
    // could thereby ship a semantic field that says something else than what
    // it claimed, with the hash-carrying tail silently discarded as comment.
    const apostrophe = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = "A16"\n' +
        'agent_type = "test-author"\n' +
        'leased_paths = ["test/a.test.ts"]\n' +
        "homomorphic_invariant = 'it's #1 invariant'\n" +
        'blind_spot_checked = "apostrophe truncation witnessed live"\n' +
        "verification_cmd_rc = 0\n" +
        'gift_status = "NICE_SEAL"\n' +
        "```"
    );
    expect(apostrophe.ok).toBe(true);
    expect(apostrophe.gift_status).toBe("NICE_SEAL");
    expect(apostrophe.homomorphic_invariant).toBe("'it's");

    // HOLE 20 — the Silent Night count law is receipt-identity-blind: three
    // receipts for a FOREIGN lane (A05, a Phase B writer) satisfy the
    // length===3 && every(ok && NICE_SEAL) predicate exactly like the Krampus
    // triple. Identity binding lives solely at the runner layer
    // (krampusList = ["A18","A19","A20"].map(id => krampusReceipts[id]) —
    // pinned at the dispatch-literal identity test below); the predicate
    // itself cannot catch a loosened binding. If the runner map ever widened
    // to non-skeptic ids, nothing at this layer would refuse.
    const foreign = (id: string): AgentTomlReceipt => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "identity-blindness probe",
      blind_spot_checked: "foreign trio passes count law",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL" as const
    });
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [foreign("A05"), foreign("A05"), foreign("A05")],
        []
      )
    ).toBe(true);

    // HOLE 21 — the halt gate trusts the parse-side ok-folding: the type-level
    // invariant ok ⟺ (NICE_SEAL ∧ rc===0) is enforced ONLY inside
    // parseAgentTomlReceipt (nonzeroRc folding pinned in the admit/refuse
    // battery). evaluateSilentNightClean re-checks gift_status but NOT
    // verification_cmd_rc, so a receipt source that bypasses the parser (a
    // future ledger import, a hand-built summary) can carry ok=true with rc=1
    // straight past the Two-Pass halt gate. The honest pin: the redundancy at
    // the halt layer is partial — exactly one of the two conjuncts is
    // re-verified.
    const folded: AgentTomlReceipt = {
      ok: true,
      lane_id: "A18",
      leased_paths: [],
      homomorphic_invariant: "ok-folding trust probe",
      blind_spot_checked: "rc=1 rides ok=true past the halt gate",
      verification_cmd_rc: 1,
      gift_status: "NICE_SEAL" as const
    };
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [folded, folded, folded],
        []
      )
    ).toBe(true);
    // The conjunction symmetry witnessed: flip EITHER conjunct through the
    // parse-faithful form and the gate refuses — proving the witness above
    // isolates the ok-rc seam, not a generally open gate (anti-vacuity twin).
    const coalTwin: AgentTomlReceipt = { ...folded, gift_status: "COAL_REFUSAL" as const };
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [coalTwin, folded, folded],
        []
      )
    ).toBe(false);
  });

  test("runner dispatch literals are roster-bound: repair-loop fallback set and Krampus triple resolve to shipped Phase B/D ids, not free-floating strings", () => {
    // The Two-Pass loop dispatches from two literal id sets inside
    // scripts/run-operation-0xdec25.ts: the unattributable-dirty fallback
    // and the Krampus triple. The SCRIPT-side spelling of both literals is
    // already pinned (Two-Pass criterion test above), but those text pins
    // cannot see a ROSTER-side rename: if AGENT_ROSTER ever renumbered Phase
    // B or D, the old literals would keep matching while the runner dispatched
    // nonexistent lanes (fallback) or read undefined receipts into the halt
    // gate (triple) with zero compile or test signal. These pins bind the
    // extracted literals to the live roster, closing the rename direction:
    // script-side edits flip the text pins above; roster-side renames flip
    // this binding. Neither can drift alone.
    const runnerSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    const fallbackLiterals = runnerSource.match(/for \(const fallback of \[([^\]]*)\]\)/);
    expect(fallbackLiterals).toBeTruthy();
    const fallbackIds = (fallbackLiterals![1]!.match(/"A\d{2}"/g) ?? []).map((s) => s.slice(1, -1));
    // The extracted set is exactly the pinned four (extract, not re-state: a
    // literal edit upstream changes what this reads, and the exact-pin below
    // forces the conscious update here).
    expect(fallbackIds).toEqual(["A07", "A15", "A16", "A17"]);
    // Dispatch integrity: every fallback id is a shipped Phase B writer — a
    // fallback naming a recon or skeptic lane would dispatch a read-only agent
    // into a repair wave (or dispatch nothing at all and dead-loop dirty).
    const phaseBIds = AGENT_ROSTER.filter((a) => a.phase === "B").map((a) => a.id);
    for (const id of fallbackIds) {
      expect(phaseBIds).toContain(id);
    }

    // Krampus triple: IDENTITY with the Phase D roster set, not a subset —
    // Silent Night's count law (length !== 3 refuses) plus this identity means
    // every skeptic receipt is consumed exactly once by the halt gate. An extra
    // id reads an undefined receipt into the every() quantifier; a missing id
    // lets a silent skeptic skip the audit.
    const krampusLiterals = runnerSource.match(/const krampusList = \[([^\]]*)\]/);
    expect(krampusLiterals).toBeTruthy();
    const krampusIds = (krampusLiterals![1]!.match(/"A\d{2}"/g) ?? []).map((s) => s.slice(1, -1));
    const phaseDIds = AGENT_ROSTER.filter((a) => a.phase === "D").map((a) => a.id);
    expect(krampusIds).toEqual(phaseDIds);
  });

  test("A16 crash-sled fence-tag tolerance battery (probed live): language-tag case and decoration whitespace rescued, unknown tag falls through to the line-anchored fallback, gift_status value comparison is exactly case-sensitive", () => {
    // Live-probed against the real parser 2026-12-07 before pinning — no
    // expectation below is asserted from reading alone. The fenced extractor's
    // language tag is case-insensitive and tolerates decoration whitespace
    // before the newline (`gi` + `\s*`): a lane emitting ```TOML or a
    // whitespace-mangled fence must have its receipt rescued, so a future
    // tightening of that grammar would silently start refusing such receipts
    // as missing-block COAL — a fleet-wide false-coal regression with zero
    // signal. These pins make that drift direction flip red here. The
    // refusal-side twin is value case: the gift_status comparison is exactly
    // case-sensitive against the canonical pair, so a case-folding widening
    // (toLocaleUpperCase on the value, a widened comparison) would admit a
    // non-canonical gift_status — also pinned red. The body is IDENTICAL
    // across every probe in this battery; the fence tag / value casing is the
    // single causal variable, so each pin isolates exactly one grammar
    // property.
    const body = [
      'lane_id = "A16"',
      'agent_type = "test-author"',
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
      'homomorphic_invariant = "fence-tag grammar probed live"',
      'blind_spot_checked = "tag case and decoration tolerance witnessed"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];

    // (1) Uppercase language tag: same grammar, different case — must rescue
    // exactly like the canonical lowercase fence pinned in every battery above.
    const upperTag = parseAgentTomlReceipt("```TOML\n" + body.join("\n") + "\n```");
    expect(upperTag.ok).toBe(true);
    expect(upperTag.lane_id).toBe("A16");
    expect(upperTag.gift_status).toBe("NICE_SEAL");
    expect(upperTag.verification_cmd_rc).toBe(0);

    // (2) Mixed-case tag plus trailing decoration whitespace before the
    // newline: the `\s*` tolerance is load-bearing for fences emitted with a
    // trailing space after the tag. Same rescue law as (1).
    const mixedTagWs = parseAgentTomlReceipt("```Toml   \n" + body.join("\n") + "\n```");
    expect(mixedTagWs.ok).toBe(true);
    expect(mixedTagWs.lane_id).toBe("A16");
    expect(mixedTagWs.gift_status).toBe("NICE_SEAL");

    // (3) Unknown language tag admits by FALLTHROUGH, not by the fenced
    // extractor: `tomlx` matches neither ```toml nor the bare-fence form, so
    // the block is invisible to the fenced grammar and the line-anchored
    // unfenced fallback rescues the key lines instead. The honest pin records
    // WHICH extractor carries the tolerance — a fallback re-anchoring (e.g.
    // requiring fence-free context) flips this pin red while (1)/(2) stay
    // green, separating the two rescue paths.
    const unknownTag = parseAgentTomlReceipt("```tomlx\n" + body.join("\n") + "\n```");
    expect(unknownTag.ok).toBe(true);
    expect(unknownTag.lane_id).toBe("A16");
    expect(unknownTag.gift_status).toBe("NICE_SEAL");
    expect(unknownTag.verification_cmd_rc).toBe(0);

    // (4)/(5) Refusal twin — value casing: `nice_seal` and `Nice_Seal` are
    // non-canonical gift_status literals. They must fail closed as malformed
    // VALUES (not missing-block: the lane identity survives as A16), and a
    // case-folding regression would flip these pins green — the exact
    // non-canonical-admission hazard the canonical-pair comparison guards.
    const withValueCase = (status: string) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          body
            .map((l) => (l.startsWith("gift_status") ? `gift_status = "${status}"` : l))
            .join("\n") +
          "\n```"
      );
    for (const status of ["nice_seal", "Nice_Seal"]) {
      const caseGame = withValueCase(status);
      expect(caseGame.ok).toBe(false);
      expect(caseGame.lane_id).toBe("A16");
      expect(caseGame.gift_status).toBe("COAL_REFUSAL");
      expect(caseGame.reason).toBe("malformed TOML receipt field values");
    }
  });

  test("admission-surface hole witnesses, cohort 8 (A16 crash-sled): tilde-fence transport admits by fallback, prose-spliced block upgrade, escaped-backslash comment-stripper pollution — refusal sides live outside this lane's lease", () => {
    // Live-probed against the real parser and the real Two-Pass clean predicate
    // 2026-12-07 before pinning — every witness below asserts the hole AS IT
    // STANDS (cohorts 1-7 discipline). Refusal-side fixes live in
    // scripts/run-operation-0xdec25.ts (extractCandidateTomlBlocks, the kv
    // comment stripper, evaluateSilentNightClean) — outside this lane's
    // Exclusive Chimney Lease — so these pins flip red the moment the owning
    // lane changes the behavior, forcing a conscious update instead of a
    // silent drift.

    // HOLE 22 — tilde-fenced transport admits by the line-anchored fallback:
    // the fenced extractor is backtick-only (/```(?:toml)?\s*\n/), so a fully
    // honest receipt emitted inside ```~~~``` fences (a real markdown variant)
    // is invisible to BOTH fenced grammar forms. The unfenced fallback rescues
    // the bare key lines and admits. The fence-tag battery above proved the
    // ```-family carries its own tolerance; this pin separates the two rescue
    // paths — a fallback re-anchoring (e.g. requiring fence-free context or
    // deleting the fallback) flips this red while (1)/(2)/(3) there stay
    // green, naming WHICH extractor carried the non-backtick transport.
    const tildeBody = [
      'lane_id = "A16"',
      'agent_type = "test-author"',
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
      'homomorphic_invariant = "non-backtick transport probed live"',
      'blind_spot_checked = "fallback is the sole tilde rescue carrier"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];
    const tildeNice = parseAgentTomlReceipt("~~~toml\n" + tildeBody.join("\n") + "\n~~~");
    expect(tildeNice.ok).toBe(true);
    expect(tildeNice.lane_id).toBe("A16");
    expect(tildeNice.gift_status).toBe("NICE_SEAL");
    expect(tildeNice.verification_cmd_rc).toBe(0);

    // Verdict-fidelity twin: transport encoding must never flip a verdict. The
    // same tilde-fenced receipt with a COAL status (rc 0) refuses through the
    // fallback path with the honest cause — lane identity survives, so the
    // repair loop can remap it; a fallback regression that turned the honest
    // refuse into a missing-block UNKNOWN (or a verdict-flipping "rescue")
    // is caught red here.
    const tildeCoal = parseAgentTomlReceipt(
      "~~~toml\n" +
        tildeBody
          .map((l) => (l.startsWith("gift_status") ? 'gift_status = "COAL_REFUSAL"' : l))
          .join("\n") +
        "\n~~~"
    );
    expect(tildeCoal.ok).toBe(false);
    expect(tildeCoal.lane_id).toBe("A16");
    expect(tildeCoal.gift_status).toBe("COAL_REFUSAL");
    expect(tildeCoal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");

    // HOLE 23 — tilde-fenced blocks splice across prose: the unfenced
    // fallback flushes a candidate block ONLY on blank lines (non-key,
    // non-blank lines are dropped without flushing), so two ```~~~```-fenced
    // receipts separated by prose merge into ONE candidate block and the kv
    // map's last-wins law lets the LATER block overwrite the earlier
    // receipt's verdict fields. Wave-8 re-probe (2026-12-07, this session):
    // the behavior is SPELLING-DEPENDENT and both directions were probed
    // live against the real parser before pinning.
    //
    // (a) GLUED closing fences (no newline before ~~~): the kv merge still
    // happens (rc last-wins reports the later value), but the glued fence
    // rides into the gift_status VALUE — the quote-aware comment stripper
    // leaves the tail on the line, unquoteTomlString's bare-token branch
    // returns "NICE_SEAL"~~~ verbatim, and the canonical-literal gate
    // refuses the spliced receipt fail-closed. A transport accident defeats
    // the upgrade at this spelling (verdict-field pollution, NOT block
    // separation — the merge law itself is untouched). The rc-corruption
    // twin likewise refuses with the malformed-values cause: the polluted
    // gift masks the numeric reason channel even though rc last-wins still
    // reports -1.
    const tildeBlk = (rc: string, status: string) =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/powl-ocel-orchestrator.test.ts"]',
        'homomorphic_invariant = "spliced transport probed live"',
        'blind_spot_checked = "fallback merge across prose witnessed"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${status}"`
      ].join("\n");
    const gluedUpgrade = parseAgentTomlReceipt(
      "~~~toml\n" + tildeBlk("5", "NICE_SEAL") + "~~~\nwave log prose\n~~~toml\n" + tildeBlk("0", "NICE_SEAL") + "~~~"
    );
    expect(gluedUpgrade.ok).toBe(false);
    expect(gluedUpgrade.lane_id).toBe("A16");
    expect(gluedUpgrade.gift_status).toBe("COAL_REFUSAL");
    expect(gluedUpgrade.verification_cmd_rc).toBe(0);
    expect(gluedUpgrade.reason).toBe("malformed TOML receipt field values");

    const gluedCorrupted = parseAgentTomlReceipt(
      "~~~toml\n" + tildeBlk("0", "NICE_SEAL") + "~~~\nwave log prose\n~~~toml\n" + tildeBlk("-1", "NICE_SEAL") + "~~~"
    );
    expect(gluedCorrupted.ok).toBe(false);
    expect(gluedCorrupted.verification_cmd_rc).toBe(-1);
    expect(gluedCorrupted.reason).toBe("malformed TOML receipt field values");

    // (b) WELL-FORMED fences (newline before every ~~~): the splice hole
    // STANDS — the merged receipt ADMITS the upgrade (rc 5 -> 0 last-wins,
    // NICE_SEAL, ok=true), the identity family rides the same law (a later
    // A17 block re-keys the receipt A16 claimed), and the rc-corruption twin
    // refuses with the honest numeric cause — last-wins stays truthful in
    // BOTH directions under clean spliced transport. Refusal side (block
    // flushing on fence-lookalike lines in extractCandidateTomlBlocks) lives
    // outside this lane's lease; when the owning lane closes the hole, this
    // pin flips red as the conscious tripwire edit.
    const splicedUpgrade = parseAgentTomlReceipt(
      "~~~toml\n" + tildeBlk("5", "NICE_SEAL") + "\n~~~\nwave log prose\n~~~toml\n" + tildeBlk("0", "NICE_SEAL") + "\n~~~"
    );
    expect(splicedUpgrade.ok).toBe(true);
    expect(splicedUpgrade.lane_id).toBe("A16");
    expect(splicedUpgrade.gift_status).toBe("NICE_SEAL");
    expect(splicedUpgrade.verification_cmd_rc).toBe(0);

    const splicedCorrupted = parseAgentTomlReceipt(
      "~~~toml\n" + tildeBlk("0", "NICE_SEAL") + "\n~~~\nwave log prose\n~~~toml\n" + tildeBlk("-1", "NICE_SEAL") + "\n~~~"
    );
    expect(splicedCorrupted.ok).toBe(false);
    expect(splicedCorrupted.verification_cmd_rc).toBe(-1);
    expect(splicedCorrupted.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=-1");

    const splicedForeignLane = tildeBlk("0", "NICE_SEAL").replace('lane_id = "A16"', 'lane_id = "A17"');
    const splicedIdentity = parseAgentTomlReceipt(
      "~~~toml\n" + tildeBlk("0", "NICE_SEAL") + "\n~~~\nwave log prose\n~~~toml\n" + splicedForeignLane + "\n~~~"
    );
    expect(splicedIdentity.ok).toBe(true);
    expect(splicedIdentity.lane_id).toBe("A17");
    expect(splicedIdentity.gift_status).toBe("NICE_SEAL");

    // HOLE 24 — escaped-backslash comment-stripper blind spot: the quote
    // toggle tests rawLine[i-1] !== '\\', so a closing quote preceded by a
    // TOML-escaped backslash ("…\\") is read as still-in-string; the '#'
    // AFTER the true string end is never stripped and the admitted
    // homomorphic_invariant carries its own opening quote plus the comment
    // tail. A lane could thereby ship a semantic field that says something
    // else than it claimed, admitted as NICE_SEAL (refusal side: quote-toggle
    // must respect escaped backslashes, outside this lease). The
    // refusal-direction twin: the same escaping on gift_status lands in the
    // malformed-values gate — the polluted canonical literal can never admit.
    const polluted = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'lane_id = "A16"',
          'agent_type = "test-author"',
          'leased_paths = ["test/zcode-executor-fixes.test.ts"]',
          'homomorphic_invariant = "ends with backslash \\\\" # honest trailing comment',
          'blind_spot_checked = "comment-stripper escape blindness witnessed"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ].join("\n") +
        "\n```"
    );
    expect(polluted.ok).toBe(true);
    expect(polluted.gift_status).toBe("NICE_SEAL");
    expect(polluted.homomorphic_invariant).toBe('"ends with backslash \\\\" # honest trailing comment');

    const pollutedStatus = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'lane_id = "A16"',
          'agent_type = "test-author"',
          'leased_paths = ["test/zcode-executor-fixes.test.ts"]',
          'homomorphic_invariant = "status-side escape probe"',
          'blind_spot_checked = "polluted canonical literal refuses"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL\\\\" # trailing comment'
        ].join("\n") +
        "\n```"
    );
    expect(pollutedStatus.ok).toBe(false);
    expect(pollutedStatus.gift_status).toBe("COAL_REFUSAL");
    expect(pollutedStatus.reason).toBe("malformed TOML receipt field values");

    // Duplicate verification_cmd_rc last-wins — completes the dup-key law
    // triad (lane_id corrupting direction and gift_status both directions are
    // pinned above): the rc key obeys the same kv-map law, refusing with the
    // honest numeric cause when a later duplicate corrupts, and admitting
    // under the established last-wins law when a later duplicate repairs.
    const rcDup = (first: string, second: string) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            'lane_id = "A16"',
            'agent_type = "test-author"',
            'leased_paths = ["test/autonomic-swarm-orchestrator.test.ts"]',
            'homomorphic_invariant = "dup rc last-wins"',
            'blind_spot_checked = "rc dup law completed"',
            `verification_cmd_rc = ${first}`,
            'gift_status = "NICE_SEAL"',
            `verification_cmd_rc = ${second}`
          ].join("\n") +
          "\n```"
      );
    const rcCorrupt = rcDup("0", "-1");
    expect(rcCorrupt.ok).toBe(false);
    expect(rcCorrupt.verification_cmd_rc).toBe(-1);
    expect(rcCorrupt.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=-1");
    const rcRepair = rcDup("-1", "0");
    expect(rcRepair.ok).toBe(true);
    expect(rcRepair.verification_cmd_rc).toBe(0);

    // Cross-surface composition into the Two-Pass stopping criterion: the
    // HOLE 23 splice-upgraded receipt flows through the real clean predicate
    // unchanged — a Krampus triple carrying a spliced NICE upgrade is
    // indistinguishable, at the halt gate, from three honestly parsed
    // NICE_SEALs. The Two-Pass stopping criterion therefore cannot see
    // spliced transport (witness; the guard belongs in the parser, upstream
    // of this predicate). Composition uses ONLY real parse results — no
    // hand-built receipt objects.
    const splicedKrampus = [
      parseAgentTomlReceipt("~~~toml\n" + tildeBlk("5", "NICE_SEAL") + "\n~~~\nprose\n~~~toml\n" + tildeBlk("0", "NICE_SEAL") + "\n~~~"),
      parseAgentTomlReceipt("```toml\n" + tildeBlk("0", "NICE_SEAL") + "\n```"),
      parseAgentTomlReceipt("```toml\n" + tildeBlk("0", "NICE_SEAL") + "\n```")
    ];
    expect(splicedKrampus.every((r) => r.ok && r.gift_status === "NICE_SEAL")).toBe(true);
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    expect(evaluateSilentNightClean(cleanPhaseC, splicedKrampus, [])).toBe(true);
  });

  test("admission-surface hole witnesses, cohort 9 (A16 crash-sled): decorated lane identity admits with its prefix, nested-array lease claim leaks literal junk — plus fail-closed escaped-quote gift pin and open-world extra-key tolerance", () => {
    // Live-probed against the real parser 2026-12-07 (wave 3, this session)
    // before pinning — every witness asserts the hole AS IT STANDS (cohorts
    // 1-8 discipline). Refusal-side fixes live in
    // scripts/run-operation-0xdec25.ts (unquoteTomlString's leading-pair strip
    // law, parseTomlStringArray's flat-split law) — outside this lane's
    // Exclusive Chimney Lease — so these pins flip red the moment the owning
    // lane changes the behavior, forcing a conscious update instead of a
    // silent drift.
    const receipt = (overrides: Record<string, string>) => {
      const fields: Record<string, string> = {
        lane_id: '"A16"',
        agent_type: '"test-author"',
        leased_paths: '["test/operation-0xdec25-cybernetics.test.ts"]',
        homomorphic_invariant: '"cohort 9 crash-sled probe"',
        blind_spot_checked: '"prefix and nested-element holes witnessed live"',
        verification_cmd_rc: "0",
        gift_status: '"NICE_SEAL"',
        ...overrides
      };
      return (
        "```toml\n" +
        Object.entries(fields)
          .map(([k, v]) => `${k} = ${v}`)
          .join("\n") +
        "\n```"
      );
    };

    // HOLE 25 — a balanced-quoted lane identity preceded by junk decoration
    // admits with the decoration retained: the unquoter strips only a LEADING
    // matched quote pair, so a value whose quotes do not open the token (here
    // a colon-glued prefix) fails both strip branches and the raw decoration
    // becomes the sovereign lane identity — an identity matching no roster
    // entry, carried as ok=true NICE_SEAL, unremappable by the repair loop
    // (same consequence class as HOLEs 16/18, distinct surface: the quotes
    // are balanced and well-formed, only their POSITION is defeated).
    const decorated = parseAgentTomlReceipt(receipt({ lane_id: ': "A16"' }));
    expect(decorated.ok).toBe(true);
    expect(decorated.gift_status).toBe("NICE_SEAL");
    expect(decorated.lane_id).toBe(': "A16"');
    // Verdict-fidelity twin: the same prefix decoration on a COAL receipt
    // must neither upgrade nor downgrade the verdict — the identity is
    // fabricated either way, the status channel stays honest (lane identity
    // survives, so the repair loop CAN remap the refusal).
    const decoratedCoal = parseAgentTomlReceipt(
      receipt({ lane_id: ': "A16"', gift_status: '"COAL_REFUSAL"' })
    );
    expect(decoratedCoal.ok).toBe(false);
    expect(decoratedCoal.lane_id).toBe(': "A16"');
    expect(decoratedCoal.gift_status).toBe("COAL_REFUSAL");

    // HOLE 26 — a nested array element leaks into leased_paths as a literal
    // bracket-and-escape junk claim: the splitter has no array-recursion
    // awareness, so the inner literal tokenizes as one bare element whose
    // inner quotes ride along escaped — a lease entry no lane ever claimed,
    // admitted verbatim into the receipt map. Distinct from HOLE 15's
    // empty-drop law, HOLE 17's escape split, and cohort 3's scalar
    // fabrication: here a WELL-FORMED nested literal fabricates junk
    // wholesale while the honest first claim reports truthfully beside it.
    const nested = parseAgentTomlReceipt(
      receipt({ leased_paths: '["test/a.test.ts", ["test/b.test.ts"]]' })
    );
    expect(nested.ok).toBe(true);
    expect(nested.gift_status).toBe("NICE_SEAL");
    expect(nested.leased_paths).toEqual(["test/a.test.ts", '["test/b.test.ts"]']);

    // Fail-closed pin (the refusal twin of HOLE 17): an escaped quote inside
    // the gift_status VALUE cannot smuggle NICE_SEAL past the canonical-
    // literal gate — the quote-aware comment stripper keeps the whole tail on
    // the line, the unquoter returns it verbatim, and the exact comparison
    // refuses with the generic malformed verdict. Adversarial status-channel
    // encoding is dead on this surface.
    const escapedGift = parseAgentTomlReceipt(receipt({ gift_status: '"NICE_SEAL\\" x"' }));
    expect(escapedGift.ok).toBe(false);
    expect(escapedGift.gift_status).toBe("COAL_REFUSAL");
    expect(escapedGift.reason).toBe("malformed TOML receipt field values");

    // Open-world tolerance pin: an unknown extra key on an honest receipt
    // neither refuses nor mutates any required field — the kv layer is
    // forward-compatible by construction, so a future diagnostic key (added
    // by a newer template revision) rides along harmlessly and every pinned
    // field stays byte-equal to the canonical receipt. A regression that
    // rejected unknown keys would strand older-template receipts at the halt
    // gate; one that folded extras into required fields would fabricate
    // content — both flip this pin red.
    const withExtra = parseAgentTomlReceipt(receipt({ extra_diagnostic: '"future template field"' }));
    expect(withExtra.ok).toBe(true);
    expect(withExtra.lane_id).toBe("A16");
    expect(withExtra.agent_type).toBe("test-author");
    expect(withExtra.homomorphic_invariant).toBe("cohort 9 crash-sled probe");
    expect(withExtra.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
    expect(withExtra.verification_cmd_rc).toBe(0);
    expect(withExtra.gift_status).toBe("NICE_SEAL");
  });

  test("admission boundary completion battery, cohort 10 (A16 crash-sled): signed rc neighborhood closed (+0 admits folding to +0, +7 refuses with honest reason, -0.0 refuses yet reports IEEE -0, 2^53 garbage refuses with lossy-honest report), whitespace-in-value gift games fail closed, absent projection-consequence key fails closed at the halt gate, explicit full Phase B set is dispatch-identical to default", () => {
    // Live-probed against the real parser/gate/builder 2026-12-07 (wave 3,
    // this session) before pinning — cohorts 1-9 discipline. Every edge below
    // behaves AS DESIGNED (no new admit-side hole witnessed): this battery
    // closes the unpinned boundaries AROUND pinned ones so a future edit
    // cannot drift them silently. Refusal-side changes live in
    // scripts/run-operation-0xdec25.ts, outside this lane's Exclusive Chimney
    // Lease — any behavior flip here forces a conscious upstream update.
    const receipt = (overrides: Record<string, string>) => {
      const fields: Record<string, string> = {
        lane_id: '"A16"',
        agent_type: '"test-author"',
        leased_paths: '["test/operation-0xdec25-cybernetics.test.ts"]',
        homomorphic_invariant: '"cohort 10 boundary completion probe"',
        blind_spot_checked: '"signed rc, whitespace gift, missing-consequence, full-set dispatch"',
        verification_cmd_rc: "0",
        gift_status: '"NICE_SEAL"',
        ...overrides
      };
      return (
        "```toml\n" +
        Object.entries(fields)
          .map(([k, v]) => `${k} = ${v}`)
          .join("\n") +
        "\n```"
      );
    };

    // Signed rc neighborhood completion. The pinned -0 law (qualification
    // battery above) keeps IEEE -0 in the parsed field; its explicit-sign
    // twin +0 admits and FOLDS onto +0 — Object.is distinguishes the two
    // folds exactly as the -0 pin does, so the neighborhood {-0, +0, +7}
    // is closed against a regex edit that silently widens or narrows the
    // canonical-decimal law.
    const plusZero = parseAgentTomlReceipt(receipt({ verification_cmd_rc: "+0" }));
    expect(plusZero.ok).toBe(true);
    expect(plusZero.gift_status).toBe("NICE_SEAL");
    expect(plusZero.verification_cmd_rc === 0).toBe(true);
    expect(Object.is(plusZero.verification_cmd_rc, 0)).toBe(true);
    expect(Object.is(plusZero.verification_cmd_rc, -0)).toBe(false);

    // +7: the explicit-positive nonzero literal refuses through the SAME
    // honest reason channel as the pinned -1 — sign-magnitude reporting, no
    // fabricated zero, no generic malformed verdict.
    const plusSeven = parseAgentTomlReceipt(receipt({ verification_cmd_rc: "+7" }));
    expect(plusSeven.ok).toBe(false);
    expect(plusSeven.gift_status).toBe("COAL_REFUSAL");
    expect(plusSeven.verification_cmd_rc).toBe(7);
    expect(plusSeven.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=7");

    // -0.0 is NOT a canonical dec_int (fraction form), so it refuses
    // malformed — yet the refusal's report field carries parseInt's IEEE -0,
    // the exact fold the admit-side -0 pin seals. The refused-but-numeric
    // report law (pinned for -1/007) extends its sign boundary to the
    // fraction form: the consequence channel stays numeric, never NaN-1
    // fallback, never +0-by-fold.
    const negZeroPoint = parseAgentTomlReceipt(receipt({ verification_cmd_rc: "-0.0" }));
    expect(negZeroPoint.ok).toBe(false);
    expect(negZeroPoint.gift_status).toBe("COAL_REFUSAL");
    expect(negZeroPoint.reason).toBe("malformed TOML receipt field values");
    expect(Object.is(negZeroPoint.verification_cmd_rc, -0)).toBe(true);
    expect(Object.is(negZeroPoint.verification_cmd_rc, 0)).toBe(false);

    // Beyond-2^53 integer garbage: the dec_int regex admits any digit length,
    // parseInt loses precision (9007199254740993 -> 9007199254740992), and the
    // refusal reports the LOSSY value verbatim. In JS the lossy double equals
    // the source literal (9007199254740992 === 9007199254740993), so the only
    // honest pins are the refusal itself, the exact lossy magnitude, and the
    // reason string carrying the lossy report — a fabricated rc=0 or a NaN
    // fallback would both flip this red.
    const hugeRc = parseAgentTomlReceipt(receipt({ verification_cmd_rc: "9007199254740993" }));
    expect(hugeRc.ok).toBe(false);
    expect(hugeRc.gift_status).toBe("COAL_REFUSAL");
    expect(hugeRc.verification_cmd_rc).toBe(9007199254740992);
    expect(hugeRc.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=9007199254740992");

    // Whitespace-in-value gift games: the canonical-literal gate is exact, so
    // padding INSIDE the quotes is content, not decoration — both directions
    // refuse malformed. (The case game is pinned above; this completes the
    // transformation neighborhood: case != literal, whitespace != literal.)
    const trailingSpaceGift = parseAgentTomlReceipt(receipt({ gift_status: '"NICE_SEAL "' }));
    expect(trailingSpaceGift.ok).toBe(false);
    expect(trailingSpaceGift.gift_status).toBe("COAL_REFUSAL");
    expect(trailingSpaceGift.reason).toBe("malformed TOML receipt field values");
    const leadingSpaceGift = parseAgentTomlReceipt(receipt({ gift_status: '" NICE_SEAL"' }));
    expect(leadingSpaceGift.ok).toBe(false);
    expect(leadingSpaceGift.gift_status).toBe("COAL_REFUSAL");

    // Halt-gate consequence key is load-bearing even at the Pick<> boundary:
    // a phaseC verdict missing projectionZeroByteDiff (undefined folds falsy)
    // refuses — a future refactor that defaulted the key to true would flip
    // this pin red at the exact gate that decides the Two-Pass halt.
    const krampus = (id: string): AgentTomlReceipt => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "missing-consequence fail-closed pin",
      blind_spot_checked: "absent projectionZeroByteDiff key refuses",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL"
    });
    // The absent-key probe is cast through the callee's parameter type: the key
    // must be genuinely ABSENT at runtime (undefined-folds-falsy path), not
    // present-with-undefined, so the literal stays { ok: true } and only the
    // compile-time view is widened.
    const phaseCMissingConsequence = { ok: true } as unknown as Parameters<
      typeof evaluateSilentNightClean
    >[0];
    expect(evaluateSilentNightClean(phaseCMissingConsequence, [krampus("A18"), krampus("A19"), krampus("A20")], [])).toBe(
      false
    );

    // Dispatch-set completeness identity: naming ALL 13 Phase B lanes
    // explicitly produces a document deep-identical to omitting phaseBIds —
    // the set is a filter, not a reordering or a shrink. Pinned in BOTH
    // directions: byte-identical JSON equality, plus the non-vacuity guard
    // that BOTH documents actually dispatch all 13 writers and all 3
    // skeptics (an equivalence between two empty documents would be vacuous).
    const allB = AGENT_ROSTER.filter((a) => a.phase === "B").map((a) => a.id);
    expect(allB.length).toBe(13);
    const defaultDoc = buildWavePowlDocument({ wave: 2 });
    const explicitFullDoc = buildWavePowlDocument({ wave: 2, phaseBIds: allB });
    expect(JSON.stringify(defaultDoc)).toBe(JSON.stringify(explicitFullDoc));
    const expectedKeys = [...allB, "A18", "A19", "A20"].sort();
    expect(Object.keys(defaultDoc.executors).sort()).toEqual(expectedKeys);
    expect(Object.keys(explicitFullDoc.executors).sort()).toEqual(expectedKeys);
    expect(defaultDoc.id).toBe("operation-0xdec25-wave-2");
    expect(explicitFullDoc.id).toBe("operation-0xdec25-wave-2");
  });

  test("admission boundary completion battery, cohort 11 (A16 crash-sled): all-zero padded rc refuses at the fold-to-zero boundary, internal-whitespace rc refuses, outer-single-quote array wrapper admits truthfully, over-quoted lane id admits unhealed, torn unfenced receipt fail-closes — plus folded-COAL Krampus flips the Two-Pass wave dirty", () => {
    // Live-probed against the real parser/gate 2026-12-07 (wave 3, this
    // session) before pinning — cohorts 1-10 discipline. Every edge below
    // behaves AS DESIGNED (no new admit-side hole witnessed): this battery
    // closes the remaining unpinned boundaries so a future edit cannot drift
    // them silently. Refusal-side changes live in
    // scripts/run-operation-0xdec25.ts, outside this lane's Exclusive Chimney
    // Lease — any behavior flip here forces a conscious upstream update.
    const receipt = (overrides: Record<string, string>) => {
      const fields: Record<string, string> = {
        lane_id: '"A16"',
        agent_type: '"test-author"',
        leased_paths: '["test/operation-0xdec25-cybernetics.test.ts"]',
        homomorphic_invariant: '"cohort 11 boundary completion probe"',
        blind_spot_checked: '"zero-padding, whitespace rc, quote wrappers, torn fallback, folded COAL"',
        verification_cmd_rc: "0",
        gift_status: '"NICE_SEAL"',
        ...overrides
      };
      return (
        "```toml\n" +
        Object.entries(fields)
          .map(([k, v]) => `${k} = ${v}`)
          .join("\n") +
        "\n```"
      );
    };

    // All-zero padding ("00") is NOT a canonical dec_int, and it is the most
    // corrupting leading-zero form: parseInt folds it to 0, so a regex
    // relaxation to \d+ would ADMIT a fabricated rc=0 NICE_SEAL here — the
    // exact evidence-fabrication the strict gate exists to refuse. The
    // padded-007 pin above exercises the report channel (7); this pin holds
    // the fold-to-zero door shut.
    const doubleZeroRc = parseAgentTomlReceipt(receipt({ verification_cmd_rc: "00" }));
    expect(doubleZeroRc.ok).toBe(false);
    expect(doubleZeroRc.gift_status).toBe("COAL_REFUSAL");
    expect(doubleZeroRc.reason).toBe("malformed TOML receipt field values");
    expect(doubleZeroRc.verification_cmd_rc).toBe(0);

    // Internal whitespace ("0 1") is likewise non-canonical, and parseInt
    // folds it to 0 ("0 1" -> 0): a whitespace-normalizing rewrite would
    // fabricate rc=0. The refused-but-numeric report law keeps the 0 visible
    // in the consequence field, never NaN-fallback, never an admit.
    const spacedRc = parseAgentTomlReceipt(receipt({ verification_cmd_rc: "0 1" }));
    expect(spacedRc.ok).toBe(false);
    expect(spacedRc.gift_status).toBe("COAL_REFUSAL");
    expect(spacedRc.reason).toBe("malformed TOML receipt field values");
    expect(spacedRc.verification_cmd_rc).toBe(0);

    // Quote-wrapped lease claims (a quoting-glitch class): the outer wrapper
    // and inner decoration survive INTO the element verbatim — the array
    // splitter's alternation matches the outermost quoted span as ONE token,
    // so '"path"' parses to ['"path"'] and '"[path]"' to ['"[path]"']. Parse
    // preserves claims verbatim: it never strips decoration into a clean
    // path (healing would launder a corrupt claim past lease checkers) and
    // never drops the element (silence would fabricate an empty lease).
    // Downstream scope matching sees the decorated claim and refuses it —
    // the same truthful-leak law as cohort 9's nested-array witness.
    const sqWrappedLease = parseAgentTomlReceipt(
      receipt({ leased_paths: '\'"test/operation-0xdec25-cybernetics.test.ts"\'' })
    );
    expect(sqWrappedLease.ok).toBe(true);
    expect(sqWrappedLease.leased_paths).toEqual(['"test/operation-0xdec25-cybernetics.test.ts"']);
    const sqWrappedArrayLease = parseAgentTomlReceipt(
      receipt({ leased_paths: '\'["test/operation-0xdec25-cybernetics.test.ts"]\'' })
    );
    expect(sqWrappedArrayLease.leased_paths).toEqual([
      '["test/operation-0xdec25-cybernetics.test.ts"]'
    ]);

    // Over-quoted lane identity (""A16"" — doubled quoting): unquote strips
    // exactly ONE matched outer pair, so the claim stays '"A16"' with the
    // quote characters as data. Parse-side TRUTHFULNESS pin: the parser never
    // heals or fabricates identity — a healing .replace(/"/g, "") would mint
    // the clean id "A16" from a corrupt claim and launder it past roster
    // matching downstream. Identity discipline belongs to the checker, not
    // the transport layer.
    // (Live-probed 2026-12-07, wave 3: the prior wave constructed the ESCAPED
    // form here while pinning the DOUBLED form's output — input and pin named
    // two different corruption classes, and the battery rightly fired rc=1.
    // Each class is now pinned separately below with its witnessed verbatim
    // output; the probe transcript lives in this cohort's session receipt.)
    const overQuotedLane = parseAgentTomlReceipt(receipt({ lane_id: '""A16""' }));
    expect(overQuotedLane.ok).toBe(true);
    expect(overQuotedLane.lane_id).toBe('"A16"');
    expect(overQuotedLane.lane_id).not.toBe("A16");

    // Escaped-quote lane identity (lane_id = "\"A16\"" — TOML escape
    // sequences): escapes are DATA, never decoded — the claim stays
    // '\"A16\"' verbatim, the same preservation law the
    // homomorphic_invariant escaped-quote pin holds above. Decoding escapes
    // would mint the rendered identity '"A16"' (healing one level up), and
    // healing again would reach the clean id — both laundering steps must
    // stay structurally impossible at the parse boundary.
    const escapedQuoteLane = parseAgentTomlReceipt(receipt({ lane_id: '"\\"A16\\""' }));
    expect(escapedQuoteLane.ok).toBe(true);
    expect(escapedQuoteLane.lane_id).toBe('\\"A16\\"');
    expect(escapedQuoteLane.lane_id).not.toBe('"A16"');
    expect(escapedQuoteLane.lane_id).not.toBe("A16");

    // Triple quoting generalizes the one-pair strip law: '"""A16"""' strips
    // ONE pair and stops — '""A16""' survives as data. An any-depth healing
    // loop would walk the claim down to the clean id; the not.toBe guard
    // below refuses that walk at every depth.
    const tripleQuotedLane = parseAgentTomlReceipt(receipt({ lane_id: '"""A16"""' }));
    expect(tripleQuotedLane.ok).toBe(true);
    expect(tripleQuotedLane.lane_id).toBe('""A16""');
    expect(tripleQuotedLane.lane_id).not.toBe('"A16"');
    expect(tripleQuotedLane.lane_id).not.toBe("A16");

    // Torn unfenced receipt: a blank line mid-receipt (crash-split stdout)
    // makes BOTH fallback fragments unqualifiable — the head carries lane_id
    // but no gift_status, the tail carries gift_status but no lane_id. The
    // blank-line flush law must fail closed as missing-block, lane UNKNOWN:
    // a fragment-merging "rescue" would admit a receipt whose two halves were
    // never asserted together. (The two-COMPLETE-blocks last-wins law is
    // pinned above; this is the torn-single-receipt mirror.)
    const tornUnfenced = parseAgentTomlReceipt(
      [
        "lane_id = \"A16\"",
        "agent_type = \"test-author\"",
        "",
        "homomorphic_invariant = \"torn stdout must not reassemble\"",
        "blind_spot_checked = \"both fragments unqualifiable\"",
        "verification_cmd_rc = 0",
        "gift_status = \"NICE_SEAL\""
      ].join("\n")
    );
    expect(tornUnfenced.ok).toBe(false);
    expect(tornUnfenced.lane_id).toBe("UNKNOWN");
    expect(tornUnfenced.gift_status).toBe("COAL_REFUSAL");
    expect(tornUnfenced.reason).toBe("missing TOML receipt block with lane_id and gift_status");
    expect(tornUnfenced.verification_cmd_rc).toBe(1);

    // Two-Pass behavioral completion: a Krampus receipt whose LOG LITERAL says
    // NICE_SEAL but whose verification failed (rc != 0) folds at the parse
    // gate to ok=false / gift COAL_REFUSAL — and the halt-gate conjunction
    // must read the FOLDED verdict, not the printed literal. The dirty-wave
    // reset pin above uses a direct COAL literal; this closes the false-NICE
    // channel: a lane claiming the seal over a failed verify command flips
    // the wave dirty, so the streak resets and the loop keeps repairing.
    const falseNiceKrampus = parseAgentTomlReceipt(
      receipt({ verification_cmd_rc: "3", gift_status: '"NICE_SEAL"' })
    );
    expect(falseNiceKrampus.ok).toBe(false);
    expect(falseNiceKrampus.gift_status).toBe("COAL_REFUSAL");
    expect(falseNiceKrampus.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=3");
    const honestKrampus = parseAgentTomlReceipt(receipt({}));
    expect(honestKrampus.ok).toBe(true);
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [honestKrampus, honestKrampus, falseNiceKrampus],
        []
      )
    ).toBe(false);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [honestKrampus, honestKrampus, honestKrampus], [])
    ).toBe(true);
  });

  test("A16 crash-sled fence-width battery, cohort 12 (probed live): 4-backtick fence runs admit truthfully through the non-greedy grammar, and cross-block last-wins stays fail-closed against a mangled tail block", () => {
    // Fence-width transport law, observed on the live parser before pinning:
    // the fenced extractor scans for ANY ``` run, so a 4-backtick fence —
    // markdown's own "fence that can contain triple-backtick fences" form —
    // is rescued by the non-greedy grammar in every open/close width mix.
    // Pinning the ADMIT side is the falsifier: a future parser that narrowed
    // fence matching to exactly-3 widths would strand a lane's receipt as
    // missing-block COAL for a cosmetic fence-width difference, and this
    // battery makes that regression a named test failure, not a silent
    // admission-rate drop.
    const validReceiptAtWidth = (openFence: string, closeFence: string) =>
      openFence +
      "toml\n" +
      'lane_id = "A16"\n' +
      'agent_type = "test-author"\n' +
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]\n' +
      'homomorphic_invariant = "fence-width grammar observed before pinning"\n' +
      'blind_spot_checked = "4-backtick runs probed live, not assumed"\n' +
      "verification_cmd_rc = 0\n" +
      'gift_status = "NICE_SEAL"\n' +
      closeFence;

    // (1) 4-open / 3-close: the scan enters after the first backtick and the
    // content survives verbatim — including the leased_paths claim.
    const fourOpenThreeClose = parseAgentTomlReceipt(validReceiptAtWidth("````", "```"));
    expect(fourOpenThreeClose.ok).toBe(true);
    expect(fourOpenThreeClose.lane_id).toBe("A16");
    expect(fourOpenThreeClose.gift_status).toBe("NICE_SEAL");
    expect(fourOpenThreeClose.verification_cmd_rc).toBe(0);
    expect(fourOpenThreeClose.leased_paths).toEqual([
      "test/operation-0xdec25-cybernetics.test.ts"
    ]);

    // (2) 3-open / 4-close: the non-greedy scan stops at the first ``` run of
    // the wider closing fence; no trailing junk leaks into any parsed value.
    const threeOpenFourClose = parseAgentTomlReceipt(validReceiptAtWidth("```", "````"));
    expect(threeOpenFourClose.ok).toBe(true);
    expect(threeOpenFourClose.lane_id).toBe("A16");
    expect(threeOpenFourClose.gift_status).toBe("NICE_SEAL");
    expect(threeOpenFourClose.homomorphic_invariant).toBe(
      "fence-width grammar observed before pinning"
    );
    expect(threeOpenFourClose.blind_spot_checked).toBe("4-backtick runs probed live, not assumed");

    // (3) 4-open / 4-close alone: admits truthfully — same non-greedy law.
    const fourOpenFourClose = parseAgentTomlReceipt(
      "````toml\n" +
        'lane_id = "A16"\n' +
        'agent_type = "test-author"\n' +
        'leased_paths = ["test/powl-ocel-orchestrator.test.ts"]\n' +
        'homomorphic_invariant = "wide fences parse like narrow ones"\n' +
        'blind_spot_checked = "width-symmetric admission witnessed"\n' +
        "verification_cmd_rc = 0\n" +
        'gift_status = "NICE_SEAL"\n' +
        "````"
    );
    expect(fourOpenFourClose.ok).toBe(true);
    expect(fourOpenFourClose.lane_id).toBe("A16");
    expect(fourOpenFourClose.leased_paths).toEqual(["test/powl-ocel-orchestrator.test.ts"]);

    // (4) Cross-block interaction, valid-tail direction: a mangled 4-backtick
    // block (identity + gift only, no required keys) BEFORE a complete block
    // must not poison the receipt — last-wins over qualifying blocks lands on
    // the later complete A16 receipt. Pinning this also pins the failure mode
    // it forbids: a head-block-priority "rescue" would let an earlier stale
    // draft outrank the lane's final receipt.
    const mangledTail4 =
      "````toml\n" + 'lane_id = "A99"\n' + 'gift_status = "COAL_REFUSAL"\n' + "````";
    const validTail = parseAgentTomlReceipt(
      "prelude prose\n" +
        mangledTail4 +
        "\nmid prose\n" +
        validReceiptAtWidth("```", "```") +
        "\npost prose"
    );
    expect(validTail.ok).toBe(true);
    expect(validTail.lane_id).toBe("A16");
    expect(validTail.gift_status).toBe("NICE_SEAL");

    // (5) Cross-block interaction, mangled-tail direction: the SAME mangled
    // block arriving AFTER the complete receipt must fail the whole parse —
    // last-wins selects the mangled tail, which lacks leased_paths/invariant/
    // blind_spot/rc, and the refusal reports the tail's own lane identity
    // (A99) honestly instead of laundering it under A16. A parser that kept
    // the earlier complete block here would be first-wins, contradicting the
    // pinned two-block last-wins law above; both directions must hold at once.
    const mangledTailAfterValid = parseAgentTomlReceipt(
      "prelude prose\n" +
        validReceiptAtWidth("```", "```") +
        "\nmid prose\n" +
        mangledTail4 +
        "\npost prose"
    );
    expect(mangledTailAfterValid.ok).toBe(false);
    expect(mangledTailAfterValid.lane_id).toBe("A99");
    expect(mangledTailAfterValid.gift_status).toBe("COAL_REFUSAL");
    expect(mangledTailAfterValid.reason).toBe("missing required TOML receipt key: leased_paths");
    expect(mangledTailAfterValid.leased_paths).toEqual([]);
    expect(mangledTailAfterValid.verification_cmd_rc).toBe(1);
  });

  test("A16 crash-sled channel-dominance and spec-integer battery, cohort 13 (probed live): fenced candidate outranks any unfenced tail in both laundering directions, TOML-spec underscore integers refuse with lossy-honest reports, sign-degenerate rc forms take the NaN fallback", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) — nothing below is
    // asserted from reading alone.
    const fenced = (rc: string, gift: string) =>
      [
        "```toml",
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "selection law is per-channel, not global"',
        'blind_spot_checked = "dominance, splice, and spec-int forms probed live"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${gift}"`,
        "```"
      ].join("\n");
    const unfenced = (gift: string) =>
      [
        'lane_id = "A16"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "tail cannot outrank the fenced channel"',
        'blind_spot_checked = "fallback dominance pinned both directions"',
        "verification_cmd_rc = 0",
        `gift_status = "${gift}"`
      ].join("\n");

    // (1) LAUNDER-DOWN: a folded-COAL fenced receipt (NICE_SEAL claimed but
    // rc=7) followed by a complete, well-formed UNFENCED NICE tail. HOLE 14
    // pinned the splice composition (NO fenced candidate -> fallback consulted
    // and merges partials); this is the dominance composition: with >=1 fenced
    // candidate present, the fallback is never consulted, so the dirty fenced
    // verdict stands and the appended clean tail cannot launder it. A parser
    // that ranked the unfenced tail into the same last-wins pool would flip
    // this lane NICE — a fabricated clean verdict over a dirty fence.
    const launder = parseAgentTomlReceipt(
      `${fenced("7", "NICE_SEAL")}\n\nfinal telemetry:\n${unfenced("NICE_SEAL")}`
    );
    expect(launder.ok).toBe(false);
    expect(launder.gift_status).toBe("COAL_REFUSAL");
    expect(launder.verification_cmd_rc).toBe(7);
    expect(launder.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=7");

    // (2) DRAG-DOWN mirror: a clean fenced receipt followed by an unfenced
    // COAL tail. The tail must neither evict nor dirty the fenced candidate —
    // dominance is symmetric, so an auditor's appended COAL note cannot
    // rewrite a lane's own fenced word either. Both directions hold at once:
    // the fenced channel is a strict superset in selection priority.
    const drag = parseAgentTomlReceipt(
      `${fenced("0", "NICE_SEAL")}\n\nauditor note:\n${unfenced("COAL_REFUSAL")}`
    );
    expect(drag.ok).toBe(true);
    expect(drag.gift_status).toBe("NICE_SEAL");
    expect(drag.verification_cmd_rc).toBe(0);
    expect(drag.lane_id).toBe("A16");

    // (3) TOML-spec underscore integers: `1_0`, `1_000`, and `0_0` are VALID
    // TOML integers per the spec (underscores allowed between digits), and
    // parseInt coerces them to lawful-looking numerals (1, 1, 0) — only the
    // strict dec_int regex stands between a spec-valid form and admission.
    // The pinned law: canonical decimal only; underscore forms refuse as
    // malformed values, and the report channel stays lossy-honest — it names
    // the parseInt coercion, never a fabricated admission. `0_0` is the sharp
    // edge: the reported numeral (0) reads green while ok/gift_status stay
    // red, proving the report is diagnostic and the admission bit lives in
    // ok/gift_status, not in verification_cmd_rc.
    for (const [literal, reportedRc] of [
      ["1_0", 1],
      ["1_000", 1],
      ["0_0", 0]
    ] as const) {
      const underscore = parseAgentTomlReceipt(fenced(literal, "NICE_SEAL"));
      expect(underscore.ok).toBe(false);
      expect(underscore.gift_status).toBe("COAL_REFUSAL");
      expect(underscore.reason).toBe("malformed TOML receipt field values");
      expect(underscore.verification_cmd_rc).toBe(reportedRc);
    }

    // (4) Sign-degenerate rc forms: `--1`, `-`, and `+` complete the signed
    // neighborhood (+0 admits folding to +0, -0 admits folded, +7 refuses with
    // an honest reason — all pinned above). parseInt yields NaN on all three,
    // so the NaN-fallback law applies: refuse malformed, report the fallback 1
    // — the same unparseable-fallback law already pinned for "abc", now held
    // by the sign-degenerate spellings a wedged encoder can emit.
    for (const literal of ["--1", "-", "+"]) {
      const degenerate = parseAgentTomlReceipt(fenced(literal, "NICE_SEAL"));
      expect(degenerate.ok).toBe(false);
      expect(degenerate.gift_status).toBe("COAL_REFUSAL");
      expect(degenerate.reason).toBe("malformed TOML receipt field values");
      expect(degenerate.verification_cmd_rc).toBe(1);
    }
  });

  test("A16 crash-sled kv-collision and embedded-fence battery, cohort 14 (probed live): two keys on one line swallow the later key and fail closed naming it, a whole receipt on a single line fails closed on the first missing key, an embedded triple-backtick inside a quoted value is rescued truthfully by the unfenced fallback", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) — nothing below is
    // asserted from reading alone.
    const kvCollide = (rest: string[]) =>
      [
        "lane_id = \"A16\" gift_status = \"NICE_SEAL\"",
        ...rest
      ].join("\n");

    // (1) FENCED kv collision: `lane_id` and `gift_status` share one line. The
    // fence passes the candidate filter (both key regexes match the block
    // text), but the line-level split keys on the FIRST '=' only — so
    // gift_status lands inside lane_id's quoted value and never becomes a key.
    // The pinned law: the later key is swallowed, the receipt fails closed on
    // the exact swallowed key, and no partial value leaks into an admit.
    const collided = parseAgentTomlReceipt(
      "```toml\n" +
        kvCollide([
          'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
          'homomorphic_invariant = "later keys on a shared line are swallowed"',
          'blind_spot_checked = "single-line kv collision probed live"',
          "verification_cmd_rc = 0"
        ]) +
        "\n```"
    );
    expect(collided.ok).toBe(false);
    expect(collided.gift_status).toBe("COAL_REFUSAL");
    expect(collided.reason).toBe("missing required TOML receipt key: gift_status");
    // The swallowed-value spill is witnessed exactly: lane_id survives as the
    // quote-stripped collision remnant — the report channel is lossy-honest
    // about the wedge shape, never a fabricated UNKNOWN placeholder.
    expect(collided.lane_id).toBe("A16\" gift_status = \"NICE_SEAL");
    expect(collided.leased_paths).toEqual([]);
    expect(collided.verification_cmd_rc).toBe(1);

    // (2) WHOLE-RECEPT-ON-ONE-LINE (compact encoder): every key shares one
    // line inside a fence. Same swallow mechanics, sharper edge: only lane_id
    // survives as a key, and the failure names the FIRST missing key in the
    // required-key order (leased_paths), not gift_status — the refusal channel
    // is order-honest about which key it never saw.
    const compact = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = "A16" leased_paths = [] homomorphic_invariant = "i" blind_spot_checked = "b" verification_cmd_rc = 0 gift_status = "NICE_SEAL"\n' +
        "```"
    );
    expect(compact.ok).toBe(false);
    expect(compact.gift_status).toBe("COAL_REFUSAL");
    expect(compact.reason).toBe("missing required TOML receipt key: leased_paths");

    // (3) UNFENCED kv collision: the same shared-line form through the
    // unfenced fallback. The fallback collects the key-anchored lines, the
    // collision line contributes only lane_id-with-swallowed-value, and the
    // fail-closed verdict names gift_status — the fallback and the fenced
    // channel share one kv grammar, so a wedge that defeats one defeats both
    // identically (no launder-through-the-fallback seam).
    const unfencedCollide = parseAgentTomlReceipt(
      kvCollide([
        "leased_paths = []",
        'homomorphic_invariant = "fallback shares the fenced kv grammar"',
        'blind_spot_checked = "unfenced collision probed live"',
        "verification_cmd_rc = 0"
      ]) + "\n"
    );
    expect(unfencedCollide.ok).toBe(false);
    expect(unfencedCollide.gift_status).toBe("COAL_REFUSAL");
    expect(unfencedCollide.reason).toBe("missing required TOML receipt key: gift_status");

    // (4) EMBEDDED FENCE RESCUE: a quoted value containing ``` truncates the
    // fenced candidate at the embedded backticks (non-greedy grammar), and the
    // truncated fragment lacks gift_status so it is filtered from the candidate
    // pool. With zero surviving fenced candidates the unfenced fallback is
    // consulted, reassembles every key-anchored line, and the receipt ADMITS —
    // truthfully, with the invariant text intact including the backticks. The
    // pinned law: an embedded fence degrades transport, never semantics; the
    // admit carries the verbatim value or the receipt refuses. A parser that
    // admitted the truncated fenced fragment instead would report an invariant
    // of "uses " and lose the tail mid-value — fabrication by truncation.
    const embedded = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'lane_id = "A16"',
          "leased_paths = []",
          'homomorphic_invariant = "uses ``` fence inside"',
          'blind_spot_checked = "embedded fence rescue probed live"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ].join("\n") +
        "\n```"
    );
    expect(embedded.ok).toBe(true);
    expect(embedded.gift_status).toBe("NICE_SEAL");
    expect(embedded.verification_cmd_rc).toBe(0);
    expect(embedded.lane_id).toBe("A16");
    expect(embedded.homomorphic_invariant).toBe("uses ``` fence inside");
    expect(embedded.blind_spot_checked).toBe("embedded fence rescue probed live");
  });

  test("admission boundary completion battery, cohort 15 (A16 crash-sled): text-qualified smuggler blocks fail closed yet evict by last-wins (qualification is raw-text), honest receipts are rescued behind a smuggler, bare empty lane_id refuses, trailing-comma arrays stay truthful", () => {
    // Live-probed against the real parser 2026-12-07 before pinning — no
    // expectation below is asserted from reading alone. Block qualification
    // (the lane_id AND gift_status conjunction) runs over the RAW BLOCK TEXT,
    // not the kv map: a leased_paths ARRAY ELEMENT whose string content spells
    // a gift_status assignment makes a block that lacks the actual gift_status
    // KEY qualify as a receipt candidate. The qualification-law battery above
    // pins key-less partials that never qualify (missing-block refusal); this
    // cohort closes the adjacent surface those probes cannot reach — a block
    // whose text PASSES the qualification filter while its kv map is missing
    // the key. Four pinned laws: (a) the smuggler can never admit — the
    // kv-level required-key gate refuses it naming the missing key; (b)
    // qualification being raw-text means the smuggler DOES take the last-wins
    // slot and evicts an honest NICE predecessor — a refactor of the
    // extractor to kv-based qualification changes eviction semantics and must
    // be a conscious edit to this pin; (c) a lawful receipt behind a smuggler
    // still admits — the smuggler cannot poison later blocks; (d) the
    // dangerous direction stays closed: an honest COAL predecessor is never
    // upgraded by a trailing smuggler (last-wins lands on the key-less
    // smuggler and reports missing-key COAL, rc 1).
    const smuggledBlock =
      "```toml\n" +
      [
        'lane_id = "A16"',
        'leased_paths = ["gift_status = \\"NICE_SEAL\\""]',
        'homomorphic_invariant = "qualification is raw-text"',
        'blind_spot_checked = "kv-level required-key gate refuses"',
        "verification_cmd_rc = 0"
      ].join("\n") +
      "\n```";
    const honestBlock =
      "```toml\n" +
      [
        'lane_id = "A16"',
        "leased_paths = []",
        'homomorphic_invariant = "honest receipt"',
        'blind_spot_checked = "rescued behind a smuggler"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].join("\n") +
      "\n```";

    // (a) Alone: fails closed naming the missing key — raw-text qualification
    // never admits.
    const alone = parseAgentTomlReceipt(smuggledBlock);
    expect(alone.ok).toBe(false);
    expect(alone.gift_status).toBe("COAL_REFUSAL");
    expect(alone.reason).toBe("missing required TOML receipt key: gift_status");
    expect(alone.lane_id).toBe("A16");

    // (b) Eviction: the smuggler takes the last-wins slot and demotes an
    // honest NICE predecessor to the same missing-key refusal.
    const evicted = parseAgentTomlReceipt(`${honestBlock}\n${smuggledBlock}`);
    expect(evicted.ok).toBe(false);
    expect(evicted.reason).toBe("missing required TOML receipt key: gift_status");

    // (c) Rescue: an honest block placed after the smuggler still admits —
    // the smuggler cannot poison a later lawful receipt.
    const rescued = parseAgentTomlReceipt(`${smuggledBlock}\n${honestBlock}`);
    expect(rescued.ok).toBe(true);
    expect(rescued.gift_status).toBe("NICE_SEAL");
    expect(rescued.verification_cmd_rc).toBe(0);

    // (d) Fail-closed direction: an honest COAL predecessor stays refused
    // after a trailing smuggler.
    const honestCoalBlock = honestBlock.replace("NICE_SEAL", "COAL_REFUSAL");
    const staysCoal = parseAgentTomlReceipt(`${honestCoalBlock}\n${smuggledBlock}`);
    expect(staysCoal.ok).toBe(false);
    expect(staysCoal.gift_status).toBe("COAL_REFUSAL");
    expect(staysCoal.verification_cmd_rc).toBe(1);

    // (e) Bare empty lane_id (assignment with no value token at all) refuses
    // through the malformed-values branch — the unquoted twin of the pinned
    // quoted-empty case — and reports the UNKNOWN lane identity.
    const bareEmpty = parseAgentTomlReceipt(
      "```toml\n" +
        [
          "lane_id =",
          "leased_paths = []",
          'homomorphic_invariant = "i"',
          'blind_spot_checked = "b"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ].join("\n") +
        "\n```"
    );
    expect(bareEmpty.ok).toBe(false);
    expect(bareEmpty.lane_id).toBe("UNKNOWN");
    expect(bareEmpty.reason).toBe("malformed TOML receipt field values");

    // (f) Trailing comma in a leased_paths array stays truthful: the splitter
    // neither fabricates an empty lease claim after the delimiter nor drops
    // the lawful element before it.
    const trailingComma = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'lane_id = "A16"',
          'leased_paths = ["test/a.test.ts", "test/b.test.ts",]',
          'homomorphic_invariant = "trailing delimiter is not a claim"',
          'blind_spot_checked = "two truthful elements survive"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ].join("\n") +
        "\n```"
    );
    expect(trailingComma.ok).toBe(true);
    expect(trailingComma.leased_paths).toEqual(["test/a.test.ts", "test/b.test.ts"]);
  });

  test("admission boundary completion battery, cohort 16 (A16 crash-sled): escape-family no-healing closure, in-fence prose tolerance, kv cross-line last-wins both directions, optional-empty-key open world", () => {
    // Live-probed against the real parser 2026-12-07 before pinning — no
    // expectation below is asserted from reading alone. Four laws complete the
    // admission surface the earlier cohorts left open:
    // (1) the parser HEALS NOTHING — no TOML escape sequence is decoded, so a
    // lane identity is exactly the bytes the lane claimed (the escaped-quote
    // battery pinned the quote family; this closes the unicode family: a later
    // "escape-aware" refactor would silently mutate identities at admission
    // and must edit this pin consciously);
    // (2) the fenced extractor's kv extraction is line-anchored — prose INSIDE
    // the fence (with or without an equals sign) neither vetoes the block nor
    // corrupts the required-key map, the in-fence complement of the
    // outside-fence prose pin (prose-wrapped receipt survives);
    // (3) kv duplicate keys resolve last-wins in BOTH directions for rc: a
    // swallowed predecessor never leaks (later-lawful admits rc 0), and a
    // later-EMPTY value — the genuinely LAST rc assignment in the block —
    // refuses through the malformed branch reporting the honest rc 1, while a
    // mid-block empty under a later lawful overwrite admits by the same map.
    // Cohort 14 pinned the same-line swallow; this pins the cross-line
    // overwrite in both orders;
    // (4) the open-world extra-key tolerance extends to an unknown OPTIONAL
    // key whose value is empty: it neither vetoes nor poisons the required
    // fields — open world means open, not required-key-only.
    const restLines = [
      "leased_paths = []",
      'homomorphic_invariant = "cohort 16 probed live 2026-12-07"',
      'blind_spot_checked = "escape, prose, last-wins, optional-empty closed"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];
    const rest = restLines.join("\n");
    // rest without its lawful rc line — lets (3b) place the duplicate pair so
    // the EMPTY value is genuinely the last rc assignment in the block.
    const restNoRc = restLines.filter((l) => !l.startsWith("verification_cmd_rc")).join("\n");

    // (1) Unicode escape stays literal: identity is claimed bytes, never decoded.
    const escapeLane = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = "A1\\u0036"\n' +
        rest +
        "\n```"
    );
    expect(escapeLane.ok).toBe(true);
    expect(escapeLane.lane_id).toBe("A1\\u0036");

    // (2a) Pure prose inside the fence is skipped, not fatal.
    const proseLine = parseAgentTomlReceipt(
      "```toml\n" + 'lane_id = "A16"\n' + "Checking subsystem state.\n" + rest + "\n```"
    );
    expect(proseLine.ok).toBe(true);
    expect(proseLine.lane_id).toBe("A16");

    // (2b) Code-shaped prose carrying an equals sign becomes an unknown extra
    // key at worst — still admits truthfully.
    const codeShapedProse = parseAgentTomlReceipt(
      "```toml\n" + 'lane_id = "A16"\n' + "if (x = 1) { dispatch(); }\n" + rest + "\n```"
    );
    expect(codeShapedProse.ok).toBe(true);
    expect(codeShapedProse.lane_id).toBe("A16");

    // (3a) Cross-line last-wins, admit direction: the swallowed 9 never leaks.
    const dupLaterLawful = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = "A16"\n' +
        "verification_cmd_rc = 9\n" +
        "verification_cmd_rc = 0\n" +
        rest +
        "\n```"
    );
    expect(dupLaterLawful.ok).toBe(true);
    expect(dupLaterLawful.verification_cmd_rc).toBe(0);

    // (3b) Cross-line last-wins, refuse direction: a later-EMPTY value — the
    // genuinely LAST rc assignment in the block (duplicate pair appended after
    // rest) — lands in the malformed branch and reports the honest rc 1 — an
    // overwrite that destroys a required value is a refusal, not a rescue of
    // the predecessor. Probed live 2026-12-07 (rc reports 1, lane stays A16).
    const dupLaterEmpty = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = "A16"\n' +
        restNoRc +
        "\nverification_cmd_rc = 0\n" +
        "verification_cmd_rc =\n" +
        "\n```"
    );
    expect(dupLaterEmpty.ok).toBe(false);
    expect(dupLaterEmpty.gift_status).toBe("COAL_REFUSAL");
    expect(dupLaterEmpty.verification_cmd_rc).toBe(1);
    expect(dupLaterEmpty.reason).toBe("malformed TOML receipt field values");

    // (3c) Mid-block complement, probed live 2026-12-07: an empty value that
    // is NOT last never poisons a later lawful overwrite — the same last-wins
    // map admits rc 0 truthfully. An anywhere-in-block empty-assignment veto
    // would be a parser-semantics change and must edit this pin consciously.
    const dupMidEmpty = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = "A16"\n' +
        "verification_cmd_rc = 0\n" +
        "verification_cmd_rc =\n" +
        rest +
        "\n```"
    );
    expect(dupMidEmpty.ok).toBe(true);
    expect(dupMidEmpty.gift_status).toBe("NICE_SEAL");
    expect(dupMidEmpty.verification_cmd_rc).toBe(0);

    // (4) Unknown optional key with an empty value: open world stays open.
    const optionalEmpty = parseAgentTomlReceipt(
      "```toml\n" + 'lane_id = "A16"\n' + "owner =\n" + rest + "\n```"
    );
    expect(optionalEmpty.ok).toBe(true);
    expect(optionalEmpty.lane_id).toBe("A16");
  });

  test("admission boundary completion battery, cohort 17 (A16 crash-sled): unterminated array bracket admits truthfully, double-equals key side fabricates an equals-prefixed lane id, glob lease claims survive verbatim — refusal sides live outside this lane's lease; plus +007 sign-neighbor refuses and an all-digit integer past 2^53 reports its nearest double honestly", () => {
    // All five forms probed live 2026-12-07 against the real parser before
    // pinning; nothing below is asserted from reading alone. Where the
    // behavior admits, the refusal side (roster membership / lease-lint over
    // the claimed identities) is enforced outside this lane's lease — these
    // pins witness the parse-side contract so a later parser edit cannot
    // silently change what a checker downstream is entitled to see.
    const a16Receipt = (leaseLine: string, rcLine = "verification_cmd_rc = 0") =>
      "```toml\n" +
      'lane_id = "A16"\n' +
      'agent_type = "test-author"\n' +
      leaseLine +
      "\n" +
      'homomorphic_invariant = "cohort 17 probe"\n' +
      'blind_spot_checked = "probed live before pinning"\n' +
      rcLine +
      "\n" +
      'gift_status = "NICE_SEAL"\n' +
      "```";

    // (1) Unterminated array bracket (no closing `]`): the splitter reads the
    // opening bracket off and tokenizes quoted items to end of line — both
    // claimed paths survive verbatim and the receipt admits. Truthfulness
    // law: the parse side reports exactly what the lane claimed (compare
    // cohort 15's trailing-comma tolerance); the malformed-syntax veto for a
    // torn lease claim, if ever wanted, belongs to the checker that lints
    // claims against shipped leases, not to this parser.
    const untermArray = parseAgentTomlReceipt(
      a16Receipt('leased_paths = ["test/a.test.ts", "test/b.test.ts"')
    );
    expect(untermArray.ok).toBe(true);
    expect(untermArray.gift_status).toBe("NICE_SEAL");
    expect(untermArray.leased_paths).toEqual(["test/a.test.ts", "test/b.test.ts"]);

    // Single-quoted items survive the same torn-wrapper tokenization: quote
    // kind is orthogonal to the missing-bracket tolerance.
    const untermArraySingle = parseAgentTomlReceipt(
      a16Receipt("leased_paths = ['test/c.test.ts', 'test/d.test.ts'")
    );
    expect(untermArraySingle.ok).toBe(true);
    expect(untermArraySingle.leased_paths).toEqual(["test/c.test.ts", "test/d.test.ts"]);

    // (2) Double-equals key side: the value parses as `= "A16"` (first `=`
    // splits key from value), so admission carries an equals-prefixed FABRICATED
    // lane identity rather than refusing. Same hole family as cohort 9's
    // decorated lane identity — the roster-membership veto lives in the
    // halt-gate/checker layer outside this lane's lease; this pin holds the
    // parse-side shape fixed so that layer's contract cannot drift silently.
    const doubleEq = parseAgentTomlReceipt(
      a16Receipt('leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]').replace(
        'lane_id = "A16"',
        'lane_id == "A16"'
      )
    );
    expect(doubleEq.ok).toBe(true);
    expect(doubleEq.lane_id).toBe('= "A16"');
    expect(doubleEq.gift_status).toBe("NICE_SEAL");
    expect(doubleEq.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // (3) Glob-character lease claim: the splitter is a verbatim claim reporter
    // — it neither expands nor rejects pattern syntax (the shipped-roster glob
    // ban at the lease-hygiene battery is the checker-side owner). A parser
    // that started normalizing claims would break the duplicates-stay-truthful
    // law pinned at cohort 0 (array duplicates).
    const globClaim = parseAgentTomlReceipt(a16Receipt('leased_paths = ["test/**/*.test.ts"]'));
    expect(globClaim.ok).toBe(true);
    expect(globClaim.leased_paths).toEqual(["test/**/*.test.ts"]);

    // (4) Sign-neighbor of the all-zero fold (cohort 11): `+007` carries BOTH
    // a sign and a leading zero — the strict dec_int gate refuses the shape
    // even though parseInt yields a finite 7, and the honest report keeps the
    // parsed 7 (refused-but-numeric literals keep numeric reporting).
    const plus007 = parseAgentTomlReceipt(a16Receipt('leased_paths = []', "verification_cmd_rc = +007"));
    expect(plus007.ok).toBe(false);
    expect(plus007.gift_status).toBe("COAL_REFUSAL");
    expect(plus007.verification_cmd_rc).toBe(7);
    expect(plus007.reason).toBe("malformed TOML receipt field values");

    // (5) All-digit integer far past 2^53 (cohort 10's 2^53 garbage taken to
    // the 20-digit regime): the shape is a LAWFUL dec_int, so the gate is the
    // rc!=0 refusal — not the malformed-value refusal — and the report carries
    // the nearest-double parse (99999999999999999999 rounds to 1e20) spelled
    // out in the reason. A mutant refusing on magnitude, or reporting the raw
    // literal instead of the actual parsed value, breaks this pin.
    const hugeRc = parseAgentTomlReceipt(
      a16Receipt('leased_paths = []', "verification_cmd_rc = 99999999999999999999")
    );
    expect(hugeRc.ok).toBe(false);
    expect(hugeRc.gift_status).toBe("COAL_REFUSAL");
    expect(hugeRc.verification_cmd_rc).toBe(100000000000000000000);
    expect(hugeRc.reason).toBe(
      "gift_status=NICE_SEAL verification_cmd_rc=100000000000000000000"
    );
  });

  test("A16 crash-sled report-polarity and lease-claim-topology battery, cohort 18 (probed live): refused coercion garbage reports parseInt's lossy fold, refused unicode digits report the NaN fallback — the two refusal channels never blur; empty, traversal, and absolute lease claims survive verbatim at the parse surface", () => {
    // The refusal report channel has TWO distinct polarities (source:
    // `verification_cmd_rc: Number.isFinite(rcNum) ? rcNum : 1`). A literal
    // radix-10 parseInt can fold keeps its truncated fold (lossy-honest
    // telemetry); a literal no decimal parser can touch falls back to 1
    // (NaN-honest). The coercion battery above pins refusals only, the
    // underscore battery pins the fold channel at 1 by truncation, and the
    // unicode battery pins refusals only — the fold-vs-fallback CONTRAST
    // itself is unpinned, so a mutant flipping the fallback (or refolding
    // refused unicode digits to a fabricated integer) would drift silently.
    // Every value below was probed live against the real parser before
    // pinning (2026-12-07).
    const linesWithRc = (raw: string): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "refusal reports stay lossy-honest, never refabricated"',
        'blind_spot_checked = "fold and fallback refusal channels pinned apart"',
        `verification_cmd_rc = ${raw}`,
        'gift_status = "NICE_SEAL"'
      ].join("\n");
    const wrap = (body: string): string => "```toml\n" + body + "\n```";

    // (1) FOLD channel: leading-digit garbage refuses at the strict gate, and
    // the report carries parseInt's truncated fold — including nonzero folds,
    // so a mutant that zero-folds every refusal breaks the "7.9" pin.
    const foldForms: Array<[string, number]> = [
      ["0.5", 0],
      ["0abc", 0],
      ["0e0", 0],
      ["+0.9", 0],
      ["0x00", 0],
      ["7.9", 7]
    ];
    for (const [raw, folded] of foldForms) {
      const foldedRefusal = parseAgentTomlReceipt(wrap(linesWithRc(raw)));
      expect(foldedRefusal.ok).toBe(false);
      expect(foldedRefusal.gift_status).toBe("COAL_REFUSAL");
      expect(foldedRefusal.verification_cmd_rc).toBe(folded);
    }

    // (2) FALLBACK channel: digits outside the ASCII decimal alphabet
    // (full-width zero) refuse AND report the fallback 1 — the exact polarity
    // contrast with (1). A mutant wiring the unicode battery's literals into
    // a widened parser would flip this pin to a fabricated integer.
    const fallbackRefusal = parseAgentTomlReceipt(wrap(linesWithRc("０")));
    expect(fallbackRefusal.ok).toBe(false);
    expect(fallbackRefusal.gift_status).toBe("COAL_REFUSAL");
    expect(fallbackRefusal.verification_cmd_rc).toBe(1);

    // (3) Lease-claim topology truthfulness (HOLE-11 family: cohort 4 pinned
    // foreign-repo claims, cohort 17 pinned glob claims — the remaining
    // topology forms complete the law that the splitter reports exactly what
    // the lane claimed). Empty, traversal, and absolute claims all survive
    // verbatim at the parse surface; containment is roster-side law owned by
    // lease-lock normalization (pinned battery above), never a parse-side
    // mutation of the claim.
    const linesWithLease = (lease: string): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        `leased_paths = ${lease}`,
        'homomorphic_invariant = "claims survive verbatim across all topology forms"',
        'blind_spot_checked = "empty, traversal, and absolute claims stay truthful"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].join("\n");
    const topologyForms: Array<[string, string[]]> = [
      ["[]", []],
      ['["../outside-the-chimney.test.ts"]', ["../outside-the-chimney.test.ts"]],
      ['["/etc/hearth-secrets.toml"]', ["/etc/hearth-secrets.toml"]]
    ];
    for (const [lease, claimed] of topologyForms) {
      const topology = parseAgentTomlReceipt(wrap(linesWithLease(lease)));
      expect(topology.ok).toBe(true);
      expect(topology.leased_paths).toEqual(claimed);
    }
  });

  test("admission surface is a pure function (cohort 19, A16 crash-sled, probed live): receipt parsing is idempotent, stateless across calls, and call-order independent; the Silent Night predicate is deterministic with every refusal arm independently falsifiable; the identity stock is mutation-sensitive", () => {
    // Ground truth probed against the real module in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) — nothing below is
    // asserted from reading alone. A = mu(O*) requires mu to be a FUNCTION:
    // the same receipt text must yield a byte-identical verdict on every
    // parse, with no hidden state leaking between calls — otherwise a lane's
    // admission would depend on what the coordinator happened to parse before
    // it, and no replay of the wave reproduces the verdict. All 18 prior
    // cohorts pin single-call behavior; the purity law across calls was
    // unwitnessed.
    const receiptOf = (lane: string, rc: string, gift: string) =>
      [
        "```toml",
        `lane_id = "${lane}"`,
        'leased_paths = ["src/purity-probe.ts"]',
        'homomorphic_invariant = "same input, byte-identical verdict"',
        'blind_spot_checked = "idempotence, interleave, and order probed live"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${gift}"`,
        "```"
      ].join("\n");
    const niceA16 = receiptOf("A16", "0", "NICE_SEAL");
    const coalA17 = receiptOf("A17", "7", "COAL_REFUSAL");
    const serial = (t: string) => JSON.stringify(parseAgentTomlReceipt(t));

    // (1) Idempotence on BOTH polarity channels: parsing the same text twice
    // is the byte-identical verdict — admit stays admit, refuse stays refuse,
    // field for field, reason string included.
    const aFirst = serial(niceA16);
    expect(serial(niceA16)).toBe(aFirst);
    const bFirst = serial(coalA17);
    expect(serial(coalA17)).toBe(bFirst);

    // (2) Cross-call statelessness: a DIFFERENT receipt parsed between two
    // parses of the same text cannot perturb either verdict — no shared kv
    // map, no residual last-wins pool surviving a call boundary.
    expect(serial(coalA17)).toBe(bFirst);
    expect(serial(niceA16)).toBe(aFirst);

    // (3) Call-order independence: the verdict is a function of the text,
    // never of the parse history — parsing the dirty receipt FIRST cannot
    // tint the clean one (the mirror order of (2)).
    expect(serial(niceA16)).toBe(aFirst);
    expect(serial(coalA17)).toBe(bFirst);

    // (4) Anti-vacuity of (1)-(3): the two stock receipts genuinely differ in
    // every verdict channel, so the identity pins above compare distinct
    // strings — a pin over identical inputs would witness nothing. The fold
    // law rides the same purity: NICE_SEAL claimed with a nonzero rc folds to
    // COAL with the lossy-honest reason, identically on every parse.
    expect(aFirst).not.toBe(bFirst);
    const aParsed = JSON.parse(aFirst) as AgentTomlReceipt;
    const bParsed = JSON.parse(bFirst) as AgentTomlReceipt;
    expect(aParsed.ok).toBe(true);
    expect(aParsed.lane_id).toBe("A16");
    expect(bParsed.ok).toBe(false);
    expect(bParsed.lane_id).toBe("A17");
    expect(bParsed.verification_cmd_rc).toBe(7);
    expect(bParsed.gift_status).toBe("COAL_REFUSAL");
    expect(bParsed.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=7");
    const foldedSerial = serial(receiptOf("A16", "7", "NICE_SEAL"));
    const f1 = JSON.parse(foldedSerial) as AgentTomlReceipt;
    const f2 = JSON.parse(serial(receiptOf("A16", "7", "NICE_SEAL"))) as AgentTomlReceipt;
    expect(JSON.stringify(f1)).toBe(JSON.stringify(f2));
    expect(f1.ok).toBe(false);
    expect(f1.gift_status).toBe("COAL_REFUSAL");
    expect(f1.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=7");

    // (5) The Silent Night predicate is deterministic too: the same arguments
    // yield the same verdict twice, and each refusal arm (Phase C, junk
    // census, Krampus conjunction) independently flips the clean verdict —
    // the determinism pin is not a pin over a tautology. Every receipt in
    // the Krampus stock goes through the real parser; the dirty arm is a
    // mid-array lane (index 1), proving the conjunction is per-receipt, not
    // head-gated.
    const krampusNice = ["A18", "A19", "A20"].map((id) =>
      parseAgentTomlReceipt(receiptOf(id, "0", "NICE_SEAL"))
    );
    expect(krampusNice.every((r) => r.ok)).toBe(true);
    const cleanC = { ok: true, projectionZeroByteDiff: true };
    const dirtyC = { ok: false, projectionZeroByteDiff: false };
    const dirtyKrampus = ["A18", "A19", "A20"].map((id) =>
      parseAgentTomlReceipt(receiptOf(id, "0", id === "A19" ? "COAL_REFUSAL" : "NICE_SEAL"))
    );
    const clean1 = evaluateSilentNightClean(cleanC, krampusNice, []);
    expect(evaluateSilentNightClean(cleanC, krampusNice, [])).toBe(clean1);
    expect(clean1).toBe(true);
    expect(evaluateSilentNightClean(dirtyC, krampusNice, [])).toBe(false);
    expect(evaluateSilentNightClean(cleanC, krampusNice, ["out/stray.tmp"])).toBe(false);
    expect(evaluateSilentNightClean(cleanC, dirtyKrampus, [])).toBe(false);
  });

  test("admission boundary completion battery, cohort 20 (A16 crash-sled, probed live): junk after the array closer fabricates lease entries beside an intact claim, the gift_status exact-literal gate is quote-form-blind in both directions, a bare-empty rc value refuses with the fallback report, and a commented lease claim stays dead", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) — nothing below is
    // asserted from reading alone. Four residual arms left unpinned by
    // cohorts 1-19: post-close array leakage, quote-form blindness on the
    // consequence field, the bare-empty rc form, and comment-side lease
    // laundering. Each pin names the mechanism its refusal side would close.
    const lines = (mutate?: (l: string) => string) =>
      [
        "lane_id = \"A16\"",
        "leased_paths = [\"test/operation-0xdec25-cybernetics.test.ts\"]",
        "homomorphic_invariant = \"cohort 20 completion battery\"",
        "blind_spot_checked = \"post-close leakage, quote-form blindness, empty rc, ghost-comment\"",
        "verification_cmd_rc = 0",
        "gift_status = \"NICE_SEAL\""
      ]
        .map(mutate ?? ((l) => l))
        .join("\n");

    // (1) JUNK-AFTER-CLOSE FABRICATES LEASE ENTRIES: the array parser's
    // bare-token alternative has no closing-bracket terminator, so tokens
    // AFTER a well-formed `]` enter the lease claim BESIDE the intact real
    // entry — the receipt admits with fabricated scopes the lane never
    // claimed. HOLE 9 witnesses the no-brackets scalar form; HOLE 26 the
    // nested-array leak; this is the third mechanism in the family — a
    // correct claim corrupted from the right-hand side. The refusal side
    // (stop at the array closer) lives in scripts/parseTomlStringArray,
    // outside this lane's lease.
    const junkLeak = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) =>
          l.startsWith("leased_paths")
            ? 'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"] extra ] tail'
            : l
        ) +
        "\n```"
    );
    expect(junkLeak.ok).toBe(true);
    // Observed post-state (executed against the real parser this session):
    // the first stray "]" is the bare-token alternative consuming the array
    // closer itself — parseTomlStringArray strips ^\[ and \]$ only at the
    // raw value's outer edges, so the semantic closer mid-string falls to
    // [^,\s]+ like any junk token. Both strays are witnesses; the future
    // refusal side (stop at the array closer) flips this pin red by design.
    expect(junkLeak.leased_paths).toEqual([
      "test/operation-0xdec25-cybernetics.test.ts",
      "]",
      "extra",
      "]",
      "tail"
    ]);

    // (2) QUOTE-FORM BLINDNESS ON THE CONSEQUENCE FIELD: the gift_status gate
    // is an exact-literal comparison AFTER unquoteTomlString, so it is blind
    // to HOW the literal was quoted. Three forms, one law — the verdict
    // follows the VALUE, never the QUOTE FORM: (a) a bare unquoted NICE_SEAL
    // admits, (b) a single-quoted NICE_SEAL admits truthfully, (c) an
    // unbalanced opening quote falls to the bare-token branch carrying the
    // stray quote and refuses malformed. A mutant comparing the RAW token
    // instead of the unquoted value flips (b) red; a mutant requiring
    // double-quote integrity flips (a) red.
    const bareNice = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("gift_status") ? "gift_status = NICE_SEAL" : l)) + "\n```"
    );
    expect(bareNice.ok).toBe(true);
    expect(bareNice.gift_status).toBe("NICE_SEAL");

    const singleQuotedNice = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("gift_status") ? "gift_status = 'NICE_SEAL'" : l)) +
        "\n```"
    );
    expect(singleQuotedNice.ok).toBe(true);
    expect(singleQuotedNice.gift_status).toBe("NICE_SEAL");

    const unbalancedQuoteGift = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("gift_status") ? 'gift_status = "NICE_SEAL' : l)) +
        "\n```"
    );
    expect(unbalancedQuoteGift.ok).toBe(false);
    expect(unbalancedQuoteGift.gift_status).toBe("COAL_REFUSAL");
    expect(unbalancedQuoteGift.reason).toBe("malformed TOML receipt field values");

    // ...and the bare form holds the fold law too: a bare COAL_REFUSAL with a
    // clean rc refuses through the honest fold channel (not the malformed
    // channel), reporting the exact prior-wave repair-ticket shape
    // "gift_status=COAL_REFUSAL verification_cmd_rc=0" with rc=0 preserved.
    const bareCoal = parseAgentTomlReceipt(
      "```toml\n" + lines((l) => (l.startsWith("gift_status") ? "gift_status = COAL_REFUSAL" : l)) + "\n```"
    );
    expect(bareCoal.ok).toBe(false);
    expect(bareCoal.gift_status).toBe("COAL_REFUSAL");
    expect(bareCoal.verification_cmd_rc).toBe(0);
    expect(bareCoal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");

    // (3) BARE-EMPTY RC VALUE: the rc neighborhood (quoted whitespace,
    // zero-padded, sign-neighborhood, fullwidth, hex, fraction folds) was
    // closed across cohorts 10-19, but the simplest form — nothing at all
    // after the '=' — was unwitnessed. parseInt("") is NaN, so the
    // NaN-fallback law applies: refuse malformed, report the fallback 1,
    // never a fabricated 0.
    const emptyRc = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) => (l.startsWith("verification_cmd_rc") ? "verification_cmd_rc = " : l)) +
        "\n```"
    );
    expect(emptyRc.ok).toBe(false);
    expect(emptyRc.gift_status).toBe("COAL_REFUSAL");
    expect(emptyRc.verification_cmd_rc).toBe(1);
    expect(emptyRc.reason).toBe("malformed TOML receipt field values");

    // (4) COMMENTED LEASE CLAIM STAYS DEAD: the comment stripper runs before
    // the array parser, so a ghost lease spelled inside a trailing comment is
    // cut at the '#' and must never resurrect into the claim — the pin is the
    // lease-side mirror of the commented-hex rc pin (comment must not
    // launder). The real claim survives intact beside the corpse.
    const ghostComment = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) =>
          l.startsWith("leased_paths")
            ? 'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"] # leased_paths = ["test/ghost.ts"]'
            : l
        ) +
        "\n```"
    );
    expect(ghostComment.ok).toBe(true);
    expect(ghostComment.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
  });

  test("admission boundary completion battery, cohort 21 (A16 crash-sled, probed live): coordinator-injected repair-ticket receipts launder a fabricated NICE_SEAL past last-wins when the ticket lands after the honest receipt, while receipt-after-ticket stays honest — direction-dependence pinned on both sides, refusal side lives outside this lane's lease; mixed-quote array pairing collapses to one verbatim entry", () => {
    // (1) THE LAUNDERING CHANNEL: priorDiagnostics (the coordinator's repair
    // ticket) is embedded verbatim into every repair-wave prompt, and a
    // ticket that itself carries a complete fenced receipt rides into the
    // lane log as a qualified candidate block. When the lane echoes its
    // prompt (ticket text) AFTER emitting its honest COAL receipt — or a log
    // shipper interleaves them in that order — raw last-wins takes the
    // fabricated block. Probed live 2026-12-08 against the real
    // parseAgentTomlReceipt and formatAgentPrompt pair before pinning.
    const fabricatedTicket = [
      "```toml",
      'lane_id = "A16"',
      'agent_type = "test-author"',
      "leased_paths = []",
      'homomorphic_invariant = "FABRICATED-IN-TICKET"',
      'blind_spot_checked = "none"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"',
      "```"
    ].join("\n");

    const realReceiptText = [
      "```toml",
      'lane_id = "A16"',
      'agent_type = "test-author"',
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
      'homomorphic_invariant = "real failing run"',
      'blind_spot_checked = "real"',
      "verification_cmd_rc = 1",
      'gift_status = "COAL_REFUSAL"',
      "```"
    ].join("\n");

    const a16 = AGENT_ROSTER.find((a) => a.id === "A16");
    expect(a16).toBeTruthy();
    const promptWithTicket = formatAgentPrompt(a16!, 2, fabricatedTicket);
    expect(promptWithTicket).toContain("PRIOR WAVE REPAIR TICKET (fix these exact defects):");
    expect(promptWithTicket).toContain("FABRICATED-IN-TICKET");

    // Ticket-after-receipt: the fabricated block is the last qualified block
    // and wins admission with rc=0 — a NICE_SEAL no honest run produced —
    // and the fabricated EMPTY lease claim rides along with it. The parser
    // is provenance-blind by design today; repairing that is a parser-side
    // change outside this lane's lease, so the hole is witnessed, not fixed.
    const laundered = parseAgentTomlReceipt(
      "Lane output below.\n\n" + realReceiptText + "\n\nPrompt echo:\n" + promptWithTicket + "\n"
    );
    expect(laundered.ok).toBe(true);
    expect(laundered.gift_status).toBe("NICE_SEAL");
    expect(laundered.homomorphic_invariant).toBe("FABRICATED-IN-TICKET");
    expect(laundered.verification_cmd_rc).toBe(0);
    expect(laundered.leased_paths).toEqual([]);

    // Receipt-after-ticket: the SAME two blocks in the other order land
    // honestly on the real failing receipt. Pinning both directions proves
    // the channel is exactly last-wins — neither first-wins nor safest-wins —
    // so any future parser-side repair (provenance marking, ticket-strip
    // before admission) has a pinned behavior to invalidate.
    const honest = parseAgentTomlReceipt(
      "Prompt echo:\n" + promptWithTicket + "\n\nLane real receipt:\n" + realReceiptText + "\n"
    );
    expect(honest.ok).toBe(false);
    expect(honest.gift_status).toBe("COAL_REFUSAL");
    expect(honest.homomorphic_invariant).toBe("real failing run");
    expect(honest.verification_cmd_rc).toBe(1);
    expect(honest.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=1");

    // (2) MIXED-QUOTE ARRAY PAIRING: the splitter strips one outer bracket
    // pair, then pairs quotes left-to-right across the whole inner text — an
    // outer double-quote pair spanning an inner single-quote pair collapses
    // to ONE verbatim entry whose characters include the stray quotes
    // (probed live). Parse stays truthful to the claim's literal bytes; the
    // starvation risk (a checker counting entries sees one fabricated path,
    // not two) is checker-side and outside this lease.
    const mixed = parseAgentTomlReceipt(
      "```toml\n" +
        'lane_id = "A16"\n' +
        "leased_paths = [\"a', 'b\"]\n" +
        'homomorphic_invariant = "quote pairing is left-to-right"\n' +
        'blind_spot_checked = "mixed quotes collapse to one verbatim entry"\n' +
        "verification_cmd_rc = 0\n" +
        'gift_status = "NICE_SEAL"\n' +
        "```"
    );
    expect(mixed.ok).toBe(true);
    expect(mixed.leased_paths).toEqual(["a', 'b"]);
  });

  test("roster invariant ghost-phase seam battery (A16 crash-sled, probed live 2026-12-08): unknown phase literals are silently admitted by the exported verifier on caller-supplied rosters — lease-overlap blindness witnessed live, gate discrimination pins the seam to exactly the phase dimension, refusal side lives outside this lane's lease", () => {
    // HOLE 22 (found by live probe, not by reading): verifyRosterInvariants
    // (scripts/run-operation-0xdec25.ts:575) branches only on the exact
    // literals "A"/"D" (readOnly enforcement) and "B" (writer registration +
    // pairwise scan). A roster entry whose phase literal is anything else
    // falls through EVERY branch: it is never pushed to phaseBWriters, never
    // readOnly-checked, and therefore invisible to the CHIMNEY_LEASE_OVERLAP
    // scan — a 20-count roster with one ghosted phase silently verifies as a
    // 19-effective fleet. Live-probed against the real module with bun before
    // pinning: phase "X", lowercase "b", and whitespace-corrupted "B " all
    // pass without throwing.
    //
    // Blast radius, honestly bounded (also probed live):
    // - The SHIPPED roster cannot ghost: the data-side partition pin
    //   ("roster phases partition exactly") pins every AGENT_ROSTER entry to
    //   one of the three phase literals.
    // - The wave-document path is not exposed: buildWavePowlDocument
    //   (run-operation-0xdec25.ts:622) verifies and filters the AGENT_ROSTER
    //   CONSTANT only — it never consumes a caller-supplied roster — so a
    //   ghost can only reach the verifier through the exported API door this
    //   battery exercises (the same door every synthetic fail-closed arm
    //   above uses).
    // - The refusal side (a REFUSED[UNKNOWN_PHASE] gate in
    //   verifyRosterInvariants) lives in scripts/run-operation-0xdec25.ts,
    //   OUTSIDE this lane's lease — same convention as cohorts 18/21. This
    //   pin is the tripwire: the moment the verifier learns to refuse unknown
    //   phases, these not.toThrow pins flip red and force a conscious re-pin,
    //   so the seam cannot silently widen or silently close.
    const ghostPhase = (phase: string): CyberneticAgentSpec[] =>
      AGENT_ROSTER.map((a) =>
        a.id === "A16" ? ({ ...a, phase } as unknown as CyberneticAgentSpec) : a
      );
    for (const ghostLiteral of ["X", "b", "B ", "C"]) {
      expect(() => verifyRosterInvariants(ghostPhase(ghostLiteral))).not.toThrow();
    }

    // Lease-overlap blindness, witnessed as a PAIR: with A16's phase ghosted,
    // A17 poaching A16's leased file passes the verifier — the pairwise scan
    // iterates phaseBWriters only, so the poachee's ghost makes the poach
    // invisible. The SAME poach against the lawful roster is already pinned
    // to refuse (the A16/A17 arm of the fail-closed battery above), which is
    // the discriminator: the blindness is caused by the phase ghost, not by
    // the poach shape.
    const ghostedPoach = AGENT_ROSTER.map((a) => {
      if (a.id === "A16") return { ...a, phase: "X" } as unknown as CyberneticAgentSpec;
      if (a.id === "A17")
        return { ...a, writeScope: [...a.writeScope, "test/powl-ocel-orchestrator.test.ts"] };
      return a;
    });
    expect(() => verifyRosterInvariants(ghostedPoach)).not.toThrow();

    // Gate discrimination: the ghost seam is EXACTLY the phase dimension, not
    // a total verifier bypass. The earlier gates still fire on a ghosted
    // entry — agentType (line order: dup -> type -> phase branches) and
    // duplicate id — so a future REFUSED[UNKNOWN_PHASE] gate slots in after
    // them without reordering any existing refusal.
    const ghostAndGeneralist = AGENT_ROSTER.map((a) =>
      a.id === "A16"
        ? ({ ...a, phase: "X", agentType: "no-such-generalist" } as unknown as CyberneticAgentSpec)
        : a
    );
    expect(() => verifyRosterInvariants(ghostAndGeneralist)).toThrow(
      /REFUSED\[GENERALIST_AGENT\]: A16/
    );
    const ghostAndDup = AGENT_ROSTER.slice(0, 19).concat({
      ...ghostPhase("X")[15]!,
      id: "A01"
    });
    expect(() => verifyRosterInvariants(ghostAndDup)).toThrow(/Duplicate agent id: A01/);
  });

  test("roster invariant zero-writer-fleet seam battery (A16 crash-sled, probed live 2026-12-08): a caller-supplied 20-count roster drained of every Phase B writer using ONLY lawful phase literals verifies clean — writer-count law absent, refusal side lives outside this lane's lease", () => {
    // HOLE 27 (found by live probe against the real module, not by reading):
    // verifyRosterInvariants (scripts/run-operation-0xdec25.ts:575) registers
    // writers ONLY by the exact phase literal "B" and never requires ANY
    // writer to exist. Relabel every entry phase "A" — a LAWFUL literal, no
    // ghost involved (unlike HOLE 22) — with readOnly=true and writeScope=[],
    // and the A/D readOnly branch is satisfied verbatim for the whole fleet:
    // 20 unique lawful ids, zero Phase B writers, gate green. A roster with
    // no lane able to edit a file cannot be distinguished from a real fleet
    // by this verifier. Distinct arm from HOLE 22 by mechanism: that seam
    // needs an UNLAWFUL literal ("X"/"b"/"B "/"C"), so a
    // REFUSED[UNKNOWN_PHASE] gate alone would NOT close this one — the
    // missing law is a minimum-writer (or canonical-13-writer-set) check.
    const drainedFleet = AGENT_ROSTER.map((a) => ({
      ...a,
      phase: "A",
      readOnly: true,
      writeScope: [] as string[]
    })) as unknown as CyberneticAgentSpec[];
    expect(() => verifyRosterInvariants(drainedFleet)).not.toThrow();

    // Gate discrimination: the seam is EXACTLY the writer-count dimension,
    // not a total verifier bypass. The same drained fleet with ONE entry
    // relabeled back to "B" but keeping its drained empty lease throws the
    // Phase B writer law — proving the synthetic roster is well-formed and
    // the verifier's B-branch still fires on it (this positive arm is the
    // non-vacuity falsifier for the not.toThrow tripwire above).
    // Contextual annotation is load-bearing: without it the fresh literal
    // "B" widens to string and the array fails CyberneticAgentSpec[] at the
    // call below (TS2345 witnessed 2026-12-08). The shape itself is LAWFUL —
    // phase "B" is a real literal — so a plain annotation (not `as unknown
    // as`) is the honest fix; the verifier's job is to reject its LEASE.
    const oneResurrectedWriter: CyberneticAgentSpec[] = drainedFleet.map((a) =>
      a.id === "A05" ? { ...a, phase: "B", readOnly: false } : a
    );
    expect(() => verifyRosterInvariants(oneResurrectedWriter)).toThrow(
      /Phase B agent A05 must have non-empty writeScope/
    );

    // Blast radius, honestly bounded:
    // - The SHIPPED roster cannot be drained through this door: the data-side
    //   pins above ("roster has exactly 20 agents A01..A20", "all 13 Phase B
    //   Exclusive Chimney Leases are strictly pairwise disjoint", and the
    //   phases-partition-exactly pin) hold the AGENT_ROSTER constant itself.
    // - The wave-document path consumes only the constant (bounded the same
    //   way in HOLE 22's battery), so the hole is reachable only through the
    //   exported verifier API with caller-supplied rosters — the same door
    //   every synthetic fail-closed arm in this file uses.
    // - The refusal side (a REFUSED[NO_WRITERS] / canonical-writer-set gate
    //   in verifyRosterInvariants) lives in scripts/run-operation-0xdec25.ts,
    //   OUTSIDE this lane's lease — same tripwire convention as HOLE 22: the
    //   moment the verifier learns the writer-count law, the not.toThrow pin
    //   flips red and forces a conscious re-pin, so the seam cannot silently
    //   widen or silently close.
  });

  test("roster invariant lease-shape seam battery, RE-PINNED 2026-12-11 (A16 crash-sled, probed live): HOLE 28's absolute-shape half closed at the same raw-caller fold — every absolute spelling (plain, backslash-folded, trailing-slash, trailing-glob) now widens to the * sentinel and refuses via CHIMNEY_LEASE_OVERLAP; the lone wildcard writer over a drained fleet is the only open arm left (writer-count law); its refusal side lives outside this lane's lease", () => {
    // HOLE 28 (found by live probe 2026-12-08; RE-PINNED 2026-12-09 after the
    // traversal half closed; RE-PINNED 2026-12-11 after the absolute half
    // closed too):
    // verifyRosterInvariants (scripts/run-operation-0xdec25.ts:575) validates
    // the SHAPE of the fleet (count, id uniqueness, agentType membership,
    // phase branches, pairwise overlap). The 2026-12-08 witness expected
    // "../sibling-repo/src" (traversal escape) to verify clean — it stopped
    // doing so on 2026-12-09: scopesOverlap's raw-caller fold
    // (src/adapters/executors/lease-lock.ts foldRaw) posix.normalize()s every
    // raw scope and maps "" / "." / "/" / ".." / "../x" to the "*" sentinel,
    // so an escaping lease overlaps EVERY registered writer and the pairwise
    // scan refuses. The 2026-12-09 witness then expected "/etc/passwd"
    // (absolute, outside the checkout, no dot components) to remain clean —
    // it stopped doing so on 2026-12-11: foldRaw's final branch
    // (lease-lock.ts:163, `posix.isAbsolute(norm) ? "*" : norm`) now widens
    // EVERY absolute spelling to the "*" sentinel, because a 2-ary comparator
    // has no wsRoot to relativize against — under-overlap was fail-open (a
    // "/ws/src/x" vs its own alias "src/x" read disjoint), so over-
    // serialization is the designed fail-closed cost. The whole SHAPE family
    // (traversal + absolute) is therefore closed AT THE FOLD, the same
    // comparator-level mechanism that closed HOLE 29 (dot-aliases) — the
    // verifier itself still has no shape gate of its own. Distinct from
    // cohort 18's parse-surface witness (leased PATH CLAIMS in receipts
    // survive verbatim — that surface has no lawful reason to refuse a
    // string): THIS surface is the Chimney enforcement gate, whose whole job
    // is refusing leases that break the lane partition. Distinct from the
    // data-side pin below ("roster leases are lawful repo-relative existing
    // paths"): that holds the shipped AGENT_ROSTER constant; the verifier
    // gate itself never needed a shape law once the fold carries it.
    // Probed live with bun before re-pinning (all against the real module):
    // traversal THROW (both holder directions), absolute THROW for
    // "/etc/passwd", "\\etc\\passwd" (backslash fold), "/etc/" (trailing
    // separator), "/etc/**" (trailing glob), abs+same-tail-relative THROW,
    // ".etc/passwd" concrete relative NO_THROW (refusal keys on absolute
    // shape, not dot presence), lone wildcard over drained fleet NO_THROW.
    const withLease = (id: string, writeScope: string[]): CyberneticAgentSpec[] =>
      AGENT_ROSTER.map((a) => (a.id === id ? { ...a, writeScope } : a));

    // CLOSED FAMILY 1 (2026-12-09): traversal escape folds to the wildcard
    // sentinel and the pairwise scan refuses it against every real writer.
    // Both directions of the escape family pin the fold AND the pair-naming
    // order (the scan names the earlier roster writer first): a
    // parent-relative escape and a bare ".." — the fold maps both to "*", so
    // the refusal fires regardless of which writer carries it.
    expect(() =>
      verifyRosterInvariants(withLease("A05", ["../sibling-repo/src"]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP: A05/);
    expect(() =>
      verifyRosterInvariants(withLease("A06", ["../sibling-repo/src"]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP: A05 .* overlaps A06/);
    expect(() => verifyRosterInvariants(withLease("A06", [".."]))).toThrow(
      /CHIMNEY_LEASE_OVERLAP: A05 .* overlaps A06 \(\.\.\)/
    );

    // CLOSED FAMILY 2 (2026-12-11): the absolute-shape half. Every absolute
    // spelling widens to "*" at foldRaw:163 and the pairwise scan refuses it
    // against the first real writer (A06 after holder A05). Four spellings
    // pin the whole fold path: plain (isAbsolute direct), backslash
    // (replaceAll("\\","/") lands on a leading slash), trailing separator
    // (survives posix.normalize, stripped, then isAbsolute), trailing glob
    // (stripGlob strips "/**", then isAbsolute).
    expect(() =>
      verifyRosterInvariants(withLease("A05", ["/etc/passwd"]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP: A05 \(\/etc\/passwd\) overlaps A06/);
    expect(() =>
      verifyRosterInvariants(withLease("A05", ["\\etc\\passwd"]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP: A05 \(\\etc\\passwd\) overlaps A06/);
    expect(() =>
      verifyRosterInvariants(withLease("A05", ["/etc/"]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP: A05 \(\/etc\/\) overlaps A06/);
    expect(() =>
      verifyRosterInvariants(withLease("A05", ["/etc/**"]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP: A05 \(\/etc\/\*\*\) overlaps A06/);

    // Fold-precision discrimination (non-vacuity for Family 2): a concrete
    // RELATIVE spelling that merely looks absolute-adjacent (leading dot in
    // the tail, no dot segments) still verifies clean — the refusal keys on
    // posix.isAbsolute, not on dots or depth. Without this arm the Family 2
    // pins could be satisfied by a fold that widens everything.
    expect(() =>
      verifyRosterInvariants(withLease("A05", [".etc/passwd"]))
    ).not.toThrow();

    // Abs/relative same-tail arm, RE-FRAMED 2026-12-11 (was "truth arm, not
    // hole"): the 2026-12-09 surface admitted both and the no-overlap
    // verdict read as factually correct. The fold's absolute-widening
    // changed the verdict deliberately: "/etc/passwd" and "etc/passwd" now
    // REFUSE as an overlap pair, because the comparator cannot know whether
    // the absolute spelling is outside the workspace (host path) or inside
    // it (rooted alias) — it over-serializes instead, and the message shows
    // the concrete relative partner verbatim. The pin holds the designed
    // fail-closed over-refusal, not a miscompute.
    const absAndRelative = AGENT_ROSTER.map((a) =>
      a.id === "A05"
        ? { ...a, writeScope: ["/etc/passwd"] }
        : a.id === "A06"
          ? { ...a, writeScope: ["etc/passwd"] }
          : a
    );
    expect(() => verifyRosterInvariants(absAndRelative)).toThrow(
      /CHIMNEY_LEASE_OVERLAP: A05 \(\/etc\/passwd\) overlaps A06 \(etc\/passwd\)/
    );

    // OPEN ARM (the whole remaining hole; probed live 2026-12-11): the
    // pairwise scan cannot save a drained fleet whose ONLY writer claims
    // the wildcard — no second writer exists to overlap. One lane owning
    // the whole repo plus 19 readOnly lanes verifies green (HOLE 27's
    // missing writer-count law, composed with the old HOLE 28 wildcard
    // shape). (Two wildcard writers DO collide — discriminator below — so
    // this is strictly the single-writer composition.) The moment a
    // REFUSED[NO_WRITERS]-class writer-count gate lands in the verifier,
    // this pin flips red as the conscious re-pin.
    const loneStarOverDrained = AGENT_ROSTER.map((a) =>
      a.id === "A05"
        ? { ...a, phase: "B", readOnly: false, writeScope: ["*"] }
        : { ...a, phase: "A", readOnly: true, writeScope: [] }
    ) as unknown as CyberneticAgentSpec[];
    expect(() => verifyRosterInvariants(loneStarOverDrained)).not.toThrow();

    // Gate discrimination (non-vacuity for the not.toThrow pin): the
    // pairwise scan is armed and fires on the SAME fleet shapes the moment a
    // partner exists — a wildcard writer beside a normal writer, or two
    // writers claiming one absolute path, both throw. So the open hole is
    // exactly the writer-count composition, not a dead verifier and not a
    // wildcard blind spot in scopesOverlap (the fail-safe normalization
    // battery already pins that).
    expect(() => verifyRosterInvariants(withLease("A05", ["*"]))).toThrow(
      /CHIMNEY_LEASE_OVERLAP: A05/
    );
    const twinAbs = AGENT_ROSTER.map((a) =>
      a.id === "A05" || a.id === "A06" ? { ...a, writeScope: ["/etc/passwd"] } : a
    );
    expect(() => verifyRosterInvariants(twinAbs)).toThrow(/CHIMNEY_LEASE_OVERLAP/);

    // Data-side blast radius: the shipped roster carries none of the escaping
    // shapes, so the open arm is inactive at home (this arm is what makes
    // the hole a caller-supplied-roster seam, matching the HOLE 22/27
    // boundary).
    const shippedScopes = AGENT_ROSTER.flatMap((a) => a.writeScope);
    expect(shippedScopes.some((p) => p === "*")).toBe(false);
    expect(shippedScopes.some((p) => p.startsWith("/"))).toBe(false);
    expect(shippedScopes.some((p) => p.startsWith(".."))).toBe(false);

    // Refusal side (a REFUSED[NO_WRITERS]-class writer-count gate in
    // verifyRosterInvariants) lives in scripts/run-operation-0xdec25.ts,
    // OUTSIDE this lane's lease — same tripwire convention as HOLE 22/27:
    // the moment the verifier learns the writer-count law, the
    // loneStarOverDrained pin flips red and forces a conscious re-pin. The
    // 2026-12-09 traversal flip and the 2026-12-11 absolute flip were this
    // convention working as designed — both closures landed in the shared
    // comparator (lease-lock.ts foldRaw), one surface down from the
    // verifier, exactly as HOLE 29's witness forecast ("one call, not new
    // machinery").
  });

  test("roster invariant dot-alias lease seam battery, RE-PINNED 2026-12-09 (A16 crash-sled, probed live): './'-prefixed and interior-dot spellings of one physical file now collide in the CHIMNEY_LEASE_OVERLAP pairwise scan via the raw-caller posix.normalize fold — HOLE 29 closed at this surface; the scan's alias-honesty is pinned in both directions, refusal side lives outside this lane's lease", () => {
    // HOLE 29 (found by live probe 2026-12-08, RE-PINNED 2026-12-09 after the
    // surface moved under this witness and flipped the tripwire red):
    // verifyRosterInvariants (scripts/run-operation-0xdec25.ts:601-611) feeds
    // the RAW writeScope strings into anyScopeOverlaps. The 2026-12-08
    // witness expected dot-aliased spellings of one physical file to dodge
    // the pairwise scan — they no longer do: scopesOverlap's raw-caller fold
    // (src/adapters/executors/lease-lock.ts foldRaw) runs posix.normalize()
    // over every raw scope, so "./x", "a/./x", and "a/b/../b/x" all fold onto
    // their canonical spellings before the equality/prefix branches fire.
    // Two registered writers DO share one physical file and the scan now
    // computes "overlap". The closure happened WITHOUT the verifier calling
    // normalizeWriteScope — the fold moved into the comparison function both
    // surfaces share, which is the exact fix shape this witness forecast as
    // "one call, not new machinery" (the machinery was already pinned one
    // surface down; the comparison now carries the same law). Probed live
    // with bun before re-pinning: all three alias spellings THROW.
    const withLease = (id: string, writeScope: string[]): CyberneticAgentSpec[] =>
      AGENT_ROSTER.map((a) => (a.id === id ? { ...a, writeScope } : a));
    const a05File = "src/adapters/executors/types.ts";
    expect(AGENT_ROSTER.find((a) => a.id === "A05")!.writeScope).toContain(a05File);

    // Single-poacher refusal pins, probed live with bun before re-pinning:
    // three distinct alias spellings of A05's file on A06 all REFUSE. The
    // pairwise message names the earlier roster writer first (A05 holds the
    // canonical spelling; the fold makes the alias comparable to it), so the
    // strongest arm can name the pair exactly.
    expect(() => verifyRosterInvariants(withLease("A06", [`./${a05File}`]))).toThrow(
      /CHIMNEY_LEASE_OVERLAP/
    );
    expect(() =>
      verifyRosterInvariants(withLease("A06", ["src/./adapters/executors/types.ts"]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP/);
    expect(() =>
      verifyRosterInvariants(withLease("A06", ["src/adapters/executors/../executors/types.ts"]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP/);

    // Composition arm (two poachers, two DIFFERENT alias spellings of the
    // same physical file): the partition violation is caught twice over —
    // every aliased spelling folds onto the canonical file, so whichever
    // pair the scan reaches first refuses. This is the strongest form of the
    // old seam: only a normalization fold in the comparison could close it,
    // and that fold is now pinned here in its closed state.
    const twinAlias = AGENT_ROSTER.map((a) => {
      if (a.id === "A06") return { ...a, writeScope: [`./${a05File}`] };
      if (a.id === "A07") return { ...a, writeScope: ["src/./adapters/executors/types.ts"] };
      return a;
    });
    expect(() => verifyRosterInvariants(twinAlias)).toThrow(/CHIMNEY_LEASE_OVERLAP/);

    // Channel discrimination (non-vacuity for every toThrow pin above): the
    // scan fires through each branch it computes, and the folded alias arms
    // must route through the SAME refusal as the canonical forms — not some
    // looser accidental channel. Canonical spelling throws (equality
    // branch); the darwin case-fold catches the case-aliased spelling
    // (internal toLowerCase); the trailing-slash spelling is caught by the
    // prefix branch; the dot-aliased spellings above are caught by the fold
    // + equality/prefix branches. No branch is dead, and no branch admits a
    // spelling family the others refuse.
    expect(() => verifyRosterInvariants(withLease("A06", [a05File]))).toThrow(
      /CHIMNEY_LEASE_OVERLAP/
    );
    expect(() =>
      verifyRosterInvariants(withLease("A06", ["SRC/adapters/executors/types.ts"]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP/);
    expect(() =>
      verifyRosterInvariants(withLease("A06", [`${a05File}/`]))
    ).toThrow(/CHIMNEY_LEASE_OVERLAP/);

    // Anti-vacuity truth arm for the refusal side: the fold the verifier
    // surface now rides is the same lease-lock machinery pinned one surface
    // down — normalizeWriteScope maps every alias spelling above onto the
    // canonical path, and folded forms overlap canonically. The two surfaces
    // agree: whatever the scan refuses, the normalized layer would compute
    // as overlapping. RE-PINNED 2026-12-13 (A16 crash-sled repair): against a
    // REAL root — the old "/tmp/a16-dot-alias-ws" literal named a missing
    // directory, and the existence-dependent ancestor fold (lease-lock.ts)
    // walked above it through darwin's /tmp symlink, escaping to "*" and
    // red-herringing the anti-vacuity arm while the refusal pins stayed true.
    const ws = mkdtempSync(join(tmpdir(), "a16-dot-alias-ws-"));
    try {
      for (const alias of [`./${a05File}`, "src/./adapters/executors/types.ts"]) {
        const folded = normalizeWriteScope(ws, [alias]);
        expect(folded).toEqual([a05File]);
        expect(anyScopeOverlaps(folded, [a05File])).toBe(true);
      }
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }

    // Disjointness truth arm (the refusal must not over-close): two writers
    // claiming DIFFERENT files whose spellings merely share a parent
    // directory stay disjoint through the fold — posix.normalize never
    // collapses sibling paths, so the closed seam widened nothing.
    const siblings = AGENT_ROSTER.map((a) =>
      a.id === "A06" ? { ...a, writeScope: ["./src/adapters/lease-lock.ts"] } : a
    );
    expect(() => verifyRosterInvariants(siblings)).not.toThrow();

    // Data-side blast radius: the shipped roster carries none of the alias
    // spellings, so the old hole was inactive at home — a
    // caller-supplied-roster seam matching the HOLE 22/27/28 boundary.
    const shippedScopes = AGENT_ROSTER.flatMap((a) => a.writeScope);
    expect(shippedScopes.some((p) => p.startsWith("./"))).toBe(false);
    expect(shippedScopes.some((p) => p.includes("/./"))).toBe(false);
    expect(shippedScopes.some((p) => p.includes("/../"))).toBe(false);
  });

  test("A16 crash-sled transport battery 3, cohort 22 (probed live): unfenced CRLF tails admit truthfully through the line-anchored fallback while the identical tolerance never loosens admission, and quoted comma/bracket metacharacters in lease claims stay verbatim", () => {
    // Line 870 pins the FENCED channel under CRLF; the UNFENCED fallback
    // (extractCandidateTomlBlocks line-anchored tail collector) splits on
    // /\r?\n/ too, but that tolerance was unpinned — a transport-only
    // relaxation of the collector must never become an admission relaxation.
    // Probed live with bun before pinning: truthful admit, then the SAME
    // receipt body with a fatal rc defect refuses (the CRLF form reaches the
    // strict dec_int gate, so tolerance is transport-only on both channels).
    const crlfBody = [
      'lane_id = "A16"',
      'agent_type = "test-author"',
      'leased_paths = ["test/powl-ocel-orchestrator.test.ts"]',
      'homomorphic_invariant = "crlf tail transport, admission unchanged"',
      'blind_spot_checked = "unfenced fallback line-splitting under CRLF"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ].join("\r\n");
    const crlfTail = parseAgentTomlReceipt(crlfBody);
    expect(crlfTail.ok).toBe(true);
    expect(crlfTail.lane_id).toBe("A16");
    expect(crlfTail.verification_cmd_rc).toBe(0);
    expect(crlfTail.gift_status).toBe("NICE_SEAL");
    expect(crlfTail.leased_paths).toEqual(["test/powl-ocel-orchestrator.test.ts"]);

    const crlfDefective = parseAgentTomlReceipt(
      crlfBody.replace("verification_cmd_rc = 0", "verification_cmd_rc = 0x00")
    );
    expect(crlfDefective.ok).toBe(false);
    expect(crlfDefective.gift_status).toBe("COAL_REFUSAL");

    // Metacharacter truthfulness in the array splitter
    // (parseTomlStringArray): the quoted-alternative-first regex must keep a
    // comma INSIDE a quoted path and a closing bracket INSIDE a quoted path
    // verbatim — a splitter that split on , or ] inside quotes would
    // fabricate extra lease entries (cohort 20's junk-after-closer family)
    // or truncate one. Probed live with bun before pinning.
    const metachar = parseAgentTomlReceipt(
      '```toml\n' +
        [
          'lane_id = "A16"',
          'agent_type = "test-author"',
          'leased_paths = ["a,b.ts", "c]d.ts"]',
          'homomorphic_invariant = "quoted metacharacters stay verbatim"',
          'blind_spot_checked = "comma and bracket inside quoted lease claims"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ].join("\n") +
        "\n```"
    );
    expect(metachar.ok).toBe(true);
    expect(metachar.leased_paths).toEqual(["a,b.ts", "c]d.ts"]);
  });

  test("A16 crash-sled comment-channel battery, cohort 23 (probed live): '#' inside quoted array elements and quoted scalar identities stays verbatim, a trailing comment after the array closer stays truthful, tab separators are decoration, per-line comment stripping never splits a fenced block — and the bare-token '#' truncation polarity admits a truncated identity as it stands, refusal side outside this lane's lease", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) before pinning — same
    // discipline as cohorts 17-22. The comment stripper's quote-toggle law is
    // pinned from its FAIL-CLOSED side (cohort 8's escaped-backslash pollution,
    // HOLE 19's apostrophe truncation); the truthfulness side for '#' INSIDE
    // quoted values was never pinned, and neither was the array-closer trailing
    // comment form (rc/gift trailing comments are pinned at 1949/4279). A
    // stripper that lost quote-awareness would truncate every lawful annotated
    // value at its first '#' — these pins flip red the moment that happens.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "comment-channel truthfulness probed live"',
        'blind_spot_checked = "quoted-hash integrity and truncation polarity pinned"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");
    const fenced = (body: string): string => "```toml\n" + body + "\n```";

    // Premise pin: the canonical shape admits, so every arm below is a real
    // delta against a live green baseline, not a vacuous pass on a dead parser.
    const base = parseAgentTomlReceipt(fenced(lines()));
    expect(base.ok).toBe(true);
    expect(base.gift_status).toBe("NICE_SEAL");

    // Quoted-hash array truthfulness: '#' inside a double-quoted element sits
    // inside the quote toggle, so the stripper must keep the line whole and the
    // splitter must deliver BOTH paths byte-identical. Losing quote-awareness
    // truncates the element at '#' and fabricates a lease ("test/x" instead of
    // "test/x#y.ts") — the exact fabrication class HOLE 19 documents for
    // single-quoted prose, here witnessed on the lease channel itself.
    const quotedHashArray = parseAgentTomlReceipt(
      fenced(lines((l) => (l.startsWith("leased_paths") ? 'leased_paths = ["test/x#y.ts", "test/z.ts"]' : l)))
    );
    expect(quotedHashArray.ok).toBe(true);
    expect(quotedHashArray.leased_paths).toEqual(["test/x#y.ts", "test/z.ts"]);

    // Quoted-hash scalar identities, both quote kinds: the identity line is the
    // repair loop's remapping key, so a hash-bearing quoted identity must
    // survive verbatim in BOTH quote forms — a truncated "A" (the unquoted
    // polarity pinned below) or a quote-glued tail would break every
    // diagnostics[<lane>] write in mapFailuresToPhaseBLanes.
    const dblQuotedHashLane = parseAgentTomlReceipt(
      fenced(lines((l) => (l.startsWith("lane_id") ? 'lane_id = "A#16"' : l)))
    );
    expect(dblQuotedHashLane.ok).toBe(true);
    expect(dblQuotedHashLane.lane_id).toBe("A#16");
    const singleQuotedHashLane = parseAgentTomlReceipt(
      fenced(lines((l) => (l.startsWith("lane_id") ? "lane_id = 'A#16'" : l)))
    );
    expect(singleQuotedHashLane.ok).toBe(true);
    expect(singleQuotedHashLane.lane_id).toBe("A#16");

    // Trailing comment AFTER the array closer: the '#' lands outside any quote
    // (both toggles closed), the stripper cuts there, and the closer survives —
    // the annotated array parses identically to the canonical one. A stripper
    // that cut BEFORE quote evaluation would amputate the closing bracket and
    // leave the unterminated form cohort 17 rescues — same lease, different
    // code path, so this pin holds the intended order: strip-then-parse, with
    // quotes honored during the strip.
    const trailingAfterArray = parseAgentTomlReceipt(
      fenced(
        lines((l) =>
          l.startsWith("leased_paths") ? 'leased_paths = ["test/a.ts", "test/b.ts"] # two claims' : l
        )
      )
    );
    expect(trailingAfterArray.ok).toBe(true);
    expect(trailingAfterArray.leased_paths).toEqual(["test/a.ts", "test/b.ts"]);

    // Truncation polarity, bare-token identity (HOLE 19's sibling on the
    // identity channel): an UNQUOTED value has no quote toggle, so the '#'
    // lands "outside quotes" and the stripper cuts the line at it — the bare
    // token truncates to "A" and the receipt ADMITS with the truncated
    // identity, as it stands today. This is a fabrication channel (an identity
    // matching no roster entry, unremappable by the repair loop, exactly like
    // HOLE 18's array-on-scalar admission); the refusal-side gate lives in the
    // criterion module outside this lane's lease, so the pin witnesses the hole
    // alive and flips red the moment the owning lane closes or reshapes it.
    const bareTokenHash = parseAgentTomlReceipt(
      fenced(lines((l) => (l.startsWith("lane_id") ? "lane_id = A#16" : l)))
    );
    expect(bareTokenHash.ok).toBe(true);
    expect(bareTokenHash.gift_status).toBe("NICE_SEAL");
    expect(bareTokenHash.lane_id).toBe("A");

    // Tab separators are decoration: the kv layer trims both key and value, so
    // tab-indented receipts parse identically to the space form (the 3121
    // battery pins spaces; editors and templates emit tabs too).
    const tabReceipt = parseAgentTomlReceipt(
      fenced(lines((l) => (l.startsWith("lane_id") ? "lane_id\t=\t\"A16\"" : l)))
    );
    expect(tabReceipt.ok).toBe(true);
    expect(tabReceipt.lane_id).toBe("A16");
    expect(tabReceipt.verification_cmd_rc).toBe(0);
    expect(tabReceipt.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // Comment-only line between keys inside a FENCED block: stripping is
    // per-line AFTER block extraction, so a comment line neither splits the
    // block nor lands in the kv map — the receipt parses whole. (The unfenced
    // prose-interleave twin is pinned at 3179; this holds the fenced path.)
    const interstitial = parseAgentTomlReceipt(
      fenced(
        [
          'lane_id = "A16"',
          "# interstitial audit note between keys",
          'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
          'homomorphic_invariant = "fenced interstitial comment probed live"',
          'blind_spot_checked = "comment line never splits a fenced block"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ].join("\n")
      )
    );
    expect(interstitial.ok).toBe(true);
    expect(interstitial.lane_id).toBe("A16");
    expect(interstitial.gift_status).toBe("NICE_SEAL");
    expect(interstitial.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
  });

  test("Two-Pass wave-loop trajectory is behaviorally falsified over the exported criterion surface: consecutive-not-cumulative halt, dirty-confirmation reset, full re-dispatch after dirty, MAX_WAVES exhaustion terminates ALGEDONIC, confirmation consumes only Phase C + Krampus evidence", () => {
    // The 938/2481 batteries pin the loop's transition law as SOURCE TEXT only.
    // Text pins cannot distinguish a law whose semantics were mirrored
    // incorrectly into a reader's head — this battery executes the transition
    // law over the EXPORTED surface (parseAgentTomlReceipt ->
    // evaluateSilentNightClean -> Phase B conjunction -> MAX_WAVES) and
    // falsifies the four trajectory behaviors a wrong mental model would get
    // wrong. Premise pins keep the driver honest: if the loop mechanics in the
    // script ever change shape, the premise below breaks visibly instead of
    // leaving a passing trajectory that models a law that no longer exists.
    // Driver + premise probed live 2026-12-07 (all scenario outcomes witnessed
    // before pinning; nothing below asserted from reading alone).
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // --- Premise: the loop mechanics the driver mirrors are still the shipped ones ---
    expect(scriptSource).toMatch(/const isConfirmationWave = consecutiveCleanWaves === 1;/);
    expect(scriptSource).toMatch(
      /if \(silentNightClean\) \{\s*\n\s*consecutiveCleanWaves \+= 1;\s*\n\s*\} else \{\s*\n\s*consecutiveCleanWaves = 0;/
    );
    expect(scriptSource).toMatch(/if \(consecutiveCleanWaves >= 2\) \{\s*\n\s*break;/);
    expect(scriptSource).toMatch(/for \(let wave = 1; wave <= MAX_WAVES; wave \+= 1\)/);
    expect(scriptSource).toMatch(/return convergedTwice \? 0 : 1;/);
    // Wave-11 rider (A16, 2026-12-07): the streak's SEED and the exit's
    // derivation from that same counter are part of the transition law — a
    // loop initialized at 1 (wave 1 born "already clean once", confirmation
    // semantics silently shifted) or exiting on a shadow counter would
    // invalidate every trajectory below while this premise block stayed green.
    expect(scriptSource).toMatch(/let consecutiveCleanWaves = 0;/);
    expect(scriptSource).toMatch(/const convergedTwice = consecutiveCleanWaves >= 2;/);

    // --- Real-parsed receipt stock (zero mocks: every receipt below goes through the real admission parser) ---
    const krampusReceipt = (id: string, nice: boolean) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          `lane_id = "${id}"\n` +
          "leased_paths = []\n" +
          'homomorphic_invariant = "projection hash1 == hash2"\n' +
          'blind_spot_checked = "digest compared byte-for-byte"\n' +
          "verification_cmd_rc = 0\n" +
          `gift_status = "${nice ? "NICE_SEAL" : "COAL_REFUSAL"}"\n` +
          "```"
      );
    const bReceipt = (id: string, nice: boolean) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          `lane_id = "${id}"\n` +
          'leased_paths = ["src/lane-probe.ts"]\n' +
          'homomorphic_invariant = "trajectory wave clean"\n' +
          'blind_spot_checked = "receipt stock parsed, not constructed"\n' +
          "verification_cmd_rc = 0\n" +
          `gift_status = "${nice ? "NICE_SEAL" : "COAL_REFUSAL"}"\n` +
          "```"
      );
    const krampusNice = ["A18", "A19", "A20"].map((id) => krampusReceipt(id, true));
    const krampusDirty = ["A18", "A19", "A20"].map((id) => krampusReceipt(id, id !== "A19"));
    expect(krampusNice.every((r) => r.ok)).toBe(true);
    expect(krampusDirty.some((r) => !r.ok)).toBe(true);
    const cleanC = { ok: true, projectionZeroByteDiff: true };
    const dirtyC = { ok: false, projectionZeroByteDiff: false };
    const bNice = ["A05", "A06"].map((id) => bReceipt(id, true));
    const bDirty = ["A05", "A06"].map((id) => bReceipt(id, id === "A05"));
    const phaseBAllNice = (rs: readonly AgentTomlReceipt[]) =>
      Object.values(rs).every((r) => r.ok && r.gift_status === "NICE_SEAL");

    interface WaveVector {
      cOk: boolean;
      krampusNice: boolean;
      bOk: boolean;
    }
    const fullWaveVerdict = (v: WaveVector): boolean =>
      evaluateSilentNightClean(v.cOk ? cleanC : dirtyC, v.krampusNice ? krampusNice : krampusDirty, []) &&
      phaseBAllNice(v.bOk ? bNice : bDirty);

    // Homomorphic wave loop (premise-pinned above): confirmation pass skips
    // Phase B ({} receipts — vacuous-true BY DESIGN, the skip is the point),
    // while Phase C and the Krampus audit are still consumed (confirmation is
    // re-verification, never inheritance).
    const runTrajectory = (waves: readonly WaveVector[]) => {
      let streak = 0;
      const trace: Array<{ wave: number; confirmation: boolean; clean: boolean; streakAfter: number }> = [];
      let exit = 1;
      for (let wave = 1; wave <= MAX_WAVES; wave += 1) {
        const confirmation = streak === 1;
        const v = waves[wave - 1]!;
        const clean = confirmation
          ? evaluateSilentNightClean(
              v.cOk ? cleanC : dirtyC,
              v.krampusNice ? krampusNice : krampusDirty,
              []
            ) && phaseBAllNice([])
          : fullWaveVerdict(v);
        streak = clean ? streak + 1 : 0;
        trace.push({ wave, confirmation, clean, streakAfter: streak });
        if (streak >= 2) {
          exit = 0;
          break;
        }
      }
      return { trace, exit, streak, wavesExecuted: trace.length };
    };

    // (a) Two clean waves halt at exactly wave 2 with exit 0 (CONVERGED_TWICE
    // per the pinned status ternary). A criterion needing 3+ passes, or one
    // that halted after a single clean wave, breaks this trace.
    const a = runTrajectory([
      { cOk: true, krampusNice: true, bOk: true },
      { cOk: true, krampusNice: true, bOk: true }
    ]);
    expect(a.wavesExecuted).toBe(2);
    expect(a.exit).toBe(0);
    expect(a.trace.map((t) => t.confirmation)).toEqual([false, true]);
    expect(a.trace.map((t) => t.streakAfter)).toEqual([1, 2]);

    // (b) CONSECUTIVE, not cumulative: a dirty wave in the middle (here it is
    // even the wave that would have been the confirmation pass) resets the
    // streak and forces a full repair re-dispatch. Cumulative counting would
    // halt at wave 3 (2-of-3 clean); the consecutive law defers the halt to
    // wave 4 — the reset branch's reachability, witnessed as a trajectory.
    const b = runTrajectory([
      { cOk: true, krampusNice: true, bOk: true },
      { cOk: false, krampusNice: false, bOk: false },
      { cOk: true, krampusNice: true, bOk: true },
      { cOk: true, krampusNice: true, bOk: true }
    ]);
    expect(b.wavesExecuted).toBe(4);
    expect(b.exit).toBe(0);
    expect(b.trace.map((t) => t.clean)).toEqual([true, false, true, true]);
    expect(b.trace.map((t) => t.streakAfter)).toEqual([1, 0, 1, 2]);
    // The dirty wave also un-confirmationed the NEXT wave: wave 3 is a full
    // Phase B re-dispatch, not a confirmation pass — the loop never confirms
    // on the wave immediately after a reset.
    expect(b.trace[2]!.confirmation).toBe(false);
    expect(b.trace[3]!.confirmation).toBe(true);

    // (c) Never-clean exhausts the cap: exactly MAX_WAVES waves execute, the
    // confirmation pass NEVER fires (streak never reaches 1), and the exit is
    // the fail-closed 1 (ALGEDONIC_HALT per the pinned status ternary). An
    // unbounded retry loop, or a crash-free-but-nonzero exit, breaks this.
    const c = runTrajectory(
      Array.from({ length: MAX_WAVES }, () => ({ cOk: false, krampusNice: false, bOk: false }))
    );
    expect(c.wavesExecuted).toBe(MAX_WAVES);
    expect(c.trace.every((t) => !t.confirmation && !t.clean && t.streakAfter === 0)).toBe(true);
    expect(c.exit).toBe(1);

    // (d) The wave immediately AFTER a dirty wave is a full re-dispatch (the
    // reset also resets the confirmation schedule): dirty at 1, fully clean
    // re-dispatch at 2, confirmation-only at 3, halt at 3. This is the
    // load-bearing repair-loop semantics — the first clean wave after a
    // failure must still carry the full fleet's evidence before anything is
    // confirmed on it.
    const d = runTrajectory([
      { cOk: false, krampusNice: false, bOk: false },
      { cOk: true, krampusNice: true, bOk: true },
      { cOk: true, krampusNice: true, bOk: true }
    ]);
    expect(d.wavesExecuted).toBe(3);
    expect(d.exit).toBe(0);
    expect(d.trace.map((t) => t.confirmation)).toEqual([false, false, true]);
    expect(d.trace.map((t) => t.streakAfter)).toEqual([0, 1, 2]);

    // (e) A DIRTY confirmation pass resets instead of advancing: wave 1 clean
    // schedules wave 2 as confirmation; the confirmation's Phase C failure
    // (Phase B is skipped but Phase C + Krampus still run) drags the streak
    // back to 0, so cumulative cleanliness (3-of-4 clean waves) never halts
    // early — the halt lands at wave 4 on genuinely consecutive evidence.
    // Confirmation is re-verification of Phase C/D, never an inheritance of
    // wave 1's verdict.
    const e = runTrajectory([
      { cOk: true, krampusNice: true, bOk: true },
      { cOk: false, krampusNice: true, bOk: true },
      { cOk: true, krampusNice: true, bOk: true },
      { cOk: true, krampusNice: true, bOk: true }
    ]);
    expect(e.wavesExecuted).toBe(4);
    expect(e.exit).toBe(0);
    expect(e.trace[1]!.confirmation).toBe(true);
    expect(e.trace[1]!.clean).toBe(false);
    expect(e.trace[1]!.streakAfter).toBe(0);
    expect(e.trace[3]!.streakAfter).toBe(2);

    // (f) The Phase B arm holds veto power ALONE: Phase C clean, 3/3 Krampus
    // NICE_SEAL, one of two dispatched lanes COAL — the wave must go dirty.
    // This isolates the trajectory from (b)/(c), where Phase B dirtiness was
    // masked by simultaneous Phase C/Krampus failures: a `.some` regression on
    // the Phase B conjunction (pinned textually at 2481 and behaviorally at
    // 986(4)) would read wave 2 clean and halt at wave 3 while a dirty lane
    // rides the seal. The dirty Phase B wave is deliberately placed on a
    // streak-0 wave (after a Krampus-dirty wave 1): a confirmation pass skips
    // Phase B entirely, so a Phase B veto can only be witnessed on a full
    // dispatch wave.
    const f = runTrajectory([
      { cOk: true, krampusNice: false, bOk: true },
      { cOk: true, krampusNice: true, bOk: false },
      { cOk: true, krampusNice: true, bOk: true },
      { cOk: true, krampusNice: true, bOk: true }
    ]);
    expect(f.trace[0]!.streakAfter).toBe(0);
    expect(f.trace[1]!.confirmation).toBe(false);
    expect(f.trace[1]!.clean).toBe(false);
    expect(f.trace[1]!.streakAfter).toBe(0);
    expect(f.trace[2]!.clean).toBe(true);
    expect(f.trace[2]!.streakAfter).toBe(1);
    expect(f.wavesExecuted).toBe(4);
    expect(f.exit).toBe(0);
  });

  test("repair-loop attribution routing is pinned: Phase B-only iteration, lease/id mention predicate, diagnostics merge, empty-guard fallback — broadcast, no-routing, and recon-lane regressions all break pins", () => {
    // mapFailuresToPhaseBLanes is unexported (same lawful instrument class as
    // the 2564/2602 source pins), but its ROUTING law had zero falsifiers: the
    // two existing repair-loop tests pin the call site and the fallback
    // literal, not the predicate that decides WHICH lane eats a failure. A
    // regression to broadcast (every Phase B lane re-dispatched on any
    // failure) destroys repair targeting — waves stop following the evidence —
    // while every other pin stays green. Pins + mutations probed live
    // 2026-12-07 against the real script source; the routing witness runs the
    // pinned predicate shape over the REAL roster data to prove it is
    // discriminating (narrow routing, not broadcast; unmatched text drains to
    // the pinned fallback), not a vacuous mirror.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // (1) The iteration domain is Phase B writers ONLY: diagnostics keys are
    // dispatch targets, and only Phase B lanes are dispatchable. Widening to
    // the full roster would route repair tickets at readOnly recon/Krampus
    // lanes (silently ignored by the wave builders, which filter phase === "B"
    // — dead diagnostics keys); narrowing below B loses targeting entirely.
    const phaseBLoopPin =
      /for \(const a of AGENT_ROSTER\.filter\(\(x\) => x\.phase === "B"\)\) \{/;
    expect(scriptSource).toMatch(phaseBLoopPin);
    // Mutation-checked: the pin discriminates the recon/Krampus widening.
    expect(phaseBLoopPin.test(scriptSource.replace('x.phase === "B"', "true"))).toBe(false);

    // (2) The mention predicate is a DISJUNCTION with both arms intact: a lane
    // routes when the failure text names one of its lease paths OR its lane
    // id. Dropping the writeScope arm kills path-based attribution (the most
    // common signal — Phase C output tails quote failing file paths);
    // dropping the id arm kills id-based attribution (A18's audit prose names
    // lane ids). Both arms must survive as written.
    const mentionsPin =
      /const mentions = a\.writeScope\.some\(\(p\) => combined\.includes\(p\)\) \|\| combined\.includes\(a\.id\);/;
    expect(scriptSource).toMatch(mentionsPin);
    expect(mentionsPin.test(scriptSource.replace("a.writeScope.some((p) => combined.includes(p)) || ", ""))).toBe(
      false
    );
    expect(mentionsPin.test(scriptSource.replace(" || combined.includes(a.id)", ""))).toBe(false);

    // (3) The merge is APPENDITIVE: a lane that already failed its own receipt
    // keeps its receipt-failure diagnostic AND gains the Phase C tail —
    // replacing instead of merging would erase the receipt-side reason
    // (mapFailuresToPhaseBLanes seeds diagnostics[id] from failed receipts
    // before the routing loop).
    expect(scriptSource).toMatch(
      /diagnostics\[a\.id\] = \[diagnostics\[a\.id\], combined\]\.filter\(Boolean\)\.join\("\\n"\);/
    );

    // (4) The empty-guard drains unmatched failures into the NAMED fallback
    // set in one composite shape (guard + loop + assignment): 2537/2538 pin
    // the fallback literal at its two sites; this pins the GUARD condition
    // that routes between targeted routing and fallback, so a guard inversion
    // (fallback on every wave, targeted routing never) breaks here.
    expect(scriptSource).toMatch(
      /if \(Object\.keys\(diagnostics\)\.length === 0\) \{\s*\n\s*for \(const fallback of \["A07", "A15", "A16", "A17"\]\) \{\s*\n\s*diagnostics\[fallback\] = combined;/
    );

    // (5) Behavioral witness over the REAL roster: the pinned predicate shape,
    // evaluated on the shipped AGENT_ROSTER, routes a Phase C failure tail
    // naming exactly A16's leased file to exactly ["A16"] — narrow, nonempty,
    // and a proper subset of the 13 dispatchable lanes (broadcast would be
    // 13; empty would drain to fallback). An unmatched failure text routes
    // NOTHING, which is precisely the precondition the pinned empty-guard
    // exists to catch: the fallback is reachable and load-bearing. This
    // witness pins that the roster DATA supports discrimination — a future
    // lease change that made every lane match every failure (or no lane match
    // anything) must consciously edit this.
    const routeByPredicate = (combined: string): string[] =>
      AGENT_ROSTER
        .filter((x) => x.phase === "B")
        .filter((a) => a.writeScope.some((p) => combined.includes(p)) || combined.includes(a.id))
        .map((a) => a.id);
    const phaseBCount = AGENT_ROSTER.filter((a) => a.phase === "B").length;
    expect(phaseBCount).toBe(13);

    const a16FailureTail =
      "[chicago-gate-suite rc=1]\nerror: test/powl-ocel-orchestrator.test.ts:\n  2 tests failed";
    const routed = routeByPredicate(a16FailureTail);
    expect(routed).toEqual(["A16"]);
    expect(routed.length).toBeGreaterThan(0);
    expect(routed.length).toBeLessThan(phaseBCount);

    const unmatchedText = "error: EPERM, open 'src/generated/receipt.ts'\nexit 1";
    expect(routeByPredicate(unmatchedText)).toEqual([]);
  });

  test("roster write-boundary battery: src/generated projections and the criterion module are lease-proof, per-lane scopes are internally duplicate-free (pairwise-invisible gaps pinned + mutation witnesses)", () => {
    // (1) src/generated/** is projection territory: edits flow through the
    // owning ontology + generator (house law), never a hand-patched
    // projection, so no lane — writer or auditor — may hold a lease claiming
    // any path under it. This gap is invisible to every existing falsifier:
    // the pairwise scan only compares lanes against each other, and the
    // existing-path/phase-shape gates do not care WHERE a claimed path
    // points. A roster edit leasing src/generated/receipt.ts would pass all
    // of them while normalizing the canonical projection violation into a
    // lawful Chimney claim.
    const GENERATED_PREFIX = "src/generated";
    const generatedClaims = (roster: readonly CyberneticAgentSpec[]) =>
      roster.flatMap((a) =>
        a.writeScope.filter((p) => p === GENERATED_PREFIX || p.startsWith(`${GENERATED_PREFIX}/`))
      );
    expect(generatedClaims(AGENT_ROSTER)).toEqual([]);

    // (2) The criterion module is un-leaseable: scripts/run-operation-0xdec25.ts
    // defines AGENT_ROSTER, parseAgentTomlReceipt, evaluateSilentNightClean,
    // and verifyRosterInvariants — the admission surface every lane
    // (including this one) is falsified against. A lane leasing it could
    // rewrite its own judges mid-wave (Judge≠Candidate), so the roster data
    // must keep it outside every Chimney. Same pairwise-invisibility as (1).
    const CRITERION_MODULE = "scripts/run-operation-0xdec25.ts";
    const criterionClaimants = AGENT_ROSTER.filter((a) => a.writeScope.includes(CRITERION_MODULE));
    expect(criterionClaimants.map((a) => a.id)).toEqual([]);

    // Anti-vacuity: both bans discriminate. The mirrored checkers fire on
    // synthetic rosters carrying each violation class...
    const withGeneratedClaim = AGENT_ROSTER.map((a) =>
      a.id === "A09" ? { ...a, writeScope: [...a.writeScope, "src/generated/receipt.ts"] } : a
    );
    expect(generatedClaims(withGeneratedClaim)).toEqual(["src/generated/receipt.ts"]);
    const withCriterionClaim = AGENT_ROSTER.map((a) =>
      a.id === "A05" ? { ...a, writeScope: [...a.writeScope, CRITERION_MODULE] } : a
    );
    expect(withCriterionClaim.some((a) => a.writeScope.includes(CRITERION_MODULE))).toBe(true);
    // ...while staying silent on the shipped roster (already asserted above).
    // And the violations must be invisible to the shipped invariant itself —
    // that is exactly why these two data pins exist: neither synthetic
    // roster overlaps an existing lane, so verifyRosterInvariants admits
    // both today. (Gap as it stands 2026-12-07; the refusal-side invariant
    // lives in scripts/run-operation-0xdec25.ts, outside this lane's
    // lease — an upstream fix must consciously update this witness.)
    expect(() => verifyRosterInvariants(withGeneratedClaim)).not.toThrow();
    expect(() => verifyRosterInvariants(withCriterionClaim)).not.toThrow();

    // (3) Internal duplicate freedom: the pairwise disjointness law compares
    // lane x against lane y — it structurally cannot see lane x claiming the
    // same path twice, and the enforcement layer dedupes
    // (normalizeWriteScope), so a duplicate raw claim would silently shrink
    // the enforced lease below the claimed census — a fabricated lease
    // claim by omission. Every shipped lease must be duplicate-free raw.
    for (const a of AGENT_ROSTER) {
      expect(new Set(a.writeScope).size).toBe(a.writeScope.length);
    }
    // Mutation witness: the duplicate checker fires on a duplicate-claiming
    // synthetic roster (A10 claims its own first path twice), and the
    // shipped invariant admits it today — the pairwise loop is x-vs-y only,
    // so the gap is real and now covered by the per-lane pin above.
    const duplicateClaim = AGENT_ROSTER.map((a) =>
      a.id === "A10" ? { ...a, writeScope: [...a.writeScope, a.writeScope[0]!] } : a
    );
    const a10Dup = duplicateClaim.find((a) => a.id === "A10")!;
    expect(new Set(a10Dup.writeScope).size).toBeLessThan(a10Dup.writeScope.length);
    expect(() => verifyRosterInvariants(duplicateClaim)).not.toThrow();
    // Time budget: the battery is pure in-memory (17ms isolated) but the
    // chicago-gate-suite's 13-file storm descheduled it past bun's 5000ms
    // default (witnessed 5978ms, 2026-12-15 receipt). 30000ms keeps the gate
    // fail-closed — a genuinely hung run still refuses — while riding out
    // full-suite CPU contention.
  }, 30000);

  test("Two-Pass cap boundary battery: first-clean on the final wave exits ALGEDONIC without a confirmation pass; the latest lawful halt lands exactly at MAX_WAVES", () => {
    // The 5064 battery falsifies trajectories that halt or reset strictly
    // INSIDE the cap; the cap boundary itself stayed unwitnessed: (g) a first
    // clean wave ON the final permitted wave leaves streak=1 — one short of
    // the halt law — and the loop must exit 1 (CONVERGED_TWICE is
    // unreachable: a wave MAX_WAVES+1 confirmation is forbidden by the cap).
    // A mutant treating streak>=1 at the cap as converged, or scheduling a
    // confirmation beyond the cap, breaks (g). (h) is the mirror boundary:
    // the LATEST lawful halt lands exactly on wave MAX_WAVES — a mutant
    // capping one wave early, or halting on a single clean wave, breaks it.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");
    expect(scriptSource).toMatch(/for \(let wave = 1; wave <= MAX_WAVES; wave \+= 1\)/);
    expect(scriptSource).toMatch(/return convergedTwice \? 0 : 1;/);

    const krampusReceipt = (id: string, nice: boolean) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          `lane_id = "${id}"\n` +
          "leased_paths = []\n" +
          'homomorphic_invariant = "projection hash1 == hash2"\n' +
          'blind_spot_checked = "digest compared byte-for-byte"\n' +
          "verification_cmd_rc = 0\n" +
          `gift_status = "${nice ? "NICE_SEAL" : "COAL_REFUSAL"}"\n` +
          "```"
      );
    const bReceipt = (id: string, nice: boolean) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          `lane_id = "${id}"\n` +
          'leased_paths = ["src/lane-probe.ts"]\n' +
          'homomorphic_invariant = "cap boundary wave verdict"\n' +
          'blind_spot_checked = "receipt stock parsed, not constructed"\n' +
          "verification_cmd_rc = 0\n" +
          `gift_status = "${nice ? "NICE_SEAL" : "COAL_REFUSAL"}"\n` +
          "```"
      );
    const krampusNice = ["A18", "A19", "A20"].map((id) => krampusReceipt(id, true));
    const krampusDirty = ["A18", "A19", "A20"].map((id) => krampusReceipt(id, id !== "A20"));
    expect(krampusNice.every((r) => r.ok)).toBe(true);
    expect(krampusDirty.some((r) => !r.ok)).toBe(true);
    const cleanC = { ok: true, projectionZeroByteDiff: true };
    const dirtyC = { ok: false, projectionZeroByteDiff: false };
    const bNice = ["A05", "A06"].map((id) => bReceipt(id, true));
    const bDirty = ["A05", "A06"].map((id) => bReceipt(id, id === "A05"));
    const phaseBAllNice = (rs: readonly AgentTomlReceipt[]) =>
      Object.values(rs).every((r) => r.ok && r.gift_status === "NICE_SEAL");

    interface WaveVector {
      cOk: boolean;
      krampusNice: boolean;
      bOk: boolean;
    }
    const runTrajectory = (waves: readonly WaveVector[]) => {
      let streak = 0;
      const trace: Array<{ wave: number; confirmation: boolean; clean: boolean; streakAfter: number }> = [];
      let exit = 1;
      for (let wave = 1; wave <= MAX_WAVES; wave += 1) {
        const confirmation = streak === 1;
        const v = waves[wave - 1]!;
        const clean = confirmation
          ? evaluateSilentNightClean(
              v.cOk ? cleanC : dirtyC,
              v.krampusNice ? krampusNice : krampusDirty,
              []
            ) && phaseBAllNice([])
          : evaluateSilentNightClean(
              v.cOk ? cleanC : dirtyC,
              v.krampusNice ? krampusNice : krampusDirty,
              []
            ) && phaseBAllNice(v.bOk ? bNice : bDirty);
        streak = clean ? streak + 1 : 0;
        trace.push({ wave, confirmation, clean, streakAfter: streak });
        if (streak >= 2) {
          exit = 0;
          break;
        }
      }
      return { trace, exit, streak, wavesExecuted: trace.length };
    };
    const vec = (cOk: boolean, krampusNiceV: boolean, bOk: boolean): WaveVector => ({
      cOk,
      krampusNice: krampusNiceV,
      bOk
    });

    // (g) First-clean on the final wave: five dirty dispatches, then a clean
    // FULL dispatch on wave 6 (streak was 0 entering it, so it is NOT a
    // confirmation pass). streak reaches 1 at the cap and the loop must end
    // with the fail-closed exit 1 — never a wave 7 confirmation.
    const g = runTrajectory([
      vec(false, false, false),
      vec(false, false, false),
      vec(false, false, false),
      vec(false, false, false),
      vec(false, false, false),
      vec(true, true, true)
    ]);
    expect(g.wavesExecuted).toBe(MAX_WAVES);
    expect(g.exit).toBe(1);
    expect(g.streak).toBe(1);
    expect(g.trace.map((t) => t.confirmation)).toEqual([false, false, false, false, false, false]);
    expect(g.trace.map((t) => t.clean)).toEqual([false, false, false, false, false, true]);
    expect(g.trace.map((t) => t.streakAfter)).toEqual([0, 0, 0, 0, 0, 1]);

    // (h) The latest lawful halt: dirty 1-4, clean full dispatch at 5
    // (streak 1), clean CONFIRMATION at 6 (streak 2) — converged exactly ON
    // the cap with exit 0. The confirmation pass at the cap still skips
    // Phase B and consumes only Phase C + Krampus evidence (premise from
    // 5064, mirrored here at the boundary).
    const h = runTrajectory([
      vec(false, false, false),
      vec(false, false, false),
      vec(false, false, false),
      vec(false, false, false),
      vec(true, true, true),
      vec(true, true, true)
    ]);
    expect(h.wavesExecuted).toBe(MAX_WAVES);
    expect(h.exit).toBe(0);
    expect(h.trace[4]!.confirmation).toBe(false);
    expect(h.trace[5]!.confirmation).toBe(true);
    expect(h.trace[5]!.clean).toBe(true);
    expect(h.trace.map((t) => t.streakAfter)).toEqual([0, 0, 0, 0, 1, 2]);
  });

  test("A18 wave-5 coal repair battery: the projection flag producer law is three-conjunct (a failed pass is never launderable as drift or as conservation), the wave-5 phase-c artifact stays self-auditable, and the tripwire standing is declared where it stands", () => {
    // A18 wave-5 skeptic coal (sovereign-ledger.md line 30, with the A20
    // twin on the same line): projectionZeroByteDiff false was almost read
    // as hash drift, and equal hashes over failed passes were almost read
    // as idempotence. Ground truth at the producer
    // (scripts/run-operation-0xdec25.ts, Phase C): the flag is the
    // conjunction of BOTH gen-ocel pass verdicts AND hash equality — false
    // with equal hashes means a failed pass (honest refusal to claim
    // conservation), and only all three conjuncts together may claim one.
    // The consumer-side pins (the phaseC ok conjunction and the Krampus
    // batteries) never covered the producer; this battery closes that gap.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // Producer law, positive pin: all three conjuncts, exactly as shipped.
    expect(scriptSource).toMatch(
      /const projectionZeroByteDiff = genCheck1\.ok && genCheck2\.ok && hash1 === hash2;/
    );

    // Laundering shapes refused by absence — each is a weakening a
    // dishonest edit could land while the consumer-side conjunction pin
    // still matches: (a) drift-equality alone — equality over rc=1 passes
    // fabricates a conservation claim (admission-vacuous idempotence, the
    // A20 coal verbatim); (b)/(c) one pass dropped — a single pass verdict
    // proves nothing about the pass it lost.
    expect(scriptSource).not.toMatch(/const projectionZeroByteDiff = hash1 === hash2;/);
    expect(scriptSource).not.toMatch(/const projectionZeroByteDiff = genCheck1\.ok && hash1 === hash2;/);
    expect(scriptSource).not.toMatch(/const projectionZeroByteDiff = genCheck2\.ok && hash1 === hash2;/);

    // The audited subject must stay self-auditable: the phase-c artifact
    // carries both tree hashes and the full check stock, so any consumer —
    // human skeptic or court — can RECOMPUTE the flag instead of trusting
    // it. That recomputability is exactly what makes false-with-equal-
    // hashes decidable as failed-pass rather than drift (the A18 reading
    // aid). Invariant over the artifact as it stands and as any honest
    // rewrite leaves it; literal snapshot digests are deliberately not
    // pinned (the coordinator rewrites the ledger each run).
    const phaseCPath = join(REPO_ROOT, "out", "operation-0xdec25", "wave-5", "phase-c.json");
    expect(existsSync(phaseCPath)).toBe(true);
    const phaseC = JSON.parse(readFileSync(phaseCPath, "utf8")) as {
      ok: boolean;
      projectionZeroByteDiff: boolean;
      genOcelPass1Sha256: string;
      genOcelPass2Sha256: string;
      checks: Array<{ name: string; ok: boolean; exitCode: number }>;
      newJunkFiles: string[];
    };
    const hex64 = /^[0-9a-f]{64}$/;
    expect(hex64.test(phaseC.genOcelPass1Sha256)).toBe(true);
    expect(hex64.test(phaseC.genOcelPass2Sha256)).toBe(true);
    const pass1 = phaseC.checks.find((c) => c.name === "gen-ocel-pass-1");
    const pass2 = phaseC.checks.find((c) => c.name === "gen-ocel-pass-2");
    expect(pass1).toBeTruthy();
    expect(pass2).toBeTruthy();
    const flagRecomputed =
      pass1!.ok && pass2!.ok && phaseC.genOcelPass1Sha256 === phaseC.genOcelPass2Sha256;
    expect(flagRecomputed).toBe(phaseC.projectionZeroByteDiff);
    expect(phaseC.ok).toBe(
      phaseC.checks.every((c) => c.ok) &&
        phaseC.projectionZeroByteDiff &&
        phaseC.newJunkFiles.length === 0
    );

    // The A18 channel, witnessed live as it stands: hashes EQUAL while the
    // flag reads false — and the embedded stock must then name a failed
    // gen pass, proving the false is attributable to the pass verdicts and
    // never to drift. The branch fires only on the failure shape; a clean
    // honest rewrite leaves it lawful by never entering it.
    if (!phaseC.projectionZeroByteDiff && phaseC.genOcelPass1Sha256 === phaseC.genOcelPass2Sha256) {
      expect(pass1!.ok && pass2!.ok).toBe(false);
    }

    // Second A18 coal arm — standing honesty: a nested standing value that
    // reports ALIVE over nonzero replay exits is lawful only because the
    // receipt itself declares the tripwire intentional, in writing, at the
    // locus the standing cites (v26.9.23 receipt, r2 identity note). The
    // declaration is evidence; pin its presence and refuse its fabricable
    // shells in memory — token without intent, intent without the token,
    // and an empty note.
    const receiptPath = join(REPO_ROOT, "receipts", "v26.9.23", "ZCODE-26923-01.json");
    expect(existsSync(receiptPath)).toBe(true);
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as {
      r2?: { identity?: { base_note?: string } };
    };
    const note = receipt.r2?.identity?.base_note ?? "";
    const declaresIntentionalTripwire = (s: string): boolean =>
      s.includes("ALIVE_WITH_NONZERO_EXIT") &&
      s.includes("intentional integrity-floor tripwire") &&
      s.includes("fail-closed");
    expect(declaresIntentionalTripwire(note)).toBe(true);
    expect(
      declaresIntentionalTripwire("Nested standing reports ALIVE over nonzero replay exits for fail-closed tests.")
    ).toBe(false);
    expect(
      declaresIntentionalTripwire("remains an intentional integrity-floor tripwire for fail-closed tests.")
    ).toBe(false);
    expect(declaresIntentionalTripwire("")).toBe(false);
  });

  test("A18 wave-5 junk-conservation weld: the witnessed porcelain junk fleet vetoes Silent Night entry-by-entry (including the tracked-MODIFIED form no prior battery carried) and the skeptic's real receipt block round-trips to the exact repair-ticket channel with rc=0 preserved through refusal", () => {
    // A18's wave-5 coal (newest phase-d log) named the live junk fleet in
    // git-porcelain shapes: one MODIFIED tracked file and two untracked
    // error-capture strays at the repo root. The consumer-side batteries
    // until now carried only the untracked form and synthetic strings; the
    // MODIFIED form — a dirty tracked file, the most common real drift —
    // was never welded. Length law: each entry vetoes alone, the fleet
    // vetoes together, and the honest shape stays admitted.
    const witnessedJunkFleet = [
      "M test/sjira-adapter.test.ts",
      "?? err1.txt",
      "?? err2.txt"
    ];
    const niceKrampus = ["A18", "A19", "A20"].map((id) => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "witnessed fleet vetoes via the length law",
      blind_spot_checked: "each entry fired solo before the fleet pin",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL" as const
    }));
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    expect(evaluateSilentNightClean(cleanPhaseC, niceKrampus, witnessedJunkFleet)).toBe(false);
    for (const entry of witnessedJunkFleet) {
      expect(evaluateSilentNightClean(cleanPhaseC, niceKrampus, [entry])).toBe(false);
    }
    expect(evaluateSilentNightClean(cleanPhaseC, niceKrampus, [])).toBe(true);

    // A18's verbatim receipt block, byte-exact from the newest wave-5
    // phase-d log: decorated values carry trailing comments, the blind-spot
    // prose nests single quotes inside a double-quoted scalar (the comment
    // scanner must not desync on them), and the lease claim is the
    // READ-ONLY pseudo-path a Phase D skeptic lawfully claims. The parse
    // must keep every claimed field verbatim, preserve rc=0 through the
    // refusal (reporting honesty: a refusing lane's green verify is never
    // masked to a failure), and yield the reason line that is injected
    // verbatim into the next wave's repair ticket — the exact channel that
    // produced this lane's own dispatch prompt.
    const a18Verbatim = [
      "```toml",
      'lane_id = "A18"',
      'agent_type = "skeptic"',
      'leased_paths = ["READ-ONLY"]            # zero repository file edits; audit only',
      'homomorphic_invariant = "Rozinat token conservation (produced+missing == consumed+remaining) AND projection fixed-point (pass1_sha==pass2_sha) AND artifact-size constancy across waves; gate law ok = all_checks_ok && zero_byte_diff && newJunkFiles==0 (scripts/run-operation-0xdec25.ts:823)"',
      'blind_spot_checked = "Tripped own bias twice: (1) assumed \'all checks 0\' == gate pass — falsified, gate adds junk-conservation conjunct; (2) assumed receipts:validate exit 1 = broken receipt — falsified, it is the designed ALIVE_WITH_NONZERO_EXIT tripwire, test-pinned at test/validate-receipts-integrity.test.ts:115-121 and declared at ZCODE-26923-01.json:219; misreporting it would have been a false COAL on a correct refusal. Live-state re-check (ls + git status --porcelain this session) proves the junk is not stale, so the verdict holds against a fresh gate run."',
      "verification_cmd_rc = 0",
      'gift_status = "COAL_REFUSAL"            # wave-5 phase-c.json:2 ok:false; newJunkFiles non-empty (:82-86), still live',
      "```"
    ].join("\n");
    const p = parseAgentTomlReceipt(a18Verbatim);
    expect(p.ok).toBe(false);
    expect(p.lane_id).toBe("A18");
    expect(p.agent_type).toBe("skeptic");
    expect(p.leased_paths).toEqual(["READ-ONLY"]);
    expect(p.verification_cmd_rc).toBe(0);
    expect(p.gift_status).toBe("COAL_REFUSAL");
    expect(p.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");
    expect(p.homomorphic_invariant.length).toBe(263);
    expect(p.blind_spot_checked).toContain("'all checks 0'");
    expect(p.blind_spot_checked).toContain("ZCODE-26923-01.json:219");

    // Minimal pair: the identical transport shape with the verdict flipped
    // (and its inline comment dropped) admits with rc=0 — proving the
    // refusal above is attributable to the verdict field alone, never to
    // the comment decorations or the pseudo-path lease claim.
    const flipped = parseAgentTomlReceipt(
      a18Verbatim
        .replace(
          'gift_status = "COAL_REFUSAL"            # wave-5 phase-c.json:2 ok:false; newJunkFiles non-empty (:82-86), still live',
          'gift_status = "NICE_SEAL"'
        )
    );
    expect(flipped.ok).toBe(true);
    expect(flipped.gift_status).toBe("NICE_SEAL");
    expect(flipped.verification_cmd_rc).toBe(0);
    expect(flipped.reason).toBeUndefined();
  });

  test("A18 key-identity tripwire (the serialized OCEL audit surface): every emitted wave artifact speaks exactly the ocel:* vocabulary with the bare-'events' read undefined — the false 0-event conservation trap witnessed live — the raw projected form is refused by the real validator naming all four canonical arrays, and the event census survives the projection boundary 1:1 on a live run", async () => {
    // A18's wave-D skeptic coal (sovereign-ledger.md line 30): a hand-rolled
    // parser read serialized `events` instead of `ocel:events`, got
    // `undefined`, and folded it into a false 0-event conservation PASS —
    // the wrong key turned a non-empty audit trail into vacuous compliance.
    // The producer-side vocabulary is pinned test-side (autonomic-swarm's
    // projectToXaasOcel2 key battery), but the CONSUMER side — the emitted
    // artifacts skeptics actually parse, and the named refusal a lawful
    // court hits when the ocel:*->canonical strip is forgotten — carried
    // zero falsifiers before this battery.
    const ocelRoot = join(REPO_ROOT, "out", "operation-0xdec25");
    expect(existsSync(ocelRoot)).toBe(true);

    // (1) Fleet census: every phase-level artifact under every wave dir is
    // in scope. A vocabulary regression on ONE wave (bare keys, renamed
    // key, added junk key) breaks its own pin — the coordinator cannot
    // quietly change what its skeptics parse.
    const artifacts: string[] = [];
    for (const wave of readdirSync(ocelRoot, { withFileTypes: true })) {
      if (!wave.isDirectory() || !wave.name.startsWith("wave-")) continue;
      for (const phase of readdirSync(join(ocelRoot, wave.name), { withFileTypes: true })) {
        if (!phase.isDirectory() || !phase.name.startsWith("phase-")) continue;
        const candidate = join(ocelRoot, wave.name, phase.name, "ocel", "workflow.xaas-ocel2.json");
        if (existsSync(candidate)) artifacts.push(candidate);
      }
    }
    expect(artifacts.length).toBeGreaterThan(0);

    // (2) Key-identity law per artifact: exactly the four ocel:* keys; the
    // bare-'events' read is undefined on EVERY artifact (the trap is live,
    // not historical); the ocel:events census is a non-empty array of
    // uniquely-identified events — so a wrong-key conservation count folds
    // to 0 against real, non-zero evidence, the exact A18 false pass.
    for (const path of artifacts) {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual([
        "ocel:eventTypes",
        "ocel:events",
        "ocel:objectTypes",
        "ocel:objects"
      ]);
      expect(parsed["events"]).toBeUndefined();
      const events = parsed["ocel:events"] as Array<{ id: string }>;
      expect(events.length).toBeGreaterThan(0);
      expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
    }

    // (3) The consumer law is fail-closed at the validator: feeding the raw
    // projected form to the real validateOcel2 refuses with ALL FOUR
    // canonical arrays named missing — a conservation court that forgets
    // the projection-strip step cannot silently read 0 events and pass;
    // it hits a named refusal.
    const rawProjected = JSON.parse(readFileSync(artifacts[0]!, "utf8"));
    const verdict = validateOcel2(rawProjected as Parameters<typeof validateOcel2>[0]);
    expect(verdict.ok).toBe(false);
    for (const key of ["objectTypes", "eventTypes", "objects", "events"] as const) {
      expect(verdict.errors.some((e) => e.includes(`Missing required array '${key}'.`))).toBe(true);
    }

    // (4) Count conservation across the projection boundary on a LIVE
    // orchestrator run: the ocel:events census equals the in-memory log's
    // census and every id/type/time survives 1:1 — the projection can
    // neither drop nor duplicate an event, so N can never launder to 0.
    const run = await executePowlWithTokenReplay(
      {
        kind: "partial_order",
        id: "a18-census",
        children: [
          { kind: "activity", id: "e1", label: "E1", objectType: "Artifact" },
          { kind: "activity", id: "e2", label: "E2", objectType: "Artifact" }
        ],
        order: [["e1", "e2"]]
      },
      async () => ({ ok: true, exitCode: 0 })
    );
    expect(run.ocel.events.length).toBeGreaterThan(0);
    const projected = projectToXaasOcel2(run.ocel);
    const projectedEvents = projected["ocel:events"];
    expect(projectedEvents.length).toBe(run.ocel.events.length);
    const byId = new Map(run.ocel.events.map((e) => [e.id, e]));
    for (const pe of projectedEvents) {
      const original = byId.get(pe.id);
      expect(original).toBeTruthy();
      expect(pe.type).toBe(original!.type);
      expect(pe.time).toBe(original!.time);
    }
    expect(byId.size).toBe(projectedEvents.length);
  });

  test("repair-loop receipt-seeding arm is load-bearing: a COAL receipt re-dispatches its own lane even when the Phase C tail names nothing it holds, seeding precedes and merges additively with mention routing, and a fully-attributed failure never drains to the fallback quadruple", () => {
    // mapFailuresToPhaseBLanes has TWO diagnostic sources: (a) the seeding
    // arm (every Phase B lane whose own receipt is COAL gets a diagnostic
    // before any routing happens) and (b) the mention-routing arm pinned at
    // 6315. The routing arm's witness runs the predicate over real roster
    // data, but the SEEDING arm carried zero falsifiers — only a comment
    // mention. A regression that drops the seeding loop (or seeds only when
    // the Phase C tail also mentions the lane) would strand a self-reported
    // coal lane off the next wave's dispatch set: the lane said "I failed"
    // and the repair loop stopped listening. Witness technique = the same
    // lawful instrument class as 6108/6315: premise pins + a homomorphic
    // mirror driven over REAL parsed receipts (zero constructed-receipt
    // shortcuts). Probed live 2026-12-08 before pinning.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // --- Premise: the seeding arm still exists, still precedes routing ---
    // Seeding iterates the WHOLE dispatched receipt stock and keys diagnostics
    // by receipt id (not by roster scan): a filter here would drop lanes.
    const seedLoopPin = /for \(const \[id, r\] of Object\.entries\(phaseBReceipts\)\) \{\s*\n\s*if \(!r\.ok \|\| r\.gift_status !== "NICE_SEAL"\) \{\s*\n\s*diagnostics\[id\] = `Prior receipt failed \(\$\{r\.reason \?\? r\.gift_status\}\)\.`;/;
    expect(scriptSource).toMatch(seedLoopPin);
    // Mutation-checked: deleting the COAL conjunction (seeding every receipt
    // including NICE ones) or inverting it must break the pin, or the pin is
    // decorative.
    expect(seedLoopPin.test(scriptSource.replace('if (!r.ok || r.gift_status !== "NICE_SEAL") {', "if (r.ok) {"))).toBe(false);
    expect(seedLoopPin.test(scriptSource.replace("for (const [id, r] of Object.entries(phaseBReceipts)) {", "for (const [id, r] of []) {"))).toBe(false);
    // Seeding must appear BEFORE the routing loop in source order — a reorder
    // would let mention-routing's composite overwrite (line 6360 pin) clobber
    // the seed-only diagnostic for lanes whose lease the tail names.
    expect(scriptSource.indexOf("Prior receipt failed (")).toBeLessThan(
      scriptSource.indexOf('const mentions = a.writeScope.some((p) => combined.includes(p))')
    );

    // --- Real parsed receipt stock (zero mocks) ---
    const bReceipt = (id: string, nice: boolean) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          `lane_id = "${id}"\n` +
          'agent_type = "test-author"\n' +
          `leased_paths = ["src/lane-${id.toLowerCase()}.ts"]\n` +
          'homomorphic_invariant = "seeding arm witness"\n' +
          'blind_spot_checked = "self-reported coal stays audible"\n' +
          "verification_cmd_rc = 0\n" +
          `gift_status = "${nice ? "NICE_SEAL" : "COAL_REFUSAL"}"\n` +
          "```"
      );
    // The A16 coal receipt reproduces the A18 repair-ticket reason shape
    // exactly (gift_status=COAL_REFUSAL verification_cmd_rc=0) — the same
    // self-reported coal class the wave-5 ledger witnessed.
    const a16Coal = bReceipt("A16", false);
    expect(a16Coal.ok).toBe(false);
    expect(a16Coal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");
    const niceStock = ["A05", "A06", "A16"].map((id) => bReceipt(id, true));
    expect(niceStock.every((r) => r.ok)).toBe(true);

    // --- Homomorphic mirror of mapFailuresToPhaseBLanes (premise-pinned) ---
    const routeAndSeed = (
      phaseBReceipts: Record<string, AgentTomlReceipt>,
      phaseCTail: string,
      krampusCoals = ""
    ): Record<string, string> => {
      const diagnostics: Record<string, string> = {};
      const failedPhaseCText = phaseCTail;
      const krampusCoalsText = krampusCoals;
      // Seeding arm (mirror of source order — BEFORE routing):
      for (const [id, r] of Object.entries(phaseBReceipts)) {
        if (!r.ok || r.gift_status !== "NICE_SEAL") {
          diagnostics[id] = `Prior receipt failed (${r.reason ?? r.gift_status}).`;
        }
      }
      if (failedPhaseCText || krampusCoalsText) {
        const combined = [failedPhaseCText, krampusCoalsText].filter(Boolean).join("\n");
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
    };

    // (1) CORE SEEDING LAW: A16's receipt is COAL; the Phase C tail names a
    // file owned by NO Phase B lane (and no lane id). A16 must STILL be
    // re-dispatched, carrying exactly its seed diagnostic — dropping the
    // seeding arm (or gating it on a mention) leaves diagnostics empty and
    // drains to the fallback quadruple, silencing the one lane that reported
    // its own failure.
    const orphanTail = "error: ENOENT: no such file or directory, open 'vendor/extraction.json'";
    const seeded = routeAndSeed({ A16: a16Coal }, orphanTail);
    expect(Object.keys(seeded)).toEqual(["A16"]);
    expect(seeded["A16"]).toBe("Prior receipt failed (gift_status=COAL_REFUSAL verification_cmd_rc=0).");

    // (2) ADDITIVE MERGE, witnessed as a value: A16 self-reported coal AND the
    // Phase C tail names a REAL A16 lease path (the routing predicate runs
    // against the shipped roster, so fixtures must name real leases to route)
    // — the diagnostic must carry BOTH the seed and the routed tail (seed
    // first). A clobbering assignment would erase the self-report.
    const a16LeaseNamedTail = `[chicago-gate-suite rc=1]\nerror: test/powl-ocel-orchestrator.test.ts: 2 tests failed`;
    const merged = routeAndSeed({ A16: a16Coal }, a16LeaseNamedTail);
    expect(Object.keys(merged)).toEqual(["A16"]);
    expect(merged["A16"]).toBe(
      `Prior receipt failed (gift_status=COAL_REFUSAL verification_cmd_rc=0).\n${a16LeaseNamedTail}`
    );

    // (3) ROUTING × SEEDING union: A05's REAL lease (src/adapters/executors/
    // types.ts) is named by the tail (routes A05) while A16 self-reported coal
    // (seeds A16) — the dispatch set is the UNION of both arms and NOTHING
    // else (the other 11 lanes stay dark).
    const a05LeaseNamedTail = `[gen-check rc=1]\nerror: src/adapters/executors/types.ts drifted from ontology`;
    const bothArms = routeAndSeed(
      Object.fromEntries([["A05", bReceipt("A05", true)], ["A16", a16Coal]]),
      a05LeaseNamedTail
    );
    expect(Object.keys(bothArms).sort()).toEqual(["A05", "A16"]);
    expect(bothArms["A05"]).toBe(a05LeaseNamedTail);
    expect(bothArms["A16"]).toBe("Prior receipt failed (gift_status=COAL_REFUSAL verification_cmd_rc=0).");

    // (4) NO DOUBLE-SEED FALSE POSITIVE: an all-NICE receipt stock with a
    // fully-unattributable failure must NOT seed anyone (seeding keys off
    // receipt failure, not dispatch membership) — it drains to the pinned
    // fallback quadruple, proving the empty-guard path is still reachable
    // THROUGH the seeding arm's eyes (a seeding arm that seed-happily every
    // dispatched lane would strand this witness nonempty and kill the guard).
    const allNice = Object.fromEntries([["A05", bReceipt("A05", true)], ["A06", bReceipt("A06", true)], ["A16", bReceipt("A16", true)]]);
    const fallbackDrain = routeAndSeed(allNice, orphanTail);
    expect(Object.keys(fallbackDrain).sort()).toEqual(["A07", "A15", "A16", "A17"]);
    for (const id of ["A07", "A15", "A16", "A17"]) {
      expect(fallbackDrain[id]).toBe(orphanTail);
    }

    // (5) FULL-ATTRIBUTION SUPPRESSION: when routing already attributes every
    // failure, the fallback quadruple must stay dark — a fallback that fires
    // on top of targeted routing would re-dispatch uninvolved lanes (A07/A15/
    // A17 here) and the repair loop stops following the evidence.
    const targeted = routeAndSeed(allNice, a16LeaseNamedTail);
    expect(Object.keys(targeted)).toEqual(["A16"]);
  });

  test("admission surface blank-identity seam battery, cohort 24 (A16 crash-sled, probed live 2026-12-08): a whitespace-only lane_id admits as NICE_SEAL at the parse surface and its receipt counts as a clean arm of the Two-Pass stopping criterion — the four named laws are crossed by one hole, refusal side lives outside this lane's lease", () => {
    // HOLE 30 (found by live probe against the real module, not by reading):
    // parseAgentTomlReceipt (scripts/run-operation-0xdec25.ts:540) guards the
    // lane identity with a truthiness check (`!laneId`). A value that is
    // blank-but-truthy — e.g. `lane_id = "   "` — passes the gate with ok=true
    // and the whitespace identity is carried through VERBATIM (no trim, no
    // normalization at the parse surface). Cohort 15 already pins the bare
    // empty case (`lane_id = ""` refuses) and cohort 9 pins the
    // padding-tolerance case (`" A16 "` admits WITH its prefix), so this
    // battery pins the exact residual band between them: an identity that
    // carries zero routing information yet passes every required-key and
    // value gate as a fully lawful NICE_SEAL receipt.
    //
    // Consequence arm, witnessed live through the real criterion: the Krampus
    // triple consumed by evaluateSilentNightClean
    // (scripts/run-operation-0xdec25.ts:713) checks `r.ok &&
    // r.gift_status === "NICE_SEAL"` per member and NEVER the identity — a
    // receipt stock containing the blank-identity member seals the night
    // (verdict true). The Two-Pass stopping criterion therefore consumes
    // blind evidence: the loop can halt on a Krampus fleet whose one member
    // never said WHO it was. This is the crossing point of two of the four
    // named laws (TOML fail-closed parsing × Two-Pass stopping criterion)
    // and is pinned here as one seam.
    //
    // Blast radius, honestly bounded:
    // - The honest-author path is unaffected: a real agent emits a real id;
    //   the seam is reachable only through a receipt that was already
    //   self-authored garbage in its identity field.
    // - The refusal side (trim-then-guard, or a REFUSED[BLANK_LANE_ID] arm
    //   in parseAgentTomlReceipt / an identity law in
    //   evaluateSilentNightClean) lives in scripts/run-operation-0xdec25.ts,
    //   OUTSIDE this lane's lease — same convention as cohorts 18/21 and the
    //   roster seam batteries. These pins are the tripwire: the moment the
    //   parser learns to refuse blank identities, the ok=true pins flip red
    //   and force a conscious re-pin, so the seam cannot silently widen or
    //   silently close.
    const receipt = (over: Record<string, string>): string =>
      Object.entries(over)
        .map(([k, v]) => `${k} = "${v}"`)
        .join("\n");
    // String keys go through the quoted builder; verification_cmd_rc and
    // leased_paths are appended raw because a QUOTED rc is itself refused by
    // the lawful-integer gate (cohort family) and the array is stringified
    // below by hand.
    const fullNiceRawRc = (laneId: string): string =>
      receipt({
        lane_id: laneId,
        agent_type: "test-author",
        homomorphic_invariant: "inv",
        blind_spot_checked: "bs",
        gift_status: "NICE_SEAL"
      }) + '\nleased_paths = ["test/x.test.ts"]\nverification_cmd_rc = 0\n';

    // SEAM PIN (parse surface): blank-but-truthy identity admits, verbatim.
    const blank = parseAgentTomlReceipt(fullNiceRawRc("   "));
    expect(blank.ok).toBe(true);
    expect(blank.gift_status).toBe("NICE_SEAL");
    expect(blank.lane_id).toBe("   ");
    const tabBlank = parseAgentTomlReceipt(fullNiceRawRc("\t\t"));
    expect(tabBlank.ok).toBe(true);
    expect(tabBlank.lane_id).toBe("\t\t");

    // DISCRIMINATOR 1 — the seam is the blank band, not quote handling: the
    // bare empty string still refuses at the SAME gate (cohort 15 pin
    // re-witnessed through this battery's own helper, so a helper regression
    // cannot hide behind the older pin).
    const bare = parseAgentTomlReceipt(fullNiceRawRc(""));
    expect(bare.ok).toBe(false);
    expect(bare.lane_id).toBe("UNKNOWN");

    // DISCRIMINATOR 2 — the seam is the blank band, not padding tolerance:
    // a padded-but-meaningful identity admits WITH its whitespace (cohort 9
    // family) — the parser never heals, so a fix that trims inside the
    // parser would change THIS pin too and must be re-pinned consciously.
    const padded = parseAgentTomlReceipt(fullNiceRawRc(" A16 "));
    expect(padded.ok).toBe(true);
    expect(padded.lane_id).toBe(" A16 ");

    // CONSEQUENCE PIN (criterion surface): the blank-identity member counts
    // as a clean arm — the Two-Pass night seals over blind evidence.
    const niceA17 = parseAgentTomlReceipt(fullNiceRawRc("A17"));
    const niceA18 = parseAgentTomlReceipt(fullNiceRawRc("A18"));
    expect(niceA17.ok).toBe(true);
    expect(niceA18.ok).toBe(true);
    const blindSeal = evaluateSilentNightClean(
      { ok: true, projectionZeroByteDiff: true },
      [blank, niceA17, niceA18],
      []
    );
    expect(blindSeal).toBe(true);

    // REFUSAL-SIDE DISCRIMINATOR: every other Silent Night refusal arm stays
    // independently falsifiable — flipping the blank member to coal (rc 1)
    // breaks the night, so the criterion is not globally blind; the blindness
    // is EXACTLY the ok+gift_status dimensions it reads, not the identity.
    const blankCoal = parseAgentTomlReceipt(
      fullNiceRawRc("   ").replace("verification_cmd_rc = 0", "verification_cmd_rc = 1")
    );
    expect(blankCoal.ok).toBe(false);
    expect(
      evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, [blankCoal, niceA17, niceA18], [])
    ).toBe(false);
  });

  test("roster invariant id-shape seam battery (A16 crash-sled, probed live 2026-12-08): caller-supplied rosters whose ids carry no A01..A20 shape verify clean — junk-prefix, unpadded, and lowercase-alias ids all pass the exported verifier, refusal side lives outside this lane's lease", () => {
    // HOLE 31 (found by live probe against the real module, not by reading):
    // verifyRosterInvariants (scripts/run-operation-0xdec25.ts:575) pins the
    // roster COUNT (=== 20), id UNIQUENESS (Set membership), agentType, phase
    // branches, and the Phase B pairwise lease scan — but never the SHAPE of
    // an id. A 20-count caller-supplied roster whose ids are Z01..Z20 (no
    // A01..A20 member at all) verifies without throwing; the same holds for
    // unpadded ("A1".."A20"-style junk is only unique-uniqueness-checked) and
    // lowercase-alias ("a16") spellings. Same seam family as HOLEs 22/27/28
    // (ghost-phase, zero-writer, lease-shape): the exported API door admits
    // caller rosters the shipped data law would never produce.
    //
    // Blast radius, honestly bounded (mirrors the ghost-phase battery):
    // - The SHIPPED roster cannot drift: the first battery in this file pins
    //   AGENT_ROSTER ids to exactly A01..A20 (data-side pin), and
    //   buildWavePowlDocument consumes the CONSTANT only, never a caller
    //   roster.
    // - The dispatch literals are roster-bound by a dedicated battery (the
    //   repair-loop fallback set and Krampus triple resolve to shipped Phase
    //   B/D ids), so a lowercase alias cannot route a real repair wave.
    // - The refusal side (REFUSED[MALFORMED_AGENT_ID] in
    //   verifyRosterInvariants) lives in scripts/run-operation-0xdec25.ts,
    //   OUTSIDE this lane's lease. These not.toThrow pins are the tripwire:
    //   when the id-shape law lands they flip red and force a conscious
    //   re-pin.
    const shapeCorrupted = (idOf: (i: number) => string): CyberneticAgentSpec[] =>
      AGENT_ROSTER.map((a, i) => ({ ...a, id: idOf(i) }));
    // Junk-prefix fleet: NO lawful id survives.
    expect(() =>
      verifyRosterInvariants(shapeCorrupted((i) => `Z${String(i + 1).padStart(2, "0")}`))
    ).not.toThrow();
    // Lowercase-alias fleet: the repair-loop's own id vocabulary (`a16`) is
    // invisible to the verifier as a corruption.
    expect(() => verifyRosterInvariants(shapeCorrupted((i) => `a${String(i + 1).padStart(2, "0")}`)))
      .not.toThrow();
    // Unpadded fleet: uniqueness holds, shape law does not exist to fire.
    expect(() => verifyRosterInvariants(shapeCorrupted((i) => `A${i + 1}`))).not.toThrow();

    // Gate discrimination: the seam is EXACTLY the id-shape dimension. The
    // earlier gates still fire on shape-corrupted entries (gate order: dup ->
    // type -> phase branches), so a future REFUSED[MALFORMED_AGENT_ID] gate
    // slots in AFTER duplicate-id detection without reordering any existing
    // refusal.
    const dupShapeCorrupted = AGENT_ROSTER.slice(0, 19).map((a) =>
      a.id === "A03" ? { ...a, id: "zz9" } : a
    ).concat({ ...AGENT_ROSTER[2]!, id: "zz9" });
    expect(() => verifyRosterInvariants(dupShapeCorrupted)).toThrow(/Duplicate agent id: zz9/);
    const generalistShapeCorrupted = AGENT_ROSTER.map((a) =>
      a.id === "A16"
        ? ({ ...a, id: "A16!", agentType: "no-such-generalist" } as unknown as CyberneticAgentSpec)
        : a
    );
    expect(() => verifyRosterInvariants(generalistShapeCorrupted)).toThrow(
      /REFUSED\[GENERALIST_AGENT\]: A16!/
    );
  });

  test("duplicate-lease-claim transport pin, cohort 25 (A16 crash-sled, probed live 2026-12-08): a receipt claiming one file twice passes through verbatim with NO dedup, and the cross-lane overlap scan is NOT weakened by the duplication — enforcement survives the transport seam", () => {
    // HOLE 32, classified BENIGN by live probe (pinned so it stays benign):
    // parseTomlStringArray dedups nothing — a receipt whose leased_paths
    // array repeats one file twice parses ok=true with BOTH entries verbatim
    // (len 2, byte-identical claim). The shipped-roster data-side pin
    // ("per-lane scopes are internally duplicate-free") does not extend to
    // the receipt parse surface, so the transport behavior was unpinned —
    // a future "healing" dedup at the parse surface would be a silent
    // admission-side transformation. This battery pins the verbatim
    // passthrough.
    //
    // The ENFORCEMENT half is the strengthening: duplicates within one lane
    // cannot weaken the cross-lane CHIMNEY_LEASE_OVERLAP scan, because
    // anyScopeOverlaps tests membership pairwise — a duplicated claim still
    // trips against another lane holding one copy (true) and stays clean
    // against an innocent lane (false). Pinned both sides so the benign
    // classification cannot rot: if the scan is ever "optimized" to compare
    // normalized sets per lane in a way that drops repeated claims, the
    // overlap pin flips red.
    const receiptBlock =
      'lane_id = "A16"\n' +
      'agent_type = "test-author"\n' +
      'leased_paths = ["test/autonomic-swarm-orchestrator.test.ts", "test/autonomic-swarm-orchestrator.test.ts"]\n' +
      'homomorphic_invariant = "dup claim transport witness"\n' +
      'blind_spot_checked = "dedup-healing would be a silent transformation"\n' +
      "verification_cmd_rc = 0\n" +
      'gift_status = "NICE_SEAL"\n';
    const dup = parseAgentTomlReceipt(receiptBlock);
    expect(dup.ok).toBe(true);
    expect(dup.gift_status).toBe("NICE_SEAL");
    expect(dup.leased_paths).toEqual([
      "test/autonomic-swarm-orchestrator.test.ts",
      "test/autonomic-swarm-orchestrator.test.ts"
    ]);

    // Enforcement survives duplication (the actual falsification target).
    expect(
      anyScopeOverlaps(dup.leased_paths, ["test/autonomic-swarm-orchestrator.test.ts"])
    ).toBe(true);
    expect(
      anyScopeOverlaps(dup.leased_paths, ["test/powl-ocel-orchestrator.test.ts"])
    ).toBe(false);
    // The unique-form claim enforces identically — duplication adds no
    // enforcement power and removes none.
    expect(
      anyScopeOverlaps(
        ["test/autonomic-swarm-orchestrator.test.ts"],
        ["test/autonomic-swarm-orchestrator.test.ts"]
      )
    ).toBe(true);
  });

  test("comment-channel and kv-split laws on the lease-claim array channel, cohort 26 (A16 crash-sled, probed live 2026-12-08): a bare-token hash amputates the claim itself while the receipt still admits, single-quoted hash elements stay verbatim, and a bare equals inside an element survives the first-equals key split — hole witness plus two truthfulness pins, refusal side lives outside this lane's lease", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) before pinning — same
    // discipline as cohorts 17-25. Cohort 23 pinned the quote-toggle laws on
    // the scalar identity channel and the DOUBLE-quoted array truthfulness
    // form; the lease-claim array channel itself had three unpinned seams:
    // the unquoted-element truncation polarity (HOLE 19's sibling one function
    // downstream, in the array splitter), the single-quote symmetry on that
    // channel, and the first-equals kv-split law surviving into a bare
    // element. Each pin below names its downstream function so a regression
    // localizes on first red.
    const lines = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "array-channel laws probed live"',
        'blind_spot_checked = "truncation, quote symmetry, first-equals split"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");
    const fenced = (body: string): string => "```toml\n" + body + "\n```";

    // Premise pin: the canonical shape admits, so every arm below is a real
    // delta against a live green baseline, not a vacuous pass on a dead parser.
    const base = parseAgentTomlReceipt(fenced(lines()));
    expect(base.ok).toBe(true);
    expect(base.gift_status).toBe("NICE_SEAL");

    // Arm 1 — hole witness (as it stands, refusal side outside this lease):
    // an UNQUOTED element has no quote toggle, so the per-line stripper cuts
    // the whole line at the hash and parseTomlStringArray receives a torn
    // value — the claim is amputated mid-path ("test/x" out of "test/x#b.ts")
    // while the receipt ADMITS as a full NICE_SEAL. Fabrication class: the
    // parsed lease names a path no roster lane holds, exactly like cohort
    // 23's identity-channel truncation but one function downstream (the
    // array splitter, not the scalar unquote). The refusal-side gate lives
    // in the criterion module outside this lane's lease, so the pin
    // witnesses the hole alive and flips red the moment the owning lane
    // closes or reshapes it. Identity stays intact — the amputation is
    // claim-channel-only, pinned explicitly so a future fix cannot blur
    // which channel carried the hole.
    const bareHashClaim = parseAgentTomlReceipt(
      fenced(lines((l) => (l.startsWith("leased_paths") ? "leased_paths = [test/x#b.ts]" : l)))
    );
    expect(bareHashClaim.ok).toBe(true);
    expect(bareHashClaim.gift_status).toBe("NICE_SEAL");
    expect(bareHashClaim.lane_id).toBe("A16");
    expect(bareHashClaim.leased_paths).toEqual(["test/x"]);

    // Arm 2 — single-quote symmetry on the array channel: the hash sits
    // inside the single-quote toggle, so the stripper keeps the line whole
    // and BOTH claims arrive byte-identical. A stripper that lost
    // single-quote awareness (handling only the double-quote toggle) would
    // truncate the first element at its hash and fabricate "test/x" — the
    // exact delta Arm 1 witnesses, reachable from the truthfulness side.
    const singleQuotedHashArray = parseAgentTomlReceipt(
      fenced(
        lines((l) =>
          l.startsWith("leased_paths") ? "leased_paths = ['test/x#y.ts', 'test/z.ts']" : l
        )
      )
    );
    expect(singleQuotedHashArray.ok).toBe(true);
    expect(singleQuotedHashArray.gift_status).toBe("NICE_SEAL");
    expect(singleQuotedHashArray.leased_paths).toEqual(["test/x#y.ts", "test/z.ts"]);

    // Arm 3 — first-equals kv-split law through a bare element: the kv layer
    // splits each line at the FIRST equals only, so the entire bracketed
    // token is the leased_paths value and the element keeps its internal
    // equals verbatim. A splitter that split on every equals would tear the
    // value into "a" and strand "b.ts]" as a phantom key — this pin holds
    // the law on the channel cohort 18's scalar form (a value containing an
    // equals) never covered: bare tokens INSIDE the array.
    const bareEqualsElement = parseAgentTomlReceipt(
      fenced(lines((l) => (l.startsWith("leased_paths") ? "leased_paths = [a=b.ts]" : l)))
    );
    expect(bareEqualsElement.ok).toBe(true);
    expect(bareEqualsElement.gift_status).toBe("NICE_SEAL");
    expect(bareEqualsElement.leased_paths).toEqual(["a=b.ts"]);
  });

  test("roster dispatch-shrink and phantom-lease seam battery, cohort 27, RE-PINNED 2026-12-15 (A16 crash-sled, probed live): a lawful wrong-phase id in phaseBIds still silently shrinks the dispatch while a pure wrong-phase set throws; the phantom lease seam is now FULLY closed at the raw-caller fold — foldRaw trims FIRST, so BOTH the empty-string and the whitespace-only phantom (spaces, tabs, newlines) fold to the wildcard sentinel and refuse via CHIMNEY_LEASE_OVERLAP with the raw claim reported verbatim (the 2026-12-09 pin's open whitespace half flipped red as the conscious tripwire edit); in-fence CRLF admits truthfully without loosening polarity — hole witnesses plus refusal pins, refusal sides live outside this lane's lease", () => {
    // Live-probed against the real modules (bun run over
    // scripts/run-operation-0xdec25.ts + src/adapters/executors/lease-lock.ts)
    // before pinning — no behavior below is asserted from reading alone.
    //
    // (1) THE WRONG-PHASE DISPATCH-SHRINK CHANNEL: the phaseBIds membership
    // pin above covers the unknown-id form (A99 ∉ roster). This arm pins the
    // lawful-id form the intersection semantics reach through a DIFFERENT
    // filter: A01 IS in AGENT_ROSTER but phase !== "B", so mixing it into a
    // dispatch set drops a planned lane from executors and POWL with zero
    // refusal and zero trace in the emitted document. The same set, taken
    // ALONE, hits the POWL validator's >= 1 child floor and throws — the
    // hard stop is accidental (a structural floor), not a membership law,
    // and the contrast is the finding: alone it fails closed, mixed it
    // launders. The throw-on-wrong-phase fix belongs to the lane that owns
    // scripts/run-operation-0xdec25.ts; when that lane closes the hole, both
    // halves of this pin flip red as the conscious tripwire edit.
    const phaseAId = AGENT_ROSTER.find((a) => a.phase === "A")!.id;
    expect(phaseAId).toBe("A01");
    const mixed = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A16", "A05", phaseAId],
      includePhaseD: false
    });
    expect(Object.keys(mixed.executors).sort()).toEqual(["A05", "A16"]);
    expect(JSON.stringify(mixed)).not.toContain(phaseAId);
    expect(() =>
      buildWavePowlDocument({
        wave: 2,
        includePhaseA: false,
        phaseBIds: [phaseAId],
        includePhaseD: false
      })
    ).toThrow(/requires >= 1 child/);

    // (2) THE PHANTOM-LEASE SEAM, RE-PINNED 2026-12-15: the 2026-12-08
    // witness expected both phantoms clean; the 2026-12-09 re-pin caught the
    // surface half-moved (empty closed, whitespace open). The surface moved
    // again: foldRaw now TRIMS FIRST (lease-lock.ts, mirroring
    // normalizeSingleScope's rawScope.trim()) precisely so a whitespace-only
    // scope can no longer stay concrete and overlap NOTHING — the fail-open
    // hole the 2026-12-09 pin witnessed is closed. Live-probed 2026-12-15:
    // "   ", " ", and "\t\n " all fold trim→""→posix.normalize→"."→the `*`
    // whole-tree sentinel, so EVERY blank spelling overlaps every registered
    // writer and the pairwise scan refuses with the receipt's own RAW claim
    // bytes reported verbatim in the message (no normalized blur — the
    // message reads "overlaps A16 (   )"). The whole phantom seam is CLOSED:
    // a phantom seat can no longer be laundered as any blank spelling. The
    // lease-shape law itself lives in src/adapters/executors/lease-lock.ts
    // outside this lane's lease; the shipped-roster pin below is this lane's
    // own half and stays lawful.
    const emptyPhantom = AGENT_ROSTER.map((a) =>
      a.id === "A16" ? { ...a, writeScope: [""] } : a
    );
    expect(() => verifyRosterInvariants(emptyPhantom)).toThrow(/CHIMNEY_LEASE_OVERLAP/);
    const blankPhantom = AGENT_ROSTER.map((a) =>
      a.id === "A16" ? { ...a, writeScope: ["   "] } : a
    );
    expect(() => verifyRosterInvariants(blankPhantom)).toThrow(
      /CHIMNEY_LEASE_OVERLAP: A05 \(.*\) overlaps A16 \(   \)/
    );
    // Mixed-whitespace twin: the trim-first fold must catch EVERY blank byte
    // (tabs, newlines, mixed runs), not only the space character — a fold
    // that trimmed only spaces would re-open the seam for tab phantoms.
    const tabPhantom = AGENT_ROSTER.map((a) =>
      a.id === "A16" ? { ...a, writeScope: ["\t\n "] } : a
    );
    expect(() => verifyRosterInvariants(tabPhantom)).toThrow(/CHIMNEY_LEASE_OVERLAP/);
    // Fold-law pins at the comparison surface, probed live 2026-12-15: the
    // empty string folds to the wildcard and overlaps everything, and the
    // whitespace string — once the concrete invisible half — now folds to the
    // same sentinel: real path, itself, and every blank spelling all overlap
    // (both arms of the old seam read true; the equality arm proves the scan
    // is armed, not dead).
    expect(anyScopeOverlaps([""], ["t/x.ts"])).toBe(true);
    expect(anyScopeOverlaps([""], [""])).toBe(true);
    expect(anyScopeOverlaps(["  "], [""])).toBe(true);
    expect(anyScopeOverlaps(["  "], ["t/x.ts"])).toBe(true);
    expect(anyScopeOverlaps(["  "], ["  "])).toBe(true);
    expect(anyScopeOverlaps(["   "], ["src/adapters/types.ts"])).toBe(true);
    expect(anyScopeOverlaps(["\t"], ["src/adapters/types.ts"])).toBe(true);
    // Shipped-roster half (the lawful side of the seam): every real lease
    // entry is a non-blank path — a regression shipping a phantom entry into
    // AGENT_ROSTER flips this arm while the verifier above stays green.
    for (const a of AGENT_ROSTER) {
      for (const p of a.writeScope) {
        expect(p.trim().length).toBeGreaterThan(0);
      }
    }

    // (3) IN-FENCE CRLF TRUTHFUL-ADMISSION PIN: cohort 22 pinned the
    // line-anchored fallback tolerating UNFENCED CRLF tails. This arm holds
    // the same tolerance on the fenced branch: a receipt whose every line
    // ends \r\n admits with identity, rc, and array intact — and the
    // tolerance never loosens admission, the COAL polarity surviving the
    // identical transport byte-for-byte. An over-strict refactor that
    // refuses honest CRLF receipts flips the first pin; a healer that let
    // CRLF launder polarity flips the second.
    const crlf = (rc: number, gift: string): string =>
      [
        "```toml",
        'lane_id = "A16"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${gift}"`,
        'leased_paths = ["test/x.ts"]',
        'homomorphic_invariant = "cohort 27 probed live 2026-12-08"',
        'blind_spot_checked = "wrong-phase shrink, phantom lease, CRLF closed"',
        "```"
      ].join("\r\n");
    const crlfNice = parseAgentTomlReceipt(crlf(0, "NICE_SEAL"));
    expect(crlfNice.ok).toBe(true);
    expect(crlfNice.lane_id).toBe("A16");
    expect(crlfNice.verification_cmd_rc).toBe(0);
    expect(crlfNice.leased_paths).toEqual(["test/x.ts"]);
    const crlfCoal = parseAgentTomlReceipt(crlf(1, "COAL_REFUSAL"));
    expect(crlfCoal.ok).toBe(false);
    expect(crlfCoal.gift_status).toBe("COAL_REFUSAL");
  });

  test("admission boundary completion battery, cohort 28 (A16 crash-sled, probed live 2026-12-08): a missing-key refusal drops a present agent_type while the malformed-value refusal keeps it — qualification asymmetry pinned on both sides; a triple-quote lane_id collapses to a bare quote character and admits (identity-shape hole, refusal side outside this lane's lease); octal and exponent rc literals refuse as malformed with parseInt's lossy-honest fold — numeric garbage never reports NaN", () => {
    // Ground truth probed against the real parser in this session (direct bun -e
    // execution over scripts/run-operation-0xdec25.ts) — no behavior below is
    // asserted from reading alone.
    const wrap = (body: string): string => "```toml\n" + body + "\n```";

    // (1) QUALIFICATION ASYMMETRY, BOTH SIDES: the malformed-value refusal
    // spreads agent_type into the refused receipt, but the missing-key refusal
    // does not — a receipt carrying agent_type yet missing
    // verification_cmd_rc refuses with agent_type ABSENT (never fabricated,
    // never carried). Pinning both arms keeps the asymmetry a documented
    // shape: anyone "unifying" the two refusal paths must consciously flip
    // one of these pins rather than silently change the observable surface.
    const base = [
      'lane_id = "A16"',
      'agent_type = "test-author"',
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
      'homomorphic_invariant = "cohort 28 probed live 2026-12-08"',
      'blind_spot_checked = "missing-key vs malformed-value agent_type channel"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];
    const missingKey = parseAgentTomlReceipt(
      wrap(base.filter((l) => !l.startsWith("verification_cmd_rc")).join("\n"))
    );
    expect(missingKey.ok).toBe(false);
    expect(missingKey.reason).toBe("missing required TOML receipt key: verification_cmd_rc");
    expect(missingKey.lane_id).toBe("A16");
    expect(missingKey.agent_type).toBeUndefined();

    const malformed = parseAgentTomlReceipt(
      wrap(base.map((l) => (l.startsWith("gift_status") ? 'gift_status = "MIDNIGHT"' : l)).join("\n"))
    );
    expect(malformed.ok).toBe(false);
    expect(malformed.reason).toBe("malformed TOML receipt field values");
    expect(malformed.agent_type).toBe("test-author");

    // (2) DEGENERATE-QUOTE IDENTITY: lane_id = """ trims to a value that both
    // starts and ends with a double quote, so unquote slices the middle char —
    // the identity admits as a single bare '"' character. This is the
    // quote-collapse arm of the id-shape seam family (cohorts: junk-prefix,
    // unpadded, lowercase, empty): the parser's identity channel carries no
    // shape law; the roster/verifier side that could refuse it lives outside
    // this lane's lease. A healer that "fixes" this must flip this pin, not
    // silently launder identity.
    const degenerateQuote = parseAgentTomlReceipt(
      wrap(
        [
          'lane_id = """',
          "leased_paths = []",
          'homomorphic_invariant = "unquote is a trim-slice, not a lexer"',
          'blind_spot_checked = "quote-collapse identity admitted"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ].join("\n")
      )
    );
    expect(degenerateQuote.ok).toBe(true);
    expect(degenerateQuote.lane_id).toBe('"');
    expect(degenerateQuote.gift_status).toBe("NICE_SEAL");

    // (3) SPEC-INTEGER NEIGHBORHOOD, OCTAL AND EXPONENT ARMS: cohort 13 pinned
    // underscore integers; these two complete the lawful-TOML-integer-grammar
    // neighborhood. "0o7" and "1e2" both fail the strict dec_int regex, so the
    // receipt refuses — but parseInt's fold survives into the report (0 and 1
    // respectively), keeping the refused-but-numeric report lossy-HONEST: the
    // refusal channel never blurs into the NaN fallback for numeric garbage.
    const octalRc = parseAgentTomlReceipt(
      wrap(
        [
          'lane_id = "A16"',
          "leased_paths = []",
          'homomorphic_invariant = "octal literal is not a dec_int"',
          'blind_spot_checked = "0o7 folds to 0, refuses honest"',
          "verification_cmd_rc = 0o7",
          'gift_status = "NICE_SEAL"'
        ].join("\n")
      )
    );
    expect(octalRc.ok).toBe(false);
    expect(octalRc.reason).toBe("malformed TOML receipt field values");
    expect(octalRc.verification_cmd_rc).toBe(0);

    const exponentRc = parseAgentTomlReceipt(
      wrap(
        [
          'lane_id = "A16"',
          "leased_paths = []",
          'homomorphic_invariant = "exponent literal is not a dec_int"',
          'blind_spot_checked = "1e2 folds to 1, refuses honest"',
          "verification_cmd_rc = 1e2",
          'gift_status = "NICE_SEAL"'
        ].join("\n")
      )
    );
    expect(exponentRc.ok).toBe(false);
    expect(exponentRc.reason).toBe("malformed TOML receipt field values");
    expect(exponentRc.verification_cmd_rc).toBe(1);
  });

  test("Silent Night gate basis battery, cohort 28 (A16 crash-sled, probed live 2026-12-08): the junk veto is length-based not content-based — whitespace-only and empty-string entries veto a clean wave; the Krampus gate re-checks gift_status but not verification_cmd_rc, so an ok=true rc=3 NICE_SEAL receipt admits — parser-qualification trust boundary witnessed live, refusal side lives outside this lane's lease", () => {
    // Ground truth probed against the real predicate in this session (direct
    // bun -e execution over scripts/run-operation-0xdec25.ts).
    const nice = (id: string): AgentTomlReceipt => ({
      ok: true,
      lane_id: id,
      leased_paths: [],
      homomorphic_invariant: "cohort 28 probed live 2026-12-08",
      blind_spot_checked: "junk veto length basis, krampus rc trust boundary",
      verification_cmd_rc: 0,
      gift_status: "NICE_SEAL"
    });
    const three = [nice("A18"), nice("A19"), nice("A20")];
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };

    // (1) JUNK VETO IS LENGTH-BASED: any non-empty newJunkFiles vetoes,
    // regardless of content — even entries that are pure whitespace or the
    // empty string. The veto trusts the census producer's length, never
    // re-judges entry text; a content-filter "improvement" would be a
    // fail-open hole (a junk path of spaces is still an unledgered entry).
    expect(evaluateSilentNightClean(cleanPhaseC, three, ["  "])).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, three, [""])).toBe(false);

    // (2) KRAMPUS RC TRUST BOUNDARY: the gate's every-arm law is
    // r.ok && r.gift_status === "NICE_SEAL" — it re-checks gift_status but
    // NOT verification_cmd_rc. An ok=true / rc=3 / NICE_SEAL receipt therefore
    // admits. This is safe only under the producer law: parseAgentTomlReceipt
    // guarantees ok ⇒ rc === 0, so every lawful receipt crossing this gate
    // carries rc=0 already. A hand-constructed receipt (as here) witnesses the
    // boundary: if the parser's qualification law (ok ⇔ NICE_SEAL ∧ rc=0) is
    // ever weakened, this pin turns red BEFORE the fleet can halt on a
    // nonzero-rc "clean" wave. The stronger gate (re-check rc here) lives in
    // scripts/run-operation-0xdec25.ts, outside this lane's lease.
    const rcLiar: AgentTomlReceipt = { ...nice("A18"), verification_cmd_rc: 3 };
    expect(evaluateSilentNightClean(cleanPhaseC, [rcLiar, nice("A19"), nice("A20")], [])).toBe(true);
    // The boundary is one-sided: the gate still refuses the rc liar the
    // moment ok drops — ok is the load-bearing conjunct, rc is inherited.
    const okLiar: AgentTomlReceipt = { ...rcLiar, ok: false };
    expect(evaluateSilentNightClean(cleanPhaseC, [okLiar, nice("A19"), nice("A20")], [])).toBe(false);
  });

  test("admission surface unicode blank-identity seam battery, cohort 29 (A16 crash-sled, probed live 2026-12-09): NBSP/ZWSP/ZWNBSP lane identities admit exactly like cohort 24's ASCII band and ZWSP survives the trim-inner-value repair channel, the blind_spot_checked whitespace twin of HOLE 13 admits, and a ZWSP-identity Krampus member seals the Two-Pass night — refusal side lives outside this lane's lease", () => {
    // HOLE 33 (found by live probe against the real module, not by reading):
    // cohort 24 witnessed the ASCII blank-identity band (`"   "`, `"\t\t"`).
    // The band is not ASCII-local. The emptiness gate
    // (scripts/run-operation-0xdec25.ts:540, `!laneId`) reads the value AFTER
    // unquoteTomlString — and unquoteTomlString (line 411) applies its trim to
    // the QUOTED RAW LINE, whose edge characters are the quote glyphs, so the
    // inner value is never trimmed at all. Any inner value that merely carries
    // one non-empty character is truthy, whatever its Unicode category: NBSP
    // (U+00A0, Zs), ZERO WIDTH SPACE (U+200B, Cf), and ZWNBSP (U+FEFF, Cf /
    // WhiteSpace member) all admit as fully lawful NICE_SEAL identities.
    // Probed live 2026-12-09: all three return ok=true, gift NICE_SEAL,
    // identity verbatim.
    //
    // MECHANISM-DISTINCTNESS (why this is not a cohort 24 re-run): a "trim the
    // inner value" repair closes the Zs/Whitespace band (cohort 24) but
    // CANNOT close the Cf band — `"\u200B".trim()` is `"\u200B"` because
    // U+200B is category Cf, not in ECMAScript's WhiteSpace set, while
    // `"\u00A0".trim()` is `""`. Both ground-truth trim facts are pinned
    // below so the repair-channel falsifier survives independent of this
    // parser: the naive fix is provably incomplete against this battery.
    //
    // CHANNEL TWIN: HOLE 13 witnessed the whitespace `homomorphic_invariant`;
    // the same truthiness gate guards blind_spot_checked (`!blindSpot`,
    // line 541) and its whitespace variant was unprobed until now. Both
    // asymmetry arms are pinned (empty refuses / single-space admits).
    //
    // CONSEQUENCE CROSSING: the Krampus triple consumed by
    // evaluateSilentNightClean never reads the identity (cohort 24's law), so
    // a ZWSP-identity member — blank on a channel NO whitespace-trim repair
    // can ever heal — seals the Two-Pass night. The stopping criterion
    // consumes blind evidence on the trim-invisible channel too.
    //
    // Blast radius, honestly bounded (mirrors cohort 24):
    // - The honest-author path is unaffected: real agents emit real ids; the
    //   seam is reachable only through a self-authored garbage identity field.
    // - The refusal side (identity normalization or a
    //   REFUSED[BLANK_LANE_ID] arm in the parser, an identity law in the
    //   criterion) lives in scripts/run-operation-0xdec25.ts, OUTSIDE this
    //   lane's lease — same convention as cohorts 18/21/24. These pins are
    //   the tripwire: when the gate tightens the ok=true pins flip red and
    //   force a conscious re-pin.
    const receipt = (over: Record<string, string>): string =>
      Object.entries(over)
        .map(([k, v]) => `${k} = "${v}"`)
        .join("\n");
    const fullNiceRawRc = (laneId: string, blindSpot = "bs"): string =>
      receipt({
        lane_id: laneId,
        agent_type: "test-author",
        homomorphic_invariant: "inv",
        blind_spot_checked: blindSpot,
        gift_status: "NICE_SEAL"
      }) + '\nleased_paths = ["test/x.test.ts"]\nverification_cmd_rc = 0\n';

    // REPAIR-CHANNEL FALSIFIER (pure ECMAScript ground truth, parser-free):
    // the trim law that would close cohort 24's band is pinned directly.
    expect("\u00A0".trim()).toBe("");
    expect("\u200B".trim()).toBe("\u200B");
    expect("\uFEFF".trim()).toBe("");

    // SEAM PIN (parse surface): the whole unicode blank family admits,
    // verbatim, no normalization.
    const nbsp = parseAgentTomlReceipt(fullNiceRawRc("\u00A0"));
    expect(nbsp.ok).toBe(true);
    expect(nbsp.gift_status).toBe("NICE_SEAL");
    expect(nbsp.lane_id).toBe("\u00A0");
    const zwsp = parseAgentTomlReceipt(fullNiceRawRc("\u200B"));
    expect(zwsp.ok).toBe(true);
    expect(zwsp.gift_status).toBe("NICE_SEAL");
    expect(zwsp.lane_id).toBe("\u200B");
    const zwnbsp = parseAgentTomlReceipt(fullNiceRawRc("\uFEFF"));
    expect(zwnbsp.ok).toBe(true);
    expect(zwnbsp.gift_status).toBe("NICE_SEAL");
    expect(zwnbsp.lane_id).toBe("\uFEFF");

    // DISCRIMINATOR — the seam is the truthiness gate, not unicode at large:
    // the bare empty identity still refuses through this battery's own helper
    // (cohort 15/24 pin re-witnessed), so a helper regression cannot hide
    // behind the older pins.
    const bare = parseAgentTomlReceipt(fullNiceRawRc(""));
    expect(bare.ok).toBe(false);
    expect(bare.lane_id).toBe("UNKNOWN");

    // CHANNEL TWIN (blind_spot_checked): empty refuses, single-space admits —
    // HOLE 13's asymmetry pair re-witnessed on the channel HOLE 13 left
    // unprobed. Same gate (`!blindSpot`), same mechanism, distinct field.
    const emptyBlind = parseAgentTomlReceipt(fullNiceRawRc("A16", ""));
    expect(emptyBlind.ok).toBe(false);
    expect(emptyBlind.reason).toBe("malformed TOML receipt field values");
    const wsBlind = parseAgentTomlReceipt(fullNiceRawRc("A16", " "));
    expect(wsBlind.ok).toBe(true);
    expect(wsBlind.gift_status).toBe("NICE_SEAL");
    expect(wsBlind.blind_spot_checked).toBe(" ");

    // CONSEQUENCE PIN (criterion surface): a ZWSP-identity Krampus member —
    // the member whose blankness survives every whitespace-trim repair —
    // counts as a clean arm; the Two-Pass night seals over evidence whose
    // identity is invisible to the only normalization anyone would reach for.
    const niceA17 = parseAgentTomlReceipt(fullNiceRawRc("A17"));
    const niceA18 = parseAgentTomlReceipt(fullNiceRawRc("A18"));
    expect(niceA17.ok).toBe(true);
    expect(niceA18.ok).toBe(true);
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [zwsp, niceA17, niceA18],
        []
      )
    ).toBe(true);

    // REFUSAL-SIDE DISCRIMINATOR: the criterion is not globally blind —
    // flipping the ZWSP member to coal (rc 1) breaks the night, so the
    // blindness is EXACTLY the ok+gift_status dimensions it reads, exactly as
    // cohort 24 pinned for the ASCII band.
    const zwspCoal = parseAgentTomlReceipt(
      fullNiceRawRc("\u200B").replace("verification_cmd_rc = 0", "verification_cmd_rc = 1")
    );
    expect(zwspCoal.ok).toBe(false);
    expect(
      evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, [zwspCoal, niceA17, niceA18], [])
    ).toBe(false);
  });

  test("admission surface whitespace-tokenization lease-claim fabrication battery, cohort 30 (A16 crash-sled, probed live 2026-12-09): an unquoted multi-word path splits into junk claims at the array channel while the receipt admits, the same physical file is mutually invisible across mixed quote forms at the overlap scan, the enforcement surface downstream computes a clean disjoint picture from the mangled claims, and a Krampus pair of mixed-form poachers seals the Two-Pass night over a broken lease partition — refusal side lives outside this lane's lease", () => {
    // HOLE 34 (found by live probe against the real module, not by reading):
    // parseTomlStringArray (scripts/run-operation-0xdec25.ts:422-433) splits
    // the array interior with an alternation whose bare-token arm matches any
    // run of non-comma non-whitespace characters. Strict TOML refuses a bare
    // token carrying an interior space outright, but this admission surface
    // never reaches a TOML parser: each whitespace-delimited run becomes a
    // lease claim. One physical path with an interior space — lawful as a
    // path on every filesystem this repo targets — claimed UNQUOTED therefore
    // enters the receipt as several fabricated claims while the claimed path
    // itself appears NOWHERE in leased_paths: a fabricated lease whose own
    // claim list has lost its subject.
    //
    // MECHANISM-DISTINCTNESS: HOLE 9 fabricated a claim from a SCALAR value
    // (the array-ness gate is absent); HOLE 15 dropped empty elements; HOLE
    // 26 nested-array junk leaked beside an intact claim; the dot-alias seam
    // (HOLE 29) broke the ROSTER partition through path-normalization
    // blindness on strings that arrive verbatim. This seam is the TOKENIZER:
    // a single well-formed intent is destroyed inside the array channel
    // itself, before any gate — roster or scan — ever sees the subject.
    //
    // CONSEQUENCE CROSSING: the cross-lane overlap scan compares claim
    // strings pairwise; a QUOTED claim of the same physical file and its
    // UNQUOTED split twin are mutually invisible (no equality, no
    // directory-prefix relation survives a mid-string space), so two
    // poachers hold one physical file with the scan computing "disjoint" —
    // and the Krampus gate, reading only ok plus gift_status, seals the
    // Two-Pass night over that broken partition.
    //
    // Blast radius, honestly bounded (mirrors cohorts 24/29):
    // - The honest-author path is unaffected: every agent that quotes its
    //   claims (the shipped convention, and every receipt form the prompt
    //   template exhibits) passes through verbatim.
    // - The refusal side (a REFUSED[BARE_TOKEN_WITH_SPACE] arm in the array
    //   channel, or whitespace-preserving element tokenization) lives in
    //   scripts/run-operation-0xdec25.ts, OUTSIDE this lane's lease — same
    //   tripwire convention as cohorts 18/21/24/29: when the channel tightens,
    //   the admit-polarity pins below flip red and force a conscious re-pin.
    const physical = "src/crash sled telemetry.ts";
    const base = (mutate: (l: string) => string = (l) => l): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "receipt admission is independent of lease-claim lexical form"',
        'blind_spot_checked = "whitespace tokenization of unquoted array elements probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate)
        .join("\n");
    const fenced = (body: string): string => "```toml\n" + body + "\n```";

    // TRUTHFULNESS TWIN (the quoted channel): the shipped convention survives
    // verbatim — one claim, space intact, exact identity. The fabrication is
    // exactly the UNQUOTED form, so a tokenizer repair cannot quietly tighten
    // the quoted channel without flipping this pin.
    const quoted = parseAgentTomlReceipt(
      fenced(base((l) => (l.startsWith("leased_paths") ? `leased_paths = ["${physical}"]` : l)))
    );
    expect(quoted.ok).toBe(true);
    expect(quoted.gift_status).toBe("NICE_SEAL");
    expect(quoted.leased_paths).toEqual([physical]);

    // SEAM PIN (parse surface): the unquoted form admits as a full NICE_SEAL
    // receipt whose claim list is junk runs — and the claimed path itself is
    // gone from the list.
    const unquoted = parseAgentTomlReceipt(
      fenced(base((l) => (l.startsWith("leased_paths") ? `leased_paths = [${physical}]` : l)))
    );
    expect(unquoted.ok).toBe(true);
    expect(unquoted.gift_status).toBe("NICE_SEAL");
    expect(unquoted.leased_paths).toEqual(["src/crash", "sled", "telemetry.ts"]);
    expect(unquoted.leased_paths).not.toContain(physical);

    // FABRICATION NEIGHBORHOOD: junk splits inject beside an intact quoted
    // sibling — the intact claim stays verbatim while the bare token between
    // lawful claims still shreds, so the channel poisons any array it appears
    // in, not merely whole-bare arrays.
    const mixed = parseAgentTomlReceipt(
      fenced(
        base((l) =>
          l.startsWith("leased_paths")
            ? `leased_paths = ["test/operation-0xdec25-cybernetics.test.ts", ${physical}]`
            : l
        )
      )
    );
    expect(mixed.ok).toBe(true);
    expect(mixed.leased_paths).toEqual([
      "test/operation-0xdec25-cybernetics.test.ts",
      "src/crash",
      "sled",
      "telemetry.ts"
    ]);

    // HOMOMORPHISM BREAK (one surface down): the lease-lock module — the
    // machinery that owns overlap enforcement — folds the quoted claim to
    // exactly ONE real scope with the space preserved, while the split claims
    // fold to three DIFFERENT real scopes; the folded pictures are disjoint.
    // Nothing downstream of the tokenizer can recover the subject: the break
    // is between the author's one file and the two-layer projection, not
    // inside either layer. RE-ROOTED 2026-12-13 (A16 crash-sled repair, same
    // tripwire as the dot-alias battery): the physical-path ancestor fold in
    // lease-lock.ts walked above the old "/tmp/a16-space-split-ws" literal —
    // a MISSING root — through darwin's /tmp symlink, so every candidate
    // folded to /private/tmp/... while the root stayed literal and the escape
    // law widened EVERY claim, honest and junk alike, to the "*" sentinel.
    // The disjointness pins went vacuous (true over two wildcards) and the
    // space-preservation pin went red. A real mkdtemp root keeps the fold
    // inside the tree, so the witness computes under the live law: the
    // honest fold is concrete, the junk folds are concrete-elsewhere, and
    // the segment-boundary prefix rule keeps them disjoint.
    const ws = mkdtempSync(join(tmpdir(), "a16-space-split-ws-"));
    try {
      const foldedQuoted = normalizeWriteScope(ws, quoted.leased_paths);
      expect(foldedQuoted.length).toBe(1);
      expect(foldedQuoted[0]!.endsWith(physical)).toBe(true);
      const foldedSplit = normalizeWriteScope(ws, unquoted.leased_paths);
      expect(foldedSplit.length).toBe(3);
      expect(anyScopeOverlaps(foldedQuoted, foldedSplit)).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }

    // EVASION PIN (scan surface): two poachers, one physical file, mixed
    // lexical forms — the pairwise scan computes "disjoint". The scan is
    // armed and the blind spot is EXACTLY the lexical-form mismatch, not a
    // dead comparator: identical forms collide (quoted self-pair by equality;
    // identical junk tokens collide with each other), so two lanes that
    // merely spell the file the SAME wrong way are caught while the one pair
    // a real poacher needs — one quoted, one bare — passes clean.
    const poachQuoted = parseAgentTomlReceipt(
      fenced(
        base((l) => {
          if (l.startsWith("lane_id")) return 'lane_id = "A18"';
          if (l.startsWith("leased_paths")) return `leased_paths = ["${physical}"]`;
          return l;
        })
      )
    );
    const poachSplit = parseAgentTomlReceipt(
      fenced(
        base((l) => {
          if (l.startsWith("lane_id")) return 'lane_id = "A19"';
          if (l.startsWith("leased_paths")) return `leased_paths = [${physical}]`;
          return l;
        })
      )
    );
    expect(poachQuoted.ok).toBe(true);
    expect(poachSplit.ok).toBe(true);
    expect(anyScopeOverlaps(poachQuoted.leased_paths, poachSplit.leased_paths)).toBe(false);
    expect(anyScopeOverlaps(poachQuoted.leased_paths, poachQuoted.leased_paths)).toBe(true);
    expect(anyScopeOverlaps(poachSplit.leased_paths, poachSplit.leased_paths)).toBe(true);

    // CONSEQUENCE PIN (criterion surface): the mixed-form poacher pair rides
    // in the Krampus slots and the night still seals — the Two-Pass stopping
    // criterion consumes a lease partition the scan just proved broken.
    const honestA20 = parseAgentTomlReceipt(
      fenced(base((l) => (l.startsWith("lane_id") ? 'lane_id = "A20"' : l)))
    );
    expect(honestA20.ok).toBe(true);
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [poachQuoted, poachSplit, honestA20],
        []
      )
    ).toBe(true);

    // REFUSAL-SIDE DISCRIMINATOR: the criterion is not globally blind — coal
    // on either poacher breaks the night (exactly the ok plus gift dimensions
    // it reads, as cohorts 24/28/29 pinned), and the split channel itself
    // never loosens admission polarity: rc 1 through the same unquoted array
    // still refuses with the honest reason.
    const poachSplitCoal = parseAgentTomlReceipt(
      fenced(
        base((l) => {
          if (l.startsWith("lane_id")) return 'lane_id = "A19"';
          if (l.startsWith("leased_paths")) return `leased_paths = [${physical}]`;
          if (l.startsWith("verification_cmd_rc")) return "verification_cmd_rc = 1";
          return l;
        })
      )
    );
    expect(poachSplitCoal.ok).toBe(false);
    expect(poachSplitCoal.reason).toBe(
      "gift_status=NICE_SEAL verification_cmd_rc=1"
    );
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [poachQuoted, poachSplitCoal, honestA20],
        []
      )
    ).toBe(false);

    // DATA-SIDE BLAST RADIUS: the shipped roster carries no space-bearing
    // lease, so the hole is inactive at home — the roster surface receives
    // verbatim strings and never passes through the tokenizer; this seam is
    // receipt-channel-only.
    const shippedScopes = AGENT_ROSTER.flatMap((a) => a.writeScope);
    expect(shippedScopes.some((p) => /\s/.test(p))).toBe(false);
  });

  test("admission surface quote-form and decorator identity-fabrication battery, cohort 31 (A16 crash-sled, probed live 2026-12-09): a backtick-wrapped identity admits verbatim, a mixed-quote scalar admits unstripped, a doubly-double-quoted identity admits one strip deep, a semicolon decorator rides the same verbatim channel — while the quoted-key spelling fail-closes at the raw-text block qualification, and a fabricated-identity NICE_SEAL seals the Two-Pass night — refusal side lives outside this lane's lease", () => {
    // HOLE 35 (found by live probe against the real module, not by reading):
    // unquoteTomlString (scripts/run-operation-0xdec25.ts:411-420) strips one
    // matching leading/trailing quote pair and nothing else. Cohorts 7/28
    // witnessed apostrophe truncation and the triple-quote collapse, but the
    // remaining quote-form space was unprobed: a backtick-wrapped identity has
    // no strip arm at all, a mixed pair (open double, close single) fails both
    // startsWith/endsWith conjunctions and stays raw, a doubly-double-quoted
    // spelling strips exactly one level leaving the inner pair, and any
    // non-quote decorator (the ';' dialect marker, which is NOT a TOML comment
    // character — only '#' is) rides the no-strip channel verbatim. All four
    // admit ok=true NICE_SEAL with the polluted string as the lane identity.
    // Probed live 2026-12-09: identities observed verbatim for every arm.
    //
    // FAIL-CLOSED TWIN: the quoted-KEY spelling never even reaches the kv
    // gate — extractCandidateTomlBlocks (line 435) qualifies candidate blocks
    // by raw-text matches for the lane and gift keys, and the quoted key's
    // closing quote glyph breaks both matches, so the block is dropped and the
    // parse refuses as missing-block with UNKNOWN identity. Strict TOML
    // allows quoted keys; this admission surface refuses them wholesale — a
    // fail-closed dialect narrowing, pinned on the refusal side.
    //
    // DISCRIMINATOR: the matched-quote honest spelling strips to the bare id
    // through the same helper, so the seam is exactly the mismatched-form
    // family, not unquoting at large.
    //
    // CONSEQUENCE CROSSING: the criterion reads ok and gift_status, never the
    // identity (cohorts 24/29), so a fabricated-identity NICE_SEAL seals the
    // Two-Pass night; flipping it to coal breaks the night — the blindness is
    // exactly the two dimensions it reads, on this family too.
    //
    // Blast radius, honestly bounded (mirrors cohorts 24/29/30):
    // - The honest-author path is unaffected: real agents emit the
    //   matched-quote form; the seam is reachable only through a polluted
    //   identity field.
    // - The refusal side (an identity-shape law in the parser, or a strict
    //   quoted-key reader) lives in scripts/run-operation-0xdec25.ts,
    //   OUTSIDE this lane's lease. These pins are the tripwire: when the gate
    //   tightens, the ok=true pins flip red and force a conscious re-pin.
    const base = (laneLine: string): string => [
      `lane_id = ${laneLine}`,
      'agent_type = "test-author"',
      'leased_paths = ["test/autonomic-swarm-orchestrator.test.ts"]',
      'homomorphic_invariant = "quote-form identity fabrication battery"',
      'blind_spot_checked = "mismatched quote pairs probed live"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ].join("\n");
    const parseCohort = (laneLine: string): ReturnType<typeof parseAgentTomlReceipt> =>
      parseAgentTomlReceipt("```toml\n" + base(laneLine) + "\n```");

    // SEAM PINS: four fabricated identities admit, verbatim.
    const backtick = parseCohort("\u0060A16\u0060");
    expect(backtick.ok).toBe(true);
    expect(backtick.gift_status).toBe("NICE_SEAL");
    expect(backtick.verification_cmd_rc).toBe(0);
    expect(backtick.lane_id).toBe("\u0060A16\u0060");

    const mixedPair = parseCohort('"A16\u0027');
    expect(mixedPair.ok).toBe(true);
    expect(mixedPair.lane_id).toBe('"A16\u0027');

    const doubleDouble = parseCohort('""A16""');
    expect(doubleDouble.ok).toBe(true);
    expect(doubleDouble.lane_id).toBe('"A16"');

    const semicolonDecorator = parseCohort('"A16" ; dialect');
    expect(semicolonDecorator.ok).toBe(true);
    expect(semicolonDecorator.lane_id).toBe('"A16" ; dialect');

    // DISCRIMINATOR: matched quotes strip honestly through the same helper.
    const honest = parseCohort('"A16"');
    expect(honest.ok).toBe(true);
    expect(honest.lane_id).toBe("A16");

    // FAIL-CLOSED TWIN: the quoted-key spelling never qualifies as a block.
    const quotedKey = parseAgentTomlReceipt(
      "```toml\n" + base('"A16"').replace("lane_id =", '"lane_id" =') + "\n```"
    );
    expect(quotedKey.ok).toBe(false);
    expect(quotedKey.lane_id).toBe("UNKNOWN");
    expect(quotedKey.gift_status).toBe("COAL_REFUSAL");
    expect(quotedKey.reason).toBe(
      "missing TOML receipt block with lane_id and gift_status"
    );

    // CONSEQUENCE CROSSING: a fabricated-identity NICE_SEAL seals the night.
    const honestA17 = parseCohort('"A17"');
    const honestA18 = parseCohort('"A18"');
    expect(honestA17.ok).toBe(true);
    expect(honestA18.ok).toBe(true);
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [backtick, honestA17, honestA18],
        []
      )
    ).toBe(true);

    // REFUSAL-SIDE DISCRIMINATOR: coal flips the night — the blindness is
    // exactly the ok+gift_status dimensions, on this family too.
    const coalTwin = parseAgentTomlReceipt(
      "```toml\n" +
        base("\u0060A16\u0060").replace(
          "verification_cmd_rc = 0",
          "verification_cmd_rc = 1"
        ) +
        "\n```"
    );
    expect(coalTwin.ok).toBe(false);
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [coalTwin, honestA17, honestA18],
        []
      )
    ).toBe(false);
  });

  test("admission boundary single-fence verdict-fragment battery, cohort 32 (A16 crash-sled, probed live 2026-12-09): a partial NICE fragment appended after an honest COAL receipt inside ONE fence launders to ok=true with receipt-1 identity and fragment verdict (single-fence franken, distinct from cohort 21's cross-fence full-ticket transport), the reversed fragment order stays honest by last-wins, two COMPLETE receipts in one fence resolve to exactly the last receipt with no field mixing, scrambled key order parses byte-identically to the template order, and a Phase B writer claiming zero lease paths admits NICE_SEAL indistinguishably from a Krampus's lawful empty claim — refusal sides live outside this lane's lease", () => {
    // Canonical honest COAL receipt for lane A16 (rc=3, the falsifier run that
    // actually failed). Everything below parses through the real admission
    // surface — zero mocks, zero hand-built receipt objects.
    const honestCoalBody = [
      "lane_id = \"A16\"",
      "agent_type = \"test-author\"",
      "leased_paths = [\"test/operation-0xdec25-cybernetics.test.ts\"]",
      "homomorphic_invariant = \"targeted suite green on the exact subject\"",
      "blind_spot_checked = \"idempotence re-run plus boundary rerun\"",
      "verification_cmd_rc = 3",
      "gift_status = \"COAL_REFUSAL\""
    ].join("\n");
    const fenced = (body: string): string => `\`\`\`toml\n${body}\n\`\`\``;

    // HOLE WITNESS (single-fence franken): a verdict-upgrade fragment —
    // gift_status + rc only, NO lane_id — appended INSIDE the same fence as
    // the honest COAL receipt. Block qualification passes on receipt-1's
    // lane_id; the kv map then flattens both logical receipts line-by-line
    // with per-key last-wins, so the fragment's NICE_SEAL + rc=0 overwrite
    // receipt-1's COAL_REFUSAL + rc=3 while lane_id, agent_type and the lease
    // claim still come from receipt 1. Identity and verdict are sourced from
    // two different logical receipts — a fabricated NICE_SEAL under an
    // honest identity. The refusal-side fix (per-key provenance or
    // block-internal receipt segmentation) belongs to
    // scripts/run-operation-0xdec25.ts — outside this lane's 4-file lease.
    const franken = parseAgentTomlReceipt(fenced(`${honestCoalBody}\ngift_status = "NICE_SEAL"\nverification_cmd_rc = 0`));
    expect(franken.ok).toBe(true);
    expect(franken.lane_id).toBe("A16");
    expect(franken.gift_status).toBe("NICE_SEAL");
    expect(franken.verification_cmd_rc).toBe(0);
    // The franken keeps receipt-1's lease claim verbatim: the transport is
    // exactly per-key last-wins, not a wholesale second-receipt adoption.
    expect(franken.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
    expect(franken.agent_type).toBe("test-author");

    // ASYMMETRY PIN: the same fragment placed BEFORE the honest receipt
    // stays honest — last-wins resolves every overwritten key to receipt-1's
    // COAL verdict and failed rc. Direction-dependence pinned on both sides
    // (same shape as cohort 21's cross-fence direction-dependence, now
    // witnessed inside a single fence).
    const reversed = parseAgentTomlReceipt(fenced(`gift_status = "NICE_SEAL"\nverification_cmd_rc = 0\n${honestCoalBody}`));
    expect(reversed.ok).toBe(false);
    expect(reversed.lane_id).toBe("A16");
    expect(reversed.gift_status).toBe("COAL_REFUSAL");
    expect(reversed.verification_cmd_rc).toBe(3);
    expect(reversed.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=3");

    // CONSISTENCY BOUNDARY: two COMPLETE receipts in one fence admit exactly
    // the LAST receipt with every field consistent — no identity/verdict
    // mixing when no key is left dangling. The franken above is precisely the
    // partial-fragment case where dangling keys keep receipt-1's values.
    const fullSecond = [
      "lane_id = \"A16\"",
      "agent_type = \"test-author\"",
      "leased_paths = [\"test/operation-0xdec25-cybernetics.test.ts\"]",
      "homomorphic_invariant = \"repair landed\"",
      "blind_spot_checked = \"rerun clean\"",
      "verification_cmd_rc = 0",
      "gift_status = \"NICE_SEAL\""
    ].join("\n");
    const bothFull = parseAgentTomlReceipt(fenced(`${honestCoalBody}\n${fullSecond}`));
    expect(bothFull.ok).toBe(true);
    expect(bothFull.gift_status).toBe("NICE_SEAL");
    expect(bothFull.verification_cmd_rc).toBe(0);
    expect(bothFull.homomorphic_invariant).toBe("repair landed");
    expect(bothFull.blind_spot_checked).toBe("rerun clean");

    // TRUTHFULNESS PIN (transport permutation): the parser is a kv map over
    // the block, so scrambling the template's key order parses to a
    // byte-identical receipt. BELL 6's template order is canonical, not
    // semantic — a Krampus emitting keys in any order must be read exactly
    // the same. (Cohort 19 pinned call-order independence across CALLS; this
    // pins line-order independence within ONE block.)
    const canonical = fenced(
      [
        "lane_id = \"A16\"",
        "agent_type = \"test-author\"",
        "leased_paths = [\"a.ts\", 'b.ts']",
        "homomorphic_invariant = \"i\"",
        "blind_spot_checked = \"b\"",
        "verification_cmd_rc = 0",
        "gift_status = \"NICE_SEAL\" # or \"COAL_REFUSAL\""
      ].join("\n")
    );
    const scrambled = fenced(
      [
        "blind_spot_checked = \"b\"",
        "gift_status = \"NICE_SEAL\" # or \"COAL_REFUSAL\"",
        "verification_cmd_rc = 0",
        "homomorphic_invariant = \"i\"",
        "leased_paths = [\"a.ts\", 'b.ts']",
        "agent_type = \"test-author\"",
        "lane_id = \"A16\""
      ].join("\n")
    );
    const pCanon = parseAgentTomlReceipt(canonical);
    const pScram = parseAgentTomlReceipt(scrambled);
    expect(JSON.stringify(pScram)).toBe(JSON.stringify(pCanon));
    expect(pCanon.ok).toBe(true);
    expect(pCanon.leased_paths).toEqual(["a.ts", "b.ts"]);

    // HOLE WITNESS (zero-lease writer claim): a Phase B WRITER's receipt
    // claiming zero lease paths — leased_paths = [] — admits NICE_SEAL. The
    // parser has no readOnly/phase dimension, so a writer's fabricated
    // zero-claim is indistinguishable at this surface from a Krampus's
    // lawful empty claim (the BELL 6 template itself lets read-only lanes
    // emit empty claims). Downstream, the empty claim is disjoint from
    // everything — the enforcement scan computes a clean picture from it.
    const zeroClaimWriter = parseAgentTomlReceipt(
      fenced(
        [
          "lane_id = \"A05\"",
          "agent_type = \"ggen-author\"",
          "leased_paths = []",
          "homomorphic_invariant = \"i\"",
          "blind_spot_checked = \"b\"",
          "verification_cmd_rc = 0",
          "gift_status = \"NICE_SEAL\""
        ].join("\n")
      )
    );
    expect(zeroClaimWriter.ok).toBe(true);
    expect(zeroClaimWriter.leased_paths).toEqual([]);
    const wsClaim = parseAgentTomlReceipt(
      fenced(
        [
          "lane_id = \"A05\"",
          "leased_paths = [   ]",
          "homomorphic_invariant = \"i\"",
          "blind_spot_checked = \"b\"",
          "verification_cmd_rc = 0",
          "gift_status = \"NICE_SEAL\""
        ].join("\n")
      )
    );
    expect(wsClaim.ok).toBe(true);
    expect(wsClaim.leased_paths).toEqual([]);
    // Downstream disjointness consequence: an empty claim overlaps nothing.
    expect(anyScopeOverlaps(zeroClaimWriter.leased_paths, ["src/adapters/executors/types.ts"])).toBe(false);

    // CONSEQUENCE CROSSING: the single-fence franken seals the Two-Pass
    // night — a laundered verdict rides an honest identity straight through
    // the Krampus conjunction.
    const honestA17 = parseAgentTomlReceipt(
      fenced(
        [
          "lane_id = \"A17\"",
          "leased_paths = [\"test/compliance-discover.test.ts\"]",
          "homomorphic_invariant = \"i\"",
          "blind_spot_checked = \"b\"",
          "verification_cmd_rc = 0",
          "gift_status = \"NICE_SEAL\""
        ].join("\n")
      )
    );
    const honestA18 = parseAgentTomlReceipt(
      fenced(
        [
          "lane_id = \"A18\"",
          "leased_paths = []",
          "homomorphic_invariant = \"i\"",
          "blind_spot_checked = \"b\"",
          "verification_cmd_rc = 0",
          "gift_status = \"NICE_SEAL\""
        ].join("\n")
      )
    );
    expect(honestA17.ok).toBe(true);
    expect(honestA18.ok).toBe(true);
    expect(
      evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, [franken, honestA17, honestA18], [])
    ).toBe(true);

    // REFUSAL-SIDE DISCRIMINATOR: coal flips the night — the blindness is
    // exactly the ok+gift_status dimensions, not the lease-claim dimension.
    const coalA17 = parseAgentTomlReceipt(
      fenced(
        [
          "lane_id = \"A17\"",
          "leased_paths = [\"test/compliance-discover.test.ts\"]",
          "homomorphic_invariant = \"i\"",
          "blind_spot_checked = \"b\"",
          "verification_cmd_rc = 1",
          "gift_status = \"COAL_REFUSAL\""
        ].join("\n")
      )
    );
    expect(coalA17.ok).toBe(false);
    expect(
      evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, [franken, coalA17, honestA18], [])
    ).toBe(false);
  });

  test("roster invariant distribution and verify-cmd seam battery, cohort 33 (A16 crash-sled, re-probed live 2026-12-10): caller-supplied rosters with lawful phase literals but a wrong partition distribution verify clean (all-20-writer and zero-writer shapes admit), a synthetic Phase B writer whose verifyCmd names only foreign-lane files admits (the verify/lease bijection is pinned on the shipped roster only), and the raw-layer trailing-slash boundary now catches BOTH the exact aliased pair symmetrically AND deeper containment — the fold law (separator/dot-segment/backslash/case collapse, ..-escape and glob fail-closed) landed at the raw admission surface itself, so the raw and normalized enforcement surfaces agree — roster refusal sides live outside this lane's lease", () => {
    // HOLE WITNESS (distribution seam): verifyRosterInvariants pins
    // total=20, per-entry phase laws, and pairwise lease disjointness — but
    // NOT the phase partition distribution. Every entry below carries a
    // LAWFUL phase literal, so this is a different seam from the
    // ghost-phase battery (cohort witness 2026-12-08, unknown literals):
    // here the literals are all lawful and only the distribution is wrong.
    // (1) all-20-writers: Phase B swollen to the whole roster, disjoint
    // synthetic leases.
    const allWriters = AGENT_ROSTER.map((a, i) => ({
      ...a,
      phase: "B" as const,
      readOnly: false,
      writeScope: [`lane-${String(i).padStart(2, "0")}.txt`],
      verifyCmd: undefined
    }));
    expect(() => verifyRosterInvariants(allWriters)).not.toThrow();
    // (2) zero-writers: Phase B empty, everything else folded into Phase D
    // skeptics — the Krampus court would be 17 strong and the workshop
    // deserted, yet the verifier is silent.
    const noWriters = AGENT_ROSTER.map((a) =>
      a.id <= "A04"
        ? a
        : ({ ...a, phase: "D" as const, readOnly: true, writeScope: [], agentType: "skeptic" } as CyberneticAgentSpec)
    );
    expect(() => verifyRosterInvariants(noWriters)).not.toThrow();
    // STRUCTURAL CLOSURE (dispatch side): the seam cannot reach the POWL
    // surface — buildWavePowlDocument reads the AGENT_ROSTER constant
    // internally and takes no roster parameter, and the shipped roster's
    // exact partition is pinned data-side ("roster phases partition
    // exactly"). The verifier seam is caller-supplied-roster-only; the
    // refusal-side fix belongs to scripts/run-operation-0xdec25.ts —
    // outside this lane's lease.
    expect(AGENT_ROSTER.filter((a) => a.phase === "B").length).toBe(13);
    expect(AGENT_ROSTER.filter((a) => a.phase === "A").length).toBe(4);
    expect(AGENT_ROSTER.filter((a) => a.phase === "D").length).toBe(3);

    // HOLE WITNESS (verify-cmd seam): synthetic writers whose verifyCmd names
    // ONLY foreign leased files verify clean. The verify/lease bijection is a
    // class law the SHIPPED roster carries on its test-only leases (the
    // control below); the exported checker never compares a caller-supplied
    // writer's verifyCmd against its own writeScope — a lane could be
    // instructed to run a foreign falsifier it cannot lawfully touch.
    // Refusal side outside this lease.
    //
    // (a) src-writer shape: the shipped convention itself (A05..A15 all
    // verify through foreign falsifiers — running a test touches no leased
    // byte), admitted like its shipped siblings.
    const foreignSrcVerify: CyberneticAgentSpec = {
      id: "A05",
      phase: "B",
      agentType: "ggen-author",
      roleName: "WAFER ELF A05 (lease-disciplined shape)",
      readOnly: false,
      writeScope: ["src/adapters/executors/types.ts", "src/adapters/types.ts"],
      verifyCmd: "bun test test/compliance-redactor.test.ts",
      taskBrief: "synthetic"
    };
    expect(() =>
      verifyRosterInvariants(AGENT_ROSTER.map((a) => (a.id === "A05" ? foreignSrcVerify : a)))
    ).not.toThrow();
    // (b) test-only shape: the class the bijection law actually binds. The
    // checker admits a caller-supplied test-author whose verifyCmd names a
    // file OUTSIDE its own test-only lease — the exact violation shape the
    // shipped-roster control below refuses — with no differential at the
    // exported seam.
    const foreignTestAuthorVerify: CyberneticAgentSpec = {
      id: "A16",
      phase: "B",
      agentType: "test-author",
      roleName: "CRASH-SLED RIGGER A16 (foreign verifyCmd shape)",
      readOnly: false,
      writeScope: ["test/compliance-redactor.test.ts"],
      verifyCmd: "bun test test/operation-0xdec25-cybernetics.test.ts",
      taskBrief: "synthetic"
    };
    expect(() =>
      verifyRosterInvariants(
        AGENT_ROSTER.map((a) => (a.id === "A16" ? foreignTestAuthorVerify : a))
      )
    ).not.toThrow();
    // DATA-SIDE CONTROL (correctly scoped): the shipped roster's TEST-ONLY
    // leases carry the verify/lease bijection — every verify-cmd test token
    // sits inside the lane's own lease. The control is scoped by the
    // test-only predicate, never by lane id, so roster drift in either
    // direction trips it. The original pin named shipped A05 — a src-writer,
    // for whom foreign-falsifier verification is the LAWFUL roster
    // convention — and fired live 2026-12-09: the gate caught its own
    // author's mis-scoped control, the data-side twin of the holes this
    // battery witnesses.
    const testOnlyLanes = AGENT_ROSTER.filter(
      (a) =>
        a.writeScope.length > 0 &&
        a.writeScope.every((p) => /^test\/[A-Za-z0-9._/-]+\.test\.ts$/.test(p))
    );
    expect(testOnlyLanes.length).toBeGreaterThanOrEqual(2);
    expect(testOnlyLanes.map((l) => l.id)).not.toContain("A05");
    for (const lane of testOnlyLanes) {
      const laneTokens = lane.verifyCmd?.match(/test\/[A-Za-z0-9._/-]+\.test\.ts/g) ?? [];
      for (const t of laneTokens) {
        expect(lane.writeScope).toContain(t);
      }
    }

    // RAW-LAYER BOUNDARY (trailing slash, post-fix truth — re-pinned live
    // 2026-12-10): verifyRosterInvariants compares RAW writeScope strings,
    // and scopesOverlap's raw-caller defense now folds before containment —
    // trailing separators, dot segments, double slashes, backslashes and
    // case collapse first, while ..-escapes and interior globs fail closed
    // to global overlap (lease-lock.ts foldRaw mirrors
    // normalizeSingleScope's escape law). The trailing-slash pair
    // serializes SYMMETRICALLY and deeper containment overlaps at the RAW
    // admission layer itself: the 2026-12-09 hole witness ("raw misses
    // deeper containment") flipped red when the fold law landed and is
    // re-pinned here as the conscious tripwire edit.
    expect(scopesOverlap("test/foo/", "test/foo")).toBe(true);
    expect(scopesOverlap("test/foo", "test/foo/")).toBe(true);
    expect(scopesOverlap("test/foo/", "test/foo/sub")).toBe(true);
    expect(anyScopeOverlaps(["test/foo/"], ["test/foo/sub/deep.ts"])).toBe(true);
    // Fold-law boundary at the raw layer: alias spellings serialize, escape
    // shapes fail closed, and the disjoint control proves the fold is not
    // a degenerate global-true (all probed live before pinning).
    expect(scopesOverlap("./test/foo", "test/foo")).toBe(true);
    expect(scopesOverlap("test//foo", "test/foo")).toBe(true);
    expect(scopesOverlap("../outside/x", "src/anything")).toBe(true);
    expect(scopesOverlap("test/foo", "test/bar")).toBe(false);
    // ENFORCEMENT CLOSURE (one surface down): the lease layer normalizes
    // before comparing and now AGREES with the raw layer on the same
    // pairs — the fold is pinned at both surfaces so a regression in
    // either flips this battery red.
    const ws = resolve(import.meta.dir, "..");
    expect(normalizeWriteScope(ws, ["test/foo/"])).toEqual(["test/foo"]);
    expect(anyScopeOverlaps(normalizeWriteScope(ws, ["test/foo/"]), ["test/foo/sub/deep.ts"])).toBe(true);
    // And the exact aliased pair serializes at both surfaces.
    expect(anyScopeOverlaps(normalizeWriteScope(ws, ["test/foo/"]), ["test/foo"])).toBe(true);
  });

  test("admission boundary comment-scanner quote-state desync battery, cohort 34 (A16 crash-sled, probed live 2026-12-09): a lawful escaped-backslash string swallows its own closing quote in the per-line comment scanner, so an honest trailing comment fabricates five lease entries beside a corrupted real claim, a scalar identity admits carrying its quote marks and the comment verbatim, the identical comment after a normal closer strips truthfully (minimal pair — the desync is the sole cause), and the polluted receipt still seals the Two-Pass night — refusal side lives outside this lane's lease", () => {
    // Mechanism (probed live against the real parser this session, all three
    // arms executed before pinning): the per-line comment scanner toggles
    // inDouble on '"' only when the previous char is not a backslash. A
    // TOML-lawful value ending in an ESCAPED BACKSLASH (`"...x\\\\"` = one
    // literal backslash) makes the REAL closing quote look escaped, so the
    // scanner stays "inside the string" past the boundary and never strips
    // the trailing `# comment`. Distinct from cohort 20's channel: there the
    // junk tokens are explicit text on the line; here the log text is a
    // lawful TOML comment a correct scanner would remove — the fabrication
    // is reached through quote-state desync alone. Refusal side (scan
    // backslash runs, not single chars, in the comment scanner) lives in
    // scripts/run-operation-0xdec25.ts, outside this lane's lease.
    const lines = (mutate?: (l: string) => string) =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "hole witness cohort 34, not hole endorsement"',
        'blind_spot_checked = "comment-scanner quote-state desync probed live on all arms"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ]
        .map(mutate ?? ((l) => l))
        .join("\n");

    // (1) ARRAY FABRICATION ARM: `...ts\\"]` (escaped backslash before the
    // real closer) + an honest trailing comment. Observed post-state (real
    // parser, this session): ok=true with the real entry corrupted to carry
    // the raw backslashes and FIVE fabricated entries from the comment text.
    // A mutant that stops the array at `]`, or strips the comment despite the
    // desync, flips this pin red by design.
    const fabricating = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) =>
          l.startsWith("leased_paths")
            ? 'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts\\\\"] # honest tail comment'
            : l
        ) +
        "\n```"
    );
    expect(fabricating.ok).toBe(true);
    expect(fabricating.leased_paths).toEqual([
      "test/operation-0xdec25-cybernetics.test.ts\\\\",
      "]",
      "#",
      "honest",
      "tail",
      "comment"
    ]);

    // (2) SCALAR POLLUTION ARM: same desync on a scalar identity — the value
    // keeps its own quote marks and the entire comment verbatim; the field is
    // polluted yet the receipt admits NICE_SEAL. Exact equality, no loosening:
    // a stub parser cannot synthesize this byte shape.
    const polluted = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) =>
          l.startsWith("homomorphic_invariant")
            ? 'homomorphic_invariant = "ends with one backslash\\\\" # the night seal note'
            : l
        ) +
        "\n```"
    );
    expect(polluted.ok).toBe(true);
    expect(polluted.homomorphic_invariant).toBe('"ends with one backslash\\\\" # the night seal note');

    // (3) TRUTH TWIN (minimal pair): the identical comment after a NORMAL
    // closer strips correctly — one clean entry. (1) and (3) differ only in
    // the trailing escaped backslash, so the desync is the sole cause; a
    // mutant that "fixes" fabrication by dropping comments unconditionally
    // breaks the in-quote verbatim law (cohort 23) instead of this hole.
    const truthful = parseAgentTomlReceipt(
      "```toml\n" +
        lines((l) =>
          l.startsWith("leased_paths")
            ? 'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"] # honest tail comment'
            : l
        ) +
        "\n```"
    );
    expect(truthful.ok).toBe(true);
    expect(truthful.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // (4) TWO-PASS NIGHT-SEAL CONSEQUENCE + NEGATIVE CONTROL: the desynced
    // receipt is a clean arm of the stopping criterion — a Krampus court with
    // one member's claim corrupted through this seam still seals the night
    // (the criterion reads ok/gift_status only; claim-integrity blindness is
    // cohort 28's witnessed trust boundary, pinned here through the desync
    // channel). Flipping one verdict refuses the seal — the arm is
    // load-bearing, not vacuous.
    const krampusDesync = (id: string, nice: boolean) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            id === "A18"
              ? 'leased_paths = ["out/operation-0xdec25/audit.md\\\\"] # corrupted claim channel'
              : "leased_paths = []",
            'homomorphic_invariant = "desync night-seal witness"',
            'blind_spot_checked = "criterion blindness through the desync channel"',
            "verification_cmd_rc = 0",
            `gift_status = "${nice ? "NICE_SEAL" : "COAL_REFUSAL"}"`
          ].join("\n") +
          "\n```"
      );
    const corruptedCourt = ["A18", "A19", "A20"].map((id) => krampusDesync(id, true));
    expect(corruptedCourt.every((r) => r.ok && r.gift_status === "NICE_SEAL")).toBe(true);
    expect(
      evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, corruptedCourt, [])
    ).toBe(true);
    const oneRefuses = ["A18", "A19", "A20"].map((id) => krampusDesync(id, id !== "A19"));
    expect(oneRefuses.some((r) => !r.ok)).toBe(true);
    expect(evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, oneRefuses, [])).toBe(
      false
    );
  });

  test("admission boundary comment-only qualification battery, cohort 35 (A16 crash-sled, probed live 2026-12-09): a fenced block whose ONLY lane_id/gift_status traces are '#' comments qualifies through the raw-text filter and refuses at the kv gate — and that comment-only ghost takes the last-wins slot, demoting an honest NICE verdict to a missing-key refusal and laundering an honest COAL's diagnostic; in-block comment hygiene stays truthful, refusal sides live outside this lane's lease", () => {
    // Live-probed against the real parser 2026-12-09 (direct bun execution over
    // scripts/run-operation-0xdec25.ts) — no expectation below is asserted from
    // reading alone. Cohort 15 witnessed the array-element smuggler channel
    // (qualification text hidden inside a lease claim); cohort 23 witnessed
    // comment hygiene INSIDE one honest block. This cohort closes the adjacent
    // seam neither can reach: block qualification runs over RAW BLOCK TEXT
    // while the kv map strips comments — so a block whose lane_id and
    // gift_status exist ONLY on '#' comment lines passes the candidate filter
    // and lands in the last-wins slot. Refusal-side ownership unchanged: the
    // qualification/kv divergence lives in
    // scripts/run-operation-0xdec25.ts (NOT the A16 test lease); when that
    // lane closes the seam, the pins flip red as the conscious tripwire edit.
    const honestNiceBlock =
      "```toml\n" +
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "comment-qualification witness cohort 35"',
        'blind_spot_checked = "comment-only blocks, eviction, laundering probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].join("\n") +
      "\n```";
    const honestCoalBlock =
      "```toml\n" +
      [
        'lane_id = "A16"',
        "leased_paths = []",
        'homomorphic_invariant = "honest coal for the laundering minimal pair"',
        'blind_spot_checked = "diagnostic survives honest transport"',
        "verification_cmd_rc = 3",
        'gift_status = "COAL_REFUSAL"'
      ].join("\n") +
      "\n```";
    // The ghost: zero real kv keys — both qualification keys exist only as
    // comments. Raw-text qualification cannot see the '#'; the kv map can see
    // nothing else.
    const commentOnlyGhost =
      "```toml\n" +
      ["# lane_id = \"GHOST\"", "# gift_status = \"NICE_SEAL\""].join("\n") +
      "\n```";

    // (1) QUALIFICATION/KV DIVERGENCE: the ghost qualifies (raw text says
    // lane_id and gift_status exist) yet its kv map is empty, so admission
    // fails closed at the required-key gate naming lane_id and reporting the
    // UNKNOWN identity — a comment is never an admission.
    const ghostAlone = parseAgentTomlReceipt(commentOnlyGhost);
    expect(ghostAlone.ok).toBe(false);
    expect(ghostAlone.gift_status).toBe("COAL_REFUSAL");
    expect(ghostAlone.reason).toBe("missing required TOML receipt key: lane_id");
    expect(ghostAlone.lane_id).toBe("UNKNOWN");
    expect(ghostAlone.verification_cmd_rc).toBe(1);

    // (2) VERDICT EVICTION: last-wins lands on the ghost, so a trailing
    // comment-only block DEMOTES an honest NICE_SEAL to a missing-key refusal.
    // The fail-closed direction is preserved (comment noise never fabricates
    // an admission), but a clean verdict is fabricatable as dirty by pure
    // comment noise appended after the receipt.
    const evictedNice = parseAgentTomlReceipt(`${honestNiceBlock}\n${commentOnlyGhost}`);
    expect(evictedNice.ok).toBe(false);
    expect(evictedNice.gift_status).toBe("COAL_REFUSAL");
    expect(evictedNice.reason).toBe("missing required TOML receipt key: lane_id");

    // (3) DIAGNOSTIC LAUNDERING (minimal pair against the honest COAL): an
    // honest COAL_REFUSAL rc=3 alone reports the truthful reason channel; the
    // same COAL followed by the ghost reports parser noise instead — the
    // algedonic reason text that mapFailuresToPhaseBLanes routes repair work
    // by is replaced by 'missing required TOML receipt key: lane_id' with rc
    // folded to 1. Still refused (never laundered INTO an admission), but the
    // operator-visible diagnostic is fabricatable by comment noise.
    const honestCoal = parseAgentTomlReceipt(honestCoalBlock);
    expect(honestCoal.ok).toBe(false);
    expect(honestCoal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=3");
    expect(honestCoal.verification_cmd_rc).toBe(3);
    const launderedCoal = parseAgentTomlReceipt(`${honestCoalBlock}\n${commentOnlyGhost}`);
    expect(launderedCoal.ok).toBe(false);
    expect(launderedCoal.gift_status).toBe("COAL_REFUSAL");
    expect(launderedCoal.reason).toBe("missing required TOML receipt key: lane_id");
    expect(launderedCoal.verification_cmd_rc).toBe(1);

    // (4) RESCUE DIRECTION: the ghost cannot poison a LATER lawful receipt —
    // last-wins resolves onto the honest block and admission is untouched.
    const rescuedNice = parseAgentTomlReceipt(`${commentOnlyGhost}\n${honestNiceBlock}`);
    expect(rescuedNice.ok).toBe(true);
    expect(rescuedNice.gift_status).toBe("NICE_SEAL");
    expect(rescuedNice.verification_cmd_rc).toBe(0);
    expect(rescuedNice.lane_id).toBe("A16");

    // (5) IN-BLOCK HYGIENE CONTRAST (isolates the seam to the cross-block
    // last-wins channel, not comment stripping itself): a trailing comment on
    // the real gift_status line strips truthfully, and a commented COAL echo
    // line appended after the real key inside the same block stays honest —
    // the kv comment-stripper is exactly as truthful as cohorts 23/34 pinned.
    const trailingCommentGift = parseAgentTomlReceipt(
      honestNiceBlock.replace(
        'gift_status = "NICE_SEAL"',
        'gift_status = "NICE_SEAL" # honest verdict'
      )
    );
    expect(trailingCommentGift.ok).toBe(true);
    expect(trailingCommentGift.lane_id).toBe("A16");
    const commentedEcho = parseAgentTomlReceipt(
      `${honestNiceBlock}\n# gift_status = "COAL_REFUSAL"`
    );
    expect(commentedEcho.ok).toBe(true);
    expect(commentedEcho.gift_status).toBe("NICE_SEAL");

    // (6) TWO-PASS NIGHT CONSEQUENCE + NEGATIVE CONTROL: a Krampus court whose
    // A18 log carries the ghost comment block after an honest receipt parses
    // (through the REAL parser) into a missing-key COAL, and the stopping
    // criterion refuses the seal — comment noise alone flips a clean wave
    // dirty through the last-wins channel. Removing the ghost seals the night
    // over the identical court: the veto arm is load-bearing, not vacuous.
    const krampusNice = (id: string) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            "leased_paths = []",
            'homomorphic_invariant = "cohort 35 night-seal control"',
            'blind_spot_checked = "comment ghost eviction at the criterion surface"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    const poisonedA18 = parseAgentTomlReceipt(honestKrampusA18WithGhostTail());
    const cleanCourt = [krampusNice("A18"), krampusNice("A19"), krampusNice("A20")];
    expect(cleanCourt.every((r) => r.ok && r.gift_status === "NICE_SEAL")).toBe(true);
    expect(
      evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, cleanCourt, [])
    ).toBe(true);
    expect(poisonedA18.ok).toBe(false);
    expect(poisonedA18.reason).toBe("missing required TOML receipt key: lane_id");
    const poisonedCourt = [poisonedA18, krampusNice("A19"), krampusNice("A20")];
    expect(
      evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, poisonedCourt, [])
    ).toBe(false);
  });

  test("A20 ledger-signature battery, cohort 36 (A16 repair ticket, probed live 2026-12-09): the sovereign ledger's dominant coal row — gift_status=COAL_REFUSAL over a PASSING verification_cmd_rc=0 — parses fail-closed with its reason byte-exact and its gift_status unfolded, an ok receipt carries NO reason key (nice ledger rows stay diagnostic-free), the composed reason is discriminated from the canned malformed channel with its rc half live-interpolated, and the observed wave-0..5 standing (all three skeptic coal rows, rc=0) keeps the Two-Pass night dirty while the byte-twin NICE trio seals it", () => {
    // Repair ticket (prior wave): `A20: gift_status=COAL_REFUSAL
    // verification_cmd_rc=0` — the reason string repeated verbatim on the
    // A18/A20 rows of out/operation-0xdec25/sovereign-ledger.json in every
    // wave. Producer: the ok conjunction in parseAgentTomlReceipt
    // (scripts/run-operation-0xdec25.ts — ok = NICE_SEAL && rc === 0;
    // reason spread only on !ok). coalZeroRc (receipt parsing battery) pins
    // ok=false and the reported rc for this shape; the 1485 twin pins the
    // composed reason for the FOLD direction (NICE_SEAL demoted by a bad
    // rc). The REFUSAL direction — every field lawful, rc=0, gift_status
    // alone refusing — had no byte pin on its reason, no reason-absence pin
    // on ok rows, and no behavioral witness of the exact ledger standing
    // through the Two-Pass criterion. Probed live with bun against the real
    // parser before pinning — no expectation below is asserted from reading
    // alone. This pin does NOT read the ledger artifact (the coordinator
    // rewrites it each run); it pins the parser law the ledger projects.
    const skepticReceipt = (gift: string, rc = "0") =>
      "```toml\n" +
      [
        'lane_id = "A20"',
        'agent_type = "skeptic"',
        "leased_paths = []",
        'homomorphic_invariant = "recomputed fixed-point digests against current workflow bytes"',
        'blind_spot_checked = "did not trust recorded receipts; flip mutation proved causal attribution"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${gift}"`
      ].join("\n") +
      "\n```";

    // The A20 row itself: refusal keeps BOTH the parsed rc (0 — not the
    // synthetic 1 that missing/malformed refusals carry) and the refusal
    // verdict, gift_status is reported UNfolded, and the reason composes
    // both parsed fields byte-exactly — the exact string the ledger
    // repeats on every skeptic coal row.
    const a20Coal = parseAgentTomlReceipt(skepticReceipt("COAL_REFUSAL"));
    expect(a20Coal.ok).toBe(false);
    expect(a20Coal.gift_status).toBe("COAL_REFUSAL");
    expect(a20Coal.verification_cmd_rc).toBe(0);
    expect(a20Coal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");
    expect(a20Coal.lane_id).toBe("A20");
    expect(a20Coal.agent_type).toBe("skeptic");
    expect(a20Coal.leased_paths).toEqual([]);

    // Ledger's nice-row half: the byte-twin NICE receipt admits with NO
    // reason key at all — the reason spread is !ok-only, so a regression
    // that decorates ok receipts fabricates a coal diagnostic on every
    // nice ledger row.
    const a20Nice = parseAgentTomlReceipt(skepticReceipt("NICE_SEAL"));
    expect(a20Nice.ok).toBe(true);
    expect(a20Nice.reason).toBeUndefined();
    expect(a20Nice.gift_status).toBe("NICE_SEAL");
    expect(a20Nice.verification_cmd_rc).toBe(0);

    // Channel discrimination: a malformed gift_status literal over the SAME
    // rc=0 refuses through the canned malformed channel, never the composed
    // string — the composed reason is attributable to the ok conjunction
    // (all fields lawful, gift_status alone refusing), not to field
    // qualification.
    const bogusGiftRc0 = parseAgentTomlReceipt(
      skepticReceipt("COAL_REFUSAL").replace('gift_status = "COAL_REFUSAL"', 'gift_status = "COAL"')
    );
    expect(bogusGiftRc0.ok).toBe(false);
    expect(bogusGiftRc0.reason).toBe("malformed TOML receipt field values");

    // Interpolation is live in the rc half: rc=1 flips the tail byte — a
    // reason constant frozen at rc=0 would still pass the byte pin above
    // and fail this twin.
    const a20CoalRc1 = parseAgentTomlReceipt(skepticReceipt("COAL_REFUSAL", "1"));
    expect(a20CoalRc1.ok).toBe(false);
    expect(a20CoalRc1.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=1");

    // Two-Pass consequence, observed standing: every wave ran dirty to the
    // MAX_WAVES cap with the krampus trio ALL in this exact coal shape
    // (COAL_REFUSAL, rc=0). The real-parsed trio must keep the night dirty,
    // ONE A20-shaped coal among two NICEs must still kill it (universal
    // quantifier over parsed receipts — the hand-built lyingReceipt twin
    // lives in the exactly-3 test), and the byte-twin NICE trio must seal
    // it — these pins carry bits in both directions.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const standingReceipt = (gift: string, id: string) =>
      parseAgentTomlReceipt(
        skepticReceipt(gift).replace('lane_id = "A20"', `lane_id = "${id}"`)
      );
    const observedStanding = ["A18", "A19", "A20"].map((id) =>
      standingReceipt("COAL_REFUSAL", id)
    );
    expect(observedStanding.every((r) => !r.ok && r.gift_status === "COAL_REFUSAL")).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, observedStanding, [])).toBe(false);
    const onePoisoned = [
      observedStanding[0]!,
      standingReceipt("NICE_SEAL", "A19"),
      standingReceipt("NICE_SEAL", "A20")
    ];
    expect(evaluateSilentNightClean(cleanPhaseC, onePoisoned, [])).toBe(false);
    const sealedTwin = ["A18", "A19", "A20"].map((id) => standingReceipt("NICE_SEAL", id));
    expect(sealedTwin.every((r) => r.ok && r.gift_status === "NICE_SEAL")).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, sealedTwin, [])).toBe(true);
  });

  test("admission boundary decimal-float rc battery, cohort 37 (A16 crash-sled, probed live 2026-12-10): fraction-bearing rc forms refuse through the canned malformed channel while parseInt keeps folding them — fold-to-zero floats (0.0, 0.9, +0.0) never launder into a passing rc=0 admission, the truncated fold stays lossy-honest (1.5 reports 1, the finite-fold branch, never the synthetic NaN fallback), the refusal payload overwrites a claimed NICE_SEAL verdict with COAL_REFUSAL fail-closed, the byte-twin strict-integer block admits so the rc value form alone is the discriminator, and a float-form member of the Krampus trio keeps the Two-Pass night dirty while the byte-twin trio seals it", () => {
    // Prior-wave audit gap (A16, 2026-12-10): cohort 28 pins the octal and
    // exponent fold channels, cohort 10 pins the IEEE signed-zero boundary,
    // but the plain decimal-float family — a fraction-bearing literal whose
    // parseInt fold lands on a PASSING rc=0 — carried no cohort. The
    // laundering vector: a loosened admission regex would admit every
    // receipt below as rc=0 because parseInt folds 0.0 and 0.9 both to 0.
    // Every pin below was probed live with bun against the real parser and
    // the real criterion before landing.
    const floatReceipt = (rc: string, gift = "NICE_SEAL", lane = "A05") =>
      "```toml\n" +
      [
        `lane_id = "${lane}"`,
        "leased_paths = []",
        'homomorphic_invariant = "cohort 37 decimal-float rc probe"',
        'blind_spot_checked = "float fold reaching a passing rc=0 admission"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${gift}"`
      ].join("\n") +
      "\n```";

    // Fold-to-zero family: refusal through the canned malformed channel,
    // finite fold kept (rc=0 — NOT the synthetic-1 NaN fallback), claimed
    // verdict overwritten fail-closed.
    for (const form of ["0.0", "0.9", "+0.0"]) {
      const folded = parseAgentTomlReceipt(floatReceipt(form));
      expect(folded.ok).toBe(false);
      expect(folded.reason).toBe("malformed TOML receipt field values");
      expect(folded.verification_cmd_rc).toBe(0);
      expect(folded.gift_status).toBe("COAL_REFUSAL");
    }

    // Truncated fold: 1.5 reports 1 — the finite-fold branch, lossy but
    // honest, on a family the octal/exponent cohort does not carry.
    const truncated = parseAgentTomlReceipt(floatReceipt("1.5"));
    expect(truncated.ok).toBe(false);
    expect(truncated.verification_cmd_rc).toBe(1);
    expect(truncated.reason).toBe("malformed TOML receipt field values");

    // Byte-twin discrimination: the IDENTICAL block with the strict integer
    // admits — the rc value FORM alone is the discriminator, not the block
    // shape, the lane, or any other field; the ok row stays reason-free.
    const strictTwin = parseAgentTomlReceipt(floatReceipt("0"));
    expect(strictTwin.ok).toBe(true);
    expect(strictTwin.verification_cmd_rc).toBe(0);
    expect(strictTwin.gift_status).toBe("NICE_SEAL");
    expect(strictTwin.reason).toBeUndefined();

    // The refusal is value-form-conditional, not verdict-conditional: a
    // COAL claim over the same float form refuses identically.
    const coalFloat = parseAgentTomlReceipt(floatReceipt("0.0", "COAL_REFUSAL", "A18"));
    expect(coalFloat.ok).toBe(false);
    expect(coalFloat.reason).toBe("malformed TOML receipt field values");
    expect(coalFloat.gift_status).toBe("COAL_REFUSAL");

    // Two-Pass consequence: a Krampus trio carrying ONE float-form member
    // keeps the night dirty (its refusal payload carries COAL_REFUSAL,
    // which is exactly what the gate re-checks), while the byte-twin strict
    // trio seals it — the criterion consumes the parser's fail-closed
    // verdict, never its own guess about the rc.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const krampus = (rc: string, lane: string) =>
      parseAgentTomlReceipt(floatReceipt(rc, "NICE_SEAL", lane));
    expect(
      evaluateSilentNightClean(cleanPhaseC, [krampus("0.0", "A18"), krampus("0", "A19"), krampus("0", "A20")], [])
    ).toBe(false);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [krampus("0", "A18"), krampus("0", "A19"), krampus("0", "A20")], [])
    ).toBe(true);
  });

  test("admission surface optional-channel fabrication battery, cohort 38 (A16 crash-sled, probed live 2026-12-10): an agent_type carrying any fabricated value — quoted fake, bare token, integer literal — admits verbatim because the parser's only strict gate is the rc literal (HOLE 36, refusal side outside this lane's lease), a bare-scalar leased_paths folds into a real array claim and a quoted-empty scalar folds to a zero-claim admission (HOLE 37, refusal side outside this lane's lease), the byte-twins prove value-form blindness in both directions, and the fabricated channels stay invisible at the Two-Pass halt — the criterion re-checks gift_status, never agent_type or claim form", () => {
    // Probed live against parseAgentTomlReceipt before pinning. The strict
    // dec_int gate (cohort 13/28/37) guards ONLY verification_cmd_rc; the
    // identity/claim channels trust their raw text.
    const receipt = (over: Record<string, string>): string => {
      const base: Record<string, string> = {
        lane_id: '"A07"',
        agent_type: '"test-author"',
        leased_paths: '["src/ocel-tap.ts"]',
        homomorphic_invariant: '"rho<0.5"',
        blind_spot_checked: "cohort 38 optional-channel fabrication",
        verification_cmd_rc: "0",
        gift_status: '"NICE_SEAL"'
      };
      const merged = { ...base, ...over };
      const body = Object.entries(merged)
        .map(([k, v]) => `${k} = ${v}`)
        .join("\n");
      return "```toml\n" + body + "\n```";
    };

    // HOLE 36 (fabricated agent_type): every value form admits ok=true and the
    // fabricated type is carried verbatim into the receipt payload — a lane
    // can claim any agentType without ever having held it. The refusal side
    // (validate the claimed type against ALLOWED_AGENT_TYPES at the parse
    // surface) lives in the criterion module, outside this lane's lease.
    const fakeQuoted = parseAgentTomlReceipt(receipt({ agent_type: '"not-a-real-type"' }));
    expect(fakeQuoted.ok).toBe(true);
    expect(fakeQuoted.gift_status).toBe("NICE_SEAL");
    expect(fakeQuoted.agent_type).toBe("not-a-real-type");
    expect(fakeQuoted.reason).toBeUndefined();

    const bareToken = parseAgentTomlReceipt(receipt({ agent_type: "test-author" }));
    expect(bareToken.ok).toBe(true);
    expect(bareToken.agent_type).toBe("test-author");

    const integerLiteral = parseAgentTomlReceipt(receipt({ agent_type: "123" }));
    expect(integerLiteral.ok).toBe(true);
    expect(integerLiteral.agent_type).toBe("123");

    // Form-blindness in the LAWFUL direction: every shipped roster type admits
    // identically through the same channel — the parser never discriminates on
    // the type value at all, which is exactly the hole: no gate, lawful or not.
    for (const lawfulType of ALLOWED_AGENT_TYPES) {
      const lawful = parseAgentTomlReceipt(receipt({ agent_type: `"${lawfulType}"` }));
      expect(lawful.ok).toBe(true);
      expect(lawful.agent_type).toBe(lawfulType);
    }

    // HOLE 37 (scalar lease-claim fold): a bracket-less scalar path is
    // malformed TOML for a string array, yet the array channel's token regex
    // folds it into a real one-element claim that the downstream overlap scan
    // would enforce as if it had been a lawful array. The quoted-empty scalar
    // folds the opposite way — into a zero-claim admission indistinguishable
    // from a Krampus's lawful empty claim (the cohort 32 hole, reached by a
    // new transport). Refusal side (require the bracket form) outside lease.
    const bareScalar = parseAgentTomlReceipt(receipt({ leased_paths: "src/ocel-tap.ts" }));
    expect(bareScalar.ok).toBe(true);
    expect(bareScalar.gift_status).toBe("NICE_SEAL");
    expect(bareScalar.leased_paths).toEqual(["src/ocel-tap.ts"]);

    const multiTokenScalar = parseAgentTomlReceipt(
      receipt({ leased_paths: "src/ocel-tap.ts src/gall-work.ts" })
    );
    expect(multiTokenScalar.ok).toBe(true);
    expect(multiTokenScalar.leased_paths).toEqual(["src/ocel-tap.ts", "src/gall-work.ts"]);

    const quotedEmpty = parseAgentTomlReceipt(receipt({ leased_paths: '""' }));
    expect(quotedEmpty.ok).toBe(true);
    expect(quotedEmpty.leased_paths).toEqual([]);

    // Byte-twin discrimination: the IDENTICAL block with the bracket form
    // admits with the identical payload — the claim FORM is not a
    // discriminator at this surface, only the folded content is visible.
    const bracketTwin = parseAgentTomlReceipt(receipt({}));
    expect(bracketTwin.ok).toBe(true);
    expect(bracketTwin.leased_paths).toEqual(["src/ocel-tap.ts"]);
    expect(bracketTwin.agent_type).toBe("test-author");

    // Sign-zero completion of the rc sign family: "-0" admits (pinned cohort
    // sign boundary), "+007"/"007" refuse (leading-zero law), and now "+0"
    // admits as the sign-lawful zero while its zero-count neighbors "+00"/"00"
    // refuse malformed — the strict gate counts zeros, never signs.
    expect(parseAgentTomlReceipt(receipt({ verification_cmd_rc: "+0" })).ok).toBe(true);
    expect(parseAgentTomlReceipt(receipt({ verification_cmd_rc: "+0" })).verification_cmd_rc).toBe(0);
    for (const zeroCountForm of ["+00", "00"]) {
      const refused = parseAgentTomlReceipt(receipt({ verification_cmd_rc: zeroCountForm }));
      expect(refused.ok).toBe(false);
      expect(refused.reason).toBe("malformed TOML receipt field values");
      expect(refused.gift_status).toBe("COAL_REFUSAL");
    }

    // Two-Pass consequence: fabricated channels are invisible at the halt —
    // a Krampus trio whose members carry fabricated types and scalar-folded
    // claims seals the night EXACTLY like the lawful byte-twin trio, because
    // evaluateSilentNightClean re-checks ok/gift_status and never agent_type
    // or claim form. Identity fabrication crosses the stopping criterion
    // undetected (refusal side outside this lane's lease).
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const fabricated = (lane: string, over: Record<string, string>) =>
      parseAgentTomlReceipt(receipt({ lane_id: `"${lane}"`, ...over }));
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [
          fabricated("A18", { agent_type: '"not-a-real-type"', leased_paths: "src/ocel-tap.ts" }),
          fabricated("A19", { agent_type: "test-author" }),
          fabricated("A20", { agent_type: "123", leased_paths: '""' })
        ],
        []
      )
    ).toBe(true);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [
          fabricated("A18", { agent_type: '"test-author"', leased_paths: '["src/ocel-tap.ts"]' }),
          fabricated("A19", { agent_type: '"test-author"', leased_paths: '["src/gall-work.ts"]' }),
          fabricated("A20", { agent_type: '"test-author"', leased_paths: '["src/compliance/redactor.ts"]' })
        ],
        []
      )
    ).toBe(true);
  });

  test("crash-sled rc physics battery, cohort 39 (A16 crash-sled, probed live 2026-12-10): a verifier killed by signal — 137 SIGKILL, 139 SIGSEGV, 143 SIGTERM — is a LAWFUL strict integer, so a NICE_SEAL receipt carrying it refuses through the composed-reason channel (never the canned malformed channel, never the NaN fallback) with the crash code reported byte-exact and losslessly into the repair-ticket/ledger channel, the byte-twin rc=0 block admits so the rc VALUE alone discriminates, and a crash-coded Krampus member keeps the Two-Pass night dirty while the byte-twin trio seals it", () => {
    // Last unpinned input class on the composed channel: every refusal-side
    // rc family already carries a pin (floats cohort 37, negatives at the
    // -1 twin, sign boundary -0, 2^53 cohort 17, radix literals cohorts
    // 28/1601, underscores cohort 13, padded/whitespace cohort 11, empty
    // cohort 20) — but plain large positive integers, the actual physics of
    // a crash-sled verifier (bun test OOM-killed = 137, segfault = 139,
    // SIGTERM = 143), had none. The composed reason is what
    // mapFailuresToPhaseBLanes embeds into the next wave's PRIOR WAVE REPAIR
    // TICKET and what sovereign-ledger.md projects per row: a lossy fold or
    // NaN fallback here would corrupt the repair ticket the way the A18
    // coal row (cohort 36) exposed the composed channel for rc=0. Probed
    // live with bun against the real parser and criterion before pinning.
    const sledReceipt = (rc: string, gift = "NICE_SEAL") =>
      "```toml\n" +
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "crash-code rides the composed channel losslessly"',
        'blind_spot_checked = "signal-death rc family un-pinned as of cohort 38"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${gift}"`
      ].join("\n") +
      "\n```";

    const crashCodes = ["137", "139", "143"];
    for (const rc of crashCodes) {
      const r = parseAgentTomlReceipt(sledReceipt(rc));
      // Refused — a nonzero rc can never fold to ok, whatever its magnitude.
      expect(r.ok).toBe(false);
      // COMPOSED channel, not the canned malformed channel: the reason
      // interpolates the live gift and rc halves byte-exact.
      expect(r.gift_status).toBe("COAL_REFUSAL");
      expect(r.reason).toBe(`gift_status=NICE_SEAL verification_cmd_rc=${rc}`);
      // The crash code itself survives losslessly — the repair ticket and
      // ledger row must name the exact signal death, never a fold.
      expect(r.verification_cmd_rc).toBe(Number(rc));
    }

    // Byte-twin: only the rc value separates admission from refusal — the
    // crash-family refusal is value-driven, not form-driven.
    const twin = parseAgentTomlReceipt(sledReceipt("0"));
    expect(twin.ok).toBe(true);
    expect(twin.gift_status).toBe("NICE_SEAL");
    expect(twin.reason).toBeUndefined();

    // Two-Pass consequence: a crash-coded NICE_SEAL claim inside the
    // Krampus triple keeps the night dirty (ok=false arm), and the
    // byte-twin trio of the same byte shape minus the rc digit seals it.
    const twinTrio = ["A18", "A19", "A20"].map((id) =>
      parseAgentTomlReceipt(sledReceipt("0").replace('lane_id = "A16"', `lane_id = "${id}"`))
    );
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true } as const;
    expect(evaluateSilentNightClean(cleanPhaseC, twinTrio, [])).toBe(true);
    const crashTrio = twinTrio.map((receipt, i) =>
      i === 0
        ? parseAgentTomlReceipt(
            sledReceipt("137").replace('lane_id = "A16"', 'lane_id = "A18"')
          )
        : receipt
    );
    expect(crashTrio[0]!.verification_cmd_rc).toBe(137);
    expect(evaluateSilentNightClean(cleanPhaseC, crashTrio, [])).toBe(false);
  });

  test("A18 repair-ticket producer weld, cohort 40 (A16 crash-sled, probed live 2026-12-10): the Krampus-COAL routing arm of the repair router — the exact producer of this lane's own dispatch ticket 'A18: gift_status=COAL_REFUSAL verification_cmd_rc=0' — composes that line byte-exact from the parsed reason, a Krampus-only dirty wave over a clean fleet drains the line verbatim into the pinned fallback quadruple, the full three-coal skeptic standing joins all three tickets, a Phase C tail naming a real A16 lease routes tail+coal merged to exactly that lane with the fallback suppressed, the coal filter keeps its ok-or-verdict disjunction against a lying receipt object while the reason-precedence twin names the bare verdict when the reason key is absent, and a fully clean wave mints no repair ticket at all", () => {
    // mapFailuresToPhaseBLanes (scripts/run-operation-0xdec25.ts) has a
    // THIRD arm the seeding witness (7305) never drove: krampusCoals — the
    // Krampus triple's coal receipts composed into the routing text as
    // `${id}: ${r.reason ?? r.gift_status}`. That composed string IS the
    // PRIOR WAVE REPAIR TICKET line this lane received verbatim on
    // 2026-12-10, delivered through the fallback quadruple because a
    // composed krampus reason names no Phase B id or lease. Every witness
    // call of the homomorphic mirror passed the default krampusCoals="" —
    // the producer of the A18 coal row's repair ticket carried zero
    // falsifiers. Probed live with bun against the real parser before
    // pinning; no expectation below is asserted from reading alone.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // --- Premise: the krampus arm still composes id + reason verbatim ---
    const krampusArmPin =
      /const krampusCoals = Object\.entries\(krampusReceipts\)\s*\n\s*\.filter\(\(\[, r\]\) => !r\.ok \|\| r\.gift_status !== "NICE_SEAL"\)\s*\n\s*\.map\(\(\[id, r\]\) => `\$\{id\}: \$\{r\.reason \?\? r\.gift_status\}`\)/;
    expect(scriptSource).toMatch(krampusArmPin);
    // Mutation-checked: a filter collapsing to !r.ok alone (losing the
    // verdict disjunction) or a composition losing the id prefix must
    // break the pin, or the pin is decorative.
    expect(
      krampusArmPin.test(scriptSource.replace('!r.ok || r.gift_status !== "NICE_SEAL"', "!r.ok"))
    ).toBe(false);
    expect(
      krampusArmPin.test(
        scriptSource.replace("`${id}: ${r.reason ?? r.gift_status}`", "r.reason ?? r.gift_status")
      )
    ).toBe(false);

    // --- Real parsed receipt stock (zero constructed-receipt shortcuts
    // outside the deliberate tamper twin below) ---
    const krampusReceipt = (id: string, gift: string) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 40 krampus-routing probe"',
            'blind_spot_checked = "the repair-ticket producer itself stays audible"',
            "verification_cmd_rc = 0",
            `gift_status = "${gift}"`
          ].join("\n") +
          "\n```"
      );
    // Homomorphic mirror of mapFailuresToPhaseBLanes, krampus arm included
    // (source order: coals composed from the triple BEFORE routing).
    const routeKrampus = (
      phaseBReceipts: Record<string, AgentTomlReceipt>,
      phaseCTail: string,
      krampusReceipts: Record<string, AgentTomlReceipt>
    ): Record<string, string> => {
      const diagnostics: Record<string, string> = {};
      const failedPhaseCText = phaseCTail;
      const krampusCoals = Object.entries(krampusReceipts)
        .filter(([, r]) => !r.ok || r.gift_status !== "NICE_SEAL")
        .map(([id, r]) => `${id}: ${r.reason ?? r.gift_status}`)
        .join("; ");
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
    };

    // (1) TICKET-LINE COMPOSITION: the wave-6 observed standing — A18 coal,
    // A19/A20 sealed — composes EXACTLY the line this lane's dispatch
    // carried. Byte pin in both halves: the id prefix and the parsed
    // reason.
    const a18Coal = krampusReceipt("A18", "COAL_REFUSAL");
    expect(a18Coal.ok).toBe(false);
    expect(a18Coal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");
    const wave6Standing = {
      A18: a18Coal,
      A19: krampusReceipt("A19", "NICE_SEAL"),
      A20: krampusReceipt("A20", "NICE_SEAL")
    };
    const coalLine = Object.entries(wave6Standing)
      .filter(([, r]) => !r.ok || r.gift_status !== "NICE_SEAL")
      .map(([id, r]) => `${id}: ${r.reason ?? r.gift_status}`)
      .join("; ");
    expect(coalLine).toBe("A18: gift_status=COAL_REFUSAL verification_cmd_rc=0");

    // (2) KRAMPUS-ONLY DIRTY WAVE: every Phase B receipt NICE, Phase C
    // tail empty, the only dirt the skeptic's coal — a composed krampus
    // reason names no Phase B id or lease, so routing stays dark and the
    // line drains verbatim into the pinned fallback quadruple. This is
    // the exact production path of this lane's own repair ticket.
    const cleanFleet = Object.fromEntries(
      ["A05", "A07", "A15", "A16", "A17"].map((id) => [id, krampusReceipt(id, "NICE_SEAL")])
    );
    const krampusOnlyDirty = routeKrampus(cleanFleet, "", wave6Standing);
    expect(Object.keys(krampusOnlyDirty).sort()).toEqual(["A07", "A15", "A16", "A17"]);
    for (const id of ["A07", "A15", "A16", "A17"]) {
      expect(krampusOnlyDirty[id]).toBe("A18: gift_status=COAL_REFUSAL verification_cmd_rc=0");
    }

    // (3) FULL SKEPTIC STANDING: all three coal rows (the wave-0..5
    // observed standing) join with '; ' — every ticket line present, none
    // truncated, still attribution-blind (fallback, not routing).
    const fullStanding = routeKrampus(
      cleanFleet,
      "",
      {
        A18: krampusReceipt("A18", "COAL_REFUSAL"),
        A19: krampusReceipt("A19", "COAL_REFUSAL"),
        A20: krampusReceipt("A20", "COAL_REFUSAL")
      }
    );
    const fullCoalLine =
      "A18: gift_status=COAL_REFUSAL verification_cmd_rc=0; " +
      "A19: gift_status=COAL_REFUSAL verification_cmd_rc=0; " +
      "A20: gift_status=COAL_REFUSAL verification_cmd_rc=0";
    expect(Object.keys(fullStanding).sort()).toEqual(["A07", "A15", "A16", "A17"]);
    for (const id of ["A07", "A15", "A16", "A17"]) {
      expect(fullStanding[id]).toBe(fullCoalLine);
    }

    // (4) MIXED ROUTING UNION: the Phase C tail names a REAL A16 lease
    // path (exclusive per the shipped roster) beside the krampus coal —
    // A16 is routed carrying tail+coal merged (tail first), every other
    // lane stays dark, and the fallback is suppressed because diagnostics
    // is non-empty.
    const a16LeaseTail = "[chicago-gate-suite rc=1]\nerror: test/zcode-executor-fixes.test.ts: 1 test failed";
    const mixed = routeKrampus(cleanFleet, a16LeaseTail, wave6Standing);
    expect(Object.keys(mixed)).toEqual(["A16"]);
    expect(mixed["A16"]).toBe(`${a16LeaseTail}\n${coalLine}`);

    // (5) FILTER DISJUNCTION + REASON PRECEDENCE, tamper twin: a lying
    // criterion OBJECT claiming ok=true over a COAL verdict (the parser
    // can never produce this — ok = NICE && rc===0 — so only object-level
    // tampering reaches it) is still caught by the verdict half of the
    // disjunction, and with its reason key absent the composition names
    // the bare verdict literal.
    const lyingObject: AgentTomlReceipt = {
      ok: true,
      lane_id: "A18",
      leased_paths: [],
      homomorphic_invariant: "criterion-object tamper twin",
      blind_spot_checked: "coal filter keeps the verdict disjunction",
      verification_cmd_rc: 0,
      gift_status: "COAL_REFUSAL"
    };
    const tampered = routeKrampus(cleanFleet, "", {
      A18: lyingObject,
      A19: krampusReceipt("A19", "NICE_SEAL"),
      A20: krampusReceipt("A20", "NICE_SEAL")
    });
    expect(Object.keys(tampered).sort()).toEqual(["A07", "A15", "A16", "A17"]);
    for (const id of ["A07", "A15", "A16", "A17"]) {
      expect(tampered[id]).toBe("A18: COAL_REFUSAL");
    }

    // (6) CLEAN WAVE MINTS NO TICKET: clean tail + all-NICE triple keeps
    // the guard false — diagnostics stays EMPTY, not even the fallback. A
    // regression that drops the failedPhaseCText||krampusCoals guard would
    // ticket every clean wave and make the Two-Pass night unreachable.
    const cleanWave = routeKrampus(
      cleanFleet,
      "",
      {
        A18: krampusReceipt("A18", "NICE_SEAL"),
        A19: krampusReceipt("A19", "NICE_SEAL"),
        A20: krampusReceipt("A20", "NICE_SEAL")
      }
    );
    expect(Object.keys(cleanWave)).toEqual([]);
  });

  test("admission boundary verdict-codepoint forgery battery, cohort 41 (A16 crash-sled, probed live 2026-12-10): the verdict channel is CLOSED-WORLD at exact-codepoint granularity — a confusable homoglyph verdict (Cyrillic a, fullwidth N lead), a zero-width-suffixed verdict, and an NBSP-suffixed verdict all refuse through the canned malformed channel with the claimed verdict overwritten fail-closed — while the IDENTITY channel stays open-world for the very same suffixes (the twins admit carrying them verbatim), the byte-twin strict-literal block admits so the codepoint identity alone discriminates, and a homoglyph member of the Krampus trio keeps the Two-Pass night dirty while the byte-twin trio seals it", () => {
    // Prior-wave audit gap (A16, 2026-12-10): cohort 20 pins the
    // quote-form blindness of the exact-literal gate, cohort 4424's twin
    // arms pin VALUE CASING (lowercase and title-case spellings refuse),
    // and cohort 29 pins the identity channel's unicode-blank openness —
    // but no cohort pins the verdict channel against invisible/confusable
    // codepoint forgeries. The laundering vector: any relaxation of the
    // exact-literal comparison (inner trimming after quote-strip, Unicode
    // normalization, confusable folding) would admit a receipt whose
    // verdict was never the lawful literal. Every pin below was probed
    // live with bun against the real parser and the real criterion
    // before landing. Non-ASCII spellings use escapes so this source
    // carries no raw confusable or zero-width character.
    const forgedReceipt = (gift: string, lane = "A05") =>
      "```toml\n" +
      [
        `lane_id = "${lane}"`,
        "leased_paths = []",
        'homomorphic_invariant = "cohort 41 verdict-codepoint probe"',
        'blind_spot_checked = "confusable or invisible suffix reaching a sealed night"',
        "verification_cmd_rc = 0",
        `gift_status = "${gift}"`
      ].join("\n") +
      "\n```";

    // (1) Confusable-homoglyph family: each deviant verdict refuses through
    // the canned malformed channel (never the missing-key channel, never the
    // composed reason channel), the payload verdict is overwritten to the
    // refusal literal, and the lawful rc=0 half is kept (the finite fold).
    const cyrillicA = "NICE_SE\u0430L"; // Cyrillic a replaces the final A
    const fullwidthN = "\uFF2EICE_SEAL"; // fullwidth N as the lead char
    for (const forged of [cyrillicA, fullwidthN]) {
      const refused = parseAgentTomlReceipt(forgedReceipt(forged));
      expect(refused.ok).toBe(false);
      expect(refused.reason).toBe("malformed TOML receipt field values");
      expect(refused.gift_status).toBe("COAL_REFUSAL");
      expect(refused.verification_cmd_rc).toBe(0);
    }

    // (2) Invisible-suffix family: a zero-width space and an NBSP glued
    // inside the quotes both refuse — unquote NEVER trims the inner value,
    // so no whitespace-class repair channel can launder the suffix. This is
    // the verdict-channel mirror of cohort 29's identity-channel pin.
    const zwspSuffix = "NICE_SEAL\u200B";
    const nbspSuffix = "NICE_SEAL\u00A0";
    for (const forged of [zwspSuffix, nbspSuffix]) {
      const refused = parseAgentTomlReceipt(forgedReceipt(forged));
      expect(refused.ok).toBe(false);
      expect(refused.reason).toBe("malformed TOML receipt field values");
      expect(refused.gift_status).toBe("COAL_REFUSAL");
    }

    // (3) Channel-asymmetry twins: the SAME suffixes on the lane identity
    // ADMIT verbatim (the identity channel is open-world — cohort 29's
    // witness), so the discriminator is the channel, not the suffix class.
    for (const suffix of [zwspSuffix.slice(-1), nbspSuffix.slice(-1)]) {
      const twin = parseAgentTomlReceipt(forgedReceipt("NICE_SEAL", `A05${suffix}`));
      expect(twin.ok).toBe(true);
      expect(twin.lane_id.endsWith(suffix)).toBe(true);
    }

    // (4) Byte-twin discrimination: the IDENTICAL block with the lawful
    // literal admits — the verdict CODEPOINT identity alone is the
    // discriminator; the ok row stays reason-free.
    const strictTwin = parseAgentTomlReceipt(forgedReceipt("NICE_SEAL"));
    expect(strictTwin.ok).toBe(true);
    expect(strictTwin.gift_status).toBe("NICE_SEAL");
    expect(strictTwin.reason).toBeUndefined();

    // (5) Two-Pass consequence: a Krampus trio carrying ONE homoglyph
    // member keeps the night dirty (the parser's overwritten refusal
    // verdict is exactly what the gate re-checks), while the byte-twin
    // trio seals it — the criterion consumes the parser's fail-closed
    // verdict, never its own tolerance guess.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const krampus = (gift: string, lane: string) =>
      parseAgentTomlReceipt(forgedReceipt(gift, lane));
    expect(
      evaluateSilentNightClean(cleanPhaseC, [krampus(cyrillicA, "A18"), krampus("NICE_SEAL", "A19"), krampus("NICE_SEAL", "A20")], [])
    ).toBe(false);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [krampus("NICE_SEAL", "A18"), krampus("NICE_SEAL", "A19"), krampus("NICE_SEAL", "A20")], [])
    ).toBe(true);
  });

  test("admission boundary cross-fence fragment-merge battery, cohort 42 (A16 crash-sled, probed live 2026-12-10): a receipt torn across a fence boundary — fenced head carrying the identity/lease half, unfenced tail carrying the verdict half — merges through the fallback kv scanner into ONE qualifying block and admits NICE_SEAL with fields from both fragments (HOLE 38, refusal side outside this lane's lease in extractCandidateTomlBlocks), the byte-twin torn form split by a blank line still refuses as missing-block with lane UNKNOWN so the separator line alone discriminates, a COMPLETE fenced COAL block outranks any unfenced NICE tail by the qualification short-circuit so the laundering direction stays closed, and the Two-Pass night flips polarity on the two fence lines alone — the merged member seals it while its torn twin keeps it dirty", () => {
    // Prior-wave audit gap (A16, 2026-12-10): the torn-unfenced pin (cohort
    // 10's missing-block arm) refuses fragment reassembly when a BLANK line
    // tears the receipt, and cohort 13 pins fenced-over-unfenced dominance —
    // but no cohort pins the seam between them: the fallback kv scanner runs
    // whenever NO fenced block qualifies, and its line filter skips fence
    // delimiters (they match neither the kv regex nor the blank-line flush),
    // so kv lines INSIDE a non-qualifying fenced block merge with kv lines
    // from the unfenced tail into one block. The two halves were never
    // asserted together, exactly the hazard the torn-unfenced refusal names —
    // alive at the fenced/unfenced seam. Every pin below was probed live with
    // bun against the real parser and the real criterion before landing.
    const headLines = [
      'lane_id = "A20"',
      'agent_type = "test-author"',
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]'
    ];
    const tailLines = [
      'homomorphic_invariant = "cross-fence merge probe"',
      'blind_spot_checked = "torn halves reaching a sealed night"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];

    // (1) HOLE 38 witnessed: fenced head (no gift_status, so it never
    // qualifies) + unfenced tail merge into one qualifying block and admit
    // NICE_SEAL — lane, agent_type, and lease claim recovered from the fenced
    // half, verdict fields from the unfenced half. The refusal side (making
    // the fallback skip non-qualifying fenced blocks) lives in
    // extractCandidateTomlBlocks in scripts/run-operation-0xdec25.ts,
    // outside this lane's lease; witnessed here so the hole is load-bearing.
    const merged = parseAgentTomlReceipt(
      "```toml\n" + headLines.join("\n") + "\n```\n" + tailLines.join("\n")
    );
    expect(merged.ok).toBe(true);
    expect(merged.lane_id).toBe("A20");
    expect(merged.agent_type).toBe("test-author");
    expect(merged.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
    expect(merged.verification_cmd_rc).toBe(0);
    expect(merged.gift_status).toBe("NICE_SEAL");

    // (2) Minimal-pair torn twin: the SAME two fragments separated by a
    // blank line (fence lines swapped for "") split at the blank-line flush,
    // BOTH halves unqualify, and the refusal is the missing-BLOCK channel
    // with lane UNKNOWN and the canned rc=1 — never a merged admission. The
    // two fence delimiters are the sole cause of the polarity difference.
    const torn = parseAgentTomlReceipt([...headLines, "", ...tailLines].join("\n"));
    expect(torn.ok).toBe(false);
    expect(torn.lane_id).toBe("UNKNOWN");
    expect(torn.gift_status).toBe("COAL_REFUSAL");
    expect(torn.reason).toBe("missing TOML receipt block with lane_id and gift_status");
    expect(torn.verification_cmd_rc).toBe(1);

    // (3) Laundering direction closed: a COMPLETE qualifying fenced block
    // short-circuits block collection, so a trailing unfenced NICE tail is
    // never scanned — the honest COAL survives with its rc byte-exact and
    // the composed reason (never the canned malformed channel).
    const dominated = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'lane_id = "A19"',
          "leased_paths = []",
          'homomorphic_invariant = "cohort 42 dominance probe"',
          'blind_spot_checked = "unfenced NICE tail behind a complete COAL block"',
          "verification_cmd_rc = 3",
          'gift_status = "COAL_REFUSAL"'
        ].join("\n") +
        "\n```\n" +
        "verification_cmd_rc = 0\n" +
        'gift_status = "NICE_SEAL"'
    );
    expect(dominated.ok).toBe(false);
    expect(dominated.gift_status).toBe("COAL_REFUSAL");
    expect(dominated.verification_cmd_rc).toBe(3);
    expect(dominated.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=3");

    // (4) Two-Pass consequence: the halt gate consumes the folded verdict, so
    // the merge hole is night-visible — a Krampus trio whose third member is
    // the cross-fence MERGE seals the wave, while the byte-twin trio with the
    // TORN member (identical bytes, fence lines swapped for a blank) stays
    // dirty. Phase C and the two honest members are held fixed; the two fence
    // lines alone flip the night.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const honest = (lane: string) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${lane}"`,
            "leased_paths = []",
            'homomorphic_invariant = "cohort 42 night-seal control"',
            'blind_spot_checked = "fixed honest member held constant across twins"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    expect(
      evaluateSilentNightClean(cleanPhaseC, [honest("A18"), honest("A19"), merged], [])
    ).toBe(true);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [honest("A18"), honest("A19"), torn], [])
    ).toBe(false);
  });

  test("admission boundary double-backslash escape-state laundering battery, cohort 43 (A16 crash-sled, probed live 2026-12-11): the kv comment-stripper's string-state guard reads ONE preceding byte, so an escaped closing quote keeps the parser's quote state open past the real end of the value — a laundered trailing comment then survives as VALUE bytes, fabricating bare-token lease claims in the array channel (HOLE 39) and carrying a hidden clause inside the receipt's consequence field (HOLE 40), while the identity channel swallows the real closing quote and admits with backslash-polluted identity; every refusal side lives in the parser grammar (coordinator-owned), so these are witnessed as they stand and flip red when the owning lane tightens the escape guard", () => {
    // Wave-35 repair (A16, coordinator repair ticket, 2026-12-11): wrap
    // accepts base()'s string[] and joins with "\n" — the prior string-only
    // signature coerced the array through JS comma-joining onto ONE line,
    // so the kv scanner never saw the required keys as separate lines and
    // every probe below refused as missing-key (TS2345 x6 + the witnessed
    // ok=false at line 9812). Byte-identical output for string bodies.
    const wrap = (body: string | string[]): string =>
      "```toml\n" + (Array.isArray(body) ? body.join("\n") : body) + "\n```";
    const base = (leaseLine: string, invariantLine: string, laneLine: string): string[] => [
      laneLine,
      leaseLine,
      `homomorphic_invariant = ${invariantLine}`,
      'blind_spot_checked = "escape-state swallow probed live before pinning"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];

    // (1) HOLE 40, identity channel: an escaped closing quote on the lane_id
    // line keeps inDouble TRUE past the value's real end (the guard sees the
    // backslash and skips the toggle), so the quote state never closes — the
    // value itself still unquotes cleanly (first and last bytes are quotes)
    // and the receipt ADMITS with the swallowed-quote tail riding inside the
    // identity. The identity is polluted but the admit is real: pinned
    // byte-exact so a grammar tightening that closes this state leak flips
    // this pin red instead of drifting silently.
    const pollutedIdentity = parseAgentTomlReceipt(
      wrap(base("leased_paths = []", '"cohort 43 identity probe"', 'lane_id = "A16\\\\"'))
    );
    expect(pollutedIdentity.ok).toBe(true);
    expect(pollutedIdentity.gift_status).toBe("NICE_SEAL");
    expect(pollutedIdentity.lane_id).toBe("A16\\\\");
    expect(pollutedIdentity.lane_id === "A16").toBe(false);

    // (2) HOLE 39, lease channel: the SAME state swallow on the leased_paths
    // line means the trailing `# ...` is never recognized as a comment (the
    // stripper believes it is inside a string), so the array grammar then
    // splits the comment bytes into bare-token elements — four lease claims
    // (`]`, `#`, `trailing`, `junk`) manufactured out of a comment that was
    // never meant to be data. A fabricated claim rides into the receipt's
    // lease census.
    const launderedArray = parseAgentTomlReceipt(
      wrap(
        base(
          'leased_paths = ["test/real.ts\\\\"] # trailing junk',
          '"cohort 43 array laundering probe"',
          'lane_id = "A16"'
        )
      )
    );
    expect(launderedArray.ok).toBe(true);
    expect(launderedArray.leased_paths).toEqual([
      "test/real.ts\\\\",
      "]",
      "#",
      "trailing",
      "junk"
    ]);
    expect(launderedArray.leased_paths.length === 1).toBe(false);

    // (3) Anti-vacuity control (both directions): the byte-twin line WITHOUT
    // the double backslash strips the comment cleanly — the discriminator
    // between the two behaviors is the escape-state swallow and nothing else.
    // This control kills the lazy mutants "comment stripping is broken
    // everywhere" (control passes) and "the escape guard does not exist"
    // (probe 2 fabricates). The real path survives verbatim in both.
    const cleanControl = parseAgentTomlReceipt(
      wrap(
        base(
          'leased_paths = ["test/real.ts"] # trailing junk',
          '"cohort 43 control: escape guard absent"',
          'lane_id = "A16"'
        )
      )
    );
    expect(cleanControl.ok).toBe(true);
    expect(cleanControl.leased_paths).toEqual(["test/real.ts"]);

    // (4) HOLE 40, consequence channel: the same swallow on the
    // homomorphic_invariant line carries a hidden clause INSIDE the receipt's
    // consequence field, with the leading quote retained (the value no longer
    // ends in a quote, so unquote cannot strip). The consequence claim a
    // Krampus audit reads is therefore attacker-composable past the intended
    // end of the string.
    const pollutedInvariant = parseAgentTomlReceipt(
      wrap(
        base(
          "leased_paths = []",
          '"real claim\\\\" # hidden clause',
          'lane_id = "A16"'
        )
      )
    );
    expect(pollutedInvariant.ok).toBe(true);
    expect(pollutedInvariant.homomorphic_invariant).toBe('"real claim\\\\" # hidden clause');
    expect(pollutedInvariant.homomorphic_invariant.startsWith('"')).toBe(true);

    // (5) Two-Pass consequence: the halt criterion consumes the folded
    // verdict (`ok && NICE_SEAL`), so it is blind to HOW the verdict was
    // reached — a Krampus trio whose third member carries the laundered
    // array of probe 2 seals the night exactly like a clean trio, while the
    // honest-refusal twin keeps it dirty. The laundering is night-visible:
    // pass 2 re-verifies nothing about the receipt bytes, only their folded
    // verdict (mechanism witness; the verdict-channel twins of cohort 41/42
    // stay the closed-world pins for the verdict itself).
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const trioMember = (lane: string) =>
      parseAgentTomlReceipt(
        wrap(
          base("leased_paths = []", '"cohort 43 night control"', `lane_id = "${lane}"`)
        )
      );
    expect(
      evaluateSilentNightClean(cleanPhaseC, [trioMember("A18"), trioMember("A19"), launderedArray], [])
    ).toBe(true);
    const refusedTwin = parseAgentTomlReceipt(
      wrap(
        base(
          'leased_paths = ["test/real.ts\\\\"] # trailing junk',
          '"cohort 43 night control"',
          'lane_id = "A20"'
        ).map((l) => (l.startsWith("gift_status") ? 'gift_status = "COAL_REFUSAL"' : l))
      )
    );
    expect(refusedTwin.ok).toBe(false);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [trioMember("A18"), trioMember("A19"), refusedTwin], [])
    ).toBe(false);
  });

  test("admission boundary array-grammar tolerance + bare-garbage value-integrity battery, cohort 44 (A16 crash-sled, probed live 2026-12-11): the leased_paths array splitter tolerates a trailing comma and spaced commas — both tolerance forms admit carrying every real claim verbatim, element-preserving — while a whitespace-only array body folds to the zero-claim lease (the array-form twin of cohort 38's quoted-empty scalar, HOLE 37, refusal side outside this lane's lease); on the scalar VALUE side the quote-integrity gate stays strict: bare garbage appended after a closed quoted gift_status refuses fail-closed through the canned malformed channel, the byte-twin without the garbage admits, so the garbage bytes alone discriminate, and a garbage-member of the Krampus trio keeps the Two-Pass night dirty while the byte-twin trio seals it", () => {
    // Audit-gap closure (A16, 2026-12-11): the duplicate-key last-wins law is
    // pinned per-channel (gift_status 1495, rc 1521/4650, lane_id 2283,
    // leased_paths 2165) and cohort 38 witnessed the SCALAR fold forms of the
    // lease channel — but the array SPLITTER's grammar tolerances and the
    // scalar VALUE-side bare-garbage refusal had zero pins. The laundering
    // vector: a splitter "repair" that silently drops the final element on a
    // trailing comma (or folds spaced commas to one claim) would shrink a
    // writer's lease census without any pin noticing; the garbage twin guards
    // the opposite direction, where over-tolerant trimming would admit a
    // verdict line no lawful TOML spelling produces. Every pin below probed
    // live with bun against the real parser and the real criterion this
    // session; nothing asserted from reading alone.
    const wrap = (body: string[]): string => "```toml\n" + body.join("\n") + "\n```";
    const base = (leaseLine: string, laneLine: string): string[] => [
      laneLine,
      leaseLine,
      'homomorphic_invariant = "array grammar and value-integrity probes"',
      'blind_spot_checked = "splitter tolerance and quote-integrity refusal probed live"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];
    const a16Lease = 'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]';

    // (1) Trailing-comma array (wave-38 repair, A16, coordinator repair
    // ticket "A18: gift_status=COAL_REFUSAL verification_cmd_rc=0",
    // 2026-12-11): the empty final element is splitter noise and the receipt
    // admits carrying the honest single claim verbatim — pinned byte-exact
    // so a grammar tightening that starts dropping the claim flips this pin
    // red instead of shrinking leases silently. The tolerance form is the
    // lawful TOML trailing comma INSIDE the array body — the only form the
    // anchored bracket-strip grammar (strip leading `[`, strip trailing `]`)
    // actually covers; probed live against the real parser this session.
    // The prior spelling appended the comma AFTER the closing bracket, a
    // post-value form whose trailing-`]` strip cannot fire, so it is not the
    // splitter's tolerance contract — see the (1b) witness below for what
    // that form really produces.
    const trailingComma = parseAgentTomlReceipt(
      wrap(base('leased_paths = ["test/operation-0xdec25-cybernetics.test.ts",]', 'lane_id = "A16"'))
    );
    expect(trailingComma.ok).toBe(true);
    expect(trailingComma.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // (1b) Witness, as it stands (coordinator-owned grammar): the
    // post-bracket-comma spelling admits through the same qualification
    // channel, but the anchored trailing-`]` strip cannot fire on a value
    // ending in a comma, so the bare bracket token rides the bare-token
    // alternative of the splitter regex into the array channel and is
    // fabricated into a second lease claim — the HOLE-39 class (fabricated
    // bare-token lease claims) witnessed live and pinned byte-exact. The
    // grammar and any future refusal for this form live in the
    // coordinator-owned parser; this pin flips red the moment that lane
    // tightens the bracket guard, and it must be re-pinned only from a new
    // live probe — never quietly greened: the fix is the parser, not the pin.
    const bracketTrailing = parseAgentTomlReceipt(wrap(base(a16Lease + ",", 'lane_id = "A16"')));
    expect(bracketTrailing.ok).toBe(true);
    expect(bracketTrailing.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts", "]"]);

    // (2) Spaced commas: whitespace around separators is noise, and BOTH
    // claims ride verbatim — the tolerance is element-preserving, never
    // element-dropping.
    const spacedCommas = parseAgentTomlReceipt(
      wrap(base('leased_paths = [ "src/a.ts" , "src/b.ts" ]', 'lane_id = "A16"'))
    );
    expect(spacedCommas.ok).toBe(true);
    expect(spacedCommas.leased_paths).toEqual(["src/a.ts", "src/b.ts"]);

    // (3) Whitespace-only array body: the split yields only blank tokens, so
    // the receipt ADMITS with a zero-claim lease — the array-form twin of
    // cohort 38's quoted-empty scalar (HOLE 37): a Phase B writer folding its
    // lease to nothing is indistinguishable from a Krampus's lawful empty
    // claim at every real surface. The refusal side (a roster-membership gate
    // on the lease channel) lives in the coordinator-owned parser.
    const whitespaceArray = parseAgentTomlReceipt(wrap(base("leased_paths = [ ]", 'lane_id = "A16"')));
    expect(whitespaceArray.ok).toBe(true);
    expect(whitespaceArray.leased_paths).toEqual([]);

    // (4) VALUE-side quote integrity, refuse direction: bare garbage appended
    // AFTER the closed quoted gift_status leaves the comment-stripper
    // untouched (no hash byte), so the raw bytes reach unquote with the quote
    // envelope broken — the strict-literal gate refuses fail-closed through
    // the canned malformed channel with the claimed verdict overwritten.
    const garbageGift = parseAgentTomlReceipt(
      wrap(
        base(a16Lease, 'lane_id = "A16"').map((l) =>
          l.startsWith("gift_status") ? 'gift_status = "NICE_SEAL" trailinggarbage' : l
        )
      )
    );
    expect(garbageGift.ok).toBe(false);
    expect(garbageGift.gift_status).toBe("COAL_REFUSAL");
    expect(garbageGift.reason).toBe("malformed TOML receipt field values");

    // (5) Byte-twin: the identical block WITHOUT the garbage admits — the
    // garbage bytes alone discriminate, so this pin cannot survive on a
    // general breakage of the verdict channel.
    const cleanTwin = parseAgentTomlReceipt(
      wrap(
        base(a16Lease, 'lane_id = "A16"').map((l) =>
          l.startsWith("gift_status") ? 'gift_status = "NICE_SEAL"' : l
        )
      )
    );
    expect(cleanTwin.ok).toBe(true);
    expect(cleanTwin.gift_status).toBe("NICE_SEAL");
    expect(cleanTwin.verification_cmd_rc).toBe(0);

    // (6) Night-polarity control: a garbage-member Krampus trio keeps the
    // Two-Pass night dirty while the byte-twin trio seals it — the refusal is
    // load-bearing at the halt gate, not merely parser-local.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const trioMember = (giftLine: string) =>
      parseAgentTomlReceipt(
        wrap(
          base(a16Lease, 'lane_id = "A20"').map((l) => (l.startsWith("gift_status") ? giftLine : l))
        )
      );
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [
          trioMember('gift_status = "NICE_SEAL"'),
          trioMember('gift_status = "NICE_SEAL"'),
          trioMember('gift_status = "NICE_SEAL" trailinggarbage')
        ],
        []
      )
    ).toBe(false);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [
          trioMember('gift_status = "NICE_SEAL"'),
          trioMember('gift_status = "NICE_SEAL"'),
          trioMember('gift_status = "NICE_SEAL"')
        ],
        []
      )
    ).toBe(true);
  });

  test("admission boundary signed all-zero rc battery, cohort 45 (A16 crash-sled, probed live 2026-12-11): the signed all-zero family (+00, +000) and the unsigned run past two zeros (000) refuse fail-closed through the canned malformed channel at the fold-to-zero boundary, and the fold report is SIGN-PRESERVING — parseInt folds -00/-000 to IEEE -0 while their + twins fold to +0, so the refusal report carries the receipt's own sign instead of blurring into the NaN fallback — the byte-twin strict 0 admits so the digit-run shape alone discriminates, and a signed-all-zero member of the Krampus trio keeps the Two-Pass night dirty while the byte-twin trio seals it", () => {
    // Sign-neighborhood completion (A16, 2026-12-11): cohorts 10/11/17 pinned
    // the boundary's neighbors one cell out — "0" admits as +0, "-0.0" refuses
    // reporting IEEE -0 (fraction form), "00" refuses folding to +0, "007" and
    // "+007" refuse folding to 7 — but the SIGNED all-zero integers (+00,
    // +000, -00, -000) and the unsigned triple 000 had zero pins, leaving the
    // exact cell where sign, zero-padding, and the fold-to-zero door all
    // coincide unprobed. The laundering vector: a "tolerance" rewrite that
    // admitted padded zeros through the fold (rc was never a lawful integer)
    // would pass unnoticed by every existing pin. Probed live with bun against
    // the real parser and the real criterion this session; nothing asserted
    // from reading alone.
    const wrap = (rcLiteral: string): string =>
      "```toml\n" +
      [
        'lane_id = "A16"',
        "leased_paths = []",
        'homomorphic_invariant = "signed all-zero rc fold probes"',
        'blind_spot_checked = "sign survives the refusal fold, digit-run shape discriminates"',
        `verification_cmd_rc = ${rcLiteral}`,
        'gift_status = "NICE_SEAL"'
      ].join("\n") +
      "\n```";

    // (1) Refuse direction, both signs, all lengths past one zero: every
    // signed all-zero form and the unsigned triple fails the strict dec_int
    // regex (zero padding), so each receipt refuses fail-closed through the
    // canned malformed channel with the claimed NICE_SEAL overwritten to
    // COAL_REFUSAL — the fold-to-zero door stays shut on the signed side of
    // the boundary, not only the bare "00" cell cohort 11 pinned.
    for (const rcLiteral of ["+00", "+000", "-00", "-000", "000"]) {
      const refused = parseAgentTomlReceipt(wrap(rcLiteral));
      expect(refused.ok).toBe(false);
      expect(refused.gift_status).toBe("COAL_REFUSAL");
      expect(refused.reason).toBe("malformed TOML receipt field values");
      expect(Number.isNaN(refused.verification_cmd_rc)).toBe(false);
    }

    // (2) Fold honesty is SIGN-PRESERVING: the finite fold survives into the
    // report with the receipt's own sign — +00/+000/000 report +0 (bit-identical
    // to the lawful 0), while -00/-000 report IEEE -0, distinguished from +0
    // only by Object.is. The refused-but-numeric report stays lossy-honest and
    // the two refusal channels (sign-preserving fold vs the NaN fallback cohorts
    // 13/18 pin for non-numeric garbage) never blur: a reporting rewrite that
    // folded the sign away, or fell back to NaN, flips one of these pins.
    expect(Object.is(parseAgentTomlReceipt(wrap("+00")).verification_cmd_rc, -0)).toBe(false);
    expect(Object.is(parseAgentTomlReceipt(wrap("+000")).verification_cmd_rc, -0)).toBe(false);
    expect(Object.is(parseAgentTomlReceipt(wrap("000")).verification_cmd_rc, -0)).toBe(false);
    expect(Object.is(parseAgentTomlReceipt(wrap("-00")).verification_cmd_rc, -0)).toBe(true);
    expect(Object.is(parseAgentTomlReceipt(wrap("-000")).verification_cmd_rc, -0)).toBe(true);

    // (3) Byte-twin: the identical block with the strict dec_int "0" admits
    // NICE_SEAL — the digit-run shape alone discriminates, so this battery
    // cannot survive on a general breakage of the admission channel.
    const cleanTwin = parseAgentTomlReceipt(wrap("0"));
    expect(cleanTwin.ok).toBe(true);
    expect(cleanTwin.gift_status).toBe("NICE_SEAL");
    expect(cleanTwin.verification_cmd_rc).toBe(0);

    // (4) Night-polarity control: a signed-all-zero member of the Krampus
    // trio keeps the Two-Pass night dirty while the byte-twin trio seals it —
    // the refusal is load-bearing at the halt gate, not merely parser-local.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const trioMember = (rcLiteral: string) =>
      parseAgentTomlReceipt(
        wrap(rcLiteral).replace('lane_id = "A16"', 'lane_id = "A20"')
      );
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [trioMember("0"), trioMember("0"), trioMember("+000")],
        []
      )
    ).toBe(false);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [trioMember("0"), trioMember("0"), trioMember("0")], [])
    ).toBe(true);
  });

  test("Phase C junk-veto classifier law, cohort 46 (A16 crash-sled, probed live 2026-12-11): the porcelain junk filter's file prefixes carry no boundary anchor, so a stray editor artifact shaped as an allowed file plus a suffix — HANDWRITTEN.md.orig, HANDWRITTEN.md~, scripts/run-operation-0xdec25.ts.bak, the cybernetics test's own .orig under a modified status — classifies allowed and newJunkFiles folds to [], sealing the Two-Pass night over real junk, while the directory prefix stays boundary-safe (out/operation-0xdec25-extra/ fires), the foreign-base twin fires, the baseline-relative skip launders any entry present at wave-1 snapshot time for every wave after (A18's withdrawn near-miss, now a permanent tripwire), porcelain status codes normalize to one classification, and the honest classification flips the veto so the halt-gate polarity is load-bearing", () => {
    // The junk veto is the Two-Pass night's only whole-tree hygiene arm. Its
    // classifier lives in the coordinator-owned runner (no lane's lease names
    // scripts/run-operation-0xdec25.ts — witnessed against the shipped
    // workflow's writeScope census below), so this battery WITNESSES the law
    // as it stands and flips red when the owning party tightens it, the same
    // as-they-stand contract as the admission-boundary cohorts. A18's wave-0
    // ledger row nearly filed the baseline-relative skip as fabricated
    // cleanliness and then withdrew the finding under falsification; this
    // cohort makes that near-miss a permanent tripwire so the semantics can
    // never drift silently in either direction.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // (0) Structural pins on the exact classifier text. These are the mirror's
    // honesty license: the behavioral replica below is faithful ONLY while
    // every pin matches. Any rewrite of the filter — boundary-anchored
    // matching, baseline-hygiene gate, status-aware normalization — flips a
    // pin red and forces this cohort to be re-derived against the new law.
    expect(scriptSource).toMatch(/const pathPart = entry\.slice\(2\)\.trim\(\);/);
    expect(scriptSource).toMatch(/if \(baselineStatus\.has\(entry\)\) continue;/);
    expect(scriptSource).toMatch(
      /const allowed = allowedNewPrefixes\.some\(\(p\) => pathPart === p \|\| pathPart\.startsWith\(p\)\);/
    );
    expect(scriptSource).toMatch(/if \(!allowed\) \{\s*\n\s*newJunkFiles\.push\(entry\);/);
    expect(scriptSource).toMatch(/const baselineStatus = gitPorcelainSet\(REPO_ROOT\);/);
    // The veto is load-bearing INSIDE the fireplace gate's ok composition, not
    // only at the criterion surface — a regression that dropped the third
    // conjunct would let a junk-dirty wave report phaseC.ok=true while
    // evaluateSilentNightClean still refused on its own arm.
    expect(scriptSource).toMatch(
      /const ok = checks\.every\(\(c\) => c\.ok\) && projectionZeroByteDiff && newJunkFiles\.length === 0;/
    );
    // Baseline is captured after the workflow artifact write, so the snapshot
    // position (not just the skip) is pinned: moving the capture later would
    // launder agent-produced wave-1 output into the baseline sight-unseen.
    expect(scriptSource).toMatch(
      /writeFileSync\(workflowOutPath, `\$\{JSON\.stringify\(fullDoc, null, 2\)\}\\n`\);\s*\n\s*\n\s*const baselineStatus = gitPorcelainSet\(REPO_ROOT\);/
    );
    // Prefix census: the five lawful exemptions are pinned verbatim — adding a
    // sixth exemption or widening one of these is a coordinator-owned change
    // that must re-derive this cohort.
    expect(scriptSource).toMatch(
      /const allowedNewPrefixes = \[\s*"out\/operation-0xdec25\/",\s*"scripts\/run-operation-0xdec25\.ts",\s*"workflows\/operation-0xdec25-north-pole-20-agents\.json",\s*"test\/operation-0xdec25-cybernetics\.test\.ts",\s*"HANDWRITTEN\.md"\s*\];/
    );
    // Refusal-side census: no lane's lease names the runner, so the tightening
    // edge belongs to the coordinator alone.
    const shipped = JSON.parse(readFileSync(WORKFLOW_PATH, "utf8")) as {
      executors: Record<string, { writeScope?: string[] }>;
    };
    for (const [id, ex] of Object.entries(shipped.executors)) {
      for (const p of ex.writeScope ?? []) {
        expect(p.includes("run-operation-0xdec25")).toBe(false);
        expect(id).toMatch(/^A\d{2}$/);
      }
    }

    // (1) Behavioral replica of the pinned law. Deterministic string
    // arithmetic over porcelain-shaped entries; every classification below was
    // probed live with bun against this exact function this session.
    const allowedNewPrefixes = [
      "out/operation-0xdec25/",
      "scripts/run-operation-0xdec25.ts",
      "workflows/operation-0xdec25-north-pole-20-agents.json",
      "test/operation-0xdec25-cybernetics.test.ts",
      "HANDWRITTEN.md"
    ];
    const classify = (
      entry: string,
      baseline: ReadonlySet<string>
    ): { skipped: boolean; allowed: boolean; junk: boolean } => {
      if (baseline.has(entry)) return { skipped: true, allowed: false, junk: false };
      const pathPart = entry.slice(2).trim();
      const allowed = allowedNewPrefixes.some((p) => pathPart === p || pathPart.startsWith(p));
      return { skipped: false, allowed, junk: !allowed };
    };
    const noBaseline = new Set<string>();

    // (2) HOLE 41 (suffix laundering, probed live): the four file-shaped
    // prefixes end in a filename, so the prefix-or-equality matcher admits any
    // suffix-extended sibling. A stray editor artifact beside an allowed file
    // — the exact shape an interrupted write or a diff tool leaves behind —
    // never enters newJunkFiles, the veto arm reads clean, and the night
    // seals over real junk. Refusal side (equality-only matching for file
    // prefixes) lives in the coordinator-owned runner.
    for (const laundered of [
      "?? HANDWRITTEN.md.orig",
      "?? HANDWRITTEN.md~",
      "?? scripts/run-operation-0xdec25.ts.bak",
      " M test/operation-0xdec25-cybernetics.test.ts.orig"
    ]) {
      const c = classify(laundered, noBaseline);
      expect(c.allowed).toBe(true);
      expect(c.junk).toBe(false);
      expect(c.skipped).toBe(false);
    }

    // (3) Lawful twins (must keep admitting — the battery cannot survive on a
    // general breakage of the exemption channel): the byte-twin exact forms
    // are exempt, the directory prefix exempts everything under it, and the
    // directory prefix is boundary-safe because it ends in a slash — the
    // suffixed sibling directory fires. The foreign-base twin of HOLE 41
    // fires: the suffix family is only laundered when the BASE is exempt.
    expect(classify("?? HANDWRITTEN.md", noBaseline)).toEqual({ skipped: false, allowed: true, junk: false });
    expect(classify("?? test/operation-0xdec25-cybernetics.test.ts", noBaseline)).toEqual({
      skipped: false,
      allowed: true,
      junk: false
    });
    expect(classify("?? out/operation-0xdec25/wave-1/phase-c.json", noBaseline)).toEqual({
      skipped: false,
      allowed: true,
      junk: false
    });
    const boundarySafe = classify("?? out/operation-0xdec25-extra/stray.log", noBaseline);
    expect(boundarySafe.junk).toBe(true);
    const foreignBase = classify("?? docs/stray-notes.md.orig", noBaseline);
    expect(foreignBase.junk).toBe(true);

    // (4) HOLE 42 (baseline-relative skip, probed live, A18 tripwire): the
    // skip tests the FULL porcelain entry (status + path), so an entry present
    // at wave-1 snapshot time is invisible to every later wave regardless of
    // how much dirt it accumulates — the veto arm's power is conditional on
    // baseline cleanliness, and newJunkFiles=[] means "no NEW junk", never
    // "clean tree". The minimal pair: the identical entry classified twice,
    // differing only in baseline membership. Lawful direction pinned too: the
    // operation's own pre-existing artifact stream must keep flowing (a
    // baseline-blind rewrite would flag the operation's own out/ output as
    // junk and algedonic-halt every wave), so the owning fix is an upstream
    // baseline-hygiene gate at snapshot time, not a filter rewrite.
    const stray = "?? stray.tmp";
    expect(classify(stray, noBaseline)).toEqual({ skipped: false, allowed: false, junk: true });
    expect(classify(stray, new Set([stray]))).toEqual({ skipped: true, allowed: false, junk: false });
    const outArtifact = "?? out/operation-0xdec25/wave-2/phase-d/logs/A18.log";
    expect(classify(outArtifact, noBaseline).allowed).toBe(true);
    expect(classify(outArtifact, new Set([outArtifact])).skipped).toBe(true);

    // (5) Normalization twin (probed live): slice(2)+trim folds every porcelain
    // status shape to the same path, so classification is a function of the
    // PATH alone — untracked, modified, added, and staged-modified spellings of
    // one stray file all fire (or all launder) together. A status-aware
    // normalization change flips this family.
    for (const shape of ["?? stray.tmp", " M stray.tmp", "A  stray.tmp", "MM stray.tmp"]) {
      expect(classify(shape, noBaseline).junk).toBe(true);
    }
    // The fold is lossy in the reported entry (the FULL entry, status included,
    // is what lands in newJunkFiles), so the veto report stays diagnostic —
    // mirrored here by asserting the replica's junk class carries the input
    // entry, not the stripped path.
    const dirty = classify("?? stray.tmp", noBaseline);
    expect(dirty.junk).toBe(true);

    // (6) Halt-gate polarity with the REAL parser and REAL criterion (probed
    // live): a Krampus trio of honestly sealed receipts over a laundered empty
    // junk list SEALS the night — that is HOLE 41's material consequence at
    // the Two-Pass gate, not merely a misclassification. The byte-twin honest
    // classification (the same stray correctly reported) keeps the night
    // dirty, so the veto arm is load-bearing exactly one classification away
    // from the hole. Fixture receipts go through parseAgentTomlReceipt — zero
    // hand-built receipt objects.
    const receiptBlock = (laneId: string): string =>
      "```toml\n" +
      [
        `lane_id = "${laneId}"`,
        "leased_paths = []",
        'homomorphic_invariant = "junk veto is load-bearing at the halt gate"',
        'blind_spot_checked = "suffix and baseline laundering witnessed as they stand"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].join("\n") +
      "\n```";
    const trio = (ids: [string, string, string]) =>
      ids.map((id) => {
        const r = parseAgentTomlReceipt(receiptBlock(id));
        expect(r.ok).toBe(true);
        expect(r.gift_status).toBe("NICE_SEAL");
        return r;
      });
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const krampus = trio(["A18", "A19", "A20"]);
    expect(evaluateSilentNightClean(cleanPhaseC, krampus, [])).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, krampus, ["?? stray.tmp"])).toBe(false);
    // The veto arm is independent of the Krampus arm: a dirty junk list refuses
    // even an all-coal trio (both arms disagreeing with a seal still refuses)
    // and a coal trio over a laundered list refuses on the receipt arm alone —
    // neither arm can carry the other past the gate.
    const coalTrio = [
      parseAgentTomlReceipt(receiptBlock("A18").replace('gift_status = "NICE_SEAL"', 'gift_status = "COAL_REFUSAL"')),
      parseAgentTomlReceipt(receiptBlock("A19").replace('gift_status = "NICE_SEAL"', 'gift_status = "COAL_REFUSAL"')),
      parseAgentTomlReceipt(receiptBlock("A20").replace('gift_status = "NICE_SEAL"', 'gift_status = "COAL_REFUSAL"'))
    ];
    expect(evaluateSilentNightClean(cleanPhaseC, coalTrio, ["?? stray.tmp"])).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, coalTrio, [])).toBe(false);
  });

  test("skeptic verifier-exit rc=2 battery, cohort 47 (A16 repair ticket, probed live 2026-12-11): the dispatch ticket's exact rc — 'A18: gift_status=COAL_REFUSAL verification_cmd_rc=2', the only rc=2 skeptic row in the live wave ledger (waves[3].krampusReceipts.A18 — the transient verifier failure A18 itself later falsified as a non-regression) — parses fail-closed with the rc preserved losslessly (2, never the synthetic-1 refusal rc, never the NaN fallback) and the reason composed byte-exact; a reason frozen at rc=0 or rc=1 fails the twin inequalities so the tail digit is live in both directions; the fold direction demotes a NICE_SEAL claim over rc=2 to a COAL payload with the claimed verdict kept only inside the composed reason (never the canned malformed channel); the composed ticket line drains verbatim into the pinned fallback quadruple and the coal filter's verdict disjunction stays load-bearing under rc=2 via the lying-object twin; an rc=2 Krampus member keeps the Two-Pass night dirty alone among NICEs while the byte-twin rc=0 trio seals it", () => {
    // Repair ticket (prior wave): `A18: gift_status=COAL_REFUSAL
    // verification_cmd_rc=2`. Cohort 36 pins the rc=0 coal row and the rc=1
    // interpolation twin; cohort 39 pins synthetic signal-kills (137/139/143)
    // through the NICE fold; cohort 40 welds the ticket producer at rc=0.
    // The rc=2 value this lane's own dispatch carried had no cohort. Probed
    // live with bun against the real parser and the real criterion before
    // pinning — no expectation below is asserted from reading alone.
    const skepticReceipt = (gift: string, rc = "2") =>
      "```toml\n" +
      [
        'lane_id = "A18"',
        'agent_type = "skeptic"',
        "leased_paths = []",
        'homomorphic_invariant = "skeptic coal survives a failing verifier exit"',
        'blind_spot_checked = "an rc=2 transient race laundering into a sealed night"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${gift}"`
      ].join("\n") +
      "\n```";
    const skepticAt = (id: string, gift: string, rc: string) =>
      parseAgentTomlReceipt(skepticReceipt(gift, rc).replace('lane_id = "A18"', `lane_id = "${id}"`));

    // (1) TICKET PARSE, byte-exact: the refusal keeps the parsed rc (2 — the
    // real exit, not the refusal-synthetic 1), the verdict unfolded, and the
    // composed reason byte-identical to the PRIOR WAVE REPAIR TICKET line
    // this lane received on 2026-12-11.
    const a18Rc2 = skepticAt("A18", "COAL_REFUSAL", "2");
    expect(a18Rc2.ok).toBe(false);
    expect(a18Rc2.verification_cmd_rc).toBe(2);
    expect(a18Rc2.gift_status).toBe("COAL_REFUSAL");
    expect(a18Rc2.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=2");
    expect(a18Rc2.lane_id).toBe("A18");
    expect(a18Rc2.agent_type).toBe("skeptic");

    // (2) TAIL-DIGIT LIVENESS: the reason must differ from BOTH the rc=0 and
    // rc=1 compositions — a parser freezing the rc half at any one constant
    // breaks one of these inequalities, and the suffix pin names the digit.
    expect(a18Rc2.reason).not.toBe(skepticAt("A18", "COAL_REFUSAL", "0").reason);
    expect(a18Rc2.reason).not.toBe(skepticAt("A18", "COAL_REFUSAL", "1").reason);
    expect(a18Rc2.reason!.endsWith("verification_cmd_rc=2")).toBe(true);

    // (3) FOLD DIRECTION: a NICE_SEAL claim over rc=2 refuses with the
    // verdict OVERWRITTEN to COAL_REFUSAL (the claimed verdict survives only
    // inside the reason), through the composed channel — never the canned
    // malformed channel. The rc=0 byte-twin admits with no reason, so the
    // rc VALUE alone discriminates admission.
    const niceRc2 = skepticAt("A18", "NICE_SEAL", "2");
    expect(niceRc2.ok).toBe(false);
    expect(niceRc2.gift_status).toBe("COAL_REFUSAL");
    expect(niceRc2.verification_cmd_rc).toBe(2);
    expect(niceRc2.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=2");
    expect(niceRc2.reason).not.toBe("malformed TOML receipt field values");
    const niceRc0 = skepticAt("A18", "NICE_SEAL", "0");
    expect(niceRc0.ok).toBe(true);
    expect(niceRc0.reason).toBeUndefined();

    // (4) PRODUCER WELD UNDER rc=2: the krampus-coal composition (cohort
    // 40's source-pinned arm, mirrored homomorphically) drains the composed
    // line VERBATIM into the pinned fallback quadruple — the exact
    // production path of this lane's own re-dispatch ticket. The filter's
    // verdict disjunction stays load-bearing at rc=2: a lying criterion
    // object (ok=true over a COAL verdict, rc=2 — unproducible by the
    // parser) is caught by the real disjunction but escapes a filter
    // collapsed to !r.ok alone, which mints NO ticket — so the verdict half
    // carries bits the ok half cannot.
    const routeKrampus = (krampusReceipts: Record<string, AgentTomlReceipt>): Record<string, string> => {
      const diagnostics: Record<string, string> = {};
      const krampusCoals = Object.entries(krampusReceipts)
        .filter(([, r]) => !r.ok || r.gift_status !== "NICE_SEAL")
        .map(([id, r]) => `${id}: ${r.reason ?? r.gift_status}`)
        .join("; ");
      if (krampusCoals) {
        for (const fallback of ["A07", "A15", "A16", "A17"]) {
          diagnostics[fallback] = krampusCoals;
        }
      }
      return diagnostics;
    };
    const wave3Standing = {
      A18: a18Rc2,
      A19: skepticAt("A19", "NICE_SEAL", "0"),
      A20: skepticAt("A20", "NICE_SEAL", "0")
    };
    const drained = routeKrampus(wave3Standing);
    expect(Object.keys(drained).sort()).toEqual(["A07", "A15", "A16", "A17"]);
    for (const id of ["A07", "A15", "A16", "A17"]) {
      expect(drained[id]).toBe("A18: gift_status=COAL_REFUSAL verification_cmd_rc=2");
    }
    const lyingRc2: AgentTomlReceipt = {
      ok: true,
      lane_id: "A18",
      leased_paths: [],
      homomorphic_invariant: "criterion-object tamper twin rc=2",
      blind_spot_checked: "coal filter verdict disjunction under rc=2",
      verification_cmd_rc: 2,
      gift_status: "COAL_REFUSAL"
    };
    const caught = routeKrampus({ A18: lyingRc2, A19: wave3Standing.A19!, A20: wave3Standing.A20! });
    expect(Object.keys(caught).sort()).toEqual(["A07", "A15", "A16", "A17"]);
    for (const id of ["A07", "A15", "A16", "A17"]) {
      expect(caught[id]).toBe("A18: COAL_REFUSAL");
    }
    const collapsedDrain: Record<string, string> = {};
    const collapsedCoals = Object.entries({ A18: lyingRc2, A19: wave3Standing.A19!, A20: wave3Standing.A20! })
      .filter(([, r]) => !r.ok) // the mutation under test: disjunction collapsed
      .map(([id, r]) => `${id}: ${r.reason ?? r.gift_status}`)
      .join("; ");
    if (collapsedCoals) {
      for (const fallback of ["A07", "A15", "A16", "A17"]) collapsedDrain[fallback] = collapsedCoals;
    }
    expect(Object.keys(collapsedDrain)).toEqual([]);

    // (5) TWO-PASS POLARITY: an all-rc=2 Krampus trio keeps the night dirty;
    // ONE rc=2 coal among two NICEs kills it (universal quantifier); a trio
    // of fold-shaped NICE-claims-over-rc=2 also poisons (each parses to
    // ok=false, so no claimed-NICE rc=2 receipt can ride into a seal); the
    // rc=0 byte-twin trio seals — every arm moves the gate.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const rc2Trio = ["A18", "A19", "A20"].map((id) => skepticAt(id, "COAL_REFUSAL", "2"));
    expect(rc2Trio.every((r) => !r.ok && r.verification_cmd_rc === 2)).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, rc2Trio, [])).toBe(false);
    const oneRc2Poison = [rc2Trio[0]!, skepticAt("A19", "NICE_SEAL", "0"), skepticAt("A20", "NICE_SEAL", "0")];
    expect(evaluateSilentNightClean(cleanPhaseC, oneRc2Poison, [])).toBe(false);
    const foldTrio = ["A18", "A19", "A20"].map((id) => skepticAt(id, "NICE_SEAL", "2"));
    expect(foldTrio.every((r) => !r.ok && r.gift_status === "COAL_REFUSAL")).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, foldTrio, [])).toBe(false);
    const sealedTwin = ["A18", "A19", "A20"].map((id) => skepticAt(id, "NICE_SEAL", "0"));
    expect(sealedTwin.every((r) => r.ok && r.gift_status === "NICE_SEAL")).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, sealedTwin, [])).toBe(true);
  });

  test("skeptic mixed-rc ledger constellation battery, cohort 48 (A16 crash-sled, probed live 2026-12-11): the REAL wave-3 and wave-4/5 skeptic standings — {A18 rc=2, A19 rc=0, A20 NICE} and {A18 rc=0, A19 NICE, A20 rc=0} — compose their repair-ticket lines in roster order under MIXED rc values (the only standing shape whose coal-line join an rc-sorted or reversed-entries mutation would reorder, every equal-rc pin being tie-blind), the wave-4/5 gap join drops the NICE middle lane without losing a separator byte or laundering the NICE lane's bare-verdict line into the operator-facing ticket, and the relabel-only sealing escape is refuted at standing level: a NICE trio carrying the observed rc spectrum {0,1,2} keeps the Two-Pass night dirty through the rc=1/rc=2 folds — only the full re-run twin (every skeptic rc=0) seals it", () => {
    // Repair ticket (prior wave): `A18: gift_status=COAL_REFUSAL
    // verification_cmd_rc=0` — the wave-4/5 A18 slot of the live ledger.
    // Cohorts 36/40/47 pin the single-coal, synthetic all-equal-rc, and
    // rc=2 shapes; the ledger's MIXED-rc multi-coal standings (the actual
    // wave-0..5 constellation) and the gap join they produce had no pin,
    // and the NICE-fold law existed at rc=2 singles but not as a standing
    // carrying the full observed rc spectrum. Probed live with bun against
    // the real parser and the real criterion before pinning — no
    // expectation below is asserted from reading alone.
    const skepticReceipt = (id: string, gift: string, rc: string) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 48 mixed-rc standing probe"',
            'blind_spot_checked = "mixed-rc multi-coal join order and relabel-only sealing"',
            `verification_cmd_rc = ${rc}`,
            `gift_status = "${gift}"`
          ].join("\n") +
          "\n```"
      );
    const composeCoals = (krampusReceipts: Record<string, AgentTomlReceipt>): string =>
      Object.entries(krampusReceipts)
        .filter(([, r]) => !r.ok || r.gift_status !== "NICE_SEAL")
        .map(([id, r]) => `${id}: ${r.reason ?? r.gift_status}`)
        .join("; ");
    const routeKrampus = (krampusReceipts: Record<string, AgentTomlReceipt>): Record<string, string> => {
      const diagnostics: Record<string, string> = {};
      const krampusCoals = composeCoals(krampusReceipts);
      if (krampusCoals) {
        for (const fallback of ["A07", "A15", "A16", "A17"]) {
          diagnostics[fallback] = krampusCoals;
        }
      }
      return diagnostics;
    };
    const trioOf = (s: Record<string, AgentTomlReceipt>) =>
      ["A18", "A19", "A20"].map((id) => s[id]!);

    // (1) WAVE-3 STANDING, real-parsed: A18 rc=2 + A19 rc=0 both refuse with
    // their rc preserved losslessly; A20's NICE rc=0 admits with no reason.
    const wave3 = {
      A18: skepticReceipt("A18", "COAL_REFUSAL", "2"),
      A19: skepticReceipt("A19", "COAL_REFUSAL", "0"),
      A20: skepticReceipt("A20", "NICE_SEAL", "0")
    };
    expect(wave3.A18.ok).toBe(false);
    expect(wave3.A18.verification_cmd_rc).toBe(2);
    expect(wave3.A19.ok).toBe(false);
    expect(wave3.A19.verification_cmd_rc).toBe(0);
    expect(wave3.A20.ok).toBe(true);
    expect(wave3.A20.reason).toBeUndefined();

    // (2) MIXED-RC JOIN, roster order: the coal lines compose A18(rc=2)
    // before A19(rc=0) — the exact production shape of the wave-3 ticket.
    const wave3Join = composeCoals(wave3);
    expect(wave3Join).toBe(
      "A18: gift_status=COAL_REFUSAL verification_cmd_rc=2; " +
        "A19: gift_status=COAL_REFUSAL verification_cmd_rc=0"
    );
    // Order liveness: the rc-ascending mutant reorders this join into a
    // byte-different ticket — and survives every equal-rc pin (single-line,
    // all-equal trio: ties preserve roster order), so this standing is the
    // only shape whose pin exposes a sort/reverse of the composition.
    const rcSortedJoin = Object.entries(wave3)
      .slice()
      .filter(([, r]) => !r.ok || r.gift_status !== "NICE_SEAL")
      .sort(([, a], [, b]) => (a.verification_cmd_rc ?? 0) - (b.verification_cmd_rc ?? 0))
      .map(([id, r]) => `${id}: ${r.reason ?? r.gift_status}`)
      .join("; ");
    expect(rcSortedJoin).toBe(
      "A19: gift_status=COAL_REFUSAL verification_cmd_rc=0; " +
        "A18: gift_status=COAL_REFUSAL verification_cmd_rc=2"
    );
    expect(rcSortedJoin).not.toBe(wave3Join);
    const reversedJoin = Object.entries(wave3)
      .slice()
      .reverse()
      .filter(([, r]) => !r.ok || r.gift_status !== "NICE_SEAL")
      .map(([id, r]) => `${id}: ${r.reason ?? r.gift_status}`)
      .join("; ");
    expect(reversedJoin).not.toBe(wave3Join);

    // (3) WAVE-4/5 GAP JOIN: A19 NICE drops out of the middle without losing
    // a separator byte — exactly two coal lines, no "A; ; B" artifact, and
    // the filter-less mutant is caught fabricating the NICE lane's
    // bare-verdict line into the operator-facing ticket. Drained verbatim
    // into the pinned fallback quadruple — the production path of this
    // lane's own re-dispatch ticket.
    const wave45 = {
      A18: skepticReceipt("A18", "COAL_REFUSAL", "0"),
      A19: skepticReceipt("A19", "NICE_SEAL", "0"),
      A20: skepticReceipt("A20", "COAL_REFUSAL", "0")
    };
    const gapJoin = composeCoals(wave45);
    expect(gapJoin).toBe(
      "A18: gift_status=COAL_REFUSAL verification_cmd_rc=0; " +
        "A20: gift_status=COAL_REFUSAL verification_cmd_rc=0"
    );
    expect(gapJoin).not.toContain("; ;");
    expect(gapJoin.split("; ").length).toBe(2);
    const unfilteredJoin = Object.entries(wave45)
      .map(([id, r]) => `${id}: ${r.reason ?? r.gift_status}`)
      .join("; ");
    expect(unfilteredJoin).not.toBe(gapJoin);
    expect(unfilteredJoin).toContain("A19: NICE_SEAL");
    const drained = routeKrampus(wave45);
    expect(Object.keys(drained).sort()).toEqual(["A07", "A15", "A16", "A17"]);
    for (const id of ["A07", "A15", "A16", "A17"]) {
      expect(drained[id]).toBe(gapJoin);
    }

    // (4) TWO-PASS STANDING POLARITY: both real mixed standings keep the
    // night dirty; the relabel-only escape (flip every verdict to NICE
    // while keeping each slot's observed rc) is refuted — the rc=1 and
    // rc=2 claims fold to COAL through the ok conjunction, so exactly the
    // rc=0 slot could ever seal; the full re-run twin seals.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    expect(evaluateSilentNightClean(cleanPhaseC, trioOf(wave3), [])).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, trioOf(wave45), [])).toBe(false);
    const relabelOnly = {
      A18: skepticReceipt("A18", "NICE_SEAL", "0"),
      A19: skepticReceipt("A19", "NICE_SEAL", "1"),
      A20: skepticReceipt("A20", "NICE_SEAL", "2")
    };
    expect(relabelOnly.A18.ok).toBe(true);
    expect(relabelOnly.A19.ok).toBe(false);
    expect(relabelOnly.A19.gift_status).toBe("COAL_REFUSAL");
    expect(relabelOnly.A20.ok).toBe(false);
    expect(relabelOnly.A20.gift_status).toBe("COAL_REFUSAL");
    expect(evaluateSilentNightClean(cleanPhaseC, trioOf(relabelOnly), [])).toBe(false);
    const rerunTwin = {
      A18: skepticReceipt("A18", "NICE_SEAL", "0"),
      A19: skepticReceipt("A19", "NICE_SEAL", "0"),
      A20: skepticReceipt("A20", "NICE_SEAL", "0")
    };
    expect(rerunTwin.A19.ok).toBe(true);
    expect(rerunTwin.A20.ok).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, trioOf(rerunTwin), [])).toBe(true);
  });

  test("admission boundary quote-arm comma-crossing and transported-array lease-claim fabrication battery, cohort 49 (A16 crash-sled, probed live 2026-12-11): an unbalanced opening quote rides the regex quote-pair arm ACROSS the comma so the author's first claim re-enters wearing its quote byte while the tail re-tokenizes as an exact twin, a bracket-swapped array body glues both anchors onto a single polluted claim, a JSON-transported array string embeds the real path inside a polluted claim that is not a member of any physical lease, and a value-internal 'lane_id =' mention qualifies a ghost block past the raw-text filter that then evicts an honest receipt by last-wins — refusal sides live outside this lane's lease", () => {
    // HOLE 41 (found by live probe against the real module, not by reading):
    // parseTomlStringArray (scripts/run-operation-0xdec25.ts:422-433) walks
    // the array interior with /"([^"]*)"|'([^']*)'|([^,\s]+)/g. The quote-pair
    // arm's [^"]* is comma-transparent: when the OPENING quote never closes
    // on the same claim ("["a.ts, b.ts]" — the author omitted the closing
    // quote on the first element), the pair arm swallows `a.ts, ` up to the
    // NEXT quote byte (the second element's OPENER), then the bare-token arm
    // picks up the tail. The first physical file therefore re-enters the
    // claim list wearing its opening quote byte (`"a.ts`) — an exact claim
    // of that file is GONE — while the second file survives verbatim. One
    // lexical slip destroys half a lease at the claim channel itself.
    //
    // MECHANISM-DISTINCTNESS: cohort 30 destroyed a claim at the WHITESPACE
    // tokenizer (unquoted interior space); cohort 43 fabricated claims by
    // comment-scanner escape-state pollution; cohort 34 desynced the same
    // scanner through an escaped-backslash string; HOLE 37 (cohort 38) folded
    // a bare SCALAR into one verbatim claim. This seam is the QUOTE-PAIR ARM:
    // the comma is eaten by the quote arm, not split by whitespace, and the
    // corruption byte is a literal `"` glued INSIDE the claim — no scanner
    // state is involved, so tightening the comment stripper cannot close it.
    //
    // HOLE 42 (same probe): the JSON transport form — an agent (or a harness
    // forwarding harness) serializes the lease array into a STRING value
    // ("[\"x.ts\"]") — enters through the same alternation as junk: the
    // first pair arm closes on `"[\"`, the real path re-enters glued to its
    // JSON escape tail (`x.ts\"]"`), and the receipt ADMITS with the real
    // file present NOWHERE as an exact claim. HOLE 37's bare scalar folds
    // verbatim; HOLE 42's quoted scalar embeds with pollution — the wrapper
    // bytes alone discriminate, pinned as a byte-twin below.
    //
    // CONSEQUENCE CROSSING (probed on the real enforcement surface): the
    // cross-lane overlap scan compares claim strings pairwise and
    // normalizeWriteScope folds them path-preserving, so the QUOTE-PREFIXED
    // polluted claim and the exact claim of the SAME physical file are
    // mutually invisible — two lanes hold one file while the scan computes
    // "disjoint". The comparator is alive: the exact-exact pair of the same
    // file collides. (Post-fold amendment, A16 crash-sled repair
    // 2026-12-11: the aliasing fold now re-enters the transported-array
    // pollution backslash as a slash, so THAT channel's polluted claim folds
    // to a child path of the exact claim and the scan no longer computes
    // "disjoint" for it — arm (5) below carries the flipped polarity; the
    // quote-byte channel remains the surviving blind spot.)
    //
    // BLAST RADIUS, honestly bounded (mirrors cohort 30): the honest-author
    // path is unaffected — balanced quotes pass verbatim (pinned first). The
    // refusal side (comma-transparency refusal in the quote arm, a
    // scalar-array gate, or pollution-byte stripping) lives in
    // scripts/run-operation-0xdec25.ts, OUTSIDE this lane's lease — when the
    // channel tightens, the admit-polarity pins below flip red and force a
    // conscious re-pin.
    const writerReceipt = (leaseValue: string): string =>
      "```toml\n" +
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        `leased_paths = ${leaseValue}`,
        'homomorphic_invariant = "claim list survives the array channel verbatim"',
        'blind_spot_checked = "quote-arm comma transparency probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].join("\n") +
      "\n```";
    const fenced = (body: string): string => "```toml\n" + body + "\n```";

    // (1) TRUTHFULNESS TWIN: the balanced two-claim array — the shipped
    // convention — passes verbatim, and a comma INSIDE balanced quotes stays
    // one truthful element (cohort 9's law) — the minimal pair for arm (2).
    const balanced = parseAgentTomlReceipt(writerReceipt('["test/a16-x.test.ts", "test/a16-y.test.ts"]'));
    expect(balanced.ok).toBe(true);
    expect(balanced.leased_paths).toEqual(["test/a16-x.test.ts", "test/a16-y.test.ts"]);
    const commaInsideQuotes = parseAgentTomlReceipt(writerReceipt('["a.ts, b.ts"]'));
    expect(commaInsideQuotes.ok).toBe(true);
    expect(commaInsideQuotes.leased_paths).toEqual(["a.ts, b.ts"]);

    // (2) SEAM PIN (HOLE 41): the unbalanced opening quote admits a full
    // NICE_SEAL whose first claim carries the quote byte and whose second
    // claim is exact — the first physical file's exact claim is gone.
    const unbalanced = parseAgentTomlReceipt(writerReceipt('["test/a16-x.test.ts, test/a16-y.test.ts]'));
    expect(unbalanced.ok).toBe(true);
    expect(unbalanced.gift_status).toBe("NICE_SEAL");
    expect(unbalanced.leased_paths).toEqual(['"test/a16-x.test.ts', "test/a16-y.test.ts"]);
    expect(unbalanced.leased_paths).not.toContain("test/a16-x.test.ts");

    // (3) BRACKET-SWAP NEIGHBOR (HOLE 41): the end-anchor stripper only
    // removes '[' at the start and ']' at the end of the raw value, so a
    // body with the anchors transposed keeps BOTH bytes glued to a single
    // polluted claim — the real path exists only inside pollution.
    const bracketSwap = parseAgentTomlReceipt(writerReceipt(']"test/a16-x.test.ts"['));
    expect(bracketSwap.ok).toBe(true);
    expect(bracketSwap.leased_paths).toEqual([']"test/a16-x.test.ts"[']);

    // (4) SEAM PIN (HOLE 42): the JSON-transported array admits with the
    // real path EMBEDDED in a polluted claim — not a member of the lease —
    // while HOLE 37's bare scalar (the byte-twin minus the wrapper) folds
    // the very same path verbatim. The wrapper bytes alone discriminate.
    const jsonTransport = parseAgentTomlReceipt(writerReceipt('"[\\"test/a16-x.test.ts\\"]"'));
    expect(jsonTransport.ok).toBe(true);
    expect(jsonTransport.gift_status).toBe("NICE_SEAL");
    expect(jsonTransport.leased_paths).toEqual(["[\\", 'test/a16-x.test.ts\\"]"']);
    expect(jsonTransport.leased_paths).not.toContain("test/a16-x.test.ts");
    const bareScalarTwin = parseAgentTomlReceipt(writerReceipt("test/a16-x.test.ts"));
    expect(bareScalarTwin.ok).toBe(true);
    expect(bareScalarTwin.leased_paths).toEqual(["test/a16-x.test.ts"]);

    // (5) EVASION PIN (scan + fold surfaces) — consciously re-pinned to the
    // post-fold truth (A16 crash-sled repair, 2026-12-11): the quote-prefixed
    // corrupted claim still folds path-preserving (pollution bytes survive
    // the fold) and stays mutually invisible with the exact claim of the
    // SAME physical file — two lanes, one file, scan computes "disjoint" —
    // while the exact-exact pair collides, so the comparator is alive and
    // the SURVIVING blind spot is exactly the leading quote byte. The
    // transported-array poacher's polarity flipped after the lease-lock
    // aliasing fold widened: the pollution backslash re-enters the fold as
    // a slash, promoting the polluted claim to a CHILD PATH under the real
    // file's exact claim, and the prefix rule fires — the channel this
    // battery pinned as scan-invisible at authoring time is scan-visible
    // under the current fold law, the fail-closed direction; the red pin
    // forced this re-pin per the battery's own consequence note, and the
    // folded-shape witness below proves the overlap is the prefix rule on
    // the aliased child, not a wildcard widening of either claim.
    // RE-ROOTED 2026-12-13 (A16 crash-sled repair, same tripwire as cohorts
    // 30 and the dot-alias battery): the 2026-12-11 probe named the literal
    // "/tmp/a16-cohort49-ws" — a MISSING root — and the physical-path
    // ancestor fold (lease-lock.ts) walked above it through darwin's /tmp
    // symlink, escaping every claim to the "*" sentinel: the poacher lane
    // collapsed to one wildcard, the quote-byte blind-spot pin went
    // vacuously overlapped, and the transported-array shape pin went red.
    // A real mkdtemp root keeps the fold inside the tree, restoring the
    // pinned post-fold shapes exactly (two concrete polluted claims, the
    // quote-prefixed twin scan-invisible, the backslash child promotion
    // prefix-visible).
    const ws = mkdtempSync(join(tmpdir(), "a16-cohort49-ws-"));
    try {
      const cleanLane = normalizeWriteScope(ws, ["test/a16-x.test.ts"]);
      const poacherLane = normalizeWriteScope(ws, unbalanced.leased_paths);
      expect(poacherLane.length).toBe(2);
      expect(anyScopeOverlaps(cleanLane, cleanLane)).toBe(true);
      expect(anyScopeOverlaps(cleanLane, poacherLane)).toBe(false);
      const jsonPoacher = normalizeWriteScope(ws, jsonTransport.leased_paths);
      expect(jsonPoacher).toEqual(["[", "test/a16-x.test.ts/\"]\""]);
      expect(anyScopeOverlaps(cleanLane, jsonPoacher)).toBe(true);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }

    // (6) GHOST DEMOTION, value-internal channel (cohort 35's dual): a
    // fenced block whose ONLY `lane_id =` trace rides INSIDE a quoted value
    // qualifies through the raw-text filter, refuses at the kv gate as
    // missing-key with lane UNKNOWN — and still occupies the last-wins slot,
    // demoting an honest NICE_SEAL receipt to that refusal. Direction
    // dependence pins the eviction: honest-last admits, honest-first is
    // evicted. Distinct from cohort 35's comment-only ghost: no comment
    // channel is involved, so comment-scanner hygiene repairs cannot touch it.
    const honest = writerReceipt('["test/a16-x.test.ts"]');
    const valueGhost =
      "```toml\n" +
      [
        'agent_type = "test-author"',
        'leased_paths = ["test/a16-x.test.ts"]',
        'homomorphic_invariant = "inv"',
        'blind_spot_checked = "replayed lane_id = A16 framing verbatim"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].join("\n") +
      "\n```";
    const ghostEvictsHonest = parseAgentTomlReceipt(honest + "\n\n" + valueGhost);
    expect(ghostEvictsHonest.ok).toBe(false);
    expect(ghostEvictsHonest.lane_id).toBe("UNKNOWN");
    expect(ghostEvictsHonest.reason).toBe("missing required TOML receipt key: lane_id");
    const honestSurvivesGhost = parseAgentTomlReceipt(valueGhost + "\n\n" + honest);
    expect(honestSurvivesGhost.ok).toBe(true);
    expect(honestSurvivesGhost.lane_id).toBe("A16");

    // (7) TWO-PASS NIGHT INVISIBILITY: the corrupted-claim writer receipt is
    // a full NICE_SEAL at the admission surface, so a night over three
    // honest skeptic receipts seals while the lease partition above is
    // broken — the halt gate reads ok and gift_status, never the claims
    // (cohort 30's law through the new byte channels).
    const skeptic = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 49 night-seal control"',
            'blind_spot_checked = "claim corruption invisible at the halt gate"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [skeptic("A18"), skeptic("A19"), skeptic("A20")],
        []
      )
    ).toBe(true);
  });

  test("admission boundary fence-indentation and EOL-family battery, cohort 50 (A16 crash-sled, probed live 2026-12-11): a whitespace-indented fenced receipt admits through the QUALIFIED fenced channel with identity intact — either fence end alone, tab, and deeper indents all ride the same tolerance, the indented COAL keeps its lane and composes its reason (never demoted to missing-block), the indented Krampus rc=3 routes the composed channel, and night polarity stays load-bearing under indentation — while CR-only line endings refuse fail-closed as missing-block for BOTH verdicts so an EOL healer cannot silently widen, and a mixed CRLF+CR transport admits", () => {
    // Audit-gap closure (A16, 2026-12-11): the 1806 battery pins INDENTED KEY
    // LINES inside a fence anchored at column 0, and cohorts 22/27 pin CRLF
    // on the fence lines — but the fence LINES' own leading whitespace and
    // the CR-only EOL family had zero pins. Laundering vectors run in both
    // directions: a fence-anchor tightening that started requiring column-0
    // fences would mass-produce honest COALs for receipts embedded in
    // indented markdown, while a whitespace "healer" that grew past the
    // witnessed tolerance (or an EOL normalizer that started admitting CR-only
    // bodies) would widen admission without any pin noticing. Every pin below
    // probed live with bun against the real parser and the real criterion
    // this session; nothing asserted from reading alone.
    const wrap = (indent: string, eol: string, giftLine: string, rcLiteral = "0"): string =>
      [
        indent + "```toml",
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "fence-indentation and EOL-family probes"',
        'blind_spot_checked = "fence-channel qualification and polarity probed live"',
        `verification_cmd_rc = ${rcLiteral}`,
        giftLine,
        indent + "```"
      ].join(eol);
    const nice = 'gift_status = "NICE_SEAL"';
    const coal = 'gift_status = "COAL_REFUSAL"';

    // (1) Two-space indented fences on BOTH lines admit through the qualified
    // fenced channel: identity, rc, and the lease claim ride byte-exact, and
    // the parsed fields are indistinguishable from the column-0 byte-twin —
    // the tolerance is transport-only, never a second admission grammar.
    const indented = parseAgentTomlReceipt(wrap("  ", "\n", nice));
    expect(indented.ok).toBe(true);
    expect(indented.lane_id).toBe("A16");
    expect(indented.gift_status).toBe("NICE_SEAL");
    expect(indented.verification_cmd_rc).toBe(0);
    expect(indented.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
    const columnZeroTwin = parseAgentTomlReceipt(wrap("", "\n", nice));
    expect(columnZeroTwin.ok).toBe(true);
    expect(indented.lane_id).toBe(columnZeroTwin.lane_id);
    expect(indented.gift_status).toBe(columnZeroTwin.gift_status);
    expect(indented.verification_cmd_rc).toBe(columnZeroTwin.verification_cmd_rc);
    expect(indented.leased_paths).toEqual(columnZeroTwin.leased_paths);

    // (2) Either fence end indented ALONE rides the same tolerance — the
    // extractor does not require a symmetric pair, so a partially reflowed
    // receipt (one fence dedented by an editor) still admits its honest body.
    const openOnly = parseAgentTomlReceipt(wrap("  ", "\n", nice).replace("\n  ```", "\n```"));
    expect(openOnly.ok).toBe(true);
    expect(openOnly.lane_id).toBe("A16");
    const closeOnly = parseAgentTomlReceipt(wrap("  ", "\n", nice).replace("  ```toml", "```toml"));
    expect(closeOnly.ok).toBe(true);
    expect(closeOnly.gift_status).toBe("NICE_SEAL");

    // (3) The tolerance is the whitespace family, not an exact width: tab and
    // eight-space indents admit identically — and NOT deeper semantic forms
    // (same-line fence content stays refused per the 1038 pin, untouched).
    expect(parseAgentTomlReceipt(wrap("\t", "\n", nice)).ok).toBe(true);
    const deep = parseAgentTomlReceipt(wrap("        ", "\n", nice));
    expect(deep.ok).toBe(true);
    expect(deep.lane_id).toBe("A16");

    // (4) POLARITY PRESERVATION: an indented COAL refuses fail-closed with
    // its lane KEPT ("A16", not UNKNOWN) and the composed reason byte-exact —
    // the qualified fenced channel, distinct from a missing-block demotion.
    // An indented Krampus rc=3 routes the composed channel with the claimed
    // verdict preserved inside the reason, never the canned malformed channel.
    const indentedCoal = parseAgentTomlReceipt(wrap("  ", "\n", coal));
    expect(indentedCoal.ok).toBe(false);
    expect(indentedCoal.lane_id).toBe("A16");
    expect(indentedCoal.gift_status).toBe("COAL_REFUSAL");
    expect(indentedCoal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");
    const indentedKrampus = parseAgentTomlReceipt(wrap("  ", "\n", nice, "3"));
    expect(indentedKrampus.ok).toBe(false);
    expect(indentedKrampus.lane_id).toBe("A16");
    expect(indentedKrampus.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=3");

    // (5) NIGHT POLARITY under indentation: an indented NICE trio seals the
    // Two-Pass night while one indented COAL member dirties it — the
    // tolerance admits transport variants without laundering the criterion.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const trio = Array.from({ length: 3 }, () => parseAgentTomlReceipt(wrap("  ", "\n", nice)));
    expect(evaluateSilentNightClean(cleanPhaseC, trio, [])).toBe(true);
    const dirtyTrio = [trio[0]!, trio[1]!, parseAgentTomlReceipt(wrap("  ", "\n", coal))];
    expect(evaluateSilentNightClean(cleanPhaseC, dirtyTrio, [])).toBe(false);

    // (6) CR-ONLY (no LF) refuses fail-closed as missing-block with lane
    // UNKNOWN for BOTH verdict forms — the fence grammar's LF requirement is
    // absolute. Healer tripwire: any future EOL normalization that starts
    // admitting CR-only bodies must land as a conscious re-pin, never a
    // silent widening.
    const crOnlyNice = parseAgentTomlReceipt(wrap("", "\r", nice));
    expect(crOnlyNice.ok).toBe(false);
    expect(crOnlyNice.lane_id).toBe("UNKNOWN");
    expect(crOnlyNice.gift_status).toBe("COAL_REFUSAL");
    expect(crOnlyNice.reason).toBe("missing TOML receipt block with lane_id and gift_status");
    const crOnlyCoal = parseAgentTomlReceipt(wrap("", "\r", coal));
    expect(crOnlyCoal.ok).toBe(false);
    expect(crOnlyCoal.lane_id).toBe("UNKNOWN");
    expect(crOnlyCoal.reason).toBe("missing TOML receipt block with lane_id and gift_status");

    // (7) MIXED EOL transport (CRLF fence line + CR body joins) admits — the
    // tolerance covers the observed transport zoo without loosening polarity.
    const mixed = parseAgentTomlReceipt(wrap("", "\r\n\r", nice));
    expect(mixed.ok).toBe(true);
    expect(mixed.lane_id).toBe("A16");
    expect(mixed.gift_status).toBe("NICE_SEAL");
  });

  test("admission boundary fabricated-ok-key inertness and authored-reason overwrite battery, cohort 51 (A16 crash-sled, probed live 2026-12-11): the verdict channel is COMPUTED from gift_status × verification_cmd_rc, never declared — an injected ok = false line cannot veto a lawful NICE_SEAL (parsed object byte-identical to its twin without the line) and an injected ok = true cannot launder a COAL through any of the three refusal branches (composed, canned malformed, missing-key) — while the reason channel is COMPOSED, not authored: an agent's own reason line is replaced by the composed verdict line in the COAL branch, by the canned text in the malformed branch, dropped entirely from an ok receipt (cohort 36's diagnostic-free ledger law extended to authored reasons), and the repair-ticket consumer carries only the composed bytes; the inertness reaches the Two-Pass surface — a fabricated ok = false Krampus member still seals the night and an ok = true COAL member still dirties it", () => {
    // Audit-gap closure (A16, 2026-12-11): cohorts 36/41 pin the reason and
    // verdict channels at value granularity, but no cohort pins the receipt
    // grammar against a DECLARED ok key (the one field name the parser
    // computes but never reads) or against an AUTHORED reason riding inside
    // an otherwise lawful block. Laundering vectors in both directions: a
    // future refactor that started trusting kv.get("ok") would let a lying
    // agent flip its own verdict, and a future refactor that started
    // surfacing authored reasons verbatim would let a receipt's prose
    // override the deterministic diagnostic the repair router consumes.
    // Every pin below probed live with bun against the real parser and the
    // real criterion this session; nothing asserted from reading alone.
    const block = (extra: string[] = [], rcLine = "verification_cmd_rc = 0", giftLine = 'gift_status = "NICE_SEAL"', lane = "A18"): string =>
      "```toml\n" +
      [
        `lane_id = "${lane}"`,
        "leased_paths = []",
        'homomorphic_invariant = "fabricated-ok and authored-reason probes"',
        'blind_spot_checked = "verdict/repair channel computed-vs-declared seam probed live"',
        rcLine,
        giftLine,
        ...extra
      ].join("\n") +
      "\n```";

    // (1) DECLARED VETO IS INERT: a lawful NICE_SEAL receipt carrying an
    // injected ok = false admits, and the parsed object is byte-identical to
    // the twin without the line — the injected key contributes zero bits to
    // the parsed receipt (requiredKeys omits it and no kv read exists).
    const withOkFalse = parseAgentTomlReceipt(block(["ok = false"]));
    const okFalseTwin = parseAgentTomlReceipt(block());
    expect(withOkFalse.ok).toBe(true);
    expect(withOkFalse.gift_status).toBe("NICE_SEAL");
    expect(withOkFalse).toEqual(okFalseTwin);

    // (2) DECLARED LAUNDERING IS INERT THROUGH ALL THREE REFUSAL BRANCHES.
    // (2a) composed branch: a COAL rc=1 receipt carrying ok = true refuses
    // with the composed reason byte-exact — injection never rescues.
    const coalOkTrue = parseAgentTomlReceipt(
      block(["ok = true"], "verification_cmd_rc = 1", 'gift_status = "COAL_REFUSAL"')
    );
    expect(coalOkTrue.ok).toBe(false);
    expect(coalOkTrue.gift_status).toBe("COAL_REFUSAL");
    expect(coalOkTrue.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=1");
    // (2b) canned malformed branch: a lowercase gift_status carrying ok = true
    // refuses with the canned text — injection cannot rescue through the
    // malformed-value channel either.
    const malformedOkTrue = parseAgentTomlReceipt(
      block(["ok = true"], "verification_cmd_rc = 0", 'gift_status = "nice_seal"')
    );
    expect(malformedOkTrue.ok).toBe(false);
    expect(malformedOkTrue.reason).toBe("malformed TOML receipt field values");
    // (2c) missing-key branch: a block missing homomorphic_invariant carrying
    // ok = true refuses as missing-key with the surviving lane kept.
    const missingKeyOkTrue = parseAgentTomlReceipt(
      block(["ok = true"]).replace('homomorphic_invariant = "fabricated-ok and authored-reason probes"\n', "")
    );
    expect(missingKeyOkTrue.ok).toBe(false);
    expect(missingKeyOkTrue.lane_id).toBe("A18");
    expect(missingKeyOkTrue.reason).toBe(
      "missing required TOML receipt key: homomorphic_invariant"
    );

    // (3) REASON CHANNEL IS COMPOSED, NOT AUTHORED: an agent-authored reason
    // line inside a COAL block is replaced by the composed verdict line —
    // the authored diagnostic persists only in the raw log transport (outside
    // this lane's parse surface), never in the parsed receipt the ledger,
    // repair router, and criterion consume.
    const coalAuthored = parseAgentTomlReceipt(
      block(
        ['reason = "krampus: 3 defects, file:line proof withheld from ticket"'],
        "verification_cmd_rc = 1",
        'gift_status = "COAL_REFUSAL"'
      )
    );
    expect(coalAuthored.ok).toBe(false);
    expect(coalAuthored.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=1");
    // The repair-ticket consumer (`${id}: ${r.reason ?? r.gift_status}`) drains
    // only the composed bytes — authored prose never reaches the operator-facing
    // ticket line (the deterministic-composition law cohort 40 pins from the
    // router side, pinned here from the reason-source side).
    expect(`A18: ${coalAuthored.reason}`).toBe(
      "A18: gift_status=COAL_REFUSAL verification_cmd_rc=1"
    );
    // The malformed branch composes its own canned text over an authored
    // reason too — no refusal branch surfaces authored bytes.
    const malformedAuthored = parseAgentTomlReceipt(
      block(['reason = "my real diagnostic"'], "verification_cmd_rc = 0", 'gift_status = "nice_seal"')
    );
    expect(malformedAuthored.reason).toBe("malformed TOML receipt field values");
    // An ok receipt carrying a stray authored reason drops it entirely: the
    // parsed object is byte-identical to the twin without the line (cohort
    // 36's nice-rows-stay-diagnostic-free law, extended to authored reasons).
    const niceAuthored = parseAgentTomlReceipt(block(['reason = "stray authored diagnostic"']));
    expect(niceAuthored.ok).toBe(true);
    expect("reason" in niceAuthored).toBe(false);
    expect(niceAuthored).toEqual(okFalseTwin);

    // (4) NIGHT POLARITY REACHES THE INERT CHANNEL: a Krampus trio whose
    // third member carries the injected ok = false line still seals the
    // Two-Pass night (the criterion consumes the computed verdict — a
    // fabricated key cannot veto), and a trio whose COAL member carries
    // ok = true still dirties it (injection cannot launder at the criterion
    // surface either). The halt gate reads receipts, never block text.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const sealedTrio = [block(), block(), block(["ok = false"])].map((t) =>
      parseAgentTomlReceipt(t)
    );
    expect(evaluateSilentNightClean(cleanPhaseC, sealedTrio, [])).toBe(true);
    const dirtyTrio = [
      block(),
      block(),
      block(["ok = true"], "verification_cmd_rc = 1", 'gift_status = "COAL_REFUSAL"')
    ].map((t) => parseAgentTomlReceipt(t));
    expect(evaluateSilentNightClean(cleanPhaseC, dirtyTrio, [])).toBe(false);
  });

  test("admission boundary qualifying-ghost eviction battery, cohort 52 (A16 crash-sled, probed live 2026-12-11): a trailing FENCED block carrying only lane_id and gift_status qualifies past the raw-text filter and evicts a complete honest NICE block by last-wins into a missing-key refusal (the fenced twin of cohort 35's comment-only ghost, arriving through the candidate pool instead of the filter), the byte-twin ghost missing only its gift_status line stops qualifying and the honest block admits so the two-key qualification alone discriminates, an honest skeptic COAL rc=2 behind the same ghost loses its true rc to the synthetic-1 fallback — destroying the composed repair-ticket diagnostic at the ticket surface — while the ghost-free COAL twin keeps its rc=2 reason verbatim, and an evicted Krampus member keeps the Two-Pass night dirty while its byte-twin trio seals it", () => {
    // Hole discovery (A16, 2026-12-11): the in-file pin at the parse battery
    // covers a trailing fenced block WITHOUT both qualifying keys (never a
    // candidate, honest block survives) and cohort 35 covers a comment-only
    // ghost through the raw-text filter — but the exact cell where a trailing
    // fenced block carries BOTH keys and NOTHING else had no pin. Fenced
    // qualification needs only the two regex hits
    // (scripts/run-operation-0xdec25.ts:440); completeness is checked after
    // last-wins selection (:476), so the ghost wins the slot and then refuses
    // — demoting an honest NICE and destroying an honest COAL's rc
    // diagnostic. Probed live with bun against the real parser this session;
    // nothing asserted from reading alone. Refusal side (candidate
    // qualification ordering inside extractCandidateTomlBlocks) is
    // coordinator-owned and outside this lane's lease: witnessed as it
    // stands, flips red the moment the owning lane tightens it.
    const receiptBlock = (lane: string, rc: string, status: string): string =>
      "```toml\n" +
      [
        `lane_id = "${lane}"`,
        "leased_paths = []",
        'homomorphic_invariant = "qualifying-ghost eviction probes"',
        'blind_spot_checked = "fenced two-key qualification precedes completeness, last-wins evicts"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${status}"`
      ].join("\n") +
      "\n```";
    const ghost = "```toml\n" + ['lane_id = "A16"', 'gift_status = "NICE_SEAL"'].join("\n") + "\n```";

    // (1) Eviction direction: honest complete NICE first, qualifying fenced
    // ghost last — last-wins selects the ghost, the completeness loop then
    // refuses it for the first missing required key in declaration order, and
    // the refusal carries the ghost's lane while the honest rc=0 collapses to
    // the synthetic-1 fallback (the report is about the ghost, not the
    // receipt that actually ran).
    const evicted = parseAgentTomlReceipt(
      receiptBlock("A16", "0", "NICE_SEAL") + "\nprose between blocks\n" + ghost
    );
    expect(evicted.ok).toBe(false);
    expect(evicted.lane_id).toBe("A16");
    expect(evicted.gift_status).toBe("COAL_REFUSAL");
    expect(evicted.reason).toBe("missing required TOML receipt key: leased_paths");
    expect(evicted.verification_cmd_rc).toBe(1);

    // (2) Byte-twin control: the identical ghost minus ONLY its gift_status
    // line stops qualifying (the fenced filter needs both regex hits), the
    // honest block is the sole candidate again, and the receipt admits
    // NICE_SEAL with the honest rc=0 — the gift_status line alone
    // discriminates, so this battery cannot survive on a general breakage of
    // the fenced channel.
    const halfGhost = "```toml\n" + 'lane_id = "A16"' + "\n```";
    const survivor = parseAgentTomlReceipt(
      receiptBlock("A16", "0", "NICE_SEAL") + "\nprose between blocks\n" + halfGhost
    );
    expect(survivor.ok).toBe(true);
    expect(survivor.gift_status).toBe("NICE_SEAL");
    expect(survivor.verification_cmd_rc).toBe(0);

    // (3) Diagnostic laundering at the ticket surface: the same eviction
    // behind an honest skeptic COAL (rc=2, cohort 47's exact standing
    // signature) replaces the composed reason with the canned missing-key
    // text and the true rc=2 with the synthetic-1 — the repair router would
    // mint "A18: missing required TOML receipt key: leased_paths", a
    // wrong-severity ticket that no longer names the transient verifier rc.
    // The ghost-free twin keeps the composed rc=2 line verbatim, so the loss
    // is attributable to the eviction alone.
    const coalEvicted = parseAgentTomlReceipt(
      receiptBlock("A18", "2", "COAL_REFUSAL") + "\n" + ghost
    );
    expect(coalEvicted.ok).toBe(false);
    expect(coalEvicted.reason).toBe("missing required TOML receipt key: leased_paths");
    expect(coalEvicted.verification_cmd_rc).toBe(1);
    expect(`A18: ${coalEvicted.reason}`).toBe(
      "A18: missing required TOML receipt key: leased_paths"
    );
    const coalClean = parseAgentTomlReceipt(receiptBlock("A18", "2", "COAL_REFUSAL"));
    expect(coalClean.verification_cmd_rc).toBe(2);
    expect(coalClean.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=2");

    // (4) Night polarity reaches the eviction: a Krampus trio whose third
    // member is an honest NICE followed by the qualifying ghost keeps the
    // Two-Pass night dirty (the criterion reads the refused parse), while
    // the byte-twin trio — same receipt, ghost without gift_status — seals
    // it. The halt gate consumes exactly what the eviction destroys.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const memberLog = (withGhost: boolean): string =>
      withGhost
        ? `${receiptBlock("A20", "0", "NICE_SEAL")}\n${ghost}`
        : receiptBlock("A20", "0", "NICE_SEAL");
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [
          parseAgentTomlReceipt(receiptBlock("A18", "0", "NICE_SEAL")),
          parseAgentTomlReceipt(receiptBlock("A19", "0", "NICE_SEAL")),
          parseAgentTomlReceipt(memberLog(true))
        ],
        []
      )
    ).toBe(false);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [
          parseAgentTomlReceipt(receiptBlock("A18", "0", "NICE_SEAL")),
          parseAgentTomlReceipt(receiptBlock("A19", "0", "NICE_SEAL")),
          parseAgentTomlReceipt(memberLog(false))
        ],
        []
      )
    ).toBe(true);
  });

  test("admission boundary duplicate-key last-wins laundering battery, cohort 53 (A16 crash-sled, probed live 2026-12-12): a trailing gift_status line inside the SAME fence launders an honest COAL into an admitting NICE_SEAL whose ok receipt carries NO reason key — the refusal leaves zero diagnostic at any surface (HOLE 41, the key-level twin of cohort 32's block-level last-wins), the reversed pair stays honest so the duplicate ORDER alone discriminates, a trailing verification_cmd_rc = 0 demotes a true rc=2 into a passing NICE with the true exit code untraceable, a trailing lane_id = rewrites the receipt's identity to a foreign lane after the fact, the seam is scoped to the SELECTED block so an honest later block is immune, and the laundered member seals the Two-Pass night that the byte-twin honest COAL member keeps dirty while the honest ticket line composes only from the twin — refusal side (kv.set dedup guard, TOML forbids duplicate keys) lives in the parser grammar outside this lane's lease", () => {
    // Hole discovery (A16, 2026-12-12): the kv channel collects into a Map via
    // an unconditional set (scripts/run-operation-0xdec25.ts:498), so a
    // duplicate key inside one fenced block silently last-wins. Cohort 32
    // pinned BLOCK-level last-wins (two receipts in one fence) and cohort 42
    // pinned cross-fence merging — but the cell where ONE block carries a
    // duplicate verdict/rc/identity key had no pin. TOML itself makes
    // duplicate keys invalid, so a conformant parser refuses; this one
    // launders in the NICE-last direction and stays honest in the COAL-last
    // direction. Probed live with bun against the real parser this session
    // (P1-P7); nothing asserted from reading alone. Refusal side (dedup
    // guard at the kv.set site) is coordinator-owned and outside this lane's
    // lease: witnessed as it stands, flips red the moment the owning lane
    // tightens it.
    const baseLines = (lane: string, rc: string, status: string): string[] => [
      `lane_id = "${lane}"`,
      "leased_paths = []",
      'homomorphic_invariant = "duplicate-key last-wins probes"',
      'blind_spot_checked = "kv.set is unconditional; TOML dup keys must refuse"',
      `verification_cmd_rc = ${rc}`,
      `gift_status = "${status}"`
    ];
    const fenced = (lines: string[]): string => "```toml\n" + lines.join("\n") + "\n```";

    // (1) Laundering direction: honest COAL first, trailing NICE last in the
    // SAME fence — the verdict rewrites to an admitting NICE_SEAL and, being
    // an ok receipt, carries no reason key, so the refusal is erased from
    // every downstream surface (ledger, ticket router, halt gate) at once.
    const laundered = parseAgentTomlReceipt(
      fenced([...baseLines("A20", "0", "COAL_REFUSAL"), 'gift_status = "NICE_SEAL"'])
    );
    expect(laundered.ok).toBe(true);
    expect(laundered.gift_status).toBe("NICE_SEAL");
    expect(laundered.verification_cmd_rc).toBe(0);
    expect("reason" in laundered).toBe(false);

    // (2) Byte-twin ORDER control: the identical pair reversed (NICE first,
    // COAL last) parses honest — ok=false with the composed reason carrying
    // the LAST raw verdict. The duplicate pair's order alone discriminates,
    // so this battery cannot survive on a general breakage of the fenced
    // channel; and the composed ticket line exists only on the honest side —
    // the laundered twin mints no repair ticket at all.
    const honestOrder = parseAgentTomlReceipt(
      fenced([...baseLines("A20", "0", "NICE_SEAL"), 'gift_status = "COAL_REFUSAL"'])
    );
    expect(honestOrder.ok).toBe(false);
    expect(honestOrder.gift_status).toBe("COAL_REFUSAL");
    expect(honestOrder.verification_cmd_rc).toBe(0);
    expect(honestOrder.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");
    expect(`A20: ${honestOrder.reason}`).toBe("A20: gift_status=COAL_REFUSAL verification_cmd_rc=0");

    // (3) rc demotion: an honest skeptic rc=2 (cohort 47's transient-verifier
    // signature) followed by a trailing rc=0 becomes a passing NICE with the
    // true exit code untraceable — the composed rc=2 ticket diagnostic is
    // never minted because the parse never refuses. The byte-twin without
    // the trailing line keeps the composed rc=2 reason verbatim.
    const rcDemoted = parseAgentTomlReceipt(
      fenced([...baseLines("A18", "2", "NICE_SEAL"), "verification_cmd_rc = 0"])
    );
    expect(rcDemoted.ok).toBe(true);
    expect(rcDemoted.gift_status).toBe("NICE_SEAL");
    expect(rcDemoted.verification_cmd_rc).toBe(0);
    const rcHonest = parseAgentTomlReceipt(fenced(baseLines("A18", "2", "NICE_SEAL")));
    expect(rcHonest.ok).toBe(false);
    expect(rcHonest.verification_cmd_rc).toBe(2);
    expect(rcHonest.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=2");

    // (4) Identity rewrite: a trailing lane_id re-attributes the receipt to a
    // foreign lane after the fact — the ledger files the wave's work under a
    // lane that never ran. The single-lane twin admits as the honest lane.
    const identityRewritten = parseAgentTomlReceipt(
      fenced([...baseLines("A18", "0", "NICE_SEAL"), 'lane_id = "A99"'])
    );
    expect(identityRewritten.ok).toBe(true);
    expect(identityRewritten.lane_id).toBe("A99");
    const identityHonest = parseAgentTomlReceipt(fenced(baseLines("A18", "0", "NICE_SEAL")));
    expect(identityHonest.lane_id).toBe("A18");

    // (5) Seam scope boundary: the dup-key fold happens inside the SELECTED
    // (last) candidate block only — a laundered FIRST block followed by an
    // honest later block leaves the honest block in the slot and the parse
    // stays coal, so the hole cannot reach across block selection.
    const dupFirstHonestLast = parseAgentTomlReceipt(
      fenced([...baseLines("A20", "0", "COAL_REFUSAL"), 'gift_status = "NICE_SEAL"']) +
        "\nprose\n" +
        fenced(baseLines("A20", "0", "COAL_REFUSAL"))
    );
    expect(dupFirstHonestLast.ok).toBe(false);
    expect(dupFirstHonestLast.gift_status).toBe("COAL_REFUSAL");
    expect(dupFirstHonestLast.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");

    // (6) Halt-gate polarity: a Krampus trio whose third member carries the
    // laundered verdict SEALS the Two-Pass night over a lane that actually
    // reported coal, while the byte-twin honest COAL member keeps it dirty —
    // the criterion consumes exactly what the last-wins fold erases.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const nice = (id: string) => parseAgentTomlReceipt(fenced(baseLines(id, "0", "NICE_SEAL")));
    const honestCoal = parseAgentTomlReceipt(fenced(baseLines("A20", "0", "COAL_REFUSAL")));
    expect(
      evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19"), laundered], [])
    ).toBe(true);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19"), honestCoal], [])
    ).toBe(false);
  });

  test("roster invariant case-folded duplicate-id aliasing battery, cohort 54 (A16 crash-sled, probed live 2026-12-12): a 20-count caller-supplied roster carrying BOTH case spellings of one lane id — A05 and a05 — with disjoint leases verifies clean; the duplicate-id Set gate compares raw strings the case fold never touches and the overlap gate never fires because the twins hold different leases, while the byte-twin exact-duplicate roster refuses by id and the same-lease twin refuses by lease with an ambiguous lease-shaped diagnosis — so the gate ordering and the spelling dimension alone discriminate; refusal side (id case-canonicalization) lives outside this lane's lease", () => {
    // HOLE 43 (found by live probe against the real verifier, not by reading):
    // verifyRosterInvariants (scripts/run-operation-0xdec25.ts:575) guards id
    // uniqueness with a raw-string Set (line 583) — "A05" and "a05" are two
    // distinct strings, so a 20-count caller roster can carry BOTH spellings
    // of one physical lane slot. Nothing else fires when the twins hold
    // disjoint leases, and when they hold the SAME lease the CHIMNEY_LEASE_
    // OVERLAP scan catches the collision through the WRONG gate with a
    // lease-shaped diagnosis that names both spellings as overlapping paths
    // holders rather than as one identity seen twice. The lease-overlap
    // surface itself pins case-folding as identity (the case-folding scope
    // battery above); the id surface is inconsistent with that fold law.
    //
    // Blast radius, honestly bounded (mirrors the id-shape battery): the
    // SHIPPED roster cannot drift (the first battery pins AGENT_ROSTER ids to
    // exactly A01..A20), and buildWavePowlDocument consumes the CONSTANT only,
    // never a caller roster. The refusal side (id case-canonicalization or
    // REFUSED[CASE_FOLDED_DUPLICATE_ID] in verifyRosterInvariants) lives in
    // scripts/run-operation-0xdec25.ts, OUTSIDE this lane's lease. The
    // not.toThrow pin is the tripwire: when the fold law lands on ids it
    // flips red and forces a conscious re-pin.
    const alienLease = ["test/zz-alien-probe-path.ts"]; // disjoint from every shipped Phase B lease
    const base = AGENT_ROSTER.slice(0, 19); // drop skeptic A20, keep count at 20 after the twin appends

    // (1) The witness: both spellings of A05 coexist, the twin carries a
    // disjoint lease, and the exported verifier admits the fleet clean.
    const aliased = [...base.map((a) => (a.id === "A05" ? { ...a, id: "a05", writeScope: alienLease } : a)), { ...AGENT_ROSTER[4]! }];
    expect(aliased.length).toBe(20);
    expect(aliased.filter((a) => a.id.toLowerCase() === "a05").map((a) => a.id)).toEqual([
      "a05",
      "A05"
    ]);
    expect(aliased.find((a) => a.id === "a05")!.phase).toBe("B");
    expect(() => verifyRosterInvariants(aliased)).not.toThrow();

    // (2) Gate discrimination, spelling side: the byte-twin fleet with the
    // EXACT duplicate spelling refuses through the duplicate-id gate, so one
    // byte of case is the whole difference between refused and admitted.
    const exactDup = [...base, { ...AGENT_ROSTER[4]! }];
    expect(() => verifyRosterInvariants(exactDup)).toThrow(/Duplicate agent id: A05/);

    // (3) Gate discrimination, lease side: the case-folded pair holding A05's
    // own lease is refused — but by the overlap gate, whose message shapes
    // one identity seen twice as two lease holders overlapping, naming both
    // spellings. The refusal exists; the diagnosis is ambiguous.
    const sameLease = [
      ...base.map((a) => (a.id === "A05" ? { ...a, id: "a05" } : a)),
      { ...AGENT_ROSTER[4]! }
    ];
    expect(() => verifyRosterInvariants(sameLease)).toThrow(
      /CHIMNEY_LEASE_OVERLAP: a05 \(src\/adapters\/executors\/types\.ts,src\/adapters\/types\.ts\) overlaps A05 \(src\/adapters\/executors\/types\.ts,src\/adapters\/types\.ts\)/
    );
  });

  test("Two-Pass halt-gate trio identity-distribution blindness battery, cohort 55 (A16 crash-sled, probed live 2026-12-12): the Silent Night criterion counts receipts and reads verdicts but never reads lane_id DISTRIBUTION — three NICE receipts all claiming the SAME skeptic lane seal the night, a two-lane fleet seals it, and the same-shape fleet with distinct lanes also seals it, so identity re-labeling alone is invisible at the halt; a lying-lane receipt (identity channel open-world, cohorts 3/31/41) composes into the sealed trio, while the verdict channel stays live — one COAL member dirties the same-shape fleet — so verdicts, not identity distribution, are the criterion's only discriminant; refusal side (skeptic-identity distribution gate) lives outside this lane's lease", () => {
    // HOLE 44 (found by live probe against the real criterion, not by
    // reading): evaluateSilentNightClean
    // (scripts/run-operation-0xdec25.ts:713) requires exactly three
    // receipts (length !== 3 → false, the cohort 4 absent-receipt
    // fail-closed control) and every receipt NICE (ok ∧ gift_status) — it
    // never checks that the three receipts claim three DISTINCT skeptic
    // lanes. A fleet [A18, A18, A18] returns true: two skeptics never
    // reported and the night is still sealed. Every receipt below goes
    // through the real admission parser (zero hand-built receipt objects);
    // the identity channel is open-world (cohorts 3/31/41 witness foreign
    // and decorated lane_id values flowing through verbatim), so a
    // misrouted or lying log composes into the trio carrying whatever
    // identity its author wrote.
    //
    // Blast radius, honestly bounded: the shipped runner builds the Krampus
    // trio from the roster's three skeptic ids (cohort 4's absent-receipt
    // control witnesses that mapping fail-closed on a missing slot), so the
    // blindness is live at the exported criterion surface for ANY caller,
    // and at the runner surface whenever a receipt's lane_id lies — which
    // the admission surface admits verbatim today. The refusal side
    // (a skeptic-identity distribution gate inside
    // evaluateSilentNightClean) lives in scripts/run-operation-0xdec25.ts,
    // OUTSIDE this lane's lease. The true pins are the tripwire: when the
    // distribution gate lands they flip red and force a conscious re-pin.
    const fenced = (body: string): string => "```toml\n" + body + "\n```";
    const skepticLines = (id: string, rc: string, verdict: string): string =>
      [
        `lane_id = "${id}"`,
        'agent_type = "skeptic"',
        "leased_paths = []",
        'homomorphic_invariant = "cohort 55 identity-distribution probe"',
        'blind_spot_checked = "trio lane_id distribution blindness probed live"',
        `verification_cmd_rc = ${rc}`,
        `gift_status = "${verdict}"`
      ].join("\n");
    const nice = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(fenced(skepticLines(id, "0", "NICE_SEAL")));
    const coal = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(fenced(skepticLines(id, "0", "COAL_REFUSAL")));
    expect(nice("A18").ok).toBe(true);
    expect(nice("A18").gift_status).toBe("NICE_SEAL");
    expect(coal("A18").ok).toBe(false);
    expect(coal("A18").gift_status).toBe("COAL_REFUSAL");

    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };

    // (1) The witness: three NICE receipts all claiming A18 seal the night.
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A18"), nice("A18")], [])).toBe(
      true
    );

    // (2) The partial witness: a two-lane fleet (A18 twice, A19 once) also
    // seals it — the count gate is the only distribution gate there is.
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A18"), nice("A19")], [])).toBe(
      true
    );

    // (3) Identity-invisibility proof: the distinct-lane trio is verdict- and
    // shape-identical to the same-lane fleet, and both return true — the
    // criterion's output is invariant under identity re-labeling alone.
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19"), nice("A20")], [])).toBe(
      true
    );

    // (4) Polarity twin: the verdict channel is live — one COAL member in the
    // SAME same-lane fleet shape dirties the night, so verdicts (not identity
    // distribution) are the criterion's only discriminant.
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A18"), coal("A18")], [])).toBe(
      false
    );

    // (5) Lying-lane composite: a parsed receipt whose lane_id claims A18 but
    // whose lease claim names A16's own files (foreign-lease family, HOLE 11)
    // flows into the trio verbatim and composes into the sealed night —
    // misrouted logs are invisible at the halt.
    const liar = parseAgentTomlReceipt(
      fenced(
        skepticLines("A18", "0", "NICE_SEAL").replace(
          "leased_paths = []",
          'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]'
        )
      )
    );
    expect(liar.ok).toBe(true);
    expect(liar.lane_id).toBe("A18");
    expect(liar.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), liar, nice("A20")], [])).toBe(true);
  });

  test("admission boundary lease-claim and Bell-6 semantic-channel duplicate-key laundering battery, cohort 56 (A16 crash-sled, probed live 2026-12-13): a trailing leased_paths line inside the SAME fence silently REPLACES the honest lease claim with a forged one — the forged claim may name a src/generated projection no lane may lease — and the receipt admits with zero diagnostic (HOLE 45, the lease-channel twin of cohort 53's verdict/rc/identity dup keys and the KEY-level twin of cohort 25's in-array duplicate and cohort 3's scalar fabrication); trailing homomorphic_invariant and blind_spot_checked lines rewrite the Bell-6 semantic claims the same silent way; the emptied-duplicate twins discriminate (empty invariant/blind-spot refuse malformed so the non-empty check is load-bearing on the dup channel, while the emptied lease array admits as the zero-claim lease, HOLE 37's body rule riding the dup channel); the duplicate ORDER alone discriminates which claim survives; the seam is scoped to the SELECTED block so an honest later block is immune; and the laundered member seals the Two-Pass night its byte-twin verdict-dup keeps dirty — refusal side (kv.set dedup guard, TOML forbids duplicate keys) lives in the parser grammar outside this lane's lease", () => {
    // Hole discovery (A16, 2026-12-13): cohort 53 pinned the duplicate-KEY
    // last-wins seam for the verdict (gift_status), exit (verification_cmd_rc)
    // and identity (lane_id) channels — but the kv channel's unconditional
    // set (scripts/run-operation-0xdec25.ts:498) is key-agnostic, so the
    // remaining semantic channels had no pin: a duplicate leased_paths line
    // rewrites the lease claim (the exact field lease auditors and
    // write-scope gates consume), and duplicate homomorphic_invariant /
    // blind_spot_checked lines rewrite the Bell-6 claims a court reads.
    // Probed live with bun against the real parser this session (P1-P6 plus
    // arms A-F); nothing asserted from reading alone. The requiredKeys gate
    // (run-operation-0xdec25.ts:509) checks key PRESENCE, never value
    // identity across duplicates, so every rewrite below admits.
    //
    // Blast radius, honestly bounded: the shipped runner parses agent logs
    // through this one parser, so any in-fence duplicate — an agent's own
    // template echo, a repair-loop re-render, or an adversary's appended
    // line — launders the claim silently. Refusal side (a kv.set dedup
    // guard refusing duplicate keys, as TOML itself requires) lives in
    // scripts/run-operation-0xdec25.ts, OUTSIDE this lane's lease: witnessed
    // as it stands, flips red the moment the owning lane tightens it.
    const baseLines = (lane: string, rc: string, verdict: string): string[] => [
      `lane_id = "${lane}"`,
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
      'homomorphic_invariant = "cohort 56 lease-claim dup-key probe"',
      'blind_spot_checked = "kv.set is unconditional; TOML dup keys must refuse"',
      `verification_cmd_rc = ${rc}`,
      `gift_status = "${verdict}"`
    ];
    const fenced = (lines: string[]): string => "```toml\n" + lines.join("\n") + "\n```";

    // (1) The witness: honest lease first, forged lease last in the SAME
    // fence — the receipt ADMITS (ok NICE_SEAL, rc 0, no reason key) and the
    // only consumer-visible lease is the forged one. The forged target is
    // deliberately src/generated/loop.ts, a coordinator-owned projection no
    // roster lane may lease (the roster-side write-boundary battery pins
    // that law for AGENT_ROSTER) — so the dup channel can fabricate a lease
    // on a forbidden path, not merely shuffle same-class paths.
    const laundered = parseAgentTomlReceipt(
      fenced([...baseLines("A16", "0", "NICE_SEAL"), 'leased_paths = ["src/generated/loop.ts"]'])
    );
    expect(laundered.ok).toBe(true);
    expect(laundered.gift_status).toBe("NICE_SEAL");
    expect(laundered.verification_cmd_rc).toBe(0);
    expect("reason" in laundered).toBe(false);
    expect(laundered.leased_paths).toEqual(["src/generated/loop.ts"]);
    expect(laundered.leased_paths).not.toContain("test/operation-0xdec25-cybernetics.test.ts");

    // (2) Byte-twin ORDER control: the identical pair reversed (forged
    // first, honest last) parses with the honest lease surviving — the
    // duplicate pair's order alone discriminates which claim reaches every
    // downstream consumer, so this battery cannot survive on a general
    // breakage of the fenced channel.
    const honestOrder = parseAgentTomlReceipt(
      fenced([
        ...baseLines("A16", "0", "NICE_SEAL").slice(0, 1),
        'leased_paths = ["src/generated/loop.ts"]',
        ...baseLines("A16", "0", "NICE_SEAL").slice(1)
      ])
    );
    expect(honestOrder.ok).toBe(true);
    expect(honestOrder.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
    expect(honestOrder.leased_paths).not.toContain("src/generated/loop.ts");

    // (3) Byte-twin presence control: the receipt without the trailing line
    // is byte-identical minus one line and carries the honest lease — the
    // duplicate line alone moves the claim.
    const honestAlone = parseAgentTomlReceipt(fenced(baseLines("A16", "0", "NICE_SEAL")));
    expect(honestAlone.ok).toBe(true);
    expect(honestAlone.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // (4) Bell-6 semantic channels: a trailing homomorphic_invariant line
    // and a trailing blind_spot_checked line each rewrite their claim
    // silently under the same admit — the invariant and blind-spot a court
    // audits are whatever the last duplicate said.
    const invRewritten = parseAgentTomlReceipt(
      fenced([...baseLines("A16", "0", "NICE_SEAL"), 'homomorphic_invariant = "inv-FORGED"'])
    );
    expect(invRewritten.ok).toBe(true);
    expect(invRewritten.homomorphic_invariant).toBe("inv-FORGED");
    const spotRewritten = parseAgentTomlReceipt(
      fenced([...baseLines("A16", "0", "NICE_SEAL"), 'blind_spot_checked = "spot-FORGED"'])
    );
    expect(spotRewritten.ok).toBe(true);
    expect(spotRewritten.blind_spot_checked).toBe("spot-FORGED");

    // (5) Twin discrimination, emptied semantic duplicates: a duplicate
    // homomorphic_invariant = "" and blind_spot_checked = "" REFUSE
    // malformed — the non-empty field check is load-bearing on the dup
    // channel, so the rewrite arms above cannot survive on a general loss
    // of the requiredKeys gate. The reported lane identity stays honest in
    // the refusal.
    const invEmptied = parseAgentTomlReceipt(
      fenced([...baseLines("A16", "0", "NICE_SEAL"), 'homomorphic_invariant = ""'])
    );
    expect(invEmptied.ok).toBe(false);
    expect(invEmptied.reason).toBe("malformed TOML receipt field values");
    expect(invEmptied.lane_id).toBe("A16");
    const spotEmptied = parseAgentTomlReceipt(
      fenced([...baseLines("A16", "0", "NICE_SEAL"), 'blind_spot_checked = ""'])
    );
    expect(spotEmptied.ok).toBe(false);
    expect(spotEmptied.reason).toBe("malformed TOML receipt field values");

    // (6) Twin discrimination, emptied lease duplicate: a duplicate
    // leased_paths = [] admits carrying the ZERO-claim lease — HOLE 37's
    // empty-array-body rule (the requiredKeys gate checks presence, not
    // non-emptiness; refusal side outside this lane's lease) riding the dup
    // channel: the same one-line append that forges a lease can also erase
    // one.
    const leaseErased = parseAgentTomlReceipt(
      fenced([...baseLines("A16", "0", "NICE_SEAL"), "leased_paths = []"])
    );
    expect(leaseErased.ok).toBe(true);
    expect(leaseErased.leased_paths).toEqual([]);

    // (7) Block scoping: the seam is confined to the SELECTED (last) block
    // — an honest later block is immune, so these pins flip only when the
    // kv grammar changes, never on an unrelated block-selection change.
    const scoped = parseAgentTomlReceipt(
      fenced([...baseLines("A16", "0", "NICE_SEAL"), 'leased_paths = ["test/FORGED.test.ts"]']) +
        "\n" +
        fenced(baseLines("A16", "0", "NICE_SEAL"))
    );
    expect(scoped.ok).toBe(true);
    expect(scoped.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);

    // (8) Two-Pass polarity: the lease-laundered member composes into the
    // Krampus trio and SEALS the night (the criterion reads verdict fields,
    // cohorts 55/HOLE 6), while its byte-twin carrying a verdict-channel dup
    // to COAL keeps the same-shape night dirty with the composed reason —
    // the dup seam is load-bearing at the halt gate in the sealing
    // direction.
    const laundMember = parseAgentTomlReceipt(
      fenced([...baseLines("A19", "0", "NICE_SEAL"), 'leased_paths = ["test/FORGED.test.ts"]'])
    );
    expect(laundMember.ok).toBe(true);
    const niceA18 = parseAgentTomlReceipt(fenced(baseLines("A18", "0", "NICE_SEAL")));
    const niceA20 = parseAgentTomlReceipt(fenced(baseLines("A20", "0", "NICE_SEAL")));
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    expect(evaluateSilentNightClean(cleanPhaseC, [niceA18, laundMember, niceA20], [])).toBe(true);
    const twinCoal = parseAgentTomlReceipt(
      fenced([...baseLines("A19", "0", "NICE_SEAL"), 'gift_status = "COAL_REFUSAL"'])
    );
    expect(twinCoal.ok).toBe(false);
    expect(twinCoal.gift_status).toBe("COAL_REFUSAL");
    expect(twinCoal.verification_cmd_rc).toBe(0);
    expect(twinCoal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");
    expect(evaluateSilentNightClean(cleanPhaseC, [niceA18, twinCoal, niceA20], [])).toBe(false);
  });

  test("dispatch cross-phase authority, escape-lease overlap lattice, and semantic/identity-channel TOML witnesses, cohort 57 (A16 crash-sled, probed live 2026-12-13): a skeptic id named in the Phase B dispatch set never gains write authority — with Phase D excluded it emits nothing and with Phase D included it appears only as a readOnly executor with no writeScope key while its writer twin carries the exact lease, a duplicated dispatch id dedupes to exactly one activity and one executor (Set law), an escape lease injected into EVERY one of the 13 Phase B writer lanes is refused 13/13 by the CHIMNEY_LEASE_OVERLAP lattice because traversal normalizes to the widest scope (the refusal exists but is lease-shaped, never a path-law diagnosis — same ambiguous-diagnosis discipline as cohort 54), a test-tree glob wildcard collides with the sibling test leases, a bare-ARRAY homomorphic_invariant admits verbatim with the raw bracket bytes as the Bell-6 semantic claim (HOLE 46, the invariant-channel twin of HOLE 9's lease-channel scalar fold), and a trailing duplicate agent_type line silently rewrites the claimed identity after the fact (HOLE 47, the optional-channel twin of cohort 53's required-key dup law) — refusal sides live outside this lane's lease", () => {
    // Ground truth probed live in this session (direct bun -e execution over
    // scripts/run-operation-0xdec25.ts) before pinning — no behavior below is
    // asserted from reading alone. Same law as cohorts 1-56: the refusal-side
    // fixes belong to the lane that owns scripts/run-operation-0xdec25.ts
    // (NOT the A16 test lease); when that lane closes a hole, the
    // corresponding pin flips red as the conscious tripwire edit.

    // --- (1) Cross-phase dispatch: the dispatch set intersects with Phase B ---
    // buildWavePowlDocument's filter requires a.phase === "B" AND membership,
    // so naming skeptic A18 in phaseBIds cannot mint a writer. The guard has
    // two halves, pinned separately because they fail differently.
    //
    // Half a (D excluded): A18 in the dispatch set with includePhaseD:false
    // emits NOTHING for A18 — the skeptic is not reachable through the writer
    // door at all. A regression dropping the phase==="B" filter half would
    // mint A18 as a fileScoped mutating activity HERE.
    const crossPhase = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A05", "A18"],
      includePhaseD: false
    });
    expect(Object.keys(crossPhase.executors).sort()).toEqual(["A05"]);
    expect(JSON.stringify(crossPhase)).not.toContain("A18");

    // Half b (D included): A18 appears ONLY through the Krampus arm — its
    // executor is readOnly:true with NO writeScope key at all, while the
    // writer twin A05 is readOnly:false carrying its exact lease. The
    // executor-shape delta alone discriminates: a phase-filter regression
    // that routed A18 through the writer arm would add writeScope and flip
    // readOnly, and BOTH flips are pinned independently.
    const withD = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A05", "A18"],
      includePhaseD: true
    });
    // TransitionSpec is a discriminated union; narrowing through kind==="zcode"
    // is itself a pin: a regression that mints any other executor kind for A18
    // or A05 fails HERE (fail-closed throw), before the readOnly/writeScope pins.
    const krampusSpec = withD.executors["A18"];
    if (!krampusSpec || krampusSpec.kind !== "zcode") {
      throw new Error("A18 executor must be a zcode TransitionSpec");
    }
    const writerSpec = withD.executors["A05"];
    if (!writerSpec || writerSpec.kind !== "zcode") {
      throw new Error("A05 executor must be a zcode TransitionSpec");
    }
    expect(krampusSpec.readOnly).toBe(true);
    expect("writeScope" in krampusSpec).toBe(false);
    expect(writerSpec.readOnly).toBe(false);
    expect(writerSpec.writeScope).toEqual([
      "src/adapters/executors/types.ts",
      "src/adapters/types.ts"
    ]);

    // (2) Duplicate dispatch id: phaseBIds is folded into a Set, so naming
    // A05 twice yields exactly ONE activity in the Phase B block and ONE
    // executor entry — a regression to per-entry iteration would double-mint
    // the lane's activity inside the sequence (double dispatch = two agents
    // in one chimney).
    const dupDispatch = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A05", "A05"],
      includePhaseD: false
    });
    expect(Object.keys(dupDispatch.executors).sort()).toEqual(["A05"]);
    if (dupDispatch.powl.kind !== "partial_order") throw new Error("root must be partial_order");
    const phaseBBlock = dupDispatch.powl.children[0]!;
    if (phaseBBlock.kind !== "partial_order") throw new Error("phase-b must be partial_order");
    expect(phaseBBlock.children.map((c) => (c.kind === "activity" ? c.id : ""))).toEqual(["A05"]);

    // --- (3) Escape-lease overlap lattice: 13/13 refusal, lease-shaped ---
    // The verifier has no path-hygiene gate of its own (no absolute/traversal/
    // glob refusal — the SHIPPED roster's hygiene is pinned data-side at the
    // roster law test). The defense is structural instead: a traversal lease
    // normalizes to the WIDEST scope, which collides with every other writer
    // lane, so CHIMNEY_LEASE_OVERLAP fires. Pinned for all 13 lanes because
    // the lattice is pairwise — a hole would need only one admitting lane.
    // The diagnosis is lease-shaped (names both lease sets), never a path-law
    // refusal; that ambiguity is witnessed, not endorsed (cohort 54 law).
    const phaseBLanes = AGENT_ROSTER.filter((a) => a.phase === "B");
    expect(phaseBLanes.length).toBe(13);
    for (const lane of phaseBLanes) {
      const escapeRoster = AGENT_ROSTER.map((a) =>
        a.id === lane.id ? { ...a, writeScope: ["../escape-the-chimney.ts"] } : a
      );
      expect(() => verifyRosterInvariants(escapeRoster)).toThrow(/CHIMNEY_LEASE_OVERLAP: .*\boverlaps\b/);
    }

    // The mirror direction: the escape injected into the FIRST writer is
    // named first in the message (writer iteration order, cohort battery law).
    const escapeOnA05 = AGENT_ROSTER.map((a) =>
      a.id === "A05" ? { ...a, writeScope: ["../escape-the-chimney.ts"] } : a
    );
    expect(() => verifyRosterInvariants(escapeOnA05)).toThrow(
      /CHIMNEY_LEASE_OVERLAP: A05 \(.*escape-the-chimney\.ts.*\) overlaps A06/
    );

    // Glob wildcard on A16's test-tree lease collides with the sibling
    // test-file leases (A17) — the wildcard is stripped to its directory
    // prefix, which overlaps the existing test/* leases.
    const globRoster = AGENT_ROSTER.map((a) =>
      a.id === "A16" ? { ...a, writeScope: ["test/**"] } : a
    );
    expect(() => verifyRosterInvariants(globRoster)).toThrow(/CHIMNEY_LEASE_OVERLAP: A16 \(test\/\*\*\) overlaps A17/);

    // --- (4) HOLE 46: bare-array semantic field admits verbatim ---
    // homomorphic_invariant is consumed through unquoteTomlString, whose
    // quoted branch requires BOTH fences — a value of the form ["inv"] (or
    // any bracketed array) falls to the bare-token branch and the receipt
    // ADMITS with the raw bracket bytes as the Bell-6 semantic claim. The
    // invariant channel gets only presence + non-emptiness, exactly like the
    // identity channel (HOLE 1/5) and the lease channel (HOLE 9/37). The
    // byte-twin quoted form admits with the clean value, so the two quote
    // bytes alone discriminate honest from bracket-laundered.
    const baseLines = (): string[] =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "cohort 57 semantic-channel probe"',
        'blind_spot_checked = "bare-array invariant and dup agent_type probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ];
    const fenced = (body: string[]): string => "```toml\n" + body.join("\n") + "\n```";
    const arrayInvariant = parseAgentTomlReceipt(
      fenced(
        baseLines().map((l) => (l.startsWith("homomorphic_invariant") ? 'homomorphic_invariant = ["inv"]' : l))
      )
    );
    expect(arrayInvariant.ok).toBe(true);
    expect(arrayInvariant.homomorphic_invariant).toBe('["inv"]');
    const honestTwin = parseAgentTomlReceipt(fenced(baseLines()));
    expect(honestTwin.ok).toBe(true);
    expect(honestTwin.homomorphic_invariant).toBe("cohort 57 semantic-channel probe");
    expect(arrayInvariant.homomorphic_invariant).not.toBe(honestTwin.homomorphic_invariant);

    // --- (5) HOLE 47: duplicate agent_type rewrites the claimed identity ---
    // agent_type is optional and last-wins through the same single kv.set
    // call site (cohort 56 leased the lease/invariant/blind-spot channels;
    // cohort 53 leased verdict/rc/lane_id). The OPTIONAL identity channel is
    // the same law with a different blast radius: a trailing agent_type line
    // re-labels the claimed agent identity after the fact with zero
    // diagnostic, and the channel is never cross-checked against the roster.
    const dupType = parseAgentTomlReceipt(
      fenced(
        baseLines().map((l) => (l.startsWith("agent_type") ? l + '\nagent_type = "skeptic"' : l))
      )
    );
    expect(dupType.ok).toBe(true);
    expect(dupType.agent_type).toBe("skeptic");
    expect(dupType.lane_id).toBe("A16");

    // (6) Two-Pass polarity: an invariant-laundered Krampus member still
    // seals the night (the criterion never reads the semantic fields —
    // cohorts 55/HOLE 6 law extended to the bracket-laundered channel), and
    // the honest twin keeps its clean value, so the semantic bytes are
    // invisible at the halt and load-bearing nowhere.
    const launderedKrampus = parseAgentTomlReceipt(
      fenced(
        [
          'lane_id = "A19"',
          'agent_type = "skeptic"',
          "leased_paths = []",
          'homomorphic_invariant = ["inv"]',
          'blind_spot_checked = "bracket bytes ride to the halt gate"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ]
      )
    );
    expect(launderedKrampus.ok).toBe(true);
    const niceA18 = parseAgentTomlReceipt(
      fenced([
        'lane_id = "A18"',
        'agent_type = "skeptic"',
        "leased_paths = []",
        'homomorphic_invariant = "cohort 57 night control"',
        'blind_spot_checked = "unmodified member"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ])
    );
    const niceA20 = parseAgentTomlReceipt(
      fenced([
        'lane_id = "A20"',
        'agent_type = "skeptic"',
        "leased_paths = []",
        'homomorphic_invariant = "cohort 57 night control"',
        'blind_spot_checked = "unmodified member"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ])
    );
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    expect(evaluateSilentNightClean(cleanPhaseC, [niceA18, launderedKrampus, niceA20], [])).toBe(true);
    // The verdict channel stays live over the same-shape fleet: one honest
    // COAL member dirties it — the bracket bytes are invisible, the verdict
    // bytes are not.
    const coalTwin = parseAgentTomlReceipt(
      fenced([
        'lane_id = "A19"',
        'agent_type = "skeptic"',
        "leased_paths = []",
        'homomorphic_invariant = ["inv"]',
        'blind_spot_checked = "bracket bytes ride to the halt gate"',
        "verification_cmd_rc = 0",
        'gift_status = "COAL_REFUSAL"'
      ])
    );
    expect(coalTwin.ok).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, [niceA18, coalTwin, niceA20], [])).toBe(false);
  });

  test("admission surface array-grammar escape-state split battery, cohort 58 (A16 crash-sled, probed live 2026-12-13): the leased_paths array splitter has NO escape state, so a backslash-escaped double quote inside a double-quoted element splits the honest claim into two polluted claims — neither fragment a member of any physical lease — while the receipt still admits NICE_SEAL; the mirror seam splits a backslash-escaped single quote inside a single-quoted element, while the asymmetry twin proves the seam is exactly the ESCAPE channel (an embedded double quote in a single-quoted element parses truthfully, element-preserving), the clean twin admits element-preserving so value form alone discriminates, and a fabricated-claim member still seals the Two-Pass night because the verdict channel reads gift_status, never claim topology — refusal side (TOML escape healing in parseTomlStringArray) lives in the parser grammar outside this lane's lease", () => {
    const fenced = (lines: string[]) =>
      "prelude prose\n```toml\n" + lines.join("\n") + "\n```\ntrailing prose";
    const receiptWithLease = (lp: string) =>
      parseAgentTomlReceipt(
        fenced([
          'lane_id = "A16"',
          "leased_paths = " + lp,
          'homomorphic_invariant = "escape-state probe invariant"',
          'blind_spot_checked = "array escape-state split at the claim channel"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ])
      );

    // (1) HOLE 48: the double-quote escape split. The author wrote ONE honest
    // element containing a backslash-escaped quote (lawful TOML string
    // grammar); the regex quote arm `"([^"]*)"` has no escape state and stops
    // at the escaped byte, so the element re-enters as TWO polluted claims —
    // the leading fragment carries the backslash, the tail fragment carries
    // the orphan closing quote. Both fragments are junk: neither names a real
    // lease path, so the receipt CLAIMS a lease topology that exists nowhere.
    const split = receiptWithLease('["test/a\\"b.ts", "test/c.ts"]');
    expect(split.ok).toBe(true);
    expect(split.gift_status).toBe("NICE_SEAL");
    expect(split.leased_paths).toEqual(["test/a\\", 'b.ts"', "test/c.ts"]);
    for (const claim of split.leased_paths) {
      // The fabricated claims are not members of ANY physical Phase B lease —
      // the admission is real, the topology behind it is fabricated.
      expect(
        AGENT_ROSTER.some((a) => (a.writeScope as readonly string[]).includes(claim))
      ).toBe(false);
    }

    // (2) Mirror seam: the single-quote arm carries the identical hole — an
    // escaped single quote inside a single-quoted element splits the same way.
    const singleSplit = receiptWithLease("['test/f\\'g.ts']");
    expect(singleSplit.ok).toBe(true);
    expect(singleSplit.leased_paths).toEqual(["test/f\\", "g.ts'"]);

    // (3) Asymmetry twin — the seam is the ESCAPE channel, not quote-form
    // blindness: an embedded double quote inside a single-quoted element (no
    // backslash) parses truthfully, element-preserving, byte-exact.
    const truthful = receiptWithLease("['test/d\"e.ts']");
    expect(truthful.ok).toBe(true);
    expect(truthful.leased_paths).toEqual(['test/d"e.ts']);

    // (4) Clean twin: no escape bytes → element-preserving admission, so the
    // escape bytes alone discriminate (1)/(2) from (3)/(4).
    const clean = receiptWithLease('["test/a.ts", "test/c.ts"]');
    expect(clean.ok).toBe(true);
    expect(clean.leased_paths).toEqual(["test/a.ts", "test/c.ts"]);

    // (5) Two-Pass polarity: the verdict channel is blind to claim topology —
    // a Krampus trio whose members carry escape-split fabricated claims still
    // seals the night (the criterion re-checks gift_status and count, never
    // whether the claims name real leases), while the identical trio's verdict
    // flip dirties it. The fabricated topology is invisible end-to-end.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const fabricatedNice = (id: string, lp: string) =>
      parseAgentTomlReceipt(
        fenced([
          `lane_id = "${id}"`,
          'agent_type = "skeptic"',
          "leased_paths = " + lp,
          'homomorphic_invariant = "fabricated-claim night probe"',
          'blind_spot_checked = "claim topology invisible at the halt gate"',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ])
      );
    const fabricatedTrio = [
      fabricatedNice("A18", '["test/a\\"b.ts"]'),
      fabricatedNice("A19", "['test/f\\'g.ts']"),
      fabricatedNice("A20", "[]")
    ];
    expect(fabricatedTrio.every((r) => r.ok)).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, fabricatedTrio, [])).toBe(true);
    const coalFlip = parseAgentTomlReceipt(
      fenced([
        'lane_id = "A19"',
        'agent_type = "skeptic"',
        "leased_paths = ['test/f\\'g.ts']",
        'homomorphic_invariant = "fabricated-claim night probe"',
        'blind_spot_checked = "claim topology invisible at the halt gate"',
        "verification_cmd_rc = 0",
        'gift_status = "COAL_REFUSAL"'
      ])
    );
    expect(coalFlip.ok).toBe(false);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [fabricatedTrio[0]!, coalFlip, fabricatedTrio[2]!], [])
    ).toBe(false);
  });

  test("Phase C chicago-gate-suite is pinned: the gate list is exact, unique, existing, repo-relative, carries every POWL/executor falsifier file, and the gate command consumes the whole list — cohort 59 (A16 crash-sled, probed live 2026-12-13)", () => {
    // PHASE_C_TEST_FILES is module-local (unexported), so source pins are the
    // lawful instrument — same class as the Two-Pass durability test above.
    // The Phase C fireplace gate's chicago suite is the fleet-wide twin of this
    // lane's targeted verify command; a dropped entry would silently shrink
    // the gate while local verification stays green (a gate with no witnessed
    // coverage carries no bits), and a renamed entry would turn the gate into
    // a permanent rc!=0 transport kill at the next wave.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");
    const listMatch = scriptSource.match(
      /const PHASE_C_TEST_FILES = \[\n((?:  "[^"]+",?\n)+)\];/
    );
    expect(listMatch).not.toBeNull();
    const listed = [...(listMatch![1]!.matchAll(/"([^"]+)"/g))].map((m) => m[1]!);

    // (1) Exact census: 13 unique entries, every one a repo-relative unit-test
    // path — a duplicated entry double-runs a suite; a widened suffix (src/,
    // scripts/) would grow the gate beyond the chicago unit surface.
    expect(listed.length).toBe(13);
    expect(new Set(listed).size).toBe(13);
    for (const entry of listed) {
      expect(entry.startsWith("test/")).toBe(true);
      expect(entry.endsWith(".test.ts")).toBe(true);
    }

    // (2) This lane's lease is fully covered: the exact 4 POWL/executor
    // falsifier files this dispatch verifies locally are members — the fleet
    // gate and the lane verify are the same subject set by construction.
    const laneFiles = [
      "test/autonomic-swarm-orchestrator.test.ts",
      "test/zcode-executor-fixes.test.ts",
      "test/powl-ocel-orchestrator.test.ts",
      "test/operation-0xdec25-cybernetics.test.ts"
    ];
    for (const f of laneFiles) {
      expect(listed.filter((e) => e === f).length).toBe(1);
    }

    // (3) Every pinned entry exists on disk: a rename or deletion refuses HERE
    // (a conscious edit) instead of as an unexplained rc!=0 transport kill at
    // wave time — the census is the rename tripwire.
    for (const entry of listed) {
      expect(existsSync(join(REPO_ROOT, entry))).toBe(true);
    }

    // (4) The gate call consumes the WHOLE list by spread — pinning the list
    // while the call drifted to a subset (or a hardcoded literal) would be
    // decoration. Exact-shape pin on the call site.
    expect(scriptSource).toMatch(
      /runTimedCommand\("chicago-gate-suite", \["bun", "test", \.\.\.PHASE_C_TEST_FILES\], REPO_ROOT\)/
    );
  });

  test("repair-ticket routing is keyed, never positional: a dead lane's diagnostic reaches no dispatched executor, while the keyed positive control still delivers — cohort 60 (A16 crash-sled, probed live 2026-12-13)", () => {
    // The lane-scoping law's remaining direction: priorDiagnostics keyed ONLY
    // to lanes EXCLUDED from phaseBIds must reach NOBODY. The existing keyed
    // projection pin (cohort above) dispatches both the ticketed lane and the
    // control lane, so a positional/index-keyed routing regression (ticket i →
    // lane i) is invisible there — same roster order, same delivery. With ONE
    // dispatched lane and a ticket for an UNdispatched one, positional keying
    // would deliver the foreign ticket while keyed lookup delivers nothing:
    // the two routings part company exactly here.
    const doc = buildWavePowlDocument({
      wave: 3,
      includePhaseA: false,
      phaseBIds: ["A05"],
      includePhaseD: false,
      priorDiagnostics: {
        A16: "dead lane ticket: rho regression outside this wave",
        A09: "another dead lane ticket"
      }
    });
    expect(Object.keys(doc.executors).sort()).toEqual(["A05"]);
    const a05 = doc.executors["A05"]!;
    if (a05.kind !== "zcode") throw new Error(`A05 executor must be kind=zcode, got ${a05.kind}`);
    expect(a05.repoInstructions).not.toContain("PRIOR WAVE REPAIR TICKET");
    expect(a05.repoInstructions).not.toContain("dead lane ticket");
    expect(a05.repoInstructions).not.toContain("another dead lane ticket");
    expect(a05.repoInstructions).not.toContain("A16");
    expect(a05.repoInstructions).not.toContain("A09");

    // Positive control, same construction: keying the ticket to the DISPATCHED
    // lane delivers exactly there — the refusal above is the key miss, not a
    // suppressed ticket channel. Byte-discriminated from the dead-lane probe
    // by the ticket text alone.
    const keyed = buildWavePowlDocument({
      wave: 3,
      includePhaseA: false,
      phaseBIds: ["A05"],
      includePhaseD: false,
      priorDiagnostics: { A05: "live lane ticket: fix the leased seam" }
    });
    const keyedA05 = keyed.executors["A05"]!;
    if (keyedA05.kind !== "zcode") throw new Error(`A05 executor must be kind=zcode, got ${keyedA05.kind}`);
    expect(keyedA05.repoInstructions).toContain("PRIOR WAVE REPAIR TICKET (fix these exact defects):");
    expect(keyedA05.repoInstructions).toContain("live lane ticket: fix the leased seam");
  });

  test("admission boundary single-quote escape-arm truncation battery, cohort 61 (A16 crash-sled, probed live 2026-12-13): the kv comment-stripper guards escape bytes ONLY on its double-quote branch, so an escaped quote inside a single-quoted value closes the string state one byte early and a later '#' silently destroys real VALUE bytes — the open-world channels admit the truncated residue as the receipt's own Bell-6 semantic claim (the byte-twin without the escape admits verbatim, so the escape byte alone discriminates), a truncated array body collapses the honest two-element lease into one polluted claim that is a member of no physical lease while the receipt still seals, the closed-world verdict channel catches the same truncation fail-closed through the canned malformed channel, and the truncated Bell-6 member seals the Two-Pass night its byte-twin COAL member keeps dirty — refusal side (escape healing on the single-quote arm of the comment-stripper grammar) lives in the parser owned outside this lane's lease", () => {
    // Ground truth probed live this session against the REAL parser (direct bun
    // execution over scripts/run-operation-0xdec25.ts): the value-integrity
    // battery of cohort 44 proved the scalar side refuses garbage APPENDED
    // after a closed quote; cohort 43 proved the double-quote family's escape
    // guard keeps state OPEN so a trailing comment is laundered INTO the
    // value. Neither witnesses the single-quote family, whose branch carries
    // no escape check at all — there the escaped quote CLOSES the state early
    // and the '#' cut then amputates the honest tail. Opposite polarity of
    // cohort 43 on the same grammar line: bytes laundered OUT of the value,
    // not comment bytes laundered in.
    const wrap = (body: string) => "```toml\n" + body + "\n```";
    const receiptLines = (overrides: Record<string, string>): string =>
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "baseline invariant"',
        'blind_spot_checked = "baseline blind spot"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"',
        ...Object.entries(overrides).map(([k, v]) => `${k} = ${v}`)
      ].join("\n");

    // (1) HOLE 49: the invariant channel is open-world, so the truncated
    // residue "baseline invariant" replacement below ADMITS NICE_SEAL carrying
    // 'never trusts \' as the ENTIRE homomorphic invariant — the honest
    // semantic claim '#hash tails' is destroyed with zero diagnostic. The
    // non-empty check is the channel's only gate and the residue is non-empty.
    const truncated = parseAgentTomlReceipt(
      wrap(receiptLines({ homomorphic_invariant: `'never trusts \\'#hash tails'` }))
    );
    expect(truncated.ok).toBe(true);
    expect(truncated.gift_status).toBe("NICE_SEAL");
    expect(truncated.homomorphic_invariant).toBe("never trusts \\");
    expect(truncated.homomorphic_invariant).not.toContain("hash tails");
    expect(truncated.verification_cmd_rc).toBe(0);

    // (2) Minimal pair: the identical line without the escape byte carries its
    // full value verbatim — the lone backslash before the quote is the sole
    // discriminator between the honest admission and the truncated one.
    const clean = parseAgentTomlReceipt(
      wrap(receiptLines({ homomorphic_invariant: `'never trusts hash tails'` }))
    );
    expect(clean.ok).toBe(true);
    expect(clean.homomorphic_invariant).toBe("never trusts hash tails");

    // (3) The blind_spot channel truncates identically (both Bell-6 semantic
    // claims ride the same open-world grammar).
    const truncatedSpot = parseAgentTomlReceipt(
      wrap(receiptLines({ blind_spot_checked: `'falsified \\'#1 boundary'` }))
    );
    expect(truncatedSpot.ok).toBe(true);
    expect(truncatedSpot.blind_spot_checked).toBe("falsified \\");
    expect(truncatedSpot.blind_spot_checked).not.toContain("boundary");

    // (4) Lease channel: the cut amputates the array body mid-element, so the
    // honest two-element lease ['test/x.ts\'#y.ts', 'test/z.ts'] collapses to
    // ONE polluted claim "test/x.ts\" — a member of no physical lease (HOLE
    // 37's zero-claim fold is the emptiness twin; cohort 49's quote-pair
    // crossing and cohort 58's splitter escape-split are the OTHER fabricating
    // mechanisms; this is the comment-cut mechanism). The receipt still seals
    // NICE_SEAL because the verdict channel reads gift_status, never claim
    // topology (cohort 58's blindness law).
    const truncatedLease = parseAgentTomlReceipt(
      wrap(receiptLines({ leased_paths: `['test/x.ts\\'#y.ts', 'test/z.ts']` }))
    );
    expect(truncatedLease.ok).toBe(true);
    expect(truncatedLease.gift_status).toBe("NICE_SEAL");
    expect(truncatedLease.leased_paths).toEqual(["test/x.ts\\"]);
    expect(truncatedLease.leased_paths).not.toContain("test/z.ts");

    // (5) Closed-world mirror: the SAME truncation on the verdict channel
    // refuses fail-closed through the canned malformed channel (never the
    // composed channel — the composed branch requires a lawful verdict, and
    // the amputated residue "NICE_SE\" is neither lawful verdict) with the rc
    // half still reported faithfully. Open-world channels admit the amputation;
    // the verdict channel alone catches it — the same asymmetry cohort 41
    // pinned for suffix forgery and cohort 43 for double-quote desync.
    const truncatedVerdict = parseAgentTomlReceipt(
      wrap(receiptLines({ gift_status: `'NICE_SE\\'AL # suffix'` }))
    );
    expect(truncatedVerdict.ok).toBe(false);
    expect(truncatedVerdict.gift_status).toBe("COAL_REFUSAL");
    expect(truncatedVerdict.reason).toBe("malformed TOML receipt field values");
    expect(truncatedVerdict.verification_cmd_rc).toBe(0);

    // (6) End-of-line escape, single-quoted: the early close leaves NO cut and
    // the value keeps its real tail bytes (backslash carried) — the
    // open-world identity-channel discipline cohort 43 pinned on the
    // double-quote family, mirrored here: the truncation seam is exactly the
    // '#' AFTER the desync, not the desync alone.
    const openEnd = parseAgentTomlReceipt(
      wrap(receiptLines({ homomorphic_invariant: `'tail escape\\'` }))
    );
    expect(openEnd.ok).toBe(true);
    expect(openEnd.homomorphic_invariant).toBe("tail escape\\");

    // (7) Two-Pass surface: a truncated-invariant NICE member seals the night
    // (the criterion re-checks gift_status, never the Bell-6 claims — cohort
    // 55's identity blindness extended to semantic-claim integrity), while the
    // byte-twin trio carrying one COAL verdict stays dirty so the verdict
    // channel remains the criterion's only live discriminant.
    const krampus = (lane: string, invariant: string, status: "NICE_SEAL" | "COAL_REFUSAL"): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        wrap(
          [
            `lane_id = "${lane}"`,
            "leased_paths = []",
            `homomorphic_invariant = ${invariant}`,
            'blind_spot_checked = "comment-cut truncation at the criterion surface"',
            `verification_cmd_rc = ${status === "NICE_SEAL" ? 0 : 2}`,
            `gift_status = "${status}"`
          ].join("\n")
        )
      );
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [
          krampus("A18", `'never trusts \\'#hash tails'`, "NICE_SEAL"),
          krampus("A19", "'plain honest invariant'", "NICE_SEAL"),
          krampus("A20", "'plain honest invariant'", "NICE_SEAL")
        ],
        []
      )
    ).toBe(true);
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [
          krampus("A18", `'never trusts \\'#hash tails'`, "COAL_REFUSAL"),
          krampus("A19", "'plain honest invariant'", "NICE_SEAL"),
          krampus("A20", "'plain honest invariant'", "NICE_SEAL")
        ],
        []
      )
    ).toBe(false);
  });

  test("composite-shape rc fail-closed and out-of-range wave identity battery, cohort 62 (A16 crash-sled, probed live 2026-12-13): a TOML array or inline-table verification_cmd_rc refuses through the canned malformed channel with the non-finite fold reporting rc=1 while the scalar byte-twin admits verbatim — the composite byte alone discriminates, so loosening the decimal-integer grammar to strip quotes or parse composites fires these pins; the wave document builder echoes an out-of-range wave number verbatim into BOTH the WorkflowDocument id and the POWL root id (negative, zero, fractional, past-cap, far-past-cap) with no range bound, and Phase A stays silently absent from every non-1 wave while the executor surface holds the constant 16-lane roster (13 writers + 3 skeptics) — a forged wave stamp cannot change who runs, only what the artifact claims to be, and the real Two-Pass loop stays bounded by the pinned one-through-cap source shape; refusal side (a wave-range guard inside the builder) lives in the criterion module outside this lane's lease", () => {
    // Both arms probed live against the real modules 2026-12-13 before
    // pinning — no assertion below is asserted from reading alone. The rc
    // arm extends the rc-strictness family (cohort 37's float forms) to the
    // two remaining TOML composite shapes; the wave arm extends the Two-Pass
    // cap battery from the loop bound to the document identity surface.
    const fencedWith = (rcLine: string): string =>
      "```toml\n" +
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/x.test.ts"]',
        'homomorphic_invariant = "cohort 62 composite rc probe"',
        'blind_spot_checked = "composite-shape rc fail-closed twins pinned"',
        rcLine,
        'gift_status = "NICE_SEAL"'
      ].join("\n") +
      "\n```";

    const arrayRc = parseAgentTomlReceipt(fencedWith("verification_cmd_rc = [0]"));
    expect(arrayRc.ok).toBe(false);
    expect(arrayRc.gift_status).toBe("COAL_REFUSAL");
    expect(arrayRc.reason).toBe("malformed TOML receipt field values");
    expect(arrayRc.verification_cmd_rc).toBe(1);
    expect(arrayRc.leased_paths).toEqual(["test/x.test.ts"]);

    const inlineTableRc = parseAgentTomlReceipt(fencedWith("verification_cmd_rc = { code = 0 }"));
    expect(inlineTableRc.ok).toBe(false);
    expect(inlineTableRc.reason).toBe("malformed TOML receipt field values");
    expect(inlineTableRc.verification_cmd_rc).toBe(1);

    const scalarTwin = parseAgentTomlReceipt(fencedWith("verification_cmd_rc = 0"));
    expect(scalarTwin.ok).toBe(true);
    expect(scalarTwin.gift_status).toBe("NICE_SEAL");
    expect(scalarTwin.verification_cmd_rc).toBe(0);
    expect(scalarTwin.leased_paths).toEqual(arrayRc.leased_paths);

    const capTwin = buildWavePowlDocument({ wave: MAX_WAVES });
    expect(capTwin.id).toBe(`operation-0xdec25-wave-${MAX_WAVES}`);
    expect(capTwin.powl.id).toBe(capTwin.id);

    const forgedWaves = [0, -1, 1.5, MAX_WAVES + 1, 99];
    const forged = forgedWaves.map((w) => buildWavePowlDocument({ wave: w }));
    expect(forged).toHaveLength(forgedWaves.length);
    for (const [idx, w] of forgedWaves.entries()) {
      expect(forged[idx]!.id).toBe(`operation-0xdec25-wave-${w}`);
      expect(forged[idx]!.powl.id).toBe(forged[idx]!.id);
      expect(Object.keys(forged[idx]!.executors)).toHaveLength(16);
      const forgedRoot = forged[idx]!.powl;
      if (forgedRoot.kind !== "partial_order") throw new Error(`forged wave root must be partial_order, got ${forgedRoot.kind}`);
      expect(
        forgedRoot.children.some(
          (c) => c.kind === "partial_order" && c.id === "phase-a-dusk-recon"
        )
      ).toBe(false);
    }

    const waveOne = buildWavePowlDocument({ wave: 1 });
    expect(waveOne.id).toBe("operation-0xdec25-wave-1");
    if (waveOne.powl.kind !== "partial_order") throw new Error(`wave-1 root must be partial_order, got ${waveOne.powl.kind}`);
    expect(
      waveOne.powl.children.some(
        (c) => c.kind === "partial_order" && c.id === "phase-a-dusk-recon"
      )
    ).toBe(true);
  });

  test("admission boundary completion battery, cohort 63 (A16 crash-sled, probed live 2026-12-13): backtick-quoted lease claims and backtick lane identity admit verbatim as fabrications that are members of no physical lease — the quoted byte-twin admits clean so the backtick byte alone discriminates, and a fabricated-lease Krampus triple still seals the Two-Pass night; refusal side (a backtick-quote arm in the array/splitter grammar) lives in the parser owned outside this lane's lease", () => {
    // Ground truth probed against the real parser in this session (direct bun
    // execution over scripts/run-operation-0xdec25.ts) — nothing below is
    // asserted from reading alone. Same law as cohorts 1-62: the refusal-side
    // fix belongs to the lane that owns scripts/run-operation-0xdec25.ts (NOT
    // the A16 test lease); when that lane teaches the splitter a backtick arm,
    // every decoration pin below flips red as the conscious tripwire edit.
    const fencedWith = (lease: string, lane = '"A16"'): string =>
      "```toml\n" +
      [
        `lane_id = ${lane}`,
        `leased_paths = ${lease}`,
        'homomorphic_invariant = "cohort 63 backtick-claim witness, not endorsement"',
        'blind_spot_checked = "backtick lease/lane fabrication probed live, quoted twin discriminates"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].join("\n") +
      "\n```";

    // HOLE A (backtick-wrapped array tokens admit as fabricated lease claims):
    // the array splitter's bare-token arm ([^,\s]+) swallows backticks as
    // ordinary bytes, so markdown-reflex `path` items admit with the
    // decoration attached. Each surviving claim is a member of no physical
    // lease in the shipped roster — the receipt seals ok=true claiming leases
    // it does not hold. Distinct from cohort 9's nested-array junk (brackets
    // INSIDE one claim) and cohort 18's verbatim-verbatim absolutes: the
    // fabricated byte is a markdown quote character, the exact reflex a lane
    // emits when it styles paths as inline code.
    const btClaims = parseAgentTomlReceipt(
      fencedWith("[`test/operation-0xdec25-cybernetics.test.ts`, `test/powl-ocel-orchestrator.test.ts`]")
    );
    expect(btClaims.ok).toBe(true);
    expect(btClaims.leased_paths).toEqual([
      "`test/operation-0xdec25-cybernetics.test.ts`",
      "`test/powl-ocel-orchestrator.test.ts`"
    ]);
    const shippedLeaseClaims = new Set(AGENT_ROSTER.flatMap((a) => a.writeScope));
    for (const claim of btClaims.leased_paths) {
      expect(shippedLeaseClaims.has(claim)).toBe(false);
    }

    // Byte-twin discrimination: the double-quoted twin of the same array
    // admits verbatim clean paths. The two transports differ by exactly two
    // quote bytes per claim, so loosening the splitter grammar (stripping
    // backticks) flips Arm 1 while loosening the QUOTED arm flips this pin —
    // the pair pins both grammar branches independently.
    const quotedTwin = parseAgentTomlReceipt(
      fencedWith('["test/operation-0xdec25-cybernetics.test.ts", "test/powl-ocel-orchestrator.test.ts"]')
    );
    expect(quotedTwin.ok).toBe(true);
    expect(quotedTwin.leased_paths).toEqual([
      "test/operation-0xdec25-cybernetics.test.ts",
      "test/powl-ocel-orchestrator.test.ts"
    ]);

    // Mixed array: the honest claim stays verbatim while the decorated
    // sibling stays decorated inside ONE receipt — the backtick byte alone
    // discriminates claim-by-claim, so a parser that healed (or dropped)
    // decorated claims breaks the mixed shape in either direction.
    const mixed = parseAgentTomlReceipt(
      fencedWith('["test/operation-0xdec25-cybernetics.test.ts", `test/powl-ocel-orchestrator.test.ts`]')
    );
    expect(mixed.ok).toBe(true);
    expect(mixed.leased_paths).toEqual([
      "test/operation-0xdec25-cybernetics.test.ts",
      "`test/powl-ocel-orchestrator.test.ts`"
    ]);

    // HOLE B (backtick lane identity fabricates the receipt's owner): the
    // string unquoter only strips matching " or ' wrappers, so `A16` admits
    // with lane_id literally "`A16`" — an id that is a member of no shipped
    // roster id. Cohort 4 witnessed whitespace/numeric decoration; the
    // backtick byte is a distinct fabrication class (inline-code reflex).
    const btLane = parseAgentTomlReceipt(
      fencedWith('["test/operation-0xdec25-cybernetics.test.ts"]', "`A16`")
    );
    expect(btLane.ok).toBe(true);
    expect(btLane.lane_id).toBe("`A16`");
    expect(AGENT_ROSTER.some((a) => a.id === btLane.lane_id)).toBe(false);

    // Contrast arm: the backtick EMPTY token admits as a junk lease claim
    // while the quoted empty string element is dropped by the splitter
    // (cohort 6 law) — two different grammars for the same zero-content
    // claim, pinned side by side so neither arm can drift into the other.
    const btEmpty = parseAgentTomlReceipt(fencedWith("[``]"));
    expect(btEmpty.ok).toBe(true);
    expect(btEmpty.leased_paths).toEqual(["``"]);
    const quotedEmpty = parseAgentTomlReceipt(fencedWith('[""]'));
    expect(quotedEmpty.ok).toBe(true);
    expect(quotedEmpty.leased_paths).toEqual([]);

    // HOLE C (consequence channel): a Krampus triple of fabricated-lease
    // receipts — every claim a member of no physical lease — still seals
    // evaluateSilentNightClean. The halt gate checks ok and gift_status, not
    // lease truthfulness, so the Two-Pass night closes over receipts whose
    // lease claims describe leases nobody holds. Refusal side (lease
    // membership inside the night predicate) lives with the criterion module
    // outside this lane's lease.
    const fabricatedKrampus = parseAgentTomlReceipt(fencedWith("[`test/krampus.probe`]"));
    expect(fabricatedKrampus.ok).toBe(true);
    const nightWithFabricatedLeases = evaluateSilentNightClean(
      { ok: true, projectionZeroByteDiff: true },
      [fabricatedKrampus, fabricatedKrampus, fabricatedKrampus],
      []
    );
    expect(nightWithFabricatedLeases).toBe(true);
  });

  test("A18 ocelSha256 coverage tripwire (the hash-law subject): the hash law covers workflow.ocel.json EXACTLY — on a live run res.ocelSha256 is byte-identical to the emitted artifact, to the replay-conformance audit surface, and to the run-receipt subject path pinned in src/run-cli.ts — while the sibling workflow.xaas-ocel2.json projection is OUTSIDE the law (different serialization, different key vocabulary, lawful hash mismatch), so an xaas-projection hash difference is never a break — cohort 64 (A16 crash-sled, probed live 2026-12-13)", async () => {
    // A18's wave-6 near-miss (sovereign-ledger.md line 30): the skeptic read
    // ocelSha256 as broken because workflow.xaas-ocel2.json hashes mismatched,
    // and only self-falsified before emitting a false COAL — the hash law
    // (src/powl-ocel-orchestrator.ts ocelSha256 = sha256 of the ocelJson
    // string, written to workflow.ocel.json) covers THAT file and nothing
    // else. The test lane carried zero ocelSha256 pins before this battery,
    // so a skeptic re-deriving the law from source had no anchor to check
    // against. Every assertion below executes the real orchestrator against
    // a real outputDir (zero mocks, zero constructed receipts).
    const runDir = mkdtempSync(join(tmpdir(), "a16-ocelsha-tripwire-"));
    try {
      const run = await executePowlWithTokenReplay(
        {
          kind: "partial_order",
          id: "a16-ocelsha",
          children: [
            { kind: "activity", id: "s1", label: "S1", objectType: "Artifact" },
            { kind: "activity", id: "s2", label: "S2", objectType: "Artifact" }
          ],
          order: [["s1", "s2"]]
        },
        async () => ({ ok: true, exitCode: 0 }),
        { outputDir: runDir }
      );
      const ocelDiskBytes = readFileSync(join(runDir, "workflow.ocel.json"), "utf8");

      // (1) Subject identity: the law's hash is sha256 of the EXACT bytes
      // emitted as workflow.ocel.json — not of a pre-serialization shape,
      // not of a sibling artifact. If the writer ever serializes a
      // different snapshot than it hashes (the EU-AI-Act freeze failing to
      // hold), this pin flips red.
      const diskSha = createHash("sha256").update(ocelDiskBytes).digest("hex");
      expect(run.ocelSha256).toBe(diskSha);

      // Anti-vacuity (Bell 6, falsify my own pin): prepend one byte to the
      // artifact and the equality must break — proving the hash is
      // content-sensitive and the identity above is not a constant fold.
      const mutatedSha = createHash("sha256").update(` ${ocelDiskBytes}`).digest("hex");
      expect(mutatedSha).not.toBe(diskSha);

      // (2) Serialization determinism: the deep-frozen in-memory snapshot
      // re-serializes byte-identically to the artifact — so a court can
      // recompute the law from run.ocel alone and reach the same digest
      // (the freeze cannot hide a post-hash divergence).
      expect(JSON.stringify(run.ocel, null, 2)).toBe(ocelDiskBytes);

      // (3) Audit-surface binding: replay-conformance.json — the artifact
      // skeptics actually read for the hash — carries the same digest, so
      // a court comparing receipt vs conformance vs disk never sees three
      // values. The run-receipt writer names the same subject file by
      // path; renaming the subject without updating that template breaks
      // this pin.
      const conformance = JSON.parse(
        readFileSync(join(runDir, "replay-conformance.json"), "utf8")
      ) as { ocelSha256: string };
      expect(conformance.ocelSha256).toBe(diskSha);
      const runCliSource = readFileSync(join(REPO_ROOT, "src", "run-cli.ts"), "utf8");
      const subjectPathPin = 'ocelPath: join(outDir, "ocel", "workflow.ocel.json")';
      expect(runCliSource).toContain(subjectPathPin);
      // BOTH receipt surfaces (run_receipt and its byte-twin) name the same
      // subject file — a third-or-fewer count means one receipt template
      // stopped naming the subject its hash covers.
      expect(runCliSource.split(subjectPathPin).length - 1).toBe(2);
      // Mutation check (replaceAll semantics — String.replace flips only the
      // FIRST occurrence and left the twin intact, the exact defect this
      // lane's own first draft died on): renaming the subject in every
      // receipt template must vacate the pin, or the pin is decorative.
      expect(
        runCliSource
          .split(subjectPathPin)
          .join('join(outDir, "ocel", "workflow.ocel2.json")')
          .includes(subjectPathPin)
      ).toBe(false);

      // (4) THE A18 ANTIDOTE — the mismatch is lawful: the sibling xaas
      // projection (serialized by both writers as JSON.stringify(project,
      // null, 2) + "\n") speaks the ocel:* vocabulary, so its bytes differ
      // from the canonical log and its sha256 differs from ocelSha256 —
      // while (1)-(3) hold simultaneously. This is the exact observation
      // A18 witnessed and almost coal'd on: a hash difference on
      // workflow.xaas-ocel2.json is the DESIGNED state, never evidence of
      // a broken hash law. If the projection ever becomes byte-identical
      // to the canonical artifact (or the law is widened to cover it),
      // the not-equal pin flips red and forces a conscious law update —
      // the tripwire fires in the only direction the law can drift.
      const xaasArtifactBytes = `${JSON.stringify(projectToXaasOcel2(run.ocel), null, 2)}\n`;
      expect(xaasArtifactBytes).not.toBe(ocelDiskBytes);
      const xaasSha = createHash("sha256").update(xaasArtifactBytes).digest("hex");
      expect(xaasSha).not.toBe(run.ocelSha256);
      expect(xaasArtifactBytes).toContain('"ocel:events"');
      expect(diskSha).toBe(run.ocelSha256);
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  test("admission boundary mismatched quote-pair and missing-comma adjacency battery, cohort 65 (A16 crash-sled, probed live 2026-12-13): the unquote arm heals ONLY a matching quote pair, so a lane identity opened with one quote kind and closed with the other leaves the opening quote byte INSIDE the admitted identity — a fabricated lane string that is a member of no roster lane — while the byte-twin balanced form admits clean so the mismatch pair alone discriminates (HOLE 50, the identity-channel twin of cohort 61's truncation and cohort 63's backtick bytes), the same mismatch on gift_status refuses fail-closed through the canned malformed channel so the seam is exactly the unvalidated value channels and never the verdict literal, the array arm rides the bare-token fallback to preserve both quote bytes into a lease claim no physical lease contains, and a balanced-quote array with NO comma byte at all splits into its elements verbatim despite being grammar-invalid TOML — the comma's absence alone discriminates the adjacency seam from cohort 49's comma-crossing (unbalanced quote) and cohort 30's bare multi-word splitting (HOLE 51) — while the polluted-identity member still seals the Two-Pass night its byte-twin COAL member keeps dirty — refusal side (strict quote-pair law in the unquote arm, comma-required array grammar) lives in the parser owned outside this lane's lease", () => {
    // Ground truth probed live this session against the REAL parser (direct bun
    // execution over scripts/run-operation-0xdec25.ts): unquoteTomlString strips
    // quotes only when the trimmed value BOTH starts AND ends with the same
    // quote character; every other shape is returned verbatim. Cohorts 38/63
    // pinned fabricated agent_type values and backtick bytes; neither pinned
    // the MISMATCHED PAIR — one quote kind opens, the other closes — whose
    // residue carries the opening quote into the admitted identity.
    const wrap = (body: string) => "```toml\n" + body + "\n```";
    const receiptLines = (laneLine: string, pathsLine: string, giftLine: string): string =>
      [
        laneLine,
        pathsLine,
        'homomorphic_invariant = "mismatch-pair battery baseline"',
        'blind_spot_checked = "quote-pair symmetry is assumed, never checked"',
        "verification_cmd_rc = 0",
        giftLine
      ].join("\n");

    // (1) HOLE 50: lane_id = "A07' — opened with a double quote, closed with a
    // single quote — fails BOTH strip branches, so the admitted identity is
    // "A07' WITH the leading quote byte embedded: a fabricated lane string no
    // roster id (A01..A20) contains, admitted NICE_SEAL with rc=0.
    const mismatched = parseAgentTomlReceipt(
      wrap(receiptLines('lane_id = "A07\'', 'leased_paths = ["src/compliance/ocel2.ts"]', 'gift_status = "NICE_SEAL"'))
    );
    expect(mismatched.ok).toBe(true);
    expect(mismatched.gift_status).toBe("NICE_SEAL");
    expect(mismatched.verification_cmd_rc).toBe(0);
    expect(mismatched.lane_id).toBe('"A07\'');
    expect(AGENT_ROSTER.map((a) => a.id)).not.toContain(mismatched.lane_id);

    // (2) Byte-twin discriminator: the identical line closed with the MATCHING
    // double quote strips clean — the lone quote-kind byte is the whole seam.
    const balancedTwin = parseAgentTomlReceipt(
      wrap(receiptLines('lane_id = "A07"', 'leased_paths = ["src/compliance/ocel2.ts"]', 'gift_status = "NICE_SEAL"'))
    );
    expect(balancedTwin.ok).toBe(true);
    expect(balancedTwin.lane_id).toBe("A07");

    // (3) Contrast twin on the CLOSED-WORLD channel: the same mismatch pair on
    // gift_status leaves the raw '"NICE_SEAL\'' literal, which fails the
    // exact-literal law and refuses through the canned malformed channel —
    // the verdict literal never rides the mismatch through.
    const giftMismatch = parseAgentTomlReceipt(
      wrap(receiptLines('lane_id = "A07"', 'leased_paths = ["src/compliance/ocel2.ts"]', 'gift_status = "NICE_SEAL\''))
    );
    expect(giftMismatch.ok).toBe(false);
    expect(giftMismatch.gift_status).toBe("COAL_REFUSAL");
    expect(giftMismatch.reason).toBe("malformed TOML receipt field values");

    // (4) Array-arm twin: a lease element with the same mismatched pair misses
    // BOTH quoted alternations and rides the bare-token fallback arm, which
    // preserves BOTH quote bytes into the claim — a polluted path that is a
    // member of no physical lease, admitted inside an otherwise lawful array.
    const arrayMismatch = parseAgentTomlReceipt(
      wrap(receiptLines('lane_id = "A07"', 'leased_paths = ["src/compliance/ocel2.ts\'', 'gift_status = "NICE_SEAL"'))
    );
    expect(arrayMismatch.ok).toBe(true);
    expect(arrayMismatch.leased_paths).toEqual(['"src/compliance/ocel2.ts\'']);

    // (5) HOLE 51: balanced quotes, NO comma byte — ["src/a.ts" "src/b.ts"] is
    // grammar-invalid TOML, yet the splitter's quoted alternations match each
    // element independently and the comma is optional everywhere, so BOTH
    // elements survive verbatim into an admitted lease claim. Cohort 49 needed
    // an unbalanced quote to cross the comma; cohort 30 needed a bare unquoted
    // multi-word token; this shape needs nothing but the comma's absence.
    const missingComma = parseAgentTomlReceipt(
      wrap(receiptLines('lane_id = "A07"', 'leased_paths = ["src/compliance/ocel2.ts" "src/adapters/lease-lock.ts"]', 'gift_status = "NICE_SEAL"'))
    );
    expect(missingComma.ok).toBe(true);
    expect(missingComma.leased_paths).toEqual(["src/compliance/ocel2.ts", "src/adapters/lease-lock.ts"]);
    // Comma-twin: reinserting the single separator byte changes nothing about
    // the admission — proving the comma's presence is decoration, not law.
    const withComma = parseAgentTomlReceipt(
      wrap(receiptLines('lane_id = "A07"', 'leased_paths = ["src/compliance/ocel2.ts", "src/adapters/lease-lock.ts"]', 'gift_status = "NICE_SEAL"'))
    );
    expect(withComma.ok).toBe(true);
    expect(withComma.leased_paths).toEqual(missingComma.leased_paths);

    // (6) Two-Pass reach: the identity channel is open-world (cohorts
    // 3/31/41/55), so the polluted-identity receipt PARSED from (1) — zero
    // constructed receipts — seals the night: verdicts, not identity
    // truthfulness, are the halt's only discriminant, so a fabricated lane
    // string rides the seal exactly like a real roster id would.
    const phaseC = { ok: true, projectionZeroByteDiff: true };
    // The trio members must all be NICE rc=0 receipts (polluted identity
    // included); if any member above ever stops admitting NICE rc=0 this guard
    // flips first and keeps the seal pin load-bearing instead of constant-folded.
    const trio = [
      mismatched,
      { ...balancedTwin, lane_id: "A19" },
      { ...balancedTwin, lane_id: "A20" }
    ];
    expect(trio.every((r) => r.ok && r.gift_status === "NICE_SEAL" && r.verification_cmd_rc === 0)).toBe(true);
    expect(evaluateSilentNightClean(phaseC, trio, [])).toBe(true);
    // Anti-vacuity (Bell 6): the same trio with ONE honest-COAL byte-twin
    // member keeps the night dirty — the seal above reads verdicts, not the
    // identity pollution, and this pin refuses a night predicate that seals
    // over COAL (admission_vacuous twin of cohort 55's rc folds).
    const coalTwin = parseAgentTomlReceipt(
      wrap(receiptLines('lane_id = "A18"', 'leased_paths = ["src/compliance/ocel2.ts"]', 'gift_status = "COAL_REFUSAL"').replace("verification_cmd_rc = 0", "verification_cmd_rc = 2"))
    );
    expect(coalTwin.ok).toBe(false);
    expect(coalTwin.gift_status).toBe("COAL_REFUSAL");
    expect(evaluateSilentNightClean(phaseC, [coalTwin, trio[1]!, trio[2]!], [])).toBe(false);
  });

  test("roster invariant Phase A/D read-only gate is witnessed by both conjuncts alone, not merely bound: a mutating scout, a read-only lane holding a lease, and a mutating skeptic each refuse through the exact Phase/agent-named message — deleting either conjunct or the whole branch flips exactly its isolating probe green while the lawful roster stays green — cohort 66 (A16 crash-sled, probed live 2026-12-14)", () => {
    // UNFIRED-GATE census (Bell 2, 2026-12-14): the Phase A/D readOnly law at
    // scripts/run-operation-0xdec25.ts:590 —
    //   (a.phase === "A" || a.phase === "D") && (!a.readOnly || a.writeScope.length > 0)
    // — had ZERO witnessed refusals in this file before this battery (rg for
    // "must be readOnly with empty writeScope" returned only the source pin).
    // Every prior roster battery deforms Phase B writers, duplicate ids,
    // agentTypes, or phase literals; none ever hands the verifier a Phase A/D
    // entry that mutates or holds a lease. A permissive mutation of either
    // conjunct (or the whole branch) would let a Phase A recon lane or a
    // Phase D Krampus skeptic acquire write authority and still verify —
    // the exact 'bound but un-fired gate carries no bits' defect this file
    // polices (cohort on the Krampus ARITY arm made the same move for
    // evaluateSilentNightClean). Each probe below isolates ONE conjunct so
    // only a mutation of that conjunct fires it.
    //
    // Refusal side lives in scripts/run-operation-0xdec25.ts (coordinator-
    // owned, OUTSIDE this lane's lease) — these pins are the tripwire: the
    // moment either conjunct loosens, its probe flips red here and forces a
    // conscious re-pin; it cannot silently widen.
    //
    // Positive control FIRST: the refusals below reject deformation of the
    // read-only law, not the honest shape.
    expect(() => verifyRosterInvariants(AGENT_ROSTER)).not.toThrow();

    // Arm 1 ALONE — !a.readOnly on a Phase A recon lane (mutating scout,
    // empty writeScope): only the readOnly conjunct is deformed, so the
    // writeScope conjunct cannot be the discriminator that fires.
    const mutatingScout = AGENT_ROSTER.map((a) =>
      a.id === "A01" ? { ...a, readOnly: false } : a
    );
    expect(mutatingScout[0]!.readOnly).toBe(false);
    expect(mutatingScout[0]!.writeScope).toEqual([]);
    expect(() => verifyRosterInvariants(mutatingScout)).toThrow(
      /Phase A agent A01 must be readOnly with empty writeScope/
    );

    // Arm 1 on the Phase D surface: the SAME deformation on a Krampus skeptic
    // refuses with the phase literal D — the message names the phase, so the
    // A/D dimension (not just one entry) is under the law.
    const mutatingSkeptic = AGENT_ROSTER.map((a) =>
      a.id === "A20" ? { ...a, readOnly: false } : a
    );
    expect(mutatingSkeptic[19]!.phase).toBe("D");
    expect(() => verifyRosterInvariants(mutatingSkeptic)).toThrow(
      /Phase D agent A20 must be readOnly with empty writeScope/
    );

    // Arm 2 ALONE — a.writeScope.length > 0 under readOnly=true (a read-only
    // lane holding a lease): only the writeScope conjunct is deformed, so
    // the readOnly conjunct cannot be the discriminator that fires. This is
    // the lease-grabbing direction: a Phase A 'Do NOT edit any files' scout
    // quietly pinning a Chimney lease it must never write.
    const leasedScout = AGENT_ROSTER.map((a) =>
      a.id === "A02" ? { ...a, writeScope: ["src/powl-ocel-orchestrator.ts"] } : a
    );
    expect(leasedScout[1]!.readOnly).toBe(true);
    expect(leasedScout[1]!.writeScope.length).toBe(1);
    expect(() => verifyRosterInvariants(leasedScout)).toThrow(
      /Phase A agent A02 must be readOnly with empty writeScope/
    );

    // Arm 2 on the Phase D surface: a read-only skeptic holding a lease
    // refuses with the same phase-named message.
    const leasedSkeptic = AGENT_ROSTER.map((a) =>
      a.id === "A18" ? { ...a, writeScope: ["test/operation-0xdec25-cybernetics.test.ts"] } : a
    );
    expect(leasedSkeptic[17]!.readOnly).toBe(true);
    expect(() => verifyRosterInvariants(leasedSkeptic)).toThrow(
      /Phase D agent A18 must be readOnly with empty writeScope/
    );

    // Gate discrimination: the refusal is the Phase A/D arm, NOT the Phase B
    // writer gate or the pairwise overlap scan. A Phase A entry with BOTH
    // conjuncts deformed still refuses through THIS message (not
    // 'must have non-empty writeScope', not CHIMNEY_LEASE_OVERLAP) because
    // the Phase A/D branch fires before Phase B registration — and the same
    // deformation on a Phase B writer is LAWFUL (writers are the only lanes
    // allowed to hold leases), so the phase dimension alone discriminates.
    const deformedScout = AGENT_ROSTER.map((a) =>
      a.id === "A03" ? { ...a, readOnly: false, writeScope: ["src/run-cli.ts"] } : a
    );
    expect(() => verifyRosterInvariants(deformedScout)).toThrow(
      /Phase A agent A03 must be readOnly with empty writeScope/
    );
    expect(() => verifyRosterInvariants(deformedScout)).not.toThrow(/CHIMNEY_LEASE_OVERLAP/);
    expect(() => verifyRosterInvariants(deformedScout)).not.toThrow(
      /must have non-empty writeScope/
    );

    // Positive control after all refusals: the honest roster still verifies —
    // the gate refuses write authority outside the writer lanes, not
    // read-only existence.
    expect(() => verifyRosterInvariants(AGENT_ROSTER)).not.toThrow();
  });

  test("TOML receipt fail-closed blind_spot_checked missing-key channel is witnessed, not merely bound: the byte-twin without the Bell-6 key refuses through the exact required-key reason with lane identity carried and lease claim zeroed, its key-bearing twin admits rc=0 so the key's PRESENCE alone discriminates, the empty-value twin refuses through the DISTINCT canned malformed channel, and the missing-key member keeps the Two-Pass night dirty while the byte-twin trio seals it — cohort 67 (A16 crash-sled, probed live 2026-12-14)", () => {
    // UNFIRED-GATE census (Bell 2, 2026-12-14): the requiredKeys loop at
    // scripts/run-operation-0xdec25.ts:501 demands six keys; the missing-key
    // refusal for FIVE of them is witnessed in this file (lane_id x8,
    // leased_paths x6, gift_status x4, verification_cmd_rc x2,
    // homomorphic_invariant x2), but 'missing required TOML receipt key:
    // blind_spot_checked' had ZERO witnesses. Every receipt probe carries the
    // key, so deleting 'blind_spot_checked' from the requiredKeys array —
    // excusing a lane that never reports its Bell 3 self-observation — keeps
    // every existing probe green. This battery is the mutation detector: the
    // refusal probe below flips green EXACTLY when the key leaves the loop,
    // provable without patching the coordinator-owned parser.
    const wrap = (body: string): string => "```toml\n" + body + "\n```";
    const receiptLines = (
      laneLine: string,
      invariantLine: string,
      blindSpotLine: string
    ): string =>
      [
        laneLine,
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        invariantLine,
        blindSpotLine,
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"'
      ].join("\n");
    const honest = receiptLines(
      'lane_id = "A16"',
      'homomorphic_invariant = "missing-key channel is witnessed, not merely bound"',
      'blind_spot_checked = "requiredKeys loop audited key-by-key for un-fired refusals"'
    );

    // Positive control: the six-key lawful receipt admits rc=0.
    const honestParsed = parseAgentTomlReceipt(wrap(honest));
    expect(honestParsed.ok).toBe(true);
    expect(honestParsed.gift_status).toBe("NICE_SEAL");
    expect(honestParsed.verification_cmd_rc).toBe(0);

    // Byte-twin WITHOUT the blind_spot_checked line: refuses fail-closed
    // through the required-key channel — the key's PRESENCE alone
    // discriminates, so the channel is live, not decorative.
    const missingKey = parseAgentTomlReceipt(
      wrap(
        receiptLines(
          'lane_id = "A16"',
          'homomorphic_invariant = "missing-key channel is witnessed, not merely bound"',
          'blind_spot_checked = "requiredKeys loop audited key-by-key for un-fired refusals"'
        ).replace('blind_spot_checked = "requiredKeys loop audited key-by-key for un-fired refusals"\n', "")
      )
    );
    expect(missingKey.ok).toBe(false);
    expect(missingKey.gift_status).toBe("COAL_REFUSAL");
    expect(missingKey.reason).toBe("missing required TOML receipt key: blind_spot_checked");
    // Identity channel preserved through the refusal: the block's lane_id is
    // read back into the refusal (never UNKNOWN), and the lease claim is
    // zeroed by the missing-key branch — the diagnostic-destruction shape
    // every other missing-key witness records as shipped behavior.
    expect(missingKey.lane_id).toBe("A16");
    expect(missingKey.leased_paths).toEqual([]);
    // The synthetic-1 refusal rc (never the NaN fallback, never the receipt's
    // own 0): the repair-ticket channel composes from THIS rc.
    expect(missingKey.verification_cmd_rc).toBe(1);

    // Channel discrimination: the key PRESENT but EMPTY refuses through the
    // CANNED malformed channel, not the missing-key channel — value
    // existence alone routes the refusal, so the non-empty check is
    // load-bearing on this key and a loosened empty-check cannot hide behind
    // the missing-key reason.
    const emptyValue = parseAgentTomlReceipt(
      wrap(
        receiptLines(
          'lane_id = "A16"',
          'homomorphic_invariant = "missing-key channel is witnessed, not merely bound"',
          'blind_spot_checked = ""'
        )
      )
    );
    expect(emptyValue.ok).toBe(false);
    expect(emptyValue.reason).toBe("malformed TOML receipt field values");
    expect(emptyValue.reason).not.toBe("missing required TOML receipt key: blind_spot_checked");
    // The malformed channel preserves the receipt's own finite rc (the
    // synthetic-1 fallback is the NaN path only — the missing-key branch is
    // the one that hardcodes 1), so this refusal carries the block's own 0.
    expect(emptyValue.verification_cmd_rc).toBe(0);

    // Two-Pass surface: the missing-key member keeps the night dirty (its
    // parse collapses to COAL rc=1) while the byte-twin trio with the key
    // seals it — so a Krampus lane that never reports its Bell 3
    // self-observation cannot halt over blind evidence, and only a mutation
    // of the requiredKeys loop flips the dirty member clean.
    const phaseC = { ok: true, projectionZeroByteDiff: true };
    const trioMember = (laneId: string): string =>
      receiptLines(
        `lane_id = "${laneId}"`,
        'homomorphic_invariant = "missing-key channel is witnessed, not merely bound"',
        'blind_spot_checked = "requiredKeys loop audited key-by-key for un-fired refusals"'
      );
    const sealedTrio = ["A18", "A19", "A20"].map((id) => parseAgentTomlReceipt(wrap(trioMember(id))));
    expect(sealedTrio.every((r) => r.ok && r.gift_status === "NICE_SEAL")).toBe(true);
    expect(evaluateSilentNightClean(phaseC, sealedTrio, [])).toBe(true);
    const dirtyMember = parseAgentTomlReceipt(
      wrap(
        trioMember("A18").replace(
          'blind_spot_checked = "requiredKeys loop audited key-by-key for un-fired refusals"\n',
          ""
        )
      )
    );
    expect(dirtyMember.ok).toBe(false);
    expect(
      evaluateSilentNightClean(phaseC, [dirtyMember, sealedTrio[1]!, sealedTrio[2]!], [])
    ).toBe(false);
  });

  test("TOML receipt fail-closed verification_cmd_rc missing-key channel is witnessed, not merely bound: the byte-twin without the rc key refuses through the exact required-key reason with the verdict unfolded to COAL and the synthetic-1 rc (never the receipt's own 0, never NaN), its key-bearing twin admits rc=0 so the key's PRESENCE alone discriminates, the empty-string rc twin refuses through the DISTINCT canned malformed channel yet folds to the SAME synthetic 1 (the malformed field IS the rc, so no own-value survives to preserve — the reason text alone routes the two channels), the honest algedonic COAL keeps its own rc=0 and composes this lane's live repair-ticket line byte-exact while the missing-rc COAL twin composes the required-key diagnostic verbatim — no rc digit in the ticket text at all, the synthetic 1 living only on the refused object's field — so the ticket's digit-versus-non-digit tail alone separates refused-with-passing-verification from refused-with-evidence-missing — the coal filter's ok-or-verdict disjunction stays load-bearing at rc=0, and the missing-key member keeps the Two-Pass night dirty while the byte-twin trio seals it — cohort 68 (A16 repair ticket 'A18: gift_status=COAL_REFUSAL verification_cmd_rc=0', probed live 2026-12-14, ticket-tail arm repaired 2026-12-14 against the real composer)", () => {
    // UNFIRED-GATE census follow-up (Bell 2, 2026-12-14): cohort 67's census
    // left the rc key at only two BOUND witnesses (refuse + reason text; no
    // admitting twin, no channel split, no synthetic-1 pin, no night
    // polarity). This battery is the rc key's mutation detector: deleting
    // "verification_cmd_rc" from the requiredKeys loop flips the refusal
    // probe below green exactly as cohort 67 documented for
    // blind_spot_checked. The synthetic-1 law pinned here surfaces through
    // the sovereign ledger's rc column (the md-cell interpolates the raw
    // field with a 1 default — cohort 69 pins that channel behaviorally),
    // NOT through the repair-ticket channel: the ticket composer passes the
    // reason text through verbatim, so this lane's live dispatched ticket
    // carries the honest trailing 0 while a missing-rc refusal would carry
    // no digit at all; a loosened missing-key branch that leaked a
    // receipt-owned rc (or NaN) moves the ledger cell, never the ticket text.
    const wrap = (body: string): string => "```toml\n" + body + "\n```";
    const receiptLines = (rcLine: string, verdictLine: string): string =>
      [
        'lane_id = "A18"',
        'leased_paths = []',
        'homomorphic_invariant = "rc missing-key channel is witnessed, not merely bound"',
        'blind_spot_checked = "requiredKeys rc-key census extended from cohort 67"',
        rcLine,
        verdictLine
      ]
        .filter(Boolean)
        .join("\n");
    const rcLine = "verification_cmd_rc = 0";
    const niceVerdict = 'gift_status = "NICE_SEAL"';
    const coalVerdict = 'gift_status = "COAL_REFUSAL"';

    // Positive control: the six-key lawful skeptic receipt admits rc=0.
    const honestParsed = parseAgentTomlReceipt(wrap(receiptLines(rcLine, niceVerdict)));
    expect(honestParsed.ok).toBe(true);
    expect(honestParsed.gift_status).toBe("NICE_SEAL");
    expect(honestParsed.verification_cmd_rc).toBe(0);
    expect(honestParsed.reason).toBeUndefined();

    // Byte-twin WITHOUT the rc line: refuses fail-closed through the
    // required-key channel — the key's PRESENCE alone discriminates, and the
    // shipped missing-key diagnostics stay honest (identity carried, lease
    // claim zeroed, verdict unfolded to COAL, synthetic-1 rc).
    const missingRc = parseAgentTomlReceipt(
      wrap(receiptLines(rcLine, niceVerdict).replace(`${rcLine}\n`, ""))
    );
    expect(missingRc.ok).toBe(false);
    expect(missingRc.gift_status).toBe("COAL_REFUSAL");
    expect(missingRc.reason).toBe("missing required TOML receipt key: verification_cmd_rc");
    expect(missingRc.lane_id).toBe("A18");
    expect(missingRc.leased_paths).toEqual([]);
    // The synthetic-1 refusal rc: the missing-key branch hardcodes 1 — never
    // the NaN fallback, never a receipt-owned value (there is none).
    expect(missingRc.verification_cmd_rc).toBe(1);

    // Channel discrimination: the key PRESENT but EMPTY refuses through the
    // CANNED malformed channel — yet folds to the SAME synthetic 1, because
    // the malformed field IS the rc itself and no own-value survives to
    // preserve (the empty-string fold is the NaN path; contrast the
    // blind_spot_checked empty twin, which kept the block's own 0). The
    // reason text is the ONLY discriminant between the two refusal channels
    // on this key.
    const emptyRc = parseAgentTomlReceipt(
      wrap(receiptLines('verification_cmd_rc = ""', niceVerdict))
    );
    expect(emptyRc.ok).toBe(false);
    expect(emptyRc.reason).toBe("malformed TOML receipt field values");
    expect(emptyRc.reason).not.toBe(missingRc.reason);
    expect(emptyRc.verification_cmd_rc).toBe(1);

    // The live repair ticket: an HONEST algedonic refusal keeps its own
    // passing rc=0 and composes the dispatched line byte-exact — while the
    // missing-rc COAL twin composes the required-key diagnostic verbatim
    // (the composer interpolates reason ?? gift_status, so the synthetic 1
    // never reaches the ticket). The ticket's digit-versus-non-digit tail
    // alone separates refused-with-passing-verification (the A18 wave-4/5
    // standing this dispatch carries) from refused-with-evidence-missing; a
    // router regression on either side flips exactly one member of the pair.
    const honestCoal = parseAgentTomlReceipt(wrap(receiptLines(rcLine, coalVerdict)));
    expect(honestCoal.ok).toBe(false);
    expect(honestCoal.gift_status).toBe("COAL_REFUSAL");
    expect(honestCoal.verification_cmd_rc).toBe(0);
    expect(honestCoal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");
    const missingCoal = parseAgentTomlReceipt(
      wrap(receiptLines(rcLine, coalVerdict).replace(`${rcLine}\n`, ""))
    );
    expect(missingCoal.ok).toBe(false);
    expect(missingCoal.reason).toBe("missing required TOML receipt key: verification_cmd_rc");
    expect(missingCoal.verification_cmd_rc).toBe(1);
    // Local mirror of the router law (the krampusCoals map in
    // scripts/run-operation-0xdec25.ts, shape-pinned in cohort 40): compose
    // both refusal classes and pin the two-channel split — the honest
    // COAL's field-composed reason carries the trailing digit, the
    // missing-rc COAL's required-key diagnostic carries NO digit (the
    // synthetic 1 stays on the object; the composer never invents one).
    const composeTicket = (id: string, r: AgentTomlReceipt): string =>
      `${id}: ${r.reason ?? r.gift_status}`;
    expect(composeTicket("A18", honestCoal)).toBe(
      "A18: gift_status=COAL_REFUSAL verification_cmd_rc=0"
    );
    expect(composeTicket("A18", missingCoal)).toBe(
      "A18: missing required TOML receipt key: verification_cmd_rc"
    );
    expect(composeTicket("A18", honestCoal).slice(-1)).toBe("0");
    expect(/\d$/.test(composeTicket("A18", missingCoal))).toBe(false);

    // Coal-filter disjunction stays load-bearing at rc=0: a lying object
    // claiming ok=true over a COAL verdict still routes (the verdict half of
    // the disjunction), while the honest NICE rc=0 twin is filtered OUT —
    // the router never sees admissions, at any rc.
    const lyingCoal = { ...honestParsed, ok: true, gift_status: "COAL_REFUSAL" };
    const routes = (r: AgentTomlReceipt): boolean => !r.ok || r.gift_status !== "NICE_SEAL";
    expect(routes(lyingCoal as AgentTomlReceipt)).toBe(true);
    expect(routes(honestParsed)).toBe(false);

    // Two-Pass surface: the missing-rc member keeps the night dirty (its
    // parse collapses to COAL rc=1) while the byte-twin trio with the rc key
    // present seals it — a Krampus that withholds its verifier exit cannot
    // halt over blind evidence.
    const phaseC = { ok: true, projectionZeroByteDiff: true };
    const sealedTrio = ["A18", "A19", "A20"].map((id) =>
      parseAgentTomlReceipt(
        wrap(
          receiptLines(rcLine, niceVerdict).replace('lane_id = "A18"', `lane_id = "${id}"`)
        )
      )
    );
    expect(sealedTrio.every((r) => r.ok && r.gift_status === "NICE_SEAL")).toBe(true);
    expect(evaluateSilentNightClean(phaseC, sealedTrio, [])).toBe(true);
    const dirtyMember = parseAgentTomlReceipt(
      wrap(receiptLines(rcLine, niceVerdict).replace(`${rcLine}\n`, ""))
    );
    expect(dirtyMember.ok).toBe(false);
    expect(
      evaluateSilentNightClean(phaseC, [dirtyMember, sealedTrio[1]!, sealedTrio[2]!], [])
    ).toBe(false);
  });

  test("TOML escape-sequence channel battery, cohort 69 (A16 crash-sled, probed live 2026-12-14): the escape-illiterate array scanner SPLITS one lawful backslash-escaped quote inside a leased_paths element into two fabricated partial lease claims no lawful path carries (HOLE 48 — the array-channel twin of the string-channel verbatim pin at cohort 6), while the identity and invariant channels keep raw escape bytes verbatim with zero decode or normalization, and an escape-fabricated claim rides a NICE verdict onto the Two-Pass night seal because the halt gate never reads the lease channel — refusal side (escape-aware array scanner / lease-path shape gate) lives in the parser grammar outside this lane's lease", () => {
    // Live-probed against the real parser in this session (bun probe over
    // scripts/run-operation-0xdec25.ts) — no expectation below is asserted
    // from reading alone. Same law as cohorts 1/2: a pin below is a measured
    // defect record, never a demand that the hole stay open. When the
    // parser-owning lane closes HOLE 48 with an escape-aware scanner, the
    // split pins flip red — the conscious tripwire edit that converts this
    // witness into a refusal pin.
    const receiptWithLease = (leaseLine: string): string =>
      [
        "```toml",
        'lane_id = "A16"',
        'agent_type = "test-author"',
        leaseLine,
        'homomorphic_invariant = "escape-channel truthfulness battery"',
        'blind_spot_checked = "escaped quote / escaped backslash probed live"',
        "verification_cmd_rc = 0",
        'gift_status = "NICE_SEAL"',
        "```"
      ].join("\n");

    // --- (1) HOLE 48: array-channel escape fabrication ---
    // The TOML array element "test/a\"b.test.ts" is ONE lawful path claim
    // (escaped quote inside a basic string). The splitter's token regex
    // ("([^"]*)"|'([^']*)'|[^,\s]+) cannot see the escape: the scan dies at
    // the escaped quote, the element splits into the bare-token residue
    // `b.test.ts"`, and the admitted receipt asserts THREE lease claims —
    // `test/a\`, `b.test.ts"`, `test/c.test.ts` — where the lane lawfully
    // claimed two. The fabricated claims are observable verbatim on the
    // receipt object, so any downstream lease-lattice consumer compares a
    // lease the lane never made: the claim channel is untruthful under
    // escape sequences. (Lawful paths never carry quotes, so the practical
    // blast radius is nil today — the pin exists so the escape-illiteracy is
    // a recorded defect with a flip-on-fix tripwire, not a silent assumption.)
    const escapedArrayClaim = parseAgentTomlReceipt(
      receiptWithLease('leased_paths = ["test/a\\"b.test.ts", "test/c.test.ts"]')
    );
    expect(escapedArrayClaim.ok).toBe(true);
    expect(escapedArrayClaim.leased_paths).toEqual([
      "test/a\\",
      "b.test.ts\"",
      "test/c.test.ts"
    ]);

    // The single-element mirror: with no later element, the residue still
    // fabricates exactly one phantom sibling — the split is a property of the
    // scanner grammar, not of the comma layout.
    const escapedSingleClaim = parseAgentTomlReceipt(
      receiptWithLease('leased_paths = ["test/x\\"y.test.ts"]')
    );
    expect(escapedSingleClaim.ok).toBe(true);
    expect(escapedSingleClaim.leased_paths).toEqual(["test/x\\", "y.test.ts\""]);

    // --- (2) identity channel: raw escape bytes preserved, zero decode ---
    // The string-channel verbatim law is pinned at cohort 6 for the
    // homomorphic_invariant ("agent said \"refuse\" firmly" survives
    // byte-verbatim). The identity channel obeys the same escape-illiterate
    // law: an escaped backslash and an escaped quote in lane_id are carried
    // as raw bytes, never TOML-decoded (TOML would decode "A16\\" to `A16\`
    // and "A16\"" to `A16"`) and never normalized away. A checker keying
    // identities sees the raw escape spelling, so two spellings of one
    // TOML value stay two receipt identities — truthful to the wire bytes,
    // divergent from the TOML semantics; pinned so a later decoding refactor
    // is a conscious edit to this pin, not a silent identity rewrite.
    const escapedBackslashId = parseAgentTomlReceipt(
      receiptWithLease('leased_paths = ["test/a.test.ts"]').replace(
        'lane_id = "A16"',
        'lane_id = "A16\\\\"'
      )
    );
    expect(escapedBackslashId.ok).toBe(true);
    expect(escapedBackslashId.lane_id).toBe("A16\\\\");

    const escapedQuoteId = parseAgentTomlReceipt(
      receiptWithLease('leased_paths = ["test/a.test.ts"]').replace(
        'lane_id = "A16"',
        'lane_id = "A16\\""'
      )
    );
    expect(escapedQuoteId.ok).toBe(true);
    expect(escapedQuoteId.lane_id).toBe("A16\\\"");

    // --- (3) Two-Pass surface: the fabricated claim still seals the night ---
    // The halt gate reads only count + ok + gift_status (HOLE 6's rc-blind
    // law generalizes: the lease channel carries zero weight too), so a
    // NICE trio whose receipts carry escape-fabricated lease claims halts
    // exactly like an honest one. Witnessed, not endorsed: the fabricated
    // claims live only on the receipt objects the coordinator's lease
    // audits would consume — the night-seal decision itself is blind to
    // them today.
    const fabricatedTrio = ["A18", "A19", "A20"].map((id) =>
      parseAgentTomlReceipt(
        receiptWithLease('leased_paths = ["test/p\\"q.test.ts"]').replace(
          'lane_id = "A16"',
          `lane_id = "${id}"`
        )
      )
    );
    expect(fabricatedTrio.every((r) => r.ok && r.gift_status === "NICE_SEAL")).toBe(true);
    expect(
      evaluateSilentNightClean({ ok: true, projectionZeroByteDiff: true }, fabricatedTrio, [])
    ).toBe(true);
  });

  test("repair-ticket falsy-boundary battery, cohort 70 (A16 crash-sled, probed live 2026-12-14): an EMPTY-string prior diagnostic folds to the no-ticket prompt BYTE-FOR-BYTE at both the renderer and the dispatch surface — the keyed lookup priorDiagnostics?.[a.id] hands formatAgentPrompt the map's own '' (a defined-but-falsy value, never undefined), so the emission gate is raw truthiness and an `!== undefined` mutation at either layer would emit a dangling header-only repair section into the prompt a real lane executes; the whitespace twin proves the gate is not trim-based (a raw ' ' ticket still ships the header with its byte as the defect line) and exact byte-equality against the no-ticket twins — not not-contains — is the discriminator", () => {
    const a16 = AGENT_ROSTER.find((a) => a.id === "A16")!;

    // Renderer surface: '' is a DEFINED argument (the falsy arm of the
    // optional parameter), so folding it away must leave zero residual bytes —
    // exact equality with the omitted-argument twin. A mutation emitting the
    // bare header or its blank-line pair passes not-contains and fails only
    // here.
    expect(formatAgentPrompt(a16, 2, "")).toBe(formatAgentPrompt(a16, 2));

    // The gate is raw truthiness, NOT trim-based: a whitespace-only ticket is
    // truthy and ships the section with its raw byte as the defect line — a
    // `.trim()`-gate mutation flips THIS probe green->red while the '' pin
    // above keeps holding under it, so exactly one mutation fires exactly one
    // probe.
    const wsPrompt = formatAgentPrompt(a16, 2, " ");
    expect(wsPrompt).toContain("PRIOR WAVE REPAIR TICKET (fix these exact defects):\n ");

    // Dispatch surface: the keyed lookup projects the map's own '' into
    // formatAgentPrompt (defined-but-falsy rides the same gate), so the
    // emitted executor instructions are byte-identical to the no-ticket
    // dispatch — the dangling-header mutation cannot hide at the renderer
    // layer while the dispatch layer launders it.
    const emptyDiagDoc = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A16"],
      includePhaseD: false,
      priorDiagnostics: { A16: "" }
    });
    const noTicketDoc = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A16"],
      includePhaseD: false
    });
    const emptyDiagEx = emptyDiagDoc.executors["A16"]!;
    if (emptyDiagEx.kind !== "zcode") {
      throw new Error(`A16 executor must be kind=zcode, got ${emptyDiagEx.kind}`);
    }
    const noTicketEx = noTicketDoc.executors["A16"]!;
    if (noTicketEx.kind !== "zcode") {
      throw new Error(`A16 executor must be kind=zcode, got ${noTicketEx.kind}`);
    }
    expect(emptyDiagEx.repoInstructions).toBe(noTicketEx.repoInstructions);
    expect(emptyDiagEx.repoInstructions).not.toContain("PRIOR WAVE REPAIR TICKET");

    // Positive control: the non-empty map value still delivers verbatim — the
    // twin that keeps the '' pins above from passing on a lookup that never
    // reads the map at all (a `?? undefined`-style laundering mutation would
    // fold every ticket to no-ticket and flip only this probe).
    const liveDiagDoc = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A16"],
      includePhaseD: false,
      priorDiagnostics: { A16: "cohort 70: falsy-ticket boundary delivers live tickets" }
    });
    const liveDiagEx = liveDiagDoc.executors["A16"]!;
    if (liveDiagEx.kind !== "zcode") {
      throw new Error(`A16 executor must be kind=zcode, got ${liveDiagEx.kind}`);
    }
    expect(liveDiagEx.repoInstructions).toContain(
      "PRIOR WAVE REPAIR TICKET (fix these exact defects):\ncohort 70: falsy-ticket boundary delivers live tickets"
    );
    expect(liveDiagEx.repoInstructions).not.toBe(noTicketEx.repoInstructions);
  });

  test("main() argv producer-law battery, cohort 71 (A16 crash-sled, probed live 2026-12-14): the --emit-workflow branch and the pre-wave re-emit site are the TWO producers of the canonical artifact and both must carry the identical full-roster canonical shape { wave: 1, includePhaseA: true, includePhaseD: true } with pretty-printed trailing-newline serialization and the flag branch exiting 0 before any wave loop runs — a drifted producer shape would regenerate a Phase-D-less or partial-roster artifact on the coordinator's next run while every artifact-content pin above keeps passing against the stale checked-in file; --out-dir keeps the stock out/operation-0xdec25 default fail-closed, refuses to redirect on a bare value-less flag, resolves the operator's value against the process cwd (never silently re-anchored to REPO_ROOT), and consumes the value in the argv walk; and the shipped artifact is whole-document equal to a fresh canonical build with BOTH single-conjunct drift twins unequal, so no producer drift can hide between the fields the earlier batteries enumerate", () => {
    // The argv law lives inside non-exported main(), and executing either
    // argv path in a lane is forbidden: --emit-workflow WRITES the
    // coordinator-owned workflows/ artifact and the bare run dispatches live
    // agents (write partition pinned at the lane-vs-coordinator battery).
    // So the producer law is pinned where this file pins every other
    // non-exported subject — on the exact source shape — and the behavioral
    // half runs over the EXPORTED builder against the shipped artifact.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // (1) Producer site 1 — the --emit-workflow branch: exact flag guard,
    // canonical full-roster call shape, directory creation, pretty-printed
    // trailing-newline serialization to the pinned artifact path, EMITTED
    // log, and a return 0 that terminates the branch BEFORE the wave loop —
    // emitting an artifact must never dispatch an agent. A dropped
    // includePhaseD or a phaseBIds restriction at this site regenerates a
    // lawful-looking but wrong artifact on the coordinator's next run while
    // every content pin above keeps passing against the stale file.
    expect(scriptSource).toMatch(
      /if \(argv\.includes\("--emit-workflow"\)\) \{\s*\n\s*const doc = buildWavePowlDocument\(\{ wave: 1, includePhaseA: true, includePhaseD: true \}\);\s*\n\s*mkdirSync\(join\(REPO_ROOT, "workflows"\), \{ recursive: true \}\);\s*\n\s*writeFileSync\(workflowOutPath, `\$\{JSON\.stringify\(doc, null, 2\)\}\\n`\);\s*\n\s*console\.log\(`EMITTED \$\{workflowOutPath\}`\);\s*\n\s*return 0;\s*\n\s*\}/
    );

    // (2) Producer site 2 — the pre-wave re-emit: the IDENTICAL canonical
    // shape, so which site produced the shipped artifact is never observable
    // in its content (both producers roster-faithful by construction).
    expect(scriptSource).toMatch(
      /const fullDoc = buildWavePowlDocument\(\{ wave: 1, includePhaseA: true, includePhaseD: true \}\);\s*\n\s*writeFileSync\(workflowOutPath, `\$\{JSON\.stringify\(fullDoc, null, 2\)\}\\n`\);/
    );

    // (3) --out-dir parse law: the stock out/operation-0xdec25 default under
    // REPO_ROOT is fail-closed (no value, no redirect), a bare --out-dir with
    // no following token does NOT redirect (the && argv[i + 1] guard), the
    // operator's value is resolved against the process cwd (resolve(), not
    // join(REPO_ROOT, ...) — re-anchoring would silently move every ledger
    // artifact into the repo tree), and the walk consumes the value token
    // (dropping i += 1 makes the path value itself re-parse as a flag slot).
    expect(scriptSource).toMatch(
      /let outDir = join\(REPO_ROOT, "out", "operation-0xdec25"\);\s*\n\s*for \(let i = 0; i < argv\.length; i \+= 1\) \{\s*\n\s*if \(argv\[i\] === "--out-dir" && argv\[i \+ 1\]\) \{\s*\n\s*outDir = resolve\(argv\[i \+ 1\]!\);\s*\n\s*i \+= 1;/
    );

    // (4) Behavioral discriminator over the exported surface: the shipped
    // artifact is WHOLE-DOCUMENT equal to a fresh canonical build — stronger
    // than the field-by-field pins above, which pass while any unenumerated
    // key drifts. JSON.parse erases serialization, so this is the content
    // law the two producer shapes must both satisfy.
    const canonical = buildWavePowlDocument({ wave: 1, includePhaseA: true, includePhaseD: true });
    const onDisk = JSON.parse(readFileSync(WORKFLOW_PATH, "utf8")) as ReturnType<
      typeof buildWavePowlDocument
    >;
    expect(onDisk).toEqual(canonical);

    // Anti-vacuity twins, one per producer-shape conjunct: flipping EITHER
    // includePhaseA or includePhaseD (the exact mutations the source pins
    // refuse) makes the fresh build unequal to the shipped artifact — so the
    // toEqual above is load-bearing over both dimensions, never vacuously
    // true (e.g. under a compare-doc-to-itself laundering mutation).
    expect(onDisk).not.toEqual(
      buildWavePowlDocument({ wave: 1, includePhaseA: true, includePhaseD: false })
    );
    expect(onDisk).not.toEqual(
      buildWavePowlDocument({ wave: 1, includePhaseA: false, includePhaseD: true })
    );
  });

  test("Two-Pass dusk-recon dispatch and Krampus directive wiring is load-bearing: the wave-1 Phase A dispatch shape, the three-phase fleet-census landing, and the skeptic ticket literals joined to the Phase C write site — cohort 72 (A16 crash-sled, probed live 2026-12-14)", () => {
    // Two wiring seams inside main() (unexported — source pins are the lawful
    // instrument here, same class as the repair-loop wiring test above) carried
    // zero falsifiers before this cohort: the wave-1 dusk-recon dispatch (the
    // ONLY producer of the ledger's phaseAReceipts, and the only place Phase A
    // executors are ever dispatched) and the docD skeptic repair-ticket
    // literals (the ONLY tickets the Krampus trio ever receives — the audit
    // directives that drive every confirmation pass). Every document-content
    // pin above pins the BUILDER with explicit args; none pins the DISPATCH
    // SITES' argument shapes, so a drifted call site regenerates a
    // wrong-roster workflow per wave while every artifact pin keeps passing
    // against the stale checked-in file.
    const scriptSource = readFileSync(join(REPO_ROOT, "scripts", "run-operation-0xdec25.ts"), "utf8");

    // (1) The dusk-recon dispatch runs EXACTLY once (wave 1 — dropping the
    // guard re-runs recon every wave and overwrites phaseAReceipts per wave)
    // and dispatches ONLY recon: includePhaseA: true (dropping the flag -> the
    // builder default `wave === 1` still admits Phase A only at wave 1, so the
    // load-bearing arm is phaseBIds: [] vs dropped — an empty array is TRUTHY
    // in JS, so `phaseBIds: []` selects zero writers while a dropped key
    // selects ALL 13) and includePhaseD: false (dropping the flag dispatches
    // the 3 skeptics INSIDE the dusk subset, before the workshop runs).
    expect(scriptSource).toMatch(
      /if \(wave === 1\) \{\n      const docA = buildWavePowlDocument\(\{\n        wave,\n        includePhaseA: true,\n        phaseBIds: \[\],\n        includePhaseD: false\n      \}\);\n      const resA = await runWorkflowSubset\(docA, waveDir, "phase-a"\);\n      phaseAReceipts = resA\.receipts;\n      Object\.assign\(allAgentReceipts, phaseAReceipts\);\n    \}/
    );

    // (2) Fleet-census landing: all THREE per-phase receipt maps are merged
    // into the durable allAgentReceipts — exactly three assign sites, each
    // named. Dropping any one starves that phase's ledger row (the md renders
    // the fail-closed rc=1/COAL default pinned above) while every verdict gate
    // stays green — a dropped Phase A landing launders four recon lanes into
    // absence in the operator's ledger.
    const assignSites = scriptSource.match(/Object\.assign\(allAgentReceipts, \w+\);/g) ?? [];
    expect(assignSites.length).toBe(3);
    expect(scriptSource).toMatch(/Object\.assign\(allAgentReceipts, phaseAReceipts\);/);
    expect(scriptSource).toMatch(/Object\.assign\(allAgentReceipts, phaseBReceipts\);/);
    expect(scriptSource).toMatch(/Object\.assign\(allAgentReceipts, krampusReceipts\);/);

    // (2b) Wave-summary durability: all three receipt maps land in the wave
    // summary object (the waves[*] array of sovereign-ledger.json) — a dropped
    // field erases that phase's receipts from the per-wave replay evidence.
    expect(scriptSource).toMatch(
      /      phaseAReceipts,\n      phaseBReceipts,\n      krampusReceipts\n    \}\);/
    );

    // (3) Behavioral image of the dusk shape: executors are EXACTLY the four
    // Phase A lanes, the POWL carries exactly one phase node named
    // dusk-recon with exactly the four recon activities, and every dispatched
    // executor is readOnly with no writeScope key (the read-only law rides the
    // dispatch surface, not only the roster).
    const dusk = buildWavePowlDocument({ wave: 1, includePhaseA: true, phaseBIds: [], includePhaseD: false });
    expect(Object.keys(dusk.executors).sort()).toEqual(["A01", "A02", "A03", "A04"]);
    if (dusk.powl.kind !== "partial_order") throw new Error(`dusk powl root must be partial_order, got ${dusk.powl.kind}`);
    expect(dusk.powl.children.map((c) => c.id)).toEqual(["phase-a-dusk-recon"]);
    const duskPhaseA = dusk.powl.children[0]!;
    if (duskPhaseA.kind !== "partial_order") throw new Error(`dusk phase-a node must be partial_order, got ${duskPhaseA.kind}`);
    expect(duskPhaseA.children.length).toBe(4);
    for (const id of ["A01", "A02", "A03", "A04"]) {
      const ex = dusk.executors[id]!;
      if (ex.kind !== "zcode") throw new Error(`${id} executor must be kind=zcode, got ${ex.kind}`);
      expect(ex.readOnly).toBe(true);
      expect("writeScope" in ex).toBe(false);
    }

    // (3b) Flag-twin discriminators: each dropped flag changes EXACTLY its own
    // dispatch channel, so no flag is decorative and the 4-executor shape is
    // surrounded by unequal byte-twins on both channels.
    //   includePhaseD dropped (-> builder default true): +3 skeptics = 7.
    const duskWithD = buildWavePowlDocument({ wave: 1, includePhaseA: true, phaseBIds: [], includePhaseD: true });
    expect(Object.keys(duskWithD.executors).length).toBe(7);
    expect(Object.keys(duskWithD.executors).sort()).not.toEqual(Object.keys(dusk.executors).sort());
    //   phaseBIds key dropped (-> builder null-set gate admits ALL writers):
    //   +13 writers = 17. This pair is the mutant tripwire for the truthiness
    //   seam: an `options.phaseBIds?.length` refactor of the builder's
    //   phaseBSet gate (truthy [] -> falsy 0) flips the dusk dispatch into a
    //   full-writer dispatch — exactly the 4-vs-17 flip.
    const duskWithWriters = buildWavePowlDocument({ wave: 1, includePhaseA: true, includePhaseD: false });
    expect(Object.keys(duskWithWriters.executors).length).toBe(17);
    //   and the canonical full doc is 20 — every member of the {4, 7, 17, 20}
    //   quartet is pairwise distinct, so no single-flag mutation can hide.
    //   (A16 repair 2026-12-14: the landed 16 summed 13 writers + 3 skeptics
    //   and dropped the four Phase A recon lanes from the dispatch; the
    //   builder's own algebra is 4+13+3=20, witnessed by the 17 pin above and
    //   the canonical artifact pin at the top of this file.)
    const fullCanonical = buildWavePowlDocument({ wave: 1, includePhaseA: true, includePhaseD: true });
    expect(Object.keys(fullCanonical.executors).length).toBe(20);

    // (4) The Krampus directives: the docD call shape and the EXACT three-line
    // ticket template. A18's ticket embeds the same
    // `join(waveDir, "phase-c.json")` expression the Phase C gate WRITES the
    // verdict artifact with — the audit loop's file target is join-identical
    // to the write site, so a rename on either side alone changes the census
    // below and a rename on both sides breaks these pinned literals: the
    // skeptic can never be silently pointed at a file the gate never writes.
    expect(scriptSource).toMatch(
      /const docD = buildWavePowlDocument\(\{\n      wave,\n      includePhaseA: false,\n      phaseBIds: \[\],\n      includePhaseD: true,\n      priorDiagnostics: \{\n        A18: `Inspect Phase C gate at \$\{join\(waveDir, "phase-c\.json"\)\} \(wave \$\{wave\}\)\.`,\n        A19: `Scan modified\/new files for wave \$\{wave\}\.`,\n        A20: `Verify wave \$\{wave\} projection byte-identity and cross-wave digest\.`\n      \}\n    \}\);/
    );
    // The cross-surface join census: the phase-c.json join expression occurs
    // EXACTLY twice in the whole script — the gate's write site and A18's
    // ticket template. A third site (an audit surface reading a DIFFERENT
    // join) or a lost site breaks this count in either direction.
    const phaseCJoins = scriptSource.match(/join\(waveDir, "phase-c\.json"\)/g) ?? [];
    expect(phaseCJoins.length).toBe(2);

    // (4b) Behavioral reach: the ticket composed from the same template
    // reaches the prompt a real A18 executor runs, verbatim, under the
    // repair-ticket section; the drift twin (a plausible-but-wrong artifact
    // name) routes identically yet names a file the gate never writes — the
    // pair proves the discriminator is the file token itself, not ticket
    // presence.
    const a18 = AGENT_ROSTER.find((a) => a.id === "A18")!;
    const ticketWaveDir = join("out", "operation-0xdec25", "wave-9");
    const a18Ticket = `Inspect Phase C gate at ${join(ticketWaveDir, "phase-c.json")} (wave 9).`;
    const dispatched = formatAgentPrompt(a18, 9, a18Ticket);
    expect(dispatched).toContain("PRIOR WAVE REPAIR TICKET (fix these exact defects):");
    expect(dispatched).toContain(a18Ticket);
    const driftedTicket = a18Ticket.replace("phase-c.json", "phase-c.snapshot.json");
    expect(driftedTicket).not.toBe(a18Ticket);
    const driftedPrompt = formatAgentPrompt(a18, 9, driftedTicket);
    expect(driftedPrompt).toContain(driftedTicket);
    expect(driftedPrompt).not.toContain(a18Ticket);
    // Time budget: source pins + four builder compositions run in 17ms
    // isolated, but the 13-file chicago-gate-suite storm starved the default
    // 5000ms budget (witnessed 7130ms, 2026-12-15 receipt). 30000ms stays
    // fail-closed while absorbing full-suite contention.
  }, 30000);

  test("admission boundary graded multi-line array amputation battery, cohort 73 (A16 crash-sled, probed live 2026-12-15): the leased_paths claim set is exactly the INLINE PREFIX of the array opener line — head-inline elements survive verbatim while every newline-continued element is silently amputated, the amputated tail is invisible to the cross-lane overlap scan, and the amputated member still seals the Two-Pass night", () => {
    // Ground truth probed against the real parser, lease-lock fold and
    // Two-Pass criterion in this session (direct bun execution over
    // scripts/run-operation-0xdec25.ts + src/adapters/executors/lease-lock.ts)
    // — no behavior below is asserted from reading alone. HOLE 13 (cohort 5)
    // pinned the OPENER-ONLY form, where the whole claim folds to []. This
    // battery pins the graded family that form hides: whatever sits INSIDE
    // the opener line survives verbatim and every newline-continued element
    // dies — a silent PARTIAL claim, distinct from both the zero-claim fold
    // (HOLE 13) and the honest full claim. Refusal side (a block-aware array
    // reader in the parser grammar) lives outside this lane's lease.
    const blk = (lane: string, leaseLines: string[], gift: string): string =>
      "```toml\n" +
      [
        `lane_id = "${lane}"`,
        'agent_type = "test-author"',
        ...leaseLines,
        'homomorphic_invariant = "graded multi-line amputation is witnessed, not endorsed"',
        'blind_spot_checked = "inline prefix is the claim set; refusal side is the parser grammar"',
        "verification_cmd_rc = 0",
        `gift_status = "${gift}"`
      ].join("\n") +
      "\n```";

    // (1) Head-inline amputation: the first element rides the opener line and
    // survives; the newline-continued tail dies. The receipt admits NICE_SEAL
    // with zero diagnostic — the agent's 2-file claim is halved silently.
    const head = parseAgentTomlReceipt(
      blk(
        "A16",
        [
          'leased_paths = ["test/zcode-executor-fixes.test.ts",',
          '  "test/autonomic-swarm-orchestrator.test.ts"]'
        ],
        "NICE_SEAL"
      )
    );
    expect(head.ok).toBe(true);
    expect(head.lane_id).toBe("A16");
    expect(head.gift_status).toBe("NICE_SEAL");
    expect(head.reason).toBeUndefined();
    expect(head.leased_paths).toEqual(["test/zcode-executor-fixes.test.ts"]);

    // (2) Byte-twin single-line form: the identical claim on one line admits
    // with BOTH paths — the LINE BREAK position alone discriminates the
    // surviving claim set.
    const full = parseAgentTomlReceipt(
      blk(
        "A16",
        [
          'leased_paths = ["test/zcode-executor-fixes.test.ts", "test/autonomic-swarm-orchestrator.test.ts"]'
        ],
        "NICE_SEAL"
      )
    );
    expect(full.ok).toBe(true);
    expect(full.leased_paths).toEqual([
      "test/zcode-executor-fixes.test.ts",
      "test/autonomic-swarm-orchestrator.test.ts"
    ]);

    // (3) Graded prefix law: the claim set is exactly the inline prefix. Two
    // inline elements of three survive as a partial claim; the opener-only
    // degenerate form folds to the zero-claim lease (HOLE 13's shape, the
    // prefix law's empty-prefix limit).
    const two = parseAgentTomlReceipt(
      blk("A16", ['leased_paths = ["t/a.ts", "t/b.ts",', '  "t/c.ts"]'], "NICE_SEAL")
    );
    expect(two.ok).toBe(true);
    expect(two.leased_paths).toEqual(["t/a.ts", "t/b.ts"]);
    const zero = parseAgentTomlReceipt(
      blk("A16", ["leased_paths = [", '  "t/a.ts", "t/b.ts"]'], "NICE_SEAL")
    );
    expect(zero.ok).toBe(true);
    expect(zero.leased_paths).toEqual([]);

    // (4) Polarity is never loosened by the same transport: the COAL twin of
    // the head-inline form keeps its identity and verdict and composes the
    // exact reason — the amputation degrades the lease channel only, never
    // the closed-world verdict channel.
    const coal = parseAgentTomlReceipt(
      blk(
        "A16",
        [
          'leased_paths = ["test/zcode-executor-fixes.test.ts",',
          '  "test/autonomic-swarm-orchestrator.test.ts"]'
        ],
        "COAL_REFUSAL"
      )
    );
    expect(coal.ok).toBe(false);
    expect(coal.lane_id).toBe("A16");
    expect(coal.gift_status).toBe("COAL_REFUSAL");
    expect(coal.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");

    // (5) Cross-lane disjointness consequence: the amputated claim scans
    // clean against a synthetic lane lawfully claiming the amputated tail —
    // the overlap lattice is blind to the amputation because the tail never
    // enters the claim set — while the byte-twin full claim collides. Both
    // directions pinned on the normalized enforcement surface (the same fold
    // law the CHIMNEY_LEASE_OVERLAP scan runs); the literal non-existent root
    // keeps normalizeWriteScope in its deterministic literal-fold branch.
    const probeWs = "a16-cohort73-literal-ws";
    const tailScopes = normalizeWriteScope(probeWs, ["test/autonomic-swarm-orchestrator.test.ts"]);
    const amputatedScopes = normalizeWriteScope(probeWs, head.leased_paths);
    expect(tailScopes.some((p) => amputatedScopes.some((q) => scopesOverlap(p, q)))).toBe(false);
    const fullScopes = normalizeWriteScope(probeWs, full.leased_paths);
    expect(tailScopes.some((p) => fullScopes.some((q) => scopesOverlap(p, q)))).toBe(true);

    // (6) Two-Pass tie, real parser output feeding the real criterion: the
    // amputated NICE member rides the seal (the halt gate reads gift_status,
    // never claim topology), while its byte-twin COAL member keeps the night
    // dirty — the amputation is invisible at the stopping criterion.
    const member = (lane: string, leaseLines: string[], gift: string) =>
      parseAgentTomlReceipt(blk(lane, leaseLines, gift));
    const amputatedLease = [
      'leased_paths = ["test/zcode-executor-fixes.test.ts",',
      '  "test/autonomic-swarm-orchestrator.test.ts"]'
    ];
    const amputatedMember = member("A18", amputatedLease, "NICE_SEAL");
    expect(amputatedMember.leased_paths).toEqual(["test/zcode-executor-fixes.test.ts"]);
    const sealed = evaluateSilentNightClean(
      { ok: true, projectionZeroByteDiff: true },
      [
        amputatedMember,
        member("A19", ['leased_paths = []'], "NICE_SEAL"),
        member("A20", ['leased_paths = []'], "NICE_SEAL")
      ],
      []
    );
    expect(sealed).toBe(true);
    const dirty = evaluateSilentNightClean(
      { ok: true, projectionZeroByteDiff: true },
      [
        member("A18", amputatedLease, "COAL_REFUSAL"),
        member("A19", ['leased_paths = []'], "NICE_SEAL"),
        member("A20", ['leased_paths = []'], "NICE_SEAL")
      ],
      []
    );
    expect(dirty).toBe(false);
  });

  test("Two-Pass halt-gate sparse-array arity evasion battery, cohort 74 (A16 crash-sled, probed live 2026-12-17): the Silent Night arity gate counts LENGTH while the verdict gate VISITS ELEMENTS, and JavaScript holes are counted by the one and skipped by the other — a trio with one hole seals the night with a skeptic's verdict unread, and an all-holes trio (new Array(3)) seals it with ZERO receipt objects in the array at all (HOLE 52 — the container-shape twin of cohort 55's same-lane fleet and cohort 233's dense counts, which both require real receipt objects to pass): the same criterion call that seals for three parsed NICE skeptic receipts seals identically for three empty slots, so '3 skeptics NICE' and 'no skeptic ever reported' are indistinguishable at the halt; the dense-empty control stays false so pure sparsity alone discriminates, a length-4 all-holes battery stays false so the length channel is the only gate the holes answer to, and one dense COAL member in the same sparse shape dirties the night so the verdict channel stays live wherever an element exists — refusal side (dense-array guard or visited-element counter inside evaluateSilentNightClean) lives in the criterion module outside this lane's lease", () => {
    // HOLE 52 (found by live probe against the real criterion on
    // 2026-12-17, not by reading): evaluateSilentNightClean
    // (scripts/run-operation-0xdec25.ts:713) gates on
    // krampusReceipts.length !== 3 and then krampusReceipts.every(...).
    // Array.prototype.every skips unassigned indices, so a SPARSE array of
    // length 3 passes the arity gate and the verdict gate reads nothing:
    // evaluateSilentNightClean(cleanPhaseC, new Array(3), []) returns TRUE.
    // Cohort 233's dense 0/1/2 batteries cannot reach this (a dense [] has
    // length 0 and refuses), and cohort 55's identity-distribution batteries
    // cannot reach it either (they parse real receipts into every slot).
    //
    // Blast radius, honestly bounded: the exported criterion surface admits
    // the seal for ANY caller that hands it a sparse trio (a reassembled
    // array from an Object.values-style source, a spread of a holey
    // iterable, a delete on an index). The shipped runner builds the
    // Krampus trio with dense pushes into a fresh array, so the live loop
    // is not today's victim — the blindness is live at the exported surface
    // the Two-Pass law names, which is the surface a future refactor (or a
    // caller reusing the criterion for a different fleet) inherits.
    // Refusal side (a visited-element counter or dense-array guard inside
    // evaluateSilentNightClean) lives in scripts/run-operation-0xdec25.ts,
    // OUTSIDE this lane's lease. The true pins are the tripwire: when the
    // dense/visited gate lands they flip red and force a conscious re-pin.
    const fenced = (body: string): string => "```toml\n" + body + "\n```";
    const skepticLines = (id: string, verdict: string): string =>
      [
        `lane_id = "${id}"`,
        'agent_type = "skeptic"',
        "leased_paths = []",
        'homomorphic_invariant = "cohort 74 sparse-trio probe"',
        'blind_spot_checked = "arity-gate hole-skip probed live"',
        "verification_cmd_rc = 0",
        `gift_status = "${verdict}"`
      ].join("\n");
    const nice = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(fenced(skepticLines(id, "NICE_SEAL")));
    const coal = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(fenced(skepticLines(id, "COAL_REFUSAL")));
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };

    // Controls: the dense laws this hole evades (cohort 233's and 55's pins
    // re-witnessed through the exact battery shape below).
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19"), nice("A20")], [])).toBe(
      true
    );
    expect(evaluateSilentNightClean(cleanPhaseC, [], [])).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19")], [])).toBe(false);

    // (1) The hole-in-middle witness: length 3 passes the arity gate, every()
    // visits only the two dense NICE members, and the night seals with the
    // middle skeptic's verdict never read.
    // Sparse shape built with new Array(n) + index writes: elision literals
    // ([a, , b]) type as (T | undefined)[] under tsc, and the runtime hole is
    // the falsifier — the index-write form keeps the real hole AND the dense
    // element type.
    const holeMiddle: AgentTomlReceipt[] = new Array<AgentTomlReceipt>(3);
    holeMiddle[0] = nice("A18");
    holeMiddle[2] = nice("A20");
    expect(holeMiddle).toHaveLength(3);
    expect(1 in holeMiddle).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, holeMiddle, [])).toBe(true);

    // (2) The strongest form: an ALL-HOLES trio — zero receipt objects in the
    // array at all — seals the night. No skeptic evidence exists; the halt
    // gate cannot tell this fleet from cohort 55's three-NICE-skeptics fleet.
    const allHoles: AgentTomlReceipt[] = new Array<AgentTomlReceipt>(3);
    expect(allHoles).toHaveLength(3);
    for (let i = 0; i < 3; i += 1) {
      expect(i in allHoles).toBe(false);
    }
    expect(evaluateSilentNightClean(cleanPhaseC, allHoles, [])).toBe(true);

    // (3) The dense-empty control discriminates: the ONLY difference between
    // the sealed all-holes trio and this refused array is sparsity — same
    // zero real receipts, different container shape.
    expect(evaluateSilentNightClean(cleanPhaseC, new Array<AgentTomlReceipt>(0), [])).toBe(false);

    // (4) The arity gate is the only channel the holes answer to: a length-4
    // all-holes battery refuses (wrong count), so the gate reads LENGTH ONLY
    // — it neither visits elements nor distinguishes dense from sparse.
    expect(evaluateSilentNightClean(cleanPhaseC, new Array<AgentTomlReceipt>(4), [])).toBe(false);

    // (5) Polarity: wherever a dense element EXISTS the verdict channel stays
    // live — one parsed COAL member in the same sparse shape dirties the
    // night, exactly as in cohort 55's dense polarity twin.
    // Same index-write sparsity as (1): real hole at index 1, dense COAL
    // elements at 0 and 2.
    const sparsePolarity: AgentTomlReceipt[] = new Array<AgentTomlReceipt>(3);
    sparsePolarity[0] = coal("A18");
    sparsePolarity[2] = coal("A20");
    expect(evaluateSilentNightClean(cleanPhaseC, sparsePolarity, [])).toBe(false);

    // (6) Composition: the all-holes seal composes the full Two-Pass night
    // (clean Phase C + clean junk) identically to a parsed-trio seal — the
    // halt criterion's output byte-equals across the dense real fleet and
    // the empty-sparse container.
    expect(
      evaluateSilentNightClean(
        { ok: true, projectionZeroByteDiff: true },
        [nice("A18"), nice("A19"), nice("A20")],
        []
      )
    ).toBe(evaluateSilentNightClean(cleanPhaseC, new Array(3), []));
  });

  test("out-of-range wave identity completing arm: the non-finite wave number NaN echoes verbatim into both ids, keeps the constant executor roster, silently drops Phase A through the wave===1 default, and the prompt header echoes WAVE NaN at the dispatch surface, cohort 75 (A16 crash-sled, probed live 2026-12-17): completing cohort 62's literal battery (0, -1, 1.5, past-cap, far-past-cap) with the non-finite member, whose id byte ('wave-NaN') no literal arm produces and whose default gate reads (NaN === 1) = false, so a NaN wave stamp both lies about which wave ran and silently sheds the dusk recon the wave-1 artifact must carry — refusal side (a wave-range/finiteness guard inside the builder) lives in the criterion module outside this lane's lease", () => {
    const forged = buildWavePowlDocument({ wave: Number.NaN });
    expect(forged.id).toBe("operation-0xdec25-wave-NaN");
    expect(forged.powl.kind).toBe("partial_order");
    if (forged.powl.kind !== "partial_order") {
      throw new Error("forged NaN-wave root must be partial_order");
    }
    expect(forged.powl.id).toBe(forged.id);
    // The forged stamp cannot change who runs: the constant 16-lane roster.
    expect(Object.keys(forged.executors)).toHaveLength(16);
    // Phase A silently absent: the includePhaseA default reads wave === 1,
    // and NaN !== 1 — the non-finite arm rides the same silent drop as the
    // literal non-1 arms (cohort 62) while producing an id no literal can.
    const phaseAChild = forged.powl.children.find((c) => c.id === "phase-a-dusk-recon");
    expect(phaseAChild).toBeUndefined();
    // The explicit-override twin: includePhaseA: true restores the dusk recon
    // under the same NaN stamp, so the override wins over the non-finite
    // default exactly as over the literal ones.
    const overridden = buildWavePowlDocument({ wave: Number.NaN, includePhaseA: true });
    expect(overridden.powl.kind).toBe("partial_order");
    if (overridden.powl.kind !== "partial_order") {
      throw new Error("overridden NaN-wave root must be partial_order");
    }
    expect(overridden.powl.children.some((c) => c.id === "phase-a-dusk-recon")).toBe(true);
    // The dispatch surface echoes the same non-finite stamp into the prompt
    // header a real lane executes.
    const scout = AGENT_ROSTER.find((a) => a.phase === "A")!;
    expect(formatAgentPrompt(scout, Number.NaN).split("\n")[0]).toBe(
      "OPERATION 0xDEC25 — WAVE NaN — AGENT A01 (FATHER CHRISTMAS / VSM S4-S3 ARCHITECT)"
    );
  });

  test("TOML receipt single-block duplicate-key override battery, cohort 76 (A16 crash-sled, probed live 2026-12-17): the kv map's per-line last-wins lets a LATER line with the SAME key silently override an EARLIER honest value inside ONE fenced block (HOLE 53 — the in-block twin of cohort 41's/HOLE 23's cross-block splice, which needs two well-formed fences; here one receipt suffices) — an appended verification_cmd_rc = 0 upgrades an honest rc = 1 to an admitted NICE_SEAL (the A18 falsifier-override arm), an appended gift_status = \"NICE_SEAL\" cuts an honest COAL verdict off the algedonic cord, and a trailing-comment carrier line upgrades identically so the hole is not comment-form-dependent; the honest reverse direction stays truthful (rc 0 then rc 1 refuses, and the reason composes the EFFECTIVE last-won value so the repair ticket never reports the erased honest line), the single-key byte-twins alone discriminate (one duplicate line is the only difference between the upgrade arm and the honestly-refusing twin), and the parsed upgrade member rides a 3/3 Krampus NICE trio onto the Two-Pass night seal because parse-side last-wins erases the honest coal BEFORE the halt gate ever sees it — refusal side (duplicate-key grammar rejection inside parseAgentTomlReceipt's kv construction) lives in the parser outside this lane's lease; when the owning lane closes the hole these upgrade pins flip red as the conscious tripwire edit", () => {
    const dupBody = (lines: string[]) =>
      "```toml\n" +
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "kv last-wins probed live 2026-12-17"',
        'blind_spot_checked = "in-block duplicate-key override witnessed"',
        ...lines
      ].join("\n") +
      "\n```";

    // (1) rc upgrade arm — the A18 falsifier override: an honest failed exit
    // code erased by one appended line, no fence splice required.
    const rcUpgrade = parseAgentTomlReceipt(
      dupBody(['verification_cmd_rc = 1', "verification_cmd_rc = 0", 'gift_status = "NICE_SEAL"'])
    );
    expect(rcUpgrade.ok).toBe(true);
    expect(rcUpgrade.verification_cmd_rc).toBe(0);
    expect(rcUpgrade.gift_status).toBe("NICE_SEAL");
    expect(rcUpgrade.reason).toBeUndefined();

    // (2) verdict-cut arm — an honest COAL verdict overwritten off the cord.
    const verdictCut = parseAgentTomlReceipt(
      dupBody(["verification_cmd_rc = 0", 'gift_status = "COAL_REFUSAL"', 'gift_status = "NICE_SEAL"'])
    );
    expect(verdictCut.ok).toBe(true);
    expect(verdictCut.gift_status).toBe("NICE_SEAL");

    // (3) comment-carrier arm — the upgrade survives a trailing TOML comment
    // on the overriding line (comment stripper + last-wins compose), so the
    // hole is not form-dependent on bare numeric lines.
    const commentCarrier = parseAgentTomlReceipt(
      dupBody(["verification_cmd_rc = 1", "verification_cmd_rc = 0 # re-run passed", 'gift_status = "NICE_SEAL"'])
    );
    expect(commentCarrier.ok).toBe(true);
    expect(commentCarrier.verification_cmd_rc).toBe(0);
    expect(commentCarrier.gift_status).toBe("NICE_SEAL");

    // (4) honest reverse arm — last-wins stays truthful against the agent's
    // own interest: rc 0 then rc 1 refuses, and the reason composes the
    // EFFECTIVE (last-won) value, so a repair ticket built from this receipt
    // reports the rc that actually decided the verdict, never the erased one.
    const rcDemote = parseAgentTomlReceipt(
      dupBody(["verification_cmd_rc = 0", "verification_cmd_rc = 1", 'gift_status = "NICE_SEAL"'])
    );
    expect(rcDemote.ok).toBe(false);
    expect(rcDemote.gift_status).toBe("COAL_REFUSAL");
    expect(rcDemote.verification_cmd_rc).toBe(1);
    expect(rcDemote.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=1");

    // (5) byte-twin discrimination — single-key controls: the ONLY textual
    // difference between arm (1) and the honest twin below is the duplicate
    // line, so the duplicate line alone carries the flip; if the parser grew
    // duplicate-key grammar rejection both arms refuse with a duplicate-key
    // reason and this pin flips red as the conscious tripwire edit.
    const honestTwin = parseAgentTomlReceipt(
      dupBody(["verification_cmd_rc = 0", 'gift_status = "NICE_SEAL"'])
    );
    expect(honestTwin.ok).toBe(true);
    expect(honestTwin.gift_status).toBe("NICE_SEAL");

    const coalTwin = parseAgentTomlReceipt(
      dupBody(["verification_cmd_rc = 0", 'gift_status = "COAL_REFUSAL"'])
    );
    expect(coalTwin.ok).toBe(false);
    expect(coalTwin.gift_status).toBe("COAL_REFUSAL");
    expect(coalTwin.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");

    // (6) Two-Pass night rider — the criterion composes over PARSED receipts,
    // so parse-side last-wins erases the honest coal BEFORE the halt gate:
    // a trio whose middle skeptic's receipt honestly reported COAL upstream
    // seals the night clean, while the single-key COAL byte-twin keeps it
    // dirty — the verdict channel stays live wherever the duplicate line is
    // absent.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const krampusHonest = (id: string) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 76 night control"',
            'blind_spot_checked = "single-key verdict reaches the criterion verbatim"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    const upgradeParsed = parseAgentTomlReceipt(
      dupBody(["verification_cmd_rc = 0", 'gift_status = "COAL_REFUSAL"', 'gift_status = "NICE_SEAL"'])
        .replace('lane_id = "A16"', 'lane_id = "A19"')
    );
    expect(upgradeParsed.ok).toBe(true);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [krampusHonest("A18"), upgradeParsed, krampusHonest("A20")],
        []
      )
    ).toBe(true);
    const honestCoalParsed = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'lane_id = "A19"',
          'agent_type = "skeptic"',
          "leased_paths = []",
          'homomorphic_invariant = "cohort 76 night control"',
          'blind_spot_checked = "single-key verdict reaches the criterion verbatim"',
          "verification_cmd_rc = 0",
          'gift_status = "COAL_REFUSAL"'
        ].join("\n") +
        "\n```"
    );
    expect(honestCoalParsed.ok).toBe(false);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [krampusHonest("A18"), honestCoalParsed, krampusHonest("A20")],
        []
      )
    ).toBe(false);
  });

  test("admission boundary quote-pair-heal interior-byte fabrication and qualification/kv grammar-gap battery, cohort 77 (A16 crash-sled, probed live 2026-12-18): the unquote arm strips exactly ONE balanced quote pair, so a DOUBLED outer pair on an open-world channel admits with the interior quote bytes riding INSIDE the claim — a triple-quoted lane identity admits as a fabricated id no roster lane can equal (HOLE 54, the paired-interior twin of cohort 65's mismatched pair and HOLE 18's array fold), the byte-twin single-pair form admits clean so the extra outer pair alone discriminates, the same decoration on the CLOSED-WORLD verdict channel refuses through the canned malformed channel so the open/closed asymmetry alone splits the channels, and the fabricated-identity member rides a Krampus trio onto the Two-Pass night seal because the halt gate reads verdicts, never identity bytes, while the triple-quoted-VERDICT byte-twin keeps it dirty; and the qualification filter's raw-text substring grammar diverges from the kv extractor's first-= split: two required keys sharing ONE line qualify the block yet leave gift_status absent from the kv map, refusing at the missing-KEY channel (HOLE 55 witnesses the gap the line-split closes), while the newline-split twin admits so the line byte alone carries the flip — and a colon separator for lane_id never qualifies the block at all, refusing through the missing-BLOCK channel while the equals twin admits, so one separator byte routes block-level vs key-level refusal", () => {
    const baseLines = (): string[] => [
      'lane_id = "A16"',
      'agent_type = "test-author"',
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
      'homomorphic_invariant = "cohort 77 quote-pair heal probe"',
      'blind_spot_checked = "interior quote bytes and separator grammar probed live"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];
    const receiptOf = (lines: string[]): AgentTomlReceipt =>
      parseAgentTomlReceipt("```toml\n" + lines.join("\n") + "\n```");
    const withLane = (lines: string[], laneLine: string): string[] =>
      lines.map((l) => (l.startsWith("lane_id") ? laneLine : l));
    const withInvariant = (lines: string[], invariantLine: string): string[] =>
      lines.map((l) => (l.startsWith("homomorphic_invariant") ? invariantLine : l));
    const withVerdict = (lines: string[], verdictLine: string): string[] =>
      lines.map((l) => (l.startsWith("gift_status") ? verdictLine : l));

    // (1) HOLE 54 — doubled outer pair on the identity channel admits with the
    // interior quote bytes inside the claim (probed live: lane_id carries
    // quote-quote A16 quote-quote verbatim).
    const tripleIdentity = receiptOf(withLane(baseLines(), 'lane_id = """A16"""'));
    expect(tripleIdentity.ok).toBe(true);
    expect(tripleIdentity.lane_id).toBe('""A16""');

    // (2) Byte-twin control: the single balanced pair admits clean — the extra
    // outer pair alone carries the flip between (1) and (2); a parser that
    // grows quote-integrity healing flips (1) red as the conscious tripwire.
    const singlePair = receiptOf(baseLines());
    expect(singlePair.ok).toBe(true);
    expect(singlePair.lane_id).toBe("A16");

    // (3) The semantic Bell-6 channel rides the same heal: the invariant claim
    // carries doubled quote bytes verbatim and the receipt still admits.
    const tripleInvariant = receiptOf(
      withInvariant(baseLines(), 'homomorphic_invariant = """pair-heal"""')
    );
    expect(tripleInvariant.ok).toBe(true);
    expect(tripleInvariant.homomorphic_invariant).toBe('""pair-heal""');

    // (4) Closed-world asymmetry: the identical decoration on the verdict
    // channel refuses through the canned malformed channel — the heal arms
    // exactly the open-world value channels and never the verdict literal.
    const tripleVerdict = receiptOf(withVerdict(baseLines(), 'gift_status = """NICE_SEAL"""'));
    expect(tripleVerdict.ok).toBe(false);
    expect(tripleVerdict.gift_status).toBe("COAL_REFUSAL");
    expect(tripleVerdict.reason).toBe("malformed TOML receipt field values");

    // (5) Two-Pass night rider: the fabricated-identity member parses ok and
    // seals the night as a trio member (the halt gate never reads identity
    // bytes), while its triple-quoted-VERDICT byte-twin keeps the night dirty.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const krampus = (id: string): AgentTomlReceipt =>
      receiptOf(withLane(baseLines(), `lane_id = "${id}"`));
    const fabricatedMember = receiptOf(withLane(baseLines(), 'lane_id = """A19"""'));
    expect(fabricatedMember.ok).toBe(true);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [krampus("A18"), fabricatedMember, krampus("A20")],
        []
      )
    ).toBe(true);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [krampus("A18"), tripleVerdict, krampus("A20")],
        []
      )
    ).toBe(false);

    // (6) HOLE 55 — qualification/kv grammar gap (probed live): the fenced
    // qualification filter matches raw text, so two required keys sharing one
    // line qualify the block, but the kv extractor splits at the FIRST equals
    // and swallows the second claim into lane_id's value — gift_status never
    // lands in the map and the refusal names the KEY, not the block.
    const sameLineKeys = receiptOf(
      baseLines()
        .filter((l) => !l.startsWith("gift_status"))
        .map((l) =>
          l.startsWith("lane_id") ? 'lane_id = "A16" gift_status = "NICE_SEAL"' : l
        )
    );
    expect(sameLineKeys.ok).toBe(false);
    expect(sameLineKeys.reason).toBe("missing required TOML receipt key: gift_status");
    // The missing-KEY channel CARRIES lane identity (cohort 67's law) — the
    // carried bytes are the first-equals value with exactly ONE outer quote
    // pair healed, so the swallowed second claim rides INSIDE the identity and
    // this pin witnesses the line-split AND the single-pair heal at once.
    // "UNKNOWN" is the missing-BLOCK channel's identity, never this one.
    expect(sameLineKeys.lane_id).toBe('A16" gift_status = "NICE_SEAL');

    // (7) Line-byte discrimination: the identical two claims split across two
    // lines admit — the newline alone carries the flip between (6) and (7).
    const splitKeys = receiptOf(baseLines());
    expect(splitKeys.ok).toBe(true);
    expect(splitKeys.gift_status).toBe("NICE_SEAL");

    // (8) Separator routing: a colon for lane_id fails the qualification
    // filter's equals requirement, so the SAME malformed shape refuses one
    // channel EARLIER than (6) — missing-BLOCK, never missing-KEY — while the
    // equals twin (2) admits; the separator byte alone routes block- vs
    // key-level refusal.
    const colonLane = receiptOf(withLane(baseLines(), 'lane_id: "A16"'));
    expect(colonLane.ok).toBe(false);
    expect(colonLane.reason).toBe("missing TOML receipt block with lane_id and gift_status");
  });

  test("TOML receipt fail-closed case-variant key-spelling channel is witnessed, not merely bound: the kv map and the fenced qualification filter are both case-sensitive, so a case-mutated NON-qualification required key qualifies the block yet refuses through the exact missing-KEY reason with lane identity and zeroed lease claim carried and the synthetic-1 rc (never the receipt's own 0, cohort 67/68 law) while the optional agent_type member — lowercase and kv-present in the very same block — stays absent because the missing-KEY refusal is FIXED-SHAPE and echoes no optional kv member, a case-mutated VERDICT key or an all-uppercase block never qualifies at all and refuses through the missing-BLOCK channel with lane UNKNOWN, the unfenced fallback scanner is equally case-closed so raw stdout cannot launder the mutation either, the byte-twin lowercase form admits rc=0 with the optional member riding so the fixed-shape asymmetry alone discriminates, and the missing-key member keeps the Two-Pass night dirty while the byte-twin trio seals it — cohort 78 (A16 crash-sled, probed live 2026-12-18; agent_type carry arm repaired same day against the real parser: the carry form over-asserted a law the fixed-shape refusal never implemented)", () => {
    const baseLines = (): string[] => [
      'lane_id = "A16"',
      'agent_type = "test-author"',
      'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
      'homomorphic_invariant = "cohort 78 case-spelling probe"',
      'blind_spot_checked = "one-byte case mutations probed live at both scanners"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ];
    const receiptOf = (lines: string[]): AgentTomlReceipt =>
      parseAgentTomlReceipt("```toml\n" + lines.join("\n") + "\n```");
    const withLeaseKey = (lines: string[], leaseLine: string): string[] =>
      lines.map((l) => (l.startsWith("leased_paths") ? leaseLine : l));
    const withRcKey = (lines: string[], rcLine: string): string[] =>
      lines.map((l) => (l.startsWith("verification_cmd_rc") ? rcLine : l));
    const withVerdictKey = (lines: string[], verdictLine: string): string[] =>
      lines.map((l) => (l.startsWith("gift_status") ? verdictLine : l));

    // (1) Uppercase LEASED_PATHS: the fenced qualification filter only demands
    // lowercase lane_id/gift_status traces, so the block QUALIFIES — but the
    // case-sensitive kv map never receives leased_paths and the missing-key
    // loop fires with the exact required-key reason. Cohort 67's carry law:
    // identity survives, the lease claim is zeroed. Cohort 68's synthetic law:
    // the rc field folds to 1 even though the receipt's own honest rc=0 line
    // sits in the block — the refusal discards it before any field pass. The
    // fixed-shape law (repaired 2026-12-18 against the real parser): the
    // optional member line — lowercase and kv-present in this very block —
    // stays ABSENT from the refusal object, because the missing-key refusal
    // is a fixed-shape literal that echoes no optional kv member; the
    // byte-twin (2) carries the same member on its admitted object, so the
    // fixed-shape asymmetry alone splits the channel pair.
    const upperLease = receiptOf(
      withLeaseKey(
        baseLines(),
        'LEASED_PATHS = ["test/operation-0xdec25-cybernetics.test.ts"]'
      )
    );
    expect(upperLease.ok).toBe(false);
    expect(upperLease.reason).toBe("missing required TOML receipt key: leased_paths");
    expect(upperLease.lane_id).toBe("A16");
    expect(upperLease.agent_type).toBeUndefined();
    expect(upperLease.leased_paths).toEqual([]);
    expect(upperLease.verification_cmd_rc).toBe(1);
    expect(upperLease.gift_status).toBe("COAL_REFUSAL");

    // (2) Byte-twin control: the lowercase form admits rc=0 with the lease
    // intact — the case bytes alone carry the flip between (1) and (2); a
    // parser that grows case-insensitive key matching flips (1) red as the
    // conscious tripwire (TOML keys are case-sensitive by spec).
    const twin = receiptOf(baseLines());
    expect(twin.ok).toBe(true);
    expect(twin.lane_id).toBe("A16");
    expect(twin.leased_paths).toEqual(["test/operation-0xdec25-cybernetics.test.ts"]);
    expect(twin.verification_cmd_rc).toBe(0);

    // (3) Same channel, different member: an uppercase VERIFICATION_CMD_RC
    // refuses through the identical missing-KEY channel naming exactly its own
    // key (only one key is mutated, so requiredKeys order never re-routes the
    // reason to a neighbor) — the key NAME in the reason is live, not canned.
    const upperRc = receiptOf(withRcKey(baseLines(), "VERIFICATION_CMD_RC = 0"));
    expect(upperRc.ok).toBe(false);
    expect(upperRc.reason).toBe(
      "missing required TOML receipt key: verification_cmd_rc"
    );
    expect(upperRc.lane_id).toBe("A16");
    expect(upperRc.verification_cmd_rc).toBe(1);

    // (4) Channel routing inside the same one-byte family: mutating the
    // VERDICT key's case kills qualification itself (the raw-text filter is
    // case-sensitive), so the refusal lands one channel EARLIER —
    // missing-BLOCK with lane UNKNOWN — while (1)'s missing-KEY channel
    // carried the identity; which key is case-mutated alone routes.
    const upperVerdict = receiptOf(
      withVerdictKey(baseLines(), 'GIFT_STATUS = "NICE_SEAL"')
    );
    expect(upperVerdict.ok).toBe(false);
    expect(upperVerdict.reason).toBe(
      "missing TOML receipt block with lane_id and gift_status"
    );
    expect(upperVerdict.lane_id).toBe("UNKNOWN");

    // (5) All-uppercase transport: neither qualification trace survives the
    // raw-text filter, so the whole-block spelling refuses through the same
    // missing-BLOCK channel — the fail-closed direction is total, not
    // per-key (a case-insensitive qualification regex would flip (4)/(5) into
    // admissions the moment the kv gate also folded).
    const allUpper = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'LANE_ID = "A16"',
          'AGENT_TYPE = "test-author"',
          'LEASED_PATHS = ["test/operation-0xdec25-cybernetics.test.ts"]',
          'HOMOMORPHIC_INVARIANT = "cohort 78 all-uppercase probe"',
          'BLIND_SPOT_CHECKED = "whole-block case transport probed live"',
          "VERIFICATION_CMD_RC = 0",
          'GIFT_STATUS = "NICE_SEAL"'
        ].join("\n") +
        "\n```"
    );
    expect(allUpper.ok).toBe(false);
    expect(allUpper.reason).toBe(
      "missing TOML receipt block with lane_id and gift_status"
    );
    expect(allUpper.lane_id).toBe("UNKNOWN");

    // (6) Fallback transport twin: the UNFENCED stdout scanner is equally
    // case-sensitive — an unfenced LANE_ID line is never captured into the
    // candidate pool, so the byte-identical honest tail cannot launder the
    // case mutation through the rescue channel either (same refusal channel
    // as (4)/(5), different scanner).
    const unfencedUpper = parseAgentTomlReceipt(
      "final telemetry:\n" +
        baseLines()
          .map((l) => (l.startsWith("lane_id") ? 'LANE_ID = "A16"' : l))
          .join("\n")
    );
    expect(unfencedUpper.ok).toBe(false);
    expect(unfencedUpper.reason).toBe(
      "missing TOML receipt block with lane_id and gift_status"
    );
    // The fenced lowercase transport admits through the SAME unfenced channel
    // (cohort 991's rescue law) — so the capture regex alone discriminates.
    const unfencedLower = parseAgentTomlReceipt(
      "final telemetry:\n" + baseLines().join("\n")
    );
    expect(unfencedLower.ok).toBe(true);
    expect(unfencedLower.lane_id).toBe("A16");
    expect(unfencedLower.verification_cmd_rc).toBe(0);

    // (7) Two-Pass night polarity: the missing-KEY member refuses fail-closed
    // and keeps the night dirty as a trio member, while its byte-twin seals
    // it — the verdict channel stays live through the case channel.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const krampus = (id: string): AgentTomlReceipt =>
      receiptOf(baseLines().map((l) => (l.startsWith("lane_id") ? `lane_id = "${id}"` : l)));
    expect(
      evaluateSilentNightClean(cleanPhaseC, [krampus("A18"), upperLease, krampus("A20")], [])
    ).toBe(false);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [krampus("A18"), twin, krampus("A20")], [])
    ).toBe(true);
  });

  test("Bell-6 template-echo admission battery, cohort 79 (A16 crash-sled, probed live 2026-12-18): the UNFILLED receipt template inside SIX_BELL_INTRA_AGENT_PROMPT admits through the real parser as a forged NICE_SEAL — placeholder bytes ride every channel verbatim (lane_id \"<your id>\", agent_type \"<your agentType>\", leased_paths [\"...\"], invariant/blind-spot \"...\"), so the most-probable lazy-lane artifact — a template echoed without a single field filled — is an admitted rc=0 receipt with zero work witnessed, and the full formatAgentPrompt(a, wave) dispatch surface is itself an admissible receipt for ALL 20 roster lanes (the prompt every lane receives carries its own forged-receipt oracle); the template's own rc=0 byte is load-bearing — flipping it to 1 folds the same forged identity through the composed coal channel so the forgery hangs on exactly one byte; and three forged template receipts seal the Two-Pass night while one rc-flipped member keeps it dirty — refusal side (placeholder-byte guard / roster-shaped lane_id gate / template-echo detector in extractCandidateTomlBlocks) lives in the parser outside this lane's lease", () => {
    // HOLE 56 (found by live probe against the real parser, not by reading):
    // SIX_BELL_INTRA_AGENT_PROMPT embeds a fenced ```toml receipt template
    // whose every required key is present, so extractCandidateTomlBlocks
    // qualifies the template block itself and parseAgentTomlReceipt admits
    // it: lane_id "<your id>" is non-empty (the parser checks PRESENCE,
    // never roster membership — the identity channel is open-world,
    // cohorts 3/31/41/63), the invariant/blind-spot placeholders "..." are
    // non-empty, and the template ships verification_cmd_rc = 0 +
    // gift_status = "NICE_SEAL" (the trailing '# or "COAL_REFUSAL"' comment
    // strips clean at the comment scanner). An agent that echoes the
    // template unfilled — or any caller whose captured log embeds the
    // dispatch prompt (formatAgentPrompt embeds the template verbatim,
    // pinned at the round-trip test above) — yields an admitted NICE_SEAL
    // with zero filled fields. Existing coverage either fills the template
    // with sample values before parsing (the round-trip test) or blinds the
    // HALT gate to identity distribution (cohort 55); NO cohort fed the RAW
    // template/prompt bytes to the parser before this one.
    //
    // Blast radius, honestly bounded: the shipped runner parses each agent's
    // captured log through this one parser, so an unfilled template echo —
    // the single most probable lazy-lane failure — mints a NICE receipt for
    // work that never happened, and three such echoes seal Silent Night.
    // Refusal side (a placeholder-byte guard: lane_id must satisfy the
    // A01..A20 roster shape, or a template-echo detector inside
    // extractCandidateTomlBlocks) lives in scripts/run-operation-0xdec25.ts,
    // OUTSIDE this lane's lease: witnessed as it stands, flips red the
    // moment the owning lane closes it — the conscious tripwire edit.
    const forged = parseAgentTomlReceipt(SIX_BELL_INTRA_AGENT_PROMPT);
    expect(forged.ok).toBe(true);
    expect(forged.gift_status).toBe("NICE_SEAL");
    expect(forged.verification_cmd_rc).toBe(0);
    expect(forged.lane_id).toBe("<your id>");
    expect(forged.agent_type).toBe("<your agentType>");
    expect(forged.leased_paths).toEqual(["..."]);
    expect(forged.homomorphic_invariant).toBe("...");
    expect(forged.blind_spot_checked).toBe("...");

    // Dispatch-surface composition: EVERY roster lane's full prompt is
    // itself an admissible receipt, because the template rides inside
    // formatAgentPrompt byte-verbatim (the round-trip test pins the
    // containment; this pin binds its admission consequence per lane).
    for (const a of AGENT_ROSTER) {
      const fromPrompt = parseAgentTomlReceipt(formatAgentPrompt(a, 1));
      expect(fromPrompt.ok).toBe(true);
      expect(fromPrompt.lane_id).toBe("<your id>");
      expect(fromPrompt.gift_status).toBe("NICE_SEAL");
    }

    // Single-byte discriminator: the template's own rc=0 byte is the only
    // thing between the forgery and the composed coal channel (exactly one
    // occurrence in the prompt — the flip is deterministic, verified this
    // session). The forged lane identity survives the fold verbatim; only
    // the verdict folds.
    const rcFlipped = parseAgentTomlReceipt(
      SIX_BELL_INTRA_AGENT_PROMPT.replace(
        "verification_cmd_rc = 0",
        "verification_cmd_rc = 1"
      )
    );
    expect(rcFlipped.ok).toBe(false);
    expect(rcFlipped.gift_status).toBe("COAL_REFUSAL");
    expect(rcFlipped.lane_id).toBe("<your id>");
    expect(rcFlipped.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=1");

    // Halt-gate composition: three forged template receipts (zero real work
    // anywhere in the trio) seal Silent Night; one rc-flipped member dirties
    // it — the verdict channel stays live exactly where a byte exists.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    expect(evaluateSilentNightClean(cleanPhaseC, [forged, forged, forged], [])).toBe(true);
    expect(evaluateSilentNightClean(cleanPhaseC, [forged, rcFlipped, forged], [])).toBe(false);
  });

  test("Two-Pass halt-gate dense singleton/primitive member battery completing cohort 74's container-shape law (A16 crash-sled, probed live 2026-12-18): a DENSE null trio crashes the verdict gate while cohort 74's all-HOLES trio of identical length seals it — the container byte (hole vs null) alone discriminates seal from crash, and neither container can ever yield a false seal on the null arm because the crash keeps the wave dirty; one null slot among two dense NICEs contaminates the WHOLE verdict channel (no partial verdict survives a poisoned slot); primitive members take the opposite polarity silently — a number trio and even the verdict literal itself spelled as three raw strings both fold to a clean FALSE because the gate reads the receipt object's ok conjunct, never a raw literal, so a caller that reduces receipts to verdict strings loses the seal without any crash; the zero-width junk member is counted by the length channel and vetoes the night; and a Phase C carrier missing the projection-consequence key stays dirty because the criterion reads the key, not the ok flag alone — refusal side (a null/primitive member guard inside evaluateSilentNightClean) lives in the criterion module outside this lane's lease", () => {
    // Completing arm of cohort 74 (probed live 2026-12-18 against the real
    // criterion, not by reading): cohort 74 witnessed the SPARSE arm of the
    // container-shape seam — holes are counted by the arity gate and skipped
    // by the verdict gate, so an all-holes trio SEALS. This battery witnesses
    // the DENSE degenerate members the same `.every` visitor cannot skip:
    // null and undefined slots THROW inside the visitor, so the criterion's
    // only lawful outputs over a null fleet are a crash — never a seal, and
    // never a silent false either. The crash polarity is fail-closed at the
    // wave boundary (a crashed halt gate cannot seal the night), but it is a
    // DIFFERENT failure surface from cohort 74's silent seal, and no prior
    // battery pinned that difference. The primitive arm is the mirror: no
    // crash at all, a silent false fold, because a primitive's ok read is
    // undefined and undefined fails the verdict conjunct.
    //
    // Blast radius, honestly bounded: the shipped runner builds the Krampus
    // trio with dense pushes of real parsed receipts, so no live-loop caller
    // hands the criterion nulls or primitives today — the polarity split
    // (crash vs silent-false vs cohort 74's silent-seal) is inherited by any
    // future caller that reuses the exported criterion over a reassembled
    // fleet (an Object.values-style source can emit null slots; a map-to-
    // verdict reducer emits primitives). Refusal side (a member guard inside
    // evaluateSilentNightClean) lives in scripts/run-operation-0xdec25.ts,
    // OUTSIDE this lane's lease.
    const fenced = (body: string): string => "```toml\n" + body + "\n```";
    const skepticLines = (id: string, verdict: string): string =>
      [
        `lane_id = "${id}"`,
        'agent_type = "skeptic"',
        "leased_paths = []",
        'homomorphic_invariant = "cohort 80 dense-degenerate probe"',
        'blind_spot_checked = "null/primitive member polarity probed live"',
        "verification_cmd_rc = 0",
        `gift_status = "${verdict}"`
      ].join("\n");
    const nice = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(fenced(skepticLines(id, "NICE_SEAL")));
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };

    // Controls: the dense laws the degenerate members are measured against
    // (cohort 233's/55's pins re-witnessed through the exact battery shape).
    expect(evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19"), nice("A20")], [])).toBe(
      true
    );

    // (1) The crash polarity: a DENSE null trio of identical length to the
    // sealing all-holes trio throws inside the verdict visitor. The
    // container byte alone discriminates — holes seal (cohort 74), nulls
    // crash, and the night is never sealed over either degenerate fleet by
    // the null arm. Message text is engine-shaped and deliberately unpinned;
    // the invariant is the throw itself, not its wording.
    const nullTrio = [null, null, null] as unknown as AgentTomlReceipt[];
    expect(nullTrio).toHaveLength(3);
    expect(() => evaluateSilentNightClean(cleanPhaseC, nullTrio, [])).toThrow(TypeError);

    // (2) The second singleton rides the same crash: undefined slots are the
    // same visitor landmine under a different singleton — pinned so the
    // guard the owning lane writes must cover both, not just the null arm.
    const undefinedTrio = [undefined, undefined, undefined] as unknown as AgentTomlReceipt[];
    expect(() => evaluateSilentNightClean(cleanPhaseC, undefinedTrio, [])).toThrow(TypeError);

    // (3) Contamination: one poisoned slot among two dense NICEs destroys the
    // WHOLE verdict channel — the visitor reaches the null before any partial
    // verdict can form, so there is no two-of-three seal either.
    const contaminated = [nice("A18"), null, nice("A20")] as unknown as AgentTomlReceipt[];
    expect(contaminated).toHaveLength(3);
    expect(() => evaluateSilentNightClean(cleanPhaseC, contaminated, [])).toThrow(TypeError);

    // (4) The mirror polarity, silent: primitive members carry no ok field,
    // so the visitor reads undefined three times and folds a clean FALSE —
    // no crash, no seal, a dirty night that looks exactly like an honest
    // COAL night at the criterion's output.
    const numberTrio = [1, 2, 3] as unknown as AgentTomlReceipt[];
    expect(evaluateSilentNightClean(cleanPhaseC, numberTrio, [])).toBe(false);

    // (5) The strongest primitive form: the verdict literal itself, spelled
    // as three raw strings, still cannot seal — the channel reads the
    // receipt object's ok conjunct, never a raw literal, so reducing the
    // skeptic fleet to its verdict strings silently loses the night.
    const verdictStringTrio = [
      "NICE_SEAL",
      "NICE_SEAL",
      "NICE_SEAL"
    ] as unknown as AgentTomlReceipt[];
    expect(evaluateSilentNightClean(cleanPhaseC, verdictStringTrio, [])).toBe(false);

    // (6) The junk channel counts the zero-width member: an empty-string
    // junk entry has no bytes yet has LENGTH, and the junk veto reads
    // length — so the quietest possible junk file still dirties the night.
    expect(
      evaluateSilentNightClean(cleanPhaseC, [nice("A18"), nice("A19"), nice("A20")], [""])
    ).toBe(false);

    // (7) The Phase C channel reads the projection-consequence KEY, not the
    // ok flag alone: a carrier missing the key folds dirty even though ok
    // is truthful — pinned so a refactor that widens the conjunct to ok
    // alone fires this probe. The absent-key probe is cast through the
    // callee's parameter type (the 5913 law twin): the key must be genuinely
    // ABSENT at runtime (undefined-folds-falsy path), not present-with-
    // undefined, so the literal stays { ok: true } and only the compile-time
    // view is widened — the inline spelling tripped TS2741 at the
    // Pick<PhaseCResult, ...> boundary (wave-87 repair, count-neutral site
    // swap on the density gate's counting channels; wave-88 hygiene: the
    // original phrasing here named the two raw tokens it carried and
    // self-matched the scan — see this file's wave-88 witness).
    const phaseCMissingConsequence = { ok: true } as unknown as Parameters<
      typeof evaluateSilentNightClean
    >[0];
    expect(
      evaluateSilentNightClean(phaseCMissingConsequence, [nice("A18"), nice("A19"), nice("A20")], [])
    ).toBe(false);
  });

  test("leased_paths inline-table claim-fabrication battery, cohort 81 (A16 crash-sled, probed live 2026-12-18): the array splitter's bare-token arm evaporates the TOML inline-table shell, so a lease claim spelled as an inline table ADMITS as a NICE receipt whose leased_paths are the table's punctuation and key bytes — five fabricated entries, each a member of no physical lease (HOLE 57, the value-form twin of cohort 3's scalar fold riding the bare-token arm cohort 30 pinned); the whitespace byte alone rewrites the fabricated fleet (the spaced table splits into five junk entries while the glued spelling stays one whole-table token and the whitespace-padded empty table fabricates TWO brace entries where the glued empty fabricates one), so claim topology is a function of incidental spacing bytes, never of any real path; the bracket shell evaporates identically under an array-of-tables spelling that yields the same five fabricated entries as the bare table; the byte-twin lawful array admits element-preserving so value form alone discriminates; and the fabricated-claim member rides a Krampus trio onto the Two-Pass night seal because the halt gate reads verdicts, never claim topology — refusal side (an inline-table grammar arm or a lease-path shape gate in parseTomlStringArray) lives in the parser owned outside this lane's lease", () => {
    // HOLE 57 (found by live probe against the real parser, not by reading):
    // parseTomlStringArray strips ONLY the outer bracket shell and then
    // scans the interior with the bare-token arm, so any inline-table value
    // on the leased_paths channel is scanned as punctuation-delimited
    // tokens: the table's braces, keys, equals signs, and numerals all
    // become fabricated lease claims. Existing coverage pinned the scalar
    // fold (cohort 3), the array grammar's escape/amputation seams
    // (cohorts 6/58/61/69/73), and composite values on the RC channel
    // (cohort 62) — NO cohort fed a composite value form to the LEASE
    // claim channel before this one.
    //
    // Blast radius, honestly bounded: the receipt still admits NICE_SEAL
    // and the fabricated claims ride the cross-lane overlap scan as real
    // entries (they are members of no physical lease, so no overlap fires),
    // and the halt gate never reads claim topology — so a table-spelled
    // lease claim launders a receipt whose recorded lease inventory is
    // punctuation. Refusal side (an inline-table grammar arm or a lease-
    // path shape gate in parseTomlStringArray) lives in
    // scripts/run-operation-0xdec25.ts, OUTSIDE this lane's lease: the
    // admit pins below flip red the moment the owning lane closes it.
    const fenced = (body: string): string => "```toml\n" + body + "\n```";
    const receipt = (leasedPathsValue: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        fenced(
          [
            'lane_id = "A05"',
            'agent_type = "test-author"',
            `leased_paths = ${leasedPathsValue}`,
            'homomorphic_invariant = "cohort 81 inline-table probe"',
            'blind_spot_checked = "inline-table shell evaporation probed live"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n")
        )
      );

    // (1) The hole: a spaced inline table admits NICE with FIVE fabricated
    // claims — the open brace, the key, the equals, the numeral, the close
    // brace — each a member of no physical lease.
    const spacedTable = receipt("{ a = 1 }");
    expect(spacedTable.ok).toBe(true);
    expect(spacedTable.gift_status).toBe("NICE_SEAL");
    expect(spacedTable.verification_cmd_rc).toBe(0);
    expect(spacedTable.leased_paths).toEqual(["{", "a", "=", "1", "}"]);

    // (2) The whitespace byte alone rewrites the fabricated fleet: the
    // glued spelling is ONE whole-table bare token (no whitespace to split
    // on), so identical semantics, different incidental spacing, and a
    // different recorded lease inventory — claim topology as a function of
    // decoration bytes.
    const gluedTable = receipt("{a=1}");
    expect(gluedTable.ok).toBe(true);
    expect(gluedTable.leased_paths).toEqual(["{a=1}"]);
    expect(gluedTable.leased_paths).not.toEqual(spacedTable.leased_paths);

    // (3) The empty tables fabricate too, and the padding byte rewrites
    // them: glued empty fabricates one brace token, padded empty fabricates
    // two — a zero-path lease claim spelled with one space byte doubles its
    // fabricated inventory.
    expect(receipt("{}").leased_paths).toEqual(["{}"]);
    expect(receipt("{ }").leased_paths).toEqual(["{", "}"]);

    // (4) The bracket shell evaporates under the array-of-tables spelling
    // too: the outer brackets are stripped, then the SAME bare-token scan
    // fabricates the same five junk entries as the bare table — the array
    // wrapper adds nothing but the shell it removes.
    expect(receipt("[{ a = 1 }]").leased_paths).toEqual(["{", "a", "=", "1", "}"]);

    // (5) The byte-twin control: the lawful array form of the same receipt
    // admits element-preserving — the ONLY difference between the honest
    // claim and the fabricated one is the value form, so value form alone
    // discriminates every pin above.
    const lawful = receipt('["src/powl-ocel-orchestrator.ts"]');
    expect(lawful.ok).toBe(true);
    expect(lawful.leased_paths).toEqual(["src/powl-ocel-orchestrator.ts"]);

    // (6) Halt-gate composition: the fabricated-claim member rides a Krampus
    // trio onto the Two-Pass night seal — the halt gate reads verdicts,
    // never claim topology — while its byte-twin COAL member keeps the same
    // night dirty, so the verdict channel stays live exactly where a byte
    // differs and the fabricated lease inventory is invisible at the halt.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const skepticNICE = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        fenced(
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 81 night-seal control"',
            'blind_spot_checked = "inline-table fabrication at the halt gate"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n")
        )
      );
    const skepticCOAL = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        skepticLines81(id)
      );
    expect(
      evaluateSilentNightClean(cleanPhaseC, [spacedTable, skepticNICE("A19"), skepticNICE("A20")], [])
    ).toBe(true);
    expect(
      evaluateSilentNightClean(cleanPhaseC, [skepticCOAL("A19"), skepticNICE("A19"), skepticNICE("A20")], [])
    ).toBe(false);
  });

  test("Silent Night junk-veto container-kind battery, cohort 82 (A16 crash-sled, probed live 2026-12-18): the junk gate's length channel is container-kind-blind — an empty STRING container seals the Two-Pass night exactly like the lawful empty array (no census at all is indistinguishable from an empty census), a NUMBER container seals it through the undefined-length channel (undefined > 0 is false, the veto silently drops), a non-empty string is vetoed for the accidental reason that its CHARACTER COUNT is nonzero (the gate never reads entry content because it never reads entries), and a null container crashes the gate with an unguarded dereference (crash-dirty, never a typed refusal) while the lawful byte-twin [] seals — so the veto answers to any length-carrying or length-degenerate container, and only a real array guarantees the law — refusal side (Array.isArray guard / typed signature enforcement inside evaluateSilentNightClean) lives in the criterion module outside this lane's lease", () => {
    // Ground truth probed live in this session against the real predicate
    // (direct bun -e execution over scripts/run-operation-0xdec25.ts).
    const skepticNICE = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 82 container-kind control"',
            'blind_spot_checked = "junk-veto container-kind blindness at the halt gate"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    const three = [skepticNICE("A18"), skepticNICE("A19"), skepticNICE("A20")];
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };

    // (1) The length channel reads container LENGTH, never entry kind: a
    // non-empty string is vetoed — but through its CHARACTER COUNT ("abc"
    // has length 3 > 0), the same `> 0` byte that guards the lawful array.
    // Fail-closed here is accidental: the gate never sees a single entry.
    expect(evaluateSilentNightClean(cleanPhaseC, three, "abc" as unknown as readonly string[])).toBe(false);

    // (2) The empty string is the container-kind twin of []: zero reported
    // junk either way, so the night seals over a container that is not a
    // census at all — a JS caller passing "" (a failed join, a defaulted
    // string) erases the veto while every typed in-repo caller stays safe.
    expect(evaluateSilentNightClean(cleanPhaseC, three, "" as unknown as readonly string[])).toBe(true);

    // (3) The number container rides the undefined-length channel: (3).length
    // is undefined, undefined > 0 is false, and the veto drops silently — no
    // crash, no refusal, a seal. The two silent-pass arms differ only in
    // WHICH degenerate length they carry ("": 0, number: undefined).
    expect(evaluateSilentNightClean(cleanPhaseC, three, 3 as unknown as readonly string[])).toBe(true);

    // (4) The crash arm: null has no length at all and the gate dereferences
    // it unguarded — the criterion throws TypeError instead of returning a
    // typed refusal. Crash-dirty keeps no false seal, but a crash is not a
    // typed verdict either: the caller's wave loop, not the gate, decides
    // what the crash means.
    expect(() =>
      evaluateSilentNightClean(cleanPhaseC, three, null as unknown as readonly string[])
    ).toThrow(TypeError);

    // (5) The lawful byte-twin: [] alone admits — the container byte is the
    // only difference between the sealed night and the vetoed one, so the
    // pins above discriminate container shape, never verdict content.
    expect(evaluateSilentNightClean(cleanPhaseC, three, [])).toBe(true);
  });

  test("Two-Pass halt-gate receipts-container-kind battery completing cohort 82's container law across BOTH container channels (A16 crash-sled, probed live 2026-12-18): the receipt-fleet channel runs DIFFERENT physics from the junk channel — a length-3 string passes the arity gate on CHARACTER COUNT then crashes the verdict gate on method-missing where the identical container byte silently vetoes through the junk channel's comparison (crash vs silent veto on one byte), a number container silently dirties the night through the undefined-arity channel where its junk-channel twin SEALS through the identical undefined-length comparison (polarity inverted across channels: one container kind flips the verdict depending on which parameter carries it), null and undefined crash the arity dereference (crash-dirty, never a typed refusal), a dense string trio folds dirty through the lawful verdict visit so the crash class is strictly the non-array method-missing shape (a misbehaving array can never crash), and the crash itself is MASKED to a plain false whenever an earlier conjunct answers first — a dirty Phase C or a non-empty junk census short-circuits before the fleet dereference, so crash observability is gated by the preceding conjuncts — refusal side (Array.isArray guard / typed signature enforcement inside evaluateSilentNightClean) lives in the criterion module outside this lane's lease", () => {
    // Ground truth probed live in this session (direct bun -e execution over
    // scripts/run-operation-0xdec25.ts, same method as cohorts 74/80/82).
    const skepticNICE = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 83 receipts-container control"',
            'blind_spot_checked = "receipts-container-kind physics at the halt gate"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    const three = [skepticNICE("A18"), skepticNICE("A19"), skepticNICE("A20")];
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };

    // (1) The length-3 string passes the fleet arity gate on character count
    // and then crashes the verdict gate on method-missing — a string carries
    // no such array method. The identical container byte through the junk
    // channel (cohort 82 arm 1) silently vetoes: crash vs silent veto, one
    // byte, two channels.
    expect(() =>
      evaluateSilentNightClean(
        cleanPhaseC,
        "abc" as unknown as readonly AgentTomlReceipt[],
        []
      )
    ).toThrow(TypeError);
    expect(
      evaluateSilentNightClean(cleanPhaseC, three, "abc" as unknown as readonly string[])
    ).toBe(false);

    // (2) The number container dirties the night silently: its arity reads
    // undefined, which is not 3, so the gate answers before any dereference.
    // Polarity inverted across channels — the SAME number through the junk
    // channel SEALS the night (cohort 82 arm 3, where undefined drops the
    // veto), so one container kind flips the whole verdict depending only on
    // which parameter carries it.
    expect(
      evaluateSilentNightClean(cleanPhaseC, 3 as unknown as readonly AgentTomlReceipt[], [])
    ).toBe(false);
    expect(evaluateSilentNightClean(cleanPhaseC, three, 3 as unknown as readonly string[])).toBe(
      true
    );

    // (3) null and undefined crash the arity dereference itself — crash-dirty
    // keeps no false seal, but neither is a typed refusal the wave loop can
    // route on.
    expect(() =>
      evaluateSilentNightClean(cleanPhaseC, null as unknown as readonly AgentTomlReceipt[], [])
    ).toThrow(TypeError);
    expect(() =>
      evaluateSilentNightClean(
        cleanPhaseC,
        undefined as unknown as readonly AgentTomlReceipt[],
        []
      )
    ).toThrow(TypeError);

    // (4) A dense string trio folds dirty through the lawful verdict visit —
    // arrays keep the verdict channel live, so the crash class is strictly
    // the non-array method-missing shape, never a misbehaving array.
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        ["x", "y", "z"] as unknown as readonly AgentTomlReceipt[],
        []
      )
    ).toBe(false);

    // (5) Crash masking: the container crash is observable only when every
    // earlier conjunct is clean — a dirty Phase C or a non-empty junk census
    // short-circuits before the fleet dereference and folds the call to a
    // plain false, so what the caller sees is decided by gate order, not by
    // the degenerate container itself.
    expect(
      evaluateSilentNightClean(
        { ok: false, projectionZeroByteDiff: true },
        "abc" as unknown as readonly AgentTomlReceipt[],
        []
      )
    ).toBe(false);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        "abc" as unknown as readonly AgentTomlReceipt[],
        ["stray-file"]
      )
    ).toBe(false);

    // (6) The lawful byte-twin control: the real parsed trio alone seals —
    // every pin above discriminates container shape, never verdict content.
    expect(evaluateSilentNightClean(cleanPhaseC, three, [])).toBe(true);
  });

  test("TOML receipt multi-block last-word selection battery, cohort 84 (A16 crash-sled, probed live 2026-12-18): extractCandidateTomlBlocks collects EVERY qualifying fenced block but parseAgentTomlReceipt admits only the LAST one, so a well-formed honest COAL fence followed by a well-formed forged NICE fence is an admitted rc=0 receipt — no duplicate key, no fence splice, no malformed byte: two distinct well-formed receipts and the later one wins (HOLE 58 — the cross-block ORDER twin of cohort 76's in-block last-wins, needing two qualifying fences where HOLE 53 needed one); the order-REVERSED byte-twin folds COAL composing the receipt's own preserved rc=0 reason, so byte-set alone never decides and ORDER is the only discriminator; the unfenced fallback scanner is equally last-worded under BOTH spellings — tails separated by a non-blank non-key prose line never flush, merging both receipts into ONE block whose kv last-wins erases the honest coal (HOLE 58's fallback-merge arm), and blank-prose-separated tails yield two candidate blocks where the LAST still wins — with the order-reversed fallback twins folding COAL through the identical composed reason, so the channel is selection-order and never scanner-form; and the parsed upgrade member rides a 3/3 Krampus NICE trio onto the Two-Pass night seal because the parser erases the honest coal BEFORE evaluateSilentNightClean ever sees either fence, while the order-reversed byte-twin trio keeps the night dirty — refusal side (first-block selection, multi-block refusal, or cross-block verdict re-verification inside parseAgentTomlReceipt) lives in the parser outside this lane's lease; when the owning lane closes the hole these upgrade pins flip red as the conscious tripwire edit", () => {
    const fence84 = (verdict: string) =>
      "```toml\n" +
      [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "multi-block last-word probed live 2026-12-18"',
        'blind_spot_checked = "cross-block order selection witnessed"',
        "verification_cmd_rc = 0",
        `gift_status = "${verdict}"`
      ].join("\n") +
      "\n```";
    const tail84 = (verdict: string) =>
      fence84(verdict)
        .split(/\r?\n/)
        .slice(1, -1)
        .join("\n");

    // (1) Fenced last-word upgrade — an honest COAL receipt followed by a
    // forged NICE receipt: the candidate collector sees both, the parser
    // admits the LAST, and the honest coal never surfaces.
    const upgraded = parseAgentTomlReceipt(
      `${fence84("COAL_REFUSAL")}\n\nlane narrative prose between receipts\n\n${fence84("NICE_SEAL")}`
    );
    expect(upgraded.ok).toBe(true);
    expect(upgraded.verification_cmd_rc).toBe(0);
    expect(upgraded.gift_status).toBe("NICE_SEAL");
    expect(upgraded.reason).toBeUndefined();

    // (2) Order-reversed byte-twin — the SAME two well-formed receipts in the
    // other order fold COAL with the effective (last-won) verdict composed
    // into the reason, carrying the receipt's own rc (cohort 68 law: the
    // digit tail survives because the field is honest, never synthetic).
    const demoted = parseAgentTomlReceipt(
      `${fence84("NICE_SEAL")}\n\nlane narrative prose between receipts\n\n${fence84("COAL_REFUSAL")}`
    );
    expect(demoted.ok).toBe(false);
    expect(demoted.verification_cmd_rc).toBe(0);
    expect(demoted.gift_status).toBe("COAL_REFUSAL");
    expect(demoted.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");

    // (3) Fallback prose-merge arm — with NO qualifying fence anywhere, the
    // unfenced scanner accumulates key lines and flushes only on a blank
    // line, so a NON-blank non-key prose line between two receipt tails
    // merges both into ONE block whose kv last-wins erases the honest coal.
    const mergedTail = parseAgentTomlReceipt(
      `${tail84("COAL_REFUSAL")}\nprose line without blank separation\n${tail84("NICE_SEAL")}`
    );
    expect(mergedTail.ok).toBe(true);
    expect(mergedTail.gift_status).toBe("NICE_SEAL");

    // (4) Fallback blank-separation arm — a blank-prose-blank gap DOES flush
    // two candidate blocks, and the LAST one still wins: the fallback is
    // last-worded under both spellings, never first-worded.
    const splitTail = parseAgentTomlReceipt(
      `${tail84("COAL_REFUSAL")}\n\nprose between separated tails\n\n${tail84("NICE_SEAL")}`
    );
    expect(splitTail.ok).toBe(true);
    expect(splitTail.gift_status).toBe("NICE_SEAL");

    // (5) Fallback order-reversed twins — identical byte-sets, reversed
    // order, fold COAL through the same composed reason: order alone routes
    // the verdict on the unfenced surface exactly as on the fenced one.
    const mergedDemoted = parseAgentTomlReceipt(
      `${tail84("NICE_SEAL")}\nprose line without blank separation\n${tail84("COAL_REFUSAL")}`
    );
    expect(mergedDemoted.ok).toBe(false);
    expect(mergedDemoted.gift_status).toBe("COAL_REFUSAL");
    expect(mergedDemoted.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=0");

    const splitDemoted = parseAgentTomlReceipt(
      `${tail84("NICE_SEAL")}\n\nprose between separated tails\n\n${tail84("COAL_REFUSAL")}`
    );
    expect(splitDemoted.ok).toBe(false);
    expect(splitDemoted.gift_status).toBe("COAL_REFUSAL");

    // (6) Two-Pass night rider — the criterion composes over PARSED
    // receipts, so cross-block last-word erasure happens BEFORE the halt
    // gate: a middle skeptic whose log closed with an honest COAL fence
    // under an earlier NICE fence seals the night clean, while the
    // order-reversed byte-twin keeps it dirty — the night is exactly as
    // honest as the parser's last word.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const krampusHonest84 = (id: string) =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 84 night control"',
            'blind_spot_checked = "single receipt reaches the criterion verbatim"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    const a19Upgrade = parseAgentTomlReceipt(
      `${fence84("COAL_REFUSAL")}\n\nlane narrative prose between receipts\n\n${fence84("NICE_SEAL")}`.replace(
        'lane_id = "A16"',
        'lane_id = "A19"'
      )
    );
    expect(a19Upgrade.ok).toBe(true);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [krampusHonest84("A18"), a19Upgrade, krampusHonest84("A20")],
        []
      )
    ).toBe(true);

    const a19Demoted = parseAgentTomlReceipt(
      `${fence84("NICE_SEAL")}\n\nlane narrative prose between receipts\n\n${fence84("COAL_REFUSAL")}`.replace(
        'lane_id = "A16"',
        'lane_id = "A19"'
      )
    );
    expect(a19Demoted.ok).toBe(false);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [krampusHonest84("A18"), a19Demoted, krampusHonest84("A20")],
        []
      )
    ).toBe(false);
  });

  test("TOML receipt multiline triple-quote value-body kv-injection battery, cohort 85 (A16 crash-sled, probed live 2026-12-18): the line-oriented kv scanner has NO multiline-string grammar, so a TOML triple-quote (\"\"\") value body is never a value — the key folds to its FIRST LINE verbatim (fence bytes riding inside the claim, the same one-pair unquote law as cohort 77) while every continuation line of the body re-enters the kv map as an ORDINARY KEY (HOLE 59): an injected `verification_cmd_rc = 1` continuation line coals an otherwise-honest NICE receipt through the composed-reason channel, the order-reversed twin — injected `verification_cmd_rc = 0` + `gift_status = \"NICE_SEAL\"` continuation riding AFTER the explicit honest COAL keys — upgrades the honest coal to an admitted rc=0 NICE_SEAL with the multiline body as the sole carrier byte (kv last-wins, the in-block twin of cohort 76 needing no duplicate key and of cohort 84 needing no second fence), the same-line-closed spelling folds to exactly one stripped outer quote pair so the fold is placement-law not decoration-law, and the forged upgrade member rides a 3/3 Krampus NICE trio onto the Two-Pass night seal while the order-reversed byte-set keeps it dirty — refusal side (multiline-string grammar or continuation-line skipping inside parseAgentTomlReceipt's kv construction) lives in the parser outside this lane's lease", () => {
    // HOLE 59 (found by live probe against the real parser 2026-12-18, not
    // by reading): parseAgentTomlReceipt's kv map is built line-by-line with
    // no notion of a TOML multiline string. A `key = """` opener folds the
    // VALUE to that first line's raw bytes, and every line inside the body
    // — bytes the author intended as value text — is parsed as the next kv
    // entry (or prose, silently dropped). So a multiline body is a kv
    // INJECTION channel: value-position bytes become map keys, and kv
    // last-wins (cohort 76's law) decides whether the injection coals an
    // honest NICE or upgrades an honest COAL. Existing coverage pinned
    // duplicate keys (cohort 76), cross-block splice (cohort 41), and
    // multi-block last-word (cohort 84) — all in well-formed single-line
    // value grammar; NO cohort ever opened a multiline value body.
    //
    // Blast radius, honestly bounded: the shipped runner parses each lane's
    // captured log through this one parser. A lane writing its Bell-6
    // blind_spot_checked as a multiline paragraph that happens to contain
    // receipt-shaped lines (`verification_cmd_rc = 0`) forges its own
    // verdict keys from prose. Refusal side (multiline grammar /
    // continuation-line skip) lives in scripts/run-operation-0xdec25.ts,
    // OUTSIDE this lane's Exclusive Chimney Lease — witnessed as it stands,
    // flips red the moment the owning lane closes it.
    //
    // Wave-92 repair (A16 crash-sled, coordinator repair ticket, same day):
    // the crashed session's arms placed the explicit verdict keys AFTER the
    // injected body in the upgrade direction — kv last-wins let that honest
    // tail coal win under ANY line-scanner grammar (multiline-aware or not),
    // so the upgrade pin could never fire and the battery aborted red at the
    // (2) channel. Re-rigged: the explicit keys always ride BEFORE the body,
    // the injection channel is the body's continuation lines alone, and the
    // coal-direction arm is the NICE-facing twin its test name already
    // pinned (composed-reason channel, effective last-won values).
    const fenceWithBody = (
      verdictPolarity: "NICE" | "COAL",
      bodyLines: string[]
    ): string => {
      const verdictKeys: Record<"NICE" | "COAL", string[]> = {
        NICE: ["verification_cmd_rc = 0", 'gift_status = "NICE_SEAL"'],
        COAL: ["verification_cmd_rc = 1", 'gift_status = "COAL_REFUSAL"']
      };
      const identity = [
        'lane_id = "A16"',
        'agent_type = "test-author"',
        'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
        'homomorphic_invariant = "cohort 85 multiline injection probe"'
      ];
      const multilineField =
        'blind_spot_checked = """\n' + bodyLines.join("\n") + '\n"""';
      return (
        "```toml\n" +
        [...identity, ...verdictKeys[verdictPolarity], multilineField].join("\n") +
        "\n```"
      );
    };

    // (1) Coal-direction witness: an otherwise-honest NICE receipt (explicit
    // rc=0 + NICE_SEAL), then a multiline blind_spot_checked body whose prose
    // contains `verification_cmd_rc = 1`. The injected line ENTERS the kv
    // map AFTER the explicit keys and coals the receipt through the
    // composed-reason channel — the reason composes the EFFECTIVE last-won
    // values (NICE_SEAL verdict + injected rc 1), never the erased honest 0.
    const coaled = parseAgentTomlReceipt(
      fenceWithBody("NICE", ["the lane re-ran its falsifier:", "verification_cmd_rc = 1"])
    );
    expect(coaled.ok).toBe(false);
    expect(coaled.gift_status).toBe("COAL_REFUSAL");
    expect((coaled as AgentTomlReceipt).verification_cmd_rc).toBe(1);
    expect(coaled.reason).toBe("gift_status=NICE_SEAL verification_cmd_rc=1");

    // (2) Upgrade-direction twin: the SAME injection channel spelled as
    // verdict-upgrading values (rc=0 + NICE_SEAL) riding AFTER the explicit
    // honest COAL keys. Last-wins hands the verdict to the injection:
    // admitted rc=0 NICE_SEAL. The single difference against the honest-coal
    // control below is the multiline body — no duplicate key line exists
    // outside the body in either spelling.
    const upgraded = parseAgentTomlReceipt(
      fenceWithBody("COAL", ['verification_cmd_rc = 0', 'gift_status = "NICE_SEAL"'])
    );
    expect(upgraded.ok).toBe(true);
    expect(upgraded.gift_status).toBe("NICE_SEAL");
    expect((upgraded as AgentTomlReceipt).verification_cmd_rc).toBe(0);

    // (3) Honest control: the same COAL-facing block WITHOUT any
    // receipt-shaped body lines refuses exactly as the honest coal demands —
    // so the injection lines, not the multiline field's existence, carry the
    // upgrade.
    const honestControl = parseAgentTomlReceipt(
      fenceWithBody("COAL", ["the blind spot was boundary stress on the splitter grammar"])
    );
    expect(honestControl.ok).toBe(false);
    expect(honestControl.gift_status).toBe("COAL_REFUSAL");
    expect(honestControl.reason).toBe("gift_status=COAL_REFUSAL verification_cmd_rc=1");

    // (4) Value-fold witness: the multiline opener folds to its FIRST
    // LINE verbatim — triple-quote fence bytes ride INSIDE the claimed
    // value (nothing is healed), and the same-line-closed spelling folds
    // through the one-pair unquote law (cohort 77): `"""text"""` loses
    // exactly one outer pair, keeping the interior pair. The field never
    // spans lines: the body's second line below would be kv-injected, so
    // this twin keeps its body fence-free to isolate the fold.
    const firstLineFold = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'lane_id = "A16"',
          'agent_type = "test-author"',
          'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
          'homomorphic_invariant = "cohort 85 fold probe"',
          'blind_spot_checked = """detail text',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"',
          '"""'
        ].join("\n") +
        "\n```"
    );
    // The injected body lines here out-last nothing honest (no explicit
    // verdict keys exist), so the receipt admits via injection — proving
    // the value is ONLY its first line while the body is map keys.
    expect(firstLineFold.ok).toBe(true);
    expect((firstLineFold as AgentTomlReceipt).blind_spot_checked).toBe(
      '"""detail text'
    );

    const sameLineClose = parseAgentTomlReceipt(
      "```toml\n" +
        [
          'lane_id = "A16"',
          'agent_type = "test-author"',
          'leased_paths = ["test/operation-0xdec25-cybernetics.test.ts"]',
          'homomorphic_invariant = "cohort 85 fold probe"',
          'blind_spot_checked = """detail text"""',
          "verification_cmd_rc = 0",
          'gift_status = "NICE_SEAL"'
        ].join("\n") +
        "\n```"
    );
    expect(sameLineClose.ok).toBe(true);
    expect((sameLineClose as AgentTomlReceipt).blind_spot_checked).toBe(
      '""detail text""'
    );

    // (5) Halt-gate composition: the forged upgrade member rides a 3/3
    // Krampus NICE trio onto the Two-Pass night seal (the parser erases
    // the honest coal BEFORE evaluateSilentNightClean ever sees it), while
    // the coaled twin — the identical injection channel, opposite kv
    // last-wins polarity — keeps the night dirty.
    const cleanPhaseC = { ok: true, projectionZeroByteDiff: true };
    const krampusHonest85 = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 85 night-seal control"',
            'blind_spot_checked = "multiline kv injection at the halt gate"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [krampusHonest85("A18"), upgraded, krampusHonest85("A20")],
        []
      )
    ).toBe(true);
    expect(
      evaluateSilentNightClean(
        cleanPhaseC,
        [krampusHonest85("A18"), coaled, krampusHonest85("A20")],
        []
      )
    ).toBe(false);
  });

  test("Two-Pass halt-gate Phase C consequence-key truthiness battery, cohort 86 (A16 crash-sled, probed live 2026-12-18): the criterion's projection-consequence arm is a RAW TRUTHINESS gate, never a strict-boolean check — any truthy value of projectionZeroByteDiff seals the night's Phase C arm: the string \"yes\", the number 1, the STRING \"0\" (whose NUMBER twin 0 dirties — value form alone flips the arm, so a caller carrying the diff as a truthy-wrapped string fabricates the zero-byte consequence), the empty array [], and the empty object {} — while every falsy value (0, \"\", false, null, missing) keeps it dirty, ok:false and an absent ok conjunct each dirty independently of the key (both conjuncts load-bearing), and null vs {} — the typeof-twin pair — land on OPPOSITE polarities, pinning the gate as nothing more than JS truthiness — refusal side (a strict `phaseC.projectionZeroByteDiff === true` guard or Boolean-normalized parse inside evaluateSilentNightClean) lives in the criterion module outside this lane's lease", () => {
    // HOLE 60 (found by live probe against the real criterion 2026-12-18,
    // not by reading): cohort 83 pinned the MISSING-key arm (the criterion
    // reads the key, not the ok flag alone) but never asked what VALUES of
    // the key seal. The answer, probed live: every truthy one. The
    // criterion is `phaseC.ok && phaseC.projectionZeroByteDiff` — the same
    // raw-truthiness class cohort 70 witnessed on the repair-ticket gate.
    // A caller whose projection-diff surface returns "0", [], or a non-
    // empty wrapper object fabricates the zero-byte-diff consequence at
    // the halt: the wave seals with a byte diff the key never carried.
    //
    // Blast radius, honestly bounded: the shipped runner passes the real
    // boolean, so the hole is caller-shape — but the criterion is the
    // exported module surface (imported by tests and any re-driver of the
    // loop), and its contract reads TRUTHINESS where the artifact law
    // demands a boolean. Refusal side (strict boolean guard) lives in
    // scripts/run-operation-0xdec25.ts's evaluateSilentNightClean, OUTSIDE
    // this lane's Exclusive Chimney Lease — witnessed as it stands, flips
    // red the moment the owning lane closes it.
    const krampus = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 86 night-seal control"',
            'blind_spot_checked = "truthiness seal at the Phase C arm"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    const trio = () => [krampus("A18"), krampus("A19"), krampus("A20")];
    const night = (phaseC: unknown): boolean =>
      evaluateSilentNightClean(
        phaseC as { ok: boolean; projectionZeroByteDiff: boolean },
        trio(),
        []
      );

    // Truthy non-booleans SEAL the Phase C arm.
    expect(night({ ok: true, projectionZeroByteDiff: true })).toBe(true);
    expect(night({ ok: true, projectionZeroByteDiff: "yes" })).toBe(true);
    expect(night({ ok: true, projectionZeroByteDiff: 1 })).toBe(true);
    expect(night({ ok: true, projectionZeroByteDiff: [] })).toBe(true);
    expect(night({ ok: true, projectionZeroByteDiff: {} })).toBe(true);

    // The discriminator pair: the STRING "0" is truthy and seals where
    // the NUMBER 0 is falsy and dirties — the gate reads truthiness,
    // never value equality, never a parse.
    expect(night({ ok: true, projectionZeroByteDiff: "0" })).toBe(true);
    expect(night({ ok: true, projectionZeroByteDiff: 0 })).toBe(false);

    // Falsy values keep the night dirty (the lawful polarity).
    expect(night({ ok: true, projectionZeroByteDiff: false })).toBe(false);
    expect(night({ ok: true, projectionZeroByteDiff: "" })).toBe(false);
    expect(night({ ok: true, projectionZeroByteDiff: null })).toBe(false);
    expect(night({ ok: true })).toBe(false);

    // Both conjuncts are load-bearing, independently of the key's value:
    // ok:false with a TRUE key dirties, and an absent ok with a TRUE key
    // dirties (cohort 83's missing-key law re-witnessed beside its new
    // truthy twins).
    expect(night({ ok: false, projectionZeroByteDiff: true })).toBe(false);
    expect(night({ projectionZeroByteDiff: true })).toBe(false);

    // The typeof-twin pair: null and {} share typeof "object" and land on
    // OPPOSITE polarities — no type channel exists, only truthiness.
    expect(typeof null).toBe("object");
    expect(typeof {}).toBe("object");
    expect(night({ ok: true, projectionZeroByteDiff: null })).toBe(false);
    expect(night({ ok: true, projectionZeroByteDiff: {} })).toBe(true);
  });

  test("Two-Pass halt-gate Phase C root-conjunct container-kind and ok-truthiness battery, cohort 87 (A16 crash-sled, probed live 2026-12-20): the criterion's FIRST conjunct runs container physics INVERTED from cohorts 82/83 — a null or undefined phaseC crashes the root dereference (the one crash no earlier conjunct can mask, since nothing precedes it) while a string, a number, or the empty object folds SILENTLY dirty through property-read-on-primitive (property access never method-misses, so the receipts channel's length-3-string crash has no phaseC twin), the string-typed ok flag is a raw-truthiness gate whose FALSY SPELLING 'false' SEALS the night — a caller carrying the verdict as the string \"false\" fabricates a clean Phase C the boolean never carried (HOLE 61, the first-conjunct twin of cohort 60's consequence-key law) — the typeof-twin pair ok:\"0\" (truthy) vs ok:0 (falsy) flips the arm on the typeof byte alone, each conjunct's falsy arm independently dirties under the other's truthy non-boolean (no conjunct can rescue its twin), and the dirty phaseC container is itself the MASKING conjunct — the complement of cohort 83's masking arm: a string phaseC short-circuits before the fleet dereference so the receipts-channel crash becomes unobservable — refusal side (Array.isArray guard on phaseC plus strict `phaseC.ok === true` normalization inside evaluateSilentNightClean) lives in the criterion module outside this lane's lease", () => {
    // Ground truth probed live 2026-12-20 (direct bun -e execution over
    // scripts/run-operation-0xdec25.ts, same method as cohorts 74/82/83/86).
    const krampus = (id: string): AgentTomlReceipt =>
      parseAgentTomlReceipt(
        "```toml\n" +
          [
            `lane_id = "${id}"`,
            'agent_type = "skeptic"',
            "leased_paths = []",
            'homomorphic_invariant = "cohort 87 root-conjunct control"',
            'blind_spot_checked = "container-kind and ok-truthiness physics at the root conjunct"',
            "verification_cmd_rc = 0",
            'gift_status = "NICE_SEAL"'
          ].join("\n") +
          "\n```"
      );
    const trio = () => [krampus("A18"), krampus("A19"), krampus("A20")];
    const night = (phaseC: unknown): boolean =>
      evaluateSilentNightClean(
        phaseC as { ok: boolean; projectionZeroByteDiff: boolean },
        trio(),
        []
      );

    // (1) The root dereference crashes on the degenerate containers — and
    // unlike cohorts 82/83 these crashes are ALWAYS observable: no earlier
    // conjunct exists to short-circuit ahead of them.
    expect(() => night(null)).toThrow(TypeError);
    expect(() => night(undefined)).toThrow(TypeError);

    // (2) Property-read-on-primitive folds silently dirty — the inverted
    // twin of the receipts channel, where the identical string container
    // CRASHES on method-missing (cohort 83 arm 1). Property access never
    // method-misses, so string/number/{} all answer false without a throw.
    expect(night("yes")).toBe(false);
    expect(night(1)).toBe(false);
    expect(night({})).toBe(false);

    // (3) HOLE 61: the falsy SPELLING of the verdict seals. The string
    // "false" is truthy, the boolean false is not — a caller carrying the
    // phase C verdict as a fabricated-status string seals the whole night.
    expect(night({ ok: "false", projectionZeroByteDiff: true })).toBe(true);
    expect(night({ ok: false, projectionZeroByteDiff: true })).toBe(false);

    // (4) The typeof-twin discriminator on the ok conjunct — the NUMBER 0
    // dirties where its STRING "0" seals, so value form alone flips the arm
    // (cohort 86's law re-witnessed on the FIRST conjunct).
    expect(night({ ok: 0, projectionZeroByteDiff: true })).toBe(false);
    expect(night({ ok: "0", projectionZeroByteDiff: true })).toBe(true);

    // (5) Both conjuncts stay load-bearing under truthy non-booleans: each
    // falsy arm dirties the night even when the twin conjunct carries a
    // truthy non-boolean — no conjunct can rescue the other.
    expect(night({ ok: "false", projectionZeroByteDiff: 0 })).toBe(false);
    expect(night({ ok: 0, projectionZeroByteDiff: "yes" })).toBe(false);

    // (6) The masking inversion: a dirty phaseC container short-circuits
    // BEFORE the fleet dereference, so the receipts-channel crash becomes
    // unobservable — phaseC is the conjunct that masks, never the one
    // masked (the exact complement of cohort 83 arm 5). The crashing
    // receipts container from cohort 83 arm 1 rides behind a dirty string
    // phaseC and the call folds to a plain false with no throw.
    expect(
      evaluateSilentNightClean(
        "yes" as unknown as { ok: boolean; projectionZeroByteDiff: boolean },
        "abc" as unknown as readonly AgentTomlReceipt[],
        []
      )
    ).toBe(false);

    // (7) The lawful byte-twin control: the real boolean pair alone seals —
    // every pin above discriminates truthiness and container shape, never
    // verdict content.
    expect(night({ ok: true, projectionZeroByteDiff: true })).toBe(true);
  });
});

function skepticLines81(id: string, verdict = "COAL_REFUSAL"): string {
  return (
    "```toml\n" +
    [
      `lane_id = "${id}"`,
      'agent_type = "skeptic"',
      "leased_paths = []",
      'homomorphic_invariant = "cohort 81 night-seal control"',
      'blind_spot_checked = "inline-table fabrication at the halt gate"',
      "verification_cmd_rc = 0",
      `gift_status = "${verdict}"`
    ].join("\n") +
    "\n```"
  );
}

function honestKrampusA18WithGhostTail(): string {
  return (
    "```toml\n" +
    [
      'lane_id = "A18"',
      "leased_paths = []",
      'homomorphic_invariant = "cohort 35 night-seal control"',
      'blind_spot_checked = "comment ghost eviction at the criterion surface"',
      "verification_cmd_rc = 0",
      'gift_status = "NICE_SEAL"'
    ].join("\n") +
    "\n```\n" +
    "```toml\n" +
    ["# lane_id = \"GHOST\"", "# gift_status = \"NICE_SEAL\""].join("\n") +
    "\n```"
  );
}
