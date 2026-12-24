/** Email campaigns: sequences, templates, audiences, the never-email list, senders and limits. Mirrors web campaigns.ts. */
import React, { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Button, Card, Field, SPACE } from '../../ui-kit';
import { useBiz, useQuery } from './context';
import { Actions, BarIcon, Choices, Empty, ErrorBar, Facts, Kpi, KpiGrid, Loading, Picker, PillTabs, Row, T, Tag } from './kit';
import { SheetFrame, WideButton } from './sheet-frame';
import { Block, Form, notReady, useBusy, useCopy, useForm, usePoll } from './growth-kit';
import { useConfirm } from './sheets-hub';
import { ASK, DELAYS, EMAIL_VARS, SENDER_KIND, audienceFilter, audienceForm, campaignGaps, campaignPayload, campaignTone, delayLabel, filterLabel, words } from './growth-model';
import { LIFECYCLE_LABEL, date, num, pct, relTime } from './hub-model';

const useTemplates = () => useQuery('camp:tpl', 'hub.email.templates.list', {}, { maxAge: 60_000 });
const useSenders = () => useQuery('camp:snd', 'hub.email.senders.list', {}, { maxAge: 60_000 });
const useSegments = () => useQuery('camp:seg', 'hub.email.segments.list', {}, { maxAge: 60_000 });
const useSettings = () => useQuery('camp:settings', 'hub.email.settings.get', {}, { maxAge: 60_000 });
const isLive = (c) => c.status === 'active' || c.status === 'running';
/** Waits for typing to stop, so a preview is asked for once. */
function useSettled(value, ms = 600) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function CampaignsPage({ tab: first }) {
  const { open } = useBiz();
  const [tab, setTab] = useState(first || 'list');
  const q = useQuery('camp:list', 'hub.email.campaigns.list', {});
  const tpl = useTemplates();
  const seg = useSegments();
  const snd = useSenders();
  const set = useSettings();
  const s = set.data?.settings;
  const gaps = set.data && snd.data ? [!snd.data.senders.length && 'connect a sender', !s.publicBaseUrl && 'set your public address', !s.physicalAddress && 'add your postal address'].filter(Boolean) : [];
  const templates = tpl.data?.templates || [];
  const foot = { list: templates.length ? ['New campaign', 'campaignForm'] : ['Write a template first', 'template'], templates: ['New template', 'template'], audiences: ['New audience', 'audience'], senders: ['Connect a sender', 'sender'] }[tab];
  return (
    <SheetFrame title="Campaigns" subtitle="Sent from your own mailbox" footer={foot ? <WideButton title={foot[0]} disabled={tab === 'list' && !tpl.data} onPress={() => open(foot[1])} /> : null}>
      {gaps.length && tab !== 'senders' ? <Row first lines={2} icon="alert-circle-outline" tone="warn" title={`Before sending: ${gaps.join(', ')}`} onPress={() => setTab('senders')} /> : null}
      <PillTabs flat label="Campaign sections" value={tab} onChange={setTab} tabs={[{ key: 'list', label: 'Campaigns', count: q.data?.campaigns?.length || undefined }, { key: 'templates', label: 'Templates', count: templates.length || undefined }, { key: 'audiences', label: 'Audiences', count: seg.data?.segments?.length || undefined }, { key: 'never', label: 'Never email' }, { key: 'senders', label: 'Senders and limits' }]} />
      {tab === 'list' ? <List q={q} empty="No campaigns yet" hint="Pick who to email, write a short sequence and send through your own mailbox.">{(q.data?.campaigns || []).map((c, i) => <Row key={c.id} first={!i} lines={2} icon="mail-outline" title={c.name} sub={`${c.steps.length} step${c.steps.length === 1 ? '' : 's'} · ${c.startedAt ? `started ${relTime(c.startedAt)}` : `created ${date(c.createdAt)}`}`} tags={[{ label: c.status, tone: campaignTone(c.status) }]} onPress={() => open('campaign', { id: c.id })} />)}</List> : null}
      {tab === 'templates' ? <List q={tpl} empty="Write your first email" hint="An unsubscribe link is added for you.">{templates.map((t, i) => <Row key={t.id} first={!i} lines={2} icon="document-text-outline" title={t.name} sub={t.subject} valueSub={relTime(t.updatedAt)} onPress={() => open('template', { id: t.id })} />)}</List> : null}
      {tab === 'audiences' ? <Audiences q={seg} /> : null}
      {tab === 'never' ? <Never /> : null}
      {tab === 'senders' ? <Senders q={snd} settings={set} /> : null}
    </SheetFrame>
  );
}
function List({ q, empty, hint, children }) {
  if (!q.data) return q.error ? <ErrorBar text={q.error} onRetry={q.retry} /> : <Loading />;
  return React.Children.count(children) ? <View>{children}</View> : <Empty icon="mail-outline" text={empty} hint={hint} />;
}

export function CampaignPage({ id }) {
  const { store, open } = useBiz();
  const confirm = useConfirm();
  const busy = useBusy();
  const q = useQuery('camp:list', 'hub.email.campaigns.list', {});
  const c = q.data?.campaigns.find((x) => x.id === id);
  const m = useQuery(`camp:metrics:${id}`, 'hub.email.campaigns.metrics', { id }, { maxAge: 8000, enabled: Boolean(c) });
  usePoll(Boolean(c && isLive(c)), m.retry, 10_000);
  const wait = notReady(q, 'Campaign');
  if (wait) return wait;
  if (!c) return <SheetFrame title="Campaign"><Empty text="This campaign no longer exists" /></SheetFrame>;
  const act = (verb, done) => store.act(`hub.email.campaigns.${verb}`, { id }, done, ['camp']);
  const d = m.data;
  const t = d?.totals;
  return (
    <SheetFrame title={c.name} subtitle={c.startedAt ? `Started ${relTime(c.startedAt)}` : `Created ${date(c.createdAt)}`} tags={<Tag label={c.status} tone={campaignTone(c.status)} />}
      footer={c.status === 'draft' ? <><WideButton title="Edit" variant="ghost" onPress={() => open('campaignForm', { id })} /><WideButton title="Start…" onPress={() => open('campaignStart', { id })} /></> : isLive(c) ? <WideButton title="Pause" variant="secondary" loading={busy('hub.email.campaigns.pause')} onPress={() => act('pause', 'Paused')} /> : c.status === 'paused' ? <><WideButton title="Stop" variant="danger" onPress={() => confirm(ASK.stopCampaign(), () => act('stop', 'Stopped').then(Boolean))} /><WideButton title="Resume" loading={busy('hub.email.campaigns.resume')} onPress={() => act('resume', 'Resumed')} /></> : null}>
      {m.error ? <ErrorBar text={m.error} stale={Boolean(d)} onRetry={m.retry} /> : null}
      <KpiGrid>
        <Kpi label="Enrolled" loading={m.loading} value={d ? num(d.enrolled) : '–'} sub={d ? Object.entries(d.skipReasons).map(([k, v]) => `${v} ${words(k)}`).join(' · ') || 'skipped none' : ''} />
        <Kpi label="Sent" loading={m.loading} value={t ? num(t.sent) : '–'} sub={t ? `${num(t.delivered)} delivered · ${num(t.failed)} failed` : ''} />
        <Kpi label="Opened" loading={m.loading} value={t ? pct(t.openRate) : '–'} sub={t ? `${num(t.uniqueOpens)} people` : ''} />
        <Kpi label="Clicked" loading={m.loading} value={t ? pct(t.clickRate) : '–'} sub={t ? `${num(t.uniqueClicks)} people` : ''} />
        <Kpi label="Replied" loading={m.loading} value={t ? pct(t.replyRate) : '–'} sub={t ? `${num(t.replies)} people` : ''} />
        <Kpi label="Bounced" tone={t?.bounces ? 'warn' : 'text'} loading={m.loading} value={t ? pct(t.bounceRate) : '–'} sub={t ? `${num(t.unsubscribes)} unsubscribed` : ''} />
      </KpiGrid>
      <Block title="Sequence"><View>{c.steps.map((s, i) => { const x = d?.steps.find((y) => y.position === (s.position ?? i)); return <Row key={s.id || i} first={!i} lines={2} icon="mail-outline" title={`${i + 1}. ${s.templateName || x?.templateName || 'Template'}`} sub={x?.sent ? `${num(x.sent)} sent · ${pct(x.openRate)} opened · ${pct(x.clickRate)} clicked · ${num(x.replies)} replies` : i ? delayLabel(s.delayMinutes) : s.delayMinutes ? delayLabel(s.delayMinutes) : 'right away'} onPress={() => open('template', { id: s.templateId })} />; })}</View></Block>
      <Facts items={[{ label: 'Speed', value: `${num(c.perMinute)} a minute, ${num(c.perDay)} a day` }, { label: 'From', value: [c.fromName, c.fromEmail].filter(Boolean).join(' · ') }, { label: 'Reply to', value: c.replyTo }, { label: 'On a reply', value: c.stopOnReply ? 'Stops for that person' : 'Keeps going' }, { label: 'Opt-in', value: c.requireOptIn ? 'Only people who opted in' : 'Not required' }, { label: 'Link tag', value: c.utmCampaign }]} />
    </SheetFrame>
  );
}

/** Starting always shows who it will reach first. */
export function CampaignStartPage({ id }) {
  const { store, back } = useBiz();
  const busy = useBusy();
  const [to, setTo] = useState('');
  const q = useQuery('camp:list', 'hub.email.campaigns.list', {});
  const set = useSettings();
  const c = q.data?.campaigns.find((x) => x.id === id);
  const p = useQuery(`camp:startprev:${id}`, 'hub.email.segments.preview', c?.segmentId ? { id: c.segmentId, sample: 5 } : { filter: { hasEmail: true }, sample: 5 }, { enabled: Boolean(c?.segmentId), maxAge: 5000 });
  const wait = notReady(q, 'Start campaign') || notReady(set, 'Start campaign');
  if (wait) return wait;
  const missing = campaignGaps(set.data.settings);
  const start = async () => {
    const r = await store.act('hub.email.campaigns.start', { id }, (x) => { const skipped = Object.values(x.skipped ?? {}).reduce((a, b) => a + b, 0); return `Started: ${num(x.enrolled)} enrolled${skipped ? `, ${num(skipped)} skipped` : ''}`; }, ['camp', 'overview']);
    if (r) back();
  };
  return (
    <SheetFrame title={`Start "${c.name}"?`} footer={<><WideButton title="Not yet" variant="ghost" onPress={back} /><WideButton title="Start sending" disabled={missing.length > 0 || (c.segmentId && !p.data)} loading={busy('hub.email.campaigns.start')} onPress={start} /></>}>
      <T v="body" tone="muted">This sends real emails from your sender. {c.steps.length} step{c.steps.length === 1 ? '' : 's'}, at most {num(c.perMinute)} a minute and {num(c.perDay)} a day{c.stopOnReply ? ', stopping for anyone who replies' : ''}. Suppressed, bounced{c.requireOptIn ? ' and not-opted-in' : ''} contacts are skipped automatically.</T>
      {c.segmentId ? p.error ? <ErrorBar text={p.error} onRetry={p.retry} /> : p.data ? <Reach data={p.data} /> : <Loading rows={1} /> : null}
      {missing.length ? <T v="body" tone="danger">Add {missing.join(' and ')} in Senders and limits before starting.</T> : null}
      <Block title="Send a test to yourself first"><Field label="Your email" value={to} onChangeText={setTo} keyboardType="email-address" autoCapitalize="none" /><Button title="Send test" variant="secondary" disabled={!/^\S+@\S+\.\S+$/.test(to.trim())} loading={busy('hub.email.campaigns.testSend')} onPress={() => store.act('hub.email.campaigns.testSend', { id, toEmail: to.trim() }, `Test sent to ${to.trim()}`)} /></Block>
    </SheetFrame>
  );
}
const Reach = ({ data }) => <Card padded tint="neutral"><T v="metricSmall">{num(data.withEmail)}</T><T v="small" tone="muted">people with an email · {num(data.optedIn)} opted in{data.sample.length ? ` · like ${data.sample.map((s) => s.name).join(', ')}` : ''}</T></Card>;

function AudienceFields({ v, set }) {
  const filter = useSettled(JSON.stringify(audienceFilter(v)));
  const p = useQuery(`camp:preview:${filter}`, 'hub.email.segments.preview', { filter: JSON.parse(filter), sample: 6 }, { maxAge: 10_000 });
  return (
    <>
      <Choices multi label="Who" options={Object.entries(LIFECYCLE_LABEL).map(([key, label]) => ({ key, label }))} value={v.lifecycle} onChange={(k) => set('lifecycle', v.lifecycle.includes(k) ? v.lifecycle.filter((x) => x !== k) : [...v.lifecycle, k])} />
      <Form v={v} set={set} fields={[[{ k: 'tag', label: 'With tag', placeholder: 'any' }, { k: 'minScore', label: 'Lowest score', type: 'num' }], { k: 'exclude', label: 'Leave out tags', placeholder: 'customer, do-not-email' }, { k: 'optedIn', label: 'Only people who opted in to marketing', type: 'check' }]} />
      {p.error ? <ErrorBar text={p.error} onRetry={p.retry} /> : p.data ? <Reach data={p.data} /> : <Loading rows={1} />}
    </>
  );
}

export function CampaignFormPage({ id }) {
  const { open } = useBiz();
  const q = useQuery('camp:list', 'hub.email.campaigns.list', {});
  const tpl = useTemplates();
  const seg = useSegments();
  const snd = useSenders();
  const wait = notReady(q, 'Campaign') || notReady(tpl, 'Campaign') || notReady(seg, 'Campaign') || notReady(snd, 'Campaign');
  if (wait) return wait;
  if (!tpl.data.templates.length) return <SheetFrame title="New campaign"><Empty icon="document-text-outline" text="Write an email template first" action="New template" onAction={() => open('template')} /></SheetFrame>;
  if (!snd.data.senders.length) return <SheetFrame title="New campaign"><Empty icon="mail-outline" text="Connect a sender first" hint="Your own mailbox or a delivery service." action="Connect a sender" onAction={() => open('sender')} /></SheetFrame>;
  return <CampaignForm c={q.data.campaigns.find((x) => x.id === id)} templates={tpl.data.templates} segments={seg.data.segments} senders={snd.data.senders} />;
}
function CampaignForm({ c, templates, segments, senders }) {
  const { store, replace, back } = useBiz();
  const busy = useBusy();
  const [v, set] = useForm(() => ({
    name: c?.name || '', segmentId: c?.segmentId || '', audience: audienceForm(), steps: c?.steps.map((s) => ({ templateId: s.templateId, delayMinutes: s.delayMinutes })) || [{ templateId: templates[0].id, delayMinutes: 0 }],
    senderId: c?.sender?.senderId || senders[0].id, fromName: c?.fromName || '', replyTo: c?.replyTo || '', perMinute: String(c?.perMinute ?? 20), perDay: String(c?.perDay ?? 400), stopOnReply: c?.stopOnReply ?? true, trackOpens: c?.trackOpens ?? true, trackClicks: c?.trackClicks ?? true, requireOptIn: c?.requireOptIn ?? false,
  }));
  const step = (i, p) => set('steps', v.steps.map((s, j) => (j === i ? { ...s, ...p } : s)));
  const save = async () => { const r = await store.act('hub.email.campaigns.save', campaignPayload(v, c?.id), 'Campaign saved as a draft', ['camp']); if (r) { if (c) back(); else replace('campaign', { id: r.campaign.id }); } };
  return (
    <SheetFrame title={c ? `Edit ${c.name}` : 'New campaign'} subtitle="Saved as a draft. Nothing is sent." footer={<WideButton title="Save draft" disabled={!v.name.trim() || !v.steps.length} loading={busy('hub.email.campaigns.save')} onPress={save} />}>
      <Field label="Name" value={v.name} onChangeText={(x) => set('name', x)} placeholder="October outreach, roofers" />
      <Block title="Who gets it"><Picker label="Audience" value={v.segmentId} onChange={(x) => set('segmentId', x)} options={[{ key: '', label: 'Choose people here' }, ...segments.map((s) => ({ key: s.id, label: s.name }))]} />{v.segmentId ? <T v="small" tone="muted">{filterLabel(segments.find((s) => s.id === v.segmentId)?.filter)}</T> : <AudienceFields v={v.audience} set={(k, x) => set('audience', { ...v.audience, [k]: x })} />}</Block>
      <Block title="Sequence">
        {v.steps.map((s, i) => <Card key={i} padded tint="neutral" style={{ gap: SPACE.sm }}><View style={{ flexDirection: 'row', alignItems: 'center' }}><T v="bodyStrong" style={{ flex: 1 }}>Step {i + 1}</T>{v.steps.length > 1 ? <BarIcon icon="close" label={`Remove step ${i + 1}`} onPress={() => set('steps', v.steps.filter((_, j) => j !== i))} /> : null}</View><Picker label="Email" value={s.templateId} onChange={(x) => step(i, { templateId: x })} options={templates.map((t) => ({ key: t.id, label: t.name }))} /><Picker label="When" value={s.delayMinutes} onChange={(x) => step(i, { delayMinutes: x })} options={[...new Set([...DELAYS, s.delayMinutes])].sort((a, b) => a - b).map((m) => ({ key: m, label: !m && !i ? 'Right away' : delayLabel(m) }))} /></Card>)}
        <Actions items={[{ label: 'Add follow-up', icon: 'add', onPress: () => set('steps', [...v.steps, { templateId: templates[0].id, delayMinutes: 4320 }]) }]} />
      </Block>
      <Block title="Sending"><Form v={v} set={set} fields={[{ k: 'senderId', label: 'Send with', type: 'pick', options: senders.map((s) => ({ key: s.id, label: s.label })) }, { k: 'fromName', label: 'From name', placeholder: 'Jane at Acme' }, { k: 'replyTo', label: 'Reply to', type: 'email', placeholder: 'the sender’s address' }, [{ k: 'perMinute', label: 'Max a minute', type: 'num' }, { k: 'perDay', label: 'Max a day', type: 'num' }], { k: 'stopOnReply', label: 'Stop when they reply', type: 'check' }, { k: 'trackOpens', label: 'Track opens', type: 'check' }, { k: 'trackClicks', label: 'Track clicks', type: 'check' }, { k: 'requireOptIn', label: 'Only contacts who opted in', type: 'check' }]} /></Block>
    </SheetFrame>
  );
}

export function TemplatePage({ id }) {
  const q = useTemplates();
  const wait = notReady(q, 'Template');
  if (wait) return wait;
  return <TemplateForm key={id || 'new'} t={q.data.templates.find((x) => x.id === id)} />;
}
function TemplateForm({ t }) {
  const { store, back } = useBiz();
  const busy = useBusy();
  const [v, set] = useForm({ name: t?.name || '', subject: t?.subject || '', body: t?.text || t?.html || 'Hi {{first_name|there}},\n\n\n\nBest,\n{{sender_name}}' });
  const asked = useSettled(JSON.stringify({ subject: v.subject, text: v.body }));
  const p = useQuery(`camp:tplprev:${asked}`, 'hub.email.templates.preview', JSON.parse(asked), { maxAge: 60_000 });
  return (
    <SheetFrame title={t ? `Edit ${t.name}` : 'New template'} footer={<WideButton title="Save template" disabled={!v.name.trim() || !v.subject.trim()} loading={busy('hub.email.templates.save')} onPress={async () => { if (await store.act('hub.email.templates.save', { id: t?.id, name: v.name.trim(), subject: v.subject.trim(), text: v.body }, 'Template saved', ['camp'])) back(); }} />}>
      <Form v={v} set={set} fields={[{ k: 'name', label: 'Name', placeholder: 'Intro, local business' }, { k: 'subject', label: 'Subject', placeholder: 'Quick question about {{company|your business}}' }, { k: 'body', label: 'Message', type: 'area', rows: 9 }]} />
      <Actions items={EMAIL_VARS.slice(0, 5).map((x) => ({ label: words(x), icon: 'add', onPress: () => set('body', `${v.body}{{${x}}}`) }))} />
      <T v="small" tone="muted">Tap a word to add it at the end. An unsubscribe link and your postal address are added for you.</T>
      <Block title="Preview">{p.error ? <ErrorBar text={p.error} onRetry={p.retry} /> : p.data ? <Card padded tint="neutral" style={{ gap: SPACE.sm }}><T v="bodyStrong">{p.data.subject}</T><T v="body">{p.data.text}</T>{(p.data.warnings || []).map((w) => <T key={w} v="small" tone="warn">{w}</T>)}</Card> : <Loading rows={2} />}</Block>
    </SheetFrame>
  );
}

function Audiences({ q }) {
  const { store } = useBiz();
  const confirm = useConfirm();
  return <List q={q} empty="Save an audience" hint="A live filter over your contacts that you can use in any campaign.">{(q.data?.segments || []).map((s, i) => <Row key={s.id} first={!i} lines={2} icon="people-outline" title={s.name} sub={filterLabel(s.filter)} right={<BarIcon icon="trash-outline" label={`Delete ${s.name}`} onPress={() => confirm(ASK.audience(s.name), () => store.act('hub.email.segments.delete', { id: s.id }, 'Deleted', ['camp']).then(Boolean))} />} />)}</List>;
}
export function AudiencePage() {
  const { store, back } = useBiz();
  const busy = useBusy();
  const [name, setName] = useState('');
  const [v, set] = useForm(() => audienceForm({ lifecycle: ['lead'] }));
  return (
    <SheetFrame title="New audience" footer={<WideButton title="Save audience" disabled={!name.trim()} loading={busy('hub.email.segments.save')} onPress={async () => { if (await store.act('hub.email.segments.save', { name: name.trim(), filter: audienceFilter(v) }, 'Audience saved', ['camp'])) back(); }} />}>
      <Field label="Name" value={name} onChangeText={setName} placeholder="Warm leads in Texas" /><AudienceFields v={v} set={set} />
    </SheetFrame>
  );
}

function Never() {
  const { store } = useBiz();
  const busy = useBusy();
  const [text, setText] = useState('');
  const q = useQuery('camp:sup', 'hub.email.suppressions.list', { limit: 200 });
  const emails = text.split(/[\s,;]+/).filter(Boolean);
  const add = async () => { if (await store.act('hub.email.suppressions.add', { emails, reason: 'manual' }, `${emails.length} added`, ['camp:sup'])) setText(''); };
  return (
    <>
      <T v="small" tone="muted">{q.data ? `${num(q.data.total)} address${q.data.total === 1 ? '' : 'es'}. ` : ''}Unsubscribes, bounces and complaints land here on their own.</T>
      <Field label="Add emails" value={text} onChangeText={setText} multiline rows={2} autoCapitalize="none" placeholder="Paste one or many" />
      <Button title={emails.length > 1 ? `Never email these ${emails.length}` : 'Never email'} variant="secondary" disabled={!emails.length} loading={busy('hub.email.suppressions.add')} onPress={add} />
      <List q={q} empty="Nobody is on the list">{(q.data?.items || []).map((s, i) => <Row key={s.email} first={!i} title={s.email} sub={`${words(s.reason)} · ${relTime(s.createdAt)}`} right={<Button title="Remove" size="sm" variant="ghost" accessibilityLabel={`Remove ${s.email}`} onPress={() => store.act('hub.email.suppressions.remove', { email: s.email }, 'Removed', ['camp:sup'])} />} />)}</List>
    </>
  );
}

function Senders({ q, settings }) {
  const { store } = useBiz();
  const confirm = useConfirm();
  const copy = useCopy();
  return (
    <>
      <List q={q} empty="No sender yet" hint="Use your own mailbox or a delivery service. Nothing goes through InfiniBot servers.">{(q.data?.senders || []).map((s, i) => <View key={s.id}><Row first={!i} lines={2} icon="mail-outline" title={s.label} sub={[SENDER_KIND[s.kind] || s.kind, s.fromEmail].filter(Boolean).join(' · ')} /><Actions items={[{ label: 'Test', icon: 'pulse-outline', onPress: async () => { const r = await store.act('hub.email.senders.test', { id: s.id }, (x) => (x.verify.ok ? 'Connection works' : null)); if (r && !r.verify.ok) store.toast(`Connection failed: ${r.verify.error || 'unknown'}`, 'err'); } }, s.webhookUrl && { label: 'Copy webhook', icon: 'copy-outline', onPress: () => copy(s.webhookUrl, 'Webhook address') }, { label: 'Remove', icon: 'trash-outline', danger: true, onPress: () => confirm(ASK.sender(s.label), () => store.act('hub.email.senders.remove', { id: s.id }, 'Removed', ['camp']).then(Boolean)) }]} /></View>)}</List>
      {settings.data ? <Limits s={settings.data.settings} /> : settings.error ? <ErrorBar text={settings.error} onRetry={settings.retry} /> : <Loading rows={2} />}
    </>
  );
}
function Limits({ s }) {
  const { store } = useBiz();
  const busy = useBusy();
  const [v, set] = useForm({ publicBaseUrl: s.publicBaseUrl || '', companyName: s.companyName || '', physicalAddress: s.physicalAddress || '', globalPerMinute: String(s.globalPerMinute ?? 60), globalPerDay: String(s.globalPerDay ?? 2000) });
  const save = () => store.act('hub.email.settings.save', { publicBaseUrl: v.publicBaseUrl.trim() || null, physicalAddress: v.physicalAddress.trim() || null, companyName: v.companyName.trim() || null, globalPerMinute: Number(v.globalPerMinute), globalPerDay: Number(v.globalPerDay) }, 'Settings saved', ['camp', 'track']);
  return <Block title="Rules and limits"><Form v={v} set={set} fields={[{ k: 'publicBaseUrl', label: 'Public address of this InfiniBot', type: 'url', placeholder: 'https://bot.yourdomain.com', hint: 'Unsubscribe and tracking links point here' }, { k: 'companyName', label: 'Company name' }, { k: 'physicalAddress', label: 'Postal address', hint: 'Required by law in marketing email' }, [{ k: 'globalPerMinute', label: 'Max a minute', type: 'num' }, { k: 'globalPerDay', label: 'Max a day', type: 'num' }]]} /><Button title="Save" loading={busy('hub.email.settings.save')} disabled={!(Number(v.globalPerMinute) > 0 && Number(v.globalPerDay) > 0)} onPress={save} /></Block>;
}

export function SenderPage() {
  const { store, back } = useBiz();
  const busy = useBusy();
  const [v, set] = useForm({ kind: 'smtp-account', label: '', fromName: '', fromEmail: '', accountId: '', host: '', port: '587', user: '', pass: '', region: '', apiKey: '', webhookSigningSecret: '', messageStream: 'broadcast' });
  const acc = useQuery('camp:emailaccounts', 'email.accounts.list', {}, { maxAge: 60_000, enabled: v.kind === 'smtp-account' });
  const accounts = Array.isArray(acc.data) ? acc.data : acc.data?.accounts || [];
  const extra = {
    'smtp-account': accounts.length ? [{ k: 'accountId', label: 'Email account', type: 'pick', options: accounts.map((a) => ({ key: a.id, label: a.email })) }] : [],
    'smtp-custom': [[{ k: 'host', label: 'SMTP host', type: 'code', placeholder: 'smtp.yourhost.com' }, { k: 'port', label: 'Port', type: 'num' }], { k: 'user', label: 'Username', type: 'code' }, { k: 'pass', label: 'Password', type: 'secret' }],
    'ses-smtp': [{ k: 'region', label: 'AWS region', type: 'code', placeholder: 'us-east-1' }, { k: 'user', label: 'SMTP username', type: 'code' }, { k: 'pass', label: 'SMTP password', type: 'secret' }],
    resend: [{ k: 'apiKey', label: 'Resend API key', type: 'secret', placeholder: 're_…' }, { k: 'webhookSigningSecret', label: 'Webhook secret (optional)', type: 'secret', placeholder: 'whsec_…' }],
    postmark: [{ k: 'apiKey', label: 'Postmark server token', type: 'secret' }, { k: 'messageStream', label: 'Message stream', type: 'code' }], gmail: [],
  }[v.kind];
  const keys = extra.flat().map((f) => f.k);
  const need = { 'smtp-account': ['accountId'], 'smtp-custom': ['host'], 'ses-smtp': ['region', 'user', 'pass'], resend: ['apiKey'], postmark: ['apiKey'], gmail: [] }[v.kind];
  const save = async () => {
    const params = { kind: v.kind, label: v.label.trim(), fromName: v.fromName.trim(), fromEmail: v.fromEmail.trim(), ...Object.fromEntries(keys.map((k) => [k, k === 'port' ? Number(v.port) : v[k].trim()])) };
    const r = await store.act('hub.email.senders.save', params, 'Sender connected', ['camp']);
    if (!r) return;
    back();
    const x = await store.act('hub.email.senders.test', { id: r.sender.id }, (y) => (y.verify.ok ? 'Connected, and the connection works' : null));
    if (x && !x.verify.ok) store.toast(`Saved, but the connection failed: ${x.verify.error || 'unknown'}`, 'err');
  };
  return (
    <SheetFrame title="Connect a sender" footer={<WideButton title="Connect" disabled={!v.label.trim() || need.some((k) => !v[k])} loading={busy('hub.email.senders.save')} onPress={save} />}>
      <Picker label="Kind" options={Object.entries(SENDER_KIND).map(([key, label]) => ({ key, label }))} value={v.kind} onChange={(x) => set('kind', x)} />
      <Form v={v} set={set} fields={[{ k: 'label', label: 'Name', placeholder: 'Sales mailbox' }, { k: 'fromName', label: 'From name', placeholder: 'Jane at Acme' }, { k: 'fromEmail', label: 'From email', type: 'email', placeholder: 'jane@acme.com' }, ...extra]} />
      {v.kind === 'smtp-account' && acc.data && !accounts.length ? <T v="small" tone="warn">No email accounts yet. Add one in Inbox first, or pick another kind.</T> : null}
      <T v="small" tone="muted">{v.kind === 'gmail' ? 'Uses the connected Gmail account, as plain text without open tracking.' : 'Keys are encrypted on your computer and never shown again.'}</T>
    </SheetFrame>
  );
}

/** One email to one contact, from their record. */
export function EmailOnePage({ contact }) {
  const { store, open, back } = useBiz();
  const busy = useBusy();
  const tpl = useTemplates();
  const snd = useSenders();
  const [v, set] = useForm({ senderId: '', templateId: '', subject: '', text: '' });
  const wait = notReady(snd, `Email ${contact.name}`);
  if (wait) return wait;
  const senders = snd.data.senders;
  if (!senders.length) return <SheetFrame title={`Email ${contact.name}`}><Empty icon="mail-outline" text="Connect a sender first" action="Connect a sender" onAction={() => open('sender')} /></SheetFrame>;
  const send = async () => {
    const r = await store.act('hub.email.sendOne', { contactId: contact.id, senderId: v.senderId || senders[0].id, templateId: v.templateId || undefined, subject: v.subject.trim() || undefined, text: v.text.trim() || undefined }, (x) => (x.ok ? `Sent to ${contact.email}` : null), ['contact', 'overview']);
    if (r?.ok) back(); else if (r) store.toast(`Not sent: ${r.error || 'unknown'}`, 'err');
  };
  return (
    <SheetFrame title={`Email ${contact.name}`} subtitle={contact.email} footer={<WideButton title="Send" disabled={!v.templateId && !(v.subject.trim() && v.text.trim())} loading={busy('hub.email.sendOne')} onPress={send} />}>
      <Form v={{ ...v, senderId: v.senderId || senders[0].id }} set={set} fields={[{ k: 'senderId', label: 'Send with', type: 'pick', options: senders.map((s) => ({ key: s.id, label: s.label })) }, { k: 'templateId', label: 'Start from', type: 'pick', options: [{ key: '', label: 'Write it here' }, ...(tpl.data?.templates || []).map((t) => ({ key: t.id, label: t.name }))] }, { k: 'subject', label: 'Subject', placeholder: v.templateId ? 'from the template' : '' }, { k: 'text', label: 'Message', type: 'area', rows: 6, placeholder: v.templateId ? 'from the template' : 'Hi {{first_name|there}}, …' }]} />
    </SheetFrame>
  );
}
