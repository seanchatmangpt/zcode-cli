/**
 * ggen-marketplace qualification court — pack.toml schema, SPARQL gate shape,
 * public-ontology-only gate, double-run capsule determinism, consumer config guard.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";

import type { CourtVerdict, ExitCode, TransitionCourtAdapter } from "./types.ts";
import { standingFromExit } from "./types.ts";
import { isGitSyncCmd, isNoopCleanRoomCmd } from "./clean-room-drift.ts";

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
    // Fail-closed option pinning (witnessed A11 audit 2026-12-11): an
    // explicit-undefined key (`{ requireDoubleCapsuleCheck: cfg?.flag }` with
    // config absent) rides the spread over the default and silently disables a
    // gate — `if (this.opts.forbidX)` reads undefined as "off". Defaults are
    // therefore normalized from opts (`!== false` / `??`) and re-applied AFTER
    // the spread, the same posture IgniterSyncCourtAdapter already pins.
    const pinned = {
      forbidAskQueries: opts.forbidAskQueries !== false,
      enforcePackTomlMinimal: opts.enforcePackTomlMinimal !== false,
      requireDoubleCapsuleCheck: opts.requireDoubleCapsuleCheck !== false,
      forbidConsumerPacksTable: opts.forbidConsumerPacksTable !== false,
      handwrittenMarker: opts.handwrittenMarker ?? DEFAULT_HANDWRITTEN,
      marketplaceCheckCmd: opts.marketplaceCheckCmd ?? ["python3", "marketplace.py", "check"]
    };
    this.opts = { ...opts, ...pinned };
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
    const namedPackDirs = this.opts.packDirs !== undefined && this.opts.packDirs.length > 0;

    for (const dir of packDirs) {
      const tomlPath = join(dir, "pack.toml");
      if (!existsSync(tomlPath)) {
        // A named subject the court never qualified cannot ride the batch to
        // ALIVE — the zero-examined SUBJECT_MISSING law extends per-dir
        // (witnessed A11 audit 2026-12-13, OPERATION 0xDEC25 wave 1: naming
        // [goodPack, ghostPack] qualified only goodPack and stamped ALIVE with
        // ghostPack silently skipped; a hostile config can park the violating
        // .ttl files in the ghost dir). Discovery mode is unchanged:
        // discovered dirs carry pack.toml by construction (discoverPackDirs
        // filters on it).
        if (namedPackDirs) {
          diagnostics.push(`SUBJECT_MISSING: named packDir has no pack.toml to qualify: ${dir}`);
          return { exitCode: 2, standing: "BLOCKED", diagnostics, artifactDigests: digests };
        }
        continue;
      }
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
        // Per-pack digest key (witnessed A11 audit 2026-12-13, OPERATION 0xDEC25
        // wave 1): the loop previously rebound the single `private_ns_gate` key on
        // every iteration, so a multi-pack workspace's artifactDigests carried only
        // the LAST examined pack's gate outcome — pack[0]'s qualification evidence
        // was overwritten before the receipt was stamped (a consequence field that
        // under-covers its own examined subjects). Additive per-pack keys cover
        // every subject; the legacy aggregate key stays for existing consumers.
        const gateKey = `private_ns_gate:${relative(workspaceDir, dir).replace(/\\/g, "/")}`;
        digests[gateKey] = sha256(r.stdout || "ok");
        digests["private_ns_gate"] = digests[gateKey];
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
        let strState: TomlStringState = TOML_STRING_OUTSIDE;
        const packsTable = text
          .split(/\r?\n/)
          .some((l) => {
            const wasInString = strState.inString;
            const sl = tomlCodeLine(l, strState);
            strState = sl.state;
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
            // The key side is matched on the \uXXXX-decoded line
            // (decodeTomlKeyEscapes): `"\u0070acks" = { … }` is a top-level
            // packs table in real TOML. Single decode — header lines above
            // already decode per segment inside tomlHeaderPath.
            return (
              /^(?:"packs"|'packs'|packs)\s*[.=]/.test(decodeTomlKeyEscapes(code)) &&
              code.includes("=")
            );
          });
        if (packsTable || strState.inString) {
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
      // Refuse identity stubs and the git* clean-room fallacy BEFORE any run
      // (witnessed A11 audit 2026-12-14, OPERATION 0xDEC25 wave 1: the capsule
      // gate bound only on exit-status × 2 + digest equality, so a noop
      // `["true"]` stub scored ALIVE/ALIVE — sha256("") == sha256("") — and so
      // did `git diff --exit-code` on a clean tree: the same noop/fallacy
      // classes the igniter court already refuses on its sync cmd
      // (isNoopCleanRoomCmd / isGitSyncCmd) rode the capsule double-run as
      // fabricated determinism evidence). The igniter admission grammar is
      // deliberately NOT imported here: the capsule check carries a stdout
      // proof payload, so arbitrary real cmds (marketplace.py variants,
      // python3 -c probes) are the lawful operator-configured class.
      if (isNoopCleanRoomCmd(this.opts.marketplaceCheckCmd)) {
        digests["capsule_check"] = "loud_skip:noop";
        diagnostics.push(
          "capsule check LOUD_SKIP: noop sync cmd (true) fabricates no capsule evidence — configure a real marketplace check cmd"
        );
        return {
          exitCode: 3,
          standing: standingFromExit(3),
          diagnostics,
          artifactDigests: digests
        };
      }
      if (isGitSyncCmd(this.opts.marketplaceCheckCmd)) {
        digests["capsule_check"] = "refused:git*";
        diagnostics.push(
          `capsule check refused: git* cmd is the clean-room fallacy (got ${JSON.stringify(this.opts.marketplaceCheckCmd)})`
        );
        return refuse(diagnostics, digests);
      }
      // Unspawnable argv refuses as a typed verdict BEFORE any run (witnessed
      // A11 probe, OPERATION 0xDEC25 wave 1): the default runner dispatches
      // spawnSync(cmd[0]!, …) and Node throws TypeError ("The argument 'file'
      // cannot be empty" class) on a whitespace/empty binary token — a crash
      // escaping the court boundary, not a typed refusal (the same class the
      // igniter court refuses via its admission grammar; the capsule class is
      // deliberately arbitrary-real-cmds, so it needs its own shape gate).
      // `[]` never reaches here: isNoopCleanRoomCmd already loud-skips it.
      if (
        this.opts.marketplaceCheckCmd.length === 0 ||
        this.opts.marketplaceCheckCmd[0]!.trim().length === 0
      ) {
        digests["capsule_check"] = "refused:unspawnable-argv";
        diagnostics.push(
          `capsule check refused: unspawnable argv (empty/whitespace binary token; got ${JSON.stringify(this.opts.marketplaceCheckCmd)})`
        );
        return refuse(diagnostics, digests);
      }
      const run =
        this.opts.runCheck ??
        ((cmd, cwd) => {
          const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: "utf8", env: process.env });
          // Spawn-level failure (ENOENT/EACCES binary) sets r.error with empty
          // stderr — a diagnostic that drops it refuses with a zero-information
          // tail ("marketplace.py check failed: " + nothing). The error cause is
          // receipt payload; verdict path is unchanged (status null → 1 = refuse).
          return {
            status: r.status ?? 1,
            stdout: r.stdout || "",
            stderr: r.stderr || r.error?.message || ""
          };
        });
      const a = run(this.opts.marketplaceCheckCmd, workspaceDir);
      const b = run(this.opts.marketplaceCheckCmd, workspaceDir);
      if (a.status !== 0 || b.status !== 0) {
        diagnostics.push(`marketplace.py check failed: ${(a.stderr || b.stderr || a.stdout).slice(0, 400)}`);
        return refuse(diagnostics, digests);
      }
      // Payload law (witnessed A11 audit 2026-12-14, OPERATION 0xDEC25 wave 1):
      // the shape-refusals above killed the identity-stub class, but a
      // real-shaped SILENT success (exit 0, empty stdout on both runs) still
      // hashed sha256("") == sha256("") and stamped capsule determinism over a
      // zero-byte payload — the exit-0-alone fallacy the igniter grammar law
      // refuses (the clean-room check "has no proof payload (exit-0 alone is
      // the clean verdict)"). The admission contract for this gate IS the
      // stdout proof payload (block comment above); whitespace-only counts as
      // empty. Whichever run lacks the payload, the pair proves nothing —
      // refuse fail-closed before any digest is stamped.
      if (!a.stdout.trim() || !b.stdout.trim()) {
        digests["capsule_check"] = "refused:no-payload";
        diagnostics.push(
          "capsule check refused: double-run produced no stdout proof payload (empty output cannot prove capsule determinism) — configure a check cmd that emits its verdict"
        );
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
 * Decode TOML basic-string unicode escapes (`\uXXXX` / `\UXXXXXXXX`) that spell
 * a scanned token, `\\`-aware: `"\\u0070acks"` is the LITERAL key `\u0070acks`
 * in real TOML (the escaped backslash consumes the escape) and must stay
 * undecoded, while `"\u0070acks"` parses as `packs`. Other escapes (`\n`, `\"`,
 * …) pass through verbatim; a malformed hex tail stays undecoded — invalid TOML
 * cannot function as a consumer config (the owning parser rejects the file),
 * so an undecoded miss is safe, never an admission.
 *
 * Evasion class closed (witnessed A11 falsifier 2026-12-14, OPERATION 0xDEC25
 * wave 1): the FM-CONFIG-101 scan and the validatePackTomlMinimal [pack] lock
 * matched the RAW spelling of keys/headers, so `"\u0070acks" = { local =
 * "../packs" }` and `["\u0070acks"]` declared a top-level packs table that
 * scored 0/ALIVE, and `["\u0070ack.evil"] evil = "true"` slipped a forbidden
 * key past the allowed-set lock — the same lock the 2026-12-13 quoted-`#`
 * falsifier guarded, evaded by escape-spelling the table name. Decode is
 * homomorphic with the owning parse: the scanned token is what TOML sees.
 * Single-decode law: each text is decoded exactly once (per header segment
 * inside tomlHeaderPath; once on the code line for the assignment regex) —
 * double decoding would collapse the literal `\\u0070acks` case into a
 * violation it is not.
 */
function decodeTomlKeyEscapes(text: string): string {
  if (!text.includes("\\u") && !text.includes("\\U")) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\") {
      const nxt = text[i + 1];
      if (nxt === "\\") {
        // Escaped backslash: consume BOTH, emit verbatim — a following `uXXXX`
        // is data, never an escape (real-parse parity for the literal case).
        out += "\\\\";
        i += 2;
        continue;
      }
      if (nxt === "u" || nxt === "U") {
        const hexLen = nxt === "u" ? 4 : 8;
        const hex = text.slice(i + 2, i + 2 + hexLen);
        if (hex.length === hexLen && /^[0-9A-Fa-f]+$/.test(hex)) {
          const cp = parseInt(hex, 16);
          out += cp > 0x10ffff ? "\uFFFD" : String.fromCodePoint(cp);
          i += 2 + hexLen;
          continue;
        }
      }
      out += ch + (nxt ?? "");
      i += nxt === undefined ? 1 : 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Normalize a TOML table-header line to its dotted key path.
 * TOML permits whitespace and quoted segments in headers ("[ packs . x ]",
 * '["packs"."x"]', "[[packs]]"), so exact-string header matching is evadable.
 * Segments are \uXXXX/\UXXXXXXXX-decoded (`"\u0070acks"` IS the packs header —
 * decodeTomlKeyEscapes) before quote/whitespace stripping. Returns null for
 * non-header lines. Quoted dots collapse — fail-closed here.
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
  // Segment parser, not a regex (witnessed A11 falsifier 2026-12-15, OPERATION
  // 0xDEC25 wave 1): the `[^\]]*?` capture cannot cross a `]`, so a VALID-TOML
  // header with a quoted segment containing `]` — `["pack.evil]x"] evil =
  // "true"` in pack.toml, `[ "packs" . "x]y" ]` in ggen.toml — parsed as null
  // and its keys escaped the allowed-set lock (validatePackTomlMinimal:
  // ok:true on a [pack.*] sub-table the owning TOML parser creates) and the
  // FM-CONFIG-101 scan (a real top-level packs table scored 0/ALIVE). Same
  // quoted-key evasion class the 2026-12-13 `#` falsifier guarded, surviving
  // via `]`. The parser walks segments: bare atoms (A-Za-z0-9_-), quoted basic
  // strings with \uXXXX decode (decodeTomlKeyEscapes), quoted literal strings,
  // whitespace around dots, `[[...]]` array-of-tables. Verdict parity with the
  // regex form is preserved where the regex parsed: quoted dots still collapse
  // into the joined path string (`["packs.x"]` → "packs.x", fail-closed
  // over-refusal), spaces inside quoted segments still strip (`["my key"]` →
  // "mykey"), per-segment decode stays single-shot. Array-continuation lines
  // (`[1, 2],` — not a header at all) still return null: no trailing closer,
  // and `,` is outside the bare-key class. Invalid shapes (unclosed bracket,
  // empty body, stray characters) return null exactly as before.
  const stripped = stripTomlHeaderComment(line).trim();
  const isArray = stripped.startsWith("[[");
  const closer = isArray ? "]]" : "]";
  if (!stripped.startsWith("[") || !stripped.endsWith(closer)) return null;
  const body = stripped.slice(isArray ? 2 : 1, stripped.length - closer.length);
  const segs: string[] = [];
  let i = 0;
  for (;;) {
    while (i < body.length && /\s/.test(body[i]!)) i += 1;
    if (i >= body.length) return null; // empty body / trailing dot — no segment
    const ch = body[i]!;
    let raw: string;
    if (ch === '"' || ch === "'") {
      const end = scanQuotedSegment(body, i);
      if (end === null) return null; // unterminated quoted segment
      raw = body.slice(i + 1, end - 1);
      i = end;
    } else {
      let j = i;
      while (j < body.length && /[A-Za-z0-9_-]/.test(body[j]!)) j += 1;
      if (j === i) return null; // stray character outside bare-key class
      raw = body.slice(i, j);
      i = j;
    }
    segs.push(decodeTomlKeyEscapes(raw).replace(/[\s"']/g, ""));
    while (i < body.length && /\s/.test(body[i]!)) i += 1;
    if (i >= body.length) break;
    if (body[i] !== ".") return null;
    i += 1;
  }
  return segs.join(".");
}

/** Scan a quoted header segment from `start` (the quote char) to its closing quote (exclusive). */
function scanQuotedSegment(body: string, start: number): number | null {
  const quote = body[start]!;
  let i = start + 1;
  while (i < body.length) {
    if (quote === '"' && body[i] === "\\") {
      i += 2;
      continue;
    }
    if (body[i] === quote) return i + 1;
    i += 1;
  }
  return null;
}

/** Scanner state for line-threaded TOML multi-line-string tracking. */
export interface TomlStringState {
  inString: boolean;
  /** Open multi-line delimiter: `"""` (basic) or `'''` (literal); null outside a string. */
  delim: string | null;
}

export const TOML_STRING_OUTSIDE: TomlStringState = { inString: false, delim: null };

function tomlCountDelims(text: string, delim: string): number {
  let n = 0;
  for (let i = text.indexOf(delim); i !== -1; i = text.indexOf(delim, i + delim.length)) n += 1;
  return n;
}

/**
 * Leftmost multi-line triple-quote that is NOT inside a single-line string
 * value. TOML single-line strings (`"…"` with \escapes, `'…'` bare) may contain
 * triple-quote runs as DATA: `description = "a ''' b"` opened a phantom
 * `'''` multi-line string under the raw leftmost-indexOf selection, so the rest
 * of the file was skipped as string-interior and a lawful pack was false-refused
 * "unterminated multi-line string" at EOF (witnessed A11 falsifier 2026-12-13,
 * OPERATION 0xDEC25 wave 1) — the mirrored skip window also hid a following
 * `[pack.ghost]` header from the allowed-keys lock until a later same-delimiter
 * line restored the outside state (false ADMIT window over malformed TOML).
 * Scanning respects single-line string contexts first: a quote that does not
 * begin a triple run opens a single-line string whose interior (escapes
 * included) is skipped before any triple-quote can be selected as an opener.
 */
function leftmostMultilineDelim(code: string): string | null {
  let i = 0;
  while (i < code.length) {
    const ch = code[i]!;
    if (ch === '"') {
      if (code.startsWith('"""', i)) return '"""';
      i += 1;
      while (i < code.length) {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (code[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "'") {
      if (code.startsWith("'''", i)) return "'''";
      i += 1;
      while (i < code.length) {
        if (code[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return null;
}

/**
 * Per-line TOML multi-line-string (""" / ''') state for line-scanned
 * predicates. String literal content is DATA, not code: a doc string containing
 * `packs = …` or `[packs]` declares no table and no key, so line scans must
 * skip string interiors. Returns the code prefix to scan (empty when the line
 * is string-interior or a bare delimiter) and the new threaded state.
 * Comment stripping is OUTSIDE-only: in TOML, `#` inside a multi-line string
 * is DATA, so stripping there deletes real closing delimiters and desyncs
 * scanner delimiter-parity from the true parse — the scanner stays "inString"
 * past the real close, a real `[packs]` header / forbidden key is skipped as
 * string-interior, and a later string re-syncs the scanner to end OUTSIDE at
 * EOF: a valid-TOML consumer file with [packs] scored 0 ALIVE (witnessed A11
 * falsifier 2026-12-13, OPERATION 0xDEC25 wave 1; tomllib verified the
 * fixture). Outside a string, `#` starts a comment and stripping still happens
 * BEFORE delimiter selection, so a `# """` comment can never flip string
 * state. Callers fail closed when the file ends still inString (unterminated
 * string = malformed TOML that cannot be proven lawful).
 *
 * Delimiter law (witnessed A11 audit 2026-12-13, OPERATION 0xDEC25 wave 1):
 * only the delimiter that OPENED the string can close it — `'''` inside a
 * `"""` string is DATA (and vice versa). The legacy any-triple regex count
 * (`"""|'''`) mis-toggled state on mixed content: a legit pack.toml
 * `description = """\ntext with ''' inside\n"""` flipped the scanner
 * out-of-string on the `'''` line and back in on the real `"""` closer, so the
 * following `version = "0.1.0"` was skipped as string-interior and the pack was
 * false-refused "missing required key version"; the mirrored ggen.toml form
 * left the FM-CONFIG-101 scan out-of-string with the real `[packs]` header
 * skipped (silent bypass on malformed TOML). Outside a string the LEFTMOST
 * triple run is the opener and only that delimiter's parity decides the
 * toggle: `a = """x'''y"""` closes on the line (two `"""` runs, interior
 * `'''` is data) where the legacy count read three runs and stayed wrongly
 * in-string.
 *
 * Failed edges recorded, not chased: `\"""`-style escape runs inside a
 * multi-line basic string are counted as raw `"""` substrings (real TOML
 * lexes the escape, scanner counts the run) — an off-by-one parity on
 * escape-adjacent closers is possible; bracket-obfuscation of delimiters
 * does not exist in TOML, so the raw-run class is the only residual.
 */
export function tomlCodeLine(
  line: string,
  state: TomlStringState
): { code: string; state: TomlStringState } {
  // OUTSIDE-only comment stripping (witnessed A11 falsifier 2026-12-13,
  // OPERATION 0xDEC25 wave 1): inString lines count delimiters on the RAW
  // text — `#` is data inside a multi-line string, and stripping it deleted a
  // real closing `"""` (scanner stayed inString past the true close, hiding a
  // real `[packs]` header / forbidden [pack] key, then re-synced via a later
  // string to end OUTSIDE at EOF → FM-CONFIG-101 verdict 0 ALIVE on valid
  // TOML). Outside, `#` starts a comment and must be stripped before
  // delimiter selection so `# """` in a comment never opens a phantom string.
  const code = state.inString ? line : stripTomlHeaderComment(line);
  if (state.inString) {
    const closes = tomlCountDelims(code, state.delim!) % 2 === 1;
    return { code: "", state: closes ? TOML_STRING_OUTSIDE : state };
  }
  // Delimiter selection is single-line-string-aware (leftmostMultilineDelim):
  // a `'''` inside a `"…"` value is DATA, never a multi-line opener. The
  // chosen opener's parity over the whole line still decides the toggle
  // (same-line open+close leaves state OUTSIDE — delimiter law above).
  const delim = leftmostMultilineDelim(code);
  if (delim === null) return { code, state };
  const at = code.indexOf(delim);
  const open = tomlCountDelims(code, delim) % 2 === 1;
  return {
    code: code.slice(0, at),
    state: open ? { inString: true, delim } : TOML_STRING_OUTSIDE
  };
}

export function validatePackTomlMinimal(text: string): { ok: boolean; detail: string } {
  // Minimal TOML parse for [pack] keys only — refuse unknown keys in that table.
  const lines = text.split(/\r?\n/);
  let inPack = false;
  let inPackRoot = false;
  // Table-redefinition lock (witnessed A11 audit 2026-12-14, OPERATION 0xDEC25
  // wave 1): TOML forbids redefining a table — `[pack] name=…` … `[pack]
  // version=…` is invalid TOML (tomllib: "Cannot declare ('pack',) twice"),
  // but the union-scan merged both blocks and scored ok:true, stamping
  // qualification on a subject the owning TOML parser cannot parse. Repeated
  // [[pack]] array-of-tables IS valid TOML (tomllib-verified), and the
  // plain/array mix is invalid in both directions — tracked as two flags:
  // a plain [pack] after anything, and an array [[pack]] after a plain, refuse.
  // Valid [[pack]] arrays carry the required keys PER ELEMENT (witnessed A11
  // falsifier 2026-12-15: the union-scan let `[[pack]] name=…` + `[[pack]]
  // version=…` score ok:true although no element carries both) — see the
  // boundary check in the array branch below. Sub-table [pack.*] redefinitions
  // stay outside this lock: their keys are
  // already inside the allowed-set scan, and the required-key gate reads only
  // the root table.
  let packTableDefined = false;
  let packArrayDefined = false;
  // General active-table path (null = top level, before any header): a top-level
  // dotted/inline key whose first segment is `pack` implicitly declares the pack
  // table in real TOML, so it must never ride the not-inPack skip.
  let activeHeader: string | null = null;
  let strState: TomlStringState = TOML_STRING_OUTSIDE;
  const allowed = new Set(["name", "version", "description"]);
  const found = new Set<string>();
  for (const raw of lines) {
    // Multi-line string interiors are value DATA, not keys (tomlCodeLine):
    // `description = """` legally spans lines and its continuation lines must
    // not read as unparseable keys. Unterminated string at EOF = malformed
    // TOML that cannot be proven allowlisted → fail closed.
    const wasInString = strState.inString;
    const sl = tomlCodeLine(raw, strState);
    strState = sl.state;
    // sl.code is already comment-stripped quote-aware (tomlCodeLine →
    // stripTomlHeaderComment); a second naive `#.*$` strip cut quoted `#`s and
    // destroyed headers like `["pack.#hidden"]`, whose keys then escaped the
    // [pack.*] allowed-keys lock (witnessed A11 falsifier 2026-12-13,
    // OPERATION 0xDEC25 wave 1: `[pack] name/version` + `["pack.#hidden"]
    // evil = "true"` scored ok:true — a forbidden key slipped the minimal
    // schema through a legal TOML table name containing `#`).
    const line = (wasInString ? "" : sl.code).trim();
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
      if (path === "pack") {
        const isArray = line.startsWith("[[");
        if (isArray) {
          if (packTableDefined) {
            return {
              ok: false,
              detail: "pack.toml redefines table [pack] (plain after array-of-tables is invalid TOML; cannot prove allowlisted keys)"
            };
          }
          // Required keys are PER-ELEMENT (witnessed A11 falsifier 2026-12-15,
          // OPERATION 0xDEC25 wave 1): the union-scan accumulated `found`
          // across [[pack]] elements, so `[[pack]] name=…` + `[[pack]]
          // version=…` — valid TOML (tomllib: two array elements) whose owning
          // parse yields NO element carrying both required keys — scored
          // ok:true, the array/array survivor of the same union-merge class
          // the plain/plain redefinition lock above refuses. Opening element
          // N+1 closes element N: it must already satisfy the required-key
          // gate on its own; the EOF check below covers the last element.
          if (packArrayDefined) {
            for (const req of ["name", "version"]) {
              if (!found.has(req)) {
                return {
                  ok: false,
                  detail: `pack.toml [[pack]] element missing required key "${req}" (required keys cannot union across array elements)`
                };
              }
            }
          }
          packArrayDefined = true;
          found.clear();
        } else {
          if (packTableDefined || packArrayDefined) {
            return {
              ok: false,
              detail: "pack.toml redefines table [pack] (invalid TOML; cannot prove allowlisted keys)"
            };
          }
          packTableDefined = true;
        }
      }
      inPack = path === "pack" || path.startsWith("pack.");
      inPackRoot = path === "pack";
      activeHeader = path;
      continue;
    }
    if (!inPack) {
      // Top-level pack-table declaration outside the minimal schema (witnessed
      // A11 probe 2026-12-15, OPERATION 0xDEC25 wave 1): `pack.evil = "true"` /
      // `pack = { evil = true }` / `"pack".evil = "true"` BEFORE the [pack]
      // header implicitly declare the pack table — tomllib refuses the file
      // ("Cannot declare ('pack',) twice"), yet the not-inPack skip scored
      // ok:true and stamped qualification on a subject the owning TOML parser
      // cannot parse (the same union-merge class the [pack] redefinition lock
      // refuses for plain/plain and array/plain). The key side is matched on
      // the \uXXXX-decoded line (decodeTomlKeyEscapes — the 2026-12-14
      // escape-spelling class) in both bare and quoted forms; `package = "x"`
      // and dotted keys under a declared table ([tool] packs.local) stay
      // lawful, and a valid inline `pack = { name = …, version = … }` refuses
      // too — inline-table keys are outside the minimal schema's provable
      // form, same posture as the unparseable-key refusal inside [pack].
      if (activeHeader === null) {
        const decoded = decodeTomlKeyEscapes(line);
        if (/^(?:"pack"|'pack'|pack)\s*[.=]/.test(decoded)) {
          return {
            ok: false,
            detail: `pack.toml top-level key implicitly declares the [pack] table (invalid TOML with the [pack] header / inline-table keys are outside the minimal schema): "${line.slice(0, 80)}"`
          };
        }
      }
      continue;
    }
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
  if (strState.inString) {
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
