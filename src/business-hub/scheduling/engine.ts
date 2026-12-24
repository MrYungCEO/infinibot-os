/**
 * Scheduler engine — the one code path behind the public page, the relay
 * pull worker, the admin UI and the agent tool.
 *
 * Double-booking guarantees:
 *  1. Right before booking, external busy time for the candidate hosts is
 *     re-read (Google free/busy / ICS) so a just-added calendar event blocks.
 *  2. The slot is recomputed and the row inserted inside one IMMEDIATE SQLite
 *     transaction, so two requests for the same slot cannot both win — even
 *     across processes sharing the hub file.
 *  3. The confirmation only reaches the invitee after the commit.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { HubDb } from "../db.js";
import { getMeta, setMeta } from "../db.js";
import { ensureBookedStage } from "../autopilot.js";
import { getContactByEmail, logActivity, upsertContact } from "../contacts.js";
import { HUB_HTTP_BASE, resolveBaseUrl } from "../email/config.js";
import { createDeal, ensureDefaultPipeline, getDeal, moveDeal, updateDeal } from "../pipeline.js";
import { hubId, normalizeEmail, str } from "../util.js";
import { cachedBusy, syncBusy, writeCalendarFor, type CalendarBackend } from "./calendars.js";
import { buildInvite } from "./ics.js";
import { computeSlots, pickHost, type HostAvailability } from "./slots.js";
import {
  defaultSchedule,
  findLinkableLead,
  findPartialLead,
  findRecentBookedLead,
  getAppointment,
  getEventType,
  getSchedule,
  getLead,
  getSettings,
  HOLDING,
  rowToAppointment,
  saveLead,
} from "./store.js";
import { formatInZone, isValidTimeZone } from "./tz.js";
import { pendingAi, queueAiQualification } from "./ai-qualify.js";
import { finalGrade, parseNumber, scoreRules } from "./qualify.js";
import {
  createLeadFollowUp,
  sendOwnerDm,
  formatLeadAlert,
  leadTier,
  withTierTag,
  type LeadAlert,
} from "./lead-alerts.js";
import type {
  Appointment,
  AppointmentSource,
  BusyInterval,
  EventType,
  Host,
  SchedulerSettings,
  Slot,
} from "./types.js";

// ── deps ────────────────────────────────────────────────────────────────────

export type Notifier = {
  /** Email one hub contact (returns false when no sender is configured). */
  email(input: {
    contactId: string;
    subject: string;
    text: string;
    dealId?: string | null;
  }): Promise<boolean>;
  /** Owner ping (Telegram). */
  owner(text: string): Promise<boolean>;
  /** Lead + booking alerts (the leads alert channel). Falls back to `owner`. */
  leads?(text: string): Promise<boolean>;
  /** Direct owner DM (A-tier). Absent = no extra DM. */
  ownerDm?(text: string): Promise<boolean>;
};

/** Post a lead/booking alert to the leads channel; A-tier also DMs the owner. */
async function alertLead(deps: SchedulerDeps, a: LeadAlert, opts: { dm?: boolean } = {}) {
  const text = formatLeadAlert(a);
  const send = deps.notify.leads ?? deps.notify.owner;
  const ok = await send.call(deps.notify, text).catch(() => false);
  const s = getSettings(deps.db);
  const wantDm = (opts.dm ?? a.tier === "A") && s.ownerDmTierA !== false && deps.notify.ownerDm;
  // Never drop an alert: when the channel post fails, the owner DM gets it.
  if (deps.notify.ownerDm && (!ok || wantDm))
    await deps.notify
      .ownerDm(ok ? text : `⚠️ Leads channel post failed — sending here instead.\n\n${text}`)
      .catch(() => false);
  return ok;
}

export type SchedulerDeps = {
  db: HubDb;
  calendar: CalendarBackend;
  notify: Notifier;
  now?: () => number;
};

const nowOf = (d: SchedulerDeps) => (d.now ? d.now() : Date.now());

export class SchedulingError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_FOUND" | "INVALID" | "UNAVAILABLE" | "FORBIDDEN" = "INVALID",
  ) {
    super(message);
  }
}

// ── manage tokens (derived, never stored) ───────────────────────────────────

function secret(db: HubDb): Buffer {
  let s = getMeta(db, "sched.secret");
  if (!s) {
    s = randomBytes(32).toString("base64url");
    setMeta(db, "sched.secret", s);
  }
  return Buffer.from(s, "base64url");
}

function sig(db: HubDb, purpose: string, id: string): string {
  return createHmac("sha256", secret(db))
    .update(`${purpose}:${id}`)
    .digest("base64url")
    .slice(0, 32);
}

/** Bearer link token that lets the invitee view / reschedule / cancel one appointment. */
export function manageToken(db: HubDb, appointmentId: string): string {
  return `${appointmentId}.${sig(db, "manage", appointmentId)}`;
}

export function appointmentFromToken(db: HubDb, token: string): Appointment | null {
  const [id, mac] = String(token ?? "").split(".");
  if (!id || !mac) return null;
  const want = Buffer.from(sig(db, "manage", id));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return getAppointment(db, id);
}

// ── links ───────────────────────────────────────────────────────────────────

/** Root of the invitee-facing booking site (relay site or this instance's public page). */
export function bookingRoot(db: HubDb, settings = getSettings(db)): string | null {
  if (settings.publicBaseUrl) return settings.publicBaseUrl;
  const base = resolveBaseUrl(db);
  return base ? `${base}${HUB_HTTP_BASE}/meet` : null;
}

export function links(db: HubDb, a: Appointment, et: EventType) {
  const root = bookingRoot(db);
  const t = manageToken(db, a.id);
  return {
    manageUrl: root ? `${root}?m=${encodeURIComponent(t)}` : null,
    bookUrl: root ? `${root}?e=${encodeURIComponent(et.slug)}` : null,
    manageToken: t,
  };
}

// ── availability ────────────────────────────────────────────────────────────

function hostSchedule(db: HubDb, et: EventType, host: Host) {
  return getSchedule(db, host.scheduleId) ?? getSchedule(db, et.scheduleId) ?? defaultSchedule(db);
}

function heldBlocks(
  db: HubDb,
  hostId: string,
  from: number,
  to: number,
  excludeId?: string,
): BusyInterval[] {
  return db
    .prepare(
      `SELECT block_start AS start, block_end AS end FROM sched_appointments
         WHERE host_id=? AND status IN ('pending','confirmed') AND block_end>? AND block_start<? AND id<>?`,
    )
    .all(hostId, from, to, excludeId ?? "") as BusyInterval[];
}

export function hostAvailability(
  db: HubDb,
  et: EventType,
  now: number,
  opts: { excludeAppointmentId?: string; hostIds?: string[]; ignoreBusy?: BusyInterval } = {},
): HostAvailability[] {
  const from = now - 86_400_000;
  const to = now + (et.horizonDays + 2) * 86_400_000;
  return et.hosts
    .filter((h) => !opts.hostIds || opts.hostIds.includes(h.id))
    .map((h) => {
      const external = cachedBusy(db, h.id, from, to).filter(
        (b) =>
          !(opts.ignoreBusy && b.start === opts.ignoreBusy.start && b.end === opts.ignoreBusy.end),
      );
      const booked = (
        db
          .prepare(
            `SELECT starts_at FROM sched_appointments WHERE event_type_id=? AND host_id=? AND status IN ('pending','confirmed') AND id<>? AND starts_at>?`,
          )
          .all(et.id, h.id, opts.excludeAppointmentId ?? "", from) as Array<{ starts_at: number }>
      ).map((r) => r.starts_at);
      return {
        hostId: h.id,
        schedule: hostSchedule(db, et, h),
        busy: [...external, ...heldBlocks(db, h.id, from, to, opts.excludeAppointmentId)],
        booked,
      };
    });
}

export function availableSlots(
  deps: SchedulerDeps,
  idOrSlug: string,
  opts: { from?: number; to?: number; max?: number } = {},
): { eventType: EventType; slots: Slot[]; timezone: string } {
  const et = getEventType(deps.db, idOrSlug);
  if (!et || et.status !== "active")
    throw new SchedulingError("this booking link is not active", "NOT_FOUND");
  const now = nowOf(deps);
  const hosts = hostAvailability(deps.db, et, now);
  return {
    eventType: et,
    slots: computeSlots(et, hosts, { now, from: opts.from, to: opts.to, max: opts.max ?? 400 }),
    timezone: hosts[0]?.schedule.timezone ?? "UTC",
  };
}

// ── booking ─────────────────────────────────────────────────────────────────

export type BookInput = {
  eventType: string;
  startsAt: number;
  name: string;
  email: string;
  phone?: string | null;
  timezone?: string | null;
  answers?: Record<string, unknown>;
  notes?: string | null;
  source: AppointmentSource;
  relayRequestId?: string | null;
  /** Admin / agent may pin a host; the public path never can. */
  hostId?: string | null;
  /** Admin / agent may book outside the published slots (still conflict-checked). */
  allowOutsideHours?: boolean;
  /** Skip invitee notifications (e.g. an admin entering a phone booking). */
  silent?: boolean;
  /** Where the visitor came from (e.g. "site-start"), kept on the lead. */
  sourceLabel?: string | null;
  /** The embedding site asked the intake itself (optional answers there may be blank). */
  intakeAsked?: boolean;
};

export type BookResult = {
  appointment: Appointment;
  eventType: EventType;
  manageUrl: string | null;
  manageToken: string;
};

function cleanAnswers(
  et: EventType,
  raw: Record<string, unknown> | undefined,
  /** Skip the required check (a lead another site already captured + announced). */
  lenient = false,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of et.questions) {
    // Conditional question: skip validation when its showIf is unmet.
    if (q.showIf && q.showIf.questionId) {
      const dep = out[q.showIf.questionId] ?? String(raw?.[q.showIf.questionId] ?? "");
      const met =
        (q.showIf.equals != null && dep === q.showIf.equals) ||
        (q.showIf.in != null && q.showIf.in.includes(dep)) ||
        (q.showIf.contains != null && dep.split(",").includes(q.showIf.contains));
      if (!met) continue;
    }
    let v = raw?.[q.id];
    if (q.type === "checkbox" || q.type === "consent")
      v = v === true || v === "true" || v === "on" ? "yes" : "";
    if (q.type === "multiselect" && Array.isArray(v)) v = v.map(String).filter(Boolean).join(",");
    if (q.type === "number" || q.type === "currency") {
      if (v == null || v === "") v = "";
      else {
        const n = parseNumber(v);
        if (n == null) throw new SchedulingError(`"${q.label}" must be a number`);
        v = q.type === "currency" ? String(Math.round(n * 100) / 100) : String(Math.round(n));
      }
    }
    const maxLen = q.type === "textarea" ? 2000 : q.type === "consent" ? 3 : 300;
    const s = str(v)?.slice(0, maxLen) ?? "";
    if (q.required && !s && !lenient) throw new SchedulingError(`"${q.label}" is required`);
    if (s && (q.type === "select" || q.type === "multiselect") && q.options?.length) {
      const parts = q.type === "multiselect" ? s.split(",") : [s];
      for (const p of parts)
        if (!q.options.includes(p)) throw new SchedulingError(`"${q.label}" has an unknown option`);
    }
    if (s && q.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s))
      throw new SchedulingError(`"${q.label}" must be a valid email`);
    if (s && q.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(s))
      throw new SchedulingError(`"${q.label}" must be a YYYY-MM-DD date`);
    if (s) out[q.id] = s;
  }
  return out;
}

function resolveJoin(
  et: EventType,
  settings: SchedulerSettings,
  meetUrl: string | null,
): { kind: Appointment["locationKind"]; url: string | null } {
  const v = et.location.value ?? null;
  switch (et.location.kind) {
    case "google_meet":
      // Only a link Google actually created — never a made-up one.
      return { kind: "google_meet", url: meetUrl };
    case "zoom":
      return { kind: "zoom", url: v ?? settings.zoomLink ?? null };
    case "custom_link":
      return { kind: "custom_link", url: v ?? settings.defaultCallLink ?? null };
    case "phone":
    case "in_person":
      return { kind: et.location.kind, url: null };
    default:
      return { kind: "none", url: settings.defaultCallLink ?? null };
  }
}

export function locationLabel(et: EventType, a?: Pick<Appointment, "joinUrl" | "phone">): string {
  switch (et.location.kind) {
    case "google_meet":
      return a?.joinUrl
        ? `Google Meet: ${a.joinUrl}`
        : "Google Meet (link sent once the calendar confirms it)";
    case "zoom":
      return a?.joinUrl ? `Zoom: ${a.joinUrl}` : "Zoom";
    case "custom_link":
      return a?.joinUrl ? `Video call: ${a.joinUrl}` : "Video call (link to follow)";
    case "phone":
      return et.location.value
        ? `Phone: ${et.location.value}`
        : `Phone call${a?.phone ? ` to ${a.phone}` : ""}`;
    case "in_person":
      return et.location.value ? `In person: ${et.location.value}` : "In person";
    default:
      return a?.joinUrl ? `Call link: ${a.joinUrl}` : "Details to follow";
  }
}

/** Re-read external busy time for these hosts; returns calendars that failed. */
async function refreshHosts(deps: SchedulerDeps, hostIds: string[]): Promise<string[]> {
  const failed: string[] = [];
  for (const hostId of hostIds) {
    const r = await syncBusy(deps.db, deps.calendar, { hostId, now: nowOf(deps) }).catch(() => []);
    for (const x of r) if (!x.ok) failed.push(x.id);
  }
  return failed;
}

export async function book(deps: SchedulerDeps, input: BookInput): Promise<BookResult> {
  const { db } = deps;
  const et = getEventType(db, input.eventType);
  if (!et || et.status !== "active")
    throw new SchedulingError("this booking link is not active", "NOT_FOUND");
  const name = str(input.name)?.slice(0, 120);
  if (!name) throw new SchedulingError("name required");
  const email = normalizeEmail(input.email);
  if (!email) throw new SchedulingError("a valid email is required");
  const tz =
    str(input.timezone) && isValidTimeZone(String(input.timezone)) ? String(input.timezone) : null;
  const answers = cleanAnswers(et, input.answers, input.intakeAsked === true);
  const phone = str(input.phone)?.slice(0, 40) ?? null;
  const startsAt = Math.round(Number(input.startsAt));
  if (!Number.isFinite(startsAt)) throw new SchedulingError("pick a time");
  if (input.relayRequestId) {
    const dup = db
      .prepare("SELECT * FROM sched_appointments WHERE relay_request_id=?")
      .get(input.relayRequestId) as Record<string, unknown> | undefined;
    if (dup) {
      const a = rowToAppointment(dup);
      return { appointment: a, eventType: et, ...links(db, a, et) };
    }
  }
  const candidateHosts = input.hostId ? [input.hostId] : et.hosts.map((h) => h.id);
  if (input.hostId && !et.hosts.some((h) => h.id === input.hostId))
    throw new SchedulingError("that host does not take this event type");
  await refreshHosts(deps, candidateHosts);

  const settings = getSettings(db);
  const now = nowOf(deps);
  const dur = et.durationMin * 60_000;
  const insert = db.transaction((): Appointment => {
    const hosts = hostAvailability(db, et, now, { hostIds: candidateHosts });
    let free: string[];
    if (input.allowOutsideHours) {
      if (startsAt < now) throw new SchedulingError("that time is in the past", "UNAVAILABLE");
      const b0 = startsAt - et.bufferBeforeMin * 60_000;
      const b1 = startsAt + dur + et.bufferAfterMin * 60_000;
      free = hosts
        .filter((h) => !h.busy.some((b) => b0 < b.end && b1 > b.start))
        .map((h) => h.hostId);
    } else {
      const slot = computeSlots(et, hosts, { now, from: startsAt, to: startsAt }).find(
        (s) => s.startsAt === startsAt,
      );
      free = slot?.hostIds ?? [];
    }
    if (!free.length)
      throw new SchedulingError("that time was just taken — please pick another", "UNAVAILABLE");
    const hostId =
      et.assignment === "round_robin"
        ? pickHost(
            free,
            et.hosts.map((h) => h.id),
            hostLoad(db, et, now),
          )!
        : free[0];
    const id = hubId("apt");
    const status = et.requiresConfirmation && input.source !== "admin" ? "pending" : "confirmed";
    db.prepare(
      `INSERT INTO sched_appointments(id,event_type_id,host_id,status,starts_at,ends_at,block_start,block_end,timezone,name,email,phone,answers,notes,location_kind,source,relay_request_id,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      et.id,
      hostId,
      status,
      startsAt,
      startsAt + dur,
      startsAt - et.bufferBeforeMin * 60_000,
      startsAt + dur + et.bufferAfterMin * 60_000,
      tz ?? hosts.find((h) => h.hostId === hostId)?.schedule.timezone ?? "UTC",
      name,
      email,
      phone,
      JSON.stringify(answers),
      str(input.notes)?.slice(0, 2000) ?? null,
      et.location.kind,
      input.source,
      input.relayRequestId ?? null,
      now,
      now,
    );
    return getAppointment(db, id)!;
  });
  let appt = insert.immediate();

  appt = linkCrm(db, et, appt, now);
  const linked = linkLeadOnBook(deps, et, appt, email, input.sourceLabel ?? null);
  const aiLeadId = linked.aiLeadId;
  if (appt.status === "confirmed") appt = await writeCalendar(deps, et, appt, settings);
  else appt = applyJoin(db, et, appt, settings, null);

  const l = links(db, appt, et);
  if (!input.silent)
    await notifyInvitee(deps, et, appt, appt.status === "pending" ? "requested" : "confirmed");
  const tier = linked.lead ? leadTier(linked.lead.grade) : null;
  await alertLead(deps, {
    kind: appt.status === "pending" ? "request" : "booking",
    tier,
    et,
    name: appt.name,
    email: appt.email,
    phone: appt.phone,
    answers: linked.lead?.answers ?? appt.answers,
    when: formatInZone(appt.startsAt, hostTz(db, et, appt.hostId)),
    joinUrl: appt.joinUrl,
    source: linked.lead?.source ?? appt.source,
    extra: appt.notes ? `Notes: ${appt.notes.slice(0, 500)}` : null,
  });
  if (tier && linked.lead && !linked.followUpExisted)
    await createLeadFollowUp(getSettings(db), {
      tier,
      title: `${tier}-lead booked: ${appt.name} — ${et.name} ${formatInZone(appt.startsAt, hostTz(db, et, appt.hostId))}`,
      description: formatLeadAlert({
        kind: "booking",
        tier,
        et,
        name: appt.name,
        email: appt.email,
        phone: appt.phone,
        answers: linked.lead.answers,
        when: formatInZone(appt.startsAt, hostTz(db, et, appt.hostId)),
        source: linked.lead.source,
      }),
    }).then((id) => id && markFollowUp(db, linked.lead!.id, id));
  // AI qualification runs AFTER the booking is confirmed to the visitor, in the
  // background; it can never block or fail the booking.
  if (aiLeadId) queueAiQualification(db, aiLeadId, (t) => deps.notify.owner(t));
  return { appointment: appt, eventType: et, ...l };
}

function hostTz(db: HubDb, et: EventType, hostId: string): string {
  const h = et.hosts.find((x) => x.id === hostId) ?? et.hosts[0];
  return h ? hostSchedule(db, et, h).timezone : "UTC";
}

function hostLoad(db: HubDb, et: EventType, now: number) {
  const rows = db
    .prepare(
      `SELECT host_id, SUM(CASE WHEN starts_at>? THEN 1 ELSE 0 END) AS upcoming, MAX(created_at) AS last
       FROM sched_appointments WHERE event_type_id=? AND status IN ('pending','confirmed') GROUP BY host_id`,
    )
    .all(now, et.id) as Array<{ host_id: string; upcoming: number; last: number }>;
  return new Map(
    rows.map((r) => [r.host_id, { upcoming: Number(r.upcoming), lastBookedAt: Number(r.last) }]),
  );
}

function applyJoin(
  db: HubDb,
  et: EventType,
  a: Appointment,
  settings: SchedulerSettings,
  meetUrl: string | null,
): Appointment {
  const j = resolveJoin(et, settings, meetUrl);
  db.prepare(
    "UPDATE sched_appointments SET location_kind=?,join_url=?,updated_at=? WHERE id=?",
  ).run(j.kind, j.url, Date.now(), a.id);
  return getAppointment(db, a.id)!;
}

/** Contact + deal + timeline so every booking shows up in the CRM. */
function linkCrm(db: HubDb, et: EventType, a: Appointment, now: number): Appointment {
  try {
    const contact =
      getContactByEmail(db, a.email) ??
      upsertContact(db, {
        name: a.name,
        email: a.email,
        phone: a.phone ?? undefined,
        lifecycle: "qualified",
        custom: { source: "booking", eventType: et.slug },
      })?.contact ??
      null;
    if (!contact) return a;
    let dealId: string | null = null;
    const existing = db
      .prepare(
        `SELECT id FROM deals WHERE contact_id=? AND status='open' AND json_extract(custom,'$.schedEventTypeId')=? ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(contact.id, et.id) as { id: string } | undefined;
    if (existing) dealId = existing.id;
    else {
      const pipeline = ensureDefaultPipeline(db);
      const deal = createDeal(db, {
        title: `${a.name} — ${et.name}`,
        contactId: contact.id,
        companyId: contact.companyId,
        pipelineId: pipeline.id,
        stageId: pipeline.stages.find((s) => s.name.toLowerCase() === "new")?.id,
        custom: { schedEventTypeId: et.id, offerId: et.offerId, attribution: "booking" },
      });
      dealId = deal.id;
    }
    const deal = getDeal(db, dealId);
    if (deal) {
      moveDeal(db, deal.id, ensureBookedStage(db, deal), {
        force: true,
        actor: "scheduler",
        reason: "Appointment booked",
      });
      updateDeal(
        db,
        deal.id,
        { nextAction: `${et.name} call`, nextActionAt: a.startsAt },
        "scheduler",
      );
    }
    logActivity(db, {
      subjectType: "contact",
      subjectId: contact.id,
      type: "meeting.booked",
      summary: `${et.name} booked for ${new Date(a.startsAt).toISOString()}`,
      actor: "scheduler",
      data: { appointmentId: a.id, eventTypeId: et.id, status: a.status },
      occurredAt: now,
    });
    db.prepare("UPDATE sched_appointments SET contact_id=?,deal_id=?,updated_at=? WHERE id=?").run(
      contact.id,
      dealId,
      now,
      a.id,
    );
    return getAppointment(db, a.id)!;
  } catch {
    return a; // CRM linkage must never lose a booking.
  }
}

async function writeCalendar(
  deps: SchedulerDeps,
  et: EventType,
  a: Appointment,
  settings: SchedulerSettings,
): Promise<Appointment> {
  const cal = writeCalendarFor(deps.db, a.hostId);
  let meetUrl: string | null = null;
  if (cal && deps.calendar.googleConfigured()) {
    try {
      const host = et.hosts.find((h) => h.id === a.hostId);
      const r = await deps.calendar.createEvent({
        calendarId: cal.ref,
        summary: `${et.name} — ${a.name}`,
        description: describe(et, a),
        startsAt: a.startsAt,
        endsAt: a.endsAt,
        timezone: hostTz(deps.db, et, a.hostId),
        attendees: [a.email, ...(host?.email ? [host.email] : [])],
        location: et.location.kind === "in_person" ? et.location.value : null,
        withMeet: et.location.kind === "google_meet",
        requestId: a.id,
      });
      meetUrl = r.meetUrl;
      deps.db
        .prepare(
          "UPDATE sched_appointments SET calendar_event_id=?,calendar_id=?,updated_at=? WHERE id=?",
        )
        .run(r.id, cal.ref, Date.now(), a.id);
    } catch (err) {
      deps.db
        .prepare("UPDATE sched_calendars SET last_error=?,updated_at=? WHERE id=?")
        .run(
          `event write failed: ${err instanceof Error ? err.message : String(err)}`,
          Date.now(),
          cal.id,
        );
    }
  }
  return applyJoin(deps.db, et, getAppointment(deps.db, a.id)!, settings, meetUrl);
}

function describe(et: EventType, a: Appointment): string {
  const qa = et.questions
    .filter((q) => a.answers[q.id])
    .map((q) => `${q.label}: ${a.answers[q.id]}`);
  return [
    `Booked via InfiniBot (${a.source}).`,
    `Invitee: ${a.name} <${a.email}>${a.phone ? ` · ${a.phone}` : ""}`,
    ...qa,
    a.notes ? `Notes: ${a.notes}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function inviteIcs(
  db: HubDb,
  a: Appointment,
  method: "REQUEST" | "CANCEL" = "REQUEST",
): string {
  const et = getEventType(db, a.eventTypeId);
  if (!et) throw new SchedulingError("event type missing", "NOT_FOUND");
  const settings = getSettings(db);
  const host = et.hosts.find((h) => h.id === a.hostId);
  return buildInvite({
    uid: `${a.id}@infinibot`,
    sequence: a.icsSequence,
    method,
    startsAt: a.startsAt,
    endsAt: a.endsAt,
    createdAt: a.createdAt,
    summary: `${et.name} with ${host?.name ?? settings.ownerName}`,
    description: [
      et.description,
      locationLabel(et, a),
      links(db, a, et).manageUrl ? `Reschedule or cancel: ${links(db, a, et).manageUrl}` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    location: a.joinUrl ?? (et.location.kind === "in_person" ? et.location.value : null),
    url: a.joinUrl,
    organizer: {
      name: host?.name ?? settings.ownerName,
      email: host?.email ?? settings.ownerEmail,
    },
    attendee: { name: a.name, email: a.email },
  });
}

type InviteeEvent =
  | "requested"
  | "confirmed"
  | "rescheduled"
  | "cancelled"
  | "declined"
  | "reminder";

async function notifyInvitee(
  deps: SchedulerDeps,
  et: EventType,
  a: Appointment,
  kind: InviteeEvent,
  extra = "",
) {
  const settings = getSettings(deps.db);
  if (!settings.emailInvitees || !a.contactId) return false;
  const when = `${formatInZone(a.startsAt, a.timezone)} (${a.timezone})`;
  const l = links(deps.db, a, et);
  const subject = {
    requested: `Request received: ${et.name}`,
    confirmed: `Confirmed: ${et.name} — ${when}`,
    rescheduled: `Rescheduled: ${et.name} — ${when}`,
    cancelled: `Cancelled: ${et.name}`,
    declined: `Not confirmed: ${et.name}`,
    reminder: `Reminder: ${et.name} — ${when}`,
  }[kind];
  const lead = {
    requested: `Thanks ${a.name} — your request for ${when} is pending confirmation. You'll get another email once it's confirmed.`,
    confirmed: `Hi ${a.name}, your ${et.name} is confirmed for ${when}.`,
    rescheduled: `Hi ${a.name}, your ${et.name} has moved to ${when}.`,
    cancelled: `Hi ${a.name}, your ${et.name} on ${when} has been cancelled.${extra ? ` Reason: ${extra}` : ""}`,
    declined: `Hi ${a.name}, unfortunately ${when} could not be confirmed.${extra ? ` ${extra}` : ""}`,
    reminder: `Hi ${a.name}, a reminder that your ${et.name} starts ${when}.`,
  }[kind];
  const text = [
    lead,
    kind === "cancelled" || kind === "declined" ? "" : locationLabel(et, a),
    l.manageUrl && kind !== "cancelled" && kind !== "declined"
      ? `Add to calendar, reschedule or cancel: ${l.manageUrl}`
      : "",
    (kind === "cancelled" || kind === "declined") && l.bookUrl
      ? `Book another time: ${l.bookUrl}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return deps.notify
    .email({ contactId: a.contactId, subject, text, dealId: a.dealId })
    .catch(() => false);
}

// ── leads (custom intake) ───────────────────────────────────────────────────

export type IntakeSubmission = {
  eventSlug: string;
  name: string;
  email: string;
  phone?: string | null;
  timezone?: string | null;
  answers?: Record<string, unknown>;
  /** A lead captured without a slot pick (partial). */
  partial?: boolean;
  source?: AppointmentSource;
  /** Where the visitor came from (e.g. "site-start"); stored on the lead + CRM. */
  sourceLabel?: string | null;
  /** The embedding site already alerted the owner about this lead (no second ping). */
  notified?: boolean;
  /** UTM tags + the embedding site's own reference, kept on the CRM activity. */
  utm?: Record<string, string> | null;
  ref?: string | null;
  /** The tier the embedding site announced (null = it posted the lead unscored). */
  announcedTier?: string | null;
};

export type LeadResult = {
  lead: import("./types.js").Lead;
  routedToSlug: string | null;
  disqualified: boolean;
  message: string;
  tier: import("./types.js").LeadTier;
  /** "thank_you" = no call: the visitor is shown the intake's alternative offer. */
  outcome: "book" | "thank_you";
  followUpId?: string | null;
};

/** Score answers + decide qualified / disqualified / partial (+ grade). */
export function scoreLead(
  et: EventType,
  answers: Record<string, string>,
  email?: string | null,
): {
  score: number;
  status: "qualified" | "disqualified" | "partial";
  disqualifiedReason: string | null;
  tags: string[];
  grade: import("./types.js").LeadGrade | null;
  matches: Array<{ label: string; points: number; disqualify?: boolean }>;
} {
  const r = scoreRules(et.intake?.qualification ?? null, { answers, email });
  return {
    score: r.score,
    status: r.status,
    disqualifiedReason: r.disqualifiedReason,
    tags: r.tags,
    grade: r.grade,
    matches: r.matches,
  };
}

export type RouteOutcome = { action: "route"; slug: string } | { action: "thank_you" } | null;

/** Evaluate answer-based routing in order; the first matching rule wins. */
export function routeOutcome(et: EventType, answers: Record<string, string>): RouteOutcome {
  if (!et.intake?.routing?.length) return null;
  for (const r of et.intake.routing) {
    const a = answers[r.questionId];
    if (a == null) continue;
    const hit =
      (r.op === "eq" && a === String(r.value)) ||
      (r.op === "contains" && a.includes(String(r.value))) ||
      (r.op === "in" && Array.isArray(r.value) && r.value.includes(a));
    if (!hit) continue;
    if (r.action === "thank_you") return { action: "thank_you" };
    if (r.toEventSlug) return { action: "route", slug: r.toEventSlug };
  }
  return null;
}

/** Evaluate answer-based routing; returns the slug to route to (or null). */
export function routeFor(et: EventType, answers: Record<string, string>): string | null {
  const o = routeOutcome(et, answers);
  return o?.action === "route" ? o.slug : null;
}

/**
 * Capture a lead from the intake form: upsert the CRM contact (tags, source,
 * score), create/update a deal, persist the lead row, and ping the owner on
 * Telegram when the lead is qualified. Safe to call for partial leads (no
 * slot picked yet) — they are flagged `partial` and still show in the hub.
 */
export async function captureLead(deps: SchedulerDeps, sub: IntakeSubmission): Promise<LeadResult> {
  const { db } = deps;
  const et = getEventType(db, sub.eventSlug);
  if (!et) throw new SchedulingError("this booking link is not active", "NOT_FOUND");
  const name = str(sub.name)?.slice(0, 120);
  if (!name) throw new SchedulingError("name required");
  const email = normalizeEmail(sub.email);
  if (!email) throw new SchedulingError("a valid email is required");
  // A lead the embedding site already captured (notified) may carry only some answers
  // (e.g. a contact form) — record it rather than reject it; the embed asks the rest.
  const answers = cleanAnswers(et, sub.answers, sub.notified === true);
  const phone = str(sub.phone)?.slice(0, 40) ?? null;
  const route = routeOutcome(et, answers);
  const routedToSlug = route?.action === "route" ? route.slug : null;
  const targetEt = routedToSlug ? (getEventType(db, routedToSlug) ?? et) : et;
  const scored = scoreRules(targetEt.intake?.qualification ?? null, { answers, email });
  const { score, status, disqualifiedReason } = scored;
  const fin = finalGrade(scored, targetEt.intake?.ai ?? null, null);
  const tier = leadTier(fin.grade);
  const tags = withTierTag(scored.tags, tier);
  const now = nowOf(deps);
  const sourceLabel =
    str(sub.sourceLabel)
      ?.replace(/[^\w.-]/g, "")
      .slice(0, 40) || "booking_page";
  const outcome: LeadResult["outcome"] = route?.action === "thank_you" ? "thank_you" : "book";

  // CRM: upsert contact + deal (partial leads still create a contact so they
  // show in the Business Hub and to agents).
  let contactId: string | null = null;
  let dealId: string | null = null;
  try {
    const contact =
      getContactByEmail(db, email) ??
      upsertContact(db, {
        name,
        email,
        phone: phone ?? undefined,
        lifecycle: status === "qualified" ? "qualified" : "lead",
        custom: {
          source: sourceLabel,
          eventType: targetEt.slug,
          leadScore: String(score),
          leadTier: tier,
          tags: tags.join(","),
        },
      })?.contact ??
      null;
    if (contact) {
      contactId = contact.id;
      const pipeline = ensureDefaultPipeline(db);
      const existing = db
        .prepare(
          `SELECT id FROM deals WHERE contact_id=? AND status='open' AND json_extract(custom,'$.schedEventTypeId')=? ORDER BY updated_at DESC LIMIT 1`,
        )
        .get(contact.id, targetEt.id) as { id: string } | undefined;
      if (existing) dealId = existing.id;
      else {
        const deal = createDeal(db, {
          title: `${name} — ${targetEt.name} (lead)`,
          contactId: contact.id,
          companyId: contact.companyId,
          pipelineId: pipeline.id,
          stageId: pipeline.stages.find((s) => s.name.toLowerCase() === "new")?.id,
          custom: {
            schedEventTypeId: targetEt.id,
            offerId: targetEt.offerId,
            attribution: sourceLabel,
            leadScore: score,
            leadTier: tier,
          },
        });
        dealId = deal.id;
      }
      logActivity(db, {
        subjectType: "contact",
        subjectId: contact.id,
        type: "lead.captured",
        summary: `${tier}-lead captured from ${targetEt.name} (${status}, score ${score})${outcome === "thank_you" ? " — no call, shown the alternative offer" : ""}`,
        actor: "scheduler",
        data: {
          eventTypeId: targetEt.id,
          score,
          status,
          tier,
          answers,
          routedFrom: routedToSlug ? et.slug : null,
          outcome,
          source: sourceLabel,
          utm: sub.utm ?? null,
          ref: str(sub.ref) ?? null,
        },
        occurredAt: now,
      });
    }
  } catch {
    // CRM linkage must never lose a lead.
  }

  // The visitor already booked (the booking was processed before this intake
  // request): merge into that booked lead instead of creating a duplicate.
  const booked = findRecentBookedLead(db, targetEt.id, email, Date.now());
  if (booked) {
    const lead = saveLead(db, {
      id: booked.id,
      answers: { ...answers, ...booked.answers },
      contactId: booked.contactId ?? contactId,
      dealId: booked.dealId ?? dealId,
    });
    return {
      lead,
      routedToSlug,
      disqualified: false,
      message: targetEt.intake?.thankYouTitle ?? `Thanks, ${name}!`,
      tier: leadTier(lead.grade),
      outcome: "book",
    };
  }
  // Persist the lead (link to an existing partial lead for this email+event when present).
  // The newest un-booked lead for this email + event (7 days, any status), so a
  // site-announced lead and the embed's follow-up submit stay one record.
  const existingPartial =
    findLinkableLead(db, targetEt.id, email, nowOf(deps)) ??
    findPartialLead(db, targetEt.id, email);
  // Alert once per tier: a repeat submit with the same tier stays quiet; a lead
  // first announced unscored (e.g. a contact form) alerts again once it is tiered.
  const prevTags = existingPartial?.tags ?? [];
  const alertedTiers = new Set(
    prevTags.filter((t) => t.startsWith("alerted:")).map((t) => t.slice(8)),
  );
  const announced = sub.notified ? String(sub.announcedTier ?? "").toUpperCase() : "";
  const shouldAlert = !sub.notified ? !alertedTiers.has(tier) : false;
  if (shouldAlert) alertedTiers.add(tier);
  if (/^[ABC]$/.test(announced)) alertedTiers.add(announced);
  const hadFollowUp = prevTags.some((t) => t.startsWith("followup:"));
  const leadTags = [
    ...tags,
    ...prevTags.filter((t) => t.startsWith("followup:")),
    ...[...alertedTiers].map((t) => `alerted:${t}`),
  ];
  const lead = saveLead(db, {
    id: existingPartial?.id,
    eventTypeId: targetEt.id,
    contactId,
    dealId,
    status,
    score,
    name,
    email,
    phone,
    answers,
    tags: leadTags,
    disqualifiedReason,
    grade: fin.grade,
    finalScore: fin.score,
    ruleMatches: scored.matches,
    source:
      existingPartial?.source && existingPartial.source !== "booking_page"
        ? existingPartial.source
        : sourceLabel,
  });

  // One alert per lead: a repeat submit of the same partial lead, or a lead the
  // embedding site already announced, does not ping again.
  const outcomeText =
    outcome === "thank_you"
      ? "no call — shown the alternative offer"
      : `booking page → ${targetEt.name}`;
  if (shouldAlert)
    await alertLead(deps, {
      kind: "lead",
      tier,
      et: targetEt,
      name,
      email,
      phone,
      answers,
      source: sourceLabel,
      outcome: outcomeText,
    });
  let followUpId: string | null = null;
  if (!hadFollowUp && outcome === "book") {
    followUpId = await createLeadFollowUp(getSettings(db), {
      tier,
      title: `${tier}-lead: follow up with ${name} (${targetEt.name})`,
      description: formatLeadAlert({
        kind: "lead",
        tier,
        et: targetEt,
        name,
        email,
        phone,
        answers,
        source: sourceLabel,
        outcome: outcomeText,
      }),
    });
    if (followUpId) markFollowUp(db, lead.id, followUpId);
  }

  const message =
    status === "disqualified"
      ? (targetEt.intake?.qualification?.disqualifyMessage ??
        "Unfortunately this session isn't the right fit right now.")
      : (targetEt.intake?.thankYouTitle ?? `Thanks, ${name}!`);
  return {
    lead,
    routedToSlug,
    disqualified: status === "disqualified",
    message,
    tier,
    outcome,
    followUpId,
  };
}

/** Remember the kanban follow-up on the lead (so a later booking does not add a second card). */
function markFollowUp(db: HubDb, leadId: string, taskId: string): void {
  try {
    const l = getLead(db, leadId);
    if (l && !l.tags.some((t) => t.startsWith("followup:")))
      saveLead(db, { id: leadId, tags: [...l.tags, `followup:${taskId}`.slice(0, 80)] });
  } catch {}
}

/**
 * Attach a freshly-booked appointment to its lead (the intake lead for the same
 * email + event type, any status) — or create one from the booking answers —
 * re-score it on the final answers, and queue AI qualification when the event
 * type has it on. Never throws: a booking is never lost over lead handling.
 */
function linkLeadOnBook(
  deps: SchedulerDeps,
  et: EventType,
  a: Appointment,
  email: string,
  sourceLabel: string | null = null,
): { aiLeadId: string | null; lead: import("./types.js").Lead | null; followUpExisted: boolean } {
  const { db } = deps;
  const none = { aiLeadId: null, lead: null, followUpExisted: false };
  try {
    const hasIntake = Boolean(et.intake?.qualification?.rules?.length || et.intake?.ai?.enabled);
    const existing =
      findLinkableLead(db, et.id, email, nowOf(deps)) ?? findPartialLead(db, et.id, email);
    if (!existing && !hasIntake) return none;
    const answers = { ...(existing?.answers ?? {}), ...a.answers };
    const scored = scoreRules(et.intake?.qualification ?? null, { answers, email });
    const ai = et.intake?.ai;
    const aiOn = Boolean(ai?.enabled && ai.mode !== "rules" && scored.grade !== "disqualified");
    const fin = finalGrade(scored, ai ?? null, null);
    const lead = saveLead(db, {
      id: existing?.id,
      eventTypeId: et.id,
      appointmentId: a.id,
      contactId: existing?.contactId ?? a.contactId,
      dealId: existing?.dealId ?? a.dealId,
      status: "booked",
      score: scored.score,
      name: a.name,
      email,
      phone: a.phone ?? existing?.phone ?? null,
      answers,
      tags: withTierTag(
        [
          ...(scored.tags.length ? scored.tags : (existing?.tags ?? [])).filter(
            (t) => !t.startsWith("followup:"),
          ),
          ...(existing?.tags ?? []).filter((t) => t.startsWith("followup:")),
        ],
        leadTier(fin.grade),
      ),
      disqualifiedReason: scored.disqualifiedReason,
      grade: fin.grade,
      finalScore: fin.score,
      ruleMatches: scored.matches,
      ai: aiOn ? pendingAi(null) : (existing?.ai ?? null),
      source:
        existing?.source && existing.source !== "booking_page"
          ? existing.source
          : (str(sourceLabel) ??
            existing?.source ??
            (a.source === "relay" ? "booking_page" : a.source)),
    });
    return {
      aiLeadId: aiOn ? lead.id : null,
      lead,
      followUpExisted: Boolean(existing?.tags.some((t) => t.startsWith("followup:"))),
    };
  } catch {
    // never lose a booking over lead linkage
    return none;
  }
}

// ── lifecycle ───────────────────────────────────────────────────────────────

function mustGet(db: HubDb, id: string): { a: Appointment; et: EventType } {
  const a = getAppointment(db, id);
  if (!a) throw new SchedulingError("appointment not found", "NOT_FOUND");
  const et = getEventType(db, a.eventTypeId);
  if (!et) throw new SchedulingError("event type missing", "NOT_FOUND");
  return { a, et };
}

/** Owner approves a pending request (event types with "requires confirmation"). */
export async function confirm(deps: SchedulerDeps, id: string): Promise<Appointment> {
  const { a, et } = mustGet(deps.db, id);
  if (a.status !== "pending") throw new SchedulingError(`appointment is ${a.status}`);
  deps.db
    .prepare("UPDATE sched_appointments SET status='confirmed',updated_at=? WHERE id=?")
    .run(nowOf(deps), id);
  const out = await writeCalendar(deps, et, getAppointment(deps.db, id)!, getSettings(deps.db));
  await notifyInvitee(deps, et, out, "confirmed");
  return out;
}

export async function decline(
  deps: SchedulerDeps,
  id: string,
  reason?: string | null,
): Promise<Appointment> {
  const { a, et } = mustGet(deps.db, id);
  if (a.status !== "pending") throw new SchedulingError(`appointment is ${a.status}`);
  deps.db
    .prepare(
      "UPDATE sched_appointments SET status='declined',cancel_reason=?,updated_at=? WHERE id=?",
    )
    .run(str(reason), nowOf(deps), id);
  const out = getAppointment(deps.db, id)!;
  await notifyInvitee(deps, et, out, "declined", str(reason) ?? "");
  return out;
}

export async function cancel(
  deps: SchedulerDeps,
  id: string,
  opts: { reason?: string | null; by: "invitee" | "owner" | "agent" },
): Promise<Appointment> {
  const { a, et } = mustGet(deps.db, id);
  if (!(HOLDING as readonly string[]).includes(a.status))
    throw new SchedulingError(`appointment is already ${a.status}`);
  deps.db
    .prepare(
      "UPDATE sched_appointments SET status='cancelled',cancel_reason=?,ics_sequence=ics_sequence+1,updated_at=? WHERE id=?",
    )
    .run(str(opts.reason)?.slice(0, 500) ?? null, nowOf(deps), id);
  if (a.calendarEventId && a.calendarId)
    await deps.calendar.deleteEvent(a.calendarId, a.calendarEventId).catch(() => undefined);
  const out = getAppointment(deps.db, id)!;
  if (a.contactId)
    logActivity(deps.db, {
      subjectType: "contact",
      subjectId: a.contactId,
      type: "meeting.cancelled",
      summary: `${et.name} cancelled by ${opts.by}`,
      actor: "scheduler",
      data: { appointmentId: id, reason: out.cancelReason },
    });
  await notifyInvitee(deps, et, out, "cancelled", out.cancelReason ?? "");
  await (deps.notify.leads ?? deps.notify.owner)
    .call(
      deps.notify,
      `❌ Cancelled (${opts.by}): ${et.name} — ${a.name}, ${formatInZone(a.startsAt, hostTz(deps.db, et, a.hostId))}${out.cancelReason ? `\nReason: ${out.cancelReason}` : ""}`,
    )
    .catch(() => false);
  return out;
}

export async function reschedule(
  deps: SchedulerDeps,
  id: string,
  opts: { startsAt: number; by: "invitee" | "owner" | "agent"; allowOutsideHours?: boolean },
): Promise<Appointment> {
  const { db } = deps;
  const { a, et } = mustGet(db, id);
  if (!(HOLDING as readonly string[]).includes(a.status))
    throw new SchedulingError(`appointment is ${a.status}`);
  const startsAt = Math.round(Number(opts.startsAt));
  if (startsAt === a.startsAt) return a;
  await refreshHosts(deps, [a.hostId]);
  const now = nowOf(deps);
  const dur = et.durationMin * 60_000;
  db.transaction(() => {
    // Our own calendar event shows up in free/busy at the old time — ignore it.
    const hosts = hostAvailability(db, et, now, {
      excludeAppointmentId: id,
      hostIds: [a.hostId],
      ignoreBusy: { start: a.startsAt, end: a.endsAt },
    });
    const ok = opts.allowOutsideHours
      ? startsAt > now &&
        !hosts[0]?.busy.some(
          (b) =>
            startsAt - et.bufferBeforeMin * 60_000 < b.end &&
            startsAt + dur + et.bufferAfterMin * 60_000 > b.start,
        )
      : computeSlots(et, hosts, { now, from: startsAt, to: startsAt }).some(
          (s) => s.startsAt === startsAt,
        );
    if (!ok) throw new SchedulingError("that time is not available", "UNAVAILABLE");
    db.prepare(
      `UPDATE sched_appointments SET starts_at=?,ends_at=?,block_start=?,block_end=?,ics_sequence=ics_sequence+1,
       rescheduled_from=COALESCE(rescheduled_from, ?),updated_at=? WHERE id=?`,
    ).run(
      startsAt,
      startsAt + dur,
      startsAt - et.bufferBeforeMin * 60_000,
      startsAt + dur + et.bufferAfterMin * 60_000,
      String(a.startsAt),
      now,
      id,
    );
    db.prepare("DELETE FROM sched_reminders_sent WHERE appointment_id=?").run(id);
  }).immediate();
  if (a.calendarEventId && a.calendarId)
    await deps.calendar
      .updateEvent(a.calendarId, a.calendarEventId, {
        startsAt,
        endsAt: startsAt + dur,
        timezone: hostTz(db, et, a.hostId),
      })
      .catch(() => undefined);
  const out = getAppointment(db, id)!;
  await notifyInvitee(deps, et, out, "rescheduled");
  await (deps.notify.leads ?? deps.notify.owner)
    .call(
      deps.notify,
      `🔁 Rescheduled (${opts.by}): ${et.name} — ${a.name}\n${formatInZone(a.startsAt, hostTz(db, et, a.hostId))} → ${formatInZone(startsAt, hostTz(db, et, a.hostId))}`,
    )
    .catch(() => false);
  return out;
}

export function setOutcome(db: HubDb, id: string, status: "no_show" | "completed"): Appointment {
  const a = getAppointment(db, id);
  if (!a) throw new SchedulingError("appointment not found", "NOT_FOUND");
  if (a.status !== "confirmed") throw new SchedulingError(`appointment is ${a.status}`);
  db.prepare("UPDATE sched_appointments SET status=?,updated_at=? WHERE id=?").run(
    status,
    Date.now(),
    id,
  );
  return getAppointment(db, id)!;
}

// ── reminders ───────────────────────────────────────────────────────────────

/**
 * Send due reminders: each event type's offsets (e.g. 24 h + 1 h) to the
 * invitee by email and to the owner on Telegram. Idempotent per
 * (appointment, offset, channel); late ticks inside a 30-minute grace still
 * send, older misses are skipped rather than sent stale.
 */
export async function remindersTick(deps: SchedulerDeps): Promise<{ sent: number }> {
  const { db } = deps;
  const now = nowOf(deps);
  const upcoming = db
    .prepare(
      "SELECT * FROM sched_appointments WHERE status='confirmed' AND starts_at>? AND starts_at<?",
    )
    .all(now, now + 15 * 86_400_000)
    .map((r) => rowToAppointment(r as Record<string, unknown>));
  const settings = getSettings(db);
  const seen = db.prepare(
    "SELECT 1 FROM sched_reminders_sent WHERE appointment_id=? AND kind=? AND channel=?",
  );
  const mark = db.prepare(
    "INSERT OR IGNORE INTO sched_reminders_sent(appointment_id,kind,channel,status,sent_at) VALUES(?,?,?,?,?)",
  );
  let sent = 0;
  for (const a of upcoming) {
    const et = getEventType(db, a.eventTypeId);
    if (!et) continue;
    for (const offset of et.reminders) {
      const due = a.startsAt - offset * 60_000;
      if (now < due || now > due + 30 * 60_000) continue;
      // Booked inside the reminder window (e.g. 2 h ahead with a 24 h reminder): the confirmation covers it.
      if (a.createdAt > due) continue;
      const kind = `m${offset}`;
      if (!seen.get(a.id, kind, "email")) {
        const ok = await notifyInvitee(deps, et, a, "reminder");
        mark.run(a.id, kind, "email", ok ? "sent" : "skipped", now);
        if (ok) sent++;
      }
      if (settings.telegramNotify && !seen.get(a.id, kind, "telegram")) {
        const ok = await deps.notify
          .owner(
            `⏰ In ${offset >= 60 ? `${Math.round(offset / 60)} h` : `${offset} min`}: ${et.name} with ${a.name}${a.joinUrl ? `\n${a.joinUrl}` : ""}`,
          )
          .catch(() => false);
        mark.run(a.id, kind, "telegram", ok ? "sent" : "skipped", now);
        if (ok) sent++;
      }
    }
  }
  return { sent };
}

// ── live deps ───────────────────────────────────────────────────────────────

export async function liveSchedulerDeps(db: HubDb): Promise<SchedulerDeps> {
  const [{ liveCalendarBackend, refreshGoogleConfigured }, { sendOne }, { sendTelegram }] =
    await Promise.all([
      import("./calendars.js"),
      import("../email/sender-loop.js"),
      import("./owner-telegram.js"),
    ]);
  await refreshGoogleConfigured();
  return {
    db,
    calendar: liveCalendarBackend(),
    notify: {
      async email(i) {
        const s = getSettings(db);
        if (!s.emailSender) return false;
        const r = await sendOne(db, {
          contactId: i.contactId,
          sender: s.emailSender,
          subject: i.subject,
          text: i.text,
          dealId: i.dealId ?? null,
          footer: false,
          actor: "scheduler",
        });
        return r.ok;
      },
      async owner(text) {
        if (!getSettings(db).telegramNotify) return false;
        return sendTelegram(text, fetch);
      },
      async leads(text) {
        const s = getSettings(db);
        if (!s.telegramNotify) return false;
        return sendTelegram(text, fetch);
      },
      async ownerDm(text) {
        if (!getSettings(db).telegramNotify) return false;
        return sendOwnerDm(text);
      },
    },
  };
}
