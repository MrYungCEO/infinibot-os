/**
 * CDO background service (in-process, started by the gateway):
 *   - every 30 s: run monitors whose check is due (sequentially);
 *   - every 5 min: the completion-ledger watchdog (only with open requests);
 *   - once a day at settings.briefHour (local time): the daily brief.
 *
 * Costs nothing on an install with no monitors and no requests. Switch off
 * with settings.enabled=false (cdo.settings.set) or INFINIBOT_CDO_DISABLED=1.
 */

import { initLiveRunStateReader, wakeCdoAgent } from "./bridges.js";
import { localDayKey, sendDailyBrief } from "./brief.js";
import { withTimeout } from "./checks.js";
import { checkMonitorNow, dueMonitors } from "./monitor-engine.js";
import { getSettings, listMonitors, listRequests, updateSettings } from "./store.js";
import { runWatchdogPass } from "./watchdog.js";

type Log = { info: (m: string) => void; warn: (m: string) => void };

const TICK_MS = 30_000;

/** Live service health, reported by cdo.status. */
export const cdoServiceStatus = {
  running: false,
  startedAt: null as number | null,
  lastTickAt: null as number | null,
  ticks: 0,
  lastError: null as string | null,
};
const WATCHDOG_EVERY_MS = 5 * 60_000;

export function cdoServiceDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.INFINIBOT_CDO_DISABLED?.trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

export function startCdoService(opts: { log: Log; tickMs?: number }): { stop: () => void } {
  if (cdoServiceDisabledByEnv()) {
    opts.log.info("cdo: service disabled by INFINIBOT_CDO_DISABLED");
    return { stop: () => {} };
  }
  let stopped = false;
  let running = false;
  let runningSince = 0;
  void initLiveRunStateReader().catch((err) =>
    opts.log.warn(`cdo: run registry reader unavailable: ${String(err)}`),
  );

  const tick = async () => {
    if (stopped) return;
    // A tick that has been "running" for 15 min is wedged on something that
    // ignored every timeout: start fresh rather than never ticking again.
    if (running && Date.now() - runningSince < 15 * 60_000) return;
    if (running) {
      cdoServiceStatus.lastError = `tick wedged since ${new Date(runningSince).toISOString()} — restarted the loop`;
      opts.log.warn(`cdo: ${cdoServiceStatus.lastError}`);
    }
    running = true;
    runningSince = Date.now();
    cdoServiceStatus.lastTickAt = Date.now();
    cdoServiceStatus.ticks += 1;
    try {
      const settings = getSettings();
      if (!settings.enabled) return;
      const now = Date.now();

      for (const m of dueMonitors(listMonitors(), now)) {
        if (stopped) break;
        try {
          const out = await withTimeout(
            checkMonitorNow(m.id, { wakeAgent: (msg) => wakeCdoAgent(settings.agentId, msg) }),
            6 * 60_000,
            () => {
              throw new Error("check exceeded 6 min (skipped this round)");
            },
          );
          if (out.events.length) opts.log.info(`cdo: ${m.name}: ${out.events.join(", ")}`);
        } catch (err) {
          cdoServiceStatus.lastError = `${m.name}: ${String(err)}`;
          opts.log.warn(`cdo: monitor ${m.name} check failed: ${String(err)}`);
        }
      }

      if (
        listRequests({ open: true }).length > 0 &&
        now - (settings.lastWatchdogAt ?? 0) >= WATCHDOG_EVERY_MS
      ) {
        try {
          const actions = await withTimeout(runWatchdogPass(now), 5 * 60_000, () => []);
          for (const a of actions)
            opts.log.info(`cdo watchdog: ${a.kind} ${a.requestId}: ${a.detail.slice(0, 200)}`);
        } catch (err) {
          opts.log.warn(`cdo: watchdog pass failed: ${String(err)}`);
        }
      }

      const today = localDayKey(now);
      const hasWork = listMonitors().length > 0 || listRequests().length > 0;
      if (
        settings.briefEnabled &&
        hasWork &&
        new Date(now).getHours() >= settings.briefHour &&
        settings.lastBriefDay !== today
      ) {
        updateSettings({ lastBriefDay: today }); // claim first: never double-send
        try {
          const brief = await withTimeout(sendDailyBrief(), 2 * 60_000, () => {
            throw new Error("brief send exceeded 2 min");
          });
          opts.log.info(
            `cdo: daily brief ${brief.id} sent=${brief.sent}${brief.sendError ? ` (${brief.sendError})` : ""}`,
          );
        } catch (err) {
          opts.log.warn(`cdo: daily brief failed: ${String(err)}`);
        }
      }
    } finally {
      running = false;
    }
  };

  const first = setTimeout(() => void tick(), 15_000);
  const timer = setInterval(() => void tick(), opts.tickMs ?? TICK_MS);
  first.unref?.();
  timer.unref?.();
  opts.log.info("cdo: service started (monitors, ledger watchdog, daily brief)");
  cdoServiceStatus.running = true;
  cdoServiceStatus.startedAt = Date.now();
  return {
    stop: () => {
      stopped = true;
      cdoServiceStatus.running = false;
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
