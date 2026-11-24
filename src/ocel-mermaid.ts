/**
 * IEEE OCEL 2.0 -> Mermaid `flowchart LR` projector.
 *
 * Renders events (with type + serviceMs), objects (with type + latest standing),
 * E2O relationships (event -> object with qualifier), and O2O relationships
 * into a clean, valid Mermaid flowchart.
 */

export interface Ocel2Event {
  id: string;
  type: string;
  time: string;
  attributes?: Array<{ name: string; value: string }>;
  relationships?: Array<{ objectId: string; qualifier: string }>;
}

export interface Ocel2Object {
  id: string;
  type: string;
  attributes?: Array<{ name: string; time?: string; value: string }>;
  relationships?: Array<{ objectId: string; qualifier: string }>;
}

export interface Ocel2Log {
  events?: Ocel2Event[];
  objects?: Ocel2Object[];
}

function safeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_]/g, "_");
}

function escLabel(raw: string): string {
  return raw.replace(/"/g, "'").replace(/\r?\n/g, " ");
}

export function ocelToMermaid(log: Ocel2Log, title?: string): string {
  const lines: string[] = [];
  if (title) {
    lines.push(`%% ${escLabel(title)}`);
  }
  lines.push("flowchart LR");

  const events = log.events ?? [];
  const objects = log.objects ?? [];

  // Emit object nodes grouped by type
  if (objects.length > 0) {
    lines.push('  subgraph Objects["OCEL 2.0 Objects"]');
    for (const obj of objects) {
      const nid = `obj_${safeId(obj.id)}`;
      const standing = obj.attributes?.filter((a) => a.name === "standing").at(-1)?.value;
      const label = standing
        ? `${obj.id} (${obj.type}: ${standing})`
        : `${obj.id} (${obj.type})`;
      lines.push(`    ${nid}["${escLabel(label)}"]`);
    }
    lines.push("  end");
  }

  // Emit event nodes in chronological order
  if (events.length > 0) {
    lines.push('  subgraph Events["OCEL 2.0 Events"]');
    for (const ev of events) {
      const nid = `ev_${safeId(ev.id)}`;
      const svc = ev.attributes?.find((a) => a.name === "serviceMs")?.value;
      const label = svc ? `${ev.type} (${svc}ms)` : ev.type;
      lines.push(`    ${nid}(["${escLabel(label)}"])`);
    }
    lines.push("  end");
  }

  // Sequential event flow
  for (let i = 0; i + 1 < events.length; i += 1) {
    const a = `ev_${safeId(events[i]!.id)}`;
    const b = `ev_${safeId(events[i + 1]!.id)}`;
    lines.push(`  ${a} --> ${b}`);
  }

  // E2O edges (omit redundant per-event `workflow` edges; O2O `part_of` already links artifacts to workflow)
  for (const ev of events) {
    const from = `ev_${safeId(ev.id)}`;
    for (const rel of ev.relationships ?? []) {
      if (rel.qualifier === "workflow") continue;
      const to = `obj_${safeId(rel.objectId)}`;
      lines.push(`  ${from} -. "${escLabel(rel.qualifier)}" .-> ${to}`);
    }
  }

  // O2O edges
  for (const obj of objects) {
    const from = `obj_${safeId(obj.id)}`;
    for (const rel of obj.relationships ?? []) {
      const to = `obj_${safeId(rel.objectId)}`;
      lines.push(`  ${from} ==>|"${escLabel(rel.qualifier)}"| ${to}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
