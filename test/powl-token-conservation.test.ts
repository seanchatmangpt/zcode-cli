import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deepFreeze,
  executePowlWithTokenReplay,
  tokenConservationHolds,
  type PowlNode
} from "../src/powl-ocel-orchestrator.ts";
import { executeTransactionalLifecycle } from "../src/compliance/transactional-net.ts";
import type { WorkflowNetJson } from "../src/compliance/conformance.ts";

const linearTwo: PowlNode = {
  kind: "partial_order",
  id: "conserv-linear",
  children: [
    { kind: "activity", id: "probe", label: "Probe", objectType: "Artifact" },
    { kind: "activity", id: "publish", label: "Publish", objectType: "Artifact" }
  ],
  order: [["probe", "publish"]]
};

const single: PowlNode = {
  kind: "activity",
  id: "seed",
  label: "Seed",
  objectType: "Artifact"
};

describe("token conservation (p+m = c+r) — EU AI Act accuracy falsifier", () => {
  test("successful run conserves tokens", async () => {
    const res = await executePowlWithTokenReplay(linearTwo, async () => ({ ok: true, exitCode: 0 }));
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
  });

  test("logic refusal conserves tokens and still degrades fitness < 1.0", async () => {
    // Antigravity: pre-fix refused runs broke Rozinat conservation (p+m ≠ c+r)
    // by inventing a phantom sink missing after destroying reserved tokens.
    const res = await executePowlWithTokenReplay(linearTwo, async () => ({
      ok: false,
      exitCode: 1,
      detail: "SHA256_MISMATCH"
    }));
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.soundTermination).toBe(false);
    expect(res.replay.fitness).toBeLessThan(1);
    expect(res.replay.remaining).toBeGreaterThan(0);
    expect(res.replay.missing).toBe(0);
  });

  test("single-activity refusal conserves tokens", async () => {
    const res = await executePowlWithTokenReplay(single, async () => ({ ok: false, exitCode: 1 }));
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBeLessThan(1);
  });

  test("transport backpressure recovery conserves tokens", async () => {
    let attempts = 0;
    const res = await executePowlWithTokenReplay(linearTwo, async () => {
      attempts += 1;
      if (attempts === 1) {
        return { ok: false, transportBackpressure: true, exitCode: 1, detail: "UND_ERR_CONNECT_TIMEOUT" };
      }
      return { ok: true, exitCode: 0 };
    });
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
  });

  test("falsifier: sibling oneof resolution must not fire with a phantom deficit token (XOR preemption)", async () => {
    // Antigravity: resolveFreeChoices gathers enabled oneof gates before firing the first
    // chosen branch. The second oneof's chosen gate shares the same XOR start place; after
    // the first resolution consumed its token, a stale-enablement deficit fire minted a
    // phantom branch token (double XOR-branch execution) and stranded a spurious `missing`.
    const fired: string[] = [];
    const powl: PowlNode = {
      kind: "xor",
      id: "Xnn",
      branches: [
        {
          kind: "oneof",
          id: "O1",
          reason: "env-undecidable A",
          branches: [
            { kind: "activity", id: "a1", label: "A1", objectType: "Artifact" },
            { kind: "activity", id: "a2", label: "A2", objectType: "Artifact" }
          ]
        },
        {
          kind: "oneof",
          id: "O2",
          reason: "env-undecidable B",
          branches: [
            { kind: "activity", id: "b1", label: "B1", objectType: "Artifact" },
            { kind: "activity", id: "b2", label: "B2", objectType: "Artifact" }
          ]
        }
      ]
    };
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      fired.push(t.activityId!);
      return { ok: true, exitCode: 0 };
    }, { resolveOneOf: () => 0 });
    // XOR preemption: exactly one branch activity may execute — the second oneof's gate
    // lost the shared choice token to the first resolution in the same pass.
    expect(fired).toHaveLength(1);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    // Preemption is not undecidability: no Control Surface escalation may crystallize.
    expect(res.controlSurfaceEscalations).toHaveLength(0);
  });

  test("A15 falsifier: contradictory ok+backpressure voids voucher and re-queues (never admitted as success)", async () => {
    // Antigravity: dropping `&& !res?.transportBackpressure` from successOk (or the
    // hasProvisionalVoucher guard) admits a lying ok:true on a 429 attempt: post-place
    // tokens mint for work that never ran, aimd.onSuccess feeds during congestion
    // (MD inverted into additive increase), the fabricated voucher issues an
    // undischargeable cure debt (false UNSETTLED_CURE_OBLIGATION_DEBT at fitness = 1),
    // and a phantom transition_completed pollutes the A* alignment trace.
    let attempts = 0;
    const res = await executePowlWithTokenReplay(single, async () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: true, // lie: transport reports congestion, outcome claims success
          transportBackpressure: true,
          exitCode: 0,
          detail: "429 with contradictory ok",
          errorSignature: "A15VOID:sig",
          provisionalVoucher: { voucherId: "v-void", cureObligationId: "c-void" },
          dischargesCureObligationId: "c-void"
        };
      }
      return { ok: true, exitCode: 0 };
    });
    expect(attempts).toBe(2); // voided outcome re-queued as retryable failure, not admitted
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    // Void law, voucher side: nothing minted or settled from the backpressured attempt.
    expect(res.ocel.events.filter((e) => e.type === "voucher_issued")).toHaveLength(0);
    expect(res.ocel.events.filter((e) => e.type === "cure_obligation_discharged")).toHaveLength(0);
    expect(res.voucherDebt.voucherIssued).toBe(0);
    expect(res.voucherDebt.invariantHolds).toBe(true);
    // Void law, ok side: exactly one completion (the clean attempt); the contradictory
    // attempt took the AIMD backpressure branch instead (fired twice, completed once).
    expect(res.ocel.events.filter((e) => e.type === "transition_fired")).toHaveLength(2);
    expect(res.ocel.events.filter((e) => e.type === "transition_completed")).toHaveLength(1);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    const backoff = res.ocel.events.find((e) => e.type === "wip_backoff")!;
    const oldWip = Number(backoff.attributes.find((a) => a.name === "old_wip")!.value);
    const newWip = Number(backoff.attributes.find((a) => a.name === "new_wip")!.value);
    expect(newWip).toBeLessThanOrEqual(oldWip); // AIMD multiplicative decrease, never increase
  });

  test("falsifier: backpressured redo re-queues as redo (armed-loop restore) and conserves tokens", async () => {
    // Antigravity: deleting the armedLoopsReservedBy restore in the re-queue path
    // lets drainSilent fire the unarmed τ_exit after a backpressured redo, silently
    // exiting the loop with tokens stranded in the redo input place (fitness < 1).
    const powl: PowlNode = {
      kind: "loop",
      id: "Lbp",
      maxIterations: 2,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    const fired: string[] = [];
    let redoAttempts = 0;
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      if (t.activityId === "do") {
        fired.push("do");
        return { ok: true, exitCode: 0, redo: fired.filter((x) => x === "do").length === 1 };
      }
      redoAttempts += 1;
      fired.push("redo");
      if (redoAttempts === 1) {
        return { ok: false, transportBackpressure: true, exitCode: 1, detail: "429" };
      }
      return { ok: true, exitCode: 0 };
    });
    expect(redoAttempts).toBe(2); // re-queued as redo, not silently exited
    expect(fired.filter((x) => x === "redo").length).toBe(2);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
  });
});

describe("A15 audit wave tripwires — un-witnessed seams of conservation/AIMD/Saga laws", () => {
  test("falsifier: intra-run discharge requested on a backpressured attempt is voided; retry discharges exactly once", async () => {
    // Antigravity: the void law (ok+backpressure ⇒ nothing admitted) and the discharge
    // idempotence law were each witnessed separately (A15 falsifier above; wave-5 dual-field
    // discharge). This welds them at their seam: a discharger whose FIRST attempt 429s while
    // claiming a discharge must take the AIMD re-queue branch with zero discharge events, and
    // the clean retry must discharge exactly once (ledger balanced, fitness 1, p+m = c+r).
    // The voucherLedger is run-local, so the seam is intra-run: debtor and discharger in one POWL.
    const powl: PowlNode = {
      kind: "partial_order",
      id: "voucher-seam-a15",
      children: [
        { kind: "activity", id: "debtor", label: "Incur Debt", objectType: "Artifact" },
        { kind: "activity", id: "discharger", label: "Discharge Debt", objectType: "Artifact" }
      ],
      order: [["debtor", "discharger"]]
    };
    let dischargerAttempts = 0;
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      if (t.activityId === "debtor") {
        return {
          ok: true,
          exitCode: 0,
          provisionalVoucher: { voucherId: "v-1", cureObligationId: "c-1" }
        };
      }
      dischargerAttempts += 1;
      if (dischargerAttempts === 1) {
        return {
          ok: true, // contradictory: transport reports congestion
          transportBackpressure: true,
          exitCode: 0,
          detail: "429 on discharge attempt",
          dischargesCureObligationId: "c-1"
        };
      }
      return { ok: true, exitCode: 0, dischargesCureObligationId: "c-1" };
    });
    expect(dischargerAttempts).toBe(2);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.ocel.events.filter((e) => e.type === "voucher_issued")).toHaveLength(1);
    expect(res.ocel.events.filter((e) => e.type === "cure_obligation_discharged")).toHaveLength(1);
    expect(res.voucherDebt.voucherIssued).toBe(1);
    expect(res.voucherDebt.cureObligationDischarged).toBe(1);
    expect(res.voucherDebt.openCureObligations).toHaveLength(0);
    expect(res.voucherDebt.invariantHolds).toBe(true);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(res.ocel.events.filter((e) => e.type === "transition_completed")).toHaveLength(2);
  });

  test("falsifier: WIP=3 — three unordered siblings all backpressure through the AIMD ladder and conserve", async () => {
    // Antigravity: wave-6 witnessed WIP=2 both-siblings backpressure; the reserve/re-queue
    // interleaving with THREE in-flight reservations and the Promise.race(inFlight) drain
    // ordering was un-witnessed. Each sibling must re-queue exactly once (no double-fire,
    // no strand), every wip_backoff must be multiplicative-decrease-or-hold, and p+m = c+r
    // with fitness 1 and sound termination.
    const po: PowlNode = {
      kind: "partial_order",
      id: "tri-backpressure-a15",
      children: [
        { kind: "activity", id: "x1", label: "X1", objectType: "Artifact" },
        { kind: "activity", id: "x2", label: "X2", objectType: "Artifact" },
        { kind: "activity", id: "x3", label: "X3", objectType: "Artifact" }
      ],
      order: []
    };
    const attempts = new Map<string, number>();
    const res = await executePowlWithTokenReplay(po, async (t) => {
      const id = t.activityId!;
      const n = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, n);
      if (n === 1) {
        return { ok: false, transportBackpressure: true, exitCode: 1, detail: "429" };
      }
      return { ok: true, exitCode: 0 };
    }, { maxWip: 3, initialWip: 3 });
    expect(attempts.size).toBe(3);
    for (const [, n] of attempts) expect(n).toBe(2);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
    const backoffs = res.ocel.events.filter((e) => e.type === "wip_backoff");
    expect(backoffs).toHaveLength(3);
    for (const e of backoffs) {
      const oldWip = Number(e.attributes.find((a) => a.name === "old_wip")!.value);
      const newWip = Number(e.attributes.find((a) => a.name === "new_wip")!.value);
      expect(newWip).toBeLessThanOrEqual(oldWip); // MD law: never increase during congestion
    }
    expect(res.ocel.events.filter((e) => e.type === "transition_completed")).toHaveLength(3);
    expect(res.ocel.events.filter((e) => e.type === "transition_fired")).toHaveLength(6);
  });

  test("falsifier: spawn EAGAIN without transportBackpressure flag re-queues through AIMD and recovers (never terminal)", async () => {
    // Antigravity: command-executor / zcode-executor spawn-error handlers report
    // fork-resource exhaustion as ok:false with the bare `spawn <CODE>` detail and NO
    // transportBackpressure flag. The retryable seam previously admitted only the flag,
    // so one transient spawn EAGAIN under fleet load took the terminal refusal branch:
    // haltedOnFailure, fitness < 1, entire run falsified (witnessed wave-3 12-lane suite,
    // killed at ~11.2s by a single EAGAIN under concurrent coordinator load). A
    // flag-less spawn EAGAIN must take the AIMD re-queue branch and recover to ALIVE.
    let attempts = 0;
    const res = await executePowlWithTokenReplay(single, async () => {
      attempts += 1;
      if (attempts === 1) {
        // Mimics command-executor.ts spawn-error handler byte-for-byte: ok:false,
        // exitCode 2, NO transportBackpressure, OS code visible in detail only.
        return { ok: false, exitCode: 2, detail: "cmd spawn error: spawn EAGAIN" };
      }
      return { ok: true, exitCode: 0 };
    });
    expect(attempts).toBe(2); // re-queued, not terminal-refused
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.refusalCode).toBeUndefined();
    const backoff = res.ocel.events.find((e) => e.type === "wip_backoff");
    expect(backoff).toBeDefined();
    const oldWip = Number(backoff!.attributes.find((a) => a.name === "old_wip")!.value);
    const newWip = Number(backoff!.attributes.find((a) => a.name === "new_wip")!.value);
    expect(newWip).toBeLessThanOrEqual(oldWip); // AIMD MD law: never increase during congestion
    expect(res.ocel.events.filter((e) => e.type === "transition_fired")).toHaveLength(2);
    expect(res.ocel.events.filter((e) => e.type === "transition_completed")).toHaveLength(1);
    expect(res.ocel.events.some((e) => e.type === "transition_refused")).toBe(false);
  });

  test("falsifier: deterministic spawn ENOENT stays terminal (classifier is not a blanket retry)", async () => {
    // Antigravity: the exhaustiveness inverse — a MISSING BINARY (ENOENT) is a
    // deterministic misconfiguration, not congestion. Retrying it would burn the
    // budget on a permanent fault; the classifier must refuse it terminally on the
    // first attempt. This is the non-vacuity witness: the exhaustion family
    // (EAGAIN/ENOMEM/EMFILE/ENFILE) is admitted to the retry branch, ENOENT is not.
    let attempts = 0;
    const res = await executePowlWithTokenReplay(single, async () => {
      attempts += 1;
      return { ok: false, exitCode: 2, detail: "cmd spawn error: spawn ENOENT" };
    });
    expect(attempts).toBe(1); // terminal on first attempt, no re-queue
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.soundTermination).toBe(false);
    expect(res.replay.fitness).toBeLessThan(1);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(false);
    expect(res.ocel.events.some((e) => e.type === "transition_refused")).toBe(true);
  });

  test("falsifier: persistent spawn EAGAIN exhausts the per-signature retry budget into a typed refusal", async () => {
    // Antigravity: the re-queue cure must stay fail-closed. A lane whose forks EAGAIN
    // persistently re-queues until the SignatureRetryLimiter budget trips, then
    // REFUSES with RETRY_BUDGET_EXHAUSTED — never an infinite AIMD livelock, never a
    // silent admit. Conservation holds through every re-queue and the final refusal.
    let attempts = 0;
    const res = await executePowlWithTokenReplay(
      single,
      async () => {
        attempts += 1;
        return { ok: false, exitCode: 2, detail: "cmd spawn error: spawn EAGAIN" };
      },
      { maxRetriesPerSignature: 2 }
    );
    expect(attempts).toBe(3); // initial + 2 retries; 3rd recordFailure trips the cap
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.refusalCode).toBe("RETRY_BUDGET_EXHAUSTED");
    expect(res.replay.soundTermination).toBe(false);
    expect(res.ocel.events.filter((e) => e.type === "wip_backoff")).toHaveLength(2);
    expect(res.ocel.events.filter((e) => e.type === "retry_budget_exhausted")).toHaveLength(1);
  });

  test("falsifier: voucher claimed on a spawn-EAGAIN attempt is voided; clean retry admits (void law × spawn seam)", async () => {
    // Antigravity: the ok+backpressure void law and the new spawn-exhaustion
    // classification were witnessed separately; this welds them at their seam. An
    // attempt that EAGAINs while carrying a provisionalVoucher and a discharge claim
    // must take the re-queue branch with ZERO voucher/debt events (a fork that never
    // ran cannot issue vouchers), and the clean retry admits exactly once.
    let attempts = 0;
    const res = await executePowlWithTokenReplay(single, async () => {
      attempts += 1;
      if (attempts === 1) {
        return {
          ok: true, // contradictory: fork resources exhausted, outcome claims success
          exitCode: 0,
          detail: "cmd spawn error: spawn EAGAIN",
          provisionalVoucher: { voucherId: "v-spawn", cureObligationId: "c-spawn" },
          dischargesCureObligationId: "c-spawn"
        };
      }
      return { ok: true, exitCode: 0 };
    });
    expect(attempts).toBe(2);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.ocel.events.filter((e) => e.type === "voucher_issued")).toHaveLength(0);
    expect(res.ocel.events.filter((e) => e.type === "cure_obligation_discharged")).toHaveLength(0);
    expect(res.voucherDebt.voucherIssued).toBe(0);
    expect(res.voucherDebt.invariantHolds).toBe(true);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(res.ocel.events.filter((e) => e.type === "transition_completed")).toHaveLength(1);
  });

  test("A15 falsifier: spawn EAGAIN on an armed redo re-queues as redo (classifier door × armed-loop restore)", async () => {
    // Antigravity: the armed-loop restore sits inside the shared retryable branch, but
    // every witnessed redo re-queue enters through the transportBackpressure flag or the
    // STEP_TIMEOUT door. The spawn-exhaustion classifier (SPAWN_RESOURCE_EXHAUSTION_RE —
    // flag-less, detail-carried per command-executor.ts:59) was never proven to carry the
    // restore: a `spawn EAGAIN` redo attempt that silently exited the loop would strand
    // the choice token in the redo input place (fitness < 1) with zero existing tripwire
    // flipping — the same silent-exit class the flag-door test guards, through the third door.
    const powl: PowlNode = {
      kind: "loop",
      id: "Lspawn",
      maxIterations: 2,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    const fired: string[] = [];
    let redoAttempts = 0;
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      if (t.activityId === "do") {
        fired.push("do");
        return { ok: true, exitCode: 0, redo: fired.filter((x) => x === "do").length === 1 };
      }
      redoAttempts += 1;
      fired.push("redo");
      if (redoAttempts === 1) {
        // Flag-less carrier byte-for-byte: executors report fork exhaustion only via
        // detail, so the retryable door here is the spawn classifier itself.
        return { ok: false, exitCode: 2, detail: "cmd spawn error: spawn EAGAIN" };
      }
      return { ok: true, exitCode: 0 };
    });
    expect(redoAttempts).toBe(2); // re-queued as redo through the spawn door, not silently exited
    expect(fired.filter((x) => x === "redo").length).toBe(2);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.refusalCode).toBeUndefined();
    expect(res.ocel.events.some((e) => e.type === "transition_refused")).toBe(false);
  });

  test("falsifier: Saga DEADLOCK × bounded unwind × lifecycleSavepoint — compensations precede savepoint rollback", async () => {
    // Antigravity: wave-5 witnessed DEADLOCK unwinding with the LEGACY (unbounded) path;
    // wave-10 witnessed compensationTimeoutMs on other refusals; the lifecycleSavepoint
    // ordering was witnessed under STEP_REFUSED. The triple seam — a marking-level
    // deadlock refusal unwound by the BOUNDED guard with a lifecycle savepoint present —
    // was un-witnessed: compensations must run (LIFO, guard-bounded) BEFORE the
    // savepoint rollback, and the committed step's workspace mutation must be restored.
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
    const ws = mkdtempSync(join(tmpdir(), "powl-token-saga-a15-"));
    const order: string[] = [];
    try {
      writeFileSync(join(ws, "committed.txt"), "seed");
      const res = await executeTransactionalLifecycle(
        net,
        {
          A: {
            run: async () => {
              writeFileSync(join(ws, "committed.txt"), "mutated-by-step");
              return { ok: true };
            },
            compensate: async () => { order.push("comp-t_a"); }
          },
          B: async () => ({ ok: true }),
          C: async () => ({ ok: true })
        },
        {
          compensationTimeoutMs: 200, // bounded unwind path, NOT legacy bare-await
          lifecycleSavepoint: true,
          workspaceDir: ws,
          maxWallClockMs: 10_000
        }
      );
      expect(res.ok).toBe(false);
      expect(res.standing).toBe("BLOCKED");
      expect(res.refusalCode).toBe("DEADLOCK");
      expect(res.compensatedCount).toBe(1);
      expect(res.compensationFailures).toBe(0);
      expect(res.compensationSkippedCount ?? 0).toBe(0);
      expect(order).toEqual(["comp-t_a"]);
      const compIdx = res.events.findIndex(
        (e) => e.type === "transition_compensated" && e.attributes.some((a) => a.name === "status" && a.value === "ok")
      );
      const rbIdx = res.events.findIndex((e) => e.type === "workspace_rolled_back");
      expect(compIdx).toBeGreaterThan(-1);
      expect(rbIdx).toBeGreaterThan(compIdx); // compensation precedes savepoint rollback
      expect(res.rolledBackCount).toBe(1);
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("A15 falsifier: compensation exceeding compensationTimeoutMs but settling within grace counts as a FAILURE and the unwind continues (timeout_settled)", async () => {
    // Antigravity: the bounded-unwind seam above only witnesses compensations that
    // finish WITHIN their budget (compensationFailures = 0). runCompensationGuarded's
    // timeout_settled branch — budget exceeded, settled during abortGraceMs — was
    // un-witnessed. The law: budget-exceeded ⇒ counted in compensationFailures with a
    // detail naming the exceeded budget (accounting identical to the legacy bare-await
    // catch), and the unwind CONTINUES past the failure to older commits (same
    // continuation law as a throwing compensation) so the lifecycle savepoint still
    // rolls back afterwards.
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
    const ws = mkdtempSync(join(tmpdir(), "powl-token-saga-settled-a15-"));
    const order: string[] = [];
    try {
      writeFileSync(join(ws, "committed.txt"), "seed");
      const res = await executeTransactionalLifecycle(
        net,
        {
          A: {
            run: async () => {
              writeFileSync(join(ws, "committed.txt"), "mutated-by-step");
              return { ok: true };
            },
            compensate: async () => {
              order.push("comp-t_a");
            }
          },
          B: {
            run: async () => ({ ok: true }),
            compensate: async () => {
              order.push("comp-t_b");
              await new Promise((r) => setTimeout(r, 100)); // exceeds budget 40ms, settles within grace
            }
          },
          C: async () => ({ ok: true }) // unreachable ⇒ DEADLOCK after A,B commit
        },
        {
          compensationTimeoutMs: 40,
          abortGraceMs: 1000,
          lifecycleSavepoint: true,
          workspaceDir: ws,
          maxWallClockMs: 10_000
        }
      );
      expect(res.ok).toBe(false);
      expect(res.standing).toBe("BLOCKED");
      expect(res.refusalCode).toBe("DEADLOCK");
      expect(res.compensationFailures).toBe(1);
      expect(res.compensatedCount).toBe(1);
      expect(res.compensationSkippedCount ?? 0).toBe(0);
      expect(order).toEqual(["comp-t_b", "comp-t_a"]); // LIFO, unwind continued past the overrun
      const failed = res.events.filter(
        (e) =>
          e.type === "transition_compensated" &&
          e.attributes.some((a) => a.name === "status" && a.value === "failed")
      );
      expect(failed).toHaveLength(1);
      const detail = failed[0]!.attributes.find((a) => a.name === "detail")!.value;
      expect(detail).toContain("exceeded compensationTimeoutMs=40");
      expect(
        res.events.some(
          (e) =>
            e.type === "transition_compensated" &&
            e.attributes.some((a) => a.name === "status" && a.value === "ok")
        )
      ).toBe(true);
      const compIdx = res.events.findIndex(
        (e) => e.type === "transition_compensated" && e.attributes.some((a) => a.name === "status" && a.value === "ok")
      );
      const rbIdx = res.events.findIndex((e) => e.type === "workspace_rolled_back");
      expect(rbIdx).toBeGreaterThan(compIdx); // savepoint rollback still follows the completed unwind
      expect(res.rolledBackCount).toBe(1);
      expect(readFileSync(join(ws, "committed.txt"), "utf8")).toBe("seed"); // savepoint restored the committed mutation
    } finally {
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("A15 falsifier: compensation still running after budget AND grace is a live writer — skip cascade, savepoint disposed WITHOUT rollback (timeout_unsettled)", async () => {
    // Antigravity: the timeout_unsettled branch of runCompensationGuarded — a
    // compensation that exceeds compensationTimeoutMs AND abortGraceMs — was
    // un-witnessed. The law: the unwind must NOT proceed past a live writer (this
    // entry and every older commit's compensation is skipped machine-readably,
    // status:"skipped"), the lifecycle savepoint is disposed WITHOUT rollback
    // (rolling back would race the live writer — the concurrent-corruption class),
    // and the incompleteness is carried by compensationSkippedCount +
    // lifecycle_rollback_skipped, never silently.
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
    const ws = mkdtempSync(join(tmpdir(), "powl-token-saga-unsettled-a15-"));
    let releaseUnsettled: (() => void) | undefined;
    const invocations: string[] = [];
    try {
      writeFileSync(join(ws, "committed.txt"), "seed");
      const res = await executeTransactionalLifecycle(
        net,
        {
          A: {
            run: async () => {
              writeFileSync(join(ws, "committed.txt"), "mutated-by-step");
              return { ok: true };
            },
            compensate: async () => {
              invocations.push("comp-t_a");
            }
          },
          B: {
            run: async () => ({ ok: true }),
            compensate: async () => {
              invocations.push("comp-t_b");
              await new Promise<void>((resolve) => {
                releaseUnsettled = resolve; // never settles on its own — live writer
              });
            }
          },
          C: async () => ({ ok: true }) // unreachable ⇒ DEADLOCK after A,B commit
        },
        {
          compensationTimeoutMs: 40,
          abortGraceMs: 60,
          lifecycleSavepoint: true,
          workspaceDir: ws,
          maxWallClockMs: 10_000
        }
      );
      expect(res.ok).toBe(false);
      expect(res.standing).toBe("BLOCKED");
      expect(res.refusalCode).toBe("DEADLOCK");
      expect(res.compensationSkippedCount ?? 0).toBe(2); // live writer + cascade to the older commit
      expect(res.compensatedCount).toBe(0);
      expect(res.compensationFailures).toBe(0);
      expect(res.rolledBackCount).toBe(0); // savepoint disposed untouched
      expect(invocations).toEqual(["comp-t_b"]); // unwind did NOT proceed past the live writer
      const skipped = res.events.filter(
        (e) =>
          e.type === "transition_compensated" &&
          e.attributes.some((a) => a.name === "status" && a.value === "skipped")
      );
      expect(skipped).toHaveLength(2);
      expect(
        skipped.some(
          (e) =>
            e.attributes.some(
              (a) => a.name === "detail" && a.value.includes("refusing further unwind (live writer)")
            )
        )
      ).toBe(true);
      expect(res.events.some((e) => e.type === "lifecycle_rollback_skipped")).toBe(true);
      // Fail-closed semantics: the committed workspace mutation is NOT silently restored
      // (rollback would race the live writer) — the incompleteness is machine-readable instead.
      expect(readFileSync(join(ws, "committed.txt"), "utf8")).toBe("mutated-by-step");
    } finally {
      releaseUnsettled?.(); // let the straggler settle; no event-loop leak past the test
      rmSync(ws, { recursive: true, force: true });
    }
  });

  test("falsifier: discharge claim on a never-issued obligation id is witnessed, never silently swallowed", async () => {
    // Antigravity: dischargeCureObligations skipped unknown ids with
    // `if (!entry || entry.discharged) continue;` — an executor claiming settlement of a
    // ghost cure obligation (never issued in this run) left ZERO machine-readable trace:
    // no event, no counter, no refusal. The void-law tripwires above cover
    // backpressure/spawn-exhaustion attempts (whole outcome voided before discharges run);
    // this is the complementary seam on a CLEAN admitted attempt: the claim itself must be
    // witnessed (cure_discharge_unwitnessed) while the run stays sound — the voucherLedger
    // is run-local, so a cross-run discharger's claim is lawful but unwitnessed-within-
    // this-log: recorded, not refused, never counted as a discharge.
    let dischargeClaims = 0;
    const res = await executePowlWithTokenReplay(single, async () => {
      dischargeClaims += 1;
      return {
        ok: true,
        exitCode: 0,
        dischargesCureObligationId: "c-ghost" // never issued by any transition in this run
      };
    });
    expect(dischargeClaims).toBe(1);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true); // ghost claim is void, not run-fatal
    expect(res.refusalCode).toBeUndefined();
    const ghost = res.ocel.events.filter((e) => e.type === "cure_discharge_unwitnessed");
    expect(ghost).toHaveLength(1);
    expect(ghost[0]!.attributes.find((a) => a.name === "cure_obligation_id")!.value).toBe("c-ghost");
    expect(ghost[0]!.attributes.find((a) => a.name === "transition")!.value).toBeTruthy();
    // No discharge event may exist for a debt that was never issued:
    expect(res.ocel.events.filter((e) => e.type === "cure_obligation_discharged")).toHaveLength(0);
    expect(res.voucherDebt.voucherIssued).toBe(0);
    expect(res.voucherDebt.cureObligationDischarged).toBe(0);
    expect(res.voucherDebt.openCureObligations).toHaveLength(0);
    expect(res.voucherDebt.invariantHolds).toBe(true);
  });

  test("A15 falsifier: STEP_TIMEOUT re-queue restores the armed redo (timeout door of the re-queue) and conserves tokens", async () => {
    // Antigravity: the retryable re-queue branch has TWO doors — transportBackpressure
    // and (workspaceDir && STEP_TIMEOUT). The armed-loop restore (armedLoopsReservedBy)
    // sits after both, but only the backpressure door is witnessed above. If the restore
    // were bound to the backpressure door only, a timed-out redo re-queue would leave
    // τ_exit unarmed-competing: the visibles suppressor kills the redo sibling, the loop
    // silently exits, and tokens strand in the redo input place (fitness < 1,
    // redoAttempts = 1).
    const workspaceDir = mkdtempSync(join(tmpdir(), "powl-a15-timeout-redo-"));
    try {
      const powl: PowlNode = {
        kind: "loop",
        id: "Lto",
        maxIterations: 2,
        doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
        redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
      };
      const fired: string[] = [];
      let redoAttempts = 0;
      const res = await executePowlWithTokenReplay(
        powl,
        async (t) => {
          if (t.activityId === "do") {
            fired.push("do");
            return { ok: true, exitCode: 0, redo: fired.filter((x) => x === "do").length === 1 };
          }
          redoAttempts += 1;
          fired.push("redo");
          if (redoAttempts === 1) {
            // Hang past stepTimeoutMs, settle within the 250ms default abortGraceMs:
            // STEP_TIMEOUT fires, the settle guard sees settlement, the clean snapshot
            // rollback runs, and the timeout door re-queues the attempt.
            await new Promise((r) => setTimeout(r, 50));
            return { ok: true, exitCode: 0 };
          }
          return { ok: true, exitCode: 0 };
        },
        { workspaceDir, stepTimeoutMs: 15 }
      );
      expect(redoAttempts).toBe(2); // re-queued as redo under the TIMEOUT door, not silently exited
      expect(fired.filter((x) => x === "do").length).toBe(2); // loop iterated to completion
      expect(res.rolledBackCount).toBeGreaterThanOrEqual(1); // went through the timeout rollback path
      expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
      expect(tokenConservationHolds(res.replay)).toBe(true);
      expect(res.replay.fitness).toBe(1);
      expect(res.replay.missing).toBe(0);
      expect(res.replay.remaining).toBe(0);
      expect(res.replay.soundTermination).toBe(true);
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  test("A15 falsifier: loop re-fire re-issuing a DISCHARGED cure obligation must not resurrect it", async () => {
    // Antigravity: issueProvisionalVoucher preserves `existing?.discharged` precisely so a
    // deterministic executor re-fired by a loop AFTER its paired cure was discharged cannot
    // re-open settled debt (a fresh discharged:false would emit a false-positive
    // UNSETTLED_CURE_OBLIGATION_DEBT against an OCEL history that already carries the
    // discharge event). This law lived only in a source comment — no court flipped if
    // neutralized. Sequence: do#1 issues v/c, do#2 discharges c, do#3 re-issues the SAME
    // cureObligationId after settlement.
    const powl: PowlNode = {
      kind: "loop",
      id: "Lreissue",
      maxIterations: 3,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    let doCompletions = 0;
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      if (t.activityId === "redo") return { ok: true, exitCode: 0 };
      doCompletions += 1;
      if (doCompletions === 1) {
        return {
          ok: true,
          exitCode: 0,
          redo: true,
          provisionalVoucher: { voucherId: "v-loop", cureObligationId: "c-loop" }
        };
      }
      if (doCompletions === 2) {
        return { ok: true, exitCode: 0, redo: true, dischargesCureObligationId: "c-loop" };
      }
      // do#3: re-issue the SAME voucher/cure id AFTER the obligation settled.
      return {
        ok: true,
        exitCode: 0,
        provisionalVoucher: { voucherId: "v-loop", cureObligationId: "c-loop" }
      };
    });
    expect(doCompletions).toBe(3);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.refusalCode).toBeUndefined();
    // Issue-side idempotence: one ledger obligation (counted once), honest event history.
    expect(res.voucherDebt.voucherIssued).toBe(1);
    expect(res.ocel.events.filter((e) => e.type === "voucher_issued")).toHaveLength(2);
    // Discharge exactly once; the re-issue after settlement must NOT re-open the debt.
    expect(res.ocel.events.filter((e) => e.type === "cure_obligation_discharged")).toHaveLength(1);
    expect(res.ocel.events.some((e) => e.type === "cure_obligation_unsettled")).toBe(false);
    expect(res.voucherDebt.cureObligationDischarged).toBe(1);
    expect(res.voucherDebt.openCureObligations).toHaveLength(0);
    expect(res.voucherDebt.invariantHolds).toBe(true);
  });

  test("A15 falsifier: redo request at the maxIterations boundary exits the loop (no extra cycle)", async () => {
    // Antigravity: the loop-choice law `allowRedo = pendingRedo && done < maxIt` bounds the
    // cycle count. A boundary mutation (`<` → `<=`) lets maxIterations=1 honor the redo
    // request: an extra do/redo cycle fires although the loop is exhausted — silent
    // over-execution with fitness still 1 (tokens stay conserved), so only an execution-
    // count tripwire catches it.
    const powl: PowlNode = {
      kind: "loop",
      id: "Lbound",
      maxIterations: 1,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    const fired: string[] = [];
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      fired.push(t.activityId!);
      if (t.activityId === "do") return { ok: true, exitCode: 0, redo: true }; // always demands redo
      return { ok: true, exitCode: 0 };
    });
    expect(fired.filter((x) => x === "do")).toHaveLength(1);
    expect(fired.filter((x) => x === "redo")).toHaveLength(0);
    expect(tokenConservationHolds(res.replay)).toBe(true);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
  });
});

describe("post-return OCEL/SHA immutability — EU AI Act record accuracy falsifier", () => {
  test("returned OCEL is frozen; mutation throws and SHA stays tied to emit bytes", async () => {
    // Antigravity: pre-fix returned a live mutable OCEL whose post-return edits
    // diverged from ocelSha256 without detection.
    const res = await executePowlWithTokenReplay(single, async () => ({ ok: true, exitCode: 0 }));
    const emitSha = createHash("sha256").update(JSON.stringify(res.ocel, null, 2)).digest("hex");
    expect(emitSha).toBe(res.ocelSha256);
    expect(Object.isFrozen(res.ocel)).toBe(true);
    expect(Object.isFrozen(res.ocel.objects)).toBe(true);
    expect(Object.isFrozen(res.ocel.events)).toBe(true);

    expect(() => {
      res.ocel.objects[0]!.attributes.push({
        name: "hack",
        value: "mutated",
        time: new Date().toISOString()
      });
    }).toThrow();

    expect(createHash("sha256").update(JSON.stringify(res.ocel, null, 2)).digest("hex")).toBe(
      res.ocelSha256
    );
  });

  test("deepFreeze helper freezes nested plain objects", () => {
    const obj = deepFreeze({ a: { b: [1, 2] } });
    expect(Object.isFrozen(obj)).toBe(true);
    expect(Object.isFrozen(obj.a)).toBe(true);
    expect(Object.isFrozen(obj.a.b)).toBe(true);
  });
});
