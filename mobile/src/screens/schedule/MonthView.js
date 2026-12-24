/**
 * Month view: bars for things that span days, short lines for the rest, and
 * background jobs as one small count. Tap or pinch into a day; hold an item to
 * carry it to another day, hold an empty day to add to it.
 */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { withAlpha } from '../../theme/color-utils';
import { nativeHaptic } from '../../lib/native-haptic';
import { civil, clamp, dow3, fmtDay, mon3, monthGridStart, monthIdx, monthRows, partsAt } from './time';
import { layoutLanes, layoutMonthRow } from './layout';
import { agendaDay } from './model';
import { rules } from './move';
import { EventChip, tint } from './look';
import { Pages, holdPan, usePager } from './Pager';
import { blockA11y, useWebDragGuard } from './TimeGrid';
import { themedStyles } from '../../theme/themed-styles';

const HEAD = 25;
const CHIP = 18;

export function monthLayout(cal, idx, ws, height) {
  const from = monthGridStart(idx, ws);
  const rows = monthRows(idx, ws);
  const rh = height / rows;
  const slots = Math.max(1, Math.floor((rh - HEAD - 2) / CHIP));
  return {
    from, rows, rh,
    weeks: Array.from({ length: rows }, (_, r) => {
      const f = from + r * 7;
      const seen = new Map();
      const days = Array.from({ length: 7 }, (_, i) => {
        const d = cal.day(f + i);
        for (const it of d.allDay) seen.set(it.key, it);
        const a = agendaDay(d);
        const chips = a.own.filter((x) => !x.allDay && !x.bar && !x.cut).sort((x, y) => x.rank - y.rank || x.a - y.a);
        return { chips, jobs: a.routine.length + a.frequent.length, total: d.allDay.length + chips.length };
      });
      return { from: f, days, ...layoutMonthRow(layoutLanes([...seen.values()], f, 7), days, slots) };
    }),
  };
}

export const MonthView = memo(function MonthView(props) {
  const { cal, month, onMonth, width, height, ws, today, now, colors, type, reduce } = props;
  const gridH = Math.max(120, height - 24);
  const cw = width / 7;
  const live = useRef(props);
  live.current = props;
  const pager = usePager({ index: month, width, onIndex: onMonth, reduce });
  const memo_ = useRef(new Map());
  const layoutOf = useCallback((i) => {
    const m = memo_.current;
    const k = `${gridH}:${ws}`;
    if (m.cal !== cal || m.k !== k) { m.clear(); m.cal = cal; m.k = k; }
    if (!m.has(i)) m.set(i, monthLayout(cal, i, ws, gridH));
    return m.get(i);
  }, [cal, ws, gridH]);

  live.layoutOf = layoutOf; // read by the gestures, so a refresh never ends a drag
  const cellAt = useCallback((x, y) => {
    const l = live.layoutOf(live.current.month);
    const col = clamp(Math.floor(x / cw), 0, 6);
    const row = clamp(Math.floor(y / l.rh), 0, l.rows - 1);
    return { l, col, row, day: l.from + row * 7 + col, dy: y - row * l.rh };
  }, [cw]);

  const [drag, setDrag] = useState(null); // { item, day }
  const dragging = useRef(false);
  const cur = useRef(null);
  useWebDragGuard(dragging);
  const fx = useSharedValue(0);
  const fy = useSharedValue(0);
  const edge = useRef({ side: 0, t: null });
  const setEdge = useCallback((side) => {
    const e = edge.current;
    if (e.side === side) return;
    e.side = side;
    clearInterval(e.t);
    if (side) e.t = setInterval(() => { nativeHaptic('light'); live.current.onMonth(live.current.month + side); }, 800);
  }, []);
  useEffect(() => () => clearInterval(edge.current.t), []);

  const begin = useCallback((x, y) => {
    const p = live.current;
    const c = cellAt(x, y);
    const slot = Math.floor((c.dy - HEAD) / CHIP);
    const hit = c.l.weeks[c.row].placed.find((q) => q.slot === slot && q.a <= c.col && q.b >= c.col);
    if (!hit) {
      if (!p.ctx.online) { nativeHaptic('warning'); p.onBlocked('You are offline. Reconnect to add to the calendar.'); return; }
      nativeHaptic('medium');
      p.onCreate({ day: c.day, min: null });
      return;
    }
    const r = rules(hit.item, p.ctx);
    if (!r.move) { nativeHaptic('warning'); p.onBlocked(r.why); return; }
    if (r.lockDay) { nativeHaptic('warning'); p.onBlocked('This runs every day, so only its time can change. Open the day to drag it.'); return; }
    nativeHaptic('medium');
    dragging.current = true;
    cur.current = { item: hit.item, day: c.day, from: c.day };
    setDrag(cur.current);
  }, [cellAt]);
  const move = useCallback((x, y) => {
    if (!dragging.current) return;
    setEdge(x > width - 12 ? 1 : x < 12 ? -1 : 0);
    const { day } = cellAt(x, y);
    if (day !== cur.current.day) {
      nativeHaptic('selection');
      cur.current = { ...cur.current, day };
      setDrag(cur.current);
    }
  }, [cellAt, width, setEdge]);
  const finish = useCallback((ok) => {
    setEdge(0);
    if (!dragging.current) return;
    dragging.current = false;
    const d = cur.current;
    setDrag(null);
    if (!ok || d.day === d.from) return;
    const p = live.current;
    const base = d.item.allDay ? d.item.d0 : partsAt(d.item.start, p.tz).day;
    p.onDrop(d.item, { day: base + d.day - d.from, min: d.item.allDay ? 0 : partsAt(d.item.start, p.tz).min });
  }, [setEdge]);

  // ── Into a day: the tapped day grows to fill the screen ────────
  const zoom = useSharedValue(0);
  const ox = useSharedValue(width / 2);
  const oy = useSharedValue(gridH / 2);
  const openDay = useCallback((x, y, quick) => {
    const c = cellAt(x, y);
    nativeHaptic('selection');
    if (reduce) { live.current.onDay(c.day); return; }
    ox.value = (c.col + 0.5) * cw;
    oy.value = (c.row + 0.5) * c.l.rh;
    const go = live.current.onDay;
    const { day } = c;
    zoom.value = withTiming(1, { duration: quick ? 120 : 190 }, (done) => { if (done) runOnJS(go)(day); });
  }, [cellAt, cw, reduce]); // eslint-disable-line react-hooks/exhaustive-deps
  const springBack = useCallback(() => { zoom.value = withTiming(0, { duration: 160 }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const zoomStyle = useAnimatedStyle(() => {
    const s = 1 + zoom.value * 2.2;
    return { opacity: 1 - zoom.value * 0.85, transform: [{ translateX: (width / 2 - ox.value) * (s - 1) }, { translateY: (gridH / 2 - oy.value) * (s - 1) }, { scale: s }] };
  }, [width, gridH]);

  const gesture = useMemo(() => {
    const g = holdPan()
      .onStart((e) => { fx.value = e.x; fy.value = e.y; runOnJS(begin)(e.x, e.y); })
      .onUpdate((e) => { fx.value = e.x; fy.value = e.y; runOnJS(move)(e.x, e.y); })
      .onFinalize((e, ok) => { runOnJS(finish)(ok); });
    const pinch = Gesture.Pinch()
      .onStart((e) => { ox.value = e.focalX; oy.value = e.focalY; })
      .onUpdate((e) => { zoom.value = Math.max(0, Math.min(1, (e.scale - 1) / 1.6)); })
      .onEnd((e) => { if (e.scale > 1.25) runOnJS(openDay)(ox.value, oy.value, true); else runOnJS(springBack)(); });
    const tap = Gesture.Tap().maxDuration(300).maxDistance(10).onEnd((e, ok) => { if (ok) runOnJS(openDay)(e.x, e.y, false); });
    return Gesture.Race(g, pinch, pager.pan, tap);
  }, [pager.pan, begin, move, finish, openDay, springBack]); // eslint-disable-line react-hooks/exhaustive-deps

  const ghost = useAnimatedStyle(() => ({ transform: [{ translateX: Math.max(4, Math.min(width - 154, fx.value - 75)) }, { translateY: fy.value - 52 }] }), [width]);

  return (
    <View style={styles.fill} testID="cal-month">
      <View style={styles.dows}>{Array.from({ length: 7 }, (_, i) => <Text key={i} style={[type.caption, styles.dow, { width: cw, color: colors.textMuted }]}>{dow3((i + ws) % 7)}</Text>)}</View>
      <GestureDetector gesture={gesture} touchAction="none">
        <Animated.View style={[{ height: gridH }, styles.noSelect, zoomStyle]} collapsable={false}>
          <Pages pager={pager} style={styles.fill} render={(i) => (
            <MonthPage l={layoutOf(i)} idx={i} cw={cw} today={today} now={now} colors={colors} type={type} target={i === month ? drag?.day : null} hide={drag?.item.key} onDay={props.onDay} />
          )} />
          {drag ? (
            <Animated.View pointerEvents="none" style={[styles.ghost, ghost]} testID="cal-ghost">
              <View style={[styles.ghostChip, { borderColor: tint(drag.item) }]}><EventChip item={drag.item} colors={colors} type={type} now={now} lifted /></View>
              <View style={[styles.flag, { backgroundColor: tint(drag.item) }]}><Text style={[type.caption, { color: '#0B0B0C', fontWeight: '700' }]}>{fmtDay(drag.day)}</Text></View>
            </Animated.View>
          ) : null}
        </Animated.View>
      </GestureDetector>
    </View>
  );
});

const MonthPage = memo(function MonthPage({ l, idx, cw, today, now, colors, type, target, hide, onDay }) {
  return (
    <View style={styles.fill}>
      {l.weeks.map((w, r) => (
        <View key={w.from} style={[styles.week, { height: l.rh, borderTopColor: withAlpha(colors.text, 0.085) }]}>
          {w.days.map((d, i) => {
            const n = w.from + i;
            const c = civil(n);
            const inMonth = monthIdx(n) === idx;
            const t = n === today;
            return (
              <View
                key={n}
                style={[styles.cell, { width: cw, backgroundColor: target === n ? withAlpha(colors.primary, 0.14) : 'transparent', borderColor: target === n ? withAlpha(colors.primary, 0.6) : 'transparent' }]}
                {...blockA11y(`${fmtDay(n, { long: true })}${t ? ', today' : ''}. ${d.total} item${d.total === 1 ? '' : 's'}${d.jobs ? `, ${d.jobs} job${d.jobs === 1 ? '' : 's'}` : ''}. Open day`, () => onDay(n), `cal-day-${n}`)}
              >
                <View style={styles.cellHead}>
                  <View style={[styles.num, t && { backgroundColor: colors.primary }]}>
                    <Text style={[type.smallStrong, { lineHeight: 18, color: t ? colors.onPrimary : !inMonth ? colors.textMuted : n < today ? colors.textSecondary : colors.text }]}>{c.d === 1 && !t && cw > 50 ? `1 ${mon3(c.m)}` : c.d}</Text>
                  </View>
                  {d.jobs && inMonth && !(c.d === 1 && !t && cw > 50 && cw < 70) ? <View style={styles.jobs}><Ionicons name="repeat" size={9} color={colors.textMuted} /><Text style={[type.caption, styles.jobsText, { color: colors.textMuted }]}>{d.jobs}</Text></View> : null}
                </View>
                {w.more[i] ? <Text style={[type.caption, styles.more, { color: colors.textMuted, top: HEAD + (Math.floor((l.rh - HEAD - 2) / CHIP) - 1) * CHIP }]}>+{w.more[i]}</Text> : null}
              </View>
            );
          })}
          {w.placed.map((p) => (
            <View key={`${p.item.key}:${p.a}`} pointerEvents="none" style={[styles.chip, { left: p.a * cw + (p.before ? 0 : 1.5), width: (p.b - p.a + 1) * cw - (p.before ? 0 : 1.5) - (p.after ? 0 : 1.5), top: HEAD + p.slot * CHIP }, (hide === p.item.key || (p.b === p.a && monthIdx(w.from + p.a) !== idx)) && styles.faint]} aria-hidden>
              <EventChip item={p.item} colors={colors} type={type} now={now} small before={p.before} after={p.after} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
});

const styles = themedStyles(() => ({
  fill: { flex: 1, overflow: 'hidden' },
  noSelect: Platform.OS === 'web' ? { userSelect: 'none', WebkitTouchCallout: 'none', cursor: 'default' } : {},
  dows: { flexDirection: 'row', height: 24, alignItems: 'center' },
  dow: { textAlign: 'center' },
  week: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  cell: { height: '100%', borderWidth: 1, borderRadius: 6 },
  cellHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 2, height: HEAD - 2 },
  num: { minWidth: 22, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  jobs: { flexDirection: 'row', alignItems: 'center', gap: 1, marginRight: 4 },
  jobsText: { fontSize: 9.5, letterSpacing: -0.3, lineHeight: 13, fontWeight: '400' },
  more: { position: 'absolute', left: 5, lineHeight: 16 },
  chip: { position: 'absolute', height: CHIP - 2 },
  faint: { opacity: 0.65 },
  ghost: { position: 'absolute', left: 0, top: 0, width: 150, zIndex: 10 },
  ghostChip: { height: 32, borderRadius: 8, borderWidth: 1, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.6, shadowRadius: 14, shadowOffset: { width: 0, height: 8 }, elevation: 12 },
  flag: { position: 'absolute', bottom: 36, alignSelf: 'center', height: 22, borderRadius: 11, paddingHorizontal: 9, justifyContent: 'center' },
}));
