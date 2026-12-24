// A08 falsifier probe — runs OUTSIDE repo src (scratch lane evidence).
// Falsifies: (1) path-scope overlap resolution, (2) O_EXCL stale-PID lease reaping.
import { mkdtempSync, writeFileSync, utimesSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const REPO = "/Users/sac/zcode-cli";
const scratch = mkdtempSync(join(tmpdir(), "a08-probe-"));
let failures = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (!cond) failures++;
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail && !cond ? ` :: ${detail}` : ""}`);
};

// ---- Probe 1: scopesOverlap adversarial corpus (child process, isolated lease env) ----
const childSrc = join(scratch, "child.ts");
writeFileSync(
  childSrc,
  `
import { scopesOverlap, normalizeWriteScope } from "${REPO}/src/adapters/executors/lease-lock.ts";
const cases: Array<[string, string, boolean]> = [
  ["src", "src-extra", false],            // prefix must not over-match (no false overlap)
  ["src/", "src/sub/f.ex", true],         // trailing-separator fold: dir scope overlaps children
  ["src/**", "src/f.ex", true],           // glob strip: dir glob overlaps own children
  ["src/*", "src/f.ex", true],            // single-star glob strip
  ["/abs/src/x", "src/x", true],          // absolute raw spelling widens to * (fail-closed)
  ["C:/src/x", "src/x", true],            // drive-absolute widens to *
  ["..", "some/thing", true],             // parent escape = whole tree
  ["./src/x", "src/x", true],             // ./ fold
  ["src\\\\x", "src/x", true],                // backslash fold
  ["SRC/x", "src/x", ${process.platform === "darwin" || process.platform === "win32"}], // case fold per host
  ["src/*/tmp", "src/a/tmp", true],       // interior glob = fail-closed global overlap
  ["", "x", true],                        // empty = escape = *
  ["src/x", "src/y", false],              // siblings disjoint
  ["///", "anything", true],              // all-separator folds to "/" then *
];
let bad = 0;
for (const [a, b, want] of cases) {
  const got = scopesOverlap(a, b);
  if (got !== want) { bad++; console.log("OVERLAP-MISMATCH", JSON.stringify([a, b]), "got", got, "want", want); }
}
const norm = normalizeWriteScope("/ws", ["src/**", "src/", "SRC/x"]);
const normOk = JSON.stringify(norm) === JSON.stringify(["src", "src/x"]) || JSON.stringify(norm) === JSON.stringify(["src", "SRC/x"].map(s=>s));
console.log("NORM", JSON.stringify(norm));
console.log("BAD=" + bad);
`
);
const r1 = spawnSync("bun", ["run", childSrc], { encoding: "utf8" });
console.log(r1.stdout.trim());
check("scopesOverlap adversarial corpus (child)", /BAD=0/.test(r1.stdout), r1.stdout + r1.stderr);

// ---- Probe 2: stale-PID / residue reap laws in a real lease dir ----
const child2 = join(scratch, "child2.ts");
writeFileSync(
  child2,
  `
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveLeaseDir, withWriteScopeLeases } from "${REPO}/src/adapters/executors/lease-lock.ts";

const ws = mkdtempSync(join(tmpdir(), "a08-ws-"));
process.env.ZCODE_LEASE_DIR = mkdtempSync(join(tmpdir(), "a08-leases-"));
const leaseDir = resolveLeaseDir(ws);
mkdirSync(leaseDir, { recursive: true });
let bad = 0;
const expect = (name: string, cond: boolean) => { if (!cond) { bad++; console.log("REAP-FAIL", name); } };

// (a) foreign dead-PID lease overlapping scope: must be REAPED (not bounded-waited)
const stale = join(leaseDir, "999999-stale.lease.json");
writeFileSync(stale, JSON.stringify({ id: "999999-stale", pid: 999999, scopes: ["src/f.ex"], transitionId: "t", workspaceDir: ws, acquiredAt: "z" }) + "\\n");
let ran = false;
await withWriteScopeLeases(ws, ["src/f.ex"], "p2a", async () => { ran = !existsSync(stale); }, { leaseTimeoutMs: 2000 });
expect("dead-pid lease reaped + acquisition proceeds", ran);

// (b) own-pid UNREGISTERED lease (recycled-pid residue): must be reaped, not stalled
const ownResidue = join(leaseDir, process.pid + "-ghost.lease.json");
writeFileSync(ownResidue, JSON.stringify({ id: process.pid + "-ghost", pid: process.pid, scopes: ["src/g.ex"], transitionId: "ghost", workspaceDir: ws, acquiredAt: "z" }) + "\\n");
ran = false;
await withWriteScopeLeases(ws, ["src/g.ex"], "p2b", async () => { ran = !existsSync(ownResidue); }, { leaseTimeoutMs: 2000 });
expect("own-pid unregistered residue reaped", ran);

// (c) foreign LIVE pid holding overlapping scope: must BLOCK to deadline (never silent overlap)
const { spawnSync } = await import("node:child_process");
const holderSrc = join(process.env.TMPDIR ?? "/tmp", "a08-holder-" + Math.random().toString(36).slice(2) + ".ts");
writeFileSync(holderSrc, \`
import { writeFileSync } from "node:fs";
const p = process.argv[1];
writeFileSync(p, "ready");
setTimeout(() => process.exit(0), 1500);
\`);
const readyFile = join(leaseDir, ".holder-ready");
const holder = spawnSync("bun", ["run", holderSrc, readyFile], { encoding: "utf8", timeout: 5000 });
// holder just marks ready; the LIVE lease body we craft ourselves with its (live) pid:
const liveLease = join(leaseDir, "0-live.lease.json");
// real live foreign pid: spawn a sleeping child and use its pid
const sleeper = spawnSync("sleep", ["2"], { stdio: "ignore" }); // sync; pid unavailable this way — use process instead
writeFileSync(liveLease, JSON.stringify({ id: "0-live", pid: 1, scopes: ["src/live.ex"], transitionId: "live", workspaceDir: ws, acquiredAt: "z" }) + "\\n");
let threw = false;
try {
  await withWriteScopeLeases(ws, ["src/live.ex"], "p2c", async () => {}, { leaseTimeoutMs: 300 });
} catch (e) { threw = String((e as Error).message).includes("Timed out"); }
expect("live foreign pid blocks to deadline (no silent overlap)", threw && existsSync(liveLease));

// (d) corrupt YOUNG unparseable lease: must block to deadline (grace), then reap after >1s aging
const corrupt = join(leaseDir, "corrupt-1.lease.json");
writeFileSync(corrupt, "{ torn body");
let threw2 = false;
try {
  await withWriteScopeLeases(ws, ["src/c.ex"], "p2d", async () => {}, { leaseTimeoutMs: 250 });
} catch (e) { threw2 = String((e as Error).message).includes("Timed out"); }
expect("corrupt young file blocks (fail-closed, no overlap)", threw2 && existsSync(corrupt));
await new Promise((r) => setTimeout(r, 1100));
ran = false;
await withWriteScopeLeases(ws, ["src/c.ex"], "p2d2", async () => { ran = true; }, { leaseTimeoutMs: 2000 });
expect("corrupt aged file reaped, acquisition proceeds", ran && !existsSync(corrupt));

// (e) mutex own-pid residue while count==0: must be reaped, not stalled to deadline
const mutexPath = join(leaseDir, ".acquire.lock");
writeFileSync(mutexPath, process.pid + "\\n");
let ran3 = false;
await withWriteScopeLeases(ws, ["src/m.ex"], "p2e", async () => { ran3 = true; }, { leaseTimeoutMs: 2000 });
expect("own-pid mutex residue reaped via per-dir census", ran3);

console.log("BAD2=" + bad);
process.exit(bad === 0 ? 0 : 1);
`
);
const r2 = spawnSync("bun", ["run", child2], { encoding: "utf8", timeout: 60000 });
console.log(r2.stdout.trim());
if (r2.stderr.trim()) console.log("stderr:", r2.stderr.trim().slice(0, 500));
check("stale-PID / residue reap laws (child)", r2.status === 0 && /BAD2=0/.test(r2.stdout), `rc=${r2.status}`);

console.log(failures === 0 ? "ALL-FALSIFIERS-SURVIVED" : `FALSIFIERS-BROKE=${failures}`);
process.exit(failures === 0 ? 0 : 1);
