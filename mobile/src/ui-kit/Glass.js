/**
 * Glass — the one clear-glass material, matching the web's tiers
 * (ui/src/styles/glass/tokens.css):
 *
 *   regular  cards and panels on the page
 *   chrome   the dock and floating bars
 *   thick    sheets, menus, dialogs
 *   thin     rows, wells and cards that sit inside another glass (never blurs)
 *
 * A pane is: live blur → see-through neutral fill → soft sheen → a bright
 * hairline along the top edge. The fill comes from the look solver
 * (theme/appearance/appearance-model.js), which makes it as clear as the
 * background photo allows while text stays at 4.5:1. Colour is never a fill.
 *
 * Falls back to a still pane when the blur budget is used up, and to a solid
 * one when the phone's Reduce Transparency is on.
 */
import React, { createContext, useContext, useEffect, useState } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';

import { useTheme } from '../theme/ThemeProvider';
import { withAlpha } from '../theme/color-utils';
import { PhotoLayer, useAppearance, useBackdropTarget } from '../components/ScreenBackdrop';
import { useBlurSlot } from './blur-budget';

/** True inside a glass panel: nested panes turn thin instead of blurring twice. */
export const InsideGlass = createContext(false);
export const useInsideGlass = () => useContext(InsideGlass);
/** True inside a React Native <Modal>, which Android draws in its own window. */
export const InModal = createContext(false);

export function useReduceTransparency() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceTransparencyEnabled?.().then((v) => { if (alive) setOn(Boolean(v)); }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener?.('reduceTransparencyChanged', (v) => setOn(Boolean(v)));
    return () => { alive = false; sub?.remove?.(); };
  }, []);
  return on;
}

const BLUR = {
  // ios / android: expo-blur intensity (it also adds a little tint). web: px.
  regular: { ios: 42, android: 46, web: 22 },
  chrome: { ios: 55, android: 55, web: 26 },
  thick: { ios: 80, android: 70, web: 34 },
};

const EDGE = {
  dark: { top: 'rgba(255,255,255,0.36)', side: 'rgba(255,255,255,0.14)', bottom: 'rgba(255,255,255,0.08)', sheen: ['rgba(255,255,255,0.10)', 'rgba(255,255,255,0.02)', 'rgba(255,255,255,0)'] },
  light: { top: 'rgba(255,255,255,0.95)', side: 'rgba(255,255,255,0.6)', bottom: 'rgba(23,20,15,0.12)', sheen: ['rgba(255,255,255,0.55)', 'rgba(255,255,255,0.14)', 'rgba(255,255,255,0)'] },
};

// Browsers paint a positioned layer over plain elements (text fields) that come
// after it, so there the glass goes explicitly behind.
const BEHIND = Platform.OS === 'web' ? { zIndex: -1 } : null;

function LiveBlur({ tier, light, target }) {
  const n = BLUR[tier] || BLUR.regular;
  if (Platform.OS === 'web') {
    const f = `blur(${n.web}px) saturate(170%)`;
    // A browser's blur fades out near its own edges, so a thin bar would show
    // sharp text through. Run it past the pane, which clips it.
    const o = -2 * n.web;
    return <View style={{ position: 'absolute', left: o, top: o, right: o, bottom: o, backdropFilter: f, WebkitBackdropFilter: f }} />;
  }
  return (
    <BlurView
      intensity={Platform.OS === 'android' ? n.android : n.ios}
      tint={light ? 'systemUltraThinMaterialLight' : 'systemUltraThinMaterialDark'}
      blurMethod={target ? 'dimezisBlurViewSdk31Plus' : 'none'}
      blurTarget={target || undefined}
      style={StyleSheet.absoluteFill}
    />
  );
}

/** Android sheet: another window, so it brings its own frosted copy of the photo. */
function FrostedPhoto() {
  const { colors } = useTheme();
  const { photo, blur } = useAppearance();
  const win = useWindowDimensions();
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background }]}>
      <PhotoLayer photo={photo} blur={blur} extraBlur={22} width={win.width} height={win.height} />
    </View>
  );
}

/**
 * The material, filling its parent (which owns the size). Draw it first, then
 * the content.
 *   tone     optional status colour: tints the edge and the top light, not the fill
 *   flush    no outline (bars that touch the screen edge)
 *   blur     false = never live
 */
export function GlassLayer({ tier = 'regular', radius = 16, tone, flush = false, blur = true, style }) {
  const { colors, look } = useTheme();
  const inModal = useContext(InModal);
  const target = useBackdropTarget();
  const plain = useReduceTransparency() || colors.glassEnabled === false;
  const glass = look.glass;
  const light = glass.mode === 'light';
  const thin = tier === 'thin';
  const android = Platform.OS === 'android';
  // Android can only blur the backdrop of its own window.
  const own = android && inModal && tier === 'thick';
  const can = !plain && !thin && blur && !(android && (inModal || !target));
  const live = useBlurSlot(can, tier !== 'regular');
  const edge = EDGE[light ? 'light' : 'dark'];
  const fill = thin ? glass.thin
    : plain ? glass.solid
      : tier === 'regular' ? (live ? glass.regular : glass.still)
        : live || own ? glass[inModal && tier === 'thick' ? 'sheet' : tier] : withAlpha(glass.solid, 0.94);
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, BEHIND, { borderRadius: radius, overflow: 'hidden' }, style]}>
      {own && !plain ? <FrostedPhoto /> : live ? <LiveBlur tier={tier} light={light} target={target?.ref} /> : null}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: fill }]} />
      {colors.brand && !thin ? <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(46,32,14,0.34)' }]} /> : null}
      {thin ? null : (
        <LinearGradient colors={edge.sheen} locations={[0, 0.4, 0.8]} start={{ x: 0.1, y: 0 }} end={{ x: 0.35, y: 1 }} style={StyleSheet.absoluteFill} />
      )}
      {tone ? (
        <LinearGradient colors={[withAlpha(tone, 0.1), withAlpha(tone, 0)]} start={{ x: 0, y: 0 }} end={{ x: 0, y: 0.7 }} style={StyleSheet.absoluteFill} />
      ) : null}
      {flush ? null : (
        <View
          style={[StyleSheet.absoluteFill, {
            borderRadius: radius,
            borderWidth: 1,
            borderColor: tone ? withAlpha(tone, 0.34) : thin ? withAlpha(colors.text, light ? 0.08 : 0.09) : edge.side,
            ...(thin ? null : { borderTopColor: tone ? withAlpha(tone, 0.6) : colors.brand ? withAlpha(colors.primary, 0.42) : edge.top, borderBottomColor: tone ? withAlpha(tone, 0.2) : edge.bottom }),
          }]}
        />
      )}
    </View>
  );
}

/** The same material for a sheet drawn with a raw React Native <Modal>. */
export function ModalGlass({ sheet = false, radius = 20, ...props }) {
  // `sheet`: rises from the bottom edge, so only its top corners are round.
  return (
    <InModal.Provider value>
      <GlassLayer tier="thick" radius={radius} style={sheet ? { bottom: -radius } : undefined} {...props} />
    </InModal.Provider>
  );
}

/**
 * A bar across the top of a page. Nothing scrolls under it, so it needs no
 * blur: a whisper of light over the photo and a hairline along the bottom.
 */
export function BarGlass() {
  const { colors, look } = useTheme();
  const light = look.glass.mode === 'light';
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <LinearGradient
        colors={light ? ['rgba(255,255,255,0.5)', 'rgba(255,255,255,0.2)'] : ['rgba(255,255,255,0.07)', 'rgba(255,255,255,0.025)']}
        style={StyleSheet.absoluteFill}
      />
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: colors.borderStrong }} />
    </View>
  );
}

export default GlassLayer;
