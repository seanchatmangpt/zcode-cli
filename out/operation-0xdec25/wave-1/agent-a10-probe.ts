// A10 falsification probe — leased: src/compliance/{ocel2,conformance,ocpn,ocel-discover}.ts
// Run: bun out/operation-0xdec25/wave-1/agent-a10-probe.ts
// Zero repo mutation except this probe file itself (coordinator-owned lane output dir).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Ocel2ComplianceBuilder,
  validateOcel2,
  serializeOcel2Xml,
  parseOcel2Xml,
  exportOcel2Sqlite,
  importOcel2Sqlite,
  isValidIsoTimestamp,
  type Ocel2Document
} from "/Users/sac/zcode-cli/src/compliance/ocel2.ts";
import {
  alignTraceAStar,
  normalizeWorkflowNet
} from "/Users/sac/zcode-cli/src/compliance/conformance.ts";
import { discoverOcDfg, computeSummaryStats } from "/Users/sac/zcode-cli/src/compliance/ocel-discover.ts";
import { discoverOcpn, replayOcpn } from "/Users/sac/zcode-cli/src/compliance/ocpn.ts";

let failures = 0;
function check(name: string, cond: boolean, detail = "") {
  if (!cond) {
    failures += 1;
    console.log(`FAIL ${name}${detail ? " :: " + detail : ""}`);
  } else {
    console.log(`ok   ${name}`);
  }
}
function sortedAttrs(attrs: Array<{ name: string; value: string; time?: string }>) {
  return [...attrs].sort((a, b) => (a.name !== b.name ? (a.name < b.name ? -1 : 1) : a.value < b.value ? -1 : 1));
}

// ---------- P1: builder idempotence + seal stability ----------
{
  const b = new Ocel2ComplianceBuilder({ redactOptions: { redactPii: false } });
  b.upsertObject("sess-1", "session", { compliance_profile: "art50-only" });
  b.recordEvent({ id: "e1", type: "model_request_completed", time: "2026-12-13T00:00:00Z", attributes: { provider_id: "p", status: "ok" }, relationships: [{ objectId: "sess-1", qualifier: "in_session" }] });
  b.setObjectAttribute("sess-1", "standing", "ALIVE", "2026-12-13T00:00:01Z");
  b.recordEvent({ id: "e2", type: "compliance_assessed", time: "2026-12-13T00:00:02Z", attributes: { verdict: "CONFORMANT" } });
  const d1 = b.build();
  const d2 = b.build();
  const s1 = JSON.stringify(d1);
  const s2 = JSON.stringify(d2);
  check("P1 build() idempotent", s1 === s2);
  check("P1 seal headHash stable", b.seal().headHash === b.seal().headHash);
  const v = validateOcel2(d1);
  check("P1 builder doc validates + chain verifies", v.ok, v.errors.join("; "));
}

// ---------- P2: chain anti-vacuity (tampered pi_hash refused) ----------
{
  const b = new Ocel2ComplianceBuilder({ redactOptions: { redactPii: false } });
  b.recordEvent({ id: "t1", type: "compliance_assessed", time: "2026-12-13T00:00:00Z", attributes: { verdict: "ok" } });
  const doc = b.build();
  const tampered: Ocel2Document = JSON.parse(JSON.stringify(doc));
  const h = tampered.events[0]!.attributes.find((a) => a.name === "pi_hash")!;
  h.value = h.value.slice(0, -1) === "0" ? h.value.slice(0, -1) + "1" : h.value.slice(0, -1) + "0";
  const vt = validateOcel2(tampered);
  check("P2 tampered pi_hash refused", !vt.ok, JSON.stringify(vt.errors.slice(0, 2)));
  const undeclared = { ...doc, objects: [{ id: "x", type: "ghost_type", attributes: [], relationships: [] }] } as unknown as Ocel2Document;
  check("P2 undeclared object type refused", !validateOcel2(undeclared).ok);
  const dup = JSON.parse(JSON.stringify(doc)) as Ocel2Document;
  dup.events.push(JSON.parse(JSON.stringify(dup.events[0])));
  check("P2 duplicate event id refused", !validateOcel2(dup).ok);
}

// ---------- P3: XML round-trip idempotence under hostile strings ----------
{
  const b = new Ocel2ComplianceBuilder({ redactOptions: { redactPii: false } });
  b.upsertObject('obj<"&">\u00e9', "workspace_file", { path: 'a&b<c>"d\'e🎯' });
  b.recordEvent({ id: 'ev&<>"x🎯', type: "compliance_assessed", time: "2026-12-13T00:00:00Z", attributes: { verdict: 'val&<>"\u00e9' }, relationships: [{ objectId: 'obj<"&">\u00e9', qualifier: "seals" }] });
  const doc = b.build();
  const xml1 = serializeOcel2Xml(doc);
  const parsed = parseOcel2Xml(xml1);
  const xml2 = serializeOcel2Xml(parsed);
  check("P3 XML serialize∘parse∘serialize byte-idempotent", xml1 === xml2);
  check("P3 hostile ids survive round-trip", parsed.objects[0]!.id === doc.objects[0]!.id && parsed.events[0]!.id === doc.events[0]!.id);
  check("P3 hostile attr values survive", parsed.events[0]!.attributes.find((a) => a.name === "verdict")?.value === 'val&<>"\u00e9');
}

// ---------- P4: SQLite round-trip lossless under case-collision/duplicate/reserved attrs ----------
{
  const dir = mkdtempSync(join(tmpdir(), "a10-probe-"));
  const dbPath = join(dir, "probe.sqlite");
  const b = new Ocel2ComplianceBuilder({ redactOptions: { redactPii: false } });
  b.upsertObject("wf1", "workspace_file");
  b.setObjectAttribute("wf1", "Path", "/tmp/A", "2026-12-13T00:00:00Z"); // case-collides with schema 'path'
  b.setObjectAttribute("wf1", "path", "/tmp/B", "2026-12-13T00:00:01Z");
  b.recordEvent({
    id: "ev1",
    type: "workspace_rolled_back",
    time: "2026-12-13T00:00:02Z",
    attributes: [
      { name: "reason", value: "dup-test" },
      { name: "reason", value: "dup-test-2" }, // duplicate attr name
      { name: "ocel_time", value: "reserved-name" } // reserved column name
    ],
    relationships: [{ objectId: "wf1", qualifier: "mutated_in" }]
  });
  const doc = b.build();
  exportOcel2Sqlite(doc, dbPath);
  const back = importOcel2Sqlite(dbPath);
  check("P4 sqlite round-trip: event ids/types", back.events.length === 1 && back.events[0]!.id === "ev1" && back.events[0]!.type === "workspace_rolled_back");
  check("P4 sqlite round-trip: event attrs set-equal (incl. pi attrs)", JSON.stringify(sortedAttrs(back.events[0]!.attributes)) === JSON.stringify(sortedAttrs(doc.events[0]!.attributes)));
  check("P4 sqlite round-trip: object attrs set-equal", JSON.stringify(sortedAttrs(back.objects[0]!.attributes)) === JSON.stringify(sortedAttrs(doc.objects[0]!.attributes)));
  check("P4 sqlite round-trip: O2O preserved", JSON.stringify(back.objects[0]!.relationships) === JSON.stringify(doc.objects[0]!.relationships));
  const vb = validateOcel2(back);
  check("P4 imported doc validates w/ chain+attr+obj digests", vb.ok, vb.errors.slice(0, 3).join("; "));
}

// ---------- P5: A* fitness monotonicity + admissibility guard + boundary ----------
{
  const net = {
    places: [{ id: "p0" }, { id: "p1" }, { id: "p2" }, { id: "p3" }],
    transitions: [
      { id: "tA", label: "A", silent: false },
      { id: "tB", label: "B", silent: false },
      { id: "tC", label: "C", silent: false }
    ],
    pre: { tA: ["p0"], tB: ["p1"], tC: ["p2"] },
    post: { tA: ["p1"], tB: ["p2"], tC: ["p3"] },
    sourcePlace: "p0",
    sinkPlace: "p3"
  };
  const r0 = alignTraceAStar(net, []);
  const r1 = alignTraceAStar(net, ["A"]);
  const r2 = alignTraceAStar(net, ["A", "B"]);
  const rFull = alignTraceAStar(net, ["A", "B", "C"]);
  const rX = alignTraceAStar(net, ["A", "X", "C"]);
  check("P5 conforming trace cost 0 / fitness 1 / optimal", rFull.alignmentCost === 0 && rFull.fitness === 1 && rFull.optimal === true);
  check("P5 fitness monotone decreasing with deviation count", rFull.fitness > r2.fitness && r2.fitness > r1.fitness && r1.fitness > r0.fitness, `${rFull.fitness} ${r2.fitness} ${r1.fitness} ${r0.fitness}`);
  check("P5 swap deviation penalized", rX.alignmentCost > 0 && rX.fitness < 1);
  check("P5 inadmissible cost function refused", (() => { try { alignTraceAStar(net, ["A"], { syncCost: 10, logMoveCost: 1, modelMoveCost: 1 }); return false; } catch { return true; } })());
  try { normalizeWorkflowNet({ ...net, transitions: [{ id: "tA", label: "A", silent: false }], pre: { tA: ["p0"] }, post: { tA: ["p1"] } }); check("P5 dead-end trap net refused", false); }
  catch (e) { check("P5 dead-end trap net refused", e instanceof Error && e.message.includes("Unsound wfnet")); }
}

// ---------- P6: OCPN self-consistency (discover→sound→replay-own-log) ----------
{
  const objs = [{ id: "s1", type: "session", attributes: [], relationships: [] }];
  const mkEv = (id: string, type: string, t: number) => ({
    id, type, time: new Date(Date.UTC(2026, 11, 13, 0, 0, t)).toISOString(),
    attributes: [], relationships: [{ objectId: "s1", qualifier: "in_session" }]
  });
  const straight = { objects: objs, events: [mkEv("e1", "A", 0), mkEv("e2", "B", 1), mkEv("e3", "C", 2)] };
  const dfg1 = discoverOcDfg(straight);
  const ocpn1 = discoverOcpn(dfg1, { requiredObjectTypes: ["session"] });
  check("P6 straight-line discovered OCPN sound", ocpn1.soundness.sound === true, ocpn1.soundness.issues.join("; "));
  const rep1 = replayOcpn(ocpn1, straight);
  check("P6 straight-line replay fitness=1 soundTermination", rep1.fitness === 1 && rep1.soundTermination === true, JSON.stringify({ f: rep1.fitness, m: rep1.missing, r: rep1.remaining, u: rep1.unobservedEvents }));

  const loop = { objects: objs, events: [mkEv("f1", "A", 0), mkEv("f2", "B", 1), mkEv("f3", "A", 2), mkEv("f4", "C", 3)] };
  const dfg2 = discoverOcDfg(loop);
  check("P6 rework cycle witnessed", dfg2.reworkCycles.length >= 1);
  const ocpn2 = discoverOcpn(dfg2, { requiredObjectTypes: ["session"] });
  check("P6 loop-discovered OCPN sound (flower/loop fallback)", ocpn2.soundness.sound === true, ocpn2.soundness.issues.join("; "));
  const rep2 = replayOcpn(ocpn2, loop);
  check("P6 loop log replays fitness=1", rep2.fitness === 1 && rep2.soundTermination === true, JSON.stringify({ f: rep2.fitness, m: rep2.missing, r: rep2.remaining, u: rep2.unobservedEvents }));
}

// ---------- P7: Kingman seam (A07): sample variance + cs2 exactness ----------
{
  const st = computeSummaryStats([10, 20, 30]);
  check("P7 cs2 seam exact (mean 20, var 100, cs2 0.25)", st.meanMs === 20 && st.varianceMs2 === 100 && st.cs2 === 0.25, JSON.stringify(st));
  check("P7 empty stats zeroed", computeSummaryStats([]).count === 0 && computeSummaryStats([]).cs2 === 0);
}

// ---------- P8: ISO timestamp boundary ----------
{
  check("P8 ISO offset required", isValidIsoTimestamp("2026-01-01T00:00:00") === false);
  check("P8 shape-valid/impossible date refused", isValidIsoTimestamp("2026-13-45T99:99:99Z") === false);
  check("P8 valid fractional+offset accepted", isValidIsoTimestamp("2026-12-13T00:00:00.123+02:00") === true);
}

// ---------- P9: XML 1.0 Unique Att Spec — duplicate attributes refuse (no silent last-one-wins) ----------
{
  // Adversarial: duplicate 'name' attribute on object-type must refuse, not silently take the last value
  try {
    parseOcel2Xml('<log><object-types><object-type name="a" name="b"/></object-types><objects/><events/></log>');
    check("P9 duplicate XML attribute refused", false, "no throw");
  } catch (e) {
    check(
      "P9 duplicate XML attribute refused",
      e instanceof Error && e.message.includes("Duplicate attribute"),
      String(e)
    );
  }
  // Positive control: distinct attributes still parse (P3 round-trip covers full doc; single-node spot check here)
  const ok = parseOcel2Xml('<log><object-types><object-type name="a" /></object-types><objects/><events/></log>');
  check("P9 distinct attributes still parse", ok.objectTypes[0]?.name === "a");
}

console.log(failures === 0 ? "\nALL PROBES PASS" : `\n${failures} PROBE FAILURES`);
process.exit(failures === 0 ? 0 : 1);
