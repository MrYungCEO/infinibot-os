/** Team (agents at work, goals, approvals, people) and Activity (what happened, plus the rest of the business). */
import React, { useState } from 'react';
import { View } from 'react-native';

import { SPACE } from '../../ui-kit';
import { useBiz, useQuery } from './context';
import { Actions, Columns, Empty, ErrorBar, Kpi, KpiGrid, Loading, Row, Section, StatFilter, T } from './kit';
import { BarList, Spark } from './charts';
import { goalTone, isRunning, runTone } from './sheets-hq';
import { taskItem } from './hq-model';
import { EVENT_LABEL, openWorkFor } from './hq-derive';
import { GROWTH } from './growth-model';
import { PeriodChip, rangeKey } from './tab-money';
import { ACTIVITY_LABEL, activityIcon, activityTone, delta, money, num, pct, periodRange, relTime } from './hub-model';

const usd = (v) => money(v, 'USD', { compact: true });

export function TeamTab() {
  const { state, store, hq, open, openList, leave, navigation, agency } = useBiz();
  const [f, setF] = useState('running');
  const [limit, setLimit] = useState(8);
  const go = (route, params) => leave(() => navigation.navigate(route, params));
  const runs = state.runs || [];
  const live = runs.filter(isRunning);
  const failed = runs.filter((r) => runTone(r.status) === 'danger');
  const shown = { running: live, failed, all: runs }[f];
  const goals = state.goals || [];
  const openGoals = goals.filter((g) => goalTone(g.status) === 'gold');
  const people = state.objects.people || [];
  const approvals = state.approvals || [];
  return (
    <>
      <KpiGrid>
        <Kpi label="Agents working" value={live.length} loading={!state.runs && !state.runsError} tone={live.length ? 'gold' : 'text'} sub={`${state.agents.length} agents`} onPress={() => setF('running')} />
        <Kpi label="Waiting for approval" value={approvals.length} loading={!state.approvals && !state.approvalsError} tone={approvals.length ? 'warn' : 'ok'} onPress={() => go('ApprovalsModal')} />
        <Kpi label="Goals running" value={openGoals.length} loading={!state.goals && !state.goalsError} sub={`${goals.filter((g) => g.status === 'completed').length} completed`} onPress={() => go('GoalsModal')} />
        <Kpi label="People" value={people.length} loading={!state.objectsAt} sub={`${people.filter((p) => openWorkFor(hq.open, p).length).length} with open work`} onPress={() => go('People')} />
      </KpiGrid>
      {[['Agent runs', state.runsError], ['Goals', state.goalsError], ['Approvals', state.approvalsError]].map(([l, e]) => (e ? <ErrorBar key={l} text={`${l} did not load: ${e}`} onRetry={() => store.loadTeam()} /> : null))}
      <Columns>
        <Section title="Agents at work" action="All agents" onAction={() => go('AgentsModal')} flush>
          <StatFilter value={f} onChange={(k) => { setF(k); setLimit(8); }} options={[{ key: 'running', label: 'Working', count: live.length, tone: 'gold' }, { key: 'failed', label: 'Failed', count: failed.length, tone: 'danger' }, { key: 'all', label: 'Recent', count: runs.length, tone: 'muted' }]} />
          {shown.slice(0, limit).map((r, i) => <Row key={r.runId} first={!i} dotTone={runTone(r.status)} title={r.label || r.agentId || 'Agent'} sub={r.lastActivity?.label || (r.task || '').slice(0, 120)} valueSub={r.startedAt ? relTime(r.startedAt) : undefined} tags={[!isRunning(r) && { label: r.status, tone: runTone(r.status) }]} onPress={() => open('run', { runId: r.runId })} />)}
          {!shown.length ? <Empty text={f === 'running' ? 'No agent is working right now' : 'Nothing here'} icon="flash-off-outline" action={f === 'running' && hq.delegation.length ? 'Delegate' : undefined} onAction={f === 'running' && hq.delegation.length ? () => open('delegate', { tasks: hq.delegation }) : undefined} /> : null}
          {shown.length > limit ? <View style={{ padding: SPACE.sm }}><Actions items={[{ label: `Show all ${shown.length}`, onPress: () => setLimit(100) }]} /></View> : null}
        </Section>
        {approvals.length ? <Section title="Approvals" count={approvals.length || undefined} tone="warn" action="Review" onAction={() => go('ApprovalsModal')} flush>
          {approvals.slice(0, 5).map((a, i) => <Row key={a.id} first={!i} lines={2} icon="shield-checkmark-outline" tone="warn" title={a.title || a.summary || a.action || 'Approval'} sub={[a.agentId || a.requestedBy, a.createdAt && relTime(new Date(a.createdAt).getTime())].filter(Boolean).join(' · ')} onPress={() => go('ApprovalsModal')} />)}
        </Section> : null}
        <Section title="Goals" action="All goals" onAction={() => go('GoalsModal')} flush>
          {(openGoals.length ? openGoals : goals).slice(0, 4).map((g, i) => <Row key={g.id} first={!i} icon="flag-outline" tone={goalTone(g.status)} title={g.title || g.goal} sub={[String(g.status).replace(/_/g, ' '), g.agentId].filter(Boolean).join(' · ')} valueSub={g.updatedAt ? relTime(new Date(g.updatedAt).getTime()) : undefined} onPress={() => go('GoalsModal')} />)}
          {!goals.length ? <Empty text="No goals yet" hint="A goal keeps an agent working until the result is proven." icon="flag-outline" action="New goal" onAction={() => go('GoalsModal')} /> : null}
        </Section>
        <Section title="People" count={people.length || undefined} action="Manage" onAction={() => go('People')} flush>
          {people.slice(0, 8).map((p, i) => { const work = openWorkFor(hq.open, p); return <Row key={p.id} first={!i} avatar={p.name} title={p.name} sub={[p.role, p.availability].filter(Boolean).join(' · ')} value={work.length ? `${work.length}` : undefined} valueSub={work.length ? 'open tasks' : undefined} onPress={() => (work.length ? openList(`${p.name}’s work`, work.map(taskItem)) : go('People'))} />; })}
          {state.objectsAt && !people.length ? <Empty text="No people yet" icon="people-outline" action="Add" onAction={() => go('People')} /> : null}
        </Section>
      </Columns>
      <Section title="Agency workforce" flush>{[['Employees', 'id-card-outline', 'Profiles, roles and skills', 'employees'], ['Employee work', 'list-outline', 'Assigned work and schedules', 'employee-ops'], ['Work allocation', 'git-network-outline', 'Who is busy and who has room', 'allocation'], ['Reliability', 'pulse-outline', 'What failed and what recovered', 'reliability']].map(([title, icon, sub, section], i) => <Row key={section} first={!i} icon={icon} title={title} sub={sub} onPress={() => agency(section)} />)}</Section>
    </>
  );
}

const STATUS = { active: ['in sequence', 'gold'], done: ['all sent', 'muted'], recovered: ['recovered', 'ok'], stopped: ['stopped', 'warn'] };
/** All-time data starts in 1970 as empty days: drop them. */
export function trimSeries(rows = []) {
  const i = rows.findIndex((p) => p.value);
  return i < 0 ? [] : rows.slice(i).map((p) => p.value);
}

export function ActivityTab() {
  const { state, period, custom, open, openRecord, goTab, web, agency, leave, navigation } = useBiz();
  const range = periodRange(period, custom);
  const q = useQuery(`overview:${rangeKey(period, custom)}`, 'hub.overview', { from: range.from, to: range.to });
  const [f, setF] = useState('customers');
  const [limit, setLimit] = useState(10);
  const d = q.data;
  const done = state.progress?.events || [];
  const go = (route) => () => leave(() => navigation.navigate(route));
  const hub = (view, title) => () => (GROWTH.some((g) => g.key === view) ? open(view) : web(`/hub?view=${view}`, title));
  const todo = d?.setup?.filter((s) => !s.done) || [];
  const section = { revenue: () => goTab('money'), pipeline: () => goTab('pipeline'), contacts: () => goTab('clients', { view: 'contacts' }), clients: () => goTab('clients', { view: 'clients' }) };
  const events = f === 'customers' ? d?.recent || [] : [...done].sort((a, b) => b.at - a.at);
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}><PeriodChip /><T v="small" tone="muted" style={{ flex: 1 }}>{period === 'all' ? '' : 'Compared with the period before'}</T></View>
      {q.error ? <ErrorBar text={q.error} stale={Boolean(d)} onRetry={q.retry} /> : null}
      <KpiGrid>
        <Kpi label="New leads" loading={q.loading} value={d ? num(d.contacts.newInPeriod) : '–'} change={d && period !== 'all' ? delta(d.contacts.newInPeriod, d.contacts.newPrev) : undefined} sub={d ? `${num(d.contacts.leads)} open` : ''} trend={d ? <Spark data={trimSeries(d.series.leads)} /> : null} onPress={() => goTab('clients', { view: 'contacts', lifecycle: 'lead' })} />
        <Kpi label="Net revenue" loading={q.loading} value={d ? usd(d.revenue?.netCents ?? 0) : '–'} change={d?.revenuePrev && period !== 'all' ? delta(d.revenue?.netCents ?? 0, d.revenuePrev.netCents) : undefined} sub={d?.revenue ? `${num(d.revenue.chargeCount)} payments` : ''} trend={d ? <Spark data={trimSeries(d.series.revenue)} /> : null} onPress={() => goTab('money')} />
        <Kpi label="Emails sent" loading={q.loading} value={d ? num(d.email.sent) : '–'} change={d && period !== 'all' ? delta(d.email.sent, d.email.sentPrev) : undefined} sub={d ? `${d.email.sent ? pct(d.email.opened / d.email.sent) : '0%'} opened · ${num(d.email.replied)} replies` : ''} trend={d ? <Spark data={trimSeries(d.series.emails)} /> : null} onPress={hub('campaigns', 'Campaigns')} />
        <Kpi label="Page visitors" loading={q.loading} value={d ? num(d.tracking.visitors) : '–'} change={d && period !== 'all' ? delta(d.tracking.pageViews, d.tracking.pageViewsPrev) : undefined} sub={d ? `${num(d.tracking.submits)} form leads` : ''} trend={d ? <Spark data={trimSeries(d.series.pageViews)} /> : null} onPress={hub('tracking', 'Landing pages')} />
      </KpiGrid>
      <Columns>
        <Section title="What happened" flush>
          <StatFilter value={f} onChange={(k) => { setF(k); setLimit(10); }} options={[{ key: 'customers', label: 'Customers', count: d?.recent?.length }, { key: 'work', label: 'Work finished', count: done.length, tone: 'ok' }]} />
          {q.loading && f === 'customers' ? <View style={{ padding: SPACE.md }}><Loading rows={4} /></View> : null}
          {events.slice(0, limit).map((a, i) => (f === 'customers'
            ? <Row key={a.id} first={!i} lines={2} icon={activityIcon(a.type)} tone={activityTone(a.type)} title={a.subjectName || ACTIVITY_LABEL[a.type] || a.summary} sub={a.summary || ACTIVITY_LABEL[a.type]} valueSub={relTime(a.occurredAt)} onPress={['contact', 'deal', 'company', 'client'].includes(a.subjectType) ? () => openRecord(a.subjectType, a.subjectId) : undefined} />
            : <Row key={a.id || `${a.at}${i}`} first={!i} lines={2} icon="checkmark-done-outline" tone="ok" title={a.title} sub={EVENT_LABEL[a.kind] || a.kind} valueSub={relTime(a.at)} />))}
          {!events.length && !q.loading ? <Empty text="Nothing yet" hint={f === 'customers' ? 'Forms, emails, payments and stage moves appear here.' : 'Finished tasks, decisions and risks appear here.'} /> : null}
          {events.length > limit ? <View style={{ padding: SPACE.sm }}><Actions items={[{ label: 'Show more', onPress: () => setLimit(limit + 40) }]} /></View> : null}
        </Section>
        {d ? <Section title="Follow up" count={d.attention.rotting ? `${d.attention.rotting} stalled` : undefined} tone="warn" flush>{d.attention.dueActions.map((x, i) => <Row key={x.id} first={!i} icon="time-outline" tone={x.nextActionAt < Date.now() ? 'danger' : 'gold'} title={x.nextAction || 'Follow up'} sub={`${x.title} · ${x.stage} · ${relTime(x.nextActionAt)}`} value={x.valueCents ? usd(x.valueCents) : undefined} onPress={() => openRecord('deal', x.id)} />)}{!d.attention.dueActions.length ? <Empty text="No follow-ups due" hint="Set a next action on a deal and it shows here." /> : null}</Section> : null}
        {d ? <Section title="Hottest leads" action="All" onAction={() => goTab('clients', { view: 'contacts', contactSort: 'score' })} flush>{d.attention.hotLeads.map((c, i) => <Row key={c.id} first={!i} avatar={c.name} title={c.name} sub={c.email || c.lifecycle} value={c.score ? `${c.score}` : undefined} valueSub={c.score ? 'score' : undefined} onPress={() => openRecord('contact', c.id)} />)}{!d.attention.hotLeads.length ? <Empty text="No leads yet" icon="flame-outline" /> : null}</Section> : null}
        {d ? <Section title="Upcoming calls" action="Calendar" onAction={hub('bookings', 'Bookings')} flush>{d.bookings.next.map((b, i) => <Row key={b.id || i} first={!i} icon="calendar-outline" title={b.name} sub={`${b.offerName} · ${new Date(b.startsAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`} onPress={b.dealId ? () => openRecord('deal', b.dealId) : undefined} />)}{!d.bookings.next.length ? <Empty text="No calls booked" icon="calendar-outline" /> : null}</Section> : null}
        {d?.pipeline.bySource?.length ? <Section title="Where deals come from"><BarList rows={d.pipeline.bySource.map((s) => ({ label: s.label, value: s.deals, sub: s.won ? `${s.won} won` : undefined }))} format={num} /></Section> : null}
      </Columns>
      {todo.length ? <Section title="Finish setting up" count={`${d.setup.length - todo.length}/${d.setup.length}`} flush>{todo.map((s, i) => <Row key={s.id || s.label} first={!i} icon="ellipse-outline" tone="muted" title={s.label} onPress={section[s.section] || hub(s.section, s.label)} />)}</Section> : null}
      <Section title="Agency" flush>{[['Operations', 'business-outline', 'Delivery, invoices, employees and settings', () => agency('overview')], ['Daily plan', 'today-outline', 'Today across every client', go('AgencyDailyModal')], ['Org map', 'git-network-outline', 'Who reports to whom', go('AgencyTopologyModal')], ['Reports', 'document-text-outline', 'Written by your agents', go('ReportsModal')], ['Audit log', 'receipt-outline', 'Every change, with who made it', () => agency('activity')]].map(([title, icon, sub, onPress], i) => <Row key={title} first={!i} icon={icon} title={title} sub={sub} onPress={onPress} />)}</Section>
      <Section title="Growth tools" flush>{GROWTH.map((h, i) => <Row key={h.key} first={!i} icon={h.icon} title={h.label} sub={h.hint} onPress={() => open(h.key)} />)}</Section>
    </>
  );
}
