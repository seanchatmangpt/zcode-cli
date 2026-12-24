/**
 * Path-scope + cross-process filesystem write lease manager for single-checkout
 * concurrent agent execution (`~/.zcode/leases/<repoHash>/`, never inside repo).
 */

import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";

export interface WriteLeaseRecord {
  id: string;
  pid: number;
  scopes: string[];
  transitionId: string;
  workspaceDir: string;
  acquiredAt: string;
}

export interface WriteLeaseOptions {
  leaseTimeoutMs?: number;
  crossProcess?: boolean;
}

interface ActiveLease {
  id: string;
  scopes: string[];
}

interface WorkspaceLeaseState {
  active: Map<string, ActiveLease>;
  waiters: Array<() => void>;
}

const workspaceStates = new Map<string, WorkspaceLeaseState>();

// Exact in-process holder census for the per-leaseDir acquisition mutex, keyed
// BY LEASE DIR. The event loop is single-threaded and the critical section
// (publish → release) contains no await, so count(dir) is 0 precisely when no
// lane in this process holds THAT dir's mutex — the pivot that distinguishes a
// live same-process holder from a recycled-pid residue in the reap law below.
// A global count would be wrong in both directions across dirs: a lane holding
// dir D1's mutex would mask a genuinely stale own-pid mutex on D2 (never
// reaped — every D2 acquisition stalls to deadline whenever any other dir is
// held), the exact recycled-pid hazard this census exists to reap.
const heldDirMutexCounts = new Map<string, number>();

// Case-insensitive default filesystems (darwin APFS, win32 NTFS): "Src/x" and
// "src/x" alias the same physical file, so case-sensitive scope comparison is
// fail-open overlap resolution. Fold once at normalization (canonical form
// stored in lease records, consistent across processes on the same host) and
// again at comparison (defense for direct callers of scopesOverlap).
const CASE_FOLD = process.platform === "darwin" || process.platform === "win32";

function getWorkspaceState(wsRoot: string): WorkspaceLeaseState {
  let state = workspaceStates.get(wsRoot);
  if (!state) {
    state = { active: new Map(), waiters: [] };
    workspaceStates.set(wsRoot, state);
  }
  return state;
}

function wakeWaiters(state: WorkspaceLeaseState): void {
  const waiters = state.waiters.splice(0, state.waiters.length);
  for (const w of waiters) w();
}

function normalizeSingleScope(wsRoot: string, rawScope: string): string {
  let cleaned = rawScope.trim().replaceAll("\\", "/");
  cleaned = cleaned.replace(/\/\*\*$/u, "").replace(/\/\*$/u, "").replace(/\/+$/u, "");
  if (!cleaned || cleaned === "." || cleaned === "*" || cleaned === "**") {
    return "*";
  }

  const candidateAbs = isAbsolute(cleaned) ? resolve(cleaned) : resolve(wsRoot, cleaned);
  // Physical-path fold, mirroring workspaceKey's root law at scope level: a
  // symlink alias inside the tree ("link/f.ex" vs "real/f.ex") is ONE physical
  // file, but literal string normalization reads the two spellings as disjoint
  // scopes — fail-open overlap. realpath folds the full path when the leaf
  // exists, else the longest existing prefix (dir symlink + planned new file,
  // the common lane-map shape), else the literal spelling (nothing exists yet:
  // no alias to fold). A fold that escapes the workspace falls through to the
  // escape law below, which widens to `*` — fail-closed, same as a raw
  // absolute escape.
  let physical = candidateAbs;
  try {
    physical = realpathSync(candidateAbs);
  } catch {
    // Longest-existing-ancestor fold: walk up until realpath succeeds, then
    // append the missing remainder. The leaf may be a planned file several
    // missing directories deep under a symlinked existing ancestor
    // ("link/deep/f.ex" with only "link" present): stopping at the immediate
    // dirname under-folded those to the literal spelling, and two spellings of
    // the same future physical file then read as disjoint — fail-open overlap,
    // the same hazard class as the symlink-leaf fold above. No component
    // exists at all (walk reaches the fs root, dirname("/") === "/") keeps the
    // literal spelling — no alias to fold. A symlink cycle fails every probe
    // identically (ELOOP) → literal, and the walk terminates at the root.
    const missing: string[] = [];
    let probe = candidateAbs;
    let folded: string | null = null;
    while (true) {
      try {
        folded = realpathSync(probe);
        break;
      } catch {
        const parent = dirname(probe);
        if (parent === probe) break;
        // A MISSING WORKSPACE ROOT ends the walk: ancestors ABOVE the root may
        // still realpath (every darwin /tmp-anchored path climbs to the /tmp ->
        // /private/tmp symlink), and folding the candidate through them lifts
        // it outside the literal base spelling — relative() then reads EVERY
        // scope as an escape and the escape law widens them all to `*`
        // (fail-closed but wholesale serialization of disjoint lanes on the
        // common fixture shape "lease dir created before workspace root").
        // Stopping here keeps candidate and base literal-to-literal, which the
        // normalizeWriteScope root law guarantees is self-consistent.
        if (probe === wsRoot) break;
        missing.unshift(basename(probe));
        probe = parent;
      }
    }
    if (folded) {
      physical = join(folded, ...missing);
    }
  }
  let rel = relative(wsRoot, physical).replaceAll("\\", "/");
  if (!rel || rel === "." || rel === "*") {
    return "*";
  }
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    return "*";
  }
  rel = posix.normalize(rel).replace(/^\.\//u, "").replace(/\/+$/u, "");
  if (rel.includes("*")) {
    // Interior glob (e.g. src/*/tmp): overlap resolution below is literal
    // prefix-only, so an unexpanded glob silently under-overlaps (fail-open).
    // Widen to the wildcard so unsupported glob shapes serialize instead.
    return "*";
  }
  if (CASE_FOLD) {
    rel = rel.toLowerCase();
  }
  return rel || "*";
}

export function normalizeWriteScope(workspaceDir: string, scopes?: readonly string[]): string[] {
  if (!scopes || scopes.length === 0) {
    return ["*"];
  }
  const wsRoot = resolve(workspaceDir);
  // Fold the rel base to the physical root (same law as workspaceKey): the
  // candidate fold inside normalizeSingleScope realpath-resolves through the
  // same ancestor components, so relative() must compare physical-to-physical.
  // Against the literal spelling, a symlink component in the root itself
  // (darwin /var/... vs /private/var/..., $TMPDIR) makes every EXISTING leaf
  // fold outside the literal base — the escape law then widens a concrete
  // scope to `*` — while the identical scope string stays concrete when the
  // leaf does not exist yet. Existence-dependent identity: disjoint lanes
  // serialize wholesale the moment their target directories are created, and
  // two processes holding different root spellings disagree on overlap.
  // Literal fallback is self-consistent: a missing root means the candidate
  // fold STOPS AT the root (normalizeSingleScope's walk refuses to fold through
  // ancestors above a missing root — on darwin those ancestors realpath through
  // /tmp -> /private/tmp and would lift every scope outside the literal base,
  // widening them all to `*`), so both sides of relative() stay literal under
  // either spelling of the root.
  let relBase = wsRoot;
  try {
    relBase = realpathSync(wsRoot);
  } catch {
    // root does not exist (or is unreachable) — literal-to-literal below
  }
  const deduped = new Set<string>();
  for (const raw of scopes) {
    deduped.add(normalizeSingleScope(relBase, raw));
  }
  if (deduped.size === 0 || deduped.has("*")) {
    return ["*"];
  }
  return [...deduped].sort();
}

export function scopesOverlap(a: string, b: string): boolean {
  if (CASE_FOLD) {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  // Direct callers (e.g. the wave dispatcher's CHIMNEY_LEASE_OVERLAP guard)
  // may pass raw glob-suffixed scopes that never went through
  // normalizeWriteScope: strip trailing `/**`/`/*` so a directory glob overlaps
  // its own children (`otp/lib/**` vs `otp/lib/f.ex` read as disjoint without
  // this — fail-open). An interior `*` left after the strip is an unresolvable
  // raw glob: fail closed to global overlap. Normalized scopes never contain
  // `*` except the `*` sentinel, so this is a no-op for internal callers.
  const stripGlob = (s: string): string => s.replace(/\/\*\*$/u, "").replace(/\/\*$/u, "");
  // Mirror normalizeSingleScope's escape rules so the raw-caller defense agrees
  // with runtime law: "" / "." / "/" / ".." / "../x" all denote (or escape to)
  // the whole tree and normalizeSingleScope maps each to the `*` sentinel, but
  // bare stripGlob left them as concrete zero-length or parent paths that
  // matched no prefix rule — a raw `/*` scope overlapped NOTHING (fail-open:
  // the guard admits a roster the lease layer would serialize). Backslash
  // separators and `./` segments fold too (`src\x` and `./src/x` alias `src/x`
  // on the same physical file).
  const foldRaw = (s: string): string => {
    // Trailing separators survive posix.normalize ("src/" stays "src/") and
    // defeat the prefix-containment rule below: "src/" vs "src/sub/f.ex" read
    // as disjoint — fail-open (a directory scope must overlap its children).
    // Strip them after normalize; an all-separator scope ("///") folds to "/"
    // then "*", mirroring normalizeSingleScope's escape law. Trim FIRST,
    // mirroring normalizeSingleScope's rawScope.trim(): without it a raw
    // "src/x " (or a whitespace-only scope) stays concrete and overlaps
    // NOTHING — fail-open: the raw-caller defense admits a roster the lease
    // layer would serialize.
    let norm = posix.normalize(stripGlob(s.trim().replaceAll("\\", "/")));
    if (norm !== "/") {
      norm = norm.replace(/\/+$/u, "");
    }
    if (!norm || norm === "." || norm === "/" || norm === ".." || norm.startsWith("../")) {
      return "*";
    }
    // Absolute spellings ("/src/x", incl. the "\src\x" backslash fold that lands
    // on a leading slash) cannot be relativized in this 2-ary function — there is
    // no wsRoot to resolve against. Left concrete they matched NOTHING:
    // "/ws/src/x" vs its own alias "src/x" read as disjoint (fail-open: the
    // CHIMNEY guard admits a roster the lease layer would serialize). Windows
    // drive-lettered spellings ("C:/src", bare "C:") are absolute for overlap
    // purposes too: posix.isAbsolute cannot see the drive, and left concrete
    // "C:/src/x" vs its alias "src/x" — and a bare drive root "C:" vs every
    // path under it — read as disjoint, the same fail-open. Widening to the
    // `*` sentinel mirrors normalizeSingleScope's escape law and the
    // types.ts contract that absolute raw scopes widen repo-wide — over-
    // serialization is fail-closed, under-overlap is not.
    return posix.isAbsolute(norm) || /^[a-z]:/i.test(norm) ? "*" : norm;
  };
  a = foldRaw(a);
  b = foldRaw(b);
  if (a === "*" || b === "*" || a.includes("*") || b.includes("*")) {
    return true;
  }
  if (a === b) {
    return true;
  }
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function anyScopeOverlaps(a: readonly string[], b: readonly string[]): boolean {
  for (const sa of a) {
    for (const sb of b) {
      if (scopesOverlap(sa, sb)) return true;
    }
  }
  return false;
}

// Case-insensitive aliasing applies to the workspace root itself, not only
// scopes: two spellings of the same checkout ("src" vs "Src" in cwd, or a
// differently-cased absolute workspaceDir) are one physical tree on APFS/NTFS.
// So are symlink spellings of one root (/var/... vs /private/var/... on
// darwin, $TMPDIR vs its realpath): the in-process state key and the
// cross-process lease-dir hash must fold both alias families the same way or
// the spellings coordinate disjoint lease namespaces — fail-open overlap
// resolution. realpath folds symlinks for existing trees (falling back to the
// literal spelling when the root does not exist yet); case folding applies on
// case-insensitive hosts. Linux keeps case-sensitive keys (differently cased
// paths are genuinely distinct directories there).
export function workspaceKey(wsRoot: string): string {
  let physical = wsRoot;
  try {
    physical = realpathSync(wsRoot);
  } catch {
    // root does not exist (or is unreachable) — fold the literal spelling
  }
  return CASE_FOLD ? physical.toLowerCase() : physical;
}

export function resolveLeaseDir(workspaceDir: string): string {
  const baseDir = process.env.ZCODE_LEASE_DIR?.trim() || join(homedir(), ".zcode", "leases");
  const repoHash = createHash("sha256")
    .update(workspaceKey(resolve(workspaceDir)))
    .digest("hex")
    .slice(0, 16);
  return join(baseDir, repoHash);
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    return code === "EPERM";
  }
}

function readExternalLiveLeases(
  leaseDir: string,
  ownProcessId: number,
  ownActiveIds: ReadonlySet<string>
): WriteLeaseRecord[] {
  if (!existsSync(leaseDir)) return [];
  const records: WriteLeaseRecord[] = [];
  for (const entry of readdirSync(leaseDir)) {
    // Orphaned atomic-write temp (crash between write and rename): callers hold
    // the dir mutex and writes happen under it, so any .tmp visible here is a
    // crashed writer's residue — reap it.
    if (entry.startsWith(".") && entry.endsWith(".tmp")) {
      unlinkSafe(join(leaseDir, entry));
      continue;
    }
    if (!entry.endsWith(".lease.json")) continue;
    const filePath = join(leaseDir, entry);
    try {
      const raw = readFileSync(filePath, "utf8");
      const rec = JSON.parse(raw) as WriteLeaseRecord;
      // Scope elements must be strings too: a corrupt record like scopes:[null]
      // would otherwise throw TypeError inside scopesOverlap (a.startsWith) and
      // crash the acquirer instead of being reaped like any other malformed
      // lease file.
      if (
        typeof rec.pid !== "number" ||
        !Array.isArray(rec.scopes) ||
        rec.scopes.length === 0 ||
        !rec.scopes.every((s) => typeof s === "string")
      ) {
        unlinkSafe(filePath);
        continue;
      }
      if (rec.pid !== ownProcessId) {
        // Foreign LIVE pid is trusted: isPidAlive cannot distinguish a live
        // successor from a recycled pid (dead predecessor, unrelated live
        // successor) without pid-start-time identity, so that residue family is
        // bounded by leaseTimeoutMs rather than reaped — bounded waiting, never
        // silent overlap.
        if (!isPidAlive(rec.pid)) {
          unlinkSafe(filePath);
          continue;
        }
        records.push(rec);
        continue;
      }
      // Own pid but the id is not registered in this process's active set:
      // live leases are registered in state.active BEFORE their file exists
      // (set-then-write, both under the dir mutex), so this is residue from a
      // pid-reuse predecessor. Every OTHER process sees a live pid here and
      // would block on these scopes until its deadline — reap it.
      if (!ownActiveIds.has(rec.id)) {
        unlinkSafe(filePath);
      }
    } catch {
      // Unparseable body. Within-system writers publish atomically (staged tmp
      // + rename under this dir mutex), so a torn body is never a live writer's
      // mid-publish state and old residue is reaped outright. A YOUNG
      // unparseable file must NOT be silently ignored: proceeding as if no
      // lease existed is the one failure this module's reap laws never permit
      // (bounded waiting, never silent overlap — same law as the foreign live
      // pid above). Until it ages past the grace window it counts as a global
      // live conflict, so the acquirer polls and re-scans instead of
      // overlapping; the grace bounds only a hypothetical non-atomic foreign
      // writer version (this codebase has none).
      try {
        const st = statSync(filePath);
        if (Date.now() - st.mtimeMs > 1000) {
          unlinkSafe(filePath);
        } else {
          records.push({
            id: entry,
            pid: 0,
            scopes: ["*"],
            transitionId: entry,
            workspaceDir: "",
            acquiredAt: ""
          });
        }
      } catch {
        // file already gone
      }
    }
  }
  return records;
}

function unlinkSafe(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // ignore ENOENT
  }
}

async function acquireDirMutex(leaseDir: string, deadlineMs: number): Promise<() => void> {
  mkdirSync(leaseDir, { recursive: true });
  const mutexPath = join(leaseDir, ".acquire.lock");
  // Per-publication ownership token. The release path proves ownership by FULL
  // body equality, and a pid-only body cannot: after we decrement the census
  // but before our unlink, a polling same-process lane sees an own-pid body
  // with census 0, reaps our not-yet-unlinked mutex, and publishes its own —
  // byte-identical under pid-only bodies, so our release would unlink the LIVE
  // successor's mutex and put two processes inside the critical section. The
  // token makes every publication's body unique, so a successor's republish
  // never matches our ownership check and release leaves it untouched. The
  // reap law is unaffected: it keys on the pid segment only, and a token body
  // from a dead predecessor dies by liveness/census exactly as a bare pid did.
  const mutexToken = randomUUID().slice(0, 8);
  while (true) {
    // Atomic publish: the holder pid is written to a unique staged file BEFORE
    // the mutex exists, then link(2) publishes it in one atomic step. A
    // competing acquirer therefore always observes either no mutex or a
    // complete pid body — the O_EXCL create-then-write window (empty body =>
    // mtime-based reap of a creator preempted >5s between create and write =>
    // two processes in the critical section) is structurally unreachable.
    // Staged files reuse the `.tmp` suffix so a crashed stager's residue is
    // reaped by the next mutex holder.
    const stagedPath = join(leaseDir, `.acquire-${process.pid}-${randomUUID().slice(0, 8)}.tmp`);
    writeFileSync(stagedPath, `${process.pid}:${mutexToken}\n`);
    let published = false;
    try {
      linkSync(stagedPath, mutexPath);
      published = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        // Our staged file was reaped by the mutex holder mid-acquisition —
        // restage and retry. Deadline-guarded: this is the only iteration path
        // that never reaches the timeout check below, so a pathological reaper
        // racing every restage would otherwise livelock past the deadline.
        if (Date.now() >= deadlineMs) {
          throw new Error(`Timed out waiting for lease mutex at ${mutexPath}`);
        }
        continue;
      }
      if (code !== "EEXIST") throw err;
    } finally {
      unlinkSafe(stagedPath);
    }
    if (published) {
      heldDirMutexCounts.set(leaseDir, (heldDirMutexCounts.get(leaseDir) ?? 0) + 1);
      let released = false;
      // Ownership-checked release: if our stale mutex was already reaped and
      // another process acquired, never unlink the new holder's mutex file.
      return () => {
        if (!released) {
          released = true;
          const held = (heldDirMutexCounts.get(leaseDir) ?? 0) - 1;
          if (held > 0) {
            heldDirMutexCounts.set(leaseDir, held);
          } else {
            heldDirMutexCounts.delete(leaseDir);
          }
        }
        try {
          if (readFileSync(mutexPath, "utf8").trim() === `${process.pid}:${mutexToken}`) {
            unlinkSafe(mutexPath);
          }
        } catch {
          // mutex already gone — nothing to release
        }
      };
    }
    try {
      const raw = readFileSync(mutexPath, "utf8").trim();
      // The pid segment before the ":" token separator decides reapability;
      // the token belongs to the release-ownership check alone. A legacy
      // bare-pid body (no ":") parses identically.
      const holderPid = Number(raw.split(":")[0]);
      const st = statSync(mutexPath);
      // Liveness-based reaping for a parsed positive pid (the body shape this
      // code publishes; a bare legacy pid parses the same). An empty or
      // unparseable body can only be a legacy artifact: fall back to mtime
      // staleness rather than unlinking a live holder's mutex. A parsed ALIVE
      // holder is never reaped (mtime
      // alone must not break a live holder's mutex, or two processes enter
      // the critical section and overlapping writers race).
      const holderParsed = Number.isInteger(holderPid) && holderPid > 0;
      // A mutex body naming OUR pid while no lane in this process holds THIS
      // dir's mutex (heldDirMutexCounts(leaseDir) === 0) is residue from a
      // pid-reuse predecessor: isPidAlive(self) is vacuously true, so the bare
      // liveness check would never reap it and every acquisition on this dir
      // would stall to the deadline — the same recycled-pid hazard the
      // lease-file layer reaps via the ownActiveIds registry. A nonzero count
      // for THIS dir means a live same-process holder owns this body: never
      // reap (mirrors the law that a parsed ALIVE holder's mutex is
      // untouchable). The count is per-dir, not global: a lane holding another
      // dir's mutex must not mask stale own-pid residue here.
      const reapable = holderParsed
        ? holderPid !== process.pid
          ? !isPidAlive(holderPid)
          : (heldDirMutexCounts.get(leaseDir) ?? 0) === 0
        : Date.now() - st.mtimeMs > 5000;
      if (reapable) {
        // Compare-and-delete, not blind unlink: competing waiters poll this dir
        // on the same 10ms clock, and between the read above and the unlink a
        // faster waiter can reap this same dead holder and publish ITS mutex.
        // A blind unlink would then kill a live holder's mutex file and put two
        // processes inside the critical section (overlapping writers race). The
        // re-read fails the reap whenever the body changed — the only
        // publisher of a changed body is the new live holder. Residual window:
        // a republish landing exactly between re-read and unlink, which POSIX
        // files cannot close (no atomic compare-and-delete); the release path's
        // ownership check remains the second guard for our own stale body.
        // Both looping continues below are deadline-guarded like the ENOENT
        // restage branch and the release-churn catch: every continue in this
        // poll loop must re-check the deadline, or a competitor winning every
        // reap race (the documented loser-waiter path — body changed between
        // read and re-read on every 10ms poll) spins past it. Unbounded
        // waiting is the one behavior this module's reap laws forbid.
        if (readFileSync(mutexPath, "utf8").trim() !== raw) {
          if (Date.now() >= deadlineMs) {
            throw new Error(`Timed out waiting for lease mutex at ${mutexPath}`);
          }
          continue;
        }
        unlinkSafe(mutexPath);
        if (Date.now() >= deadlineMs) {
          throw new Error(`Timed out waiting for lease mutex at ${mutexPath}`);
        }
        continue;
      }
    } catch {
      // Lock was just released. Deadline-guard this continue: like the ENOENT
      // restage branch above, this path skips the timeout check at the loop
      // tail, so sustained release churn (a mutex vanishing between EEXIST and
      // read on every poll) would otherwise spin past the caller's deadline —
      // unbounded waiting, the one behavior this module's reap laws forbid.
      if (Date.now() >= deadlineMs) {
        throw new Error(`Timed out waiting for lease mutex at ${mutexPath}`);
      }
      continue;
    }
    if (Date.now() >= deadlineMs) {
      throw new Error(`Timed out waiting for lease mutex at ${mutexPath}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

function writeLeaseAtomic(leaseDir: string, record: WriteLeaseRecord): string {
  mkdirSync(leaseDir, { recursive: true });
  const finalPath = join(leaseDir, `${record.id}.lease.json`);
  const tmpPath = join(leaseDir, `.${record.id}.tmp`);
  const fd = openSync(tmpPath, "wx");
  try {
    writeFileSync(fd, `${JSON.stringify(record)}\n`);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, finalPath);
  return finalPath;
}

export async function withWriteScopeLeases<T>(
  workspaceDir: string,
  scopes: readonly string[] | undefined,
  transitionId: string,
  fn: () => Promise<T>,
  opts: WriteLeaseOptions = {}
): Promise<T> {
  const wsRoot = resolve(workspaceDir);
  const wsKey = workspaceKey(wsRoot);
  const reqScopes = normalizeWriteScope(wsRoot, scopes);
  const leaseTimeoutMs = opts.leaseTimeoutMs ?? 300_000;
  const crossProcess = opts.crossProcess ?? true;
  const deadlineMs = Date.now() + leaseTimeoutMs;
  // Re-fetched at the top of every iteration: a woken waiter must rejoin the
  // CURRENT workspace state, never a snapshot orphaned by the cleanup in the
  // release path below (same-process overlap otherwise becomes unobservable).
  let state = getWorkspaceState(wsKey);
  const leaseId = `${process.pid}-${randomUUID().slice(0, 8)}`;
  const leaseDir = resolveLeaseDir(wsRoot);
  let leaseFilePath: string | null = null;

  while (true) {
    state = getWorkspaceState(wsKey);
    let inProcConflict = false;
    for (const active of state.active.values()) {
      if (anyScopeOverlaps(active.scopes, reqScopes)) {
        inProcConflict = true;
        break;
      }
    }

    if (inProcConflict) {
      if (Date.now() >= deadlineMs) {
        throw new Error(`Timed out acquiring in-process write lease for ${transitionId} (${reqScopes.join(",")})`);
      }
      await new Promise<void>((resolveWait) => {
        const timer = setTimeout(() => {
          const idx = state.waiters.indexOf(onWake);
          if (idx >= 0) state.waiters.splice(idx, 1);
          resolveWait();
        }, Math.min(200, Math.max(10, deadlineMs - Date.now())));
        const onWake = () => {
          clearTimeout(timer);
          resolveWait();
        };
        state.waiters.push(onWake);
      });
      continue;
    }

    if (crossProcess) {
      const releaseMutex = await acquireDirMutex(leaseDir, deadlineMs);
      // Re-join the CURRENT workspace state while holding the dir mutex: the
      // pre-mutex snapshot (top of loop) can be orphaned by a concurrent
      // releaser's cleanup (active.size===0 && waiters.length===0) during the
      // await above, and a lease registered into an orphaned object is
      // invisible to every later same-process acquirer — which then reaps its
      // live lease FILE as own-pid-unregistered residue and runs an overlapping
      // writer concurrently. Registration under the mutex lands in the live map
      // entry, and eviction cannot orphan it afterward (eviction requires
      // active.size===0; our lease stays in it until the release below).
      state = getWorkspaceState(wsKey);
      let externalConflict = false;
      try {
        // Re-check in-process after acquiring cross-process dir mutex
        for (const active of state.active.values()) {
          if (anyScopeOverlaps(active.scopes, reqScopes)) {
            externalConflict = true;
            break;
          }
        }
        if (!externalConflict) {
          // Snapshot under the dir mutex: same-process acquirers can only
          // mutate state.active while holding it, so this set is stable for
          // the synchronous scan below.
          const ownActiveIds = new Set(state.active.keys());
          const extLeases = readExternalLiveLeases(leaseDir, process.pid, ownActiveIds);
          for (const ext of extLeases) {
            if (anyScopeOverlaps(ext.scopes, reqScopes)) {
              externalConflict = true;
              break;
            }
          }
        }
        if (!externalConflict) {
          state.active.set(leaseId, { id: leaseId, scopes: reqScopes });
          try {
            leaseFilePath = writeLeaseAtomic(leaseDir, {
              id: leaseId,
              pid: process.pid,
              scopes: reqScopes,
              transitionId,
              workspaceDir: wsRoot,
              acquiredAt: new Date().toISOString()
            });
          } catch (err) {
            // Roll back the in-process claim or a failed lease-file write
            // leaves a phantom active lease that deadlocks every later
            // overlapping same-process acquisition until timeout.
            state.active.delete(leaseId);
            wakeWaiters(state);
            throw err;
          }
        }
      } finally {
        releaseMutex();
      }

      if (externalConflict) {
        if (Date.now() >= deadlineMs) {
          throw new Error(
            `Timed out waiting for cross-process write lease for ${transitionId} (${reqScopes.join(",")})`
          );
        }
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }
    } else {
      state.active.set(leaseId, { id: leaseId, scopes: reqScopes });
    }

    break;
  }

  try {
    return await fn();
  } finally {
    if (leaseFilePath) {
      unlinkSafe(leaseFilePath);
    }
    state.active.delete(leaseId);
    wakeWaiters(state);
    if (state.active.size === 0 && state.waiters.length === 0) {
      workspaceStates.delete(wsKey);
    }
  }
}
