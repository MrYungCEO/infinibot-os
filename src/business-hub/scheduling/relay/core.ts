/**
 * Booking relay — a tiny, stateless-code HTTP router (Web Request → Response)
 * that runs on Netlify Functions (Blobs store), a local dev server (file /
 * memory store) or inside the gateway itself (direct mode).
 *
 * The relay is deliberately dumb and low-trust:
 * - it only ever holds published FREE SLOTS (no names, no event details beyond
 *   what the public page shows), opaque sealed requests it cannot decrypt, and
 *   short-lived PII-free status records;
 * - InfiniBot PULLS requests outbound and ACKs results — nothing on the
 *   internet can reach the tailnet or the gateway, and the gateway token never
 *   leaves the instance;
 * - a request is only ever shown as "confirmed" after InfiniBot acked it.
 *
 * Retention: sealed requests are deleted on ack (or after 72 h unprocessed),
 * status records after 14 days, manage records a day after the meeting,
 * rate-limit counters after 1 h, replay nonces after 10 min.
 */

import { createBookingCrypto, type SealedEnvelope } from "./webcrypto.js";

export type RelayStore = {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
};

export type RelayConfig = {
  /** Shared HMAC secret (base64url, ≥ 32 bytes) — RELAY_SECRET env on Netlify. */
  secret: string;
  /** Optional pin: only accept snapshots whose encryption key has this fingerprint. */
  encKeyFingerprint?: string | null;
  powBits?: number;
  /** Allowed browser origins for the API (embeds on other sites). Default: any. */
  allowOrigins?: string[] | null;
  now?: () => number;
  /** Salt for hashing client IPs (rotates daily with the date). */
  ipSalt?: string;
  limits?: Partial<typeof DEFAULT_LIMITS>;
};

export const DEFAULT_LIMITS = {
  perIpPerHour: 8,
  maxPending: 300,
  maxBodyBytes: 16 * 1024,
  pullBatch: 25,
  pendingTtlMs: 72 * 3600_000,
  statusTtlMs: 14 * 86_400_000,
  rateTtlMs: 3600_000,
  nonceTtlMs: 600_000,
  /** Snapshot older than this = instance offline (requests still queue as pending). */
  offlineAfterMs: 10 * 60_000,
};

export type PublicEventType = {
  slug: string;
  name: string;
  description: string;
  durationMin: number;
  locationLabel: string;
  visibility: "public" | "secret";
  questions: Array<{
    id: string;
    label: string;
    type: string;
    required?: boolean;
    options?: string[];
    placeholder?: string;
    showIf?: { questionId: string; equals?: string; in?: string[]; contains?: string } | null;
    consentText?: string;
  }>;
  /** Cover / thumbnail image (https URL or a path on the relay site). */
  coverImage?: string | null;
  /** Host-local zone (the page shows times in the visitor's zone by default). */
  timezone: string;
  slots: number[];
  /** Public intake config: form-enabled flag, branded thank-you, answer routing. Qualification rules stay server-side. */
  intake?: {
    enabled: boolean;
    thankYouTitle?: string | null;
    thankYouBody?: string | null;
    routing: Array<{
      questionId: string;
      op: "eq" | "in" | "contains";
      value: string | string[];
      toEventSlug: string;
      action?: "route" | "thank_you";
    }>;
    altOffer?: {
      title: string;
      body: string | null;
      ctaLabel: string;
      ctaUrl: string;
      secondaryLabel?: string | null;
      secondaryUrl?: string | null;
    } | null;
  } | null;
};

export type Snapshot = {
  v: 1;
  publishedAt: number;
  host: { name: string; brand?: string | null; avatar?: string | null };
  encKey: JsonWebKey;
  powBits: number;
  eventTypes: PublicEventType[];
};

export type StatusRecord = {
  state:
    | "pending"
    | "confirmed"
    | "awaiting_approval"
    | "declined"
    | "cancelled"
    | "rescheduled"
    | "error";
  receivedAt: number;
  updatedAt: number;
  message?: string | null;
  /** lead requests: "book" or "thank_you" (no call — alternative offer). */
  outcome?: "book" | "thank_you" | null;
  /** Only for successful results: what the page needs to show + build an ICS. Never invitee PII. */
  appointment?: ManageRecord | null;
  manageToken?: string | null;
  /** Branded thank-you shown on the confirmation page (from the event's intake config). */
  thankYou?: { title: string; body: string | null } | null;
};

export type ManageRecord = {
  status: string;
  title: string;
  eventSlug: string;
  startsAt: number;
  endsAt: number;
  timezone: string;
  locationLabel: string;
  joinUrl: string | null;
  uid: string;
  sequence: number;
  hostName: string;
};

export type AckBody = {
  results: Array<{ requestId: string; status: StatusRecord }>;
  manage?: Array<{ key: string; record: ManageRecord | null }>;
};

const ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const KEY_RE = /^[a-f0-9]{64}$/;

type Stored<T> = { value: T; expiresAt: number | null };

export function memoryStore(): RelayStore & { dump(): Map<string, unknown> } {
  const m = new Map<string, unknown>();
  return {
    async get(k) {
      return m.has(k) ? structuredClone(m.get(k)) : null;
    },
    async set(k, v) {
      m.set(k, structuredClone(v));
    },
    async del(k) {
      m.delete(k);
    },
    async list(p) {
      return [...m.keys()].filter((k) => k.startsWith(p));
    },
    dump: () => m,
  };
}

export function createRelay(store: RelayStore, cfg: RelayConfig) {
  const C = createBookingCrypto();
  const L = { ...DEFAULT_LIMITS, ...cfg.limits };
  const now = () => (cfg.now ? cfg.now() : Date.now());
  const powBits = cfg.powBits ?? 14;

  async function get<T>(key: string): Promise<T | null> {
    const s = (await store.get(key)) as Stored<T> | null;
    if (!s || typeof s !== "object" || !("value" in s)) return null;
    if (s.expiresAt != null && s.expiresAt < now()) {
      await store.del(key);
      return null;
    }
    return s.value;
  }
  async function put<T>(key: string, value: T, ttlMs: number | null): Promise<void> {
    await store.set(key, {
      value,
      expiresAt: ttlMs == null ? null : now() + ttlMs,
    } satisfies Stored<T>);
  }

  function cors(req: Request): Record<string, string> {
    const origin = req.headers.get("origin");
    if (!origin) return {};
    if (cfg.allowOrigins?.length && !cfg.allowOrigins.includes(origin)) return {};
    return {
      "access-control-allow-origin": cfg.allowOrigins?.length ? origin : "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "600",
      vary: "origin",
    };
  }
  function json(
    req: Request,
    status: number,
    body: unknown,
    extra: Record<string, string> = {},
  ): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        ...cors(req),
        ...extra,
      },
    });
  }

  async function readBody(req: Request): Promise<string | null> {
    const len = Number(req.headers.get("content-length") ?? 0);
    if (len > L.maxBodyBytes) return null;
    const text = await req.text();
    return Buffer.byteLength(text, "utf8") > L.maxBodyBytes * 4 ? null : text;
  }

  async function authed(req: Request, path: string, body: string): Promise<string | null> {
    const r = await C.verifyRequest(
      cfg.secret,
      req.method,
      path,
      body,
      {
        ts: req.headers.get("x-ib-ts"),
        nonce: req.headers.get("x-ib-nonce"),
        sig: req.headers.get("x-ib-sig"),
      },
      now(),
    );
    if (!r.ok) return r.reason;
    const nk = `nonce:${r.nonce}`;
    if (await get(nk)) return "replayed nonce";
    await put(nk, 1, L.nonceTtlMs);
    return null;
  }

  async function clientKey(req: Request, ip: string | null): Promise<string> {
    const day = new Date(now()).toISOString().slice(0, 10);
    const raw =
      ip ??
      req.headers.get("x-nf-client-connection-ip") ??
      req.headers.get("cf-connecting-ip") ??
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      "unknown";
    return (await C.sha256Hex(`${cfg.ipSalt ?? cfg.secret}:${day}:${raw}`)).slice(0, 32);
  }

  function publicEt(et: PublicEventType, withSlots: boolean) {
    const { slots, ...rest } = et;
    return withSlots ? { ...rest, slots: slots.filter((s) => s > now()) } : rest;
  }

  async function housekeeping(): Promise<void> {
    // get() deletes expired records as a side effect.
    for (const prefix of ["req:", "st:", "m:", "rl:", "nonce:"])
      for (const k of await store.list(prefix)) await get(k);
  }

  async function handle(
    req: Request,
    opts: { ip?: string | null; path?: string } = {},
  ): Promise<Response> {
    const url = new URL(req.url);
    const path = opts.path ?? url.pathname.replace(/^.*?(\/api\/)/, "/api/");
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    try {
      // ── public, read-only ────────────────────────────────────────────
      if (req.method === "GET" && path === "/api/event-types") {
        const snap = await get<Snapshot>("snapshot");
        if (!snap) return json(req, 200, { online: false, configured: false, eventTypes: [] });
        return json(req, 200, {
          configured: true,
          online: now() - snap.publishedAt < L.offlineAfterMs,
          publishedAt: snap.publishedAt,
          host: snap.host,
          eventTypes: snap.eventTypes
            .filter((e) => e.visibility === "public")
            .map((e) => publicEt(e, false)),
        });
      }
      if (req.method === "GET" && path === "/api/event") {
        const slug = url.searchParams.get("slug") ?? "";
        const snap = await get<Snapshot>("snapshot");
        const et = snap?.eventTypes.find((e) => e.slug === slug);
        if (!snap || !et) return json(req, 404, { error: "This booking link is not active." });
        return json(req, 200, {
          online: now() - snap.publishedAt < L.offlineAfterMs,
          publishedAt: snap.publishedAt,
          host: snap.host,
          encKey: snap.encKey,
          powBits: snap.powBits,
          eventType: publicEt(et, true),
        });
      }
      if (req.method === "GET" && path === "/api/status") {
        const id = url.searchParams.get("id") ?? "";
        if (!ID_RE.test(id)) return json(req, 400, { error: "bad id" });
        const st = await get<StatusRecord>(`st:${id}`);
        return st ? json(req, 200, st) : json(req, 404, { error: "unknown request" });
      }
      if (req.method === "GET" && path === "/api/manage") {
        const key = url.searchParams.get("k") ?? "";
        if (!KEY_RE.test(key)) return json(req, 400, { error: "bad link" });
        const m = await get<ManageRecord>(`m:${key}`);
        const snap = await get<Snapshot>("snapshot");
        if (!m)
          return json(req, 404, {
            error: "This link has expired or the appointment no longer exists.",
          });
        return json(req, 200, {
          appointment: m,
          encKey: snap?.encKey ?? null,
          powBits: snap?.powBits ?? powBits,
          online: snap ? now() - snap.publishedAt < L.offlineAfterMs : false,
          eventType: snap?.eventTypes.find((e) => e.slug === m.eventSlug)
            ? publicEt(snap.eventTypes.find((e) => e.slug === m.eventSlug)!, true)
            : null,
        });
      }

      // ── public write: sealed booking / cancel / reschedule requests ──
      if (req.method === "POST" && path === "/api/request") {
        const raw = await readBody(req);
        if (raw == null) return json(req, 413, { error: "request too large" });
        let body: { envelope?: SealedEnvelope; website?: string };
        try {
          body = JSON.parse(raw);
        } catch {
          return json(req, 400, { error: "bad request" });
        }
        if (body.website) return json(req, 202, { requestId: C.randomId(16), state: "pending" }); // honeypot: pretend
        const env = body.envelope;
        if (
          !env ||
          env.v !== 1 ||
          !ID_RE.test(env.requestId) ||
          typeof env.iv !== "string" ||
          typeof env.ct !== "string" ||
          env.ct.length > L.maxBodyBytes ||
          typeof env.epk?.x !== "string" ||
          typeof env.epk?.y !== "string" ||
          typeof env.pow !== "string" ||
          env.pow.length > 16
        )
          return json(req, 400, { error: "bad request" });
        const snap = await get<Snapshot>("snapshot");
        if (!snap) return json(req, 503, { error: "Booking is not set up yet." });
        if (!(await C.powOk(env.requestId, env.pow, snap.powBits)))
          return json(req, 400, { error: "verification failed — please reload and try again" });
        if ((await get(`st:${env.requestId}`)) || (await get(`req:${env.requestId}`)))
          return json(req, 409, { error: "duplicate request" });
        const ck = `rl:${await clientKey(req, opts.ip ?? null)}`;
        const used = (await get<number>(ck)) ?? 0;
        if (used >= L.perIpPerHour)
          return json(
            req,
            429,
            { error: "Too many requests — please try again later." },
            { "retry-after": "3600" },
          );
        await put(ck, used + 1, L.rateTtlMs);
        if ((await store.list("req:")).length >= L.maxPending)
          return json(req, 503, { error: "Booking is busy — please try again shortly." });
        const t = now();
        await put(`req:${env.requestId}`, { envelope: env, receivedAt: t }, L.pendingTtlMs);
        await put<StatusRecord>(
          `st:${env.requestId}`,
          { state: "pending", receivedAt: t, updatedAt: t },
          L.statusTtlMs,
        );
        return json(req, 202, {
          requestId: env.requestId,
          state: "pending",
          online: t - snap.publishedAt < L.offlineAfterMs,
        });
      }

      // ── instance-only (HMAC) ─────────────────────────────────────────
      if (req.method === "POST" && path === "/api/publish") {
        const body = await req.text();
        if (body.length > 2 * 1024 * 1024) return json(req, 413, { error: "snapshot too large" });
        const err = await authed(req, path, body);
        if (err) return json(req, 401, { error: err });
        const snap = JSON.parse(body) as Snapshot;
        if (snap?.v !== 1 || !snap.encKey || !Array.isArray(snap.eventTypes))
          return json(req, 400, { error: "bad snapshot" });
        if (
          cfg.encKeyFingerprint &&
          (await C.keyFingerprint(snap.encKey)) !== cfg.encKeyFingerprint
        )
          return json(req, 409, { error: "encryption key does not match the pinned fingerprint" });
        await put("snapshot", { ...snap, powBits: snap.powBits ?? powBits }, null);
        return json(req, 200, { ok: true, eventTypes: snap.eventTypes.length });
      }
      if (req.method === "GET" && path === "/api/pull") {
        const err = await authed(req, path, "");
        if (err) return json(req, 401, { error: err });
        await housekeeping();
        const keys = (await store.list("req:")).slice(0, L.pullBatch);
        const requests: Array<{ requestId: string; envelope: SealedEnvelope; receivedAt: number }> =
          [];
        for (const k of keys) {
          const r = await get<{ envelope: SealedEnvelope; receivedAt: number }>(k);
          if (r) requests.push({ requestId: k.slice(4), ...r });
        }
        return json(req, 200, { requests, now: now() });
      }
      if (req.method === "POST" && path === "/api/ack") {
        const body = (await req.text()) ?? "";
        const err = await authed(req, path, body);
        if (err) return json(req, 401, { error: err });
        const ack = JSON.parse(body) as AckBody;
        let n = 0;
        for (const r of ack.results ?? []) {
          if (!ID_RE.test(r.requestId)) continue;
          await store.del(`req:${r.requestId}`);
          await put(`st:${r.requestId}`, r.status, L.statusTtlMs);
          n++;
        }
        for (const m of ack.manage ?? []) {
          if (!KEY_RE.test(m.key)) continue;
          if (!m.record) await store.del(`m:${m.key}`);
          else
            await put(
              `m:${m.key}`,
              m.record,
              Math.max(3600_000, m.record.endsAt + 86_400_000 - now()),
            );
        }
        return json(req, 200, { ok: true, acked: n });
      }
      if (req.method === "GET" && path === "/api/health") {
        const snap = await get<Snapshot>("snapshot");
        return json(req, 200, {
          ok: true,
          configured: Boolean(snap),
          online: snap ? now() - snap.publishedAt < L.offlineAfterMs : false,
          publishedAt: snap?.publishedAt ?? null,
        });
      }
      return json(req, 404, { error: "not found" });
    } catch (e) {
      return json(req, 500, {
        error: "relay error",
        detail: e instanceof Error ? e.message.slice(0, 200) : "",
      });
    }
  }

  return { handle, housekeeping, limits: L };
}

export type Relay = ReturnType<typeof createRelay>;
