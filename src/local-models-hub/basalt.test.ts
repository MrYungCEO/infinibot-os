import { describe, expect, it } from "vitest";
import shipped from "./catalog.json" with { type: "json" };
import { validateCatalog, type Catalog } from "./catalog.js";
import { pickAsset, type ReleaseAsset } from "./engines.js";
import { isBlackwell, parseNvidiaSmi } from "./hardware.js";
import { candidatesFor, pickBest, preferredEngine } from "./picks.js";
import { BASALT_DEFAULTS, basaltIds, basaltPleIo } from "./setup.js";
import { unitEnvFor } from "./unit-settings.js";
import {
  basaltEffort,
  engineCapabilities,
  toOpenAiPayload,
} from "../local-runtimes/model-params.js";
import { shippedProfile } from "../local-runtimes/model-profiles.js";
import { localLongContextCompaction } from "../local-runtimes/runtime.js";

const catalog = validateCatalog(JSON.parse(JSON.stringify(shipped)));
const q4 = catalog.models.find((m) => m.id === "qwen4-35b-a3b")!;
const card = (gbs: number, blackwell: boolean) => ({
  vramMb: gbs * 1024,
  ramMb: 62 * 1024,
  vramClassGb: gbs,
  blackwell,
});

describe("Basalt in the catalog", () => {
  it("ships the Qwen4 NVFP4 pack, Basalt-only, with the published 700 tok/s on a 5090", () => {
    const nv = q4.quants.find((q) => q.id === "NVFP4")!;
    expect(nv).toMatchObject({ format: "basalt", bytes: 34384266513 });
    expect(nv.files[0]).toEqual({
      repo: "jesdga/Qwen4-35B-A3B-Basalt",
      path: "Qwen4-35B-A3B-NVFP4.basalt",
    });
    expect(q4.engines.basalt).toMatchObject({
      supported: true,
      quants: ["NVFP4"],
      requires: "blackwell",
    });
    expect(q4.published.find((p) => p.engine === "basalt")).toMatchObject({ tps: 700, vramGb: 32 });
  });
  it("an old remote catalog without basalt entries still validates (basalt = unsupported)", () => {
    const c = JSON.parse(JSON.stringify(shipped)) as Catalog;
    for (const m of c.models) delete (m.engines as Partial<typeof m.engines>).basalt;
    c.models[0].quants = c.models[0].quants.filter((q) => q.format !== "basalt");
    const v = validateCatalog(c);
    expect(v.models[0].engines.basalt.supported).toBe(false);
  });
  it("rejects a .gguf quant that claims the basalt format", () => {
    const c = JSON.parse(JSON.stringify(shipped)) as Catalog;
    c.models[0].quants[0].format = "basalt";
    expect(() => validateCatalog(c)).toThrow(/format/);
  });
});

describe("Basalt GPU fit (Blackwell only)", () => {
  it("reads compute capability from nvidia-smi", () => {
    const [g] = parseNvidiaSmi("NVIDIA GeForce RTX 5090, 32607, 1200, 12.0\n");
    expect(g.computeCap).toBe("12.0");
    expect(isBlackwell(g)).toBe(true);
    expect(isBlackwell(parseNvidiaSmi("NVIDIA GeForce RTX 4090, 24564, 100, 8.9")[0])).toBe(false);
    expect(isBlackwell({ vendor: "nvidia", name: "NVIDIA GB10", computeCap: "12.1" })).toBe(true);
    // Old nvidia-smi without compute_cap: fall back to the name.
    expect(isBlackwell({ vendor: "nvidia", name: "NVIDIA GeForce RTX 5060 Laptop GPU" })).toBe(
      true,
    );
    expect(isBlackwell({ vendor: "amd", name: "Radeon RX 9070" })).toBe(false);
  });
  it("Blackwell 32 GB: Basalt NVFP4 is the top pick", () => {
    const hw = card(32, true);
    const p = pickBest(candidatesFor(catalog, hw), hw.vramMb, preferredEngine(hw));
    expect(preferredEngine(hw)).toBe("basalt");
    expect(p.top).toMatchObject({
      modelId: "qwen4-35b-a3b",
      quantId: "NVFP4",
      engine: "basalt",
      fit: "fits",
    });
    expect(p.top?.publishedTps).toBe(700);
  });
  it("RTX 4090 (24 GB, Ada): no Basalt candidate at all", () => {
    const hw = card(24, false);
    expect(candidatesFor(catalog, hw).some((c) => c.engine === "basalt")).toBe(false);
    expect(preferredEngine(hw)).toBeNull();
  });
  it("8 GB laptop RTX 5060 (Blackwell): Strata's small pack, not Basalt", () => {
    const hw = card(8, true);
    expect(preferredEngine(hw)).toBe("strata");
    const p = pickBest(candidatesFor(catalog, hw), hw.vramMb, preferredEngine(hw));
    expect(p.top).toMatchObject({ engine: "strata", quantId: "UD-IQ3_S" });
  });
  it("GGUF quants never go to Basalt and the pack never goes to llama.cpp", () => {
    const c = candidatesFor(catalog, card(32, true), { variant: "all" });
    expect(c.filter((x) => x.engine === "basalt").every((x) => x.quantId === "NVFP4")).toBe(true);
    expect(c.some((x) => x.engine !== "basalt" && x.quantId === "NVFP4")).toBe(false);
  });
});

describe("Basalt install asset", () => {
  const a = (name: string): ReleaseAsset => ({
    name,
    size: 1,
    digest: "sha256:x",
    browser_download_url: `https://x/${name}`,
  });
  const rel = [
    "basalt-v0.7.3-linux-arm64.tar.gz",
    "basalt-v0.7.3-linux-x64.tar.gz",
    "basalt-v0.7.3-windows-arm64.zip",
    "basalt-v0.7.3-windows-x64.zip",
  ].map(a);
  it("per OS / arch, NVIDIA only, no macOS", () => {
    const pick = (platform: NodeJS.Platform, arch: string, vendor = "nvidia") =>
      pickAsset("basalt", rel, { platform, arch, vendor })?.[0].name ?? null;
    expect(pick("linux", "x64")).toBe("basalt-v0.7.3-linux-x64.tar.gz");
    expect(pick("linux", "arm64")).toBe("basalt-v0.7.3-linux-arm64.tar.gz");
    expect(pick("win32", "x64")).toBe("basalt-v0.7.3-windows-x64.zip");
    expect(pick("darwin", "arm64", "apple")).toBeNull();
    expect(pick("linux", "x64", "amd")).toBeNull();
  });
});

describe("Basalt defaults and settings", () => {
  it("ships temp 0.4 / top-k 64 / top-p 0.95 / min-p 0.01 and 262144 context", () => {
    expect(BASALT_DEFAULTS).toMatchObject({
      contextLength: 262144,
      kv: "int8",
      temperature: 0.4,
      topK: 64,
      topP: 0.95,
      minP: 0.01,
    });
    const prof = shippedProfile("basalt", "qwen4-35b-a3b-nvfp4");
    expect(prof.inference).toMatchObject({ temperature: 0.4, topK: 64, topP: 0.95, minP: 0.01 });
    expect(prof.load?.contextLength).toBe(262144);
    expect(toOpenAiPayload(prof, "basalt")).toMatchObject({
      temperature: 0.4,
      top_k: 64,
      top_p: 0.95,
      min_p: 0.01,
    });
  });
  it("maps InfiniBot thinking levels onto Basalt's reasoning_effort values", () => {
    expect(["off", "minimal", "low", "medium", "high", "xhigh"].map(basaltEffort)).toEqual([
      "none",
      "low",
      "low",
      "high",
      "high",
      "xhigh",
    ]);
    expect(basaltEffort("default")).toBeUndefined();
  });
  it("unit env for the serve script; KV choices are Basalt's", () => {
    expect(
      unitEnvFor("basalt", {
        load: { contextLength: 131072, kvCacheType: "nvfp4", draftTokens: 0 },
        inference: { thinkingLevel: "medium", temperature: 0.3 },
      }),
    ).toEqual({
      BASALT_CONTEXT: "131072",
      BASALT_KV: "nvfp4",
      BASALT_SPEC: "0",
      BASALT_EFFORT: "high",
      BASALT_TEMP: "0.3",
    });
    const kv = engineCapabilities("basalt").find((c) => c.key === "kvCacheType")!;
    expect(kv.choices).toEqual(["int8", "nvfp4", "fp16"]);
    expect(kv.applies).toBe("restart");
  });
  it("provider id basalt-<family>; n-gram table in RAM only with 64 GB", () => {
    expect(basaltIds(q4, q4.quants.find((q) => q.id === "NVFP4")!)).toEqual({
      alias: "qwen4-35b-a3b-nvfp4",
      provider: "basalt-qwen4",
    });
    expect(basaltPleIo(62 * 1024)).toBe("direct");
    expect(basaltPleIo(128 * 1024)).toBe("ram");
  });
  it("compacts a long window from ~96K so big chats don't re-prefill 250K", () => {
    expect(localLongContextCompaction(262144)).toEqual({
      reserveTokens: 166144,
      keepRecentTokens: 20000,
    });
    expect(localLongContextCompaction(65536)).toBeNull();
  });
});

describe("Basalt memory guards", () => {
  it("caps pinned RAM experts by machine RAM and bounds the unit", async () => {
    const { basaltResidentGib, basaltUnitGuards } = await import("./setup.js");
    expect(basaltResidentGib(62 * 1024)).toBe(4);
    expect(basaltResidentGib(96 * 1024)).toBe(12);
    expect(basaltResidentGib(256 * 1024)).toBe(24);
    const g = basaltUnitGuards(62 * 1024);
    expect(g.service).toContain("MemoryMax=18G");
    expect(g.service).toContain("OOMScoreAdjust=500");
    expect(g.unit).toContain("StartLimitBurst=3");
    // 32 GB machine: never more than 60% of RAM
    expect(basaltUnitGuards(32 * 1024).service).toContain("MemoryMax=18G");
    expect(basaltUnitGuards(16 * 1024).service).toContain("MemoryMax=9G");
  });
});

describe("Basalt scheduler VRAM claim", () => {
  it("claims the pack's GPU share plus headroom, not the whole card", async () => {
    const { basaltVramMb } = await import("./setup.js");
    const q = { gpuBytes: 23622320128, bytes: 34384266513 } as never;
    expect(basaltVramMb(q, 32607)).toBe(24064);
    expect(basaltVramMb(q, 24000)).toBe(23500);
  });
});
