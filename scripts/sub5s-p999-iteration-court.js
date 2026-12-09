#!/usr/bin/env node
/**
 * sub5s-p999-iteration-court.js
 * Plain ESM JavaScript (zero TypeScript syntax) 100-agent, 4-wave POWL barrier
 * orchestrator enforcing p99.9 <= 5,000 ms (0xE532 / GATE_P999_EXCEEDED) on macOS
 * Darwin arm64 using isolated APFS copy-on-write sandboxes (`cp -cR`).
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

export const MAX_CONCURRENCY = 8;
export const P999_BUDGET_MS = 5_000.0;
export const REFUSAL_CODE = "0xE532";
export const REFUSAL_NAME = "GATE_P999_EXCEEDED";
export const DEFAULT_OUT_DIR = "/tmp/sub5s-court/zcode-cli";

export const BACKOFF_POLICY = {
  initialDelayMs: 500,
  factor: 2,
  maxDelayMs: 32_000,
  maxRetries: 6,
  retryStatusCodes: [429, 502, 503],
};

function makeRangeIds(prefix, start, end) {
  const out = [];
  for (let i = start; i <= end; i += 1) {
    out.push(`${prefix}${String(i).padStart(2, "0")}`);
  }
  return out;
}

const WAVE1_IDS = makeRangeIds("F", 1, 40);
const WAVE2_IDS = makeRangeIds("S", 1, 20);
const WAVE3_IDS = makeRangeIds("E", 1, 20);
const WAVE4_IDS = makeRangeIds("C", 1, 20);

function wave1Cohort(idx) {
  if (idx <= 5) return "critical-path-dag";
  if (idx <= 10) return "cache-fingerprint-invalidation";
  if (idx <= 15) return "bundler-tsc-monomorphization-tax";
  if (idx <= 20) return "external-binary-ffi-drag";
  if (idx <= 25) return "linker-and-test-binary-explosion";
  if (idx <= 30) return "feature-and-profile-unification";
  if (idx <= 35) return "ontology-beam-wasm-cold-boot";
  return "test-runtime-and-io-stallers";
}

function wave2Role(idx) {
  if (idx <= 10) return "forensic-journal-auditor";
  if (idx <= 15) return "worst-case-perturbation-designer";
  return "build-physics-lock-synthesizer";
}

function wave3Role(idx) {
  if (idx <= 3) return "toolchain-profile-physics";
  if (idx <= 6) return "test-binary-consolidation";
  if (idx <= 9) return "frozen-dylib-and-cache-seams";
  if (idx <= 12) return "proc-macro-and-codegen-trim";
  if (idx <= 15) return "feature-and-graph-decoupling";
  if (idx <= 18) return "persistent-beam-wasm-runner";
  return "fail-closed-justfile-watchdog";
}

function wave4Role(idx) {
  if (idx <= 4) return "leaf-kernel-perturbations-250";
  if (idx <= 8) return "shared-abi-perturbations-250";
  if (idx <= 12) return "ontology-projector-perturbations-250";
  if (idx <= 16) return "mode-switch-perturbations-250";
  if (idx <= 18) return "non-vacuity-zero-mock-audit";
  if (idx === 19) return "order-statistics-p999-court";
  return "constitutional-seal-and-receipt";
}

export function buildWorkflowDag() {
  const lanes = [];

  for (let i = 1; i <= 40; i += 1) {
    lanes.push({
      id: `F${String(i).padStart(2, "0")}`,
      wave: 1,
      barrier: "BARRIER_0_TO_1",
      mode: "read-only",
      cohort: wave1Cohort(i),
      dependsOn: [],
    });
  }

  for (let i = 1; i <= 20; i += 1) {
    const fLeft = `F${String(i * 2 - 1).padStart(2, "0")}`;
    const fRight = `F${String(i * 2).padStart(2, "0")}`;
    lanes.push({
      id: `S${String(i).padStart(2, "0")}`,
      wave: 2,
      barrier: "BARRIER_1_TO_2",
      mode: "read-only",
      cohort: wave2Role(i),
      dependsOn: i <= 15 ? [fLeft, fRight] : [...WAVE1_IDS],
    });
  }

  for (let i = 1; i <= 20; i += 1) {
    lanes.push({
      id: `E${String(i).padStart(2, "0")}`,
      wave: 3,
      barrier: "BARRIER_2_TO_3",
      mode: "author",
      cohort: wave3Role(i),
      dependsOn: [...WAVE2_IDS],
    });
  }

  for (let i = 1; i <= 20; i += 1) {
    const deps = i === 19
      ? WAVE4_IDS.slice(0, 18)
      : i === 20
        ? ["C19"]
        : [...WAVE3_IDS];
    lanes.push({
      id: `C${String(i).padStart(2, "0")}`,
      wave: 4,
      barrier: "BARRIER_3_TO_SEAL",
      mode: i <= 16 ? "cow-sandbox-perturb" : "court-verifier",
      cohort: wave4Role(i),
      dependsOn: deps,
    });
  }

  return lanes;
}

export function verifyTopology(lanes = buildWorkflowDag()) {
  if (lanes.length !== 100) {
    throw new Error(`Expected 100 lanes, got ${lanes.length}`);
  }
  const byWave = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const ids = new Set();
  for (const lane of lanes) {
    if (ids.has(lane.id)) throw new Error(`Duplicate lane id: ${lane.id}`);
    ids.add(lane.id);
    byWave[lane.wave] = (byWave[lane.wave] || 0) + 1;
  }
  if (byWave[1] !== 40 || byWave[2] !== 20 || byWave[3] !== 20 || byWave[4] !== 20) {
    throw new Error(`Invalid wave distribution: ${JSON.stringify(byWave)}`);
  }

  // Topological cycle check via Kahn's algorithm
  const laneMap = new Map(lanes.map((l) => [l.id, l]));
  const inDegree = new Map(lanes.map((l) => [l.id, l.dependsOn.length]));
  const dependents = new Map(lanes.map((l) => [l.id, []]));
  for (const lane of lanes) {
    for (const dep of lane.dependsOn) {
      if (!laneMap.has(dep)) throw new Error(`Unknown dependency ${dep} on ${lane.id}`);
      dependents.get(dep).push(lane.id);
    }
  }
  const queue = lanes.filter((l) => inDegree.get(l.id) === 0).map((l) => l.id);
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift();
    visited += 1;
    for (const nxt of dependents.get(cur)) {
      inDegree.set(nxt, inDegree.get(nxt) - 1);
      if (inDegree.get(nxt) === 0) queue.push(nxt);
    }
  }
  if (visited !== 100) {
    throw new Error(`Cycle detected in workflow DAG: visited=${visited}`);
  }

  return {
    ok: true,
    totalLanes: lanes.length,
    waves: byWave,
    maxConcurrency: MAX_CONCURRENCY,
    budgetMs: P999_BUDGET_MS,
    refusalCode: `${REFUSAL_CODE} / ${REFUSAL_NAME}`,
    cowCloneStrategy: "cp -cR",
    backoffPolicy: BACKOFF_POLICY,
  };
}

/** Safe bounded directory removal (never invokes rm -rf). */
export function boundedCleanDir(targetDir, allowedRoot) {
  const absTarget = resolve(targetDir);
  const absAllowed = resolve(allowedRoot);
  if (!absTarget.startsWith(absAllowed + "/") && absTarget !== absAllowed) {
    throw new Error(`Refusing cleanup outside allowed root ${absAllowed}: ${absTarget}`);
  }
  if (!existsSync(absTarget)) return;
  for (const entry of readdirSync(absTarget)) {
    const full = join(absTarget, entry);
    const st = lstatSync(full);
    if (st.isDirectory() && !st.isSymbolicLink()) {
      boundedCleanDir(full, absAllowed);
      rmdirSync(full);
    } else {
      unlinkSync(full);
    }
  }
}

export async function runWith429Backoff(fn, label) {
  let delayMs = BACKOFF_POLICY.initialDelayMs;
  for (let attempt = 0; attempt <= BACKOFF_POLICY.maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      const isRetryable =
        msg.includes("429") ||
        msg.includes("1302") ||
        msg.includes("rate limit") ||
        msg.includes("503");
      if (!isRetryable || attempt === BACKOFF_POLICY.maxRetries) throw err;
      await new Promise((r) => setTimeout(r, delayMs));
      delayMs = Math.min(delayMs * BACKOFF_POLICY.factor, BACKOFF_POLICY.maxDelayMs);
      if (label) {
        process.stderr.write(`[backoff:${label}] retry=${attempt + 1} wait=${delayMs}ms\n`);
      }
    }
  }
  throw new Error(`Exhausted retries for ${label}`);
}

export async function runBatched(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function laneLoop() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) return;
      const item = items[idx];
      results[idx] = await runWith429Backoff(() => workerFn(item, idx), item.id || String(idx));
    }
  }
  const poolSize = Math.min(concurrency, Math.max(1, items.length));
  await Promise.all(Array.from({ length: poolSize }, () => laneLoop()));
  return results;
}

export function writeTopologyToml(outDir, lanes) {
  mkdirSync(outDir, { recursive: true });
  const hash = createHash("sha256")
    .update(JSON.stringify(lanes))
    .digest("hex");
  const lines = [
    "# Auto-generated POWL 4-wave topology manifest for sub5s-p999-iteration-court",
    `schema = "zcode.sub5s-court.topology/1"`,
    `repo_root = "${REPO_ROOT}"`,
    `total_lanes = ${lanes.length}`,
    `max_concurrency = ${MAX_CONCURRENCY}`,
    `budget_ms = ${P999_BUDGET_MS}`,
    `refusal_code = "${REFUSAL_CODE}"`,
    `refusal_name = "${REFUSAL_NAME}"`,
    `cow_strategy = "cp -cR"`,
    `topology_sha256 = "${hash}"`,
    "",
    "[waves]",
    "wave_1_forensics = 40",
    "wave_2_skeptics = 20",
    "wave_3_engineers = 20",
    "wave_4_verification = 20",
    "",
    "[backoff]",
    `initial_delay_ms = ${BACKOFF_POLICY.initialDelayMs}`,
    `factor = ${BACKOFF_POLICY.factor}`,
    `max_delay_ms = ${BACKOFF_POLICY.maxDelayMs}`,
    `max_retries = ${BACKOFF_POLICY.maxRetries}`,
    "",
  ];
  for (const lane of lanes) {
    lines.push("[[lanes]]");
    lines.push(`id = "${lane.id}"`);
    lines.push(`wave = ${lane.wave}`);
    lines.push(`barrier = "${lane.barrier}"`);
    lines.push(`mode = "${lane.mode}"`);
    lines.push(`cohort = "${lane.cohort}"`);
    lines.push(`depends_on = [${lane.dependsOn.map((d) => `"${d}"`).join(", ")}]`);
    lines.push("");
  }
  const dest = join(outDir, "topology.toml");
  writeFileSync(dest, lines.join("\n"), "utf8");
  return dest;
}

function parseArgs(argv) {
  const out = {
    verifyTopology: argv.includes("--verify-topology"),
    outDir: DEFAULT_OUT_DIR,
    runCourt: argv.includes("--run-court"),
    samples: 1000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out-dir" && argv[i + 1]) {
      out.outDir = resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === "--samples" && argv[i + 1]) {
      out.samples = Number(argv[i + 1]);
      i += 1;
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const lanes = buildWorkflowDag();
  const report = verifyTopology(lanes);
  const topoPath = writeTopologyToml(args.outDir, lanes);

  if (args.verifyTopology && !args.runCourt) {
    process.stdout.write(
      `PASS: verified 100-agent 4-wave POWL topology (${JSON.stringify(report)}) -> ${topoPath}\n`
    );
    return;
  }

  if (args.runCourt) {
    const courtScript = join(REPO_ROOT, "scripts", "p999_build_court.py");
    if (!existsSync(courtScript)) {
      throw new Error(`Missing court script: ${courtScript}`);
    }
    const res = spawnSync(
      "python3",
      [
        courtScript,
        "court",
        "--samples",
        String(args.samples),
        "--lanes",
        String(MAX_CONCURRENCY),
        "--budget-ms",
        String(P999_BUDGET_MS),
        "--sandbox-root",
        join(args.outDir, "cow-lanes"),
        "--receipt",
        join(REPO_ROOT, "docs", "p999-iteration-receipt.toml"),
      ],
      { stdio: "inherit", cwd: REPO_ROOT }
    );
    process.exit(res.status ?? 1);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    process.stderr.write(`ERROR: ${err && err.stack ? err.stack : String(err)}\n`);
    process.exit(1);
  });
}
