import { afterEach, describe, expect, it, vi } from "vitest";

const schedule = vi.hoisted(() => vi.fn(() => ({ ok: true, delayMs: 250 })));
vi.mock("../../infra/restart.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../infra/restart.js")>()),
  scheduleGatewaySigusr1Restart: schedule,
}));

import { quickstartHandlers } from "./quickstart.js";

describe("quickstart.restartGateway", () => {
  const prev = process.env.FLEET_TENANT_ID;
  afterEach(() => {
    if (prev === undefined) delete process.env.FLEET_TENANT_ID;
    else process.env.FLEET_TENANT_ID = prev;
    vi.restoreAllMocks();
    schedule.mockClear();
  });

  it("on a fleet Machine restarts in-process (SIGUSR1) instead of exiting the VM", async () => {
    process.env.FLEET_TENANT_ID = "tenant-1";
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const respond = vi.fn();
    await quickstartHandlers["quickstart.restartGateway"]!({ respond } as never);
    await new Promise((r) => setTimeout(r, 400));
    expect(schedule).toHaveBeenCalledWith({ delayMs: 250, reason: "quickstart.restartGateway" });
    expect(exit).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ restarting: true, mode: "in-process" }),
    );
  });

  it("elsewhere keeps the exit(0) restart (the daemon watchdog brings it back)", async () => {
    delete process.env.FLEET_TENANT_ID;
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const respond = vi.fn();
    await quickstartHandlers["quickstart.restartGateway"]!({ respond } as never);
    await new Promise((r) => setTimeout(r, 400));
    expect(schedule).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(0);
  });
});
