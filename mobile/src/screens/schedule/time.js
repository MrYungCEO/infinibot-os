/**
 * Calendar time math (pure). Every grid position is a civil day number (days
 * since 1970-01-01, no timezone) plus wall-clock minutes, so a 23 or 25 hour
 * day never shifts a column. Instants are epoch ms; the only place the two meet
 * is wallToMs / partsAt, both driven by the display timezone.
 */
export const DAY = 86400000;
export const MIN = 60000;
export const SNAP = 15;

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const mon3 = (m) => MONTHS[m - 1].slice(0, 3);
export const dow3 = (d) => DOW[d].slice(0, 3);

export const dayNum = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY);
/** Civil day number → { y, m: 1-12, d, dow: 0-6 }. */
export function civil(n) {
  const t = new Date(n * DAY);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay() };
}
const p2 = (n) => String(n).padStart(2, '0');
export function ymd(n) {
  const c = civil(n);
  return `${c.y}-${p2(c.m)}-${p2(c.d)}`;
}
/** 'YYYY-MM-DD…' → day number, or null. */
export function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  return m ? dayNum(+m[1], +m[2], +m[3]) : null;
}
export const hm = (min) => `${p2(Math.floor(min / 60))}:${p2(min % 60)}`;
export function parseHm(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null;
}

export const monthIdx = (n) => { const c = civil(n); return c.y * 12 + c.m - 1; };
export const monthStart = (idx) => dayNum(Math.floor(idx / 12), (idx % 12) + 1, 1);
export const monthLen = (idx) => monthStart(idx + 1) - monthStart(idx);
/** First day of the week holding n. */
export const weekStart = (n, ws = 1) => n - ((civil(n).dow - ws + 7) % 7);
/** Sequential week number (pager index) and back. */
export const weekIdx = (n, ws = 1) => Math.floor((weekStart(n, ws) + 4 - ws) / 7);
export const weekFromIdx = (i, ws = 1) => i * 7 - 4 + ws;
/** The six Monday (or Sunday) rows a month is drawn on. */
export const monthGridStart = (idx, ws = 1) => weekStart(monthStart(idx), ws);
export const monthRows = (idx, ws = 1) => Math.ceil((monthStart(idx) + monthLen(idx) - monthGridStart(idx, ws)) / 7);

// ── Timezones ────────────────────────────────────────────────────
export function deviceTz() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
const fmts = new Map();
function rawOffset(ms, tz) {
  let f = fmts.get(tz);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      f = null;
    }
    fmts.set(tz, f);
  }
  if (!f) return 0;
  // Read digits rather than formatToParts: every engine has format().
  const [mo, d, y, h, mi, s] = f.format(ms).match(/\d+/g).map(Number);
  return Date.UTC(y, mo - 1, d, h % 24, mi, s) - Math.floor(ms / 1000) * 1000;
}
export function validTz(tz) {
  if (!tz) return false;
  rawOffset(0, tz);
  return fmts.get(tz) !== null;
}
const cache = new Map();
/** UTC offset in ms at an instant. One Intl call per zone and UTC day. */
export function offsetAt(ms, tz) {
  const n = Math.floor(ms / DAY);
  let byDay = cache.get(tz);
  if (!byDay) cache.set(tz, (byDay = new Map()));
  let e = byDay.get(n);
  if (!e) {
    const a = rawOffset(n * DAY, tz);
    const b = rawOffset((n + 1) * DAY, tz);
    let at = Infinity;
    if (a !== b) {
      let lo = n * DAY;
      let hi = lo + DAY;
      while (hi - lo > MIN) {
        const mid = lo + Math.floor((hi - lo) / 2 / MIN) * MIN;
        if (rawOffset(mid, tz) === a) lo = mid;
        else hi = mid;
      }
      at = hi;
    }
    if (byDay.size > 4000) byDay.clear();
    byDay.set(n, (e = { a, b, at }));
  }
  return ms < e.at ? e.a : e.b;
}
/** Instant → { day, min } on the wall clock of tz. */
export function partsAt(ms, tz) {
  const l = ms + offsetAt(ms, tz);
  const day = Math.floor(l / DAY);
  return { day, min: Math.floor((l - day * DAY) / MIN) };
}
/**
 * Wall clock → instant. A time skipped by a clock change moves forward by the
 * gap. For a time that happens twice, the offset in force at that UTC moment
 * wins (first in America, second in Europe). Both match the gateway's cron engine.
 */
export function wallToMs(day, min, tz) {
  const l = day * DAY + min * MIN;
  const o = offsetAt(l, tz);
  if (offsetAt(l - o, tz) === o) return l - o;
  const a = offsetAt(l - DAY, tz);
  const b = offsetAt(l + DAY, tz);
  if (offsetAt(l - a, tz) === a) return l - a;
  if (offsetAt(l - b, tz) === b) return l - b;
  return l - a;
}
/** Hours in a civil day that are not 24 → the clock change, for the day header. */
export function clockChange(day, tz) {
  const d = wallToMs(day + 1, 0, tz) - wallToMs(day, 0, tz) - DAY;
  return d ? { minutes: Math.abs(d) / MIN, forward: d < 0 } : null;
}
export function tzShort(tz, ms = Date.now()) {
  const o = offsetAt(ms, tz) / MIN;
  const a = Math.abs(o);
  return `GMT${o < 0 ? '-' : '+'}${Math.floor(a / 60)}${a % 60 ? `:${p2(a % 60)}` : ''}`;
}
export const tzCity = (tz) => String(tz || 'UTC').split('/').pop().replace(/_/g, ' ');
export const tzLabel = (tz, ms) => `${tzCity(tz)} ${tzShort(tz, ms)}`;

// ── Snapping ─────────────────────────────────────────────────────
export const snapMin = (m, step = SNAP) => Math.round(m / step) * step;
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ── Labels ───────────────────────────────────────────────────────
export function fmtMin(min, h24 = false) {
  const m = ((min % 1440) + 1440) % 1440;
  if (h24) return hm(m);
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}${m % 60 ? `:${p2(m % 60)}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}
export const fmtMs = (ms, tz, h24) => fmtMin(partsAt(ms, tz).min, h24);
export function fmtRange(a, b, h24) {
  const s = fmtMin(a, h24);
  const e = fmtMin(b, h24);
  return !h24 && s.slice(-2) === e.slice(-2) ? `${s.slice(0, -3)} – ${e}` : `${s} – ${e}`;
}
export function fmtDay(n, { long = false, year = false, today } = {}) {
  const c = civil(n);
  if (today !== undefined && Math.abs(n - today) <= 1) return ['Yesterday', 'Today', 'Tomorrow'][n - today + 1];
  return `${long ? DOW[c.dow] : dow3(c.dow)} ${c.d} ${long ? MONTHS[c.m - 1] : mon3(c.m)}${year ? ` ${c.y}` : ''}`;
}
export function fmtDur(ms) {
  const m = Math.round(ms / MIN);
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
  const d = Math.round(m / 1440);
  return `${d} day${d === 1 ? '' : 's'}`;
}
export function relTime(ms, now = Date.now()) {
  const a = Math.abs(ms - now);
  const u = a < MIN ? 'under a minute' : a < 3600000 ? `${Math.round(a / MIN)} min` : a < DAY ? `${Math.round(a / 3600000)} h` : `${Math.round(a / DAY)} d`;
  return ms >= now ? `in ${u}` : `${u} ago`;
}
