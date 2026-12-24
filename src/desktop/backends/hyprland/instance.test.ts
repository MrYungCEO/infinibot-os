import { describe, expect, it, vi } from "vitest";

import {
  type HyprRunResult,
  HyprSessionError,
  hyprSessionEnv,
  resolveHyprInstance,
} from "./instance.js";

const OLD = "aaaa_1700000000_1";
const NEW = "bbbb_1800000000_2";
const THIRD = "cccc_1900000000_3";

function instancesJson(items: Array<{ instance: string; time: number; pid: number; wl: string }>) {
  return JSON.stringify(
    items.map((i) => ({ instance: i.instance, time: i.time, pid: i.pid, wl_socket: i.wl })),
  );
}

/** Mocked hyprctl: `instances` lists `listed`; `misc` answers only for `alive`. */
function mockHyprctl(listed: string, alive: string[] = []) {
  return vi.fn(async (args: string[], env: NodeJS.ProcessEnv): Promise<HyprRunResult> => {
    if (args.includes("instances")) return { code: 0, stdout: listed };
    if (args.includes("misc")) {
      const sig = env.HYPRLAND_INSTANCE_SIGNATURE ?? "";
      return alive.includes(sig)
        ? { code: 0, stdout: "unknown request" }
        : { code: 4, stdout: `Couldn't connect to /run/user/1000/hypr/${sig}/.socket.sock. (4)` };
    }
    return { code: 1, stdout: "" };
  });
}

const baseEnv = { XDG_RUNTIME_DIR: "/run/user/1000", WAYLAND_DISPLAY: "wayland-0" };

describe("resolveHyprInstance", () => {
  it("detects a stale cached instance and rediscovers the live one", async () => {
    const run = mockHyprctl(
      instancesJson([
        { instance: OLD, time: 1700000000, pid: 111, wl: "wayland-0" },
        { instance: NEW, time: 1800000000, pid: 222, wl: "wayland-1" },
      ]),
    );
    const inst = await resolveHyprInstance({
      env: { ...baseEnv, HYPRLAND_INSTANCE_SIGNATURE: OLD },
      run,
      // The old runtime dir can linger after logout even though its pid is gone.
      isPidAlive: (pid) => pid === 222,
      uid: 1000,
    });
    expect(inst).toEqual({
      signature: NEW,
      runtimeDir: "/run/user/1000",
      wlSocket: "wayland-1",
      source: "live",
    });
    const env = hyprSessionEnv(inst, { ...baseEnv, HYPRLAND_INSTANCE_SIGNATURE: OLD });
    expect(env.HYPRLAND_INSTANCE_SIGNATURE).toBe(NEW);
    expect(env.WAYLAND_DISPLAY).toBe("wayland-1");
  });

  it("uses the live instance when env is unset, and prefers env when it is live", async () => {
    const listed = instancesJson([{ instance: NEW, time: 1800000000, pid: 222, wl: "wayland-1" }]);
    const fromNothing = await resolveHyprInstance({
      env: { ...baseEnv },
      run: mockHyprctl(listed),
      isPidAlive: () => true,
      uid: 1000,
    });
    expect(fromNothing.signature).toBe(NEW);
    expect(fromNothing.source).toBe("live");

    const both = instancesJson([
      { instance: OLD, time: 1700000000, pid: 111, wl: "wayland-0" },
      { instance: NEW, time: 1800000000, pid: 222, wl: "wayland-1" },
    ]);
    const preferEnv = await resolveHyprInstance({
      env: { ...baseEnv, HYPRLAND_INSTANCE_SIGNATURE: OLD },
      run: mockHyprctl(both),
      isPidAlive: () => true,
      uid: 1000,
    });
    expect(preferEnv.signature).toBe(OLD);
    expect(preferEnv.wlSocket).toBe("wayland-0");
  });

  it("rediscovers on every call instead of caching the prior result", async () => {
    let current = NEW;
    const run = vi.fn(
      async (): Promise<HyprRunResult> => ({
        code: 0,
        stdout: instancesJson([{ instance: current, time: 1, pid: 222, wl: "wayland-1" }]),
      }),
    );
    const deps = { env: { ...baseEnv }, run, isPidAlive: () => true, uid: 1000 };
    expect((await resolveHyprInstance(deps)).signature).toBe(NEW);
    current = THIRD;
    expect((await resolveHyprInstance(deps)).signature).toBe(THIRD);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("falls back to the cached env instance only after a successful misc ping", async () => {
    const run = mockHyprctl("[]", [OLD]);
    const inst = await resolveHyprInstance({
      env: { ...baseEnv, HYPRLAND_INSTANCE_SIGNATURE: OLD },
      run,
      isPidAlive: () => true,
      uid: 1000,
    });
    expect(inst).toMatchObject({ signature: OLD, source: "env", wlSocket: "wayland-0" });
    expect(run).toHaveBeenCalledWith(
      ["-j", "misc"],
      expect.objectContaining({ HYPRLAND_INSTANCE_SIGNATURE: OLD }),
    );
  });

  it("stale cached instance with nothing live returns an actionable error", async () => {
    const err = await resolveHyprInstance({
      env: { ...baseEnv, HYPRLAND_INSTANCE_SIGNATURE: OLD },
      run: mockHyprctl(instancesJson([{ instance: OLD, time: 1, pid: 111, wl: "wayland-0" }])),
      isPidAlive: () => false,
      uid: 1000,
    }).catch((error: unknown) => error);
    expect(err).toBeInstanceOf(HyprSessionError);
    const msg = (err as Error).message;
    expect(msg).toContain(`stale Hyprland session: HYPRLAND_INSTANCE_SIGNATURE=${OLD}`);
    expect(msg).toContain("Is Hyprland running?");
    expect(msg).toContain("log back into the graphical session");
  });

  it("no instance and no env returns an actionable no-live-session error", async () => {
    await expect(
      resolveHyprInstance({
        env: { ...baseEnv },
        run: mockHyprctl("[]"),
        isPidAlive: () => true,
        uid: 1000,
      }),
    ).rejects.toThrow(
      /no live Hyprland session found for this user \(uid 1000.*Is Hyprland running\? Logged out of the graphical session\?/,
    );
  });

  it("hyprctl missing names the binary and next step", async () => {
    const enoent = Object.assign(new Error("spawn hyprctl ENOENT"), { code: "ENOENT" });
    await expect(
      resolveHyprInstance({
        env: { ...baseEnv },
        run: async () => ({ code: null, stdout: "", spawnError: enoent }),
        uid: 1000,
      }),
    ).rejects.toThrow(/hyprctl not found on PATH.*then retry/);
  });
});
