/**
 * Chicago-style (zero-mock) Gall spine court:
 * real temp git workspace, real filesystem, real JSONL, real courts, SHA receipts.
 * Anti-vacuity: inject ASK gate / dirty generated tree / standing promotion and
 * prove the loop flips to non-zero exit.
 */

import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import {
  MarketplaceCourtAdapter,
  ReceiptSink
} from "../src/adapters/index.ts";
import {
  PUBLIC_CURIE_URI_BASES,
  PUBLIC_ONTOLOGY_PREFIXES,
  findAskQueries,
  isSelectOnlySparql,
  structuralPrivateNamespaceScan
} from "../src/adapters/marketplace-court.ts";
import { aggregateStanding, exitCodeForStanding } from "../src/adapters/receipt-sink.ts";

const FIXTURE = join(import.meta.dir, "fixtures/sjira/candidates.jsonl");

function initWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "chicago-foundry-"));
  mkdirSync(join(root, "ontology"), { recursive: true });
  mkdirSync(join(root, "packs", "demo", "gates"), { recursive: true });
  mkdirSync(join(root, "out"), { recursive: true });
  writeFileSync(
    join(root, "packs", "demo", "pack.toml"),
    '[pack]\nname = "demo"\nversion = "0.1.0"\ndescription = "chicago"\n'
  );
  writeFileSync(
    join(root, "packs", "demo", "gates", "010_select.rq"),
    "SELECT ?violation ?subject WHERE { ?s a ?t }\n"
  );
  writeFileSync(
    join(root, "ontology", "seed.ttl"),
    "# UNSUPPORTED(generator-capability): handwritten\n"
  );
  copyFileSync(FIXTURE, join(root, "candidates.jsonl"));
  spawnSync("git", ["init"], { cwd: root, timeout: 15_000 });
  spawnSync("git", ["add", "-A"], { cwd: root, timeout: 15_000 });
  spawnSync(
    "git",
    ["-c", "user.email=chicago@local", "-c", "user.name=Chicago", "commit", "-m", "init"],
    { cwd: root, timeout: 15_000 }
  );
  return root;
}

describe("Chicago Gall foundry loop (zero-mock)", () => {
  test("anti-vacuity: never promotes sandbox ALIVE in sink aggregate", async () => {
    const root = initWorkspace();
    const sink = new ReceiptSink({
      ledgerPath: join(root, "ledger.jsonl"),
      outDir: join(root, "out"),
      cwd: root
    });
    const close = sink.closeCycle({
      cycleId: "vacuity",
      startedAt: new Date().toISOString(),
      sandbox: true,
      receipts: [
        {
          cycleId: "vacuity",
          workOrderId: "WO",
          outcome: "ALIVE",
          standing: "ALIVE",
          sha256Receipt: "00"
        }
      ]
    });
    expect(close.aggregateStanding).toBe("PARTIAL_ALIVE");
    expect(close.exitCode).toBe(2);
  });

  test("ERRC RAISE: structuralPrivateNamespaceScan enforces strict allowlist and parses @prefix/PREFIX", () => {
    const packDir = mkdtempSync(join(tmpdir(), "chicago-privns-"));
    const ontDir = join(packDir, "ontology");
    mkdirSync(ontDir, { recursive: true });
    const rqPath = join(packDir, "gates", "000_forbid_private_namespaces.rq");

    // 1. Clean public ontology passes
    writeFileSync(
      join(ontDir, "clean.ttl"),
      "@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .\n" +
        "@prefix schema: <https://schema.org/> .\n" +
        "<urn:uuid:12345678-1234-1234-1234-123456789abc> a <https://schema.org/Thing> .\n"
    );
    expect(structuralPrivateNamespaceScan(packDir, rqPath).status).toBe(0);

    // 2. Arbitrary private namespace (not in 5-host denylist) fails closed
    writeFileSync(
      join(ontDir, "private.ttl"),
      "@prefix corp: <http://corp.example/ont#> .\ncorp:Widget a <http://corp.example/ont#Thing> .\n"
    );
    const privRes = structuralPrivateNamespaceScan(packDir, rqPath);
    expect(privRes.status).toBe(1);
    expect(privRes.stderr).toContain("http://corp.example/ont#");

    // 3. Substring-spoofed URI fails closed (no includes() bypass)
    const spoofPack = mkdtempSync(join(tmpdir(), "chicago-spoof-"));
    mkdirSync(join(spoofPack, "ontology"), { recursive: true });
    writeFileSync(
      join(spoofPack, "ontology", "spoof.rq"),
      "PREFIX evil: <http://evil.example/http://www.w3.org/1999/02/22-rdf-syntax-ns#>\nSELECT ?s WHERE { ?s a evil:X }\n"
    );
    const spoofRes = structuralPrivateNamespaceScan(spoofPack, rqPath);
    expect(spoofRes.status).toBe(1);
    expect(spoofRes.stderr).toContain("http://evil.example/http://www.w3.org/");
  });

  test("G01-Truex-Shui: admits shui: SHACL 1.2 UI and fails closed when 000_forbid_private_namespaces.rq is absent", async () => {
    expect(PUBLIC_ONTOLOGY_PREFIXES).toContain("shui:");
    expect(PUBLIC_ONTOLOGY_PREFIXES).toContain("http://www.w3.org/ns/shacl-ui#");
    expect(PUBLIC_ONTOLOGY_PREFIXES).toContain("http://www.w3.org/ns/shacl-ui/");

    const root = mkdtempSync(join(tmpdir(), "chicago-truex-shui-"));
    const packDir = join(root, "packs", "ui-pack");
    const ontDir = join(packDir, "ontology");
    mkdirSync(ontDir, { recursive: true });
    writeFileSync(
      join(packDir, "pack.toml"),
      '[pack]\nname = "ui-pack"\nversion = "0.1.0"\ndescription = "shui"\n'
    );
    // No gates/000_forbid_private_namespaces.rq exists in packDir.

    // 1. Clean W3C SHACL 1.2 UI ontology passes verifyPostTransition
    writeFileSync(
      join(ontDir, "ui.ttl"),
      "@prefix sh: <http://www.w3.org/ns/shacl#> .\n" +
        "@prefix shui: <http://www.w3.org/ns/shacl-ui#> .\n" +
        "<urn:uuid:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa> shui:editor <http://www.w3.org/ns/shacl-ui/TextFieldEditor> .\n"
    );
    const court = new MarketplaceCourtAdapter({
      packDirs: [packDir],
      requireDoubleCapsuleCheck: false
    });
    const cleanVerdict = await court.verifyPostTransition(root);
    expect(cleanVerdict.exitCode).toBe(0);
    expect(cleanVerdict.standing).toBe("ALIVE");
    expect(cleanVerdict.artifactDigests.private_ns_gate).toBeTruthy();

    // 2. Private namespace in pack ontology fails closed even without 000_forbid_private_namespaces.rq
    writeFileSync(
      join(ontDir, "leak.ttl"),
      "@prefix zl: <https://zcode.dev/ontology/zcode-loop#> .\nzl:Event a <http://www.w3.org/2000/01/rdf-schema#Class> .\n"
    );
    const leakVerdict = await court.verifyPostTransition(root);
    expect(leakVerdict.exitCode).toBe(1);
    expect(leakVerdict.standing).toBe("REFUSED");
    expect(leakVerdict.diagnostics.join("\n")).toContain("https://zcode.dev/ontology/zcode-loop#");
  });

  test("V02-Truex-Shui: findAskQueries enforces SELECT-only SPARQL recursively (refuses CONSTRUCT/DESCRIBE/UPDATE)", async () => {
    const root = mkdtempSync(join(tmpdir(), "chicago-select-only-"));
    const gatesDir = join(root, "packs", "demo", "gates");
    const nestedDir = join(gatesDir, "nested");
    mkdirSync(nestedDir, { recursive: true });
    writeFileSync(
      join(root, "packs", "demo", "pack.toml"),
      '[pack]\nname = "demo"\nversion = "0.1.0"\ndescription = "select-only"\n'
    );

    // Valid SELECT query with PREFIX, comments mentioning ASK, and ?delete variable
    writeFileSync(
      join(gatesDir, "000_good.rq"),
      "# Comment mentioning ASK and DELETE\n" +
        "PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>\n" +
        'SELECT ?violation ?delete WHERE { ?violation rdf:type ?delete . FILTER(?delete != "DROP") }\n'
    );
    expect(findAskQueries(gatesDir)).toEqual([]);
    expect(isSelectOnlySparql("SELECT ?s WHERE { ?s ?p ?o }")).toBe(true);
    expect(isSelectOnlySparql("SELECT ?s WHERE { ?s ?p ?o } ; DROP ALL")).toBe(false);

    // Non-SELECT forms: CONSTRUCT, DESCRIBE, DELETE, INSERT, LOAD, CLEAR, DROP (including nested)
    writeFileSync(join(gatesDir, "001_construct.rq"), "CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }\n");
    writeFileSync(join(gatesDir, "002_describe.rq"), "DESCRIBE ?s WHERE { ?s ?p ?o }\n");
    writeFileSync(join(nestedDir, "003_delete.rq"), "DELETE WHERE { ?s ?p ?o }\n");
    writeFileSync(join(nestedDir, "004_insert.rq"), "INSERT DATA { <urn:uuid:1> <urn:uuid:2> <urn:uuid:3> }\n");
    writeFileSync(join(nestedDir, "005_drop.rq"), "DROP ALL\n");

    const hits = findAskQueries(gatesDir);
    expect(hits).toEqual([
      "001_construct.rq",
      "002_describe.rq",
      "nested/003_delete.rq",
      "nested/004_insert.rq",
      "nested/005_drop.rq"
    ]);

    const court = new MarketplaceCourtAdapter({
      packDirs: [join(root, "packs", "demo")],
      requireDoubleCapsuleCheck: false
    });
    const verdict = await court.verifyPostTransition(root);
    expect(verdict.exitCode).toBe(1);
    expect(verdict.standing).toBe("REFUSED");
    expect(verdict.diagnostics.join("\n")).toContain("001_construct.rq");
    expect(verdict.diagnostics.join("\n")).toContain("nested/003_delete.rq");
  });

  test("V02-Truex-Shui: CURIE-to-URI allowlist admits ratified public prefixes (dcterms, foaf, airo, shui, ocel, fibo)", () => {
    expect(PUBLIC_ONTOLOGY_PREFIXES).toContain("shui:");
    expect(PUBLIC_ONTOLOGY_PREFIXES).toContain("dcterms:");
    expect(PUBLIC_ONTOLOGY_PREFIXES).toContain("airo:");
    expect(PUBLIC_CURIE_URI_BASES["dcterms:"]).toContain("http://purl.org/dc/terms/");
    expect(PUBLIC_CURIE_URI_BASES["airo:"]).toContain("https://w3id.org/airo#");

    const packDir = mkdtempSync(join(tmpdir(), "chicago-curie-allow-"));
    const ontDir = join(packDir, "ontology");
    mkdirSync(ontDir, { recursive: true });
    const rqPath = join(packDir, "gates", "000_forbid_private_namespaces.rq");

    writeFileSync(
      join(ontDir, "ratified.ttl"),
      "@prefix dcterms: <http://purl.org/dc/terms/> .\n" +
        "@prefix foaf: <http://xmlns.com/foaf/0.1/> .\n" +
        "@prefix airo: <https://w3id.org/airo#> .\n" +
        "@prefix shui: <http://www.w3.org/ns/shacl-ui#> .\n" +
        "@prefix ocel: <http://www.ocel-standard.org/> .\n" +
        "@prefix p-plan: <http://purl.org/net/p-plan#> .\n" +
        "@prefix fibo-fnd-acc-cur: <https://spec.edmcouncil.org/fibo/ontology/FND/Accounting/CurrencyAmount/> .\n" +
        "<urn:uuid:11111111-1111-1111-1111-111111111111> dcterms:title \"Ratified\" ; a airo:AISystem .\n"
    );

    const res = structuralPrivateNamespaceScan(packDir, rqPath);
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");
  });

  test("ERRC RAISE: ReceiptSink populates consequence/replay, fails closed on missing git HEAD, and preserves UNSUPPORTED (exit 3)", () => {
    // 1. UNSUPPORTED standing aggregates to UNSUPPORTED (exit 3), not UNKNOWN (exit 2)
    expect(aggregateStanding(["UNSUPPORTED"])).toBe("UNSUPPORTED");
    expect(exitCodeForStanding("UNSUPPORTED")).toBe(3);
    expect(aggregateStanding(["ALIVE", "UNSUPPORTED"])).toBe("UNSUPPORTED");

    // 2. Valid git workspace populates consequence + replay.commands from transition receipts
    const gitRoot = initWorkspace();
    const dfcmPath = join(gitRoot, "out", "dfcm.json");
    const sink = new ReceiptSink({
      ledgerPath: join(gitRoot, "ledger.jsonl"),
      outDir: join(gitRoot, "out"),
      dfcmReceiptPath: dfcmPath,
      cwd: gitRoot
    });
    const close = sink.closeCycle({
      cycleId: "cycle-unsupported",
      startedAt: new Date().toISOString(),
      receipts: [
        {
          cycleId: "cycle-unsupported",
          workOrderId: "WO-UNSUP-1",
          outcome: "UNSUPPORTED",
          standing: "UNSUPPORTED",
          sha256Receipt: "deadbeef"
        }
      ]
    });
    expect(close.aggregateStanding).toBe("UNSUPPORTED");
    expect(close.exitCode).toBe(3);

    const dfcm = JSON.parse(readFileSync(dfcmPath, "utf8"));
    expect(dfcm.subject_sha).toMatch(/^[0-9a-f]{40}$/);
    expect(dfcm.standing).toBe("UNSUPPORTED");
    expect(dfcm.exit_code).toBe(3);
    expect(dfcm.consequence.transition_count).toBe(1);
    expect(dfcm.consequence.outcomes[0].work_order_id).toBe("WO-UNSUP-1");
    expect(dfcm.consequence.outcomes[0].sha256_receipt).toBe("deadbeef");
    expect(Array.isArray(dfcm.replay.commands)).toBe(true);
    expect(dfcm.replay.commands.length).toBeGreaterThanOrEqual(2);
    expect(dfcm.replay.commands[0]).toContain(dfcm.subject_sha);
    expect(dfcm.replay.commands.some((c: string) => c.includes("WO-UNSUP-1"))).toBe(true);

    // 3. Non-git directory fails closed with R_missing_identity (never emits UNKNOWN subject_sha)
    const nonGitRoot = mkdtempSync(join(tmpdir(), "chicago-nongit-sink-"));
    const nonGitSink = new ReceiptSink({
      ledgerPath: join(nonGitRoot, "ledger.jsonl"),
      outDir: join(nonGitRoot, "out"),
      dfcmReceiptPath: join(nonGitRoot, "out", "dfcm.json"),
      cwd: nonGitRoot
    });
    expect(() =>
      nonGitSink.closeCycle({
        cycleId: "cycle-nongit",
        startedAt: new Date().toISOString(),
        receipts: [
          {
            cycleId: "cycle-nongit",
            workOrderId: "WO-NONGIT",
            outcome: "ALIVE",
            standing: "ALIVE",
            sha256Receipt: "cafe"
          }
        ]
      })
    ).toThrow(/R_missing_identity/);
  });
});
