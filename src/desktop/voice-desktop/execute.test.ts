import { beforeEach, describe, expect, it } from "vitest";

import { createFakeDesktopAdapter } from "../control/test-helpers.js";
import { createMacosAdapter } from "../control/macos.js";
import type { WindowRef } from "../control/adapter.js";
import { DEFAULT_DESKTOP_VOICE_SETTINGS } from "../screen-map.js";
import { clearLastWindowsForTests, runDesktopSteps, type OrbActionSignal } from "./execute.js";
import { parseDesktopCommand } from "./intent.js";

const chromeOnLg: WindowRef = {
  id: "0xaaa",
  app: "google-chrome",
  title: "Inbox - Gmail - Google Chrome",
  monitorId: "DP-4",
  rect: { x: 3840, y: 0, width: 1920, height: 1080 },
  focused: true,
};
const kitty: WindowRef = {
  id: "0xbbb",
  app: "kitty",
  title: "~/code",
  monitorId: "HDMI-A-5",
  rect: { x: 0, y: 0, width: 1920, height: 1080 },
};
const infiniUi: WindowRef = {
  id: "0xccc",
  app: "google-chrome",
  title: "InfiniBot Control UI - Google Chrome",
  monitorId: "DP-3",
  focused: true,
};

const steps = (t: string) => parseDesktopCommand(t)!.steps;

function ctx(
  adapter = createFakeDesktopAdapter({ windows: [{ ...chromeOnLg }, { ...kitty }] }),
  ring: OrbActionSignal[] = [],
) {
  return {
    adapter,
    sessionKey: "voice:owner:call-1",
    settings: DEFAULT_DESKTOP_VOICE_SETTINGS,
    os: "linux" as const,
    onAction: (ev: OrbActionSignal) => ring.push(ev),
  };
}

beforeEach(() => clearLastWindowsForTests());

describe("runDesktopSteps — the four benchmark commands in one call", () => {
  it("open → move it to screen 2 → maximize → close, with 'it' tracked across turns", async () => {
    const a = createFakeDesktopAdapter({
      windows: [{ ...infiniUi }, { ...kitty }],
      launchApp: "google-chrome",
    });
    const ring: OrbActionSignal[] = [];
    const c = ctx(a, ring);

    const r1 = await runDesktopSteps(steps("open google calendar in chrome"), c);
    expect(r1).toMatchObject({ status: "done" });
    expect((r1 as { say: string }).say).toMatch(/^Opened Google Calendar in Chrome/);
    const launch = a.calls.find((x) => x.op === "launch")!;
    expect(launch.args[0]).toMatchObject({
      command: "google-chrome",
      args: ["--new-window", "https://calendar.google.com"],
      label: "Google Calendar",
    });
    const calId = a.windowsNow[0].id;

    const r2 = await runDesktopSteps(steps("move it to screen 2"), c);
    expect(r2).toMatchObject({ status: "done", say: "Moved Google Calendar to Screen 2." });
    // Screen 2 = DP-3 (the ASUS), never Hyprland monitor.id 2.
    expect(a.calls.find((x) => x.op === "moveToMonitor")!.args).toEqual([
      calId,
      "DP-3",
      "maximized",
    ]);

    const r3 = await runDesktopSteps(steps("maximize"), c);
    expect(r3).toMatchObject({ status: "done", say: "Maximized Google Calendar." });
    expect(a.calls.filter((x) => x.op === "maximize").map((x) => x.args[0])).toEqual([calId]);

    const r4 = await runDesktopSteps(steps("close it"), c);
    expect(r4).toMatchObject({ status: "done", say: "Closed Google Calendar." });
    expect(a.calls.find((x) => x.op === "close")!.args[0]).toBe(calId);
    // InfiniBot's own window was never touched.
    expect(a.calls.some((x) => x.args.includes("0xccc"))).toBe(false);

    // Orb: start + end per step, the end rings the window.
    expect(ring.filter((e) => e.phase === "start")).toHaveLength(4);
    expect(ring.find((e) => e.label.startsWith("Moving"))?.target).toEqual({
      x: 1920,
      y: 0,
      width: 1920,
      height: 1080,
    });
    expect(ring.filter((e) => e.phase === "end").every((e) => e.target)).toBe(true);
  });

  it("chains steps in one utterance", async () => {
    const a = createFakeDesktopAdapter({ windows: [], launchApp: "google-chrome" });
    const r = await runDesktopSteps(steps("open gmail on the asus and maximize it"), ctx(a));
    expect(r).toMatchObject({
      status: "done",
      say: "Opened Gmail on Screen 2 and maximized Gmail.",
    });
    expect(a.calls.map((x) => x.op)).toEqual(["launch", "maximize"]);
  });
});

describe("resolution", () => {
  it("named windows by app / site alias", async () => {
    const a = createFakeDesktopAdapter({
      windows: [{ ...kitty }, { ...chromeOnLg, focused: false }],
    });
    const r = await runDesktopSteps(steps("move gmail to the asus"), ctx(a));
    expect(r).toMatchObject({ status: "done", say: "Moved Gmail to Screen 2." });
    expect(a.calls[0].args).toEqual(["0xaaa", "DP-3", "maximized"]);
  });

  it("asks which LG instead of guessing", async () => {
    const r = await runDesktopSteps(steps("move chrome to the lg monitor"), ctx());
    expect(r).toMatchObject({
      status: "clarify",
      say: "Which one: Screen 3 (LG ULTRAGEAR) or Screen 4 (LG ULTRAGEAR)?",
    });
  });

  it("'to the left' = the neighbouring screen; past the edge = snap to that half", async () => {
    const a = createFakeDesktopAdapter({ windows: [{ ...chromeOnLg }, { ...kitty }] });
    expect(await runDesktopSteps(steps("move chrome to the left"), ctx(a))).toMatchObject({
      say: "Moved Gmail to Screen 2.",
    });
    const b = createFakeDesktopAdapter({ windows: [{ ...kitty, focused: true }] });
    const r = await runDesktopSteps(steps("move the terminal left"), ctx(b));
    expect(r).toMatchObject({ say: "Snapped the terminal to the left half of Screen 1." });
    expect(b.calls[0].args).toEqual(["0xbbb", "HDMI-A-5", "left-half"]);
  });

  it("'it' with nothing remembered never targets InfiniBot's own UI", async () => {
    const a = createFakeDesktopAdapter({ windows: [{ ...infiniUi }] });
    expect(await runDesktopSteps(steps("close it"), ctx(a))).toMatchObject({
      status: "clarify",
      say: "Which window do you mean?",
    });
    expect(a.calls).toEqual([]);
  });

  it("an unknown target is unresolved (falls back), a known app not open asks", async () => {
    expect(await runDesktopSteps(steps("close the deal"), ctx())).toMatchObject({
      status: "unresolved",
    });
    expect(await runDesktopSteps(steps("close spotify"), ctx())).toMatchObject({
      status: "clarify",
      say: "I don't see spotify open. Want me to open it?",
    });
  });

  it("unknown screen lists the real ones", async () => {
    expect(await runDesktopSteps(steps("move it to screen 7"), ctx())).toMatchObject({
      status: "clarify",
      say: expect.stringMatching(/^I only see 4 screens: Screen 1 \(AOC 27G1G4\)/),
    });
  });

  it("adapter failures are spoken, not thrown", async () => {
    const a = createFakeDesktopAdapter({ windows: [{ ...chromeOnLg }], failOp: "close" });
    expect(await runDesktopSteps(steps("close chrome"), ctx(a))).toMatchObject({
      status: "error",
      say: "That didn't work: close failed.",
    });
  });

  it("macOS: one clear sentence", async () => {
    expect(
      await runDesktopSteps(steps("maximize it"), {
        ...ctx(),
        adapter: createMacosAdapter(),
        os: "macos",
      }),
    ).toEqual({
      status: "error",
      say: "Desktop control isn't supported on macOS yet. It works on Linux with Hyprland and on Windows.",
    });
  });
});
