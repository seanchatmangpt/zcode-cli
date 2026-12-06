// Lane D19/L17: Chicago-school court for the fmam DFLSS (DMEDI) wafer ops 0x0410..0x043F.
// Real collaborators only: the real /Users/sac/fmam/dist/fmam.wasm loaded through the real JS host,
// plus real subprocesses of the CLI and MCP wrappers. A missing or stub wasm FAILS (throws); it is
// never skipped.
//
// Every request shape and every asserted output key below is taken from the exact schemas in
// /Users/sac/fmam/crates/fmam-dflss/src/*.rs (dispatch + json! output). No alias searches: an absent
// key throws with the full body.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const FMAM_ROOT = "/Users/sac/fmam";
const WASM_PATH = `${FMAM_ROOT}/dist/fmam.wasm`;
const HOST_PATH = `${FMAM_ROOT}/hosts/js/fmam_host.mjs`;
const CLI_PATH = `${FMAM_ROOT}/wrappers/cli/fmam.mjs`;
const MCP_PATH = `${FMAM_ROOT}/wrappers/mcp/fmam_mcp.mjs`;

// Dead-stub size per fmam CLAUDE.md (124,913 bytes) and the Gate-0 floor (50 MiB).
const STUB_WASM_BYTES = 124_913;
const GATE0_FLOOR_BYTES = 50 * 1024 * 1024;

const OK = 0x0000;
// bank_04_process.rs::dflss: BadInput -> bad() (0xE502, empty payload); Refused -> 0xE508 with
// payload {"ok":false,"error":<msg>}.
const REFUSED_BAD_ENVELOPE = 0xe502;
const REFUSED_WITNESS_INVALID = 0xe503;
const REFUSED_EXECUTION = 0xe508;

const OP = {
  charter: 0x0410,
  descriptive: 0x0418,
  cpk: 0x041f,
  ahp: 0x0423,
  tolStack: 0x0424,
  monteCarlo: 0x0425,
  chiSquare: 0x042a,
  ols: 0x042b,
  twoWayAnova: 0x0430,
  doeEffects: 0x0433,
  rsm: 0x0435,
  mixture: 0x0437,
  weibull: 0x0439,
  catapult: 0x043b,
  helicopter: 0x043c,
  controlPlan: 0x043e,
  capstone: 0x043f,
} as const;

type Envelope = {
  status: number;
  op: number;
  payload: Uint8Array;
  receiptBlake3: Uint8Array;
  raw: Uint8Array;
};
type Wafer = {
  call(op: number, input?: Uint8Array | string): Envelope;
  verify(witness: Uint8Array, trustRoot?: Uint8Array | null): number;
};

let wafer: Wafer;
let tmp: string;

beforeAll(async () => {
  // Hard-crash law: absent / stub wasm is a failure, not a skip.
  let size: number;
  try {
    size = statSync(WASM_PATH).size;
  } catch (err) {
    throw new Error(`HARD_CRASH: ${WASM_PATH} missing (${String(err)}); refusing to skip`);
  }
  if (size === STUB_WASM_BYTES || size < GATE0_FLOOR_BYTES) {
    throw new Error(
      `HARD_CRASH: ${WASM_PATH} is ${size} bytes (dead stub is ${STUB_WASM_BYTES}, Gate-0 floor ${GATE0_FLOOR_BYTES}); refusing to test a stub`,
    );
  }
  const host = (await import(HOST_PATH)) as {
    FmamWafer: { load(path: string): Promise<Wafer> };
  };
  wafer = await host.FmamWafer.load(WASM_PATH);
  tmp = mkdtempSync(join(tmpdir(), "fmam-dflss-chicago-"));
});

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

type Json = Record<string, unknown>;

function callJson(op: number, input: unknown): { env: Envelope; body: Json | null } {
  const env = wafer.call(op, JSON.stringify(input));
  const text = new TextDecoder().decode(env.payload);
  let body: Json | null = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text) as Json;
    } catch {
      body = null;
    }
  }
  return { env, body };
}

function okBody(op: number, input: unknown): { env: Envelope; body: Json } {
  const { env, body } = callJson(op, input);
  if (env.status !== OK || body === null) {
    throw new Error(
      `op 0x${op.toString(16)} expected OK, got status 0x${env.status.toString(16)} payload=${new TextDecoder().decode(env.payload)}`,
    );
  }
  return { env, body };
}

/** Exact-path accessor: throws (with the whole body) if any path segment is absent. No alias search. */
function at(obj: unknown, ...path: Array<string | number>): unknown {
  let cur: unknown = obj;
  for (const seg of path) {
    if (cur === null || typeof cur !== "object" || !(seg in (cur as object))) {
      throw new Error(`missing path ${path.join(".")} (stuck at ${String(seg)}) in ${JSON.stringify(obj)}`);
    }
    cur = (cur as Record<string | number, unknown>)[seg];
  }
  return cur;
}

/** Exact-path accessor that additionally requires a finite number. */
function numAt(obj: unknown, ...path: Array<string | number>): number {
  const v = at(obj, ...path);
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error(`path ${path.join(".")} is not a finite number (${JSON.stringify(v)}) in ${JSON.stringify(obj)}`);
  }
  return v;
}

function expectRefused(status: number, code: number) {
  expect(status & 0xff00).toBe(0xe500);
  expect(status).toBe(code);
}

// ------------------------------------------------------------------ (1) simulators + DOE/RSM

describe("simulators: optimum_scan beats the center-point configuration (develop_sims.rs)", () => {
  test("catapult 0x043B optimum_scan distance > noiseless distance at range-center config", () => {
    const scan = okBody(OP.catapult, { action: "optimum_scan" }).body;
    // Center of CAT_RANGES: release 20..80, firing 20..90, pin 0..4, cup 1..3, hooks 1..5.
    const center = okBody(OP.catapult, {
      action: "simulate",
      seed: 1,
      release_angle: 50,
      firing_angle: 55,
      pin_elevation: 2,
      cup_position: 2,
      bungee_hooks: 3,
    }).body;
    const optimum = numAt(scan, "distance");
    const centerNoiseless = numAt(center, "noiseless_distance");
    expect(optimum).toBeGreaterThan(centerNoiseless);
    // Over-stretch tradeoff => interior optimum in firing angle (develop_sims.rs model comment).
    const firing = numAt(scan, "argmax", "firing_angle");
    expect(firing).toBeGreaterThan(20);
    expect(firing).toBeLessThan(90);
  });

  test("helicopter 0x043C optimum_scan flight_time > noiseless flight time at range-center config", () => {
    const scan = okBody(OP.helicopter, { action: "optimum_scan", drop_height: 2 }).body;
    // Center of HELI_RANGES with drop_height pinned to the scan's 2.0.
    const center = okBody(OP.helicopter, {
      action: "simulate",
      seed: 1,
      rotor_length: 0.1,
      rotor_width: 0.04,
      body_length: 0.08,
      body_width: 0.025,
      clip_weight: 1.5,
      drop_height: 2,
    }).body;
    expect(numAt(scan, "argmax", "drop_height")).toBe(2);
    expect(numAt(scan, "flight_time")).toBeGreaterThan(numAt(center, "noiseless_flight_time"));
  });
});

describe("DOE + RSM over noiseless runs (develop_doe.rs, develop_rsm_mix.rs)", () => {
  test("0x0433 effects analysis of y = 50 + 3A + 5B recovers effects A=6, B=10, AB=0 and mean 50", () => {
    // develop_doe.rs effects_op: {design:[[-1|1..]], response:[..]}; effects[] rows {term, effect}.
    const design = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ];
    const response = design.map(([a, b]) => 50 + 3 * a + 5 * b);
    const { body } = okBody(OP.doeEffects, { design, response });
    const effects = at(body, "effects") as Json[];
    expect(effects.length).toBe(3);
    const effectOf = (term: string): number => {
      const row = effects.find((e) => e.term === term);
      if (!row) throw new Error(`no effect row for ${term}: ${JSON.stringify(effects)}`);
      return numAt(row, "effect");
    };
    expect(effectOf("A")).toBeCloseTo(6, 9);
    expect(effectOf("B")).toBeCloseTo(10, 9);
    expect(effectOf("AB")).toBeCloseTo(0, 9);
    expect(numAt(body, "mean")).toBeCloseTo(50, 9);
  });

  test("0x0435 RSM over a noiseless quadratic recovers the true stationary point and response", () => {
    // develop_rsm_mix.rs op_0435: {x:[[..]], y:[..]}; out stationary_point[], stationary_response, nature.
    const grid = [-1, 0, 1];
    const x: number[][] = [];
    const y: number[] = [];
    for (const a of grid) {
      for (const b of grid) {
        x.push([a, b]);
        y.push(100 - (a - 0.5) ** 2 - (b + 0.25) ** 2);
      }
    }
    const { body } = okBody(OP.rsm, { x, y });
    expect(numAt(body, "stationary_point", 0)).toBeCloseTo(0.5, 8);
    expect(numAt(body, "stationary_point", 1)).toBeCloseTo(-0.25, 8);
    expect(numAt(body, "stationary_response")).toBeCloseTo(100, 8);
    expect(at(body, "nature")).toBe("maximum");
    expect(numAt(body, "r_squared")).toBeGreaterThan(1 - 1e-12);
  });

  test("0x0437 Scheffe linear fit on the q=3 vertices recovers coefficients [1,2,3]", () => {
    const { body } = okBody(OP.mixture, {
      action: "fit",
      model: "linear",
      x: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
      y: [1, 2, 3],
    });
    expect(numAt(body, "coefficients", 0)).toBeCloseTo(1, 9);
    expect(numAt(body, "coefficients", 1)).toBeCloseTo(2, 9);
    expect(numAt(body, "coefficients", 2)).toBeCloseTo(3, 9);
  });
});

// ------------------------------------------------------------------ (2) textbook references

describe("textbook / hand-computed reference values via the wafer", () => {
  test("descriptive 0x0418 on 1..10: mean 5.5, median 5.5, var 55/6, Minitab q1 2.75 / q3 8.25", () => {
    const { body } = okBody(OP.descriptive, { data: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] });
    expect(numAt(body, "mean")).toBeCloseTo(5.5, 9);
    expect(numAt(body, "median")).toBeCloseTo(5.5, 9);
    expect(numAt(body, "variance")).toBeCloseTo(55 / 6, 9);
    expect(numAt(body, "q1")).toBeCloseTo(2.75, 9);
    expect(numAt(body, "q3")).toBeCloseTo(8.25, 9);
    expect(numAt(body, "iqr")).toBeCloseTo(5.5, 9);
  });

  test("OLS 0x042B recovers y = 2x + 1 exactly (coefficients [1,2], R2 = 1 within 1e-6)", () => {
    const x = [1, 2, 3, 4, 5];
    const y = x.map((v) => 2 * v + 1);
    const { body } = okBody(OP.ols, { x, y });
    expect(numAt(body, "coefficients", 0)).toBeCloseTo(1, 6);
    expect(numAt(body, "coefficients", 1)).toBeCloseTo(2, 6);
    expect(Math.abs(numAt(body, "r2") - 1)).toBeLessThan(1e-6);
  });

  test("OLS 0x042B hand-computed dataset: y=[2,4,5,4,5] -> intercept 2.2, slope 0.6, R2 0.6, F 4.5", () => {
    // Sxy=6, Sxx=10, Syy=6 => slope 0.6, intercept 4-0.6*3 = 2.2, R2 = 36/(10*6) = 0.6, F = 4.5 (df 1,3).
    const { body } = okBody(OP.ols, { x: [1, 2, 3, 4, 5], y: [2, 4, 5, 4, 5] });
    expect(Math.abs(numAt(body, "coefficients", 0) - 2.2)).toBeLessThan(1e-6);
    expect(Math.abs(numAt(body, "coefficients", 1) - 0.6)).toBeLessThan(1e-6);
    expect(Math.abs(numAt(body, "r2") - 0.6)).toBeLessThan(1e-6);
    expect(Math.abs(numAt(body, "anova", "f") - 4.5)).toBeLessThan(1e-6);
  });

  test("chi-square 0x042A independence on [[10,20],[30,40]]: statistic = 4e6/5.04e6, df 1", () => {
    // explore_infer.rs proportions(): {test:"independence", table}. N(ad-bc)^2/(r1 r2 c1 c2).
    const { body } = okBody(OP.chiSquare, {
      test: "independence",
      table: [
        [10, 20],
        [30, 40],
      ],
    });
    expect(Math.abs(numAt(body, "statistic") - 4_000_000 / 5_040_000)).toBeLessThan(1e-9);
    expect(numAt(body, "df")).toBe(1);
    expect(numAt(body, "n")).toBe(100);
  });

  test("Weibull 0x0439 weibull_rr on Benard-rank quantiles recovers shape and scale exactly", () => {
    // develop_lean_rel.rs weib_mrr: uncensored adjusted rank == i, F=(i-0.3)/(n+0.4) => exact fit.
    const beta = 2.5;
    const eta = 100;
    const n = 20;
    const times = Array.from({ length: n }, (_, i) => {
      const f = (i + 1 - 0.3) / (n + 0.4);
      return eta * (-Math.log(1 - f)) ** (1 / beta);
    });
    const { body } = okBody(OP.weibull, { model: "weibull_rr", times });
    expect(numAt(body, "shape")).toBeCloseTo(beta, 6);
    expect(numAt(body, "scale")).toBeCloseTo(eta, 4);
    expect(numAt(body, "r_squared")).toBeCloseTo(1, 9);
  });

  test("Capability 0x041F: Ppk uses overall sample sd, Cpk uses MRbar/1.128 sigma_within", () => {
    // measure_msa_cap.rs capability(): s_within = mean|x[i+1]-x[i]| / 1.128; cpk/cp use s_within,
    // pp/ppk use the overall sample sd.
    const data = [9.8, 10.1, 10.0, 10.2, 9.9, 10.0, 10.1, 9.9];
    const lsl = 9;
    const usl = 11;
    const n = data.length;
    const mean = data.reduce((s, v) => s + v, 0) / n;
    const sd = Math.sqrt(data.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
    let mrSum = 0;
    for (let i = 1; i < n; i++) mrSum += Math.abs(data[i] - data[i - 1]);
    const sigmaWithin = mrSum / (n - 1) / 1.128;
    const { body } = okBody(OP.cpk, { data, lsl, usl });
    expect(numAt(body, "mean")).toBeCloseTo(mean, 9);
    expect(Math.abs(numAt(body, "sigma_overall") - sd)).toBeLessThan(1e-9);
    expect(Math.abs(numAt(body, "sigma_within") - sigmaWithin)).toBeLessThan(1e-9);
    expect(Math.abs(numAt(body, "cpk") - Math.min(usl - mean, mean - lsl) / (3 * sigmaWithin))).toBeLessThan(1e-9);
    expect(Math.abs(numAt(body, "ppk") - Math.min(usl - mean, mean - lsl) / (3 * sd))).toBeLessThan(1e-9);
    expect(Math.abs(numAt(body, "cp") - (usl - lsl) / (6 * sigmaWithin))).toBeLessThan(1e-9);
  });

  test("two-way ANOVA 0x0430 textbook 2x2x2 table: SSA=72, SSB=32, SSAB=0, SSE=8, F_A=36, F_B=16", () => {
    // develop_doe.rs anova2: data[A][B][replicates]. Cells A1B1 [4,6], A1B2 [8,10], A2B1 [10,12],
    // A2B2 [14,16]; error df = 4, MSE = 2.
    const data = [
      [
        [4, 6],
        [8, 10],
      ],
      [
        [10, 12],
        [14, 16],
      ],
    ];
    const { body } = okBody(OP.twoWayAnova, { data });
    expect(Math.abs(numAt(body, "A", "ss") - 72)).toBeLessThan(1e-9);
    expect(Math.abs(numAt(body, "B", "ss") - 32)).toBeLessThan(1e-9);
    expect(Math.abs(numAt(body, "AxB", "ss"))).toBeLessThan(1e-9);
    expect(Math.abs(numAt(body, "error", "ss") - 8)).toBeLessThan(1e-9);
    expect(numAt(body, "error", "df")).toBe(4);
    expect(Math.abs(numAt(body, "A", "f") - 36)).toBeLessThan(1e-9);
    expect(Math.abs(numAt(body, "B", "f") - 16)).toBeLessThan(1e-9);
  });

  test("tolerance stack 0x0424 items tol 3 and 4: worst_case 7, rss 5, modified_rss 7.5", () => {
    const { body } = okBody(OP.tolStack, { items: [{ tol: 3 }, { tol: 4 }] });
    expect(numAt(body, "worst_case")).toBe(7);
    expect(numAt(body, "rss")).toBe(5);
    expect(numAt(body, "modified_rss")).toBe(7.5);
  });
});

// ------------------------------------------------------------------ (3) determinism

describe("determinism (explore_tol_mc.rs 0x0425)", () => {
  // Request schema: {seed:u64, trials:u64, vars:[{name,dist,params}], formula, lsl?, usl?}.
  const mcInput = {
    seed: 424242,
    trials: 5000,
    vars: [
      { name: "x", dist: "normal", params: { mean: 10, sd: 0.5 } },
      { name: "y", dist: "normal", params: { mean: 5, sd: 0.2 } },
    ],
    formula: "x + y",
    lsl: 14,
    usl: 16,
  };

  test("same seeded Monte Carlo twice => identical receipt_blake3 and payload; mean ~ 15", () => {
    const a = okBody(OP.monteCarlo, mcInput);
    const b = okBody(OP.monteCarlo, mcInput);
    expect(hex(a.env.receiptBlake3)).toBe(hex(b.env.receiptBlake3));
    expect(hex(a.env.payload)).toBe(hex(b.env.payload));
    expect(hex(a.env.receiptBlake3)).not.toBe("0".repeat(64));
    expect(numAt(a.body, "trials")).toBe(5000);
    expect(numAt(a.body, "seed")).toBe(424242);
    // Sum of normals: mean 15, sd sqrt(0.29) = 0.5385, SE of mean at n=5000 is 0.0076.
    expect(Math.abs(numAt(a.body, "mean") - 15)).toBeLessThan(0.05);
    expect(Math.abs(numAt(a.body, "sd") - Math.sqrt(0.29))).toBeLessThan(0.05);
    const fraction = numAt(a.body, "yield", "fraction");
    expect(numAt(a.body, "yield", "pass") + numAt(a.body, "yield", "fail")).toBe(5000);
    expect(fraction).toBeGreaterThan(0.92);
    expect(fraction).toBeLessThan(0.95);
  });

  test("a different seed changes the receipt (anti-vacuity)", () => {
    const a = okBody(OP.monteCarlo, mcInput);
    const c = okBody(OP.monteCarlo, { ...mcInput, seed: mcInput.seed + 1 });
    expect(hex(c.env.receiptBlake3)).not.toBe(hex(a.env.receiptBlake3));
  });
});

// ------------------------------------------------------------------ (4) capstone + receipt law

function runCapstoneEnvelope(): { env: Envelope; hexes: string[] } {
  // Phase receipts are the real receipts of real upstream ops.
  const define = okBody(OP.charter, {
    title: "T",
    sponsor: "S",
    problem_statement: "P",
    goal_statement: "G",
    business_case: "B",
    team: ["a"],
    scope: { in: ["x"], out: ["y"] },
    ctqs: [{ name: "c", lsl: 0, usl: 10, target: 5 }],
  });
  expect(at(define.body, "valid")).toBe(true);
  const measure = okBody(OP.cpk, {
    data: [9.8, 10.1, 10.0, 10.2, 9.9, 10.0, 10.1, 9.9],
    lsl: 9,
    usl: 11,
  });
  const explore = okBody(OP.ols, { x: [1, 2, 3, 4, 5], y: [3, 5, 7, 9, 11] });
  const develop = okBody(OP.weibull, {
    times: Array.from({ length: 10 }, (_, i) => 50 + 10 * i),
  });
  const implement = okBody(OP.controlPlan, {
    tasks: [
      { id: "A", duration: 3 },
      { id: "B", duration: 2, deps: ["A"] },
    ],
  });
  expect(numAt(implement.body, "schedule", "total_duration")).toBe(5);
  const phases = [define, measure, explore, develop, implement].map((p) => hex(p.env.receiptBlake3));
  const phase = (h: string) => ({ ok: true, ctq_pass: true, receipt_hex: h });
  const { env } = okBody(OP.capstone, {
    define: phase(phases[0]),
    measure: phase(phases[1]),
    explore: phase(phases[2]),
    develop: phase(phases[3]),
    implement: phase(phases[4]),
  });
  return { env, hexes: phases };
}

describe("capstone 0x043F receipt law (implement_capstone.rs)", () => {
  test("verdict ALIVE with canonical phases carrying every upstream receipt; fmam_verify == 0x0000", () => {
    const { env, hexes } = runCapstoneEnvelope();
    const body = JSON.parse(new TextDecoder().decode(env.payload)) as Json;
    expect(at(body, "verdict")).toBe("ALIVE");
    expect(at(body, "sealing")).toBe("caller-blake3");
    const canonical = JSON.parse(at(body, "canonical") as string) as Json;
    expect(at(canonical, "verdict")).toBe("ALIVE");
    const phases = at(canonical, "phases") as Json[];
    expect(phases.map((p) => p.phase)).toEqual(["define", "measure", "explore", "develop", "implement"]);
    expect(phases.map((p) => p.receipt_hex)).toEqual(hexes);
    expect(wafer.verify(env.raw)).toBe(OK);
  });

  test("1-bit flip of the receipt => 0xE503 (every receipt bit position sampled)", () => {
    const { env } = runCapstoneEnvelope();
    for (const byteIdx of [0x10, 0x18, 0x20, 0x2f]) {
      for (const bit of [0, 7]) {
        const bad = new Uint8Array(env.raw);
        bad[byteIdx] ^= 1 << bit;
        expect(wafer.verify(bad)).toBe(REFUSED_WITNESS_INVALID);
      }
    }
  });

  test("1-bit flip of the payload => 0xE503", () => {
    const { env } = runCapstoneEnvelope();
    const bad = new Uint8Array(env.raw);
    bad[64] ^= 0x01;
    expect(wafer.verify(bad)).toBe(REFUSED_WITNESS_INVALID);
  });

  test("capstone with a failed phase is refused 0xE508 naming the phase; envelope never verifies", () => {
    const h = "ab".repeat(32);
    const p = { ok: true, ctq_pass: true, receipt_hex: h };
    const { env, body } = callJson(OP.capstone, {
      define: p,
      measure: p,
      explore: { ...p, ok: false },
      develop: p,
      implement: p,
    });
    expectRefused(env.status, REFUSED_EXECUTION);
    expect(body).not.toBeNull();
    expect(at(body, "ok")).toBe(false);
    expect(at(body, "error")).toBe("phase explore: ok is not true");
    expect(wafer.verify(env.raw)).toBe(REFUSED_WITNESS_INVALID);
  });

  test("real subprocess CLI verify: ALIVE exit 0 on the receipt, REFUSED exit 2 on a bit flip", () => {
    const { env } = runCapstoneEnvelope();
    const good = join(tmp, "capstone.fmam");
    const flipped = join(tmp, "capstone-flipped.fmam");
    writeFileSync(good, env.raw);
    const bad = new Uint8Array(env.raw);
    bad[0x10] ^= 0x01;
    writeFileSync(flipped, bad);

    const ok = spawnSync(process.execPath, [CLI_PATH, "verify", good], { encoding: "utf8" });
    expect(ok.status).toBe(0);
    expect(ok.stdout.trim()).toBe("ALIVE");

    const ref = spawnSync(process.execPath, [CLI_PATH, "verify", flipped], { encoding: "utf8" });
    expect(ref.status).toBe(2);
    const refLines = ref.stdout.trim().split(/\r?\n/);
    expect(refLines[0]).toBe("REFUSED:0xE503");
    expect(refLines[1]).toBe("REFUSED_NAME:RefusedWitnessInvalid");
  });

  test("real subprocess MCP fmam_verify_hex: ALIVE on the receipt, REFUSED on a bit flip", async () => {
    const { env } = runCapstoneEnvelope();
    const mcp = spawn(process.execPath, [MCP_PATH], { stdio: ["pipe", "pipe", "inherit"] });
    const rl = createInterface({ input: mcp.stdout, crlfDelay: Infinity });
    const queue: Json[] = [];
    const waiters: Array<(m: Json) => void> = [];
    rl.on("line", (line: string) => {
      const msg = JSON.parse(line) as Json;
      const w = waiters.shift();
      if (w) w(msg);
      else queue.push(msg);
    });
    let nextId = 1;
    const rpc = (method: string, params: Json): Promise<Json> =>
      new Promise((resolve) => {
        const q = queue.shift();
        if (q) resolve(q);
        else waiters.push(resolve);
        mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params })}\n`);
      });
    const verifyHex = async (bytes: Uint8Array) => {
      const res = (await rpc("tools/call", {
        name: "fmam_verify_hex",
        arguments: { hex: hex(bytes) },
      })) as { result: { content: Array<{ text: string }> } };
      return JSON.parse(res.result.content[0].text) as Json;
    };
    try {
      await rpc("initialize", {
        protocolVersion: "2024-11-05",
        clientInfo: { name: "d19", version: "26.11.26" },
        capabilities: {},
      });
      mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      expect((await verifyHex(env.raw)).standing).toBe("ALIVE");
      const bad = new Uint8Array(env.raw);
      bad[0x10] ^= 0x01;
      expect((await verifyHex(bad)).standing).toBe("REFUSED");
    } finally {
      const closed = new Promise<void>((resolve) => mcp.on("close", () => resolve()));
      mcp.stdin.end();
      await closed;
    }
  });
});

// ------------------------------------------------------------------ anti-vacuity: invalid input

describe("invalid input is a typed 0xE5xx refusal, never OK", () => {
  test("singular regression (all x identical) is Refused 0xE508 (constant predictor vs intercept)", () => {
    const { env, body } = callJson(OP.ols, { x: [3, 3, 3, 3, 3], y: [1, 2, 3, 4, 5] });
    expectRefused(env.status, REFUSED_EXECUTION);
    expect(at(body, "error")).toBe("constant predictor column collinear with intercept");
  });

  test("AHP 0x0423 with CR >= 0.10 is refused 0xE508 naming the inconsistency", () => {
    const { env, body } = callJson(OP.ahp, {
      matrix: [
        [1, 9, 1 / 9],
        [1 / 9, 1, 9],
        [9, 1 / 9, 1],
      ],
    });
    expectRefused(env.status, REFUSED_EXECUTION);
    expect(at(body, "ok")).toBe(false);
    expect(at(body, "error") as string).toContain("AHP inconsistent (matrix): CR=");
  });

  test("AHP 0x0423 consistent matrix is OK with cr ~ 0, lambda_max 3, weights[0] = 4/7 (positive control)", () => {
    const { body } = okBody(OP.ahp, {
      matrix: [
        [1, 2, 4],
        [1 / 2, 1, 2],
        [1 / 4, 1 / 2, 1],
      ],
    });
    expect(numAt(body, "cr")).toBeLessThan(0.1);
    expect(Math.abs(numAt(body, "cr"))).toBeLessThan(1e-6);
    expect(Math.abs(numAt(body, "lambda_max") - 3)).toBeLessThan(1e-6);
    expect(Math.abs(numAt(body, "weights", 0) - 4 / 7)).toBeLessThan(1e-6);
  });

  test("mixture 0x0437 fit with components not summing to 1 is Refused 0xE508", () => {
    const { env, body } = callJson(OP.mixture, {
      action: "fit",
      model: "linear",
      x: [
        [0.5, 0.4],
        [0.2, 0.8],
        [0.7, 0.3],
      ],
      y: [1, 2, 3],
    });
    expectRefused(env.status, REFUSED_EXECUTION);
    expect(at(body, "error")).toBe("mixture components must be nonnegative and sum to 1 (tol 1e-9)");
  });

  test("mixture 0x0437 without 'action' is BadInput 0xE502 with an empty payload", () => {
    const env = wafer.call(OP.mixture, JSON.stringify({ components: ["a", "b", "c"], proportions: [0.5, 0.3, 0.1] }));
    expectRefused(env.status, REFUSED_BAD_ENVELOPE);
    expect(env.payload.length).toBe(0);
  });

  test("malformed JSON to a DFLSS op is 0xE502 with an empty payload", () => {
    const env = wafer.call(OP.ols, "{not json");
    expect(env.status).toBe(REFUSED_BAD_ENVELOPE);
    expect(env.payload.length).toBe(0);
  });
});
