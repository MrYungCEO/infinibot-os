/**
 * Satellite reconnect (2026-12-11, TEST LAPTOP "it won't connect"):
 *  - a device credential issued before a master restart is still accepted
 *    after it (old desktop builds reconnect without re-pairing);
 *  - a refused registration no longer shuts the satellite down for good: it
 *    records UNAUTHORIZED + needsRepair for the desktop app's Re-pair button
 *    and keeps retrying, so it rejoins once the master accepts it again.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getFederationSecurity, resetFederationSecurityForTests } from "./security.js";
import { FederationHub } from "./hub.js";
import { FederationSatellite } from "./satellite.js";
import { FEDERATION_PROTOCOL_VERSION } from "./protocol.js";

let dir: string;
const prevState = process.env.INFINIBOT_STATE_DIR;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-sat-reconnect-"));
  process.env.INFINIBOT_STATE_DIR = dir;
  process.env.INFINIBOT_FEDERATION_PERSIST_KEYS = "1";
  resetFederationSecurityForTests();
});
afterEach(() => {
  process.env.INFINIBOT_STATE_DIR = prevState;
  delete process.env.INFINIBOT_FEDERATION_PERSIST_KEYS;
  resetFederationSecurityForTests();
  fs.rmSync(dir, { recursive: true, force: true });
});

function fakeSocket(onClose?: () => void) {
  const sent: Array<Record<string, any>> = [];
  let closed: { code?: number; reason?: string } | null = null;
  return {
    sent,
    get closed() {
      return closed;
    },
    readyState: 1,
    send: (m: string) => sent.push(JSON.parse(m)),
    close: (code?: number, reason?: string) => {
      closed = { code, reason };
      onClose?.();
    },
    on: () => {},
    once: () => {},
    terminate: () => {},
  };
}

function registerMessage(token: unknown, id: string) {
  return {
    type: "node.register",
    nodeId: id,
    timestamp: Date.now(),
    payload: {
      protocolVersion: FEDERATION_PROTOCOL_VERSION,
      token,
      manifest: {
        id,
        name: "TEST LAPTOP",
        hostname: "DESKTOP-EXAMPLE",
        port: 18789,
        workspace: "C:/ws",
        capabilities: {
          hasOllama: false,
          hasComfyUI: false,
          hasVoice: false,
          mcpServers: [],
          agents: [],
          workspaces: [],
          platform: "win32",
        },
        isMaster: false,
      },
    },
  };
}

describe("satellite reconnect after a master restart", () => {
  it("the device credential from before the restart is accepted after it", () => {
    const hub1 = new FederationHub({ enableDiscovery: false });
    const invite = getFederationSecurity().createSatelliteToken(
      "effdb06369855518",
      { level: "full", allowedOperations: [] } as any,
      0.25,
    );
    const s1 = fakeSocket();
    (hub1 as any).handleRegister(s1, registerMessage(invite, "node_mxivk2dv_08sus4"));
    const ack1 = s1.sent.find((m) => m.type === "node.register.ack");
    expect(ack1?.payload.success).toBe(true);
    const credential = ack1.payload.security.credential;
    expect(credential?.signature).toBeTruthy();
    void hub1.stop?.();

    // Master gateway respawn: new process, same state dir.
    resetFederationSecurityForTests();
    const hub2 = new FederationHub({ enableDiscovery: false });
    const s2 = fakeSocket();
    (hub2 as any).handleRegister(s2, registerMessage(credential, "node_mxivk2dv_08sus4"));
    const ack2 = s2.sent.find((m) => m.type === "node.register.ack");
    expect(s2.sent.find((m) => m.type === "error")).toBeUndefined();
    expect(ack2?.payload.success).toBe(true);
    expect(s2.closed).toBeNull();
    void hub2.stop?.();
  });
});

describe("refused registration", () => {
  it("keeps the satellite retrying and asks for Re-pair instead of going silent", async () => {
    const sat = new FederationSatellite({
      masterUrl: "ws://127.0.0.1:1/federation",
      nodeId: "sat-refused",
      enablePeerMesh: false,
      reconnectDelayMs: 60_000,
      maxReconnectDelayMs: 60_000,
    });
    (sat as any).ws = fakeSocket(() => (sat as any).handleDisconnect("registration refused"));
    (sat as any).state = "registering";

    await (sat as any).handleRegisterAck({ success: false, error: "this device was removed" });

    expect((sat as any).closed).toBe(false);
    expect((sat as any).reconnectTimer).toBeTruthy();
    expect(sat.getState()).toBe("reconnecting");
    const st = sat.getStatus();
    expect(st.lastError).toMatchObject({ code: "UNAUTHORIZED", needsRepair: true });
    expect(st.lastError?.message).toMatch(/Re-pair/);
    const file = JSON.parse(
      fs.readFileSync(path.join(dir, "federation", "satellite-status.json"), "utf-8"),
    );
    expect(file.lastError).toMatchObject({ code: "UNAUTHORIZED", needsRepair: true });
    await sat.disconnect();
  });

  it("an UNAUTHORIZED error frame from the master is marked needsRepair", () => {
    const sat = new FederationSatellite({
      masterUrl: "ws://127.0.0.1:1/federation",
      enablePeerMesh: false,
    });
    sat.on("error", () => {});
    (sat as any).handleError({ code: "UNAUTHORIZED", message: "This device was removed" });
    expect(sat.getStatus().lastError).toMatchObject({ code: "UNAUTHORIZED", needsRepair: true });
    void sat.disconnect();
  });
});

describe("reconnect after a heartbeat timeout (2026-12-13 TEST LAPTOP connect/1006 loop)", () => {
  it("a new connection does not reuse the dead socket's heartbeat-ack time", async () => {
    const sat = new FederationSatellite({
      masterUrl: "ws://127.0.0.1:1/federation",
      nodeId: "sat-stale-ack",
      enablePeerMesh: false,
      heartbeatIntervalMs: 15_000,
    });
    let terminated = 0;
    const sock = fakeSocket();
    (sock as any).terminate = () => {
      terminated++;
    };
    (sat as any).ws = sock;
    (sat as any).state = "registering";
    // Last ack arrived on the previous socket half an hour ago.
    (sat as any).lastHeartbeatAck = Date.now() - 30 * 60_000;
    // Keep the test light: skip side services started after registration.
    for (const k of [
      "startResourceMonitoring",
      "startHardwarePush",
      "retryPendingDeliveriesToMaster",
      "startFileWatcher",
      "initializePeerMesh",
    ]) {
      (sat as any)[k] = () => {};
    }

    await (sat as any).handleRegisterAck({ success: true, nodeId: "sat-stale-ack" });

    expect(terminated).toBe(0);
    expect(sat.getState()).toBe("connected");
    expect(sock.sent.some((m) => m.type === "node.heartbeat")).toBe(true);
    await sat.disconnect();
  });

  it("the master sends a fresh heartbeat ack before the register ack (old satellites)", () => {
    const hub = new FederationHub({ enableDiscovery: false });
    const invite = getFederationSecurity().createSatelliteToken(
      "f00df00df00df00d",
      { level: "full", allowedOperations: [] } as any,
      0.25,
    );
    const s = fakeSocket();
    (hub as any).handleRegister(s, registerMessage(invite, "node_stale_ack"));
    const hbIdx = s.sent.findIndex((m) => m.type === "node.heartbeat.ack");
    const ackIdx = s.sent.findIndex((m) => m.type === "node.register.ack");
    expect(ackIdx).toBeGreaterThan(-1);
    expect(hbIdx).toBeGreaterThan(-1);
    expect(hbIdx).toBeLessThan(ackIdx);
    void hub.stop?.();
  });
});
