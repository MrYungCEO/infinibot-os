/**
 * Tasks / Projects controls: one slim bar for what used to be up to five rows
 * (page switch, filters, sub-project switch, view switch, search). Every option
 * is still here: the common ones on the bar, the rest one tap away in the
 * options sheet. Anything that narrows the list shows as a removable chip, so
 * a hidden filter can never make work look missing.
 */
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Switch } from '../../ui-kit/Switch';
import { Ionicons } from '@expo/vector-icons';

import { BottomSheet, Button, Chip, HIT, RADIUS, SPACE, SectionTitle, SegmentedControl, useUIKit } from '../../ui-kit';
import { tap } from '../../utils/haptics';
import { themedStyles } from '../../theme/themed-styles';

const PAGES = [{ key: 'tasks', label: 'Tasks' }, { key: 'projects', label: 'Projects' }];
export const VIEWS = [
  { key: 'board', label: 'Board', icon: 'albums-outline' },
  { key: 'gallery', label: 'Gallery', icon: 'grid-outline' },
  { key: 'list', label: 'List', icon: 'list-outline' },
];

/** Options that differ from their default, as removable chips. */
export function activeOptions(groups = [], toggles = []) {
  return [
    ...groups.filter((g) => g.counts !== false && g.value !== g.defaultValue).map((g) => ({
      key: g.key,
      label: g.options.find((o) => o.key === g.value)?.label || String(g.value),
      clear: () => g.onChange(g.defaultValue),
    })),
    ...toggles.filter((t) => t.value).map((t) => ({ key: t.key, label: t.label, clear: () => t.onChange(false) })),
  ];
}

function BarIcon({ icon, label, onPress, on, badge, primary }) {
  const { colors, type, alpha } = useUIKit();
  return (
    <Pressable
      onPress={() => { tap(); onPress(); }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: Boolean(on) }}
      style={({ pressed }) => [styles.icon, pressed && { opacity: 0.6, transform: [{ scale: 0.94 }] }]}
    >
      <View style={[styles.iconFace, primary ? { backgroundColor: colors.primary } : on ? { backgroundColor: alpha(colors.primary, 0.16) } : null]}>
        <Ionicons name={icon} size={primary ? 21 : 19} color={primary ? colors.background : on ? colors.primary : colors.textSecondary} />
      </View>
      {badge ? (
        <View style={[styles.badge, { backgroundColor: colors.primary, borderColor: colors.background }]}>
          <Text style={[type.caption, styles.badgeText, { color: colors.background }]}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function PageSwitch({ value, onChange }) {
  const { colors, type, alpha } = useUIKit();
  return (
    <View style={[styles.switch, { backgroundColor: alpha(colors.text, 0.06) }]} accessibilityRole="tablist">
      {PAGES.map((p) => {
        const on = p.key === value;
        return (
          <Pressable
            key={p.key}
            onPress={() => { if (!on) { tap(); onChange(p.key); } }}
            hitSlop={{ top: 5, bottom: 5 }}
            accessibilityRole="tab"
            accessibilityLabel={p.label}
            accessibilityState={{ selected: on }}
            style={[styles.switchItem, on && { backgroundColor: alpha(colors.primary, 0.2) }]}
          >
            <Text style={[type.smallStrong, { color: on ? colors.text : colors.textMuted }]}>{p.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * lead        node instead of the page switch (a project's back + title)
 * search      { value, onChange, placeholder }
 * view        { value, onChange } | omitted
 * groups      [{ key, title, options:[{key,label,icon?,count?,color?}], value, defaultValue, onChange, counts? }]
 * toggles     [{ key, label, hint?, value, onChange }]
 * actions     extra icons [{ key, icon, label, onPress }]
 */
export function TaskControls({ pageMode, setPageMode, lead, search, view, groups = [], toggles = [], actions = [], onAdd, addLabel = 'New' }) {
  const { colors, type, alpha } = useUIKit();
  const [sheet, setSheet] = useState(false);
  const [searching, setSearching] = useState(false);
  const active = activeOptions(groups, toggles);
  const showSearch = searching || Boolean(search?.value);
  const current = view && (VIEWS.find((v) => v.key === view.value) || VIEWS[0]);
  return (
    <View testID="task-controls">
      <View style={styles.bar}>
        {lead || <PageSwitch value={pageMode} onChange={setPageMode} />}
        <View style={styles.icons}>
          {actions.map((a) => <BarIcon key={a.key} icon={a.icon} label={a.label} onPress={a.onPress} />)}
          {search ? (
            <BarIcon icon="search" label={showSearch ? 'Close search' : 'Search'} on={showSearch} onPress={() => { if (showSearch) search.onChange(''); setSearching(!showSearch); }} />
          ) : null}
          <BarIcon icon="options-outline" label={current ? `${current.label} view, filters and sorting` : 'Filters'} on={active.length > 0} badge={active.length || null} onPress={() => setSheet(true)} />
          {onAdd ? <BarIcon icon="add" label={addLabel} primary onPress={onAdd} /> : null}
        </View>
      </View>

      {showSearch ? (
        <View style={[styles.search, { backgroundColor: alpha(colors.text, 0.06), borderColor: alpha(colors.text, 0.1) }]}>
          <Ionicons name="search" size={15} color={colors.textMuted} />
          <TextInput
            value={search.value}
            onChangeText={search.onChange}
            autoFocus={searching}
            placeholder={search.placeholder}
            placeholderTextColor={colors.textMuted}
            returnKeyType="search"
            accessibilityLabel={search.placeholder}
            style={[type.body, styles.searchInput, { color: colors.text }]}
          />
          {search.value ? (
            <Pressable onPress={() => search.onChange('')} hitSlop={14} accessibilityRole="button" accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={17} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {active.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.activeRow}>
          {active.map((a) => (
            <Pressable
              key={a.key}
              onPress={a.clear}
              hitSlop={{ top: 8, bottom: 8 }}
              accessibilityRole="button"
              accessibilityLabel={`Remove filter: ${a.label}`}
              style={[styles.activeChip, { backgroundColor: alpha(colors.primary, 0.14) }]}
            >
              <Text style={[type.caption, { color: colors.text }]}>{a.label}</Text>
              <Ionicons name="close" size={13} color={colors.primary} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <BottomSheet visible={sheet} onClose={() => setSheet(false)} title="View and filters">
        {view ? (
          <>
            <SectionTitle title="Layout" />
            <SegmentedControl options={VIEWS} value={view.value} onChange={view.onChange} />
          </>
        ) : null}
        {groups.map((g) => (
          <View key={g.key}>
            <SectionTitle title={g.title} />
            <View style={styles.wrap}>
              {g.options.map((o) => (
                <Chip key={o.key} label={o.label} icon={o.icon} color={o.color} count={o.count} selected={g.value === o.key} onPress={() => g.onChange(o.key)} />
              ))}
            </View>
          </View>
        ))}
        {toggles.map((t) => (
          <Pressable key={t.key} onPress={() => t.onChange(!t.value)} accessible={false} style={[styles.toggle, { borderTopColor: colors.borderSubtle }]}>
            <View style={{ flex: 1 }}>
              <Text style={[type.bodyStrong, { color: colors.text }]}>{t.label}</Text>
              {t.hint ? <Text style={[type.small, { color: colors.textMuted }]}>{t.hint}</Text> : null}
            </View>
            <Switch
              value={Boolean(t.value)}
              onValueChange={t.onChange}
              accessibilityLabel={t.label}
              trackColor={{ false: alpha(colors.text, 0.16), true: alpha(colors.primary, 0.5) }}
              thumbColor={t.value ? colors.primary : colors.textMuted}
            />
          </Pressable>
        ))}
        <View style={styles.foot}>
          {active.length ? <Button title="Clear all" variant="ghost" onPress={() => active.forEach((a) => a.clear())} /> : null}
          <Button title="Done" onPress={() => setSheet(false)} style={{ flex: 1 }} />
        </View>
      </BottomSheet>
    </View>
  );
}

/** Project title with back, used as `lead` while one project is open. */
export function ProjectLead({ name, meta, onBack }) {
  const { colors, type } = useUIKit();
  return (
    <View style={styles.lead}>
      <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="All projects" style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }]}>
        <Ionicons name="chevron-back" size={24} color={colors.primary} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[type.h3, { color: colors.text }]} numberOfLines={1} accessibilityRole="header">{name}</Text>
        {meta ? <Text style={[type.caption, { color: colors.textMuted }]} numberOfLines={1}>{meta}</Text> : null}
      </View>
    </View>
  );
}

/** Project counts that double as the status filter. */
export function StatFilter({ options, value, onChange }) {
  const { colors, type, alpha } = useUIKit();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.stats} accessibilityRole="tablist">
      {options.map((o) => {
        const on = o.key === value;
        const tone = o.color || colors.primary;
        return (
          <Pressable
            key={o.key}
            onPress={() => { tap(); onChange(o.key); }}
            hitSlop={{ top: 4, bottom: 4 }}
            accessibilityRole="tab"
            accessibilityLabel={`${o.label}, ${o.count}`}
            accessibilityState={{ selected: on }}
            style={[styles.stat, { backgroundColor: on ? alpha(tone, 0.16) : alpha(colors.text, 0.05), borderColor: on ? alpha(tone, 0.45) : 'transparent' }]}
          >
            <Text style={[type.smallStrong, { color: tone, fontVariant: ['tabular-nums'] }]}>{o.count}</Text>
            <Text style={[type.small, { color: on ? colors.text : colors.textSecondary }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = themedStyles(() => ({
  strip: { flexGrow: 0, flexShrink: 0 },
  bar: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingLeft: SPACE.md, paddingRight: SPACE.xs, gap: SPACE.xs },
  icons: { flexDirection: 'row', alignItems: 'center', marginLeft: 'auto' },
  icon: { width: HIT.min - 2, height: HIT.min, alignItems: 'center', justifyContent: 'center' },
  iconFace: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: 3, right: 1, minWidth: 16, height: 16, borderRadius: 8, borderWidth: 1.5, paddingHorizontal: 3, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontSize: 10, lineHeight: 12 },
  switch: { flexDirection: 'row', height: 34, borderRadius: 17, padding: 2 },
  switchItem: { paddingHorizontal: SPACE.md, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  search: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, height: 40, marginHorizontal: SPACE.md, marginBottom: SPACE.sm, paddingHorizontal: SPACE.md, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth },
  searchInput: { flex: 1, paddingVertical: 0, height: 40, outlineStyle: 'none' },
  activeRow: { paddingHorizontal: SPACE.md, paddingBottom: SPACE.sm, gap: SPACE.sm },
  activeChip: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 28, borderRadius: 14, paddingHorizontal: 10 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, minHeight: 56, marginTop: SPACE.md, borderTopWidth: StyleSheet.hairlineWidth },
  foot: { flexDirection: 'row', gap: SPACE.sm, marginTop: SPACE.md },
  lead: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', marginLeft: -SPACE.sm },
  back: { width: 36, height: HIT.min, borderRadius: RADIUS.md, alignItems: 'center', justifyContent: 'center' },
  stats: { paddingHorizontal: SPACE.md, paddingBottom: SPACE.sm, gap: SPACE.sm },
  stat: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, borderRadius: 18, borderWidth: 1, paddingHorizontal: SPACE.md },
}));
