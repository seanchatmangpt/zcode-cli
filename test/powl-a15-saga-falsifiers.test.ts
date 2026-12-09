import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkflowNetJson } from "../src/compliance/conformance.ts";
import { executeTransactionalLifecycle } from "../src/compliance/transactional-net.ts";
import {
  executePowlWithTokenReplay,
  tokenConservationHolds,
  type ExecutionOutcome,
  type PowlNode
} from "../src/powl-ocel-orchestrator.ts";

/**
 * A15 wave-4 falsifiers (Operation 0xDEC25) — boundaries uncovered by
 * powl-token-conservation.test.ts and compliance-transactional-errc.test.ts:
 *   1. A Saga compensation that itself throws must surface machine-readably
 *      (compensationFailures), not only as an event attribute.
 *   2. A backpressured ARMED redo that exhausts its retry budget must restore
 *      reserved tokens via the consumed-pairing path and still satisfy
 *      Rozinat conservation p+m = c+r (armedLoopsReservedBy holds a stale
 *      entry after halt — conservation must not depend on re-queue cleanup).
 *   3. (A15 wave-6) An ARMED redo re-queued under the cooldown ladder
 *      (backpressureCooldownMs > 0) must re-queue as a redo, never silently
 *      exit the loop: armed-loop restore must survive the cooldownUntil branch.
 *   4. (A15 wave-6) A backpressured transition re-queued while a sibling job is
 *      in flight (WIP >= 2) must keep Rozinat conservation and reach fitness 1.
 */

const seqNet: WorkflowNetJson = {
  places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }],
  transitions: [
    { id: "t_a", label: "A", activityId: "A", silent: false },
    { id: "t_b", label: "B", activityId: "B", silent: false }
  ],
  pre: {
    t_a: ["p0"],
    t_b: ["p1"]
  },
  post: {
    t_a: ["p1"],
    t_b: ["p2"]
  },
  sourcePlace: "p0",
  sinkPlace: "p2"
};

describe("A15 wave-4 falsifiers (Saga compensation + armed-redo budget exhaustion)", () => {
  test("falsifier: compensation that throws is machine-readably reported (compensationFailures)", async () => {
    const res = await executeTransactionalLifecycle(
      seqNet,
      {
        A: {
          run: async () => ({ ok: true }),
          compensate: async () => {
            throw new Error("compensation backend unavailable");
          }
        },
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.refusalCode).toBe("STEP_REFUSED");
    expect(res.compensatedCount).toBe(0);
    expect(res.compensationFailures).toBe(1);
    const failed = res.events.filter(
      (e) => e.type === "transition_compensated" && e.attributes.some((a) => a.name === "status" && a.value === "failed")
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]!.attributes.some((a) => a.name === "detail" && a.value.includes("compensation backend unavailable"))).toBe(true);
    // LIFO unwind did not run to completion: machine surface must not read as fully compensated.
    expect(res.compensationFailures).toBeGreaterThan(0);
  });

  test("falsifier: backpressured ARMED redo exhausting retry budget conserves tokens (p+m = c+r)", async () => {
    const powl: PowlNode = {
      kind: "loop",
      id: "LbpExhaust",
      maxIterations: 3,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    let redoAttempts = 0;
    const res = await executePowlWithTokenReplay(
      powl,
      async (t) => {
        if (t.activityId === "redo") {
          redoAttempts += 1;
          // Cap is 1: first redo backpressure re-queues (attempt 1 <= cap);
          // second redo backpressure throws RETRY_BUDGET_EXHAUSTED while armed.
          return { ok: false, transportBackpressure: true, exitCode: 1, errorSignature: "BP_ARMED", detail: "429" };
        }
        return { ok: true, exitCode: 0, redo: t.activityId === "do" };
      },
      { maxRetriesPerSignature: 1 }
    );
    expect(redoAttempts).toBe(2);
    expect(res.refusalCode).toBe("RETRY_BUDGET_EXHAUSTED");
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(res.ocel.events.some((e) => e.type === "retry_budget_exhausted")).toBe(true);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.fitness).toBeLessThan(1);
    expect(res.replay.soundTermination).toBe(false);
  });

  test("falsifier: armed redo under cooldown ladder re-queues as redo (never silent exit)", async () => {
    // Antigravity: the re-queue path must restore armed-loop state BEFORE the
    // cooldown sleep; otherwise the unarmed τ_exit fires while the redo cools
    // down and the loop silently exits with tokens stranded in loopChoice.
    const powl: PowlNode = {
      kind: "loop",
      id: "Lcd",
      maxIterations: 2,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    let redoAttempts = 0;
    const res = await executePowlWithTokenReplay(
      powl,
      async (t) => {
        if (t.activityId === "redo") {
          redoAttempts += 1;
          if (redoAttempts === 1) {
            return { ok: false, transportBackpressure: true, exitCode: 1, detail: "429" };
          }
          return { ok: true, exitCode: 0 };
        }
        return { ok: true, exitCode: 0, redo: t.activityId === "do" };
      },
      { backpressureCooldownMs: 5 }
    );
    expect(redoAttempts).toBe(2); // re-queued through the cooldown, not exited
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.remaining).toBe(0);
    expect(res.replay.missing).toBe(0);
  });

  test("falsifier: backpressure re-queue with sibling in flight (WIP=2) conserves tokens", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "concurrent-bp",
      children: [
        { kind: "activity", id: "a1", label: "A1", objectType: "Artifact" },
        { kind: "activity", id: "a2", label: "A2", objectType: "Artifact" }
      ],
      order: []
    };
    const a1Attempts = { n: 0 };
    const res = await executePowlWithTokenReplay(
      powl,
      async (t) => {
        if (t.activityId === "a1") {
          a1Attempts.n += 1;
          if (a1Attempts.n === 1) {
            return { ok: false, transportBackpressure: true, exitCode: 1, detail: "503" };
          }
        }
        return { ok: true, exitCode: 0 };
      },
      { initialWip: 2, maxWip: 2 }
    );
    expect(a1Attempts.n).toBe(2); // re-queued once, then succeeded
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
  });
});

describe("A15 wave-6 falsifiers (interleaved cooldown, armed exhaustion under ladder, LIFO order)", () => {
  test("falsifier: BOTH siblings backpressure under WIP=2 + cooldown ladder — conservation and termination", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "p1-bp",
      children: [
        { kind: "activity", id: "a1", label: "A1", objectType: "Artifact" },
        { kind: "activity", id: "a2", label: "A2", objectType: "Artifact" }
      ],
      order: []
    };
    const attempts = new Map<string, number>();
    const res = await executePowlWithTokenReplay(
      powl,
      async (t) => {
        const key = t.activityId ?? t.id;
        const n = (attempts.get(key) ?? 0) + 1;
        attempts.set(key, n);
        if (n === 1) {
          return { ok: false, transportBackpressure: true, exitCode: 1, errorSignature: `BP_${t.id}`, detail: "429" };
        }
        return { ok: true, exitCode: 0 };
      },
      { initialWip: 2, maxWip: 2, backpressureCooldownMs: 2 }
    );
    expect(attempts.get("a1")).toBe(2);
    expect(attempts.get("a2")).toBe(2);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.missing).toBe(0);
  });

  test("falsifier: armed redo exhausts budget UNDER the cooldown ladder — conservation with zero phantom missing", async () => {
    const powl: PowlNode = {
      kind: "loop",
      id: "p2-arm",
      maxIterations: 5,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    let redoAttempts = 0;
    const res = await executePowlWithTokenReplay(
      powl,
      async (t) => {
        if (t.activityId === "redo") {
          redoAttempts += 1;
          return { ok: false, transportBackpressure: true, exitCode: 1, errorSignature: "BP_ARMED_W6", detail: "429" };
        }
        return { ok: true, exitCode: 0, redo: t.activityId === "do" };
      },
      { maxRetriesPerSignature: 2, backpressureCooldownMs: 2 }
    );
    expect(res.refusalCode).toBe("RETRY_BUDGET_EXHAUSTED");
    expect(tokenConservationHolds(res.replay)).toBe(true);
    // Exhaustion path restores reserved tokens via consumed-pairing: no phantom sink missing.
    expect(res.replay.missing).toBe(0);
    expect(res.replay.soundTermination).toBe(false);
  });

  test("falsifier: Saga unwind is LIFO — later commit compensates before earlier commit", async () => {
    const net: WorkflowNetJson = {
      places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }, { id: "p3" }],
      transitions: [
        { id: "t_a", label: "A", activityId: "A", silent: false },
        { id: "t_c", label: "C", activityId: "C", silent: false },
        { id: "t_b", label: "B", activityId: "B", silent: false }
      ],
      pre: { t_a: ["p0"], t_c: ["p1"], t_b: ["p2"] },
      post: { t_a: ["p1"], t_c: ["p2"], t_b: ["p3"] },
      sourcePlace: "p0",
      sinkPlace: "p3"
    };
    const compOrder: string[] = [];
    const res = await executeTransactionalLifecycle(
      net,
      {
        A: { run: async () => ({ ok: true }), compensate: async () => { compOrder.push("A"); } },
        C: { run: async () => ({ ok: true }), compensate: async () => { compOrder.push("C"); } },
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.refusalCode).toBe("STEP_REFUSED");
    expect(compOrder).toEqual(["C", "A"]); // strictly LIFO
    expect(res.compensatedCount).toBe(2);
    expect(res.compensationFailures).toBe(0);
  });
});

describe("A15 falsifiers — XOR choice under backpressure re-queue", () => {
  test("falsifier: XOR branch backpressure under WIP=2 returns the choice token — no strand, no double-produce", async () => {
    // Antigravity: the re-queue path must return tokens to the XOR choice place
    // (shared pre of both branches) so the free choice re-resolves. Stranding it
    // would leave remaining >= 1 (fitness < 1, unsound); double-producing it would
    // let BOTH branches complete, violating XOR semantics.
    const powl: PowlNode = {
      kind: "partial_order",
      id: "root-bp-xor",
      children: [
        { kind: "activity", id: "warm1", label: "W1", objectType: "Artifact" },
        { kind: "activity", id: "warm2", label: "W2", objectType: "Artifact" },
        {
          kind: "xor",
          id: "Xbp",
          branches: [
            { kind: "activity", id: "xa", label: "XA", objectType: "Artifact" },
            { kind: "activity", id: "xb", label: "XB", objectType: "Artifact" }
          ]
        }
      ],
      order: [
        ["warm1", "Xbp"],
        ["warm2", "Xbp"]
      ]
    };
    const attempts = new Map<string, number>();
    const okFired: string[] = [];
    const res = await executePowlWithTokenReplay(
      powl,
      async (t) => {
        const key = t.activityId ?? t.id;
        attempts.set(key, (attempts.get(key) ?? 0) + 1);
        if (key === "xa") {
          // xa wins the XOR free choice (first compiled branch): backpressure the
          // winner so the choice-token re-queue path is genuinely exercised.
          const n = attempts.get("xa") ?? 0;
          if (n === 1) {
            return { ok: false, transportBackpressure: true, exitCode: 1, errorSignature: "BP_XA", detail: "429" };
          }
        }
        okFired.push(key);
        return { ok: true, exitCode: 0 };
      },
      { initialWip: 2, maxWip: 2 }
    );
    // XOR semantics survive the re-queue: exactly one branch ever committed.
    const xorCommitted = okFired.filter((x) => x === "xa" || x === "xb");
    expect(xorCommitted).toHaveLength(1);
    // Witnessed firing (anti-vacuity): the backpressure must actually have fired
    // and re-queued — total XOR-branch executor invocations exceed the single commit.
    const xorAttempts = (attempts.get("xa") ?? 0) + (attempts.get("xb") ?? 0);
    expect(xorAttempts).toBeGreaterThanOrEqual(2);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    // The re-queued choice token must not strand: the run must still terminate soundly.
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
  });
});

describe("A15 wave-7 falsifiers (live-writer refusal must not race compensations or lifecycle rollback)", () => {
  test("falsifier: ROLLBACK_FAILED live writer skips Saga unwind and lifecycle rollback — machine-readable incompleteness", async () => {
    // Antigravity: pre-fix, failReturn ran LIFO compensations and the lifecycle
    // savepoint rollback even on the ROLLBACK_FAILED path — where runWithTimeout has
    // PROVEN the step executor is still running. Both would race the live writer:
    // the exact concurrent-workspace-corruption class the settle guard refuses.
    const ws = mkdtempSync(join(tmpdir(), "powl-a15-zombie-"));
    let releaseZombie: (() => void) | undefined;
    try {
      writeFileSync(join(ws, "state.txt"), "original\n", "utf8");
      const net: WorkflowNetJson = {
        places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }],
        transitions: [
          { id: "t_a", label: "A", activityId: "A", silent: false },
          { id: "t_z", label: "Z", activityId: "Z", silent: false }
        ],
        pre: { t_a: ["p0"], t_z: ["p1"] },
        post: { t_a: ["p1"], t_z: ["p2"] },
        sourcePlace: "p0",
        sinkPlace: "p2"
      };
      const compensations: string[] = [];
      const res = await executeTransactionalLifecycle(
        net,
        {
          A: {
            run: async () => ({ ok: true }),
            compensate: async () => {
              compensations.push("A");
            }
          },
          Z: {
            timeoutMs: 20,
            abortGraceMs: 30,
            run: async () => {
              // Ignores AbortSignal; still running when the grace window expires.
              writeFileSync(join(ws, "zombie-write.txt"), "live writer\n", "utf8");
              await new Promise<void>((resolve) => {
                releaseZombie = resolve;
              });
              return { ok: true };
            }
          }
        },
        { workspaceDir: ws, lifecycleSavepoint: true, maxWallClockMs: 10_000 }
      );
      releaseZombie?.();

      expect(res.ok).toBe(false);
      expect(res.standing).toBe("REFUSED");
      expect(res.refusalCode).toBe("ROLLBACK_FAILED");
      // Fail-closed: no compensation executed against the still-running writer.
      expect(compensations).toEqual([]);
      expect(res.compensatedCount).toBe(0);
      expect(res.compensationFailures).toBe(0);
      expect(res.compensationSkippedCount).toBe(1);
      const skipped = res.events.filter(
        (e) =>
          e.type === "transition_compensated" &&
          e.attributes.some((a) => a.name === "status" && a.value === "skipped")
      );
      expect(skipped).toHaveLength(1);
      expect(skipped[0]!.attributes.some((a) => a.name === "transition" && a.value === "t_a")).toBe(true);
      // Lifecycle savepoint disposed WITHOUT rolling back over the live writer.
      expect(res.rolledBackCount).toBe(0);
      expect(res.events.some((e) => e.type === "lifecycle_rollback_skipped")).toBe(true);
      expect(res.events.some((e) => e.type === "workspace_rolled_back")).toBe(false);
      // Refusing rollback accepts the zombie's late write rather than corrupting the
      // snapshot baseline (same semantics as the orchestrator's ROLLBACK_FAILED path).
      expect(existsSync(join(ws, "zombie-write.txt"))).toBe(true);
      // Failing step's reserved tokens restored; committed step's post token remains
      // (honest uncompensated residue in finalMarking, not a fabricated initial state).
      expect(res.finalMarking).toEqual({ p1: 1 });
    } finally {
      releaseZombie?.();
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("falsifier: settled timeout (cooperative) still unwinds compensations — skip path is ROLLBACK_FAILED-only", async () => {
    // Boundary check: the skip branch must fire ONLY for a proven live writer. A
    // step that settles within grace yields STEP_TIMEOUT -> normal Saga unwind.
    const ws = mkdtempSync(join(tmpdir(), "powl-a15-coop-"));
    try {
      const net: WorkflowNetJson = {
        places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }],
        transitions: [
          { id: "t_a", label: "A", activityId: "A", silent: false },
          { id: "t_s", label: "S", activityId: "S", silent: false }
        ],
        pre: { t_a: ["p0"], t_s: ["p1"] },
        post: { t_a: ["p1"], t_s: ["p2"] },
        sourcePlace: "p0",
        sinkPlace: "p2"
      };
      const compensations: string[] = [];
      const res = await executeTransactionalLifecycle(
        net,
        {
          A: {
            run: async () => ({ ok: true }),
            compensate: async () => {
              compensations.push("A");
            }
          },
          S: {
            timeoutMs: 20,
            abortGraceMs: 500,
            run: async (_t, ctx) => {
              if (ctx.attempt === 1) {
                // Settles within grace on abort -> STEP_TIMEOUT -> retry, unwind still safe.
                await new Promise<void>((resolve) => {
                  ctx.signal.addEventListener("abort", () => resolve(), { once: true });
                });
                return { ok: false, retryable: false, detail: "aborted cooperatively" };
              }
              return { ok: false, retryable: false, detail: "hard refusal" };
            }
          }
        },
        { workspaceDir: ws, lifecycleSavepoint: true, maxWallClockMs: 10_000 }
      );
      expect(res.refusalCode).toBe("STEP_REFUSED");
      expect(compensations).toEqual(["A"]); // unwind ran: settled timeout is safe
      expect(res.compensatedCount).toBe(1);
      expect(res.compensationSkippedCount).toBe(0);
      expect(res.events.some((e) => e.type === "lifecycle_rollback_skipped")).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("A15 wave-8 falsifiers (oneof branch re-queue, unwind continuation, timeout exhaustion conservation)", () => {
  test("falsifier: oneof branch backpressure re-queue must NOT re-resolve the consumed FOND gate", async () => {
    // Antigravity: the oneof gate (silent τ) consumed the shared choice token before the
    // branch activity ran. A backpressured branch re-queues at its branchStart place —
    // if the restore minted the token at the SHARED start place instead, the gate would
    // fire a second control_surface_resolved (or escalate), violating FOND determinism.
    let branchAttempts = 0;
    let resolutions = 0;
    const powl: PowlNode = {
      kind: "oneof",
      id: "Ofbp",
      reason: "env-undecidable",
      branches: [
        { kind: "activity", id: "oa", label: "OA", objectType: "Artifact" },
        { kind: "activity", id: "ob", label: "OB", objectType: "Artifact" }
      ]
    };
    const res = await executePowlWithTokenReplay(
      powl,
      async (t) => {
        if (t.activityId === "oa") {
          branchAttempts += 1;
          if (branchAttempts === 1) {
            return { ok: false, transportBackpressure: true, exitCode: 1, errorSignature: "BP_ONEOF", detail: "429" };
          }
        }
        return { ok: true, exitCode: 0 };
      },
      { resolveOneOf: () => 0 }
    );
    expect(branchAttempts).toBe(2); // re-queued once, then committed
    resolutions = res.ocel.events.filter((e) => e.type === "control_surface_resolved").length;
    expect(resolutions).toBe(1); // gate resolved exactly once despite the re-queue
    expect(res.controlSurfaceEscalations).toHaveLength(0);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
  });

  test("falsifier: Saga unwind CONTINUES past a throwing mid-unwind compensation to unwind earlier commits", async () => {
    // Antigravity: if the unwind loop aborted on first compensation failure, earlier
    // committed steps would silently keep their effects while compensationFailures
    // stays 1 — a partial unwind indistinguishable from a complete one.
    const net: WorkflowNetJson = {
      places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }, { id: "p3" }],
      transitions: [
        { id: "t_a", label: "A", activityId: "A", silent: false },
        { id: "t_c", label: "C", activityId: "C", silent: false },
        { id: "t_b", label: "B", activityId: "B", silent: false }
      ],
      pre: { t_a: ["p0"], t_c: ["p1"], t_b: ["p2"] },
      post: { t_a: ["p1"], t_c: ["p2"], t_b: ["p3"] },
      sourcePlace: "p0",
      sinkPlace: "p3"
    };
    const compOrder: string[] = [];
    const res = await executeTransactionalLifecycle(
      net,
      {
        A: { run: async () => ({ ok: true }), compensate: async () => { compOrder.push("A"); } },
        C: {
          run: async () => ({ ok: true }),
          compensate: async () => {
            compOrder.push("C");
            throw new Error("undo backend down");
          }
        },
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(compOrder).toEqual(["C", "A"]); // LIFO AND continuation past the failure
    expect(res.compensatedCount).toBe(1); // A still compensated
    expect(res.compensationFailures).toBe(1); // C's failure machine-readable
    const failed = res.events.filter(
      (e) => e.type === "transition_compensated" && e.attributes.some((a) => a.name === "status" && a.value === "failed")
    );
    expect(failed).toHaveLength(1);
    const okComps = res.events.filter(
      (e) => e.type === "transition_compensated" && e.attributes.some((a) => a.name === "status" && a.value === "ok")
    );
    expect(okComps).toHaveLength(1);
    expect(okComps[0]!.attributes.some((a) => a.name === "transition" && a.value === "t_a")).toBe(true);
  });

  test("falsifier: settling STEP_TIMEOUT retry exhaustion conserves tokens (no phantom missing after rollback)", async () => {
    // Boundary: workspaceDir + stepTimeout + settle-within-grace makes the failure
    // retryable through the ROLLBACK path (not transportBackpressure). Exhausting the
    // budget on the second timeout must restore reserved tokens via the consumed-pairing
    // path so p+m = c+r holds with zero phantom sink missing.
    const ws = mkdtempSync(join(tmpdir(), "powl-a15-timeout-exhaust-"));
    try {
      let attempts = 0;
      const res = await executePowlWithTokenReplay(
        { kind: "activity", id: "slow", label: "Slow", objectType: "Artifact" },
        async () => {
          attempts += 1;
          await new Promise((r) => setTimeout(r, 60)); // settles within default 250ms grace
          return { ok: false, exitCode: 1, detail: "still slow" };
        },
        { workspaceDir: ws, stepTimeoutMs: 20, maxRetriesPerSignature: 1 }
      );
      expect(attempts).toBe(2); // first timeout re-queued, second exhausted the budget
      expect(res.refusalCode).toBe("RETRY_BUDGET_EXHAUSTED");
      expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
      expect(res.ocel.events.some((e) => e.type === "retry_budget_exhausted")).toBe(true);
      expect(res.ocel.events.some((e) => e.type === "workspace_rolled_back")).toBe(true);
      expect(tokenConservationHolds(res.replay)).toBe(true);
      expect(res.replay.missing).toBe(0);
      expect(res.replay.fitness).toBeLessThan(1);
      expect(res.replay.soundTermination).toBe(false);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});
