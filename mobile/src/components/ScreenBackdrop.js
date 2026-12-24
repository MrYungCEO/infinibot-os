/**
 * ScreenBackdrop — the page behind every screen: an opaque base colour, then
 * the shared background photo with its dim (or, without a photo, soft light in
 * the theme colour).
 *
 * Why each screen has one: on a phone every pushed or modal screen is its own
 * native view, and a see-through one shows the white window, never the screen
 * or the app behind it. So the navigators wrap each screen in <ScreenFrame>
 * once (App.js) and no page paints its own background.
 *
 * Memory: the photo is one file at phone size. Only the visible screen and the
 * one under it (needed while swiping back) mount the picture; deeper screens
 * keep the base colour.
 */
import React, { createContext, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Animated, Easing, Image, PixelRatio, Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { BlurTargetView } from 'expo-blur';
import { useNavigationState } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';

import { useTheme } from '../theme/ThemeProvider';
import { withAlpha } from '../theme/color-utils';
import { alphaPng } from '../theme/appearance/alpha-png';
import { getAppearance, subscribeAppearance } from '../theme/appearance/appearance-store';
import { useReducedMotion } from '../ui-kit/a11y';

/** The background settings in use, live. */
export function useAppearance() {
  return useSyncExternalStore(subscribeAppearance, getAppearance, getAppearance);
}

/** Ref to the backdrop of the current screen: what Android's blur views blur. */
const BackdropContext = createContext(null);
export const useBackdropTarget = () => useContext(BackdropContext);

/**
 * The blur setting is in points on screen; native blurs the picture's own
 * pixels before scaling it up, so convert.
 */
export function imageBlurRadius(blur, photo, win, os = Platform.OS, density = PixelRatio.get()) {
  if (!blur) return 0;
  if (os === 'web' || !photo?.width || !photo?.height) return blur;
  const scale = Math.max(win.width / photo.width, win.height / photo.height);
  const px = blur / Math.max(scale, 0.1);
  // Android reads the number as points and halves it.
  return Math.min(25, os === 'android' ? (px * 2) / density : px);
}

const scrimCache = new WeakMap();
/** The dim picture for a solved scrim, drawn once per look. */
function scrimUri(scrim, light) {
  if (!scrim?.alpha) return null;
  let uri = scrimCache.get(scrim);
  if (!uri) {
    uri = alphaPng(scrim.alpha, scrim.cols, scrim.rows, light ? 255 : 0);
    scrimCache.set(scrim, uri);
  }
  return uri;
}

/** The photo with its dim. `extraBlur`: a frosted copy for glass without a live blur (Android sheets). */
export function PhotoLayer({ photo, blur, extraBlur = 0, width, height, left = 0, top = 0 }) {
  const { look, colors } = useTheme();
  const win = useWindowDimensions();
  const w = width || win.width;
  const h = height || win.height;
  const uri = scrimUri(look?.scrim, colors.isLight);
  const b = blur + extraBlur;
  const pad = b * 2; // overscan, so the blur never fades in from the edges
  const frame = { position: 'absolute', left: left - pad, top: top - pad, width: w + pad * 2, height: h + pad * 2 };
  if (!photo) return null;
  return (
    <View style={frame} pointerEvents="none">
      <Image
        key={photo.key}
        source={photo.source}
        style={styles.fill}
        resizeMode="cover"
        resizeMethod="resize"
        blurRadius={imageBlurRadius(b, photo, { width: w, height: h })}
        fadeDuration={160}
        testID="backdrop-photo"
      />
      {uri ? (
        <Image source={{ uri }} style={styles.fill} resizeMode="cover" fadeDuration={0} testID="backdrop-dim" />
      ) : (
        <View style={[styles.fill, { backgroundColor: withAlpha(colors.isLight ? '#ffffff' : '#000000', look?.scrim?.even ?? 0.5) }]} testID="backdrop-dim" />
      )}
    </View>
  );
}

// ── pause requests (ref-counted, so overlapping pages don't fight) ─────────
let pauseCount = 0;
const pauseListeners = new Set();
function addPause(delta) {
  const was = pauseCount > 0;
  pauseCount = Math.max(0, pauseCount + delta);
  if (was !== pauseCount > 0) pauseListeners.forEach((l) => l(pauseCount > 0));
}
/** A page that covers the backdrop completely (the call page) stops its motion. */
export function useAmbientPause(paused) {
  useEffect(() => {
    if (!paused) return undefined;
    addPause(1);
    return () => addPause(-1);
  }, [paused]);
}

// One breath for the whole app, so two pieces of the page never drift apart.
const breathe = new Animated.Value(1);
let breathers = 0;
let breathLoop = null;
function holdBreath(delta) {
  breathers = Math.max(0, breathers + delta);
  if (breathers && !breathLoop) {
    const to = (v) => Animated.timing(breathe, { toValue: v, duration: 6000, easing: Easing.inOut(Easing.sin), useNativeDriver: true });
    breathLoop = Animated.loop(Animated.sequence([to(0.62), to(1)]));
    breathLoop.start();
  } else if (!breathers && breathLoop) {
    breathLoop.stop();
    breathLoop = null;
    breathe.setValue(1);
  }
}

/** No photo: light pools in the theme colour, like the web's ambient glow. One slow native fade. */
function AmbientLight({ still }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(pauseCount > 0);
  useEffect(() => {
    pauseListeners.add(setPaused);
    return () => { pauseListeners.delete(setPaused); };
  }, []);
  const rest = still || reduced || paused;
  useEffect(() => {
    if (rest) return undefined;
    holdBreath(1);
    return () => holdBreath(-1);
  }, [rest]);
  const p = colors.primary;
  const a = colors.accent;
  const k = colors.isLight ? 0.8 : 1;
  // Unique per copy: a browser would otherwise point every copy at the first one's colours.
  const uid = useId().replace(/:/g, '');
  const pool = (id, cx, cy, r, color, o) => (
    <RadialGradient id={id} cx={cx} cy={cy} r={r} gradientUnits="objectBoundingBox">
      <Stop offset="0" stopColor={color} stopOpacity={o * k} />
      <Stop offset="0.55" stopColor={color} stopOpacity={o * k * 0.3} />
      <Stop offset="1" stopColor={color} stopOpacity="0" />
    </RadialGradient>
  );
  return (
    <Animated.View style={[styles.fill, { opacity: breathe }]} pointerEvents="none">
      <Svg width="100%" height="100%" style={styles.fill}>
        <Defs>
          {pool(`${uid}a`, '12%', '2%', '70%', p, 0.34)}
          {pool(`${uid}b`, '104%', '46%', '62%', a, 0.2)}
          {pool(`${uid}c`, '20%', '104%', '66%', p, 0.22)}
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${uid}a)`} />
        <Rect width="100%" height="100%" fill={`url(#${uid}b)`} />
        <Rect width="100%" height="100%" fill={`url(#${uid}c)`} />
      </Svg>
    </Animated.View>
  );
}

/** Fills its parent. `live` = false keeps only the opaque base colour. `scene`: a page's own picture instead. */
export const ScreenBackdrop = React.forwardRef(function ScreenBackdrop({ live = true, scene }, ref) {
  const { colors } = useTheme();
  const { photo, blur } = useAppearance();
  const inner = scene || (live ? (photo ? <PhotoLayer photo={photo} blur={blur} /> : <AmbientLight />) : null);
  const base = [styles.fill, styles.clip, { backgroundColor: colors.background }];
  const hide = { pointerEvents: 'none', accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' };
  if (Platform.OS === 'android') {
    return <BlurTargetView ref={ref} style={base} {...hide}>{inner}</BlurTargetView>;
  }
  return <View ref={ref} style={base} {...hide} testID="screen-backdrop">{inner}</View>;
});

/**
 * The page's own background again, over the bottom `height` of a screen: hides
 * what scrolls behind a floating composer without a visible edge. It finds the
 * page behind it by measuring, so banners and side panels do not shift it.
 */
export function BackdropPatch({ height }) {
  const page = useBackdropTarget();
  const { colors } = useTheme();
  const { photo, blur } = useAppearance();
  const ref = useRef(null);
  const [box, setBox] = useState(null);
  const measure = () => {
    const back = page?.ref?.current;
    if (!back?.measureInWindow || !ref.current?.measureInWindow) return;
    back.measureInWindow((px, py, pw, ph) => ref.current?.measureInWindow((x, y) => {
      const next = { left: px - x, top: py - y, width: pw, height: ph };
      setBox((b) => (b && Object.keys(next).every((k) => Math.abs(b[k] - next[k]) < 0.5) ? b : next));
    }));
  };
  // A bar opening or closing above moves the page but not this strip.
  useEffect(measure, [page?.size]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View
      ref={ref}
      onLayout={measure}
      collapsable={false}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: Math.max(0, height), overflow: 'hidden', backgroundColor: box ? colors.background : 'transparent' }}
      testID="backdrop-patch"
    >
      {box ? (
        <View style={{ position: 'absolute', ...box }}>
          {photo ? <PhotoLayer photo={photo} blur={blur} /> : <AmbientLight />}
        </View>
      ) : null}
    </View>
  );
}

/** The page's size as "WxH": tells parts of the page when to line up again. */
function usePageSize() {
  const [size, setSize] = useState('');
  return [size, (e) => { const { width, height } = e.nativeEvent.layout; setSize(`${Math.round(width)}x${Math.round(height)}`); }];
}

/** Is this screen visible, or directly under the visible one? */
function useNearTop(routeKey) {
  return useNavigationState((s) => {
    const i = s.routes.findIndex((r) => r.key === routeKey);
    return i < 0 || s.index - i <= 1;
  });
}

/** Leaves room for a navigator header that floats over the page (so the photo runs under it). */
function UnderHeader({ children }) {
  const top = useHeaderHeight();
  return <View style={[styles.page, { paddingTop: top }]}>{children}</View>;
}

/** Wraps one stack screen: backdrop, then the page. Used by every navigator's `screenLayout`. */
export function ScreenFrame({ route, options, bare = false, children }) {
  const target = useRef(null);
  const near = useNearTop(route.key);
  const [size, onLayout] = usePageSize();
  const value = useMemo(() => ({ ref: target, size }), [size]);
  const body = options?.headerShown && options?.headerTransparent ? <UnderHeader>{children}</UnderHeader> : children;
  if (bare) return body; // holds another stack, whose screens bring their own
  return (
    <BackdropContext.Provider value={value}>
      <View style={styles.page} onLayout={onLayout}>
        <ScreenBackdrop ref={target} live={near} />
        {body}
      </View>
    </BackdropContext.Provider>
  );
}

/**
 * The page of a full-screen React Native <Modal>: a window of its own, so it
 * brings its own backdrop (and, on Android, its own thing to blur). The pages
 * shown before sign-in use it too, with their own `scene`.
 */
export function ModalPage({ style, scene, children, ...rest }) {
  const target = useRef(null);
  const [size, onLayout] = usePageSize();
  const value = useMemo(() => ({ ref: target, size }), [size]);
  return (
    <BackdropContext.Provider value={value}>
      <View style={[styles.page, style]} onLayout={onLayout} {...rest}>
        <ScreenBackdrop ref={target} scene={scene} />
        {children}
      </View>
    </BackdropContext.Provider>
  );
}

const styles = StyleSheet.create({
  fill: { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0, width: '100%', height: '100%' },
  clip: { overflow: 'hidden' },
  page: { flex: 1 },
});
