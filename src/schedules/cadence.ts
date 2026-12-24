/**
 * Cadence helpers shared by every schedule surface (Schedule page, the
 * Recurring section, chat schedule cards, the schedule modal and the agent
 * tools): one human label ("Every Mon 9:00"), one bucket (daily / weekly /
 * monthly / hourly / custom / once) and the next few run times, all computed
 * with the same croner engine the cron service fires on (src/cron/schedule.ts).
 *
 * Pure apart from croner; safe to unit-test with a fixed `nowMs`.
 */

import { Cron } from "croner";

export type Cadence =
  | { kind: "cron"; expr: string; tz?: string }
  | { kind: "every"; everyMs: number; anchorMs?: number }
  | { kind: "at"; atMs: number }
  /** Not time-driven (webhook / manual / event trigger). */
  | { kind: "event"; label: string };

export type CadenceBucket = "hourly" | "daily" | "weekly" | "monthly" | "custom" | "once" | "event";

export const BUCKET_ORDER: CadenceBucket[] = [
  "daily",
  "weekly",
  "monthly",
  "hourly",
  "custom",
  "once",
  "event",
];

export const BUCKET_LABEL: Record<CadenceBucket, string> = {
  hourly: "Hourly & frequent",
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  custom: "Custom cron",
  once: "One-time",
  event: "On trigger",
};

const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY_MS = 24 * HOUR;

/** Owner timezone: config agents.defaults.userTimezone, else the host's. */
export function resolveOwnerTimezone(cfg?: {
  agents?: { defaults?: { userTimezone?: string } };
}): string {
  const configured = cfg?.agents?.defaults?.userTimezone?.trim();
  if (configured && isValidTimezone(configured)) return configured;
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] ?? s[v] ?? s[0]}`;
}

function clock(hour: number, minute: number): string {
  return `${hour}:${String(minute).padStart(2, "0")}`;
}

function isInt(v: string): boolean {
  return /^\d+$/.test(v);
}

/** Expand a cron day-of-week field ("1-5", "1,3,5", "MON") to sorted 0-6 numbers, or null. */
function parseDow(field: string): number[] | null {
  const names: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const out = new Set<number>();
  for (const part of field.toLowerCase().split(",")) {
    const range = /^(\w+)-(\w+)$/.exec(part);
    const toNum = (s: string) => (isInt(s) ? Number(s) % 7 : names[s.slice(0, 3)]);
    if (range) {
      const a = toNum(range[1]!);
      const b = toNum(range[2]!);
      if (a === undefined || b === undefined) return null;
      // "1-7" style ranges: 7 = Sunday.
      const end = range[2] === "7" ? 7 : b;
      for (let d = a; d <= end; d++) out.add(d % 7);
    } else {
      const n = toNum(part);
      if (n === undefined) return null;
      out.add(n);
    }
  }
  return [...out].sort((x, y) => x - y);
}

function describeDays(days: number[]): string {
  const key = days.join(",");
  if (key === "1,2,3,4,5") return "weekdays";
  if (key === "0,6") return "weekends";
  if (days.length === 1) return DAY[days[0]!]!;
  return days.map((d) => DAY[d]).join(", ");
}

/** Classify a schedule into one of the Recurring-section buckets. Pure. */
export function cadenceBucket(c: Cadence): CadenceBucket {
  if (c.kind === "event") return "event";
  if (c.kind === "at") return "once";
  if (c.kind === "every") {
    if (c.everyMs < DAY_MS) return "hourly";
    if (c.everyMs % (7 * DAY_MS) === 0 && c.everyMs <= 7 * DAY_MS) return "weekly";
    if (c.everyMs === DAY_MS) return "daily";
    return "custom";
  }
  const parts = c.expr.trim().split(/\s+/);
  if (parts.length !== 5) return "custom";
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  const fixedTime = isInt(min) && /^\d+(,\d+)*$/.test(hour);
  if (!fixedTime) {
    // "*/15 * * * *", "0 * * * *", "0 */2 * * *"
    if (dom === "*" && mon === "*" && dow === "*") return "hourly";
    return "custom";
  }
  if (mon !== "*") return "custom";
  if (dom === "*" && dow === "*") return "daily";
  if (dom === "*" && dow !== "*") {
    const days = parseDow(dow);
    if (!days) return "custom";
    // Weekdays every day of the week = daily; any subset = weekly.
    return days.length === 7 ? "daily" : "weekly";
  }
  if (dow === "*" && /^(\d+|L)(,\d+)*$/.test(dom)) return "monthly";
  return "custom";
}

/** Human label: "Daily at 9:00", "Every Mon 9:00", "Weekdays at 8:30", "1st of every month at 6:00". Pure. */
export function describeCadence(c: Cadence, opts?: { ownerTz?: string }): string {
  if (c.kind === "event") return c.label;
  if (c.kind === "at") {
    const tz = opts?.ownerTz;
    try {
      return `Once on ${new Date(c.atMs).toLocaleString("en-US", {
        ...(tz ? { timeZone: tz } : {}),
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })}`;
    } catch {
      return `Once at ${new Date(c.atMs).toISOString()}`;
    }
  }
  if (c.kind === "every") {
    const ms = c.everyMs;
    const unit = (n: number, one: string) => (n === 1 ? `Every ${one}` : `Every ${n} ${one}s`);
    if (ms % (7 * DAY_MS) === 0) return unit(ms / (7 * DAY_MS), "week");
    if (ms % DAY_MS === 0) return unit(ms / DAY_MS, "day");
    if (ms % HOUR === 0) return unit(ms / HOUR, "hour");
    if (ms % MIN === 0) return unit(ms / MIN, "minute");
    return unit(Math.max(1, Math.round(ms / 1000)), "second");
  }
  const tzSuffix = c.tz && opts?.ownerTz && c.tz !== opts.ownerTz ? ` (${c.tz})` : "";
  const parts = c.expr.trim().split(/\s+/);
  if (parts.length !== 5) return `Cron ${c.expr}${tzSuffix}`;
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  if (min === "*" && hour === "*" && dom === "*" && mon === "*" && dow === "*")
    return `Every minute${tzSuffix}`;
  const step = /^\*\/(\d+)$/.exec(min);
  if (step && hour === "*" && dom === "*" && mon === "*" && dow === "*")
    return `Every ${step[1]} minutes${tzSuffix}`;
  const hstep = /^\*\/(\d+)$/.exec(hour);
  if (isInt(min) && hstep && dom === "*" && mon === "*" && dow === "*")
    return `Every ${hstep[1]} hours at :${min.padStart(2, "0")}${tzSuffix}`;
  if (isInt(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*")
    return `Every hour at :${min.padStart(2, "0")}${tzSuffix}`;
  if (!isInt(min) || !/^\d+(,\d+)*$/.test(hour)) return `Cron ${c.expr}${tzSuffix}`;
  const times = hour
    .split(",")
    .map((h) => clock(Number(h), Number(min)))
    .join(" & ");
  if (mon === "*" && dom === "*" && dow === "*") return `Daily at ${times}${tzSuffix}`;
  if (mon === "*" && dom === "*") {
    const days = parseDow(dow);
    if (!days) return `Cron ${c.expr}${tzSuffix}`;
    if (days.length === 7) return `Daily at ${times}${tzSuffix}`;
    const label = describeDays(days);
    if (label === "weekdays" || label === "weekends")
      return `${label[0]!.toUpperCase()}${label.slice(1)} at ${times}${tzSuffix}`;
    return `Every ${label} ${times}${tzSuffix}`;
  }
  if (mon === "*" && dow === "*") {
    if (dom === "L") return `Last day of every month at ${times}${tzSuffix}`;
    if (/^\d+(,\d+)*$/.test(dom)) {
      const days = dom.split(",").map((d) => ordinal(Number(d)));
      return `${days.join(", ")} of every month at ${times}${tzSuffix}`;
    }
  }
  if (isInt(mon) && isInt(dom) && dow === "*")
    return `Every ${MONTH[Number(mon) - 1] ?? mon} ${Number(dom)} at ${times}${tzSuffix}`;
  return `Cron ${c.expr}${tzSuffix}`;
}

/** Next `count` run times after `nowMs` (empty for invalid / past / event cadences). */
export function nextRuns(c: Cadence, nowMs: number, count = 3, ownerTz?: string): number[] {
  if (count <= 0) return [];
  if (c.kind === "event") return [];
  if (c.kind === "at") return c.atMs > nowMs ? [c.atMs] : [];
  if (c.kind === "every") {
    const every = Math.max(1000, Math.floor(c.everyMs));
    const anchor = Math.max(0, Math.floor(c.anchorMs ?? nowMs));
    let next = nowMs < anchor ? anchor : anchor + Math.ceil((nowMs - anchor + 1) / every) * every;
    const out: number[] = [];
    for (let i = 0; i < count; i++, next += every) out.push(next);
    return out;
  }
  try {
    const cron = new Cron(c.expr.trim(), {
      timezone: c.tz?.trim() || ownerTz || undefined,
      catch: false,
    });
    return cron.nextRuns(count, new Date(nowMs)).map((d) => d.getTime());
  } catch {
    return [];
  }
}

/** Validate a 5-field cron expression with croner. Returns an error message or null. */
export function cronError(expr: string, tz?: string): string | null {
  const trimmed = expr.trim();
  if (!trimmed) return "cron expression is required";
  if (trimmed.split(/\s+/).length !== 5)
    return "use 5 fields: minute hour day-of-month month day-of-week";
  if (tz && !isValidTimezone(tz)) return `unknown timezone "${tz}"`;
  try {
    new Cron(trimmed, { timezone: tz || undefined, catch: false });
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Presets the modal + page offer (same list everywhere). */
export const CADENCE_PRESETS: Array<{ id: string; label: string; expr: string }> = [
  { id: "daily-9", label: "Every day 9:00", expr: "0 9 * * *" },
  { id: "daily-18", label: "Every day 18:00", expr: "0 18 * * *" },
  { id: "weekdays-9", label: "Weekdays 9:00", expr: "0 9 * * 1-5" },
  { id: "weekly-mon-9", label: "Every Mon 9:00", expr: "0 9 * * 1" },
  { id: "weekly-fri-17", label: "Every Fri 17:00", expr: "0 17 * * 5" },
  { id: "monthly-1-9", label: "1st of month 9:00", expr: "0 9 1 * *" },
  { id: "hourly", label: "Every hour", expr: "0 * * * *" },
  { id: "every-15m", label: "Every 15 min", expr: "*/15 * * * *" },
];

export { DAY_LONG };
