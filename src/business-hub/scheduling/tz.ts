/**
 * Timezone helpers for the scheduler. Everything is stored as UTC epoch ms;
 * availability rules are wall-clock times in the host's IANA zone. These
 * helpers convert both ways with the platform's tz database, so DST gaps and
 * overlaps resolve the same way the host's own calendar app would show them.
 */

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== "string") return false;
  try {
    fmt(tz).format(0);
    return true;
  } catch {
    return false;
  }
}

export function assertTimeZone(tz: string): string {
  if (!isValidTimeZone(tz)) throw new Error(`invalid timezone: ${tz}`);
  return tz;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
  /** "YYYY-MM-DD" in the zone. */
  date: string;
  /** Minutes since local midnight. */
  minutes: number;
};

export function zonedParts(ms: number, tz: string): ZonedParts {
  const parts: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(new Date(ms))) parts[p.type] = p.value;
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  const second = Number(parts.second);
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday: WEEKDAYS[parts.weekday] ?? 0,
    date: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    minutes: hour * 60 + minute,
  };
}

/** Offset of `tz` from UTC at instant `ms`, in minutes (e.g. +420 for Bangkok). */
export function tzOffsetMinutes(ms: number, tz: string): number {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - (ms - (ms % 1000))) / 60_000);
}

/**
 * UTC instant of wall-clock `date` + `minutes` in `tz`.
 *
 * Returns null when that wall time does not exist (spring-forward gap), so
 * callers never offer a slot that cannot happen. In a fall-back overlap the
 * earlier instant is returned — the first occurrence, as calendar apps do.
 */
export function wallTimeToUtc(date: string, minutes: number, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`invalid date: ${date}`);
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, minutes);
  // Two passes converge for every real zone; take the earliest valid candidate.
  const candidates = new Set<number>();
  for (const probe of [guess - 36e5 * 14, guess, guess + 36e5 * 14]) {
    const off = tzOffsetMinutes(probe, tz);
    candidates.add(guess - off * 60_000);
  }
  const valid = [...candidates]
    .filter((ms) => {
      const p = zonedParts(ms, tz);
      return p.date === date && p.minutes === minutes;
    })
    .sort((a, b) => a - b);
  return valid[0] ?? null;
}

/** Add `n` calendar days to a "YYYY-MM-DD" date. */
export function addDays(date: string, n: number): string {
  const [y, mo, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return t.toISOString().slice(0, 10);
}

/** Weekday (0 = Sunday) of a "YYYY-MM-DD" date (calendar arithmetic, zone-free). */
export function weekdayOf(date: string): number {
  const [y, mo, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/** "HH:MM" → minutes since midnight (24:00 allowed for end-of-day). */
export function hm(value: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
  if (!m) throw new Error(`invalid time: ${value}`);
  const v = Number(m[1]) * 60 + Number(m[2]);
  if (v < 0 || v > 24 * 60 || Number(m[2]) > 59) throw new Error(`invalid time: ${value}`);
  return v;
}

export function formatInZone(
  ms: number,
  tz: string,
  opts: Intl.DateTimeFormatOptions = { dateStyle: "full", timeStyle: "short" },
): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, ...opts }).format(new Date(ms));
}
