import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import type { InfinibotConfig } from "../../config/config.js";
import { loadPluginManifest } from "../../plugins/manifest.js";
import type { ExistingPlugin } from "../../plugins/packages/install.js";
import {
  startMockRegistry,
  type MockPlugin,
  type MockRegistry,
} from "../../plugins/packages/mock-registry.js";
import { fixturePackageFiles, fixturePackageZip } from "../../plugins/packages/package-fixtures.js";
import { resolvePackagePaths, type PackagePaths } from "../../plugins/packages/store.js";
import {
  effectiveAutoUpdate,
  setAutoUpdateInConfig,
  type InstalledPluginRef,
} from "../../plugins/packages/updates.js";
import { sha256OfBuffer } from "../../plugins/packages/zip-read.js";
import { resolveLatestForEnable } from "./plugins-packages.js";

const temps: string[] = [];
const servers: MockRegistry[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});
afterAll(() => {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
});

const HOST = "2026.11.7";
const NO_ENV = {} as NodeJS.ProcessEnv;

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-enable-latest-"));
  temps.push(dir);
  return dir;
}

/** A plugin that ships with InfiniBot at `version` (the copy enable used to load as-is). */
function bundledCopy(root: string, version: string): ExistingPlugin {
  const dir = path.join(root, "bundled", "demo-plugin");
  for (const [rel, body] of Object.entries(
    fixturePackageFiles({ version, publisher: "infinibot" }),
  )) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return { origin: "bundled", version, rootDir: dir };
}

function setup(bundledVersion = "2026.9.28") {
  const root = tmp();
  const paths: PackagePaths = resolvePackagePaths(path.join(root, "state"));
  const bundled = bundledCopy(root, bundledVersion);
  const resolveExisting = (id: string): ExistingPlugin[] => {
    const dir = path.join(paths.extensionsDir, id);
    const m = fs.existsSync(dir) ? loadPluginManifest(dir) : null;
    return [
      ...(m?.ok ? [{ origin: "global" as const, version: m.manifest.version, rootDir: dir }] : []),
      ...(id === "demo-plugin" ? [bundled] : []),
    ];
  };
  const ref: InstalledPluginRef = {
    id: "demo-plugin",
    version: bundledVersion,
    origin: "bundled",
    publisher: "infinibot",
  };
  return { root, paths, resolveExisting, ref };
}

async function registry(plugins: MockPlugin[]) {
  const server = await startMockRegistry(plugins);
  servers.push(server);
  return server;
}

describe("turning a plugin on loads the newest version (resolveLatestForEnable)", () => {
  it("installs the registry's newer version (sha256 verified) over an older bundled copy", async () => {
    const { paths, resolveExisting, ref } = setup("2026.9.28");
    const zip = await fixturePackageZip({ version: "2026.11.7", publisher: "infinibot" });
    const server = await registry([{ releases: [{ zip }], firstParty: true }]);
    const config: InfinibotConfig = { plugins: { registryUrl: server.url } };
    const out = await resolveLatestForEnable("demo-plugin", config, {
      refs: [ref],
      ctx: { env: NO_ENV, hostVersion: HOST, paths, resolveExisting },
    });
    expect(out.kind).toBe("installed");
    if (out.kind !== "installed") return;
    expect(out).toMatchObject({ from: "2026.9.28", version: "2026.11.7" });
    expect(out.sha256).toBe(sha256OfBuffer(zip));
    expect(out.config.plugins?.installs?.["demo-plugin"]).toMatchObject({
      version: "2026.11.7",
      sha256: sha256OfBuffer(zip),
      overridesBundled: true,
    });
    // The files on disk (what loads after the restart) are the new version.
    expect(loadPluginManifest(path.join(paths.extensionsDir, "demo-plugin"))).toMatchObject({
      ok: true,
      manifest: { version: "2026.11.7" },
    });
  });

  it("refuses a package whose bytes don't match the registry's sha256, and keeps the bundled copy", async () => {
    const { paths, resolveExisting, ref } = setup("2026.9.28");
    const zip = await fixturePackageZip({ version: "2026.11.7", publisher: "infinibot" });
    const server = await registry([
      { releases: [{ zip, sha256Override: "0".repeat(64) }], firstParty: true },
    ]);
    const out = await resolveLatestForEnable(
      "demo-plugin",
      { plugins: { registryUrl: server.url } },
      { refs: [ref], ctx: { env: NO_ENV, hostVersion: HOST, paths, resolveExisting } },
    );
    expect(out.kind).toBe("kept");
    expect(fs.existsSync(path.join(paths.extensionsDir, "demo-plugin"))).toBe(false);
  });

  it("offline: turns on the bundled copy and says so", async () => {
    const { paths, resolveExisting, ref } = setup("2026.9.28");
    const out = await resolveLatestForEnable(
      "demo-plugin",
      // Nothing listens here.
      { plugins: { registryUrl: "http://127.0.0.1:9" } },
      { refs: [ref], ctx: { env: NO_ENV, hostVersion: HOST, paths, resolveExisting } },
    );
    expect(out.kind).toBe("offline");
    if (out.kind !== "offline") return;
    expect(out.note).toMatch(/Turned on the bundled 2026\.9\.28/);
    expect(out.note).toMatch(/Update from the Plugins page when you're online/);
  });

  it("does nothing when the bundled copy is already the newest", async () => {
    const { paths, resolveExisting, ref } = setup("2026.11.7");
    const zip = await fixturePackageZip({ version: "2026.10.1", publisher: "infinibot" });
    const server = await registry([{ releases: [{ zip }], firstParty: true }]);
    const out = await resolveLatestForEnable(
      "demo-plugin",
      { plugins: { registryUrl: server.url } },
      { refs: [ref], ctx: { env: NO_ENV, hostVersion: HOST, paths, resolveExisting } },
    );
    expect(out).toEqual({ kind: "current", version: "2026.11.7" });
  });

  it("never replaces a bundled plugin from a registry entry that isn't first-party", async () => {
    const { paths, resolveExisting, ref } = setup("2026.9.28");
    const zip = await fixturePackageZip({ version: "2026.11.7", publisher: "infinibot" });
    const server = await registry([{ releases: [{ zip }], firstParty: false }]);
    const out = await resolveLatestForEnable(
      "demo-plugin",
      { plugins: { registryUrl: server.url } },
      { refs: [ref], ctx: { env: NO_ENV, hostVersion: HOST, paths, resolveExisting } },
    );
    expect(out.kind).toBe("kept");
    expect(fs.existsSync(path.join(paths.extensionsDir, "demo-plugin"))).toBe(false);
  });

  it("paid plugin without an unlock: keeps the copy on disk with a clear next step", async () => {
    const { paths, resolveExisting, ref } = setup("2026.9.28");
    const zip = await fixturePackageZip({ version: "2026.11.7", publisher: "infinibot" });
    const server = await registry([
      {
        releases: [{ zip }],
        firstParty: true,
        pricing: { model: "paid", priceCents: 4900 },
        tokens: ["ok"],
      },
    ]);
    const out = await resolveLatestForEnable(
      "demo-plugin",
      { plugins: { registryUrl: server.url } },
      {
        refs: [ref],
        ctx: { env: NO_ENV, hostVersion: HOST, paths, resolveExisting, entitlement: () => null },
      },
    );
    expect(out.kind).toBe("kept");
    if (out.kind !== "kept") return;
    expect(out.latestVersion).toBe("2026.11.7");
    expect(out.note).toMatch(/KinglyVault/);
  });

  it("asks for a review when the newest version wants new permissions (nothing installed)", async () => {
    const { paths, resolveExisting, ref } = setup("2026.9.28");
    const zip = await fixturePackageZip({
      version: "2026.11.7",
      publisher: "infinibot",
      permissions: { exec: true },
    });
    const server = await registry([{ releases: [{ zip }], firstParty: true }]);
    const out = await resolveLatestForEnable(
      "demo-plugin",
      { plugins: { registryUrl: server.url } },
      { refs: [ref], ctx: { env: NO_ENV, hostVersion: HOST, paths, resolveExisting } },
    );
    expect(out.kind).toBe("review");
    expect(fs.existsSync(path.join(paths.extensionsDir, "demo-plugin"))).toBe(false);
  });
});

describe("Keep all plugins up to date", () => {
  it("covers free plugins by default; paid ones only when the owner said yes", () => {
    const none: InfinibotConfig = {};
    expect(effectiveAutoUpdate(none, "x", false)).toBe(true);
    expect(effectiveAutoUpdate(none, "x", true)).toBe(false);
    const off: InfinibotConfig = { plugins: { updates: { autoAll: false } } };
    expect(effectiveAutoUpdate(off, "x", false)).toBe(false);
    // A plugin's own switch wins either way.
    expect(effectiveAutoUpdate(setAutoUpdateInConfig(off, "x", true), "x", true)).toBe(true);
    expect(effectiveAutoUpdate(setAutoUpdateInConfig(none, "x", false), "x", false)).toBe(false);
    // null = follow "Keep all" again.
    const back = setAutoUpdateInConfig(setAutoUpdateInConfig(none, "x", false), "x", null);
    expect(back.plugins?.entries?.x).toBeUndefined();
    expect(effectiveAutoUpdate(back, "x", false)).toBe(true);
  });
});
