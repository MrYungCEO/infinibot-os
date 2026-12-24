import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { assertOfficialUrl, cliAssetSuffix, installSolidcraft, parseSha256Sums, pickCliAsset, type Release } from "./install.js";
import { compareVersions, locateSolidcraft } from "./locate.js";
import { mcpArgs } from "./mcp-client.js";
import { formatsOf } from "./rpc.js";
import { changedGeometry, normalizeCommands, SolidcraftService, type ProjectLinker } from "./service.js";
import { DesignStore, isSafeDesignFile, summarizeMeasure } from "./store.js";
import { readSolidcraftConfig } from "./types.js";

const tmpRoots: string[] = [];
function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpRoots.push(d);
  return d;
}
afterAll(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

const DL = "https://github.com/tangency-labs/solidcraft/releases/download/v0.55.0/";
const release: Release = {
  tag_name: "v0.55.0",
  prerelease: false,
  assets: [
    { name: "solidcraft-0.55.0-linux-x86_64.tar.gz", browser_download_url: `${DL}solidcraft-0.55.0-linux-x86_64.tar.gz`, size: 10 },
    { name: "solidcraft-cli-0.55.0-linux-x86_64.tar.gz", browser_download_url: `${DL}solidcraft-cli-0.55.0-linux-x86_64.tar.gz`, size: 10 },
    { name: "solidcraft-cli-0.55.0-windows-x64.zip", browser_download_url: `${DL}solidcraft-cli-0.55.0-windows-x64.zip`, size: 10 },
    { name: "solidcraft-cli-0.55.0-macos-universal.zip", browser_download_url: `${DL}solidcraft-cli-0.55.0-macos-universal.zip`, size: 10 },
    { name: "SHA256SUMS.txt", browser_download_url: `${DL}SHA256SUMS.txt`, size: 10 },
  ],
};

describe("installer", () => {
  it("picks the CLI archive (not the desktop app) per platform", () => {
    expect(pickCliAsset(release, "linux", "x64").asset.name).toBe("solidcraft-cli-0.55.0-linux-x86_64.tar.gz");
    expect(pickCliAsset(release, "win32", "x64").asset.name).toBe("solidcraft-cli-0.55.0-windows-x64.zip");
    expect(pickCliAsset(release, "darwin", "arm64").asset.name).toBe("solidcraft-cli-0.55.0-macos-universal.zip");
    expect(cliAssetSuffix("aix" as NodeJS.Platform, "ppc64")).toBeNull();
    expect(() => pickCliAsset(release, "linux", "arm64")).toThrow(/no solidcraft-cli asset/);
  });
  it("refuses releases without checksums and non-official URLs", () => {
    expect(() => pickCliAsset({ ...release, assets: release.assets.filter((a) => a.name !== "SHA256SUMS.txt") }, "linux", "x64")).toThrow(/SHA256SUMS/);
    expect(() => assertOfficialUrl("https://evil.example/solidcraft-cli.tar.gz")).toThrow(/official/);
    expect(() => assertOfficialUrl("https://github.com/someone/solidcraft/releases/download/v1/x.tar.gz")).toThrow(/official/);
    expect(() => assertOfficialUrl(`${DL}../../x`)).toThrow();
    expect(() => assertOfficialUrl(`${DL}SHA256SUMS.txt`)).not.toThrow();
  });
  it("parses SHA256SUMS lines", () => {
    const h = "a".repeat(64);
    const m = parseSha256Sums(`${h}  solidcraft-cli-0.55.0-linux-x86_64.tar.gz\n${"b".repeat(64)} *other.zip\njunk`);
    expect(m.get("solidcraft-cli-0.55.0-linux-x86_64.tar.gz")).toBe(h);
    expect(m.get("other.zip")).toBe("b".repeat(64));
    expect(m.size).toBe(2);
  });
  it("deletes the download and refuses to install on a checksum mismatch", async () => {
    if (cliAssetSuffix() === null) return;
    const root = tmp("sc-inst-");
    const suffix = cliAssetSuffix()!;
    const assetName = `solidcraft-cli-0.55.0-${suffix}`;
    const rel: Release = { tag_name: "v0.55.0", prerelease: false, assets: [
      { name: assetName, browser_download_url: `${DL}${assetName}`, size: 5 },
      { name: "SHA256SUMS.txt", browser_download_url: `${DL}SHA256SUMS.txt`, size: 5 },
    ] };
    const body = Buffer.from("not the real archive");
    const fakeFetch = (async (url: string) => {
      if (String(url).includes("api.github.com")) return new Response(JSON.stringify(rel), { status: 200 });
      if (String(url).endsWith("SHA256SUMS.txt")) return new Response(`${"0".repeat(64)}  ${assetName}\n`, { status: 200 });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    await expect(installSolidcraft({ tag: "v0.55.0", fetchImpl: fakeFetch, root })).rejects.toThrow(/Checksum mismatch/);
    expect(fs.readdirSync(root).filter((n) => !n.startsWith("."))).toEqual([]);
    expect(createHash("sha256").update(body).digest("hex")).not.toBe("0".repeat(64));
  });
});

describe("locate", () => {
  it("reports an honest error when nothing is installed", async () => {
    const loc = await locateSolidcraft("/nonexistent/solidcraft-cli", { PATH: "/nonexistent-bin" } as NodeJS.ProcessEnv);
    if (loc.found) return; // a plugin install exists on this machine; covered by the integration test
    expect(loc.error).toMatch(/not found|not installed/);
    expect(loc.searched).toContain("/nonexistent/solidcraft-cli");
  });
  it("compares versions", () => {
    expect(compareVersions("0.55.0", "0.55.0")).toBe(0);
    expect(compareVersions("0.56.0-nightly.1", "0.55.0")).toBe(1);
    expect(compareVersions("0.9.9", "0.55.0")).toBe(-1);
  });
});

describe("guards", () => {
  it("always starts MCP headless and restricted to the allowed folders", () => {
    const a = mcpArgs({ allowPaths: ["/d/x"], inFile: "/d/x/design.sc" });
    expect(a.slice(0, 4)).toEqual(["mcp", "--headless", "--compact", "--require-allow-path"]);
    expect(a).toContain("--allow-path");
    expect(a).not.toContain("--allow-any-path");
  });
  it("refuses file/app commands in builds and normalizes shapes", () => {
    expect(() => normalizeCommands([{ command: "file.export", params: { path: "/etc/x" } }])).toThrow(/not allowed/);
    expect(() => normalizeCommands([{ command: "app.quit" }])).toThrow(/not allowed/);
    expect(() => normalizeCommands([])).toThrow(/non-empty/);
    expect(normalizeCommands(JSON.stringify({ commands: [{ command: "solid.box", params: { length: 1 } }] }))).toEqual([{ command: "solid.box", params: { length: 1 } }]);
  });
  it("only serves known design files", () => {
    expect(isSafeDesignFile("live/r12.glb")).toBe(true);
    expect(isSafeDesignFile("v3/model.step")).toBe(true);
    expect(isSafeDesignFile("v3/preview.png")).toBe(true);
    for (const bad of ["../x", "live/../../etc/passwd", "design.json", "v1/model.exe", "/abs"]) expect(isSafeDesignFile(bad)).toBe(false);
    const store = new DesignStore(tmp("sc-store-"));
    expect(() => store.file("../etc", "design.sc")).toThrow(/invalid design id/);
  });
  it("detects geometry changes for live frames", () => {
    expect(changedGeometry({ created_bodies: ["Body1"] }, "x.y")).toBe(true);
    expect(changedGeometry({ created_bodies: [], changed_bodies: [] }, "sketch.line")).toBe(false);
    expect(changedGeometry({}, "solid.fillet")).toBe(true);
  });
  it("reads config and formats", () => {
    expect(readSolidcraftConfig({ idleSeconds: 5, liveQuality: "x" })).toMatchObject({ idleSeconds: 600, liveQuality: "standard", liveFrames: true });
    expect(formatsOf("step, .stl")).toEqual(["step", "stl"]);
    expect(() => formatsOf(["dwg"])).toThrow(/unknown format/);
  });
  it("summarizes measure output", () => {
    const m = summarizeMeasure({ bodies: [{ name: "Body1", volume_mm3: 14261.946710584652, faces: 8, closed: true }], body_count: 1, total: { volume_mm3: 14261.946710584652 } });
    expect(m).toMatchObject({ body_count: 1, total_volume_mm3: 14261.947 });
  });
});

// ── real SolidCraft MCP session (skipped when the CLI is not installed) ──
const located = await locateSolidcraft("");
describe.skipIf(!located.found)("real SolidCraft MCP session", () => {
  it("creates a part, streams frames, versions it and attaches to a project", async () => {
    const root = tmp("sc-designs-");
    const events: Array<{ e: string; p: Record<string, unknown> }> = [];
    const attached: Array<{ projectId: string; name: string; path: string }> = [];
    const linker: ProjectLinker = {
      find: async (k) => (k === "Test Project" || k === "p-1" ? { id: "p-1", name: "Test Project" } : null),
      attach: async (projectId, f) => {
        attached.push({ projectId, name: f.name, path: f.path });
        return `att-${attached.length}`;
      },
    };
    const svc = new SolidcraftService(new DesignStore(root), readSolidcraftConfig({}), (e, p) => events.push({ e, p: p as Record<string, unknown> }), linker);
    try {
      const d = await svc.create({ name: "Test Bracket", project: "Test Project" });
      expect(d.projectId).toBe("p-1");
      const r = await svc.build(d.id, [
        { command: "solid.box", params: { length: 40, width: 30, height: 10, center: [0, 0, 5], name: "Base" } },
        { command: "solid.cylinder", params: { diameter: 12, height: 20, base: [0, 0, 10], operation: "join", name: "Boss" } },
        { command: "solid.hole", params: { position: [0, 0, 30], diameter: 5, name: "Bore" } },
      ]);
      expect(r.ok).toBe(true);
      const frames = events.filter((x) => x.e === "solidcraft.frame");
      expect(frames.length).toBeGreaterThanOrEqual(4); // 3 steps + final
      expect(frames.at(-1)?.p.done).toBe(true);
      const vol = (r.measure as { total_volume_mm3: number }).total_volume_mm3;
      // 40*30*10 + pi*6^2*20 - pi*2.5^2*30 (through bore over the full 30 mm height)
      const expected = 12000 + Math.PI * 36 * 20 - Math.PI * 6.25 * 30;
      expect(Math.abs(vol - expected) / expected).toBeLessThan(0.001);
      const design = svc.store.get(d.id);
      expect(fs.existsSync(path.join(root, d.id, design.liveFile!))).toBe(true);
      expect(fs.existsSync(path.join(root, d.id, "design.sc"))).toBe(true);

      const v = await svc.snapshot(d.id, "first cut", ["glb", "step"]);
      expect(v.n).toBe(1);
      expect(v.files.map((f) => f.format).sort()).toEqual(expect.arrayContaining(["glb", "sc", "step"]));
      expect(attached.map((a) => a.name)).toEqual(expect.arrayContaining(["Test Bracket v1.step", "Test Bracket v1.glb"]));
      expect(attached.every((a) => a.projectId === "p-1" && a.path.startsWith(root))).toBe(true);

      // A failing step keeps earlier steps and says which one failed.
      const bad = await svc.build(d.id, [
        { command: "solid.box", params: { length: 5, width: 5, height: 5, center: [30, 0, 2.5], name: "Tab" } },
        { command: "solid.fillet", params: { edges: [[500, 500, 500]], radius: 1 } },
      ]);
      expect(bad.ok).toBe(false);
      expect((bad.failed as { step: number }).step).toBe(2);
      // Agents cannot write outside the design folder through `command`.
      await expect(svc.command(d.id, "export", { path: "/tmp/escape.glb" })).rejects.toThrow(/not available/);
      const esc = await svc.command(d.id, "call_command", { command: "file.export", params: { path: "/tmp/escape.glb" } }).catch((e: Error) => e.message);
      expect(String(esc)).toMatch(/not allowed/);

      // A fresh service (gateway restart) reopens the saved design.
      await svc.stopAll();
      const svc2 = new SolidcraftService(new DesignStore(root), readSolidcraftConfig({}), () => {}, linker);
      const insp = await svc2.inspect(d.id);
      expect((insp.measure as { body_count: number }).body_count).toBeGreaterThanOrEqual(1);
      await svc2.stopAll();
    } finally {
      await svc.stopAll();
    }
  }, 180_000);

  it("doctor passes every check", async () => {
    const svc = new SolidcraftService(new DesignStore(tmp("sc-doc-")), readSolidcraftConfig({}), () => {}, null);
    const doc = await svc.doctor();
    expect(doc.checks.filter((c) => !c.ok)).toEqual([]);
    expect(doc.checks.map((c) => c.id)).toEqual(expect.arrayContaining(["binary", "version", "mcp", "kernel", "glb-export", "path-restriction"]));
  }, 120_000);
});
