/**
 * AgentDetail — one agent: who it is, quick actions (chat, call, task, spawn,
 * stop) and the eight tabs of the web drawer. Fills the screen in portrait and
 * the right-hand pane in landscape; `active` tab lives in the hub so rotation
 * keeps it.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { Button, Field, IconButton, ProgressBar, SPACE, useUIKit } from '../../ui-kit';
import { useDockSpace } from '../../lib/layout/use-layout';
import { openVoice } from '../../navigation/screen-registry';
import { CALL_OPTIONS_KEY } from '../../infini/useCallOptions';
import { useSecureMode } from '../../secure/useSecureMode';
import { isSecureSessionKey } from '../../secure/secure-logic';
import { AGENT_TABS } from '../../lib/agents/hub-tabs';
import { assignCall, saveErrorText, spawnCall, stoppableRuns } from '../../lib/agents/agent-saves';
import {
  BACKEND_LABEL, RUN_STATE_LABEL, STATE_LABEL, fmtAgo, fmtDuration, fmtPct, fmtTokens, fmtUsd, runTone, spendByAgent,
} from '../../lib/agents/web-agents.generated';
import { AgentSettings, ChannelsTab } from './AgentSettings';
import { AgentVoice } from './AgentVoice';
import {
  ActionTiles, AgentAvatar, ConfirmDialog, InfoRow, LineTabs, LinkButton, Muted, Notice, Panel, RunRow, Section, StateDot, Tags, Tiles, stateColor, toneColorOf,
} from './parts';
import { themedStyles } from '../../theme/themed-styles';

export function AgentDetail({ data, view, entry, tab, onTab, onClose, onDeleted, onSelectAgent, onOpenRun, onOpenReviews, navigation, leaveRef, pane = false, shortScreen = false }) {
  const { colors, type } = useUIKit();
  const insets = useSafeAreaInsets();
  const dock = useDockSpace();
  const [refreshing, setRefreshing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [ask, setAsk] = useState(null);
  const bottom = dock.bottom + insets.bottom + SPACE.lg;

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([data.reload(), data.refreshLive()]);
    setRefreshing(false);
  };
  // Unsaved edits live in the open tab: ask before anything that drops them.
  const guarded = useCallback((go) => {
    if (!dirty) { go(); return; }
    setAsk({ title: 'Leave without saving?', body: 'Your changes on this tab have not been saved.', action: 'Leave', danger: true, run: async () => { setDirty(false); go(); } });
  }, [dirty]);
  useEffect(() => { setDirty(false); }, [view.id, tab]);
  // The hub asks too, before it opens another agent or goes back.
  useEffect(() => {
    if (!leaveRef) return undefined;
    leaveRef.current = guarded;
    return () => { leaveRef.current = null; };
  }, [leaveRef, guarded]);

  const props = { data, view, entry, navigation, now: data.now, onDirty: setDirty, ask: setAsk, onDeleted };
  return (
    <View style={styles.flex} testID="agent-detail">
      <View style={[styles.head, { paddingTop: pane ? SPACE.xs : insets.top + SPACE.xs }, shortScreen && styles.headShort]}>
        <IconButton icon={pane ? 'close' : 'chevron-back'} onPress={() => guarded(onClose)} accessibilityLabel={pane ? 'Close agent' : 'Back to agents'} testID="agent-close" />
        <AgentAvatar name={view.name} entry={entry} size={shortScreen ? 32 : 38} state={view.state} />
        <View style={styles.flex}>
          <Text style={[type.h3, { color: colors.text, fontSize: 17 }]} numberOfLines={1} accessibilityRole="header">{view.name}</Text>
          <View style={styles.state}>
            <StateDot state={view.state} size={7} />
            <Text style={[type.small, { color: stateColor(view.state, colors) }]}>{STATE_LABEL[view.state]}</Text>
            <Muted lines={1} style={styles.flex}>{['·', view.backend ? BACKEND_LABEL[view.backend] || view.backend : view.model || 'default model', view.isDefault ? '· default agent' : '', entry?.archived ? '· archived' : ''].filter(Boolean).join(' ')}</Muted>
          </View>
        </View>
      </View>
      <LineTabs tabs={AGENT_TABS} active={tab} onSelect={(t) => t !== tab && guarded(() => onTab(t))} height={shortScreen ? 36 : 40} testID="agent-tabs" tabTestID="agent-tab-btn" />
      <View style={[styles.rule, { backgroundColor: colors.border }]} />
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' && pane ? 'padding' : undefined}>
        <ScrollView
          key={`${view.id}:${tab}`}
          style={styles.flex}
          contentContainerStyle={[styles.body, { paddingBottom: bottom }]}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.primary} colors={[colors.primary]} progressBackgroundColor={colors.surface} />}
          testID={`agent-tab-${tab}`}
        >
          {tab === 'overview' ? <QuickActions key={view.id} {...props} /> : null}
          {tab === 'overview' ? <Overview {...props} onSelectAgent={(id) => guarded(() => onSelectAgent(id))} onOpenRun={onOpenRun} onOpenReviews={onOpenReviews} /> : null}
          {tab === 'performance' ? <Performance {...props} /> : null}
          {tab === 'tools' ? <ToolsTab {...props} onEdit={() => onTab('settings')} /> : null}
          {tab === 'memory' ? <MemoryTab {...props} /> : null}
          {tab === 'channels' ? <ChannelsTab {...props} /> : null}
          {tab === 'settings' ? <AgentSettings {...props} onVoice={() => guarded(() => onTab('voice'))} /> : null}
          {tab === 'voice' ? <AgentVoice {...props} onCall={() => startCall(data, navigation, view.id)} /> : null}
          {tab === 'logs' ? <LogsTab {...props} onOpenRun={onOpenRun} /> : null}
        </ScrollView>
      </KeyboardAvoidingView>
      <ConfirmDialog ask={ask} onClose={() => setAsk(null)} />
    </View>
  );
}

/**
 * The call page reads its agent from the saved call options. When calls are
 * routed to a coding session, they go back to agents first (as in the call page).
 */
export async function startCall({ req }, navigation, agentId) {
  const route = await req('voice.cliRoute.get', {}).catch(() => null);
  if (route?.route?.mode && route.route.mode !== 'api') await req('voice.cliRoute.set', { mode: 'api' });
  let prefs = {};
  try { prefs = JSON.parse((await AsyncStorage.getItem(CALL_OPTIONS_KEY)) || '{}'); } catch { /* start fresh */ }
  await AsyncStorage.setItem(CALL_OPTIONS_KEY, JSON.stringify({ ...prefs, agentId, sessionKey: null })).catch(() => {});
  openVoice(navigation);
}

function QuickActions({ data, view, entry, navigation, ask }) {
  const { req, gateway, live, connected } = data;
  const secure = useSecureMode(gateway?.sendReq, gateway?.subscribeEvent, { connected });
  const secureLane = secure.enabled || entry?.secureOnly;
  const [composer, setComposer] = useState(null); // 'assign' | 'spawn'
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const running = stoppableRuns(view, live.runs);
  const cliOnly = view.virtual;

  const openChat = (sessionKey) => navigation.navigate('MainTabs', { screen: 'Chat', params: { sessionKey, _ts: Date.now() } }, { pop: true });
  const secureSession = async () => {
    if (!secure.enabled && !(await secure.setEnabled(true))) throw new Error('Secure Mode could not be turned on.');
    const res = await req('secure.session.new', { agentId: view.id });
    if (!isSecureSessionKey(res?.sessionKey)) throw new Error('The gateway did not return a secure session.');
    return res.sessionKey;
  };
  const guard = async (fn) => {
    setBusy(true);
    setNotice(null);
    try { await fn(); } catch (e) { setNotice({ kind: 'err', text: saveErrorText(e) }); } finally { setBusy(false); }
  };
  const chat = () => guard(async () => openChat(secureLane ? await secureSession() : `agent:${view.id}:main`));
  const submit = () => guard(async () => {
    const t = text.trim();
    if (!t) return;
    if (secureLane || composer === 'assign') {
      const key = secureLane ? await secureSession() : null;
      const call = assignCall(view.id, t, Date.now(), key);
      await req(call.method, call.params);
      setNotice({ kind: 'ok', text: secureLane ? `Started a secure session for ${view.name}.` : `Sent to ${view.name}. Follow along in Chat.` });
    } else {
      const call = spawnCall(view, t);
      const res = await req(call.method, call.params);
      if (res?.status === 'error' || res?.ok === false) throw new Error(res.error || 'The run did not start.');
      setNotice({ kind: 'ok', text: 'The run started. It shows under Current run in a moment.' });
      void data.refreshLive();
    }
    setComposer(null);
    setText('');
  });
  const stop = () => ask({
    title: `Stop ${running.length} running ${running.length === 1 ? 'run' : 'runs'}?`,
    body: `${view.name} stops what it is doing now. Finished work is kept.`,
    action: 'Stop',
    danger: true,
    run: async () => {
      let done = 0;
      let why = '';
      for (const r of running) {
        try {
          const res = await req('subagents.stop', { runId: r.runId });
          if (res?.ok === false) why = String(res.error || ''); else done++;
        } catch (e) { why = e.message; }
      }
      setNotice({ kind: done === running.length ? 'ok' : 'err', text: `Stopped ${done} of ${running.length}.${why ? ` ${why}` : ''}` });
      void data.refreshLive();
    },
  });
  const toggle = (k) => { setNotice(null); setComposer(composer === k ? null : k); };

  return (
    <View style={styles.actions}>
      <ActionTiles items={[
        { label: 'Chat', a11y: secureLane ? 'Secure chat' : 'Chat', icon: secureLane ? 'lock-closed-outline' : 'chatbubble-outline', tone: 'primary', onPress: chat, disabled: cliOnly || busy || !connected, testID: 'agent-chat' },
        { label: 'Call', icon: 'call-outline', onPress: () => guard(() => startCall(data, navigation, view.id)), disabled: cliOnly || secureLane, testID: 'agent-call' },
        { label: 'Task', a11y: 'Assign a task', icon: 'paper-plane-outline', on: composer === 'assign', onPress: () => toggle('assign'), disabled: cliOnly || !connected, testID: 'agent-assign' },
        { label: 'Spawn', a11y: 'Spawn a run', icon: 'git-branch-outline', on: composer === 'spawn', onPress: () => toggle('spawn'), disabled: !connected, testID: 'agent-spawn' },
        { label: running.length ? `Stop ${running.length}` : 'Stop', a11y: running.length ? `Stop ${running.length} running` : 'Stop, nothing is running', icon: 'stop-circle-outline', tone: running.length ? 'danger' : undefined, onPress: stop, disabled: !running.length || busy, testID: 'agent-stop' },
      ]} />
      {cliOnly ? <Muted>{view.name} is a command-line coder. It runs spawned tasks and has no chat or calls of its own.</Muted> : null}
      {composer ? (
        <View style={styles.composer}>
          <Field
            label={secureLane ? `Secure task for ${view.name}` : composer === 'assign' ? `Task for ${view.name}` : `New run ${view.virtual ? 'on' : 'as'} ${view.name}`}
            helper={composer === 'assign' ? 'Goes to the agent’s main chat.' : 'Starts a separate background run.'}
            value={text}
            onChangeText={setText}
            multiline
            rows={3}
            placeholder={composer === 'assign' ? 'What should this agent do?' : 'Describe the task'}
            testID="agent-composer"
          />
          <View style={styles.actionRow}>
            <Button title="Cancel" variant="ghost" size="sm" onPress={() => setComposer(null)} />
            <Button title={composer === 'assign' ? 'Send task' : 'Start run'} size="sm" onPress={submit} loading={busy} disabled={!text.trim()} testID="agent-composer-send" />
          </View>
        </View>
      ) : null}
      {notice ? <Notice {...notice} onClose={() => setNotice(null)} /> : null}
    </View>
  );
}

function Overview({ data, view, now, onSelectAgent, onOpenRun, onOpenReviews }) {
  const { colors, type } = useUIKit();
  const { live, edges, views } = data;
  const cur = view.stats.currentRun;
  const detail = cur ? live.liveDetails.get(cur.runId) : null;
  const feed = live.activity.filter((a) => a.agentId === view.id).slice(0, 8);
  const nameOf = (id) => views.find((v) => v.id === id)?.name || id;
  const tagOf = (id, w) => ({ key: id, label: nameOf(id), note: w ? String(w) : 'allowed' });
  const out = edges.filter((e) => e.from === view.id).map((e) => tagOf(e.to, e.weight));
  const inc = edges.filter((e) => e.to === view.id).map((e) => tagOf(e.from, e.weight));
  const profile = live.profileRaw.get(view.id);
  return (
    <>
      <Section title="Current run">
        {cur ? (
          <Panel style={styles.padded}>
            <View style={styles.state}>
              <StateDot state="working" />
              <Text style={[type.bodyStrong, styles.flex, { color: colors.text }]} numberOfLines={2}>{cur.label}</Text>
              <Text style={[type.small, { color: toneColorOf('live', colors) }]}>{RUN_STATE_LABEL[cur.state]}</Text>
            </View>
            {cur.task && cur.task !== cur.label ? <Muted lines={3}>{cur.task}</Muted> : null}
            {detail?.progress != null ? <ProgressBar value={Math.min(1, detail.progress / 100)} /> : null}
            <Muted>{[detail?.progress != null ? `${Math.round(detail.progress)}%` : null, `started ${fmtAgo(cur.startedAt, now)}`, detail?.checkpoint].filter(Boolean).join(' · ')}</Muted>
            {detail?.lastActivity ? <Text style={[type.small, { color: colors.textSecondary }]} numberOfLines={3}>Now: {detail.lastActivity}</Text> : null}
            {(detail?.updates || []).slice(-4).reverse().map((u, i) => <Muted key={i} lines={2}>{fmtAgo(u.ts, now)}  {u.text}</Muted>)}
            <LinkButton title="Open run" onPress={() => onOpenRun(cur.runId)} />
          </Panel>
        ) : <Muted>{view.state === 'working' ? 'In a live chat session, without a tracked run.' : 'Nothing running right now.'}</Muted>}
      </Section>
      <Section title="Live activity">
        {feed.length ? (
          <Panel>{feed.map((f, i) => <InfoRow key={`${f.ts}-${i}`} first={!i} title={f.text} detail={fmtAgo(f.ts, now)} />)}</Panel>
        ) : <Muted>Tool calls, replies and finished runs show up here as they happen.</Muted>}
      </Section>
      <Section title="Recent runs" right={<LinkButton title="All reviews" onPress={onOpenReviews} />}>
        {view.stats.recent.length ? (
          <Panel>{view.stats.recent.slice(0, 8).map((r, i) => <RunRow key={r.runId} run={r} now={now} first={!i} onPress={() => onOpenRun(r.runId)} />)}</Panel>
        ) : <Muted>{live.loadedAt ? 'No runs in the last 14 days.' : 'Loading runs…'}</Muted>}
      </Section>
      <Section title="Works with">
        {out.length ? <><Muted>Hands work to</Muted><Tags items={out} onPress={onSelectAgent} /></> : null}
        {inc.length ? <><Muted>Gets work from</Muted><Tags items={inc} onPress={onSelectAgent} /></> : null}
        {!out.length && !inc.length ? <Muted>No hand-offs seen or set up.</Muted> : null}
      </Section>
      {profile?.description ? (
        <Section title="About">
          <Text style={[type.body, { color: colors.textSecondary }]}>{profile.description}</Text>
          {profile.department ? <Muted>Team: {profile.department}</Muted> : null}
        </Section>
      ) : null}
    </>
  );
}

const MIX = [['verified', 'Verified', 'ok'], ['unverified', 'Unverified', 'warn'], ['failed', 'Failed', 'bad'], ['blocked', 'Blocked', 'warn'], ['other', 'Not reviewed', 'muted']];

function Performance({ data, view, now }) {
  const { colors, type } = useUIKit();
  const { live } = data;
  const s = view.stats;
  const week = useMemo(
    () => spendByAgent(live.spendWeek).get(view.id) || (view.backend ? live.backendWeek.find((r) => r.key === view.backend) : null) || null,
    [live.spendWeek, live.backendWeek, view.id, view.backend],
  );
  const max = Math.max(1, ...s.runsByDay);
  const mix = MIX.filter(([k]) => s.verdictMix[k]);
  const day = (i) => new Date(now - (s.runsByDay.length - 1 - i) * 86400000).toLocaleDateString(undefined, { weekday: 'narrow' });
  return (
    <>
      <Tiles items={[
        { label: 'runs in 7 days', value: String(s.runs7d) },
        { label: s.judged ? `verified of ${s.judged} reviewed` : 'verified', value: fmtPct(s.successRate) },
        { label: 'average run', value: fmtDuration(s.avgDurationMs) },
        { label: 'spend today', value: view.spendToday ? fmtUsd(view.spendToday.costUsd) : '—' },
        { label: 'spend in 7 days', value: week ? fmtUsd(week.costUsd) : '—' },
        { label: 'tokens in 7 days', value: fmtTokens(week?.tokens ?? null) },
      ]} />
      {live.sourceErrors.spend ? <Muted>Spend is unavailable: {live.sourceErrors.spend}</Muted> : null}
      <Section title="Runs per day" note="last 14 days">
        {s.runsTotal ? (
          <View style={styles.bars} accessible accessibilityRole="image" accessibilityLabel={`Runs per day, oldest first: ${s.runsByDay.join(', ')}`}>
            {s.runsByDay.map((n, i) => (
              <View key={i} style={styles.barCol}>
                <Text allowFontScaling={false} style={[type.caption, { color: colors.textMuted }]}>{n || ''}</Text>
                <View style={[styles.bar, { height: n ? Math.max(5, (n / max) * 96) : 2, backgroundColor: i === s.runsByDay.length - 1 ? colors.primary : n ? colors.textSecondary : colors.border }]} />
                <Text allowFontScaling={false} style={[type.caption, { color: colors.textMuted }]}>{day(i)}</Text>
              </View>
            ))}
          </View>
        ) : <Muted>No runs in the last 14 days.</Muted>}
      </Section>
      <Section title="How reviews went">
        {mix.length ? (
          <>
            <View style={styles.mix}>{mix.map(([k, , t]) => <View key={k} style={{ flex: s.verdictMix[k], backgroundColor: toneColorOf(t, colors), opacity: k === 'unverified' ? 0.55 : 1 }} />)}</View>
            <View style={styles.legend}>
              {mix.map(([k, label, t]) => (
                <View key={k} style={styles.state}>
                  <View style={[styles.swatch, { backgroundColor: toneColorOf(t, colors), opacity: k === 'unverified' ? 0.55 : 1 }]} />
                  <Text style={[type.small, { color: colors.textSecondary }]}>{label} {s.verdictMix[k]}</Text>
                </View>
              ))}
            </View>
          </>
        ) : <Muted>No finished runs to review yet.</Muted>}
      </Section>
    </>
  );
}

const capsOf = (data, id) => data.live.profileRaw.get(id)?.capabilities || null;

function ToolsTab({ data, view, entry, onEdit }) {
  const { colors, type } = useUIKit();
  const caps = capsOf(data, view.id);
  const [open, setOpen] = useState(null);
  const edit = entry ? <LinkButton title="Edit" onPress={onEdit} /> : null;
  const err = data.live.sourceErrors.profiles;
  if (!caps) {
    return (
      <>
        {err ? <Notice kind="warn" text={`The full tool list is unavailable: ${err}`} /> : !data.live.loadedAt ? <Muted>Loading what this agent can use…</Muted> : null}
        <Section title="Allowed tools" right={edit}><Tags items={entry?.tools || []} empty={view.virtual ? 'Command-line coders use their own tools.' : 'Uses the default tool set.'} /></Section>
        <Section title="Skills"><Tags items={entry?.skills || []} empty="No skills chosen." /></Section>
        <Section title="MCP servers"><Tags items={entry?.mcps || []} empty="No MCP servers chosen." /></Section>
      </>
    );
  }
  const access = Object.entries(caps.access || {});
  const domains = (caps.tools?.domains || []).filter((d) => d.allowed > 0);
  const servers = caps.mcp?.servers || [];
  return (
    <>
      {access.length ? (
        <Section title="Access" style={styles.firstSection}>
          <Tags items={access.map(([k, on]) => ({ key: k, icon: on ? 'checkmark' : 'close', label: k.replace(/([A-Z])/g, ' $1').toLowerCase(), muted: !on, note: on ? undefined : 'off' }))} />
        </Section>
      ) : null}
      <Section title="Tools" note={`${caps.tools?.allowed ?? '—'} of ${caps.tools?.total ?? '—'} allowed`} right={edit}>
        {domains.length ? (
          <Panel>
            {domains.map((d, i) => (
              <View key={d.domain}>
                <InfoRow first={!i} title={d.domain} detail={`${d.allowed} of ${d.total}`} right={<IconButton icon={open === d.domain ? 'chevron-up' : 'chevron-down'} onPress={() => setOpen(open === d.domain ? null : d.domain)} accessibilityLabel={`${open === d.domain ? 'Hide' : 'Show'} ${d.domain} tools`} />} />
                {open === d.domain ? <View style={styles.domain}><Tags items={d.allowedTools} empty="" /></View> : null}
              </View>
            ))}
          </Panel>
        ) : <Muted>No tools allowed.</Muted>}
      </Section>
      <Section title="Skills" note={caps.skills?.mode === 'all' ? `all ${caps.skills?.catalogTotal ?? ''}` : `${caps.skills?.count ?? 0} on`}>
        {caps.skills?.mode === 'all' ? <Muted>Can use every skill that is ready on this InfiniBot.</Muted> : <Tags items={caps.skills?.enabled || []} empty="No skills on." />}
      </Section>
      <Section title="MCP servers">
        {servers.length ? (
          <Panel>{servers.map((s, i) => <InfoRow key={s.name} first={!i} title={s.name} detail={`${s.toolCount} tools · ${s.enabledForAgent ? 'on for this agent' : 'off for this agent'}`} status={s.status} tone={s.status === 'connected' || s.status === 'ok' ? 'ok' : 'muted'} />)}</Panel>
        ) : <Muted>{!caps.mcp?.status || caps.mcp.status === 'ok' ? 'No MCP servers.' : `MCP is ${caps.mcp.status}.`}</Muted>}
      </Section>
      {caps.subagents ? (
        <Section title="Delegation">
          <Text style={[type.small, { color: colors.textSecondary }]}>{caps.subagents.canSpawn ? 'Can start other agents.' : 'Cannot start other agents.'}{caps.subagents.coders?.length ? ` Coders: ${caps.subagents.coders.join(', ')}.` : ''}</Text>
          <Tags items={caps.subagents.allowAgents || []} empty="No list of allowed agents." />
        </Section>
      ) : null}
    </>
  );
}

function MemoryTab({ data, view, navigation, now }) {
  const p = data.live.profileRaw.get(view.id);
  const openMemory = () => navigation.navigate('MemoryModal', { gateway: data.gateway });
  if (!p) {
    const err = data.live.sourceErrors.profiles;
    return (
      <Section title="Memory">
        {view.virtual ? <Muted>Command-line coders keep their own memory. InfiniBot indexes nothing for them.</Muted>
          : err ? <Notice kind="warn" text={`Memory details are unavailable: ${err}`} />
            : <Muted>{data.live.loadedAt ? 'InfiniBot has no memory details for this agent.' : 'Loading memory…'}</Muted>}
      </Section>
    );
  }
  const m = p.memory || {};
  const tone = (s) => (s === 'ok' ? 'ok' : s ? 'warn' : 'muted');
  const shared = m.sovereign?.status === 'ok' ? Object.entries(m.sovereign.counts || {}).map(([k, n]) => `${n} ${k}`).join(' · ') || 'Empty' : m.sovereign?.error || 'No details';
  const rows = [
    ['Search index', m.vector?.status, m.vector ? `${m.vector.files} files · ${m.vector.chunks} pieces · indexed ${fmtAgo(m.vector.lastIndexedAt, now)}` : 'No details'],
    ['Notebook', m.notebook?.status, m.notebook ? `MEMORY.md ${(m.notebook.memoryMdBytes / 1024).toFixed(1)} KB · ${m.notebook.dailyFiles} daily files · updated ${fmtAgo(m.notebook.lastUpdatedAt, now)}` : 'No details'],
    ['Transcripts', m.transcripts?.status, m.transcripts ? `${m.transcripts.sessions} sessions · ${m.transcripts.indexedIntoMemory ? `${m.transcripts.indexedChunks} pieces indexed` : 'not indexed'}` : 'No details'],
    ['Shared memory', m.sovereign?.status, shared],
  ];
  return (
    <>
      <Tiles items={[
        { label: 'indexed pieces', value: m.vector ? fmtTokens(m.vector.chunks) : '—' },
        { label: 'daily notes', value: String(m.notebook?.dailyFiles ?? '—') },
        { label: 'transcripts', value: String(m.transcripts?.sessions ?? '—') },
      ]} />
      <Section title="Where it remembers">
        <Panel>{rows.map(([t, st, d], i) => <InfoRow key={t} first={!i} title={t} detail={d} status={st || '—'} tone={tone(st)} />)}</Panel>
      </Section>
      <Section title="Identity files" note={`${p.identity?.present ?? 0} of ${p.identity?.total ?? 0} present`}>
        {p.identity?.workspace ? <Muted>{p.identity.workspace}</Muted> : null}
        <Tags items={(p.identity?.files || []).map((f) => ({ key: f.name, label: f.name, muted: !f.exists, note: f.exists ? undefined : 'missing' }))} empty="No identity files." />
      </Section>
      {p.knowledge?.length ? (
        <Section title="Knowledge sources">
          <Panel>{p.knowledge.map((k, i) => <InfoRow key={k.id} first={!i} title={k.id} detail={`${k.count ?? '—'} items · ${k.reachable ? 'reachable' : 'no access'}`} status={k.status} tone={tone(k.status)} />)}</Panel>
        </Section>
      ) : null}
      <Section><Button title="Open Memory" icon="albums-outline" variant="secondary" onPress={openMemory} /></Section>
    </>
  );
}

function LogsTab({ data, view, entry, navigation, now, onOpenRun }) {
  const { colors, type } = useUIKit();
  const feed = data.live.activity.filter((a) => a.agentId === view.id).slice(0, 60);
  const notes = view.stats.recent.filter((r) => r.reasons?.length && runTone(r.state) !== 'ok').slice(0, 6);
  const openSession = (key) => navigation.navigate('MainTabs', { screen: 'Chat', params: { sessionKey: key, _ts: Date.now() } }, { pop: true });
  return (
    <>
      <Section title="Events" note="since you opened this page" style={styles.firstSection}>
        {feed.length ? (
          <Panel>
            {feed.map((f, i) => (
              <View key={`${f.ts}-${i}`} style={styles.logRow}>
                <Text style={[type.monoSmall, { color: colors.textMuted }]}>{new Date(f.ts).toLocaleTimeString()}</Text>
                <Text style={[type.small, styles.flex, { color: f.kind === 'error' ? colors.error : colors.text }]}>{f.text}</Text>
              </View>
            ))}
          </Panel>
        ) : <Muted>No events yet.</Muted>}
      </Section>
      {notes.length ? (
        <Section title="Review notes">
          <Panel>{notes.map((r, i) => <RunRow key={r.runId} run={r} now={now} first={!i} onPress={() => onOpenRun(r.runId)} />)}</Panel>
        </Section>
      ) : null}
      {entry ? (
        <Section title="Sessions" note="last 24 hours">
          {data.catalogErrors.sessions ? <Notice kind="warn" text={`Sessions are unavailable: ${data.catalogErrors.sessions}`} /> : entry.sessions.length ? (
            <Panel>
              {entry.sessions.slice(0, 30).map((s, i) => (
                <InfoRow key={s.key} first={!i} title={s.title} detail={[s.channel || 'app', fmtAgo(s.updatedAt, now), s.totalTokens ? `${fmtTokens(s.totalTokens)} tokens` : null].filter(Boolean).join(' · ')} right={<IconButton icon="chatbubble-outline" onPress={() => openSession(s.key)} accessibilityLabel={`Open ${s.title}`} />} />
              ))}
            </Panel>
          ) : <Muted>No sessions in the last 24 hours.</Muted>}
        </Section>
      ) : null}
    </>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, paddingHorizontal: SPACE.sm, paddingBottom: SPACE.xs, paddingRight: SPACE.lg },
  headShort: { paddingBottom: 0 },
  state: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rule: { height: StyleSheet.hairlineWidth },
  body: { paddingHorizontal: SPACE.lg, paddingTop: SPACE.md },
  actions: { gap: SPACE.sm },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
  composer: { gap: SPACE.sm },
  padded: { padding: SPACE.md, gap: SPACE.sm },
  firstSection: { marginTop: SPACE.xs },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: 136 },
  barCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 2 },
  bar: { width: '72%', maxWidth: 22, borderRadius: 3 },
  mix: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden', gap: 2 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.md },
  swatch: { width: 9, height: 9, borderRadius: 2 },
  domain: { paddingBottom: SPACE.md },
  logRow: { flexDirection: 'row', gap: SPACE.md, paddingVertical: 6 },
}));

export default AgentDetail;
