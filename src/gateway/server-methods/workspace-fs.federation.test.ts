import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<{ nodeId: string; command: string; params: any }> = [];
let satelliteImpl: (method: string, params: any) => Promise<unknown>;

vi.mock("../../federation/index.js", () => ({
  getFederationHub: () => ({
    getNode: (id: string) =>
      id === "sat-linux" || id === "sat-win" ? { state: "registered" } : undefined,
    getConnectedNodes: () => [
      {
        id: "sat-linux",
        state: "registered",
        lastHeartbeat: 1000,
        manifest: { name: "Mock Linux" },
      },
      { id: "sat-win", state: "registered", lastHeartbeat: 2000, manifest: { name: "Mock Win" } },
    ],
    invokeOnNode: async (
      nodeId: string,
      command: string,
      params: { method: string; params: any },
    ) => {
      calls.push({ nodeId, command, params });
      try {
        const payload = await satelliteImpl(params.method, params.params);
        return { success: true, reply: JSON.stringify(payload) };
      } catch (e) {
        return { success: false, error: (e as Error).message };
      }
    },
  }),
}));
vi.mock("../../federation/paired-devices.js", () => ({
  readPairedDevices: () => [
    {
      satelliteId: "sat-linux",
      nodeId: "sat-linux",
      name: "Mock Linux",
      platform: "linux",
      pairedAt: 1,
      lastSeenAt: 1000,
    },
    {
      satelliteId: "sat-win",
      nodeId: "sat-win",
      name: "Mock Win",
      platform: "win32",
      pairedAt: 1,
      lastSeenAt: 2000,
    },
    {
      satelliteId: "sat-off",
      nodeId: "sat-off",
      name: "Sleeping Laptop",
      platform: "win32",
      pairedAt: 1,
      lastSeenAt: 5555,
    },
    {
      satelliteId: "sat-off-old",
      nodeId: "sat-off-old",
      name: "Sleeping_Laptop",
      platform: "win32",
      pairedAt: 1,
      lastSeenAt: 100,
    },
    { satelliteId: "sat-gone", nodeId: "sat-gone", name: "Revoked", pairedAt: 1, revokedAt: 9 },
  ],
}));
vi.mock("../../config/io.js", () => ({
  loadConfig: () => ({ federation: { nodeId: "master-1", nodeName: "Master" } }),
}));

import { workspaceFsHandlers } from "./workspace-fs.js";

function call(method: string, params: Record<string, unknown>) {
  return new Promise<{ ok: boolean; payload?: any; error?: any }>((resolve) => {
    void workspaceFsHandlers[method]!({
      params,
      respond: (ok: boolean, payload?: unknown, error?: unknown) => resolve({ ok, payload, error }),
    } as never);
  });
}

beforeEach(() => {
  calls.length = 0;
  satelliteImpl = async () => {
    throw new Error("unexpected");
  };
});

describe("workspace.fs.devices", () => {
  it("lists master + paired devices with online/offline state, skipping revoked", async () => {
    const res = await call("workspace.fs.devices", {});
    const byId = Object.fromEntries(res.payload.devices.map((d: any) => [d.id, d]));
    expect(byId["master-1"]).toMatchObject({ isLocal: true, online: true });
    expect(byId["sat-linux"]).toMatchObject({ online: true, platform: "linux" });
    expect(byId["sat-win"]).toMatchObject({ online: true, platform: "win32" });
    expect(byId["sat-off"]).toMatchObject({ online: false, lastSeenAt: 5555 });
    expect(byId["sat-gone"]).toBeUndefined();
    expect(byId["sat-off-old"]).toBeDefined(); // distinct name, no hostname: kept
  });
});

describe("workspace.fs.* routing", () => {
  it("runs on this host with no peerId or the local node id (no federation hop)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wsfed-"));
    fs.mkdirSync(path.join(tmp, "proj"));
    for (const peerId of [undefined, "master-1", "local"]) {
      const res = await call("workspace.fs.list", { path: tmp, peerId });
      expect(res.ok).toBe(true);
      expect(res.payload.entries.map((e: any) => e.name)).toEqual(["proj"]);
    }
    expect(calls).toHaveLength(0);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("proxies a Windows satellite listing via gateway.proxy.invoke and keeps backslash paths", async () => {
    satelliteImpl = async (method, p) => {
      expect(method).toBe("workspace.fs.list");
      expect(p.peerId).toBeUndefined(); // peerId stripped before the hop
      expect(p.path).toBe("C:\\Users\\sam\\dev");
      return {
        path: "C:\\Users\\sam\\dev",
        parent: "C:\\Users\\sam",
        crumbs: [],
        sep: "\\",
        platform: "win32",
        entries: [
          {
            name: "app",
            path: "C:\\Users\\sam\\dev\\app",
            kind: "dir",
            hidden: false,
            mtime: 1,
            size: null,
            isGit: true,
          },
        ],
      };
    };
    const res = await call("workspace.fs.list", { peerId: "sat-win", path: "C:\\Users\\sam\\dev" });
    expect(res.ok).toBe(true);
    expect(res.payload.entries[0].path).toBe("C:\\Users\\sam\\dev\\app");
    expect(calls[0]).toMatchObject({ nodeId: "sat-win", command: "gateway.proxy.invoke" });
  });

  it("proxies create to the satellite so folder + git init happen there", async () => {
    satelliteImpl = async (method, p) => ({
      method,
      name: p.name,
      path: "/home/sat/.infinibot/workspaces/x",
      git: { initialized: true },
    });
    const res = await call("workspace.fs.create", { peerId: "sat-linux", name: "x" });
    expect(res.payload).toMatchObject({
      method: "workspace.fs.create",
      path: "/home/sat/.infinibot/workspaces/x",
    });
  });

  it("refuses offline devices and reports outdated satellites", async () => {
    const off = await call("workspace.fs.list", { peerId: "sat-off", path: "C:\\" });
    expect(off.ok).toBe(false);
    expect(off.error.message).toMatch(/not connected/i);
    satelliteImpl = async () => {
      throw new Error("unknown method: workspace.fs.list");
    };
    const old = await call("workspace.fs.list", { peerId: "sat-linux", path: "/" });
    expect(old.ok).toBe(false);
    expect(old.error.code).toBe("WORKSPACE_FS_REMOTE_OUTDATED");
  });

  it("guards secrets locally and surfaces guard errors from the satellite", async () => {
    const res = await call("workspace.fs.list", { path: path.join(os.homedir(), ".ssh") });
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe("WORKSPACE_FS_DENIED");
  });
});
