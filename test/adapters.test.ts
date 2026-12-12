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
  isNoopCleanRoomCmd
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
});
