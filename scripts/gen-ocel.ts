// Runs `ggen sync run` over ontology/zcode-loop.ttl with the four extended packs and relocates the
// pack outputs to src/generated/. Relocation is a byte copy: generated files are never edited.
//   bun scripts/gen-ocel.ts            regenerate src/generated/
//   bun scripts/gen-ocel.ts --check    regenerate into a scratch dir and fail if src/generated differs
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// ZCODE_PACK_ROOT is a packs/ directory holding the four packs (default: main checkout).
// ZCODE_PACK_ROOT_<KEY> (PI, ST, ES, SHACL) overrides one pack's parent packs/ dir, e.g. /Users/sac/wt/<branch>/packs.
export const DEFAULT_PACK_ROOT = "/Users/sac/ggen-marketplace/packs";
export function packDir(name: string, key: string, env: Record<string, string | undefined> = process.env): string {
  return `${env[`ZCODE_PACK_ROOT_${key}`] ?? env.ZCODE_PACK_ROOT ?? DEFAULT_PACK_ROOT}/${name}`;
}

// The pack's zod target is deliberately not relocated: nothing imports it and zod is not a dependency
// (ZOCEL-006); schemas.json is the validator the tests exercise.
// pack output (relative to the ggen project) -> committed path (relative to src/generated)
export const RELOCATION: Record<string, string> = {
  "src/pi_ocel_tap/ts/tap.ts": "ocel.ts",
  "src/st_fsm/fsm.ts": "loop.ts",
  "src/es/chain.ts": "receipt.ts",
  "schemas/shacl_projection.schema.json": "schemas.json",
  "src/pi_ocel_tap/py/tap.py": "py/ocel.py",
  "src/st_fsm/fsm.py": "py/loop.py",
  "src/es/chain.py": "py/receipt.py"
};

export function ggenToml(ontologyFile: string, env: Record<string, string | undefined> = process.env): string {
  return `[project]
name = "zcode-ocel-consumer"

[ontology]
source = "${ontologyFile}"

[packs]
"process-intelligence-pack" = { path = "${packDir("process-intelligence-pack", "PI", env)}" }
"state-transition-pack" = { path = "${packDir("state-transition-pack", "ST", env)}" }
"evidence-standing-pack" = { path = "${packDir("evidence-standing-pack", "ES", env)}" }
"shacl-projection-pack" = { path = "${packDir("shacl-projection-pack", "SHACL", env)}" }

[templates]
dir = "templates"
`;
}

let cachedSkipEaAdmission: boolean | null = null;

// ggen shells out to rustc during sync (FM-CHAIN-018): a shell whose PATH lacks
// ~/.cargo/bin makes every sync run fail, and a bare PATH may lack the ggen
// binary itself (~/.local/bin). Augment the child PATH fail-closed — never mask,
// only extend; PATH segments that already resolve both tools pass through.
let cachedSpawnEnv: NodeJS.ProcessEnv | null = null;
function spawnEnv(): NodeJS.ProcessEnv {
  if (cachedSpawnEnv !== null) return cachedSpawnEnv;
  const segments = (process.env.PATH ?? "").split(":");
  const missing = (tool: string): boolean => !segments.some((seg) => existsSync(join(seg, tool)));
  const home = process.env.HOME ?? "";
  const prepends = [["ggen", join(home, ".local", "bin")], ["rustc", join(home, ".cargo", "bin")] as const]
    .filter(([tool, dir]) => missing(tool) && existsSync(join(dir, tool)))
    .map(([, dir]) => dir);
  if (prepends.length === 0) return (cachedSpawnEnv = process.env);
  return (cachedSpawnEnv = { ...process.env, PATH: `${prepends.join(":")}:${process.env.PATH ?? ""}` });
}

function supportsSkipEaAdmission(): boolean {
  if (cachedSkipEaAdmission !== null) return cachedSkipEaAdmission;
  const help = spawnSync("ggen", ["sync", "run", "--help"], { encoding: "utf8", env: spawnEnv() });
  cachedSkipEaAdmission = `${help.stdout ?? ""}\n${help.stderr ?? ""}`.includes("--skip-ea-admission");
  return cachedSkipEaAdmission;
}

// Fail-closed spawn verdict: spawnSync leaves status/signal/stdout/stderr null in
// distinct failure modes (spawn error, signal kill, timeout). Surface the real
// channel — never a TypeError from slicing null.
function spawnVerdict(run: ReturnType<typeof spawnSync>): { code: number | string; tail: string } {
  if (run.error) return { code: `spawn-error: ${run.error.message}`, tail: "" };
  const out = `${run.stderr ?? ""}${run.stdout ?? ""}`.slice(-2000);
  if (run.signal !== null) return { code: `signal:${run.signal}`, tail: out };
  return { code: run.status ?? "unknown-null-status", tail: out };
}

export function generateInto(work: string, ontologyPath = join(root, "ontology", "zcode-loop.ttl")): void {
  mkdirSync(join(work, "templates"), { recursive: true });
  cpSync(ontologyPath, join(work, "zcode-loop.ttl"));
  writeFileSync(join(work, "ggen.toml"), ggenToml("zcode-loop.ttl"));
  const args = supportsSkipEaAdmission() ? ["sync", "run", "--skip-ea-admission"] : ["sync", "run"];
  const run = spawnSync("ggen", args, { cwd: work, encoding: "utf8", env: spawnEnv() });
  if (run.status !== 0 || run.error || run.signal != null) {
    const { code, tail } = spawnVerdict(run);
    throw new Error(`ggen sync run failed (${code}): ${tail}`);
  }
}

/** Pack-demo alphabet that must never land in consumer EVENT_TYPES / SOURCES / RULES. */
export const PACK_DEMO_ALPHABET = {
  sources: ["order_hook"] as const,
  events: ["place_order", "ship_order"] as const,
  objects: ["order", "item"] as const
};

/** Refuse process-intelligence-pack demo leakage into relocated generated artifacts. */
export function assertNoPackDemoAlphabet(dest: string): void {
  const ocel = join(dest, "ocel.ts");
  if (!existsSync(ocel)) return;
  const text = readFileSync(ocel, "utf8");
  const hits: string[] = [];
  for (const id of [...PACK_DEMO_ALPHABET.sources, ...PACK_DEMO_ALPHABET.events, ...PACK_DEMO_ALPHABET.objects]) {
    // Match quoted registry ids only (avoid false positives in comments).
    if (new RegExp(`"${id}"`).test(text)) hits.push(id);
  }
  if (hits.length) {
    throw new Error(
      `pack demo alphabet polluted generated OCEL (${hits.join(", ")}); ` +
        `quarantine lives in process-intelligence-pack/examples/order-hook.ttl — not ontology.ttl`
    );
  }
}

/**
 * Write-if-changed BLAKE3/SHA-256 byte guard: compares content digest and exact bytes
 * before writing so unchanged projections never touch destination inodes or mtimes.
 * Returns true if destination was created or updated, false if preserved untouched.
 */
export function copyIfChanged(srcPath: string, destPath: string): boolean {
  const nextBytes = readFileSync(srcPath);
  if (existsSync(destPath)) {
    const prevBytes = readFileSync(destPath);
    if (prevBytes.length === nextBytes.length) {
      const prevHash = createHash("sha256").update(prevBytes).digest();
      const nextHash = createHash("sha256").update(nextBytes).digest();
      if (Buffer.compare(prevHash, nextHash) === 0 && Buffer.compare(prevBytes, nextBytes) === 0) {
        return false;
      }
    }
  }
  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, nextBytes);
  return true;
}

export interface RelocateStats {
  files: string[];
  updated: string[];
  skipped: string[];
}

export function relocateWithStats(work: string, dest: string): RelocateStats {
  const files: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];
  for (const [from, to] of Object.entries(RELOCATION)) {
    const src = join(work, from);
    if (!existsSync(src)) throw new Error(`pack output missing: ${from}`);
    const destFile = join(dest, to);
    const changed = copyIfChanged(src, destFile);
    files.push(to);
    (changed ? updated : skipped).push(to);
  }
  assertNoPackDemoAlphabet(dest);
  return { files, updated, skipped };
}

export function relocate(work: string, dest: string): string[] {
  return relocateWithStats(work, dest).files;
}

function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? listFiles(p, base) : [p.slice(base.length + 1)];
  }).sort();
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const work = mkdtempSync(join(tmpdir(), "zcode-ocel-gen-"));
  try {
    generateInto(work);
    if (!check) {
      const written = relocate(work, join(root, "src", "generated"));
      console.log("wrote src/generated/: " + written.join(", "));
    } else {
      const scratch = join(work, "relocated");
      relocate(work, scratch);
      const dest = join(root, "src", "generated");
      const diffs = listFiles(scratch).filter((f) => !existsSync(join(dest, f)) || readFileSync(join(dest, f), "utf8") !== readFileSync(join(scratch, f), "utf8"));
      if (diffs.length) { console.error("STALE src/generated: " + diffs.join(", ")); process.exit(2); }
      console.log("src/generated matches a fresh ggen sync run");
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
