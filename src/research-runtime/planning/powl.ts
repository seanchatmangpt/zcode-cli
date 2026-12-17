export interface Event {
  id: string;
  after: string[];
}

export const ready = (e: Event, d: Set<string>): boolean =>
  e.after.every((x) => d.has(x));

export type PowlRefusalCode = "0xE890";

export interface PowlActivity {
  kind: "activity";
  id: string;
  label?: string;
}

export interface PowlSilent {
  kind: "silent";
  id?: string;
}

export interface PowlPartialOrder {
  kind: "partial_order";
  children: ReadonlyArray<PowlNode>;
  order: ReadonlyArray<readonly [number, number]>;
}

export interface PowlChoiceGraph {
  kind: "choice_graph";
  children: ReadonlyArray<PowlNode>;
  startIndex: number;
  endIndex: number;
  edges: ReadonlyArray<readonly [number, number]>;
}

export type PowlNode =
  | PowlActivity
  | PowlSilent
  | PowlPartialOrder
  | PowlChoiceGraph;

export interface PowlValidationOk {
  ok: true;
}

export interface PowlValidationError {
  ok: false;
  code: PowlRefusalCode;
  reason: string;
  detail?: Record<string, unknown>;
}

export type PowlValidationResult = PowlValidationOk | PowlValidationError;

export class PowlRefusalError extends Error {
  readonly code: PowlRefusalCode;
  readonly reason: string;
  readonly detail?: Record<string, unknown>;

  constructor(err: PowlValidationError) {
    super(`${err.code}: ${err.reason}`);
    this.name = "PowlRefusalError";
    this.code = err.code;
    this.reason = err.reason;
    this.detail = err.detail;
  }
}

function fail(
  reason: string,
  detail?: Record<string, unknown>,
): PowlValidationError {
  return { ok: false, code: "0xE890", reason, detail };
}

function isValidIndex(idx: number, len: number): boolean {
  return Number.isInteger(idx) && idx >= 0 && idx < len;
}

function validatePartialOrder(node: PowlPartialOrder): PowlValidationResult {
  const n = node.children.length;
  if (n === 0) {
    return fail("empty_partial_order");
  }

  for (let i = 0; i < n; i++) {
    const childResult = validatePowl(node.children[i]);
    if (!childResult.ok) {
      return childResult;
    }
  }

  const adj: number[][] = Array.from({ length: n }, () => []);
  const inDegree = new Int32Array(n);
  const seenEdges = new Set<string>();

  for (const edge of node.order) {
    const [u, v] = edge;
    if (!isValidIndex(u, n) || !isValidIndex(v, n)) {
      return fail("out_of_range_order_edge", { edge, childCount: n });
    }
    if (u === v) {
      return fail("self_loop_in_partial_order", { index: u });
    }
    const key = `${u}->${v}`;
    if (!seenEdges.has(key)) {
      seenEdges.add(key);
      adj[u].push(v);
      inDegree[v] += 1;
    }
  }

  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    if (inDegree[i] === 0) {
      queue.push(i);
    }
  }

  let visited = 0;
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    visited += 1;
    for (const next of adj[cur]) {
      inDegree[next] -= 1;
      if (inDegree[next] === 0) {
        queue.push(next);
      }
    }
  }

  if (visited !== n) {
    return fail("partial_order_cycle", {
      childCount: n,
      acyclicCount: visited,
    });
  }

  return { ok: true };
}

function bfsReachable(
  start: number,
  adj: ReadonlyArray<ReadonlyArray<number>>,
): Set<number> {
  const visited = new Set<number>([start]);
  const queue: number[] = [start];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    for (const next of adj[cur]) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

function validateChoiceGraph(node: PowlChoiceGraph): PowlValidationResult {
  const n = node.children.length;
  if (n < 2) {
    return fail("choice_graph_too_small", { childCount: n });
  }
  if (
    !isValidIndex(node.startIndex, n) ||
    !isValidIndex(node.endIndex, n) ||
    node.startIndex === node.endIndex
  ) {
    return fail("invalid_choice_graph_delimiters", {
      startIndex: node.startIndex,
      endIndex: node.endIndex,
      childCount: n,
    });
  }

  for (let i = 0; i < n; i++) {
    const childResult = validatePowl(node.children[i]);
    if (!childResult.ok) {
      return childResult;
    }
  }

  const fwd: number[][] = Array.from({ length: n }, () => []);
  const rev: number[][] = Array.from({ length: n }, () => []);

  for (const edge of node.edges) {
    const [u, v] = edge;
    if (!isValidIndex(u, n) || !isValidIndex(v, n)) {
      return fail("out_of_range_choice_edge", { edge, childCount: n });
    }
    if (v === node.startIndex) {
      return fail("incoming_edge_to_start", { edge, startIndex: node.startIndex });
    }
    if (u === node.endIndex) {
      return fail("outgoing_edge_from_end", { edge, endIndex: node.endIndex });
    }
    fwd[u].push(v);
    rev[v].push(u);
  }

  const fromStart = bfsReachable(node.startIndex, fwd);
  if (!fromStart.has(node.endIndex)) {
    return fail("choice_graph_disconnected", {
      startIndex: node.startIndex,
      endIndex: node.endIndex,
    });
  }

  const toEnd = bfsReachable(node.endIndex, rev);
  const deadNodes: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!fromStart.has(i) || !toEnd.has(i)) {
      deadNodes.push(i);
    }
  }

  if (deadNodes.length > 0) {
    return fail("choice_graph_dead_or_trap_node", { deadNodes });
  }

  return { ok: true };
}

export function validatePowl(node: PowlNode): PowlValidationResult {
  if (!node || typeof node !== "object") {
    return fail("invalid_powl_node");
  }

  switch (node.kind) {
    case "activity":
      if (typeof node.id !== "string" || node.id.trim().length === 0) {
        return fail("empty_activity_id");
      }
      return { ok: true };

    case "silent":
      return { ok: true };

    case "partial_order":
      return validatePartialOrder(node);

    case "choice_graph":
      return validateChoiceGraph(node);

    default:
      return fail("unknown_powl_kind", { kind: (node as { kind?: unknown }).kind });
  }
}

export function isNodeComplete(
  node: PowlNode,
  completed: ReadonlySet<string>,
): boolean {
  switch (node.kind) {
    case "activity":
      return completed.has(node.id);

    case "silent":
      return true;

    case "partial_order":
      return node.children.every((child) => isNodeComplete(child, completed));

    case "choice_graph": {
      if (!isNodeComplete(node.children[node.startIndex], completed)) {
        return false;
      }
      const n = node.children.length;
      const fwd: number[][] = Array.from({ length: n }, () => []);
      for (const [u, v] of node.edges) {
        fwd[u].push(v);
      }
      const visited = new Set<number>([node.startIndex]);
      const queue: number[] = [node.startIndex];
      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++];
        if (cur === node.endIndex) {
          return true;
        }
        for (const next of fwd[cur]) {
          if (!visited.has(next) && isNodeComplete(node.children[next], completed)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
      return false;
    }
  }
}

function collectEnabled(
  node: PowlNode,
  completed: ReadonlySet<string>,
  out: Set<string>,
): void {
  switch (node.kind) {
    case "activity":
      if (!completed.has(node.id)) {
        out.add(node.id);
      }
      return;

    case "silent":
      return;

    case "partial_order": {
      const n = node.children.length;
      const preds: number[][] = Array.from({ length: n }, () => []);
      for (const [u, v] of node.order) {
        preds[v].push(u);
      }
      for (let i = 0; i < n; i++) {
        if (isNodeComplete(node.children[i], completed)) {
          continue;
        }
        const allPredsDone = preds[i].every((u) =>
          isNodeComplete(node.children[u], completed),
        );
        if (allPredsDone) {
          collectEnabled(node.children[i], completed, out);
        }
      }
      return;
    }

    case "choice_graph": {
      if (isNodeComplete(node, completed)) {
        return;
      }
      const n = node.children.length;
      const fwd: number[][] = Array.from({ length: n }, () => []);
      for (const [u, v] of node.edges) {
        fwd[u].push(v);
      }
      const visited = new Set<number>([node.startIndex]);
      const queue: number[] = [node.startIndex];
      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++];
        const child = node.children[cur];
        if (!isNodeComplete(child, completed)) {
          collectEnabled(child, completed, out);
          continue;
        }
        if (cur === node.endIndex) {
          continue;
        }
        for (const next of fwd[cur]) {
          if (!visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
      return;
    }
  }
}

export function enabledActivities(
  node: PowlNode,
  completed: ReadonlySet<string>,
): string[] {
  const verdict = validatePowl(node);
  if (!verdict.ok) {
    throw new PowlRefusalError(verdict);
  }
  const out = new Set<string>();
  collectEnabled(node, completed, out);
  return Array.from(out).sort();
}
