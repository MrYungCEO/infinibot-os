/**
 * Live wiring for {@link ensureReelThumbnail}: the content-intel SQLite store,
 * `<stateDir>/content-intel-thumbs`, the stored Instagram Graph token, the
 * og:image scraper and the local reel-video index.
 */

import { existsSync } from "node:fs";
import { resolveStateDir } from "../../config/paths.js";
import { readInstagramSecrets } from "../instagram-secrets.js";
import { fetchOgMetadata } from "./og-fetch.js";
import {
  ensureReelThumbnail,
  thumbCachePath,
  thumbRouteUrl,
  thumbsDirFor,
  THUMB_NEGATIVE_TTL_MS,
  type ThumbResolverDeps,
  type ThumbResult,
} from "./reel-thumbs.js";
import { getContentIntelStore } from "./store.js";
import { getThumbnail, setThumbnail } from "./thumbnail-store.js";

/** shortcode → local mp4 (or null). The pipeline scan is slow; cache it. */
const videoPathCache = new Map<string, string | null>();

function cachedVideoPath(shortcode: string): string | null {
  if (videoPathCache.has(shortcode)) {
    const p = videoPathCache.get(shortcode) ?? null;
    if (!p || existsSync(p)) return p;
  }
  let p: string | null = null;
  try {
    p = resolveVideo?.(shortcode) ?? null;
  } catch {
    p = null;
  }
  videoPathCache.set(shortcode, p);
  return p;
}

let resolveVideo: ((shortcode: string) => string | null) | null = null;
async function loadVideoResolver(): Promise<void> {
  if (resolveVideo) return;
  try {
    const mod = await import("./pipeline-wrapper.js");
    resolveVideo = mod.resolveReelVideoPath;
  } catch {
    resolveVideo = () => null;
  }
}

/** A Graph token that is present and not past its recorded expiry. */
export function liveGraphToken(now = Date.now()): string | null {
  const s = readInstagramSecrets();
  if (!s?.accessToken) return null;
  if (s.tokenExpiresAt && s.tokenExpiresAt < now) return null;
  return s.accessToken;
}

export function liveThumbsDir(): string {
  return thumbsDirFor(resolveStateDir());
}

export function liveThumbDeps(): ThumbResolverDeps {
  const store = getContentIntelStore();
  return {
    dir: liveThumbsDir(),
    getRecord: (sc) => getThumbnail(sc),
    setRecord: (row) => setThumbnail(row),
    getReel: (sc) => {
      const r = store.getReel(sc);
      return r
        ? { shortcode: r.shortcode, url: r.url || null, post_id: r.post_id || null }
        : undefined;
    },
    graphToken: () => liveGraphToken(),
    videoPath: (sc) => cachedVideoPath(sc),
    ogImage: async (permalink) => (await fetchOgMetadata(permalink)).image ?? null,
  };
}

/** Resolve (and cache) a reel cover using every live source. */
export async function ensureLiveReelThumbnail(
  shortcode: string,
  opts: { force?: boolean; remoteUrl?: string | null } = {},
): Promise<ThumbResult | null> {
  await loadVideoResolver();
  return ensureReelThumbnail(shortcode, liveThumbDeps(), opts);
}

/**
 * The cover URL `content.intel.list` hands the UI:
 *   - cached file on disk → versioned gateway route (cache-busts on refresh)
 *   - not cached yet       → unversioned route; the first request resolves it
 *   - every source failed recently → null, so the UI shows its poster fallback
 */
export function reelThumbnailUrl(shortcode: string, now = Date.now()): string | null {
  const path = thumbCachePath(liveThumbsDir(), shortcode);
  if (!path) return null;
  const row = getThumbnail(shortcode);
  if (existsSync(path)) return thumbRouteUrl(shortcode, row?.ok === 1 ? row.fetched_at : null);
  if (row && row.ok === 0 && now - row.fetched_at < THUMB_NEGATIVE_TTL_MS) return null;
  return thumbRouteUrl(shortcode);
}

/** Test hook. */
export function _resetLiveThumbCaches(): void {
  videoPathCache.clear();
}
