// Leak-prevention tripwire (2026-09-23): credential-shaped values must be
// REDACTED before they enter the OCEL event chain. A tool result echoing a
// config file must never commit a secret into the tap's hashes, files or
// receipts — and because redaction happens at ingest, the hash chain must
// stay intact over redacted content.
//
// Real recorder, real recorded runtime fixture lines, real files. No mocks.
// Falsifiers from skeptic 91024e61 closed 2026-11-21 (FAIL→PASS).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  containsUnredactedSecretsOrPii,
  createComplianceRedactor,
  pseudonymizeActor
} from "../src/compliance/redactor.ts";
import { verifyChain } from "../src/generated/ocel.ts";
import {
  DUAL_LOG_JOIN_SCHEMA,
  OcelRecorder,
  buildDualLogJoinManifest,
  dualLogJoinBasename,
  isSecretfulOcelSeal,
  joinPathHasParentSegment,
  leaseIdentityObjectIds,
  parseDualLogJoinManifest,
  prepareOcelDiskWrite,
  readDualLogJoinManifest,
  receiptChainSubject,
  redactLeaseIdentityFields,
  redactSecrets,
  resolveDualLogJoinPaths,
  sanitizeSessionFileId,
  scrubLeaseIdentity,
  sealSjiraOcel,
  verifyOcelReceipt,
  writeDualLogJoinManifest,
  type OcelTapReceipt
} from "../src/ocel-tap.ts";
import {
  appendOutcome,
  appendPending,
  seal,
  verify,
  type Chain
} from "../src/generated/receipt.ts";
import { fixtures } from "./support/ocel.ts";

const fakeKey = "FAKEKEY-9ce8af9704914b78a47ecb91ded590c3";

describe("redactSecrets (pure)", () => {
  test("redacts credential-shaped values", () => {
    const text = JSON.stringify({
      apiKey: fakeKey,
      api_key: fakeKey,
      token: fakeKey,
      secret: fakeKey,
      password: fakeKey,
      headers: { Authorization: `Bearer ${fakeKey}` },
      note: "the token bucket refills"
    });
    const out = redactSecrets(text);
    expect(out.includes(fakeKey)).toBe(false);
    expect((out.match(/REDACTED/g) ?? []).length).toBe(6);
    // Ordinary prose containing a guarded word survives untouched.
    expect(out.includes("the token bucket refills")).toBe(true);
  });

  test("leaves text without credential shapes byte-identical", () => {
    const text = JSON.stringify({ id: "abc12345", path: "/Users/sac/.zcode/v2/setting.json" });
    expect(redactSecrets(text)).toBe(text);
  });

  test("redacts secrets embedded as escaped JSON inside string values", () => {
    // The real shape: a tool result echoing a config file arrives as a string
    // whose content is itself JSON, so the quotes are escaped in the line.
    const line = JSON.stringify({
      type: "tool_result",
      content: `{\"apiKey\":\"${fakeKey}\",\"note\":\"ok\"}`
    });
    const out = redactSecrets(line);
    expect(out.includes(fakeKey)).toBe(false);
    expect(out.includes("apiKey")).toBe(true);
  });

  test("redacts a 7-char secret (pre-fix falsifier: the >= 8 length floor let it pass through)", () => {
    const out = redactSecrets(JSON.stringify({ apiKey: "abc1234", token: "x1y2z3w" }));
    expect(out.includes("abc1234")).toBe(false);
    expect(out.includes("x1y2z3w")).toBe(false);
    expect((out.match(/REDACTED/g) ?? []).length).toBe(2);
    // An empty credential value is left honest: nothing to leak, no phantom REDACTED.
    expect(redactSecrets(JSON.stringify({ apiKey: "" }))).toBe(JSON.stringify({ apiKey: "" }));
  });

  test("redacts refresh_token (pre-fix falsifier: the key list matched only refreshtoken)", () => {
    const out = redactSecrets(JSON.stringify({ refresh_token: fakeKey, access_token: fakeKey }));
    expect(out.includes(fakeKey)).toBe(false);
    // Also when embedded as escaped JSON inside a string value.
    const line = JSON.stringify({ type: "tool_result", content: `{\"refresh_token\":\"${fakeKey}\",\"note\":\"ok\"}` });
    const embedded = redactSecrets(line);
    expect(embedded.includes(fakeKey)).toBe(false);
    expect(embedded.includes("refresh_token")).toBe(true);
  });

  test("redacts non-Bearer Authorization schemes (pre-fix falsifier: bearerRe matched Bearer only)", () => {
    expect(redactSecrets("Authorization: Basic abc123")).toBe("Authorization: Basic REDACTED");
    expect(redactSecrets("authorization: sk-live-9ce8af97")).toBe("authorization: REDACTED");
    expect(redactSecrets("Authorization: Token tok_9ce8af974b")).toBe("Authorization: Token REDACTED");
    // Bearer still redacted anywhere; Authorization-adjacent prose survives.
    expect(redactSecrets(`Bearer ${fakeKey}`)).toBe("Bearer REDACTED");
    expect(redactSecrets("the token bucket refills")).toBe("the token bucket refills");
  });

  test("redacts URL query/fragment credentials (B4 pre-fix: secrets never matched a JSON key)", () => {
    const query = JSON.stringify({ url: `https://api.example.com/v1?api_key=${fakeKey}&q=1` });
    const out = redactSecrets(query);
    expect(out.includes(fakeKey)).toBe(false);
    expect(out.includes("api_key=REDACTED")).toBe(true);
    expect(redactSecrets(`https://oauth.example/?access_token=${fakeKey}`).includes(fakeKey)).toBe(false);
    expect(redactSecrets(`https://x/#access_token=${fakeKey}`).includes(fakeKey)).toBe(false);
    expect(redactSecrets(`https://x/?token=${fakeKey}`).includes(fakeKey)).toBe(false);
    // userinfo password
    expect(redactSecrets(`https://user:${fakeKey}@host/path`)).toBe("https://user:REDACTED@host/path");
    // Ordinary prose with a guarded word still survives.
    expect(redactSecrets("the token bucket refills")).toBe("the token bucket refills");
  });

  test("sanitizeSessionFileId strips path-hostile URL punctuation", () => {
    const sid = sanitizeSessionFileId(`https://api.example.com/?api_key=REDACTED`);
    expect(sid.includes("/")).toBe(false);
    expect(sid.includes("?")).toBe(false);
    expect(sid.includes("=")).toBe(false);
    expect(sid.length).toBeGreaterThan(0);
  });

  // A13 falsifier 0xDEC25 (witnessed): a bare 180-char slice let two distinct
  // long session ids sharing a prefix collapse onto one basename + one
  // receipt.session — the second seal silently overwrote the first witness.
  // The digest suffix keeps identity at the write edge (same collapse class
  // as the join-sidecar epoch self-identification).
  test("sanitizeSessionFileId digest-suffixes truncated long ids; clean ids stay byte-identical", () => {
    const a = sanitizeSessionFileId(`sess-${"a".repeat(200)}X`);
    const b = sanitizeSessionFileId(`sess-${"a".repeat(200)}Y`);
    expect(a).not.toBe(b);
    expect(a.length).toBe(180);
    expect(b.length).toBe(180);
    expect(a.startsWith("sess-")).toBe(true);
    expect(sanitizeSessionFileId("short-session")).toBe("short-session");
    expect(sanitizeSessionFileId("a".repeat(180))).toBe("a".repeat(180));
  });

  // CAPABILITY_SNAPSHOT / SECRET_KEY_RE alignment (skeptic: secretKeyRe too narrow).
  test("redacts CAPABILITY_SNAPSHOT credential keys (*_api_key, authToken, passwd, …)", () => {
    const payload = {
      openai_api_key: fakeKey,
      client_secret: fakeKey,
      authToken: fakeKey,
      session_token: fakeKey,
      refreshtoken: fakeKey,
      passwd: fakeKey,
      private_key: fakeKey,
      cookie: `session=${fakeKey}`,
      "set-cookie": `sid=${fakeKey}`,
      note: "the token bucket refills"
    };
    const out = redactSecrets(JSON.stringify(payload));
    expect(out.includes(fakeKey)).toBe(false);
    expect((out.match(/REDACTED/g) ?? []).length).toBe(9);
    expect(out.includes("the token bucket refills")).toBe(true);
    // Escaped embed of a compound key must also scrub.
    const embedded = redactSecrets(
      JSON.stringify({ type: "tool_result", content: `{\"client_secret\":\"${fakeKey}\"}` })
    );
    expect(embedded.includes(fakeKey)).toBe(false);
    expect(embedded.includes("client_secret")).toBe(true);
  });

  test("redacts ApiKey scheme + short Bearer (skeptic: ApiKey gap / Bearer floor)", () => {
    expect(redactSecrets("Authorization: ApiKey sk-live-9ce8af97")).toBe(
      "Authorization: ApiKey REDACTED"
    );
    expect(redactSecrets("authorization: apikey abc1234")).toBe("authorization: apikey REDACTED");
    // Short Bearer with a digit must scrub (compliance/capability-snapshot floor).
    expect(redactSecrets("Bearer abc1234")).toBe("Bearer REDACTED");
    // Raw Authorization has no ≥8 floor (snapshot/compliance parity).
    expect(redactSecrets("authorization: abc1234")).toBe("authorization: REDACTED");
    expect(redactSecrets("the token bucket refills")).toBe("the token bucket refills");
  });

  test("redacts compact JWT and PEM private-key blocks", () => {
    const jwt = [
      "eyJhbGciOiJIUzI1NiJ9",
      "eyJzdWIiOiJ1c2VyMSJ9",
      "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
    ].join(".");
    const pem = [
      "-----BEGIN PRIVATE KEY-----",
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7",
      "-----END PRIVATE KEY-----"
    ].join("\n");
    expect(redactSecrets(`Authorization: Bearer ${jwt}`).includes(jwt)).toBe(false);
    expect(redactSecrets(JSON.stringify({ token: jwt })).includes(jwt)).toBe(false);
    expect(redactSecrets(`note: ${jwt}`)).toBe("note: REDACTED");
    expect(redactSecrets(pem)).toBe("REDACTED");
    expect(redactSecrets(JSON.stringify({ private_key: pem })).includes("BEGIN")).toBe(false);
  });

  test("redacts non-string credential values (skeptic: string-only floor)", () => {
    const out = redactSecrets(
      JSON.stringify({
        apiKey: ["sk-a", "sk-b"],
        password: 12345,
        token: true,
        nested: { client_secret: { inner: "still-secret" } }
      })
    );
    expect(out.includes("sk-a")).toBe(false);
    expect(out.includes("sk-b")).toBe(false);
    expect(out.includes("12345")).toBe(false);
    expect(out.includes("still-secret")).toBe(false);
    expect(out.includes("REDACTED")).toBe(true);
    // Empty credential containers stay honest.
    expect(redactSecrets(JSON.stringify({ apiKey: [] }))).toBe(JSON.stringify({ apiKey: [] }));
    expect(redactSecrets(JSON.stringify({ apiKey: "" }))).toBe(JSON.stringify({ apiKey: "" }));
  });

  test("redacts escaped refreshtoken (skeptic: escapedSecretRe omitted underscored-less form)", () => {
    // Non-JSON whole string so the escaped-shape fallback runs (not JSON.parse path).
    const raw = `prefix {\\"refreshtoken\\":\\"${fakeKey}\\"} suffix`;
    const out = redactSecrets(raw);
    expect(out.includes(fakeKey)).toBe(false);
    expect(out.includes("refreshtoken")).toBe(true);
    expect(out.includes("REDACTED")).toBe(true);
  });
});

describe("recorder-level redaction", () => {
  test("secret-bearing URL sessionId is redacted before filename/receipt bind (B4 pre-fix)", () => {
    const suite = fixtures().find((f) => f.name === "turn-simple.ndjson") ?? fixtures()[0];
    expect(suite).toBeDefined();
    const sid = `https://api.example.com/callback?api_key=${fakeKey}`;
    const doctored = suite!.lines.map((line) => {
      if (!line.trim()) return line;
      const parsed = JSON.parse(line) as Record<string, unknown>;
      parsed.sessionId = sid;
      return JSON.stringify(parsed);
    });
    const dir = mkdtempSync(join(tmpdir(), "ocel-sess-redact-"));
    try {
      const recorder = new OcelRecorder("zcode_stream", dir);
      for (const line of doctored) recorder.feedLine(line);
      const result = recorder.finish();
      expect(result.events).toBeGreaterThan(0);
      expect(result.sessionId.includes(fakeKey)).toBe(false);
      expect(result.ocelPath.includes(fakeKey)).toBe(false);
      expect(result.receiptPath.includes(fakeKey)).toBe(false);
      const ocel = readFileSync(result.ocelPath, "utf8");
      const receipt = readFileSync(result.receiptPath, "utf8");
      expect(ocel.includes(fakeKey)).toBe(false);
      expect(receipt.includes(fakeKey)).toBe(false);
      const parsed = JSON.parse(receipt) as {
        chain_intact: boolean;
        receipt_chain_intact: boolean;
      };
      // chain_intact = OCEL verifyChain (pi_hash); receipt_chain_intact = ALOOP seal.
      expect(verifyChain(JSON.parse(ocel), "sha256")).toBeNull();
      expect(parsed.chain_intact).toBe(true);
      expect(parsed.receipt_chain_intact).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a secret in real fixture traffic never reaches the ocel file or receipt", () => {
    const suite = fixtures().find((f) => f.name === "turn-tool.ndjson");
    expect(suite).toBeDefined();
    const lines = suite!.lines.slice();
    // Doctor one real MID-STREAM line (the first line boots session state and
    // its title is not a mapped payload): replace its longest string value
    // with a secret payload so the value flows through a mapped field.
    const target = Math.max(1, Math.floor(lines.length / 2));
    let injected = false;
    const doctored = lines.map((line, index) => {
      if (injected || index !== target || !line.trim()) return line;
      const parsed = JSON.parse(line) as Record<string, unknown>;
      const longest = ((node: unknown): { parent: Record<string, unknown>; key: string } | null => {
        let found: { parent: Record<string, unknown>; key: string } | null = null;
        const walk = (node: unknown): void => {
          if (found || node === null || typeof node !== "object") return;
          for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
            if (typeof value === "string" && value.length >= 20 && !found) found = { parent: node as Record<string, unknown>, key };
            else walk(value);
          }
        };
        walk(node);
        return found;
      })(parsed);
      if (!longest) return line;
      longest.parent[longest.key] = `{"apiKey":"${fakeKey}"}`;
      injected = true;
      return JSON.stringify(parsed);
    });
    expect(injected).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), "ocel-redaction-"));
    try {
      const recorder = new OcelRecorder("zcode_stream", dir);
      for (const line of doctored) recorder.feedLine(line);
      const result = recorder.finish();
      expect(result.events).toBeGreaterThan(0);
      const ocel = readFileSync(result.ocelPath, "utf8");
      const receipt = readFileSync(result.receiptPath, "utf8");
      expect(ocel.includes(fakeKey)).toBe(false);
      expect(receipt.includes(fakeKey)).toBe(false);
      expect(ocel.includes("REDACTED")).toBe(true);
      // Assert the real OCEL pi_hash chain — not receipt ALOOP theater.
      const parsedReceipt = JSON.parse(receipt) as {
        chain_intact: boolean;
        receipt_chain_intact: boolean;
        event_count: number;
      };
      expect(verifyChain(JSON.parse(ocel), "sha256")).toBeNull();
      expect(parsedReceipt.chain_intact).toBe(true);
      expect(parsedReceipt.receipt_chain_intact).toBe(true);
      expect(parsedReceipt.event_count).toBe(result.events);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("replay_binding secrets are redacted before receipt write (skeptic: bypass)", () => {
    const suite = fixtures().find((f) => f.name === "turn-simple.ndjson") ?? fixtures()[0];
    expect(suite).toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), "ocel-replay-redact-"));
    try {
      const recorder = new OcelRecorder("zcode_stream", dir, {
        replayBinding: {
          provider: "test",
          worker_id: "w1",
          apiKey: fakeKey,
          client_secret: fakeKey,
          Authorization: `Bearer ${fakeKey}`,
          note: "the token bucket refills"
        }
      });
      for (const line of suite!.lines) recorder.feedLine(line);
      const result = recorder.finish();
      expect(result.events).toBeGreaterThan(0);
      const receiptText = readFileSync(result.receiptPath, "utf8");
      expect(receiptText.includes(fakeKey)).toBe(false);
      const receipt = JSON.parse(receiptText) as {
        replay_binding: Record<string, unknown>;
        chain_intact: boolean;
        receipt_chain_intact: boolean;
      };
      expect(receipt.replay_binding.apiKey).toBe("REDACTED");
      expect(receipt.replay_binding.client_secret).toBe("REDACTED");
      expect(receipt.replay_binding.Authorization).toBe("REDACTED");
      expect(receipt.replay_binding.note).toBe("the token bucket refills");
      expect(receipt.replay_binding.provider).toBe("test");
      expect(receipt.chain_intact).toBe(true);
      expect(receipt.receipt_chain_intact).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("chain_intact reflects OCEL verifyChain, not only receipt ALOOP seal", () => {
    // Empty tap: receipt ALOOP still seals (receipt_chain_intact=true) but
    // there is no OCEL event chain to claim intact. Pre-fix set
    // chain_intact from verify(chain) alone → false witness of pi_hash.
    const emptyDir = mkdtempSync(join(tmpdir(), "ocel-empty-chain-"));
    try {
      const empty = new OcelRecorder("zcode_stream", emptyDir);
      const emptyResult = empty.finish();
      expect(emptyResult.events).toBe(0);
      const emptyReceipt = JSON.parse(readFileSync(emptyResult.receiptPath, "utf8")) as {
        chain_intact: boolean;
        receipt_chain_intact: boolean;
        event_count: number;
        chain: { standing: string; seal?: boolean }[];
      };
      expect(emptyReceipt.event_count).toBe(0);
      expect(emptyReceipt.chain_intact).toBe(false);
      expect(emptyReceipt.receipt_chain_intact).toBe(true);
      const emptyDoc = JSON.parse(readFileSync(emptyResult.ocelPath, "utf8"));
      // verifyChain is vacuously null on zero events; chain_intact still
      // requires events.length > 0 so it cannot claim a non-existent log.
      expect(verifyChain(emptyDoc, "sha256")).toBeNull();
      expect(emptyReceipt.chain.at(-1)?.seal).toBe(true);
      // Standing tracks OCEL tripwire, not ALOOP seal success.
      expect(emptyReceipt.chain.at(-1)?.standing).toBe("blocked");
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }

    const suite = fixtures().find((f) => f.name === "turn-simple.ndjson") ?? fixtures()[0];
    expect(suite).toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), "ocel-chain-witness-"));
    try {
      const recorder = new OcelRecorder("zcode_stream", dir);
      for (const line of suite!.lines) recorder.feedLine(line);
      const result = recorder.finish();
      const ocelDoc = JSON.parse(readFileSync(result.ocelPath, "utf8"));
      const receipt = JSON.parse(readFileSync(result.receiptPath, "utf8")) as {
        chain_intact: boolean;
        receipt_chain_intact: boolean;
        event_count: number;
        chain: { standing: string; seal?: boolean }[];
      };
      const ocelOk = verifyChain(ocelDoc, "sha256") === null && ocelDoc.events.length > 0;
      // Least-breaking honest design: chain_intact === OCEL pi_hash tripwire.
      expect(receipt.chain_intact).toBe(ocelOk);
      expect(receipt.chain_intact).toBe(true);
      expect(receipt.receipt_chain_intact).toBe(true);
      expect(receipt.chain.at(-1)?.seal).toBe(true);
      expect(receipt.chain.at(-1)?.standing).toBe("alive");
      expect(receipt.event_count).toBe(result.events);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("OcelRecorder.feed() routes through compliance redactor (C3-OcelTap-Redaction falsifier)", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const envSecret = "sk-proj-env-secret-9ce8af9704914b78";
    const prevOpenAiKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = envSecret;
    const dir = mkdtempSync(join(tmpdir(), "ocel-c3-redaction-"));
    try {
      const recorder = new OcelRecorder("zcode_stream", dir);
      recorder.feed({
        type: "session.created",
        eventId: "e1",
        timestamp: 1700000000000,
        sessionId: "user@example.com",
        payload: {
          cookie: "sid=secret123",
          jwt,
          ip: "192.168.1.42",
          home: "/Users/alice/project",
          pem: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj",
          leakedEnv: `key=${envSecret}`
        }
      });
      const result = recorder.finish();
      expect(result.events).toBeGreaterThan(0);

      const ocelText = readFileSync(result.ocelPath, "utf8");
      const receiptText = readFileSync(result.receiptPath, "utf8");

      expect(ocelText.includes("user@example.com")).toBe(false);
      expect(ocelText.includes("sid=secret123")).toBe(false);
      expect(ocelText.includes(jwt)).toBe(false);
      expect(ocelText.includes("192.168.1.42")).toBe(false);
      expect(ocelText.includes("/Users/alice")).toBe(false);
      expect(ocelText.includes("BEGIN PRIVATE KEY")).toBe(false);
      expect(ocelText.includes(envSecret)).toBe(false);
      expect(receiptText.includes("user@example.com")).toBe(false);
      expect(containsUnredactedSecretsOrPii(ocelText)).toBe(false);

      const parsedDoc = JSON.parse(ocelText);
      expect(verifyChain(parsedDoc, "sha256")).toBeNull();
    } finally {
      if (prevOpenAiKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAiKey;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ELIMINATE: cyclic objects do not crash OcelRecorder.feed() and URL/nested secrets are detected", () => {
    expect(containsUnredactedSecretsOrPii(`https://api.example.com/v1?api_key=${fakeKey}`)).toBe(true);
    expect(containsUnredactedSecretsOrPii("https://api.example.com/v1?api_key=REDACTED")).toBe(false);
    expect(
      containsUnredactedSecretsOrPii(JSON.stringify({ client_secret: { inner: "still-secret" } }))
    ).toBe(true);
    expect(
      containsUnredactedSecretsOrPii(JSON.stringify({ client_secret: { inner: "REDACTED" } }))
    ).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), "ocel-cyclic-"));
    try {
      const recorder = new OcelRecorder("zcode_stream", dir);
      const cyclic: Record<string, unknown> = {
        type: "session.created",
        eventId: "e-cyc",
        timestamp: 1700000000000,
        sessionId: "sess-cyclic",
        url: `https://api.example.com/?api_key=${fakeKey}`,
        client_secret: { nested: fakeKey }
      };
      cyclic.self = cyclic;
      expect(() => recorder.feed(cyclic)).not.toThrow();
      const result = recorder.finish();
      const ocelText = readFileSync(result.ocelPath, "utf8");
      expect(ocelText.includes(fakeKey)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("RAISE: tampering with O2O objects or receipt digests breaks verifyOcelReceipt", () => {
    const suite = fixtures().find((f) => f.name === "turn-simple.ndjson") ?? fixtures()[0];
    expect(suite).toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), "ocel-o2o-bind-"));
    try {
      const recorder = new OcelRecorder("zcode_stream", dir, {
        workOrderIri: "urn:sjira:wo-123",
        epochId: "ep-1"
      });
      for (const line of suite!.lines) recorder.feedLine(line);
      const result = recorder.finish();
      const ocelText = readFileSync(result.ocelPath, "utf8");
      const receipt = JSON.parse(readFileSync(result.receiptPath, "utf8")) as OcelTapReceipt;

      expect(receipt.receipt_chain_intact).toBe(true);
      expect(verifyOcelReceipt(receipt, ocelText)).toBe(true);
      expect(verifyOcelReceipt(receipt)).toBe(true);

      // Tamper with an O2O relationship in .jsonocel without touching events/pi_hash.
      const tamperedDoc = JSON.parse(ocelText) as {
        objects: { id: string; relationships: { objectId: string; qualifier: string }[] }[];
      };
      expect(tamperedDoc.objects.length).toBeGreaterThan(0);
      tamperedDoc.objects[0]!.relationships.push({ objectId: "evil:obj", qualifier: "forged" });
      const tamperedOcelText = JSON.stringify(tamperedDoc);
      // Event chain still passes verifyChain, but receipt binding catches O2O tampering.
      expect(verifyChain(tamperedDoc as never, "sha256")).toBeNull();
      expect(verifyOcelReceipt(receipt, tamperedOcelText)).toBe(false);

      // Tamper with ocel_file_sha256 or head_hash in receipt.
      expect(verifyOcelReceipt({ ...receipt, ocel_file_sha256: "0".repeat(64) })).toBe(false);
      expect(verifyOcelReceipt({ ...receipt, head_hash: "f".repeat(64) })).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("REDUCE: createComplianceRedactor reuses compiled context without regex lastIndex drift", () => {
    const redactor = createComplianceRedactor({
      redactEnv: ["CUSTOM_TOKEN"],
      env: { CUSTOM_TOKEN: "super-secret-custom-val" }
    });
    for (let i = 0; i < 5; i++) {
      expect(redactor.containsUnredacted("alice@example.com")).toBe(true);
      expect(redactor.containsUnredacted("/Users/alice/file.ts")).toBe(true);
      expect(redactor.containsUnredacted("https://x/?token=secret123")).toBe(true);
      expect(redactor.containsUnredacted("val=super-secret-custom-val")).toBe(true);
      expect(redactor.containsUnredacted("safe-string-123")).toBe(false);
      expect(redactor.redactText("val=super-secret-custom-val")).toBe("val=REDACTED");
    }
  });

  test("CREATE: OcelRecorder supports redactEnv, salted actor pseudonymization, and fail-closed tripwire", () => {
    const dir = mkdtempSync(join(tmpdir(), "ocel-actor-salt-"));
    try {
      const salt = "test-salt-9ce8af97";
      const customSecret = "my-custom-env-secret-42";
      const recorder = new OcelRecorder(
        "zcode_stream",
        dir,
        {},
        {
          redactEnv: ["MY_CUSTOM_SECRET"],
          env: { MY_CUSTOM_SECRET: customSecret },
          actorSalt: salt
        }
      );
      recorder.feed({
        type: "session.created",
        eventId: "e-actor",
        timestamp: 1700000000000,
        sessionId: "sess-actor",
        actor: "alice@example.com",
        payload: { note: `leaked=${customSecret}` }
      });
      const result = recorder.finish();
      const ocelText = readFileSync(result.ocelPath, "utf8");
      expect(ocelText.includes("alice@example.com")).toBe(false);
      expect(ocelText.includes(customSecret)).toBe(false);
      expect(containsUnredactedSecretsOrPii(ocelText)).toBe(false);
      // Verify deterministic pseudonymization matches pseudonymizeActor.
      expect(pseudonymizeActor("alice@example.com", salt)).toMatch(/^[0-9a-f]{64}$/);

      // Empty actorSalt fails closed.
      const badSaltRecorder = new OcelRecorder("zcode_stream", dir, {}, { actorSalt: "" });
      expect(() =>
        badSaltRecorder.feed({
          type: "session.created",
          eventId: "e-bad-salt",
          timestamp: 1700000000000,
          sessionId: "sess-bad",
          actor: "alice@example.com"
        })
      ).toThrow(/REDACTION_FAILURE/);

      // Fail-closed post-redaction tripwire blocks residual secrets/PII before ingest.
      const tripwireRecorder = new OcelRecorder("zcode_stream", dir, {}, { replacement: "alice@example.com" });
      expect(() =>
        tripwireRecorder.feed({
          type: "session.created",
          eventId: "e-trip",
          timestamp: 1700000000000,
          sessionId: "sess-trip",
          payload: { apiKey: fakeKey }
        })
      ).toThrow(/REDACTION_FAILURE/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("lease identity JWT/Bearer is scrubbed before bind+receipt (post-redact reinject gate)", () => {
    const jwt = [
      "eyJhbGciOiJIUzI1NiJ9",
      "eyJzdWIiOiJ3b3JrLW9yZGVyIn0",
      "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"
    ].join(".");
    const dirty = scrubLeaseIdentity({
      workOrderIri: `https://w3id.org/chatman/sjira#Bearer ${jwt}`,
      epochId: `epoch-Bearer ${fakeKey}`,
      baseSha: "a".repeat(40)
    });
    expect(dirty.workOrderIri?.includes(jwt)).toBe(false);
    expect(dirty.epochId?.includes(fakeKey)).toBe(false);
    expect(JSON.stringify(dirty).includes(jwt)).toBe(false);
    const fields = redactLeaseIdentityFields({
      work_order_iri: `urn:wo:?api_key=${fakeKey}`,
      subject_sha: "b".repeat(40)
    });
    expect(fields.work_order_iri?.includes(fakeKey)).toBe(false);
    expect(fields.subject_sha).toBe("b".repeat(40));
    const ids = leaseIdentityObjectIds({
      workOrderIri: `https://example.com/?access_token=${fakeKey}`,
      epochId: "7f0e0c5e-4b1a-4c9d-8e2f-1a2b3c4d5e6f",
      baseSha: "c".repeat(40)
    });
    expect(JSON.stringify(ids).includes(fakeKey)).toBe(false);

    const suite = fixtures().find((f) => f.name === "turn-simple.ndjson") ?? fixtures()[0];
    expect(suite).toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), "ocel-id-scrub-"));
    try {
      const recorder = new OcelRecorder("zcode_stream", dir, {
        workOrderIri: `https://w3id.org/chatman/sjira#ZOCEL?api_key=${fakeKey}`,
        epochId: "7f0e0c5e-4b1a-4c9d-8e2f-1a2b3c4d5e6f",
        baseSha: "d".repeat(40)
      });
      for (const line of suite!.lines) recorder.feedLine(line);
      const result = recorder.finish();
      const ocel = readFileSync(result.ocelPath, "utf8");
      const receipt = readFileSync(result.receiptPath, "utf8");
      expect(ocel.includes(fakeKey)).toBe(false);
      expect(receipt.includes(fakeKey)).toBe(false);
      expect(containsUnredactedSecretsOrPii(ocel)).toBe(false);
      const parsed = JSON.parse(receipt) as OcelTapReceipt;
      expect(parsed.chain_intact).toBe(true);
      expect(parsed.work_order_iri?.includes(fakeKey)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("finish refuse/seal blocked when containsUnredactedSecretsOrPii (capability-snapshot assert parity)", () => {
    expect(isSecretfulOcelSeal(`{"apiKey":"${fakeKey}"}`)).toBe(true);
    expect(isSecretfulOcelSeal('{"note":"ok"}', { work_order_iri: "urn:clean" })).toBe(false);
    expect(isSecretfulOcelSeal('{"note":"ok"}', { Authorization: `Bearer ${fakeKey}` })).toBe(true);

    // Secrets under attribute `value` are not secret-key shaped — use Bearer.
    const dirtyDoc = {
      objectTypes: [],
      eventTypes: [],
      objects: [],
      events: [
        {
          id: "e1",
          type: "session_created",
          time: "2026-01-01T00:00:00.000Z",
          attributes: [{ name: "note", value: `Bearer ${fakeKey}` }],
          relationships: []
        }
      ]
    };
    expect(containsUnredactedSecretsOrPii(JSON.stringify(dirtyDoc))).toBe(true);
    const prepared = prepareOcelDiskWrite(dirtyDoc as never);
    expect(prepared.redactionOk).toBe(false);
    expect(prepared.ocelText.includes(fakeKey)).toBe(false);
    expect(prepared.diskDoc.events).toEqual([]);
    expect(containsUnredactedSecretsOrPii(prepared.ocelText)).toBe(false);
  });

  // RAISE-1: CAPABILITY_SNAPSHOT alignment — TOML assignments + pwd key + finish refuse.
  test("RAISE-1: TOML assignment scrub and pwd key align with capability-snapshot", () => {
    const toml = [
      `api_key = "${fakeKey}"`,
      `pwd = 'short'`,
      "passwd = bare_unquoted_secret",
      'note = "the token bucket refills"'
    ].join("\n");
    const scrubbed = redactSecrets(toml);
    expect(scrubbed.includes(fakeKey)).toBe(false);
    expect(scrubbed.includes("bare_unquoted_secret")).toBe(false);
    expect(scrubbed).toContain('api_key = "REDACTED"');
    expect(scrubbed).toContain("pwd = 'REDACTED'");
    expect(scrubbed).toContain("passwd = REDACTED");
    expect(scrubbed).toContain('note = "the token bucket refills"');
    expect(containsUnredactedSecretsOrPii(toml, { redactPii: false })).toBe(true);
    expect(containsUnredactedSecretsOrPii(scrubbed, { redactPii: false })).toBe(false);
    expect(redactSecrets(JSON.stringify({ pwd: fakeKey }))).toBe(JSON.stringify({ pwd: "REDACTED" }));
  });

  test("RAISE-1: assert_no_secrets refuse leaves no husk when redaction replacement is itself PII", () => {
    const dir = mkdtempSync(join(tmpdir(), "ocel-raise1-refuse-"));
    try {
      // Replacement itself is PII — after "redacting" credentials to an email,
      // the ingest assert_no_secrets gate must refuse rather than ingest secrets.
      const recorder = new OcelRecorder(
        "zcode_stream",
        dir,
        { workOrderIri: `https://example.com/?api_key=${fakeKey}` },
        { replacement: "alice@example.com", redactPii: true }
      );
      expect(() =>
        recorder.feed({
          type: "session.created",
          eventId: "e-refuse",
          timestamp: 1700000000000,
          sessionId: "sess-refuse",
          apiKey: fakeKey
        })
      ).toThrow(/REDACTION_FAILURE|REFUSED:UNREDACTED/);
      // Feed refuse must not have written anything yet.
      expect(Bun.spawnSync(["ls", "-1", dir], { stdout: "pipe" }).stdout.toString().trim()).toBe("");
      // Empty finish may land a blocked stub, but never a secretful husk.
      const result = recorder.finish();
      const ocel = readFileSync(result.ocelPath, "utf8");
      const receipt = JSON.parse(readFileSync(result.receiptPath, "utf8")) as OcelTapReceipt;
      expect(ocel.includes(fakeKey)).toBe(false);
      expect(ocel.includes("alice@example.com")).toBe(false);
      expect(containsUnredactedSecretsOrPii(ocel)).toBe(false);
      expect(receipt.chain_intact).toBe(false);
      expect(result.events).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// A13 audit 0xDEC25: dual-log join sealing + sjira seal gates. The gates exist
// in src/ocel-tap.ts; these pins witness each refusal FIRING (a gate with no
// witnessed refusal carries no bits) and prove the clean path still passes
// (anti-vacuity: the gates must refuse only the hostile shape).
describe("dual-log join + sjira seal refusal edges (A13 0xDEC25)", () => {
  const workOrderIri = "https://w3id.org/chatman/sjira/v26.9.22#ZOCEL-REDACTION-A13";
  const epochId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

  test("joinPathHasParentSegment boundary matrix (both separators, lookalikes, absolute)", () => {
    expect(joinPathHasParentSegment("../gall.jsonocel")).toBe(true);
    expect(joinPathHasParentSegment("stream/../../gall.jsonocel")).toBe(true);
    expect(joinPathHasParentSegment("a\\..\\gall.jsonocel")).toBe(true);
    expect(joinPathHasParentSegment("gall.jsonocel")).toBe(false);
    // Lookalike segments are not traversal: `a..b` and `...` stay allowed.
    expect(joinPathHasParentSegment("a..b/gall.jsonocel")).toBe(false);
    expect(joinPathHasParentSegment(".../gall.jsonocel")).toBe(false);
    // Absolute paths are allowed by design (resolveDualLogJoinPaths).
    expect(joinPathHasParentSegment("/abs/ok.jsonocel")).toBe(false);
  });

  test("buildDualLogJoinManifest refuses parent-segment traversal on either path", () => {
    expect(
      buildDualLogJoinManifest({
        streamOcel: "../stream.jsonocel",
        gallOcel: "gall.jsonocel",
        workOrderIri,
        epochId
      })
    ).toBeUndefined();
    expect(
      buildDualLogJoinManifest({
        streamOcel: "stream.jsonocel",
        gallOcel: "..\\gall.jsonocel",
        workOrderIri,
        epochId
      })
    ).toBeUndefined();
    // Clean inputs still build (the gate is not a blanket refuse).
    expect(
      buildDualLogJoinManifest({
        streamOcel: "stream.jsonocel",
        gallOcel: "gall.jsonocel",
        workOrderIri,
        epochId
      })
    ).toBeDefined();
  });

  test("hostile `..` sidecar on disk parse-refuses and never resolves; clean control resolves", () => {
    const dir = mkdtempSync(join(tmpdir(), "ocel-join-refuse-"));
    try {
      const hostile = {
        schema: DUAL_LOG_JOIN_SCHEMA,
        stream_ocel: "../stream.jsonocel",
        gall_ocel: "gall.jsonocel",
        work_order_iri: workOrderIri,
        epoch_id: epochId
      };
      // Hand-crafted sidecar on real disk — writers never emit this shape.
      writeFileSync(join(dir, dualLogJoinBasename(epochId)), JSON.stringify(hostile));
      expect(readDualLogJoinManifest(dir, epochId)).toBeUndefined();
      expect(parseDualLogJoinManifest(hostile)).toBeUndefined();
      // Runtime-crafted manifest that bypassed the parse gate still refuses at
      // the resolution edge with the typed error (invariant at every reader).
      expect(() => resolveDualLogJoinPaths(dir, hostile as never)).toThrow(
        "REFUSED:JOIN_PARENT_SEGMENT"
      );
      // Control: the identical manifest without `..` parses and resolves under dir.
      const parsed = parseDualLogJoinManifest({ ...hostile, stream_ocel: "stream.jsonocel" });
      expect(parsed).toBeDefined();
      const resolved = resolveDualLogJoinPaths(dir, parsed!);
      expect(resolved.streamOcelPath).toBe(join(dir, "stream.jsonocel"));
      expect(resolved.gallOcelPath).toBe(join(dir, "gall.jsonocel"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Reader-edge gates (A13 0xDEC25): parse and read must enforce the same
  // laws the writer does — no secret laundering back in through a hostile
  // sidecar, and no fabricated join when filename scrubbing collapses two
  // distinct epochs onto one basename.
  test("reader gates: secret-bearing sidecar parse-refuses; collapsed-epoch lookup refuses (A13 0xDEC25)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ocel-join-readers-"));
    try {
      // Gate 1 — a hand-crafted sidecar whose lease field carries a credential
      // refuses at parse (write-gate parity at the read edge).
      const secretful = {
        schema: DUAL_LOG_JOIN_SCHEMA,
        stream_ocel: "stream.jsonocel",
        gall_ocel: "gall.jsonocel",
        work_order_iri: `urn:sjira:wo?api_key=${fakeKey}`,
        epoch_id: epochId
      };
      expect(parseDualLogJoinManifest(secretful)).toBeUndefined();
      writeFileSync(join(dir, dualLogJoinBasename(epochId)), JSON.stringify(secretful));
      expect(readDualLogJoinManifest(dir, epochId)).toBeUndefined();

      // Gate 2 — filename scrubbing collapses distinct epochs onto one
      // basename (`a/b` and `a_b` both land at gall-work-a_b.join.json); the
      // stored manifest must self-identify as the requested epoch or the
      // lookup is a fabricated join, not a witness.
      const collapsed = buildDualLogJoinManifest({
        streamOcel: "stream.jsonocel",
        gallOcel: "gall.jsonocel",
        workOrderIri,
        epochId: "a_b"
      });
      expect(collapsed).toBeDefined();
      writeDualLogJoinManifest(dir, collapsed!);
      expect(dualLogJoinBasename("a/b")).toBe(dualLogJoinBasename("a_b"));
      expect(readDualLogJoinManifest(dir, "a_b")).toBeDefined(); // clean control
      expect(readDualLogJoinManifest(dir, "a/b")).toBeUndefined(); // identity mismatch refuses
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // A13 0xDEC25: filename scrubbing bounded punctuation but not length, so an
  // oversized XAAS_EPOCH_ID crashed the seal write with ENAMETOOLONG. The
  // digest-suffix law (parity with sanitizeSessionFileId) seals under a
  // bounded basename while distinct long epochs stay distinct (no collapse).
  test("dualLogJoinBasename bounds hostile epoch length with a collapse-proof digest (A13 0xDEC25)", () => {
    // Boundary: 180 cleaned chars stay untruncated; 181 suffix a digest.
    expect(dualLogJoinBasename("e".repeat(180))).toBe(`gall-work-${"e".repeat(180)}.join.json`);
    const boundary = dualLogJoinBasename("e".repeat(181));
    expect(boundary.length).toBeLessThanOrEqual(200); // bounded under NAME_MAX
    expect(boundary).toMatch(/-[0-9a-f]{12}\.join\.json$/u);
    // Distinct long epochs sharing the truncation prefix never share a sidecar.
    const prefix = "e".repeat(400);
    expect(dualLogJoinBasename(`${prefix}-token`)).not.toBe(dualLogJoinBasename(`${prefix}-other`));
    // Short epochs keep the pre-fix name byte-identical (no behavior change).
    expect(dualLogJoinBasename("abc")).toBe("gall-work-abc.join.json");
    // Round-trip: an oversized epoch writes and self-identifies consistently.
    const dir = mkdtempSync(join(tmpdir(), "ocel-join-length-"));
    try {
      const long = `${prefix}-token`;
      const manifest = buildDualLogJoinManifest({
        streamOcel: "stream.jsonocel",
        gallOcel: "gall.jsonocel",
        workOrderIri,
        epochId: long
      });
      expect(manifest).toBeDefined();
      const path = writeDualLogJoinManifest(dir, manifest!);
      expect(path).toBe(join(dir, dualLogJoinBasename(long)));
      expect(readDualLogJoinManifest(dir, long)!.epoch_id).toBe(long);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Gates whose refusal firings were previously unwitnessed (A13 0xDEC25):
  // a gate with no witnessed refusal carries no bits — each refuses the
  // hostile shape below while the clean control still passes.
  test("writeDualLogJoinManifest secret gate, session scrub, and receipt subject shape fire (A13 0xDEC25)", () => {
    const dir = mkdtempSync(join(tmpdir(), "ocel-join-gates-"));
    try {
      // Gate 1 — a runtime-crafted manifest that bypassed the build gate still
      // cannot land a secret husk: the write gate throws and writes nothing.
      const crafted = {
        schema: DUAL_LOG_JOIN_SCHEMA,
        stream_ocel: "stream.jsonocel",
        gall_ocel: "gall.jsonocel",
        work_order_iri: `urn:sjira:wo Bearer ${fakeKey}`,
        epoch_id: epochId
      };
      expect(() => writeDualLogJoinManifest(dir, crafted as never)).toThrow(
        /REFUSED:UNREDACTED_SECRETS_OR_PII/
      );
      expect(existsSync(join(dir, dualLogJoinBasename(epochId)))).toBe(false);

      // Gate 2 — hostile session ids are redact-or-refuse per field: the
      // refusing field drops, the clean field survives, no secret lands.
      const scrubbed = buildDualLogJoinManifest({
        streamOcel: "stream.jsonocel",
        gallOcel: "gall.jsonocel",
        workOrderIri,
        epochId,
        streamSession: `https://ex/?api_key=${fakeKey}`,
        gallSession: "gall-sess-clean"
      });
      expect(scrubbed).toBeDefined();
      expect(JSON.stringify(scrubbed).includes(fakeKey)).toBe(false);
      expect(scrubbed!.sessions).toEqual({ gall: "gall-sess-clean" });
      // Both hostile → sessions omitted entirely rather than fabricated.
      const none = buildDualLogJoinManifest({
        streamOcel: "stream.jsonocel",
        gallOcel: "gall.jsonocel",
        workOrderIri,
        epochId,
        streamSession: `Bearer ${fakeKey}`,
        gallSession: `Bearer ${fakeKey}`
      });
      expect(none).toBeDefined();
      expect(none!.sessions).toBeUndefined();

      // Gate 3 — verifyOcelReceipt's no-doc branch binds the seal subject to a
      // real sha-256 objects digest: `|objects=` with an empty or garbage
      // suffix is a malformed binding, not a witness, and refuses even though
      // the chain hash-links cleanly (verify is integrity, not authenticity).
      const forge = (objectsSuffix: string) => {
        const session = "sess-forge";
        const headHash = "a".repeat(64);
        const fileSha = "b".repeat(64);
        const subject = receiptChainSubject(session, headHash, fileSha, objectsSuffix);
        const chain: Chain = [];
        appendPending(chain, "f-e1", subject, "record-ocel");
        appendOutcome(chain, "f-e2", "alive", subject, "record-ocel");
        seal(chain, "f-e3", "alive", subject);
        return {
          session,
          head_hash: headHash,
          ocel_file_sha256: fileSha,
          chain
        };
      };
      // Control: a well-formed digest suffix passes (shape is the only claim
      // checkable without a doc; value binding needs ocelText/doc).
      expect(verify(forge("c".repeat(64)).chain)).toBe(true);
      expect(verifyOcelReceipt(forge("c".repeat(64)))).toBe(true);
      // Empty and garbage suffixes refuse.
      expect(verifyOcelReceipt(forge(""))).toBe(false);
      expect(verifyOcelReceipt(forge("../../etc/passwd"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("sealSjiraOcel refuses a secret-bearing work-order id with no husk; clean seal still writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "ocel-sjira-refuse-"));
    try {
      // Adversarial work-order id smuggling a credential through the one seal
      // path that originally skipped the assert — must refuse, and the refuse
      // precedes mkdir/write so no directory or husk is left behind.
      expect(() =>
        sealSjiraOcel(dir, "cycle-dirty", [
          {
            workOrderId: `urn:sjira:wo Bearer ${fakeKey}`,
            outcome: "ALIVE",
            standing: "alive",
            sha256Receipt: "a".repeat(64)
          }
        ])
      ).toThrow(/REFUSED:UNREDACTED_SECRETS_OR_PII/);
      // Refuse precedes mkdir/write: no log husk exists (dir may not even exist).
      expect(existsSync(join(dir, "sjira-cycle-dirty.jsonocel"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    const cleanDir = mkdtempSync(join(tmpdir(), "ocel-sjira-clean-"));
    try {
      const { path, sha256 } = sealSjiraOcel(cleanDir, "cycle-clean", [
        {
          workOrderId: "urn:sjira:wo-clean",
          outcome: "ALIVE",
          standing: "alive",
          sha256Receipt: "b".repeat(64)
        }
      ]);
      const text = readFileSync(path, "utf8");
      // Returned digest commits to the exact bytes written (serialize-once law).
      expect(sha256).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
      expect(text.includes("wo-clean")).toBe(true);
    } finally {
      rmSync(cleanDir, { recursive: true, force: true });
    }
  });
});
