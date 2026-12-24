/**
 * Retrieval over expert chunks: BM25 (field-weighted, exact-id aware,
 * synonym-expanded) fused with optional embedding similarity (reciprocal
 * rank fusion). Pure and deterministic without vectors — the embedding side
 * is filled in lazily at runtime (./embeddings.ts) from the same embedding
 * provider memory search uses.
 */

import type { ExpertChunk, ExpertChunkKind } from "./types.js";

const STOP = new Set(
  "a an and are as at be but by can could do does did for from get got has have how i if in into is it its just me my of on or our please should so that the their them then there these they this to too turn use using want was we what when where which who why will with would you your i'd i'm im it's can't cant don't dont isn't doesn't won't make sure never more less than time times thing things something anything everything always ever really still also even like yes ok okay hey hi thanks thank need needs know want".split(
    " ",
  ),
);

/** Small, product-specific synonym map (query-side expansion). */
const SYNONYMS: Record<string, string[]> = {
  pc: ["computer", "machine", "device"],
  computer: ["pc", "machine"],
  laptop: ["pc", "computer"],
  move: ["transfer", "migrate"],
  migrate: ["transfer", "move"],
  transfer: ["move", "backup"],
  backup: ["transfer", "restore"],
  code: ["login", "otp"],
  otp: ["code", "login"],
  sms: ["code"],
  qr: ["qr-code", "scan"],
  scan: ["qr"],
  copier: ["copy", "signal"],
  copy: ["copier"],
  signals: ["signal", "copier"],
  trades: ["trade", "copier"],
  broker: ["tradelocker", "account"],
  tradelocker: ["broker"],
  update: ["upgrade", "version", "release"],
  upgrade: ["update"],
  version: ["release", "update"],
  missing: ["not", "showing", "visible"],
  showing: ["visible", "missing"],
  key: ["api", "credential"],
  api: ["key", "provider"],
  bot: ["channel"],
  discord: ["pairing"],
  pair: ["pairing"],
  pairing: ["pair", "approve"],
  firewall: ["port", "windows"],
  payout: ["commission", "affiliate"],
  payouts: ["commission", "affiliate"],
  commission: ["affiliate", "payout"],
  affiliate: ["commission", "referral"],
  referral: ["affiliate"],
  subscription: ["plan"],
  plan: ["subscription", "entitlement"],
  licence: ["license", "entitlement"],
  license: ["licence", "entitlement"],
  hosted: ["cloud"],
  cloud: ["hosted", "saas"],
  desktop: ["app", "windows"],
  brain: ["model", "llm"],
  model: ["brain", "llm"],
  llm: ["model", "brain"],
  local: ["llama", "ollama", "offline"],
  voice: ["speech", "tts", "stt"],
  speak: ["voice", "tts"],
  mic: ["microphone", "voice"],
  stuck: ["hang", "frozen"],
  slow: ["latency", "stuck"],
  late: ["stale", "past", "entry"],
  tp: ["take-profit", "target"],
  sl: ["stop-loss"],
};

export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .split(/[^a-z0-9_.:/#@-]+/)) {
    const w = raw.replace(/^[.:/#@'-]+|[.:/#@'-]+$/g, "");
    if (w.length < 2 || STOP.has(w)) continue;
    out.push(w);
    // Dotted / slashed ids are also indexed by their parts.
    if (/[.:/_-]/.test(w))
      for (const p of w.split(/[.:/_-]+/)) if (p.length > 1 && !STOP.has(p)) out.push(p);
  }
  return out.map(stem);
}

export function stem(w: string): string {
  if (w.length <= 4 || /[.:/]/.test(w)) return w;
  return w.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, "");
}

type Doc = {
  chunk: ExpertChunk;
  tf: Map<string, number>;
  len: number;
  ids: Set<string>;
};

const FIELD_WEIGHT = { title: 3, keywords: 2.2, refs: 1.6, text: 1 };

const KIND_PRIOR: Partial<Record<ExpertChunkKind, number>> = {
  troubleshoot: 1.35,
  howto: 1.3,
  limitation: 1.25,
  deployment: 1.25,
  plan: 1.25,
  concept: 1.15,
  control: 1.1,
  flow: 1.05,
  page: 1.05,
  plugin: 1,
  release: 0.9,
  setting: 0.85,
  tool: 0.8,
  check: 0.75,
  rpc: 0.55,
  doc: 0.5,
};

export type ExpertIndex = {
  docs: Doc[];
  df: Map<string, number>;
  avgLen: number;
  byId: Map<string, ExpertChunk>;
  /** id → row in docs (vector alignment). */
  row: Map<string, number>;
  vectors?: { model: string; data: Map<string, number[]> };
};

export function buildIndex(chunks: ExpertChunk[]): ExpertIndex {
  const docs: Doc[] = [];
  const df = new Map<string, number>();
  const byId = new Map<string, ExpertChunk>();
  const row = new Map<string, number>();
  for (const c of chunks) {
    if (byId.has(c.id)) continue;
    byId.set(c.id, c);
    const tf = new Map<string, number>();
    const add = (text: string, w: number) => {
      for (const t of tokenize(text)) tf.set(t, (tf.get(t) ?? 0) + w);
    };
    add(c.title, FIELD_WEIGHT.title);
    add(c.keywords.join(" "), FIELD_WEIGHT.keywords);
    add(
      [...(c.nav ?? []), ...(c.settings ?? []), ...(c.rpc ?? []), ...(c.tools ?? [])].join(" "),
      FIELD_WEIGHT.refs,
    );
    add(c.text, FIELD_WEIGHT.text);
    let len = 0;
    for (const v of tf.values()) len += v;
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    const ids = new Set(
      [c.id, ...(c.nav ?? []), ...(c.settings ?? []), ...(c.rpc ?? []), ...(c.tools ?? [])].map(
        (s) => s.toLowerCase(),
      ),
    );
    row.set(c.id, docs.length);
    docs.push({ chunk: c, tf, len, ids });
  }
  const avgLen = docs.reduce((a, d) => a + d.len, 0) / Math.max(1, docs.length);
  return { docs, df, avgLen, byId, row };
}

export type ExpertHit = { chunk: ExpertChunk; score: number; bm25: number; vector?: number };

export type SearchOpts = {
  limit?: number;
  /** Boost chunks of these packs (plugins the conversation is about). */
  packs?: string[];
  /** Hide chunks of plugins that aren't installed/enabled (null = keep all). */
  enabledPacks?: Set<string> | null;
  /** Query embedding (when vectors are loaded). */
  queryVector?: number[];
  kinds?: ExpertChunkKind[];
  /** Deployment the answer is for — chunks for other surfaces are demoted. */
  surface?: "desktop" | "cloud" | "selfhost";
};

function expand(tokens: string[]): Map<string, number> {
  const q = new Map<string, number>();
  for (const t of tokens) q.set(t, Math.max(q.get(t) ?? 0, 1));
  for (const t of tokens)
    for (const s of SYNONYMS[t] ?? []) {
      const st = stem(s);
      if (!q.has(st)) q.set(st, 0.35);
    }
  return q;
}

export function searchIndex(index: ExpertIndex, query: string, opts: SearchOpts = {}): ExpertHit[] {
  const tokens = tokenize(query);
  if (!tokens.length) return [];
  const q = expand(tokens);
  const lowerQ = query.toLowerCase();
  const exactIds = new Set(
    (lowerQ.match(/[a-z][\w-]*(?:[.:/][\w*-]+)+/g) ?? []).map((s) => s.replace(/[.,;]+$/, "")),
  );
  const N = index.docs.length;
  const k1 = 1.2;
  const b = 0.72;
  const packs = new Set(opts.packs ?? []);
  const kinds = opts.kinds ? new Set(opts.kinds) : null;
  const scored: ExpertHit[] = [];
  for (const d of index.docs) {
    const c = d.chunk;
    if (kinds && !kinds.has(c.kind)) continue;
    if (opts.enabledPacks && c.pack !== "core" && !opts.enabledPacks.has(c.pack)) continue;
    let s = 0;
    let matched = 0;
    for (const [t, w] of q) {
      const f = d.tf.get(t);
      if (!f) continue;
      matched += w >= 1 ? 1 : 0;
      const idf = Math.log(1 + (N - (index.df.get(t) ?? 0) + 0.5) / ((index.df.get(t) ?? 0) + 0.5));
      s += w * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / index.avgLen)));
    }
    for (const id of exactIds) if (d.ids.has(id)) s += 12;
    // Phrase bonus: a multi-word keyword appearing verbatim in the question.
    for (const k of c.keywords) {
      const kw = k.toLowerCase();
      if (kw.length > 5 && kw.includes(" ") && lowerQ.includes(kw)) s += 2.5 + kw.split(" ").length;
    }
    if (!s) continue;
    // Coverage: share of query words matched.
    const qWords = [...q.values()].filter((w) => w >= 1).length;
    s *= 0.6 + 0.4 * (matched / Math.max(1, qWords));
    s *= KIND_PRIOR[c.kind] ?? 1;
    if (packs.size) s *= packs.has(c.pack) ? 1.5 : c.pack === "core" ? 1 : 0.6;
    if (opts.surface && c.appliesTo?.length && !c.appliesTo.includes(opts.surface)) s *= 0.7;
    scored.push({ chunk: c, score: s, bm25: s });
  }
  scored.sort((a, b2) => b2.score - a.score || a.chunk.id.localeCompare(b2.chunk.id));

  const vec = index.vectors;
  if (!vec || !opts.queryVector) return scored.slice(0, opts.limit ?? 8);

  // Hybrid: reciprocal-rank fusion of BM25 and cosine.
  const cos: Array<{ id: string; sim: number }> = [];
  for (const d of index.docs) {
    if (kinds && !kinds.has(d.chunk.kind)) continue;
    if (opts.enabledPacks && d.chunk.pack !== "core" && !opts.enabledPacks.has(d.chunk.pack))
      continue;
    const v = vec.data.get(d.chunk.id);
    if (!v) continue;
    cos.push({ id: d.chunk.id, sim: cosine(opts.queryVector, v) });
  }
  cos.sort((a, b2) => b2.sim - a.sim);
  const K = 40;
  const fused = new Map<string, ExpertHit>();
  scored.slice(0, 80).forEach((h, i) => {
    fused.set(h.chunk.id, { ...h, score: 1 / (K + i) });
  });
  cos.slice(0, 80).forEach((h, i) => {
    const chunk = index.byId.get(h.id)!;
    const prior = (KIND_PRIOR[chunk.kind] ?? 1) * (packs.size && packs.has(chunk.pack) ? 1.2 : 1);
    const cur = fused.get(h.id);
    const add = (0.8 * prior) / (K + i);
    if (cur) {
      cur.score += add;
      cur.vector = h.sim;
    } else fused.set(h.id, { chunk, score: add, bm25: 0, vector: h.sim });
  });
  return [...fused.values()]
    .sort((a, b2) => b2.score - a.score || a.chunk.id.localeCompare(b2.chunk.id))
    .slice(0, opts.limit ?? 8);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** ≈ tokens of a string (4 chars/token heuristic; good enough for budgets). */
export function approxTokens(s: string): number {
  return Math.ceil(s.length / 4);
}
