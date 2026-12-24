// Launcher-level OCEL 2.0 tap for the zcode runtime (residue: UNSUPPORTED generator-capability, see
// HANDWRITTEN.md). It consumes the runtime's own output -- `-p`/`--prompt`/`--print`
// `--output-format stream-json` lines or `app-server` notifications -- and feeds them to the
// ontology-generated tap in ./generated/ocel.ts.
// Nothing here knows an event type: mapping, hashing and receipts come from the generated modules.
// Gated by ZCODE_OCEL=1; output directory ZCODE_OCEL_DIR (default ~/.zcode/ocel).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

import { Tap, verifyChain, type OcelDoc } from "./generated/ocel.ts";
import { appendOutcome, appendPending, seal, unpaired, verify, type Chain, type Entry } from "./generated/receipt.ts";
import {
  containsUnredactedSecretsOrPii,
  createComplianceRedactor,
  pseudonymizeActor,
  redactComplianceData,
  redactComplianceText,
  type ComplianceRedactor,
  type RedactComplianceOptions
} from "./compliance/redactor.ts";

export const STREAM_SOURCE = "zcode_stream";
export const APP_SERVER_SOURCE = "zcode_app_server";
/** gall-work orchestrator lifecycle events (ALOOP vocabulary, ontology Source-GallWorkHook). */
export const GALL_WORK_SOURCE = "gall_work";

export function ocelEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.ZCODE_OCEL === "1";
}

export function ocelDirectory(env: NodeJS.ProcessEnv): string {
  return env.ZCODE_OCEL_DIR?.trim() || join(homedir(), ".zcode", "ocel");
}

/**
 * Headless prompt flags that can emit a tappable stream-json wire.
 * Includes Claude Code `--print` and the native `--prompt`/`-p` forms:
 * `normalizeClaudeAgentArgs` rewrites `--print <prompt>` → `--prompt <prompt>`
 * before `startOcelTap` runs, so recognizing only `--print`/`-p` silently
 * disabled Art.12 logging for the common agent headless path.
 */
export function isHeadlessPromptArg(arg: string): boolean {
  return (
    arg === "-p"
    || arg === "--print"
    || arg === "--prompt"
    || arg.startsWith("--prompt=")
    || (arg.startsWith("-p") && arg.length > 2)
  );
}

/** True when argv is a headless single-prompt invocation (native or Claude-parity form). */
export function isHeadlessPromptArgs(args: readonly string[]): boolean {
  for (const a of args) {
    if (a === "--") break;
    if (isHeadlessPromptArg(a)) return true;
  }
  return false;
}

/** Which source (if any) the given runtime arguments produce events for. */
export function ocelSourceForArgs(args: readonly string[]): string | undefined {
  if (args[0] === "app-server") return APP_SERVER_SOURCE;
  // Claude-parity rewrites `--print <prompt>` → `--prompt <prompt>` before runRuntime;
  // accept every headless prompt form so ZCODE_OCEL=1 cannot silently drop the tap.
  const headless = isHeadlessPromptArgs(args);
  const idx = args.findIndex((a) => a === "--output-format" || a.startsWith("--output-format="));
  if (idx < 0) return undefined;
  const value = args[idx].includes("=") ? args[idx].split("=")[1] : args[idx + 1];
  return headless && value === "stream-json" ? STREAM_SOURCE : undefined;
}

// gall-work binds its construct turn to the leased subject and work order:
// the orchestrator exports XAAS_WORKER=1 plus the identity variables, and
// receipts sealed for that turn carry the exact subject/lease identity
// (ZCODE-26922-06). No identity is fabricated: a field is bound only when
// its variable is present and, for subject_sha, only when the lease cwd
// resolves an exact git head.
export interface LeaseIdentity {
  subjectCwd?: string;
  workOrderIri?: string;
  epochId?: string;
  baseSha?: string;
  /** Replay binding (dispatch identity + contract digest); carried as-is when present. */
  replayBinding?: Record<string, unknown>;
}

const gitShaPattern = /^[0-9a-f]{40}$/u;

export function leaseIdentityFromEnv(env: NodeJS.ProcessEnv): LeaseIdentity {
  if (env.XAAS_WORKER !== "1") return {};
  const trim = (value: string | undefined): string | undefined => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  };
  return {
    subjectCwd: trim(env.XAAS_LEASE_CWD),
    workOrderIri: trim(env.XAAS_WORK_ORDER_IRI),
    epochId: trim(env.XAAS_EPOCH_ID),
    baseSha: trim(env.XAAS_BASE_SHA),
    replayBinding: parseReplayBinding(env.XAAS_REPLAY_BINDING)
  };
}

const defaultLeaseRedactOptions: RedactComplianceOptions = { redactPii: true };

/**
 * Redact-or-refuse lease identity fields before OCEL bind / receipt write.
 * `subjectCwd` is kept for git HEAD resolution only (never written to disk).
 * A field that still trips `containsUnredactedSecretsOrPii` after redaction is
 * dropped (refused) rather than bound — capability-snapshot fail-closed parity.
 */
export function sanitizeLeaseIdentity(
  identity: LeaseIdentity,
  options: RedactComplianceOptions = defaultLeaseRedactOptions
): LeaseIdentity {
  const scrub = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    const redacted = redactComplianceText(value, options);
    if (!redacted || containsUnredactedSecretsOrPii(redacted, options)) return undefined;
    return redacted;
  };
  const out: LeaseIdentity = {};
  if (identity.subjectCwd) out.subjectCwd = identity.subjectCwd;
  const workOrderIri = scrub(identity.workOrderIri);
  if (workOrderIri) out.workOrderIri = workOrderIri;
  const epochId = scrub(identity.epochId);
  if (epochId) out.epochId = epochId;
  const baseSha = scrub(identity.baseSha);
  if (baseSha && gitShaPattern.test(baseSha)) out.baseSha = baseSha;
  if (identity.replayBinding) {
    const replayBinding = redactComplianceData(identity.replayBinding, options) as Record<
      string,
      unknown
    >;
    if (!containsUnredactedSecretsOrPii(JSON.stringify(replayBinding), options)) {
      out.replayBinding = replayBinding;
    }
  }
  return out;
}

/**
 * Fail-closed disk gate (CAPABILITY_SNAPSHOT `assert_no_secrets` parity): if the
 * sealed OCEL still carries unredacted secrets/PII, refuse the secret husk and
 * return a schema-only empty stub. Callers mark standing blocked when
 * `redactionOk` is false.
 */
export function prepareOcelDiskWrite(
  doc: OcelDoc,
  options: RedactComplianceOptions = defaultLeaseRedactOptions
): { diskDoc: OcelDoc; ocelText: string; redactionOk: boolean } {
  const ocelText = JSON.stringify(doc);
  if (!containsUnredactedSecretsOrPii(ocelText, options)) {
    return { diskDoc: doc, ocelText, redactionOk: true };
  }
  // Refuse secret husk: keep type declarations, drop events/objects that leaked.
  const diskDoc: OcelDoc = { ...doc, events: [], objects: [] };
  const stubText = JSON.stringify(diskDoc);
  if (containsUnredactedSecretsOrPii(stubText, options)) {
    throw new Error("REDACTION_FAILURE: refusing to write OCEL with unredacted secrets or PII");
  }
  return { diskDoc, ocelText: stubText, redactionOk: false };
}

/**
 * Scrub lease-identity string values through the compliance redactor before
 * E2O bind / receipt write. Lease identity is re-injected *after* ingest
 * redaction; without this pass, JWT/URL/Bearer/PEM shapes in work_order_iri /
 * epoch / base_sha / subject would bypass the hash-chain gate
 * (lie → implementation, 2026-11-21).
 */
export function redactLeaseIdentityFields(fields: Record<string, string>): Record<string, string> {
  const scrubbed = redactComplianceData(fields, { redactPii: false }) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(scrubbed)) {
    if (typeof value === "string" && value.length > 0) out[key] = value;
  }
  return out;
}

/**
 * Scrub a single lease-identity string; undefined when empty after redaction,
 * when credential/PII survivors remain, OR when redaction had to rewrite the
 * value at all (strict redact-or-refuse). A rewritten REDACTED husk is a
 * manufactured value, not a witnessed identity: two distinct hostile inputs
 * collapse to the same husk, so binding it as a join key fabricates a join
 * (A13 audit 0xDEC25 — core manifest fields now obey the same law
 * `joinSessionId` already declared for session ids).
 */
export function sanitizeLeaseIdentityString(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const scrubbed = redactLeaseIdentityFields({ value: trimmed }).value;
  if (!scrubbed || scrubbed.length === 0) return undefined;
  // Fail-closed: survivors after scrub refuse the field rather than bind raw.
  if (containsUnredactedSecretsOrPii(scrubbed, { redactPii: false })) return undefined;
  // Fail-closed: a rewritten value is not an identity — drop the husk.
  if (scrubbed !== trimmed) return undefined;
  return scrubbed;
}

/**
 * Join-sidecar session id: undefined unless the id was clean from the start.
 * A value that redaction had to rewrite (B4 credential-bearing-URL class) is
 * not a session identity, so its REDACTED husk never becomes a join key
 * (A13 audit 0xDEC25).
 */
function joinSessionId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const scrubbed = sanitizeLeaseIdentityString(trimmed);
  return scrubbed !== undefined && scrubbed === trimmed ? scrubbed : undefined;
}

/** True when sealed OCEL text or planned receipt fields still carry secrets/PII. */
export function isSecretfulOcelSeal(ocelText: string, receiptFields: unknown = {}): boolean {
  const opts = { redactPii: true } as const;
  if (containsUnredactedSecretsOrPii(ocelText, opts)) return true;
  return containsUnredactedSecretsOrPii(JSON.stringify(receiptFields), opts);
}

/** Redact-or-refuse lease identity strings; cwd kept for git only; replay scrubbed. */
export function scrubLeaseIdentity(identity: LeaseIdentity): LeaseIdentity {
  return sanitizeLeaseIdentity(identity, defaultLeaseRedactOptions);
}

/**
 * Namespaced OCEL object ids for lease identity (Explore 21cd2acc).
 * work_order uses the sjira IRI verbatim; epoch/subject/base keep disjoint
 * namespaces so a raw SHA never collides across object types.
 * Values pass through `redactLeaseIdentityFields` before bind.
 */
export function leaseIdentityObjectIds(
  identity: LeaseIdentity,
  subjectSha?: string
): Record<string, string> {
  const safe = scrubLeaseIdentity(identity);
  const out: Record<string, string> = {};
  if (safe.workOrderIri) out.work_order_iri = safe.workOrderIri;
  if (safe.epochId) out.epoch = `epoch:${safe.epochId}`;
  const rawSha = subjectSha ?? subjectHead(identity.subjectCwd);
  if (rawSha && gitShaPattern.test(rawSha)) out.subject = `subj:${rawSha}`;
  if (safe.baseSha && gitShaPattern.test(safe.baseSha)) out.base = `base:${safe.baseSha}`;
  return out;
}

/** Merge lease-identity object id fields into a raw OCEL ingest record (identity wins). */
export function bindLeaseIdentityObjects(
  record: unknown,
  identity: LeaseIdentity,
  subjectSha?: string
): unknown {
  if (record === null || typeof record !== "object") return record;
  const facts = leaseIdentityObjectIds(identity, subjectSha);
  if (Object.keys(facts).length === 0) return record;
  const base = record as Record<string, unknown>;
  // App-server notifications carry identity under params.* (Rel-App paths when present).
  if (base.params !== null && typeof base.params === "object" && !Array.isArray(base.params)) {
    return {
      ...base,
      ...facts,
      params: { ...(base.params as Record<string, unknown>), ...facts }
    };
  }
  return { ...base, ...facts };
}

type OcelObject = {
  id: string;
  type: string;
  attributes: unknown[];
  relationships: unknown[];
};

type O2OEdge = { objectId: string; qualifier: string };

type ObjectAttr = { name: string; value: string; time: string };

/** Ensure an object exists with the given type; returns the mutable slot. */
function ensureObject(objects: OcelObject[], id: string, type: string): OcelObject {
  let obj = objects.find((o) => o.id === id);
  if (!obj) {
    obj = { id, type, attributes: [], relationships: [] };
    objects.push(obj);
  } else if (obj.type !== type) {
    // Prefer the first declared type; identity join must not retype session→work_order.
  } else if (!Array.isArray(obj.relationships)) {
    obj.relationships = [];
  }
  if (!Array.isArray(obj.attributes)) obj.attributes = [];
  if (!Array.isArray(obj.relationships)) obj.relationships = [];
  return obj;
}

function pushO2O(obj: OcelObject, qualifier: string, objectId: string): void {
  const rels = obj.relationships as O2OEdge[];
  if (rels.some((r) => r.qualifier === qualifier && r.objectId === objectId)) return;
  rels.push({ objectId, qualifier });
}

function pushAttr(obj: OcelObject, name: string, value: string, time: string): void {
  const attrs = obj.attributes as ObjectAttr[];
  if (attrs.some((a) => a && a.name === name)) return;
  attrs.push({ name, value, time });
}

/**
 * Post-seal O2O + object-attribute closure for lease identity.
 * The generated Tap.toOcel() leaves object.relationships / attributes empty
 * (PI pack projects E2O only). This residue binds work_order ↔ epoch ↔
 * subject ↔ base (and lease/session when present) *within one log* without
 * rewriting event pi_hash (object graph is outside the event chain).
 * File-level stream↔gall correlation is the dual-log join sidecar
 * (`buildDualLogJoinManifest` / `writeDualLogJoinManifest`) — not this graph.
 */
export function closeLeaseIdentityGraph(
  doc: OcelDoc,
  identity: LeaseIdentity,
  subjectSha?: string,
  time = new Date().toISOString()
): OcelDoc {
  const safe = scrubLeaseIdentity(identity);
  const facts = leaseIdentityObjectIds(safe, subjectSha);
  if (Object.keys(facts).length === 0) return doc;

  const objects: OcelObject[] = doc.objects.map((o) => ({
    id: o.id,
    type: o.type,
    attributes: Array.isArray(o.attributes) ? [...o.attributes] : [],
    relationships: Array.isArray(o.relationships) ? [...o.relationships] : []
  }));

  const workOrderId = facts.work_order_iri;
  const epochId = facts.epoch;
  const subjectId = facts.subject;
  const baseId = facts.base;

  if (workOrderId) {
    const wo = ensureObject(objects, workOrderId, "work_order");
    pushAttr(wo, "work_order_iri", workOrderId, time);
    if (safe.epochId) pushAttr(wo, "epoch_id", safe.epochId, time);
  }
  if (epochId && safe.epochId) {
    const ep = ensureObject(objects, epochId, "epoch");
    pushAttr(ep, "epoch_id", safe.epochId, time);
  }
  if (subjectId) {
    const rawSha = subjectSha ?? subjectHead(identity.subjectCwd);
    const sha = rawSha
      ? redactLeaseIdentityFields({ subject_sha: rawSha }).subject_sha ?? "REDACTED"
      : undefined;
    const sub = ensureObject(objects, subjectId, "subject");
    if (sha) pushAttr(sub, "subject_sha", sha, time);
  }
  if (baseId && safe.baseSha) {
    const base = ensureObject(objects, baseId, "base");
    pushAttr(base, "base_sha", safe.baseSha, time);
  }

  // O2O: distinct identity objects linked — never collapse epoch into work_order.
  if (workOrderId && epochId) {
    pushO2O(ensureObject(objects, workOrderId, "work_order"), "of_epoch", epochId);
    pushO2O(ensureObject(objects, epochId, "epoch"), "for_work_order", workOrderId);
  }
  if (workOrderId && subjectId) {
    pushO2O(ensureObject(objects, workOrderId, "work_order"), "of_subject", subjectId);
    pushO2O(ensureObject(objects, subjectId, "subject"), "for_work_order", workOrderId);
  }
  if (subjectId && baseId) {
    pushO2O(ensureObject(objects, subjectId, "subject"), "at_base", baseId);
    pushO2O(ensureObject(objects, baseId, "base"), "of_subject", subjectId);
  }
  if (epochId && subjectId) {
    pushO2O(ensureObject(objects, epochId, "epoch"), "of_subject", subjectId);
  }

  // Lease objects already present from gall E2O (lease token id) join the graph.
  for (const lease of objects.filter((o) => o.type === "lease")) {
    if (workOrderId) pushO2O(lease, "for_work_order", workOrderId);
    if (epochId) pushO2O(lease, "of_epoch", epochId);
    if (subjectId) pushO2O(lease, "of_subject", subjectId);
    if (baseId) pushO2O(lease, "at_base", baseId);
  }

  // Session objects from stream join to the work order (dual-log case key).
  if (workOrderId) {
    for (const session of objects.filter((o) => o.type === "session")) {
      pushO2O(session, "for_work_order", workOrderId);
      if (epochId) pushO2O(session, "of_epoch", epochId);
    }
  }

  // Close objectType.attributes for names observed on objects.
  const observed = new Map<string, Set<string>>();
  for (const o of objects) {
    let set = observed.get(o.type);
    if (!set) {
      set = new Set();
      observed.set(o.type, set);
    }
    for (const a of o.attributes) {
      if (a && typeof a === "object" && typeof (a as { name?: unknown }).name === "string") {
        set.add((a as { name: string }).name);
      }
    }
  }
  const objectTypes = doc.objectTypes.map((t) => {
    const names = observed.get(t.name);
    if (!names || names.size === 0) return t;
    const prior = Array.isArray(t.attributes) ? t.attributes : [];
    const existing = new Set<string>();
    const merged: { name: string; type: string }[] = [];
    for (const a of prior) {
      if (a && typeof a === "object" && typeof (a as { name?: unknown }).name === "string") {
        const name = (a as { name: string }).name;
        if (existing.has(name)) continue;
        existing.add(name);
        merged.push({
          name,
          type: typeof (a as { type?: unknown }).type === "string" ? (a as { type: string }).type : "string"
        });
      }
    }
    for (const name of [...names].sort()) {
      if (existing.has(name)) continue;
      merged.push({ name, type: "string" });
    }
    return { name: t.name, attributes: merged };
  });

  return { ...doc, objectTypes, objects };
}

/** XAAS_REPLAY_BINDING carries a JSON object; anything else binds nothing. */
function parseReplayBinding(value: string | undefined): Record<string, unknown> | undefined {
  if (!value?.trim()) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

/** Exact head of the leased subject at seal time; undefined when unresolvable. */
export function subjectHead(cwd: string | undefined): string | undefined {
  if (!cwd) return undefined;
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return gitShaPattern.test(head) ? head : undefined;
  } catch {
    return undefined;
  }
}

/** The runtime stamps epoch milliseconds; OCEL 2.0 wants ISO 8601. Applied to a shallow copy. */
export function normalizeRecord(record: unknown): unknown {
  if (record === null || typeof record !== "object") return record;
  const r = record as Record<string, unknown>;
  const fix = (o: Record<string, unknown>): Record<string, unknown> =>
    typeof o.timestamp === "number" ? { ...o, timestamp: new Date(o.timestamp).toISOString() } : o;
  const top = fix(r);
  if (top.params !== null && typeof top.params === "object") {
    return { ...top, params: fix(top.params as Record<string, unknown>) };
  }
  return top;
}

export type OcelResult = {
  sessionId: string;
  ocelPath: string;
  receiptPath: string;
  events: number;
  head: string;
  /** True when finish refused to write secretful OCEL (blocked standing receipt only). */
  redactionRefused?: boolean;
};

/** Schema id for the stream↔gall dual-log join sidecar (no merge/rehash). */
export const DUAL_LOG_JOIN_SCHEMA = "zcode.dual-log-join/1" as const;

/**
 * Minimal seal-time index linking the two OCEL files that share a lease
 * identity. Lease objects may appear in both logs; this sidecar is the
 * durable join key (basenames under ZCODE_OCEL_DIR).
 */
export interface DualLogJoinManifest {
  schema: typeof DUAL_LOG_JOIN_SCHEMA;
  stream_ocel: string;
  gall_ocel: string;
  work_order_iri: string;
  epoch_id: string;
  /** Optional E2O session object ids (namespaces only; no cross-file merge). */
  sessions?: {
    stream?: string;
    gall?: string;
  };
}

/** True when a join-sidecar path carries a `..` segment. The seal-time writer
 * confines names to basenames (sealDualLogJoinIfBothExist), so no legitimate
 * manifest ever contains one — a `..` on disk means a hand-crafted sidecar,
 * and readers must refuse it rather than resolve it (A13 audit 0xDEC25).
 * Absolute paths stay allowed by design (resolveDualLogJoinPaths). */
export function joinPathHasParentSegment(value: string): boolean {
  return value.split(/[\\/]/).some((segment) => segment === "..");
}

/** Path-safe join sidecar basename: the epoch id arrives from lease env
 * (XAAS_EPOCH_ID), so URL punctuation and traversal separators are scrubbed
 * before they can escape ZCODE_OCEL_DIR — same hostile class as
 * sanitizeSessionFileId, minus the unknown fallback (the join builders refuse
 * empty epoch ids already, keeping the name deterministic). Length obeys the
 * same law: past 180 cleaned chars the name suffixes a digest of the full
 * cleaned id, so an oversized epoch seals under a bounded basename instead of
 * crashing the write with ENAMETOOLONG, and two distinct long epochs sharing
 * a prefix never collapse onto one sidecar (A13 audit 0xDEC25). */
export function dualLogJoinBasename(epochId: string): string {
  const safe = epochId
    .replace(/[/\\?%*:|"<>#&=]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  if (safe.length <= 180) return `gall-work-${safe}.join.json`;
  const digest = createHash("sha256").update(safe, "utf8").digest("hex").slice(0, 12);
  return `gall-work-${safe.slice(0, 167)}-${digest}.join.json`;
}

/**
 * Build a dual-log join manifest when all four core fields are present.
 * Returns undefined rather than fabricating a partial join.
 */
export function buildDualLogJoinManifest(input: {
  streamOcel: string;
  gallOcel: string;
  workOrderIri: string;
  epochId: string;
  streamSession?: string;
  gallSession?: string;
}): DualLogJoinManifest | undefined {
  const stream_ocel = input.streamOcel.trim();
  const gall_ocel = input.gallOcel.trim();
  // Redact-or-refuse lease identity before the join sidecar hits disk.
  const work_order_iri = sanitizeLeaseIdentityString(input.workOrderIri) ?? "";
  const epoch_id = sanitizeLeaseIdentityString(input.epochId) ?? "";
  if (!stream_ocel || !gall_ocel || !work_order_iri || !epoch_id) return undefined;
  // Writers emit basenames only; a `..` segment is a traversal attempt, not a log name.
  if (joinPathHasParentSegment(stream_ocel) || joinPathHasParentSegment(gall_ocel)) return undefined;

  // Session ids are the B4 credential-bearing-URL class (same hostile family as
  // the sessionId→basename pre-fix): redact-or-refuse, and a field that NEEDED
  // redaction drops entirely. A credential-bearing id is not a session
  // identity — its REDACTED husk is a manufactured join key, not a witnessed
  // one — so only a field that was clean from the start survives (A13 audit
  // 0xDEC25).
  const streamSession = joinSessionId(input.streamSession);
  const gallSession = joinSessionId(input.gallSession);
  const sessions =
    streamSession || gallSession
      ? {
          ...(streamSession ? { stream: streamSession } : {}),
          ...(gallSession ? { gall: gallSession } : {})
        }
      : undefined;

  return {
    schema: DUAL_LOG_JOIN_SCHEMA,
    stream_ocel,
    gall_ocel,
    work_order_iri,
    epoch_id,
    ...(sessions && Object.keys(sessions).length > 0 ? { sessions } : {})
  };
}

/** Atomically write `<dir>/gall-work-<epoch>.join.json`; returns the path. */
export function writeDualLogJoinManifest(dir: string, manifest: DualLogJoinManifest): string {
  // Structural fail-closed seal gate parity: every other seal path in this file
  // (finish, prepareOcelDiskWrite, receipt write, sealSjiraOcel) refuses
  // unredacted secrets/PII before disk. The sidecar carries lease identity and
  // session ids, so a runtime-crafted manifest that bypassed the build gate
  // still cannot land a secret husk (A13 audit 0xDEC25).
  const text = JSON.stringify(manifest, null, 2);
  if (containsUnredactedSecretsOrPii(text, defaultLeaseRedactOptions)) {
    throw new Error("REFUSED:UNREDACTED_SECRETS_OR_PII");
  }
  mkdirSync(dir, { recursive: true });
  const path = join(dir, dualLogJoinBasename(manifest.epoch_id));
  atomicWrite(path, text);
  return path;
}

/**
 * Fail-closed parse of a dual-log join sidecar. Rejects wrong schema, missing
 * core fields, or non-object payloads — never invents a join.
 */
export function parseDualLogJoinManifest(raw: unknown): DualLogJoinManifest | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.schema !== DUAL_LOG_JOIN_SCHEMA) return undefined;
  // Fail-closed reader parity with the write gate (writeDualLogJoinManifest):
  // a hand-crafted sidecar whose lease fields carry unredacted secrets/PII
  // refuses at parse — readers never launder a secretful manifest back into
  // the process (A13 audit 0xDEC25).
  if (containsUnredactedSecretsOrPii(JSON.stringify(r), defaultLeaseRedactOptions)) return undefined;
  const stream_ocel = typeof r.stream_ocel === "string" ? r.stream_ocel.trim() : "";
  const gall_ocel = typeof r.gall_ocel === "string" ? r.gall_ocel.trim() : "";
  const work_order_iri = typeof r.work_order_iri === "string" ? r.work_order_iri.trim() : "";
  const epoch_id = typeof r.epoch_id === "string" ? r.epoch_id.trim() : "";
  if (!stream_ocel || !gall_ocel || !work_order_iri || !epoch_id) return undefined;
  // Fail-closed against hand-crafted sidecars: writers never emit `..`
  // segments, so a manifest carrying one is hostile log-injection, and
  // resolveDualLogJoinPaths consumers must never follow it.
  if (joinPathHasParentSegment(stream_ocel) || joinPathHasParentSegment(gall_ocel)) return undefined;
  // Reader parity with the builder's redact-or-refuse law: a lease field that
  // redaction had to rewrite is a manufactured husk, not a witnessed identity,
  // and no writer can emit one (buildDualLogJoinManifest refuses instead) —
  // so a husk on disk is hand-crafted and the manifest refuses rather than
  // launder a manufactured join key into consumers (A13 audit 0xDEC25).
  if (
    work_order_iri !== sanitizeLeaseIdentityString(work_order_iri)
    || epoch_id !== sanitizeLeaseIdentityString(epoch_id)
  ) {
    return undefined;
  }

  let sessions: DualLogJoinManifest["sessions"];
  if (r.sessions !== undefined) {
    if (r.sessions === null || typeof r.sessions !== "object" || Array.isArray(r.sessions)) return undefined;
    const s = r.sessions as Record<string, unknown>;
    const rawStream = typeof s.stream === "string" ? s.stream.trim() : undefined;
    const rawGall = typeof s.gall === "string" ? s.gall.trim() : undefined;
    if ((s.stream !== undefined && !rawStream) || (s.gall !== undefined && !rawGall)) return undefined;
    // Session ids obey the same clean-from-start law as the writer's
    // joinSessionId: a rewritten REDACTED husk drops per field (writer parity)
    // instead of binding a manufactured join key; a present-but-empty string
    // still refuses the whole manifest (also writer-impossible).
    const stream = rawStream !== undefined ? joinSessionId(rawStream) : undefined;
    const gall = rawGall !== undefined ? joinSessionId(rawGall) : undefined;
    if (stream || gall) {
      sessions = {
        ...(stream ? { stream } : {}),
        ...(gall ? { gall } : {})
      };
    }
  }

  return {
    schema: DUAL_LOG_JOIN_SCHEMA,
    stream_ocel,
    gall_ocel,
    work_order_iri,
    epoch_id,
    ...(sessions ? { sessions } : {})
  };
}

/** Read `<dir>/gall-work-<epoch>.join.json`; undefined when absent or invalid. */
export function readDualLogJoinManifest(dir: string, epochId: string): DualLogJoinManifest | undefined {
  const path = join(dir, dualLogJoinBasename(epochId));
  if (!existsSync(path)) return undefined;
  try {
    const manifest = parseDualLogJoinManifest(JSON.parse(readFileSync(path, "utf8")) as unknown);
    // Filename scrubbing collapses distinct epochs (`a/b` → `a_b`), so the
    // stored manifest must self-identify as the requested epoch — a mismatch
    // is a fabricated join lookup, not a witness (A13 audit 0xDEC25).
    if (!manifest || manifest.epoch_id !== sanitizeLeaseIdentityString(epochId)) return undefined;
    return manifest;
  } catch {
    return undefined;
  }
}

/** Resolve join basenames (or absolute paths) to absolute `.jsonocel` paths under `dir`.
 * Fail-closed at the resolution edge: `parseDualLogJoinManifest` already refuses `..`
 * segments on disk, but this function is exported and callable with a runtime-crafted
 * manifest that never passed the parse gate — refuse rather than resolve (A13 audit
 * 0xDEC25: the invariant holds at every reader, not only at the JSON parse). */
export function resolveDualLogJoinPaths(
  dir: string,
  manifest: DualLogJoinManifest
): { streamOcelPath: string; gallOcelPath: string } {
  if (joinPathHasParentSegment(manifest.stream_ocel) || joinPathHasParentSegment(manifest.gall_ocel)) {
    throw new Error("REFUSED:JOIN_PARENT_SEGMENT");
  }
  const resolve = (name: string): string => (isAbsolute(name) ? name : join(dir, name));
  return {
    streamOcelPath: resolve(manifest.stream_ocel),
    gallOcelPath: resolve(manifest.gall_ocel)
  };
}

/**
 * Seal-time dual-log join: write the sidecar only when both OCEL files exist
 * under `dir`. Returns the join path, or undefined when either log is absent
 * or identity fields are incomplete (no fabricated join).
 */
export function sealDualLogJoinIfBothExist(input: {
  dir: string;
  streamOcelPath: string;
  gallOcelPath: string;
  workOrderIri: string;
  epochId: string;
  streamSession?: string;
  gallSession?: string;
}): string | undefined {
  const stream_ocel = basename(input.streamOcelPath.trim());
  const gall_ocel = basename(input.gallOcelPath.trim());
  if (!stream_ocel || !gall_ocel) return undefined;
  if (!existsSync(join(input.dir, stream_ocel)) || !existsSync(join(input.dir, gall_ocel))) {
    return undefined;
  }
  const manifest = buildDualLogJoinManifest({
    streamOcel: stream_ocel,
    gallOcel: gall_ocel,
    workOrderIri: input.workOrderIri,
    epochId: input.epochId,
    streamSession: input.streamSession,
    gallSession: input.gallSession
  });
  if (!manifest) return undefined;
  return writeDualLogJoinManifest(input.dir, manifest);
}

/**
 * Disk receipt for a sealed OCEL tap. Two independent integrity witnesses —
 * never conflate them (pre-fix: `chain_intact` was ALOOP `verify(chain)`,
 * a false witness for OCEL `pi_hash`):
 *
 * - `chain_intact`: OCEL `verifyChain` (pi_hash) AND `event_count > 0`
 * - `receipt_chain_intact`: ALOOP receipt `verify(chain)` seal
 *
 * Seal standing is `"alive"` iff `chain_intact` (OCEL tripwire), else `"blocked"`.
 */
export interface OcelTapReceipt {
  session: string;
  source: string;
  ocel_file: string;
  ocel_file_sha256: string;
  event_count: number;
  head_hash: string;
  subject_sha?: string;
  work_order_iri?: string;
  epoch_id?: string;
  base_sha?: string;
  replay_binding?: Record<string, unknown>;
  /** OCEL pi_hash chain intact (verifyChain) with at least one event. */
  chain_intact: boolean;
  /** ALOOP receipt seal intact (verify(chain)); orthogonal to OCEL. */
  receipt_chain_intact: boolean;
  /**
   * True when finish refused to write a secretful `.jsonocel` (CAPABILITY_SNAPSHOT
   * fail-closed parity). Standing is blocked; no secretful husk is left behind.
   */
  redaction_refused?: boolean;
  unpaired: ReturnType<typeof unpaired>;
  chain: Chain;
}

const sha256 = (data: string): string => createHash("sha256").update(data, "utf8").digest("hex");

export function sessionOf(record: unknown): string | undefined {
  if (record === null || typeof record !== "object") return undefined;
  const r = record as Record<string, unknown>;
  const p = (r.params ?? {}) as Record<string, unknown>;
  const v = r.sessionId ?? p.sessionId;
  return typeof v === "string" ? v : undefined;
}

/** Path-safe session file id: redacted session strings may still carry URL
 * punctuation (`/`, `?`, `#`) that would escape the OCEL output directory.
 * B4 pre-fix: a secret-bearing URL sessionId was used verbatim as the
 * `<session>.jsonocel` basename before redaction ran. Truncation suffixes a
 * digest of the full cleaned id: a bare slice let two distinct long session
 * ids sharing a 180-char prefix collapse onto one basename and one
 * receipt.session, silently overwriting the first seal's witness (A13
 * falsifier 0xDEC25 — same collapse class as the join-sidecar epoch
 * self-identification, guarded at the write edge here). */
export function sanitizeSessionFileId(sessionId: string): string {
  const cleaned = sessionId
    .replace(/[/\\?%*:|"<>#&=]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  if (cleaned.length <= 180) return cleaned || `unknown-${Date.now()}`;
  const digest = createHash("sha256").update(cleaned, "utf8").digest("hex").slice(0, 12);
  return `${cleaned.slice(0, 167)}-${digest}`;
}

/** Replaces credential-shaped values with REDACTED before they enter the event
 * chain: hashes are computed on redacted content, so no chain ever commits a
 * secret (leak-prevention tripwire, 2026-09-23). Delegates to the canonical
 * compliance redactor with PII disabled so non-credential text stays byte-identical. */
export function redactSecrets(text: string): string {
  return redactComplianceText(text, { redactPii: false });
}

/**
 * Canonical ALOOP receipt chain subject binding session, OCEL head_hash,
 * ocel_file_sha256, and (when provided) the O2O object-graph digest.
 */
export function receiptChainSubject(
  sessionId: string,
  headHash: string,
  ocelFileSha256: string,
  objectsSha256?: string
): string {
  return objectsSha256
    ? `${sessionId}|head=${headHash}|file=${ocelFileSha256}|objects=${objectsSha256}`
    : `${sessionId}|head=${headHash}|file=${ocelFileSha256}`;
}

/**
 * Verify that the ALOOP receipt chain is cryptographically intact AND that its
 * sealed subject commits to `session`, `head_hash`, `ocel_file_sha256`, and
 * (when `ocelText` or `doc` is supplied) the actual `.jsonocel` digest and O2O
 * `doc.objects` digest. Tampering with O2O edges, `ocel_file_sha256`, or
 * `head_hash` breaks this binding.
 */
export function verifyOcelReceipt(
  receipt: Pick<OcelTapReceipt, "session" | "head_hash" | "ocel_file_sha256" | "chain">,
  ocelText?: string,
  doc?: Pick<OcelDoc, "objects">
): boolean {
  if (!verify(receipt.chain) || receipt.chain.length === 0) return false;
  if (ocelText !== undefined && sha256(ocelText) !== receipt.ocel_file_sha256) return false;
  let parsedDoc = doc;
  if (parsedDoc === undefined && ocelText !== undefined) {
    try {
      parsedDoc = JSON.parse(ocelText) as Pick<OcelDoc, "objects">;
    } catch {
      return false;
    }
  }
  const sealEntry = receipt.chain[receipt.chain.length - 1]!;
  if (parsedDoc !== undefined) {
    const objectsSha = sha256(JSON.stringify(parsedDoc.objects));
    const expected = receiptChainSubject(receipt.session, receipt.head_hash, receipt.ocel_file_sha256, objectsSha);
    return sealEntry.subject === expected;
  }
  // Without ocelText/doc the objects digest is unknowable, so the subject is
  // checked for canonical shape AND bound to the receipt's declared fields:
  // it must commit to a session id plus sha-256 head, file and objects
  // digests, and the committed head/file/session values must equal the
  // receipt's own fields — otherwise a tampered `head_hash` or
  // `ocel_file_sha256` would pass by re-deriving the parse position from the
  // tampered value (A13 audit 0xDEC25: the old prefix-slice check was vacuous
  // against receipt-field tampering). Empty/garbage objects suffixes still
  // refuse as malformed bindings.
  const bound = /^(.+)\|head=([0-9a-f]{64})\|file=([0-9a-f]{64})\|objects=([0-9a-f]{64})$/u.exec(
    sealEntry.subject
  );
  if (!bound) return false;
  return bound[1] === receipt.session
    && bound[2] === receipt.head_hash
    && bound[3] === receipt.ocel_file_sha256;
}

const ACTOR_KEY_RE = /^(?:actor|actor_?id|user|user_?id|username|author|owner|operator)$/i;

function pseudonymizeActors(value: unknown, salt: string, seen = new WeakSet<object>(), depth = 0): unknown {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (value instanceof Date || value instanceof RegExp) return value;
  if (depth >= 128 || seen.has(value)) return value;
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => pseudonymizeActors(item, salt, seen, depth + 1));
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, child]) => {
        if (ACTOR_KEY_RE.test(key) && typeof child === "string" && child.length > 0) {
          return [key, pseudonymizeActor(child, salt)];
        }
        return [key, pseudonymizeActors(child, salt, seen, depth + 1)];
      })
    );
  } finally {
    seen.delete(value);
  }
}

export interface OcelRecorderOptions extends RedactComplianceOptions {
  /** Optional non-empty salt for HMAC-SHA256 pseudonymization of actor/user identifiers. */
  actorSalt?: string;
}


/**
 * IEEE OCEL 2.0 attribute closure for sealed logs: every attribute name that appears
 * on an event must be declared on that event's eventType. The generated Tap.toOcel()
 * emits empty eventType.attributes[]; this post-step closes the gap without editing
 * src/generated/.
 */
export function closeEventTypeAttributes(doc: OcelDoc): OcelDoc {
  const observed = new Map<string, Set<string>>();
  for (const e of doc.events) {
    let set = observed.get(e.type);
    if (!set) {
      set = new Set();
      observed.set(e.type, set);
    }
    for (const a of e.attributes) set.add(a.name);
  }
  return {
    ...doc,
    eventTypes: doc.eventTypes.map((t) => {
      const names = observed.get(t.name);
      if (!names || names.size === 0) return t;
      const prior = Array.isArray(t.attributes) ? t.attributes : [];
      const existing = new Set<string>();
      const merged: { name: string; type: string }[] = [];
      for (const a of prior) {
        if (a && typeof a === "object" && typeof (a as { name?: unknown }).name === "string") {
          const name = (a as { name: string }).name;
          if (existing.has(name)) continue;
          existing.add(name);
          merged.push({
            name,
            type: typeof (a as { type?: unknown }).type === "string" ? (a as { type: string }).type : "string",
          });
        }
      }
      for (const name of [...names].sort()) {
        if (existing.has(name)) continue;
        merged.push({ name, type: "string" });
      }
      return { name: t.name, attributes: merged };
    }),
  };
}

export class OcelRecorder {
  private readonly tap: Tap;
  private readonly redactor: ComplianceRedactor;
  private sessionId: string | undefined;
  private carry = "";
  private closed = false;
  /** Subject HEAD resolved at recorder open — stable E2O object id for the turn. */
  private readonly subjectSha: string | undefined;

  constructor(
    readonly source: string,
    private readonly dir: string,
    private readonly identity: LeaseIdentity = {},
    private readonly redactionOptions: OcelRecorderOptions = {}
  ) {
    this.tap = new Tap(source);
    this.subjectSha = subjectHead(identity.subjectCwd);
    this.redactor = createComplianceRedactor(redactionOptions);
  }

  /** Feed raw stdout bytes; complete lines are parsed, the tail is carried to the next chunk. */
  write(chunk: string): void {
    this.carry += chunk;
    let nl: number;
    while ((nl = this.carry.indexOf("\n")) >= 0) {
      const line = this.carry.slice(0, nl);
      this.carry = this.carry.slice(nl + 1);
      this.feedLine(line);
    }
  }

  feedLine(line: string): void {
    if (this.closed || line.trim() === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return; // non-protocol output is not an event
    }
    this.feed(parsed);
  }

  feed(record: unknown): void {
    if (this.closed) return;
    // Redact BEFORE binding sessionId: a pre-redaction capture let secret-
    // bearing URL sessionIds reach receipt.session and the output basename
    // (B4 pre-fix, 2026-11-21). Route through compiled compliance redactor so
    // GDPR PII, JWTs, PEM keys (including truncated), env secrets, and
    // credential keys never enter the OCEL log or its SHA-256 pi_hash chain.
    const normalized = normalizeRecord(record);
    const prepared =
      this.redactionOptions.actorSalt !== undefined
        ? pseudonymizeActors(normalized, this.redactionOptions.actorSalt)
        : normalized;
    const redacted = this.redactor.redactData(prepared);
    const serializedRedacted = JSON.stringify(redacted);
    if (this.redactor.containsUnredacted(serializedRedacted)) {
      throw new Error("REDACTION_FAILURE: unredacted secrets or PII detected before OCEL ingest");
    }
    // Promote lease identity into OCEL objects via E2O paths declared in the
    // ontology (work_order_iri / epoch / subject / base) — not receipt-only.
    // Identity is scrubbed inside bind (leaseIdentityObjectIds); re-check after
    // bind so post-redact re-injection cannot bypass the ingest gate.
    const withIdentity = bindLeaseIdentityObjects(redacted, this.identity, this.subjectSha);
    if (this.redactor.containsUnredacted(JSON.stringify(withIdentity))) {
      throw new Error("REDACTION_FAILURE: unredacted secrets or PII in lease identity bind");
    }
    this.sessionId ??= sessionOf(withIdentity);
    if (this.tap.spec.kind === "stream-json") this.tap.ingest(JSON.stringify(withIdentity));
    else this.tap.ingest(withIdentity as object);
  }

  /** Seal the tap once, write <session>.jsonocel and <session>.receipt.json. */
  finish(): OcelResult {
    if (this.closed) throw new Error("recorder already finished");
    if (this.carry.trim() !== "") this.feedLine(this.carry);
    this.carry = "";
    this.closed = true;
    const sessionId = sanitizeSessionFileId(this.sessionId ?? `unknown-${Date.now()}`);
    const sealedAt = new Date().toISOString();
    const safeIdentity = scrubLeaseIdentity(this.identity);
    const sealedDoc = closeLeaseIdentityGraph(
      closeEventTypeAttributes(this.tap.toOcel()),
      safeIdentity,
      this.subjectSha,
      sealedAt
    );
    const head = this.tap.seal();
    // Fail-closed seal gate (CAPABILITY_SNAPSHOT assert_no_secrets parity): if
    // unredacted secrets/PII survive, refuse the secret husk and land a schema
    // stub with standing=blocked + redaction_refused.
    const sealedText = JSON.stringify(sealedDoc);
    const redactionOk =
      !containsUnredactedSecretsOrPii(sealedText, this.redactionOptions)
      && !this.redactor.containsUnredacted(sealedText);
    const prepared = redactionOk
      ? { diskDoc: sealedDoc, ocelText: sealedText, redactionOk: true as const }
      : prepareOcelDiskWrite(sealedDoc, this.redactionOptions);
    const finalDoc = prepared.diskDoc;
    const finalText = prepared.ocelText;
    const ocelFileSha256 = sha256(finalText);
    mkdirSync(this.dir, { recursive: true });
    const ocelPath = join(this.dir, `${sessionId}.jsonocel`);
    const receiptPath = join(this.dir, `${sessionId}.receipt.json`);

    // OCEL pi_hash integrity — the process-intelligence tripwire. Distinct
    // from the receipt ALOOP seal (`receipt_chain_intact`); never conflate
    // the two (skeptic: chain_intact was a false witness for pi_hash).
    const ocelIntact =
      redactionOk
      && verifyChain(sealedDoc as OcelDoc, this.tap.spec.hash) === null
      && sealedDoc.events.length > 0;
    const standing = ocelIntact ? "alive" : "blocked";
    const chainSubject = receiptChainSubject(
      sessionId,
      head,
      ocelFileSha256,
      sha256(JSON.stringify(finalDoc.objects))
    );
    const chain: Chain = [];
    appendPending(chain, `${sessionId}-e1`, chainSubject, "record-ocel");
    appendOutcome(chain, `${sessionId}-e2`, standing, chainSubject, "record-ocel");
    seal(chain, `${sessionId}-e3`, standing, chainSubject);
    const receiptIntact = verifyOcelReceipt(
      {
        session: sessionId,
        head_hash: head,
        ocel_file_sha256: ocelFileSha256,
        chain
      },
      finalText,
      finalDoc
    );
    // Subject witness binds the constructor-time HEAD — the same sha the OCEL
    // object graph carries — so a mid-session HEAD move cannot make the
    // receipt describe a subject the sealed log does not commit to.
    const receiptIdentity = redactLeaseIdentityFields({
      ...(this.identity.subjectCwd && this.subjectSha
        ? { subject_sha: this.subjectSha }
        : {}),
      ...(safeIdentity.workOrderIri ? { work_order_iri: safeIdentity.workOrderIri } : {}),
      ...(safeIdentity.epochId ? { epoch_id: safeIdentity.epochId } : {}),
      ...(safeIdentity.baseSha ? { base_sha: safeIdentity.baseSha } : {})
    });
    const receipt: OcelTapReceipt = {
      session: sessionId,
      source: this.source,
      ocel_file: `${sessionId}.jsonocel`,
      ocel_file_sha256: ocelFileSha256,
      event_count: finalDoc.events.length,
      head_hash: head,
      // Exact subject and lease identity (ZCODE-26922-06): bound only when
      // the run carries them — scrubbed through redact-or-refuse so post-redact
      // re-injection cannot land secrets next to the OCEL log.
      ...(receiptIdentity.subject_sha ? { subject_sha: receiptIdentity.subject_sha } : {}),
      ...(receiptIdentity.work_order_iri ? { work_order_iri: receiptIdentity.work_order_iri } : {}),
      ...(receiptIdentity.epoch_id ? { epoch_id: receiptIdentity.epoch_id } : {}),
      ...(receiptIdentity.base_sha ? { base_sha: receiptIdentity.base_sha } : {}),
      ...(safeIdentity.replayBinding ? { replay_binding: safeIdentity.replayBinding } : {}),
      chain_intact: ocelIntact,
      receipt_chain_intact: receiptIntact,
      ...(!redactionOk ? { redaction_refused: true } : {}),
      unpaired: unpaired(chain),
      chain
    };
    const receiptText = JSON.stringify(receipt, null, 2);
    if (
      containsUnredactedSecretsOrPii(finalText, this.redactionOptions)
      || this.redactor.containsUnredacted(finalText)
      || containsUnredactedSecretsOrPii(receiptText, this.redactionOptions)
      || this.redactor.containsUnredacted(receiptText)
    ) {
      // Absolute refuse: do not leave any secretful husk on disk.
      throw new Error("REFUSED:UNREDACTED_SECRETS_OR_PII");
    }
    atomicWrite(ocelPath, finalText);
    atomicWrite(receiptPath, receiptText);
    return {
      sessionId,
      ocelPath,
      receiptPath,
      events: finalDoc.events.length,
      head,
      ...(redactionOk ? {} : { redactionRefused: true })
    };
  }
}

function atomicWrite(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** One sjira work-order transition destined for the sealed cycle OCEL. */
export interface SjiraOcelTransition {
  workOrderId: string;
  outcome: string;
  standing: string;
  sha256Receipt: string;
  /** ISO 8601 event time; defaults to seal time when absent. */
  ts?: string;
}

/**
 * Hand-built OCEL 2.0 document for one sjira cycle (not ontology-generated; see
 * HANDWRITTEN.md). Objects: one `cycle`, one `work_order` per distinct id. Events:
 * one `sjira.transition` per transition with `subject` (work_order) and `in_cycle`
 * (cycle) relationships.
 */
export function buildSjiraOcelDoc(
  transitions: readonly SjiraOcelTransition[],
  cycleId = "cycle",
  sealedAt = new Date().toISOString()
): Record<string, unknown> {
  const cycleObjectId = `cycle:${cycleId}`;
  const woIds: string[] = [];
  for (const t of transitions) if (!woIds.includes(t.workOrderId)) woIds.push(t.workOrderId);
  const attrNames = ["outcome", "standing", "sha256Receipt"];
  return {
    objectTypes: [
      { name: "work_order", attributes: [] },
      { name: "cycle", attributes: [] }
    ],
    eventTypes: [
      { name: "sjira.transition", attributes: attrNames.map((name) => ({ name, type: "string" })) }
    ],
    objects: [
      { id: cycleObjectId, type: "cycle", attributes: [], relationships: [] },
      ...woIds.map((id) => ({ id, type: "work_order", attributes: [], relationships: [] }))
    ],
    events: transitions.map((t, i) => ({
      id: `${cycleId}-ev${i + 1}`,
      type: "sjira.transition",
      time: t.ts ?? sealedAt,
      attributes: [
        { name: "outcome", value: t.outcome },
        { name: "standing", value: t.standing },
        { name: "sha256Receipt", value: t.sha256Receipt }
      ],
      relationships: [
        { objectId: t.workOrderId, qualifier: "subject" },
        { objectId: cycleObjectId, qualifier: "in_cycle" }
      ]
    }))
  };
}

/**
 * Write `<dir>/sjira-<cycle>.jsonocel` atomically and return the sha256 of the exact
 * bytes written (the text is serialized once; the same string is hashed and written).
 */
export function sealSjiraOcel(
  dir: string,
  cycleId: string,
  transitions: readonly SjiraOcelTransition[]
): { path: string; sha256: string } {
  const text = JSON.stringify(buildSjiraOcelDoc(transitions, cycleId));
  // Fail-closed seal gate parity: every other seal path in this file (finish,
  // prepareOcelDiskWrite, receipt write) refuses unredacted secrets/PII before
  // disk. Transition values are ids/enums/digests today, but the gate makes the
  // invariant structural — an adversarial work-order id cannot leak through the
  // one seal path that skipped the assert (A13 audit 0xDEC25).
  if (containsUnredactedSecretsOrPii(text, defaultLeaseRedactOptions)) {
    throw new Error("REFUSED:UNREDACTED_SECRETS_OR_PII");
  }
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `sjira-${sanitizeSessionFileId(cycleId)}.jsonocel`);
  atomicWrite(path, text);
  return { path, sha256: sha256(text) };
}

/** ex4pm receipt.schema.json projection of a chain entry. */
export function toEx4pmReceipt(entry: Entry): Record<string, unknown> {
  return {
    phase: entry.phase,
    subject_hash: sha256(entry.subject),
    operation: entry.action,
    hash: entry.hash,
    parent_hash: entry.parent_hash,
    standing: entry.standing
  };
}

/** Launcher entry: a recorder when ZCODE_OCEL=1 and the arguments produce a tappable stream. */
export function startOcelTap(args: readonly string[], env: NodeJS.ProcessEnv): OcelRecorder | undefined {
  if (!ocelEnabled(env)) return undefined;
  const source = ocelSourceForArgs(args);
  return source ? new OcelRecorder(source, ocelDirectory(env), leaseIdentityFromEnv(env)) : undefined;
}

/**
 * When ZCODE_OCEL=1 but the invocation is not tappable, return a one-line stderr warning.
 * Record-keeping must not fail closed into silence (EU AI Act Art.12 analog).
 */
export function ocelUntappableWarning(args: readonly string[], env: NodeJS.ProcessEnv): string | undefined {
  if (!ocelEnabled(env) || ocelSourceForArgs(args)) return undefined;
  if (isHeadlessPromptArgs(args)) {
    return "OCEL: ZCODE_OCEL=1 but --output-format stream-json is missing; tap disabled (no .jsonocel)\n";
  }
  return "OCEL: ZCODE_OCEL=1 but invocation is not tappable (need app-server or headless + --output-format stream-json); tap disabled\n";
}
