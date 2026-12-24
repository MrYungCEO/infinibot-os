/**
 * useForge — gateway state for App Builder's "UI Forge" mode.
 *
 *   useForgeRuns      project list (workspace.forge.runs) + cover screenshots
 *   useForgeSnapshot  one run, followed live (snapshot → subscribe → pushed deltas)
 *   useForgeReplay    rendered replay videos (workspace.replay.status / render)
 *
 * All of these RPCs exist on gateways without the UI Forge projects update.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { FORGE_UPDATE_EVENT, applyForgeUpdate, coverOf, normalizeForgeRuns } from './forge-model';

const COVERS_KEY = '@infinibot/workspace.forge.covers';
const TIMEOUT_MS = 20000;

export function useCall(gateway) {
  const sendReq = gateway?.sendReq;
  return useCallback((method, params = {}, ms = TIMEOUT_MS) => {
    if (typeof sendReq !== 'function') return Promise.reject(new Error('Not connected to a gateway'));
    let timer;
    return Promise.race([
      sendReq(method, params),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The gateway took too long to answer.')), ms); }),
    ]).finally(() => clearTimeout(timer));
  }, [sendReq]);
}

export const errText = (err) => String(err?.message || err || 'Something went wrong');

const coverKey = (r) => `${r.id}@${r.updated || ''}`;

export function useForgeRuns(gateway, visible) {
  const call = useCall(gateway);
  const connected = gateway?.status === 'connected';
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [covers, setCovers] = useState(null); // run@updated → screenshot path ('' = has none)
  const asked = useRef(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = normalizeForgeRuns(await call('workspace.forge.runs', {}));
      setData(next);
      setError(null);
      return next;
    } catch (err) {
      setError(errText(err));
      return null;
    } finally {
      setLoading(false);
    }
  }, [call]);

  useEffect(() => { if (connected && visible) load(); }, [connected, visible, load]);

  const anyLive = Boolean(data?.projects.some((p) => p.live));
  useEffect(() => {
    if (!connected || !visible || !anyLive) return undefined;
    const t = setInterval(load, 12000);
    return () => clearInterval(t);
  }, [connected, visible, anyLive, load]);

  // Covers: the updated gateway sends thumbUrl; otherwise read one snapshot per project, once.
  useEffect(() => {
    AsyncStorage.getItem(COVERS_KEY).then((raw) => setCovers(JSON.parse(raw || '{}') || {})).catch(() => setCovers({}));
  }, []);
  useEffect(() => {
    if (!connected || !visible || !data || !covers) return undefined;
    const byId = new Map(data.runs.map((r) => [r.id, r]));
    const queue = data.projects
      .map((p) => byId.get(p.coverRunId))
      .filter((r) => r && r.thumbUrl === undefined && covers[coverKey(r)] === undefined && !asked.current.has(coverKey(r)));
    if (!queue.length) return undefined;
    const worker = async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        const key = coverKey(r);
        asked.current.add(key);
        try {
          const url = coverOf(await call('workspace.forge.snapshot', { runId: r.id })) || '';
          setCovers((prev) => {
            const keep = Object.entries(prev).filter(([k]) => !k.startsWith(`${r.id}@`));
            const next = { ...Object.fromEntries(keep), [key]: url };
            AsyncStorage.setItem(COVERS_KEY, JSON.stringify(next)).catch(() => {});
            return next;
          });
        } catch {
          asked.current.delete(key); // tried again on the next load
        }
      }
    };
    worker();
    worker();
    worker();
    return undefined;
  }, [connected, visible, data, covers === null, call]); // eslint-disable-line react-hooks/exhaustive-deps

  const coverFor = useCallback((run) => {
    if (!run) return null;
    if (run.thumbUrl !== undefined) return run.thumbUrl;
    return covers?.[coverKey(run)];
  }, [covers]);

  return { call, connected, data, error, loading, load, coverFor };
}

/** One run; pushed updates are applied while it is on screen. */
export function useForgeSnapshot(gateway, runId) {
  const call = useCall(gateway);
  const connected = gateway?.status === 'connected';
  const subscribeEvent = gateway?.subscribeEvent;
  const [snap, setSnap] = useState(null);
  const [error, setError] = useState(null);
  const snapRef = useRef(null);

  const put = useCallback((next) => { snapRef.current = next; setSnap(next); }, []);

  useEffect(() => { put(null); setError(null); }, [runId, put]);

  useEffect(() => {
    if (!connected || !runId) return undefined;
    let alive = true;
    let lastPush = Date.now();
    const refetch = async () => {
      try {
        const next = await call('workspace.forge.snapshot', { runId });
        if (!alive) return;
        put(next);
        setError(null);
        lastPush = Date.now();
      } catch (err) {
        if (alive && !snapRef.current) setError(errText(err));
      }
    };
    const off = subscribeEvent?.(FORGE_UPDATE_EVENT, (upd) => {
      if (!alive || upd?.runId !== runId || !snapRef.current) return;
      lastPush = Date.now();
      const next = applyForgeUpdate(snapRef.current, upd);
      if (next) put(next);
      else refetch();
    });
    const follow = () => call('workspace.forge.subscribe', { runId }).catch(() => {});
    refetch().then(() => { if (alive) follow(); });
    const t = setInterval(() => {
      if (!snapRef.current || snapRef.current.phase === 'done') return;
      follow(); // idempotent
      if (Date.now() - lastPush > 45000) refetch();
    }, 15000);
    return () => {
      alive = false;
      clearInterval(t);
      off?.();
      call('workspace.forge.unsubscribe', { runId }).catch(() => {});
    };
  }, [connected, runId, call, subscribeEvent, put]);

  return useMemo(() => ({ snap: snap?.id === runId ? snap : null, error }), [snap, runId, error]);
}

export function useForgeReplay(gateway, runId, visible) {
  const call = useCall(gateway);
  const connected = gateway?.status === 'connected';
  const [state, setState] = useState({ status: null, files: null, error: null });

  const refresh = useCallback(async () => {
    try {
      const res = await call('workspace.replay.status', { runId });
      setState({ status: res?.status || null, files: res?.files || null, error: null });
    } catch (err) {
      setState((s) => ({ ...s, error: errText(err) }));
    }
  }, [call, runId]);

  useEffect(() => { setState({ status: null, files: null, error: null }); }, [runId]);
  useEffect(() => { if (connected && visible) refresh(); }, [connected, visible, refresh]);

  const rendering = state.status?.state === 'rendering';
  useEffect(() => {
    if (!rendering || !connected || !visible) return undefined;
    const t = setInterval(refresh, 2500);
    return () => clearInterval(t);
  }, [rendering, connected, visible, refresh]);

  const render = useCallback(async (variant, overlay, force) => {
    setState((s) => ({ ...s, error: null, status: { state: 'rendering', progress: 0, message: '' } }));
    try {
      await call('workspace.replay.render', { runId, variant, overlay, force });
      setTimeout(refresh, 1500);
    } catch (err) {
      setState((s) => ({ ...s, status: null, error: errText(err) }));
    }
  }, [call, runId, refresh]);

  return { ...state, rendering, render };
}
