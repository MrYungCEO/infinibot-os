/**
 * Calendar model (pure): every gateway source → one item shape, and a lazy
 * per-day index the views read.
 *
 * Item: { key, src, kind, title, sub, start, end, allDay, d0, d1, point, rank,
 *         ref, entryId?, job?, status?, past?, done? }
 *   start / end  epoch ms (timed)      d0 / d1  day numbers, inclusive (all day)
 *   src          filter + colour key   kind     what the item is (move rules)
 */
import { DAY, MIN, parseDay, partsAt, relTime, wallToMs } from './time';
import { FREQUENT, occurrences, parseCron, runsPerDay } from './recur';

/** Sources in filter order. Colours stay apart on black and from the gold "now" accents. */
export const SOURCES = [
  { key: 'calendar', label: 'Calendar', icon: 'calendar-outline', color: '#7FB2FF', hint: 'Google and InfiniBot events' },
  { key: 'booking', label: 'Bookings', icon: 'people-outline', color: '#5ED6C1', hint: 'Booked calls and Calendly' },
  { key: 'reminder', label: 'Reminders', icon: 'notifications-outline', color: '#FFB066', hint: 'One-time nudges' },
  { key: 'task', label: 'Tasks', icon: 'checkbox-outline', color: '#8FD694', hint: 'Board tasks with a due date' },
  { key: 'post', label: 'Posts', icon: 'play-circle-outline', color: '#FF8FB5', hint: 'Content Studio' },
  { key: 'job', label: 'Agent jobs', icon: 'flash-outline', color: '#E8C268', hint: 'Prompts and jobs agents run' },
  { key: 'workflow', label: 'Workflows', icon: 'git-branch-outline', color: '#B7A0FF', hint: 'Saved workflows on a schedule' },
  { key: 'system', label: 'System', icon: 'hardware-chip-outline', color: '#9AA8BC', hint: 'Heartbeats, timers, goal runs' },
];
export const SOURCE = Object.fromEntries(SOURCES.map((s) => [s.key, s]));
const RANK = { calendar: 0, booking: 0, reminder: 1, task: 1, post: 2, workflow: 3, job: 3, system: 4 };

export const ENTRY_LABEL = {
  cron: 'Job', 'scheduled-task': 'Agent task', 'daily-review': 'Daily Review', reminder: 'Reminder', 'content-posting': 'Auto-posting',
  heartbeat: 'Heartbeat', 'workflow-loop': 'Workflow loop', systemd: 'System timer', goal: 'Goal run', queue: 'Queue run',
};

export function entrySrc(e) {
  if (e.source === 'reminder') return 'reminder';
  if (e.source === 'content-posting') return 'post';
  if (e.workflowId) return 'workflow';
  if (e.source === 'cron' && e.reminder) return 'reminder';
  return ['cron', 'scheduled-task', 'daily-review'].includes(e.source) ? 'job' : 'system';
}
/**
 * The name to read. Ids like "agency-sop:lead-follow-up:acme-sales" become
 * "Lead follow up" (group : job : who for), so three of them in a narrow cell do not all say "agency". The sheet shows the id.
 */
export function entryTitle(e) {
  const s = String(e.name || 'Untitled').replace(/^(Reminder|Workflow loop|Goal|Queue): /, '');
  if (!/^[a-z0-9]+([:_-][a-z0-9]+)+$/.test(s)) return s;
  const t = (s.split(':')[1] || s).replace(/[_-]+/g, ' ');
  return t[0].toUpperCase() + t.slice(1);
}
/** Who an id-named job is for, when the same job exists several times. */
export const entryScope = (e) => (/^\S+:\S+:\S+$/.test(e.name || '') ? e.name.split(':').slice(2).join(':') : '');
/** A nudge written by a person, not a prompt that happens to run in the main chat. */
export const isReminderJob = (j) => j?.payload?.kind === 'systemEvent' && !!j.name && String(j.payload.text || '').startsWith(j.name);

/** More than FREQUENT runs a day: shown as one row per day, never as blocks. */
export function isFrequent(e) {
  if (e.cadence?.kind === 'event') return e.source === 'systemd' && !!e.nextRunAtMs && !!e.lastRunAtMs && e.nextRunAtMs - e.lastRunAtMs < DAY / FREQUENT;
  return runsPerDay(e.cadence) > FREQUENT;
}
/** Runs on most days (daily, weekdays, several times a day): background rhythm, not an appointment. */
export function isDaily(e) {
  const c = e.cadence || {};
  if (c.kind === 'at' || c.kind === 'event') return false;
  if (runsPerDay(c) > 1 || (c.kind === 'every' && c.everyMs <= DAY)) return true;
  const p = c.kind === 'cron' ? parseCron(c.expr) : null;
  return p ? p.anyDom && (p.anyDow || p.dow.size >= 4) && p.month.size === 12 : e.bucket === 'daily';
}

// ── Fixed items ──────────────────────────────────────────────────
function timed(base, start, end) {
  return { ...base, start, end: Math.max(end, start), allDay: false, rank: RANK[base.src] };
}
const allDay = (base, d0, d1 = d0) => ({ ...base, allDay: true, d0, d1: Math.max(d0, d1), rank: RANK[base.src] });

export function googleItem(e, cal) {
  if (e.status === 'cancelled' || !(e.start?.dateTime || e.start?.date)) return null;
  const me = (e.attendees || []).find((a) => a.self);
  const base = {
    key: `g:${e.calendarId}:${e.id}`, src: 'calendar', kind: 'google', title: e.summary || '(No title)', sub: e.location || cal?.summaryOverride || cal?.summary || '',
    ref: e, color: cal?.backgroundColor, repeating: !!e.recurringEventId, declined: me?.responseStatus === 'declined',
    writable: !cal || ['owner', 'writer'].includes(cal.accessRole), organizer: e.organizer?.self !== false || !!e.guestsCanModify,
  };
  if (e.start.date) return allDay(base, parseDay(e.start.date), parseDay(e.end?.date) - 1);
  const s = Date.parse(e.start.dateTime);
  return timed(base, s, e.end?.dateTime ? Date.parse(e.end.dateTime) : s + 3600000);
}
/** Events kept by InfiniBot itself (calendar.events.*): the calendar without Google. */
export function localItem(e) {
  const base = { key: `l:${e.id}`, src: 'calendar', kind: 'local', title: e.summary || '(No title)', sub: e.location || 'InfiniBot calendar', ref: e, writable: true };
  if (e.startIso) {
    const s = Date.parse(e.startIso);
    return Number.isFinite(s) ? timed(base, s, Date.parse(e.endIso) || s + 3600000) : null;
  }
  const d = parseDay(e.startDate);
  return d === null ? null : allDay(base, d, (parseDay(e.endDate) ?? d + 1) - 1);
}
export function calendlyItem(e) {
  const s = Date.parse(e.start?.dateTime || e.startIso || '');
  if (!Number.isFinite(s) || /cancel/.test(e.status || '')) return null;
  return timed({ key: `c:${e.id}`, src: 'booking', kind: 'calendly', title: e.summary || 'Calendly booking', sub: 'Calendly', ref: e }, s, Date.parse(e.end?.dateTime || e.endIso || '') || s + 1800000);
}
export function bookingItem(a) {
  if (['cancelled', 'declined', 'rescheduled'].includes(a.status)) return null;
  return timed({ key: `b:${a.id}`, src: 'booking', kind: 'booking', title: a.name || a.email || 'Booking', sub: a.status === 'pending' ? 'Waiting for your OK' : a.status === 'no_show' ? 'No-show' : 'Booked call', ref: a, tentative: a.status === 'pending' }, a.startsAt, a.endsAt);
}
export function taskItem(t) {
  const d = parseDay(t.dueDate);
  if (d === null) return null;
  const done = !!t.done || t.status === 'done';
  return allDay({ key: `t:${t.id}`, src: 'task', kind: 'task', title: t.title || 'Untitled task', sub: t.projectName || '', ref: t, done }, d);
}
const POST_STATE = { scheduled: 'Scheduled', approval: 'Waiting for your OK', posting: 'Posting now', posted: 'Posted', failed: 'Failed', paused: 'Paused' };
export const postState = (s) => POST_STATE[s] || s;
/** One video going out to several accounts at one time is one item (as on the web). */
export function postItems(overview, titles = {}) {
  const acc = new Map((overview?.accounts || []).map((a) => [a.id, a]));
  const groups = new Map();
  const seen = new Set();
  for (const p of overview?.posts || []) {
    if (!p.at || seen.has(p.entryId) || p.state === 'skipped' || p.state === 'rehearsed') continue;
    seen.add(p.entryId);
    const k = `${p.itemId}:${Math.floor(p.at / MIN)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push({ ...p, account: acc.get(p.accountId) });
  }
  return [...groups.entries()].map(([k, posts]) => {
    const worst = ['failed', 'approval', 'paused', 'posting', 'scheduled', 'posted'].find((s) => posts.some((p) => p.state === s));
    const names = [...new Set(posts.map((p) => (p.platform === 'x' ? 'X' : p.platform[0].toUpperCase() + p.platform.slice(1))))];
    return timed({
      key: `p:${k}`, src: 'post', kind: 'post', title: titles[posts[0].itemId]?.title || `${names[0]} post`, sub: `${postState(worst)} · ${names.join(', ')}`, point: true,
      ref: { itemId: posts[0].itemId, posts, item: titles[posts[0].itemId] }, state: worst, done: worst === 'posted', status: worst === 'failed' ? 'error' : undefined,
    }, posts[0].at, posts[0].at);
  });
}

/** One planned run of a schedule. */
export function runItem(e, at, now) {
  const near = e.lastRunAtMs && Math.abs(e.lastRunAtMs - at) < 10 * MIN;
  const src = entrySrc(e);
  return timed({
    key: `s:${e.id}@${at}`, src, kind: e.source === 'reminder' ? 'reminder' : 'run', title: entryTitle(e), sub: e.cadenceLabel, point: true,
    ref: e, entryId: e.id, repeating: e.cadence?.kind !== 'at' && e.cadence?.kind !== 'event', past: at < now, off: !e.enabled,
    status: near ? e.lastStatus : undefined,
  }, at, at);
}

// ── Index ────────────────────────────────────────────────────────
const BLOCK = 16;

/**
 * Lazy calendar index. `data`: { google, calendars, local, calendly, bookings,
 * tasks, posts, postTitles, entries }. Days are built 16 at a time, so paging
 * only pays for what comes into view. day(n) → { timed, allDay, frequent }.
 */
export function buildIndex(data, { tz, ownerTz, hidden = new Set(), hiddenCals = new Set(), showDone = false, now = Date.now() }) {
  const cals = new Map((data.calendars || []).map((c) => [c.id, c]));
  const on = (i) => i && !hidden.has(i.src) && (showDone || !i.done || i.src === 'post');
  const fixed = [
    ...(data.google || []).filter((e) => !hiddenCals.has(e.calendarId)).map((e) => googleItem(e, cals.get(e.calendarId))),
    ...(hiddenCals.has('infinibot') ? [] : (data.local || []).map(localItem)),
    ...(data.calendly || []).map(calendlyItem),
    ...(data.bookings || []).map(bookingItem),
    ...(data.tasks || []).map(taskItem),
    ...postItems(data.posts, data.postTitles),
  ].filter(on);
  const entries = (data.entries || []).filter((e) => !hidden.has(entrySrc(e)));
  const steady = entries.filter((e) => !isFrequent(e));
  const busy = entries.filter((e) => isFrequent(e) && e.enabled);

  const days = new Map();
  const cell = (n) => {
    if (!days.has(n)) days.set(n, { timed: [], allDay: [], frequent: [] });
    return days.get(n);
  };
  const put = (i) => {
    if (i.allDay) {
      for (let n = i.d0; n <= Math.min(i.d1, i.d0 + 400); n++) cell(n).allDay.push(i);
      return;
    }
    const a = partsAt(i.start, tz);
    const b = i.end > i.start ? partsAt(i.end - 1, tz) : a;
    // A day or longer reads as an all-day bar, like every other calendar.
    if (i.end - i.start >= DAY) {
      const bar = { ...i, bar: true, d0: a.day, d1: b.day };
      for (let n = a.day; n <= Math.min(b.day, a.day + 400); n++) cell(n).allDay.push(bar);
      return;
    }
    for (let n = a.day; n <= b.day; n++) {
      cell(n).timed.push({ ...i, a: n === a.day ? a.min : 0, b: n === b.day ? (i.end > i.start ? b.min + 1 : a.min) : 1440, day: n, cut: n !== a.day, spills: n !== b.day });
    }
  };
  fixed.forEach(put);

  const built = new Set();
  const build = (blk) => {
    built.add(blk);
    const from = wallToMs(blk * BLOCK, 0, tz);
    const to = wallToMs((blk + 1) * BLOCK, 0, tz);
    for (const e of steady) {
      for (const at of occurrences(e, from, to, { ownerTz, since: e.createdAtMs, now })) put(runItem(e, at, now));
    }
    for (const e of busy) {
      if (e.cadence.kind === 'event') {
        const n = partsAt(e.nextRunAtMs, tz).day;
        if (Math.floor(n / BLOCK) === blk) cell(n).frequent.push({ entry: e, runs: [], count: null });
        continue;
      }
      const per = new Map();
      for (const at of occurrences(e, from, to, { ownerTz, since: e.createdAtMs, now })) {
        const p = partsAt(at, tz);
        if (!per.has(p.day)) per.set(p.day, []);
        per.get(p.day).push(p.min);
      }
      for (const [n, runs] of per) cell(n).frequent.push({ entry: e, runs, count: runs.length });
    }
    for (let n = blk * BLOCK; n < (blk + 1) * BLOCK; n++) {
      const c = days.get(n);
      c?.timed.sort((x, y) => x.a - y.a || x.rank - y.rank || (x.title < y.title ? -1 : 1));
      c?.allDay.sort((x, y) => x.rank - y.rank || (x.title < y.title ? -1 : 1));
    }
  };
  const EMPTY = { timed: [], allDay: [], frequent: [] };
  return {
    tz, now, entries,
    day(n) {
      const blk = Math.floor(n / BLOCK);
      if (!built.has(blk)) build(blk);
      return days.get(n) || EMPTY;
    },
  };
}

/** Colours of the dots under a day in the strip (people first, max 3). */
export function dayDots(day) {
  const out = [];
  for (const i of [...day.allDay, ...day.timed]) if (!out.includes(i.src)) out.push(i.src);
  return out.sort((a, b) => RANK[a] - RANK[b]).slice(0, 3);
}

/**
 * Agenda sections for a day: things worth reading on their own, then the
 * background jobs as one row ("14 routine runs").
 */
export function agendaDay(day) {
  const own = [];
  const routine = [];
  for (const i of day.timed) (i.entryId && i.repeating && isDaily(i.ref) ? routine : own).push(i);
  return { own: [...day.allDay, ...own], routine, frequent: day.frequent };
}

export function search(index, data, q, { from, to, limit = 60 }) {
  const needle = q.trim().toLowerCase();
  if (!needle) return [];
  const words = needle.split(/\s+/);
  const hit = (i) => {
    const r = i.ref || {};
    const hay = `${i.title} ${i.sub} ${r.description || ''} ${r.target || ''} ${r.owner || ''} ${r.email || ''} ${r.name || ''} ${(r.attendees || []).map((a) => `${a.email} ${a.displayName || ''}`).join(' ')} ${SOURCE[i.src].label}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const out = [];
  const seen = new Set();
  // Repeating jobs appear once, at their next run; everything else by date.
  for (const e of index.entries) {
    const i = runItem(e, e.nextRunAtMs || e.lastRunAtMs || index.now, index.now);
    if (hit(i)) { out.push({ ...i, job: true, noNext: !e.nextRunAtMs }); seen.add(e.id); }
  }
  for (let n = from; n <= to && out.length < limit * 3; n++) {
    const d = index.day(n);
    for (const i of [...d.allDay, ...d.timed]) {
      if (seen.has(i.key) || (i.entryId && seen.has(i.entryId)) || !hit(i)) continue;
      seen.add(i.key);
      out.push(i);
    }
  }
  const at = (i) => (i.allDay ? wallToMs(i.d0, 0, index.tz) : i.start);
  return out.sort((a, b) => (at(a) < index.now - DAY) - (at(b) < index.now - DAY) || Math.abs(at(a) - index.now) - Math.abs(at(b) - index.now)).slice(0, limit);
}

// ── Jobs list ────────────────────────────────────────────────────
const BUCKETS = [['daily', 'Every day'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['hourly', 'Many times a day'], ['custom', 'Custom'], ['event', 'Other'], ['once', 'One time']];
export function jobSections(entries, { tab = 'all', q = '', hidden = new Set() } = {}) {
  const needle = q.trim().toLowerCase();
  const list = entries.filter((e) => !hidden.has(entrySrc(e))
    && (tab === 'all' || (tab === 'paused' ? !e.enabled : tab === 'failed' ? e.lastStatus === 'error' : tab === 'workflow' ? !!e.workflowId : e.bucket !== 'once'))
    && (!needle || `${e.name} ${entryTitle(e)} ${e.target} ${e.cadenceLabel} ${e.owner || ''} ${e.workflowId || ''}`.toLowerCase().includes(needle)));
  return BUCKETS.map(([key, title]) => ({
    key, title,
    data: list.filter((e) => e.bucket === key).sort((a, b) => Number(b.enabled) - Number(a.enabled) || (a.nextRunAtMs || Infinity) - (b.nextRunAtMs || Infinity)),
  })).filter((s) => s.data.length);
}
export function nextText(e, now = Date.now()) {
  if (!e.enabled) return 'Paused';
  if (e.lastStatus === 'running') return 'Running now';
  if (!e.nextRunAtMs) return 'No next run';
  if (e.nextRunAtMs < now - 2 * MIN) return `Missed, was due ${relTime(e.nextRunAtMs, now)}`;
  return e.nextRunAtMs < now ? 'Due now' : `Next ${relTime(e.nextRunAtMs, now)}`;
}

/** The recorded run that belongs to a planned time, if any. */
export function matchRun(runs, at, windowMs = 10 * MIN) {
  let best = null;
  for (const r of runs || []) if (Math.abs(r.at - at) <= windowMs && (!best || Math.abs(r.at - at) < Math.abs(best.at - at))) best = r;
  return best;
}
