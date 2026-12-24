/**
 * desktopOrb.* — the hotkey orb + lasso (src/desktop/orb/controller.ts).
 *
 *   desktopOrb.status            → { settings, platform, binds, shellRunning, deps }
 *   desktopOrb.settings.set      { patch } → status (re-binds hotkeys)
 *   desktopOrb.open              { action?: "toggle"|"show"|"hide" } → shell reply
 *   desktopOrb.lasso             → starts the lasso (same as the lasso hotkey)
 *
 * desktopVoice.* — the canonical screen map + voice desktop fast path settings
 * (src/desktop/screen-map.ts, <stateDir>/desktop-voice.json):
 *   desktopVoice.screens.get     → { platform, supported, reason?, screens, settings }
 *   desktopVoice.screens.set     { patch } → same (validated; owner order / labels / aliases / main / fastPath)
 */

import type { GatewayRequestHandlers } from "./types.js";

type Controller = typeof import("../../desktop/orb/controller.js");
let controllerOverride: Controller | null = null;

/** Tests inject a fake controller. */
export function __setDesktopOrbControllerForTest(c: Controller | null): void {
  controllerOverride = c;
}

async function controller(): Promise<Controller> {
  return controllerOverride ?? (await import("../../desktop/orb/controller.js"));
}

function fail(
  respond: Parameters<GatewayRequestHandlers[string]>[0]["respond"],
  e: unknown,
  code = "-1",
) {
  respond(false, undefined, { code, message: e instanceof Error ? e.message : String(e) });
}

export const desktopOrbHandlers: GatewayRequestHandlers = {
  "desktopOrb.status": async ({ respond }) => {
    try {
      respond(true, await (await controller()).getDesktopOrbStatus());
    } catch (e) {
      fail(respond, e);
    }
  },
  "desktopOrb.settings.set": async ({ params, respond }) => {
    const patch = (params as { patch?: unknown } | undefined)?.patch ?? params;
    try {
      respond(true, await (await controller()).updateDesktopOrbSettings(patch));
    } catch (e) {
      fail(respond, e, "INVALID_REQUEST");
    }
  },
  "desktopOrb.open": async ({ params, respond }) => {
    const raw = String((params as { action?: unknown } | undefined)?.action ?? "toggle");
    const action = raw === "show" || raw === "hide" ? raw : "toggle";
    try {
      const c = await controller();
      const status = await c.getDesktopOrbStatus();
      if (!status.settings.enabled)
        return fail(
          respond,
          "the desktop orb is off — turn it on in Settings › Desktop orb",
          "FAILED_PRECONDITION",
        );
      if (status.platform !== "hyprland")
        return fail(respond, status.reason ?? "unsupported platform", "UNAVAILABLE");
      respond(true, await c.shellRequest(action));
    } catch (e) {
      fail(respond, e);
    }
  },
  "desktopOrb.lasso": async ({ respond }) => {
    try {
      const c = await controller();
      const status = await c.getDesktopOrbStatus();
      if (!status.settings.enabled || !status.settings.lassoEnabled) {
        return fail(
          respond,
          "the lasso is off — turn it on in Settings › Desktop orb",
          "FAILED_PRECONDITION",
        );
      }
      if (status.platform !== "hyprland")
        return fail(respond, status.reason ?? "unsupported platform", "UNAVAILABLE");
      respond(true, await c.shellRequest("lasso"));
    } catch (e) {
      fail(respond, e);
    }
  },
  /** Per-call screen context: { on, agentId, sessionKey?, label? }. Needs the Setup opt-in. */
  "desktopScreen.share": async ({ params, respond }) => {
    const p = (params ?? {}) as {
      on?: unknown;
      agentId?: unknown;
      sessionKey?: unknown;
      label?: unknown;
    };
    try {
      const share = await import("../../desktop/orb/screen-share.js");
      if (p.on === true) {
        const s = await share.startScreenShare({
          agentId: String(p.agentId ?? ""),
          sessionKey: typeof p.sessionKey === "string" ? p.sessionKey : null,
          label: typeof p.label === "string" ? p.label : undefined,
        });
        respond(true, { sharing: true, share: s });
      } else {
        await share.stopScreenShare("user");
        respond(true, { sharing: false });
      }
    } catch (e) {
      fail(respond, e, "FAILED_PRECONDITION");
    }
  },
  "desktopScreen.status": async ({ respond }) => {
    try {
      const share = await import("../../desktop/orb/screen-share.js");
      const s = share.currentShare();
      respond(true, { sharing: Boolean(s), share: s });
    } catch (e) {
      fail(respond, e);
    }
  },
};

async function desktopVoiceStatus() {
  const [{ getDesktopAdapter }, sm, fast] = await Promise.all([
    import("../../desktop/control/adapter.js"),
    import("../../desktop/screen-map.js"),
    import("../voice/voice-desktop-fastpath.js"),
  ]);
  const settings = sm.loadDesktopVoiceSettings();
  const adapter = await getDesktopAdapter();
  let monitors: import("../../desktop/screen-map.js").ScreenMonitor[] = [];
  let error: string | undefined;
  if (adapter.supported) {
    try {
      monitors = await adapter.monitors();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  const map = sm.buildScreenMap(monitors, settings.screens);
  return {
    platform: adapter.platform,
    supported: adapter.supported,
    ...(adapter.reason ? { reason: adapter.reason } : {}),
    ...(error ? { error } : {}),
    fastPath: fast.desktopFastPathEnabled(settings),
    custom: map.custom,
    summary: sm.describeScreenMap(map),
    screens: map.screens.map((s) => {
      const m = monitors.find((x) => x.id === s.id);
      return {
        number: s.number,
        id: s.id,
        name: s.name,
        label: s.label ?? "",
        make: s.make ?? "",
        model: s.model ?? "",
        main: s.main,
        rect: s.rect,
        scale: s.scale ?? 1,
        osIndex: s.osIndex ?? null,
        focused: !!m?.focused,
        aliases: s.aliases.filter((a) => !/^\d+$/.test(a)).slice(0, 14),
      };
    }),
    settings: { screens: settings.screens, fastPath: settings.fastPath !== false },
  };
}

export const desktopVoiceHandlers: GatewayRequestHandlers = {
  "desktopVoice.screens.get": async ({ respond }) => {
    try {
      respond(true, await desktopVoiceStatus());
    } catch (e) {
      fail(respond, e);
    }
  },
  "desktopVoice.screens.set": async ({ params, respond }) => {
    const patch = (params as { patch?: unknown } | undefined)?.patch ?? params;
    try {
      const sm = await import("../../desktop/screen-map.js");
      sm.saveDesktopVoiceSettings(patch);
      // Next voice turn re-reads the map with the new order / labels.
      (await import("../voice/voice-desktop-fastpath.js")).clearDesktopFastCachesForTests();
      respond(true, await desktopVoiceStatus());
    } catch (e) {
      fail(respond, e, "INVALID_REQUEST");
    }
  },
};
