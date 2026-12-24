/**
 * ChatGPT-style date buckets for chat lists: Today, Yesterday, Previous 7
 * days, Previous 30 days, then one bucket per calendar month ("October 2026"),
 * and "Earlier" for rows without a usable timestamp.
 *
 * Pure + DOM-free. Calendar days are computed in an explicit IANA time zone
 * (default: the runtime's), and day distances are taken between calendar
 * dates rather than by subtracting 24 h, so DST shifts never move a row into
 * the wrong bucket.
 */

export type DateBucketId = "today" | "yesterday" | "prev7" | "prev30" | `month:${string}` | "earlier";

export type DateBucket<T> = {
  id: DateBucketId;
  label: string;
  rows: T[];
};

export type DateBucketOptions = {
  /** Reference "now" (ms or Date). Default: Date.now(). */
  now?: number | Date;
  /** IANA zone used to decide calendar days. Default: runtime zone. */
  timeZone?: string;
  /** Locale for month labels. Default: "en-US". */
  locale?: string;
};

type Ymd = { y: number; m: number; d: number };

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function ymdFormatter(timeZone: string | undefined): Intl.DateTimeFormat {
  const k = timeZone ?? "";
  let f = fmtCache.get(k);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
    fmtCache.set(k, f);
  }
  return f;
}

/** Calendar date of `ts` in `timeZone`. */
export function calendarDay(ts: number, timeZone?: string): Ymd {
  const parts = ymdFormatter(timeZone).formatToParts(new Date(ts));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day") };
}

function dayNumber(c: Ymd): number {
  return Math.round(Date.UTC(c.y, c.m - 1, c.d) / 86_400_000);
}

/** A usable epoch-ms timestamp, or null (missing, NaN, ≤0, absurd). */
export function validTs(ts: unknown): number | null {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return null;
  // Seconds instead of ms (anything before 2001 in ms is almost surely seconds).
  const ms = ts < 1e12 ? ts * 1000 : ts;
  return ms > 8.64e15 ? null : ms;
}

function monthLabel(c: Ymd, locale: string): string {
  // Noon UTC of the 15th never crosses a month boundary in any zone.
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(Date.UTC(c.y, c.m - 1, 15, 12)),
  );
}

/** Bucket id + label for one timestamp. */
export function dateBucketFor(
  ts: unknown,
  opts: DateBucketOptions = {},
): { id: DateBucketId; label: string; order: number } {
  const t = validTs(ts);
  if (t == null) return { id: "earlier", label: "Earlier", order: -Infinity };
  const nowMs = opts.now == null ? Date.now() : typeof opts.now === "number" ? opts.now : opts.now.getTime();
  const today = calendarDay(nowMs, opts.timeZone);
  const day = calendarDay(t, opts.timeZone);
  const diff = dayNumber(today) - dayNumber(day);
  // Future (clock skew) counts as today.
  if (diff <= 0) return { id: "today", label: "Today", order: 4e9 };
  if (diff === 1) return { id: "yesterday", label: "Yesterday", order: 3e9 };
  if (diff <= 7) return { id: "prev7", label: "Previous 7 days", order: 2e9 };
  if (diff <= 30) return { id: "prev30", label: "Previous 30 days", order: 1e9 };
  const mm = String(day.m).padStart(2, "0");
  return { id: `month:${day.y}-${mm}`, label: monthLabel(day, opts.locale ?? "en-US"), order: day.y * 12 + day.m };
}

/**
 * Group rows into ordered date buckets (newest bucket first, rows newest
 * first inside each bucket; missing timestamps last, in "Earlier").
 */
export function bucketByDate<T>(
  rows: readonly T[],
  getTs: (row: T) => unknown,
  opts: DateBucketOptions = {},
): DateBucket<T>[] {
  const map = new Map<string, DateBucket<T> & { order: number }>();
  for (const row of rows) {
    const b = dateBucketFor(getTs(row), opts);
    let entry = map.get(b.id);
    if (!entry) {
      entry = { id: b.id, label: b.label, rows: [], order: b.order };
      map.set(b.id, entry);
    }
    entry.rows.push(row);
  }
  const out = [...map.values()].sort((a, b) => b.order - a.order);
  for (const b of out) {
    b.rows.sort((x, y) => (validTs(getTs(y)) ?? 0) - (validTs(getTs(x)) ?? 0));
  }
  return out.map(({ id, label, rows: r }) => ({ id, label, rows: r }));
}
