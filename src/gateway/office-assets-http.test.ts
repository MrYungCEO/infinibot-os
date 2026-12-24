import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { classifyHttpRoute } from "./http-auth.js";
import { handleOfficeAssetsHttpRequest } from "./office-assets-http.js";
import { OfficeStore } from "../office/store.js";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("png!"),
]);

function fakeRes() {
  const body: Buffer[] = [];
  const stream = new PassThrough();
  stream.on("data", (c: Buffer) => body.push(c));
  const headers: Record<string, string> = {};
  const res = Object.assign(stream, {
    statusCode: 200,
    headersSent: false,
    setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v),
    getHeader: (k: string) => headers[k.toLowerCase()],
    removeHeader: (k: string) => delete headers[k.toLowerCase()],
  });
  return { res: res as unknown as ServerResponse, headers, body: () => Buffer.concat(body) };
}

async function get(url: string, assetsDir: string, method = "GET") {
  const r = fakeRes();
  const handled = await handleOfficeAssetsHttpRequest(
    { url, method, headers: {} } as IncomingMessage,
    r.res,
    { assetsDir },
  );
  await new Promise((res) => setImmediate(res));
  return { handled, status: r.res.statusCode, headers: r.headers, body: r.body() };
}

let dir: string;
let store: OfficeStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-http-"));
  store = new OfficeStore(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("/office-assets route", () => {
  it("serves a stored asset with mime + immutable cache headers", async () => {
    const { url } = store.saveAsset({ kind: "background", data: PNG });
    const r = await get(url, store.assetsDir);
    expect(r.handled).toBe(true);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("image/png");
    expect(r.headers["cache-control"]).toMatch(/max-age=31536000, immutable/);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.body).toEqual(PNG);
  });

  it("404s traversal attempts and unknown files", async () => {
    fs.mkdirSync(path.join(dir, "office", "layouts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "office", "layouts", "a.json"), "{}");
    for (const u of [
      "/office-assets/../layouts/a.json",
      "/office-assets/..%2Flayouts%2Fa.json",
      "/office-assets/%2e%2e/%2e%2e/etc/passwd",
      "/office-assets/missing-1.png",
      "/office-assets/x.svg",
      "/office-assets/%E0%A4%A",
    ]) {
      const r = await get(u, store.assetsDir);
      expect(r.status, u).toBe(404);
    }
  });

  it("ignores other paths and refuses writes", async () => {
    expect((await get("/media/x.png", store.assetsDir)).handled).toBe(false);
    expect((await get("/office-assets/x.png", store.assetsDir, "POST")).status).toBe(405);
  });

  it("is a protected (auth-gated) route, not the SPA", () => {
    expect(classifyHttpRoute("GET", "/office-assets/background-abc.png")).toBe("protected");
  });
});
