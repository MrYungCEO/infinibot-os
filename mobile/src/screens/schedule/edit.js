/** Editor form ↔ gateway calls (pure). One form covers every kind of item. */
import { DAY, MIN, fmtDay, fmtMin, parseDay, partsAt, wallToMs, ymd } from './time';
import { cadenceFrom, formFrom } from './recur';
import { localOp, newLocalId, scheduleOp } from './move';

const rpc = (method, params) => ({ type: 'rpc', method, params });
export const TYPES = [
  ['event', 'Event', 'calendar-outline'], ['reminder', 'Reminder', 'notifications-outline'], ['prompt', 'Agent prompt', 'flash-outline'], ['workflow', 'Workflow', 'git-branch-outline'], ['task', 'Task', 'checkbox-outline'],
];
export const REPEATS = [['', 'Never'], ['DAILY', 'Daily'], ['WEEKLY', 'Weekly'], ['MONTHLY', 'Monthly'], ['YEARLY', 'Yearly']];
export const workflowPrompt = (w) => `Run the workflow named "${w.name}" using the workflows tool (action "run"). Workflow id: ${w.id}.`;

/** A fresh form at a slot. `min` null = the next sensible time that day. */
export function newForm({ day, min = null, len = 60, type = 'event', allDay = false }, { tz, now = Date.now(), calendarId = 'infinibot', agentId = '' }) {
  const p = partsAt(now, tz);
  const m = min ?? (day === p.day ? Math.min(1425, Math.ceil((p.min + 5) / 30) * 30) : 540);
  const end = m + len;
  return {
    type, title: '', notes: '', location: '', allDay, day, min: m, endDay: day + (end >= 1440 ? 1 : 0), endMin: end % 1440,
    calendarId, guests: '', repeat: '', alert: 15, channels: [],
    cadence: formFrom(null, { tz, day, min: m }), via: 'telegram',
    agentId, message: '', workflowId: '', enabled: true,
    adv: { model: '', thinking: '', timeoutSeconds: '', deliver: false, channel: 'last', to: '', postToMainMode: 'summary', postToMainPrefix: '', wakeMode: 'now', bestEffortDeliver: false },
  };
}

/** Open an existing item in the same form, or say why it has no editor here. */
export function formOf(item, o) {
  const { tz } = o;
  const r = item.ref;
  const base = newForm({ day: item.allDay ? item.d0 : partsAt(item.start, tz).day, min: item.allDay ? 540 : partsAt(item.start, tz).min }, o);
  if (item.kind === 'google' || item.kind === 'local') {
    const e = item.allDay ? { day: item.d1, min: 600 } : partsAt(item.end, tz);
    const over = r.reminders?.overrides?.[0];
    return {
      ...base, edit: item, type: 'event', title: r.summary || '', notes: r.description || '', location: r.location || '', allDay: !!item.allDay, endDay: e.day, endMin: e.min,
      calendarId: item.kind === 'local' ? 'infinibot' : r.calendarId, guests: (r.attendees || []).filter((a) => !a.self).map((a) => a.email).join(', '),
      alert: over?.minutes ?? 15, channels: over ? [over.method === 'email' ? 'email' : 'popup'] : [], keepAlerts: true,
    };
  }
  if (item.kind === 'task') return { ...base, edit: item, type: 'task', title: r.title, notes: r.description || '' };
  if (r.source === 'reminder' && r.alert) return { ...base, edit: item, type: 'reminder', title: r.alert.message || r.alert.eventTitle, cadence: formFrom({ kind: 'at', atMs: r.alert.fireAtMs }, { tz, day: base.day, min: base.min }), via: 'telegram' };
  if (r.source === 'scheduled-task') return { ...base, edit: item, type: 'prompt', cronOnly: true, title: r.name, cadence: formFrom(r.cadence, { tz: r.tz || tz, day: base.day, min: base.min }) };
  if (r.source !== 'cron' || !r.job) return null;
  const j = r.job;
  const p = j.payload || {};
  const cad = formFrom(j.schedule, { tz: j.schedule.kind === 'at' ? tz : j.schedule.tz || o.ownerTz || tz, day: base.day, min: base.min });
  return {
    ...base, edit: item, type: r.workflowId ? 'workflow' : p.kind === 'systemEvent' && r.reminder !== false ? 'reminder' : 'prompt', title: p.kind === 'systemEvent' && r.reminder !== false && !r.workflowId ? p.text : j.name, notes: r.workflowId ? '' : j.description || '',
    cadence: cad, via: 'chat', agentId: j.agentId || '', message: p.message || p.text || '', workflowId: r.workflowId || '', enabled: j.enabled,
    adv: { ...base.adv, model: p.model || '', thinking: p.thinking || '', timeoutSeconds: p.timeoutSeconds ? String(p.timeoutSeconds) : '', deliver: !!p.deliver, channel: p.channel || 'last', to: p.to || '', bestEffortDeliver: !!p.bestEffortDeliver, postToMainMode: j.isolation?.postToMainMode || 'summary', postToMainPrefix: j.isolation?.postToMainPrefix || '', wakeMode: j.wakeMode || 'now' },
  };
}

const emails = (s) => String(s || '').split(/[,\s;]+/).map((x) => x.trim()).filter(Boolean);

/** Form → { ops, done, touches } or { error }. `scope` ('one' | 'all') is for repeating Google events. */
export function saveOps(f, { tz, ownerTz, now = Date.now(), workflows = [], scope = 'one', h24 = false }) {
  const item = f.edit;
  const title = f.title.trim();
  if (f.type === 'event') {
    if (!title) return { error: 'Give the event a name.' };
    const s = f.allDay ? f.day * DAY : wallToMs(f.day, f.min, tz);
    const e = f.allDay ? f.endDay * DAY : wallToMs(f.endDay, f.endMin, tz);
    if (f.allDay ? e < s : e <= s) return { error: 'The end must be after the start.' };
    const when = f.allDay ? fmtDay(f.day) : `${fmtDay(f.day)}, ${fmtMin(f.min, h24)}`;
    if (f.calendarId === 'infinibot') {
      const id = item?.ref.id || newLocalId(now);
      const ops = [localOp({ id }, { summary: title, description: f.notes.trim(), location: f.location.trim(), ...(f.allDay ? { startDate: ymd(f.day), endDate: ymd(f.endDay + 1) } : { startIso: new Date(s).toISOString(), endIso: new Date(e).toISOString() }) })];
      if (f.channels.includes('telegram') && !f.allDay) {
        const at = s - f.alert * MIN;
        if (at <= now) return { error: 'That reminder time has already passed. Pick a shorter one.' };
        ops.push(alertOp(id, title, at, `${title} at ${fmtMin(f.min, h24)}`));
      }
      return { ops, done: item ? 'Event saved' : `Added ${when}`, touches: 'local', day: f.day };
    }
    const guests = emails(f.guests);
    const bad = guests.find((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
    if (bad) return { error: `“${bad}” is not an email address.` };
    const t = (ms, d) => (f.allDay ? { date: ymd(d), dateTime: null } : { date: null, dateTime: new Date(ms).toISOString(), timeZone: tz });
    const g = f.channels.filter((c) => c !== 'telegram');
    const body = {
      summary: title, description: f.notes.trim(), location: f.location.trim(),
      ...(guests.length || item?.ref.attendees ? { attendees: guests.map((email) => (item?.ref.attendees || []).find((a) => a.email === email) || { email }) } : {}),
      ...(g.length || !f.keepAlerts ? { reminders: g.length ? { useDefault: false, overrides: g.map((c) => ({ method: c, minutes: f.alert })) } : { useDefault: true } } : {}),
      ...(!item && f.repeat ? { recurrence: [`RRULE:FREQ=${f.repeat}`] } : {}),
    };
    const times = { start: t(s, f.day), end: t(e, f.endDay + 1) };
    if (!item) for (const k of ['start', 'end']) times[k] = Object.fromEntries(Object.entries(times[k]).filter(([, v]) => v !== null));
    const all = item?.repeating && scope === 'all';
    const moved = item && (item.allDay !== f.allDay || (f.allDay ? item.d0 !== f.day || item.d1 !== f.endDay : item.start !== s || item.end !== e));
    let ops;
    if (!item) ops = [{ type: 'google', call: 'insert', calendarId: f.calendarId, body: { ...body, ...times } }];
    else if (all) {
      if (moved && (f.allDay || item.allDay || partsAt(item.start, tz).day !== f.day)) return { error: 'For the whole series only the time can change here, not the day. Choose “Only this event”.' };
      ops = [{ type: 'google', call: 'patch', calendarId: f.calendarId, id: item.ref.recurringEventId, body }, ...(moved ? [{ type: 'googleSeries', calendarId: f.calendarId, id: item.ref.recurringEventId, startMin: f.min - partsAt(item.start, tz).min, durMs: e - s }] : [])];
    } else ops = [{ type: 'google', call: 'patch', calendarId: f.calendarId, id: item.ref.id, body: { ...body, ...(moved ? times : {}) } }];
    if (f.channels.includes('telegram') && !f.allDay && s - f.alert * MIN > now) ops.push(alertOp(item?.ref.id || `new-${s}`, title, s - f.alert * MIN, `${title} at ${fmtMin(f.min, h24)}`));
    return { ops, done: item ? 'Event saved' : `Added ${when}`, touches: 'google', day: f.day };
  }
  if (f.type === 'task') {
    if (!title) return { error: 'Give the task a name.' };
    const op = item ? rpc('kanban.tasks.update', { id: item.ref.id, patch: { title, dueDate: ymd(f.day), ...(f.notes !== (item.ref.description || '') ? { description: f.notes } : {}) } }) : rpc('kanban.tasks.create', { title, dueDate: ymd(f.day), ...(f.notes.trim() ? { description: f.notes.trim() } : {}) });
    return { ops: [op], done: item ? 'Task saved' : `Task due ${fmtDay(f.day)}`, touches: 'tasks', day: f.day };
  }

  const c = cadenceFrom(f.cadence, { tz: f.cadence.mode === 'once' ? tz : f.cadence.tz || ownerTz || tz, now });
  if (c.error) return c;
  const at = c.cadence.kind === 'at';
  const day = at ? partsAt(c.cadence.atMs, tz).day : undefined;
  if (f.cronOnly) {
    if (c.cadence.kind !== 'cron') return { error: 'This task needs a repeating schedule.' };
    return { ops: [scheduleOp(item.ref, c.cadence)], done: 'Schedule saved', touches: 'entries' };
  }
  if (f.type === 'reminder') {
    if (!title) return { error: 'Write what to remind you about.' };
    if (f.via === 'telegram') {
      if (!at) return { error: 'Repeating reminders are sent in your main chat. Switch “Send to” to Main chat.' };
      const old = item?.ref.alert;
      return { ops: [alertOp(old?.eventId || `ib-reminder-${now.toString(36)}`, title, c.cadence.atMs, title, old)], done: `Reminder set for ${fmtDay(day)}`, touches: 'entries', day };
    }
  }
  const wf = f.type === 'workflow' ? workflows.find((w) => w.id === f.workflowId) || (f.workflowId && item ? { id: f.workflowId, name: title } : null) : null;
  if (f.type === 'workflow' && !wf) return { error: 'Choose a workflow.' };
  if (f.type === 'prompt' && !f.message.trim()) return { error: 'Write what the agent should do.' };
  const name = (f.type === 'reminder' ? title : title || wf?.name || f.message.trim().split('\n')[0]).slice(0, 80);

  if (item) {
    const j = item.ref.job;
    const main = j.payload.kind === 'systemEvent';
    const a = f.adv;
    const payload = main
      ? { kind: 'systemEvent', text: f.type === 'reminder' ? title : f.message }
      : {
        kind: 'agentTurn',
        ...(f.type === 'workflow' ? (f.workflowId !== item.ref.workflowId ? { message: workflowPrompt(wf) } : {}) : f.message !== j.payload.message ? { message: f.message } : {}),
        ...advPatch(a, j.payload),
      };
    const patch = {
      ...(name !== j.name && !(main && f.type === 'reminder') ? { name } : {}),
      ...(f.type !== 'workflow' && f.type !== 'reminder' && f.notes !== (j.description || '') ? { description: f.notes } : {}),
      ...(f.type === 'workflow' && f.workflowId !== item.ref.workflowId ? { description: `workflow:${f.workflowId}` } : {}),
      ...(f.agentId !== (j.agentId || '') ? { agentId: f.agentId || null } : {}),
      ...(a.wakeMode !== j.wakeMode ? { wakeMode: a.wakeMode } : {}),
      ...(JSON.stringify(c.cadence) !== JSON.stringify(j.schedule) ? { schedule: c.cadence, ...(at !== (j.schedule.kind === 'at') ? { deleteAfterRun: at } : {}) } : {}),
      ...(Object.keys(payload).length > 1 && JSON.stringify(payload) !== JSON.stringify(main ? j.payload : {}) ? { payload } : {}),
      ...(!main && (a.postToMainMode !== (j.isolation?.postToMainMode || 'summary') || a.postToMainPrefix !== (j.isolation?.postToMainPrefix || '')) ? { isolation: { ...j.isolation, postToMainMode: a.postToMainMode, ...(a.postToMainPrefix ? { postToMainPrefix: a.postToMainPrefix } : {}) } } : {}),
    };
    if (!Object.keys(patch).length) return { same: true };
    return { ops: [rpc('cron.update', { id: item.ref.sourceId, patch })], done: 'Saved', touches: 'entries', day };
  }
  const job = {
    name, enabled: true, schedule: c.cadence, deleteAfterRun: at, wakeMode: f.adv.wakeMode,
    ...(f.agentId ? { agentId: f.agentId } : {}),
    ...(f.type === 'workflow' ? { description: `workflow:${wf.id}` } : f.notes.trim() ? { description: f.notes.trim() } : {}),
    ...(f.type === 'reminder'
      ? { sessionTarget: 'main', payload: { kind: 'systemEvent', text: title } }
      : { sessionTarget: 'isolated', payload: { kind: 'agentTurn', message: wf ? workflowPrompt(wf) : f.message.trim(), ...advPatch(f.adv, {}) }, ...(f.adv.postToMainPrefix || f.adv.postToMainMode !== 'summary' ? { isolation: { postToMainMode: f.adv.postToMainMode, ...(f.adv.postToMainPrefix ? { postToMainPrefix: f.adv.postToMainPrefix } : {}) } } : {}) }),
  };
  return { ops: [rpc('cron.add', job)], done: at ? `Runs ${fmtDay(day)}, ${fmtMin(f.cadence.min, h24)}` : 'Added to the schedule', touches: 'entries', day };
}

/** Only what changed, so fields this form does not show are never lost. */
function advPatch(a, was) {
  const out = {};
  if (a.model !== (was.model || '')) out.model = a.model;
  if (a.thinking !== (was.thinking || '')) out.thinking = a.thinking;
  const t = parseInt(a.timeoutSeconds, 10);
  if (t > 0 && t !== was.timeoutSeconds) out.timeoutSeconds = t;
  if (a.deliver !== !!was.deliver) out.deliver = a.deliver;
  if (a.deliver) {
    if (a.channel !== (was.channel || (was.deliver ? 'last' : ''))) out.channel = a.channel || 'last';
    if (a.to !== (was.to || '')) out.to = a.to;
    if (a.bestEffortDeliver !== !!was.bestEffortDeliver) out.bestEffortDeliver = a.bestEffortDeliver;
  }
  return out;
}
function alertOp(eventId, eventTitle, fireAtMs, message, old) {
  return rpc('schedule.scheduleAlert', { eventId, eventTitle, fireAtMs, channel: old?.channel || 'telegram', message, ...(old?.target ? { target: old.target } : {}) });
}

/** Delete / cancel, with what it means in plain words. */
export function removePlan(item) {
  const r = item.ref;
  const one = (title, body, label, ops, drop) => ({ title, body, choices: [{ key: 'one', label, danger: true, ops }], drop });
  switch (item.kind) {
    case 'google': {
      if (!item.writable) return null;
      const op = (id) => [{ type: 'google', call: 'remove', calendarId: r.calendarId, id }];
      const guests = (r.attendees || []).some((a) => !a.self) ? ' Guests are told by Google.' : '';
      const drop = (d) => ({ ...d, google: d.google.filter((x) => x.id !== r.id) });
      return item.repeating
        ? { title: `Delete “${item.title}”?`, body: `This event repeats.${guests}`, choices: [{ key: 'one', label: 'Only this event', danger: true, ops: op(r.id) }, { key: 'all', label: 'The whole series', danger: true, ops: op(r.recurringEventId) }], drop }
        : one(`Delete “${item.title}”?`, `It is removed from Google Calendar.${guests}`, 'Delete event', op(r.id), drop);
    }
    case 'local': return one(`Delete “${item.title}”?`, 'It is removed from the InfiniBot calendar.', 'Delete event', [rpc('calendar.events.delete', { source: 'google', id: r.id }), rpc('schedule.cancelAlert', { eventId: r.id })], (d) => ({ ...d, local: d.local.filter((x) => x.id !== r.id) }));
    case 'booking': return ['pending', 'confirmed'].includes(r.status) ? one(`Cancel the call with ${r.name || r.email}?`, 'They get a message that the call is cancelled.', 'Cancel the call', [rpc('hub.scheduling.appointments.cancel', { id: r.id })], (d) => ({ ...d, bookings: d.bookings.filter((x) => x.id !== r.id) })) : null;
    case 'post': {
      const posts = r.posts.filter((p) => ['scheduled', 'failed', 'paused', 'approval'].includes(p.state));
      return posts.length ? one(`Take “${item.title}” off the schedule?`, 'The video stays in Content Studio. It just won’t be posted.', 'Don’t post it', posts.map((p) => rpc('content-studio.posting.cancel', { entryId: p.entryId })), (d) => ({ ...d, posts: { ...d.posts, posts: d.posts.posts.filter((p) => !posts.some((q) => q.entryId === p.entryId)) } })) : null;
    }
    case 'task': return one('Remove the due date?', `“${item.title}” stays on your board without a date.`, 'Remove date', [rpc('kanban.tasks.update', { id: r.id, patch: { dueDate: null } })], (d) => ({ ...d, tasks: d.tasks.filter((x) => x.id !== r.id) }));
    case 'calendly': return null;
    default: {
      if (!(r.actions || []).includes('delete')) return null;
      const rem = r.source === 'reminder';
      return one(rem ? 'Delete this reminder?' : `Delete “${item.title}”?`, rem ? 'It will not be sent.' : r.cadence?.kind === 'at' ? 'This job will not run.' : 'The whole job is deleted with all its future runs. To stop it for a while, pause it instead.', rem ? 'Delete reminder' : 'Delete job', [rpc('schedules.remove', { id: r.id })], (d) => ({ ...d, entries: d.entries.filter((x) => x.id !== r.id) }));
    }
  }
}
export const cleanDay = parseDay;
