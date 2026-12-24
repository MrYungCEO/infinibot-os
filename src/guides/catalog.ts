/**
 * Guide catalog: hand-written guides + guides generated from the installed
 * plugins and Learn walkthroughs, validated against the UI target registry.
 */

import { CURATED_GUIDES } from "./curated.js";
import {
  generateChannelGuide,
  generateLearnGuides,
  generatePluginSetupGuide,
  pluginNeedsGuide,
  type LearnTrackGuideInput,
  type PluginGuideInput,
  type TargetLite,
} from "./generate.js";
import type { GuideDef } from "./types.js";

export type CatalogInput = {
  plugins: PluginGuideInput[];
  learnTracks: LearnTrackGuideInput[];
  targets: ReadonlyArray<TargetLite>;
  cloud?: boolean;
};

export type GuideCatalog = {
  guides: GuideDef[];
  byId: Map<string, GuideDef>;
};

/** Pure: curated first (they win on id), then generated, then Learn tours. */
export function buildGuideCatalog(input: CatalogInput): GuideCatalog {
  const byId = new Map<string, GuideDef>();
  const have = new Set(input.targets.map((t) => t.id));
  const add = (g: GuideDef | null) => {
    if (!g || byId.has(g.id)) return;
    // Feature not in this install (an older plugin build): don't offer it.
    if (g.requires?.some((id) => !have.has(id))) return;
    byId.set(g.id, g);
  };
  for (const g of CURATED_GUIDES) add(g);
  const coveredChannels = new Set(
    CURATED_GUIDES.filter((g) => g.id.startsWith("channel:")).map((g) => g.id.slice(8)),
  );
  for (const p of input.plugins) {
    if (p.manifestVersion === 2 || p.hasConfig) add(generatePluginSetupGuide(p, input.targets));
    for (const ch of p.channels ?? []) {
      if (coveredChannels.has(ch)) continue;
      add(generateChannelGuide(ch, p.name ?? ch, input.targets, p.id));
    }
  }
  for (const g of generateLearnGuides(input.learnTracks)) add(g);
  const guides = [...byId.values()].sort(
    (a, b) => (a.order ?? 500) - (b.order ?? 500) || a.title.localeCompare(b.title),
  );
  return { guides, byId: new Map(guides.map((g) => [g.id, g])) };
}

export type CoverageProblem =
  | { kind: "missing-guide"; plugin: string; reason: string }
  | { kind: "missing-target"; guide: string; step: string; target: string }
  | { kind: "empty-guide"; guide: string }
  | { kind: "bad-step"; guide: string; step: string; reason: string };

/** Ids of plugins a guide covers (its own plugin + `covers`). */
export function coveredPlugins(guides: ReadonlyArray<GuideDef>): Set<string> {
  const out = new Set<string>();
  for (const g of guides) {
    if (g.pluginId) out.add(g.pluginId);
    for (const c of g.covers ?? []) out.add(c);
  }
  return out;
}

/** Every plugin with a setup surface has a guide; every step target exists. */
export function checkGuideCoverage(
  guides: ReadonlyArray<GuideDef>,
  plugins: ReadonlyArray<PluginGuideInput>,
  targetIds: ReadonlySet<string>,
): CoverageProblem[] {
  const problems: CoverageProblem[] = [];
  const covered = coveredPlugins(guides);
  for (const p of plugins) {
    if (!pluginNeedsGuide(p) || covered.has(p.id)) continue;
    problems.push({
      kind: "missing-guide",
      plugin: p.id,
      reason: [
        p.channels?.length ? `channels ${p.channels.join(",")}` : "",
        p.providers?.length ? `providers ${p.providers.join(",")}` : "",
        p.hasConfig ? "config schema" : "",
        p.manifestVersion === 2 ? "v2 pages/settings" : "",
      ]
        .filter(Boolean)
        .join("; "),
    });
  }
  for (const g of guides) {
    if (!g.steps.length) problems.push({ kind: "empty-guide", guide: g.id });
    const seen = new Set<string>();
    for (const s of g.steps) {
      if (seen.has(s.id))
        problems.push({ kind: "bad-step", guide: g.id, step: s.id, reason: "duplicate step id" });
      seen.add(s.id);
      if (!s.target && !s.route && !s.selector)
        problems.push({
          kind: "bad-step",
          guide: g.id,
          step: s.id,
          reason: "no target, route or selector",
        });
      if (s.target && !targetIds.has(s.target))
        problems.push({ kind: "missing-target", guide: g.id, step: s.id, target: s.target });
      for (const rb of s.roadblocks ?? [])
        for (const a of rb.actions ?? [])
          if (a.target && !targetIds.has(a.target))
            problems.push({
              kind: "missing-target",
              guide: g.id,
              step: `${s.id}/roadblock`,
              target: a.target,
            });
    }
    for (const rb of [...(g.roadblocks ?? []), ...(g.prerequisites ?? []).map((p) => p.roadblock)])
      for (const a of rb.actions ?? [])
        if (a.target && !targetIds.has(a.target))
          problems.push({
            kind: "missing-target",
            guide: g.id,
            step: "(guide roadblock)",
            target: a.target,
          });
  }
  return problems;
}

// ── search ──────────────────────────────────────────────────────────────────

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const STOP = new Set([
  "the",
  "a",
  "an",
  "to",
  "my",
  "i",
  "how",
  "do",
  "set",
  "up",
  "me",
  "help",
  "with",
  "and",
  "of",
  "in",
  "on",
  "for",
  "can",
  "you",
  "walk",
  "through",
  "guide",
  "show",
  "please",
  "want",
]);

export type GuideMatch = { guide: GuideDef; score: number };

/** Rank guides for a feature / question ("set up the trade copier"). */
export function searchGuides(
  guides: ReadonlyArray<GuideDef>,
  query: string,
  limit = 5,
): GuideMatch[] {
  const q = norm(query);
  if (!q) return [];
  const words = q.split(" ").filter((w) => w.length > 1 && !STOP.has(w));
  const out: GuideMatch[] = [];
  for (const g of guides) {
    if (norm(g.id) === q || g.id === query.trim()) {
      out.push({ guide: g, score: 100 });
      continue;
    }
    let score = 0;
    const title = norm(g.title);
    const kws = (g.keywords ?? []).map(norm);
    for (const k of kws) {
      if (!k) continue;
      if (q === k) score += 12;
      else if (q.includes(k)) score += 4 + k.split(" ").length * 2;
    }
    if (q.includes(title) || title.includes(q)) score += 6;
    const hay = `${title} ${kws.join(" ")} ${norm(g.summary)} ${g.pluginId ?? ""}`;
    for (const w of words) if (hay.includes(w)) score += 1.5;
    if (score <= 0) continue;
    // Prefer real setup guides over tours.
    if (g.source === "curated") score *= 1.6;
    else if (g.source === "learn") score *= 0.8;
    out.push({ guide: g, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}
