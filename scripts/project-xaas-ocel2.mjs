#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

const [srcPath, dstPath] = process.argv.slice(2);
if (!srcPath || !dstPath) {
  console.error("Usage: project-xaas-ocel2.mjs <in.ocel.json> <out.xaas-ocel2.json>");
  process.exit(2);
}

const raw = JSON.parse(readFileSync(srcPath, "utf8"));

function toAttrMap(attrs) {
  if (!attrs) return {};
  if (!Array.isArray(attrs)) return attrs;
  const out = {};
  for (const entry of attrs) {
    if (entry && typeof entry.name === "string") {
      out[entry.name] = entry.value ?? null;
    }
  }
  return out;
}

function toRels(rels) {
  if (!Array.isArray(rels) || rels.length === 0) return undefined;
  return rels.map((r) => ({
    objectId: String(r.objectId),
    qualifier: String(r.qualifier ?? ""),
  }));
}

const doc = {
  "ocel:objectTypes": (raw.objectTypes ?? raw["ocel:objectTypes"] ?? []).map((t) => ({
    name: typeof t === "string" ? t : String(t.name),
  })),
  "ocel:eventTypes": (raw.eventTypes ?? raw["ocel:eventTypes"] ?? []).map((t) => ({
    name: typeof t === "string" ? t : String(t.name),
  })),
  "ocel:objects": (raw.objects ?? raw["ocel:objects"] ?? []).map((o) => {
    const rels = toRels(o.relationships);
    return {
      id: String(o.id),
      type: String(o.type),
      attributes: toAttrMap(o.attributes),
      ...(rels ? { relationships: rels } : {}),
    };
  }),
  "ocel:events": (raw.events ?? raw["ocel:events"] ?? []).map((e) => {
    const rels = toRels(e.relationships);
    return {
      id: String(e.id),
      type: String(e.type),
      time: String(e.time),
      attributes: toAttrMap(e.attributes),
      ...(rels ? { relationships: rels } : {}),
    };
  }),
};

writeFileSync(dstPath, `${JSON.stringify(doc, null, 2)}\n`);
