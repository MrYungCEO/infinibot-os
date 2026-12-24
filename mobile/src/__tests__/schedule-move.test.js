/** Calendar model and move rules: what groups, what may be dragged, which calls a drop makes. */
import * as T from '../screens/schedule/time';
import * as M from '../screens/schedule/model';
import { planMove, rules, dropOnDay } from '../screens/schedule/move';
import { formOf, saveOps } from '../screens/schedule/edit';

const BKK = 'Asia/Bangkok';
const NY = 'America/New_York';
const now = Date.parse('2026-12-19T03:00:00Z'); // Sat 10:00 in Bangkok
const today = T.partsAt(now, BKK).day;
const ctx = { tz: BKK, ownerTz: BKK, now, online: true };
const ms = (d, min, tz = BKK) => T.wallToMs(today + d, min, tz);
const job = (over) => ({ id: 'cron:j1', source: 'cron', sourceId: 'j1', name: 'Morning brief', enabled: true, cadence: { kind: 'cron', expr: '0 9 * * *', tz: BKK }, cadenceLabel: 'Every day at 9:00', bucket: 'daily', target: 'Agent', upcoming: [], ...over });
const runOf = (e, d, min) => M.runItem(e, ms(d, min), now);

describe('day index', () => {
  const index = (data, o) => M.buildIndex(data, { tz: BKK, ownerTz: BKK, now, ...o });
  test('a job that runs every 15 minutes is one row with a count, not 68 blocks', () => {
    const i = index({ entries: [job(), job({ id: 'cron:q', name: 'Poller', cadence: { kind: 'cron', expr: '*/15 0,8-23 * * *', tz: NY } })] });
    const d = i.day(today + 3);
    expect(d.timed.map((x) => x.title)).toEqual(['Morning brief']);
    expect(d.frequent).toHaveLength(1);
    expect(d.frequent[0].count).toBe(68);
  });
  test('late events split at midnight; day-long ones become bars; done tasks hide', () => {
    const i = index({
      google: [{ id: 'a', calendarId: 'c', summary: 'Late', start: { dateTime: new Date(ms(0, 1410)).toISOString() }, end: { dateTime: new Date(ms(1, 60)).toISOString() } },
        { id: 'b', calendarId: 'c', summary: 'Trip', start: { date: T.ymd(today) }, end: { date: T.ymd(today + 3) } }],
      tasks: [{ id: 't1', title: 'Ship', dueDate: T.ymd(today), status: 'todo' }, { id: 't2', title: 'Old', dueDate: T.ymd(today), status: 'done' }],
    });
    expect(i.day(today).timed[0]).toMatchObject({ a: 1410, b: 1440, spills: true });
    expect(i.day(today + 1).timed[0]).toMatchObject({ a: 0, b: 60, cut: true });
    expect(i.day(today + 2).allDay.map((x) => x.title)).toEqual(['Trip']);
    expect(i.day(today + 3).allDay).toEqual([]);
    expect(i.day(today).allDay.map((x) => x.title)).toEqual(['Trip', 'Ship']);
  });
  test('one video to three accounts is one post; hidden sources go; no runs before the job existed', () => {
    const at = ms(1, 600);
    const posts = { accounts: [], posts: ['a', 'b', 'c'].map((k) => ({ entryId: k, itemId: 'v', accountId: k, platform: 'instagram', state: 'scheduled', at })).concat({ entryId: 'a', itemId: 'v', accountId: 'a', platform: 'instagram', state: 'scheduled', at }) };
    const e = job({ createdAtMs: ms(0, 0) });
    const i = index({ posts, entries: [e] });
    expect(i.day(today + 1).timed.filter((x) => x.src === 'post')).toHaveLength(1);
    expect(i.day(today - 1).timed).toEqual([]);
    expect(index({ posts, entries: [e] }, { hidden: new Set(['job', 'post']) }).day(today + 1).timed).toEqual([]);
  });
  test('search finds a job once, by any of its words', () => {
    const data = { entries: [job({ nextRunAtMs: ms(1, 540) })] };
    const hits = M.search(index(data), data, 'brief morn', { from: today - 5, to: today + 20 });
    expect(hits).toHaveLength(1);
  });
  test('builds 400 items over six weeks quickly', () => {
    const entries = Array.from({ length: 100 }, (_, k) => job({ id: `cron:${k}`, cadence: { kind: 'cron', expr: `${k % 60} ${k % 24} * * *`, tz: k % 2 ? NY : BKK } }));
    const t0 = Date.now();
    const i = index({ entries });
    for (let n = today; n < today + 42; n++) i.day(n);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe('moving', () => {
  test('an InfiniBot event moves, keeps its length, and undo is the old time', () => {
    const it = M.localItem({ id: 'ib-1', summary: 'Call', startIso: new Date(ms(0, 840)).toISOString(), endIso: new Date(ms(0, 900)).toISOString() });
    const p = planMove(it, { day: today + 1, min: 615 }, ctx);
    const ev = (o) => o[0].params.events[0];
    expect(p.ops[0].method).toBe('calendar.events.upsert');
    expect(ev(p.ops)).toMatchObject({ id: 'ib-1', startIso: new Date(ms(1, 615)).toISOString(), endIso: new Date(ms(1, 675)).toISOString() });
    expect(ev(p.undo).startIso).toBe(new Date(ms(0, 840)).toISOString());
    expect(p.confirm).toBeUndefined();
    expect(planMove(it, { day: today, min: 840 }, ctx)).toEqual({ same: true });
    expect(planMove(it, { day: today, min: 840, durMs: 45 * T.MIN }, ctx).next.end).toBe(ms(0, 885));
  });
  test('a Google series asks: this one, or all (only when the weekday stays)', () => {
    const g = M.googleItem({ id: 'x_1', recurringEventId: 'x', calendarId: 'c', summary: 'Standup', start: { dateTime: new Date(ms(2, 540)).toISOString(), timeZone: BKK }, end: { dateTime: new Date(ms(2, 570)).toISOString() } }, { accessRole: 'owner' });
    const same = planMove(g, { day: today + 2, min: 600 }, ctx);
    expect(same.confirm.choices.map((c) => c.key)).toEqual(['one', 'all']);
    expect(same.confirm.choices[1].ops[0]).toMatchObject({ type: 'googleSeries', id: 'x', startMin: 60 });
    expect(planMove(g, { day: today + 3, min: 600 }, ctx).confirm.choices.map((c) => c.key)).toEqual(['one']);
  });
  test('a daily job changes every run, stays on its day, and says so', () => {
    const p = planMove(runOf(job(), 1, 540), { day: today + 4, min: 630 }, ctx);
    expect(p.confirm.title).toMatch(/every run/);
    expect(p.ops[0]).toMatchObject({ method: 'cron.update', params: { id: 'j1', patch: { schedule: { kind: 'cron', expr: '30 10 * * *', tz: BKK } } } });
    expect(p.undo[0].params.patch.schedule.expr).toBe('0 9 * * *');
  });
  test('a job kept in another timezone is rewritten in its own clock', () => {
    const e = job({ bucket: 'weekly', cadence: { kind: 'cron', expr: '0 22 * * 0', tz: NY } });
    const it = M.runItem(e, T.wallToMs(today + 1, 22 * 60, NY), now); // Sunday 22:00 NY = Monday 10:00 BKK
    const was = T.partsAt(it.start, BKK);
    expect(was).toEqual({ day: today + 2, min: 600 });
    const p = planMove(it, { day: today + 3, min: 660 }, ctx);
    expect(p.ops[0].params.patch.schedule.expr).toBe('0 23 * * 1');
    expect(p.confirm.body).toMatch(/New York/);
    // 1 PM in Bangkok is already the next day in New York: the weekday follows.
    expect(planMove(it, { day: today + 2, min: 780 }, ctx).ops[0].params.patch.schedule.expr).toBe('0 1 * * 1');
  });
  test('DST: a 9 AM New York job dropped at 10 AM stays 10 AM after the clocks change', () => {
    const n0 = Date.parse('2026-03-06T12:00:00Z');
    const e = job({ cadence: { kind: 'cron', expr: '0 9 * * *', tz: NY } });
    const d = T.dayNum(2026, 3, 9);
    const p = planMove(M.runItem(e, T.wallToMs(d, 540, NY), n0), { day: d, min: 600 }, { ...ctx, tz: NY, now: n0 });
    expect(p.ops[0].params.patch.schedule.expr).toBe('0 10 * * *');
  });
  test('clear reasons for what cannot move', () => {
    const why = (i, c = ctx) => rules(i, c).why;
    expect(why(runOf(job({ cadence: { kind: 'cron', expr: '0 9,18 * * *' } }), 1, 540))).toMatch(/several times/);
    expect(why(runOf(job(), -1, 540))).toMatch(/past/);
    expect(why(runOf(job({ source: 'heartbeat' }), 1, 540))).toMatch(/Heartbeats/);
    expect(why(runOf(job({ source: 'systemd' }), 1, 540))).toMatch(/computer/);
    expect(why({ kind: 'calendly' })).toMatch(/Calendly/);
    expect(why(runOf(job(), 1, 540), { ...ctx, online: false })).toMatch(/offline/);
    expect(why({ kind: 'google', writable: false })).toMatch(/read-only/);
    expect(rules(runOf(job(), 1, 540), ctx).resize).toBe(false);
  });
  test('bookings warn the guest is told; nothing moves into the past', () => {
    const b = M.bookingItem({ id: 'b1', name: 'Sam', status: 'confirmed', startsAt: ms(1, 600), endsAt: ms(1, 630) });
    const p = planMove(b, { day: today + 2, min: 600 }, ctx);
    expect(p.confirm.body).toMatch(/message/);
    expect(p.ops[0]).toEqual({ type: 'rpc', method: 'hub.scheduling.appointments.reschedule', params: { id: 'b1', startsAt: ms(2, 600) } });
    expect(planMove(b, { day: today - 1, min: 600 }, ctx).error).toMatch(/passed/);
  });
  test('posts, reminders, tasks and one-time jobs use their own call', () => {
    const post = M.postItems({ posts: [{ entryId: 'e', itemId: 'v', accountId: 'ig', platform: 'instagram', state: 'scheduled', at: ms(1, 600) }] })[0];
    expect(planMove(post, { day: today + 1, min: 720 }, ctx).ops[0]).toEqual({ type: 'rpc', method: 'content-studio.posting.schedule', params: { itemIds: ['v'], accountIds: ['ig'], postAt: ms(1, 720) } });
    const task = M.taskItem({ id: 't', title: 'Ship', dueDate: T.ymd(today), status: 'todo' });
    expect(planMove(task, dropOnDay(task, today + 2, BKK), ctx).ops[0].params).toEqual({ id: 't', patch: { dueDate: T.ymd(today + 2) } });
    const once = job({ bucket: 'once', cadence: { kind: 'at', atMs: ms(1, 600) } });
    const p = planMove(runOf(once, 1, 600), { day: today + 2, min: 615 }, ctx);
    expect(p.confirm).toBeUndefined();
    expect(p.ops[0].params.patch.schedule).toEqual({ kind: 'at', atMs: ms(2, 615) });
    const rem = job({ source: 'reminder', id: 'reminder:a', cadence: { kind: 'at', atMs: ms(1, 600) }, alert: { eventId: 'ev', eventTitle: 'Water', channel: 'telegram', message: 'Water', fireAtMs: ms(1, 600) } });
    expect(planMove(runOf(rem, 1, 600), { day: today + 1, min: 660 }, ctx).ops[0].params.fireAtMs).toBe(ms(1, 660));
  });
  test('an every-N-days job moves its anchor to a time in the past, with the same rhythm', () => {
    const e = job({ cadence: { kind: 'every', everyMs: 2 * T.DAY }, nextRunAtMs: ms(1, 600), bucket: 'custom' });
    const s = planMove(runOf(e, 1, 600), { day: today + 1, min: 720 }, ctx).ops[0].params.patch.schedule;
    expect(s.anchorMs).toBeLessThanOrEqual(now);
    expect((ms(1, 720) - s.anchorMs) % (2 * T.DAY)).toBe(0);
  });
});

describe('names and kinds', () => {
  test('ids read as words, written names stay as they are', () => {
    expect(M.entryTitle({ name: 'agency-sop:lead-follow-up:4b099631-4045-ai-coder' })).toBe('Lead follow up');
    expect(M.entryScope({ name: 'agency-sop:lead-follow-up:default-ai-coder' })).toBe('default-ai-coder');
    expect(M.entryScope({ name: 'Call: Dana: now' })).toBe('');
    expect(M.entryTitle({ name: 'oversight-drift-digest' })).toBe('Oversight drift digest');
    expect(M.entryTitle({ name: 'Morning brief' })).toBe('Morning brief');
    expect(M.entryTitle({ name: 'flypic.ai → instagram' })).toBe('flypic.ai → instagram');
    expect(M.entryTitle({ name: 'Reminder: Call the bank' })).toBe('Call the bank');
    expect(M.entryTitle({})).toBe('Untitled');
  });
  test('a prompt that runs in the main chat is a job; a nudge is a reminder', () => {
    const j = (name, text) => ({ name, payload: { kind: 'systemEvent', text } });
    expect(M.isReminderJob(j('Stretch', 'Stretch'))).toBe(true);
    expect(M.isReminderJob(j('drift-digest', 'Read the logs and report.'))).toBe(false);
    expect(M.isReminderJob({ name: 'x', payload: { kind: 'agentTurn', message: 'x' } })).toBe(false);
    const e = job({ name: 'drift-digest', reminder: false, job: { ...j('drift-digest', 'Read the logs and report.'), schedule: { kind: 'cron', expr: '0 9 * * *' }, enabled: true, wakeMode: 'now' } });
    expect(M.entrySrc(e)).toBe('job');
    const f = formOf(runOf(e, 1, 540), { tz: BKK, ownerTz: BKK, now });
    expect(f).toMatchObject({ type: 'prompt', title: 'drift-digest', message: 'Read the logs and report.' });
    // Opening and saving without a change must send nothing, and never turn it into an agent job.
    f.message = 'Read the logs.';
    const s = saveOps(f, { tz: BKK, ownerTz: BKK, now });
    expect(s.ops[0].params.patch).toEqual({ payload: { kind: 'systemEvent', text: 'Read the logs.' } });
  });
});
