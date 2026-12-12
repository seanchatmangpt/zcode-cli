/**
 * ggen-marketplace qualification court — pack.toml schema, SPARQL gate shape,
 * public-ontology-only gate, double-run capsule determinism, consumer config guard.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";

import type { CourtVerdict, ExitCode, TransitionCourtAdapter } from "./types.ts";

/** Ratified public prefixes (Truex / 000_forbid_private_namespaces). */
export const PUBLIC_ONTOLOGY_PREFIXES = [
  "rdf:",
  "rdfs:",
  "xsd:",
  "owl:",
  "sh:",
  "shui:",
  "time:",
  "org:",
  "odrl:",
  "foaf:",
  "skos:",
  "prov:",
  "p-plan:",
  "dcterms:",
  "schema:",
  "fibo-fnd-acc-cur:",
  "fibo-fbc-pas-caa:",
  "ocel:",
  "airo:",
  "urn:uuid:",
  "urn:sha256:",
  "http://www.w3.org/",
  "https://www.w3.org/",
  "http://www.w3.org/ns/shacl-ui#",
  "http://www.w3.org/ns/shacl-ui/",
  "http://schema.org/",
  "https://schema.org/"
] as const;

/** Canonical URI bases for ratified CURIE prefixes in PUBLIC_ONTOLOGY_PREFIXES. */
export const PUBLIC_CURIE_URI_BASES: Record<string, readonly string[]> = {
  "rdf:": ["http://www.w3.org/1999/02/22-rdf-syntax-ns#"],
  "rdfs:": ["http://www.w3.org/2000/01/rdf-schema#"],
  "xsd:": ["http://www.w3.org/2001/XMLSchema#"],
  "owl:": ["http://www.w3.org/2002/07/owl#"],
  "sh:": ["http://www.w3.org/ns/shacl#"],
  "shui:": ["http://www.w3.org/ns/shacl-ui#", "http://www.w3.org/ns/shacl-ui/"],
  "time:": ["http://www.w3.org/2006/time#"],
  "org:": ["http://www.w3.org/ns/org#"],
  "odrl:": ["http://www.w3.org/ns/odrl/2/"],
  "foaf:": ["http://xmlns.com/foaf/0.1/", "https://xmlns.com/foaf/0.1/"],
  "skos:": ["http://www.w3.org/2004/02/skos/core#"],
  "prov:": ["http://www.w3.org/ns/prov#"],
  "p-plan:": ["http://purl.org/net/p-plan#", "https://purl.org/net/p-plan#"],
  "dcterms:": ["http://purl.org/dc/terms/", "https://purl.org/dc/terms/"],
  "schema:": ["http://schema.org/", "https://schema.org/"],
  "fibo-fnd-acc-cur:": [
    "https://spec.edmcouncil.org/fibo/ontology/FND/Accounting/CurrencyAmount/",
    "http://spec.edmcouncil.org/fibo/ontology/FND/Accounting/CurrencyAmount/"
  ],
  "fibo-fbc-pas-caa:": [
    "https://spec.edmcouncil.org/fibo/ontology/FBC/ProductsAndServices/ClientsAndAccounts/",
    "http://spec.edmcouncil.org/fibo/ontology/FBC/ProductsAndServices/ClientsAndAccounts/"
  ],
  "ocel:": ["http://www.ocel-standard.org/", "https://www.ocel-standard.org/"],
  "airo:": ["https://w3id.org/airo#", "http://w3id.org/airo#"]
};

export interface MarketplaceCourtOptions {
  /** Pack roots to qualify (absolute or cwd-relative). */
  packDirs?: string[];
  marketplaceCheckCmd?: string[];
  forbidAskQueries?: boolean;
  enforcePackTomlMinimal?: boolean;
  requireDoubleCapsuleCheck?: boolean;
  forbidConsumerPacksTable?: boolean;
  handwrittenMarker?: string;
  /** Optional Oxigraph/SPARQL runner for 000_forbid_private_namespaces.rq */
  runPrivateNsGate?: (rqPath: string, cwd: string) => { status: number; stdout: string; stderr: string };
  runCheck?: (cmd: string[], cwd: string) => { status: number; stdout: string; stderr: string };
}

const DEFAULT_HANDWRITTEN = "# UNSUPPORTED(generator-capability): handwritten";

export class MarketplaceCourtAdapter implements TransitionCourtAdapter {
  readonly name = "ggen-marketplace";
  private readonly opts: Required<
    Pick<
      MarketplaceCourtOptions,
      | "forbidAskQueries"
      | "enforcePackTomlMinimal"
      | "requireDoubleCapsuleCheck"
      | "forbidConsumerPacksTable"
      | "handwrittenMarker"
    >
  > &
    MarketplaceCourtOptions;

  constructor(opts: MarketplaceCourtOptions = {}) {
    this.opts = {
      forbidAskQueries: true,
      enforcePackTomlMinimal: true,
      requireDoubleCapsuleCheck: true,
      forbidConsumerPacksTable: true,
      handwrittenMarker: DEFAULT_HANDWRITTEN,
      marketplaceCheckCmd: ["python3", "marketplace.py", "check"],
      ...opts
    };
  }

  async validateWriteScope(files: string[]): Promise<ExitCode> {
    // Fail-closed: never short-circuit the batch. Consumer ggen.toml [packs.*]
    // (FM-CONFIG-101) is enforced post-transition via content scan; a lone
    // ggen.toml path is otherwise allowlisted like any non-generated path.
    for (const f of files) {
      const norm = f.replace(/\\/g, "/");
      // Paths are workspace-relative by contract (foundry-loop plannedWriteRels):
      // `..` segments and absolute paths escape the workspace. The lease layer
      // already treats traversal as widest-scope (lease-lock normalizeWriteScope),
      // so this court backstop must refuse — a glob/suffix match must not re-admit
      // an out-of-workspace target (`../outside/x.ttl` would otherwise satisfy
      // downstream checks by suffix alone).
      if (norm.startsWith("/") || norm.split("/").some((seg) => seg === "..")) {
        return 1;
      }
      // Generated-artifact names: `generated/` directories anywhere in the path
      // (substring match, so suffix-named dirs like `regenerated/` refuse too —
      // fail-closed over-refusal), plus the codegen file-suffix convention
      // (`x.generated`, `x.generated.ts`, `x_generated.ts`) via the `[/_.]`
      // boundary class. Mid-word `regenerated` is not a hit for the SUFFIX form
      // only: the file `regenerated.ttl` admits, the directory `regenerated/x.ttl`
      // refuses (`generated/` substring). A projection named by suffix must not
      // re-enter the write scope just because it lives outside a generated/ dir.
      if (/generated\//i.test(norm) || /(?:^|[/_.])generated(?:$|\.)/i.test(norm)) {
        return 1;
      }
    }
    return 0;
  }

  async verifyPostTransition(workspaceDir: string): Promise<CourtVerdict> {
    const diagnostics: string[] = [];
    const digests: Record<string, string> = {};
    let packDirs: string[];
    try {
      packDirs = this.opts.packDirs?.length
        ? this.opts.packDirs.map((p) => (p.startsWith("/") ? p : join(workspaceDir, p)))
        : discoverPackDirs(workspaceDir);
    } catch (e) {
      diagnostics.push(
        `pack discovery failed (fail-closed): ${e instanceof Error ? e.message : String(e)}`
      );
      return refuse(diagnostics, digests);
    }
    let examined = 0;

    for (const dir of packDirs) {
      const tomlPath = join(dir, "pack.toml");
      if (!existsSync(tomlPath)) continue;
      examined += 1;

      try {
        if (this.opts.enforcePackTomlMinimal) {
          const v = validatePackTomlMinimal(readFileSync(tomlPath, "utf8"));
          if (!v.ok) {
            diagnostics.push(`${tomlPath}: ${v.detail}`);
            return refuse(diagnostics, digests);
          }
        }

        if (this.opts.forbidAskQueries) {
          const nonSelect = findAskQueries(join(dir, "gates"));
          if (nonSelect.length > 0) {
            diagnostics.push(
              `Non-SELECT SPARQL queries (ASK/CONSTRUCT/DESCRIBE/UPDATE) forbidden in gates: ${nonSelect.join(", ")}`
            );
            return refuse(diagnostics, digests);
          }
        }

        const privateRq = join(dir, "gates", "000_forbid_private_namespaces.rq");
        const r = existsSync(privateRq)
          ? (
              this.opts.runPrivateNsGate ??
              ((rq, cwd) => {
                // Default: structural scan of ontology for private IRIs when no Oxigraph hook.
                return structuralPrivateNamespaceScan(cwd, rq);
              })
            )(privateRq, dir)
          : structuralPrivateNamespaceScan(dir, privateRq);
        if (r.status !== 0) {
          diagnostics.push(`private-namespace gate failed: ${(r.stderr || r.stdout).slice(0, 400)}`);
          return refuse(diagnostics, digests);
        }
        digests["private_ns_gate"] = sha256(r.stdout || "ok");
      } catch (e) {
        diagnostics.push(
          `${dir}: pack qualification scan failed (fail-closed): ${e instanceof Error ? e.message : String(e)}`
        );
        return refuse(diagnostics, digests);
      }
    }

    if (this.opts.forbidConsumerPacksTable) {
      const ggenToml = join(workspaceDir, "ggen.toml");
      if (existsSync(ggenToml)) {
        let text: string;
        try {
          text = readFileSync(ggenToml, "utf8");
        } catch (e) {
          // ENOENT = vanished mid-court (nothing to scan); anything else is an
          // unscannable named subject → typed refusal, never a silent pass.
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
            diagnostics.push(
              `ggen.toml unreadable (fail-closed): ${e instanceof Error ? e.message : String(e)}`
            );
            return refuse(diagnostics, digests);
          }
          text = "";
        }
        // Header-normalized scan: "[ packs ]" / '["packs"."x"]' / "[[packs]]"
        // are the same FM-CONFIG-101 violation as the bare literal. Dotted keys
        // at top level implicitly create tables in TOML, so `packs.x = "…"` /
        // '"packs".x = "…"' declares the same local packs table as a literal
        // [packs.x] header — flagged identically. The bare assignment form
        // `packs = { … }` is an inline table, which TOML defines as the same
        // table as a [packs.x] header — flagged identically (fail-closed: any
        // top-level key named "packs" is the local-path contract violation).
        // Dotted keys under a declared table ([tool] packs.local = 1 →
        // tool.packs.local) are NOT violations, so the scan tracks the active
        // header before applying the dotted rule.
        // Multi-line string interiors are skipped (tomlCodeLine): `packs = …`
        // or `[packs]` inside a """ doc string is data, not a table. An
        // unterminated string is malformed TOML that cannot be proven lawful
        // → fail closed as a violation.
        let activeHeader: string | null = null;
        let inString = false;
        const packsTable = text
          .split(/\r?\n/)
          .some((l) => {
            const wasInString = inString;
            const sl = tomlCodeLine(l, inString);
            inString = sl.inString;
            // String-interior / closing lines: data, never a table decl.
            if (wasInString) return false;
            const code = sl.code.trim();
            // Bare delimiter line (`"""` opener before any header): no code.
            if (!code) return false;
            const h = tomlHeaderPath(code);
            if (h !== null) {
              activeHeader = h;
              return /^packs(\..*)?$/.test(h);
            }
            if (activeHeader !== null) return false;
            // [.=] catches both the dotted-key form and the bare inline-table
            // assignment (`packs = { x = 1 }` ≡ [packs] in TOML semantics).
            return /^(?:"packs"|'packs'|packs)\s*[.=]/.test(code) && code.includes("=");
          });
        if (packsTable || inString) {
          diagnostics.push("FM-CONFIG-101: consumer ggen.toml must not contain [packs.*]; use marketplace local-path contract");
          // Subject present and violating → FAIL_REFUSED (exit 1 / REFUSED),
          // not SUBJECT_MISSING. refuse() pairs exitCode 1 with REFUSED; the
          // prior explicit "BLOCKED" override mismatched the exit taxonomy
          // (types.ts: 1 = FAIL_REFUSED, 2 = SUBJECT_MISSING → BLOCKED).
          return refuse(diagnostics, digests);
        }
      }
    }

    if (this.opts.requireDoubleCapsuleCheck && this.opts.marketplaceCheckCmd) {
      const run =
        this.opts.runCheck ??
        ((cmd, cwd) => {
          const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: "utf8", env: process.env });
          return { status: r.status ?? 1, stdout: r.stdout || "", stderr: r.stderr || "" };
        });
      const a = run(this.opts.marketplaceCheckCmd, workspaceDir);
      const b = run(this.opts.marketplaceCheckCmd, workspaceDir);
      if (a.status !== 0 || b.status !== 0) {
        diagnostics.push(`marketplace.py check failed: ${(a.stderr || b.stderr || a.stdout).slice(0, 400)}`);
        return refuse(diagnostics, digests);
      }
      const da = sha256(a.stdout);
      const db = sha256(b.stdout);
      digests["capsule_check_1"] = da;
      digests["capsule_check_2"] = db;
      if (da !== db) {
        diagnostics.push("marketplace.py check digests diverged across double-run (non-deterministic capsule)");
        return refuse(diagnostics, digests);
      }
    }

    // A court that examined zero packs yet stamps ALIVE is admission_vacuous.
    // Explicitly named packDirs with no pack.toml = SUBJECT_MISSING → BLOCKED (exit 2),
    // never a silent qualify-nothing pass (auto-discovery of a packs-less consumer
    // workspace stays lawful: the consumer-config and capsule checks still ran).
    if (examined === 0 && this.opts.packDirs !== undefined && this.opts.packDirs.length > 0) {
      diagnostics.push(
        `SUBJECT_MISSING: named packDirs contained no pack.toml to qualify: ${JSON.stringify(this.opts.packDirs)}`
      );
      return { exitCode: 2, standing: "BLOCKED", diagnostics, artifactDigests: digests };
    }

    return {
      exitCode: 0,
      standing: "ALIVE",
      diagnostics,
      artifactDigests: digests
    };
  }
}

function refuse(
  diagnostics: string[],
  digests: Record<string, string>,
  standing: CourtVerdict["standing"] = "REFUSED"
): CourtVerdict {
  return { exitCode: 1, standing, diagnostics, artifactDigests: digests };
}

/**
 * Normalize a TOML table-header line to its dotted key path.
 * TOML permits whitespace and quoted segments in headers ("[ packs . x ]",
 * '["packs"."x"]', "[[packs]]"), so exact-string header matching is evadable.
 * Returns null for non-header lines. Quoted dots collapse — fail-closed here.
 */
/**
 * Strip a trailing TOML comment from a header line. `#` starts a comment only
 * outside quoted key segments ('["packs.#x"]' is a legal key containing `#`),
 * so quote state is tracked while scanning — '[packs] # evade' must not slip
 * the FM-CONFIG-101 / minimal-schema header match.
 */
function stripTomlHeaderComment(line: string): string {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inBasic) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inBasic = false;
    } else if (inLiteral) {
      if (ch === "'") inLiteral = false;
    } else if (ch === '"') inBasic = true;
    else if (ch === "'") inLiteral = true;
    else if (ch === "#") return line.slice(0, i);
  }
  return line;
}

function tomlHeaderPath(line: string): string | null {
  const m = stripTomlHeaderComment(line).match(
    /^\s*\[\[\s*([^\]]*?)\s*\]\]\s*$|^\[\s*([^\]]*?)\s*\]\s*$/
  );
  if (!m) return null;
  return (m[1] ?? m[2] ?? "")
    .split(".")
    .map((seg) => seg.replace(/[\s"']/g, ""))
    .join(".");
}

const TOML_TRIPLE_QUOTES = /"""|'''/g;

/**
 * Per-line TOML multi-line-string (""" / ''') state for line-scanned
 * predicates. String literal content is DATA, not code: a doc string containing
 * `packs = …` or `[packs]` declares no table and no key, so line scans must
 * skip string interiors. Returns the comment-stripped code prefix to scan
 * (empty when the line is string-interior or a bare delimiter) and whether the
 * scanner is left inside a string. Comment stripping happens before triple
 * counting, so a `# """` comment can never flip string state. Callers fail
 * closed when the file ends still inString (unterminated string = malformed
 * TOML that cannot be proven lawful).
 */
export function tomlCodeLine(
  line: string,
  inString: boolean
): { code: string; inString: boolean } {
  const code = stripTomlHeaderComment(line);
  const matches = code.match(TOML_TRIPLE_QUOTES);
  const triples = matches ? matches.length : 0;
  if (triples === 0) {
    return inString ? { code: "", inString: true } : { code, inString: false };
  }
  // Odd triple count on one line toggles state; even returns to the same
  // state. TOML forbids any further key/table content after a same-line
  // string close, so only the prefix before the first triple is code.
  const nextInString = triples % 2 === 1 ? !inString : inString;
  if (inString) return { code: "", inString: nextInString };
  const first = code.search(TOML_TRIPLE_QUOTES);
  return { code: code.slice(0, first), inString: nextInString };
}

export function validatePackTomlMinimal(text: string): { ok: boolean; detail: string } {
  // Minimal TOML parse for [pack] keys only — refuse unknown keys in that table.
  const lines = text.split(/\r?\n/);
  let inPack = false;
  let inPackRoot = false;
  let inString = false;
  const allowed = new Set(["name", "version", "description"]);
  const found = new Set<string>();
  for (const raw of lines) {
    // Multi-line string interiors are value DATA, not keys (tomlCodeLine):
    // `description = """` legally spans lines and its continuation lines must
    // not read as unparseable keys. Unterminated string at EOF = malformed
    // TOML that cannot be proven allowlisted → fail closed.
    const wasInString = inString;
    const sl = tomlCodeLine(raw, inString);
    inString = sl.inString;
    const line = (wasInString ? "" : sl.code).replace(/#.*$/, "").trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      // Header normalized so "[ pack ]" / '["pack"]' cannot re-hide keys below
      // a bare [pack] that already satisfied the required-key check, and any
      // [pack.*] sub-table stays inside the allowed-keys lock (a sub-table is
      // not a lawful escape hatch around the minimal [pack] schema).
      // "" (unparseable header) never counts as inside [pack] — keys below a
      // malformed header stay outside the allowed-keys lock and cannot satisfy
      // the required-key check.
      // Required keys accumulate ONLY from [pack] proper (inPackRoot): the
      // minimal schema names the [pack] table, so a version/name declared in a
      // [pack.*] sub-table does not satisfy it (witnessed A11 audit 2026-12-10:
      // `[pack] name=…` + `[pack.ghost] version=…` passed while [pack] proper
      // was missing the required key — real admitted packs
      // ea-projection-admission-pack / ggen-self-pack declare name+version in
      // [pack] proper, so this tightening refuses nothing admitted).
      const path = tomlHeaderPath(line) ?? "";
      inPack = path === "pack" || path.startsWith("pack.");
      inPackRoot = path === "pack";
      continue;
    }
    if (!inPack) continue;
    const m = line.match(/^["']?([A-Za-z0-9_-]+)["']?\s*=/);
    if (!m) {
      // Dotted keys ("sub.x = 1"), quoted composite keys, and continuation rows
      // are legal TOML this minimal parser cannot prove allowlisted — fail
      // closed rather than silently skip an unknown key into [pack].
      return {
        ok: false,
        detail: `pack.toml [pack] forbids unparseable key line "${line.slice(0, 80)}" (dotted/continuation keys are outside the minimal schema)`
      };
    }
    const key = m[1]!;
    if (!allowed.has(key)) {
      return { ok: false, detail: `pack.toml [pack] forbids key "${key}" (only name, version, description)` };
    }
    if (inPackRoot) found.add(key);
  }
  if (inString) {
    return {
      ok: false,
      detail: "pack.toml ends inside an unterminated multi-line string (malformed TOML, cannot prove allowlisted keys)"
    };
  }
  for (const req of ["name", "version"]) {
    if (!found.has(req)) return { ok: false, detail: `pack.toml [pack] missing required key "${req}"` };
  }
  return { ok: true, detail: "ok" };
}

const FORBIDDEN_SPARQL_FORMS =
  /(?<![?$A-Za-z0-9_-])\b(?:ASK|CONSTRUCT|DESCRIBE|INSERT|DELETE|LOAD|CLEAR|DROP|CREATE|COPY|MOVE|ADD)\b/i;

function stripSparqlNoise(text: string): string {
  return text.replace(
    /<[^>]*>|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|#[^\r\n]*/g,
    (m) => (m.startsWith("<") ? " <> " : " ")
  );
}

/** Return true iff the SPARQL text is a SELECT-only query (no ASK/CONSTRUCT/DESCRIBE/UPDATE). */
export function isSelectOnlySparql(text: string): boolean {
  const body = stripSparqlNoise(text)
    .replace(/^\s*(?:(?:BASE\s+<>|PREFIX\s+[A-Za-z0-9_-]*:\s*<>)\s*)+/i, "")
    .trim();
  if (!/^SELECT\b/i.test(body)) return false;
  if (FORBIDDEN_SPARQL_FORMS.test(body)) return false;
  return true;
}

export function findAskQueries(gatesDir: string): string[] {
  if (!existsSync(gatesDir) || !statSync(gatesDir).isDirectory()) return [];
  const hits: string[] = [];
  // A gate that cannot be stated/read cannot be proven SELECT-only → fail closed
  // as a hit; ENOENT mid-scan (entry vanished) leaves nothing to admit → skip.
  const unreadable = (fullPath: string) =>
    hits.push(`${relative(gatesDir, fullPath).replace(/\\/g, "/")} (unreadable)`);
  const walk = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      unreadable(dir);
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      let st;
      try {
        st = statSync(fullPath);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        unreadable(fullPath);
        continue;
      }
      if (st.isDirectory()) {
        walk(fullPath);
      } else if (entry.endsWith(".rq")) {
        let text: string;
        try {
          text = readFileSync(fullPath, "utf8");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
          unreadable(fullPath);
          continue;
        }
        if (!isSelectOnlySparql(text)) {
          hits.push(relative(gatesDir, fullPath).replace(/\\/g, "/"));
        }
      }
    }
  };
  walk(gatesDir);
  return hits.sort();
}

const ALLOWED_URI_PREFIXES: readonly string[] = Array.from(
  new Set([
    ...PUBLIC_ONTOLOGY_PREFIXES.filter(
      (pre) => pre.startsWith("http://") || pre.startsWith("https://") || pre.startsWith("urn:")
    ),
    ...PUBLIC_ONTOLOGY_PREFIXES.flatMap((pre) => PUBLIC_CURIE_URI_BASES[pre] ?? [])
  ])
);

function isAllowedPublicIri(iri: string): boolean {
  return ALLOWED_URI_PREFIXES.some((pre) => iri.startsWith(pre));
}

/**
 * Decode Turtle/SPARQL numeric IRI escapes (`\uXXXX`, `\UXXXXXXXX`) before the
 * allowlist check. IRIREF permits these escapes, so `<\u0068ttp://evil.example/>`
 * is a valid private IRI whose raw text never matches `[A-Za-z]` scheme grammar —
 * an undecoded escape is a silent bypass of the absolute-IRI scan. Returns null
 * when escapes remain malformed/undecodable: the caller must treat null as
 * "cannot prove public" and record a violation (fail-closed).
 */
function decodeIriEscapes(iri: string): string | null {
  if (!iri.includes("\\u") && !iri.includes("\\U")) return iri;
  const decoded = iri.replace(
    /\\u([0-9A-Fa-f]{4})|\\U([0-9A-Fa-f]{8})/g,
    (_, h4: string, h8: string | undefined) => {
      const cp = parseInt(h8 ?? h4, 16);
      // Out-of-range code point (8-hex can exceed U+10FFFF) → replacement char:
      // never allowlist-prefixable, so the caller records a violation.
      return cp > 0x10ffff ? "\uFFFD" : String.fromCodePoint(cp);
    }
  );
  // Residual escape (malformed hex tail) → unprovable, not cleanable.
  if (/\\u|\\U/.test(decoded)) return null;
  return decoded;
}

export function structuralPrivateNamespaceScan(
  packDir: string,
  _rqPath: string
): { status: number; stdout: string; stderr: string } {
  // Fail-closed scan root: canonical packs carry a root-level ontology.ttl (源:
  // pack.toml → ontology.ttl → templates/ → gates/), so an absent ontology/ dir
  // must widen the scan to the pack dir itself — never fail open as "no-ontology".
  const ontologyDir = join(packDir, "ontology");
  const scanRoot =
    existsSync(ontologyDir) && statSync(ontologyDir).isDirectory() ? ontologyDir : packDir;
  const violations: string[] = [];
  const seen = new Set<string>();
  const record = (p: string, detail: string) => {
    const key = `${p}: ${detail}`;
    if (!seen.has(key)) {
      seen.add(key);
      violations.push(key);
    }
  };
  const walk = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      record(dir, "unreadable (cannot prove namespace cleanliness)");
      return;
    }
    for (const name of entries) {
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        record(p, "unreadable (cannot prove namespace cleanliness)");
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (name.endsWith(".ttl") || name.endsWith(".rq")) {
        let raw: string;
        try {
          raw = readFileSync(p, "utf8");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
          record(p, "unreadable (cannot prove namespace cleanliness)");
          continue;
        }
        const lines = raw
          .split(/\r?\n/)
          .filter((l) => !/^\s*#/.test(l));
        const text = lines.join("\n");
        // Parse @prefix (Turtle) and PREFIX (SPARQL) declarations fail-closed against allowlist.
        // Numeric IRI escapes decode before the check: <\u0068ttp://evil.example/> is a
        // private IRI whose raw text never matches allowlist prefixes; an undecodable
        // residual escape is unprovable → violation (decodeIriEscapes returns null).
        for (const m of text.matchAll(/(?:@prefix|(?<![A-Za-z0-9_@])PREFIX)\s+([A-Za-z0-9_-]*:)\s*<([^>]+)>/gi)) {
          const prefixName = m[1]!;
          const raw = m[2]!.trim();
          const iri = decodeIriEscapes(raw);
          if (iri === null) {
            record(p, `unprovable IRI escape in prefix ${prefixName} <${raw}>`);
          } else if (!isAllowedPublicIri(iri)) {
            record(p, `private prefix ${prefixName} <${iri}>`);
          }
        }
        // Fail-closed: @base (Turtle) / BASE (SPARQL) re-roots every relative IRI in
        // the file — a private base smuggles a whole namespace past the absolute-IRI
        // scan with zero absolute private IRIs on any line. Scheme-agnostic: a
        // `file:` / `tag:` base is as private as an `http:` one. A scheme-relative
        // (`//host/…`) base inherits the fetch scheme against a foreign authority —
        // it can never resolve to an allowlisted public IRI, so it refuses too.
        // Pure-path relative bases (`sub/`) stay lawful: they add no authority
        // beyond the document's own location, same as an undeclared base.
        for (const m of text.matchAll(/(?:@base|(?<![A-Za-z0-9_@])BASE)\s+<([^>]*)>/gi)) {
          const raw = m[1]!.trim();
          const iri = decodeIriEscapes(raw);
          const hasScheme = iri !== null && /^[A-Za-z][A-Za-z0-9+.-]*:/.test(iri);
          if (iri === null || (!isAllowedPublicIri(iri) && (hasScheme || iri.startsWith("//")))) {
            record(p, `private @base <${raw}>`);
          }
        }
        // Fail-closed allowlist check on ALL absolute angle-bracket IRIs — any scheme
        // (http/https/urn/file/tag/mailto/…), not just http(s)/urn, so private
        // namespaces cannot escape by changing scheme (canonical startsWith, no includes()).
        for (const m of text.matchAll(/<([A-Za-z][A-Za-z0-9+.-]*:[^>]*)>/g)) {
          const iri = m[1]!.trim();
          if (!isAllowedPublicIri(iri)) {
            record(p, iri);
          }
        }
        // Escape-hidden IRIs: <\u0068ttp://…> starts with `\` so the scheme-grammar
        // scan above never sees it. Decode every escape-carrying IRIREF against the
        // allowlist; a malformed residual escape decodes to null = unprovable = violation.
        for (const m of text.matchAll(/<[^>]*\\[uU][^>]*>/g)) {
          const decoded = decodeIriEscapes(m[0]!.slice(1, -1).trim());
          if (decoded === null || !isAllowedPublicIri(decoded)) {
            record(p, m[0]!);
          }
        }
        // Scheme-relative IRIREFs (<//host/path>): no scheme match (`/` is not
        // [A-Za-z]), no escape, no @base — every scan above passes them silently,
        // yet they resolve against the document scheme with a FOREIGN authority.
        // Same authority-override class the @base rule already refuses (a
        // `//host/…` base "can never resolve to an allowlisted public IRI"); the
        // inline form is identical smuggling with the base declaration omitted.
        // Document-local relatives (<#x>, <Widget>) stay lawful per the recorded
        // pure-path base law — this scan matches `<//` only.
        for (const m of text.matchAll(/<\/\//g)) {
          const rest = text.slice(m.index! + 1);
          const close = rest.indexOf(">");
          const inner = (close === -1 ? rest : rest.slice(0, close)).trim();
          record(p, `scheme-relative IRI <${inner}> overrides document authority`);
        }
      }
    }
  };
  walk(scanRoot);
  if (violations.length > 0) {
    return { status: 1, stdout: "", stderr: violations.slice(0, 20).join("\n") };
  }
  return { status: 0, stdout: "private-ns-clean", stderr: "" };
}

function discoverPackDirs(workspaceDir: string): string[] {
  const packs = join(workspaceDir, "packs");
  if (!existsSync(packs)) return [];
  return readdirSync(packs)
    .map((n) => join(packs, n))
    .filter((p) => existsSync(join(p, "pack.toml")));
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Assert handwritten files carry the UNSUPPORTED marker. */
export function requireHandwrittenAnnotation(
  filePath: string,
  marker = DEFAULT_HANDWRITTEN
): ExitCode {
  if (!existsSync(filePath)) return 2;
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch {
    return 1; // unreadable → marker unprovable → refuse
  }
  return text.includes(marker) ? 0 : 1;
}
