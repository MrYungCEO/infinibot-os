/**
 * Calendar core: time/DST, recurrence (checked against the gateway's own cron engine), snapping, layout.
 * croner 9 skips the 1st when it is a Sunday and a weekday is set too ("0 6 1 * 1"); that engine quirk is not copied.
 */
import path from 'path';
import * as T from '../screens/schedule/time';
import * as R from '../screens/schedule/recur';
import * as L from '../screens/schedule/layout';

let Cron = null;
try {
  // The engine the gateway fires jobs on. Only in the root install, so this block skips without it.
  ({ Cron } = require(path.join(__dirname, '../../../node_modules/croner/dist/croner.cjs')));
} catch { /* not installed */ }

const NY = 'America/New_York';
const iso = (ms) => new Date(ms).toISOString();
const at = (y, m, d) => T.dayNum(y, m, d);

describe('time', () => {
  test('day numbers, weeks and months round-trip', () => {
    const n = at(2026, 12, 19);
    expect(T.civil(n)).toEqual({ y: 2026, m: 12, d: 19, dow: 6 });
    expect(T.parseDay(T.ymd(n))).toBe(n);
    expect(T.ymd(T.weekStart(n, 1))).toBe('2026-12-14');
    expect(T.ymd(T.weekStart(n, 0))).toBe('2026-12-13');
    for (const ws of [0, 1]) for (let k = n - 40; k < n + 40; k++) expect(T.weekFromIdx(T.weekIdx(k, ws), ws)).toBe(T.weekStart(k, ws));
    const mi = T.monthIdx(n);
    expect(T.ymd(T.monthStart(mi))).toBe('2026-12-01');
    expect(T.monthLen(T.monthIdx(at(2028, 2, 5)))).toBe(29);
    expect(T.monthRows(T.monthIdx(at(2026, 2, 1)), 0)).toBe(4);
    expect(T.monthRows(T.monthIdx(at(2026, 8, 1)), 1)).toBe(6);
  });
  test('wall clock and instants agree in zones with and without DST', () => {
    for (const tz of ['Asia/Bangkok', NY, 'Europe/London', 'Australia/Lord_Howe', 'Asia/Kathmandu']) {
      for (let n = at(2026, 1, 1); n < at(2027, 1, 1); n += 3) for (const m of [0, 5 * 60, 12 * 60 + 15, 1439]) expect(T.partsAt(T.wallToMs(n, m, tz), tz)).toEqual({ day: n, min: m });
    }
  });
  test('spring forward: 2:30 becomes 3:30 and the day is 23 hours', () => {
    const d = at(2026, 3, 8);
    expect(iso(T.wallToMs(d, 150, NY))).toBe('2026-03-08T07:30:00.000Z');
    expect(T.partsAt(T.wallToMs(d, 150, NY), NY)).toEqual({ day: d, min: 210 });
    expect(T.clockChange(d, NY)).toEqual({ minutes: 60, forward: true });
  });
  test('fall back: 1:30 is the first of the two and the day is 25 hours', () => {
    const d = at(2026, 11, 1);
    expect(iso(T.wallToMs(d, 90, NY))).toBe('2026-11-01T05:30:00.000Z');
    expect(T.clockChange(d, NY)).toEqual({ minutes: 60, forward: false });
    expect(T.partsAt(Date.parse('2026-11-01T06:30:00Z'), NY)).toEqual({ day: d, min: 90 });
    expect(T.clockChange(d, 'Asia/Bangkok')).toBeNull();
  });
  test('labels', () => {
    expect(T.tzLabel(NY, Date.parse('2026-07-01T00:00:00Z'))).toBe('New York GMT-4');
    expect(T.tzShort('Asia/Kathmandu')).toBe('GMT+5:45');
    expect(T.fmtRange(540, 630)).toBe('9 – 10:30 AM');
    expect(T.fmtRange(660, 780)).toBe('11 AM – 1 PM');
    expect(T.fmtRange(660, 780, true)).toBe('11:00 – 13:00');
    expect(T.validTz('Mars/Base')).toBe(false);
  });
  test('snaps to 15 minutes', () => {
    expect([0, 7, 8, 22, 23, 52, 53, 1437].map((m) => T.snapMin(m))).toEqual([0, 0, 15, 15, 30, 45, 60, 1440]);
  });
});

describe('recurrence', () => {
  const run = (expr, tz, from, to) => R.occurrences({ enabled: true, cadence: { kind: 'cron', expr, tz } }, from, to, {});
  test('reads every common cron form and refuses what it does not know', () => {
    expect(R.parseCron('0 9 * * MON-FRI').dow).toEqual(new Set([1, 2, 3, 4, 5]));
    expect(R.parseCron('*/20 8-10/2 1,15 jan *').minute).toEqual([0, 20, 40]);
    expect(R.parseCron('0 0 L * *').last).toBe(true);
    for (const bad of ['', '* * *', '61 * * * *', '0 9 * * 1#2', '0 9 1W * *', '5-1 * * * *']) expect(R.parseCron(bad)).toBeNull();
  });
  const compare = Cron ? test : test.skip;
  compare('matches the gateway cron engine, including both clock changes', () => {
    const exprs = ['0 9 * * *', '30 2 * * *', '30 1 * * *', '15 8 * * 1-5', '0 7 * * 0', '0 18 1 * *', '0 6 15 * 1', '0 12 L * *', '45 23 31 * *', '0 */6 * * *', '0 0 29 2 *', '10 4 * 3,11 2,4'];
    for (const tz of ['Asia/Bangkok', NY, 'Europe/London']) {
      for (const expr of exprs) {
        const from = Date.parse('2026-02-20T00:00:00Z');
        const to = Date.parse('2026-11-20T00:00:00Z');
        const want = [];
        const c = new Cron(expr, { timezone: tz });
        for (let t = c.nextRun(new Date(from - 1000)); t && t.getTime() < to; t = c.nextRun(t)) want.push(t.getTime());
        expect({ expr, tz, got: run(expr, tz, from, to).map(iso) }).toEqual({ expr, tz, got: want.map(iso) });
      }
    }
  });
  test('intervals keep their rhythm in both directions from the next run', () => {
    const next = Date.parse('2026-12-20T10:00:00Z');
    const e = { enabled: true, cadence: { kind: 'every', everyMs: 6 * 3600000 }, nextRunAtMs: next };
    expect(R.occurrences(e, next - T.DAY, next + T.DAY).map((t) => (t - next) / 3600000)).toEqual([-24, -18, -12, -6, 0, 6, 12, 18]);
    expect(R.occurrences(e, next - T.DAY, next + T.DAY, { since: next - 7 * 3600000 })).toHaveLength(5);
  });
  test('paused jobs have no planned runs; unknown rules use the gateway list', () => {
    expect(R.occurrences({ enabled: false, cadence: { kind: 'cron', expr: '0 9 * * *' } }, 0, T.DAY * 9)).toEqual([]);
    const now = Date.now();
    expect(R.occurrences({ enabled: true, cadence: { kind: 'event' }, nextRunAtMs: now + 5, upcoming: [now + 5, now + 9] }, now, now + 100, { now })).toEqual([now + 5, now + 9]);
  });
  test('shifting a cron changes only what the drag changed', () => {
    const sat = at(2026, 12, 19);
    expect(R.shiftCron('0 9 * * *', sat, sat, 615)).toEqual({ expr: '15 10 * * *' });
    expect(R.shiftCron('0 9 * * *', sat, sat + 1, 615)).toEqual({ error: 'daily' });
    expect(R.shiftCron('0 9 * * 6', sat, sat + 1, 540)).toEqual({ expr: '0 9 * * 0' });
    expect(R.shiftCron('0 9 * * 1,6', sat, sat - 1, 540)).toEqual({ expr: '0 9 * * 1,5' });
    expect(R.shiftCron('0 9 * * 1-5', sat - 1, sat, 540)).toEqual({ error: 'weekdays' });
    expect(R.shiftCron('0 9 19 * *', sat, sat + 2, 540)).toEqual({ expr: '0 9 21 * *' });
    expect(R.shiftCron('0 9 19 * *', sat, sat + 12, 540)).toEqual({ error: 'monthday' });
    expect(R.shiftCron('0 9,18 * * *', sat, sat, 600)).toEqual({ error: 'times' });
  });
  test('the editor form keeps every cadence it opens', () => {
    const o = { tz: NY, day: at(2026, 12, 19), min: 540 };
    for (const expr of ['0 9 * * *', '30 8 * * 1-5', '0 7 * * 2,4', '0 6 15 * *', '*/5 9-17 * * 1-5', '0 9 1 1 *']) {
      const f = R.formFrom({ kind: 'cron', expr, tz: 'UTC' }, o);
      expect(R.cadenceFrom(f, o).cadence).toEqual({ kind: 'cron', expr, tz: 'UTC' });
    }
    expect(R.cadenceFrom(R.formFrom({ kind: 'cron', expr: '0 9 * * *' }, o), o).cadence).toEqual({ kind: 'cron', expr: '0 9 * * *' });
    expect(R.cadenceFrom({ ...R.formFrom(null, o), day: 0 }, o).error).toMatch(/passed/);
  });
});

describe('layout', () => {
  const ev = (key, a, b, rank = 0) => ({ key, a, b, rank });
  const overlap = (p, q) => p.a < q.b && q.a < p.b;
  test('overlapping events sit side by side, later ones reuse free columns', () => {
    const b = L.layoutDay([ev('a', 60, 180), ev('b', 90, 120), ev('c', 120, 180), ev('d', 300, 360)]);
    const by = Object.fromEntries(b.map((x) => [x.item.key, [x.col, x.cols]]));
    expect(by).toEqual({ a: [0, 2], b: [1, 2], c: [1, 2], d: [0, 1] });
  });
  test('never draws two boxes on top of each other, and never loses an item', () => {
    let seed = 7;
    const rnd = (n) => (seed = (seed * 16807) % 2147483647) % n;
    for (let round = 0; round < 200; round++) {
      const items = Array.from({ length: 1 + rnd(24) }, (_, i) => { const a = rnd(1439); return ev(`k${i}`, a, Math.min(1440, a + rnd(200)), rnd(4)); });
      const maxCols = 2 + rnd(3);
      const boxes = L.layoutDay(items, { maxCols });
      expect(boxes.flatMap((b) => (b.cluster ? b.cluster : [b.item])).map((i) => i.key).sort()).toEqual(items.map((i) => i.key).sort());
      for (const p of boxes) {
        expect(p.cols).toBeLessThanOrEqual(maxCols);
        expect(p.b).toBeLessThanOrEqual(1440);
        for (const q of boxes) if (p !== q && overlap(p, q)) expect(p.col / p.cols >= (q.col + 1) / q.cols - 1e-9 || q.col / q.cols >= (p.col + 1) / p.cols - 1e-9).toBe(true);
      }
    }
  });
  test('a pile of jobs folds, the meeting keeps its column', () => {
    const jobs = Array.from({ length: 9 }, (_, i) => ev(`j${i}`, 540, 540, 3));
    const b = L.layoutDay([...jobs, ev('meet', 540, 600)], { maxCols: 2 });
    expect(b.find((x) => x.item?.key === 'meet').col).toBe(0);
    expect(b.find((x) => x.cluster).cluster).toHaveLength(9);
  });
  test('multi-day bars take separate lanes and clip at the week edge', () => {
    const lanes = L.layoutLanes([{ key: 'a', d0: 8, d1: 12 }, { key: 'b', d0: 11, d1: 11 }, { key: 'c', d0: 13, d1: 30 }], 10, 7);
    expect(lanes.map((l) => [l.item.key, l.a, l.b, l.lane, l.before, l.after])).toEqual([['a', 0, 2, 0, true, false], ['c', 3, 6, 0, false, true], ['b', 1, 1, 1, false, false]].sort((x, y) => (x[0] === 'b') - (y[0] === 'b') || 0).sort((x, y) => 'abc'.indexOf(x[0]) - 'abc'.indexOf(y[0])));
  });
  test('month rows count what they could not show', () => {
    const days = Array.from({ length: 7 }, (_, i) => ({ chips: i === 2 ? [1, 2, 3, 4, 5].map((k) => ({ key: `c${k}` })) : [] }));
    const { placed, more } = L.layoutMonthRow([{ item: { key: 'bar' }, a: 1, b: 3, lane: 0 }], days, 3);
    expect(placed.filter((p) => p.a === 2 || p.b >= 2)).toHaveLength(2);
    expect(more[2]).toBe(4);
    expect(more[1]).toBe(0);
  });
  test('taps pick the nearest box within a finger', () => {
    const boxes = [{ id: 1, x: 0, y: 0, w: 50, h: 12 }, { id: 2, x: 0, y: 30, w: 50, h: 12 }];
    expect(L.hitBox(boxes, 10, 18).id).toBe(1);
    expect(L.hitBox(boxes, 10, 26).id).toBe(2);
    expect(L.hitBox(boxes, 10, 80)).toBeNull();
  });
});
