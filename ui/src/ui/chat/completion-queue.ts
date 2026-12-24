/**
 * Completion queue: one item per finished sub-agent run, shown as a badge +
 * panel in the chat. Non-blocking — nothing here opens a modal or steals
 * focus. Items stay until dismissed (or are marked read); the queue survives a
 * reload via localStorage. Newest first.
 *
 * Items come from the hidden announce turn (chat/subagent-announce-marker.ts)
 * when a chat thread renders it. Ids the owner already saw are remembered so a
 * history reload never re-queues a dismissed run.
 */

import type { AnnouncePayload, AnnounceStatus } from "./subagent-announce-marker";

export const COMPLETION_QUEUE_KEY = "infinibot.chat.completionQueue.v1";
/** Items kept (oldest dropped past this). */
export const COMPLETION_QUEUE_MAX = 100;
/** Items the panel lists before "Show N more". */
export const COMPLETION_QUEUE_VISIBLE = 5;
/** Announces older than this (e.g. a long history scrolling in) are not queued. */
export const COMPLETION_QUEUE_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const SEEN_MAX = 500;

export type CompletionItem = {
  id: string;
  runId?: string;
  title: string;
  status: AnnounceStatus;
  findings?: string;
  runtime?: string;
  endedAt: number;
  read: boolean;
};

type Persisted = { items: CompletionItem[]; seen: string[] };
type StorageLike = Pick<Storage, "getItem" | "setItem">;

export function completionItemId(p: AnnouncePayload, fallbackTs: number): string {
  return p.runId ? `run:${p.runId}` : `t:${p.title}:${p.endedAt ?? fallbackTs}`;
}

export class CompletionQueue {
  private items: CompletionItem[] = [];
  private seen = new Set<string>();
  private listeners = new Set<() => void>();

  constructor(private readonly storage: StorageLike | null | undefined) {
    this.load();
  }

  private load() {
    try {
      const raw = JSON.parse(this.storage?.getItem(COMPLETION_QUEUE_KEY) ?? "null") as Partial<Persisted> | null;
      if (raw && Array.isArray(raw.items)) {
        this.items = raw.items.filter((i): i is CompletionItem => Boolean(i && typeof i.id === "string" && typeof i.title === "string"));
      }
      if (raw && Array.isArray(raw.seen)) this.seen = new Set(raw.seen.filter((s) => typeof s === "string"));
    } catch {
      /* corrupt: start empty */
    }
  }

  private save() {
    try {
      const seen = [...this.seen].slice(-SEEN_MAX);
      this.seen = new Set(seen);
      this.storage?.setItem(COMPLETION_QUEUE_KEY, JSON.stringify({ items: this.items, seen } satisfies Persisted));
    } catch {
      /* storage blocked */
    }
    for (const fn of this.listeners) fn();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Re-read storage (another tab changed it). */
  reload() {
    this.load();
    for (const fn of this.listeners) fn();
  }

  list(): readonly CompletionItem[] {
    return this.items;
  }

  get unreadCount(): number {
    return this.items.reduce((n, i) => n + (i.read ? 0 : 1), 0);
  }

  get(id: string): CompletionItem | undefined {
    return this.items.find((i) => i.id === id);
  }

  /** Queue a finished run. Returns false when already seen, too old or invalid. */
  add(p: AnnouncePayload, opts: { now?: number; messageTs?: number } = {}): boolean {
    const now = opts.now ?? Date.now();
    const endedAt = p.endedAt ?? opts.messageTs ?? now;
    const id = completionItemId(p, endedAt);
    if (this.seen.has(id) || this.items.some((i) => i.id === id)) return false;
    if (now - endedAt > COMPLETION_QUEUE_MAX_AGE_MS) {
      this.seen.add(id);
      return false;
    }
    this.seen.add(id);
    const item: CompletionItem = {
      id,
      runId: p.runId,
      title: p.title,
      status: p.status,
      findings: p.findings,
      runtime: p.runtime,
      endedAt,
      read: false,
    };
    this.items = [item, ...this.items].sort((a, b) => b.endedAt - a.endedAt).slice(0, COMPLETION_QUEUE_MAX);
    this.save();
    return true;
  }

  markRead(id: string) {
    const it = this.items.find((i) => i.id === id);
    if (!it || it.read) return;
    this.items = this.items.map((i) => (i.id === id ? { ...i, read: true } : i));
    this.save();
  }

  markAllRead() {
    if (!this.items.some((i) => !i.read)) return;
    this.items = this.items.map((i) => ({ ...i, read: true }));
    this.save();
  }

  dismiss(id: string) {
    const before = this.items.length;
    this.items = this.items.filter((i) => i.id !== id);
    if (this.items.length !== before) this.save();
  }

  clear() {
    if (!this.items.length) return;
    this.items = [];
    this.save();
  }
}

let shared: CompletionQueue | null = null;

/** The browser-wide queue (one per page; storage events keep tabs in sync). */
export function completionQueue(): CompletionQueue {
  if (!shared) {
    shared = new CompletionQueue(globalThis.localStorage);
    globalThis.addEventListener?.("storage", (e: StorageEvent) => {
      if (e.key === COMPLETION_QUEUE_KEY) shared?.reload();
    });
  }
  return shared;
}

const processed = new WeakSet<object>();

/**
 * Feed a rendered history message. Announce turns queue one item per run;
 * each message object is processed once.
 */
export function noteChatMessageForQueue(
  message: unknown,
  parse: (m: unknown) => AnnouncePayload[],
  queue: CompletionQueue = completionQueue(),
): void {
  if (!message || typeof message !== "object" || processed.has(message)) return;
  processed.add(message);
  const ts = (message as { timestamp?: unknown }).timestamp;
  const messageTs = typeof ts === "number" ? ts : typeof ts === "string" ? Date.parse(ts) || undefined : undefined;
  for (const p of parse(message)) queue.add(p, { messageTs });
}
