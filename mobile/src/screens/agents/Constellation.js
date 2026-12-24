/**
 * Constellation — the roster as a star map: one ring system per team, lines
 * for real delegation. Drag to move, pinch or the buttons to zoom, tap an
 * agent to open it. Layout maths in lib/agents/constellation-layout.js.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { IconButton, SPACE, useReducedMotion, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import { MAX_SCALE, MIN_SCALE, RING_GAP, fitCamera, layoutConstellation, zoomAt } from '../../lib/agents/constellation-layout';
import { STATE_LABEL, activityScore } from '../../lib/agents/web-agents.generated';
import { AgentAvatar, StateDot } from './parts';

const NODE_W = 92;

function Node({ view, entry, pos, selected, dim, showName, onPress }) {
  const { colors, type } = useUIKit();
  const size = 44 + Math.round(activityScore(view) * 14);
  return (
    <Pressable
      onPress={() => onPress(view.id)}
      testID={`agent-node-${view.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${view.name}, ${STATE_LABEL[view.state]}`}
      hitSlop={10}
      style={[styles.node, { left: pos.x - NODE_W / 2, top: pos.y - size / 2, opacity: dim ? 0.25 : 1 }]}
    >
      <View style={[styles.halo, selected && { borderColor: colors.primary }]}>
        <AgentAvatar name={view.name} entry={entry} size={size} state={view.state} />
        {view.state === 'idle' || view.state === 'disabled' ? null : (
          <View style={[styles.badge, { backgroundColor: colors.background }]}><StateDot state={view.state} size={10} /></View>
        )}
      </View>
      {showName ? <Text allowFontScaling={false} numberOfLines={1} style={[type.caption, styles.name, { color: selected ? colors.text : colors.textSecondary }]}>{view.name}</Text> : null}
    </Pressable>
  );
}

function Ring({ x, y, r, color, fill }) {
  return <View style={[styles.abs, { left: x - r, top: y - r, width: r * 2, height: r * 2, borderRadius: r, borderWidth: 1, borderColor: color, backgroundColor: fill }]} />;
}

function Edge({ a, b, width, color }) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  return <View pointerEvents="none" style={[styles.abs, { left: (a.x + b.x) / 2 - len / 2, top: (a.y + b.y) / 2 - width / 2, width: len, height: width, backgroundColor: color, transform: [{ rotate: `${angle}rad` }] }]} />;
}

export function Constellation({ views, entryById, edges, matchIds, selectedId, onSelect, bottomSpace = 0 }) {
  const { colors, type } = useUIKit();
  const still = useReducedMotion();
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [zoomed, setZoomed] = useState(1);

  // Only a different set of agents or teams moves them; live updates must not.
  const shape = views.map((v) => `${v.id}:${v.cluster.key}`).sort().join('|');
  const landscape = size.w > size.h;
  const map = useMemo(
    () => layoutConstellation([...views].sort((a, b) => b.stats.runs7d - a.stats.runs7d || a.id.localeCompare(b.id)), landscape ? 2 : 0.6),
    [shape, landscape], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const at = useMemo(() => new Map(map.nodes.map((n) => [n.id, n])), [map]);
  const byId = useMemo(() => new Map(views.map((v) => [v.id, v])), [views]);

  const k = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const from = useSharedValue({ k: 1, x: 0, y: 0 });

  const go = (cam, animate = true) => {
    const t = (v) => (animate && !still ? withTiming(v, { duration: 260 }) : v);
    k.value = t(cam.k);
    x.value = t(cam.x);
    y.value = t(cam.y);
    setZoomed(cam.k);
  };
  const usable = { w: size.w, h: Math.max(120, size.h - bottomSpace) };
  const fit = (animate) => go(fitCamera(map.box, usable.w, usable.h), animate);
  const fitted = useRef('');
  useEffect(() => {
    if (!size.w || !views.length) return;
    const sig = `${shape}:${size.w}x${size.h}`;
    if (fitted.current === sig) return;
    fitted.current = sig;
    fit(false);
  }); // after every layout change, not on live updates

  const pan = useMemo(() => Gesture.Pan().minDistance(8)
    .onStart(() => { from.value = { k: k.value, x: x.value, y: y.value }; })
    .onUpdate((e) => {
      x.value = from.value.x + e.translationX;
      y.value = from.value.y + e.translationY;
    }), [from, k, x, y]);
  const pinch = useMemo(() => Gesture.Pinch()
    .onStart(() => { from.value = { k: k.value, x: x.value, y: y.value }; })
    .onUpdate((e) => {
      const nk = Math.max(MIN_SCALE, Math.min(MAX_SCALE, from.value.k * e.scale));
      x.value = e.focalX - ((e.focalX - from.value.x) / from.value.k) * nk;
      y.value = e.focalY - ((e.focalY - from.value.y) / from.value.k) * nk;
      k.value = nk;
    })
    .onEnd(() => { runOnJS(setZoomed)(k.value); }), [from, k, x, y]);
  const gesture = useMemo(() => Gesture.Simultaneous(pan, pinch), [pan, pinch]);

  const world = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: k.value }] }));
  const zoomBy = (f) => go(zoomAt({ k: k.value, x: x.value, y: y.value }, k.value * f, usable.w / 2, usable.h / 2));

  const showNames = zoomed >= 0.5;
  // Team names stay readable when the whole map is on screen.
  const labelSize = Math.round(Math.max(13, Math.min(30, 12 / zoomed)));

  return (
    <View
      style={[styles.fill, { backgroundColor: colors.background }]}
      onLayout={(e) => { const l = e.nativeEvent.layout; setSize((s) => (s.w === l.width && s.h === l.height ? s : { w: l.width, h: l.height })); }}
      testID="agents-constellation"
    >
      <GestureDetector gesture={gesture}>
        <View style={styles.fill} collapsable={false}>
          <Animated.View style={[styles.world, { width: map.box.w, height: map.box.h }, world]}>
            {/* Plain views, not one big SVG: an SVG this size is a huge bitmap on Android. */}
            {map.teams.map((t) => (
              <View key={t.key} style={styles.zero} pointerEvents="none">
                <Ring x={t.x} y={t.y} r={t.r - 6} color={withAlpha(colors.text, 0.12)} fill={withAlpha(colors.text, 0.03)} />
                {Array.from({ length: t.rings }, (_, i) => <Ring key={i} x={t.x} y={t.y} r={(i + 1) * RING_GAP} color={withAlpha(colors.text, 0.07)} />)}
              </View>
            ))}
            {edges.map((e) => {
              const a = at.get(e.from);
              const b = at.get(e.to);
              const on = e.from === selectedId || e.to === selectedId;
              if (!a || !b || (e.kind !== 'delegation' && !on)) return null;
              return (
                <Edge
                  key={`${e.from}>${e.to}`}
                  a={a}
                  b={b}
                  width={Math.min(4, 1.2 + Math.log10(1 + e.weight))}
                  color={withAlpha(on ? colors.primary : colors.text, on ? 0.8 : e.recent ? 0.34 : 0.14)}
                />
              );
            })}
            {map.teams.map((t) => (
              <Text key={t.key} allowFontScaling={false} numberOfLines={1} style={[type.label, styles.team, { color: colors.textMuted, left: t.x - 160, top: t.y - t.r - 8, fontSize: labelSize, lineHeight: labelSize + 4 }]}>
                {t.label}
              </Text>
            ))}
            {map.nodes.map((n) => {
              const v = byId.get(n.id);
              return v ? (
                <Node key={n.id} view={v} entry={entryById.get(n.id)} pos={n} selected={n.id === selectedId} dim={matchIds ? !matchIds.has(n.id) : false} showName={showNames || n.id === selectedId} onPress={onSelect} />
              ) : null;
            })}
          </Animated.View>
        </View>
      </GestureDetector>
      <View style={[styles.zoom, { bottom: bottomSpace + SPACE.sm, backgroundColor: colors.background, borderColor: colors.border }]}>
        <IconButton icon="add" onPress={() => zoomBy(1.35)} accessibilityLabel="Zoom in" />
        <IconButton icon="remove" onPress={() => zoomBy(1 / 1.35)} accessibilityLabel="Zoom out" />
        <IconButton icon="scan-outline" onPress={() => fit(true)} accessibilityLabel="Show everyone" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  abs: { position: 'absolute' },
  zero: { position: 'absolute', left: 0, top: 0 },
  world: { position: 'absolute', left: 0, top: 0, transformOrigin: 'top left' },
  node: { position: 'absolute', width: NODE_W, alignItems: 'center' },
  halo: { borderRadius: 999, borderWidth: 2, borderColor: 'transparent', padding: 2 },
  badge: { position: 'absolute', right: 0, bottom: 0, borderRadius: 99, padding: 3 },
  name: { maxWidth: NODE_W, textAlign: 'center', marginTop: 2 },
  team: { position: 'absolute', width: 320, textAlign: 'center' },
  zoom: { position: 'absolute', right: SPACE.md, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14 },
});

export default Constellation;
