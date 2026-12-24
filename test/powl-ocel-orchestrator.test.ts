import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AimdWipController,
  compilePowlToWorkflowNet,
  deriveFollowUpPowl,
  executePowlWithTokenReplay,
  runAutonomicLoop,
  tokenConservationHolds,
  transitiveClosure,
  validateDisjointWriteScopes,
  validatePowlTree,
  type PowlNode
} from "../src/powl-ocel-orchestrator.ts";
import { normalizeWriteScope, scopesOverlap } from "../src/adapters/executors/lease-lock.ts";

describe("POWL v2 -> Workflow Net -> Token-Based Replay & OCEL 2.0", () => {
  test("rejects cycles and irreflexive violations in nested PartialOrder", () => {
    const cyclic: PowlNode = {
      kind: "partial_order",
      id: "root",
      children: [
        { kind: "activity", id: "a", label: "A", objectType: "Artifact" },
        { kind: "activity", id: "b", label: "B", objectType: "Artifact" }
      ],
      order: [["a", "b"], ["b", "a"]]
    };
    expect(() => validatePowlTree(cyclic)).toThrow("cycle detected");
  });

  test("compiles POWL PartialOrder to a sound Workflow Net and achieves fitness = 1.0", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "castle-sound",
      children: [
        { kind: "activity", id: "manifest", label: "Pin Manifest", objectType: "Artifact" },
        { kind: "activity", id: "scorecard", label: "Scorecard Adapter", objectType: "Artifact" },
        { kind: "activity", id: "trivy", label: "Trivy Adapter", objectType: "Artifact" },
        { kind: "activity", id: "court", label: "5-Agent Court", objectType: "Artifact" }
      ],
      order: [
        ["manifest", "scorecard"],
        ["manifest", "trivy"],
        ["scorecard", "court"],
        ["trivy", "court"]
      ]
    };

    const net = compilePowlToWorkflowNet(powl);
    // A16 crash-sled hardening (was: two toBeTruthy() existence probes, which
    // stay green on any truthy garbage — a renamed, swapped, or duplicated
    // boundary place would pass them). Allocation law verified live 2026-12-12:
    // the shared seq counter allocates the source place FIRST, then the sink,
    // before any body place, so a fresh compile pins to deterministic ids.
    expect(net.sourcePlace).toBe("p_source_1");
    expect(net.sinkPlace).toBe("p_sink_2");
    // WF-net structural preconditions the soundness checker itself refuses on
    // (checkWfNetStructuralPreconditions): both boundary places exist in the
    // net and are distinct (•i = ∅ / i == o are compile-time refusals there).
    const placeIds = new Set(net.places.map((p) => p.id));
    expect(placeIds.has(net.sourcePlace)).toBe(true);
    expect(placeIds.has(net.sinkPlace)).toBe(true);
    expect(net.sourcePlace).not.toBe(net.sinkPlace);
    // Replay path actually flows through the pinned boundaries: some
    // transition consumes from the source (pre, keyed by transition id →
    // input places) and some transition produces into the sink (post →
    // output places). A net with dangling boundary places would fail these.
    const consumesSource = net.transitions.some((t) => net.pre.get(t.id)?.includes(net.sourcePlace));
    const producesSink = net.transitions.some((t) => net.post.get(t.id)?.includes(net.sinkPlace));
    expect(consumesSource).toBe(true);
    expect(producesSink).toBe(true);

    const fired: string[] = [];
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      fired.push(t.activityId!);
      return { ok: true, exitCode: 0 };
    }, { tomlPath: "zcode-cli.toml" });

    expect(fired[0]).toBe("manifest");
    expect(fired[fired.length - 1]).toBe("court");
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
    // OCEL 2.0 O2O relationships & dynamic attributes present
    expect(res.ocel.objects.some((o) => o.relationships.some((r) => r.qualifier === "part_of"))).toBe(true);
  });

  test("degrades token-replay fitness < 1.0 and halts on refused transition", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "castle-refuse",
      children: [
        { kind: "activity", id: "probe", label: "Probe", objectType: "Artifact" },
        { kind: "activity", id: "publish", label: "Publish", objectType: "Artifact" }
      ],
      order: [["probe", "publish"]]
    };

    const fired: string[] = [];
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      fired.push(t.activityId!);
      return { ok: false, exitCode: 1, detail: "SHA256_MISMATCH" };
    });

    expect(fired).toEqual(["probe"]);
    expect(res.replay.soundTermination).toBe(false);
    expect(res.replay.fitness).toBeLessThan(1);
    expect(res.ocel.events.some((e) => e.type === "transition_refused")).toBe(true);
  });

  test("autonomic AIMD returns token on transport backpressure and recovers to fitness = 1.0", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "castle-aimd",
      children: [
        { kind: "activity", id: "a1", label: "A1", objectType: "Artifact" },
        { kind: "activity", id: "a2", label: "A2", objectType: "Artifact" }
      ],
      order: []
    };

    let attempts = 0;
    const res = await executePowlWithTokenReplay(
      powl,
      async () => {
        attempts += 1;
        if (attempts === 1) return { ok: false, transportBackpressure: true, exitCode: 1, detail: "UND_ERR_CONNECT_TIMEOUT" };
        return { ok: true, exitCode: 0 };
      }
    );

    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.ocel.events.some((e) => e.type === "wip_backoff")).toBe(true);
  });

  test("falsifier: drainSilent must not kill PowlLoop.redoBranch when redo requested", async () => {
    const powl: PowlNode = {
      kind: "loop",
      id: "L",
      maxIterations: 2,
      doBranch: { kind: "activity", id: "do", label: "DO", objectType: "Artifact" },
      redoBranch: { kind: "activity", id: "redo", label: "REDO", objectType: "Artifact" }
    };
    const fired: string[] = [];
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      fired.push(t.activityId!);
      // Request redo after the first do so the redoBranch is taken once.
      return { ok: true, exitCode: 0, redo: t.activityId === "do" && fired.filter((x) => x === "do").length === 1 };
    });
    expect(fired).toContain("redo");
    expect(fired.filter((x) => x === "do").length).toBe(2);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.fitness).toBe(1);
  });

  test("falsifier: loop(tau,tau) must terminate (no drainSilent livelock)", async () => {
    const powl: PowlNode = {
      kind: "loop",
      id: "Ltau",
      doBranch: { kind: "tau", id: "doTau" },
      redoBranch: { kind: "tau", id: "redoTau" }
    };
    const res = await Promise.race([
      executePowlWithTokenReplay(powl, async () => ({ ok: true, exitCode: 0 })),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("loop(tau,tau) hung — drainSilent livelock")), 500)
      )
    ]);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.fitness).toBe(1);
  });

  test("falsifier: silent XOR branch must not starve visible sibling", async () => {
    const powl: PowlNode = {
      kind: "xor",
      id: "X",
      branches: [
        { kind: "activity", id: "A", label: "A", objectType: "Artifact" },
        { kind: "tau", id: "silentB" }
      ]
    };
    const fired: string[] = [];
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      fired.push(t.activityId!);
      return { ok: true, exitCode: 0 };
    });
    expect(fired).toEqual(["A"]);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.fitness).toBe(1);
  });

  test("falsifier: WIP>=2 must not fire all XOR branches (no negative marking)", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "root",
      children: [
        { kind: "activity", id: "warm1", label: "W1", objectType: "Artifact" },
        { kind: "activity", id: "warm2", label: "W2", objectType: "Artifact" },
        {
          kind: "xor",
          id: "X",
          branches: [
            { kind: "activity", id: "xa", label: "XA", objectType: "Artifact" },
            { kind: "activity", id: "xb", label: "XB", objectType: "Artifact" }
          ]
        }
      ],
      order: [
        ["warm1", "X"],
        ["warm2", "X"]
      ]
    };
    const fired: string[] = [];
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      fired.push(t.activityId!);
      await new Promise((r) => setTimeout(r, 5));
      return { ok: true, exitCode: 0 };
    });
    const xorFired = fired.filter((x) => x === "xa" || x === "xb");
    expect(xorFired).toHaveLength(1);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.equilibriumWip).toBeGreaterThanOrEqual(2);
  });

  test("autonomic loop never empties queue: synthesizes follow-up POWL cycles from R_t", async () => {
    const initial: PowlNode = {
      kind: "activity",
      id: "seed",
      label: "Seed Work",
      objectType: "Artifact"
    };

    const cycles = await runAutonomicLoop(
      initial,
      async () => ({ ok: true, exitCode: 0 }),
      { maxCycles: 3 }
    );

    expect(cycles).toHaveLength(3);
    expect(cycles[0]!.workflowId).toBe("seed");
    expect(cycles[1]!.workflowId).toContain("verify-c2");
    expect(cycles[2]!.workflowId).toContain("verify-c3");
    expect(cycles.every((c) => c.replay.fitness === 1 && c.replay.soundTermination)).toBe(true);

    // Refused cycle derives a remediation POWL
    const refusedCycle = await executePowlWithTokenReplay(initial, async () => ({ ok: false, exitCode: 1 }));
    const followUp = deriveFollowUpPowl(refusedCycle, 2);
    expect(followUp.id).toContain("remediate-c2");
  });
});

describe("A1 POWL AST soundness (transition-id namespace + write scopes)", () => {
  test("falsifier: tau id enter_L inside loop L no longer collides; fitness = 1", async () => {
    // Evidence: a1-transition-id-collision-repro.json — previously duplicate tau_enter_L → fitness 0.5
    const powl: PowlNode = {
      kind: "loop",
      id: "L",
      doBranch: { kind: "tau", id: "enter_L" },
      redoBranch: { kind: "activity", id: "redoL", label: "Redo", objectType: "Artifact" }
    };

    const net = compilePowlToWorkflowNet(powl);
    const ids = net.transitions.map((t) => t.id);
    expect(ids.length).toBe(new Set(ids).size);
    expect(net.pre.size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith("__powl_t_"))).toBe(true);

    let redoFired = 0;
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      if (t.activityId === "redoL") {
        redoFired += 1;
        // First redo attempt exits the loop (executor returns ok without redo flag;
        // silent exit fires after do completes — loop body is tau then optional redo).
        return { ok: true, exitCode: 0 };
      }
      return { ok: true, exitCode: 0 };
    });

    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
    expect(res.replay.missing).toBe(0);
    expect(res.replay.remaining).toBe(0);
    expect(redoFired).toBe(0); // exit takes silent path; redo activity never enabled without redo token path
  });

  test("falsifier: tau fork_po1 / end_po1 under PO po1 compile with unique ids + fitness 1", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "po1",
      children: [
        { kind: "tau", id: "fork_po1" },
        { kind: "tau", id: "end_po1" }
      ],
      order: [["fork_po1", "end_po1"]]
    };
    const net = compilePowlToWorkflowNet(powl);
    const ids = net.transitions.map((t) => t.id);
    expect(ids.length).toBe(new Set(ids).size);
    expect(net.pre.size).toBe(ids.length);

    const res = await executePowlWithTokenReplay(powl, async () => ({ ok: true, exitCode: 0 }));
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
  });

  test("falsifier: tau join_P_v under ordered PO does not collide with structural join", async () => {
    const powl: PowlNode = {
      kind: "partial_order",
      id: "P",
      children: [
        { kind: "activity", id: "u", label: "U", objectType: "Artifact" },
        { kind: "tau", id: "join_P_v" },
        { kind: "activity", id: "v", label: "V", objectType: "Artifact" }
      ],
      order: [
        ["u", "join_P_v"],
        ["join_P_v", "v"]
      ]
    };
    const net = compilePowlToWorkflowNet(powl);
    const ids = net.transitions.map((t) => t.id);
    expect(ids.length).toBe(new Set(ids).size);
    expect(net.pre.size).toBe(ids.length);

    const fired: string[] = [];
    const res = await executePowlWithTokenReplay(powl, async (t) => {
      if (t.activityId) fired.push(t.activityId);
      return { ok: true, exitCode: 0 };
    });
    expect(fired).toEqual(["u", "v"]);
    expect(res.replay.fitness).toBe(1);
    expect(res.replay.soundTermination).toBe(true);
  });

  test("transitiveClosure exposes ≺⁺ for covering relations", () => {
    const closure = transitiveClosure(["a", "b", "c"], [["a", "b"], ["b", "c"]]);
    expect(closure.has("a->b")).toBe(true);
    expect(closure.has("b->c")).toBe(true);
    expect(closure.has("a->c")).toBe(true);
    expect(closure.has("c->a")).toBe(false);
  });

  test("validateDisjointWriteScopes: overlapping unordered targetFiles → WRITE_SCOPE_CONFLICT", () => {
    const po: PowlNode = {
      kind: "partial_order",
      id: "conflict-po",
      children: [
        { kind: "activity", id: "w1", label: "W1", objectType: "Artifact", targetFile: "src/a.ts" },
        { kind: "activity", id: "w2", label: "W2", objectType: "Artifact", targetFile: "src/a.ts" }
      ],
      order: []
    };
    expect(po.kind).toBe("partial_order");
    if (po.kind !== "partial_order") return;
    const violations = validateDisjointWriteScopes(po);
    expect(violations.length).toBe(1);
    expect(violations[0]!.overlap).toContain("src/a.ts");
    expect(() => validatePowlTree(po)).toThrow("WRITE_SCOPE_CONFLICT");
  });

  test("validateDisjointWriteScopes: ordered or disjoint scopes pass; readonly fan-out free", () => {
    const ordered: PowlNode = {
      kind: "partial_order",
      id: "ordered-po",
      children: [
        { kind: "activity", id: "w1", label: "W1", objectType: "Artifact", targetFile: "src/a.ts" },
        { kind: "activity", id: "w2", label: "W2", objectType: "Artifact", targetFile: "src/a.ts" }
      ],
      order: [["w1", "w2"]]
    };
    expect(() => validatePowlTree(ordered)).not.toThrow();

    const disjoint: PowlNode = {
      kind: "partial_order",
      id: "disjoint-po",
      children: [
        { kind: "activity", id: "w1", label: "W1", objectType: "Artifact", targetFile: "src/a.ts" },
        { kind: "activity", id: "w2", label: "W2", objectType: "Artifact", targetFile: "src/b.ts" }
      ],
      order: []
    };
    expect(() => validatePowlTree(disjoint)).not.toThrow();

    const readonlyFanout: PowlNode = {
      kind: "partial_order",
      id: "ro-po",
      children: [
        { kind: "activity", id: "r1", label: "R1", objectType: "Artifact" },
        { kind: "activity", id: "r2", label: "R2", objectType: "Artifact" }
      ],
      order: []
    };
    expect(() => validatePowlTree(readonlyFanout)).not.toThrow();
  });

  test("falsifier: defaultResolveOverlap is form-blind — equivalent-path spellings of ONE physical file pass the unordered disjointness court that the exact spelling refuses, while the lease-layer fold law (lease-lock, the runtime disjointness surface) overlaps every one of them; refusal side lives in the resolver, outside this lane's lease", () => {
    // A16 crash-sled, probed live 2026-12-11. defaultResolveOverlap compares
    // raw spellings (exact equality + a trailing-glob prefix approximation),
    // so two unordered mutating activities claiming the same physical file
    // under different path forms compile clean: no violation, no
    // WRITE_SCOPE_CONFLICT. The lease layer that actually serializes runs the
    // fold law (separator/dot-segment/glob-strip collapse) and maps each alias
    // pair to one physical scope — the compile-time court and the runtime
    // court disagree, and the runtime layer is the one that sees the
    // collision. Each admit is pinned as it stands and flips red when the
    // owning lane folds the resolver.
    const poFor = (x: string, y: string, id: string) => {
      const po: PowlNode = {
        kind: "partial_order",
        id,
        children: [
          { kind: "activity", id: "w1", label: "W1", objectType: "Artifact", targetFile: x },
          { kind: "activity", id: "w2", label: "W2", objectType: "Artifact", targetFile: y }
        ],
        order: []
      };
      if (po.kind !== "partial_order") throw new Error("unreachable");
      return po;
    };
    // Literal non-existent root keeps normalizeWriteScope in its deterministic
    // literal-fold branch (no realpath dependence on the probe environment).
    const leaseOverlaps = (x: string, y: string): boolean => {
      const a = normalizeWriteScope("a16-alias-probe-ws", [x]);
      const b = normalizeWriteScope("a16-alias-probe-ws", [y]);
      return a.some((p) => b.some((q) => scopesOverlap(p, q)));
    };

    // (1) The alias family the resolver misses, one form per fold rule:
    // "./" lead segment, doubled separator, interior dot segment, trailing
    // separator (directory scope), and the `/**` globstar suffix (the
    // resolver's arms match "/*" and "*" suffixes but not "/**").
    const aliasForms: Array<[string, string]> = [
      ["./src/a.ts", "src/a.ts"],
      ["src//a.ts", "src/a.ts"],
      ["src/./a.ts", "src/a.ts"],
      ["src/", "src/a.ts"],
      ["src/**", "src/a.ts"]
    ];
    for (const [x, y] of aliasForms) {
      const po = poFor(x, y, `alias-${x}->${y}`);
      expect(validateDisjointWriteScopes(po)).toHaveLength(0);
      expect(() => validatePowlTree(po)).not.toThrow();
      // Cross-surface discrimination: the runtime fold sees the collision the
      // compile-time court just admitted.
      expect(leaseOverlaps(x, y)).toBe(true);
    }

    // (2) The miss is exactly the unfolded alias class, not glob-blindness:
    // the single-star arm fires, so the identical directory prefix with a
    // "/*" suffix still conflicts.
    const star = poFor("src/*", "src/a.ts", "alias-single-star");
    expect(validateDisjointWriteScopes(star)).toHaveLength(1);
    expect(() => validatePowlTree(star)).toThrow("WRITE_SCOPE_CONFLICT");

    // (3) Case form: raw equality is case-sensitive, so the court always
    // misses it; the lease layer folds case only on darwin/win32 (CASE_FOLD).
    // Each side is asserted under its own platform law so the battery stays
    // falsifiable everywhere and load-bearing where the fold is real.
    const casePo = poFor("SRC/a.ts", "src/a.ts", "alias-case");
    expect(validateDisjointWriteScopes(casePo)).toHaveLength(0);
    if (process.platform === "darwin" || process.platform === "win32") {
      expect(leaseOverlaps("SRC/a.ts", "src/a.ts")).toBe(true);
    }

    // (4) Negative control: the exact spelling conflicts on both surfaces —
    // the admit direction above cannot be confused with universal blindness.
    const exact = poFor("src/a.ts", "src/a.ts", "alias-exact");
    expect(validateDisjointWriteScopes(exact)).toHaveLength(1);
    expect(() => validatePowlTree(exact)).toThrow("WRITE_SCOPE_CONFLICT");
    expect(leaseOverlaps("src/a.ts", "src/a.ts")).toBe(true);
  });
});

describe("STEP_TIMEOUT settle guard — concurrent workspace corruption falsifier", () => {
  test("timed-out executor settling within grace has its late write rolled back; run recovers", async () => {
    // Antigravity: pre-fix, snap.rollback fired the moment the timeout race rejected,
    // racing the still-running executor — a write landing after the rollback survived
    // and contaminated the next reservation's snapshot baseline.
    const workspaceDir = mkdtempSync(join(tmpdir(), "powl-settle-guard-"));
    try {
      let attempts = 0;
      const res = await executePowlWithTokenReplay(
        { kind: "activity", id: "guard", label: "Guard", objectType: "Artifact" },
        async () => {
          attempts += 1;
          if (attempts === 1) {
            await new Promise((r) => setTimeout(r, 60));
            writeFileSync(join(workspaceDir, "late-write.txt"), "written after the timeout race lost");
            return { ok: false, transportBackpressure: true, exitCode: 1, detail: "late backpressure" };
          }
          return { ok: true, exitCode: 0 };
        },
        { workspaceDir, stepTimeoutMs: 20 }
      );
      expect(attempts).toBe(2); // grace-settled -> rolled back -> re-queued -> recovered
      expect(res.replay.soundTermination).toBe(true);
      expect(res.replay.fitness).toBe(1);
      expect(tokenConservationHolds(res.replay)).toBe(true);
      // The late write landed BEFORE the rollback (grace settle), so the restore removed it.
      expect(existsSync(join(workspaceDir, "late-write.txt"))).toBe(false);
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });

  test("falsifier: executor still running after grace refuses rollback (ROLLBACK_FAILED, no re-fire)", async () => {
    const workspaceDir = mkdtempSync(join(tmpdir(), "powl-settle-refuse-"));
    try {
      let attempts = 0;
      const res = await executePowlWithTokenReplay(
        { kind: "activity", id: "zombie", label: "Zombie", objectType: "Artifact" },
        async () => {
          attempts += 1;
          await new Promise((r) => setTimeout(r, 300));
          return { ok: true, exitCode: 0 };
        },
        { workspaceDir, stepTimeoutMs: 10, abortGraceMs: 40 }
      );
      expect(attempts).toBe(1); // fail-closed halt: no re-fire against a live writer
      expect(res.refusalCode).toBe("ROLLBACK_FAILED");
      expect(res.replay.soundTermination).toBe(false);
      expect(tokenConservationHolds(res.replay)).toBe(true);
      const refusedEv = res.ocel.events.find((e) => e.type === "transition_refused");
      expect(refusedEv?.attributes.find((a) => a.name === "reason")?.value).toBe("ROLLBACK_FAILED");
      expect(res.ocel.events.some((e) => e.type === "workspace_rolled_back")).toBe(false);
    } finally {
      rmSync(workspaceDir, { recursive: true, force: true });
    }
  });
});
