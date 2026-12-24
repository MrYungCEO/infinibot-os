/**
 * Money, business and create sheets: period, revenue accounts, project
 * mapping, log income, switch business, top priorities, new project, and the
 * create menu. Mirrors web business-hub/sections/revenue.ts and business.ts.
 */
import React, { useState } from 'react';
import { View } from 'react-native';

import { Button, Card, Field } from '../../ui-kit';
import { useBiz, useQuery } from './context';
import { Actions, BarIcon, Choices, DateRow, Empty, ErrorBar, Facts, Loading, Pane, Row, SearchBar, T, Tag } from './kit';
import { SheetFrame, WideButton, styles as frame } from './sheet-frame';
import { useConfirm } from './sheets-hub';
import { CONFIRM, PERIODS, PROVIDER_LABEL, REVENUE_PROJECTS, fromDay, money, num, parseMoney, relTime, toDay } from './hub-model';

const REV = ['rev', 'overview'];
export const MAX_PRIORITIES = 5;

export function PeriodPage() {
  const { period, custom, setPeriod, back } = useBiz();
  const [from, setFrom] = useState(toDay(custom?.from));
  const [to, setTo] = useState(toDay(custom?.to));
  const ok = from && to && from < to;
  return (
    <SheetFrame title="Period" subtitle="Used by the money, overview and activity numbers.">
      <View>{PERIODS.filter((p) => p.key !== 'custom').map((p, i) => <Row key={p.key} first={!i} title={p.label} selected={period === p.key} onPress={() => { setPeriod(p.key); back(); }} />)}</View>
      <Pane title="Custom range">
        <DateRow label="From" value={from} onChange={setFrom} /><DateRow label="To" value={to} onChange={setTo} />
        {from && to && !ok ? <T v="small" tone="danger">The end date must be after the start date.</T> : null}
        <Button title="Use this range" variant="secondary" disabled={!ok} onPress={() => { setPeriod('custom', { from: fromDay(from), to: fromDay(to) + 86_399_999 }); back(); }} />
      </Pane>
    </SheetFrame>
  );
}

const syncStep = { charges: 'payments' };
/** Reconcile result kept in the hub cache, so the Money tab shows it too. */
export function useReconcile() {
  const { store } = useBiz();
  return async (accountId) => {
    const r = await store.act('hub.revenue.reconcile', { accountId }, (x) => (x.ok ? 'Ledger matches the provider' : 'Ledger differs, see the account'));
    if (r) store.set((s) => ({ cache: { ...s.cache, [`recon:${accountId}`]: { at: Date.now(), data: r } } }));
  };
}
export function reconcileText(rec) {
  if (rec.ok) return 'Matches the provider';
  if (rec.diff?.gross != null) return `Differs by ${money(Math.abs(rec.diff.gross))}`;
  return `${num(Math.abs(rec.diff?.count ?? 0))} payments differ`;
}
export function accountState(a, running) {
  if (running) return { label: 'syncing', tone: 'gold' };
  if (a.status === 'error' || a.sync.some((s) => s.lastError)) return { label: 'error', tone: 'danger' };
  return a.sync.some((s) => !s.backfillDone) ? { label: 'history still importing', tone: 'warn' } : { label: 'up to date', tone: 'ok' };
}
export function AccountPage({ id }) {
  const { store, state, back, web } = useBiz();
  const confirm = useConfirm();
  const reconcile = useReconcile();
  const q = useQuery('rev:accounts', 'hub.revenue.accounts.list', {}, { maxAge: 10_000 });
  const status = useQuery('rev:status', 'hub.revenue.syncStatus', {}, { maxAge: 4000 });
  const a = q.data?.accounts?.find((x) => x.id === id);
  if (!a) return <SheetFrame title="Revenue account">{q.error ? <ErrorBar text={q.error} onRetry={q.retry} /> : q.data ? <Empty text="This account is no longer connected." /> : <Loading />}</SheetFrame>;
  const running = Boolean(status.data?.running?.includes(id));
  const rec = state.cache[`recon:${id}`]?.data;
  const legacy = a.provider === 'legacy';
  const t = a.counts.txns;
  const problem = a.lastError || a.sync.find((s) => s.lastError)?.lastError;
  return (
    <SheetFrame eyebrow={PROVIDER_LABEL[a.provider] || a.provider} title={a.label} subtitle={a.companyRef} tags={<Tag {...accountState(a, running)} />}>
      {problem ? <ErrorBar text={problem} /> : null}
      {legacy ? null : <Actions items={[
        { label: 'Sync now', icon: 'refresh', disabled: running, busy: Boolean(state.busy['act:hub.revenue.sync']), onPress: () => store.act('hub.revenue.sync', { accountId: id, mode: 'incremental' }, 'Sync started', REV) },
        { label: 'Reconcile', icon: 'shield-checkmark-outline', busy: Boolean(state.busy['act:hub.revenue.reconcile']), onPress: () => reconcile(id) },
        { label: 'Re-import history', icon: 'cloud-download-outline', disabled: running, onPress: () => confirm(CONFIRM.backfill(), () => store.act('hub.revenue.sync', { accountId: id, mode: 'backfill' }, 'Full re-import started', REV).then(Boolean)) },
      ]} />}
      {rec ? <Facts items={[{ label: 'Check', value: reconcileText(rec), tone: rec.ok ? 'ok' : 'warn' }, { label: 'Provider', value: `${num(rec.provider.count)} payments${rec.provider.gross != null ? ` · ${money(rec.provider.gross)}` : ''}` }, { label: 'Ledger', value: `${num(rec.ledger.count)} payments · ${money(rec.ledger.gross)}` }]} /> : null}
      <Facts items={[
        { label: 'Payments', value: num(t.charge ?? 0), mono: true }, { label: 'Refunds', value: num(t.refund ?? 0), mono: true }, { label: 'Disputes', value: num(t.dispute ?? 0), mono: true },
        { label: 'Subscriptions', value: num(a.counts.subscriptions), mono: true }, { label: 'Last sync', value: relTime(a.lastSyncAt) },
        { label: 'Key', value: /^env/.test(a.keyKind) ? `from ${a.keyRefName ?? a.keyKind}` : a.keyKind }, legacy ? null : { label: 'Instant updates', value: a.hasWebhookSecret ? 'On' : 'No webhook secret yet' },
      ]} />
      {a.sync.length ? <><T v="h3">What has been read</T><View>{a.sync.map((s, i) => <Row key={s.object} first={!i} title={syncStep[s.object] || s.object.replace(/_/g, ' ')} sub={s.lastError || (s.lastRunAt ? `last read ${relTime(s.lastRunAt)}` : '')} value={num(s.fetched)} tags={s.backfillDone ? [] : [{ label: 'importing', tone: 'warn' }]} />)}</View></> : null}
      {legacy ? null : <Button title="Webhook address (web)" variant="ghost" onPress={() => web('/hub?view=revenue', 'Revenue')} />}
      <Button title="Disconnect" variant="danger" onPress={() => confirm(CONFIRM.disconnect(a.label), async () => { if (!await store.act('hub.revenue.accounts.remove', { id }, 'Disconnected', REV)) return false; back(); return true; })} />
    </SheetFrame>
  );
}

export function ConnectPage() {
  const { store, state, back } = useBiz();
  const disc = useQuery('rev:discover', 'hub.revenue.accounts.discover', {}, { maxAge: 30_000 });
  const [v, setV] = useState({ provider: 'whop', mode: 'paste', label: '', companyRef: '', secret: '', secretRef: '', webhookSecret: '' });
  const set = (k) => (x) => setV((p) => ({ ...p, [k]: x }));
  const whop = v.provider === 'whop';
  const busy = Boolean(state.busy['act:hub.revenue.accounts.connect']);
  const connect = async (params) => { if (await store.act('hub.revenue.accounts.connect', params, 'Connected. Importing every payment since day one', REV)) back(); };
  const found = (disc.data?.candidates ?? []).filter((c) => !c.alreadyConnected);
  const key = v.mode === 'paste' ? v.secret.trim() : v.secretRef.trim();
  const secure = { secureTextEntry: true, autoCapitalize: 'none', autoCorrect: false, autoComplete: 'off' };
  return (
    <SheetFrame title="Connect revenue" subtitle="Read-only. InfiniBot never creates, changes or refunds anything on Whop or Stripe." footer={<WideButton title="Connect and import history"  loading={busy} disabled={!v.label.trim() || !key}
      onPress={() => connect({ provider: v.provider, label: v.label.trim(), companyRef: (whop && v.companyRef.trim()) || undefined, secret: v.mode === 'paste' ? key : undefined, secretRef: v.mode === 'ref' ? key : undefined, webhookSecret: v.webhookSecret.trim() || undefined })} />}>
      {disc.loading ? <T v="small" tone="muted">Looking for accounts on your gateway…</T> : null}
      {found.length ? <><T v="h3">Found on your gateway</T><View>{found.map((c, i) => <Row key={c.fingerprint} first={!i} title={`${PROVIDER_LABEL[c.provider]} · ${c.label}`} lines={2} sub={c.companyConnected ? 'This company is already connected with another key' : `key ${c.fingerprint} · ${c.sources.map((s) => s.detail).join(', ')}`} right={<Button title="Connect" size="sm" variant="secondary" disabled={Boolean(c.companyConnected) || busy} onPress={() => connect({ candidate: c.fingerprint })} accessibilityLabel={`Connect ${c.label}`} />} />)}</View></> : null}
      <Choices label="Provider" options={[{ key: 'whop', label: 'Whop' }, { key: 'stripe', label: 'Stripe' }]} value={v.provider} onChange={set('provider')} />
      <Field label="Label" value={v.label} onChangeText={set('label')} placeholder={whop ? 'My store (Whop)' : 'Main Stripe'} />
      {whop ? <Field label="Company ID" value={v.companyRef} onChangeText={set('companyRef')} placeholder="biz_…" autoCapitalize="none" /> : null}
      <Choices label="Key" options={[{ key: 'paste', label: 'Paste key' }, { key: 'ref', label: 'Read from an env file' }]} value={v.mode} onChange={set('mode')} />
      {v.mode === 'paste' ? <Field label={whop ? 'Whop API key' : 'Stripe restricted key (read-only)'} value={v.secret} onChangeText={set('secret')} placeholder={whop ? 'apik_…' : 'rk_live_…'} {...secure} />
        : <Field label="Key reference" value={v.secretRef} onChangeText={set('secretRef')} autoCapitalize="none" autoCorrect={false} placeholder="env:STRIPE_API_KEY" helper="The key is read at sync time and never copied. env-file:/path/.env#NAME also works." />}
      <Field label="Webhook signing secret (optional)" value={v.webhookSecret} onChangeText={set('webhookSecret')} {...secure} />
      <T v="small" tone="muted">{whop ? 'A company API key reads the full history.' : 'Create a restricted key with read access to Charges, Invoices, Subscriptions, Refunds, Disputes, Payouts and Balance.'}</T>
    </SheetFrame>
  );
}

export function MappingPage() {
  const { store, state } = useBiz();
  const r = useQuery('rev:mappings', 'hub.revenue.projectMappings.list', {}, { maxAge: 30_000 });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null);
  const [limit, setLimit] = useState(60);
  const rows = r.data?.projects ?? [];
  const source = (m) => (m.sourceProvider === 'whop' ? `Whop · ${m.sourceLabel}` : m.sourceLabel);
  const shown = rows.filter((m) => `${m.productName} ${source(m)} ${m.project}`.toLowerCase().includes(q.trim().toLowerCase()));
  const save = async (m, project) => { if (await store.act('hub.revenue.projectMappings.set', { accountId: m.accountId, productId: m.productId ?? undefined, productName: m.productName, project }, 'Project mapping saved', ['rev:mappings', 'rev:sum'])) setOpen(null); };
  return (
    <SheetFrame title="Product to project" subtitle={r.data ? `${num(rows.length)} products · ${num(rows.filter((m) => m.explicit).length)} set by you` : 'Which project each sale counts towards'}>
      {r.error ? <ErrorBar text={r.error} onRetry={r.retry} /> : null}
      <SearchBar value={q} onChange={setQ} placeholder="Search product, source or project" />
      {r.loading ? <Loading /> : null}
      <View>{shown.slice(0, limit).map((m, i) => (
        <View key={m.key}>
          <Row first={!i} title={m.productName} lines={2} sub={source(m)} tags={[{ label: m.project, tone: m.explicit ? 'gold' : 'muted' }, m.explicit && { label: 'set by you' }]} onPress={() => setOpen(open === m.key ? null : m.key)} right={<BarIcon icon={open === m.key ? 'chevron-up' : 'create-outline'} label={`Change project of ${m.productName}`} onPress={() => setOpen(open === m.key ? null : m.key)} />} />
          {open === m.key ? <View style={{ paddingBottom: 12 }}><Choices options={REVENUE_PROJECTS.map((p) => ({ key: p, label: p }))} value={m.project} disabled={Boolean(state.busy['act:hub.revenue.projectMappings.set'])} onChange={(p) => save(m, p)} /></View> : null}
        </View>
      ))}</View>
      {shown.length > limit ? <Button title={`Show more of ${shown.length}`} variant="ghost" onPress={() => setLimit(limit + 100)} /> : null}
      {r.data && !shown.length ? <Empty text={rows.length ? 'No products match' : 'Products appear after the first sync.'} icon="pricetags-outline" /> : null}
    </SheetFrame>
  );
}

const SOURCES = ['custom', 'cash', 'bank'];
export function IncomePage() {
  const { store, state, back, business } = useBiz();
  const [v, setV] = useState({ amount: '', source: 'custom', description: '', date: toDay(Date.now()) });
  const set = (k) => (x) => setV((p) => ({ ...p, [k]: x }));
  const cents = parseMoney(v.amount);
  const save = async () => { if (await store.act('business.income.log', { amount: cents / 100, source: v.source, description: v.description.trim(), date: new Date(fromDay(v.date)).toISOString(), businessId: business?.id }, 'Income logged', ['rev', 'overview'])) back(); };
  return (
    <SheetFrame title="Log income" subtitle={business ? `Recorded for ${business.name}` : undefined} footer={<WideButton title="Log income"  disabled={!(cents > 0)} loading={Boolean(state.busy['act:business.income.log'])} onPress={save} />}>
      <Field label="Amount (USD)" value={v.amount} onChangeText={set('amount')} keyboardType="decimal-pad" mono autoFocus placeholder="0.00" />
      <Choices label="Source" options={SOURCES.map((s) => ({ key: s, label: s }))} value={v.source} onChange={set('source')} />
      <Field label="Description" value={v.description} onChangeText={set('description')} placeholder="What was it for?" />
      <DateRow label="Date" value={v.date} onChange={set('date')} clearable={false} />
    </SheetFrame>
  );
}

// ── Business ──────────────────────────────────────────────────────
export function SwitcherPage() {
  const { store, state, businesses, business, back, leave, navigation } = useBiz();
  const confirm = useConfirm();
  const [name, setName] = useState(null);
  const busy = Boolean(state.busy['act:business.setActive'] || state.busy['act:business.create']);
  const FRESH = ['biz', 'overview', 'rev'];
  return (
    <SheetFrame title="Your businesses">
      {businesses.error ? <ErrorBar text={businesses.error} onRetry={businesses.retry} /> : null}
      {businesses.loading ? <Loading rows={2} /> : null}
      {businesses.data && !businesses.data.businesses.length ? <Empty text="No businesses yet" hint="Add one and your agents know who you are and what you sell." icon="briefcase-outline" /> : null}
      <View accessibilityRole="radiogroup">{(businesses.data?.businesses || []).map((b, i) => <Row key={b.id} first={!i} avatar={b.name} title={b.name} sub={[b.industry, b.tagline].filter(Boolean).join(' · ')} tags={[b.id === business?.id && { label: 'active', tone: 'gold' }]} busy={busy && b.id !== business?.id}
        onPress={async () => { if (b.id === business?.id) back(); else if (await store.act('business.setActive', { id: b.id }, `Switched to ${b.name}`, FRESH)) back(); }} right={<BarIcon icon="trash-outline" label={`Delete ${b.name}`} onPress={() => confirm(CONFIRM.deleteBusiness(b.name), () => store.act('business.delete', { id: b.id }, `${b.name} deleted`, FRESH).then(Boolean))} />} />)}</View>
      {name === null ? <Actions items={[{ label: 'Add business', icon: 'add', onPress: () => setName('') }, business && { label: 'Profile, brand and AI context', icon: 'settings-outline', onPress: () => leave(() => navigation.navigate('BusinessProfile')) }]} />
        : <Pane title="New business"><Field label="Name" value={name} onChangeText={setName} autoFocus autoCapitalize="words" /><View style={frame.fields}><WideButton title="Cancel" variant="ghost"  onPress={() => setName(null)} /><WideButton title="Create"  disabled={!name.trim()} loading={busy} onPress={async () => { if (await store.act('business.create', { name: name.trim() }, `${name.trim()} created`, FRESH)) back(); }} /></View></Pane>}
    </SheetFrame>
  );
}

/** Up to five pinned projects, in order. */
export function PrioritiesPage() {
  const { state, hq, priorities, savePriorities } = useBiz();
  const [q, setQ] = useState('');
  const busy = Boolean(state.busy['act:business.priorities.set']);
  const full = priorities.length >= MAX_PRIORITIES;
  const move = (i, by) => { const n = [...priorities]; const [x] = n.splice(i, 1); n.splice(i + by, 0, x); savePriorities(n); };
  const free = state.projects.filter((p) => !priorities.includes(p.id) && (p.name || '').toLowerCase().includes(q.toLowerCase()));
  return (
    <SheetFrame title="Top priorities" subtitle={`${priorities.length} of ${MAX_PRIORITIES} pinned. The first matters most.`}>
      {priorities.length ? <View>{priorities.map((id, i) => <Row key={id} first={!i} title={`${i + 1}. ${hq.projectName(id)}`} sub={`${hq.projectStats(id).open} open tasks`} right={<View style={{ flexDirection: 'row' }}>
        {i ? <BarIcon icon="arrow-up" label={`Move ${hq.projectName(id)} up`} busy={busy} onPress={() => move(i, -1)} /> : null}{i < priorities.length - 1 ? <BarIcon icon="arrow-down" label={`Move ${hq.projectName(id)} down`} busy={busy} onPress={() => move(i, 1)} /> : null}
        <BarIcon icon="close" label={`Unpin ${hq.projectName(id)}`} busy={busy} onPress={() => savePriorities(priorities.filter((x) => x !== id))} /></View>} />)}</View> : null}
      <T v="h3">Add a project</T>
      {full ? <T v="small" tone="muted">Remove one to add another.</T> : <><SearchBar value={q} onChange={setQ} placeholder="Search projects" /><View>{free.slice(0, 30).map((p, i) => <Row key={p.id} first={!i} title={p.name} sub={p.status} right={<BarIcon icon="add" label={`Pin ${p.name}`} busy={busy} onPress={() => savePriorities([...priorities, p.id])} />} />)}</View></>}
    </SheetFrame>
  );
}

export function ProjectFormPage() {
  const { store, state, business, back } = useBiz();
  const [v, setV] = useState({ name: '', description: '', due: '' });
  const set = (k) => (x) => setV((p) => ({ ...p, [k]: x }));
  const save = async () => {
    if (!await store.act('kanban.projects.create', { name: v.name.trim(), description: v.description.trim(), ...(v.due ? { dueDate: v.due } : {}), ...(business ? { businessId: business.id } : {}) }, 'Project created')) return;
    store.loadBoard(); back();
  };
  return (
    <SheetFrame title="New project" footer={<WideButton title="Create project"  disabled={!v.name.trim()} loading={Boolean(state.busy['act:kanban.projects.create'])} onPress={save} />}>
      <Field label="Name" value={v.name} onChangeText={set('name')} autoFocus />
      <Field label="What does done look like? (optional)" value={v.description} onChangeText={set('description')} multiline rows={3} />
      <DateRow label="Due" value={v.due} onChange={set('due')} />
    </SheetFrame>
  );
}

export function CreatePage() {
  const { replace, leave, navigation, agency } = useBiz();
  const go = (route, params) => () => leave(() => navigation.navigate(route, params));
  const groups = [
    ['Work', [['Task', 'checkbox-outline', 'On any board', () => replace('taskForm', {})], ['Project', 'albums-outline', 'A new board', () => replace('projectForm', {})], ['Goal', 'flag-outline', 'An agent works until it is proven done', go('GoalsModal')]]],
    ['Customers', [['Deal', 'trending-up-outline', 'In the pipeline', () => replace('dealForm', {})], ['Contact', 'person-add-outline', 'A lead or customer', () => replace('contactForm', {})], ['Client', 'briefcase-outline', 'Someone you deliver for', () => replace('clientForm', {})]]],
    ['Money', [['Invoice', 'receipt-outline', 'With a payment link', () => agency('finance', { composeFor: '' })], ['Income', 'cash-outline', 'Log money received', () => replace('income', {})]]],
    ['Governance', [['Decision', 'git-compare-outline', 'Something to choose', go('Decisions')], ['Risk', 'shield-outline', 'Something that could go wrong', go('Risks')], ['Commitment', 'document-text-outline', 'Money or work promised', go('Commitments')], ['Person', 'people-outline', 'Team, contractor or partner', go('People')]]],
  ];
  return (
    <SheetFrame title="Create">
      {groups.map(([title, items]) => <View key={title} style={{ gap: 4 }}><T v="label" tone="muted">{title}</T><Card tint="neutral" depth={0} padded={false}>{items.map(([label, icon, sub, onPress], i) => <Row key={label} first={!i} icon={icon} title={label} sub={sub} onPress={onPress} />)}</Card></View>)}
    </SheetFrame>
  );
}

/** Choose one of a list in a sheet (sort order, tag). */
export function OptionsPage({ title, options, value, onPick }) {
  const { back } = useBiz();
  const [q, setQ] = useState('');
  const shown = options.filter((o) => o.label.toLowerCase().includes(q.toLowerCase()));
  return <SheetFrame title={title}>{options.length > 12 ? <SearchBar value={q} onChange={setQ} placeholder="Search" /> : null}<View>{shown.slice(0, 80).map((o, i) => <Row key={o.key} first={!i} title={o.label} selected={o.key === value} onPress={() => { onPick(o.key); back(); }} />)}</View></SheetFrame>;
}
