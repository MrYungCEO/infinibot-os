import { describe, expect, it, vi } from "vitest";
import { ALERT_AFTER_MS, buildDeviceStates, evaluateAlerts, type HubView } from "./sync-monitor.js";
import { parseSatelliteTokenHeader, authenticateSatelliteUiRequest } from "./satellite-ui-auth.js";

const empty = () => ({
  synthetic: {},
  replica: {},
  liveView: {},
  failingSince: {},
  alertedAt: {},
  wasHealthy: {},
});

function hubWith(nodes: Array<{ id: string; name: string; hb: number }>): HubView {
  return {
    getConnectedNodes: () =>
      nodes.map((n) => ({
        id: n.id,
        manifest: { name: n.name },
        connectedAt: n.hb - 1000,
        lastHeartbeat: n.hb,
        state: "registered",
      })),
  };
}

describe("buildDeviceStates", () => {
  const now = 1_800_000_000_000;
  it("marks a connected satellite online and joins replica/live-view records", () => {
    const s = empty() as ReturnType<typeof empty> & Record<string, Record<string, unknown>>;
    s.synthetic["node_a"] = { at: now - 1000, ok: true, rttMs: 120 };
    s.replica["sat-a"] = { lastSyncAt: now - 5000, ok: true };
    s.liveView["sat-a"] = { lastOpenedAt: now - 9000, count: 2 };
    const out = buildDeviceStates(
      hubWith([{ id: "node_a", name: "TEST_LAPTOP", hb: now - 2000 }]),
      [
        {
          satelliteId: "sat-a",
          nodeId: "node_a",
          name: "TEST_LAPTOP",
          hostname: "DESKTOP-X",
          lastSeenAt: now,
        },
      ],
      s as never,
      now,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      name: "TEST_LAPTOP",
      state: "online",
      health: "ok",
      heartbeatLagMs: 2000,
      synthetic: { ok: true, rttMs: 120 },
      replica: { ok: true },
      liveView: { count: 2 },
    });
  });

  it("drops stale offline duplicates of a re-paired machine and skips revoked ones", () => {
    const out = buildDeviceStates(
      hubWith([{ id: "node_new", name: "TEST_LAPTOP", hb: now }]),
      [
        {
          satelliteId: "old",
          nodeId: "node_old",
          name: "TEST LAPTOP",
          hostname: "DESKTOP-X",
          lastSeenAt: now - 1e8,
        },
        {
          satelliteId: "new",
          nodeId: "node_new",
          name: "TEST_LAPTOP",
          hostname: "DESKTOP-X",
          lastSeenAt: now,
        },
        { satelliteId: "gone", nodeId: "node_gone", name: "Old", hostname: "OLD", revokedAt: 1 },
      ],
      empty() as never,
      now,
    );
    expect(out.map((d) => d.satelliteId)).toEqual(["new"]);
  });

  it("reports offline devices and failing round trips", () => {
    const s = empty() as ReturnType<typeof empty> & Record<string, Record<string, unknown>>;
    s.synthetic["node_a"] = { at: now, ok: false, error: "timeout" };
    const out = buildDeviceStates(
      hubWith([{ id: "node_a", name: "A", hb: now }]),
      [
        { satelliteId: "sa", nodeId: "node_a", name: "A", hostname: "A", lastSeenAt: now },
        { satelliteId: "sb", nodeId: "node_b", name: "B", hostname: "B", lastSeenAt: now - 60_000 },
      ],
      s as never,
      now,
    );
    expect(out.find((d) => d.name === "A")).toMatchObject({ health: "failing" });
    expect(out.find((d) => d.name === "B")).toMatchObject({ health: "offline", state: "offline" });
  });
});

describe("evaluateAlerts", () => {
  it("alerts once after 5 minutes of failure and once on recovery", async () => {
    const s = empty() as never as Parameters<typeof evaluateAlerts>[1];
    const alert = vi.fn(async () => {});
    const dev = (health: "ok" | "offline") =>
      [
        {
          satelliteId: "sa",
          name: "TEST_LAPTOP",
          state: health === "ok" ? "online" : "offline",
          health,
          problems: health === "ok" ? [] : ["Offline"],
        },
      ] as never;
    await evaluateAlerts(dev("ok"), s, alert, 0); // was healthy
    await evaluateAlerts(dev("offline"), s, alert, 1000);
    expect(alert).not.toHaveBeenCalled();
    await evaluateAlerts(dev("offline"), s, alert, 1000 + ALERT_AFTER_MS);
    await evaluateAlerts(dev("offline"), s, alert, 2000 + ALERT_AFTER_MS);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(String(alert.mock.calls[0][0])).toContain("TEST_LAPTOP");
    await evaluateAlerts(dev("ok"), s, alert, 3000 + ALERT_AFTER_MS);
    expect(alert).toHaveBeenCalledTimes(2);
    expect(String(alert.mock.calls[1][0])).toContain("back in sync");
  });

  it("never alerts for a device that was never healthy", async () => {
    const s = empty() as never as Parameters<typeof evaluateAlerts>[1];
    const alert = vi.fn(async () => {});
    const d = [
      { satelliteId: "x", name: "X", state: "offline", health: "offline", problems: [] },
    ] as never;
    await evaluateAlerts(d, s, alert, 0);
    await evaluateAlerts(d, s, alert, ALERT_AFTER_MS * 3);
    expect(alert).not.toHaveBeenCalled();
  });
});

describe("satellite UI auth", () => {
  it("parses the base64 JSON credential header and asks the hub", () => {
    const token = { satelliteId: "sat-1", signature: "sig" };
    const header = Buffer.from(JSON.stringify(token)).toString("base64");
    expect(parseSatelliteTokenHeader(header)).toEqual(token);
    const hub = {
      authenticateSatelliteToken: vi.fn((t: unknown) =>
        (t as { satelliteId: string }).satelliteId === "sat-1" ? "sat-1" : null,
      ),
    };
    expect(
      authenticateSatelliteUiRequest({ headers: { "x-infinibot-satellite-token": header } }, hub),
    ).toBe("sat-1");
    expect(authenticateSatelliteUiRequest({ headers: {} }, hub)).toBeNull();
    expect(
      authenticateSatelliteUiRequest({ headers: { "x-infinibot-satellite-token": "%%%" } }, hub),
    ).toBeNull();
    expect(
      authenticateSatelliteUiRequest({ headers: { "x-infinibot-satellite-token": header } }, null),
    ).toBeNull();
  });
});
