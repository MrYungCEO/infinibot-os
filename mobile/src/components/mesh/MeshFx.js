/**
 * MeshFx — the web mesh's screen-space overlays, natively:
 *   · FxOverlay          renderFx(): district-tinted highlight pulses on tool /
 *                        spawn / completion beats + the rotating reticle on the
 *                        followed (gold) or broadcast-focused agent
 *                        (agency-world-viz.ts:2604-2740)
 *   · DragAssignOverlay  drag-assign.ts render(): gold drop zones over every
 *                        sector / plugin room (the hovered one lit), the ghost
 *                        agent under the finger, the red reject flash
 *   · LassoOverlay       the Director's selection rectangle
 *   · MeshToast          <world-interactions> toast()
 *   · FpsMeter           the optional frame-rate readout
 * Rings, reticle, ghost and lasso move on the UI thread (shared clock, camera
 * and finger); React renders when one appears or goes.
 */
import React, { memo, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import Svg, { Circle, G, Line, Rect, Text as SvgText } from 'react-native-svg';

import { pulseRings } from '../../lib/mesh/director';
import { segAt } from '../../lib/mesh/walk';
import { MeshIcon } from './MeshIcons';
import { MONO } from './mesh-style';

const RETICLE = 80;
/** renderFx: (t / 14) % 360 → one turn in 5.04 s. */
const SPIN = { from: { transform: [{ rotate: '0deg' }] }, to: { transform: [{ rotate: '360deg' }] } };

/** Agent body centre in screen px (sprites stand on their spot; the body is ~18 world px up). */
function bodyOnScreen(cam, seg, now) {
  'worklet';
  const p = segAt(seg, now);
  return { x: p.x * cam.k + cam.x, y: (p.y - 18) * cam.k + cam.y };
}

const Pulse = memo(function Pulse({ pulse, seg, view, clock }) {
  const halo = useAnimatedStyle(() => {
    const now = clock.value;
    const r = pulseRings(pulse, now);
    const s = bodyOnScreen(view.value, seg, now);
    return { opacity: r ? r.halo.opacity : 0, transform: [{ translateX: s.x - 22 }, { translateY: s.y - 22 }, { scale: r ? r.halo.r / 22 : 1 }] };
  }, [pulse, seg]);
  // The ring keeps its 2 px line while it grows, so it is sized, not scaled.
  const ring = useAnimatedStyle(() => {
    const now = clock.value;
    const r = pulseRings(pulse, now);
    const s = bodyOnScreen(view.value, seg, now);
    const R = r ? r.r1.r + 1 : 1;
    return { opacity: r ? r.r1.opacity : 0, width: R * 2, height: R * 2, borderRadius: R, transform: [{ translateX: s.x - R }, { translateY: s.y - R }] };
  }, [pulse, seg]);
  return (
    <>
      <Animated.View style={[styles.halo, { backgroundColor: pulse.color }, halo]} />
      <Animated.View style={[styles.ring, { borderColor: pulse.color }, ring]} />
    </>
  );
});

const Reticle = memo(function Reticle({ color, seg, view, clock, still }) {
  const walking = seg.ms > 0;
  const beat = walking ? clock : null;
  const at = useAnimatedStyle(() => {
    const s = bodyOnScreen(view.value, seg, beat ? beat.value : seg.t0 + seg.ms);
    return { transform: [{ translateX: s.x - RETICLE / 2 }, { translateY: s.y - RETICLE / 2 }] };
  }, [seg, beat]);
  return (
    <Animated.View style={[styles.reticle, at]} testID="mesh-reticle">
      <Animated.View style={still ? null : { animationName: SPIN, animationDuration: 5040, animationIterationCount: 'infinite', animationTimingFunction: 'linear' }}>
        <Svg width={RETICLE} height={RETICLE}>
          <G transform={`translate(${RETICLE / 2} ${RETICLE / 2})`}>
            <Circle r={26} fill="none" stroke={color} strokeWidth={2} strokeDasharray="10 8" opacity={0.9} />
            {[0, 90, 180, 270].map((a) => {
              const rad = (a * Math.PI) / 180;
              return <Line key={a} x1={Math.cos(rad) * 30} y1={Math.sin(rad) * 30} x2={Math.cos(rad) * 38} y2={Math.sin(rad) * 38} stroke={color} strokeWidth={2} opacity={0.9} />;
            })}
          </G>
        </Svg>
      </Animated.View>
    </Animated.View>
  );
});

/** `fx`: { pulses: [{ key, born, ttl, color }], subject: { key, color } | null }. */
export const FxOverlay = memo(function FxOverlay({ fx, walks, view, clock, reduceMotion }) {
  const subject = fx.subject ? walks.get(fx.subject.key) : null;
  if (!subject && !fx.pulses.length) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {fx.pulses.map((p) => (walks.get(p.key) ? <Pulse key={`${p.key}-${p.born}`} pulse={p} seg={walks.get(p.key)} view={view} clock={clock} /> : null))}
      {subject ? <Reticle color={fx.subject.color} seg={subject} view={view} clock={clock} still={reduceMotion} /> : null}
    </View>
  );
});

function Ghost({ pointer, label }) {
  const at = useAnimatedStyle(() => ({ transform: [{ translateX: pointer.value.x - 9 }, { translateY: pointer.value.y - 9 }] }));
  return (
    <Animated.View style={[styles.ghost, at]}>
      <View style={styles.ghostDot} />
      <Text style={styles.ghostLabel} numberOfLines={1}>{label}</Text>
    </Animated.View>
  );
}

/** `cam`: the camera when the drag began (the map holds still under a drag). */
export function DragAssignOverlay({ drag, zones, cam, size, reject, pointer }) {
  if ((!drag && !reject) || !cam || !size.w) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" testID={drag ? 'mesh-drag-assign' : undefined}>
      {drag ? (
        <Svg width={size.w} height={size.h} style={StyleSheet.absoluteFill}>
          {zones.map((z) => {
            const hot = drag.hovered?.id === z.id;
            const x = (z.x - z.w) * cam.k + cam.x;
            const y = (z.y - z.h) * cam.k + cam.y;
            const w = z.w * 2 * cam.k;
            const h = z.h * 2 * cam.k;
            return (
              <G key={z.id}>
                <Rect x={x} y={y} width={w} height={h} rx={10} fill={hot ? 'rgba(212,175,55,0.22)' : 'rgba(212,175,55,0.08)'} stroke={hot ? '#f5d77a' : '#d4af37'} strokeWidth={hot ? 2.5 : 1.5} strokeDasharray={hot ? undefined : '6 5'} opacity={hot ? 1 : 0.55} />
                <SvgText x={x + w / 2} y={y - 8} textAnchor="middle" fill="#f5d77a" fontFamily={MONO} fontSize={11} fontWeight="600" letterSpacing={0.66} opacity={hot ? 1 : 0.7}>{String(z.name).toUpperCase()}</SvgText>
              </G>
            );
          })}
        </Svg>
      ) : null}
      {drag ? <Ghost pointer={pointer} label={drag.label} /> : null}
      {reject ? (
        <View style={[styles.reject, { left: reject.x - 14, top: reject.y - 14 }]}>
          <MeshIcon name="close" size={28} color="#ff5c5c" strokeWidth={3} />
        </View>
      ) : null}
    </View>
  );
}

export function LassoOverlay({ pointer }) {
  const box = useAnimatedStyle(() => {
    const p = pointer.value;
    return {
      opacity: p.on === 2 ? 1 : 0,
      left: Math.min(p.x0, p.x), top: Math.min(p.y0, p.y),
      width: Math.abs(p.x - p.x0), height: Math.abs(p.y - p.y0),
    };
  });
  return <Animated.View pointerEvents="none" style={[styles.lasso, box]} />;
}

/** Frame rate of the UI thread, twice a second, with the longest frame of that half second. */
export function FpsMeter({ watch, bottom }) {
  const [v, setV] = useState(null);
  useEffect(() => {
    watch((fps, worst) => setV({ fps, worst }));
    return () => watch(null);
  }, [watch]);
  return (
    <View style={[styles.fps, { bottom }]} pointerEvents="none" testID="mesh-fps">
      <Text style={styles.fpsText}>{v ? `${Math.round(v.fps)} fps · slowest ${Math.round(v.worst)} ms` : 'measuring…'}</Text>
    </View>
  );
}

export function MeshToast({ toast, bottom }) {
  if (!toast) return null;
  const err = toast.kind === 'err';
  return (
    <View style={[styles.toast, err ? styles.toastErr : styles.toastOk, { bottom }]} pointerEvents="none" accessibilityRole="alert" testID="mesh-toast">
      <Text style={[styles.toastText, { color: err ? '#ff9b9b' : '#f5d77a' }]}>{toast.message}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  halo: { position: 'absolute', left: 0, top: 0, width: 44, height: 44, borderRadius: 22 },
  ring: { position: 'absolute', left: 0, top: 0, borderWidth: 2 },
  reticle: { position: 'absolute', left: 0, top: 0, width: RETICLE, height: RETICLE },
  lasso: { position: 'absolute', borderWidth: 1.5, borderColor: '#e9c46a', backgroundColor: 'rgba(233,196,106,0.12)', borderStyle: 'dashed' },
  fps: { position: 'absolute', left: 10, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: 'rgba(8,7,4,0.86)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(212,175,55,0.5)' },
  fpsText: { color: '#e9c46a', fontFamily: MONO, fontSize: 11, fontVariant: ['tabular-nums'] },
  ghost: { position: 'absolute', left: 0, top: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  ghostDot: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#e9c46a', borderWidth: 2, borderColor: '#f5d77a', shadowColor: '#d4af37', shadowOpacity: 0.9, shadowRadius: 7, elevation: 6 },
  ghostLabel: { maxWidth: 200, fontSize: 11, color: '#f5e9c8', fontFamily: MONO, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(10,10,14,0.92)', borderWidth: 1, borderColor: 'rgba(212,175,55,0.55)', overflow: 'hidden' },
  reject: { position: 'absolute' },
  toast: { position: 'absolute', alignSelf: 'center', maxWidth: '86%', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 9, borderWidth: 1, backgroundColor: 'rgba(10,10,14,0.92)', shadowColor: '#000', shadowOpacity: 0.6, shadowRadius: 14, elevation: 8 },
  toastOk: { borderColor: '#d4af37' },
  toastErr: { borderColor: '#ff6b6b' },
  toastText: { fontSize: 12, fontFamily: MONO },
});
