import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[][] = [];
let bindsJson = "[]";
vi.mock("node:child_process", () => ({
  execFile: (cmd: string, args: string[], _o: unknown, cb: (...a: unknown[]) => void) => {
    calls.push([cmd, ...args]);
    if (cmd === "sh") return cb(null, "/bin/x\n", "");
    if (cmd === "hyprctl" && args[0] === "-j") return cb(null, bindsJson, "");
    if (cmd === "hyprctl") return cb(null, "ok\n", "");
    return cb(null, "{}", "");
  },
}));
vi.mock("./session-env.js", () => ({
  ensureDesktopSessionEnv: () => ({
    XDG_RUNTIME_DIR: "/tmp/ib-orb-test-run",
    HYPRLAND_INSTANCE_SIGNATURE: "fake",
    WAYLAND_DISPLAY: "wayland-fake",
  }),
}));
vi.mock("./settings.js", async (orig) => {
  const m = await orig<typeof import("./settings.js")>();
  return {
    ...m,
    loadOrbSettings: () => ({ ...m.DEFAULT_ORB_SETTINGS, enabled: true, lassoEnabled: true }),
  };
});
vi.mock("../../config/config.js", () => ({ loadConfig: () => ({}) }));
vi.mock("../../gateway/auth.js", () => ({ resolveGatewayAuth: () => ({ token: "t" }) }));

import { isPrimaryOrbGateway } from "./primary-guard.js";

const hypr = () => calls.filter((c) => c[0] === "hyprctl").map((c) => c.slice(1).join(" "));

describe("isPrimaryOrbGateway", () => {
  it("is primary on 18789 and not on side ports", () => {
    expect(isPrimaryOrbGateway({})).toBe(true);
    expect(isPrimaryOrbGateway({ INFINIBOT_GATEWAY_PORT: "18789" })).toBe(true);
    expect(isPrimaryOrbGateway({ INFINIBOT_GATEWAY_PORT: "18976" })).toBe(false);
  });
  it("honours a configured primary port, force-enable, and the kill switch", () => {
    expect(
      isPrimaryOrbGateway({
        INFINIBOT_GATEWAY_PORT: "19000",
        INFINIBOT_PRIMARY_GATEWAY_PORT: "19000",
      }),
    ).toBe(true);
    expect(
      isPrimaryOrbGateway({ INFINIBOT_GATEWAY_PORT: "18976", INFINIBOT_ENABLE_DESKTOP_ORB: "1" }),
    ).toBe(true);
    expect(isPrimaryOrbGateway({ INFINIBOT_DISABLE_DESKTOP_ORB: "1" })).toBe(false);
    expect(
      isPrimaryOrbGateway({
        INFINIBOT_DISABLE_DESKTOP_ORB: "1",
        INFINIBOT_ENABLE_DESKTOP_ORB: "1",
      }),
    ).toBe(false);
  });
});

describe("desktop orb controller guard (hyprctl mocked)", () => {
  beforeEach(async () => {
    calls.length = 0;
    bindsJson = "[]";
    delete process.env.INFINIBOT_DISABLE_DESKTOP_ORB;
    delete process.env.INFINIBOT_ENABLE_DESKTOP_ORB;
    process.env.INFINIBOT_GATEWAY_PORT = "18789";
    (await import("./controller.js")).__resetDesktopOrbForTest();
  });

  it("side gateway never binds or spawns the shell", async () => {
    process.env.INFINIBOT_GATEWAY_PORT = "18976";
    const c = await import("./controller.js");
    await c.startDesktopOrb();
    expect(hypr().filter((h) => h.includes("bind"))).toEqual([]);
    expect((await c.shellRequest("toggle")).ok).toBe(false);
    expect(calls.some((x) => x[0] === "python3")).toBe(false);
  });

  it("kill switch blocks even the primary port", async () => {
    process.env.INFINIBOT_DISABLE_DESKTOP_ORB = "1";
    const c = await import("./controller.js");
    await c.startDesktopOrb();
    expect(hypr().some((h) => /keyword bind/.test(h))).toBe(false);
  });

  it("primary unbinds stale orb-shell binds on both combos, then binds its own", async () => {
    bindsJson = JSON.stringify([
      {
        modmask: 64,
        key: "space",
        dispatcher: "exec",
        arg: "python3 /x/voice-orb-1216/orb-shell.py --config /run/user/1000/infinibot-orb/18976.json toggle",
      },
      {
        modmask: 65,
        key: "x",
        dispatcher: "exec",
        arg: "python3 /x/orb-shell.py --config /r/18976.json lasso",
      },
      { modmask: 64, key: "q", dispatcher: "exec", arg: "kitty" },
    ]);
    const c = await import("./controller.js");
    await c.startDesktopOrb();
    const h = hypr();
    const iUnbind = h.indexOf("keyword unbind SUPER, SPACE");
    const iBind = h.findIndex((x) => x.startsWith("keyword bind SUPER, SPACE"));
    expect(iUnbind).toBeGreaterThanOrEqual(0);
    expect(iBind).toBeGreaterThan(iUnbind);
    expect(h).toContain("keyword unbind SUPER SHIFT, X");
    expect(h.some((x) => x.startsWith("keyword bind SUPER SHIFT, X"))).toBe(true);
    expect(h.some((x) => x.includes("unbind SUPER, Q"))).toBe(false);
  });

  it("non-primary stop removes only binds pointing at its own port config", async () => {
    process.env.INFINIBOT_GATEWAY_PORT = "18976";
    bindsJson = JSON.stringify([
      { modmask: 64, key: "space", arg: "python3 /x/orb-shell.py --config /r/18976.json toggle" },
      { modmask: 65, key: "x", arg: "python3 /live/orb-shell.py --config /r/18789.json lasso" },
    ]);
    const c = await import("./controller.js");
    await c.startDesktopOrb();
    await c.stopDesktopOrb();
    const h = hypr();
    expect(h).toContain("keyword unbind SUPER, space");
    expect(h.some((x) => x.includes("SHIFT"))).toBe(false);
  });
});
