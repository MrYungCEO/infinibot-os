/**
 * The expert part of an infinibot_help answer: the top precise chunks for a
 * question (token-budgeted), the plugin expert pack when the question is
 * about one plugin, and follow-up ids. Pure given an index.
 */

import { approxTokens, searchIndex, type ExpertHit, type ExpertIndex } from "./index.js";
import type { ExpertChunk, ExpertPackMeta, ExpertSnapshot } from "./types.js";

export type ExpertChunkOut = {
  id: string;
  kind: ExpertChunk["kind"];
  title: string;
  text: string;
  nav?: string[];
  settings?: string[];
  rpc?: string[];
  tools?: string[];
  update?: ExpertChunk["update"];
  appliesTo?: ExpertChunk["appliesTo"];
  since?: string;
};

export type ExpertAnswer = {
  chunks: ExpertChunkOut[];
  /** Plugin expert pack (only when the question is about one plugin). */
  pack?: string;
  /** More chunk ids worth fetching with infinibot_help {id}. */
  more: Array<{ id: string; title: string }>;
  tokens: number;
  retrieval: "bm25" | "hybrid";
};

const MAX_REFS = 4;

export function chunkOut(c: ExpertChunk): ExpertChunkOut {
  const cap = (xs?: string[]) => (xs?.length ? xs.slice(0, MAX_REFS) : undefined);
  return {
    id: c.id,
    kind: c.kind,
    title: c.title,
    text: c.text,
    ...(cap(c.nav) ? { nav: cap(c.nav) } : {}),
    ...(cap(c.settings) ? { settings: cap(c.settings) } : {}),
    ...(cap(c.rpc) ? { rpc: cap(c.rpc) } : {}),
    ...(cap(c.tools) ? { tools: cap(c.tools) } : {}),
    ...(c.update ? { update: c.update } : {}),
    ...(c.appliesTo ? { appliesTo: c.appliesTo } : {}),
    ...(c.since ? { since: c.since } : {}),
  };
}

/** Plugins named in the question (id or display name, incl. common aliases). */
export function packsMentioned(question: string, packs: Record<string, ExpertPackMeta>): string[] {
  const q = question.toLowerCase();
  const out: string[] = [];
  for (const p of Object.values(packs)) {
    const names = [p.id, p.name, p.id.replace(/-/g, " ")].map((n) => n.toLowerCase());
    if (names.some((n) => n.length > 2 && new RegExp(`\\b${esc(n)}\\b`).test(q))) out.push(p.id);
  }
  // Infinitrade vocabulary implies the plugin even when unnamed.
  if (
    !out.includes("infinitrade") &&
    packs.infinitrade &&
    /\b(copier|signal ?copier|tradelocker|broker|signals?|tp\d?|take.?profit|stop.?loss|lots?|aurum|indicator studio|backtests?|trading terminal|prop firm|trades?|positions?|pips?)\b/i.test(
      q,
    )
  )
    out.push("infinitrade");
  return out;
}

export function renderPack(
  meta: ExpertPackMeta,
  index: ExpertIndex,
  opts: { maxFacts?: number } = {},
): string {
  const facts = index.docs
    .map((d) => d.chunk)
    .filter(
      (c) =>
        c.pack === meta.id &&
        ["troubleshoot", "howto", "limitation", "concept", "deployment", "plan"].includes(c.kind),
    );
  const latest = index.docs
    .map((d) => d.chunk)
    .filter((c) => c.pack === meta.id && c.kind === "release" && !c.id.includes("#"))
    .slice(0, 3);
  const lines = [
    `${meta.name}${meta.version ? ` ${meta.version}` : ""} — ${meta.summary}`,
    meta.pages.length
      ? `Pages: ${meta.pages
          .slice(0, 12)
          .map((p) => `${p.title}${p.route ? ` (${p.route})` : ""}`)
          .join("; ")}`
      : "",
    meta.tools.length ? `Agent tools: ${meta.tools.slice(0, 14).join(", ")}` : "",
    meta.skills.length ? `Skills ship with it (loaded for its agents).` : "",
    latest.length ? `Recent versions: ${latest.map((c) => c.version).join(", ")}` : "",
    facts.length && opts.maxFacts === 0
      ? `${facts.length} expert topics — infinibot_help {plugin:"${meta.id}"} lists them all.`
      : "",
    facts.length && opts.maxFacts !== 0
      ? `Expert topics (fetch with infinibot_help {id}): ${facts
          .slice(0, opts.maxFacts ?? 40)
          .map((c) => `${c.id} = ${c.title}`)
          .join("; ")}`
      : "",
  ].filter(Boolean);
  return lines.join("\n");
}

export function answerExpert(
  index: ExpertIndex,
  snapshot: Pick<ExpertSnapshot, "packs">,
  input: {
    question: string;
    context?: string;
    queryVector?: number[] | null;
    enabledPacks?: Set<string> | null;
    surface?: "desktop" | "cloud" | "selfhost";
    budgetTokens?: number;
    maxChunks?: number;
    /** Always include the pack text when a plugin is the topic. */
    wantPack?: boolean;
  },
): ExpertAnswer {
  const budget = input.budgetTokens ?? 1100;
  const named = packsMentioned(`${input.question}\n${input.context ?? ""}`, snapshot.packs);
  const hits: ExpertHit[] = searchIndex(index, input.question, {
    limit: 14,
    packs: named,
    enabledPacks: input.enabledPacks ?? null,
    queryVector: input.queryVector ?? undefined,
    surface: input.surface,
  });
  const chunks: ExpertChunkOut[] = [];
  let tokens = 0;
  const top = hits[0]?.score ?? 0;
  for (const h of hits) {
    if (chunks.length >= (input.maxChunks ?? 5)) break;
    // Weak tail hits are noise — keep them as "more" instead.
    if (chunks.length >= 2 && h.score < top * 0.35) break;
    const out = chunkOut(h.chunk);
    const cost = approxTokens(JSON.stringify(out));
    if (chunks.length && tokens + cost > budget) continue;
    chunks.push(out);
    tokens += cost;
  }
  const shown = new Set(chunks.map((c) => c.id));
  const more = hits
    .filter((h) => !shown.has(h.chunk.id))
    .slice(0, 5)
    .map((h) => ({ id: h.chunk.id, title: h.chunk.title }));

  // Pack: the question is about one plugin (named, or ≥2 of the top 4 hits).
  let pack: string | undefined;
  const topPacks = hits
    .slice(0, 4)
    .map((h) => h.chunk.pack)
    .filter((p) => p !== "core");
  const dominant =
    named.length === 1
      ? named[0]
      : topPacks.find((p) => topPacks.filter((x) => x === p).length >= 2);
  if (dominant && snapshot.packs[dominant] && (input.wantPack ?? true)) {
    pack = renderPack(snapshot.packs[dominant], index, { maxFacts: 0 });
    tokens += approxTokens(pack);
  }
  return {
    chunks,
    ...(pack ? { pack } : {}),
    more,
    tokens,
    retrieval: input.queryVector && index.vectors ? "hybrid" : "bm25",
  };
}

function esc(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
