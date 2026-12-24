import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import shipped from "./catalog.json" with { type: "json" };
import { validateCatalog, type Catalog } from "./catalog.js";
import { downloadVerified, resolveRemote, sha256File } from "./download.js";
import { binFor, detectEngines, pickAsset, type ReleaseAsset } from "./engines.js";
import { parseDxgi, parseNvidiaSmi, vramClassOf } from "./hardware.js";
import { candidatesFor, fitOf, pickBest, publishedFor } from "./picks.js";
import { autoConfigure } from "./setup.js";
import { dropInBody, unitEnvFor } from "./unit-settings.js";
import { BUILTIN_PRESETS } from "./presets.js";

const catalog = validateCatalog(shipped);
const clone = (): Catalog => JSON.parse(JSON.stringify(shipped));

describe("catalog schema", () => {
  it("ships a valid catalog with Qwen first and both variants", () => {
    expect(catalog.models[0].id).toBe("qwen4-35b-a3b");
    expect(catalog.models.some((m) => m.variant === "uncensored")).toBe(true);
    for (const m of catalog.models)
      for (const p of m.published) expect(catalog.sources[p.source].url).toMatch(/^https:\/\//);
  });
  it("rejects an uncensored model without a warning", () => {
    const c = clone();
    delete c.models.find((m) => m.variant === "uncensored")!.warning;
    expect(() => validateCatalog(c)).toThrow(/warning/);
  });
  it("rejects a published number without a known source", () => {
    const c = clone();
    c.models[0].published[0].source = "made-up";
    expect(() => validateCatalog(c)).toThrow(/unknown source/);
  });
  it("rejects path traversal and non-gguf files", () => {
    const c = clone();
    c.models[0].quants[0].files[0].path = "../evil.py";
    expect(() => validateCatalog(c)).toThrow(/bad file/);
  });
  it("requires a reason for every unsupported engine", () => {
    const c = clone();
    delete c.models[1].engines.strata.reason;
    expect(() => validateCatalog(c)).toThrow(/without a reason/);
  });
  it("documents that Strata can't run the DeAlignAI uncensored Qwen4", () => {
    const m = catalog.models.find((x) => x.id === "qwen4-35b-a3b-uncensored")!;
    expect(m.engines.strata.supported).toBe(false);
    expect(m.engines.strata.reason).toMatch(/Strata/);
  });
});

describe("hardware", () => {
  it("parses nvidia-smi and snaps card classes", () => {
    const g = parseNvidiaSmi("NVIDIA GeForce RTX 5090, 32607, 26000\n");
    expect(g[0]).toMatchObject({
      name: "NVIDIA GeForce RTX 5090",
      vramMb: 32607,
      vendor: "nvidia",
    });
    expect(vramClassOf(32607)).toBe(32);
    expect(vramClassOf(24564)).toBe(24);
    expect(vramClassOf(16376)).toBe(16);
    expect(vramClassOf(12288)).toBe(12);
    expect(vramClassOf(8188)).toBe(8);
    expect(vramClassOf(10240)).toBe(8);
    expect(vramClassOf(4096)).toBe(0);
  });
  it("parses DXGI adapter memory from PowerShell JSON", () => {
    const g = parseDxgi('[{"Name":"AMD Radeon RX 7900 XTX","Bytes":25753026560}]');
    expect(g[0]).toMatchObject({ vendor: "amd", vramMb: 24560, source: "dxgi" });
    expect(parseDxgi("not json")).toEqual([]);
  });
});

describe("GPU to picks", () => {
  const card = (gbs: number) => ({ vramMb: gbs * 1024, ramMb: 128 * 1024, vramClassGb: gbs });
  it("32 GB: the Qwen4 MoE is top and smartest, fastest is a published number", () => {
    const p = pickBest(candidatesFor(catalog, card(32)), 32 * 1024);
    expect(p.top).toMatchObject({ modelId: "qwen4-35b-a3b", quantId: "UD-Q4_K_XL" });
    expect(p.smartest).toMatchObject({
      modelId: "qwen4-35b-a3b",
      quantId: "UD-Q8_K_XL",
      publishedTps: null,
    });
    expect(p.fastest?.publishedTps).toBeGreaterThan(100);
    const unc = pickBest(candidatesFor(catalog, card(32), { variant: "uncensored" }), 32 * 1024);
    expect(unc.top?.quantId).toBe("Q4_K_M");
  });
  it("8 GB: only what fits or offloads; Qwen4 offloads (MoE)", () => {
    const q4 = catalog.models[0];
    expect(fitOf(q4, q4.quants[0], 8 * 1024, 128 * 1024)).toBe("offload");
    const small = catalog.models.find((m) => m.id === "qwen3.5-4b")!;
    expect(fitOf(small, small.quants[0], 8 * 1024, 16 * 1024)).toBe("fits");
    const p = pickBest(candidatesFor(catalog, card(8)), 8 * 1024);
    // Published: Strata runs Qwen4 IQ3_S at ~95 tok/s on an 8 GB card, so the spill is worth it.
    expect(p.top).toMatchObject({
      modelId: "qwen4-35b-a3b",
      quantId: "UD-IQ3_S",
      engine: "strata",
      fit: "offload",
    });
    const noFast = pickBest(candidatesFor(catalog, card(8), { engines: ["ollama"] }), 8 * 1024);
    expect(noFast.top?.fit).toBe("fits");
  });
  it("no RAM to spill into: the big MoE is out", () => {
    const q4 = catalog.models[0];
    expect(fitOf(q4, q4.quants[1], 8 * 1024, 8 * 1024)).toBe("no");
  });
  it("published numbers: exact class first, else the nearest smaller class", () => {
    const q4 = catalog.models[0];
    expect(publishedFor(q4, 32).every((p) => p.vramGb === 32)).toBe(true);
    expect(publishedFor(q4, 12).every((p) => p.vramGb === 8)).toBe(true);
    expect(publishedFor(catalog.models.find((m) => m.id === "gemma-4-e4b")!, 32)).toEqual([]);
  });
  it("uncensored filter picks only uncensored models", () => {
    const p = pickBest(candidatesFor(catalog, card(24), { variant: "uncensored" }), 24 * 1024);
    expect(catalog.models.find((m) => m.id === p.top?.modelId)?.variant).toBe("uncensored");
  });
  it("auto-configures context and experts on CPU for the card", () => {
    const q4 = catalog.models[0];
    // Q4 lives ~24.7 GB on the GPU (embedding shard in RAM): fits a 5090 with room for context.
    const q4fit = autoConfigure(q4, q4.quants[1], 32 * 1024, 128 * 1024);
    expect(q4fit).toMatchObject({ cpuMoeLayers: 0, fit: "fits" });
    expect(q4fit.contextLength).toBeGreaterThanOrEqual(32768);
    const big = autoConfigure(q4, q4.quants[2], 32 * 1024, 128 * 1024);
    expect(big.cpuMoeLayers).toBeGreaterThan(0);
    const small = catalog.models.find((m) => m.id === "qwen3.5-4b")!;
    expect(autoConfigure(small, small.quants[0], 32 * 1024, 64 * 1024)).toMatchObject({
      contextLength: 131072,
      cpuMoeLayers: 0,
      fit: "fits",
    });
  });
});

describe("engine adapters", () => {
  const a = (name: string): ReleaseAsset => ({
    name,
    size: 1,
    digest: "sha256:x",
    browser_download_url: `https://x/${name}`,
  });
  const llama = [
    "llama-b13171-bin-ubuntu-cuda-13.5-x64.tar.gz",
    "llama-b13171-bin-ubuntu-vulkan-x64.tar.gz",
    "llama-b13171-bin-win-cuda-13.5-x64.zip",
    "cudart-llama-bin-win-cuda-13.5-x64.zip",
    "llama-b13171-bin-macos-arm64.tar.gz",
  ].map(a);
  it("picks the CUDA build for NVIDIA on Linux, Vulkan otherwise", () => {
    expect(
      pickAsset("llamacpp", llama, { platform: "linux", arch: "x64", vendor: "nvidia" })?.[0].name,
    ).toMatch(/cuda-13/);
    expect(
      pickAsset("llamacpp", llama, { platform: "linux", arch: "x64", vendor: "amd" })?.[0].name,
    ).toMatch(/vulkan/);
  });
  it("Windows NVIDIA takes the server plus the CUDA runtime; mac takes Metal", () => {
    expect(
      pickAsset("llamacpp", llama, { platform: "win32", arch: "x64", vendor: "nvidia" })?.map(
        (x) => x.name,
      ),
    ).toHaveLength(2);
    expect(pickAsset("llamacpp", llama, { platform: "darwin", arch: "arm64" })?.[0].name).toMatch(
      /macos-arm64/,
    );
  });
  it("Strata takes the Control package for the platform", () => {
    const s = [
      "strata-control-0.1.79-linux-x86_64.tar.gz",
      "strata-control-0.1.79-windows-x86_64.zip",
      "Strata-0.2.30-linux-x86_64.AppImage",
    ].map(a);
    expect(pickAsset("strata", s, { platform: "linux", arch: "x64" })?.[0].name).toBe(
      "strata-control-0.1.79-linux-x86_64.tar.gz",
    );
    expect(pickAsset("strata", s, { platform: "win32", arch: "x64" })?.[0].name).toMatch(/windows/);
  });
  it("detects engines from the PATH and reports health", async () => {
    const run = async (cmd: string, args: string[]) => {
      if ((cmd === "which" || cmd === "where") && args[0] === "ollama")
        return { code: 0, stdout: "/usr/local/bin/ollama\n", stderr: "" };
      if (cmd === "/usr/local/bin/ollama")
        return { code: 0, stdout: "ollama version is 0.33.2", stderr: "" };
      return { code: 1, stdout: "", stderr: "" };
    };
    const prev = process.env.HOME;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hub-home-"));
    process.env.HOME = home;
    process.env.INFINIBOT_STATE_DIR = home;
    try {
      const f = (async (url: string) => ({
        ok: String(url).includes("11434"),
      })) as unknown as typeof fetch;
      const e = await detectEngines({ run, fetch: f });
      const ollama = e.find((x) => x.id === "ollama")!;
      expect(ollama).toMatchObject({ installed: true, version: "0.33.2", running: true });
      expect(e.find((x) => x.id === "lmstudio")?.canInstall).toBe(false);
      expect(await binFor("llamacpp", run)).toBeUndefined();
    } finally {
      process.env.HOME = prev;
      delete process.env.INFINIBOT_STATE_DIR;
    }
  });
});

describe("checksum verify", () => {
  const body = Buffer.from("GGUF fake model bytes ".repeat(1000));
  const sha = createHash("sha256").update(body).digest("hex");
  const tree = [{ path: "Q4/m.gguf", size: body.length, lfs: { oid: sha, size: body.length } }];
  const mkFetch = (data: Buffer) =>
    (async (url: string, init?: RequestInit) => {
      if (String(url).includes("/api/models/")) return new Response(JSON.stringify(tree));
      const range = (init?.headers as Record<string, string> | undefined)?.Range;
      const from = range ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0;
      return new Response(data.subarray(from), { status: range ? 206 : 200 });
    }) as unknown as typeof fetch;

  it("reads the sha256 Hugging Face publishes and refuses non-gguf files", async () => {
    const r = await resolveRemote({ repo: "o/r", path: "Q4/m.gguf" }, mkFetch(body));
    expect(r.sha256).toBe(sha);
    await expect(
      resolveRemote({ repo: "o/r", path: "model.py" } as never, mkFetch(body)),
    ).rejects.toThrow(/refusing/);
  });
  it("downloads, resumes a .part file and verifies", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-dl-"));
    const dest = path.join(dir, "m.gguf");
    fs.writeFileSync(`${dest}.part`, body.subarray(0, 5000));
    const remote = await resolveRemote({ repo: "o/r", path: "Q4/m.gguf" }, mkFetch(body));
    const r = await downloadVerified(remote, dest, { fetch: mkFetch(body) });
    expect(r.reused).toBe(false);
    expect(await sha256File(dest)).toBe(sha);
    expect((await downloadVerified(remote, dest, { fetch: mkFetch(body) })).reused).toBe(true);
  });
  it("deletes a corrupt download and fails", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-dl-"));
    const dest = path.join(dir, "m.gguf");
    const remote = await resolveRemote({ repo: "o/r", path: "Q4/m.gguf" }, mkFetch(body));
    const bad = Buffer.from(body);
    bad[10] ^= 0xff;
    await expect(downloadVerified(remote, dest, { fetch: mkFetch(bad) })).rejects.toThrow(
      /sha256 mismatch/,
    );
    expect(fs.existsSync(dest) || fs.existsSync(`${dest}.part`)).toBe(false);
  });
});

describe("settings map onto engine flags", () => {
  it("llama.cpp: env names the serve scripts read, flags via EXTRA_ARGS", () => {
    const env = unitEnvFor("llamacpp", {
      load: {
        contextLength: 65536,
        kvCacheType: "q4_0",
        cpuMoeLayers: 7,
        draftTokens: 0,
        ubatchSize: 1024,
        flashAttn: "on",
        gpuLayers: 99,
      },
    });
    expect(env).toMatchObject({ CTX: "65536", CTK: "q4_0", CTV: "q4_0", NCMOE: "7", MTP: "off" });
    expect(env.EXTRA_ARGS).toBe("-ngl 99 -ub 1024 -fa on");
    expect(dropInBody(env)).toContain('Environment="CTX=65536"');
  });
  it("Strata: context, memory format and thinking effort", () => {
    expect(
      unitEnvFor("strata", {
        load: { contextLength: 131072, kvCacheType: "k8v4" },
        inference: { thinkingLevel: "medium" },
      }),
    ).toEqual({
      STRATA_CONTEXT: "131072",
      STRATA_KV: "k8v4",
      STRATA_THINKING: "on",
      STRATA_EFFORT: "high",
    });
  });
  it("ships the seven one-click presets", () => {
    expect(BUILTIN_PRESETS.map((p) => p.label)).toEqual([
      "Fast",
      "Balanced",
      "Max Quality",
      "Long Context",
      "Coding",
      "Creative",
      "Voice",
    ]);
  });
});
