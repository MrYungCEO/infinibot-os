/**
 * Instance side of the booking relay: publish free slots, PULL sealed
 * requests, process them through the engine, ACK PII-free results. Every call
 * is outbound from the instance, so a tailnet-only install needs no inbound
 * route at all.
 */

import type { HubDb } from "../../db.js";
import { getMeta, setMeta } from "../../db.js";
import {
  appointmentFromToken,
  availableSlots,
  book,
  captureLead,
  cancel,
  links,
  locationLabel,
  reschedule,
  SchedulingError,
  type SchedulerDeps,
} from "../engine.js";
import {
  getEventType,
  getSettings,
  listEventTypes,
  patchRelayState,
  rowToAppointment,
} from "../store.js";
import type { Appointment, EventType } from "../types.js";
import type { AckBody, ManageRecord, PublicEventType, Snapshot, StatusRecord } from "./core.js";
import { bookingCrypto as C, type SealedEnvelope } from "./webcrypto.js";

export type RelayKeys = {
  enc: { publicJwk: JsonWebKey; privateJwk: JsonWebKey };
  secret: string;
  fingerprint: string;
  createdAt: number;
};

const KEYS = "sched.relay.keys";

export function getRelayKeys(db: HubDb): RelayKeys | null {
  const raw = getMeta(db, KEYS);
  return raw ? (JSON.parse(raw) as RelayKeys) : null;
}

/** Create (or rotate) the instance's relay keys. Rotation invalidates in-flight sealed requests. */
export async function ensureRelayKeys(
  db: HubDb,
  opts: { rotate?: boolean } = {},
): Promise<RelayKeys> {
  const cur = getRelayKeys(db);
  if (cur && !opts.rotate) return cur;
  const enc = await C.generateEncryptionKey();
  const keys: RelayKeys = {
    enc,
    secret: C.b64u(globalThis.crypto.getRandomValues(new Uint8Array(32))),
    fingerprint: await C.keyFingerprint(enc.publicJwk),
    createdAt: Date.now(),
  };
  setMeta(db, KEYS, JSON.stringify(keys));
  return keys;
}

// ── snapshot ────────────────────────────────────────────────────────────────

export function publicEventType(deps: SchedulerDeps, et: EventType): PublicEventType {
  const { slots, timezone } = availableSlots(deps, et.id, { max: 2000 });
  const intake = et.intake;
  return {
    slug: et.slug,
    name: et.name,
    description: et.description,
    durationMin: et.durationMin,
    // Never publish private call links — those go only to confirmed invitees.
    locationLabel: {
      google_meet: "Google Meet",
      zoom: "Zoom",
      custom_link: "Video call",
      phone: "Phone call",
      in_person: "In person",
      none: "Online",
    }[et.location.kind],
    visibility: et.visibility,
    questions: et.questions,
    coverImage: et.coverImage ?? null,
    timezone,
    slots: slots.map((s) => s.startsAt),
    intake: intake
      ? {
          enabled: intake.enabled,
          thankYouTitle: intake.thankYouTitle ?? null,
          thankYouBody: intake.thankYouBody ?? null,
          // Qualification rules are NOT published (business logic + could leak).
          routing: intake.routing ?? [],
          altOffer: intake.altOffer ?? null,
        }
      : null,
  };
}

export function buildSnapshot(deps: SchedulerDeps, keys: RelayKeys, powBits = 14): Snapshot {
  const settings = getSettings(deps.db);
  return {
    v: 1,
    publishedAt: deps.now ? deps.now() : Date.now(),
    host: { name: settings.ownerName, avatar: settings.brandAvatarUrl ?? null },
    encKey: keys.enc.publicJwk,
    powBits,
    eventTypes: listEventTypes(deps.db, { activeOnly: true }).map((et) =>
      publicEventType(deps, et),
    ),
  };
}

// ── processing ──────────────────────────────────────────────────────────────

type Payload = {
  v: 1;
  kind: "book" | "cancel" | "reschedule" | "lead";
  requestId: string;
  ts: number;
  eventSlug?: string;
  startsAt?: number;
  name?: string;
  email?: string;
  phone?: string;
  timezone?: string;
  answers?: Record<string, unknown>;
  notes?: string;
  manageToken?: string;
  reason?: string;
  /** lead: a partial intake submission (no slot picked yet). */
  partial?: boolean;
  /** Where the visitor came from ("site-start", "site-contact", …). */
  source?: string;
  /** lead: the embedding site already alerted the owner. */
  notified?: boolean;
  utm?: Record<string, string>;
  ref?: string;
  /** lead + notified: the tier the embedding site announced ("A" | "B" | "C"; null = unscored). */
  tier?: string | null /** book: the embedding site asked the intake itself (ia=1). */;
  intakeAsked?: boolean;
};

const cleanUtm = (v: unknown): Record<string, string> | null => {
  if (!v || typeof v !== "object") return null;
  const out: Record<string, string> = {};
  for (const k of ["source", "medium", "campaign", "term", "content"]) {
    const x = (v as Record<string, unknown>)[k];
    if (typeof x === "string" && x.trim()) out[k] = x.trim().slice(0, 120);
  }
  return Object.keys(out).length ? out : null;
};

export async function manageKey(token: string): Promise<string> {
  return C.sha256Hex(`manage:${token}`);
}

export function manageRecord(deps: SchedulerDeps, a: Appointment): ManageRecord | null {
  const et = getEventType(deps.db, a.eventTypeId);
  if (!et) return null;
  const host = et.hosts.find((h) => h.id === a.hostId);
  return {
    status: a.status,
    title: et.name,
    eventSlug: et.slug,
    startsAt: a.startsAt,
    endsAt: a.endsAt,
    timezone: a.timezone,
    locationLabel: locationLabel(et, a),
    joinUrl: a.status === "confirmed" ? a.joinUrl : null,
    uid: `${a.id}@infinibot`,
    sequence: a.icsSequence,
    hostName: host?.name ?? getSettings(deps.db).ownerName,
  };
}

function stateOf(a: Appointment): StatusRecord["state"] {
  return a.status === "pending"
    ? "awaiting_approval"
    : a.status === "confirmed"
      ? "confirmed"
      : (a.status as StatusRecord["state"]);
}

const MAX_AGE_MS = 72 * 3600_000;
const MAX_SKEW_MS = 15 * 60_000;

/**
 * Open + execute one sealed request. Idempotent: a request id that was
 * already processed returns its stored result (so a lost ACK is just retried).
 */
export async function processEnvelope(
  deps: SchedulerDeps,
  keys: RelayKeys,
  env: SealedEnvelope,
  receivedAt: number,
): Promise<{ status: StatusRecord; manage: Array<{ key: string; record: ManageRecord | null }> }> {
  const { db } = deps;
  const now = deps.now ? deps.now() : Date.now();
  const seen = db
    .prepare("SELECT result FROM sched_relay_seen WHERE request_id=?")
    .get(env.requestId) as { result: string } | undefined;
  if (seen) return JSON.parse(seen.result);
  const done = (
    status: Omit<StatusRecord, "receivedAt" | "updatedAt">,
    manage: Array<{ key: string; record: ManageRecord | null }> = [],
    kind = "book",
  ) => {
    const out = { status: { ...status, receivedAt, updatedAt: now }, manage };
    db.prepare(
      "INSERT OR REPLACE INTO sched_relay_seen(request_id,kind,result,acked,seen_at) VALUES(?,?,?,0,?)",
    ).run(env.requestId, kind, JSON.stringify(out), now);
    return out;
  };
  let p: Payload;
  try {
    p = (await C.open(keys.enc.privateJwk, env)) as Payload;
  } catch {
    return done(
      {
        state: "error",
        message: "This request could not be read. Please reload the page and try again.",
      },
      [],
      "invalid",
    );
  }
  if (p?.v !== 1 || p.requestId !== env.requestId)
    return done({ state: "error", message: "Invalid request." }, [], "invalid");
  // Replay / staleness guard: the sealed timestamp must match when the relay received it.
  if (Math.abs(Number(p.ts) - receivedAt) > MAX_SKEW_MS || now - receivedAt > MAX_AGE_MS)
    return done(
      {
        state: "declined",
        message: "This request expired before it could be confirmed. Please pick a time again.",
      },
      [],
      p.kind,
    );
  try {
    if (p.kind === "book") {
      const r = await book(deps, {
        eventType: String(p.eventSlug ?? ""),
        startsAt: Number(p.startsAt),
        name: String(p.name ?? ""),
        email: String(p.email ?? ""),
        phone: p.phone ?? null,
        timezone: p.timezone ?? null,
        answers: p.answers ?? {},
        notes: p.notes ?? null,
        source: "relay",
        relayRequestId: env.requestId,
        sourceLabel: typeof p.source === "string" ? p.source : null,
        intakeAsked: p.intakeAsked === true,
      });
      const record = manageRecord(deps, r.appointment);
      const et = getEventType(deps.db, r.appointment.eventTypeId);
      return done(
        {
          state: stateOf(r.appointment),
          message:
            r.appointment.status === "pending"
              ? "Your request was received and is waiting for the host to confirm it."
              : "You're booked.",
          appointment: record,
          manageToken: r.manageToken,
          thankYou: et?.intake
            ? {
                title: et.intake.thankYouTitle ?? `Thanks, ${r.appointment.name}!`,
                body: et.intake.thankYouBody ?? null,
              }
            : null,
        },
        record ? [{ key: await manageKey(r.manageToken), record }] : [],
        "book",
      );
    }
    if (p.kind === "lead") {
      const r = await captureLead(deps, {
        eventSlug: String(p.eventSlug ?? ""),
        name: String(p.name ?? ""),
        email: String(p.email ?? ""),
        phone: p.phone ?? null,
        timezone: p.timezone ?? null,
        answers: p.answers ?? {},
        partial: p.partial !== false,
        source: "relay",
        sourceLabel: typeof p.source === "string" ? p.source : null,
        notified: p.notified === true,
        utm: cleanUtm(p.utm),
        ref: typeof p.ref === "string" ? p.ref.slice(0, 40) : null,
        announcedTier: typeof p.tier === "string" ? p.tier.slice(0, 1) : null,
      });
      return done(
        {
          state: r.disqualified ? "declined" : "confirmed",
          message: r.message,
          outcome: r.outcome,
          // PII-free: only the routed slug + qualified flag travel back to the relay.
          appointment: null,
          manageToken: null,
        },
        [],
        "lead",
      );
    }
    const a = appointmentFromToken(db, String(p.manageToken ?? ""));
    if (!a) return done({ state: "error", message: "This link is no longer valid." }, [], p.kind);
    const token = links(db, a, getEventType(db, a.eventTypeId)!).manageToken;
    if (p.kind === "cancel") {
      const out = await cancel(deps, a.id, { reason: p.reason ?? null, by: "invitee" });
      const record = manageRecord(deps, out);
      return done(
        { state: "cancelled", message: "Your appointment was cancelled.", appointment: record },
        [{ key: await manageKey(token), record }],
        "cancel",
      );
    }
    if (p.kind === "reschedule") {
      const out = await reschedule(deps, a.id, { startsAt: Number(p.startsAt), by: "invitee" });
      const record = manageRecord(deps, out);
      return done(
        {
          state: "rescheduled",
          message: "Your appointment was moved.",
          appointment: record,
          manageToken: token,
        },
        [{ key: await manageKey(token), record }],
        "reschedule",
      );
    }
    return done({ state: "error", message: "Unknown request." }, [], "invalid");
  } catch (err) {
    const msg =
      err instanceof SchedulingError
        ? err.message
        : "Something went wrong — please try another time.";
    return done({ state: "declined", message: msg }, [], p.kind);
  }
}

/**
 * Status + manage updates for appointments that changed outside the relay
 * (owner confirmed / declined / cancelled / moved in the admin or via an agent).
 */
export async function pendingUpdates(deps: SchedulerDeps): Promise<AckBody> {
  const { db } = deps;
  const cursor = Number(getMeta(db, "sched.relay.cursor") ?? 0);
  const rows = db
    .prepare("SELECT * FROM sched_appointments WHERE updated_at>? ORDER BY updated_at LIMIT 200")
    .all(cursor)
    .map((r) => rowToAppointment(r as Record<string, unknown>));
  const out: AckBody = { results: [], manage: [] };
  for (const a of rows) {
    const et = getEventType(db, a.eventTypeId);
    if (!et) continue;
    const token = links(db, a, et).manageToken;
    const record = manageRecord(deps, a);
    out.manage!.push({ key: await manageKey(token), record });
    if (a.relayRequestId)
      out.results.push({
        requestId: a.relayRequestId,
        status: {
          state: stateOf(a),
          receivedAt: a.createdAt,
          updatedAt: a.updatedAt,
          message:
            a.status === "declined"
              ? (a.cancelReason ?? "The host could not confirm this time.")
              : null,
          appointment: record,
          manageToken: a.status === "confirmed" || a.status === "pending" ? token : null,
        },
      });
  }
  return out;
}

export function commitCursor(deps: SchedulerDeps, upTo: number) {
  setMeta(deps.db, "sched.relay.cursor", String(upTo));
}

// ── synthetic health probe ──────────────────────────────────────────────────

export type RelayHealth = {
  ok: boolean;
  /** The relay function answered (HTTP < 500). False = network/DNS/timeout. */
  reachable: boolean;
  configured: boolean;
  online: boolean;
  publishedAt: number | null;
  detail?: string;
};

/**
 * Signed GET /api/health — a lightweight, PII-free synthetic probe the instance
 * runs on a timer. Unlike the full publish/pull cycle it works even when the
 * snapshot is empty, so it catches "relay up but never published" too.
 */
export async function relayHealthProbe(
  transport: RelayTransport,
  keys: RelayKeys,
  now = Date.now(),
): Promise<RelayHealth> {
  try {
    const headers = await C.signRequest(keys.secret, "GET", "/api/health", "", now);
    const r = await transport("/api/health", { method: "GET", headers });
    if (r.status >= 400)
      return {
        ok: false,
        reachable: true,
        configured: false,
        online: false,
        publishedAt: null,
        detail: `HTTP ${r.status}`,
      };
    const b = (r.json ?? {}) as {
      ok?: boolean;
      configured?: boolean;
      online?: boolean;
      publishedAt?: number | null;
    };
    return {
      ok: Boolean(b.ok),
      reachable: true,
      configured: Boolean(b.configured),
      online: Boolean(b.online),
      publishedAt: b.publishedAt ?? null,
    };
  } catch (e) {
    return {
      ok: false,
      reachable: false,
      configured: false,
      online: false,
      publishedAt: null,
      detail: e instanceof Error ? e.message : String(e),
    };
  }
}

// ── transport + tick ────────────────────────────────────────────────────────

export type RelayTransport = (
  path: string,
  init: { method: string; body?: string; headers: Record<string, string> },
) => Promise<{ status: number; json: unknown }>;

/** Network-level failure (DNS / reset / timeout) — worth one quick retry. */
export function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  if (
    /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ECONNREFUSED|UND_ERR|socket hang up|network/i.test(
      err.message,
    )
  )
    return true;
  const cause = (err as { cause?: { code?: string; message?: string } }).cause;
  return Boolean(cause && /^(E[A-Z]+|UND_ERR\w*)$/.test(String(cause.code ?? "")));
}

/** Plain single-shot HTTP transport to the relay (retries live in `call`). */
export function httpTransport(baseUrl: string, f: typeof fetch = fetch): RelayTransport {
  return async (path, init) => {
    const res = await f(`${baseUrl.replace(/\/$/, "")}${path}`, {
      method: init.method,
      body: init.body,
      headers: { "content-type": "application/json", ...init.headers },
      signal: AbortSignal.timeout(20_000),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
}

let retryDelayMs = Number(process.env.INFINIBOT_SCHED_RETRY_MS ?? 1500);
/** Tests: shorten the retry pause. */
export function setRelayRetryDelay(ms: number) {
  retryDelayMs = ms;
}

class RetryableStatus extends Error {
  constructor(readonly res: { status: number; json: unknown }) {
    super(`HTTP ${res.status}`);
  }
}

async function call(
  t: RelayTransport,
  keys: RelayKeys,
  method: string,
  path: string,
  body = "",
  now = Date.now(),
) {
  // ONE automatic retry on a transient network error or a 502/503/504 from the
  // edge, so a brief blip is not recorded as a relay error. The retry is
  // re-signed (fresh nonce — the relay rejects reused ones). Every relay
  // endpoint is idempotent: publish replaces, pull re-lists, ack is keyed.
  const attempt = async (ts: number) => {
    const headers = await C.signRequest(keys.secret, method, path, body, ts);
    return t(path, { method, body: body || undefined, headers });
  };
  let r: { status: number; json: unknown };
  try {
    r = await attempt(now);
    if (r.status === 502 || r.status === 503 || r.status === 504) throw new RetryableStatus(r);
  } catch (err) {
    if (!(err instanceof RetryableStatus) && !isTransientNetworkError(err)) throw err;
    await new Promise((res) => setTimeout(res, retryDelayMs));
    r = await attempt(now + retryDelayMs);
  }
  if (r.status >= 400)
    throw new Error(`relay ${path} → ${r.status} ${JSON.stringify(r.json).slice(0, 160)}`);
  return r.json as Record<string, unknown>;
}

let lastSnapshotHash = "";
let lastPublishAt = 0;

/** One publish → pull → process → ack cycle. */
export async function relayTick(
  deps: SchedulerDeps,
  transport: RelayTransport,
  opts: { forcePublish?: boolean; powBits?: number } = {},
): Promise<{ published: boolean; pulled: number; acked: number; updates: number }> {
  const keys = await ensureRelayKeys(deps.db);
  const now = deps.now ? deps.now() : Date.now();
  let published = false;
  try {
    const snap = buildSnapshot(deps, keys, opts.powBits);
    const body = JSON.stringify(snap);
    const hash = await C.sha256Hex(JSON.stringify({ ...snap, publishedAt: 0 }));
    // Re-publish on change, and at least every 2 minutes as the "online" heartbeat.
    if (opts.forcePublish || hash !== lastSnapshotHash || now - lastPublishAt > 120_000) {
      await call(transport, keys, "POST", "/api/publish", body, now);
      lastSnapshotHash = hash;
      lastPublishAt = now;
      published = true;
      patchRelayState(deps.db, { lastPublishAt: now });
    }
    const pulled = (await call(transport, keys, "GET", "/api/pull", "", now)) as {
      requests?: Array<{ requestId: string; envelope: SealedEnvelope; receivedAt: number }>;
    };
    const ack: AckBody = { results: [], manage: [] };
    // Oldest first: the relay lists by key (random request ids), but an intake
    // "lead" must be processed before the booking the visitor made after it.
    const queue = [...(pulled.requests ?? [])].sort(
      (a, b) => Number(a.receivedAt ?? 0) - Number(b.receivedAt ?? 0),
    );
    for (const r of queue) {
      const out = await processEnvelope(deps, keys, r.envelope, r.receivedAt);
      ack.results.push({ requestId: r.requestId, status: out.status });
      ack.manage!.push(...out.manage);
    }
    const cursorTo = deps.now ? deps.now() : Date.now();
    const updates = await pendingUpdates(deps);
    ack.results.push(
      ...updates.results.filter((u) => !ack.results.some((x) => x.requestId === u.requestId)),
    );
    ack.manage!.push(...(updates.manage ?? []));
    let acked = 0;
    if (ack.results.length || ack.manage!.length) {
      const res = await call(transport, keys, "POST", "/api/ack", JSON.stringify(ack), now);
      acked = Number(res.acked ?? 0);
      const mark = deps.db.prepare("UPDATE sched_relay_seen SET acked=1 WHERE request_id=?");
      for (const r of ack.results) mark.run(r.requestId);
    }
    commitCursor(deps, cursorTo);
    patchRelayState(deps.db, { lastPullAt: now, lastError: null });
    return {
      published,
      pulled: pulled.requests?.length ?? 0,
      acked,
      updates: updates.results.length,
    };
  } catch (err) {
    patchRelayState(deps.db, { lastError: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

/** Reset module state (tests). */
export function resetRelayWorker() {
  lastSnapshotHash = "";
  lastPublishAt = 0;
}
