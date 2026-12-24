/**
 * Agent contacts — UI controller shared by every sidebar that shows the
 * "Agents" section (Simple-mode sidebar, the full-page Chat's sidebar).
 *
 * The pinned list itself lives on the gateway (`agentContacts.*`,
 * src/gateway/server-methods/agent-contacts.ts) so it follows the user across
 * reloads, restarts, browsers and devices. This module keeps ONE in-memory copy
 * per page, applies changes optimistically, listens for `agentContacts.changed`
 * (other tabs/devices), and derives the live status dot from `chat` / `agent`
 * events.
 *
 * Each contact chats in its own stable session, `agent:<id>:contact`
 * (src/shared/agent-contacts/keys.ts), which never appears in the Chats lists.
 */

import {
  agentContactSessionKey,
  agentIdFromContactKey,
  isAgentContactKey,
} from "../../../../src/shared/agent-contacts/keys.js";

export { agentContactSessionKey, agentIdFromContactKey, isAgentContactKey };

export type ContactCategory =
  | "main"
  | "executive"
  | "engineering"
  | "content"
  | "client-relations"
  | "creative"
  | "operations"
  | "research"
  | "custom";

export type AgentCatalogEntry = {
  id: string;
  name: string;
  description?: string;
  category: ContactCategory;
  source: "main" | "roster" | "plugin" | "custom";
  plugin?: string;
  emoji?: string;
  avatarUrl?: string;
  sessionKey: string;
};

export type AgentContactRow = {
  agentId: string;
  label?: string;
  pinnedAt: number;
  sessionKey: string;
  name: string;
  available: boolean;
  readAt: number;
  working: boolean;
  updatedAt: number | null;
  lastMessagePreview?: string;
  lastMessageRole?: "user" | "assistant";
  unread: number;
};

export type AgentContactsState = {
  loaded: boolean;
  /** False when the gateway predates agentContacts.* (section hides). */
  supported: boolean;
  contacts: AgentContactRow[];
  catalog: AgentCatalogEntry[];
};

type Client = {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  subscribe?: (fn: (evt: { event?: string; payload?: unknown }) => void) => () => void;
};

export const AGENT_CONTACTS_EVENT = "agentContacts.changed";

// ── pure helpers (unit-tested) ──────────────────────────────────────────────

/** Drop agent-contact sessions from a Chats list (they live in the Agents section). */
export function withoutContactSessions<T extends { key: string }>(rows: T[]): T[] {
  return rows.filter((r) => !isAgentContactKey(r.key));
}

export const CATEGORY_LABELS: Record<ContactCategory, string> = {
  main: "Main agent",
  executive: "Executive",
  engineering: "Engineering",
  content: "Content & marketing",
  "client-relations": "Client relations",
  creative: "Creative",
  operations: "Operations",
  research: "Research",
  custom: "Your agents",
};

const CATEGORY_ORDER: ContactCategory[] = [
  "main",
  "custom",
  "executive",
  "engineering",
  "content",
  "creative",
  "client-relations",
  "operations",
  "research",
];

export function catalogMatches(a: AgentCatalogEntry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [a.name, a.id, a.description, CATEGORY_LABELS[a.category], a.plugin].some(
    (f) => typeof f === "string" && f.toLowerCase().includes(q),
  );
}

/** Catalog → ordered, non-empty category groups (search applied, names A→Z). */
export function groupCatalog(
  catalog: AgentCatalogEntry[],
  query = "",
): Array<{ id: ContactCategory; label: string; agents: AgentCatalogEntry[] }> {
  const hits = catalog.filter((a) => catalogMatches(a, query));
  return CATEGORY_ORDER.map((id) => ({
    id,
    label: CATEGORY_LABELS[id],
    agents: hits.filter((a) => a.category === id).sort((x, y) => x.name.localeCompare(y.name)),
  })).filter((g) => g.agents.length > 0);
}

/** Selection diff → the pin + unpin calls that apply it in one go. */
export function diffSelection(pinned: string[], selected: Set<string>): { pin: string[]; unpin: string[] } {
  const have = new Set(pinned);
  return {
    pin: [...selected].filter((id) => !have.has(id)),
    unpin: pinned.filter((id) => !selected.has(id)),
  };
}

/** Move `from` to `to` (index into the ordered id list). */
export function moveId(ids: string[], from: string, to: number): string[] {
  const i = ids.indexOf(from);
  if (i < 0) return ids;
  const next = ids.slice();
  next.splice(i, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, from);
  return next;
}

export function contactTitle(c: Pick<AgentContactRow, "label" | "name" | "agentId">): string {
  return c.label?.trim() || c.name || c.agentId;
}

/** Key of the chat open on the full-page Chat route (`…/webchat/<key>`). */
export function chatKeyFromPathname(pathname: string): string | null {
  const m = /\/webchat\/([^/?#]+)\/?$/.exec(pathname);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

// ── controller ──────────────────────────────────────────────────────────────

type Listener = (s: AgentContactsState) => void;

export class AgentContactsController {
  state: AgentContactsState = { loaded: false, supported: true, contacts: [], catalog: [] };
  private client: Client | null = null;
  private unsub: (() => void) | null = null;
  private listeners = new Set<Listener>();
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<void> | null = null;
  /** Bumped by every local mutation: an older in-flight list must not undo it. */
  private gen = 0;
  /** Live working flags from events, layered over the server's snapshot. */
  private live = new Map<string, boolean>();
  constructor(private readonly currentKey: () => string | null = defaultCurrentKey) {}

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  private set(next: Partial<AgentContactsState>): void {
    this.state = { ...this.state, ...next };
    for (const fn of this.listeners) fn(this.state);
  }

  /** Point at a gateway client (idempotent); first attach loads the list. */
  attach(client: Client | null): void {
    if (!client || client === this.client) return;
    this.unsub?.();
    this.client = client;
    this.unsub = client.subscribe?.((evt) => this.onEvent(evt)) ?? null;
    void this.refresh();
  }

  detach(client: Client | null): void {
    if (client && client !== this.client) return;
    this.unsub?.();
    this.unsub = null;
    this.client = null;
  }

  scheduleRefresh(ms = 300): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, ms);
  }

  async refresh(): Promise<void> {
    const c = this.client;
    if (!c) return;
    if (this.inflight) return this.inflight;
    const gen = this.gen;
    this.inflight = (async () => {
      try {
        const res = await c.request<{ contacts?: AgentContactRow[]; catalog?: AgentCatalogEntry[] }>(
          "agentContacts.list",
          {},
        );
        if (gen !== this.gen) {
          this.scheduleRefresh(200);
          return;
        }
        const contacts = (Array.isArray(res?.contacts) ? res.contacts : []).map((r) => this.withLive(r));
        this.set({ loaded: true, supported: true, contacts, catalog: Array.isArray(res?.catalog) ? res.catalog : [] });
        // The open contact chat is being read right now.
        const open = this.currentKey();
        const openRow = contacts.find((r) => r.sessionKey === open);
        if (openRow && openRow.unread > 0) void this.markRead(openRow.agentId);
      } catch (err) {
        const unknown = /unknown method|method not found|not supported/i.test(String((err as Error)?.message ?? err));
        this.set({ loaded: true, supported: !unknown });
        if (!unknown) console.warn("[agent-contacts] list failed", err);
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }

  private withLive(r: AgentContactRow): AgentContactRow {
    const live = this.live.get(r.sessionKey);
    return live === undefined ? r : { ...r, working: live };
  }

  private patchRow(key: string, patch: Partial<AgentContactRow>): void {
    if (!this.state.contacts.some((r) => r.sessionKey === key)) return;
    this.set({ contacts: this.state.contacts.map((r) => (r.sessionKey === key ? { ...r, ...patch } : r)) });
  }

  /** Gateway events: live status dot, unread, cross-device changes. */
  onEvent(evt: { event?: string; payload?: unknown }): void {
    if (evt.event === AGENT_CONTACTS_EVENT) {
      this.scheduleRefresh(150);
      return;
    }
    const p = evt.payload as
      | { sessionKey?: string; state?: string; stream?: string; data?: { phase?: string } }
      | undefined;
    const key = p?.sessionKey;
    if (!key || !isAgentContactKey(key)) return;
    if (evt.event === "chat") {
      if (p.state === "delta") this.setWorking(key, true);
      else if (p.state === "final" || p.state === "error" || p.state === "aborted") {
        this.setWorking(key, false);
        // New reply: refresh preview/time; read it at once when that chat is open.
        const id = agentIdFromContactKey(key);
        if (id && this.currentKey() === key && isPageVisible()) void this.markRead(id);
        this.scheduleRefresh(250);
      }
    } else if (evt.event === "agent" && p.stream === "lifecycle") {
      if (p.data?.phase === "start") this.setWorking(key, true);
      else if (p.data?.phase === "end" || p.data?.phase === "error") this.setWorking(key, false);
    }
  }

  private setWorking(key: string, working: boolean): void {
    this.live.set(key, working);
    const row = this.state.contacts.find((r) => r.sessionKey === key);
    if (row && row.working !== working) this.patchRow(key, { working });
  }

  private async mutate(method: string, params: Record<string, unknown>): Promise<void> {
    const c = this.client;
    if (!c) return;
    this.gen += 1;
    try {
      await c.request(method, params);
    } catch (err) {
      console.warn(`[agent-contacts] ${method} failed`, err);
    } finally {
      await this.refresh();
    }
  }

  private catalogRow(id: string): AgentContactRow | null {
    const a = this.state.catalog.find((x) => x.id === id);
    if (!a) return null;
    return {
      agentId: id,
      pinnedAt: Date.now(),
      sessionKey: a.sessionKey || agentContactSessionKey(id),
      name: a.name,
      available: true,
      readAt: Date.now(),
      working: false,
      updatedAt: null,
      unread: 0,
    };
  }

  /** Pin and unpin in one go (the picker's "Save"). */
  async applySelection(selected: Set<string>): Promise<void> {
    const { pin, unpin } = diffSelection(
      this.state.contacts.map((r) => r.agentId),
      selected,
    );
    if (!pin.length && !unpin.length) return;
    const drop = new Set(unpin);
    const added = pin.map((id) => this.catalogRow(id)).filter((r): r is AgentContactRow => Boolean(r));
    this.set({ contacts: [...this.state.contacts.filter((r) => !drop.has(r.agentId)), ...added] });
    const c = this.client;
    if (!c) return;
    this.gen += 1;
    try {
      if (unpin.length) await c.request("agentContacts.unpin", { agentIds: unpin });
      if (pin.length) await c.request("agentContacts.pin", { agentIds: pin });
    } catch (err) {
      console.warn("[agent-contacts] save failed", err);
    } finally {
      await this.refresh();
    }
  }

  async unpin(agentId: string): Promise<void> {
    this.set({ contacts: this.state.contacts.filter((r) => r.agentId !== agentId) });
    await this.mutate("agentContacts.unpin", { agentIds: [agentId] });
  }

  async reorder(ids: string[]): Promise<void> {
    const byId = new Map(this.state.contacts.map((r) => [r.agentId, r]));
    const next = ids.map((id) => byId.get(id)).filter((r): r is AgentContactRow => Boolean(r));
    for (const r of this.state.contacts) if (!ids.includes(r.agentId)) next.push(r);
    this.set({ contacts: next });
    await this.mutate("agentContacts.reorder", { agentIds: next.map((r) => r.agentId) });
  }

  async rename(agentId: string, label: string): Promise<void> {
    this.set({
      contacts: this.state.contacts.map((r) => (r.agentId === agentId ? { ...r, label: label.trim() || undefined } : r)),
    });
    await this.mutate("agentContacts.update", { agentId, label });
  }

  async markRead(agentId: string): Promise<void> {
    const row = this.state.contacts.find((r) => r.agentId === agentId);
    if (row) this.patchRow(row.sessionKey, { unread: 0, readAt: Date.now() });
    const c = this.client;
    if (!c) return;
    try {
      await c.request("agentContacts.read", { agentId });
    } catch (err) {
      console.warn("[agent-contacts] read failed", err);
    }
  }

  /** Clear the contact's chat history (the contact stays pinned). */
  async clearChat(agentId: string): Promise<void> {
    const key = agentContactSessionKey(agentId);
    this.patchRow(key, { lastMessagePreview: undefined, lastMessageRole: undefined, updatedAt: null, unread: 0 });
    const c = this.client;
    if (!c) return;
    try {
      await c.request("sessions.delete", { key, deleteTranscript: true });
    } catch (err) {
      // Never-used contact: nothing to delete.
      if (!/not found|no session/i.test(String((err as Error)?.message ?? err))) {
        console.warn("[agent-contacts] clear failed", err);
      }
    }
    this.scheduleRefresh(100);
  }
}

function defaultCurrentKey(): string | null {
  try {
    return chatKeyFromPathname(globalThis.location?.pathname ?? "");
  } catch {
    return null;
  }
}

function isPageVisible(): boolean {
  try {
    return globalThis.document?.visibilityState !== "hidden";
  } catch {
    return true;
  }
}

/** The page-wide controller every Agents section shares. */
export const agentContacts = new AgentContactsController();
