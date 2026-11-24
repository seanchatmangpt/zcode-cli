/**
 * Composite POWL transition router: dispatches each activity to its declared
 * live executor (`mcp` | `a2a` | `http` | `cmd` | `zcode`) in one sound Workflow Net.
 *
 * Enforces a per-workspaceDir async mutex for local `zcode` and `cmd` transitions
 * (one writer per canonical checkout; prevents Cargo/Mix lock contention) while
 * preserving full Kingman/AIMD parallelism across different repos and remote
 * `mcp`/`a2a`/`http` transitions.
 */

import { resolve } from "node:path";

import type { ExecutionOutcome, Transition } from "../../powl-ocel-orchestrator.ts";
import { createZcodeAgentExecutor } from "../zcode-executor.ts";
import { executeA2aTransition } from "./a2a-executor.ts";
import { executeCommandTransition } from "./command-executor.ts";
import { executeHttpTransition } from "./http-executor.ts";
import { executeMcpTransition } from "./mcp-executor.ts";
import type { TransitionExecutorFn, TransitionSpec } from "./types.ts";

export interface CompositeExecutorOptions {
  executors: Record<string, TransitionSpec>;
  logDir?: string;
}

const workspaceLocks = new Map<string, Promise<void>>();

export async function withWorkspaceLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(dir);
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
        return spec.cwd
          ? await withWorkspaceLock(spec.cwd, () => executeCommandTransition(spec))
          : await executeCommandTransition(spec);
      case "zcode":
        return await withWorkspaceLock(spec.workspaceDir, async () => {
          const exec = createZcodeAgentExecutor({
            workspaceDir: spec.workspaceDir,
            maxTurns: spec.maxTurns,
            repoInstructions: spec.repoInstructions,
            logDir: opts.logDir
          });
          return await exec(t);
        });
    }
  };
}
