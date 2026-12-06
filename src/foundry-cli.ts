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
  if (!existsSync(tomlPath)) return [];
  const text = readFileSync(tomlPath, "utf8");
  const repos: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*[a-zA-Z0-9_-]+_dir\s*=\s*"([^"]+)"/);
    if (m?.[1] && existsSync(m[1])) {
      repos.push(resolve(m[1]));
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

function detectDefaultTargetFile(repoDir: string): string {
  for (const preferred of ["package.json", "README.md", "Cargo.toml", "mix.exs", "pyproject.toml"]) {
    if (existsSync(join(repoDir, preferred))) {
      return preferred;
    }
  }
  if (existsSync(join(repoDir, ".git"))) {
    const ls = spawnSync("git", ["ls-files"], { cwd: repoDir, encoding: "utf8" });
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
    else if (a === "--repo" && rest[i + 1]) {
      repos.push(resolve(rest[i + 1]!));
      i += 1;
    } else if (a === "--candidates" && rest[i + 1]) {
      candidatesPath = resolve(rest[i + 1]!);
      i += 1;
    } else if (a === "--verify-cmd" && rest[i + 1]) {
      verifyCmdRaw = rest[i + 1]!;
      i += 1;
    } else if (a === "--max-cycles" && rest[i + 1]) {
      const parsed = parsePositiveInt(rest[i + 1]!);
      if (parsed === null) {
        console.error(`Error: --max-cycles expects a positive integer, got: ${rest[i + 1]!}`);
        return 2;
      }
      maxCycles = parsed;
      i += 1;
    } else if (a === "--max-turns" && rest[i + 1]) {
      const parsed = parsePositiveInt(rest[i + 1]!);
      if (parsed === null) {
        console.error(`Error: --max-turns expects a positive integer, got: ${rest[i + 1]!}`);
        return 2;
      }
      maxTurns = parsed;
      i += 1;
    } else if (a === "--timeout-ms" && rest[i + 1]) {
      // 0 disables the stall timeout; otherwise a positive integer (ms).
      const raw = rest[i + 1]!;
      const parsed = raw === "0" ? 0 : parsePositiveInt(raw);
      if (parsed === null) {
        console.error(`Error: --timeout-ms expects a non-negative integer, got: ${raw}`);
        return 2;
      }
      timeoutMsRaw = parsed;
      i += 1;
    } else if (a === "--out-dir" && rest[i + 1]) {
      outDirOverride = resolve(rest[i + 1]!);
      i += 1;
    }
  }

  if (runAll) {
    const tomlRepos = parseAllReposFromToml(resolve(process.cwd(), "zcode-cli.toml"));
    for (const r of tomlRepos) {
      if (!repos.includes(r)) repos.push(r);
    }
  }
  if (repos.length === 0) {
    repos.push(process.cwd());
  }

  const dryRun = !live;
  const autoCommitAlive = autoCommitFlag ?? live;
  const summaries: Array<Record<string, unknown>> = [];
  const exitCodes: ExitCode[] = [];

  for (const repoDir of repos) {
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

    const outDir = outDirOverride
      ? repos.length > 1
        ? join(outDirOverride, basename(repoDir))
        : outDirOverride
      : join(repoDir, ".sjira", "foundry-out");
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
    // Fail-closed default: a live agent that produces no output for 30 minutes is
    // killed as transport backpressure (exit 124) instead of stalling the loop.
    // `--timeout-ms 0` explicitly disables the stall timeout.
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
