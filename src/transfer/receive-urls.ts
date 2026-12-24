/**
 * Which addresses go into a receive pairing code (`infinibot transfer receive`).
 *
 * Same source as the Backup & Transfer page (ui/src/ui/views/backup-transfer.ts
 * createCode → network.tailscale.dashboardLink): the Tailscale MagicDNS link
 * (https://<host>.ts.net when `tailscale serve` fronts this gateway, else
 * http://<host>.ts.net:<port> when the gateway listens on the tailnet) and the
 * http://100.x.y.z:<port> tailnet IP, plus FLEET_PUBLIC_URL on a cloud tenant.
 * The sender probes them in order (direct.ts pickUrl) and uses the first that
 * answers for this pairing, so the reachable-from-anywhere ones come first and
 * localhost (same machine only) comes last.
 *
 * Explicit --url values override the automatic list.
 */
import type { DashboardLink } from "../infra/tailscale-dashboard-link.js";

export type ReceiveUrlInput = {
  /** --url values: when given, used as-is (no automatic addresses). */
  explicit?: string[];
  /** FLEET_PUBLIC_URL (cloud tenant's public https origin). */
  fleetPublicUrl?: string;
  /** Live Tailscale link for this gateway (null: no Tailscale / unreadable). */
  tailscale?: Pick<DashboardLink, "magicDnsUrl" | "ipUrl" | "url"> | null;
  /** This gateway's port (for the localhost fallback). */
  port: number;
};

export type ReceiveUrls = {
  urls: string[];
  /** Which of `urls` came from Tailscale. */
  tailscale: string[];
  /** Only a localhost address could be offered. */
  localOnly: boolean;
};

function origin(u: string | null | undefined): string | null {
  if (!u) return null;
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
}

export function buildReceiveUrls(input: ReceiveUrlInput): ReceiveUrls {
  const out: string[] = [];
  const add = (u: string | null | undefined) => {
    const o = origin(u);
    if (o && !out.includes(o)) out.push(o);
  };
  add(input.fleetPublicUrl);
  if (input.explicit?.length) {
    for (const u of input.explicit) {
      if (!origin(u)) throw new Error(`bad --url "${u}" (use e.g. https://box.tail123.ts.net)`);
      add(u);
    }
    return { urls: out, tailscale: [], localOnly: false };
  }
  const ts: string[] = [];
  for (const u of [input.tailscale?.magicDnsUrl, input.tailscale?.ipUrl, input.tailscale?.url]) {
    const o = origin(u);
    if (o && !out.includes(o)) {
      out.push(o);
      ts.push(o);
    }
  }
  const localOnly = out.length === 0;
  add(`http://127.0.0.1:${input.port}`);
  return { urls: out, tailscale: ts, localOnly };
}
