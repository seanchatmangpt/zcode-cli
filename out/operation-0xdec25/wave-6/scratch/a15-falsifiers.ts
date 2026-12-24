/**
 * A15 wave-6 falsifiers (Operation 0xDEC25) — fresh angles vs the wave-4..17 corpus
 * in test/powl-a15-saga-falsifiers.test.ts. Scratch: zero bytes in leased paths.
 *
 *   F-A  AIMD MD-law trajectory: under a same-signature 429 storm, EVERY wip_backoff
 *        must satisfy new_wip === max(1, floor(old_wip * 0.5)) (kingman-scheduler.ts:343),
 *        wip must never increase during the storm, and the run must terminate with
 *        Rozinat conservation p+m = c+r. The corpus asserts budget exhaustion and
 *        recovery-to-fitness but never the wip trajectory itself.
 *
 *   F-B  grace=0 boundary on the live-writer settle guard (transactional-net.ts:1076-1090):
 *        abortGraceMs=0 must skip the settle wait and fail closed immediately
 *        (ROLLBACK_FAILED) for a still-running step, with skipLiveWriterUnwind
 *        accounting (skipped compensations, lifecycle_rollback_skipped, zero
 *        compensations actually run). The corpus exercises the default grace path
 *        but never the 0 boundary.
 */
import {
  executePowlWithTokenReplay,
  tokenConservationHolds,
  type PowlNode
} from "../../../../src/powl-ocel-orchestrator.ts";
import {
  executeTransactionalLifecycle
} from "../../../../src/compliance/transactional-net.ts";
import type { WorkflowNetJson } from "../../../../src/compliance/conformance.ts";

const attr = (e: { attributes: Array<{ name: string; value: string }> }, n: string): string | undefined =>
  e.attributes.find((a) => a.name === n)?.value;

// ---------- F-A: AIMD MD-law trajectory under a same-signature 429 storm ----------
{
  const powl: PowlNode = {
    kind: "partial_order",
    id: "a15w6-storm",
    children: [
      { kind: "activity", id: "probe", label: "Probe", objectType: "Artifact" },
      { kind: "activity", id: "publish", label: "Publish", objectType: "Artifact" }
    ],
    order: [["probe", "publish"]]
  };
  let probeAttempts = 0;
  const res = await executePowlWithTokenReplay(
    powl,
    async (t) => {
      if (t.activityId === "probe") {
        probeAttempts += 1;
        if (probeAttempts <= 2) {
          return { ok: false, transportBackpressure: true, exitCode: 1, errorSignature: "A15W6_STORM", detail: "429" };
        }
      }
      return { ok: true, exitCode: 0 };
    },
    { initialWip: 4, maxRetriesPerSignature: 5, backpressureCooldownMs: 1 }
  );

  const backoffs = res.ocel.events.filter((e) => e.type === "wip_backoff");
  const firedWips = res.ocel.events
    .filter((e) => e.type === "transition_fired")
    .map((e) => Number(attr(e, "wip")));
  let stormTrajectory = "";
  let mdLawHolds = true;
  let monotone = true;
  let prevOld: number | null = null;
  for (const b of backoffs) {
    const oldWip = Number(attr(b, "old_wip"));
    const newWip = Number(attr(b, "new_wip"));
    const expected = Math.max(1, Math.floor(oldWip * 0.5));
    if (newWip !== expected) mdLawHolds = false;
    if (newWip > oldWip) monotone = false;
    if (prevOld !== null && oldWip > prevOld) monotone = false;
    prevOld = oldWip;
    stormTrajectory += `${oldWip}->${newWip} `;
  }
  const lastCompleted = [...res.ocel.events]
    .reverse()
    .find((e) => e.type === "transition_completed");
  const recoveredWip = lastCompleted ? Number(attr(lastCompleted, "wip")) : -1;

  console.log("F-A storm trajectory:", stormTrajectory || "(no backoffs)");
  console.log("F-A fired wips:", firedWips.join(","), "| recovered wip:", recoveredWip);
  console.log("F-A probeAttempts:", probeAttempts, "| fitness:", res.replay.fitness,
    "| refusal:", res.refusalCode ?? "(none)", "| mdLaw:", mdLawHolds, "| monotone:", monotone);

  if (backoffs.length !== 2) throw new Error(`F-A FAIL: expected 2 wip_backoff events, got ${backoffs.length}`);
  if (!mdLawHolds) throw new Error("F-A FAIL: wip trajectory violates MD law max(1, floor(wip*0.5))");
  if (!monotone) throw new Error("F-A FAIL: wip increased during the storm (AIMD inversion)");
  if (probeAttempts !== 3) throw new Error(`F-A FAIL: expected 3 probe attempts (2 storms + 1 landed), got ${probeAttempts}`);
  if (!tokenConservationHolds(res.replay)) throw new Error("F-A FAIL: p+m = c+r broken");
  if (res.replay.fitness !== 1 || res.replay.soundTermination !== true) {
    throw new Error("F-A FAIL: storm did not recover to sound termination");
  }
  if (recoveredWip < 1) throw new Error("F-A FAIL: no completion telemetry after recovery");
  console.log("F-A PASS");
}

// ---------- F-B: grace=0 boundary on the live-writer settle guard ----------
{
  const seqNet: WorkflowNetJson = {
    places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }],
    transitions: [
      { id: "t_a", label: "A", activityId: "A", silent: false },
      { id: "t_b", label: "B", activityId: "B", silent: false }
    ],
    pre: { t_a: ["p0"], t_b: ["p1"] },
    post: { t_a: ["p1"], t_b: ["p2"] },
    sourcePlace: "p0",
    sinkPlace: "p2"
  };
  let compRan = 0;
  const res = await executeTransactionalLifecycle(
    seqNet,
    {
      A: {
        run: async () => ({ ok: true }),
        compensate: async () => {
          compRan += 1;
        }
      },
      B: {
        // Never settles: live writer. timeoutMs 30 aborts it; abortGraceMs 0 must
        // skip the settle wait and refuse immediately (boundary value, not default 250).
        run: () => new Promise<never>(() => {}),
        compensate: async () => {
          compRan += 100;
        },
        timeoutMs: 30,
        abortGraceMs: 0
      }
    },
    { maxWallClockMs: 10_000 }
  );

  const skipEvent = res.events.find((e) => e.type === "lifecycle_rollback_skipped");
  const compEvents = res.events.filter((e) => e.type === "transition_compensated");
  const skippedEvents = compEvents.filter(
    (e) => e.attributes.some((a) => a.name === "status" && a.value === "skipped")
  );

  console.log("F-B ok:", res.ok, "| refusal:", res.refusalCode,
    "| skippedCount:", res.compensationSkippedCount, "| failures:", res.compensationFailures,
    "| compensated:", res.compensatedCount, "| compRan:", compRan);

  if (res.ok !== false) throw new Error("F-B FAIL: live writer was not refused");
  if (res.refusalCode !== "ROLLBACK_FAILED") throw new Error(`F-B FAIL: expected ROLLBACK_FAILED, got ${res.refusalCode}`);
  if (res.compensationSkippedCount !== 1) throw new Error(`F-B FAIL: expected 1 skipped compensation, got ${res.compensationSkippedCount}`);
  if (res.compensationFailures !== 0) throw new Error("F-B FAIL: skip must not double-count as failure");
  if (res.compensatedCount !== 0) throw new Error("F-B FAIL: no compensation may run past a live writer");
  if (compRan !== 0) throw new Error(`F-B FAIL: compensators actually invoked (${compRan}) past a live writer`);
  if (!skipEvent) throw new Error("F-B FAIL: lifecycle_rollback_skipped event missing");
  if (skippedEvents.length !== 1) throw new Error(`F-B FAIL: expected 1 skipped compensated event, got ${skippedEvents.length}`);
  console.log("F-B PASS");
}

console.log("A15 wave-6 falsifiers: ALL PASS");
