/** Scheduler contract — shared by the engine, RPCs, agent tool, public pages and the UI. */

export type TimeWindow = { start: string; end: string };

/** Weekly hours keyed by weekday 0 (Sunday) … 6. */
export type WeeklyHours = Partial<Record<"0" | "1" | "2" | "3" | "4" | "5" | "6", TimeWindow[]>>;

export type Schedule = {
  id: string;
  name: string;
  timezone: string;
  weekly: WeeklyHours;
  /** "YYYY-MM-DD" → replacement windows for that date ([] = unavailable all day). */
  overrides: Record<string, TimeWindow[]>;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
};

export type Host = {
  id: string;
  name: string;
  email?: string | null;
  /** Availability for this host; falls back to the event type's schedule. */
  scheduleId?: string | null;
};

export type LocationKind = "google_meet" | "zoom" | "custom_link" | "phone" | "in_person" | "none";

export type EventLocation = {
  kind: LocationKind;
  /** custom_link: the URL · phone: who calls whom / number · in_person: address · zoom: personal meeting link. */
  value?: string | null;
};

export type QuestionType =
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

/** Show-this-question-only-when condition (conditional questions). null = always. */
export type ShowIf = {
  questionId: string;
  /** Answer must equal this (checkbox: "yes"/""). */
  equals?: string;
  /** Answer must be one of these. */
  in?: string[];
  /** Answer must contain this (multiselect). */
  contains?: string;
};

export type Question = {
  id: string;
  label: string;
  type: QuestionType;
  required?: boolean;
  options?: string[];
  /** Placeholder / helper text. */
  placeholder?: string;
  /** Conditional: only render when this holds. */
  showIf?: ShowIf | null;
  /** consent: the consent text the invitee agrees to. */
  consentText?: string;
  /** currency: ISO 4217 code shown next to the input (default "USD"). */
  currency?: string;
};

/**
 * Qualification operators.
 *  numbers / currency: gt gte lt lte between eq ne
 *  text: eq ne contains not_contains starts_with ends_with regex
 *  choices: in (one of) · not_in (not one of) · any_of · all_of · none_of
 *  any answer: answered · blank
 *  email answers / the invitee email: business_email · email_domain
 * Legacy rules (eq ne gte lte contains in) keep their old meaning.
 */
export type QualifyOp =
  | "eq"
  | "ne"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "ends_with"
  | "regex"
  | "in"
  | "not_in"
  | "any_of"
  | "all_of"
  | "none_of"
  | "answered"
  | "blank"
  | "business_email"
  | "email_domain";

/** One test against one answer. `questionId` "$email" = the invitee's email. */
export type QualifyCondition = {
  questionId: string;
  op: QualifyOp;
  value?: string | number | string[];
  /** between: the upper bound (inclusive). */
  value2?: number;
};

/**
 * One qualification rule. Either a single condition (questionId/op/value) or a
 * group of conditions joined with AND (`match: "all"`) / OR (`match: "any"`).
 */
export type QualifyRule = {
  id?: string;
  label?: string;
  questionId: string;
  op: QualifyOp;
  value: string | number | string[];
  value2?: number;
  /** Group mode: when set (≥1), the rule matches on these instead of its own condition. */
  conditions?: QualifyCondition[];
  match?: "all" | "any";
  /** Points added when the rule matches (negative allowed); 0 = a pure gate. */
  points: number;
  /** When true, a match disqualifies the lead regardless of score. */
  disqualify?: boolean;
};

export type LeadGrade = "hot" | "warm" | "cold" | "disqualified";

export type Qualification = {
  rules: QualifyRule[];
  /** Lead scores at or above this are "qualified". */
  qualifyThreshold: number;
  /** Optional: score below or at this is "disqualified" (else rules decide). */
  disqualifyThreshold?: number | null;
  /** Rule points at or above this grade the lead "hot" (default = qualifyThreshold). */
  hotThreshold?: number | null;
  /** Rule points at or above this grade the lead "warm" (default = half of hot). */
  warmThreshold?: number | null;
  /** Shown to disqualified invitees on the thank-you / status page. */
  disqualifyMessage?: string | null;
  /** Tags applied to the CRM contact when qualified. */
  qualifyTags?: string[];
};

/** AI lead qualification (per event type). */
export type AiQualifyConfig = {
  enabled: boolean;
  /** rules = rule points only · ai = the model's score · blended = average of both (0-100). */
  mode: "rules" | "ai" | "blended";
  /** Who the owner wants to talk to. The model scores against this. */
  idealCustomer: string;
  /** 0-100 score at or above this = hot (ai / blended modes). */
  hotThreshold: number;
  /** 0-100 score at or above this = warm (ai / blended modes). */
  warmThreshold: number;
  /** Telegram ping when a lead grades hot. */
  notifyHot: boolean;
};

/** What the AI returned for a lead (or why it could not). */
export type LeadAi = {
  status: "pending" | "done" | "error" | "skipped";
  score: number | null;
  grade: "hot" | "warm" | "cold" | null;
  reasoning: string | null;
  nextStep: string | null;
  model: string | null;
  error: string | null;
  attempts: number;
  at: number | null;
};

/**
 * Answer-based routing: send the invitee to a different event type, or
 * (action "thank_you") end the flow with the intake's alternative offer
 * instead of a call. Rules are evaluated in order; the first match wins.
 */
export type RoutingRule = {
  questionId: string;
  op: "eq" | "in" | "contains";
  value: string | string[];
  /** Target event slug (action "route"). Empty for "thank_you". */
  toEventSlug: string;
  /** Default "route". */
  action?: "route" | "thank_you";
};

/** Shown instead of a calendar when a routing rule ends with "thank_you". */
export type AltOffer = {
  title: string;
  body: string | null;
  ctaLabel: string;
  ctaUrl: string;
  /** Optional secondary link (e.g. "Read the guide"). */
  secondaryLabel?: string | null;
  secondaryUrl?: string | null;
};

/** A/B/C lead tier derived from the grade (hot → A, warm → B, else C). */
export type LeadTier = "A" | "B" | "C";

export type EventType = {
  id: string;
  slug: string;
  name: string;
  description: string;
  status: "active" | "disabled";
  /** public = listed on the booking page · secret = only reachable by its own link. */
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
  location: EventLocation;
  questions: Question[];
  /** Custom lead intake: qualification + routing + branded thank-you. */
  intake: IntakeConfig | null;
  /** Bookings land as `pending` and wait for the owner's approval. */
  requiresConfirmation: boolean;
  /** Reminder offsets, minutes before start. */
  reminders: number[];
  offerId: string | null;
  color: string | null;
  /** Cover / thumbnail image for the booking page (https URL or a path on the page's own origin). */
  coverImage?: string | null;
  createdAt: number;
  updatedAt: number;
};

export type IntakeConfig = {
  /** Show the intake form before slot selection (default true when questions exist). */
  enabled: boolean;
  /** Qualification scoring + disqualify. */
  qualification: Qualification | null;
  /** Answer-based routing to other event types. */
  routing: RoutingRule[];
  /** Branded thank-you headline shown after submit (default: "Thanks, {name}!"). */
  thankYouTitle?: string | null;
  /** Branded thank-you body. */
  thankYouBody?: string | null;
  /** Capture a partial lead even when the invitee does not finish booking. */
  capturePartialLeads: boolean;
  /** AI qualification (null/absent = off). */
  ai?: AiQualifyConfig | null;
  /** No-call outcome for routing rules with action "thank_you". */
  altOffer?: AltOffer | null;
};

export type LeadStatus = "partial" | "qualified" | "disqualified" | "booked";

export type Lead = {
  id: string;
  eventTypeId: string;
  appointmentId: string | null;
  contactId: string | null;
  dealId: string | null;
  status: LeadStatus;
  score: number;
  name: string;
  email: string;
  phone: string | null;
  answers: Record<string, string>;
  tags: string[];
  /** Why a lead was disqualified (rule detail). */
  disqualifiedReason: string | null;
  /** hot / warm / cold / disqualified — the final grade after rules (+ AI). */
  grade: LeadGrade | null;
  /** Final score: rule points (rules mode) or 0-100 (ai / blended). */
  finalScore: number | null;
  /** Labels of the rules that matched, with their points. */
  ruleMatches: Array<{ label: string; points: number; disqualify?: boolean }>;
  /** AI qualification result (null = AI off for this event type). */
  ai: LeadAi | null;
  source: string;
  createdAt: number;
  updatedAt: number;
};

export type AppointmentStatus =
  | "pending"
  | "confirmed"
  | "cancelled"
  | "declined"
  | "rescheduled"
  | "no_show"
  | "completed";

export type AppointmentSource = "direct" | "relay" | "agent" | "admin";

export type Appointment = {
  id: string;
  eventTypeId: string;
  hostId: string;
  status: AppointmentStatus;
  startsAt: number;
  endsAt: number;
  timezone: string;
  name: string;
  email: string;
  phone: string | null;
  answers: Record<string, string>;
  notes: string | null;
  contactId: string | null;
  dealId: string | null;
  locationKind: LocationKind | null;
  joinUrl: string | null;
  calendarEventId: string | null;
  calendarId: string | null;
  source: AppointmentSource;
  relayRequestId: string | null;
  rescheduledFrom: string | null;
  cancelReason: string | null;
  icsSequence: number;
  createdAt: number;
  updatedAt: number;
};

export type CalendarConnection = {
  id: string;
  kind: "google" | "ics";
  label: string;
  /** google: calendar id ("primary") · ics: feed URL (secret — never returned in full). */
  ref: string;
  hostId: string;
  checkConflicts: boolean;
  writeEvents: boolean;
  lastSyncAt: number | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
};

export type Slot = { startsAt: number; endsAt: number; hostIds: string[] };

export type BusyInterval = { start: number; end: number };

export type SchedulerSettings = {
  /** Origin the invitee-facing links use (relay site or the tenant's own public origin). */
  publicBaseUrl: string | null;
  /** Used for call links when an event type says custom_link without a value. */
  defaultCallLink: string | null;
  /** Personal Zoom meeting link (only used when an event type picks zoom). */
  zoomLink: string | null;
  ownerName: string;
  ownerEmail: string | null;
  /** Host avatar / logo on the booking page (https URL or a path on the page's origin). */
  brandAvatarUrl?: string | null;
  /** Alert channel key (alert-channels.json) for lead + booking pings; falls back to the owner DM. */
  leadAlertChannel?: string | null;
  /** DM the owner directly (in addition to the channel) for A-tier leads and bookings. */
  ownerDmTierA?: boolean;
  /** Create a kanban follow-up card for these lead tiers (empty/absent = off). */
  followUp?: { projectId: string; tiers: LeadTier[] } | null;
  /** Ping the owner on Telegram for new / changed / cancelled bookings and reminders. */
  telegramNotify: boolean;
  /** Email confirmations + reminders to invitees through the hub's email sender. */
  emailInvitees: boolean;
  emailSender: { senderId?: string; kind?: string; accountId?: string } | null;
  relay: {
    enabled: boolean;
    url: string | null;
    pollSeconds: number;
    lastPullAt: number | null;
    lastPublishAt: number | null;
    lastError: string | null;
  };
};
