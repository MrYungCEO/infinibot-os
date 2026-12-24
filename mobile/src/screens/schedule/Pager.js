/**
 * Endless horizontal pager. Pages sit at their own index and only the window
 * moves, so nothing is re-centred after a swipe and the page never blinks.
 * `x` (in pages) can drive several strips at once: day headers and the grid.
 */
import React, { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { themedStyles } from '../../theme/themed-styles';

const EASE = { duration: 260, easing: Easing.out(Easing.cubic) };

/**
 * A drag that starts only after holding still. In the browser the library gives
 * up when the finger moves MORE than 15 px but starts the drag at exactly 15,
 * so a scroll could pick an event up; out-of-reach distance closes that gap.
 */
export const HOLD = 320;
export function holdPan() {
  const g = Gesture.Pan().activateAfterLongPress(HOLD).maxPointers(1);
  return Platform.OS === 'web' ? g.minDistance(1e5) : g;
}

export function usePager({ index, width, onIndex, reduce }) {
  const base = useRef(index).current;
  const x = useSharedValue(0);
  const cur = useSharedValue(0);
  const start = useSharedValue(0);
  const settled = useRef(index);
  const cb = useRef(onIndex);
  cb.current = onIndex;
  const commit = useCallback((i) => { settled.current = i; cb.current(i); }, []);

  useEffect(() => {
    if (settled.current === index) return;
    const to = index - base;
    const far = Math.abs(index - settled.current) > 1;
    if (far) x.value = to - Math.sign(index - settled.current);
    settled.current = index;
    cur.value = to;
    x.value = reduce ? to : withTiming(to, EASE);
  }, [index, base, reduce]); // eslint-disable-line react-hooks/exhaustive-deps

  const pan = useMemo(() => Gesture.Pan()
    .activeOffsetX([-14, 14])
    .failOffsetY([-12, 12])
    .maxPointers(1)
    .onStart(() => { start.value = x.value; })
    .onUpdate((e) => { x.value = Math.max(cur.value - 1, Math.min(cur.value + 1, start.value - e.translationX / width)); })
    .onEnd((e) => {
      const d = x.value - cur.value;
      const step = Math.abs(e.velocityX) > 450 ? -Math.sign(e.velocityX) : Math.round(d);
      const to = step && Math.sign(step) === Math.sign(d || step) ? cur.value + step : cur.value;
      x.value = withTiming(to, EASE);
      if (to !== cur.value) { cur.value = to; runOnJS(commit)(base + to); }
    }), [width, base, commit]); // eslint-disable-line react-hooks/exhaustive-deps

  return { x, base, index, width, pan };
}

export const Pages = memo(function Pages({ pager, render, style, pointerEvents }) {
  const { x, base, index, width } = pager;
  const move = useAnimatedStyle(() => ({ transform: [{ translateX: -x.value * width }] }), [width]);
  // The page that comes into reach after a swipe is drawn when there is time, not during the slide.
  const ready = useDeferredValue(index);
  return (
    <View style={[styles.clip, style]} pointerEvents={pointerEvents}>
      <Animated.View style={[StyleSheet.absoluteFill, move]}>
        {[index - 1, index, index + 1].map((i) => (
          <View key={i} style={[styles.page, { left: (i - base) * width, width }]} aria-hidden={i !== index} accessibilityElementsHidden={i !== index} importantForAccessibility={i === index ? 'auto' : 'no-hide-descendants'}>
            {i === index || Math.abs(i - ready) <= 1 ? render(i, i === index) : null}
          </View>
        ))}
      </Animated.View>
    </View>
  );
});

const styles = themedStyles(() => ({
  clip: { overflow: 'hidden' },
  page: { position: 'absolute', top: 0, bottom: 0 },
}));
