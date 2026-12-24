/**
 * Agenda: every day in one long list. Rows have fixed heights, so jumping to a
 * date is exact and only what is on screen is mounted. Routine jobs are one
 * row a day until opened; quiet stretches are one line.
 */
import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { withAlpha } from '../../theme/color-utils';
import { fmtDay, fmtDur, fmtMin, partsAt, relTime } from './time';
import { H, agendaRows, height } from './agenda-rows';
import { entryTitle } from './model';
import { itemIcon, quiet, tint } from './look';
import { themedStyles } from '../../theme/themed-styles';

export const AgendaView = memo(function AgendaView({ cal, day, jump, today, now, tz, h24, colors, type, reduce, onOpen, onTopDay, onFold, onCreate, refreshing, onRefresh, card, cardH, bottom, wide }) {
  const [range, setRange] = useState({ a: Math.min(day, today) - 14, b: Math.max(day, today) + 75 });
  const [open, setOpen] = useState(() => new Set());
  const list = useRef(null);
  const lastY = useRef(0);
  const { rows, at, offs } = useMemo(
    () => agendaRows(cal, range.a, range.b, { today, nowMin: partsAt(now, tz).min, open, card: card ? cardH : 0 }),
    [cal, range, today, now, tz, open, !!card, cardH], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const live = useRef({});
  live.current = { rows, at, offs, day, range, onTopDay };
  const quietUntil = useRef(0);

  // Which day is at the top, and how far into it. Data that lands above (a slow
  // source, "Earlier") changes the rows, not the day being read.
  const anchor = useRef({ n: null, into: 0 });
  useEffect(() => {
    const { n, into } = anchor.current;
    const i = n === null ? undefined : at.get(n);
    if (i === undefined) return undefined;
    const y = Math.max(0, offs[i] + into);
    if (Math.abs(y - lastY.current) < 1) return undefined;
    quietUntil.current = Date.now() + 250;
    lastY.current = y;
    const f = requestAnimationFrame(() => list.current?.scrollToOffset({ offset: y, animated: false }));
    return () => cancelAnimationFrame(f);
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = useCallback((n, animated) => {
    const { rows: r, at: map, offs: o } = live.current;
    let i = map.get(n);
    if (i === undefined) i = r.findIndex((x) => (x.t === 'gap' && x.a <= n && x.b >= n) || (x.t === 'day' && x.n >= n));
    if (i < 0) return;
    quietUntil.current = Date.now() + (animated ? 700 : 250);
    anchor.current = { n: map.has(n) ? n : null, into: 0 };
    list.current?.scrollToOffset({ offset: n === today && r[0].t === 'card' && n === live.current.range.a ? 0 : o[i], animated });
  }, [today]);

  // A date picked above (or Today) brings the list there.
  const first = useRef(true);
  useEffect(() => {
    const n = jump.day;
    const { range: r } = live.current;
    const move = () => go(n, !first.current && !reduce);
    if (n < r.a || n > r.b - 7) setRange({ a: n - 14, b: n + 75 });
    const t = setTimeout(() => { move(); first.current = false; }, 30);
    return () => clearTimeout(t);
  }, [jump, go, reduce]);

  const onScroll = useCallback((e) => {
    const y = e.nativeEvent.contentOffset.y;
    const d = y - lastY.current;
    lastY.current = y;
    if (Date.now() < quietUntil.current) return;
    if (d > 3) onFold();
    const { rows: r, offs: o } = live.current;
    let lo = 0;
    let hi = r.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (o[m] <= y + 4) lo = m; else hi = m - 1; }
    while (lo > 0 && r[lo].n === undefined && r[lo].a === undefined) lo--;
    const n = r[lo].n ?? r[lo].a;
    const top = live.current.at.get(n);
    anchor.current = { n: top === undefined ? null : n, into: top === undefined ? 0 : y - o[top] };
    if (n !== undefined && n !== live.current.day) live.current.onTopDay(n);
  }, [onFold]);

  const toggle = useCallback((k) => setOpen((s) => { const x = new Set(s); if (!x.delete(k)) x.add(k); return x; }), []);

  const render = useCallback(({ item: r }) => {
    switch (r.t) {
      case 'card': return <View style={{ height: cardH }}>{card}</View>;
      case 'earlier': return (
        <Pressable onPress={() => { const n = range.a; setRange({ a: range.a - 30, b: range.b }); setTimeout(() => go(n, false), 60); }} accessibilityRole="button" style={styles.earlier}>
          <Ionicons name="chevron-up" size={15} color={colors.textMuted} /><Text style={[type.smallStrong, { color: colors.textMuted }]}>Earlier</Text>
        </Pressable>
      );
      case 'day': return (
        <View style={[styles.day, { backgroundColor: colors.glassSheet }]} accessibilityRole="header">
          <Text style={[type.bodyStrong, { color: r.n === today ? colors.primary : r.n < today ? colors.textSecondary : colors.text }]}>{fmtDay(r.n, { today })}</Text>
          {Math.abs(r.n - today) <= 1 ? <Text style={[type.small, { color: colors.textMuted }]}>{fmtDay(r.n)}</Text> : null}
        </View>
      );
      case 'empty': return <Pressable onPress={() => onCreate({ day: r.n, min: null })} accessibilityRole="button" style={styles.empty}><Text style={[type.small, { color: colors.textMuted }]}>Nothing of your own today. Tap to add something.</Text></Pressable>;
      case 'gap': return <Pressable onPress={() => onCreate({ day: r.a, min: null })} accessibilityRole="button" accessibilityHint="Adds something on the first free day" style={styles.gap}><View style={[styles.gapLine, { backgroundColor: withAlpha(colors.text, 0.1) }]} /><Text style={[type.small, { color: colors.textMuted }]}>{r.a === r.b ? fmtDay(r.a) : `${fmtDay(r.a)} – ${fmtDay(r.b)}`} · free</Text></Pressable>;
      case 'now': return <View style={styles.now}><View style={[styles.nowDot, { backgroundColor: colors.primary }]} /><View style={[styles.nowLine, { backgroundColor: colors.primary }]} /></View>;
      case 'group': {
        const runs = r.kind === 'frequent' ? r.list.reduce((s, x) => s + (x.count || 0), 0) : 0;
        const bad = r.list.filter((x) => (x.status || x.entry?.lastStatus) === 'error' && r.n >= today - 1 && r.n <= today).length;
        const next = r.kind === 'routine' ? r.list.find((x) => x.start > now) : null;
        return (
          <Pressable onPress={() => toggle(r.k)} accessibilityRole="button" aria-expanded={r.open} testID={`cal-${r.k}`} style={styles.group}>
            <View style={[styles.groupIn, { borderColor: withAlpha(colors.text, 0.1), backgroundColor: colors.glassPanel }]}>
              <Ionicons name={r.kind === 'routine' ? 'sunny-outline' : 'repeat'} size={16} color={colors.textMuted} />
              <Text numberOfLines={1} style={[type.smallStrong, { color: colors.textSecondary, flex: 1 }]}>
                {r.kind === 'routine' ? `${r.list.length} daily job${r.list.length === 1 ? '' : 's'}` : `${r.list.length} frequent job${r.list.length === 1 ? '' : 's'}${runs ? ` · ${runs} runs` : ''}`}
                {next && r.n === today ? <Text style={{ color: colors.textMuted, fontWeight: '400' }}>{`  next ${fmtMin(next.a, h24)}`}</Text> : null}
              </Text>
              {bad ? <Text style={[type.caption, { color: colors.error }]}>{bad} failed</Text> : null}
              <Ionicons name={r.open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
            </View>
          </Pressable>
        );
      }
      case 'freq': return <ItemRow colors={colors} type={type} now={now} inset item={{ ...fromEntry(r.f), }} time={r.f.count ? `${r.f.count}×` : ''} onOpen={onOpen} />;
      default: {
        const i = r.i;
        const t = i.allDay || i.bar ? ['All day'] : [fmtMin(i.a, h24), i.point ? null : i.spills ? 'overnight' : fmtMin(partsAt(i.end, tz).min, h24)];
        return <ItemRow colors={colors} type={type} now={now} item={i} time={t[0]} time2={t[1]} inset={r.in} onOpen={onOpen} wide={wide} />;
      }
    }
  }, [colors, type, today, now, h24, tz, onOpen, onCreate, toggle, card, cardH, range, go, wide]);

  return (
    <FlatList
      ref={list}
      data={rows}
      keyExtractor={(r) => r.k}
      renderItem={render}
      getItemLayout={(_, i) => ({ length: height(rows[i], cardH), offset: offs[i], index: i })}
      stickyHeaderIndices={useMemo(() => rows.reduce((a, r, i) => { if (r.t === 'day') a.push(i); return a; }, []), [rows])}
      onScroll={onScroll}
      scrollEventThrottle={32}
      initialNumToRender={14}
      windowSize={7}
      maxToRenderPerBatch={12}
      onEndReached={() => setRange((r) => (r.b - today > 720 ? r : { a: r.a, b: r.b + 60 }))}
      onEndReachedThreshold={1}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
      contentContainerStyle={{ paddingBottom: bottom }}
      showsVerticalScrollIndicator={false}
      testID="cal-agenda"
    />
  );
});
export const fromEntry = (f) => ({ key: `s:${f.entry.id}`, src: f.entry.workflowId ? 'workflow' : ['cron', 'scheduled-task', 'daily-review'].includes(f.entry.source) ? 'job' : f.entry.source === 'content-posting' ? 'post' : 'system', kind: 'run', title: entryTitle(f.entry), sub: f.entry.cadenceLabel, ref: f.entry, entryId: f.entry.id, point: true, repeating: true, start: f.entry.nextRunAtMs || Infinity, end: 0, status: f.entry.lastStatus, off: !f.entry.enabled, whole: true });

export const ItemRow = memo(function ItemRow({ item, time, time2, colors, type, now, onOpen, inset }) {
  const c = tint(item);
  const dim = quiet(item, now);
  const on = !item.point && !item.allDay && item.start <= now && item.end > now;
  return (
    <Pressable onPress={() => onOpen(item)} accessibilityRole="button" accessibilityLabel={`${item.title}, ${time}${time2 ? ` to ${time2}` : ''}, ${item.sub || ''}${item.status === 'error' ? ', last run failed' : ''}`} testID={`cal-row-${item.key}`} style={({ pressed }) => [styles.item, pressed && { backgroundColor: withAlpha(colors.text, 0.05) }, inset && { paddingLeft: 24 }]}>
      <View style={styles.time}>
        <Text numberOfLines={1} style={[type.smallStrong, { color: dim ? colors.textMuted : colors.text }]}>{time}</Text>
        {time2 ? <Text numberOfLines={1} style={[type.caption, { color: colors.textMuted, fontWeight: '400' }]}>{time2}</Text> : null}
      </View>
      <View style={[styles.mark, { backgroundColor: c, opacity: dim ? 0.4 : 1 }]} />
      <View style={styles.text}>
        <Text numberOfLines={1} style={[type.bodyStrong, { color: dim ? colors.textSecondary : colors.text }, item.done && item.kind === 'task' && styles.struck]}>{item.title}</Text>
        <Text numberOfLines={1} style={[type.small, { color: colors.textMuted }]}>{on ? <Text style={{ color: colors.primary }}>{`Now · ends ${relTime(item.end, now)}  `}</Text> : null}{item.sub || (item.point || item.allDay ? '' : fmtDur(item.end - item.start))}</Text>
      </View>
      {item.status === 'error' || item.kind === 'task' || item.repeating ? <Ionicons name={itemIcon(item)} size={16} color={item.status === 'error' ? colors.error : item.done ? c : colors.textMuted} /> : null}
    </Pressable>
  );
});

const styles = themedStyles(() => ({
  earlier: { height: H.earlier, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center' },
  day: { height: H.day, flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 16, paddingBottom: 5 },
  item: { height: H.item, flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 16 },
  time: { width: 64, alignItems: 'flex-end' },
  mark: { width: 3, height: 36, borderRadius: 2 },
  text: { flex: 1, minWidth: 0 },
  struck: { textDecorationLine: 'line-through' },
  group: { height: H.group, paddingHorizontal: 16, justifyContent: 'center' },
  groupIn: { height: 44, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12 },
  gap: { height: H.gap, flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 16 },
  gapLine: { width: 64, height: StyleSheet.hairlineWidth },
  empty: { height: H.empty, justifyContent: 'center', paddingHorizontal: 16 },
  now: { height: H.now, flexDirection: 'row', alignItems: 'center', paddingLeft: 82, paddingRight: 16 },
  nowDot: { width: 8, height: 8, borderRadius: 4, marginLeft: 6 },
  nowLine: { flex: 1, height: 1.5, marginLeft: -2 },
}));
