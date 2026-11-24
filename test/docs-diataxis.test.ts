import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const DOCS_README = join(ROOT, "docs", "README.md");

describe("Diátaxis documentation integrity", () => {
  test("docs/README.md exists and every relative markdown link resolves on disk", () => {
    expect(existsSync(DOCS_README)).toBe(true);
    const content = readFileSync(DOCS_README, "utf8");
    const links = [...content.matchAll(/\]\(([^)#]+)\)/g)]
      .map((m) => m[1]!)
      .filter((href) => !href.startsWith("http://") && !href.startsWith("https://"));

    expect(links.length).toBeGreaterThanOrEqual(12);
    for (const rel of links) {
      const target = resolve(dirname(DOCS_README), rel);
      expect(existsSync(target)).toBe(true);
    }
  });

  test("all four Diátaxis quadrants are present", () => {
    for (const q of ["tutorials", "how-to", "reference", "explanation"]) {
      expect(existsSync(join(ROOT, "docs", q))).toBe(true);
    }
  });

  test("every zcode foundry --flag documented in docs/reference/cli.md exists in src/foundry-cli.ts", () => {
    const cliDoc = readFileSync(join(ROOT, "docs", "reference", "cli.md"), "utf8");
    const foundrySrc = readFileSync(join(ROOT, "src", "foundry-cli.ts"), "utf8");
    const foundrySection = cliDoc.split("## Headless Claude Code Parity Flags")[0] ?? cliDoc;
    const flags = [...new Set([...foundrySection.matchAll(/`(--[a-z-]+)(?:\s+<[^>]+>)?`/g)].map((m) => m[1]!))];

    expect(flags.length).toBeGreaterThanOrEqual(10);
    for (const flag of flags) {
      expect(foundrySrc.includes(`"${flag}"`)).toBe(true);
    }
  });
});
