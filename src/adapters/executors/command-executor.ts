/**
 * Deterministic CLI / Binary / WASM transition executor (zero LLM COGS).
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import type { ExecutionOutcome } from "../../powl-ocel-orchestrator.ts";
import type { CommandTransitionSpec } from "./types.ts";

export async function executeCommandTransition(spec: CommandTransitionSpec): Promise<ExecutionOutcome> {
  if (!spec.command || spec.command.length === 0) {
    return { ok: false, exitCode: 2, detail: "cmd executor requires non-empty command array" };
  }
  const [bin, ...args] = spec.command;
  const timeoutMs = spec.timeoutMs ?? 60_000;

  return await new Promise<ExecutionOutcome>((resolve) => {
    const child = spawn(bin!, args, {
      cwd: spec.cwd ?? process.cwd(),
      env: { ...process.env, ...(spec.env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"],
      shell: false
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (outcome: ExecutionOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
      finish({
        ok: false,
        exitCode: 1,
        transportBackpressure: true,
        detail: `cmd timeout after ${timeoutMs}ms: ${bin}`
      });
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });

    child.on("error", (err) => {
      finish({ ok: false, exitCode: 2, detail: `cmd spawn error: ${err.message}` });
    });

    child.on("close", (code) => {
      const exitCode = code ?? 1;
      if (exitCode !== 0) {
        finish({
          ok: false,
          exitCode,
          detail: (stderr.trim() || stdout.trim() || `cmd exited ${exitCode}`).slice(-400)
        });
        return;
      }
      const sha = createHash("sha256").update(`${stdout}\n${stderr}`).digest("hex").slice(0, 16);
      finish({
        ok: true,
        exitCode: 0,
        detail: `cmd:${bin}:sha256=${sha}`
      });
    });
  });
}
