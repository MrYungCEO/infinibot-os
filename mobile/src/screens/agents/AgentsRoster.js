/**
 * AgentsRoster — the Agents tab's list side: numbers for today, search, the
 * filters of the web page, and the roster as a constellation or as cards.
 * `compact` is the narrow column beside an open agent (landscape): cards only.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';

import { Button, Chip, EmptyState, Field, IconButton, RADIUS, SPACE, SkeletonRow, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import { useDockSpace } from '../../lib/layout/use-layout';
import { columnsFor } from '../../lib/layout/layout';
import { filterChoices, narrowRoster } from '../../lib/agents/agent-entries';
import {
  BACKEND_LABEL, STATE_LABEL, filterRoster, fmtAgo, fmtPct, fmtUsd, prettyId, summarizeGroups,
} from '../../lib/agents/web-agents.generated';
import { Constellation } from './Constellation';
import { AgentAvatar, Dialog, Muted, Notice, StateDot, stateColor } from './parts';
import { themedStyles } from '../../theme/themed-styles';

export const NO_FILTERS = { group: 'all', status: 'all', department: 'all', brain: 'all' };
const STATUSES = ['all', 'working', 'blocked', 'error', 'idle', 'disabled', 'archived'];
const statusLabel = (s) => (s === 'all' ? 'Any status' : s === 'archived' ? 'Archived' : STATE_LABEL[s]);

const AgentCard = React.memo(function AgentCard({ view, entry, now, selected, compact, onPress }) {
  const { colors, type } = useUIKit();
  const cur = view.stats.currentRun;
  const brain = view.backend ? BACKEND_LABEL[view.backend] || view.backend : view.model || 'Default model';
  return (
    <Pressable
      onPress={() => onPress(view.id)}
      testID={`agent-card-${view.id}`}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${view.name}, ${STATE_LABEL[view.state]}`}
      style={({ pressed }) => [
        styles.card,
        compact && styles.cardCompact,
        { backgroundColor: selected ? withAlpha(colors.primary, 0.1) : colors.glassPanel, borderColor: selected ? withAlpha(colors.primary, 0.6) : colors.border },
        pressed && { opacity: 0.75 },
      ]}
    >
      <View style={styles.cardTop}>
        <AgentAvatar name={view.name} entry={entry} size={compact ? 36 : 44} state={view.state} />
        <View style={styles.flex}>
          <Text style={[type.bodyStrong, { color: colors.text }]} numberOfLines={1}>{view.name}</Text>
          <View style={styles.state}>
            <StateDot state={view.state} size={7} />
            <Text style={[type.small, { color: stateColor(view.state, colors) }]}>{STATE_LABEL[view.state]}</Text>
            <Text style={[type.small, styles.flex, { color: colors.textMuted }]} numberOfLines={1}>{view.lastActiveAt ? `· ${fmtAgo(view.lastActiveAt, now)}` : ''}</Text>
          </View>
        </View>
        {view.isDefault && !compact ? <Text style={[type.caption, styles.pill, { color: colors.textSecondary, borderColor: colors.border }]}>Default</Text> : null}
      </View>
      {compact ? null : (
        <>
          <Muted lines={1} style={styles.role}>{cur ? `Now: ${cur.label}` : view.role || view.group.label}</Muted>
          <View style={styles.cardFoot}>
            <Text style={[type.caption, styles.flex, { color: colors.textSecondary }]} numberOfLines={1}>{brain}</Text>
            <Text style={[type.caption, { color: colors.textMuted }]}>{view.stats.runs7d} runs this week{view.stats.successRate === null ? '' : ` · ${fmtPct(view.stats.successRate)} verified`}</Text>
          </View>
        </>
      )}
    </Pressable>
  );
});

function Kpis({ kpis, live }) {
  const { colors, type } = useUIKit();
  const items = [
    { label: 'active', value: String(kpis.activeNow) },
    { label: 'today', a11y: 'runs today', value: String(kpis.runsToday) },
    { label: 'verified', value: fmtPct(kpis.verifiedPct) },
    { label: 'spent', a11y: 'spent today', value: fmtUsd(kpis.spendToday) },
  ];
  return (
    <View style={[styles.kpis, { borderColor: colors.border, backgroundColor: colors.glassPanel }]} testID="agents-kpis">
      {items.map((k) => (
        <View key={k.label} style={styles.kpi} accessible accessibilityLabel={`${k.value} ${k.a11y || k.label}`}>
          <Text style={[type.bodyStrong, { color: live.loadedAt ? colors.text : colors.textMuted, fontVariant: ['tabular-nums'] }]} numberOfLines={1}>{live.loadedAt || k.label === 'active' ? k.value : '…'}</Text>
          <Text style={[type.caption, { color: colors.textMuted }]} numberOfLines={1}>{k.label}</Text>
        </View>
      ))}
    </View>
  );
}

export function AgentsRoster({ data, view, onView, filters, onFilters, query, onQuery, selectedId, onSelect, compact = false, width, shortScreen = false }) {
  const { colors } = useUIKit();
  const insets = useSafeAreaInsets();
  const dock = useDockSpace();
  const bottom = dock.bottom + insets.bottom;
  const [filterOpen, setFilterOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const { views, entryById, entries, live, now } = data;

  const matches = useMemo(() => {
    const base = filterRoster(views, { group: filters.group, state: 'all', query });
    return narrowRoster(base, entryById, filters);
  }, [views, entryById, filters, query]);
  const standing = useMemo(() => views.filter((v) => (filters.status === 'archived' ? true : !entryById.get(v.id)?.archived)), [views, entryById, filters.status]);
  const groups = useMemo(() => summarizeGroups(standing), [standing]);
  const choices = useMemo(() => filterChoices(views, entries), [views, entries]);
  const active = Object.keys(NO_FILTERS).filter((k) => filters[k] !== NO_FILTERS[k]).length;
  const narrowed = active > 0 || query.trim().length > 0;
  const matchIds = useMemo(() => (narrowed ? new Set(matches.map((v) => v.id)) : null), [narrowed, matches]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([data.reload(), data.refreshLive()]);
    setRefreshing(false);
  }, [data.reload, data.refreshLive]);

  const cards = compact || view === 'cards';
  const columns = compact ? 1 : columnsFor(width - SPACE.lg * 2, 260, { gap: SPACE.md, max: 4 });
  const failed = Object.entries(live.sourceErrors || {});
  const first = !data.config && data.loading;

  const tools = (
    <View style={[styles.tools, shortScreen && styles.toolsShort]}>
      <View style={styles.flex}>
        <Field value={query} onChangeText={onQuery} placeholder={compact ? 'Search' : 'Search agents'} icon="search" rightIcon={query ? 'close-circle' : undefined} onRightPress={() => onQuery('')} rightLabel="Clear search" autoCapitalize="none" autoCorrect={false} testID="agents-search" />
      </View>
      <IconButton icon="options-outline" variant={active ? 'solid' : 'outline'} badge={active || undefined} onPress={() => setFilterOpen(true)} accessibilityLabel={active ? `Filters, ${active} on` : 'Filters'} testID="agents-filters" />
      {compact ? null : (
        <View style={[styles.seg, { borderColor: colors.border }]} accessibilityRole="tablist">
          {[['constellation', 'planet-outline', 'Constellation'], ['cards', 'albums-outline', 'Cards']].map(([key, icon, label]) => (
            <Pressable
              key={key}
              onPress={() => onView(key)}
              testID={`agents-view-${key}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: view === key }}
              accessibilityLabel={`${label} view`}
              style={[styles.segBtn, view === key && { backgroundColor: withAlpha(colors.primary, 0.18) }]}
            >
              <Ionicons name={icon} size={19} color={view === key ? colors.primary : colors.textMuted} />
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );

  const groupChips = compact || shortScreen ? null : (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.noGrow} contentContainerStyle={styles.chips}>
      <Chip label="All" count={standing.length} selected={filters.group === 'all'} onPress={() => onFilters({ ...filters, group: 'all' })} />
      {groups.map((g) => (
        <Chip key={g.key} label={g.label} count={g.count} dot={g.working > 0} tone={g.working > 0 ? 'success' : 'neutral'} selected={filters.group === g.key} onPress={() => onFilters({ ...filters, group: filters.group === g.key ? 'all' : g.key })} />
      ))}
    </ScrollView>
  );

  const notices = (
    <>
      {data.error ? <Notice kind="err" text={`Couldn't load your agents: ${data.error}`} /> : null}
      {!compact && failed.length && live.loadedAt ? <Notice kind="warn" text={`Some live data is missing (${failed.map(([k]) => k).join(', ')}). Pull to refresh.`} /> : null}
    </>
  );

  const empty = first ? (
    <View>{[0, 1, 2, 3, 4].map((i) => <SkeletonRow key={i} />)}</View>
  ) : !data.connected && !entries.length ? (
    <EmptyState icon="cloud-offline-outline" title="Not connected" message="Your agents show up here once the app reaches your InfiniBot." actionLabel="Try again" onAction={() => data.gateway?.connect?.()} />
  ) : narrowed ? (
    <EmptyState icon="search-outline" title="No agents match" message="Try another search or clear the filters." actionLabel="Clear filters" onAction={() => { onQuery(''); onFilters(NO_FILTERS); }} />
  ) : data.error ? (
    <EmptyState icon="alert-circle-outline" title="Agents didn't load" message={data.error} actionLabel="Try again" onAction={data.reload} />
  ) : (
    <EmptyState icon="people-outline" title="No agents yet" message="Agents you add to InfiniBot appear here." />
  );

  return (
    <View style={styles.flex} testID="agents-roster">
      {tools}
      {groupChips}
      {cards ? (
        <FlatList
          key={`cols-${columns}`}
          data={matches}
          numColumns={columns}
          keyExtractor={(v) => v.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.list, compact && styles.listCompact, { paddingBottom: bottom + SPACE.md }]}
          columnWrapperStyle={columns > 1 ? styles.cols : undefined}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />}
          ListHeaderComponent={compact ? notices : <View style={styles.head}>{entries.length ? <Kpis kpis={data.kpis} live={live} /> : null}{notices}</View>}
          ListEmptyComponent={empty}
          renderItem={({ item }) => (
            <View style={[styles.cell, columns > 1 && { maxWidth: `${100 / columns}%` }]}>
              <AgentCard view={item} entry={entryById.get(item.id)} now={now} selected={item.id === selectedId} compact={compact} onPress={onSelect} />
            </View>
          )}
        />
      ) : (
        <View style={styles.flex}>
          {shortScreen ? (data.error ? <View style={styles.head}>{notices}</View> : null) : <View style={[styles.head, styles.headPad]}>{entries.length ? <Kpis kpis={data.kpis} live={live} /> : null}{notices}</View>}
          {standing.length && matches.length ? (
            <Constellation views={standing} entryById={entryById} edges={data.edges} matchIds={matchIds} selectedId={selectedId} onSelect={onSelect} bottomSpace={bottom} />
          ) : <View style={styles.headPad}>{empty}</View>}
        </View>
      )}
      <FilterDialog visible={filterOpen} onClose={() => setFilterOpen(false)} filters={filters} onFilters={onFilters} groups={groups} choices={choices} count={matches.length} />
    </View>
  );
}

function FilterDialog({ visible, onClose, filters, onFilters, groups, choices, count }) {
  const { colors, type } = useUIKit();
  const rows = [
    { key: 'group', label: 'Type', options: [['all', 'All agents'], ['kind:plugin', 'All plugin packs'], ...groups.map((g) => [g.key, g.label, g.count])] },
    { key: 'status', label: 'Status', options: STATUSES.map((s) => [s, statusLabel(s)]) },
    { key: 'department', label: 'Department', options: [['all', 'Any department'], ...choices.departments.map((d) => [d, prettyId(d)])] },
    { key: 'brain', label: 'Brain', options: [['all', 'Any brain'], ...choices.brains.map((b) => [b.key, b.label, b.count])] },
  ].filter((r) => r.options.length > 1);
  return (
    <Dialog
      visible={visible}
      title="Filter agents"
      subtitle={`${count} ${count === 1 ? 'agent matches' : 'agents match'}`}
      onClose={onClose}
      testID="filter-dialog"
      footer={(
        <>
          <Button title="Reset" variant="ghost" onPress={() => onFilters(NO_FILTERS)} style={styles.flex} />
          <Button title="Done" onPress={onClose} style={styles.flex} />
        </>
      )}
    >
      <ScrollView style={styles.shrink} contentContainerStyle={styles.filterRows}>
        {rows.map((r) => (
          <View key={r.key} style={styles.filterRow}>
            <Text style={[type.small, { color: colors.textMuted }]}>{r.label}</Text>
            <View style={styles.filterChips}>
              {r.options.map(([value, label, n]) => (
                <Chip key={value} label={label} count={n} selected={filters[r.key] === value} onPress={() => onFilters({ ...filters, [r.key]: value })} />
              ))}
            </View>
          </View>
        ))}
      </ScrollView>
    </Dialog>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1 },
  noGrow: { flexGrow: 0, flexShrink: 0 },
  shrink: { flexShrink: 1 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, paddingHorizontal: SPACE.lg, paddingTop: SPACE.sm, paddingBottom: 6 },
  toolsShort: { paddingTop: SPACE.xs, paddingBottom: SPACE.xs, paddingHorizontal: SPACE.md },
  seg: { flexDirection: 'row', borderWidth: 1, borderRadius: RADIUS.md, overflow: 'hidden' },
  segBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  chips: { paddingHorizontal: SPACE.lg, gap: 6, alignItems: 'center', paddingBottom: 6 },
  kpis: { flexDirection: 'row', justifyContent: 'space-between', borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, minHeight: 32, alignItems: 'center' },
  kpi: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  head: { gap: SPACE.sm, paddingBottom: SPACE.md },
  headPad: { paddingHorizontal: SPACE.lg, paddingTop: SPACE.xs },
  list: { paddingHorizontal: SPACE.lg, paddingTop: SPACE.xs },
  listCompact: { paddingHorizontal: SPACE.sm },
  cols: { gap: SPACE.md },
  cell: { flex: 1, marginBottom: SPACE.md },
  card: { flex: 1, borderWidth: 1, borderRadius: RADIUS.lg, padding: SPACE.md },
  cardCompact: { padding: SPACE.sm, borderRadius: RADIUS.md, marginBottom: -4 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md },
  state: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  role: { marginTop: SPACE.sm },
  cardFoot: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, marginTop: SPACE.xs },
  pill: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.sm, paddingHorizontal: 7, paddingVertical: 2, overflow: 'hidden' },
  filterRows: { paddingHorizontal: SPACE.lg, gap: SPACE.lg },
  filterRow: { gap: SPACE.sm },
  filterChips: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
}));

export default AgentsRoster;
