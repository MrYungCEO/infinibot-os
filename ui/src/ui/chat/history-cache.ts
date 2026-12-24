/**
 * Chat history speed: page-first loading, scroll-back paging and a
 * session-switch cache, shared by every surface that renders `chatMessages`
 * through controllers/chat.ts (sidebar /webchat, the app chat, simple mode,
 * contacts).
 *
 * Every message that came from the transcript is tagged with `__hi`, its
 * absolute transcript index (chat.history `startIndex` + offset). Indices are
 * stable (transcripts are append-only), so pages can be stitched together and
 * de-duplicated exactly: a fresh page owns every index ≥ its startIndex, older
 * cached/scrolled-back rows keep the indices below it, and local rows (an
 * optimistic send, a streamed reply) have no `__hi` and go through the
 * existing id/content merge.
 */

/** Messages in the first page painted on open. */
export const HISTORY_FIRST_PAGE = 80;
/** Messages per scroll-back page. */
export const HISTORY_OLDER_PAGE = 120;
/** Sessions kept for instant re-open. */
export const HISTORY_CACHE_LIMIT = 16;

export type HistoryCacheEntry = {
  sessionId?: string;
  /** Normalized, `__hi`-tagged messages as last shown. */
  messages: unknown[];
  /** Absolute index of the oldest cached transcript row. */
  start: number;
  /** Transcript length at the last fetch. */
  end: number;
  hasMore: boolean;
  thinkingLevel: string | null;
  /** Set when a live event says the session changed since it was cached. */
  stale?: boolean;
  at: number;
};

const cache = new Map<string, HistoryCacheEntry>();

export function getHistoryCache(key: string): HistoryCacheEntry | undefined {
  const hit = cache.get(key);
  if (!hit) return undefined;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

export function putHistoryCache(key: string, entry: HistoryCacheEntry): void {
  if (!key) return;
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > HISTORY_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** A live event touched this session: the next open revalidates (it always does). */
export function markHistoryStale(key: string): void {
  const hit = cache.get(key);
  if (hit) hit.stale = true;
}

export function dropHistoryCache(key?: string): void {
  if (key === undefined) cache.clear();
  else cache.delete(key);
}

export function historyIndexOf(msg: unknown): number | undefined {
  if (!msg || typeof msg !== "object") return undefined;
  const v = (msg as { __hi?: unknown }).__hi;
  return typeof v === "number" ? v : undefined;
}

/** Tag a page's (already normalized) messages with their absolute indices. */
export function tagHistoryRows<T>(messages: T[], startIndex: number): T[] {
  messages.forEach((m, i) => {
    if (m && typeof m === "object") (m as { __hi?: number }).__hi = startIndex + i;
  });
  return messages;
}

/**
 * Which of the currently shown rows survive a fresh newest page.
 *
 * - rows at an index the fresh page covers are replaced by it (no duplicates,
 *   picks up edits such as a resolved placeholder);
 * - older indexed rows stay (cached / scrolled-back pages) unless there is a
 *   gap (more new messages than one page) or the transcript was reset (other
 *   sessionId, or shorter than before) — then they go;
 * - local rows without an index are always handed to the id/content merge.
 */
export function keepRowsForFreshPage(
  existing: unknown[],
  page: { startIndex: number; total: number; sessionId?: string },
  known: { end?: number; sessionId?: string },
): unknown[] {
  const reset =
    (known.sessionId && page.sessionId && known.sessionId !== page.sessionId) ||
    (typeof known.end === "number" && page.total < known.end);
  const gap = typeof known.end === "number" && page.startIndex > known.end;
  return existing.filter((m) => {
    const hi = historyIndexOf(m);
    if (hi === undefined) return true;
    if (reset || gap) return false;
    return hi < page.startIndex;
  });
}

/** Oldest absolute index among shown rows (the scroll-back cursor). */
export function oldestHistoryIndex(messages: unknown[], fallback: number): number {
  let min = fallback;
  for (const m of messages) {
    const hi = historyIndexOf(m);
    if (hi !== undefined && hi < min) min = hi;
  }
  return min;
}

/**
 * Prepend an older page: rows whose index is already shown are skipped, so a
 * racing reload can never duplicate them.
 */
export function prependOlderPage(existing: unknown[], older: unknown[]): unknown[] {
  const have = new Set<number>();
  for (const m of existing) {
    const hi = historyIndexOf(m);
    if (hi !== undefined) have.add(hi);
  }
  const fresh = older.filter((m) => {
    const hi = historyIndexOf(m);
    return hi === undefined || !have.has(hi);
  });
  return fresh.length ? [...fresh, ...existing] : existing;
}

/** Truncation marker the gateway adds to a compacted tool result. */
export function truncatedInfo(msg: unknown): { chars: number; index: number } | null {
  if (!msg || typeof msg !== "object") return null;
  const t = (msg as { __truncated?: unknown }).__truncated as { chars?: unknown; index?: unknown } | undefined;
  if (!t || typeof t.index !== "number") return null;
  return { chars: typeof t.chars === "number" ? t.chars : 0, index: t.index };
}

/**
 * Does this gateway take chat.history `compact`? Gateways that do advertise
 * `chat.history.message`. true/false when the method list is known, null when
 * it isn't (then callers try compact and fall back once).
 */
export function gatewayTakesCompact(client: unknown): boolean | null {
  const methods = (client as { serverMethods?: ReadonlySet<string> | null } | null)?.serverMethods;
  if (!methods || typeof methods.has !== "function") return null;
  return methods.has("chat.history.message");
}

/** The gateway rejected a param it doesn't know (an older build). */
export function isUnknownParamError(err: unknown, param: string): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err);
  return /unexpected property|additional propert/i.test(msg) && msg.includes(param);
}
