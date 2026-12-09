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
import {
  DEFAULT_FORBID_DOMAIN_WALL_CLOCK,
  findDomainWallClock
} from "../src/adapters/igniter-sync.ts";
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

  test("FM-CONFIG-101: consumer ggen.toml bare inline-table and top-level dotted packs forms refuse (no header/dotted evasion)", async () => {
    const root = initWorkspace();
    const mkCourt = () =>
      new MarketplaceCourtAdapter({
        packDirs: [join(root, "packs", "demo")],
        requireDoubleCapsuleCheck: false
      });

    // Control: dotted key under a declared table is lawful (tool.packs.local)
    writeFileSync(join(root, "ggen.toml"), "[tool]\npacks.local = 1\n");
    const control = await mkCourt().verifyPostTransition(root);
    expect(control.exitCode).toBe(0);
    expect(control.standing).toBe("ALIVE");

    // Bare inline table: TOML defines `packs = { … }` as the same table as a
    // [packs.x] header — must refuse, not slip the header-only scan.
    writeFileSync(join(root, "ggen.toml"), 'packs = { local = "../packs" }\n');
    const inline = await mkCourt().verifyPostTransition(root);
    expect(inline.exitCode).toBe(1);
    expect(inline.standing).toBe("REFUSED");
    expect(inline.diagnostics.join("\n")).toContain("FM-CONFIG-101");

    // Top-level dotted key: packs.local = "…" implicitly declares [packs.local]
    writeFileSync(join(root, "ggen.toml"), 'packs.local = "../packs"\n');
    const dotted = await mkCourt().verifyPostTransition(root);
    expect(dotted.exitCode).toBe(1);
    expect(dotted.diagnostics.join("\n")).toContain("FM-CONFIG-101");
  });

  test("private-namespace scan fails closed on non-http absolute schemes (@base file:, bare tag:)", () => {
    const packDir = mkdtempSync(join(tmpdir(), "chicago-scheme-"));
    const ontDir = join(packDir, "ontology");
    mkdirSync(ontDir, { recursive: true });
    const rqPath = join(packDir, "gates", "000_forbid_private_namespaces.rq");

    writeFileSync(
      join(ontDir, "scheme.ttl"),
      "@base <file:///private/ont/> .\n" +
        "<Widget> a <tag:corp.example,2026:Class> .\n"
    );
    const res = structuralPrivateNamespaceScan(packDir, rqPath);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("file:///private/ont/");
    expect(res.stderr).toContain("tag:corp.example,2026:Class");
  });

  test("private-namespace scan decodes numeric IRI escapes (\\uXXXX) before the allowlist check", () => {
    const packDir = mkdtempSync(join(tmpdir(), "chicago-esc-"));
    const ontDir = join(packDir, "ontology");
    mkdirSync(ontDir, { recursive: true });
    const rqPath = join(packDir, "gates", "000_forbid_private_namespaces.rq");

    // 1. Control: escape-decoded PUBLIC IRI stays lawful (no false positive)
    writeFileSync(
      join(ontDir, "public.ttl"),
      "@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .\n" +
        "<urn:uuid:22222222-2222-2222-2222-222222222222> a <http://www.w3.org/1999/02/22\\u002Drdf-syntax-ns#Class> .\n"
    );
    expect(structuralPrivateNamespaceScan(packDir, rqPath).status).toBe(0);

    // 2. Escape-hidden private IRI in body: <\u0068ttp://evil.example/> decodes to
    //    http://evil.example/ — raw text starts with `\` so the scheme-grammar scan
    //    alone never sees it; must refuse.
    writeFileSync(
      join(ontDir, "esc-body.ttl"),
      "<\\u0068ttp://evil.example/#Widget> a <urn:uuid:33333333-3333-3333-3333-333333333333> .\n"
    );
    const body = structuralPrivateNamespaceScan(packDir, rqPath);
    expect(body.status).toBe(1);
    expect(body.stderr).toContain("evil.example");

    // 3. Escape-hidden private @prefix declaration fails closed
    const prefixPack = mkdtempSync(join(tmpdir(), "chicago-esc-prefix-"));
    mkdirSync(join(prefixPack, "ontology"), { recursive: true });
    writeFileSync(
      join(prefixPack, "ontology", "esc-prefix.ttl"),
      "@prefix corp: <\\u0068ttp://corp.example/ont#> .\n"
    );
    const prefixRes = structuralPrivateNamespaceScan(prefixPack, rqPath);
    expect(prefixRes.status).toBe(1);
    expect(prefixRes.stderr).toContain("corp.example");

    // 4. Escape-hidden private @base fails closed
    const basePack = mkdtempSync(join(tmpdir(), "chicago-esc-base-"));
    mkdirSync(join(basePack, "ontology"), { recursive: true });
    writeFileSync(
      join(basePack, "ontology", "esc-base.ttl"),
      "@base <\\u0068ttp://private.example/> .\n" +
        "<Widget> a <urn:uuid:44444444-4444-4444-4444-444444444444> .\n"
    );
    const baseRes = structuralPrivateNamespaceScan(basePack, rqPath);
    expect(baseRes.status).toBe(1);
    expect(baseRes.stderr).toContain("private.example");

    // 5. Malformed residual escape decodes to null = unprovable = fail-closed
    const badPack = mkdtempSync(join(tmpdir(), "chicago-esc-bad-"));
    mkdirSync(join(badPack, "ontology"), { recursive: true });
    writeFileSync(
      join(badPack, "ontology", "esc-bad.ttl"),
      "<\\uZZZZbad.example/x> a <urn:uuid:55555555-5555-5555-5555-555555555555> .\n"
    );
    expect(structuralPrivateNamespaceScan(badPack, rqPath).status).toBe(1);
  });

  test("domain wall-clock gate catches the argument-form constructor (new Date(0))", () => {
    const root = mkdtempSync(join(tmpdir(), "chicago-clock-"));
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "clock.ts"), "export const t = new Date(0);\n");
    const hits = findDomainWallClock(root, DEFAULT_FORBID_DOMAIN_WALL_CLOCK);
    expect(hits).toContain(`src/clock.ts:new Date(`);
  });

  test("private-namespace scan refuses scheme-relative IRIs (<//host/…>) — authority override without @base", () => {
    const packDir = mkdtempSync(join(tmpdir(), "chicago-netpath-"));
    const ontDir = join(packDir, "ontology");
    mkdirSync(ontDir, { recursive: true });
    const rqPath = join(packDir, "gates", "000_forbid_private_namespaces.rq");

    // 1. Network-path IRIREF: no scheme match (`/` not [A-Za-z]), no escape, no
    //    @base — every prior scan passed it silently; must refuse.
    writeFileSync(
      join(ontDir, "netpath.ttl"),
      "<//evil.example/Widget> a <urn:uuid:66666666-6666-6666-6666-666666666666> .\n"
    );
    const res = structuralPrivateNamespaceScan(packDir, rqPath);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("evil.example");

    // 2. Escape-encoded network path (<\u002F\u002F…>) decodes to //… and is
    //    refused by the escape scan, not silently by accident.
    const escPack = mkdtempSync(join(tmpdir(), "chicago-netpath-esc-"));
    mkdirSync(join(escPack, "ontology"), { recursive: true });
    writeFileSync(
      join(escPack, "ontology", "esc-netpath.ttl"),
      "<\\u002F\\u002Fevil.example/Widget> a <urn:uuid:77777777-7777-7777-7777-777777777777> .\n"
    );
    const escRes = structuralPrivateNamespaceScan(escPack, rqPath);
    expect(escRes.status).toBe(1);
    expect(escRes.stderr).toContain("evil.example");

    // 3. Control: document-local relatives (<#x>, <Widget>) stay lawful per the
    //    recorded pure-path base law — no foreign authority is introduced.
    const localPack = mkdtempSync(join(tmpdir(), "chicago-localref-"));
    mkdirSync(join(localPack, "ontology"), { recursive: true });
    writeFileSync(
      join(localPack, "ontology", "local.ttl"),
      "@prefix rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> .\n<#Widget> a <Widget> .\n"
    );
    expect(structuralPrivateNamespaceScan(localPack, rqPath).status).toBe(0);
  });
});
