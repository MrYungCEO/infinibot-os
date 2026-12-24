/** Money: revenue with trend and change, breakdowns, invoices and what is owed, the ledger, and accounts. */
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Button, SPACE } from '../../ui-kit';
import { useBiz, useQuery } from './context';
import { Actions, BarIcon, Choices, Columns, Empty, ErrorBar, Facts, Kpi, KpiGrid, Loading, PillTabs, Row, SearchBar, Section, StatFilter, T } from './kit';
import { AreaChart, BarList, Cohorts, Spark, SplitBar } from './charts';
import { invoiceTone } from './sheets-hub';
import { accountState, reconcileText, useReconcile } from './sheets-money';
import { PROVIDER_LABEL, date, delta, invoiceStatus, ledgerNet, money, num, pct, periodLabel, periodRange, relTime } from './hub-model';

const usd = (v) => money(v, 'USD', { compact: true });
const TABS = [['overview', 'Overview'], ['breakdown', 'Breakdown'], ['invoices', 'Invoices'], ['ledger', 'Ledger'], ['accounts', 'Accounts']].map(([key, label]) => ({ key, label }));

export function PeriodChip() {
  const { open, period, custom } = useBiz();
  return <Button title={periodLabel(period, custom)} icon="calendar-outline" size="sm" variant="secondary" onPress={() => open('period')} accessibilityLabel={`Period: ${periodLabel(period, custom)}. Change`} />;
}
/** `from`/`to` move every second, so reads are keyed by the period instead. */
export const rangeKey = (period, custom) => (period === 'custom' ? `${custom?.from}-${custom?.to}` : period);
const openCustomer = (openRecord, c) => (c.clientId ? () => openRecord('client', c.clientId) : c.contactId ? () => openRecord('contact', c.contactId) : undefined);

export function MoneyTab() {
  const { open, ui, setUi, store, connected } = useBiz();
  const { period, custom } = useBiz();
  const tab = ui.money || 'overview';
  const accounts = useQuery('rev:accounts', 'hub.revenue.accounts.list', {}, { maxAge: 10_000 });
  const status = useQuery('rev:status', 'hub.revenue.syncStatus', {}, { maxAge: 4000 });
  const running = status.data?.running || [];
  const syncing = running.length > 0;
  useEffect(() => {
    if (!syncing || !connected) return undefined;
    const t = setInterval(() => store.invalidate(['rev:status', 'rev:accounts', 'rev:sum']), 6000);
    return () => clearInterval(t);
  }, [syncing, connected, store]);
  const range = periodRange(period, custom);
  const q = useQuery(`rev:sum:${rangeKey(period, custom)}`, 'hub.revenue.summary', { from: range.from, to: range.to }, { enabled: ['overview', 'breakdown', 'invoices'].includes(tab) });
  const list = accounts.data?.accounts || [];
  const go = (money_, extra) => setUi({ money: money_, ...extra });
  const body = {
    overview: () => <Overview s={q.data} go={go} />, breakdown: () => <Breakdown s={q.data} go={go} />, invoices: () => <Invoices ar={q.data.arAging} />,
    ledger: () => <Ledger />, accounts: () => <Accounts list={list} running={running} />,
  }[tab];
  const needsSummary = tab !== 'ledger' && tab !== 'accounts';
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', marginHorizontal: -SPACE.md, marginBottom: -4 }}>
        <PillTabs small style={{ flex: 1 }} label="Money sections" value={tab} onChange={(k) => go(k)} tabs={TABS} />
      </View>
      {tab === 'accounts' ? null : <View style={{ flexDirection: 'row', alignItems: 'center', gap: SPACE.sm }}><PeriodChip /><T v="small" tone="muted" lines={1} style={{ flex: 1 }}>{syncing ? `Syncing ${running.length} account${running.length > 1 ? 's' : ''}…` : period === 'all' ? '' : `${date(range.from)} – ${date(range.to)}`}</T><BarIcon icon="add-circle-outline" label="Log income" onPress={() => open('income')} /></View>}
      {accounts.error ? <ErrorBar text={accounts.error} stale={Boolean(accounts.data)} onRetry={accounts.retry} /> : null}
      {accounts.data && !list.length ? <Section title="Connect your revenue"><T v="small" tone="muted">Link Whop and Stripe. Every payment, refund and subscription is imported and tied to its customer. Read-only: nothing is changed there.</T><View style={{ height: SPACE.md }} /><Button title="Connect Whop or Stripe" onPress={() => open('connect')} /></Section> : null}
      {needsSummary && q.error ? <ErrorBar text={q.error} stale={Boolean(q.data)} onRetry={q.retry} /> : null}
      {needsSummary && !q.data ? (q.error ? null : <Loading rows={5} />) : body()}
    </>
  );
}

function Overview({ s, go }) {
  const { period, openRecord } = useBiz();
  const all = useQuery('rev:sum:all', 'hub.revenue.summary', {}, { maxAge: 60_000, enabled: period !== 'all' });
  const prev = s.previousPeriod;
  const ch = (k, cur) => (prev && period !== 'all' ? delta(cur, prev[k]) : undefined);
  const series = (k) => <Spark data={(s.byTime.daily.length > 60 ? s.byTime.weekly : s.byTime.daily).slice(-60).map((p) => p[k])} />;
  const ledger = (ledgerType) => () => go('ledger', { ledgerType });
  const cohorts = ((period === 'all' ? s : all.data)?.cohorts || []).slice(-12).map((c) => ({ cohort: c.cohort, size: c.customers, cells: c.cells.map((x) => (c.customers ? x.retained / c.customers : null)) }));
  const grain = s.byTime.daily.length <= 62 ? s.byTime.daily : s.byTime.weekly.length <= 60 ? s.byTime.weekly : s.byTime.monthly;
  return (
    <>
      <KpiGrid>
        <Kpi label="Net revenue" value={usd(s.netCents)} tone="gold" change={ch('netCents', s.netCents)} sub={period === 'all' ? 'after fees and refunds' : 'vs before'} trend={series('netCents')} onPress={ledger('')} />
        <Kpi label="Gross revenue" value={usd(s.grossCents)} change={ch('grossCents', s.grossCents)} sub={`${num(s.chargeCount)} payments`} trend={series('grossCents')} onPress={ledger('charge')} />
      </KpiGrid>
      <KpiGrid min={115} max={6}>
        <Kpi label="MRR" value={usd(s.mrrCents)} change={ch('mrrCents', s.mrrCents)} sub={`${usd(s.arrCents)}/yr`} onPress={() => go('breakdown')} />
        <Kpi label="Owed to you" value={usd(s.arAging.totalCents)} tone={s.arAging.overdueCents ? 'danger' : 'text'} sub={`${usd(s.arAging.overdueCents)} overdue`} onPress={() => go('invoices', { ar: 'open' })} />
        <Kpi label="Fees" value={usd(s.feeCents)} goodUp={false} change={ch('feeCents', s.feeCents)} onPress={ledger('charge')} />
        <Kpi label="Refunds" value={usd(s.totals.refundsCents)} goodUp={false} change={ch('refundsCents', s.totals.refundsCents)} onPress={ledger('refund')} />
        <Kpi label="Disputes" value={usd(s.totals.disputesLostCents)} goodUp={false} change={ch('disputesLostCents', s.totals.disputesLostCents)} onPress={ledger('dispute')} />
        <Kpi label="Subscribers" value={num(s.activeSubscribers ?? s.activeSubscriptions)} sub={`churn ${pct(s.churnRate, 1)}`} onPress={() => go('breakdown')} />
      </KpiGrid>
      {s.totals.unconvertedCount ? <T v="small" tone="muted">{num(s.totals.unconvertedCount)} payments in other currencies have no dollar value from the provider and are not in these totals.</T> : null}
      <Columns>
        <Section title="Net revenue"><AreaChart points={grain.map((p) => ({ label: p.period, value: p.netCents }))} format={usd} label="Net revenue over time" empty="No payments in this period." /></Section>
        <Section title="By project" action="Products" onAction={() => go('breakdown')}><SplitBar parts={topParts(s.byProject.map((p) => ({ label: p.project, value: Math.max(0, p.grossCents) })))} format={usd} /></Section>
        <Section title="Where it comes from" action="Compare" onAction={() => go('breakdown')}><BarList rows={s.byRevenueSource.map((r) => ({ label: r.source, value: r.grossCents, sub: `${num(r.count)} payments` }))} format={usd} /></Section>
        <Section title="Recurring and one-time"><SplitBar parts={[{ label: 'Recurring', value: s.revenueMix.recurringCents }, { label: 'One-time', value: s.revenueMix.oneTimeCents }]} format={usd} />
          <View style={{ height: SPACE.sm }} /><Facts items={[{ label: 'Average order', value: money(s.totals.avgOrderCents), mono: true }, { label: 'Lifetime value', value: money(s.ltv.cents), mono: true }, { label: 'Customers', value: `${num(s.totals.customers)} · ${num(s.totals.newCustomers)} new` }]} /></Section>
        <Section title="Top customers" flush>{s.topCustomers.length ? s.topCustomers.slice(0, 6).map((c, i) => <Row key={c.key} first={!i} avatar={c.name || c.email || 'Customer'} title={c.name || c.email || 'Customer'} sub={`${c.count} payment${c.count === 1 ? '' : 's'}`} value={money(c.grossCents)} onPress={openCustomer(openRecord, c)} />) : <Empty text="No customers in this period" icon="person-outline" />}</Section>
        <Section title="Who pays again">{all.loading && period !== 'all' ? <Loading rows={3} /> : <Cohorts rows={cohorts} />}</Section>
      </Columns>
    </>
  );
}
/** At most five named parts and one "Other", so the bar stays readable. */
export function topParts(rows) {
  const list = rows.filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  return list.length <= 6 ? list : [...list.slice(0, 5), { label: 'Other', value: list.slice(5).reduce((a, r) => a + r.value, 0) }];
}

function Breakdown({ s, go }) {
  const { state, openRecord, open } = useBiz();
  const reconcile = useReconcile();
  const [grain, setGrain] = useState('monthly');
  const [limit, setLimit] = useState(12);
  const owed = {};
  for (const i of s.arAging.invoices) if (i.clientId) owed[i.clientId] = (owed[i.clientId] || 0) + i.balanceCents;
  return (
    <Columns>
      <Section title="Net over time"><Choices options={['daily', 'weekly', 'monthly'].map((k) => ({ key: k, label: k }))} value={grain} onChange={setGrain} /><View style={{ height: SPACE.sm }} /><AreaChart points={s.byTime[grain].map((p) => ({ label: p.period, value: p.netCents }))} format={usd} label={`Net revenue, ${grain}`} empty="No revenue in this period." /></Section>
      <Section title="Project and brand" action="Change mapping" onAction={() => open('mapping')}><BarList rows={s.byProject.map((r) => ({ label: r.project, value: r.grossCents, sub: `${num(r.count)} sales` }))} format={usd} /></Section>
      <Section title="Gross to net, by source" flush>{s.byRevenueSource.map((r, i) => {
        const rec = state.cache[`recon:${r.accountId}`]?.data;
        const local = ['invoice', 'legacy', 'manual'].includes(r.provider);
        return (
          <View key={`${r.accountId}${r.source}`}>
            <Row first={!i} title={r.source} sub={`${num(r.count)} payments`} value={money(r.netCents)} valueSub="net" tags={[local ? { label: 'our ledger', tone: 'ok' } : rec ? { label: reconcileText(rec), tone: rec.ok ? 'ok' : 'warn' } : null]} right={local || rec ? undefined : <Button title="Check" size="sm" variant="ghost" disabled={Boolean(state.busy['act:hub.revenue.reconcile'])} onPress={() => reconcile(r.accountId)} accessibilityLabel={`Check ${r.source} against the provider`} />} />
            <T v="caption" tone="faint" style={{ paddingHorizontal: SPACE.md, paddingBottom: 10, marginTop: -4 }}>{money(r.grossCents)} gross · {money(r.refundsCents)} refunds · {money(r.feesCents)} fees</T>
          </View>
        );
      })}{!s.byRevenueSource.length ? <Empty text="No payments in this period" icon="cash-outline" /> : null}</Section>
      <Section title="Product and plan" flush>{s.byProductPlan.slice(0, limit).map((r, i) => <Row key={`${r.product}${r.plan}${i}`} first={!i} title={r.product} sub={[r.plan, `${num(r.count)} sales`].filter(Boolean).join(' · ')} value={money(r.grossCents)} onPress={() => go('ledger', { ledgerQ: r.product, ledgerType: 'charge' })} />)}{s.byProductPlan.length > limit ? <Button title={`Show all ${s.byProductPlan.length}`} variant="ghost" onPress={() => setLimit(500)} /> : null}{!s.byProductPlan.length ? <Empty text="No sales in this period" icon="pricetags-outline" /> : null}</Section>
      <Section title="Customers and what they owe" flush>{s.topCustomers.map((c, i) => <Row key={c.key} first={!i} title={c.name || c.email || 'Customer'} sub={`${c.count} payment${c.count === 1 ? '' : 's'}`} value={money(c.grossCents)} tags={[owed[c.clientId] > 0 && { label: `${money(owed[c.clientId])} owed`, tone: 'warn' }]} onPress={openCustomer(openRecord, c)} />)}</Section>
    </Columns>
  );
}

const late = (i) => i.open && i.daysOverdue > 0;
function Invoices({ ar }) {
  const { ui, setUi, openRecord, agency } = useBiz();
  const f = ui.ar || 'all';
  const [limit, setLimit] = useState(40);
  const [q, setQ] = useState('');
  const match = { all: () => true, open: (i) => i.open, late, paid: (i) => !i.open }[f] || ((i) => i.open && i.bucket === f);
  const rows = ar.invoices.filter(match).filter((i) => `${i.number} ${i.client}`.toLowerCase().includes(q.toLowerCase()));
  const count = (fn) => ar.invoices.filter(fn).length;
  return (
    <>
      <KpiGrid>
        <Kpi label="Owed to you" value={usd(ar.totalCents)} tone="gold" sub={`${count((i) => i.open)} open invoices`} onPress={() => setUi({ ar: 'open' })} />
        <Kpi label="Overdue" value={usd(ar.overdueCents)} tone={ar.overdueCents ? 'danger' : 'ok'} sub={`${count(late)} past due`} onPress={() => setUi({ ar: 'late' })} />
      </KpiGrid>
      <Actions items={[{ label: 'New invoice', icon: 'add', primary: true, onPress: () => agency('finance', { composeFor: '' }) }, { label: 'Record payment, PDF, void', icon: 'receipt-outline', onPress: () => agency('finance') }]} />
      <Section title="How late it is"><BarList rows={ar.buckets.map((b) => ({ label: b.label, value: b.cents, sub: `${b.count} invoice${b.count === 1 ? '' : 's'}`, onPress: () => setUi({ ar: b.id }) }))} format={usd} empty="Every invoice is settled." /></Section>
      <StatFilter bleed value={f} onChange={(k) => setUi({ ar: k })} options={[{ key: 'all', label: 'All', count: ar.invoices.length }, { key: 'open', label: 'Open', count: count((i) => i.open), tone: 'gold' }, { key: 'late', label: 'Overdue', count: count(late), tone: 'danger' }, { key: 'paid', label: 'Closed', count: count((i) => !i.open), tone: 'ok' }, ...(ar.buckets.some((b) => b.id === f) ? [{ key: f, label: ar.buckets.find((b) => b.id === f).label }] : [])]} />
      {ar.invoices.length > 8 ? <SearchBar value={q} onChange={setQ} placeholder="Search invoice or client" /> : null}
      <Section flush>
        {rows.slice(0, limit).map((i, n) => <Row key={i.invoiceId} first={!n} icon="receipt-outline" tone={late(i) ? 'danger' : invoiceTone(i.status)} title={i.client} sub={`${i.number} · ${i.dueAt ? `due ${date(i.dueAt)}` : 'no due date'}`} value={money(i.open ? i.balanceCents : i.totalCents, i.currency)} valueSub={i.open && i.paidCents ? `of ${money(i.totalCents, i.currency)}` : undefined}
          tags={[{ label: late(i) ? `${invoiceStatus(i)} · ${i.daysOverdue}d` : invoiceStatus(i), tone: late(i) ? 'danger' : invoiceTone(i.status) }]} onPress={i.clientId ? () => openRecord('client', i.clientId) : undefined} />)}
        {!rows.length ? <Empty text={ar.invoices.length ? 'No invoices here' : 'No client invoices yet'} icon="receipt-outline" /> : null}
        {rows.length > limit ? <Button title={`Show more of ${rows.length}`} variant="ghost" onPress={() => setLimit(limit + 60)} /> : null}
      </Section>
    </>
  );
}

function Ledger() {
  const { ui, setUi, period, custom, openRecord } = useBiz();
  const { ledgerType: type = '', ledgerQ: q = '' } = ui;
  const [limit, setLimit] = useState(100);
  const range = periodRange(period, custom);
  const r = useQuery(`rev:ledger:${JSON.stringify([q, type, rangeKey(period, custom), limit])}`, 'hub.revenue.ledger', { q: q || undefined, type: type || undefined, from: range.from, to: range.to, limit });
  const rows = r.data?.rows || [];
  return (
    <>
      <SearchBar value={q} onChange={(ledgerQ) => setUi({ ledgerQ })} placeholder="Search email, name or product" />
      <StatFilter bleed value={type} onChange={(ledgerType) => setUi({ ledgerType })} options={[['', 'All'], ['charge', 'Payments'], ['invoice', 'Invoices'], ['refund', 'Refunds'], ['dispute', 'Disputes']].map(([key, label]) => ({ key, label, count: key === type && r.data ? num(r.data.total) : undefined }))} />
      {r.error ? <ErrorBar text={r.error} stale={Boolean(r.data)} onRetry={r.retry} /> : null}
      {r.loading ? <Loading rows={6} /> : (
        <Section flush>
          {rows.map((t, i) => { const bad = t.type === 'refund' || t.type === 'dispute'; return <Row key={t.id} first={!i} icon={bad ? 'return-down-back-outline' : 'card-outline'} tone={bad ? 'danger' : t.status === 'succeeded' ? 'ok' : 'muted'} title={t.customerName || t.customerEmail || 'Unknown customer'} sub={[date(t.occurredAt), t.productName].filter(Boolean).join(' · ')} value={money(ledgerNet(t), t.currency)} valueTone={bad ? 'danger' : 'text'} valueSub={t.feeCents ? `${money(t.feeCents, t.currency)} fee` : undefined} tags={[t.type !== 'charge' && { label: t.type, tone: bad ? 'danger' : 'info' }, t.status !== 'succeeded' && { label: t.status, tone: 'warn' }]} onPress={t.contactId ? () => openRecord('contact', t.contactId) : undefined} />; })}
          {!rows.length && !r.error ? <Empty text="Nothing in this period" icon="cash-outline" /> : null}
          {(r.data?.total || 0) > rows.length ? <Button title={`Show more of ${num(r.data.total)}`} variant="ghost" loading={r.refreshing} onPress={() => setLimit(limit + 200)} /> : null}
        </Section>
      )}
    </>
  );
}

function Accounts({ list, running }) {
  const { open, openRecord } = useBiz();
  return (
    <>
      <Section flush>{list.map((a, i) => <Row key={a.id} first={!i} icon={a.provider === 'stripe' ? 'card-outline' : 'storefront-outline'} title={a.label} sub={`${PROVIDER_LABEL[a.provider] || a.provider} · synced ${relTime(a.lastSyncAt)}`} value={num(a.counts.txns.charge ?? 0)} valueSub="payments" tags={[accountState(a, running.includes(a.id))]} onPress={() => openRecord('account', a.id)} />)}</Section>
      <Actions items={[{ label: 'Connect account', icon: 'add', primary: true, onPress: () => open('connect') }, { label: 'Product to project', icon: 'pricetags-outline', onPress: () => open('mapping') }, { label: 'Log income', icon: 'cash-outline', onPress: () => open('income') }]} />
    </>
  );
}
