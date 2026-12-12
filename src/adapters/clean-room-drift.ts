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

function unwrapEnvCmd(cmd: string[]): string[] {
  // Repeatedly strip `env` wrappers: `env env git diff` (and `env FOO=1 env git …`)
  // must hit the git crosswalk, not fall through to a misdiagnosed unadmitted refusal.
  // i >= 1 per pass ⇒ each pass strictly shortens the argv ⇒ terminates.
  let cur = cmd;
  while (cur.length > 0 && basenameOf(cur[0]!) === "env") {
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
    if (next.length === 0 || basenameOf(next[0]!) !== "env") return next;
    cur = next;
  }
  return cur;
}

function findShellScript(cmd: string[]): { script: string; hasTrailingArgv: boolean } | null {
  if (cmd.length < 3) return null;
  const base = basenameOf(cmd[0]!);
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
  const unwrapped = unwrapEnvCmd(cmd);
  if (unwrapped.length === 0) return false;
  const base = basenameOf(unwrapped[0]!).toLowerCase();
  if (base.startsWith("git")) return true;
  const script = extractShellScript(unwrapped);
  // Boundary class includes backtick: `git …` command substitution must not evade the gate.
  // Quote chars and `}` (shell expansion) are boundaries too: 'git', "git", ${v}git must not evade.
  // Path prefix before git is any non-space run ending in '/': /usr/bin/git, bin/git,
  // ./bin/git, ~/git — a repo-local git shim must hit the fallacy crosswalk, not the
  // generic unadmitted refusal. gitignore/git-like stay unmatched via the boundary-after class.
  // Case-insensitive: `GIT`/`Git` on a case-insensitive filesystem is still real git and
  // must hit the fallacy crosswalk, not a misdiagnosed unadmitted refusal (witnessed A06 probe).
  if (script !== null && /(^|[;&|(`'"}`\s])(?:[^\s]*\/)?git(?:[\s;&|)'"`}]|$)/i.test(script)) {
    return true;
  }
  return false;
}

export function isIgniterCheckCmd(cmd: string[]): boolean {
  if (!cmd.includes("--check")) return false;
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
  // grammar, and the default-deny tail refuses it.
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
