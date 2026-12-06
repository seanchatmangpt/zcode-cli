import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { emitSjiraCycleWithOcel, type SjiraCandidate, type SjiraLedgerEntry } from "../src/io/sjira-adapter.ts";

const sha = (buf: Buffer): string => createHash("sha256").update(buf).digest("hex");

const cand = (id: string, standing: SjiraCandidate["standing"] = "UNKNOWN"): SjiraCandidate => ({
  id,
  label: id,
  standing
});

function runCycle(root: string) {
  const ledgerPath = join(root, "ledger.jsonl");
  const result = emitSjiraCycleWithOcel({
    paths: { ledgerPath, outDir: join(root, "out"), cwd: root },
    cycleId: "cycle-1",
    ocelDir: join(root, "ocel"),
    transitions: [
      { candidate: cand("WO-1"), outcome: "ALIVE" },
      { candidate: cand("WO-2"), outcome: "REFUSED", detail: "court refused" },
      { candidate: cand("WO-3", "PARTIAL_ALIVE"), outcome: "PARTIAL_ALIVE" }
    ]
  });
  const ledger: SjiraLedgerEntry[] = readFileSync(ledgerPath, "utf8")
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as SjiraLedgerEntry);
  return { result, ledger };
}

describe("sjira OCEL seal", () => {
  test("ledger ocelSha256 equals independently recomputed sha256; one event per ledger line", () => {
    const root = mkdtempSync(join(tmpdir(), "sjira-ocel-seal-"));
    try {
      const { result, ledger } = runCycle(root);
      const recomputed = sha(readFileSync(result.ocelPath));
      expect(result.ocelSha256).toBe(recomputed);
      expect(ledger.length).toBe(3);
      for (const e of ledger) expect(e.ocelSha256).toBe(recomputed);

      const doc = JSON.parse(readFileSync(result.ocelPath, "utf8")) as {
        events: Array<{
          type: string;
          attributes: Array<{ name: string; value: string }>;
          relationships: Array<{ objectId: string; qualifier: string }>;
        }>;
        objects: Array<{ id: string; type: string }>;
      };
      expect(doc.events.length).toBe(ledger.length);
      doc.events.forEach((ev, i) => {
        expect(ev.type).toBe("sjira.transition");
        const attr = (n: string) => ev.attributes.find((a) => a.name === n)?.value;
        expect(attr("standing")).toBe(ledger[i]!.standing);
        expect(attr("outcome")).toBe(ledger[i]!.outcome);
        expect(typeof attr("sha256Receipt")).toBe("string");
        expect(ev.relationships).toContainEqual({ objectId: ledger[i]!.workOrderId, qualifier: "subject" });
        expect(ev.relationships).toContainEqual({ objectId: "cycle:cycle-1", qualifier: "in_cycle" });
      });
      expect(doc.objects.filter((o) => o.type === "work_order").map((o) => o.id)).toEqual(["WO-1", "WO-2", "WO-3"]);
      expect(doc.objects.filter((o) => o.type === "cycle").length).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("tampering after seal breaks equality with every ledger ocelSha256", () => {
    const root = mkdtempSync(join(tmpdir(), "sjira-ocel-tamper-"));
    try {
      const { result, ledger } = runCycle(root);
      appendFileSync(result.ocelPath, " ");
      const after = sha(readFileSync(result.ocelPath));
      expect(after).not.toBe(result.ocelSha256);
      for (const e of ledger) expect(e.ocelSha256).not.toBe(after);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
