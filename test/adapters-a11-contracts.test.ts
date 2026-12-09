/**
 * Lane A11 (WAFER ELF A11 — marketplace & sjira contracts) permanent guards.
 * Falsifiers for the two audit findings landed in the leased paths:
 *   A11-F1: hands-free frontier ban must refuse short-flag clusters (-fy ≡ -f -y).
 *   A11-F2: both courts' write-scope predicates must refuse the codegen file-suffix
 *           convention (x.generated / x.generated.ts / x_generated.ts), not only
 *           generated/ dirs and _generated.* files.
 * Non-vacuity: every admit-case control would pass on the pre-fix predicates.
 */

import { describe, expect, test } from "bun:test";

import { MarketplaceCourtAdapter } from "../src/adapters/marketplace-court.ts";
import { IgniterSyncCourtAdapter } from "../src/adapters/igniter-sync.ts";
import { assertNoInteractiveFrontierArgs } from "../src/adapters/sjira-io.ts";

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
