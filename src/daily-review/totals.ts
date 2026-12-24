/**
 * Daily Review totals: "Total hours" (agent + active owner hours), lifetime
 * cumulative totals (commits, deploys, verified tasks, spend), running totals
 * by day and a trailing N-hour window built from the per-hour buckets.
 *
 * Pure and browser-safe (no node imports): the gateway tool text and the
 * /daily-review page both use it, so the numbers always agree.
 */

export type TotalsRange = "8h" | "day" | "week" | "month" | "quarter" | "year" | "all";

export const TOTALS_RANGES: readonly TotalsRange[] = [
  "8h",
  "day",
  "week",
  "month",
  "quarter",
  "year",
  "all",
];

/** Trailing day span per range (inclusive of the end day: week = 7 days). */
export const RANGE_SPAN_DAYS: Record<string, number> = {
  day: 0,
  week: 6,
  month: 29,
  quarter: 89,
  year: 364,
  all: 4000,
};

/** The subset of a day index entry the totals need. */
export interface TotalsEntry {
  date: string;
  verified: number;
  commits: number;
  deploys: number;
  costUsd: number;
  agentMinutes: number;
  activeHours: number;
  net?: number;
}

export interface HoursTotals {
  agentHours: number;
  activeHours: number;
  totalHours: number;
  commits: number;
  deploys: number;
  verified: number;
  costUsd: number;
  days: number;
  activeDays: number;
  from?: string;
  to?: string;
}

export interface CumulativePoint {
  date: string;
  agentHours: number;
  activeHours: number;
  totalHours: number;
  commits: number;
  deploys: number;
  verified: number;
  costUsd: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function isActiveDay(e: TotalsEntry): boolean {
  return (
    (e.net ?? 0) > 0 || num(e.agentMinutes) > 0 || num(e.activeHours) > 0 || num(e.commits) > 0
  );
}

/** Sum a set of day entries into one "Total hours" record. */
export function sumTotals(entries: readonly TotalsEntry[]): HoursTotals {
  let agentMin = 0;
  let active = 0;
  let commits = 0;
  let deploys = 0;
  let verified = 0;
  let cost = 0;
  let activeDays = 0;
  for (const e of entries) {
    agentMin += num(e.agentMinutes);
    active += num(e.activeHours);
    commits += num(e.commits);
    deploys += num(e.deploys);
    verified += num(e.verified);
    cost += num(e.costUsd);
    if (isActiveDay(e)) activeDays++;
  }
  const sorted = entries.map((e) => e.date).sort();
  const agentHours = r1(agentMin / 60);
  const activeHours = r1(active);
  return {
    agentHours,
    activeHours,
    totalHours: r1(agentHours + activeHours),
    commits,
    deploys,
    verified,
    costUsd: r2(cost),
    days: entries.length,
    activeDays,
    from: sorted[0],
    to: sorted[sorted.length - 1],
  };
}

/** Running totals by day (oldest first). */
export function cumulativeByDay(entries: readonly TotalsEntry[]): CumulativePoint[] {
  const sorted = [...entries].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const out: CumulativePoint[] = [];
  let agentMin = 0;
  let active = 0;
  let commits = 0;
  let deploys = 0;
  let verified = 0;
  let cost = 0;
  for (const e of sorted) {
    agentMin += num(e.agentMinutes);
    active += num(e.activeHours);
    commits += num(e.commits);
    deploys += num(e.deploys);
    verified += num(e.verified);
    cost += num(e.costUsd);
    const agentHours = r1(agentMin / 60);
    const activeHours = r1(active);
    out.push({
      date: e.date,
      agentHours,
      activeHours,
      totalHours: r1(agentHours + activeHours),
      commits,
      deploys,
      verified,
      costUsd: r2(cost),
    });
  }
  return out;
}

function addDaysKey(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(y!, m! - 1, d! + n, 12);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

/** Entries inside a trailing day range ending at `to` (inclusive). */
export function entriesInRange<T extends TotalsEntry>(
  entries: readonly T[],
  range: string,
  to: string,
): T[] {
  const span = RANGE_SPAN_DAYS[range] ?? RANGE_SPAN_DAYS.month!;
  const from = addDaysKey(to, -span);
  return entries.filter((e) => e.date >= from && e.date <= to);
}

const fmtH = (h: number) => `${h.toFixed(1)} h`;

/** "Total hours: X h agent + Y h active = Z h" */
export function totalHoursLine(
  t: Pick<HoursTotals, "agentHours" | "activeHours" | "totalHours">,
): string {
  return `Total hours: ${fmtH(t.agentHours)} agent + ${fmtH(t.activeHours)} active = ${fmtH(t.totalHours)}`;
}

const money = (n: number) => `$${n >= 1000 ? Math.round(n).toLocaleString("en-US") : n.toFixed(2)}`;

/** One-line lifetime summary used by the tool text. */
export function lifetimeLine(t: HoursTotals): string {
  return `All time${t.from ? ` since ${t.from}` : ""}: ${fmtH(t.agentHours)} agent + ${fmtH(t.activeHours)} active = ${fmtH(t.totalHours)}; ${t.commits} commits, ${t.deploys} deploys, ${t.verified} verified tasks, ${money(t.costUsd)} spent over ${t.activeDays} active days.`;
}

// ── Trailing N-hour window (from per-hour buckets) ────────────────────────────

export interface WindowDayInput {
  date: string;
  hours: ReadonlyArray<{
    h: number;
    agentMinutes?: number;
    messages?: number;
    commits?: number;
    costUsd?: number;
    runsStarted?: number;
  }>;
  deploys?: ReadonlyArray<{ ts: number }>;
}

export interface WindowBucket {
  start: number;
  label: string;
  agentMinutes: number;
  commits: number;
  deploys: number;
  costUsd: number;
  active: boolean;
}

export interface HoursWindow {
  span: number;
  from: number;
  to: number;
  agentHours: number;
  activeHours: number;
  totalHours: number;
  commits: number;
  deploys: number;
  costUsd: number;
  runsStarted: number;
  buckets: WindowBucket[];
  /** False when a day the window needs was not provided. */
  complete: boolean;
}

function hourStart(date: string, h: number): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y!, m! - 1, d!, h).getTime();
}

function dayKeyOf(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Local calendar days a trailing window ending at `now` touches (oldest first). */
export function windowDays(now: number, span = 8): string[] {
  const top = new Date(now);
  top.setMinutes(0, 0, 0);
  const first = top.getTime() - (span - 1) * 3600_000;
  const a = dayKeyOf(first);
  const b = dayKeyOf(now);
  return a === b ? [b] : [a, b];
}

/**
 * The last `span` clock hours (the current partial hour + span-1 before it),
 * using the rollup's per-hour buckets. Active hours use the rollup rule
 * (agent time, a message or a commit in that hour).
 */
export function lastHoursWindow(
  days: readonly WindowDayInput[],
  now: number,
  span = 8,
): HoursWindow {
  const top = new Date(now);
  top.setMinutes(0, 0, 0);
  const firstStart = top.getTime() - (span - 1) * 3600_000;
  const byStart = new Map<number, WindowDayInput["hours"][number]>();
  const deployTs: number[] = [];
  for (const d of days) {
    for (const hb of d.hours ?? []) byStart.set(hourStart(d.date, hb.h), hb);
    for (const dep of d.deploys ?? []) deployTs.push(dep.ts);
  }
  const needed = windowDays(now, span);
  const have = new Set(days.map((d) => d.date));
  const buckets: WindowBucket[] = [];
  let runsStarted = 0;
  for (let i = 0; i < span; i++) {
    const start = firstStart + i * 3600_000;
    const end = start + 3600_000;
    const hb = byStart.get(start);
    const agentMinutes = num(hb?.agentMinutes);
    const commits = num(hb?.commits);
    const messages = num(hb?.messages);
    runsStarted += num(hb?.runsStarted);
    const deploys = deployTs.filter((t) => t >= start && t < end && t <= now).length;
    const dt = new Date(start);
    buckets.push({
      start,
      label: `${String(dt.getHours()).padStart(2, "0")}:00`,
      agentMinutes: r1(agentMinutes),
      commits,
      deploys,
      costUsd: r2(num(hb?.costUsd)),
      active: agentMinutes > 0.5 || messages > 0 || commits > 0,
    });
  }
  const agentHours = r1(buckets.reduce((a, b) => a + b.agentMinutes, 0) / 60);
  const activeHours = buckets.filter((b) => b.active).length;
  return {
    span,
    from: firstStart,
    to: now,
    agentHours,
    activeHours,
    totalHours: r1(agentHours + activeHours),
    commits: buckets.reduce((a, b) => a + b.commits, 0),
    deploys: buckets.reduce((a, b) => a + b.deploys, 0),
    costUsd: r2(buckets.reduce((a, b) => a + b.costUsd, 0)),
    runsStarted,
    buckets,
    complete: needed.every((d) => have.has(d)),
  };
}

/** Plain-text summary of a trailing window (tool / voice). */
export function windowText(w: HoursWindow): string {
  const t = (ms: number) => {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const lines = [
    `Last ${w.span} hours (${t(w.from)} to ${t(w.to)}): ${totalHoursLine(w)}.`,
    `Commits: ${w.commits}. Deploys: ${w.deploys}. Agent tasks started: ${w.runsStarted}. Spend: ${money(w.costUsd)}.`,
    `Per hour (hour agent-min commits deploys): ${w.buckets.map((b) => `${b.label} ${Math.round(b.agentMinutes)} ${b.commits} ${b.deploys}`).join("; ")}.`,
  ];
  if (!w.complete) lines.push("(Part of the window has no rollup yet.)");
  return lines.join("\n");
}
