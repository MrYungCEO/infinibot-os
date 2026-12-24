import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const state = fs.mkdtempSync(path.join(os.tmpdir(), "orb-share-"));
const prevState = process.env.INFINIBOT_STATE_DIR;
const prevRuntime = process.env.XDG_RUNTIME_DIR;

beforeAll(() => {
  process.env.INFINIBOT_STATE_DIR = state;
  // No Hyprland session here: pill messages become no-ops.
  process.env.XDG_RUNTIME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "orb-rt-"));
});
afterAll(() => {
  process.env.INFINIBOT_STATE_DIR = prevState;
  process.env.XDG_RUNTIME_DIR = prevRuntime;
  fs.rmSync(state, { recursive: true, force: true });
});

const share = await import("./screen-share.js");
const settings = await import("./settings.js");

function setOptIn(on: boolean) {
  settings.saveOrbSettings(
    settings.mergeOrbSettings(settings.DEFAULT_ORB_SETTINGS, { screenContext: { enabled: on } }),
    settings.desktopOrbSettingsPath(state),
  );
}

describe("screen context share", () => {
  afterEach(() => {
    share.__resetScreenShareForTest();
    share.__setScreenShareClockForTest(null);
  });

  it("refuses unless the Setup opt-in is on (off by default)", async () => {
    await expect(share.startScreenShare({ agentId: "cmo" })).rejects.toThrow(
      /Screen context is off/,
    );
    expect(share.currentShare()).toBeNull();
  });

  it("only the agent in the call may look; hint only for that agent", async () => {
    setOptIn(true);
    await share.startScreenShare({ agentId: "cmo", sessionKey: "agent:cmo:contact", label: "CMO" });
    const s = share.currentShare();
    expect(share.shareAllows(s, { sessionKey: "agent:cmo:contact" })).toBe(true);
    expect(share.shareAllows(s, { sessionKey: "agent:cmo:voice:call-1" })).toBe(true);
    expect(share.shareAllows(s, { sessionKey: "agent:pm:contact" })).toBe(false);
    expect(share.shareAllows(s, {})).toBe(false);
    expect(share.screenContextHint({ agentId: "cmo" })).toMatch(/desktop_screen/);
    expect(share.screenContextHint({ agentId: "pm" })).toBeNull();
    await expect(share.lookAtScreen({ sessionKey: "agent:pm:contact" })).rejects.toThrow(
      /shared with CMO/,
    );
    await share.stopScreenShare();
    await expect(share.lookAtScreen({ sessionKey: "agent:cmo:contact" })).rejects.toThrow(
      /not sharing/,
    );
  });

  it("expires after 30 minutes", async () => {
    setOptIn(true);
    let now = 1_000_000;
    share.__setScreenShareClockForTest(() => now);
    await share.startScreenShare({ agentId: "main" });
    expect(share.currentShare()).not.toBeNull();
    now += share.SHARE_MAX_MS + 1;
    expect(share.currentShare()).toBeNull();
  });

  it("maps image pixels of the last look to global screen pixels (clamped)", () => {
    expect(() => share.imageRectToScreen({ x: 0, y: 0, width: 10, height: 10 })).toThrow(
      /Look at the screen first/,
    );
    share.__setLastFrameForTest({
      monitor: { name: "DP-3", x: 1920, y: 0, width: 1920, height: 1080 },
      imageToLogical: 1.2,
      width: 1600,
      height: 900,
    });
    expect(share.imageRectToScreen({ x: 100, y: 50, width: 200, height: 100 })).toEqual({
      x: 2040,
      y: 60,
      width: 240,
      height: 120,
    });
    expect(share.imageRectToScreen({ x: 1590, y: 890, width: 500, height: 500 })).toEqual({
      x: 3828,
      y: 1068,
      width: 12,
      height: 12,
    });
  });

  it("agent id from session key", () => {
    expect(share.agentIdOfSessionKey("agent:ACME-CEO:contact")).toBe("acme-ceo");
    expect(share.agentIdOfSessionKey("main")).toBeNull();
  });
});

describe("desktop_screen tool", () => {
  afterEach(() => share.__resetScreenShareForTest());
  it("reports status and refuses to look without a share", async () => {
    const { createDesktopScreenTool } = await import("../../agents/tools/desktop-screen-tool.js");
    const tool = createDesktopScreenTool({ agentSessionKey: "agent:cmo:contact" });
    const st = await tool.execute("t1", { action: "status" });
    const text =
      (st.content as Array<{ type: string; text?: string }>).find((c) => c.type === "text")?.text ??
      "{}";
    expect(JSON.parse(text)).toMatchObject({ ok: true, shared: false, withYou: false });
    const look = await tool.execute("t2", { action: "look" });
    expect(JSON.stringify(look.content)).toMatch(/not sharing their screen/);
    const hl = await tool.execute("t3", { action: "highlight", x: 1, y: 1, width: 5, height: 5 });
    expect(JSON.stringify(hl.content)).toMatch(/not shared with you/);
  });
});
