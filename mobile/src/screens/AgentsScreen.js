/**
 * AgentsScreen — the Agents hub: everything in the web's Agents section behind
 * one row of tabs. Agents, Mesh map, Office, Activity, Workflows, Autonomy,
 * Reviews and Issues are native; CDO and Launch Panel open in
 * the in-app browser.
 *
 * Mounted twice in App.js (the Agents tab and AgentsModal), so it draws its own
 * header in both. Route params: { tab, agentId, agentTab, _ts } plus whatever
 * the tab itself reads (runId for Reviews, focus for the mesh, issueId …).
 *
 * Rotation only changes styles and props, never the tree, so every tab keeps
 * its state. Tab ids and links: lib/agents/hub-tabs.js.
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Platform, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { Button, IconButton, SPACE, useUIKit } from '../ui-kit';
import { useLayout } from '../lib/layout/use-layout';
import { navigateToScreen } from '../navigation/screen-registry';
import { HUB_BROWSER_PAGES, HUB_TABS, agentTabOr, hubTarget, isHubTab, mountedTabs } from '../lib/agents/hub-tabs';
import { editorRpc } from '../lib/agents/web-agents.generated';
import { useAgentsData } from './agents/useAgentsData';
import { AgentsRoster, NO_FILTERS } from './agents/AgentsRoster';
import { AgentDetail } from './agents/AgentDetail';
import { IssuesPanel } from './agents/IssuesPanel';
import { LineTabs, Notice } from './agents/parts';
import { NeuralMeshScreen } from './NeuralMeshScreen';
import AgentOfficeScreen from './office/AgentOfficeScreen';
import TaskActivityScreen from './TaskActivityScreen';
import { WorkflowsScreen } from './WorkflowsScreen';
import AutonomyScreen from './AutonomyScreen';
import { OversightScreen } from './OversightScreen';
import { themedStyles } from '../theme/themed-styles';

const TAB_KEY = 'infinibot.agents.hubTab';
const VIEW_KEY = 'infinibot.agents.rosterView';

export function AgentsScreen({ gateway, navigation, route }) {
  const { colors } = useUIKit();
  const insets = useSafeAreaInsets();
  const layout = useLayout();
  const focused = useIsFocused();
  const params = route?.params;

  // ── Which tab ────────────────────────────────────────────────────────────
  const first = useMemo(() => hubTarget(params), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [tab, setTabState] = useState(first.tab || 'agents');
  const [mounted, setMounted] = useState([first.tab || 'agents']);
  const [agentId, setAgentId] = useState(first.agentId);
  const [agentTab, setAgentTab] = useState(agentTabOr(first.agentTab));
  const [tabParams, setTabParams] = useState(() => (first.tab ? { [first.tab]: params } : {}));
  const [immersive, setImmersive] = useState(false);
  const moved = useRef(!!first.tab); // a link or a tap beats the remembered tab

  const setTab = useCallback((next, own) => {
    moved.current = true;
    setTabState(next);
    setMounted((m) => mountedTabs(m, next));
    if (own) setTabParams((p) => ({ ...p, [next]: { ...own, _ts: own._ts || Date.now() } }));
    if (next !== 'office') setImmersive(false);
    AsyncStorage.setItem(TAB_KEY, next).catch(() => {});
  }, []);
  useEffect(() => {
    AsyncStorage.getItem(TAB_KEY).then((saved) => {
      if (moved.current || !isHubTab(saved)) return;
      setTabState(saved);
      setMounted((m) => mountedTabs(m, saved));
    }).catch(() => {});
  }, []);

  const openAgent = useCallback((id, inner) => {
    setTab('agents');
    setAgentId(id);
    setAgentTab(agentTabOr(inner));
  }, [setTab]);

  // A new link while the hub is already open.
  const seen = useRef(params);
  useEffect(() => {
    if (!params || params === seen.current) return;
    seen.current = params;
    const t = hubTarget(params);
    if (t.agentId) openAgent(t.agentId, t.agentTab);
    else if (t.tab) {
      setTab(t.tab, params);
      if (t.tab === 'agents') setAgentId(null);
    }
  }, [params, openAgent, setTab]);

  // ── Roster state (kept here so the detail and rotation don't lose it) ────
  const data = useAgentsData(gateway, focused && tab === 'agents', !focused || (tab === 'office' && (layout.landscape || immersive)));
  const [view, setViewState] = useState('constellation');
  const [filters, setFilters] = useState(NO_FILTERS);
  const [query, setQuery] = useState('');
  const [undo, setUndo] = useState(null);
  useEffect(() => {
    AsyncStorage.getItem(VIEW_KEY).then((v) => { if (v === 'cards' || v === 'constellation') setViewState(v); }).catch(() => {});
  }, []);
  const setView = (v) => { setViewState(v); AsyncStorage.setItem(VIEW_KEY, v).catch(() => {}); };
  const agent = agentId ? data.views.find((v) => v.id === agentId) || null : null;
  const missing = !!agentId && !agent && !!data.config && !data.loading;
  const closeAgent = useCallback(() => setAgentId(null), []);
  const leaveRef = useRef(null); // the open agent's "unsaved changes?" check
  const leaveAgent = useCallback((go) => (leaveRef.current ? leaveRef.current(go) : go()), []);

  const twoPane = layout.twoPane || layout.width >= 700;
  const agentFull = tab === 'agents' && !!agent && !twoPane;
  // In landscape the office gets the whole screen: no header, tabs or dock.
  const officeFull = tab === 'office' && (layout.landscape || immersive);
  const chrome = !agentFull && !officeFull;

  useLayoutEffect(() => {
    navigation?.setOptions?.({ headerShown: false, tabBarStyle: officeFull ? { display: 'none' } : undefined });
  }, [navigation, officeFull]);

  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (tab === 'agents' && agentId) { leaveAgent(closeAgent); return true; }
      if (tab === 'office') { setTab('agents'); return true; }
      return false;
    });
    return () => sub.remove();
  }, [tab, agentId, closeAgent, leaveAgent, setTab]));

  // ── Hand-offs ────────────────────────────────────────────────────────────
  const openRun = useCallback((runId) => setTab('reviews', { runId }), [setTab]);
  const openWeb = (p) => navigateToScreen(navigation, { webPath: p.webPath, title: p.label }, { gateway });
  // The Autonomy screen's "TaskActivity" is this hub's Activity tab.
  const autonomyNav = useMemo(() => ({
    ...navigation,
    navigate: (name, p, o) => (name === 'TaskActivity' ? setTab('activity', p || {}) : navigation.navigate(name, p, o)),
  }), [navigation, setTab]);
  const restore = async () => {
    const u = undo;
    setUndo({ ...u, busy: true });
    try {
      await editorRpc.undo({ request: data.req }, u.id, u.auditId);
      await data.reload();
      setUndo(null);
    } catch (e) { setUndo({ ...u, busy: false, error: e?.message || String(e) }); }
  };

  const routeFor = (key) => ({ key: `agents-${key}`, name: key, params: tabParams[key] });
  const render = {
    agents: () => (
      <View style={styles.row}>
        <View style={[styles.flex, agent && twoPane ? [styles.side, { borderRightColor: colors.border }] : null, agentFull && styles.gone]}>
          {undo ? (
            <View style={styles.undo}>
              <Notice kind={undo.error ? 'err' : 'ok'} text={undo.error ? `Undo failed: ${undo.error}` : `${undo.name} was deleted.`} onClose={() => setUndo(null)} />
              {undo.auditId ? <Button title="Undo" size="sm" variant="secondary" loading={undo.busy} onPress={restore} /> : null}
            </View>
          ) : null}
          {missing ? <View style={styles.undo}><Notice kind="warn" text={`No agent called “${agentId}” here.`} onClose={closeAgent} /></View> : null}
          <AgentsRoster
            data={data}
            view={view}
            onView={setView}
            filters={filters}
            onFilters={setFilters}
            query={query}
            onQuery={setQuery}
            selectedId={agentId}
            onSelect={(id) => id !== agentId && leaveAgent(() => { setAgentId(id); if (!agentId) setAgentTab('overview'); })}
            compact={!!agent && twoPane}
            shortScreen={layout.compactHeight}
            width={layout.width}
          />
        </View>
        {agent ? (
          <View style={styles.flex}>
            <AgentDetail
              data={data}
              view={agent}
              entry={data.entryById.get(agent.id) || null}
              tab={agentTab}
              onTab={setAgentTab}
              onClose={closeAgent}
              onDeleted={(u) => { closeAgent(); setUndo(u); }}
              onSelectAgent={(id) => { setAgentId(id); setAgentTab('overview'); }}
              onOpenRun={openRun}
              onOpenReviews={() => setTab('reviews')}
              navigation={navigation}
              leaveRef={leaveRef}
              pane={twoPane}
              shortScreen={layout.compactHeight}
            />
          </View>
        ) : null}
      </View>
    ),
    mesh: (on) => <NeuralMeshScreen gateway={gateway} navigation={navigation} route={routeFor('mesh')} embedded active={on} onOffice={() => setTab('office')} onOpenAgent={openAgent} />,
    office: (on) => (
      <AgentOfficeScreen gateway={gateway} navigation={navigation} route={routeFor('office')} embedded active={on} onOpenAgent={openAgent} onOpenRun={openRun} onImmersiveChange={setImmersive} onExit={() => setTab('agents')} />
    ),
    activity: (on) => <TaskActivityScreen gateway={gateway} navigation={navigation} route={routeFor('activity')} embedded active={on} />,
    workflows: () => <WorkflowsScreen gateway={gateway} navigation={navigation} route={routeFor('workflows')} embedded />,
    autonomy: (on) => <AutonomyScreen gateway={gateway} navigation={autonomyNav} route={routeFor('autonomy')} embedded active={on} />,
    reviews: () => <OversightScreen gateway={gateway} navigation={navigation} route={routeFor('reviews')} embedded />,
    issues: (on) => <IssuesPanel gateway={gateway} active={on} openIssueId={tabParams.issues?.issueId || tabParams.issues?.issue} />,
  };

  const modal = route?.name === 'AgentsModal';
  return (
    <View style={styles.flex} testID="agents-hub">
      {chrome ? (
        <View style={[styles.chrome, { paddingTop: insets.top, borderBottomColor: colors.border }]}>
          <HubHeader modal={modal} onBack={() => navigation.goBack()} data={data} hidden={layout.compactHeight} />
          <HubTabs active={tab} onSelect={setTab} onWeb={openWeb} compact={layout.compactHeight} onBack={modal && layout.compactHeight ? () => navigation.goBack() : null} />
        </View>
      ) : null}
      <View style={styles.flex} key="tabs">
        {HUB_TABS.filter((t) => mounted.includes(t.key)).map((t) => (
          <View key={t.key} style={[styles.flex, t.key !== tab && styles.gone]} testID={`hub-panel-${t.key}`}>
            <Panel on={t.key === tab} draw={() => render[t.key](focused && t.key === tab)} />
          </View>
        ))}
      </View>
    </View>
  );
}

/** A hidden tab keeps its state but is not re-rendered until it is shown again. */
const Panel = React.memo(({ draw }) => draw(), (a, b) => !a.on && !b.on);

function HubHeader({ modal, onBack, data, hidden }) {
  const { colors, type } = useUIKit();
  if (hidden) return null;
  const n = data.entries.filter((e) => !e.archived).length;
  const sub = !data.connected ? 'Not connected' : !data.config ? (data.error ? 'Could not load' : 'Loading…') : `${n} ${n === 1 ? 'agent' : 'agents'}${data.kpis.activeNow ? `, ${data.kpis.activeNow} working` : ''}`;
  return (
    <View style={styles.header}>
      {modal ? <IconButton icon="chevron-back" onPress={onBack} accessibilityLabel="Back" /> : <View style={styles.edge} />}
      <Text style={[type.h2, { color: colors.text }]} accessibilityRole="header">Agents</Text>
      <Text style={[type.small, styles.flex, { color: colors.textMuted }]} numberOfLines={1}>{sub}</Text>
    </View>
  );
}

function HubTabs({ active, onSelect, onWeb, compact, onBack }) {
  return (
    <View style={styles.tabLine}>
      {onBack ? <IconButton icon="chevron-back" onPress={onBack} accessibilityLabel="Back" /> : null}
      <LineTabs tabs={HUB_TABS} active={active} onSelect={onSelect} links={HUB_BROWSER_PAGES} onLink={onWeb} height={compact ? 38 : 40} testID="hub-tabs" tabTestID="hub-tab" />
    </View>
  );
}

const styles = themedStyles(() => ({
  flex: { flex: 1 },
  row: { flex: 1, flexDirection: 'row' },
  side: { flex: 0, flexBasis: 248, width: 248, borderRightWidth: StyleSheet.hairlineWidth },
  gone: { display: 'none' },
  chrome: { borderBottomWidth: StyleSheet.hairlineWidth },
  header: { flexDirection: 'row', alignItems: 'center', gap: SPACE.sm, paddingRight: SPACE.lg, minHeight: 40 },
  edge: { width: SPACE.sm },
  tabLine: { flexDirection: 'row', alignItems: 'center' },
  undo: { padding: SPACE.md, gap: SPACE.sm },
}));

export default AgentsScreen;
