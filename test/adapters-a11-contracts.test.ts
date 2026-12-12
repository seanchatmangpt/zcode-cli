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
    const v = await court.verifyPostTransition("/tmp");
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
    const v = await court.verifyPostTransition("/tmp");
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
