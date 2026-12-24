import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _resetThumbInflight } from "../content/intelligence/reel-thumbs.js";
import { getContentIntelStore, resetContentIntelStore } from "../content/intelligence/store.js";
import { serveReelThumbnail } from "./content-intel-thumb-http.js";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(900, 1)]);

function fakeRes() {
  const body: Buffer[] = [];
  const stream = new PassThrough();
  stream.on("data", (c: Buffer) => body.push(c));
  const res = Object.assign(stream, {
    statusCode: 200,
    headers: {} as Record<string, string>,
    setHeader(k: string, v: string) {
      this.headers[k.toLowerCase()] = v;
    },
  });
  const done = new Promise<void>((r) => stream.on("finish", () => r()));
  return {
    res: res as unknown as ServerResponse & { headers: Record<string, string> },
    body,
    done,
  };
}

describe("GET /plugins/content-studio/thumb", () => {
  let state: string;
  beforeEach(() => {
    state = mkdtempSync(join(tmpdir(), "ci-thumb-route-"));
    vi.stubEnv("INFINIBOT_STATE_DIR", state);
    vi.stubEnv("INSTAGRAM_ACCESS_TOKEN", "");
    resetContentIntelStore();
    _resetThumbInflight();
  });
  afterEach(() => {
    resetContentIntelStore();
    vi.unstubAllEnvs();
    rmSync(state, { recursive: true, force: true });
  });

  it("serves the cached cover as image/jpeg", async () => {
    mkdirSync(join(state, "content-intel-thumbs"), { recursive: true });
    writeFileSync(join(state, "content-intel-thumbs", "DS22hSQgS_c.jpg"), JPEG);
    const { res, body, done } = fakeRes();
    await serveReelThumbnail("DS22hSQgS_c", { method: "GET" } as IncomingMessage, res);
    await done;
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    expect(Buffer.concat(body).equals(JPEG)).toBe(true);

    const { reelThumbnailUrl } = await import("../content/intelligence/reel-thumbs-live.js");
    expect(reelThumbnailUrl("DS22hSQgS_c")).toMatch(
      /^\/plugins\/content-studio\/thumb\?shortcode=DS22hSQgS_c&v=/,
    );
  });

  it("404s (never index.html) when no source yields a cover, then the list RPC hands out null", async () => {
    // A reel with no permalink, no Graph token and no local video.
    getContentIntelStore().upsertReel({
      shortcode: "TESTAA1",
      url: "",
      post_id: "",
      publish_time: "",
      duration_sec: null,
      account: "x",
      description: "",
      has_video: 0,
      has_transcript: 0,
      has_score: 0,
      created_at: 1,
      updated_at: 1,
    });
    const { reelThumbnailUrl } = await import("../content/intelligence/reel-thumbs-live.js");
    expect(reelThumbnailUrl("TESTAA1")).toBe("/plugins/content-studio/thumb?shortcode=TESTAA1");
    const { res, done } = fakeRes();
    await serveReelThumbnail("TESTAA1", { method: "GET" } as IncomingMessage, res);
    await done;
    expect(res.statusCode).toBe(404);
    expect(res.headers["content-type"]).not.toMatch(/html/);
    expect(reelThumbnailUrl("TESTAA1")).toBeNull();
  });

  it("rejects unsafe shortcodes", async () => {
    const { res, done } = fakeRes();
    await serveReelThumbnail("../../etc/passwd", { method: "GET" } as IncomingMessage, res);
    await done;
    expect(res.statusCode).toBe(400);
  });
});
