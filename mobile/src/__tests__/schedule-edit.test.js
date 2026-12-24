/** Calendar editor: what saving and deleting really send, and that hidden fields are never lost. */
import * as T from '../screens/schedule/time';
import { runItem, localItem, googleItem, agendaDay, buildIndex, isDaily, jobSections } from '../screens/schedule/model';
import { formOf, newForm, removePlan, saveOps } from '../screens/schedule/edit';
import { patchData, planMove } from '../screens/schedule/move';
import { layoutDay } from '../screens/schedule/layout';
import { codeFrom, authUrl, createGoogle } from '../screens/schedule/google';
import { agendaRows } from '../screens/schedule/agenda-rows';

const tz = 'Asia/Bangkok';
const now = Date.parse('2026-12-19T03:00:00Z');
const today = T.partsAt(now, tz).day;
const o = { tz, ownerTz: tz, now };
const job = (over = {}) => ({ id: 'j1', name: 'Brief', agentId: 'main', enabled: true, description: 'Morning', schedule: { kind: 'cron', expr: '0 9 * * *', tz }, sessionTarget: 'isolated', wakeMode: 'now', payload: { kind: 'agentTurn', message: 'Do it', model: 'opus', thinking: 'high', timeoutSeconds: 600, deliver: true, channel: 'telegram', to: '1' }, ...over });
const entry = (j, over = {}) => ({ id: `cron:${j.id}`, source: 'cron', sourceId: j.id, name: j.name, cadence: j.schedule, cadenceLabel: 'x', bucket: 'daily', tz, enabled: true, actions: ['run', 'toggle', 'edit', 'delete'], job: j, upcoming: [], ...over });

test('a new event uses the pressed slot and goes to the InfiniBot calendar', () => {
  const f = { ...newForm({ day: today + 1, min: 1410, len: 60 }, o), title: 'Late call', channels: ['telegram'], alert: 30 };
  expect([f.endDay - f.day, f.endMin]).toEqual([1, 30]);
  const s = saveOps(f, o);
  expect(s.ops.map((x) => x.method)).toEqual(['calendar.events.upsert', 'schedule.scheduleAlert']);
  expect(s.ops[0].params.events[0]).toMatchObject({ summary: 'Late call', startIso: new Date(T.wallToMs(today + 1, 1410, tz)).toISOString(), startDate: '' });
  expect(s.ops[1].params.fireAtMs).toBe(T.wallToMs(today + 1, 1380, tz));
  expect(saveOps({ ...f, title: '' }, o).error).toMatch(/name/);
  expect(saveOps({ ...f, endDay: f.day, endMin: 10 }, o).error).toMatch(/after the start/);
});
test('all-day events use an exclusive end date, as Google does', () => {
  const f = { ...newForm({ day: today, min: 0, allDay: true }, o), title: 'Trip', endDay: today + 2 };
  expect(saveOps(f, o).ops[0].params.events[0]).toMatchObject({ startDate: T.ymd(today), endDate: T.ymd(today + 3), startIso: '' });
});
test('changing only the time of a job sends only its schedule', () => {
  const it = runItem(entry(job()), T.wallToMs(today + 1, 540, tz), now);
  const f = formOf(it, o);
  expect(saveOps(f, o)).toEqual({ same: true });
  const s = saveOps({ ...f, cadence: { ...f.cadence, min: 600 } }, o);
  expect(s.ops[0]).toEqual({ type: 'rpc', method: 'cron.update', params: { id: 'j1', patch: { schedule: { kind: 'cron', expr: '0 10 * * *', tz } } } });
  expect(saveOps({ ...f, message: 'Do that' }, o).ops[0].params.patch).toEqual({ payload: { kind: 'agentTurn', message: 'Do that' } });
});
test('new prompt, workflow and reminder match what the web page creates', () => {
  const base = newForm({ day: today + 1, min: 540 }, o);
  const daily = { ...base.cadence, mode: 'daily' };
  expect(saveOps({ ...base, type: 'prompt', message: 'Check sales', cadence: daily }, o).ops[0].params).toEqual({ name: 'Check sales', enabled: true, schedule: { kind: 'cron', expr: '0 9 * * *', tz }, deleteAfterRun: false, wakeMode: 'now', sessionTarget: 'isolated', payload: { kind: 'agentTurn', message: 'Check sales' } });
  const wf = saveOps({ ...base, type: 'workflow', workflowId: 'w', cadence: daily }, { ...o, workflows: [{ id: 'w', name: 'News' }] }).ops[0].params;
  expect(wf).toMatchObject({ name: 'News', description: 'workflow:w' });
  expect(wf.payload.message).toBe('Run the workflow named "News" using the workflows tool (action "run"). Workflow id: w.');
  expect(saveOps({ ...base, type: 'reminder', title: 'Water' }, o).ops[0]).toMatchObject({ method: 'schedule.scheduleAlert', params: { channel: 'telegram', message: 'Water' } });
  expect(saveOps({ ...base, type: 'reminder', title: 'Water', cadence: daily }, o).error).toMatch(/Main chat/);
  expect(saveOps({ ...base, type: 'reminder', title: 'Water', via: 'chat', cadence: daily }, o).ops[0].params).toMatchObject({ sessionTarget: 'main', payload: { kind: 'systemEvent', text: 'Water' } });
});
test('a Google series is edited once or as a whole, and deleted the same way', () => {
  const g = googleItem({ id: 'x_1', recurringEventId: 'x', calendarId: 'c', summary: 'Standup', start: { dateTime: new Date(T.wallToMs(today + 2, 540, tz)).toISOString(), timeZone: tz }, end: { dateTime: new Date(T.wallToMs(today + 2, 570, tz)).toISOString() } }, { accessRole: 'owner' });
  const f = { ...formOf(g, o), title: 'Sync' };
  const one = saveOps(f, { ...o, scope: 'one' }).ops;
  expect(one).toHaveLength(1);
  expect(one[0]).toMatchObject({ id: 'x_1', body: { summary: 'Sync' } });
  expect(one[0].body.start).toBeUndefined();
  expect(one[0].body.reminders).toBeUndefined();
  expect(saveOps({ ...f, min: 600, endMin: 630 }, { ...o, scope: 'all' }).ops.map((x) => x.id)).toEqual(['x', 'x']);
  expect(saveOps({ ...f, day: f.day + 1, endDay: f.endDay + 1 }, { ...o, scope: 'all' }).error).toMatch(/not the day/);
  expect(removePlan(g).choices.map((c) => c.ops[0].id)).toEqual(['x_1', 'x']);
});
test('deleting says what is lost, and only where it is allowed', () => {
  expect(removePlan(runItem(entry(job()), now, now)).body).toMatch(/all its future runs/);
  expect(removePlan(runItem(entry(job(), { actions: [] }), now, now))).toBeNull();
  expect(removePlan({ kind: 'calendly', ref: {} })).toBeNull();
});
test('a drop shows at once in the loaded data', () => {
  const ref = { id: 'ib-1', summary: 'A', startIso: new Date(T.wallToMs(today, 840, tz)).toISOString(), endIso: new Date(T.wallToMs(today, 900, tz)).toISOString() };
  const it = localItem(ref);
  const p = planMove(it, { day: today + 1, min: 600 }, { ...o, online: true });
  const d = patchData({ local: [ref] }, it, p.next, p.ops);
  expect(localItem(d.local[0]).start).toBe(T.wallToMs(today + 1, 600, tz));
  const e = entry(job());
  const run = runItem(e, T.wallToMs(today + 1, 540, tz), now);
  const q = planMove(run, { day: today + 1, min: 630 }, { ...o, online: true });
  expect(patchData({ entries: [e] }, run, q.next, q.ops).entries[0].cadence.expr).toBe('30 10 * * *');
});
test('weekday jobs count as routine, weekly ones stay on the calendar', () => {
  const c = (expr) => isDaily({ bucket: 'weekly', cadence: { kind: 'cron', expr } });
  expect([c('0 9 * * 1-5'), c('0 9 * * *'), c('0 9 * * 5'), c('0 9 1 * *'), c('0 9 * * 2,4')]).toEqual([true, true, false, false, false]);
  expect(jobSections([entry(job()), entry(job({ id: 'b' }), { bucket: 'weekly', enabled: false })], { tab: 'paused' })).toHaveLength(1);
});
test('narrow columns fold touching jobs into one box beside the event', () => {
  const jobs = [540, 555, 570, 700].map((a, i) => ({ key: `j${i}`, a, b: a, rank: 3 }));
  const b = layoutDay([{ key: 'm', a: 540, b: 600, rank: 0 }, ...jobs], { maxCols: 2, fold: true });
  expect(b.map((x) => x.cluster?.length || x.item.key)).toEqual(['m', 3, 'j3']);
  expect(b[2].cols).toBe(1);
});
test('agenda: rows add up, free days fold, today is always there', () => {
  const data = { entries: [entry(job())], local: [{ id: 'a', summary: 'X', startIso: new Date(T.wallToMs(today + 3, 600, tz)).toISOString(), endIso: new Date(T.wallToMs(today + 3, 660, tz)).toISOString() }] };
  const cal = buildIndex({ local: data.local }, { tz, ownerTz: tz, now });
  const r = agendaRows(cal, today, today + 10, { today, nowMin: 600, open: new Set(), card: 0 });
  expect(r.rows.map((x) => x.t)).toEqual(['earlier', 'day', 'empty', 'gap', 'day', 'item', 'gap']);
  expect(r.offs).toHaveLength(r.rows.length);
  expect(r.at.get(today + 3)).toBe(4);
  expect(agendaDay(buildIndex(data, { tz, ownerTz: tz, now }).day(today + 1)).routine).toHaveLength(1);
});
test('Google sign-in: code from a pasted address, refreshed token on 401', async () => {
  expect(codeFrom('http://127.0.0.1:18789/calendar/oauth/callback?state=1&code=4%2Fabc&scope=x')).toBe('4/abc');
  expect(codeFrom(' 4/abc ')).toBe('4/abc');
  expect(authUrl('id', 'http://a/b', 's')).toMatch(/redirect_uri=http%3A%2F%2Fa%2Fb.*state=s$/);
  const calls = [];
  const old = global.fetch;
  global.fetch = async (u, i) => { calls.push(i.headers.Authorization); return calls.length === 1 ? { status: 401, ok: false, json: async () => ({}) } : { status: 200, ok: true, json: async () => ({ items: [{ id: 'c' }] }) }; };
  const g = createGoogle(async (m) => (m === 'calendar.config.get' ? { accessToken: 'old', tokenExpiry: Date.now() + 1e7 } : { accessToken: 'new', tokenExpiry: Date.now() + 1e7 }));
  expect(await g.calendars()).toEqual([{ id: 'c' }]);
  expect(calls).toEqual(['Bearer old', 'Bearer new']);
  global.fetch = old;
});
