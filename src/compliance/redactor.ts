import { createHmac } from "node:crypto";

export const DEFAULT_REDACT_ENV = [
  "API_KEY",
  "AUTHORIZATION",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY"
] as const;

export interface RedactComplianceOptions {
  /** Redact GDPR PII: emails, IPv4/IPv6, and /Users/<user>, /home/<user> path segments. Default: true. */
  redactPii?: boolean;
  /** Env var names (e.g. from [ocel].redact_env / [compliance].redact_env) whose values are scrubbed. Default: DEFAULT_REDACT_ENV. */
  redactEnv?: readonly string[];
  /** Process env map used to resolve redactEnv names. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Explicit raw secret values to scrub (e.g. caller-resolved envSecrets). */
  envSecrets?: readonly string[];
  /** Additional custom regex patterns whose matches are replaced with `replacement`. */
  extraPatterns?: readonly RegExp[];
  /** Replacement string. Default: "REDACTED". */
  replacement?: string;
}

// Credential-shaped object keys (case-insensitive).
// Avoids non-secret words like tokenizer, token_count, max_tokens, tokenBucket.
export const SECRET_KEY_RE =
  /^(?:(?:[a-z0-9_-]+[-_])?api[-_]?key|(?:access|refresh|auth|id|session|bearer|oauth|csrf|api)[-_]?token|refreshtoken|token|(?:[a-z0-9_-]+[-_])?secret|(?:[a-z0-9_-]+[-_])?secret[-_]?key|password|passwd|pwd|private[-_]?key|authorization|set[-_]?cookie|cookie)$/i;

const KEY_ALT =
  "(?:(?:[a-z0-9_-]+[-_])?api[-_]?key|(?:access|refresh|auth|id|session|bearer|oauth|csrf|api)[-_]?token|refreshtoken|token|(?:[a-z0-9_-]+[-_])?secret|(?:[a-z0-9_-]+[-_])?secret[-_]?key|password|passwd|pwd|private[-_]?key|authorization|set[-_]?cookie|cookie)";

// Separate quote-depth patterns prevent backslash-quote cross-matching and preserve "" empty values (`+` requires >=1 char).
const PLAIN_JSON_SECRET_RE = new RegExp(`((?<!\\\\)"${KEY_ALT}"\\s*:\\s*")((?:[^"\\\\]|\\\\.)+)(")`, "gi");
const ESC1_JSON_SECRET_RE = new RegExp(
  String.raw`(?<!\\)(\\"${KEY_ALT}\\"\s*:\s*\\")((?:[^"\\]|\\(?!"))+)(\\")`,
  "gi"
);
const ESC2_JSON_SECRET_RE = new RegExp(
  String.raw`(?<!\\)(\\\\\\"${KEY_ALT}\\\\\\"\s*:\s*\\\\\\")((?:[^"\\]|\\(?!(?:\\{0,2})"))+)(\\\\\\")`,
  "gi"
);

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g;
const PEM_TRUNCATED_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*/g;
const PEM_HEADER_ONLY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
// Middle segment {1,}: base64url payloads start '{' (ew/e30/eyJ…) — an
// empty-payload JWT ("e30", 3 chars) must not escape with its signature intact.
// Signature segment optional with lookahead end anchor: an RFC 7519 alg:none
// token ("header.payload.", empty signature) is a live bearer credential
// (classic alg-none acceptance) and must redact/detect like a signed JWT. A
// trailing \b cannot terminate the optional group at end-of-string (it needs a
// word char; "." is non-word), so the end anchor is (?![A-Za-z0-9_-]).
// RECORDED FAILED EDGE (A09 audit 2026-12-16, witnessed probe /tmp/a09-probe-1216.ts):
// the middle segment anchors on `e…` (base64url of a JSON-object payload, `eyJ…`),
// so an alg:none token with an ARRAY/number payload (`eyJhbGciOiJub25lIn0.WzEsMl0.`)
// is symmetrically missed by redact AND detect — detect==redact parity holds (the
// gate agrees; no vacuity, no false refusal). Object-payload alg:none stays caught
// (Suite 11). Widening the middle-segment charset is a conscious recall decision
// requiring a pin in test/compliance-redactor.test.ts, not a silent diff.
const JWT_RE = /\beyJ[A-Za-z0-9_-]{4,}\.e[A-Za-z0-9_-]{1,}(?:\.[A-Za-z0-9_-]{4,})?(?![A-Za-z0-9_-])/g;

const AUTH_SCHEME_RE = /(authorization\s*[:=]\s*["']?(?:bearer|basic|token|digest|apikey)\s+)([^\s"'\\]+)(["']?)/gi;
const BEARER_RE =
  /(Bearer\s+)((?=[^\s"'\\]{8,})[^\s"'\\]+|(?=[^\s"'\\]*[0-9_.\-+/=])[^\s"'\\]{3,})/gi;
// Separate quote-variant patterns eliminate the non-regular backreference (\2) from AUTH_RAW.
const AUTH_RAW_DOUBLE_RE =
  /(authorization\s*[:=]\s*")(?!(?:basic|token|digest|bearer|apikey)\s)([^\s"'\\]+)(")/gi;
const AUTH_RAW_SINGLE_RE =
  /(authorization\s*[:=]\s*')(?!(?:basic|token|digest|bearer|apikey)\s)([^\s"'\\]+)(')/gi;
const AUTH_RAW_BARE_RE =
  /(authorization\s*[:=]\s*)(?!["'])(?!(?:basic|token|digest|bearer|apikey)\s)([^\s"'\\]+)/gi;
// URL query params additionally treat bare session ids as credentials
// (session fixation/hijacking via referer/log leakage). Kept OUT of the shared
// KEY_ALT: `session_id` is a lawful correlation field (Art. 50 sidecar
// session_id) whose object-key form must survive redaction.
const URL_KEY_ALT = `(?:${KEY_ALT}|sess(?:ion)?[-_]?id)`;
const URL_SECRET_PARAM_RE = new RegExp(`([?&#](?:${URL_KEY_ALT})=)([^&#\\s"']+)`, "gi");
// RFC 3986 scheme://[user]:pass@host (covers non-HTTP schemes and empty-user URLs)
const URL_USERINFO_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:/?#\s@"']*:)([^@/?#\s"']+)(@)/g;
// RFC 3986 scheme://token@host (colon-less token-as-userinfo URLs)
const URL_USERINFO_TOKEN_RE = /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:/?#\s@"']+)(@)/g;
// TOML assignments (capability-snapshot parity): quoted `"..."` / `'...'` and bare
// unquoted `key = value` / `key=value` (no quotes). Omit bare `authorization` so
// header-shaped `authorization="Bearer …"` stays on AUTH_* (not whole-value wipe).
const TOML_KEY_ALT =
  "(?:(?:[a-z0-9_-]+[-_])?api[-_]?key|(?:access|refresh|auth|id|session|bearer|oauth|csrf|api)[-_]?token|refreshtoken|token|(?:[a-z0-9_-]+[-_])?secret|(?:[a-z0-9_-]+[-_])?secret[-_]?key|password|passwd|pwd|private[-_]?key|set[-_]?cookie|cookie)";
const TOML_DOUBLE_SECRET_RE = new RegExp(
  `^(\\s*(?:${TOML_KEY_ALT})\\s*=\\s*")(?!REDACTED")((?:[^"\\\\]|\\\\.)+)(")`,
  "gim"
);
const TOML_SINGLE_SECRET_RE = new RegExp(
  `^(\\s*(?:${TOML_KEY_ALT})\\s*=\\s*')(?!REDACTED')([^'\\r\\n]+)(')`,
  "gim"
);
const TOML_BARE_SECRET_RE = new RegExp(
  `^(\\s*(?:${TOML_KEY_ALT})\\s*=\\s*)(?!["'\\s#])(?!REDACTED(?:\\s|$|#))([^\\s#\\r\\n]+)`,
  "gim"
);
// Bare scheme-prefixed values (`api_key = Bearer sk_live_…`): the plain bare
// pattern captures only the whitespace-delimited scheme word, wipes it, and
// leaves the TOKEN on the line — and nothing downstream owns it (BEARER_RE
// runs after the first TOML pass for `=`, AUTH_SCHEME owns only bare
// `authorization`), so the post-redact egress gate passes the residual token
// (A09 audit 2026-12-13: witnessed `gate=pass` silent persist). These patterns
// keep the scheme word and wipe the token instead. Key set = TOML_KEY_ALT
// (omits bare `authorization` — header-shaped lines stay on AUTH_*).
// [^\S\r\n] (horizontal whitespace only): these TOML/COLON patterns are
// line-anchored by design, so a scheme word at end-of-line must not reach
// across the newline and wipe the first word of an unrelated next line
// (witnessed A09 probe 2026-12-13: `api_key = Bearer\npublic info` wiped
// `public`). Cross-line wrapped tokens stay owned by BEARER_RE/AUTH_SCHEME_RE.
const TOML_BARE_SCHEME_SECRET_RE = new RegExp(
  `^(\\s*(?:${TOML_KEY_ALT})\\s*=\\s*)((?:bearer|basic|token|digest|apikey)[^\\S\\r\\n]+)((?!REDACTED(?:\\s|$|#))[^\\s#\\r\\n]+)`,
  "gim"
);
const COLON_BARE_SCHEME_SECRET_RE = new RegExp(
  `^(\\s*(?:${TOML_KEY_ALT})\\s*:\\s*)((?:bearer|basic|token|digest|apikey)[^\\S\\r\\n]+)((?!REDACTED(?:\\s|$|#))[^\\s#\\r\\n]+)`,
  "gim"
);

// Colon-form secret assignments in free text (YAML blocks, header dumps,
// error messages: `api_key: sk_live_…`, `cookie: session_…`). Same key set as
// the TOML patterns (omits bare `authorization` so AUTH_* keeps scheme
// semantics: `authorization: Bearer x` → `Bearer REDACTED`, not whole wipe).
// Line-anchored like TOML so JSON lines (`"api_key": "…"`) stay on the JSON
// quote-depth patterns and mid-word collisions (`max_tokens:`, `tokenizer:`)
// cannot match.
// RECORDED FAILED EDGE (A09 audit 2026-12-13): a YAML LIST-ITEM bare
// credential (`- api_key: digest dave:s3cr3t`) is symmetrically missed by
// redact AND detect — the `^\s*` anchor cannot cross the list-item dash, and
// no token pattern owns `<scheme> <user:pass>` except literal "Bearer"
// (BEARER_RE). detect==redact parity holds (gate agrees; no vacuity, no false
// refusal) — witnessed probe /tmp probe, F1 vs F1b line-start control. Same
// documented-boundary class as the quotes-only MIDLINE edge below: widening
// requires a conscious recall decision + a pin, not a silent one.
const COLON_DOUBLE_SECRET_RE = new RegExp(
  `^(\\s*(?:${TOML_KEY_ALT})\\s*:\\s*")(?!REDACTED")((?:[^"\\\\]|\\\\.)+)(")`,
  "gim"
);
const COLON_SINGLE_SECRET_RE = new RegExp(
  `^(\\s*(?:${TOML_KEY_ALT})\\s*:\\s*')(?!REDACTED')([^'\\r\\n]+)(')`,
  "gim"
);
const COLON_BARE_SECRET_RE = new RegExp(
  `^(\\s*(?:${TOML_KEY_ALT})\\s*:\\s*)(?!["'\\s#])(?!REDACTED(?:\\s|$|#))([^\\s#\\r\\n]+)`,
  "gim"
);

// Mid-line QUOTED assignments (`leak api_key="sk-…" suffix`, `token: 'value'`
// after prose): the TOML/COLON patterns above are deliberately line-anchored,
// so a secret pasted mid-sentence into free text (Art. 50 notice, error
// message, court summary) evaded ingest redaction AND every egress gate.
// Quoted values only — quotes imply assignment context; bare mid-line values
// stay with the line-anchored patterns so lawful `max_tokens=512`-class log
// fields cannot collide. Key set = TOML_KEY_ALT (omits bare `authorization`
// so AUTH_SCHEME keeps scheme semantics on header-shaped text).
const MIDLINE_DQ_SECRET_RE = new RegExp(
  `\\b((?:${TOML_KEY_ALT})\\s*[:=]\\s*")(?!REDACTED")((?:[^"\\\\]|\\\\.)+)(")`,
  "gi"
);
const MIDLINE_SQ_SECRET_RE = new RegExp(
  `\\b((?:${TOML_KEY_ALT})\\s*[:=]\\s*')(?!REDACTED')([^'\\r\\n]+)(')`,
  "gi"
);

// QUOTED-KEY assignments (`{'api_key': 'sk_…'}` Python dict reprs,
// `{'api_key': "sk_…"}` / `{"api_key": 'sk_…'}` mixed-quote dict/JSON-in-text):
// PLAIN_JSON needs a double-quoted key with a double-quoted value and MIDLINE an
// UNQUOTED key, so a quoted-key + quoted-value pair evaded ingest redaction AND
// every egress gate. RECORDED FAILED EDGE (A09 audit 2026-12-18, witnessed probe
// /tmp/a09-probe-1218c.ts): `{'api_key': 'sk_live_abc12345'}` shipped raw with
// detect(raw)==false — a symmetric miss (silent-persist class: dict-repr error
// text rides raw into ledger rows / DFCM stub details / Art. 50 envelopes while
// the gate passes). Closing it is a conscious recall decision in the same class
// the MIDLINE block closed for unquoted keys: quotes on BOTH key and value
// imply assignment context. Key set = KEY_ALT (PLAIN_JSON parity — these are
// dict/JSON forms, not line-anchored TOML; bare `authorization` included so a
// quoted-key raw value is owned here instead of falling between PLAIN (dq-key
// only) and AUTH_RAW (unquoted-key only)). Value laws mirror sibling classes
// exactly: double-quoted values use the JSON escape law `(?:[^"\\]|\\.)+`,
// single-quoted values the no-escape law `[^'\r\n]+` (TOML_SINGLE/MIDLINE_SQ).
// Replacer + detect skip = the shared quoted law (makeQuotedReplacer /
// quotedSkip: scheme-prefixed values pass only when their token part is
// already redacted). Quote-anchored like PLAIN_JSON — a `\b` before the key
// quote can never fire after `{` — so `'max_tokens': '512'` / `'session_id':
// '…'` keep the PLAIN_JSON collision property (KEY must start immediately
// after the key quote, and TOML_KEY_ALT-style prefix alternation absorbs
// `not_api_key`-class names the same way PLAIN_JSON already does).
const SQKEY_DQ_VALUE_SECRET_RE = new RegExp(
  `('(?:${KEY_ALT})'\\s*:\\s*")(?!REDACTED")((?:[^"\\\\]|\\\\.)+)(")`,
  "gi"
);
const SQKEY_SQ_VALUE_SECRET_RE = new RegExp(
  `('(?:${KEY_ALT})'\\s*:\\s*')(?!REDACTED')([^'\\r\\n]+)(')`,
  "gi"
);
const DQKEY_SQ_VALUE_SECRET_RE = new RegExp(
  `("(?:${KEY_ALT})"\\s*:\\s*')(?!REDACTED')([^'\\r\\n]+)(')`,
  "gi"
);

// QUOTED-KEY EQUALS assignments (`"api_key" = "sk_…"` — TOML quoted-key syntax
// (valid basic/literal-string keys), INI / shell-alias echoes in error text):
// the SQKEY/DQKEY colon patterns above own the quoted-key + COLON quadrant, and
// TOML_* own UNQUOTED keys at line start, so the quoted-key + EQUALS + quoted-
// value quadrant shipped raw through redact AND every egress gate with
// detect(raw)==false. RECORDED FAILED EDGE (A09 audit, witnessed probe
// /tmp/a09-probe-1219-quotkey-eq.ts): all four quote-pair shapes
// (`"k" = "v"` / `'k' = 'v'` / `'k' = "v"` / `"k" = 'v'`) rode through
// unredacted and undetected while every sibling control (colon-quoted-key,
// bare-equals, plain JSON, midline-unquoted) redacted — the exact
// silent-persist class the SQKEY/DQKEY block closed for dict/JSON colon forms
// (quotes on BOTH key and value imply assignment context; the separator
// `:` vs `=` is not the carrier of that implication). Closing it is the same
// conscious recall decision: quote-anchored like SQKEY (no `^` anchor, no
// `\b`), value laws mirror siblings (double-quoted: JSON escape law
// `(?:[^"\\]|\\.)+`; single-quoted: no-escape `[^'\r\n]+`), replacer + detect
// skip = the shared quoted law (makeQuotedReplacer / quotedSkip). Disjoint
// from PLAIN_JSON (colon) and ESC-depth patterns (escaped-quote forms): no
// double-redaction; the `(?!REDACTED)` lookaheads keep already-redacted text
// byte-identical; `not_api_key`-class prefix absorption matches the pinned
// PLAIN_JSON/SQKEY collision property (KEY must start immediately after the
// key quote).
const SQKEY_EQ_DQ_VALUE_SECRET_RE = new RegExp(
  `('(?:${KEY_ALT})'\\s*=\\s*")(?!REDACTED")((?:[^"\\\\]|\\\\.)+)(")`,
  "gi"
);
const SQKEY_EQ_SQ_VALUE_SECRET_RE = new RegExp(
  `('(?:${KEY_ALT})'\\s*=\\s*')(?!REDACTED')([^'\\r\\n]+)(')`,
  "gi"
);
const DQKEY_EQ_DQ_VALUE_SECRET_RE = new RegExp(
  `("(?:${KEY_ALT})"\\s*=\\s*")(?!REDACTED")((?:[^"\\\\]|\\\\.)+)(")`,
  "gi"
);
const DQKEY_EQ_SQ_VALUE_SECRET_RE = new RegExp(
  `("(?:${KEY_ALT})"\\s*=\\s*')(?!REDACTED')([^'\\r\\n]+)(')`,
  "gi"
);

// GDPR PII patterns
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const IPV4_RE = /(?<![\w.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\w.])/g;
// Covers 8-group IPv6, IPv4-mapped IPv6, ::1-style loopback, and compressed :: with >=3 colons or at least one digit (avoids owl::Thing / dead::beef / 19:15:56).
const IPV6_RE =
  /(?<![\w:])(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,6}:(?:[0-9a-fA-F]{1,4}:)*\d+\.\d+\.\d+\.\d+|::(?:ffff(?::0{1,4})?:)?\d+\.\d+\.\d+\.\d+|::(?:[0-9a-fA-F]{1,4}:){0,5}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){2,6}:(?:[0-9a-fA-F]{1,4}(?::[0-9a-fA-F]{1,4})*)?|(?:[0-9a-fA-F]{1,4}:){1,6}:(?:[0-9a-fA-F]{1,4}:)+[0-9a-fA-F]{1,4}|(?=[0-9a-fA-F:]*\d)[0-9a-fA-F]{1,4}::[0-9a-fA-F]{1,4})(?![\w:])/g;
const HOME_USER_PATH_RE = /(\/(?:Users|home)\/)([^\/\s"'\\,;)\]}]+)/g;

function isAlreadyRedacted(value: string, replacement: string): boolean {
  return value === replacement || value === "REDACTED";
}

/** Token-class companion to isAlreadyRedacted (bare/bareScheme/BEARER/AUTH/URL
 * capture groups). Field-scope ingest redaction emits the bare sentinel; the
 * containing document then glues punctuation to it (`model=… Bearer REDACTED;`
 * — witnessed A09 false refusal 2026-12-13), and token classes like
 * `[^\s"'\\]+` cannot stop there, so detect captured `REDACTED;` ≠ sentinel
 * and the egress gate refused already-redacted text. Stripping trailing
 * non-word chars before the sentinel comparison restores detect==redact
 * parity: a real credential survives stripping (still ≠ sentinel → still
 * flagged and still wiped), only sentinel+glue reads as redacted. Quoted-class
 * values stay on strict isAlreadyRedacted — quotes terminate assembly glue,
 * and redact still normalizes sentinel+punct inside quotes, so strict parity
 * holds there. Boundary: mid-token glue (`REDACTED;x`) strips to itself and
 * stays flagged — assembly separators never concatenate word chars onto the
 * sentinel, so that shape is not proven honest and must refuse. */
function isRedactedTokenValue(value: string, replacement: string): boolean {
  if (isAlreadyRedacted(value, replacement)) return true;
  const stripped = value.replace(/[^\w-]+$/, "");
  return stripped !== value && (stripped === replacement || stripped === "REDACTED");
}

function isRedactedHomeUserPath(text: string, offset: number, preLen: number, replacement: string): boolean {
  const afterPre = text.slice(offset + preLen);
  for (const token of new Set([replacement, "REDACTED"])) {
    if (token.length > 0 && afterPre.startsWith(token)) {
      if (afterPre.length === token.length || /[\/\s"'\\,;)\]}]/.test(afterPre[token.length]!)) {
        return true;
      }
    }
  }
  return false;
}

function isRedactedUrlUserinfoEmail(text: string, match: string, offset: number, replacement: string): boolean {
  const atRel = match.indexOf("@");
  if (atRel < 0) return false;
  const atPos = offset + atRel;
  for (const token of new Set([replacement, "REDACTED"])) {
    if (token.length > 0 && atPos >= token.length && text.slice(atPos - token.length, atPos) === token) {
      const beforeToken = text.slice(0, atPos - token.length);
      if (/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/(?:[^/?#\s@"']*:)?$/i.test(beforeToken)) {
        return true;
      }
    }
  }
  return false;
}

interface CompiledContext {
  redactPii: boolean;
  replacement: string;
  redactEnvSet: Set<string>;
  envSecrets: string[];
  extraPatterns: RegExp[];
}

function buildContext(options: RedactComplianceOptions = {}): CompiledContext {
  const replacement = options.replacement ?? "REDACTED";
  const redactPii = options.redactPii ?? true;
  const usingExplicitEnv = options.redactEnv !== undefined;
  const redactEnvNames = options.redactEnv ?? DEFAULT_REDACT_ENV;
  const envMap = options.env ?? process.env;
  const minEnvLen = usingExplicitEnv ? 4 : 6;

  const secretSet = new Set<string>();
  const redactEnvSet = new Set<string>();
  for (const name of redactEnvNames) {
    const trimmedName = name.trim();
    if (!trimmedName) continue;
    redactEnvSet.add(trimmedName.toLowerCase());
    const val = envMap[trimmedName];
    if (typeof val === "string" && val.length >= minEnvLen && val !== replacement && val !== "REDACTED") {
      secretSet.add(val);
    }
  }
  for (const raw of options.envSecrets ?? []) {
    if (typeof raw === "string" && raw.length >= 4 && raw !== replacement && raw !== "REDACTED") {
      secretSet.add(raw);
    }
  }

  // Sort longest-first so compound secrets are scrubbed before substrings
  const envSecrets = [...secretSet].sort((a, b) => b.length - a.length);
  const extraPatterns = (options.extraPatterns ?? []).map(
    (re) => new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`)
  );

  return { redactPii, replacement, redactEnvSet, envSecrets, extraPatterns };
}

function replaceQuotedSecrets(text: string, replacement: string): string {
  const replacer = (full: string, pre: string, val: string, post: string): string =>
    val === replacement || val === "REDACTED" ? full : `${pre}${replacement}${post}`;
  return text
    .replace(PLAIN_JSON_SECRET_RE, replacer)
    .replace(ESC1_JSON_SECRET_RE, replacer)
    .replace(ESC2_JSON_SECRET_RE, replacer);
}

/** Auth-scheme-prefixed values belong to AUTH_SCHEME/BEARER, not TOML key=value scrub.
 * Still used by the bare replacers (BARE_SCHEME owns the token after the scheme word).
 * The QUOTED replacers no longer blanket-skip on this: for non-Bearer schemes under a
 * non-authorization key nothing downstream owns the token (see quotedSchemeTokenPart). */
function isAuthSchemePrefixedValue(val: string): boolean {
  return /^(?:bearer|basic|token|digest|apikey)\s+/i.test(val);
}

/** Token part of a scheme-prefixed QUOTED value ("digest dave:s3cr3t" ->
 * "dave:s3cr3t"), or null when the value carries no scheme prefix. Companion to
 * isAuthSchemePrefixedValue: quoted secret-keyed assignments keep the scheme
 * word and wipe the token (parity with the BARE_SCHEME replacers) instead of
 * skipping wholesale — the wholesale skip assumed AUTH_SCHEME/AUTH_RAW/BEARER
 * own the token downstream, but AUTH_* require the `authorization` key name and
 * BEARER_RE the literal Bearer word (with a length/charset floor), so `secret =
 * "digest dave:s3cr3t"` / `token = "token abc12345"` / `secret = "Bearer abc"`
 * shipped raw through redact AND every egress gate (A09 audit 2026-12-15,
 * witnessed probe — silent leak class; the detect-side quotedSkip mirrors this
 * law exactly: skip only `<scheme> <already-redacted>`). */
function quotedSchemeTokenPart(val: string): string | null {
  const m = /^(?:bearer|basic|token|digest|apikey)(\s+)([\s\S]+)$/i.exec(val);
  return m ? m[2]! : null;
}

/** Shared quoted-assignment replacer (TOML double/single, COLON double/single,
 * MIDLINE dq/sq — one law, six patterns): plain values whole-wipe; scheme-
 * prefixed values keep the scheme word and wipe the token; already-redacted
 * values (sentinel or `<scheme> REDACTED`) pass byte-identical for idempotence. */
function makeQuotedReplacer(replacement: string) {
  return (full: string, pre: string, val: string, post: string): string => {
    if (isAlreadyRedacted(val, replacement)) return full;
    const tok = quotedSchemeTokenPart(val);
    if (tok === null) return `${pre}${replacement}${post}`;
    if (isRedactedTokenValue(tok, replacement)) return full;
    return `${pre}${val.slice(0, val.length - tok.length)}${replacement}${post}`;
  };
}

/** Scheme word ALONE (no trailing token) — the shape a whitespace-terminated
 * bare capture produces. Bare replacers must pass these through so the
 * scheme-pattern wipe (token after the scheme word) and BEARER_RE own them;
 * wiping the word here is what left the token on the line (A09 2026-12-13). */
function isBareSchemeWord(val: string): boolean {
  return /^(?:bearer|basic|token|digest|apikey)$/i.test(val);
}

function replaceTomlSecrets(text: string, replacement: string): string {
  const quoted = makeQuotedReplacer(replacement);
  const bareScheme = (full: string, pre: string, scheme: string, val: string): string => {
    if (isRedactedTokenValue(val, replacement)) return full;
    return `${pre}${scheme}${replacement}`;
  };
  const bare = (full: string, pre: string, val: string): string => {
    if (
      isRedactedTokenValue(val, replacement) ||
      isAuthSchemePrefixedValue(val) ||
      isBareSchemeWord(val)
    ) {
      return full;
    }
    return `${pre}${replacement}`;
  };
  return text
    .replace(TOML_DOUBLE_SECRET_RE, quoted)
    .replace(TOML_SINGLE_SECRET_RE, quoted)
    .replace(TOML_BARE_SCHEME_SECRET_RE, bareScheme)
    .replace(TOML_BARE_SECRET_RE, bare);
}

/** Colon-form parity with TOML scrub: `key: value` / `key='value'` / `key="value"`. */
function replaceColonSecrets(text: string, replacement: string): string {
  const quoted = makeQuotedReplacer(replacement);
  const bareScheme = (full: string, pre: string, scheme: string, val: string): string => {
    if (isRedactedTokenValue(val, replacement)) return full;
    return `${pre}${scheme}${replacement}`;
  };
  const bare = (full: string, pre: string, val: string): string => {
    if (
      isRedactedTokenValue(val, replacement) ||
      isAuthSchemePrefixedValue(val) ||
      isBareSchemeWord(val)
    ) {
      return full;
    }
    return `${pre}${replacement}`;
  };
  return text
    .replace(COLON_DOUBLE_SECRET_RE, quoted)
    .replace(COLON_SINGLE_SECRET_RE, quoted)
    .replace(COLON_BARE_SCHEME_SECRET_RE, bareScheme)
    .replace(COLON_BARE_SECRET_RE, bare);
}

/** Mid-line quoted scrub (MIDLINE_DQ/SQ above), same scheme-token law as TOML/COLON
 * (shared makeQuotedReplacer: keep scheme word, wipe token). */
function replaceMidlineSecrets(text: string, replacement: string): string {
  const quoted = makeQuotedReplacer(replacement);
  return text
    .replace(MIDLINE_DQ_SECRET_RE, quoted)
    .replace(MIDLINE_SQ_SECRET_RE, quoted);
}

/** Quoted-key scrub (SQKEY/DQKEY + SQKEY_EQ/DQKEY_EQ patterns above), same
 * shared quoted law (makeQuotedReplacer: plain values whole-wipe,
 * scheme-prefixed values keep the scheme word and wipe the token,
 * already-redacted values pass). Colon and EQUALS separators both owned. */
function replaceQuotedKeySecrets(text: string, replacement: string): string {
  const quoted = makeQuotedReplacer(replacement);
  return text
    .replace(SQKEY_DQ_VALUE_SECRET_RE, quoted)
    .replace(SQKEY_SQ_VALUE_SECRET_RE, quoted)
    .replace(DQKEY_SQ_VALUE_SECRET_RE, quoted)
    .replace(SQKEY_EQ_DQ_VALUE_SECRET_RE, quoted)
    .replace(SQKEY_EQ_SQ_VALUE_SECRET_RE, quoted)
    .replace(DQKEY_EQ_DQ_VALUE_SECRET_RE, quoted)
    .replace(DQKEY_EQ_SQ_VALUE_SECRET_RE, quoted);
}

function redactSchemesAndTokens(text: string, ctx: CompiledContext): string {
  const r = ctx.replacement;
  let out = text
    .replace(PEM_PRIVATE_KEY_RE, r)
    .replace(PEM_TRUNCATED_RE, r)
    .replace(JWT_RE, r)
    .replace(URL_SECRET_PARAM_RE, (full, pre: string, val: string) =>
      isRedactedTokenValue(val, r) ? full : `${pre}${r}`
    )
    .replace(URL_USERINFO_RE, (full, pre: string, pw: string, at: string) =>
      isRedactedTokenValue(pw, r) ? full : `${pre}${r}${at}`
    )
    .replace(URL_USERINFO_TOKEN_RE, (full, pre: string, tok: string, at: string) =>
      isRedactedTokenValue(tok, r) ? full : `${pre}${r}${at}`
    )
    .replace(AUTH_SCHEME_RE, (full, pre: string, val: string, post: string) =>
      isRedactedTokenValue(val, r) ? full : `${pre}${r}${post}`
    )
    .replace(BEARER_RE, (full, pre: string, val: string) => (isRedactedTokenValue(val, r) ? full : `${pre}${r}`))
    .replace(AUTH_RAW_DOUBLE_RE, (full, pre: string, val: string, post: string) =>
      isRedactedTokenValue(val, r) ? full : `${pre}${r}${post}`
    )
    .replace(AUTH_RAW_SINGLE_RE, (full, pre: string, val: string, post: string) =>
      isRedactedTokenValue(val, r) ? full : `${pre}${r}${post}`
    )
    .replace(AUTH_RAW_BARE_RE, (full, pre: string, val: string) =>
      isRedactedTokenValue(val, r) ? full : `${pre}${r}`
    );
  // TOML after auth-scheme scrub; skip scheme-prefixed values so
  // `authorization="Bearer REDACTED"` is not collapsed to `authorization="REDACTED"`.
  out = replaceTomlSecrets(out, r);
  // Colon-form scrub after TOML (same key set, `:` separator).
  out = replaceColonSecrets(out, r);
  // Mid-line quoted scrub after colon (same key set, any position in the line).
  out = replaceMidlineSecrets(out, r);
  // Quoted-key scrub after midline (same shared quoted law, quoted keys).
  out = replaceQuotedKeySecrets(out, r);

  for (const secret of ctx.envSecrets) {
    if (out.includes(secret)) out = out.replaceAll(secret, r);
  }
  for (const re of ctx.extraPatterns) {
    re.lastIndex = 0;
    out = out.replace(re, r);
  }
  if (ctx.redactPii) {
    out = out
      .replace(EMAIL_RE, (match, offset: number, whole: string) =>
        isRedactedUrlUserinfoEmail(whole, match, offset, r) ? match : r
      )
      .replace(IPV6_RE, r)
      .replace(IPV4_RE, r)
      .replace(HOME_USER_PATH_RE, (full, pre: string, user: string, offset: number, whole: string) =>
        isAlreadyRedacted(user, r) || isRedactedHomeUserPath(whole, offset, pre.length, r) ? full : `${pre}${r}`
      );
  }
  return out;
}

function redactStringValue(text: string, ctx: CompiledContext, seen: WeakSet<object>, depth: number): string {
  if (text.length === 0) return text;
  let out = text;
  if (/[{[]/.test(text) && depth < 64) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed !== null && typeof parsed === "object") {
        const redacted = redactNode(parsed, ctx, seen, depth + 1);
        const before = JSON.stringify(parsed);
        const after = JSON.stringify(redacted);
        if (after !== before) out = after;
      } else if (typeof parsed === "string" && /[{[]/.test(parsed)) {
        const redacted = redactStringValue(parsed, ctx, seen, depth + 1);
        if (redacted !== parsed) out = JSON.stringify(redacted);
      }
    } catch {
      // Not whole-string JSON; fall through to shape-level redaction
    }
  }
  out = replaceQuotedSecrets(out, ctx.replacement);
  out = replaceTomlSecrets(out, ctx.replacement);
  return redactSchemesAndTokens(out, ctx);
}

function isSensitiveKey(key: string, ctx: CompiledContext): boolean {
  return SECRET_KEY_RE.test(key) || ctx.redactEnvSet.has(key.toLowerCase());
}

function redactSensitiveValue(value: unknown, ctx: CompiledContext, seen: WeakSet<object>, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 0 ? ctx.replacement : value;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return ctx.replacement;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return value;
    if (depth >= 128) return "[REDACTED_MAX_DEPTH]";
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    try {
      return value.map((item) => redactSensitiveValue(item, ctx, seen, depth + 1));
    } finally {
      seen.delete(value);
    }
  }
  if (typeof value === "object") {
    if (value instanceof Date || value instanceof RegExp) return ctx.replacement;
    if (depth >= 128) return "[REDACTED_MAX_DEPTH]";
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    try {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([k, v]) => [
          k,
          redactSensitiveValue(v, ctx, seen, depth + 1)
        ])
      );
    } finally {
      seen.delete(value);
    }
  }
  return redactNode(value, ctx, seen, depth);
}

function redactNode(value: unknown, ctx: CompiledContext, seen: WeakSet<object>, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactStringValue(value, ctx, seen, depth);
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (value instanceof RegExp) return value;
  if (depth >= 128) return "[REDACTED_MAX_DEPTH]";
  if (seen.has(value)) return "[Circular]";

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactNode(item, ctx, seen, depth + 1));
    }
    if (value instanceof Error) {
      return {
        name: value.name,
        message: redactStringValue(value.message, ctx, seen, depth + 1),
        ...(value.stack ? { stack: redactStringValue(value.stack, ctx, seen, depth + 1) } : {})
      };
    }
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, child]) => [
        key,
        isSensitiveKey(key, ctx)
          ? redactSensitiveValue(child, ctx, seen, depth + 1)
          : redactNode(child, ctx, seen, depth + 1)
      ])
    );
  } finally {
    seen.delete(value);
  }
}

export interface ComplianceRedactor {
  redactData<T = unknown>(value: T): T;
  redactText(text: string): string;
  containsUnredacted(text: string): boolean;
}

export function createComplianceRedactor(options?: RedactComplianceOptions): ComplianceRedactor {
  const ctx = buildContext(options);
  return {
    redactData: <T = unknown>(value: T): T => redactNode(value, ctx, new WeakSet<object>(), 0) as T,
    redactText: (text: string): string => redactStringValue(text, ctx, new WeakSet<object>(), 0),
    containsUnredacted: (text: string): boolean => {
      if (typeof text !== "string" || text.length === 0) return false;
      return containsInNode(text, ctx, new WeakSet<object>(), 0);
    }
  };
}

export function redactComplianceData<T = unknown>(value: T, options?: RedactComplianceOptions): T {
  const ctx = buildContext(options);
  return redactNode(value, ctx, new WeakSet<object>(), 0) as T;
}

export function redactComplianceText(text: string, options?: RedactComplianceOptions): string {
  const ctx = buildContext(options);
  return redactStringValue(text, ctx, new WeakSet<object>(), 0);
}

/**
 * Deterministic salted HMAC-SHA256 actor pseudonymization (Art. 10 / RPM Confidentiality).
 * Fails closed if salt is empty so unsalted dictionary-reversible pseudonyms cannot be produced.
 */
export function pseudonymizeActor(id: string, salt: string): string {
  if (typeof salt !== "string" || salt.length === 0) {
    throw new Error("REDACTION_FAILURE: pseudonymizeActor requires a non-empty salt");
  }
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("REDACTION_FAILURE: pseudonymizeActor requires a non-empty actor id");
  }
  return createHmac("sha256", salt).update(id, "utf8").digest("hex");
}

const QUOTED_SECRET_RES = [PLAIN_JSON_SECRET_RE, ESC1_JSON_SECRET_RE, ESC2_JSON_SECRET_RE] as const;

function testQuotedSecrets(text: string, replacement: string): boolean {
  for (const re of QUOTED_SECRET_RES) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const val = m[2];
      if (val && !isAlreadyRedacted(val, replacement)) return true;
    }
  }
  return false;
}

function hasUnredactedGroup(
  text: string,
  re: RegExp,
  groupIdx: number,
  replacement: string,
  skip?: (val: string) => boolean
): boolean {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const val = m[groupIdx];
    // Detect mirrors the redaction replacers exactly (isAlreadyRedacted +
    // scheme-prefix skip): the gate must refuse precisely what redact would
    // have changed — never more (false refusal), never less (silent leak).
    if (
      val !== undefined &&
      !isAlreadyRedacted(val, replacement) &&
      !(skip && skip(val))
    ) {
      return true;
    }
  }
  return false;
}

function testStringRaw(text: string, ctx: CompiledContext): boolean {
  if (!text) return false;
  if (testQuotedSecrets(text, ctx.replacement)) return true;
  // Scheme-skip mirrors the TOML/COLON replacers at their own layer: AUTH_SCHEME/
  // BEARER own scheme-prefixed values (`api_key = "Bearer abc"` redacts the token
  // to `Bearer REDACTED`, never a whole-value wipe), so this layer must not flag
  // or wipe them either. The skip is what keeps detect==false-refusal parity on
  // POST-redact text: the whole quoted value `Bearer REDACTED` is not itself
  // already-redacted, so without the skip the gate would false-refuse clean text
  // (A09 probe 2026-12-12; tested contract test/compliance-redactor.test.ts:453-456).
  // isBareSchemeWord joins the skip for parity with the bare replacers: a bare
  // scheme word left by the BARE_SCHEME wipe (`key = Bearer REDACTED`) is skipped
  // by redact's bare layer, so the gate must skip it too or every egress surface
  // whose detail was `key = Bearer <token>` false-refuses after its own ingest
  // redaction (A09 probe 2026-12-13: gate-on-redacted == true, detect==redact
  // invariant broken in the false-refusal direction).
  // Skip laws mirror each pattern's OWN replacer exactly (never more = false
  // refusal, never less = silent leak):
  // - quoted replacers skip scheme-prefixed values ONLY when the token part is
  //   already redacted (`digest REDACTED` passes; raw `digest dave:s3cr3t`
  //   flags — the wholesale isAuthSchemePrefixedValue skip was itself the leak:
  //   for non-Bearer schemes under a non-authorization key nothing downstream
  //   owns the token, so `secret = "digest dave:s3cr3t"` shipped raw through
  //   redact AND every gate, A09 audit 2026-12-15 witnessed probe);
  // - bare replacers additionally skip isBareSchemeWord (the scheme word the
  //   BARE_SCHEME wipe leaves behind: `key = Bearer REDACTED` must pass the
  //   gate or every egress surface whose detail was `key = Bearer <token>`
  //   false-refuses right after its own ingest redaction — A09 probe
  //   2026-12-13: gate-on-redacted == true, detect==redact broken);
  // - bareScheme replacers skip only the already-redacted check (their group is
  //   the token, and the REDACTED lookahead lives inside the pattern);
  // - token-class groups (bare/bareScheme/BEARER/AUTH/URL) all share
  //   isRedactedTokenValue: field-scope ingest redaction emits the bare
  //   sentinel and document assembly glues punctuation to it (`… Bearer
  //   REDACTED;` — A09 probe 2026-12-13), which the token classes cannot stop
  //   at, so the strict check false-refused already-redacted text.
  const quotedSkip = (val: string): boolean => {
    const tok = quotedSchemeTokenPart(val);
    return tok !== null && isRedactedTokenValue(tok, ctx.replacement);
  };
  const tokenSkip = (val: string): boolean => isRedactedTokenValue(val, ctx.replacement);
  const bareSkip = (val: string): boolean =>
    isAuthSchemePrefixedValue(val) || isBareSchemeWord(val) || tokenSkip(val);
  if (hasUnredactedGroup(text, TOML_DOUBLE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (hasUnredactedGroup(text, TOML_SINGLE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  // BARE_SCHEME gate parity with replaceTomlSecrets/replaceColonSecrets: the
  // scheme-token wipe must be mirrored in detect or a redact-layer miss
  // (defense-in-depth case, e.g. non-Bearer schemes BEARER_RE cannot see:
  // `api_key = digest dave:s3cr3t`) is invisible to every egress gate.
  if (hasUnredactedGroup(text, TOML_BARE_SCHEME_SECRET_RE, 3, ctx.replacement, tokenSkip)) return true;
  if (hasUnredactedGroup(text, TOML_BARE_SECRET_RE, 2, ctx.replacement, bareSkip)) return true;
  if (hasUnredactedGroup(text, COLON_DOUBLE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (hasUnredactedGroup(text, COLON_SINGLE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (hasUnredactedGroup(text, COLON_BARE_SCHEME_SECRET_RE, 3, ctx.replacement, tokenSkip)) return true;
  if (hasUnredactedGroup(text, COLON_BARE_SECRET_RE, 2, ctx.replacement, bareSkip)) return true;
  if (hasUnredactedGroup(text, MIDLINE_DQ_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (hasUnredactedGroup(text, MIDLINE_SQ_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  // Quoted-key gate parity with replaceQuotedKeySecrets (detect==redact law):
  // the SQKEY/DQKEY wipes must be mirrored here or a dict-repr secret that
  // ingest missed stays invisible to every egress gate (the witnessed
  // /tmp/a09-probe-1218c.ts leak class this block closes).
  if (hasUnredactedGroup(text, SQKEY_DQ_VALUE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (hasUnredactedGroup(text, SQKEY_SQ_VALUE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (hasUnredactedGroup(text, DQKEY_SQ_VALUE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  // Quoted-key EQUALS gate parity with replaceQuotedKeySecrets (detect==redact
  // law): the TOML-quoted-key / INI / shell-alias wipes must be mirrored here
  // or a quoted-key + equals secret that ingest missed stays invisible to
  // every egress gate (the witnessed /tmp/a09-probe-1219-quotkey-eq.ts
  // silent-persist class this block closes).
  if (hasUnredactedGroup(text, SQKEY_EQ_DQ_VALUE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (hasUnredactedGroup(text, SQKEY_EQ_SQ_VALUE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (hasUnredactedGroup(text, DQKEY_EQ_DQ_VALUE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (hasUnredactedGroup(text, DQKEY_EQ_SQ_VALUE_SECRET_RE, 2, ctx.replacement, quotedSkip)) return true;
  if (PEM_HEADER_ONLY_RE.test(text)) return true;
  JWT_RE.lastIndex = 0;
  if (JWT_RE.test(text)) return true;
  if (hasUnredactedGroup(text, URL_SECRET_PARAM_RE, 2, ctx.replacement, tokenSkip)) return true;
  if (hasUnredactedGroup(text, URL_USERINFO_RE, 2, ctx.replacement, tokenSkip)) return true;
  if (hasUnredactedGroup(text, URL_USERINFO_TOKEN_RE, 2, ctx.replacement, tokenSkip)) return true;
  if (hasUnredactedGroup(text, AUTH_SCHEME_RE, 2, ctx.replacement, tokenSkip)) return true;
  if (hasUnredactedGroup(text, BEARER_RE, 2, ctx.replacement, tokenSkip)) return true;
  if (hasUnredactedGroup(text, AUTH_RAW_DOUBLE_RE, 2, ctx.replacement, tokenSkip)) return true;
  if (hasUnredactedGroup(text, AUTH_RAW_SINGLE_RE, 2, ctx.replacement, tokenSkip)) return true;
  if (hasUnredactedGroup(text, AUTH_RAW_BARE_RE, 2, ctx.replacement, tokenSkip)) return true;
  for (const secret of ctx.envSecrets) {
    if (text.includes(secret)) return true;
  }
  for (const re of ctx.extraPatterns) {
    re.lastIndex = 0;
    if (re.test(text)) return true;
  }
  if (ctx.redactPii) {
    EMAIL_RE.lastIndex = 0;
    let em: RegExpExecArray | null;
    while ((em = EMAIL_RE.exec(text)) !== null) {
      if (!isRedactedUrlUserinfoEmail(text, em[0], em.index, ctx.replacement)) return true;
    }
    for (const re of [IPV4_RE, IPV6_RE]) {
      re.lastIndex = 0;
      if (re.test(text)) return true;
    }
    HOME_USER_PATH_RE.lastIndex = 0;
    let hm: RegExpExecArray | null;
    while ((hm = HOME_USER_PATH_RE.exec(text)) !== null) {
      const pre = hm[1] ?? "";
      const user = hm[2] ?? "";
      if (!isAlreadyRedacted(user, ctx.replacement) && !isRedactedHomeUserPath(text, hm.index, pre.length, ctx.replacement)) {
        return true;
      }
    }
  }
  return false;
}

function containsUnredactedSensitiveValue(
  value: unknown,
  ctx: CompiledContext,
  seen: WeakSet<object>,
  depth: number
): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") {
    return value.length > 0 && !isAlreadyRedacted(value, ctx.replacement);
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return true;
  }
  if (Array.isArray(value)) {
    if (value.length === 0 || depth >= 128 || seen.has(value)) return false;
    seen.add(value);
    try {
      return value.some((item) => containsUnredactedSensitiveValue(item, ctx, seen, depth + 1));
    } finally {
      seen.delete(value);
    }
  }
  if (typeof value === "object") {
    if (depth >= 128 || seen.has(value)) return false;
    seen.add(value);
    try {
      return Object.values(value as Record<string, unknown>).some((v) =>
        containsUnredactedSensitiveValue(v, ctx, seen, depth + 1)
      );
    } finally {
      seen.delete(value);
    }
  }
  return containsInNode(value, ctx, seen, depth);
}

function containsInNode(value: unknown, ctx: CompiledContext, seen: WeakSet<object>, depth: number): boolean {
  if (typeof value === "string") {
    if (/[{[]/.test(value) && depth < 64) {
      try {
        const parsed = JSON.parse(value) as unknown;
        if (
          ((parsed !== null && typeof parsed === "object") ||
            (typeof parsed === "string" && /[{[]/.test(parsed))) &&
          containsInNode(parsed, ctx, seen, depth + 1)
        ) {
          return true;
        }
      } catch {
        // fall through
      }
    }
    return testStringRaw(value, ctx);
  }
  if (value === null || typeof value !== "object" || depth >= 128 || seen.has(value)) return false;
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.some((v) => containsInNode(v, ctx, seen, depth + 1));
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(k, ctx)) {
        if (containsUnredactedSensitiveValue(v, ctx, seen, depth + 1)) return true;
      } else if (containsInNode(v, ctx, seen, depth + 1)) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(value);
  }
}

export function containsUnredactedSecretsOrPii(
  text: string,
  options?: Pick<RedactComplianceOptions, "redactPii" | "redactEnv" | "env" | "envSecrets" | "extraPatterns" | "replacement">
): boolean {
  if (typeof text !== "string" || text.length === 0) return false;
  const ctx = buildContext(options);
  return containsInNode(text, ctx, new WeakSet<object>(), 0);
}
