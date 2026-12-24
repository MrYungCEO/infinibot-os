/**
 * Transfer RELAY — the last-resort path when neither PC can reach the other
 * (Windows Firewall, no Tailscale, different networks).
 *
 * The receiver's pairing code carries a random 32-byte key `k`. Both sides
 * derive from it (HKDF-SHA256):
 *   auth  bearer for the relay mailbox (the server stores only sha256(auth))
 *   enc   AES-256-GCM key: every request/response is sealed end-to-end, so the
 *         relay only ever
 *         holds ciphertext, in memory, for seconds.
 *
 * It tunnels the SAME inbox protocol (direct.ts handleTransferInbox):
 *   sender   relayFetch(url, init) → POST /req (sealed request) → poll /res/<seq>
 *   receiver RelayReceiver: long-poll /next → open → forward to its own loopback
 *            inbox → seal the answer → POST /res/<seq>
 * so probing, resumable upload, commit and the verification report all work
 * unchanged over it.
 */
import crypto from "node:crypto";

export const RELAY_PATH = "/fleet/transfer-relay";
/** Relay bodies are buffered on the relay: keep each chunk small. */
export const RELAY_CHUNK = 3 * 1024 * 1024;

export type RelayInfo = { base: string; rid: string };

/** Relay origin for new pairings (null = relay off, the default: set INFINIBOT_TRANSFER_RELAY_URL to use one). */
export function relayBaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.INFINIBOT_TRANSFER_RELAY_URL?.trim();
  if (!v || v === "0" || v === "off" || v === "false") return null;
  try {
    return new URL(v).origin;
  } catch {
    return null;
  }
}

function hkdf(k: string, info: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(k, "base64url"),
      Buffer.from("ib-transfer-relay"),
      info,
      32,
    ),
  );
}

export function relayKeys(k: string): { auth: string; enc: Buffer } {
  return { auth: hkdf(k, "auth").toString("base64url"), enc: hkdf(k, "enc") };
}

export function newRelayId(machine?: string): string {
  const r = crypto.randomBytes(12).toString("base64url");
  return machine && /^[\w]{4,40}$/.test(machine) ? `${machine}.${r}` : r;
}

/** The pseudo address of a relay mailbox inside a code's address list. */
export function relayUrl(r: RelayInfo): string {
  return `${r.base}${RELAY_PATH}/${r.rid}`;
}

function aad(rid: string, dir: "q" | "s", seq: string) {
  return Buffer.from(`ib-relay:${rid}:${dir}:${seq}`);
}

export function seal(enc: Buffer, plain: Buffer, rid: string, dir: "q" | "s", seq: string): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", enc, iv);
  c.setAAD(aad(rid, dir, seq));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, ct, c.getAuthTag()]);
}

export function open(enc: Buffer, box: Buffer, rid: string, dir: "q" | "s", seq: string): Buffer {
  if (box.length < 28) throw new Error("relay message too short");
  const d = crypto.createDecipheriv("aes-256-gcm", enc, box.subarray(0, 12));
  d.setAAD(aad(rid, dir, seq));
  d.setAuthTag(box.subarray(box.length - 16));
  return Buffer.concat([d.update(box.subarray(12, box.length - 16)), d.final()]);
}

/** [u32 header length][header JSON][body]. */
export function frame(header: unknown, body?: Buffer | null): Buffer {
  const h = Buffer.from(JSON.stringify(header));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(h.length, 0);
  return Buffer.concat([len, h, body ?? Buffer.alloc(0)]);
}

export function unframe<T>(buf: Buffer): { header: T; body: Buffer } {
  const n = buf.readUInt32BE(0);
  return {
    header: JSON.parse(buf.subarray(4, 4 + n).toString("utf8")) as T,
    body: buf.subarray(4 + n),
  };
}

/** fetch()/Response body from a Buffer (DOM typings want an ArrayBuffer-backed view). */
function bin(b: Buffer): BodyInit {
  return new Uint8Array(b) as unknown as BodyInit;
}

type ReqHeader = { m: string; p: string; h: Record<string, string> };
type ResHeader = { s: number; h: Record<string, string> };

function sleep(ms: number, signal?: AbortSignal | null) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(signal.reason ?? new Error("aborted"));
    });
  });
}

async function bodyBuffer(body: unknown): Promise<Buffer | null> {
  if (body == null) return null;
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === "string") return Buffer.from(body);
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  return Buffer.from(await new Response(body as BodyInit).arrayBuffer());
}

/**
 * fetch() replacement for a sender: URLs under relayUrl(relay) go through the
 * relay (sealed), everything else goes to `base`.
 */
export function relayFetch(params: {
  relay: RelayInfo;
  k: string;
  fetchImpl?: typeof fetch;
  /** How long one /res long-poll waits on the relay (s). */
  waitSec?: number;
}): typeof fetch {
  const f = params.fetchImpl ?? fetch;
  const { auth, enc } = relayKeys(params.k);
  const prefix = relayUrl(params.relay);
  const rid = params.relay.rid;
  const box = `${params.relay.base}${RELAY_PATH}/${encodeURIComponent(rid)}`;
  const wait = params.waitSec ?? 20;
  const wrapped = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(prefix)) return f(input, init);
    const signal = init?.signal ?? null;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      if (k === "authorization" || k === "content-type") headers[k] = v;
    });
    const seqNonce = crypto.randomBytes(9).toString("base64url");
    const plain = frame(
      {
        m: init?.method ?? "GET",
        p: url.slice(prefix.length) || "/",
        h: headers,
      } satisfies ReqHeader,
      await bodyBuffer(init?.body),
    );
    const sealed = seal(enc, plain, rid, "q", seqNonce);
    const r = await f(`${box}/req`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${auth}`,
        "content-type": "application/octet-stream",
        "x-relay-nonce": seqNonce,
      },
      body: bin(sealed),
      signal,
    });
    if (r.status === 404 || r.status === 410)
      throw Object.assign(new Error("the receiving InfiniBot isn't connected to the relay"), {
        code: "ECONNREFUSED",
      });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      throw new Error(`relay: ${j.error ?? `HTTP ${r.status}`}`);
    }
    const { seq } = (await r.json()) as { seq: string };
    for (;;) {
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      const g = await f(`${box}/res/${encodeURIComponent(seq)}?wait=${wait}`, {
        headers: { authorization: `Bearer ${auth}` },
        signal,
      });
      if (g.status === 204) continue;
      if (g.status === 404 || g.status === 410)
        throw Object.assign(new Error("the relay lost this request (the receiver went away)"), {
          code: "ECONNRESET",
        });
      if (!g.ok) {
        await sleep(1000, signal);
        continue;
      }
      const sealedRes = Buffer.from(await g.arrayBuffer());
      const nonce = g.headers.get("x-relay-nonce") ?? "";
      const { header, body } = unframe<ResHeader>(
        open(enc, sealedRes, rid, "s", `${seqNonce}:${nonce}`),
      );
      return new Response(body.length ? bin(body) : null, { status: header.s, headers: header.h });
    }
  };
  return wrapped as typeof fetch;
}

export type RelayReceiverStatus = {
  state: "off" | "connecting" | "ready" | "error";
  base: string;
  lastPollAt: string | null;
  served: number;
  error: string | null;
};

/**
 * Receiver side: keeps a mailbox open on the relay and answers tunnelled
 * requests by forwarding them to this instance's own loopback inbox.
 */
export class RelayReceiver {
  private stopped = false;
  private loop: Promise<void> | null = null;
  readonly status: RelayReceiverStatus;
  private readonly keys: { auth: string; enc: Buffer };
  constructor(
    private o: {
      relay: RelayInfo;
      k: string;
      /** http://127.0.0.1:<port> of an inbox that serves /transfer-inbox/*. */
      localBase: () => string | null;
      /** Keep running while this says true (the pairing is still active). */
      active: () => boolean;
      ttlSec?: number;
      fetchImpl?: typeof fetch;
      log?: (m: string) => void;
      waitSec?: number;
    },
  ) {
    this.keys = relayKeys(o.k);
    this.status = {
      state: "connecting",
      base: o.relay.base,
      lastPollAt: null,
      served: 0,
      error: null,
    };
  }

  private box() {
    return `${this.o.relay.base}${RELAY_PATH}/${encodeURIComponent(this.o.relay.rid)}`;
  }

  private f() {
    return this.o.fetchImpl ?? fetch;
  }

  async openMailbox(): Promise<void> {
    const r = await this.f()(`${this.box()}/open`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.keys.auth}`, "content-type": "application/json" },
      body: JSON.stringify({ ttlSec: this.o.ttlSec ?? 3600 }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) {
      const j = (await r.json().catch(() => ({}))) as { error?: string };
      throw new Error(j.error ?? `relay open failed (${r.status})`);
    }
  }

  start(): this {
    if (!this.loop) this.loop = this.run();
    return this;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.status.state = "off";
    await this.f()(this.box(), {
      method: "DELETE",
      headers: { authorization: `Bearer ${this.keys.auth}` },
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined);
  }

  private async run(): Promise<void> {
    let backoff = 1000;
    let opened = false;
    while (!this.stopped && this.o.active()) {
      try {
        if (!opened) {
          await this.openMailbox();
          opened = true;
          this.status.state = "ready";
          this.status.error = null;
          this.o.log?.(`transfer relay: mailbox open on ${this.o.relay.base}`);
        }
        const r = await this.f()(`${this.box()}/next?wait=${this.o.waitSec ?? 25}`, {
          headers: { authorization: `Bearer ${this.keys.auth}` },
          signal: AbortSignal.timeout(((this.o.waitSec ?? 25) + 20) * 1000),
        });
        this.status.lastPollAt = new Date().toISOString();
        if (r.status === 204) {
          backoff = 1000;
          continue;
        }
        if (r.status === 404 || r.status === 410) {
          opened = false; // relay restarted / expired: re-open
          continue;
        }
        if (!r.ok) throw new Error(`relay poll HTTP ${r.status}`);
        const seq = r.headers.get("x-relay-seq") ?? "";
        const nonce = r.headers.get("x-relay-nonce") ?? "";
        const sealed = Buffer.from(await r.arrayBuffer());
        void this.answer(seq, nonce, sealed);
        backoff = 1000;
      } catch (err) {
        if (this.stopped) break;
        this.status.state = "error";
        this.status.error = err instanceof Error ? err.message : String(err);
        opened = false;
        await sleep(backoff).catch(() => undefined);
        backoff = Math.min(30_000, backoff * 2);
      }
    }
    if (!this.stopped) await this.stop();
  }

  private async answer(seq: string, nonce: string, sealed: Buffer): Promise<void> {
    let resHeader: ResHeader;
    let resBody: Buffer;
    try {
      const { header, body } = unframe<ReqHeader>(
        open(this.keys.enc, sealed, this.o.relay.rid, "q", nonce),
      );
      // Only the inbox is reachable through the relay — never the rest of the gateway.
      if (!/^\/transfer-inbox\/[\w-]+(\/(commit|report))?(\?[\w=&.-]*)?$/.test(header.p))
        throw Object.assign(new Error("not an inbox path"), { status: 404 });
      const base = this.o.localBase();
      if (!base) throw Object.assign(new Error("inbox not open"), { status: 503 });
      const r = await this.f()(`${base}${header.p}`, {
        method: header.m,
        headers: header.h,
        body: ["GET", "HEAD"].includes(header.m) ? undefined : bin(body),
        signal: AbortSignal.timeout(10 * 60_000),
      });
      const h: Record<string, string> = {};
      r.headers.forEach((v, k) => {
        if (k === "content-type" || k.startsWith("x-infinibot")) h[k] = v;
      });
      resHeader = { s: r.status, h };
      resBody = Buffer.from(await r.arrayBuffer());
      this.status.served += 1;
    } catch (err) {
      const status = (err as { status?: number }).status ?? 502;
      resHeader = { s: status, h: { "content-type": "application/json" } };
      resBody = Buffer.from(
        JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
      );
    }
    const resNonce = crypto.randomBytes(9).toString("base64url");
    const out = seal(
      this.keys.enc,
      frame(resHeader, resBody),
      this.o.relay.rid,
      "s",
      `${nonce}:${resNonce}`,
    );
    for (let i = 0; i < 4; i++) {
      const ok = await this.f()(`${this.box()}/res/${encodeURIComponent(seq)}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.keys.auth}`,
          "content-type": "application/octet-stream",
          "x-relay-nonce": resNonce,
        },
        body: bin(out),
        signal: AbortSignal.timeout(60_000),
      })
        .then((r) => r.ok || r.status === 404)
        .catch(() => false);
      if (ok) return;
      await sleep(1000 * (i + 1)).catch(() => undefined);
    }
  }
}
