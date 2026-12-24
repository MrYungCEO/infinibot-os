/**
 * chat-queue — the mobile side of the gateway's per-session message queue
 * (src/gateway/chat-queue.ts). A message sent while the agent is mid-turn is
 * queued by the gateway (`chat.send` → `{ status: "queued" }`) instead of being
 * dropped; the gateway broadcasts `chat.queue` on every change and starts the
 * next item as a run whose runId === item.id (`dispatched`).
 *
 * Pure helpers first (unit-testable), then `useChatQueue`, shared by
 * useChatSync (Chat tab) and useSessionChat (CMO / grid / workspace chats).
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { sameChatSession } from '../user-input/user-input-model';

/** Same words the gateway treats as "stop" (src/gateway/chat-abort.ts). */
const STOP_WORDS = new Set(['/stop', 'stop', 'esc', 'abort', 'wait', 'exit', 'interrupt']);

export function isStopWord(text) {
  return STOP_WORDS.has(String(text || '').trim().toLowerCase());
}

export const EMPTY_QUEUE = Object.freeze({ items: [], paused: false, busy: false });

/** A gateway queue snapshot (list reply or `chat.queue` event) → { items, paused, busy }. */
export function parseQueueSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return EMPTY_QUEUE;
  const items = (Array.isArray(raw.items) ? raw.items : [])
    .filter((it) => it && typeof it.id === 'string')
    .map((it) => ({
      id: it.id,
      message: typeof it.message === 'string' ? it.message : '',
      mode: it.mode || 'queue',
      source: it.source,
      rpc: it.rpc,
      backend: it.backend,
      attachmentCount: Number(it.attachmentCount) || 0,
      createdAt: it.createdAt,
    }));
  return { items, paused: raw.paused === true, busy: raw.busy === true };
}

/** Server items first, then optimistic ones the server has not listed yet. */
export function mergeQueueItems(serverItems, pending, settledIds = new Set()) {
  const have = new Set(serverItems.map((i) => i.id));
  return [
    ...serverItems,
    ...pending.filter((p) => !have.has(p.id) && !settledIds.has(p.id)),
  ];
}

/**
 * Live queue for one session. `handlersRef.current` may hold
 * `{ onDispatched(item), onSteered(item) }`; they fire only for this session.
 */
export function useChatQueue({ sendReq, subscribeEvent, connected }, sessionKey, handlersRef) {
  const [snap, setSnap] = useState(EMPTY_QUEUE);
  const [pending, setPending] = useState([]);
  const [supported, setSupported] = useState(true);
  const keyRef = useRef(sessionKey);
  keyRef.current = sessionKey;
  // Ids the gateway already started / steered / dropped: never show them as pending again.
  const settledRef = useRef(new Set());

  const applySnapshot = useCallback((raw) => {
    const next = parseQueueSnapshot(raw);
    setSnap(next);
    const listed = new Set(next.items.map((i) => i.id));
    // Listed now → the server row replaces the optimistic one.
    setPending((prev) => (prev.some((p) => listed.has(p.id)) ? prev.filter((p) => !listed.has(p.id)) : prev));
  }, []);

  const load = useCallback(async () => {
    const key = keyRef.current;
    if (!key || typeof sendReq !== 'function') return;
    try {
      const res = await sendReq('chat.queue.list', { sessionKey: key });
      if (keyRef.current !== key) return;
      setSupported(true);
      applySnapshot(res);
    } catch (err) {
      if (/unknown method/i.test(String(err?.message || err))) setSupported(false);
    }
  }, [sendReq, applySnapshot]);

  // Session opened / reconnected: start clean, then read the gateway's queue.
  useEffect(() => {
    setSnap(EMPTY_QUEUE);
    setPending([]);
    settledRef.current = new Set();
    if (connected && sessionKey) load();
  }, [connected, sessionKey, load]);

  useEffect(() => {
    if (typeof subscribeEvent !== 'function') return undefined;
    return subscribeEvent('chat.queue', (payload) => {
      const key = keyRef.current;
      if (!payload?.sessionKey || !key || !sameChatSession(payload.sessionKey, key)) return;
      if (payload.dispatched?.id) settledRef.current.add(payload.dispatched.id);
      if (payload.steered?.id) settledRef.current.add(payload.steered.id);
      applySnapshot(payload);
      if (payload.dispatched?.id) {
        setPending((prev) => prev.filter((p) => p.id !== payload.dispatched.id));
        handlersRef?.current?.onDispatched?.(payload.dispatched);
      }
      if (payload.steered?.id) {
        setPending((prev) => prev.filter((p) => p.id !== payload.steered.id));
        handlersRef?.current?.onSteered?.(payload.steered);
      }
    });
  }, [subscribeEvent, applySnapshot, handlersRef]);

  /** Optimistic tray row, shown the instant the user taps Send. */
  const addPending = useCallback((item) => {
    setPending((prev) => [...prev.filter((p) => p.id !== item.id), { mode: 'queue', attachmentCount: 0, ...item, pending: true }]);
  }, []);

  /** The send did not end up queued (started / steered / failed): drop its row. */
  const dropPending = useCallback((id) => {
    settledRef.current.add(id);
    setPending((prev) => prev.filter((p) => p.id !== id));
    setSnap((s) => (s.items.some((i) => i.id === id) ? { ...s, items: s.items.filter((i) => i.id !== id) } : s));
  }, []);

  const call = useCallback(async (method, params) => {
    const key = keyRef.current;
    if (!key || typeof sendReq !== 'function') return null;
    try {
      const res = await sendReq(method, { sessionKey: key, ...params });
      if (keyRef.current === key && res && Array.isArray(res.items)) applySnapshot(res);
      return res;
    } catch (err) {
      // Stale row (already ran / removed elsewhere): re-read the truth.
      load();
      throw err;
    }
  }, [sendReq, applySnapshot, load]);

  const remove = useCallback((id) => {
    setSnap((s) => ({ ...s, items: s.items.filter((i) => i.id !== id) }));
    return call('chat.queue.remove', { id }).catch(() => null);
  }, [call]);

  const edit = useCallback((id, message) => {
    const text = String(message || '').trim();
    if (!text) return remove(id);
    setSnap((s) => ({ ...s, items: s.items.map((i) => (i.id === id ? { ...i, message: text } : i)) }));
    return call('chat.queue.edit', { id, message: text }).catch(() => null);
  }, [call, remove]);

  const moveUp = useCallback((id) => {
    const idx = snap.items.findIndex((i) => i.id === id);
    if (idx <= 0) return Promise.resolve(null);
    setSnap((s) => {
      const items = [...s.items];
      const [row] = items.splice(idx, 1);
      items.splice(idx - 1, 0, row);
      return { ...s, items };
    });
    return call('chat.queue.reorder', { id, toIndex: idx - 1 }).catch(() => null);
  }, [call, snap.items]);

  const sendNow = useCallback((id, mode = 'interrupt') => call('chat.queue.sendNow', { id, mode }).catch(() => null), [call]);
  const resume = useCallback(() => {
    setSnap((s) => ({ ...s, paused: false }));
    return call('chat.queue.resume', {}).catch(() => null);
  }, [call]);
  const clear = useCallback(() => {
    setSnap((s) => ({ ...s, items: [] }));
    setPending([]);
    return call('chat.queue.clear', {}).catch(() => null);
  }, [call]);

  const items = mergeQueueItems(snap.items, pending, settledRef.current);
  return {
    items,
    paused: snap.paused,
    busy: snap.busy,
    supported,
    load,
    addPending,
    dropPending,
    remove,
    edit,
    moveUp,
    sendNow,
    resume,
    clear,
  };
}
