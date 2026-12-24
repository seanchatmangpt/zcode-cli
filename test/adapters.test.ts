import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  adapterOptionsFromTomlDoc,
  assertPublicAnonymize,
  CastlePublishCourtAdapter,
  IgniterSyncCourtAdapter,
  loadAdapterRegistryFromToml,
  MarketplaceCourtAdapter,
  ReceiptSink,
  isDfcmStubNonAdmit,
  SjiraWorkOrderSource,
  assertNoInteractiveFrontierArgs,
  validatePackTomlMinimal,
  findAskQueries,
  standingFromExit,
  exitCodeForStanding
} from "../src/adapters/index.ts";
import { parseTomlDocument } from "../src/compliance/config.ts";
import {
  evaluateCleanRoomDrift,
  isGgenDryRunCmd,
  isGitSyncCmd,
  isIgniterCheckCmd,
  isNoopCleanRoomCmd,
  parsePlannedWrites
} from "../src/adapters/clean-room-drift.ts";
import { minimatch as mm } from "../src/adapters/minimatch-lite.ts";
import { SjiraAdapterError } from "../src/io/sjira-adapter.ts";
import { validatePowlTree } from "../src/powl-ocel-orchestrator.ts";
import { resolve } from "node:path";

const FIXTURE_CANDIDATES = join(import.meta.dir, "fixtures/sjira/candidates.jsonl");

describe("adapters/types standing taxonomy", () => {
  test("anti-fake-ALIVE: sandbox and missing subject never yield ALIVE", () => {
    expect(standingFromExit(0, { sandbox: true })).toBe("PARTIAL_ALIVE");
    expect(standingFromExit(0, { unverified: true })).toBe("UNVERIFIED");
    expect(standingFromExit(2)).toBe("BLOCKED");
    expect(standingFromExit(0)).toBe("ALIVE");
    expect(exitCodeForStanding("PARTIAL_ALIVE")).toBe(2);
    expect(exitCodeForStanding("ALIVE")).toBe(0);
  });
});

describe("adapters/sjira-io", () => {
  test("forbids interactive/authority frontier flags", () => {
    expect(() => assertNoInteractiveFrontierArgs(["sjira", "frontier"])).not.toThrow();
    expect(() => assertNoInteractiveFrontierArgs(["sjira", "frontier", "--authority"])).toThrow(
      SjiraAdapterError
    );
  });

  test("ingestFrontier from candidates.jsonl → PartialOrder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "adapter-sjira-"));
    const src = new SjiraWorkOrderSource({
      cwd: dir,
      candidatesPath: FIXTURE_CANDIDATES,
      ledgerPath: join(dir, "ledger.jsonl"),
      outDir: join(dir, "out"),
      enforceMinGgenAncestor: false
    });
    const pre = await src.preflightVerify();
    expect(pre.ok).toBe(true);
    const powl = await src.ingestFrontier();
    validatePowlTree(powl);
    expect(powl.kind).toBe("partial_order");

    await src.recordOutcome({
      cycleId: "c1",
      workOrderId: "WO-A",
      outcome: "ALIVE",
      standing: "PARTIAL_ALIVE",
      sha256Receipt: "abc",
      twinParity: { hands_free: "self-test-ok" }
    });
    const receipt = JSON.parse(readFileSync(join(dir, "out", "loop_receipt.json"), "utf8"));
    expect(receipt.aggregateStanding).toBe("PARTIAL_ALIVE");
    expect(receipt.exitCode).toBe(2);
  });
});

describe("adapters/marketplace-court", () => {
  test("pack.toml minimal schema lock", () => {
    expect(validatePackTomlMinimal('[pack]\nname="a"\nversion="1.0.0"\n')).toEqual({
      ok: true,
      detail: "ok"
    });
    expect(validatePackTomlMinimal('[pack]\nname="a"\nversion="1"\nauthor="x"\n').ok).toBe(false);
  });

  test("refuses ASK gates and accepts SELECT-only", () => {
    const dir = mkdtempSync(join(tmpdir(), "mkt-gates-"));
    const gates = join(dir, "gates");
    mkdirSync(gates);
    writeFileSync(join(gates, "bad.rq"), "ASK { ?s ?p ?o }\n");
    writeFileSync(join(gates, "good.rq"), "SELECT ?violation ?subject WHERE { ?s ?p ?o }\n");
    expect(findAskQueries(gates)).toEqual(["bad.rq"]);
  });

  test("FM-CONFIG-101 refuses consumer [packs.*]", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mkt-cfg-"));
    writeFileSync(join(dir, "ggen.toml"), '[packs.foo]\npath = "./packs/foo"\n');
    const court = new MarketplaceCourtAdapter({
      packDirs: [],
      requireDoubleCapsuleCheck: false
    });
    const v = await court.verifyPostTransition(dir);
    expect(v.exitCode).toBe(1);
    expect(v.diagnostics.join(" ")).toContain("FM-CONFIG-101");
  });

  test("validateWriteScope does not short-circuit on ggen.toml before generated/", async () => {
    const court = new MarketplaceCourtAdapter();
    // Regression: prior early `return 0` on ggen.toml skipped later generated/ refuse.
    expect(await court.validateWriteScope(["ggen.toml", "src/foo_generated.rs"])).toBe(1);
    expect(await court.validateWriteScope(["ggen.toml", "ontology/a.ttl"])).toBe(0);
  });
});

describe("adapters/igniter-sync", () => {
  test("write scope refuses generated trees", async () => {
    const court = new IgniterSyncCourtAdapter();
    expect(await court.validateWriteScope(["ontology/a.ttl"])).toBe(0);
    expect(await court.validateWriteScope(["lib/fnox_revops/foo.ex"])).toBe(1);
    expect(await court.validateWriteScope(["src/foo_generated.rs"])).toBe(1);
  });

  test("post-transition LOUD_SKIPs when requireSyncCheck=false", async () => {
    const court = new IgniterSyncCourtAdapter({
      requireSyncCheck: false,
      forbidGeneratedDirs: false
    });
    const v = await court.verifyPostTransition("/tmp");
    expect(v.exitCode).toBe(3);
    expect(v.standing).toBe("UNVERIFIED");
    expect(v.diagnostics.join(" ")).toMatch(/LOUD_SKIP/);
  });

});

describe("adapters/castle-publish", () => {
  test("requires --public-anonymize on linkedin targets", () => {
    expect(
      assertPublicAnonymize(["publish", "--target", "linkedin-carousel"], ["linkedin-carousel"]).ok
    ).toBe(false);
    expect(
      assertPublicAnonymize(
        ["publish", "--target", "linkedin-carousel", "--public-anonymize"],
        ["linkedin-carousel"]
      ).ok
    ).toBe(true);
  });

  test("loud skip when argv unset", async () => {
    delete process.env.CASTLE_PUBLISH_ARGV;
    const court = new CastlePublishCourtAdapter();
    const v = await court.verifyPostTransition("/tmp");
    expect(v.exitCode).toBe(3);
    expect(v.standing).toBe("UNVERIFIED");
  });
});

describe("adapters/receipt-sink", () => {
  test("closeCycle preserves PARTIAL_ALIVE and writes loop_receipt + dfcm", () => {
    const dir = mkdtempSync(join(tmpdir(), "receipt-sink-"));
    const sink = new ReceiptSink({
      ledgerPath: join(dir, "ledger.jsonl"),
      outDir: join(dir, "out"),
      dfcmReceiptPath: join(dir, "dfcm", "receipt.json"),
      cwd: process.cwd()
    });
    const result = sink.closeCycle({
      cycleId: "c1",
      startedAt: new Date().toISOString(),
      sandbox: true,
      receipts: [
        {
          cycleId: "c1",
          workOrderId: "WO-1",
          outcome: "ALIVE",
          standing: "ALIVE",
          sha256Receipt: "deadbeef"
        }
      ]
    });
    expect(result.aggregateStanding).toBe("PARTIAL_ALIVE");
    expect(result.exitCode).toBe(2);
    expect(readFileSync(result.loopReceiptPath, "utf8")).toContain("PARTIAL_ALIVE");
    const dfcm = JSON.parse(readFileSync(result.dfcmPath!, "utf8")) as {
      schema: string;
      admit?: boolean;
      non_admit?: boolean;
      subject_sha?: string;
      work_order_id?: string;
    };
    // Stub honesty: cycle-close DFCM is zcode.dfcm.receipt/1, not Chatman-5 / receipt/v2.
    expect(dfcm.schema).toBe("zcode.dfcm.receipt/1");
    expect(dfcm.admit).toBe(false);
    expect(dfcm.non_admit).toBe(true);
    expect(dfcm.subject_sha).toBeTruthy();
    expect(dfcm.work_order_id).toBeUndefined();
    expect(isDfcmStubNonAdmit(dfcm)).toBe(true);
  });

  test("TOML enforce_twin_parity=true + exit-0 cmd arms twinParity.hands_free via ReceiptSink", () => {
    const dir = mkdtempSync(join(tmpdir(), "twin-parity-toml-"));
    // Isolated wiring probe: exit-0 cmd proves ReceiptSink spawn path only.
    // Workspace pin uses scripts/twin-parity-self-test.ts (not ["true"]).
    const toml = `
[adapters.sjira]
enabled = true
enforce_twin_parity = true
twin_parity_self_test_cmd = ["true"]
`;
    const doc = parseTomlDocument(toml);
    const { receiptSink } = adapterOptionsFromTomlDoc(doc, dir);
    expect(receiptSink.enforceTwinParity).toBe(true);
    expect(receiptSink.twinParitySelfTestCmd).toEqual(["true"]);

    const sink = new ReceiptSink({
      ledgerPath: join(dir, "ledger.jsonl"),
      outDir: join(dir, "out"),
      cwd: dir,
      ...receiptSink
    });
    const result = sink.closeCycle({
      cycleId: "twin-1",
      startedAt: new Date().toISOString(),
      receipts: [
        {
          cycleId: "twin-1",
          workOrderId: "WO-TWIN",
          outcome: "ALIVE",
          standing: "ALIVE",
          sha256Receipt: "beef"
        }
      ]
    });
    const loop = JSON.parse(readFileSync(result.loopReceiptPath, "utf8")) as {
      twinParity?: { hands_free?: string };
      aggregateStanding?: string;
    };
    expect(loop.twinParity?.hands_free).toBe("self-test-ok");
    expect(result.aggregateStanding).toBe("ALIVE");
  });

  test("workspace zcode-cli.toml twin self-test proves brand twins before hands_free", () => {
    const dir = mkdtempSync(join(tmpdir(), "twin-parity-foundry-"));
    const repoRoot = resolve(import.meta.dir, "..");
    const tomlPath = resolve(repoRoot, "zcode-cli.toml");
    const loaded = loadAdapterRegistryFromToml(tomlPath, { cwd: dir });
    expect(loaded.receiptSink.enforceTwinParity).toBe(true);
    // Real brand-hash court — not the ["true"] noop stub.
    expect(loaded.receiptSink.twinParitySelfTestCmd).toEqual([
      "bun",
      "scripts/twin-parity-self-test.ts"
    ]);
    const sink = new ReceiptSink({
      ledgerPath: join(dir, "sink-ledger.jsonl"),
      outDir: join(dir, "out"),
      // Script resolves brands via import.meta.dir; cwd must be repo for bun path.
      cwd: repoRoot,
      enforceTwinParity: loaded.receiptSink.enforceTwinParity,
      twinParitySelfTestCmd: loaded.receiptSink.twinParitySelfTestCmd
    });
    const result = sink.closeCycle({
      cycleId: "foundry-pin",
      startedAt: new Date().toISOString(),
      sandbox: true,
      receipts: [
        {
          cycleId: "foundry-pin",
          workOrderId: "WO-PIN",
          outcome: "ALIVE",
          standing: "ALIVE",
          sha256Receipt: "pin"
        }
      ]
    });
    const loop = JSON.parse(readFileSync(result.loopReceiptPath, "utf8")) as {
      twinParity?: { hands_free?: string };
      aggregateStanding?: string;
    };
    expect(loop.twinParity?.hands_free).toBe("self-test-ok");
    // sandbox still caps ALIVE → PARTIAL_ALIVE after a real twin PASS.
    expect(result.aggregateStanding).toBe("PARTIAL_ALIVE");
  });

  test("enforceTwinParity without self-test cmd fail-closes hands_free=FAILED", () => {
    const dir = mkdtempSync(join(tmpdir(), "twin-parity-nocmd-"));
    const sink = new ReceiptSink({
      ledgerPath: join(dir, "ledger.jsonl"),
      outDir: join(dir, "out"),
      cwd: dir,
      enforceTwinParity: true
    });
    const result = sink.closeCycle({
      cycleId: "twin-fail",
      startedAt: new Date().toISOString(),
      receipts: [
        {
          cycleId: "twin-fail",
          workOrderId: "WO-TWIN",
          outcome: "ALIVE",
          standing: "ALIVE",
          sha256Receipt: "cafe"
        }
      ]
    });
    const loop = JSON.parse(readFileSync(result.loopReceiptPath, "utf8")) as {
      twinParity?: { hands_free?: string };
    };
    expect(loop.twinParity?.hands_free).toBe("FAILED");
    expect(result.aggregateStanding).toBe("UNVERIFIED");
  });

  test("enforceTwinParity + failing self-test cmd fail-closes hands_free=FAILED", () => {
    const dir = mkdtempSync(join(tmpdir(), "twin-parity-false-"));
    const sink = new ReceiptSink({
      ledgerPath: join(dir, "ledger.jsonl"),
      outDir: join(dir, "out"),
      cwd: dir,
      enforceTwinParity: true,
      twinParitySelfTestCmd: ["false"]
    });
    const result = sink.closeCycle({
      cycleId: "twin-false",
      startedAt: new Date().toISOString(),
      receipts: [
        {
          cycleId: "twin-false",
          workOrderId: "WO-FALSE",
          outcome: "ALIVE",
          standing: "ALIVE",
          sha256Receipt: "dead"
        }
      ]
    });
    const loop = JSON.parse(readFileSync(result.loopReceiptPath, "utf8")) as {
      twinParity?: { hands_free?: string };
    };
    expect(loop.twinParity?.hands_free).toBe("FAILED");
    expect(result.aggregateStanding).toBe("UNVERIFIED");
  });
});

describe("minimatch-lite", () => {
  test("glob basics", () => {
    expect(mm("ontology/a.ttl", "ontology/**/*.ttl")).toBe(true);
    expect(mm("lib/fnox_x/a.ex", "ontology/**/*.ttl")).toBe(false);
  });
});

describe("adapters/clean-room-drift admit-grammar crosswalk (A06 tripwires)", () => {
  // Law (Jobs/C4, AGENTS.md): the only admitted sync cmds are
  // `mix ggen_igniter.sync --check` and `ggen sync run --dry-run` — everything else
  // refuses / loud_skips / blocks. Guards the witnessed admission-vacuity class: the
  // admit predicate must be exactly the declared grammar, never a loose token scan.
  test("falsifier: task-less / bin-less igniter shapes never fabricate a clean pass", () => {
    for (const cmd of [
      ["mix", "--check"], // no ggen_igniter task anywhere
      ["ggen_igniter.sync", "--check"], // no mix bin
      ["mix", "other.task", "ggen_igniter.sync", "--check"] // task demoted to inert argument
    ]) {
      expect(isIgniterCheckCmd(cmd)).toBe(false);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "clean", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
      expect(v.diagnostics.join(" ")).toMatch(/unadmitted sync cmd/);
    }
  });

  test("falsifier: env-wrapped / path'd admitted grammar still admits (non-vacuity)", () => {
    expect(isIgniterCheckCmd(["mix", "ggen_igniter.sync", "--check"])).toBe(true);
    expect(isIgniterCheckCmd(["env", "MIX_ENV=prod", "mix", "ggen_igniter.sync", "--check"])).toBe(
      true
    );
    expect(isIgniterCheckCmd(["/usr/local/bin/mix", "ggen_igniter.sync", "--check"])).toBe(true);

    expect(isGgenDryRunCmd(["ggen", "sync", "run", "--dry-run"])).toBe(true);
    expect(isGgenDryRunCmd(["env", "GGEN_HOME=/x", "ggen", "sync", "run", "--dry-run"])).toBe(true);
    expect(isGgenDryRunCmd(["/usr/local/bin/ggen", "sync", "run", "--dry-run"])).toBe(true);

    // W3: env-wrapped dry-run was false-refused as "unadmitted" — must now evaluate.
    const v = evaluateCleanRoomDrift(
      ["env", "GGEN_HOME=/x", "ggen", "sync", "run", "--dry-run"],
      { status: 0, stdout: JSON.stringify({ planned_writes: [] }), stderr: "" }
    );
    expect(v.kind).toBe("pass");
    expect(v.exitCode).toBe(0);
  });

  test("falsifier: igniter admit grammar is EXACT — argv supersets never fabricate clean (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-09: isIgniterCheckCmd admitted any argv superset of
    // `mix ggen_igniter.sync --check` (extra flag, positional scope `--check lib/`,
    // extra task arg). The check has no proof payload — exit 0 alone is the clean
    // verdict — so a scoped/flagged superset could mask drift elsewhere and still
    // fabricate a whole-repo clean. Admission is now the exact 3-token grammar after
    // env/path unwrap; the dry-run side stays deliberately looser because its pass is
    // bound to the planned_writes proof payload, not the bare exit code.
    for (const cmd of [
      ["mix", "ggen_igniter.sync", "--check", "--verbose"], // extra flag
      ["mix", "ggen_igniter.sync", "--check", "lib/"], // extra positional scope
      ["mix", "ggen_igniter.sync", "extra", "--check"], // extra token before --check
      ["mix", "ggen_igniter.sync", "--dry-run=false", "--check"] // extra task flag
    ]) {
      expect(isIgniterCheckCmd(cmd)).toBe(false);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "clean", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
      expect(v.diagnostics.join(" ")).toMatch(/unadmitted sync cmd/);
    }
    // Non-vacuity twin: env-wrapped and path'd EXACT grammar still admit.
    expect(isIgniterCheckCmd(["env", "MIX_ENV=prod", "mix", "ggen_igniter.sync", "--check"])).toBe(
      true
    );
    expect(isIgniterCheckCmd(["/usr/local/bin/mix", "ggen_igniter.sync", "--check"])).toBe(true);
    // Proof-carrying dry-run superset stays lawful (asymmetry is the law, not drift).
    expect(isGgenDryRunCmd(["ggen", "sync", "run", "--dry-run", "--format", "json"])).toBe(true);
  });

  test("falsifier: igniter task name is EXACT equality — sibling task names never admit (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-09: the task slot used a substring scan
    // (`unwrapped[1].includes("ggen_igniter")`) while the law comment declared an
    // EXACT grammar — so `mix ggen_igniter --check` (umbrella task) or a sibling
    // like `mix ggen_igniter.sync_quiet --check` that skips/softens the check would
    // fabricate a whole-repo clean under this gate's exit-0 verdict. Only the exact
    // admitted task `ggen_igniter.sync` may sit at argv[1].
    for (const cmd of [
      ["mix", "ggen_igniter", "--check"], // umbrella task, not the sync check
      ["mix", "ggen_igniter.sync_quiet", "--check"], // softened sibling
      ["mix", "ggen_igniter.syncX", "--check"], // suffix superset
      ["mix", "xggen_igniter.sync", "--check"], // prefix superset
      ["mix", "other.ggen_igniter.sync", "--check"] // namespaced sibling
    ]) {
      expect(isIgniterCheckCmd(cmd)).toBe(false);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "clean", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
      expect(v.diagnostics.join(" ")).toMatch(/unadmitted sync cmd/);
    }
    // Non-vacuity twin: the exact task (env-wrapped / path'd) still admits.
    expect(isIgniterCheckCmd(["mix", "ggen_igniter.sync", "--check"])).toBe(true);
    expect(isIgniterCheckCmd(["env", "MIX_ENV=prod", "mix", "ggen_igniter.sync", "--check"])).toBe(
      true
    );
    expect(isIgniterCheckCmd(["/usr/local/bin/mix", "ggen_igniter.sync", "--check"])).toBe(true);
  });

  test("falsifier: multi-line / CR-boundary git inside sh -c hits the fallacy crosswalk (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-08: the crosswalk regex's `\s` boundary class must
    // keep covering \n / \r — git on its own line of a multi-line script, or after a
    // CR, is real git and deserves the fallacy diagnostic, not a misdiagnosed
    // unadmitted label. Guards against a refactor replacing `\s` with a literal space.
    for (const script of ["true\ngit diff", "true\r\ngit status", "git\ndiff --stat"]) {
      expect(isGitSyncCmd(["sh", "-c", script])).toBe(true);
      const v = evaluateCleanRoomDrift(["bash", "-c", script], { status: 0, stdout: "", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.diagnostics.join(" ")).toMatch(/git\* sync cmd is the clean-room fallacy/);
    }
  });

  test("falsifier: crosswalk miss falls to default-deny refuse, never pass (A06 tripwire)", () => {
    // Odd-boundary git shapes that escape the specific fallacy regex ({git…}, git<file)
    // must still refuse via the unadmitted default-deny — the crosswalk is specificity
    // only; default-deny is what makes the gate fail-closed. And a shell-wrapped shape
    // can never borrow the admitted igniter grammar (argv tail is inert $0,$1,…).
    for (const cmd of [
      ["sh", "-c", "{git status}"],
      ["sh", "-c", "git<file"],
      ["sh", "-c", "git log; mix ggen_igniter.sync --check"]
    ]) {
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "clean", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
    }
  });

  test("falsifier: dry-run grammar requires ggen bin + sync subcommand at argv[0:2]", () => {
    expect(isGgenDryRunCmd(["ggen", "other", "sync", "--dry-run"])).toBe(false);
    expect(isGgenDryRunCmd(["env", "ggen", "other", "sync", "--dry-run"])).toBe(false);
    const v = evaluateCleanRoomDrift(["ggen", "other", "sync", "--dry-run"], {
      status: 0,
      stdout: JSON.stringify({ planned_writes: [] }),
      stderr: ""
    });
    expect(v.kind).toBe("refuse");
    expect(v.exitCode).toBe(1);
  });

  test("falsifier: shell-wrapped noop with trailing argv never loud_skips (witnessed bypass stays closed)", () => {
    // clean-room-drift.ts:105-108 law: `sh -c "true" mix ggen_igniter.sync --check`
    // executes only `true` — the argv tail ($0,$1,…) fabricates a real argv form.
    // Such a shape must fall through to the unadmitted default-deny refuse, never
    // loud_skip (fake-clean adjacents) and never pass.
    const cmd = ["sh", "-c", "true", "mix", "ggen_igniter.sync", "--check"];
    expect(isNoopCleanRoomCmd(cmd)).toBe(false);
    const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "", stderr: "" });
    expect(v.kind).toBe("refuse");
    expect(v.exitCode).toBe(1);
    expect(v.noopStub).toBeUndefined();
    expect(v.diagnostics.join(" ")).toMatch(/unadmitted sync cmd/);
  });

  test("falsifier: pure shell-wrapped admitted grammar refuses — no $0-tail borrow, no pass (A06 tripwire)", () => {
    // Witnessed A06 audit 2026-12-15 (clean-room-drift.ts isIgniterCheckCmd shell-wrap
    // guard): `sh -c "mix ggen_igniter.sync --check"` executes only the payload while
    // the code comment names this exact shape as the witnessed bypass that previously
    // fabricated kind:"pass" — but only git-bearing and trailing-argv variants were
    // pinned. The PURE shape (no git, no trailing argv, exit 0) must land on the
    // unadmitted default-deny refuse, never pass, never noop loud_skip.
    for (const cmd of [
      ["sh", "-c", "mix ggen_igniter.sync --check"],
      ["bash", "-lc", "mix ggen_igniter.sync --check"],
      ["zsh", "-ec", "mix ggen_igniter.sync --check"]
    ]) {
      expect(isIgniterCheckCmd(cmd)).toBe(false);
      expect(isNoopCleanRoomCmd(cmd)).toBe(false);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "clean", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
      expect(v.noopStub).toBeUndefined();
      expect(v.diagnostics.join(" ")).toMatch(/unadmitted sync cmd/);
    }
    // Non-vacuity twin: argv-direct grammar (no shell wrapper) still admits.
    expect(isIgniterCheckCmd(["mix", "ggen_igniter.sync", "--check"])).toBe(true);
  });

  test("falsifier: env separate-value flags (-u/--unset) consume their value token (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-10 (clean-room-drift.ts:47-54): `env -u FOO git diff`
    // previously unwrapped to ["FOO","git","diff"] — the value token masqueraded as the
    // binary, demoting the git fallacy to a generic unadmitted refusal and false-refusing
    // lawful `env -u NAME mix ggen_igniter.sync --check` checks. Attached forms
    // (-uNAME, --unset=NAME) stay single-token skips.
    const gitCmd = ["env", "-u", "FOO", "git", "diff"];
    expect(isGitSyncCmd(gitCmd)).toBe(true);
    const v = evaluateCleanRoomDrift(gitCmd, { status: 0, stdout: "", stderr: "" });
    expect(v.kind).toBe("refuse");
    expect(v.diagnostics.join(" ")).toMatch(/git\* sync cmd is the clean-room fallacy/);

    // Lawful class: the same unwrap must not false-refuse the admitted igniter grammar.
    expect(isIgniterCheckCmd(["env", "-u", "FOO", "mix", "ggen_igniter.sync", "--check"])).toBe(true);
    expect(isIgniterCheckCmd(["env", "--unset", "FOO", "mix", "ggen_igniter.sync", "--check"])).toBe(true);

    // Attached forms are self-contained: still crosswalk to git after the skip.
    expect(isGitSyncCmd(["env", "-uFOO", "git", "diff"])).toBe(true);
    expect(isGitSyncCmd(["env", "--unset=FOO", "git", "diff"])).toBe(true);

    // Overshoot (missing value) slices past the end ⇒ empty tail ⇒ LOUD_SKIP
    // (default-deny: never admit, never pass) — not a fake-clean, not a pass.
    const v2 = evaluateCleanRoomDrift(["env", "-u"], { status: 0, stdout: "", stderr: "" });
    expect(v2.kind).toBe("loud_skip");
    expect(v2.exitCode).toBe(3);
    expect(v2.noopStub).toBe(true);
  });

  test("falsifier: repeated env wrappers and case/path variants still hit the git crosswalk (A06 tripwire)", () => {
    // clean-room-drift.ts:67-70: `env env git diff` (and `env FOO=1 env git …`) must
    // reach the git crosswalk, not fall through to a misdiagnosed unadmitted refusal.
    // Case-insensitive FS: GIT/Git basename is real git and deserves the fallacy law.
    for (const cmd of [
      ["env", "env", "git", "diff"],
      ["env", "FOO=1", "env", "git", "diff"],
      ["env", "GIT_DIR=/tmp", "/usr/bin/GIT", "diff"],
      ["Git", "status"]
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(true);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.diagnostics.join(" ")).toMatch(/git\* sync cmd is the clean-room fallacy/);
    }
  });

  test("falsifier: combined shell-flag clusters carrying -c stay inside the script scan (A06 tripwire)", () => {
    // clean-room-drift.ts:105-107: `-ec`/`-lc`/`-xc` clusters take the next argument as
    // the inline script — git inside them must hit the fallacy crosswalk, not escape
    // with a generic label; the diagnostic must name the actual law.
    for (const cmd of [
      ["sh", "-ec", "true; git diff --exit-code"],
      ["bash", "-lc", "git status"],
      ["zsh", "-xc", "git log"]
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(true);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.diagnostics.join(" ")).toMatch(/git\* sync cmd is the clean-room fallacy/);
    }
  });

  test("falsifier: env -- stop-token unwrap admits the exact igniter grammar (non-vacuity)", () => {
    // unwrapEnvCmd's `--` stop token: `env -- mix ggen_igniter.sync --check` must
    // unwrap to the admitted 3-token grammar (argv-direct equivalence), while the
    // guards around it (noop/git) stay silent for this lawful shape.
    const cmd = ["env", "--", "mix", "ggen_igniter.sync", "--check"];
    expect(isNoopCleanRoomCmd(cmd)).toBe(false);
    expect(isGitSyncCmd(cmd)).toBe(false);
    expect(isIgniterCheckCmd(cmd)).toBe(true);
    const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "", stderr: "" });
    expect(v.kind).toBe("pass");
    expect(v.exitCode).toBe(0);
    expect(v.diagnostics.join(" ")).toMatch(/clean \(Jobs\/C4\)/);
  });

  test("falsifier: dry-run proof-payload refusals — nonzero exit, unparseable stdout, non-empty planned_writes (A06 tripwire)", () => {
    // Witnessed A06 audit 2026-12-12: the dry-run pass is bound to the planned_writes
    // proof payload, not the bare exit code — but none of its three failure modes had
    // coverage. Each must land on its own fail-closed verdict — refuse (exit≠0 /
    // non-empty plan) or blocked (exit-0 but no parseable payload, SUBJECT_MISSING) —
    // never pass, never loud_skip.
    const admit = ["ggen", "sync", "run", "--dry-run"];

    const bad = evaluateCleanRoomDrift(admit, { status: 3, stdout: "", stderr: "boom" });
    expect(bad.kind).toBe("refuse");
    expect(bad.exitCode).toBe(1);
    expect(bad.diagnostics.join(" ")).toMatch(/dry-run exited 3/);

    const missing = evaluateCleanRoomDrift(admit, { status: 0, stdout: "no json here", stderr: "" });
    expect(missing.kind).toBe("blocked");
    expect(missing.exitCode).toBe(2);
    expect(missing.diagnostics.join(" ")).toMatch(/SUBJECT_MISSING/);

    const dirty = evaluateCleanRoomDrift(admit, {
      status: 0,
      stdout: JSON.stringify({ planned_writes: ["ontology/a.ttl"] }),
      stderr: ""
    });
    expect(dirty.kind).toBe("refuse");
    expect(dirty.exitCode).toBe(1);
    expect(dirty.diagnostics.join(" ")).toMatch(/planned_writes non-empty \(1\)/);
  });

  test("falsifier: parsePlannedWrites extracts the last JSON object on a noisy stream and nulls on garbage (A06 tripwire)", () => {
    // stdout-only admission is lawful ONLY while the payload is honestly parseable:
    // the last-brace fallback rescues prefix logs; non-array planned_writes and
    // non-JSON streams must null out (→ blocked, exit 2), never fabricate an empty
    // plan — an unparseable payload pretending to be clean is a fake-clean channel.
    expect(parsePlannedWrites('ggen v26 sync\n{"planned_writes": []}')).toEqual([]);
    expect(parsePlannedWrites('{"planned_writes": {"a": 1}}')).toBeNull();
    expect(parsePlannedWrites('{"other": 1}')).toBeNull();
    expect(parsePlannedWrites("not json")).toBeNull();
    expect(parsePlannedWrites("")).toBeNull();
  });

  test("falsifier: env -- stop-token then git still hits the fallacy crosswalk (A06 tripwire)", () => {
    // Twin of the `env -- mix …` non-vacuity probe above: the same stop-token unwrap
    // must not open a git escape hatch — `env -- git diff` crosswalks to the fallacy
    // law, not the misdiagnosed unadmitted label and never a pass.
    const cmd = ["env", "--", "git", "diff"];
    expect(isGitSyncCmd(cmd)).toBe(true);
    const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "", stderr: "" });
    expect(v.kind).toBe("refuse");
    expect(v.exitCode).toBe(1);
    expect(v.diagnostics.join(" ")).toMatch(/git\* sync cmd is the clean-room fallacy/);
  });

  test("falsifier: env -S/--split-string argv expansion is unanalyzable — refuse, never noop-skip, never pass (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-14: env -S splits its VALUE into executed argv
    // words, so the real command line is unprovable from the visible argv. Three
    // faces of the same hole, each previously landing somewhere unsafe:
    //   1. `env -S "git diff"` → empty tail → previously loud_skip(noopStub:true) —
    //      mislabeled a real git invocation as an identity stub.
    //   2. `env -S "git diff " mix ggen_igniter.sync --check` → the -S payload
    //      PREPENDS git words to the admitted grammar → previously fabricated a
    //      clean PASS (admission hole).
    //   3. `env -S "mix ggen_igniter.sync --check"` → over-refusal is the law:
    //      UNKNOWN ≠ ADMITTED; the gate cannot prove the expansion.
    // Attached forms (-SVALUE, --split-string=V) carry the same payload in one
    // token; inert env config (-u/-C/-f/--argv0, KEY=V) stays lawful.
    for (const cmd of [
      ["env", "-S", "git diff"],
      ["env", "--split-string", "git diff"],
      ["env", "-S", "git diff ", "mix", "ggen_igniter.sync", "--check"],
      ["env", "--split-string=git diff ", "mix", "ggen_igniter.sync", "--check"],
      ["env", "-S", "mix ggen_igniter.sync --check"],
      ["env", "FOO=1", "-S", "true"],
      ["env", "-S"] // missing value — unprovable tail, refuse (not noop loud_skip)
    ]) {
      // No admission through the predicates either.
      expect(isIgniterCheckCmd(cmd)).toBe(false);
      expect(isGgenDryRunCmd(cmd)).toBe(false);
      expect(isNoopCleanRoomCmd(cmd)).toBe(false);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "clean", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
      expect(v.noopStub).toBeUndefined();
      expect(v.diagnostics.join(" ")).toMatch(/env -S\/--split-string argv expansion is unanalyzable/);
    }

    // Non-vacuity twins: inert env config without -S stays exactly as lawful as before.
    expect(isIgniterCheckCmd(["env", "-u", "FOO", "mix", "ggen_igniter.sync", "--check"])).toBe(true);
    expect(isIgniterCheckCmd(["env", "--argv0", "mix", "mix", "ggen_igniter.sync", "--check"])).toBe(true);
    expect(isGgenDryRunCmd(["env", "-C", "/tmp", "ggen", "sync", "run", "--dry-run"])).toBe(true);
    const v = evaluateCleanRoomDrift(
      ["env", "MIX_ENV=prod", "mix", "ggen_igniter.sync", "--check"],
      { status: 0, stdout: "", stderr: "" }
    );
    expect(v.kind).toBe("pass");
    expect(v.exitCode).toBe(0);
  });

  test("falsifier: env -- stop token does not blind the -S scan to a nested env (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-14: isOpaqueEnvExpansion returned false at the `--`
    // stop token without rescanning the executed tail, while unwrapEnvCmd DOES unwrap
    // past `--` into a nested env. `env -- env -S "git diff"` therefore unwrapped to an
    // empty tail and loud_skip(noopStub:true) — mislabeling a real git execution as an
    // identity stub. The scan must follow the same `--` semantics as the unwrap: the
    // tail is re-scanned, and any -S/--split-string inside it refuses.
    for (const cmd of [
      ["env", "--", "env", "-S", "git diff"],
      ["env", "-u", "FOO", "--", "env", "-S", "git diff"],
      ["env", "--", "env", "--split-string=true"],
      ["env", "--", "env", "-Strue"] // attached form after the stop token
    ]) {
      expect(isNoopCleanRoomCmd(cmd)).toBe(false);
      expect(isIgniterCheckCmd(cmd)).toBe(false);
      expect(isGgenDryRunCmd(cmd)).toBe(false);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "clean", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
      expect(v.noopStub).toBeUndefined();
      expect(v.diagnostics.join(" ")).toMatch(/env -S\/--split-string argv expansion is unanalyzable/);
    }

    // Non-vacuity twin: a nested env WITHOUT split-string after `--` stays lawful.
    const lawful = ["env", "--", "env", "FOO=1", "mix", "ggen_igniter.sync", "--check"];
    expect(isNoopCleanRoomCmd(lawful)).toBe(false);
    expect(isGitSyncCmd(lawful)).toBe(false);
    expect(isIgniterCheckCmd(lawful)).toBe(true);
    const ok = evaluateCleanRoomDrift(lawful, { status: 0, stdout: "", stderr: "" });
    expect(ok.kind).toBe("pass");
    expect(ok.exitCode).toBe(0);
  });

  test("falsifier: pure shell-wrapped noop loud_skips honestly; shell wrappers never borrow the dry-run grammar (A06 tripwire)", () => {
    // Witnessed A06 audit 2026-12-15 (wave 1 probe G8/G9): the pure shell-wrapped noop
    // (`sh -c "true"`, no trailing argv) is the HONEST identity stub — loud_skip(3) with
    // noopStub — while a shell-wrapped dry-run borrows nothing: basename must be ggen
    // after unwrap, so `sh -c "ggen sync run --dry-run"` with a clean payload stdout must
    // land on unadmitted refuse, never pass.
    const noop = evaluateCleanRoomDrift(["sh", "-c", "true"], { status: 0, stdout: "", stderr: "" });
    expect(isNoopCleanRoomCmd(["sh", "-c", "true"])).toBe(true);
    expect(noop.kind).toBe("loud_skip");
    expect(noop.exitCode).toBe(3);
    expect(noop.noopStub).toBe(true);

    const borrow = evaluateCleanRoomDrift(
      ["sh", "-c", "ggen sync run --dry-run"],
      { status: 0, stdout: JSON.stringify({ planned_writes: [] }), stderr: "" }
    );
    expect(isGgenDryRunCmd(["sh", "-c", "ggen sync run --dry-run"])).toBe(false);
    expect(borrow.kind).toBe("refuse");
    expect(borrow.exitCode).toBe(1);
    expect(borrow.diagnostics.join(" ")).toMatch(/unadmitted sync cmd/);
  });

  test("falsifier: command-substitution git morphologies hit the fallacy crosswalk through all four shells (A06 tripwire)", () => {
    // Witnessed A06 audit 2026-12-15 (wave 1 probe G1–G3, G12, G13): backtick and $()
    // command substitution carry git through the script-side boundary class, env-wrapped
    // shell wrappers descend (basenameOf), and dash/zsh are crosswalked exactly like
    // sh/bash — git inside any of them lands on the fallacy diagnostic, never a
    // mislabeled unadmitted refusal and never a pass.
    for (const cmd of [
      ["sh", "-c", "`git status`"],
      ["sh", "-c", "x=$(git log)"],
      ["env", "/bin/sh", "-c", "git diff"],
      ["dash", "-c", "git status"],
      ["/bin/dash", "-ec", "true; git status"]
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(true);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
      expect(v.diagnostics.join(" ")).toMatch(/git\* sync cmd is the clean-room fallacy/);
    }
  });

  test("falsifier: env -S attached payloads cannot smuggle the dry-run grammar (A06 tripwire)", () => {
    // Witnessed A06 audit 2026-12-15 (wave 1 probe G4/G5): the -S scan must catch the
    // ATTACHED single-token forms even when the payload text names the admitted grammar —
    // `-Sggen sync run --dry-run` and a PATH'd nested env with `-Strue` are opaque argv
    // expansions, refused before any grammar scan, regardless of stdout payload.
    for (const cmd of [
      ["env", "-Sggen sync run --dry-run"],
      ["env", "/usr/bin/env", "-Strue"]
    ]) {
      expect(isGgenDryRunCmd(cmd)).toBe(false);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: '{"planned_writes":[]}', stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
      expect(v.diagnostics.join(" ")).toMatch(/env -S\/--split-string argv expansion is unanalyzable/);
    }
    // Non-vacuity twin: clean planned_writes[] payload with a non-string element still
    // refuses non-empty (payload integrity is element-agnostic).
    const dirty = evaluateCleanRoomDrift(
      ["ggen", "sync", "run", "--dry-run"],
      { status: 0, stdout: '{"planned_writes":[1]}', stderr: "" }
    );
    expect(dirty.kind).toBe("refuse");
    expect(dirty.diagnostics.join(" ")).toMatch(/planned_writes non-empty \(1\)/);
  });

  test("falsifier: direct nested env (no --) descends the -S scan too (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-15: isOpaqueEnvExpansion descended into a nested env
    // ONLY through the `--` stop token; a DIRECTLY nested env command token broke the
    // scan out at that token and returned false, while unwrapEnvCmd unwrapped the same
    // chain. Two faces:
    //   1. `env env -S "git diff"` unwrapped to an empty tail → loud_skip(noopStub:true)
    //      mislabeling a real git execution as an identity stub;
    //   2. `env -uFOO env -S "git diff " mix ggen_igniter.sync --check` unwrapped to the
    //      exact admitted grammar → fabricated a clean PASS (admission hole).
    // Attached (-SVALUE), separate-value (-u FOO), inline (FOO=1) and deep chains all
    // carry the same opaque payload — refuse, never noop-skip, never pass.
    for (const cmd of [
      ["env", "env", "-S", "git diff"],
      ["env", "env", "env", "-S", "git diff"],
      ["env", "-uFOO", "env", "-S", "git diff"],
      ["env", "-u", "FOO", "env", "-S", "git diff"],
      ["env", "FOO=1", "env", "-S", "git diff"],
      ["env", "env", "-S", "git diff ", "mix", "ggen_igniter.sync", "--check"],
      ["env", "-uFOO", "env", "--split-string=true", "mix"],
      ["env", "FOO=1", "/usr/bin/env", "-Strue"]
    ]) {
      expect(isNoopCleanRoomCmd(cmd)).toBe(false);
      expect(isIgniterCheckCmd(cmd)).toBe(false);
      expect(isGgenDryRunCmd(cmd)).toBe(false);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "clean", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
      expect(v.noopStub).toBeUndefined();
      expect(v.diagnostics.join(" ")).toMatch(/env -S\/--split-string argv expansion is unanalyzable/);
    }

    // Non-vacuity twins: nested env WITHOUT split-string stays exactly as lawful as
    // before — the descend may not over-refuse the admitted grammar through chains.
    expect(isIgniterCheckCmd(["env", "env", "mix", "ggen_igniter.sync", "--check"])).toBe(true);
    expect(
      isIgniterCheckCmd(["env", "-uFOO", "env", "MIX_ENV=prod", "mix", "ggen_igniter.sync", "--check"])
    ).toBe(true);
    const ok = evaluateCleanRoomDrift(
      ["env", "FOO=1", "env", "mix", "ggen_igniter.sync", "--check"],
      { status: 0, stdout: "", stderr: "" }
    );
    expect(ok.kind).toBe("pass");
    expect(ok.exitCode).toBe(0);
    // Pre-existing boundary preserved: overshoot prefix (`env -u`) still noop loud_skips.
    const v2 = evaluateCleanRoomDrift(["env", "-u"], { status: 0, stdout: "", stderr: "" });
    expect(v2.kind).toBe("loud_skip");
    expect(v2.exitCode).toBe(3);
    expect(v2.noopStub).toBe(true);
  });

  test("falsifier: git-bearing env -S payload text crosswalks via isGitSyncCmd for predicate-only consumers (A06 tripwire)", () => {
    // Witnessed A06 audit 2026-12-15: marketplace-court.ts's capsule gate refuses
    // git* via isGitSyncCmd ALONE (no orchestrator opaque guard) — `env -S "git
    // diff"` previously unwrapped to an empty tail, returned false, and rode the
    // capsule double-run digest equality as fabricated determinism evidence (the
    // same fallacy class the ["true"] noop refusal closed for the bare stub). The
    // payload TEXT is unprovable as executed argv but witnessable as literal
    // content: a boundary-delimited git word in any -S/--split-string payload
    // (separate value, attached form, or behind a nested env / `--` stop token)
    // must crosswalk to the fallacy law.
    for (const cmd of [
      ["env", "-S", "git diff"],
      ["env", "--split-string", "git status"],
      ["env", "-Sgit diff"], // attached short form
      ["env", "--split-string=git diff "], // attached long form
      ["env", "env", "-S", "git status"], // direct nested env, no stop token
      ["env", "-u", "FOO", "--", "env", "-S", "/usr/bin/git log"], // stop token + path'd git
      ["env", "-S", "true; git diff --exit-code"] // multi-word payload, git mid-script
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(true);
    }

    // Orchestrator precedence unchanged: the opaque refuse still names the -S law,
    // never the git law and never a pass.
    const v = evaluateCleanRoomDrift(["env", "-S", "git diff"], { status: 0, stdout: "", stderr: "" });
    expect(v.kind).toBe("refuse");
    expect(v.exitCode).toBe(1);
    expect(v.diagnostics.join(" ")).toMatch(/env -S\/--split-string argv expansion is unanalyzable/);

    // Non-vacuity: non-git payloads and assignments never crosswalk — the
    // predicate must not swallow the capsule's lawful arbitrary-real-cmd class,
    // and payload assignments (FOO=git, then `diff`) are not git executions.
    for (const cmd of [
      ["env", "-S", "mix ggen_igniter.sync --check"],
      ["env", "-S", "python3 probe.py"],
      ["env", "-S", "gitignore cleanup"], // git-like word, not command position
      ["env", "-S", "FOO=git diff"],
      ["env", "-S"] // missing payload — orchestrator's opaque refuse, not the git law
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(false);
    }
    const missing = evaluateCleanRoomDrift(["env", "-S"], { status: 0, stdout: "", stderr: "" });
    expect(missing.kind).toBe("refuse");
    expect(missing.diagnostics.join(" ")).toMatch(/env -S\/--split-string argv expansion is unanalyzable/);
  });

  test("falsifier: env -S expansion-default git (${VAR:-git}) crosswalks — payload witness survives substitution syntax (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-15: GNU env -S performs ${VAR:-word} default
    // expansion inside split-string payloads, so `env -S "${GIT:-git} diff"`
    // really executes git diff while the literal text carries no space-delimited
    // git word — the payload witness was evadable by expansion syntax. The
    // `:`/`-`/`+` operators before the default word are boundaries now; `=`
    // stays OUT (word-initial FOO=git is an env assignment, not execution).
    for (const cmd of [
      ["env", "-S", "${GIT:-git} diff"], // unset → default git
      ["env", "-S", "${GIT:+git} status"], // set → alternate git
      ["env", "-S", "${GIT-git} log"], // unset → default git
      ["env", "-S", "${GIT+git} log"], // set → alternate git
      ["sh", "-c", "${V:-git} status"], // shell twin of the same morphology
      ["env", "-S", "x=${PATH:+git} commit"] // mid-payload expansion
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(true);
    }
    // Orchestrator precedence unchanged: -S shapes still land on the opaque
    // refuse naming the -S law, never a pass.
    const v = evaluateCleanRoomDrift(["env", "-S", "${GIT:-git} diff"], {
      status: 0,
      stdout: "",
      stderr: ""
    });
    expect(v.kind).toBe("refuse");
    expect(v.exitCode).toBe(1);
    expect(v.diagnostics.join(" ")).toMatch(/env -S\/--split-string argv expansion is unanalyzable/);

    // Non-vacuity twins: the `=` exclusion keeps the pinned assignment law and
    // git-like words lawful — the widened boundary never overfires.
    for (const cmd of [
      ["env", "-S", "FOO=git diff"], // word-initial assignment, not execution
      ["env", "-S", "gitignore cleanup"], // git-like word, not command position
      ["env", "-S", "mix ggen_igniter.sync --check"],
      ["env", "-S", "${GIT_DIR} status"] // bare reference to a git-flavored var name
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(false);
    }
  });

  test("falsifier: env -S assign-and-expand git (${VAR=git}) crosswalks — expansion-context `=` is a boundary, word-initial `FOO=git` stays lawful (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-17: GIT_WORD_BOUNDARY_RE excluded `=` from the
    // boundary-before class wholesale, so the `${VAR=git}` assign-and-expand
    // morphology stayed unwitnessed — GNU env -S assigns the default word and
    // EXPANDS to it, making `env -S "${V=git} diff"` a real `git diff` execution
    // while the payload literal carries no boundary-delimited git word. The stale
    // "orchestrator's opaque refuse covers the whole -S class" justification died
    // with the witnessed predicate-only courts (marketplace-court.ts:337 capsule
    // gate, igniter-sync.ts:212, ui-layout-court.ts:444, sjira-adapter.ts:469 —
    // no orchestrator opaque guard), the same class the 2026-12-15/12-17 audits
    // closed for `:`/`-`/`+` and clean-payload-git-tail morphologies. The widening
    // is context-guarded (`\$\{[^}]*=`): a word-initial `FOO=git` is an env
    // ASSIGNMENT labeling the FOLLOWING word, never a git execution, and the
    // `${VAR?git}` / `${VAR:?git}` error-MESSAGE forms never execute — all stay
    // outside the law (`${VAR:=git}` was already covered by the `:` boundary).
    for (const cmd of [
      ["env", "-S", "${V=git} diff"], // unset → assign git + expand → executes git
      ["env", "-S", "${V=git}"], // expansion is the whole command word
      ["env", "-S", "x=${V=git} log"], // mid-payload expansion
      ["env", "--split-string=${V=git} status"], // attached long form
      ["env", "-S${V=git} diff"], // attached short form
      ["env", "-u", "FOO", "--", "env", "-S", "${V=git} diff"], // stop token + nested env
      ["env", "env", "-S", "${V=git} diff"], // direct nested env
      ["env", "-S", "${A=B=git} diff"], // multi-assign expansion body
      ["sh", "-c", "${V=git} status"] // shell twin of the same POSIX morphology
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(true);
    }
    // Orchestrator precedence unchanged: -S shapes still land on the opaque
    // refuse naming the -S law, never a pass.
    const v = evaluateCleanRoomDrift(["env", "-S", "${V=git} diff"], {
      status: 0,
      stdout: "",
      stderr: ""
    });
    expect(v.kind).toBe("refuse");
    expect(v.exitCode).toBe(1);
    expect(v.diagnostics.join(" ")).toMatch(/env -S\/--split-string argv expansion is unanalyzable/);

    // Non-vacuity twins: word-initial assignments, message operators, bare
    // references and git-like words stay lawful — the context-guarded widening
    // never overfires into the pinned assignment class.
    for (const cmd of [
      ["env", "-S", "FOO=git diff"], // word-initial assignment labels `diff`, not git
      ["env", "-S", "${V?git} status"], // ? = error MESSAGE text, never executes
      ["env", "-S", "${V:?git} status"], // :? = error MESSAGE text, never executes
      ["env", "-S", "${GIT_DIR} status"], // bare reference, no `=` in expansion body
      ["env", "-S", "gitignore ${V=bin} cleanup"], // git-like word + non-git expansion
      ["env", "-S", "${V=echo} hi"] // non-git expansion word
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(false);
    }
  });

  test("falsifier: case-variant wrapper basenames (ENV/Env/SH/BASH) stay inside the guard predicates (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-18: the GIT/Git case law (clean-room-drift.ts
    // boundary comment) covered the git basename but not the wrapper basenames
    // upstream of it — the env-walker gates (isOpaqueEnvExpansion /
    // opaqueSplitStringPayload / unwrapEnvCmd) and the shell-script scanner
    // (findShellScript) compared basenames case-SENSITIVELY, so on a
    // case-insensitive filesystem (darwin/APFS) `ENV -S "git diff"` and
    // `SH -c "git diff"` really execute env/sh + git while every walker missed,
    // isGitSyncCmd returned false, and the predicate-only courts (capsule gate
    // consumes isGitSyncCmd alone) admitted the shape. Guard basenames are
    // case-folded now; admission grammars (mix/ggen exact equality) deliberately
    // stay lowercase-exact — refusing `MIX …` is over-refusal that only relabels
    // a diagnostic, never an admission hole.
    for (const cmd of [
      ["ENV", "-S", "git diff"], // case-variant env wrapper, split-string git payload
      ["Env", "-S", "git diff"], // mixed-case env wrapper
      ["ENV", "-u", "FOO", "git", "diff"], // case-variant wrapper, separate-value flag
      ["ENV", "--", "git", "diff"], // case-variant wrapper, stop token + git tail
      ["env", "ENV", "-S", "git diff"], // nested case-variant env
      ["SH", "-c", "git diff"], // case-variant shell wrapper
      ["BASH", "-ec", "true; git diff"], // case-variant shell, flag cluster
      ["Dash", "-c", "git status"] // mixed-case dash
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(true);
      const v = evaluateCleanRoomDrift(cmd, { status: 0, stdout: "", stderr: "" });
      expect(v.kind).toBe("refuse");
      expect(v.exitCode).toBe(1);
    }
    // -S payload witness through a case-variant wrapper crosswalks too.
    expect(isGitSyncCmd(["ENV", "-S", "${V=git} diff"])).toBe(true);

    // Case-variant shell-wrapped noop is the honest identity stub (loud_skip),
    // and a case-variant env wrapping the EXACT admitted grammar still admits —
    // the case-fold must never over-refuse the lawful lowercase-equivalent class.
    expect(isNoopCleanRoomCmd(["SH", "-c", "true"])).toBe(true);
    const noop = evaluateCleanRoomDrift(["SH", "-c", "true"], { status: 0, stdout: "", stderr: "" });
    expect(noop.kind).toBe("loud_skip");
    expect(noop.exitCode).toBe(3);
    expect(noop.noopStub).toBe(true);

    expect(isIgniterCheckCmd(["ENV", "MIX_ENV=prod", "mix", "ggen_igniter.sync", "--check"])).toBe(true);
    expect(isIgniterCheckCmd(["Env", "--", "mix", "ggen_igniter.sync", "--check"])).toBe(true);
    const ok = evaluateCleanRoomDrift(
      ["ENV", "FOO=1", "mix", "ggen_igniter.sync", "--check"],
      { status: 0, stdout: "", stderr: "" }
    );
    expect(ok.kind).toBe("pass");
    expect(ok.exitCode).toBe(0);

    // Admission grammars stay lowercase-exact: case-variant binaries refuse
    // (over-refusal = diagnostic relabel only, never an admission hole).
    expect(isIgniterCheckCmd(["MIX", "ggen_igniter.sync", "--check"])).toBe(false);
    expect(isGgenDryRunCmd(["GGEN", "sync", "run", "--dry-run"])).toBe(false);
    const mixRef = evaluateCleanRoomDrift(["MIX", "ggen_igniter.sync", "--check"], {
      status: 0,
      stdout: "clean",
      stderr: ""
    });
    expect(mixRef.kind).toBe("refuse");
  });

  test("falsifier: CLEAN -S payload does not clear a git TAIL — payload scan may not early-return past the tail re-scan (A06 tripwire)", () => {
    // Witnessed A06 probe 2026-12-17: isGitSyncCmd returned the payload scan's
    // verdict directly (`if (payload !== null) return …`), so a CLEAN payload with a
    // git-bearing plain tail escaped the fallacy crosswalk — env -S PREPENDS payload
    // words and the tail tokens execute after them (`env -S "FOO=1" git diff` really
    // runs git diff). Predicate-only courts (marketplace-court.ts capsule gate,
    // igniter-sync, ui-layout-court, sjira-adapter — no orchestrator opaque guard)
    // previously admitted the mixed shape into digest-equality evidence riding: the
    // same fallacy class the 2026-12-15 audit closed for git-bearing payloads, in the
    // inverted morphology.
    for (const cmd of [
      ["env", "-S", "FOO=1", "git", "diff"], // clean assignment payload + git tail
      ["env", "-S", "true", "sh", "-c", "git diff"], // clean noop payload + shell-wrapped git
      ["env", "--split-string=FOO=1", "git", "status"], // attached long payload + git tail
      ["env", "-Strue", "git", "log"], // attached short payload + git tail
      ["env", "env", "-S", "FOO=1", "git", "diff"] // direct nested env, mixed morphology
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(true);
    }

    // Orchestrator precedence unchanged: the mixed shape still lands on the opaque
    // refuse naming the -S law (its EXECUTED argv remains unprovable), never the git
    // label and never a pass.
    const v = evaluateCleanRoomDrift(["env", "-S", "FOO=1", "git", "diff"], {
      status: 0,
      stdout: "",
      stderr: ""
    });
    expect(v.kind).toBe("refuse");
    expect(v.exitCode).toBe(1);
    expect(v.diagnostics.join(" ")).toMatch(/env -S\/--split-string argv expansion is unanalyzable/);

    // Non-vacuity twins: a NON-git tail behind a clean payload stays outside the git
    // law (the capsule's deliberately-arbitrary-real-cmd class is unaffected), and
    // non-git admission grammars are not fabricated by the tail re-scan.
    for (const cmd of [
      ["env", "-S", "FOO=1", "echo", "hi"],
      ["env", "-S", "true", "mix", "ggen_igniter.sync", "--check"],
      ["env", "-S", "FOO=1", "ggen", "sync", "run", "--dry-run"]
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(false);
    }
    expect(isIgniterCheckCmd(["env", "-S", "FOO=1", "mix", "ggen_igniter.sync", "--check"])).toBe(false);
    expect(isGgenDryRunCmd(["env", "-S", "FOO=1", "ggen", "sync", "run", "--dry-run"])).toBe(false);
  });

  test("falsifier: default-empty expansion concat (${UNSET:-}git) crosswalks — boundary-BEFORE '}' carries the real git execution (A06 tripwire)", // Witnessed A06 audit 2026-12-20 (wave 1): clean-room-drift.ts boundary law claimed
    // "boundary-BEFORE `}` carries the real git execution `${UNSET:-}git status`"
    // but no probe pinned it — env -S / shell default-empty expansion CONCATENATES
    // the empty default onto git, so `${UNSET:-}git status` really executes git
    // while the literal carries no space-delimited git word. The `}` boundary-before
    // entry must stay in GIT_WORD_BOUNDARY_RE; path-carrying defaults
    // (`${V:-/usr/bin/git}`) ride the same boundary + path-prefix class.
    () => {
    for (const cmd of [
      ["sh", "-c", "${UNSET:-}git status"], // shell twin: default-empty concat
      ["env", "-S", "${UNSET:-}git status"], // payload twin
      ["env", "-S", "${V:-/usr/bin/git} diff"], // path-carrying default after `:` boundary
      ["env", "-S", "x=1 git"] // git as second word via payload field splitting
    ]) {
      expect(isGitSyncCmd(cmd)).toBe(true);
    }
    const v = evaluateCleanRoomDrift(["sh", "-c", "${UNSET:-}git status"], {
      status: 0,
      stdout: "",
      stderr: ""
    });
    expect(v.kind).toBe("refuse");
    expect(v.exitCode).toBe(1);
    expect(v.diagnostics.join(" ")).toMatch(/git\* sync cmd is the clean-room fallacy/);

    // Non-vacuity: a BARE ${git} reference is a variable EXPANSION (never execution)
    // and must stay outside the fallacy law.
    expect(isGitSyncCmd(["env", "-S", "${git} status"])).toBe(false);
  });
});
