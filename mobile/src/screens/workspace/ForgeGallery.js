/**
 * ForgeGallery — the sites UI Forge has built (one card per project), plus the
 * sheets that make something new: a site from a brief, or the timeline of an
 * existing App Builder app.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSceneDimensions } from '../../lib/layout/use-layout';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';

import { nativeHaptic } from '../../lib/native-haptic';
import { BottomSheet, Button, EmptyState, Field, IconButton, ListRow, ProgressBar, RADIUS, SPACE, Skeleton, useUIKit } from '../../ui-kit';
import { FadeIn, LiveDot, PressCard, ScoreRing, Segments } from './ForgeControls';
import { fileSource } from './ForgeLive';
import { GALLERY_FILTERS, galleryProjects, phaseLabel, shortDate, startBlocker } from './forge-model';
import { errText } from './useForge';
import { normalizeWorkspaces } from './workspace-model';
import { themedStyles } from '../../theme/themed-styles';

const ProjectCard = React.memo(function ProjectCard({ project, run, cover, http, hero, ratio, onOpen, onActions }) {
  const { colors, type, alpha } = useUIKit();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [cover]);
  const count = project.versions.length;
  const phase = run ? phaseLabel(run) : '';
  const meta = [phase !== 'Done' ? phase : '', count > 1 ? `${count} versions` : '', shortDate(project.created)].filter(Boolean).join(' · ');
  const best = run?.best?.overall;
  return (
    <PressCard
      onPress={() => onOpen(project)}
      onLongPress={() => { nativeHaptic('medium'); onActions(project); }}
      accessibilityLabel={`Open ${project.title}. ${[phase, meta].filter(Boolean).join('. ')}${best != null ? `. Score ${Math.round(best)}` : ''}`}
      accessibilityHint="Hold for more actions"
      testID="forge-project"
      style={[styles.card, { backgroundColor: alpha(colors.text, 0.05), borderColor: project.live ? alpha(colors.success, 0.55) : alpha(colors.text, 0.1) }]}
    >
      <View style={{ width: '100%', aspectRatio: ratio }}>
        {cover && http.ready && !failed ? (
          <Image source={fileSource(http, cover)} style={styles.fill} resizeMode="cover" onError={() => setFailed(true)} accessible={false} />
        ) : (
          <View style={[styles.fill, styles.center]}>
            {(cover && !failed) || cover === undefined ? null : <Ionicons name="construct-outline" size={22} color={colors.textMuted} />}
          </View>
        )}
        <LinearGradient colors={['transparent', 'rgba(0,0,0,0.78)', 'rgba(0,0,0,0.92)']} locations={[0.3, 0.74, 1]} style={StyleSheet.absoluteFill} pointerEvents="none" />
        {project.live ? <View style={styles.live}><LiveDot /><Text style={[type.caption, { color: '#fff' }]}>Live</Text></View> : null}
        <View style={styles.caption} pointerEvents="none">
          <View style={styles.flex}>
            <Text style={[hero ? type.h3 : type.smallStrong, { color: '#fff' }]} numberOfLines={hero ? 1 : 2}>{project.title}</Text>
            <Text style={[type.caption, { color: 'rgba(255,255,255,0.74)' }]} numberOfLines={1}>{meta}</Text>
          </View>
          {best != null ? <View style={styles.ring}><ScoreRing value={best} size={hero ? 42 : 34} stroke={2.5} track="rgba(255,255,255,0.22)" /></View> : null}
        </View>
      </View>
    </PressCard>
  );
});

export function ForgeGallery({ forge, http, onOpen, onNew, onActions }) {
  const { colors, type, alpha } = useUIKit();
  const { width } = useSceneDimensions();
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [sort, setSort] = useState('new');
  const { data, error, loading, load, coverFor } = forge;
  const view = useMemo(() => (data ? galleryProjects(data, { kind, query, sort }) : null), [data, kind, query, sort]);
  const byId = useMemo(() => new Map((data?.runs || []).map((r) => [r.id, r])), [data]);
  // The last project of a kind can disappear (a build finished): fall back to everything.
  useEffect(() => { if (view && kind !== 'all' && !view.counts[kind]) setKind('all'); }, [view, kind]);

  const cols = width >= 1000 ? 4 : width >= 600 ? 3 : 2;
  if (!data) {
    return error
      ? <EmptyState tone="danger" icon="cloud-offline-outline" title="Couldn't load your sites" message={error} actionLabel="Try again" onAction={load} />
      : <View style={styles.pad}><Skeleton height={36} /><Skeleton height={230} /><View style={styles.gridRow}><View style={styles.flex}><Skeleton height={180} /></View><View style={styles.flex}><Skeleton height={180} /></View></View></View>;
  }
  if (!data.available) {
    return <EmptyState icon="sparkles-outline" title="UI Forge isn't on this gateway's computer" message="Sites built by UI Forge show up here once it is installed on the computer that runs your gateway." actionLabel="Check again" onAction={load} />;
  }
  // On a phone held upright the first project gets the full width.
  const lead = cols === 2 && !query.trim() ? view.list[0] : null;
  const rest = lead ? view.list.slice(1) : view.list;
  const filters = GALLERY_FILTERS.filter((f) => f.key === 'all' || view.counts[f.key]).map((f) => ({ key: f.key, label: `${f.label} ${view.counts[f.key]}`, a11y: `${f.label}, ${view.counts[f.key]}` }));
  const card = (p, hero, i) => {
    const run = byId.get(p.coverRunId);
    return <FadeIn index={Math.min(i, 8)} style={hero ? undefined : { flex: 1, maxWidth: `${100 / cols}%` }}><ProjectCard project={p} run={run} cover={coverFor(run)} http={http} hero={hero} ratio={hero ? 1.5 : cols > 2 ? 1.5 : 0.92} onOpen={onOpen} onActions={onActions} /></FadeIn>;
  };
  return (
    <View style={styles.flex}>
      <View style={styles.tools}>
        <View style={[styles.search, { backgroundColor: alpha(colors.text, 0.07) }]}>
          <Ionicons name="search" size={15} color={colors.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={`Search ${data.projects.length} sites`}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Search sites"
            testID="forge-search"
            style={[type.small, styles.searchInput, { color: colors.text }]}
          />
          {query ? <Pressable onPress={() => setQuery('')} hitSlop={14} accessibilityRole="button" accessibilityLabel="Clear search"><Ionicons name="close-circle" size={16} color={colors.textMuted} /></Pressable> : null}
        </View>
        <IconButton icon={sort === 'best' ? 'trophy-outline' : 'time-outline'} tone={sort === 'best' ? colors.primary : colors.textSecondary} onPress={() => setSort(sort === 'best' ? 'new' : 'best')} accessibilityLabel={sort === 'best' ? 'Sorted by score. Show newest first' : 'Newest first. Sort by score'} testID="forge-sort" />
        <IconButton icon="add" onPress={onNew} accessibilityLabel="New site" testID="forge-new" />
      </View>
      {filters.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.grow0} contentContainerStyle={{ paddingHorizontal: SPACE.md }} keyboardShouldPersistTaps="handled">
          <Segments options={filters} value={kind} onChange={setKind} testID="forge-kinds" />
        </ScrollView>
      ) : null}
      <FlatList
        key={cols}
        data={rest}
        numColumns={cols}
        keyExtractor={(p) => p.key}
        columnWrapperStyle={styles.gridRow}
        contentContainerStyle={styles.pad}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={colors.primary} />}
        testID="forge-list"
        ListHeaderComponent={lead ? card(lead, true, 0) : null}
        ListEmptyComponent={lead ? null : (
          <Text style={[type.small, { color: colors.textMuted, paddingVertical: SPACE.xl, textAlign: 'center' }]}>
            {query.trim() ? `No site matches “${query.trim()}”.` : 'No sites yet. Tap + to describe the first one.'}
          </Text>
        )}
        renderItem={({ item, index }) => card(item, false, index + 1)}
      />
    </View>
  );
}

// ── New site ────────────────────────────────────────────────────────

const IDEAS = [
  ['Restaurant', 'website', 'A neighbourhood restaurant with a seasonal menu. Pages for the menu, the story and booking a table. Warm, editorial, large food photography.'],
  ['Studio portfolio', 'website', 'A small architecture studio. Selected work as a large gallery, the team, and a contact page. Quiet, precise, lots of white space.'],
  ['Sales dashboard', 'dashboard', 'A sales dashboard for a small team: revenue by month, pipeline by stage, top accounts and recent activity. Dark, calm, easy to scan.'],
];

export function NewSiteSheet({ visible, onClose, forge, onStarted, onImport }) {
  const { colors, type } = useUIKit();
  const [brief, setBrief] = useState('');
  const [ref, setRef] = useState('');
  const [kind, setKind] = useState('website');
  const [starting, setStarting] = useState(false);
  const [job, setJob] = useState(null);
  const [error, setError] = useState(null);
  const { call, data } = forge;
  const updated = Boolean(data?.updated);
  const building = data?.projects.find((p) => p.live);
  const blocker = startBlocker({ updated, projects: data?.projects || [], job, brief, starting });

  const finish = useCallback((next) => {
    if (next?.state === 'failed') {
      setJob(null);
      setError(next.error || 'The build stopped before it began');
    } else if (next?.runId) {
      setJob(null);
      setBrief('');
      setRef('');
      onStarted(next.runId);
    } else setJob(next);
  }, [onStarted]);

  // Reading a reference takes a while; the run has a name only after that.
  useEffect(() => {
    if (job?.state !== 'preparing') return undefined;
    const t = setTimeout(() => {
      call('workspace.forge.startStatus', {}).then((r) => finish(r?.job), () => setJob((j) => (j ? { ...j } : j)));
    }, 2500);
    return () => clearTimeout(t);
  }, [job, call, finish]);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      finish(await call('workspace.forge.start', { brief, ref, type: kind }, 30000));
    } catch (err) {
      setError(errText(err));
    } finally {
      setStarting(false);
    }
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      title="New site"
      subtitle="UI Forge builds it on your computer"
      footer={<Button title={job ? 'Studying the reference…' : 'Build site'} fullWidth loading={starting || Boolean(job)} disabled={Boolean(blocker)} onPress={start} testID="forge-start" />}
    >
      <View style={{ gap: SPACE.sm }}>
        {!updated ? (
          <Text style={[type.small, { color: colors.warning }]} testID="forge-needs-update">Starting a build from here needs a gateway update. Your finished sites already work.</Text>
        ) : building ? (
          <Text style={[type.small, { color: colors.warning }]}>{building.title} is being built. You can start the next one when it finishes.</Text>
        ) : null}
        <Segments options={[{ key: 'website', label: 'Website', icon: 'globe-outline' }, { key: 'dashboard', label: 'Dashboard', icon: 'stats-chart-outline' }]} value={kind} onChange={setKind} />
        <Field label="Describe the site" value={brief} onChangeText={setBrief} placeholder="What the business does, the pages and the look" multiline rows={5} disabled={!updated} testID="forge-brief" />
        {updated && !brief ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: SPACE.sm }}>
            {IDEAS.map(([name, k, text]) => <Button key={name} title={name} size="sm" variant="outline" onPress={() => { setKind(k); setBrief(text); }} accessibilityLabel={`Start from the ${name} example`} />)}
          </ScrollView>
        ) : null}
        <Field label="Reference link (optional)" value={ref} onChangeText={setRef} placeholder="https://" autoCapitalize="none" autoCorrect={false} keyboardType="url" disabled={!updated} />
        {error ? <Text style={[type.small, { color: colors.error }]} accessibilityRole="alert" testID="forge-start-error">{error}</Text> : null}
        <ListRow icon="git-commit-outline" title="Import an app's timeline" subtitle="Watch an App Builder app grow, commit by commit" onPress={onImport} testID="forge-import" />
      </View>
    </BottomSheet>
  );
}

// ── Timeline of an existing app ─────────────────────────────────────

export function ImportSheet({ visible, onClose, forge, onDone }) {
  const { colors, type } = useUIKit();
  const { call } = forge;
  const [apps, setApps] = useState(null);
  const [job, setJob] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!visible) return;
    setError(null);
    call('directories.list', { active: true }).then((r) => setApps(normalizeWorkspaces(r)), (e) => setError(errText(e)));
  }, [visible, call]);
  useEffect(() => {
    if (job?.state !== 'importing') return undefined;
    const t = setTimeout(() => {
      call('workspace.replay.importStatus', { directoryId: job.directoryId }).then((r) => {
        if (r?.job?.state === 'error') { setError(r.job.message || 'The timeline could not be made'); setJob(null); }
        else if (r?.job?.state === 'done') { setJob(null); onDone(r.job.runId); }
        else setJob(r?.job || null);
      }, () => setJob((j) => ({ ...j })));
    }, 2000);
    return () => clearTimeout(t);
  }, [job, call, onDone]);
  const start = async (app) => {
    setError(null);
    try {
      setJob(await call('workspace.replay.importProject', { directoryId: app.id }, 30000));
    } catch (err) {
      setError(errText(err));
    }
  };
  const name = job && apps?.find((a) => a.id === job.directoryId)?.name;
  return (
    <BottomSheet visible={visible} onClose={onClose} title="Import an app's timeline" subtitle="Its saved versions become rounds you can compare and replay">
      {error ? <Text style={[type.small, { color: colors.error, paddingBottom: SPACE.sm }]} accessibilityRole="alert">{error}</Text> : null}
      {job ? (
        <View style={{ gap: SPACE.sm, paddingVertical: SPACE.md }}>
          <Text style={[type.smallStrong, { color: colors.text }]}>{name || 'Importing'}</Text>
          <ProgressBar value={job.steps ? job.step / job.steps : 0} />
          <Text style={[type.small, { color: colors.textSecondary }]}>{job.message || 'Reading its history'}{job.steps ? ` (${job.step} of ${job.steps})` : ''}</Text>
        </View>
      ) : !apps ? (error ? null : <Skeleton height={120} />) : apps.length ? (
        apps.map((a) => <ListRow key={a.id} icon="folder-open-outline" title={a.name} subtitle={a.path} onPress={() => start(a)} accessibilityLabel={`Import ${a.name}`} />)
      ) : <Text style={[type.small, { color: colors.textMuted }]}>You have no apps in App Builder yet.</Text>}
    </BottomSheet>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1, minHeight: 0, minWidth: 0 },
  grow0: { flexGrow: 0, flexShrink: 0, height: 44 },
  fill: { width: '100%', height: '100%' },
  center: { alignItems: 'center', justifyContent: 'center' },
  pad: { paddingHorizontal: SPACE.md, paddingTop: SPACE.xs, paddingBottom: SPACE.xxl, gap: SPACE.sm },
  gridRow: { flexDirection: 'row', gap: SPACE.sm },
  tools: { flexDirection: 'row', alignItems: 'center', paddingLeft: SPACE.md, paddingRight: SPACE.xs, height: 48 },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, height: 36, borderRadius: 18, paddingHorizontal: SPACE.md },
  searchInput: { flex: 1, minWidth: 0, height: 36, paddingVertical: 0, outlineStyle: 'none' },
  card: { borderRadius: RADIUS.lg, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  live: { position: 'absolute', top: SPACE.sm, left: SPACE.sm, flexDirection: 'row', alignItems: 'center', gap: 6, height: 24, paddingHorizontal: 9, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.62)' },
  caption: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'flex-end', gap: SPACE.sm, padding: SPACE.sm + 2 },
  ring: { borderRadius: 24, backgroundColor: 'rgba(0,0,0,0.45)' },
}));
