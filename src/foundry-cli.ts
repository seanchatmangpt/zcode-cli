/**
 * First-class `zcode foundry` CLI subcommand for HITL-free codebase finishing.
 *
 * Usage:
 *   zcode foundry --repo <path> [--repo <path>...] [--candidates <jsonl>] [--verify-cmd "<cmd>"]
 *                 [--max-cycles <N>] [--max-turns <N>] [--dry-run | --live]
 *                 [--auto-commit | --no-auto-commit] [--out-dir <path>]
 *   zcode foundry --all [--live | --dry-run]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

import {
  createZcodeAgentExecutor,
  detectRepoVerifyCommands,
  loadAdapterRegistryFromToml,
  ReceiptSink,
  RepoVerifierCourtAdapter,
  runFoundryLoop,
  SjiraWorkOrderSource,
  worstExitCode,
  type ExitCode,
  type TransitionCourtAdapter
} from "./adapters/index.ts";

function parseAllReposFromToml(tomlPath: string): string[] {
  // Fail-closed: `--all` with no zcode-cli.toml must be refused, never silently
  // degraded to a cwd single-repo run (witnessed 2026-12-10: `--all` in a bare
  // directory silently ran cwd as a one-repo fleet behind a summary JSON).
  // The caller's catch (runAll block) converts this into the exit-2 refusal.
  if (!existsSync(tomlPath)) {
    throw new Error(`zcode-cli.toml not found at ${tomlPath}`);
  }
  const text = readFileSync(tomlPath, "utf8");
  const repos: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    // Both TOML string styles match: the repo's own TOML parser accepts
    // single-quoted literal strings (parseLiteralString, src/compliance/config.ts),
    // so a `b_dir = '...'` row is valid config — a double-quote-only regex would
    // silently drop it and narrow the fleet behind a green summary (witnessed
    // 2026-12-21, A12 red probe: 2 rows -> 1 summary row, no BLOCKED row).
    const m = line.match(/^\s*[a-zA-Z0-9_-]+_dir\s*=\s*(?:"([^"]+)"|'([^']+)')/);
    // Fail-closed fleet rows: a `_dir` row whose path does not exist must NOT
    // be silently dropped — that would narrow the `--all` fleet behind a green
    // summary (the exact class refused for stray positionals below). The
    // per-repo loop already receipts a missing repo as BLOCKED + exit 2.
    const path = m?.[1] ?? m?.[2];
    if (path) {
      repos.push(resolve(path));
    }
  }
  return [...new Set(repos)];
}

function splitVerifyCmd(raw: string): string[] {
  return raw.trim().split(/\s+/).filter(Boolean);
}

/** Parse a positive-integer CLI flag value; returns null on non-finite / <1 (fail-closed). */
function parsePositiveInt(raw: string): number | null {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 && Number.isInteger(n) ? n : null;
}

/**
 * Next token as a value-taking flag's argument; undefined when missing or
 * flag-like. Fail-closed: `--repo --all` must not swallow the flag as a repo
 * path (runAll silently unset), and `--out-dir --live` must not create a junk
 * directory named `--live` — mirrors `zcode run`'s --out-dir guard.
 */
function flagValue(rest: string[], i: number): string | undefined {
  const v = rest[i + 1];
  return v !== undefined && !v.startsWith("-") ? v : undefined;
}

function detectDefaultTargetFile(repoDir: string): string {
  for (const preferred of ["package.json", "README.md", "Cargo.toml", "mix.exs", "pyproject.toml"]) {
    if (existsSync(join(repoDir, preferred))) {
      return preferred;
    }
  }
  if (existsSync(join(repoDir, ".git"))) {
      // Backpressure parity: a hung git (dead mount, pathological repo) must
      // not stall the loop un-receipted — every other wait in this file is
      // bounded, so this subprocess is too (nonzero/timeout status falls
      // through to the ontology default below).
      const ls = spawnSync("git", ["ls-files"], { cwd: repoDir, encoding: "utf8", timeout: 10_000 });
    if (ls.status === 0) {
      const first = ls.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s.length > 0 && !s.startsWith(".git/") && !s.startsWith("vendor/") && !s.startsWith("node_modules/"));
      if (first) return first;
    }
  }
  return `ontology/FINISH-${basename(repoDir).toUpperCase()}.ttl`;
}

export async function runFoundryCommand(args: string[]): Promise<number | undefined> {
  if (args[0] !== "foundry") return undefined;

  const rest = args.slice(1);
  if (rest.includes("--help") || rest.includes("-h")) {
    console.log(
      [
        "Usage: zcode foundry [--repo <path>]... [--all] [--candidates <jsonl>]",
        "                     [--verify-cmd <cmd>] [--max-cycles <N>] [--max-turns <N>]",
        "                     [--timeout-ms <N>] [--dry-run | --live] [--auto-commit | --no-auto-commit]",
        "                     [--out-dir <path>]"
      ].join("\n")
    );
    return 0;
  }

  const repos: string[] = [];
  let runAll = false;
  let candidatesPath: string | undefined;
  let verifyCmdRaw: string | undefined;
  let maxCycles = 10;
  let maxTurns = 12;
  let timeoutMsRaw: number | undefined;
  let live = false;
  let autoCommitFlag: boolean | undefined;
  let outDirOverride: string | undefined;

  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i]!;
    if (a === "--all") runAll = true;
    else if (a === "--live") live = true;
    else if (a === "--dry-run") live = false;
    else if (a === "--auto-commit") autoCommitFlag = true;
    else if (a === "--no-auto-commit") autoCommitFlag = false;
    else if (a === "--repo" && flagValue(rest, i)) {
      repos.push(resolve(flagValue(rest, i)!));
      i += 1;
    } else if (a === "--candidates" && flagValue(rest, i)) {
      candidatesPath = resolve(flagValue(rest, i)!);
      i += 1;
    } else if (a === "--verify-cmd" && flagValue(rest, i)) {
      // Fail-closed: a whitespace-only --verify-cmd tokenizes to zero commands,
      // so `[splitVerifyCmd(v)]` = [[]] would still construct a repo-verifier
      // court (length 1 bypasses the adapter's detection fallback) whose first
      // live post-transition run throws ERR_INVALID_ARG_TYPE on
      // spawnSync(undefined, ...) — refuse at parse time instead of burning an
      // agent transition into a cryptic BLOCKED row (mirrors the requires-a-value
      // guard below).
      const v = flagValue(rest, i)!;
      if (splitVerifyCmd(v).length === 0) {
        console.error("Error: --verify-cmd requires a non-empty command");
        return 2;
      }
      verifyCmdRaw = v;
      i += 1;
    } else if (a === "--max-cycles" && rest[i + 1] !== undefined) {
      // Numeric flags take any next token as the candidate value: a number can
      // never be mistaken for a swallowed flag/path because parsePositiveInt
      // validates it or the whole invocation is refused. Gating flag-like
      // tokens here would emit the misleading "requires a value" for
      // `--max-cycles -3` (a value WAS supplied — it is just invalid); the
      // precise validator refusal names the actual token instead. Non-numeric
      // flags keep the strict flagValue guard (`--repo --all` must not swallow
      // the flag as a repo path).
      const parsed = parsePositiveInt(rest[i + 1]!);
      if (parsed === null) {
        console.error(`Error: --max-cycles expects a positive integer, got: ${rest[i + 1]!}`);
        return 2;
      }
      maxCycles = parsed;
      i += 1;
    } else if (a === "--max-turns" && rest[i + 1] !== undefined) {
      // Same numeric-candidate rule as --max-cycles above.
      const parsed = parsePositiveInt(rest[i + 1]!);
      if (parsed === null) {
        console.error(`Error: --max-turns expects a positive integer, got: ${rest[i + 1]!}`);
        return 2;
      }
      maxTurns = parsed;
      i += 1;
    } else if (a === "--timeout-ms" && rest[i + 1] !== undefined) {
      // 0 disables the stall timeout; otherwise a positive integer (ms). Same
      // numeric-candidate rule as --max-cycles above: `--timeout-ms -1` reaches
      // the validator and is refused precisely, not with "requires a value".
      const raw = rest[i + 1]!;
      const parsed = raw === "0" ? 0 : parsePositiveInt(raw);
      if (parsed === null) {
        console.error(`Error: --timeout-ms expects a non-negative integer, got: ${raw}`);
        return 2;
      }
      // Node timers collapse delays > 2^31-1 ms to 1 ms: a huge --timeout-ms
      // would SIGTERM every invocation instantly instead of "never timing out".
      // Fail closed rather than silently converting the cap into its opposite.
      if (parsed > 2_147_483_647) {
        console.error(`Error: --timeout-ms must be <= 2147483647 (node timer cap), got: ${raw}`);
        return 2;
      }
      timeoutMsRaw = parsed;
      i += 1;
    } else if (a === "--out-dir" && flagValue(rest, i)) {
      outDirOverride = resolve(flagValue(rest, i)!);
      i += 1;
    } else if (
      a === "--repo" ||
      a === "--candidates" ||
      a === "--verify-cmd" ||
      a === "--max-cycles" ||
      a === "--max-turns" ||
      a === "--timeout-ms" ||
      a === "--out-dir"
    ) {
      // Fail-closed: a value-taking flag with no value must be refused, not
      // silently dropped (--repo as last arg would retarget cwd; --timeout-ms
      // as last arg would silently restore the 30-minute stall default).
      console.error(`Error: ${a} requires a value`);
      return 2;
    } else if (a.startsWith("-")) {
      // Fail-closed: an unrecognized flag (e.g. a mistyped --no-autocommit)
      // must be refused, never silently dropped — a dropped --no-auto-commit
      // would silently enable auto-commit in live mode via `?? live`
      // (mirrors `zcode run`'s unknown-flag refusal).
      console.error(`Error: unknown flag: ${a}`);
      return 2;
    } else {
      // Fail-closed: an unexpected positional argument must be refused, never
      // silently dropped — a dropped second repo path would silently narrow a
      // multi-repo run to one repo behind a green summary (mirrors `zcode run`'s
      // unexpected-argument refusal).
      console.error(`Error: unexpected extra argument: ${a}`);
      return 2;
    }
  }

  if (runAll) {
    let tomlRepos: string[];
    try {
      tomlRepos = parseAllReposFromToml(resolve(process.cwd(), "zcode-cli.toml"));
    } catch (err) {
      // Fail-closed: an unreadable zcode-cli.toml (EISDIR/EACCES — witnessed
      // 2026-12-08: a directory named zcode-cli.toml crashed the CLI at
      // foundry-cli.ts:30 with no summary JSON) must be refused with exit 2,
      // never silently degraded to cwd (wrong-repo drift), never crashed
      // un-receipted (mirrors the per-repo BLOCKED path below).
      console.error(
        `Error: cannot read zcode-cli.toml for --all: ${err instanceof Error ? err.message : String(err)}`
      );
      return 2;
    }
    for (const r of tomlRepos) {
      if (!repos.includes(r)) repos.push(r);
    }
  }
  if (repos.length === 0) {
    if (runAll) {
      // Fail-closed: `--all` over a VALID zcode-cli.toml with zero `*_dir` rows
      // resolves to an empty fleet. Falling back to cwd here would silently
      // degrade the fleet intent into a single-repo cwd run behind a summary
      // JSON (witnessed 2026-12-13 probe: cwd appeared as the only repo row) —
      // the same class refused above for a missing toml, one gate later. An
      // empty fleet is a refusal, never a retarget. `--all --repo X` still
      // runs X (explicit repos survive the empty merge).
      console.error(
        `Error: --all resolved to an empty fleet: no *_dir rows in ${resolve(process.cwd(), "zcode-cli.toml")}`
      );
      return 2;
    }
    repos.push(process.cwd());
  }

  // Fleet dedupe (mirrors the --all merge above): a repeated --repo path must
  // not run the same repo twice behind a doubled summary (witnessed 2026-12-13
  // probe: two identical rows; in live mode the second pass burns a duplicate
  // agent loop and overwrites the first's ledger/sink receipts).
  const fleet = [...new Set(repos)];

  // Per-row receipt namespaces already claimed under --out-dir. Two fleet rows
  // sharing a basename (/p1/team, /p2/team) previously shared
  // outDirOverride/<basename>: the second row silently overwrote the first's
  // ledger/sink/loop_receipt receipts (witnessed 2026-12-15, A12 probe: both
  // summary rows cited the identical loopReceipt path; one out/dup tree for two
  // repos — the same silent-overwrite class as the repeated-`--repo` dedupe).
  const usedOutNames = new Set<string>();

  const dryRun = !live;
  const autoCommitAlive = autoCommitFlag ?? live;
  const summaries: Array<Record<string, unknown>> = [];
  const exitCodes: ExitCode[] = [];

  for (const repoDir of fleet) {
    if (!existsSync(repoDir)) {
      exitCodes.push(2);
      summaries.push({
        repo: repoDir,
        aggregateStanding: "BLOCKED",
        exitCode: 2,
        detail: `repo does not exist: ${repoDir}`
      });
      continue;
    }

    // Row namespace under --out-dir: first row with a given basename keeps it;
    // a later colliding row falls back to basename + "_" + sanitized full repo
    // path (then _2, _3, … on pathological sanitize-identical paths), so every
    // fleet row's receipts stay addressable. Distinct basenames and the
    // single-repo fleet (direct-override, no subdir) are unchanged.
    let rowName = "";
    if (fleet.length > 1) {
      const base = basename(repoDir);
      rowName = base;
      if (usedOutNames.has(base)) {
        const suffix = repoDir.replace(/[^a-zA-Z0-9._-]+/g, "_");
        rowName = `${base}_${suffix}`;
        for (let n = 2; usedOutNames.has(rowName); n += 1) {
          rowName = `${base}_${suffix}_${n}`;
        }
      }
      usedOutNames.add(rowName);
    }
    const outDir = outDirOverride
      ? // Namespacing follows the fleet actually run (post-dedupe), never the
        // pre-dedupe parse list: after the duplicate-`--repo` dedupe below, a
        // one-repo fleet with --out-dir writes receipts directly under the
        // override, matching its one-row summary (no phantom basename subdir).
        fleet.length > 1
        ? join(outDirOverride, rowName)
        : outDirOverride
      : join(repoDir, ".sjira", "foundry-out");
    try {
      mkdirSync(outDir, { recursive: true });

      const effectiveCandidates =
        candidatesPath ??
        (() => {
          const autoPath = join(outDir, "candidates.jsonl");
          if (!existsSync(autoPath)) {
            writeFileSync(
              autoPath,
              `${JSON.stringify({
                id: `FINISH-${basename(repoDir).toUpperCase()}`,
                label: `Finish and verify ${basename(repoDir)} cleanly without HITL`,
                objectType: "WorkOrder",
                standing: "UNKNOWN",
                targetFile: detectDefaultTargetFile(repoDir)
              })}\n`
            );
          }
          return autoPath;
        })();

      const verifyCommands = verifyCmdRaw
        ? [splitVerifyCmd(verifyCmdRaw)]
        : detectRepoVerifyCommands(repoDir);

      // Live call path for buildAdapterRegistry: TOML [adapters.*] → courts
      // (including ui-layout-court). Dry-run keeps Gall spine court-free.
      const tomlPath = resolve(process.cwd(), "zcode-cli.toml");
      const loaded = loadAdapterRegistryFromToml(tomlPath, { cwd: repoDir });
      const courts: TransitionCourtAdapter[] = dryRun ? [] : [...loaded.registry.courts];
      if (verifyCommands.length > 0 && !dryRun) {
        const already = courts.some((c) => c.name === "repo-verifier");
        if (!already) {
          courts.push(new RepoVerifierCourtAdapter({ commands: verifyCommands }));
        }
      }

      // Run-local sjira paths (candidates/outDir) always win over TOML env defaults.
      const source = new SjiraWorkOrderSource({
        cwd: repoDir,
        candidatesPath: effectiveCandidates,
        ledgerPath: join(outDir, "ledger.jsonl"),
        outDir,
        enforceMinGgenAncestor: false
      });

      const sink = new ReceiptSink({
        ledgerPath: join(outDir, "sink-ledger.jsonl"),
        outDir,
        dfcmReceiptPath: join(outDir, "dfcm-receipt.json"),
        cwd: repoDir,
        enforceTwinParity: loaded.receiptSink.enforceTwinParity,
        twinParitySelfTestCmd: loaded.receiptSink.twinParitySelfTestCmd
      });

      const priorDiagnostics = new Map<string, string>();
      // Fail-closed default: a live agent invocation is killed after 30 minutes
      // wall-clock (SIGTERM, then SIGKILL) as transport backpressure (exit 124)
      // instead of stalling the loop. `--timeout-ms 0` explicitly disables the cap.
      const executorTimeoutMs = timeoutMsRaw ?? 1_800_000;
      const executor = dryRun
        ? undefined
        : createZcodeAgentExecutor({
            workspaceDir: repoDir,
            maxTurns,
            ...(executorTimeoutMs > 0 ? { timeoutMs: executorTimeoutMs } : {}),
            logDir: join(outDir, "logs"),
            repoInstructions: verifyCommands.map((c) => c.join(" ")).join(" && "),
            priorDiagnostics
          });

      const result = await runFoundryLoop({
        source,
        courts,
        sink,
        workspaceDir: repoDir,
        dryRun,
        sandbox: dryRun,
        maxCycles: dryRun ? 1 : maxCycles,
        maxSameSignatureRetries: loaded.engine.maxRemediationAttempts,
        untilDrained: true,
        transactionalRollback: !dryRun,
        autoCommitAlive,
        priorDiagnostics,
        executor,
        candidatesPath: effectiveCandidates,
        outputDir: join(outDir, "ocel")
      });

      exitCodes.push(result.exitCode);
      summaries.push({
        repo: repoDir,
        dryRun,
        aggregateStanding: result.aggregateStanding,
        exitCode: result.exitCode,
        converged: result.converged,
        retryBudgetExhausted: result.retryBudgetExhausted,
        cycles: result.cycles.length,
        commitsCreated: result.commitsCreated,
        loopReceipt: join(outDir, "loop_receipt.json")
      });
    } catch (err) {
      // Fail-closed receipt: a thrown repo loop (malformed TOML registry,
      // unreadable candidates, sink write failure) must still produce a BLOCKED
      // summary row and exit 2 instead of crashing the CLI with no summary JSON
      // (mirrors `zcode run`'s BLOCKED receipt path).
      exitCodes.push(2);
      summaries.push({
        repo: repoDir,
        dryRun,
        aggregateStanding: "BLOCKED",
        exitCode: 2,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  const finalExit = worstExitCode(exitCodes);
  console.log(
    JSON.stringify(
      {
        mode: dryRun ? "dry-run" : "live",
        exitCode: finalExit,
        repos: summaries
      },
      null,
      2
    )
  );
  return finalExit;
}
