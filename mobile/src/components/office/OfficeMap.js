/**
 * OfficeMap — where you are in the office while walking. Small in the corner;
 * a tap opens it with room names, and a tap on the open map walks there.
 *
 * It asks the scene where things are a few times a second. The arrow glides on
 * the UI thread in between; only the people dots re-render, once a second.
 */
import React, { memo, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { clampTo, headingDeg, mapFrame, nearestTurn } from '../../lib/office3d/map-model';

const EVERY = 200;
const GOLD = '#e3c165';

const Rooms = memo(function Rooms({ frame, rooms, here }) {
  return rooms.map((r) => {
    const p = frame.toMap(r.x, r.z);
    const on = r.id === here;
    return (
      <Rect key={r.id} x={p.x} y={p.y} width={r.w * frame.k} height={r.d * frame.k} rx={1.5} fill={on ? 'rgba(227,193,101,0.26)' : 'rgba(255,255,255,0.07)'} stroke={on ? GOLD : 'rgba(255,255,255,0.3)'} strokeWidth={on ? 1.2 : 0.7} />
    );
  });
});

export const OfficeMap = memo(function OfficeMap({ scene, rooms, here, active, big, onBig, size, bigWidth, bigHeight, colorOf, onGo }) {
  const frame = useMemo(() => mapFrame(rooms, big ? bigWidth : size, big ? bigHeight : size), [rooms, big, size, bigWidth, bigHeight]);
  const [people, setPeople] = useState([]);
  const x = useSharedValue(-40);
  const y = useSharedValue(-40);
  const turn = useSharedValue(0);

  useEffect(() => {
    if (!active || !frame) return undefined;
    let n = 0;
    let first = true;
    let heading = 0;
    const look = () => {
      const s = scene();
      if (!s?.agents) return;
      const p = clampTo(frame, frame.toMap(s.camera.position.x, s.camera.position.z));
      heading = first ? headingDeg(s.rig.yaw) : nearestTurn(heading, headingDeg(s.rig.yaw));
      const glide = { duration: first ? 0 : EVERY, easing: Easing.linear };
      first = false;
      x.value = withTiming(p.x, glide);
      y.value = withTiming(p.y, glide);
      turn.value = withTiming(heading, glide);
      if (n++ % 5 === 0) {
        setPeople([...s.agents.occupants.values()].map((o) => {
          const q = clampTo(frame, frame.toMap(o.avatar.root.position.x, o.avatar.root.position.z));
          return { id: o.data.id, x: Math.round(q.x * 2) / 2, y: Math.round(q.y * 2) / 2, color: colorOf(o.data) };
        }));
      }
    };
    look();
    const t = setInterval(look, EVERY);
    return () => clearInterval(t);
  }, [active, frame, scene, colorOf, x, y, turn]);

  const me = useAnimatedStyle(() => ({ transform: [{ translateX: x.value - 8 }, { translateY: y.value - 8 }, { rotate: `${turn.value}deg` }] }));
  if (!frame) return null;
  return (
    <Pressable
      onPress={(e) => {
        if (!big) { onBig(true); return; }
        const n = e.nativeEvent; // a browser click has offsetX, not locationX
        const p = frame.toOffice(n.locationX ?? n.offsetX, n.locationY ?? n.offsetY);
        onGo(p.x, p.z);
      }}
      style={({ pressed }) => [styles.map, { width: frame.w, height: frame.h }, big && styles.big, pressed && !big && { opacity: 0.7 }]}
      accessibilityRole="button"
      accessibilityLabel={big ? 'Office map. Tap a room to walk there' : 'Open the office map'}
      testID={big ? 'office-map-big' : 'office-map'}
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width={frame.w} height={frame.h}>
          <Rooms frame={frame} rooms={rooms} here={here} />
          {people.map((p) => <Circle key={p.id} cx={p.x} cy={p.y} r={big ? 4 : 2.4} fill={p.color} stroke="rgba(8,11,18,0.9)" strokeWidth={big ? 1.2 : 0.6} />)}
        </Svg>
        {big ? rooms.map((r) => {
          const p = frame.toMap(r.x, r.z);
          return <Text key={r.id} allowFontScaling={false} numberOfLines={2} style={[styles.name, { left: p.x + 1, top: p.y + 3, width: r.w * frame.k - 2 }]}>{r.name}</Text>;
        }) : null}
        <Animated.View style={[styles.me, me]}>
          <Svg width={16} height={16} viewBox="0 0 16 16"><Path d="M8 1.2 L13.4 14 L8 11 L2.6 14 Z" fill={GOLD} stroke="#0a0d14" strokeWidth={1.2} strokeLinejoin="round" /></Svg>
        </Animated.View>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  map: { borderRadius: 12, overflow: 'hidden', backgroundColor: 'rgba(11,15,24,0.78)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,255,255,0.2)' },
  big: { borderRadius: 16, backgroundColor: 'rgba(11,15,24,0.95)' },
  me: { position: 'absolute', left: 0, top: 0, width: 16, height: 16 },
  name: { position: 'absolute', color: 'rgba(246,241,228,0.86)', fontSize: 10.5, lineHeight: 12, textAlign: 'center', fontWeight: '600' },
});
