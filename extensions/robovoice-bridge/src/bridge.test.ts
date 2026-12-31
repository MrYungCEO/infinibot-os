import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import register from "../index.js";
import { RoboVoiceBridgeService } from "./bridge.js";
import type { InfiniBotPluginApi } from "../../../src/plugins/types.js";

const tempDirs: string[] = [];

function makeTempStateFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-robovoice-bridge-"));
  tempDirs.push(dir);
  return path.join(dir, "link.json");
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("RoboVoiceBridgeService", () => {
  it("reports unlinked status initially and persists installId", async () => {
    const stateFile = makeTempStateFile();
    const svc = new RoboVoiceBridgeService({ stateFilePath: stateFile });
    const st = await svc.status({ remote: false });
    expect(st.linked).toBe(false);
    expect(st.apiBase).toBe("https://robovoice.io");
    expect(st.installId).toBeTruthy();
    expect(st.agents).toEqual([]);
    expect(st.pending).toBeNull();
    expect(fs.existsSync(stateFile)).toBe(true);
  });

  it("completes device-code link flow, returns remote status, tests live link, and unlinks cleanly", async () => {
    const stateFile = makeTempStateFile();
    let pollCalls = 0;
    let unlinkedRemotely = false;

    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/api/edge/auth/start") && method === "POST") {
        return jsonResp({
          device_code: "dev_code_123",
          user_code: "RV-9876",
          verification_uri: "https://rv.example/link",
          verification_uri_complete: "https://rv.example/link?code=RV-9876",
          expires_in: 300,
          interval: 0.05,
        });
      }
      if (url.endsWith("/api/edge/auth/token") && method === "POST") {
        pollCalls += 1;
        if (pollCalls === 1) {
          return jsonResp({ error: "authorization_pending" }, 400);
        }
        return jsonResp({
          access_token: "rve_test_token_abc",
          org: { id: "org_1", name: "Acme Voice" },
        });
      }
      if (url.includes("/api/edge/infinibot/link") && method === "POST") {
        return jsonResp({
          ok: true,
          org: { id: "org_1", name: "Acme Voice" },
          location: { id: "loc_1", name: "InfiniBot · HQ", dashboard_url: "https://rv.example/loc/1" },
          device: { device_id: "dev_1", device_key: "dk_secret", name: "HQ", state: "online" },
          agents: {
            main: { name: "Jarvis", character_id: "char_1" },
          },
        });
      }
      if (url.includes("/api/edge/infinibot/link") && method === "GET") {
        return jsonResp({
          linked: !unlinkedRemotely,
          org: { id: "org_1", name: "Acme Voice" },
          location: { id: "loc_1", name: "InfiniBot · HQ" },
          device: { device_id: "dev_1", name: "HQ", state: "online", last_seen_at: "2026-12-31T10:00:00Z" },
          agents: {
            main: { name: "Jarvis", character_id: "char_1" },
            ops: { name: "Ops", character_id: "char_2" },
          },
        });
      }
      if (url.includes("/api/edge/infinibot/link") && method === "DELETE") {
        unlinkedRemotely = true;
        return jsonResp({ ok: true, location_kept: "loc_1", device_revoked: "dev_1" });
      }
      return jsonResp({ error: "not found" }, 404);
    }) as unknown as typeof fetch;

    const svc = new RoboVoiceBridgeService({
      stateFilePath: stateFile,
      fetchImpl,
      sleep: async () => {},
    });

    // 1. Start device-code link
    const started = await svc.startLink({ apiBase: "https://rv.example" });
    expect(started.userCode).toBe("RV-9876");
    expect(started.apiBase).toBe("https://rv.example");

    // Wait for background polling to finish
    for (let i = 0; i < 40; i++) {
      const st = await svc.status({ remote: false });
      if (st.linked) break;
      await new Promise((r) => setTimeout(r, 10));
    }

    // 2. Local status should now be linked with zero secret leakage
    const local = await svc.status({ remote: false });
    expect(local.linked).toBe(true);
    expect(local.org).toEqual({ id: "org_1", name: "Acme Voice" });
    expect(local.location?.name).toBe("InfiniBot · HQ");
    expect(local.agents).toHaveLength(1);
    expect(JSON.stringify(local)).not.toContain("rve_test_token_abc");
    expect(JSON.stringify(local)).not.toContain("dk_secret");

    // 3. Remote status refreshes agent list
    const remote = await svc.status({ remote: true });
    expect(remote.linked).toBe(true);
    expect(remote.agents).toHaveLength(2);
    expect(remote.remoteError).toBeUndefined();

    // 4. robovoice.test validates the live link
    const tested = await svc.test();
    expect(tested.ok).toBe(true);
    expect(tested.linked).toBe(true);
    expect(tested.org?.name).toBe("Acme Voice");
    expect(tested.agents).toHaveLength(2);

    // 5. robovoice.unlink revokes remote + clears local state
    const unlinked = await svc.unlink();
    expect(unlinked.ok).toBe(true);
    expect(unlinked.linked).toBe(false);
    expect(unlinked.locationKept).toBe("loc_1");
    expect(unlinked.deviceRevoked).toBe("dev_1");

    const after = await svc.status({ remote: false });
    expect(after.linked).toBe(false);
    expect(after.org).toBeUndefined();
    expect(after.agents).toEqual([]);
  });

  it("handles revoked tokens and bad apiBase URLs safely", async () => {
    const stateFile = makeTempStateFile();
    fs.writeFileSync(
      stateFile,
      JSON.stringify({
        installId: "inst_1",
        apiBase: "https://rv.example",
        linked: true,
        org: { id: "org_1", name: "Acme" },
        accessToken: "rve_revoked",
      }),
    );

    const fetchImpl = vi.fn(async () => jsonResp({ error: "token revoked" }, 401)) as unknown as typeof fetch;
    const svc = new RoboVoiceBridgeService({ stateFilePath: stateFile, fetchImpl });

    const st = await svc.status({ remote: true });
    expect(st.linked).toBe(false);
    expect(st.remoteError).toMatch(/revoked/i);

    await expect(svc.startLink({ apiBase: "ftp://invalid.example" })).rejects.toThrow(/http or https/i);
  });

  it("registers all 4 gateway RPC methods via plugin register()", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-rv-plugin-"));
    tempDirs.push(dir);
    const methods = new Map<string, (opts: { params: Record<string, unknown>; respond: (ok: boolean, payload?: unknown, error?: unknown) => void }) => Promise<void>>();

    const api = {
      id: "robovoice-bridge",
      pluginConfig: {},
      runtime: {
        version: "2026.12.19",
        state: {
          resolveStateDir: () => dir,
        },
      },
      registerGatewayMethod: (method: string, handler: any) => {
        methods.set(method, handler);
      },
    } as unknown as InfiniBotPluginApi;

    register(api);
    expect(Array.from(methods.keys()).sort()).toEqual([
      "robovoice.link.start",
      "robovoice.link.status",
      "robovoice.test",
      "robovoice.unlink",
    ]);

    const calls: Array<{ ok: boolean; payload: unknown; error: unknown }> = [];
    await methods.get("robovoice.link.status")!({
      params: { remote: false },
      respond: (ok, payload, error) => calls.push({ ok, payload, error }),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].ok).toBe(true);
    expect((calls[0].payload as { linked: boolean }).linked).toBe(false);
  });
});
