import { describe, expect, mock, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  checkChatman5Structural,
  checkReceiptIntegrity,
} from "../scripts/validate-receipts.ts";
import { createZcodeAgentExecutor } from "../src/adapters/zcode-executor.ts";

function initTempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "zcode-hitl-free-"));
  writeFileSync(join(dir, "state.txt"), "broken\n");
  const gitOpts = { cwd: dir, timeout: 15_000 };
  execFileSync("git", ["init"], gitOpts);
  execFileSync("git", ["config", "user.email", "foundry@local"], gitOpts);
  execFileSync("git", ["config", "user.name", "Foundry"], gitOpts);
  execFileSync("git", ["add", "-A"], gitOpts);
  execFileSync("git", ["commit", "-m", "initial"], gitOpts);
  return dir;
}

describe("HITL-free foundry loop (Chicago zero-mock)", () => {
  test("zcode foundry --dry-run CLI subprocess runs cleanly on a real repo", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      // Honest standing: dry-run sandbox is PARTIAL_ALIVE (exit 2, never fake ALIVE exit 0).
      expect(r.status).toBe(2);
      const parsed = JSON.parse(r.stdout) as { mode: string; repos: Array<{ aggregateStanding: string }> };
      expect(parsed.mode).toBe("dry-run");
      expect(parsed.repos[0]?.aggregateStanding).toBe("PARTIAL_ALIVE");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("ERRC RAISE (Fix-20-ValidateReceipts): rejects malformed replay.commands and non-enum standing values", () => {
    const baseReceipt = {
      identity: {
        subject: "WO-20",
        repo: "zcode-cli",
        subject_sha: "a".repeat(40),
        base_sha: "b".repeat(40),
      },
      authority: {
        ceiling: "CONSTRUCT",
        grant: "lease-1",
        actor: "foundry",
      },
      consequence: {
        commits: [],
        files_changed: ["scripts/validate-receipts.ts"],
        remote_effects: [],
      },
      replay: {
        commands: [{ cmd: "bun test", exit: 0 }],
      },
      standing: {
        value: "ALIVE",
        derived_from: "bun test @ aaaa",
      },
    };

    // Valid baseline passes both structural and integrity checks
    expect(checkChatman5Structural(baseReceipt)).toEqual([]);
    expect(
      checkReceiptIntegrity("synthetic.json", {
        raw: JSON.stringify(baseReceipt),
        shaExists: () => true,
      }),
    ).toEqual([]);

    // 1. Non-enum standing value rejected by checkChatman5Structural
    const badStanding = {
      ...baseReceipt,
      standing: { value: "MOSTLY_FINE", derived_from: "bun test" },
    };
    const standingErrs = checkChatman5Structural(badStanding);
    expect(standingErrs.some((e) => e.includes("standing.value") && e.includes("MOSTLY_FINE"))).toBe(true);

    // 2. Non-record entry in replay.commands rejected by both structural and integrity checks
    const nonRecordCmd = {
      ...baseReceipt,
      replay: { commands: ["bun test"] },
    };
    expect(
      checkChatman5Structural(nonRecordCmd).some((e) => e.includes("replay.commands[0]: must be an object")),
    ).toBe(true);
    const nonRecordFindings = checkReceiptIntegrity("synthetic.json", {
      raw: JSON.stringify(nonRecordCmd),
      shaExists: () => true,
    });
    expect(nonRecordFindings.some((f) => f.rule === "MALFORMED_REPLAY_COMMAND")).toBe(true);

    // 3. Non-integer exit (e.g. string "0" or float 0.5) and empty cmd rejected by both checks
    const badExitCmd = {
      ...baseReceipt,
      replay: { commands: [{ cmd: "", exit: "0" }] },
    };
    const badExitErrs = checkChatman5Structural(badExitCmd);
    expect(badExitErrs.some((e) => e.includes("replay.commands[0].cmd"))).toBe(true);
    expect(badExitErrs.some((e) => e.includes("replay.commands[0].exit"))).toBe(true);
    const badExitFindings = checkReceiptIntegrity("synthetic.json", {
      raw: JSON.stringify(badExitCmd),
      shaExists: () => true,
    });
    expect(badExitFindings.filter((f) => f.rule === "MALFORMED_REPLAY_COMMAND").length).toBe(2);
  });

  test("G06-G12 default foundry candidates.jsonl includes valid targetFile scope for --live mode", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      const autoCandidatesPath = join(repo, ".sjira", "foundry-out", "candidates.jsonl");
      expect(existsSync(autoCandidatesPath)).toBe(true);
      const row = JSON.parse(readFileSync(autoCandidatesPath, "utf8").trim()) as {
        id: string;
        targetFile?: string;
      };
      expect(typeof row.targetFile).toBe("string");
      expect(row.targetFile!.length).toBeGreaterThan(0);
      expect(row.targetFile).toBe("state.txt");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);
});

describe("A12 audit: foundry flag parsing + zcode-executor backpressure/timeout (real subprocesses)", () => {
  test("fail-closed: unknown foundry flag is refused, never silently dropped", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--no-autocommit", "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      // Pre-fix this typo was silently dropped and the dry-run ran to
      // completion (stdout summary, empty stderr); refusal must preempt it.
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: unknown flag: --no-autocommit");
      expect(r.stdout).toBe("");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("zcode-executor timeout: real SIGTERM kill yields exitCode 124 + transportBackpressure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-timeout-"));
    try {
      // Real long-lived child: stays alive until the executor's stall timer
      // SIGTERMs it (node has no default SIGTERM handler, so it dies).
      const sleeper = join(dir, "sleeper.js");
      writeFileSync(sleeper, "setTimeout(() => {}, 30000);\n");
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: sleeper,
        runtimeBin: "node",
        timeoutMs: 300,
        maxTurns: 1
      });
      const outcome = await exec({ id: "t-timeout", label: "timeout probe", silent: false, objectType: "WorkOrder" });
      expect(outcome.ok).toBe(false);
      expect(outcome.exitCode).toBe(124);
      expect(outcome.transportBackpressure).toBe(true);
      expect(outcome.errorSignature).toBe("t-timeout:transport_backpressure");
      expect(outcome.detail).toBe("zcode-agent-timeout");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor backpressure classification on real nonzero exits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-bp-"));
    try {
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "child.js"),
        runtimeBin: "node",
        maxTurns: 1
      });
      const t = { id: "t-bp", label: "bp probe", silent: false, objectType: "WorkOrder" };

      // Transport-flavored failure (rate-limit signature on stderr) -> AIMD re-queue signal.
      writeFileSync(join(dir, "child.js"), "console.error('ProviderBusinessError rate_limit_error 429'); process.exit(3);\n");
      const bp = await exec(t);
      expect(bp.ok).toBe(false);
      expect(bp.exitCode).toBe(3);
      expect(bp.transportBackpressure).toBe(true);
      expect(bp.errorSignature).toBe("t-bp:transport_backpressure");

      // Plain non-transport failure -> no backpressure signal, no signature.
      writeFileSync(join(dir, "child.js"), "console.error('plain compile failure'); process.exit(3);\n");
      const ctrl = await exec(t);
      expect(ctrl.ok).toBe(false);
      expect(ctrl.exitCode).toBe(3);
      expect(ctrl.transportBackpressure).toBeFalsy();
      expect(ctrl.errorSignature).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed receipt: non-string workflow id must not crash `zcode run` without a receipt", () => {
    // Pre-fix falsifier (witnessed 2026-12-08): {"id": 123} reached
    // `(doc.id || "workflow").replace(...)` at src/run-cli.ts:106 — outside the
    // fail-closed guard — and the uncaught TypeError exited 1 with NO
    // run_receipt.json, violating the receipt contract at run-cli.ts:109-113.
    const dir = mkdtempSync(join(tmpdir(), "zcode-hitl-free-id-"));
    const outDir = join(dir, "out");
    try {
      // Valid powl (tau = silent transition, no executor invocation) is required
      // to pass JSON.parse + validatePowlTree and reach the unguarded dirId line.
      writeFileSync(join(dir, "wf.json"), `{"id": 123, "powl": {"kind": "tau", "id": "t1"}}\n`);
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "run", join(dir, "wf.json"), "--out-dir", outDir], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      // Fail-closed contract: the CLI must produce a receipt, not die without one.
      expect(r.stderr).not.toContain("TypeError");
      expect(r.status).toBe(0);
      const parsed = JSON.parse(r.stdout) as { schema: string; standing: string; outDir: string };
      expect(parsed.schema).toBe("zcode.powl.run_receipt/1");
      expect(parsed.standing).toBe("ALIVE");
      const receiptPath = join(outDir, "run_receipt.json");
      expect(existsSync(receiptPath)).toBe(true);
      const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as { standing: string };
      expect(receipt.standing).toBe("ALIVE");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: unreadable zcode-cli.toml is refused by --all, never crashed un-receipted", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zcode-foundry-a12-toml-"));
    const repo = initTempGitRepo();
    try {
      // A directory named zcode-cli.toml passes existsSync but throws EISDIR on
      // readFileSync (witnessed 2026-12-08 crash at foundry-cli.ts:30 via the
      // --all path: raw stack trace, no summary JSON, no receipt).
      mkdirSync(join(scratch, "zcode-cli.toml"));
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--all", "--dry-run"], {
        cwd: scratch,
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: cannot read zcode-cli.toml for --all");
      expect(r.stdout).toBe("");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("zcode-executor receipt survives unwritable transition log (fail-loud, not fail-dead)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-log-"));
    const logDir = join(dir, "logs");
    mkdirSync(logDir);
    chmodSync(logDir, 0o555); // read-only dir: real EACCES on the async log open
    const errSpy = mock((_fmt?: unknown) => {});
    const origErr = console.error;
    console.error = errSpy;
    try {
      writeFileSync(join(dir, "child.js"), "console.log('ok stdout'); process.exit(0);\n");
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "child.js"),
        runtimeBin: "node",
        logDir,
        maxTurns: 1
      });
      // Pre-fix under node the unhandled stream 'error' crashed rc=1 with the
      // outcome never landing; the receipt contract must survive log loss.
      const t = { id: "t-logloss", label: "log-loss probe", silent: false, objectType: "WorkOrder" };
      const outcome = await exec(t);
      expect(outcome.ok).toBe(true);
      expect(outcome.exitCode).toBe(0);
      expect(outcome.detail).toBe("zcode-agent-ok");
      // Fail-loud contract: the telemetry loss is disclosed on stderr exactly once.
      expect(errSpy.mock.calls.length).toBe(1);
      expect(String(errSpy.mock.calls[0]?.[0])).toContain("telemetry degraded");
    } finally {
      console.error = origErr;
      chmodSync(logDir, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor transition log captures child output on the happy path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-logok-"));
    const logDir = join(dir, "logs");
    try {
      writeFileSync(join(dir, "child.js"), "console.log('marker-ok'); process.exit(0);\n");
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "child.js"),
        runtimeBin: "node",
        logDir,
        maxTurns: 1
      });
      const t = { id: "t-logok", label: "log-ok probe", silent: false, objectType: "WorkOrder" };
      const outcome = await exec(t);
      expect(outcome.ok).toBe(true);
      // Real file content: the per-transition log must carry the child's stdout.
      const logText = readFileSync(join(logDir, "t-logok.log"), "utf8");
      expect(logText).toContain("marker-ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed receipt: invalid orchestrator knob yields BLOCKED receipt, not crash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-hitl-free-knob-"));
    const outDir = join(dir, "out");
    try {
      // SignatureRetryLimiter refuses maxRetriesPerSignature < 1 with a typed
      // ComplianceRefusalError; run-cli's fail-closed guard must convert that
      // refusal into a BLOCKED run_receipt.json instead of an un-receipted crash.
      writeFileSync(
        join(dir, "wf.json"),
        `{"id": "knob-probe", "powl": {"kind": "tau", "id": "t1"}, "orchestrator": {"maxRetriesPerSignature": 0}}\n`
      );
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "run", join(dir, "wf.json"), "--out-dir", outDir], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      const receiptPath = join(outDir, "run_receipt.json");
      expect(existsSync(receiptPath)).toBe(true);
      const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as { standing: string };
      expect(receipt.standing).toBe("BLOCKED");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: unexpected positional argument to foundry is refused, never silently dropped", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      // Pre-fix the stray positional fell through the parser: a multi-repo
      // intent (`--repo r1 r2`) silently narrowed to one repo behind a green
      // summary. `zcode run` already refuses extras; foundry must mirror it.
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--repo", repo, "repo-two"], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: unexpected extra argument: repo-two");
      expect(r.stdout).toBe("");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("fail-closed: --timeout-ms beyond the node timer cap is refused (would collapse to 1 ms SIGTERM)", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      // Pre-fix falsifier: node collapses timer delays > 2^31-1 ms to 1 ms, so
      // a huge "never time out" knob silently became "SIGTERM every invocation
      // instantly" (exit 124 on every transition, loop never advances).
      const r = spawnSync(
        "bun",
        [binPath, "foundry", "--dry-run", "--timeout-ms", "2147483648", "--repo", repo],
        {
          cwd: resolve(import.meta.dir, ".."),
          encoding: "utf8",
          timeout: 15_000
        }
      );
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: --timeout-ms must be <= 2147483647");
      expect(r.stdout).toBe("");
      // Boundary acceptance: exactly the cap is a legal value and must reach
      // the honest dry-run standing instead of the argument refusal.
      const ok = spawnSync(
        "bun",
        [binPath, "foundry", "--dry-run", "--timeout-ms", "2147483647", "--repo", repo],
        {
          cwd: resolve(import.meta.dir, ".."),
          encoding: "utf8",
          timeout: 15_000
        }
      );
      expect(ok.status).toBe(2);
      expect(ok.stderr).not.toContain("--timeout-ms");
      const parsed = JSON.parse(ok.stdout) as { repos: Array<{ aggregateStanding: string }> };
      expect(parsed.repos[0]?.aggregateStanding).toBe("PARTIAL_ALIVE");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 40_000);

  test("fail-closed: --timeout-ms 0 is the documented disable, not an argument refusal", () => {
    const repo = initTempGitRepo();
    try {
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      // Contract (foundry-cli.ts --timeout-ms): exactly 0 disables the stall
      // cap. A regression that refuses 0 would silently force every fleet run
      // back under the 30-minute default; one that treats 0 as falsy-missing
      // would do the same behind the `?? 1_800_000` fallback.
      const r = spawnSync("bun", [binPath, "foundry", "--dry-run", "--timeout-ms", "0", "--repo", repo], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).not.toContain("timeout-ms");
      const parsed = JSON.parse(r.stdout) as { repos: Array<{ aggregateStanding: string }> };
      expect(parsed.repos[0]?.aggregateStanding).toBe("PARTIAL_ALIVE");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("zcode run parse refusals: forbidden --dry-run, unknown flag, valueless --out-dir, extra positional", () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-run-a12-parse-"));
    try {
      // Audit falsifier (A12): `zcode run`'s parse-refusal boundaries had zero
      // subprocess coverage — a regression here silently restores the
      // dropped-safety-flag class (a refused intent silently running LIVE).
      writeFileSync(join(dir, "wf.json"), `{"id": "parse-probe", "powl": {"kind": "tau", "id": "t1"}}\n`);
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const spawnRun = (extraArgs: string[]) =>
        spawnSync("bun", [binPath, "run", join(dir, "wf.json"), ...extraArgs], {
          cwd: resolve(import.meta.dir, ".."),
          encoding: "utf8",
          timeout: 15_000
        });

      // 1. --dry-run is forbidden: executions must be live, refusal preempts any run.
      const dr = spawnRun(["--dry-run"]);
      expect(dr.status).toBe(2);
      expect(dr.stderr).toContain("--dry-run is forbidden");
      expect(dr.stdout).toBe("");

      // 2. Unknown flag (mistyped --dry_run) refused, never silently dropped.
      const unk = spawnRun(["--dry_run"]);
      expect(unk.status).toBe(2);
      expect(unk.stderr).toContain("Error: unknown flag: --dry_run");
      expect(unk.stdout).toBe("");

      // 3. --out-dir with no value refused, never silently defaulted.
      const noVal = spawnRun(["--out-dir"]);
      expect(noVal.status).toBe(2);
      expect(noVal.stderr).toContain("Error: --out-dir requires a value");

      // 4. Flag-like --out-dir value refused: swallowing "--dry-run" as a path
      //    would convert the forbidden intent into a junk dir and run live
      //    (regression bites on exit status + refusal message, never silently).
      const flagLike = spawnRun(["--out-dir", "--dry-run"]);
      expect(flagLike.status).toBe(2);
      expect(flagLike.stderr).toContain("Error: --out-dir requires a value");

      // 5. Extra positional refused: a second workflow path would silently
      //    narrow a two-workflow intent to one behind a green receipt.
      const extra = spawnRun([join(dir, "wf2.json")]);
      expect(extra.status).toBe(2);
      expect(extra.stderr).toContain("Error: unexpected extra argument:");
      expect(extra.stdout).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25_000);

  test("zcode-executor continuation survives >512KiB output (sessionId captured from head window)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-head-"));
    try {
      // First invocation: sessionId in the stream-json init line FIRST, then
      // 600 KiB of stream output that evicts it from the 512 KiB tail, then the
      // max-turns failure at the end. Second invocation (--resume): exits 0.
      const child = join(dir, "child.js");
      writeFileSync(
        child,
        [
          "const fs = require('fs');",
          "if (fs.existsSync('resumed.marker')) { console.log('resumed-ok'); process.exit(0); }",
          "fs.writeFileSync('resumed.marker', '1');",
          "console.log('{\"type\":\"system\",\"sessionId\":\"sess-a12-head\"}');",
          "process.stdout.write('x'.repeat(600 * 1024) + '\\n');",
          "console.log('error_max_turns: Reached maximum number of turns');",
          // exitCode (not process.exit): process.exit with ~536KiB still queued on
          // the pipe discards the max-turns line (witnessed 2026-12-09: grep -c
          // error_max_turns = 0 through a pipe), so the executor honestly saw a
          // truncated plain failure and never resumed. Letting node flush makes
          // the fixture deterministic on any runtime.
          "process.exitCode = 3;"
        ].join("\n") + "\n"
      );
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: child,
        runtimeBin: "node",
        maxTurns: 1,
        maxContinuations: 1
      });
      const t = { id: "t-head", label: "head-window probe", silent: false, objectType: "WorkOrder" };
      const outcome = await exec(t);
      // Pre-fix, the 600 KiB tail evicted the init line: sessionId was never
      // captured, the resume continuation silently never ran (exactly one
      // child invocation, ok=false with no marker file).
      expect(existsSync(join(dir, "resumed.marker"))).toBe(true);
      expect(outcome.ok).toBe(true);
      expect(outcome.exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor timeout never routes into --resume continuation (backpressure ≠ max-turns)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-tmo-resume-"));
    try {
      // Boundary: a run that emits the sessionId AND an error_max_turns line,
      // then hangs. The close handler must classify the SIGTERM timeout FIRST
      // (exit 124 backpressure → AIMD re-queue); a resume continuation here
      // would resurrect a run the transport already rejected.
      const child = join(dir, "child.js");
      writeFileSync(
        child,
        [
          "const fs = require('fs');",
          "if (fs.existsSync('started.marker')) {",
          "  fs.writeFileSync('resumed.marker', '1'); console.log('resumed-ok'); process.exit(0);",
          "}",
          "fs.writeFileSync('started.marker', '1');",
          "console.log('{\"type\":\"system\",\"sessionId\":\"sess-a12-tmo\"}');",
          "console.log('error_max_turns: Reached maximum number of turns');",
          "setInterval(() => {}, 1000);"
        ].join("\n") + "\n"
      );
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: child,
        runtimeBin: "node",
        timeoutMs: 300,
        maxTurns: 1,
        maxContinuations: 1
      });
      const outcome = await exec({ id: "t-tmo-resume", label: "timeout-vs-resume probe", silent: false, objectType: "WorkOrder" });
      expect(outcome.ok).toBe(false);
      expect(outcome.exitCode).toBe(124);
      expect(outcome.transportBackpressure).toBe(true);
      expect(outcome.errorSignature).toBe("t-tmo-resume:transport_backpressure");
      expect(outcome.detail).toBe("zcode-agent-timeout");
      // The resume branch (started.marker present on a second invocation) must
      // never have run: transport backpressure is not a max-turns continuation.
      expect(existsSync(join(dir, "resumed.marker"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor SIGKILL escalation reaps a SIGTERM-immune child (never stalls the loop)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-sigkill-"));
    try {
      // A zombie that traps SIGTERM must still die: the stall timer escalates
      // to SIGKILL after the 2s grace instead of waiting forever (a loop stall
      // is the exact un-receipted hang the timeout cap exists to prevent).
      writeFileSync(
        join(dir, "child.js"),
        "process.on('SIGTERM', () => {});\nsetInterval(() => {}, 1000);\n"
      );
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: join(dir, "child.js"),
        runtimeBin: "node",
        timeoutMs: 300,
        maxTurns: 1
      });
      const t0 = Date.now();
      const outcome = await exec({ id: "t-sigkill", label: "sigkill escalation probe", silent: false, objectType: "WorkOrder" });
      const elapsed = Date.now() - t0;
      expect(outcome.ok).toBe(false);
      expect(outcome.exitCode).toBe(124);
      expect(outcome.transportBackpressure).toBe(true);
      // Lower bound proves SIGTERM was tried first (grace honored); skipping
      // straight to SIGKILL would finish in ~300ms.
      expect(elapsed).toBeGreaterThanOrEqual(2200);
      // Upper bound proves the ladder terminates instead of hanging forever.
      expect(elapsed).toBeLessThan(10_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("zcode-executor timeoutMs factory guard: overflow/negative/NaN refused, 0 is a legal disable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-exec-a12-capguard-"));
    try {
      // Audit falsifier (A12): the factory owns the timer, so the cap guard
      // lives here (zcode-executor.ts) independent of the CLI's parse guard.
      // Refusals fire before any spawn/log side effect (no logDir passed).
      for (const bad of [Number.NaN, -1, 2_147_483_648, Infinity]) {
        expect(() =>
          createZcodeAgentExecutor({
            workspaceDir: dir,
            zcodeBin: join(dir, "unused.js"),
            runtimeBin: "node",
            timeoutMs: bad,
            maxTurns: 1
          })
        ).toThrow(/must be a finite number in \[0, 2147483647\]/);
      }

      // Boundary acceptance: exactly the cap is legal.
      const child = join(dir, "child.js");
      writeFileSync(child, "process.exit(0);\n");
      expect(() =>
        createZcodeAgentExecutor({
          workspaceDir: dir,
          zcodeBin: child,
          runtimeBin: "node",
          timeoutMs: 2_147_483_647,
          maxTurns: 1
        })
      ).not.toThrow();

      // timeoutMs: 0 disables the cap — a real ~400ms child must finish ok. A
      // regression that turns 0 into a timer would SIGTERM instantly (exit 124,
      // ok=false), silently inverting "never time out" into "kill every run".
      writeFileSync(child, "setTimeout(() => process.exit(0), 400);\n");
      const exec = createZcodeAgentExecutor({
        workspaceDir: dir,
        zcodeBin: child,
        runtimeBin: "node",
        timeoutMs: 0,
        maxTurns: 1
      });
      const outcome = await exec({ id: "t-disable", label: "disable probe", silent: false, objectType: "WorkOrder" });
      expect(outcome.ok).toBe(true);
      expect(outcome.exitCode).toBe(0);
      expect(outcome.detail).toBe("zcode-agent-ok");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: --out-dir colliding with a regular file is disclosed, never crashed silent", () => {
    const dir = mkdtempSync(join(tmpdir(), "zcode-run-a12-outfile-"));
    try {
      // Deep receipt fallback (run-cli.ts): when even the BLOCKED run_receipt.json
      // cannot be written (outDir is a regular file), the CLI must exit 2 with a
      // stderr disclosure naming the receipt loss — no uncaught stack, empty
      // stdout, and the collided file left intact.
      const collision = join(dir, "collision");
      writeFileSync(collision, "regular file\n");
      writeFileSync(join(dir, "wf.json"), `{"id": "file-collision", "powl": {"kind": "tau", "id": "t1"}}\n`);
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "run", join(dir, "wf.json"), "--out-dir", collision], {
        cwd: resolve(import.meta.dir, ".."),
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("could not be written");
      expect(r.stderr).not.toContain("TypeError");
      expect(readFileSync(collision, "utf8")).toBe("regular file\n");
      expect(existsSync(join(collision, "run_receipt.json"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("fail-closed: --all keeps a missing _dir fleet row as BLOCKED, never silently narrows the fleet", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zcode-foundry-a12-fleet-"));
    const repo = initTempGitRepo();
    try {
      // Pre-fix falsifier (witnessed 2026-12-10): parseAllReposFromToml filtered
      // rows with existsSync, so a `_dir` row whose path does not exist silently
      // vanished — a two-row fleet ran as one repo behind a summary JSON with no
      // BLOCKED row (the same silent-narrowing class as stray positionals).
      writeFileSync(
        join(scratch, "zcode-cli.toml"),
        `a_dir = "${repo}"\nmissing_dir = "${join(scratch, "does-not-exist")}"\n`
      );
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--all", "--dry-run"], {
        cwd: scratch,
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      const parsed = JSON.parse(r.stdout) as {
        repos: Array<{ repo: string; aggregateStanding: string; detail?: string }>;
      };
      // BOTH fleet rows must appear: the existing repo honestly PARTIAL_ALIVE,
      // the missing one receipted BLOCKED with the reason — never dropped.
      expect(parsed.repos.length).toBe(2);
      const byRepo = new Map(parsed.repos.map((s) => [s.repo, s]));
      expect(byRepo.get(repo)?.aggregateStanding).toBe("PARTIAL_ALIVE");
      const missing = byRepo.get(join(scratch, "does-not-exist"));
      expect(missing?.aggregateStanding).toBe("BLOCKED");
      expect(missing?.detail).toContain("repo does not exist");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  }, 25_000);

  test("fail-closed: --all without a zcode-cli.toml is refused, never silently degraded to cwd", () => {
    const scratch = mkdtempSync(join(tmpdir(), "zcode-foundry-a12-notoml-"));
    try {
      // Pre-fix falsifier (witnessed 2026-12-10): a missing TOML returned [],
      // repos fell back to cwd, and the "run the fleet" intent silently became a
      // single-repo cwd run behind a green-ish summary JSON.
      const binPath = resolve(import.meta.dir, "../bin/zcode.ts");
      const r = spawnSync("bun", [binPath, "foundry", "--all", "--dry-run"], {
        cwd: scratch,
        encoding: "utf8",
        timeout: 15_000
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("Error: cannot read zcode-cli.toml for --all");
      expect(r.stderr).toContain("not found at");
      expect(r.stdout).toBe("");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 25_000);
});
