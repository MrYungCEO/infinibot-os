/**
 * The calendar: month, week, day and agenda over every dated thing InfiniBot
 * knows about, plus the list of jobs. This file holds the state and turns
 * gestures into saved changes; the views only draw and report touches.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSceneDimensions } from '../../lib/layout/use-layout';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { FadeIn, runOnJS, useAnimatedReaction, useSharedValue, withTiming } from 'react-native-reanimated';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { AppHeader, BottomSheet, EmptyState, Skeleton, useReducedMotion, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import { nativeHaptic } from '../../lib/native-haptic';
import { useRotationWhileFocused } from '../../infini/orientation';
import { DatePickerPanel } from '../../components/DatePicker';
import { MONTHS, civil, deviceTz, fmtDay, hm, mon3, monthIdx, monthLen, monthStart, parseDay, parseHm, partsAt, relTime, tzShort, weekFromIdx, weekIdx, ymd } from './time';
import { buildIndex, entrySrc, entryTitle, postItems, runItem, search } from './model';
import { planMove } from './move';
import { formOf, newForm, removePlan, saveOps } from './edit';
import { friendly, useScheduleData } from './useScheduleData';
import { TimeGrid } from './TimeGrid';
import { MonthView } from './MonthView';
import { AgendaView, ItemRow } from './AgendaView';
import { JobsView } from './JobsView';
import { DateStrip } from './DateStrip';
import { EventSheet } from './EventSheet';
import { EditSheet } from './EditSheet';
import { ConnectSheet, FilterSheet, ListSheet } from './SideSheets';
import { ConfirmSheet, Toast } from './parts';
import { Glyph } from './look';
import { themedStyles } from '../../theme/themed-styles';

const PREFS = 'infinibot-schedule-prefs-v1';
const VIEWS = [['month', 'Month'], ['week', 'Week'], ['day', 'Day'], ['agenda', 'Agenda'], ['jobs', 'Jobs']];
const device24 = () => { try { return !new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12; } catch { return false; } };
const DEFAULTS = { view: 'month', hidden: [], hiddenCals: [], span: 7, ws: 1, tz: 'phone', h24: device24(), showDone: false, noCard: false };

export function CalendarScreen({ gateway, navigation, route }) {
  const { colors, type } = useUIKit();
  const reduce = useReducedMotion();
  const insets = useSafeAreaInsets();
  const win = useSceneDimensions();
  const land = win.width > win.height && win.height < 560;
  const width = win.width - insets.left - insets.right;
  useRotationWhileFocused();

  // ── Options kept on the phone ──────────────────────────────────
  const [prefs, setP] = useState(null);
  useEffect(() => {
    AsyncStorage.getItem(PREFS).then((s) => setP({ ...DEFAULTS, ...(s ? JSON.parse(s) : {}) }), () => setP(DEFAULTS));
  }, []);
  const setPrefs = useCallback((x) => setP((o) => { const n = { ...o, ...x }; AsyncStorage.setItem(PREFS, JSON.stringify(n)).catch(() => {}); return n; }), []);
  const p = prefs || DEFAULTS;

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    const s = AppState.addEventListener?.('change', (v) => v === 'active' && setNow(Date.now()));
    return () => { clearInterval(t); s?.remove?.(); };
  }, []);
  const phoneTz = useMemo(deviceTz, []);
  const [tzState, setTz] = useState(phoneTz);
  const sched = useScheduleData(gateway, tzState);
  const { data, meta, online, commit, refresh } = sched;
  const ownerTz = meta.ownerTz || phoneTz;
  const tz = p.tz === 'owner' ? ownerTz : phoneTz;
  useEffect(() => { setTz(tz); }, [tz]);
  const today = partsAt(now, tz).day;
  const ctx = useMemo(() => ({ tz, ownerTz, now, today, h24: p.h24, online }), [tz, ownerTz, now, today, p.h24, online]);

  // ── Where we are ───────────────────────────────────────────────
  const [day, setDayState] = useState(today);
  const [jump, setJump] = useState({ day: today, n: 0 });
  const [gridJump, setGridJump] = useState({});
  const view = land ? 'week' : p.view;
  const deep = route?.params?.view === 'recurring';
  const first = useRef(true);
  useEffect(() => { if (prefs && deep) setPrefs({ view: 'jobs' }); }, [!!prefs, deep, route?.params]); // eslint-disable-line react-hooks/exhaustive-deps
  const fold = useSharedValue(1);
  const [folded, setFolded] = useState(true);
  const onFold = useCallback((v) => setFolded(v), []);
  const foldNow = useCallback(() => { if (fold.value < 1) { fold.value = withTiming(1, { duration: 200 }); setFolded(true); } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const setDay = useCallback((d, from) => { setDayState(d); if (from !== 'scroll') setJump((j) => ({ day: d, n: j.n + 1 })); }, []);
  const setView = useCallback((v) => {
    nativeHaptic('selection');
    setPrefs({ view: v });
    if (v === 'agenda' && !first.current) { fold.value = 0; setFolded(false); } else { fold.value = 1; setFolded(true); }
    first.current = false;
  }, [setPrefs]); // eslint-disable-line react-hooks/exhaustive-deps
  const { wantDay } = sched;
  useEffect(() => { wantDay(day); }, [day, wantDay]);
  // Scrolling the hours folds an open mini month.
  const delta = useSharedValue(0);
  useAnimatedReaction(() => delta.value, (d) => { if (d > 4 && fold.value < 0.05) runOnJS(foldNow)(); });

  const minute = Math.floor(now / 60000);
  const hidden = useMemo(() => new Set(p.hidden), [p.hidden]);
  const hiddenCals = useMemo(() => new Set(p.hiddenCals), [p.hiddenCals]);
  // "now" only decides what is past, so the index is rebuilt every 10 minutes, not every tick.
  const tenMin = Math.floor(minute / 10);
  const cal = useMemo(() => buildIndex(data, { tz, ownerTz, hidden, hiddenCals, showDone: p.showDone, now: Date.now() }), [data, tz, ownerTz, hidden, hiddenCals, p.showDone, tenMin]);

  // ── Sheets and messages ────────────────────────────────────────
  const [sheet, setSheet] = useState(null); // { item } opened item
  const [form, setForm] = useState(null);
  const [ask, setAsk] = useState(null);
  const [list, setList] = useState(null);
  const [panel, setPanel] = useState(null); // 'filter' | 'connect'
  const [retime, setRetime] = useState(null);
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null);
  const [pulling, setPulling] = useState(false);
  const [find, setFind] = useState(null);
  const [lists, setLists] = useState({});
  const hour = useRef(null);
  const [hours, setHours] = useState({ up: 56, land: 44 }); // each way round keeps its own zoom
  const hourPx = land ? hours.land : hours.up;
  const setHour = useCallback((h) => setHours((o) => ({ ...o, [land ? 'land' : 'up']: h })), [land]);
  const say = useCallback((text, o = {}) => setToast({ text, ...o, n: Date.now() }), []);
  const fail = useCallback((text) => { nativeHaptic('error'); setToast({ text, tone: 'error', n: Date.now() }); }, []);
  const needLists = useCallback(() => {
    if (lists.loading || (lists.workflows && lists.agents)) return;
    setLists({ loading: true });
    Promise.all([sched.send('workflows.list').catch((e) => ({ error: friendly(e) })), sched.send('agents.list').catch(() => null)])
      .then(([w, a]) => setLists({ workflows: w.workflows || [], error: w.error, agents: a?.agents || [] }));
  }, [lists, sched.send]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Saving changes ─────────────────────────────────────────────
  const save = useCallback(async ({ ops, undo, done, next, touches, drop }, item) => {
    setBusy(true);
    try {
      await commit(ops, { item, next, touches, drop });
      nativeHaptic('success');
      say(done, undo ? { undo: { ops: undo, touches: touches || undefined, kind: item?.kind } } : {});
      return true;
    } catch (e) {
      // Outside the bookable hours is the one refusal worth a second question.
      if (item?.kind === 'booking' && /not available/i.test(e.raw || '')) {
        setAsk({ title: 'That time is outside your booking hours', body: 'Move the call there anyway? The guest is told.', choices: [{ key: 'anyway', label: 'Move it anyway', ops: ops.map((o) => ({ ...o, params: { ...o.params, allowOutsideHours: true } })), done }], plan: { ops, undo, done, next }, item });
        return false;
      }
      fail(`Not saved. ${e.message}`);
      return false;
    } finally { setBusy(false); }
  }, [commit, say, fail]);

  const tryMove = useCallback((item, to) => {
    const plan = planMove(item, to, { ...ctx, now: Date.now() });
    if (plan.same) return;
    if (plan.error) { fail(plan.error); return; }
    if (plan.confirm || plan.warn) {
      setAsk({ title: `Move “${item.title}”?`, choices: [{ key: 'one', label: 'Move it' }], ...plan.confirm, warn: plan.warn, plan, item });
      return;
    }
    save(plan, item);
  }, [ctx, save, fail]);

  const answer = useCallback((c) => {
    const a = ask;
    setAsk(null);
    if (!a) return;
    if (a.onPick) { a.onPick(c); return; }
    const own = c.ops ? { ops: c.ops, undo: c.undo || null, done: c.done || a.plan?.done } : a.plan;
    save({ ...own, next: c.key === 'all' && c.ops ? undefined : a.plan?.next, touches: a.touches || (c.key === 'all' && c.ops ? 'google' : undefined) }, a.item);
  }, [ask, save]);

  const undo = useCallback(async () => {
    const u = toast?.undo;
    setToast(null);
    if (!u) return;
    try {
      await commit(u.ops, { touches: u.touches || ({ google: 'google', local: 'local', booking: 'bookings', task: 'tasks', post: 'posts' })[u.kind] || 'entries' });
      nativeHaptic('success');
      refresh([u.touches || ({ google: 'google', local: 'local', booking: 'bookings', task: 'tasks', post: 'posts' })[u.kind] || 'entries']);
      say('Put back');
    } catch (e) { fail(`Could not undo. ${e.message}`); }
  }, [toast, commit, refresh, say, fail]);

  const simple = useCallback(async (key, ops, done, o = {}) => {
    setBusy(true);
    try {
      await commit(ops, { touches: key, drop: o.drop });
      nativeHaptic('success');
      say(done, o.undo ? { undo: o.undo } : {});
      refresh([key]);
      return true;
    } catch (e) { fail(e.message); return false; } finally { setBusy(false); }
  }, [commit, say, fail, refresh]);

  const toggle = useCallback(async (e, enabled) => {
    setPending(e.id);
    await simple('entries', [{ type: 'rpc', method: 'schedules.toggle', params: { id: e.id, enabled } }], enabled ? `“${entryTitle(e)}” is on` : `“${entryTitle(e)}” is paused`, { drop: (d) => ({ ...d, entries: d.entries.map((x) => (x.id === e.id ? { ...x, enabled } : x)) }) });
    setPending(null);
  }, [simple]);

  const nav = useCallback((name, params, o) => { setSheet(null); setTimeout(() => navigation?.navigate?.(name, params, o), 180); }, [navigation]);
  const on = useMemo(() => ({
    toggle,
    run: (i) => simple('entries', [{ type: 'rpc', method: 'schedules.run', params: { id: i.ref.id } }], `“${i.title}” started`),
    edit: (i) => { const f = formOf(i, { tz, ownerTz }); if (f) { setSheet(null); setTimeout(() => setForm(f), 180); } else fail('This one is edited where it was made.'); },
    remove: (i) => { const r = removePlan(i); if (!r) return; setSheet(null); setTimeout(() => setAsk({ ...r, item: i, onPick: (c) => simple(({ google: 'google', local: 'local', booking: 'bookings', task: 'tasks', post: 'posts' })[i.kind] || 'entries', c.ops, i.kind === 'task' ? 'Date removed' : i.kind === 'booking' ? 'Call cancelled' : i.kind === 'post' ? 'Taken off the schedule' : 'Deleted', { drop: r.drop }) }), 180); },
    booking: async (i, what) => { const m = { confirm: ['confirm', {}, 'Accepted'], decline: ['decline', {}, 'Declined'], completed: ['outcome', { status: 'completed' }, 'Marked as done'], no_show: ['outcome', { status: 'no_show' }, 'Marked as a no-show'] }[what]; if (await simple('bookings', [{ type: 'rpc', method: `hub.scheduling.appointments.${m[0]}`, params: { id: i.ref.id, ...m[1] } }], m[2])) setSheet(null); },
    done: async (i) => { const v = !i.done; if (await simple('tasks', [{ type: 'rpc', method: 'kanban.tasks.update', params: { id: i.ref.id, patch: { status: v ? 'done' : 'todo' } } }], v ? 'Done' : 'Back on the list', { drop: (d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === i.ref.id ? { ...t, status: v ? 'done' : 'todo', done: v } : t)) }) })) setSheet(null); },
    retime: (i) => { setSheet(null); setTimeout(() => setRetime(i), 180); },
    openTask: (i) => nav('MainTabs', { screen: 'Board', params: { taskId: i.ref.id, projectId: i.ref.projectId, _ts: Date.now() } }, { pop: true }),
    openPost: (i) => nav('ContentModal', { itemId: i.ref.itemId, ...(i.ref.item?.pageId ? { pageId: i.ref.item.pageId } : {}), _ts: Date.now() }),
    openChat: (i) => nav('MainTabs', { screen: 'Chat', params: { sessionKey: i.ref.job?.sessionTarget === 'main' ? 'main' : `agent:${i.ref.job?.agentId || 'main'}:cron:${i.ref.sourceId}` } }, { pop: true }),
  }), [toggle, simple, tz, ownerTz, fail, nav]);

  const open = useCallback((item) => { setList(null); setTimeout(() => setSheet({ item }), item && list ? 180 : 0); nativeHaptic('selection'); }, [list]);
  const openEntry = useCallback((e) => open({ ...runItem(e, e.nextRunAtMs || e.lastRunAtMs || Infinity, Date.now()), whole: true, start: e.nextRunAtMs || Infinity }), [open]);
  // An open sheet follows the data, so Pause and Run now show their effect.
  const shown = useMemo(() => {
    const i = sheet?.item;
    if (!i?.entryId) return i || null;
    const e = data.entries.find((x) => x.id === i.entryId);
    return e ? { ...i, ref: e, off: !e.enabled, title: i.title } : i;
  }, [sheet, data.entries]);

  const create = useCallback((o) => {
    if (!online) { fail('You are offline. Reconnect to add to the calendar.'); return; }
    nativeHaptic('light');
    setForm(newForm({ ...o, type: view === 'jobs' ? 'prompt' : 'event' }, { tz, now: Date.now() }));
  }, [tz, online, view, fail]);

  const saveForm = useCallback(async (f, s, setError) => {
    if (s.same) { setForm(null); return; }
    const go = async (x) => {
      if (x.error) { setError(x.error); return; }
      setBusy(true);
      try {
        await commit(x.ops, { touches: x.touches });
        refresh([x.touches]);
        setForm(null);
        nativeHaptic('success');
        if (!f.edit && x.day !== undefined) setDay(x.day);
        say(x.done);
      } catch (e) { nativeHaptic('error'); setError(e.message); } finally { setBusy(false); }
    };
    if (f.edit?.kind === 'google' && f.edit.repeating) {
      setForm(null);
      setTimeout(() => setAsk({ title: 'Save changes to', body: 'This event repeats.', choices: [{ key: 'one', label: 'Only this event' }, { key: 'all', label: 'Every event in the series' }], onPick: (c) => { const x = saveOps(f, { tz, ownerTz, scope: c.key, now: Date.now(), h24: p.h24 }); if (x.error) { fail(x.error); setForm(f); } else go(x); } }), 180);
      return;
    }
    go(s);
  }, [commit, refresh, say, fail, setDay, tz, ownerTz, p.h24]);

  const pull = useCallback(async () => { setPulling(true); await refresh(); setPulling(false); }, [refresh]);

  // ── Layout numbers ─────────────────────────────────────────────
  const span = view === 'day' ? 1 : land ? 7 : p.span;
  const page = span === 1 ? day : span === 3 ? Math.floor(day / 3) : weekIdx(day, p.ws);
  const firstOf = useCallback((i) => (span === 1 ? i : span === 3 ? i * 3 : weekFromIdx(i, p.ws)), [span, p.ws]);
  const onPage = useCallback((i) => {
    const f = firstOf(i);
    setDayState((d) => { const n = span === 1 ? f : f + (((d - firstOf(span === 3 ? Math.floor(d / 3) : weekIdx(d, p.ws))) % span) + span) % span; return n; });
  }, [firstOf, span, p.ws]);
  const month = monthIdx(day);
  const onMonth = useCallback((m) => setDayState((d) => monthStart(m) + Math.min(civil(d).d, monthLen(m)) - 1), []);
  const openDay = useCallback((d) => { setDayState(d); setPrefs({ view: 'day' }); }, [setPrefs]);
  const goToday = useCallback(() => {
    nativeHaptic('selection');
    const t = partsAt(Date.now(), tz);
    setDay(t.day);
    setGridJump((g) => ({ n: (g.n || 0) + 1, min: t.min }));
  }, [tz, setDay]);

  const c1 = civil(firstOf(page));
  const c2 = civil(firstOf(page) + span - 1);
  const period = view === 'week' ? (c1.m === c2.m ? `${mon3(c1.m)} ${c1.d} – ${c2.d}` : `${mon3(c1.m)} ${c1.d} – ${mon3(c2.m)} ${c2.d}`) : `${view === 'jobs' ? '' : (civil(day).y === civil(today).y ? MONTHS[civil(day).m - 1] : `${mon3(civil(day).m)} ${civil(day).y}`)}`;
  const strip = !land && (view === 'day' || view === 'agenda' || (view === 'week' && !folded)) && !find;

  const counts = useMemo(() => {
    const n = { calendar: data.google.length + data.local.length, booking: data.bookings.filter((b) => ['pending', 'confirmed', 'completed', 'no_show'].includes(b.status)).length + data.calendly.length, task: data.tasks.filter((t) => !t.done && t.status !== 'done').length, post: postItems(data.posts, data.postTitles).length };
    for (const e of data.entries) n[entrySrc(e)] = (n[entrySrc(e)] || 0) + 1;
    return n;
  }, [data]);
  const filtered = hidden.size + hiddenCals.size;
  const troubles = sched.errors;

  const results = useMemo(() => (find?.q?.trim() && view !== 'jobs' ? search(cal, data, find.q, { from: today - 120, to: today + 200 }) : null), [find?.q, cal, data, today, view]);

  // ── Body ───────────────────────────────────────────────────────
  const [bodyH, setBodyH] = useState(0);
  const common = { cal, today, now, tz, h24: p.h24, colors, type, reduce, width, ctx, onOpen: open, onBlocked: fail, onCreate: create, onDrop: tryMove, ws: p.ws };
  // The first connection gets a few seconds before the page calls itself offline.
  const [patient, setPatient] = useState(true);
  useEffect(() => { const t = setTimeout(() => setPatient(false), 8000); return () => clearTimeout(t); }, []);
  const joining = patient && !online && !sched.ready;
  const dead = !joining && !sched.ready && !sched.loading && (!online || troubles.length > 0);
  const waiting = !prefs || !meta.cacheRead || (!sched.ready && !dead);
  const blank = !waiting && !dead && !results && !troubles.length && !toast && !sched.loading && ['month', 'week', 'day'].includes(view) && !land && Object.values(counts).every((n) => !n);
  const cluster = useCallback((items, d) => setList({ title: `${items.length} items`, day: d, items }), []);
  const frequent = useCallback((d) => setList({ title: 'Jobs that run many times', day: d, items: cal.day(d).frequent }), [cal]);

  const card = meta.google === 'off' && !p.noCard ? (
    <View style={[styles.card, { borderColor: withAlpha(colors.text, 0.12), backgroundColor: colors.glassPanel }]}>
      <Ionicons name="logo-google" size={18} color={colors.textSecondary} />
      <Pressable onPress={() => setPanel('connect')} accessibilityRole="button" style={styles.cardText} testID="cal-google-card">
        <Text style={[type.smallStrong, { color: colors.text }]}>Google Calendar is not connected</Text>
        <Text numberOfLines={1} style={[type.small, { color: colors.textMuted }]}>Everything else is here. Tap to add it.</Text>
      </Pressable>
      <Pressable onPress={() => setPrefs({ noCard: true })} accessibilityRole="button" accessibilityLabel="Hide this" style={styles.cardX}><Ionicons name="close" size={17} color={colors.textMuted} /></Pressable>
    </View>
  ) : null;

  let body = null;
  if (waiting) body = <Waiting view={view} colors={colors} />;
  else if (dead) {
    body = (
      <View style={styles.center}>
        <EmptyState icon="cloud-offline-outline" title={online ? 'The calendar could not be read' : 'You are offline'} message={online ? troubles[0]?.error : 'Connect to InfiniBot once and your calendar stays on this phone, even without a connection.'} actionLabel={online ? 'Try again' : undefined} onAction={online ? pull : undefined} />
      </View>
    );
  } else if (view === 'jobs') {
    body = <JobsView entries={data.entries} hidden={hidden} now={now} colors={colors} type={type} onOpen={openEntry} onToggle={toggle} pending={pending} online={online} loading={sched.state.entries?.loading} refreshing={pulling} onRefresh={pull} error={sched.state.entries?.error} bottom={insets.bottom + 90} q={find?.q || ''} />;
  } else if (results) {
    body = (
      <Results rows={results} ctx={ctx} colors={colors} type={type} onOpen={(i) => { open(i); }} bottom={insets.bottom + 40} />
    );
  } else if (view === 'month') {
    body = bodyH ? <MonthView key={`m${p.ws}:${width}`} {...common} month={month} onMonth={onMonth} height={bodyH - insets.bottom} onDay={openDay} /> : null;
  } else if (view === 'agenda') {
    body = <AgendaView key={tz} {...common} day={day} jump={jump} onTopDay={(d) => setDay(d, 'scroll')} onFold={foldNow} refreshing={pulling} onRefresh={pull} card={card} cardH={72} bottom={insets.bottom + 90} />;
  } else {
    body = <TimeGrid key={`g${span}:${p.ws}:${width}`} {...common} api={hour} span={span} page={page} firstOf={firstOf} onPage={onPage} compact={land} hour={hourPx} onHour={setHour} scrollY={delta} jump={gridJump} startMin={today >= firstOf(page) && today < firstOf(page) + span ? Math.max(0, Math.floor((partsAt(now, tz).min - 90) / 60) * 60) : 420} onDay={openDay} onCluster={cluster} onFrequent={frequent} onTz={() => setPanel('filter')} onPicked={() => say('Drag the dots to change the start or end', { icon: 'resize-outline' })} onZoomOut={() => setView(span === 1 ? 'week' : 'month')} />;
  }

  const headBtn = (icon, label, onPress, o = {}) => (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} testID={o.testID} style={styles.headBtn}>
      {o.node || <Ionicons name={icon} size={21} color={o.on ? colors.primary : colors.text} />}
      {o.dot ? <View style={[styles.headDot, { backgroundColor: o.dot, borderColor: colors.background }]} /> : null}
    </Pressable>
  );

  return (
    <GestureHandlerRootView style={styles.fill}>
      <SafeAreaView style={styles.fill} edges={['left', 'right']} testID="cal-screen">
        <AppHeader
          variant="nav"
          title={land ? `${period}, ${c2.y} · ${tzShort(tz, now)}` : 'Schedule'}
          leftIcon="chevron-back"
          leftLabel="Back"
          onLeftPress={() => (navigation?.canGoBack?.() ? navigation.goBack() : navigation?.navigate?.('MainTabs'))}
          rightComponent={(
            <View style={styles.headRight}>
              {sched.loading && !pulling && sched.ready ? <ActivityIndicator size="small" color={colors.textMuted} style={{ marginRight: 2 }} /> : null}
              {view !== 'jobs' ? headBtn(null, `Go to today, ${fmtDay(today, { long: true })}`, goToday, { testID: 'cal-today', node: (
                <View style={[styles.today, { borderColor: day === today ? colors.primary : withAlpha(colors.text, 0.55) }]}><Text style={[type.caption, { fontWeight: '700', lineHeight: 14, color: day === today ? colors.primary : colors.text }]}>{civil(today).d}</Text></View>
              ) }) : null}
              {!land ? headBtn(find ? 'close' : 'search', find ? 'Close search' : 'Search', () => setFind(find ? null : { q: '' }), { testID: 'cal-search' }) : null}
              {headBtn('options-outline', `Filters and options${filtered ? `, ${filtered} hidden` : ''}`, () => setPanel('filter'), { testID: 'cal-filter', on: filtered > 0, dot: troubles.length ? colors.error : filtered ? colors.primary : null })}
              {land || view === 'jobs' ? headBtn('add', view === 'jobs' ? 'Add a job' : 'Add', () => create({ day: view === 'jobs' ? today : day, min: null }), { testID: 'cal-add-head' }) : null}
            </View>
          )}
        />
        {!online && !joining ? (
          <View style={[styles.offline, { backgroundColor: withAlpha(colors.warning || colors.primary, 0.1) }]} accessibilityRole="alert" testID="cal-offline">
            <Ionicons name="cloud-offline-outline" size={15} color={colors.warning || colors.primary} />
            <Text numberOfLines={1} style={[type.small, { color: colors.text, flex: 1 }]}>{gateway?.status === 'connecting' ? 'Connecting…' : 'Offline.'}{meta.savedAt ? ` Showing what was saved ${now - meta.savedAt < 60000 ? 'just now' : relTime(meta.savedAt, now)}.` : sched.ready ? ' Showing the last data.' : ''}</Text>
          </View>
        ) : null}

        {online && troubles.length && !dead && !waiting ? (
          <Pressable onPress={() => setPanel('filter')} accessibilityRole="button" accessibilityLabel={`${troubles.map((x) => x.name).join(', ')} could not be read. Show details`} hitSlop={{ top: 4, bottom: 10 }} style={[styles.offline, { backgroundColor: withAlpha(colors.error, 0.1) }]} testID="cal-trouble">
            <Ionicons name="alert-circle-outline" size={15} color={colors.error} />
            <Text numberOfLines={1} style={[type.small, { color: colors.text, flex: 1 }]}>{troubles.length > 2 ? `${troubles.length} sources` : troubles.map((x) => x.name).join(' and ')} could not be read</Text>
            <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
          </Pressable>
        ) : null}

        {find ? (
          <View style={[styles.search, { borderColor: withAlpha(colors.primary, 0.45), backgroundColor: colors.inputBg }]}>
            <Ionicons name="search" size={17} color={colors.textMuted} />
            <TextInput autoFocus value={find.q} onChangeText={(q) => setFind({ q })} placeholder={view === 'jobs' ? 'Search jobs' : 'Events, jobs, people, posts'} placeholderTextColor={colors.textMuted} accessibilityLabel="Search" returnKeyType="search" autoCorrect={false} style={[type.body, styles.searchIn, { color: colors.text }]} testID="cal-search-input" />
            {find.q ? <Pressable onPress={() => setFind({ q: '' })} accessibilityRole="button" accessibilityLabel="Clear" hitSlop={12}><Ionicons name="close-circle" size={18} color={colors.textMuted} /></Pressable> : null}
          </View>
        ) : null}
        {!land && (!find || view === 'jobs') ? (
          <View style={styles.bar}>
            <Pressable onPress={() => { if (view === 'month' || view === 'jobs') return; const to = folded ? 0 : 1; nativeHaptic('selection'); setFolded(!folded); fold.value = reduce ? to : withTiming(to, { duration: 220 }); }} disabled={view === 'month' || view === 'jobs'} accessibilityRole="button" aria-expanded={!folded} accessibilityLabel={view === 'jobs' ? 'Jobs' : `${fmtDay(day, { long: true, year: true })}. ${folded ? 'Show' : 'Hide'} the month`} style={styles.period} testID="cal-period">
              <Text numberOfLines={1} style={[type.h2, { color: colors.text, flexShrink: 1 }]}>{view === 'jobs' ? 'Jobs' : period}</Text>
              {view === 'month' || view === 'jobs' ? null : <Ionicons name={folded ? 'chevron-down' : 'chevron-up'} size={15} color={colors.textMuted} />}
            </Pressable>
            <View style={[styles.views, { backgroundColor: withAlpha(colors.text, 0.055) }]} accessibilityRole="tablist">
              {VIEWS.map(([k, label]) => {
                const sel = view === k;
                return (
                  <Pressable key={k} onPress={() => setView(k)} accessibilityRole="tab" aria-selected={sel} accessibilityLabel={label} testID={`cal-view-${k}`} style={[styles.view, sel && styles.viewOn]}>
                    <View style={[styles.viewIn, sel && { backgroundColor: withAlpha(colors.primary, 0.16) }]}>
                      <Glyph name={k} color={sel ? colors.primaryOnTint : colors.textSecondary} />
                      {sel ? <Text style={[type.smallStrong, { color: colors.primaryOnTint }]}>{label}</Text> : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
        {strip && !waiting && !dead ? <DateStrip key={`s${p.ws}:${width}`} cal={cal} day={day} onDay={setDay} fold={fold} onFold={onFold} width={width} ws={p.ws} today={today} colors={colors} type={type} reduce={reduce} /> : null}

        <View style={styles.fill} onLayout={(e) => setBodyH(e.nativeEvent.layout.height)}>
          <Animated.View key={results ? 'find' : waiting ? 'wait' : `${view}${land}`} entering={reduce ? undefined : FadeIn.duration(180)} style={styles.fill}>{body}</Animated.View>
        </View>

        {!land && view !== 'jobs' && !waiting && !dead && !results ? (
          <Pressable onPress={() => create({ day: view === 'month' && month === monthIdx(today) ? today : day, min: null })} accessibilityRole="button" accessibilityLabel="Add to calendar" testID="cal-add" style={({ pressed }) => [styles.fab, { bottom: insets.bottom + 16, backgroundColor: colors.primary, opacity: pressed ? 0.85 : online ? 1 : 0.5 }]}>
            <Ionicons name="add" size={28} color={colors.onPrimary} />
          </Pressable>
        ) : null}
        {blank ? (
          <View pointerEvents="none" style={[styles.hint, { bottom: insets.bottom + 16, backgroundColor: colors.glassSheet }]} testID="cal-hint">
            <Text style={[type.bodyStrong, { color: colors.text }]}>Nothing scheduled yet</Text>
            <Text style={[type.small, { color: colors.textSecondary }]}>{view === 'month' ? 'Hold a day' : 'Hold a time'} to add something there</Text>
          </View>
        ) : null}
        <Toast toast={toast} onUndo={undo} onClose={() => setToast(null)} bottom={insets.bottom + (land ? 12 : 82)} />
      </SafeAreaView>

      <EventSheet item={shown} onClose={() => setSheet(null)} ctx={ctx} send={sched.send} side={land} calendars={data.calendars} agents={lists.agents} busy={busy} on={on} />
      <EditSheet form={form} onClose={() => setForm(null)} onSave={saveForm} ctx={ctx} send={sched.send} side={land} calendars={data.calendars} google={meta.google} lists={lists} saving={busy} onNeed={needLists} />
      <ConfirmSheet ask={ask} onPick={answer} onClose={() => setAsk(null)} side={land} />
      <ListSheet list={list} onClose={() => setList(null)} side={land} ctx={ctx} onOpen={(i) => (i.whole ? (setList(null), setTimeout(() => openEntry(i.ref), 180)) : open(i))} />
      <FilterSheet visible={panel === 'filter'} onClose={() => setPanel(null)} side={land} prefs={p} setPrefs={setPrefs} counts={counts} calendars={data.calendars} errors={troubles} meta={meta} ctx={ctx} savedAt={meta.savedAt} onConnect={() => { setPanel(null); setTimeout(() => setPanel('connect'), 180); }} onRetry={(k) => refresh([k])} />
      <ConnectSheet visible={panel === 'connect'} onClose={() => setPanel(null)} side={land} meta={meta} send={sched.send} online={online} onDone={(t) => { setPanel(null); say(t); refresh(['google', 'calendly']); }} />
      <BottomSheet visible={!!retime} onClose={() => setRetime(null)} title="New time" side={land} maxHeightRatio={0.92}>
        {retime ? <DatePickerPanel date={ymd(partsAt(retime.start, tz).day)} time={hm(partsAt(retime.start, tz).min)} onCancel={() => setRetime(null)} onDone={(v) => { const i = retime; setRetime(null); const d = parseDay(v.date); const m = parseHm(v.time); if (d === null || m === null) { fail('Pick a day and a time.'); return; } setTimeout(() => tryMove(i, { day: d, min: m }), 180); }} /> : null}
      </BottomSheet>
    </GestureHandlerRootView>
  );
}

function Results({ rows, ctx, colors, type, onOpen, bottom }) {
  if (!rows.length) return <View style={styles.center}><EmptyState icon="search" title="No match" message="Try part of a title, a person or an email. Search covers the last 4 months and the next 6." /></View>;
  return (
    <Animated.ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: bottom }} testID="cal-results">
      <Text style={[type.caption, { color: colors.textMuted, paddingHorizontal: 16, paddingVertical: 6 }]} accessibilityLiveRegion="polite">{rows.length >= 60 ? 'First 60 matches' : `${rows.length} match${rows.length === 1 ? '' : 'es'}`}</Text>
      {rows.map((i) => {
        const at = i.allDay ? { day: i.d0 } : i.start ? partsAt(i.start, ctx.tz) : null;
        return <ItemRow key={i.key} item={i} time={at ? (Math.abs(at.day - ctx.today) < 2 ? ['Yest.', 'Today', 'Tmrw'][at.day - ctx.today + 1] : fmtDay(at.day).slice(4)) : ''} time2={i.allDay ? 'all day' : at ? (ctx.h24 ? hm(at.min) : `${Math.floor(at.min / 60) % 12 || 12}:${String(at.min % 60).padStart(2, '0')} ${at.min < 720 ? 'AM' : 'PM'}`) : ''} colors={colors} type={type} now={ctx.now} onOpen={(x) => onOpen(x.job ? { ...x, whole: true } : x)} />;
      })}
    </Animated.ScrollView>
  );
}

/** The shape of the coming view, so nothing jumps when the data lands. */
function Waiting({ view, colors }) {
  const line = withAlpha(colors.text, 0.07);
  if (view === 'month') {
    return <View style={styles.fill} accessibilityLabel="Loading calendar">{[0, 1, 2, 3, 4].map((r) => <View key={r} style={[styles.wMonth, { borderTopColor: line }]}>{[0, 1, 2, 3, 4, 5, 6].map((c) => <View key={c} style={styles.wCell}><Skeleton width={20} height={16} radius={8} />{(r * 7 + c) % 3 ? <Skeleton height={13} radius={4} /> : null}{(r + c) % 4 === 1 ? <Skeleton height={13} radius={4} /> : null}</View>)}</View>)}</View>;
  }
  return <View style={[styles.fill, { padding: 16, gap: 18 }]} accessibilityLabel="Loading calendar">{[0, 1, 2, 3, 4, 5, 6].map((i) => <View key={i} style={{ flexDirection: 'row', gap: 14 }}><Skeleton width={46} height={14} /><View style={{ flex: 1, gap: 6 }}><Skeleton height={16} width={`${88 - ((i * 17) % 40)}%`} /><Skeleton height={12} width={`${50 - ((i * 11) % 25)}%`} /></View></View>)}</View>;
}

const styles = themedStyles(() => ({
  fill: { flex: 1 },
  center: { flex: 1, justifyContent: 'center' },
  headRight: { flexDirection: 'row', alignItems: 'center' },
  headBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headDot: { position: 'absolute', top: 10, right: 9, width: 9, height: 9, borderRadius: 5, borderWidth: 1.5 },
  today: { width: 23, height: 23, borderRadius: 7, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  offline: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 30, paddingHorizontal: 16 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 46, paddingLeft: 16, paddingRight: 8, gap: 8 },
  period: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, flexShrink: 1 },
  views: { flexDirection: 'row', height: 36, borderRadius: 18, alignItems: 'center', paddingHorizontal: 1 },
  view: { minWidth: 37, height: 44, alignItems: 'center', justifyContent: 'center' },
  viewOn: {},
  viewIn: { height: 32, minWidth: 35, borderRadius: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 9 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 9, height: 44, marginHorizontal: 12, marginTop: 6, marginBottom: 2, borderRadius: 14, borderWidth: 1, paddingHorizontal: 12 },
  searchIn: { flex: 1, height: 42, ...(Platform.OS === 'web' ? { outlineStyle: 'none' } : {}) },
  fab: { position: 'absolute', right: 16, width: 54, height: 54, borderRadius: 18, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 10 },
  hint: { position: 'absolute', left: 0, right: 86, gap: 1, paddingLeft: 16, paddingVertical: 8 },
  card: { height: 60, marginHorizontal: 12, marginTop: 8, borderRadius: 14, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 14 },
  cardText: { flex: 1, minHeight: 44, justifyContent: 'center' },
  cardX: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  wMonth: { flex: 1, flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  wCell: { flex: 1, padding: 4, gap: 5 },
}));
