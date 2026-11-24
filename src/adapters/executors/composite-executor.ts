/**
 * Composite POWL transition router: dispatches each activity to its declared
 * executor (`mcp` | `a2a` | `http` | `cmd` | `zcode`) in one sound Workflow Net.
 */

import type { ExecutionOutcome, Transition } from "../../powl-ocel-orchestrator.ts";
import { createZcodeAgentExecutor } from "../zcode-executor.ts";
import { executeA2aTransition } from "./a2a-executor.ts";
import { executeCommandTransition } from "./command-executor.ts";
import { executeHttpTransition } from "./http-executor.ts";
import { executeMcpTransition } from "./mcp-executor.ts";
import type { TransitionExecutorFn, TransitionSpec } from "./types.ts";

export interface CompositeExecutorOptions {
  executors: Record<string, TransitionSpec>;
  dryRun?: boolean;
  logDir?: string;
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

    if (opts.dryRun) {
      return {
        ok: true,
        exitCode: 0,
        detail: `dry-run:${spec.kind}:${key}`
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
        return await executeCommandTransition(spec);
      case "zcode": {
        const exec = createZcodeAgentExecutor({
          workspaceDir: spec.workspaceDir,
          maxTurns: spec.maxTurns,
          repoInstructions: spec.repoInstructions,
          logDir: opts.logDir
        });
        return await exec(t);
      }
    }
  };
}
