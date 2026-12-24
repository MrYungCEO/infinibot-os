/**
 * Pipeline and people sheets: contact, company, deal and client records (each
 * links to the records around it), and the forms that create or change them.
 * Mirrors web business-hub/sections/detail.ts, pipeline.ts and contacts.ts.
 */
import React, { useState } from 'react';
import { Linking, View } from 'react-native';

import { Button, Card, Field, IconButton, SPACE } from '../../ui-kit';
import { useBiz, useQuery } from './context';
import { Actions, Avatar, BarIcon, Check, Choices, DateRow, Empty, ErrorBar, Facts, Kpi, KpiGrid, Loading, Pane, Picker, PillTabs, Row, T, Tag } from './kit';
import { SheetFrame, WideButton, styles as frame } from './sheet-frame';
import {
  ACTIVITY_LABEL, CONFIRM, EVENT_LABEL, FIELD_LABEL, LIFECYCLE_LABEL, LOST_REASONS, PROVIDER_LABEL, activityIcon, activityTone, contactParams,
  date, dealContactParams, dealParams, invoiceStatus, lifetimeValue, money, needsPatch, num, openDealValue, outstanding, relTime, splitNeeds, stagesPlan, toDay,
} from './hub-model';

const REFRESH = { contact: ['contact', 'deals', 'pipeline'], deal: ['deal:', 'deals', 'pipeline', 'overview', 'contact', 'client:'] };
const dealTone = (s) => (s === 'won' ? 'ok' : s === 'lost' ? 'danger' : 'gold');
export const lifecycleTone = (l) => ({ customer: 'ok', qualified: 'gold', lead: 'info', churned: 'danger' }[l] || 'muted');
export const invoiceTone = (s) => (s === 'paid' ? 'ok' : s === 'overdue' ? 'danger' : s === 'void' || s === 'draft' ? 'muted' : 'warn');
const emailTone = (s) => (/valid|ok|deliverable/.test(s || '') && !/invalid|un/.test(s) ? 'ok' : /invalid|bounced|risky/.test(s || '') ? 'danger' : 'muted');
const openUrl = (store, url) => Linking.openURL(/^(https?|mailto|tel):/.test(url) ? url : `https://${url}`).catch(() => store.toast('Nothing on this phone can open that link', 'err'));

/** Asks in the sheet, with the web's words, before `run`. */
export function useConfirm() {
  const { open, back } = useBiz();
  return (spec, run) => open('confirm', { ...spec, run: async () => { if (await run() !== false) back(); } });
}

function Timeline({ items, empty = 'Nothing has happened yet.' }) {
  const [limit, setLimit] = useState(20);
  if (!items?.length) return <T v="small" tone="muted">{empty}</T>;
  return (
    <View>
      {items.slice(0, limit).map((a, i) => <Row key={a.id} first={!i} lines={3} icon={activityIcon(a.type)} tone={activityTone(a.type)} title={a.summary || ACTIVITY_LABEL[a.type] || a.type} sub={[ACTIVITY_LABEL[a.type] || a.type, relTime(a.occurredAt), a.actor && a.actor !== 'user' ? a.actor : null].filter(Boolean).join(' · ')} />)}
      {items.length > limit ? <Button title={`Show more of ${items.length}`} variant="ghost" onPress={() => setLimit(limit + 40)} /> : null}
    </View>
  );
}
function NoteBox({ subjectType, id, cacheKey }) {
  const { store, state } = useBiz();
  const [text, setText] = useState('');
  const add = async () => { if (await store.act('hub.contacts.note', { id, subjectType, text: text.trim() }, 'Note added', [cacheKey])) setText(''); };
  return (
    <View style={{ flexDirection: 'row', gap: SPACE.sm, alignItems: 'flex-end' }}>
      <Field style={{ flex: 1 }} value={text} onChangeText={setText} placeholder="Note, call summary or next step" accessibilityLabel="Add a note" onSubmitEditing={() => text.trim() && add()} returnKeyType="send" />
      <IconButton icon="arrow-up" onPress={add} disabled={!text.trim() || state.busy['act:hub.contacts.note']} accessibilityLabel="Add note" variant="solid" />
    </View>
  );
}
function Payments({ rows }) {
  if (!rows?.length) return <T v="small" tone="muted">No payments linked. Whop and Stripe payments attach by email.</T>;
  return <View>{rows.map((p, i) => <Row key={p.id} first={!i} icon="card-outline" tone={p.type === 'refund' ? 'danger' : p.status === 'succeeded' ? 'ok' : 'muted'} title={p.product_name || PROVIDER_LABEL[p.provider] || p.provider} sub={`${p.type} · ${p.status} · ${date(p.occurred_at)}${p.refunded_cents ? ` · ${money(p.refunded_cents, p.currency)} refunded` : ''}`} value={money(p.type === 'refund' ? -Math.abs(p.gross_cents) : p.gross_cents, p.currency)} />)}</View>;
}
function Deals({ rows, empty = 'No deals yet.' }) {
  const { openRecord } = useBiz();
  if (!rows?.length) return <T v="small" tone="muted">{empty}</T>;
  return <View>{rows.map((d, i) => <Row key={d.id} first={!i} title={d.title} sub={`${relTime(d.stageEnteredAt)} in this stage`} tags={[{ label: d.status, tone: dealTone(d.status) }]} value={money(d.valueCents, d.currency)} onPress={() => openRecord('deal', d.id)} />)}</View>;
}
function People({ rows, empty }) {
  const { openRecord } = useBiz();
  if (!rows?.length) return <T v="small" tone="muted">{empty}</T>;
  return <View>{rows.map((c, i) => <Row key={c.id} first={!i} avatar={c.name} title={c.name} sub={[c.title, c.email || c.phone].filter(Boolean).join(' · ')} tags={[{ label: LIFECYCLE_LABEL[c.lifecycle] || c.lifecycle, tone: lifecycleTone(c.lifecycle) }]} onPress={() => openRecord('contact', c.id)} />)}</View>;
}
/** Loading and error states are the same for every record. */
function RecordState({ q, title }) {
  return <SheetFrame title={title}>{q.error ? <ErrorBar text={q.error} onRetry={q.retry} /> : <Loading />}</SheetFrame>;
}
const tabsOf = (list) => list.map(([key, label, count]) => ({ key, label, count: count || undefined }));

export function ContactPage({ id }) {
  const { store, state, open, openRecord, back } = useBiz();
  const confirm = useConfirm();
  const key = `contact:${id}`;
  const q = useQuery(key, 'hub.contacts.get', { id }, { maxAge: 8000 });
  const [tab, setTab] = useState('timeline');
  if (!q.data) return <RecordState q={q} title="Contact" />;
  const d = q.data;
  const c = d.contact;
  const ltv = lifetimeValue(d.payments);
  const busy = (m) => Boolean(state.busy[`act:${m}`]);
  return (
    <SheetFrame title={c.name} subtitle={[c.title, d.company?.name].filter(Boolean).join(' · ')} leading={<View style={{ padding: 4 }}><Avatar name={c.name} size={44} /></View>} tags={(
      <>
        <Tag label={LIFECYCLE_LABEL[c.lifecycle] || c.lifecycle} tone={lifecycleTone(c.lifecycle)} />
        {c.emailStatus && c.emailStatus !== 'unknown' ? <Tag label={`email ${c.emailStatus}`} tone={emailTone(c.emailStatus)} /> : null}
        {c.emailOptIn ? <Tag label="opted in" tone="ok" /> : null}{d.suppressed ? <Tag label={d.suppressed.reason} tone="danger" /> : null}
        {(c.tags || []).map((t) => <Tag key={t} label={t} />)}
      </>
    )}>
      {q.error ? <ErrorBar text={q.error} stale onRetry={q.retry} /> : null}
      <Actions items={[
        c.phoneE164 && { label: 'Call', icon: 'call-outline', onPress: () => openUrl(store, `tel:${c.phoneE164}`) },
        c.email && { label: 'Email', icon: 'mail-outline', disabled: Boolean(d.suppressed), onPress: () => open('emailOne', { contact: c }) },
        { label: 'Open a deal', icon: 'add', busy: busy('hub.deals.save'), onPress: () => store.act('hub.deals.save', { title: d.company?.name ?? c.name, contactId: c.id, companyId: c.companyId }, 'Deal opened', REFRESH.contact) },
        { label: 'Enrich', icon: 'sparkles-outline', busy: busy('hub.leadgen.enrich'), onPress: () => store.act('hub.leadgen.enrich', { type: 'contact', id: c.id }, (r) => (r.filled?.length ? `Enriched: ${r.filled.join(', ')}` : 'Nothing new found'), [key]) },
        c.email && { label: 'Verify email', icon: 'shield-checkmark-outline', busy: busy('hub.leadgen.verifyEmail'), onPress: () => store.act('hub.leadgen.verifyEmail', { email: c.email }, (r) => `Email is ${r.status}`, [key]) },
        c.clientId && { label: 'Client record', icon: 'briefcase-outline', onPress: () => openRecord('client', c.clientId) },
      ]} />
      <Facts items={[
        { label: 'Email', value: c.email }, { label: 'Phone', value: c.phone }, d.company && { label: 'Company', value: d.company.name, onPress: () => openRecord('company', d.company.id) },
        { label: 'Source', value: d.source ? `${d.source.name} (${d.source.kind})` : undefined }, { label: 'Campaign', value: d.campaign?.name }, { label: 'Score', value: c.score, mono: true },
        { label: 'Lifetime value', value: ltv ? money(ltv) : undefined, mono: true, tone: 'gold' },
        { label: 'Website', value: d.visits?.events ? `${num(d.visits.events)} events, last ${relTime(d.visits.last)}` : undefined }, { label: 'Added', value: date(c.createdAt) },
      ]} />
      {Object.keys(c.social || {}).length ? <Actions items={Object.entries(c.social).map(([k, v]) => ({ label: k, icon: 'link-outline', onPress: () => openUrl(store, String(v)) }))} /> : null}
      <PillTabs flat label="Contact sections" value={tab} onChange={setTab} tabs={tabsOf([['timeline', 'Timeline'], ['deals', 'Deals', d.deals.length], ['email', 'Email', d.sends.length], ['payments', 'Payments', d.payments.length], ['edit', 'Details']])} />
      {tab === 'timeline' ? <><NoteBox subjectType="contact" id={c.id} cacheKey={key} /><Timeline items={d.timeline} /></> : null}
      {tab === 'deals' ? <Deals rows={d.deals} /> : null}
      {tab === 'email' ? (d.sends.length ? <View>{d.sends.map((s, i) => { const st = s.bounced_at ? 'bounced' : s.replied_at ? 'replied' : s.clicked_at ? 'clicked' : s.opened_at ? 'opened' : s.status; return <Row key={s.id} first={!i} icon="mail-outline" lines={2} title={s.subject} sub={`${s.campaign ?? 'One-off'} · ${relTime(s.sent_at)}`} tags={[{ label: st, tone: st === 'bounced' ? 'danger' : st === 'replied' ? 'ok' : 'gold' }]} />; })}</View> : <T v="small" tone="muted">No emails sent yet.</T>) : null}
      {tab === 'payments' ? <Payments rows={d.payments} /> : null}
      {tab === 'edit' ? <ContactFields contact={c} onSave={(p) => store.act('hub.contacts.save', p, 'Saved', ['contact', 'company:', 'deal:'])} onDelete={() => confirm(CONFIRM.deleteContact(c.name), async () => { if (!await store.act('hub.contacts.delete', { id: c.id }, 'Contact deleted', ['contacts', 'overview', 'company:'])) return false; back(); return true; })} /> : null}
    </SheetFrame>
  );
}

const LIFECYCLES = Object.entries(LIFECYCLE_LABEL).map(([key, label]) => ({ key, label }));
function ContactFields({ contact: c, onSave, onDelete }) {
  const { store } = useBiz();
  const [v, setV] = useState(c ? { name: c.name, title: c.title || '', email: c.email || '', phone: c.phone || '', city: c.city || '', country: c.country || '', lifecycle: c.lifecycle, tags: (c.tags || []).join(', '), optIn: c.emailOptIn }
    : { name: '', email: '', phone: '', companyName: '', title: '', lifecycle: 'lead', tags: '', optIn: false, createDeal: true });
  const [busy, setBusy] = useState(false);
  const set = (k) => (x) => setV((p) => ({ ...p, [k]: x }));
  const save = async () => {
    let params;
    try { params = contactParams(v, c); } catch (e) { store.toast(e.message, 'err'); return; }
    setBusy(true); await onSave(params); setBusy(false);
  };
  return (
    <View style={{ gap: SPACE.md }}>
      <Field label="Name" value={v.name} onChangeText={set('name')} autoCapitalize="words" />
      <Field label="Email" value={v.email} onChangeText={set('email')} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} />
      <Field label="Phone" value={v.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
      {c ? null : <Field label="Company" value={v.companyName} onChangeText={set('companyName')} />}
      <Field label="Job title" value={v.title} onChangeText={set('title')} />
      {c ? <View style={frame.fields}><Field style={frame.half} label="City" value={v.city} onChangeText={set('city')} /><Field style={frame.half} label="Country" value={v.country} onChangeText={set('country')} /></View> : null}
      <Choices label="Lifecycle" options={LIFECYCLES} value={v.lifecycle} onChange={set('lifecycle')} />
      <Field label="Tags" helper="Separate with commas" value={v.tags} onChangeText={set('tags')} autoCapitalize="none" />
      <Check label="Agreed to marketing email" value={v.optIn} onChange={set('optIn')} />
      {c ? null : <Check label="Open a deal in the pipeline" value={v.createDeal} onChange={set('createDeal')} />}
      <View style={frame.fields}>{onDelete ? <WideButton title="Delete" variant="danger"  onPress={onDelete} /> : null}<WideButton title={c ? 'Save' : 'Add contact'}  loading={busy} onPress={save} /></View>
    </View>
  );
}
export function ContactFormPage() {
  const { store, replace } = useBiz();
  return <SheetFrame title="New contact"><ContactFields onSave={async (p) => { const r = await store.act('hub.contacts.save', p, 'Contact added', ['contacts', 'overview', 'deals']); if (r?.contact?.id) replace('contact', { id: r.contact.id }); }} /></SheetFrame>;
}

export function CompanyPage({ id }) {
  const { store, state, openRecord } = useBiz();
  const key = `company:${id}`;
  const q = useQuery(key, 'hub.companies.get', { id }, { maxAge: 8000 });
  if (!q.data) return <RecordState q={q} title="Company" />;
  const { company: co, contacts, deals, timeline } = q.data;
  return (
    <SheetFrame eyebrow="Company" title={co.name} subtitle={[co.industry, co.city, co.country].filter(Boolean).join(' · ')}>
      <Actions items={[
        co.website && { label: co.domain || 'Website', icon: 'globe-outline', onPress: () => openUrl(store, co.website) }, co.phone && { label: 'Call', icon: 'call-outline', onPress: () => openUrl(store, `tel:${co.phone}`) },
        { label: 'Enrich from website', icon: 'sparkles-outline', busy: Boolean(state.busy['act:hub.leadgen.enrich']), onPress: () => store.act('hub.leadgen.enrich', { type: 'company', id }, (r) => (r.filled?.length ? `Enriched: ${r.filled.join(', ')}` : 'Nothing new found'), [key]) },
        co.clientId && { label: 'Client record', icon: 'briefcase-outline', onPress: () => openRecord('client', co.clientId) },
      ]} />
      <T v="h3">People</T><People rows={contacts} empty="No people yet. Enrich reads their site for names and emails." />
      <T v="h3">Deals</T><Deals rows={deals} empty="No deals." />
      <T v="h3">Timeline</T><NoteBox subjectType="company" id={id} cacheKey={key} /><Timeline items={timeline} />
    </SheetFrame>
  );
}

export const usePipeline = () => useQuery('pipeline:def', 'hub.pipeline.get', {}, { maxAge: 120_000 });
/** Moves a deal, asking for what the stage needs first (same rule as the web board). */
export function useMoveDeal() {
  const { store, open } = useBiz();
  return async (deal, stage, patch) => { const needs = await store.moveDeal(deal, stage, patch); if (needs) open('needs', { deal, stage, needs }); };
}
export function StageChips({ stages, value, onChange, disabled }) {
  return <Choices disabled={disabled} options={stages.map((s) => ({ key: s.id, label: s.name, color: s.color || undefined }))} value={value} onChange={onChange} />;
}

export function DealPage({ id }) {
  const { store, state, openRecord, back } = useBiz();
  const confirm = useConfirm();
  const move = useMoveDeal();
  const q = useQuery(`deal:${id}`, 'hub.deals.get', { id }, { maxAge: 8000 });
  const pl = usePipeline();
  if (!q.data || !pl.data) return <RecordState q={q.data ? pl : q} title="Deal" />;
  const { deal, contact, company, timeline } = q.data;
  const { stages } = pl.data.pipeline;
  const stage = stages.find((s) => s.id === deal.stageId);
  return (
    <SheetFrame eyebrow="Deal" title={deal.title} subtitle={`${money(deal.valueCents, deal.currency)} · ${stage?.name ?? 'No stage'} · opened ${relTime(deal.createdAt)}`} tags={<><Tag label={deal.status} tone={dealTone(deal.status)} />{(deal.tags || []).map((t) => <Tag key={t} label={t} />)}</>}>
      {q.error ? <ErrorBar text={q.error} stale onRetry={q.retry} /> : null}
      <T v="label" tone="muted">Stage</T>
      <StageChips stages={stages} value={deal.stageId} disabled={Boolean(state.busy['act:hub.deals.move'])} onChange={(sid) => { if (sid !== deal.stageId) move(deal, stages.find((s) => s.id === sid)); }} />
      <Facts items={[
        contact ? { label: 'Contact', value: contact.name, onPress: () => openRecord('contact', contact.id) } : { label: 'Contact', value: 'None linked', tone: 'muted' },
        company && { label: 'Company', value: company.name, onPress: () => openRecord('company', company.id) }, deal.clientId && { label: 'Client', value: 'Open record', onPress: () => openRecord('client', deal.clientId) },
        typeof deal.custom?.sequenceStep === 'number' && { label: 'Sequence', value: `Step ${deal.custom.sequenceStep + 1}` }, { label: 'Lost reason', value: deal.lostReason },
      ]} />
      <DealFields key={deal.updatedAt || deal.id} deal={deal} onSave={(p) => store.act('hub.deals.save', p, 'Deal saved', REFRESH.deal)}
        onDelete={() => confirm(CONFIRM.deleteDeal(), async () => { if (!await store.act('hub.deals.delete', { id: deal.id }, 'Deal deleted', ['deals', 'pipeline', 'overview', 'contact', 'client:'])) return false; back(); return true; })} />
      <T v="h3">Timeline</T><NoteBox subjectType="deal" id={id} cacheKey={`deal:${id}`} /><Timeline items={timeline} />
    </SheetFrame>
  );
}
function DealFields({ deal, stages, onSave, onDelete }) {
  const { store } = useBiz();
  const [v, setV] = useState({ title: deal?.title || '', value: deal?.valueCents ? String(deal.valueCents / 100) : '', nextAction: deal?.nextAction || '', nextActionAt: toDay(deal?.nextActionAt), expectedCloseAt: toDay(deal?.expectedCloseAt), stageId: stages?.[0]?.id, contactName: '', contactEmail: '', companyName: '' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (x) => setV((p) => ({ ...p, [k]: x }));
  const save = async () => {
    let params;
    try { params = dealParams(v, deal); } catch (e) { store.toast(e.message, 'err'); return; }
    setBusy(true); await onSave(params, v); setBusy(false);
  };
  return (
    <View style={{ gap: SPACE.md }}>
      <Field label="Title" value={v.title} onChangeText={set('title')} placeholder="e.g. Acme, website redesign" />
      {deal ? null : (
        <>
          <Field label="Contact name" value={v.contactName} onChangeText={set('contactName')} autoCapitalize="words" />
          <Field label="Contact email" value={v.contactEmail} onChangeText={set('contactEmail')} keyboardType="email-address" autoCapitalize="none" />
          <Field label="Company" value={v.companyName} onChangeText={set('companyName')} />
          <T v="label" tone="muted">Stage</T><StageChips stages={stages} value={v.stageId} onChange={set('stageId')} />
        </>
      )}
      <Field label={`Value (${deal?.currency || 'USD'})`} value={v.value} onChangeText={set('value')} keyboardType="decimal-pad" mono placeholder="0" />
      <Field label="Next action" value={v.nextAction} onChangeText={set('nextAction')} placeholder="Call back Tuesday" />
      <DateRow label="Next action due" value={v.nextActionAt} onChange={set('nextActionAt')} />
      <DateRow label="Expected close" value={v.expectedCloseAt} onChange={set('expectedCloseAt')} />
      <View style={frame.fields}>{onDelete ? <WideButton title="Delete" variant="danger"  onPress={onDelete} /> : null}<WideButton title={deal ? 'Save' : 'Create deal'}  loading={busy} onPress={save} /></View>
    </View>
  );
}
export function DealFormPage() {
  const { store, replace } = useBiz();
  const pl = usePipeline();
  if (!pl.data) return <RecordState q={pl} title="New deal" />;
  const create = async (params, v) => {
    const person = dealContactParams(v);
    let link = {};
    if (person) {
      const r = await store.act('hub.contacts.save', person, null, ['contacts']);
      if (!r?.contact) return;
      link = { contactId: r.contact.id, companyId: r.contact.companyId };
    }
    const r = await store.act('hub.deals.save', { ...params, contactId: null, companyId: null, ...link }, 'Deal created', ['deals', 'pipeline', 'overview']);
    if (r?.deal?.id) replace('deal', { id: r.deal.id }); else if (r) replace(null);
  };
  return <SheetFrame title="New deal"><DealFields stages={pl.data.pipeline.stages} onSave={create} /></SheetFrame>;
}
export function NeedsPage({ deal, stage, needs }) {
  const { store, back, replace } = useBiz();
  const move = useMoveDeal();
  const { blockers, fields } = splitNeeds(needs);
  const [v, setV] = useState({ valueCents: deal.valueCents ? String(deal.valueCents / 100) : '' });
  const set = (k) => (x) => setV((p) => ({ ...p, [k]: x }));
  const go = async () => {
    let patch;
    try { patch = needsPatch(fields, v); } catch (e) { store.toast(e.message, 'err'); return; }
    back();
    await move(deal, stage, patch);
  };
  return (
    <SheetFrame title={`Move to ${stage.name}`} subtitle={`${stage.name} needs a little more about ${deal.title}.`} footer={<><WideButton title="Cancel" variant="ghost"  onPress={back} />{blockers.length ? <WideButton title="Open deal"  onPress={() => replace('deal', { id: deal.id })} /> : <WideButton title="Move deal"  onPress={go} />}</>}>
      {blockers.length ? <ErrorBar text={`Link a ${blockers.map((b) => FIELD_LABEL[b] ?? b).join(' / ').toLowerCase()} first.`} /> : null}
      {fields.map((f) => (f === 'lostReason' ? <Choices key={f} label="Why was it lost?" options={LOST_REASONS.map((r) => ({ key: r, label: r }))} value={v.lostReason} onChange={set('lostReason')} />
        : f === 'expectedCloseAt' || f === 'nextActionAt' ? <DateRow key={f} label={FIELD_LABEL[f]} value={v[f] || ''} onChange={set(f)} />
          : <Field key={f} label={f === 'valueCents' ? `Deal value (${deal.currency})` : FIELD_LABEL[f] ?? f} value={v[f] || ''} onChangeText={set(f)} keyboardType={f === 'valueCents' ? 'decimal-pad' : 'default'} mono={f === 'valueCents'} />))}
    </SheetFrame>
  );
}

export function StagesPage() {
  const pl = usePipeline();
  if (!pl.data) return <RecordState q={pl} title="Stages and automation" />;
  return <StagesEditor payload={pl.data} />;
}
function StagesEditor({ payload }) {
  const { store, state, back } = useBiz();
  const [stages, setStages] = useState(() => payload.pipeline.stages.map((s) => ({ ...s })));
  const [rules, setRules] = useState(() => payload.rules.map((r) => ({ ...r })));
  const [open, setOpen] = useState(null);
  const edit = (set) => (i, patch) => set((l) => l.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const stage = edit(setStages);
  const rule = edit(setRules);
  const move = (i, by) => setStages((l) => { const n = [...l]; const [x] = n.splice(i, 1); n.splice(i + by, 0, x); return n; });
  const nameOf = (id) => stages.find((s) => s.id === id)?.name ?? '?';
  const counts = state.cache['pipeline:metrics']?.data?.stages || [];
  let plan = null; let problem = null;
  try { plan = stagesPlan(payload, stages, rules); } catch (e) { problem = e.message; }
  const held = plan ? plan.removed.reduce((n, s) => n + (counts.find((c) => c.stageId === s.id)?.count || 0), 0) : 0;
  const save = async () => {
    if (!await store.act('hub.pipeline.saveStages', plan.stages, null, [])) return;
    if (await store.act('hub.pipeline.saveRules', plan.rules, 'Pipeline saved', ['pipeline', 'deals', 'overview'])) back();
    else store.invalidate(['pipeline', 'deals']);
  };
  return (
    <SheetFrame title="Stages and automation" subtitle="Required fields must be filled before a deal can enter a stage." footer={<View style={{ flex: 1, gap: 8 }}>
      {held ? <T v="small" tone="warn">{held} deal{held === 1 ? '' : 's'} in the removed stage{plan.removed.length > 1 ? 's' : ''} move to {nameOf(plan.stages.moveDealsTo)}.</T> : null}
      {problem ? <T v="small" tone="danger">{problem}</T> : null}
      <Button title="Save pipeline" disabled={!plan} loading={Boolean(state.busy['act:hub.pipeline.saveStages'] || state.busy['act:hub.pipeline.saveRules'])} onPress={save} />
    </View>}>
      {stages.map((s, i) => (
        <Card key={s.id || `new${i}`} tint="neutral" depth={0}>
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: SPACE.md, minHeight: 58 }}>
            <View style={{ flex: 1 }}><T v="bodyStrong" lines={1}>{s.name || 'Unnamed stage'}</T><T v="caption" tone="muted">{s.kind || 'open'} · {s.probability ?? 0}% · {s.requiredFields?.length || 0} required</T></View>
            <BarIcon icon="arrow-up" label={`Move ${s.name} up`} onPress={() => i && move(i, -1)} />
            <BarIcon icon="arrow-down" label={`Move ${s.name} down`} onPress={() => i < stages.length - 1 && move(i, 1)} />
            <BarIcon icon={open === i ? 'chevron-up' : 'create-outline'} on={open === i} label={`Edit ${s.name}`} onPress={() => setOpen(open === i ? null : i)} />
          </View>
          {open === i ? (
            <View style={{ padding: SPACE.md, gap: SPACE.md }}>
              <Field label="Name" value={s.name} onChangeText={(name) => stage(i, { name })} />
              <Choices label="Kind" options={['open', 'won', 'lost'].map((k) => ({ key: k, label: k }))} value={s.kind || 'open'} onChange={(kind) => stage(i, { kind })} />
              <View style={frame.fields}>
                <Field style={frame.half} label="Win %" mono keyboardType="number-pad" value={String(s.probability ?? 0)} onChangeText={(x) => stage(i, { probability: Math.min(100, Number(x.replace(/\D/g, '')) || 0) })} />
                <Field style={frame.half} label="Stalls after days" mono keyboardType="number-pad" value={s.rotDays ? String(s.rotDays) : ''} onChangeText={(x) => stage(i, { rotDays: Number(x.replace(/\D/g, '')) || null })} />
              </View>
              <Choices multi label="Required before entering" options={payload.requirableFields.map((f) => ({ key: f, label: FIELD_LABEL[f] ?? f }))} value={s.requiredFields || []} onChange={(f) => stage(i, { requiredFields: (s.requiredFields || []).includes(f) ? s.requiredFields.filter((x) => x !== f) : [...(s.requiredFields || []), f] })} />
              <Button title="Remove stage" variant="danger" size="sm" onPress={() => { setStages((l) => l.filter((_, n) => n !== i)); setOpen(null); }} />
            </View>
          ) : null}
        </Card>
      ))}
      <Button title="Add stage" icon="add" variant="secondary" onPress={() => { const at = Math.max(0, stages.length - 2); setStages((l) => [...l.slice(0, at), { name: 'New stage', kind: 'open', probability: 30, requiredFields: [] }, ...l.slice(at)]); setOpen(at); }} />
      <T v="h3">Automation</T>
      <T v="small" tone="muted">When something happens to a contact, their open deals move forward. Never backwards.</T>
      {rules.map((r, i) => (
        <Pane key={r.id || `r${i}`}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}><View style={{ flex: 1 }}><Check label={`${EVENT_LABEL[r.event] ?? r.event} → ${nameOf(r.toStageId)}`} hint={r.onlyFrom?.length ? `Only from ${r.onlyFrom.map(nameOf).join(', ')}` : 'From any earlier stage'} value={r.enabled} onChange={(enabled) => rule(i, { enabled })} /></View><BarIcon icon="trash-outline" label="Remove rule" onPress={() => setRules((l) => l.filter((_, n) => n !== i))} /></View>
          <Picker label="When" options={payload.events.map((e) => ({ key: e, label: EVENT_LABEL[e] ?? e }))} value={r.event} onChange={(event) => rule(i, { event })} />
          <Picker label="Move to" options={stages.filter((s) => s.id).map((s) => ({ key: s.id, label: s.name }))} value={r.toStageId} onChange={(toStageId) => rule(i, { toStageId })} />
        </Pane>
      ))}
      <Button title="Add rule" icon="add" variant="secondary" onPress={() => setRules((l) => [...l, { id: '', event: 'form.submitted', toStageId: stages.find((s) => s.id)?.id ?? '', onlyFrom: [], enabled: true }])} />
    </SheetFrame>
  );
}

export function DuplicatesPage() {
  const { store, state } = useBiz();
  // Comparing every contact takes the gateway about ten seconds.
  const q = useQuery('contacts:dupes', 'hub.contacts.duplicates', {}, { maxAge: 60_000, timeout: 90_000 });
  const pairs = q.data?.pairs || [];
  const merge = (win, lose) => store.act('hub.contacts.merge', { winnerId: win.id, loserId: lose.id }, `Merged into ${win.name}`, ['contacts', 'contact:']);
  const busy = Boolean(state.busy['act:hub.contacts.merge'] || q.refreshing);
  return (
    <SheetFrame title="Possible duplicates" subtitle="Choose the one to keep. The other is merged into it with its timeline.">
      {q.error ? <ErrorBar text={q.error} onRetry={q.retry} /> : null}
      {q.loading ? <><T v="small" tone="muted">Comparing every contact. This can take a few seconds.</T><Loading /></> : null}
      {q.data && !pairs.length ? <Empty text="No likely duplicates" hint="Contacts with the same email are merged on import." /> : null}
      {pairs.map(({ a, b, reason }) => (
        <Card key={`${a.id}${b.id}`} tint="neutral" depth={0}>
          {[[a, b], [b, a]].map(([win, lose], i) => <Row key={win.id} first={!i} avatar={win.name} title={win.name} sub={win.email || win.phoneE164 || 'No email or phone'} right={<Button title="Keep" size="sm" variant="secondary" disabled={busy} onPress={() => merge(win, lose)} accessibilityLabel={`Keep ${win.name} and merge ${lose.name} into it`} />} />)}
          <View style={{ padding: SPACE.md, paddingTop: 0, flexDirection: 'row' }}><Tag label={reason} /></View>
        </Card>
      ))}
    </SheetFrame>
  );
}
export function TagContactsPage({ ids, onDone }) {
  const { store, state, back } = useBiz();
  const q = useQuery('contacts:tags', 'hub.tags.list', {}, { maxAge: 60_000 });
  const [tag, setTag] = useState('');
  const save = async () => { if (await store.act('hub.contacts.tag', { ids, add: [tag.trim()] }, 'Tagged', ['contacts', 'contact:'])) { onDone?.(); back(); } };
  return (
    <SheetFrame title={`Tag ${ids.length} contact${ids.length === 1 ? '' : 's'}`} footer={<WideButton title="Add tag"  disabled={!tag.trim()} loading={Boolean(state.busy['act:hub.contacts.tag'])} onPress={save} />}>
      <Field label="Tag" value={tag} onChangeText={setTag} autoCapitalize="none" autoFocus />
      {q.data?.tags?.length ? <Choices label="Or use one you have" options={q.data.tags.slice(0, 24).map((t) => ({ key: t.name, label: `${t.name} ${t.count}` }))} value={tag} onChange={setTag} /> : null}
    </SheetFrame>
  );
}

// ── Clients ───────────────────────────────────────────────────────
export function ClientPage({ id }) {
  const { store, openItem, openRecord, agency, open } = useBiz();
  const key = `client:${id}`;
  const q = useQuery(key, 'hub.clients.get', { id }, { maxAge: 10_000 });
  const [tab, setTab] = useState('timeline');
  if (!q.data) return <RecordState q={q} title="Client" />;
  const d = q.data;
  const c = d.client;
  const owed = outstanding(d.invoices);
  const item = { kind: 'client', id, title: c.name, raw: { id, name: c.name, status: c.statusLabel || c.status, pipelineStatus: c.statusLabel } };
  return (
    <SheetFrame title={c.name} subtitle={c.email || c.billingEmail || c.phone || 'No contact details yet'} leading={<View style={{ padding: 4 }}><Avatar name={c.name} size={44} /></View>} tags={<><Tag label={c.statusLabel} tone="gold" /><Tag label={`since ${date(c.createdAt)}`} /></>}>
      {q.error ? <ErrorBar text={q.error} stale onRetry={q.retry} /> : null}
      <KpiGrid min={105}>
        <Kpi label="Lifetime value" value={money(lifetimeValue(d.payments), 'USD', { compact: true })} tone="gold" onPress={() => setTab('payments')} />
        <Kpi label="Open deals" value={money(openDealValue(d.deals), 'USD', { compact: true })} onPress={() => setTab('deals')} />
        <Kpi label="Outstanding" value={money(owed, 'USD', { compact: true })} tone={owed ? 'warn' : 'text'} onPress={() => setTab('invoices')} />
      </KpiGrid>
      <Actions items={[
        c.phone && { label: 'Call', icon: 'call-outline', onPress: () => openUrl(store, `tel:${c.phone}`) }, c.email && { label: 'Email', icon: 'mail-outline', onPress: () => openUrl(store, `mailto:${c.email}`) },
        { label: 'Log touch', icon: 'chatbubble-outline', onPress: () => openItem(item, 'touch') }, { label: 'Follow-up task', icon: 'checkbox-outline', onPress: () => openItem(item, 'followup') },
        { label: 'Draft message', icon: 'sparkles-outline', onPress: () => openItem(item, 'draft') }, { label: 'Invoice', icon: 'receipt-outline', onPress: () => agency('finance', { agencyId: c.agencyId, composeFor: id }) },
        { label: 'Projects and agents', short: 'Delivery', icon: 'albums-outline', onPress: () => agency('finance', { agencyId: c.agencyId, clientId: id }) }, { label: 'Edit', icon: 'create-outline', onPress: () => open('clientForm', { client: c }) },
      ]} />
      <PillTabs flat label="Client sections" value={tab} onChange={setTab} tabs={tabsOf([['timeline', 'Timeline'], ['people', 'People', d.contacts.length], ['deals', 'Deals', d.deals.length], ['invoices', 'Invoices', d.invoices.length], ['payments', 'Payments', d.payments.length], ['details', 'Details']])} />
      {tab === 'timeline' ? <><NoteBox subjectType="client" id={id} cacheKey={key} /><Timeline items={d.timeline} empty="Activity from this client's contacts, deals and payments appears here." /></> : null}
      {tab === 'people' ? <People rows={d.contacts} empty="No contacts linked yet. Contacts with this client's email link by themselves." /> : null}
      {tab === 'deals' ? <Deals rows={d.deals} empty="No deals." /> : null}
      {tab === 'invoices' ? (d.invoices.length ? <View>{d.invoices.map((i, n) => <Row key={i.id} first={!n} icon="receipt-outline" tone={invoiceTone(i.status)} title={i.number} sub={[i.dueAt && `due ${date(i.dueAt)}`, i.balanceCents > 0 && `${money(i.balanceCents, i.currency)} owed`].filter(Boolean).join(' · ')} tags={[{ label: invoiceStatus(i), tone: invoiceTone(i.status) }]} value={money(i.totalCents, i.currency)} onPress={() => agency('finance', { agencyId: c.agencyId, revenueClientId: id })} />)}</View> : <Empty text="No invoices yet" icon="receipt-outline" action="New invoice" onAction={() => agency('finance', { agencyId: c.agencyId, composeFor: id })} />) : null}
      {tab === 'payments' ? <Payments rows={d.payments} /> : null}
      {tab === 'details' ? <><Facts items={[{ label: 'Legal name', value: c.legalName }, { label: 'Email', value: c.email }, { label: 'Billing email', value: c.billingEmail }, { label: 'Phone', value: c.phone }, { label: 'WhatsApp', value: c.whatsapp }, { label: 'Instagram', value: c.instagram }, { label: 'Status', value: c.statusLabel }, { label: 'Updated', value: relTime(c.updatedAt) }]} />{c.notes ? <T v="body" selectable>{c.notes}</T> : <T v="small" tone="muted">No notes.</T>}{(d.companies || []).map((co) => <Row key={co.id} title={co.name} sub="Company" onPress={() => openRecord('company', co.id)} />)}</> : null}
    </SheetFrame>
  );
}
const CLIENT_FIELDS = [['email', 'Email', 'email-address'], ['billingEmail', 'Billing email', 'email-address'], ['phone', 'Phone', 'phone-pad'], ['whatsapp', 'WhatsApp', 'phone-pad'], ['instagram', 'Instagram', 'default']];
const PIPELINE = ['Cold', 'Lead', 'In progress', 'Updating', 'Won', 'Active', 'Completed', 'Archived', 'Lost', 'Cancelled', 'Inactive'];
/** Only changed fields are sent, so a field this phone does not know is never cleared. */
export function clientPatch(client, v) {
  const patch = {};
  if (v.name.trim() && v.name.trim() !== client.name) patch.name = v.name.trim();
  for (const k of [...CLIENT_FIELDS.map((f) => f[0]), 'notes']) { const next = v[k].trim() || null; if (next !== (client[k] || null)) patch[k] = next; }
  if (v.pipelineStatus && v.pipelineStatus.toLowerCase() !== String(client.statusLabel || client.status || '').toLowerCase()) patch.pipelineStatus = v.pipelineStatus;
  return patch;
}
export function ClientFormPage({ client }) {
  const { store, back, replace, agencyId } = useBiz();
  const statuses = [...new Set([client?.statusLabel, ...PIPELINE].filter(Boolean))];
  const [v, setV] = useState({ name: client?.name || '', notes: client?.notes || '', pipelineStatus: client?.statusLabel || 'Lead', ...Object.fromEntries(CLIENT_FIELDS.map(([k]) => [k, client?.[k] || ''])) });
  const [busy, setBusy] = useState(false);
  const set = (k) => (x) => setV((p) => ({ ...p, [k]: x }));
  const home = client?.agencyId || agencyId;
  const save = async () => {
    setBusy(true);
    const fresh = ['client:', 'clients', 'overview'];
    if (client) {
      const patch = clientPatch(client, v);
      if (!Object.keys(patch).length || await store.act('agency.ops.clients.update', { agencyId: home, clientId: client.id, ...patch }, 'Client saved', fresh)) back();
    } else {
      const r = await store.act('agency.ops.clients.create', { agencyId: home, name: v.name.trim(), billingEmail: v.billingEmail.trim() || undefined, pipelineStatus: v.pipelineStatus }, null, fresh);
      if (r?.client?.id) {
        const patch = clientPatch({ ...r.client, statusLabel: v.pipelineStatus, billingEmail: v.billingEmail.trim() || null }, v);
        const rest = Object.keys(patch).length ? await store.act('agency.ops.clients.update', { agencyId: home, clientId: r.client.id, ...patch }, 'Client added', fresh) : true;
        if (rest === true) store.toast('Client added');
        replace('client', { id: r.client.id });
      }
    }
    setBusy(false);
  };
  return (
    <SheetFrame title={client ? 'Edit client' : 'New client'} footer={<><WideButton title="Cancel" variant="ghost"  onPress={back} /><WideButton title={client ? 'Save' : 'Add client'}  disabled={!v.name.trim() || !home} loading={busy} onPress={save} /></>}>
      {!home ? <ErrorBar text="No agency was found for this account, so a client cannot be saved here." /> : null}
      <Field label="Name" value={v.name} onChangeText={set('name')} autoCapitalize="words" autoFocus={!client} />
      <Choices label="Status" options={statuses.map((s) => ({ key: s, label: s }))} value={v.pipelineStatus} onChange={set('pipelineStatus')} />
      {CLIENT_FIELDS.map(([k, label, keyboardType]) => <Field key={k} label={label} value={v[k]} onChangeText={set(k)} keyboardType={keyboardType} autoCapitalize="none" autoCorrect={false} />)}
      <Field label="Notes" value={v.notes} onChangeText={set('notes')} multiline rows={4} />
    </SheetFrame>
  );
}
