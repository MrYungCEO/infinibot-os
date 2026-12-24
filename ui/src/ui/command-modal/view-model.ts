/**
 * Turns registry state + (level, query, filter, trigger) into the rows the
 * modal renders. Pure — tested in command-modal.test.ts.
 */
import { fuzzyScore } from "./fuzzy";
import { ROOT } from "./nav";
import type { CommandRegistry } from "./registry";
import type { CommandItem, ProviderStatus, TriggerChar } from "./types";

export interface ViewSection {
  id: string;
  label: string;
  rows: CommandItem[];
  status?: ProviderStatus;
  error?: string;
  /** Provider id (drilled sections) — for retry. */
  providerId?: string;
}

export interface ViewFilter {
  id: string;
  label: string;
  count: number;
}

export interface ViewModel {
  sections: ViewSection[];
  /** Flattened selectable rows in display order. */
  rows: CommandItem[];
  filters: ViewFilter[];
  loading: boolean;
}

export interface ViewInput {
  level: string;
  query: string;
  filter: string;
  trigger: TriggerChar;
}

const PER_SOURCE = 40;

export function categoryRow(reg: CommandRegistry, id: string): CommandItem | null {
  const c = reg.getCategory(id);
  if (!c) return null;
  const count = reg.providersFor(id).reduce((n, p) => n + reg.providerState(p.id).items.length, 0);
  return {
    key: `cat:${c.id}`,
    kind: "category",
    providerId: "categories",
    title: c.label,
    subtitle: c.description,
    description: c.description,
    icon: c.icon,
    categoryId: c.id,
    badge: count ? String(count) : undefined,
  };
}

export function buildView(reg: CommandRegistry, input: ViewInput): ViewModel {
  const q = input.query.trim();
  const sections: ViewSection[] = [];
  let loading = false;
  let filters: ViewFilter[] = [];

  if (input.level === ROOT) {
    const cats = reg
      .listCategories(input.trigger)
      .map((c) => categoryRow(reg, c.id))
      .filter((r): r is CommandItem => Boolean(r));
    for (const c of reg.listCategories(input.trigger)) {
      for (const p of reg.providersFor(c.id)) if (reg.providerState(p.id).status === "loading") loading = true;
    }
    if (!q) {
      const pins = reg.pins(input.trigger) as CommandItem[];
      const pinned = new Set(pins.map((p) => p.key));
      const recents = (reg.recents(input.trigger) as CommandItem[]).filter((r) => !pinned.has(r.key)).slice(0, 5);
      if (pins.length) sections.push({ id: "pinned", label: "Pinned", rows: pins });
      if (recents.length) sections.push({ id: "recent", label: "Recent", rows: recents });
      sections.push({ id: "browse", label: "Browse", rows: cats });
    } else {
      const matchedCats = cats
        .map((c) => ({ c, m: fuzzyScore(q, c.title) }))
        .filter((x) => x.m && x.m.score >= 300)
        .sort((a, b) => b.m!.score - a.m!.score)
        .map((x) => x.c);
      const hits = reg.searchAll(q, input.trigger, 40).map((r) => r.item);
      if (matchedCats.length) sections.push({ id: "categories", label: "Categories", rows: matchedCats });
      // "/" is the command key: matching commands lead, data follows.
      const cmdHits = hits.filter((h) => h.kind === "command");
      const dataHits = hits.filter((h) => h.kind !== "command");
      if (cmdHits.length) sections.push({ id: "command-matches", label: "Commands", rows: cmdHits });
      sections.push({ id: "matches", label: cmdHits.length ? "Also matching" : "Best matches", rows: dataHits });
    }
  } else {
    const providers = reg.providersFor(input.level);
    filters = [
      { id: "all", label: "All", count: 0 },
      ...providers.map((p) => ({ id: p.id, label: p.label, count: reg.providerState(p.id).items.length + (q ? (reg.cachedSearch(p.id, q)?.length ?? 0) : 0) })),
    ];
    filters[0].count = filters.slice(1).reduce((n, f) => n + f.count, 0);
    const active = input.filter === "all" ? providers : providers.filter((p) => p.id === input.filter);
    for (const p of active) if (reg.providerState(p.id).status === "loading") loading = true;

    if (!q) {
      for (const p of active) {
        const s = reg.providerState(p.id);
        if (!p.load) continue; // query-only sources appear once the user types
        const rows = input.filter === "all" ? s.items.slice(0, PER_SOURCE) : s.items;
        sections.push({ id: p.id, label: p.label, rows, status: s.status, error: s.error, providerId: p.id });
      }
      // Hint rows for query-only sources (files search, KG, memory).
      const searchOnly = active.filter((p) => !p.load && p.search).map((p) => p.label);
      if (searchOnly.length && sections.every((s) => !s.rows.length && s.status !== "loading")) {
        sections.push({ id: "type-to-search", label: `Type to search ${searchOnly.join(", ").toLowerCase()}`, rows: [] });
      }
    } else {
      const ranked = reg.searchCategory(input.level, q, input.filter).map((r) => r.item);
      const errs = active.filter((p) => reg.providerState(p.id).status === "error");
      sections.push({ id: "results", label: "Results", rows: ranked });
      for (const p of errs) {
        const s = reg.providerState(p.id);
        sections.push({ id: `err:${p.id}`, label: p.label, rows: [], status: "error", error: s.error, providerId: p.id });
      }
    }
  }

  const rows: CommandItem[] = [];
  const seen = new Set<string>();
  for (const s of sections) {
    s.rows = s.rows.filter((r) => {
      if (seen.has(r.key)) return false;
      seen.add(r.key);
      return true;
    });
    rows.push(...s.rows);
  }
  return { sections, rows, filters, loading };
}

/** Human label for an item's source (right-hand badge in mixed lists). */
export function sourceLabel(reg: CommandRegistry, item: CommandItem): string {
  if (item.kind === "category") return "";
  if (item.kind === "command") return "Command";
  return reg.getProvider(item.providerId)?.label ?? item.kind;
}
