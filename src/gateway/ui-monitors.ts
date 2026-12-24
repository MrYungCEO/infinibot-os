/**
 * Which monitor is each InfiniBot browser tab on?
 *
 * Browsers on Wayland can't see their global window position, so the gateway
 * asks the compositor instead: every control-UI window title carries its
 * codename ("[Romeo] InfiniBot — Documents"), and `hyprctl clients` lists the
 * monitor of each window by title. Off Hyprland (macOS/Windows/X11, Cloud) the
 * browser-reported screen geometry is used (ui-guide noteUiClientActivity).
 *
 * Best-effort and cached for a few seconds; never throws.
 */

import fs from "node:fs";
import path from "node:path";

import { hyprctl, type HyprMonitor, type HyprWindow } from "../desktop/backends/hyprland/ipc.js";
import { setUiClientMonitor } from "./ui-guide.js";

export interface TabRef {
  connId: string;
  codename: string;
}

export interface TabPlacement {
  monitor: string;
  window: { x: number; y: number; w: number; h: number };
}

/** Pure: tab codename → the compositor window showing `[Codename]` in its title. */
export function matchTabsToWindows(
  tabs: readonly TabRef[],
  windows: readonly Pick<HyprWindow, "title" | "monitor" | "at" | "size" | "mapped" | "hidden">[],
  monitors: readonly Pick<HyprMonitor, "id" | "name">[],
): Map<string, TabPlacement> {
  const out = new Map<string, TabPlacement>();
  const monName = new Map(monitors.map((m) => [m.id, m.name]));
  for (const t of tabs) {
    const tag = `[${t.codename}]`.toLowerCase();
    const hits = windows.filter(
      (w) =>
        w.mapped !== false &&
        !w.hidden &&
        typeof w.title === "string" &&
        w.title.toLowerCase().includes(tag),
    );
    // "[Romeo]" must not match "[Romeo-2]" — includes() on the bracketed tag already guarantees that.
    if (hits.length !== 1) continue;
    const w = hits[0]!;
    const name = monName.get(w.monitor);
    if (!name) continue;
    out.set(t.connId, {
      monitor: name,
      window: { x: w.at?.[0] ?? 0, y: w.at?.[1] ?? 0, w: w.size?.[0] ?? 0, h: w.size?.[1] ?? 0 },
    });
  }
  return out;
}

function hyprInstance(): string | undefined {
  if (process.env.HYPRLAND_INSTANCE_SIGNATURE) return process.env.HYPRLAND_INSTANCE_SIGNATURE;
  const runtime =
    process.env.XDG_RUNTIME_DIR ||
    (typeof process.getuid === "function" ? `/run/user/${process.getuid()}` : "");
  if (!runtime) return undefined;
  try {
    const dir = path.join(runtime, "hypr");
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, ".socket.sock")))
      .map((d) => ({ name: d.name, mtime: fs.statSync(path.join(dir, d.name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    return entries[0]?.name;
  } catch {
    return undefined;
  }
}

let lastRun = 0;
let inflight: Promise<void> | null = null;
let unavailableUntil = 0;
const CACHE_MS = 4000;

/** Refresh monitor placement for the given tabs (cached ~4 s). */
export async function annotateTabMonitors(tabs: readonly TabRef[]): Promise<void> {
  if (!tabs.length || process.platform !== "linux") return;
  const now = Date.now();
  if (now < unavailableUntil || now - lastRun < CACHE_MS) return inflight ?? undefined;
  if (inflight) return inflight;
  lastRun = now;
  const instance = hyprInstance();
  if (!instance) {
    unavailableUntil = now + 60_000;
    return;
  }
  inflight = (async () => {
    try {
      const [windows, monitors] = await Promise.all([
        hyprctl<HyprWindow[]>(["clients"], { json: true, timeoutMs: 800, instance }),
        hyprctl<HyprMonitor[]>(["monitors"], { json: true, timeoutMs: 800, instance }),
      ]);
      const placed = matchTabsToWindows(tabs, windows ?? [], monitors ?? []);
      for (const [connId, p] of placed)
        setUiClientMonitor(connId, p.monitor, p.window, "compositor");
    } catch {
      // No hyprctl / not our session: stop asking for a minute.
      unavailableUntil = Date.now() + 60_000;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/**
 * Pure: the compositor window address for a codename — only when exactly one
 * mapped window shows "[Codename]" in its title (never a guess between two).
 */
export function windowAddressForCodename(
  codename: string,
  windows: readonly Pick<HyprWindow, "address" | "title" | "mapped" | "hidden">[],
): string | undefined {
  const tag = `[${codename}]`.toLowerCase();
  const hits = windows.filter(
    (w) =>
      w.mapped !== false &&
      !w.hidden &&
      typeof w.title === "string" &&
      w.title.toLowerCase().includes(tag),
  );
  return hits.length === 1 ? hits[0]!.address : undefined;
}

/**
 * Raise + focus the desktop window of one tab (Hyprland: focuswindow by exact
 * address). Browsers ignore window.focus() from script, so this is what makes
 * "open X on Romeo" actually bring Romeo to the front. Best-effort.
 */
export async function focusTabWindow(
  codename: string,
): Promise<{ focused: boolean; address?: string; reason?: string }> {
  if (process.platform !== "linux") return { focused: false, reason: "not linux" };
  const instance = hyprInstance();
  if (!instance) return { focused: false, reason: "no compositor" };
  try {
    const windows = await hyprctl<HyprWindow[]>(["clients"], {
      json: true,
      timeoutMs: 800,
      instance,
    });
    const address = windowAddressForCodename(codename, windows ?? []);
    if (!address) return { focused: false, reason: `no single window titled [${codename}]` };
    await hyprctl(["dispatch", "focuswindow", `address:${address}`], { timeoutMs: 800, instance });
    return { focused: true, address };
  } catch (err) {
    return { focused: false, reason: (err as Error).message };
  }
}
