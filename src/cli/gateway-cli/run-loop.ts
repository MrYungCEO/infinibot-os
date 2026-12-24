import type { startGatewayServer } from "../../gateway/server.js";
import { acquireGatewayLock } from "../../infra/gateway-lock.js";
import {
  consumeGatewaySigusr1RestartAuthorization,
  isGatewaySigusr1RestartExternallyAllowed,
} from "../../infra/restart.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import type { defaultRuntime } from "../../runtime.js";

const gatewayLog = createSubsystemLogger("gateway");

type GatewayRunSignalAction = "stop" | "restart";

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5000;
const FLEET_RESTART_SHUTDOWN_TIMEOUT_MS = 30_000;
/** Bind attempts after a restart whose shutdown timed out (the old server may still hold the port). */
const FORCED_RESTART_START_ATTEMPTS = 4;
const FORCED_RESTART_RETRY_MS = 5000;

/**
 * How long a shutdown may take before the loop stops waiting for it.
 *
 * In-process restarts on a hosted fleet Machine (FLEET_TENANT_ID) get 30 s:
 * there, giving up meant exiting, and an exiting gateway makes the entrypoint
 * exit, so Fly reboots the whole Machine — on a CPU-starved fresh boot that
 * drained the CPU balance and started a boot loop.
 * INFINIBOT_RESTART_SHUTDOWN_TIMEOUT_MS overrides the restart timeout.
 */
export function resolveShutdownTimeoutMs(
  action: GatewayRunSignalAction,
  env: NodeJS.ProcessEnv = process.env,
): number {
  if (action !== "restart") return DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const raw = Number(env.INFINIBOT_RESTART_SHUTDOWN_TIMEOUT_MS);
  if (env.INFINIBOT_RESTART_SHUTDOWN_TIMEOUT_MS?.trim() && Number.isFinite(raw) && raw > 0) {
    return Math.min(raw, 10 * 60_000);
  }
  return env.FLEET_TENANT_ID?.trim()
    ? FLEET_RESTART_SHUTDOWN_TIMEOUT_MS
    : DEFAULT_SHUTDOWN_TIMEOUT_MS;
}

/** Fleet Machine: a restart whose shutdown timed out restarts in-process instead of exiting. */
function restartInProcessOnTimeout(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.FLEET_TENANT_ID?.trim());
}

export async function runGatewayLoop(params: {
  start: () => Promise<Awaited<ReturnType<typeof startGatewayServer>>>;
  runtime: typeof defaultRuntime;
  /**
   * Runs after the server closed for an in-process restart, before it starts
   * again. Return a number to EXIT with that code instead (e.g. an instance
   * transfer left locked files that only a fresh process can replace).
   */
  beforeRestart?: () => Promise<number | null>;
}) {
  const lock = await acquireGatewayLock();

  // Secondary-gateway isolation. `acquireGatewayLock` returns null when the
  // singleton lock is deliberately bypassed via INFINIBOT_ALLOW_MULTI_GATEWAY=1
  // (e.g. an agent worktree running a preview/test gateway alongside the primary).
  // Such a gateway shares the same ~/.infinibot state dir + Telegram bot token as
  // the primary, so if it starts the channel pollers it produces getUpdates 409
  // conflicts ("only one bot instance") and contends on the session-store lock —
  // exactly the crash-loop failure mode we hit in production. A secondary gateway
  // must never touch shared external singletons: force the existing SKIP_CHANNELS
  // guard on (unless the operator has explicitly opted in) so Telegram/channel
  // pollers stay owned solely by the primary.
  if (
    lock === null &&
    process.env.INFINIBOT_ALLOW_MULTI_GATEWAY === "1" &&
    process.env.INFINIBOT_SKIP_CHANNELS == null
  ) {
    process.env.INFINIBOT_SKIP_CHANNELS = "1";
    gatewayLog.warn(
      "multi-gateway mode (INFINIBOT_ALLOW_MULTI_GATEWAY=1): forcing INFINIBOT_SKIP_CHANNELS=1 so this secondary gateway does not hijack the shared Telegram bot or channel pollers. Set INFINIBOT_SKIP_CHANNELS=0 to override.",
    );
  }

  let server: Awaited<ReturnType<typeof startGatewayServer>> | null = null;
  let shuttingDown = false;
  let restartResolver: (() => void) | null = null;
  /** The previous restart went ahead before the old server finished closing. */
  let forcedRestart = false;

  const cleanupSignals = () => {
    process.removeListener("SIGTERM", onSigterm);
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGUSR1", onSigusr1);
  };

  const request = (action: GatewayRunSignalAction, signal: string) => {
    if (shuttingDown) {
      gatewayLog.info(`received ${signal} during shutdown; ignoring`);
      return;
    }
    shuttingDown = true;
    const isRestart = action === "restart";
    gatewayLog.info(`received ${signal}; ${isRestart ? "restarting" : "shutting down"}`);

    // Each shutdown owns its completion: once a timeout has moved on (exit or a
    // forced in-process restart), the old close() finishing later must not touch
    // the new server or resolve a second restart.
    let settled = false;
    const continueRestart = async (closedServer: typeof server) => {
      if (server === closedServer) server = null;
      const exitCode = await params.beforeRestart?.().catch(() => null);
      if (typeof exitCode === "number") {
        gatewayLog.info(`exiting with code ${exitCode} so a fresh process starts`);
        await lock?.release().catch(() => undefined);
        cleanupSignals();
        params.runtime.exit(exitCode);
      } else {
        shuttingDown = false;
        restartResolver?.();
      }
    };

    const closing = server;
    const timeoutMs = resolveShutdownTimeoutMs(action);
    const forceExitTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (isRestart && restartInProcessOnTimeout()) {
        // Exiting here reboots a fleet Machine (and the member waits through a
        // full boot). Start the new server in this process instead; if the old
        // one still holds the port, the start retries and finally exits non-zero.
        gatewayLog.warn(
          `restart shutdown timed out after ${timeoutMs}ms; restarting in-process without full cleanup`,
        );
        forcedRestart = true;
        void continueRestart(closing);
        return;
      }
      gatewayLog.error("shutdown timed out; exiting without full cleanup");
      cleanupSignals();
      params.runtime.exit(0);
    }, timeoutMs);

    void (async () => {
      try {
        await closing?.close({
          reason: isRestart ? "gateway restarting" : "gateway stopping",
          restartExpectedMs: isRestart ? 1500 : null,
        });
      } catch (err) {
        gatewayLog.error(`shutdown error: ${String(err)}`);
      } finally {
        clearTimeout(forceExitTimer);
        if (settled) {
          gatewayLog.info("previous server finished closing after the shutdown timeout");
        } else {
          settled = true;
          if (isRestart) {
            await continueRestart(closing);
          } else {
            server = null;
            cleanupSignals();
            params.runtime.exit(0);
          }
        }
      }
    })();
  };

  const onSigterm = () => {
    gatewayLog.info("signal SIGTERM received");
    request("stop", "SIGTERM");
  };
  const onSigint = () => {
    gatewayLog.info("signal SIGINT received");
    request("stop", "SIGINT");
  };
  const onSigusr1 = () => {
    gatewayLog.info("signal SIGUSR1 received");
    const authorized = consumeGatewaySigusr1RestartAuthorization();
    if (!authorized && !isGatewaySigusr1RestartExternallyAllowed()) {
      gatewayLog.warn(
        "SIGUSR1 restart ignored (not authorized; enable commands.restart or use gateway tool).",
      );
      return;
    }
    request("restart", "SIGUSR1");
  };

  process.on("SIGTERM", onSigterm);
  process.on("SIGINT", onSigint);
  process.on("SIGUSR1", onSigusr1);

  // After a forced restart the old server may still be letting go of its
  // port: retry the start a few times, then give up with the start error
  // (the caller exits non-zero, never 0).
  const startServer = async () => {
    const attempts = forcedRestart ? FORCED_RESTART_START_ATTEMPTS : 1;
    forcedRestart = false;
    for (let attempt = 1; ; attempt++) {
      try {
        return await params.start();
      } catch (err) {
        if (attempt >= attempts) throw err;
        gatewayLog.warn(
          `restart after a timed-out shutdown: start failed (${String(err)}); retrying in ${FORCED_RESTART_RETRY_MS}ms (${attempt}/${attempts})`,
        );
        await new Promise((r) => setTimeout(r, FORCED_RESTART_RETRY_MS));
      }
    }
  };

  try {
    // Keep process alive; SIGUSR1 triggers an in-process restart (no supervisor required).
    // SIGTERM/SIGINT still exit after a graceful shutdown.
    // eslint-disable-next-line no-constant-condition
    while (true) {
      server = await startServer();
      await new Promise<void>((resolve) => {
        restartResolver = resolve;
      });
    }
  } finally {
    await lock?.release();
    cleanupSignals();
  }
}
