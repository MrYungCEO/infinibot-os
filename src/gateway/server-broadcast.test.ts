import { describe, expect, it, vi } from "vitest";

import { createGatewayBroadcaster } from "./server-broadcast.js";
import type { GatewayWsClient } from "./server/ws-types.js";

type TestSocket = {
  bufferedAmount: number;
  send: (payload: string) => void;
  close: (code: number, reason: string) => void;
};

describe("gateway broadcaster", () => {
  it("filters approval and pairing events by scope", () => {
    const approvalsSocket: TestSocket = {
      bufferedAmount: 0,
      send: vi.fn(),
      close: vi.fn(),
    };
    const pairingSocket: TestSocket = {
      bufferedAmount: 0,
      send: vi.fn(),
      close: vi.fn(),
    };
    const readSocket: TestSocket = {
      bufferedAmount: 0,
      send: vi.fn(),
      close: vi.fn(),
    };

    const clients = new Set<GatewayWsClient>([
      {
        socket: approvalsSocket as unknown as GatewayWsClient["socket"],
        connect: { role: "operator", scopes: ["operator.approvals"] } as GatewayWsClient["connect"],
        connId: "c-approvals",
      },
      {
        socket: pairingSocket as unknown as GatewayWsClient["socket"],
        connect: { role: "operator", scopes: ["operator.pairing"] } as GatewayWsClient["connect"],
        connId: "c-pairing",
      },
      {
        socket: readSocket as unknown as GatewayWsClient["socket"],
        connect: { role: "operator", scopes: ["operator.read"] } as GatewayWsClient["connect"],
        connId: "c-read",
      },
    ]);

    const { broadcast } = createGatewayBroadcaster({ clients });

    broadcast("exec.approval.requested", { id: "1" });
    broadcast("device.pair.requested", { requestId: "r1" });

    expect(approvalsSocket.send).toHaveBeenCalledTimes(1);
    expect(pairingSocket.send).toHaveBeenCalledTimes(1);
    expect(readSocket.send).toHaveBeenCalledTimes(0);
  });

  it("keeps the sequence unbroken for clients a targeted or admin event skips", () => {
    const client = (connId: string, scopes: string[]) => {
      const sent: Array<{ event: string; seq?: number }> = [];
      const socket = {
        bufferedAmount: 0,
        send: (f: string) => sent.push(JSON.parse(f)),
        close: vi.fn(),
      };
      return {
        sent,
        c: { socket, connId, connect: { role: "operator", scopes } } as unknown as GatewayWsClient,
      };
    };
    const a = client("a", ["operator.admin"]);
    const b = client("b", ["operator.admin"]);
    const reader = client("r", ["operator.read"]);
    const { broadcast } = createGatewayBroadcaster({ clients: new Set([a.c, b.c, reader.c]) });
    const all = { connIds: new Set(["a", "r"]) };
    broadcast("tick", {});
    broadcast("terminal.live.output", {}, all);
    broadcast("tick", {});
    expect(b.sent.map((m) => m.seq)).toEqual([1, 2]);
    expect(a.sent.map((m) => m.event)).toEqual(["tick", "terminal.live.output", "tick"]);
    // live terminal output needs admin, like the terminal methods
    expect(reader.sent.map((m) => m.event)).toEqual(["tick", "tick"]);
  });
});
