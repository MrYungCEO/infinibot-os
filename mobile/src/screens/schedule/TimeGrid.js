/**
 * Week, three-day and day view: one vertical scroll shared by every page, day
 * headers and the all-day row moving with the grid.
 *
 * Everything that is touched is worked out from the finger position (one
 * gesture on the whole grid), so a page is plain views and scrolling stays on
 * the UI thread. Hold an event to lift it, hold an empty slot to create, pinch
 * to change how tall an hour is.
 */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Gesture, GestureDetector, ScrollView as GHScrollView } from 'react-native-gesture-handler';
import Animated, { cancelAnimation, runOnJS, scrollTo, useAnimatedReaction, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useFrameCallback, useSharedValue, withTiming } from 'react-native-reanimated';
import { withAlpha } from '../../theme/color-utils';
import { nativeHaptic } from '../../lib/native-haptic';
import { SNAP, civil, clamp, clockChange, dow3, fmtDay, fmtMin, fmtRange, partsAt, snapMin, tzShort } from './time';
import { hitBox, layoutDay, layoutLanes } from './layout';
import { rules } from './move';
import { EventBox, EventChip, mix, tint } from './look';
import { HOLD, Pages, holdPan, usePager } from './Pager';
import { themedStyles } from '../../theme/themed-styles';

const Scroll = Animated.createAnimatedComponent(GHScrollView);
export const GUTTER = 48;
const LANE = 28;
const MIN_H = 30;
const MAX_H = 168;
const web = Platform.OS === 'web';

const isNew = (i) => i?.key === 'new';

/** Fingers on the grid must not scroll the page or open the browser menu while an event is lifted. */
export function useWebDragGuard(active) {
  useEffect(() => {
    if (!web) return undefined;
    const stop = (e) => { if (active.current || e.touches?.length > 1) e.preventDefault(); };
    const menu = (e) => { if (active.current || e.target?.closest?.('[data-testid^="cal-"]')) e.preventDefault(); };
    // Capture phase: after a scroll the list stops touchmove from bubbling, and an
    // unseen move lets the browser scroll away with (and cancel) the drag.
    document.addEventListener('touchmove', stop, { passive: false, capture: true });
    document.addEventListener('contextmenu', menu);
    return () => { document.removeEventListener('touchmove', stop, { capture: true }); document.removeEventListener('contextmenu', menu); };
  }, [active]);
}

/** Announces a block to a screen reader (and keyboard) while touches go to the grid. */
export const blockA11y = (label, onPress, testID) => ({
  accessible: true, accessibilityRole: 'button', accessibilityLabel: label, testID,
  onAccessibilityTap: onPress,
  ...(web ? { tabIndex: 0, onClick: (e) => { if (e.detail === 0) onPress(); }, onKeyDown: (e) => { if (e.key === 'Enter') onPress(); } } : {}),
});

export const TimeGrid = memo(function TimeGrid(props) {
  const { cal, span, page, onPage, width, tz, h24, now, today, colors, type, reduce, hour, onHour, scrollY: outer, ctx, api, compact } = props;
  const gutter = GUTTER;
  const colW = (width - gutter) / span;
  const live = useRef(props);
  live.current = props;
  live.colW = colW;

  const pager = usePager({ index: page, width: width - gutter, onIndex: onPage, reduce });
  const [viewH, setViewH] = useState(0);
  const hourPx = useSharedValue(hour);
  const y = useSharedValue(0);
  const ref = useAnimatedRef();
  const dragging = useRef(false);
  useWebDragGuard(dragging);

  // ── Scroll ─────────────────────────────────────────────────────
  const minH = Math.max(MIN_H, viewH / 24);
  const start = useRef(false);
  useEffect(() => {
    if (!viewH || start.current) return;
    start.current = true;
    const at = live.current.startMin ?? 7 * 60;
    const to = clamp((at / 60) * hour - 20, 0, hour * 24 - viewH);
    const go = () => ref.current?.scrollTo?.({ y: to, animated: false });
    go();
    requestAnimationFrame(go);
  }, [viewH]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!viewH || props.jump?.n === undefined) return;
    ref.current?.scrollTo?.({ y: clamp((props.jump.min / 60) * hour - viewH * 0.35, 0, hour * 24 - viewH), animated: !reduce });
  }, [props.jump?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const onScroll = useAnimatedScrollHandler((e) => {
    const d = e.contentOffset.y - y.value;
    y.value = e.contentOffset.y;
    if (outer) outer.value = d;
  });

  // ── Boxes ──────────────────────────────────────────────────────
  const boxes = useRef(new Map());
  const dayBoxes = useCallback((n) => {
    const k = `${n}:${Math.round(hour)}:${span}`;
    const c = boxes.current;
    if (c.cal !== cal) { c.clear(); c.cal = cal; }
    if (!c.has(k)) c.set(k, layoutDay(cal.day(n).timed, { maxCols: colW > 220 ? 4 : colW > 90 ? 3 : 2, minMin: Math.min(60, Math.ceil((22 / hour) * 60)), fold: colW < 90 }));
    return c.get(k);
  }, [cal, hour, span, colW]);
  // Gestures read the boxes through this: data that refreshes while a finger is
  // down must not rebuild the gesture, which would end the drag half way.
  live.dayBoxes = dayBoxes;

  // ── Lifted item ────────────────────────────────────────────────
  const [lift, setLiftState] = useState(null); // { item, mode: 'drag' | 'picked' }
  const lifted = useRef(null);
  const setLift = useCallback((v) => { lifted.current = v; setLiftState(v); }, []);
  const active = useSharedValue(0); // 1 = follows the finger
  const gCol = useSharedValue(0);
  const gMin = useSharedValue(0);
  const gLen = useSharedValue(60);
  const grab = useSharedValue(0);
  const finger = useSharedValue({ x: 0, y: 0 });
  const liftY = useSharedValue(0); // where the hold began, so an event near the edge waits for the finger
  const edge = useRef({ side: 0, t: null });
  const tickRef = useRef('');

  const firstOf = (i) => live.current.firstOf(i);
  const setEdge = useCallback((side) => {
    const e = edge.current;
    if (e.side === side) return;
    e.side = side;
    clearInterval(e.t);
    if (side) e.t = setInterval(() => { nativeHaptic('light'); live.current.onPage(live.current.page + side); }, 750);
  }, []);
  useEffect(() => () => clearInterval(edge.current.t), []);

  const begin = useCallback((px, py) => {
    const p = live.current;
    const w = live.colW;
    const col = clamp(Math.floor((px - gutter) / w), 0, p.span - 1);
    const n = firstOf(p.page) + col;
    const m = (py / p.hour) * 60;
    const box = px < gutter ? null : pick(live.dayBoxes(n), px - gutter - col * w, py, w, p.hour);
    if (box?.cluster) { p.onCluster(box.cluster, n); return; }
    let item = box?.item;
    if (item) {
      const r = rules(item, p.ctx);
      if (!r.move) { nativeHaptic('warning'); p.onBlocked(r.why); return; }
      const head = item.cut ? partsAt(item.start, p.tz).min - 1440 * (n - partsAt(item.start, p.tz).day) : item.a;
      gMin.value = head;
      gLen.value = Math.max(item.point ? (22 / p.hour) * 60 : SNAP, (item.end - item.start) / 60000);
      grab.value = m - head;
    } else {
      if (!p.ctx.online) { nativeHaptic('warning'); p.onBlocked('You are offline. Reconnect to add to the calendar.'); return; }
      item = { key: 'new', src: 'calendar', title: 'New', start: 0, end: 0 };
      gMin.value = clamp(Math.floor(m / 30) * 30, 0, 1410);
      gLen.value = 60;
      grab.value = m - gMin.value;
    }
    gCol.value = col;
    nativeHaptic('medium');
    dragging.current = true;
    active.value = 1;
    tickRef.current = '';
    setLift({ item, mode: 'drag', from: n, min: gMin.value, moved: false });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const finish = useCallback((ok) => {
    setEdge(0);
    if (!dragging.current) return;
    dragging.current = false;
    active.value = 0;
    const p = live.current;
    const l = lifted.current;
    setLift(null);
    if (!l || !ok) return;
    const min = snapMin(gMin.value);
    const day = firstOf(p.page) + gCol.value;
    if (isNew(l.item)) { p.onCreate({ day, min: clamp(min, 0, 1425), len: 60 }); return; }
    const wasDay = l.item.cut ? l.from : l.item.day;
    if (day === wasDay && Math.abs(gMin.value - l.min) < 1) {
      if (!rules(l.item, p.ctx).resize) return;
      setLift({ ...l, mode: 'picked' });
      p.onPicked?.();
      return;
    }
    p.onDrop(l.item, min < 0 ? { day: day - 1, min: min + 1440 } : { day, min });
  }, [setEdge]); // eslint-disable-line react-hooks/exhaustive-deps

  const follow = () => {
    'worklet';
    const col = Math.max(0, Math.min(span - 1, Math.floor((finger.value.x - gutter) / colW)));
    const m = ((finger.value.y + y.value) / hourPx.value) * 60 - grab.value;
    const s = Math.max(SNAP - gLen.value, Math.min(1440 - SNAP, Math.round(m / SNAP) * SNAP));
    // Until the finger really moves, the event stays exactly where it was.
    if (col !== gCol.value || Math.abs(m - gMin.value) >= SNAP / 2) { gCol.value = col; gMin.value = s; }
  };
  useFrameCallback(() => {
    if (!active.value || !viewH) return;
    const f = finger.value.y;
    const zone = Math.min(56, viewH * 0.17);
    const v = f < zone && f < liftY.value - 10 ? (f - zone) / 6 : f > viewH - zone && f > liftY.value + 10 ? (f - viewH + zone) / 6 : 0;
    if (!v) return;
    const to = Math.max(0, Math.min(hourPx.value * 24 - viewH, y.value + Math.max(-11, Math.min(11, v))));
    if (to === y.value) return;
    scrollTo(ref, 0, to, false);
    y.value = to;
    follow();
  });
  const onTick = useCallback((col, min) => {
    const k = `${col}:${min}`;
    if (dragging.current && tickRef.current && tickRef.current !== k) nativeHaptic('selection');
    tickRef.current = k;
  }, []);
  useAnimatedReaction(() => (active.value ? `${gCol.value}:${gMin.value}` : ''), (v, was) => { if (v && v !== was) runOnJS(onTick)(gCol.value, gMin.value); });

  const tap = useCallback((px, py) => {
    const p = live.current;
    if (lifted.current?.mode === 'picked') { setLift(null); return; }
    const w = live.colW;
    const col = clamp(Math.floor((px - gutter) / w), 0, p.span - 1);
    const n = firstOf(p.page) + col;
    const box = px < gutter ? null : pick(live.dayBoxes(n), px - gutter - col * w, py, w, p.hour);
    if (box?.cluster) p.onCluster(box.cluster, n);
    else if (box) p.onOpen(box.item);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomStart = useSharedValue(0);
  const zoomAt = useSharedValue(0);
  const zoomRaw = useSharedValue(1);
  const endZoom = useCallback((h, raw, vel) => {
    const p = live.current;
    if (raw < 0.7 && h <= minH + 1 && p.onZoomOut) p.onZoomOut();
    else p.onHour(h);
    return vel;
  }, [minH]);

  const gesture = useMemo(() => {
    const drag = holdPan()
      .onStart((e) => { finger.value = { x: e.x, y: e.y - y.value }; liftY.value = e.y - y.value; runOnJS(begin)(e.x, e.y); })
      .onUpdate((e) => {
        // x/y are in content space and move with autoscroll, so track the finger in the viewport.
        finger.value = { x: e.x, y: e.y - y.value };
        if (!active.value) return;
        follow();
        runOnJS(setEdge)(e.x > width - 14 ? 1 : e.x < gutter - 22 ? -1 : 0);
      })
      .onFinalize((e, ok) => { runOnJS(finish)(ok); });
    const pinch = Gesture.Pinch()
      .onStart((e) => { zoomStart.value = hourPx.value; zoomAt.value = (e.focalY) / hourPx.value; zoomRaw.value = 1; })
      .onUpdate((e) => {
        zoomRaw.value = e.scale;
        const h = Math.max(minH, Math.min(MAX_H, zoomStart.value * e.scale));
        const f = e.focalY - y.value;
        hourPx.value = h;
        const to = Math.max(0, zoomAt.value * h - f);
        y.value = to;
        scrollTo(ref, 0, to, false);
      })
      .onEnd(() => { runOnJS(endZoom)(hourPx.value, zoomRaw.value, 0); });
    const press = Gesture.Tap().maxDuration(HOLD - 20).maxDistance(10).onEnd((e, ok) => { if (ok) runOnJS(tap)(e.x, e.y); });
    return Gesture.Race(drag, pinch, pager.pan, press);
  }, [pager.pan, begin, finish, tap, endZoom, setEdge, width, colW, span, minH]); // eslint-disable-line react-hooks/exhaustive-deps

  const bodyStyle = useAnimatedStyle(() => ({ height: hourPx.value * 24 }));
  const ghostStyle = useAnimatedStyle(() => ({
    left: gutter + gCol.value * colW + 1,
    width: colW - 3,
    top: (gMin.value / 60) * hourPx.value,
    height: Math.max(22, (gLen.value / 60) * hourPx.value),
  }), [colW]);

  // ── Resize handles ─────────────────────────────────────────────
  const from = useSharedValue({ m: 0, l: 0 });
  const resized = useCallback((len, min) => {
    dragging.current = false;
    const p = live.current;
    const l = lifted.current;
    setLift(null);
    if (l) p.onDrop(l.item, { day: l.item.cut ? partsAt(l.item.start, p.tz).day : l.item.day, min: ((min % 1440) + 1440) % 1440, durMs: Math.round(len) * 60000 });
  }, []);
  const hold = useCallback((v) => { dragging.current = v; }, []);
  const handles = useMemo(() => ['top', 'bottom'].map((side) => Gesture.Pan().minDistance(2)
    .onStart(() => { from.value = { m: gMin.value, l: gLen.value }; runOnJS(hold)(true); })
    .onUpdate((e) => {
      const d = (e.translationY / hourPx.value) * 60;
      const was = `${gMin.value}:${gLen.value}`;
      if (side === 'bottom') gLen.value = Math.max(SNAP, Math.min(1440 - from.value.m, Math.round((from.value.m + from.value.l + d) / SNAP) * SNAP - from.value.m));
      else {
        const end = from.value.m + from.value.l;
        gMin.value = Math.max(0, Math.min(end - SNAP, Math.round((from.value.m + d) / SNAP) * SNAP));
        gLen.value = end - gMin.value;
      }
      if (was !== `${gMin.value}:${gLen.value}`) runOnJS(nativeHaptic)('selection');
    })
    .onEnd(() => { runOnJS(resized)(gLen.value, gMin.value); })), [resized, hold]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (lifted.current?.mode === 'picked' && !dragging.current) setLift(null); }, [page, span]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { cancelAnimation(hourPx); hourPx.value = Math.max(hour, minH); }, [hour, minH]); // eslint-disable-line react-hooks/exhaustive-deps
  if (api) api.current = { zoomTo: (h) => { hourPx.value = withTiming(h, { duration: 200 }); onHour(h); } };

  // ── All-day row ────────────────────────────────────────────────
  const [open, setOpen] = useState(false);
  const first = firstOf(page);
  const lanesOf = useCallback((i) => {
    const f = live.current.firstOf(i);
    const seen = new Map();
    for (let n = f; n < f + span; n++) for (const it of cal.day(n).allDay) seen.set(it.key, it);
    return layoutLanes([...seen.values()], f, span);
  }, [cal, span]);
  const lanes = lanesOf(page);
  const laneCount = lanes.reduce((m, l) => Math.max(m, l.lane + 1), 0);
  const busy = Array.from({ length: span }, (_, i) => cal.day(first + i).frequent).some((f) => f.length);
  const max = open ? 8 : compact ? 1 : span === 1 ? 3 : 2;
  const shown = Math.min(laneCount, max);
  const base = span > 1 ? (compact ? 28 : 44) : 0;
  const topH = shown * LANE + (busy ? LANE : 0) + (shown || busy ? 4 : 0);

  // Hold an all-day item and slide it to another day.
  const [slide, setSlide] = useState(null);
  const sCol = useSharedValue(0);
  const slideOn = useRef(null);
  const headBegin = useCallback((px, py) => {
    const p = live.current;
    const col = clamp(Math.floor(px / live.colW), 0, p.span - 1);
    const l = live.lanes.find((x) => x.lane === Math.floor((py - live.base) / LANE) && x.a <= col && x.b >= col);
    if (!l) return;
    const r = rules(l.item, p.ctx);
    if (!r.move || p.span === 1) { nativeHaptic('warning'); p.onBlocked(r.move ? 'Open the week or month view to drag this to another day.' : r.why); return; }
    nativeHaptic('medium');
    dragging.current = true;
    sCol.value = col;
    slideOn.current = { l, from: col, col };
    setSlide(slideOn.current);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const headMove = useCallback((px) => {
    const s = slideOn.current;
    const col = clamp(Math.floor(px / live.colW), 0, live.current.span - 1);
    if (!s || col === s.col) return;
    nativeHaptic('selection');
    slideOn.current = { ...s, col };
    setSlide(slideOn.current);
  }, []);
  const headEnd = useCallback((ok) => {
    const s = slideOn.current;
    slideOn.current = null;
    setTimeout(() => { dragging.current = false; }, 50);
    setSlide(null);
    if (!s || !ok || s.col === s.from) return;
    const { item } = s.l;
    live.current.onDrop(item, { day: item.d0 + s.col - s.from, min: item.allDay ? 0 : partsAt(item.start, live.current.tz).min });
  }, []);
  live.lanes = lanes;
  live.base = base;
  const headGesture = useMemo(() => Gesture.Race(
    holdPan().onStart((e) => { runOnJS(headBegin)(e.x, e.y); }).onUpdate((e) => { runOnJS(headMove)(e.x); }).onFinalize((e, ok) => { runOnJS(headEnd)(ok); }),
    pager.pan,
  ), [pager.pan, headBegin, headMove, headEnd]);
  const openAllDay = useCallback((item) => { if (!dragging.current) live.current.onOpen(item); }, []);

  return (
    <View style={styles.fill} testID="cal-grid">
      <View style={[styles.head, { borderBottomColor: withAlpha(colors.text, 0.1) }]}>
        <View style={{ width: gutter, alignItems: 'center', justifyContent: 'flex-end' }}>
          {span > 1 || topH ? (
            <Pressable onPress={laneCount > max || open ? () => setOpen((v) => !v) : props.onTz} accessibilityRole="button" accessibilityLabel={laneCount > max || open ? (open ? 'Show fewer all-day items' : `Show all ${laneCount} all-day rows`) : `Times are in ${tz}. Change`} hitSlop={10} style={styles.tz}>
              {laneCount > max || open ? <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSecondary} /> : <Text style={[type.caption, { color: colors.textMuted, letterSpacing: -0.4 }]}>{tzShort(tz, now).length > 6 ? tzShort(tz, now).slice(3) : tzShort(tz, now)}</Text>}
            </Pressable>
          ) : null}
        </View>
        <GestureDetector gesture={headGesture} touchAction="pan-y">
          <View style={[{ flex: 1, height: base + topH }, web && styles.noSelect]} collapsable={false}>
            <Pages pager={pager} style={styles.fill} render={(i) => (
              <HeadPage cal={cal} first={firstOf(i)} lanes={lanesOf(i)} max={max} span={span} colW={colW} today={today} now={now} colors={colors} type={type} onDay={props.onDay} onOpen={openAllDay} onFrequent={props.onFrequent} onMore={() => setOpen(true)} showBusy={busy} compact={compact} hide={slide?.l.item.key} />
            )} />
            {slide ? (
              <View pointerEvents="none" style={[styles.lane, styles.ghostBox, { top: base + slide.l.lane * LANE + 1, left: (slide.l.a + slide.col - slide.from) * colW + 1, width: (slide.l.b - slide.l.a + 1) * colW - 3, flex: undefined }]}>
                <EventChip item={slide.l.item} colors={colors} type={type} now={now} small={colW < 60} lifted />
              </View>
            ) : null}
          </View>
        </GestureDetector>
      </View>

      <Scroll
        ref={ref}
        style={styles.fill}
        onLayout={(e) => setViewH(e.nativeEvent.layout.height)}
        onScroll={onScroll}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 0 }}
        testID="cal-scroll"
      >
        <GestureDetector gesture={gesture} touchAction="pan-y">
          <Animated.View style={[bodyStyle, web && styles.noSelect]} collapsable={false}>
            <Hours colors={colors} type={type} h24={h24} nowMin={today >= first && today < first + span ? partsAt(now, tz).min : null} hour={hour} />
            <Pages pager={pager} style={[StyleSheet.absoluteFill, { left: gutter }]} render={(i, cur) => (
              <BodyPage cal={cal} first={firstOf(i)} span={span} colW={colW} hour={hour} dayBoxes={dayBoxes} now={now} today={today} tz={tz} h24={h24} colors={colors} type={type} onOpen={props.onOpen} onCluster={props.onCluster} hide={cur ? lift?.item?.key : null} />
            )} />
            {lift ? (
              <Animated.View style={[styles.ghost, ghostStyle]} pointerEvents="box-none">
                <Ghost item={lift.item} now={now} colW={colW} gMin={gMin} gLen={gLen} gCol={gCol} first={first} span={span} h24={h24} colors={colors} type={type} hour={hour} />
                {lift.mode === 'picked' ? handles.map((g, i) => (
                  <GestureDetector key={i} gesture={g} touchAction="none">
                    <View style={[styles.handle, i ? styles.hBottom : styles.hTop]} collapsable={false} testID={i ? 'cal-resize-end' : 'cal-resize-start'} accessibilityLabel={i ? 'Drag to change the end' : 'Drag to change the start'}>
                      <View style={[styles.knob, { borderColor: tint(lift.item), backgroundColor: colors.background }]} />
                    </View>
                  </GestureDetector>
                )) : null}
              </Animated.View>
            ) : null}
          </Animated.View>
        </GestureDetector>
      </Scroll>
    </View>
  );
});

function rect(b, w, hour) {
  const cw = (w - 2) / b.cols;
  return { ...b, x: 1 + b.col * cw, y: (b.a / 60) * hour, w: cw - (b.cols > 1 ? 1.5 : 1), h: Math.max(20, ((b.b - b.a) / 60) * hour - 1.5) };
}
const pick = (list, x, y, w, hour) => hitBox(list.map((b) => rect(b, w, hour)), x, y, 8);

const Hours = memo(function Hours({ colors, type, h24, nowMin, hour }) {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {Array.from({ length: 24 }, (_, h) => (
        <View key={h} style={[styles.hour, { top: `${(h / 24) * 100}%` }]}>
          {h && !(nowMin !== null && Math.abs(nowMin - h * 60) < (11 / hour) * 60) ? <Text style={[type.caption, styles.hourText, { color: colors.textMuted }]}>{h24 ? `${String(h).padStart(2, '0')}:00` : fmtMin(h * 60)}</Text> : null}
          <View style={[styles.line, { backgroundColor: withAlpha(colors.text, 0.075) }]} />
        </View>
      ))}
      {hour >= 96 ? Array.from({ length: 24 }, (_, h) => <View key={`m${h}`} style={[styles.half, { top: `${((h + 0.5) / 24) * 100}%`, backgroundColor: withAlpha(colors.text, 0.035) }]} />) : null}
      {nowMin !== null ? <Text style={[type.caption, styles.nowText, { top: `${(nowMin / 1440) * 100}%`, color: colors.primary }]}>{h24 ? fmtMin(nowMin, true) : `${Math.floor(nowMin / 60) % 12 || 12}:${String(nowMin % 60).padStart(2, '0')}`}</Text> : null}
    </View>
  );
});

const HeadPage = memo(function HeadPage({ cal, first, lanes, max, span, colW, today, now, colors, type, onDay, onOpen, onFrequent, onMore, showBusy, compact, hide }) {
  const shown = Math.min(lanes.reduce((m, l) => Math.max(m, l.lane + 1), 0), max);
  const over = lanes.filter((l) => l.lane >= max);
  const hidden = over.length;
  const base = span > 1 ? (compact ? 28 : 44) : 0;
  return (
    <View style={styles.fill}>
      {span > 1 ? (
        <View style={[styles.days, { height: base }]}>
          {Array.from({ length: span }, (_, i) => {
            const n = first + i;
            const c = civil(n);
            const t = n === today;
            return (
              <Pressable key={n} onPress={() => onDay(n)} accessibilityRole="button" accessibilityLabel={`${fmtDay(n, { long: true })}${t ? ', today' : ''}. Open day`} testID={`cal-head-${n}`} hitSlop={compact ? { top: 8, bottom: 8 } : undefined} style={[styles.day, compact && styles.dayRow]}>
                <Text style={[type.caption, { color: t ? colors.primary : colors.textMuted, lineHeight: 14 }]}>{dow3(c.dow)}</Text>
                <View style={[styles.num, t && { backgroundColor: colors.primary }]}>
                  <Text style={[type.bodyStrong, { lineHeight: 20, color: t ? colors.onPrimary : n < today ? colors.textMuted : colors.text }]}>{c.d}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {lanes.filter((l) => l.lane < shown).map((l) => (
        <Pressable
          key={l.item.key}
          onPress={() => onOpen(l.item)}
          hitSlop={{ top: 8, bottom: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`${l.item.title}, all day`}
          testID={`cal-allday-${l.item.key}`}
          style={[styles.lane, { top: base + l.lane * LANE + 1, left: l.a * colW + 1, width: (l.b - l.a + 1) * colW - 3 }, hide === l.item.key && styles.lifted]}
        >
          <EventChip item={l.item} colors={colors} type={type} now={now} small={colW < 60} before={l.before} after={l.after} />
        </Pressable>
      ))}
      {showBusy && span > 1 ? <BusyBar cal={cal} first={first} span={span} today={today} top={base + shown * LANE + 1} colors={colors} type={type} onFrequent={onFrequent} /> : showBusy ? Array.from({ length: span }, (_, i) => {
        const f = cal.day(first + i).frequent;
        const runs = f.reduce((s, x) => s + (x.count || 0), 0);
        if (!f.length) return null;
        const wide = colW > 150;
        return (
          <Pressable key={i} onPress={() => onFrequent(first + i)} hitSlop={{ top: 6, bottom: 8 }} accessibilityRole="button" accessibilityLabel={`${f.length} jobs that run many times a day, ${runs} runs`} testID={`cal-frequent-${first + i}`}
            style={[styles.busy, { top: base + shown * LANE + 1, left: i * colW + 1, width: colW - 3, borderColor: withAlpha(colors.text, 0.12), justifyContent: wide ? 'flex-start' : 'center' }]}>
            {colW > 56 ? <Ionicons name="repeat" size={13} color={colors.textMuted} /> : null}
            <Text numberOfLines={1} style={[type.caption, { color: colors.textSecondary, flexShrink: 1 }]}>{wide ? `${f.length} frequent job${f.length === 1 ? '' : 's'}${runs ? ` · ${runs} runs` : ''}` : runs || f.length}</Text>
            {wide ? <View style={styles.fill} /> : null}
            {wide ? <Ionicons name="chevron-forward" size={13} color={colors.textMuted} /> : null}
          </Pressable>
        );
      }) : null}
      {hidden && max < 8 ? (
        <Pressable onPress={onMore} hitSlop={10} accessibilityRole="button" accessibilityLabel={`${hidden} more all-day items`} style={[styles.more, { left: (Math.min(...over.map((l) => l.a)) + 1) * colW - 32, top: base + (shown - 1) * LANE + 3, backgroundColor: colors.glassPanel, borderColor: withAlpha(colors.text, 0.2) }]}>
          <Text style={[type.caption, { color: colors.textSecondary }]}>+{hidden}</Text>
        </Pressable>
      ) : null}
    </View>
  );
});

/** Week view: these jobs run much the same every day, so they are said once, not seven times. */
function BusyBar({ cal, first, span, today, top, colors, type, onFrequent }) {
  const days = Array.from({ length: span }, (_, i) => cal.day(first + i).frequent);
  const jobs = new Set(days.flat().map((f) => f.entry.id)).size;
  if (!jobs) return null;
  const runs = days.map((d) => d.reduce((s, x) => s + (x.count || 0), 0));
  const lo = Math.min(...runs);
  const hi = Math.max(...runs);
  const day = today >= first && today < first + span ? today : first + days.findIndex((d) => d.length);
  const label = `${jobs} frequent job${jobs === 1 ? '' : 's'}${hi ? ` · ${lo === hi ? hi : `${lo}–${hi}`} runs a day` : ''}`;
  return (
    <Pressable onPress={() => onFrequent(day)} hitSlop={{ top: 6, bottom: 12 }} accessibilityRole="button" accessibilityLabel={`${label}. Show list`} testID={`cal-frequent-${day}`}
      style={[styles.busy, { top, left: 1, right: 3, borderColor: withAlpha(colors.text, 0.12) }]}>
      <Ionicons name="repeat" size={13} color={colors.textMuted} />
      <Text numberOfLines={1} style={[type.caption, { color: colors.textSecondary, flex: 1 }]}>{label}</Text>
      <Ionicons name="chevron-forward" size={13} color={colors.textMuted} />
    </Pressable>
  );
}

const pct = (min) => `${(min / 1440) * 100}%`;
const BodyPage = memo(function BodyPage({ first, span, colW, hour, dayBoxes, now, today, tz, h24, colors, type, onOpen, onCluster, hide }) {
  return (
    <View style={styles.cols}>
      {Array.from({ length: span }, (_, i) => {
        const n = first + i;
        const dow = civil(n).dow;
        const change = clockChange(n, tz);
        return (
          <View key={n} style={[styles.col, { width: colW, borderLeftColor: withAlpha(colors.text, i || span > 1 ? 0.06 : 0), backgroundColor: n === today && span > 1 ? withAlpha(colors.primary, 0.035) : dow === 0 || dow === 6 ? withAlpha(colors.text, 0.016) : 'transparent' }]}>
            {change ? <Text style={[type.caption, styles.change, { color: colors.textMuted }]}>{colW > 90 ? `Clocks go ${change.forward ? 'forward' : 'back'} ${change.minutes} min` : change.forward ? '+1 h' : '−1 h'}</Text> : null}
            {dayBoxes(n).map((b) => {
              const r = rect(b, colW, hour);
              const pos = { left: r.x, width: r.w, top: pct(b.a), height: r.h };
              if (b.cluster) {
                const label = `${b.cluster.length} items at ${fmtMin(b.a, h24)}`;
                const src = [...new Set(b.cluster.map(tint))].slice(0, 3);
                return (
                  <View key={`c${b.cluster[0].key}`} style={[styles.abs, pos]} {...blockA11y(`${label}. Show list`, () => onCluster(b.cluster, n), `cal-cluster-${n}-${b.a}`)}>
                    <View style={[styles.cluster, { backgroundColor: mix(colors.text, colors.background, 0.07), borderColor: withAlpha(colors.text, 0.14) }]}>
                      <View style={[styles.dots, r.w < 34 && { top: undefined, bottom: 4, right: 4 }]}>{(r.w < 46 ? [] : src).map((c) => <View key={c} style={[styles.dot, { backgroundColor: c }]} />)}</View>
                      <Text numberOfLines={r.h > 60 ? 3 : 1} style={[type.caption, { color: colors.textSecondary, lineHeight: 15 }]}>{r.w > 110 ? (r.h < 34 ? `${b.cluster.length} items` : `${b.cluster.length} items\n${b.cluster.slice(0, 2).map((x) => x.title).join(', ')}`) : r.w < 34 ? b.cluster.length : `+${b.cluster.length}`}</Text>
                    </View>
                  </View>
                );
              }
              const it = b.item;
              const time = it.point ? fmtMin(it.a, h24) : fmtRange(partsAt(it.start, tz).min, partsAt(it.end, tz).min, h24);
              return (
                <View key={it.key} style={[styles.abs, pos, hide === it.key && styles.lifted]} {...blockA11y(`${it.title}, ${time}, ${it.sub || ''}`, () => onOpen(it), `cal-item-${it.key}`)}>
                  <EventBox item={it} colors={colors} type={type} w={r.w} h={r.h} now={now} time={time} />
                </View>
              );
            })}
            {n === today ? <View pointerEvents="none" style={[styles.now, { top: pct(partsAt(now, tz).min) }]}><View style={[styles.nowDot, { backgroundColor: colors.primary }]} /><View style={[styles.nowLine, { backgroundColor: colors.primary }]} /></View> : null}
          </View>
        );
      })}
    </View>
  );
});

/** The lifted event. It re-renders alone as the time under the finger changes. */
function Ghost({ item, now, colW, gMin, gLen, gCol, first, span, h24, colors, type, hour }) {
  const [t, set] = useState({ m: gMin.value, l: gLen.value, c: gCol.value });
  const apply = useCallback((m, l, c) => set({ m, l, c }), []);
  useAnimatedReaction(() => `${gMin.value}|${gLen.value}|${gCol.value}`, (v, was) => { if (v !== was) runOnJS(apply)(gMin.value, gLen.value, gCol.value); });
  const label = item.point ? fmtMin(t.m, h24) : fmtRange(((t.m % 1440) + 1440) % 1440, (t.m + t.l + 1440) % 1440, h24);
  const c = isNew(item) ? colors.primary : tint(item);
  return (
    <View style={[styles.ghostBox, { shadowColor: '#000' }]} pointerEvents="none" testID="cal-ghost" accessibilityLiveRegion="polite" accessibilityLabel={`${fmtDay(first + t.c)} ${label}`}>
      {isNew(item) ? (
        <View style={[styles.newBox, { borderColor: c, backgroundColor: mix(c, colors.background, 0.2) }]}>{colW > 60 ? <Text style={[type.caption, { color: c }]}>New</Text> : null}</View>
      ) : <EventBox item={item} colors={colors} type={type} w={colW} h={Math.max(22, (t.l / 60) * hour)} now={now} time={label} lifted />}
      <View style={[styles.flag, { backgroundColor: c }, t.m < 45 ? { top: '100%', marginTop: 4 } : { bottom: '100%', marginBottom: 4 }, t.c >= span / 2 && span > 1 ? { right: 0 } : { left: 0 }]}>
        <Text style={[type.caption, { color: '#0B0B0C', fontWeight: '700' }]} numberOfLines={1}>{span > 1 ? `${dow3(civil(first + t.c).dow)} ` : ''}{label}</Text>
      </View>
    </View>
  );
}

const styles = themedStyles(() => ({
  fill: { flex: 1 },
  head: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tz: { minHeight: 26, justifyContent: 'center', alignItems: 'center', alignSelf: 'stretch' },
  days: { flexDirection: 'row' },
  dayRow: { flexDirection: 'row', gap: 5 },
  day: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 1 },
  num: { minWidth: 26, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  lane: { position: 'absolute', height: LANE - 3 },
  busy: { position: 'absolute', height: LANE - 4, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6 },
  more: { position: 'absolute', height: 22, minWidth: 28, borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  noSelect: { userSelect: 'none', WebkitTouchCallout: 'none', cursor: 'default' },
  hour: { position: 'absolute', left: 0, right: 0, height: 0 },
  hourText: { position: 'absolute', top: -8, width: GUTTER - 7, textAlign: 'right', letterSpacing: -0.3, lineHeight: 16, fontWeight: '400' },
  line: { position: 'absolute', left: GUTTER, right: 0, height: StyleSheet.hairlineWidth },
  half: { position: 'absolute', left: GUTTER, right: 0, height: StyleSheet.hairlineWidth },
  nowText: { position: 'absolute', width: GUTTER - 5, textAlign: 'right', marginTop: -8, lineHeight: 16, letterSpacing: -0.5, fontWeight: '700' },
  cols: { flex: 1, flexDirection: 'row' },
  col: { borderLeftWidth: StyleSheet.hairlineWidth, height: '100%' },
  change: { position: 'absolute', top: '8.4%', left: 4, zIndex: 1 },
  abs: { position: 'absolute' },
  lifted: { opacity: 0.28 },
  cluster: { flex: 1, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 4, paddingTop: 3, overflow: 'hidden' },
  dots: { position: 'absolute', right: 5, top: 7, flexDirection: 'row', gap: 3 },
  dot: { width: 5, height: 5, borderRadius: 2.5 },
  now: { position: 'absolute', left: -4, right: 0, height: 0, zIndex: 4 },
  nowDot: { position: 'absolute', top: -4, width: 8, height: 8, borderRadius: 4 },
  nowLine: { position: 'absolute', top: -0.75, left: 4, right: 0, height: 1.5 },
  ghost: { position: 'absolute', zIndex: 10 },
  ghostBox: { flex: 1, shadowOpacity: 0.6, shadowRadius: 14, shadowOffset: { width: 0, height: 8 }, elevation: 12 },
  newBox: { flex: 1, borderRadius: 6, borderWidth: 1.5, paddingHorizontal: 6, paddingTop: 3 },
  flag: { position: 'absolute', height: 22, borderRadius: 11, paddingHorizontal: 9, justifyContent: 'center' },
  handle: { position: 'absolute', width: 64, height: 44, justifyContent: 'center' },
  hTop: { top: -22, left: -2, alignItems: 'flex-start', paddingLeft: 10 },
  hBottom: { bottom: -22, right: -2, alignItems: 'flex-end', paddingRight: 10 },
  knob: { width: 14, height: 14, borderRadius: 7, borderWidth: 3 },
}));
