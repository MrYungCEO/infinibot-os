import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  electronAccelerator,
  findBindConflict,
  formatHotkey,
  hyprBindSpec,
  hyprModmask,
  normalizeHotkey,
  parseHotkey,
} from "./hotkey.js";
import {
  findHyprlandInstance,
  findWaylandDisplay,
  resolveDesktopSessionEnv,
} from "./session-env.js";
import {
  DEFAULT_ORB_SETTINGS,
  defaultOrbHotkey,
  loadOrbSettings,
  mergeOrbSettings,
  saveOrbSettings,
} from "./settings.js";

describe("orb hotkeys", () => {
  it("parses and normalizes accelerators", () => {
    expect(parseHotkey("Super+Space")).toEqual({ mods: ["SUPER"], key: "SPACE" });
    expect(parseHotkey("shift+super+x")).toEqual({ mods: ["SUPER", "SHIFT"], key: "X" });
    expect(normalizeHotkey("ctrl + alt + o")).toBe("Ctrl+Alt+O");
    expect(normalizeHotkey("Meta+F5")).toBe("Super+F5");
    expect(formatHotkey(parseHotkey("Super+Enter"))).toBe("Super+Return");
  });
  it("rejects unsafe or invalid combos", () => {
    expect(() => parseHotkey("")).toThrow();
    expect(() => parseHotkey("Space")).toThrow(/modifier/);
    expect(() => parseHotkey("Shift+A")).toThrow(/Shift alone/);
    expect(() => parseHotkey("Super+A+B")).toThrow(/two keys/);
    expect(() => parseHotkey("Super+Banana")).toThrow(/unsupported/);
  });
  it("maps to Hyprland bind specs and modmasks", () => {
    const h = parseHotkey("Super+Shift+X");
    expect(hyprBindSpec(h)).toBe("SUPER SHIFT, X");
    expect(hyprModmask(h)).toBe(65);
    expect(hyprModmask(parseHotkey("Ctrl+Alt+O"))).toBe(12);
    expect(electronAccelerator(parseHotkey("Super+Space"))).toBe("Super+Space");
  });
  it("detects conflicts with the user's binds but ignores our own", () => {
    const h = parseHotkey("Super+Shift+S");
    const binds = [
      { modmask: 65, key: "S", dispatcher: "exec", arg: 'grim -g "$(slurp)"' },
      { modmask: 65, key: "X", dispatcher: "exec", arg: "python3 /x/orb-shell.py lasso" },
    ];
    expect(findBindConflict(h, binds, "orb-shell.py")?.arg).toContain("grim");
    expect(findBindConflict(parseHotkey("Super+Shift+X"), binds, "orb-shell.py")).toBeNull();
    expect(findBindConflict(parseHotkey("Super+Space"), binds, "orb-shell.py")).toBeNull();
  });
});

describe("orb settings", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orb-settings-"));
  afterEach(() => fs.rmSync(path.join(tmp, "desktop-orb.json"), { force: true }));

  it("is off by default, privacy lists on", () => {
    const s = loadOrbSettings(path.join(tmp, "desktop-orb.json"));
    expect(s.enabled).toBe(false);
    expect(s.screenContext.enabled).toBe(false);
    expect(s.overlays.enabled).toBe(false);
    expect(s.privacy.denyClasses).toContain("keepassxc");
  });
  it("defaults the orb hotkey per OS to a free combo", () => {
    expect(defaultOrbHotkey("linux")).toBe("Super+Space");
    expect(defaultOrbHotkey("darwin")).toBe("Alt+Space");
    expect(defaultOrbHotkey("win32")).toBe("Ctrl+Alt+Space");
    for (const p of ["linux", "darwin", "win32"] as const)
      expect(() => parseHotkey(defaultOrbHotkey(p))).not.toThrow();
  });
  it("validates patches", () => {
    const s = mergeOrbSettings(DEFAULT_ORB_SETTINGS, {
      enabled: true,
      hotkey: "ctrl+alt+space",
      quickActions: ["task", "bogus", "note", "task"],
      screenContext: { enabled: true, maxFps: 99 },
    });
    expect(s.hotkey).toBe("Ctrl+Alt+Space");
    expect(s.quickActions).toEqual(["task", "note"]);
    expect(s.screenContext).toEqual({ enabled: true, maxFps: 2 });
    expect(() => mergeOrbSettings(DEFAULT_ORB_SETTINGS, { lassoHotkey: "Super+Space" })).toThrow(
      /differ/,
    );
    expect(() => mergeOrbSettings(DEFAULT_ORB_SETTINGS, { hotkey: "Space" })).toThrow();
  });
  it("keeps the shared default voice agent + lasso auto-listen", () => {
    expect(DEFAULT_ORB_SETTINGS.voiceAgentId).toBe("main");
    expect(DEFAULT_ORB_SETTINGS.lassoAutoListen).toBe(false);
    const s = mergeOrbSettings(DEFAULT_ORB_SETTINGS, {
      voiceAgentId: " cmo ",
      lassoAutoListen: true,
    });
    expect(s).toMatchObject({ voiceAgentId: "cmo", lassoAutoListen: true });
    expect(() => mergeOrbSettings(DEFAULT_ORB_SETTINGS, { voiceAgentId: "../../etc" })).toThrow();
    expect(mergeOrbSettings(s, { lassoAutoListen: "yes" }).lassoAutoListen).toBe(true);
  });
  it("round-trips through disk (0600) and survives a bad hand edit", () => {
    const file = path.join(tmp, "desktop-orb.json");
    saveOrbSettings(mergeOrbSettings(DEFAULT_ORB_SETTINGS, { enabled: true }), file);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(loadOrbSettings(file).enabled).toBe(true);
    fs.writeFileSync(file, JSON.stringify({ enabled: true, hotkey: "nonsense" }));
    const s = loadOrbSettings(file);
    expect(s.enabled).toBe(true);
    expect(s.hotkey).toBe(DEFAULT_ORB_SETTINGS.hotkey);
  });
});

describe("desktop session env discovery", () => {
  const servers: net.Server[] = [];
  afterEach(() => servers.splice(0).forEach((s) => s.close()));
  const listen = (p: string) =>
    new Promise<void>((resolve) => {
      const s = net.createServer();
      servers.push(s);
      s.listen(p, () => resolve());
    });

  it("finds the live Hyprland instance + wayland socket", async () => {
    const rt = fs.mkdtempSync(path.join("/tmp", "orbrt-"));
    fs.mkdirSync(path.join(rt, "hypr", "dead"), { recursive: true });
    fs.mkdirSync(path.join(rt, "hypr", "live"), { recursive: true });
    await listen(path.join(rt, "hypr", "live", ".socket.sock"));
    await listen(path.join(rt, "wayland-1"));
    expect(findHyprlandInstance(rt)).toBe("live");
    expect(findWaylandDisplay(rt)).toBe("wayland-1");
    expect(resolveDesktopSessionEnv({ XDG_RUNTIME_DIR: rt })).toEqual({
      XDG_RUNTIME_DIR: rt,
      HYPRLAND_INSTANCE_SIGNATURE: "live",
      WAYLAND_DISPLAY: "wayland-1",
    });
    // A stale signature in env is replaced by the live one.
    expect(
      resolveDesktopSessionEnv({ XDG_RUNTIME_DIR: rt, HYPRLAND_INSTANCE_SIGNATURE: "dead" })
        ?.HYPRLAND_INSTANCE_SIGNATURE,
    ).toBe("live");
    fs.rmSync(rt, { recursive: true, force: true });
  });
  it("returns null without a session", () => {
    const rt = fs.mkdtempSync(path.join("/tmp", "orbrt-"));
    expect(resolveDesktopSessionEnv({ XDG_RUNTIME_DIR: rt })).toBeNull();
    fs.rmSync(rt, { recursive: true, force: true });
  });
});
