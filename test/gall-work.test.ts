import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import {
  CONSTRUCT_AMBIENT_WIDENERS,
  WORKER_ENV_DENY_NAMES,
  constructPrompt,
  defaultFabricUrl,
  gallWorkContractSha256,
  isGallWorkInvocation,
  leaseFilePaths,
  leaseFilePathsKeyed,
  leaseGateReadPathsKeyed,
  leaseIdFromEnv,
  parseGallWorkArgs,
  parseGallWorkLease,
  resolveFabricTarget,
  runGallWork,
  standingForOutcome,
  stripConstructChildEnv,
  toGallWorkResultWire,
  workOrderPath,
  workOrderPathKeyed,
  type ConstructOverride,
  type FetchLike,
  type GallWorkIo,
  type GallWorkLease,
  type GallWorkResult
} from "../src/gall-work.ts";

const lease: GallWorkLease = {
  schema: "gall.work-lease/1",
  work_order_iri: "urn:gall:work-order:xaas:001",
  checkpoint_iri: "urn:gall:checkpoint:xaas:001",
  graph_digest: "sha256:" + "a".repeat(64),
  repository_identity: "seanchatmangpt/xaas",
  base_sha: "b".repeat(40),
  epoch_id: "123e4567-e89b-42d3-a456-426614174000",
  worker_id: "zcode-worker-01",
  worktree: "/tmp/gall-worktree"
};

// The shared contract fixture is byte-identical in both repos (zcode-cli
// test/fixtures/gall-work.contract.json, xaas
// priv/zcode_plugin/gall-work.contract.json). A change must land in both
// repos in the same wave; either side's pinned digest failing means drift.
// The digest also travels in close evidence replay_binding
// (gallWorkContractSha256) -- it must never drift from the bytes.
const contractPath = new URL("./fixtures/gall-work.contract.json", import.meta.url).pathname;
const contractText = readFileSync(contractPath, "utf8");
const contract = JSON.parse(contractText) as Record<string, unknown>;

describe("gall-work contract fixture (shared, byte-identical across repos)", () => {
  test("bytes are the pinned cross-repo digest, equal to the exported replay-binding constant", () => {
    expect(gallWorkContractSha256).toBe(
      "9f722813725bb814228b77044fd8875510d7d7e11f326df4b427d98792a7e979"
    );
    expect(createHash("sha256").update(contractText).digest("hex")).toBe(gallWorkContractSha256);
  });

  test("declares contract_version 1 and the exact dispatcher argv", () => {
    expect(contract.contract_version).toBe(1);
    expect(contract.contract).toBe("gall-work");
    expect(contract.command).toMatchObject({
      name: "zcode gall-work",
      argv: [
        "gall-work",
        "--worker-id",
        "<worker_id>",
        "--epoch-id",
        "<epoch_uuid>",
        "--cwd",
        "<abs_cwd>",
        "--json"
      ],
      process_cwd: "<zcode_cli_dir>"
    });
  });

  test("carries the fabric tool surface, outcome vocabulary, and exit codes", () => {
    const fabric = contract.fabric as Record<string, unknown>;
    expect(Object.keys(fabric.tools as Record<string, unknown>).sort()).toEqual([
      "cancel_work",
      "claim_next",
      "close_candidate",
      "heartbeat",
      "refuse",
      "work_status"
    ]);
    expect((fabric.tools as Record<string, Record<string, unknown>>).cancel_work).toMatchObject({
      arguments: { lease_token: "<token>" },
      result: { status: "cancelled" }
    });
    expect((fabric.tools as Record<string, Record<string, unknown>>).claim_next.arguments).toMatchObject({
      provider: "zcode (resolved from the execution-provider registry; never hard-coded)",
      idempotency_key: "gall-work:<provider>:<worker_id>:<epoch_uuid> (retry-safe re-claim)"
    });
    expect(fabric.outcome_vocabulary).toEqual([
      "alive",
      "partial_alive",
      "blocked",
      "build_broken",
      "unsupported",
      "refused"
    ]);
    expect(Object.keys(contract.exit_codes as Record<string, string>).sort()).toEqual([
      "0",
      "1",
      "142",
      "2",
      "65"
    ]);
  });

  test("encodes the capability-discovery handshake and its typed degrade", () => {
    const fabric = contract.fabric as Record<string, unknown>;
    expect(fabric.capability_discovery).toMatchObject({ handshake: ["initialize (client identity; serverInfo recorded)", "tools/list (capability surface)"] });
    const degrade = String((fabric.capability_discovery as Record<string, unknown>).degrade);
    expect(degrade).toContain("degrades typed");
    // Either missing leg => stages.discovery.ok=false with a typed code
    // (never ok:true + initialize_unsupported / tools_list_unsupported).
    expect(degrade).toContain("ok:false");
    expect(degrade).toContain("initialize_unsupported");
    expect(degrade).toContain("tools_list_unsupported");
  });

  test("encodes the provider-neutrality cut-point registry law", () => {
    const registry = contract.execution_provider_registry as Record<string, unknown>;
    expect(String(registry.config)).toContain("execution_provider_config.json");
    expect(String(registry.law)).toContain("enabled:false on a provider means it cannot be selected");
    expect(String(registry.law)).toContain("NO provider identity");
  });

  test("carries origin authority and replay binding as carried, never fabricated", () => {
    const workOrder = contract.work_order_file as Record<string, unknown>;
    expect(String(workOrder.origin_authority)).toContain("never fabricated");
    expect(String(contract.replay_binding)).toContain("replay_binding");
  });

  test("encodes the no-fallback law and the goal-off-argv transport", () => {
    expect(String(contract.no_fallback_law)).toContain("/xaas claim_next");
    expect(String(contract.goal_transport)).toContain("NEVER");
    expect(contract.env).toMatchObject({ XAAS_WORKER: "1", XAAS_LEASE_CWD: "<abs_cwd>" });
  });

  test("standing vocabulary admits REFUSED_PERSIST (persist-stage typed refusal)", () => {
    const stdout = contract.stdout_final_document as Record<string, unknown>;
    const vocab = stdout.standing_vocabulary as string[];
    expect(vocab).toContain("REFUSED_PERSIST");
    expect(vocab).toContain("REFUSED_LEASE_CONFLICT");
    expect(String(stdout.field_case)).toContain("snake_case is contract-primary");
  });
});

describe("GALL semantic worker lease", () => {
  test("accepts a closed semantic work descriptor", () => {
    expect(parseGallWorkLease(lease)).toEqual(lease);
  });

  test("carries an origin authority when present and binds nothing when absent", () => {
    expect(parseGallWorkLease(lease).origin_authority).toBeUndefined();
    const withAuthority = parseGallWorkLease({
      ...lease,
      origin_authority: "https://w3id.org/chatman/aps#operator-lease-grant"
    });
    expect(withAuthority.origin_authority).toBe("https://w3id.org/chatman/aps#operator-lease-grant");
  });

  test("refuses incomplete canonical subject identity", () => {
    const { work_order_iri: _workOrder, ...missingWorkOrder } = lease;
    expect(() => parseGallWorkLease(missingWorkOrder)).toThrow("work_order_iri");
    expect(() => parseGallWorkLease({ ...lease, repository_identity: "xaas" })).toThrow(
      "repository_identity"
    );
    expect(() => parseGallWorkLease({ ...lease, base_sha: "main" })).toThrow("base_sha");
  });

  test("refuses branch names in place of graph identity", () => {
    expect(() => parseGallWorkLease({ ...lease, graph_digest: "main" })).toThrow(
      "graph_digest"
    );
  });

  test("refuses relative worktrees", () => {
    expect(() => parseGallWorkLease({ ...lease, worktree: "./repo" })).toThrow(
      "absolute path"
    );
  });

  test("refuses arbitrary worker-id shell syntax", () => {
    expect(() => parseGallWorkLease({ ...lease, worker_id: "worker; rm -rf /" })).toThrow(
      "unsupported characters"
    );
  });
});

describe("gall-work invocation parsing", () => {
  test("recognizes the native subcommand", () => {
    expect(isGallWorkInvocation(["gall-work", "--json"])).toBe(true);
    expect(isGallWorkInvocation(["gall", "verify"])).toBe(false);
    expect(isGallWorkInvocation(["--prompt", "/xaas ..."])).toBe(false);
  });

  test("parses the dispatcher flag form", () => {
    const request = parseGallWorkArgs(
      ["--worker-id", "zcode-dispatch-host-abcd1234-4242", "--epoch-id", lease.epoch_id, "--cwd", "/tmp/wt", "--json"],
      {}
    );
    expect(request.workerId).toBe("zcode-dispatch-host-abcd1234-4242");
    expect(request.epochId).toBe(lease.epoch_id);
    expect(request.cwd).toBe("/tmp/wt");
    expect(request.json).toBe(true);
  });

  test("parses provider request and construct-deadline overrides", () => {
    const request = parseGallWorkArgs(
      [
        "--worker-id", "w-1",
        "--epoch-id", lease.epoch_id,
        "--cwd", "/tmp/wt",
        "--provider", "zcode",
        "--construct-deadline-seconds", "90",
        "--json"
      ],
      {}
    );
    expect(request.providerId).toBe("zcode");
    expect(request.constructDeadlineSeconds).toBe(90);
  });

  test("deadline defaults from env, disabled by 0, refused below 0", () => {
    expect(parseGallWorkArgs(
      ["--worker-id", "w-1", "--epoch-id", lease.epoch_id, "--cwd", "/tmp/wt"],
      { ZCODE_CONSTRUCT_DEADLINE_SECONDS: "30" }
    ).constructDeadlineSeconds).toBe(30);
    expect(parseGallWorkArgs(
      ["--worker-id", "w-1", "--epoch-id", lease.epoch_id, "--cwd", "/tmp/wt", "--construct-deadline-seconds", "0"],
      {}
    ).constructDeadlineSeconds).toBe(0);
    expect(() =>
      parseGallWorkArgs(
        ["--worker-id", "w-1", "--epoch-id", lease.epoch_id, "--cwd", "/tmp/wt", "--construct-deadline-seconds", "-5"],
        {}
      )
    ).toThrow("construct-deadline-seconds");
  });

  test("parses the descriptor form and cross-fills the identifiers", () => {
    const dir = "/tmp/gall-work-contract-fixture";
    const path = `${dir}/lease.json`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, JSON.stringify(lease));
    const request = parseGallWorkArgs(["--lease", path], {});
    expect(request.workerId).toBe(lease.worker_id);
    expect(request.epochId).toBe(lease.epoch_id);
    expect(request.cwd).toBe(lease.worktree);
    expect(request.descriptor?.work_order_iri).toBe(lease.work_order_iri);
  });

  test("refuses mixed forms, relative cwds, and unknown flags with usage", () => {
    expect(() =>
      parseGallWorkArgs(["--worker-id", "w", "--epoch-id", lease.epoch_id, "--cwd", "/t", "--lease", "/x"], {})
    ).toThrow("not both");
    expect(() => parseGallWorkArgs(["--worker-id", "w", "--epoch-id", lease.epoch_id, "--cwd", "rel"], {})).toThrow(
      "absolute path"
    );
    expect(() => parseGallWorkArgs(["--prompt", "/xaas Call claim_next"], {})).toThrow("Unknown gall-work argument");
    expect(() => parseGallWorkArgs(["--worker-id", "w; rm", "--epoch-id", lease.epoch_id, "--cwd", "/t"], {})).toThrow(
      "unsupported characters"
    );
    expect(() => parseGallWorkArgs([], {})).toThrow("Usage:");
  });

  test("the construct prompt never carries goal text, only the work-order path", () => {
    const prompt = constructPrompt("/tmp/xaas-fabric/abc.work-order.json");
    expect(prompt).toContain("/tmp/xaas-fabric/abc.work-order.json");
    expect(prompt.toLowerCase()).toContain("work order");
  });
});

describe("fabric target resolution", () => {
  test("env overrides win and bind the token as Bearer", () => {
    const target = resolveFabricTarget({ XAAS_MCP_URL: "http://127.0.0.1:9/mcp", XAAS_MCP_TOKEN: "sekrit" });
    expect(target).toEqual({ url: "http://127.0.0.1:9/mcp", authorization: "Bearer sekrit" });
  });

  test("without config or env the default local fabric endpoint stands", () => {
    const target = resolveFabricTarget({ ZCODE_CONFIG_PATH: "/nonexistent/gall-test/config.json" });
    expect(target.url).toBe(defaultFabricUrl);
    expect(target.authorization).toBeUndefined();
  });
});

describe("outcome -> standing mapping", () => {
  test("covers the fabric outcome vocabulary", () => {
    expect(standingForOutcome("alive")).toBe("ALIVE");
    expect(standingForOutcome("partial_alive")).toBe("PARTIAL_ALIVE");
    expect(standingForOutcome("blocked")).toBe("BLOCKED");
    expect(standingForOutcome("build_broken")).toBe("BUILD_BROKEN");
    expect(standingForOutcome("unsupported")).toBe("UNSUPPORTED");
    expect(standingForOutcome("refused")).toBe("REFUSED");
  });
});

describe("toGallWorkResultWire dual-emits contract snake_case", () => {
  test("identity fields keep camelCase and add agreeing snake_case aliases", () => {
    const result: GallWorkResult = {
      schema: "gall.work-result/1",
      standing: "ALIVE",
      epochId: lease.epoch_id,
      workerId: lease.worker_id,
      provider: "zcode",
      outcome: "alive",
      finalHead: "a".repeat(40),
      runtimeExitCode: 0,
      originAuthority: "https://w3id.org/chatman/aps#operator-lease-grant",
      stages: { discovery: { ok: true, tools: 6 } }
    };
    const wire = toGallWorkResultWire(result);
    expect(wire.epochId).toBe(lease.epoch_id);
    expect(wire.epoch_id).toBe(lease.epoch_id);
    expect(wire.workerId).toBe(lease.worker_id);
    expect(wire.worker_id).toBe(lease.worker_id);
    expect(wire.finalHead).toBe(wire.final_head);
    expect(wire.runtimeExitCode).toBe(wire.runtime_exit_code);
    expect(wire.originAuthority).toBe(wire.origin_authority);
    expect(wire.schema).toBe("gall.work-result/1");
    expect(wire.standing).toBe("ALIVE");
  });
});

describe("lease state file keying (XAAS_LEASE_ID)", () => {
  // An existing directory (realpathSafe must resolve for the dual-candidate
  // path set: cwd + realpath(cwd)).
  const cwd = tmpdir();
  const epochId = "9f3c3c1e-5b1a-4c2d-8e7f-001122334455";

  const withEnv = (value: string | undefined, run: () => void): void => {
    const prior = process.env.XAAS_LEASE_ID;
    if (value === undefined) delete process.env.XAAS_LEASE_ID;
    else process.env.XAAS_LEASE_ID = value;
    try {
      run();
    } finally {
      if (prior === undefined) delete process.env.XAAS_LEASE_ID;
      else process.env.XAAS_LEASE_ID = prior;
    }
  };

  test("without the env the exact legacy per-cwd path stands", () => {
    withEnv(undefined, () => {
      const paths = leaseFilePaths(cwd);
      // Byte-exact: the legacy construction, recomputed here independently.
      const legacy = [...new Set([cwd, realpathSync(cwd)])].map((candidate) =>
        join(tmpdir(), "xaas-fabric", `${createHash("sha256").update(candidate).digest("hex")}.json`)
      );
      expect(paths).toEqual(legacy);
      expect(paths).toEqual(leaseFilePathsKeyed(cwd, undefined));
    });
  });

  test("with XAAS_LEASE_ID the lease file is keyed per epoch (-<id> before the extension)", () => {
    withEnv(epochId, () => {
      // The env-driven surface and the pure keyed function agree.
      expect(leaseFilePaths(cwd)).toEqual(leaseFilePathsKeyed(cwd, epochId));
    });
    const legacy = leaseFilePathsKeyed(cwd, undefined);
    const keyed = leaseFilePathsKeyed(cwd, epochId);
    expect(keyed).toHaveLength(legacy.length);
    for (const path of keyed) {
      expect(path.endsWith(`-${epochId}.json`)).toBe(true);
      // Same hash stem as a legacy path: keying only adds the suffix.
      expect(
        legacy.some((p) => path.startsWith(p.slice(0, -".json".length) + "-")),
        `keyed path ${path} carries no legacy hash stem`
      ).toBe(true);
    }
  });

  test("an empty/whitespace XAAS_LEASE_ID behaves as unset", () => {
    expect(leaseIdFromEnv({})).toBeUndefined();
    expect(leaseIdFromEnv({ XAAS_LEASE_ID: "  " })).toBeUndefined();
    expect(leaseIdFromEnv({ XAAS_LEASE_ID: epochId })).toBe(epochId);
  });

  test("a foreign XAAS_LEASE_ID is sanitized to one path segment (no traversal)", () => {
    for (const path of leaseFilePathsKeyed(cwd, "../../evil")) {
      const segment = path.slice(join(tmpdir(), "xaas-fabric").length + 1);
      expect(segment).not.toContain("/");
      expect(segment).toMatch(/\.json$/);
    }
  });

  test("workOrderPath is keyed per XAAS_LEASE_ID the same way as lease files", () => {
    withEnv(undefined, () => {
      const legacy = workOrderPath(cwd);
      expect(legacy.endsWith(".work-order.json")).toBe(true);
      expect(legacy).not.toContain(`-${epochId}`);
      expect(legacy).toBe(workOrderPathKeyed(cwd, undefined));
    });
    withEnv(epochId, () => {
      const keyed = workOrderPath(cwd);
      expect(keyed.endsWith(`-${epochId}.work-order.json`)).toBe(true);
      expect(keyed).toBe(workOrderPathKeyed(cwd, epochId));
      // Same hash stem as the legacy path; only the suffix differs.
      const legacy = workOrderPathKeyed(cwd, undefined);
      expect(keyed.startsWith(legacy.slice(0, -".work-order.json".length) + "-")).toBe(true);
    });
  });

  test("two epochs sharing one cwd get distinct work-order paths under XAAS_LEASE_ID", () => {
    const a = workOrderPathKeyed(cwd, "epoch-aaa");
    const b = workOrderPathKeyed(cwd, "epoch-bbb");
    expect(a).not.toBe(b);
    expect(a).not.toBe(workOrderPathKeyed(cwd, undefined));
  });

  test("persist write paths are the gate's keyed-only candidates (xaas-gate.mjs readLease parity)", () => {
    // Source gate (fail-closed): suffixes = keyed ? [`-${id}.json`] : [".json"]
    // — no legacy fallback when XAAS_LEASE_ID is set. Writer and gate share
    // the exact same path set.
    const writeKeyed = leaseFilePathsKeyed(cwd, epochId);
    const gateOrder = leaseGateReadPathsKeyed(cwd, epochId);
    expect(gateOrder).toEqual(writeKeyed);
    expect(gateOrder.every((p) => p.endsWith(`-${epochId}.json`))).toBe(true);
    // No legacy sibling in the keyed read set.
    for (const path of gateOrder) {
      expect(gateOrder).not.toContain(path.replace(`-${epochId}.json`, ".json"));
    }
    // Without the env, write path === gate read path (legacy only).
    expect(leaseFilePathsKeyed(cwd, undefined)).toEqual(leaseGateReadPathsKeyed(cwd, undefined));
  });

  test("gate + writer share the same path-segment sanitize for foreign lease ids", () => {
    const foreign = "../../evil/../x";
    const sanitized = foreign.replace(/[^A-Za-z0-9._-]/g, "_");
    const write = leaseFilePathsKeyed(cwd, foreign);
    const gate = leaseGateReadPathsKeyed(cwd, foreign);
    expect(write.every((p) => p.includes(`-${sanitized}.json`))).toBe(true);
    expect(gate[0]).toBe(write[0]);
  });
});

describe("runConstruct child env strips WorkerEnv deny_names", () => {
  test("stripConstructChildEnv deletes every WorkerEnv deny_name and ambient widener", () => {
    const env: NodeJS.ProcessEnv = { PATH: "/bin", XAAS_WORKER: "1", XAAS_LEASE_ID: "keep" };
    for (const name of WORKER_ENV_DENY_NAMES) env[name] = "bleed";
    for (const name of CONSTRUCT_AMBIENT_WIDENERS) env[name] = "1";
    stripConstructChildEnv(env);
    for (const name of WORKER_ENV_DENY_NAMES) expect(env[name]).toBeUndefined();
    for (const name of CONSTRUCT_AMBIENT_WIDENERS) expect(env[name]).toBeUndefined();
    expect(env.PATH).toBe("/bin");
    expect(env.XAAS_WORKER).toBe("1");
    expect(env.XAAS_LEASE_ID).toBe("keep");
  });
});

// ---------------------------------------------------------------------------
// Lifecycle court: cancellation vs natural completion (A14 audit falsifiers)
// ---------------------------------------------------------------------------
describe("runGallWork lifecycle court (deadline vs natural completion)", () => {
  const epochId = "123e4567-e89b-42d3-a456-426614174000";
  const headSha = "c".repeat(40);

  /** A real hand-crafted git work tree (dangling ref) — no git commands. */
  const makeWorkTree = (): string => {
    const cwd = join(mkdtempSync(join(tmpdir(), "gall-a14-")), "wt");
    mkdirSync(join(cwd, ".git", "refs", "heads"), { recursive: true });
    mkdirSync(join(cwd, ".git", "objects"), { recursive: true });
    writeFileSync(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(cwd, ".git", "refs", "heads", "main"), `${headSha}\n`);
    writeFileSync(join(cwd, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
    return cwd;
  };

  interface RecordedCall { tool: string; args: Record<string, unknown> }

  /** JSON-RPC transport scripted per tool; real Response objects end to end. */
  const scriptedFabric = (calls: RecordedCall[]): FetchLike => async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      method: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    const answer = (result: unknown): Response =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
    // fabricRpc (initialize/tools/list) reads the bare result; fabricCall
    // (tools/call) unwraps result.content[0].text as JSON — real envelope law.
    const callAnswer = (result: unknown): Response =>
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { content: [{ type: "text", text: JSON.stringify(result) }] }
        }),
        { status: 200 }
      );
    if (body.method === "initialize") return answer({ serverInfo: { name: "gall-a14-stub" } });
    if (body.method === "tools/list") return answer({ tools: [] });
    if (body.method !== "tools/call") return answer({});
    const tool = String(body.params?.name ?? "");
    calls.push({ tool, args: body.params?.arguments ?? {} });
    switch (tool) {
      case "claim_next":
        return callAnswer({
          lease_token: "lease-a14",
          epoch_id: epochId,
          lease_expires_at: new Date(Date.now() + 600_000).toISOString()
        });
      case "close_candidate":
        return callAnswer({ outcome: "alive", receipt_id: "r-a14" });
      default:
        return callAnswer({ status: "ok" });
    }
  };

  const runLifecycle = async (
    cwd: string,
    calls: RecordedCall[],
    construct: ConstructOverride
  ): Promise<{ exit: number; result?: GallWorkResult; stderr: string }> => {
    let out = "";
    let err = "";
    const io = {
      stdout: { write: (chunk: string | Uint8Array): boolean => { out += String(chunk); return true; } },
      stderr: { write: (chunk: string | Uint8Array): boolean => { err += String(chunk); return true; } }
    } as unknown as GallWorkIo;
    const exit = await runGallWork(
      ["--worker-id", "w-a14", "--epoch-id", epochId, "--cwd", cwd, "--construct-deadline-seconds", "1", "--json"],
      {
        env: {},
        io,
        fabricTarget: { url: "http://127.0.0.1:1/unreachable" },
        fetchImpl: scriptedFabric(calls),
        construct,
        readExecutionProviderConfig: () => {
          const error = new Error("no registry file") as NodeJS.ErrnoException;
          error.code = "ENOENT";
          throw error;
        }
      }
    );
    const result = out.trim() ? (JSON.parse(out.trim()) as GallWorkResult) : undefined;
    return { exit, result, stderr: err };
  };

  const cleanupLeaseLitter = (cwd: string): void => {
    for (const path of leaseFilePathsKeyed(cwd, undefined)) rmSync(path, { force: true });
    rmSync(workOrderPathKeyed(cwd, undefined), { force: true });
  };

  test("a deadline landing after natural completion closes via the court, never cancel_work", async () => {
    const cwd = makeWorkTree();
    const calls: RecordedCall[] = [];
    try {
      // Deadline fires at t=1s while the turn is still running; the turn then
      // settles naturally (exit 0, no kill signal) — SIGTERM landed on an
      // already-finished epoch, so the observed outcome must be classified
      // by the exit, not by the cancel reason.
      const { exit, result } = await runLifecycle(cwd, calls, async () => {
        await new Promise((resolve) => setTimeout(resolve, 1150));
        return { exitCode: 0, signal: null, outputTail: "turn completed", durationMs: 1150, heartbeatFailures: [] };
      });
      const tools = calls.map((call) => call.tool);
      expect(tools).toContain("close_candidate");
      expect(tools).not.toContain("cancel_work");
      const close = calls.find((call) => call.tool === "close_candidate")!;
      expect(close.args.outcome).toBe("alive");
      expect(close.args.final_head).toBe(headSha);
      expect(result?.standing).toBe("ALIVE");
      expect(result?.code).toBeUndefined();
      expect(result?.finalHead).toBe(headSha);
      expect(result?.receipt).toEqual({ outcome: "alive", receipt_id: "r-a14" });
      expect(exit).toBe(0);
    } finally {
      cleanupLeaseLitter(cwd);
    }
  });

  test("a deadline landing mid-turn still closes the lease typed as cancelled", async () => {
    const cwd = makeWorkTree();
    const calls: RecordedCall[] = [];
    try {
      // Anti-vacuity twin: the true cancellation path (turn killed, no
      // natural exit) must keep closing typed via cancel_work + REFUSED.
      const { exit, result } = await runLifecycle(cwd, calls, async () => {
        await new Promise((resolve) => setTimeout(resolve, 1150));
        return { exitCode: null, signal: "SIGTERM", outputTail: "", durationMs: 1150, heartbeatFailures: [] };
      });
      const tools = calls.map((call) => call.tool);
      expect(tools).toContain("cancel_work");
      expect(tools).not.toContain("close_candidate");
      expect(result?.standing).toBe("REFUSED");
      expect(result?.code).toBe("construct_deadline_exceeded");
      expect(result?.runtimeExitCode).toBeNull();
      expect(result?.runtimeSignal).toBe("SIGTERM");
      expect(exit).toBe(0);
    } finally {
      cleanupLeaseLitter(cwd);
    }
  });
});
