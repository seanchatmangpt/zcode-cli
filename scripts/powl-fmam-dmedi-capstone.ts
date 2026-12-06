#!/usr/bin/env bun
/**
 * D18: POWL v2 DMEDI capstone over the real /Users/sac/fmam/dist/fmam.wasm.
 *
 * Net: define -> measure -> explore -> develop -> implement (partial_order, sequential).
 * A transition's token fires only after (a) every phase opcode was really executed through
 * the fmam host layer (the same FmamWafer the wrappers/cli + wrappers/mcp import), returning
 * status 0x0000, and (b) each returned 64-byte envelope re-verifies with fmam_verify == 0x0000.
 * Any 0xE5xx refusal (or verify != 0) returns ok:false, the net halts, exit 1.
 *
 * Exit codes: 0 ALIVE, 1 REFUSED, 2 subject (dist/fmam.wasm) missing/stub, 3 loud skip.
 * No mocks, no simulated responses, no sleeps. Timing samples are real fmam_verify calls.
 *
 * Usage: bun scripts/powl-fmam-dmedi-capstone.ts [outDir]
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import process from "node:process";
import {
  executePowlWithTokenReplay,
  type ExecutionOutcome,
  type PowlNode,
  type Transition
} from "../src/powl-ocel-orchestrator.ts";
import { upgradeLegacyOcelToOcel2, validateOcel2 } from "../src/compliance/ocel2.ts";
import { verifyChain, type OcelDoc } from "../src/generated/ocel.ts";

const WASM = process.env.FMAM_WASM_PATH ?? "/Users/sac/fmam/dist/fmam.wasm";
const HOST = "/Users/sac/fmam/hosts/js/fmam_host.mjs";
const MCP_WRAPPER = "/Users/sac/fmam/wrappers/mcp/fmam_mcp.mjs";
const CLI_WRAPPER = "/Users/sac/fmam/wrappers/cli/fmam.mjs";
/** The banned dead stub size (fmam CLAUDE.md); Gate 0 floor is 50 MiB. */
const STUB_BYTES = 124_913;
const OUT_DIR = resolve(process.argv[2] ?? join(process.cwd(), "out", "powl-fmam-dmedi"));

const EXIT_ALIVE = 0;
const EXIT_REFUSED = 1;
const EXIT_SUBJECT_MISSING = 2;
const EXIT_SKIP = 3;

function skip(reason: string): never {
  console.error(`[SKIP] ${reason}`);
  process.exit(EXIT_SKIP);
}

// ---- subject + wrapper preflight -------------------------------------------------------------
if (!existsSync(WASM)) {
  console.error(`SUBJECT_MISSING: ${WASM}`);
  process.exit(EXIT_SUBJECT_MISSING);
}
if (statSync(WASM).size === STUB_BYTES) {
  console.error(`SUBJECT_INVALID: ${WASM} is ${STUB_BYTES} bytes, the banned dead stub`);
  process.exit(EXIT_SUBJECT_MISSING);
}
for (const p of [HOST, MCP_WRAPPER, CLI_WRAPPER]) {
  if (!existsSync(p)) skip(`fmam wrapper layer missing: ${p}`);
}

type Envelope = { status: number; op: number; payload: Uint8Array; raw: Uint8Array };
type Wafer = {
  call(op: number, input?: Uint8Array | string): Envelope;
  verify(witness: Uint8Array, trustRoot?: Uint8Array | null): number;
};

let wafer: Wafer;
try {
  const host = (await import(HOST)) as { FmamWafer: { load(p: string): Promise<Wafer> } };
  wafer = await host.FmamWafer.load(WASM);
} catch (err) {
  // fmam law: a wasm that fails to load/instantiate is a hard crash, not a skip.
  console.error(`HARD_CRASH loading ${WASM}: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(EXIT_REFUSED);
}

// ---- real fmam call + receipt re-verification ------------------------------------------------
const hex = (n: number) => `0x${n.toString(16).toUpperCase().padStart(4, "0")}`;
const receipts: Array<{ phase: string; op: string; verify: string; blake3: string }> = [];

class FmamRefusal extends Error {
  constructor(
    readonly op: number,
    readonly code: number,
    detail: string
  ) {
    super(`REFUSED op=${hex(op)} status=${hex(code)} ${detail}`);
  }
}

function callOp(phase: string, op: number, body: unknown): Record<string, unknown> {
  let env: Envelope;
  try {
    env = wafer.call(op, JSON.stringify(body));
  } catch (err) {
    throw new FmamRefusal(op, 0xe508, `host: ${err instanceof Error ? err.message : String(err)}`);
  }
  const text = new TextDecoder().decode(env.payload);
  if (env.status !== 0) throw new FmamRefusal(op, env.status, text);
  const v = wafer.verify(env.raw);
  if (v !== 0) throw new FmamRefusal(op, v, "fmam_verify rejected the envelope");
  receipts.push({
    phase,
    op: hex(op),
    verify: hex(v),
    blake3: createHash("sha256").update(env.raw.slice(0x10, 0x30)).digest("hex")
  });
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new FmamRefusal(op, 0xe502, `non-JSON payload: ${text.slice(0, 80)}`);
  }
}

/**
 * Real timing samples: each is the wall time (microseconds) of one genuine fmam_verify call
 * over a genuine envelope minted by the wasm (CryptoBlake3Hash 0x0501 over distinct inputs).
 */
function collectTimingSamples(parts: number, operators: number, trials: number): number[][][] {
  const OP_BLAKE3 = 0x0501;
  const witnesses: Uint8Array[] = [];
  for (let p = 0; p < parts; p++) {
    const env = wafer.call(OP_BLAKE3, `dmedi-gage-part-${p}-${"x".repeat(p * 7)}`);
    if (env.status !== 0) throw new FmamRefusal(OP_BLAKE3, env.status, "witness mint");
    witnesses.push(env.raw);
  }
  const data: number[][][] = [];
  for (let o = 0; o < operators; o++) {
    const byPart: number[][] = [];
    for (let p = 0; p < parts; p++) {
      const ts: number[] = [];
      for (let t = 0; t < trials; t++) {
        const t0 = performance.now();
        const rc = wafer.verify(witnesses[p]!);
        const dt = (performance.now() - t0) * 1000;
        if (rc !== 0) throw new FmamRefusal(0, rc, "timing witness failed fmam_verify");
        ts.push(dt);
      }
      byPart.push(ts);
    }
    data.push(byPart);
  }
  return data;
}

// ---- phase bodies ----------------------------------------------------------------------------
const CTQ = { name: "verify_latency_us", lsl: 0, usl: 5000, target: 50 };
let samples: number[][][] = [];
let flat: number[] = [];

/** Real op outputs, kept so the 0x043F capstone input is built from upstream results. */
const results: Record<string, Record<string, unknown>> = {};

function at(o: unknown, ...path: string[]): unknown {
  let cur: unknown = o;
  for (const k of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

function numAt(o: unknown, ...path: string[]): number {
  const v = at(o, ...path);
  return typeof v === "number" && Number.isFinite(v) ? v : Number.NaN;
}

/** sha256 over the concatenated verified-envelope digests of one phase (64 hex chars). */
function phaseReceiptHex(phase: string): string {
  const rs = receipts.filter((r) => r.phase === phase);
  return createHash("sha256")
    .update(rs.map((r) => r.blake3).join(""))
    .digest("hex");
}

const phases: Record<string, () => void> = {
  define() {
    callOp("define", 0x0410, {
      title: "fmam_verify latency DMEDI capstone",
      sponsor: "sac",
      team: ["claude-d18"],
      problem_statement: "Receipt re-verification latency is unmeasured",
      goal_statement: "Characterise fmam_verify latency capability against the CTQ",
      business_case: "Admission gates need bounded verification cost",
      scope: { in: ["fmam_verify"], out: ["fmam_call dispatch"] },
      ctqs: [CTQ]
    });
  },
  measure() {
    samples = collectTimingSamples(10, 3, 3);
    flat = samples.flat(2);
    // 0x041F: {data:number[], lsl, usl, target?}
    results.capability = callOp("measure", 0x041f, {
      data: flat,
      lsl: CTQ.lsl,
      usl: CTQ.usl,
      target: CTQ.target
    });
    // 0x041C: data[part][operator][replicate]; samples is [operator][part][trial].
    const byPart = samples[0]!.map((_, p) => samples.map((op) => op[p]!));
    results.grr = callOp("measure", 0x041c, {
      data: byPart,
      tolerance: CTQ.usl - CTQ.lsl
    });
  },
  explore() {
    const mean = flat.reduce((a, b) => a + b, 0) / flat.length;
    const sd = Math.sqrt(flat.reduce((a, b) => a + (b - mean) ** 2, 0) / (flat.length - 1));
    // 0x0425: {seed:u64, trials, vars:[{name,dist,params}], formula, lsl?, usl?}
    results.monteCarlo = callOp("explore", 0x0425, {
      seed: 26112601,
      trials: 10000,
      vars: [
        { name: "verify_a", dist: "normal", params: { mean, sd } },
        { name: "verify_b", dist: "normal", params: { mean, sd } }
      ],
      formula: "(verify_a + verify_b) / 2",
      lsl: CTQ.lsl,
      usl: CTQ.usl
    });
    // 0x042D: {modes:[{name, severity, occurrence, detection}]}, scores integers 1..=10
    results.dfmea = callOp("explore", 0x042d, {
      modes: [
        { name: "verify-slow", severity: 6, occurrence: 3, detection: 4 },
        { name: "verify-false-alive", severity: 10, occurrence: 1, detection: 2 }
      ]
    });
  },
  develop() {
    // 0x0432: {k, generators:["C=AB"], foldover?}; needs k-p >= 2 base factors.
    results.fractional = callOp("develop", 0x0432, {
      k: 3,
      generators: ["C=AB"],
      foldover: true
    });
    // 0x0435: {x: number[][], y: number[]}; needs >= 1+2k+k(k-1)/2 = 6 runs for k=2.
    const rsmRuns: Array<{ x: number[]; y: number }> = [
      { x: [-1, -1], y: 10 },
      { x: [1, -1], y: 14 },
      { x: [-1, 1], y: 12 },
      { x: [1, 1], y: 20 },
      { x: [0, 0], y: 13 },
      { x: [0, 0], y: 13.5 },
      { x: [0, 0], y: 12.5 },
      { x: [-1.414, 0], y: 11 },
      { x: [1.414, 0], y: 17 },
      { x: [0, -1.414], y: 11.5 },
      { x: [0, 1.414], y: 16 }
    ];
    results.rsm = callOp("develop", 0x0435, {
      x: rsmRuns.map((r) => r.x),
      y: rsmRuns.map((r) => r.y)
    });
    // 0x0439: {model?, times:number[], censored?:boolean[] (same length as times)}
    const times = [120, 210, 340, 480, 650, 900];
    results.reliability = callOp("develop", 0x0439, {
      model: "weibull2p",
      times,
      censored: times.map(() => false)
    });
  },
  implement() {
    const mean = flat.reduce((a, b) => a + b, 0) / flat.length;
    const sd = Math.sqrt(flat.reduce((a, b) => a + (b - mean) ** 2, 0) / (flat.length - 1));
    results.controlPlan = callOp("implement", 0x043e, {
      ctqs: [
        {
          name: CTQ.name,
          data_type: "continuous",
          subgroup_size: 3,
          sample_interval: "per-release",
          reaction_plan: "halt admission and re-run capstone",
          mean,
          sigma: Math.max(sd, 1e-9)
        }
      ]
    });
    // 0x043F: {define,measure,explore,develop,implement: {ok, ctq_pass, receipt_hex(64 hex)}}.
    // ok = every op of the phase returned 0x0000 and re-verified (callOp throws otherwise);
    // ctq_pass is computed from the real upstream outputs; receipt_hex digests the phase's
    // verified fmam envelope digests.
    const ran = (p: string) => receipts.some((r) => r.phase === p);
    const phaseObj = (p: string, ctqPass: boolean) => ({
      ok: ran(p),
      ctq_pass: ctqPass,
      receipt_hex: phaseReceiptHex(p)
    });
    const ppk = numAt(results.capability, "ppk");
    const mcYield = numAt(results.monteCarlo, "yield", "fraction");
    const rsmR2 = numAt(results.rsm, "r_squared");
    const mttf = numAt(results.reliability, "mttf");
    const ucl = numAt(results.controlPlan, "control_plan", "0", "limits", "ucl");
    const lcl = numAt(results.controlPlan, "control_plan", "0", "limits", "lcl");
    callOp("implement", 0x043f, {
      define: phaseObj("define", CTQ.lsl <= CTQ.target && CTQ.target <= CTQ.usl),
      measure: phaseObj("measure", ppk >= 1.33),
      explore: phaseObj("explore", mcYield >= 0.99),
      develop: phaseObj("develop", rsmR2 >= 0.9 && mttf > 0),
      implement: phaseObj("implement", ucl > lcl)
    });
  }
};

// ---- POWL v2 net -----------------------------------------------------------------------------
const ORDER = ["define", "measure", "explore", "develop", "implement"] as const;
const powl: PowlNode = {
  kind: "partial_order",
  id: "fmam-dmedi-capstone",
  children: ORDER.map((id) => ({
    kind: "activity" as const,
    id,
    label: `DMEDI ${id} via dist/fmam.wasm`,
    objectType: "Artifact"
  })),
  order: ORDER.slice(1).map((id, i) => [ORDER[i]!, id] as [string, string])
};

const refusals: string[] = [];
const completed: string[] = [];

async function executor(t: Transition): Promise<ExecutionOutcome> {
  const id = t.activityId ?? "";
  const run = phases[id];
  if (!run) return { ok: false, exitCode: 1, detail: `no phase body for ${id}` };
  try {
    run();
    completed.push(id);
    return { ok: true, exitCode: 0, detail: `${id}: ${receipts.filter((r) => r.phase === id).length} receipts verified 0x0000` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    refusals.push(`${id}: ${msg}`);
    return { ok: false, exitCode: 1, detail: msg, errorSignature: `fmam-refusal:${id}` };
  }
}

mkdirSync(OUT_DIR, { recursive: true });
const res = await executePowlWithTokenReplay(powl, executor, {
  outputDir: OUT_DIR,
  maxRetriesPerSignature: 1
});

// ---- OCEL 2.0 emission + fitness gate --------------------------------------------------------
const ocelPath = join(OUT_DIR, "workflow.ocel.json");
writeFileSync(ocelPath, JSON.stringify(res.ocel, null, 2));

const upgraded = upgradeLegacyOcelToOcel2(res.ocel);
const ocelValid = validateOcel2(upgraded, { requireHashChain: true, requireAttrHash: true }).ok;
const chainOk = verifyChain(upgraded as unknown as OcelDoc, "sha256") === null;

const allCompleted = ORDER.every((p) => completed.includes(p));
const fitnessOne = res.replay.fitness === 1.0 && res.replay.soundTermination;
const manifest = {
  standing: refusals.length === 0 && allCompleted && fitnessOne && ocelValid && chainOk ? "ALIVE" : "REFUSED",
  subject: { wasm: WASM, bytes: statSync(WASM).size },
  wrappers: { mcp: MCP_WRAPPER, cli: CLI_WRAPPER, hostLayer: HOST },
  phases: ORDER.map((p) => ({ phase: p, completed: completed.includes(p) })),
  receipts,
  refusals,
  replay: res.replay,
  fitness: res.replay.fitness,
  refusalCode: res.refusalCode ?? null,
  ocel: { path: ocelPath, sha256: res.ocelSha256, ocel2Valid: ocelValid, hashChainIntact: chainOk }
};
writeFileSync(join(OUT_DIR, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify(manifest));

if (manifest.standing !== "ALIVE") {
  console.error(
    `REFUSED: refusals=${JSON.stringify(refusals)} fitness=${res.replay.fitness} ` +
      `sound=${res.replay.soundTermination} ocel2=${ocelValid} chain=${chainOk}`
  );
  process.exit(EXIT_REFUSED);
}
process.exit(EXIT_ALIVE);
