/**
 * ForgeControls — the small controls UI Forge mode is built from. Each looks
 * 28-32 px tall and keeps a 44 px touch area.
 *
 *   Segments    pill with a highlight that slides to the choice
 *   StageTabs   text tabs with a sliding underline
 *   ScoreRing   0-100 as a ring
 *   PressCard   card that sinks a little under the finger
 *   FadeIn      staggered entrance (off with Reduce Motion)
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Circle } from 'react-native-svg';

import { nativeHaptic } from '../../lib/native-haptic';
import { useReducedMotion } from '../../ui-kit/a11y';
import { MOTION, SPACE, staggerDelay, useUIKit } from '../../ui-kit/tokens';
import { themedStyles } from '../../theme/themed-styles';

/** Animated x/width of the selected item, from measured layouts. */
function useSlide(value) {
  const reduce = useReducedMotion();
  const [boxes, setBoxes] = useState({});
  const x = useRef(new Animated.Value(0)).current;
  const w = useRef(new Animated.Value(0)).current;
  const placed = useRef(false);
  const box = boxes[value];
  useEffect(() => {
    if (!box) return;
    if (!placed.current || reduce) {
      placed.current = true;
      x.setValue(box.x);
      w.setValue(box.width);
      return;
    }
    const to = (v, toValue) => Animated.timing(v, { toValue, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: false });
    Animated.parallel([to(x, box.x), to(w, box.width)]).start();
  }, [box?.x, box?.width, reduce]); // eslint-disable-line react-hooks/exhaustive-deps
  const onLayout = (key) => (e) => {
    const { x: bx, width } = e.nativeEvent.layout;
    setBoxes((b) => (b[key]?.x === bx && b[key]?.width === width ? b : { ...b, [key]: { x: bx, width } }));
  };
  return { x, w, onLayout };
}

/** options: [{ key, label?, icon?, a11y?, dot? }] */
export function Segments({ options, value, onChange, testID, style }) {
  const { colors, type, alpha } = useUIKit();
  const slide = useSlide(value);
  return (
    <View style={[styles.segHit, style]} accessibilityRole="tablist" testID={testID}>
      <View style={[styles.segTrack, { backgroundColor: alpha(colors.text, 0.07) }]} pointerEvents="none" />
      <Animated.View pointerEvents="none" style={[styles.segOn, { left: slide.x, width: slide.w, backgroundColor: alpha(colors.primary, 0.2), borderColor: alpha(colors.primary, 0.45) }]} />
      {options.map((o) => {
        const on = o.key === value;
        const tint = on ? colors.primaryOnTint || colors.primary : colors.textSecondary;
        return (
          <Pressable
            key={o.key}
            onLayout={slide.onLayout(o.key)}
            onPress={() => { if (!on) { nativeHaptic('selection'); onChange(o.key); } }}
            accessibilityRole="tab"
            accessibilityLabel={o.a11y || o.label}
            accessibilityState={{ selected: on }}
            style={styles.seg}
          >
            {o.icon ? <Ionicons name={o.icon} size={15} color={tint} /> : null}
            {o.label ? <Text style={[type.caption, { color: on ? colors.text : tint }]} numberOfLines={1}>{o.label}</Text> : null}
            {o.dot ? <View style={[styles.dot, { backgroundColor: o.dot }]} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

export function StageTabs({ options, value, onChange, testID }) {
  const { colors, type } = useUIKit();
  const slide = useSlide(value);
  return (
    <View style={styles.tabs} accessibilityRole="tablist" testID={testID}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable
            key={o.key}
            onLayout={slide.onLayout(o.key)}
            onPress={() => { if (!on) { nativeHaptic('selection'); onChange(o.key); } }}
            accessibilityRole="tab"
            accessibilityLabel={o.label}
            accessibilityState={{ selected: on }}
            style={styles.tab}
          >
            {o.live ? <LiveDot /> : null}
            <Text style={[type.smallStrong, { color: on ? colors.text : colors.textMuted }]}>{o.label}</Text>
          </Pressable>
        );
      })}
      <Animated.View pointerEvents="none" style={[styles.underline, { left: slide.x, width: slide.w }]}>
        <View style={[styles.underlineBar, { backgroundColor: colors.primary }]} />
      </Animated.View>
    </View>
  );
}

export function LiveDot({ size = 7 }) {
  const { colors } = useUIKit();
  const reduce = useReducedMotion();
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduce) return undefined;
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1500, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [pulse, reduce]);
  const c = { width: size, height: size, borderRadius: size, backgroundColor: colors.success };
  return (
    <View style={{ width: size, height: size }}>
      {reduce ? null : <Animated.View style={[c, StyleSheet.absoluteFill, { opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }] }]} />}
      <View style={c} />
    </View>
  );
}

export function ScoreRing({ value, size = 40, stroke = 3, track, style, label }) {
  const { colors, type, alpha } = useUIKit();
  if (typeof value !== 'number') return null;
  const r = (size - stroke) / 2;
  const len = 2 * Math.PI * r;
  return (
    <View style={[{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }, style]} accessible accessibilityLabel={label || `Score ${Math.round(value)} out of 100`}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={track || alpha(colors.text, 0.14)} strokeWidth={stroke} fill="none" />
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.primary} strokeWidth={stroke} fill="none" strokeLinecap="round" strokeDasharray={`${(len * value) / 100} ${len}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </Svg>
      <Text style={[size >= 60 ? type.h1 : type.smallStrong, { color: colors.text, fontVariant: ['tabular-nums'] }]}>{Math.round(value)}</Text>
    </View>
  );
}

export function PressCard({ children, style, ...rest }) {
  const scale = useRef(new Animated.Value(1)).current;
  const to = (toValue) => () => Animated.spring(scale, { toValue, speed: 40, bounciness: 4, useNativeDriver: true }).start();
  return (
    <Pressable onPressIn={to(0.975)} onPressOut={to(1)} accessibilityRole="button" {...rest}>
      <Animated.View style={[style, { transform: [{ scale }] }]}>{children}</Animated.View>
    </Pressable>
  );
}

export function FadeIn({ index = 0, children, style }) {
  const reduce = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduce) { v.setValue(1); return; }
    Animated.timing(v, { toValue: 1, duration: MOTION.enter, delay: staggerDelay(index), easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [v, reduce]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Animated.View style={[style, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [MOTION.rise, 0] }) }] }]}>{children}</Animated.View>;
}

const styles = themedStyles(() => ({
  segHit: { height: 44, flexDirection: 'row', alignItems: 'stretch', alignSelf: 'flex-start' },
  segTrack: { position: 'absolute', left: 0, right: 0, top: 7, height: 30, borderRadius: 15 },
  segOn: { position: 'absolute', top: 7, height: 30, borderRadius: 15, borderWidth: 1 },
  seg: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 11, minWidth: 38 },
  dot: { width: 5, height: 5, borderRadius: 3 },
  tabs: { flexDirection: 'row', height: 40 },
  tab: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: SPACE.sm + 2 },
  underline: { position: 'absolute', bottom: 0, height: 2, paddingHorizontal: SPACE.sm + 2 },
  underlineBar: { flex: 1, borderRadius: 2 },
}));
