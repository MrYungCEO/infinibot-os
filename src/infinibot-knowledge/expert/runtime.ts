/**
 * Runtime expert index = generated expert snapshot + the live UI map
 * (pages/plugins/flows incl. plugins installed after the build) + the
 * calling agent's live tool list. Cached; rebuilt when the UI map changes.
 *
 * Embeddings (hybrid search) are optional: when memory search has an
 * embedding provider, chunk vectors are computed once in the background and
 * cached on disk keyed by model + snapshot hash. Until then (or without a
 * provider — e.g. a local-only box with no embedding model) BM25 alone
 * answers, so this works identically for API, local and CLI brains.
 */

import fs from "node:fs";
import path from "node:path";

import { EXPERT_KNOWLEDGE } from "../generated/expert-knowledge.generated.js";
import type { KnowledgeBase } from "../types.js";
import { entryToChunk, truncateWords } from "./extract.js";
import { buildIndex, type ExpertIndex } from "./index.js";
import type { ExpertChunk, ExpertSnapshot } from "./types.js";

/** UI-map kinds that add noise to expert retrieval (covered by richer chunks). */
const SKIP_ENTRY_KINDS = new Set(["doc"]);

export function composeExpertChunks(
  kb: KnowledgeBase | null,
  opts: {
    snapshot?: ExpertSnapshot;
    tools?: Array<{ name: string; description?: string }>;
  } = {},
): ExpertChunk[] {
  const snap = opts.snapshot ?? EXPERT_KNOWLEDGE;
  // Curated facts get the real breadcrumb of their first navigable target, so
  // the reader never has to guess a click-path.
  const chunks = snap.chunks.map((c) => withWhere(c, kb));
  const ids = new Set(chunks.map((c) => c.id));
  for (const e of kb?.entries ?? []) {
    if (SKIP_ENTRY_KINDS.has(e.kind) || ids.has(e.id)) continue;
    ids.add(e.id);
    chunks.push(entryToChunk(e));
  }
  // Live tools the build couldn't read statically (config-dependent, MCP-bridged).
  for (const t of opts.tools ?? []) {
    const id = `tool:${t.name}`;
    const desc = String(t.description ?? "").trim();
    if (!desc) continue;
    const existing = chunks.findIndex((c) => c.id === id);
    const chunk: ExpertChunk = {
      id,
      kind: "tool",
      title: `Agent tool ${t.name}`,
      text: truncateWords(desc, 150),
      pack: existing >= 0 ? chunks[existing].pack : "core",
      keywords: [t.name, t.name.replace(/_/g, " ")],
      tools: [t.name],
      source: "live tool list",
    };
    if (existing >= 0) {
      // A kb tool entry is a one-liner; the live description wins.
      if (chunks[existing].text.length < desc.length) chunks[existing] = chunk;
    } else chunks.push(chunk);
    ids.add(id);
  }
  return chunks;
}

function withWhere(c: ExpertChunk, kb: KnowledgeBase | null): ExpertChunk {
  if (!kb || !c.id.startsWith("fact:") || !c.nav?.length || /\nWhere: /.test(c.text)) return c;
  const places = c.nav
    .map((id) => kb.byId.get(id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e && (e.route || e.tab)));
  const uniqCrumbs = [
    ...new Set(places.map((e) => `${e.breadcrumb.join(" › ")}${e.route ? ` (${e.route})` : ""}`)),
  ].slice(0, 2);
  if (!uniqCrumbs.length) return c;
  return { ...c, text: `${c.text}\nWhere: ${uniqCrumbs.join("; ")}` };
}

let cache: { key: string; index: ExpertIndex } | null = null;

export function getExpertIndex(
  kb: KnowledgeBase | null,
  tools?: Array<{ name: string; description?: string }>,
): ExpertIndex {
  const key = [
    EXPERT_KNOWLEDGE.inputsHash,
    kb?.builtAt ?? 0,
    kb?.entries.length ?? 0,
    tools?.map((t) => t.name).join(",") ?? "",
  ].join("|");
  if (cache?.key === key) return cache.index;
  const index = buildIndex(composeExpertChunks(kb, { tools }));
  if (vectors.loaded) index.vectors = { model: vectors.model, data: vectors.data };
  else void startEmbeddings();
  cache = { key, index };
  return index;
}

export function resetExpertIndexCache(): void {
  cache = null;
}

// ─── Embeddings (optional) ───────────────────────────────────────────────

type EmbedFn = (texts: string[]) => Promise<number[][]>;
const vectors: {
  loaded: boolean;
  starting: boolean;
  model: string;
  data: Map<string, number[]>;
  embedQuery: ((q: string) => Promise<number[]>) | null;
  error?: string;
} = { loaded: false, starting: false, model: "", data: new Map(), embedQuery: null };

export function expertEmbeddingStatus(): {
  loaded: boolean;
  model: string;
  count: number;
  error?: string;
} {
  return {
    loaded: vectors.loaded,
    model: vectors.model,
    count: vectors.data.size,
    error: vectors.error,
  };
}

/** Text that gets embedded for a chunk (title + head of the body). */
export function embedText(c: ExpertChunk): string {
  return `${c.title}\n${c.keywords.slice(0, 12).join(", ")}\n${truncateWords(c.text, 120)}`;
}

/** Test/eval hook: supply an embedder directly. */
export async function loadExpertEmbeddings(opts: {
  model: string;
  embedBatch: EmbedFn;
  embedQuery: (q: string) => Promise<number[]>;
  cacheFile?: string;
  chunks?: ExpertChunk[];
}): Promise<void> {
  const chunks = opts.chunks ?? composeExpertChunks(null);
  let disk: Record<string, number[]> = {};
  if (opts.cacheFile && fs.existsSync(opts.cacheFile)) {
    try {
      disk = JSON.parse(fs.readFileSync(opts.cacheFile, "utf8")) as Record<string, number[]>;
    } catch {
      disk = {};
    }
  }
  const data = new Map<string, number[]>();
  const todo: ExpertChunk[] = [];
  for (const c of chunks) {
    const k = `${c.id}#${hash(embedText(c))}`;
    if (disk[k]) data.set(c.id, disk[k]);
    else todo.push(c);
  }
  for (let i = 0; i < todo.length; i += 32) {
    const batch = todo.slice(i, i + 32);
    const vs = await opts.embedBatch(batch.map(embedText));
    batch.forEach((c, j) => {
      if (vs[j]?.length) {
        data.set(c.id, vs[j]);
        disk[`${c.id}#${hash(embedText(c))}`] = vs[j];
      }
    });
  }
  if (opts.cacheFile && todo.length) {
    fs.mkdirSync(path.dirname(opts.cacheFile), { recursive: true });
    fs.writeFileSync(opts.cacheFile, JSON.stringify(disk));
  }
  vectors.model = opts.model;
  vectors.data = data;
  vectors.embedQuery = opts.embedQuery;
  vectors.loaded = true;
  if (cache) cache.index.vectors = { model: vectors.model, data: vectors.data };
}

async function startEmbeddings(): Promise<void> {
  if (vectors.starting || vectors.loaded || process.env.INFINIBOT_KNOWLEDGE_EMBEDDINGS === "0")
    return;
  if (process.env.VITEST || process.env.NODE_ENV === "test") return;
  vectors.starting = true;
  try {
    const [{ loadConfig }, { resolveMemorySearchConfig }, { createEmbeddingProvider }, paths] =
      await Promise.all([
        import("../../config/io.js"),
        import("../../agents/memory-search.js"),
        import("../../memory/embeddings.js"),
        import("../../config/paths.js"),
      ]);
    const cfg = loadConfig();
    const settings = resolveMemorySearchConfig(cfg, "main");
    if (!settings) throw new Error("memory search disabled");
    // A local (in-process llama) embedder would compete with the gateway's
    // event loop; BM25 alone measures ~98% retrieval recall on the eval, so
    // local vectors are opt-in (INFINIBOT_KNOWLEDGE_EMBEDDINGS=1).
    if (settings.provider === "local" && process.env.INFINIBOT_KNOWLEDGE_EMBEDDINGS !== "1")
      throw new Error("local embeddings are opt-in for the knowledge index");
    const { provider } = await createEmbeddingProvider({
      config: cfg,
      provider: settings.provider,
      remote: settings.remote,
      model: settings.model,
      fallback: settings.fallback,
      local: settings.local,
    });
    const cacheFile = path.join(
      paths.resolveStateDir(),
      "cache",
      `knowledge-vectors-${provider.id}-${hash(provider.model)}.json`,
    );
    await loadExpertEmbeddings({
      model: `${provider.id}/${provider.model}`,
      embedBatch: (t) => provider.embedBatch(t),
      embedQuery: (q) => provider.embedQuery(q),
      cacheFile,
      chunks: cache ? cache.index.docs.map((d) => d.chunk) : undefined,
    });
  } catch (err) {
    vectors.error = err instanceof Error ? err.message : String(err);
  } finally {
    vectors.starting = false;
  }
}

/** Query vector within a time budget (null when vectors aren't ready). */
export async function embedQueryFast(q: string, ms = 1500): Promise<number[] | null> {
  if (!vectors.loaded || !vectors.embedQuery) return null;
  try {
    return await Promise.race([
      vectors.embedQuery(q),
      new Promise<null>((r) => setTimeout(() => r(null), ms).unref?.()),
    ]);
  } catch {
    return null;
  }
}

function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
