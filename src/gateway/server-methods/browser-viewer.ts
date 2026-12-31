/**
 * browser.viewer.* — the live browser panel (src/browser/viewer/session.ts).
 *
 * Every method checks viewer access first (owner/admin on a hosted tenant
 * Machine, admin scope when self-hosted), and frames/state are delivered only
 * to connections that passed that check and subscribed. Chrome's debugging
 * port never leaves loopback: the UI only ever talks to these RPCs.
 */
import { getChromeWebSocketUrl } from "../../browser/chrome.js";
import {
  createBrowserControlContext,
  startBrowserControlServiceFromConfig,
} from "../../browser/control-service.js";
import {
  countBrowserSessions,
  hostedBrowserSessionCap,
  isHostedBrowser,
} from "../../browser/hosted.js";
import {
  ensureDynamicProfile,
  managedProfileName,
  onAgentBrowserActivity,
} from "../../browser/agent/runtime.js";
import {
  AGENT_DEFAULT_PROFILE,
  normalizeAgentProfileName,
  SECURE_BROWSER_PROFILE,
} from "../../browser/agent/profile-store.js";
import { resolveProfile } from "../../browser/config.js";
import { ensureChromeExtensionRelayServer } from "../../browser/extension-relay.js";
import {
  BROWSER_NOT_CONNECTED_MESSAGE,
  probeRelay,
  RELAY_PROFILE_NAME,
  waitForRelayConnection,
} from "../../browser/extension-connection.js";
import { browserViewerAccess } from "../../browser/viewer/access.js";
import {
  getBrowserControl,
  onBrowserControlChange,
  releaseBrowserControl,
  releaseControlForConnection,
  takeBrowserControl,
} from "../../browser/viewer/control.js";
import { CdpConnection } from "../../browser/viewer/cdp-connection.js";
import { normalizeViewerUrl } from "../../browser/viewer/input.js";
import { BrowserViewer, type ViewerLayout } from "../../browser/viewer/session.js";
import { isSaasMode } from "../../open-core/hosted-compat/config.js";
import { isFleetTenantMachineEnv } from "../../open-core/hosted-compat/fleet-config-guard.js";
import { ErrorCodes, errorShape } from "../protocol/index.js";
import type {
  GatewayClient,
  GatewayRequestContext,
  GatewayRequestHandlers,
  RespondFn,
} from "./types.js";

let broadcastRef: GatewayRequestContext["broadcast"] | null = null;
let viewer: BrowserViewer | null = null;
/** Agent-facing profile on screen ("default" = the agents' shared browser). */
let viewerProfileName = AGENT_DEFAULT_PROFILE;

const isRelayProfile = (name: string) => name === RELAY_PROFILE_NAME;

/** The user's own Chrome (paired extension) as a CDP endpoint, or a clear error. */
async function relayEndpoint(): Promise<{ baseUrl: string; wsUrl: string }> {
  const state = await startBrowserControlServiceFromConfig();
  if (!state) throw new Error("The browser is turned off on this gateway.");
  const profile = resolveProfile(state.resolved, RELAY_PROFILE_NAME);
  if (!profile || profile.driver !== "extension") {
    throw new Error("Your Chrome isn't set up for InfiniBot yet. Connect it on this page first.");
  }
  await ensureChromeExtensionRelayServer({ cdpUrl: profile.cdpUrl }).catch(() => {});
  const baseUrl = profile.cdpUrl.replace(/\/+$/, "");
  const probe = await waitForRelayConnection(baseUrl, { timeoutMs: 5_000 });
  const wsUrl = probe.connected ? await getChromeWebSocketUrl(profile.cdpUrl, 1500) : null;
  if (!wsUrl) throw new Error(BROWSER_NOT_CONNECTED_MESSAGE);
  return { baseUrl, wsUrl };
}

async function viewerProfile() {
  const state = await startBrowserControlServiceFromConfig();
  if (!state) throw new Error("The browser is turned off on this gateway.");
  const ctx = createBrowserControlContext();
  // The same managed profile the agents' browser tool resolves "default" to,
  // so the panel always shows the browser the agent is driving.
  const name = managedProfileName(state, viewerProfileName);
  ensureDynamicProfile(state, name);
  const profile = state.resolved.profiles[name];
  if (!profile || profile.driver === "extension") {
    throw new Error("No managed browser profile is configured.");
  }
  return ctx.forProfile(name);
}

let unfollow: (() => void) | null = null;

/** The panel follows the agent: same profile, same tab (never the secure profile). */
function ensureAgentFollow(): void {
  if (unfollow) return;
  onBrowserControlChange((c) => {
    if (viewer && c.profile === viewer.currentProfile) viewer.notifyControlChanged();
  });
  unfollow = onAgentBrowserActivity((a) => {
    // Never the Secure Mode browser. The user's own Chrome is followed too:
    // that is where the main agent works once Chrome is paired.
    if (a.secure) return;
    const v = viewer;
    if (!v || v.subscriberCount === 0) return;
    void (async () => {
      if (a.profile !== viewerProfileName) {
        viewerProfileName = a.profile;
        await v.switchProfile(a.profile, a.targetId).catch(() => {});
      }
      await v.followAgent(a);
    })();
  });
}

function getViewer(): BrowserViewer {
  viewer ??= new BrowserViewer({
    isRelayProfile,
    resolveBrowserWsUrl: async () => {
      if (isRelayProfile(viewerProfileName)) return (await relayEndpoint()).wsUrl;
      const profile = await viewerProfile();
      await profile.ensureBrowserAvailable();
      const wsUrl = await getChromeWebSocketUrl(profile.profile.cdpUrl, 3000);
      if (!wsUrl) throw new Error("The browser started but its control channel is not ready.");
      return wsUrl;
    },
    connect: (wsUrl) => CdpConnection.connect(wsUrl),
    emit: (connIds, event, payload) =>
      broadcastRef?.(event, payload, { connIds, dropIfSlow: true }),
  });
  return viewer;
}

/** Why the viewer can't run here, or null when it can. */
function unavailableReason(): string | null {
  if (isFleetTenantMachineEnv() && !isHostedBrowser()) {
    return "Your plan doesn't include the hosted browser.";
  }
  return null;
}

function guard(client: GatewayClient | null, respond: RespondFn): client is GatewayClient {
  const access = browserViewerAccess({
    saasMode: isSaasMode(),
    role: client?.saasRole,
    scopes: client?.connect?.scopes,
    hasTenant: Boolean(client?.saasTenantId),
  });
  if (!access.allowed || !client) {
    respond(
      false,
      undefined,
      errorShape(
        ErrorCodes.INVALID_REQUEST,
        access.allowed ? "connection required" : access.reason,
      ),
    );
    return false;
  }
  const reason = unavailableReason();
  if (reason) {
    respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, reason));
    return false;
  }
  return true;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

async function sessionInfo() {
  const cap = hostedBrowserSessionCap();
  let sessions = 0;
  if (isRelayProfile(viewerProfileName)) return { cap: null, sessions: 0 };
  try {
    sessions = countBrowserSessions(await (await viewerProfile()).listTabs());
  } catch {
    // browser not running yet
  }
  return { cap, sessions };
}

function fail(respond: RespondFn, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  respond(false, undefined, errorShape(ErrorCodes.UNAVAILABLE, message));
}

/** The gateway connection went away: drop its stream subscription + control. */
export function browserViewerConnectionClosed(connId: string): void {
  viewer?.unsubscribe(connId);
  releaseControlForConnection(connId);
}

export const browserViewerHandlers: GatewayRequestHandlers = {
  "browser.viewer.status": async ({ client, respond }) => {
    const access = browserViewerAccess({
      saasMode: isSaasMode(),
      role: client?.saasRole,
      scopes: client?.connect?.scopes,
      hasTenant: Boolean(client?.saasTenantId),
    });
    const reason = access.allowed ? unavailableReason() : access.reason;
    if (reason) {
      respond(true, { available: false, reason });
      return;
    }
    respond(true, {
      available: true,
      hosted: isHostedBrowser(),
      ...(await sessionInfo()),
      viewer: viewer?.state() ?? null,
    });
  },

  "browser.viewer.open": async ({ params, client, respond, context }) => {
    if (!guard(client, respond)) return;
    broadcastRef = context.broadcast;
    ensureAgentFollow();
    try {
      if (typeof params.profile === "string" && params.profile.trim()) {
        const wanted = normalizeAgentProfileName(params.profile);
        if (wanted === SECURE_BROWSER_PROFILE) {
          throw new Error(`The "${wanted}" profile can't be shown in the live panel.`);
        }
        if (wanted !== viewerProfileName) {
          viewerProfileName = wanted;
          await getViewer().switchProfile(wanted);
        }
      }
      const state = await getViewer().subscribe(client.connId, {
        targetId: str(params.targetId) || undefined,
      });
      respond(true, { ...state, ...(await sessionInfo()) });
    } catch (err) {
      fail(respond, err);
    }
  },

  "browser.viewer.close": ({ client, respond }) => {
    if (client) viewer?.unsubscribe(client.connId);
    respond(true, { ok: true });
  },

  "browser.viewer.ack": ({ client, respond }) => {
    if (client) viewer?.ack(client.connId);
    respond(true, { ok: true });
  },

  "browser.viewer.input": async ({ params, client, respond }) => {
    if (!guard(client, respond)) return;
    try {
      const events = Array.isArray(params.events) ? params.events.slice(0, 64) : [params.event];
      for (const event of events) await getViewer().input(client.connId, event);
      respond(true, { ok: true });
    } catch (err) {
      fail(respond, err);
    }
  },

  "browser.viewer.navigate": async ({ params, client, respond }) => {
    if (!guard(client, respond)) return;
    const action = str(params.action) || "goto";
    if (!["goto", "back", "forward", "reload", "stop"].includes(action)) {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "unknown action"));
      return;
    }
    try {
      let url: string | undefined;
      if (action === "goto") {
        const normalized = normalizeViewerUrl(str(params.url));
        if (!normalized.ok) {
          respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, normalized.error));
          return;
        }
        url = normalized.url;
      }
      await getViewer().navigate(client.connId, action as "goto", url);
      respond(true, { ok: true, ...(url ? { url } : {}) });
    } catch (err) {
      fail(respond, err);
    }
  },

  "browser.viewer.tab": async ({ params, client, respond }) => {
    if (!guard(client, respond)) return;
    const action = str(params.action);
    const targetId = str(params.targetId);
    try {
      const v = getViewer();
      if (!v.isSubscribed(client.connId)) throw new Error("Open the live browser first.");
      if (action === "new") {
        let url = "about:blank";
        if (str(params.url)) {
          const normalized = normalizeViewerUrl(str(params.url));
          if (!normalized.ok) throw new Error(normalized.error);
          url = normalized.url;
        }
        // Same path as the agents' browser tool, so the plan's session cap applies.
        const tab = await (await viewerProfile()).openTab(url);
        await v.selectTab(client.connId, tab.targetId).catch(() => {});
        respond(true, { ok: true, targetId: tab.targetId, ...(await sessionInfo()) });
        return;
      }
      if (!targetId) throw new Error("targetId required");
      if (action === "select") await v.selectTab(client.connId, targetId);
      else if (action === "close") await v.closeTab(client.connId, targetId);
      else throw new Error("unknown action");
      respond(true, { ok: true, ...(await sessionInfo()) });
    } catch (err) {
      fail(respond, err);
    }
  },

  /**
   * Who drives the browser: { action: "take" | "release" }. While the user is
   * in control the agent's browser actions wait (see browser/viewer/control.ts).
   */
  "browser.viewer.control": ({ params, client, respond }) => {
    if (!guard(client, respond)) return;
    const v = viewer;
    const profile = v?.currentProfile ?? viewerProfileName;
    const action = str(params.action);
    if (action === "take") {
      if (!v?.isSubscribed(client.connId)) {
        respond(
          false,
          undefined,
          errorShape(ErrorCodes.INVALID_REQUEST, "Open the live browser first."),
        );
        return;
      }
      takeBrowserControl(profile, client.connId);
    } else if (action === "release") {
      releaseBrowserControl(profile);
    } else if (action !== "status") {
      respond(false, undefined, errorShape(ErrorCodes.INVALID_REQUEST, "unknown action"));
      return;
    }
    const c = getBrowserControl(profile);
    respond(true, { profile, by: c.by, since: c.since, mine: c.connId === client.connId });
  },

  /**
   * Every browser the panel can show: InfiniBot's own browser and the user's
   * Chrome tabs connected through the extension (listed even before switching).
   */
  "browser.viewer.sources": async ({ client, respond }) => {
    if (!guard(client, respond)) return;
    const current = viewer?.currentProfile ?? viewerProfileName;
    let extension: {
      paired: boolean;
      connected: boolean;
      tabs: Array<{ targetId: string; title: string; url: string }>;
      reason?: string;
    } = { paired: false, connected: false, tabs: [] };
    try {
      const state = await startBrowserControlServiceFromConfig();
      const profile = state ? resolveProfile(state.resolved, RELAY_PROFILE_NAME) : null;
      if (profile?.driver === "extension") {
        const baseUrl = profile.cdpUrl.replace(/\/+$/, "");
        // The extension reconnects on its own once the relay listens.
        await ensureChromeExtensionRelayServer({ cdpUrl: profile.cdpUrl }).catch(() => {});
        const probe = await probeRelay(baseUrl, 1_500);
        extension = {
          paired: probe.profiles.length > 0 || probe.connected,
          connected: probe.connected,
          tabs: [],
        };
        if (probe.connected) {
          const list = (await fetch(`${baseUrl}/json/list`, { signal: AbortSignal.timeout(2_000) })
            .then((r) => r.json())
            .catch(() => [])) as Array<{
            id?: string;
            title?: string;
            url?: string;
            type?: string;
          }>;
          extension.tabs = list
            .filter((t) => t.id && (t.type ?? "page") === "page")
            .map((t) => ({
              targetId: String(t.id),
              title: String(t.title ?? ""),
              url: String(t.url ?? ""),
            }));
        }
      } else {
        extension.reason = "The Chrome extension profile isn't configured.";
      }
    } catch (err) {
      extension.reason = err instanceof Error ? err.message : String(err);
    }
    respond(true, {
      current,
      managed: { profile: isRelayProfile(current) ? AGENT_DEFAULT_PROFILE : current },
      extension,
    });
  },

  "browser.viewer.layout": async ({ params, client, respond }) => {
    if (!guard(client, respond)) return;
    const layout: ViewerLayout = params.layout === "phone" ? "phone" : "desktop";
    try {
      await getViewer().setLayout(client.connId, layout);
      respond(true, { ok: true, layout });
    } catch (err) {
      fail(respond, err);
    }
  },

  "browser.viewer.dialog": async ({ params, client, respond }) => {
    if (!guard(client, respond)) return;
    try {
      await getViewer().resolveDialog(
        client.connId,
        params.accept === true,
        typeof params.promptText === "string" ? params.promptText : undefined,
      );
      respond(true, { ok: true });
    } catch (err) {
      fail(respond, err);
    }
  },

  "browser.viewer.copy": async ({ client, respond }) => {
    if (!guard(client, respond)) return;
    try {
      respond(true, { text: await getViewer().copySelection(client.connId) });
    } catch (err) {
      fail(respond, err);
    }
  },
};
