import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  APPEARANCE_DEFAULTS,
  appearancePath,
  normalizeAppearance,
  uiAppearanceHandlers,
} from "./ui-appearance.js";

const prevState = process.env.INFINIBOT_STATE_DIR;
let dir = "";
let events: Array<{ event: string; payload: any }> = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ib-ui-appearance-"));
  process.env.INFINIBOT_STATE_DIR = dir;
  events = [];
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  if (prevState === undefined) delete process.env.INFINIBOT_STATE_DIR;
  else process.env.INFINIBOT_STATE_DIR = prevState;
});

const user = (authUser: string) => ({ authUser, connId: `c-${authUser}`, connect: {} }) as never;

function call(method: string, params: Record<string, unknown> = {}, client: unknown = null) {
  return new Promise<{ ok: boolean; payload: any; error?: any }>((resolve) => {
    void uiAppearanceHandlers[method]!({
      req: { type: "req", id: "1", method },
      params,
      client,
      isWebchatConnect: () => false,
      respond: (ok: boolean, payload: unknown, error?: unknown) => resolve({ ok, payload, error }),
      context: {
        broadcast: (event: string, payload: unknown) => events.push({ event, payload }),
      } as never,
    } as never);
  });
}

// 1×1 JPEG
const JPEG =
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

describe("ui.appearance", () => {
  it("returns defaults before anything is saved", async () => {
    const r = await call("ui.appearance.get");
    expect(r.ok).toBe(true);
    expect(r.payload).toMatchObject({ ...APPEARANCE_DEFAULTS, updatedAt: 0 });
  });

  it("set clamps values, persists and announces without leaking settings", async () => {
    const r = await call("ui.appearance.set", {
      patch: {
        backgroundPhoto: "builtin:dunes",
        backgroundBlur: 99,
        backgroundDim: -5,
        glassClarity: "70",
      },
    });
    expect(r.ok).toBe(true);
    expect(r.payload).toMatchObject({
      backgroundPhoto: "builtin:dunes",
      backgroundBlur: 40,
      backgroundDim: 0,
      glassClarity: 70,
    });
    expect((await call("ui.appearance.get")).payload.backgroundBlur).toBe(40);
    expect(events).toHaveLength(1);
    expect(events[0]!.event).toBe("ui.appearance.changed");
    expect(Object.keys(events[0]!.payload).sort()).toEqual(["scope", "updatedAt"]);
  });

  it("accepts a flat partial record and keeps untouched fields", async () => {
    await call("ui.appearance.set", { patch: { backgroundBlur: 30 } });
    const r = await call("ui.appearance.set", { backgroundDim: 50 });
    expect(r.payload).toMatchObject({ backgroundBlur: 30, backgroundDim: 50 });
  });

  it("rejects unknown photo refs (no arbitrary URLs) but honours the orb encodings", async () => {
    const r = await call("ui.appearance.set", {
      patch: { backgroundPhoto: "https://evil.example/x.jpg", orbPhoto: "none" },
    });
    expect(r.payload.backgroundPhoto).toBeNull();
    expect(r.payload.orbPhoto).toBe("none");
    expect(
      (await call("ui.appearance.set", { patch: { orbPhoto: "inherit" } })).payload.orbPhoto,
    ).toBe("inherit");
    expect(
      (await call("ui.appearance.set", { patch: { backgroundPhoto: "builtin:../../etc" } })).payload
        .backgroundPhoto,
    ).toBeNull();
  });

  it("is per user", async () => {
    const alice = user("alice@example.com");
    const bob = user("bob@example.com");
    await call("ui.appearance.set", { patch: { backgroundPhoto: "builtin:lake" } }, alice);
    expect((await call("ui.appearance.get", {}, alice)).payload.backgroundPhoto).toBe(
      "builtin:lake",
    );
    expect((await call("ui.appearance.get", {}, bob)).payload.backgroundPhoto).toBeNull();
    expect(appearancePath(alice)).toContain(path.join("ui", "users"));
  });

  it("uploads a custom photo into the user's state dir and serves it back", async () => {
    const alice = user("alice@example.com");
    const up = await call("ui.appearance.photo.upload", { dataUrl: JPEG }, alice);
    expect(up.ok).toBe(true);
    expect(up.payload.backgroundPhoto).toBe("custom");
    expect(up.payload.photoId).toMatch(/^[a-z0-9]+$/);
    const file = path.join(path.dirname(appearancePath(alice)), "appearance-photo.jpg");
    expect(fs.existsSync(file)).toBe(true);
    const got = await call("ui.appearance.photo.get", {}, alice);
    expect(got.payload.dataUrl.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(got.payload.photoId).toBe(up.payload.photoId);
    // Bob sees nothing.
    expect(
      (await call("ui.appearance.photo.get", {}, user("bob@example.com"))).payload.dataUrl,
    ).toBeNull();
  });

  it("rejects non-images and mislabelled bytes", async () => {
    expect(
      (await call("ui.appearance.photo.upload", { dataUrl: "data:text/html;base64,PGgxPg==" })).ok,
    ).toBe(false);
    const fake = `data:image/png;base64,${Buffer.from("x".repeat(200)).toString("base64")}`;
    expect((await call("ui.appearance.photo.upload", { dataUrl: fake })).ok).toBe(false);
    expect(
      (await call("ui.appearance.photo.upload", { dataUrl: "x".repeat(7 * 1024 * 1024) })).ok,
    ).toBe(false);
  });

  it("cannot select custom without an upload", async () => {
    expect(
      (await call("ui.appearance.set", { patch: { backgroundPhoto: "custom" } })).payload
        .backgroundPhoto,
    ).toBeNull();
  });

  it("reset restores defaults and deletes the uploaded photo", async () => {
    await call("ui.appearance.photo.upload", { dataUrl: JPEG });
    const r = await call("ui.appearance.reset");
    expect(r.payload).toMatchObject(APPEARANCE_DEFAULTS);
    expect((await call("ui.appearance.photo.get")).payload.dataUrl).toBeNull();
  });

  it("recovers from a corrupt file", async () => {
    fs.mkdirSync(path.join(dir, "ui"), { recursive: true });
    fs.writeFileSync(path.join(dir, "ui", "appearance.json"), "{not json");
    expect((await call("ui.appearance.get")).payload.backgroundBlur).toBe(
      APPEARANCE_DEFAULTS.backgroundBlur,
    );
  });

  it("normalizeAppearance ignores unknown keys", () => {
    expect(normalizeAppearance({ evil: 1, glassClarity: 101 } as never)).toEqual({
      ...APPEARANCE_DEFAULTS,
      glassClarity: 100,
    });
  });

  it("photo.get sends a phone-sized copy when asked, the stored file otherwise", async () => {
    const sharp = (await import("sharp")).default;
    const noise = Buffer.alloc(1200 * 800 * 3, 0).map((_, i) => (i * 7919) % 251);
    const big = await sharp(noise, { raw: { width: 1200, height: 800, channels: 3 } })
      .jpeg({ quality: 90 })
      .toBuffer();
    const dataUrl = `data:image/jpeg;base64,${big.toString("base64")}`;
    await call("ui.appearance.photo.upload", { dataUrl });
    expect((await call("ui.appearance.photo.get")).payload.dataUrl).toBe(dataUrl);
    const small = (await call("ui.appearance.photo.get", { maxEdge: 600 })).payload;
    const meta = await sharp(Buffer.from(small.dataUrl.split(",")[1], "base64")).metadata();
    expect([meta.width, meta.height]).toEqual([600, 400]);
    expect(small.photoId).toBeTruthy();
    // Nonsense sizes are ignored, not an error.
    expect((await call("ui.appearance.photo.get", { maxEdge: "x" })).payload.dataUrl).toBe(dataUrl);
  });
});
