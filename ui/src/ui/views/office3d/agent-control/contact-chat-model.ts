/**
 * Office agent Chat tab — pure model for the agent's ONE stable contact
 * session (`agent:<id>:contact`, the same session the sidebar 1:1 agent chat
 * opens). Unit-tested; the element (contact-chat.ts) only wires it to the
 * gateway.
 */

export interface ContactStream {
  /** Live streamed reply text (null when nothing is streaming). */
  stream: string | null;
  /** A turn is in flight (our send, or any other surface's — e.g. a voice note). */
  busy: boolean;
  error: string | null;
}

export const IDLE_STREAM: ContactStream = { stream: null, busy: false, error: null };

export type ChatEventPayload = {
  sessionKey?: unknown;
  state?: unknown;
  message?: unknown;
  errorMessage?: unknown;
};

/**
 * Fold one gateway `chat` event into the stream state. `reload` = re-read
 * chat.history (a turn finished — ours or one sent from another surface such
 * as the sidebar, the Chat page or the proximity-voice branch).
 */
export function applyChatEvent(
  prev: ContactStream,
  payload: ChatEventPayload | null | undefined,
  sessionKey: string,
  extractText: (message: unknown) => string | null | undefined,
): { next: ContactStream; reload: boolean } {
  if (!payload || payload.sessionKey !== sessionKey) return { next: prev, reload: false };
  const state = String(payload.state ?? "");
  if (state === "delta") {
    const text = extractText(payload.message) ?? "";
    // Deltas carry the full text so far; never let an out-of-order shorter one rewind it.
    if (!text || (prev.stream && text.length < prev.stream.length)) return { next: { ...prev, busy: true }, reload: false };
    return { next: { stream: text, busy: true, error: null }, reload: false };
  }
  if (state === "final") return { next: { stream: null, busy: false, error: null }, reload: true };
  if (state === "aborted") return { next: { stream: null, busy: false, error: null }, reload: true };
  if (state === "error") {
    const msg = typeof payload.errorMessage === "string" && payload.errorMessage ? payload.errorMessage : "The agent hit an error";
    return { next: { stream: null, busy: false, error: msg }, reload: true };
  }
  // Any other chat event for this session (e.g. a user/voice turn appended elsewhere).
  return { next: { ...prev, busy: state === "started" || prev.busy }, reload: true };
}

/** Drop the optimistic message once history contains it. */
export function pendingResolved(pending: string | null, history: readonly unknown[], textOf: (m: unknown) => string): boolean {
  if (!pending) return true;
  const probe = pending.trim().slice(0, 60);
  return history.some((m) => (m as { role?: string })?.role === "user" && textOf(m).includes(probe));
}

/** Per-agent history cache so reopening an agent shows its conversation instantly. */
export class HistoryCache<T> {
  private map = new Map<string, T[]>();
  constructor(private readonly max = 24) {}
  get(key: string): T[] | undefined {
    return this.map.get(key);
  }
  set(key: string, rows: T[]): void {
    this.map.delete(key);
    this.map.set(key, rows);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
}
