/**
 * BrowserPanel — the mobile chat's live browser card (show_panel kind
 * "browser"): the tab an agent is working in, streamed from the gateway's
 * live viewer (browser.viewer.*), with Take over / Give back. While the user
 * is in control, a tap clicks the page, the text field types into it, and the
 * agent's next browser action waits until control is handed back.
 *
 * Streams only while mounted and the app is in the foreground (the FlatList
 * unmounts off-screen rows); the last panel to go away closes the stream.
 * Logic + contract: ./browser-panel-model.js. Same panel on the web:
 * ui/src/ui/components/live-browser-panel.ts.
 */
import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { useChatTokens } from '../chat-tokens';
import { tap } from '../../utils/haptics';
import { browserPanelGateway } from './browser-panel-gateway';
import {
  FRAME_EVENT,
  STATE_EVENT,
  controlLabel,
  enterView,
  keyEvents,
  leaveView,
  openParams,
  scrollEvents,
  tapEvents,
  tapToFrame,
} from './browser-panel-model';
import { themedStyles } from '../../theme/themed-styles';

let nextId = 1;

export const BrowserPanel = memo(function BrowserPanel({ panel, sendReq, onOpenLink }) {
  const t = useChatTokens();
  const id = useRef(`bp${nextId++}`).current;
  const [status, setStatus] = useState(null); // { available, reason }
  const [view, setView] = useState(null);
  const [frame, setFrame] = useState(null);
  const [error, setError] = useState(null);
  const [active, setActive] = useState(AppState.currentState !== 'background');
  const [text, setText] = useState('');
  const [box, setBox] = useState(null);
  const live = useRef(false);
  const acking = useRef(false);
  const opened = useRef(false);
  // Stable across re-renders (the turn objects are rebuilt on every sync).
  const queryKey = JSON.stringify(panel.query || {});

  const call = useCallback(
    async (method, params = {}) => {
      if (typeof sendReq !== 'function') return null;
      try {
        return await sendReq(method, params);
      } catch (err) {
        const msg = String(err?.message || err);
        if (/Open the live browser first/i.test(msg)) opened.current = false;
        setError(msg);
        return null;
      }
    },
    [sendReq],
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s === 'active'));
    return () => sub.remove();
  }, []);

  // Open while mounted + foreground; close when the last panel goes away.
  useEffect(() => {
    if (!active || typeof sendReq !== 'function') return undefined;
    let cancelled = false;
    live.current = true;
    enterView(id);
    (async () => {
      try {
        const st = await sendReq('browser.viewer.status', {});
        if (cancelled) return;
        setStatus(st);
        if (!st?.available) return;
        const v = await sendReq('browser.viewer.open', opened.current ? {} : openParams(JSON.parse(queryKey)));
        opened.current = true;
        if (!cancelled) {
          setView(v);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(String(err?.message || err));
      }
    })();
    const gw = browserPanelGateway();
    const unsubs = [];
    if (gw) {
      unsubs.push(
        gw.subscribeEvent(FRAME_EVENT, (p) => {
          if (!live.current || typeof p?.data !== 'string') return;
          setFrame(`data:image/jpeg;base64,${p.data}`);
          if (acking.current) return;
          acking.current = true;
          Promise.resolve(sendReq('browser.viewer.ack', {}))
            .catch(() => {})
            .finally(() => {
              acking.current = false;
            });
        }),
      );
      unsubs.push(gw.subscribeEvent(STATE_EVENT, (p) => live.current && p && setView((v) => ({ ...(v || {}), ...p }))));
    }
    // Keeps the subscription alive on a static page.
    const keepalive = setInterval(() => sendReq('browser.viewer.ack', {}).catch?.(() => {}), 10_000);
    return () => {
      cancelled = true;
      live.current = false;
      clearInterval(keepalive);
      unsubs.forEach((u) => typeof u === 'function' && u());
      if (leaveView(id)) Promise.resolve(sendReq('browser.viewer.close', {})).catch(() => {});
    };
  }, [active, sendReq, id, queryKey]);

  const user = view?.control?.by === 'user';
  const agentActive = Boolean(view?.agent && Date.now() - view.agent.at < 60_000);
  const label = controlLabel(view?.control, agentActive);
  const vp = view?.viewport || { width: 1280, height: 800 };
  const activeTab = view?.tabs?.find((x) => x.targetId === view.activeTargetId);

  const send = useCallback((events) => call('browser.viewer.input', { events }), [call]);
  const setControl = useCallback(
    async (action) => {
      tap();
      const res = await call('browser.viewer.control', { action });
      if (res) setView((v) => ({ ...(v || {}), control: { by: res.by, since: res.since } }));
    },
    [call],
  );
  const onTapFrame = useCallback(
    (e) => {
      if (!user) return;
      const pt = tapToFrame(e.nativeEvent.locationX, e.nativeEvent.locationY, box, vp);
      if (pt) send(tapEvents(pt));
    },
    [user, box, vp, send],
  );
  const submitText = useCallback(() => {
    if (!text) return;
    send([{ kind: 'text', text }]);
    setText('');
  }, [text, send]);

  if (status && !status.available) {
    return (
      <View style={[styles.card, { borderColor: t.borderStrong, backgroundColor: t.surface, borderRadius: t.radius.panel }]} testID="browser-panel-unavailable">
        <Text style={[styles.title, { color: t.textStrong, fontFamily: t.font.semiBold }]}>Live browser</Text>
        <Text style={[styles.hint, { color: t.muted }]}>Browser not available on this plan or machine. {status.reason || ''}</Text>
      </View>
    );
  }

  const task = typeof panel.query?.task === 'string' ? panel.query.task : '';
  return (
    <View style={[styles.card, { borderColor: t.borderStrong, backgroundColor: t.surface, borderRadius: t.radius.panel }]} testID="browser-panel">
      <View style={styles.head}>
        <View style={[styles.dot, { backgroundColor: frame ? '#34d399' : t.muted }]} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: t.textStrong, fontFamily: t.font.semiBold }]} numberOfLines={1}>{panel.title || 'Live browser'}</Text>
          <Text style={[styles.hint, { color: t.muted }]} numberOfLines={1}>{activeTab?.url || task || 'Live view'}</Text>
        </View>
      </View>
      <View style={[styles.control, { borderColor: user ? '#34d39966' : '#60a5fa66', backgroundColor: user ? '#34d3991a' : '#60a5fa1a' }]} testID="browser-panel-control" accessibilityLabel={label.title}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.textStrong, fontFamily: t.font.semiBold, fontSize: 13 }}>{label.title}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>{label.hint}</Text>
        </View>
        <Pressable onPress={() => setControl(label.action)} style={[styles.btn, { borderColor: t.accent }]} accessibilityRole="button" testID={user ? 'browser-give-back' : 'browser-take-over'}>
          <Text style={{ color: t.accent, fontFamily: t.font.semiBold, fontSize: 13 }}>{label.button}</Text>
        </Pressable>
      </View>
      <Pressable
        onPress={onTapFrame}
        onLayout={(e) => setBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
        style={[styles.stage, { aspectRatio: vp.width / vp.height, backgroundColor: t.surfaceStrong }]}
        accessibilityLabel={user ? 'Browser page: tap to click' : 'Browser page (watching)'}
      >
        {frame ? <Image source={{ uri: frame }} style={StyleSheet.absoluteFill} resizeMode="contain" /> : <ActivityIndicator color={t.accent} />}
      </Pressable>
      {error ? <Text style={[styles.err, { color: t.danger }]} numberOfLines={2}>{error}</Text> : null}
      {user ? (
        <View style={styles.inputRow}>
          <TextInput
            value={text}
            onChangeText={setText}
            onSubmitEditing={submitText}
            placeholder="Type into the page"
            placeholderTextColor={t.muted}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, { color: t.textStrong, borderColor: t.borderNeutral }]}
            testID="browser-panel-type"
          />
          <Pressable onPress={submitText} style={styles.icon} accessibilityLabel="Type it"><Ionicons name="send" size={16} color={t.accent} /></Pressable>
          <Pressable onPress={() => send(keyEvents('Backspace'))} style={styles.icon} accessibilityLabel="Backspace"><Ionicons name="backspace-outline" size={18} color={t.muted} /></Pressable>
          <Pressable onPress={() => send(keyEvents('Enter'))} style={styles.icon} accessibilityLabel="Enter"><Ionicons name="return-down-back" size={18} color={t.muted} /></Pressable>
        </View>
      ) : null}
      <View style={[styles.foot, { borderTopColor: t.borderNeutral }]}>
        <Pressable onPress={() => call('browser.viewer.navigate', { action: 'back' })} style={styles.icon} accessibilityLabel="Back"><Ionicons name="chevron-back" size={18} color={t.muted} /></Pressable>
        <Pressable onPress={() => call('browser.viewer.navigate', { action: 'forward' })} style={styles.icon} accessibilityLabel="Forward"><Ionicons name="chevron-forward" size={18} color={t.muted} /></Pressable>
        <Pressable onPress={() => call('browser.viewer.navigate', { action: 'reload' })} style={styles.icon} accessibilityLabel="Reload"><Ionicons name="refresh" size={17} color={t.muted} /></Pressable>
        {user ? (
          <>
            <Pressable onPress={() => send(scrollEvents('up'))} style={styles.icon} accessibilityLabel="Scroll up"><Ionicons name="arrow-up" size={17} color={t.muted} /></Pressable>
            <Pressable onPress={() => send(scrollEvents('down'))} style={styles.icon} accessibilityLabel="Scroll down"><Ionicons name="arrow-down" size={17} color={t.muted} /></Pressable>
          </>
        ) : null}
        <View style={{ flex: 1 }} />
        <Pressable onPress={() => { tap(); onOpenLink?.({ tab: 'browser', path: '/browser', label: 'Browser' }, 'Browser'); }} accessibilityRole="button">
          <Text style={{ color: t.accent, fontFamily: t.font.semiBold, fontSize: 13 }}>Full screen</Text>
        </Pressable>
      </View>
    </View>
  );
});

const styles = themedStyles(() => ({
  card: { borderWidth: 1, marginVertical: 8, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  title: { fontSize: 14 },
  hint: { fontSize: 12, paddingHorizontal: 0 },
  control: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 12, marginBottom: 8, padding: 8, borderWidth: 1, borderRadius: 10 },
  btn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, minHeight: 36, justifyContent: 'center' },
  stage: { width: '100%', alignItems: 'center', justifyContent: 'center' },
  err: { fontSize: 12, paddingHorizontal: 12, paddingTop: 6 },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingTop: 8 },
  input: { flex: 1, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 16 },
  icon: { minWidth: 40, minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  foot: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, paddingVertical: 2, borderTopWidth: 1, marginTop: 8, paddingRight: 12 },
}));
