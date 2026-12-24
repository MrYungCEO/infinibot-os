/**
 * Business hub › Scheduling — the admin for InfiniBot's built-in booking
 * system (event types, weekly availability + date overrides, appointments,
 * calendar conflict checks and the public booking link / Netlify relay).
 *
 * Everything reads `hub.scheduling.overview` once and mutates through the
 * `hub.scheduling.*` RPCs (cache prefix "sched"). Times are shown in the
 * owner's default schedule time zone, never the browser's.
 *
 * Relay secrets returned by `hub.scheduling.relay.setup` live only in the
 * open modal's state; closing it drops them and nothing is ever logged.
 */

import { html, nothing, type TemplateResult } from "lit";
import type { BusinessHubApp } from "../app";
import { relTime } from "../format";
import { icons } from "../icons";
import { emptyState, errorCard, kpi, modal, skeletonKpis, skeletonRows } from "./ui";
import {
  renderAiPanel,
  renderLeadQualification,
  renderQualificationBuilder,
  rulesForSave,
  type AiConfig,
  type LeadAi,
  type LeadGrade,
  type QQualification,
} from "./scheduling-qualify";

// ── contract (mirrors src/business-hub/scheduling/types.ts) ─────────────────
type TimeWindow = { start: string; end: string };
type DayKey = "0" | "1" | "2" | "3" | "4" | "5" | "6";
type Schedule = { id: string; name: string; timezone: string; weekly: Partial<Record<DayKey, TimeWindow[]>>; overrides: Record<string, TimeWindow[]>; isDefault: boolean };
type Host = { id: string; name: string; email?: string | null; scheduleId?: string | null };
type LocationKind = "google_meet" | "zoom" | "custom_link" | "phone" | "in_person" | "none";
type QuestionType =
  | "text"
  | "textarea"
  | "email"
  | "phone"
  | "select"
  | "multiselect"
  | "checkbox"
  | "number"
  | "currency"
  | "date"
  | "consent";
type ShowIf = { questionId: string; equals?: string; in?: string[]; contains?: string };
type Question = {
  id: string;
  label: string;
  type: QuestionType;
  required?: boolean;
  options?: string[];
  placeholder?: string;
  showIf?: ShowIf | null;
  consentText?: string;
  currency?: string;
};
type Qualification = QQualification;
type RoutingRule = { questionId: string; op: "eq" | "in" | "contains"; value: string | string[]; toEventSlug: string; action?: "route" | "thank_you" };
type AltOffer = { title: string; body: string | null; ctaLabel: string; ctaUrl: string; secondaryLabel?: string | null; secondaryUrl?: string | null };
const NO_CALL = "__thank_you__";
type IntakeConfig = {
  enabled: boolean;
  qualification: Qualification | null;
  routing: RoutingRule[];
  thankYouTitle?: string | null;
  thankYouBody?: string | null;
  capturePartialLeads: boolean;
  ai?: AiConfig | null;
  altOffer?: AltOffer | null;
};
type EventType = {
  id: string;
  slug: string;
  name: string;
  description: string;
  status: "active" | "disabled";
  visibility: "public" | "secret";
  durationMin: number;
  bufferBeforeMin: number;
  bufferAfterMin: number;
  minNoticeMin: number;
  horizonDays: number;
  slotStepMin: number;
  dailyLimit: number | null;
  weeklyLimit: number | null;
  scheduleId: string | null;
  hosts: Host[];
  assignment: "single" | "round_robin";
  location: { kind: LocationKind; value?: string | null };
  questions: Question[];
  intake: IntakeConfig | null;
  requiresConfirmation: boolean;
  reminders: number[];
  color: string | null;
  coverImage?: string | null;
};
type ApptStatus = "pending" | "confirmed" | "cancelled" | "declined" | "rescheduled" | "no_show" | "completed";
type Appointment = {
  id: string;
  eventTypeId: string;
  hostId: string;
  status: ApptStatus;
  startsAt: number;
  endsAt: number;
  timezone: string;
  name: string;
  email: string;
  phone: string | null;
  answers: Record<string, string>;
  notes: string | null;
  joinUrl: string | null;
  source: string;
  cancelReason: string | null;
};
type Calendar = { id: string; kind: "google" | "ics"; label: string; ref: string; checkConflicts: boolean; writeEvents: boolean; lastSyncAt: number | null; lastError: string | null };
type Settings = {
  publicBaseUrl: string | null;
  defaultCallLink: string | null;
  zoomLink: string | null;
  ownerName: string;
  ownerEmail: string | null;
  telegramNotify: boolean;
  emailInvitees: boolean;
  emailSender: { senderId?: string; kind?: string; accountId?: string } | null;
};
type Relay = { enabled: boolean; url: string | null; configured: boolean; fingerprint: string | null; lastPullAt: number | null; lastPublishAt: number | null; lastError: string | null; pollSeconds: number };
type LeadStatus = "partial" | "qualified" | "disqualified" | "booked";
type Lead = {
  id: string;
  eventTypeId: string;
  appointmentId: string | null;
  status: LeadStatus;
  score: number;
  name: string;
  email: string;
  phone: string | null;
  answers: Record<string, string>;
  tags: string[];
  disqualifiedReason: string | null;
  grade?: LeadGrade | null;
  finalScore?: number | null;
  ruleMatches?: Array<{ label: string; points: number; disqualify?: boolean }>;
  ai?: LeadAi | null;
  createdAt: number;
};
type Overview = {
  settings: Settings;
  eventTypes: EventType[];
  schedules: Schedule[];
  calendars: Calendar[];
  appointments: Appointment[];
  pending: number;
  googleConnected: boolean;
  relay: Relay;
  links: { root: string | null; eventTypes: Array<{ slug: string; url: string | null; embed: string | null }> };
  checklist: Array<{ id: string; done: boolean; label: string }>;
  leads?: { total: number; qualified: number; partial: number; recent: Lead[] };
};
type Slot = { startsAt: number; endsAt: number; hostIds: string[] };
type Sender = { id: string; kind: string; label: string; fromEmail?: string | null; accountId?: string | null };

type Tab = "appointments" | "events" | "leads" | "availability" | "calendars" | "public";
const TABS: Array<{ id: Tab; label: string; icon: keyof typeof icons }> = [
  { id: "appointments", label: "Appointments", icon: "bookings" },
  { id: "events", label: "Event types", icon: "file" },
  { id: "leads", label: "Leads", icon: "target" },
  { id: "availability", label: "Availability", icon: "clock" },
  { id: "calendars", label: "Calendars", icon: "refresh" },
  { id: "public", label: "Public link & relay", icon: "globe" },
];

const KEY = "sched";
const DAY_ORDER: DayKey[] = ["1", "2", "3", "4", "5", "6", "0"];
const DAY_NAME: Record<DayKey, string> = { "0": "Sunday", "1": "Monday", "2": "Tuesday", "3": "Wednesday", "4": "Thursday", "5": "Friday", "6": "Saturday" };
const LOCATION_LABEL: Record<LocationKind, string> = {
  google_meet: "Google Meet",
  zoom: "Zoom",
  custom_link: "Custom link",
  phone: "Phone",
  in_person: "In person",
  none: "None",
};
const QUESTION_LABEL: Record<QuestionType, string> = {
  text: "Short text",
  textarea: "Long text",
  email: "Email",
  phone: "Phone",
  select: "Choice (one)",
  multiselect: "Choice (several)",
  checkbox: "Checkbox",
  number: "Number",
  currency: "Currency amount",
  date: "Date",
  consent: "Consent checkbox",
};
const STATUS_LABEL: Record<ApptStatus, string> = {
  pending: "Needs approval",
  confirmed: "Confirmed",
  cancelled: "Cancelled",
  declined: "Declined",
  rescheduled: "Rescheduled",
  no_show: "No-show",
  completed: "Completed",
};
const STATUS_CLS: Record<ApptStatus, string> = { pending: "warn", confirmed: "ok", cancelled: "bad", declined: "bad", rescheduled: "", no_show: "bad", completed: "gold" };

// ── helpers ─────────────────────────────────────────────────────────────────
type Ui = Record<string, unknown>;
const ui = (h: BusinessHubApp) => h.ui as Ui;

function browserTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function safeTz(tz: string | null | undefined): string {
  if (!tz) return browserTz();
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return tz;
  } catch {
    return browserTz();
  }
}

function timeIn(ms: number, tz: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", timeZone: tz }).format(ms);
}

function dayIn(ms: number, tz: string, long = true): string {
  return new Intl.DateTimeFormat(undefined, { weekday: long ? "long" : "short", month: "short", day: "numeric", timeZone: tz }).format(ms);
}

/** "YYYY-MM-DD" of `ms` in `tz` (used to group and to label "Today"). */
function isoDayIn(ms: number, tz: string): string {
  const p = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: tz }).formatToParts(ms);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
  return `${g("year")}-${g("month")}-${g("day")}`;
}

function dayHeading(ms: number, tz: string): string {
  const d = isoDayIn(ms, tz);
  if (d === isoDayIn(Date.now(), tz)) return `Today · ${dayIn(ms, tz)}`;
  if (d === isoDayIn(Date.now() + 86_400_000, tz)) return `Tomorrow · ${dayIn(ms, tz)}`;
  return dayIn(ms, tz);
}

function minutesLabel(m: number): string {
  if (m >= 1440 && m % 1440 === 0) return `${m / 1440} day${m === 1440 ? "" : "s"}`;
  if (m >= 60 && m % 60 === 0) return `${m / 60} h`;
  if (m >= 60) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return `${m} min`;
}

function timeZones(current: string[]): string[] {
  let list: string[] = [];
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    list = fn ? fn("timeZone") : [];
  } catch {
    list = [];
  }
  const set = new Set([...list, ...current.filter(Boolean), browserTz(), "UTC"]);
  return [...set].sort();
}

async function copy(h: BusinessHubApp, text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    h.showToast(`${what} copied`);
  } catch {
    h.showToast("Copy failed — select the text and copy it manually.", true);
  }
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function closeModal(h: BusinessHubApp) {
  h.ui.modal = null;
  h.refresh();
}

function modalKind(h: BusinessHubApp): string | null {
  const m = h.ui.modal as { kind?: unknown } | null | undefined;
  return m && typeof m === "object" && typeof m.kind === "string" && m.kind.startsWith("sch-") ? m.kind : null;
}

function defaultSchedule(o: Overview): Schedule | null {
  return o.schedules.find((s) => s.isDefault) ?? o.schedules[0] ?? null;
}

function ownerTz(o: Overview): string {
  return safeTz(defaultSchedule(o)?.timezone);
}

function setTab(h: BusinessHubApp, tab: Tab) {
  h.ui.schTab = tab;
  h.refresh();
}

function num(v: string, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// ── slot picker (shared by "New booking" and "Reschedule") ──────────────────
function slotPicker(h: BusinessHubApp, eventTypeId: string | null): TemplateResult {
  if (!eventTypeId) return html`<p class="faint small">Pick an event type to see open times.</p>`;
  const st = h.load<{ timezone: string; slots: Slot[] }>(`${KEY}.slots.${eventTypeId}`, "hub.scheduling.slots", { eventType: eventTypeId, max: 120 }, { maxAgeMs: 20_000 });
  if (st.loading) return html`<div class="sch-slot-grid">${Array.from({ length: 8 }, () => html`<div class="sk" style="height:38px"></div>`)}</div>`;
  if (st.error) return html`<div class="sch-note bad" role="alert">${st.error}</div>`;
  const tz = safeTz(st.data?.timezone);
  const slots = st.data?.slots ?? [];
  if (!slots.length)
    return html`<div class="sch-note">No open times in this event type's booking window. Widen its availability or horizon, or check calendar conflicts.</div>`;
  const days = new Map<string, Slot[]>();
  for (const s of slots) {
    const k = isoDayIn(s.startsAt, tz);
    days.set(k, [...(days.get(k) ?? []), s]);
  }
  const keys = [...days.keys()];
  const picked = ui(h).schPick as number | undefined;
  const day = String(ui(h).schPickDay ?? (picked ? isoDayIn(picked, tz) : keys[0]));
  const activeDay = days.has(day) ? day : keys[0];
  const list = days.get(activeDay) ?? [];
  return html`<div class="sch-picker">
    <div class="sch-picker-tz faint small">${icons.globe()} Times in ${tz}</div>
    <div class="sch-day-strip" role="group" aria-label="Day">
      ${keys.map((k) => {
        const first = days.get(k)![0];
        return html`<button type="button" class="sch-day-chip" aria-pressed=${k === activeDay} @click=${() => { h.ui.schPickDay = k; h.refresh(); }}>
          <small>${new Intl.DateTimeFormat(undefined, { weekday: "short", timeZone: tz }).format(first.startsAt)}</small>
          <b>${new Intl.DateTimeFormat(undefined, { day: "numeric", timeZone: tz }).format(first.startsAt)}</b>
          <small>${new Intl.DateTimeFormat(undefined, { month: "short", timeZone: tz }).format(first.startsAt)}</small>
        </button>`;
      })}
    </div>
    <div class="sch-slot-grid" role="radiogroup" aria-label="Start time">
      ${list.map((s) => html`<button type="button" role="radio" class="sch-slot" aria-checked=${picked === s.startsAt} @click=${() => { h.ui.schPick = s.startsAt; h.ui.schPickDay = activeDay; h.refresh(); }}>${timeIn(s.startsAt, tz)}</button>`)}
    </div>
  </div>`;
}

// ── top: KPIs, checklist, public links ──────────────────────────────────────
function renderTop(h: BusinessHubApp, o: Overview): TemplateResult {
  const now = Date.now();
  const live = o.appointments.filter((a) => a.endsAt > now);
  const confirmed = live.filter((a) => a.status === "confirmed").length;
  const week = live.filter((a) => (a.status === "confirmed" || a.status === "pending") && a.startsAt < now + 7 * 86_400_000).length;
  const active = o.eventTypes.filter((e) => e.status === "active").length;
  const done = o.checklist.filter((c) => c.done).length;
  const allDone = done === o.checklist.length;
  const linkFor = new Map(o.links.eventTypes.map((l) => [l.slug, l]));
  const publicTypes = o.eventTypes.filter((e) => e.status === "active");
  const stepTab: Record<string, Tab> = { event_type: "events", calendar: "calendars", public_url: "public", email: "public", owner_email: "public" };
  return html`
    <div class="kpis k4">
      ${kpi({ label: "Upcoming confirmed", value: String(confirmed), foot: "next 60 days", onClick: () => { h.ui.schFilter = "upcoming"; setTab(h, "appointments"); } })}
      ${kpi({ label: "Pending approval", value: String(o.pending), foot: o.pending ? "waiting on you" : "nothing waiting", onClick: () => { h.ui.schFilter = "pending"; setTab(h, "appointments"); } })}
      ${kpi({ label: "Next 7 days", value: String(week), foot: "confirmed + pending" })}
      ${kpi({ label: "Event types", value: String(active), foot: `${o.eventTypes.length - active} disabled`, onClick: () => setTab(h, "events") })}
    </div>
    <div class="sch-top">
      <section class="glass card" aria-labelledby="sch-setup-h">
        <div class="card-head">
          <div><div class="eyebrow">Setup checklist</div><h2 id="sch-setup-h">${allDone ? "Booking is fully set up" : `${done} of ${o.checklist.length} done`}</h2></div>
          <span class="chip ${allDone ? "ok" : "gold"}">${Math.round((done / Math.max(1, o.checklist.length)) * 100)}%</span>
        </div>
        <div class="progress" aria-hidden="true"><i style="width:${(done / Math.max(1, o.checklist.length)) * 100}%"></i></div>
        <div class="sch-steps">
          ${o.checklist.map((c) => html`<button class="step ${c.done ? "done" : ""}" @click=${() => setTab(h, stepTab[c.id] ?? "public")}>
            <span class="tick" aria-hidden="true">${c.done ? "✓" : ""}</span>
            <span class="sch-step-label">${c.label}<span class="sr-only">${c.done ? " (done)" : " (to do)"}</span></span>
          </button>`)}
        </div>
      </section>
      <section class="glass card" aria-labelledby="sch-links-h">
        <div class="card-head">
          <div><div class="eyebrow">Public booking links</div><h2 id="sch-links-h">${o.links.root ? "Share or embed" : "Not published yet"}</h2></div>
          ${o.links.root ? html`<a class="btn sm" href=${o.links.root} target="_blank" rel="noreferrer">Open page ${icons.arrowRight()}</a>` : nothing}
        </div>
        ${!o.links.root
          ? html`<p class="muted small sch-flat">Invitees need a public address to book you. Set up the Netlify relay (recommended) or enter this instance's public URL.</p>
              <button class="btn primary" @click=${() => setTab(h, "public")}>${icons.globe()} Set up the public link</button>`
          : !publicTypes.length
            ? html`<p class="muted small sch-flat">Your page is live at <span class="mono">${o.links.root}</span> but there is nothing to book yet.</p>
                <button class="btn primary" @click=${() => { openEditor(h, null, o); }}>${icons.plus()} Create an event type</button>`
            : html`<div class="sch-links">
                ${publicTypes.map((et) => {
                  const l = linkFor.get(et.slug);
                  return html`<div class="sch-link">
                    <div class="sch-link-head"><span class="sch-swatch" style="--c:${et.color ?? "var(--bh-gold)"}"></span><b>${et.name}</b>${et.visibility === "secret" ? html`<span class="chip">Secret link</span>` : nothing}</div>
                    ${l?.url
                      ? html`<div class="copy-url sch-copy"><code title=${l.url}>${l.url}</code>
                          <button class="btn sm" aria-label="Copy link for ${et.name}" @click=${() => copy(h, l.url!, "Link")}>${icons.copy()} Link</button>
                          ${l.embed ? html`<button class="btn sm ghost" aria-label="Copy embed code for ${et.name}" @click=${() => copy(h, l.embed!, "Embed code")}>${icons.file()} Embed</button>` : nothing}
                        </div>`
                      : html`<span class="faint small">Link appears after the next refresh.</span>`}
                  </div>`;
                })}
              </div>`}
      </section>
    </div>`;
}

// ── appointments ────────────────────────────────────────────────────────────
function apptRow(h: BusinessHubApp, a: Appointment, et: EventType | undefined, tz: string): TemplateResult {
  const now = Date.now();
  const started = a.startsAt <= now;
  const answers = Object.entries(a.answers ?? {}).filter(([, v]) => v);
  const qLabel = (id: string) => et?.questions.find((q) => q.id === id)?.label ?? id;
  return html`<article class="sch-appt ${a.status}" aria-label="${a.name}, ${timeIn(a.startsAt, tz)}">
    <div class="sch-appt-time">
      <time datetime=${new Date(a.startsAt).toISOString()}>${timeIn(a.startsAt, tz)}</time>
      <small>${timeIn(a.endsAt, tz)}</small>
    </div>
    <div class="sch-appt-main">
      <div class="sch-appt-title"><span class="sch-swatch" style="--c:${et?.color ?? "var(--bh-gold)"}"></span><b>${a.name}</b><span class="chip ${STATUS_CLS[a.status]}">${STATUS_LABEL[a.status]}</span></div>
      <small><a href="mailto:${a.email}">${a.email}</a>${a.phone ? html` · ${a.phone}` : nothing} · ${et?.name ?? "Deleted event type"}${a.source === "agent" ? " · booked by an agent" : a.source === "admin" ? " · added by you" : ""}</small>
      ${a.timezone && a.timezone !== tz ? html`<small class="faint">Their time: ${timeIn(a.startsAt, safeTz(a.timezone))} (${a.timezone})</small>` : nothing}
      ${answers.length || a.notes
        ? html`<details class="sch-answers"><summary>Answers${a.notes ? " & notes" : ""}</summary>
            <dl class="kv">${answers.map(([k, v]) => html`<dt>${qLabel(k)}</dt><dd>${v}</dd>`)}${a.notes ? html`<dt>Notes</dt><dd>${a.notes}</dd>` : nothing}</dl>
          </details>`
        : nothing}
      ${a.cancelReason ? html`<small class="faint">Reason: ${a.cancelReason}</small>` : nothing}
    </div>
    <div class="sch-actions">
      ${a.joinUrl && (a.status === "confirmed" || a.status === "pending") ? html`<a class="btn sm" href=${a.joinUrl} target="_blank" rel="noreferrer">${icons.link()} Join</a>` : nothing}
      ${a.status === "pending"
        ? html`<button class="btn sm primary" @click=${() => h.act("hub.scheduling.appointments.confirm", { id: a.id }, `Approved — ${a.name} is confirmed`, KEY)}>${icons.check()} Approve</button>
            <button class="btn sm danger" @click=${() => { h.ui.modal = { kind: "sch-decline", appt: a }; h.refresh(); }}>Decline</button>`
        : nothing}
      ${a.status === "confirmed" && !started
        ? html`<button class="btn sm" @click=${() => { h.ui.modal = { kind: "sch-reschedule", appt: a }; h.ui.schPick = undefined; h.ui.schPickDay = undefined; h.refresh(); }}>${icons.clock()} Reschedule</button>
            <button class="btn sm ghost danger" @click=${() => { h.ui.modal = { kind: "sch-cancel", appt: a }; h.refresh(); }}>Cancel</button>`
        : nothing}
      ${a.status === "confirmed" && started
        ? html`<button class="btn sm" @click=${() => h.act("hub.scheduling.appointments.outcome", { id: a.id, status: "completed" }, "Marked completed", KEY)}>${icons.check()} Completed</button>
            <button class="btn sm ghost danger" @click=${() => h.act("hub.scheduling.appointments.outcome", { id: a.id, status: "no_show" }, "Marked no-show", KEY)}>No-show</button>`
        : nothing}
    </div>
  </article>`;
}

function renderAppointments(h: BusinessHubApp, o: Overview): TemplateResult {
  const tz = ownerTz(o);
  const now = Date.now();
  const filter = String(ui(h).schFilter ?? "upcoming") as "upcoming" | "pending" | "past" | "all";
  const ets = new Map(o.eventTypes.map((e) => [e.id, e]));
  let rows: Appointment[] = [];
  let loadingPast = false;
  let pastError: string | null = null;
  if (filter === "past") {
    const past = h.load<{ appointments: Appointment[] }>(`${KEY}.past`, "hub.scheduling.appointments.list", { from: now - 30 * 86_400_000, to: now, limit: 300 });
    loadingPast = past.loading;
    pastError = past.error;
    rows = (past.data?.appointments ?? []).filter((a) => a.startsAt <= now).sort((x, y) => y.startsAt - x.startsAt);
  } else {
    rows = o.appointments
      .filter((a) => (filter === "all" ? true : filter === "pending" ? a.status === "pending" : (a.status === "pending" || a.status === "confirmed") && a.endsAt > now))
      .sort((x, y) => x.startsAt - y.startsAt);
  }
  const groups = new Map<string, Appointment[]>();
  for (const a of rows) {
    const k = isoDayIn(a.startsAt, tz);
    groups.set(k, [...(groups.get(k) ?? []), a]);
  }
  const canBook = o.eventTypes.some((e) => e.status === "active");
  const FILTERS: Array<{ id: typeof filter; label: string }> = [
    { id: "upcoming", label: "Upcoming" },
    { id: "pending", label: `Needs approval${o.pending ? ` · ${o.pending}` : ""}` },
    { id: "all", label: "All (60 days)" },
    { id: "past", label: "Past 30 days" },
  ];
  return html`<section class="glass card">
    <div class="section-head">
      <div><div class="eyebrow">Appointments</div><h2>Your agenda</h2><small class="faint">Times in ${tz}</small></div>
      <div class="row sch-wrap">
        <div class="chips" role="group" aria-label="Filter appointments">
          ${FILTERS.map((f) => html`<button class="chip" aria-pressed=${filter === f.id} @click=${() => { h.ui.schFilter = f.id; h.refresh(); }}>${f.label}</button>`)}
        </div>
        <button class="btn primary" ?disabled=${!canBook} title=${canBook ? "Add a booking yourself" : "Create an active event type first"} @click=${() => { h.ui.modal = { kind: "sch-book" }; h.ui.schPick = undefined; h.ui.schPickDay = undefined; h.ui.schBookEt = o.eventTypes.find((e) => e.status === "active")?.id; h.refresh(); }}>${icons.plus()} New booking</button>
      </div>
    </div>
    ${pastError ? errorCard(h, pastError, `${KEY}.past`) : nothing}
    ${loadingPast
      ? skeletonRows(4)
      : groups.size
        ? [...groups.values()].map((list) => html`<div class="sch-day"><h3>${dayHeading(list[0].startsAt, tz)}<span class="faint"> · ${list.length}</span></h3>${list.map((a) => apptRow(h, a, ets.get(a.eventTypeId), tz))}</div>`)
        : emptyState({
            inline: true,
            icon: "bookings",
            title: filter === "pending" ? "Nothing waiting for approval" : filter === "past" ? "No appointments in the last 30 days" : "No upcoming appointments",
            text: !canBook
              ? "Create an event type, then share its public link — bookings land here."
              : !o.links.root
                ? "Your event types are ready but not published. Set up the public link so people can book you."
                : "Share your booking link, or add a booking yourself.",
            actions: !canBook
              ? [{ label: "Create event type", primary: true, run: () => openEditor(h, null, o) }]
              : !o.links.root
                ? [{ label: "Set up public link", primary: true, run: () => setTab(h, "public") }]
                : [{ label: "New booking", primary: true, run: () => { h.ui.modal = { kind: "sch-book" }; h.ui.schPick = undefined; h.ui.schPickDay = undefined; h.ui.schBookEt = o.eventTypes.find((e) => e.status === "active")?.id; h.refresh(); } }],
          })}
  </section>`;
}

function renderApptModal(h: BusinessHubApp, o: Overview): TemplateResult | typeof nothing {
  const m = h.ui.modal as { kind: string; appt?: Appointment } | null;
  const kind = modalKind(h);
  if (!kind || !m) return nothing;
  const tz = ownerTz(o);
  const a = m.appt;
  if (kind === "sch-reschedule" && a) {
    const pick = ui(h).schPick as number | undefined;
    return modal(
      h,
      `Reschedule ${a.name}`,
      html`<p class="muted small sch-flat">Currently ${dayIn(a.startsAt, tz)} at ${timeIn(a.startsAt, tz)}. ${a.email} gets an updated invite.</p>${slotPicker(h, a.eventTypeId)}`,
      html`<button class="btn" @click=${() => closeModal(h)}>Keep current time</button>
        <button class="btn primary" ?disabled=${!pick} @click=${async () => {
          const r = await h.act("hub.scheduling.appointments.reschedule", { id: a.id, startsAt: pick }, "Rescheduled — the invitee was notified", KEY);
          if (r) closeModal(h);
        }}>${icons.check()} Move to ${pick ? timeIn(pick, tz) : "…"}</button>`,
      true,
    );
  }
  if ((kind === "sch-cancel" || kind === "sch-decline") && a) {
    const decline = kind === "sch-decline";
    return modal(
      h,
      decline ? `Decline ${a.name}'s request` : `Cancel ${a.name}'s booking`,
      html`<p class="muted small sch-flat">${dayIn(a.startsAt, tz)} at ${timeIn(a.startsAt, tz)}. The time slot opens up again and ${a.email} is told.</p>
        <div class="form-grid"><label>Reason (optional, shared with the invitee)<textarea class="input area sm" id="sch-reason" placeholder=${decline ? "e.g. Not a fit for this call" : "e.g. Something came up — please pick a new time"}></textarea></label></div>`,
      html`<button class="btn" @click=${() => closeModal(h)}>Back</button>
        <button class="btn danger" @click=${async () => {
          const reason = h.renderRoot.querySelector<HTMLTextAreaElement>("#sch-reason")?.value.trim() || undefined;
          const r = await h.act(decline ? "hub.scheduling.appointments.decline" : "hub.scheduling.appointments.cancel", { id: a.id, reason }, decline ? "Request declined" : "Booking cancelled", KEY);
          if (r) closeModal(h);
        }}>${decline ? "Decline request" : "Cancel booking"}</button>`,
    );
  }
  if (kind === "sch-book") {
    const active = o.eventTypes.filter((e) => e.status === "active");
    const etId = String(ui(h).schBookEt ?? active[0]?.id ?? "");
    const pick = ui(h).schPick as number | undefined;
    return modal(
      h,
      "New booking",
      html`<form id="sch-book-form" class="stack" @submit=${(e: Event) => e.preventDefault()}>
        <div class="form-grid"><label>Event type
          <select class="input" name="eventType" @change=${(e: Event) => { h.ui.schBookEt = (e.target as HTMLSelectElement).value; h.ui.schPick = undefined; h.ui.schPickDay = undefined; h.refresh(); }}>
            ${active.map((et) => html`<option value=${et.id} ?selected=${et.id === etId}>${et.name} · ${et.durationMin} min</option>`)}
          </select></label></div>
        ${slotPicker(h, etId || null)}
        <div class="form-grid two">
          <label>Name<input class="input" name="name" required autocomplete="off"></label>
          <label>Email<input class="input" name="email" type="email" required autocomplete="off"></label>
        </div>
        <div class="form-grid"><label>Notes (optional)<textarea class="input area sm" name="notes"></textarea></label></div>
        <label class="checkline"><input type="checkbox" name="notify" checked> Email the invitee a confirmation + calendar invite</label>
      </form>`,
      html`<button class="btn" @click=${() => closeModal(h)}>Cancel</button>
        <button class="btn primary" ?disabled=${!pick} @click=${async () => {
          const form = h.renderRoot.querySelector<HTMLFormElement>("#sch-book-form");
          if (!form || !form.reportValidity() || !pick) return;
          const fd = new FormData(form);
          const r = await h.act("hub.scheduling.appointments.book", {
            eventType: etId,
            startsAt: pick,
            name: String(fd.get("name") ?? "").trim(),
            email: String(fd.get("email") ?? "").trim(),
            notes: String(fd.get("notes") ?? "").trim() || undefined,
            notifyInvitee: fd.get("notify") === "on",
          }, "Booked", KEY);
          if (r) closeModal(h);
        }}>${icons.check()} Book${pick ? ` ${timeIn(pick, tz)}` : ""}</button>`,
      true,
    );
  }
  return nothing;
}

// ── event types ─────────────────────────────────────────────────────────────
function blankEventType(o: Overview): EventType {
  return {
    id: "",
    slug: "",
    name: "",
    description: "",
    status: "active",
    visibility: "public",
    durationMin: 30,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    minNoticeMin: 240,
    horizonDays: 30,
    slotStepMin: 30,
    dailyLimit: null,
    weeklyLimit: null,
    scheduleId: null,
    hosts: [],
    assignment: "single",
    location: { kind: o.googleConnected ? "google_meet" : o.settings.zoomLink ? "zoom" : "custom_link", value: null },
    questions: [],
    intake: null,
    requiresConfirmation: false,
    reminders: [1440, 60],
    color: null,
  };
}

function blankIntake(): IntakeConfig {
  return { enabled: true, qualification: null, routing: [], thankYouTitle: null, thankYouBody: null, capturePartialLeads: true };
}

function renderQualification(h: BusinessHubApp, d: EventType): TemplateResult {
  return renderQualificationBuilder(h, d as never, () => {
    d.intake = d.intake ?? blankIntake();
  });
}

function renderRouting(h: BusinessHubApp, d: EventType, o: Overview): TemplateResult {
  const routing = d.intake?.routing ?? [];
  const setR = (r: RoutingRule[]) => {
    d.intake = { ...(d.intake ?? blankIntake()), routing: r };
    h.refresh();
  };
  return html`<details class="sch-q-cond sch-mt">
    <summary class="faint small">Answer-based routing ${routing.length ? html`<span class="chip gold">${routing.length}</span>` : nothing}</summary>
    <div class="sch-q-cond-body stack">
      <p class="faint small">Send the invitee to a different event type when their answer matches.</p>
      ${routing.map((r, i) => html`<div class="sch-rule">
        <label><span class="sr-only">Question</span><select class="input" @change=${(e: Event) => { r.questionId = (e.target as HTMLSelectElement).value; h.refresh(); }}>
          <option value="">Pick question…</option>
          ${d.questions.map((x) => html`<option value=${x.id} ?selected=${r.questionId === x.id}>${x.label || x.id}</option>`)}
        </select></label>
        <label><span class="sr-only">Operator</span><select class="input" @change=${(e: Event) => { r.op = (e.target as HTMLSelectElement).value as RoutingRule["op"]; h.refresh(); }}>
          <option value="eq" ?selected=${r.op === "eq"}>equals</option><option value="in" ?selected=${r.op === "in"}>is one of (comma)</option><option value="contains" ?selected=${r.op === "contains"}>contains (multi)</option>
        </select></label>
        <label><span class="sr-only">Value</span><input class="input" .value=${Array.isArray(r.value) ? r.value.join(",") : String(r.value)} @input=${(e: Event) => { r.value = r.op === "in" ? (e.target as HTMLInputElement).value.split(",").map((x) => x.trim()).filter(Boolean) : (e.target as HTMLInputElement).value; }}></label>
        <label><span class="sr-only">Route to</span><select class="input" @change=${(e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v === NO_CALL) { r.action = "thank_you"; r.toEventSlug = ""; } else { r.action = "route"; r.toEventSlug = v; } h.refresh(); }}>
          <option value="">Pick event…</option>
          <option value=${NO_CALL} ?selected=${r.action === "thank_you"}>No call — show the no-call offer</option>
          ${o.eventTypes.filter((x) => x.id !== d.id).map((x) => html`<option value=${x.slug} ?selected=${r.toEventSlug === x.slug}>${x.name} · /${x.slug}</option>`)}
        </select></label>
        <button type="button" class="btn sm ghost danger" aria-label="Remove routing rule ${i + 1}" @click=${() => setR(routing.filter((x) => x !== r))}>${icons.x()}</button>
      </div>`)}
      <div><button type="button" class="btn sm" @click=${() => setR([...routing, { questionId: "", op: "eq", value: "", toEventSlug: "" }])}>${icons.plus()} Add routing rule</button></div>
      ${routing.some((r) => r.action === "thank_you") ? renderAltOffer(h, d) : nothing}
    </div>
  </details>`;
}

/** The no-call offer shown instead of a calendar (routing rules with "No call"). */
function renderAltOffer(h: BusinessHubApp, d: EventType): TemplateResult {
  const a: AltOffer = d.intake?.altOffer ?? { title: "", body: null, ctaLabel: "", ctaUrl: "" };
  const set = (k: keyof AltOffer, v: string) => {
    d.intake = { ...(d.intake ?? blankIntake()), altOffer: { ...a, [k]: v } };
  };
  return html`<div class="stack sch-mt">
    <p class="faint small">No-call offer — shown instead of a calendar when a "No call" rule matches.</p>
    <div class="form-grid">
      <label>Headline<input class="input" .value=${a.title} placeholder="Start with InfiniBot Cloud" @input=${(e: Event) => set("title", (e.target as HTMLInputElement).value)}></label>
      <label>Button label<input class="input" .value=${a.ctaLabel} placeholder="Try it now" @input=${(e: Event) => set("ctaLabel", (e.target as HTMLInputElement).value)}></label>
      <label>Button link (https)<input class="input" .value=${a.ctaUrl} placeholder="https://…" @input=${(e: Event) => set("ctaUrl", (e.target as HTMLInputElement).value)}></label>
    </div>
    <label>Message<textarea class="input area sm" .value=${a.body ?? ""} @input=${(e: Event) => set("body", (e.target as HTMLTextAreaElement).value)}></textarea></label>
  </div>`;
}

function openEditor(h: BusinessHubApp, et: EventType | null, o: Overview) {
  h.ui.schDraft = et ? clone(et) : blankEventType(o);
  h.ui.modal = { kind: "sch-editor" };
  h.refresh();
}

function renderEventTypes(h: BusinessHubApp, o: Overview): TemplateResult {
  const linkFor = new Map(o.links.eventTypes.map((l) => [l.slug, l]));
  const schedName = (id: string | null) => (id ? o.schedules.find((s) => s.id === id)?.name : null) ?? `${defaultSchedule(o)?.name ?? "Default"} (default)`;
  return html`<div class="section-head">
      <div><div class="eyebrow">Event types</div><h2>What people can book</h2></div>
      <button class="btn primary" @click=${() => openEditor(h, null, o)}>${icons.plus()} New event type</button>
    </div>
    ${!o.eventTypes.length
      ? emptyState({ icon: "bookings", title: "No event types yet", text: "An event type is one bookable meeting — e.g. a 30-minute intro call. Give it a length, a location and the hours it can be booked.", actions: [{ label: "Create your first event type", primary: true, run: () => openEditor(h, null, o) }] })
      : html`<div class="sch-et-grid">
          ${o.eventTypes.map((et) => {
            const l = linkFor.get(et.slug);
            return html`<article class="glass card sch-et ${et.status}" style="--c:${et.color ?? "var(--bh-gold)"}">
              <div class="sch-et-head">
                <div class="sch-et-name"><b>${et.name}</b><small class="mono">/${et.slug}</small></div>
                <span class="chip ${et.status === "active" ? "ok" : ""}">${et.status === "active" ? "Active" : "Disabled"}</span>
              </div>
              ${et.description ? html`<p class="muted small sch-et-desc">${et.description}</p>` : nothing}
              <div class="chips">
                <span class="chip gold">${icons.clock()} ${minutesLabel(et.durationMin)}</span>
                <span class="chip">${LOCATION_LABEL[et.location.kind]}</span>
                ${et.visibility === "secret" ? html`<span class="chip">Secret</span>` : nothing}
                ${et.requiresConfirmation ? html`<span class="chip warn">Needs approval</span>` : nothing}
                ${et.assignment === "round_robin" ? html`<span class="chip">Round robin · ${et.hosts.length}</span>` : nothing}
              </div>
              <dl class="kv sch-et-kv">
                <dt>Hours</dt><dd>${schedName(et.scheduleId)}</dd>
                <dt>Notice</dt><dd>${minutesLabel(et.minNoticeMin)} ahead · up to ${et.horizonDays} days out</dd>
                ${et.dailyLimit || et.weeklyLimit ? html`<dt>Limits</dt><dd>${[et.dailyLimit ? `${et.dailyLimit}/day` : "", et.weeklyLimit ? `${et.weeklyLimit}/week` : ""].filter(Boolean).join(" · ")}</dd>` : nothing}
              </dl>
              <div class="sch-et-actions">
                <button class="btn sm primary" @click=${() => openEditor(h, et, o)}>Edit</button>
                ${l?.url ? html`<button class="btn sm" aria-label="Copy link for ${et.name}" @click=${() => copy(h, l.url!, "Link")}>${icons.copy()} Link</button>` : nothing}
                <button class="btn sm ghost" @click=${() => h.act("hub.scheduling.eventTypes.save", { eventType: { id: et.id, status: et.status === "active" ? "disabled" : "active" } }, et.status === "active" ? "Event type disabled" : "Event type enabled", KEY)}>${et.status === "active" ? "Disable" : "Enable"}</button>
                <button class="btn sm ghost danger" @click=${async () => {
                  if (!confirm(`Delete "${et.name}"? Event types with bookings are disabled instead so history stays intact.`)) return;
                  await h.act<{ deleted: boolean; disabled: boolean }>("hub.scheduling.eventTypes.delete", { id: et.id }, (r) => (r.deleted ? "Event type deleted" : "Has bookings — disabled instead"), KEY);
                }}>Delete</button>
              </div>
            </article>`;
          })}
        </div>`}`;
}

function renderEditor(h: BusinessHubApp, o: Overview): TemplateResult | typeof nothing {
  if (modalKind(h) !== "sch-editor") return nothing;
  const d = ui(h).schDraft as EventType | undefined;
  if (!d) return nothing;
  const set = <K extends keyof EventType>(k: K, v: EventType[K], rerender = false) => {
    d[k] = v;
    if (rerender) h.refresh();
  };
  const numField = (label: string, k: "durationMin" | "bufferBeforeMin" | "bufferAfterMin" | "minNoticeMin" | "horizonDays" | "slotStepMin", min: number, max: number, hint?: string) =>
    html`<label>${label}<input class="input" type="number" min=${min} max=${max} .value=${String(d[k])} @input=${(e: Event) => set(k, num((e.target as HTMLInputElement).value, d[k]))}>${hint ? html`<small class="faint">${hint}</small>` : nothing}</label>`;
  const limitField = (label: string, k: "dailyLimit" | "weeklyLimit") =>
    html`<label>${label}<input class="input" type="number" min="1" placeholder="No limit" .value=${d[k] ? String(d[k]) : ""} @input=${(e: Event) => { const v = (e.target as HTMLInputElement).value; set(k, v ? Math.max(1, num(v, 1)) : null); }}></label>`;
  const loc = d.location.kind;
  const locHint: Partial<Record<LocationKind, { label: string; placeholder: string }>> = {
    zoom: { label: "Zoom link", placeholder: o.settings.zoomLink ? `Blank = ${o.settings.zoomLink}` : "https://zoom.us/j/…" },
    custom_link: { label: "Meeting link", placeholder: o.settings.defaultCallLink ? `Blank = ${o.settings.defaultCallLink}` : "https://…" },
    phone: { label: "Phone details", placeholder: "e.g. I'll call the number they enter" },
    in_person: { label: "Address", placeholder: "Street, city" },
  };
  const save = async () => {
    if (!d.name.trim()) {
      h.showToast("Give the event type a name.", true);
      return;
    }
    const badQ = d.questions.find((q) => !q.label.trim());
    if (badQ) {
      h.showToast("Every question needs a label.", true);
      return;
    }
    const payload = {
      ...(d.id ? { id: d.id } : {}),
      name: d.name.trim(),
      slug: d.slug.trim() || undefined,
      description: d.description,
      coverImage: d.coverImage?.trim() || null,
      status: d.status,
      visibility: d.visibility,
      durationMin: d.durationMin,
      bufferBeforeMin: d.bufferBeforeMin,
      bufferAfterMin: d.bufferAfterMin,
      minNoticeMin: d.minNoticeMin,
      horizonDays: d.horizonDays,
      slotStepMin: d.slotStepMin,
      dailyLimit: d.dailyLimit,
      weeklyLimit: d.weeklyLimit,
      scheduleId: d.scheduleId,
      assignment: d.assignment,
      hosts: d.hosts.filter((x) => x.name.trim()),
      location: { kind: d.location.kind, value: d.location.value?.trim() || null },
      questions: d.questions.map((q) => ({
        ...q,
        label: q.label.trim(),
        options: q.type === "select" || q.type === "multiselect" ? (q.options ?? []).filter(Boolean) : undefined,
        currency: q.type === "currency" ? q.currency || "USD" : undefined,
        showIf: q.showIf?.questionId ? q.showIf : null,
      })),
      intake: d.intake
        ? {
            enabled: d.intake.enabled,
            capturePartialLeads: d.intake.capturePartialLeads,
            thankYouTitle: d.intake.thankYouTitle?.trim() || null,
            thankYouBody: d.intake.thankYouBody?.trim() || null,
            qualification: d.intake.qualification
              ? {
                  rules: rulesForSave(d.intake.qualification.rules),
                  qualifyThreshold: d.intake.qualification.qualifyThreshold,
                  disqualifyThreshold: d.intake.qualification.disqualifyThreshold ?? null,
                  hotThreshold: d.intake.qualification.hotThreshold ?? null,
                  warmThreshold: d.intake.qualification.warmThreshold ?? null,
                  disqualifyMessage: d.intake.qualification.disqualifyMessage?.trim() || null,
                  qualifyTags: d.intake.qualification.qualifyTags ?? [],
                }
              : null,
            routing: d.intake.routing.filter((r) => r.questionId && (r.action === "thank_you" || r.toEventSlug)),
            altOffer: d.intake.altOffer?.title && d.intake.altOffer.ctaUrl ? d.intake.altOffer : null,
            ai: d.intake.ai ? { ...d.intake.ai, idealCustomer: d.intake.ai.idealCustomer.trim() } : null,
          }
        : null,
      requiresConfirmation: d.requiresConfirmation,
      reminders: [...new Set(d.reminders)].sort((a, b) => b - a),
    };
    const r = await h.act<{ eventType: EventType }>("hub.scheduling.eventTypes.save", { eventType: payload }, d.id ? "Event type saved" : "Event type created", KEY);
    if (r) {
      h.ui.schDraft = null;
      closeModal(h);
    }
  };
  return html`<div class="scrim" @click=${() => closeModal(h)}></div>
    <aside class="drawer glass sch-drawer" role="dialog" aria-modal="true" aria-label=${d.id ? `Edit ${d.name}` : "New event type"}>
      <div class="drawer-head">
        <div style="flex:1;min-width:0"><div class="eyebrow">Event type</div><h2>${d.id ? d.name || "Untitled" : "New event type"}</h2></div>
        <button class="btn ghost icon-btn" aria-label="Close" @click=${() => closeModal(h)}>${icons.x()}</button>
      </div>
      <div class="drawer-body">
        <form class="stack sch-form" @submit=${(e: Event) => { e.preventDefault(); void save(); }}>
          <fieldset class="sch-fs"><legend>Basics</legend>
            <div class="form-grid two">
              <label>Name<input class="input" required .value=${d.name} placeholder="Intro call" @input=${(e: Event) => set("name", (e.target as HTMLInputElement).value)}></label>
              <label>Link slug<input class="input" .value=${d.slug} placeholder="auto from name" @input=${(e: Event) => set("slug", (e.target as HTMLInputElement).value)}></label>
            </div>
            <div class="form-grid"><label>Description<textarea class="input area sm" .value=${d.description} placeholder="What the call is for — shown on the booking page" @input=${(e: Event) => set("description", (e.target as HTMLTextAreaElement).value)}></textarea></label></div>
            <div class="form-grid"><label>Cover image<input class="input" .value=${d.coverImage ?? ""} placeholder="https://… or /covers/name.webp on the booking site" @input=${(e: Event) => { d.coverImage = (e.target as HTMLInputElement).value; }}></label></div>
            <div class="form-grid two">
              <label>Status<select class="input" @change=${(e: Event) => set("status", (e.target as HTMLSelectElement).value as EventType["status"])}>
                <option value="active" ?selected=${d.status === "active"}>Active — bookable</option><option value="disabled" ?selected=${d.status === "disabled"}>Disabled</option></select></label>
              <label>Visibility<select class="input" @change=${(e: Event) => set("visibility", (e.target as HTMLSelectElement).value as EventType["visibility"])}>
                <option value="public" ?selected=${d.visibility === "public"}>Public — listed on your page</option><option value="secret" ?selected=${d.visibility === "secret"}>Secret — only via its link</option></select></label>
            </div>
            <label class="checkline"><input type="checkbox" .checked=${d.requiresConfirmation} @change=${(e: Event) => set("requiresConfirmation", (e.target as HTMLInputElement).checked)}> Requests need my approval before they're confirmed</label>
          </fieldset>

          <fieldset class="sch-fs"><legend>Timing</legend>
            <div class="form-grid two">
              ${numField("Duration (min)", "durationMin", 5, 480)}
              ${numField("Start times every (min)", "slotStepMin", 5, 240)}
              ${numField("Buffer before (min)", "bufferBeforeMin", 0, 240)}
              ${numField("Buffer after (min)", "bufferAfterMin", 0, 240)}
              ${numField("Minimum notice (min)", "minNoticeMin", 0, 43200, "240 = 4 hours · 1440 = 1 day")}
              ${numField("Bookable up to (days ahead)", "horizonDays", 1, 365)}
              ${limitField("Max per day", "dailyLimit")}
              ${limitField("Max per week", "weeklyLimit")}
            </div>
            <div class="form-grid"><label>Availability<select class="input" @change=${(e: Event) => set("scheduleId", (e.target as HTMLSelectElement).value || null)}>
              <option value="" ?selected=${!d.scheduleId}>Default hours${defaultSchedule(o) ? ` (${defaultSchedule(o)!.name})` : ""}</option>
              ${o.schedules.map((s) => html`<option value=${s.id} ?selected=${d.scheduleId === s.id}>${s.name} · ${s.timezone}</option>`)}
            </select></label></div>
          </fieldset>

          <fieldset class="sch-fs"><legend>Location</legend>
            <div class="form-grid two">
              <label>Where the meeting happens<select class="input" @change=${(e: Event) => { d.location = { kind: (e.target as HTMLSelectElement).value as LocationKind, value: null }; h.refresh(); }}>
                ${(Object.keys(LOCATION_LABEL) as LocationKind[]).map((k) => html`<option value=${k} ?selected=${loc === k}>${LOCATION_LABEL[k]}</option>`)}
              </select></label>
              ${locHint[loc] ? html`<label>${locHint[loc]!.label}<input class="input" .value=${d.location.value ?? ""} placeholder=${locHint[loc]!.placeholder} @input=${(e: Event) => { d.location.value = (e.target as HTMLInputElement).value; }}></label>` : nothing}
            </div>
            ${loc === "google_meet"
              ? html`<div class="sch-note ${o.googleConnected ? "" : "warn"}">${icons.shield()} <span>Meet links are created by Google Calendar when a booking is confirmed — never invented. ${o.googleConnected ? "Google Calendar is connected." : html`Google Calendar is <b>not connected</b>, so bookings will have no Meet link until you connect it on the Schedule page.`}</span></div>`
              : nothing}
          </fieldset>

          <fieldset class="sch-fs"><legend>Reminders</legend>
            <p class="faint small sch-flat">Sent before the start time to the invitee (if invitee email is on) and to you on Telegram.</p>
            <div class="chips">
              ${d.reminders.length ? [...d.reminders].sort((a, b) => b - a).map((m) => html`<span class="chip gold sch-chip-x">${minutesLabel(m)} before<button type="button" aria-label="Remove ${minutesLabel(m)} reminder" @click=${() => set("reminders", d.reminders.filter((x) => x !== m), true)}>${icons.x()}</button></span>`) : html`<span class="faint small">No reminders.</span>`}
            </div>
            <div class="row sch-wrap">
              ${[1440, 120, 60, 15].filter((m) => !d.reminders.includes(m)).map((m) => html`<button type="button" class="chip" @click=${() => set("reminders", [...d.reminders, m], true)}>+ ${minutesLabel(m)}</button>`)}
              <label class="sch-inline-add"><span class="sr-only">Custom reminder in minutes</span><input class="input" id="sch-rem" type="number" min="5" max="20160" placeholder="Minutes"><button type="button" class="btn sm" @click=${() => {
                const el = h.renderRoot.querySelector<HTMLInputElement>("#sch-rem");
                const v = Math.round(num(el?.value ?? "", 0));
                if (v >= 5 && !d.reminders.includes(v)) set("reminders", [...d.reminders, v], true);
                if (el) el.value = "";
              }}>Add</button></label>
            </div>
          </fieldset>

          <fieldset class="sch-fs"><legend>Intake form for the invitee</legend>
            <p class="faint small sch-flat">Name and email are always asked. Drag-order with the ▲▼ buttons. Add anything else you need before the call — answers are stored on the lead and the booking.</p>
            ${d.questions.map((q, i) => html`<div class="sch-q">
              <div class="sch-q-head">
                <span class="sch-q-order faint mono">#${i + 1}</span>
                <label><span class="sr-only">Question ${i + 1}</span><input class="input" .value=${q.label} placeholder="Question" @input=${(e: Event) => { q.label = (e.target as HTMLInputElement).value; }}></label>
                <div class="sch-q-order-btns">
                  <button type="button" class="btn sm ghost icon-btn" aria-label="Move up" ?disabled=${i === 0} @click=${() => { const a = [...d.questions]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; set("questions", a, true); }}>▲</button>
                  <button type="button" class="btn sm ghost icon-btn" aria-label="Move down" ?disabled=${i === d.questions.length - 1} @click=${() => { const a = [...d.questions]; [a[i + 1], a[i]] = [a[i], a[i + 1]]; set("questions", a, true); }}>▼</button>
                </div>
              </div>
              <div class="sch-q-meta">
                <label><span class="sr-only">Answer type</span><select class="input" @change=${(e: Event) => { q.type = (e.target as HTMLSelectElement).value as QuestionType; h.refresh(); }}>
                  ${(Object.keys(QUESTION_LABEL) as QuestionType[]).map((t) => html`<option value=${t} ?selected=${q.type === t}>${QUESTION_LABEL[t]}</option>`)}
                </select></label>
                <label class="check"><input type="checkbox" .checked=${Boolean(q.required)} @change=${(e: Event) => { q.required = (e.target as HTMLInputElement).checked; }}> Required</label>
                <button type="button" class="btn sm ghost danger" aria-label="Remove question ${i + 1}" @click=${() => set("questions", d.questions.filter((x) => x !== q), true)}>${icons.x()}</button>
              </div>
              ${(q.type === "select" || q.type === "multiselect") ? html`<label class="sch-q-opts"><span class="sr-only">Choices</span><input class="input" .value=${(q.options ?? []).join(", ")} placeholder="Choices, comma separated" @input=${(e: Event) => { q.options = (e.target as HTMLInputElement).value.split(",").map((x) => x.trim()).filter(Boolean); }}></label>` : nothing}
              ${q.type === "currency" ? html`<label class="sch-q-opts">Currency code<input class="input" maxlength="3" .value=${q.currency ?? "USD"} placeholder="USD" @input=${(e: Event) => { q.currency = (e.target as HTMLInputElement).value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3); }}></label>` : nothing}
              ${q.type === "consent" ? html`<label class="sch-q-opts"><span class="sr-only">Consent text</span><input class="input" .value=${q.consentText ?? ""} placeholder="I agree to be contacted about this call…" @input=${(e: Event) => { q.consentText = (e.target as HTMLInputElement).value; }}></label>` : nothing}
              <details class="sch-q-cond">
                <summary class="faint small">Show only when… ${q.showIf ? html`<span class="chip gold">on</span>` : nothing}</summary>
                <div class="sch-q-cond-body">
                  <label>Question<select class="input" @change=${(e: Event) => { q.showIf = { ...(q.showIf ?? { questionId: "" }), questionId: (e.target as HTMLSelectElement).value }; if (!q.showIf.questionId) q.showIf = null; h.refresh(); }}>
                    <option value="">Always show</option>
                    ${d.questions.filter((x) => x.id !== q.id).map((x) => html`<option value=${x.id} ?selected=${q.showIf?.questionId === x.id}>${x.label || x.id}</option>`)}
                  </select></label>
                  ${q.showIf?.questionId ? html`<label>Answer equals<input class="input" .value=${q.showIf.equals ?? ""} placeholder="exact answer" @input=${(e: Event) => { q.showIf = { ...q.showIf!, equals: (e.target as HTMLInputElement).value || undefined }; }}></label>` : nothing}
                </div>
              </details>
            </div>`)}
            <div><button type="button" class="btn sm" @click=${() => set("questions", [...d.questions, { id: `q${Date.now().toString(36)}`, label: "", type: "text", required: false }], true)}>${icons.plus()} Add question</button></div>
          </fieldset>

          <fieldset class="sch-fs"><legend>Lead capture & qualification</legend>
            <p class="faint small sch-flat">Score and route leads from the intake form. Partial leads are captured even when a visitor doesn't finish booking.</p>
            <label class="checkline"><input type="checkbox" .checked=${d.intake?.capturePartialLeads ?? true} @change=${(e: Event) => { d.intake = { ...(d.intake ?? blankIntake()), capturePartialLeads: (e.target as HTMLInputElement).checked }; h.refresh(); }}> Capture partial leads (visitor fills the form but doesn't book)</label>
            <div class="form-grid two">
              <label>Thank-you title<input class="input" .value=${d.intake?.thankYouTitle ?? ""} placeholder="Thanks, {name}!" @input=${(e: Event) => { d.intake = { ...(d.intake ?? blankIntake()), thankYouTitle: (e.target as HTMLInputElement).value || null }; }}></label>
              <label>Thank-you body<input class="input" .value=${d.intake?.thankYouBody ?? ""} placeholder="We'll send a calendar invite to your email." @input=${(e: Event) => { d.intake = { ...(d.intake ?? blankIntake()), thankYouBody: (e.target as HTMLInputElement).value || null }; }}></label>
            </div>
            ${renderQualification(h, d)}
            ${renderAiPanel(h, d as never, () => { d.intake = d.intake ?? blankIntake(); })}
            ${renderRouting(h, d, o)}
          </fieldset>

          <fieldset class="sch-fs"><legend>Hosts</legend>
            <div class="form-grid"><label>Assignment<select class="input" @change=${(e: Event) => set("assignment", (e.target as HTMLSelectElement).value as EventType["assignment"], true)}>
              <option value="single" ?selected=${d.assignment === "single"}>Single host — always the first host</option>
              <option value="round_robin" ?selected=${d.assignment === "round_robin"}>Round robin — rotate between free hosts</option>
            </select></label></div>
            ${d.hosts.length ? nothing : html`<p class="faint small sch-flat">No hosts added — you (the owner) host every booking.</p>`}
            ${d.hosts.map((host, i) => html`<div class="sch-host">
              <label><span class="sr-only">Host ${i + 1} name</span><input class="input" .value=${host.name} placeholder="Name" @input=${(e: Event) => { host.name = (e.target as HTMLInputElement).value; }}></label>
              <label><span class="sr-only">Host ${i + 1} email</span><input class="input" type="email" .value=${host.email ?? ""} placeholder="Email (optional)" @input=${(e: Event) => { host.email = (e.target as HTMLInputElement).value || null; }}></label>
              <label><span class="sr-only">Host ${i + 1} hours</span><select class="input" @change=${(e: Event) => { host.scheduleId = (e.target as HTMLSelectElement).value || null; }}>
                <option value="" ?selected=${!host.scheduleId}>Event type's hours</option>
                ${o.schedules.map((s) => html`<option value=${s.id} ?selected=${host.scheduleId === s.id}>${s.name}</option>`)}
              </select></label>
              <button type="button" class="btn sm ghost danger" aria-label="Remove host ${i + 1}" @click=${() => set("hosts", d.hosts.filter((x) => x !== host), true)}>${icons.x()}</button>
            </div>`)}
            <div><button type="button" class="btn sm" @click=${() => set("hosts", [...d.hosts, { id: `host_${Date.now().toString(36)}`, name: "", email: null, scheduleId: null }], true)}>${icons.plus()} Add host</button></div>
          </fieldset>

          <div class="modal-actions sch-sticky">
            <button type="button" class="btn" @click=${() => closeModal(h)}>Cancel</button>
            <button type="submit" class="btn primary">${icons.check()} ${d.id ? "Save changes" : "Create event type"}</button>
          </div>
        </form>
      </div>
    </aside>`;
}

// ── availability ────────────────────────────────────────────────────────────
function renderAvailability(h: BusinessHubApp, o: Overview): TemplateResult {
  const selId = String(ui(h).schSchedId ?? defaultSchedule(o)?.id ?? "__new");
  const base = o.schedules.find((s) => s.id === selId) ?? null;
  let d = ui(h).schSchedDraft as Schedule | undefined;
  if (!d || (d.id || "__new") !== selId) {
    d = base ? clone(base) : { id: "", name: "New schedule", timezone: browserTz(), weekly: { "1": [{ start: "09:00", end: "17:00" }], "2": [{ start: "09:00", end: "17:00" }], "3": [{ start: "09:00", end: "17:00" }], "4": [{ start: "09:00", end: "17:00" }], "5": [{ start: "09:00", end: "17:00" }] }, overrides: {}, isDefault: !o.schedules.length };
    h.ui.schSchedDraft = d;
  }
  const draft = d;
  const dirty = !base || JSON.stringify(base) !== JSON.stringify(draft);
  const rr = () => h.refresh();
  const winRow = (list: TimeWindow[], w: TimeWindow, i: number, label: string) => html`<span class="sch-win ${w.end <= w.start ? "invalid" : ""}">
      <label><span class="sr-only">${label} window ${i + 1} start</span><input class="input" type="time" step="900" .value=${w.start} @change=${(e: Event) => { w.start = (e.target as HTMLInputElement).value; rr(); }}></label>
      <span class="faint" aria-hidden="true">–</span>
      <label><span class="sr-only">${label} window ${i + 1} end</span><input class="input" type="time" step="900" .value=${w.end} @change=${(e: Event) => { w.end = (e.target as HTMLInputElement).value; rr(); }}></label>
      <button type="button" class="btn sm ghost icon-btn" aria-label="Remove ${label} window ${i + 1}" @click=${() => { list.splice(i, 1); rr(); }}>${icons.x()}</button>
    </span>`;
  const addWin = (list: TimeWindow[]) => {
    const last = list[list.length - 1];
    list.push(last && last.end < "22:00" ? { start: last.end, end: `${String(Math.min(23, Number(last.end.slice(0, 2)) + 2)).padStart(2, "0")}:${last.end.slice(3)}` } : { start: "09:00", end: "17:00" });
    rr();
  };
  const invalid = [...Object.values(draft.weekly), ...Object.values(draft.overrides)].some((l) => (l ?? []).some((w) => !w.start || !w.end || w.end <= w.start));
  const overrides = Object.entries(draft.overrides).sort(([a], [b]) => a.localeCompare(b));
  const today = isoDayIn(Date.now(), safeTz(draft.timezone));
  return html`<div class="section-head">
      <div><div class="eyebrow">Availability</div><h2>When you can be booked</h2></div>
      <div class="row sch-wrap">
        <label class="sch-inline-label"><span class="sr-only">Schedule</span><select class="input compact" @change=${(e: Event) => { h.ui.schSchedId = (e.target as HTMLSelectElement).value; h.ui.schSchedDraft = null; rr(); }}>
          ${o.schedules.map((s) => html`<option value=${s.id} ?selected=${s.id === selId}>${s.name}${s.isDefault ? " (default)" : ""}</option>`)}
          <option value="__new" ?selected=${selId === "__new"}>+ New schedule</option>
        </select></label>
      </div>
    </div>
    <div class="sch-avail">
      <section class="glass card">
        <div class="form-grid two">
          <label>Schedule name<input class="input" .value=${draft.name} @input=${(e: Event) => { draft.name = (e.target as HTMLInputElement).value; }} @change=${rr}></label>
          <label>Time zone<select class="input" @change=${(e: Event) => { draft.timezone = (e.target as HTMLSelectElement).value; rr(); }}>
            ${timeZones([draft.timezone]).map((tz) => html`<option value=${tz} ?selected=${tz === draft.timezone}>${tz.replace(/_/g, " ")}</option>`)}
          </select></label>
        </div>
        <label class="checkline sch-mt"><input type="checkbox" .checked=${draft.isDefault} @change=${(e: Event) => { draft.isDefault = (e.target as HTMLInputElement).checked; rr(); }}> Default hours for event types that don't pick a schedule</label>
        <h3 class="sch-subhead">Weekly hours</h3>
        <div class="sch-week">
          ${DAY_ORDER.map((k) => {
            const list = draft.weekly[k] ?? [];
            const on = list.length > 0;
            return html`<div class="sch-dayrow ${on ? "on" : ""}">
              <label class="sch-switch"><input type="checkbox" .checked=${on} @change=${(e: Event) => { draft.weekly[k] = (e.target as HTMLInputElement).checked ? [{ start: "09:00", end: "17:00" }] : []; rr(); }}><span class="sch-switch-ui" aria-hidden="true"></span><b>${DAY_NAME[k]}</b></label>
              <div class="sch-wins">
                ${on ? list.map((w, i) => winRow(list, w, i, DAY_NAME[k])) : html`<span class="faint small">Unavailable</span>`}
                ${on ? html`<button type="button" class="btn sm ghost" aria-label="Add hours on ${DAY_NAME[k]}" @click=${() => addWin(list)}>${icons.plus()}</button>` : nothing}
              </div>
            </div>`;
          })}
        </div>
      </section>
      <section class="glass card">
        <div class="card-head"><div><h2>Date overrides</h2><small class="faint">Holidays, days off or one-off hours. They replace the weekly hours for that date.</small></div></div>
        <div class="sch-ov-add">
          <label>Date<input class="input" id="sch-ov-date" type="date" min=${today}></label>
          <button type="button" class="btn sm" @click=${() => {
            const v = h.renderRoot.querySelector<HTMLInputElement>("#sch-ov-date")?.value;
            if (!v) return h.showToast("Pick a date first.", true);
            draft.overrides[v] = [];
            rr();
          }}>Closed all day</button>
          <button type="button" class="btn sm" @click=${() => {
            const v = h.renderRoot.querySelector<HTMLInputElement>("#sch-ov-date")?.value;
            if (!v) return h.showToast("Pick a date first.", true);
            draft.overrides[v] = [{ start: "10:00", end: "14:00" }];
            rr();
          }}>Custom hours</button>
        </div>
        ${overrides.length
          ? html`<div class="sch-ovs">${overrides.map(([day, list]) => {
              const label = new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
              return html`<div class="sch-dayrow on ${day < today ? "past" : ""}">
                <div class="sch-ov-day"><b>${label}</b>${day < today ? html`<small class="faint">Past</small>` : nothing}</div>
                <div class="sch-wins">
                  ${list.length ? list.map((w, i) => winRow(list, w, i, label)) : html`<span class="chip bad">Closed</span>`}
                  ${list.length ? html`<button type="button" class="btn sm ghost" aria-label="Add hours on ${label}" @click=${() => addWin(list)}>${icons.plus()}</button>` : html`<button type="button" class="btn sm ghost" @click=${() => { list.push({ start: "10:00", end: "14:00" }); rr(); }}>Set hours</button>`}
                  <button type="button" class="btn sm ghost danger" aria-label="Remove override for ${label}" @click=${() => { delete draft.overrides[day]; rr(); }}>Remove</button>
                </div>
              </div>`;
            })}</div>`
          : html`<p class="empty-mini">No overrides — the weekly hours apply every week.</p>`}
      </section>
    </div>
    <div class="glass sch-savebar ${dirty ? "dirty" : ""}" role="region" aria-label="Save availability">
      <span class="small">${invalid ? html`<span class="bad">Some hours end before they start.</span>` : dirty ? "Unsaved changes" : html`<span class="ok">●</span> Saved`}</span>
      <div class="row">
        ${dirty && base ? html`<button class="btn sm ghost" @click=${() => { h.ui.schSchedDraft = null; rr(); }}>Discard</button>` : nothing}
        <button class="btn primary" ?disabled=${!dirty || invalid} @click=${async () => {
          const r = await h.act<{ schedule: Schedule }>("hub.scheduling.schedules.save", { schedule: { ...(draft.id ? { id: draft.id } : {}), name: draft.name.trim() || "Schedule", timezone: draft.timezone, weekly: draft.weekly, overrides: draft.overrides, isDefault: draft.isDefault } }, "Availability saved", KEY);
          if (r?.schedule) {
            h.ui.schSchedId = r.schedule.id;
            h.ui.schSchedDraft = null;
            rr();
          }
        }}>${icons.check()} Save availability</button>
      </div>
    </div>`;
}

// ── calendars ───────────────────────────────────────────────────────────────
function renderCalendars(h: BusinessHubApp, o: Overview): TemplateResult {
  const syncing = Boolean(ui(h).schSyncing);
  const addCal = async (form: HTMLFormElement, kind: "google" | "ics") => {
    if (!form.reportValidity()) return;
    const fd = new FormData(form);
    const r = await h.act("hub.scheduling.calendars.save", {
      calendar: {
        kind,
        label: String(fd.get("label") ?? "").trim() || undefined,
        ref: String(fd.get("ref") ?? "").trim() || (kind === "google" ? "primary" : ""),
        checkConflicts: fd.get("checkConflicts") === "on",
        writeEvents: kind === "google" && fd.get("writeEvents") === "on",
      },
    }, "Calendar added", KEY);
    if (r) form.reset();
  };
  const toggle = (c: Calendar, patch: Partial<Pick<Calendar, "checkConflicts" | "writeEvents">>) =>
    h.act("hub.scheduling.calendars.save", { calendar: { id: c.id, kind: c.kind, label: c.label, checkConflicts: c.checkConflicts, writeEvents: c.writeEvents, ...patch } }, "Calendar updated", KEY);
  return html`<div class="section-head">
      <div><div class="eyebrow">Calendars</div><h2>Conflict checks & invites</h2></div>
      <button class="btn" ?disabled=${syncing || !o.calendars.length} @click=${async () => {
        h.ui.schSyncing = true;
        h.refresh();
        await h.act<{ results?: unknown[] }>("hub.scheduling.calendars.sync", {}, (r) => `Synced ${Array.isArray(r.results) ? r.results.length : 0} calendar${Array.isArray(r.results) && r.results.length === 1 ? "" : "s"}`, KEY);
        h.ui.schSyncing = false;
        h.refresh();
      }}>${icons.refresh()} ${syncing ? "Syncing…" : "Sync now"}</button>
    </div>
    <div class="sch-cal-top">
      <section class="glass card sch-google">
        <div class="card-head"><div><div class="eyebrow">Google Calendar</div><h2>${o.googleConnected ? "Connected" : "Not connected"}</h2></div><span class="chip ${o.googleConnected ? "ok" : "warn"}">${o.googleConnected ? "Connected" : "Off"}</span></div>
        <p class="muted small sch-flat">${o.googleConnected
          ? "Connected on the Schedule page. Add the calendars to check for conflicts, and pick one to receive new bookings (with Meet links when the event type uses Google Meet)."
          : "Connect your Google account on the Schedule page first. Until then, Google Meet links can't be created and busy times come only from ICS feeds."}</p>
        ${!o.googleConnected && h.openLegacy ? html`<button class="btn" @click=${() => h.openLegacy?.("schedule")}>${icons.arrowRight()} Open the Schedule page</button>` : nothing}
        <form class="stack sch-mt" @submit=${(e: Event) => { e.preventDefault(); void addCal(e.currentTarget as HTMLFormElement, "google"); }}>
          <div class="form-grid two">
            <label>Calendar ID<input class="input" name="ref" value="primary" placeholder="primary"></label>
            <label>Label<input class="input" name="label" placeholder="Work calendar"></label>
          </div>
          <div class="check-grid"><label class="check"><input type="checkbox" name="checkConflicts" checked> Check conflicts</label><label class="check"><input type="checkbox" name="writeEvents" checked> Write bookings here</label></div>
          <div><button class="btn primary" type="submit">${icons.plus()} Add Google calendar</button></div>
        </form>
      </section>
      <section class="glass card">
        <div class="card-head"><div><div class="eyebrow">Fallback</div><h2>ICS feed</h2></div></div>
        <p class="muted small sch-flat">Any calendar's private "secret address in iCal format" (Google, Outlook, iCloud, Fastmail). Read-only: used to block busy times. The URL is stored privately and never shown again in full.</p>
        <form class="stack" @submit=${(e: Event) => { e.preventDefault(); void addCal(e.currentTarget as HTMLFormElement, "ics"); }}>
          <div class="form-grid two">
            <label>Feed URL<input class="input" name="ref" type="url" required placeholder="https://…/basic.ics" autocomplete="off"></label>
            <label>Label<input class="input" name="label" placeholder="Personal"></label>
          </div>
          <label class="check"><input type="checkbox" name="checkConflicts" checked> Check conflicts</label>
          <div><button class="btn" type="submit">${icons.plus()} Add ICS feed</button></div>
        </form>
      </section>
    </div>
    <section class="glass card sch-mt">
      <div class="card-head"><h2>Connected calendars</h2><span class="meta">${o.calendars.length}</span></div>
      ${o.calendars.length
        ? html`<div class="list">${o.calendars.map((c) => html`<div class="li sch-cal">
            <span class="sch-cal-kind ${c.kind}">${c.kind === "google" ? "G" : "ICS"}</span>
            <div class="grow"><b>${c.label}</b><span class="mono">${c.ref}</span>
              <span class="${c.lastError ? "bad" : ""}">${c.lastError ? `Error: ${c.lastError}` : c.lastSyncAt ? `Synced ${relTime(c.lastSyncAt)}` : "Not synced yet"}</span></div>
            <div class="sch-cal-ctl">
              <label class="check"><input type="checkbox" .checked=${c.checkConflicts} @change=${(e: Event) => toggle(c, { checkConflicts: (e.target as HTMLInputElement).checked })}> Conflicts</label>
              ${c.kind === "google" ? html`<label class="check"><input type="checkbox" .checked=${c.writeEvents} @change=${(e: Event) => toggle(c, { writeEvents: (e.target as HTMLInputElement).checked })}> Write events</label>` : nothing}
              <button class="btn sm ghost danger" aria-label="Remove ${c.label}" @click=${() => { if (confirm(`Remove "${c.label}"? Its busy times stop blocking bookings.`)) void h.act("hub.scheduling.calendars.delete", { id: c.id }, "Calendar removed", KEY); }}>Remove</button>
            </div>
          </div>`)}</div>`
        : emptyState({ inline: true, icon: "bookings", title: "No calendars yet", text: "Without a calendar, InfiniBot can't see your other meetings and may offer times you're busy. Add Google (recommended) or an ICS feed above." })}
    </section>`;
}

// ── public link & relay + settings ──────────────────────────────────────────
function relayState(r: Relay): { label: string; cls: string } {
  if (!r.configured) return { label: "Not set up", cls: "" };
  if (!r.enabled) return { label: "Off", cls: "" };
  if (r.lastError) return { label: "Error", cls: "bad" };
  if (r.lastPullAt && Date.now() - r.lastPullAt < Math.max(90, r.pollSeconds * 4) * 1000) return { label: "Online", cls: "ok" };
  return { label: "Waiting for first pull", cls: "warn" };
}

function renderPublic(h: BusinessHubApp, o: Overview): TemplateResult {
  const r = o.relay;
  const st = relayState(r);
  const s = o.settings;
  const senders = h.load<{ senders: Sender[] }>("camp:snd", "hub.email.senders.list", {}, { maxAgeMs: 60_000 });
  const relayForm = () => h.renderRoot.querySelector<HTMLFormElement>("#sch-relay-form");
  const relayValues = () => {
    const f = relayForm();
    const fd = f ? new FormData(f) : null;
    return { url: String(fd?.get("url") ?? "").trim(), enabled: fd?.get("enabled") === "on" };
  };
  const setup = async (opts: { show: boolean; rotate?: boolean }) => {
    const f = relayForm();
    if (f && !f.reportValidity()) return;
    const v = relayValues();
    const res = await h.act<{ env: Record<string, string> }>("hub.scheduling.relay.setup", { url: v.url || undefined, enabled: v.enabled, ...(opts.rotate ? { rotate: true } : {}) }, opts.show ? null : "Relay saved", KEY);
    if (res && opts.show) {
      h.ui.modal = { kind: "sch-env", env: res.env, rotated: Boolean(opts.rotate) };
      h.refresh();
    }
  };
  return html`<div class="section-head"><div><div class="eyebrow">Public link</div><h2>How invitees reach your booking page</h2></div></div>
    <div class="sch-opts">
      <article class="glass card sch-opt rec">
        <span class="chip gold">Recommended</span>
        <h2>Netlify relay</h2>
        <p class="muted small">A tiny public site shows your booking page. It only ever holds your <b>free time slots</b> and <b>encrypted booking requests</b>. InfiniBot pulls the requests every ${r.pollSeconds}s — nothing on the internet can connect to your machine.</p>
      </article>
      <article class="glass card sch-opt">
        <span class="chip">Alternative</span>
        <h2>This instance's own URL</h2>
        <p class="muted small">If InfiniBot already runs on a public address (InfiniBot Cloud or your own VPS), invitees can book on it directly. Enter that address under Settings below.</p>
      </article>
    </div>

    <section class="glass card sch-mt">
      <div class="card-head">
        <div><div class="eyebrow">Relay</div><h2>Netlify relay</h2></div>
        <span class="chip ${st.cls}"><span class="sch-dot ${st.cls}" aria-hidden="true"></span>${st.label}</span>
      </div>
      <form id="sch-relay-form" class="stack" @submit=${(e: Event) => { e.preventDefault(); void setup({ show: false }); }}>
        <div class="form-grid two">
          <label>Relay site URL<input class="input" name="url" type="url" .value=${r.url ?? ""} placeholder="https://book-yourname.netlify.app" autocomplete="off"></label>
          <label class="checkline sch-self-end"><input type="checkbox" name="enabled" .checked=${r.enabled}> Relay on — publish slots and pull requests</label>
        </div>
        <dl class="kv sch-relay-kv">
          <dt>Key fingerprint</dt><dd class="mono">${r.fingerprint ?? "No keys yet"}</dd>
          <dt>Last pull</dt><dd>${relTime(r.lastPullAt)}</dd>
          <dt>Last publish</dt><dd>${relTime(r.lastPublishAt)}</dd>
          ${r.lastError ? html`<dt>Last error</dt><dd class="bad">${r.lastError}</dd>` : nothing}
        </dl>
        <div class="row sch-wrap">
          <button class="btn primary" type="submit">${icons.check()} Save relay</button>
          <button class="btn" type="button" @click=${() => setup({ show: true })}>${icons.shield()} ${r.fingerprint ? "Show relay keys" : "Generate keys"}</button>
          ${r.fingerprint ? html`<button class="btn ghost danger" type="button" @click=${() => { if (confirm("Rotate the relay keys? The relay stops accepting requests until you paste the new values into Netlify.")) void setup({ show: true, rotate: true }); }}>Rotate keys</button>` : nothing}
          <button class="btn ghost" type="button" @click=${() => h.act<{ note?: string }>("hub.scheduling.relay.sync", {}, (x) => x.note ?? "Relay synced", KEY)}>${icons.refresh()} Sync now</button>
        </div>
      </form>
      <details class="sch-howto"><summary>How to set up the relay (5 minutes)</summary>
        <ol class="small muted">
          <li>Deploy the InfiniBot booking relay site to Netlify and copy its URL here.</li>
          <li>Click <b>Generate keys</b> and paste both values into Netlify → Site settings → Environment variables, then redeploy.</li>
          <li>Turn the relay on and save. Status turns <b>Online</b> after the first pull.</li>
        </ol>
      </details>
    </section>

    <section class="glass card sch-mt">
      <div class="card-head"><div><div class="eyebrow">Settings</div><h2>Organizer & notifications</h2></div></div>
      <form class="stack" @submit=${async (e: Event) => {
        e.preventDefault();
        const f = e.currentTarget as HTMLFormElement;
        if (!f.reportValidity()) return;
        const fd = new FormData(f);
        const val = (k: string) => String(fd.get(k) ?? "").trim() || null;
        const senderId = val("sender");
        const sender = senderId ? senders.data?.senders.find((x) => x.id === senderId) : null;
        await h.act("hub.scheduling.settings.save", {
          settings: {
            ownerName: val("ownerName") ?? "Owner",
            ownerEmail: val("ownerEmail"),
            defaultCallLink: val("defaultCallLink"),
            zoomLink: val("zoomLink"),
            publicBaseUrl: val("publicBaseUrl"),
            telegramNotify: fd.get("telegramNotify") === "on",
            emailInvitees: fd.get("emailInvitees") === "on",
            ...(senderId !== (s.emailSender?.senderId ?? null) ? { emailSender: sender ? { senderId: sender.id, kind: sender.kind, accountId: sender.accountId ?? undefined } : null } : {}),
          },
        }, "Settings saved", KEY);
      }}>
        <div class="form-grid two">
          <label>Your name (shown to invitees)<input class="input" name="ownerName" .value=${s.ownerName ?? ""}></label>
          <label>Organizer email (in calendar invites)<input class="input" name="ownerEmail" type="email" .value=${s.ownerEmail ?? ""} placeholder="you@company.com"></label>
          <label>Default call link<input class="input" name="defaultCallLink" type="url" .value=${s.defaultCallLink ?? ""} placeholder="https://meet.example.com/you"></label>
          <label>Zoom personal link<input class="input" name="zoomLink" type="url" .value=${s.zoomLink ?? ""} placeholder="https://zoom.us/j/…"></label>
          <label>Public booking URL (Cloud / VPS)<input class="input" name="publicBaseUrl" type="url" .value=${s.publicBaseUrl ?? ""} placeholder="Set automatically when you save the relay"><small class="faint">Invitee links start with this address.</small></label>
          <label>Email sender for invitees<select class="input" name="sender">
            <option value="" ?selected=${!s.emailSender?.senderId}>${senders.loading ? "Loading senders…" : "None — no invitee emails"}</option>
            ${(senders.data?.senders ?? []).map((x) => html`<option value=${x.id} ?selected=${s.emailSender?.senderId === x.id}>${x.label}${x.fromEmail ? ` · ${x.fromEmail}` : ""}</option>`)}
          </select>${!senders.loading && !(senders.data?.senders ?? []).length ? html`<small class="faint">No senders yet — <button type="button" class="drill-link sch-linkbtn" @click=${() => h.go("campaigns")}>connect one in Campaigns</button>.</small>` : nothing}</label>
        </div>
        <div class="check-grid">
          <label class="checkline"><input type="checkbox" name="telegramNotify" .checked=${s.telegramNotify}> Telegram me about new, changed and cancelled bookings</label>
          <label class="checkline"><input type="checkbox" name="emailInvitees" .checked=${s.emailInvitees}> Email invitees confirmations + reminders</label>
        </div>
        <div><button class="btn primary" type="submit">${icons.check()} Save settings</button></div>
      </form>
    </section>`;
}

function renderEnvModal(h: BusinessHubApp): TemplateResult | typeof nothing {
  if (modalKind(h) !== "sch-env") return nothing;
  const m = h.ui.modal as { env: Record<string, string>; rotated?: boolean };
  const entries = Object.entries(m.env ?? {}).filter(([, v]) => v);
  const all = entries.map(([k, v]) => `${k}=${v}`).join("\n");
  return modal(
    h,
    m.rotated ? "New relay keys" : "Relay keys",
    html`<div class="sch-secret-warn" role="alert">${icons.shield()}<span><b>These are secrets.</b> Paste them into Netlify → Site settings → Environment variables, then redeploy the relay. Don't share them or put them in chat. They disappear when you close this box.</span></div>
      <div class="stack sch-mt">
        ${entries.map(([k, v]) => html`<div class="sch-env">
          <span class="mono faint">${k}</span>
          <div class="copy-url sch-copy"><code class="sch-secret">${v}</code><button class="btn sm" aria-label="Copy ${k}" @click=${() => copy(h, v, k)}>${icons.copy()}</button></div>
        </div>`)}
      </div>`,
    html`<button class="btn" @click=${() => copy(h, all, "All variables")}>${icons.copy()} Copy all</button><button class="btn primary" @click=${() => closeModal(h)}>Done — I've saved them</button>`,
  );
}

// ── leads ───────────────────────────────────────────────────────────────────
const LEAD_STATUS_LABEL: Record<LeadStatus, string> = {
  partial: "Partial",
  qualified: "Qualified",
  disqualified: "Disqualified",
  booked: "Booked",
};
const LEAD_STATUS_CHIP: Record<LeadStatus, string> = {
  partial: "",
  qualified: "ok",
  disqualified: "warn",
  booked: "gold",
};

function renderLeads(h: BusinessHubApp, o: Overview): TemplateResult {
  const ets = new Map(o.eventTypes.map((e) => [e.id, e]));
  const qLabel = (et: EventType | undefined, id: string) => et?.questions.find((q) => q.id === id)?.label ?? id;
  const st = h.load<{ leads: Lead[] }>(`${KEY}.leads`, "hub.scheduling.leads.list", { limit: 200 }, { maxAgeMs: 30_000 });
  const leads = st.data?.leads ?? o.leads?.recent ?? [];
  const filter = ui(h).schLeadFilter ?? "all";
  const grades = ["hot", "warm", "cold"];
  const filtered = leads.filter((l) => filter === "all" || (grades.includes(String(filter)) ? l.grade === filter : l.status === filter));
  const exportCsv = async () => {
    const r = await h.act<{ csv: string; count: number }>("hub.scheduling.leads.export", { eventTypeId: ui(h).schLeadEt ?? undefined, status: filter === "all" ? undefined : filter }, "CSV exported", KEY);
    if (r) {
      const url = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "infinibot-leads.csv";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
  };
  return html`<div class="section-head">
      <div><div class="eyebrow">Lead intake</div><h2>Leads captured from your booking page</h2></div>
      <div class="row">
        <button class="btn" @click=${() => exportCsv()}>${icons.copy()} Export CSV</button>
      </div>
    </div>
    <div class="chips" role="group" aria-label="Filter leads">
      ${(["all", "qualified", "partial", "disqualified", "booked"] as const).map((f) => html`<button class="chip ${filter === f ? "gold" : ""}" aria-pressed=${filter === f} @click=${() => { h.ui.schLeadFilter = f; h.refresh(); }}>${f === "all" ? "All" : LEAD_STATUS_LABEL[f]}</button>`)}
      ${(["hot", "warm", "cold"] as const).map((g) => html`<button class="chip ${filter === g ? "gold" : ""}" aria-pressed=${filter === g} @click=${() => { h.ui.schLeadFilter = g; h.refresh(); }}>${g === "hot" ? icons.flame() : nothing}${g[0].toUpperCase() + g.slice(1)} (${leads.filter((l) => l.grade === g).length})</button>`)}
    </div>
    ${!leads.length
      ? emptyState({ icon: "target", title: "No leads yet", text: "When someone fills out your intake form, their details, answers and qualification score land here — even if they don't finish booking." })
      : html`<div class="sch-leads">
          ${filtered.map((l) => {
            const et = ets.get(l.eventTypeId);
            return html`<article class="glass card sch-lead">
              <div class="sch-lead-head">
                <div><b>${l.name || "—"}</b> <small class="mono">${l.email}</small></div>
                <span class="chip ${LEAD_STATUS_CHIP[l.status]}">${LEAD_STATUS_LABEL[l.status]}${l.score ? ` · ${l.score}` : ""}</span>
              </div>
              <div class="chips">
                <span class="chip">${et?.name ?? "—"}</span>
                ${l.tags.map((t) => html`<span class="chip gold">${t}</span>`)}
                ${l.phone ? html`<span class="chip">${l.phone}</span>` : nothing}
                <span class="chip faint">${relTime(l.createdAt)}</span>
              </div>
              ${l.disqualifiedReason ? html`<p class="muted small">${l.disqualifiedReason}</p>` : nothing}
              ${l.grade || l.ai || et?.intake?.ai?.enabled || l.ruleMatches?.length ? renderLeadQualification(h, l, Boolean(et?.intake?.ai?.enabled && et.intake.ai.mode !== "rules")) : nothing}
              ${Object.keys(l.answers).length ? html`<dl class="kv sch-lead-answers">${Object.entries(l.answers).map(([k, v]) => html`<dt>${qLabel(et, k)}</dt><dd>${v}</dd>`)}</dl>` : nothing}
              <div class="sch-lead-actions">
                <button class="btn sm ghost danger" @click=${async () => { if (confirm(`Delete lead for ${l.name}?`)) await h.act("hub.scheduling.leads.delete", { id: l.id }, "Lead deleted", KEY); }}>Delete</button>
              </div>
            </article>`;
          })}
        </div>`}`;
}

// ── section ─────────────────────────────────────────────────────────────────
export function renderScheduling(h: BusinessHubApp): TemplateResult {
  const st = h.load<Overview>(`${KEY}.overview`, "hub.scheduling.overview", {}, { maxAgeMs: 30_000 });
  if (st.loading) return html`${skeletonKpis(4)}${skeletonRows(5)}`;
  if (!st.data)
    return st.error
      ? html`${errorCard(h, st.error, KEY)}${emptyState({ icon: "bookings", title: "Scheduling could not load", text: "The gateway didn't answer. If the business-agency plugin was just updated, restart the gateway and retry." })}`
      : skeletonRows(5);
  const o = st.data;
  const tab = (TABS.some((t) => t.id === ui(h).schTab) ? ui(h).schTab : "appointments") as Tab;
  let body: TemplateResult;
  switch (tab) {
    case "events": body = renderEventTypes(h, o); break;
    case "leads": body = renderLeads(h, o); break;
    case "availability": body = renderAvailability(h, o); break;
    case "calendars": body = renderCalendars(h, o); break;
    case "public": body = renderPublic(h, o); break;
    default: body = renderAppointments(h, o);
  }
  return html`<div class="sch">
    ${st.error ? errorCard(h, st.error, KEY) : nothing}
    ${renderTop(h, o)}
    <nav class="sch-tabs" aria-label="Scheduling">
      <div class="seg glass" role="tablist">
        ${TABS.map((t) => html`<button role="tab" aria-selected=${tab === t.id} aria-current=${tab === t.id ? "page" : "false"} @click=${() => setTab(h, t.id)}>
          ${icons[t.icon]()}<span>${t.label}</span>${t.id === "appointments" && o.pending ? html`<span class="sch-badge" aria-label="${o.pending} pending">${o.pending}</span>` : nothing}
        </button>`)}
      </div>
    </nav>
    <div role="tabpanel" aria-label=${TABS.find((t) => t.id === tab)!.label}>${body}</div>
    ${renderApptModal(h, o)}
    ${renderEditor(h, o)}
    ${renderEnvModal(h)}
  </div>`;
}
