import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import { openHubDb, type HubDb } from "../db.js";
import { mockCalendarBackend } from "./calendars.js";
import { createMeetHttpHandlers, MEET_BASE } from "./http.js";
import { setSchedulerDepsFactory } from "./service.js";
import {
  appointmentFromToken,
  availableSlots,
  book,
  cancel,
  captureLead,
  confirm,
  inviteIcs,
  remindersTick,
  reschedule,
  routeFor,
  scoreLead,
  type SchedulerDeps,
} from "./engine.js";
import { buildInvite, parseIcsBusy } from "./ics.js";
import { createRelay, memoryStore } from "./relay/core.js";
import { bookingCrypto as C } from "./relay/webcrypto.js";
import {
  ensureRelayKeys,
  processEnvelope,
  relayHealthProbe,
  relayTick,
  resetRelayWorker,
  type RelayTransport,
} from "./relay/worker.js";
import { computeSlots } from "./slots.js";
import {
  getAppointment,
  getEventType,
  listAppointments,
  listLeads,
  saveCalendar,
  saveEventType,
  saveSchedule,
  saveSettings,
} from "./store.js";
import { wallTimeToUtc, zonedParts } from "./tz.js";
import type { EventType, Schedule } from "./types.js";

const NY = "America/New_York";
// Monday 2 March 2026, 00:00 New York (EST, UTC-5).
const MON = Date.UTC(2026, 2, 2, 5, 0);
// Tuesday 3 March 2026, 10:00 New York (EST, UTC-5) = 15:00 UTC.
const TUE10 = Date.UTC(2026, 2, 3, 15, 0);

function deps(db: HubDb, now = MON, seed?: Parameters<typeof mockCalendarBackend>[0]) {
  const cal = mockCalendarBackend(seed);
  const sent = { email: [] as string[], owner: [] as string[] };
  const d: SchedulerDeps = {
    db,
    calendar: cal.backend,
    now: () => now,
    notify: {
      async email(i) {
        sent.email.push(i.subject);
        return true;
      },
      async owner(t) {
        sent.owner.push(t);
        return true;
      },
    },
  };
  return { d, cal, sent };
}

function weekdays9to5(db: HubDb, tz = NY): Schedule {
  return saveSchedule(db, {
    name: "Hours",
    timezone: tz,
    isDefault: true,
    weekly: Object.fromEntries(
      ["1", "2", "3", "4", "5"].map((k) => [k, [{ start: "09:00", end: "17:00" }]]),
    ),
  });
}

describe("timezones", () => {
  it("skips the spring-forward gap and picks the first instant in the fall-back overlap", () => {
    expect(wallTimeToUtc("2026-03-08", 150, NY)).toBeNull(); // 02:30 does not exist
    expect(wallTimeToUtc("2026-03-08", 180, NY)).toBe(Date.UTC(2026, 2, 8, 7, 0)); // 03:00 EDT
    expect(wallTimeToUtc("2026-11-01", 90, NY)).toBe(Date.UTC(2026, 10, 1, 5, 30)); // 01:30 EDT (first)
    expect(wallTimeToUtc("2026-07-01", 9 * 60, "Asia/Bangkok")).toBe(Date.UTC(2026, 6, 1, 2, 0));
  });
});

describe("slots", () => {
  let db: HubDb;
  beforeEach(() => (db = openHubDb(":memory:")));
  afterEach(() => db.close());

  it("keeps 09:00 local across the DST change (UTC hour shifts by one)", () => {
    const sch = weekdays9to5(db);
    const et = saveEventType(db, {
      name: "Intro",
      durationMin: 30,
      slotStepMin: 60,
      minNoticeMin: 0,
      horizonDays: 14,
      scheduleId: sch.id,
    });
    const slots = computeSlots(et, [{ hostId: "owner", schedule: sch, busy: [], booked: [] }], {
      now: MON,
    });
    const fri = slots.find((s) => zonedParts(s.startsAt, NY).date === "2026-03-06")!; // before DST (EST)
    const mon = slots.find((s) => zonedParts(s.startsAt, NY).date === "2026-03-09")!; // after DST (EDT)
    expect(new Date(fri.startsAt).getUTCHours()).toBe(14);
    expect(new Date(mon.startsAt).getUTCHours()).toBe(13);
    expect(zonedParts(mon.startsAt, NY).minutes).toBe(9 * 60);
    // 8 one-hour slots per weekday, last one at 16:00.
    expect(slots.filter((s) => zonedParts(s.startsAt, NY).date === "2026-03-03")).toHaveLength(8);
  });

  it("applies date overrides, buffers, notice and daily limits", () => {
    const sch = saveSchedule(db, {
      ...weekdays9to5(db),
      overrides: { "2026-03-03": [], "2026-03-07": [{ start: "10:00", end: "12:00" }] },
    });
    const et: EventType = saveEventType(db, {
      name: "Call",
      durationMin: 30,
      slotStepMin: 30,
      bufferBeforeMin: 15,
      bufferAfterMin: 15,
      minNoticeMin: 60 * 10, // first possible start Monday 10:00
      horizonDays: 7,
      dailyLimit: 2,
      scheduleId: sch.id,
    });
    const busy = [{ start: Date.UTC(2026, 2, 2, 16, 0), end: Date.UTC(2026, 2, 2, 17, 0) }]; // Mon 11:00–12:00 NY
    const slots = computeSlots(
      et,
      [{ hostId: "owner", schedule: sch, busy, booked: [Date.UTC(2026, 2, 4, 15)] }],
      { now: MON },
    );
    const day = (d: string) =>
      slots
        .filter((s) => zonedParts(s.startsAt, NY).date === d)
        .map((s) => zonedParts(s.startsAt, NY).minutes / 60);
    expect(day("2026-03-02")[0]).toBe(10);
    // 10:30 would end 11:00 + 15 min buffer → overlaps the busy block; 12:00 starts inside its after-buffer.
    expect(day("2026-03-02")).not.toContain(10.5);
    expect(day("2026-03-02")).not.toContain(12);
    expect(day("2026-03-02")).toContain(12.5);
    expect(day("2026-03-03")).toEqual([]); // override: closed
    expect(day("2026-03-07")).toEqual([10, 10.5, 11, 11.5]); // Saturday override hours
    // Wednesday already has 1 booking of a 2/day limit → still open; add one more and it closes.
    expect(day("2026-03-04").length).toBeGreaterThan(0);
    const full = computeSlots(
      et,
      [
        {
          hostId: "owner",
          schedule: sch,
          busy: [],
          booked: [Date.UTC(2026, 2, 4, 15), Date.UTC(2026, 2, 4, 16)],
        },
      ],
      { now: MON },
    );
    expect(full.filter((s) => zonedParts(s.startsAt, NY).date === "2026-03-04")).toHaveLength(0);
  });
});

describe("engine", () => {
  let db: HubDb;
  beforeEach(() => {
    db = openHubDb(":memory:");
    weekdays9to5(db);
  });
  afterEach(() => db.close());

  const tue10 = TUE10; // Tue 10:00 NY

  it("books, links the CRM, never double-books, and blocks on external calendar busy time", async () => {
    const { d, sent } = deps(db, MON, {
      busy: [{ start: Date.UTC(2026, 2, 3, 17), end: Date.UTC(2026, 2, 3, 18) }],
    });
    saveCalendar(db, { kind: "google", ref: "primary", checkConflicts: true, writeEvents: true });
    saveEventType(db, {
      name: "Strategy call",
      slug: "strategy",
      durationMin: 30,
      minNoticeMin: 0,
      location: { kind: "google_meet" },
    });
    const r = await book(d, {
      eventType: "strategy",
      startsAt: TUE10,
      name: "Ada Test",
      email: "ada@example.test",
      timezone: "Europe/London",
      source: "direct",
    });
    expect(r.appointment.status).toBe("confirmed");
    expect(r.appointment.contactId).toBeTruthy();
    expect(r.appointment.dealId).toBeTruthy();
    expect(r.appointment.joinUrl).toMatch(/^https:\/\/meet\.google\.com\/mock-/); // from the calendar, not invented
    expect(r.appointment.calendarEventId).toBeTruthy();
    expect(sent.email[0]).toMatch(/^Confirmed: Strategy call/);
    await expect(
      book(d, {
        eventType: "strategy",
        startsAt: TUE10,
        name: "Bob",
        email: "bob@example.test",
        source: "direct",
      }),
    ).rejects.toThrow(/just taken/);
    // Tue 12:00 NY is busy in the external calendar.
    await expect(
      book(d, {
        eventType: "strategy",
        startsAt: Date.UTC(2026, 2, 3, 17),
        name: "Bob",
        email: "bob@example.test",
        source: "direct",
      }),
    ).rejects.toThrow(/just taken/);
    // A brand-new external event is picked up at booking time (fresh free/busy read).
    d.calendar.googleBusy = async () => [
      { start: Date.UTC(2026, 2, 3, 19), end: Date.UTC(2026, 2, 3, 20) },
    ];
    expect(
      availableSlots(d, "strategy").slots.some((s) => s.startsAt === Date.UTC(2026, 2, 3, 19)),
    ).toBe(true); // stale cache
    await expect(
      book(d, {
        eventType: "strategy",
        startsAt: Date.UTC(2026, 2, 3, 19),
        name: "Bob",
        email: "bob@example.test",
        source: "direct",
      }),
    ).rejects.toThrow(/just taken/);
  });

  it("never invents a call link: Meet without Google → no link; custom link comes from settings", async () => {
    const { d } = deps(db);
    saveEventType(db, {
      name: "Meet",
      slug: "meet",
      minNoticeMin: 0,
      location: { kind: "google_meet" },
    });
    const a = await book(d, {
      eventType: "meet",
      startsAt: TUE10,
      name: "A",
      email: "a@example.test",
      source: "direct",
    });
    expect(a.appointment.joinUrl).toBeNull();
    saveSettings(db, { defaultCallLink: "https://call.example.test/room" });
    saveEventType(db, {
      name: "Link",
      slug: "link",
      minNoticeMin: 0,
      location: { kind: "custom_link" },
    });
    const b = await book(d, {
      eventType: "link",
      startsAt: Date.UTC(2026, 2, 3, 16),
      name: "B",
      email: "b@example.test",
      source: "direct",
    });
    expect(b.appointment.joinUrl).toBe("https://call.example.test/room");
  });

  it("round-robin spreads bookings across free hosts", async () => {
    const { d } = deps(db);
    saveEventType(db, {
      name: "Demo",
      slug: "demo",
      minNoticeMin: 0,
      assignment: "round_robin",
      hosts: [
        { id: "h1", name: "One" },
        { id: "h2", name: "Two" },
      ],
    });
    const x = await book(d, {
      eventType: "demo",
      startsAt: TUE10,
      name: "X",
      email: "x@example.test",
      source: "direct",
    });
    const y = await book(d, {
      eventType: "demo",
      startsAt: TUE10,
      name: "Y",
      email: "y@example.test",
      source: "direct",
    });
    expect(new Set([x.appointment.hostId, y.appointment.hostId])).toEqual(new Set(["h1", "h2"]));
    await expect(
      book(d, {
        eventType: "demo",
        startsAt: TUE10,
        name: "Z",
        email: "z@example.test",
        source: "direct",
      }),
    ).rejects.toThrow();
  });

  it("validates custom questions, reschedules + cancels via the manage token with ICS sequence bumps", async () => {
    const { d, cal } = deps(db);
    saveCalendar(db, { kind: "google", ref: "primary" });
    saveEventType(db, {
      name: "Consult",
      slug: "consult",
      minNoticeMin: 0,
      questions: [{ id: "goal", label: "What is your goal?", type: "text", required: true }],
    });
    await expect(
      book(d, {
        eventType: "consult",
        startsAt: TUE10,
        name: "Q",
        email: "q@example.test",
        source: "direct",
      }),
    ).rejects.toThrow(/goal/);
    const r = await book(d, {
      eventType: "consult",
      startsAt: TUE10,
      name: "Q",
      email: "q@example.test",
      answers: { goal: "Grow" },
      source: "direct",
    });
    expect(appointmentFromToken(db, r.manageToken)?.id).toBe(r.appointment.id);
    expect(appointmentFromToken(db, `${r.appointment.id}.forged`)).toBeNull();
    const moved = await reschedule(d, r.appointment.id, {
      startsAt: tue10 + 3600_000,
      by: "invitee",
    });
    expect(moved.startsAt).toBe(tue10 + 3600_000);
    expect(moved.icsSequence).toBe(1);
    expect(cal.state.calls).toContain("update");
    const ics = inviteIcs(db, moved);
    expect(ics).toContain("SEQUENCE:1");
    expect(ics).toContain("DTSTART:20260303T160000Z");
    const gone = await cancel(d, r.appointment.id, { by: "invitee", reason: "conflict" });
    expect(gone.status).toBe("cancelled");
    expect(inviteIcs(db, gone, "CANCEL")).toContain("METHOD:CANCEL");
    expect(cal.state.calls).toContain("delete");
    // The slot is free again.
    expect(availableSlots(d, "consult").slots.some((s) => s.startsAt === tue10 + 3600_000)).toBe(
      true,
    );
  });

  it("requires-confirmation bookings hold the slot as pending until the owner confirms", async () => {
    const { d, sent } = deps(db);
    saveEventType(db, { name: "VIP", slug: "vip", minNoticeMin: 0, requiresConfirmation: true });
    const r = await book(d, {
      eventType: "vip",
      startsAt: TUE10,
      name: "P",
      email: "p@example.test",
      source: "relay",
    });
    expect(r.appointment.status).toBe("pending");
    expect(sent.email[0]).toMatch(/^Request received/);
    expect(availableSlots(d, "vip").slots.some((s) => s.startsAt === tue10)).toBe(false);
    expect((await confirm(d, r.appointment.id)).status).toBe("confirmed");
  });

  it("sends each reminder once", async () => {
    const booked = deps(db);
    saveEventType(db, { name: "R", slug: "r", minNoticeMin: 0, reminders: [1440, 60] });
    const r = await book(booked.d, {
      eventType: "r",
      startsAt: TUE10,
      name: "R",
      email: "r@example.test",
      source: "direct",
    });
    const later = deps(db, tue10 - 60 * 60_000 + 60_000);
    expect((await remindersTick(later.d)).sent).toBe(2); // email + telegram for the 1 h reminder
    expect((await remindersTick(later.d)).sent).toBe(0);
    expect(getAppointment(db, r.appointment.id)?.status).toBe("confirmed");
  });
});

describe("settings", () => {
  it("a partial relay patch never wipes the relay URL", () => {
    const db = openHubDb(":memory:");
    saveSettings(db, { relay: { url: "https://relay.example.test", enabled: false } as never });
    const s = saveSettings(db, { relay: { enabled: true, url: undefined } as never });
    expect(s.relay).toMatchObject({ url: "https://relay.example.test", enabled: true });
    expect(() => saveSettings(db, { defaultCallLink: "javascript:alert(1)" })).toThrow();
    db.close();
  });
});

describe("ics", () => {
  it("builds folded, escaped invites", () => {
    const ics = buildInvite({
      uid: "x@infinibot",
      sequence: 2,
      method: "REQUEST",
      startsAt: Date.UTC(2026, 0, 1, 10),
      endsAt: Date.UTC(2026, 0, 1, 11),
      createdAt: 0,
      summary: "Call; with, commas",
      description: "Line 1\nLine 2 ".repeat(20),
      organizer: { name: "Owner", email: "owner@example.test" },
      attendee: { name: "Guest", email: "guest@example.test" },
    });
    expect(ics).toContain("SUMMARY:Call\\; with\\, commas");
    expect(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
  });

  it("parses TZID, all-day, weekly RRULE with EXDATE, and ignores transparent/cancelled events", () => {
    const feed = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:a",
      "DTSTART;TZID=America/New_York:20260302T090000",
      "DTEND;TZID=America/New_York:20260302T100000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4",
      "EXDATE;TZID=America/New_York:20260304T090000",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:b",
      "DTSTART;VALUE=DATE:20260310",
      "DTEND;VALUE=DATE:20260311",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:c",
      "DTSTART:20260305T150000Z",
      "DTEND:20260305T160000Z",
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const busy = parseIcsBusy(feed, Date.UTC(2026, 2, 1), Date.UTC(2026, 2, 31), NY);
    expect(busy.map((b) => new Date(b.start).toISOString())).toEqual([
      "2026-03-02T14:00:00.000Z",
      "2026-03-09T13:00:00.000Z", // DST: still 09:00 local
      "2026-03-10T04:00:00.000Z", // all-day in NY
      "2026-03-11T13:00:00.000Z",
    ]);
  });
});

describe("relay (pull model) end to end", () => {
  let db: HubDb;
  beforeEach(() => {
    db = openHubDb(":memory:");
    weekdays9to5(db);
    resetRelayWorker();
  });
  afterEach(() => db.close());

  async function setup(now = MON) {
    const { d, sent } = deps(db, now);
    saveEventType(db, {
      name: "Intro",
      slug: "intro",
      minNoticeMin: 0,
      location: { kind: "custom_link", value: "https://call.example.test/x" },
    });
    const keys = await ensureRelayKeys(db);
    const store = memoryStore();
    let clock = now;
    const relay = createRelay(store, {
      secret: keys.secret,
      powBits: 4,
      now: () => clock,
      encKeyFingerprint: keys.fingerprint,
    });
    const transport: RelayTransport = async (path, init) => {
      const res = await relay.handle(
        new Request(`https://relay.test${path}`, {
          method: init.method,
          body: init.body,
          headers: init.headers,
        }),
      );
      return { status: res.status, json: await res.json() };
    };
    const browser = async (path: string, init?: RequestInit, ip = "203.0.113.9") => {
      const res = await relay.handle(new Request(`https://relay.test${path}`, init), { ip });
      return { status: res.status, body: (await res.json()) as any };
    };
    return {
      d,
      sent,
      keys,
      store,
      relay,
      transport,
      browser,
      setClock: (t: number) => (clock = t),
    };
  }

  it("publishes slots only, queues sealed requests the relay cannot read, confirms only after the instance pulls", async () => {
    const t = await setup();
    await relayTick(t.d, t.transport, { powBits: 4 });
    const list = await t.browser("/api/event-types");
    expect(list.body.online).toBe(true);
    expect(list.body.eventTypes[0]).not.toHaveProperty("slots");
    const ev = await t.browser("/api/event?slug=intro");
    expect(JSON.stringify(ev.body)).not.toContain("call.example.test"); // private call link never published
    const startsAt = ev.body.eventType.slots[0];
    const payload = {
      v: 1,
      kind: "book",
      eventSlug: "intro",
      startsAt,
      name: "Pat Example",
      email: "pat@example.test",
      timezone: "Asia/Bangkok",
      answers: {},
      ts: MON,
    };
    const requestId = C.randomId(16);
    const envelope = await C.seal(
      ev.body.encKey,
      { ...payload, requestId },
      { requestId, powBits: ev.body.powBits },
    );
    const post = await t.browser("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope }),
      headers: { "content-type": "application/json" },
    });
    expect(post.status).toBe(202);
    // The relay store holds ciphertext only — no PII.
    expect(JSON.stringify([...t.store.dump().values()])).not.toContain("pat@example.test");
    expect((await t.browser(`/api/status?id=${requestId}`)).body.state).toBe("pending"); // not confirmed yet
    const tick = await relayTick(t.d, t.transport, { powBits: 4 });
    expect(tick.pulled).toBe(1);
    const st = (await t.browser(`/api/status?id=${requestId}`)).body;
    expect(st.state).toBe("confirmed");
    expect(st.appointment.joinUrl).toBe("https://call.example.test/x");
    expect(JSON.stringify(st)).not.toContain("pat@example.test");
    expect(t.store.dump().has(`req:${requestId}`)).toBe(false); // deleted on ack
    // Replay of the same envelope: relay refuses; instance would return the stored result (idempotent).
    const replay = await t.browser("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope }),
      headers: { "content-type": "application/json" },
    });
    expect(replay.status).toBe(409);
    const again = await processEnvelope(t.d, t.keys, envelope, MON);
    expect(again.status.state).toBe("confirmed");
    expect(db.prepare("SELECT COUNT(*) n FROM sched_appointments").get()).toEqual({ n: 1 });
    // Manage page via token hash → cancel through a sealed request.
    const mk = await C.sha256Hex(`manage:${st.manageToken}`);
    const m = await t.browser(`/api/manage?k=${mk}`);
    expect(m.body.appointment.status).toBe("confirmed");
    const cid = C.randomId(16);
    const cenv = await C.seal(
      m.body.encKey,
      { v: 1, kind: "cancel", requestId: cid, ts: MON, manageToken: st.manageToken },
      { requestId: cid, powBits: 4 },
    );
    await t.browser("/api/request", { method: "POST", body: JSON.stringify({ envelope: cenv }) });
    await relayTick(t.d, t.transport, { powBits: 4 });
    expect((await t.browser(`/api/status?id=${cid}`)).body.state).toBe("cancelled");
    expect((await t.browser(`/api/manage?k=${mk}`)).body.appointment.status).toBe("cancelled");
  });

  it("end-to-end booking lifecycle through the relay: book → confirm → ICS → reschedule → double-book rejected → cancel", async () => {
    const t = await setup();
    await relayTick(t.d, t.transport, { powBits: 4 });
    const ev = (await t.browser("/api/event?slug=intro")).body;
    const slot = ev.eventType.slots[0];
    const otherSlot = ev.eventType.slots.find((s: number) => s !== slot);

    // BOOK
    const bookId = C.randomId(16);
    const bookEnv = await C.seal(
      ev.encKey,
      {
        v: 1,
        kind: "book",
        requestId: bookId,
        ts: MON,
        eventSlug: "intro",
        startsAt: slot,
        name: "Lifecycle Pat",
        email: "lifecycle@example.test",
        timezone: "UTC",
        answers: {},
      },
      { requestId: bookId, powBits: ev.powBits },
    );
    expect(
      (
        await t.browser("/api/request", {
          method: "POST",
          body: JSON.stringify({ envelope: bookEnv }),
        })
      ).status,
    ).toBe(202);
    await relayTick(t.d, t.transport, { powBits: 4 });
    const confirmed = (await t.browser(`/api/status?id=${bookId}`)).body;
    expect(confirmed.state).toBe("confirmed");
    expect(confirmed.appointment.joinUrl).toBe("https://call.example.test/x");
    expect(confirmed.manageToken).toBeTruthy();

    // ICS generated from the booked appointment
    const appt = getAppointment(db, confirmed.appointment.uid.replace("@infinibot", ""));
    expect(appt).toBeTruthy();
    expect(appt!.status).toBe("confirmed");
    expect(appt!.contactId).toBeTruthy();
    const ics = inviteIcs(db, appt!);
    expect(ics).toContain("METHOD:REQUEST");
    expect(ics).toContain(`SEQUENCE:${appt!.icsSequence}`);

    // RESCHEDULE via sealed request
    const reschedId = C.randomId(16);
    const reschedEnv = await C.seal(
      ev.encKey,
      {
        v: 1,
        kind: "reschedule",
        requestId: reschedId,
        ts: MON,
        manageToken: confirmed.manageToken,
        startsAt: otherSlot,
      },
      { requestId: reschedId, powBits: ev.powBits },
    );
    await t.browser("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope: reschedEnv }),
    });
    await relayTick(t.d, t.transport, { powBits: 4 });
    expect((await t.browser(`/api/status?id=${reschedId}`)).body.state).toBe("rescheduled");
    const moved = getAppointment(db, appt!.id);
    expect(moved!.startsAt).toBe(otherSlot);
    expect(moved!.icsSequence).toBe(appt!.icsSequence + 1);

    // DOUBLE-BOOK the rescheduled slot — must be rejected
    const dupId = C.randomId(16);
    const dupEnv = await C.seal(
      ev.encKey,
      {
        v: 1,
        kind: "book",
        requestId: dupId,
        ts: MON,
        eventSlug: "intro",
        startsAt: otherSlot,
        name: "Duplicate Dan",
        email: "dan@example.test",
        answers: {},
      },
      { requestId: dupId, powBits: ev.powBits },
    );
    await t.browser("/api/request", { method: "POST", body: JSON.stringify({ envelope: dupEnv }) });
    await relayTick(t.d, t.transport, { powBits: 4 });
    const dupStatus = (await t.browser(`/api/status?id=${dupId}`)).body;
    expect(dupStatus.state).toBe("declined");
    expect(dupStatus.message).toMatch(/just taken/);
    expect(listAppointments(db).length).toBe(1); // no second appointment created

    // CANCEL via sealed request
    const cancelId = C.randomId(16);
    const cancelEnv = await C.seal(
      ev.encKey,
      {
        v: 1,
        kind: "cancel",
        requestId: cancelId,
        ts: MON,
        manageToken: confirmed.manageToken,
        reason: "conflict",
      },
      { requestId: cancelId, powBits: ev.powBits },
    );
    await t.browser("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope: cancelEnv }),
    });
    await relayTick(t.d, t.transport, { powBits: 4 });
    expect((await t.browser(`/api/status?id=${cancelId}`)).body.state).toBe("cancelled");
    const cancelled = getAppointment(db, appt!.id);
    expect(cancelled!.status).toBe("cancelled");
    expect(cancelled!.icsSequence).toBe(moved!.icsSequence + 1);
    const cancelIcs = inviteIcs(db, cancelled!, "CANCEL");
    expect(cancelIcs).toContain("METHOD:CANCEL");
  });

  it("rejects bad HMAC, replayed nonces, tampered ciphertext, stale requests, spam and floods", async () => {
    const t = await setup();
    await relayTick(t.d, t.transport, { powBits: 4 });
    // Wrong secret.
    const bad = await C.signRequest(C.randomId(32), "GET", "/api/pull", "", MON);
    expect(
      (await t.relay.handle(new Request("https://relay.test/api/pull", { headers: bad }))).status,
    ).toBe(401);
    // Replayed nonce.
    const good = await C.signRequest(t.keys.secret, "GET", "/api/pull", "", MON);
    expect(
      (await t.relay.handle(new Request("https://relay.test/api/pull", { headers: good }))).status,
    ).toBe(200);
    expect(
      (await t.relay.handle(new Request("https://relay.test/api/pull", { headers: good }))).status,
    ).toBe(401);
    // Missing proof of work.
    const ev = (await t.browser("/api/event?slug=intro")).body;
    const id1 = C.randomId(16);
    const noPow = await C.seal(
      ev.encKey,
      { v: 1, kind: "book", requestId: id1, ts: MON },
      { requestId: id1, powBits: 0 },
    );
    // A nonce that provably fails the relay difficulty (a fixed one passes 4 bits 1 time in 16).
    for (let i = 0; ; i++) {
      noPow.pow = `bad${i}`;
      if (!(await C.powOk(noPow.requestId, noPow.pow, ev.powBits))) break;
    }
    expect(
      (
        await t.browser("/api/request", {
          method: "POST",
          body: JSON.stringify({ envelope: noPow }),
        })
      ).status,
    ).toBe(400);
    // Tampered ciphertext → error result, nothing booked.
    const id2 = C.randomId(16);
    const env2 = await C.seal(
      ev.encKey,
      {
        v: 1,
        kind: "book",
        requestId: id2,
        ts: MON,
        eventSlug: "intro",
        startsAt: ev.eventType.slots[0],
        name: "T",
        email: "t@example.test",
      },
      { requestId: id2, powBits: 4 },
    );
    env2.ct = env2.ct.slice(0, -4) + (env2.ct.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect((await processEnvelope(t.d, t.keys, env2, MON)).status.state).toBe("error");
    // A sealed request whose timestamp does not match its arrival (captured + replayed later).
    const id3 = C.randomId(16);
    const env3 = await C.seal(
      ev.encKey,
      {
        v: 1,
        kind: "book",
        requestId: id3,
        ts: MON - 3 * 3600_000,
        eventSlug: "intro",
        startsAt: ev.eventType.slots[0],
        name: "T",
        email: "t@example.test",
      },
      { requestId: id3, powBits: 4 },
    );
    expect((await processEnvelope(t.d, t.keys, env3, MON)).status.state).toBe("declined");
    expect(db.prepare("SELECT COUNT(*) n FROM sched_appointments").get()).toEqual({ n: 0 });
    // Honeypot looks accepted but stores nothing.
    const hp = await t.browser("/api/request", {
      method: "POST",
      body: JSON.stringify({ website: "spam", envelope: env3 }),
    });
    expect(hp.status).toBe(202);
    expect(t.store.dump().has(`req:${hp.body.requestId}`)).toBe(false);
    // Per-IP rate limit.
    let last = 0;
    for (let i = 0; i < 10; i++) {
      const id = C.randomId(16);
      const e = await C.seal(
        ev.encKey,
        { v: 1, kind: "book", requestId: id, ts: MON },
        { requestId: id, powBits: 4 },
      );
      last = (
        await t.browser(
          "/api/request",
          { method: "POST", body: JSON.stringify({ envelope: e }) },
          "198.51.100.7",
        )
      ).status;
    }
    expect(last).toBe(429);
  });

  it("when the home machine is offline, requests stay pending (never falsely confirmed) and complete when it returns", async () => {
    const t = await setup();
    await relayTick(t.d, t.transport, { powBits: 4 });
    t.setClock(MON + 30 * 60_000); // 30 min without a heartbeat
    const ev = (await t.browser("/api/event?slug=intro")).body;
    expect(ev.online).toBe(false);
    const id = C.randomId(16);
    const env = await C.seal(
      ev.encKey,
      {
        v: 1,
        kind: "book",
        requestId: id,
        ts: MON + 30 * 60_000,
        eventSlug: "intro",
        startsAt: ev.eventType.slots[5],
        name: "Off",
        email: "off@example.test",
      },
      { requestId: id, powBits: 4 },
    );
    const post = await t.browser("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope: env }),
    });
    expect(post.body).toMatchObject({ state: "pending", online: false });
    expect((await t.browser(`/api/status?id=${id}`)).body.state).toBe("pending");
    // Machine comes back.
    const back = deps(db, MON + 31 * 60_000);
    await relayTick(back.d, t.transport, { powBits: 4 });
    expect((await t.browser(`/api/status?id=${id}`)).body.state).toBe("confirmed");
  });

  it("pins the encryption key: a snapshot with another key is refused", async () => {
    const t = await setup();
    const other = await C.generateEncryptionKey();
    const body = JSON.stringify({
      v: 1,
      publishedAt: MON,
      host: { name: "x" },
      encKey: other.publicJwk,
      powBits: 4,
      eventTypes: [],
    });
    const headers = await C.signRequest(t.keys.secret, "POST", "/api/publish", body, MON);
    const res = await t.relay.handle(
      new Request("https://relay.test/api/publish", { method: "POST", body, headers }),
    );
    expect(res.status).toBe(409);
  });

  it("synthetic health probe reports ok/online and a bad transport reports down", async () => {
    const t = await setup();
    await relayTick(t.d, t.transport, { powBits: 4 });
    const up = await relayHealthProbe(t.transport, t.keys, MON);
    expect(up.ok).toBe(true);
    expect(up.reachable).toBe(true);
    expect(up.online).toBe(true);
    expect(up.publishedAt).toBeGreaterThan(0);
    // A transport that always fails (relay deleted / DNS gone) → down + unreachable.
    const dead: RelayTransport = async () => {
      throw new Error("ENOTFOUND");
    };
    const down = await relayHealthProbe(dead, t.keys, MON);
    expect(down.ok).toBe(false);
    expect(down.reachable).toBe(false);
    expect(down.detail).toMatch(/ENOTFOUND/);
  });
});

describe("lead intake", () => {
  let db: HubDb;
  beforeEach(() => {
    db = openHubDb(":memory:");
    weekdays9to5(db);
  });
  afterEach(() => db.close());

  it("scores answers, captures a partial lead, links CRM, and alerts once per new lead with its tier", async () => {
    const { d, sent } = deps(db, MON);
    saveEventType(db, {
      name: "Sales call",
      slug: "sales",
      minNoticeMin: 0,
      questions: [
        { id: "team", label: "Team size", type: "number", required: true },
        {
          id: "role",
          label: "Your role",
          type: "select",
          options: ["Founder", "IC"],
          required: true,
        },
      ],
      intake: {
        enabled: true,
        capturePartialLeads: true,
        qualification: {
          rules: [
            { questionId: "team", op: "gte", value: 10, points: 2 },
            { questionId: "role", op: "eq", value: "Founder", points: 1 },
          ],
          qualifyThreshold: 3,
          qualifyTags: ["hot"],
          disqualifyMessage: "Sorry, this call is for larger teams.",
        },
        routing: [],
      },
    });
    // Qualified lead (team 50 → +2, Founder → +1 = 3 ≥ 3).
    const r = await captureLead(d, {
      eventSlug: "sales",
      name: "Ada Founder",
      email: "ada@example.test",
      answers: { team: "50", role: "Founder" },
      partial: true,
    });
    expect(r.disqualified).toBe(false);
    expect(r.lead.status).toBe("qualified");
    expect(r.lead.score).toBe(3);
    expect(r.lead.tags).toContain("hot");
    expect(r.lead.contactId).toBeTruthy();
    expect(r.lead.dealId).toBeTruthy();
    expect(r.tier).toBe("A");
    expect(r.lead.tags).toContain("tier-A");
    expect(sent.owner.some((t) => t.startsWith("🅰️ A-lead · New lead · Sales call"))).toBe(true);
    expect(sent.owner.some((t) => t.includes("• Team size: 50"))).toBe(true);
    // Partial (not qualified) still alerts — as a C-lead.
    sent.owner.length = 0;
    const r2 = await captureLead(d, {
      eventSlug: "sales",
      name: "Bob IC",
      email: "bob@example.test",
      answers: { team: "5", role: "IC" },
      partial: true,
    });
    expect(r2.lead.status).toBe("partial");
    expect(r2.tier).toBe("C");
    expect(sent.owner.length).toBe(1);
    expect(sent.owner[0]).toContain("C-lead");
    // The same partial lead submitted again does not alert twice.
    await captureLead(d, {
      eventSlug: "sales",
      name: "Bob IC",
      email: "bob@example.test",
      answers: { team: "6", role: "IC" },
      partial: true,
    });
    expect(sent.owner.length).toBe(1);
    // A lead the embedding site already announced does not alert again.
    await captureLead(d, {
      eventSlug: "sales",
      name: "Cy Site",
      email: "cy@example.test",
      answers: { team: "40", role: "Founder" },
      partial: true,
      notified: true,
      sourceLabel: "site-start",
    });
    expect(sent.owner.length).toBe(1);
  });

  it("disqualifies on a disqualify rule and shows the disqualify message", async () => {
    const { d } = deps(db, MON);
    saveEventType(db, {
      name: "VIP",
      slug: "vip",
      minNoticeMin: 0,
      questions: [
        { id: "budget", label: "Budget", type: "select", options: ["low", "high"], required: true },
      ],
      intake: {
        enabled: true,
        capturePartialLeads: true,
        qualification: {
          rules: [{ questionId: "budget", op: "eq", value: "low", points: 0, disqualify: true }],
          qualifyThreshold: 1,
          disqualifyMessage: "This call needs a higher budget.",
        },
        routing: [],
      },
    });
    const r = await captureLead(d, {
      eventSlug: "vip",
      name: "Low Budget",
      email: "low@example.test",
      answers: { budget: "low" },
    });
    expect(r.disqualified).toBe(true);
    expect(r.lead.status).toBe("disqualified");
    expect(r.message).toBe("This call needs a higher budget.");
  });

  it("routes to another event type by answer and validates conditional + new field types", async () => {
    const { d } = deps(db, MON);
    saveEventType(db, {
      name: "Triage",
      slug: "triage",
      minNoticeMin: 0,
      questions: [
        {
          id: "kind",
          label: "What do you need?",
          type: "select",
          options: ["sales", "support"],
          required: true,
        },
        {
          id: "detail",
          label: "Tell me more",
          type: "textarea",
          showIf: { questionId: "kind", equals: "support" },
        },
      ],
      intake: {
        enabled: true,
        capturePartialLeads: true,
        qualification: null,
        routing: [{ questionId: "kind", op: "eq", value: "support", toEventSlug: "support" }],
      },
    });
    saveEventType(db, { name: "Support", slug: "support", minNoticeMin: 0 });
    const et = getEventType(db, "triage")!;
    // Routing evaluates server-side too.
    expect(routeFor(et, { kind: "support" })).toBe("support");
    expect(routeFor(et, { kind: "sales" })).toBeNull();
    // Conditional question: support → detail required; sales → detail skipped.
    const r = await captureLead(d, {
      eventSlug: "triage",
      name: "Pat",
      email: "pat@example.test",
      answers: { kind: "sales" },
    });
    expect(r.routedToSlug).toBeNull();
    // Email field validation
    saveEventType(db, {
      name: "Email Q",
      slug: "emailq",
      minNoticeMin: 0,
      questions: [{ id: "work", label: "Work email", type: "email", required: true }],
    });
    await expect(
      captureLead(d, {
        eventSlug: "emailq",
        name: "X",
        email: "x@example.test",
        answers: { work: "not-an-email" },
      }),
    ).rejects.toThrow(/valid email/);
  });

  it("links a partial lead to a booking by email and marks it booked", async () => {
    const { d } = deps(db, MON);
    saveEventType(db, {
      name: "Intro",
      slug: "intro2",
      minNoticeMin: 0,
      questions: [{ id: "goal", label: "Goal", type: "text" }],
      intake: { enabled: true, capturePartialLeads: true, qualification: null, routing: [] },
    });
    await captureLead(d, {
      eventSlug: "intro2",
      name: "Link Me",
      email: "link@example.test",
      answers: { goal: "Grow" },
      partial: true,
    });
    const r = await book(d, {
      eventType: "intro2",
      startsAt: TUE10,
      name: "Link Me",
      email: "link@example.test",
      answers: { goal: "Grow" },
      source: "direct",
    });
    expect(r.appointment.status).toBe("confirmed");
    // The partial lead is now linked + marked booked.
    const lead = db
      .prepare("SELECT status, appointment_id FROM sched_leads WHERE email=?")
      .get("link@example.test") as { status: string; appointment_id: string };
    expect(lead.status).toBe("booked");
    expect(lead.appointment_id).toBe(r.appointment.id);
  });

  it("scoreLead is pure and handles gte/eq/in/contains operators", () => {
    const et: EventType = {
      id: "x",
      slug: "x",
      name: "x",
      description: "",
      status: "active",
      visibility: "public",
      durationMin: 30,
      bufferBeforeMin: 0,
      bufferAfterMin: 0,
      minNoticeMin: 0,
      horizonDays: 30,
      slotStepMin: 30,
      dailyLimit: null,
      weeklyLimit: null,
      scheduleId: null,
      hosts: [],
      assignment: "single",
      location: { kind: "none" },
      questions: [],
      intake: {
        enabled: true,
        capturePartialLeads: true,
        routing: [],
        qualification: {
          rules: [
            { questionId: "n", op: "gte", value: 5, points: 1 },
            { questionId: "c", op: "contains", value: "a", points: 1 },
            { questionId: "p", op: "in", value: ["x", "y"], points: 1 },
          ],
          qualifyThreshold: 2,
        },
      },
      requiresConfirmation: false,
      reminders: [],
      offerId: null,
      color: null,
      createdAt: 0,
      updatedAt: 0,
    };
    expect(scoreLead(et, { n: "10", c: "a,b", p: "x" }).score).toBe(3);
    expect(scoreLead(et, { n: "1", c: "z", p: "w" }).status).toBe("partial");
  });
});

describe("end-to-end over real HTTP (direct mode)", () => {
  let db: HubDb;
  let server: http.Server;
  let base: string;

  beforeEach(async () => {
    db = openHubDb(":memory:");
    weekdays9to5(db);
    saveEventType(db, {
      name: "Intro",
      slug: "intro",
      minNoticeMin: 0,
      location: { kind: "custom_link", value: "https://meet.test/x" },
    });
    setSchedulerDepsFactory(async (d) => ({
      db: d,
      calendar: mockCalendarBackend().backend,
      notify: {
        async email() {
          return true;
        },
        async owner() {
          return true;
        },
      },
    }));
    const handlers = createMeetHttpHandlers({ getDb: () => db });
    server = http.createServer((req, res) => {
      const h = handlers[req.url?.split("?")[0] ?? "/"];
      if (h) void h(req, res);
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}${MEET_BASE}`;
  });
  afterEach(async () => {
    setSchedulerDepsFactory(null);
    await new Promise<void>((r) => server.close(() => r()));
    db.close();
  });

  const api = async (path: string, init?: RequestInit) => {
    const res = await fetch(`${base}${path}`, init);
    let body: any = null;
    try {
      body = await res.json();
    } catch {}
    return { status: res.status, body };
  };

  it("serves the public page, books over HTTP, confirms, ICS, reschedules, rejects a double-book, cancels", async () => {
    // Public page loads
    const page = await fetch(`${base}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Book a time");

    // Event types + event detail (over HTTP)
    const list = await api("/api/event-types");
    expect(list.body.eventTypes[0].slug).toBe("intro");
    const ev = await api("/api/event?slug=intro");
    expect(ev.body.eventType.slug).toBe("intro");
    const slot = ev.body.eventType.slots[0];
    const otherSlot = ev.body.eventType.slots.find((s: number) => s !== slot);
    expect(slot).toBeTruthy();

    // Sealed booking request over HTTP
    const bookId = C.randomId(16);
    const bookEnv = await C.seal(
      ev.body.encKey,
      {
        v: 1,
        kind: "book",
        requestId: bookId,
        ts: Date.now(),
        eventSlug: "intro",
        startsAt: slot,
        name: "HTTP Pat",
        email: "httpat@example.test",
        timezone: "UTC",
        answers: {},
      },
      { requestId: bookId, powBits: ev.body.powBits },
    );
    const post = await api("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope: bookEnv }),
      headers: { "content-type": "application/json" },
    });
    expect(post.status).toBe(202);

    // The direct-mode handler processes synchronously after a 202 — status should be confirmed
    const confirmed = await api(`/api/status?id=${bookId}`);
    expect([confirmed.body.state, (await api(`/api/status?id=${bookId}`)).body.state]).toContain(
      "confirmed",
    );

    // Appointment + ICS in the DB
    const apptId = confirmed.body.appointment?.uid?.replace("@infinibot", "");
    const appt = getAppointment(db, apptId!);
    expect(appt).toBeTruthy();
    expect(appt!.status).toBe("confirmed");
    const ics = inviteIcs(db, appt!);
    expect(ics).toContain("METHOD:REQUEST");
    expect(ics).toContain(`SEQUENCE:${appt!.icsSequence}`);

    // Reschedule over HTTP
    const reschedId = C.randomId(16);
    const reschedEnv = await C.seal(
      ev.body.encKey,
      {
        v: 1,
        kind: "reschedule",
        requestId: reschedId,
        ts: Date.now(),
        manageToken: confirmed.body.manageToken,
        startsAt: otherSlot,
      },
      { requestId: reschedId, powBits: ev.body.powBits },
    );
    await api("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope: reschedEnv }),
      headers: { "content-type": "application/json" },
    });
    const resched = await api(`/api/status?id=${reschedId}`);
    expect(resched.body.state).toBe("rescheduled");
    const moved = getAppointment(db, appt!.id)!;
    expect(moved.startsAt).toBe(otherSlot);
    expect(moved.icsSequence).toBe(appt!.icsSequence + 1);

    // Double-book the rescheduled slot over HTTP — rejected
    const dupId = C.randomId(16);
    const dupEnv = await C.seal(
      ev.body.encKey,
      {
        v: 1,
        kind: "book",
        requestId: dupId,
        ts: Date.now(),
        eventSlug: "intro",
        startsAt: otherSlot,
        name: "Dup",
        email: "dup@example.test",
        answers: {},
      },
      { requestId: dupId, powBits: ev.body.powBits },
    );
    await api("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope: dupEnv }),
      headers: { "content-type": "application/json" },
    });
    const dup = await api(`/api/status?id=${dupId}`);
    expect(dup.body.state).toBe("declined");
    expect(dup.body.message).toMatch(/just taken/);
    expect(listAppointments(db).length).toBe(1);

    // Cancel over HTTP
    const cancelId = C.randomId(16);
    const cancelEnv = await C.seal(
      ev.body.encKey,
      {
        v: 1,
        kind: "cancel",
        requestId: cancelId,
        ts: Date.now(),
        manageToken: confirmed.body.manageToken,
        reason: "done",
      },
      { requestId: cancelId, powBits: ev.body.powBits },
    );
    await api("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope: cancelEnv }),
      headers: { "content-type": "application/json" },
    });
    expect((await api(`/api/status?id=${cancelId}`)).body.state).toBe("cancelled");
    const cancelled = getAppointment(db, appt!.id)!;
    expect(cancelled.status).toBe("cancelled");
    expect(inviteIcs(db, cancelled, "CANCEL")).toContain("METHOD:CANCEL");

    // Lead capture over HTTP (sealed 'lead' request)
    const leadId = C.randomId(16);
    const leadEnv = await C.seal(
      ev.body.encKey,
      {
        v: 1,
        kind: "lead",
        requestId: leadId,
        ts: Date.now(),
        eventSlug: "intro",
        name: "HTTP Lead",
        email: "httplead@example.test",
        answers: {},
        partial: true,
      },
      { requestId: leadId, powBits: ev.body.powBits },
    );
    await api("/api/request", {
      method: "POST",
      body: JSON.stringify({ envelope: leadEnv }),
      headers: { "content-type": "application/json" },
    });
    const leadStatus = await api(`/api/status?id=${leadId}`);
    expect(["confirmed", "pending"]).toContain(leadStatus.body.state);
    expect(listLeads(db).some((l) => l.email === "httplead@example.test")).toBe(true);
  });
});
