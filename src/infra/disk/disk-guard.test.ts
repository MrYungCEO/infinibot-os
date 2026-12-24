import { describe, expect, it, beforeEach } from "vitest";

import {
  admitDiskSpawn,
  checkDiskAndAlert,
  classifyFree,
  formatDiskAlert,
  resetDiskGuardForTest,
  resolveDiskGuard,
  shouldAlert,
} from "./disk-guard.js";

const GB = 1024 ** 3;
const settings = { alertBytes: 50 * GB, pauseBytes: 15 * GB, queueMaxWaitMs: 30 * 60_000 };

describe("disk guard thresholds", () => {
  beforeEach(() => resetDiskGuardForTest());

  it("defaults: alert below 50 GB, pause below 15 GB", () => {
    const s = resolveDiskGuard(undefined);
    expect(s.alertBytes).toBe(50 * GB);
    expect(s.pauseBytes).toBe(15 * GB);
    expect(classifyFree(51 * GB, s)).toBe("ok");
    expect(classifyFree(49.9 * GB, s)).toBe("alert");
    expect(classifyFree(14.9 * GB, s)).toBe("pause");
    expect(classifyFree(-1, s)).toBe("ok"); // unknown never blocks
  });

  it("config overrides and 0 disables", () => {
    const s = resolveDiskGuard({
      agents: { defaults: { subagents: { diskGuard: { alertFreeGb: 0, pauseFreeGb: 0 } } } },
    } as never);
    expect(classifyFree(1 * GB, s)).toBe("ok");
  });

  it("alerts once, again when it gets worse, then every 6 h", () => {
    const t = 1_000_000_000;
    expect(shouldAlert("ok", {}, t)).toBe(false);
    expect(shouldAlert("alert", {}, t)).toBe(true);
    expect(shouldAlert("alert", { lastAlertAt: t, lastLevel: "alert" }, t + 3_600_000)).toBe(false);
    expect(shouldAlert("pause", { lastAlertAt: t, lastLevel: "alert" }, t + 60_000)).toBe(true);
    expect(shouldAlert("alert", { lastAlertAt: t, lastLevel: "alert" }, t + 6 * 3_600_000)).toBe(
      true,
    );
    expect(shouldAlert("alert", { lastAlertAt: t, lastLevel: "ok" }, t + 60_000)).toBe(true);
  });

  it("monitor tick: Telegram with top consumers below 50 GB, janitor kick below 15 GB", async () => {
    let state = {};
    const sent: string[] = [];
    const kicks: string[] = [];
    const deps = {
      settings,
      send: async (t: string) => (sent.push(t), true),
      top: async () => [{ path: "/home/u/Desktop/Development", bytes: 600 * GB }],
      kick: (r: string) => (kicks.push(r), true),
      state: { read: () => state, write: (s: object) => void (state = s) },
    };
    expect((await checkDiskAndAlert({ ...deps, readFree: () => 80 * GB, now: 1 })).alerted).toBe(
      false,
    );
    const a = await checkDiskAndAlert({ ...deps, readFree: () => 40 * GB, now: 2 });
    expect(a).toMatchObject({ level: "alert", alerted: true, kicked: false });
    expect(sent[0]).toMatch(/40\.0 GB free/);
    expect(sent[0]).toMatch(/600\.0 GB/);
    expect((await checkDiskAndAlert({ ...deps, readFree: () => 39 * GB, now: 3 })).alerted).toBe(
      false,
    );
    const p = await checkDiskAndAlert({ ...deps, readFree: () => 10 * GB, now: 4 });
    expect(p).toMatchObject({ level: "pause", alerted: true, kicked: true });
    expect(sent[1]).toMatch(/paused/);
    expect(kicks).toEqual(["disk-below-pause-floor"]);
  });

  it("formats the alert text", () => {
    expect(formatDiskAlert({ free: 12 * GB, level: "pause", settings, top: [] })).toMatch(
      /New coder runs are paused/,
    );
  });
});

describe("admitDiskSpawn", () => {
  beforeEach(() => resetDiskGuardForTest());

  it("admits at once above the pause floor", async () => {
    expect(
      await admitDiskSpawn({ settings, readFree: () => 20 * GB, kick: () => true }),
    ).toBeNull();
  });

  it("waits ('waiting for disk space') and starts once space is back", async () => {
    const frees = [10 * GB, 11 * GB, 30 * GB];
    const statuses: string[] = [];
    let t = 0;
    const kicks: string[] = [];
    const res = await admitDiskSpawn({
      settings,
      readFree: () => frees.shift() ?? 30 * GB,
      onQueued: (s) => statuses.push(s.message),
      sleep: async (ms) => void (t += ms),
      now: () => t,
      kick: (r) => (kicks.push(r), true),
      alert: async () => {},
    });
    expect(res).toBeNull();
    expect(statuses[0]).toMatch(/^Waiting for disk space, position 1/);
    expect(kicks).toEqual(["coder-spawn-low-disk"]);
  });

  it("refuses after the max wait", async () => {
    let t = 0;
    const res = await admitDiskSpawn({
      settings: { ...settings, queueMaxWaitMs: 60_000 },
      readFree: () => 5 * GB,
      sleep: async (ms) => void (t += ms),
      now: () => t,
      kick: () => true,
      alert: async () => {},
    });
    expect(res?.code).toBe("disk_full");
    expect(res?.message).toMatch(/Not starting the coder run/);
  });

  it("INFINIBOT_SKIP_DISK_GUARD=1 disables", async () => {
    expect(
      await admitDiskSpawn({
        settings,
        readFree: () => 1,
        env: { INFINIBOT_SKIP_DISK_GUARD: "1" },
      }),
    ).toBeNull();
  });
});
