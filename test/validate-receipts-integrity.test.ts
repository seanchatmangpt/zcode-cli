import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  admitAfterIntegrity,
  checkChatman5Structural,
  checkReceiptIntegrity,
  detectReceiptSchemaKind,
  resolveExternalValidator,
} from "../scripts/validate-receipts.ts";

describe("resolveExternalValidator", () => {
  test("prefers ~/.zcode over ~/.claude and never invents a path", () => {
    const root = mkdtempSync(join(tmpdir(), "dfcm-home-"));
    try {
      const zcodeDir = join(root, ".zcode", "dfcm");
      const claudeDir = join(root, ".claude", "dfcm");
      // missing → missing
      expect(resolveExternalValidator(root).source).toBe("missing");
      // only claude → claude (legacy)
      mkdirSync(claudeDir, { recursive: true });
      writeFileSync(join(claudeDir, "validate_receipt.py"), "# stub\n");
      expect(resolveExternalValidator(root)).toEqual({
        path: join(claudeDir, "validate_receipt.py"),
        source: "claude",
      });
      // zcode present → zcode wins even if claude exists
      mkdirSync(zcodeDir, { recursive: true });
      writeFileSync(join(zcodeDir, "validate_receipt.py"), "# zcode\n");
      expect(resolveExternalValidator(root)).toEqual({
        path: join(zcodeDir, "validate_receipt.py"),
        source: "zcode",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("checkReceiptIntegrity", () => {
  const known = new Set([
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  ]);
  const shaExists = (sha: string) => known.has(sha.toLowerCase());

  test("refuses nested ALIVE with nonzero replay exit", () => {
    const raw = JSON.stringify({
      identity: {
        subject: "demo",
        repo: ".",
        subject_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        base_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      },
      standing: { value: "PARTIAL_ALIVE", derived_from: "top" },
      replay: { commands: [{ cmd: "true", exit: 0 }] },
      r2: {
        identity: {
          subject: "r2",
          repo: ".",
          base_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        },
        standing: { value: "ALIVE", derived_from: "claimed green" },
        replay: {
          commands: [
            { cmd: "bun run typecheck", exit: 0 },
            { cmd: "bun run test:unit", exit: 1 },
          ],
        },
      },
    });
    const findings = checkReceiptIntegrity("fixture.json", { raw, shaExists });
    expect(findings.some((f) => f.rule === "ALIVE_WITH_NONZERO_EXIT")).toBe(true);
    expect(findings.map((f) => f.detail).join("\n")).toContain("test:unit");
  });

  test("admits PARTIAL_ALIVE with nonzero exits", () => {
    const raw = JSON.stringify({
      identity: {
        subject: "demo",
        repo: ".",
        subject_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        base_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      },
      standing: { value: "PARTIAL_ALIVE", derived_from: "honest red" },
      replay: { commands: [{ cmd: "bun run test:runtime", exit: 1 }] },
    });
    expect(checkReceiptIntegrity("ok.json", { raw, shaExists })).toEqual([]);
  });

  test("refuses bogus base_sha even under PARTIAL_ALIVE", () => {
    const raw = JSON.stringify({
      identity: {
        subject: "demo",
        repo: ".",
        subject_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        base_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      },
      standing: { value: "PARTIAL_ALIVE", derived_from: "x" },
      replay: { commands: [] },
      r2: {
        identity: {
          base_sha: "9edcf90b0468bb45b1e46cb16dcb1ecca44eabd0",
        },
        standing: { value: "PARTIAL_ALIVE" },
        replay: { commands: [] },
      },
    });
    const findings = checkReceiptIntegrity("bogus.json", { raw, shaExists });
    expect(findings.some((f) => f.rule === "BOGUS_SHA")).toBe(true);
    expect(findings[0]?.detail).toContain("9edcf90b0468bb45b1e46cb16dcb1ecca44eabd0");
  });

  test("live ZCODE-26923-01 trips ALIVE+exit:1 (r2 base_sha corrected to real commit)", () => {
    const findings = checkReceiptIntegrity("receipts/v26.9.23/ZCODE-26923-01.json");
    const rules = new Set(findings.map((f) => f.rule));
    expect(rules.has("ALIVE_WITH_NONZERO_EXIT")).toBe(true);
    // Padded short-hash 9edcf90b0468… was corrected to real 9edcf905b241… — no BOGUS_SHA.
    expect(rules.has("BOGUS_SHA")).toBe(false);
  }, 30_000); // live repo receipt I/O — load-tolerant budget, assertions unchanged
});

const v1Body = {
  identity: {
    subject: "demo",
    repo: "/tmp/repo",
    subject_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    base_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  },
  authority: { ceiling: "OBSERVE", grant: "NONE", actor: "test" },
  consequence: { commits: [], files_changed: [], remote_effects: [] },
  replay: { commands: [{ cmd: "true", exit: 0, cwd: "/tmp" }] },
  standing: { value: "PARTIAL_ALIVE", derived_from: "true" },
};

describe("Chatman-5 refusal floor (anti-vacuity: the structural gate must be able to refuse)", () => {
  test("refuses non-record root with exact refusal text", () => {
    expect(checkChatman5Structural(null)).toEqual(["<root>: receipt must be a JSON object"]);
    expect(checkChatman5Structural("receipt string")).toEqual([
      "<root>: receipt must be a JSON object",
    ]);
  });

  test("refuses missing Chatman-5 field with exact property name", () => {
    const noAuthority = { identity: v1Body.identity, consequence: v1Body.consequence, replay: v1Body.replay, standing: v1Body.standing };
    expect(checkChatman5Structural(noAuthority)).toContain(
      "<root>: 'authority' is a required Chatman-5 property",
    );
  });

  test("refuses empty identity.subject_sha", () => {
    const errs = checkChatman5Structural({
      ...v1Body,
      identity: { ...v1Body.identity, subject_sha: "" },
    });
    expect(errs).toContain("identity.subject_sha: required non-empty string");
  });

  test("refuses standing outside the public vocabulary and missing derived_from", () => {
    const errs = checkChatman5Structural({
      ...v1Body,
      standing: { value: "GHOST", derived_from: "x" },
    });
    expect(errs).toContain("standing.value: invalid standing enum 'GHOST'");

    const errs2 = checkChatman5Structural({
      ...v1Body,
      standing: { value: "ALIVE", derived_from: "" },
    });
    expect(errs2).toContain("standing.derived_from: required non-empty string");
  });

  test("refuses non-integer exit, empty cmd, and empty commands array with exact indices", () => {
    const errs = checkChatman5Structural({
      ...v1Body,
      replay: { commands: [{ cmd: "true", exit: "0" }] },
    });
    expect(errs).toContain("replay.commands[0].exit: required integer");

    const errs2 = checkChatman5Structural({
      ...v1Body,
      replay: { commands: [{ cmd: "  ", exit: 0 }] },
    });
    expect(errs2).toContain("replay.commands[0].cmd: required non-empty string");

    const errs3 = checkChatman5Structural({ ...v1Body, replay: { commands: [] } });
    expect(errs3).toContain("replay.commands: minItems 1");
  });
});

describe("checkReceiptIntegrity floor refusals (PARSE_ERROR + MALFORMED_REPLAY_COMMAND)", () => {
  const known = new Set([
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  ]);
  const shaExists = (sha: string) => known.has(sha.toLowerCase());

  test("invalid JSON raw trips PARSE_ERROR, never silent pass", () => {
    const findings = checkReceiptIntegrity("broken.json", { raw: "{not json", shaExists });
    expect(findings).toHaveLength(1);
    expect(findings[0]!.rule).toBe("PARSE_ERROR");
    expect(findings[0]!.detail).toContain("invalid JSON");
  });

  test("unreadable file trips PARSE_ERROR unreadable branch", () => {
    const findings = checkReceiptIntegrity("no/such/receipt-0xdec25.json");
    expect(findings).toHaveLength(1);
    expect(findings[0]!.rule).toBe("PARSE_ERROR");
    expect(findings[0]!.detail).toContain("unreadable");
  });

  test("non-object and non-integer command entries trip MALFORMED_REPLAY_COMMAND with exact index", () => {
    const raw = JSON.stringify({
      identity: {
        subject: "demo",
        repo: ".",
        subject_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        base_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      },
      standing: { value: "PARTIAL_ALIVE", derived_from: "x" },
      replay: { commands: ["not-an-object", { cmd: "true", exit: "zero" }] },
    });
    const findings = checkReceiptIntegrity("malformed.json", { raw, shaExists });
    const mf = findings.filter((f) => f.rule === "MALFORMED_REPLAY_COMMAND");
    expect(mf).toHaveLength(2);
    expect(mf[0]!.detail).toContain("replay.commands[0]: entry is not an object");
    expect(mf[1]!.detail).toContain("replay.commands[1]: non-integer exit (zero)");
    // A malformed entry must never masquerade as an ALIVE violation.
    expect(findings.every((f) => f.rule !== "ALIVE_WITH_NONZERO_EXIT")).toBe(true);
  });
});

describe("ALOOP v1/v2 adapter", () => {
  test("detectReceiptSchemaKind: pure v1 vs any v2 field vs invalid", () => {
    expect(detectReceiptSchemaKind(v1Body)).toBe("v1");
    expect(detectReceiptSchemaKind({ ...v1Body, work_order_id: "WO-1" })).toBe("v2");
    expect(detectReceiptSchemaKind({ identity: v1Body.identity })).toBe("invalid");
  });

  test("checkChatman5Structural admits complete v1 shape", () => {
    expect(checkChatman5Structural(v1Body)).toEqual([]);
  });

  test("golden ALOOP v2 fixture admits under live zcode validator", () => {
    const findings = checkReceiptIntegrity(
      "receipts/v26.11.20/golden-aloop-v2-admit.json",
    );
    expect(findings).toEqual([]);
    const external = resolveExternalValidator();
    expect(external.source).toBe("zcode");
    const result = admitAfterIntegrity({
      path: "receipts/v26.11.20/golden-aloop-v2-admit.json",
      external,
      allowIntegrityOnly: false,
    });
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
  }, 30_000); // live external validator subprocess (python3) — load-tolerant budget, assertions unchanged
});

// Zero-mock differential controls for the REAL sha oracle (defaultShaExists ->
// `git cat-file -t`): omitting the options object routes walkIntegrity through
// the module's genuine repository-object-store probe, never a stub. The admit
// control harvests real 40-hex commits from the live committed receipt; the
// refusal control witnesses the oracle's BOGUS_SHA firing — the gate must be
// able to refuse or it validates nothing (anti-vacuity).
describe("checkReceiptIntegrity real sha-oracle differential controls (defaultShaExists)", () => {
  const liveReceipt = JSON.parse(
    readFileSync(
      join(import.meta.dir, "..", "receipts", "v26.9.23", "ZCODE-26923-01.json"),
      "utf8",
    ),
  ) as { identity?: { subject_sha?: string; base_sha?: string } };
  const realSubjectSha = liveReceipt.identity?.subject_sha ?? "";
  const realBaseSha = liveReceipt.identity?.base_sha ?? "";

  test("real oracle admits a receipt whose SHAs are genuine commits in this repository", () => {
    // Guard the guard: anchors must be format-valid before the oracle runs.
    expect(realSubjectSha).toMatch(/^[0-9a-f]{40}$/);
    expect(realBaseSha).toMatch(/^[0-9a-f]{40}$/);
    const raw = JSON.stringify({
      identity: {
        subject: "zero-mock admit control",
        repo: ".",
        subject_sha: realSubjectSha,
        base_sha: realBaseSha,
      },
      standing: { value: "PARTIAL_ALIVE", derived_from: "real git object database" },
      replay: {
        commands: [
          { cmd: "bun test test/validate-receipts-integrity.test.ts", exit: 0 },
        ],
      },
    });
    // No options injection: the real defaultShaExists decides.
    expect(checkReceiptIntegrity("zero-mock-admit.json", { raw })).toEqual([]);
  });

  test("real oracle refuses a format-valid 40-hex that is not a commit in this repository", () => {
    const fabricated = "0123456789abcdef0123456789abcdef01234567";
    const raw = JSON.stringify({
      identity: {
        subject: "zero-mock refusal control",
        repo: ".",
        subject_sha: realSubjectSha,
        base_sha: fabricated,
      },
      standing: { value: "PARTIAL_ALIVE", derived_from: "fabricated sha" },
      replay: { commands: [{ cmd: "true", exit: 0 }] },
    });
    const findings = checkReceiptIntegrity("zero-mock-refuse.json", { raw });
    const bogus = findings.filter((f) => f.rule === "BOGUS_SHA");
    expect(bogus).toHaveLength(1);
    expect(bogus[0]!.detail).toContain(fabricated);
    expect(bogus[0]!.detail).toContain("is not a commit in this repository");
  });
});
