/**
 * Provider registry: categories, lazy cached loading, cross-provider search,
 * recents and pins. No DOM — unit-tested in registry.test.ts.
 */
import { rankItems, type RankedItem } from "./fuzzy";
import type {
  CommandCategory,
  CommandItem,
  CommandProvider,
  ProviderContext,
  ProviderState,
  TriggerChar,
} from "./types";

export const DEFAULT_TTL_MS = 60_000;
const SEARCH_TTL_MS = 30_000;
const MAX_RECENTS = 8;
const MAX_PINS = 12;
export const RECENTS_KEY = "infinibot.commandModal.recents.v1";
export const PINS_KEY = "infinibot.commandModal.pins.v1";

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function memoryStore(): KeyValueStore {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

function defaultStore(): KeyValueStore {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    /* private mode */
  }
  return memoryStore();
}

/** What survives in recents/pins (functions + provider data dropped). */
export type StoredItem = Omit<CommandItem, "data">;

function strip(item: CommandItem): StoredItem {
  const { data: _data, ...rest } = item;
  return rest;
}

export class CommandRegistry {
  private categories: CommandCategory[] = [];
  private providers = new Map<string, CommandProvider>();
  private state = new Map<string, ProviderState>();
  private inflight = new Map<string, Promise<ProviderState>>();
  private searchCache = new Map<string, { at: number; items: CommandItem[] }>();
  private listeners = new Set<() => void>();
  readonly store: KeyValueStore;
  now: () => number = () => Date.now();
  /** Composer surface the modal is open on (`data-ib-composer`). */
  private surface = "";

  constructor(store?: KeyValueStore) {
    this.store = store ?? defaultStore();
  }

  // ── registration ────────────────────────────────────────────────
  registerCategory(cat: CommandCategory): void {
    this.categories = [...this.categories.filter((c) => c.id !== cat.id), cat];
  }

  registerProvider(p: CommandProvider): void {
    this.providers.set(p.id, p);
    this.state.delete(p.id);
  }

  listCategories(trigger: TriggerChar = "/"): CommandCategory[] {
    return this.categories.filter((c) => c.triggers.includes(trigger));
  }

  getCategory(id: string): CommandCategory | undefined {
    return this.categories.find((c) => c.id === id);
  }

  /** Surface-scoped providers (e.g. webchat-only `/cli` routes) hide elsewhere. */
  setSurface(surface: string): void {
    this.surface = surface;
  }

  private visible(p: CommandProvider | undefined): boolean {
    return Boolean(p) && (!p!.surfaces || p!.surfaces.includes(this.surface));
  }

  providersFor(categoryId: string): CommandProvider[] {
    return [...this.providers.values()].filter((p) => p.categoryId === categoryId && this.visible(p));
  }

  getProvider(id: string): CommandProvider | undefined {
    return this.providers.get(id);
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        /* listener errors never break loading */
      }
    }
  }

  // ── loading ─────────────────────────────────────────────────────
  providerState(id: string): ProviderState {
    return this.state.get(id) ?? { status: "idle", items: [] };
  }

  isFresh(id: string): boolean {
    const p = this.providers.get(id);
    const s = this.state.get(id);
    if (!p || !s || s.status !== "ready" || !s.loadedAt) return false;
    return this.now() - s.loadedAt < (p.ttlMs ?? DEFAULT_TTL_MS);
  }

  /** Load (or reuse the cached / in-flight) list for one provider. */
  async load(id: string, ctx: ProviderContext, force = false): Promise<ProviderState> {
    const p = this.providers.get(id);
    if (!p?.load) return this.providerState(id);
    if (!force && this.isFresh(id)) return this.providerState(id);
    const running = this.inflight.get(id);
    if (running) return running;
    const prev = this.state.get(id);
    // Stale-while-revalidate: keep showing the old items while refreshing.
    this.state.set(id, { status: "loading", items: prev?.items ?? [], loadedAt: prev?.loadedAt });
    this.emit();
    const job = (async (): Promise<ProviderState> => {
      try {
        const items = await p.load!(ctx);
        const next: ProviderState = { status: "ready", items, loadedAt: this.now() };
        this.state.set(id, next);
        return next;
      } catch (err) {
        const next: ProviderState = {
          status: "error",
          items: prev?.items ?? [],
          error: err instanceof Error ? err.message : String(err),
          loadedAt: prev?.loadedAt,
        };
        this.state.set(id, next);
        return next;
      } finally {
        this.inflight.delete(id);
        this.emit();
      }
    })();
    this.inflight.set(id, job);
    return job;
  }

  async loadCategory(categoryId: string, ctx: ProviderContext, force = false): Promise<void> {
    await Promise.all(this.providersFor(categoryId).map((p) => this.load(p.id, ctx, force)));
  }

  /** Query-only sources (files, KG, memory). Cached per (provider, query). */
  async searchProvider(id: string, ctx: ProviderContext, query: string): Promise<CommandItem[]> {
    const p = this.providers.get(id);
    const q = query.trim();
    if (!p?.search || q.length < 2) return [];
    const key = `${id}\u0000${q.toLowerCase()}`;
    const hit = this.searchCache.get(key);
    if (hit && this.now() - hit.at < SEARCH_TTL_MS) return hit.items;
    const items = await p.search(ctx, q);
    this.searchCache.set(key, { at: this.now(), items });
    if (this.searchCache.size > 200) {
      const first = this.searchCache.keys().next().value;
      if (first !== undefined) this.searchCache.delete(first);
    }
    return items;
  }

  cachedSearch(id: string, query: string): CommandItem[] | null {
    const hit = this.searchCache.get(`${id}\u0000${query.trim().toLowerCase()}`);
    return hit ? hit.items : null;
  }

  invalidate(id?: string): void {
    if (id) this.state.delete(id);
    else this.state.clear();
    this.searchCache.clear();
  }

  // ── search ──────────────────────────────────────────────────────
  /** Every loaded item in a category (optionally one provider). */
  itemsIn(categoryId: string, filter = "all", query = ""): CommandItem[] {
    const out: CommandItem[] = [];
    for (const p of this.providersFor(categoryId)) {
      if (filter !== "all" && p.id !== filter) continue;
      out.push(...this.providerState(p.id).items);
      if (query) out.push(...(this.cachedSearch(p.id, query) ?? []));
    }
    return dedupe(out);
  }

  /** Fuzzy search inside a category. */
  searchCategory(categoryId: string, query: string, filter = "all", limit = 200): RankedItem[] {
    return rankItems(query, this.itemsIn(categoryId, filter, query), limit);
  }

  /** Fuzzy search across every category open to this trigger. */
  searchAll(query: string, trigger: TriggerChar = "/", limit = 60): RankedItem[] {
    const cats = new Set(this.listCategories(trigger).map((c) => c.id));
    const items: CommandItem[] = [];
    for (const p of this.providers.values()) {
      if (!cats.has(p.categoryId) || !this.visible(p)) continue;
      items.push(...this.providerState(p.id).items);
      items.push(...(this.cachedSearch(p.id, query) ?? []));
    }
    return rankItems(query, dedupe(items), limit);
  }

  // ── recents + pins ──────────────────────────────────────────────
  private readList(key: string): StoredItem[] {
    try {
      const raw = this.store.getItem(key);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed)
        ? (parsed.filter((x) => x && typeof x === "object" && typeof (x as StoredItem).key === "string") as StoredItem[])
        : [];
    } catch {
      return [];
    }
  }

  private writeList(key: string, list: StoredItem[]): void {
    try {
      this.store.setItem(key, JSON.stringify(list));
    } catch {
      /* quota */
    }
  }

  recents(trigger: TriggerChar = "/"): StoredItem[] {
    return this.readList(RECENTS_KEY).filter((i) => (trigger === "/" || i.kind !== "command") && this.storedVisible(i));
  }

  pins(trigger: TriggerChar = "/"): StoredItem[] {
    return this.readList(PINS_KEY).filter((i) => (trigger === "/" || i.kind !== "command") && this.storedVisible(i));
  }

  private storedVisible(i: StoredItem): boolean {
    const p = this.providers.get(i.providerId);
    return !p || this.visible(p);
  }

  isPinned(key: string): boolean {
    return this.readList(PINS_KEY).some((i) => i.key === key);
  }

  recordUse(item: CommandItem): void {
    if (item.kind === "category") return;
    const list = this.readList(RECENTS_KEY).filter((i) => i.key !== item.key);
    list.unshift({ ...strip(item), updatedAt: item.updatedAt });
    this.writeList(RECENTS_KEY, list.slice(0, MAX_RECENTS));
    this.emit();
  }

  togglePin(item: CommandItem): boolean {
    if (item.kind === "category") return false;
    const list = this.readList(PINS_KEY);
    const at = list.findIndex((i) => i.key === item.key);
    if (at >= 0) list.splice(at, 1);
    else list.unshift(strip(item));
    this.writeList(PINS_KEY, list.slice(0, MAX_PINS));
    this.emit();
    return at < 0;
  }
}

function dedupe(items: CommandItem[]): CommandItem[] {
  const seen = new Set<string>();
  const out: CommandItem[] = [];
  for (const i of items) {
    if (seen.has(i.key)) continue;
    seen.add(i.key);
    out.push(i);
  }
  return out;
}
