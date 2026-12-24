/**
 * Auto-responses: the community's own keyword → reply rules. Pure (the UI's preview uses it).
 * A rule fires when any of its phrases matches (whole words / phrases, or anywhere in the
 * message), the channel is allowed, and its per-channel cooldown has passed.
 */

import type { AutoResponse } from "./contract.js";

const norm = (t: string) => t.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, " ").trim();
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function phraseMatches(rule: Pick<AutoResponse, "match">, phrase: string, content: string): boolean {
  const p = norm(phrase);
  if (!p) return false;
  const text = norm(content);
  if (rule.match === "contains") return text.includes(p);
  return new RegExp(`(^|[^\\p{L}\\p{N}])${esc(p)}($|[^\\p{L}\\p{N}])`, "u").test(text);
}

/** Cleaned rules (invalid ones dropped, limits applied). */
export function normalizeAutoResponses(raw: unknown): AutoResponse[] {
  if (!Array.isArray(raw)) return [];
  const out: AutoResponse[] = [];
  const ids = new Set<string>();
  for (const r of raw.slice(0, 50)) {
    if (!r || typeof r !== "object") continue;
    const x = r as Partial<AutoResponse>;
    const triggers = (Array.isArray(x.triggers) ? x.triggers : []).map((t) => String(t).trim().slice(0, 100)).filter(Boolean).slice(0, 20);
    const reply = String(x.reply ?? "").trim().slice(0, 1800);
    if (!triggers.length || !reply) continue;
    let id = String(x.id ?? "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 40) || `rule-${out.length + 1}`;
    while (ids.has(id)) id = `${id}-${out.length + 1}`;
    ids.add(id);
    out.push({
      id,
      triggers,
      match: x.match === "contains" ? "contains" : "word",
      reply,
      channelIds: (Array.isArray(x.channelIds) ? x.channelIds : []).map(String).filter((c) => /^\d{3,25}$/.test(c)),
      cooldownMinutes: Math.max(0, Math.min(1440, Math.round(Number(x.cooldownMinutes ?? 30)) || 0)),
      enabled: x.enabled !== false,
    });
  }
  return out;
}

/** The first enabled rule that matches, or null. `lastAt(id)` = when the rule last replied in this channel. */
export function matchAutoResponse(
  rules: AutoResponse[],
  content: string,
  channelId: string,
  lastAt: (id: string) => number | null = () => null,
  now = Date.now(),
): AutoResponse | null {
  if (!content?.trim()) return null;
  for (const r of rules) {
    if (!r?.enabled || !Array.isArray(r.triggers)) continue;
    if (r.channelIds?.length && !r.channelIds.includes(channelId)) continue;
    const last = lastAt(r.id);
    if (last != null && now - last < Math.max(0, r.cooldownMinutes ?? 0) * 60_000) continue;
    if (r.triggers.some((t) => phraseMatches(r, t, content))) return r;
  }
  return null;
}
