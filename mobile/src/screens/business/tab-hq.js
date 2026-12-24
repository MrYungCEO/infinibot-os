/** HQ: the day's progress, what to do next, the numbers, and the work behind them. */
import React, { useState } from 'react';
import { Pressable, View } from 'react-native';

import { Card, SPACE } from '../../ui-kit';
import { usePluginAvailability } from '../../components/PluginGate';
import { useBiz } from './context';
import { Actions, BarIcon, Columns, Empty, ErrorBar, Kpi, KpiGrid, Loading, Row, Section, StatFilter, T, Tag } from './kit';
import { Ring, Spark } from './charts';
import { ItemRow } from './sheets-hq';
import { clientItem, commitmentItem, decisionItem, isTaskDone, opportunityItem, projectItem, riskItem, taskItem } from './hq-model';
import { METRIC_LABEL } from './hq-derive';
import { dollars } from './hub-model';

const SHOW = 4;
function Items({ items, empty, hint }) {
  return items.length ? <View>{items.slice(0, SHOW).map((i, n) => <ItemRow key={`${i.kind}${i.id}`} item={i} first={!n} quick />)}</View> : <Empty text={empty} hint={hint} />;
}

function Today() {
  const { hq, open } = useBiz();
  const p = hq.progress;
  return (
    <Card padded={false} tint="neutral" animated>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.md, padding: SPACE.md, paddingBottom: 4 }}>
        <Pressable onPress={() => open('recap')} accessibilityRole="button" accessibilityLabel={`${p.today} of ${p.target} done today. Open the recap`}><Ring pct={p.pct} size={64}><T v="h3">{p.today}<T v="caption" tone="faint">/{p.target}</T></T></Ring></Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T v="bodyStrong">{p.hitToday ? 'Target hit today' : `${Math.max(0, p.target - p.today)} more to hit today’s target`}</T>
          <T v="small" tone="muted">{p.streak}-day streak · {p.week} this week</T>
          <View style={{ marginTop: 4 }}><Spark data={hq.doneByDay.map((d) => d.value)} height={22} /></View>
        </View>
        <BarIcon icon="options-outline" label="Targets and sources" onPress={() => open('settings')} />
      </View>
      {hq.deltas.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: SPACE.md, paddingBottom: 4 }}>{hq.deltas.map((d) => <Tag key={d.key} label={`${METRIC_LABEL[d.key]} ${d.from} → ${d.to}`} tone={d.change < 0 ? 'ok' : 'warn'} />)}</View> : null}
      <View style={{ padding: SPACE.md, paddingTop: SPACE.sm }}><Actions items={[
        { label: 'Recap', icon: 'today-outline', onPress: () => open('recap') },
        hq.delegation.length > 0 && { label: `Delegate ${hq.delegation.length}`, icon: 'sparkles-outline', onPress: () => open('delegate', { tasks: hq.delegation }) },
      ]} /></View>
    </Card>
  );
}

function Focus() {
  const { hq, state, openItem } = useBiz();
  return (
    <Section title="Do next" flush>
      {!state.boardAt ? <View style={{ padding: SPACE.md }}><Loading rows={3} /></View> : hq.nextActions.length ? hq.nextActions.slice(0, 5).map((a, i) => (
        <ItemRowWithReason key={`${a.item.kind}${a.item.id}`} action={a} first={!i} onPress={() => openItem(a.item)} />
      )) : <Empty text="Nothing urgent is waiting." />}
    </Section>
  );
}
function ItemRowWithReason({ action, first, onPress }) {
  const { store, state } = useBiz();
  const { item, reason } = action;
  const busy = Boolean(state.busy[item.id]);
  const task = item.kind === 'task' && !isTaskDone(item.raw);
  return <Row first={first} lines={2} icon={{ task: 'time-outline', decision: 'git-compare-outline', risk: 'shield-outline', commitment: 'cash-outline', opportunity: 'trending-up-outline' }[item.kind] || 'flash-outline'} tone={/overdue|blocked|critical/i.test(reason) ? 'danger' : 'gold'} title={item.title} sub={reason} busy={busy} onPress={onPress} right={task && !busy ? <BarIcon icon="checkmark" label={`Mark ${item.title} done`} onPress={() => store.perform('task.done', item)} /> : undefined} />;
}

function Numbers() {
  const { hq, state, openList, goTab } = useBiz();
  const wait = !state.boardAt;
  const O = state.objects;
  const tasks = (title, rows, hint) => () => openList(title, rows.map(taskItem), hint);
  const clients = hq.clientTasks.length || (O.clients || []).length;
  return (
    <KpiGrid min={86}>
      <Kpi mini label="Active" value={hq.active.length} loading={wait} sub={`${hq.open.length} open`} onPress={tasks('Active work', hq.active)} />
      <Kpi mini label="Overdue" value={hq.overdue.length} loading={wait} tone={hq.overdue.length ? 'danger' : 'ok'} sub={hq.overdue.length ? 'past due' : 'nothing late'} onPress={tasks('Overdue', hq.overdue, 'Select several to finish, move or assign them together.')} />
      <Kpi mini label="Blocked" value={hq.blocked.length} loading={wait} tone={hq.blocked.length ? 'danger' : 'ok'} sub={hq.blocked.length ? 'waiting on something' : 'nothing blocked'} onPress={tasks('Blocked', hq.blocked)} />
      <Kpi mini label="Needs you" value={hq.needsYou} loading={wait} tone={hq.needsYou ? 'warn' : 'ok'} sub={`${hq.ceoDecs.length} decisions`} onPress={() => openList('Needs you', needsItems(hq))} />
      <Kpi mini label="Deals" value={hq.opportunities.length} loading={!state.objectsAt} sub={dollars(hq.pipelineValue)} onPress={() => openList('Opportunities', hq.opportunities.map(opportunityItem))} />
      <Kpi mini label="Clients" value={clients} loading={!state.objectsAt} sub={hq.clientTasks.length ? 'with live delivery' : 'on the client list'} onPress={() => (hq.clientTasks.length ? openList('Clients', hq.clientTasks.map(taskItem)) : goTab('clients'))} />
      <Kpi mini label="Projects" value={hq.activeProjects.length} loading={wait} sub={`${state.projects.length} total`} onPress={() => openList('Active projects', hq.activeProjects.map(({ p }) => projectItem(p)))} />
      <Kpi mini label="Risks" value={hq.openRisks.length} loading={!state.objectsAt} tone={hq.criticalRisks.length ? 'danger' : 'text'} sub={`${hq.criticalRisks.length} critical`} onPress={() => openList('Open risks', hq.openRisks.map(riskItem))} />
    </KpiGrid>
  );
}
const needsItems = (hq) => [...hq.ceoDecs.map(decisionItem), ...hq.criticalRisks.map(riskItem), ...hq.overdueCommits.map(commitmentItem), ...hq.ceoItems.map(taskItem)];

/** A section whose pills choose which list shows; the count opens the full list. */
function Filtered({ title, lists, first, loading, extra }) {
  const { openList } = useBiz();
  const [key, setKey] = useState(null);
  const at = lists.find((l) => l.key === key) || lists.find((l) => l.key === first && l.items.length) || lists.find((l) => l.items.length) || lists[0];
  return (
    <Section title={title} action={at.items.length > SHOW ? `All ${at.items.length}` : undefined} onAction={at.items.length > SHOW ? () => openList(at.title || at.label, at.items, at.hint) : undefined} flush>
      <StatFilter value={at.key} onChange={setKey} options={lists.map((l) => ({ key: l.key, label: l.label, count: l.items.length, tone: l.items.length ? l.tone : 'muted' }))} />
      {loading ? <View style={{ padding: SPACE.md }}><Loading rows={3} /></View> : <Items items={at.items} empty={at.empty} />}
      {extra}
    </Section>
  );
}

function Priorities() {
  const { hq, priorities, open, openItem, business, businesses } = useBiz();
  const { state } = useBiz();
  if (!business) return businesses.data ? <Section title="Top priorities"><Empty text="Add your business first" icon="briefcase-outline" action="Add" onAction={() => open('switcher')} /></Section> : null;
  const rows = priorities.map((id) => state.projects.find((p) => p.id === id)).filter(Boolean);
  return (
    <Section title="Top priorities" action={rows.length ? 'Edit' : undefined} onAction={rows.length ? () => open('priorities') : undefined} flush>
      {rows.length ? rows.map((p, i) => { const s = hq.projectStats(p.id); return <Row key={p.id} first={!i} title={`${i + 1}. ${p.name}`} sub={`${s.open} open${s.blockers ? ` · ${s.blockers} blocked or late` : ''}`} value={typeof p.progress === 'number' ? `${p.progress}%` : undefined} onPress={() => openItem(projectItem(p))} />; })
        : <Empty text="Pin up to five projects" hint="They stay at the top for you and your agents." icon="pin-outline" action="Pin" onAction={() => open('priorities')} />}
    </Section>
  );
}

function Products() {
  const { state, navigation, leave } = useBiz();
  const on = usePluginAvailability('products');
  const rows = state.objects.products || [];
  if (on === 'missing' || on === 'off' || !rows.length) return null;
  return <Section title="Products" count={rows.length} onAction={() => leave(() => navigation.navigate('ProductRegistry'))} flush>{rows.slice(0, SHOW).map((p, i) => <Row key={p.id} first={!i} icon="cube-outline" title={p.name || p.title} sub={[p.category, p.owner].filter(Boolean).join(' · ')} tags={[p.status && { label: p.status, tone: /live|active|launched/i.test(p.status) ? 'ok' : 'gold' }, p.priority && { label: p.priority }]} onPress={() => navigation.navigate('ProductRegistry')} />)}</Section>;
}

export function HqTab() {
  const { hq, state, store, openList } = useBiz();
  const wait = !state.boardAt && !state.boardError;
  const O = state.objects;
  const failed = Object.keys(state.objectErrors);
  const needs = needsItems(hq);
  return (
    <>
      {state.boardError ? <ErrorBar text={`Tasks did not load: ${state.boardError}`} stale={Boolean(state.boardAt)} onRetry={() => store.loadBoard()} /> : null}
      {failed.length ? <ErrorBar text={`Could not read ${failed.map((m) => m.split('.')[0]).filter((x, i, a) => a.indexOf(x) === i).join(', ')}.`} stale={Boolean(state.objectsAt)} onRetry={() => store.loadObjects()} /> : null}
      {state.progressError ? <ErrorBar text={`Progress did not load: ${state.progressError}`} onRetry={() => store.loadProgress()} /> : null}
      <Columns><View style={{ gap: SPACE.md }}><Today /><Numbers /></View><Focus /></Columns>
      <Columns>
        <Filtered title="Needs you" loading={wait} first="all" lists={[
          { key: 'all', label: 'All', title: 'Needs you', tone: 'warn', items: needs, empty: 'Nothing is waiting on you.' }, { key: 'decisions', label: 'Decisions', tone: 'gold', items: hq.ceoDecs.map(decisionItem), empty: 'No decisions are waiting.' },
          { key: 'risks', label: 'Risks', title: 'Critical risks', tone: 'danger', items: hq.criticalRisks.map(riskItem), empty: 'No critical risks.' }, { key: 'money', label: 'Late money', title: 'Overdue commitments', tone: 'danger', items: hq.overdueCommits.map(commitmentItem), empty: 'Nothing owed is late.' },
          { key: 'tasks', label: 'Tasks', title: 'Escalated tasks', tone: 'warn', items: hq.ceoItems.map(taskItem), empty: 'No tasks need you.' },
        ]} />
        <Filtered title="Work" loading={wait} first="important" lists={[
          { key: 'important', label: 'Most important', tone: 'warn', items: hq.important.map(taskItem), empty: 'Nothing is marked high priority.' }, { key: 'overdue', label: 'Overdue', tone: 'danger', items: hq.overdue.map(taskItem), empty: 'Nothing is late.', hint: 'Select several to finish, move or assign them together.' },
          { key: 'blocked', label: 'Blocked', tone: 'danger', items: hq.blocked.map(taskItem), empty: 'Nothing is blocked.' }, { key: 'active', label: 'In progress', tone: 'gold', items: hq.active.map(taskItem), empty: 'Nothing is in progress.' }, { key: 'next', label: 'Coming next', tone: 'info', items: hq.next.map(taskItem), empty: 'Nothing is queued.' },
        ]} />
        <Priorities />
        <Section title="Projects and delivery" count={hq.activeProjects.length} action={hq.activeProjects.length > SHOW ? 'All' : undefined} onAction={hq.activeProjects.length > SHOW ? () => openList('Active projects', hq.activeProjects.map(({ p }) => projectItem(p))) : undefined} flush><Items items={hq.activeProjects.map(({ p }) => projectItem(p))} empty={wait ? 'Loading projects…' : 'No active projects.'} /></Section>
        <Filtered title="Promises and bets" loading={!state.objectsAt} first="opps" lists={[
          { key: 'opps', label: 'Opportunities', tone: 'gold', items: hq.opportunities.map(opportunityItem), empty: 'No opportunities yet.' }, { key: 'commit', label: 'Commitments', tone: 'warn', items: (O.commitments || []).map(commitmentItem), empty: 'No commitments recorded.' },
          { key: 'clients', label: 'Client work', tone: 'info', items: hq.clientTasks.length ? hq.clientTasks.map(taskItem) : (O.clients || []).map(clientItem), empty: 'No client work is open.' },
        ]} />
        <Filtered title="Risks and decisions" loading={!state.objectsAt} first="risks" lists={[
          { key: 'risks', label: 'Open risks', tone: 'danger', items: hq.openRisks.map(riskItem), empty: 'No open risks.' }, { key: 'log', label: 'Decision log', tone: 'gold', items: (O.decisions || []).map(decisionItem), empty: 'No decisions recorded.' },
          ...(hq.decisionTasks.length ? [{ key: 'dt', label: 'Decision tasks', tone: 'info', items: hq.decisionTasks.map(taskItem), empty: 'None.' }] : []), ...(hq.riskTasks.length ? [{ key: 'rt', label: 'Risk tasks', tone: 'info', items: hq.riskTasks.map(taskItem), empty: 'None.' }] : []), ...(hq.commitmentTasks.length ? [{ key: 'ct', label: 'Commitment tasks', tone: 'info', items: hq.commitmentTasks.map(taskItem), empty: 'None.' }] : []),
        ]} />
        <Products />
      </Columns>
    </>
  );
}
