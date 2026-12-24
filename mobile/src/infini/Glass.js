/**
 * <GlassButton> — the Infini page's frosted-glass control.
 *
 * Blurred backdrop (expo-blur), a faint top-lit sheen, a hairline
 * border with a brighter top edge, and a polished press state (spring scale
 * + border/sheen brighten + a soft haptic tick) — all on the UI thread.
 *
 * Tones: 'glass' (default), 'gold' (primary action), 'danger' (end call),
 * 'ghost' (light secondary chrome: thin fill, no blur, softer hairline).
 */
import React from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';

import { COLORS } from '../constants/theme';
import { withAlpha } from '../theme/color-utils';
import { darken, lighten } from '../theme/palettes';
import { haptic } from './InfiniFace';

// The call page's palette, read live from the theme (the ∞ face keeps its gold:
// that is the InfiniBot mark, not a theme colour).
export const GLASS = {
  get gold() { return COLORS.primary; },
  get goldHi() { return COLORS.isLight ? COLORS.primary : lighten(COLORS.primary, 0.45); },
  get hairline() { return COLORS.borderStrong; },
  get hairlineHot() { return withAlpha(lighten(COLORS.primary, 0.4), 0.85); },
  get fill() { return COLORS.glassPanel; },
  get text() { return COLORS.text; },
  get textMuted() { return COLORS.textMuted; },
  danger: '#c2412f',
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export function GlassButton({
  children,
  onPress,
  onPressIn,
  onPressOut,
  onLongPress,
  style,
  contentStyle,
  radius = 999,
  tone = 'glass',
  active = false,
  reduced = false,
  hapticKind = 'soft',
  blur = true,
  ...a11y
}) {
  const p = useSharedValue(0);
  const anim = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - 0.045 * p.value }],
  }));
  const sheen = useAnimatedStyle(() => ({ opacity: 0.55 + 0.45 * p.value }));
  const ghost = tone === 'ghost';
  const border = tone === 'danger' ? 'rgba(255, 170, 150, 0.55)' : active ? GLASS.hairlineHot : ghost ? COLORS.border : GLASS.hairline;
  const fill = tone === 'danger' ? 'rgba(178, 52, 38, 0.86)' : tone === 'gold' || active ? (COLORS.isLight ? withAlpha(COLORS.primary, 0.14) : withAlpha(darken(COLORS.primary, 0.72), 0.8)) : ghost ? COLORS.glassThin : GLASS.fill;

  return (
    <AnimatedPressable
      onPressIn={(e) => {
        p.value = reduced ? 1 : withSpring(1, { damping: 18, stiffness: 520 });
        if (hapticKind) haptic(hapticKind);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        p.value = reduced ? 0 : withTiming(0, { duration: 180 });
        onPressOut?.(e);
      }}
      onPress={onPress}
      onLongPress={onLongPress}
      style={[{ borderRadius: radius }, style, anim]}
      {...a11y}
    >
      <View style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: 'hidden' }]} pointerEvents="none">
        {blur && !ghost && Platform.OS !== 'android' ? <BlurView intensity={28} tint="dark" style={StyleSheet.absoluteFill} /> : null}
        <View style={[StyleSheet.absoluteFill, { backgroundColor: fill }]} />
        <Animated.View style={[StyleSheet.absoluteFill, sheen]}>
          <LinearGradient
            colors={tone === 'danger' ? ['rgba(255,190,170,0.28)', 'rgba(255,190,170,0)'] : ['rgba(255,255,255,0.14)', 'rgba(255,255,255,0.02)', 'rgba(255,255,255,0)']}
            locations={tone === 'danger' ? [0, 1] : [0, 0.45, 1]}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      </View>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, borderWidth: 1, borderColor: border }]} />
      <View style={[styles.content, contentStyle]}>{children}</View>
    </AnimatedPressable>
  );
}

const styles = StyleSheet.create({
  content: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
});
