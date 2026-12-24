/**
 * CDO monitor checks: one pass = main URL probe + key pages + TLS expiry +
 * deploy health (Netlify, when configured) + rolling error rate. Pure
 * network I/O; no state writes (monitor-engine.ts owns state).
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";

import type { CdoCheckResult, CdoCheckSummary, CdoMonitor, CdoProbe } from "./types.js";

export type FetchLike = typeof fetch;

export type CheckDeps = {
  fetch?: FetchLike;
  /** TLS lookup (tests stub it). */
  sslInfo?: (host: string, port: number, timeoutMs: number) => Promise<SslInfo>;
  netlifyToken?: () => string | null;
  now?: () => number;
  /** Delay before the confirm-retry of a failed probe (tests use 0). */
  retryDelayMs?: number;
};

export type SslInfo = { validTo?: number; issuer?: string; error?: string };

const UA = "InfiniBot-CDO-Monitor/1.0 (+uptime check)";

/**
 * Settle with `fallback()` if `p` has not settled within `ms`, so a hung
 * network call can never wedge the caller. A throwing fallback rejects.
 */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const t = setTimeout(() => {
      if (done) return;
      done = true;
      try {
        resolve(fallback());
      } catch (err) {
        reject(err);
      }
    }, ms);
    t.unref?.();
    p.then(
      (v) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(v);
      },
      (err) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        reject(err);
      },
    );
  });
}

// ── curl probe ──────────────────────────────────────────────────────────────
// Probes run in a curl subprocess when curl exists: its timings are the real
// network/server time. A fetch() inside the gateway also counts event-loop lag,
// which on a busy host turns a 1 s page into a "10 s, DOWN" false alarm.

let curlAvailable: boolean | null = null;

async function hasCurl(): Promise<boolean> {
  if (curlAvailable !== null) return curlAvailable;
  curlAvailable = await new Promise<boolean>((resolve) =>
    execFile("curl", ["--version"], { timeout: 5000 }, (err) => resolve(!err)),
  );
  return curlAvailable;
}

const META = "__CDO_META__";

function curlProbe(
  url: string,
  timeoutMs: number,
): Promise<{ status?: number; latencyMs?: number; body: string; error?: string }> {
  const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
  return new Promise((resolve) => {
    execFile(
      "curl",
      [
        "-sS",
        "-L",
        "--max-redirs",
        "8",
        "--max-time",
        String(secs),
        "-A",
        UA,
        "-o",
        "-",
        "-w",
        `\n${META}%{http_code} %{time_total}`,
        url,
      ],
      { timeout: timeoutMs + 5000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => {
        const out = String(stdout ?? "");
        const at = out.lastIndexOf(META);
        const meta =
          at >= 0
            ? out
                .slice(at + META.length)
                .trim()
                .split(/\s+/)
            : [];
        const code = Number(meta[0]);
        const secsTaken = Number(meta[1]);
        const body = at >= 0 ? out.slice(0, at) : out;
        const latencyMs = Number.isFinite(secsTaken) ? Math.round(secsTaken * 1000) : undefined;
        if (err || !code) {
          const msg =
            String(stderr ?? "")
              .trim()
              .replace(/^curl: /, "") || (err ? err.message : "no response");
          resolve({
            body,
            ...(latencyMs !== undefined ? { latencyMs } : {}),
            error: /timed out/i.test(msg) ? `timed out after ${timeoutMs} ms` : msg.slice(0, 200),
          });
          return;
        }
        resolve({ status: code, ...(latencyMs !== undefined ? { latencyMs } : {}), body });
      },
    );
  });
}

function judge(
  url: string,
  r: { status?: number; latencyMs?: number; body: string; error?: string },
  opts: { mustContain?: string; expectStatus?: number },
): CdoProbe {
  if (r.error || !r.status)
    return {
      url,
      ok: false,
      ...(r.latencyMs !== undefined ? { latencyMs: r.latencyMs } : {}),
      error: r.error ?? "no response",
    };
  const problems: string[] = [];
  const statusOk =
    typeof opts.expectStatus === "number"
      ? r.status === opts.expectStatus
      : r.status >= 200 && r.status < 400;
  if (!statusOk) {
    problems.push(
      typeof opts.expectStatus === "number"
        ? `HTTP ${r.status} (expected ${opts.expectStatus})`
        : `HTTP ${r.status}`,
    );
  }
  if (opts.mustContain && !r.body.toLowerCase().includes(opts.mustContain.toLowerCase())) {
    problems.push(`page does not contain "${opts.mustContain}"`);
  }
  return {
    url,
    ok: problems.length === 0,
    status: r.status,
    ...(r.latencyMs !== undefined ? { latencyMs: r.latencyMs } : {}),
    ...(problems.length ? { problems } : {}),
  };
}

/**
 * Probe with one confirm-retry: a single dropped connection or slow answer on
 * a loaded network is not an outage. The retry's result stands (noted).
 */
export async function probeConfirmed(
  url: string,
  opts: {
    timeoutMs: number;
    mustContain?: string;
    expectStatus?: number;
    fetch?: FetchLike;
    retryDelayMs?: number;
  },
): Promise<CdoProbe> {
  const attempt = async (): Promise<CdoProbe> =>
    !opts.fetch && (await hasCurl())
      ? judge(url, await curlProbe(url, opts.timeoutMs), opts)
      : probeUrl(url, opts);
  const once = () =>
    withTimeout(attempt(), opts.timeoutMs + 10_000, () => ({
      url,
      ok: false,
      error: `no answer within ${opts.timeoutMs + 10_000} ms (probe hard limit)`,
    }));
  const first = await once();
  if (first.ok) return first;
  await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 3000));
  const second = await once();
  return second.ok
    ? {
        ...second,
        problems: [
          `recovered on retry (first try: ${first.error ?? (first.problems ?? []).join("; ")})`,
        ],
        ok: true,
      }
    : second;
}

export async function probeUrl(
  url: string,
  opts: { timeoutMs: number; mustContain?: string; expectStatus?: number; fetch?: FetchLike },
): Promise<CdoProbe> {
  const f = opts.fetch ?? fetch;
  const started = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  try {
    const res = await f(url, {
      method: "GET",
      redirect: "follow",
      signal: ctrl.signal,
      headers: { "user-agent": UA, accept: "text/html,application/json;q=0.9,*/*;q=0.5" },
    });
    // Body read counts toward latency (a hung body is a real outage).
    const body = await res.text().catch(() => "");
    const latencyMs = Math.round(performance.now() - started);
    const problems: string[] = [];
    const statusOk =
      typeof opts.expectStatus === "number"
        ? res.status === opts.expectStatus
        : res.status >= 200 && res.status < 400;
    if (!statusOk) {
      problems.push(
        typeof opts.expectStatus === "number"
          ? `HTTP ${res.status} (expected ${opts.expectStatus})`
          : `HTTP ${res.status}`,
      );
    }
    if (opts.mustContain && !body.toLowerCase().includes(opts.mustContain.toLowerCase())) {
      problems.push(`page does not contain "${opts.mustContain}"`);
    }
    return {
      url,
      ok: problems.length === 0,
      status: res.status,
      latencyMs,
      ...(problems.length ? { problems } : {}),
    };
  } catch (err) {
    const latencyMs = Math.round(performance.now() - started);
    const aborted = ctrl.signal.aborted;
    const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
    const msg = aborted
      ? `timed out after ${opts.timeoutMs} ms`
      : cause?.code
        ? `${cause.code}${cause.message ? `: ${cause.message}` : ""}`
        : err instanceof Error
          ? err.message
          : String(err);
    return { url, ok: false, latencyMs, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

export function defaultSslInfo(host: string, port: number, timeoutMs: number): Promise<SslInfo> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: SslInfo) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
      resolve(v);
    };
    const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate();
      if (!cert || !cert.valid_to) return done({ error: "no certificate" });
      const validTo = Date.parse(cert.valid_to);
      const issuer =
        (cert.issuer && (cert.issuer.O || cert.issuer.CN)) ||
        (typeof cert.issuer === "string" ? cert.issuer : undefined);
      const authErr = socket.authorizationError;
      done({
        validTo: Number.isFinite(validTo) ? validTo : undefined,
        ...(issuer ? { issuer: String(issuer) } : {}),
        ...(authErr ? { error: `certificate not trusted: ${String(authErr)}` } : {}),
      });
    });
    socket.setTimeout(timeoutMs, () => done({ error: `TLS timed out after ${timeoutMs} ms` }));
    socket.on("error", (err) => done({ error: err.message }));
  });
}

/** Netlify personal token: env, then the netlify CLI's own config. Never logged. */
export function resolveNetlifyToken(): string | null {
  const env = process.env.NETLIFY_AUTH_TOKEN?.trim();
  if (env) return env;
  const candidates = [
    path.join(os.homedir(), ".config", "netlify", "config.json"),
    path.join(os.homedir(), "Library", "Preferences", "netlify", "config.json"),
    path.join(os.homedir(), ".netlify", "config.json"),
  ];
  for (const file of candidates) {
    try {
      const cfg = JSON.parse(fs.readFileSync(file, "utf8")) as {
        userId?: string;
        users?: Record<string, { auth?: { token?: string } }>;
      };
      const users = cfg.users ?? {};
      const preferred = cfg.userId ? users[cfg.userId]?.auth?.token : undefined;
      const token = preferred ?? Object.values(users).find((u) => u?.auth?.token)?.auth?.token;
      if (token) return token;
    } catch {
      /* next */
    }
  }
  return null;
}

export async function netlifyPublishedDeploy(
  siteId: string,
  deps: { fetch?: FetchLike; token: string | null; timeoutMs: number },
): Promise<{ id?: string; state?: string; publishedAt?: string; error?: string }> {
  if (!deps.token) return { error: "no Netlify token (NETLIFY_AUTH_TOKEN or netlify login)" };
  const f = deps.fetch ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs);
  try {
    const res = await f(`https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}`, {
      headers: { authorization: `Bearer ${deps.token}`, "user-agent": UA },
      signal: ctrl.signal,
    });
    if (!res.ok) return { error: `Netlify API HTTP ${res.status}` };
    const site = (await res.json()) as {
      published_deploy?: { id?: string; state?: string; published_at?: string };
    };
    const d = site.published_deploy;
    if (!d?.id) return { error: "site has no published deploy" };
    return { id: d.id, state: d.state, publishedAt: d.published_at };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

function joinUrl(base: string, p: string): string {
  if (/^https?:\/\//i.test(p)) return p;
  return new URL(p.startsWith("/") ? p : `/${p}`, base).toString();
}

/** Failed checks in the last hour (plus this one) as a percentage. */
export function rollingErrorRatePct(
  history: CdoCheckSummary[],
  current: boolean,
  now: number,
): number {
  const recent = history.filter((h) => h.at >= now - 3_600_000);
  const total = recent.length + 1;
  const failed = recent.filter((h) => !h.ok).length + (current ? 0 : 1);
  return Math.round((failed / total) * 100);
}

export async function runMonitorCheck(
  m: CdoMonitor,
  deps: CheckDeps = {},
): Promise<CdoCheckResult> {
  const now = deps.now?.() ?? Date.now();
  const reasons: string[] = [];
  const retryDelayMs = deps.retryDelayMs ?? 3000;
  const main = await probeConfirmed(m.url, {
    timeoutMs: m.timeoutMs,
    mustContain: m.mustContain,
    fetch: deps.fetch,
    retryDelayMs,
  });
  if (!main.ok) {
    reasons.push(
      main.error
        ? `${m.url} unreachable: ${main.error}`
        : `${m.url}: ${(main.problems ?? []).join("; ")}`,
    );
  }
  const pages: CdoProbe[] = [];
  for (const kp of m.keyPages) {
    const p = await probeConfirmed(joinUrl(m.url, kp.path), {
      timeoutMs: m.timeoutMs,
      mustContain: kp.mustContain,
      expectStatus: kp.expectStatus,
      fetch: deps.fetch,
      retryDelayMs,
    });
    pages.push(p);
    if (!p.ok) reasons.push(`${kp.path}: ${p.error ?? (p.problems ?? []).join("; ")}`);
  }

  let degraded = false;
  if (main.ok && typeof main.latencyMs === "number" && main.latencyMs > m.maxLatencyMs) {
    degraded = true;
    reasons.push(`slow: ${main.latencyMs} ms (limit ${m.maxLatencyMs} ms)`);
  }

  let ssl: CdoCheckResult["ssl"];
  const u = new URL(m.url);
  if (u.protocol === "https:") {
    const lookup = deps.sslInfo ?? defaultSslInfo;
    const tlsTimeout = Math.max(5000, Math.min(m.timeoutMs, 15_000));
    const tlsOnce = () =>
      withTimeout(lookup(u.hostname, Number(u.port || 443), tlsTimeout), tlsTimeout + 5000, () => ({
        error: `TLS check gave no answer within ${tlsTimeout + 5000} ms`,
      }));
    let info = await tlsOnce();
    if (info.error && !info.validTo) info = await tlsOnce();
    const daysLeft =
      typeof info.validTo === "number" ? Math.floor((info.validTo - now) / 86_400_000) : undefined;
    ssl = {
      ...(info.validTo ? { validTo: info.validTo } : {}),
      ...(daysLeft !== undefined ? { daysLeft } : {}),
      ...(info.issuer ? { issuer: info.issuer } : {}),
      ...(info.error ? { error: info.error } : {}),
    };
    if (daysLeft !== undefined && daysLeft < 0) {
      reasons.push(`TLS certificate EXPIRED ${-daysLeft} day(s) ago`);
    } else if (daysLeft !== undefined && daysLeft <= m.sslWarnDays) {
      degraded = true;
      reasons.push(`TLS certificate expires in ${daysLeft} day(s)`);
    } else if (info.error && main.ok) {
      degraded = true;
      reasons.push(`TLS: ${info.error}`);
    }
  }

  let deploy: CdoCheckResult["deploy"];
  if (m.netlifySiteId) {
    deploy = await withTimeout(
      netlifyPublishedDeploy(m.netlifySiteId, {
        fetch: deps.fetch,
        token: (deps.netlifyToken ?? resolveNetlifyToken)(),
        timeoutMs: Math.max(m.timeoutMs, 20_000),
      }),
      Math.max(m.timeoutMs, 20_000) + 10_000,
      () => ({ error: "Netlify API gave no answer (hard limit)" }),
    );
    if (deploy.state && deploy.state !== "ready") {
      degraded = true;
      reasons.push(`published deploy ${deploy.id} is ${deploy.state}`);
    }
  }

  const reachable = main.ok && pages.every((p) => p.ok);
  const sslExpired = typeof ssl?.daysLeft === "number" && ssl.daysLeft < 0;
  const ok = reachable && !sslExpired;
  const errorRatePct = rollingErrorRatePct(m.history, ok, now);
  if (ok && errorRatePct > m.maxErrorRatePct && m.history.length >= 3) {
    degraded = true;
    reasons.push(`error rate ${errorRatePct}% over the last hour (limit ${m.maxErrorRatePct}%)`);
  }
  const state: CdoCheckResult["state"] = !ok ? "down" : degraded ? "degraded" : "up";
  return {
    at: now,
    ok,
    state,
    main,
    pages,
    ...(ssl ? { ssl } : {}),
    ...(deploy ? { deploy } : {}),
    errorRatePct,
    reasons,
  };
}
