/**
 * UI model for the "Tailscale dashboard link" card (<ib-tailscale-dashboard-link>).
 * Mirrors the result of the single gateway RPC `network.tailscale.dashboardLink`
 * (src/infra/tailscale-dashboard-link.ts) — every surface (Setup › Remote
 * access, Settings › Access, desktop app, mobile web) reads that one RPC.
 *
 * `?dashLinkDemo=<state>` renders a fixture with no RPC calls (visual checks only).
 */

export type DashboardLinkState =
  | "cloud"
  | "not-installed"
  | "not-running"
  | "logged-out"
  | "needs-approval"
  | "no-magicdns"
  | "no-link"
  | "http-only"
  | "ready";

export type DashboardLinkCheck = {
  id: "installed" | "running" | "signed-in" | "connected" | "magicdns" | "https";
  label: string;
  ok: boolean | null;
};

export type DashboardLink = {
  applicable: boolean;
  state: DashboardLinkState;
  url: string | null;
  scheme: "https" | "http" | null;
  via: "serve" | "magicdns" | "tailnet-ip" | null;
  magicDnsUrl: string | null;
  ipUrl: string | null;
  dnsName: string | null;
  tailnetIp: string | null;
  gatewayPort: number;
  listensOnTailnet: boolean;
  checks: DashboardLinkCheck[];
  access: { mode: "token" | "password" | "tailscale-identity" | "none"; canShareAccess: boolean; note: string };
  accessUrl?: string;
  nextStep: string;
  action: "login" | "create-https" | null;
  message: string;
  help: string[];
  warnings: string[];
};

export const DASHBOARD_LINK_RPC = "network.tailscale.dashboardLink";

/** Short status pill for the card header. */
export function statusPill(l: DashboardLink | null): { tone: "ok" | "warn" | "off"; text: string } {
  if (!l) return { tone: "off", text: "Checking…" };
  switch (l.state) {
    case "ready":
      return { tone: "ok", text: l.scheme === "https" ? "HTTPS link on" : "Link on" };
    case "http-only":
      return { tone: "warn", text: "http only" };
    case "cloud":
      return { tone: "ok", text: "Cloud" };
    case "not-installed":
      return { tone: "off", text: "Not installed" };
    case "not-running":
      return { tone: "off", text: "Not running" };
    case "logged-out":
      return { tone: "warn", text: "Signed out" };
    case "needs-approval":
      return { tone: "warn", text: "Needs approval" };
    case "no-magicdns":
      return { tone: "warn", text: "MagicDNS off" };
    case "no-link":
      return { tone: "warn", text: "No link yet" };
  }
}

/** Copy text; falls back to a hidden textarea when the async clipboard is
 * unavailable (plain-http tailnet origins are not a secure context). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall back below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

// ── demo fixtures (?dashLinkDemo=<state>) ────────────────────────────────

const DNS = "your-pc.your-tailnet.ts.net"; // example host: the cloud bundle guard allows your-*

function checks(upTo: number, https: boolean | null): DashboardLinkCheck[] {
  const rows: Array<[DashboardLinkCheck["id"], string]> = [
    ["installed", "Tailscale installed"],
    ["running", "Tailscale running"],
    ["signed-in", "Signed in as you@example.com"],
    ["connected", "Connected to your tailnet"],
    ["magicdns", "MagicDNS on"],
    ["https", https ? "HTTPS link on (tailscale serve)" : "HTTPS link (tailscale serve)"],
  ];
  return rows.map(([id, label], i) => ({
    id,
    label,
    ok: id === "https" ? https : i < upTo ? true : i === upTo ? false : null,
  }));
}

export function demoDashboardLink(state: string): DashboardLink | null {
  // Demo fixtures are for local design review only: the Cloud build drops them
  // (statically false there), so the example tailnet host/IP never ships in the
  // hosted bundle (scripts/cloud-bundle-guard.mjs).
  if (import.meta.env.VITE_INFINIBOT_CLOUD === "1") return null;
  const base: DashboardLink = {
    applicable: true,
    state: "ready",
    url: null,
    scheme: null,
    via: null,
    magicDnsUrl: null,
    ipUrl: null,
    dnsName: DNS,
    tailnetIp: "100.x.y.z",
    gatewayPort: 18789,
    listensOnTailnet: false,
    checks: checks(6, true),
    access: {
      mode: "token",
      canShareAccess: true,
      note: 'The plain link asks for your access token. "Copy link with access" includes it, so only send that link to your own devices.',
    },
    nextStep: "ready",
    action: null,
    message: "Any device signed in to your tailnet can open this link.",
    help: [],
    warnings: [],
  };
  switch (state) {
    case "ready":
      return { ...base, url: `https://${DNS}/dashboard`, magicDnsUrl: `https://${DNS}/dashboard`, scheme: "https", via: "serve" };
    case "http-only":
      return {
        ...base,
        state: "http-only",
        url: `http://${DNS}:18789/dashboard`,
        magicDnsUrl: `http://${DNS}:18789/dashboard`,
        ipUrl: "http://100.x.y.z:18789/dashboard",
        scheme: "http",
        via: "magicdns",
        listensOnTailnet: true,
        checks: checks(6, false),
        action: "create-https",
        message: "Reachable on your tailnet over plain http.",
        help: [
          "This plain http link works on your tailnet. Browsers treat it as insecure, so sign-in may be refused.",
          "Click Turn on HTTPS link for a secure https://…ts.net link (recommended).",
        ],
        warnings: ["Over plain http the dashboard refuses token sign-in from other devices. Turn on the HTTPS link (recommended)."],
      };
    case "no-link":
      return {
        ...base,
        state: "no-link",
        checks: checks(6, false),
        action: "create-https",
        nextStep: "create",
        message: "Tailscale is connected, but this gateway only listens on this computer. Turn on the HTTPS link to reach it from your other devices.",
        help: [
          "Click Turn on HTTPS link. InfiniBot runs `tailscale serve` for this gateway only and never changes your other Tailscale links.",
          "If HTTPS Certificates are off, turn them on in the Tailscale admin console › DNS first.",
        ],
      };
    case "logged-out":
      return {
        ...base,
        state: "logged-out",
        dnsName: null,
        checks: checks(2, null),
        action: "login",
        nextStep: "login",
        message: "Sign in to Tailscale to continue.",
        help: [
          "Click Sign in to Tailscale. A browser tab opens to finish signing in.",
          "Use the same Tailscale account on every device that should open the dashboard.",
        ],
      };
    case "not-installed":
      return {
        ...base,
        state: "not-installed",
        dnsName: null,
        tailnetIp: null,
        checks: checks(0, null),
        nextStep: "install",
        message: "Tailscale isn't installed on this computer yet.",
        help: [
          "Install Tailscale on this computer (free for personal use).",
          "Sign in with the same account on your phone or other computers.",
          "Come back here: the link appears automatically.",
        ],
      };
    case "cloud":
      return { ...base, applicable: false, state: "cloud", checks: [], nextStep: "none", message: "Your InfiniBot Cloud workspace already has a web link that works on every device.", help: [] };
    default:
      return null;
  }
}

export function dashLinkDemoState(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("dashLinkDemo");
  } catch {
    return null;
  }
}
