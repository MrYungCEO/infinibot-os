/**
 * Dedicated transfer-inbox listener.
 *
 * The desktop gateway binds loopback only, so http://<tailscale-ip>:18789 is
 * unreachable from another machine even when the address is known. While a
 * receive pairing is active we open a SECOND tiny HTTP server, bound to this
 * machine's Tailscale IP (and private LAN IPs), that serves ONLY
 * /transfer-inbox/* (pairing-token authenticated, same handler as the gateway
 * route). Everything else is a 404. It closes on its own once no pairing is
 * waiting / receiving / importing any more.
 *
 * Port: INFINIBOT_TRANSFER_INBOX_PORT (default 18799); if busy the next free
 * one is used and remembered in transfer/inbox-listener.json so a restart
 * re-binds the port that is already printed in a code.
 * INFINIBOT_TRANSFER_INBOX_LAN=0 keeps it Tailscale-only;
 * INFINIBOT_TRANSFER_INBOX_LISTENER=0 disables it.
 */
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

import {
  handleTransferInbox,
  INBOX_PREFIX,
  loadPairings,
  type InboxContext,
  type Pairing,
} from "./direct.js";
import { detectLanAddresses, detectTailscale, type TailscaleAddrs } from "./reachability.js";

export const DEFAULT_INBOX_PORT = 18799;

export type ListenerHandle = {
  port: number;
  hosts: string[];
  failed: { host: string; error: string }[];
  close: () => Promise<void>;
};

function inboxOnly(ctx: InboxContext): http.RequestListener {
  return (req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (!p.startsWith(INBOX_PREFIX)) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({ error: "not found — this port only serves InfiniBot transfer inboxes" }),
      );
      return;
    }
    handleTransferInbox(req, res, ctx).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: String(err) }));
      } else res.destroy();
    });
  };
}

function listenOne(server: http.Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onErr = (e: Error) => {
      server.off("listening", onOk);
      reject(e);
    };
    const onOk = () => {
      server.off("error", onErr);
      resolve((server.address() as AddressInfo).port);
    };
    server.once("error", onErr);
    server.once("listening", onOk);
    server.listen(port, host);
  });
}

/** Bind one server per host on the SAME port (first host decides the port). */
export async function openInboxListener(params: {
  hosts: string[];
  port?: number;
  /** Try the next ports (then any free one) when the preferred one is busy. */
  autoPick?: boolean;
  ctx: InboxContext;
}): Promise<ListenerHandle | null> {
  const hosts = [...new Set(params.hosts.filter(Boolean))];
  if (!hosts.length) return null;
  const handler = inboxOnly(params.ctx);
  const servers: http.Server[] = [];
  const bound: string[] = [];
  const failed: { host: string; error: string }[] = [];
  let port = params.port ?? DEFAULT_INBOX_PORT;
  const tries =
    params.autoPick === false ? [port] : [...Array.from({ length: 10 }, (_, k) => port + k), 0];
  // The first host that binds decides the port.
  let rest = hosts;
  for (const [idx, host] of hosts.entries()) {
    let ok = false;
    for (const p of tries) {
      const s = http.createServer(handler);
      s.requestTimeout = 0; // 8 MB chunks over slow links
      s.headersTimeout = 30_000;
      try {
        port = await listenOne(s, host, p);
        servers.push(s);
        bound.push(host);
        ok = true;
        break;
      } catch (e) {
        s.close();
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== "EADDRINUSE" && code !== "EACCES") {
          failed.push({ host, error: code ?? String(e) });
          break;
        }
        if (p === tries[tries.length - 1]) failed.push({ host, error: code ?? String(e) });
      }
    }
    if (ok) {
      rest = hosts.slice(idx + 1);
      break;
    }
  }
  if (!servers.length) return null;
  for (const host of rest) {
    const s = http.createServer(handler);
    s.requestTimeout = 0;
    s.headersTimeout = 30_000;
    try {
      await listenOne(s, host, port);
      servers.push(s);
      bound.push(host);
    } catch (e) {
      s.close();
      failed.push({ host, error: (e as NodeJS.ErrnoException).code ?? String(e) });
    }
  }
  return {
    port,
    hosts: bound,
    failed,
    close: () =>
      Promise.all(
        servers.map(
          (s) =>
            new Promise<void>((r) => {
              s.close(() => r());
              s.closeAllConnections?.();
            }),
        ),
      ).then(() => undefined),
  };
}

/** A pairing that still needs its inbox reachable. */
export function isPairingActive(p: Pairing, now = Date.now()): boolean {
  if (p.status === "receiving" || p.status === "importing") return true;
  if (p.status === "waiting") return Date.parse(p.expiresAt) > now;
  return false;
}

/** After the import the sender still polls the report (and the receiver may restart): keep it reachable a while. */
export const REPORT_GRACE_MS = 15 * 60_000;
export function isPairingReachable(p: Pairing, now = Date.now()): boolean {
  if (isPairingActive(p, now)) return true;
  const fin = p.finishedAt ? Date.parse(p.finishedAt) : NaN;
  return (
    ["done", "failed", "received"].includes(p.status) &&
    Number.isFinite(fin) &&
    now - fin < REPORT_GRACE_MS
  );
}

export type EnsureResult = {
  port: number | null;
  hosts: string[];
  failed: { host: string; error: string }[];
  tailscale: TailscaleAddrs;
  lan: string[];
  disabled?: string;
};

type ManagerOpts = {
  stateDir: string;
  ctx: InboxContext;
  env?: NodeJS.ProcessEnv;
  detect?: () => Promise<TailscaleAddrs>;
  lanDetect?: () => string[];
  log?: (m: string) => void;
  /** Idle check interval (default 30 s). */
  watchMs?: number;
  /** After the listener closed (no active code): e.g. switch `tailscale serve` off again. */
  onClosed?: () => void | Promise<void>;
};

export class InboxListenerManager {
  private handle: ListenerHandle | null = null;
  private timer: NodeJS.Timeout | null = null;
  private opening: Promise<EnsureResult> | null = null;
  constructor(private o: ManagerOpts) {}

  private env() {
    return this.o.env ?? process.env;
  }
  private stateFile() {
    return path.join(this.o.stateDir, "transfer", "inbox-listener.json");
  }
  private savedPort(): number | null {
    try {
      const j = JSON.parse(fs.readFileSync(this.stateFile(), "utf8")) as { port?: number };
      return typeof j.port === "number" && j.port > 0 ? j.port : null;
    } catch {
      return null;
    }
  }
  private savePort(port: number) {
    try {
      fs.mkdirSync(path.dirname(this.stateFile()), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.stateFile(), JSON.stringify({ port, at: new Date().toISOString() }), {
        mode: 0o600,
      });
    } catch {
      // best effort
    }
  }
  current(): ListenerHandle | null {
    return this.handle;
  }

  /** http://127.0.0.1:<port> when the listener serves loopback (serve / relay target). */
  loopbackBase(): string | null {
    const h = this.handle;
    return h && h.hosts.includes("127.0.0.1") ? `http://127.0.0.1:${h.port}` : null;
  }

  /** Open (or re-open on changed addresses) the listener. Safe to call often. */
  ensure(opts: { lan?: boolean; port?: number } = {}): Promise<EnsureResult> {
    if (this.opening) return this.opening;
    this.opening = this.ensureInner(opts).finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private async ensureInner(opts: { lan?: boolean; port?: number }): Promise<EnsureResult> {
    const env = this.env();
    const tailscale = await (this.o.detect ?? (() => detectTailscale()))();
    const lanOn = opts.lan ?? env.INFINIBOT_TRANSFER_INBOX_LAN !== "0";
    const lan = lanOn ? (this.o.lanDetect ?? (() => detectLanAddresses()))() : [];
    const base = { tailscale, lan };
    if (env.INFINIBOT_TRANSFER_INBOX_LISTENER === "0")
      return {
        ...base,
        port: null,
        hosts: [],
        failed: [],
        disabled: "INFINIBOT_TRANSFER_INBOX_LISTENER=0",
      };
    // Loopback too: `tailscale serve` and the encrypted relay forward to it.
    const want = [
      ...[tailscale.ipv4, tailscale.ipv6, ...lan].filter((x): x is string => Boolean(x)),
      ...(env.INFINIBOT_TRANSFER_INBOX_LOOPBACK === "0" ? [] : ["127.0.0.1"]),
    ];
    if (!want.length) {
      await this.close();
      return { ...base, port: null, hosts: [], failed: [] };
    }
    const h = this.handle;
    if (h && want.every((x) => h.hosts.includes(x) || h.failed.some((f) => f.host === x))) {
      this.watch();
      return { ...base, port: h.port, hosts: h.hosts, failed: h.failed };
    }
    const prevPort = h?.port;
    await this.close();
    const envPort = Number(env.INFINIBOT_TRANSFER_INBOX_PORT);
    const port =
      opts.port ??
      prevPort ??
      this.savedPort() ??
      (Number.isInteger(envPort) && envPort > 0 ? envPort : DEFAULT_INBOX_PORT);
    this.handle = await openInboxListener({ hosts: want, port, ctx: this.o.ctx });
    if (!this.handle)
      return {
        ...base,
        port: null,
        hosts: [],
        failed: want.map((x) => ({ host: x, error: "bind failed" })),
      };
    this.savePort(this.handle.port);
    this.o.log?.(
      `transfer inbox listener on ${this.handle.hosts.map((x) => (x.includes(":") ? `[${x}]` : x)).join(", ")} port ${this.handle.port}`,
    );
    this.watch();
    return {
      ...base,
      port: this.handle.port,
      hosts: this.handle.hosts,
      failed: this.handle.failed,
    };
  }

  private watch() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.closeIfIdle(), this.o.watchMs ?? 30_000);
    this.timer.unref?.();
  }

  hasActive(): boolean {
    return loadPairings(this.o.stateDir).some((p) => isPairingReachable(p));
  }

  async closeIfIdle(): Promise<boolean> {
    if (this.hasActive()) return false;
    const had = Boolean(this.handle);
    if (had) this.o.log?.(`transfer inbox listener closed (no active pairing)`);
    await this.close();
    if (had) await Promise.resolve(this.o.onClosed?.()).catch(() => undefined);
    return true;
  }

  /** Gateway boot: a code printed before a restart must keep working. */
  async resumeIfActive(): Promise<EnsureResult | null> {
    if (!this.hasActive()) return null;
    return this.ensure();
  }

  async close() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const h = this.handle;
    this.handle = null;
    if (h) await h.close();
  }
}
