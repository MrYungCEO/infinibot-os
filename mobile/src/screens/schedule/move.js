/**
 * What may be dragged, and the gateway calls a drop turns into (pure).
 *
 *   rules(item, ctx)            → { move, resize, lockDay, lockTime, why }
 *   planMove(item, to, ctx)     → { error } | { ops, undo, done, confirm?, warn? }
 *
 * `to` = { day, min, durMs? } on the display timezone's wall clock (min is
 * ignored for all-day items). ops run in order; `undo` puts things back.
 */
import { DAY, MIN, civil, fmtDay, fmtMin, parseHm, hm, partsAt, wallToMs, ymd } from './time';
import { cronShape, runsPerDay, shiftCron } from './recur';

const no = (why) => ({ move: false, resize: false, why });
const at = (day, min, h24) => `${fmtDay(day)}${min === null ? '' : `, ${fmtMin(min, h24)}`}`;

export function rules(item, { online = true, now = Date.now() } = {}) {
  if (!item) return no('Nothing to move.');
  if (!online) return no('You are offline. Reconnect to change the calendar.');
  const r = item.ref || {};
  switch (item.kind) {
    case 'google':
      if (!item.writable) return no('This calendar is read-only for you.');
      if (!item.organizer) return no('Only the organiser can move this event.');
      return { move: true, resize: !item.allDay && !item.bar };
    case 'local':
      return { move: true, resize: !item.allDay && !item.bar };
    case 'calendly':
      return no('Calendly bookings can only be changed in Calendly.');
    case 'booking':
      if (!['pending', 'confirmed'].includes(r.status)) return no('This booking is already closed.');
      if (item.end < now) return no('This call is over.');
      return { move: true, resize: false, why: 'The booking type sets how long this call is.' };
    case 'task':
      return { move: true, resize: false, lockTime: true, why: 'Tasks have a due day, not a length.' };
    case 'post':
      if (item.state === 'posted') return no('This is already posted.');
      if (item.state === 'posting') return no('This is being posted right now.');
      if (item.state === 'approval') return no('Approve this post first, then move it.');
      return { move: true, resize: false, why: 'Posts go out at one moment.' };
    case 'reminder':
      return item.past ? no('This reminder has already gone out.') : { move: true, resize: false, why: 'Reminders have no length.' };
    case 'run':
      break;
    default:
      return no('This item cannot be moved.');
  }
  const c = r.cadence || {};
  const one = 'Jobs start at one moment, so they have no length to change.';
  if (r.source === 'daily-review') return { move: true, resize: false, lockDay: true, all: true, why: one };
  if (r.source === 'content-posting') return no('Auto-posting times come from the page’s posting plan in Content Studio.');
  if (r.source === 'heartbeat') return no('Heartbeats follow the agent’s own rhythm. Change it in the agent’s settings.');
  if (r.source === 'systemd') return no('System timers are set on the computer that runs InfiniBot.');
  if (r.source !== 'cron' && r.source !== 'scheduled-task') return no('This run is timed by InfiniBot and cannot be moved.');
  if (c.kind === 'at') return item.past ? no('This job has already run.') : { move: true, resize: false, why: one };
  if (item.past) return no('This run is in the past. Move a later one to change the schedule.');
  if (c.kind === 'every') return runsPerDay(c) > 1 ? no('This runs several times a day. Edit its schedule instead.') : { move: true, resize: false, all: true, why: one };
  const s = c.kind === 'cron' ? cronShape(c.expr) : null;
  if (!s) return no('This runs at several times. Edit its schedule instead.');
  if (s.days === 'other') return no('This has a custom schedule. Edit it instead.');
  return { move: true, resize: false, all: true, lockDay: s.days === 'daily' || (s.days === 'weekdays' && !/^[0-7](,[0-7])+$/.test(s.f[4])), why: one };
}

const rpc = (method, params) => ({ type: 'rpc', method, params });
const gPatch = (ref, start, end) => ({ type: 'google', call: 'patch', calendarId: ref.calendarId, id: ref.id, body: { start, end } });

/** Cron patch for a job entry or a scheduled agent task. */
export function scheduleOp(e, schedule) {
  return e.source === 'scheduled-task'
    ? rpc('scheduledTasks.update', { id: e.sourceId, patch: { cron: schedule.expr, timezone: schedule.tz || e.tz } })
    : rpc('cron.update', { id: e.sourceId, patch: { schedule } });
}
const cleanCadence = (c) => (c.kind === 'cron' ? { kind: 'cron', expr: c.expr, ...(c.tz ? { tz: c.tz } : {}) } : c.kind === 'every' ? { kind: 'every', everyMs: c.everyMs, ...(c.anchorMs ? { anchorMs: c.anchorMs } : {}) } : { kind: 'at', atMs: c.atMs });

export function planMove(item, to, ctx) {
  const { tz, now = Date.now(), h24 = false } = ctx;
  const rule = rules(item, ctx);
  if (!rule.move) return { error: rule.why };
  const r = item.ref;

  if (item.allDay) {
    const delta = to.day - item.d0;
    if (!delta) return { same: true };
    const a = item.d0 + delta;
    const b = item.d1 + delta;
    const done = `Moved to ${fmtDay(a)}`;
    if (item.kind === 'task') {
      return { ops: [rpc('kanban.tasks.update', { id: r.id, patch: { dueDate: ymd(a) } })], undo: [rpc('kanban.tasks.update', { id: r.id, patch: { dueDate: ymd(item.d0) } })], done: `Due ${fmtDay(a)}`, next: { d0: a, d1: b } };
    }
    const span = (x, y) => [{ date: ymd(x) }, { date: ymd(y + 1) }];
    if (item.kind === 'local') return { ops: [localOp(r, { startDate: ymd(a), endDate: ymd(b + 1) })], undo: [localOp(r, { startDate: ymd(item.d0), endDate: ymd(item.d1 + 1) })], done, next: { d0: a, d1: b } };
    return {
      ops: [gPatch(r, ...span(a, b))], undo: [gPatch(r, ...span(item.d0, item.d1))], done, next: { d0: a, d1: b },
      ...(item.repeating ? { confirm: series(`Move “${item.title}” to ${fmtDay(a)}?`, null) } : {}),
    };
  }

  const was = partsAt(item.start, tz);
  const start = wallToMs(rule.lockDay ? was.day : to.day, to.min, tz);
  const dur = to.durMs ?? item.end - item.start;
  if (start === item.start && dur === item.end - item.start) return { same: true };
  if (dur < item.end - item.start || dur > item.end - item.start ? !rule.resize : false) return { error: rule.why };
  const end = start + dur;
  const p = partsAt(start, tz);
  const label = at(p.day, p.min, h24);
  const resized = start === item.start;
  const done = resized || dur !== item.end - item.start ? `Now ${fmtMin(p.min, h24)} – ${fmtMin(partsAt(end, tz).min, h24)}` : `Moved to ${label}`;
  const next = { start, end };

  if (item.kind === 'google') {
    const t = (ms) => ({ dateTime: new Date(ms).toISOString(), ...(r.start?.timeZone ? { timeZone: r.start.timeZone } : {}) });
    const plan = { ops: [gPatch(r, t(start), t(end))], undo: [gPatch(r, t(item.start), t(item.end))], done, next };
    const guests = (r.attendees || []).filter((a) => !a.self).length;
    if (guests) plan.warn = `Google tells ${guests} guest${guests === 1 ? '' : 's'} about the change.`;
    if (item.repeating) {
      // A whole series can shift in time. Changing its weekday would rewrite the rule, so that stays one event at a time.
      const sameDay = p.day === was.day;
      const shift = { startMin: p.min - was.min, durMs: dur };
      plan.confirm = series(`Move “${item.title}” to ${label}?`, sameDay ? {
        ops: [{ type: 'googleSeries', calendarId: r.calendarId, id: r.recurringEventId, ...shift }],
        undo: [{ type: 'googleSeries', calendarId: r.calendarId, id: r.recurringEventId, startMin: -shift.startMin, durMs: item.end - item.start }],
        done: 'Moved every event in the series',
      } : null);
    }
    return plan;
  }
  if (item.kind === 'local') {
    const iso = (s, e) => ({ startIso: new Date(s).toISOString(), endIso: new Date(e).toISOString() });
    return { ops: [localOp(r, iso(start, end))], undo: [localOp(r, iso(item.start, item.end))], done, next };
  }
  if (start <= now) return { error: 'That time has already passed.' };
  if (item.kind === 'booking') {
    const move = (ms, outside) => rpc('hub.scheduling.appointments.reschedule', { id: r.id, startsAt: ms, ...(outside ? { allowOutsideHours: true } : {}) });
    return {
      ops: [move(start)], undo: [move(item.start, true)], done: `Moved to ${label}. ${r.name || 'Your guest'} was told`, next,
      outside: { ops: [move(start, true)] },
      confirm: { title: `Move the call with ${r.name || r.email}?`, body: `New time: ${label}. They get a message with the new time.`, choices: [{ key: 'one', label: 'Move and tell them' }] },
    };
  }
  if (item.kind === 'post') {
    const posts = r.posts.filter((x) => ['scheduled', 'failed', 'paused'].includes(x.state));
    const move = (ms) => rpc('content-studio.posting.schedule', { itemIds: [r.itemId], accountIds: posts.map((x) => x.accountId), postAt: ms });
    return { ops: [move(start)], undo: item.start > now ? [move(item.start)] : null, done: `Posts ${label}`, next };
  }
  if (item.kind === 'reminder' && r.source === 'reminder') {
    const a = r.alert;
    if (!a) return { error: 'This reminder could not be read. Pull down to refresh and try again.' };
    const set = (ms) => rpc('schedule.scheduleAlert', { eventId: a.eventId, eventTitle: a.eventTitle, channel: a.channel, message: a.message, ...(a.target ? { target: a.target } : {}), fireAtMs: ms });
    return { ops: [set(start)], undo: [set(item.start)], done: `Reminder set for ${label}`, next };
  }

  const c = r.cadence;
  if (c.kind === 'at') {
    return { ops: [scheduleOp(r, { kind: 'at', atMs: start })], undo: [scheduleOp(r, { kind: 'at', atMs: item.start })], done: `Runs ${label}`, next };
  }
  const all = (body, ops, undo) => ({
    ops, undo, done: 'Changed every run', next,
    confirm: {
      title: `Change every run of “${item.title}”?`,
      body: `${body} A job has one schedule, so this changes all its future runs. To skip or add a single run, use Pause or Run now.`,
      choices: [{ key: 'all', label: 'Change every run' }],
    },
  });
  if (r.source === 'daily-review') {
    const key = r.sourceId === 'telegram' ? ['telegram', 'time'] : ['summary', 'autoTime'];
    const jobTz = c.tz || r.tz;
    const set = (ms) => rpc('daily_review.config.set', { [key[0]]: { [key[1]]: hm(partsAt(ms, jobTz).min) } });
    return all(`It will run every day at ${fmtMin(p.min, h24)}.`, [set(start)], [set(item.start)]);
  }
  if (c.kind === 'every') {
    const anchorMs = start - Math.ceil((start - now) / c.everyMs) * c.everyMs;
    const prev = item.start - Math.ceil((item.start - now) / c.everyMs) * c.everyMs;
    return all(`Next run: ${label}.`, [scheduleOp(r, { kind: 'every', everyMs: c.everyMs, anchorMs })], [scheduleOp(r, { kind: 'every', everyMs: c.everyMs, anchorMs: prev })]);
  }
  const jobTz = c.tz || r.tz || ctx.ownerTz;
  const a = partsAt(item.start, jobTz);
  const b = partsAt(start, jobTz);
  const s = shiftCron(c.expr, a.day, b.day, b.min);
  if (s.error) {
    return { error: s.error === 'monthday' ? 'Not every month has that day. Pick the 28th or earlier.' : rule.lockDay || s.error === 'daily' ? 'In its own timezone this would land on another day. Edit its schedule instead.' : 'This cannot move to that day. Edit its schedule instead.' };
  }
  const other = jobTz !== tz ? ` (${fmtMin(b.min, h24)} in ${jobTz.split('/').pop().replace(/_/g, ' ')}, the job’s timezone)` : '';
  const dow = p.day !== was.day ? `on ${['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][civil(p.day).dow]} ` : '';
  const shape = cronShape(c.expr).days;
  return all(`It will run ${shape === 'weekday' || shape === 'weekdays' ? dow : p.day !== was.day ? `from ${fmtDay(p.day)} ` : ''}at ${fmtMin(p.min, h24)}${other}.`, [scheduleOp(r, { ...cleanCadence(c), expr: s.expr })], [scheduleOp(r, cleanCadence(c))]);
}

function series(title, all) {
  return {
    title,
    body: all ? 'This event repeats. Change only this one, or the whole series?' : 'This event repeats. Moving to another day changes only this one; the rest of the series stays.',
    choices: [{ key: 'one', label: 'Only this event' }, ...(all ? [{ key: 'all', label: 'Every event', ...all }] : [])],
  };
}

/** Full upsert of an InfiniBot-calendar event (the store merges by id). */
export function localOp(ref, patch) {
  const { id, summary = '', description = '', location = '' } = ref;
  return rpc('calendar.events.upsert', {
    source: 'google',
    events: [{ id, calendarId: 'infinibot', summary, description, location, startIso: ref.startIso || '', endIso: ref.endIso || '', startDate: ref.startDate || '', endDate: ref.endDate || '', status: 'confirmed', ...patch }],
  });
}
export const newLocalId = (now = Date.now()) => `ib-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Same clock time on a new day, for month-view drops. */
export const dropOnDay = (item, day, tz) => ({ day, min: item.allDay ? 0 : partsAt(item.start, tz).min });
export const parseTime = parseHm;
export const LONG = DAY - MIN;

/**
 * The same change applied to the loaded data, so a drop shows at once and a
 * failed save can put the old data back.
 */
export function patchData(data, item, next, ops) {
  const r = item.ref;
  const swap = (key, match, f) => ({ ...data, [key]: (data[key] || []).map((x) => (match(x) ? f(x) : x)) });
  const day = (n) => ymd(n);
  switch (item.kind) {
    case 'google':
      return swap('google', (x) => x.id === r.id && x.calendarId === r.calendarId, (x) => (next.start === undefined
        ? { ...x, start: { date: day(next.d0) }, end: { date: day(next.d1 + 1) } }
        : { ...x, start: { ...x.start, dateTime: new Date(next.start).toISOString() }, end: { ...x.end, dateTime: new Date(next.end).toISOString() } }));
    case 'local':
      return swap('local', (x) => x.id === r.id, (x) => ({ ...x, ...ops[0].params.events[0] }));
    case 'booking':
      return swap('bookings', (x) => x.id === r.id, (x) => ({ ...x, startsAt: next.start, endsAt: next.end }));
    case 'task':
      return swap('tasks', (x) => x.id === r.id, (x) => ({ ...x, dueDate: day(next.d0) }));
    case 'post': {
      const ids = new Set(r.posts.map((p) => p.entryId));
      return { ...data, posts: { ...data.posts, posts: data.posts.posts.map((p) => (ids.has(p.entryId) ? { ...p, at: next.start, state: 'scheduled' } : p)) } };
    }
    default: {
      const p = ops[0].params;
      return swap('entries', (x) => x.id === r.id, (x) => {
        if (p.fireAtMs) return { ...x, cadence: { kind: 'at', atMs: p.fireAtMs }, nextRunAtMs: p.fireAtMs, alert: { ...x.alert, fireAtMs: p.fireAtMs } };
        const s = p.patch?.schedule;
        if (s) return { ...x, cadence: s, nextRunAtMs: next.start, upcoming: [] };
        if (p.patch?.cron) return { ...x, cadence: { ...x.cadence, expr: p.patch.cron }, nextRunAtMs: next.start };
        const time = p.telegram?.time || p.summary?.autoTime;
        return time && x.cadence.kind === 'cron' ? { ...x, cadence: { ...x.cadence, expr: `${Number(time.slice(3))} ${Number(time.slice(0, 2))} * * *` } } : x;
      });
    }
  }
}
/** Which loaded source a change touches, so only that one is read again. */
export const sourceOf = (kind) => ({ google: 'google', local: 'local', booking: 'bookings', calendly: 'calendly', task: 'tasks', post: 'posts' })[kind] || 'entries';
