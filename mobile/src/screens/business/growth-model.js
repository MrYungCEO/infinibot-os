/**
 * Growth tools, the logic without React: labels, small calculations and the
 * exact payloads of the web Business hub forms (offers,
 * autopilot, scheduling, leads, campaigns, landing pages, imports).
 */
import { LIFECYCLE_LABEL, num, pct } from './hub-model';

export const GROWTH = [
  { key: 'scheduling', label: 'Scheduling', icon: 'time-outline', hint: 'Agenda, event types, hours and leads' },
  { key: 'bookings', label: 'Bookings', icon: 'calendar-outline', hint: 'Calls booked from your offers' },
  { key: 'campaigns', label: 'Campaigns', icon: 'megaphone-outline', hint: 'Email sequences, templates and audiences' },
  { key: 'offers', label: 'Offers', icon: 'pricetags-outline', hint: 'What you sell and how the AI pitches it' },
  { key: 'autopilot', label: 'Autopilot', icon: 'rocket-outline', hint: 'Outreach that finds and contacts leads' },
  { key: 'inbox', label: 'Replies', icon: 'mail-unread-outline', hint: 'Answers to outreach, with drafts' },
  { key: 'leads', label: 'Find leads', icon: 'search-outline', hint: 'Search, score and import businesses' },
  { key: 'imports', label: 'Imports', icon: 'cloud-upload-outline', hint: 'CSV, Excel and contact files, with undo' },
];

export const words = (s) => String(s ?? '').replace(/[._]/g, ' ');
export const splitList = (text) => String(text ?? '').split(/\n|,/).map((x) => x.trim()).filter(Boolean);
export const atHour = (ms, tz) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) });
export const onDay = (ms, tz) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(tz ? { timeZone: tz } : {}) });
/** A time zone this device knows, or undefined for the device's own. */
export function safeTz(tz) {
  try { new Intl.DateTimeFormat(undefined, { timeZone: tz }); return tz || undefined; } catch { return undefined; }
}
export const phoneTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
/** Rows grouped by their local day, in the order given. */
export function byDay(rows, at, tz) {
  const days = new Map();
  rows.forEach((r) => { const k = onDay(at(r), tz); days.set(k, [...(days.get(k) || []), r]); });
  return [...days.entries()];
}

// ── Offers ────────────────────────────────────────────────────────
const slugOf = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
export function offerForm(o) {
  const b = o?.booking || {};
  return {
    name: o?.name ?? '', status: o?.status === 'archived' ? 'archived' : 'active', productSource: o?.productSource || 'manual', productId: o?.productId ?? '', planId: o?.planId ?? '',
    price: String((o?.priceCents ?? 0) / 100), currency: o?.currency ?? 'USD', valueProp: o?.valueProp ?? '',
    industries: (o?.icp?.industries ?? []).join(', '), geos: (o?.icp?.geos ?? []).join(', '), sizes: (o?.icp?.companySizes ?? []).join(', '), signals: (o?.icp?.signals ?? []).join(', '),
    proof: (o?.proof ?? []).join('\n'), objections: (o?.objections ?? []).map((x) => `${x.objection} => ${x.answer}`).join('\n'),
    ctaType: o?.cta?.type ?? 'book', ctaLabel: o?.cta?.label ?? 'Book a short call', ctaUrl: o?.cta?.url ?? '', ctaProvider: o?.cta?.provider ?? 'built_in',
    angle: o?.playbook?.angle ?? '', openers: (o?.playbook?.openers ?? []).join('\n'), tone: o?.playbook?.tone ?? 'concise, credible, human', do: (o?.playbook?.do ?? []).join('\n'), dont: (o?.playbook?.dont ?? []).join('\n'),
    bookingEnabled: b.enabled !== false, bookingSlug: b.slug ?? '', timezone: b.timezone ?? phoneTz(), duration: String(b.durationMinutes ?? 30), externalUrl: b.externalUrl ?? '',
  };
}
/** Multi-line boxes split on new lines only, so a proof point can hold a comma. */
const lines = (text) => String(text ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
export function offerPayload(v, offer) {
  const objections = lines(v.objections).map((l) => { const [q, ...a] = l.split('=>'); return { objection: q.trim(), answer: a.join('=>').trim() }; }).filter((x) => x.objection && x.answer);
  return { offer: {
    id: offer?.id, name: v.name.trim(), status: v.status, productSource: v.productSource || null, productId: v.productId.trim() || null, planId: v.planId.trim() || null,
    priceCents: Math.round((Number(String(v.price).replace(/,/g, '')) || 0) * 100), currency: v.currency.trim().toUpperCase() || 'USD', valueProp: v.valueProp.trim(),
    icp: { industries: splitList(v.industries), geos: splitList(v.geos), companySizes: splitList(v.sizes), signals: splitList(v.signals) }, proof: lines(v.proof), objections,
    cta: { type: v.ctaType, label: v.ctaLabel, url: v.ctaUrl.trim() || null, provider: v.ctaProvider },
    playbook: { angle: v.angle, openers: lines(v.openers), tone: v.tone, do: lines(v.do), dont: lines(v.dont) },
    booking: { enabled: v.bookingEnabled, slug: v.bookingSlug.trim() || slugOf(v.name) || 'offer', timezone: v.timezone.trim() || phoneTz(), durationMinutes: Number(v.duration) || 30, externalUrl: v.externalUrl.trim() || null },
  } };
}

// ── Autopilot ─────────────────────────────────────────────────────
const SEQ = [[0, 'Idea for {{company}}', 'Personalised first touch'], [2880, 'Re: idea for {{company}}', 'Short value-led follow-up'], [7200, 'Worth exploring?', 'Polite final follow-up']];
export function autopilotForm(c, offers = []) {
  const s = c?.schedule || {};
  return {
    offerId: c?.offerId ?? offers[0]?.id ?? '', name: c?.name ?? '', sourceQuery: c?.sourceQuery ?? '', location: c?.location ?? '', country: c?.audience?.country ?? 'US', minScore: String(c?.audience?.minScore ?? 40),
    leadsPerRun: String(s.leadsPerRun ?? 25), requireVerified: c?.audience?.requireVerifiedEmail ?? true, allowExisting: c?.audience?.allowExisting ?? false,
    steps: SEQ.map(([delay, subject, instruction], i) => ({ delay: String(c?.sequence?.[i]?.delayMinutes ?? delay), subject: c?.sequence?.[i]?.subject ?? (c?.id ? '' : subject), instruction: c?.sequence?.[i]?.instruction ?? instruction })),
    cadence: s.cadence ?? 'daily', timezone: s.timezone ?? phoneTz(), windowStart: s.sendWindow?.start ?? '09:00', windowEnd: s.sendWindow?.end ?? '17:00', senderId: s.sender?.senderId ?? '',
    dailyCap: String(c?.dailyCap ?? 25), warmupDays: String(c?.warmupDays ?? 7), sendMode: c?.sendMode ?? 'approval',
  };
}
export function autopilotPayload(v, current, approvalOnly) {
  return { campaign: {
    id: current?.id, offerId: v.offerId, name: v.name.trim(), sourceQuery: v.sourceQuery.trim(), location: v.location.trim() || null, providers: current?.providers ?? [],
    audience: { minScore: Number(v.minScore || 40), requireVerifiedEmail: v.requireVerified, allowExisting: v.allowExisting, country: v.country.trim().toUpperCase() || 'US' },
    sequence: v.steps.filter((x) => x.subject.trim()).map((x) => ({ delayMinutes: Number(x.delay) || 0, subject: x.subject.trim(), instruction: x.instruction.trim() })),
    schedule: { cadence: v.cadence, leadsPerRun: Number(v.leadsPerRun || 25), timezone: v.timezone.trim() || 'UTC', sendWindow: { start: v.windowStart || '09:00', end: v.windowEnd || '17:00' }, sender: v.senderId ? { senderId: v.senderId } : undefined },
    sendMode: approvalOnly ? 'approval' : v.sendMode, dailyCap: Number(v.dailyCap || 25), warmupDays: Number(v.warmupDays || 7), stopOnReply: true, stopOnBook: true,
  } };
}

// ── Campaigns ─────────────────────────────────────────────────────
export const DELAYS = [0, 60, 1440, 2880, 4320, 7200, 10080];
export const delayLabel = (m) => (!m ? 'immediately' : m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? '' : 's'} later` : m % 60 === 0 ? `${m / 60}h later` : `${m} min later`);
export const SENDER_KIND = { 'smtp-account': 'Email account (SMTP)', 'smtp-custom': 'Custom SMTP', 'ses-smtp': 'Amazon SES', resend: 'Resend', postmark: 'Postmark', gmail: 'Gmail' };
export const EMAIL_VARS = ['first_name', 'last_name', 'name', 'company', 'title', 'city', 'email', 'sender_name'];
export const campaignTone = (s) => (s === 'active' || s === 'running' ? 'ok' : s === 'paused' ? 'warn' : s === 'completed' ? 'gold' : 'muted');
export function filterLabel(f = {}) {
  const l = [].concat(f.lifecycle || []);
  const parts = [];
  if (l.length) parts.push(l.map((x) => LIFECYCLE_LABEL[x] || x).join(' / '));
  if (f.tag) parts.push(`#${f.tag}`);
  if (f.tagsAny?.length) parts.push(`any of #${f.tagsAny.join(' #')}`);
  if (f.excludeTags?.length) parts.push(`not #${f.excludeTags.join(' #')}`);
  if (f.minScore) parts.push(`score ${f.minScore}+`);
  if (f.optedIn) parts.push('opted in');
  return parts.join(' · ') || 'Everyone with an email';
}
export const audienceForm = (f = { lifecycle: ['lead', 'qualified'] }) => ({ lifecycle: [].concat(f.lifecycle || []), tag: f.tag || '', exclude: (f.excludeTags || []).join(', '), minScore: f.minScore ? String(f.minScore) : '', optedIn: Boolean(f.optedIn) });
export const audienceFilter = (v) => ({
  ...(v.lifecycle.length ? { lifecycle: v.lifecycle } : {}), ...(v.tag.trim() ? { tag: v.tag.trim() } : {}), ...(splitList(v.exclude).length ? { excludeTags: splitList(v.exclude) } : {}),
  ...(Number(v.minScore) ? { minScore: Number(v.minScore) } : {}), ...(v.optedIn ? { optedIn: true } : {}), hasEmail: true,
});
export function campaignPayload(v, id) {
  return {
    id, name: v.name.trim(), segmentId: v.segmentId || null, segmentFilter: v.segmentId ? undefined : audienceFilter(v.audience), steps: v.steps.map((s) => ({ templateId: s.templateId, delayMinutes: s.delayMinutes })),
    sender: { senderId: v.senderId }, fromName: v.fromName.trim() || null, replyTo: v.replyTo.trim() || null, perMinute: Number(v.perMinute) || 20, perDay: Number(v.perDay) || 400,
    stopOnReply: v.stopOnReply, trackOpens: v.trackOpens, trackClicks: v.trackClicks, requireOptIn: v.requireOptIn,
  };
}
/** What still has to be set before any campaign may send. */
export const campaignGaps = (settings) => [!settings?.publicBaseUrl ? 'a public URL (for unsubscribe + tracking links)' : null, !settings?.physicalAddress ? 'a postal address for the footer' : null].filter(Boolean);

// ── Scheduling ────────────────────────────────────────────────────
export const APPT = { pending: ['Needs approval', 'warn'], confirmed: ['Confirmed', 'ok'], cancelled: ['Cancelled', 'danger'], declined: ['Declined', 'danger'], rescheduled: ['Rescheduled', 'muted'], no_show: ['No-show', 'danger'], completed: ['Completed', 'gold'] };
export const PLACE = { google_meet: 'Google Meet', zoom: 'Zoom', custom_link: 'Custom link', phone: 'Phone', in_person: 'In person', none: 'None' };
export const WEEK = [['1', 'Monday'], ['2', 'Tuesday'], ['3', 'Wednesday'], ['4', 'Thursday'], ['5', 'Friday'], ['6', 'Saturday'], ['0', 'Sunday']];
export const minutesLabel = (m) => (!m ? 'none' : m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? '' : 's'}` : m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${m} min`);
export function agenda(appointments, filter, now = Date.now()) {
  if (filter === 'past') return appointments.filter((a) => a.startsAt <= now).sort((x, y) => y.startsAt - x.startsAt);
  return appointments.filter((a) => (filter === 'all' ? true : filter === 'pending' ? a.status === 'pending' : (a.status === 'pending' || a.status === 'confirmed') && a.endsAt > now)).sort((x, y) => x.startsAt - y.startsAt);
}
/** "9:00-12:30, 14-17" → windows, or null when a time is wrong or ends before it starts. */
export function parseHours(text) {
  const time = (t) => { const m = /^(\d{1,2})(?::(\d{2}))?$/.exec(t.trim()); return m && +m[1] < 24 && +(m[2] || 0) < 60 ? `${m[1].padStart(2, '0')}:${m[2] || '00'}` : null; };
  const out = [];
  for (const part of splitList(text)) {
    const [a, b, more] = part.split(/[-–]/);
    const start = time(a || '');
    const end = time(b || '');
    if (more !== undefined || !start || !end || end <= start) return null;
    out.push({ start, end });
  }
  return out;
}
export const hoursText = (list) => (list || []).map((w) => `${w.start}-${w.end}`).join(', ');
const whole = (v, min, max, fallback) => { const n = Math.round(Number(v)); return v === '' || !Number.isFinite(n) ? fallback : Math.max(min, Math.min(max, n)); };
export function eventForm(e, o = {}) {
  return {
    name: e?.name ?? '', slug: e?.slug ?? '', description: e?.description ?? '', visibility: e?.visibility ?? 'public', requiresConfirmation: e?.requiresConfirmation ?? false,
    durationMin: String(e?.durationMin ?? 30), slotStepMin: String(e?.slotStepMin ?? 30), bufferBeforeMin: String(e?.bufferBeforeMin ?? 0), bufferAfterMin: String(e?.bufferAfterMin ?? 0), minNoticeMin: String(e?.minNoticeMin ?? 240), horizonDays: String(e?.horizonDays ?? 30),
    dailyLimit: e?.dailyLimit ? String(e.dailyLimit) : '', weeklyLimit: e?.weeklyLimit ? String(e.weeklyLimit) : '', scheduleId: e?.scheduleId ?? '',
    place: e?.location?.kind ?? (o.googleConnected ? 'google_meet' : o.settings?.zoomLink ? 'zoom' : 'custom_link'), placeValue: e?.location?.value ?? '', reminders: e?.reminders ?? [1440, 60],
  };
}
/** Only what this form edits; the gateway keeps questions, routing and hosts as they are. */
export function eventPayload(v, e) {
  return { eventType: {
    ...(e?.id ? { id: e.id } : { status: 'active', assignment: 'single', hosts: [], questions: [], intake: null }),
    name: v.name.trim(), slug: v.slug.trim() || undefined, description: v.description, visibility: v.visibility, requiresConfirmation: v.requiresConfirmation,
    durationMin: whole(v.durationMin, 5, 480, 30), slotStepMin: whole(v.slotStepMin, 5, 240, 30), bufferBeforeMin: whole(v.bufferBeforeMin, 0, 240, 0), bufferAfterMin: whole(v.bufferAfterMin, 0, 240, 0),
    minNoticeMin: whole(v.minNoticeMin, 0, 43200, 240), horizonDays: whole(v.horizonDays, 1, 365, 30), dailyLimit: v.dailyLimit ? whole(v.dailyLimit, 1, 999, null) : null, weeklyLimit: v.weeklyLimit ? whole(v.weeklyLimit, 1, 999, null) : null,
    scheduleId: v.scheduleId || null, location: { kind: v.place, value: v.placeValue.trim() || null }, reminders: [...new Set(v.reminders)].sort((a, b) => b - a),
  } };
}

// ── Leads, landing pages, imports ─────────────────────────────────
export const JOB_STAGE = { queued: 'Queued', search: 'Searching listings', enrich: 'Reading websites', verify: 'Checking emails', score: 'Scoring', done: 'Done', error: 'Failed' };
export const jobPct = (p) => (p?.found ? Math.min(96, Math.round(((p.enriched + p.verified) / (p.found * 2)) * 100)) : 8);
export const CONSENT = { cookieless: 'Cookieless (no consent banner needed)', consent: 'After consent (call ibConsent(true))', full: 'Full (first-party storage)' };
export const IMPORT_FIELD = {
  name: 'Full name', firstName: 'First name', lastName: 'Last name', email: 'Email', email2: 'Email (2nd)', phone: 'Phone', phone2: 'Phone (2nd)', title: 'Job title', company: 'Company', website: 'Website', industry: 'Industry',
  address: 'Street address', city: 'City', region: 'State / region', postalCode: 'Postal code', country: 'Country', tags: 'Tags', notes: 'Notes', lifecycle: 'Lifecycle', score: 'Score', linkedin: 'LinkedIn', instagram: 'Instagram',
  facebook: 'Facebook', twitter: 'X / Twitter', dealValue: 'Deal value', dealStage: 'Deal stage', source: 'Source', optIn: 'Email consent', createdAt: 'Created date',
};
/** Each column may map to a field no other column uses, be kept as custom, or be skipped. */
export function mappingOptions(header, fields, mapping) {
  const used = new Set(Object.entries(mapping).filter(([h]) => h !== header).map(([, f]) => f));
  return [{ key: 'ignore', label: 'Don’t import' }, ...fields.filter((f) => !used.has(f)).map((f) => ({ key: f, label: IMPORT_FIELD[f] || f })), { key: `custom:${header.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, label: 'Keep as custom field' }];
}
export const importCount = (report, strategy) => (report?.willCreate ?? 0) + (strategy === 'skip' ? 0 : report?.willUpdate ?? 0);
export const importDone = (b) => [`${num(b.created)} new`, `${num(b.updated)} updated`, b.skipped ? `${num(b.skipped)} skipped` : '', b.failed ? `${num(b.failed)} invalid` : ''].filter(Boolean).join(' · ');

/** Asked in the web's words before the same calls. */
export const ASK = {
  launchLive: () => ({ title: 'Enable real outbound sending for this campaign?', message: 'Caps, send windows, suppression and stop rules remain enforced.', action: 'Launch live' }),
  launchApproved: () => ({ title: 'Send the drafts you approve?', message: 'Nothing goes out without your approval; caps, send windows, suppression and stop rules remain enforced.', action: 'Launch', tone: 'primary' }),
  stopCampaign: () => ({ title: 'Stop this campaign for good?', action: 'Stop campaign' }),
  audience: (name) => ({ title: `Delete audience "${name}"?`, action: 'Delete audience' }),
  sender: (label) => ({ title: `Remove sender "${label}"?`, action: 'Remove sender' }),
  eventType: (name) => ({ title: `Delete "${name}"?`, message: 'Event types with bookings are disabled instead so history stays intact.', action: 'Delete event type' }),
  calendar: (label) => ({ title: `Remove "${label}"?`, message: 'Its busy times stop blocking bookings.', action: 'Remove calendar' }),
  lead: (name) => ({ title: `Delete lead for ${name}?`, action: 'Delete lead' }),
  undoImport: (file) => ({ title: `Undo "${file}"?`, message: 'Contacts it created are deleted and updated ones restored.', action: 'Undo import' }),
};
