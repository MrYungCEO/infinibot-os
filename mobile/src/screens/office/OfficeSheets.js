/** The office's bottom sheets (side sheets in landscape): agent, wall screen, reviews, people and rooms, options. */
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { BottomSheet, Button, ListRow, MONO_FAMILY, ProgressBar, SegmentedControl, SPACE, RADIUS, useUIKit } from '../../ui-kit';
import { withAlpha } from '../../theme/color-utils';
import { officeLib } from '../../components/office/Office3DView';
import { barsOf, docsFor, elapsed, fullName, ownerOf, sortPeople } from '../../lib/office3d/office-card';
import { stepText } from '../../lib/office3d/office-log';
import { BACKEND_LABEL } from '../../lib/agents/web-agents.generated';
import { ActionTiles } from '../agents/parts';
import { themedStyles } from '../../theme/themed-styles';

const toneOf = (tone, c) => ({ gold: c.primary, good: c.success, warn: c.warning, bad: c.error, info: c.info || c.primary }[tone] || c.textSecondary);
export const statusOf = (a) => a?.phase?.label || { idle: 'Idle', working: 'Working', thinking: 'Thinking', waiting: 'Waiting', error: 'Blocked' }[a?.status] || 'Idle';
export const phaseColor = (a, c) => (a?.phase?.phase && a.phase.phase !== 'idle' && officeLib()?.PHASE_CSS[a.phase.phase]) || c.textMuted;

function Sheet({ landscape, ...p }) {
  return <BottomSheet side={landscape} sideWidth={380} maxHeightRatio={0.72} {...p} />;
}

export function AgentSheet({ agent, ownerName, visible, landscape, request, busy, notice, following, walking, onClose, onChat, onCall, onOpenAgent, onOpenRun, onGo, onDoc }) {
  const { colors, type } = useUIKit();
  const [docs, setDocs] = useState(null);
  const [docsError, setDocsError] = useState(null);
  const [more, setMore] = useState(false);
  const owner = ownerOf(agent);
  const name = fullName(agent);
  const id = agent?.id;
  useEffect(() => { setMore(false); }, [id]);
  useEffect(() => {
    if (!visible || !owner) return undefined;
    let on = true;
    setDocs(null);
    setDocsError(null);
    request('documents.tree', {}).then((r) => {
      const tied = officeLib().docTiedToAgent;
      if (on) setDocs(docsFor(r?.nodes, (d) => tied(d, owner, name)));
    }).catch((e) => on && setDocsError(e?.message || String(e)));
    return () => { on = false; };
  }, [visible, owner]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = agent?.run;
  const live = run && agent.phase?.phase !== 'idle';
  const status = statusOf(agent);
  const task = agent?.task && agent.task !== status ? agent.task : null;
  const tool = agent?.tool && agent.tool !== status && agent.tool !== task ? agent.tool : null;
  const pr = Number(run?.progress) || 0;
  const facts = live ? [
    run.startedAt ? elapsed(run.startedAt) : null,
    run.coderBackend ? BACKEND_LABEL[run.coderBackend] || run.coderBackend : null,
    run.model ? String(run.model).split('/').pop() : null,
    run.filesTouchedCount ? `${run.filesTouchedCount} files changed` : null,
  ].filter(Boolean) : [];
  const row = (d) => <ListRow key={d.id} dense icon="document-text-outline" title={d.title || 'Untitled'} onPress={() => onDoc(d)} />;
  return (
    <Sheet visible={visible} landscape={landscape} onClose={onClose} title={name} subtitle={agent?.worker ? `Run of ${ownerName || owner}` : agent?.role ? `Role: ${agent.role}` : undefined} testID="office-agent-sheet">
      {agent ? (
        <View style={styles.body}>
          <View style={[styles.now, { borderColor: withAlpha(phaseColor(agent, colors), 0.45), backgroundColor: withAlpha(phaseColor(agent, colors), 0.08) }]}>
            <View style={styles.status}>
              <View style={[styles.dot, { backgroundColor: phaseColor(agent, colors) }]} />
              <Text style={[type.smallStrong, styles.grow, { color: colors.text }]} numberOfLines={2}>{status}</Text>
            </View>
            {tool ? <Text style={[type.small, { color: colors.textSecondary, fontFamily: MONO_FAMILY, fontSize: 12 }]} numberOfLines={2}>{tool}</Text> : null}
            {live && pr > 0 ? <ProgressBar value={pr > 1 ? pr / 100 : pr} /> : null}
            {facts.length ? <Text style={[type.small, { color: colors.textMuted }]} numberOfLines={1}>{facts.join(' · ')}</Text> : null}
          </View>
          {task ? <Text onPress={() => setMore((v) => !v)} style={[type.small, { color: colors.textSecondary }]} numberOfLines={more ? undefined : 2} accessibilityHint="Tap to show all of it">{task}</Text> : null}
          {notice ? <Text style={[type.small, { color: colors.error }]} accessibilityLiveRegion="polite">{notice}</Text> : null}
          <ActionTiles items={[
            { label: 'Chat', icon: 'chatbubble-outline', tone: 'primary', onPress: () => onChat(agent), testID: 'office-chat' },
            { label: 'Call', icon: 'call-outline', busy, onPress: () => onCall(agent), testID: 'office-call' },
            { label: walking ? 'Walk to' : 'Follow', a11y: walking ? 'Walk to' : following ? 'Stop following' : 'Follow', icon: walking ? 'walk-outline' : 'videocam-outline', on: !walking && following, onPress: () => onGo(agent), testID: 'office-go' },
            agent.worker && run?.runId ? { label: 'Run', a11y: 'Open this run in Reviews', icon: 'reader-outline', onPress: () => onOpenRun(run.runId), testID: 'office-open-run' } : null,
            { label: 'Details', a11y: 'Open in Agents', icon: 'person-outline', onPress: () => onOpenAgent(owner), testID: 'office-open-agent' },
          ]} style={styles.tiles} />
          <Text style={[type.smallStrong, styles.section, { color: colors.textSecondary }]}>{docs && !docs.mine.length && docs.recent.length ? 'Latest documents' : 'Documents'}</Text>
          {docsError ? <Text style={[type.small, { color: colors.error }]}>Could not load documents: {docsError}</Text> : null}
          {!docs && !docsError ? <Text style={[type.small, { color: colors.textMuted }]}>Loading…</Text> : null}
          {docs ? (docs.mine.length ? docs.mine : docs.recent).map(row) : null}
          {docs && !docs.mine.length && !docs.recent.length ? <Text style={[type.small, { color: colors.textMuted }]}>No documents yet.</Text> : null}
        </View>
      ) : null}
    </Sheet>
  );
}

export function ScreenSheet({ model, source, visible, landscape, onClose, onOpenPage }) {
  const { colors, type } = useUIKit();
  const def = source ? officeLib()?.SOURCES[source] : null;
  const live = model?.state === 'live';
  const link = model?.state === 'not-connected' ? def?.connect : def?.page;
  const bars = barsOf(model?.series);
  return (
    <Sheet
      visible={visible}
      landscape={landscape}
      onClose={onClose}
      title={def?.label || 'Screen'}
      subtitle={model?.subtitle}
      footer={link ? <Button title={model?.state === 'not-connected' ? link.label : `Open ${link.label}`} iconRight="arrow-forward" onPress={() => onOpenPage(link)} fullWidth testID="office-open-page" /> : null}
      testID="office-screen-sheet"
    >
      <View style={styles.body}>
        {!model || model.state === 'loading' ? <Text style={[type.body, { color: colors.textMuted }]}>Loading…</Text> : null}
        {model?.message && !live ? <Text style={[type.body, { color: model.state === 'error' ? colors.error : colors.textSecondary }]}>{model.message}</Text> : null}
        {model?.kpis?.length ? (
          <View style={styles.kpis}>
            {model.kpis.map((k) => (
              <View key={k.label} style={[styles.kpi, { backgroundColor: withAlpha(colors.text, 0.05) }]}>
                <Text style={[type.h2, { color: toneOf(k.tone, colors) }]} numberOfLines={1} adjustsFontSizeToFit>{k.value}</Text>
                <Text style={[type.small, { color: colors.textSecondary }]} numberOfLines={1}>{k.label}</Text>
                {k.sub ? <Text style={[type.small, { color: colors.textMuted }]} numberOfLines={1}>{k.sub}</Text> : null}
              </View>
            ))}
          </View>
        ) : null}
        {bars.length > 1 ? (
          <View accessibilityLabel={`${model.series.label}: latest ${model.series.values[model.series.values.length - 1]}`}>
            <Text style={[type.small, { color: colors.textMuted }]}>{model.series.label}</Text>
            <View style={styles.bars}>
              {bars.map((b, i) => <View key={i} style={[styles.bar, { height: 3 + b * 53, backgroundColor: toneOf(model.series.tone || 'gold', colors), opacity: i === bars.length - 1 ? 1 : 0.6 }]} />)}
            </View>
          </View>
        ) : null}
        {model?.segments?.length ? (
          <View>
            {model.segmentsTitle ? <Text style={[type.small, { color: colors.textMuted }]}>{model.segmentsTitle}</Text> : null}
            {model.segments.map((s) => <ListRow key={s.label} dense title={s.label} value={String(s.value)} valueTone={undefined} />)}
          </View>
        ) : null}
        {model?.rows?.length ? (
          <View>
            {model.rowsTitle ? <Text style={[type.small, { color: colors.textMuted }]}>{model.rowsTitle}</Text> : null}
            {model.rows.map((r, i) => (
              <View key={`${r.label}${i}`} style={[styles.row, { borderBottomColor: colors.borderSubtle }]}>
                <View style={styles.grow}>
                  <Text style={[type.body, { color: colors.text }]} numberOfLines={2}>{r.label}</Text>
                  {r.meta ? <Text style={[type.small, { color: colors.textMuted }]} numberOfLines={1}>{r.meta}</Text> : null}
                  {typeof r.progress === 'number' ? <ProgressBar value={r.progress} style={styles.progress} /> : null}
                </View>
                {r.value ? <Text style={[type.smallStrong, { color: toneOf(r.tone, colors) }]}>{r.value}</Text> : null}
              </View>
            ))}
          </View>
        ) : null}
        {live && !model.kpis?.length && !model.rows?.length ? <Text style={[type.body, { color: colors.textMuted }]}>Nothing here right now.</Text> : null}
      </View>
    </Sheet>
  );
}

const STAGE = { 'to-audit': 'On the way to review', audit: 'Being reviewed', verdict: 'Verdict in', report: 'Reporting back', 'to-report': 'Reporting back' };
export function ReviewsSheet({ rows, visible, landscape, onClose, onOpen }) {
  const { colors, type } = useUIKit();
  const lib = officeLib();
  return (
    <Sheet visible={visible} landscape={landscape} onClose={onClose} title="Auditor room" subtitle={rows.length ? `${rows.length} in review` : undefined} footer={<Button title="Open Reviews" iconRight="arrow-forward" onPress={onOpen} fullWidth />} testID="office-reviews-sheet">
      <View style={styles.body}>
        {rows.length ? rows.map((r) => (
          <ListRow key={r.key} dense icon="shield-checkmark-outline" title={r.label} subtitle={r.verdict ? lib?.VERDICT_TEXT[r.verdict] || r.verdict : STAGE[r.stage] || r.stage} />
        )) : <Text style={[type.body, { color: colors.textMuted }]}>No finished runs are being reviewed right now.</Text>}
      </View>
    </Sheet>
  );
}

export function PeopleSheet({ agents, rooms, visible, landscape, walking, onClose, onAgent, onRoom }) {
  const { colors, type } = useUIKit();
  const [tab, setTab] = useState('people');
  const list = sortPeople(agents);
  return (
    <Sheet visible={visible} landscape={landscape} onClose={onClose} title="In the office" testID="office-people-sheet">
      <View style={styles.body}>
        <SegmentedControl options={[{ key: 'people', label: `People (${list.length})` }, { key: 'rooms', label: `Rooms (${rooms.length})` }]} value={tab} onChange={setTab} />
        {tab === 'people' ? list.map((a) => (
          <ListRow key={a.id} dense leading={<View style={[styles.dot, { backgroundColor: phaseColor(a, colors) }]} />} title={fullName(a)} subtitle={statusOf(a)} onPress={() => onAgent(a)} />
        )) : rooms.map((r) => <ListRow key={r.id} dense icon={walking ? 'walk-outline' : 'scan-outline'} title={r.name} onPress={() => onRoom(r)} />)}
        {tab === 'people' && !list.length ? <Text style={[type.body, { color: colors.textMuted }]}>Nobody is in yet. Pinned and running agents appear here.</Text> : null}
      </View>
    </Sheet>
  );
}

export function OptionsSheet({ prefs, problem, onClearProblem, onChange, visible, landscape, onClose }) {
  const { colors, type } = useUIKit();
  const label = (t) => <Text style={[type.smallStrong, { color: colors.textSecondary }]}>{t}</Text>;
  const help = { auto: 'Sharp when the phone keeps up, lighter when it does not.', high: 'Always sharp. Uses more battery.', battery: '30 frames a second at a lower resolution.' }[prefs.quality];
  return (
    <Sheet visible={visible} landscape={landscape} onClose={onClose} title="Office options" testID="office-options-sheet">
      <View style={styles.body}>
        {label('Quality')}
        <SegmentedControl options={[{ key: 'auto', label: 'Auto' }, { key: 'high', label: 'High' }, { key: 'battery', label: 'Battery' }]} value={prefs.quality} onChange={(quality) => onChange({ quality })} testID="office-quality" />
        <Text style={[type.small, { color: colors.textMuted }]}>{help}</Text>
        {label('Light')}
        <SegmentedControl options={[{ key: 'office', label: 'Office' }, { key: 'day', label: 'Day' }, { key: 'sunset', label: 'Sunset' }, { key: 'night', label: 'Night' }]} value={prefs.lighting} onChange={(lighting) => onChange({ lighting })} />
        {label('Frame rate meter')}
        <SegmentedControl options={[{ key: 'off', label: 'Hidden' }, { key: 'on', label: 'Shown' }]} value={prefs.fps ? 'on' : 'off'} onChange={(v) => onChange({ fps: v === 'on' })} testID="office-fps-pref" />
        {problem ? (
          <View style={[styles.now, styles.section, { borderColor: colors.border }]} testID="office-problem">
            <Text style={[type.smallStrong, { color: colors.text }]}>Last problem</Text>
            <Text selectable style={[type.small, { color: colors.textSecondary }]}>{`${stepText(problem.step)}, ${new Date(problem.at).toLocaleString()}${problem.build ? `, app ${problem.build}` : ''}\n${problem.error}`}</Text>
            <Button title="Clear" variant="ghost" size="sm" onPress={onClearProblem} />
          </View>
        ) : null}
      </View>
    </Sheet>
  );
}

const styles = themedStyles(() => ({
  body: { gap: SPACE.sm, paddingBottom: SPACE.md },
  status: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm },
  dot: { width: 10, height: 10, borderRadius: 5 },
  now: { gap: 6, padding: SPACE.md, borderRadius: RADIUS.md, borderWidth: StyleSheet.hairlineWidth },
  tiles: { marginTop: SPACE.xs },
  grow: { flex: 1 },
  section: { marginTop: SPACE.md },
  kpis: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
  kpi: { flexGrow: 1, flexBasis: '30%', minWidth: 92, padding: SPACE.md, borderRadius: RADIUS.md },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 58, marginTop: SPACE.xs },
  bar: { flex: 1, borderRadius: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: SPACE.md, paddingVertical: SPACE.sm, borderBottomWidth: StyleSheet.hairlineWidth },
  progress: { marginTop: SPACE.xs },
}));
