/**
 * ConnectStage — the page behind first run, Cloud sign-in, connecting to your
 * own computer and the launch screen, so they read as one place.
 *
 * Back to front: a night sky (or the user's own background once they have one),
 * soft light in the theme colour, thin orbit lines around the logo, then glass.
 *
 *   <ConnectStage onBack title subtitle compact busy footer>…panels…</ConnectStage>
 *   <LogoMark size busy />   the InfiniBot logo in a glass lens
 *   <Rise index>             staggered entrance (still under Reduce Motion)
 */
import React, { useEffect, useId, useRef } from 'react';
import {
  Animated, Easing, Image, KeyboardAvoidingView, Platform, StyleSheet, Text, View, useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Circle, Defs, LinearGradient as SvgGradient, RadialGradient, Rect, Stop } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GlassLayer, IconButton, SPACE, useReducedMotion, useUIKit } from '../../ui-kit';
import { ModalPage, useAppearance } from '../ScreenBackdrop';
import { BrandTheme } from '../../theme/ThemeProvider';
import { withAlpha } from '../../theme/color-utils';

const SKY = require('../../../assets/backgrounds/summit-night.jpg');
const LOGO = require('../../../assets/infinibot-logo.png');
// Where the mark sits inside the 1024 px logo picture.
const MARK = { size: 540 / 1024, up: 30 / 1024 };
export const STAGE_WIDTH = 480;

/** One slow loop, 0 → 1 → 0. Parked at 0 when motion is reduced. */
function useBreath(on, ms) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!on) { v.setValue(0); return undefined; }
    const to = (toValue) => Animated.timing(v, { toValue, duration: ms, easing: Easing.inOut(Easing.sin), useNativeDriver: true });
    const loop = Animated.loop(Animated.sequence([to(1), to(0)]));
    loop.start();
    return () => loop.stop();
  }, [on, ms, v]);
  return v;
}

function NightScene() {
  const reduced = useReducedMotion();
  const drift = useBreath(!reduced, 16000);
  return (
    <View style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ scale: drift.interpolate({ inputRange: [0, 1], outputRange: [1.02, 1.07] }) }] }]}>
        <Image source={SKY} style={styles.fill} resizeMode="cover" fadeDuration={160} testID="connect-sky" />
      </Animated.View>
      {/* Warm obsidian over the blue photo, then light on the horizon, then dark at the feet. */}
      <LinearGradient colors={['rgba(17,12,6,0.74)', 'rgba(22,15,7,0.6)', 'rgba(18,13,7,0.7)', 'rgba(7,6,5,0.94)']} locations={[0, 0.36, 0.7, 1]} style={StyleSheet.absoluteFill} />
      <LinearGradient colors={['rgba(255,154,77,0)', 'rgba(255,170,84,0.1)', 'rgba(255,154,77,0)']} locations={[0.42, 0.66, 0.86]} style={StyleSheet.absoluteFill} />
    </View>
  );
}

/** Light in the theme colour and thin orbit lines, centred on the logo. They scroll with it, over a still sky. */
const HALO = 660;
export function Halo({ rings }) {
  const { colors } = useUIKit();
  const id = useId().replace(/:/g, '');
  const c = HALO / 2;
  // Yellow light over a blue sky turns green; the outer light leans to amber instead.
  const warm = colors.primary.toLowerCase() === '#fbbf24' ? '#ff9a4d' : colors.primary;
  return (
    <View pointerEvents="none" style={styles.halo}>
      <Svg width={HALO} height={HALO}>
        <Defs>
          <RadialGradient id={`${id}g`} cx={c} cy={c} r={c} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor={colors.primary} stopOpacity="0.34" />
            <Stop offset="0.3" stopColor={warm} stopOpacity="0.13" />
            <Stop offset="1" stopColor={warm} stopOpacity="0" />
          </RadialGradient>
          <SvgGradient id={`${id}l`} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#ffffff" stopOpacity="0.36" />
            <Stop offset="0.45" stopColor={colors.primary} stopOpacity="0.14" />
            <Stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </SvgGradient>
        </Defs>
        <Rect width={HALO} height={HALO} fill={`url(#${id}g)`} />
        {rings.map((r, i) => (
          <Circle key={r} cx={c} cy={c} r={r} fill="none" stroke={`url(#${id}l)`} strokeWidth={1} opacity={1 - i * 0.22} />
        ))}
      </Svg>
    </View>
  );
}

/** The user's own background once they picked one (or a light theme); the night sky before that. */
export function useStageScene() {
  const { colors } = useUIKit();
  const { photo } = useAppearance();
  return photo || colors.isLight ? undefined : <NightScene />;
}

export function LogoMark({ size = 92, busy = false }) {
  const { colors } = useUIKit();
  const reduced = useReducedMotion();
  const glow = useBreath(!reduced, busy ? 900 : 3600);
  const lens = Math.round(size * 0.8);
  const img = (lens * 0.84) / MARK.size;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }} accessible accessibilityRole="image" accessibilityLabel="InfiniBot" testID="infinibot-logo">
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, {
          borderRadius: size / 2,
          boxShadow: `0px 0px ${Math.round(size * 0.5)}px 0px ${withAlpha(colors.primary, 0.42)}`,
          opacity: glow.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }),
        }]}
      />
      <View style={[StyleSheet.absoluteFill, { borderRadius: size / 2, boxShadow: '0px 14px 30px -8px rgba(0,0,0,0.65)' }]} />
      <GlassLayer tier="chrome" radius={size / 2} tone={colors.primary} />
      <View style={{ width: lens, height: lens, borderRadius: lens / 2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
        <LinearGradient colors={['#23211d', '#0b0b0d']} style={StyleSheet.absoluteFill} />
        <Image source={LOGO} style={{ width: img, height: img, transform: [{ translateY: img * MARK.up }] }} resizeMode="contain" />
        <LinearGradient pointerEvents="none" colors={['rgba(255,255,255,0.2)', 'rgba(255,255,255,0)']} start={{ x: 0.3, y: 0 }} end={{ x: 0.5, y: 0.5 }} style={StyleSheet.absoluteFill} />
      </View>
    </View>
  );
}

export function Rise({ index = 0, children, style }) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) { v.setValue(1); return undefined; }
    const a = Animated.timing(v, { toValue: 1, duration: 420, delay: 60 + index * 70, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    a.start();
    return () => a.stop();
  }, [reduced, index, v]);
  return (
    <Animated.View style={[{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }] }, style]}>
      {children}
    </Animated.View>
  );
}

export function ConnectStage(props) {
  return <BrandTheme><Stage {...props} /></BrandTheme>;
}

function Stage({ onBack, backLabel = 'Back', eyebrow, title, subtitle, compact = false, centered = true, busy = false, footer, children, testID }) {
  const { colors, type } = useUIKit();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const roomy = width >= 700 && height >= 700;
  const split = width >= 1000 && height >= 600 && Boolean(children); // iPad on its side: hero left, panel right
  const short = height < 700;
  const scene = useStageScene();
  const scroll = useRef(null);
  const y = useRef(new Animated.Value(0)).current;
  // A new step starts at its top.
  useEffect(() => { scroll.current?.scrollTo?.({ y: 0, animated: false }); }, [title]);
  const size = split ? 148 : compact ? (roomy ? 76 : 52) : roomy ? 116 : short ? 80 : 96;
  // The hero leaves and the bar arrives together, before the title reaches the bar.
  const swap = { inputRange: [size * 0.35, size * 0.8], extrapolate: 'clamp' };
  const passed = y.interpolate({ ...swap, outputRange: [0, 1] });
  const staying = y.interpolate({ ...swap, outputRange: [1, 0] });
  return (
    <ModalPage scene={scene} testID={testID}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <Animated.ScrollView
          ref={scroll}
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { y } } }], { useNativeDriver: true })}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[styles.scroll, {
            paddingTop: insets.top + (compact ? 16 : onBack && !roomy ? 40 : short ? 20 : 36),
            paddingBottom: insets.bottom + SPACE.xl,
            paddingLeft: insets.left + SPACE.xl - 4,
            paddingRight: insets.right + SPACE.xl - 4,
          }, (roomy || centered) && { justifyContent: 'center' }]}
        >
          <View style={[styles.column, split && styles.split]}>
            <Rise style={[styles.brand, split && { flex: 1, marginBottom: 0 }]}>
              <Animated.View style={[styles.mark, onBack && { opacity: staying }]}>
                {scene ? <Halo rings={[0.86, 1.4, 2.1, 3].map((k) => Math.round(size * k))} /> : null}
                <LogoMark size={size} busy={busy} />
              </Animated.View>
              {eyebrow ? <Animated.Text style={[type.label, styles.eyebrow, { color: colors.primary, opacity: onBack ? staying : 1 }]}>{eyebrow}</Animated.Text> : null}
              {title ? (
                <Animated.Text accessibilityRole="header" accessibilityLabel={title} style={[type.display, styles.title, eyebrow && { marginTop: 4 }, roomy && styles.titleRoomy, { color: colors.text, opacity: onBack ? staying : 1 }]}>
                  <TitleWords title={title} />
                </Animated.Text>
              ) : null}
              {subtitle ? <Animated.Text style={[type.body, styles.subtitle, { color: withAlpha(colors.text, 0.84), opacity: onBack ? staying : 1 }]}>{subtitle}</Animated.Text> : null}
            </Rise>
            <View style={split ? { width: STAGE_WIDTH } : undefined}>
              {children}
              {footer ? <View style={styles.footer}>{footer}</View> : null}
            </View>
          </View>
        </Animated.ScrollView>
      </KeyboardAvoidingView>
      {/* Once the page scrolls, text fades out before it reaches the clock and the back button. */}
      <Animated.View pointerEvents="none" style={[styles.topFade, { height: insets.top + (onBack ? 72 : 32), opacity: onBack ? passed : y.interpolate({ inputRange: [0, 40], outputRange: [0, 1], extrapolate: 'clamp' }) }]}>
        <LinearGradient colors={[1, 1, 0].map((a) => withAlpha(scene ? '#15110b' : colors.background, a))} locations={[0, 0.76, 1]} style={StyleSheet.absoluteFill} />
        {onBack ? <LinearGradient colors={[withAlpha(colors.primary, 0), withAlpha(colors.primary, 0.4), withAlpha(colors.primary, 0)]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.barLine} /> : null}
      </Animated.View>
      {/* …and the title comes back small in the bar, as iOS does it. */}
      {onBack && title ? (
        <Animated.Text accessible={false} importantForAccessibility="no" numberOfLines={1} pointerEvents="none"
          style={[type.bodyStrong, styles.barTitle, { top: insets.top + 4, color: colors.text, opacity: passed }]}>
          <TitleWords title={title} />
        </Animated.Text>
      ) : null}
      {onBack ? (
        <View style={{ position: 'absolute', top: insets.top + 4, left: insets.left + SPACE.md }}>
          <IconButton icon="chevron-back" variant="solid" tone={colors.text} accessibilityLabel={backLabel} onPress={onBack} testID="connect-back" style={{ borderRadius: 22 }} />
        </View>
      ) : null}
    </ModalPage>
  );
}

/** White title whose last word runs from white into the brand colour, letter by letter. */
export function TitleWords({ title }) {
  const { colors } = useUIKit();
  const at = title.lastIndexOf(' ') + 1;
  const word = [...title.slice(at)];
  return (
    <>
      {title.slice(0, at)}
      {word.map((ch, i) => <Text key={i} style={{ color: mixHex(colors.text, colors.primary, Math.min(1, (i + 1) / (word.length * 0.7))) }}>{ch}</Text>)}
    </>
  );
}

function mixHex(a, b, k) {
  const at = (h, i) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  if (!/^#[0-9a-f]{6}$/i.test(a) || !/^#[0-9a-f]{6}$/i.test(b)) return b;
  return `rgb(${[0, 1, 2].map((i) => Math.round(at(a, i) + (at(b, i) - at(a, i)) * k)).join(',')})`;
}

const styles = StyleSheet.create({
  eyebrow: { marginTop: SPACE.md, letterSpacing: 1.6 },
  barLine: { position: 'absolute', left: 0, right: 0, bottom: 17, height: 1 },
  barTitle: { position: 'absolute', left: 64, right: 64, lineHeight: 44, textAlign: 'center' },
  fill: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, width: '100%', height: '100%' },
  scroll: { flexGrow: 1, overflow: 'hidden' },
  topFade: { position: 'absolute', top: 0, left: 0, right: 0 },
  mark: { alignItems: 'center', justifyContent: 'center' },
  halo: { position: 'absolute', width: HALO, height: HALO, top: '50%', left: '50%', marginTop: -HALO / 2, marginLeft: -HALO / 2 },
  column: { width: '100%', maxWidth: STAGE_WIDTH, alignSelf: 'center' },
  split: { maxWidth: 1080, flexDirection: 'row', alignItems: 'center', gap: 72 },
  brand: { alignItems: 'center', marginBottom: SPACE.xl },
  title: { textAlign: 'center', marginTop: SPACE.lg },
  titleRoomy: { fontSize: 34, lineHeight: 40 },
  subtitle: { textAlign: 'center', marginTop: 6, maxWidth: 340 },
  footer: { marginTop: SPACE.lg },
});

export default ConnectStage;
