import type { Server as HttpServer } from "node:http";
import { allSecureModeRuntimes } from "../secure-mode/runtime.js";
import type { WebSocketServer } from "ws";
import type { CanvasHostHandler, CanvasHostServer } from "../canvas-host/server.js";
import { type ChannelId, listChannelPlugins } from "../channels/plugins/index.js";
import { stopGmailWatcher } from "../hooks/gmail-watcher.js";
import type { HeartbeatRunner } from "../infra/heartbeat-runner.js";
import type { PluginServicesHandle } from "../plugins/services.js";
import type { FederationHub } from "../federation/hub.js";
import { interruptAllSubagentRuns } from "../agents/subagent-registry.js";
import { markGatewayStopping } from "../verification/lifecycle.js";
import { flushVerificationStore } from "../verification/store.js";
import { stopQueueOrchestrator } from "../queue/boot.js";

export function createGatewayCloseHandler(params: {
  bonjourStop: (() => Promise<void>) | null;
  tailscaleCleanup: (() => Promise<void>) | null;
  canvasHost: CanvasHostHandler | null;
  canvasHostServer: CanvasHostServer | null;
  stopChannel: (name: ChannelId, accountId?: string) => Promise<void>;
  pluginServices: PluginServicesHandle | null;
  cron: { stop: () => void };
  heartbeatRunner: HeartbeatRunner;
  nodePresenceTimers: Map<string, ReturnType<typeof setInterval>>;
  broadcast: (event: string, payload: unknown, opts?: { dropIfSlow?: boolean }) => void;
  tickInterval: ReturnType<typeof setInterval>;
  healthInterval: ReturnType<typeof setInterval>;
  dedupeCleanup: ReturnType<typeof setInterval>;
  agentUnsub: (() => void) | null;
  heartbeatUnsub: (() => void) | null;
  chatRunState: { clear: () => void };
  clients: Set<{ socket: { close: (code: number, reason: string) => void } }>;
  configReloader: { stop: () => Promise<void> };
  browserControl: { stop: () => Promise<void> } | null;
  claudeCodeWatcher: { close: () => Promise<void> } | null;
  federationHub: FederationHub | null;
  wss: WebSocketServer;
  httpServer: HttpServer;
  httpServers?: HttpServer[];
}) {
  return async (opts?: { reason?: string; restartExpectedMs?: number | null }) => {
    const reasonRaw = typeof opts?.reason === "string" ? opts.reason.trim() : "";
    const reason = reasonRaw || "gateway stopping";
    const restartExpectedMs =
      typeof opts?.restartExpectedMs === "number" && Number.isFinite(opts.restartExpectedMs)
        ? Math.max(0, Math.floor(opts.restartExpectedMs))
        : null;

    // FIX D: Persist interrupt state and send SIGTERM to all in-flight
    // claude-coder children before tearing down the rest of the gateway.
    // This ensures runs.json reflects the interrupted state on the next boot
    // so resumeSubagentRun can attempt `claude --resume` recovery.
    // Attempts that die from here on were interrupted by the restart, not failed.
    markGatewayStopping();
    try {
      // A side/test gateway must never leave desktop hotkey binds behind
      // (primary gateways keep theirs across restarts).
      const orb = await import("../desktop/orb/controller.js");
      await orb.stopDesktopOrb();
    } catch {
      /* never block shutdown */
    }
    try {
      // Stop dispatching + release the queue lease; phase agents keep running in tmux.
      stopQueueOrchestrator();
    } catch {
      /* never block shutdown */
    }
    try {
      interruptAllSubagentRuns();
    } catch {
      // Never let registry errors block the shutdown sequence.
    }
    try {
      // Completion records are written debounced; land them before anything
      // slow (the watchdog SIGKILLs a gateway that takes >15 s to exit).
      flushVerificationStore();
    } catch {
      /* never block shutdown */
    }

    if (params.bonjourStop) {
      try {
        await params.bonjourStop();
      } catch {
        /* ignore */
      }
    }
    if (params.tailscaleCleanup) {
      await params.tailscaleCleanup();
    }
    if (params.canvasHost) {
      try {
        await params.canvasHost.close();
      } catch {
        /* ignore */
      }
    }
    if (params.canvasHostServer) {
      try {
        await params.canvasHostServer.close();
      } catch {
        /* ignore */
      }
    }
    for (const plugin of listChannelPlugins()) {
      await params.stopChannel(plugin.id);
    }
    if (params.pluginServices) {
      await params.pluginServices.stop().catch(() => {});
    }
    await stopGmailWatcher();
    params.cron.stop();
    params.heartbeatRunner.stop();
    for (const timer of params.nodePresenceTimers.values()) {
      clearInterval(timer);
    }
    params.nodePresenceTimers.clear();
    params.broadcast("shutdown", {
      reason,
      restartExpectedMs,
    });
    // Secure Mode: seal live RAM transcripts into the vault and drop the key.
    for (const rt of allSecureModeRuntimes()) {
      try {
        rt.shutdown();
      } catch {
        // never block shutdown
      }
    }
    clearInterval(params.tickInterval);
    clearInterval(params.healthInterval);
    clearInterval(params.dedupeCleanup);
    if (params.agentUnsub) {
      try {
        params.agentUnsub();
      } catch {
        /* ignore */
      }
    }
    if (params.heartbeatUnsub) {
      try {
        params.heartbeatUnsub();
      } catch {
        /* ignore */
      }
    }
    params.chatRunState.clear();
    for (const c of params.clients) {
      try {
        c.socket.close(1012, "service restart");
      } catch {
        /* ignore */
      }
    }
    params.clients.clear();
    await params.configReloader.stop().catch(() => {});
    if (params.browserControl) {
      await params.browserControl.stop().catch(() => {});
    }
    if (params.claudeCodeWatcher) {
      await params.claudeCodeWatcher.close().catch(() => {});
    }
    if (params.federationHub) {
      await params.federationHub.stop().catch(() => {});
    }
    // Sockets still mid-handshake (connected but not yet authenticated) are
    // not in `clients`; ws's close() waits for every tracked socket, so a
    // connection that arrives just before shutdown would hang it forever.
    for (const socket of params.wss.clients) {
      try {
        socket.terminate();
      } catch {
        /* ignore */
      }
    }
    await new Promise<void>((resolve) => params.wss.close(() => resolve()));
    const servers =
      params.httpServers && params.httpServers.length > 0
        ? params.httpServers
        : [params.httpServer];
    for (const server of servers) {
      const httpServer = server as HttpServer & {
        closeIdleConnections?: () => void;
        closeAllConnections?: () => void;
      };
      if (typeof httpServer.closeIdleConnections === "function") {
        httpServer.closeIdleConnections();
      }
      // A request still in flight (a long poll, a proxied keep-alive from the
      // fleet edge) would hold close() open until the restart timeout; give
      // them a moment, then drop them so the port is released.
      const dropLingering = setTimeout(() => {
        try {
          httpServer.closeAllConnections?.();
        } catch {
          /* ignore */
        }
      }, 2000);
      dropLingering.unref?.();
      try {
        await new Promise<void>((resolve, reject) =>
          httpServer.close((err) => (err ? reject(err) : resolve())),
        );
      } finally {
        clearTimeout(dropLingering);
      }
    }
  };
}
