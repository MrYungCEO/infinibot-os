/**
 * useStickToBottom — wires scroll-follow.js to a (non-inverted) FlatList.
 *
 *   const follow = useStickToBottom({ items, resetKey, isOwn, onNearTop });
 *   <FlatList ref={follow.listRef} {...follow.listProps} … />
 *   <JumpToBottomButton visible={follow.showJump} unread={follow.unread} onPress={follow.jump} />
 *
 * - Opens every session at the latest message (hidden until it got there,
 *   so the top of the transcript never flashes).
 * - Pinned: new / streaming content and layout changes (composer, keyboard,
 *   app resume) keep it at the end. Un-pinned: nothing yanks the reader;
 *   arrivals are counted instead.
 * - Older pages prepended while reading keep the position: native uses
 *   maintainVisibleContentPosition, web re-anchors the offset by the
 *   content-height delta (react-native-web has no MVCP).
 * - "End" means the real end of the scroll content (incl. bottom padding),
 *   not VirtualizedList.scrollToEnd's estimate of the last row.
 * - Never scrolls under a finger or a coasting fling (a programmatic scroll
 *   mid-gesture fights the finger and kills iOS momentum — owner bug 11-14
 *   "glitchy scrolling"): a pin that was due runs once the gesture settles.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import {
  anchoredOffset, initialFollow, isAtBottom, isNearTop, jumpToBottom, onItemsChanged, onScrollMetrics,
} from './scroll-follow';

const IS_WEB = Platform.OS === 'web';
const ANCHOR_MS = 2500;
const ANCHOR_ZONE_PX = 1500;

// Web: the row ([data-turn-key]) at the top of the viewport + its offset.
function topRowOf(node) {
  if (!node?.querySelectorAll) return null;
  const top = node.getBoundingClientRect().top;
  for (const el of node.querySelectorAll('[data-turn-key]')) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.bottom > top + 1) return { key: el.getAttribute('data-turn-key'), dy: r.top - top };
  }
  return null;
}
// Opt-in trace for the e2e (window.__IB_STICK_DEBUG = []): no cost when unset.
function trace(ev) {
  const buf = IS_WEB ? globalThis.__IB_STICK_DEBUG : null;
  if (Array.isArray(buf) && buf.length < 400) buf.push({ t: Date.now(), ...ev });
}
// The anchor row isn't rendered (the virtualized window is index-based and a
// big prepend moved it out): scroll toward it from the nearest rendered row,
// index distance × the measured average row height. Next frames render rows
// around the new offset; once the anchor row exists it is snapped exactly.
function steerToward(node, a) {
  const target = a.index.get(a.row.key);
  if (target === undefined) return null;
  const rows = node.querySelectorAll('[data-turn-key]');
  if (!rows.length) return null;
  let best = null;
  let bestIdx = -1;
  for (const el of rows) {
    const i = a.index.get(el.getAttribute('data-turn-key'));
    if (i !== undefined && (best === null || Math.abs(i - target) < Math.abs(bestIdx - target))) { best = el; bestIdx = i; }
  }
  if (!best) return null;
  const first = rows[0].getBoundingClientRect();
  const last = rows[rows.length - 1].getBoundingClientRect();
  const avg = Math.max(40, (last.bottom - first.top) / rows.length);
  const bestTop = best.getBoundingClientRect().top - node.getBoundingClientRect().top;
  return Math.max(0, node.scrollTop + bestTop + (target - bestIdx) * avg - a.row.dy);
}
function rowByKey(node, key) {
  for (const el of node.querySelectorAll('[data-turn-key]')) if (el.getAttribute('data-turn-key') === key) return el;
  return null;
}
const NATIVE_MVCP = IS_WEB ? undefined : { minIndexForVisible: 0 };
/** After a finger lifts / a wheel tick: a fling may still be coasting. */
const GESTURE_GRACE_MS = 160;

function defaultId(item) { return item?.id; }

export function useStickToBottom({ items, resetKey, getId = defaultId, isOwn, onNearTop, enabled = true }) {
  const listRef = useRef(null);
  const st = useRef(initialFollow());
  const [view, setView] = useState({ pinned: true, unread: 0 });
  const [settled, setSettled] = useState(false);
  const metrics = useRef({ y: 0, h: 0, vh: 0 });
  const anchor = useRef(null);
  const topRow = useRef(null);
  const nearTopAsked = useRef(0);
  const onNearTopRef = useRef(onNearTop);
  onNearTopRef.current = onNearTop;
  // The reader's own gesture: finger down, fling coasting, wheel ticking.
  const gesture = useRef({ dragging: false, momentum: false, until: 0, pending: false, timer: null, node: null });
  const userActive = () => {
    const g = gesture.current;
    return g.dragging || g.momentum || Date.now() < g.until;
  };

  const sync = useCallback(() => {
    const { pinned, unread } = st.current;
    setView((v) => (v.pinned === pinned && v.unread === unread ? v : { pinned, unread }));
  }, []);

  const scrollToEnd = useCallback((animated = false) => {
    const list = listRef.current;
    if (!list) return;
    if (IS_WEB) {
      // react-native-web replaces the host node's scrollTo/scrollToEnd with the
      // RN signature ({x, y, animated}); its scrollToEnd goes to scrollHeight —
      // the real end incl. bottom padding. A DOM-style {top, behavior} call
      // would be silently ignored (that was the "opens at the top" bug).
      const node = list.getScrollableNode?.();
      if (node && typeof node.scrollToEnd === 'function') { node.scrollToEnd({ animated }); return; }
      if (node) { node.scrollTop = node.scrollHeight; return; }
    } else {
      const sv = list.getNativeScrollRef?.();
      if (sv?.scrollToEnd) { sv.scrollToEnd({ animated }); return; }
    }
    list.scrollToEnd?.({ animated });
  }, []);

  // Scroll to the end unless the reader's finger / fling is moving the list;
  // then once it settles (if still pinned — a drag up un-pins on the way).
  const pinToEnd = useCallback((animated = false) => {
    const g = gesture.current;
    if (!userActive()) {
      g.pending = false;
      scrollToEnd(animated);
      return;
    }
    g.pending = true;
    if (g.timer) return;
    const check = () => {
      g.timer = null;
      if (!g.pending) return;
      if (userActive()) { g.timer = setTimeout(check, Math.max(40, g.until - Date.now() + 10)); return; }
      g.pending = false;
      if (st.current.pinned) scrollToEnd(false);
    };
    g.timer = setTimeout(check, Math.max(40, g.until - Date.now() + 10));
  }, [scrollToEnd]); // eslint-disable-line react-hooks/exhaustive-deps
  const gestureEnded = useCallback((grace = GESTURE_GRACE_MS) => {
    const g = gesture.current;
    g.until = Math.max(g.until, Date.now() + grace);
    if (g.pending && st.current.pinned) pinToEnd(false);
  }, [pinToEnd]);
  useEffect(() => () => { if (gesture.current.timer) clearTimeout(gesture.current.timer); }, []);
  // Web (react-native-web has no drag/momentum events): watch the DOM scroller.
  const bindWebGestures = useCallback(() => {
    if (!IS_WEB) return;
    const node = listRef.current?.getScrollableNode?.();
    const g = gesture.current;
    if (!node || g.node === node || typeof node.addEventListener !== 'function') return;
    g.node = node;
    node.addEventListener('touchstart', () => { g.dragging = true; }, { passive: true });
    const end = () => { g.dragging = false; gestureEnded(); };
    node.addEventListener('touchend', end, { passive: true });
    node.addEventListener('touchcancel', end, { passive: true });
    node.addEventListener('wheel', () => { g.until = Date.now() + GESTURE_GRACE_MS + 60; }, { passive: true });
    // Inertial scrolling keeps firing scroll events after touchend: extend.
    node.addEventListener('scroll', () => {
      if (!g.dragging && Date.now() < g.until + GESTURE_GRACE_MS) g.until = Date.now() + GESTURE_GRACE_MS;
    }, { passive: true });
  }, [gestureEnded]);

  // New session / filter → start pinned.
  useEffect(() => {
    st.current = initialFollow();
    anchor.current = null;
    sync();
  }, [resetKey, sync]);

  const ids = useMemo(() => (items || []).map(getId), [items, getId]);
  // Hidden until the first scroll to the end landed (per session, and again
  // when an empty / loading transcript fills), so the top never flashes.
  const hasItems = ids.length > 0;
  useEffect(() => {
    setSettled(false);
    const id = setTimeout(() => setSettled(true), 700);
    return () => clearTimeout(id);
  }, [resetKey, hasItems]);
  useEffect(() => {
    if (!enabled) return;
    const res = onItemsChanged(st.current, ids, (i) => Boolean(isOwn?.(items[i])));
    st.current = res.state;
    trace({ ev: 'items', n: ids.length, scroll: res.scroll, appended: res.appended, prepended: res.prepended, pinned: res.state.pinned, row: topRow.current });
    if (res.scroll === 'end') {
      anchor.current = null;
      requestAnimationFrame(() => pinToEnd(false));
    } else if (res.scroll === 'anchor' && IS_WEB) {
      // Re-anchor on the row the reader was looking at (captured BEFORE the
      // prepend); the content-height delta is only a fallback, as unrendered
      // virtualized rows are estimated. Kept up for a moment while the new
      // rows render and measure.
      anchor.current = {
        row: topRow.current, y: metrics.current.y, h: metrics.current.h, until: Date.now() + ANCHOR_MS,
        index: new Map(ids.map((k, i) => [k, i])),
      };
      const tick = () => {
        if (!anchor.current || Date.now() > anchor.current.until) { anchor.current = null; return; }
        restoreAnchor();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
    sync();
  }, [ids, enabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // Returns true while an anchor is active (handled).
  const restoreAnchor = useCallback(() => {
    const a = anchor.current;
    if (!a || Date.now() > a.until || st.current.pinned) return false;
    const node = listRef.current?.getScrollableNode?.();
    const el = a.row && node ? rowByKey(node, a.row.key) : null;
    trace({ ev: 'restore', key: a.row?.key, found: Boolean(el), top: node?.scrollTop });
    if (el) {
      const diff = (el.getBoundingClientRect().top - node.getBoundingClientRect().top) - a.row.dy;
      if (Math.abs(diff) >= 1) node.scrollTop += diff;
      a.usedRow = true;
    } else if (!a.usedRow && node) {
      const steer = a.row ? steerToward(node, a) : null;
      node.scrollTop = steer ?? anchoredOffset(a, node.scrollHeight);
    } else {
      return true;
    }
    metrics.current.y = node.scrollTop;
    st.current = { ...st.current, lastY: node.scrollTop };
    return true;
  }, []);

  const onContentSizeChange = useCallback((w, h) => {
    metrics.current.h = h;
    if (anchor.current && restoreAnchor()) return;
    anchor.current = null;
    if (st.current.pinned) {
      pinToEnd(false);
      if (!settled && h > 0) requestAnimationFrame(() => requestAnimationFrame(() => setSettled(true)));
    }
  }, [pinToEnd, settled, restoreAnchor]);

  const onScroll = useCallback((e) => {
    const m = e?.nativeEvent;
    if (!m) return;
    metrics.current = { y: m.contentOffset?.y ?? 0, h: m.contentSize?.height ?? 0, vh: m.layoutMeasurement?.height ?? 0 };
    const before = st.current;
    if (anchor.current && Date.now() < anchor.current.until) {
      // Our own re-anchoring scrolls: keep lastY in step, never un-pin/re-pin on them.
      st.current = { ...before, lastY: metrics.current.y };
      return;
    }
    st.current = onScrollMetrics(before, m);
    // Dragged up before a deferred pin ran: drop it.
    if (!st.current.pinned) gesture.current.pending = false;
    if (IS_WEB && metrics.current.y < ANCHOR_ZONE_PX) topRow.current = topRowOf(listRef.current?.getScrollableNode?.());
    if (anchor.current && st.current.pinned) anchor.current = null;
    if (!st.current.pinned && isNearTop(m) && onNearTopRef.current && Date.now() - nearTopAsked.current > 800) {
      nearTopAsked.current = Date.now();
      onNearTopRef.current();
    }
    if (before.pinned !== st.current.pinned || before.unread !== st.current.unread) sync();
  }, [sync]);

  const onLayout = useCallback((e) => {
    metrics.current.vh = e?.nativeEvent?.layout?.height ?? metrics.current.vh;
    bindWebGestures();
    if (st.current.pinned) pinToEnd(false);
  }, [pinToEnd, bindWebGestures]);

  /** Re-pin after outside layout changes (composer / keyboard height). */
  const followIfPinned = useCallback(() => {
    if (st.current.pinned) requestAnimationFrame(() => pinToEnd(false));
  }, [pinToEnd]);

  // Native drag / fling events (iOS + Android).
  const onScrollBeginDrag = useCallback(() => { gesture.current.dragging = true; }, []);
  const onScrollEndDrag = useCallback(() => { gesture.current.dragging = false; gestureEnded(); }, [gestureEnded]);
  const onMomentumScrollBegin = useCallback(() => { gesture.current.momentum = true; }, []);
  const onMomentumScrollEnd = useCallback(() => { gesture.current.momentum = false; gestureEnded(40); }, [gestureEnded]);

  // App resume: if they were at the latest, land there again.
  useEffect(() => {
    const sub = AppState.addEventListener?.('change', (s) => {
      if (s === 'active' && st.current.pinned) {
        pinToEnd(false);
        setTimeout(() => { if (st.current.pinned) pinToEnd(false); }, 300);
      }
    });
    return () => sub?.remove?.();
  }, [pinToEnd]);

  const jump = useCallback(() => {
    st.current = jumpToBottom(st.current);
    anchor.current = null;
    const g = gesture.current;
    g.dragging = false;
    g.momentum = false;
    g.until = 0;
    g.pending = false;
    sync();
    scrollToEnd(true);
  }, [scrollToEnd, sync]);

  return {
    listRef,
    pinned: view.pinned,
    unread: view.unread,
    showJump: enabled && !view.pinned,
    jump,
    followIfPinned,
    atBottom: () => isAtBottom({ contentOffset: { y: metrics.current.y }, contentSize: { height: metrics.current.h }, layoutMeasurement: { height: metrics.current.vh } }),
    listProps: {
      onScroll,
      onContentSizeChange,
      onLayout,
      onScrollBeginDrag,
      onScrollEndDrag,
      onMomentumScrollBegin,
      onMomentumScrollEnd,
      scrollEventThrottle: 32,
      maintainVisibleContentPosition: NATIVE_MVCP,
      style: settled ? undefined : { opacity: 0 },
    },
  };
}
