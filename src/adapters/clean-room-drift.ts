/**
 * Jobs/C4 clean-room drift gate — replaces the git-diff clean-room fallacy.
 *
 * Law (docs/c4-sovereign-ecosystem.md + JOBS-LOCK finish seal):
 *   1. Prefer `mix ggen_igniter.sync --check` → exit 0 clean, exit 4 = drift
 *   2. Secondary only: `ggen sync run --dry-run` with JSON `planned_writes: []`
 *      (dry-run EXIT=0 alone is NOT clean — must prove empty planned_writes)
 *
 * `git diff --exit-code` is an optional diagnostic only — never the refuse gate.
 * Empty `ea.graph.json` scaffolds (`ggen.ea.graph.v1`) are lawful FM-LAW-015 admits;
 * missing graphs still need `--skip-ea-admission` or a real scaffold (pack honesty).
 */

export type RunResult = { status: number | null; stdout: string; stderr: string };

/** Igniter contract: `--check` halt(4) when ontology↔generated drift exists. */
export const IGNITER_CHECK_DRIFT_EXIT = 4;

/** Default Jobs/C4 check argv (no write, no lock). */
export const DEFAULT_CLEAN_ROOM_CHECK_CMD: readonly string[] = [
  "mix",
  "ggen_igniter.sync",
  "--check"
] as const;

/** @deprecated Alias — prefer DEFAULT_CLEAN_ROOM_CHECK_CMD. */
export const DEFAULT_IGNITER_SYNC_CHECK_CMD = DEFAULT_CLEAN_ROOM_CHECK_CMD;

/** @deprecated Alias — prefer IGNITER_CHECK_DRIFT_EXIT. */
export const IGNITER_SYNC_CHECK_DRIFT_EXIT = IGNITER_CHECK_DRIFT_EXIT;

export type CleanRoomDriftKind = "pass" | "refuse" | "loud_skip" | "blocked";

export interface CleanRoomDriftVerdict {
  kind: CleanRoomDriftKind;
  /** Court exit: 0 pass, 1 refuse, 2 blocked, 3 loud-skip. */
  exitCode: 0 | 1 | 2 | 3;
  diagnostics: string[];
  /** True when the cmd was an identity stub (`true`) rather than a real check. */
  noopStub?: boolean;
}

function basenameOf(bin: string): string {
  return bin.includes("/") ? bin.slice(bin.lastIndexOf("/") + 1) : bin;
}

/**
 * Case-folded basename for WRAPPER/GUARD gates (env walkers, shell-script scan):
 * `ENV`/`Env` and `SH`/`BASH` on a case-insensitive filesystem (darwin/APFS)
 * resolve to the same real binaries as their lowercase spellings, so a
 * case-variant wrapper must not blind the guard predicates upstream of the git
 * crosswalk — `ENV -S "git diff"` / `SH -c "git diff"` really execute git while
 * a case-sensitive basename check misses every walker and the predicate-only
 * courts (capsule gate consumes isGitSyncCmd alone) admit the shape (witnessed
 * A06 probe 2026-12-18 — the extension of the GIT/Git case law below to the
 * wrapper basenames it guards). Admission grammars (mix/ggen exact equality)
 * deliberately stay lowercase-exact: refusing `MIX …` is over-refusal that only
 * relabels a diagnostic, never an admission hole.
 */
function basenameCiOf(bin: string): string {
  return basenameOf(bin).toLowerCase();
}

/**
 * env flags whose value is a SEPARATE argv token (`env -u NAME git …`). The unwrap
 * must consume the value token with the flag, or the value masquerades as the
 * binary: `env -u FOO git diff` previously unwrapped to ["FOO","git","diff"] —
 * demoting the git fallacy to a generic unadmitted refusal and false-refusing
 * lawful `env -u NAME mix ggen_igniter.sync --check` checks (witnessed A06 probe
 * 2026-12-10). Attached forms (-uNAME, --unset=NAME) stay single-token skips.
 */
const ENV_FLAGS_WITH_SEPARATE_VALUE: ReadonlySet<string> = new Set([
  "-u",
  "--unset", // unset NAME
  "-C",
  "--chdir", // GNU: chdir DIR
  "-f",
  "--file", // GNU: read NAME=VALUE pairs from PATH
  "-S",
  "--split-string", // GNU: split S into words
  "--argv0" // GNU: set argv[0]
]);

/**
 * `env -S`/`--split-string` splits its VALUE into executed argv words — the real
 * command line is unprovable from the visible argv (witnessed A06 probe 2026-12-14:
 * `env -S "git diff"` executes git while the unwrapped tail is empty (previously
 * mislabeled a noop loud_skip), and `env -S "git diff " mix ggen_igniter.sync --check`
 * PREPENDS git words to the admitted grammar — that shape previously fabricated a
 * clean PASS). Attached forms (-SVALUE, --split-string=VALUE) carry the same opaque
 * payload in one token. Unlike -u/-C/-f/--argv0 (env vars, chdir, cosmetic argv[0] —
 * the visible tail still names the real binary), a split-string payload IS (part of)
 * the command ⇒ any occurrence inside the env prefix ⇒ refuse, never admit, never
 * noop-skip. Scan mirrors unwrapEnvCmd's walk, INCLUDING its `--` handling: `--` ends
 * only the current env prefix, and the executed tail is re-scanned when it is another
 * env — `env -- env -S "git diff"` executes git through the nested env while a
 * `--`-blind scan would leave the tail to unwrap-to-empty ⇒ noop loud_skip mislabeling
 * a real git run (witnessed A06 probe 2026-12-14). The same mirror covers DIRECT
 * nesting without `--`: the env prefix's command token may itself be `env`
 * (`env env -S "git diff"`, `env -uFOO env -S "git diff " mix …`) — a scan that broke
 * out at that token returned false while unwrapEnvCmd unwrapped the same chain,
 * yielding a noop loud_skip of a real git run or a fabricated clean PASS of the
 * admitted grammar (witnessed A06 probe 2026-12-15).
 */
function isOpaqueEnvExpansion(cmd: string[] | undefined | null): boolean {
  if (!cmd || cmd.length === 0) return false;
  let cur = cmd;
  while (cur.length > 0 && basenameCiOf(cur[0]!) === "env") {
    let i = 1;
    let advanced = false;
    while (i < cur.length) {
      const tok = cur[i]!;
      if (tok === "--") {
        cur = cur.slice(i + 1); // tail is the executed command — re-scan it below
        advanced = true;
        break;
      }
      if (tok === "-S" || tok.startsWith("-S") || tok.startsWith("--split-string")) return true;
      if (tok.includes("=")) {
        i += 1;
        continue;
      }
      if (tok.startsWith("-")) {
        i += ENV_FLAGS_WITH_SEPARATE_VALUE.has(tok) ? 2 : 1;
        continue;
      }
      // Command token: if it is another env, it is this prefix's executed command —
      // descend into it exactly as unwrapEnvCmd does (strictly shortens cur).
      cur = cur.slice(i);
      advanced = true;
      break;
    }
    if (!advanced) return false; // prefix exhausted (flags only / end) — no -S seen
  }
  return false;
}

/**
 * Git-word boundary classes shared by the shell-script side and the env -S
 * payload side of the crosswalk. Boundary class includes backtick (`git …`
 * command substitution must not evade the gate); quote chars and `}` (shell
 * expansion) are boundaries too: 'git', "git", ${v}git must not evade. The
 * expansion-DEFAULT operators `:`/`-`/`+` are boundaries as well: GNU env -S
 * expands `${VAR:-git}` / `${VAR-git}` / `${VAR:+git}` / `${VAR+git}` to the
 * default word, so `env -S "${GIT:-git} diff"` really executes git diff while
 * the literal text carries no space-delimited git word (witnessed A06 probe
 * 2026-12-15 — all four forms plus the shell twin previously evaded
 * isGitSyncCmd). `=` is deliberately NOT a boundary: a word-initial `FOO=git`
 * is an env ASSIGNMENT (env word splitting, not execution) and the pinned
 * lawful class `env -S "FOO=git diff"` must stay outside the fallacy law.
 * The `${VAR=git}` assign-and-expand twin IS a boundary — but
 * only inside the `${...}` expansion context (`\$\{[^}]*=`): GNU env -S assigns
 * the default word and EXPANDS to it, so `env -S "${V=git} diff"` really
 * executes git while a word-initial `FOO=git` assignment only labels the
 * FOLLOWING word (witnessed A06 probe 2026-12-17 — the operator `=` twin of the
 * `:`/`-`/`+` widening; the stale "orchestrator covers the whole -S class"
 * justification died with the witnessed predicate-only courts at
 * marketplace-court.ts:337, igniter-sync.ts:212, ui-layout-court.ts:444,
 * sjira-adapter.ts:469). `${VAR:=git}` needs no new law — `:` is already a
 * boundary — and the `${VAR?git}` / `${VAR:?git}` error-MESSAGE forms stay
 * outside (never execute). A word-initial BACKSLASH is a boundary as well:
 * `\git diff` is shell quote-removal — the escape suppresses alias/function
 * lookup and executes the REAL git — so the canonical alias-bypass idiom must
 * hit the fallacy crosswalk, not a generic-unadmitted mislabel (witnessed A06
 * probe 2026-12-17, same predicate-only-consumer class as the `=` widening).
 * INTERIOR escapes (`g\it diff`, `git\ diff`) stay outside the specific law:
 * the escape-position class is unbounded, and those shapes are never
 * admissible — recorded truncation; the orchestrator default-deny refuses them
 * (never silent pruning). One recorded OVERFIRE twin, same probe class:
 * `env -S "${V=git}diff"` (expansion-concatenated suffix) matches — the closing
 * `}` is a boundary-AFTER git — while env -S expansion + field splitting yields
 * the single field `gitdiff` (never git). The `}` boundary-after is load-bearing
 * (whole-word expansions `${X:-git}` alone; boundary-BEFORE `}` carries the real
 * git execution `${UNSET:-}git status`), so the over-refusal stands: a crosswalk
 * over-fire relabels the diagnostic only and can never widen admission — the
 * concatenated shape was never admissible and the default-deny refuses it
 * regardless (witnessed A06 probe 2026-12-20). Path
 * prefix before git is any non-space run ending in '/': /usr/bin/git, bin/git,
 * ./bin/git, ~/git — a repo-local git shim must hit the fallacy crosswalk, not
 * the generic unadmitted refusal. The boundary-after class applies to script/
 * payload text only (gitignore/git-like words stay unmatched). The argv-direct
 * path deliberately matches basename prefix git*: git's own libexec convention
 * names subcommand binaries git-<cmd> (git-diff, gitk), so a directly-invoked
 * git* binary is treated as git — over-refusal only ever relabels the
 * diagnostic (the shape was never admissible); it can never widen admission
 * (witnessed A06 probe 2026-12-14). Case-insensitive: `GIT`/`Git` on a
 * case-insensitive filesystem is still real git and must hit the fallacy
 * crosswalk, not a misdiagnosed unadmitted refusal (witnessed A06 probe).
 */
// The `-` is escaped (\-): an unescaped span `+-\\` parses as the RANGE U+002B–U+005C,
// silently admitting `= < > ? @ A-Z [ \ , . / 0-9` as boundaries — `FOO=git diff` then
// crosswalks to the fallacy law, overfiring the pinned word-initial assignment class
// (witnessed A06 probe 2026-12-18; the three payload-witness courts pin FOO=git → false).
const GIT_WORD_BOUNDARY_RE = /(^|[;&|(`'"}`\s:+\-\\]|\$\{[^}]*=)(?:[^\s]*\/)?git(?:[\s;&|)'"`}]|$)/i;

/**
 * Collect the raw `-S`/`--split-string` payload TEXT from an env prefix chain —
 * the literal substring whose word-split argv env will execute. Walk mirrors
 * isOpaqueEnvExpansion exactly (inline `KEY=V` skips, separate-value flag skips,
 * `--` stop-token re-scan, direct nested-env descent). Returns null when no
 * split-string flag occurs anywhere in the chain — payload non-null ⟺ -S-shaped
 * opaque. The payload is unprovable as EXECUTED argv (word splitting + ${VAR}
 * substitution happen inside env), but its literal content is witnessable: the
 * git crosswalk consumes that witness so predicate-only consumers cannot be
 * bypassed through opacity (witnessed A06 audit 2026-12-15).
 */
function opaqueSplitStringPayload(cmd: string[]): string | null {
  const payloads: string[] = [];
  let cur = cmd;
  while (cur.length > 0 && basenameCiOf(cur[0]!) === "env") {
    let i = 1;
    let advanced = false;
    while (i < cur.length) {
      const tok = cur[i]!;
      if (tok === "--") {
        cur = cur.slice(i + 1); // tail is the executed command — re-scan it below
        advanced = true;
        break;
      }
      if (tok === "-S" || tok === "--split-string") {
        payloads.push(cur[i + 1] ?? ""); // missing value ⇒ empty payload, still opaque
        i += 2;
        continue;
      }
      if (tok.startsWith("-S")) {
        payloads.push(tok.slice(2)); // attached form: -SVALUE
        i += 1;
        continue;
      }
      if (tok.startsWith("--split-string=")) {
        payloads.push(tok.slice("--split-string=".length)); // attached long form
        i += 1;
        continue;
      }
      if (tok.startsWith("--split-string")) {
        i += 1; // malformed long prefix (env would reject) — opaque, no payload text
        continue;
      }
      if (tok.includes("=")) {
        i += 1;
        continue;
      }
      if (tok.startsWith("-")) {
        i += ENV_FLAGS_WITH_SEPARATE_VALUE.has(tok) ? 2 : 1;
        continue;
      }
      // Command token: descend exactly as isOpaqueEnvExpansion does (strictly
      // shortens cur ⇒ terminates).
      cur = cur.slice(i);
      advanced = true;
      break;
    }
    if (!advanced) break;
  }
  return payloads.length > 0 ? payloads.join(" ") : null;
}

function unwrapEnvCmd(cmd: string[]): string[] {
  // Repeatedly strip `env` wrappers: `env env git diff` (and `env FOO=1 env git …`)
  // must hit the git crosswalk, not fall through to a misdiagnosed unadmitted refusal.
  // i >= 1 per pass ⇒ each pass strictly shortens the argv ⇒ terminates.
  let cur = cmd;
  while (cur.length > 0 && basenameCiOf(cur[0]!) === "env") {
    let i = 1;
    while (i < cur.length) {
      const tok = cur[i]!;
      if (tok === "--") {
        i += 1;
        break;
      }
      if (tok.includes("=")) {
        i += 1; // inline value (-X=v / KEY=v) — self-contained
        continue;
      }
      if (tok.startsWith("-")) {
        // Separate-value flags consume their value token too; overshoot (missing
        // value) slices past the end ⇒ empty tail ⇒ default-deny, never admit.
        i += ENV_FLAGS_WITH_SEPARATE_VALUE.has(tok) ? 2 : 1;
        continue;
      }
      break;
    }
    const next = cur.slice(i);
    if (next.length === 0 || basenameCiOf(next[0]!) !== "env") return next;
    cur = next;
  }
  return cur;
}

function findShellScript(cmd: string[]): { script: string; hasTrailingArgv: boolean } | null {
  if (cmd.length < 3) return null;
  const base = basenameCiOf(cmd[0]!);
  if (base !== "sh" && base !== "bash" && base !== "zsh" && base !== "dash") return null;
  for (let i = 1; i < cmd.length - 1; i++) {
    const tok = cmd[i]!;
    // Combined short-flag clusters carrying `-c` (e.g. `-ec`, `-lc`, `-xc`) still take
    // the next argument as the inline script — must not escape the crosswalk scan.
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(tok)) {
      const script = cmd[i + 1] ?? "";
      // Tokens after the script are inert positional parameters ($0, $1, …) that
      // fabricate a real argv form — the script is the last executed token only when
      // it is also the final argv token.
      return { script, hasTrailingArgv: i + 1 < cmd.length - 1 };
    }
  }
  return null;
}

function extractShellScript(cmd: string[]): string | null {
  return findShellScript(cmd)?.script ?? null;
}

/** Historical Chicago identity stub — not a Jobs/C4 check. */
export function isNoopCleanRoomCmd(cmd: string[] | undefined | null): boolean {
  if (!cmd || cmd.length === 0) return true;
  // -S/--split-string payloads are unanalyzable argv (even "true"-shaped ones) —
  // never an honest identity stub; falls through to refusal downstream.
  if (isOpaqueEnvExpansion(cmd)) return false;
  const unwrapped = unwrapEnvCmd(cmd);
  if (unwrapped.length === 0) return true;
  const base = basenameOf(unwrapped[0]!);
  if (base === "true" || base === ":") return true;
  const found = findShellScript(unwrapped);
  if (found !== null) {
    // Honest identity stub ONLY when the inline script is the final argv token. A
    // shell-wrapped noop with trailing argv fabricates a real argv form (witnessed
    // bypass) — such shapes must fall through to refusal, never loud_skip.
    if (!found.hasTrailingArgv) {
      const trimmed = found.script.trim();
      if (trimmed === "true" || trimmed === ":" || trimmed === "/bin/true" || trimmed === "/usr/bin/true") {
        return true;
      }
    }
  }
  return false;
}

/**
 * Refuse `git*` as a clean-room sync cmd (ELIMINATE-2).
 * `git diff --exit-code` is diagnostic-only via collectGitDiffDiagnostic — never the gate.
 */
export function isGitSyncCmd(cmd: string[] | undefined | null): boolean {
  if (!cmd || cmd.length === 0) return false;
  // Split-string payload crosswalk (witnessed A06 audit 2026-12-15): a payload's
  // EXECUTED argv is unprovable, but its literal text is witnessable — a
  // boundary-delimited git word inside any -S/--split-string payload is a git
  // execution channel and must hit the fallacy law. marketplace-court.ts's
  // capsule gate refuses git* via THIS predicate alone (no orchestrator opaque
  // guard), so `env -S "git diff"` previously unwrapped to an empty tail,
  // returned false here, and rode the capsule double-run digest equality as
  // fabricated determinism evidence — the same fallacy class the ["true"] noop
  // refusal closed for the bare stub. A CLEAN payload does not clear the tail
  // either: env -S PREPENDS payload words and the plain-tail tokens execute
  // after them, so `env -S "FOO=1" git diff` really runs git while the payload
  // witness alone is clean — the payload scan may not early-return past the
  // tail re-scan (witnessed A06 probe 2026-12-17; predicate-only courts
  // marketplace-court.ts:337, igniter-sync.ts:212, ui-layout-court.ts:444,
  // sjira-adapter.ts:469 previously admitted the mixed shape). Non-git
  // payloads AND non-git tails stay outside this predicate's law: the
  // orchestrator's opaque refuse and the capsule's
  // deliberately-arbitrary-real-cmd class are separate and unaffected.
  const payload = opaqueSplitStringPayload(cmd);
  if (payload !== null && GIT_WORD_BOUNDARY_RE.test(payload)) return true;
  const unwrapped = unwrapEnvCmd(cmd);
  if (unwrapped.length === 0) return false;
  const base = basenameOf(unwrapped[0]!).toLowerCase();
  if (base.startsWith("git")) return true;
  const script = extractShellScript(unwrapped);
  if (script !== null && GIT_WORD_BOUNDARY_RE.test(script)) {
    return true;
  }
  return false;
}

export function isIgniterCheckCmd(cmd: string[]): boolean {
  if (!cmd.includes("--check")) return false;
  // env -S argv expansion is unprovable — the tail is not necessarily what executes.
  if (isOpaqueEnvExpansion(cmd)) return false;
  // Shell-wrapped shapes never self-admit: the argv tail after `-c <script>` is inert
  // positional parameters ($0, $1, …), so `sh -c "<payload>" mix ggen_igniter.sync
  // --check` executes only the payload while the `mix …` tokens fabricate a real argv
  // form (witnessed bypass: that shape previously evaluated to kind:"pass"). Only
  // argv-direct / env-wrapped argv-direct checks admit; every wrapper stays refused.
  if (extractShellScript(cmd) !== null) return false;
  // Admission grammar = `mix ggen_igniter.sync --check` (Jobs/C4 primary): bin must
  // actually be mix and the igniter task must sit at argv[1]. Bare `mix --check`, a
  // task-only argv, or `mix other.task ggen_igniter.sync --check` (task demoted to an
  // inert argument) previously self-admitted and fabricated a clean verdict
  // (witnessed admission-vacuity bypass).
  // EXACT grammar, not a token scan: the check has no proof payload (exit-0 alone is
  // the clean verdict), so any argv superset (extra flag, positional scope like
  // `--check lib/`, extra task argument) could alter or scope the check while still
  // fabricating a whole-repo clean (witnessed A06 probe 2026-12-09). The task name
  // itself is exact equality too — a substring scan admitted task-name supersets
  // (`mix ggen_igniter --check`, `mix ggen_igniter.sync_quiet --check`): a sibling
  // task that skips or softens the check would fabricate a whole-repo clean under
  // this gate's exit-0 verdict (witnessed A06 probe 2026-12-09). env/path wrappers
  // unwrap away; nothing else is admitted. The dry-run side is deliberately looser —
  // its pass is bound to the planned_writes proof payload, not the bare exit code.
  const unwrapped = unwrapEnvCmd(cmd);
  if (unwrapped.length !== 3 || basenameOf(unwrapped[0]!) !== "mix") return false;
  return unwrapped[1] === "ggen_igniter.sync" && unwrapped[2] === "--check";
}

/** `ggen sync run --dry-run` (planned_writes JSON contract). */
export function isGgenDryRunCmd(cmd: string[]): boolean {
  // Symmetric with the git crosswalk: env-wrapped and path'd binaries are unwrapped /
  // basename-matched so the admitted secondary check is not false-refused as
  // "unadmitted" (witnessed: `env GGEN_HOME=… ggen sync run --dry-run`). The `sync`
  // subcommand must sit at argv[1] — `ggen other sync --dry-run` is not the admitted
  // grammar, and the default-deny tail refuses it. env -S argv expansion is
  // unprovable — refused before the grammar scan.
  if (isOpaqueEnvExpansion(cmd)) return false;
  const unwrapped = unwrapEnvCmd(cmd);
  if (unwrapped.length < 2) return false;
  if (basenameOf(unwrapped[0]!) !== "ggen") return false;
  if (unwrapped[1] !== "sync") return false;
  const hasDry = unwrapped.includes("--dry-run") || unwrapped.includes("dry-run");
  return hasDry;
}

/**
 * Extract `planned_writes` from ggen dry-run JSON stdout.
 * Returns `null` when the payload is unparseable / missing the key.
 */
export function parsePlannedWrites(stdout: string): unknown[] | null {
  const text = (stdout || "").trim();
  if (!text) return null;
  // Prefer a full-document parse; fall back to last JSON object on the stream.
  const candidates: string[] = [text];
  const lastBrace = text.lastIndexOf("{");
  if (lastBrace > 0) candidates.push(text.slice(lastBrace));
  for (const chunk of candidates) {
    try {
      const parsed = JSON.parse(chunk) as { planned_writes?: unknown };
      if (Array.isArray(parsed.planned_writes)) return parsed.planned_writes;
    } catch {
      /* try next */
    }
  }
  return null;
}

/**
 * Evaluate a completed clean-room check/dry-run invocation against Jobs/C4 law.
 * Noop `true` stubs → LOUD_SKIP (never fake ALIVE).
 */
export function evaluateCleanRoomDrift(cmd: string[], result: RunResult): CleanRoomDriftVerdict {
  // Opaque env -S expansion is checked BEFORE the noop path: `env -S "git diff"`
  // really executes git — a noop loud_skip would mislabel the law and noopStub it
  // (witnessed A06 probe 2026-12-14). Refuse names the actual failure.
  if (isOpaqueEnvExpansion(cmd)) {
    return {
      kind: "refuse",
      exitCode: 1,
      diagnostics: [
        `clean-room refused: env -S/--split-string argv expansion is unanalyzable — the executed command line cannot be proven from argv (got ${JSON.stringify(cmd)}); use mix ggen_igniter.sync --check or ggen sync run --dry-run`
      ]
    };
  }

  if (isNoopCleanRoomCmd(cmd)) {
    return {
      kind: "loud_skip",
      exitCode: 3,
      noopStub: true,
      diagnostics: [
        "clean-room LOUD_SKIP: noop sync cmd (true) is not Jobs/C4 — use mix ggen_igniter.sync --check or ggen sync run --dry-run"
      ]
    };
  }

  if (isGitSyncCmd(cmd)) {
    return {
      kind: "refuse",
      exitCode: 1,
      diagnostics: [
        `clean-room refused: git* sync cmd is the clean-room fallacy (got ${JSON.stringify(cmd)}); use mix ggen_igniter.sync --check or ggen sync run --dry-run`
      ]
    };
  }

  if (isGgenDryRunCmd(cmd)) {
    if (result.status !== 0) {
      return {
        kind: "refuse",
        exitCode: 1,
        diagnostics: [
          `ggen sync dry-run exited ${result.status}: ${(result.stderr || result.stdout).trim().slice(0, 400)}`
        ]
      };
    }
    const planned = parsePlannedWrites(result.stdout);
    if (planned === null) {
      return {
        kind: "blocked",
        exitCode: 2,
        diagnostics: [
          "clean-room SUBJECT_MISSING: ggen sync --dry-run stdout missing parseable planned_writes[]"
        ]
      };
    }
    if (planned.length > 0) {
      return {
        kind: "refuse",
        exitCode: 1,
        diagnostics: [
          `clean-room refused: ggen sync --dry-run planned_writes non-empty (${planned.length})`
        ]
      };
    }
    return {
      kind: "pass",
      exitCode: 0,
      diagnostics: ["ggen sync --dry-run: planned_writes=[] (Jobs/C4 clean)"]
    };
  }

  if (!isIgniterCheckCmd(cmd)) {
    return {
      kind: "refuse",
      exitCode: 1,
      diagnostics: [
        `clean-room refused: unadmitted sync cmd ${JSON.stringify(cmd)} is not Jobs/C4 — use mix ggen_igniter.sync --check or ggen sync run --dry-run`
      ]
    };
  }

  // Igniter --check path (mix ggen_igniter.sync --check).
  if (result.status === 0) {
    return {
      kind: "pass",
      exitCode: 0,
      diagnostics: ["ggen_igniter.sync --check: clean (Jobs/C4)"]
    };
  }
  if (result.status === IGNITER_CHECK_DRIFT_EXIT) {
    return {
      kind: "refuse",
      exitCode: 1,
      diagnostics: [
        `clean-room refused: ggen_igniter.sync --check exit ${IGNITER_CHECK_DRIFT_EXIT} (ontology↔generated drift)`,
        (result.stderr || result.stdout).trim().slice(0, 400)
      ].filter(Boolean)
    };
  }
  return {
    kind: "refuse",
    exitCode: 1,
    diagnostics: [
      `clean-room check exited ${result.status}: ${(result.stderr || result.stdout).trim().slice(0, 400)}`
    ]
  };
}

/**
 * Optional diagnostic only — never refuse. Surfaces unstaged/staged/untracked
 * hints after a Jobs/C4 check for operator triage.
 */
export function collectGitDiffDiagnostic(
  run: (cmd: string[], cwd: string) => RunResult,
  workspaceDir: string,
  paths: string[] = ["."]
): string[] {
  const out: string[] = [];
  const unstaged = run(["git", "diff", "--exit-code", "--", ...paths], workspaceDir);
  if (unstaged.status !== 0) {
    out.push("git-diff diagnostic (non-gating): unstaged changes present");
  }
  const staged = run(["git", "diff", "--cached", "--exit-code", "--", ...paths], workspaceDir);
  if (staged.status !== 0) {
    out.push("git-diff diagnostic (non-gating): staged changes present");
  }
  const untracked = run(
    ["git", "ls-files", "--others", "--exclude-standard", "--", ...paths],
    workspaceDir
  );
  if (untracked.status !== 0 || (untracked.stdout || "").trim().length > 0) {
    out.push("git-diff diagnostic (non-gating): untracked files present");
  }
  return out;
}
