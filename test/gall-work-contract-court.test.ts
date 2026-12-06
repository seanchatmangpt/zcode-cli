import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "scripts", "contract-court.ts");

function runCourt(env: Record<string, string | undefined>) {
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, ...env })) {
    if (typeof v === "string") merged[k] = v;
  }
  return spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env: merged });
}

describe("gall-work contract court", () => {
  test("real court run: 0 identical, 1 drift, 3 loud skip (fatal only with CONTRACT_COURT_REQUIRE=1)", () => {
    const r = runCourt({});
    const out = `${r.stdout}${r.stderr}`;
    if (r.status === 3) {
      console.log(`LOUD_SKIP: gall-work contract court skipped (${out.trim()})`);
      expect(out).toContain("LOUD_SKIP");
      expect(process.env.CONTRACT_COURT_REQUIRE).not.toBe("1");
      return;
    }
    if (r.status === 1) expect(out).toContain("CONTRACT_DRIFT");
    expect(r.status).toBe(0);
  });

  test("XAAS_ROOT pointing at a nonexistent dir is a loud skip, never a pass", () => {
    const r = runCourt({ XAAS_ROOT: "/nonexistent/xaas-root-for-court" });
    expect(r.status).toBe(3);
    expect(r.stdout).toContain("LOUD_SKIP");
  });

  test("XAAS_ROOT unset is a loud skip", () => {
    const r = runCourt({ XAAS_ROOT: "" });
    expect(r.status).toBe(3);
    expect(r.stdout).toContain("LOUD_SKIP");
  });
});
