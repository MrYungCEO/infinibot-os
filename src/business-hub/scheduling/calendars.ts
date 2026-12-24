/**
 * Two-way calendar sync.
 *
 * Read side: every connected calendar with "check conflicts" contributes busy
 * time (Google via free/busy, ICS feeds via the parser). Results are cached in
 * `sched_busy`; the booking path forces a fresh read for the slot's host right
 * before committing, so an event added to Google a minute ago still blocks.
 *
 * Write side: confirmed appointments are written to the host's Google calendar
 * (with a Google Meet link when the event type asks for one) and updated /
 * deleted on reschedule / cancel. No calendar connected → ICS invites only.
 */

import type { HubDb } from "../db.js";
import { parseIcsBusy } from "./ics.js";
import { listCalendars, replaceBusy, setCalendarSync } from "./store.js";
import type { BusyInterval, CalendarConnection } from "./types.js";

export type CalendarEventInput = {
  calendarId: string;
  summary: string;
  description: string;
  startsAt: number;
  endsAt: number;
  timezone: string;
  attendees: string[];
  location?: string | null;
  /** Ask Google to attach a Meet conference. */
  withMeet: boolean;
  requestId: string;
};

export type CalendarEventResult = { id: string; htmlLink: string | null; meetUrl: string | null };

/** Everything that touches a remote calendar — swapped for a mock in tests and side instances. */
export type CalendarBackend = {
  googleConfigured(): boolean;
  googleBusy(calendarIds: string[], from: number, to: number): Promise<BusyInterval[]>;
  fetchIcs(url: string): Promise<string>;
  createEvent(input: CalendarEventInput): Promise<CalendarEventResult>;
  updateEvent(
    calendarId: string,
    eventId: string,
    patch: Partial<CalendarEventInput>,
  ): Promise<CalendarEventResult>;
  deleteEvent(calendarId: string, eventId: string): Promise<void>;
};

const ICS_MAX_BYTES = 5 * 1024 * 1024;

export function liveCalendarBackend(): CalendarBackend {
  const gcal = async () => import("../../agents/tools/calendar-tool.js");
  const enc = encodeURIComponent;
  const toEvent = (r: any): CalendarEventResult => ({
    id: String(r?.id ?? ""),
    htmlLink: r?.htmlLink ?? null,
    meetUrl:
      r?.hangoutLink ??
      r?.conferenceData?.entryPoints?.find((e: any) => e?.entryPointType === "video")?.uri ??
      null,
  });
  return {
    googleConfigured: () => {
      // Lazy module: report false until it has been loaded and configured.
      return calendarConfiguredCache;
    },
    async googleBusy(calendarIds, from, to) {
      const { googleCalendarRequest } = await gcal();
      const data = await googleCalendarRequest("/freeBusy", {
        method: "POST",
        body: JSON.stringify({
          timeMin: new Date(from).toISOString(),
          timeMax: new Date(to).toISOString(),
          items: calendarIds.map((id) => ({ id })),
        }),
      });
      const busy: BusyInterval[] = [];
      for (const [id, cal] of Object.entries<any>(data?.calendars ?? {})) {
        if (cal?.errors?.length)
          throw new Error(`Google calendar ${id}: ${cal.errors[0]?.reason ?? "error"}`);
        for (const b of cal?.busy ?? [])
          busy.push({ start: Date.parse(b.start), end: Date.parse(b.end) });
      }
      return busy.filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end));
    },
    async fetchIcs(url) {
      const res = await fetch(url, {
        headers: { accept: "text/calendar, text/plain;q=0.5" },
        redirect: "follow",
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`ICS feed returned ${res.status}`);
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > ICS_MAX_BYTES) throw new Error("ICS feed is too large");
      const text = await res.text();
      if (text.length > ICS_MAX_BYTES) throw new Error("ICS feed is too large");
      if (!text.includes("BEGIN:VCALENDAR")) throw new Error("that URL is not an ICS calendar");
      return text;
    },
    async createEvent(i) {
      const { googleCalendarRequest } = await gcal();
      const body: Record<string, unknown> = {
        summary: i.summary,
        description: i.description,
        location: i.location ?? undefined,
        start: { dateTime: new Date(i.startsAt).toISOString(), timeZone: i.timezone },
        end: { dateTime: new Date(i.endsAt).toISOString(), timeZone: i.timezone },
        attendees: i.attendees.map((email) => ({ email })),
        reminders: { useDefault: true },
      };
      if (i.withMeet)
        body.conferenceData = {
          createRequest: {
            requestId: i.requestId,
            conferenceSolutionKey: { type: "hangoutsMeet" },
          },
        };
      // sendUpdates=none: InfiniBot sends its own confirmation + ICS (one message, our branding).
      const r = await googleCalendarRequest(
        `/calendars/${enc(i.calendarId)}/events?conferenceDataVersion=1&sendUpdates=none`,
        { method: "POST", body: JSON.stringify(body) },
      );
      return toEvent(r);
    },
    async updateEvent(calendarId, eventId, p) {
      const { googleCalendarRequest } = await gcal();
      const body: Record<string, unknown> = {};
      if (p.startsAt != null)
        body.start = { dateTime: new Date(p.startsAt).toISOString(), timeZone: p.timezone };
      if (p.endsAt != null)
        body.end = { dateTime: new Date(p.endsAt).toISOString(), timeZone: p.timezone };
      if (p.summary) body.summary = p.summary;
      if (p.description) body.description = p.description;
      const r = await googleCalendarRequest(
        `/calendars/${enc(calendarId)}/events/${enc(eventId)}?conferenceDataVersion=1&sendUpdates=none`,
        { method: "PATCH", body: JSON.stringify(body) },
      );
      return toEvent(r);
    },
    async deleteEvent(calendarId, eventId) {
      const { googleCalendarRequest } = await gcal();
      await googleCalendarRequest(
        `/calendars/${enc(calendarId)}/events/${enc(eventId)}?sendUpdates=none`,
        {
          method: "DELETE",
        },
      );
    },
  };
}

let calendarConfiguredCache = false;
/** Refresh the cached "is Google wired" flag (the scheduler tick calls this). */
export async function refreshGoogleConfigured(): Promise<boolean> {
  try {
    const { isCalendarConfigured } = await import("../../agents/tools/calendar-tool.js");
    calendarConfiguredCache = isCalendarConfigured();
  } catch {
    calendarConfiguredCache = false;
  }
  return calendarConfiguredCache;
}

/** In-memory calendar for tests, side instances and the end-to-end proof. */
export function mockCalendarBackend(
  seed: { busy?: BusyInterval[]; ics?: Record<string, string> } = {},
) {
  const events = new Map<string, CalendarEventInput & { id: string; meetUrl: string | null }>();
  let n = 0;
  const state = {
    busy: [...(seed.busy ?? [])],
    ics: { ...seed.ics },
    events,
    calls: [] as string[],
  };
  const backend: CalendarBackend = {
    googleConfigured: () => true,
    async googleBusy(_ids, from, to) {
      state.calls.push("freeBusy");
      const own = [...events.values()].map((e) => ({ start: e.startsAt, end: e.endsAt }));
      return [...state.busy, ...own].filter((b) => b.start < to && b.end > from);
    },
    async fetchIcs(url) {
      state.calls.push(`ics:${url}`);
      const t = state.ics[url];
      if (!t) throw new Error("ICS feed returned 404");
      return t;
    },
    async createEvent(i) {
      state.calls.push("create");
      const id = `mock-evt-${++n}`;
      // Mirrors Google: a Meet link exists only when one was requested.
      const meetUrl = i.withMeet ? `https://meet.google.com/mock-${n}` : null;
      events.set(id, { ...i, id, meetUrl });
      return { id, htmlLink: `https://calendar.mock/${id}`, meetUrl };
    },
    async updateEvent(_c, id, p) {
      state.calls.push("update");
      const e = events.get(id);
      if (!e) throw new Error("event not found");
      Object.assign(e, Object.fromEntries(Object.entries(p).filter(([, v]) => v != null)));
      return { id, htmlLink: `https://calendar.mock/${id}`, meetUrl: e.meetUrl };
    },
    async deleteEvent(_c, id) {
      state.calls.push("delete");
      events.delete(id);
    },
  };
  return { backend, state };
}

/**
 * Refresh cached busy time for every conflict-checking calendar (or just one
 * host's). Failures are recorded per calendar and never clear its old cache.
 */
export async function syncBusy(
  db: HubDb,
  backend: CalendarBackend,
  opts: { hostId?: string; now?: number; days?: number; fallbackTz?: string } = {},
): Promise<Array<{ id: string; ok: boolean; busy: number; error?: string }>> {
  const now = opts.now ?? Date.now();
  const from = now - 86_400_000;
  const to = now + (opts.days ?? 60) * 86_400_000;
  const cals = listCalendars(db).filter(
    (c) => c.checkConflicts && (!opts.hostId || c.hostId === opts.hostId),
  );
  const results: Array<{ id: string; ok: boolean; busy: number; error?: string }> = [];
  for (const c of cals) {
    try {
      const busy = await readBusy(c, backend, from, to, opts.fallbackTz ?? "UTC");
      replaceBusy(db, c.id, busy);
      setCalendarSync(db, c.id, null, now);
      results.push({ id: c.id, ok: true, busy: busy.length });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCalendarSync(db, c.id, msg, now);
      results.push({ id: c.id, ok: false, busy: 0, error: msg });
    }
  }
  return results;
}

async function readBusy(
  c: CalendarConnection,
  backend: CalendarBackend,
  from: number,
  to: number,
  fallbackTz: string,
): Promise<BusyInterval[]> {
  if (c.kind === "google") {
    if (!backend.googleConfigured()) throw new Error("Google Calendar is not connected");
    return backend.googleBusy([c.ref], from, to);
  }
  return parseIcsBusy(await backend.fetchIcs(c.ref), from, to, fallbackTz);
}

/** Cached external busy time for a host. */
export function cachedBusy(db: HubDb, hostId: string, from: number, to: number): BusyInterval[] {
  return db
    .prepare(
      `SELECT b.starts_at AS start, b.ends_at AS end FROM sched_busy b JOIN sched_calendars c ON c.id=b.calendar_id
         WHERE c.host_id=? AND c.check_conflicts=1 AND b.ends_at>? AND b.starts_at<?`,
    )
    .all(hostId, from, to) as BusyInterval[];
}

/** The calendar new events for a host are written to (first Google calendar with write on). */
export function writeCalendarFor(db: HubDb, hostId: string): CalendarConnection | null {
  return (
    listCalendars(db).find((c) => c.kind === "google" && c.writeEvents && c.hostId === hostId) ??
    null
  );
}
