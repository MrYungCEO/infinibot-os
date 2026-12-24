/**
 * IsoLabels — the Agent Mesh's counter-scaled HUD text, with the web's sizing
 * rules (lib/mesh/label-layout.js):
 *   · WorldLabels   zone / room / HQ / Executive plates, agent nameplates +
 *                   progress bars and the screenshot row. They hang in the
 *                   world layer at their world point; one shared animated style
 *                   per kind counter-scales them.
 *   · ScreenLabels  coder build tags / pills and the Auditor's tag + button,
 *                   which the screen's sides push around, so each has its own
 *                   screen-space style.
 * Both follow the live camera on the UI thread: a label is laid out for every
 * frame of a pinch, not again when the pinch ends. Each label is a small cached
 * picture, redrawn at its exact size when the zoom comes to rest.
 */
import React, { memo, useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { runOnJS, useAnimatedReaction, useAnimatedStyle, useDerivedValue } from 'react-native-reanimated';
import Svg, { Circle, G, Line, Rect, Text as SvgText } from 'react-native-svg';

import { GALACTIC } from '../../lib/mesh/mesh-assets';
import { MONO } from './mesh-style';
import {
  PILL, TAG, THUMB_MIN_K, auditorScale, auditorSpot, auditorTagW, buildSpot, ellip, pickBuilds, plateScale, plateShown,
  shotsBtnW, shotsLabel, tagScale, textW, thumbRow, thumbScale, zoneScale,
} from '../../lib/mesh/label-layout';
import { AuthImage, shotUrl } from './ReviewSheets';

const SANS = 'System';
/** Nameplates are mounted from this zoom (they show from 0.5). */
const PLATES_FROM_K = 0.42;

/**
 * A cached picture of `box` (x, y, w, h in the label's own px), drawn at
 * `scale` and shown at its natural size, so it is pixel-exact when the live
 * scale around it equals `scale`.
 */
function Picture({ box, scale, children }) {
  return (
    <View style={[styles.picture, { left: box.x, top: box.y, width: box.w * scale, height: box.h * scale, transform: [{ scale: 1 / scale }] }]}>
      <Svg width={box.w * scale} height={box.h * scale}>
        <G transform={`scale(${scale}) translate(${-box.x} ${-box.y})`}>{children}</G>
      </Svg>
    </View>
  );
}

const ZonePlate = memo(function ZonePlate({ title: name, subtitle, wx, wy, alpha, accent, titleSize: tsz, scale, liveStyle }) {
  const title = name.toUpperCase();
  const sub = (subtitle || '').toUpperCase();
  const w = Math.max(textW(title, tsz, 2, 0.62), sub ? textW(sub, 8, 1.5, 0.62) : 0) + 24 + 14;
  const h = 10 + tsz * 1.25 + (sub ? 11 : 0);
  const top = -h - 12;
  return (
    <View style={[styles.at, { opacity: alpha, transform: [{ translateX: wx }, { translateY: wy }] }]}>
      <Animated.View style={[styles.at, liveStyle]}>
        <Picture box={{ x: -w / 2 - 1, y: top - 1, w: w + 2, h: h + 14 }} scale={scale}>
          <Rect x={-w / 2} y={top} width={w} height={h} rx={5} fill="#0a0a0c" fillOpacity={0.86} stroke={GALACTIC.gold} strokeOpacity={0.7} strokeWidth={1} />
          <Rect x={-w / 2 + 1.5} y={top + 3} width={2.5} height={h - 6} fill={accent || GALACTIC.goldLt} fillOpacity={0.9} />
          <Line x1={0} y1={-12} x2={0} y2={-2} stroke={GALACTIC.gold} strokeOpacity={0.5} strokeWidth={1} />
          <Rect x={-2} y={-3} width={4} height={4} fill={GALACTIC.goldLt} fillOpacity={0.9} />
          <SvgText x={-w / 2 + 12} y={top + 5 + tsz} fill={GALACTIC.goldLt} fontSize={tsz} fontWeight="600" letterSpacing={2} fontFamily={SANS}>{title}</SvgText>
          {sub ? <SvgText x={-w / 2 + 12} y={top + 5 + tsz + 10.5} fill={GALACTIC.muted} fontSize={8} fontWeight="500" letterSpacing={1.5} fontFamily={SANS}>{sub}</SvgText> : null}
        </Picture>
      </Animated.View>
    </View>
  );
});

const Nameplate = memo(function Nameplate({ text, wx, wy, color, progress, scale, liveStyle }) {
  const w = 8 + textW(text, 9, 0.6) + 12;
  const h = 14;
  const bw = Math.max(w, 55);
  return (
    <View style={[styles.at, { transform: [{ translateX: wx }, { translateY: wy }] }]}>
      <Animated.View style={[styles.at, liveStyle]}>
        <Picture box={{ x: -bw / 2 - 1, y: -1, w: bw + 2, h: h + 10 }} scale={scale}>
          <Rect x={-w / 2} y={3} width={w} height={h} rx={5} fill="#000" fillOpacity={0.38} />
          <Rect x={-w / 2} y={0} width={w} height={h} rx={5} fill={GALACTIC.panel} fillOpacity={0.96} stroke={GALACTIC.gold} strokeOpacity={0.7} strokeWidth={1} />
          <Rect x={-w / 2 + 1} y={1} width={w - 2} height={h / 2 - 1} rx={4} fill={GALACTIC.goldLt} fillOpacity={0.1} />
          <Circle cx={-w / 2 + 7} cy={h / 2} r={4} fill={color} fillOpacity={0.3} />
          <Circle cx={-w / 2 + 7} cy={h / 2} r={2.2} fill={color} />
          <SvgText x={-w / 2 + 14} y={h / 2 + 3.2} fill={GALACTIC.goldLt} fontSize={9} fontWeight="700" fontFamily={MONO}>{text}</SvgText>
          {progress != null ? (
            <G>
              <Rect x={-27} y={h + 3} width={54} height={4} rx={2} fill={GALACTIC.glass} fillOpacity={0.92} stroke={GALACTIC.goldDp} strokeOpacity={0.45} strokeWidth={0.6} />
              <Rect x={-27} y={h + 3} width={(54 * progress) / 100} height={4} rx={2} fill={progress >= 90 ? '#22c55e' : GALACTIC.goldLt} />
            </G>
          ) : null}
        </Picture>
      </Animated.View>
    </View>
  );
});

const ThumbRow = memo(function ThumbRow({ station, shots, httpBase, scale, zoom }) {
  const live = useAnimatedStyle(() => {
    const k = zoom.value;
    return { opacity: k >= THUMB_MIN_K ? 1 : 0, transform: [{ scale: thumbScale(k) / k }] };
  });
  const row = thumbRow(station, shots.length);
  return (
    <View style={[styles.at, { transform: [{ translateX: row.x }, { translateY: row.y }] }]}>
      <Animated.View style={[styles.at, live]}>
        <View style={[styles.at, { transform: [{ scale: 1 / scale }] }]}>
          {shots.map((shot, i) => (
            <View key={shot.id || shot.path} style={[styles.thumb, { left: (i * row.step - row.total / 2) * scale, top: 0, width: row.w * scale, borderColor: shot.verdict === 'pass' ? '#22c55e' : shot.verdict === 'fail' ? '#ef4444' : '#64748b' }]}>
              <AuthImage uri={shotUrl(httpBase, shot.thumbUrl || shot.path)} style={{ width: '100%', height: row.h * scale }} />
              <Text style={[styles.thumbLabel, { fontSize: 9 * scale }]} numberOfLines={1}>{shot.label || shot.route}</Text>
            </View>
          ))}
        </View>
      </Animated.View>
    </View>
  );
});

/** Labels that hang in the world layer. `restK`: the zoom the map last rested at. */
export const WorldLabels = memo(function WorldLabels({ model, view, restK, hidden, station, shots, httpBase }) {
  const [plates, setPlates] = useState(restK >= PLATES_FROM_K);
  // These labels only care about the zoom. An unchanged number wakes nobody, so
  // a pan or a throw does no work per label.
  const zoom = useDerivedValue(() => view.value.k);
  useAnimatedReaction(
    () => zoom.value >= PLATES_FROM_K,
    (on, was) => { if (on !== was) runOnJS(setPlates)(on); },
  );
  const zoneLive = useAnimatedStyle(() => {
    const k = zoom.value;
    return { transform: [{ scale: zoneScale(k) / k }] };
  });
  const activeLive = useAnimatedStyle(() => {
    const k = zoom.value;
    return { opacity: plateShown(k, false) ? 1 : 0, transform: [{ scale: plateScale(k, false) / k }] };
  });
  const restingLive = useAnimatedStyle(() => {
    const k = zoom.value;
    return { opacity: plateShown(k, true) ? 1 : 0, transform: [{ scale: plateScale(k, true) / k }] };
  });
  const zs = zoneScale(restK);
  return (
    <>
      {shots.length ? <ThumbRow station={station} shots={shots} httpBase={httpBase} scale={thumbScale(restK)} zoom={zoom} /> : null}
      {hidden ? null : model.zones.map((z) => <ZonePlate key={z.id} title={z.title} subtitle={z.subtitle} wx={z.wx} wy={z.wy} alpha={z.alpha} accent={z.accent} titleSize={z.titleSize} scale={zs} liveStyle={zoneLive} />)}
      {hidden || !plates ? null : model.plates.map((p) => (
        <Nameplate key={p.key} text={p.text} wx={p.wx} wy={p.wy} color={p.color} progress={p.progress} scale={plateScale(Math.max(restK, 0.5), p.resting)} liveStyle={p.resting ? restingLive : activeLive} />
      ))}
    </>
  );
});

const BuildTag = memo(function BuildTag({ wx, wy, color, title, pct, sub, progress, scale, view, w, h }) {
  const card = useAnimatedStyle(() => {
    const s = buildSpot(view.value, { x: wx, y: wy }, TAG, w, h);
    return { opacity: s.on ? 1 : 0, transform: [{ translateX: s.x }, { translateY: s.y }, { scale: s.scale }] };
  }, [wx, wy, w, h]);
  const leader = useAnimatedStyle(() => {
    const s = buildSpot(view.value, { x: wx, y: wy }, TAG, w, h);
    const len = TAG.gap * s.scale - 2;
    // The view is TAG.gap px tall and scales about its middle.
    return { opacity: s.on ? 0.6 : 0, transform: [{ translateX: s.sx - 0.5 }, { translateY: s.headY - 2 - len / 2 - TAG.gap / 2 }, { scaleY: len / TAG.gap }] };
  }, [wx, wy, w, h]);
  return (
    <>
      <Animated.View style={[styles.leader, { backgroundColor: color }, leader]} />
      <Animated.View style={[styles.at, card]}>
        <Picture box={{ x: -1, y: -1, w: TAG.w + 2, h: TAG.h + 2 }} scale={scale}>
          <Rect x={0} y={0} width={212} height={54} rx={8} fill="#07060e" fillOpacity={0.9} stroke={color} strokeOpacity={0.5} strokeWidth={1} />
          <Rect x={0} y={0} width={212} height={54} rx={8} fill={color} fillOpacity={0.08} />
          <Rect x={0} y={4} width={2} height={46} fill={color} />
          <Circle cx={14} cy={15} r={6} fill="none" stroke={color} strokeWidth={1.2} />
          <SvgText x={14} y={18} fill={color} fontSize={8} fontWeight="700" textAnchor="middle" fontFamily={MONO}>C</SvgText>
          <SvgText x={25} y={19} fill="#f6edd2" fontSize={10.5} fontWeight="700" fontFamily={MONO}>{ellip(String(title || ''), pct ? 22 : 26)}</SvgText>
          {pct ? <SvgText x={204} y={19} fill={color} fontSize={10} fontWeight="700" textAnchor="end" fontFamily={MONO}>{pct}</SvgText> : null}
          <SvgText x={10} y={36} fill="rgba(239,230,204,0.62)" fontSize={9} fontFamily={MONO}>{ellip(sub, 33)}</SvgText>
          <Rect x={10} y={44} width={192} height={3} rx={1.5} fill="rgba(255,255,255,0.08)" />
          <Rect x={10} y={44} width={progress > 0 ? (192 * Math.min(100, progress)) / 100 : 66} height={3} rx={1.5} fill={color} />
        </Picture>
      </Animated.View>
    </>
  );
});

const BuildPill = memo(function BuildPill({ wx, wy, color, title, pct, scale, view, w, h }) {
  const live = useAnimatedStyle(() => {
    const s = buildSpot(view.value, { x: wx, y: wy }, PILL, w, h);
    return { opacity: s.on ? 1 : 0, transform: [{ translateX: s.x }, { translateY: s.y }, { scale: s.scale }] };
  }, [wx, wy, w, h]);
  return (
    <Animated.View style={[styles.at, live]}>
      <Picture box={{ x: -1, y: -1, w: PILL.w + 2, h: PILL.h + 2 }} scale={scale}>
        <Rect x={0} y={0} width={120} height={22} rx={11} fill="#07060e" fillOpacity={0.9} stroke={color} strokeOpacity={0.5} strokeWidth={1} />
        <Circle cx={11} cy={11} r={3} fill={color} />
        <SvgText x={20} y={14.5} fill="#f6edd2" fontSize={9} fontWeight="700" fontFamily={MONO}>{ellip(String(title || ''), pct ? 12 : 16)}</SvgText>
        {pct ? <SvgText x={112} y={14.5} fill={color} fontSize={9} fontWeight="700" textAnchor="end" fontFamily={MONO}>{pct}</SvgText> : null}
      </Picture>
    </Animated.View>
  );
});

const AuditorLabels = memo(function AuditorLabels({ x, y, count, scale, view, w, h }) {
  const tagW = auditorTagW();
  const btnW = shotsBtnW(count);
  const tag = useAnimatedStyle(() => {
    const s = auditorSpot(view.value, { x, y }, tagW, btnW, w, h);
    return { opacity: s.on ? 1 : 0, transform: [{ translateX: s.tagX }, { translateY: s.tagY }, { scale: s.scale }] };
  }, [x, y, tagW, btnW, w, h]);
  const btn = useAnimatedStyle(() => {
    const s = auditorSpot(view.value, { x, y }, tagW, btnW, w, h);
    return { opacity: s.on ? 1 : 0, transform: [{ translateX: s.btnX }, { translateY: s.btnY }, { scale: s.scale }] };
  }, [x, y, tagW, btnW, w, h]);
  return (
    <>
      <Animated.View style={[styles.at, tag]}>
        <Picture box={{ x: -1, y: -1, w: tagW + 2, h: 24 }} scale={scale}>
          <Rect x={0} y={0} width={tagW} height={22} rx={11} fill="#1e1808" fillOpacity={0.86} stroke="rgba(245,197,66,0.55)" strokeWidth={1} />
          <Circle cx={13} cy={11} r={5} fill="none" stroke="#fde68a" strokeWidth={1.2} />
          <SvgText x={24} y={15} fill="#fde68a" fontSize={11} fontWeight="600" fontFamily={SANS}>Auditor · Reviewer</SvgText>
        </Picture>
      </Animated.View>
      <Animated.View style={[styles.at, btn]}>
        <Picture box={{ x: -1, y: -1, w: btnW + 2, h: 24 }} scale={scale}>
          <Rect x={0} y={0} width={btnW} height={22} rx={11} fill="#0a0a10" fillOpacity={0.86} stroke="rgba(148,163,184,0.45)" strokeWidth={1} />
          <SvgText x={12} y={15} fill="#e8e6e3" fontSize={10.5} fontWeight="600" fontFamily={SANS}>{shotsLabel(count)}</SvgText>
        </Picture>
      </Animated.View>
    </>
  );
});

/** Labels the screen's sides push around: build tags, pills, the Auditor's. */
export const ScreenLabels = memo(function ScreenLabels({ model, cam, size, auditor, shotCount }) {
  const { view, subscribe } = cam;
  const [rest, setRest] = useState(null);
  useEffect(() => subscribe((c, atRest) => { if (atRest) setRest(c); }), [subscribe]);
  // Which agents get a tag depends on who is near the screen: re-picked at rest.
  const { tags, pills } = useMemo(() => (rest ? pickBuilds(model.builds, rest, size) : { tags: [], pills: [] }), [model, rest, size]);
  if (!rest || !size.w) return null;
  const scale = tagScale(rest.k);
  const common = { scale, view, w: size.w, h: size.h };
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {pills.map((b) => <BuildPill key={b.key} wx={b.wx} wy={b.wy} color={b.color} title={b.pillTitle} pct={b.pct} {...common} />)}
      {tags.map((b) => <BuildTag key={b.key} wx={b.wx} wy={b.wy} color={b.color} title={b.title} pct={b.pct} sub={b.sub} progress={b.progress} {...common} />)}
      {auditor ? <AuditorLabels x={auditor.x} y={auditor.y} count={shotCount} {...common} scale={auditorScale(rest.k)} /> : null}
    </View>
  );
});

const styles = StyleSheet.create({
  // A zero-size anchor: transforms act about its own point.
  at: { position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'visible' },
  picture: { position: 'absolute', transformOrigin: 'top left' },
  leader: { position: 'absolute', left: 0, top: 0, width: 1, height: TAG.gap },
  thumb: { position: 'absolute', borderWidth: 2, borderRadius: 6, overflow: 'hidden', backgroundColor: '#0b0b0d' },
  thumbLabel: { color: '#f4f4f5', fontWeight: '700', paddingHorizontal: 4, paddingVertical: 2, backgroundColor: 'rgba(0,0,0,0.75)' },
});
