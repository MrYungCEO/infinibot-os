'use strict';

/**
 * Satellite gateway supervisor (2026-12-11).
 *
 * Root cause it fixes: at boot the desktop app ADOPTS a gateway that is already
 * healthy on the configured port (a previous window, an update relaunch, an
 * autostart). An adopted gateway has no child-process handle in this app, so
 * when it died (crash, OOM, a remote kill) nothing brought it back. A
 * satellite then sat offline for good. Launching the app again did not help
 * either: the single-instance lock only focused the old window.
 *
 * The supervisor polls /health. When the app does not own a live gateway
 * process and the port stops answering for `failuresBeforeRestart` probes in a
 * row, it calls `restart()`. `kick()` is the same check, but it restarts after
 * one failed probe (used when the user opens the app again).
 */
function createGatewaySupervisor({
  shouldSupervise,
  isOwnedProcessAlive,
  isHealthy,
  restart,
  log = () => {},
  intervalMs = 15_000,
  failuresBeforeRestart = 3,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  let failures = 0;
  let restarting = null;
  let timer = null;
  let restarts = 0;

  async function check(threshold) {
    if (restarting) return { action: 'restarting' };
    if (!shouldSupervise()) { failures = 0; return { action: 'idle' }; }
    // A gateway this app spawned has an exit handler that brings it back.
    if (isOwnedProcessAlive()) { failures = 0; return { action: 'owned' }; }
    let healthy = false;
    try { healthy = await isHealthy(); } catch { healthy = false; }
    if (healthy) { failures = 0; return { action: 'healthy' }; }
    failures += 1;
    if (failures < threshold) return { action: 'waiting', failures };
    // Re-check: the user may have pressed Disconnect, or the app may have
    // started its own gateway, while the probe was running.
    if (!shouldSupervise() || isOwnedProcessAlive()) { failures = 0; return { action: 'idle' }; }
    failures = 0;
    restarts += 1;
    log(`satellite gateway is not answering; starting it again (restart #${restarts})`);
    restarting = Promise.resolve()
      .then(() => restart())
      .catch((err) => log(`gateway restart failed: ${err?.message ?? err}`))
      .finally(() => { restarting = null; });
    await restarting;
    return { action: 'restarted' };
  }

  return {
    tick: () => check(failuresBeforeRestart),
    kick: () => check(1),
    start() {
      if (timer) return;
      timer = setIntervalFn(() => { void check(failuresBeforeRestart); }, intervalMs);
      timer?.unref?.();
    },
    stop() {
      if (timer) clearIntervalFn(timer);
      timer = null;
      failures = 0;
    },
    get restarts() { return restarts; },
    get running() { return Boolean(timer); },
  };
}

module.exports = { createGatewaySupervisor };
