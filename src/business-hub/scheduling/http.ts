/**
 * Direct mode: the instance serves the public booking page + API itself
 * (InfiniBot Cloud tenants, VPS installs with a public URL, or anyone on the
 * tailnet). It runs the very same relay router in-process — sealed requests,
 * proof of work, rate limits — and processes each request immediately, so the
 * page behaves identically whether it is hosted here or on the Netlify relay.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { getHubDb, type HubDb } from "../db.js";
import { EMBED_JS, renderBookingPage } from "./public-page.js";
import { createRelay, memoryStore, type Relay } from "./relay/core.js";
import { ensureRelayKeys, relayTick, type RelayTransport } from "./relay/worker.js";
import { schedulerDeps } from "./service.js";

export const MEET_BASE = "/plugins/business-agency/meet";
export const MEET_HTTP_PATHS = [
  MEET_BASE,
  `${MEET_BASE}/embed.js`,
  `${MEET_BASE}/api/event-types`,
  `${MEET_BASE}/api/event`,
  `${MEET_BASE}/api/request`,
  `${MEET_BASE}/api/status`,
  `${MEET_BASE}/api/manage`,
] as const;

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

async function readBody(req: IncomingMessage, max = 64 * 1024): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c as string);
    size += b.length;
    if (size > max) return null;
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function clientIp(req: IncomingMessage): string {
  // Behind Tailscale Serve / Fly / a reverse proxy the socket is the proxy; take the first hop it reports.
  const fwd = req.headers["fly-client-ip"] ?? req.headers["x-forwarded-for"];
  const v = Array.isArray(fwd) ? fwd[0] : fwd;
  return (v?.split(",")[0]?.trim() || req.socket.remoteAddress || "unknown").slice(0, 64);
}

export function createMeetHttpHandlers(
  opts: { getDb?: () => HubDb } = {},
): Record<string, Handler> {
  const db = () => (opts.getDb ?? (() => getHubDb()))();
  let relay: { relay: Relay; secret: string } | null = null;
  let lastSync = 0;
  let syncing: Promise<void> | null = null;

  async function ensureRelay() {
    const keys = await ensureRelayKeys(db());
    if (!relay || relay.secret !== keys.secret)
      relay = {
        relay: createRelay(memoryStore(), { secret: keys.secret, powBits: 12 }),
        secret: keys.secret,
      };
    return relay.relay;
  }
  const transport: RelayTransport = async (path, init) => {
    const r = await ensureRelay();
    const res = await r.handle(
      new Request(`http://local${path}`, {
        method: init.method,
        body: init.body,
        headers: init.headers,
      }),
    );
    return { status: res.status, json: await res.json() };
  };
  /** Publish fresh slots + process queued requests in-process (coalesced). */
  async function sync(force = false) {
    if (!force && Date.now() - lastSync < 15_000) return;
    syncing ??= (async () => {
      try {
        const deps = await schedulerDeps(db());
        await relayTick(deps, transport, { forcePublish: true, powBits: 12 });
        lastSync = Date.now();
      } finally {
        syncing = null;
      }
    })();
    await syncing;
  }

  const page: Handler = async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD")
      return void res.writeHead(405, { allow: "GET" }).end();
    const { html, csp } = renderBookingPage({ apiBase: `${MEET_BASE}/api`, pageBase: MEET_BASE });
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": csp,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    res.end(req.method === "HEAD" ? "" : html);
  };
  const embed: Handler = async (_req, res) => {
    res.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "public, max-age=3600",
    });
    res.end(EMBED_JS);
  };
  const apiHandler: Handler = async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://local");
      const path = url.pathname.slice(MEET_BASE.length); // /api/…
      const isRequest = path === "/api/request" && req.method === "POST";
      if (!isRequest) await sync(false);
      const body = req.method === "POST" ? await readBody(req) : undefined;
      if (body === null) return void res.writeHead(413).end();
      const r = await ensureRelay();
      const out = await r.handle(
        new Request(`http://local${path}${url.search}`, {
          method: req.method,
          body,
          headers: { "content-type": "application/json" },
        }),
        { ip: clientIp(req), path },
      );
      if (isRequest && out.status === 202) await sync(true); // confirm right away
      const text = await out.text();
      const headers: Record<string, string> = {};
      out.headers.forEach((v, k) => (headers[k] = v));
      res.writeHead(out.status, headers).end(text);
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" }).end(
        JSON.stringify({
          error: "booking is temporarily unavailable",
          detail: err instanceof Error ? err.message.slice(0, 160) : "",
        }),
      );
    }
  };
  const out: Record<string, Handler> = { [MEET_BASE]: page, [`${MEET_BASE}/embed.js`]: embed };
  for (const p of MEET_HTTP_PATHS) if (p.includes("/api/")) out[p] = apiHandler;
  return out;
}
