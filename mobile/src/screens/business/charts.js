/**
 * Business charts (react-native-svg). Drag or tap a chart to read a point; the
 * value shown in the header always belongs to the highlighted mark, and a
 * one-line summary is given to screen readers.
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { SPACE, useUIKit } from '../../ui-kit';
import { T } from './kit';
import { themedStyles } from '../../theme/themed-styles';

/** '2026-11-19' → 'Nov 19', '2026-11' → 'Nov 2026'; anything else is left alone. */
export function dayLabel(text) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(text);
  if (!m) return text;
  const d = new Date(+m[1], +m[2] - 1, +(m[3] || 1));
  return d.toLocaleDateString(undefined, m[3] ? { month: 'short', day: 'numeric' } : { month: 'short', year: 'numeric' });
}
const useWidth = () => { const [w, set] = useState(0); return [w, (e) => set(Math.round(e.nativeEvent.layout.width))]; };

/** Bars thinner than this stop being readable, so long ranges are grouped. */
export function bucketPoints(points, max = 45) {
  if (points.length <= max) return points;
  const size = Math.ceil(points.length / max);
  const out = [];
  for (let i = 0; i < points.length; i += size) {
    const part = points.slice(i, i + size);
    out.push({ label: part.length > 1 ? `${part[0].label} – ${part[part.length - 1].label}` : part[0].label, value: part.reduce((s, p) => s + p.value, 0) });
  }
  return out;
}

function area(points, w, h, floor = 0) {
  const max = Math.max(...points.map((p) => p.value), floor, 1);
  const min = Math.min(0, ...points.map((p) => p.value));
  const x = (i) => (points.length === 1 ? w / 2 : (i / (points.length - 1)) * w);
  const y = (v) => h - 4 - ((v - min) / (max - min || 1)) * (h - 10);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  return { x, y, max, line, fill: `${line} L${x(points.length - 1)},${h} L${x(0)},${h} Z` };
}

export function Spark({ data, width = 170, height = 26 }) {
  const { colors } = useUIKit();
  const pts = (data || []).map((value) => ({ value: Number(value) || 0 }));
  if (pts.length < 2 || pts.every((p) => !p.value)) return null;
  const a = area(pts, width, height);
  return (
    <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
      <Path d={a.fill} fill={colors.primary} opacity={0.14} />
      <Path d={a.line} stroke={colors.primary} strokeWidth={1.4} fill="none" strokeLinejoin="round" />
    </Svg>
  );
}

export function AreaChart({ points: raw, format, height = 130, empty = 'Nothing in this period.', label }) {
  const { colors, alpha } = useUIKit();
  const [w, onLayout] = useWidth();
  const [at, setAt] = useState(null);
  const points = bucketPoints((raw || []).map((p) => ({ ...p, label: dayLabel(p.label) })), 60);
  if (!points.length || points.every((p) => !p.value)) return <T v="small" tone="muted" style={{ paddingVertical: SPACE.md }}>{empty}</T>;
  const total = points.reduce((s, p) => s + p.value, 0);
  const a = w ? area(points, w, height) : null;
  const pick = (e) => setAt(Math.max(0, Math.min(points.length - 1, Math.round((e.nativeEvent.locationX / w) * (points.length - 1)))));
  const cur = at !== null && points[at];
  return (
    <View>
      <View style={styles.head}>
        <T v="metricSmall">{format(cur ? cur.value : total)}</T>
        <T v="caption" tone="muted">{cur ? cur.label : 'total'}</T>
      </View>
      <View onLayout={onLayout} style={{ height }} accessible accessibilityRole="image" accessibilityLabel={`${label}. Total ${format(total)}, highest ${format(Math.max(...points.map((p) => p.value)))} over ${points.length} points.`}
        onStartShouldSetResponder={() => true} onMoveShouldSetResponder={() => true} onResponderTerminationRequest={() => true} onResponderGrant={pick} onResponderMove={pick} onResponderRelease={() => setAt(null)} onResponderTerminate={() => setAt(null)}>
        {a ? (
          <Svg width={w} height={height} pointerEvents="none">
            <Defs><LinearGradient id="bizArea" x1="0" y1="0" x2="0" y2="1"><Stop offset="0" stopColor={colors.primary} stopOpacity="0.32" /><Stop offset="1" stopColor={colors.primary} stopOpacity="0" /></LinearGradient></Defs>
            {[0.25, 0.5, 0.75].map((f) => <Line key={f} x1={0} x2={w} y1={height * f} y2={height * f} stroke={alpha(colors.text, 0.07)} />)}
            <Path d={a.fill} fill="url(#bizArea)" />
            <Path d={a.line} stroke={colors.primary} strokeWidth={2} fill="none" strokeLinejoin="round" strokeLinecap="round" />
            {cur ? <><Line x1={a.x(at)} x2={a.x(at)} y1={0} y2={height} stroke={alpha(colors.text, 0.3)} /><Circle cx={a.x(at)} cy={a.y(cur.value)} r={4.5} fill={colors.primary} stroke={colors.background} strokeWidth={2} /></> : null}
          </Svg>
        ) : null}
      </View>
      <View style={styles.axis}><T v="caption" tone="faint">{points[0].label}</T><T v="caption" tone="faint">{points[points.length - 1].label}</T></View>
    </View>
  );
}

/** Ranked bars; each row can open its records. */
export function BarList({ rows, format = String, empty = 'Nothing yet.', limit = 6 }) {
  const { colors, alpha } = useUIKit();
  const [all, setAll] = useState(false);
  const list = (rows || []).filter((r) => r.value > 0 || r.keep);
  if (!list.length) return <T v="small" tone="muted" style={{ paddingVertical: SPACE.sm }}>{empty}</T>;
  const max = Math.max(...list.map((r) => r.value), 1);
  return (
    <View>
      {(all ? list : list.slice(0, limit)).map((r, i) => {
        const body = (
          <>
            <View style={styles.barTop}>
              <T v="smallStrong" lines={1} style={{ flex: 1 }}>{r.label}</T>
              {r.sub ? <T v="caption" tone="faint" lines={1}>{r.sub}</T> : null}
              <T v="mono" lines={1}>{format(r.value)}</T>
            </View>
            <View style={[styles.barTrack, { backgroundColor: alpha(colors.text, 0.07) }]}><View style={{ height: 5, borderRadius: 3, width: `${Math.max(2, (r.value / max) * 100)}%`, backgroundColor: r.color || colors.primary, opacity: r.color ? 1 : Math.max(0.45, 1 - i * 0.09) }} /></View>
          </>
        );
        return r.onPress
          ? <Pressable key={`${r.label}${i}`} onPress={r.onPress} accessibilityRole="button" accessibilityLabel={`${r.label}: ${format(r.value)}. Open`} style={({ pressed }) => [styles.bar, pressed && { opacity: 0.6 }]}>{body}</Pressable>
          : <View key={`${r.label}${i}`} style={styles.bar}>{body}</View>;
      })}
      {list.length > limit ? <Pressable onPress={() => setAll(!all)} accessibilityRole="button" style={styles.more}><T v="smallStrong" tone="primary">{all ? 'Show fewer' : `Show all ${list.length}`}</T></Pressable> : null}
    </View>
  );
}

/** One bar split into parts, with the parts named below it. */
export function SplitBar({ parts, format }) {
  const { colors, alpha } = useUIKit();
  const [w, onLayout] = useWidth();
  const total = parts.reduce((s, p) => s + Math.max(0, p.value), 0);
  if (!total) return <T v="small" tone="muted">Nothing in this period.</T>;
  const shades = [1, 0.62, 0.4, 0.26, 0.16, 0.1];
  let x = 0;
  return (
    <View style={{ gap: SPACE.sm }}>
      <View onLayout={onLayout} style={{ height: 14 }} accessible accessibilityRole="image" accessibilityLabel={parts.map((p) => `${p.label} ${Math.round((p.value / total) * 100)}%`).join(', ')}>
        {w ? <Svg width={w} height={14}>{parts.map((p, i) => { const pw = (Math.max(0, p.value) / total) * w; const r = <Rect key={p.label} x={x} y={0} width={Math.max(0, pw - 2)} height={14} rx={4} fill={alpha(colors.primary, shades[i] ?? 0.1)} />; x += pw; return r; })}</Svg> : null}
      </View>
      {parts.map((p, i) => (
        <View key={p.label} style={styles.legend}>
          <View style={{ width: 9, height: 9, borderRadius: 3, backgroundColor: alpha(colors.primary, shades[i] ?? 0.1) }} />
          <T v="small" lines={1} style={{ flex: 1 }}>{p.label}</T>
          <T v="caption" tone="muted">{Math.round((p.value / total) * 100)}%</T>
          <T v="mono">{format(p.value)}</T>
        </View>
      ))}
    </View>
  );
}

/** How many reached each step, with the step-to-step rate. */
export function Funnel({ steps, format = String }) {
  const { colors, alpha } = useUIKit();
  const max = Math.max(...steps.map((s) => s.value), 1);
  return (
    <View style={{ gap: 6 }}>
      {steps.map((s) => (
        <View key={s.label} style={styles.funnel} accessible accessibilityLabel={`${s.label}: ${format(s.value)}${s.conv ? `, ${s.conv} from the step before` : ''}`}>
          <View style={[styles.funnelBar, { width: `${Math.max(3, (s.value / max) * 100)}%`, backgroundColor: alpha(s.color || colors.primary, 0.26) }]} />
          <T v="smallStrong" lines={1} style={{ flex: 1 }}>{s.label}</T>
          {s.conv ? <T v="caption" tone="muted">{s.conv}</T> : null}
          <T v="mono">{format(s.value)}</T>
        </View>
      ))}
    </View>
  );
}

export function Ring({ pct: p, size = 62, children, tone }) {
  const { colors, alpha } = useUIKit();
  const r = size / 2 - 4;
  const c = 2 * Math.PI * r;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={alpha(colors.text, 0.1)} strokeWidth={5} fill="none" />
        {p > 0 ? <Circle cx={size / 2} cy={size / 2} r={r} stroke={tone || colors.primary} strokeWidth={5} fill="none" strokeLinecap="round" strokeDasharray={`${c}`} strokeDashoffset={c * (1 - Math.min(100, p) / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`} /> : null}
      </Svg>
      {children}
    </View>
  );
}

/** Share of each first-purchase month that paid again in later months. */
export function Cohorts({ rows }) {
  const { colors, alpha } = useUIKit();
  const cols = Math.min(6, Math.max(0, ...rows.map((r) => r.cells.length)));
  if (!rows.length || !cols) return <T v="small" tone="muted">Needs at least one month of customers.</T>;
  return (
    <View style={{ gap: 3 }}>
      <View style={styles.cohort}><T v="caption" tone="faint" style={styles.cohortName}>Month</T><T v="caption" tone="faint" style={styles.cohortN}>New</T>{Array.from({ length: cols }, (_, i) => <T key={i} v="caption" tone="faint" style={styles.cohortCell}>{i ? `+${i}` : '0'}</T>)}</View>
      {rows.map((r) => (
        <View key={r.cohort} style={styles.cohort} accessible accessibilityLabel={`${r.cohort}: ${r.size} customers`}>
          <T v="caption" tone="muted" style={styles.cohortName}>{r.cohort}</T>
          <T v="caption" style={styles.cohortN}>{r.size}</T>
          {Array.from({ length: cols }, (_, i) => {
            const v = r.cells[i];
            return <View key={i} style={[styles.cohortCell, styles.cohortBox, { backgroundColor: v === null || v === undefined ? 'transparent' : alpha(colors.primary, 0.06 + v * 0.5) }]}><T v="caption" tone={v ? 'text' : 'faint'}>{v === null || v === undefined ? '' : `${Math.round(v * 100)}`}</T></View>;
          })}
        </View>
      ))}
      <T v="caption" tone="faint">% of customers paying again, by month after their first purchase</T>
    </View>
  );
}

const styles = themedStyles(() => ({
  head: { flexDirection: 'row', alignItems: 'baseline', gap: SPACE.sm, marginBottom: 4 },
  axis: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  bar: { minHeight: 44, justifyContent: 'center', gap: 5, paddingVertical: 4 },
  barTop: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm },
  barTrack: { height: 5, borderRadius: 3, overflow: 'hidden' },
  more: { minHeight: 44, justifyContent: 'center' },
  legend: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, minHeight: 22 },
  funnel: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, minHeight: 34, paddingHorizontal: 10, borderRadius: 8, overflow: 'hidden' },
  funnelBar: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 8 },
  cohort: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  cohortName: { width: 62 },
  cohortN: { width: 36, textAlign: 'right', paddingRight: 4 },
  cohortCell: { flex: 1, textAlign: 'center' },
  cohortBox: { height: 24, borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
}));
