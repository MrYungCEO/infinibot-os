/**
 * The days above the day and agenda views: a full mini month that folds into
 * one week as the list scrolls. Both states are swipeable and drawn by the
 * same rows, so folding never jumps.
 */
import React, { memo, useCallback, useMemo, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { withAlpha } from '../../theme/color-utils';
import { nativeHaptic } from '../../lib/native-haptic';
import { civil, dow3, fmtDay, monthGridStart, monthIdx, monthRows, monthStart, weekFromIdx, weekIdx, weekStart } from './time';
import { SOURCE, dayDots } from './model';
import { Pages, usePager } from './Pager';
import { themedStyles } from '../../theme/themed-styles';

export const ROW = 46;
const HEAD = 18;
const GRIP = 16;

export const DateStrip = memo(function DateStrip({ cal, day, onDay, fold, onFold, width, ws, today, colors, type, reduce, only }) {
  // fold: shared value, 0 = whole month, 1 = one week.
  const month = monthIdx(day);
  const week = weekIdx(day, ws);
  const live = useRef({});
  live.current = { day, onDay };
  const toWeek = useCallback((w) => { const d = live.current.day; live.current.onDay(weekFromIdx(w, ws) + (d - weekStart(d, ws)), 'strip'); }, [ws]);
  const toMonth = useCallback((m) => { const c = civil(live.current.day); live.current.onDay(Math.min(monthStart(m) + c.d - 1, monthStart(m + 1) - 1), 'strip'); }, []);
  const weeks = usePager({ index: week, width, onIndex: toWeek, reduce });
  const months = usePager({ index: month, width, onIndex: toMonth, reduce });
  const ROWS = monthRows(month, ws);
  const row = (weekStart(day, ws) - monthGridStart(month, ws)) / 7;

  const box = useAnimatedStyle(() => ({ height: ROW * (1 + (ROWS - 1) * (1 - fold.value)) }), [ROWS]);
  const big = useAnimatedStyle(() => ({ opacity: fold.value > 0.97 ? 0 : 1, transform: [{ translateY: -row * ROW * fold.value }] }), [row]);
  const small = useAnimatedStyle(() => ({ opacity: fold.value > 0.97 ? 1 : 0 }));

  const from = useSharedValue(0);
  const grip = useMemo(() => Gesture.Race(
    Gesture.Pan().activeOffsetY([-6, 6]).failOffsetX([-16, 16])
      .onStart(() => { from.value = fold.value; })
      .onUpdate((e) => { fold.value = Math.max(0, Math.min(1, from.value - e.translationY / (ROW * (ROWS - 1)))); })
      .onEnd((e) => {
        const to = Math.abs(e.velocityY) > 300 ? (e.velocityY < 0 ? 1 : 0) : Math.round(fold.value);
        fold.value = withTiming(to, { duration: 200 });
        runOnJS(onFold)(to === 1);
      }),
  ), [onFold, ROWS]); // eslint-disable-line react-hooks/exhaustive-deps

  const cells = (start, n, m) => (
    <Cells start={start} n={n} month={m} day={day} cal={cal} today={today} width={width} colors={colors} type={type} onDay={onDay} />
  );
  return (
    <View testID="cal-strip" style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: withAlpha(colors.text, 0.1) }}>
      <View style={styles.head}>{Array.from({ length: 7 }, (_, i) => <Text key={i} style={[type.caption, styles.dow, { color: colors.textMuted }]}>{dow3((i + ws) % 7)}</Text>)}</View>
      <Animated.View style={[styles.clip, box]}>
        {only === 'week' ? null : (
          <GestureDetector gesture={months.pan} touchAction="pan-y">
            <Animated.View style={[{ height: ROW * 6 }, big]} collapsable={false}>
              <Pages pager={months} style={styles.fill} render={(m) => cells(monthGridStart(m, ws), 42, m)} />
            </Animated.View>
          </GestureDetector>
        )}
        <FoldedOnly fold={fold} style={small}>
          <GestureDetector gesture={weeks.pan} touchAction="pan-y">
            <View style={styles.fill} collapsable={false}>
              <Pages pager={weeks} style={styles.fill} render={(w) => cells(weekFromIdx(w, ws), 7, null)} />
            </View>
          </GestureDetector>
        </FoldedOnly>
      </Animated.View>
      <GestureDetector gesture={grip} touchAction="none">
        <Pressable onPress={() => { const to = fold.value > 0.5 ? 0 : 1; fold.value = reduce ? to : withTiming(to, { duration: 220 }); onFold(to === 1); nativeHaptic('selection'); }} accessibilityRole="button" accessibilityLabel="Show or hide the month" hitSlop={{ top: 12, bottom: 16 }} style={styles.grip} testID="cal-grip">
          <View style={[styles.gripBar, { backgroundColor: withAlpha(colors.text, 0.22) }]} />
        </Pressable>
      </GestureDetector>
    </View>
  );
});

/** The week layer takes touches only while folded. */
function FoldedOnly({ fold, style, children }) {
  const z = useAnimatedStyle(() => ({ transform: [{ translateY: fold.value > 0.97 ? 0 : -1000 }] }));
  return <Animated.View style={[styles.week, style, z]}>{children}</Animated.View>;
}

const Cells = memo(function Cells({ start, n, month, day, cal, today, width, colors, type, onDay }) {
  return (
    <View style={styles.cells}>
      {Array.from({ length: n }, (_, i) => {
        const d = start + i;
        const on = d === day;
        const t = d === today;
        const out = month !== null && monthIdx(d) !== month;
        return (
          <Pressable key={d} onPress={() => { nativeHaptic('selection'); onDay(d, 'strip'); }} accessibilityRole="button" aria-selected={on} accessibilityLabel={`${fmtDay(d, { long: true })}${t ? ', today' : ''}`} testID={`cal-strip-${d}`} style={[styles.cell, { width: width / 7 }]}>
            <View style={[styles.num, on ? { backgroundColor: t ? colors.primary : colors.text } : t ? { borderWidth: 1, borderColor: withAlpha(colors.primary, 0.7) } : null]}>
              <Text style={[type.bodyStrong, { lineHeight: 20, color: on ? (t ? colors.onPrimary : colors.background) : t ? colors.primary : out ? colors.textMuted : colors.text }]}>{civil(d).d}</Text>
            </View>
            <View style={styles.dots}>{out ? null : dayDots(cal.day(d)).map((s) => <View key={s} style={[styles.dot, { backgroundColor: SOURCE[s].color, opacity: d < today ? 0.5 : 1 }]} />)}</View>
          </Pressable>
        );
      })}
    </View>
  );
}, (a, b) => a.start === b.start && a.month === b.month && a.day === b.day && a.cal === b.cal && a.today === b.today && a.width === b.width && a.colors === b.colors && a.onDay === b.onDay);

const styles = themedStyles(() => ({
  fill: { flex: 1 },
  clip: { overflow: 'hidden' },
  head: { flexDirection: 'row', height: HEAD, alignItems: 'center' },
  dow: { flex: 1, textAlign: 'center', lineHeight: 16 },
  week: { position: 'absolute', left: 0, right: 0, top: 0, height: ROW },
  cells: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { height: ROW, alignItems: 'center', paddingTop: 2 },
  num: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  dots: { flexDirection: 'row', gap: 3, height: 5, marginTop: 2 },
  dot: { width: 5, height: 5, borderRadius: 2.5 },
  grip: { height: GRIP, alignItems: 'center', justifyContent: 'center' },
  gripBar: { width: 34, height: 4, borderRadius: 2 },
}));
