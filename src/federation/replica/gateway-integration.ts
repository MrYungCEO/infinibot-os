/**
 * Wires replica sync into the gateway (main thread):
 *   - master: POST /federation/replica/exchange (auth = the satellite's signed
 *     device credential, over the same Tailscale/LAN address the federation
 *     WS uses), GET /federation/replica/agent.cjs (standalone agent for
 *     satellites on an older read-only install), and a 60 s scan timer so
 *     master edits are versioned promptly.
 *   - satellite: a 60 s loop (started on register) that exchanges with the
 *     master; changes made while offline stay in the journal and go out on
 *     the next successful round.
 *
 * All journal/store work happens in a worker thread (worker.ts) so hashing a
 * million records never blocks the gateway.
 */

import { recordReplicaExchange } from "../sync-monitor.js";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import zlib from "node:zlib";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import type { SatelliteSyncReport } from "./sync.js";
import type { ExchangeRequest, ExchangeResponse } from "./types.js";

const log = createSubsystemLogger("federation/replica");
const SYNC_INTERVAL_MS = 60_000;
const MAX_BODY_BYTES = 256 * 1024 * 1024;

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let masterTimer: ReturnType<typeof setInterval> | null = null;
let satelliteTimer: ReturnType<typeof setInterval> | null = null;
let satelliteRunning = false;

export function replicaSyncDisabled(env = process.env): boolean {
  return env.INFINIBOT_REPLICA_SYNC === "0";
}

type WorkerMsg = {
  id?: number;
  ok?: boolean;
  result?: unknown;
  error?: string;
  log?: { level: string; msg: string };
};

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./worker.js", import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: 2048 },
  });
  w.unref();
  w.on("message", (m: WorkerMsg) => {
    if (m.log) {
      if (m.log.level === "warn") log.warn(m.log.msg);
      else log.info(m.log.msg);
      return;
    }
    const p = m.id !== undefined ? waiting.get(m.id) : undefined;
    if (!p) return;
    waiting.delete(m.id!);
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error ?? "replica worker error"));
  });
  const fail = (err: Error) => {
    log.warn(`replica worker stopped: ${err.message}`);
    for (const p of waiting.values()) p.reject(err);
    waiting.clear();
    worker = null;
  };
  w.on("error", fail);
  w.on("exit", (code) => {
    if (worker === w) fail(new Error(`exit ${code}`));
  });
  worker = w;
  return w;
}

function call<T>(op: string, args?: unknown): Promise<T> {
  const w = getWorker();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
    w.postMessage({ id, op, args });
  });
}

export const replicaWorker = {
  scan: (force = false) => call<Record<string, unknown>>("scan", { force }),
  masterExchange: (req: ExchangeRequest) => call<ExchangeResponse>("masterExchange", req),
  satelliteSync: (target: { masterUrl: string; token: unknown }) =>
    call<SatelliteSyncReport>("satelliteSync", target),
  status: () => call<Record<string, unknown>>("status"),
  snapshot: (label?: string) => call<Record<string, unknown>>("snapshot", { label }),
};

// ── Master ───────────────────────────────────────────────────────────────────

export function startReplicaMasterTimer(): void {
  if (masterTimer || replicaSyncDisabled()) return;
  const tick = async () => {
    try {
      const r = (await replicaWorker.scan()) as { changed?: number; tombstoned?: number };
      if (r.changed || r.tombstoned)
        log.info(`replica scan: ${r.changed} changed, ${r.tombstoned} deleted`);
    } catch (err) {
      log.warn(`replica scan failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  masterTimer = setInterval(() => void tick(), SYNC_INTERVAL_MS);
  masterTimer.unref?.();
  setTimeout(() => void tick(), 30_000).unref?.();
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const b = chunk as Buffer;
    size += b.length;
    if (size > MAX_BODY_BYTES) throw new Error("body too large");
    chunks.push(b);
  }
  const buf = Buffer.concat(chunks);
  return req.headers["content-encoding"] === "gzip" ? zlib.gunzipSync(buf) : buf;
}

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void {
  const json = Buffer.from(JSON.stringify(body));
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.statusCode = status;
  if (/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? "")) && json.length > 1024) {
    res.setHeader("Content-Encoding", "gzip");
    zlib.gzip(json, (err, out) => (err ? res.end(json) : res.end(out)));
    return;
  }
  res.end(json);
}

/** /replica/* (the /federation prefix is stripped upstream). Returns true if handled. */
export async function handleReplicaHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const url = req.url ?? "";
  if (!url.startsWith("/replica/")) return false;
  if (replicaSyncDisabled()) {
    sendJson(req, res, 503, { ok: false, error: "replica sync disabled" });
    return true;
  }
  const isAgent = req.method === "GET" && url.startsWith("/replica/agent.cjs");
  if (!isAgent && (req.method !== "POST" || !url.startsWith("/replica/exchange"))) {
    sendJson(req, res, 404, { ok: false, error: "not found" });
    return true;
  }
  const { getFederationHub } = await import("../hub.js");
  const hub = getFederationHub();
  if (!hub) {
    sendJson(req, res, 409, { ok: false, error: "not a federation master" });
    return true;
  }
  let token: unknown = null;
  try {
    const raw = String(req.headers["x-infinibot-satellite-token"] ?? "");
    token = raw ? JSON.parse(Buffer.from(raw, "base64").toString("utf-8")) : null;
  } catch {
    token = null;
  }
  const satelliteId = hub.authenticateSatelliteToken(token);
  if (!satelliteId) {
    sendJson(req, res, 401, { ok: false, error: "invalid satellite credential" });
    return true;
  }
  if (isAgent) {
    const file = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "..",
      "replica-agent.cjs",
    );
    try {
      const data = fs.readFileSync(file);
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/javascript");
      res.setHeader("Cache-Control", "no-store");
      res.end(data);
    } catch {
      sendJson(req, res, 404, { ok: false, error: "agent bundle not built" });
    }
    return true;
  }
  let body: ExchangeRequest;
  try {
    body = JSON.parse((await readBody(req)).toString("utf-8")) as ExchangeRequest;
  } catch (err) {
    sendJson(req, res, 400, { ok: false, error: err instanceof Error ? err.message : "bad body" });
    return true;
  }
  try {
    const result = await replicaWorker.masterExchange(body);
    recordReplicaExchange(satelliteId, {
      ok: true,
      deviceId: body.deviceId,
      accepted: result.accepted,
      sent: result.changes.length,
    });
    if (body.changes?.length || result.changes.length || result.installs?.length) {
      log.info(
        `replica exchange with ${satelliteId}: in ${body.changes?.length ?? 0} (accepted ${result.accepted}), out ${result.changes.length}${result.more ? "+" : ""}${result.installs?.length ? ` +plugin ${result.installs.map((i) => i.id).join(",")}` : ""}`,
      );
    }
    sendJson(req, res, 200, result);
  } catch (err) {
    log.warn(`replica exchange failed: ${err instanceof Error ? err.message : String(err)}`);
    recordReplicaExchange(satelliteId, {
      ok: false,
      deviceId: body.deviceId,
      error: err instanceof Error ? err.message : String(err),
    });
    sendJson(req, res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
  return true;
}

// ── Satellite ────────────────────────────────────────────────────────────────

export function startReplicaSatelliteLoop(
  getTarget: () => { masterUrl?: string; token?: unknown } | null,
): void {
  if (satelliteTimer || replicaSyncDisabled()) return;
  const tick = async () => {
    if (satelliteRunning) return;
    const t = getTarget();
    if (!t?.masterUrl || !t.token) return;
    satelliteRunning = true;
    try {
      await replicaWorker.satelliteSync({ masterUrl: t.masterUrl, token: t.token });
    } catch (err) {
      log.warn(`replica sync failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      satelliteRunning = false;
    }
  };
  satelliteTimer = setInterval(() => void tick(), SYNC_INTERVAL_MS);
  satelliteTimer.unref?.();
  setTimeout(() => void tick(), 5_000).unref?.();
}
