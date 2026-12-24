import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  checkGroupPhotoUpload,
  groupPhotoCacheKey,
  groupPhotoFileName,
  sniffImageMime,
} from "../../shared/group-chat/photo.js";
import {
  encodeGroupPhoto,
  readGroupPhotoDataUrl,
  removeGroupPhoto,
  writeGroupPhoto,
} from "./photo-store.js";

async function png(w = 900, h = 600): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  return sharp({
    create: { width: w, height: h, channels: 3, background: { r: 200, g: 160, b: 40 } },
  })
    .png()
    .toBuffer();
}

describe("group photo validation", () => {
  it("sniffs real raster types by magic bytes", async () => {
    expect(sniffImageMime(new Uint8Array(await png(20, 20)))).toBe("image/png");
    expect(
      sniffImageMime(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>")),
    ).toBeNull();
  });

  it("rejects SVG by declared type and by content", () => {
    const svg = new TextEncoder().encode('<?xml version="1.0"?><svg onload="alert(1)"></svg>');
    expect(checkGroupPhotoUpload(svg, "image/svg+xml")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/SVG/),
    });
    expect(checkGroupPhotoUpload(svg, "image/png")).toMatchObject({ ok: false });
    expect(checkGroupPhotoUpload(svg, null)).toMatchObject({ ok: false });
  });

  it("rejects a declared type that doesn't match the bytes, empty and oversized files", async () => {
    const bytes = new Uint8Array(await png(20, 20));
    expect(checkGroupPhotoUpload(bytes, "image/jpeg")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/match/),
    });
    expect(checkGroupPhotoUpload(new Uint8Array(), "image/png")).toMatchObject({ ok: false });
    const big = new Uint8Array(7 * 1024 * 1024);
    big.set(bytes.slice(0, 16));
    expect(checkGroupPhotoUpload(big, "image/png")).toMatchObject({
      ok: false,
      error: expect.stringMatching(/too big/),
    });
    expect(checkGroupPhotoUpload(bytes, "image/png")).toEqual({ ok: true, mime: "image/png" });
  });

  it("versions the cache key and makes a safe file name", () => {
    expect(groupPhotoCacheKey("agent:main:groupchat-abc", 5)).toBe("agent:main:groupchat-abc@5");
    expect(groupPhotoCacheKey("agent:main:groupchat-abc", null)).toBeNull();
    expect(groupPhotoFileName("agent:main:groupchat-../../etc")).toBe("_etc.webp");
    expect(groupPhotoFileName("agent:main:groupchat-Ab_12")).toBe("ab_12.webp");
  });
});

describe("group photo store", () => {
  it("re-encodes an upload to a 512px square webp and round-trips it", async () => {
    const sharp = (await import("sharp")).default;
    const src = await png();
    const webp = await encodeGroupPhoto(`data:image/png;base64,${src.toString("base64")}`);
    const meta = await sharp(webp).metadata();
    expect(meta.format).toBe("webp");
    expect([meta.width, meta.height]).toEqual([512, 512]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-photo-"));
    const key = "agent:main:groupchat-test1";
    writeGroupPhoto(key, webp, dir);
    expect(readGroupPhotoDataUrl(key, dir)).toMatch(/^data:image\/webp;base64,/);
    removeGroupPhoto(key, dir);
    expect(readGroupPhotoDataUrl(key, dir)).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("refuses an SVG data URL", async () => {
    const svg = Buffer.from(
      "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
    ).toString("base64");
    await expect(encodeGroupPhoto(`data:image/svg+xml;base64,${svg}`)).rejects.toThrow(/SVG/);
  });
});
