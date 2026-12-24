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

  test("A11-F14: wall-clock gate catches chrono/time-crate bare-import forms (Utc::now / Local::now / OffsetDateTime::now_utc)", () => {
    const root = mkdtempSync(join(tmpdir(), "chicago-clock-chrono-"));
    mkdirSync(join(root, "src"), { recursive: true });
    // The needle "chrono::Utc::now" requires the crate path — `use chrono::Utc;`
    // + the bare call carries zero needle substrings and evaluated the live
    // wall-clock with 0 hits pre-fix (witnessed A11 audit 2026-12-14,
    // OPERATION 0xDEC25 wave 1). All four bare forms must hit.
    writeFileSync(
      join(root, "src", "clock.rs"),
      "use chrono::Utc;\n" +
        "use chrono::Local;\n" +
        "use time::OffsetDateTime;\n" +
        "pub fn stamp() {\n" +
        "    let a = Utc::now();\n" +
        "    let b = Local::now();\n" +
        "    let c = OffsetDateTime::now_utc();\n" +
        "    let d = OffsetDateTime::now_local();\n" +
        "    let _ = (a, b, c, d);\n" +
        "}\n"
    );
    const hits = findDomainWallClock(root, DEFAULT_FORBID_DOMAIN_WALL_CLOCK);
    expect(hits).toContain("src/clock.rs:chrono::Utc::now");
    expect(hits).toContain("src/clock.rs:Local::now");
    expect(hits).toContain("src/clock.rs:OffsetDateTime::now_utc");

    // Dedupe law: the full-path needle form reports once — needle and tripwire
    // sibling share the label.
    writeFileSync(join(root, "src", "full.rs"), "let t = chrono::Utc::now();\n");
    const fullHits = findDomainWallClock(root, DEFAULT_FORBID_DOMAIN_WALL_CLOCK);
    expect(fullHits.filter((h) => h === "src/full.rs:chrono::Utc::now")).toHaveLength(1);

    // Boundary FP control: a domain type whose name merely ends in the API
    // token carries no word boundary and must not fire.
    writeFileSync(
      join(root, "src", "ctrl.rs"),
      "struct MyUtc;\nstruct MyLocal;\nimpl MyUtc { fn now() -> i32 { 0 } }\nlet _ = (MyUtc::now(), MyLocal::now());\n"
    );
    expect(findDomainWallClock(root, DEFAULT_FORBID_DOMAIN_WALL_CLOCK).filter((h) => h.startsWith("src/ctrl.rs"))).toEqual([]);
  });

  test("pack.toml [pack] table redefinition refuses (invalid TOML cannot ride the minimal schema)", async () => {
    const root = mkdtempSync(join(tmpdir(), "chicago-dup-pack-"));
    const packDir = join(root, "packs", "demo");
    mkdirSync(packDir, { recursive: true });
    const court = new MarketplaceCourtAdapter({
      packDirs: [packDir],
      requireDoubleCapsuleCheck: false
    });

    // 1. Required keys split across two [pack] headers: tomllib refuses the
    //    redefinition ("Cannot declare ('pack',) twice"); the union-scan
    //    previously merged both blocks and scored ok:true — a qualification
    //    stamp on a subject the owning TOML parser cannot parse (witnessed A11
    //    audit 2026-12-14, OPERATION 0xDEC25 wave 1).
    writeFileSync(
      join(packDir, "pack.toml"),
      '[pack]\nname = "demo"\n[other]\nx = 1\n[pack]\nversion = "0.1.0"\n'
    );
    const dup = await court.verifyPostTransition(root);
    expect(dup.exitCode).toBe(1);
    expect(dup.standing).toBe("REFUSED");
    expect(dup.diagnostics.join("\n")).toContain("redefines table [pack]");

    // 2. Repeated [[pack]] array-of-tables is valid TOML — stays lawful.
    writeFileSync(
      join(packDir, "pack.toml"),
      '[[pack]]\nname = "demo"\nversion = "0.1.0"\ndescription = "a"\n[[pack]]\nname = "demo2"\nversion = "0.2.0"\n'
    );
    const arrayForm = await court.verifyPostTransition(root);
    expect(arrayForm.exitCode).toBe(0);
    expect(arrayForm.standing).toBe("ALIVE");

    // 3. Plain-after-array mix is invalid TOML in the other direction → refuse.
    writeFileSync(
      join(packDir, "pack.toml"),
      '[[pack]]\nname = "demo"\nversion = "0.1.0"\n[pack]\nversion = "0.2.0"\n'
    );
    const mixed = await court.verifyPostTransition(root);
    expect(mixed.exitCode).toBe(1);
    expect(mixed.standing).toBe("REFUSED");

    // 4. Control: single [pack] with required keys still qualifies (no FP).
    writeFileSync(
      join(packDir, "pack.toml"),
      '[pack]\nname = "demo"\nversion = "0.1.0"\ndescription = "ok"\n'
    );
    const ctrl = await court.verifyPostTransition(root);
    expect(ctrl.exitCode).toBe(0);
    expect(ctrl.standing).toBe("ALIVE");

    // 5. Required keys split across [[pack]] array elements: valid TOML
    //    (tomllib: two array elements), but the owning parse yields NO element
    //    carrying both required keys — the union-scan previously accumulated
    //    `found` across elements and scored ok:true (witnessed A11 falsifier
    //    2026-12-15, OPERATION 0xDEC25 wave 1; the array/array survivor of the
    //    same union-merge class case 1 refuses for plain/plain).
    writeFileSync(
      join(packDir, "pack.toml"),
      '[[pack]]\nname = "demo"\n[[pack]]\nversion = "0.1.0"\n'
    );
    const splitArray = await court.verifyPostTransition(root);
    expect(splitArray.exitCode).toBe(1);
    expect(splitArray.standing).toBe("REFUSED");
    expect(splitArray.diagnostics.join("\n")).toContain("cannot union across array elements");

    // 6. Empty first element before a complete second: element 0 carries no
    //    keys — the boundary check refuses it, it never rides element 1's
    //    completeness.
    writeFileSync(
      join(packDir, "pack.toml"),
      '[[pack]]\n[[pack]]\nname = "demo"\nversion = "0.1.0"\n'
    );
    const emptyFirst = await court.verifyPostTransition(root);
    expect(emptyFirst.exitCode).toBe(1);
    expect(emptyFirst.standing).toBe("REFUSED");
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

  test("A11-F13: capsule double-run refuses a silent-success cmd (empty stdout = no proof payload)", async () => {
    // Real execution, zero mock: `python3 -c "import sys; sys.exit(0)"` exits 0
    // on both runs with EMPTY stdout — pre-fix it scored ALIVE/ALIVE via
    // sha256("") == sha256(""): the same fabrication class as the ["true"]
    // noop, which the shape-refusal (isNoopCleanRoomCmd) only partially killed.
    const court = new MarketplaceCourtAdapter({
      marketplaceCheckCmd: ["python3", "-c", "import sys; sys.exit(0)"],
      requireDoubleCapsuleCheck: true
    });
    const v = await court.verifyPostTransition(mkdtempSync(join(tmpdir(), "chicago-capsule-silent-")));
    expect(v.exitCode).toBe(1);
    expect(v.standing).toBe("REFUSED");
    // No digest is stamped over the fabricated empty-payload pair — only the
    // typed refusal marker (evidence honestly absent, not faked).
    expect(v.artifactDigests["capsule_check"]).toBe("refused:no-payload");
    expect(v.artifactDigests["capsule_check_1"]).toBeUndefined();
    expect(v.artifactDigests["capsule_check_2"]).toBeUndefined();
    expect(v.diagnostics.join("\n")).toContain("no stdout proof payload");

    // Admit-case control would pass pre-fix too: a payload-carrying real cmd
    // still qualifies with matching digests (no over-refusal regression).
    const loud = new MarketplaceCourtAdapter({
      marketplaceCheckCmd: ["python3", "-c", "print('capsule-payload')"],
      requireDoubleCapsuleCheck: true
    });
    const lv = await loud.verifyPostTransition(mkdtempSync(join(tmpdir(), "chicago-capsule-loud-")));
    expect(lv.exitCode).toBe(0);
    expect(lv.standing).toBe("ALIVE");
    expect(lv.artifactDigests["capsule_check_1"]).toBe(lv.artifactDigests["capsule_check_2"]);
  });

  test("A11-F15: pack.toml quoted-']' [pack.*] sub-table key refuses (header regex cannot cross ']' — segment parser fix)", async () => {
    // Valid TOML: `["pack.evil]x"]` declares a real [pack.*] sub-table (quoted
    // segment containing `]`), whose keys must sit inside the allowed-set lock.
    // The legacy `[^\]]*?` header regex parsed the header as null and the keys
    // below were silently skipped → ok:true on a subject the owning TOML parser
    // creates WITH a forbidden key — the same quoted-key evasion class the
    // 2026-12-13 `#` falsifier guarded, surviving via `]` (witnessed A11
    // falsifier 2026-12-15, OPERATION 0xDEC25 wave 1).
    const root = mkdtempSync(join(tmpdir(), "chicago-bracket-pack-"));
    const packDir = join(root, "packs", "demo");
    mkdirSync(packDir, { recursive: true });
    const court = new MarketplaceCourtAdapter({
      packDirs: [packDir],
      requireDoubleCapsuleCheck: false
    });

    // 1. Plain [pack] + quoted-']' [pack.*] sub-table smuggling a forbidden key.
    writeFileSync(
      join(packDir, "pack.toml"),
      '[pack]\nname = "demo"\nversion = "0.1.0"\n["pack.evil]x"]\nevil = "true"\n'
    );
    const smuggle = await court.verifyPostTransition(root);
    expect(smuggle.exitCode).toBe(1);
    expect(smuggle.standing).toBe("REFUSED");
    expect(smuggle.diagnostics.join("\n")).toContain('forbids key "evil"');

    // 2. Array-of-tables form: [["pack.evil]x"]] must refuse identically.
    writeFileSync(
      join(packDir, "pack.toml"),
      '[[pack]]\nname = "demo"\nversion = "0.1.0"\n[["pack.evil]x"]]\nevil = "true"\n'
    );
    const smuggleArray = await court.verifyPostTransition(root);
    expect(smuggleArray.exitCode).toBe(1);
    expect(smuggleArray.standing).toBe("REFUSED");

    // 3. FP control: lawful [pack.*] sub-table with an allowed key still qualifies.
    writeFileSync(
      join(packDir, "pack.toml"),
      '[pack]\nname = "demo"\nversion = "0.1.0"\ndescription = "ok"\n[pack.sub]\nname = "sub-name"\n'
    );
    const lawfulSub = await court.verifyPostTransition(root);
    expect(lawfulSub.exitCode).toBe(0);
    expect(lawfulSub.standing).toBe("ALIVE");

    // 4. FP control: multi-line nested array in a NON-pack table (valid TOML,
    //    continuation lines start with "[") must not read as a header — stays
    //    lawful under the segment parser exactly as under the regex form.
    writeFileSync(
      join(packDir, "pack.toml"),
      '[context]\nmatrix = [\n  [1, 2],\n  [3, 4]\n]\n[pack]\nname = "d"\nversion = "1"\n'
    );
    const nestedArray = await court.verifyPostTransition(root);
    expect(nestedArray.exitCode).toBe(0);
    expect(nestedArray.standing).toBe("ALIVE");
  });

  test("A11-F16: ggen.toml quoted-']' packs.* header refuses FM-CONFIG-101 (consumer scan parse parity)", async () => {
    // Valid TOML: `[ "packs" . "x]y" ]` declares a top-level packs table (real
    // packs.* header) — the legacy null-header parse left it unflagged and
    // scored 0/ALIVE over the FM-CONFIG-101 violation (witnessed A11 falsifier
    // 2026-12-15, OPERATION 0xDEC25 wave 1; same root cause as A11-F15).
    const root = mkdtempSync(join(tmpdir(), "chicago-bracket-ggen-"));
    const packDir = join(root, "packs", "demo");
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(packDir, "pack.toml"), '[pack]\nname = "demo"\nversion = "0.1.0"\n');

    // 1. Quoted-']' packs header + local-path contract key must refuse.
    writeFileSync(join(root, "ggen.toml"), '[ "packs" . "x]y" ]\nlocal = "../packs"\n');
    const court = new MarketplaceCourtAdapter({
      packDirs: [packDir],
      requireDoubleCapsuleCheck: false
    });
    const smuggle = await court.verifyPostTransition(root);
    expect(smuggle.exitCode).toBe(1);
    expect(smuggle.standing).toBe("REFUSED");
    expect(smuggle.diagnostics.join("\n")).toContain("FM-CONFIG-101");

    // 2. FP control: lawful dotted key under [tool] stays ALIVE (parse upgrade
    //    must not over-refuse the recorded lawful form).
    writeFileSync(join(root, "ggen.toml"), "[tool]\npacks.local = 1\n");
    const lawful = await court.verifyPostTransition(root);
    expect(lawful.exitCode).toBe(0);
    expect(lawful.standing).toBe("ALIVE");
  });
});
