import { describe, expect, test } from "bun:test";
import {
  type Event,
  type PowlChoiceGraph,
  type PowlNode,
  type PowlPartialOrder,
  PowlRefusalError,
  enabledActivities,
  isNodeComplete,
  ready,
  validatePowl,
} from "../src/research-runtime/planning/powl.ts";

describe("research-runtime/planning/powl (POWL 2.0 + legacy Event compatibility)", () => {
  test("preserves legacy Event and ready(e, d) contract", () => {
    const e: Event = { id: "ship", after: ["pack", "invoice"] };
    expect(ready(e, new Set(["pack"]))).toBe(false);
    expect(ready(e, new Set(["pack", "invoice"]))).toBe(true);
  });

  test("Green Witness 1: non-block N-poset (N2: a->c, a->d, b->d) evaluates exact enabled frontier", () => {
    const n2: PowlPartialOrder = {
      kind: "partial_order",
      children: [
        { kind: "activity", id: "a" },
        { kind: "activity", id: "b" },
        { kind: "activity", id: "c" },
        { kind: "activity", id: "d" },
      ],
      order: [
        [0, 2],
        [0, 3],
        [1, 3],
      ],
    };

    expect(validatePowl(n2)).toEqual({ ok: true });
    expect(enabledActivities(n2, new Set())).toEqual(["a", "b"]);
    expect(enabledActivities(n2, new Set(["a"]))).toEqual(["b", "c"]);
    expect(enabledActivities(n2, new Set(["b"]))).toEqual(["a"]);
    expect(enabledActivities(n2, new Set(["a", "b"]))).toEqual(["c", "d"]);
    expect(isNodeComplete(n2, new Set(["a", "b", "c", "d"]))).toBe(true);
    expect(enabledActivities(n2, new Set(["a", "b", "c", "d"]))).toEqual([]);
  });

  test("Green Witness 2: valid ChoiceGraph with loop and exclusive branch resolves cleanly", () => {
    const cg: PowlChoiceGraph = {
      kind: "choice_graph",
      startIndex: 0,
      endIndex: 4,
      children: [
        { kind: "silent", id: "start" },
        { kind: "activity", id: "review" },
        { kind: "activity", id: "approve" },
        { kind: "activity", id: "rework" },
        { kind: "silent", id: "end" },
      ],
      edges: [
        [0, 1],
        [1, 2],
        [1, 3],
        [3, 1],
        [2, 4],
      ],
    };

    expect(validatePowl(cg)).toEqual({ ok: true });
    expect(enabledActivities(cg, new Set())).toEqual(["review"]);
    expect(enabledActivities(cg, new Set(["review"]))).toEqual([
      "approve",
      "rework",
    ]);
    expect(isNodeComplete(cg, new Set(["review", "approve"]))).toBe(true);
    expect(enabledActivities(cg, new Set(["review", "approve"]))).toEqual([]);
  });

  test("Red Witness 1 (0xE890): refuses DAG cycle in PartialOrder", () => {
    const cyclic: PowlPartialOrder = {
      kind: "partial_order",
      children: [
        { kind: "activity", id: "a" },
        { kind: "activity", id: "b" },
        { kind: "activity", id: "c" },
      ],
      order: [
        [0, 1],
        [1, 2],
        [2, 0],
      ],
    };

    const verdict = validatePowl(cyclic);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.code).toBe("0xE890");
      expect(verdict.reason).toBe("partial_order_cycle");
    }

    expect(() => enabledActivities(cyclic, new Set())).toThrow(PowlRefusalError);
  });

  test("Red Witness 2 (0xE890): refuses out-of-range child index in PartialOrder", () => {
    const badIndex: PowlPartialOrder = {
      kind: "partial_order",
      children: [{ kind: "activity", id: "a" }],
      order: [[0, 99]],
    };

    const verdict = validatePowl(badIndex);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.code).toBe("0xE890");
      expect(verdict.reason).toBe("out_of_range_order_edge");
    }
  });

  test("Red Witness 3 (0xE890): refuses disconnected ChoiceGraph (end unreachable from start)", () => {
    const disconnected: PowlChoiceGraph = {
      kind: "choice_graph",
      startIndex: 0,
      endIndex: 2,
      children: [
        { kind: "silent" },
        { kind: "activity", id: "x" },
        { kind: "silent" },
      ],
      edges: [[0, 1]],
    };

    const verdict = validatePowl(disconnected);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.code).toBe("0xE890");
      expect(verdict.reason).toBe("choice_graph_disconnected");
    }
  });

  test("Red Witness 4 (0xE890): refuses ChoiceGraph containing dead / unreachable node", () => {
    const deadNode: PowlChoiceGraph = {
      kind: "choice_graph",
      startIndex: 0,
      endIndex: 3,
      children: [
        { kind: "silent" },
        { kind: "activity", id: "live" },
        { kind: "activity", id: "dead_orphan" },
        { kind: "silent" },
      ],
      edges: [
        [0, 1],
        [1, 3],
      ],
    };

    const verdict = validatePowl(deadNode);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.code).toBe("0xE890");
      expect(verdict.reason).toBe("choice_graph_dead_or_trap_node");
      expect(verdict.detail).toEqual({ deadNodes: [2] });
    }
  });

  test("Red Witness 5 (0xE890): refuses incoming edge to start or outgoing edge from end", () => {
    const badStart: PowlNode = {
      kind: "choice_graph",
      startIndex: 0,
      endIndex: 2,
      children: [
        { kind: "silent" },
        { kind: "activity", id: "x" },
        { kind: "silent" },
      ],
      edges: [
        [0, 1],
        [1, 0],
        [1, 2],
      ],
    };

    const verdict = validatePowl(badStart);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.code).toBe("0xE890");
      expect(verdict.reason).toBe("incoming_edge_to_start");
    }
  });
});
