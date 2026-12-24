import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cliSettingsPath, desktopSettingsPath, legacyCliConfigPath, providerConfigPath, providerMigrationMarkerPath } from "../src/config-paths.ts";
import { ensureCliSettings, readCliSettings } from "../src/model-access.ts";
import { mergeDesktopSettings, migrateLegacyProviders, providerMigrationNeeded, providerRegistryContainsFamilyKey } from "../src/runtime-config-bridge.ts";
import { providerFixture } from "./fixtures/provider-config.ts";
import { writeNotificationSettings } from "../packages/zcode-tui/src/notifications.ts";

const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true }))); });
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "zcode-settings-"));
  homes.push(home);
  const env = { HOME: home, USERPROFILE: home };
  await mkdir(dirname(desktopSettingsPath(env)), { recursive: true });
  return { home, env };
}

test("reuses native Desktop preferences without copying them into CLI settings", async () => {
  const { env } = await fixture();
  const desktop = JSON.stringify({ localePreference: "zh-CN", memoryEnabled: false, terminalFontFamily: "desktop-only" });
  await writeFile(desktopSettingsPath(env), desktop);
  await ensureCliSettings(env);
  const input = await readCliSettings(env);
  expect(input.ui).not.toHaveProperty("locale");
  expect(mergeDesktopSettings(input, cliSettingsPath(env), env)).toMatchObject({
    ui: { locale: "zh-CN" }, memory: { use: false, write: false }, features: { memory: false }
  });
  expect(mergeDesktopSettings({ ui: { locale: "en-US" }, memory: { use: true } }, cliSettingsPath(env), env))
    .toMatchObject({ ui: { locale: "en-US" }, memory: { use: true, write: false }, features: { memory: true } });
  expect(mergeDesktopSettings({ memory: { use: true }, features: { memory: false } }, cliSettingsPath(env), env))
    .toMatchObject({ memory: { use: true, write: false }, features: { memory: false } });
  const project = { ui: { theme: "dark" } };
  expect(mergeDesktopSettings(project, "/workspace/zcode.json", env)).toBe(project);
  await writeNotificationSettings({ method: "off", condition: "always" }, env);
  expect(await readFile(desktopSettingsPath(env), "utf8")).toBe(desktop);
  expect((await readCliSettings(env)).ui).not.toHaveProperty("locale");
});

test("migrates CLI settings once and never reads the old file as a fallback", async () => {
  const { env } = await fixture();
  await mkdir(dirname(legacyCliConfigPath(env)), { recursive: true });
  const legacy = { provider: { custom: {} }, model: { main: "custom/test" }, modelCatalog: {}, ui: { theme: "dark" } };
  await writeFile(legacyCliConfigPath(env), JSON.stringify(legacy));
  expect(await ensureCliSettings(env)).toMatchObject({ created: true, migrated: true });
  expect(await readCliSettings(env)).toEqual({ ui: { theme: "dark" } });
  await writeFile(legacyCliConfigPath(env), JSON.stringify({ ui: { theme: "light" } }));
  expect(await readCliSettings(env)).toEqual({ ui: { theme: "dark" } });
  await writeFile(cliSettingsPath(env), "invalid-new-settings");
  await expect(readCliSettings(env)).rejects.toThrow("Unable to read");
  expect(await readFile(cliSettingsPath(env), "utf8")).toBe("invalid-new-settings");
  await rm(cliSettingsPath(env));
  expect((await readCliSettings(env)).ui).toMatchObject({ theme: "auto" });
});

test("uses Desktop's data directory and honors an explicit provider file", async () => {
  const { home, env } = await fixture();
  const data = join(home, "desktop-data");
  await writeFile(desktopSettingsPath(env), JSON.stringify({ dataBaseDir: data }));
  expect(providerConfigPath(env)).toBe(join(data, ".zcode/v2/provider_config.json"));
  expect(providerConfigPath({ ...env, ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: "/custom/providers.json" })).toBe("/custom/providers.json");
  await writeFile(desktopSettingsPath(env), "invalid-desktop-settings");
  expect(() => providerConfigPath(env)).toThrow("Unable to read Desktop setting.json");
});

test("detects family-keyed provider rules in the parsed registry config", () => {
  const registry = { schemaVersion: 1, config: { providerConfigRules: { providerRules: [
    { providerId: "account:zai:x", config: {} }, { providerId: "zai", config: {} }
  ] } } };
  expect(providerRegistryContainsFamilyKey(registry, "zai")).toBe(true);
  expect(providerRegistryContainsFamilyKey(registry, "anthropic")).toBe(false);
  expect(providerRegistryContainsFamilyKey({ config: { providerConfigRules: { providerRules: [{ providerId: "account:zai:x" }] } } }, "zai")).toBe(false);
  expect(providerRegistryContainsFamilyKey(providerFixture({ providerId: "zai" }), "zai")).toBe(true);
  expect(providerRegistryContainsFamilyKey(providerFixture(), "zai")).toBe(false);
  expect(providerRegistryContainsFamilyKey({}, "zai")).toBe(false);
  expect(providerRegistryContainsFamilyKey(undefined, "zai")).toBe(false);
});

// Fail-closed boundary pins for the legacy provider migration (A13 audit, 0xDEC25):
// the marker is the idempotence gate, so every refusal path must leave it absent.
// Copy-on-write: the ProviderMap interface hands back a new map from setRule, so
// this stub must never push into the same array `rules()` serves — the bridge
// iterates `rules()` results, and a live array turned one A13 wave into a
// synchronous hang (witnessed exit=124, falsified 2026-12-14).
function mapProviders(rules: { providerId: string; config: unknown }[] = []) {
  const map: any = {
    has: (id: string) => rules.some(r => r.providerId === id),
    rules: () => rules,
    setRule: (rule: { providerId: string; config: unknown }) => mapProviders([...rules, rule])
  };
  return map;
}
// ModelRules parity: setExact is chainable by interface (`setExact(...): ModelRules`);
// a void-returning stub crashed the second candidate's model merge
// (`models.getExactRule of undefined`) once the provider hang was fixed.
function mapModels() {
  const models: any = {
    rules: () => [],
    getExactRule: () => undefined,
    setExact: () => models
  };
  return models;
}
function stubRepository(log: string[], recoverOnRead = false) {
  class Repository {
    onRecovery: (event: unknown) => void;
    constructor(_: { onRecovery: (event: unknown) => void }) { this.onRecovery = _.onRecovery; }
    async read() {
      log.push("read");
      if (recoverOnRead) this.onRecovery({ type: "corrupt" });
      return { providers: mapProviders(), models: mapModels() };
    }
    async update(change: (value: unknown) => unknown) {
      log.push("update");
      return change({ providers: mapProviders(), models: mapModels() });
    }
    dispose() { log.push("dispose"); }
  }
  return Repository;
}
// Matches migrateLegacyProviders' declared importLegacy contract
// (`{ input: unknown } => Snapshot`): the stub narrows internally and fails
// loudly on a shape it does not recognize instead of typing the parameter
// more narrowly than the contract (TS2322 under strictFunctionTypes).
function stubImportLegacy({ input }: { input: unknown }) {
  const provider = (input as { provider?: Record<string, unknown> }).provider;
  const id = provider === undefined ? undefined : Object.keys(provider)[0];
  if (!provider || !id) {
    throw new TypeError(`stubImportLegacy: expected { provider: { <id>: spec } }, got ${JSON.stringify(input)}`);
  }
  const family = `legacy-${id}`;
  // Use the map setRule returns: under immutable semantics a discarded return
  // value silently leaves the candidate with zero rules (witnessed: the update
  // gate saw nothing to import, marker.imported === []).
  const providers = mapProviders().setRule({ providerId: family, config: { baseUrl: "https://example.invalid" } });
  const models: any = {
    rules: () => [{ providerId: family, modelId: "m1", config: {} }],
    getExactRule: () => undefined,
    setExact: () => models
  };
  return { providers, models };
}

test("migrates legacy providers fail-closed: classification, marker idempotence, recovery refuse", async () => {
  const { env } = await fixture();
  await mkdir(dirname(legacyCliConfigPath(env)), { recursive: true });
  await writeFile(legacyCliConfigPath(env), JSON.stringify({ provider: {
    "account:zai:x": { options: { apiKey: "k1" } },
    "builtin:zai": { options: { apiKey: "k2" } },
    "builtin:other": { options: { apiKey: "k3" } },
    "managed-src": { source: "managed", options: { apiKey: "k4" } },
    "good-custom": { source: "custom", enabled: false, options: { apiKey: "k5" } }
  } }));
  const log: string[] = [];
  await migrateLegacyProviders({ Repository: stubRepository(log) as never, importLegacy: stubImportLegacy, env });
  const marker = JSON.parse(await readFile(providerMigrationMarkerPath(env), "utf8")) as { imported: string[]; skipped: string[] };
  expect(marker.imported).toEqual(["legacy-builtin:zai", "legacy-good-custom"]);
  expect(marker.skipped).toEqual(["account:zai:x", "builtin:other", "managed-src"]);
  expect(log).toEqual(["read", "update", "dispose"]);
  // Marker is the idempotence gate: a second run is a no-op early return.
  expect(providerMigrationNeeded(env)).toBe(false);

  // Recovery on read refuses: registry and marker stay untouched, dispose still runs.
  await rm(providerMigrationMarkerPath(env));
  const recoveryLog: string[] = [];
  await expect(migrateLegacyProviders({ Repository: stubRepository(recoveryLog, true) as never, importLegacy: stubImportLegacy, env }))
    .rejects.toThrow("needs recovery");
  expect(recoveryLog).toEqual(["read", "dispose"]);
  expect(existsSync(providerMigrationMarkerPath(env))).toBe(false);
});

test("legacy provider migration refuses without a marker when the legacy file is unreadable", async () => {
  const { env } = await fixture();
  await mkdir(dirname(legacyCliConfigPath(env)), { recursive: true });
  await writeFile(legacyCliConfigPath(env), "not-json{");
  await expect(migrateLegacyProviders({ Repository: stubRepository([]) as never, importLegacy: stubImportLegacy, env }))
    .rejects.toThrow("could not be read");
  expect(existsSync(providerMigrationMarkerPath(env))).toBe(false);
});

// Pre-flight no-op branch (A13 audit 0xDEC25): with zero importable candidates
// the migration records the completed no-op WITHOUT opening the shared provider
// config — otherwise a registry that reports recovery on read would re-trip on
// every start. Witnesses that branch: repository never constructed, marker present.
test("migration with zero importable providers records the no-op without opening the registry", async () => {
  const { env } = await fixture();
  await mkdir(dirname(legacyCliConfigPath(env)), { recursive: true });
  await writeFile(legacyCliConfigPath(env), JSON.stringify({ provider: {
    "account:zai:x": { options: { apiKey: "k1" } },
    "builtin:other": { options: { apiKey: "k3" } },
    "enc-keyed": { source: "custom", options: { apiKey: "enc:c2VjcmV0" } }
  } }));
  const log: string[] = [];
  await migrateLegacyProviders({ Repository: stubRepository(log) as never, importLegacy: stubImportLegacy, env });
  const marker = JSON.parse(await readFile(providerMigrationMarkerPath(env), "utf8")) as { imported: string[]; skipped: string[] };
  expect(marker.imported).toEqual([]);
  expect(marker.skipped).toEqual(["account:zai:x", "builtin:other", "enc-keyed"]);
  // Repository never opened for a no-op migration: the pre-flight short-circuit fired.
  expect(log).toEqual([]);
  // Marker is the idempotence gate: absent marker would rerun, present marker ends it.
  expect(providerMigrationNeeded(env)).toBe(false);
});
