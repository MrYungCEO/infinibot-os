/** Shared look: colours, the event chip, small glyphs, and the phone-wide calendar options. */
import React, { memo } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SOURCE } from './model';
import { themedStyles } from '../../theme/themed-styles';

function rgb(h) {
  const s = String(h || '');
  if (/^#[0-9a-f]{6}/i.test(s)) return [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  const m = s.match(/[\d.]+/g);
  return m && m.length >= 3 ? m.slice(0, 3).map(Number) : [8, 8, 10];
}
/** Opaque blend, so grid lines never show through an event. */
export function mix(a, b, t) {
  const x = rgb(a);
  const y = rgb(b);
  return `rgb(${x.map((v, i) => Math.round(v * t + y[i] * (1 - t))).join(',')})`;
}
/** Google calendars keep their own colour; everything else uses its source colour. */
export const tint = (item) => (item?.kind === 'google' && /^#[0-9a-f]{6}$/i.test(item.color || '') ? readable(item.color) : SOURCE[item?.src]?.color || '#9AA8BC');
function readable(hex) {
  const c = rgb(hex);
  const l = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
  return l >= 0.55 ? hex : `#${c.map((v) => Math.round(v + (255 - v) * Math.min(0.6, 0.6 - l)).toString(16).padStart(2, '0')).join('')}`;
}
export const quiet = (item, now) => item.done || item.off || item.declined || (item.allDay ? false : (item.entryId ? item.start : item.end) < now);
export const itemIcon = (i) => (i.status === 'error' ? 'alert-circle' : i.kind === 'task' ? (i.done ? 'checkmark-circle' : 'ellipse-outline') : i.repeating ? 'repeat' : SOURCE[i.src]?.icon);

/** One event box. `h`/`w` in px decide how much of it can be read. */
export const EventBox = memo(function EventBox({ item, colors, type, w, h, now, time, lifted }) {
  const c = tint(item);
  const dim = quiet(item, now) && !lifted;
  const bad = item.status === 'error';
  const job = item.point;
  const lines = Math.max(1, Math.floor((h - 6) / 15) - (h >= 40 && w > 64 ? 1 : 0));
  return (
    <View
      pointerEvents="none"
      style={[
        styles.box,
        {
          backgroundColor: mix(c, colors.background, lifted ? 0.42 : dim ? 0.09 : job ? 0.14 : 0.24),
          borderColor: lifted ? c : mix(c, colors.background, dim ? 0.16 : job ? 0.26 : 0.36),
          borderStyle: item.tentative ? 'dashed' : 'solid',
        },
      ]}
    >
      <View style={[styles.bar, { backgroundColor: bad ? colors.error : c, opacity: dim ? 0.45 : 1 }]} />
      {w > (h > 44 ? 42 : 24) ? (
        <View style={[styles.boxText, h < 24 && { paddingTop: 0, justifyContent: 'center' }]}>
          <Text
            numberOfLines={lines}
            style={[type.caption, { color: dim ? colors.textMuted : colors.text, lineHeight: 15, letterSpacing: -0.1 }, w < 80 && clip, item.done && item.kind === 'task' && styles.struck]}
            ellipsizeMode={w < 80 ? 'clip' : 'tail'}
          >
            {h < 40 && w > 150 && time ? `${item.title}  ` : item.title}
            {h < 40 && w > 150 && time ? <Text style={{ color: dim ? colors.textMuted : colors.textSecondary }}>{time}</Text> : null}
          </Text>
          {h >= 40 && w > 64 && time ? (
            <Text numberOfLines={1} style={[type.caption, { color: dim ? colors.textMuted : colors.textSecondary, lineHeight: 15, fontWeight: '400' }]}>
              {time}{h >= 40 && w > 220 && item.sub ? `  ·  ${item.sub}` : ''}
            </Text>
          ) : null}
        </View>
      ) : w > 15 && h > 44 ? (
        <View style={styles.side}><Text numberOfLines={1} ellipsizeMode="clip" style={[type.caption, styles.sideText, { width: h - 8, color: dim ? colors.textMuted : colors.text }]}>{item.title}</Text></View>
      ) : w > 15 ? <Text numberOfLines={1} ellipsizeMode="clip" style={[type.caption, styles.tiny, { color: dim ? colors.textMuted : colors.text }]}>{item.title}</Text> : null}
    </View>
  );
});

/** Flat chip for all-day rows and month cells. */
export const EventChip = memo(function EventChip({ item, colors, type, now, small, before, after, lifted }) {
  const c = tint(item);
  const dim = quiet(item, now) && !lifted;
  const solid = item.allDay || item.bar;
  return (
    <View
      pointerEvents="none"
      style={[
        styles.chip,
        { backgroundColor: solid || lifted ? mix(c, colors.background, lifted ? 0.45 : dim ? 0.12 : 0.28) : 'transparent', paddingHorizontal: small ? 3 : 7 },
        before && styles.flatL, after && styles.flatR,
      ]}
    >
      {!solid ? <View style={[styles.tick, { backgroundColor: item.status === 'error' ? colors.error : c, opacity: dim ? 0.45 : 1 }]} /> : null}
      {solid && !small ? <Ionicons name={itemIcon(item)} size={13} color={dim ? colors.textMuted : c} /> : null}
      <Text numberOfLines={1} ellipsizeMode="clip" style={[type.caption, styles.chipText, { color: dim ? colors.textMuted : solid ? colors.text : colors.textSecondary }, item.done && item.kind === 'task' && styles.struck]}>
        {item.title}
      </Text>
    </View>
  );
});

/** View-switcher glyphs, drawn so each one shows the layout it opens. */
export function Glyph({ name, color }) {
  const b = (k, s) => <View key={k} style={[{ backgroundColor: color, borderRadius: 1.5 }, s]} />;
  if (name === 'month') return <View style={styles.g}>{[0, 1, 2].map((r) => <View key={r} style={styles.gRow}>{[0, 1, 2].map((c) => b(c, { width: 4, height: 4 }))}</View>)}</View>;
  if (name === 'week') return <View style={[styles.g, { flexDirection: 'row' }]}>{[16, 11, 14].map((h, i) => b(i, { width: 4, height: h }))}</View>;
  if (name === 'day') return <View style={styles.g}>{b(0, { width: 16, height: 2 })}{b(1, { width: 16, height: 11 })}</View>;
  if (name === 'agenda') return <View style={styles.g}>{[0, 1, 2].map((r) => <View key={r} style={styles.gRow}>{b(0, { width: 3, height: 3 })}{b(1, { width: 10, height: 3 })}</View>)}</View>;
  return <Ionicons name="repeat" size={18} color={color} />;
}

/** Cut letters, not words: on a 50 px column an ellipsis costs a third of the title. */
const clip = Platform.OS === 'web' ? { textOverflow: 'clip' } : null;

const styles = themedStyles(() => ({
  box: { flex: 1, borderRadius: 6, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', flexDirection: 'row' },
  bar: { width: 3 },
  boxText: { flex: 1, paddingHorizontal: 4, paddingTop: 3, overflow: 'hidden' },
  tiny: { flex: 1, fontSize: 9.5, lineHeight: 11, letterSpacing: -0.3, paddingLeft: 2, paddingTop: 2, ...(Platform.OS === 'web' ? { ...clip } : null) },
  // A tall sliver carries its title down its side, whole, instead of two letters a line.
  side: { flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'visible' },
  sideText: { position: 'absolute', transform: [{ rotate: '90deg' }], lineHeight: 14, letterSpacing: -0.1, ...clip, ...(Platform.OS === 'web' ? { maxWidth: 'none' } : null) },
  struck: { textDecorationLine: 'line-through' },
  chip: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 5, overflow: 'hidden' },
  flatL: { borderTopLeftRadius: 0, borderBottomLeftRadius: 0 },
  flatR: { borderTopRightRadius: 0, borderBottomRightRadius: 0 },
  tick: { width: 3, height: 12, borderRadius: 1.5 },
  chipText: { flex: 1, lineHeight: 16, letterSpacing: -0.2, ...clip },
  g: { width: 16, height: 16, justifyContent: 'space-between', alignItems: 'center' },
  gRow: { flexDirection: 'row', width: 16, justifyContent: 'space-between', alignItems: 'center' },
}));
