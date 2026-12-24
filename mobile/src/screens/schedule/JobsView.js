/** Every schedule on this InfiniBot by rhythm, with pause, next run and last result. */
import React, { memo, useMemo, useState } from 'react';
import { Platform, Pressable, RefreshControl, ScrollView, SectionList, Text, View } from 'react-native';
import { Switch } from '../../ui-kit/Switch';
import { Ionicons } from '@expo/vector-icons';
import { withAlpha } from '../../theme/color-utils';
import { EmptyState, SkeletonRow } from '../../ui-kit';
import { relTime } from './time';
import { ENTRY_LABEL, SOURCE, entryScope, entrySrc, entryTitle, jobSections, nextText } from './model';
import { themedStyles } from '../../theme/themed-styles';

const TABS = [['all', 'All'], ['recurring', 'Recurring'], ['once', 'One time'], ['workflow', 'Workflows'], ['failed', 'Failed'], ['paused', 'Paused']];

export const JobsView = memo(function JobsView({ entries, hidden, now, colors, type, onOpen, onToggle, pending, online, loading, refreshing, onRefresh, error, bottom, q }) {
  const [tab, setTab] = useState('all');
  const count = useMemo(() => Object.fromEntries(TABS.map(([k]) => [k, sections(entries, k, hidden, '').reduce((s, x) => s + x.data.length, 0)])), [entries, hidden]);
  const list = useMemo(() => sections(entries, tab, hidden, q), [entries, tab, hidden, q]);
  return (
    <View style={styles.fill} testID="cal-jobs">
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabs} contentContainerStyle={styles.tabsIn}>
        {TABS.filter(([k]) => count[k] || k === 'all').map(([k, label]) => (
          <Pressable key={k} onPress={() => setTab(k)} accessibilityRole="tab" aria-selected={tab === k} style={styles.tab} testID={`cal-jobtab-${k}`}>
            <View style={[styles.tabIn, { borderColor: tab === k ? withAlpha(colors.primary, 0.6) : withAlpha(colors.text, 0.12), backgroundColor: tab === k ? withAlpha(colors.primary, 0.12) : 'transparent' }]}>
              <Text style={[type.smallStrong, { color: tab === k ? colors.primary : k === 'failed' ? colors.error : colors.textSecondary }]}>{label}</Text>
              <Text style={[type.caption, { color: colors.textMuted }]}>{count[k]}</Text>
            </View>
          </Pressable>
        ))}
      </ScrollView>
      <SectionList
        sections={list}
        keyExtractor={(e) => e.id}
        stickySectionHeadersEnabled
        initialNumToRender={12}
        windowSize={7}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
        contentContainerStyle={{ paddingBottom: bottom }}
        renderSectionHeader={({ section }) => (
          <View style={[styles.head, { backgroundColor: colors.glassSheet }]} accessibilityRole="header">
            <Text style={[type.smallStrong, { color: colors.textSecondary, flex: 1 }]}>{section.title}</Text>
            <Text style={[type.caption, { color: colors.textMuted }]}>{section.data.length}</Text>
          </View>
        )}
        renderItem={({ item: e }) => <JobRow e={e} now={now} colors={colors} type={type} onOpen={onOpen} onToggle={onToggle} busy={pending === e.id} online={online} />}
        ListEmptyComponent={loading ? <View style={styles.pad}>{[0, 1, 2, 3, 4, 5].map((i) => <SkeletonRow key={i} />)}</View>
          : error ? <EmptyState icon="cloud-offline-outline" title="Jobs could not be read" message={error} actionLabel="Try again" onAction={onRefresh} tone="error" />
            : <EmptyState icon="repeat" title={q ? 'No job matches' : 'Nothing here'} message={q ? 'Try another word.' : 'Jobs that agents run on a schedule show up here.'} />}
      />
    </View>
  );
});
function sections(entries, tab, hidden, q) {
  if (tab === 'once') return jobSections(entries.filter((e) => e.bucket === 'once'), { hidden, q });
  return jobSections(entries, { tab, hidden, q });
}

const JobRow = memo(function JobRow({ e, now, colors, type, onOpen, onToggle, busy, online }) {
  const s = SOURCE[entrySrc(e)];
  const bad = e.lastStatus === 'error';
  const late = e.enabled && e.nextRunAtMs && e.nextRunAtMs < now - 120000;
  const can = (e.actions || []).includes('toggle');
  return (
    <View style={styles.row}>
      <Pressable onPress={() => onOpen(e)} accessibilityRole="button" accessibilityLabel={`${entryTitle(e)}. ${e.cadenceLabel}. ${nextText(e, now)}${bad ? '. Last run failed' : ''}`} testID={`cal-job-${e.id}`} style={({ pressed }) => [styles.rowIn, pressed && { opacity: 0.7 }]}>
        <View style={[styles.icon, { backgroundColor: withAlpha(s.color, e.enabled ? 0.14 : 0.06) }]}><Ionicons name={s.icon} size={17} color={e.enabled ? s.color : colors.textMuted} /></View>
        <View style={styles.text}>
          <Text numberOfLines={1} style={[type.bodyStrong, { color: e.enabled ? colors.text : colors.textMuted }]}>{entryTitle(e)}</Text>
          <Text numberOfLines={1} style={[type.small, { color: colors.textSecondary }]}>{e.cadenceLabel}{entryScope(e) ? ` · ${entryScope(e)}` : ''}</Text>
          <Text numberOfLines={1} style={[type.caption, { color: colors.textMuted, fontWeight: '400' }]}>
            <Text style={late ? { color: colors.warning || colors.error } : null}>{nextText(e, now)}</Text>
            {e.lastRunAtMs ? <Text style={bad ? { color: colors.error } : null}>{`  ·  ${bad ? 'failed' : 'last'} ${relTime(e.lastRunAtMs, now)}`}</Text> : null}
            {entrySrc(e) === 'system' ? `  ·  ${ENTRY_LABEL[e.source] || e.source}` : ''}
          </Text>
        </View>
      </Pressable>
      {can ? (
        <View style={styles.switch}>
          <Switch value={!!e.enabled} disabled={busy || !online} onValueChange={(v) => onToggle(e, v)} accessibilityLabel={`${entryTitle(e)} ${e.enabled ? 'on' : 'paused'}`} trackColor={{ false: withAlpha(colors.text, 0.16), true: withAlpha(colors.primary, 0.5) }} thumbColor={e.enabled ? colors.primary : '#B9BBC0'} {...(Platform.OS === 'web' ? { activeThumbColor: colors.primary } : {})} testID={`cal-switch-${e.id}`} />
        </View>
      ) : <Ionicons name="chevron-forward" size={16} color={colors.textMuted} style={{ marginRight: 4 }} />}
    </View>
  );
});

const styles = themedStyles(() => ({
  fill: { flex: 1 },
  pad: { padding: 16, gap: 8 },
  tabs: { flexGrow: 0, flexShrink: 0, height: 48 },
  tabsIn: { paddingHorizontal: 12, gap: 6 },
  tab: { height: 44, justifyContent: 'center' },
  tabIn: { height: 32, borderRadius: 16, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12 },
  head: { flexDirection: 'row', alignItems: 'center', height: 32, paddingHorizontal: 16 },
  row: { flexDirection: 'row', alignItems: 'center', paddingRight: 12 },
  rowIn: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingVertical: 9, paddingRight: 8 },
  icon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0 },
  switch: { width: 56, height: 44, alignItems: 'center', justifyContent: 'center' },
}));
