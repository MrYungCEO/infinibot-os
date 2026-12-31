/**
 * Direct transfer between instances — no file juggling.
 *
 * TARGET: "Receive from another instance" creates a one-time pairing
 *   (transfer/pairings.json stores only sha256(token)). The pairing CODE
 *   (`IBT1.<base64url json {u:[urls], i:id, t:token}>`, also shown as a QR)
 *   is pasted on the source. Its inbox is a self-authenticating HTTP route:
 *     GET  /transfer-inbox/<id>              → { received, status }
 *     PUT  /transfer-inbox/<id>?offset=<n>   → append a chunk (resumable: the
 *                                              offset must equal `received`)
 *     POST /transfer-inbox/<id>/commit       → { size, sha256, options } → import job
 *     GET  /transfer-inbox/<id>/report       → job progress / final report
 *   Chunks are streamed straight to disk (constant memory — fits a 2 GB cloud
 *   Machine). Cloud tenants expose the inbox on their own public URL, so the
 *   token only ever unlocks that tenant (tenant isolation) and only the signed-in
 *   owner can mint it (owner auth).
 *
 * SOURCE: `sendToInstance(code)` exports to transfer/outbox, uploads with resume,
 *   commits, polls the target's verification report and — for channels moved —
 *   switches them off locally after the target verified.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

import { hashToken, safeEqualHex } from "./crypto.js";
import { isLoopbackUrl } from "./reachability.js";
import { exportBundle, type ExportOptions } from "./export.js";
import { importBundle, type ChannelMode, type ComponentMode, type ImportReport } from "./import.js";
import { createJob, getJob, progressInto, runJob } from "./jobs.js";
import { RELAY_CHUNK, relayFetch, relayUrl, type RelayInfo } from "./relay.js";
import { fleetWorkBegin, fleetWorkEnd, noteFleetActivity } from "../open-core/hosted-compat/fleet-idle.js";

export const INBOX_PREFIX = "/transfer-inbox/";
export const CODE_PREFIX = "IBT1.";
const CHUNK = 8 * 1024 * 1024;
const MAX_BUNDLE = 200 * 1024 * 1024 * 1024; // 200 GB guard

export type PairingPurpose = "import" | "backup";

export type Pairing = {
  id: string;
  tokenHash: string;
  purpose: PairingPurpose;
  createdAt: string;
  expiresAt: string;
  status: "waiting" | "receiving" | "received" | "importing" | "done" | "failed" | "expired";
  received: number;
  label?: string;
  jobId?: string;
  report?: ImportReport | null;
  error?: string;
  /** backup inboxes: files kept */
  keep?: number;
  /** Per-component modes chosen on THIS (receiving) side; they win over the sender's. */
  modes?: Record<string, ComponentMode>;
  defaultMode?: ComponentMode;
  /**
   * End-to-end key (base64url, 32 bytes) carried in the code: the sender seals
   * the secrets with it (no passphrase prompt) and the relay traffic too. Kept
   * only here (0600, same trust as the secrets it unlocks once they arrive).
   */
  secretKey?: string;
  /** Relay mailbox for this code (last-resort path). */
  relay?: RelayInfo;
  /** When the import finished (done/failed): the sender still fetches the report for a while. */
  finishedAt?: string;
};

const PAIR_MODES = new Set(["auto", "merge", "replace", "skip"]);
/** Keep only valid component → mode pairs. */
export function cleanModes(v: unknown): Record<string, ComponentMode> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, ComponentMode> = {};
  for (const [k, m] of Object.entries(v as Record<string, unknown>))
    if (/^[\w:.-]{1,64}$/.test(k) && typeof m === "string" && PAIR_MODES.has(m))
      out[k] = m as ComponentMode;
  return Object.keys(out).length ? out : undefined;
}

export type DecodedCode = {
  /** Addresses for other machines, in probe priority order. */
  urls: string[];
  id: string;
  token: string;
  /** Same-machine-only addresses (loopback) — last resort. */
  localUrls?: string[];
  /** Receiving instance id (lets a sender notice it reached itself). */
  instance?: string;
  /** End-to-end key (secrets + relay); absent in codes from before 2026.11.22. */
  k?: string;
  relay?: RelayInfo;
};

export const INSTANCE_HEADER = "x-infinibot-transfer-instance";

const instanceIds = new Map<string, string>();
/** Stable random id of THIS instance (transfer/instance-id). */
export function getInstanceId(stateDir: string): string {
  const hit = instanceIds.get(stateDir);
  if (hit) return hit;
  const file = path.join(stateDir, "transfer", "instance-id");
  let id = "";
  try {
    id = fs.readFileSync(file, "utf8").trim();
  } catch {
    // first use
  }
  if (!/^[\w-]{8,64}$/.test(id)) {
    id = crypto.randomBytes(12).toString("base64url");
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, id, { mode: 0o600 });
    } catch {
      // read-only state dir: an in-memory id still separates this process
    }
  }
  instanceIds.set(stateDir, id);
  return id;
}

function pairingsFile(stateDir: string) {
  return path.join(stateDir, "transfer", "pairings.json");
}
function inboxDir(stateDir: string) {
  return path.join(stateDir, "transfer", "inbox");
}

export function loadPairings(stateDir: string): Pairing[] {
  try {
    return JSON.parse(fs.readFileSync(pairingsFile(stateDir), "utf8")) as Pairing[];
  } catch {
    return [];
  }
}

function savePairings(stateDir: string, list: Pairing[]) {
  fs.mkdirSync(path.dirname(pairingsFile(stateDir)), { recursive: true, mode: 0o700 });
  const tmp = `${pairingsFile(stateDir)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, pairingsFile(stateDir));
}

export function updatePairing(
  stateDir: string,
  id: string,
  patch: Partial<Pairing>,
): Pairing | null {
  const list = loadPairings(stateDir);
  const p = list.find((x) => x.id === id);
  if (!p) return null;
  Object.assign(p, patch);
  savePairings(stateDir, list);
  return p;
}

export function encodeCode(c: DecodedCode): string {
  const raw: Record<string, unknown> = { u: c.urls, i: c.id, t: c.token };
  if (c.localUrls?.length) raw.l = c.localUrls;
  if (c.instance) raw.n = c.instance;
  if (c.k) raw.k = c.k;
  if (c.relay) raw.r = [c.relay.base, c.relay.rid];
  return CODE_PREFIX + Buffer.from(JSON.stringify(raw)).toString("base64url");
}

export function decodeCode(code: string): DecodedCode {
  const trimmed = code.trim().replace(/\s+/g, "");
  if (!trimmed.startsWith(CODE_PREFIX))
    throw new Error("not an InfiniBot transfer code (it starts with IBT1.)");
  let raw: {
    u?: unknown;
    i?: unknown;
    t?: unknown;
    l?: unknown;
    n?: unknown;
    k?: unknown;
    r?: unknown;
  };
  try {
    raw = JSON.parse(Buffer.from(trimmed.slice(CODE_PREFIX.length), "base64url").toString("utf8"));
  } catch {
    throw new Error("the transfer code is incomplete — copy all of it");
  }
  const pick = (v: unknown) =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string" && /^https?:\/\//.test(x))
      : [];
  const all = pick(raw.u);
  // Codes from older versions put http://127.0.0.1:<port> in the main list —
  // on another machine that is the SENDER itself, so treat it as same-machine only.
  const urls = all.filter((u) => !isLoopbackUrl(u));
  const localUrls = [...new Set([...all.filter((u) => isLoopbackUrl(u)), ...pick(raw.l)])];
  if (typeof raw.i !== "string" || typeof raw.t !== "string")
    throw new Error("the transfer code is incomplete — copy all of it");
  const k = typeof raw.k === "string" && /^[\w-]{43}$/.test(raw.k) ? raw.k : undefined;
  let relay: RelayInfo | undefined;
  if (
    k &&
    Array.isArray(raw.r) &&
    typeof raw.r[0] === "string" &&
    // https only (a loopback http relay is for tests / a self-hosted dev relay).
    (/^https:\/\/[^/]+$/.test(raw.r[0]) ||
      /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(raw.r[0])) &&
    typeof raw.r[1] === "string" &&
    /^[\w.-]{8,80}$/.test(raw.r[1])
  )
    relay = { base: raw.r[0], rid: raw.r[1] };
  if (!urls.length && !localUrls.length && !relay)
    throw new Error("the transfer code is incomplete — copy all of it");
  return {
    urls,
    id: raw.i,
    token: raw.t,
    localUrls,
    instance: typeof raw.n === "string" ? raw.n : undefined,
    k,
    relay,
  };
}

/** Create a one-time pairing on THIS (target) instance. */
export function createPairing(params: {
  stateDir: string;
  /** Every candidate; loopback ones are moved to the same-machine list. */
  urls: string[];
  purpose?: PairingPurpose;
  ttlMinutes?: number;
  label?: string;
  keep?: number;
  modes?: Record<string, ComponentMode>;
  defaultMode?: ComponentMode;
  /** Put an end-to-end key in the code (default: on for imports). */
  e2e?: boolean;
  /** Relay origin + mailbox id (needs e2e). */
  relay?: RelayInfo | null;
}): { pairing: Pairing; code: string } {
  const id = crypto.randomBytes(9).toString("base64url");
  const token = crypto.randomBytes(32).toString("base64url");
  const purpose = params.purpose ?? "import";
  const ttl = params.ttlMinutes ?? (purpose === "backup" ? 60 * 24 * 365 : 60);
  const now = Date.now();
  const pairing: Pairing = {
    id,
    tokenHash: hashToken(token),
    purpose,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttl * 60_000).toISOString(),
    status: "waiting",
    received: 0,
    label: params.label,
    keep: purpose === "backup" ? (params.keep ?? 7) : undefined,
    ...(cleanModes(params.modes) ? { modes: cleanModes(params.modes) } : {}),
    ...(params.defaultMode && PAIR_MODES.has(params.defaultMode)
      ? { defaultMode: params.defaultMode }
      : {}),
  };
  if (params.e2e ?? purpose === "import") {
    pairing.secretKey = crypto.randomBytes(32).toString("base64url");
    if (params.relay) pairing.relay = params.relay;
  }
  const list = loadPairings(params.stateDir).filter(
    (p) => Date.parse(p.expiresAt) > now - 7 * 86400_000,
  );
  list.push(pairing);
  savePairings(params.stateDir, list);
  const clean = [...new Set(params.urls.map((u) => u.replace(/\/+$/, "")).filter(Boolean))];
  const urls = clean.filter((u) => !isLoopbackUrl(u));
  const localUrls = clean.filter((u) => isLoopbackUrl(u));
  return {
    pairing,
    code: encodeCode({
      urls,
      id,
      token,
      localUrls,
      instance: getInstanceId(params.stateDir),
      k: pairing.secretKey,
      relay: pairing.relay,
    }),
  };
}

export function revokePairing(stateDir: string, id: string): boolean {
  const list = loadPairings(stateDir);
  const next = list.filter((p) => p.id !== id);
  savePairings(stateDir, next);
  fs.rmSync(path.join(inboxDir(stateDir), `${id}.ibbundle`), { force: true });
  return next.length !== list.length;
}

/** Public view (never the hash). */
export function publicPairing(p: Pairing) {
  const { tokenHash: _h, secretKey: _k, report, ...rest } = p;
  return {
    ...rest,
    e2e: Boolean(p.secretKey),
    report: report
      ? { ok: report.ok, error: report.error, components: report.components.length }
      : null,
  };
}

// ── inbox HTTP (target side) ────────────────────────────────────────────────

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function bearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  const m = typeof h === "string" ? /^Bearer\s+(.+)$/i.exec(h.trim()) : null;
  return m?.[1]?.trim() ?? null;
}

async function readJsonBody(
  req: IncomingMessage,
  max = 256 * 1024,
): Promise<Record<string, unknown>> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const c of req) {
    n += (c as Buffer).length;
    if (n > max) throw new Error("body too large");
    parts.push(c as Buffer);
  }
  const text = Buffer.concat(parts).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

export type InboxContext = {
  stateDir: string;
  homeDir?: string;
  /** Called after a successful (non-dry-run) import, e.g. to restart the gateway. */
  onImported?: (report: ImportReport) => void;
  /** Pass-through for importBundle (tests inject a plugin installer). */
  importOverrides?: Partial<Parameters<typeof importBundle>[0]>;
  log?: (msg: string) => void;
};

const failures = new Map<string, { n: number; until: number }>();

/** Returns true when handled. Mount BEFORE the gateway auth gate (self-authenticating). */
export async function handleTransferInbox(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: InboxContext,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://local");
  if (!url.pathname.startsWith(INBOX_PREFIX)) return false;
  // Every answer names this instance, so a sender that reached ITSELF
  // (both on 127.0.0.1:18789) knows to try the next address.
  res.setHeader(INSTANCE_HEADER, getInstanceId(ctx.stateDir));
  const [id, action] = url.pathname.slice(INBOX_PREFIX.length).split("/");
  const ip = req.socket?.remoteAddress ?? "?";
  const f = failures.get(ip);
  if (f && f.until > Date.now()) {
    send(res, 429, { error: "too many failed attempts — wait a minute" });
    return true;
  }
  const list = loadPairings(ctx.stateDir);
  const pairing = list.find((p) => p.id === id);
  const token = bearer(req);
  if (!pairing || !token || !safeEqualHex(hashToken(token), pairing.tokenHash)) {
    const cur = failures.get(ip) ?? { n: 0, until: 0 };
    cur.n += 1;
    if (cur.n >= 10) {
      cur.until = Date.now() + 60_000;
      cur.n = 0;
    }
    failures.set(ip, cur);
    send(res, 401, { error: "unknown or revoked transfer code" });
    return true;
  }
  if (Date.parse(pairing.expiresAt) < Date.now() && pairing.status === "waiting") {
    updatePairing(ctx.stateDir, pairing.id, { status: "expired" });
    send(res, 410, {
      error: "this transfer code expired — make a new one on the receiving instance",
    });
    return true;
  }
  // Cloud tenant: a transfer is activity, so the Machine doesn't idle-suspend mid-upload.
  noteFleetActivity("transfer");
  const file = path.join(inboxDir(ctx.stateDir), `${pairing.id}.ibbundle`);
  const backupMode = pairing.purpose === "backup";

  if (req.method === "GET" && !action) {
    let received = 0;
    try {
      received = (await fsp.stat(file)).size;
    } catch {
      // nothing yet
    }
    send(res, 200, {
      id: pairing.id,
      purpose: pairing.purpose,
      status: pairing.status,
      received,
      chunk: CHUNK,
    });
    return true;
  }
  if (req.method === "PUT" && !action) {
    if (!backupMode && ["importing", "done"].includes(pairing.status)) {
      send(res, 409, { error: `already ${pairing.status}` });
      return true;
    }
    const offset = Number(url.searchParams.get("offset") ?? "0");
    await fsp.mkdir(inboxDir(ctx.stateDir), { recursive: true, mode: 0o700 });
    let have = 0;
    try {
      have = (await fsp.stat(file)).size;
    } catch {
      // new
    }
    if (backupMode && offset === 0 && have > 0) {
      await fsp.rm(file, { force: true });
      have = 0;
    }
    if (offset !== have) {
      send(res, 409, { error: "offset mismatch", received: have });
      return true;
    }
    const out = fs.createWriteStream(file, { flags: "a", mode: 0o600 });
    let n = 0;
    try {
      for await (const c of req) {
        n += (c as Buffer).length;
        if (n > CHUNK * 2 || have + n > MAX_BUNDLE) throw new Error("chunk too large");
        if (!out.write(c)) await new Promise((r) => out.once("drain", r));
      }
      await new Promise<void>((resolve, reject) =>
        out.end((err?: Error | null) => (err ? reject(err) : resolve())),
      );
    } catch (err) {
      out.destroy();
      // Drop a partial chunk so the offset stays consistent for the resume.
      await fsp.truncate(file, have).catch(() => undefined);
      send(res, 400, { error: err instanceof Error ? err.message : String(err), received: have });
      return true;
    }
    updatePairing(ctx.stateDir, pairing.id, { status: "receiving", received: have + n });
    send(res, 200, { received: have + n });
    return true;
  }
  if (req.method === "POST" && action === "commit") {
    const body = await readJsonBody(req).catch(() => ({}) as Record<string, unknown>);
    const size = Number(body.size);
    const sha = typeof body.sha256 === "string" ? body.sha256 : "";
    const st = await fsp.stat(file).catch(() => null);
    if (!st || st.size !== size) {
      send(res, 400, {
        error: `incomplete upload (${st?.size ?? 0}/${size} bytes)`,
        received: st?.size ?? 0,
      });
      return true;
    }
    const h = crypto.createHash("sha256");
    for await (const c of fs.createReadStream(file)) h.update(c as Buffer);
    if (sha && h.digest("hex") !== sha) {
      await fsp.rm(file, { force: true });
      send(res, 400, { error: "checksum mismatch — upload discarded, send again" });
      return true;
    }
    if (backupMode) {
      const dir = path.join(ctx.stateDir, "transfer", "backups-received", pairing.id);
      await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      const name =
        typeof body.name === "string" && /^[\w.-]+\.ibbundle$/.test(body.name)
          ? body.name
          : `backup-${Date.now()}.ibbundle`;
      await fsp.rename(file, path.join(dir, name));
      const keep = pairing.keep ?? 7;
      const all = (await fsp.readdir(dir)).filter((x) => x.endsWith(".ibbundle")).sort();
      for (const old of all.slice(0, Math.max(0, all.length - keep)))
        await fsp.rm(path.join(dir, old), { force: true });
      updatePairing(ctx.stateDir, pairing.id, { status: "waiting", received: 0 });
      send(res, 200, { stored: name, kept: Math.min(all.length, keep) });
      return true;
    }
    const opts = (body.options ?? {}) as {
      dryRun?: boolean;
      passphrase?: string;
      components?: string[];
      modes?: Record<string, ComponentMode>;
      defaultMode?: ComponentMode;
      channels?: Record<string, ChannelMode>;
    };
    const job = createJob("receive", `from ${String(body.from ?? "another instance")}`);
    updatePairing(ctx.stateDir, pairing.id, { status: "importing", jobId: job.id });
    const workKey = `transfer:${pairing.id}`;
    fleetWorkBegin(workKey, "transfer");
    void runJob(job, async () => {
      const report = await importBundle({
        bundlePath: file,
        stateDir: ctx.stateDir,
        homeDir: ctx.homeDir,
        // A typed passphrase (older senders) or this code's end-to-end key.
        passphrase: opts.passphrase ?? pairing.secretKey,
        dryRun: opts.dryRun,
        components: opts.components,
        // The receiving side's own per-component choices win over the sender's.
        modes: { ...cleanModes(opts.modes), ...pairing.modes },
        defaultMode: pairing.defaultMode ?? opts.defaultMode,
        channels: opts.channels,
        allowRunning: true,
        onProgress: progressInto(job),
        // Lets boot recovery finish this pairing if the process dies mid-import.
        meta: { pairingId: pairing.id },
        ...ctx.importOverrides,
      });
      updatePairing(ctx.stateDir, pairing.id, {
        status: opts.dryRun ? "received" : report.ok ? "done" : "failed",
        report,
        error: report.error,
        finishedAt: new Date().toISOString(),
      });
      // A finished import (ok, or failed + rolled back) never needs the bundle again;
      // a 25 MB+ leftover per failed attempt fills a 1 GB tenant volume.
      if (!opts.dryRun) await fsp.rm(file, { force: true }).catch(() => undefined);
      if (!opts.dryRun && report.ok) ctx.onImported?.(report);
      return report;
    })
      .catch((err) => {
        updatePairing(ctx.stateDir, pairing.id, {
          status: "failed",
          error: String(err),
          finishedAt: new Date().toISOString(),
        });
        ctx.log?.(`transfer inbox ${pairing.id}: ${String(err)}`);
      })
      .finally(() => fleetWorkEnd(workKey, "transfer"));
    send(res, 202, { jobId: job.id });
    return true;
  }
  if (req.method === "GET" && action === "report") {
    const fresh = loadPairings(ctx.stateDir).find((p) => p.id === pairing.id) ?? pairing;
    const job = fresh.jobId ? getJob(fresh.jobId) : undefined;
    send(res, 200, {
      status: fresh.status,
      job: job ? { phase: job.phase, done: job.done, total: job.total, status: job.status } : null,
      report: fresh.report ?? null,
      error: fresh.error ?? null,
    });
    return true;
  }
  send(res, 405, { error: "method not allowed" });
  return true;
}

// ── sender (source side) ────────────────────────────────────────────────────

export type SendOptions = {
  code: string;
  stateDir: string;
  homeDir?: string;
  components?: string[] | string;
  passphrase?: string;
  dryRun?: boolean;
  modes?: Record<string, ComponentMode>;
  defaultMode?: ComponentMode;
  channels?: Record<string, ChannelMode>;
  exportOverrides?: Partial<ExportOptions>;
  fetchImpl?: typeof fetch;
  /** Interval of the keep-awake inbox ping during export/upload (default 20 s). */
  keepAwakeMs?: number;
  onProgress?: (e: { phase: string; done: number; total: number }) => void;
  /** Human-readable trace: which address was tried / picked, resume offset. */
  log?: (msg: string) => void;
  /** Reuse an existing bundle (scheduled backups / resume). */
  bundlePath?: string;
  pollMs?: number;
  timeoutMs?: number;
  /** Per-address probe timeout (default 6 s; all addresses are probed in parallel). */
  probeTimeoutMs?: number;
  /** Never use the relay. */
  noRelay?: boolean;
  /** Runs after the upload, right before the receiver applies it (move: pause Infinitrade here). */
  beforeCommit?: () => Promise<void>;
  /** The receiver didn't finish (failed / rolled back / no report): undo beforeCommit. */
  onCommitFailed?: (err: string) => Promise<void>;
  /** "Connecting via …" for the UI. */
  onConnected?: (c: { url: string; via: string; label: string }) => void;
};

export type SendResult = {
  target: string;
  /** tailscale | tailscale-serve | lan | relay | local | internet */
  via?: string;
  viaLabel?: string;
  /** Secrets travelled sealed with the code's end-to-end key (no passphrase). */
  e2eSecrets?: boolean;
  bytes: number;
  resumedFrom: number;
  report: ImportReport | null;
  stored?: string;
  channelsReleased: string[];
};

export type ProbeOutcome =
  | "ok"
  | "self"
  | "wrong-instance"
  | "expired"
  | "busy"
  | "refused"
  | "timeout"
  | "dns"
  | "error";

export type ProbeResult = {
  url: string;
  /** remote = for other machines; local = same machine only (loopback); relay = through the cloud relay (E2E sealed). */
  scope: "remote" | "local" | "relay";
  outcome: ProbeOutcome;
  detail: string;
  ms: number;
  status?: number;
  received?: number;
  purpose?: PairingPurpose;
};

export type ProbeSummary = {
  ok: boolean;
  picked: ProbeResult | null;
  results: ProbeResult[];
  /** Plain-English cause + fixes when nothing accepted the code. */
  advice: string[];
};

function errCode(err: unknown): string {
  const e = err as { name?: string; code?: unknown; cause?: { code?: unknown; name?: string } };
  // AbortSignal.timeout → DOMException "TimeoutError" (its numeric .code is meaningless here).
  if (e?.name === "TimeoutError" || e?.cause?.name === "TimeoutError") return "TimeoutError";
  if (e?.name === "AbortError" || e?.cause?.name === "AbortError") return "AbortError";
  const c =
    typeof e?.cause?.code === "string" ? e.cause.code : typeof e?.code === "string" ? e.code : "";
  return c || e?.cause?.name || e?.name || "";
}

async function probeOne(
  url: string,
  scope: ProbeResult["scope"],
  id: string,
  token: string,
  f: typeof fetch,
  selfInstance: string | undefined,
  timeoutMs: number,
): Promise<ProbeResult> {
  const t0 = Date.now();
  const done = (r: Omit<ProbeResult, "url" | "scope" | "ms">): ProbeResult => ({
    url,
    scope,
    ms: Date.now() - t0,
    ...r,
  });
  try {
    const r = await f(`${url}${INBOX_PREFIX}${id}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const inst = r.headers?.get?.(INSTANCE_HEADER) ?? null;
    const j = (await r.json().catch(() => ({}))) as {
      received?: number;
      error?: string;
      purpose?: PairingPurpose;
    };
    if (selfInstance && inst === selfInstance)
      return done({
        outcome: "self",
        status: r.status,
        detail: "this is the sending InfiniBot itself — skipped",
      });
    if (r.ok)
      return done({
        outcome: "ok",
        status: r.status,
        detail: `accepted the code (already has ${Number(j.received ?? 0)} bytes)`,
        received: Number(j.received ?? 0),
        purpose: j.purpose ?? "import",
      });
    if (r.status === 410)
      return done({ outcome: "expired", status: 410, detail: j.error ?? "the code expired" });
    if (r.status === 429)
      return done({ outcome: "busy", status: 429, detail: j.error ?? "too many attempts" });
    if (r.status === 401)
      return done({
        outcome: "wrong-instance",
        status: 401,
        detail:
          "a different InfiniBot answered here (it doesn't know this code) — wrong instance, or the code was cancelled",
      });
    return done({ outcome: "error", status: r.status, detail: j.error ?? `HTTP ${r.status}` });
  } catch (err) {
    const code = errCode(err);
    const msg = err instanceof Error ? err.message : String(err);
    if (code === "ECONNREFUSED")
      return done({
        outcome: "refused",
        detail: "connection refused — nothing is listening on that port",
      });
    if (
      code === "TimeoutError" ||
      code === "AbortError" ||
      code === "UND_ERR_CONNECT_TIMEOUT" ||
      code === "ETIMEDOUT"
    )
      return done({
        outcome: "timeout",
        detail: `no answer within ${Math.round(timeoutMs / 1000)} s (blocked by a firewall, or the computer is offline)`,
      });
    if (code === "ENOTFOUND" || code === "EAI_AGAIN")
      return done({
        outcome: "dns",
        detail: "this name doesn't resolve here (MagicDNS off on this computer?)",
      });
    if (code === "EHOSTUNREACH" || code === "ENETUNREACH")
      return done({
        outcome: "timeout",
        detail: "no route to that address (Tailscale off on one of the computers?)",
      });
    return done({ outcome: "error", detail: code ? `${code}: ${msg}` : msg });
  }
}

function adviceFor(results: ProbeResult[], hadRemote: boolean): string[] {
  const a: string[] = [];
  const has = (o: ProbeOutcome) => results.some((r) => r.outcome === o);
  if (has("expired")) a.push("The code expired — make a new code on the receiving InfiniBot.");
  if (!hadRemote)
    a.push(
      "The code only has this-computer (localhost) addresses: the receiving InfiniBot couldn't find a Tailscale or network address. Update it to 2026.11.17 or newer, make sure Tailscale is running there, then make a new code (it lists the addresses it contains).",
    );
  if (has("timeout"))
    a.push(
      "No answer from the receiver: check that Tailscale is running and connected on BOTH computers, and that the receiver's inbox port isn't blocked by its firewall (on Windows, allow InfiniBot when Windows asks, or see Settings › Backup & Transfer › Firewall).",
    );
  if (has("refused"))
    a.push(
      "Nothing is listening on the receiver's port: the receiving InfiniBot was closed or restarted on another port — make a new code there.",
    );
  if (has("wrong-instance"))
    a.push(
      "A different InfiniBot answered at one address: the code was cancelled, or that address belongs to another instance — make a new code on the receiver.",
    );
  if (has("dns"))
    a.push(
      "A MagicDNS name didn't resolve on this computer; the code's IP addresses should still work.",
    );
  if (results.some((r) => r.scope === "relay" && r.outcome !== "ok"))
    a.push(
      "The cloud relay couldn't reach the receiving InfiniBot either: keep the receiving InfiniBot open on the code screen, check that it is online, or make a new code there.",
    );
  if (has("self") && !results.some((r) => r.outcome === "ok"))
    a.push("One address pointed back at this (sending) InfiniBot and was skipped.");
  return a;
}

/** Probe every address in the code in parallel (no upload). */
export async function probeCode(params: {
  code: string | DecodedCode;
  stateDir?: string;
  selfInstance?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  relayTimeoutMs?: number;
  /** Don't try the relay (tests / "direct only"). */
  noRelay?: boolean;
  log?: (msg: string) => void;
}): Promise<ProbeSummary & { decoded: DecodedCode }> {
  const decoded = typeof params.code === "string" ? decodeCode(params.code) : params.code;
  const self =
    params.selfInstance ?? (params.stateDir ? getInstanceId(params.stateDir) : undefined);
  if (self && decoded.instance && decoded.instance === self)
    throw new Error(
      "this code was made on THIS InfiniBot — make the code on the instance you're moving TO, then paste it here",
    );
  const f = senderFetch(decoded, params.fetchImpl ?? fetch);
  const timeoutMs = params.timeoutMs ?? 6000;
  const list: { url: string; scope: ProbeResult["scope"] }[] = [
    ...decoded.urls.map((url) => ({ url, scope: "remote" as const })),
    // Same-computer addresses (INFINIBOT_TRANSFER_PROBE_LOCAL=0: never — e.g. two side
    // gateways on one box standing in for two PCs).
    ...(process.env.INFINIBOT_TRANSFER_PROBE_LOCAL === "0" ? [] : (decoded.localUrls ?? []))
      .filter((u) => !decoded.urls.includes(u))
      .map((url) => ({ url, scope: "local" as const })),
    ...(decoded.relay && decoded.k && !params.noRelay
      ? [{ url: relayUrl(decoded.relay), scope: "relay" as const }]
      : []),
  ];
  for (const c of list)
    params.log?.(
      `transfer: trying ${c.url}${c.scope === "local" ? " (same computer only)" : c.scope === "relay" ? " (encrypted cloud relay)" : ""}`,
    );
  const results = await Promise.all(
    list.map((c) =>
      probeOne(
        c.url,
        c.scope,
        decoded.id,
        decoded.token,
        f,
        self,
        // A relay round trip goes sender → relay → receiver → relay → sender.
        c.scope === "relay" ? Math.max(timeoutMs, params.relayTimeoutMs ?? 20_000) : timeoutMs,
      ),
    ),
  );
  for (const r of results)
    params.log?.(`transfer: ${r.url} → ${r.outcome} (${r.detail}, ${r.ms} ms)`);
  // Priority = the order in the code (first remote that accepted wins); the
  // relay is last, so it's only used when no direct address answers.
  const picked = results.find((r) => r.outcome === "ok") ?? null;
  if (picked)
    params.log?.(`transfer: using ${picked.url} (target already has ${picked.received} bytes)`);
  return {
    decoded,
    ok: Boolean(picked),
    picked,
    results,
    advice: picked ? [] : adviceFor(results, decoded.urls.length > 0),
  };
}

export function formatProbeFailure(s: ProbeSummary): string {
  const lines = s.results.map(
    (r) => `  • ${r.url}${r.scope === "local" ? " (same computer only)" : ""} — ${r.detail}`,
  );
  return [
    "can't reach the receiving instance. Tried:",
    ...(lines.length ? lines : ["  (the code has no addresses)"]),
    ...(s.advice.length ? ["What to do:", ...s.advice.map((x) => `  - ${x}`)] : []),
  ].join("\n");
}

/** fetch that routes the code's relay pseudo-address through the sealed relay. */
export function senderFetch(code: DecodedCode, f: typeof fetch): typeof fetch {
  return code.relay && code.k ? relayFetch({ relay: code.relay, k: code.k, fetchImpl: f }) : f;
}

/** How the sender reached the receiver (plain words for the UI). */
export function describeVia(r: Pick<ProbeResult, "url" | "scope">): { via: string; label: string } {
  if (r.scope === "relay") return { via: "relay", label: "the encrypted InfiniBot relay" };
  if (r.scope === "local") return { via: "local", label: "this computer" };
  let host = "";
  try {
    host = new URL(r.url).hostname;
  } catch {
    // keep empty
  }
  if (r.url.startsWith("https://") && host.endsWith(".ts.net"))
    return { via: "tailscale-serve", label: `Tailscale (secure link ${host})` };
  if (/^100\./.test(host) || host.endsWith(".ts.net") || /^\[?fd7a:/i.test(host))
    return { via: "tailscale", label: `Tailscale (${host})` };
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host))
    return { via: "lan", label: `your home network (${host})` };
  return { via: "internet", label: host || r.url };
}

async function pickUrl(
  code: DecodedCode,
  f: typeof fetch,
  opts: { stateDir?: string; log?: (msg: string) => void; timeoutMs?: number; noRelay?: boolean },
): Promise<{
  base: string;
  received: number;
  purpose: PairingPurpose;
  scope: ProbeResult["scope"];
}> {
  const s = await probeCode({
    code,
    stateDir: opts.stateDir,
    fetchImpl: f,
    log: opts.log,
    timeoutMs: opts.timeoutMs,
    noRelay: opts.noRelay,
  });
  if (!s.picked) throw new Error(formatProbeFailure(s));
  return {
    base: s.picked.url,
    received: s.picked.received ?? 0,
    purpose: s.picked.purpose ?? "import",
    scope: s.picked.scope,
  };
}

async function sha256File(file: string): Promise<string> {
  const h = crypto.createHash("sha256");
  for await (const c of fs.createReadStream(file)) h.update(c as Buffer);
  return h.digest("hex");
}

/** Switch channels off on THIS instance after a verified move. */
export async function releaseChannels(stateDir: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const cfgPath = path.join(stateDir, "infinibot.json");
  const cfg = JSON.parse(await fsp.readFile(cfgPath, "utf8")) as {
    channels?: Record<string, Record<string, unknown>>;
  };
  const done: string[] = [];
  for (const id of ids) {
    if (cfg.channels?.[id]) {
      cfg.channels[id] = { ...cfg.channels[id], enabled: false };
      done.push(id);
    }
  }
  if (done.length) {
    await fsp.copyFile(cfgPath, `${cfgPath}.pre-transfer-move`);
    await fsp.writeFile(cfgPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  }
  return done;
}

export async function sendToInstance(opts: SendOptions): Promise<SendResult> {
  const decoded = decodeCode(opts.code);
  const raw = opts.fetchImpl ?? fetch;
  const { id, token } = decoded;
  const auth = { authorization: `Bearer ${token}` };
  const probe = await pickUrl(decoded, raw, {
    stateDir: opts.stateDir,
    log: opts.log,
    timeoutMs: opts.probeTimeoutMs,
    noRelay: opts.noRelay,
  });
  const f = probe.scope === "relay" ? senderFetch(decoded, raw) : raw;
  const via = describeVia({ url: probe.base, scope: probe.scope });
  opts.log?.(`transfer: connected via ${via.label}`);
  opts.onConnected?.({ url: probe.base, ...via });
  const progress = opts.onProgress ?? (() => undefined);
  // Keep a wake-on-use target (cloud tenant) awake while we export + upload:
  // an inbox GET counts as activity, so it can't idle-suspend under a long export.
  const keepAwake = setInterval(() => {
    if (probe.scope === "relay") return; // a relay receiver is a PC, not a sleeping tenant
    void f(`${probe.base}${INBOX_PREFIX}${id}`, {
      headers: auth,
      signal: AbortSignal.timeout(15_000),
    }).catch(() => undefined);
  }, opts.keepAwakeMs ?? 20_000);
  keepAwake.unref?.();
  try {
    const res = await sendBundle(
      // The code's end-to-end key seals the secrets: no passphrase to type.
      { ...opts, passphrase: opts.passphrase ?? decoded.k, sentPassphrase: opts.passphrase },
      f,
      { id, token, auth, probe, progress, chunk: probe.scope === "relay" ? RELAY_CHUNK : CHUNK },
    );
    return {
      ...res,
      via: via.via,
      viaLabel: via.label,
      e2eSecrets: !opts.passphrase && Boolean(decoded.k),
    };
  } finally {
    clearInterval(keepAwake);
  }
}

async function sendBundle(
  opts: SendOptions & { sentPassphrase?: string },
  f: typeof fetch,
  ctx: {
    id: string;
    token: string;
    auth: { authorization: string };
    probe: Awaited<ReturnType<typeof pickUrl>>;
    progress: NonNullable<SendOptions["onProgress"]>;
    chunk: number;
  },
): Promise<SendResult> {
  const { id, token, auth, probe, progress, chunk: CHUNK } = ctx;

  // 1. Bundle (outbox, reused for resume).
  let bundle = opts.bundlePath;
  if (!bundle) {
    const outDir = path.join(opts.stateDir, "transfer", "outbox");
    await fsp.mkdir(outDir, { recursive: true, mode: 0o700 });
    bundle = path.join(outDir, `${id}.ibbundle`);
    if (!fs.existsSync(bundle) || probe.received === 0) {
      await exportBundle({
        stateDir: opts.stateDir,
        homeDir: opts.homeDir,
        outPath: bundle,
        components: opts.components,
        passphrase: opts.passphrase,
        onProgress: (e) => progress({ phase: "export", done: e.done, total: e.total }),
        ...opts.exportOverrides,
      });
    }
  }
  const size = (await fsp.stat(bundle)).size;
  const sha = await sha256File(bundle);

  // 2. Upload with resume.
  let offset = probe.received > size ? 0 : probe.received;
  const resumedFrom = offset;
  if (resumedFrom > 0) opts.log?.(`transfer: resuming upload at byte ${resumedFrom} of ${size}`);
  const fd = await fsp.open(bundle, "r");
  try {
    let attempts = 0;
    while (offset < size) {
      const len = Math.min(CHUNK, size - offset);
      const buf = Buffer.alloc(len);
      await fd.read(buf, 0, len, offset);
      try {
        const r = await f(`${probe.base}${INBOX_PREFIX}${id}?offset=${offset}`, {
          method: "PUT",
          headers: { ...auth, "content-type": "application/octet-stream" },
          body: buf,
          signal: AbortSignal.timeout(120_000),
        });
        const j = (await r.json().catch(() => ({}))) as { received?: number; error?: string };
        if (r.status === 409 && typeof j.received === "number") {
          offset = j.received; // resync after a lost response
          continue;
        }
        if (!r.ok) throw new Error(j.error ?? `upload failed (${r.status})`);
        offset = Number(j.received);
        attempts = 0;
        progress({ phase: "upload", done: offset, total: size });
      } catch (err) {
        attempts += 1;
        if (attempts > 6) throw err;
        await new Promise((r) => setTimeout(r, Math.min(30_000, 1000 * 2 ** attempts)));
        const again = await f(`${probe.base}${INBOX_PREFIX}${id}`, {
          headers: auth,
          signal: AbortSignal.timeout(probe.scope === "relay" ? 40_000 : 15_000),
        })
          .then(async (r) => (r.ok ? ((await r.json()) as { received?: number }) : null))
          .catch(() => null);
        if (again && typeof again.received === "number") offset = again.received;
      }
    }
  } finally {
    await fd.close();
  }

  // 3. Commit + wait for the target's verification report.
  if (probe.purpose !== "backup" && !opts.dryRun) await opts.beforeCommit?.();
  try {
    return await commitAndWait(opts, f, { ...ctx, bundle, size, sha, resumedFrom });
  } catch (err) {
    if (probe.purpose !== "backup" && !opts.dryRun)
      await opts
        .onCommitFailed?.(err instanceof Error ? err.message : String(err))
        .catch(() => undefined);
    throw err;
  }
}

async function commitAndWait(
  opts: SendOptions & { sentPassphrase?: string },
  f: typeof fetch,
  ctx: {
    id: string;
    auth: { authorization: string };
    probe: Awaited<ReturnType<typeof pickUrl>>;
    progress: NonNullable<SendOptions["onProgress"]>;
    bundle: string;
    size: number;
    sha: string;
    resumedFrom: number;
  },
): Promise<SendResult> {
  const { id, auth, probe, progress, bundle, size, sha, resumedFrom } = ctx;
  const commit = await f(`${probe.base}${INBOX_PREFIX}${id}/commit`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({
      size,
      sha256: sha,
      name: path.basename(bundle),
      from: process.env.FLEET_TENANT_ID ? "cloud" : "local",
      options: {
        dryRun: opts.dryRun,
        // Only a TYPED passphrase is sent; the code's own key never leaves this side.
        passphrase: opts.sentPassphrase,
        modes: opts.modes,
        defaultMode: opts.defaultMode,
        channels: opts.channels,
      },
    }),
    signal: AbortSignal.timeout(10 * 60_000),
  });
  const cj = (await commit.json().catch(() => ({}))) as { error?: string; stored?: string };
  if (!commit.ok) throw new Error(cj.error ?? `commit failed (${commit.status})`);
  if (probe.purpose === "backup") {
    return {
      target: probe.base,
      bytes: size,
      resumedFrom,
      report: null,
      stored: cj.stored,
      channelsReleased: [],
    };
  }
  const deadline = Date.now() + (opts.timeoutMs ?? 6 * 60 * 60_000);
  let report: ImportReport | null = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 2000));
    const r = await f(`${probe.base}${INBOX_PREFIX}${id}/report`, {
      headers: auth,
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    if (!r || !r.ok) continue;
    const j = (await r.json()) as {
      status: string;
      job?: { done: number; total: number; phase: string } | null;
      report?: ImportReport | null;
      error?: string | null;
    };
    if (j.job) progress({ phase: `target:${j.job.phase}`, done: j.job.done, total: j.job.total });
    if (j.report && ["done", "failed", "received"].includes(j.status)) {
      report = j.report;
      break;
    }
    if (j.status === "failed")
      throw new Error(`the receiving instance failed the import: ${j.error ?? "no report"}`);
  }
  if (!report) throw new Error("the receiving instance did not report back in time");
  if (!report.ok && !opts.dryRun)
    await opts
      .onCommitFailed?.(report.error ?? "the receiving instance rolled the import back")
      .catch(() => undefined);
  // 4. Moved channels: off here once the target verified them.
  let released: string[] = [];
  if (report.ok && !opts.dryRun) {
    released = await releaseChannels(
      opts.stateDir,
      report.channels.filter((c) => c.mode === "move").map((c) => c.id),
    );
    await fsp.rm(bundle, { force: true }).catch(() => undefined);
    // exportBundle writes a readable manifest sidecar next to the outbox bundle.
    if (!opts.bundlePath)
      await fsp.rm(`${bundle}.manifest.json`, { force: true }).catch(() => undefined);
  }
  return { target: probe.base, bytes: size, resumedFrom, report, channelsReleased: released };
}

/**
 * After boot recovery: close the loop for inbox pairings whose import was
 * interrupted (the sender's report poll then sees done / failed, not "importing").
 */
export async function settleRecoveredPairings(
  stateDir: string,
  results: {
    action: string;
    detail: string;
    report?: ImportReport;
    meta?: Record<string, string>;
  }[],
): Promise<void> {
  for (const r of results) {
    const id = r.meta?.pairingId;
    if (!id) continue;
    const ok = r.action === "resumed";
    updatePairing(stateDir, id, {
      status: ok ? "done" : "failed",
      report: r.report,
      error: ok ? undefined : r.detail,
    });
    // Resumed or rolled back: either way this import is over.
    await fsp
      .rm(path.join(inboxDir(stateDir), `${id}.ibbundle`), { force: true })
      .catch(() => undefined);
  }
}
