/**
 * "Tailscale dashboard link": the URL any device on the user's tailnet can
 * open to reach this gateway's dashboard, plus the live status that decides
 * which URL that is.
 *
 * One source of truth for Setup › Remote access, Settings › Access, the
 * desktop app, mobile web and the assistant (`network.tailscale.dashboardLink`).
 * Built on top of `readRemoteStatus` (src/infra/tailscale-remote.ts) — this
 * module adds no new shell-outs, only the URL policy:
 *
 *   1. `tailscale serve` already proxies "/" to this gateway → the HTTPS
 *      MagicDNS link (https://box.tail123.ts.net[:8443]/dashboard).
 *   2. Otherwise, the gateway listens on a non-loopback address (bind
 *      lan / tailnet / custom) → a direct http:// link over MagicDNS, then
 *      the 100.x tailnet IP as a fallback.
 *   3. Otherwise there is no working link yet; the result says why and which
 *      one-click step (sign in / create the HTTPS link) fixes it.
 *
 * Secrets never appear in `url`, `magicDnsUrl` or `ipUrl`. The gateway token
 * is only put into `accessUrl`, and only when the caller explicitly asks for
 * it (`withAccess: true`, the "Copy link with access" button). It travels in
 * the URL hash (`#token=…`), which browsers never send to a server or proxy;
 * the control UI stores it and scrubs it from the address bar on load
 * (ui/src/ui/auth-hash.ts).
 */
import type { RemoteNextStep, RemoteStatus } from "./tailscale-remote.js";

export type DashboardLinkState =
  | "cloud"
  | "not-installed"
  | "not-running"
  | "logged-out"
  | "needs-approval"
  | "no-magicdns"
  /** Connected, but nothing reaches the gateway from the tailnet yet. */
  | "no-link"
  /** Reachable only over plain http (no serve/HTTPS). */
  | "http-only"
  | "ready";

export type DashboardAccessMode = "token" | "password" | "tailscale-identity" | "none";

export type DashboardLinkInput = {
  /** Hosted cloud gateway: Tailscale links do not apply. */
  cloud: boolean;
  status: Pick<
    RemoteStatus,
    | "installed"
    | "running"
    | "backendState"
    | "loggedIn"
    | "magicDns"
    | "httpsCerts"
    | "dnsName"
    | "gatewayPort"
    | "gatewayMapping"
    | "nextStep"
    | "message"
    | "account"
  > | null;
  /** This machine's 100.x address, when Tailscale has one. */
  tailnetIPv4: string | null;
  /** gateway.bind (default loopback). */
  bind: "auto" | "lan" | "loopback" | "custom" | "tailnet" | undefined;
  customBindHost?: string;
  /** gateway.tls.enabled — the gateway itself serves https. */
  gatewayTls: boolean;
  /** gateway.controlUi.basePath. */
  basePath?: string;
  auth: {
    mode: "token" | "password";
    hasToken: boolean;
    /** Tailscale identity headers are accepted (gateway.auth.allowTailscale). */
    allowTailscale: boolean;
  };
  /** gateway.controlUi.allowInsecureAuth — token auth over plain http. */
  allowInsecureAuth: boolean;
};

export type DashboardLinkCheck = {
  id: "installed" | "running" | "signed-in" | "connected" | "magicdns" | "https";
  label: string;
  ok: boolean | null;
};

export type DashboardLink = {
  applicable: boolean;
  state: DashboardLinkState;
  /** Best clean link to show and share (never contains a secret). */
  url: string | null;
  scheme: "https" | "http" | null;
  via: "serve" | "magicdns" | "tailnet-ip" | null;
  /** MagicDNS link (https when served, else http when the gateway listens on the tailnet). */
  magicDnsUrl: string | null;
  /** 100.x fallback link (http), when the gateway listens on the tailnet. */
  ipUrl: string | null;
  dnsName: string | null;
  tailnetIp: string | null;
  gatewayPort: number;
  /** Gateway listens on an address other devices can reach. */
  listensOnTailnet: boolean;
  checks: DashboardLinkCheck[];
  access: {
    mode: DashboardAccessMode;
    /** A "Copy link with access" link can be produced. */
    canShareAccess: boolean;
    note: string;
  };
  /** Present only when explicitly requested with withAccess. Contains the token. */
  accessUrl?: string;
  /** Which existing remote step fixes it (network.tailscale.remote.*). */
  nextStep: RemoteNextStep | "none";
  /** One-click fix the UI can offer. */
  action: "login" | "create-https" | null;
  message: string;
  /** Plain-English steps for the current state. */
  help: string[];
  warnings: string[];
};

const DASHBOARD_ROUTE = "dashboard";

/** "/infinibot/" → "/infinibot"; "", "/" or undefined → "". */
export function normalizeBasePath(raw?: string): string {
  const t = (raw ?? "").trim().replace(/\/+$/, "");
  if (!t) return "";
  return t.startsWith("/") ? t : `/${t}`;
}

/** scheme://host[:port]/<basePath>/dashboard — default ports are omitted. */
export function buildDashboardUrl(params: {
  scheme: "http" | "https";
  host: string;
  port: number;
  basePath?: string;
}): string {
  const host = params.host.replace(/\.$/, "");
  const hostPart = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const defaultPort = params.scheme === "https" ? 443 : 80;
  const portPart = params.port === defaultPort ? "" : `:${params.port}`;
  return `${params.scheme}://${hostPart}${portPart}${normalizeBasePath(params.basePath)}/${DASHBOARD_ROUTE}`;
}

/** Add the gateway token as a URL hash (never sent to servers or proxies). */
export function withAccessToken(url: string, token: string): string {
  const base = url.split("#")[0]!;
  return `${base}#token=${encodeURIComponent(token)}`;
}

/** Does the gateway listen somewhere other tailnet devices can reach? */
export function listensOnTailnet(
  bind: DashboardLinkInput["bind"],
  customBindHost: string | undefined,
  tailnetIPv4: string | null,
): boolean {
  const mode = bind ?? "loopback";
  if (mode === "lan") return true;
  if (mode === "tailnet") return Boolean(tailnetIPv4);
  if (mode === "custom") {
    const h = customBindHost?.trim() ?? "";
    if (!h || h === "0.0.0.0") return true;
    return Boolean(tailnetIPv4 && h === tailnetIPv4);
  }
  return false; // loopback / auto bind to 127.0.0.1
}

function stateFromStatus(s: NonNullable<DashboardLinkInput["status"]>): DashboardLinkState | null {
  if (!s.installed) return "not-installed";
  if (!s.running) return "not-running";
  if (s.backendState === "NeedsMachineAuth") return "needs-approval";
  if (s.backendState !== "Running") return s.nextStep === "start" ? "not-running" : "logged-out";
  return null;
}

function buildChecks(s: DashboardLinkInput["status"], served: boolean): DashboardLinkCheck[] {
  const running = s?.backendState === "Running";
  const yesNo = (v: boolean | null | undefined) => (v === true ? true : v === false ? false : null);
  return [
    { id: "installed", label: "Tailscale installed", ok: s ? s.installed : null },
    { id: "running", label: "Tailscale running", ok: s ? (s.installed ? s.running : false) : null },
    {
      id: "signed-in",
      label: running && s?.account ? `Signed in as ${s.account}` : "Signed in",
      ok: s ? (s.running ? s.loggedIn && s.backendState !== "NeedsLogin" : false) : null,
    },
    { id: "connected", label: "Connected to your tailnet", ok: s ? running : null },
    { id: "magicdns", label: "MagicDNS on", ok: running ? yesNo(s?.magicDns) : null },
    {
      id: "https",
      label: served ? "HTTPS link on (tailscale serve)" : "HTTPS link (tailscale serve)",
      ok: running ? served : null,
    },
  ];
}

function accessInfo(input: DashboardLinkInput, via: DashboardLink["via"]): DashboardLink["access"] {
  const { auth } = input;
  if (via === "serve" && auth.allowTailscale && auth.mode !== "password") {
    return {
      mode: "tailscale-identity",
      canShareAccess: auth.hasToken,
      note: "Devices signed in to your tailnet are let in by their Tailscale identity.",
    };
  }
  if (auth.mode === "password") {
    return {
      mode: "password",
      canShareAccess: false,
      note: "The page asks for your gateway password the first time. The link never contains it.",
    };
  }
  if (auth.hasToken) {
    return {
      mode: "token",
      canShareAccess: true,
      note: 'The plain link asks for your access token. "Copy link with access" includes it, so only send that link to your own devices.',
    };
  }
  return { mode: "none", canShareAccess: false, note: "This gateway has no access token set." };
}

const HELP: Record<Exclude<DashboardLinkState, "ready">, string[]> = {
  cloud: ["InfiniBot Cloud is already reachable from any device. Tailscale isn't needed."],
  "not-installed": [
    "Install Tailscale on this computer (free for personal use).",
    "Sign in with the same account on your phone or other computers.",
    "Come back here: the link appears automatically.",
  ],
  "not-running": [
    "Open the Tailscale app on this computer (or start the tailscaled service).",
    "Make sure it says Connected.",
  ],
  "logged-out": [
    "Click Sign in to Tailscale. A browser tab opens to finish signing in.",
    "Use the same Tailscale account on every device that should open the dashboard.",
  ],
  "needs-approval": [
    "Open the Tailscale admin console › Machines.",
    "Approve this computer, then come back here.",
  ],
  "no-magicdns": [
    "Open the Tailscale admin console › DNS.",
    "Turn on MagicDNS (and HTTPS Certificates on the same page).",
  ],
  "no-link": [
    "Click Turn on HTTPS link. InfiniBot runs `tailscale serve` for this gateway only and never changes your other Tailscale links.",
    "If HTTPS Certificates are off, turn them on in the Tailscale admin console › DNS first.",
  ],
  "http-only": [
    "This plain http link works on your tailnet. Browsers treat it as insecure, so sign-in may be refused.",
    "Click Turn on HTTPS link for a secure https://…ts.net link (recommended).",
  ],
};

/** Pure: turn status + gateway config into the link card model. */
export function buildDashboardLink(input: DashboardLinkInput): DashboardLink {
  const s = input.status;
  const gatewayPort = s?.gatewayPort ?? 0;
  const dnsName = s?.dnsName?.replace(/\.$/, "") || null;
  const tailnetIp = input.tailnetIPv4;
  const listening = listensOnTailnet(input.bind, input.customBindHost, tailnetIp);
  const served = Boolean(s?.gatewayMapping);
  const base: DashboardLink = {
    applicable: true,
    state: "no-link",
    url: null,
    scheme: null,
    via: null,
    magicDnsUrl: null,
    ipUrl: null,
    dnsName,
    tailnetIp,
    gatewayPort,
    listensOnTailnet: listening,
    checks: buildChecks(s, served),
    access: accessInfo(input, null),
    nextStep: s?.nextStep ?? "install",
    action: null,
    message: s?.message ?? "",
    help: [],
    warnings: [],
  };

  if (input.cloud) {
    return {
      ...base,
      applicable: false,
      state: "cloud",
      nextStep: "none",
      message: "Your InfiniBot Cloud workspace already has a web link that works on every device.",
      help: HELP.cloud,
    };
  }
  if (!s) {
    return {
      ...base,
      state: "not-installed",
      message: "Couldn't read Tailscale status.",
      help: HELP["not-installed"],
    };
  }

  const blocked = stateFromStatus(s);
  // Direct links (no serve) still work while Tailscale is up, so compute them first.
  const directScheme: "http" | "https" = input.gatewayTls ? "https" : "http";
  const ipUrl =
    listening && tailnetIp
      ? buildDashboardUrl({
          scheme: directScheme,
          host: tailnetIp,
          port: gatewayPort,
          basePath: input.basePath,
        })
      : null;
  const directDnsUrl =
    listening && dnsName
      ? buildDashboardUrl({
          scheme: directScheme,
          host: dnsName,
          port: gatewayPort,
          basePath: input.basePath,
        })
      : null;

  if (blocked) {
    return {
      ...base,
      state: blocked,
      action: blocked === "logged-out" ? "login" : null,
      help: HELP[blocked as Exclude<DashboardLinkState, "ready">],
    };
  }

  if (s.gatewayMapping) {
    const m = s.gatewayMapping;
    const url = buildDashboardUrl({
      scheme: "https",
      host: m.host,
      port: m.port,
      basePath: input.basePath,
    });
    return {
      ...base,
      state: "ready",
      url,
      scheme: "https",
      via: "serve",
      magicDnsUrl: url,
      ipUrl,
      access: accessInfo(input, "serve"),
      nextStep: "ready",
      message: "Any device signed in to your tailnet can open this link.",
      help: [],
    };
  }

  const canCreate = s.nextStep === "create";
  const action = canCreate ? "create-https" : null;
  if (directDnsUrl || ipUrl) {
    const useDns = Boolean(directDnsUrl && s.magicDns !== false);
    const url = useDns ? directDnsUrl : ipUrl;
    const warnings: string[] = [];
    if (directScheme === "http" && !input.allowInsecureAuth && input.auth.mode === "token") {
      warnings.push(
        "Over plain http the dashboard refuses token sign-in from other devices. Turn on the HTTPS link (recommended).",
      );
    }
    if (!useDns && s.magicDns === false) {
      warnings.push("MagicDNS is off for your tailnet, so this uses the 100.x address.");
    }
    return {
      ...base,
      state: directScheme === "https" ? "ready" : "http-only",
      url,
      scheme: directScheme,
      via: useDns ? "magicdns" : "tailnet-ip",
      magicDnsUrl: directDnsUrl,
      ipUrl,
      access: accessInfo(input, useDns ? "magicdns" : "tailnet-ip"),
      action,
      message:
        directScheme === "https"
          ? "Any device on your tailnet can open this link."
          : "Reachable on your tailnet over plain http.",
      help: directScheme === "https" ? [] : HELP["http-only"],
      warnings,
    };
  }

  if (s.magicDns === false) {
    return { ...base, state: "no-magicdns", action, help: HELP["no-magicdns"] };
  }
  return {
    ...base,
    state: "no-link",
    action,
    message:
      s.nextStep === "https"
        ? s.message
        : "Tailscale is connected, but this gateway only listens on this computer. Turn on the HTTPS link to reach it from your other devices.",
    help: HELP["no-link"],
  };
}
