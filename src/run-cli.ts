/**
 * First-class `zcode run <workflow.json>` CLI for non-coding & hybrid POWL v2
 * workflows over MCP, A2A, HTTP/Webhook, Command/WASM, and ZCode executors.
 *
 * Always executes live against real executors (no --dry-run).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  createCompositeExecutor,
  type WorkflowDocument
} from "./adapters/executors/index.ts";
import {
  executePowlWithTokenReplay,
  validatePowlTree,
  type Ocel2Log
} from "./powl-ocel-orchestrator.ts";
import { ocelToMermaid } from "./ocel-mermaid.ts";

/** Project IEEE OCEL 2.0 trace to XaaS closed-vocabulary `ocel:*` format. */
export function projectToXaasOcel2(log: Ocel2Log) {
  return {
    "ocel:objectTypes": log.objectTypes.map((ot) => ({ name: ot.name })),
    "ocel:eventTypes": log.eventTypes.map((et) => ({ name: et.name })),
    "ocel:objects": log.objects.map((o) => ({
      id: o.id,
      type: o.type,
      attributes: Object.fromEntries(o.attributes.map((a) => [a.name, a.value])),
      ...(o.relationships && o.relationships.length > 0 ? { relationships: o.relationships } : {})
    })),
    "ocel:events": log.events.map((e) => ({
      id: e.id,
      type: e.type,
      time: e.time,
      attributes: Object.fromEntries(e.attributes.map((a) => [a.name, a.value])),
      relationships: e.relationships
    }))
  };
}

export async function runWorkflowCommand(args: string[]): Promise<number | undefined> {
  if (args[0] !== "run") return undefined;

  const rest = args.slice(1);
  if (rest.length === 0 || rest.includes("--help") || rest.includes("-h")) {
    console.log(
      [
        "Usage: zcode run <workflow.json> [--out-dir <path>]",
        "",
        "Executes a POWL v2 workflow live over pluggable executors (mcp | a2a | http | cmd | zcode)",
        "with sound Workflow-Net Token-Based Replay, Kingman/AIMD backpressure, and OCEL 2.0 + Mermaid receipts."
      ].join("\n")
    );
    return 0;
  }

  let workflowPath: string | undefined;
  let outDirOverride: string | undefined;

  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i]!;
    if (a === "--dry-run") {
      console.error("Error: --dry-run is forbidden in `zcode run`; all executions must be live.");
      return 2;
    } else if (a === "--out-dir") {
      // Fail-closed: a value-taking flag with no value must be refused, not
      // silently dropped (mirrors `zcode foundry` parsing). A flag-like token
      // (`--out-dir --dry-run`) is also refused: swallowing it as a path
      // silently converts the forbidden --dry-run intent into a junk output
      // directory and runs live — exactly the dropped-safety-flag class.
      if (!rest[i + 1] || rest[i + 1]!.startsWith("-")) {
        console.error("Error: --out-dir requires a value");
        return 2;
      }
      outDirOverride = resolve(rest[i + 1]!);
      i += 1;
    } else if (a.startsWith("-")) {
      // Fail-closed: an unrecognized flag (e.g. a mistyped --dry_run) must be
      // refused, never silently dropped — a dropped safety flag would run live.
      console.error(`Error: unknown flag: ${a}`);
      return 2;
    } else if (!workflowPath) {
      workflowPath = resolve(a);
    } else {
      console.error(`Error: unexpected extra argument: ${a}`);
      return 2;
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

  // Path-safe directory id: doc.id is untrusted workflow input and must never
  // traverse out of .sjira/run-out (same sanitization convention as executor
  // safeId). The receipt's workflowId keeps the raw id. Non-string truthy ids
  // (e.g. `"id": 123`) fall back to "workflow" instead of throwing on .replace
  // — this line sits before the fail-closed guard below, so a throw here would
  // crash the CLI without ever writing run_receipt.json.
  const dirId = (typeof doc.id === "string" && doc.id ? doc.id : "workflow").replace(
    /[^a-zA-Z0-9._-]+/g,
    "_"
  );
  // Exact dot segments survive the sanitizer (they contain only legal
  // characters) and then resolve as path segments: "run-out/.." escapes
  // .sjira/run-out entirely (witnessed 2026-12-14: id ".." wrote
  // run_receipt.json into .sjira/, where two such runs silently overwrite each
  // other's receipts), and "." aliases run-out itself — both violate the
  // traversal invariant above. Fall back to the neutral "workflow" directory.
  const safeDirId = dirId === "." || dirId === ".." ? "workflow" : dirId;
  const outDir = outDirOverride ?? resolve(process.cwd(), ".sjira", "run-out", safeDirId);

  // Receipt path is fail-closed: any throw from outDir preparation, executor
  // construction, the run itself (executor failure, step timeout, rollback
  // error), or the post-run artifact/receipt writes must still produce
  // run_receipt.json with standing BLOCKED instead of crashing the CLI
  // without a receipt.
  try {
    mkdirSync(outDir, { recursive: true });

    const executor = createCompositeExecutor({
      executors: doc.executors ?? {},
      logDir: join(outDir, "logs")
    });

    const run = await executePowlWithTokenReplay(doc.powl, executor, {
      outputDir: join(outDir, "ocel"),
      ...(doc.orchestrator?.initialWip !== undefined
        ? { initialWip: doc.orchestrator.initialWip }
        : {}),
      ...(doc.orchestrator?.maxWip !== undefined ? { maxWip: doc.orchestrator.maxWip } : {}),
      maxRetriesPerSignature: doc.orchestrator?.maxRetriesPerSignature ?? 6,
      backpressureCooldownMs: doc.orchestrator?.backpressureCooldownMs ?? 2000
    });

    const mermaidPath = join(outDir, "ocel", "workflow.ocel.mmd");
    writeFileSync(mermaidPath, ocelToMermaid(run.ocel, run.workflowId));
    const xaasOcelPath = join(outDir, "ocel", "workflow.xaas-ocel2.json");
    writeFileSync(xaasOcelPath, `${JSON.stringify(projectToXaasOcel2(run.ocel), null, 2)}\n`);

    const allAlive = run.replay.soundTermination && run.replay.fitness === 1.0;
    const standing = allAlive ? "ALIVE" : "REFUSED";
    const exitCode = allAlive ? 0 : 1;

    const receiptPath = join(outDir, "run_receipt.json");
    const summary = {
      schema: "zcode.powl.run_receipt/1",
      workflowId: run.workflowId,
      standing,
      exitCode,
      fitness: run.replay.fitness,
      soundTermination: run.replay.soundTermination,
      equilibriumWip: run.equilibriumWip,
      ocelSha256: run.ocelSha256,
      ocelPath: join(outDir, "ocel", "workflow.ocel.json"),
      xaasOcelPath,
      mermaidPath,
      outDir
    };
    writeFileSync(receiptPath, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(JSON.stringify(summary, null, 2));
    return exitCode;
  } catch (err) {
    const blockedSummary = {
      schema: "zcode.powl.run_receipt/1",
      // Same typeof guard as dirId above: a non-string doc.id must not leak a
      // raw non-string workflowId into the receipt (witnessed: {"id": 123}
      // emitted "workflowId": 123 in the BLOCKED path).
      workflowId: typeof doc.id === "string" && doc.id ? doc.id : "workflow",
      standing: "BLOCKED",
      exitCode: 2,
      error: err instanceof Error ? err.message : String(err),
      ocelPath: join(outDir, "ocel", "workflow.ocel.json"),
      outDir
    };
    try {
      writeFileSync(join(outDir, "run_receipt.json"), `${JSON.stringify(blockedSummary, null, 2)}\n`);
      console.log(JSON.stringify(blockedSummary, null, 2));
    } catch {
      // Receipt itself unwritable (e.g. --out-dir is a regular file): report on
      // stderr with a nonzero exit instead of crashing the CLI without a code.
      console.error(
        `Error: ${err instanceof Error ? err.message : String(err)} (run_receipt.json could not be written to ${outDir})`
      );
    }
    return 2;
  }
}
