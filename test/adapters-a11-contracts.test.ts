/**
 * Lane A11 (WAFER ELF A11 — marketplace & sjira contracts) permanent guards.
 * Falsifiers for the audit findings landed in the leased paths:
 *   A11-F1: hands-free frontier ban must refuse short-flag clusters (-fy ≡ -f -y).
 *   A11-F2: both courts' write-scope predicates must refuse the codegen file-suffix
 *           convention (x.generated / x.generated.ts / x_generated.ts), not only
 *           generated/ dirs and _generated.* files.
 *   A11-F3: igniter court must refuse an unadmitted sync cmd BEFORE rm -rf of
 *           generatedTrees — zero mutation precedes admission (witnessed
 *           2026-12-10: refused git cmd still dispatched the tree deletion).
 *   A11-F4: sjira-io recordOutcome standing gate is a default-closed allowlist —
 *           a foreign/untyped raw standing caps to outcome REFUSED, never a
 *           ledger ALIVE row (witnessed 2026-12-10: "PARTIAL_BROKEN" emitted
 *           outcome/standing ALIVE/ALIVE through the JSON-seam class).
 *   A11-F5: wall-clock gate scans .mts/.cts domain code, not only .ts/.js.
 *   A11-F6: wall-clock gate catches the paren-less Date constructor (`new Date;`
 *           — valid JS returning the current wall-clock) that slipped between
 *           the "new Date(" and "Date.now" needles (witnessed probe 2026-12-09,
 *           OPERATION 0xDEC25 wave 1).
 *   A11-F7: hands-free frontier ban refuses digit-suffixed short cluster forms
 *           (`-y5`, `-fy3` — clap parses `-y5` as flag+attached value); the
 *           digits-excluded cluster tail let yes-intent evade (witnessed probe
 *           2026-12-11, OPERATION 0xDEC25 wave 1; falsifier lives beside the
 *           existing guard test in test/sjira-adapter.test.ts).
 *   A11-F8: MarketplaceCourtAdapter constructor pins fail-closed option
 *           defaults AFTER the spread — an explicit-undefined key
 *           (`{ forbidConsumerPacksTable: cfg?.flag }` with config absent)
 *           previously overwrote the default and silently disabled the gate
 *           (`if (opts.forbidX)` reads undefined as "off"; witnessed A11 audit
 *           2026-12-11). Explicit `false` stays honored (lawful opt-out).
 *   A11-F9: sjira-io recordOutcome capped-branch receiptBody binds every field
 *           the ledger entry carries — a digest that omitted
 *           baseSha/ocelSha256 let two capped rows differing only in ocel
 *           evidence hash identical (witnessed A11 audit 2026-12-11).
 *   A11-F10: marketplace capsule double-run refuses the noop identity stub
 *           (`["true"]` → LOUD_SKIP exit 3, never fake ALIVE; witnessed probe
 *           2026-12-14: sha256("") == sha256("") fabricated determinism
 *           evidence, verdict ALIVE/ALIVE pre-fix) and refuses the git*
 *           clean-room fallacy (A11-F11; `git diff --exit-code` on a clean
 *           tree scored ALIVE/ALIVE pre-fix) — the same classes the igniter
 *           court already refuses on its sync cmd. Arbitrary real cmds stay
 *           lawful (capsule check carries a stdout proof payload).
 *   A11-F12: wall-clock gate catches the Temporal.Now live clock (bun ships
 *           the Temporal proposal; Temporal.Now.instant() evaluates the live
 *           wall-clock, pre-fix zero hits) — both the bare needle and the
 *           whitespace/optional-chain tripwire form; clean domain code stays
 *           silent (admit-case control).
 * Non-vacuity: every admit-case control would pass on the pre-fix predicates.
 */

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MarketplaceCourtAdapter } from "../src/adapters/marketplace-court.ts";
import {
  DEFAULT_FORBID_DOMAIN_WALL_CLOCK,
  IgniterSyncCourtAdapter,
  findDomainWallClock
} from "../src/adapters/igniter-sync.ts";
import {
  SjiraWorkOrderSource,
  assertNoInteractiveFrontierArgs
} from "../src/adapters/sjira-io.ts";

describe("A11-F1: hands-free frontier interactive-flag ban (short-flag clusters)", () => {
  test("refuses yes-intent short clusters and their =value forms", () => {
    for (const hostile of ["-y", "-Y", "-fy", "-iy", "-fy=1", "--yes", "--yes=1", "--authority=x"]) {
      expect(() => assertNoInteractiveFrontierArgs([hostile])).toThrow(/forbidden/);
    }
  });

  test("admits non-interactive args (control would pass pre-fix too)", () => {
    expect(() => assertNoInteractiveFrontierArgs(["--json", "-q", "--dry-run", "-fix"])).not.toThrow();
  });
});

describe("A11-F2: write-scope refuses codegen file-suffix projections", () => {
  test("marketplace court refuses *.generated / *.generated.ts / x_generated.ts", async () => {
    const court = new MarketplaceCourtAdapter();
    // Suffix-convention projections escape generated/ dir and _generated. patterns
    // individually — the combined predicate must refuse all of them.
    for (const f of ["src/loop.generated.ts", "iri.generated", "schema_generated.ts"]) {
      expect(await court.validateWriteScope([f])).toBe(1);
    }
    // Traversal + generated-dir controls stay refused; normal source stays admitted.
    expect(await court.validateWriteScope(["../outside/x.ttl"])).toBe(1);
    expect(await court.validateWriteScope(["src/generated/loop.ts"])).toBe(1);
    expect(await court.validateWriteScope(["src/adapters/marketplace-court.ts"])).toBe(0);
  });

  test("igniter court refuses a suffix projection riding an allowlisted glob (non-vacuity)", async () => {
    const court = new IgniterSyncCourtAdapter();
    // templates/thing.generated.tera matches default allowedMutationGlobs
    // (**/*.tera) — the ONLY refusal is the generated-suffix predicate.
    expect(await court.validateWriteScope(["templates/thing.generated.tera"])).toBe(1);
    // Mid-word `regenerated` is domain text, not a projection name — stays admitted.
    expect(await court.validateWriteScope(["templates/regenerated.tera"])).toBe(0);
    // Control: plain allowlisted path admits.
    expect(await court.validateWriteScope(["templates/plain.tera"])).toBe(0);
  });
});

describe("A11-F3: igniter court refuses the sync cmd BEFORE rm -rf of generatedTrees", () => {
  // Post-transition scans (findGeneratedDirs / findDomainWallClock) walk the
  // workspaceDir — passing "/tmp" made the control case walk the machine's real
  // temp tree (fleet sessions pack it; 21s walk → bun 5s timeout, witnessed
  // 2026-12-11). A fresh empty workspace keeps the test hermetic.
  function mkWorkspace(): string {
    return mkdtempSync(join(tmpdir(), "a11-f3-ws-"));
  }

  test("unadmitted cmd → REFUSED with zero mutation dispatched (pre-fix dispatched rm first)", async () => {
    const calls: string[][] = [];
    const court = new IgniterSyncCourtAdapter({
      generatedTrees: ["gen"],
      cleanRoomSyncCmd: ["git", "diff", "--exit-code"],
      run: (cmd) => {
        calls.push(cmd);
        return { status: 0, stdout: "", stderr: "" };
      }
    });
    const v = await court.verifyPostTransition(mkWorkspace());
    expect(v.exitCode).toBe(1);
    expect(v.standing).toBe("REFUSED");
    // Zero side effects before admission: the refusal fires before ANY run(),
    // most notably before the destructive rm -rf of the generated trees.
    expect(calls).toEqual([]);
    expect(v.artifactDigests["igniter_sync_check"]).toBe("refused:git*");
  });

  test("admitted cmd still runs rm then sync (control would pass pre-fix too)", async () => {
    const calls: string[][] = [];
    const court = new IgniterSyncCourtAdapter({
      generatedTrees: ["gen"],
      cleanRoomSyncCmd: ["mix", "ggen_igniter.sync", "--check"],
      run: (cmd) => {
        calls.push(cmd);
        return { status: 0, stdout: "", stderr: "" };
      }
    });
    const v = await court.verifyPostTransition(mkWorkspace());
    expect(v.exitCode).toBe(0);
    expect(calls[0]).toEqual(["rm", "-rf", "gen"]);
    expect(calls[1]).toEqual(["mix", "ggen_igniter.sync", "--check"]);
  });
});

describe("A11-F4: recordOutcome standing gate is default-closed (allowlist inversion)", () => {
  const FIXTURE = join(import.meta.dir, "fixtures/sjira/candidates.jsonl");

  function mkSource(dir: string): SjiraWorkOrderSource {
    return new SjiraWorkOrderSource({
      cwd: dir,
      candidatesPath: FIXTURE,
      ledgerPath: join(dir, "ledger.jsonl"),
      outDir: join(dir, "out"),
      enforceMinGgenAncestor: false
    });
  }

  async function ledgerRowFor(standing: string): Promise<{ outcome: string; standing: string }> {
    const dir = mkdtempSync(join(tmpdir(), "a11-f4-"));
    mkdirSync(join(dir, "out"), { recursive: true });
    const src = mkSource(dir);
    await src.ingestFrontier();
    await src.recordOutcome({
      cycleId: "c",
      workOrderId: "WO-A",
      outcome: "ALIVE",
      standing,
      sha256Receipt: "x"
    } as never);
    const row = JSON.parse(readFileSync(join(dir, "ledger.jsonl"), "utf8").trim().split("\n").pop()!);
    return { outcome: row.outcome, standing: row.standing };
  }

  test("foreign raw standing caps to REFUSED (pre-fix laundered ALIVE/ALIVE)", async () => {
    const row = await ledgerRowFor("PARTIAL_BROKEN");
    expect(row.outcome).toBe("REFUSED");
    expect(row.standing).toBe("PARTIAL_BROKEN");
  });

  test("every enumerated pessimistic standing still caps (regression lock)", async () => {
    for (const [s, want] of [
      ["UNKNOWN", "UNVERIFIED"],
      ["TIMED_OUT", "TIMED_OUT"],
      ["REFUSED", "REFUSED"],
      ["BLOCKED", "REFUSED"],
      ["UNSUPPORTED", "REFUSED"],
      ["BUILD_BROKEN", "REFUSED"]
    ] as const) {
      expect((await ledgerRowFor(s)).outcome).toBe(want);
    }
  });

  test("honest standings keep the honest egress path (admit-case controls)", async () => {
    for (const s of ["ALIVE", "PARTIAL_ALIVE", "UNVERIFIED"] as const) {
      expect((await ledgerRowFor(s)).outcome).toBe(s);
    }
  });
});

describe("A11-F5: wall-clock gate scans .mts/.cts domain code", () => {
  test("hits Date.now / performance.now in .mts and .cts (pre-fix zero hits)", () => {
    const root = mkdtempSync(join(tmpdir(), "a11-f5-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "c.mts"), "export const t = Date.now();\n");
    writeFileSync(join(root, "src", "d.cts"), "export const u = performance.now();\n");
    const hits = findDomainWallClock(root, ["Date.now", "performance.now"]);
    expect(hits).toContain("src/c.mts:Date.now");
    expect(hits).toContain("src/d.cts:performance.now");
  });

  test("clean .mts stays silent (admit-case control)", () => {
    const root = mkdtempSync(join(tmpdir(), "a11-f5b-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "ok.mts"), "export const f = (now: number) => now;\n");
    expect(findDomainWallClock(root, ["Date.now", "performance.now"])).toEqual([]);
  });
});

describe("A11-F6: wall-clock gate catches the paren-less Date constructor", () => {
  test("hits `new Date;` (pre-fix zero hits — slipped between the two needles)", () => {
    const root = mkdtempSync(join(tmpdir(), "a11-f6-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "bare.ts"), "export const t = new Date;\n");
    const hits = findDomainWallClock(root, DEFAULT_FORBID_DOMAIN_WALL_CLOCK);
    expect(hits).toContain("src/bare.ts:new Date;");
  });

  test("clean domain code stays silent (admit-case control)", () => {
    const root = mkdtempSync(join(tmpdir(), "a11-f6b-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "clean.ts"),
      "export const f = (now: Date) => now.getTime();\n"
    );
    expect(findDomainWallClock(root, DEFAULT_FORBID_DOMAIN_WALL_CLOCK)).toEqual([]);
  });
});

describe("A11-F8: MarketplaceCourtAdapter pins fail-closed defaults after the spread", () => {
  function mkPackWorkspace(violatingPackToml = false): string {
    const root = mkdtempSync(join(tmpdir(), "a11-f8-"));
    mkdirSync(join(root, "packs", "demo"), { recursive: true });
    writeFileSync(
      join(root, "packs", "demo", "pack.toml"),
      violatingPackToml
        ? '[pack]\nname = "demo"\nversion = "0.1.0"\ntags = ["ghost"]\n'
        : '[pack]\nname = "demo"\nversion = "0.1.0"\ndescription = "a11"\n'
    );
    return root;
  }

  test("explicit-undefined forbidConsumerPacksTable still refuses FM-CONFIG-101 (pre-fix vacuous ALIVE)", async () => {
    const root = mkPackWorkspace();
    writeFileSync(join(root, "ggen.toml"), 'packs = { local = "../packs" }\n');
    const court = new MarketplaceCourtAdapter({
      packDirs: [join(root, "packs", "demo")],
      requireDoubleCapsuleCheck: false,
      forbidConsumerPacksTable: undefined as unknown as boolean
    });
    const v = await court.verifyPostTransition(root);
    expect(v.exitCode).toBe(1);
    expect(v.standing).toBe("REFUSED");
    expect(v.diagnostics.join("\n")).toContain("FM-CONFIG-101");
  });

  test("explicit-undefined enforcePackTomlMinimal still refuses a forbidden [pack] key (pre-fix vacuous ALIVE)", async () => {
    const root = mkPackWorkspace(true);
    const court = new MarketplaceCourtAdapter({
      packDirs: [join(root, "packs", "demo")],
      requireDoubleCapsuleCheck: false,
      enforcePackTomlMinimal: undefined as unknown as boolean
    });
    const v = await court.verifyPostTransition(root);
    expect(v.exitCode).toBe(1);
    expect(v.standing).toBe("REFUSED");
    expect(v.diagnostics.join("\n")).toContain('forbids key "tags"');
  });

  test("explicit-undefined requireDoubleCapsuleCheck still runs the default capsule cmd (pre-fix vacuous ALIVE)", async () => {
    // Workspace without marketplace.py: the pinned default cmd must actually
    // run and refuse — a silently skipped capsule check is admission vacuity.
    const root = mkdtempSync(join(tmpdir(), "a11-f8-capsule-"));
    const court = new MarketplaceCourtAdapter({
      marketplaceCheckCmd: undefined as unknown as string[],
      requireDoubleCapsuleCheck: undefined as unknown as boolean
    });
    const v = await court.verifyPostTransition(root);
    expect(v.exitCode).toBe(1);
    expect(v.standing).toBe("REFUSED");
    expect(v.diagnostics.join("\n")).toContain("marketplace.py check failed");
  });

  test("admit-case controls: defined false stays honored, pinned defaults still qualify", async () => {
    // Lawful ggen.toml + undefined-override gate → clean qualify (no over-refusal).
    const lawful = mkPackWorkspace();
    writeFileSync(join(lawful, "ggen.toml"), "[tool]\npacks.local = 1\n");
    const lawfulCourt = new MarketplaceCourtAdapter({
      packDirs: [join(lawful, "packs", "demo")],
      requireDoubleCapsuleCheck: false,
      forbidConsumerPacksTable: undefined as unknown as boolean
    });
    const lawfulV = await lawfulCourt.verifyPostTransition(lawful);
    expect(lawfulV.exitCode).toBe(0);
    expect(lawfulV.standing).toBe("ALIVE");

    // Defined opt-out (`false`) remains honored — pinning only repairs undefined.
    const optedOut = mkPackWorkspace();
    writeFileSync(join(optedOut, "ggen.toml"), 'packs = { local = "../packs" }\n');
    const optOutCourt = new MarketplaceCourtAdapter({
      packDirs: [join(optedOut, "packs", "demo")],
      requireDoubleCapsuleCheck: false,
      forbidConsumerPacksTable: false
    });
    const optOutV = await optOutCourt.verifyPostTransition(optedOut);
    expect(optOutV.exitCode).toBe(0);
    expect(optOutV.standing).toBe("ALIVE");

    // Defined capsule cmd + undefined requireDoubleCapsuleCheck runs and passes.
    const capsuleOk = mkdtempSync(join(tmpdir(), "a11-f8-capsule-ok-"));
    const okCourt = new MarketplaceCourtAdapter({
      marketplaceCheckCmd: ["python3", "-c", "print('capsule-ok')"],
      requireDoubleCapsuleCheck: undefined as unknown as boolean
    });
    const okV = await okCourt.verifyPostTransition(capsuleOk);
    expect(okV.exitCode).toBe(0);
    expect(okV.standing).toBe("ALIVE");
    expect(okV.artifactDigests["capsule_check_1"]).toBeTruthy();
    expect(okV.artifactDigests["capsule_check_1"]).toBe(okV.artifactDigests["capsule_check_2"]);
  });
});

describe("A11-F10/F11: capsule double-run refuses noop stubs and git* fallacy cmds", () => {
  test("noop identity stub → LOUD_SKIP exit 3 UNVERIFIED (pre-fix ALIVE/ALIVE)", async () => {
    const court = new MarketplaceCourtAdapter({
      marketplaceCheckCmd: ["true"],
      requireDoubleCapsuleCheck: true
    });
    const v = await court.verifyPostTransition(mkdtempSync(join(tmpdir(), "a11-f10-")));
    expect(v.exitCode).toBe(3);
    expect(v.standing).toBe("UNVERIFIED");
    expect(v.artifactDigests["capsule_check"]).toBe("loud_skip:noop");
    expect(v.diagnostics.join("\n")).toContain("LOUD_SKIP");
  });

  test("git* clean-room fallacy → REFUSED exit 1, zero runs dispatched (pre-fix ALIVE/ALIVE)", async () => {
    const calls: string[][] = [];
    const court = new MarketplaceCourtAdapter({
      marketplaceCheckCmd: ["git", "diff", "--exit-code"],
      requireDoubleCapsuleCheck: true,
      runCheck: (cmd) => {
        calls.push(cmd);
        return { status: 0, stdout: "", stderr: "" };
      }
    });
    const v = await court.verifyPostTransition(mkdtempSync(join(tmpdir(), "a11-f11-")));
    expect(v.exitCode).toBe(1);
    expect(v.standing).toBe("REFUSED");
    // The refusal fires before ANY capsule run — zero fabricated evidence.
    expect(calls).toEqual([]);
    expect(v.artifactDigests["capsule_check"]).toBe("refused:git*");
    expect(v.diagnostics.join("\n")).toContain("clean-room fallacy");
  });

  test("shell-wrapped noop (`sh -c true`) still LOUD_SKIPs; real cmd still qualifies (admit-case control)", async () => {
    const wrapped = new MarketplaceCourtAdapter({
      marketplaceCheckCmd: ["sh", "-c", "true"],
      requireDoubleCapsuleCheck: true
    });
    const wv = await wrapped.verifyPostTransition(mkdtempSync(join(tmpdir(), "a11-f10b-")));
    expect(wv.exitCode).toBe(3);
    expect(wv.standing).toBe("UNVERIFIED");

    const real = new MarketplaceCourtAdapter({
      marketplaceCheckCmd: ["python3", "-c", "print('f10-control')"],
      requireDoubleCapsuleCheck: true
    });
    const rv = await real.verifyPostTransition(mkdtempSync(join(tmpdir(), "a11-f10c-")));
    expect(rv.exitCode).toBe(0);
    expect(rv.standing).toBe("ALIVE");
    expect(rv.artifactDigests["capsule_check_1"]).toBe(rv.artifactDigests["capsule_check_2"]);
  });
});

describe("A11-F12: wall-clock gate catches the Temporal.Now live clock", () => {
  test("hits bare Temporal.Now and whitespace/optional-chain forms (pre-fix zero hits)", () => {
    const root = mkdtempSync(join(tmpdir(), "a11-f12-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "t.ts"), "export const i = Temporal.Now.instant();\n");
    writeFileSync(join(root, "src", "u.ts"), "export const z = Temporal ?. Now . timeZoneId();\n");
    const hits = findDomainWallClock(root, DEFAULT_FORBID_DOMAIN_WALL_CLOCK);
    expect(hits).toContain("src/t.ts:Temporal.Now");
    expect(hits).toContain("src/u.ts:Temporal.Now");
  });

  test("clean domain code stays silent (admit-case control)", () => {
    const root = mkdtempSync(join(tmpdir(), "a11-f12b-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(
      join(root, "src", "clean.ts"),
      "export const f = (t: Temporal.Instant) => t.epochMilliseconds;\n"
    );
    expect(findDomainWallClock(root, DEFAULT_FORBID_DOMAIN_WALL_CLOCK)).toEqual([]);
  });
});

describe("A11-F9: capped-branch ledger digest binds the fields the entry carries", () => {
  const FIXTURE = join(import.meta.dir, "fixtures/sjira/candidates.jsonl");

  test("rows differing only in ocelSha256 hash differently; identical bodies hash identically", async () => {
    const dir = mkdtempSync(join(tmpdir(), "a11-f9-"));
    mkdirSync(join(dir, "out"), { recursive: true });
    const src = new SjiraWorkOrderSource({
      cwd: dir,
      candidatesPath: FIXTURE,
      ledgerPath: join(dir, "ledger.jsonl"),
      outDir: join(dir, "out"),
      enforceMinGgenAncestor: false
    });
    await src.ingestFrontier();
    await src.recordOutcome({
      cycleId: "c",
      workOrderId: "WO-A",
      outcome: "ALIVE",
      standing: "BUILD_BROKEN",
      sha256Receipt: "x",
      ocelSha256: "oc1"
    } as never);
    await src.recordOutcome({
      cycleId: "c",
      workOrderId: "WO-A",
      outcome: "ALIVE",
      standing: "BUILD_BROKEN",
      sha256Receipt: "x",
      ocelSha256: "oc2"
    } as never);
    await src.recordOutcome({
      cycleId: "c",
      workOrderId: "WO-A",
      outcome: "ALIVE",
      standing: "BUILD_BROKEN",
      sha256Receipt: "x",
      ocelSha256: "oc1"
    } as never);
    const rows = readFileSync(join(dir, "ledger.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { sha256Receipt: string; standing: string; outcome: string });
    expect(rows).toHaveLength(3);
    // Capped branch stays capped (standing-honesty regression lock).
    for (const r of rows) {
      expect(r.standing).toBe("BUILD_BROKEN");
      expect(r.outcome).toBe("REFUSED");
    }
    // Bound: ocelSha256 participates in the digest (pre-fix: rows 0 and 1 collided).
    expect(rows[0]!.sha256Receipt).not.toBe(rows[1]!.sha256Receipt);
    // Deterministic: identical body → identical digest.
    expect(rows[2]!.sha256Receipt).toBe(rows[0]!.sha256Receipt);
  });
});
