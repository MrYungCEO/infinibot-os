/**
 * Disk-space guard.
 *
 *   free < alertFreeGb (50)  → Telegram the owner once (re-sent every 6 h while
 *                              it stays low, or at once when it drops into the
 *                              pause band) with the biggest consumers.
 *   free < pauseFreeGb (15)  → the disk janitor runs now, and new coder spawns
 *                              WAIT ("Waiting for disk space …", like the memory
 *                              guard) until space is back, refused after
 *                              queueMaxWaitMinutes (30).
 *
 * The gateway checks every 10 minutes (startDiskMonitor) and on every coder
 * spawn (admitDiskSpawn). Config: agents.defaults.subagents.diskGuard.
 * INFINIBOT_SKIP_DISK_GUARD=1 disables both.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig } from "../../config/config.js";
import type { InfinibotConfig } from "../../config/types.infinibot.js";
import { resolveStateDir } from "../../config/paths.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { fmtBytes, freeBytes } from "./janitor.js";

const log = createSubsystemLogger("disk-guard");

export const DEFAULT_ALERT_FREE_GB = 50;
export const DEFAULT_PAUSE_FREE_GB = 15;
export const DEFAULT_DISK_QUEUE_MAX_WAIT_MINUTES = 30;
export const DISK_MONITOR_INTERVAL_MS = 10 * 60_000;
const REALERT_MS = 6 * 3_600_000;
const JANITOR_KICK_COOLDOWN_MS = 30 * 60_000;
const GB = 1024 ** 3;

export interface DiskGuardSettings {
  alertBytes: number;
  pauseBytes: number;
  queueMaxWaitMs: number;
}

/**
 * Hosted tenant Machines (FLEET_TENANT_ID) have a 1-20 GB volume, so the desktop
 * floors (50 / 15 GB free) would hold EVERY coder spawn in the disk queue there.
 * Their default is relative to the volume instead: alert under 15% free, pause
 * under max(5%, 150 MB). Explicit config still wins.
 */
export function fleetRelativeGuard(totalBytes: number): { alertBytes: number; pauseBytes: number } {
  return {
    alertBytes: Math.round(totalBytes * 0.15),
    pauseBytes: Math.max(Math.round(totalBytes * 0.05), 150 * 1024 * 1024),
  };
}

function volumeTotalBytes(dir: string): number {
  try {
    const st = statfsSync(dir);
    return Number(st.blocks) * Number(st.bsize);
  } catch {
    return 0;
  }
}

export function resolveDiskGuard(
  cfg?: InfinibotConfig,
  env: NodeJS.ProcessEnv = process.env,
): DiskGuardSettings {
  const g = cfg?.agents?.defaults?.subagents?.diskGuard;
  const num = (v: unknown, d: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d;
  if (env.FLEET_TENANT_ID?.trim() && g?.alertFreeGb === undefined && g?.pauseFreeGb === undefined) {
    const total = volumeTotalBytes(resolveStateDir());
    if (total > 0) {
      return {
        ...fleetRelativeGuard(total),
        queueMaxWaitMs: num(g?.queueMaxWaitMinutes, DEFAULT_DISK_QUEUE_MAX_WAIT_MINUTES) * 60_000,
      };
    }
  }
  return {
    alertBytes: num(g?.alertFreeGb, DEFAULT_ALERT_FREE_GB) * GB,
    pauseBytes: num(g?.pauseFreeGb, DEFAULT_PAUSE_FREE_GB) * GB,
    queueMaxWaitMs: num(g?.queueMaxWaitMinutes, DEFAULT_DISK_QUEUE_MAX_WAIT_MINUTES) * 60_000,
  };
}

export type DiskLevel = "ok" | "alert" | "pause";

export function classifyFree(free: number, s: DiskGuardSettings): DiskLevel {
  if (free < 0) return "ok"; // unknown → never block on a guess
  if (s.pauseBytes > 0 && free < s.pauseBytes) return "pause";
  if (s.alertBytes > 0 && free < s.alertBytes) return "alert";
  return "ok";
}

interface AlertState {
  lastAlertAt?: number;
  lastLevel?: DiskLevel;
}

/** Pure: should we Telegram now? */
export function shouldAlert(level: DiskLevel, st: AlertState, now: number): boolean {
  if (level === "ok") return false;
  if (!st.lastAlertAt || st.lastLevel === "ok" || st.lastLevel === undefined) return true;
  if (level === "pause" && st.lastLevel !== "pause") return true; // got worse
  return now - st.lastAlertAt >= REALERT_MS;
}

function statePath(): string {
  return path.join(resolveStateDir(), "disk-janitor", "guard-state.json");
}

function readState(): AlertState {
  try {
    return JSON.parse(readFileSync(statePath(), "utf8")) as AlertState;
  } catch {
    return {};
  }
}

function writeState(s: AlertState): void {
  try {
    mkdirSync(path.dirname(statePath()), { recursive: true });
    writeFileSync(statePath(), JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

/** Biggest consumers, cheap-ish (niced du, bounded). Async: never blocks the gateway. */
export async function topConsumers(limit = 8): Promise<Array<{ path: string; bytes: number }>> {
  const home = os.homedir();
  const roots = [
    path.join(home, "Desktop", "Development"),
    "/tmp",
    path.join(home, ".infinibot"),
    path.join(home, ".claude"),
    path.join(home, ".cache"),
    path.join(home, ".local", "share", "pnpm"),
    path.join(home, "models"),
  ].filter((p) => existsSync(p));
  const out = await new Promise<string>((resolve) => {
    execFile(
      "nice",
      [
        "-n",
        "19",
        "ionice",
        "-c",
        "3",
        "timeout",
        "240",
        "du",
        "-x",
        "--block-size=1",
        "--max-depth=1",
        ...roots,
      ],
      { maxBuffer: 16 * 1024 * 1024 },
      (_err, stdout) => resolve(String(stdout ?? "")),
    );
  });
  const rows = out
    .split("\n")
    .map((l) => l.split("\t"))
    .filter((p) => p.length === 2)
    .map(([b, p]) => ({ path: p, bytes: Number(b) }))
    .filter((r) => Number.isFinite(r.bytes) && !roots.includes(r.path));
  return rows.sort((a, b) => b.bytes - a.bytes).slice(0, limit);
}

export function formatDiskAlert(params: {
  free: number;
  level: DiskLevel;
  settings: DiskGuardSettings;
  top: Array<{ path: string; bytes: number }>;
}): string {
  const head =
    params.level === "pause"
      ? `🛑 Disk almost full: ${fmtBytes(params.free)} free (below ${fmtBytes(params.settings.pauseBytes)}). New coder runs are paused until space is back, and the disk janitor is running now.`
      : `⚠️ Disk getting full: ${fmtBytes(params.free)} free (alert below ${fmtBytes(params.settings.alertBytes)}).`;
  const home = os.homedir();
  const top = params.top.map((t) => `• ${fmtBytes(t.bytes)}  ${t.path.replace(home, "~")}`);
  return [
    head,
    "",
    "Biggest folders:",
    ...top,
    "",
    "Janitor log: ~/.infinibot/disk-janitor/last-run.json",
  ].join("\n");
}

async function sendOwnerTelegram(text: string): Promise<boolean> {
  if (process.env.INFINIBOT_SKIP_CHANNELS === "1") return false;
  try {
    const cfg = loadConfig();
    const { resolveOwnerTelegramChatId } = await import("../../telegram/owner-chat.js");
    const { resolveAlertChatId } = await import("../alert-channels.js");
    const chatId = resolveAlertChatId(
      "reliability",
      resolveOwnerTelegramChatId(cfg.channels?.telegram),
    );
    if (!chatId) return false;
    const { sendMessageTelegram } = await import("../../telegram/send.js");
    await sendMessageTelegram(chatId, text, {});
    return true;
  } catch (err) {
    log.warn("disk alert telegram failed", { err: String(err) });
    return false;
  }
}

let lastJanitorKick = 0;

/** Start the janitor now (systemd unit if installed, else a detached node child). */
export function kickJanitor(reason: string, now = Date.now()): boolean {
  if (now - lastJanitorKick < JANITOR_KICK_COOLDOWN_MS) return false;
  lastJanitorKick = now;
  try {
    const unit = path.join(
      os.homedir(),
      ".config",
      "systemd",
      "user",
      "infinibot-disk-janitor.service",
    );
    if (existsSync(unit)) {
      spawn("systemctl", ["--user", "start", "--no-block", "infinibot-disk-janitor.service"], {
        stdio: "ignore",
        detached: true,
      }).unref();
    } else {
      const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "janitor-cli.js");
      // Strictly limit automatic low-disk cleanup to InfiniBot-owned tmp & logs only.
      spawn(process.execPath, [cli, "--steps", "tmp,logs", "--reason", reason], {
        stdio: "ignore",
        detached: true,
      }).unref();
    }
    log.warn("low disk: janitor started", { reason });
    return true;
  } catch (err) {
    log.warn("janitor kick failed", { err: String(err) });
    return false;
  }
}

export function resetDiskGuardForTest(): void {
  lastJanitorKick = 0;
  diskQueue.length = 0;
}

export interface DiskCheckDeps {
  readFree?: () => number;
  settings?: DiskGuardSettings;
  now?: number;
  send?: (text: string) => Promise<boolean>;
  top?: () => Promise<Array<{ path: string; bytes: number }>>;
  kick?: (reason: string) => boolean;
  state?: { read: () => AlertState; write: (s: AlertState) => void };
}

/** One monitor tick: alert + janitor kick as needed. Returns what happened. */
export async function checkDiskAndAlert(
  deps: DiskCheckDeps = {},
): Promise<{ level: DiskLevel; free: number; alerted: boolean; kicked: boolean }> {
  const settings = deps.settings ?? resolveDiskGuard(safeConfig());
  const free = (deps.readFree ?? (() => freeBytes(resolveStateDir())))();
  const level = classifyFree(free, settings);
  const now = deps.now ?? Date.now();
  const store = deps.state ?? { read: readState, write: writeState };
  const st = store.read();
  let kicked = false;
  if (level === "pause") kicked = (deps.kick ?? kickJanitor)("disk-below-pause-floor");
  let alerted = false;
  if (shouldAlert(level, st, now)) {
    const top = await (deps.top ?? topConsumers)().catch(() => []);
    alerted = await (deps.send ?? sendOwnerTelegram)(
      formatDiskAlert({ free, level, settings, top }),
    );
    store.write({
      lastAlertAt: alerted ? now : st.lastAlertAt,
      lastLevel: alerted ? level : st.lastLevel,
    });
  } else if (level === "ok" && st.lastLevel && st.lastLevel !== "ok") {
    store.write({ lastAlertAt: st.lastAlertAt, lastLevel: "ok" });
  }
  return { level, free, alerted, kicked };
}

function safeConfig(): InfinibotConfig | undefined {
  try {
    return loadConfig();
  } catch {
    return undefined;
  }
}

let monitor: ReturnType<typeof setInterval> | null = null;

export function startDiskMonitor(): void {
  if (monitor || process.env.INFINIBOT_SKIP_DISK_GUARD === "1") return;
  const tick = () => {
    void checkDiskAndAlert().catch((err) => log.warn("disk check failed", { err: String(err) }));
  };
  setTimeout(tick, 60_000).unref?.();
  monitor = setInterval(tick, DISK_MONITOR_INTERVAL_MS);
  monitor.unref?.();
}

// ── Spawn admission ─────────────────────────────────────────────────────────

export interface DiskQueueStatus {
  state: "waiting";
  position: number;
  freeBytes: number;
  needBytes: number;
  message: string;
}

export interface DiskAdmissionRefusal {
  code: "disk_full";
  message: string;
  freeBytes: number;
  needBytes: number;
}

const diskQueue: Array<{ since: number }> = [];

export function getDiskAdmissionQueue(): Array<{ position: number; waitingMs: number }> {
  const now = Date.now();
  return diskQueue.map((w, i) => ({ position: i + 1, waitingMs: now - w.since }));
}

export function formatDiskQueueStatus(position: number, free: number, need: number): string {
  return `Waiting for disk space, position ${position}: the coder run starts by itself once space is freed (${fmtBytes(free)} free, needs ${fmtBytes(need)}). The disk janitor is cleaning up now.`;
}

export interface DiskAdmissionDeps {
  readFree?: () => number;
  settings?: DiskGuardSettings;
  onQueued?: (s: DiskQueueStatus) => void;
  signal?: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  pollMs?: number;
  kick?: (reason: string) => boolean;
  alert?: () => Promise<unknown>;
  env?: NodeJS.ProcessEnv;
}

/** Null = go ahead. Below the pause floor the spawn waits; refused after the max wait. */
export async function admitDiskSpawn(
  deps: DiskAdmissionDeps = {},
): Promise<DiskAdmissionRefusal | null> {
  const env = deps.env ?? process.env;
  if (env.INFINIBOT_SKIP_DISK_GUARD === "1") return null;
  const settings = deps.settings ?? resolveDiskGuard(safeConfig());
  const readFree = deps.readFree ?? (() => freeBytes(resolveStateDir()));
  let free = readFree();
  if (classifyFree(free, settings) !== "pause") return null;
  (deps.kick ?? kickJanitor)("coder-spawn-low-disk");
  void (deps.alert ?? (() => checkDiskAndAlert()))().catch(() => {});
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = deps.pollMs ?? 20_000;
  const entry = { since: now() };
  diskQueue.push(entry);
  const until = now() + settings.queueMaxWaitMs;
  let lastPos = -1;
  try {
    while (now() < until) {
      if (deps.signal?.aborted) {
        return {
          code: "disk_full",
          message: "Stopped waiting for disk space: the coder run was cancelled.",
          freeBytes: free,
          needBytes: settings.pauseBytes,
        };
      }
      const pos = diskQueue.indexOf(entry) + 1;
      if (pos !== lastPos) {
        lastPos = pos;
        deps.onQueued?.({
          state: "waiting",
          position: pos,
          freeBytes: free,
          needBytes: settings.pauseBytes,
          message: formatDiskQueueStatus(pos, free, settings.pauseBytes),
        });
      }
      await sleep(pollMs);
      free = readFree();
      if (classifyFree(free, settings) !== "pause") return null;
    }
  } finally {
    const i = diskQueue.indexOf(entry);
    if (i >= 0) diskQueue.splice(i, 1);
  }
  return {
    code: "disk_full",
    message: `Not starting the coder run: only ${fmtBytes(free)} of disk space is free (the floor is ${fmtBytes(settings.pauseBytes)}), even after waiting ${Math.round(settings.queueMaxWaitMs / 60_000)} min for the janitor. Free space (old worktrees, /tmp builds, docker images), then try again. Change the floor with agents.defaults.subagents.diskGuard.pauseFreeGb (0 turns it off).`,
    freeBytes: free,
    needBytes: settings.pauseBytes,
  };
}

export function diskQueueReporter(
  onUpdate:
    | ((partial: { content: Array<{ type: "text"; text: string }>; details: unknown }) => void)
    | undefined,
): ((s: DiskQueueStatus) => void) | undefined {
  if (typeof onUpdate !== "function") return undefined;
  return (s) =>
    onUpdate({
      content: [{ type: "text", text: s.message }],
      details: { status: "waiting_for_disk", ...s },
    });
}
