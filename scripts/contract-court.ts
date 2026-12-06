#!/usr/bin/env bun
/**
 * gall-work contract court: the vendored fixture must be byte-identical to the
 * xaas-owned contract at $XAAS_ROOT/priv/zcode_plugin/gall-work.contract.json.
 *
 * Exit codes: 0 identical, 1 drift (CONTRACT_DRIFT), 3 LOUD_SKIP (XAAS_ROOT unset/absent).
 * A skip is never a pass: the caller decides whether 3 is fatal.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

function main(): number {
  const root = process.env.XAAS_ROOT?.trim();
  if (!root) {
    console.log("LOUD_SKIP: XAAS_ROOT unset; gall-work contract not compared");
    return 3;
  }
  const upstream = join(root, "priv", "zcode_plugin", "gall-work.contract.json");
  if (!existsSync(upstream)) {
    console.log(`LOUD_SKIP: ${upstream} absent; gall-work contract not compared`);
    return 3;
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const fixture = join(here, "..", "test", "fixtures", "gall-work.contract.json");
  if (!existsSync(fixture)) {
    console.log(`CONTRACT_DRIFT: vendored fixture missing at ${fixture}`);
    return 1;
  }
  const a = readFileSync(fixture);
  const b = readFileSync(upstream);
  if (a.equals(b)) {
    console.log(`CONTRACT_OK sha256=${sha256(a)}`);
    return 0;
  }
  console.log(
    `CONTRACT_DRIFT: fixture sha256=${sha256(a)} (${a.length} bytes) != xaas sha256=${sha256(b)} (${b.length} bytes)`
  );
  return 1;
}

process.exit(main());
