import { describe, expect, it } from "vitest";

import type { HyprMonitor, HyprWindow } from "../backends/hyprland/ipc.js";
import { buildScreenMap } from "../screen-map.js";
import { detectDesktopAdapter, parseKeyChord } from "./adapter.js";
import { createHyprlandAdapter, hyprShortcut, type HyprlandIpc } from "./hyprland.js";
import { createMacosAdapter } from "./macos.js";
import { createWindowsAdapter, displayNumber, type WinBridge } from "./windows.js";

// ── Hyprland (mocked hyprctl IPC) ─────────────────────────────────────────────

const hyprMonitors: HyprMonitor[] = [
  {
    id: 0,
    name: "HDMI-A-5",
    make: "AOC",
    model: "27G1G4",
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    scale: 1,
    focused: false,
  },
  {
    id: 1,
    name: "DP-3",
    make: "ASUSTek COMPUTER INC",
    model: "ASUS VG289",
    x: 1920,
    y: 0,
    width: 3840,
    height: 2160,
    scale: 2,
    focused: false,
  },
  {
    id: 2,
    name: "DP-4",
    make: "LG Electronics",
    model: "LG ULTRAGEAR",
    x: 3840,
    y: 0,
    width: 3840,
    height: 2160,
    scale: 2,
    focused: true,
  },
  {
    id: 3,
    name: "DP-5",
    make: "LG Electronics",
    model: "LG ULTRAGEAR",
    x: 5760,
    y: 0,
    width: 1920,
    height: 1080,
    scale: 1.33,
    focused: false,
  },
];

const client = (over: Partial<HyprWindow>): HyprWindow => ({
  address: "0xabc",
  mapped: true,
  hidden: false,
  at: [3850, 10],
  size: [1900, 1060],
  workspace: { id: 3, name: "3" },
  floating: false,
  pseudo: false,
  monitor: 2,
  class: "google-chrome",
  title: "Google Calendar",
  pid: 11,
  xwayland: false,
  pinned: false,
  fullscreen: 0,
  focusHistoryID: 0,
  ...over,
});

function fakeIpc(clients: HyprWindow[]) {
  const batches: string[][] = [];
  const spawned: Array<[string, string[]]> = [];
  const ran: Array<[string, string[]]> = [];
  const ipc: HyprlandIpc = {
    listMonitors: async () => hyprMonitors,
    listClients: async () => clients,
    batchDispatch: async (c) => {
      batches.push(c);
      return "ok";
    },
    spawn: (cmd, args) => {
      spawned.push([cmd, args]);
      clients.unshift(client({ address: "0xnew", pid: 999, monitor: 0, focusHistoryID: 0 }));
      return 999;
    },
    capture: async () => {},
    typeText: async () => {},
    run: async (c, a) => {
      ran.push([c, a]);
    },
  };
  return { ipc, batches, spawned, ran };
}

describe("Hyprland adapter", () => {
  it("reports monitors in logical px so the canonical map is left-to-right", async () => {
    const { ipc } = fakeIpc([]);
    const mons = await createHyprlandAdapter(ipc).monitors();
    expect(mons.find((m) => m.id === "DP-3")).toMatchObject({
      width: 1920,
      height: 1080,
      osIndex: 1,
    });
    expect(mons.find((m) => m.id === "DP-5")).toMatchObject({ width: 1444, height: 812 });
    expect(buildScreenMap(mons).screens.map((s) => s.id)).toEqual([
      "HDMI-A-5",
      "DP-3",
      "DP-4",
      "DP-5",
    ]);
  });

  it("move to a screen = ONE hyprctl batch (leave fullscreen, move, maximize)", async () => {
    const clients = [client({ fullscreen: 1 })];
    const { ipc, batches } = fakeIpc(clients);
    const a = createHyprlandAdapter(ipc);
    const [w] = await a.listWindows();
    const mons = await a.monitors();
    await a.moveToMonitor(w, mons.find((m) => m.id === "DP-3")!, "maximized");
    expect(batches).toEqual([
      [
        "focuswindow address:0xabc",
        "fullscreenstate 0 0",
        "movewindow mon:DP-3,address:0xabc",
        "focuswindow address:0xabc",
        "fullscreen 1",
      ],
    ]);
  });

  it("maximize is idempotent; minimize parks on special:minimized; close", async () => {
    const clients = [client({ fullscreen: 1 })];
    const { ipc, batches } = fakeIpc(clients);
    const a = createHyprlandAdapter(ipc);
    const [w] = await a.listWindows();
    await a.maximize(w);
    await a.minimize(w);
    await a.close(w);
    expect(batches).toEqual([
      ["focuswindow address:0xabc"],
      ["movetoworkspacesilent special:minimized,address:0xabc"],
      ["closewindow address:0xabc"],
    ]);
  });

  it("launch spawns without a shell and finds the new window", async () => {
    const { ipc, spawned } = fakeIpc([client({ focusHistoryID: 1 })]);
    const a = createHyprlandAdapter(ipc);
    const r = await a.launch(
      {
        command: "google-chrome",
        args: ["--new-window", "https://calendar.google.com"],
        label: "Google Calendar",
      },
      {},
    );
    expect(spawned).toEqual([["google-chrome", ["--new-window", "https://calendar.google.com"]]]);
    expect(r.window).toMatchObject({ id: "0xnew", monitorId: "HDMI-A-5" });
  });

  it("input: click / key chords / wheel", async () => {
    const { ipc, batches, ran } = fakeIpc([]);
    const a = createHyprlandAdapter(ipc);
    await a.clickAt(100.4, 200.6, { double: true });
    await a.key("ctrl+shift+t");
    await a.scroll({ dy: 3, x: 10, y: 20 });
    expect(batches).toEqual([
      [
        "movecursor 100 201",
        "sendshortcut ,mouse:272,activewindow",
        "sendshortcut ,mouse:272,activewindow",
      ],
      ["sendshortcut CTRL SHIFT,t,activewindow"],
      ["movecursor 10 20"],
    ]);
    expect(ran).toEqual([["ydotool", ["mousemove", "--wheel", "-x", "0", "-y", "-3"]]]);
    expect(hyprShortcut("enter")).toBe(",Return");
    expect(hyprShortcut("super+f5")).toBe("SUPER,F5");
  });
});

// ── Windows (mocked PowerShell worker — NOT run on real Windows) ─────────────

function fakeBridge(responses: Record<string, Record<string, unknown>>) {
  const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  const bridge: WinBridge = async (op, args = {}) => {
    calls.push({ op, args });
    return responses[op] ?? {};
  };
  return { bridge, calls };
}

// A mixed-DPI desk where Windows' DISPLAYn order is NOT left-to-right:
// DISPLAY1 (primary 4K @150 %) in the middle, DISPLAY2 to its LEFT, DISPLAY3 right.
const winMonitors = [
  {
    device: "\\\\.\\DISPLAY1",
    x: 0,
    y: 0,
    width: 3840,
    height: 2160,
    dpi: 144,
    scale: 1.5,
    primary: true,
  },
  {
    device: "\\\\.\\DISPLAY2",
    x: -1920,
    y: 0,
    width: 1920,
    height: 1080,
    dpi: 96,
    scale: 1,
    primary: false,
  },
  {
    device: "\\\\.\\DISPLAY3",
    x: 3840,
    y: 0,
    width: 2560,
    height: 1440,
    dpi: 96,
    scale: 1,
    primary: false,
  },
];

describe("Windows adapter (mocked Win32 worker)", () => {
  it("numbers screens left-to-right, not by DISPLAYn; keeps DPI scale", async () => {
    const { bridge } = fakeBridge({ monitors: { monitors: winMonitors } });
    const mons = await createWindowsAdapter(bridge).monitors();
    const map = buildScreenMap(mons);
    expect(map.screens.map((s) => s.id)).toEqual([
      "\\\\.\\DISPLAY2",
      "\\\\.\\DISPLAY1",
      "\\\\.\\DISPLAY3",
    ]);
    expect(map.screens[1]).toMatchObject({ number: 2, main: true, scale: 1.5 });
    expect(displayNumber("\\\\.\\DISPLAY12")).toBe(12);
    const r = await import("../screen-map.js").then((m) =>
      m.resolveScreen(map, "windows display 2"),
    );
    expect(r.ok && r.screen.number).toBe(1);
  });

  it("maps every window op to one worker request", async () => {
    const win = {
      hwnd: "1234",
      pid: 7,
      app: "chrome",
      title: "Calendar",
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      monitor: "\\\\.\\DISPLAY1",
    };
    const { bridge, calls } = fakeBridge({
      windows: { windows: [win] },
      monitors: { monitors: winMonitors },
      launch: { pid: 7, window: win },
      move: { window: { ...win, monitor: "\\\\.\\DISPLAY3" } },
    });
    const a = createWindowsAdapter(bridge);
    const [w] = await a.listWindows();
    expect(w).toMatchObject({ id: "1234", app: "chrome", monitorId: "\\\\.\\DISPLAY1" });
    const mons = await a.monitors();
    await a.focus(w);
    await a.maximize(w);
    await a.minimize(w);
    await a.close(w);
    await a.moveToMonitor(w, mons[2], "left-half");
    const launched = await a.launch(
      {
        command: "chrome.exe",
        args: ["--new-window", "https://calendar.google.com"],
        matchApp: /chrom/i,
        label: "Google Calendar",
      },
      { monitor: mons[2], position: "maximized" },
    );
    expect(launched.window?.monitorId).toBe("\\\\.\\DISPLAY3");
    await a.clickAt(10, 20, { button: "right" });
    await a.typeText("héllo");
    await a.key("ctrl+l");
    await a.scroll({ dy: -2 });
    expect(calls.map((c) => [c.op, c.args])).toEqual([
      ["windows", {}],
      ["monitors", {}],
      ["focus", { hwnd: "1234" }],
      ["maximize", { hwnd: "1234" }],
      ["minimize", { hwnd: "1234" }],
      ["close", { hwnd: "1234" }],
      ["move", { hwnd: "1234", device: "\\\\.\\DISPLAY3", position: "left-half" }],
      [
        "launch",
        {
          command: "chrome.exe",
          args: ["--new-window", "https://calendar.google.com"],
          matchApp: "chrom",
          timeoutMs: 8000,
        },
      ],
      ["move", { hwnd: "1234", device: "\\\\.\\DISPLAY3", position: "maximized" }],
      ["click", { x: 10, y: 20, button: "right", double: false }],
      ["type", { text: "héllo" }],
      ["key", { mods: ["ctrl"], key: "l" }],
      ["scroll", { dy: -2, dx: 0 }],
    ]);
  });

  it("the real worker refuses to start off Windows", async () => {
    if (process.platform === "win32") return;
    const a = createWindowsAdapter();
    await expect(a.monitors()).rejects.toThrow(/only runs on Windows/);
  });
});

describe("platform detection", () => {
  it("picks per OS; macOS and non-Hyprland Linux say why", async () => {
    expect((await detectDesktopAdapter({}, "win32")).platform).toBe("windows");
    const mac = await detectDesktopAdapter({}, "darwin");
    expect(mac).toMatchObject({ platform: "macos", supported: false });
    await expect(mac.listWindows()).rejects.toMatchObject({ code: "DESKTOP_UNSUPPORTED" });
    expect(createMacosAdapter().reason).toMatch(/isn't supported on macOS yet/);
    expect(
      (
        await detectDesktopAdapter(
          { HYPRLAND_INSTANCE_SIGNATURE: "x", XDG_RUNTIME_DIR: "/tmp/none" },
          "linux",
        )
      ).platform,
    ).toBe("hyprland");
    expect((await detectDesktopAdapter({}, "linux")).supported).toBe(false);
  });

  it("parses key chords", () => {
    expect(parseKeyChord("Ctrl+Shift+T")).toEqual({ mods: ["ctrl", "shift"], key: "t" });
    expect(parseKeyChord("cmd+space")).toEqual({ mods: ["super"], key: "space" });
    expect(parseKeyChord("Return")).toEqual({ mods: [], key: "enter" });
    expect(parseKeyChord("alt")).toEqual({ mods: [], key: "alt" });
  });
});
