import { describe, expect, it } from "vitest";
import { bytesToBase64, RAW_UPLOAD_LIMIT } from "./workspace-voice-store.js";

describe("workspace voice store", () => {
  it("base64-encodes large buffers without blowing the argument limit", () => {
    const buf = new Uint8Array(200_000).fill(65);
    const b64 = bytesToBase64(buf.buffer);
    expect(atob(b64).length).toBe(200_000);
    expect(RAW_UPLOAD_LIMIT).toBeLessThan(18 * 1024 * 1024);
  });
});
