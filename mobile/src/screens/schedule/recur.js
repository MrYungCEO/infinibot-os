/**
 * Recurrence (pure): a schedule's cadence → the instants it runs on a range of
 * civil days. Cron rules follow croner, the engine the gateway fires on: day of
 * month OR weekday when both are set, skipped times move forward, repeated
 * times run once. Anything this parser does not know returns null and the
 * caller falls back to the run times the gateway listed.
 */
import { DAY, MIN, civil, monthIdx, monthLen, monthStart, partsAt, wallToMs } from './time';

const NAMES = {
  mon: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'],
  dow: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
};

function field(src, lo, hi, names, base = 0) {
  const out = new Set();
  const num = (s) => {
    if (/^\d+$/.test(s)) return Number(s);
    const i = names ? names.indexOf(s.toLowerCase().slice(0, 3)) : -1;
    return i < 0 ? NaN : i + base;
  };
  for (const part of String(src).split(',')) {
    const m = /^([^/]+)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    let a = lo;
    let b = hi;
    if (m[1] !== '*' && m[1] !== '?') {
      const r = m[1].split('-');
      if (r.length > 2) return null;
      a = num(r[0]);
      b = r.length === 2 ? num(r[1]) : m[2] ? hi : a;
    }
    if (!(a >= lo && b <= hi && a <= b && step > 0)) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return [...out].sort((x, y) => x - y);
}

const parsed = new Map();
export function parseCron(expr) {
  const key = String(expr || '').trim();
  if (parsed.has(key)) return parsed.get(key);
  const f = key.split(/\s+/);
  let c = null;
  if (f.length === 5) {
    const last = f[2].toUpperCase() === 'L';
    const minute = field(f[0], 0, 59);
    const hour = field(f[1], 0, 23);
    const dom = last ? [] : field(f[2], 1, 31);
    const month = field(f[3], 1, 12, NAMES.mon, 1);
    const dow = field(f[4], 0, 7, NAMES.dow);
    if (minute && hour && dom && month && dow) {
      const any = (s) => s === '*' || s === '?';
      c = { minute, hour, dom: new Set(dom), last, month: new Set(month), dow: new Set(dow.map((d) => d % 7)), anyDom: any(f[2]), anyDow: any(f[4]) };
    }
  }
  parsed.set(key, c);
  return c;
}

export function cronOnDay(c, n) {
  const d = civil(n);
  if (!c.month.has(d.m)) return false;
  const dom = c.last ? d.d === monthLen(monthIdx(n)) : c.dom.has(d.d);
  const dow = c.dow.has(d.dow);
  if (c.anyDom && c.anyDow) return true;
  if (c.anyDom) return dow;
  if (c.anyDow) return dom;
  return dom || dow;
}

/** Runs per day at which a schedule stops being separate blocks. */
export const FREQUENT = 4;

export function runsPerDay(cadence) {
  if (cadence?.kind === 'every') return DAY / Math.max(MIN, cadence.everyMs || DAY);
  if (cadence?.kind !== 'cron') return 0;
  const c = parseCron(cadence.expr);
  return c ? c.minute.length * c.hour.length : 0;
}

/**
 * Instants in [fromMs, toMs). `entry` is a schedules.list row; `since` drops
 * runs planned before the job existed.
 */
export function occurrences(entry, fromMs, toMs, { ownerTz = 'UTC', since = 0, now = Date.now() } = {}) {
  const lo = Math.max(fromMs, since || 0);
  const keep = (t) => t >= lo && t < toMs;
  const c = entry.cadence || {};
  if (c.kind === 'at') return keep(c.atMs) ? [c.atMs] : [];
  if (!entry.enabled) return [];
  if (c.kind === 'every') {
    const every = Math.max(MIN, c.everyMs || 0);
    const anchor = entry.nextRunAtMs || c.anchorMs;
    if (!anchor) return [];
    const out = [];
    for (let t = anchor + Math.ceil((lo - anchor) / every) * every; t < toMs; t += every) out.push(t);
    return out;
  }
  const cron = c.kind === 'cron' ? parseCron(c.expr) : null;
  if (!cron) {
    const t = new Set([entry.nextRunAtMs, ...(entry.upcoming || [])].filter(Boolean));
    return [...t].filter((x) => keep(x) && x >= now - DAY).sort((a, b) => a - b);
  }
  const tz = c.tz || entry.tz || ownerTz;
  const out = new Set();
  const end = partsAt(toMs, tz).day;
  for (let n = partsAt(lo, tz).day; n <= end; n++) {
    if (!cronOnDay(cron, n)) continue;
    for (const h of cron.hour) for (const m of cron.minute) {
      const t = wallToMs(n, h * 60 + m, tz);
      if (keep(t)) out.add(t);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/** A cron with one fixed time, and which days it runs: what a drag may change. */
export function cronShape(expr) {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5 || !/^\d+$/.test(f[0]) || !/^\d+$/.test(f[1])) return null;
  const shape = { min: Number(f[1]) * 60 + Number(f[0]), f };
  if (f[3] !== '*') return { ...shape, days: /^\d+$/.test(f[2]) && f[4] === '*' ? 'date' : 'other' };
  if (f[2] === '*' && f[4] === '*') return { ...shape, days: 'daily' };
  if (f[2] === '*') return { ...shape, days: /^[0-7]$/.test(f[4]) ? 'weekday' : 'weekdays' };
  return { ...shape, days: /^\d+$/.test(f[2]) && f[4] === '*' ? 'monthday' : 'other' };
}

/**
 * New expression after one run of `expr` moved to (day, min) in the job's own
 * timezone. `fromDay` is the day that run was on. Returns { expr } or { error }.
 */
export function shiftCron(expr, fromDay, day, min) {
  const s = cronShape(expr);
  if (!s) return { error: 'times' };
  const f = [...s.f];
  f[0] = String(min % 60);
  f[1] = String(Math.floor(min / 60));
  const delta = day - fromDay;
  if (delta) {
    if (s.days === 'weekday') f[4] = String((((Number(f[4]) + delta) % 7) + 7) % 7);
    else if (s.days === 'monthday' && civil(day).d <= 28) f[2] = String(civil(day).d);
    else if (s.days === 'date') { f[2] = String(civil(day).d); f[3] = String(civil(day).m); }
    else if (s.days === 'weekdays' && /^[0-7](,[0-7])+$/.test(f[4]) && Math.abs(delta) < 7) {
      const from = civil(fromDay).dow;
      f[4] = [...new Set(f[4].split(',').map((d) => (Number(d) % 7 === from ? civil(day).dow : Number(d) % 7)))].sort().join(',');
    } else return { error: s.days };
  }
  return { expr: f.join(' ') };
}

// ── Cadence form (same modes as the web schedule editor) ─────────
export const MODES = [
  ['once', 'Once'], ['daily', 'Every day'], ['weekdays', 'Weekdays'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['interval', 'Interval'], ['cron', 'Cron'],
];

export function formFrom(c, { tz, day, min }) {
  const base = { mode: 'once', day, min, days: [civil(day).dow], dom: civil(day).d, expr: `${min % 60} ${Math.floor(min / 60)} * * *`, tz, every: 60 };
  if (!c) return base;
  if (c.kind === 'every') return { ...base, mode: 'interval', every: Math.max(1, Math.round(c.everyMs / MIN)), anchorMs: c.anchorMs };
  if (c.kind === 'at') return { ...base, ...partsAt(c.atMs, tz) };
  const out = { ...base, mode: 'cron', expr: c.expr, tz: c.tz || tz, noTz: !c.tz };
  const s = cronShape(c.expr);
  if (!s || s.f[3] !== '*') return out;
  if (s.days === 'daily') return { ...out, mode: 'daily', min: s.min };
  if (s.f[2] === '*' && s.f[4] === '1-5') return { ...out, mode: 'weekdays', min: s.min, days: [1, 2, 3, 4, 5] };
  if (s.f[2] === '*' && /^[0-7](,[0-7])*$/.test(s.f[4])) return { ...out, mode: 'weekly', min: s.min, days: s.f[4].split(',').map((d) => d % 7) };
  if (s.days === 'monthday') return { ...out, mode: 'monthly', min: s.min, dom: Number(s.f[2]) };
  return out;
}

export function cadenceFrom(f, { tz, now = Date.now() }) {
  if (f.mode === 'once') {
    const atMs = wallToMs(f.day, f.min, tz);
    return atMs > now ? { cadence: { kind: 'at', atMs } } : { error: 'That time has passed. Pick a later one.' };
  }
  if (f.mode === 'interval') {
    if (!(f.every >= 1)) return { error: 'The interval must be at least 1 minute.' };
    return { cadence: { kind: 'every', everyMs: Math.round(f.every) * MIN, ...(f.anchorMs ? { anchorMs: f.anchorMs } : {}) } };
  }
  const t = `${f.min % 60} ${Math.floor(f.min / 60)}`;
  let expr = `${t} * * *`;
  if (f.mode === 'weekdays') expr = `${t} * * 1-5`;
  if (f.mode === 'weekly') {
    if (!f.days?.length) return { error: 'Pick at least one day.' };
    expr = `${t} * * ${[...new Set(f.days)].sort().join(',')}`;
  }
  if (f.mode === 'monthly') expr = `${t} ${f.dom} * *`;
  if (f.mode === 'cron') {
    expr = String(f.expr || '').trim();
    if (expr.split(/\s+/).length !== 5) return { error: 'Cron needs 5 parts: minute hour day month weekday.' };
  }
  // A job saved without a timezone keeps following the gateway's clock.
  return { cadence: { kind: 'cron', expr, ...(f.noTz ? {} : { tz: f.tz || tz }) } };
}
export const firstOfMonth = (idx) => monthStart(idx);
