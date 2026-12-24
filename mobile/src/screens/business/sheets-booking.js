/** Scheduling (agenda, event types, leads, hours, calendars, settings) and offer bookings. Mirrors web scheduling.ts and bookings.ts. */
import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';

import { Button, Card, Field, SPACE } from '../../ui-kit';
import { useBiz, useQuery } from './context';
import { Actions, BarIcon, Check, Choices, DateRow, Empty, ErrorBar, Facts, Kpi, KpiGrid, Loading, Picker, PillTabs, Row, StatFilter, T, Tag } from './kit';
import { SheetFrame, WideButton } from './sheet-frame';
import { Block, Form, notReady, useBusy, useCopy, useForm } from './growth-kit';
import { openLink } from './open-link';
import { useConfirm } from './sheets-hub';
import { APPT, ASK, PLACE, WEEK, agenda, atHour, byDay, eventForm, eventPayload, hoursText, minutesLabel, onDay, parseHours, phoneTz, safeTz, words } from './growth-model';
import { num, relTime } from './hub-model';

const SCH = ['hub.scheduling', 'overview'];
const OVERVIEW = ['hub.scheduling.overview', 'hub.scheduling.overview', {}];
const defaultSchedule = (o) => o.schedules.find((s) => s.isDefault) || o.schedules[0];
const ownerTz = (o) => safeTz(defaultSchedule(o)?.timezone) || phoneTz();
const LEAD = { partial: ['Partial', 'muted'], qualified: ['Qualified', 'ok'], disqualified: ['Disqualified', 'warn'], booked: ['Booked', 'gold'] };

export function SchedulingPage({ tab: first, filter }) {
  const { open } = useBiz();
  const [tab, setTab] = useState(first || 'agenda');
  const q = useQuery(...OVERVIEW);
  const wait = notReady(q, 'Scheduling');
  if (wait) return wait;
  const o = q.data;
  const Tab = { agenda: Agenda, events: Events, leads: Leads, hours: Hours, calendars: Calendars, settings: Settings }[tab];
  const todo = o.checklist.filter((c) => !c.done);
  const step = { event_type: 'events', calendar: 'calendars' };
  return (
    <SheetFrame title="Scheduling" subtitle={`Times in ${ownerTz(o).replace(/_/g, ' ')}`} footer={tab === 'agenda' ? <WideButton title="New booking" disabled={!o.eventTypes.some((e) => e.status === 'active')} onPress={() => open('slot')} /> : tab === 'events' ? <WideButton title="New event type" onPress={() => open('eventType')} /> : null}>
      {q.error ? <ErrorBar text={q.error} stale onRetry={q.retry} /> : null}
      <PillTabs flat label="Scheduling sections" value={tab} onChange={setTab} tabs={[{ key: 'agenda', label: 'Agenda', count: o.pending || undefined }, { key: 'events', label: 'Event types' }, { key: 'leads', label: 'Leads' }, { key: 'hours', label: 'Hours' }, { key: 'calendars', label: 'Calendars' }, { key: 'settings', label: 'Settings' }]} />
      {tab === 'agenda' && todo.length ? <View>{todo.map((c, i) => <Row key={c.id} first={!i} icon="ellipse-outline" tone="warn" title={c.label} sub={`Setup ${o.checklist.length - todo.length} of ${o.checklist.length} done`} onPress={() => setTab(step[c.id] || 'settings')} />)}</View> : null}
      <Tab o={o} q={q} filter={filter} />
    </SheetFrame>
  );
}

function Agenda({ o, filter: first }) {
  const { open } = useBiz();
  const [f, setF] = useState(first || 'upcoming');
  const [from] = useState(() => Date.now() - 30 * 86_400_000);
  const past = useQuery('hub.scheduling.past', 'hub.scheduling.appointments.list', { from, to: from + 30 * 86_400_000, limit: 300 }, { enabled: f === 'past' });
  const tz = ownerTz(o);
  const now = Date.now();
  const live = o.appointments.filter((a) => a.endsAt > now);
  const rows = agenda(f === 'past' ? past.data?.appointments || [] : o.appointments, f, now);
  return (
    <>
      <KpiGrid>
        <Kpi label="Confirmed" value={num(live.filter((a) => a.status === 'confirmed').length)} sub="next 60 days" onPress={() => setF('upcoming')} />
        <Kpi label="Needs approval" tone={o.pending ? 'warn' : 'text'} value={num(o.pending)} sub={o.pending ? 'waiting on you' : 'nothing waiting'} onPress={() => setF('pending')} />
      </KpiGrid>
      <StatFilter value={f} onChange={setF} options={[{ key: 'upcoming', label: 'Upcoming' }, { key: 'pending', label: 'Needs approval', count: o.pending }, { key: 'all', label: 'All, 60 days' }, { key: 'past', label: 'Past 30 days' }]} />
      {f === 'past' && past.error ? <ErrorBar text={past.error} onRetry={past.retry} /> : null}
      {f === 'past' && past.loading ? <Loading /> : null}
      {byDay(rows, (a) => a.startsAt, tz).map(([day, list]) => <Block key={day} title={day}><View>{list.map((a, i) => <Row key={a.id} first={!i} icon="calendar-outline" tone={APPT[a.status]?.[1]} title={`${atHour(a.startsAt, tz)} · ${a.name}`} sub={o.eventTypes.find((e) => e.id === a.eventTypeId)?.name || 'Deleted event type'} tags={[{ label: APPT[a.status]?.[0] || a.status, tone: APPT[a.status]?.[1] }]} onPress={() => open('appt', { id: a.id, seed: a })} />)}</View></Block>)}
      {!rows.length && !(f === 'past' && past.loading) ? <Empty icon="calendar-outline" text={f === 'pending' ? 'Nothing waiting for approval' : f === 'past' ? 'No appointments in the last 30 days' : 'No upcoming appointments'} hint={f === 'past' ? undefined : 'Share your booking link, or add a booking yourself.'} /> : null}
    </>
  );
}

export function ApptPage({ id, seed }) {
  const { store, open } = useBiz();
  const busy = useBusy();
  const q = useQuery(...OVERVIEW);
  const wait = notReady(q, seed.name);
  if (wait) return wait;
  const o = q.data;
  const a = o.appointments.find((x) => x.id === id) || seed;
  const et = o.eventTypes.find((e) => e.id === a.eventTypeId);
  const tz = ownerTz(o);
  const started = a.startsAt <= Date.now();
  const act = (method, params, done) => store.act(`hub.scheduling.appointments.${method}`, { id, ...params }, done, SCH);
  const theirs = a.timezone && a.timezone !== tz ? `${atHour(a.startsAt, safeTz(a.timezone))} (${a.timezone})` : undefined;
  return (
    <SheetFrame eyebrow={et?.name || 'Appointment'} title={a.name} subtitle={`${onDay(a.startsAt, tz)}, ${atHour(a.startsAt, tz)} to ${atHour(a.endsAt, tz)}`} tags={<Tag label={APPT[a.status]?.[0] || a.status} tone={APPT[a.status]?.[1]} />}
      footer={a.status === 'pending' ? <><WideButton title="Decline" variant="danger" onPress={() => open('apptReason', { a, decline: true, tz })} /><WideButton title="Approve" loading={busy('hub.scheduling.appointments.confirm')} onPress={() => act('confirm', {}, `Approved: ${a.name} is confirmed`)} /></> : a.status === 'confirmed' && started ? <><WideButton title="No-show" variant="danger" onPress={() => act('outcome', { status: 'no_show' }, 'Marked no-show')} /><WideButton title="Completed" onPress={() => act('outcome', { status: 'completed' }, 'Marked completed')} /></> : null}>
      <Actions items={[
        a.joinUrl && /confirmed|pending/.test(a.status) && { label: 'Join', icon: 'videocam-outline', primary: a.status === 'confirmed', onPress: () => openLink(store, a.joinUrl) },
        { label: 'Email', icon: 'mail-outline', onPress: () => openLink(store, `mailto:${a.email}`) }, a.phone && { label: 'Call', icon: 'call-outline', onPress: () => openLink(store, `tel:${a.phone.replace(/[^\d+]/g, '')}`) },
        a.status === 'confirmed' && !started && { label: 'Reschedule', icon: 'time-outline', onPress: () => open('slot', { a, tz }) }, a.status === 'confirmed' && !started && { label: 'Cancel booking', icon: 'close', danger: true, onPress: () => open('apptReason', { a, tz }) },
      ]} />
      <Facts items={[{ label: 'Email', value: a.email }, { label: 'Phone', value: a.phone }, { label: 'Their time', value: theirs }, { label: 'Booked by', value: a.source === 'agent' ? 'An agent' : a.source === 'admin' ? 'You' : 'The booking page' }, { label: 'Reason', value: a.cancelReason }, { label: 'Notes', value: a.notes }]} />
      {Object.entries(a.answers || {}).some(([, v]) => v) ? <Block title="Answers">{Object.entries(a.answers).filter(([, v]) => v).map(([k, v]) => <View key={k}><T v="label" tone="muted">{et?.questions.find((x) => x.id === k)?.label || k}</T><T v="body">{String(v)}</T></View>)}</Block> : null}
    </SheetFrame>
  );
}

export function ApptReasonPage({ a, decline, tz }) {
  const { store, back } = useBiz();
  const busy = useBusy();
  const [reason, setReason] = useState('');
  const method = `hub.scheduling.appointments.${decline ? 'decline' : 'cancel'}`;
  return (
    <SheetFrame title={decline ? `Decline ${a.name}’s request` : `Cancel ${a.name}’s booking`} footer={<><WideButton title="Back" variant="ghost" onPress={back} /><WideButton title={decline ? 'Decline request' : 'Cancel booking'} variant="danger" loading={busy(method)} onPress={async () => { if (await store.act(method, { id: a.id, reason: reason.trim() || undefined }, decline ? 'Request declined' : 'Booking cancelled', SCH)) back(); }} /></>}>
      <T v="body" tone="muted">{onDay(a.startsAt, tz)} at {atHour(a.startsAt, tz)}. The time slot opens up again and {a.email} is told.</T>
      <Field label="Reason (optional, shared with the invitee)" value={reason} onChangeText={setReason} multiline rows={3} placeholder={decline ? 'e.g. Not a fit for this call' : 'e.g. Something came up, please pick a new time'} />
    </SheetFrame>
  );
}

/** Pick an open time: to move a booking (with `a`), or to add one. */
export function SlotPage({ a }) {
  const { store, back } = useBiz();
  const busy = useBusy();
  const q = useQuery(...OVERVIEW);
  const active = (q.data?.eventTypes || []).filter((e) => e.status === 'active');
  const [v, set] = useForm({ type: a?.eventTypeId || '', day: '', at: null, name: '', email: '', notes: '', notify: true });
  const type = v.type || active[0]?.id;
  const s = useQuery(`hub.scheduling.slots.${type}`, 'hub.scheduling.slots', { eventType: type, max: 120 }, { enabled: Boolean(type), maxAge: 20_000 });
  const wait = notReady(q, a ? `Reschedule ${a.name}` : 'New booking');
  if (wait) return wait;
  const tz = safeTz(s.data?.timezone) || phoneTz();
  const days = byDay(s.data?.slots || [], (x) => x.startsAt, tz);
  const day = days.find(([d]) => d === v.day) || days[0];
  const method = `hub.scheduling.appointments.${a ? 'reschedule' : 'book'}`;
  const ok = v.at && (a || (v.name.trim() && /^\S+@\S+\.\S+$/.test(v.email.trim())));
  const save = async () => {
    const params = a ? { id: a.id, startsAt: v.at } : { eventType: type, startsAt: v.at, name: v.name.trim(), email: v.email.trim(), notes: v.notes.trim() || undefined, notifyInvitee: v.notify };
    if (await store.act(method, params, a ? 'Rescheduled: the invitee was notified' : 'Booked', SCH)) back();
  };
  return (
    <SheetFrame title={a ? `Reschedule ${a.name}` : 'New booking'} subtitle={a ? `Now ${onDay(a.startsAt, tz)} at ${atHour(a.startsAt, tz)}. ${a.email} gets an updated invite.` : undefined} footer={<WideButton title={v.at ? `${a ? 'Move to' : 'Book'} ${onDay(v.at, tz)}, ${atHour(v.at, tz)}` : 'Pick a time'} disabled={!ok} loading={busy(method)} onPress={save} />}>
      {a ? null : <Picker label="Event type" value={type} onChange={(x) => { set('type', x); set('at', null); }} options={active.map((e) => ({ key: e.id, label: `${e.name} · ${minutesLabel(e.durationMin)}` }))} />}
      {s.error ? <ErrorBar text={s.error} onRetry={s.retry} /> : null}
      {s.loading ? <Loading rows={2} /> : null}
      {s.data && !days.length ? <Empty icon="time-outline" text="No open times" hint="Widen the hours or the booking window, or check for calendar conflicts." /> : null}
      {day ? <><T v="small" tone="muted">Times in {tz.replace(/_/g, ' ')}</T><ScrollView horizontal showsHorizontalScrollIndicator={false}><Choices options={days.map(([d]) => ({ key: d, label: d }))} value={day[0]} onChange={(d) => set('day', d)} /></ScrollView><Choices label="Start time" options={day[1].map((x) => ({ key: x.startsAt, label: atHour(x.startsAt, tz) }))} value={v.at} onChange={(x) => set('at', x)} /></> : null}
      {a ? null : <Form v={v} set={set} fields={[{ k: 'name', label: 'Name' }, { k: 'email', label: 'Email', type: 'email' }, { k: 'notes', label: 'Notes (optional)', type: 'area', rows: 2 }, { k: 'notify', label: 'Email the invitee a confirmation and calendar invite', type: 'check' }]} />}
    </SheetFrame>
  );
}

function Events({ o }) {
  const { store, open } = useBiz();
  const copy = useCopy();
  return (
    <>
      {o.links.root ? <Actions items={[{ label: 'Open booking page', icon: 'open-outline', onPress: () => openLink(store, o.links.root) }, { label: 'Copy page link', icon: 'copy-outline', onPress: () => copy(o.links.root, 'Link') }]} /> : <T v="small" tone="warn">Not published yet. Set a public address in Settings so people can book you.</T>}
      <View>{o.eventTypes.map((e, i) => <Row key={e.id} first={!i} lines={2} icon="time-outline" tone={e.status === 'active' ? 'primary' : 'muted'} title={e.name} sub={`${minutesLabel(e.durationMin)} · ${PLACE[e.location.kind]} · ${minutesLabel(e.minNoticeMin)} notice`} tags={[e.status === 'active' ? { label: 'Active', tone: 'ok' } : { label: 'Disabled' }, e.requiresConfirmation && { label: 'Needs approval', tone: 'warn' }, e.visibility === 'secret' && { label: 'Secret' }].filter(Boolean)} onPress={() => open('eventType', { id: e.id })} />)}</View>
      {!o.eventTypes.length ? <Empty icon="calendar-outline" text="No event types yet" hint="An event type is one bookable meeting, like a 30-minute intro call." /> : null}
    </>
  );
}

export function EventTypePage({ id }) {
  const q = useQuery(...OVERVIEW);
  const wait = notReady(q, 'Event type');
  if (wait) return wait;
  return <EventTypeForm key={id || 'new'} o={q.data} e={q.data.eventTypes.find((x) => x.id === id)} />;
}
function EventTypeForm({ o, e }) {
  const { store, back, web } = useBiz();
  const confirm = useConfirm();
  const copy = useCopy();
  const busy = useBusy();
  const [v, set] = useForm(() => eventForm(e, o));
  const link = o.links.eventTypes.find((l) => l.slug === e?.slug);
  const save = async () => { if (await store.act('hub.scheduling.eventTypes.save', eventPayload(v, e), e ? 'Event type saved' : 'Event type created', SCH)) back(); };
  const place = { zoom: ['Zoom link', o.settings.zoomLink ? `Blank = ${o.settings.zoomLink}` : 'https://zoom.us/j/…'], custom_link: ['Meeting link', o.settings.defaultCallLink ? `Blank = ${o.settings.defaultCallLink}` : 'https://…'], phone: ['Phone details', 'e.g. I’ll call the number they enter'], in_person: ['Address', 'Street, city'] }[v.place];
  const active = e?.status === 'active';
  return (
    <SheetFrame title={e ? e.name : 'New event type'} tags={e ? <Tag label={active ? 'Active' : 'Disabled'} tone={active ? 'ok' : 'muted'} /> : null} footer={<WideButton title={e ? 'Save changes' : 'Create event type'} disabled={!v.name.trim()} loading={busy('hub.scheduling.eventTypes.save')} onPress={save} />}>
      {e ? <Actions items={[
        link?.url && { label: 'Copy link', icon: 'link-outline', onPress: () => copy(link.url, 'Link') }, link?.embed && { label: 'Copy embed code', icon: 'code-slash-outline', onPress: () => copy(link.embed, 'Embed code') },
        { label: active ? 'Disable' : 'Enable', icon: active ? 'pause' : 'play', onPress: () => store.act('hub.scheduling.eventTypes.save', { eventType: { id: e.id, status: active ? 'disabled' : 'active' } }, active ? 'Event type disabled' : 'Event type enabled', SCH) },
        { label: 'Delete', icon: 'trash-outline', danger: true, onPress: () => confirm(ASK.eventType(e.name), async () => { if (!await store.act('hub.scheduling.eventTypes.delete', { id: e.id }, (r) => (r.deleted ? 'Event type deleted' : 'It has bookings, so it was disabled instead'), SCH)) return false; back(); return true; }) },
      ]} /> : null}
      <Form v={v} set={set} fields={[
        { k: 'name', label: 'Name', placeholder: 'Intro call' }, { k: 'slug', label: 'Link ending', type: 'code', placeholder: 'made from the name' }, { k: 'description', label: 'Description', type: 'area', placeholder: 'Shown on the booking page' },
        { k: 'visibility', label: 'Visibility', type: 'pick', options: [{ key: 'public', label: 'On your page' }, { key: 'secret', label: 'Only via its link' }] }, { k: 'requiresConfirmation', label: 'Requests need my approval', type: 'check' },
        [{ k: 'durationMin', label: 'Length (min)', type: 'num' }, { k: 'slotStepMin', label: 'Starts every (min)', type: 'num' }], [{ k: 'bufferBeforeMin', label: 'Gap before (min)', type: 'num' }, { k: 'bufferAfterMin', label: 'Gap after (min)', type: 'num' }],
        [{ k: 'minNoticeMin', label: 'Notice (min)', type: 'num' }, { k: 'horizonDays', label: 'Days ahead', type: 'num' }], [{ k: 'dailyLimit', label: 'Max a day', type: 'num', placeholder: 'No limit' }, { k: 'weeklyLimit', label: 'Max a week', type: 'num', placeholder: 'No limit' }],
        { k: 'scheduleId', label: 'Hours', type: 'pick', options: [{ key: '', label: `Default (${defaultSchedule(o)?.name || 'none'})` }, ...o.schedules.map((s) => ({ key: s.id, label: s.name }))] },
        { k: 'place', label: 'Where it happens', type: 'pick', options: Object.entries(PLACE).map(([key, label]) => ({ key, label })) }, place && { k: 'placeValue', label: place[0], placeholder: place[1] },
      ]} />
      {v.place === 'google_meet' && !o.googleConnected ? <T v="small" tone="warn">Google Calendar is not connected, so no Meet link can be made.</T> : null}
      <Choices multi label="Reminders before the call" value={v.reminders} onChange={(m) => set('reminders', v.reminders.includes(m) ? v.reminders.filter((x) => x !== m) : [...v.reminders, m])} options={[...new Set([1440, 120, 60, 15, ...v.reminders])].sort((x, y) => y - x).map((m) => ({ key: m, label: minutesLabel(m) }))} />
      {e ? <Block title="Form and lead scoring" hint="Saving here leaves these as they are."><Facts items={[{ label: 'Questions', value: e.questions.length ? e.questions.map((x) => x.label).join(', ') : 'Name and email only' }, { label: 'Scoring rules', value: num(e.intake?.qualification?.rules?.length) }, { label: 'Routing rules', value: num(e.intake?.routing?.length) }, { label: 'Hosts', value: e.hosts.map((h) => h.name).join(', ') || 'You' }]} /><Button title="Edit questions and scoring (web)" variant="ghost" onPress={() => web('/hub?view=scheduling', 'Scheduling')} /></Block> : null}
    </SheetFrame>
  );
}

function Leads({ o }) {
  const { store } = useBiz();
  const confirm = useConfirm();
  const copy = useCopy();
  const busy = useBusy();
  const [f, setF] = useState('all');
  const [openId, setOpenId] = useState(null);
  const q = useQuery('hub.scheduling.leads', 'hub.scheduling.leads.list', { limit: 200 });
  if (!q.data) return q.error ? <ErrorBar text={q.error} onRetry={q.retry} /> : <Loading />;
  const all = q.data.leads;
  const is = (l, k) => k === 'all' || (['hot', 'warm', 'cold'].includes(k) ? l.grade === k : l.status === k);
  const rows = all.filter((l) => is(l, f));
  const csv = async () => { const r = await store.act('hub.scheduling.leads.export', { status: LEAD[f] ? f : undefined }, null, []); if (r) copy(r.csv, `${num(r.count)} leads as CSV`); };
  return (
    <>
      <StatFilter value={f} onChange={setF} options={[['all', 'All'], ['hot', 'Hot', 'danger'], ['warm', 'Warm', 'warn'], ['cold', 'Cold', 'info'], ...Object.entries(LEAD).map(([k, [l, t]]) => [k, l, t])].map(([key, label, tone]) => ({ key, label, tone, count: all.filter((l) => is(l, key)).length }))} />
      {all.length ? <Actions items={[{ label: 'Copy as CSV', icon: 'copy-outline', busy: busy('hub.scheduling.leads.export'), onPress: csv }]} /> : null}
      {rows.map((l) => {
        const et = o.eventTypes.find((e) => e.id === l.eventTypeId);
        const ai = l.ai;
        const canAi = et?.intake?.ai?.enabled && et.intake.ai.mode !== 'rules';
        return (
          <Card key={l.id} padded tint="neutral" style={{ gap: SPACE.sm }}>
            <Row first title={l.name || l.email} lines={2} sub={`${et?.name || 'Deleted event type'} · ${relTime(l.createdAt)}`} value={l.finalScore ?? l.score ? String(l.finalScore ?? l.score) : undefined} valueSub={l.finalScore ?? l.score ? 'score' : undefined} tags={[{ label: LEAD[l.status]?.[0] || l.status, tone: LEAD[l.status]?.[1] }, l.grade && l.grade !== 'disqualified' && { label: words(l.grade), tone: l.grade === 'hot' ? 'danger' : l.grade === 'warm' ? 'warn' : 'muted' }].filter(Boolean)} onPress={() => setOpenId(openId === l.id ? null : l.id)} />
            {openId === l.id ? (
              <>
                <Facts items={[{ label: 'Email', value: l.email }, { label: 'Phone', value: l.phone }, { label: 'Tags', value: l.tags.join(', ') }, { label: 'Why not', value: l.disqualifiedReason }, { label: 'Rules matched', value: (l.ruleMatches || []).map((m) => `${m.label}${m.disqualify ? '' : ` ${m.points > 0 ? '+' : ''}${m.points}`}`).join(', ') }, ...Object.entries(l.answers).filter(([, x]) => x).map(([k, x]) => ({ label: et?.questions.find((z) => z.id === k)?.label || k, value: String(x) }))]} />
                {ai?.status === 'done' ? <><T v="small">{ai.reasoning}</T><T v="small" tone="primary">Next: {ai.nextStep}</T></> : ai?.status === 'error' ? <T v="small" tone="danger">AI scoring failed: {ai.error}</T> : ai?.status === 'pending' ? <T v="small" tone="muted">AI is scoring this lead…</T> : null}
                <Actions items={[{ label: 'Email', icon: 'mail-outline', onPress: () => openLink(store, `mailto:${l.email}`) }, canAi && ai?.status !== 'pending' && { label: ai ? 'Score again' : 'Score with AI', icon: 'sparkles-outline', busy: busy('hub.scheduling.leads.requalify'), onPress: () => store.act('hub.scheduling.leads.requalify', { id: l.id }, 'AI scored the lead', SCH) }, { label: 'Delete', icon: 'trash-outline', danger: true, onPress: () => confirm(ASK.lead(l.name || l.email), () => store.act('hub.scheduling.leads.delete', { id: l.id }, 'Lead deleted', SCH).then(Boolean)) }]} />
              </>
            ) : null}
          </Card>
        );
      })}
      {!rows.length ? <Empty icon="people-outline" text={all.length ? 'Nobody in this group' : 'No leads yet'} hint={all.length ? undefined : 'Anyone who fills in your booking form shows here, even if they don’t finish.'} /> : null}
    </>
  );
}

function Hours({ o }) {
  const [id, setId] = useState(defaultSchedule(o)?.id || 'new');
  const s = o.schedules.find((x) => x.id === id);
  return <><Picker label="Schedule" value={id} onChange={setId} options={[...o.schedules.map((x) => ({ key: x.id, label: `${x.name}${x.isDefault ? ' (default)' : ''}` })), { key: 'new', label: 'New schedule' }]} /><HoursForm key={`${id}${JSON.stringify(s)}`} s={s} only={!o.schedules.length} onSaved={setId} /></>;
}
function HoursForm({ s, only, onSaved }) {
  const { store } = useBiz();
  const busy = useBusy();
  const [v, set] = useForm(() => ({ name: s?.name || 'New schedule', timezone: s?.timezone || phoneTz(), isDefault: s?.isDefault ?? only, week: Object.fromEntries(WEEK.map(([k]) => [k, s ? hoursText(s.weekly[k]) : k === '0' || k === '6' ? '' : '09:00-17:00'])), dates: Object.entries(s?.overrides || {}).sort().map(([day, list]) => ({ day, text: hoursText(list) })) }));
  const bad = (text) => (parseHours(text) ? undefined : 'Use times like 09:00-17:00');
  const invalid = Object.values(v.week).some((x) => !parseHours(x)) || v.dates.some((d) => !parseHours(d.text));
  const save = async () => {
    const schedule = { ...(s ? { id: s.id } : {}), name: v.name.trim() || 'Schedule', timezone: v.timezone.trim(), isDefault: v.isDefault, weekly: Object.fromEntries(Object.entries(v.week).map(([k, x]) => [k, parseHours(x)])), overrides: Object.fromEntries(v.dates.map((d) => [d.day, parseHours(d.text)])) };
    const r = await store.act('hub.scheduling.schedules.save', { schedule }, 'Hours saved', SCH);
    if (r?.schedule) onSaved(r.schedule.id);
  };
  return (
    <>
      <Form v={v} set={set} fields={[{ k: 'name', label: 'Name' }, { k: 'timezone', label: 'Time zone', type: 'code', error: safeTz(v.timezone) ? undefined : 'Use a zone like Asia/Bangkok' }, { k: 'isDefault', label: 'Use when an event type has no hours of its own', type: 'check' }]} />
      <Block title="Weekly hours" hint="Leave a day empty to close it. Use a comma for a break: 09:00-12:00, 13:00-17:00">{WEEK.map(([k, name]) => <Field key={k} label={name} value={v.week[k]} onChangeText={(x) => set('week', { ...v.week, [k]: x })} placeholder="Closed" error={bad(v.week[k])} keyboardType="numbers-and-punctuation" />)}</Block>
      <Block title="Special dates" hint="Holidays or one-off hours. They replace the weekly hours for that date.">
        {v.dates.map((d, i) => <View key={d.day} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: SPACE.sm }}><Field label={onDay(new Date(`${d.day}T12:00:00`).getTime())} value={d.text} onChangeText={(x) => set('dates', v.dates.map((y, j) => (j === i ? { ...y, text: x } : y)))} placeholder="Closed all day" error={bad(d.text)} style={{ flex: 1 }} /><BarIcon icon="close" label={`Remove ${d.day}`} onPress={() => set('dates', v.dates.filter((y) => y !== d))} /></View>)}
        <DateRow label="Add a date" value="" empty="Choose" onChange={(day) => { if (day && !v.dates.some((d) => d.day === day)) set('dates', [...v.dates, { day, text: '' }]); }} />
      </Block>
      <Button title="Save hours" disabled={invalid || !safeTz(v.timezone)} loading={busy('hub.scheduling.schedules.save')} onPress={save} />
    </>
  );
}

function Calendars({ o }) {
  const { store, leave, navigation } = useBiz();
  const confirm = useConfirm();
  const busy = useBusy();
  const start = { kind: 'google', ref: 'primary', label: '', checkConflicts: true, writeEvents: true };
  const [v, set, setV] = useForm(start);
  const google = v.kind === 'google';
  const write = (calendar, done) => store.act('hub.scheduling.calendars.save', { calendar }, done, SCH);
  const patch = (c, p) => write({ id: c.id, kind: c.kind, label: c.label, checkConflicts: c.checkConflicts, writeEvents: c.writeEvents, ...p }, 'Calendar updated');
  const add = async () => { if (await write({ kind: v.kind, label: v.label.trim() || undefined, ref: v.ref.trim() || (google ? 'primary' : ''), checkConflicts: v.checkConflicts, writeEvents: google && v.writeEvents }, 'Calendar added')) setV(start); };
  return (
    <>
      <Row first icon="logo-google" tone={o.googleConnected ? 'ok' : 'warn'} title={`Google Calendar ${o.googleConnected ? 'connected' : 'not connected'}`} sub={o.googleConnected ? 'Used for conflicts, invites and Meet links' : 'Connect it on the Schedule page first'} lines={2} onPress={o.googleConnected ? undefined : () => leave(() => navigation.navigate('ScheduleModal'))} />
      {o.calendars.length ? <Actions items={[{ label: 'Sync now', icon: 'refresh', busy: busy('hub.scheduling.calendars.sync'), onPress: () => store.act('hub.scheduling.calendars.sync', {}, (r) => `Synced ${num(r.results?.length)} calendar${r.results?.length === 1 ? '' : 's'}`, SCH) }]} /> : null}
      {o.calendars.map((c) => <Card key={c.id} padded tint="neutral"><Row first lines={2} title={c.label} sub={c.lastError ? `Error: ${c.lastError}` : c.lastSyncAt ? `Synced ${relTime(c.lastSyncAt)}` : 'Not synced yet'} right={<BarIcon icon="trash-outline" label={`Remove ${c.label}`} onPress={() => confirm(ASK.calendar(c.label), () => store.act('hub.scheduling.calendars.delete', { id: c.id }, 'Calendar removed', SCH).then(Boolean))} />} /><Check label="Block my busy times" value={c.checkConflicts} onChange={(x) => patch(c, { checkConflicts: x })} />{c.kind === 'google' ? <Check label="Write bookings here" value={c.writeEvents} onChange={(x) => patch(c, { writeEvents: x })} /> : null}</Card>)}
      <Block title="Add a calendar">
        <Choices options={[{ key: 'google', label: 'Google' }, { key: 'ics', label: 'Calendar feed (ICS)' }]} value={v.kind} onChange={(k) => setV({ ...start, kind: k, ref: k === 'google' ? 'primary' : '' })} />
        <Form v={v} set={set} fields={[google ? { k: 'ref', label: 'Calendar ID', type: 'code' } : { k: 'ref', label: 'Private feed address', type: 'url', placeholder: 'https://…/basic.ics', hint: 'Read only. Never shown again in full.' }, { k: 'label', label: 'Name', placeholder: 'Work calendar' }, { k: 'checkConflicts', label: 'Block my busy times', type: 'check' }, google && { k: 'writeEvents', label: 'Write bookings here', type: 'check' }]} />
        <Button title="Add calendar" variant="secondary" disabled={!google && !/^(https?|webcal):\/\//.test(v.ref.trim())} loading={busy('hub.scheduling.calendars.save')} onPress={add} />
      </Block>
    </>
  );
}

function Settings({ o }) {
  const { store, web } = useBiz();
  const busy = useBusy();
  const senders = useQuery('camp:snd', 'hub.email.senders.list', {}, { maxAge: 60_000 });
  const s = o.settings;
  const r = o.relay;
  const [v, set] = useForm(() => ({ ownerName: s.ownerName || '', ownerEmail: s.ownerEmail || '', defaultCallLink: s.defaultCallLink || '', zoomLink: s.zoomLink || '', publicBaseUrl: s.publicBaseUrl || '', sender: s.emailSender?.senderId || '', telegramNotify: s.telegramNotify, emailInvitees: s.emailInvitees }));
  const save = () => {
    const x = senders.data?.senders.find((y) => y.id === v.sender);
    const t = (k) => v[k].trim() || null;
    return store.act('hub.scheduling.settings.save', { settings: { ownerName: t('ownerName') || 'Owner', ownerEmail: t('ownerEmail'), defaultCallLink: t('defaultCallLink'), zoomLink: t('zoomLink'), publicBaseUrl: t('publicBaseUrl'), telegramNotify: v.telegramNotify, emailInvitees: v.emailInvitees, ...(v.sender !== (s.emailSender?.senderId || '') ? { emailSender: x ? { senderId: x.id, kind: x.kind, accountId: x.accountId ?? undefined } : null } : {}) } }, 'Settings saved', SCH);
  };
  return (
    <>
      <Form v={v} set={set} fields={[
        { k: 'ownerName', label: 'Your name (shown to invitees)' }, { k: 'ownerEmail', label: 'Organizer email', type: 'email' }, { k: 'defaultCallLink', label: 'Default call link', type: 'url', placeholder: 'https://…' }, { k: 'zoomLink', label: 'Zoom link', type: 'url', placeholder: 'https://zoom.us/j/…' }, { k: 'publicBaseUrl', label: 'Public booking address', type: 'url', placeholder: 'Set for you when the relay is saved' },
        senders.data && { k: 'sender', label: 'Send invitee emails from', type: 'pick', options: [{ key: '', label: 'None' }, ...senders.data.senders.map((x) => ({ key: x.id, label: x.label }))] },
        { k: 'telegramNotify', label: 'Telegram me about new, changed and cancelled bookings', type: 'check' }, { k: 'emailInvitees', label: 'Email invitees confirmations and reminders', type: 'check' },
      ]} />
      <Button title="Save settings" loading={busy('hub.scheduling.settings.save')} onPress={save} />
      <Block title="Public booking relay" right={<Tag label={!r.configured ? 'Not set up' : !r.enabled ? 'Off' : r.lastError ? 'Error' : r.lastPullAt ? 'Online' : 'Waiting'} tone={r.lastError ? 'danger' : r.configured && r.enabled && r.lastPullAt ? 'ok' : 'warn'} />} hint="The small public site that takes bookings without opening your computer to the internet.">
        {r.lastError ? <T v="small" tone="danger">{r.lastError}</T> : null}
        <Facts items={[{ label: 'Address', value: r.url }, { label: 'Last read', value: r.lastPullAt ? relTime(r.lastPullAt) : 'never' }, { label: 'Last published', value: r.lastPublishAt ? relTime(r.lastPublishAt) : 'never' }]} />
        <Actions items={[r.configured && { label: 'Sync now', icon: 'refresh', busy: busy('hub.scheduling.relay.sync'), onPress: () => store.act('hub.scheduling.relay.sync', {}, (x) => x.note ?? 'Relay synced', SCH) }, { label: 'Keys and setup (web)', icon: 'open-outline', onPress: () => web('/hub?view=scheduling', 'Scheduling') }]} />
      </Block>
    </>
  );
}

// ── Bookings from offers ──────────────────────────────────────────
export function BookingsPage() {
  const { store, open } = useBiz();
  const copy = useCopy();
  const [from] = useState(Date.now);
  const [picked, setPicked] = useState(null);
  const b = useQuery('bookings', 'hub.bookings.list', { from: from - 7 * 86_400_000, to: from + 90 * 86_400_000 });
  const offers = useQuery('offers:active', 'hub.offers.list', {});
  const offer = offers.data?.offers.find((x) => x.id === picked) || offers.data?.offers[0];
  const slots = useQuery(`book:slots:${offer?.id}`, 'hub.bookings.availability', { offerId: offer?.id, from, days: 7, timezone: offer?.booking.timezone }, { enabled: Boolean(offer), maxAge: 20_000 });
  const wait = notReady(b, 'Bookings') || notReady(offers, 'Bookings');
  if (wait) return wait;
  const rows = [...b.data.bookings].sort((x, y) => x.startsAt - y.startsAt);
  if (!offer) return <SheetFrame title="Bookings"><Empty icon="calendar-outline" text="No booking pages yet" hint="Create an offer to publish a booking page linked to its pitch." action="Create offer" onAction={() => open('offer')} /></SheetFrame>;
  return (
    <SheetFrame title="Bookings" subtitle={`${num(rows.length)} from 7 days ago to 90 days ahead`}>
      {byDay(rows, (x) => x.startsAt).map(([day, list]) => <Block key={day} title={day}><View>{list.map((x, i) => <Row key={x.id} first={!i} icon="calendar-outline" title={`${atHour(x.startsAt)} · ${x.name}`} sub={`${offers.data.offers.find((y) => y.id === x.offerId)?.name || 'Offer'} · ${x.email}`} tags={[{ label: words(x.status), tone: x.status === 'booked' ? 'ok' : 'muted' }]} onPress={x.calendarLink ? () => openLink(store, x.calendarLink) : undefined} />)}</View></Block>)}
      {!rows.length ? <Empty icon="calendar-outline" text="No appointments in the next 90 days" /> : null}
      <Block title="Booking page" right={<Tag label={offer.booking.enabled ? 'Live' : 'Off'} tone={offer.booking.enabled ? 'ok' : 'muted'} />}>
        {offers.data.offers.length > 1 ? <Picker label="Offer" options={offers.data.offers.map((x) => ({ key: x.id, label: x.name }))} value={offer.id} onChange={setPicked} /> : null}
        <Facts items={[{ label: 'Offer', value: offer.name }, { label: 'Length', value: `${offer.booking.durationMinutes} minutes` }, { label: 'Time zone', value: offer.booking.timezone }, { label: 'Button', value: offer.cta.label }, { label: 'Next open', value: (slots.data?.slots || []).slice(0, 4).map((x) => x.label).join(', ') || (slots.loading ? 'Checking…' : 'Nothing in 7 days') }]} />
        <Actions items={[offer.bookingUrl && { label: 'Copy link', icon: 'copy-outline', primary: true, onPress: () => copy(offer.bookingUrl, 'Booking link') }, offer.booking.externalUrl && { label: 'External calendar', icon: 'open-outline', onPress: () => openLink(store, offer.booking.externalUrl) }, { label: 'Edit in the offer', icon: 'create-outline', onPress: () => open('offer', { id: offer.id }) }]} />
      </Block>
    </SheetFrame>
  );
}
