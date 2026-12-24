/**
 * Pure slot computation: event type × host availability × busy time → bookable
 * slots. No I/O, so the same function serves the admin preview, the public
 * page, the relay snapshot and the final re-check inside the booking
 * transaction.
 */

import { addDays, hm, wallTimeToUtc, weekdayOf, zonedParts } from "./tz.js";
import type { BusyInterval, EventType, Schedule, Slot, TimeWindow } from "./types.js";

export type HostAvailability = {
  hostId: string;
  schedule: Schedule;
  /** Everything that blocks this host: external calendars + own held appointments (with their buffers). */
  busy: BusyInterval[];
  /** Holding appointments of THIS event type for this host, for daily/weekly limits. */
  booked: number[];
};

export type SlotQuery = {
  now: number;
  from?: number;
  to?: number;
  max?: number;
};

function windowsFor(schedule: Schedule, date: string): TimeWindow[] {
  if (Object.prototype.hasOwnProperty.call(schedule.overrides, date))
    return schedule.overrides[date] ?? [];
  const key = String(weekdayOf(date)) as keyof Schedule["weekly"];
  return schedule.weekly[key] ?? [];
}

/** Monday-based week key of a host-local date. */
function weekKey(date: string): string {
  const wd = weekdayOf(date);
  return addDays(date, -((wd + 6) % 7));
}

function overlaps(a0: number, a1: number, list: BusyInterval[]): boolean {
  for (const b of list) if (a0 < b.end && a1 > b.start) return true;
  return false;
}

/** Bookable start times for one host. */
export function hostSlots(et: EventType, host: HostAvailability, q: SlotQuery): number[] {
  const tz = host.schedule.timezone;
  const dur = et.durationMin * 60_000;
  const earliest = Math.max(q.from ?? q.now, q.now + et.minNoticeMin * 60_000);
  const latest = Math.min(q.to ?? Infinity, q.now + et.horizonDays * 86_400_000);
  if (latest < earliest) return [];
  const perDay = new Map<string, number>();
  const perWeek = new Map<string, number>();
  for (const at of host.booked) {
    const d = zonedParts(at, tz).date;
    perDay.set(d, (perDay.get(d) ?? 0) + 1);
    perWeek.set(weekKey(d), (perWeek.get(weekKey(d)) ?? 0) + 1);
  }
  const out: number[] = [];
  const firstDate = addDays(zonedParts(earliest, tz).date, -1);
  const lastDate = addDays(zonedParts(latest, tz).date, 1);
  const step = et.slotStepMin;
  for (let d = firstDate; d <= lastDate; d = addDays(d, 1)) {
    if (et.dailyLimit && (perDay.get(d) ?? 0) >= et.dailyLimit) continue;
    if (et.weeklyLimit && (perWeek.get(weekKey(d)) ?? 0) >= et.weeklyLimit) continue;
    for (const w of windowsFor(host.schedule, d)) {
      const s = hm(w.start);
      const e = hm(w.end);
      const windowEnd =
        e >= 24 * 60 ? wallTimeToUtc(addDays(d, 1), 0, tz) : wallTimeToUtc(d, e, tz);
      for (let t = s; t + et.durationMin <= e; t += step) {
        const at = wallTimeToUtc(d, t, tz);
        if (at == null) continue; // wall time skipped by a DST jump
        const end = at + dur;
        if (windowEnd != null && end > windowEnd) continue; // DST shortened the window
        if (at < earliest || at > latest) continue;
        const blockStart = at - et.bufferBeforeMin * 60_000;
        const blockEnd = end + et.bufferAfterMin * 60_000;
        if (overlaps(blockStart, blockEnd, host.busy)) continue;
        out.push(at);
      }
    }
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/** Union of every host's slots (a slot lists the hosts free for it). */
export function computeSlots(et: EventType, hosts: HostAvailability[], q: SlotQuery): Slot[] {
  const map = new Map<number, string[]>();
  for (const h of hosts)
    for (const at of hostSlots(et, h, q)) map.set(at, [...(map.get(at) ?? []), h.hostId]);
  const dur = et.durationMin * 60_000;
  const slots = [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([startsAt, hostIds]) => ({ startsAt, endsAt: startsAt + dur, hostIds }));
  return q.max ? slots.slice(0, q.max) : slots;
}

/**
 * Round-robin: the free host with the fewest upcoming bookings of this event
 * type; ties go to whoever was booked least recently, then host order.
 */
export function pickHost(
  free: string[],
  order: string[],
  load: Map<string, { upcoming: number; lastBookedAt: number }>,
): string | null {
  if (!free.length) return null;
  return [...free].sort((a, b) => {
    const la = load.get(a) ?? { upcoming: 0, lastBookedAt: 0 };
    const lb = load.get(b) ?? { upcoming: 0, lastBookedAt: 0 };
    return (
      la.upcoming - lb.upcoming ||
      la.lastBookedAt - lb.lastBookedAt ||
      order.indexOf(a) - order.indexOf(b)
    );
  })[0];
}
