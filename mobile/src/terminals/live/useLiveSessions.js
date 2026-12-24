import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { LiveStore } from './model';

const VIEW_KEY = '@infinibot/terminals_view';

/** The gateway lists its own sessions without a node id; the roster may name this machine. */
export function liveNodeId(federation) {
  const id = federation?.selectedNodeId || 'local';
  return federation?.nodes?.find((n) => n.id === id)?.isLocal ? 'local' : id;
}

/** One store per Terminals page; stops with the page and while the app is in the background. */
export function useLiveSessions(gateway, federation) {
  const nodeId = liveNodeId(federation);
  const { sendReq, subscribeEvent, status } = gateway;
  const ref = useRef(null);
  if (!ref.current) ref.current = new LiveStore();
  const store = ref.current;
  const [view, setViewState] = useState('terminals');
  const [awake, setAwake] = useState(true);

  useEffect(() => {
    AsyncStorage.getItem(VIEW_KEY).then((v) => {
      if (v === 'subagents' || v === 'all') setViewState(v);
    }).catch(() => {});
  }, []);
  const setView = useCallback((v) => {
    setViewState(v);
    AsyncStorage.setItem(VIEW_KEY, v).catch(() => {});
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setAwake(s !== 'background'));
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!sendReq || !subscribeEvent || !awake) return undefined;
    return store.start({ sendReq, subscribeEvent });
  }, [store, sendReq, subscribeEvent, awake]);

  useEffect(() => {
    if (awake) store.setConnected(status === 'connected');
  }, [store, status, awake, sendReq, subscribeEvent]);

  useSyncExternalStore(store.subscribe, () => store.version, () => store.version);
  const running = store.list('subagent', { finished: false, nodeId });
  // tmux is the truth; until the list is here the page's own panels count.
  const terminals = store.status === 'ready' ? store.list('terminal', { nodeId }).length : null;
  return { store, nodeId, terminals, view, setView, running: running.length, waiting: running.filter((e) => e.state === 'waiting').length };
}

/** A session's output, streamed only while `on`. */
export function useLiveOutput(store, id, on) {
  const [, bump] = useState(0);
  useEffect(() => {
    if (!on) return undefined;
    return store.watch(id, () => bump((n) => n + 1));
  }, [store, id, on]);
  return store.outputs.get(id);
}
