/**
 * Path-scope + cross-process filesystem write lease manager for single-checkout
 * concurrent agent execution (`~/.zcode/leases/<repoHash>/`, never inside repo).
 */

import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, posix, relative, resolve } from "node:path";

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
  let rel = relative(wsRoot, candidateAbs).replaceAll("\\", "/");
  if (!rel || rel === "." || rel === "*") {
    return "*";
  }
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    return "*";
  }
  rel = posix.normalize(rel).replace(/^\.\//u, "").replace(/\/+$/u, "");
  return rel || "*";
}

export function normalizeWriteScope(workspaceDir: string, scopes?: readonly string[]): string[] {
  if (!scopes || scopes.length === 0) {
    return ["*"];
  }
  const wsRoot = resolve(workspaceDir);
  const deduped = new Set<string>();
  for (const raw of scopes) {
    deduped.add(normalizeSingleScope(wsRoot, raw));
  }
  if (deduped.size === 0 || deduped.has("*")) {
    return ["*"];
  }
  return [...deduped].sort();
}

export function scopesOverlap(a: string, b: string): boolean {
  if (a === "*" || b === "*" || a === b) {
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

export function resolveLeaseDir(workspaceDir: string): string {
  const baseDir = process.env.ZCODE_LEASE_DIR?.trim() || join(homedir(), ".zcode", "leases");
  const repoHash = createHash("sha256").update(resolve(workspaceDir)).digest("hex").slice(0, 16);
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
  ownProcessId: number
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
      if (typeof rec.pid !== "number" || !Array.isArray(rec.scopes)) {
        unlinkSafe(filePath);
        continue;
      }
      if (rec.pid !== ownProcessId && !isPidAlive(rec.pid)) {
        unlinkSafe(filePath);
        continue;
      }
      if (rec.pid !== ownProcessId) {
        records.push(rec);
      }
    } catch {
      // Ignore concurrent atomic replacement or remove corrupted stale lease
      try {
        const st = statSync(filePath);
        if (Date.now() - st.mtimeMs > 1000) unlinkSafe(filePath);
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
  while (true) {
    try {
      const fd = openSync(mutexPath, "wx");
      writeFileSync(fd, `${process.pid}\n`);
      closeSync(fd);
      // Ownership-checked release: if our stale mutex was already reaped and
      // another process acquired, never unlink the new holder's mutex file.
      return () => {
        try {
          if (readFileSync(mutexPath, "utf8").trim() === `${process.pid}`) {
            unlinkSafe(mutexPath);
          }
        } catch {
          // mutex already gone — nothing to release
        }
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "EEXIST") throw err;
      try {
        const raw = readFileSync(mutexPath, "utf8").trim();
        const holderPid = Number(raw);
        const st = statSync(mutexPath);
        // Liveness-based reaping only for a parsed positive pid: an empty or
        // unparseable body means the O_EXCL creator was preempted between
        // create and write — fall through to mtime staleness instead of
        // unlinking a live holder's mutex. A parsed ALIVE holder is never
        // reaped (mtime alone must not break a live holder's mutex, or two
        // processes enter the critical section and overlapping writers race).
        const holderParsed = Number.isInteger(holderPid) && holderPid > 0;
        const reapable = holderParsed
          ? !isPidAlive(holderPid)
          : Date.now() - st.mtimeMs > 5000;
        if (reapable) {
          unlinkSafe(mutexPath);
          continue;
        }
      } catch {
        // Lock was just released
        continue;
      }
      if (Date.now() >= deadlineMs) {
        throw new Error(`Timed out waiting for lease mutex at ${mutexPath}`);
      }
      await new Promise((r) => setTimeout(r, 10));
    }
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
  const reqScopes = normalizeWriteScope(wsRoot, scopes);
  const leaseTimeoutMs = opts.leaseTimeoutMs ?? 300_000;
  const crossProcess = opts.crossProcess ?? true;
  const deadlineMs = Date.now() + leaseTimeoutMs;
  // Re-fetched at the top of every iteration: a woken waiter must rejoin the
  // CURRENT workspace state, never a snapshot orphaned by the cleanup in the
  // release path below (same-process overlap otherwise becomes unobservable).
  let state = getWorkspaceState(wsRoot);
  const leaseId = `${process.pid}-${randomUUID().slice(0, 8)}`;
  const leaseDir = resolveLeaseDir(wsRoot);
  let leaseFilePath: string | null = null;

  while (true) {
    state = getWorkspaceState(wsRoot);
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
          const extLeases = readExternalLiveLeases(leaseDir, process.pid);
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
      workspaceStates.delete(wsRoot);
    }
  }
}
