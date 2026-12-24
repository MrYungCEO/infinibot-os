import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let dir = "";
let app = "";
vi.mock("../../workspace/library/builder.js", () => ({
  runLibraryBuild: vi.fn(async () => ({ ok: true })),
  buildLivePage: vi.fn(async () => "a".repeat(24)),
  liveRoot: () => path.join(dir, "live"),
}));
vi.mock("../../directories/store.js", async (orig) => ({
  ...(await orig<object>()),
  getDirectoryStore: () => ({ get: (id: string) => (id === "d" ? { id, path: app } : null) }),
}));

import { handleWorkspaceLibraryHttpRequest } from "../workspace-library-http.js";
import {
  WORKSPACE_LIBRARY_READ_METHODS,
  WORKSPACE_LIBRARY_WRITE_METHODS,
  workspaceLibraryHandlers,
} from "./workspace-library.js";

const call = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<{ ok: boolean; data: any; error: any }>(
    (resolve) =>
      void workspaceLibraryHandlers[method]!({
        params,
        respond: (ok: boolean, data: unknown, error: unknown) => resolve({ ok, data, error }),
      } as never),
  );
let api: http.Server;
let web: http.Server;
const port = (s: http.Server) => (s.address() as { port: number }).port;
const listen = (s: http.Server) => new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-lib-rpc-"));
  app = path.join(dir, "app");
  fs.mkdirSync(app);
  fs.writeFileSync(
    path.join(app, "index.html"),
    "<html><head></head><body><img src='' alt='Tea'></body></html>",
  );
  vi.stubEnv("INFINIBOT_STATE_DIR", path.join(dir, "state"));
  api = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const name = new URL(req.url!, "http://x").pathname;
    if (name === "/v1/presets")
      return void res.end(
        JSON.stringify({
          entrance: { presets: [{ id: "fade-up" }] },
          hover: { presets: [{ id: "lift" }] },
        }),
      );
    res.statusCode = name === "/healthz" || name === "/v1/health" || name === "/v1" ? 200 : 404;
    res.end("{}");
  });
  web = http.createServer((req, res) => void handleWorkspaceLibraryHttpRequest(req, res));
  await Promise.all([listen(api), listen(web)]);
  vi.stubEnv("UI_FORGE_LIBRARY_URL", `http://127.0.0.1:${port(api)}`);
});
afterAll(() => {
  api.close();
  web.close();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("workspace.library", () => {
  it("lists every handler as a read or write method", () => {
    expect([...WORKSPACE_LIBRARY_READ_METHODS, ...WORKSPACE_LIBRARY_WRITE_METHODS].sort()).toEqual(
      Object.keys(workspaceLibraryHandlers).sort(),
    );
  });
  it("describes the open app and never returns a key", async () => {
    vi.stubEnv("PEXELS_API_KEY", "super-secret-value");
    const r = await call("workspace.library.status", { directoryId: "d" });
    expect(r.data.app).toMatchObject({ supported: true, kind: "static", items: [], theme: null });
    expect(JSON.stringify(r.data)).not.toContain("super-secret-value");
  });
  it("finds missing images and rejects unknown apps", async () => {
    const r = await call("workspace.library.media.images", { directoryId: "d" });
    expect(r.ok).toBe(true);
    expect(JSON.stringify(r.data)).toContain("tea");
    expect((await call("workspace.library.insert", { directoryId: "zz" })).error.message).toBe(
      "This app was not found.",
    );
  });
  it("rejects motion that is not in the library", async () => {
    expect(
      (
        await call("workspace.library.motion", {
          directoryId: "d",
          selector: "h1",
          hover: "x');alert(1)//",
        })
      ).ok,
    ).toBe(false);
    expect(fs.readFileSync(path.join(app, "index.html"), "utf8")).not.toContain("ib-library");
  });
  it("says clearly when the service is down", async () => {
    vi.stubEnv("UI_FORGE_LIBRARY_URL", "http://127.0.0.1:9");
    expect((await call("workspace.library.status")).data.online).toBe(false);
    expect((await call("workspace.library.presets")).error.code).not.toBe(
      "WORKSPACE_LIBRARY_ERROR",
    );
    vi.stubEnv("UI_FORGE_LIBRARY_URL", `http://127.0.0.1:${port(api)}`);
  });
  it("serves only library files", async () => {
    const get = (p: string, method = "GET") =>
      fetch(`http://127.0.0.1:${port(web)}/api/workspace/library/${p}`, { method }).then(
        (r) => r.status,
      );
    fs.mkdirSync(path.join(dir, "live", "b".repeat(24)), { recursive: true });
    fs.writeFileSync(path.join(dir, "live", "b".repeat(24), "index.html"), "hi");
    expect(await get(`live/${"b".repeat(24)}/`)).toBe(200);
    expect(await get(`live/${"b".repeat(24)}/..%2f..%2fapp%2findex.html`)).toBe(403);
    expect(await get("generated/secrets.json")).toBe(404);
    expect(await get("preview/x", "POST")).toBe(405);
  });
});
