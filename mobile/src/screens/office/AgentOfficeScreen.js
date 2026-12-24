/**
 * AgentOfficeScreen — the agent office in native 3D (tab "Office" of the Agents
 * hub). Look at the whole floor and tap people, screens and rooms, or walk
 * around it: left thumb walks, right thumb looks, tap to go somewhere.
 *
 * Props: gateway, navigation, route, embedded, active (false = paused),
 * onOpenAgent(agentId, tab?), onOpenRun(runId), onImmersiveChange(bool) asks the hub to hide its
 * tabs and the dock, onExit() leaves the office (landscape has no tabs).
 *
 * Rotation changes styles only; the 3D view is never remounted.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, MONO_FAMILY, SPACE, useReducedMotion, useUIKit } from '../../ui-kit';
import { OfficeMap } from '../../components/office/OfficeMap';
import { Office3DView } from '../../components/office/Office3DView';
import { nativeHaptic } from '../../lib/native-haptic';
import { useDockSpace, useLayout } from '../../lib/layout/use-layout';
import { resolveDestination } from '../../navigation/deep-links';
import { navigateToScreen } from '../../navigation/screen-registry';
import { startCall } from '../agents/AgentDetail';
import { officeLog } from '../../lib/office3d/office-log';
import { fullName, ownerOf } from '../../lib/office3d/office-card';
import { AgentSheet, OptionsSheet, PeopleSheet, ReviewsSheet, ScreenSheet, phaseColor } from './OfficeSheets';

const PREFS_KEY = 'infinibot.office.prefs.v1';
const DEFAULTS = { quality: 'auto', lighting: 'office', fps: typeof __DEV__ !== 'undefined' && __DEV__ };
const INK = '#f6f1e4';
const agentSig = (list) => list.map((a) => `${a.id},${a.name},${a.phase?.phase},${a.phase?.label},${a.task || ''},${a.tool || ''}`).join(';');

export default function AgentOfficeScreen({ gateway, navigation, route, active = true, onOpenAgent, onOpenRun, onImmersiveChange, onExit }) {
  const { colors, type } = useUIKit();
  const layout = useLayout();
  const insets = useSafeAreaInsets();
  const dock = useDockSpace();
  const reducedMotion = useReducedMotion();
  const view = useRef(null);
  const scene = useCallback(() => view.current?.scene || null, []);

  const [prefs, setPrefs] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [progress, setProgress] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(null);
  const [feedError, setFeedError] = useState(null);
  const [mode, setMode] = useState('orbit');
  const [room, setRoom] = useState('');
  const [near, setNear] = useState(null);
  const [agents, setAgents] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [picked, setPicked] = useState(null); // a room tapped from above
  const [sheet, setSheet] = useState(null); // { kind, id?, source? }
  const [model, setModel] = useState(null);
  const [run, setRun] = useState(false);
  const [roomId, setRoomId] = useState(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [hint, setHint] = useState(false);
  const [toast, setToast] = useState('');
  const [calling, setCalling] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState(null); // what went wrong last time, for Office options
  const walking = mode === 'walk';
  const landscape = layout.landscape;

  useEffect(() => {
    AsyncStorage.getItem(PREFS_KEY).then((j) => setPrefs({ ...DEFAULTS, ...(j ? JSON.parse(j) : null) })).catch(() => setPrefs(DEFAULTS));
  }, []);
  useEffect(() => { officeLog().open().then((p) => { if (p) setProblem(p); officeLog().step('open'); }); }, []);
  const changePrefs = (patch) => setPrefs((p) => {
    const next = { ...p, ...patch };
    AsyncStorage.setItem(PREFS_KEY, JSON.stringify(next)).catch(() => {});
    return next;
  });

  // ── Space around the scene ───────────────────────────────────────────────
  const bottom = dock.bottom + insets.bottom + SPACE.md;
  const left = insets.left + dock.left;
  const top = (landscape || walking ? insets.top : 0) + SPACE.sm;
  const pad = useMemo(() => ({ left: left + 8, top, right: insets.right, bottom }), [left, top, insets.right, bottom]);
  const frame = useMemo(() => ({ top: top + 52, bottom: bottom + 54 }), [top, bottom]);

  useEffect(() => { onImmersiveChange?.(walking); }, [walking]); // eslint-disable-line react-hooks/exhaustive-deps
  // A swipe from the screen edge is a thumb on the joystick, not "back".
  useEffect(() => { navigation?.setOptions?.({ gestureEnabled: !walking }); }, [navigation, walking]);
  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(''), 2600);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!hint) return undefined;
    const t = setTimeout(() => setHint(false), 6000);
    return () => clearTimeout(t);
  }, [hint]);

  // ── Scene events ─────────────────────────────────────────────────────────
  const sig = useRef('');
  const wanted = useRef(route?.params);
  wanted.current = route?.params;
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const openAgentCard = useCallback((id) => {
    const s = scene();
    s?.rig.stopPath();
    s?.select(id);
    setNotice('');
    setPicked(null);
    setSheet({ kind: 'agent', id });
  }, []);
  const openScreen = useCallback((source) => {
    const live = view.current?.live;
    if (!source || !live) return;
    setModel(live.models.get(source) || null);
    setSheet({ kind: 'screen', source });
    live.refreshSource(source).then((m) => { if (sheetRef.current?.source === source) setModel(m); });
  }, []);
  const onEvent = useCallback((kind, a, b) => {
    if (kind === 'progress') setProgress((p) => (a - p > 0.04 || a < p ? a : p));
    else if (kind === 'ready') {
      setReady(true);
      setError(null);
      setRooms((scene()?.layout?.rooms || []).map(({ id, name, x, z, w, d }) => ({ id, name, x, z, w, d })));
    } else if (kind === 'error') {
      setError(a?.message || String(a || 'This build cannot draw 3D.'));
      setMode('orbit'); // the hub's tabs come back
      setSheet(null);
      setProblem({ error: a?.message || String(a), step: officeLog().last, at: Date.now() });
    }
    else if (kind === 'mode') { setMode(a); if (a !== 'walk') { setRoom(''); setRoomId(null); setMapOpen(false); setRun(false); } }
    else if (kind === 'room') { setRoom(b); setRoomId(a); }
    else if (kind === 'near') setNear(a);
    else if (kind === 'reached') {
      if (a.kind === 'agent') openAgentCard(a.id);
      else if (a.kind === 'screen') openScreen(a.source);
      else if (a.kind === 'reviews') setSheet({ kind: 'reviews' });
    } else if (kind === 'agents') {
      const next = agentSig(a);
      if (next !== sig.current) { sig.current = next; setAgents([...a]); }
    } else if (kind === 'reviews') setReviews([...a]);
    else if (kind === 'model') { if (sheetRef.current?.source === a.source) setModel(a); }
    else if (kind === 'feed-error') setFeedError(a?.message || String(a));
    else if (kind === 'feed-ok') setFeedError(null);
  }, [openAgentCard, openScreen]);

  const onPick = useCallback((p, dbl) => {
    const s = scene();
    if (!s) return;
    if (!p) { setPicked(null); return; }
    if (s.rig.walking) {
      setHint(false);
      let ok = true;
      if (p.kind === 'agent') ok = s.walkToAgent(p.id);
      else if (p.kind === 'screen') ok = s.approachScreen(p.id);
      else if (p.kind === 'reviews') { setSheet({ kind: 'reviews' }); return; }
      else if (p.kind === 'floor') ok = s.walkToPoint(p.x, p.z, null);
      else {
        const at = s.standAt(p.id);
        ok = !!at && s.walkToPoint(at.x, at.z, at.look);
      }
      nativeHaptic(ok ? 'light' : 'warning');
      if (!ok) setToast("You can't get there from here.");
      return;
    }
    if (p.kind === 'agent') { nativeHaptic('selection'); s.followAgent(p.id); openAgentCard(p.id); }
    else if (p.kind === 'screen') { nativeHaptic('selection'); openScreen(p.source); }
    else if (p.kind === 'reviews') { nativeHaptic('selection'); setSheet({ kind: 'reviews' }); }
    else {
      s.select(null);
      if (p.roomId && dbl) { nativeHaptic('light'); s.focusRoom(p.roomId); }
      const r = p.roomId && s.layout?.rooms.find((x) => x.id === p.roomId);
      setPicked(r ? { id: r.id, name: r.name } : null);
    }
  }, [openAgentCard, openScreen]);

  // Links: ?agent=<id> opens that agent here, ?walk=1 starts on foot.
  const present = agents.length > 0;
  const linked = useRef(null);
  useEffect(() => {
    const p = wanted.current;
    if (!ready || !p || linked.current === p) return;
    const id = p.agentId || p.agent;
    if (id && !present) return;
    linked.current = p;
    const a = id && view.current?.live?.list.find((x) => x.id === id || ownerOf(x) === id);
    if (a) { scene()?.followAgent(a.id); openAgentCard(a.id); } else if (id) setToast(`${id} is not in the office right now.`);
    if (p.walk) startWalk(); // eslint-disable-line no-use-before-define
  }, [ready, present, route?.params, openAgentCard]);

  // ── Actions ──────────────────────────────────────────────────────────────
  const startWalk = (id) => {
    nativeHaptic('light');
    setPicked(null);
    if (!prefs?.walked) { setHint(true); changePrefs({ walked: true }); }
    view.current?.run((s) => s.startWalk(id));
  };
  const mapGo = useCallback((x, z) => {
    const ok = view.current?.run((s) => s.walkToPoint(x, z, null));
    nativeHaptic(ok ? 'light' : 'warning');
    if (ok) setMapOpen(false); else setToast("You can't get there from here.");
  }, [scene]);
  const dotColor = useCallback((a) => phaseColor(a, colors), [colors]);
  const exitWalk = useCallback(() => { view.current?.run((s) => s.overview()); }, []);
  const toggleRun = () => {
    const rig = scene()?.rig;
    if (!rig) return;
    nativeHaptic('selection');
    rig.runLock = !run;
    rig.move = { ...rig.move, run: !run };
    setRun(!run);
  };
  const back = () => (walking ? exitWalk() : onExit ? onExit() : navigation?.goBack?.());
  useEffect(() => {
    if (Platform.OS !== 'android' || !walking || !active) return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { exitWalk(); return true; });
    return () => sub.remove();
  }, [walking, active, exitWalk]);

  const close = () => { setSheet(null); if (!scene()?.rig.walking) return; scene()?.select(null); };
  const request = useCallback((m, p) => gateway.sendReq(m, p || {}), [gateway.sendReq]); // eslint-disable-line react-hooks/exhaustive-deps
  const chat = (a) => { setSheet(null); navigation.navigate('MainTabs', { screen: 'Chat', params: { sessionKey: a.worker ? a.sessionKey : `agent:${a.id}:main`, _ts: Date.now() } }, { pop: true }); };
  const call = async (a) => {
    setCalling(true);
    setNotice('');
    try { await startCall({ req: request }, navigation, ownerOf(a)); setSheet(null); } catch (e) { setNotice(e?.message || String(e)); } finally { setCalling(false); }
  };
  const openPage = (link) => { setSheet(null); navigateToScreen(navigation, resolveDestination(link.path), { gateway }); };
  const go = (a) => {
    const s = scene();
    if (walking) {
      setSheet(null);
      if (!s?.walkToAgent(a.id)) setToast("You can't get there from here.");
    } else if (s) { s.followAgent(mode === 'follow' ? null : a.id); setSheet(null); }
  };
  const cardAgent = sheet?.kind === 'agent' ? agents.find((a) => a.id === sheet.id) || view.current?.live?.list.find((a) => a.id === sheet.id) : null;
  const lastAgent = useRef(null);
  if (cardAgent) lastAgent.current = cardAgent; // keeps the card readable while it slides away
  const ownerNameOf = (a) => { const id = ownerOf(a); const row = view.current?.live?.roster?.agents?.find((x) => x.id === id); return row?.identity?.name || row?.name || id; };
  const nearAgent = near ? agents.find((a) => a.id === near) : null;
  const working = agents.filter((a) => a.phase?.phase && a.phase.phase !== 'idle').length;
  const offline = gateway?.status !== 'connected';
  const full = landscape || walking;
  const title = walking ? room || 'Outside' : offline ? 'Not connected' : `${agents.length} here${working ? `, ${working} working` : ''}`;

  return (
    <View style={[styles.flex, { backgroundColor: colors.background }]} testID="office-screen">
      {prefs ? (
        <Office3DView
          key={attempt}
          ref={view}
          gateway={gateway}
          active={active}
          quality={prefs.quality}
          lighting={prefs.lighting}
          reducedMotion={reducedMotion}
          pad={pad}
          insets={frame}
          onEvent={onEvent}
          onPick={onPick}
        />
      ) : null}

      {ready && !error ? (
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          <View style={[styles.top, { top, left: left + SPACE.md, right: insets.right + SPACE.md }]} pointerEvents="box-none">
            {full ? <Round icon={walking ? 'close' : 'chevron-back'} label={walking ? 'Stop walking' : 'Leave the office'} onPress={back} testID="office-back" /> : null}
            <View style={styles.pill} pointerEvents="none">
              <Text style={[type.smallStrong, styles.ink]} numberOfLines={1}>{title}</Text>
            </View>
            <View style={styles.flex} pointerEvents="none" />
            {prefs.fps ? <FpsMeter scene={scene} /> : null}
            <Round icon="people-outline" label="People and rooms" onPress={() => setSheet({ kind: 'people' })} testID="office-people" />
            <Round icon="options-outline" label="Office options" onPress={() => setSheet({ kind: 'options' })} testID="office-options" />
          </View>

          {walking && mapOpen ? <Pressable style={StyleSheet.absoluteFill} onPress={() => setMapOpen(false)} accessibilityLabel="Close the map" /> : null}
          {walking ? (
            <View style={[styles.mapSpot, { top: top + 52, right: insets.right + SPACE.md }]} pointerEvents="box-none">
              <OfficeMap
                scene={scene}
                rooms={rooms}
                here={roomId}
                active={active}
                big={mapOpen}
                onBig={setMapOpen}
                size={landscape ? 96 : 92}
                bigWidth={Math.min(340, layout.width - left - insets.right - SPACE.md * 2)}
                bigHeight={Math.min(420, layout.height - top - bottom - 60)}
                colorOf={dotColor}
                onGo={mapGo}
              />
            </View>
          ) : null}
          {walking && !mapOpen ? (
            <View style={[styles.right, { right: insets.right + SPACE.lg, bottom }]} pointerEvents="box-none">
              {nearAgent ? (
                <Pressable onPress={() => openAgentCard(near)} style={({ pressed }) => [styles.talk, { backgroundColor: colors.primary }, pressed && styles.pressed]} accessibilityRole="button" accessibilityLabel={`Talk to ${fullName(nearAgent)}`} testID="office-talk">
                  <Ionicons name="chatbubble" size={14} color="#0b1220" />
                  <Text style={[type.smallStrong, styles.talkText]} numberOfLines={1}>{nearAgent.name}</Text>
                </Pressable>
              ) : null}
              <Pressable onPress={toggleRun} accessibilityRole="switch" accessibilityState={{ checked: run }} accessibilityLabel="Run" style={({ pressed }) => [styles.run, run && { borderColor: colors.primary }, pressed && styles.pressed]} testID="office-run">
                <Ionicons name={run ? 'flash' : 'flash-outline'} size={20} color={run ? colors.primary : INK} />
                <Text allowFontScaling={false} style={[styles.runText, run && { color: colors.primary }]}>Run</Text>
              </Pressable>
            </View>
          ) : null}
          {!walking ? (
            <View style={[styles.bottom, { bottom, left, right: insets.right }]} pointerEvents="box-none">
              <View style={styles.bar}>
                {picked ? (
                  <>
                    <Text style={[type.smallStrong, styles.ink, styles.barText]} numberOfLines={1}>{picked.name}</Text>
                    <BarButton icon="scan-outline" title="Look" onPress={() => { scene()?.focusRoom(picked.id); setPicked(null); }} />
                    <BarButton icon="walk" title="Walk here" main={colors.primary} onPress={() => startWalk(picked.id)} testID="office-walk-here" />
                  </>
                ) : (
                  <>
                    <BarButton icon={mode === 'follow' ? 'videocam-off-outline' : 'scan-outline'} title={mode === 'follow' ? 'Stop following' : 'Overview'} onPress={() => { scene()?.select(null); scene()?.overview(); setMode('orbit'); }} testID="office-overview" />
                    <BarButton icon="walk" title="Walk" main={colors.primary} onPress={() => startWalk()} testID="office-walk" />
                  </>
                )}
              </View>
            </View>
          ) : null}

          {toast || feedError || (walking && hint) ? (
            <View style={[styles.note, { top: top + 48, left: left + SPACE.md, right: insets.right + SPACE.md + (walking ? 100 : 0) }]} pointerEvents="none">
              <View style={styles.pill}>
                <Text style={[type.small, styles.ink]} accessibilityLiveRegion="polite">{toast || (walking && hint ? 'Left thumb walks, right thumb looks. Tap to go somewhere.' : `Live agents unavailable: ${feedError}`)}</Text>
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {!ready || error ? (
        <View style={[StyleSheet.absoluteFill, styles.cover]} testID="office-loading">
          {landscape ? <View style={[styles.top, { top, left: left + SPACE.md }]}><Round icon="chevron-back" label="Leave the office" onPress={back} /></View> : null}
          {error ? (
            <>
              <Text style={[type.h2, styles.ink]}>The office could not be drawn</Text>
              <Text style={[type.body, styles.dim]}>{error}</Text>
              <Button title="Try again" icon="refresh" onPress={() => { setError(null); setReady(false); setProgress(0); setMode('orbit'); setAttempt((n) => n + 1); }} />
            </>
          ) : (
            <>
              <Text style={[type.body, styles.ink]}>Building the office</Text>
              <View style={styles.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}><View style={[styles.fill, { width: `${Math.round(progress * 100)}%`, backgroundColor: colors.primary }]} /></View>
            </>
          )}
        </View>
      ) : null}

      <AgentSheet
        agent={cardAgent || lastAgent.current}
        ownerName={ownerNameOf(cardAgent || lastAgent.current)}
        visible={sheet?.kind === 'agent'}
        landscape={landscape}
        request={request}
        busy={calling}
        notice={notice}
        walking={walking}
        following={mode === 'follow'}
        onClose={close}
        onChat={chat}
        onCall={call}
        onGo={go}
        onOpenAgent={(id) => { setSheet(null); onOpenAgent?.(id, 'overview'); }}
        onOpenRun={(runId) => { setSheet(null); if (onOpenRun) onOpenRun(runId); else openPage({ path: `/reviews?runId=${encodeURIComponent(runId)}` }); }}
        onDoc={(d) => { setSheet(null); navigation.navigate('DocumentsModal', { gateway, docId: d.id }); }}
      />
      <ScreenSheet visible={sheet?.kind === 'screen'} source={sheet?.source} model={model} landscape={landscape} onClose={close} onOpenPage={openPage} />
      <ReviewsSheet visible={sheet?.kind === 'reviews'} rows={reviews} landscape={landscape} onClose={close} onOpen={() => openPage({ path: '/reviews' })} />
      <PeopleSheet
        visible={sheet?.kind === 'people'}
        agents={agents}
        rooms={rooms}
        walking={walking}
        landscape={landscape}
        onClose={close}
        onAgent={(a) => { if (walking) go(a); else { scene()?.followAgent(a.id); openAgentCard(a.id); } }}
        onRoom={(r) => { setSheet(null); scene()?.focusRoom(r.id); }}
      />
      {prefs ? <OptionsSheet visible={sheet?.kind === 'options'} problem={problem} onClearProblem={() => { officeLog().clear(); setProblem(null); }} prefs={prefs} onChange={changePrefs} landscape={landscape} onClose={close} /> : null}
    </View>
  );
}

/** One segment of the bottom pill. `main` paints it as the primary action. */
function BarButton({ icon, title, main, onPress, testID }) {
  return (
    <Pressable onPress={onPress} hitSlop={{ top: 6, bottom: 6 }} accessibilityRole="button" accessibilityLabel={title} testID={testID} style={({ pressed }) => [styles.barBtn, main && { backgroundColor: main }, pressed && styles.pressed]}>
      <Ionicons name={icon} size={17} color={main ? '#0b1220' : INK} />
      <Text allowFontScaling={false} style={[styles.barLabel, main && styles.barMain]} numberOfLines={1}>{title}</Text>
    </Pressable>
  );
}

function Round({ icon, label, onPress, testID }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={4} testID={testID} style={({ pressed }) => [styles.round, pressed && styles.pressed]}>
      <Ionicons name={icon} size={19} color={INK} />
    </Pressable>
  );
}

/** Polls the scene twice a second; nothing else re-renders. */
function FpsMeter({ scene }) {
  const [s, setS] = useState(null);
  const last = useRef(scene);
  last.current = scene;
  useEffect(() => {
    const t = setInterval(() => { const x = last.current()?.stats; if (x) setS({ fps: x.fps, scale: x.scale }); }, 500);
    return () => clearInterval(t);
  }, []);
  return s ? <View style={[styles.pill, styles.noShrink]} pointerEvents="none" testID="office-fps"><Text style={styles.fps} numberOfLines={1}>{`${s.fps} fps`}</Text></View> : null;
}

const GLASS = 'rgba(11,15,24,0.78)';
const LINE = 'rgba(255,255,255,0.16)';
const styles = StyleSheet.create({
  flex: { flex: 1 },
  ink: { color: INK },
  dim: { color: 'rgba(246,241,228,0.72)', textAlign: 'center' },
  top: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: SPACE.sm },
  pill: { minHeight: 36, justifyContent: 'center', paddingHorizontal: SPACE.md, paddingVertical: SPACE.xs, borderRadius: 18, backgroundColor: GLASS, borderWidth: StyleSheet.hairlineWidth, borderColor: LINE, flexShrink: 1 },
  noShrink: { flexShrink: 0 },
  round: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: GLASS, borderWidth: StyleSheet.hairlineWidth, borderColor: LINE },
  pressed: { opacity: 0.65 },
  fps: { color: INK, fontFamily: MONO_FAMILY, fontSize: 12 },
  note: { position: 'absolute', alignItems: 'center' },
  bottom: { position: 'absolute', alignItems: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 2, padding: 3, borderRadius: 22, backgroundColor: GLASS, borderWidth: StyleSheet.hairlineWidth, borderColor: LINE, maxWidth: '94%' },
  barBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 14, borderRadius: 18 },
  barLabel: { color: INK, fontSize: 13.5, fontWeight: '600' },
  barMain: { color: '#0b1220', fontWeight: '700' },
  mapSpot: { position: 'absolute', alignItems: 'flex-end' },
  barText: { paddingHorizontal: SPACE.sm, flexShrink: 1 },
  right: { position: 'absolute', alignItems: 'flex-end', gap: SPACE.md },
  run: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: GLASS, borderWidth: 1.5, borderColor: LINE },
  runText: { color: INK, fontSize: 11, fontWeight: '600' },
  talk: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, paddingHorizontal: 14, borderRadius: 19, maxWidth: 220 },
  talkText: { color: '#0b1220', flexShrink: 1 },
  cover: { alignItems: 'center', justifyContent: 'center', gap: SPACE.md, padding: SPACE.xl, backgroundColor: '#0b1220' },
  track: { width: 180, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.14)', overflow: 'hidden' },
  fill: { height: '100%' },
});
