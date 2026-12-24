/**
 * Receive-side reachability for Backup & Transfer pairing codes (gateway).
 *
 * `transfer.pair.create` (UI) and `infinibot transfer receive` (CLI → RPC)
 * both call resolvePairingAddresses(): it opens the dedicated inbox listener
 * (src/transfer/inbox-listener.ts) on this machine's Tailscale / LAN
 * addresses and returns the ordered address list for the code. Loopback never
 * goes into the main list (src/transfer/reachability.ts).
 */
import { spawn } from "node:child_process";
import os from "node:os";

import { InboxListenerManager, type EnsureResult } from "../transfer/inbox-listener.js";
import {
  buildPairingCandidates,
  type Candidate,
  type PairingCandidates,
} from "../transfer/reachability.js";
import type { RelayInfo } from "../transfer/relay.js";
import { requestRestartAfterImport, transferStateDir } from "./server-methods/transfer.js";

let manager: InboxListenerManager | null = null;
let managerDir = "";

export function getInboxListenerManager(): InboxListenerManager {
  const dir = transferStateDir();
  if (!manager || managerDir !== dir) {
    void manager?.close();
    managerDir = dir;
    manager = new InboxListenerManager({
      stateDir: dir,
      ctx: {
        stateDir: dir,
        homeDir: os.homedir(),
        onImported: (report) => requestRestartAfterImport(report),
        log: (m) => console.warn(`[transfer] ${m}`),
      },
      log: (m) => console.warn(`[transfer] ${m}`),
      onClosed: () =>
        import("./transfer-connect.js").then((m) => m.stopTailscaleServe()).catch(() => undefined),
    });
  }
  return manager;
}

export function isCloudTenant(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.FLEET_TENANT_ID || env.FLEET_PUBLIC_URL?.trim());
}

export const FIREWALL_RULE_NAME = "InfiniBot transfer inbox";

export function windowsFirewallCommand(port: number): string {
  return `New-NetFirewallRule -DisplayName "${FIREWALL_RULE_NAME}" -Direction Inbound -Protocol TCP -LocalPort ${port} -RemoteAddress 100.64.0.0/10,fd7a:115c:a1e0::/48,LocalSubnet -Action Allow -Profile Any`;
}

export type PairingAddresses = PairingCandidates & {
  listener: Pick<EnsureResult, "port" | "hosts" | "failed" | "disabled"> | null;
  tailscale: EnsureResult["tailscale"] | null;
  firewall: { platform: NodeJS.Platform; command: string | null; note: string } | null;
  /** https://<pc>.ts.net:<port> through tailscaled (bypasses Windows Firewall). */
  serve?: { status: string; url: string | null; detail: string } | null;
  /** Encrypted relay mailbox for this code (last resort). */
  relay?: RelayInfo | null;
};

async function servedHttpsOrigin(timeoutMs = 4000): Promise<{
  served: string | null;
  gatewayTailnet: string[];
}> {
  try {
    const { readLiveDashboardLink } = await import("../infra/tailscale-dashboard-link-live.js");
    const res = await Promise.race([
      readLiveDashboardLink(),
      new Promise<null>((r) => setTimeout(() => r(null), timeoutMs).unref?.()),
    ]);
    const link = res?.link;
    if (!link) return { served: null, gatewayTailnet: [] };
    const o = (u: string | null) => (u ? new URL(u).origin : null);
    if (link.via === "serve") return { served: o(link.url), gatewayTailnet: [] };
    // The gateway itself listens on the tailnet: its own port works too.
    return {
      served: null,
      gatewayTailnet: [o(link.ipUrl), o(link.magicDnsUrl)].filter((x): x is string => Boolean(x)),
    };
  } catch {
    return { served: null, gatewayTailnet: [] };
  }
}

export async function resolvePairingAddresses(params: {
  browserOrigins?: string[];
  manual?: string[];
  lan?: boolean;
  port?: number;
  gatewayPort: number;
  env?: NodeJS.ProcessEnv;
  /** false = no relay mailbox / no tailscale serve / no automatic firewall repair. */
  relay?: boolean;
  serve?: boolean;
  autoFirewall?: boolean;
}): Promise<PairingAddresses> {
  const env = params.env ?? process.env;
  if (isCloudTenant(env)) {
    const c = buildPairingCandidates({
      fleetPublicUrl: env.FLEET_PUBLIC_URL,
      manual: params.manual,
      browserOrigins: params.browserOrigins,
      gatewayPort: params.gatewayPort,
    });
    return { ...c, listener: null, tailscale: null, firewall: null };
  }
  const connect = await import("./transfer-connect.js");
  const [ensured, link, relay] = await Promise.all([
    getInboxListenerManager().ensure({ lan: params.lan, port: params.port }),
    servedHttpsOrigin(),
    params.relay === false ? Promise.resolve(null) : connect.newRelayInfo(),
  ]);
  // Fallback 2: a secure Tailscale link through tailscaled (Windows Firewall never sees it).
  const loop = getInboxListenerManager().loopbackBase();
  const serve =
    params.serve === false || !loop || !ensured.tailscale.dnsName
      ? null
      : await Promise.race([
          connect.ensureTailscaleServe({
            localPort: Number(new URL(loop).port),
            dnsName: ensured.tailscale.dnsName,
          }),
          new Promise<null>((r) => setTimeout(() => r(null), 15_000).unref?.()),
        ]).catch(() => null);
  // Fallback 1 (Windows): open / repair the firewall for the inbox port — one
  // UAC prompt, in the background (the code works meanwhile via serve / relay).
  if (process.platform === "win32" && ensured.port && params.autoFirewall !== false)
    void connect.ensureWindowsFirewall(ensured.port).catch(() => undefined);
  const c = buildPairingCandidates({
    manual: [...(params.manual ?? []), ...link.gatewayTailnet],
    servedHttpsUrl: link.served,
    tailscale: ensured.port ? ensured.tailscale : null,
    lan: ensured.port ? ensured.lan.filter((ip) => ensured.hosts.includes(ip)) : [],
    inboxPort: ensured.port,
    browserOrigins: params.browserOrigins,
    gatewayPort: params.gatewayPort,
  });
  // The gateway's own tailnet addresses were passed as "manual" only to reuse
  // the URL normalisation — label them properly.
  for (const x of c.remote)
    if (link.gatewayTailnet.includes(x.url)) {
      x.kind = "tailscale-ip";
      x.label = "Tailscale (gateway port)";
    }
  if (serve?.url && !c.remote.some((x) => x.url === serve.url))
    c.remote.push({ url: serve.url, kind: "tailscale-https", label: "Tailscale secure link" });
  // Only addresses actually bound by the listener are listed.
  const tsBound = ensured.tailscale.ipv4 && ensured.hosts.includes(ensured.tailscale.ipv4);
  if ((ensured.tailscale.ipv4 || ensured.tailscale.ipv6) && ensured.port && !tsBound)
    c.warnings.push(
      `Couldn't open the transfer port on the Tailscale address (${ensured.failed.map((f) => `${f.host}: ${f.error}`).join(", ")}).`,
    );
  if (ensured.disabled)
    c.warnings.push(`The transfer inbox listener is off (${ensured.disabled}).`);
  const firewall =
    ensured.port && process.platform === "win32"
      ? {
          platform: process.platform,
          command: windowsFirewallCommand(ensured.port),
          note: `If the sender can't connect, Windows Firewall is probably blocking port ${ensured.port}. Click "Allow through firewall" (Windows asks for permission once), or run the command in an admin PowerShell.`,
        }
      : ensured.port
        ? {
            platform: process.platform,
            command: null,
            note: `The sender connects to port ${ensured.port} on this computer. If a firewall is on, allow incoming TCP ${ensured.port} from your tailnet (100.64.0.0/10).`,
          }
        : null;
  return {
    ...c,
    listener: ensured.port
      ? {
          port: ensured.port,
          hosts: ensured.hosts,
          failed: ensured.failed,
          disabled: ensured.disabled,
        }
      : { port: null, hosts: [], failed: ensured.failed, disabled: ensured.disabled },
    tailscale: ensured.tailscale,
    firewall,
    serve,
    relay,
  };
}

/** Windows: add the inbound rule through an elevation (UAC) prompt. */
export function allowThroughWindowsFirewall(port: number): { started: boolean; message: string } {
  if (process.platform !== "win32") return { started: false, message: "only needed on Windows" };
  const inner = `Remove-NetFirewallRule -DisplayName "${FIREWALL_RULE_NAME}" -ErrorAction SilentlyContinue; ${windowsFirewallCommand(port)}`;
  const arg = `-NoProfile -WindowStyle Hidden -Command ${inner.replace(/"/g, '\\"')}`;
  try {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList '${arg.replace(/'/g, "''")}'`,
      ],
      { windowsHide: true, detached: true, stdio: "ignore" },
    );
    child.unref();
    return { started: true, message: "Windows will ask for permission — click Yes." };
  } catch (err) {
    return { started: false, message: String(err) };
  }
}

export type { Candidate };
