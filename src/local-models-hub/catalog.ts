/**
 * Local Models catalog: shipped JSON plus an optional remote refresh.
 * Published speeds are quoted from their sources; a missing number stays
 * missing ("no published number"), never estimated.
 */
import { resolveSharedDir } from "../config/paths.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import shipped from "./catalog.json" with { type: "json" };

export type HubEngineId = "llamacpp" | "strata" | "basalt" | "ollama" | "lmstudio";
export const HUB_ENGINES: HubEngineId[] = ["llamacpp", "strata", "basalt", "ollama", "lmstudio"];
/** Engines a catalog entry may leave out (added after schema 1 shipped): missing = unsupported. */
const OPTIONAL_ENGINES = new Set<HubEngineId>(["basalt"]);

export type CatalogFile = { repo: string; path: string };
export type CatalogQuant = {
  id: string;
  label: string;
  bytes: number;
  /** Bytes that live on the GPU when it differs from the file size (embeddings kept in RAM). */
  gpuBytes?: number;
  qualityTier: number;
  /** File format: GGUF (default) for llama.cpp/Strata/Ollama/LM Studio, or a Basalt pack. */
  format?: "gguf" | "basalt";
  files: CatalogFile[];
};
export type EngineSupport = {
  supported: boolean;
  reason?: string;
  note?: string;
  tag?: string;
  family?: string;
  quants?: string[];
  /** Card the engine needs ("blackwell": NVIDIA compute capability 12.x). */
  requires?: "blackwell";
};
export type PublishedSpeed = {
  engine: HubEngineId | "unstated";
  gpu: string;
  vramGb: number;
  quant: string | null;
  tps: number;
  tpsMax?: number;
  kind: "avg" | "peak" | "range";
  note?: string;
  source: string;
};
export type CatalogModel = {
  id: string;
  name: string;
  family: string;
  maker: string;
  variant: "normal" | "uncensored";
  warning?: string;
  moe: boolean;
  paramsB: number;
  activeB: number;
  contextMax: number;
  /** KV bytes per token at f16 (estimate for the fit meter). */
  kvBytesPerToken: number;
  tags: string[];
  quality: string;
  qualityTier: number;
  quants: CatalogQuant[];
  engines: Record<HubEngineId, EngineSupport>;
  published: PublishedSpeed[];
};
export type CatalogSource = { title: string; url: string; date: string | null };
export type Catalog = {
  schema: 1;
  updated: string;
  refreshUrl?: string;
  sources: Record<string, CatalogSource>;
  models: CatalogModel[];
};

const REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const FILE_RE = /^[A-Za-z0-9._/-]+\.(gguf|basalt)$/;

/** Throws with the first problem; the UI never renders an unchecked catalog. */
export function validateCatalog(raw: unknown): Catalog {
  const c = raw as Catalog;
  const bad = (m: string): never => {
    throw new Error(`catalog: ${m}`);
  };
  if (!c || c.schema !== 1) bad("schema must be 1");
  if (!Array.isArray(c.models) || !c.models.length) bad("models missing");
  if (!c.sources || typeof c.sources !== "object") bad("sources missing");
  const ids = new Set<string>();
  for (const m of c.models) {
    if (!m.id || ids.has(m.id)) bad(`duplicate or empty id ${m.id}`);
    ids.add(m.id);
    if (m.variant !== "normal" && m.variant !== "uncensored") bad(`${m.id}: bad variant`);
    if (m.variant === "uncensored" && !m.warning) bad(`${m.id}: uncensored needs a warning`);
    if (!Array.isArray(m.quants) || !m.quants.length) bad(`${m.id}: no quants`);
    for (const q of m.quants) {
      if (!(q.bytes > 0)) bad(`${m.id}/${q.id}: bytes`);
      for (const f of q.files) {
        if (!REPO_RE.test(f.repo) || !FILE_RE.test(f.path) || f.path.includes("..")) {
          bad(`${m.id}/${q.id}: bad file ${f.repo}/${f.path}`);
        }
      }
    }
    for (const q of m.quants) {
      const ext = q.files[0]?.path.endsWith(".basalt") ? "basalt" : "gguf";
      if ((q.format ?? "gguf") !== ext)
        bad(`${m.id}/${q.id}: format ${q.format ?? "gguf"} vs .${ext}`);
    }
    for (const e of HUB_ENGINES) {
      if (OPTIONAL_ENGINES.has(e) && !m.engines?.[e]) {
        m.engines[e] = {
          supported: false,
          reason: `No ${e === "basalt" ? "Basalt pack" : e} in the catalog for this model`,
        };
      }
      const s = m.engines?.[e];
      if (!s || typeof s.supported !== "boolean") bad(`${m.id}: engine ${e} missing`);
      if (!s.supported && !s.reason) bad(`${m.id}: ${e} unsupported without a reason`);
    }
    for (const p of m.published ?? []) {
      if (!c.sources[p.source]) bad(`${m.id}: unknown source ${p.source}`);
      if (!(p.tps > 0)) bad(`${m.id}: published tps must be a number`);
      if (!c.sources[p.source].url.startsWith("https://")) bad(`${p.source}: url`);
    }
  }
  return c;
}

function cachePath(): string {
  return path.join(resolveSharedDir(), "local-models", "catalog.remote.json");
}

let memo: Catalog | null = null;

/** Newest valid of: shipped, cached remote. */
export function loadCatalog(): Catalog {
  if (memo) return memo;
  let best = validateCatalog(shipped);
  try {
    const remote = validateCatalog(JSON.parse(fs.readFileSync(cachePath(), "utf8")));
    if (remote.updated > best.updated) best = remote;
  } catch {
    /* no cache or invalid: shipped wins */
  }
  memo = best;
  return best;
}

export async function refreshCatalog(
  f: typeof fetch = fetch,
): Promise<{ ok: boolean; updated: string; error?: string }> {
  const url = loadCatalog().refreshUrl;
  if (!url) return { ok: false, updated: loadCatalog().updated, error: "no refresh URL" };
  try {
    const res = await f(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const c = validateCatalog(await res.json());
    fs.mkdirSync(path.dirname(cachePath()), { recursive: true });
    fs.writeFileSync(cachePath(), JSON.stringify(c));
    memo = null;
    return { ok: true, updated: loadCatalog().updated };
  } catch (err) {
    return {
      ok: false,
      updated: loadCatalog().updated,
      error: String((err as Error).message ?? err),
    };
  }
}

export function resetCatalogMemo(): void {
  memo = null;
}
