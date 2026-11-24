/**
 * First-class `zcode run <workflow.json>` CLI for non-coding & hybrid POWL v2
 * workflows over MCP, A2A, HTTP/Webhook, Command/WASM, and ZCode executors.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  createCompositeExecutor,
  type WorkflowDocument
} from "./adapters/executors/index.ts";
import {
  executePowlWithTokenReplay,
  validatePowlTree
} from "./powl-ocel-orchestrator.ts";
import { ocelToMermaid } from "./ocel-mermaid.ts";

export async function runWorkflowCommand(args: string[]): Promise<number | undefined> {
  if (args[0] !== "run") return undefined;

  const rest = args.slice(1);
  if (rest.length === 0 || rest.includes("--help") || rest.includes("-h")) {
    console.log(
      [
        "Usage: zcode run <workflow.json> [--dry-run | --live] [--out-dir <path>]",
        "",
        "Executes a POWL v2 workflow over pluggable executors (mcp | a2a | http | cmd | zcode)",
        "with sound Workflow-Net Token-Based Replay, Kingman/AIMD backpressure, and OCEL 2.0 receipts."
      ].join("\n")
    );
    return 0;
  }

  let workflowPath: string | undefined;
  let live = false;
  let outDirOverride: string | undefined;

  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i]!;
    if (a === "--live") live = true;
    else if (a === "--dry-run") live = false;
    else if (a === "--out-dir" && rest[i + 1]) {
      outDirOverride = resolve(rest[i + 1]!);
      i += 1;
    } else if (!a.startsWith("-") && !workflowPath) {
      workflowPath = resolve(a);
    }
  }

  if (!workflowPath || !existsSync(workflowPath)) {
    console.error(`Error: workflow file not found: ${workflowPath ?? "(none)"}`);
    return 2;
  }

  let doc: WorkflowDocument;
  try {
    doc = JSON.parse(readFileSync(workflowPath, "utf8")) as WorkflowDocument;
    validatePowlTree(doc.powl);
  } catch (err) {
    console.error(`Error: invalid workflow JSON: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  const outDir = outDirOverride ?? resolve(process.cwd(), ".sjira", "run-out", doc.id || "workflow");
  mkdirSync(outDir, { recursive: true });

  const dryRun = !live;
  const executor = createCompositeExecutor({
    executors: doc.executors ?? {},
    dryRun,
    logDir: join(outDir, "logs")
  });

  const run = await executePowlWithTokenReplay(doc.powl, executor, {
    outputDir: join(outDir, "ocel")
  });

  const mermaidPath = join(outDir, "ocel", "workflow.ocel.mmd");
  writeFileSync(mermaidPath, ocelToMermaid(run.ocel, run.workflowId));

  const allAlive = run.replay.soundTermination && run.replay.fitness === 1.0;
  const standing = dryRun ? "PARTIAL_ALIVE" : allAlive ? "ALIVE" : "REFUSED";
  const exitCode = dryRun ? 2 : allAlive ? 0 : 1;

  const receiptPath = join(outDir, "run_receipt.json");
  const summary = {
    schema: "zcode.powl.run_receipt/1",
    workflowId: run.workflowId,
    mode: dryRun ? "dry-run" : "live",
    standing,
    exitCode,
    fitness: run.replay.fitness,
    soundTermination: run.replay.soundTermination,
    equilibriumWip: run.equilibriumWip,
    ocelSha256: run.ocelSha256,
    outDir
  };
  writeFileSync(receiptPath, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
  return exitCode;
}
