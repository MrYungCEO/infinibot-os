/**
 * Hyprland desktop action adapter — hyprctl IPC (the same transport the
 * hyprland_* agent tools use). Every action is ONE `hyprctl --batch` call
 * (~10 ms), so a voice command lands in well under a second; only launch
 * waits for the new window to map.
 */

import type { ScreenMonitor } from "../screen-map.js";
import type { HyprMonitor, HyprWindow } from "../backends/hyprland/ipc.js";
import {
  ALL_CAPABILITIES,
  parseKeyChord,
  type DesktopAdapter,
  type LaunchSpec,
  type MouseButton,
  type PlacePosition,
  type Rect,
  type WindowRef,
} from "./adapter.js";

export interface HyprlandIpc {
  listMonitors(): Promise<HyprMonitor[]>;
  listClients(): Promise<HyprWindow[]>;
  batchDispatch(commands: string[]): Promise<string>;
  /** Spawn a command detached; returns its pid. */
  spawn(command: string, args: string[]): number | undefined;
  /** grim capture (geometry = global layout px, output = monitor name). */
  capture(out: string, opts: { geometry?: Rect; output?: string }): Promise<void>;
  /** Layout-independent typing (wl-copy + paste, wtype fallback). */
  typeText(text: string, windowAddress?: string): Promise<void>;
  /** Run a helper binary and wait (ydotool for the wheel). */
  run(command: string, args: string[]): Promise<void>;
}

async function defaultIpc(): Promise<HyprlandIpc> {
  const [ipc, { spawn, execFile }, capture, input] = await Promise.all([
    import("../backends/hyprland/ipc.js"),
    import("node:child_process"),
    import("../backends/hyprland/capture.js"),
    import("../backends/hyprland/input.js"),
  ]);
  return {
    listMonitors: ipc.listMonitors,
    listClients: ipc.listClients,
    batchDispatch: ipc.batchDispatch,
    spawn: (command, args) => {
      const child = spawn(command, args, { detached: true, stdio: "ignore" });
      child.on("error", () => undefined);
      child.unref();
      return child.pid;
    },
    capture: (out, opts) =>
      capture.grim(out, {
        ...(opts.geometry ? { geometry: opts.geometry } : {}),
        ...(opts.output ? { output: opts.output } : {}),
      }),
    typeText: async (text, windowAddress) => {
      await input.typeText(text, windowAddress ? { windowAddress } : undefined);
    },
    run: (command, args) =>
      new Promise((resolve, reject) => {
        execFile(command, args, { timeout: 5_000 }, (err) => {
          if (!err) return resolve();
          const code = (err as NodeJS.ErrnoException).code;
          reject(
            code === "ENOENT"
              ? new Error(`${command} is not installed (needed for this input on Hyprland)`)
              : err,
          );
        });
      }),
  };
}

/** Hyprland sendshortcut key names. */
const HYPR_KEYS: Record<string, string> = {
  enter: "Return",
  escape: "Escape",
  tab: "Tab",
  space: "space",
  backspace: "BackSpace",
  delete: "Delete",
  home: "Home",
  end: "End",
  pageup: "Prior",
  pagedown: "Next",
  left: "Left",
  right: "Right",
  up: "Up",
  down: "Down",
  insert: "Insert",
};

/** "ctrl+shift+t" → "CTRL SHIFT,t" (sendshortcut MODS,KEY). */
export function hyprShortcut(combo: string): string {
  const { mods, key } = parseKeyChord(combo);
  const k = HYPR_KEYS[key] ?? (/^f\d{1,2}$/.test(key) ? key.toUpperCase() : key);
  return `${mods.map((m) => m.toUpperCase()).join(" ")},${k}`;
}

const BUTTON_CODE: Record<MouseButton, string> = {
  left: "mouse:272",
  right: "mouse:273",
  middle: "mouse:274",
};

/** "0x55aabb" (Hyprland pads inconsistently across versions). */
function addr(a: string): string {
  const s = String(a).trim().toLowerCase();
  return s.startsWith("0x") ? s : `0x${s}`;
}

export function hyprMonitorToScreen(m: HyprMonitor): ScreenMonitor {
  const scale = m.scale && m.scale > 0 ? m.scale : 1;
  const rotated = m.transform === 1 || m.transform === 3 || m.transform === 5 || m.transform === 7;
  const pw = rotated ? m.height : m.width;
  const ph = rotated ? m.width : m.height;
  return {
    id: m.name,
    osIndex: m.id,
    ...(m.make ? { make: m.make } : {}),
    ...(m.model ? { model: m.model } : {}),
    ...(m.description ? { description: m.description } : {}),
    x: m.x,
    y: m.y,
    width: Math.round(pw / scale),
    height: Math.round(ph / scale),
    scale,
    focused: !!m.focused,
  };
}

export function hyprWindowToRef(w: HyprWindow, monitorNames: Map<number, string>): WindowRef {
  const fs = typeof w.fullscreen === "boolean" ? (w.fullscreen ? 2 : 0) : (w.fullscreen ?? 0);
  return {
    id: addr(w.address),
    app: String(w.class || w.initialClass || "").toLowerCase(),
    title: w.title ?? "",
    pid: w.pid,
    monitorId: monitorNames.get(w.monitor),
    rect: { x: w.at[0], y: w.at[1], width: w.size[0], height: w.size[1] },
    focused: w.focusHistoryID === 0,
    minimized: String(w.workspace?.name ?? "").startsWith("special:minimized"),
    maximized: fs === 1,
  };
}

export function createHyprlandAdapter(ipcIn?: HyprlandIpc): DesktopAdapter {
  let ipcP: Promise<HyprlandIpc> | null = ipcIn ? Promise.resolve(ipcIn) : null;
  const ipc = () => (ipcP ??= defaultIpc());
  const target = (w: WindowRef) => `address:${addr(w.id)}`;

  async function rawClients(): Promise<HyprWindow[]> {
    return (await (await ipc()).listClients()).filter((c) => c.mapped !== false);
  }

  async function snapshot(): Promise<{ monitors: HyprMonitor[]; windows: WindowRef[] }> {
    const i = await ipc();
    const [monitors, clients] = await Promise.all([i.listMonitors(), rawClients()]);
    const names = new Map(monitors.map((m) => [m.id, m.name]));
    const windows = clients
      .filter((c) => {
        const minimized = String(c.workspace?.name ?? "").startsWith("special:minimized");
        return minimized || (!c.hidden && (c.workspace?.id ?? 0) >= 0);
      })
      .sort((a, b) => (a.focusHistoryID ?? 999) - (b.focusHistoryID ?? 999))
      .map((c) => hyprWindowToRef(c, names));
    return { monitors, windows };
  }

  async function fullscreenState(w: WindowRef): Promise<number> {
    const c = (await rawClients()).find((x) => addr(x.address) === addr(w.id));
    if (!c) return 0;
    return typeof c.fullscreen === "boolean" ? (c.fullscreen ? 2 : 0) : (c.fullscreen ?? 0);
  }

  /** Unhide a "minimized" window onto the active workspace of its monitor. */
  function restoreCmds(w: WindowRef): string[] {
    return w.minimized ? [`movetoworkspacesilent e+0,${target(w)}`] : [];
  }

  function halfRect(m: HyprMonitor, side: "left" | "right") {
    const s = hyprMonitorToScreen(m);
    const half = Math.floor(s.width / 2);
    return { x: side === "left" ? s.x : s.x + half, y: s.y, width: half, height: s.height };
  }

  async function monitorByName(id: string): Promise<HyprMonitor | undefined> {
    return (await (await ipc()).listMonitors()).find((m) => m.name === id);
  }

  const adapter: DesktopAdapter = {
    platform: "hyprland",
    supported: true,
    capabilities: ALL_CAPABILITIES,
    async monitors() {
      return (await (await ipc()).listMonitors()).map(hyprMonitorToScreen);
    },
    async listWindows() {
      return (await snapshot()).windows;
    },
    async launch(spec: LaunchSpec, opts) {
      const i = await ipc();
      const before = new Set((await rawClients()).map((c) => addr(c.address)));
      const pid = i.spawn(spec.command, spec.args);
      if (!pid) return { note: `could not start ${spec.label}` };
      const deadline = Date.now() + (opts.timeoutMs ?? 8_000);
      let found: HyprWindow | undefined;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 80));
        try {
          const clients = await rawClients();
          const fresh = clients.filter((c) => !before.has(addr(c.address)));
          found =
            fresh.find((c) => c.pid === pid) ??
            fresh.find((c) => (spec.matchApp ? spec.matchApp.test(c.class ?? "") : true));
          if (found) break;
        } catch {
          /* transient */
        }
      }
      if (!found) return { pid, note: `${spec.label} started but no window appeared yet` };
      const monitors = await i.listMonitors();
      const names = new Map(monitors.map((m) => [m.id, m.name]));
      let ref = hyprWindowToRef(found, names);
      if (opts.monitor) {
        const mon = monitors.find((m) => m.name === opts.monitor!.id);
        if (mon) await adapter.moveToMonitor(ref, opts.monitor, opts.position ?? "maximized");
        ref = { ...ref, monitorId: opts.monitor.id };
      }
      return { window: ref, pid };
    },
    async focus(w) {
      await (await ipc()).batchDispatch([...restoreCmds(w), `focuswindow ${target(w)}`]);
    },
    async maximize(w) {
      const fs = await fullscreenState(w);
      const cmds = [...restoreCmds(w), `focuswindow ${target(w)}`];
      if (fs === 2) cmds.push("fullscreenstate 0 0");
      if (fs !== 1) cmds.push("fullscreen 1");
      await (await ipc()).batchDispatch(cmds);
    },
    async fullscreen(w) {
      const fs = await fullscreenState(w);
      const cmds = [...restoreCmds(w), `focuswindow ${target(w)}`];
      if (fs !== 2) cmds.push("fullscreen 0");
      await (await ipc()).batchDispatch(cmds);
    },
    async minimize(w) {
      // Hyprland has no minimize: park it on a special workspace (restorable by focus).
      await (await ipc()).batchDispatch([`movetoworkspacesilent special:minimized,${target(w)}`]);
    },
    async close(w) {
      await (await ipc()).batchDispatch([`closewindow ${target(w)}`]);
    },
    async moveToMonitor(w, monitor, position: PlacePosition) {
      const mon = await monitorByName(monitor.id);
      if (!mon) throw new Error(`monitor ${monitor.id} is not connected`);
      const fs = await fullscreenState(w);
      const cmds = [...restoreCmds(w)];
      // `movewindow mon:` is ignored for a fullscreen window: leave fullscreen first.
      if (fs !== 0) cmds.push(`focuswindow ${target(w)}`, "fullscreenstate 0 0");
      if (w.monitorId !== monitor.id) cmds.push(`movewindow mon:${mon.name},${target(w)}`);
      cmds.push(`focuswindow ${target(w)}`);
      if (position === "maximized") cmds.push("fullscreen 1");
      else if (position === "left-half" || position === "right-half") {
        const r = halfRect(mon, position === "left-half" ? "left" : "right");
        cmds.push(
          "setfloating",
          `movewindowpixel exact ${r.x} ${r.y},${target(w)}`,
          `resizewindowpixel exact ${r.width} ${r.height},${target(w)}`,
        );
      } else if (fs === 1) cmds.push("fullscreen 1");
      await (await ipc()).batchDispatch(cmds);
    },
    async windowRect(w): Promise<Rect | undefined> {
      const c = (await rawClients()).find((x) => addr(x.address) === addr(w.id));
      return c ? { x: c.at[0], y: c.at[1], width: c.size[0], height: c.size[1] } : undefined;
    },
    async screenshot(opts = {}) {
      const out =
        opts.out ??
        (await import("node:path")).join(
          (await import("node:os")).tmpdir(),
          `ib-desk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`,
        );
      let region = opts.region;
      let output: string | undefined;
      if (!region && opts.monitorId) {
        const mon = (await (await ipc()).listMonitors()).find((m) => m.name === opts.monitorId);
        if (!mon) throw new Error(`monitor ${opts.monitorId} is not connected`);
        output = mon.name;
        const s = hyprMonitorToScreen(mon);
        region = { x: s.x, y: s.y, width: s.width, height: s.height };
      }
      await (
        await ipc()
      ).capture(out, {
        ...(opts.region ? { geometry: opts.region } : {}),
        ...(output ? { output } : {}),
      });
      return { path: out, ...(region ? { region } : {}) };
    },
    async clickAt(x, y, opts = {}) {
      const code = BUTTON_CODE[opts.button ?? "left"];
      const cmds = [
        `movecursor ${Math.round(x)} ${Math.round(y)}`,
        `sendshortcut ,${code},activewindow`,
      ];
      if (opts.double) cmds.push(`sendshortcut ,${code},activewindow`);
      await (await ipc()).batchDispatch(cmds);
    },
    async typeText(text, opts = {}) {
      await (await ipc()).typeText(text, opts.window ? addr(opts.window.id) : undefined);
    },
    async key(combo, opts = {}) {
      const where = opts.window ? `address:${addr(opts.window.id)}` : "activewindow";
      await (await ipc()).batchDispatch([`sendshortcut ${hyprShortcut(combo)},${where}`]);
    },
    async scroll(opts) {
      const i = await ipc();
      if (typeof opts.x === "number" && typeof opts.y === "number")
        await i.batchDispatch([`movecursor ${Math.round(opts.x)} ${Math.round(opts.y)}`]);
      // Hyprland has no wheel dispatcher: ydotool (uinput) emits REL_WHEEL.
      const dy = Math.round(opts.dy ?? 0);
      const dx = Math.round(opts.dx ?? 0);
      if (dy || dx)
        await i.run("ydotool", ["mousemove", "--wheel", "-x", String(dx), "-y", String(-dy)]);
    },
  };
  return adapter;
}

/** @deprecated alias. */
export const createHyprlandActionAdapter = createHyprlandAdapter;
