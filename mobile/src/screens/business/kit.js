/**
 * Small building blocks for the Business page. Surfaces come from the ui-kit
 * Card, so the page follows the shared glass; everything here is layout,
 * type and touch behaviour. No colour is written by hand.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { Button, Card, HIT, RADIUS, SPACE, Skeleton, useReducedMotion, useUIKit } from '../../ui-kit';
import { DatePickerPanel } from '../../components/DatePicker';
import { formatWhen, relativeHint } from '../../lib/date-pick';
import { tap } from '../../utils/haptics';
import { initials } from './hub-model';
import { themedStyles } from '../../theme/themed-styles';

export const useWide = () => { const { width, height } = useWindowDimensions(); return width > height && width >= 640; };

export function useTone() {
  const { colors } = useUIKit();
  return (tone) => ({
    danger: colors.error, bad: colors.error, warn: colors.warning, warning: colors.warning, ok: colors.success, success: colors.success,
    primary: colors.primary, gold: colors.primary, info: colors.info, muted: colors.textSecondary, text: colors.text,
  }[tone] || colors.textSecondary);
}

export function T({ v = 'body', tone, lines, style, children, ...rest }) {
  const { colors, type } = useUIKit();
  const toneOf = useTone();
  return <Text numberOfLines={lines} style={[type[v], { color: tone === 'faint' ? colors.textMuted : tone ? toneOf(tone) : colors.text }, style]} {...rest}>{children}</Text>;
}

/** 34px round face inside a 44px target (same as the Tasks control bar). */
export function BarIcon({ icon, label, onPress, on, badge, primary, busy }) {
  const { colors, type, alpha } = useUIKit();
  return (
    <Pressable onPress={() => { tap(); onPress?.(); }} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: Boolean(on), busy: Boolean(busy) }}
      style={({ pressed }) => [styles.icon, pressed && styles.pressed]}>
      <View style={[styles.iconFace, primary ? { backgroundColor: colors.primary } : on ? { backgroundColor: alpha(colors.primary, 0.16) } : null]}>
        {busy ? <ActivityIndicator size="small" color={colors.primary} />
          : <Ionicons name={icon} size={primary ? 21 : 19} color={primary ? colors.onPrimary : on ? colors.primaryOnTint : colors.textSecondary} />}
      </View>
      {badge ? <View style={[styles.badge, { backgroundColor: colors.primary, borderColor: colors.background }]}><Text style={[type.caption, styles.badgeText, { color: colors.onPrimary }]}>{badge}</Text></View> : null}
    </Pressable>
  );
}

/** Slim pill tabs; scrolls sideways when they do not fit and keeps the active one in view. */
export function PillTabs({ tabs, value, onChange, label, small, flat, style }) {
  const { colors, type, alpha } = useUIKit();
  const ref = useRef(null);
  const at = useRef({});
  const show = (key, animated) => { const x = at.current[key]; if (x !== undefined) ref.current?.scrollTo?.({ x: Math.max(0, x - 60), animated }); };
  useEffect(() => { show(value, true); }, [value]);
  return (
    <ScrollView ref={ref} horizontal showsHorizontalScrollIndicator={false} style={[styles.strip, style]} contentContainerStyle={[styles.tabsPad, flat && { paddingHorizontal: 0 }]} accessibilityRole="tablist" accessibilityLabel={label}>
      <View style={[styles.track, { backgroundColor: small ? 'transparent' : alpha(colors.text, 0.06) }]}>
        {tabs.map((t) => {
          const on = t.key === value;
          return (
            <Pressable key={t.key} onLayout={(e) => { at.current[t.key] = e.nativeEvent.layout.x; if (on) show(t.key, false); }} onPress={() => { if (!on) { tap(); onChange(t.key); } }}
              hitSlop={{ top: 6, bottom: 6 }} accessibilityRole="tab" accessibilityLabel={t.count ? `${t.label}, ${t.count}` : t.label} accessibilityState={{ selected: on }}
              style={[styles.trackItem, small && styles.trackSmall, on && { backgroundColor: alpha(colors.primary, small ? 0.12 : 0.2) }]}>
              <Text style={[type.smallStrong, { color: on ? colors.text : colors.textSecondary }]}>{t.label}</Text>
              {t.count ? <Text style={[type.caption, styles.tnum, { color: on ? colors.text : colors.textMuted }]}>{t.count}</Text> : null}
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}

/** Count pills that filter the list below them; they scroll to the edge of the page or card. `bleed` reaches past the page padding. */
export function StatFilter({ options, value, onChange, bleed }) {
  const { colors, type, alpha } = useUIKit();
  const toneOf = useTone();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[styles.strip, bleed && { marginHorizontal: -SPACE.md }]} contentContainerStyle={styles.stats}>
      {options.map((o) => {
        const on = o.key === value;
        const c = o.color || toneOf(o.tone || 'primary');
        return (
          <Pressable key={o.key} onPress={() => { tap(); onChange(o.key); }} hitSlop={{ top: 4, bottom: 4 }} accessibilityRole="button"
            accessibilityLabel={o.count === undefined ? o.label : `${o.label}, ${o.count}`} accessibilityState={{ selected: on }}
            style={[styles.stat, { backgroundColor: on ? alpha(c, 0.16) : alpha(colors.text, 0.05), borderColor: on ? alpha(c, 0.45) : 'transparent' }]}>
            {o.count !== undefined ? <Text style={[type.smallStrong, styles.tnum, { color: c }]}>{o.count}</Text> : null}
            <Text style={[type.small, { color: on ? colors.text : colors.textSecondary }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function SearchBar({ value, onChange, placeholder, autoFocus, style }) {
  const { colors, type, alpha } = useUIKit();
  const [text, setText] = useState(value);
  const timer = useRef(null);
  useEffect(() => { setText(value); }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (v) => { setText(v); clearTimeout(timer.current); timer.current = setTimeout(() => onChange(v), 280); };
  return (
    <View style={[styles.search, { backgroundColor: alpha(colors.text, 0.06), borderColor: alpha(colors.text, 0.1) }, style]}>
      <Ionicons name="search" size={15} color={colors.textMuted} />
      <TextInput value={text} onChangeText={change} autoFocus={autoFocus} placeholder={placeholder} placeholderTextColor={colors.textMuted} accessibilityLabel={placeholder}
        returnKeyType="search" autoCorrect={false} autoCapitalize="none" onSubmitEditing={() => { clearTimeout(timer.current); onChange(text); }} style={[type.body, styles.searchInput, { color: colors.text }]} />
      {text ? <Pressable onPress={() => { clearTimeout(timer.current); setText(''); onChange(''); }} hitSlop={14} accessibilityRole="button" accessibilityLabel="Clear search"><Ionicons name="close-circle" size={17} color={colors.textMuted} /></Pressable> : null}
    </View>
  );
}

export function Tag({ label, tone = 'muted', icon, style }) {
  const { type, alpha } = useUIKit();
  const c = useTone()(tone);
  if (!label && label !== 0) return null;
  return (
    <View style={[styles.tag, { backgroundColor: alpha(c, 0.13) }, style]}>
      {icon ? <Ionicons name={icon} size={11} color={c} /> : null}
      <Text style={[type.caption, { color: c }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

/** Choice chips (44px target, 34px face). */
export function Choices({ options, value, onChange, label, multi, disabled }) {
  const { colors, type, alpha } = useUIKit();
  return (
    <View style={{ gap: 6 }}>
      {label ? <T v="label" tone="muted">{label}</T> : null}
      <View style={styles.wrap} accessibilityRole={multi ? undefined : 'radiogroup'}>
        {options.map((o) => {
          const on = multi ? value.includes(o.key) : value === o.key;
          return (
            <Pressable key={o.key} disabled={disabled} onPress={() => { tap(); onChange(o.key); }} hitSlop={{ top: 5, bottom: 5 }} accessibilityRole={multi ? 'checkbox' : 'radio'} accessibilityLabel={o.label}
              accessibilityState={multi ? { checked: on, disabled } : { selected: on, disabled }}
              style={({ pressed }) => [styles.choice, { borderColor: on ? alpha(colors.primary, 0.55) : alpha(colors.text, 0.12), backgroundColor: on ? alpha(colors.primary, 0.16) : alpha(colors.text, 0.04) }, pressed && { opacity: 0.7 }, disabled && { opacity: 0.5 }]}>
              {o.icon ? <Ionicons name={o.icon} size={14} color={on ? colors.primary : colors.textSecondary} /> : null}
              {o.color ? <View style={[styles.dot, { backgroundColor: o.color }]} /> : null}
              <Text style={[type.smallStrong, { color: on ? colors.text : colors.textSecondary, flexShrink: 1 }]}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Titled glass section with an optional "see all". */
export function Section({ title, count, tone, action, onAction, right, children, style, flush, delay = 0 }) {
  const { colors } = useUIKit();
  return (
    <Card padded={false} tint="neutral" animated delay={delay} style={[styles.section, style]}>
      {title ? (
        <View style={styles.sectionHead}>
          <T v="h3" accessibilityRole="header" lines={1} style={{ flexShrink: 1 }}>{title}</T>
          {count !== undefined && count !== null ? <Tag label={String(count)} tone={tone || 'muted'} /> : null}
          <View style={{ flex: 1 }} />
          {right}
          {onAction ? (
            <Pressable onPress={() => { tap(); onAction(); }} hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }} accessibilityRole="button" accessibilityLabel={`${action || 'See all'}: ${title}`} style={({ pressed }) => [styles.seeAll, pressed && { opacity: 0.6 }]}>
              <T v="smallStrong" tone="primary">{action || 'See all'}</T>
              <Ionicons name="chevron-forward" size={14} color={colors.primary} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={flush ? null : styles.sectionBody}>{children}</View>
    </Card>
  );
}

/** One line of real data. Always at least 52px tall; opens what it describes. */
export function Row({ title, sub, icon, tone, dotTone, avatar, value, valueTone, valueSub, tags, right, onPress, onLongPress, selected, busy, done, first, lines = 1, label }) {
  const { colors, alpha } = useUIKit();
  const c = useTone()(tone || 'primary');
  const dot = useTone()(dotTone);
  const body = (
    <>
      {selected !== undefined ? <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={22} color={selected ? colors.primary : colors.textMuted} /> : null}
      {icon ? <View style={[styles.rowIcon, { backgroundColor: alpha(c, 0.12) }]}><Ionicons name={icon} size={16} color={c} /></View> : null}
      {avatar ? <Avatar name={avatar} /> : null}
      {dotTone ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      <View style={styles.rowMain}>
        <T v="bodyStrong" lines={lines} style={[styles.rowTitle, done && styles.done]} tone={done ? 'faint' : undefined}>{title || 'Untitled'}</T>
        {sub ? <T v="small" tone="muted" lines={lines > 1 ? 2 : 1}>{sub}</T> : null}
        {tags?.some(Boolean) ? <View style={styles.tags}>{tags.filter(Boolean).map((t) => <Tag key={t.label} {...t} />)}</View> : null}
      </View>
      {(value !== undefined && value !== null) || valueSub ? (
        <View style={styles.rowValue}>
          {value !== undefined && value !== null ? <T v="mono" tone={valueTone || 'text'} lines={1}>{value}</T> : null}
          {valueSub ? <T v="caption" tone="faint" lines={1}>{valueSub}</T> : null}
        </View>
      ) : null}
      {busy ? <ActivityIndicator size="small" color={colors.primary} /> : right}
      {onPress && !right && !busy && selected === undefined ? <Ionicons name="chevron-forward" size={15} color={colors.textMuted} /> : null}
    </>
  );
  const border = first ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: alpha(colors.text, 0.09) };
  if (!onPress) return <View style={[styles.row, border]}>{body}</View>;
  return (
    <Pressable onPress={() => { tap(); onPress(); }} onLongPress={onLongPress} disabled={busy} accessibilityRole={selected !== undefined ? 'checkbox' : 'button'}
      accessibilityState={selected !== undefined ? { checked: selected } : { busy }} accessibilityLabel={label || [title, sub, value].filter(Boolean).join(', ')}
      style={({ pressed }) => [styles.row, border, pressed && { backgroundColor: alpha(colors.primary, 0.07) }, busy && { opacity: 0.6 }]}>
      {body}
    </Pressable>
  );
}

export function Avatar({ name, size = 34 }) {
  const { colors, type, alpha } = useUIKit();
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.14), borderWidth: StyleSheet.hairlineWidth, borderColor: alpha(colors.primary, 0.35) }}>
      <Text style={[size > 40 ? type.h3 : type.caption, { color: colors.primary }]}>{initials(name)}</Text>
    </View>
  );
}

/** Label / value pairs; empty values are left out rather than shown as blanks. */
export function Facts({ items }) {
  const { colors, alpha } = useUIKit();
  const shown = items.filter((i) => i && i.value !== undefined && i.value !== null && i.value !== '');
  if (!shown.length) return null;
  return (
    <View style={[styles.facts, { backgroundColor: alpha(colors.text, 0.04) }]}>
      {shown.map((i, n) => {
        const inner = (
          <>
            <T v="small" tone="muted">{i.label}</T>
            <T v={i.mono ? 'mono' : 'smallStrong'} tone={i.onPress ? 'primary' : i.tone || 'text'} style={styles.factValue} selectable={!i.onPress}>{String(i.value)}</T>
            {i.onPress ? <Ionicons name="chevron-forward" size={14} color={colors.primary} /> : null}
          </>
        );
        const border = n ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: alpha(colors.text, 0.08) } : null;
        return i.onPress
          ? <Pressable key={i.label} onPress={i.onPress} accessibilityRole="button" accessibilityLabel={`${i.label}: ${i.value}. Open`} style={({ pressed }) => [styles.fact, border, pressed && { opacity: 0.6 }]}>{inner}</Pressable>
          : <View key={i.label} style={[styles.fact, border]}>{inner}</View>;
      })}
    </View>
  );
}

/** Number tile: opens the list it counts. `trend` draws beside it, `change` is vs the last period.
 *  `mini` is the four-in-a-row size: number and name, the rest is read out. */
export function Kpi({ label, value, sub, tone = 'text', change, goodUp = true, trend, onPress, loading, mini }) {
  const up = change > 0;
  const changeTone = !change ? 'muted' : up === goodUp ? 'ok' : 'danger';
  const number = loading ? <Skeleton height={mini ? 20 : 24} width="60%" /> : <T v="metricSmall" tone={tone} lines={1} adjustsFontSizeToFit minimumFontScale={0.6} style={mini ? styles.miniValue : styles.kpiValue}>{value}</T>;
  return (
    <Card padded={false} tint="neutral" onPress={onPress ? () => { tap(); onPress(); } : undefined} accessibilityLabel={`${label}: ${loading ? 'loading' : value}${sub ? `, ${sub}` : ''}`} style={styles.kpi}>
      {mini ? (
        <View style={styles.mini}>{number}<T v="caption" tone="muted" lines={1}>{label}</T></View>
      ) : (
        <View style={styles.kpiBody}>
          <T v="caption" tone="muted" lines={1}>{label}</T>
          <View style={styles.kpiMid}><View style={{ flexShrink: 0, maxWidth: '100%' }}>{number}</View>{trend && !loading ? <View style={styles.kpiTrend} pointerEvents="none">{trend}</View> : null}</View>
          <View style={styles.kpiFoot}>
            {Number.isFinite(change) && !loading ? <T v="caption" tone={changeTone} lines={1} style={{ flexShrink: 0 }}>{change === 0 ? '0%' : `${up ? '▲' : '▼'} ${Math.abs(change * 100).toFixed(0)}%`}</T> : null}
            {sub ? <T v="caption" tone="faint" lines={1} style={{ flexShrink: 1 }}>{sub}</T> : null}
          </View>
        </View>
      )}
    </Card>
  );
}
export function KpiGrid({ children, min = 150, max = 4 }) {
  const { width } = useWindowDimensions();
  const cells = React.Children.toArray(children).filter(Boolean);
  const cols = Math.max(2, Math.min(cells.length, max, Math.floor((width - SPACE.lg) / min)));
  const rows = [];
  for (let i = 0; i < cells.length; i += cols) rows.push(cells.slice(i, i + cols));
  return <View style={styles.grid}>{rows.map((r, i) => <View key={i} style={styles.gridRow}>{Array.from({ length: cols }, (_, k) => <View key={k} style={styles.gridCell}>{r[k]}</View>)}</View>)}</View>;
}

/** Two columns in landscape, one in portrait. */
export function Columns({ children }) {
  const wide = useWide();
  const cells = React.Children.toArray(children).filter(Boolean);
  if (!wide) return <View style={{ gap: SPACE.md }}>{cells}</View>;
  return <View style={styles.columns}>{[0, 1].map((c) => <View key={c} style={styles.column}>{cells.filter((_, i) => i % 2 === c)}</View>)}</View>;
}

export function Empty({ text, hint, icon = 'checkmark-done-outline', action, onAction }) {
  const { colors } = useUIKit();
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={20} color={colors.textMuted} />
      <View style={{ flex: 1 }}><T v="smallStrong">{text}</T>{hint ? <T v="small" tone="muted">{hint}</T> : null}</View>
      {onAction ? <Button title={action} size="sm" variant="secondary" onPress={onAction} accessibilityLabel={action} /> : null}
    </View>
  );
}

export function ErrorBar({ text, onRetry, stale }) {
  const { colors, alpha } = useUIKit();
  if (!text) return null;
  return (
    <View accessibilityRole="alert" style={[styles.error, { backgroundColor: alpha(colors.error, 0.12), borderColor: alpha(colors.error, 0.35) }]}>
      <Ionicons name="cloud-offline-outline" size={17} color={colors.error} />
      <T v="small" style={{ flex: 1 }}>{text}{stale ? ' Showing the last data that loaded.' : ''}</T>
      {onRetry ? <Button title="Retry" size="sm" variant="secondary" onPress={onRetry} accessibilityLabel="Try again" /> : null}
    </View>
  );
}

export function Loading({ rows = 4 }) {
  return <View style={{ gap: SPACE.sm }} accessibilityLabel="Loading">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} height={52} />)}</View>;
}

/** Date row that opens the calendar in place (a second sheet over a sheet breaks on iOS).
 *  A picked day is kept at once, so saving the form without pressing Done does not lose it;
 *  `instant={false}` waits for Done, for panes where choosing a date is itself the save. */
export function DateRow({ label, value, onChange, empty = 'No date', clearable = true, instant = true }) {
  const { colors } = useUIKit();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <T v="label" tone="muted">{label}</T>
      {open ? null : <View style={{ flexDirection: 'row', gap: SPACE.sm }}>
        <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`${label}: ${value ? formatWhen(value) : empty}. Change`} accessibilityState={{ expanded: open }}
          style={[styles.dateRow, { borderColor: colors.border, backgroundColor: colors.inputBg }]}>
          <Ionicons name="calendar-outline" size={16} color={value ? colors.primary : colors.textMuted} />
          <T v="body" tone={value ? 'text' : 'faint'} lines={1} style={{ flex: 1 }}>{value ? formatWhen(value) : empty}</T>
          {value ? <T v="caption" tone="muted">{relativeHint(value)}</T> : null}
        </Pressable>
        {value && clearable ? <BarIcon icon="close" label={`Clear ${label.toLowerCase()}`} onPress={() => onChange('')} /> : null}
      </View>}
      {open ? <DatePickerPanel date={value || null} allowTime={false} onPick={instant ? (d) => { if (d || clearable) onChange(d || ''); } : undefined} onCancel={instant ? undefined : () => setOpen(false)} onDone={(v) => { if (v?.date || clearable) onChange(v?.date || ''); setOpen(false); }} /> : null}
    </View>
  );
}

/** Searchable pick list for long option sets (projects, agents), in place. */
export function Picker({ label, options, value, onChange, placeholder = 'Choose' }) {
  const { colors, alpha } = useUIKit();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const current = options.find((o) => o.key === value);
  if (options.length <= 5) return <Choices label={label} options={options} value={value} onChange={onChange} />;
  const shown = options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase())).slice(0, 40);
  return (
    <View style={{ gap: 6 }}>
      {label ? <T v="label" tone="muted">{label}</T> : null}
      <Pressable onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityLabel={`${label || 'Choice'}: ${current?.label || placeholder}. Change`} accessibilityState={{ expanded: open }}
        style={[styles.dateRow, { borderColor: open ? alpha(colors.primary, 0.5) : colors.border, backgroundColor: colors.inputBg }]}>
        <T v="body" tone={current ? 'text' : 'faint'} lines={1} style={{ flex: 1 }}>{current?.label || placeholder}</T>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
      </Pressable>
      {open ? (
        <View style={[styles.pickList, { borderColor: colors.border }]}>
          <SearchBar value={q} onChange={setQ} placeholder="Search" style={{ marginHorizontal: SPACE.sm, marginTop: SPACE.sm }} />
          <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {shown.map((o) => <Row key={o.key} title={o.label} selected={o.key === value} onPress={() => { onChange(o.key); setOpen(false); }} />)}
            {!shown.length ? <T v="small" tone="muted" style={{ padding: SPACE.md }}>No match</T> : null}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}

export function Check({ label, hint, value, onChange }) {
  const { colors } = useUIKit();
  return (
    <Pressable onPress={() => { tap(); onChange(!value); }} accessibilityRole="checkbox" accessibilityState={{ checked: Boolean(value) }} accessibilityLabel={label} style={styles.check}>
      <Ionicons name={value ? 'checkbox' : 'square-outline'} size={22} color={value ? colors.primary : colors.textMuted} />
      <View style={{ flex: 1 }}><T v="body">{label}</T>{hint ? <T v="small" tone="muted">{hint}</T> : null}</View>
    </Pressable>
  );
}

/** Actions inside a sheet: icon + word, the important one filled. Six or more become
 *  a four-across grid of tiles, so a record's actions take two or three even rows. */
export function Actions({ items: all }) {
  const { colors, type, alpha } = useUIKit();
  const items = all.filter(Boolean);
  if (items.length >= 6) {
    return (
      <View style={{ gap: 6 }}>
        {Array.from({ length: Math.ceil(items.length / 4) }, (_, r) => (
          <View key={r} style={{ flexDirection: 'row', gap: 6 }}>
            {Array.from({ length: 4 }, (_x, c) => {
              const a = items[r * 4 + c];
              if (!a) return <View key={c} style={[styles.tile, { borderColor: 'transparent' }]} />;
              const fg = a.primary ? colors.onPrimary : a.danger ? colors.error : a.on ? colors.primaryOnTint : colors.text;
              return (
                <Pressable key={a.label} disabled={a.disabled || a.busy} onPress={() => { tap(); a.onPress(); }} accessibilityRole="button" accessibilityLabel={a.label} accessibilityState={{ disabled: Boolean(a.disabled), expanded: a.on, busy: Boolean(a.busy) }}
                  style={({ pressed }) => [styles.tile, { backgroundColor: a.primary ? colors.primary : a.on ? alpha(colors.primary, 0.16) : alpha(colors.text, 0.06), borderColor: a.on ? alpha(colors.primary, 0.5) : 'transparent' }, pressed && styles.pressed, a.disabled && { opacity: 0.4 }]}>
                  {a.busy ? <ActivityIndicator size="small" color={fg} /> : <Ionicons name={a.icon || 'ellipse-outline'} size={18} color={a.primary || a.danger ? fg : colors.primary} />}
                  <Text style={[type.caption, { color: fg, textAlign: 'center' }]} numberOfLines={2}>{a.short || a.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    );
  }
  return (
    <View style={styles.wrap}>
      {items.map((a) => {
        const fg = a.primary ? colors.onPrimary : a.danger ? colors.error : a.on ? colors.primaryOnTint : colors.text;
        return (
          <Pressable key={a.label} disabled={a.disabled || a.busy} onPress={() => { tap(); a.onPress(); }} accessibilityRole="button" accessibilityLabel={a.label} accessibilityState={{ disabled: Boolean(a.disabled), expanded: a.on, busy: Boolean(a.busy) }}
            style={({ pressed }) => [styles.action, { backgroundColor: a.primary ? colors.primary : a.on ? alpha(colors.primary, 0.16) : alpha(colors.text, 0.06), borderColor: a.on ? alpha(colors.primary, 0.5) : 'transparent' }, pressed && styles.pressed, a.disabled && { opacity: 0.4 }]}>
            {a.busy ? <ActivityIndicator size="small" color={fg} /> : a.icon ? <Ionicons name={a.icon} size={15} color={fg} /> : null}
            <Text style={[type.smallStrong, { color: fg }]}>{a.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Inline form opened by an action. */
export function Pane({ title, children }) {
  const { colors, alpha } = useUIKit();
  return (
    <View style={[styles.pane, { borderColor: alpha(colors.primary, 0.3), backgroundColor: alpha(colors.primary, 0.05) }]}>
      {title ? <T v="h3">{title}</T> : null}
      {children}
    </View>
  );
}

export function Toast({ toast, onDismiss, bottom = 0 }) {
  const { colors } = useUIKit();
  const reduce = useReducedMotion();
  const y = useRef(new Animated.Value(reduce ? 0 : 30)).current;
  useEffect(() => {
    if (!toast) return undefined;
    if (!reduce) { y.setValue(30); Animated.timing(y, { toValue: 0, duration: 220, useNativeDriver: true }).start(); }
    const timer = setTimeout(onDismiss, toast.undo ? 7000 : toast.tone === 'err' ? 7000 : 3500);
    return () => clearTimeout(timer);
  }, [toast?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!toast) return null;
  const err = toast.tone === 'err';
  return (
    <Animated.View pointerEvents="box-none" style={[styles.toastWrap, { bottom, transform: [{ translateY: y }] }]}>
      <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.toast, { backgroundColor: colors.glassSheet, borderColor: err ? colors.error : colors.primary }]}>
        <Ionicons name={err ? 'alert-circle' : 'checkmark-circle'} size={18} color={err ? colors.error : colors.success} />
        <T v="small" style={{ flex: 1 }}>{toast.msg}</T>
        {toast.undo ? <Button title="Undo" size="sm" variant="ghost" onPress={() => { onDismiss(); toast.undo(); }} accessibilityLabel="Undo" /> : null}
        <Pressable onPress={onDismiss} hitSlop={12} accessibilityRole="button" accessibilityLabel="Dismiss"><Ionicons name="close" size={16} color={colors.textMuted} /></Pressable>
      </View>
    </Animated.View>
  );
}

const styles = themedStyles(() => ({
  tnum: { fontVariant: ['tabular-nums'] },
  pressed: { opacity: 0.65, transform: [{ scale: 0.97 }] },
  icon: { width: HIT.min, height: HIT.min, alignItems: 'center', justifyContent: 'center' },
  iconFace: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: 2, right: 0, minWidth: 18, height: 18, borderRadius: 9, borderWidth: 1.5, paddingHorizontal: 3, alignItems: 'center', justifyContent: 'center' },
  badgeText: { lineHeight: 14 },
  strip: { flexGrow: 0, flexShrink: 0 },
  tabsPad: { paddingHorizontal: SPACE.md, paddingVertical: 5 },
  track: { flexDirection: 'row', height: 36, borderRadius: 18, padding: 2 },
  trackItem: { flexDirection: 'row', gap: 4, paddingHorizontal: 10, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  trackSmall: { paddingHorizontal: 12 },
  stats: { gap: SPACE.sm, paddingVertical: 4, paddingHorizontal: SPACE.md },
  stat: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, borderRadius: 18, borderWidth: 1, paddingHorizontal: SPACE.md },
  search: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, height: 44, paddingHorizontal: SPACE.md, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth },
  searchInput: { flex: 1, minWidth: 0, paddingVertical: 0, height: 42, outlineStyle: 'none' },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 7, paddingHorizontal: 7, paddingVertical: 2, maxWidth: 190 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 4 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, borderRadius: 18, borderWidth: 1, paddingHorizontal: 13, paddingVertical: 6, maxWidth: '100%' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  section: { overflow: 'hidden' },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, minHeight: 44, paddingHorizontal: SPACE.md, paddingTop: 2 },
  seeAll: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 32 },
  sectionBody: { paddingHorizontal: SPACE.md, paddingBottom: SPACE.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingVertical: 8, paddingHorizontal: SPACE.md },
  rowIcon: { width: 32, height: 32, borderRadius: RADIUS.sm, alignItems: 'center', justifyContent: 'center' },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 14, lineHeight: 19 },
  done: { textDecorationLine: 'line-through' },
  rowValue: { alignItems: 'flex-end', maxWidth: '42%' },
  facts: { borderRadius: RADIUS.md, paddingHorizontal: SPACE.md },
  fact: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, minHeight: 42, paddingVertical: 8 },
  factValue: { flex: 1, textAlign: 'right' },
  grid: { gap: SPACE.sm },
  gridRow: { flexDirection: 'row', gap: SPACE.sm },
  gridCell: { flex: 1, minWidth: 0 },
  kpi: { minWidth: 0 },
  kpiBody: { paddingHorizontal: SPACE.md, paddingVertical: 9, gap: 1, minHeight: 78 },
  kpiMid: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  kpiValue: { fontSize: 20, lineHeight: 26 },
  kpiFoot: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 16 },
  kpiTrend: { flex: 1, minWidth: 0, opacity: 0.8 },
  mini: { minHeight: 60, paddingHorizontal: 10, paddingVertical: 8, justifyContent: 'center' },
  miniValue: { fontSize: 17, lineHeight: 24 },
  columns: { flexDirection: 'row', gap: SPACE.md, alignItems: 'flex-start' },
  column: { flex: 1, minWidth: 0, gap: SPACE.md },
  empty: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, paddingHorizontal: SPACE.md, paddingVertical: SPACE.md },
  error: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, borderWidth: 1, borderRadius: RADIUS.md, paddingLeft: SPACE.md, paddingRight: 4, minHeight: 46, paddingVertical: 4 },
  dateRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, minHeight: 46, borderWidth: 1, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md },
  pickList: { borderWidth: 1, borderRadius: RADIUS.md, overflow: 'hidden' },
  check: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, minHeight: 46 },
  action: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 44, borderRadius: 14, borderWidth: 1, paddingHorizontal: 13 },
  tile: { flex: 1, minWidth: 0, minHeight: 58, alignItems: 'center', justifyContent: 'center', gap: 4, borderRadius: 14, borderWidth: 1, paddingHorizontal: 4, paddingVertical: 7 },
  pane: { borderWidth: 1, borderRadius: RADIUS.lg, padding: SPACE.md, gap: SPACE.md },
  toastWrap: { position: 'absolute', left: SPACE.md, right: SPACE.md, alignItems: 'center' },
  toast: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, borderWidth: 1, borderRadius: RADIUS.lg, paddingHorizontal: SPACE.md, paddingVertical: 8, minHeight: 48, width: '100%', maxWidth: 520 },
}));
