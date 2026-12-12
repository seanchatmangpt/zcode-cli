import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_REDACT_ENV,
  containsUnredactedSecretsOrPii,
  pseudonymizeActor,
  redactComplianceData,
  redactComplianceText
} from "../src/compliance/redactor.ts";
import { ReceiptSink, isDfcmStubNonAdmit } from "../src/adapters/receipt-sink.ts";
import type { Standing } from "../src/adapters/types.ts";

const SCRIPT = resolve(import.meta.dir, "../scripts/capability-snapshot.sh");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

// Construct credential test values dynamically to avoid static scanner noise while testing real patterns.
const TEST_JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ1c2VyMSJ9", "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"].join(".");
const TEST_PEM = [
  "-----BEGIN PRIVATE KEY-----",
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7",
  "-----END PRIVATE KEY-----"
].join("\n");

describe("F04 unified redactor & capability-snapshot alignment (zero-mock Chicago)", () => {
  test("Suite 1: credential parity + compound/case-insensitive keys + prose & empty preservation", () => {
    const input = {
      apiKey: "sk-1234",
      api_key: "x1y2z3w",
      token: "a",
      secret: "sec1",
      password: "pw",
      authorization: "Basic abc123",
      access_token: "at_99",
      refresh_token: "rt_88",
      refreshtoken: "rt_77",
      authToken: "auth_66",
      accessToken: "acc_55",
      refreshToken: "ref_44",
      client_secret: "cs_33",
      "x-api-key": "xak_22",
      private_key: "pk_11",
      APIKEY: "UPPER_1",
      Refresh_Token: "Mixed_2",
      AUTHORIZATION: "Token tok_9ce8af974b",
      emptyKey: "",
      apiKeyEmpty: "",
      prose: "the token bucket refills",
      emptyProse: "",
      max_tokens: 4096,
      tokenizer: "o200k_base",
      token_count: "128",
      nestedEscaped: JSON.stringify({ content: JSON.stringify({ Refresh_Token: "rt_nested", apiKey: "" }) }),
      urlWithUserInfo: "https://svc_user:s3cr3tPass@api.example.com/v1/run"
    };
    // Ensure key named apiKey with empty string stays ""
    const withEmptySecret = { ...input, apiKey: "" };
    const out = redactComplianceData(withEmptySecret, { redactPii: false });

    expect(out.apiKey).toBe("");
    expect(out.api_key).toBe("REDACTED");
    expect(out.token).toBe("REDACTED");
    expect(out.secret).toBe("REDACTED");
    expect(out.password).toBe("REDACTED");
    expect(out.authorization).toBe("REDACTED");
    expect(out.access_token).toBe("REDACTED");
    expect(out.refresh_token).toBe("REDACTED");
    expect(out.refreshtoken).toBe("REDACTED");
    expect(out.authToken).toBe("REDACTED");
    expect(out.accessToken).toBe("REDACTED");
    expect(out.refreshToken).toBe("REDACTED");
    expect(out.client_secret).toBe("REDACTED");
    expect(out["x-api-key"]).toBe("REDACTED");
    expect(out.private_key).toBe("REDACTED");
    expect(out.APIKEY).toBe("REDACTED");
    expect(out.Refresh_Token).toBe("REDACTED");
    expect(out.AUTHORIZATION).toBe("REDACTED");
    expect(out.prose).toBe("the token bucket refills");
    expect(out.emptyProse).toBe("");
    expect(out.max_tokens).toBe(4096);
    expect(out.tokenizer).toBe("o200k_base");
    expect(out.token_count).toBe("128");
    expect(out.nestedEscaped).toContain("REDACTED");
    expect(out.nestedEscaped).toContain('\\"apiKey\\":\\"\\"');
    expect(out.urlWithUserInfo).toBe("https://svc_user:REDACTED@api.example.com/v1/run");

    // Verify Bearer & Auth schemes in free text
    expect(redactComplianceText("Bearer sk-live-9ce8af97", { redactPii: false })).toBe("Bearer REDACTED");
    expect(redactComplianceText("authorization: sk-live-9ce8af97", { redactPii: false })).toBe(
      "authorization: REDACTED"
    );
    expect(redactComplianceText("the token bucket refills", { redactPii: false })).toBe("the token bucket refills");
    expect(redactComplianceText("", { redactPii: false })).toBe("");
  });

  test("Suite 2: JWT and multiline/escaped PEM private keys", () => {
    const res = redactComplianceData(
      {
        authLine: `Authorization: Bearer ${TEST_JWT}`,
        pemBlock: TEST_PEM,
        escapedPem: JSON.stringify({ key: TEST_PEM })
      },
      { redactPii: false }
    );
    expect(res.authLine).toBe("Authorization: Bearer REDACTED");
    expect(res.pemBlock).toBe("REDACTED");
    expect(res.escapedPem).not.toContain("PRIVATE KEY");
    expect(containsUnredactedSecretsOrPii(JSON.stringify(res), { redactPii: false })).toBe(false);
  });

  test("Suite 3: [ocel].redact_env / [compliance].redact_env & envSecrets", () => {
    expect(DEFAULT_REDACT_ENV).toEqual(["API_KEY", "AUTHORIZATION", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]);
    const env = {
      OPENAI_API_KEY: "sk-proj-real-test-secret-999",
      CUSTOM_TOKEN: "cust-tok-888",
      SHORT_NOISE: "1"
    };
    const out = redactComplianceData(
      {
        msg: "used sk-proj-real-test-secret-999 and cust-tok-888 on turn 1",
        explicit: "manual-secret-value"
      },
      {
        redactPii: false,
        redactEnv: ["OPENAI_API_KEY", "CUSTOM_TOKEN", "SHORT_NOISE", "MISSING_VAR"],
        env,
        envSecrets: ["manual-secret-value"]
      }
    );
    expect(out.msg).toBe("used REDACTED and REDACTED on turn 1");
    expect(out.explicit).toBe("REDACTED");
    expect(containsUnredactedSecretsOrPii(JSON.stringify(out), {
      redactPii: false,
      redactEnv: ["OPENAI_API_KEY", "CUSTOM_TOKEN"],
      env,
      envSecrets: ["manual-secret-value"]
    })).toBe(false);
  });

  test("Suite 4: GDPR PII redaction (emails, IPv4, IPv6, OS home paths) vs non-PII preservation", () => {
    const sample = {
      email: "alice.smith@example.org",
      npmPkg: "@earendil-works/pi-tui",
      ip4: "connect 192.168.1.10 and 10.0.0.1:8080",
      semver: "version 3.14.3 and 26.9.22",
      oid: "oid 1.3.6.1.4.1",
      ip6: "hosts 2001:0db8:85a3:0000:0000:8a2e:0370:7334 fe80::1 ::1 ::ffff:192.0.2.128",
      nonIp6: "19:15:56 owl::Thing std::vector dead::beef",
      macPath: "/Users/sac/.zcode/v2/setting.json",
      linuxPath: "/home/alice/work/repo"
    };

    const piiRedacted = redactComplianceData(sample, { redactPii: true });
    expect(piiRedacted.email).toBe("REDACTED");
    expect(piiRedacted.npmPkg).toBe("@earendil-works/pi-tui");
    expect(piiRedacted.ip4).toBe("connect REDACTED and REDACTED:8080");
    expect(piiRedacted.semver).toBe("version 3.14.3 and 26.9.22");
    expect(piiRedacted.oid).toBe("oid 1.3.6.1.4.1");
    expect(piiRedacted.ip6).toBe("hosts REDACTED REDACTED REDACTED REDACTED");
    expect(piiRedacted.nonIp6).toBe("19:15:56 owl::Thing std::vector dead::beef");
    expect(piiRedacted.macPath).toBe("/Users/REDACTED/.zcode/v2/setting.json");
    expect(piiRedacted.linuxPath).toBe("/home/REDACTED/work/repo");
    // Idempotent second pass
    expect(redactComplianceData(piiRedacted, { redactPii: true })).toEqual(piiRedacted);
    expect(containsUnredactedSecretsOrPii(JSON.stringify(piiRedacted), { redactPii: true })).toBe(false);

    // Secret-only mode preserves paths/emails/IPs
    const secretOnly = redactComplianceData(sample, { redactPii: false });
    expect(secretOnly).toEqual(sample);
  });

  test("Suite 5: pseudonymizeActor deterministic HMAC-SHA256 & fail-closed salt check", () => {
    const expected = createHmac("sha256", "salt-v1").update("actor-alice", "utf8").digest("hex");
    const got = pseudonymizeActor("actor-alice", "salt-v1");
    expect(got).toBe(expected);
    expect(got).not.toBe(pseudonymizeActor("actor-alice", "salt-v2"));
    expect(containsUnredactedSecretsOrPii(got)).toBe(false);

    expect(() => pseudonymizeActor("actor-alice", "")).toThrow(/REDACTION_FAILURE/);
    expect(() => pseudonymizeActor("", "salt-v1")).toThrow(/REDACTION_FAILURE/);
  });

  test("Suite 6: containsUnredactedSecretsOrPii anti-vacuity & circular/Date robustness", () => {
    expect(containsUnredactedSecretsOrPii('{"apiKey":"abc1234"}')).toBe(true);
    expect(containsUnredactedSecretsOrPii(`Bearer ${TEST_JWT}`)).toBe(true);
    expect(containsUnredactedSecretsOrPii(TEST_PEM)).toBe(true);
    expect(containsUnredactedSecretsOrPii("user@example.com", { redactPii: true })).toBe(true);
    expect(containsUnredactedSecretsOrPii("/Users/sac/.zcode/x", { redactPii: true })).toBe(true);

    expect(containsUnredactedSecretsOrPii("the token bucket refills")).toBe(false);
    expect(containsUnredactedSecretsOrPii("")).toBe(false);
    expect(containsUnredactedSecretsOrPii('{"apiKey":""}')).toBe(false);
    expect(containsUnredactedSecretsOrPii("Authorization: Bearer REDACTED")).toBe(false);

    const ts = new Date("2026-08-01T00:00:00.000Z");
    const obj: Record<string, unknown> = { createdAt: ts, secret: "s1" };
    obj.self = obj;
    const redacted = redactComplianceData(obj);
    expect(redacted.createdAt).toBe(ts);
    expect(redacted.secret).toBe("REDACTED");
    expect(redacted.self).toBe("[Circular]");
  });

  test("Suite 7: real subprocess capability-snapshot.sh redacts <8-char, compound, JWT, PEM, TOML, escaped JSON & fails closed on >2MB", () => {
    const home = makeTempDir("capsnap-f04-");
    const repo = join(home, "repo");
    const extractDir = join(home, "extracted");
    mkdirSync(join(home, ".zcode", "cli"), { recursive: true });
    mkdirSync(repo, { recursive: true });
    mkdirSync(extractDir, { recursive: true });

    // Initialize a real git repo for untracked file redaction check
    Bun.spawnSync(["git", "init"], { cwd: repo, stdout: "pipe", stderr: "pipe", timeout: 15_000 });
    writeFileSync(
      join(repo, "untracked-secrets.json"),
      JSON.stringify({
        shortKey: "ok",
        apiKey: "abc1234",
        Refresh_Token: "rt_short",
        prose: "the token bucket refills"
      }),
      "utf8"
    );

    writeFileSync(
      join(home, ".zcode", "cli", "config.json"),
      JSON.stringify({
        apiKey: "abc1234",
        token: "x1y2z3w",
        refresh_token: "rt_123",
        Refresh_Token: "Rt_Mixed",
        emptySecret: "",
        nested: JSON.stringify({ access_token: "at_9" }),
        escaped3: JSON.stringify({ inner: JSON.stringify({ refresh_token: "rt_nested_3level" }) }),
        jwt: TEST_JWT,
        auth: "Authorization: Basic abc123",
        bearer: "Bearer tok_9ce8af974b",
        prose: "the token bucket refills"
      }),
      "utf8"
    );
    mkdirSync(join(home, ".zcode", "workspace"), { recursive: true });
    writeFileSync(join(home, ".zcode", "workspace", "key.txt"), `${TEST_PEM}\n`, "utf8");
    writeFileSync(
      join(home, ".zcode", "workspace", "secrets.toml"),
      "refresh_token = \"rt_toml_1\"\napi_key = 'sk_single_quote'\npassword = ''\npasswd = sk_bare_unquoted\nclient_secret=envstyle_bare\n",
      "utf8"
    );

    const env = {
      PATH: process.env.PATH ?? "",
      HOME: home,
      ZCODE_REPO: repo,
      ZCODE_APP: join(home, "no-such-app"),
      ZCODE_BACKUP_ROOT: join(home, "backups")
    };

    const saveRes = Bun.spawnSync(["bash", SCRIPT, "save"], { env, stdout: "pipe", stderr: "pipe", timeout: 15_000 });
    expect(saveRes.exitCode).toBe(0);

    const snaps = readdirSync(join(home, "backups"));
    expect(snaps.length).toBe(1);
    const snapDir = join(home, "backups", snaps[0]!);

    const tarRes = Bun.spawnSync(["tar", "-xzf", join(snapDir, "user-state.tar.gz"), "-C", extractDir], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000
    });
    expect(tarRes.exitCode).toBe(0);

    const restoredConfig = JSON.parse(
      readFileSync(join(extractDir, home.slice(1), ".zcode", "cli", "config.json"), "utf8")
    ) as Record<string, string>;
    expect(restoredConfig.apiKey).toBe("REDACTED");
    expect(restoredConfig.token).toBe("REDACTED");
    expect(restoredConfig.refresh_token).toBe("REDACTED");
    expect(restoredConfig.Refresh_Token).toBe("REDACTED");
    expect(restoredConfig.emptySecret).toBe("");
    expect(restoredConfig.nested).toContain("REDACTED");
    expect(restoredConfig.escaped3).toContain("REDACTED");
    expect(restoredConfig.escaped3).not.toContain("rt_nested_3level");
    expect(restoredConfig.jwt).toBe("REDACTED");
    expect(restoredConfig.auth).toBe("Authorization: Basic REDACTED");
    expect(restoredConfig.bearer).toBe("Bearer REDACTED");
    expect(restoredConfig.prose).toBe("the token bucket refills");

    const restoredKey = readFileSync(join(extractDir, home.slice(1), ".zcode", "workspace", "key.txt"), "utf8");
    expect(restoredKey.trim()).toBe("REDACTED");

    const restoredToml = readFileSync(join(extractDir, home.slice(1), ".zcode", "workspace", "secrets.toml"), "utf8");
    expect(restoredToml).toContain('refresh_token = "REDACTED"');
    expect(restoredToml).toContain("api_key = 'REDACTED'");
    expect(restoredToml).toContain("password = ''");
    expect(restoredToml).toContain("passwd = REDACTED");
    expect(restoredToml).toContain("client_secret=REDACTED");
    expect(restoredToml).not.toContain("sk_bare_unquoted");
    expect(restoredToml).not.toContain("envstyle_bare");
    expect(redactComplianceText("api_key = sk_bare_unquoted\n", { redactPii: false })).toContain(
      "api_key = REDACTED"
    );
    expect(containsUnredactedSecretsOrPii("passwd = sk_bare_unquoted")).toBe(true);
    expect(containsUnredactedSecretsOrPii("passwd = REDACTED")).toBe(false);
    // RAISE-1: pwd key synced with ocel-tap / redactor SECRET_KEY_RE.
    expect(redactComplianceText('pwd = "hunter2"\n', { redactPii: false })).toContain('pwd = "REDACTED"');
    expect(containsUnredactedSecretsOrPii('pwd = "hunter2"', { redactPii: false })).toBe(true);
    expect(containsUnredactedSecretsOrPii('pwd = "REDACTED"', { redactPii: false })).toBe(false);

    const untrackedSnap = JSON.parse(readFileSync(join(snapDir, "repo", "untracked", "untracked-secrets.json"), "utf8"));
    expect(untrackedSnap.apiKey).toBe("REDACTED");
    expect(untrackedSnap.Refresh_Token).toBe("REDACTED");
    expect(untrackedSnap.prose).toBe("the token bucket refills");

    // Fail-closed >2MB anti-vacuity test: >2MB file skips redact_tree and must be caught by assert_no_secrets
    const bigHome = makeTempDir("capsnap-big-");
    mkdirSync(join(bigHome, ".zcode", "workspace"), { recursive: true });
    const bigPadding = "x".repeat(2_200_000);
    writeFileSync(
      join(bigHome, ".zcode", "workspace", "large.json"),
      `{"padding":"${bigPadding}","refresh_token":"rt_123"}\n`,
      "utf8"
    );
    const bigBackupRoot = join(bigHome, "backups");
    const bigFail = Bun.spawnSync(["bash", SCRIPT, "save"], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: bigHome,
        ZCODE_REPO: join(bigHome, "no-repo"),
        ZCODE_APP: join(bigHome, "no-app"),
        ZCODE_BACKUP_ROOT: bigBackupRoot
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000
    });
    expect(bigFail.exitCode).not.toBe(0);
    expect(bigFail.stderr.toString()).toContain("refusing to snapshot");
    expect(existsSync(bigBackupRoot) ? readdirSync(bigBackupRoot) : []).toEqual([]);

    // Fail-closed >2MB untracked repo file must also leave ZERO caps-* husk on disk
    const bigRepoHome = makeTempDir("capsnap-big-repo-");
    const bigRepo = join(bigRepoHome, "repo");
    const bigRepoBackupRoot = join(bigRepoHome, "backups");
    mkdirSync(join(bigRepoHome, ".zcode", "cli"), { recursive: true });
    mkdirSync(bigRepo, { recursive: true });
    writeFileSync(join(bigRepoHome, ".zcode", "cli", "config.json"), '{"model":"m1"}', "utf8");
    Bun.spawnSync(["git", "init"], { cwd: bigRepo, stdout: "pipe", stderr: "pipe", timeout: 15_000 });
    writeFileSync(
      join(bigRepo, "untracked_big.json"),
      `{"padding":"${bigPadding}","refresh_token":"rt_repo_big_123"}\n`,
      "utf8"
    );
    const bigRepoFail = Bun.spawnSync(["bash", SCRIPT, "save"], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: bigRepoHome,
        ZCODE_REPO: bigRepo,
        ZCODE_APP: join(bigRepoHome, "no-app"),
        ZCODE_BACKUP_ROOT: bigRepoBackupRoot
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000
    });
    expect(bigRepoFail.exitCode).not.toBe(0);
    expect(bigRepoFail.stderr.toString()).toContain("refusing to snapshot");
    expect(existsSync(bigRepoBackupRoot) ? readdirSync(bigRepoBackupRoot) : []).toEqual([]);
  }, 35_000);

  test("Suite 8: URL userinfo, custom replacement, 3+-level escaped JSON, quoted Authorization, non-string secrets, and truncated PEM symmetry", () => {
    // 1. URL userinfo under redactPii: false and redactPii: true (preserving domain hostname)
    const domainUrl = "https://svc_user:s3cr3tPass@api.example.com/v1/run";
    const redactedNoPii = redactComplianceText(domainUrl, { redactPii: false });
    expect(redactedNoPii).toBe("https://svc_user:REDACTED@api.example.com/v1/run");
    expect(containsUnredactedSecretsOrPii(redactedNoPii, { redactPii: false })).toBe(false);

    const redactedWithPii = redactComplianceText(domainUrl, { redactPii: true });
    expect(redactedWithPii).toBe("https://svc_user:REDACTED@api.example.com/v1/run");
    expect(containsUnredactedSecretsOrPii(redactedWithPii, { redactPii: true })).toBe(false);

    const ipUrl = "https://svc_user:pass@192.168.1.50/v1/run";
    const redactedIpUrl = redactComplianceText(ipUrl, { redactPii: true });
    expect(redactedIpUrl).toBe("https://svc_user:REDACTED@REDACTED/v1/run");
    expect(containsUnredactedSecretsOrPii(redactedIpUrl, { redactPii: true })).toBe(false);

    expect(containsUnredactedSecretsOrPii("https://u:REDACTED@localhost/x", { redactPii: true })).toBe(false);
    expect(containsUnredactedSecretsOrPii("https://u:REDACTED@localhost/x", { redactPii: false })).toBe(false);

    // 2. Custom replacement across URL userinfo, AUTH_SCHEME_RE, BEARER_RE, AUTH_RAW_RE, HOME_USER_PATH_RE
    const customOpts = { replacement: "[MASKED]", redactPii: true } as const;
    const customSamples = [
      domainUrl,
      "Authorization: Basic dXNlcjpwYXNz",
      'Authorization: "Basic dXNlcjpwYXNz"',
      "Bearer mysecret1234",
      "authorization: sk-live-9ce8af97",
      'authorization="sk-live-9ce8af97"',
      "/Users/alice/work/repo"
    ];
    for (const s of customSamples) {
      const masked = redactComplianceText(s, customOpts);
      expect(masked).toContain("[MASKED]");
      expect(redactComplianceText(masked, customOpts)).toBe(masked);
      expect(containsUnredactedSecretsOrPii(masked, customOpts)).toBe(false);
    }
    const customObjOut = redactComplianceData(
      { token: "secret123", msg: "Authorization: Bearer secret123", url: domainUrl },
      { replacement: "[MASKED]" }
    );
    expect(containsUnredactedSecretsOrPii(JSON.stringify(customObjOut), { replacement: "[MASKED]" })).toBe(false);

    // 3. 3-level & 4-level standalone stringified JSON + non-JSON log prefix
    const secretVal = "sk-super-secret-value-9999";
    const tripleStandalone = JSON.stringify(JSON.stringify(JSON.stringify({ apiKey: secretVal })));
    expect(containsUnredactedSecretsOrPii(tripleStandalone)).toBe(true);
    const redactedTriple = redactComplianceData(tripleStandalone);
    expect(redactedTriple).not.toContain(secretVal);
    expect(redactedTriple).toContain("REDACTED");
    expect(containsUnredactedSecretsOrPii(redactedTriple)).toBe(false);

    const quadStandalone = JSON.stringify(tripleStandalone);
    const redactedQuad = redactComplianceText(quadStandalone);
    expect(redactedQuad).not.toContain(secretVal);
    expect(containsUnredactedSecretsOrPii(redactedQuad)).toBe(false);

    const logPrefix3 = 'LOG_PREFIX {"mid":"{\\"inner\\":\\"{\\\\\\"apiKey\\\\\\":\\\\\\"sk-super-secret-value-9999\\\\\\"}\\"}"}';
    expect(containsUnredactedSecretsOrPii(logPrefix3)).toBe(true);
    const redactedLogPrefix3 = redactComplianceText(logPrefix3);
    expect(redactedLogPrefix3).not.toContain(secretVal);
    expect(redactedLogPrefix3).toContain("REDACTED");
    expect(containsUnredactedSecretsOrPii(redactedLogPrefix3)).toBe(false);

    // 4. Quoted Authorization headers
    expect(containsUnredactedSecretsOrPii('Authorization: "Basic dXNlcjpwYXNz"')).toBe(true);
    const qBasic = redactComplianceText('Authorization: "Basic dXNlcjpwYXNz"');
    expect(qBasic).toBe('Authorization: "Basic REDACTED"');
    expect(containsUnredactedSecretsOrPii(qBasic)).toBe(false);

    expect(containsUnredactedSecretsOrPii('authorization="Bearer sk-live-9ce8af97"')).toBe(true);
    const qBearer = redactComplianceText('authorization="Bearer sk-live-9ce8af97"');
    expect(qBearer).toBe('authorization="Bearer REDACTED"');
    expect(containsUnredactedSecretsOrPii(qBearer)).toBe(false);

    expect(containsUnredactedSecretsOrPii('authorization: "sk-live-9ce8af97"')).toBe(true);
    const qRaw = redactComplianceText('authorization: "sk-live-9ce8af97"');
    expect(qRaw).toBe('authorization: "REDACTED"');
    expect(containsUnredactedSecretsOrPii(qRaw)).toBe(false);

    // 5. Non-string sensitive key values
    const nonStrInput = {
      password: 123456,
      secret: false,
      apiKey: ["k1", "k2"],
      token: [],
      authToken: "",
      max_tokens: 4096
    };
    expect(containsUnredactedSecretsOrPii(JSON.stringify({ password: 123456, apiKey: ["k1"] }))).toBe(true);
    const nonStrRedacted = redactComplianceData<Record<string, unknown>>(nonStrInput);
    expect(nonStrRedacted).toEqual({
      password: "REDACTED",
      secret: "REDACTED",
      apiKey: ["REDACTED", "REDACTED"],
      token: [],
      authToken: "",
      max_tokens: 4096
    });
    expect(containsUnredactedSecretsOrPii(JSON.stringify(nonStrRedacted))).toBe(false);

    // 6. Truncated PEM private key headers symmetry
    const truncatedPem = "PEM header only: -----BEGIN RSA PRIVATE KEY----- abc";
    expect(containsUnredactedSecretsOrPii(truncatedPem)).toBe(true);
    const redactedTruncatedPem = redactComplianceText(truncatedPem);
    expect(redactedTruncatedPem).toBe("PEM header only: REDACTED");
    expect(containsUnredactedSecretsOrPii(redactedTruncatedPem)).toBe(false);
  });

  test("Suite 9: v27.1.1 non-HTTP, empty-user, and colon-less URL userinfo + backreference-free AUTH_RAW", () => {
    // 1. Non-HTTP URI schemes with user:pass
    const nonHttpUris = [
      ["postgres://admin:s3cr3t@db:5432/app", "postgres://admin:REDACTED@db:5432/app"],
      ["redis://default:r3d1sPass@cache.example.com:6379/0", "redis://default:REDACTED@cache.example.com:6379/0"],
      ["amqp://mq:pw123@broker.internal:5672/vhost", "amqp://mq:REDACTED@broker.internal:5672/vhost"],
      ["mongodb+srv://svc:m0ng0Pass@cluster0.example.net/db", "mongodb+srv://svc:REDACTED@cluster0.example.net/db"],
      ["wss://u1:wsSecret@stream.example.com/ws", "wss://u1:REDACTED@stream.example.com/ws"],
      ["ssh://deploy:sshPass@bastion.example.com", "ssh://deploy:REDACTED@bastion.example.com"]
    ] as const;

    for (const [raw, expected] of nonHttpUris) {
      expect(containsUnredactedSecretsOrPii(raw, { redactPii: false })).toBe(true);
      expect(containsUnredactedSecretsOrPii(raw, { redactPii: true })).toBe(true);
      const outNoPii = redactComplianceText(raw, { redactPii: false });
      const outWithPii = redactComplianceText(raw, { redactPii: true });
      expect(outNoPii).toBe(expected);
      expect(outWithPii).toBe(expected);
      expect(containsUnredactedSecretsOrPii(outNoPii, { redactPii: false })).toBe(false);
      expect(containsUnredactedSecretsOrPii(outWithPii, { redactPii: true })).toBe(false);
    }

    // 2. Empty-username URLs
    const emptyUserUris = [
      ["https://:secret@host/path", "https://:REDACTED@host/path"],
      ["redis://:s3cr3t@cache.example.com:6379/0", "redis://:REDACTED@cache.example.com:6379/0"]
    ] as const;
    for (const [raw, expected] of emptyUserUris) {
      expect(containsUnredactedSecretsOrPii(raw, { redactPii: false })).toBe(true);
      const outNoPii = redactComplianceText(raw, { redactPii: false });
      const outWithPii = redactComplianceText(raw, { redactPii: true });
      expect(outNoPii).toBe(expected);
      expect(outWithPii).toBe(expected);
      expect(containsUnredactedSecretsOrPii(outNoPii, { redactPii: false })).toBe(false);
      expect(containsUnredactedSecretsOrPii(outWithPii, { redactPii: true })).toBe(false);
    }

    // 3. Colon-less token-as-userinfo URLs (including redactPii: false and hosts without dot+TLD)
    const tokenUris = [
      ["https://ghp_secret123@github.com/org/repo", "https://REDACTED@github.com/org/repo"],
      ["https://tok_internal99@localhost/org/repo", "https://REDACTED@localhost/org/repo"],
      ["postgres://tok_pg99@db:5432/app", "postgres://REDACTED@db:5432/app"]
    ] as const;
    for (const [raw, expected] of tokenUris) {
      expect(containsUnredactedSecretsOrPii(raw, { redactPii: false })).toBe(true);
      expect(containsUnredactedSecretsOrPii(raw, { redactPii: true })).toBe(true);
      const outNoPii = redactComplianceText(raw, { redactPii: false });
      const outWithPii = redactComplianceText(raw, { redactPii: true });
      expect(outNoPii).toBe(expected);
      expect(outWithPii).toBe(expected);
      expect(containsUnredactedSecretsOrPii(outNoPii, { redactPii: false })).toBe(false);
      expect(containsUnredactedSecretsOrPii(outWithPii, { redactPii: true })).toBe(false);
    }

    // Non-userinfo '@' in path or query is not misclassified as URL userinfo under redactPii: false
    const pathAt = "https://example.com/users/alice@example.com?ref=1";
    expect(redactComplianceText(pathAt, { redactPii: false })).toBe(pathAt);
    expect(containsUnredactedSecretsOrPii(pathAt, { redactPii: false })).toBe(false);

    // 4. Backreference-free AUTH_RAW (double, single, bare)
    const authSamples = [
      ['authorization: "sk-live-double"', 'authorization: "REDACTED"'],
      ["authorization: 'sk-live-single'", "authorization: 'REDACTED'"],
      ["authorization: sk-live-bare", "authorization: REDACTED"],
      ['authorization="sk-eq-double"', 'authorization="REDACTED"'],
      ["authorization='sk-eq-single'", "authorization='REDACTED'"],
      ["authorization=sk-eq-bare", "authorization=REDACTED"]
    ] as const;
    for (const [raw, expected] of authSamples) {
      expect(containsUnredactedSecretsOrPii(raw, { redactPii: false })).toBe(true);
      const out = redactComplianceText(raw, { redactPii: false });
      expect(out).toBe(expected);
      expect(containsUnredactedSecretsOrPii(out, { redactPii: false })).toBe(false);
    }
  });

  test("Suite 10: secret-key compound shapes at all quote depths, TOML bare, and detection parity", () => {
    // Quoted JSON value wipe (previously missed: "secret_key" matched neither
    // the `secret` nor `secret-key` alternatives at full-string anchor).
    const quoted = '{"secret_key":"sk_v1"}';
    expect(containsUnredactedSecretsOrPii(quoted, { redactPii: false })).toBe(true);
    expect(redactComplianceText(quoted, { redactPii: false })).toBe('{"secret_key":"REDACTED"}');

    // Escaped nested JSON (1 level) structural wipe via isSensitiveKey
    const nested = JSON.stringify({ content: JSON.stringify({ secret_key: "sk_deep_1" }) });
    expect(redactComplianceData(nested, { redactPii: false })).toContain("REDACTED");
    expect(redactComplianceData(nested, { redactPii: false })).not.toContain("sk_deep_1");

    // Compound prefixed key at all three quote depths
    const triple = JSON.stringify(JSON.stringify(JSON.stringify({ client_secret_key: "csk_9999" })));
    const redactedTriple = redactComplianceText(triple, { redactPii: false });
    expect(redactedTriple).not.toContain("csk_9999");
    expect(redactedTriple).toContain("REDACTED");
    expect(containsUnredactedSecretsOrPii(redactedTriple, { redactPii: false })).toBe(false);

    // TOML bare assignment
    const tomlBare = "client_secret_key = csk_bare_1\n";
    expect(containsUnredactedSecretsOrPii(tomlBare, { redactPii: false })).toBe(true);
    expect(redactComplianceText(tomlBare, { redactPii: false })).toBe("client_secret_key = REDACTED\n");

    // Idempotence: already-redacted values are preserved on re-run
    const once = redactComplianceText(quoted, { redactPii: false });
    expect(redactComplianceText(once, { redactPii: false })).toBe(once);
  });

  test("Suite 10b: ReceiptSink ingest-redaction + flag-standing parity across ledger/loop_receipt/DFCM stub", () => {
    const home = makeTempDir("receipt-sink-parity-");
    const sink = new ReceiptSink({
      ledgerPath: join(home, "ledger.jsonl"),
      outDir: home,
      dfcmReceiptPath: join(home, "dfcm-stub.json"),
      cwd: resolve(import.meta.dir, "..")
    });
    const digestA = "d".repeat(64);
    const digestB = "e".repeat(64);
    const res = sink.closeCycle({
      cycleId: "cycle Authorization: Basic dXNlcjpwYXNz",
      startedAt: "2026-12-07T00:00:00.000Z",
      finishedAt: "2026-12-07T00:00:00.000Z",
      blocked: true,
      receipts: [
        {
          cycleId: "cycle-10b",
          workOrderId: "work bearer sk-live-9ce8af97",
          outcome: "ok authorization: sk-live-9ce8af97" as unknown as Standing,
          standing: "ALIVE",
          sha256Receipt: "a".repeat(64),
          baseSha: "b".repeat(40),
          artifactDigests: { api_key: digestA, "src/app.ts": digestB }
        }
      ]
    });

    // Flag honesty: caller-claimed ALIVE is BLOCKED everywhere under blocked=true
    expect(res.aggregateStanding).toBe("BLOCKED");
    expect(res.exitCode).toBe(2);

    const ledgerLine = JSON.parse(readFileSync(join(home, "ledger.jsonl"), "utf8").trim()) as {
      standing: string;
      workOrderId: string;
      cycleId: string;
    };
    expect(ledgerLine.standing).toBe("BLOCKED");
    expect(ledgerLine.workOrderId).not.toContain("sk-live-9ce8af97");
    expect(ledgerLine.cycleId).not.toContain("dXNlcjpwYXNz");

    const loop = JSON.parse(readFileSync(join(home, "loop_receipt.json"), "utf8")) as {
      outcomes: Array<{ standing: string }>;
      cycleId: string;
    };
    expect(loop.outcomes[0]!.standing).toBe("BLOCKED");
    expect(loop.cycleId).not.toContain("dXNlcjpwYXNz");

    const stub = JSON.parse(readFileSync(join(home, "dfcm-stub.json"), "utf8")) as {
      admit: boolean;
      non_admit: boolean;
      standing: string;
      cycle_id: string;
      consequence: { outcomes: Array<{ standing: string; work_order_id: string; artifact_digests?: Record<string, string> }> };
      replay: { commands: string[] };
    };
    // Non-admit stub honesty: schema + admit:false + non_admit:true, honest aggregate
    expect(isDfcmStubNonAdmit(stub)).toBe(true);
    expect(stub.standing).toBe("BLOCKED");
    expect(stub.consequence.outcomes[0]!.standing).toBe("BLOCKED");
    // Replay comment cites the flag-adjusted standing, never the raw ALIVE claim
    const comment = stub.replay.commands.find((c) => c.startsWith("# transition"))!;
    expect(comment).toContain("standing=BLOCKED");
    expect(comment).not.toContain("ALIVE");
    // Ingest redaction of caller free text in the stub body
    expect(stub.consequence.outcomes[0]!.work_order_id).not.toContain("sk-live-9ce8af97");
    expect(stub.cycle_id).not.toContain("dXNlcjpwYXNz");
    // artifactDigests: secret-shaped key scrubbed at ingest (close succeeds —
    // no egress-gate kill), lawful 64-hex digest value preserved byte-identical
    const digests = stub.consequence.outcomes[0]!.artifact_digests!;
    expect(digests["api_key"]).toBe("REDACTED");
    expect(digests["src/app.ts"]).toBe(digestB);
    // Defense-in-depth egress gate agrees: nothing credential-shaped remains
    expect(containsUnredactedSecretsOrPii(JSON.stringify(stub), { redactPii: false })).toBe(false);
  });

  test("Suite 10c: DFCM stub aggregate honesty — direct call cannot persist a standing above its own evidence", () => {
    const home = makeTempDir("receipt-sink-stub-honesty-");
    const sink = new ReceiptSink({
      ledgerPath: join(home, "ledger.jsonl"),
      outDir: home,
      dfcmReceiptPath: join(home, "dfcm-stub.json"),
      cwd: resolve(import.meta.dir, "..")
    });

    // F1 falsifier (2026-12-09): caller asserts aggregate ALIVE over a REFUSED
    // transition; the stub must derive its aggregate from flag-adjusted
    // standings, never trust the caller arguments.
    const path = sink.writeDfcmReceipt(
      {
        cycleId: "cycle-10c",
        startedAt: "2026-12-09T00:00:00.000Z",
        receipts: [
          {
            cycleId: "cycle-10c",
            workOrderId: "W-refused",
            outcome: "REFUSED",
            standing: "REFUSED",
            sha256Receipt: "a".repeat(64)
          }
        ]
      },
      "ALIVE", // lying caller-asserted aggregate
      0, // lying caller-asserted exit
      ["REFUSED"]
    );
    const stub = JSON.parse(readFileSync(path, "utf8")) as {
      standing: string;
      exit_code: number;
      consequence: { outcomes: Array<{ standing: string }> };
    };
    expect(stub.standing).toBe("REFUSED");
    expect(stub.exit_code).toBe(1);
    expect(stub.consequence.outcomes[0]!.standing).toBe("REFUSED");
    expect(isDfcmStubNonAdmit(stub)).toBe(true);

    // Empty evidence cannot read ALIVE: zero receipts -> UNKNOWN / exit 2.
    const emptyPath = sink.writeDfcmReceipt(
      { cycleId: "cycle-10c-empty", startedAt: "2026-12-09T00:00:00.000Z", receipts: [] },
      "ALIVE",
      0
    );
    const emptyStub = JSON.parse(readFileSync(emptyPath, "utf8")) as { standing: string; exit_code: number };
    expect(emptyStub.standing).toBe("UNKNOWN");
    expect(emptyStub.exit_code).toBe(2);

    // Flag parity on the derived aggregate: blocked flag drives BLOCKED / exit 2.
    const blockedPath = sink.writeDfcmReceipt(
      {
        cycleId: "cycle-10c-blocked",
        startedAt: "2026-12-09T00:00:00.000Z",
        blocked: true,
        receipts: [
          {
            cycleId: "cycle-10c-blocked",
            workOrderId: "W-blocked",
            outcome: "ALIVE",
            standing: "ALIVE",
            sha256Receipt: "b".repeat(64)
          }
        ]
      },
      "ALIVE",
      0
    );
    const blockedStub = JSON.parse(readFileSync(blockedPath, "utf8")) as {
      standing: string;
      exit_code: number;
      consequence: { outcomes: Array<{ standing: string }> };
    };
    expect(blockedStub.standing).toBe("BLOCKED");
    expect(blockedStub.exit_code).toBe(2);
    expect(blockedStub.consequence.outcomes[0]!.standing).toBe("BLOCKED");
  });

  test("Suite 10d: ALOOP v2 standing honesty + stub merge dominance (F2 falsifiers)", () => {
    const home = makeTempDir("receipt-sink-aloop-honesty-");
    const repoRoot = resolve(import.meta.dir, "..");
    const sink = new ReceiptSink({
      ledgerPath: join(home, "ledger.jsonl"),
      outDir: home,
      dfcmReceiptPath: join(home, "aloop-v2.json"),
      cwd: repoRoot
    });

    // F2-A: caller asserts aggregate ALIVE over a REFUSED transition; the
    // Chatman-5 receipt must derive its standing from the flag-adjusted
    // evidence, never from the caller argument (parity with stub F1, 2026-12-09).
    sink.writeAloopV2Receipt(
      {
        cycleId: "cycle-10d",
        startedAt: "2026-12-10T00:00:00.000Z",
        receipts: [
          {
            cycleId: "cycle-10d",
            workOrderId: "W-refused-aloop",
            outcome: "REFUSED",
            standing: "REFUSED",
            sha256Receipt: "a".repeat(64)
          }
        ]
      },
      "ALIVE", // lying caller-asserted aggregate
      0, // lying caller-asserted exit
      {
        workOrderId: "WO-10D-REFUSED",
        originAuthority: { grant: "lease-10d", actor: "zcode-cli-construct" },
        provider: { name: "zcode-cli" },
        providerExecutionId: "exec-10d-001"
      }
    );
    const refused = JSON.parse(readFileSync(join(home, "aloop-v2.json"), "utf8")) as {
      standing: { value: string };
    };
    expect(refused.standing.value).toBe("REFUSED(cycle_refused)");

    // F2-B: empty evidence cannot read ALIVE — zero receipts derive UNKNOWN.
    sink.writeAloopV2Receipt(
      { cycleId: "cycle-10d-empty", startedAt: "2026-12-10T00:00:00.000Z", receipts: [] },
      "ALIVE",
      0,
      {
        workOrderId: "WO-10D-EMPTY",
        originAuthority: { grant: "lease-10d-empty", actor: "zcode-cli-construct" },
        provider: { name: "zcode-cli" },
        providerExecutionId: "exec-10d-002"
      }
    );
    const empty = JSON.parse(readFileSync(join(home, "aloop-v2.json"), "utf8")) as {
      standing: { value: string };
    };
    expect(empty.standing.value).toBe("UNKNOWN");

    // F2-C: stub per-index merge follows severity dominance, not the numeric
    // exit-code order the two disagree on (REFUSED=1 < BLOCKED=2): a
    // court-adjusted REFUSED over derived BLOCKED must win (REFUSED / exit 1).
    const dominancePath = sink.writeDfcmReceipt(
      {
        cycleId: "cycle-10d-dominance",
        startedAt: "2026-12-10T00:00:00.000Z",
        blocked: true,
        receipts: [
          {
            cycleId: "cycle-10d-dominance",
            workOrderId: "W-dominance",
            outcome: "ALIVE",
            standing: "ALIVE",
            sha256Receipt: "c".repeat(64)
          }
        ]
      },
      "ALIVE",
      0,
      ["REFUSED"]
    );
    const dominance = JSON.parse(readFileSync(dominancePath, "utf8")) as {
      standing: string;
      exit_code: number;
      consequence: { outcomes: Array<{ standing: string }> };
    };
    expect(dominance.standing).toBe("REFUSED");
    expect(dominance.exit_code).toBe(1);
    expect(dominance.consequence.outcomes[0]!.standing).toBe("REFUSED");

    // Anti-raise twin: caller-adjusted ALIVE over derived BLOCKED keeps BLOCKED —
    // the merge must never let the caller lift a transition above its evidence.
    const antiRaisePath = sink.writeDfcmReceipt(
      {
        cycleId: "cycle-10d-anti-raise",
        startedAt: "2026-12-10T00:00:00.000Z",
        blocked: true,
        receipts: [
          {
            cycleId: "cycle-10d-anti-raise",
            workOrderId: "W-anti-raise",
            outcome: "ALIVE",
            standing: "ALIVE",
            sha256Receipt: "d".repeat(64)
          }
        ]
      },
      "REFUSED",
      1,
      ["ALIVE"]
    );
    const antiRaise = JSON.parse(readFileSync(antiRaisePath, "utf8")) as {
      standing: string;
      exit_code: number;
    };
    expect(antiRaise.standing).toBe("BLOCKED");
    expect(antiRaise.exit_code).toBe(2);
  });

  test("Suite 11: RFC 7519 alg:none (empty-signature) JWTs redact + detect like signed JWTs, idempotent", () => {
    // Falsifier (A09 audit 2026-12-10): JWT_RE required a >=4-char signature
    // segment, so an alg:none token ("header.payload." — empty signature, a
    // live bearer credential under classic alg-none acceptance) escaped BOTH
    // ingest redaction and every ReceiptSink / Art. 50 egress gate.
    const algNoneTrailingDot = "eyJhbGciOiJub25lIn0.eyJzdWIiOiJ1c2VyMSJ9.";
    const algNoneInline = "tok eyJhbGciOiJub25lIn0.eyJzdWIiOiJ1c2VyMSJ9 end";
    for (const raw of [algNoneTrailingDot, algNoneInline]) {
      expect(containsUnredactedSecretsOrPii(raw, { redactPii: false })).toBe(true);
      const out = redactComplianceText(raw, { redactPii: false });
      expect(out).not.toContain("eyJhbGciOiJub25lIn0");
      expect(out).not.toContain("eyJzdWIiOiJ1c2VyMSJ9");
      // Idempotent second pass
      expect(redactComplianceText(out, { redactPii: false })).toBe(out);
      expect(containsUnredactedSecretsOrPii(out, { redactPii: false })).toBe(false);
    }

    // Controls: signed JWT and empty-payload JWT stay detected + fully redacted
    const signed = `Bearer ${TEST_JWT}`;
    const emptyPayload = "eyJhbGciOiJIUzI1NiJ9.e30.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    for (const raw of [signed, emptyPayload]) {
      expect(containsUnredactedSecretsOrPii(raw, { redactPii: false })).toBe(true);
      const out = redactComplianceText(raw, { redactPii: false });
      expect(out).not.toContain("eyJ");
      expect(containsUnredactedSecretsOrPii(out, { redactPii: false })).toBe(false);
    }

    // Structural parity under a non-secret key: shape-level redaction still fires
    const wrapped = redactComplianceData({ state: algNoneTrailingDot }, { redactPii: false });
    expect(JSON.stringify(wrapped)).not.toContain("eyJzdWIiOiJ1c2VyMSJ9");
    expect(containsUnredactedSecretsOrPii(JSON.stringify(wrapped), { redactPii: false })).toBe(false);
  });

  test("Suite 12: mid-line quoted secret assignments scrub + detect + idempotent; bare mid-line boundary pinned", () => {
    // Falsifier (A09 audit 2026-12-10): the TOML/COLON patterns are line-anchored,
    // so a quoted secret pasted mid-sentence into free text (Art. 50 notice, error
    // message, court summary) evaded ingest redaction AND every egress gate.
    // MIDLINE_DQ/SQ own quoted mid-line assignments — both quote styles:
    const midlineSamples = [
      ['leak api_key="sk-live-9ce8af97" suffix', 'leak api_key="REDACTED" suffix'],
      ["notice: token='sk-single-9ce8af97' embedded", "notice: token='REDACTED' embedded"],
      ['summary password = "p4ssw0rd-tail" mid', 'summary password = "REDACTED" mid']
    ] as const;
    for (const [raw, expected] of midlineSamples) {
      expect(containsUnredactedSecretsOrPii(raw, { redactPii: false })).toBe(true);
      const out = redactComplianceText(raw, { redactPii: false });
      expect(out).toBe(expected);
      expect(out).not.toContain("9ce8af97");
      // Egress-gate parity: redacted output passes the gate, idempotent on re-run
      expect(containsUnredactedSecretsOrPii(out, { redactPii: false })).toBe(false);
      expect(redactComplianceText(out, { redactPii: false })).toBe(out);
    }

    // Line-anchored behavior is unchanged by MIDLINE (regression control)
    expect(redactComplianceText('api_key = "sk_line_start"\n', { redactPii: false })).toBe(
      'api_key = "REDACTED"\n'
    );

    // Lawful bare mid-line assignments stay preserved: quotes imply assignment
    // context; bare mid-line values stay with the line-anchored patterns so
    // `max_tokens=512`-class log fields cannot collide (redactor.ts law).
    const lawfulBare = "set max_tokens=512 and tokenizer=o200k_base";
    expect(redactComplianceText(lawfulBare, { redactPii: false })).toBe(lawfulBare);
    expect(containsUnredactedSecretsOrPii(lawfulBare, { redactPii: false })).toBe(false);

    // RECORDED FAILED EDGE (boundary pin, A09 audit 2026-12-10): an UNQUOTED
    // mid-line bare secret assignment (`cookie=ses_…` mid-prose) is symmetrically
    // missed by redact AND detect — the documented quotes-only MIDLINE boundary.
    // Widening this requires a conscious redactor-recall decision, not a silent
    // one; if this test flips, the redactor recall surface changed deliberately.
    const unquotedMidlineBare = "err: cookie=ses_9ce8af974b; path=/";
    expect(redactComplianceText(unquotedMidlineBare, { redactPii: false })).toBe(unquotedMidlineBare);
  });
});
