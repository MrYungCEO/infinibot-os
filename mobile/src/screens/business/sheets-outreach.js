/** Offers, autopilot, replies, lead search and imports. Mirrors web offers.ts, autopilot*.ts, leads.ts and imports.ts. */
import React, { useState } from 'react';
import { View } from 'react-native';

import { Button, Card, Field, ProgressBar, SPACE } from '../../ui-kit';
import { readAssetBase64 } from '../files/files-api';
import { useBiz, useQuery } from './context';
import { Actions, BarIcon, Check, Choices, Empty, ErrorBar, Facts, Kpi, KpiGrid, Loading, Picker, PillTabs, Row, StatFilter, T, Tag } from './kit';
import { SheetFrame, WideButton } from './sheet-frame';
import { Block, Form, notReady, useBusy, useForm, usePoll } from './growth-kit';
import { openLink } from './open-link';
import { useConfirm } from './sheets-hub';
import { ASK, JOB_STAGE, autopilotForm, autopilotPayload, importCount, importDone, jobPct, mappingOptions, offerForm, offerPayload, safeTz, splitList, words } from './growth-model';
import { money, num, pct, relTime } from './hub-model';

const opts = (rows) => rows.map(([key, label]) => ({ key, label }));

// ── Offers ────────────────────────────────────────────────────────
export function OffersPage() {
  const { open } = useBiz();
  const q = useQuery('offers', 'hub.offers.list', { includeArchived: true });
  const wait = notReady(q, 'Offers');
  if (wait) return wait;
  return (
    <SheetFrame title="Offers" subtitle="What you sell. The AI only pitches what is written here." footer={<WideButton title="New offer" onPress={() => open('offer')} />}>
      {q.error ? <ErrorBar text={q.error} stale onRetry={q.retry} /> : null}
      <View>{q.data.offers.map((o, i) => <Row key={o.id} first={!i} lines={2} icon="pricetag-outline" title={o.name} sub={o.valueProp || 'No value proposition yet'} value={money(o.priceCents, o.currency)} tags={o.status === 'archived' ? [{ label: 'Archived' }] : o.booking.enabled ? [{ label: 'Booking page on', tone: 'ok' }] : []} onPress={() => open('offer', { id: o.id })} />)}</View>
      {!q.data.offers.length ? <Empty icon="pricetags-outline" text="No offers yet" hint="Autopilot and booking pages both start from an offer." /> : null}
    </SheetFrame>
  );
}
export function OfferPage({ id }) {
  const q = useQuery('offers', 'hub.offers.list', { includeArchived: true });
  const wait = notReady(q, 'Offer');
  if (wait) return wait;
  return <OfferEditor key={id || 'new'} offer={q.data.offers.find((o) => o.id === id)} />;
}
function OfferEditor({ offer }) {
  const { store, replace } = useBiz();
  const busy = useBusy();
  const [tab, setTab] = useState('basics');
  const [v, set] = useForm(() => offerForm(offer));
  const save = async () => { const r = await store.act('hub.offers.save', offerPayload(v, offer), offer ? 'Offer updated' : 'Offer created', ['offers']); if (r?.offer && !offer) replace('offer', { id: r.offer.id }); };
  const fields = {
    basics: [
      { k: 'name', label: 'Name' }, { k: 'valueProp', label: 'Value proposition', type: 'area', placeholder: 'The specific outcome this offer creates' }, [{ k: 'price', label: 'Price', type: 'num' }, { k: 'currency', label: 'Currency', autoCapitalize: 'characters', maxLength: 8 }],
      { k: 'status', label: 'Status', type: 'pick', options: opts([['active', 'Active'], ['archived', 'Archived']]) }, { k: 'productSource', label: 'Product', type: 'pick', options: opts([['manual', 'Manual'], ['products', 'Products catalog'], ['revenue', 'Revenue product']]) },
      v.productSource !== 'manual' && [{ k: 'productId', label: 'Product ID', type: 'code' }, { k: 'planId', label: 'Plan ID', type: 'code' }],
    ],
    audience: [{ k: 'industries', label: 'Industries', placeholder: 'Dental, legal, home services' }, { k: 'geos', label: 'Places', placeholder: 'Bangkok, Singapore, UK' }, { k: 'sizes', label: 'Company sizes', placeholder: '2–20, 21–100' }, { k: 'signals', label: 'Buying signals', placeholder: 'Hiring, new location' }, { k: 'proof', label: 'Proof', type: 'area', hint: 'One point per line' }],
    pitch: [{ k: 'angle', label: 'Angle', type: 'area' }, { k: 'openers', label: 'Openers', type: 'area', hint: 'One per line' }, { k: 'tone', label: 'Tone' }, { k: 'do', label: 'Do', type: 'area', hint: 'One per line' }, { k: 'dont', label: 'Don’t', type: 'area', hint: 'One per line' }, { k: 'objections', label: 'Objections and answers', type: 'area', rows: 5, hint: 'One per line: Too expensive => Start with the smallest slice' }],
    booking: [
      { k: 'ctaType', label: 'Call to action', type: 'pick', options: opts([['book', 'Book a call'], ['buy', 'Buy link'], ['reply', 'Reply']]) }, { k: 'ctaLabel', label: 'Button text' }, { k: 'ctaUrl', label: 'Button link', type: 'url', placeholder: 'https://…' }, { k: 'ctaProvider', label: 'Booking with', type: 'pick', options: opts([['built_in', 'Built-in'], ['calcom', 'Cal.com'], ['calendly', 'Calendly'], ['external', 'External']]) },
      { k: 'bookingEnabled', label: 'Public booking page on', type: 'check' }, { k: 'bookingSlug', label: 'Link ending', type: 'code', placeholder: 'made from the name' }, { k: 'timezone', label: 'Time zone', type: 'code', error: safeTz(v.timezone) ? undefined : 'Use a zone like Asia/Bangkok' }, { k: 'duration', label: 'Length (minutes)', type: 'num' }, { k: 'externalUrl', label: 'Cal.com or Calendly link', type: 'url' },
    ],
  };
  return (
    <SheetFrame title={offer?.name || 'New offer'} footer={<WideButton title="Save offer" disabled={!v.name.trim() || !v.valueProp.trim() || !safeTz(v.timezone)} loading={busy('hub.offers.save')} onPress={save} />}>
      <PillTabs flat label="Offer sections" value={tab} onChange={setTab} tabs={opts([['basics', 'Basics'], ['audience', 'Who it’s for'], ['pitch', 'Pitch'], ['booking', 'Booking'], ...(offer ? [['test', 'Try the pitch']] : [])])} />
      {tab === 'test' ? <PitchTest offer={offer} /> : <Form v={v} set={set} fields={fields[tab]} />}
    </SheetFrame>
  );
}
function PitchTest({ offer }) {
  const { store } = useBiz();
  const busy = useBusy();
  const [who, setWho] = useState('');
  const [out, setOut] = useState(null);
  const [full, setFull] = useState(false);
  const q = useQuery('offers.sample.contacts', 'hub.contacts.list', { limit: 8, hasEmail: true });
  if (!q.data) return q.error ? <ErrorBar text={q.error} onRetry={q.retry} /> : <Loading rows={2} />;
  if (!q.data.contacts.length) return <Empty icon="people-outline" text="Needs a contact with an email" />;
  return (
    <>
      <T v="small" tone="muted">Writes a first message to a real contact from the saved offer. Nothing is sent.</T>
      <Picker label="Contact" value={who || q.data.contacts[0].id} onChange={setWho} options={q.data.contacts.map((c) => ({ key: c.id, label: c.companyName ? `${c.name} · ${c.companyName}` : c.name }))} />
      <Button title="Write a preview" variant="secondary" loading={busy('hub.offers.testPitch')} onPress={async () => { const r = await store.act('hub.offers.testPitch', { offerId: offer.id, contactId: who || q.data.contacts[0].id }, null); if (r) setOut(r); }} />
      {out ? <Card padded tint="neutral" style={{ gap: SPACE.sm }}><T v="bodyStrong">{out.subject}</T><T v="body" selectable>{out.body}</T><Actions items={[{ label: full ? 'Hide what the AI was told' : 'What the AI was told', onPress: () => setFull(!full) }]} />{full ? <T v="small" tone="muted">{out.context}</T> : null}</Card> : null}
    </>
  );
}

// ── Autopilot ─────────────────────────────────────────────────────
function useAutopilot() {
  const campaigns = useQuery('autopilot.campaigns', 'hub.autopilot.campaigns.list', {});
  const offers = useQuery('offers:active', 'hub.offers.list', {});
  const settings = useQuery('autopilot.settings', 'hub.autopilot.settings.get', {}, { maxAge: 60_000 });
  return { campaigns, offers, approvalOnly: settings.data?.approvalOnly === true, settings };
}
export function AutopilotPage() {
  const { open } = useBiz();
  const { campaigns: q, offers } = useAutopilot();
  const wait = notReady(q, 'Autopilot') || notReady(offers, 'Autopilot');
  if (wait) return wait;
  if (!offers.data.offers.length) return <SheetFrame title="Autopilot"><Empty icon="pricetags-outline" text="Create an offer first" hint="Autopilot needs an offer and its pitch before it can find or contact anyone." action="Create offer" onAction={() => open('offer')} /></SheetFrame>;
  return (
    <SheetFrame title="Autopilot" subtitle="Finds leads, checks emails and drafts a sequence" footer={<WideButton title="New autopilot" onPress={() => open('autopilotForm')} />}>
      {q.error ? <ErrorBar text={q.error} stale onRetry={q.retry} /> : null}
      <Actions items={[{ label: 'Replies', icon: 'mail-unread-outline', onPress: () => open('inbox') }]} />
      <View>{q.data.campaigns.map((c, i) => <Row key={c.id} first={!i} lines={2} icon="rocket-outline" title={c.name} sub={`${c.sourceQuery}${c.location ? ` · ${c.location}` : ''}`} tags={[{ label: c.status, tone: c.status === 'active' ? 'ok' : c.error ? 'danger' : 'muted' }]} onPress={() => open('autopilotRun', { id: c.id })} />)}</View>
      {!q.data.campaigns.length ? <Empty icon="rocket-outline" text="No autopilots yet" hint="Saving one does not email anybody." /> : null}
    </SheetFrame>
  );
}
export function AutopilotRunPage({ id }) {
  const { store, open } = useBiz();
  const confirm = useConfirm();
  const busy = useBusy();
  const { campaigns: q, offers, approvalOnly, settings } = useAutopilot();
  const k = useQuery(`autopilot.kpi.${id}`, 'hub.autopilot.kpis', { campaignId: id }, { maxAge: 10_000 });
  const t = useQuery(`autopilot.timeline.${id}`, 'hub.autopilot.timeline', { campaignId: id }, { maxAge: 5000 });
  const c = q.data?.campaigns.find((x) => x.id === id);
  const wait = notReady(q, 'Autopilot');
  if (wait) return wait;
  if (!c) return <SheetFrame title="Autopilot"><Empty text="This autopilot no longer exists" /></SheetFrame>;
  const act = (method, params, done) => store.act(`hub.autopilot.campaigns.${method}`, { id, ...params }, done, ['autopilot']);
  const active = c.status === 'active';
  const auto = c.sendMode === 'auto' && !approvalOnly;
  const d = k.data;
  return (
    <SheetFrame eyebrow={offers.data?.offers.find((o) => o.id === c.offerId)?.name} title={c.name} subtitle={`${c.sourceQuery}${c.location ? ` · ${c.location}` : ''}`} tags={<Tag label={c.status} tone={active ? 'ok' : 'muted'} />}>
      {c.error ? <ErrorBar text={c.error} /> : null}
      <Actions items={[
        active && { label: 'Pause', icon: 'pause', busy: busy('hub.autopilot.campaigns.pause'), onPress: () => act('pause', {}, 'Paused') }, active && { label: 'Run now', icon: 'refresh', busy: busy('hub.autopilot.campaigns.runNow'), onPress: () => act('runNow', {}, 'Run complete') },
        !active && { label: 'Launch drafts', icon: 'play', primary: true, busy: busy('hub.autopilot.campaigns.launch'), onPress: () => act('launch', { liveSend: false }, 'Launched in draft approval mode') },
        !active && c.schedule.sender?.senderId && settings.data && { label: auto ? 'Launch live' : 'Launch · send approved', icon: 'mail-outline', danger: auto, onPress: () => confirm(auto ? ASK.launchLive() : ASK.launchApproved(), () => act('launch', { liveSend: true, confirm: true }, auto ? 'Live sending enabled' : 'Approved drafts will send').then(Boolean)) },
        { label: 'Edit', icon: 'create-outline', onPress: () => open('autopilotForm', { id }) },
      ]} />
      {k.error ? <ErrorBar text={k.error} onRetry={k.retry} /> : null}
      <KpiGrid>
        <Kpi label="Found" loading={k.loading} value={d ? num(d.scraped) : '–'} sub={d ? `${num(d.verified)} with a checked email` : ''} />
        <Kpi label="Contacted" loading={k.loading} value={d ? num(d.contacted) : '–'} sub={d ? `${pct(d.replyRateBps / 1e4, 1)} replied` : ''} />
        <Kpi label="Interested" loading={k.loading} value={d ? num(d.positive) : '–'} sub={d ? `${num(d.replies)} replies` : ''} onPress={() => open('inbox')} />
        <Kpi label="Booked" loading={k.loading} value={d ? num(d.booked) : '–'} sub={d ? `${num(d.won)} won · ${money(d.revenueCents)}` : ''} />
      </KpiGrid>
      <Facts items={[{ label: 'Runs', value: `${c.schedule.cadence}, ${num(c.schedule.leadsPerRun)} leads each` }, { label: 'Sends', value: `${c.schedule.sendWindow.start} to ${c.schedule.sendWindow.end} ${c.schedule.timezone}` }, { label: 'Daily limit', value: `${num(c.dailyCap)}, ${num(c.warmupDays)} warm-up days` }, { label: 'Delivery', value: !c.liveSendEnabled ? 'Drafts for approval' : auto ? 'Live' : 'Approved only' }, { label: 'Last run', value: c.lastRunAt ? relTime(c.lastRunAt) : 'never' }, { label: 'Next run', value: c.nextRunAt ? relTime(c.nextRunAt) : undefined }]} />
      <Block title="Messages">{c.sequence.map((s, i) => <View key={i}><T v="bodyStrong">{i + 1}. {s.subject}</T><T v="small" tone="muted">{s.delayMinutes ? `after ${Math.round(s.delayMinutes / 144) / 10} days` : 'right away'} · {s.instruction}</T></View>)}</Block>
      <Block title="What happened">{t.error ? <ErrorBar text={t.error} onRetry={t.retry} /> : t.loading ? <Loading rows={2} /> : t.data?.events?.length ? <View>{t.data.events.slice(0, 12).map((e, i) => <Row key={e.id || i} first={!i} dotTone="gold" title={words(e.action || 'event')} valueSub={relTime(Number(e.occurred_at))} />)}</View> : <T v="small" tone="muted">Launch and run it to see every step here.</T>}</Block>
    </SheetFrame>
  );
}
export function AutopilotFormPage({ id }) {
  const a = useAutopilot();
  const senders = useQuery('camp:snd', 'hub.email.senders.list', {}, { maxAge: 60_000 });
  const wait = notReady(a.campaigns, 'Autopilot') || notReady(a.offers, 'Autopilot') || notReady(senders, 'Autopilot') || notReady(a.settings, 'Autopilot');
  if (wait) return wait;
  return <AutopilotForm current={a.campaigns.data.campaigns.find((c) => c.id === id)} offers={a.offers.data.offers} senders={senders.data.senders} approvalOnly={a.approvalOnly} />;
}
function AutopilotForm({ current, offers, senders, approvalOnly }) {
  const { store, replace, back } = useBiz();
  const busy = useBusy();
  const [tab, setTab] = useState('who');
  const [v, set] = useForm(() => autopilotForm(current, offers));
  const step = (i, p) => set('steps', v.steps.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const ready = v.offerId && v.name.trim() && v.sourceQuery.trim() && v.steps.some((s) => s.subject.trim()) && safeTz(v.timezone);
  const save = async () => { const r = await store.act('hub.autopilot.campaigns.save', autopilotPayload(v, current, approvalOnly), 'Autopilot saved. Nothing sends until you launch it.', ['autopilot']); if (r) { if (current) back(); else replace('autopilotRun', { id: r.campaign.id }); } };
  return (
    <SheetFrame title={current ? `Edit ${current.name}` : 'New autopilot'} subtitle="Saving does not email anyone" footer={<WideButton title="Save autopilot" disabled={!ready} loading={busy('hub.autopilot.campaigns.save')} onPress={save} />}>
      <PillTabs flat label="Autopilot steps" value={tab} onChange={setTab} tabs={opts([['who', 'Who'], ['messages', 'Messages'], ['sending', 'Sending']])} />
      {tab === 'who' ? <Form v={v} set={set} fields={[{ k: 'name', label: 'Name' }, { k: 'offerId', label: 'Offer', type: 'pick', options: offers.map((o) => ({ key: o.id, label: o.name })) }, { k: 'sourceQuery', label: 'Kind of business', placeholder: 'dentists' }, { k: 'location', label: 'Where', placeholder: 'Bangkok' }, [{ k: 'country', label: 'Country code', autoCapitalize: 'characters', maxLength: 2 }, { k: 'minScore', label: 'Lowest score', type: 'num' }], { k: 'leadsPerRun', label: 'Leads each run', type: 'num' }, { k: 'requireVerified', label: 'Only checked emails', type: 'check' }, { k: 'allowExisting', label: 'Include people already in your contacts', type: 'check' }]} /> : null}
      {tab === 'messages' ? v.steps.map((s, i) => <Block key={i} title={`Message ${i + 1}`}><Field label="Subject" value={s.subject} onChangeText={(x) => step(i, { subject: x })} helper={i ? 'Leave empty to skip this message' : undefined} /><Field label="What the AI should write" value={s.instruction} onChangeText={(x) => step(i, { instruction: x })} /><Field label="Wait (minutes)" value={s.delay} onChangeText={(x) => step(i, { delay: x })} keyboardType="numeric" helper="1440 = 1 day" /></Block>) : null}
      {tab === 'sending' ? <><Form v={v} set={set} fields={[{ k: 'cadence', label: 'Runs', type: 'pick', options: opts([['daily', 'Daily'], ['weekdays', 'Weekdays'], ['manual', 'Only by hand']]) }, { k: 'senderId', label: 'Send from', type: 'pick', options: [{ key: '', label: 'Drafts only' }, ...senders.map((s) => ({ key: s.id, label: s.label }))] }, !approvalOnly && { k: 'sendMode', label: 'Approval', type: 'pick', options: opts([['approval', 'I approve each message'], ['auto', 'Send on its own']]) }, [{ k: 'windowStart', label: 'From', placeholder: '09:00' }, { k: 'windowEnd', label: 'To', placeholder: '17:00' }], { k: 'timezone', label: 'Time zone', type: 'code', error: safeTz(v.timezone) ? undefined : 'Use a zone like Asia/Bangkok' }, [{ k: 'dailyCap', label: 'Daily limit', type: 'num' }, { k: 'warmupDays', label: 'Warm-up days', type: 'num' }]]} /><T v="small" tone="muted">It always stops when somebody replies or books. Live sending asks you again at launch.</T></> : null}
    </SheetFrame>
  );
}

const REPLY_TONE = { interested: 'ok', unsubscribe: 'danger', objection: 'warn', ooo: 'muted' };
export function InboxPage() {
  const { openRecord } = useBiz();
  const q = useQuery('autopilot.inbox', 'hub.autopilot.inbox.list', {}, { maxAge: 8000 });
  const [id, setId] = useState(null);
  const wait = notReady(q, 'Replies');
  if (wait) return wait;
  return (
    <SheetFrame title="Replies" subtitle="Answers to your outreach. Approving keeps a draft, it does not send.">
      {q.error ? <ErrorBar text={q.error} stale onRetry={q.retry} /> : null}
      {q.data.replies.map((r) => (
        <Card key={r.id} padded tint="neutral" style={{ gap: SPACE.sm }}>
          <Row first avatar={r.contact_name || r.email} title={r.contact_name || r.email} sub={`${r.campaign_name} · ${relTime(r.received_at)}`} tags={[{ label: words(r.classification), tone: REPLY_TONE[r.classification] || 'gold' }, r.status !== 'new' && r.status !== 'pending' && { label: words(r.status) }].filter(Boolean)} onPress={() => setId(id === r.id ? null : r.id)} />
          {id === r.id ? <Reply r={r} openContact={() => openRecord('contact', r.contact_id)} /> : <T v="small" tone="muted" lines={2}>{r.body}</T>}
        </Card>
      ))}
      {!q.data.replies.length ? <Empty icon="mail-open-outline" text="No replies yet" hint="Answers to active autopilots are sorted and drafted here." /> : null}
    </SheetFrame>
  );
}
function Reply({ r, openContact }) {
  const { store } = useBiz();
  const [text, setText] = useState(r.draft_response || '');
  const act = (params, done) => store.act('hub.autopilot.inbox.update', { id: r.id, ...params }, done, ['autopilot.inbox']);
  return (
    <>
      {r.subject ? <T v="bodyStrong">{r.subject}</T> : null}<T v="body" selectable>{r.body}</T><T v="caption" tone="faint">{Math.round(r.confidence * 100)}% sure: {words(r.classification)} · {r.offer_name}</T>
      <Field label="Draft answer" value={text} onChangeText={setText} multiline rows={5} />
      <Actions items={[{ label: 'Approve draft', icon: 'checkmark', primary: true, disabled: !text.trim(), onPress: () => act({ status: 'approved', draftResponse: text }, 'Approved as draft') }, { label: 'Dismiss', onPress: () => act({ status: 'dismissed' }, 'Dismissed') }, r.contact_id && { label: 'Contact', icon: 'person-outline', onPress: openContact }]} />
    </>
  );
}

// ── Find leads ────────────────────────────────────────────────────
export function LeadsPage() {
  const { store, open } = useBiz();
  const busy = useBusy();
  const p = useQuery('leads:providers', 'hub.leadgen.providers', {}, { maxAge: 60_000 });
  const jobs = useQuery('leads:jobs', 'hub.leadgen.jobs', { limit: 12 });
  const [v, set] = useForm({ query: '', location: '', limit: 40, providers: null });
  const search = (p.data?.providers || []).filter((x) => x.kind === 'search');
  const ready = search.filter((x) => x.availability.ok);
  const chosen = v.providers || ready.filter((x) => x.enabled).map((x) => x.id);
  const go = async () => { const r = await store.act('hub.leadgen.search', { query: v.query.trim(), location: v.location.trim() || undefined, limit: v.limit, providers: chosen }, null, ['leads:jobs']); if (r) open('leadJob', { id: r.jobId }); };
  const list = jobs.data?.jobs || [];
  return (
    <SheetFrame title="Find leads" subtitle="Reads public listings and the businesses’ own websites" footer={<WideButton title="Find leads" disabled={!v.query.trim() || !chosen.length} loading={busy('hub.leadgen.search')} onPress={go} />}>
      <Form v={v} set={set} fields={[{ k: 'query', label: 'What kind of business?', placeholder: 'dentists, roofers, coffee shops' }, { k: 'location', label: 'Where?', placeholder: 'Austin, TX' }, { k: 'limit', label: 'How many', type: 'pick', options: [20, 40, 80, 150].map((x) => ({ key: x, label: String(x) })) }]} />
      {p.error ? <ErrorBar text={p.error} onRetry={p.retry} /> : ready.length ? <Choices multi label="Sources" options={ready.map((x) => ({ key: x.id, label: x.label }))} value={chosen} onChange={(x) => set('providers', chosen.includes(x) ? chosen.filter((y) => y !== x) : [...chosen, x])} /> : null}
      <Actions items={[{ label: 'Sources and keys', icon: 'key-outline', onPress: () => open('leadSources') }]} />
      {jobs.error ? <ErrorBar text={jobs.error} onRetry={jobs.retry} /> : null}
      {list.length ? <Block title="Recent searches"><View>{list.map((j, i) => <Row key={j.id} first={!i} icon="search-outline" title={`${j.query}${j.location ? ` · ${j.location}` : ''}`} sub={`${num(j.resultCount)} found · ${num(j.importedCount)} imported · ${relTime(j.createdAt)}`} tags={[{ label: j.status, tone: j.status === 'done' ? 'ok' : j.status === 'error' ? 'danger' : 'gold' }]} onPress={() => open('leadJob', { id: j.id })} />)}</View></Block> : null}
    </SheetFrame>
  );
}
export function LeadJobPage({ id }) {
  const { store, openRecord } = useBiz();
  const busy = useBusy();
  const [min, setMin] = useState(0);
  const [email, setEmail] = useState(false);
  const [sel, setSel] = useState([]);
  const [tags, setTags] = useState(null);
  const [deals, setDeals] = useState(true);
  const [openId, setOpenId] = useState(null);
  const q = useQuery(`leads:job:${id}:${min}:${email}`, 'hub.leadgen.job', { jobId: id, minScore: min || undefined, hasEmail: email || undefined, limit: 200 }, { maxAge: 3000 });
  const job = q.data?.job;
  const running = job?.status === 'running' || job?.status === 'queued';
  usePoll(running, q.retry);
  const rows = q.data?.results || [];
  const fresh = rows.filter((r) => r.status === 'new');
  const picked = sel.filter((x) => fresh.some((r) => r.id === x));
  const ids = picked.length ? picked : fresh.map((r) => r.id);
  const save = async () => { const r = await store.act('hub.leadgen.import', { jobId: id, resultIds: ids, tags: splitList(tags ?? job.query), createDeals: deals }, (x) => `Imported ${num(x.created)} new, ${num(x.updated)} updated${deals ? '. Deals opened in New.' : ''}`, ['leads', 'contact', 'deals', 'pipeline', 'overview']); if (r) setSel([]); };
  if (!job) return notReady(q, 'Search results');
  return (
    <SheetFrame title={job.query} subtitle={`${job.location ? `${job.location} · ` : ''}${job.providers.join(' + ')} · ${relTime(job.createdAt)}`} tags={<Tag label={running ? JOB_STAGE[job.progress.stage] || job.progress.stage : job.status === 'error' ? 'Failed' : `${num(job.resultCount)} found`} tone={running ? 'gold' : job.status === 'error' ? 'danger' : 'ok'} />}
      footer={fresh.length ? <WideButton title={picked.length ? `Import ${picked.length} selected` : `Import all ${fresh.length}`} loading={busy('hub.leadgen.import')} onPress={save} /> : null}>
      {q.error || job.error ? <ErrorBar text={q.error || job.error} onRetry={q.retry} /> : null}
      {running ? <><ProgressBar value={jobPct(job.progress) / 100} /><T v="small" tone="muted">{num(job.progress.found)} found · {num(job.progress.enriched)} websites read · {num(job.progress.verified)} emails checked</T></> : null}
      <StatFilter value={min} onChange={setMin} options={[{ key: 0, label: 'All' }, { key: 40, label: 'Score 40+' }, { key: 60, label: 'Score 60+' }]} />
      <Check label="Only with an email" value={email} onChange={setEmail} />
      {fresh.length ? <><Field label="Tags for the import" value={tags ?? job.query} onChangeText={setTags} /><Check label="Open a deal for each" value={deals} onChange={setDeals} /></> : null}
      <View>{rows.map((r, i) => { const d = r.data; const on = sel.includes(r.id); return (
        <View key={r.id}>
          <Row first={!i} lines={2} title={d.name} sub={[d.category, d.city, d.email || 'no email'].filter(Boolean).join(' · ')} value={String(r.score)} valueSub="score" tags={[r.status === 'imported' ? { label: 'Imported', tone: 'ok' } : d.existing?.contactId || d.existing?.companyId ? { label: 'In your contacts', tone: 'gold' } : null, d.email && d.emailStatus && { label: `email ${d.emailStatus}`, tone: d.emailStatus === 'valid' ? 'ok' : d.emailStatus === 'invalid' ? 'danger' : 'muted' }].filter(Boolean)} right={r.status === 'new' ? <BarIcon icon={on ? 'checkbox' : 'square-outline'} on={on} label={`${on ? 'Deselect' : 'Select'} ${d.name}`} onPress={() => setSel(on ? sel.filter((x) => x !== r.id) : [...sel, r.id])} /> : undefined} onPress={() => setOpenId(openId === r.id ? null : r.id)} />
          {openId === r.id ? <View style={{ gap: SPACE.sm, paddingBottom: SPACE.md }}><Facts items={[{ label: 'Phone', value: d.phone }, { label: 'Address', value: d.address }, { label: 'Rating', value: d.rating ? `${d.rating}${d.reviewCount ? ` from ${num(d.reviewCount)} reviews` : ''}` : undefined }, { label: 'People', value: (d.people || []).map((x) => (x.title ? `${x.name}, ${x.title}` : x.name)).join('; ') }, { label: 'Why this score', value: (d.scoreReasons || []).join('; ') }, { label: 'Found by', value: d.providers.join(', ') }]} /><Actions items={[d.website && { label: 'Website', icon: 'open-outline', onPress: () => openLink(store, /^https?:/.test(d.website) ? d.website : `https://${d.website}`) }, r.contactId && { label: 'Contact', icon: 'person-outline', onPress: () => openRecord('contact', r.contactId) }]} /></View> : null}
        </View>
      ); })}</View>
      {!rows.length && !running ? <Empty icon="search-outline" text="No businesses matched" hint="Try a broader kind of business or a larger area." /> : null}
      {rows.length ? <T v="caption" tone="faint">{[...new Set(rows.flatMap((r) => r.data.attribution || []))].join(' · ')}</T> : null}
    </SheetFrame>
  );
}
export function LeadSourcesPage() {
  const { store, back } = useBiz();
  const busy = useBusy();
  const [edits, setEdits] = useState({});
  const q = useQuery('leads:providers', 'hub.leadgen.providers', {}, { maxAge: 60_000 });
  const wait = notReady(q, 'Lead sources');
  if (wait) return wait;
  const set = (id, k, x) => setEdits((e) => ({ ...e, [id]: { ...e[id], [k]: x } }));
  return (
    <SheetFrame title="Lead sources" footer={<WideButton title="Save" disabled={!Object.keys(edits).length} loading={busy('hub.leadgen.config.set')} onPress={async () => { if (await store.act('hub.leadgen.config.set', { providers: edits }, 'Sources saved', ['leads'])) back(); }} />}>
      {[['search', 'Find businesses'], ['enrich', 'Add details'], ['verify', 'Check emails']].map(([kind, title]) => <Block key={kind} title={title}>{q.data.providers.filter((p) => p.kind === kind).map((p) => (
        <Card key={p.id} padded tint="neutral" style={{ gap: SPACE.sm }}>
          <Check label={p.label} hint={p.availability.ok ? p.description : `${p.description} ${p.availability.reason || 'Needs setup'}`} value={edits[p.id]?.enabled ?? p.enabled} onChange={(x) => set(p.id, 'enabled', x)} />
          {p.notice ? <T v="small" tone="warn">{p.notice}</T> : null}
          {p.requires?.serviceUrl || p.config.serviceUrl !== undefined ? <Field label="Service address" value={edits[p.id]?.serviceUrl ?? p.config.serviceUrl ?? ''} onChangeText={(x) => set(p.id, 'serviceUrl', x)} autoCapitalize="none" autoCorrect={false} /> : null}
          {p.requires?.key ? <Field label="API key" value={edits[p.id]?.apiKey ?? ''} onChangeText={(x) => set(p.id, 'apiKey', x)} secureTextEntry autoCapitalize="none" autoComplete="off" placeholder={p.config.apiKey ? 'Saved. Leave blank to keep.' : 'Paste key'} /> : null}
          {p.id === 'osm' ? <Field label="Address lookup service" value={edits.osm?.geocoderUrl ?? p.config.geocoderUrl ?? ''} onChangeText={(x) => set('osm', 'geocoderUrl', x)} autoCapitalize="none" autoCorrect={false} placeholder="Default" /> : null}
        </Card>
      ))}</Block>)}
    </SheetFrame>
  );
}

// ── Imports ───────────────────────────────────────────────────────
const IMPORTED = ['imports', 'contact', 'overview', 'deals', 'pipeline'];
export function ImportsPage() {
  const { store, open } = useBiz();
  const confirm = useConfirm();
  const busy = useBusy();
  const [reading, setReading] = useState(false);
  const q = useQuery('imports:list', 'hub.imports.list', {});
  const pick = async () => {
    setReading(true);
    try {
      const res = await require('expo-document-picker').getDocumentAsync({ copyToCacheDirectory: true, type: '*/*' });
      const file = res.canceled ? null : res.assets?.[0];
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) { store.toast('That file is over 25 MB. Split it and import the parts.', 'err'); return; }
      const r = await store.act('hub.imports.preview', { fileName: file.name, contentBase64: await readAssetBase64(file), options: { strategy: 'fill', createDeals: false } }, null);
      if (r) open('importCheck', { preview: r });
    } catch (e) { store.toast(`Couldn’t read that file: ${e?.message || e}`, 'err'); } finally { setReading(false); }
  };
  const rows = (q.data?.imports || []).filter((b) => b.status !== 'previewed');
  return (
    <SheetFrame title="Imports" subtitle="CSV, Excel, vCard or a Google Contacts export" footer={<WideButton title="Choose a file" loading={reading || busy('hub.imports.preview')} onPress={pick} />}>
      <T v="small" tone="muted">You check the columns before anything is saved. Duplicates are merged and every import can be undone.</T>
      {q.error ? <ErrorBar text={q.error} onRetry={q.retry} /> : q.loading ? <Loading /> : null}
      <View>{rows.map((b, i) => <Row key={b.id} first={!i} lines={2} icon="document-outline" title={b.fileName} sub={`${importDone(b)} · ${relTime(b.committedAt ?? b.createdAt)}${b.tags?.length ? ` · ${b.tags.join(', ')}` : ''}`} tags={b.status === 'committed' ? [] : [{ label: b.status }]} right={b.status === 'committed' ? <Button title="Undo" size="sm" variant="ghost" accessibilityLabel={`Undo ${b.fileName}`} onPress={() => confirm(ASK.undoImport(b.fileName), () => store.act('hub.imports.undo', { id: b.id }, (x) => `Undone: ${num(x.undo.deleted)} removed, ${num(x.undo.restored)} restored`, IMPORTED).then(Boolean))} /> : undefined} />)}</View>
      {q.data && !rows.length ? <Empty icon="cloud-upload-outline" text="No imports yet" /> : null}
    </SheetFrame>
  );
}
export function ImportCheckPage({ preview }) {
  const { store, back } = useBiz();
  const busy = useBusy();
  const [batch, setBatch] = useState(preview.batch);
  const [mapping, setMapping] = useState(preview.batch.mapping);
  const [v, set] = useForm({ strategy: 'fill', createDeals: false, tags: '', sourceName: '' });
  const r = batch.report;
  const options = (o = v) => ({ strategy: o.strategy, createDeals: o.createDeals, tags: splitList(o.tags), sourceName: o.sourceName.trim() });
  const check = async (m, o = v) => { setMapping(m); const x = await store.act('hub.imports.revalidate', { id: batch.id, mapping: m, options: options(o) }, null); if (x) setBatch(x.batch); };
  const n = importCount(r, v.strategy);
  const save = async () => {
    const x = await store.act('hub.imports.commit', { id: batch.id, mapping, options: options() }, null, IMPORTED);
    if (!x) return;
    back();
    store.toast(`Imported: ${importDone(x.batch)}`, 'ok', () => store.act('hub.imports.undo', { id: x.batch.id }, 'Import undone', IMPORTED));
  };
  return (
    <SheetFrame title="Check the import" subtitle={batch.fileName} footer={<WideButton title={`Import ${num(n)} contacts`} disabled={!r?.valid || busy('hub.imports.revalidate')} loading={busy('hub.imports.commit')} onPress={save} />}>
      <KpiGrid><Kpi label="New" value={num(r?.willCreate)} sub={`of ${num(r?.total)} rows`} /><Kpi label="Already there" value={num(r?.willUpdate)} sub={v.strategy === 'skip' ? 'skipped' : v.strategy === 'overwrite' ? 'overwritten' : 'empty fields filled'} /><Kpi label="Errors" tone={r?.errors ? 'danger' : 'text'} value={num(r?.errors)} sub={`${num(r?.warnings)} warnings`} /><Kpi label="Repeats" value={num(r?.duplicatesInFile)} sub="rows merged" /></KpiGrid>
      <Picker label="When a contact already exists" value={v.strategy} onChange={(x) => { set('strategy', x); check(mapping, { ...v, strategy: x }); }} options={opts([['fill', 'Only fill empty fields'], ['overwrite', 'File wins'], ['skip', 'Skip them']])} />
      <Form v={v} set={set} fields={[{ k: 'tags', label: 'Tag everyone', placeholder: 'expo-2026, newsletter' }, { k: 'sourceName', label: 'Source name', placeholder: batch.fileName }, { k: 'createDeals', label: 'Open a deal for each new lead', type: 'check' }]} />
      <Block title="Columns" hint="Matched for you. Change anything that is wrong.">{preview.headers.map((h, i) => <View key={`${h}${i}`} style={{ gap: 4 }}><Picker label={h} options={mappingOptions(h, preview.fields, mapping)} value={mapping[h]} onChange={(f) => check({ ...mapping, [h]: f })} /><T v="caption" tone="faint" lines={1}>{preview.sample.slice(0, 3).map((row) => row[i]).filter(Boolean).join(' · ') || 'empty'}</T></View>)}</Block>
      {r?.issues?.length ? <Block title="Needs a look">{r.issues.slice(0, 40).map((x, i) => <T key={i} v="small" tone="muted">Row {x.row}: {x.message}</T>)}</Block> : null}
    </SheetFrame>
  );
}
