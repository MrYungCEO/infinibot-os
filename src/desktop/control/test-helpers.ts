/**
 * In-memory DesktopAdapter for tests: a 4-monitor layout and a mutable window list. Records every
 * call so tests can assert exactly what would have hit the desktop.
 */

import type { ScreenMonitor } from "../screen-map.js";
import type { DesktopAdapter, LaunchSpec, PlacePosition, WindowRef } from "./adapter.js";
import { ALL_CAPABILITIES } from "./adapter.js";

/** Sample monitors, logical px (DP-3/DP-4 are 4K at scale 2, DP-5 1080p at 1.33). */
export const OWNER_MONITORS: ScreenMonitor[] = [
  {
    id: "DP-4",
    osIndex: 2,
    make: "LG Electronics",
    model: "LG ULTRAGEAR",
    x: 3840,
    y: 0,
    width: 1920,
    height: 1080,
    scale: 2,
    focused: true,
  },
  {
    id: "HDMI-A-5",
    osIndex: 0,
    make: "AOC",
    model: "27G1G4",
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    scale: 1,
  },
  {
    id: "DP-5",
    osIndex: 3,
    make: "LG Electronics",
    model: "LG ULTRAGEAR",
    x: 5760,
    y: 0,
    width: 1440,
    height: 810,
    scale: 1.33,
  },
  {
    id: "DP-3",
    osIndex: 1,
    make: "ASUSTek COMPUTER INC",
    model: "ASUS VG289",
    x: 1920,
    y: 0,
    width: 1920,
    height: 1080,
    scale: 2,
  },
];

export type FakeCall = { op: string; args: unknown[] };

export function createFakeDesktopAdapter(
  opts: {
    monitors?: ScreenMonitor[];
    windows?: WindowRef[];
    launchApp?: string;
    failOp?: string;
  } = {},
): DesktopAdapter & { calls: FakeCall[]; windowsNow: WindowRef[] } {
  const monitors = opts.monitors ?? OWNER_MONITORS;
  const state = { windows: [...(opts.windows ?? [])], seq: 100 };
  const calls: FakeCall[] = [];
  const rec = (op: string, ...args: unknown[]) => {
    calls.push({ op, args });
    if (opts.failOp === op) throw new Error(`${op} failed`);
  };
  const find = (w: WindowRef) => state.windows.find((x) => x.id === w.id);
  const monRect = (m: ScreenMonitor) => ({ x: m.x, y: m.y, width: m.width, height: m.height });
  return {
    platform: "hyprland",
    supported: true,
    capabilities: ALL_CAPABILITIES,
    calls,
    get windowsNow() {
      return state.windows;
    },
    async monitors() {
      return monitors;
    },
    async listWindows() {
      return [...state.windows];
    },
    async windowRect(w) {
      return find(w)?.rect;
    },
    async screenshot(o = {}) {
      rec("screenshot", o);
      return { path: "/tmp/fake.png" };
    },
    async launch(spec: LaunchSpec, o) {
      rec("launch", spec, o);
      const mon = o.monitor ?? monitors.find((m) => m.focused) ?? monitors[0];
      const w: WindowRef = {
        id: `0x${(++state.seq).toString(16)}`,
        app: opts.launchApp ?? spec.command.split("/").pop()!,
        title: spec.label,
        monitorId: mon.id,
        rect: monRect(mon),
        focused: true,
        maximized: true,
      };
      for (const x of state.windows) x.focused = false;
      state.windows.unshift(w);
      return { window: { ...w }, pid: 4242 };
    },
    async focus(w) {
      rec("focus", w.id);
    },
    async maximize(w) {
      rec("maximize", w.id);
      const x = find(w);
      if (x) x.maximized = true;
    },
    async fullscreen(w) {
      rec("fullscreen", w.id);
    },
    async minimize(w) {
      rec("minimize", w.id);
    },
    async close(w) {
      rec("close", w.id);
      state.windows = state.windows.filter((x) => x.id !== w.id);
    },
    async moveToMonitor(w, m, position: PlacePosition) {
      rec("moveToMonitor", w.id, m.id, position);
      const x = find(w);
      if (x) {
        x.monitorId = m.id;
        x.rect = monRect(m);
      }
    },
    async clickAt(x, y, o) {
      rec("clickAt", x, y, o);
    },
    async typeText(t) {
      rec("typeText", t);
    },
    async key(k) {
      rec("key", k);
    },
    async scroll(o) {
      rec("scroll", o);
    },
  };
}
