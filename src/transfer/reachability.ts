/**
 * Where can ANOTHER machine reach this instance's transfer inbox?
 *
 * Root cause of the 11-15 desktop bug: the pairing code was built from
 * `network.tailscale.dashboardLink`, which only returns a URL when the
 * `tailscale` CLI is on PATH AND the gateway listens on the tailnet. The
 * desktop gateway binds loopback, so the code carried only
 * http://127.0.0.1:18789 — and the sender, running its own InfiniBot on that
 * very port, reached ITSELF ("unknown or revoked transfer code").
 *
 * This module:
 *   - finds this machine's Tailscale addresses from the network interfaces
 *     (100.64.0.0/10 + fd7a:115c:a1e0::/48), no CLI needed;
 *   - reads the MagicDNS name from the Tailscale LocalAPI (unix socket /
 *     Windows named pipe) or the CLI at its default install paths;
 *   - lists private LAN addresses as an extra fallback;
 *   - builds the ordered candidate list for a pairing code: loopback is NEVER
 *     in the main list, only in the "same machine only" list.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";

export type CandidateKind =
  | "fleet"
  | "manual"
  | "tailscale-https"
  | "tailscale-ip"
  | "tailscale-dns"
  | "tailscale-ip6"
  | "lan"
  | "browser"
  | "local";

export type Candidate = { url: string; kind: CandidateKind; label: string };

export type TailscaleAddrs = {
  ipv4: string | null;
  ipv6: string | null;
  iface: string | null;
  /** MagicDNS name, e.g. box.tail123.ts.net (no trailing dot). */
  dnsName: string | null;
  /** How the name/addresses were found. */
  source: string[];
};

type Ifaces = ReturnType<typeof os.networkInterfaces>;

/** 100.64.0.0/10 (Tailscale's CGNAT range). */
export function isTailscaleIPv4(ip: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 100 && b >= 64 && b <= 127;
}

/** fd7a:115c:a1e0::/48 (Tailscale ULA range). */
export function isTailscaleIPv6(ip: string): boolean {
  return /^fd7a:115c:a1e0:/i.test(ip.split("%")[0] ?? "");
}

export function isLoopbackHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "::1" ||
    h === "0.0.0.0" ||
    h.startsWith("127.") ||
    h === "::ffff:127.0.0.1"
  );
}

export function isLoopbackUrl(u: string): boolean {
  try {
    return isLoopbackHost(new URL(u).hostname);
  } catch {
    return false;
  }
}

/** RFC1918 private IPv4 (LAN). */
export function isPrivateLanIPv4(ip: string): boolean {
  return ip.startsWith("10.") || ip.startsWith("192.168.") || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

const TS_IFACE = /tailscale|^utun|^ts\d/i;
/** Container/VM bridges are not the user's LAN. */
const VIRTUAL_IFACE = /^(docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|cali|lxc|lxd|podman|zt)/i;

/** Tailscale addresses from the OS network interfaces (no CLI). */
export function detectTailscaleFromInterfaces(ifaces: Ifaces = os.networkInterfaces()): {
  ipv4: string | null;
  ipv6: string | null;
  iface: string | null;
} {
  let best: { ipv4: string | null; ipv6: string | null; iface: string | null; score: number } = {
    ipv4: null,
    ipv6: null,
    iface: null,
    score: -1,
  };
  for (const [name, list] of Object.entries(ifaces)) {
    let v4: string | null = null;
    let v6: string | null = null;
    for (const a of list ?? []) {
      if (a.internal) continue;
      const fam = String(a.family);
      if ((fam === "IPv4" || fam === "4") && isTailscaleIPv4(a.address)) v4 ??= a.address;
      if ((fam === "IPv6" || fam === "6") && isTailscaleIPv6(a.address)) v6 ??= a.address;
    }
    if (!v4 && !v6) continue;
    // An fd7a:115c:a1e0:: address or a "tailscale"/utun name is conclusive; a
    // bare 100.64/10 address alone may be a carrier NAT — keep it, rank lower.
    const score = (TS_IFACE.test(name) ? 2 : 0) + (v6 ? 2 : 0) + (v4 ? 1 : 0);
    if (score > best.score) best = { ipv4: v4, ipv6: v6, iface: name, score };
  }
  return { ipv4: best.ipv4, ipv6: best.ipv6, iface: best.iface };
}

/** Private LAN IPv4 addresses (skips Tailscale, loopback and container bridges). */
export function detectLanAddresses(ifaces: Ifaces = os.networkInterfaces()): string[] {
  const out: string[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (TS_IFACE.test(name) || VIRTUAL_IFACE.test(name)) continue;
    for (const a of list ?? []) {
      const fam = String(a.family);
      if (a.internal || !(fam === "IPv4" || fam === "4")) continue;
      if (isPrivateLanIPv4(a.address) && !out.includes(a.address)) out.push(a.address);
    }
  }
  return out;
}

/** Where tailscaled's LocalAPI listens on this OS. */
export function tailscaleLocalApiSockets(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "win32") return ["\\\\.\\pipe\\ProtectedPrefix\\LocalService\\tailscale-ipn"];
  if (platform === "darwin")
    return ["/var/run/tailscaled.socket", "/var/run/tailscale/tailscaled.sock"];
  return ["/var/run/tailscale/tailscaled.sock", "/run/tailscale/tailscaled.sock"];
}

/** Default install paths of the tailscale CLI (when it is not on PATH). */
export function tailscaleCliCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform === "win32") {
    const pf = env.ProgramFiles || env.PROGRAMFILES || "C:\\Program Files";
    const pf86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const local = env.LOCALAPPDATA ? `${env.LOCALAPPDATA}\\Tailscale\\tailscale.exe` : null;
    return [
      `${pf}\\Tailscale\\tailscale.exe`,
      "C:\\Program Files\\Tailscale\\tailscale.exe",
      `${pf86}\\Tailscale\\tailscale.exe`,
      ...(local ? [local] : []),
      "tailscale.exe",
    ].filter((v, i, a) => a.indexOf(v) === i);
  }
  if (platform === "darwin")
    return [
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
      "/usr/local/bin/tailscale",
      "/opt/homebrew/bin/tailscale",
      "tailscale",
    ];
  return ["tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale", "/usr/sbin/tailscale"];
}

type StatusJson = {
  BackendState?: string;
  Self?: { DNSName?: string; TailscaleIPs?: string[]; Online?: boolean };
};

function parseStatus(j: StatusJson | null): {
  dnsName: string | null;
  ipv4: string | null;
  ipv6: string | null;
} {
  const dns = j?.Self?.DNSName?.replace(/\.$/, "") || null;
  const ips = j?.Self?.TailscaleIPs ?? [];
  return {
    dnsName: dns,
    ipv4: ips.find((x) => isTailscaleIPv4(x)) ?? null,
    ipv6: ips.find((x) => isTailscaleIPv6(x)) ?? null,
  };
}

/** GET /localapi/v0/status over the unix socket / named pipe. */
export function readLocalApiStatus(
  socketPath: string,
  timeoutMs = 1500,
  request: typeof http.request = http.request,
): Promise<StatusJson | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: StatusJson | null) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    try {
      const req = request(
        {
          socketPath,
          path: "/localapi/v0/status?peers=false",
          method: "GET",
          headers: { Host: "local-tailscaled.sock" },
          timeout: timeoutMs,
        },
        (res) => {
          const parts: Buffer[] = [];
          res.on("data", (c: Buffer) => parts.push(c));
          res.on("end", () => {
            if ((res.statusCode ?? 500) >= 300) return finish(null);
            try {
              finish(JSON.parse(Buffer.concat(parts).toString("utf8")) as StatusJson);
            } catch {
              finish(null);
            }
          });
          res.on("error", () => finish(null));
        },
      );
      req.on("timeout", () => {
        req.destroy();
        finish(null);
      });
      req.on("error", () => finish(null));
      req.end();
    } catch {
      finish(null);
    }
  });
}

function runCliStatus(bin: string, timeoutMs = 3000): Promise<StatusJson | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        bin,
        ["status", "--json", "--peers=false"],
        { timeout: timeoutMs, maxBuffer: 400_000, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout) return resolve(null);
          try {
            const s = String(stdout);
            resolve(JSON.parse(s.slice(s.indexOf("{"))) as StatusJson);
          } catch {
            resolve(null);
          }
        },
      );
    } catch {
      resolve(null);
    }
  });
}

export type DetectDeps = {
  interfaces?: () => Ifaces;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  localApi?: (socket: string) => Promise<StatusJson | null>;
  cli?: (bin: string) => Promise<StatusJson | null>;
  exists?: (p: string) => boolean;
};

/** Best-effort Tailscale self info: interfaces → LocalAPI → CLI at default paths. */
export async function detectTailscale(deps: DetectDeps = {}): Promise<TailscaleAddrs> {
  const platform = deps.platform ?? process.platform;
  const exists =
    deps.exists ??
    ((p: string) => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    });
  const fromIf = detectTailscaleFromInterfaces((deps.interfaces ?? os.networkInterfaces)());
  const out: TailscaleAddrs = { ...fromIf, dnsName: null, source: [] };
  if (fromIf.ipv4 || fromIf.ipv6) out.source.push(`interface ${fromIf.iface}`);
  const merge = (j: StatusJson | null, src: string) => {
    if (!j) return false;
    const p = parseStatus(j);
    if (!p.dnsName && !p.ipv4 && !p.ipv6) return false;
    out.dnsName ??= p.dnsName;
    out.ipv4 ??= p.ipv4;
    out.ipv6 ??= p.ipv6;
    out.source.push(src);
    return true;
  };
  const localApi = deps.localApi ?? ((s: string) => readLocalApiStatus(s));
  for (const s of tailscaleLocalApiSockets(platform)) {
    // Named pipes can't be stat'ed reliably; try them directly.
    if (platform !== "win32" && !exists(s)) continue;
    if (merge(await localApi(s), `localapi ${s}`)) break;
  }
  if (!out.dnsName) {
    const cli = deps.cli ?? ((b: string) => runCliStatus(b));
    for (const bin of tailscaleCliCandidates(platform, deps.env ?? process.env)) {
      const abs = bin.includes("/") || bin.includes("\\");
      if (abs && !exists(bin)) continue;
      if (merge(await cli(bin), `cli ${bin}`)) break;
    }
  }
  return out;
}

function hostUrl(scheme: "http" | "https", host: string, port: number): string {
  const h = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const def = scheme === "https" ? 443 : 80;
  return `${scheme}://${h}${port === def ? "" : `:${port}`}`;
}

function origin(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    const x = new URL(/^https?:\/\//i.test(u) ? u : `http://${u}`);
    if (!/^https?:$/.test(x.protocol)) return null;
    return x.origin;
  } catch {
    return null;
  }
}

/** Normalise a user-typed address ("100.1.2.3:18799", "box.ts.net") to an origin. */
export function normalizeManualUrl(u: string, defaultPort: number): string | null {
  const t = u.trim();
  if (!t) return null;
  const hasScheme = /^https?:\/\//i.test(t);
  const o = origin(t);
  if (!o) return null;
  if (hasScheme) return o;
  const x = new URL(`http://${t}`);
  return x.port ? o : hostUrl("http", x.hostname.replace(/^\[|\]$/g, ""), defaultPort);
}

export type BuildCandidatesInput = {
  fleetPublicUrl?: string | null;
  manual?: string[];
  /** `tailscale serve` HTTPS origin that fronts this gateway (if any). */
  servedHttpsUrl?: string | null;
  tailscale?: Pick<TailscaleAddrs, "ipv4" | "ipv6" | "dnsName"> | null;
  lan?: string[];
  /** Port the remote-reachable inbox listens on (dedicated listener or the gateway when it binds non-loopback). */
  inboxPort?: number | null;
  /** Browser origins the UI was opened on (kept only when not loopback). */
  browserOrigins?: string[];
  gatewayPort: number;
};

export type PairingCandidates = {
  /** For other machines, in probe priority order. Never loopback. */
  remote: Candidate[];
  /** Same machine only (last resort). */
  local: Candidate[];
  warnings: string[];
};

export function buildPairingCandidates(i: BuildCandidatesInput): PairingCandidates {
  const remote: Candidate[] = [];
  const local: Candidate[] = [];
  const seen = new Set<string>();
  const add = (u: string | null | undefined, kind: CandidateKind, label: string) => {
    const o = origin(u);
    if (!o || seen.has(o)) return;
    seen.add(o);
    if (isLoopbackUrl(o)) local.push({ url: o, kind: "local", label: "this computer only" });
    else remote.push({ url: o, kind, label });
  };
  add(i.fleetPublicUrl, "fleet", "cloud workspace");
  for (const m of i.manual ?? [])
    add(normalizeManualUrl(m, i.inboxPort ?? i.gatewayPort), "manual", "added by you");
  add(i.servedHttpsUrl, "tailscale-https", "Tailscale HTTPS");
  const ts = i.tailscale;
  if (i.inboxPort && ts?.ipv4)
    add(hostUrl("http", ts.ipv4, i.inboxPort), "tailscale-ip", "Tailscale IP");
  if (i.inboxPort && ts?.dnsName)
    add(hostUrl("http", ts.dnsName, i.inboxPort), "tailscale-dns", "Tailscale name");
  if (i.inboxPort && ts?.ipv6)
    add(hostUrl("http", ts.ipv6, i.inboxPort), "tailscale-ip6", "Tailscale IPv6");
  if (i.inboxPort)
    for (const ip of i.lan ?? []) add(hostUrl("http", ip, i.inboxPort), "lan", "local network");
  for (const b of i.browserOrigins ?? []) add(b, "browser", "this page's address");
  add(`http://127.0.0.1:${i.gatewayPort}`, "local", "this computer only");
  const warnings: string[] = [];
  if (!remote.length)
    warnings.push(
      "No address another computer can reach was found (no Tailscale, no local network). Start Tailscale on this computer or add an address.",
    );
  else if (
    !remote.some((c) => c.kind.startsWith("tailscale") || c.kind === "fleet" || c.kind === "manual")
  )
    warnings.push(
      "Tailscale isn't running on this computer, so only local-network addresses are in the code (both computers must be on the same network).",
    );
  return { remote, local, warnings };
}
