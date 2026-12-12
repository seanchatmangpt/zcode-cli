/**
 * Compiler-first & ggen_igniter clean-room gate.
 * Upstream-only write scope + ephemeral regeneration + purity guards.
 *
 * Jobs/C4 drift gate: `mix ggen_igniter.sync --check` (exit 0/4) OR
 * `ggen sync run --dry-run` with `planned_writes: []` — never
 * `git diff --exit-code` as refuse (optional `gitDiffDiagnostic` only).
 * LOUD_SKIP when `requireSyncCheck: false` or noop `["true"]` stub.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { minimatch } from "./minimatch-lite.ts";

import type { CourtVerdict, ExitCode, TransitionCourtAdapter } from "./types.ts";
import { standingFromExit } from "./types.ts";
import {
  DEFAULT_CLEAN_ROOM_CHECK_CMD,
  IGNITER_CHECK_DRIFT_EXIT,
  collectGitDiffDiagnostic,
  evaluateCleanRoomDrift,
  isGgenDryRunCmd,
  isGitSyncCmd,
  isIgniterCheckCmd,
  isNoopCleanRoomCmd
} from "./clean-room-drift.ts";

export {
  DEFAULT_CLEAN_ROOM_CHECK_CMD,
  IGNITER_CHECK_DRIFT_EXIT,
  evaluateCleanRoomDrift,
  collectGitDiffDiagnostic,
  isGitSyncCmd
} from "./clean-room-drift.ts";

export const DEFAULT_ALLOWED_MUTATION_GLOBS = [
  "ontology/**/*.ttl",
  "queries/**/*.rq",
  "templates/**/*.eex",
  "templates/**/*.tera",
  "**/*.ttl",
  "**/*.rq",
  "**/*.eex",
  "**/*.tera"
];

export const DEFAULT_FORBID_DOMAIN_WALL_CLOCK = [
  "DateTime.utc_now",
  "NaiveDateTime.utc_now",
  "Date.utc_today",
  "Time.utc_now",
  "System.os_time",
  "System.system_time",
  "System.monotonic_time",
  ":os.system_time",
  ":erlang.system_time",
  "SystemTime::now",
  "Instant::now",
  "chrono::Utc::now",
  // JS/TS needles are bare-name (like the Rust/Elixir forms above), so a bare
  // reference (`const f = Date.now;`) hits the gate exactly like a call — the
  // paren-suffixed form let bare refs evade (witnessed A11 probe 2026-12-09).
  "Date.now",
  "new Date(",
  // Paren-less constructor is valid JS and returns the current wall-clock
  // (`const t = new Date;`) — neither "new Date(" nor "Date.now" catches it
  // (witnessed A11 probe 2026-12-09, OPERATION 0xDEC25 wave 1). The bare
  // `Date()` legacy call form also evades but a "Date()" needle would
  // false-positive on domain identifiers (FormatDate()); recorded as a failed
  // edge — needle list stays false-positive-free API names only.
  "new Date;",
  "performance.now"
];

/** @deprecated Prefer DEFAULT_CLEAN_ROOM_CHECK_CMD from clean-room-drift.ts */
export const DEFAULT_IGNITER_SYNC_CHECK_CMD = DEFAULT_CLEAN_ROOM_CHECK_CMD;

/** @deprecated Prefer IGNITER_CHECK_DRIFT_EXIT from clean-room-drift.ts */
export const IGNITER_SYNC_CHECK_DRIFT_EXIT = IGNITER_CHECK_DRIFT_EXIT;

export interface IgniterSyncOptions {
  allowedMutationGlobs?: string[];
  /**
   * Jobs/C4 drift-gate argv. Default: `mix ggen_igniter.sync --check`.
   * Alternate: `ggen sync run --dry-run` (require `planned_writes: []`).
   * Noop `["true"]` → LOUD_SKIP (never fake ALIVE).
   */
  cleanRoomSyncCmd?: string[];
  /**
   * When false, verifyPostTransition LOUD_SKIPs (exit 3) instead of running
   * the Jobs/C4 check. Default true.
   */
  requireSyncCheck?: boolean;
  /** Attach non-gating git-diff diagnostics after Jobs/C4 check (default false). */
  gitDiffDiagnostic?: boolean;
  forbidGeneratedDirs?: boolean;
  forbidDomainWallClock?: string[];
  /** Paths (relative) to rm -rf before sync (generated trees). */
  generatedTrees?: string[];
  /** Pathspecs for optional git-diff diagnostic only. */
  gitDiffPaths?: string[];
  run?: (cmd: string[], cwd: string) => { status: number | null; stdout: string; stderr: string };
}

export class IgniterSyncCourtAdapter implements TransitionCourtAdapter {
  readonly name = "ggen-igniter";
  private readonly opts: Required<
    Pick<
      IgniterSyncOptions,
      | "allowedMutationGlobs"
      | "cleanRoomSyncCmd"
      | "requireSyncCheck"
      | "gitDiffDiagnostic"
      | "forbidGeneratedDirs"
      | "forbidDomainWallClock"
    >
  > &
    IgniterSyncOptions;

  constructor(opts: IgniterSyncOptions = {}) {
    const requireSyncCheck = opts.requireSyncCheck !== false;
    const gitDiffDiagnostic = opts.gitDiffDiagnostic === true;
    this.opts = {
      allowedMutationGlobs: DEFAULT_ALLOWED_MUTATION_GLOBS,
      cleanRoomSyncCmd: [...DEFAULT_CLEAN_ROOM_CHECK_CMD],
      forbidGeneratedDirs: true,
      forbidDomainWallClock: DEFAULT_FORBID_DOMAIN_WALL_CLOCK,
      generatedTrees: [],
      gitDiffPaths: ["."],
      ...opts,
      requireSyncCheck,
      gitDiffDiagnostic
    };
  }

  async validateWriteScope(files: string[]): Promise<ExitCode> {
    for (const f of files) {
      const norm = f.replace(/\\/g, "/").replace(/^\.\//, "");
      // Paths are workspace-relative by contract (foundry-loop plannedWriteRels):
      // `..` segments and absolute paths escape the workspace and must refuse
      // before the allowlist glob — `**/*.ttl` otherwise matches `../outside/x.ttl`
      // and re-admits an out-of-workspace mutation by suffix alone.
      if (norm.startsWith("/") || norm.split("/").some((seg) => seg === "..")) {
        return 1;
      }
      // Same generated-artifact law as the marketplace court: `generated/` dirs
      // anywhere, plus the codegen file-suffix convention (`x.generated`,
      // `x.generated.ts`, `x_generated.ts`) — a projection named by suffix cannot
      // ride an allowlisted extension glob past the read-only projection law.
      if (/generated\//i.test(norm) || /(?:^|[/_.])generated(?:$|\.)/i.test(norm)) {
        return 1;
      }
      if (/^lib\/fnox_/i.test(norm) || /^test\/fnox_/i.test(norm)) {
        return 1;
      }
      const allowed = this.opts.allowedMutationGlobs.some((g) => minimatch(norm, g));
      if (!allowed) {
        // Readonly probes may touch other paths; mutating court only admits allowlisted globs.
        return 1;
      }
    }
    return 0;
  }

  async verifyPostTransition(workspaceDir: string): Promise<CourtVerdict> {
    const diagnostics: string[] = [];
    const digests: Record<string, string> = {};
    const run =
      this.opts.run ??
      ((cmd, cwd) => {
        const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: "utf8", env: process.env, shell: false });
        return { status: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
      });

    if (!this.opts.requireSyncCheck) {
      return {
        exitCode: 3,
        standing: standingFromExit(3),
        diagnostics: [
          "igniter sync --check skipped — LOUD_SKIP (requireSyncCheck=false; not a git-diff gate)"
        ],
        artifactDigests: digests
      };
    }

    const syncCmd = this.opts.cleanRoomSyncCmd;
    // Refuse git*, noop stubs, and unadmitted non-igniter commands BEFORE any
    // mutation (witnessed A11 probe 2026-12-10: rm -rf of generatedTrees used to
    // run first, so a refused cmd still deleted the trees it would never
    // regenerate — destructive side effect before admission).
    if (
      isGitSyncCmd(syncCmd) ||
      isNoopCleanRoomCmd(syncCmd) ||
      (!isIgniterCheckCmd(syncCmd) && !isGgenDryRunCmd(syncCmd))
    ) {
      const drift = evaluateCleanRoomDrift(syncCmd, { status: 0, stdout: "", stderr: "" });
      diagnostics.push(...drift.diagnostics);
      digests["igniter_sync_check"] = isGitSyncCmd(syncCmd)
        ? "refused:git*"
        : isNoopCleanRoomCmd(syncCmd)
          ? "loud_skip:noop"
          : "refused:unadmitted";
      return {
        exitCode: drift.exitCode,
        standing: standingFromExit(drift.exitCode),
        diagnostics,
        artifactDigests: digests
      };
    }

    for (const tree of this.opts.generatedTrees ?? []) {
      // generatedTrees name the subtrees this court itself deletes with rm -rf —
      // the same workspace-scope law validateWriteScope enforces for planned files
      // applies to the court's own destructive side effect, checked BEFORE any
      // mutation (witnessed A11 audit 2026-12-10: the rm loop dispatched
      // config-supplied paths unvalidated — `../x`, absolute paths, empty strings
      // and "." would delete outside or the workspace root itself).
      const norm = tree.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
      if (
        norm.length === 0 ||
        norm === "." ||
        norm.startsWith("/") ||
        norm.split("/").some((seg) => seg === "..")
      ) {
        diagnostics.push(
          `generatedTrees entry refused (must name a workspace-relative subtree, never the root): ${JSON.stringify(tree)}`
        );
        return { exitCode: 1, standing: "REFUSED", diagnostics, artifactDigests: digests };
      }
      // Validated argv == executed argv: the gate proves `norm` lawful, so rm must
      // dispatch `norm` — a raw `tree` with a trailing slash diverges from the
      // validated form exactly where it changes rm semantics (trailing slash on a
      // symlink final component flips dereference: the court would delete a
      // subject it never validated).
      const rm = run(["rm", "-rf", norm], workspaceDir);
      if (rm.status !== 0) {
        diagnostics.push(`failed to rm -rf ${norm}`);
        return { exitCode: 1, standing: "REFUSED", diagnostics, artifactDigests: digests };
      }
    }
    const sync = run(syncCmd, workspaceDir);
    digests["igniter_sync_check"] = `${sync.status}`;
    const drift = evaluateCleanRoomDrift(syncCmd, sync);
    diagnostics.push(...drift.diagnostics);
    if (drift.kind !== "pass") {
      return {
        exitCode: drift.exitCode,
        standing: standingFromExit(drift.exitCode),
        diagnostics,
        artifactDigests: digests
      };
    }

    if (this.opts.gitDiffDiagnostic) {
      diagnostics.push(
        ...collectGitDiffDiagnostic(run, workspaceDir, this.opts.gitDiffPaths ?? ["."])
      );
    }

    if (this.opts.forbidGeneratedDirs) {
      const found = findGeneratedDirs(workspaceDir);
      if (found.length > 0) {
        diagnostics.push(`forbid_generated_dirs: found ${found.slice(0, 10).join(", ")}`);
        return { exitCode: 1, standing: "REFUSED", diagnostics, artifactDigests: digests };
      }
    }

    const clockHits = findDomainWallClock(workspaceDir, this.opts.forbidDomainWallClock);
    if (clockHits.length > 0) {
      diagnostics.push(
        `domain wall-clock forbidden (inject :now instead): ${clockHits.slice(0, 10).join(", ")}`
      );
      return { exitCode: 1, standing: "REFUSED", diagnostics, artifactDigests: digests };
    }

    return { exitCode: 0, standing: "ALIVE", diagnostics, artifactDigests: digests };
  }
}

export function findGeneratedDirs(root: string): string[] {
  const out: string[] = [];
  // A subtree that cannot be read cannot be proven free of a generated/ dir —
  // record it as a hit (same fail-closed law as findAskQueries /
  // structuralPrivateNamespaceScan), never a silent skip. Mid-walk ENOENT
  // (entry vanished between stat and readdir) leaves nothing to scan → skip.
  const unreadable = (dir: string) => out.push(`${relative(root, dir) || root} (unreadable)`);
  const walk = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      unreadable(dir);
      return;
    }
    for (const name of entries) {
      if (name === ".git" || name === "node_modules" || name === "vendor") continue;
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        unreadable(p);
        continue;
      }
      if (!st.isDirectory()) continue;
      if (name.toLowerCase() === "generated") out.push(relative(root, p) || name);
      else walk(p);
    }
  };
  walk(root);
  return out;
}

export function findDomainWallClock(root: string, needles: string[]): string[] {
  const hits: string[] = [];
  // `templates` is a first-class admitted mutation root (DEFAULT_ALLOWED_MUTATION_GLOBS:
  // templates/**/*.tera, templates/**/*.eex) — a pack-level templates/ dir must be
  // clock-scanned exactly like lib/src, or an admitted mutation escapes the gate.
  const domainRoots = ["lib", "src", "templates"].map((d) => join(root, d)).filter(existsSync);
  // A subtree that cannot be read cannot be proven clock-clean — record it as a
  // hit (same fail-closed law as findGeneratedDirs), never a silent skip.
  // Mid-walk ENOENT (entry vanished) leaves nothing to scan → skip.
  const unreadable = (p: string) => hits.push(`${relative(root, p)} (unreadable)`);
  const walk = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      unreadable(dir);
      return;
    }
    for (const name of entries) {
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
        unreadable(p);
        continue;
      }
      if (st.isDirectory()) {
        if (name.toLowerCase() === "generated") continue;
        walk(p);
      } else if (/\.(ex|exs|eex|heex|tera|rs|ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(name)) {
        // .eex/.heex/.tera templates are inside the allowed mutation globs — a
        // wall clock injected into a template must hit the gate like domain code.
        let text: string;
        try {
          text = readFileSync(p, "utf8");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
          unreadable(p);
          continue;
        }
        for (const n of needles) {
          if (text.includes(n)) hits.push(`${relative(root, p)}:${n}`);
        }
      }
    }
  };
  for (const d of domainRoots) walk(d);
  return hits;
}
