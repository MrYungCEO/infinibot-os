/**
 * scroll-follow — pure "stick to the latest message" state for chat lists.
 *
 * A non-inverted list that:
 *   - opens at the newest message (pinned = true on every new session),
 *   - stays pinned while new / streaming content arrives,
 *   - un-pins only when the USER scrolls up (offset goes DOWN) — content
 *     growing under a pinned list never un-pins it,
 *   - counts messages that arrived while un-pinned (unread),
 *   - keeps the reading position when older history is prepended.
 *
 * No React here so it can be unit-tested (see scroll-follow.test.js);
 * useStickToBottom.js wires it to a FlatList.
 */

/** Within this many px of the end counts as "at the latest message". */
export const AT_BOTTOM_PX = 80;
/**
 * Scrolling (back) down to within this many px of the end re-pins. Smaller
 * than AT_BOTTOM_PX on purpose: a reader who nudged up 30 px to re-read a line
 * was treated as "still at the bottom" and yanked back by the next streamed
 * token (owner bug 11-14 "glitchy scrolling").
 */
export const REPIN_PX = 24;
/**
 * Offset must drop by more than this to count as the user scrolling up. Kept
 * tiny: a slow drag moves only 1-3 px per scroll event and lastY follows every
 * event, so a 4 px epsilon never saw a slow drag at all.
 */
export const UP_EPSILON_PX = 0.5;
/** Within this many px of the top → ask for older history. */
export const NEAR_TOP_PX = 160;

export function initialFollow() {
  return { pinned: true, unread: 0, lastY: 0, lastH: null, ids: null };
}

export function distanceFromBottom(m) {
  if (!m) return 0;
  const y = m.contentOffset?.y ?? 0;
  const contentH = m.contentSize?.height ?? 0;
  const viewH = m.layoutMeasurement?.height ?? 0;
  return contentH - (y + viewH);
}

export function isAtBottom(m, threshold = AT_BOTTOM_PX) {
  return distanceFromBottom(m) <= threshold;
}

export function isNearTop(m, threshold = NEAR_TOP_PX) {
  return (m?.contentOffset?.y ?? 0) <= threshold;
}

/** A scroll event (user or programmatic). */
export function onScrollMetrics(state, m) {
  const y = m?.contentOffset?.y ?? 0;
  const h = m?.contentSize?.height ?? 0;
  // Only a real upward move un-pins: content growing under us, our own
  // scroll-to-end and prepend anchoring all move the offset down or not at all.
  // Content SHRINKING (a streamed reply replaced by a shorter final message)
  // clamps the offset upward on its own: that is not the reader.
  const shrank = state.lastH != null && h > 0 && h < state.lastH - 0.5;
  const scrolledUp = y < state.lastY - UP_EPSILON_PX && !shrank;
  if (scrolledUp) return { ...state, pinned: false, lastY: y, lastH: h };
  if (isAtBottom(m, REPIN_PX)) return { ...state, pinned: true, unread: 0, lastY: y, lastH: h };
  return { ...state, lastY: y, lastH: h };
}

/** User tapped "Jump to bottom". */
export function jumpToBottom(state) {
  return { ...state, pinned: true, unread: 0 };
}

/**
 * The list's items changed. `ids` = item ids oldest → newest; `isOwnAt(i)`
 * says whether item i was sent by the user (sending always jumps to the end).
 *
 * Returns { state, scroll, appended, prepended } where scroll is
 *   'end'    — scroll to the latest (pinned, first load, own message),
 *   'anchor' — older items were prepended while reading: keep the position,
 *   null     — leave the scroll where it is.
 */
export function onItemsChanged(state, ids, isOwnAt = () => false) {
  const prev = state.ids;
  const next = { ...state, ids };
  if (!prev || !prev.length) {
    // First page of a session (or an empty list filling up): open at the latest.
    return { state: { ...next, pinned: true, unread: 0 }, scroll: ids.length ? 'end' : null, appended: 0, prepended: 0 };
  }
  if (!ids.length) return { state: { ...next, unread: 0 }, scroll: null, appended: 0, prepended: 0 };

  const prevSet = new Set(prev);
  const nextSet = new Set(ids);
  // New items at the tail (walk back until a known id).
  let tailStart = ids.length;
  while (tailStart > 0 && !prevSet.has(ids[tailStart - 1])) tailStart -= 1;
  if (tailStart === 0) {
    // No overlap at all → a different transcript (e.g. re-keyed history).
    return { state: { ...next, unread: 0 }, scroll: state.pinned ? 'end' : null, appended: 0, prepended: 0 };
  }
  const appended = ids.length - tailStart;
  // New items at the head (before the first known id).
  let prepended = 0;
  while (prepended < ids.length && !prevSet.has(ids[prepended])) prepended += 1;
  // A streaming placeholder replaced by its final message is not "new": only
  // removals AFTER the last surviving old item count against arrivals (the
  // newest-page window dropping its oldest rows at the head must not).
  let lastKept = prev.length - 1;
  while (lastKept >= 0 && !nextSet.has(prev[lastKept])) lastKept -= 1;
  const removed = prev.length - 1 - lastKept;

  let own = false;
  for (let i = tailStart; i < ids.length; i += 1) if (isOwnAt(i)) { own = true; break; }
  if (own) return { state: { ...next, pinned: true, unread: 0 }, scroll: 'end', appended, prepended };
  if (state.pinned) return { state: { ...next, unread: 0 }, scroll: 'end', appended, prepended };

  const fresh = Math.max(0, appended - removed);
  return {
    state: { ...next, unread: state.unread + fresh },
    scroll: prepended ? 'anchor' : null,
    appended,
    prepended,
  };
}

/** New scroll offset that keeps the same content in view after a prepend. */
export function anchoredOffset(anchor, newContentHeight) {
  return Math.max(0, anchor.y + (newContentHeight - anchor.h));
}

// Sends made on THIS device (the group transcript has no optimistic rows, so
// "the user's message appeared" can't tell this phone from another device).
const localSends = new Map();
export function noteLocalSend(key, now = Date.now()) {
  if (key) localSends.set(key, now);
}
export function sentLocallyWithin(key, ms = 20000, now = Date.now()) {
  const at = key ? localSends.get(key) : undefined;
  return at !== undefined && now - at <= ms;
}

/**
 * A turn key that survives history paging. Gateway history messages usually
 * carry no id, so buildTurns falls back to `${index}-${timestamp}` — and every
 * index shifts when an older page is prepended or the newest-page window
 * moves. Keyed by role + timestamp instead, the same message keeps its key
 * (list rows aren't remounted, and prepends / arrivals are told apart).
 */
const INDEX_ID = /^\d+-(\d*)$/;
export function stableTurnKey(turn) {
  if (!turn) return '';
  const id = String(turn.id ?? '');
  const m = INDEX_ID.exec(id);
  if (!m) return id;
  const ts = turn.ts ?? (m[1] ? Number(m[1]) : null);
  return ts != null && ts !== '' ? `${turn.role || 'turn'}@${ts}` : id;
}

/** Badge text for the jump button: '', '3', … '99+'. */
export function unreadLabel(n) {
  if (!n || n < 1) return '';
  return n > 99 ? '99+' : String(n);
}
