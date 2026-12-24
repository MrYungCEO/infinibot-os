/**
 * Card — the canonical glass panel. Consolidates GlassCard + GlassSurface.
 *
 * The material (blur, clear fill, bright top edge) is <GlassLayer>; Card adds
 * depth, press feedback and the enter animation. A Card inside a Card turns
 * into a thin inset by itself, so panels never blur twice or stack up grey.
 *
 * Colour rule: the glass is neutral. A status `tint` colours the edge, never
 * the fill.
 *
 * Props
 *   tint         'primary' | 'neutral' | 'success' | 'warning' | 'danger'
 *   depth        0 | 1 | 2 | 3           elevation tier (default 1)
 *   radius       number                  default RADIUS.lg (16)
 *   intensity    number                  kept for old callers; 0 = no live blur
 *   glow         boolean                 outer tint-colored glow ring
 *   cornerAccents boolean                4 corner ticks (HUD flavour)
 *   padded       boolean | number        inner padding; true → SPACE.lg
 *   animated     boolean                 fade + rise on mount
 *   delay        number                  animation delay (ms)
 *   onPress      fn                      makes the whole card a button
 *   accessibilityLabel string            REQUIRED when onPress is set
 */

import React, { useEffect, useRef } from 'react';
import { View, Animated, StyleSheet, Pressable } from 'react-native';

import { useUIKit, SPACE, RADIUS, ELEVATION, MOTION } from './tokens';
import { useReducedMotion, a11yPress } from './a11y';
import { GlassLayer, InsideGlass, useInsideGlass } from './Glass';
import { withAlpha } from '../theme/color-utils';

export function resolveTint(tint, colors) {
  switch (tint) {
    case 'success': return colors.success;
    case 'warning': return colors.warning;
    case 'danger':  return colors.error;
    case 'info':    return colors.info;
    case 'accent':  return colors.accent;
    case 'neutral': return colors.foreground || colors.text || '#ffffff';
    case 'primary':
    default:        return colors.primary;
  }
}

export function Card({
  children,
  style,
  tint = 'primary',
  depth = 1,
  radius = RADIUS.lg,
  intensity,
  glow = false,
  cornerAccents = false,
  padded = false,
  animated = false,
  delay = 0,
  onPress,
  onLongPress,
  disabled = false,
  accessibilityLabel,
  accessibilityHint,
  testID,
}) {
  const { colors } = useUIKit();
  const reduceMotion = useReducedMotion();
  const tintColor = resolveTint(tint, colors);

  const shouldAnimate = animated && !reduceMotion;
  const fade = useRef(new Animated.Value(shouldAnimate ? 0 : 1)).current;
  const rise = useRef(new Animated.Value(shouldAnimate ? MOTION.rise : 0)).current;

  useEffect(() => {
    if (!shouldAnimate) {
      fade.setValue(1);
      rise.setValue(0);
      return undefined;
    }
    const anim = Animated.parallel([
      Animated.timing(fade, {
        toValue: 1, duration: MOTION.enter, delay, useNativeDriver: true,
      }),
      Animated.timing(rise, {
        toValue: 0, duration: MOTION.enter, delay, useNativeDriver: true,
      }),
    ]);
    anim.start();
    return () => anim.stop();
  }, [shouldAnimate, delay, fade, rise]);

  const inside = useInsideGlass();
  const shadow = inside
    ? null
    : glow
      ? { boxShadow: `0px 0px 22px -4px ${withAlpha(tintColor, 0.45)}` }
      : ELEVATION[depth] || ELEVATION[1];

  const pad = padded === true ? SPACE.lg : typeof padded === 'number' ? padded : 0;

  const glass = (
    <GlassLayer
      tier={inside ? 'thin' : depth >= 3 ? 'thick' : 'regular'}
      radius={radius}
      tone={tint === 'primary' || tint === 'neutral' ? undefined : tintColor}
      blur={intensity !== 0}
    />
  );

  const corners = cornerAccents ? (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <View style={[styles.corner, styles.cornerTL, { borderTopColor: tintColor, borderLeftColor: tintColor, borderTopLeftRadius: radius }]} />
      <View style={[styles.corner, styles.cornerTR, { borderTopColor: tintColor, borderRightColor: tintColor, borderTopRightRadius: radius }]} />
      <View style={[styles.corner, styles.cornerBL, { borderBottomColor: tintColor, borderLeftColor: tintColor, borderBottomLeftRadius: radius }]} />
      <View style={[styles.corner, styles.cornerBR, { borderBottomColor: tintColor, borderRightColor: tintColor, borderBottomRightRadius: radius }]} />
    </View>
  ) : null;

  const inner = (
    <InsideGlass.Provider value>
      {glass}
      {pad ? <View style={{ padding: pad }}>{children}</View> : children}
      {corners}
    </InsideGlass.Provider>
  );

  const boxStyle = [{ borderRadius: radius, position: 'relative' }, shadow, style];
  const animStyle = shouldAnimate
    ? { opacity: fade, transform: [{ translateY: rise }] }
    : null;

  if (onPress || onLongPress) {
    return (
      <Animated.View style={animStyle}>
        <Pressable
          onPress={disabled ? undefined : onPress}
          onLongPress={disabled ? undefined : onLongPress}
          disabled={disabled}
          testID={testID}
          style={({ pressed }) => [
            boxStyle,
            pressed && { opacity: 0.82, transform: [{ scale: 0.995 }] },
            disabled && { opacity: 0.5 },
          ]}
          {...a11yPress({ label: accessibilityLabel, hint: accessibilityHint, disabled })}
        >
          {inner}
        </Pressable>
      </Animated.View>
    );
  }

  return (
    <Animated.View style={[boxStyle, animStyle]} testID={testID}>
      {inner}
    </Animated.View>
  );
}

const CORNER = 12;
const CORNER_W = 1.5;

const styles = StyleSheet.create({
  corner: { position: 'absolute', width: CORNER, height: CORNER, opacity: 0.6 },
  cornerTL: { top: -1, left: -1, borderTopWidth: CORNER_W, borderLeftWidth: CORNER_W },
  cornerTR: { top: -1, right: -1, borderTopWidth: CORNER_W, borderRightWidth: CORNER_W },
  cornerBL: { bottom: -1, left: -1, borderBottomWidth: CORNER_W, borderLeftWidth: CORNER_W },
  cornerBR: { bottom: -1, right: -1, borderBottomWidth: CORNER_W, borderRightWidth: CORNER_W },
});

export default Card;
