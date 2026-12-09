/**
 * Composite POWL transition router: dispatches each activity to its declared
 * live executor (`mcp` | `a2a` | `http` | `cmd` | `zcode`) in one sound Workflow Net.
 *
 * Enforces path-scope + cross-process write leases (`withWriteScopeLeases`) per
 * workspaceDir so disjoint writers and `readOnly` verifiers execute concurrently on
 * one canonical checkout while overlapping writers (`*` or prefix conflict) serialize.
 */

import { resolve } from "node:path";

import type { ExecutionOutcome, Transition } from "../../powl-ocel-orchestrator.ts";
import { createZcodeAgentExecutor } from "../zcode-executor.ts";
import { executeA2aTransition } from "./a2a-executor.ts";
import { executeCommandTransition } from "./command-executor.ts";
import { executeHttpTransition } from "./http-executor.ts";
import {
  anyScopeOverlaps,
  normalizeWriteScope,
  resolveLeaseDir,
  scopesOverlap,
  withWriteScopeLeases,
  workspaceKey
} from "./lease-lock.ts";
import { executeMcpTransition } from "./mcp-executor.ts";
import type { TransitionExecutorFn, TransitionSpec } from "./types.ts";

export {
  anyScopeOverlaps,
  normalizeWriteScope,
  resolveLeaseDir,
  scopesOverlap,
  withWriteScopeLeases
};

export interface CompositeExecutorOptions {
  executors: Record<string, TransitionSpec>;
  logDir?: string;
}

const workspaceLocks = new Map<string, Promise<void>>();

export async function withWorkspaceLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  // Folded key: two case-alias spellings of one checkout must share one lock
  // chain on APFS/NTFS, same law as the lease namespace in lease-lock.ts.
  const key = workspaceKey(resolve(dir));
  const prev = workspaceLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((r) => {
    release = r;
  });
  const tail = prev.then(() => next);
  workspaceLocks.set(key, tail);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (workspaceLocks.get(key) === tail) {
      workspaceLocks.delete(key);
    }
  }
}

export function createCompositeExecutor(opts: CompositeExecutorOptions): TransitionExecutorFn {
  return async (t: Transition): Promise<ExecutionOutcome> => {
    const key = t.activityId ?? t.id;
    const spec = opts.executors[key] ?? opts.executors[t.id];
    if (!spec) {
      return {
        ok: false,
        exitCode: 2,
        detail: `no executor configured for transition "${key}"`
      };
    }

    switch (spec.kind) {
      case "mcp":
        return await executeMcpTransition(spec);
      case "a2a":
        return await executeA2aTransition(spec);
      case "http":
        return await executeHttpTransition(spec);
      case "cmd":
        if (spec.readOnly || !spec.cwd) {
          return await executeCommandTransition(spec);
        }
        return await withWriteScopeLeases(spec.cwd, spec.writeScope, key, () =>
          executeCommandTransition(spec)
        );
      case "zcode": {
        const runZcode = async () => {
          const exec = createZcodeAgentExecutor({
            workspaceDir: spec.workspaceDir,
            ...(spec.maxTurns !== undefined ? { maxTurns: spec.maxTurns } : {}),
            ...(spec.repoInstructions !== undefined
              ? { repoInstructions: spec.repoInstructions }
              : {}),
            ...(spec.minimalFlags !== undefined ? { minimalFlags: spec.minimalFlags } : {}),
            ...(spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {}),
            ...(opts.logDir !== undefined ? { logDir: opts.logDir } : {})
          });
          return await exec(t);
        };
        if (spec.readOnly) {
          return await runZcode();
        }
        const scopes = spec.writeScope ?? (t.targetFile ? [t.targetFile] : undefined);
        return await withWriteScopeLeases(spec.workspaceDir, scopes, key, runZcode);
      }
    }
  };
}
