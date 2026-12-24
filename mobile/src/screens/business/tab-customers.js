/** Pipeline (board or list, with conversion) and Clients (clients or contacts). */
import React, { useState } from 'react';
import { Pressable, ScrollView, View, useWindowDimensions } from 'react-native';

import { Button, Card, SPACE, useUIKit } from '../../ui-kit';
import { useBiz, useQuery } from './context';
import { Actions, BarIcon, Choices, Columns, Empty, ErrorBar, Kpi, KpiGrid, Loading, PillTabs, Row, SearchBar, Section, StatFilter, T, useWide } from './kit';
import { BarList, Funnel } from './charts';
import { lifecycleTone, useConfirm, useMoveDeal, usePipeline } from './sheets-hub';
import { CONFIRM, LIFECYCLE_LABEL, money, num, pct, relTime } from './hub-model';
import { themedStyles } from '../../theme/themed-styles';

const COMPACT = { compact: true };
const usd = (v) => money(v, 'USD', COMPACT);
const who = (d) => [d.companyName, d.contactName, d.sourceName].find((x) => x && x !== d.title) || '';
const count = (n, what) => `${num(n)} ${what}${n === 1 ? '' : 's'}`;
/** The next open stage (or Won after the last one). */
export function nextOpenStage(stages, id) {
  const i = stages.findIndex((s) => s.id === id);
  return i < 0 ? null : stages.slice(i + 1).find((s) => s.kind !== 'lost') || null;
}

function DealCard({ deal: d, stages, onMove }) {
  const { openRecord, state } = useBiz();
  const next = d.status === 'open' || !d.status ? nextOpenStage(stages, d.stageId) : null;
  const late = d.nextActionAt && d.nextActionAt < Date.now();
  return (
    <Card tint="neutral" depth={0} padded={false} style={styles.deal}>
      <Pressable onPress={() => openRecord('deal', d.id)} accessibilityRole="button" accessibilityLabel={`${d.title}, ${money(d.valueCents, d.currency)}. Open`} style={({ pressed }) => [styles.dealMain, pressed && { opacity: 0.6 }]}>
        <T v="smallStrong" lines={2}>{d.title}</T>
        {who(d) ? <T v="caption" tone="muted" lines={1}>{who(d)}</T> : null}
        {d.nextAction ? <T v="caption" tone={late ? 'danger' : 'muted'} lines={1}>{d.nextAction}{d.nextActionAt ? ` · ${relTime(d.nextActionAt)}` : ''}</T> : null}
        {d.rotting ? <T v="caption" tone="warn">Stalled {d.ageDays} days</T> : null}
      </Pressable>
      <View style={styles.dealSide}>{d.valueCents ? <T v="monoSmall" tone="gold" style={{ marginRight: 8 }}>{money(d.valueCents, d.currency, COMPACT)}</T> : null}{next ? <BarIcon icon="arrow-forward" label={`Move ${d.title} to ${next.name}`} busy={Boolean(state.busy['act:hub.deals.move'])} onPress={() => onMove(d, next)} /> : null}</View>
    </Card>
  );
}
function Board({ stages, deals, onMove }) {
  const { width } = useWindowDimensions();
  const { colors } = useUIKit();
  const wide = useWide();
  const w = wide ? 270 : Math.round(width * 0.76);
  const [limit, setLimit] = useState({});
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} snapToInterval={w + SPACE.sm} decelerationRate="fast" style={{ marginHorizontal: -SPACE.md }} contentContainerStyle={{ gap: SPACE.sm, paddingHorizontal: SPACE.md, alignItems: 'flex-start' }}>
      {stages.map((s) => {
        const col = deals.filter((d) => d.stageId === s.id);
        const n = limit[s.id] || 5;
        return (
          <Card key={s.id} tint="neutral" padded={false} style={{ width: w }}>
            <View style={styles.colHead}><View style={[styles.dot, { backgroundColor: s.color || colors.primary }]} /><T v="h3" lines={1} style={{ flex: 1 }}>{s.name} <T v="small" tone="faint">{col.length}</T></T><T v="monoSmall" tone="muted">{usd(col.reduce((a, d) => a + d.valueCents, 0))}</T></View>
            <View style={styles.colBody}>
              {col.slice(0, n).map((d) => <DealCard key={d.id} deal={d} stages={stages} onMove={onMove} />)}
              {!col.length ? <T v="small" tone="faint" style={{ paddingVertical: SPACE.sm }}>{s.kind === 'won' ? 'Move a deal here to win it' : 'No deals in this stage'}</T> : null}
              {col.length > n ? <Button title={`Show more of ${col.length}`} size="sm" variant="ghost" onPress={() => setLimit({ ...limit, [s.id]: n + 20 })} /> : null}
            </View>
          </Card>
        );
      })}
    </ScrollView>
  );
}

export function PipelineTab() {
  const { store, state, open, openRecord, goTab, ui, setUi } = useBiz();
  const move = useMoveDeal();
  const wide = useWide();
  const search = ui.dealSearch || '';
  const view = ui.dealView || 'board';
  const pl = usePipeline();
  const q = useQuery(`deals:${search}`, 'hub.deals.list', { search: search || undefined, limit: 1000 });
  const mq = useQuery('pipeline:metrics', 'hub.pipeline.metrics', {});
  const [stage, setStage] = useState('all');
  const [limit, setLimit] = useState(40);
  const m = mq.data;
  const stages = pl.data?.pipeline.stages || [];
  const deals = q.data?.deals || [];
  const shown = stage === 'all' ? deals : stage === 'stalled' ? deals.filter((d) => d.rotting) : deals.filter((d) => d.stageId === stage);
  const show = (s) => { setUi({ dealView: 'list' }); setStage(s); };
  const idOf = (kind) => stages.find((s) => s.kind === kind)?.id;
  return (
    <>
      {[pl, q, mq].map((x, i) => (x.error ? <ErrorBar key={i} text={x.error} stale={Boolean(x.data)} onRetry={x.retry} /> : null))}
      <KpiGrid>
        <Kpi label="Open pipeline" value={m ? usd(m.open.valueCents) : ''} loading={mq.loading} tone="gold" sub={m ? `${count(m.open.count, 'deal')} · ${usd(m.open.weightedCents)} weighted` : ''} onPress={() => show('all')} />
        <Kpi label="Won" value={m ? usd(m.won.valueCents) : ''} loading={mq.loading} tone="ok" sub={m ? count(m.won.count, 'deal') : ''} onPress={() => show(idOf('won') || 'all')} />
        <Kpi label="Win rate" value={m ? pct(m.winRate) : ''} loading={mq.loading} sub={m ? `${m.lost.count} lost` : ''} onPress={() => show(idOf('lost') || 'all')} />
        <Kpi label="Sales cycle" value={m ? (m.avgCycleDays === null ? '–' : `${m.avgCycleDays} days`) : ''} loading={mq.loading} sub="created to won" onPress={() => show(idOf('won') || 'all')} />
      </KpiGrid>
      <View style={styles.bar}>
        <SearchBar value={search} onChange={(dealSearch) => setUi({ dealSearch })} placeholder="Search deals" style={{ flex: 1 }} />
        <BarIcon icon={view === 'board' ? 'list-outline' : 'grid-outline'} label={view === 'board' ? 'Show as list' : 'Show as board'} onPress={() => setUi({ dealView: view === 'board' ? 'list' : 'board' })} />
        <BarIcon icon="git-branch-outline" label="Stages and automation" onPress={() => open('stages')} />
        <BarIcon icon="sync-outline" label="Copy follow-ups to the task board" busy={Boolean(state.busy['act:hub.pipeline.syncReminders'])} onPress={() => store.act('hub.pipeline.syncReminders', {}, (r) => `Follow-ups: ${r.created} new, ${r.updated} updated, ${r.closed} closed`)} />
      </View>
      {q.loading || pl.loading ? <Loading /> : !deals.length ? (
        <Section><Empty icon="trending-up-outline" text={search ? 'No deals match' : 'No deals yet'} hint={search ? undefined : 'Deals open by themselves when leads arrive from forms, imports or campaigns.'} action={search ? undefined : 'New deal'} onAction={search ? undefined : () => open('dealForm')} />
          {search ? null : <Actions items={[{ label: 'Find leads', icon: 'search-outline', onPress: () => open('leads') }, { label: 'Import a list', icon: 'cloud-upload-outline', onPress: () => open('imports') }]} />}</Section>
      ) : view === 'board' ? <Board stages={stages} deals={deals} onMove={move} /> : (
        <>
          <StatFilter value={stage} onChange={setStage} bleed options={[{ key: 'all', label: 'All', count: deals.length }, ...stages.map((s) => ({ key: s.id, label: s.name, color: s.color || undefined, count: deals.filter((d) => d.stageId === s.id).length })), { key: 'stalled', label: 'Stalled', tone: 'warn', count: deals.filter((d) => d.rotting).length }]} />
          <Section flush>
            {shown.slice(0, limit).map((d, i) => <Row key={d.id} first={!i} title={d.title} sub={[stage === 'all' || stage === 'stalled' ? stages.find((s) => s.id === d.stageId)?.name : null, who(d), d.nextAction].filter(Boolean).join(' · ')} value={d.valueCents ? money(d.valueCents, d.currency, COMPACT) : undefined} valueSub={`${d.ageDays ?? 0}d`} tags={[d.rotting && { label: 'stalled', tone: 'warn' }]} onPress={() => openRecord('deal', d.id)} />)}
            {!shown.length ? <Empty text="No deals in this stage" /> : null}
            {shown.length > limit ? <Button title={`Show more of ${shown.length}`} variant="ghost" onPress={() => setLimit(limit + 60)} /> : null}
          </Section>
        </>
      )}
      {m && deals.length ? (
        <Columns>
          <Section title="Stage conversion"><Funnel steps={m.stages.filter((s) => s.kind !== 'lost').map((s) => ({ label: s.name, value: s.reached, conv: s.conversionFromPrev === null ? null : pct(s.conversionFromPrev), color: stages.find((x) => x.id === s.stageId)?.color }))} format={num} /></Section>
          <Section title="Where deals come from"><BarList rows={m.bySource.map((r) => ({ label: r.label, value: r.wonCents || r.deals, sub: `${count(r.deals, 'deal')} · ${pct(r.winRate)} won`, onPress: () => goTab('clients', { view: 'contacts' }) }))} format={(v) => (m.bySource.some((r) => r.wonCents) ? usd(v) : num(v))} /></Section>
          {m.byCampaign.some((r) => r.key !== 'none') ? <Section title="By campaign"><BarList rows={m.byCampaign.filter((r) => r.key !== 'none').map((r) => ({ label: r.label, value: r.deals, sub: `${r.won} won` }))} format={num} /></Section> : null}
          {m.lostReasons.length ? <Section title="Why deals were lost"><BarList rows={m.lostReasons.map((r) => ({ label: r.reason, value: r.count }))} format={num} /></Section> : null}
        </Columns>
      ) : null}
      {wide ? null : <View style={{ height: 4 }} />}
    </>
  );
}

export function ClientsTab() {
  const { ui, setUi } = useBiz();
  const view = ui.view || 'clients';
  return (
    <>
      <PillTabs small style={{ marginHorizontal: -SPACE.md, marginBottom: -4 }} label="People" value={view} onChange={(v) => setUi({ view: v })} tabs={[{ key: 'clients', label: 'Clients' }, { key: 'contacts', label: 'Contacts and leads' }]} />
      {view === 'clients' ? <Clients /> : <Contacts />}
    </>
  );
}
function Clients() {
  const { open, openRecord, goTab, agency } = useBiz();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [limit, setLimit] = useState(100);
  const params = { search: search || undefined, status: status || undefined, limit };
  const q = useQuery(`clients:${JSON.stringify(params)}`, 'hub.clients.list', params);
  const d = q.data;
  const statuses = d?.statuses || [];
  const total = statuses.reduce((a, s) => a + s.count, 0);
  return (
    <>
      <View style={styles.bar}><SearchBar value={search} onChange={setSearch} placeholder="Search clients" style={{ flex: 1 }} /><BarIcon icon="receipt-outline" label="Invoices and client workspace" onPress={() => agency('finance')} /><BarIcon icon="person-add-outline" label="New client" onPress={() => open('clientForm')} /></View>
      {statuses.length ? <StatFilter bleed value={status} onChange={(s) => setStatus(s === status ? '' : s)} options={[{ key: '', label: 'All', count: num(total) }, ...statuses.map((s) => ({ key: s.status, label: s.label, count: num(s.count), tone: 'gold' }))]} /> : null}
      {q.error ? <ErrorBar text={q.error} stale={Boolean(d)} onRetry={q.retry} /> : null}
      {q.loading ? <Loading rows={6} /> : d ? (
        <Section flush>
          {d.clients.map((c, i) => <Row key={c.id} first={!i} avatar={c.name} title={c.name} sub={[c.statusLabel, c.email || c.phone || (c.notionLinked ? 'Synced from Notion' : ''), c.lastPaymentAt && `paid ${relTime(c.lastPaymentAt)}`].filter(Boolean).join(' · ')} value={c.ltvCents ? money(c.ltvCents) : undefined} valueSub={c.ltvCents ? 'lifetime' : undefined}
            tags={[c.deals > 0 && { label: `${count(c.deals, 'deal')}${c.openDealCents ? ` ${usd(c.openDealCents)}` : ''}`, tone: 'info' }]} onPress={() => openRecord('client', c.id)} />)}
          {!d.clients.length ? <Empty icon="people-outline" text={search || status ? 'No clients match' : 'No clients yet'} hint={search || status ? undefined : 'A deal becomes a client when it is won or a payment arrives.'} action={search || status ? undefined : 'Open pipeline'} onAction={search || status ? undefined : () => goTab('pipeline')} /> : null}
          {d.total > d.clients.length ? <Button title={`Show more of ${num(d.total)}`} variant="ghost" loading={q.refreshing} onPress={() => setLimit(limit + 100)} /> : null}
        </Section>
      ) : null}
      {d?.clients.length ? <T v="caption" tone="faint" style={{ textAlign: 'center' }}>Highest lifetime value first</T> : null}
    </>
  );
}

const SORTS = [['recent', 'Newest'], ['activity', 'Recent activity'], ['score', 'Highest score'], ['name', 'Name']].map(([key, label]) => ({ key, label }));
function Contacts() {
  const { store, state, open, openRecord, ui, setUi } = useBiz();
  const confirm = useConfirm();
  const { contactSort: sort = 'recent', lifecycle = '' } = ui;
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('');
  const [limit, setLimit] = useState(100);
  const [sel, setSel] = useState(null);
  const [stage, setStage] = useState(false);
  const params = { search: search || undefined, lifecycle: lifecycle || undefined, tag: tag || undefined, sort, limit };
  const q = useQuery(`contacts:${JSON.stringify(params)}`, 'hub.contacts.list', params);
  const tags = useQuery('contacts:tags', 'hub.tags.list', {}, { maxAge: 60_000 });
  const d = q.data;
  const n = sel?.length || 0;
  const bulk = async (action, extra = {}) => {
    const r = await store.act('hub.contacts.bulk', { ids: sel, action, ...extra }, `${n} updated`, ['contacts', 'deals', 'overview', 'pipeline']);
    if (r) { setSel([]); setStage(false); }
    return Boolean(r);
  };
  const busy = Boolean(state.busy['act:hub.contacts.bulk']);
  return (
    <>
      <View style={styles.bar}>
        <SearchBar value={search} onChange={setSearch} placeholder="Search contacts" style={{ flex: 1 }} />
        <BarIcon icon="swap-vertical-outline" label={`Sort: ${SORTS.find((s) => s.key === sort).label}`} on={sort !== 'recent'} onPress={() => open('options', { title: 'Sort contacts', options: SORTS, value: sort, onPick: (contactSort) => setUi({ contactSort }) })} />
        {tags.data?.tags?.length ? <BarIcon icon="pricetag-outline" label={tag ? `Tag: ${tag}` : 'Filter by tag'} on={Boolean(tag)} onPress={() => open('options', { title: 'Filter by tag', value: tag, onPick: setTag, options: [{ key: '', label: 'Any tag' }, ...tags.data.tags.map((t) => ({ key: t.name, label: `${t.name} (${t.count})` }))] })} /> : null}
        <BarIcon icon="checkbox-outline" label={sel ? 'Finish selecting' : 'Select several'} on={Boolean(sel)} onPress={() => setSel(sel ? null : [])} />
        <BarIcon icon="person-add-outline" label="New contact" onPress={() => open('contactForm')} />
      </View>
      <StatFilter bleed value={lifecycle} onChange={(k) => setUi({ lifecycle: k === lifecycle ? '' : k })} options={[{ key: '', label: 'All', count: !lifecycle && !search && !tag && d ? num(d.total) : undefined }, ...Object.entries(LIFECYCLE_LABEL).map(([key, label]) => ({ key, label, count: lifecycle === key && d ? num(d.total) : undefined }))]} />
      {sel ? (
        <Card tint="neutral" padded={false}><View style={{ padding: SPACE.md, gap: SPACE.sm }}>
          <T v="bodyStrong">{n ? `${n} selected` : 'Tap contacts to select them'}</T>
          <Actions items={[
            { label: 'Open deals', icon: 'trending-up-outline', disabled: !n || busy, onPress: () => bulk('createDeals') }, { label: 'Add tag', icon: 'pricetag-outline', disabled: !n, onPress: () => open('tagContacts', { ids: sel, onDone: () => setSel([]) }) },
            { label: 'Set lifecycle', icon: 'swap-horizontal-outline', disabled: !n || busy, on: stage, onPress: () => setStage(!stage) }, { label: 'Email them', icon: 'mail-outline', disabled: !n, onPress: () => open('campaigns') },
            { label: 'Delete', icon: 'trash-outline', danger: true, disabled: !n || busy, onPress: () => confirm(CONFIRM.deleteContacts(n), () => bulk('delete')) },
            d && { icon: 'checkmark-done-outline', label: n === d.contacts.length ? 'Clear' : `Select these ${d.contacts.length}`, onPress: () => setSel(n === d.contacts.length ? [] : d.contacts.map((c) => c.id)) },
          ]} />
          {stage && n ? <Choices label={`Set ${n} to`} options={Object.entries(LIFECYCLE_LABEL).map(([key, label]) => ({ key, label }))} disabled={busy} onChange={(l) => bulk('lifecycle', { lifecycle: l })} /> : null}
        </View></Card>
      ) : null}
      {q.error ? <ErrorBar text={q.error} stale={Boolean(d)} onRetry={q.retry} /> : null}
      {q.loading ? <Loading rows={6} /> : d ? (
        <Section flush>
          {d.contacts.map((c, i) => <Row key={c.id} first={!i} avatar={sel ? undefined : c.name} title={c.name} sub={[c.companyName, c.email || c.phone].filter(Boolean).join(' · ')} value={c.score ? `${c.score}` : undefined} valueSub={c.score ? 'score' : undefined}
            tags={[{ label: LIFECYCLE_LABEL[c.lifecycle] || c.lifecycle, tone: lifecycleTone(c.lifecycle) }, ...(c.tags || []).slice(0, 2).map((t) => ({ label: t }))]} selected={sel ? sel.includes(c.id) : undefined}
            onPress={() => (sel ? setSel(sel.includes(c.id) ? sel.filter((x) => x !== c.id) : [...sel, c.id]) : openRecord('contact', c.id))} />)}
          {!d.contacts.length ? <Empty icon="person-outline" text="No contacts match" /> : null}
          {d.total > d.contacts.length ? <Button title={`Show more of ${num(d.total)}`} variant="ghost" loading={q.refreshing} onPress={() => setLimit(limit + 100)} /> : null}
        </Section>
      ) : null}
      <Actions items={[{ label: 'Find duplicates', icon: 'git-merge-outline', onPress: () => open('duplicates') }, { label: 'Import a list', icon: 'cloud-upload-outline', onPress: () => open('imports') }, { label: 'Find leads', icon: 'search-outline', onPress: () => open('leads') }]} />
    </>
  );
}

const styles = themedStyles(() => ({
  bar: { flexDirection: 'row', alignItems: 'center', marginRight: -6 },
  deal: { borderRadius: 14 },
  dealMain: { padding: 10, paddingRight: 64, gap: 1, minHeight: 56 },
  dealSide: { position: 'absolute', right: 2, top: 8, bottom: 2, alignItems: 'flex-end', justifyContent: 'space-between' },
  colHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: SPACE.md, minHeight: 44 },
  colBody: { gap: SPACE.sm, paddingHorizontal: SPACE.sm, paddingBottom: SPACE.sm },
  dot: { width: 9, height: 9, borderRadius: 5 },
}));
