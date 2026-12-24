import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetThumbInflight,
  cdnUrlExpiresAt,
  ensureReelThumbnail,
  isCdnUrlExpired,
  isLikelyVideoUrl,
  pickGraphThumbnail,
  thumbCachePath,
  thumbRouteUrl,
  thumbSourceOrder,
  THUMB_NEGATIVE_TTL_MS,
  type ThumbRecord,
  type ThumbResolverDeps,
} from "./reel-thumbs.js";

// Real shapes from the live content-intel.db (oe=6A4827F7 → 2026-07-03).
const EXPIRED_CDN =
  "https://scontent.cdninstagram.com/v/t51.71878-15/608760046_n.jpg?stp=dst-jpg_e35_s640x640&_nc_cat=1&oh=00_Af&oe=6A4827F7";
const MP4 = "https://scontent.cdninstagram.com/o1/v/t16/f2/m86/AQN_video.mp4?efg=x&oe=7A000000";
const FRESH_THUMB = "https://scontent.cdninstagram.com/v/t51.2885-15/cover.jpg?oe=7A000000";

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1024, 7)]);

function imageResponse(): Response {
  return new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
}

describe("pickGraphThumbnail — field selection", () => {
  it("uses thumbnail_url for VIDEO and REELS, never the mp4 media_url", () => {
    expect(
      pickGraphThumbnail({ media_type: "VIDEO", media_url: MP4, thumbnail_url: FRESH_THUMB }),
    ).toBe(FRESH_THUMB);
    expect(
      pickGraphThumbnail({ media_type: "REELS", media_url: MP4, thumbnail_url: FRESH_THUMB }),
    ).toBe(FRESH_THUMB);
    expect(pickGraphThumbnail({ media_type: "VIDEO", media_url: MP4 })).toBeNull();
  });

  it("uses media_url for IMAGE and handles carousels", () => {
    expect(pickGraphThumbnail({ media_type: "IMAGE", media_url: FRESH_THUMB })).toBe(FRESH_THUMB);
    expect(
      pickGraphThumbnail({
        media_type: "CAROUSEL_ALBUM",
        media_url: FRESH_THUMB,
        thumbnail_url: null,
      }),
    ).toBe(FRESH_THUMB);
    expect(pickGraphThumbnail({ media_type: "CAROUSEL_ALBUM", media_url: MP4 })).toBeNull();
    expect(pickGraphThumbnail(null)).toBeNull();
  });

  it("recognises video URLs", () => {
    expect(isLikelyVideoUrl(MP4)).toBe(true);
    expect(isLikelyVideoUrl("https://x.test/a/b/clip.MOV")).toBe(true);
    expect(isLikelyVideoUrl(FRESH_THUMB)).toBe(false);
    expect(isLikelyVideoUrl(null)).toBe(false);
  });
});

describe("CDN expiry from oe=", () => {
  it("decodes the hex unix-seconds expiry", () => {
    expect(cdnUrlExpiresAt(EXPIRED_CDN)).toBe(0x6a4827f7 * 1000);
    expect(new Date(cdnUrlExpiresAt(EXPIRED_CDN)!).toISOString().slice(0, 10)).toBe("2026-07-03");
    expect(cdnUrlExpiresAt("https://x.test/a.jpg")).toBeNull();
    expect(cdnUrlExpiresAt("https://x.test/a.jpg?oe=zz")).toBeNull();
    expect(cdnUrlExpiresAt(null)).toBeNull();
  });

  it("flags expired URLs (with a 1h skew) and leaves unsigned ones alone", () => {
    const at = cdnUrlExpiresAt(FRESH_THUMB)!;
    expect(isCdnUrlExpired(EXPIRED_CDN, Date.UTC(2026, 10, 3))).toBe(true);
    expect(isCdnUrlExpired(FRESH_THUMB, at - 2 * 3600_000)).toBe(false);
    expect(isCdnUrlExpired(FRESH_THUMB, at - 30 * 60_000)).toBe(true);
    expect(isCdnUrlExpired("https://x.test/a.jpg", Date.now())).toBe(false);
  });
});

describe("cache key + route", () => {
  it("keys the cache by shortcode and rejects traversal", () => {
    expect(thumbCachePath("/s/thumbs", "DS22hSQgS_c")).toBe("/s/thumbs/DS22hSQgS_c.jpg");
    expect(thumbCachePath("/s/thumbs", "../etc/passwd")).toBeNull();
    expect(thumbCachePath("/s/thumbs", "")).toBeNull();
  });

  it("builds versioned gateway URLs (never the dead /content-intel-thumbs path)", () => {
    expect(thumbRouteUrl("DS22hSQgS_c")).toBe(
      "/plugins/content-studio/thumb?shortcode=DS22hSQgS_c",
    );
    expect(thumbRouteUrl("DS22hSQgS_c", 1782727076452)).toBe(
      `/plugins/content-studio/thumb?shortcode=DS22hSQgS_c&v=${(1782727076452).toString(36)}`,
    );
  });
});

describe("thumbSourceOrder — fallback order", () => {
  const base = {
    hasCacheFile: false,
    remoteUrl: null,
    graphAvailable: false,
    hasPermalink: false,
    hasLocalVideo: false,
  };
  it("serves the cache alone when present", () => {
    expect(thumbSourceOrder({ ...base, hasCacheFile: true, graphAvailable: true })).toEqual([
      "cache",
    ]);
  });
  it("tries fresh remote → graph → og → ffmpeg", () => {
    expect(
      thumbSourceOrder({
        ...base,
        remoteUrl: FRESH_THUMB,
        graphAvailable: true,
        hasPermalink: true,
        hasLocalVideo: true,
        now: Date.UTC(2026, 0, 1),
      }),
    ).toEqual(["remote", "graph", "og", "ffmpeg"]);
  });
  it("skips an expired or mp4 remote URL", () => {
    expect(
      thumbSourceOrder({
        ...base,
        remoteUrl: EXPIRED_CDN,
        hasPermalink: true,
        now: Date.UTC(2026, 10, 3),
      }),
    ).toEqual(["og"]);
    expect(thumbSourceOrder({ ...base, remoteUrl: MP4, hasLocalVideo: true })).toEqual(["ffmpeg"]);
  });
});

describe("ensureReelThumbnail", () => {
  let dir: string;
  let rows: Map<string, ThumbRecord>;
  const NOW = Date.UTC(2026, 10, 3, 12);

  function deps(over: Partial<ThumbResolverDeps> = {}): ThumbResolverDeps {
    return {
      dir,
      getRecord: (sc) => rows.get(sc),
      setRecord: (r) => void rows.set(r.shortcode, r),
      getReel: (sc) => ({
        shortcode: sc,
        url: `https://www.instagram.com/reel/${sc}/`,
        post_id: "18062730791274561",
      }),
      now: () => NOW,
      ...over,
    };
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "reel-thumbs-"));
    rows = new Map();
    _resetThumbInflight();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("serves an existing cache file and repairs a missing ok row", async () => {
    writeFileSync(join(dir, "AAA.jpg"), JPEG);
    const r = await ensureReelThumbnail("AAA", deps());
    expect(r?.source).toBe("cache");
    expect(rows.get("AAA")).toMatchObject({ ok: 1, local_path: join(dir, "AAA.jpg") });
  });

  it("re-queries Graph when the stored CDN URL has expired", async () => {
    rows.set("BBB", {
      shortcode: "BBB",
      thumbnail_url: EXPIRED_CDN,
      local_path: null,
      fetched_at: 1,
      ok: 1,
    });
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.startsWith("https://graph.facebook.com/")) {
        return new Response(
          JSON.stringify({ media_type: "VIDEO", media_url: MP4, thumbnail_url: FRESH_THUMB }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      if (url === FRESH_THUMB) return imageResponse();
      throw new Error(`unexpected fetch ${url}`);
    });
    const r = await ensureReelThumbnail("BBB", deps({ graphToken: () => "EAAtoken", fetchImpl }));
    expect(r?.source).toBe("graph");
    expect(readFileSync(join(dir, "BBB.jpg")).equals(JPEG)).toBe(true);
    expect(fetchImpl.mock.calls.map((c) => c[0])).not.toContain(EXPIRED_CDN);
    expect(fetchImpl.mock.calls.map((c) => c[0])).not.toContain(MP4);
    expect(rows.get("BBB")).toMatchObject({ ok: 1, thumbnail_url: FRESH_THUMB });
  });

  it("falls back to og:image, then to an ffmpeg frame", async () => {
    const extractFrame = vi.fn(async (_v: string, dest: string) => {
      writeFileSync(dest, JPEG);
      return true;
    });
    const fetchImpl = vi.fn(
      async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const r = await ensureReelThumbnail(
      "CCC",
      deps({
        ogImage: async () => "https://cdn.test/og.jpg",
        videoPath: () => "/videos/CCC.mp4",
        extractFrame,
        fetchImpl,
      }),
    );
    expect(r?.source).toBe("ffmpeg");
    expect(extractFrame).toHaveBeenCalledWith("/videos/CCC.mp4", join(dir, "CCC.jpg"));
    expect(existsSync(join(dir, "CCC.jpg"))).toBe(true);
  });

  it("negative-caches a reel whose sources all failed", async () => {
    const ogImage = vi.fn(async () => null);
    expect(await ensureReelThumbnail("DDD", deps({ ogImage }))).toBeNull();
    expect(rows.get("DDD")).toMatchObject({ ok: 0, fetched_at: NOW });
    expect(await ensureReelThumbnail("DDD", deps({ ogImage }))).toBeNull();
    expect(ogImage).toHaveBeenCalledTimes(1);
    // After the TTL it tries again.
    await ensureReelThumbnail("DDD", deps({ ogImage, now: () => NOW + THUMB_NEGATIVE_TTL_MS + 1 }));
    expect(ogImage).toHaveBeenCalledTimes(2);
  });

  it("an ingest-time remote URL bypasses the negative cache", async () => {
    rows.set("EEE", {
      shortcode: "EEE",
      thumbnail_url: null,
      local_path: null,
      fetched_at: NOW,
      ok: 0,
    });
    const fetchImpl = vi.fn(async () => imageResponse());
    const r = await ensureReelThumbnail("EEE", deps({ fetchImpl }), { remoteUrl: FRESH_THUMB });
    expect(r?.source).toBe("remote");
  });

  it("dedupes concurrent requests for the same reel", async () => {
    let calls = 0;
    const ogImage = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return "https://cdn.test/og.jpg";
    };
    const fetchImpl = async () => imageResponse();
    const [a, b] = await Promise.all([
      ensureReelThumbnail("FFF", deps({ ogImage, fetchImpl })),
      ensureReelThumbnail("FFF", deps({ ogImage, fetchImpl })),
    ]);
    expect(calls).toBe(1);
    expect(a?.path).toBe(b?.path);
  });

  it("rejects non-image responses", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response("<!doctype html>", { status: 200, headers: { "content-type": "text/html" } }),
    );
    const r = await ensureReelThumbnail("GGG", deps({ fetchImpl }), { remoteUrl: FRESH_THUMB });
    expect(r).toBeNull();
    expect(existsSync(join(dir, "GGG.jpg"))).toBe(false);
  });
});
