import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { alignTraceAStar, type AlignmentResult } from "./compliance/conformance.ts";
import { ComplianceRefusalError } from "./compliance/config.ts";
import {
  KingmanScheduler,
  type KingmanMetricsSnapshot,
  type KingmanSchedulerConfig,
  type TransportTelemetrySample
} from "./compliance/kingman-scheduler.ts";
import {
  captureWorkspaceSnapshot,
  SignatureRetryLimiter,
  TransactionalRollbackError,
  type WorkspaceSnapshotHandle
} from "./compliance/transactional-net.ts";

/**
 * Formal POWL v2 (Kourani & van der Aalst) + Workflow-Net Token-Based Replay
 * + IEEE OCEL 2.0 (Berti, Koren, van der Aalst et al.) Execution Engine.
 *
 * Architecture:
 *   1. Recursive POWL v2 AST: Activity | Tau | Xor | Loop(do, redo) | PartialOrder(V, ≺)
 *      — sound by construction (free of deadlocks & livelocks).
 *   2. Exact POWL -> Sound Workflow Net (Petri Net: P, T, F, i, o) compiler.
 *   3. Token-Based Replay Engine computing Van der Aalst fitness:
 *        fitness = 0.5 * (1 - m/c) + 0.5 * (1 - r/p)
 *      with fail-closed conformance (refuses firing unenabled transitions).
 *   4. True OCEL 2.0 log: E2O (event-to-object), O2O (object-to-object),
 *      timestamped dynamic object attributes, and convergence/divergence.
 */

// ---------------------------------------------------------------------------
// 1. Recursive POWL v2 AST (Sound by Construction)
// ---------------------------------------------------------------------------

/** readonly = free concurrent fan-out; mutating = needs order or disjoint scopes (ARD §3.1.3). */
export type ActivityKind = "readonly" | "mutating";

export type PowlActivity = {
  kind: "activity";
  id: string;
  label: string;
  objectType: string;
  targetFile?: string;
  /** Optional; bare activities default to readonly fan-out; `targetFile` ⇒ mutating singleton scope. */
  activityKind?: ActivityKind;
  fileScope?: string[];
  /** Optional dead-route marker: when true, this route is refuted/unreachable and pruned during compilation. */
  refuted?: boolean;
};

export type PowlPartialOrder = {
  kind: "partial_order";
  id: string;
  children: PowlNode[];
  order: ReadonlyArray<readonly [string, string]>;
  /** Optional dead-route marker: when true, this route is refuted/unreachable and pruned during compilation. */
  refuted?: boolean;
};

export type PowlOneOf = {
  kind: "oneof";
  id: string;
  /** Undecidable environment / HTN-FOND nondeterministic branches (ferroplan -> POWL v2). */
  branches: PowlNode[];
  /** Optional rationale describing why branch selection is environment-controlled / undecidable. */
  reason?: string;
  /** Optional explicit 0-based branch index resolved by an external Control Surface oracle. */
  resolvedBranchIndex?: number;
  /** Optional dead-route marker: when true, this route is refuted/unreachable and pruned during compilation. */
  refuted?: boolean;
};

export type PowlNode =
  | PowlActivity
  | { kind: "tau"; id: string; refuted?: boolean }
  | { kind: "xor"; id: string; branches: PowlNode[]; refuted?: boolean }
  | PowlOneOf
  | { kind: "loop"; id: string; doBranch: PowlNode; redoBranch: PowlNode; maxIterations?: number; refuted?: boolean }
  | PowlPartialOrder;

export interface WriteScopeViolation {
  a: string;
  b: string;
  overlap: string[];
}

/**
 * Transitive closure ≺⁺ encoded as `${u}->${v}` (ARD §3.1.2).
 * Stored edges need not be transitively closed; semantics use ≺⁺.
 */
export function transitiveClosure(
  nodes: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>
): Set<string> {
  const adj = new Map<string, string[]>();
  for (const id of nodes) adj.set(id, []);
  for (const [u, v] of edges) {
    if (!adj.has(u)) adj.set(u, []);
    adj.get(u)!.push(v);
  }
  const closure = new Set<string>();
  for (const u of nodes) {
    const stack = [...(adj.get(u) ?? [])];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const v = stack.pop()!;
      if (seen.has(v)) continue;
      seen.add(v);
      closure.add(`${u}->${v}`);
      for (const w of adj.get(v) ?? []) stack.push(w);
    }
  }
  return closure;
}

/** Exact + simple trailing-`*` glob intersection approx for Explore (ARD §3.1.3). */
export function defaultResolveOverlap(a: string[], b: string[]): string[] {
  const overlap: string[] = [];
  const seen = new Set<string>();
  const push = (s: string) => {
    if (!seen.has(s)) {
      seen.add(s);
      overlap.push(s);
    }
  };
  for (const x of a) {
    for (const y of b) {
      if (x === y) {
        push(x);
        continue;
      }
      if (x.endsWith("/*") && y.startsWith(x.slice(0, -1))) push(`${x}∩${y}`);
      else if (y.endsWith("/*") && x.startsWith(y.slice(0, -1))) push(`${x}∩${y}`);
      else if (x.endsWith("*") && y.startsWith(x.slice(0, -1))) push(`${x}∩${y}`);
      else if (y.endsWith("*") && x.startsWith(y.slice(0, -1))) push(`${x}∩${y}`);
    }
  }
  return overlap;
}

function effectiveActivityKind(a: PowlActivity): ActivityKind {
  if (a.activityKind) return a.activityKind;
  if (a.targetFile || (a.fileScope && a.fileScope.length > 0)) return "mutating";
  return "readonly";
}

function effectiveFileScope(a: PowlActivity): string[] {
  if (a.fileScope && a.fileScope.length > 0) return a.fileScope;
  if (a.targetFile) return [a.targetFile];
  return [];
}

interface SubtreeWriteScope {
  hasMutating: boolean;
  hasEmptyMutating: boolean;
  scopes: string[];
}

function collectSubtreeWriteScope(node: PowlNode): SubtreeWriteScope {
  if (node.kind === "activity") {
    if (effectiveActivityKind(node) !== "mutating") {
      return { hasMutating: false, hasEmptyMutating: false, scopes: [] };
    }
    const s = effectiveFileScope(node);
    return {
      hasMutating: true,
      hasEmptyMutating: s.length === 0,
      scopes: [...s]
    };
  }
  if (node.kind === "tau") {
    return { hasMutating: false, hasEmptyMutating: false, scopes: [] };
  }
  const children: PowlNode[] =
    node.kind === "xor" || node.kind === "oneof"
      ? node.branches
      : node.kind === "loop"
        ? [node.doBranch, node.redoBranch]
        : node.children;
  let hasMutating = false;
  let hasEmptyMutating = false;
  const seen = new Set<string>();
  const scopes: string[] = [];
  for (const child of children) {
    const sub = collectSubtreeWriteScope(child);
    if (sub.hasMutating) hasMutating = true;
    if (sub.hasEmptyMutating) hasEmptyMutating = true;
    for (const f of sub.scopes) {
      if (!seen.has(f)) {
        seen.add(f);
        scopes.push(f);
      }
    }
  }
  return { hasMutating, hasEmptyMutating, scopes };
}

/**
 * WIP>1 safety: unordered mutating activities (including inside compound xor/loop/partial_order
 * descendants) must have disjoint write scopes (ARD §3.1.3).
 * Returns violations; callers fail-closed with WRITE_SCOPE_CONFLICT.
 */
export function validateDisjointWriteScopes(
  po: PowlPartialOrder,
  resolveOverlap: (a: string[], b: string[]) => string[] = defaultResolveOverlap
): WriteScopeViolation[] {
  const childIds = po.children.map((c) => c.id);
  const prec = transitiveClosure(childIds, po.order);
  const childScopes = po.children.map((c) => ({ node: c, scope: collectSubtreeWriteScope(c) }));
  const violations: WriteScopeViolation[] = [];

  for (let i = 0; i < childScopes.length; i++) {
    for (let j = i + 1; j < childScopes.length; j++) {
      const u = childScopes[i]!;
      const v = childScopes[j]!;
      if (!u.scope.hasMutating || !v.scope.hasMutating) continue;
      const ordered =
        prec.has(`${u.node.id}->${v.node.id}`) || prec.has(`${v.node.id}->${u.node.id}`);
      if (ordered) continue;
      if (
        u.scope.hasEmptyMutating ||
        v.scope.hasEmptyMutating ||
        u.scope.scopes.length === 0 ||
        v.scope.scopes.length === 0
      ) {
        violations.push({
          a: u.node.id,
          b: v.node.id,
          overlap: ["∅-scope (mutating activities require fileScope/targetFile when unordered)"]
        });
        continue;
      }
      const overlap = resolveOverlap(u.scope.scopes, v.scope.scopes);
      if (overlap.length > 0) violations.push({ a: u.node.id, b: v.node.id, overlap });
    }
  }
  return violations;
}

/**
 * Validates that every PartialOrder node in a POWL tree is a strict partial order
 * (irreflexive, asymmetric, acyclic) and all node IDs are unique.
 * Also enforces disjoint write scopes for unordered mutating activities (ARD §3.1.3).
 */
export function validatePowlTree(root: PowlNode): void {
  const seenIds = new Set<string>();
  const walk = (node: PowlNode) => {
    if (seenIds.has(node.id)) throw new Error(`POWL violation: duplicate node id "${node.id}"`);
    seenIds.add(node.id);
    if (node.kind === "xor") {
      if (node.branches.length < 2) throw new Error(`POWL XOR "${node.id}" requires >= 2 branches`);
      node.branches.forEach(walk);
    } else if (node.kind === "oneof") {
      if (node.branches.length < 2) throw new Error(`POWL ONEOF "${node.id}" requires >= 2 branches`);
      if (
        node.resolvedBranchIndex !== undefined &&
        (!Number.isInteger(node.resolvedBranchIndex) ||
          node.resolvedBranchIndex < 0 ||
          node.resolvedBranchIndex >= node.branches.length)
      ) {
        throw new Error(
          `POWL ONEOF "${node.id}": resolvedBranchIndex ${node.resolvedBranchIndex} out of range [0, ${node.branches.length - 1}]`
        );
      }
      node.branches.forEach(walk);
    } else if (node.kind === "loop") {
      walk(node.doBranch);
      walk(node.redoBranch);
    } else if (node.kind === "partial_order") {
      if (node.children.length === 0) throw new Error(`POWL PO "${node.id}" requires >= 1 child`);
      const childIds = new Set(node.children.map((c) => c.id));
      const adj = new Map<string, string[]>();
      const inDeg = new Map<string, number>();
      for (const id of childIds) { adj.set(id, []); inDeg.set(id, 0); }
      for (const [u, v] of node.order) {
        if (!childIds.has(u) || !childIds.has(v)) {
          throw new Error(`POWL PO "${node.id}": order edge (${u} ≺ ${v}) references non-child`);
        }
        if (u === v) throw new Error(`POWL PO "${node.id}": irreflexivity violated on "${u}"`);
        adj.get(u)!.push(v);
        inDeg.set(v, (inDeg.get(v) ?? 0) + 1);
      }
      const q = [...childIds].filter((id) => inDeg.get(id) === 0);
      let visited = 0;
      while (q.length > 0) {
        const cur = q.shift()!;
        visited += 1;
        for (const nxt of adj.get(cur)!) {
          const d = inDeg.get(nxt)! - 1;
          inDeg.set(nxt, d);
          if (d === 0) q.push(nxt);
        }
      }
      if (visited !== childIds.size) {
        throw new Error(`POWL PO "${node.id}": cycle detected (violates strict partial order)`);
      }
      const scopeViolations = validateDisjointWriteScopes(node);
      if (scopeViolations.length > 0) {
        const v0 = scopeViolations[0]!;
        throw new Error(
          `WRITE_SCOPE_CONFLICT: POWL PO "${node.id}": unordered mutating activities "${v0.a}" and "${v0.b}" overlap ${JSON.stringify(v0.overlap)}`
        );
      }
      node.children.forEach(walk);
    }
  };
  walk(root);
}

// ---------------------------------------------------------------------------
// 2. POWL -> Sound Workflow Net (Petri Net) Compiler
// ---------------------------------------------------------------------------

export interface Place {
  id: string;
  objectType: string;
}

export interface Transition {
  id: string;
  label: string;
  silent: boolean;
  activityId?: string;
  /** For loop exit τ transitions: the owning PowlLoop node id. */
  loopExitFor?: string;
  /** For HTN-FOND oneof branch gate τ transitions: the owning PowlOneOf node id. */
  oneOfId?: string;
  /** 0-based branch index within the owning PowlOneOf node. */
  oneOfBranchIndex?: number;
  /** Optional rationale for why this oneof branch is undecidable. */
  oneOfReason?: string;
  objectType: string;
  targetFile?: string;
  activityKind?: ActivityKind;
  fileScope?: string[];
}

export interface WorkflowNet {
  places: Place[];
  transitions: Transition[];
  /** Place -> Transition input arcs */
  pre: Map<string, string[]>;
  /** Transition -> Place output arcs */
  post: Map<string, string[]>;
  sourcePlace: string;
  sinkPlace: string;
}

export interface PruneDeadPowlRoutesOptions {
  /** Node IDs explicitly refuted/infeasible and to be pruned from the POWL AST. */
  refutedNodeIds?: ReadonlySet<string> | readonly string[];
}

export interface PruneDeadPowlRoutesResult {
  node: PowlNode;
  prunedNodeIds: string[];
}

/**
 * AST-level dead-route pruning pass for POWL v2 trees:
 * - Removes branches marked `refuted: true` or listed in `refutedNodeIds`.
 * - Collapses single-survivor `xor` nodes directly to their surviving branch.
 * - Collapses `loop` nodes whose `redoBranch` is refuted directly to their `doBranch`.
 * - Propagates infeasibility through `partial_order` (AND-join) and `loop.doBranch`.
 * - Fails closed if the root itself becomes completely infeasible.
 */
export function pruneDeadPowlRoutes(
  root: PowlNode,
  options: PruneDeadPowlRoutesOptions = {}
): PruneDeadPowlRoutesResult {
  const refutedSet =
    options.refutedNodeIds instanceof Set
      ? options.refutedNodeIds
      : new Set(options.refutedNodeIds ?? []);
  const prunedNodeIds: string[] = [];

  const collectIds = (node: PowlNode) => {
    prunedNodeIds.push(node.id);
    if (node.kind === "xor" || node.kind === "oneof") {
      for (const b of node.branches) collectIds(b);
    } else if (node.kind === "loop") {
      collectIds(node.doBranch);
      collectIds(node.redoBranch);
    } else if (node.kind === "partial_order") {
      for (const c of node.children) collectIds(c);
    }
  };

  const prune = (node: PowlNode): PowlNode | null => {
    if (node.refuted === true || refutedSet.has(node.id)) {
      collectIds(node);
      return null;
    }
    if (node.kind === "activity" || node.kind === "tau") {
      return node;
    }
    if (node.kind === "xor") {
      const survivors: PowlNode[] = [];
      for (const branch of node.branches) {
        const pruned = prune(branch);
        if (pruned !== null) survivors.push(pruned);
      }
      if (survivors.length === 0) {
        prunedNodeIds.push(node.id);
        return null;
      }
      if (survivors.length === 1) {
        return survivors[0]!;
      }
      return { ...node, branches: survivors };
    }
    if (node.kind === "oneof") {
      if (node.resolvedBranchIndex !== undefined) {
        const chosenIdx = node.resolvedBranchIndex;
        for (let i = 0; i < node.branches.length; i += 1) {
          if (i !== chosenIdx) collectIds(node.branches[i]!);
        }
        const prunedChosen = prune(node.branches[chosenIdx]!);
        if (prunedChosen === null) {
          prunedNodeIds.push(node.id);
          return null;
        }
        // Keep the resolved oneof node with its single surviving branch at index 0
        // and preserve resolvedBranchIndex semantics via compiled gate metadata.
        return {
          ...node,
          branches: [prunedChosen],
          resolvedBranchIndex: 0
        };
      }
      const survivors: PowlNode[] = [];
      for (const branch of node.branches) {
        const pruned = prune(branch);
        if (pruned !== null) survivors.push(pruned);
      }
      if (survivors.length === 0) {
        prunedNodeIds.push(node.id);
        return null;
      }
      if (survivors.length === 1) {
        return survivors[0]!;
      }
      return { ...node, branches: survivors };
    }
    if (node.kind === "loop") {
      const prunedDo = prune(node.doBranch);
      if (prunedDo === null) {
        collectIds(node.redoBranch);
        prunedNodeIds.push(node.id);
        return null;
      }
      const prunedRedo = prune(node.redoBranch);
      if (prunedRedo === null) {
        // Redo route is dead: loop can never iterate, collapse to doBranch.
        return prunedDo;
      }
      return { ...node, doBranch: prunedDo, redoBranch: prunedRedo };
    }
    if (node.kind === "partial_order") {
      const survivors: PowlNode[] = [];
      const idRenames = new Map<string, string>();
      for (const child of node.children) {
        const pruned = prune(child);
        if (pruned === null) {
          // AND-semantics: one infeasible child makes the entire partial order infeasible.
          for (const other of node.children) {
            if (other.id !== child.id && !prunedNodeIds.includes(other.id)) {
              collectIds(other);
            }
          }
          prunedNodeIds.push(node.id);
          return null;
        }
        if (pruned.id !== child.id) idRenames.set(child.id, pruned.id);
        survivors.push(pruned);
      }
      // A dead-route collapse that substitutes the survivor's id (single-survivor xor/oneof,
      // loop whose redo died) would otherwise dangle this PO's order edges: the compiler keys
      // inEdges/outEdges by child id, so an edge naming the old id crashed
      // outEdges.get(u)!.push with a TypeError instead of compiling. Remap edge endpoints
      // through the rename map so the Hasse wiring follows the surviving subtree. Only
      // direct-child ids are referenceable by order edges (validatePowlTree refuses
      // non-child references on the pre-prune tree), so the map is complete by construction.
      const order =
        idRenames.size > 0
          ? node.order.map(
              ([u, v]): readonly [string, string] => [
                idRenames.get(u) ?? u,
                idRenames.get(v) ?? v
              ]
            )
          : node.order;
      return { ...node, children: survivors, order };
    }
    return node;
  };

  const result = prune(root);
  if (result === null) {
    throw new Error(`POWL dead-route pruning: root "${root.id}" has no feasible route (fail-closed)`);
  }
  return { node: result, prunedNodeIds };
}

export interface PruneDeadWorkflowNetResult {
  net: WorkflowNet;
  prunedTransitionIds: string[];
  prunedPlaceIds: string[];
}

/**
 * WorkflowNet-level dead-route pruning pass:
 * Removes transitions and places that are unreachable from `sourcePlace`, cannot reach
 * `sinkPlace`, or are dead (never enabled in any reachable marking when bounded BFS
 * completes without truncation). Operates on a copy so the input net is never mutated.
 */
export function pruneDeadWorkflowNetRoutes(
  net: WorkflowNet,
  options: { refutedTransitionIds?: ReadonlySet<string> | readonly string[] } = {}
): PruneDeadWorkflowNetResult {
  const refutedT =
    options.refutedTransitionIds instanceof Set
      ? options.refutedTransitionIds
      : new Set(options.refutedTransitionIds ?? []);

  let places = net.places.map((p) => ({ ...p }));
  let transitions = net.transitions.map((t) => ({ ...t }));
  const pre = new Map<string, string[]>();
  const post = new Map<string, string[]>();
  for (const t of transitions) {
    pre.set(t.id, [...(net.pre.get(t.id) ?? [])]);
    post.set(t.id, [...(net.post.get(t.id) ?? [])]);
  }

  const prunedTransitionIds: string[] = [];
  const prunedPlaceIds: string[] = [];

  const removeTransitions = (toRemove: Set<string>) => {
    if (toRemove.size === 0) return false;
    transitions = transitions.filter((t) => {
      if (toRemove.has(t.id)) {
        prunedTransitionIds.push(t.id);
        pre.delete(t.id);
        post.delete(t.id);
        return false;
      }
      return true;
    });
    return true;
  };

  const removePlaces = (toRemove: Set<string>) => {
    if (toRemove.size === 0) return false;
    places = places.filter((p) => {
      if (toRemove.has(p.id)) {
        prunedPlaceIds.push(p.id);
        return false;
      }
      return true;
    });
    // Any transition whose preset or postset references a removed place is now broken/dead.
    const brokenT = new Set<string>();
    for (const t of transitions) {
      const ins = pre.get(t.id) ?? [];
      const outs = post.get(t.id) ?? [];
      if (ins.some((p) => toRemove.has(p)) || outs.some((p) => toRemove.has(p))) {
        brokenT.add(t.id);
      }
    }
    removeTransitions(brokenT);
    return true;
  };

  // 1. Remove explicitly refuted transitions
  if (refutedT.size > 0) {
    const explicit = new Set(transitions.filter((t) => refutedT.has(t.id)).map((t) => t.id));
    removeTransitions(explicit);
  }

  // 2. Fixed-point structural i->o connectedness pruning
  const pruneStructural = () => {
    let changed = true;
    while (changed) {
      changed = false;
      const fwd = new Map<string, string[]>();
      const rev = new Map<string, string[]>();
      const addEdge = (from: string, to: string) => {
        if (!fwd.has(from)) fwd.set(from, []);
        fwd.get(from)!.push(to);
        if (!rev.has(to)) rev.set(to, []);
        rev.get(to)!.push(from);
      };
      for (const t of transitions) {
        const tNode = `t:${t.id}`;
        for (const p of pre.get(t.id) ?? []) addEdge(`p:${p}`, tNode);
        for (const p of post.get(t.id) ?? []) addEdge(tNode, `p:${p}`);
      }
      const bfs = (start: string, adj: Map<string, string[]>): Set<string> => {
        const seen = new Set<string>([start]);
        const q = [start];
        let head = 0;
        while (head < q.length) {
          const cur = q[head++]!;
          for (const nxt of adj.get(cur) ?? []) {
            if (!seen.has(nxt)) {
              seen.add(nxt);
              q.push(nxt);
            }
          }
        }
        return seen;
      };
      const fromSource = bfs(`p:${net.sourcePlace}`, fwd);
      const toSink = bfs(`p:${net.sinkPlace}`, rev);

      const deadT = new Set<string>();
      for (const t of transitions) {
        const key = `t:${t.id}`;
        if (!fromSource.has(key) || !toSink.has(key)) deadT.add(t.id);
      }
      if (removeTransitions(deadT)) changed = true;

      const deadP = new Set<string>();
      for (const p of places) {
        if (p.id === net.sourcePlace || p.id === net.sinkPlace) continue;
        const key = `p:${p.id}`;
        if (!fromSource.has(key) || !toSink.has(key)) deadP.add(p.id);
      }
      if (removePlaces(deadP)) changed = true;
    }
  };

  pruneStructural();

  // 3. Bounded behavioral dead-transition pruning: if reachability BFS completes without
  // truncation, any transition that can never fire from [sourcePlace] is dead and pruned.
  const placeIds = places.map((p) => p.id);
  const placeIndex = new Map(placeIds.map((id, i) => [id, i] as const));
  const sourceIdx = placeIndex.get(net.sourcePlace);
  if (sourceIdx !== undefined && transitions.length > 0) {
    const n = placeIds.length;
    const tPreIdx = transitions.map((t) => (pre.get(t.id) ?? []).map((p) => placeIndex.get(p)!));
    const tPostIdx = transitions.map((t) => (post.get(t.id) ?? []).map((p) => placeIndex.get(p)!));
    const encode = (m: number[]) => m.join(",");
    const init = new Array<number>(n).fill(0);
    init[sourceIdx] = 1;
    const initKey = encode(init);
    const states = new Map<string, number[]>([[initKey, init]]);
    const queue: string[] = [initKey];
    let qHead = 0;
    const fired = new Set<number>();
    const MAX_PRUNE_STATES = 5_000;
    let truncated = false;

    while (qHead < queue.length) {
      if (states.size >= MAX_PRUNE_STATES) {
        truncated = true;
        break;
      }
      const curKey = queue[qHead++]!;
      const cur = states.get(curKey)!;
      for (let ti = 0; ti < transitions.length; ti += 1) {
        const ins = tPreIdx[ti]!;
        let enabled = true;
        for (const idx of ins) {
          if (idx === undefined || cur[idx]! < 1) {
            enabled = false;
            break;
          }
        }
        if (!enabled) continue;
        fired.add(ti);
        const next = cur.slice();
        for (const idx of ins) next[idx]! -= 1;
        for (const idx of tPostIdx[ti]!) next[idx]! += 1;
        const nextKey = encode(next);
        if (!states.has(nextKey)) {
          states.set(nextKey, next);
          queue.push(nextKey);
        }
      }
    }

    if (!truncated) {
      const deadT = new Set<string>();
      for (let ti = 0; ti < transitions.length; ti += 1) {
        if (!fired.has(ti)) deadT.add(transitions[ti]!.id);
      }
      if (removeTransitions(deadT)) {
        pruneStructural();
      }
    }
  }

  return {
    net: {
      places,
      transitions,
      pre,
      post,
      sourcePlace: net.sourcePlace,
      sinkPlace: net.sinkPlace
    },
    prunedTransitionIds,
    prunedPlaceIds
  };
}

export interface CompilePowlOptions extends PruneDeadPowlRoutesOptions {
  /** When false, disables dead-route pruning (defaults to true). */
  pruneDeadRoutes?: boolean;
}

/**
 * Compiler-allocated transition ids live in the reserved `__powl_t_` namespace and
 * always include a monotonic seq, so structural τ prefixes cannot collide with
 * user node ids (e.g. tau id `enter_L` vs loop enter for `L`).
 */
export function compilePowlToWorkflowNet(
  root: PowlNode,
  options: CompilePowlOptions = {}
): WorkflowNet {
  validatePowlTree(root);
  const effectiveRoot =
    options.pruneDeadRoutes === false ? root : pruneDeadPowlRoutes(root, options).node;
  const places: Place[] = [];
  const transitions: Transition[] = [];
  const pre = new Map<string, string[]>();
  const post = new Map<string, string[]>();
  let seq = 0;

  const newPlace = (prefix: string, objectType = "Workflow"): string => {
    seq += 1;
    const id = `p_${prefix}_${seq}`;
    places.push({ id, objectType });
    return id;
  };

  /** Unique transition id: reserved prefix + role + optional hint + seq. */
  const newTransitionId = (role: string, hint?: string): string => {
    seq += 1;
    return hint !== undefined
      ? `__powl_t_${role}_${hint}_${seq}`
      : `__powl_t_${role}_${seq}`;
  };

  const addTransition = (t: Transition, inputs: string[], outputs: string[]) => {
    if (pre.has(t.id) || post.has(t.id) || transitions.some((x) => x.id === t.id)) {
      throw new Error(`POWL compile: duplicate transition id "${t.id}" (fail-closed)`);
    }
    transitions.push(t);
    pre.set(t.id, inputs);
    post.set(t.id, outputs);
  };

  const compile = (node: PowlNode, startP: string, endP: string) => {
    if (node.kind === "activity") {
      const kind = effectiveActivityKind(node);
      const scope = effectiveFileScope(node);
      addTransition(
        {
          id: newTransitionId("act", node.id),
          label: node.label,
          silent: false,
          activityId: node.id,
          objectType: node.objectType,
          targetFile: node.targetFile,
          activityKind: kind,
          ...(scope.length > 0 ? { fileScope: scope } : {})
        },
        [startP],
        [endP]
      );
      return;
    }
    if (node.kind === "tau") {
      addTransition(
        { id: newTransitionId("tau", node.id), label: "τ", silent: true, objectType: "Workflow" },
        [startP],
        [endP]
      );
      return;
    }
    if (node.kind === "xor") {
      for (const branch of node.branches) {
        compile(branch, startP, endP);
      }
      return;
    }
    if (node.kind === "oneof") {
      for (let idx = 0; idx < node.branches.length; idx += 1) {
        const branch = node.branches[idx]!;
        const branchStart = newPlace(`oneof_${node.id}_b${idx}`);
        addTransition(
          {
            id: newTransitionId("oneof", `${node.id}_b${idx}`),
            label: `τ_oneof(${node.id}[${idx}])`,
            silent: true,
            oneOfId: node.id,
            oneOfBranchIndex: idx,
            ...(node.reason !== undefined ? { oneOfReason: node.reason } : {}),
            objectType: "ControlSurface"
          },
          [startP],
          [branchStart]
        );
        compile(branch, branchStart, endP);
      }
      return;
    }
    if (node.kind === "loop") {
      const loopEntry = newPlace(`loop_in_${node.id}`);
      const loopChoice = newPlace(`loop_choice_${node.id}`);
      addTransition(
        { id: newTransitionId("enter", node.id), label: "τ_enter", silent: true, objectType: "Workflow" },
        [startP],
        [loopEntry]
      );
      compile(node.doBranch, loopEntry, loopChoice);
      compile(node.redoBranch, loopChoice, loopEntry);
      addTransition(
        {
          id: newTransitionId("exit", node.id),
          label: "τ_exit",
          silent: true,
          loopExitFor: node.id,
          objectType: "Workflow"
        },
        [loopChoice],
        [endP]
      );
      return;
    }
    if (node.kind === "partial_order") {
      const childStart = new Map<string, string>();
      const childEnd = new Map<string, string>();
      const inEdges = new Map<string, string[]>();
      const outEdges = new Map<string, string[]>();

      for (const c of node.children) {
        inEdges.set(c.id, []);
        outEdges.set(c.id, []);
        childStart.set(c.id, newPlace(`po_in_${c.id}`));
        childEnd.set(c.id, newPlace(`po_out_${c.id}`));
        compile(c, childStart.get(c.id)!, childEnd.get(c.id)!);
      }

      // Deduplicate node.order and compute its transitive reduction (Hasse diagram)
      // before allocating ord_* places.
      const childIds = node.children.map((c) => c.id);
      const uniqueEdges: Array<readonly [string, string]> = [];
      const seenEdges = new Set<string>();
      for (const [u, v] of node.order) {
        const key = `${u}->${v}`;
        if (!seenEdges.has(key)) {
          seenEdges.add(key);
          uniqueEdges.push([u, v]);
        }
      }
      const closure = transitiveClosure(childIds, uniqueEdges);
      const reducedOrder = uniqueEdges.filter(([u, v]) => {
        for (const w of childIds) {
          if (w !== u && w !== v && closure.has(`${u}->${w}`) && closure.has(`${w}->${v}`)) {
            return false;
          }
        }
        return true;
      });

      const orderPlaces = new Map<string, string[]>();
      for (const c of node.children) orderPlaces.set(c.id, []);
      for (const [u, v] of reducedOrder) {
        outEdges.get(u)!.push(v);
        inEdges.get(v)!.push(u);
      }

      const roots = node.children.filter((c) => inEdges.get(c.id)!.length === 0);
      const leaves = node.children.filter((c) => outEdges.get(c.id)!.length === 0);

      // Fork from startP to all minimal elements
      addTransition(
        { id: newTransitionId("fork", node.id), label: "τ_fork", silent: true, objectType: "Workflow" },
        [startP],
        roots.map((r) => childStart.get(r.id)!)
      );

      // Wire precedence edges: for each non-root v, join all predecessors u -> v via tau_sync
      for (const v of node.children) {
        const preds = inEdges.get(v.id)!;
        if (preds.length === 0) continue;
        const predSyncPlaces: string[] = [];
        for (const u of preds) {
          const pEdge = newPlace(`ord_${u}_to_${v.id}`);
          predSyncPlaces.push(pEdge);
          orderPlaces.get(u)!.push(pEdge);
        }
        addTransition(
          {
            id: newTransitionId("join", `${node.id}_${v.id}`),
            label: `τ_join(${v.id})`,
            silent: true,
            objectType: "Workflow"
          },
          predSyncPlaces,
          [childStart.get(v.id)!]
        );
      }

      // Fan-out from each non-leaf u_end to its outgoing order places
      for (const u of node.children) {
        const outs = orderPlaces.get(u.id)!;
        if (outs.length === 0) continue;
        addTransition(
          {
            id: newTransitionId("split", `${node.id}_${u.id}`),
            label: `τ_split(${u.id})`,
            silent: true,
            objectType: "Workflow"
          },
          [childEnd.get(u.id)!],
          outs
        );
      }

      // Join all maximal elements into endP
      addTransition(
        { id: newTransitionId("end", node.id), label: "τ_end", silent: true, objectType: "Workflow" },
        leaves.map((l) => childEnd.get(l.id)!),
        [endP]
      );
    }
  };

  const sourcePlace = newPlace("source");
  const sinkPlace = newPlace("sink");
  compile(effectiveRoot, sourcePlace, sinkPlace);

  const rawNet: WorkflowNet = { places, transitions, pre, post, sourcePlace, sinkPlace };
  return options.pruneDeadRoutes === false ? rawNet : pruneDeadWorkflowNetRoutes(rawNet).net;
}

export interface StructuralSoundnessResult {
  optionToComplete: boolean;
  properCompletion: boolean;
  noDeadTransitions: boolean;
  /** Set to false when van der Aalst WF-Net structural preconditions fail (•i = ∅, o• = ∅, i-to-o connectedness). */
  wfNetValid?: boolean;
  /** Set to true when reachability BFS hit MAX_STATES before exhausting the state space. */
  truncated?: boolean;
  /** Set to "UNKNOWN" when truncated before completing reachability exploration. */
  standing?: "SOUND" | "UNSOUND" | "UNKNOWN";
}

function checkWfNetStructuralPreconditions(net: WorkflowNet): boolean {
  const placeSet = new Set(net.places.map((p) => p.id));
  if (!placeSet.has(net.sourcePlace) || !placeSet.has(net.sinkPlace)) return false;
  if (net.sourcePlace === net.sinkPlace) return false;

  const fwd = new Map<string, string[]>();
  const rev = new Map<string, string[]>();
  const addEdge = (from: string, to: string) => {
    if (!fwd.has(from)) fwd.set(from, []);
    fwd.get(from)!.push(to);
    if (!rev.has(to)) rev.set(to, []);
    rev.get(to)!.push(from);
  };

  for (const t of net.transitions) {
    const tNode = `t:${t.id}`;
    const inputs = net.pre.get(t.id) ?? [];
    const outputs = net.post.get(t.id) ?? [];
    for (const p of inputs) {
      if (!placeSet.has(p)) return false;
      // o• = ∅: sinkPlace must have no outgoing arcs
      if (p === net.sinkPlace) return false;
      addEdge(`p:${p}`, tNode);
    }
    for (const p of outputs) {
      if (!placeSet.has(p)) return false;
      // •i = ∅: sourcePlace must have no incoming arcs
      if (p === net.sourcePlace) return false;
      addEdge(tNode, `p:${p}`);
    }
  }

  const bfs = (start: string, adj: Map<string, string[]>): Set<string> => {
    const seen = new Set<string>([start]);
    const q = [start];
    let head = 0;
    while (head < q.length) {
      const cur = q[head++]!;
      for (const nxt of adj.get(cur) ?? []) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          q.push(nxt);
        }
      }
    }
    return seen;
  };

  const fromSource = bfs(`p:${net.sourcePlace}`, fwd);
  const toSink = bfs(`p:${net.sinkPlace}`, rev);

  for (const p of net.places) {
    const key = `p:${p.id}`;
    if (!fromSource.has(key) || !toSink.has(key)) return false;
  }
  for (const t of net.transitions) {
    const key = `t:${t.id}`;
    if (!fromSource.has(key) || !toSink.has(key)) return false;
  }
  return true;
}

/**
 * Soundness-preserving Murata series/parallel reduction pre-pass (FPT, FPP, FSP, FST).
 * Operates on a working copy so the caller's WorkflowNet is never mutated.
 */
function murataReduceWorkflowNet(net: WorkflowNet): WorkflowNet {
  let places = net.places.map((p) => ({ ...p }));
  let transitions = net.transitions.map((t) => ({ ...t }));
  const pre = new Map<string, string[]>();
  const post = new Map<string, string[]>();
  for (const t of transitions) {
    pre.set(t.id, [...(net.pre.get(t.id) ?? [])]);
    post.set(t.id, [...(net.post.get(t.id) ?? [])]);
  }

  const sig = (xs: string[]): string => [...xs].sort().join("\0");

  let changed = true;
  while (changed) {
    changed = false;

    // 1. Fusion of Parallel Transitions (FPT): identical pre and post multisets
    const seenT = new Map<string, string>();
    const keepT: Transition[] = [];
    for (const t of transitions) {
      const key = `${sig(pre.get(t.id) ?? [])}=>${sig(post.get(t.id) ?? [])}`;
      if (seenT.has(key)) {
        pre.delete(t.id);
        post.delete(t.id);
        changed = true;
      } else {
        seenT.set(key, t.id);
        keepT.push(t);
      }
    }
    transitions = keepT;
    if (changed) continue;

    // Build place incidence maps
    const pIn = new Map<string, string[]>();
    const pOut = new Map<string, string[]>();
    for (const p of places) {
      pIn.set(p.id, []);
      pOut.set(p.id, []);
    }
    for (const t of transitions) {
      for (const p of pre.get(t.id) ?? []) pOut.get(p)?.push(t.id);
      for (const p of post.get(t.id) ?? []) pIn.get(p)?.push(t.id);
    }

    // 2. Fusion of Parallel Places (FPP): non-boundary places with identical preset & postset
    const seenP = new Map<string, string>();
    const removedP = new Set<string>();
    for (const p of places) {
      if (p.id === net.sourcePlace || p.id === net.sinkPlace) continue;
      const key = `${sig(pIn.get(p.id) ?? [])}=>${sig(pOut.get(p.id) ?? [])}`;
      if (seenP.has(key)) {
        removedP.add(p.id);
        changed = true;
      } else {
        seenP.set(key, p.id);
      }
    }
    if (removedP.size > 0) {
      places = places.filter((p) => !removedP.has(p.id));
      for (const t of transitions) {
        pre.set(t.id, (pre.get(t.id) ?? []).filter((p) => !removedP.has(p)));
        post.set(t.id, (post.get(t.id) ?? []).filter((p) => !removedP.has(p)));
      }
      continue;
    }

    // 3. Fusion of Series Places (FSP): p1 -> t -> p2 where p1• = {t} and •p2 = {t}
    for (const t of transitions) {
      const ins = pre.get(t.id) ?? [];
      const outs = post.get(t.id) ?? [];
      if (ins.length !== 1 || outs.length !== 1) continue;
      const p1 = ins[0]!;
      const p2 = outs[0]!;
      if (p1 === p2) continue;
      if (p1 === net.sourcePlace && p2 === net.sinkPlace) continue;
      if ((pOut.get(p1)?.length ?? 0) !== 1 || (pIn.get(p2)?.length ?? 0) !== 1) continue;

      transitions = transitions.filter((x) => x.id !== t.id);
      pre.delete(t.id);
      post.delete(t.id);

      if (p2 === net.sinkPlace) {
        // Redirect all outputs to p1 -> p2, remove p1
        places = places.filter((p) => p.id !== p1);
        for (const other of transitions) {
          post.set(other.id, (post.get(other.id) ?? []).map((p) => (p === p1 ? p2 : p)));
        }
      } else {
        // Redirect all inputs from p2 -> p1, remove p2
        places = places.filter((p) => p.id !== p2);
        for (const other of transitions) {
          pre.set(other.id, (pre.get(other.id) ?? []).map((p) => (p === p2 ? p1 : p)));
        }
      }
      changed = true;
      break;
    }
    if (changed) continue;

    // 4. Fusion of Series Transitions (FST): t1 -> p -> t2 where t1• = {p} and •t2 = {p}
    for (const p of places) {
      if (p.id === net.sourcePlace || p.id === net.sinkPlace) continue;
      const ins = pIn.get(p.id) ?? [];
      const outs = pOut.get(p.id) ?? [];
      if (ins.length !== 1 || outs.length !== 1) continue;
      const t1 = ins[0]!;
      const t2 = outs[0]!;
      if (t1 === t2) continue;
      if ((post.get(t1)?.length ?? 0) !== 1 || (pre.get(t2)?.length ?? 0) !== 1) continue;

      post.set(t1, [...(post.get(t2) ?? [])]);
      transitions = transitions.filter((x) => x.id !== t2);
      pre.delete(t2);
      post.delete(t2);
      places = places.filter((x) => x.id !== p.id);
      changed = true;
      break;
    }
  }

  return {
    places,
    transitions,
    pre,
    post,
    sourcePlace: net.sourcePlace,
    sinkPlace: net.sinkPlace
  };
}

/**
 * Defensive WF-net soundness checker (van der Aalst):
 *   1. Structural WF-Net preconditions (•i = ∅, o• = ∅, every node on an i->o path).
 *   2. Soundness-preserving Murata series/parallel reduction pre-pass.
 *   3. Finite reachability BFS with O(1) head-index cursors and explicit truncation status.
 * Explore dry-run Exp-1 / ARD §3.2.3.
 */
export function verifyStructuralSoundness(net: WorkflowNet): StructuralSoundnessResult {
  if (!checkWfNetStructuralPreconditions(net)) {
    return {
      optionToComplete: false,
      properCompletion: false,
      noDeadTransitions: false,
      wfNetValid: false
    };
  }

  const reduced = murataReduceWorkflowNet(net);
  const placeIds = reduced.places.map((p) => p.id);
  const placeIndex = new Map(placeIds.map((id, i) => [id, i] as const));
  const n = placeIds.length;
  const sourceIdx = placeIndex.get(reduced.sourcePlace);
  const sinkIdx = placeIndex.get(reduced.sinkPlace);
  if (sourceIdx === undefined || sinkIdx === undefined) {
    return {
      optionToComplete: false,
      properCompletion: false,
      noDeadTransitions: false,
      wfNetValid: false
    };
  }

  const encode = (marking: number[]): string => marking.join(",");
  const initial = new Array<number>(n).fill(0);
  initial[sourceIdx] = 1;

  const enabled = (marking: number[], t: Transition): boolean => {
    const inputs = reduced.pre.get(t.id) ?? [];
    return inputs.every((p) => {
      const i = placeIndex.get(p);
      return i !== undefined && marking[i]! >= 1;
    });
  };

  const fire = (marking: number[], t: Transition): number[] => {
    const next = marking.slice();
    for (const p of reduced.pre.get(t.id) ?? []) {
      next[placeIndex.get(p)!]! -= 1;
    }
    for (const p of reduced.post.get(t.id) ?? []) {
      next[placeIndex.get(p)!]! += 1;
    }
    return next;
  };

  const visited = new Map<string, number[]>();
  const queue: number[][] = [initial];
  let qHead = 0;
  visited.set(encode(initial), initial);
  const fired = new Set<string>();
  const MAX_STATES = 50_000;

  while (qHead < queue.length) {
    if (visited.size > MAX_STATES) {
      return {
        optionToComplete: false,
        properCompletion: false,
        noDeadTransitions: false,
        truncated: true,
        standing: "UNKNOWN"
      };
    }
    const m = queue[qHead++]!;
    for (const t of reduced.transitions) {
      if (!enabled(m, t)) continue;
      fired.add(t.id);
      const next = fire(m, t);
      const key = encode(next);
      if (!visited.has(key)) {
        visited.set(key, next);
        queue.push(next);
      }
    }
  }

  const isSinkOnly = (m: number[]): boolean =>
    m[sinkIdx] === 1 && m.every((tokens, i) => (i === sinkIdx ? tokens === 1 : tokens === 0));

  const sinkKeys = [...visited.entries()].filter(([, m]) => m[sinkIdx]! >= 1).map(([k]) => k);
  const properCompletion = sinkKeys.every((k) => isSinkOnly(visited.get(k)!));

  // Reverse BFS from sink-only marking over the reachability graph edges.
  const reverseAdj = new Map<string, string[]>();
  for (const [key, m] of visited) {
    for (const t of reduced.transitions) {
      if (!enabled(m, t)) continue;
      const nextKey = encode(fire(m, t));
      if (!reverseAdj.has(nextKey)) reverseAdj.set(nextKey, []);
      reverseAdj.get(nextKey)!.push(key);
    }
  }
  const canReachSink = new Set<string>();
  const sinkOnlyKey = encode(
    (() => {
      const m = new Array<number>(n).fill(0);
      m[sinkIdx] = 1;
      return m;
    })()
  );
  if (visited.has(sinkOnlyKey)) {
    const rq = [sinkOnlyKey];
    let rqHead = 0;
    canReachSink.add(sinkOnlyKey);
    while (rqHead < rq.length) {
      const cur = rq[rqHead++]!;
      for (const pred of reverseAdj.get(cur) ?? []) {
        if (!canReachSink.has(pred)) {
          canReachSink.add(pred);
          rq.push(pred);
        }
      }
    }
  }
  const optionToComplete = visited.size > 0 && [...visited.keys()].every((k) => canReachSink.has(k));
  const noDeadTransitions = reduced.transitions.every((t) => fired.has(t.id));

  return { optionToComplete, properCompletion, noDeadTransitions };
}


// ---------------------------------------------------------------------------
// 3. Token-Based Replay + Online Conformance + OCEL 2.0 Emitter
// ---------------------------------------------------------------------------

export interface ReplayMetrics {
  produced: number;
  consumed: number;
  missing: number;
  remaining: number;
  /** Van der Aalst token-based replay fitness: 0.5*(1 - m/c) + 0.5*(1 - r/p) */
  fitness: number;
  soundTermination: boolean;
}

export interface Ocel2DynamicAttribute {
  name: string;
  value: string;
  time: string;
}

export interface Ocel2Object {
  id: string;
  type: string;
  attributes: Ocel2DynamicAttribute[];
  relationships: Array<{ objectId: string; qualifier: string }>;
}

export interface Ocel2Event {
  id: string;
  type: string;
  time: string;
  attributes: Array<{ name: string; value: string }>;
  relationships: Array<{ objectId: string; qualifier: string }>;
}

export interface Ocel2Log {
  objectTypes: Array<{ name: string; attributes: Array<{ name: string; type: string }> }>;
  eventTypes: Array<{ name: string; attributes: Array<{ name: string; type: string }> }>;
  objects: Ocel2Object[];
  events: Ocel2Event[];
}

/**
 * Autonomic Kingman-Variance-Law + AIMD WIP Controller.
 * Discovers peak API equilibrium online — zero user-configurable concurrency knobs.
 * Separates transport-layer congestion (TTFT / RPM / TPM / 429) from
 * heavy-tailed coding turn service times (c_s^2 >> 1) to maximize lambda_alive.
 *
 * MD is transport/API-health only (connect timeout, 429, TTFT/RPM/TPM). Heavy-tailed task
 * duration (`serviceMs > 2× median`) must never trigger MD — coding build/test
 * transitions are class-dependent and routinely exceed that threshold under
 * healthy transport (ARD §5.3 / EU AI Act robustness: no false congestion backoff).
 */
export class AimdWipController {
  private readonly scheduler: KingmanScheduler;

  constructor(config?: KingmanSchedulerConfig) {
    this.scheduler = new KingmanScheduler(config);
  }

  get wip(): number {
    return this.scheduler.wip;
  }

  set wip(value: number) {
    this.scheduler.wip = value;
  }

  get peakEquilibriumWip(): number {
    return this.scheduler.peakEquilibriumWip;
  }

  set peakEquilibriumWip(value: number) {
    this.scheduler.peakEquilibriumWip = value;
  }

  /** Median serviceMs in the rolling window (telemetry only; not an MD signal). */
  medianServiceMs(): number {
    return this.scheduler.medianServiceMs();
  }

  onSuccess(
    serviceMs: number,
    transport?: TransportTelemetrySample
  ): { changed: boolean; oldWip: number; newWip: number; reason: string; ttftMdTriggered: boolean } {
    const decision = this.scheduler.onSuccess(serviceMs, transport);
    return {
      changed: decision.changed,
      oldWip: decision.oldWip,
      newWip: decision.newWip,
      reason: decision.reason,
      ttftMdTriggered: decision.ttftMdTriggered
    };
  }

  onTransportBackpressure(observedInFlight?: number): { changed: boolean; oldWip: number; newWip: number; reason: string } {
    const decision = this.scheduler.onTransportBackpressure(observedInFlight);
    return {
      changed: decision.changed,
      oldWip: decision.oldWip,
      newWip: decision.newWip,
      reason: decision.reason
    };
  }

  getKingmanSnapshot(): KingmanMetricsSnapshot {
    return this.scheduler.getSnapshot();
  }
}

export interface ProvisionalVoucherSpec {
  voucherId: string;
  cureObligationId: string;
  reason?: string;
}

export interface ControlSurfaceEscalation {
  oneOfId: string;
  branchCount: number;
  reason?: string;
  status: "CRYSTALLIZED";
}

export interface VoucherDebtSummary {
  voucherIssued: number;
  cureObligationDischarged: number;
  openCureObligations: string[];
  invariantHolds: boolean;
}

export interface ExecutionOutcome {
  ok: boolean;
  /** True when failure is transient transport backpressure (429 / UND_ERR_CONNECT_TIMEOUT). */
  transportBackpressure?: boolean;
  /** For Loop redo/exit decisions: set `redo: true` to take the redo branch. */
  redo?: boolean;
  exitCode: number;
  detail?: string;
  /** Optional transport telemetry separated from coding turn serviceMs. */
  ttftMs?: number;
  rpmHeadroomRatio?: number;
  tpmHeadroomRatio?: number;
  /** Optional stable failure signature for bounded retry accounting. */
  errorSignature?: string;
  /** Issue a Provisional Voucher paired with a mandatory Cure-Obligation Debt. */
  provisionalVoucher?: ProvisionalVoucherSpec;
  /** Discharge a previously issued Cure-Obligation Debt by id. */
  dischargesCureObligationId?: string;
  /** Discharge multiple previously issued Cure-Obligation Debts by id. */
  dischargesCureObligations?: string[];
}

export type TransitionExecutor = (t: Transition) => Promise<ExecutionOutcome>;

export interface OcelPowlRunOptions {
  tomlPath?: string;
  wasm4pmCompatDir?: string;
  outputDir?: string;
  workspaceDir?: string;
  rollbackOnDirty?: boolean;
  maxRetriesPerSignature?: number;
  stepTimeoutMs?: number;
  retryLimiter?: SignatureRetryLimiter;
  /** Optional initial WIP window (defaults to KingmanScheduler initial WIP). */
  initialWip?: number;
  /** Optional upper WIP ceiling (defaults to KingmanScheduler maxWip). */
  maxWip?: number;
  /** Exponential cooldown base in ms after transportBackpressure (429/timeout) before re-queue. */
  backpressureCooldownMs?: number;
  /**
   * Grace window in ms to await a timed-out executor's settlement before rolling back its
   * workspace snapshot; if it is still running after the window, rollback is refused
   * (fail-closed) to prevent concurrent workspace corruption (mirrors transactional-net).
   */
  abortGraceMs?: number;
  /** Optional external Control Surface oracle for resolving HTN-FOND `oneof` branches (0-based index). */
  resolveOneOf?: (oneOfId: string, branchCount: number, reason?: string) => number | undefined;
}

/**
 * Hash-law subject: ocelSha256 binds workflow.ocel.json EXACTLY (the canonical OCEL 2.0
 * log bytes at seal time). Sibling projections (workflow.xaas-ocel2.json, workflow.ocel.mmd)
 * are different serializations OUTSIDE the law — their hashes differ lawfully and are never
 * a seal break. Declared once so the written filename and the digest subject cannot drift.
 */
const OCEL_SEAL_SUBJECT = "workflow.ocel.json";

export interface OcelPowlRunResult {
  workflowId: string;
  replay: ReplayMetrics;
  /** Formal A* trace alignment over observed visible completions (gamma*, log_move vs model_move). */
  alignment: AlignmentResult;
  /** Token-replay completion heuristic retained beside A* alignment for audit comparison. */
  completionHeuristic: ReplayMetrics;
  kingman: KingmanMetricsSnapshot;
  ocel: Ocel2Log;
  ocelSha256: string;
  /** File ocelSha256 binds (always workflow.ocel.json) — emitted so auditors never misattribute a sibling projection's lawful hash mismatch as a broken seal. */
  ocelSha256Subject: string;
  wasm4pmCompatChecked: boolean;
  /** Message from the wasm4pm compat validator when it refused the emitted log (fail-closed; never swallowed). */
  wasm4pmCompatError?: string;
  equilibriumWip: number;
  bottlenecks: Array<{ transitionId: string; serviceMs: number }>;
  refusalCode?: string;
  rolledBackCount?: number;
  controlSurfaceEscalations: ControlSurfaceEscalation[];
  voucherDebt: VoucherDebtSummary;
}


/** Rozinat/van der Aalst token conservation: produced + missing = consumed + remaining. */
export function tokenConservationHolds(replay: ReplayMetrics): boolean {
  return replay.produced + replay.missing === replay.consumed + replay.remaining;
}

/**
 * OS-layer process-fork resource exhaustion (EAGAIN/ENOMEM/EMFILE/ENFILE) is transport
 * congestion in the same family as 429 / connect-timeout (orchestrator header law: "MD is
 * transport/API-health only"): the transition never executed, and re-running it after AIMD
 * multiplicative decrease — fewer concurrent forks — is the designed cure. Executors surface
 * it as `ok:false` WITHOUT the `transportBackpressure` flag (command-executor / zcode-executor
 * spawn-error handlers carry only `spawn <CODE>` in detail), so one transient fork failure
 * under fleet load previously landed in the terminal refusal branch and falsified an entire
 * run with fitness < 1 (witnessed wave-3: 12-lane suite starved by concurrent coordinator
 * load, killed at ~11.2s by a single spawn EAGAIN). Deterministic spawn failures (ENOENT —
 * binary missing) do not match and stay terminal; the per-signature retry limiter bounds
 * re-queues fail-closed (RETRY_BUDGET_EXHAUSTED). Node's child_process error message format
 * is exactly `spawn <CODE>`.
 */
const SPAWN_RESOURCE_EXHAUSTION_RE = /\bspawn\s+(?:EAGAIN|ENOMEM|EMFILE|ENFILE)\b/;

/** Deep-freeze a value so post-hash OCEL snapshots cannot silently diverge from ocelSha256. */
export function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as object)) deepFreeze(child);
  }
  return value;
}

export async function executePowlWithTokenReplay(
  root: PowlNode,
  executor: TransitionExecutor,
  options: OcelPowlRunOptions = {}
): Promise<OcelPowlRunResult> {
  const net = compilePowlToWorkflowNet(root);
  const aimd = new AimdWipController(
    options.workspaceDir
      ? { minWip: 1, maxWip: 1 }
      : options.maxWip !== undefined
        ? { maxWip: options.maxWip }
        : undefined
  );
  if (!options.workspaceDir && options.initialWip !== undefined) {
    const maxCap = options.maxWip ?? 64;
    aimd.wip = Math.max(1, Math.min(maxCap, options.initialWip));
  }
  const limiter = options.retryLimiter ?? new SignatureRetryLimiter(options.maxRetriesPerSignature ?? 3);
  const rollbackOnDirty = options.rollbackOnDirty ?? true;
  const cooldownUntil = new Map<string, number>();
  const backpressureAttempts = new Map<string, number>();
  /** Armed loop ids whose choice token this transition consumed at reservation. */
  const armedLoopsReservedBy = new Map<string, string[]>();

  const marking = new Map<string, number>();
  for (const p of net.places) marking.set(p.id, 0);
  marking.set(net.sourcePlace, 1);

  let produced = 1; // initial token in sourcePlace
  let consumed = 0;
  let missing = 0;

  const objects = new Map<string, Ocel2Object>();
  const ensureObject = (id: string, type: string) => {
    if (!objects.has(id)) objects.set(id, { id, type, attributes: [], relationships: [] });
    return objects.get(id)!;
  };

  const wfObj = ensureObject(`wf:${root.id}`, "Workflow");
  wfObj.attributes.push({ name: "standing", value: "RUNNING", time: new Date().toISOString() });

  const events: Ocel2Event[] = [];
  let evtSeq = 0;
  const emitEvent = (
    type: string,
    attributes: Array<{ name: string; value: string }>,
    relationships: Array<{ objectId: string; qualifier: string }>
  ) => {
    evtSeq += 1;
    events.push({
      id: `e_${String(evtSeq).padStart(5, "0")}`,
      type,
      time: new Date().toISOString(),
      attributes,
      relationships
    });
  };

  const isEnabled = (t: Transition): boolean =>
    (net.pre.get(t.id) ?? []).every((p) => (marking.get(p) ?? 0) >= 1);

  const sharesPre = (a: Transition, b: Transition): boolean => {
    const preA = new Set(net.pre.get(a.id) ?? []);
    return (net.pre.get(b.id) ?? []).some((p) => preA.has(p));
  };

  const fireSilent = (t: Transition) => {
    for (const p of net.pre.get(t.id) ?? []) {
      const cur = marking.get(p) ?? 0;
      if (cur < 1) { missing += 1; } else { marking.set(p, cur - 1); }
      consumed += 1;
    }
    for (const p of net.post.get(t.id) ?? []) {
      marking.set(p, (marking.get(p) ?? 0) + 1);
      produced += 1;
    }
  };

  /** Loop ids → max do-iterations (default 1: do once, then τ_exit). */
  const loopMaxIterations = new Map<string, number>();
  const loopDoCompletions = new Map<string, number>();
  const oneOfResolvedIndices = new Map<string, number>();
  const walkLoops = (node: PowlNode) => {
    if (node.kind === "loop") {
      loopMaxIterations.set(node.id, Math.max(1, node.maxIterations ?? 1));
      loopDoCompletions.set(node.id, 0);
      walkLoops(node.doBranch);
      walkLoops(node.redoBranch);
    } else if (node.kind === "xor") {
      node.branches.forEach(walkLoops);
    } else if (node.kind === "oneof") {
      if (node.resolvedBranchIndex !== undefined) {
        oneOfResolvedIndices.set(node.id, node.resolvedBranchIndex);
      }
      node.branches.forEach(walkLoops);
    } else if (node.kind === "partial_order") {
      node.children.forEach(walkLoops);
    }
  };
  // Discover loops/oneofs from the same tree the compiler projected: compilePowlToWorkflowNet
  // prunes dead routes internally, and pruneDeadPowlRoutes re-bases a resolved oneof to
  // resolvedBranchIndex 0 when its rivals are pruned. Walking the unpruned AST here would
  // leave a stale resolvedBranchIndex that misses the compiled gate and spuriously escalate
  // a fully-determined FOND route (CONTROL_SURFACE_ESCALATION on branchCount = 1).
  walkLoops(pruneDeadPowlRoutes(root).node);

  const controlSurfaceEscalations: ControlSurfaceEscalation[] = [];
  const voucherLedger = new Map<
    string,
    {
      voucherId: string;
      cureObligationId: string;
      issuedByTransitionId: string;
      discharged: boolean;
      dischargedByTransitionId?: string;
      reason?: string;
    }
  >();
  let voucherIssuedCount = 0;
  let cureObligationDischargedCount = 0;

  const bottlenecks: Array<{ transitionId: string; serviceMs: number }> = [];
  const executedActivities: string[] = [];
  const inFlight = new Set<Promise<void>>();
  let peakInFlightObserved = 1;
  let lastStartTimestampMs: number | null = null;
  let haltedOnFailure = false;
  let refusalCode: string | undefined;
  let rolledBackCount = 0;
  /** Executor-requested redo for the next loop choice (VdA free-choice). */
  let pendingRedo = false;
  /** Loop ids whose choice place must yield to redo this visit. */
  const redoArmedLoops = new Set<string>();

  /**
   * Fire silent transitions that do not resolve a free choice.
   * A silent t fires only when no other enabled transition (silent or visible)
   * shares an input place — otherwise drainSilent would kill redoBranch,
   * starve XOR visibles, or livelock loop(τ,τ).
   */
  const drainSilent = () => {
    let fired = true;
    while (fired) {
      fired = false;
      const enabledAll = net.transitions.filter((t) => isEnabled(t));
      for (const t of enabledAll) {
        if (!t.silent) continue;
        if (t.oneOfId !== undefined) continue;
        const lid = t.loopExitFor;
        if (lid && redoArmedLoops.has(lid)) continue;
        const contested = enabledAll.some((o) => o.id !== t.id && sharesPre(t, o));
        if (contested) continue;
        fireSilent(t);
        fired = true;
        break;
      }
    }
  };

  const runExecutorWithStepTimeout = async (
    t: Transition,
    onRaw?: (raw: Promise<ExecutionOutcome>) => void
  ): Promise<ExecutionOutcome> => {
    const ms = options.stepTimeoutMs;
    if (ms === undefined || !Number.isFinite(ms) || ms <= 0) {
      const raw = executor(t);
      onRaw?.(raw);
      return await raw;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raw = executor(t);
    onRaw?.(raw);
    // A lost timeout race abandons `raw` while it is still pending. The settle guard
    // observes settlement only when a workspace snapshot exists (snap !== null), so
    // without this observer a late executor rejection would surface as an unhandled
    // rejection (transactional-net's runWithTimeout guards the same class via its
    // settledPromise). The awaiting consumer still sees the original rejection.
    raw.catch(() => {});
    try {
      return await Promise.race([
        raw,
        new Promise<ExecutionOutcome>((_, reject) => {
          timer = setTimeout(() => {
            reject(new TransactionalRollbackError("STEP_TIMEOUT", `Step "${t.id}" timed out after ${ms}ms`, 1));
          }, ms);
        })
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  /**
   * Resolve PowlLoop choice places (τ_exit vs redo) and silent XOR free choices.
   * Default: exit after each do unless pendingRedo && completions < maxIterations.
   */
  const resolveFreeChoices = (): boolean => {
    let progress = false;

    for (const exit of net.transitions) {
      const loopId = exit.loopExitFor;
      if (!loopId || !isEnabled(exit)) continue;
      if (redoArmedLoops.has(loopId)) continue;

      const maxIt = loopMaxIterations.get(loopId) ?? 1;
      const done = (loopDoCompletions.get(loopId) ?? 0) + 1;
      const allowRedo = pendingRedo && done < maxIt;
      if (allowRedo) {
        // Arm once; do not report progress (no marking change) to avoid spin.
        if (!redoArmedLoops.has(loopId)) {
          loopDoCompletions.set(loopId, done);
          pendingRedo = false;
          redoArmedLoops.add(loopId);
        }
        continue;
      }
      loopDoCompletions.set(loopId, done);
      pendingRedo = false;
      fireSilent(exit);
      progress = true;
    }

    // HTN-FOND `oneof` undecidable environment branches: never resolve greedily.
    // Either an external Control Surface oracle provides a valid branch index,
    // or we fail-closed and crystallize a Control Surface escalation event.
    const enabledOneOfById = new Map<string, Transition[]>();
    for (const t of net.transitions) {
      if (t.oneOfId === undefined || !isEnabled(t)) continue;
      if (!enabledOneOfById.has(t.oneOfId)) enabledOneOfById.set(t.oneOfId, []);
      enabledOneOfById.get(t.oneOfId)!.push(t);
    }
    for (const [oneOfId, branchTransitions] of enabledOneOfById) {
      const sortedBranches = [...branchTransitions].sort(
        (a, b) => (a.oneOfBranchIndex ?? 0) - (b.oneOfBranchIndex ?? 0)
      );
      const reason = sortedBranches[0]?.oneOfReason;
      const oracleIdx =
        options.resolveOneOf?.(oneOfId, sortedBranches.length, reason) ??
        oneOfResolvedIndices.get(oneOfId);
      const chosen =
        oracleIdx !== undefined && Number.isInteger(oracleIdx)
          ? sortedBranches.find((t) => t.oneOfBranchIndex === oracleIdx)
          : undefined;
      const csObj = ensureObject(`cs:${oneOfId}`, "ControlSurface");
      csObj.relationships.push({ objectId: wfObj.id, qualifier: "governs" });
      if (chosen) {
        // XOR-safety re-check (mirrors the loop-exit inline re-check above): a sibling
        // oneof resolution earlier in this same pass may have consumed the shared choice
        // token. Firing a stale-enabled gate would pair a deficit `missing` with a phantom
        // branch token — double XOR-branch execution in a sound net. Preemption is not
        // undecidability: skip without firing and without crystallizing an escalation.
        if (!isEnabled(chosen)) continue;
        csObj.attributes.push({ name: "standing", value: "RESOLVED", time: new Date().toISOString() });
        emitEvent(
          "control_surface_resolved",
          [
            { name: "oneof_id", value: oneOfId },
            { name: "branch_index", value: String(chosen.oneOfBranchIndex ?? 0) },
            { name: "branch_count", value: String(sortedBranches.length) },
            ...(reason ? [{ name: "reason", value: reason }] : [])
          ],
          [
            { objectId: wfObj.id, qualifier: "workflow" },
            { objectId: csObj.id, qualifier: "resolves" }
          ]
        );
        fireSilent(chosen);
        progress = true;
      } else {
        csObj.attributes.push({ name: "standing", value: "ESCALATED", time: new Date().toISOString() });
        controlSurfaceEscalations.push({
          oneOfId,
          branchCount: sortedBranches.length,
          ...(reason !== undefined ? { reason } : {}),
          status: "CRYSTALLIZED"
        });
        haltedOnFailure = true;
        refusalCode = "CONTROL_SURFACE_ESCALATION";
        emitEvent(
          "control_surface_escalation",
          [
            { name: "oneof_id", value: oneOfId },
            { name: "branch_count", value: String(sortedBranches.length) },
            { name: "status", value: "CRYSTALLIZED" },
            ...(reason ? [{ name: "reason", value: reason }] : [])
          ],
          [
            { objectId: wfObj.id, qualifier: "workflow" },
            { objectId: csObj.id, qualifier: "escalates" }
          ]
        );
        return false;
      }
    }

    // Silent XOR (or silent redo τ) with no visible competitor: fire exactly one.
    if (!net.transitions.some((t) => !t.silent && isEnabled(t))) {
      const enabledSilent = net.transitions.filter((t) => {
        if (!t.silent || !isEnabled(t)) return false;
        if (t.oneOfId !== undefined) return false;
        const lid = t.loopExitFor;
        if (lid && redoArmedLoops.has(lid)) return false;
        return true;
      });
      if (enabledSilent.length > 0) {
        const armedRedo = enabledSilent.find((t) =>
          [...redoArmedLoops].some((lid) => {
            const exit = net.transitions.find((x) => x.loopExitFor === lid);
            return exit ? sharesPre(t, exit) : false;
          })
        );
        const pick = armedRedo ?? enabledSilent[0]!;
        for (const lid of [...redoArmedLoops]) {
          const exit = net.transitions.find((x) => x.loopExitFor === lid);
          if (exit && sharesPre(pick, exit)) redoArmedLoops.delete(lid);
        }
        fireSilent(pick);
        progress = true;
      }
    }

    return progress;
  };

  while (!haltedOnFailure) {
    drainSilent();
    while (resolveFreeChoices()) drainSilent();
    if ((marking.get(net.sinkPlace) ?? 0) >= 1 && inFlight.size === 0) break;

    // Suppress visibles that compete with an unarmed τ_exit (exit wins by default).
    // When redo is armed, allow the competing visible redo branch.
    const enabledVisible = net.transitions.filter((t) => {
      if (t.silent || !isEnabled(t)) return false;
      const blockingExit = net.transitions.find((x) => {
        const lid = x.loopExitFor;
        return Boolean(lid && isEnabled(x) && sharesPre(t, x) && !redoArmedLoops.has(lid));
      });
      return !blockingExit;
    });
    if (enabledVisible.length === 0 && inFlight.size === 0) {
      if (redoArmedLoops.size > 0) {
        redoArmedLoops.clear();
        continue;
      }
      break;
    }

    const nowMs = Date.now();
    const readyVisible = enabledVisible.filter((t) => (cooldownUntil.get(t.id) ?? 0) <= nowMs);
    if (readyVisible.length === 0 && inFlight.size === 0 && enabledVisible.length > 0) {
      let minUntil = Number.POSITIVE_INFINITY;
      for (const t of enabledVisible) {
        const until = cooldownUntil.get(t.id) ?? 0;
        if (until > nowMs && until < minUntil) minUntil = until;
      }
      if (Number.isFinite(minUntil)) {
        await new Promise((r) => setTimeout(r, Math.max(1, minUntil - nowMs)));
        continue;
      }
    }

    const effectiveWip = options.workspaceDir ? 1 : aimd.wip;

    for (const t of readyVisible) {
      if (inFlight.size >= effectiveWip) break;
      // Re-check enablement after prior reserves in this WIP window (XOR safety).
      if (!isEnabled(t)) continue;

      let snap: WorkspaceSnapshotHandle | null = null;
      if (options.workspaceDir) {
        try {
          snap = captureWorkspaceSnapshot(options.workspaceDir);
        } catch (snapErr) {
          haltedOnFailure = true;
          refusalCode = snapErr instanceof TransactionalRollbackError ? snapErr.code : "ROLLBACK_FAILED";
          emitEvent(
            "transition_refused",
            [
              { name: "transition", value: t.id },
              { name: "reason", value: refusalCode },
              { name: "signature", value: refusalCode },
              { name: "detail", value: snapErr instanceof Error ? snapErr.message : String(snapErr) }
            ],
            [{ objectId: wfObj.id, qualifier: "workflow" }]
          );
          break;
        }
      }

      // Reserve input tokens atomically (strict Petri net firing semantics)
      for (const p of net.pre.get(t.id) ?? []) {
        const cur = marking.get(p) ?? 0;
        if (cur < 1) {
          // Pair the missing consumption with `consumed` (same pairing as fireSilent and
          // the final sink pairing) so Rozinat conservation (p+m = c+r) holds by
          // construction, not merely because the isEnabled re-check above guards it.
          missing += 1;
          consumed += 1;
          haltedOnFailure = true;
          break;
        }
        marking.set(p, cur - 1);
        consumed += 1;
      }
      if (haltedOnFailure) {
        snap?.dispose();
        break;
      }

      // Visible redo consumed the loop-choice token.
      const reservedArmedLids: string[] = [];
      for (const lid of [...redoArmedLoops]) {
        const exit = net.transitions.find((x) => x.loopExitFor === lid);
        if (exit && sharesPre(t, exit)) {
          redoArmedLoops.delete(lid);
          reservedArmedLids.push(lid);
        }
      }
      if (reservedArmedLids.length > 0) armedLoopsReservedBy.set(t.id, reservedArmedLids);

      const artObj = ensureObject(`art:${t.activityId ?? t.id}`, t.objectType);
      artObj.relationships.push({ objectId: wfObj.id, qualifier: "part_of" });
      artObj.attributes.push({ name: "standing", value: "RUNNING", time: new Date().toISOString() });

      emitEvent(
        "transition_fired",
        [{ name: "transition", value: t.id }, { name: "label", value: t.label }, { name: "wip", value: String(aimd.wip) }],
        [
          { objectId: wfObj.id, qualifier: "workflow" },
          { objectId: artObj.id, qualifier: "produces" }
        ]
      );

      const started = Date.now();
      const interArrivalMs =
        lastStartTimestampMs !== null ? Math.max(0, started - lastStartTimestampMs) : undefined;
      lastStartTimestampMs = started;
      const job = (async () => {
        let res: ExecutionOutcome | undefined;
        let stepError: unknown;
        /** The (possibly still-running) executor promise when the timeout race lost. */
        let rawExec: Promise<ExecutionOutcome> | undefined;
        try {
          res = await runExecutorWithStepTimeout(t, (raw) => {
            rawExec = raw;
          });
        } catch (err) {
          stepError = err;
        }
        const serviceMs = Date.now() - started;
        bottlenecks.push({ transitionId: t.id, serviceMs });

        const restoreReservedTokens = () => {
          // Abort fire: restore reserved tokens to input places and undo their consume
          // counts so Rozinat conservation (p+m = c+r) holds. Incompleteness is then
          // carried by remaining > 0 (fitness < 1.0) without a phantom sink missing.
          for (const p of net.pre.get(t.id) ?? []) {
            marking.set(p, (marking.get(p) ?? 0) + 1);
            if (consumed > 0) consumed -= 1;
          }
        };

        const issueProvisionalVoucher = (voucher: ProvisionalVoucherSpec) => {
          const voucherObj = ensureObject(`voucher:${voucher.voucherId}`, "ProvisionalVoucher");
          const debtObj = ensureObject(`debt:${voucher.cureObligationId}`, "CureObligationDebt");
          voucherObj.relationships.push({ objectId: wfObj.id, qualifier: "part_of" });
          debtObj.relationships.push({ objectId: wfObj.id, qualifier: "part_of" });
          debtObj.relationships.push({ objectId: voucherObj.id, qualifier: "paired_with" });
          voucherObj.attributes.push({ name: "standing", value: "PROVISIONAL", time: new Date().toISOString() });
          debtObj.attributes.push({ name: "standing", value: "OPEN", time: new Date().toISOString() });
          // Issue-side idempotence mirrors the discharge guard below: a deterministic
          // executor re-fired by a loop (or after an AIMD backpressure re-queue) re-issues
          // the SAME cureObligationId. The ledger is last-write-wins per id and discharge
          // is idempotent per id — counting every issue event would break
          // voucherIssuedCount === cureObligationDischargedCount for one settled obligation
          // (false-positive UNSETTLED_CURE_OBLIGATION_DEBT at fitness = 1, open = []).
          // Both issue attempts still emit voucher_issued OCEL events (honest history).
          const isNewObligation = !voucherLedger.has(voucher.cureObligationId);
          const existing = voucherLedger.get(voucher.cureObligationId);
          voucherLedger.set(voucher.cureObligationId, {
            voucherId: voucher.voucherId,
            cureObligationId: voucher.cureObligationId,
            issuedByTransitionId: t.id,
            // Issue-side idempotence must not resurrect a settled obligation: a
            // deterministic executor re-fired by a loop AFTER its paired cure was
            // discharged re-issues the SAME cureObligationId. Replacing the row with a
            // fresh discharged:false would silently re-open settled debt and emit a
            // false-positive UNSETTLED_CURE_OBLIGATION_DEBT against an OCEL history
            // that already carries the cure_obligation_discharged event.
            discharged: existing?.discharged ?? false,
            ...(existing?.dischargedByTransitionId !== undefined
              ? { dischargedByTransitionId: existing.dischargedByTransitionId }
              : {}),
            ...(voucher.reason !== undefined ? { reason: voucher.reason } : {})
          });
          if (isNewObligation) voucherIssuedCount += 1;
          emitEvent(
            "voucher_issued",
            [
              { name: "voucher_id", value: voucher.voucherId },
              { name: "cure_obligation_id", value: voucher.cureObligationId },
              { name: "transition", value: t.id },
              ...(voucher.reason ? [{ name: "reason", value: voucher.reason }] : [])
            ],
            [
              { objectId: wfObj.id, qualifier: "workflow" },
              { objectId: voucherObj.id, qualifier: "issues" },
              { objectId: debtObj.id, qualifier: "incurs_debt" }
            ]
          );
        };

        const dischargeCureObligations = (ids: string[]) => {
          for (const obligationId of ids) {
            const entry = voucherLedger.get(obligationId);
            if (!entry) {
              // Ghost discharge claim (obligation never issued in this run): the claim is
              // void, but it must be WITNESSED machine-readably. The former bare
              // `continue` let an executor claim settlement of a debt that never existed
              // with zero OCEL trace (zero-silent-swallowing class). The voucherLedger is
              // run-local, so a cross-run discharger's claim is lawful but unwitnessed
              // within this log — recorded, not refused, and never counted as a discharge.
              // Idempotent re-discharge of a REAL settled obligation (entry.discharged)
              // stays silent: the original cure_obligation_discharged event already
              // witnessed it.
              emitEvent(
                "cure_discharge_unwitnessed",
                [
                  { name: "cure_obligation_id", value: obligationId },
                  { name: "transition", value: t.id }
                ],
                [{ objectId: wfObj.id, qualifier: "workflow" }]
              );
              continue;
            }
            if (entry.discharged) continue;
            entry.discharged = true;
            entry.dischargedByTransitionId = t.id;
            cureObligationDischargedCount += 1;
            const voucherObj = ensureObject(`voucher:${entry.voucherId}`, "ProvisionalVoucher");
            const debtObj = ensureObject(`debt:${entry.cureObligationId}`, "CureObligationDebt");
            voucherObj.attributes.push({ name: "standing", value: "SETTLED", time: new Date().toISOString() });
            debtObj.attributes.push({ name: "standing", value: "DISCHARGED", time: new Date().toISOString() });
            emitEvent(
              "cure_obligation_discharged",
              [
                { name: "voucher_id", value: entry.voucherId },
                { name: "cure_obligation_id", value: entry.cureObligationId },
                { name: "transition", value: t.id }
              ],
              [
                { objectId: wfObj.id, qualifier: "workflow" },
                { objectId: voucherObj.id, qualifier: "settles" },
                { objectId: debtObj.id, qualifier: "discharges" }
              ]
            );
          }
        };

        // Transport backpressure voids the outcome's voucher-side fields (same void law as
        // redo on a backpressured attempt): a 429/timeout means the transition never
        // executed, so a carried provisionalVoucher is fabricated coal. Admitting it here
        // would feed aimd.onSuccess on congestion and mint an undischargeable cure debt
        // (false UNSETTLED_CURE_OBLIGATION_DEBT at fitness = 1). The outcome falls to the
        // retryable failure branch: re-queue, AIMD multiplicative decrease, voucher void.
        // Spawn-resource exhaustion joins the void law by the same rationale: an
        // EAGAIN/ENOMEM fork failure means no process ran at all, flag or no flag.
        const spawnExhaustion =
          SPAWN_RESOURCE_EXHAUSTION_RE.test(res?.detail ?? "") ||
          (stepError instanceof Error && SPAWN_RESOURCE_EXHAUSTION_RE.test(stepError.message));
        const hasProvisionalVoucher = Boolean(
          res?.provisionalVoucher &&
            !stepError &&
            !res.transportBackpressure &&
            !spawnExhaustion
        );
        // Void law, ok-side: transportBackpressure or spawn-resource exhaustion on ANY
        // outcome — including a contradictory ok:true — means the transition never
        // executed (same rationale as the voucher-side void above). Admitting
        // ok+backpressure or ok+spawn-exhaustion would feed aimd.onSuccess on congestion
        // (MD law inverted: additive increase during 429s/fork starvation), produce
        // post-place tokens for work that never ran, clear the backpressureAttempts
        // cooldown-ladder memory, and pollute the A* alignment trace with a non-executed
        // activity. The outcome falls to the retryable failure branch: re-queue, AIMD
        // multiplicative decrease, voucher-side void.
        const successOk =
          Boolean(res?.ok) && !res?.transportBackpressure && !spawnExhaustion;
        if (successOk || hasProvisionalVoucher) {
          snap?.dispose();
          // Success settles this reservation and clears stale congestion memory, so a
          // later loop re-fire re-queues with a fresh cooldown ladder (AIMD recovery).
          armedLoopsReservedBy.delete(t.id);
          backpressureAttempts.delete(t.id);
          for (const p of net.post.get(t.id) ?? []) {
            marking.set(p, (marking.get(p) ?? 0) + 1);
            produced += 1;
          }
          if (res?.redo) pendingRedo = true;
          executedActivities.push(t.activityId ?? t.label);
          if (res?.provisionalVoucher) {
            issueProvisionalVoucher(res.provisionalVoucher);
          }
          const toDischarge: string[] = [];
          if (res?.dischargesCureObligationId) toDischarge.push(res.dischargesCureObligationId);
          if (res?.dischargesCureObligations) toDischarge.push(...res.dischargesCureObligations);
          if (toDischarge.length > 0) {
            dischargeCureObligations(toDischarge);
          }
          const adj = aimd.onSuccess(serviceMs, {
            ttftMs: res?.ttftMs,
            observedInFlight: Math.max(1, peakInFlightObserved),
            rpmHeadroomRatio: res?.rpmHeadroomRatio,
            tpmHeadroomRatio: res?.tpmHeadroomRatio,
            interArrivalMs
          });
          const kingmanSnap = aimd.getKingmanSnapshot();
          artObj.attributes.push({
            name: "standing",
            value: res?.ok ? "ALIVE" : "PROVISIONAL",
            time: new Date().toISOString()
          });
          emitEvent(
            "transition_completed",
            [
              { name: "transition", value: t.id },
              { name: "service_ms", value: String(serviceMs) },
              { name: "wip", value: String(adj.newWip) },
              { name: "aimd_reason", value: adj.reason },
              { name: "cs2", value: kingmanSnap.cs2.toFixed(4) },
              { name: "rho", value: kingmanSnap.rho.toFixed(4) },
              { name: "lambda_alive", value: kingmanSnap.estimate.lambdaAlivePerSec.toFixed(4) },
              ...(res?.ttftMs !== undefined ? [{ name: "ttft_ms", value: String(res.ttftMs) }] : [])
            ],
            [
              { objectId: wfObj.id, qualifier: "workflow" },
              { objectId: artObj.id, qualifier: "verifies" }
            ]
          );
          return;
        }

        const isTimeout =
          stepError instanceof TransactionalRollbackError && stepError.code === "STEP_TIMEOUT";
        const failureReason = isTimeout
          ? "step_timeout"
          : stepError
            ? "step_exception"
            : res?.detail ?? "failed";
        const failureSig =
          res?.errorSignature ??
          (stepError instanceof Error
            ? `${t.id}:${stepError.message}`
            : `${t.id}:${res?.detail ?? "transport_or_step_failure"}`);

        // Settle guard (mirrors transactional-net runWithTimeout): a timed-out executor may
        // still be mutating the workspace. Rolling back against a live writer would corrupt
        // the snapshot baseline the OCEL rollback event certifies. Grace-await settlement;
        // refuse the rollback fail-closed if the step is still running.
        if (isTimeout && snap !== null && rawExec !== undefined) {
          const graceMs = Math.max(0, options.abortGraceMs ?? 250);
          let settled = false;
          let graceTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            settled = await Promise.race([
              rawExec.then(
                () => true,
                () => true
              ),
              new Promise<boolean>((resolveGrace) => {
                graceTimer = setTimeout(() => resolveGrace(false), graceMs);
              })
            ]);
          } finally {
            if (graceTimer !== undefined) clearTimeout(graceTimer);
          }
          if (!settled) {
            haltedOnFailure = true;
            restoreReservedTokens();
            snap?.dispose();
            refusalCode = "ROLLBACK_FAILED";
            artObj.attributes.push({ name: "standing", value: "REFUSED", time: new Date().toISOString() });
            emitEvent(
              "transition_refused",
              [
                { name: "transition", value: t.id },
                { name: "reason", value: refusalCode },
                { name: "signature", value: refusalCode },
                {
                  name: "detail",
                  value: `Step "${t.id}" did not settle within ${graceMs}ms after step timeout; refusing rollback to prevent concurrent workspace corruption`
                }
              ],
              [
                { objectId: wfObj.id, qualifier: "workflow" },
                { objectId: artObj.id, qualifier: "blocks" }
              ]
            );
            return;
          }
        }

        if (snap) {
          try {
            const rb = snap.rollback(failureReason, t.id, rollbackOnDirty);
            rolledBackCount += 1;
            for (const rel of rb.event.relationships) {
              ensureObject(rel.objectId, "workspace_snapshot");
            }
            emitEvent(
              rb.event.type,
              rb.event.attributes,
              [{ objectId: wfObj.id, qualifier: "workflow" }, ...rb.event.relationships]
            );
          } catch (rbErr) {
            snap.dispose();
            haltedOnFailure = true;
            restoreReservedTokens();
            refusalCode = rbErr instanceof TransactionalRollbackError ? rbErr.code : "ROLLBACK_FAILED";
            artObj.attributes.push({ name: "standing", value: "REFUSED", time: new Date().toISOString() });
            emitEvent(
              "transition_refused",
              [
                { name: "transition", value: t.id },
                { name: "reason", value: refusalCode },
                { name: "signature", value: refusalCode },
                { name: "detail", value: rbErr instanceof Error ? rbErr.message : String(rbErr) }
              ],
              [
                { objectId: wfObj.id, qualifier: "workflow" },
                { objectId: artObj.id, qualifier: "blocks" }
              ]
            );
            return;
          } finally {
            snap.dispose();
          }
        }

        // Retryable = declared transport backpressure (429/connect-timeout), spawn-level
        // fork-resource exhaustion (EAGAIN/ENOMEM/EMFILE/ENFILE — see
        // SPAWN_RESOURCE_EXHAUSTION_RE), or a step timeout under workspace snapshots.
        const retryable =
          Boolean(res?.transportBackpressure) ||
          spawnExhaustion ||
          (Boolean(options.workspaceDir) && isTimeout);
        if (retryable) {
          try {
            limiter.recordFailure(failureSig, t.id);
          } catch (limitErr) {
            haltedOnFailure = true;
            restoreReservedTokens();
            refusalCode =
              limitErr instanceof ComplianceRefusalError ? limitErr.code : "RETRY_BUDGET_EXHAUSTED";
            artObj.attributes.push({ name: "standing", value: "REFUSED", time: new Date().toISOString() });
            emitEvent(
              "retry_budget_exhausted",
              [
                { name: "transition", value: t.id },
                { name: "signature", value: limiter.normalizeSignature(failureSig) },
                { name: "detail", value: limitErr instanceof Error ? limitErr.message : String(limitErr) }
              ],
              [
                { objectId: wfObj.id, qualifier: "workflow" },
                { objectId: artObj.id, qualifier: "blocks" }
              ]
            );
            emitEvent(
              "transition_refused",
              [
                { name: "transition", value: t.id },
                { name: "reason", value: refusalCode },
                { name: "signature", value: limiter.normalizeSignature(failureSig) },
                { name: "detail", value: limitErr instanceof Error ? limitErr.message : String(limitErr) }
              ],
              [
                { objectId: wfObj.id, qualifier: "workflow" },
                { objectId: artObj.id, qualifier: "blocks" }
              ]
            );
            return;
          }

          // Return tokens to input places cleanly (after atomic rollback & retry budget check)
          for (const p of net.pre.get(t.id) ?? []) {
            marking.set(p, (marking.get(p) ?? 0) + 1);
            produced += 1;
          }
          // Re-queue restores armed-loop choice state this reservation consumed, so a
          // backpressured redo re-queues as a redo instead of silently exiting the loop.
          for (const lid of armedLoopsReservedBy.get(t.id) ?? []) redoArmedLoops.add(lid);
          armedLoopsReservedBy.delete(t.id);
          const adj = aimd.onTransportBackpressure(Math.max(1, inFlight.size));
          const attempt = (backpressureAttempts.get(t.id) ?? 0) + 1;
          backpressureAttempts.set(t.id, attempt);
          const baseCooldownMs = options.backpressureCooldownMs ?? 0;
          if (baseCooldownMs > 0) {
            const waitMs = Math.min(30_000, Math.round(baseCooldownMs * Math.pow(2, attempt - 1)));
            cooldownUntil.set(t.id, Date.now() + waitMs);
          }
          emitEvent(
            "wip_backoff",
            [
              { name: "transition", value: t.id },
              { name: "old_wip", value: String(adj.oldWip) },
              { name: "new_wip", value: String(adj.newWip) },
              { name: "reason", value: adj.reason },
              { name: "signature", value: limiter.normalizeSignature(failureSig) }
            ],
            [{ objectId: wfObj.id, qualifier: "workflow" }]
          );
        } else {
          haltedOnFailure = true;
          restoreReservedTokens();
          // refusalCode is reserved for TERMINAL refusals (RETRY_BUDGET_EXHAUSTED /
          // DIRTY_TIMEOUT_REFUSED / ROLLBACK_FAILED). A non-exhausted step failure stays
          // undefined here: runAutonomicLoop's per-signature cycle budgets (F12) own the
          // halt decision, and distinct failure signatures must retain separate budgets.
          // The halt is never silent — standing REFUSED + the typed transition_refused
          // event below carry the machine-readable reason and signature.
          artObj.attributes.push({ name: "standing", value: "REFUSED", time: new Date().toISOString() });
          const refusedSignature =
            res?.errorSignature && res.errorSignature.trim().length > 0
              ? res.errorSignature
              : stepError !== undefined && !isTimeout
                ? (stepError instanceof Error ? stepError.message : String(stepError)) || failureReason
                : failureReason;
          emitEvent(
            "transition_refused",
            [
              { name: "transition", value: t.id },
              { name: "reason", value: failureReason },
              { name: "signature", value: refusedSignature },
              { name: "detail", value: failureReason }
            ],
            [
              { objectId: wfObj.id, qualifier: "workflow" },
              { objectId: artObj.id, qualifier: "blocks" }
            ]
          );
        }
      })();
      inFlight.add(job);
      if (inFlight.size > peakInFlightObserved) peakInFlightObserved = inFlight.size;
      job.finally(() => inFlight.delete(job));
    }

    if (inFlight.size > 0) await Promise.race(inFlight);
  }

  // Drain any remaining in-flight transition promises before finalizing marking / OCEL SHA-256
  if (inFlight.size > 0) {
    await Promise.allSettled(inFlight);
  }

  // Consume final token in sinkPlace if present. On a fail-closed halt the net never
  // reached the sink; do not invent a missing sink token (that broke p+m=c+r).
  const sinkTokens = marking.get(net.sinkPlace) ?? 0;
  if (sinkTokens >= 1) {
    marking.set(net.sinkPlace, sinkTokens - 1);
    consumed += 1;
  } else if (!haltedOnFailure) {
    // A missing sink consumption still pairs with the consume count so the
    // Rozinat identity p+m = c+r stays balanced (same pairing as reserve-missing).
    missing += 1;
    consumed += 1;
  }

  let remaining = 0;
  let negativeMarking = false;
  for (const count of marking.values()) {
    if (count < 0) negativeMarking = true;
    remaining += Math.max(0, count);
  }

  const openCureObligations = [...voucherLedger.values()]
    .filter((entry) => !entry.discharged)
    .map((entry) => entry.cureObligationId);
  const voucherDebt: VoucherDebtSummary = {
    voucherIssued: voucherIssuedCount,
    cureObligationDischarged: cureObligationDischargedCount,
    openCureObligations,
    invariantHolds:
      openCureObligations.length === 0 && voucherIssuedCount === cureObligationDischargedCount
  };
  if (!voucherDebt.invariantHolds) {
    if (!refusalCode) refusalCode = "UNSETTLED_CURE_OBLIGATION_DEBT";
    emitEvent(
      "cure_obligation_unsettled",
      [
        { name: "open_count", value: String(openCureObligations.length) },
        { name: "open_obligations", value: openCureObligations.join(",") }
      ],
      [
        { objectId: wfObj.id, qualifier: "workflow" },
        ...openCureObligations.map((id) => ({ objectId: `debt:${id}`, qualifier: "blocks" }))
      ]
    );
  }

  const fitness =
    0.5 * (1 - (consumed > 0 ? missing / consumed : 0)) +
    0.5 * (1 - (produced > 0 ? remaining / produced : 0));
  const soundTermination =
    missing === 0 &&
    remaining === 0 &&
    !negativeMarking &&
    !haltedOnFailure &&
    voucherDebt.invariantHolds;

  const replay: ReplayMetrics = { produced, consumed, missing, remaining, fitness, soundTermination };
  const alignment = alignTraceAStar(net, executedActivities);
  const kingman = aimd.getKingmanSnapshot();

  wfObj.attributes.push({
    name: "standing",
    value: soundTermination ? "ALIVE" : "REFUSED",
    time: new Date().toISOString()
  });

  const ocel: Ocel2Log = {
    objectTypes: [
      { name: "Workflow", attributes: [{ name: "standing", type: "string" }] },
      { name: "Artifact", attributes: [{ name: "standing", type: "string" }] },
      { name: "ControlSurface", attributes: [{ name: "standing", type: "string" }] },
      { name: "ProvisionalVoucher", attributes: [{ name: "standing", type: "string" }] },
      { name: "CureObligationDebt", attributes: [{ name: "standing", type: "string" }] },
      { name: "workspace_snapshot", attributes: [] }
    ],
    eventTypes: [
      {
        name: "transition_fired",
        attributes: [
          { name: "transition", type: "string" },
          { name: "label", type: "string" },
          { name: "wip", type: "string" }
        ]
      },
      {
        name: "transition_completed",
        attributes: [
          { name: "transition", type: "string" },
          { name: "service_ms", type: "string" },
          { name: "wip", type: "string" },
          { name: "aimd_reason", type: "string" },
          { name: "cs2", type: "string" },
          { name: "rho", type: "string" },
          { name: "lambda_alive", type: "string" },
          { name: "ttft_ms", type: "string" }
        ]
      },
      {
        name: "transition_refused",
        attributes: [
          { name: "transition", type: "string" },
          { name: "reason", type: "string" },
          { name: "signature", type: "string" },
          { name: "detail", type: "string" }
        ]
      },
      {
        name: "wip_backoff",
        attributes: [
          { name: "transition", type: "string" },
          { name: "old_wip", type: "string" },
          { name: "new_wip", type: "string" },
          { name: "reason", type: "string" },
          { name: "signature", type: "string" }
        ]
      },
      {
        name: "workspace_rolled_back",
        attributes: [
          { name: "reason", type: "string" },
          { name: "step_id", type: "string" },
          { name: "snapshot_sha256", type: "string" },
          { name: "files_restored", type: "string" },
          { name: "files_removed", type: "string" }
        ]
      },
      {
        name: "retry_budget_exhausted",
        attributes: [
          { name: "transition", type: "string" },
          { name: "signature", type: "string" },
          { name: "detail", type: "string" }
        ]
      },
      {
        name: "control_surface_escalation",
        attributes: [
          { name: "oneof_id", type: "string" },
          { name: "branch_count", type: "string" },
          { name: "status", type: "string" },
          { name: "reason", type: "string" }
        ]
      },
      {
        name: "control_surface_resolved",
        attributes: [
          { name: "oneof_id", type: "string" },
          { name: "branch_index", type: "string" },
          { name: "branch_count", type: "string" },
          { name: "reason", type: "string" }
        ]
      },
      {
        name: "voucher_issued",
        attributes: [
          { name: "voucher_id", type: "string" },
          { name: "cure_obligation_id", type: "string" },
          { name: "transition", type: "string" },
          { name: "reason", type: "string" }
        ]
      },
      {
        name: "cure_obligation_discharged",
        attributes: [
          { name: "voucher_id", type: "string" },
          { name: "cure_obligation_id", type: "string" },
          { name: "transition", type: "string" }
        ]
      },
      {
        name: "cure_discharge_unwitnessed",
        attributes: [
          { name: "cure_obligation_id", type: "string" },
          { name: "transition", type: "string" }
        ]
      },
      {
        name: "cure_obligation_unsettled",
        attributes: [
          { name: "open_count", type: "string" },
          { name: "open_obligations", type: "string" }
        ]
      }
    ],
    objects: [...objects.values()],
    events
  };

  const ocelJson = JSON.stringify(ocel, null, 2);
  const ocelSha256 = createHash("sha256").update(ocelJson).digest("hex");
  // Detach + freeze so callers cannot mutate the hashed log (EU AI Act record accuracy).
  const ocelSnapshot = deepFreeze(JSON.parse(ocelJson) as Ocel2Log);

  let wasm4pmCompatChecked = false;
  let wasm4pmCompatError: string | undefined;
  const compatDist = options.wasm4pmCompatDir
    ? join(options.wasm4pmCompatDir, "wasm4pm-compat-wasm", "dist", "compat-ocel.js")
    : undefined;
  if (compatDist && existsSync(compatDist)) {
    let compatMod: { ocelV2?: { validateOcelJson?: (s: string) => unknown } } | undefined;
    try {
      compatMod = await import(compatDist) as { ocelV2?: { validateOcelJson?: (s: string) => unknown } };
    } catch {
      compatMod = undefined; // loader/import failure: validator unavailable — unchecked, not refused
    }
    if (typeof compatMod?.ocelV2?.validateOcelJson === "function") {
      try {
        compatMod.ocelV2.validateOcelJson(ocelJson);
        wasm4pmCompatChecked = true;
      } catch (vErr) {
        // Validator present and REFUSED the emitted log: record the refusal — never
        // swallow a validation failure as "unchecked" (silent error swallowing).
        wasm4pmCompatError = vErr instanceof Error ? vErr.message : String(vErr);
        if (!refusalCode) refusalCode = "WASM4PM_COMPAT_VALIDATION_FAILED";
      }
    }
  }

  if (options.outputDir) {
    mkdirSync(options.outputDir, { recursive: true });
    writeFileSync(join(options.outputDir, "powl-tree.json"), JSON.stringify(root, null, 2));
    writeFileSync(join(options.outputDir, OCEL_SEAL_SUBJECT), ocelJson);
    writeFileSync(
      join(options.outputDir, "replay-conformance.json"),
      JSON.stringify(
        {
          workflowId: root.id,
          replay,
          completionHeuristic: replay,
          alignment,
          kingman,
          ocelSha256,
          ocelSha256Subject: OCEL_SEAL_SUBJECT,
          wasm4pmCompatChecked,
          ...(wasm4pmCompatError ? { wasm4pmCompatError } : {}),
          bottlenecks,
          ...(refusalCode ? { refusalCode } : {}),
          ...(rolledBackCount > 0 ? { rolledBackCount } : {}),
          controlSurfaceEscalations,
          voucherDebt
        },
        null,
        2
      )
    );
  }

  return {
    workflowId: root.id,
    replay,
    alignment,
    completionHeuristic: replay,
    kingman,
    ocel: ocelSnapshot,
    ocelSha256,
    ocelSha256Subject: OCEL_SEAL_SUBJECT,
    wasm4pmCompatChecked,
    ...(wasm4pmCompatError ? { wasm4pmCompatError } : {}),
    equilibriumWip: aimd.peakEquilibriumWip,
    bottlenecks,
    ...(refusalCode ? { refusalCode } : {}),
    ...(rolledBackCount > 0 ? { rolledBackCount } : {}),
    controlSurfaceEscalations,
    voucherDebt
  };
}

/**
 * Autonomic Follow-Up Work Generator (Chatman recursion: R_t -> POWL_{t+1}).
 * Ensures the workflow queue is never empty by deriving the next sound POWL
 * cycle from the OCEL 2.0 log, replay fitness, and bottleneck telemetry:
 *   1. Refused / fitness < 1.0 -> Remediation POWL for refused artifacts.
 *   2. Latency bottleneck (> 2x median) -> Optimization & profiling POWL.
 *   3. All ALIVE (fitness = 1.0) -> Anti-vacuity mutation court + drift-check POWL.
 */
export function deriveFollowUpPowl(prev: OcelPowlRunResult, cycle: number): PowlNode {
  const refused = prev.ocel.objects.filter(
    (o) => o.type !== "Workflow" && o.attributes.at(-1)?.value === "REFUSED"
  );
  if (!prev.replay.soundTermination || refused.length > 0) {
    const targets = refused.length > 0 ? refused : [{ id: "art:workflow", type: "Artifact" }];
    return {
      kind: "partial_order",
      id: `${prev.workflowId}-remediate-c${cycle}`,
      children: [
        ...targets.map((o, idx): PowlNode => ({
          kind: "activity",
          id: `remediate-${cycle}-${idx}`,
          label: `Remediate ${o.id}`,
          objectType: o.type
        })),
        {
          kind: "activity",
          id: `verify-remediation-${cycle}`,
          label: `Re-verify conformance after cycle ${cycle} remediation`,
          objectType: "Artifact"
        }
      ],
      order: targets.map((_, idx) => [`remediate-${cycle}-${idx}`, `verify-remediation-${cycle}`] as const)
    };
  }

  const sorted = [...prev.bottlenecks].sort((a, b) => a.serviceMs - b.serviceMs);
  const median = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)]!.serviceMs : 0;
  const slowest = sorted.at(-1);
  if (slowest && median > 0 && slowest.serviceMs > median * 2) {
    return {
      kind: "partial_order",
      id: `${prev.workflowId}-optimize-c${cycle}`,
      children: [
        { kind: "activity", id: `profile-${cycle}`, label: `Profile bottleneck ${slowest.transitionId}`, objectType: "Artifact" },
        { kind: "activity", id: `optimize-${cycle}`, label: `Optimize ${slowest.transitionId}`, objectType: "Artifact" }
      ],
      order: [[`profile-${cycle}`, `optimize-${cycle}`]]
    };
  }

  return {
    kind: "partial_order",
    id: `${prev.workflowId}-verify-c${cycle}`,
    children: [
      { kind: "activity", id: `mutation-court-${cycle}`, label: `Anti-vacuity mutation court (cycle ${cycle})`, objectType: "Artifact" },
      { kind: "activity", id: `drift-audit-${cycle}`, label: `Clean-room regeneration & drift audit (cycle ${cycle})`, objectType: "Artifact" },
      { kind: "activity", id: `seal-receipt-${cycle}`, label: `Seal cycle ${cycle} Chatman receipt`, objectType: "Artifact" }
    ],
    order: [
      [`mutation-court-${cycle}`, `seal-receipt-${cycle}`],
      [`drift-audit-${cycle}`, `seal-receipt-${cycle}`]
    ]
  };
}

/**
 * Continuous autonomic POWL v2 + OCEL 2.0 loop: never idles with an empty queue,
 * while bounding repeated remediation cycles per failure signature (F12).
 * Omit `maxCycles` to run until convergence/budget cap; pass `maxCycles` for bounded runs/tests.
 */
export async function runAutonomicLoop(
  initialPowl: PowlNode,
  executor: TransitionExecutor,
  options: OcelPowlRunOptions & { maxCycles?: number; throwOnRetryExhausted?: boolean } = {}
): Promise<OcelPowlRunResult[]> {
  const results: OcelPowlRunResult[] = [];
  const sharedLimiter =
    options.retryLimiter ?? new SignatureRetryLimiter(options.maxRetriesPerSignature ?? 3);
  let current: PowlNode = initialPowl;
  let cycle = 1;

  while (options.maxCycles === undefined || cycle <= options.maxCycles) {
    const res = await executePowlWithTokenReplay(current, executor, {
      ...options,
      retryLimiter: sharedLimiter
    });
    results.push(res);

    if (
      res.refusalCode === "RETRY_BUDGET_EXHAUSTED" ||
      res.refusalCode === "DIRTY_TIMEOUT_REFUSED" ||
      res.refusalCode === "ROLLBACK_FAILED"
    ) {
      if (options.throwOnRetryExhausted && res.refusalCode === "RETRY_BUDGET_EXHAUSTED") {
        throw new ComplianceRefusalError(
          "RETRY_BUDGET_EXHAUSTED",
          `Autonomic loop halted at cycle ${cycle}: ${res.refusalCode}`,
          "mu_on_O"
        );
      }
      break;
    }

    if (!res.replay.soundTermination) {
      const refusedEv = res.ocel.events.find((e) => e.type === "transition_refused");
      const sigAttr = refusedEv?.attributes.find((a) => a.name === "signature")?.value;
      const detailAttr = refusedEv?.attributes.find((a) => a.name === "detail")?.value;
      const reasonAttr = refusedEv?.attributes.find((a) => a.name === "reason")?.value;
      const detail =
        (sigAttr && sigAttr.trim().length > 0 ? sigAttr : undefined) ??
        (detailAttr && detailAttr.trim().length > 0 ? detailAttr : undefined) ??
        (reasonAttr && reasonAttr.trim().length > 0 ? reasonAttr : undefined) ??
        "cycle_refused";
      try {
        sharedLimiter.recordFailure(`cycle_refusal:${detail}`);
      } catch (err) {
        res.refusalCode = "RETRY_BUDGET_EXHAUSTED";
        const mutableOcel = JSON.parse(JSON.stringify(res.ocel)) as Ocel2Log;
        mutableOcel.events.push({
          id: `e_${String(mutableOcel.events.length + 1).padStart(5, "0")}`,
          type: "retry_budget_exhausted",
          time: new Date().toISOString(),
          attributes: [
            { name: "signature", value: sharedLimiter.normalizeSignature(`cycle_refusal:${detail}`) },
            { name: "detail", value: err instanceof Error ? err.message : String(err) }
          ],
          relationships: []
        });
        const updatedOcelJson = JSON.stringify(mutableOcel, null, 2);
        res.ocel = deepFreeze(mutableOcel);
        res.ocelSha256 = createHash("sha256").update(updatedOcelJson).digest("hex");
        if (options.outputDir) {
          mkdirSync(options.outputDir, { recursive: true });
          writeFileSync(join(options.outputDir, OCEL_SEAL_SUBJECT), updatedOcelJson);
          writeFileSync(
            join(options.outputDir, "replay-conformance.json"),
            JSON.stringify(
              {
                workflowId: res.workflowId,
                replay: res.replay,
                completionHeuristic: res.completionHeuristic,
                alignment: res.alignment,
                kingman: res.kingman,
                ocelSha256: res.ocelSha256,
                ocelSha256Subject: OCEL_SEAL_SUBJECT,
                wasm4pmCompatChecked: res.wasm4pmCompatChecked,
                ...(res.wasm4pmCompatError ? { wasm4pmCompatError: res.wasm4pmCompatError } : {}),
                bottlenecks: res.bottlenecks,
                ...(res.refusalCode ? { refusalCode: res.refusalCode } : {}),
                ...(res.rolledBackCount && res.rolledBackCount > 0 ? { rolledBackCount: res.rolledBackCount } : {}),
                controlSurfaceEscalations: res.controlSurfaceEscalations,
                voucherDebt: res.voucherDebt
              },
              null,
              2
            )
          );
        }
        if (options.throwOnRetryExhausted) throw err;
        break;
      }
    }

    cycle += 1;
    current = deriveFollowUpPowl(res, cycle);
  }
  return results;
}
