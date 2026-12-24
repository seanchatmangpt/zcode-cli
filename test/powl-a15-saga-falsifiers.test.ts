import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkflowNetJson } from "../src/compliance/conformance.ts";
import {
  captureWorkspaceSnapshot,
  executeTransactionalLifecycle,
  TransactionalRollbackError
} from "../src/compliance/transactional-net.ts";
import {
  executePowlWithTokenReplay,
  pruneDeadPowlRoutes,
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

describe("A15 wave-5 falsifiers (redo saturation boundary, discharge idempotence, partial debt, DEADLOCK unwind)", () => {
  test("falsifier: unconditional redo demand still terminates at exactly maxIterations do-completions", async () => {
    // Antigravity: allowRedo = pendingRedo && done < maxIt is the livelock guard. If the
    // boundary ever loosens (e.g. `<=`), an executor demanding redo on EVERY do completion
    // would re-enter the loop past maxIterations and never exit. Saturation at the last
    // completion must fire τ_exit even while pendingRedo is still armed.
    const powl: PowlNode = {
      kind: "loop",
      id: "Lsat",
      maxIterations: 2,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    const fired: string[] = [];
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      fired.push(t.activityId!);
      return { ok: true, exitCode: 0, redo: t.activityId === "do" };
    });
    expect(fired.filter((x) => x === "do")).toHaveLength(2);
    expect(fired.filter((x) => x === "redo")).toHaveLength(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
    expect(tokenConservationHolds(res.replay)).toBe(true);
  });

  test("falsifier: dual-field discharge of the same cure id is idempotent (exactly one discharge)", async () => {
    // Antigravity: dischargeCureObligations must skip already-discharged ledger entries.
    // If the discharged guard were dropped, naming one cure id via BOTH
    // dischargesCureObligationId and dischargesCureObligations would double-count
    // cureObligationDischarged (1 issue vs 2 discharges) and falsely break the
    // voucherDebt invariant on a fully settled run.
    const res = await executePowlWithTokenReplay(
      { kind: "activity", id: "solo", label: "Solo", objectType: "Artifact" },
      async () => ({
        ok: true,
        exitCode: 0,
        provisionalVoucher: { voucherId: "v1", cureObligationId: "d1", reason: "provisional write" },
        dischargesCureObligationId: "d1",
        dischargesCureObligations: ["d1"]
      })
    );
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.voucherDebt.voucherIssued).toBe(1);
    expect(res.voucherDebt.cureObligationDischarged).toBe(1);
    expect(res.voucherDebt.openCureObligations).toEqual([]);
    expect(res.voucherDebt.invariantHolds).toBe(true);
    expect(res.ocel.events.filter((e) => e.type === "voucher_issued")).toHaveLength(1);
    expect(res.ocel.events.filter((e) => e.type === "cure_obligation_discharged")).toHaveLength(1);
    expect(res.ocel.events.some((e) => e.type === "cure_obligation_unsettled")).toBe(false);
    expect(tokenConservationHolds(res.replay)).toBe(true);
  });

  test("falsifier: partially discharged voucher debt degrades soundness at fitness = 1", async () => {
    // Boundary: token fitness and debt settlement are orthogonal. Two vouchers issued
    // across a sequential run with only the first discharged must leave fitness = 1
    // (tokens fully conserved) while soundTermination = false with refusalCode
    // UNSETTLED_CURE_OBLIGATION_DEBT naming ONLY the open obligation.
    const powl: PowlNode = {
      kind: "partial_order",
      id: "debt-po",
      children: [
        { kind: "activity", id: "a1", label: "A1", objectType: "Artifact" },
        { kind: "activity", id: "a2", label: "A2", objectType: "Artifact" }
      ],
      order: [["a1", "a2"]]
    };
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      if (t.activityId === "a1") {
        return {
          ok: true,
          exitCode: 0,
          provisionalVoucher: { voucherId: "v1", cureObligationId: "d1" }
        };
      }
      return {
        ok: true,
        exitCode: 0,
        provisionalVoucher: { voucherId: "v2", cureObligationId: "d2" },
        dischargesCureObligationId: "d1"
      };
    });
    expect(res.replay.fitness).toBe(1);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
    expect(res.voucherDebt.voucherIssued).toBe(2);
    expect(res.voucherDebt.cureObligationDischarged).toBe(1);
    expect(res.voucherDebt.openCureObligations).toEqual(["d2"]);
    expect(res.voucherDebt.invariantHolds).toBe(false);
    expect(res.replay.soundTermination).toBe(false);
    expect(res.refusalCode).toBe("UNSETTLED_CURE_OBLIGATION_DEBT");
    const unsettled = res.ocel.events.find((e) => e.type === "cure_obligation_unsettled");
    expect(unsettled?.attributes.find((a) => a.name === "open_obligations")?.value).toBe("d2");
  });

  test("falsifier: DEADLOCK after committed compensable steps unwinds the Saga (BLOCKED, LIFO)", async () => {
    // Antigravity: DEADLOCK is the only lifecycle refusal class with zero prior
    // falsifier coverage (SILENT_CYCLE/STEP_REFUSED/ROLLBACK_FAILED covered). A net
    // whose last transition waits on a place that can never receive another token must
    // detect the deadlock BEFORE any hang, unwind committed compensable steps LIFO,
    // and return standing BLOCKED with an honest finalMarking (committed post token).
    // The deadlock is marking-level, not structural: normalizeWorkflowNet lawfully
    // refuses structurally unreachable places (van der Aalst WF-net precondition), so
    // the fixture uses a cycle-wait — t_c needs p1 AND p2, but t_b consumes p1 and can
    // never fire again once p1 is spent. Every place stays reachable from p0.
    const net: WorkflowNetJson = {
      places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }, { id: "p_sink" }],
      transitions: [
        { id: "t_a", label: "A", activityId: "A", silent: false },
        { id: "t_b", label: "B", activityId: "B", silent: false },
        { id: "t_c", label: "C", activityId: "C", silent: false }
      ],
      pre: { t_a: ["p0"], t_b: ["p1"], t_c: ["p1", "p2"] },
      post: { t_a: ["p1"], t_b: ["p2"], t_c: ["p_sink"] },
      sourcePlace: "p0",
      sinkPlace: "p_sink"
    };
    const compOrder: string[] = [];
    const res = await executeTransactionalLifecycle(
      net,
      {
        A: {
          run: async () => ({ ok: true }),
          compensate: async (_t, ctx) => {
            compOrder.push(`t_a:${ctx.reason}`);
          }
        },
        B: async () => ({ ok: true }),
        C: async () => ({ ok: true })
      },
      { maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.standing).toBe("BLOCKED");
    expect(res.refusalCode).toBe("DEADLOCK");
    expect(res.attemptsExecuted).toBe(2); // t_a and t_b ran; t_c was never enabled
    expect(compOrder).toEqual(["t_a:DEADLOCK"]); // LIFO unwind ran on the BLOCKED path
    expect(res.compensatedCount).toBe(1);
    expect(res.compensationFailures).toBe(0);
    expect(res.compensationSkippedCount).toBe(0);
    const refused = res.events.find(
      (e) => e.type === "transition_refused" && e.attributes.some((a) => a.name === "reason" && a.value === "DEADLOCK")
    );
    expect(refused).toBeDefined();
    expect(res.finalMarking).toEqual({ p2: 1 }); // honest committed residue, not fabricated initial state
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

  test("falsifier: STEP_REFUSED refusal event carries machine-readable reason code", async () => {
    // Antigravity: pre-fix, the non-retryable STEP_REFUSED transition_refused event
    // omitted the `reason` attribute — every sibling refusal (DEADLOCK,
    // MISSING_STEP_HANDLER, ROLLBACK_FAILED) carries the typed code, so a consumer
    // filtering lifecycle refusal events by `reason` silently missed STEP_REFUSED.
    const res = await executeTransactionalLifecycle(
      seqNet,
      {
        A: async () => ({ ok: true }),
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.refusalCode).toBe("STEP_REFUSED");
    const refused = res.events.filter(
      (e) => e.type === "transition_refused" && e.attributes.some((a) => a.name === "transition" && a.value === "t_b")
    );
    expect(refused).toHaveLength(1);
    expect(refused[0]!.attributes.some((a) => a.name === "reason" && a.value === "STEP_REFUSED")).toBe(true);
  });

  test("falsifier: MISSING_STEP_HANDLER refusal event carries machine-readable reason code", async () => {
    // Antigravity (wave-10 probe court): pre-fix, the MISSING_STEP_HANDLER
    // transition_refused event carried only `transition` + `detail` — the last
    // refusal class without the typed `reason` attribute in its event stream
    // (STEP_REFUSED was fixed in wave-8; this sibling site was missed). A
    // consumer filtering lifecycle refusal events by `reason` silently missed it.
    const res = await executeTransactionalLifecycle(
      seqNet,
      { A: async () => ({ ok: true }) }, // no handler configured for B
      { maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.standing).toBe("BLOCKED");
    expect(res.refusalCode).toBe("MISSING_STEP_HANDLER");
    // Honest committed residue: t_a committed, t_b never ran.
    expect(res.finalMarking).toEqual({ p1: 1 });
    const refused = res.events.filter(
      (e) => e.type === "transition_refused" && e.attributes.some((a) => a.name === "transition" && a.value === "t_b")
    );
    expect(refused).toHaveLength(1);
    expect(refused[0]!.attributes.some((a) => a.name === "reason" && a.value === "MISSING_STEP_HANDLER")).toBe(true);
    expect(refused[0]!.attributes.some((a) => a.name === "detail" && a.value.includes("No step handler"))).toBe(true);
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

describe("A15 wave-9 falsifiers (rollback empty-dir fidelity — witnessed firing for collectPruneEmptyDirs)", () => {
  test("falsifier: rollback preserves snapshot-time empty dirs and removes step-created ones", () => {
    // Pre-fix, the prune pass treated every empty directory as deletable and no
    // pass recreated snapshot-time empty dirs: a step that rmdir'd a pre-existing
    // empty dir left the post-rollback tree diverging from the snapshot with no
    // file-manifest trace, and the post-rollback isDirty() integrity check (which
    // now counts empty dirs) would refuse with ROLLBACK_FAILED instead of sealing.
    const ws = mkdtempSync(join(tmpdir(), "powl-a15-emptydir-"));
    try {
      writeFileSync(join(ws, "tracked.txt"), "seed");
      mkdirSync(join(ws, "keep-empty"), { recursive: true });
      const snap = captureWorkspaceSnapshot(ws);
      try {
        // Step mutations: delete the snapshot-time empty dir; create a fresh
        // empty subtree (parent + leaf, both invisible to the file manifest).
        rmSync(join(ws, "keep-empty"), { recursive: true, force: true });
        mkdirSync(join(ws, "step-created", "nested-empty"), { recursive: true });
        snap.rollback("falsifier_empty_dir", "t_empty", true);
        expect(existsSync(join(ws, "keep-empty"))).toBe(true);
        expect(existsSync(join(ws, "step-created", "nested-empty"))).toBe(false);
        expect(existsSync(join(ws, "step-created"))).toBe(false);
        expect(existsSync(join(ws, "tracked.txt"))).toBe(true);
      } finally {
        snap.dispose();
      }
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("falsifier: empty-dir-only mutation is dirty — rollbackOnDirty=false refuses instead of silent clean pass", () => {
    // Boundary: deleting ONLY a snapshot-time empty dir leaves the file manifest
    // byte-identical. Pre-fix, isDirty() read clean and a rollbackOnDirty=false
    // lease silently disposed the savepoint with the deletion left standing;
    // post-fix the empty-dir delta participates in dirtiness and must refuse.
    const ws = mkdtempSync(join(tmpdir(), "powl-a15-emptydir-dirty-"));
    try {
      writeFileSync(join(ws, "tracked.txt"), "seed");
      mkdirSync(join(ws, "prior-empty"), { recursive: true });
      const snap = captureWorkspaceSnapshot(ws);
      try {
        rmSync(join(ws, "prior-empty"), { recursive: true, force: true });
        let caught: unknown;
        try {
          snap.rollback("falsifier_empty_dirty", "t_empty_dirty", false);
        } catch (err) {
          caught = err;
        }
        expect(caught instanceof TransactionalRollbackError).toBe(true);
        expect((caught as TransactionalRollbackError).code).toBe("DIRTY_TIMEOUT_REFUSED");
        expect(existsSync(join(ws, "prior-empty"))).toBe(false); // refusal leaves the tree untouched
      } finally {
        snap.dispose();
      }
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("A15 wave-10 falsifiers (bounded Saga unwind — compensationTimeoutMs wired to runCompensationGuarded)", () => {
  test("falsifier: compensation hanging past its budget stops the unwind, skips earlier commits, and skips lifecycle rollback (live writer)", async () => {
    // Antigravity: pre-fix, compensationTimeoutMs was declared but inert — failReturn
    // awaited compensations bare, so a hung compensation hung the whole lifecycle
    // forever (the option could never refuse = admission_vacuous). Post-fix the guard
    // bounds it: the still-running compensation is a live writer, the unwind must not
    // proceed past it, and rolling the lifecycle savepoint over it would race the
    // writer — the exact concurrent-corruption class the settle guards refuse.
    const ws = mkdtempSync(join(tmpdir(), "powl-a15-comp-hang-"));
    try {
      writeFileSync(join(ws, "state.txt"), "original\n", "utf8");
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
      const ran: string[] = [];
      const res = await executeTransactionalLifecycle(
        net,
        {
          A: {
            run: async () => ({ ok: true }),
            compensate: async () => {
              ran.push("A"); // earlier commit: must NEVER run (unwind stops at C)
            }
          },
          C: {
            run: async () => ({ ok: true }),
            compensate: async () => {
              ran.push("C:start");
              await new Promise<void>(() => {}); // hangs forever: never settles
            }
          },
          B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
        },
        {
          workspaceDir: ws,
          lifecycleSavepoint: true,
          compensationTimeoutMs: 30,
          maxWallClockMs: 10_000
        }
      );
      expect(res.ok).toBe(false);
      expect(res.standing).toBe("REFUSED");
      expect(res.refusalCode).toBe("STEP_REFUSED");
      // The hang must be bounded: this test returning at all proves the option refuses.
      expect(ran).toEqual(["C:start"]); // unwind stopped past C; A skipped
      expect(res.compensatedCount).toBe(0);
      expect(res.compensationFailures).toBe(0);
      expect(res.compensationSkippedCount).toBe(2); // C (unsettled) + A (earlier)
      const skipped = res.events.filter(
        (e) =>
          e.type === "transition_compensated" &&
          e.attributes.some((a) => a.name === "status" && a.value === "skipped")
      );
      expect(skipped).toHaveLength(2);
      expect(skipped[0]!.attributes.some((a) => a.name === "transition" && a.value === "t_c")).toBe(true);
      expect(skipped[0]!.attributes.some((a) => a.name === "detail" && a.value.includes("live writer"))).toBe(true);
      expect(skipped[1]!.attributes.some((a) => a.name === "transition" && a.value === "t_a")).toBe(true);
      // Exactly ONE workspace rollback: B's per-step atomic rollback (mandatory before
      // the unwind). A lifecycle-savepoint rollback over the hung compensation would
      // race the live writer and show up as a SECOND workspace_rolled_back event.
      expect(res.rolledBackCount).toBe(1);
      expect(res.events.filter((e) => e.type === "workspace_rolled_back")).toHaveLength(1);
      expect(res.events.some((e) => e.type === "lifecycle_rollback_skipped")).toBe(true);
      // Honest committed residue in finalMarking, not a fabricated initial state.
      expect(res.finalMarking).toEqual({ p2: 1 });
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("falsifier: compensation settling AFTER its budget counts as a failure and the unwind CONTINUES to earlier commits", async () => {
    // Boundary: late-settled is a failure per the compensationFailures contract
    // ("threw or exceeded compensationTimeoutMs"), but unlike an unsettled live
    // writer it is safe to continue unwinding earlier commits (wave-8 law).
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
            await new Promise((r) => setTimeout(r, 40)); // settles after the 15ms budget
          }
        },
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { compensationTimeoutMs: 15, maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.refusalCode).toBe("STEP_REFUSED");
    expect(compOrder).toEqual(["C", "A"]); // LIFO continued past the late compensation
    expect(res.compensatedCount).toBe(1); // A
    expect(res.compensationFailures).toBe(1); // C exceeded the budget
    expect(res.compensationSkippedCount).toBe(0);
    const failed = res.events.filter(
      (e) =>
        e.type === "transition_compensated" &&
        e.attributes.some((a) => a.name === "status" && a.value === "failed")
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]!.attributes.some((a) => a.name === "detail" && a.value.includes("exceeded compensationTimeoutMs=15"))).toBe(true);
  });

  test("falsifier: fast-throwing compensation under a budget still counts as failed (guard preserves the error)", async () => {
    // Antigravity: a naive guard wiring that drops the settled error would reclassify
    // a fast-throwing compensation as "ok" whenever compensationTimeoutMs is set —
    // silently contradicting the unset-budget legacy accounting (wave-4 falsifier).
    const res = await executeTransactionalLifecycle(
      seqNet,
      {
        A: {
          run: async () => ({ ok: true }),
          compensate: async () => {
            throw new Error("undo backend down");
          }
        },
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { compensationTimeoutMs: 500, maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.refusalCode).toBe("STEP_REFUSED");
    expect(res.compensatedCount).toBe(0);
    expect(res.compensationFailures).toBe(1);
    const failed = res.events.filter(
      (e) =>
        e.type === "transition_compensated" &&
        e.attributes.some((a) => a.name === "status" && a.value === "failed")
    );
    expect(failed).toHaveLength(1);
    expect(failed[0]!.attributes.some((a) => a.name === "detail" && a.value.includes("undo backend down"))).toBe(true);
  });

  test("falsifier: bounded unwind stays LIFO and machine-complete on the happy path (budget set, all compensations fast)", async () => {
    // Boundary: wiring the guard must not degrade the clean unwind (ok accounting
    // and strict LIFO order identical to the unset-budget path).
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
      { compensationTimeoutMs: 100, maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.refusalCode).toBe("STEP_REFUSED");
    expect(compOrder).toEqual(["C", "A"]);
    expect(res.compensatedCount).toBe(2);
    expect(res.compensationFailures).toBe(0);
    expect(res.compensationSkippedCount).toBe(0);
    const okComps = res.events.filter(
      (e) =>
        e.type === "transition_compensated" &&
        e.attributes.some((a) => a.name === "status" && a.value === "ok")
    );
    expect(okComps).toHaveLength(2);
  });
});

describe("A15 wave-11 falsifiers (AIMD double-backpressure ladder; mixed unwind continuation+stop accounting)", () => {
  test("falsifier: armed redo survives TWO consecutive backpressures through the cooldown ladder and recovers to fitness 1", async () => {
    // Antigravity: existing boundaries cover single-backpressure recovery and
    // backpressure-until-budget-exhaustion. This boundary walks the AIMD ladder
    // attempts 1->2 (waitMs base*2^(attempt-1)) with the loop STILL armed after the
    // first re-queue: armedLoopsReservedBy restore must be idempotent across two
    // consecutive re-queues, and the armed-loop state must survive both cooldowns so
    // the redo re-queues as a redo (never a silent τ_exit) and the run reaches
    // sound termination with p+m = c+r.
    const powl: PowlNode = {
      kind: "loop",
      id: "Ldbl",
      maxIterations: 2,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    let redoAttempts = 0;
    let doCompletions = 0;
    const res = await executePowlWithTokenReplay(
      powl,
      async (t) => {
        if (t.activityId === "do") {
          doCompletions += 1;
          return { ok: true, exitCode: 0, redo: doCompletions === 1 };
        }
        redoAttempts += 1;
        if (redoAttempts <= 2) {
          return { ok: false, transportBackpressure: true, exitCode: 1, errorSignature: "BP_DOUBLE", detail: "429" };
        }
        return { ok: true, exitCode: 0 };
      },
      { backpressureCooldownMs: 5 }
    );
    expect(redoAttempts).toBe(3); // BP -> BP -> success through the ladder
    expect(doCompletions).toBe(2); // loop body re-entered after the redo finally landed
    const backoffs = res.ocel.events.filter((e) => e.type === "wip_backoff");
    expect(backoffs.length).toBe(2); // both re-queues witnessed, ladder did not reset to success on re-queue
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.refusalCode).toBeUndefined();
  });

  test("falsifier: compensation hanging past budget then THROWING during grace = timeout_settled WITH preserved error; unwind continues", async () => {
    // Composed cell (wave-13): wave-10 covers late-settle with NO error (budget exceeded,
    // error undefined) and wave-8 covers fast-throw under budget (completed-with-error).
    // This boundary walks the third cell — hang past compensationTimeoutMs, then reject
    // DURING the grace window — exercising runCompensationGuarded's timeout_settled
    // error-preservation branch: the receipt must name BOTH the budget overrun AND the
    // thrown message (dropping either is silent accounting drift), and per the wave-8 law
    // a settled failure must not stop the unwind (earlier commits still compensated).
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
            // Hang past the 20ms budget, then throw INSIDE the 200ms grace window:
            // settled-but-late WITH an error.
            await new Promise((r) => setTimeout(r, 60));
            throw new Error("grace-window undo failure");
          }
        },
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { compensationTimeoutMs: 20, abortGraceMs: 200, maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.refusalCode).toBe("STEP_REFUSED");
    // LIFO continued past the late failure to the earlier commit (settled ≠ live writer).
    expect(compOrder).toEqual(["C", "A"]);
    expect(res.compensatedCount).toBe(1); // A
    expect(res.compensationFailures).toBe(1); // C (budget overrun)
    expect(res.compensationSkippedCount).toBe(0); // settled during grace: NOT a live writer
    const failed = res.events.filter(
      (e) =>
        e.type === "transition_compensated" &&
        e.attributes.some((a) => a.name === "status" && a.value === "failed")
    );
    expect(failed).toHaveLength(1);
    const detail = failed[0]!.attributes.find((a) => a.name === "detail")?.value ?? "";
    expect(detail.includes("exceeded compensationTimeoutMs=20")).toBe(true);
    expect(detail.includes("grace-window undo failure")).toBe(true);
    // Accounting conservation twin on the composed cell.
    expect(res.compensatedCount + res.compensationFailures + (res.compensationSkippedCount ?? 0)).toBe(2);
  });

  test("falsifier: mixed unwind — failure continues, then live-writer stop — accounting conservation twin holds", async () => {
    // Antigravity: the two unwind continuation laws were only ever exercised in
    // isolation (all-fail-continue, or hang-stop-first). This boundary composes them:
    // LIFO unwind D(throw -> failed, CONTINUE) -> C(ok -> compensated, CONTINUE) ->
    // A(hang -> skipped, STOP). The machine-readable receipt must satisfy the
    // unwind accounting conservation twin
    //   compensatedCount + compensationFailures + compensationSkippedCount
    //     === committed compensable steps,
    // and the lifecycle savepoint must be skipped (A's compensation is still a live
    // writer when the unwind stops), never silently rolled over it.
    const ws = mkdtempSync(join(tmpdir(), "powl-a15-mixed-unwind-"));
    try {
      const net: WorkflowNetJson = {
        places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }, { id: "p3" }, { id: "p4" }],
        transitions: [
          { id: "t_a", label: "A", activityId: "A", silent: false },
          { id: "t_c", label: "C", activityId: "C", silent: false },
          { id: "t_d", label: "D", activityId: "D", silent: false },
          { id: "t_b", label: "B", activityId: "B", silent: false }
        ],
        pre: { t_a: ["p0"], t_c: ["p1"], t_d: ["p2"], t_b: ["p3"] },
        post: { t_a: ["p1"], t_c: ["p2"], t_d: ["p3"], t_b: ["p4"] },
        sourcePlace: "p0",
        sinkPlace: "p4"
      };
      const compOrder: string[] = [];
      const res = await executeTransactionalLifecycle(
        net,
        {
          A: {
            run: async () => ({ ok: true }),
            compensate: async () => {
              compOrder.push("A:start");
              await new Promise<void>(() => {}); // hangs: live writer, oldest commit
            }
          },
          C: { run: async () => ({ ok: true }), compensate: async () => { compOrder.push("C"); } },
          D: {
            run: async () => ({ ok: true }),
            compensate: async () => {
              compOrder.push("D");
              throw new Error("undo backend down");
            }
          },
          B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
        },
        {
          workspaceDir: ws,
          lifecycleSavepoint: true,
          compensationTimeoutMs: 20,
          maxWallClockMs: 10_000
        }
      );
      expect(res.ok).toBe(false);
      expect(res.standing).toBe("REFUSED");
      expect(res.refusalCode).toBe("STEP_REFUSED");
      // LIFO: D failed but the unwind CONTINUED to C; C ok; A hung and STOPPED the unwind.
      expect(compOrder).toEqual(["D", "C", "A:start"]);
      expect(res.compensatedCount).toBe(1); // C
      expect(res.compensationFailures).toBe(1); // D (threw)
      expect(res.compensationSkippedCount).toBe(1); // A (unsettled live writer)
      // Accounting conservation twin: every committed compensable step is exactly one of
      // compensated / failed / skipped — never double-counted, never silently dropped.
      expect(res.compensatedCount + res.compensationFailures + (res.compensationSkippedCount ?? 0)).toBe(3);
      const byStatus = (status: string) =>
        res.events.filter(
          (e) =>
            e.type === "transition_compensated" &&
            e.attributes.some((a) => a.name === "status" && a.value === status)
        );
      expect(byStatus("ok")).toHaveLength(1);
      expect(byStatus("failed")).toHaveLength(1);
      expect(byStatus("skipped")).toHaveLength(1);
      // The hung compensation is a live writer: lifecycle savepoint rollback refused.
      expect(res.events.some((e) => e.type === "lifecycle_rollback_skipped")).toBe(true);
      // Exactly B's per-step atomic rollback; no lifecycle rollback over the live writer.
      expect(res.rolledBackCount).toBe(1);
      expect(res.events.filter((e) => e.type === "workspace_rolled_back")).toHaveLength(1);
      // Honest committed residue, not a fabricated initial state.
      expect(res.finalMarking).toEqual({ p3: 1 });
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("A15 wave-12 falsifiers (re-queue × terminal-refusal ledger interleave; plain-transition budget exhaustion; void redo on backpressure)", () => {
  test("falsifier: backpressure re-queue then terminal non-retryable refusal conserves tokens (p+m = c+r)", async () => {
    // Antigravity: the re-queue path bumps `produced` while the terminal halt path
    // restores reserved tokens via the consumed-pairing (restoreReservedTokens). If the
    // two ledger conventions ever double-count, Rozinat conservation breaks exactly in
    // this interleave — the one cell where both paths touch the same reservation.
    const powl: PowlNode = {
      kind: "activity",
      id: "solo",
      label: "Solo",
      objectType: "Artifact"
    };
    let attempts = 0;
    const res = await executePowlWithTokenReplay(powl, async () => {
      attempts += 1;
      if (attempts === 1) {
        return { ok: false, transportBackpressure: true, exitCode: 1, detail: "429" };
      }
      return { ok: false, exitCode: 1, retryable: false, detail: "SHA256_MISMATCH" };
    });
    expect(attempts).toBe(2);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    // Ledger: produced = init + re-queue bump; consumed = single live consume (terminal
    // restore undid the re-fired reservation's consume count).
    expect(res.replay.produced).toBe(2);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.consumed).toBe(1);
    expect(res.replay.soundTermination).toBe(false);
    expect(res.replay.fitness).toBeGreaterThan(0);
    expect(res.replay.fitness).toBeLessThan(1);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(res.ocel.events.some((e) => e.type === "transition_refused")).toBe(true);
  });

  test("falsifier: plain transition backpressured past its retry budget refuses machine-readably and conserves tokens", async () => {
    // Antigravity: budget exhaustion fires INSIDE the retryable re-queue branch; a defect
    // that restored tokens before the limiter threw (or skipped the restore after
    // halting) would strand a phantom token or mint a phantom missing here.
    const powl: PowlNode = {
      kind: "activity",
      id: "stubborn",
      label: "Stubborn",
      objectType: "Artifact"
    };
    let attempts = 0;
    const res = await executePowlWithTokenReplay(powl, async () => {
      attempts += 1;
      return {
        ok: false,
        transportBackpressure: true,
        exitCode: 1,
        detail: "429",
        errorSignature: "stubborn:429"
      };
    });
    expect(res.refusalCode).toBe("RETRY_BUDGET_EXHAUSTED");
    expect(tokenConservationHolds(res.replay)).toBe(true);
    // Default SignatureRetryLimiter cap = 3: attempts 1-3 re-queue, attempt 4 exhausts.
    expect(attempts).toBe(4);
    expect(res.ocel.events.filter((e) => e.type === "wip_backoff")).toHaveLength(3);
    expect(res.ocel.events.some((e) => e.type === "retry_budget_exhausted")).toBe(true);
    expect(res.replay.soundTermination).toBe(false);
  });

  test("falsifier: redo:true on a backpressured attempt is void — armed-loop restore drives the re-queue, saturation still terminates at maxIterations", async () => {
    // Antigravity: if the failure path leaked the backpressured attempt's redo flag into
    // pendingRedo (instead of restoring armed-loop state from armedLoopsReservedBy), the
    // iteration ledger would drift and the loop would overshoot or undershoot
    // maxIterations on recovery.
    const powl: PowlNode = {
      kind: "loop",
      id: "L12",
      maxIterations: 2,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    let redoAttempts = 0;
    let doRuns = 0;
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      if (t.activityId === "do") {
        doRuns += 1;
        return { ok: true, exitCode: 0, redo: true };
      }
      redoAttempts += 1;
      if (redoAttempts === 1) {
        // Backpressured attempt carrying redo:true: the failure path must ignore the
        // flag; only armed-loop restore keeps the loop alive across the re-queue.
        return { ok: false, transportBackpressure: true, exitCode: 1, detail: "429", redo: true };
      }
      return { ok: true, exitCode: 0, redo: true };
    });
    expect(doRuns).toBe(2);
    expect(redoAttempts).toBe(2);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
  });
});

describe("A15 wave-13 falsifiers (transport backpressure voids voucher-side fields on the same outcome)", () => {
  test("falsifier: provisionalVoucher on a backpressured attempt is VOID — outcome re-queues as a failure, only the landed attempt's voucher is issued", async () => {
    // Antigravity: pre-fix, hasProvisionalVoucher gated the success branch on
    // `res?.provisionalVoucher && !stepError` only — a 429 outcome carrying a
    // provisionalVoucher was admitted as a SUCCESS: aimd.onSuccess was fed transport
    // congestion (MD law inverted), and voucher_issued minted a cure debt for a
    // transition that never executed (false UNSETTLED_CURE_OBLIGATION_DEBT at
    // fitness = 1). Same void law as redo:true on a backpressured attempt (wave-12):
    // transportBackpressure means the transition never ran, so its voucher-side
    // fields are fabricated coal and the outcome must take the retryable failure
    // branch — re-queue, AIMD multiplicative decrease, voucher void.
    const powl: PowlNode = {
      kind: "activity",
      id: "solo",
      label: "Solo",
      objectType: "Artifact"
    };
    let attempts = 0;
    const res = await executePowlWithTokenReplay(powl, async () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: false,
          transportBackpressure: true,
          exitCode: 1,
          detail: "429",
          provisionalVoucher: { voucherId: "v-bp", cureObligationId: "d-bp", reason: "contradictory coal" }
        };
      }
      // Landed attempt: real provisional write paired with its own cure debt,
      // discharged in the same outcome so the run reaches sound termination.
      return {
        ok: true,
        exitCode: 0,
        provisionalVoucher: { voucherId: "v-ok", cureObligationId: "d-ok" },
        dischargesCureObligationId: "d-ok"
      };
    });
    expect(attempts).toBe(2); // re-queued as a failure, not success-admitted
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(res.ocel.events.filter((e) => e.type === "transition_completed")).toHaveLength(1);
    // Void is total: no ledger entry and no OCEL event may name the backpressured voucher.
    expect(res.ocel.events.filter((e) => e.type === "voucher_issued")).toHaveLength(1);
    const issuedIds = res.ocel.events
      .filter((e) => e.type === "voucher_issued")
      .map((e) => e.attributes.find((a) => a.name === "cure_obligation_id")?.value);
    expect(issuedIds).toEqual(["d-ok"]);
    expect(issuedIds).not.toContain("d-bp");
    // The landed attempt settles its own debt: sound termination, fitness 1.
    expect(res.voucherDebt.voucherIssued).toBe(1);
    expect(res.voucherDebt.cureObligationDischarged).toBe(1);
    expect(res.voucherDebt.openCureObligations).toEqual([]);
    expect(res.voucherDebt.invariantHolds).toBe(true);
    expect(res.refusalCode).toBeUndefined();
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
  });

  test("falsifier: backpressured voucher-carrying outcome exhausting its budget refuses WITHOUT minting any cure debt", async () => {
    // Boundary twin: under the pre-fix bug the fabricated voucher short-circuited the
    // retry budget entirely (every attempt read as success). Post-fix the contradictory
    // coal walks the full AIMD ladder to RETRY_BUDGET_EXHAUSTED with an EMPTY debt
    // ledger — refusal without fabrication.
    const res = await executePowlWithTokenReplay(
      { kind: "activity", id: "stubborn-v", label: "StubbornV", objectType: "Artifact" },
      async () => ({
        ok: false,
        transportBackpressure: true,
        exitCode: 1,
        detail: "429",
        errorSignature: "stubborn-v:429",
        provisionalVoucher: { voucherId: "v-x", cureObligationId: "d-x" }
      }),
      { maxRetriesPerSignature: 1 }
    );
    expect(res.refusalCode).toBe("RETRY_BUDGET_EXHAUSTED");
    expect(res.ocel.events.filter((e) => e.type === "wip_backoff")).toHaveLength(1);
    expect(res.ocel.events.some((e) => e.type === "retry_budget_exhausted")).toBe(true);
    expect(res.ocel.events.some((e) => e.type === "voucher_issued")).toBe(false);
    expect(res.voucherDebt.voucherIssued).toBe(0);
    expect(res.voucherDebt.openCureObligations).toEqual([]);
    expect(res.voucherDebt.invariantHolds).toBe(true);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.soundTermination).toBe(false);
    expect(res.replay.fitness).toBeLessThan(1);
  });
});

describe("A15 wave-14 falsifiers (throwOnRefusal contract completion — every refusal class throws)", () => {
  // Law under court (transactional-net failReturn): "throwOnRefusal must hold for
  // EVERY refusal class." Pre-fix, MISSING_STEP_HANDLER and STEP_REFUSED passed no
  // errToThrow to failReturn, so a throwOnRefusal caller silently received a
  // result for exactly these two classes while every sibling threw. The option
  // also had zero witnessed firings anywhere in the corpus (admission_vacuous).

  test("falsifier: MISSING_STEP_HANDLER throws typed error under throwOnRefusal", async () => {
    let caught: unknown;
    try {
      await executeTransactionalLifecycle(
        seqNet,
        { A: async () => ({ ok: true }) }, // no handler configured for t_b
        { maxWallClockMs: 10_000, throwOnRefusal: true }
      );
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof TransactionalRollbackError).toBe(true);
    expect((caught as TransactionalRollbackError).code).toBe("MISSING_STEP_HANDLER");
    expect((caught as TransactionalRollbackError).message).toContain("No step handler configured");
  });

  test("falsifier: STEP_REFUSED throws typed error under throwOnRefusal — AFTER the LIFO Saga unwind", async () => {
    const compOrder: string[] = [];
    let caught: unknown;
    try {
      await executeTransactionalLifecycle(
        seqNet,
        {
          A: { run: async () => ({ ok: true }), compensate: async () => { compOrder.push("A"); } },
          B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
        },
        { maxWallClockMs: 10_000, throwOnRefusal: true }
      );
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof TransactionalRollbackError).toBe(true);
    expect((caught as TransactionalRollbackError).code).toBe("STEP_REFUSED");
    // The typed throw does not skip the Saga: the committed compensable step is
    // unwound before the error surfaces (failReturn order).
    expect(compOrder).toEqual(["A"]);
  });

  test("boundary twin: default (throwOnRefusal unset) still returns result-based refusals for both classes", async () => {
    // Blast-radius guard: callers without the option must never see a throw for
    // the two completed classes — only the typed result path.
    const missing = await executeTransactionalLifecycle(
      seqNet,
      { A: async () => ({ ok: true }) },
      { maxWallClockMs: 10_000 }
    );
    expect(missing.ok).toBe(false);
    expect(missing.standing).toBe("BLOCKED");
    expect(missing.refusalCode).toBe("MISSING_STEP_HANDLER");

    const refused = await executeTransactionalLifecycle(
      seqNet,
      {
        A: async () => ({ ok: true }),
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { maxWallClockMs: 10_000 }
    );
    expect(refused.ok).toBe(false);
    expect(refused.standing).toBe("REFUSED");
    expect(refused.refusalCode).toBe("STEP_REFUSED");
  });

  test("control: DEADLOCK (untouched class) throws under throwOnRefusal — the gate fires, not just the new sites", async () => {
    // Anti-vacuity control on a class this wave did NOT touch: proves the option
    // itself fires for its pre-existing classes, so the two new firings cannot be
    // confused with the only firing paths of the gate.
    const net: WorkflowNetJson = {
      places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }, { id: "p_sink" }],
      transitions: [
        { id: "t_a", label: "A", activityId: "A", silent: false },
        { id: "t_b", label: "B", activityId: "B", silent: false },
        { id: "t_c", label: "C", activityId: "C", silent: false }
      ],
      pre: { t_a: ["p0"], t_b: ["p1"], t_c: ["p1", "p2"] },
      post: { t_a: ["p1"], t_b: ["p2"], t_c: ["p_sink"] },
      sourcePlace: "p0",
      sinkPlace: "p_sink"
    };
    let caught: unknown;
    try {
      await executeTransactionalLifecycle(
        net,
        {
          A: async () => ({ ok: true }),
          B: async () => ({ ok: true }),
          C: async () => ({ ok: true })
        },
        { maxWallClockMs: 10_000, throwOnRefusal: true }
      );
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof TransactionalRollbackError).toBe(true);
    expect((caught as TransactionalRollbackError).code).toBe("DEADLOCK");
  });
});

describe("A15 wave-15 falsifiers (void law, ok-side — ok:true + transportBackpressure is contradictory coal)", () => {
  // Law under court (powl-ocel-orchestrator success-branch gate): "transportBackpressure
  // on ANY outcome means the transition never executed." Waves 12/13 voided redo:true and
  // provisionalVoucher carried on ok:false backpressured outcomes; the remaining hole was
  // the ok-side itself — pre-fix, `res?.ok || hasProvisionalVoucher` admitted an
  // ok:true + transportBackpressure:true outcome as a SUCCESS: aimd.onSuccess was fed
  // transport congestion (MD law inverted — additive increase during 429s), post-place
  // tokens were produced for work that never ran, backpressureAttempts ladder memory was
  // cleared, and executedActivities polluted the A* alignment trace with a non-executed
  // activity. Same void family, last member.

  test("falsifier: ok:true + transportBackpressure re-queues as a failure and only the landed attempt counts", async () => {
    const powl: PowlNode = {
      kind: "activity",
      id: "solo-ok-bp",
      label: "SoloOkBp",
      objectType: "Artifact"
    };
    let attempts = 0;
    const res = await executePowlWithTokenReplay(powl, async () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: true,
          transportBackpressure: true,
          exitCode: 0,
          detail: "429-after-ok",
          provisionalVoucher: { voucherId: "v-okbp", cureObligationId: "d-okbp" }
        };
      }
      return { ok: true, exitCode: 0 };
    });
    expect(attempts).toBe(2);
    // The contradictory coal took the retryable failure branch: AIMD MD + re-queue.
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    // Voucher-side void: the backpressured attempt's voucher is fabricated coal.
    expect(res.ocel.events.filter((e) => e.type === "voucher_issued")).toHaveLength(0);
    expect(res.voucherDebt.voucherIssued).toBe(0);
    expect(res.voucherDebt.openCureObligations).toEqual([]);
    expect(res.voucherDebt.invariantHolds).toBe(true);
    // Only the landed attempt appears in the alignment trace.
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.missing).toBe(0);
  });

  test("falsifier: permanently contradictory ok+backpressure outcome exhausts the budget fail-closed with an empty debt ledger", async () => {
    // Boundary twin: a misclassified executor (ok:true on every 429) must not ride the
    // success branch forever — it walks the same AIMD ladder to RETRY_BUDGET_EXHAUSTED,
    // refusing without fabricating completion.
    const res = await executePowlWithTokenReplay(
      { kind: "activity", id: "stubborn-okbp", label: "StubbornOkBp", objectType: "Artifact" },
      async () => ({
        ok: true,
        transportBackpressure: true,
        exitCode: 0,
        detail: "429",
        dischargesCureObligationId: "never-issued"
      }),
      { maxRetriesPerSignature: 1 }
    );
    expect(res.refusalCode).toBe("RETRY_BUDGET_EXHAUSTED");
    expect(res.ocel.events.filter((e) => e.type === "wip_backoff")).toHaveLength(1);
    expect(res.ocel.events.some((e) => e.type === "retry_budget_exhausted")).toBe(true);
    // A discharge for a transition that never executed must not settle phantom debt.
    expect(res.voucherDebt.cureObligationDischarged).toBe(0);
    expect(res.voucherDebt.invariantHolds).toBe(true);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.soundTermination).toBe(false);
    expect(res.replay.fitness).toBeLessThan(1);
  });
});

describe("A15 wave-16 falsifiers (sink-producer backpressure — re-queue produced-counting × final-sink consumption)", () => {
  // Law under court (powl-ocel-orchestrator re-queue + final-sink pairing): the re-queue
  // path counts each returned input-place token as `produced` (orchestrator "Return tokens
  // to input places cleanly"), and the final sink consumption (orchestrator "Consume final
  // token in sinkPlace") pairs any missing sink consumption with the consume count ONLY on
  // non-halted runs. The uncovered intersection: backpressure on the SINK-PRODUCING
  // transition itself — every prior wave backpressured mid-net or loop transitions, so the
  // sequence re-queue(+1 produced) → re-reserve(+1 consumed) → sink-produce → final sink
  // consume was never walked end-to-end. Conservation law on a sound single-path run is
  // produced === consumed exactly (each produced token is consumed exactly once).

  test("falsifier: sink-producing transition backpressured TWICE through the ladder recovers to sound termination with produced === consumed", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "sink-bp-ladder",
      children: [
        { kind: "activity", id: "prep", label: "PREP", objectType: "Artifact" },
        { kind: "activity", id: "seal", label: "SEAL", objectType: "Artifact" }
      ],
      order: [["prep", "seal"]]
    };
    let sealAttempts = 0;
    const res = await executePowlWithTokenReplay(
      powl,
      async (t) => {
        if (t.activityId === "prep") return { ok: true, exitCode: 0 };
        sealAttempts += 1;
        if (sealAttempts <= 2) {
          return { ok: false, transportBackpressure: true, exitCode: 1, errorSignature: "BP_SINK", detail: "429" };
        }
        return { ok: true, exitCode: 0 };
      },
      { backpressureCooldownMs: 5 }
    );
    expect(sealAttempts).toBe(3); // BP -> BP -> landed, through the ladder
    const backoffs = res.ocel.events.filter((e) => e.type === "wip_backoff");
    expect(backoffs.length).toBe(2); // both sink-producer re-queues witnessed, not silent
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
    // The final sink token was genuinely consumed (no phantom pairing invented): on a
    // sound single-path run every produced token is consumed exactly once.
    expect(res.replay.produced).toBe(res.replay.consumed);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.refusalCode).toBeUndefined();
  });
});

describe("A15 wave-17 falsifiers (dual-loop concurrent redo/backpressure interleave — one-redo-per-pendingRedo tripwire)", () => {
  // Bell-6 fresh falsification (audit 2026-12-15): the corpus covered single-loop
  // redo re-queues (waves 6/11/12) but never TWO sibling loops in one unordered
  // partial_order under WIP=2 — the one composition where the shared `pendingRedo`
  // boolean, per-transition `armedLoopsReservedBy`, and the backpressure re-queue
  // restore interleave across two distinct loop ids. Falsifier ran live and
  // SURVIVED (implementation holds); landed as the permanent tripwire naming the
  // law it guards: exactly one pendingRedo may be armed per do-completion pass
  // (first loop in transition order wins; the sibling exits at its first choice),
  // and a backpressured redo re-queues as a redo for its OWN loop only.
  test("falsifier: two sibling loops, dual redo demand + backpressured redo — one redo per pendingRedo, conservation holds", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "dual-loop-po",
      children: [
        {
          kind: "loop",
          id: "LA",
          maxIterations: 2,
          doBranch: { kind: "activity", id: "doA", label: "DOA", objectType: "Artifact" },
          redoBranch: { kind: "activity", id: "redoA", label: "REDOA", objectType: "Artifact" }
        },
        {
          kind: "loop",
          id: "LB",
          maxIterations: 2,
          doBranch: { kind: "activity", id: "doB", label: "DOB", objectType: "Artifact" },
          redoBranch: { kind: "activity", id: "redoB", label: "REDOB", objectType: "Artifact" }
        }
      ],
      order: []
    };
    const fired: Record<string, number> = {};
    let redoBpAttempts = 0;
    const res = await executePowlWithTokenReplay(
      powl,
      async (t): Promise<ExecutionOutcome> => {
        const id = t.activityId ?? "";
        fired[id] = (fired[id] ?? 0) + 1;
        if (id === "doA" || id === "doB") {
          // Both loops demand redo on their FIRST completion.
          return { ok: true, exitCode: 0, redo: fired[id] === 1 };
        }
        if (id === "redoA") {
          redoBpAttempts += 1;
          if (redoBpAttempts === 1) {
            return { ok: false, transportBackpressure: true, exitCode: 1, detail: "429", errorSignature: "BP_REDOA" };
          }
        }
        return { ok: true, exitCode: 0 };
      },
      { initialWip: 2, maxWip: 2 }
    );
    // Backpressure was genuinely witnessed and re-queued (anti-vacuity).
    expect(redoBpAttempts).toBe(2);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    // LA (first in transition order) took the single pendingRedo: doA ran twice.
    // LB's redo demand found pendingRedo already consumed — deterministic one-redo-
    // per-request law; LB exits at its first choice (redoB never fires).
    expect(fired["doA"]).toBe(2);
    expect(fired["redoA"]).toBe(2);
    expect(fired["doB"]).toBe(1);
    expect(fired["redoB"]).toBeUndefined();
    // Rozinat conservation through the interleave; sound termination at fitness 1.
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.refusalCode).toBeUndefined();
  });

  test("boundary twin: same dual-loop topology with NO redo demand — both loops exit at first choice (control)", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "dual-loop-po-ctl",
      children: [
        {
          kind: "loop",
          id: "LC",
          maxIterations: 2,
          doBranch: { kind: "activity", id: "doC", label: "DOC", objectType: "Artifact" },
          redoBranch: { kind: "activity", id: "redoC", label: "REDOC", objectType: "Artifact" }
        },
        {
          kind: "loop",
          id: "LD",
          maxIterations: 2,
          doBranch: { kind: "activity", id: "doD", label: "DOD", objectType: "Artifact" },
          redoBranch: { kind: "activity", id: "redoD", label: "REDOD", objectType: "Artifact" }
        }
      ],
      order: []
    };
    const fired: Record<string, number> = {};
    const res = await executePowlWithTokenReplay(
      powl,
      async (t): Promise<ExecutionOutcome> => {
        const id = t.activityId ?? "";
        fired[id] = (fired[id] ?? 0) + 1;
        return { ok: true, exitCode: 0 };
      },
      { initialWip: 2, maxWip: 2 }
    );
    expect(fired["doC"]).toBe(1);
    expect(fired["doD"]).toBe(1);
    expect(fired["redoC"]).toBeUndefined();
    expect(fired["redoD"]).toBeUndefined();
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
  });
});

describe("A15 wave-14 falsifiers (wedged-repo snapshot — unwitnessed git status is NOT clean)", () => {
  test("falsifier: git status failure (null porcelain) must not arm the destructive clean-rollback path and must not crash capture", () => {
    // Antigravity: gitStatusPorcelain returns null when git cannot answer (wedged
    // repo). The historical fail-open bug returned "" → classified the tree clean →
    // armed `git reset --hard <headSha>` + `git clean -fd` on an UNWITNESSED state →
    // a later rollback destroyed other writers' uncommitted work. Pre-repair the
    // nullable result was also dereferenced bare (`null.length` → TypeError crash).
    // Law under guard: unwitnessed status ⇒ wasCleanBefore=false ⇒ fs-only snapshot
    // with a real backup dir; the destructive fast path stays disarmed.
    // Real wedge (no mocks): HEAD ref resolves to a missing object —
    // `rev-parse --is-inside-work-tree` still true (isGit), `rev-parse --verify HEAD`
    // still rc=0 (zero-sha), `status --porcelain` fatal rc=128 (null).
    const ws = mkdtempSync(join(tmpdir(), "powl-a15-wedged-"));
    try {
      const gitOpts = { cwd: ws, stdio: "ignore" as const, timeout: 15_000 };
      execFileSync("git", ["init", "-b", "main"], gitOpts);
      execFileSync("git", ["config", "user.email", "test@example.org"], gitOpts);
      execFileSync("git", ["config", "user.name", "ZCode Test"], gitOpts);
      writeFileSync(join(ws, "tracked.txt"), "initial-clean-state\n", "utf8");
      execFileSync("git", ["add", "tracked.txt"], gitOpts);
      execFileSync("git", ["commit", "-m", "init"], gitOpts);
      // Wedge: HEAD ref → valid-format sha for an object that does not exist.
      writeFileSync(join(ws, ".git", "refs", "heads", "main"), `${"0".repeat(40)}\n`, "utf8");

      // Pre-repair this line threw TypeError (null.length) — capturing at all is the guard.
      const snap = captureWorkspaceSnapshot(ws);
      try {
        expect(snap.isGit).toBe(true); // we are genuinely on the git path, not the non-git fallback
        // THE LAW: unwitnessed status ≠ clean.
        expect(snap.wasCleanBefore).toBe(false);
        expect(snap.snapshotSha256.length).toBe(64);

        // Snapshot mode must be fs-only (backup dir minted), so a rollback restores
        // file bytes from the backup instead of the destructive git reset/clean pair.
        writeFileSync(join(ws, "tracked.txt"), "mutated-after-snapshot\n", "utf8");
        const receipt = snap.rollback("falsifier_wedged_status", "t_wedged", true);
        expect(receipt.rolledBack).toBe(true);
        expect(receipt.filesRestored).toBeGreaterThanOrEqual(1);
        expect(readFileSync(join(ws, "tracked.txt"), "utf8")).toBe("initial-clean-state\n");
        // The wedge survived the rollback untouched: we never ran git reset --hard.
        expect(readFileSync(join(ws, ".git", "refs", "heads", "main"), "utf8")).toBe(`${"0".repeat(40)}\n`);
      } finally {
        snap.dispose();
      }
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });
});

describe("A15 wave-18 falsifiers (bounded-unwind classification parity — undefined rejection is NOT a successful compensation)", () => {
  test("falsifier: compensation rejecting with literal undefined counts as failed under a budget (legacy/bounded parity)", async () => {
    // Antigravity (Bell-6 audit 2026-12-18): runCompensationGuarded classified a
    // fast-settled compensation by `compError !== undefined`. A compensation that
    // REJECTS with literal `undefined` (JS callers, `Promise.reject(undefined)`,
    // wrapped natives) therefore reclassified as status:"ok" whenever
    // compensationTimeoutMs was set — while the legacy unset-budget path's bare
    // catch counted the identical rejection as status:"failed" with detail
    // "undefined". Silent error swallowing + parity violation of the guard's own
    // contract (accounting "must be identical whether compensationTimeoutMs is set
    // or unset"). Red witness pre-fix: legacy failures=1, bounded failures=0.
    // Law under guard: bounded classification is the settled-rejection FLAG, never
    // presence-of-error-value; the failReturn consumer keys on that flag.
    const res = await executeTransactionalLifecycle(
      seqNet,
      {
        A: {
          run: async () => ({ ok: true }),
          compensate: (): Promise<void> => Promise.reject(undefined)
        },
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { compensationTimeoutMs: 500, maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.refusalCode).toBe("STEP_REFUSED");
    expect(res.compensatedCount).toBe(0);
    expect(res.compensationFailures).toBe(1);
    const failed = res.events.filter(
      (e) => e.type === "transition_compensated" && e.attributes.some((a) => a.name === "status" && a.value === "failed")
    );
    expect(failed).toHaveLength(1);
    // Honest residue: the rejection value itself stays machine-readable (String(undefined)).
    expect(failed[0]!.attributes.some((a) => a.name === "detail" && a.value.includes("undefined"))).toBe(true);
  });

  test("boundary twin: the identical rejection under the LEGACY (unset-budget) path keeps failure accounting (parity control)", async () => {
    const res = await executeTransactionalLifecycle(
      seqNet,
      {
        A: {
          run: async () => ({ ok: true }),
          compensate: (): Promise<void> => Promise.reject(undefined)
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
  });

  test("control: successful compensation under a budget still counts as ok (the flag must not over-refuse)", async () => {
    const res = await executeTransactionalLifecycle(
      seqNet,
      {
        A: { run: async () => ({ ok: true }), compensate: async () => {} },
        B: async () => ({ ok: false, retryable: false, detail: "hard refusal" })
      },
      { compensationTimeoutMs: 500, maxWallClockMs: 10_000 }
    );
    expect(res.ok).toBe(false);
    expect(res.refusalCode).toBe("STEP_REFUSED");
    expect(res.compensatedCount).toBe(1);
    expect(res.compensationFailures).toBe(0);
    const okComps = res.events.filter(
      (e) => e.type === "transition_compensated" && e.attributes.some((a) => a.name === "status" && a.value === "ok")
    );
    expect(okComps).toHaveLength(1);
  });
});
