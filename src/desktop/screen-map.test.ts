import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { OWNER_MONITORS } from "./control/test-helpers.js";
import {
  buildScreenMap,
  clearDesktopVoiceSettingsCacheForTests,
  describeScreenMap,
  loadDesktopVoiceSettings,
  mergeDesktopVoiceSettings,
  resolveScreen,
  saveDesktopVoiceSettings,
  DEFAULT_DESKTOP_VOICE_SETTINGS,
} from "./screen-map.js";

const num = (phrase: string, map = buildScreenMap(OWNER_MONITORS)) => {
  const r = resolveScreen(map, phrase);
  return r.ok
    ? r.screen.number
    : r.reason === "ambiguous"
      ? r.candidates.map((s) => s.number)
      : null;
};

describe("canonical screen map (owner's 4 monitors)", () => {
  const map = buildScreenMap(OWNER_MONITORS);

  it("numbers screens left to right by x, whatever order the OS lists them in", () => {
    expect(map.screens.map((s) => `${s.number}:${s.id}`)).toEqual([
      "1:HDMI-A-5",
      "2:DP-3",
      "3:DP-4",
      "4:DP-5",
    ]);
  });

  it("Screen 2 is ALWAYS DP-3 (the ASUS) — never Hyprland monitor.id 2 (DP-4)", () => {
    for (const p of [
      "screen 2",
      "screen two",
      "screen to",
      "the second screen",
      "monitor 2",
      "2",
      "display two",
    ])
      expect(num(p)).toBe(2);
    expect(num("hyprland monitor 2")).toBe(3);
    expect(map.screens[1].id).toBe("DP-3");
  });

  it("answers to make / model / ordinal aliases and reports real ambiguity", () => {
    expect(num("the asus")).toBe(2);
    expect(num("the ASUS monitor")).toBe(2);
    expect(num("vg289")).toBe(2);
    expect(num("aoc")).toBe(1);
    // connector names keep their inner "a" (the article strip must not eat it)
    expect(map.screens[0].aliases).toContain("hdmi-a-5");
    expect(num("HDMI-A-5")).toBe(1);
    expect(num("the lg")).toEqual([3, 4]);
    expect(num("the big LG")).toBe(3);
    expect(num("small lg")).toBe(4);
    expect(num("main")).toBe(1);
    expect(num("left")).toBe(1);
    expect(num("rightmost")).toBe(4);
    expect(num("DP-4")).toBe(3);
    expect(num("screen 7")).toBeNull();
    expect(num("for")).toBeNull();
  });

  it("honours the owner's order, labels, aliases and main screen", () => {
    const custom = buildScreenMap(OWNER_MONITORS, {
      order: ["DP-4", "DP-3"],
      labels: { "DP-5": "Charts" },
      aliases: { "HDMI-A-5": ["the old one"] },
      main: "DP-4",
    });
    expect(custom.custom).toBe(true);
    expect(custom.screens.map((s) => s.id)).toEqual(["DP-4", "DP-3", "HDMI-A-5", "DP-5"]);
    expect(num("charts", custom)).toBe(4);
    expect(num("the old one", custom)).toBe(3);
    expect(num("main", custom)).toBe(1);
    expect(describeScreenMap(custom)).toContain("Screen 4 = Charts (DP-5)");
  });

  it("describes itself in one prompt line every agent gets", () => {
    expect(describeScreenMap(map)).toMatch(
      /^Screens \(canonical, left to right\): Screen 1 = AOC 27G1G4 \(HDMI-A-5, main\); Screen 2 = ASUS VG289 \(DP-3\); Screen 3 = LG ULTRAGEAR \(DP-4\); Screen 4 = LG ULTRAGEAR \(DP-5\)/,
    );
  });
});

describe("desktop-voice.json settings", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-screens-"));
  const file = path.join(dir, "desktop-voice.json");
  afterEach(() => clearDesktopVoiceSettingsCacheForTests());

  it("validates patches", () => {
    expect(() =>
      mergeDesktopVoiceSettings(DEFAULT_DESKTOP_VOICE_SETTINGS, {
        screens: { order: ["DP-3", "DP-3"] },
      }),
    ).toThrow(/duplicate/);
    expect(() =>
      mergeDesktopVoiceSettings(DEFAULT_DESKTOP_VOICE_SETTINGS, { screens: { order: "DP-3" } }),
    ).toThrow();
    expect(() =>
      mergeDesktopVoiceSettings(DEFAULT_DESKTOP_VOICE_SETTINGS, {
        apps: { cal: { url: "javascript:x" } },
      }),
    ).toThrow(/http/);
    const ok = mergeDesktopVoiceSettings(DEFAULT_DESKTOP_VOICE_SETTINGS, {
      screens: {
        labels: { "DP-3": "  Trading  " },
        aliases: { "DP-3": "big one, gamer" },
        main: "DP-3",
      },
      fastPath: false,
    });
    expect(ok.screens.labels).toEqual({ "DP-3": "Trading" });
    expect(ok.screens.aliases).toEqual({ "DP-3": ["big one", "gamer"] });
    expect(ok.fastPath).toBe(false);
  });

  it("persists and reloads", () => {
    saveDesktopVoiceSettings({ screens: { order: ["DP-5"] } }, file);
    clearDesktopVoiceSettingsCacheForTests();
    expect(loadDesktopVoiceSettings(file).screens.order).toEqual(["DP-5"]);
    saveDesktopVoiceSettings({ screens: { order: null } }, file);
    clearDesktopVoiceSettingsCacheForTests();
    expect(loadDesktopVoiceSettings(file).screens.order).toBeUndefined();
  });
});
