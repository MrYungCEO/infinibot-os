/** Small building blocks shared by the Agents tab, the agent page and Issues. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, FlatList, Image, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { Button, Field, IconButton, RADIUS, SPACE, useReducedMotion, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import { Modal } from '../../lib/layout/use-layout';
import { AuthImage } from '../../components/mesh/ReviewSheets';
import { BACKEND_LABEL, RUN_STATE_LABEL, fmtAgo, fmtDuration, monogram, runTime, runTone } from '../../lib/agents/web-agents.generated';
import { themedStyles } from '../../theme/themed-styles';

export function stateColor(state, colors) {
  if (state === 'working') return colors.success;
  if (state === 'blocked') return colors.warning;
  if (state === 'error') return colors.error;
  return colors.textMuted;
}

export function toneColorOf(tone, colors) {
  return { ok: colors.success, warn: colors.warning, bad: colors.error, live: colors.info || colors.primary }[tone] || colors.textMuted;
}

/** A dot that breathes while the agent works. */
export function StateDot({ state, size = 8 }) {
  const { colors } = useUIKit();
  const still = useReducedMotion();
  const [pulse] = useState(() => new Animated.Value(1));
  const live = state === 'working' && !still;
  useEffect(() => {
    if (!live) { pulse.setValue(1); return undefined; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.35, duration: 900, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: 900, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [live, pulse]);
  return <Animated.View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: stateColor(state, colors), opacity: pulse }} />;
}

export function AgentAvatar({ name, entry, size = 44, state, ring = true }) {
  const { colors } = useUIKit();
  const border = ring && state ? (state === 'working' || state === 'blocked' || state === 'error' ? stateColor(state, colors) : colors.border) : colors.border;
  const inner = { width: size - 4, height: size - 4, borderRadius: (size - 4) / 2 };
  const url = entry?.avatarUrl;
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, borderColor: border, backgroundColor: colors.glassPanel }]}>
      <Text allowFontScaling={false} style={{ color: colors.text, fontSize: Math.max(12, size * 0.34), fontWeight: '700', letterSpacing: 0.5 }}>{monogram(name || '?')}</Text>
      {url ? (
        <View style={styles.avatarImg}>
          {entry.avatarViaGateway ? <AuthImage uri={url} style={inner} /> : <Image source={{ uri: url }} style={inner} />}
        </View>
      ) : null}
    </View>
  );
}

/**
 * The one tab bar of the Agents pages: a slim underlined row that keeps the
 * open tab in view. `links` are pages that open elsewhere, after a divider.
 */
export function LineTabs({ tabs, active, onSelect, links = [], onLink, height = 40, testID, tabTestID }) {
  const { colors, type } = useUIKit();
  const scroller = useRef(null);
  const spots = useRef({});
  const reveal = useCallback(() => {
    const x = spots.current[active];
    if (x != null) scroller.current?.scrollTo({ x: Math.max(0, x - 72), animated: true });
  }, [active]);
  useEffect(() => { reveal(); }, [reveal, height]);
  const press = ({ pressed }) => [styles.lineTab, { height }, pressed && { opacity: 0.55 }];
  return (
    <ScrollView ref={scroller} horizontal showsHorizontalScrollIndicator={false} style={styles.lineScroll} contentContainerStyle={styles.lineTabs} accessibilityRole="tablist" testID={testID}>
      {tabs.map((t) => {
        const on = t.key === active;
        return (
          <Pressable
            key={t.key}
            onPress={() => onSelect(t.key)}
            onLayout={(e) => { spots.current[t.key] = e.nativeEvent.layout.x; if (on) reveal(); }}
            testID={tabTestID ? `${tabTestID}-${t.key}` : undefined}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={t.label}
            hitSlop={{ top: 2, bottom: 2 }}
            style={press}
          >
            {t.icon ? <Ionicons name={on ? t.icon.replace('-outline', '') : t.icon} size={16} color={on ? colors.primary : colors.textMuted} /> : null}
            <Text style={[type.smallStrong, { color: on ? colors.text : colors.textSecondary }]}>{t.label}</Text>
            {on ? <View style={[styles.lineMark, { backgroundColor: colors.primary }]} /> : null}
          </Pressable>
        );
      })}
      {links.length ? <View style={[styles.lineSplit, { backgroundColor: withAlpha(colors.text, 0.14) }]} /> : null}
      {links.map((p) => (
        <Pressable key={p.key} onPress={() => onLink(p)} testID={`hub-web-${p.key}`} accessibilityRole="link" accessibilityLabel={`${p.label}, opens in the browser`} style={press}>
          <Text style={[type.smallStrong, { color: colors.textMuted }]}>{p.label}</Text>
          <Ionicons name="open-outline" size={13} color={colors.textMuted} />
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** Quick actions as one row of equal tiles: icon over a word. */
export function ActionTiles({ items, style }) {
  const { colors, type } = useUIKit();
  return (
    <View style={[styles.actTiles, style]}>
      {items.filter(Boolean).map((a) => {
        const c = a.tone === 'danger' ? colors.error : a.tone === 'primary' ? colors.primary : colors.text;
        return (
          <Pressable
            key={a.label}
            onPress={a.onPress}
            disabled={a.disabled || a.busy}
            testID={a.testID}
            accessibilityRole="button"
            accessibilityLabel={a.a11y || a.label}
            accessibilityState={{ disabled: !!a.disabled, selected: !!a.on }}
            style={({ pressed }) => [
              styles.actTile,
              { borderColor: a.on || a.tone === 'primary' ? withAlpha(colors.primary, 0.5) : colors.border, backgroundColor: a.on || a.tone === 'primary' ? withAlpha(colors.primary, 0.14) : withAlpha(colors.text, 0.045) },
              a.disabled && { opacity: 0.38 },
              pressed && { opacity: 0.6, transform: [{ scale: 0.97 }] },
            ]}
          >
            {a.busy ? <ActivityIndicator size="small" color={c} /> : <Ionicons name={a.icon} size={19} color={c} />}
            <Text allowFontScaling={false} style={[type.caption, { color: a.tone === 'danger' ? colors.error : colors.textSecondary }]} numberOfLines={1}>{a.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Section({ title, note, right, children, style }) {
  const { colors, type } = useUIKit();
  return (
    <View style={[styles.section, style]}>
      {title ? (
        <View style={styles.sectionHead}>
          <Text style={[type.bodyStrong, { color: colors.text }]} accessibilityRole="header">{title}</Text>
          {note ? <Text style={[type.small, styles.flex, { color: colors.textMuted }]} numberOfLines={1}>{note}</Text> : <View style={styles.flex} />}
          {right}
        </View>
      ) : null}
      {children}
    </View>
  );
}

export function Panel({ children, style }) {
  const { colors } = useUIKit();
  return <View style={[styles.panel, { backgroundColor: colors.glassPanel, borderColor: colors.border }, style]}>{children}</View>;
}

export function Muted({ children, style, lines }) {
  const { colors, type } = useUIKit();
  return <Text style={[type.small, { color: colors.textMuted }, style]} numberOfLines={lines}>{children}</Text>;
}

export function LinkButton({ title, onPress, icon = 'chevron-forward' }) {
  const { colors, type } = useUIKit();
  return (
    <Pressable onPress={onPress} hitSlop={12} accessibilityRole="button" accessibilityLabel={title} style={({ pressed }) => [styles.link, pressed && { opacity: 0.6 }]}>
      <Text style={[type.smallStrong, { color: colors.primary }]}>{title}</Text>
      <Ionicons name={icon} size={14} color={colors.primary} />
    </Pressable>
  );
}

export function Tiles({ items }) {
  const { colors, type } = useUIKit();
  return (
    <View style={styles.tiles}>
      {items.map((t) => (
        <View key={t.label} style={[styles.tile, { backgroundColor: colors.glassPanel, borderColor: colors.border }]}>
          <Text style={[type.h2, { color: colors.text, fontVariant: ['tabular-nums'] }]} numberOfLines={1}>{t.value}</Text>
          <Text style={[type.small, { color: colors.textMuted }]} numberOfLines={2}>{t.label}</Text>
        </View>
      ))}
    </View>
  );
}

export function Tags({ items, empty, onPress }) {
  const { colors, type } = useUIKit();
  if (!items.length) return <Muted>{empty}</Muted>;
  return (
    <View style={styles.tags}>
      {items.map((it) => {
        const t = typeof it === 'string' ? { key: it, label: it } : it;
        const body = (
          <>
            {t.icon ? <Ionicons name={t.icon} size={14} color={t.muted ? colors.textMuted : colors.success} /> : null}
            <Text style={[type.small, { color: t.muted ? colors.textMuted : colors.text, flexShrink: 1 }]} numberOfLines={1}>{t.label}</Text>
            {t.note ? <Text style={[type.small, { color: colors.textMuted }]}>{t.note}</Text> : null}
          </>
        );
        const look = [styles.tag, { borderColor: colors.border, backgroundColor: withAlpha(colors.text, t.muted ? 0.02 : 0.06) }];
        return onPress ? (
          <Pressable key={t.key} onPress={() => onPress(t.key)} style={({ pressed }) => [look, styles.tagBtn, pressed && { opacity: 0.6 }]} accessibilityRole="button" accessibilityLabel={`Open ${t.label}`}>{body}</Pressable>
        ) : <View key={t.key} style={look}>{body}</View>;
      })}
    </View>
  );
}

/** Two-line row: name left, detail under it, status word on the right. */
export function InfoRow({ title, detail, status, tone, first, right }) {
  const { colors, type } = useUIKit();
  return (
    <View style={[styles.row, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}>
      <View style={styles.flex}>
        <Text style={[type.body, { color: colors.text }]} numberOfLines={1}>{title}</Text>
        {detail ? <Muted lines={2}>{detail}</Muted> : null}
      </View>
      {status ? <Text style={[type.small, { color: toneColorOf(tone, colors) }]}>{status}</Text> : null}
      {right}
    </View>
  );
}

export function RunRow({ run, now, first, onPress }) {
  const { colors, type } = useUIKit();
  const tone = runTone(run.state);
  const dur = run.startedAt && run.endedAt ? run.endedAt - run.startedAt : run.startedAt && !run.endedAt ? now - run.startedAt : null;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={`${run.label}, ${RUN_STATE_LABEL[run.state]}`}
      style={({ pressed }) => [styles.row, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }, pressed && { opacity: 0.6 }]}
    >
      <View style={styles.flex}>
        <Text style={[type.body, { color: colors.text }]} numberOfLines={1}>{run.label}</Text>
        <Muted lines={1}>
          {[run.backend ? BACKEND_LABEL[run.backend] || run.backend : null, fmtDuration(dur), fmtAgo(runTime(run) || null, now), run.source === 'history' ? 'not reviewed' : null].filter(Boolean).join(' · ')}
        </Muted>
        {run.reasons?.length && tone !== 'ok' ? <Muted lines={2} style={{ color: colors.textSecondary }}>{run.reasons[0]}</Muted> : null}
      </View>
      <Text style={[type.small, { color: toneColorOf(tone, colors) }]}>{RUN_STATE_LABEL[run.state]}</Text>
    </Pressable>
  );
}

export function Notice({ kind = 'ok', text, onClose }) {
  const { colors, type } = useUIKit();
  if (!text) return null;
  const c = kind === 'ok' ? colors.success : kind === 'warn' ? colors.warning : colors.error;
  return (
    <View style={[styles.notice, { borderColor: withAlpha(c, 0.45), backgroundColor: withAlpha(c, 0.1) }]} accessibilityRole="alert" testID={`notice-${kind}`}>
      <Ionicons name={kind === 'ok' ? 'checkmark-circle-outline' : 'alert-circle-outline'} size={18} color={c} />
      <Text style={[type.small, styles.flex, { color: colors.text }]}>{text}</Text>
      {onClose ? <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Dismiss"><Ionicons name="close" size={18} color={colors.textMuted} /></Pressable> : null}
    </View>
  );
}

export function ToggleRow({ title, detail, value, onChange, disabled, testID }) {
  const { colors, type } = useUIKit();
  return (
    <View style={styles.toggleRow}>
      <View style={styles.flex}>
        <Text style={[type.body, { color: colors.text }]}>{title}</Text>
        {detail ? <Muted>{detail}</Muted> : null}
      </View>
      <Switch
        value={!!value}
        onValueChange={onChange}
        disabled={disabled}
        accessibilityLabel={title}
        testID={testID}
        trackColor={{ true: withAlpha(colors.primary, 0.55), false: withAlpha(colors.text, 0.16) }}
        thumbColor={value ? colors.primary : '#c9c9ce'}
      />
    </View>
  );
}

/** A field that opens a picker. */
export function SelectRow({ label, value, hint, onPress, disabled, testID }) {
  const { colors, type } = useUIKit();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      style={({ pressed }) => [styles.select, { borderColor: colors.border, backgroundColor: withAlpha(colors.text, 0.04) }, (pressed || disabled) && { opacity: 0.6 }]}
    >
      <View style={styles.flex}>
        <Text style={[type.small, { color: colors.textMuted }]}>{label}</Text>
        <Text style={[type.body, { color: colors.text }]} numberOfLines={1}>{value}</Text>
        {hint ? <Muted>{hint}</Muted> : null}
      </View>
      <Ionicons name="chevron-expand" size={16} color={colors.textMuted} />
    </Pressable>
  );
}

/** Opaque dialog for pickers, forms and confirmations; fits both orientations. */
export function Dialog({ visible, title, subtitle, onClose, children, footer, full = false, testID }) {
  const { colors, type } = useUIKit();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      {visible ? <DialogBody {...{ title, subtitle, onClose, children, footer, full, testID, colors, type }} /> : null}
    </Modal>
  );
}

function DialogBody({ title, subtitle, onClose, children, footer, full, testID, colors, type }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.scrim, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12, paddingLeft: insets.left + 12, paddingRight: insets.right + 12 }]}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.dialog, full && styles.dialogFull, { backgroundColor: colors.glassSheet, borderColor: colors.border }]} testID={testID} accessibilityViewIsModal>
        <View style={styles.dialogHead}>
          <View style={styles.flex}>
            <Text style={[type.h2, { color: colors.text }]} numberOfLines={2} accessibilityRole="header">{title}</Text>
            {subtitle ? <Muted>{subtitle}</Muted> : null}
          </View>
          <IconButton icon="close" onPress={onClose} accessibilityLabel="Close" />
        </View>
        {children}
        {footer ? <View style={styles.dialogFoot}>{footer}</View> : null}
      </View>
    </View>
  );
}

export function ConfirmDialog({ ask, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { setBusy(false); setError(null); }, [ask]);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await ask.run();
      onClose();
    } catch (e) {
      setError(e?.message || String(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      visible={!!ask}
      title={ask?.title}
      onClose={busy ? () => {} : onClose}
      testID="confirm-dialog"
      footer={(
        <>
          <Button title="Cancel" variant="ghost" onPress={onClose} disabled={busy} style={styles.flex} />
          <Button title={ask?.action || 'OK'} variant={ask?.danger ? 'danger' : 'primary'} onPress={run} loading={busy} style={styles.flex} />
        </>
      )}
    >
      <View style={styles.dialogText}>
        <Muted>{ask?.body}</Muted>
        {error ? <Notice kind="err" text={error} /> : null}
      </View>
    </Dialog>
  );
}

/**
 * Pick one value, or tick several (`multi`). Options: { value, label, group? }.
 * `allowCustom` adds what was typed when nothing matches.
 */
export function PickerDialog({ visible, title, subtitle, options, value, multi = false, onPick, onClose, allowCustom = false, presets, emptyText = 'Nothing to choose from.' }) {
  const { colors, type } = useUIKit();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState([]);
  useEffect(() => {
    if (!visible) return;
    setQ('');
    setPicked(multi ? value || [] : []);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const all = useMemo(() => {
    const known = new Set(options.map((o) => o.value));
    const extra = multi ? (value || []).filter((v) => !known.has(v)).map((v) => ({ value: v, label: v, group: 'Saved' })) : [];
    return [...extra, ...options];
  }, [options, multi, value]);
  const term = q.trim().toLowerCase();
  const shown = term ? all.filter((o) => `${o.label} ${o.group || ''}`.toLowerCase().includes(term)) : all;
  const on = (v) => (multi ? picked.includes(v) : value === v);
  const tapRow = (v) => {
    if (!multi) { onPick(v); onClose(); return; }
    setPicked((p) => (p.includes(v) ? p.filter((x) => x !== v) : [...p, v]));
  };
  const custom = allowCustom && q.trim() && !all.some((o) => o.value === q.trim());
  return (
    <Dialog
      visible={visible}
      title={title}
      subtitle={subtitle}
      onClose={onClose}
      full
      testID="picker-dialog"
      footer={multi ? (
        <>
          <Button title="Clear all" variant="ghost" onPress={() => setPicked([])} disabled={!picked.length} style={styles.flex} />
          <Button title={picked.length ? `Use ${picked.length}` : 'Use default'} onPress={() => { onPick(picked); onClose(); }} style={styles.flex} />
        </>
      ) : null}
    >
      <View style={styles.pickerTop}>
        {all.length > 8 || allowCustom ? <Field value={q} onChangeText={setQ} placeholder={allowCustom ? 'Search or type a name' : 'Search'} icon="search" autoCapitalize="none" autoCorrect={false} /> : null}
        {presets ? (
          <View style={styles.tags}>
            {presets.map((p) => <Button key={p.label} title={p.label} size="sm" variant="secondary" onPress={() => setPicked(p.values)} />)}
          </View>
        ) : null}
      </View>
      <FlatList
        data={custom ? [{ value: q.trim(), label: `Use “${q.trim()}”` }, ...shown] : shown}
        keyExtractor={(o) => String(o.value)}
        style={styles.flex}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={20}
        ListEmptyComponent={<Muted style={{ padding: SPACE.lg }}>{term ? 'No matches.' : emptyText}</Muted>}
        renderItem={({ item }) => (
          <Pressable
            onPress={() => tapRow(item.value)}
            accessibilityRole={multi ? 'checkbox' : 'radio'}
            accessibilityState={{ checked: on(item.value) }}
            accessibilityLabel={item.label}
            style={({ pressed }) => [styles.option, pressed && { backgroundColor: withAlpha(colors.text, 0.06) }]}
          >
            <Ionicons name={on(item.value) ? (multi ? 'checkbox' : 'radio-button-on') : multi ? 'square-outline' : 'radio-button-off'} size={20} color={on(item.value) ? colors.primary : colors.textMuted} />
            <View style={styles.flex}>
              <Text style={[type.body, { color: colors.text }]} numberOfLines={2}>{item.label}</Text>
              {item.group ? <Muted lines={1}>{item.group}</Muted> : null}
            </View>
          </Pressable>
        )}
      />
    </Dialog>
  );
}

export const styles = themedStyles(() => ({
  flex: { flex: 1 },
  avatar: { borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarImg: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  lineScroll: { flexGrow: 0, flexShrink: 1 },
  lineTabs: { paddingHorizontal: SPACE.sm, alignItems: 'center' },
  lineTab: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 10, minWidth: 44 },
  lineMark: { position: 'absolute', left: 10, right: 10, bottom: 0, height: 2, borderRadius: 1 },
  lineSplit: { width: 1, height: 18, marginHorizontal: SPACE.sm },
  actTiles: { flexDirection: 'row', gap: 6 },
  actTile: { flex: 1, minHeight: 54, alignItems: 'center', justifyContent: 'center', gap: 3, borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, paddingHorizontal: 2 },
  section: { gap: SPACE.sm, marginTop: SPACE.lg },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, minHeight: 24 },
  panel: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.lg, paddingHorizontal: SPACE.md, paddingVertical: SPACE.xs },
  link: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 28 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
  tile: { flexGrow: 1, flexBasis: '30%', minWidth: 92, borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, padding: SPACE.md, gap: 2 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
  tag: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.sm, paddingHorizontal: 10, paddingVertical: 5 },
  tagBtn: { minHeight: 44 },
  row: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, paddingVertical: 10, minHeight: 44 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, borderWidth: 1, borderRadius: RADIUS.md, padding: SPACE.md },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, minHeight: 52, paddingVertical: SPACE.xs },
  select: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, minHeight: 56, borderWidth: 1, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', alignItems: 'center', justifyContent: 'center' },
  dialog: { width: '100%', maxWidth: 520, maxHeight: '100%', borderWidth: 1, borderRadius: RADIUS.xl, overflow: 'hidden' },
  dialogFull: { flex: 1, maxHeight: 720 },
  dialogHead: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, paddingLeft: SPACE.lg, paddingRight: SPACE.xs, paddingVertical: SPACE.xs, minHeight: 52 },
  dialogText: { paddingHorizontal: SPACE.lg, paddingBottom: SPACE.lg, gap: SPACE.md },
  dialogFoot: { flexDirection: 'row', gap: SPACE.sm, padding: SPACE.md },
  pickerTop: { paddingHorizontal: SPACE.lg, paddingBottom: SPACE.sm, gap: SPACE.sm },
  option: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, minHeight: 48, paddingHorizontal: SPACE.lg, paddingVertical: 6 },
}));
