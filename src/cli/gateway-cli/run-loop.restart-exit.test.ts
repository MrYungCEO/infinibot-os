import { describe, expect, it, vi } from "vitest";

vi.mock("../../infra/gateway-lock.js", () => ({
  acquireGatewayLock: async () => ({ release: async () => undefined }),
}));
vi.mock("../../infra/restart.js", () => ({
  consumeGatewaySigusr1RestartAuthorization: () => true,
  isGatewaySigusr1RestartExternallyAllowed: () => true,
}));

import { runGatewayLoop } from "./run-loop.js";

function harness(beforeRestart: () => Promise<number | null>) {
  let starts = 0;
  const exits: number[] = [];
  const closes: string[] = [];
  const runtime = { exit: (code: number) => void exits.push(code) } as never;
  void runGatewayLoop({
    runtime,
    beforeRestart,
    start: async () => {
      starts += 1;
      return { close: async (o: { reason: string }) => void closes.push(o.reason) } as never;
    },
  });
  return { exits, closes, starts: () => starts };
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe("runGatewayLoop in-process restart (instance transfer: locked files)", () => {
  it("files still locked → exits with the hook's code (75) so the supervisor starts a fresh process", async () => {
    const h = harness(async () => 75);
    await tick();
    expect(h.starts()).toBe(1);
    process.emit("SIGUSR1");
    await tick();
    expect(h.closes).toEqual(["gateway restarting"]);
    expect(h.exits).toEqual([75]);
    expect(h.starts()).toBe(1);
  });

  it("nothing pending → restarts in-process as before", async () => {
    const h = harness(async () => null);
    await tick();
    process.emit("SIGUSR1");
    await tick();
    expect(h.exits).toEqual([]);
    expect(h.starts()).toBe(2);
    process.emit("SIGTERM");
    await tick();
  });
});

describe("resolveShutdownTimeoutMs", () => {
  it("fleet restarts get 30 s, everything else 5 s; the env overrides restarts only", async () => {
    const { resolveShutdownTimeoutMs } = await import("./run-loop.js");
    expect(resolveShutdownTimeoutMs("restart", {})).toBe(5000);
    expect(resolveShutdownTimeoutMs("restart", { FLEET_TENANT_ID: "t1" })).toBe(30_000);
    expect(resolveShutdownTimeoutMs("stop", { FLEET_TENANT_ID: "t1" })).toBe(5000);
    expect(
      resolveShutdownTimeoutMs("restart", {
        FLEET_TENANT_ID: "t1",
        INFINIBOT_RESTART_SHUTDOWN_TIMEOUT_MS: "12000",
      }),
    ).toBe(12_000);
    expect(
      resolveShutdownTimeoutMs("restart", { INFINIBOT_RESTART_SHUTDOWN_TIMEOUT_MS: "junk" }),
    ).toBe(5000);
  });
});

describe("runGatewayLoop restart whose shutdown hangs", () => {
  function hangingHarness(opts: { startFailures?: number } = {}) {
    let starts = 0;
    let failuresLeft = opts.startFailures ?? 0;
    const exits: number[] = [];
    let releaseClose: (() => void) | null = null;
    const runtime = { exit: (code: number) => void exits.push(code) } as never;
    const loop = runGatewayLoop({
      runtime,
      start: async () => {
        starts += 1;
        if (starts > 1 && failuresLeft > 0) {
          failuresLeft -= 1;
          throw new Error("listen EADDRINUSE: address already in use 127.0.0.1:18080");
        }
        return {
          close: () =>
            new Promise<void>((resolve) => {
              releaseClose = resolve;
            }),
        } as never;
      },
    });
    return {
      loop,
      exits,
      starts: () => starts,
      finishOldClose: () => releaseClose?.(),
    };
  }

  const envKeys = ["FLEET_TENANT_ID", "INFINIBOT_RESTART_SHUTDOWN_TIMEOUT_MS"] as const;
  const saved: Record<string, string | undefined> = {};
  const setEnv = (v: Partial<Record<(typeof envKeys)[number], string>>) => {
    for (const k of envKeys) {
      saved[k] = process.env[k];
      if (v[k] === undefined) delete process.env[k];
      else process.env[k] = v[k];
    }
  };
  const restoreEnv = () => {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  };

  it("fleet: never exits 0; restarts in-process after the timeout, and a late close is ignored", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setEnv({ FLEET_TENANT_ID: "tenant-1" });
    try {
      const h = hangingHarness();
      await vi.advanceTimersByTimeAsync(10);
      expect(h.starts()).toBe(1);
      process.emit("SIGUSR1");
      await vi.advanceTimersByTimeAsync(5_000);
      // Old desktop behaviour would have exited 0 here (Fly reboots the VM).
      expect(h.exits).toEqual([]);
      expect(h.starts()).toBe(1);
      await vi.advanceTimersByTimeAsync(25_100);
      expect(h.exits).toEqual([]);
      expect(h.starts()).toBe(2);
      // The first server's close() finally returns: no second restart.
      h.finishOldClose();
      await vi.advanceTimersByTimeAsync(100);
      expect(h.starts()).toBe(2);
      expect(h.exits).toEqual([]);
    } finally {
      restoreEnv();
      vi.useRealTimers();
    }
    process.removeAllListeners("SIGTERM");
    process.removeAllListeners("SIGINT");
    process.removeAllListeners("SIGUSR1");
  });

  it("fleet: the port still busy → retries the start, then fails (caller exits non-zero)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setEnv({ FLEET_TENANT_ID: "tenant-1", INFINIBOT_RESTART_SHUTDOWN_TIMEOUT_MS: "1000" });
    try {
      const h = hangingHarness({ startFailures: 99 });
      const settled = h.loop.then(
        () => "resolved",
        (err: Error) => `rejected: ${err.message}`,
      );
      await vi.advanceTimersByTimeAsync(10);
      process.emit("SIGUSR1");
      await vi.advanceTimersByTimeAsync(1_100);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(h.starts()).toBe(1 + 4);
      expect(h.exits).toEqual([]);
      expect(await settled).toMatch(/^rejected: listen EADDRINUSE/);
    } finally {
      restoreEnv();
      vi.useRealTimers();
    }
  });

  it("fleet: a busy port that frees up on a retry → restarted", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setEnv({ FLEET_TENANT_ID: "tenant-1", INFINIBOT_RESTART_SHUTDOWN_TIMEOUT_MS: "1000" });
    try {
      const h = hangingHarness({ startFailures: 1 });
      await vi.advanceTimersByTimeAsync(10);
      process.emit("SIGUSR1");
      await vi.advanceTimersByTimeAsync(1_100);
      expect(h.starts()).toBe(2);
      await vi.advanceTimersByTimeAsync(5_100);
      expect(h.starts()).toBe(3);
      expect(h.exits).toEqual([]);
    } finally {
      restoreEnv();
      vi.useRealTimers();
    }
    process.removeAllListeners("SIGTERM");
    process.removeAllListeners("SIGINT");
    process.removeAllListeners("SIGUSR1");
  });

  it("desktop (no FLEET_TENANT_ID): keeps the 5 s timeout + exit", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    setEnv({});
    try {
      const h = hangingHarness();
      await vi.advanceTimersByTimeAsync(10);
      process.emit("SIGUSR1");
      await vi.advanceTimersByTimeAsync(5_100);
      expect(h.exits).toEqual([0]);
      expect(h.starts()).toBe(1);
    } finally {
      restoreEnv();
      vi.useRealTimers();
    }
    process.removeAllListeners("SIGTERM");
    process.removeAllListeners("SIGINT");
    process.removeAllListeners("SIGUSR1");
  });
});
