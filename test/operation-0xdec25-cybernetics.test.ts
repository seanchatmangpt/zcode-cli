import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { anyScopeOverlaps, normalizeWriteScope } from "../src/adapters/executors/lease-lock.ts";
import { validatePowlTree } from "../src/powl-ocel-orchestrator.ts";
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
  });

  test("every agent prompt embeds all 6 internal cybernetic Bells and Hearth Safety Laws", () => {
    for (const a of AGENT_ROSTER) {
      const prompt = formatAgentPrompt(a, 1);
      for (let bell = 1; bell <= 6; bell += 1) {
        expect(prompt).toContain(`[BELL ${bell}`);
      }
      expect(prompt).toContain("HEARTH SAFETY LAWS");
      expect(prompt).toContain("Exclusive Chimney Lease");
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
  });

  test("A16 crash-sled lease is exactly the 4 POWL/executor falsifier test files", () => {
    const a16 = AGENT_ROSTER.find((a) => a.id === "A16");
    expect(a16).toBeTruthy();
    expect(a16!.agentType).toBe("test-author");
    expect([...a16!.writeScope].sort()).toEqual([
      "test/autonomic-swarm-orchestrator.test.ts",
      "test/operation-0xdec25-cybernetics.test.ts",
      "test/powl-ocel-orchestrator.test.ts",
      "test/zcode-executor-fixes.test.ts"
    ]);
    expect(a16!.verifyCmd).toContain("test/operation-0xdec25-cybernetics.test.ts");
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

    // Repair diagnostics flow into the named lane's executor instructions.
    const diagDoc = buildWavePowlDocument({
      wave: 2,
      includePhaseA: false,
      phaseBIds: ["A16"],
      includePhaseD: false,
      priorDiagnostics: { A16: "fix the rho regression" }
    });
    const diagEx = diagDoc.executors["A16"]!;
    if (diagEx.kind !== "zcode") throw new Error(`A16 executor must be kind=zcode, got ${diagEx.kind}`);
    expect(diagEx.repoInstructions).toContain("PRIOR WAVE REPAIR TICKET (fix these exact defects):");
    expect(diagEx.repoInstructions).toContain("fix the rho regression");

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

  test("lease scope overlap semantics: prefix-boundary overlap caught, sibling paths disjoint", () => {
    expect(anyScopeOverlaps(["src/adapters"], ["src/adapters/executors/types.ts"])).toBe(true);
    expect(anyScopeOverlaps(["src/adapters/igniter-sync.ts"], ["src/adapters/marketplace-court.ts"])).toBe(false);
    expect(anyScopeOverlaps(["test/a.test.ts"], ["test/ab.test.ts"])).toBe(false);
    expect(anyScopeOverlaps(["*"], ["anything/at/all.ts"])).toBe(true);
    expect(anyScopeOverlaps([], ["anything/at/all.ts"])).toBe(false);
  });

  test("parseAgentTomlReceipt fail-closed battery: missing block, missing keys, malformed values, adversarial blocks", () => {
    // The exact prior-wave failure: no TOML block at all in the agent log.
    const none = parseAgentTomlReceipt("Work complete. All checks passed.");
    expect(none.ok).toBe(false);
    expect(none.lane_id).toBe("UNKNOWN");
    expect(none.gift_status).toBe("COAL_REFUSAL");
    expect(none.reason).toBe("missing TOML receipt block with lane_id and gift_status");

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

  test("lease normalization is fail-safe: traversal collapses to wildcard, scope forms collapse to minimal disjoint entries", () => {
    // Pure path math; the workspace root never touches the filesystem here.
    const ws = "/tmp/a16-lease-normalization-ws";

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

  test("leased falsifier files are themselves free of mock APIs, vacuous assertions, and skip gates", () => {
    const leased = [
      "test/autonomic-swarm-orchestrator.test.ts",
      "test/zcode-executor-fixes.test.ts",
      "test/powl-ocel-orchestrator.test.ts",
      "test/operation-0xdec25-cybernetics.test.ts"
    ];
    // Each token is written self-avoiding (one bracketed character) so this
    // meta-scan cannot match its own pattern literal in the source below.
    const mockApi = /jest\.[f]n|vi\.[f]n|mock[a]ll|spy[O]n|sin[o]n|\.mockImplementatio[n]|\.mockReturnValu[e]/;
    const vacuous = /expect\((true|false)\)\.toBe\(\1\)/;
    const skipGate = /\.(skip|only)\(/;
    for (const rel of leased) {
      const src = readFileSync(join(REPO_ROOT, rel), "utf8");
      expect(src).not.toMatch(mockApi);
      expect(src).not.toMatch(vacuous);
      expect(src).not.toMatch(skipGate);
    }
  });
});
