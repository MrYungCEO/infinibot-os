/**
 * Full-menu "Plugins" section: installed plugins grouped into plain-word
 * sub-categories (Trading, Health, Business & Sales, Content & Media, Other).
 *
 * Every plugin's manifest listing says "apps", so the kind is derived from the
 * plugin's own metadata — its id, name and description (the same text the
 * Plugins page shows) — never from a hard-coded plugin list.
 */

export type PluginKind = "trading" | "health" | "business" | "content" | "other";

export const PLUGIN_KINDS: readonly { id: PluginKind; label: string }[] = [
  { id: "trading", label: "Trading" },
  { id: "health", label: "Health" },
  { id: "business", label: "Business & Sales" },
  { id: "content", label: "Content & Media" },
  { id: "other", label: "Other" },
];

/** Most rows a sub-category shows before folding the rest under "More". */
export const PLUGIN_KIND_MAX_ROWS = 8;

const RULES: readonly [PluginKind, RegExp][] = [
  ["trading", /\b(trad(e|es|ing)|tradelocker|metatrader|mt5|forex|broker\w*|markets?|solana|crypto|defi|wallets?|tokens?|stocks?)\b/i],
  ["health", /\b(medical|clinic\w*|health\w*|patients?|doctors?|pubmed|drugs?)\b/i],
  ["business", /\b(business|agency|crm|clients?|sales|pipeline|leads?|invoic\w*|products?|inventory|customers?|community|discord|moderation)\b/i],
  ["content", /\b(content|social|instagram|images?|videos?|design|canvas\w*|walkthroughs?|ebooks?|documents?|pdf|media|presentations?|whiteboard)\b/i],
];

export function pluginKindFor(meta: { id?: string; name?: string; description?: string }): PluginKind {
  // Name/id first (most specific), then the description.
  const head = `${meta.id ?? ""} ${meta.name ?? ""}`.replace(/[-_]/g, " ");
  for (const [kind, re] of RULES) if (re.test(head)) return kind;
  const body = meta.description ?? "";
  for (const [kind, re] of RULES) if (re.test(body)) return kind;
  return "other";
}

/** Group items by kind, in PLUGIN_KINDS order, dropping empty kinds. */
export function groupByPluginKind<T>(
  items: readonly T[],
  kindOf: (item: T) => PluginKind,
): { id: PluginKind; label: string; items: T[] }[] {
  return PLUGIN_KINDS.map((k) => ({ ...k, items: items.filter((i) => kindOf(i) === k.id) })).filter(
    (g) => g.items.length > 0,
  );
}
