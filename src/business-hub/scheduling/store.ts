/** Scheduler persistence on the shared business-hub SQLite file. */

import type { HubDb } from "../db.js";
import { getMeta, setMeta } from "../db.js";
import { hubId, normalizeEmail, parseJson, str } from "../util.js";
import { assertTimeZone, hm } from "./tz.js";
import { cleanAiConfig, cleanRules } from "./qualify.js";
import type {
  Appointment,
  CalendarConnection,
  EventType,
  Host,
  IntakeConfig,
  Lead,
  LeadAi,
  LeadGrade,
  LeadStatus,
  Question,
  QualifyRule,
  QuestionType,
  Schedule,
  SchedulerSettings,
  TimeWindow,
  WeeklyHours,
} from "./types.js";

type Row = Record<string, unknown>;

const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));

export const OWNER_HOST_ID = "owner";

// ── settings ────────────────────────────────────────────────────────────────

const SETTINGS_KEY = "sched.settings";

export const DEFAULT_SETTINGS: SchedulerSettings = {
  publicBaseUrl: null,
  defaultCallLink: null,
  zoomLink: null,
  ownerName: "Owner",
  ownerEmail: null,
  telegramNotify: true,
  emailInvitees: true,
  emailSender: null,
  relay: {
    enabled: false,
    url: null,
    pollSeconds: 30,
    lastPullAt: null,
    lastPublishAt: null,
    lastError: null,
  },
};

export function getSettings(db: HubDb): SchedulerSettings {
  const raw = parseJson<Partial<SchedulerSettings>>(getMeta(db, SETTINGS_KEY), {});
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    relay: { ...DEFAULT_SETTINGS.relay, ...raw.relay },
  };
}

function cleanUrl(v: unknown, field: string): string | null {
  const s = str(v);
  if (!s) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error(`${field} must be a full https:// URL`);
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.)/.test(u.hostname)))
    throw new Error(`${field} must use https://`);
  return u.toString().replace(/\/$/, "");
}

/**
 * An image reference for the public booking page: a https URL, or an
 * absolute path on the page's own origin ("/covers/x.webp"). Anything else
 * (javascript:, data:, protocol-relative) is rejected.
 */
export function cleanImageRef(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  if (/^\/(?!\/)[\w\-./]{1,200}$/.test(s) && !s.includes("..")) return s;
  try {
    const u = new URL(s);
    if (u.protocol === "https:") return u.toString().slice(0, 500);
  } catch {}
  throw new Error("images must be a https:// URL or a /path on the booking site");
}

/** A https link for visitor-facing CTAs (alt offer). */
function cleanCtaUrl(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol === "https:") return u.toString().slice(0, 500);
  } catch {}
  throw new Error("links must be full https:// URLs");
}

const TIERS = new Set(["A", "B", "C"]);

export function saveSettings(db: HubDb, patch: Partial<SchedulerSettings>): SchedulerSettings {
  const cur = getSettings(db);
  const next: SchedulerSettings = {
    ...cur,
    ...patch,
    relay: {
      ...cur.relay,
      ...Object.fromEntries(Object.entries(patch.relay ?? {}).filter(([, v]) => v !== undefined)),
    },
  };
  if ("publicBaseUrl" in patch)
    next.publicBaseUrl = cleanUrl(patch.publicBaseUrl, "Public booking URL");
  if ("defaultCallLink" in patch)
    next.defaultCallLink = cleanUrl(patch.defaultCallLink, "Default call link");
  if ("zoomLink" in patch) next.zoomLink = cleanUrl(patch.zoomLink, "Zoom link");
  if (patch.relay?.url !== undefined) next.relay.url = cleanUrl(patch.relay.url, "Relay URL");
  next.relay.pollSeconds = clamp(num(next.relay.pollSeconds, 30), 10, 600);
  next.ownerEmail = normalizeEmail(next.ownerEmail) ?? null;
  next.ownerName = str(next.ownerName) ?? "Owner";
  if ("brandAvatarUrl" in patch) next.brandAvatarUrl = cleanImageRef(patch.brandAvatarUrl);
  if ("leadAlertChannel" in patch)
    next.leadAlertChannel = str(patch.leadAlertChannel)?.replace(/[^a-z0-9_-]/gi, "") || null;
  if ("ownerDmTierA" in patch) next.ownerDmTierA = Boolean(patch.ownerDmTierA);
  if ("followUp" in patch) {
    const f = patch.followUp as { projectId?: unknown; tiers?: unknown } | null | undefined;
    const projectId = str(f?.projectId);
    const tiers = (Array.isArray(f?.tiers) ? f.tiers : ["A", "B"])
      .map((t) => String(t).toUpperCase())
      .filter((t) => TIERS.has(t)) as Array<"A" | "B" | "C">;
    next.followUp = projectId ? { projectId, tiers: [...new Set(tiers)] } : null;
  }
  setMeta(db, SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export function patchRelayState(
  db: HubDb,
  patch: Partial<SchedulerSettings["relay"]>,
): SchedulerSettings {
  const cur = getSettings(db);
  setMeta(db, SETTINGS_KEY, JSON.stringify({ ...cur, relay: { ...cur.relay, ...patch } }));
  return getSettings(db);
}

// ── schedules ───────────────────────────────────────────────────────────────

function cleanWindows(list: unknown): TimeWindow[] {
  if (!Array.isArray(list)) return [];
  const out: TimeWindow[] = [];
  for (const w of list) {
    const start = str((w as TimeWindow)?.start);
    const end = str((w as TimeWindow)?.end);
    if (!start || !end) continue;
    if (hm(end) <= hm(start)) throw new Error(`window ${start}–${end} ends before it starts`);
    out.push({ start, end });
  }
  return out.sort((a, b) => hm(a.start) - hm(b.start));
}

function rowToSchedule(r: Row): Schedule {
  return {
    id: String(r.id),
    name: String(r.name),
    timezone: String(r.timezone),
    weekly: parseJson<WeeklyHours>(r.weekly, {}),
    overrides: parseJson<Record<string, TimeWindow[]>>(r.overrides, {}),
    isDefault: Boolean(r.is_default),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export const DEFAULT_WEEKLY: WeeklyHours = {
  "1": [{ start: "09:00", end: "17:00" }],
  "2": [{ start: "09:00", end: "17:00" }],
  "3": [{ start: "09:00", end: "17:00" }],
  "4": [{ start: "09:00", end: "17:00" }],
  "5": [{ start: "09:00", end: "17:00" }],
};

export function listSchedules(db: HubDb): Schedule[] {
  return (
    db.prepare("SELECT * FROM sched_schedules ORDER BY is_default DESC, name").all() as Row[]
  ).map(rowToSchedule);
}

export function getSchedule(db: HubDb, id: string | null | undefined): Schedule | null {
  if (!id) return null;
  const r = db.prepare("SELECT * FROM sched_schedules WHERE id=?").get(id) as Row | undefined;
  return r ? rowToSchedule(r) : null;
}

export function defaultSchedule(db: HubDb, timezone = "UTC"): Schedule {
  const r = db.prepare("SELECT * FROM sched_schedules WHERE is_default=1 LIMIT 1").get() as
    | Row
    | undefined;
  if (r) return rowToSchedule(r);
  return saveSchedule(db, {
    name: "Working hours",
    timezone,
    weekly: DEFAULT_WEEKLY,
    isDefault: true,
  });
}

export function saveSchedule(
  db: HubDb,
  input: Partial<Schedule> & { name?: string; timezone?: string },
): Schedule {
  const cur = input.id ? getSchedule(db, input.id) : null;
  if (input.id && !cur) throw new Error("schedule not found");
  const timezone = assertTimeZone(str(input.timezone) ?? cur?.timezone ?? "UTC");
  const weeklyIn = (input.weekly ?? cur?.weekly ?? DEFAULT_WEEKLY) as Record<string, unknown>;
  const weekly: WeeklyHours = {};
  for (const d of ["0", "1", "2", "3", "4", "5", "6"] as const) {
    const w = cleanWindows(weeklyIn[d]);
    if (w.length) weekly[d] = w;
  }
  const overridesIn = (input.overrides ?? cur?.overrides ?? {}) as Record<string, unknown>;
  const overrides: Record<string, TimeWindow[]> = {};
  for (const [date, list] of Object.entries(overridesIn)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`invalid override date: ${date}`);
    overrides[date] = cleanWindows(list);
  }
  const now = Date.now();
  const id = cur?.id ?? hubId("sch");
  const isDefault = input.isDefault ?? cur?.isDefault ?? false;
  if (isDefault) db.prepare("UPDATE sched_schedules SET is_default=0 WHERE id<>?").run(id);
  const name = str(input.name) ?? cur?.name ?? "Availability";
  if (cur)
    db.prepare(
      "UPDATE sched_schedules SET name=?,timezone=?,weekly=?,overrides=?,is_default=?,updated_at=? WHERE id=?",
    ).run(
      name,
      timezone,
      JSON.stringify(weekly),
      JSON.stringify(overrides),
      isDefault ? 1 : 0,
      now,
      id,
    );
  else
    db.prepare(
      "INSERT INTO sched_schedules(id,name,timezone,weekly,overrides,is_default,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    ).run(
      id,
      name,
      timezone,
      JSON.stringify(weekly),
      JSON.stringify(overrides),
      isDefault ? 1 : 0,
      now,
      now,
    );
  return getSchedule(db, id)!;
}

// ── event types ─────────────────────────────────────────────────────────────

function rowToEventType(r: Row): EventType {
  return {
    id: String(r.id),
    slug: String(r.slug),
    name: String(r.name),
    description: String(r.description ?? ""),
    status: r.status === "disabled" ? "disabled" : "active",
    visibility: r.visibility === "secret" ? "secret" : "public",
    durationMin: Number(r.duration_min),
    bufferBeforeMin: Number(r.buffer_before_min),
    bufferAfterMin: Number(r.buffer_after_min),
    minNoticeMin: Number(r.min_notice_min),
    horizonDays: Number(r.horizon_days),
    slotStepMin: Number(r.slot_step_min),
    dailyLimit: r.daily_limit == null ? null : Number(r.daily_limit),
    weeklyLimit: r.weekly_limit == null ? null : Number(r.weekly_limit),
    scheduleId: (r.schedule_id as string) ?? null,
    hosts: parseJson<Host[]>(r.hosts, []),
    assignment: r.assignment === "round_robin" ? "round_robin" : "single",
    location: parseJson(r.location, { kind: "none" as const }),
    questions: parseJson<Question[]>(r.questions, []),
    intake: parseJson<IntakeConfig | null>(r.intake, null),
    requiresConfirmation: Boolean(r.requires_confirmation),
    reminders: parseJson<number[]>(r.reminders, [1440, 60]),
    offerId: (r.offer_id as string) ?? null,
    color: (r.color as string) ?? null,
    coverImage: (r.cover_image as string) ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function slugify(v: string): string {
  return (
    v
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "meeting"
  );
}

export function listEventTypes(db: HubDb, opts: { activeOnly?: boolean } = {}): EventType[] {
  const rows = db
    .prepare(
      `SELECT * FROM sched_event_types ${opts.activeOnly ? "WHERE status='active'" : ""} ORDER BY created_at`,
    )
    .all() as Row[];
  return rows.map(rowToEventType);
}

export function getEventType(db: HubDb, idOrSlug: string): EventType | null {
  const r = db
    .prepare("SELECT * FROM sched_event_types WHERE id=? OR slug=? LIMIT 1")
    .get(idOrSlug, idOrSlug) as Row | undefined;
  return r ? rowToEventType(r) : null;
}

const LOCATION_KINDS = new Set([
  "google_meet",
  "zoom",
  "custom_link",
  "phone",
  "in_person",
  "none",
]);
const QUESTION_TYPES = new Set<QuestionType>([
  "text",
  "textarea",
  "email",
  "phone",
  "select",
  "multiselect",
  "checkbox",
  "number",
  "currency",
  "date",
  "consent",
]);

const NUM = (v: unknown) => Number(v);
function cleanQualifyRules(rules: unknown): QualifyRule[] {
  return cleanRules(rules);
}

const optInt = (v: unknown): number | null =>
  v === null || v === undefined || v === "" || !Number.isFinite(Number(v))
    ? null
    : Math.round(Number(v));

function cleanIntake(input: unknown, cur: IntakeConfig | null): IntakeConfig | null {
  if (input === null) return null;
  const i = (input ?? {}) as Record<string, unknown>;
  const enabled = i.enabled !== undefined ? Boolean(i.enabled) : (cur?.enabled ?? true);
  const q = (i.qualification ?? cur?.qualification ?? null) as Record<string, unknown> | null;
  const qualification = q
    ? {
        rules: cleanQualifyRules(q.rules),
        qualifyThreshold: Math.max(0, Math.round(NUM(q.qualifyThreshold) || 0)),
        hotThreshold: optInt(q.hotThreshold),
        warmThreshold: optInt(q.warmThreshold),
        disqualifyThreshold:
          q.disqualifyThreshold === null || q.disqualifyThreshold === undefined
            ? null
            : Math.round(NUM(q.disqualifyThreshold)),
        disqualifyMessage: str(q.disqualifyMessage) ?? null,
        qualifyTags: Array.isArray(q.qualifyTags)
          ? q.qualifyTags.map(String).filter(Boolean).slice(0, 20)
          : [],
      }
    : null;
  const routingIn = (i.routing ?? cur?.routing ?? []) as Record<string, unknown>[];
  const routing = Array.isArray(routingIn)
    ? (routingIn
        .map((r) => {
          const questionId = str(r.questionId) ?? "";
          const op = str(r.op) ?? "";
          const action = r.action === "thank_you" ? "thank_you" : "route";
          const toEventSlug = action === "thank_you" ? "" : (str(r.toEventSlug) ?? "");
          if (!questionId || !["eq", "in", "contains"].includes(op)) return null;
          if (action === "route" && !toEventSlug) return null;
          const value =
            op === "in" && Array.isArray(r.value) ? r.value.map(String) : String(r.value ?? "");
          return { questionId, op: op as "eq" | "in" | "contains", value, toEventSlug, action };
        })
        .filter(Boolean)
        .slice(0, 20) as EventType["intake"] extends null
        ? never
        : NonNullable<EventType["intake"]>["routing"])
    : [];
  return {
    enabled,
    qualification,
    routing,
    thankYouTitle: str(i.thankYouTitle) ?? cur?.thankYouTitle ?? null,
    thankYouBody: str(i.thankYouBody) ?? cur?.thankYouBody ?? null,
    capturePartialLeads:
      i.capturePartialLeads !== undefined
        ? Boolean(i.capturePartialLeads)
        : (cur?.capturePartialLeads ?? true),
    ai: cleanAiConfig(i.ai, cur?.ai ?? null),
    altOffer: cleanAltOffer(i.altOffer !== undefined ? i.altOffer : (cur?.altOffer ?? null)),
  };
}

function cleanAltOffer(v: unknown): IntakeConfig["altOffer"] {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const title = str(o.title)?.slice(0, 160);
  const ctaLabel = str(o.ctaLabel)?.slice(0, 60);
  const ctaUrl = cleanCtaUrl(o.ctaUrl);
  if (!title || !ctaLabel || !ctaUrl)
    throw new Error("the no-call offer needs a title, a button label and a https link");
  const secondaryUrl = cleanCtaUrl(o.secondaryUrl);
  return {
    title,
    body: str(o.body)?.slice(0, 1200) ?? null,
    ctaLabel,
    ctaUrl,
    secondaryLabel: secondaryUrl ? (str(o.secondaryLabel)?.slice(0, 60) ?? "Learn more") : null,
    secondaryUrl,
  };
}

export function saveEventType(db: HubDb, input: Partial<EventType> & { name?: string }): EventType {
  const cur = input.id ? getEventType(db, input.id) : null;
  if (input.id && !cur) throw new Error("event type not found");
  const name = str(input.name) ?? cur?.name;
  if (!name) throw new Error("name required");
  let slug = slugify(str(input.slug) ?? cur?.slug ?? name);
  const taken = (s: string) =>
    Boolean(
      db.prepare("SELECT 1 FROM sched_event_types WHERE slug=? AND id<>?").get(s, cur?.id ?? ""),
    );
  if (str(input.slug) && taken(slug)) throw new Error(`the link /${slug} is already used`);
  for (let i = 2; taken(slug); i++) slug = `${slugify(name)}-${i}`;
  const scheduleId = input.scheduleId !== undefined ? input.scheduleId : (cur?.scheduleId ?? null);
  if (scheduleId && !getSchedule(db, scheduleId)) throw new Error("schedule not found");
  const hostsIn = (input.hosts ?? cur?.hosts ?? []) as Host[];
  const hosts: Host[] = hostsIn
    .map((h) => ({
      id: str(h.id) ?? hubId("host"),
      name: str(h.name) ?? "Host",
      email: normalizeEmail(h.email) ?? null,
      scheduleId: str(h.scheduleId) ?? null,
    }))
    .filter((h, i, arr) => arr.findIndex((x) => x.id === h.id) === i);
  if (!hosts.length)
    hosts.push({ id: OWNER_HOST_ID, name: "Owner", email: null, scheduleId: null });
  const location = { ...(cur?.location ?? { kind: "none" }), ...input.location };
  if (!LOCATION_KINDS.has(location.kind)) throw new Error(`unknown location: ${location.kind}`);
  location.value = str(location.value) ?? null;
  const questions: Question[] = (input.questions ?? cur?.questions ?? []).map((q, i) => {
    if (!QUESTION_TYPES.has(q.type)) throw new Error(`unknown question type: ${q.type}`);
    const label = str(q.label);
    if (!label) throw new Error("every question needs a label");
    const needsOptions = q.type === "select" || q.type === "multiselect";
    const options = needsOptions
      ? (q.options ?? []).map(String).filter(Boolean).slice(0, 30)
      : undefined;
    if (needsOptions && (!options || options.length < 1))
      throw new Error(`"${label}" needs at least one option`);
    const showIf =
      q.showIf && str(q.showIf.questionId)
        ? {
            questionId: str(q.showIf.questionId)!,
            equals: str(q.showIf.equals) ?? undefined,
            in: Array.isArray(q.showIf.in) ? q.showIf.in.map(String) : undefined,
            contains: str(q.showIf.contains) ?? undefined,
          }
        : null;
    return {
      id: str(q.id) ?? `q${i + 1}`,
      label: label.slice(0, 200),
      type: q.type,
      required: Boolean(q.required),
      options,
      placeholder: str(q.placeholder)?.slice(0, 200) ?? undefined,
      showIf: showIf && (showIf.equals || showIf.in || showIf.contains) ? showIf : null,
      consentText:
        q.type === "consent" ? (str(q.consentText)?.slice(0, 1000) ?? undefined) : undefined,
      currency:
        q.type === "currency"
          ? str(q.currency)
              ?.toUpperCase()
              .replace(/[^A-Z]/g, "")
              .slice(0, 3) || "USD"
          : undefined,
    };
  });
  const v = {
    durationMin: clamp(num(input.durationMin ?? cur?.durationMin, 30), 5, 480),
    bufferBeforeMin: clamp(num(input.bufferBeforeMin ?? cur?.bufferBeforeMin, 0), 0, 240),
    bufferAfterMin: clamp(num(input.bufferAfterMin ?? cur?.bufferAfterMin, 0), 0, 240),
    minNoticeMin: clamp(num(input.minNoticeMin ?? cur?.minNoticeMin, 240), 0, 60 * 24 * 30),
    horizonDays: clamp(num(input.horizonDays ?? cur?.horizonDays, 30), 1, 365),
    slotStepMin: clamp(num(input.slotStepMin ?? cur?.slotStepMin, 30), 5, 240),
    dailyLimit: input.dailyLimit === undefined ? (cur?.dailyLimit ?? null) : input.dailyLimit,
    weeklyLimit: input.weeklyLimit === undefined ? (cur?.weeklyLimit ?? null) : input.weeklyLimit,
  };
  const limit = (x: number | null) => (x == null || !Number(x) ? null : clamp(Number(x), 1, 200));
  const reminders = [...new Set((input.reminders ?? cur?.reminders ?? [1440, 60]).map(Number))]
    .filter((m) => Number.isFinite(m) && m >= 5 && m <= 60 * 24 * 14)
    .sort((a, b) => b - a)
    .slice(0, 4);
  const now = Date.now();
  const id = cur?.id ?? hubId("evt");
  const intake = cleanIntake(
    input.intake !== undefined ? input.intake : cur?.intake,
    cur?.intake ?? null,
  );
  const vals = [
    slug,
    name.slice(0, 120),
    (str(input.description) ?? (input.description === "" ? "" : cur?.description) ?? "").slice(
      0,
      2000,
    ),
    (input.status ?? cur?.status) === "disabled" ? "disabled" : "active",
    (input.visibility ?? cur?.visibility) === "secret" ? "secret" : "public",
    v.durationMin,
    v.bufferBeforeMin,
    v.bufferAfterMin,
    v.minNoticeMin,
    v.horizonDays,
    v.slotStepMin,
    limit(v.dailyLimit),
    limit(v.weeklyLimit),
    scheduleId,
    JSON.stringify(hosts),
    (input.assignment ?? cur?.assignment) === "round_robin" && hosts.length > 1
      ? "round_robin"
      : "single",
    JSON.stringify(location),
    JSON.stringify(questions),
    JSON.stringify(intake),
    (input.requiresConfirmation ?? cur?.requiresConfirmation) ? 1 : 0,
    JSON.stringify(reminders),
    input.offerId !== undefined ? (str(input.offerId) ?? null) : (cur?.offerId ?? null),
    str(input.color) ?? cur?.color ?? null,
    input.coverImage !== undefined ? cleanImageRef(input.coverImage) : (cur?.coverImage ?? null),
  ];
  if (cur)
    db.prepare(
      `UPDATE sched_event_types SET slug=?,name=?,description=?,status=?,visibility=?,duration_min=?,buffer_before_min=?,buffer_after_min=?,min_notice_min=?,horizon_days=?,slot_step_min=?,daily_limit=?,weekly_limit=?,schedule_id=?,hosts=?,assignment=?,location=?,questions=?,intake=?,requires_confirmation=?,reminders=?,offer_id=?,color=?,cover_image=?,updated_at=? WHERE id=?`,
    ).run(...vals, now, id);
  else
    db.prepare(
      `INSERT INTO sched_event_types(slug,name,description,status,visibility,duration_min,buffer_before_min,buffer_after_min,min_notice_min,horizon_days,slot_step_min,daily_limit,weekly_limit,schedule_id,hosts,assignment,location,questions,intake,requires_confirmation,reminders,offer_id,color,cover_image,created_at,updated_at,id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(...vals, now, now, id);
  return getEventType(db, id)!;
}

export function deleteEventType(db: HubDb, id: string): { deleted: boolean; disabled: boolean } {
  const used = db.prepare("SELECT 1 FROM sched_appointments WHERE event_type_id=? LIMIT 1").get(id);
  if (used) {
    db.prepare("UPDATE sched_event_types SET status='disabled',updated_at=? WHERE id=?").run(
      Date.now(),
      id,
    );
    return { deleted: false, disabled: true };
  }
  const r = db.prepare("DELETE FROM sched_event_types WHERE id=?").run(id);
  return { deleted: r.changes > 0, disabled: false };
}

// ── appointments ────────────────────────────────────────────────────────────

export function rowToAppointment(r: Row): Appointment {
  return {
    id: String(r.id),
    eventTypeId: String(r.event_type_id),
    hostId: String(r.host_id),
    status: r.status as Appointment["status"],
    startsAt: Number(r.starts_at),
    endsAt: Number(r.ends_at),
    timezone: String(r.timezone),
    name: String(r.name),
    email: String(r.email),
    phone: (r.phone as string) ?? null,
    answers: parseJson<Record<string, string>>(r.answers, {}),
    notes: (r.notes as string) ?? null,
    contactId: (r.contact_id as string) ?? null,
    dealId: (r.deal_id as string) ?? null,
    locationKind: (r.location_kind as Appointment["locationKind"]) ?? null,
    joinUrl: (r.join_url as string) ?? null,
    calendarEventId: (r.calendar_event_id as string) ?? null,
    calendarId: (r.calendar_id as string) ?? null,
    source: (r.source as Appointment["source"]) ?? "direct",
    relayRequestId: (r.relay_request_id as string) ?? null,
    rescheduledFrom: (r.rescheduled_from as string) ?? null,
    cancelReason: (r.cancel_reason as string) ?? null,
    icsSequence: Number(r.ics_sequence ?? 0),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function getAppointment(db: HubDb, id: string): Appointment | null {
  const r = db.prepare("SELECT * FROM sched_appointments WHERE id=?").get(id) as Row | undefined;
  return r ? rowToAppointment(r) : null;
}

export function listAppointments(
  db: HubDb,
  opts: { from?: number; to?: number; status?: string; eventTypeId?: string; limit?: number } = {},
): Appointment[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.from != null) (where.push("ends_at>=?"), args.push(opts.from));
  if (opts.to != null) (where.push("starts_at<=?"), args.push(opts.to));
  if (opts.status) (where.push("status=?"), args.push(opts.status));
  if (opts.eventTypeId) (where.push("event_type_id=?"), args.push(opts.eventTypeId));
  args.push(clamp(num(opts.limit, 200), 1, 1000));
  return (
    db
      .prepare(
        `SELECT * FROM sched_appointments ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY starts_at LIMIT ?`,
      )
      .all(...args) as Row[]
  ).map(rowToAppointment);
}

/** Statuses that hold a slot on the calendar. */
export const HOLDING = ["pending", "confirmed"] as const;

// ── calendars ───────────────────────────────────────────────────────────────

function rowToCalendar(r: Row): CalendarConnection {
  return {
    id: String(r.id),
    kind: r.kind === "google" ? "google" : "ics",
    label: String(r.label),
    ref: String(r.ref),
    hostId: String(r.host_id),
    checkConflicts: Boolean(r.check_conflicts),
    writeEvents: Boolean(r.write_events),
    lastSyncAt: r.last_sync_at == null ? null : Number(r.last_sync_at),
    lastError: (r.last_error as string) ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function listCalendars(db: HubDb): CalendarConnection[] {
  return (db.prepare("SELECT * FROM sched_calendars ORDER BY created_at").all() as Row[]).map(
    rowToCalendar,
  );
}

/** ICS feed URLs are secrets (anyone holding one reads the calendar) — mask for the UI. */
export function redactCalendar(c: CalendarConnection): CalendarConnection {
  if (c.kind !== "ics") return c;
  try {
    const u = new URL(c.ref);
    return { ...c, ref: `${u.protocol}//${u.host}/…` };
  } catch {
    return { ...c, ref: "…" };
  }
}

export function saveCalendar(
  db: HubDb,
  input: Partial<CalendarConnection> & { kind?: "google" | "ics" },
): CalendarConnection {
  const cur = input.id
    ? ((db.prepare("SELECT * FROM sched_calendars WHERE id=?").get(input.id) as Row | undefined) ??
      null)
    : null;
  if (input.id && !cur) throw new Error("calendar not found");
  const kind = (input.kind ?? (cur?.kind as string)) === "google" ? "google" : "ics";
  let ref =
    str(input.ref) ?? (cur?.ref as string | undefined) ?? (kind === "google" ? "primary" : null);
  if (!ref) throw new Error("calendar feed URL required");
  if (kind === "ics" && str(input.ref)) {
    ref = ref.replace(/^webcal:\/\//i, "https://");
    const u = new URL(ref);
    if (u.protocol !== "https:" && u.protocol !== "http:")
      throw new Error("ICS feed must be http(s)");
  }
  const now = Date.now();
  const id = (cur?.id as string) ?? hubId("cal");
  const label =
    str(input.label) ??
    (cur?.label as string) ??
    (kind === "google" ? "Google Calendar" : "ICS calendar");
  const vals = [
    kind,
    label,
    ref,
    str(input.hostId) ?? (cur?.host_id as string) ?? OWNER_HOST_ID,
    (input.checkConflicts ?? (cur ? Boolean(cur.check_conflicts) : true)) ? 1 : 0,
    kind === "google" && (input.writeEvents ?? (cur ? Boolean(cur.write_events) : true)) ? 1 : 0,
  ];
  if (cur)
    db.prepare(
      "UPDATE sched_calendars SET kind=?,label=?,ref=?,host_id=?,check_conflicts=?,write_events=?,updated_at=? WHERE id=?",
    ).run(...vals, now, id);
  else
    db.prepare(
      "INSERT INTO sched_calendars(kind,label,ref,host_id,check_conflicts,write_events,created_at,updated_at,id) VALUES(?,?,?,?,?,?,?,?,?)",
    ).run(...vals, now, now, id);
  return rowToCalendar(db.prepare("SELECT * FROM sched_calendars WHERE id=?").get(id) as Row);
}

export function deleteCalendar(db: HubDb, id: string): boolean {
  db.prepare("DELETE FROM sched_busy WHERE calendar_id=?").run(id);
  return db.prepare("DELETE FROM sched_calendars WHERE id=?").run(id).changes > 0;
}

export function setCalendarSync(
  db: HubDb,
  id: string,
  error: string | null,
  now = Date.now(),
): void {
  db.prepare("UPDATE sched_calendars SET last_sync_at=?,last_error=?,updated_at=? WHERE id=?").run(
    now,
    error,
    now,
    id,
  );
}

export function replaceBusy(
  db: HubDb,
  calendarId: string,
  busy: Array<{ start: number; end: number }>,
) {
  db.transaction(() => {
    db.prepare("DELETE FROM sched_busy WHERE calendar_id=?").run(calendarId);
    const ins = db.prepare("INSERT INTO sched_busy(calendar_id,starts_at,ends_at) VALUES(?,?,?)");
    for (const b of busy) ins.run(calendarId, b.start, b.end);
  })();
}

// ── leads (custom intake) ────────────────────────────────────────────────────

function rowToLead(r: Row): Lead {
  return {
    id: String(r.id),
    eventTypeId: String(r.event_type_id),
    appointmentId: (r.appointment_id as string) ?? null,
    contactId: (r.contact_id as string) ?? null,
    dealId: (r.deal_id as string) ?? null,
    status: (r.status as LeadStatus) ?? "partial",
    score: Number(r.score ?? 0),
    name: String(r.name ?? ""),
    email: String(r.email ?? ""),
    phone: (r.phone as string) ?? null,
    answers: parseJson<Record<string, string>>(r.answers, {}),
    tags: parseJson<string[]>(r.tags, []),
    disqualifiedReason: (r.disqualified_reason as string) ?? null,
    grade: (r.grade as LeadGrade) ?? null,
    finalScore: r.final_score == null ? null : Number(r.final_score),
    ruleMatches: parseJson<Lead["ruleMatches"]>(r.rule_matches, []),
    ai: parseJson<LeadAi | null>(r.ai, null),
    source: String(r.source ?? "booking_page"),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function getLead(db: HubDb, id: string): Lead | null {
  const r = db.prepare("SELECT * FROM sched_leads WHERE id=?").get(id) as Row | undefined;
  return r ? rowToLead(r) : null;
}

export function listLeads(
  db: HubDb,
  opts: { eventTypeId?: string; status?: string; limit?: number; from?: number; to?: number } = {},
): Lead[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.eventTypeId) (where.push("event_type_id=?"), args.push(opts.eventTypeId));
  if (opts.status) (where.push("status=?"), args.push(opts.status));
  if (opts.from != null) (where.push("created_at>=?"), args.push(opts.from));
  if (opts.to != null) (where.push("created_at<=?"), args.push(opts.to));
  args.push(clamp(num(opts.limit, 200), 1, 1000));
  return (
    db
      .prepare(
        `SELECT * FROM sched_leads ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`,
      )
      .all(...args) as Row[]
  ).map(rowToLead);
}

export function findPartialLead(db: HubDb, eventTypeId: string, email: string): Lead | null {
  const r = db
    .prepare(
      "SELECT * FROM sched_leads WHERE event_type_id=? AND email=? AND status='partial' ORDER BY created_at DESC LIMIT 1",
    )
    .get(eventTypeId, email) as Row | undefined;
  return r ? rowToLead(r) : null;
}

/**
 * The lead a new booking should attach to: the newest lead for this event type
 * + email that has no appointment yet (any status), captured in the last 7 days.
 */
export function findLinkableLead(
  db: HubDb,
  eventTypeId: string,
  email: string,
  now = Date.now(),
): Lead | null {
  const r = db
    .prepare(
      "SELECT * FROM sched_leads WHERE event_type_id=? AND email=? AND appointment_id IS NULL AND created_at>=? ORDER BY created_at DESC LIMIT 1",
    )
    .get(eventTypeId, email, now - 7 * 86_400_000) as Row | undefined;
  return r ? rowToLead(r) : null;
}

/** A lead for this event type + email that was already booked in the last 24 h. */
export function findRecentBookedLead(
  db: HubDb,
  eventTypeId: string,
  email: string,
  now = Date.now(),
): Lead | null {
  const r = db
    .prepare(
      "SELECT * FROM sched_leads WHERE event_type_id=? AND email=? AND status='booked' AND appointment_id IS NOT NULL AND updated_at>=? ORDER BY updated_at DESC LIMIT 1",
    )
    .get(eventTypeId, email, now - 86_400_000) as Row | undefined;
  return r ? rowToLead(r) : null;
}

/** Leads whose AI qualification is still pending (crash / restart recovery). */
export function listPendingAiLeads(db: HubDb, olderThan: number, limit = 5): Lead[] {
  return (
    db
      .prepare(
        "SELECT * FROM sched_leads WHERE ai IS NOT NULL AND json_extract(ai,'$.status')='pending' AND updated_at<=? ORDER BY updated_at LIMIT ?",
      )
      .all(olderThan, limit) as Row[]
  ).map(rowToLead);
}

export function saveLead(db: HubDb, input: Partial<Lead> & { eventTypeId?: string }): Lead {
  const cur = input.id ? getLead(db, input.id) : null;
  if (input.id && !cur) throw new Error("lead not found");
  const now = Date.now();
  const id = cur?.id ?? hubId("lead");
  const vals = [
    input.eventTypeId ?? cur?.eventTypeId ?? "",
    input.appointmentId ?? cur?.appointmentId ?? null,
    input.contactId ?? cur?.contactId ?? null,
    input.dealId ?? cur?.dealId ?? null,
    input.status ?? cur?.status ?? "partial",
    Math.round(Number(input.score ?? cur?.score ?? 0)),
    str(input.name) ?? cur?.name ?? "",
    normalizeEmail(input.email) ?? cur?.email ?? "",
    str(input.phone) ?? cur?.phone ?? null,
    JSON.stringify(input.answers ?? cur?.answers ?? {}),
    JSON.stringify(input.tags ?? cur?.tags ?? []),
    input.disqualifiedReason === null
      ? null
      : (str(input.disqualifiedReason) ?? cur?.disqualifiedReason ?? null),
    str(input.source) ?? cur?.source ?? "booking_page",
    input.grade !== undefined ? input.grade : (cur?.grade ?? null),
    input.finalScore !== undefined
      ? input.finalScore == null
        ? null
        : Math.round(input.finalScore)
      : (cur?.finalScore ?? null),
    JSON.stringify(input.ruleMatches ?? cur?.ruleMatches ?? []),
    input.ai !== undefined
      ? input.ai == null
        ? null
        : JSON.stringify(input.ai)
      : cur?.ai
        ? JSON.stringify(cur.ai)
        : null,
  ];
  if (cur)
    db.prepare(
      `UPDATE sched_leads SET event_type_id=?,appointment_id=?,contact_id=?,deal_id=?,status=?,score=?,name=?,email=?,phone=?,answers=?,tags=?,disqualified_reason=?,source=?,grade=?,final_score=?,rule_matches=?,ai=?,updated_at=? WHERE id=?`,
    ).run(...vals, now, id);
  else
    db.prepare(
      `INSERT INTO sched_leads(event_type_id,appointment_id,contact_id,deal_id,status,score,name,email,phone,answers,tags,disqualified_reason,source,grade,final_score,rule_matches,ai,created_at,updated_at,id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(...vals, now, now, id);
  return getLead(db, id)!;
}

export function deleteLead(db: HubDb, id: string): boolean {
  return db.prepare("DELETE FROM sched_leads WHERE id=?").run(id).changes > 0;
}
