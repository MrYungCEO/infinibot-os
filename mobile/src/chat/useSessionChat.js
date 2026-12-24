/**
 * useSessionChat — one fixed gateway session as a live chat: history, the
 * gateway's `chat` / `agent` broadcasts, send and abort. The single-session
 * sibling of useChatSync, for surfaces locked to one conversation (the CMO
 * chat uses the web's `agent:cmo:cmo-chat`, so both show the same thread).
 */
import { withLedgerPanels } from './panel-ledger';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  HISTORY_PAGE_SIZE,
  buildTurns,
  emptyLive,
  extractText,
  fetchHistoryPage,
  makePagingCaps,
  reduceChatEvent,
  reduceToolEvent,
} from './session-sync';
import { stabilizeTurns } from './turn-identity';
import { isStopWord, useChatQueue } from './chat-queue';

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function useSessionChat(gateway, sessionKey) {
  const { status, sendReq, subscribeEvent } = gateway || {};
  const connected = status === 'connected';
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [live, setLive] = useState(emptyLive);
  const liveRef = useRef(live);
  const messagesRef = useRef(messages);
  const capsRef = useRef(makePagingCaps());
  liveRef.current = live;
  messagesRef.current = messages;

  const loadHistory = useCallback(async ({ quiet = false } = {}) => {
    if (!sessionKey || typeof sendReq !== 'function') return;
    if (!quiet) setLoading(true);
    try {
      const page = await fetchHistoryPage(withLedgerPanels(sendReq), { sessionKey, limit: HISTORY_PAGE_SIZE, caps: capsRef.current });
      const pending = liveRef.current.runId ? messagesRef.current.filter((m) => m.pending) : [];
      const still = pending.filter((p) => {
        const text = extractText(p);
        return !page.messages.some((m) => String(m.role).toLowerCase() === 'user' && (extractText(m) || '').includes(text));
      });
      setMessages([...page.messages, ...still]);
      setError(null);
    } catch (err) {
      setError(String(err?.message || err));
    } finally {
      setLoading(false);
    }
  }, [sendReq, sessionKey]);

  useEffect(() => {
    if (connected) loadHistory();
  }, [connected, loadHistory]);

  useEffect(() => {
    if (typeof subscribeEvent !== 'function' || !sessionKey) return undefined;
    const offChat = subscribeEvent('chat', (payload) => {
      const { live: next, effect } = reduceChatEvent(liveRef.current, payload, sessionKey);
      if (!effect) return;
      liveRef.current = next;
      setLive(next);
      if (effect === 'adopt' || effect === 'settle') loadHistory({ quiet: true });
    });
    const offAgent = subscribeEvent('agent', (payload) => {
      const next = reduceToolEvent(liveRef.current, payload, sessionKey);
      if (next !== liveRef.current) {
        liveRef.current = next;
        setLive(next);
      }
    });
    return () => {
      offChat?.();
      offAgent?.();
    };
  }, [subscribeEvent, sessionKey, loadHistory]);

  /** Start rendering run `runId` as the live turn, with its user bubble. */
  const startLive = useCallback((runId, message, now = Date.now()) => {
    const id = `local-${runId}`;
    setMessages((prev) => (prev.some((m) => m.id === id) ? prev : [...prev, { id, role: 'user', content: [{ type: 'text', text: message }], timestamp: now, pending: true }]));
    const started = { ...emptyLive(), runId, startedAt: now };
    liveRef.current = started;
    setLive(started);
  }, []);

  // Message queue: the gateway starts a queued item as run item.id; a steered
  // message joins the running turn. Both show as the user's bubble here.
  const queueHandlersRef = useRef(null);
  queueHandlersRef.current = {
    onDispatched: (item) => startLive(item.id, item.message || ''),
    onSteered: (item) => {
      const id = `local-${item.id}`;
      setMessages((prev) => (prev.some((m) => m.id === id) ? prev : [...prev, { id, role: 'user', content: [{ type: 'text', text: item.message || '' }], timestamp: Date.now(), pending: true }]));
    },
  };
  const queue = useChatQueue({ sendReq, subscribeEvent, connected }, sessionKey, queueHandlersRef);

  const send = useCallback(async (text) => {
    const message = String(text || '').trim();
    if (!message || !connected) return false;
    const busy = Boolean(liveRef.current.runId);
    if (busy && isStopWord(message)) {
      // The gateway aborts the turn and pauses the queue.
      try {
        await sendReq('chat.send', { sessionKey, message, deliver: false, idempotencyKey: uuid(), source: 'mobile' });
      } catch {}
      return true;
    }
    const runId = uuid();
    const now = Date.now();
    if (busy) queue.addPending({ id: runId, message, createdAt: now });
    else startLive(runId, message, now);
    try {
      const res = await sendReq('chat.send', { sessionKey, message, deliver: false, idempotencyKey: runId, source: 'mobile' });
      const st = res?.status;
      if (st === 'queued') {
        if (!busy) {
          // The gateway is busy with a turn this view did not see (voice, another device).
          setMessages((prev) => prev.filter((m) => m.id !== `local-${runId}`));
          if (liveRef.current.runId === runId) { liveRef.current = emptyLive(); setLive(emptyLive()); }
          queue.addPending({ id: runId, message, createdAt: now });
        }
        queue.load();
      } else if (st === 'steered') {
        queue.dropPending(runId);
        queueHandlersRef.current.onSteered({ id: runId, message });
      } else if (busy) {
        // Older gateway / the turn just ended: a normal send.
        queue.dropPending(runId);
        startLive(runId, message, now);
      }
      return true;
    } catch (err) {
      if (busy) {
        queue.dropPending(runId);
        return false;
      }
      liveRef.current = emptyLive();
      setLive({ ...emptyLive(), error: String(err?.message || err) });
      setMessages((prev) => prev.map((m) => (m.id === `local-${runId}` ? { ...m, failed: true } : m)));
      return false;
    }
  }, [connected, sendReq, sessionKey, startLive, queue.addPending, queue.dropPending, queue.load]); // eslint-disable-line react-hooks/exhaustive-deps

  const abort = useCallback(async () => {
    const runId = liveRef.current.runId;
    if (!runId) return;
    try {
      await sendReq('chat.abort', { sessionKey, runId });
    } catch {}
  }, [sendReq, sessionKey]);

  // Unchanged turns keep their identity, so only the streaming row re-renders per token.
  const prevTurns = useRef([]);
  const turns = useMemo(() => {
    const next = stabilizeTurns(prevTurns.current, buildTurns(messages, live.runId ? live : null));
    prevTurns.current = next;
    return next;
  }, [messages, live]);

  return { turns, loading, error, live, isStreaming: Boolean(live.runId), send, abort, refresh: loadHistory, connected, queue };
}
