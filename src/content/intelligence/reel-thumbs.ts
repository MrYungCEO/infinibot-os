/**
 * Content Intelligence — durable reel cover thumbnails.
 *
 * Why this exists (root cause): the backfill mirrored covers to
 * `<stateDir>/content-intel-thumbs/<shortcode>.jpg`, but `content.intel.list`
 * told the UI to load `/content-intel-thumbs/<shortcode>.jpg` — a path nothing
 * serves (it only existed if someone copied the files into `ui/public` and
 * rebuilt). The gateway answered with the SPA `index.html` (200 text/html), so
 * every `<img>` broke and the card hid it. The remote fallback was no better:
 * every stored Instagram CDN URL carries an `oe=` expiry, and new reels were never given a cover at all.
 *
 * The fix is a single resolver used at ingest/sync time and lazily by the
 * `/plugins/content-studio/thumb?shortcode=` route:
 *
 *   1. local cache file `<stateDir>/content-intel-thumbs/<shortcode>.jpg`
 *   2. the stored remote cover URL, if its `oe=` expiry has not passed
 *   3. a fresh `thumbnail_url` from the Graph API (when Instagram is connected
 *      and we know the media id)
 *   4. the public `og:image` of the reel permalink
 *   5. a frame extracted with ffmpeg from a locally downloaded mp4
 *
 * The first source that yields real image bytes is written to the cache, so
 * the UI only ever loads covers from the gateway — never from the IG CDN.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Route the control UI loads covers from (served by the content-studio plugin). */
export const REEL_THUMB_ROUTE = "/plugins/content-studio/thumb";

/** Don't re-try a reel whose every source failed for this long. */
export const THUMB_NEGATIVE_TTL_MS = 6 * 60 * 60 * 1000;

/** Treat a CDN URL as expired this long before its `oe=` deadline. */
const EXPIRY_SKEW_MS = 60 * 60 * 1000;

const SHORTCODE_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isSafeShortcode(shortcode: string): boolean {
  return SHORTCODE_RE.test(shortcode);
}

// ── Graph field selection ───────────────────────────────────────────────────

export interface GraphMediaLike {
  media_type?: string | null;
  media_url?: string | null;
  thumbnail_url?: string | null;
}

/** True when a URL points at a video file rather than an image. */
export function isLikelyVideoUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (/\.(mp4|mov|m4v|webm|m3u8)$/i.test(u.pathname)) return true;
    // IG video CDN paths look like /o1/v/t16/… or /v/t50.2886-16/…
    if (/\/t16\/|\/t50\.\d+-16\//.test(u.pathname)) return true;
    return false;
  } catch {
    return /\.(mp4|mov|m4v|webm)(\?|$)/i.test(url);
  }
}

/**
 * Pick the cover image URL for a Graph media object.
 *
 * For VIDEO / REELS `media_url` is the MP4 — only `thumbnail_url` is an image,
 * so we never fall back to `media_url` there. IMAGE posts use `media_url`;
 * carousels prefer `thumbnail_url` then `media_url` (when it is an image).
 */
export function pickGraphThumbnail(media: GraphMediaLike | null | undefined): string | null {
  if (!media) return null;
  const type = (media.media_type ?? "").toUpperCase();
  const thumb = media.thumbnail_url?.trim() || null;
  const url = media.media_url?.trim() || null;
  if (type === "VIDEO" || type === "REELS") {
    return thumb && !isLikelyVideoUrl(thumb) ? thumb : null;
  }
  if (type === "IMAGE") return url && !isLikelyVideoUrl(url) ? url : thumb;
  if (thumb && !isLikelyVideoUrl(thumb)) return thumb;
  if (url && !isLikelyVideoUrl(url)) return url;
  return null;
}

// ── CDN expiry ──────────────────────────────────────────────────────────────

/**
 * Expiry (ms epoch) of a signed Instagram/Facebook CDN URL, read from its
 * `oe=` query param (hex unix seconds). Null when the URL carries no expiry.
 */
export function cdnUrlExpiresAt(url: string | null | undefined): number | null {
  if (!url) return null;
  let oe: string | null = null;
  try {
    oe = new URL(url).searchParams.get("oe");
  } catch {
    oe = /[?&]oe=([0-9A-Fa-f]+)/.exec(url)?.[1] ?? null;
  }
  if (!oe || !/^[0-9A-Fa-f]{6,10}$/.test(oe)) return null;
  const sec = Number.parseInt(oe, 16);
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
}

/** True when a signed CDN URL has expired (or will within the skew window). */
export function isCdnUrlExpired(url: string | null | undefined, now = Date.now()): boolean {
  const at = cdnUrlExpiresAt(url);
  return at !== null && at - EXPIRY_SKEW_MS <= now;
}

// ── Cache keys / URLs ───────────────────────────────────────────────────────

export function thumbsDirFor(stateDir: string): string {
  return join(stateDir, "content-intel-thumbs");
}

/** `<dir>/<shortcode>.jpg`, or null for an unsafe shortcode (path traversal). */
export function thumbCachePath(dir: string, shortcode: string): string | null {
  if (!isSafeShortcode(shortcode)) return null;
  return join(dir, `${shortcode}.jpg`);
}

/** URL the UI loads a reel cover from. `version` busts the browser cache. */
export function thumbRouteUrl(shortcode: string, version?: number | null): string {
  const v = typeof version === "number" && version > 0 ? `&v=${version.toString(36)}` : "";
  return `${REEL_THUMB_ROUTE}?shortcode=${encodeURIComponent(shortcode)}${v}`;
}

// ── Source order ────────────────────────────────────────────────────────────

export type ThumbSource = "cache" | "remote" | "graph" | "og" | "ffmpeg";

export interface ThumbSourceInput {
  hasCacheFile: boolean;
  remoteUrl: string | null;
  /** Graph token available and the reel's media id is known. */
  graphAvailable: boolean;
  /** Reel has a public permalink worth scraping. */
  hasPermalink: boolean;
  /** A local mp4 exists for the reel. */
  hasLocalVideo: boolean;
  now?: number;
}

/** Ordered list of sources to try; the first one that yields an image wins. */
export function thumbSourceOrder(input: ThumbSourceInput): ThumbSource[] {
  if (input.hasCacheFile) return ["cache"];
  const out: ThumbSource[] = [];
  if (
    input.remoteUrl &&
    !isLikelyVideoUrl(input.remoteUrl) &&
    !isCdnUrlExpired(input.remoteUrl, input.now)
  ) {
    out.push("remote");
  }
  if (input.graphAvailable) out.push("graph");
  if (input.hasPermalink) out.push("og");
  if (input.hasLocalVideo) out.push("ffmpeg");
  return out;
}

// ── I/O helpers ─────────────────────────────────────────────────────────────

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Download an image URL to `dest` (atomic). False unless real image bytes arrived. */
export async function downloadThumbImage(
  url: string,
  dest: string,
  fetchImpl: FetchLike = fetch,
  timeoutMs = 15_000,
): Promise<boolean> {
  if (isLikelyVideoUrl(url)) return false;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { redirect: "follow", signal: ctrl.signal });
    if (!res.ok) return false;
    const ct = res.headers.get("content-type") ?? "";
    if (!/^image\//i.test(ct)) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength < 256) return false;
    writeAtomic(dest, buf);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function writeAtomic(dest: string, buf: Buffer): void {
  mkdirSync(join(dest, ".."), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, dest);
}

/** Grab one frame (~1 s in) of a local video as a JPEG cover. */
export function extractVideoFrame(
  videoPath: string,
  dest: string,
  timeoutMs = 20_000,
): Promise<boolean> {
  return new Promise((resolve) => {
    mkdirSync(join(dest, ".."), { recursive: true });
    const tmp = `${dest}.${process.pid}.tmp.jpg`;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(
        "ffmpeg",
        [
          "-y",
          "-loglevel",
          "error",
          "-ss",
          "1",
          "-i",
          videoPath,
          "-frames:v",
          "1",
          "-vf",
          "scale=480:-2",
          "-q:v",
          "4",
          tmp,
        ],
        { stdio: "ignore" },
      );
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        if (code === 0 && existsSync(tmp) && statSync(tmp).size > 256) {
          renameSync(tmp, dest);
          resolve(true);
          return;
        }
      } catch {
        // fall through
      }
      resolve(false);
    });
  });
}

/** Fresh cover URL for one media id from the Graph API (null on any failure). */
export async function fetchGraphThumbnail(
  mediaId: string,
  accessToken: string,
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  if (!/^\d{5,25}$/.test(mediaId)) return null;
  try {
    const url =
      `https://graph.facebook.com/v22.0/${mediaId}` +
      `?fields=media_type,media_url,thumbnail_url&access_token=${encodeURIComponent(accessToken)}`;
    const res = await fetchImpl(url);
    if (!res.ok) return null;
    return pickGraphThumbnail((await res.json()) as GraphMediaLike);
  } catch {
    return null;
  }
}

// ── Resolver ────────────────────────────────────────────────────────────────

export interface ThumbRecord {
  shortcode: string;
  thumbnail_url: string | null;
  local_path: string | null;
  fetched_at: number;
  ok: number;
}

export interface ThumbReelInfo {
  shortcode: string;
  url: string | null;
  post_id: string | null;
}

export interface ThumbResolverDeps {
  dir: string;
  getRecord: (shortcode: string) => ThumbRecord | undefined;
  setRecord: (row: ThumbRecord) => void;
  getReel: (shortcode: string) => ThumbReelInfo | undefined;
  /** Graph access token, if Instagram is connected. */
  graphToken?: () => string | null;
  /** Local mp4 for the reel, if downloaded. */
  videoPath?: (shortcode: string) => string | null;
  /** og:image of a public permalink. */
  ogImage?: (permalink: string) => Promise<string | null>;
  fetchImpl?: FetchLike;
  extractFrame?: (videoPath: string, dest: string) => Promise<boolean>;
  now?: () => number;
}

export interface ThumbResult {
  path: string;
  source: ThumbSource;
  version: number;
}

const inflight = new Map<string, Promise<ThumbResult | null>>();

/**
 * Make sure a reel has a cached cover on disk and return it, trying each
 * source in {@link thumbSourceOrder}. Concurrent calls for the same reel share
 * one attempt; a reel whose sources all failed is not retried for
 * {@link THUMB_NEGATIVE_TTL_MS} (unless `opts.force`).
 */
export function ensureReelThumbnail(
  shortcode: string,
  deps: ThumbResolverDeps,
  opts: { force?: boolean; remoteUrl?: string | null } = {},
): Promise<ThumbResult | null> {
  const key = `${deps.dir}\0${shortcode}`;
  const pending = inflight.get(key);
  if (pending) return pending;
  const run = resolveThumb(shortcode, deps, opts).finally(() => inflight.delete(key));
  inflight.set(key, run);
  return run;
}

async function resolveThumb(
  shortcode: string,
  deps: ThumbResolverDeps,
  opts: { force?: boolean; remoteUrl?: string | null },
): Promise<ThumbResult | null> {
  const dest = thumbCachePath(deps.dir, shortcode);
  if (!dest) return null;
  const now = deps.now?.() ?? Date.now();
  const record = deps.getRecord(shortcode);

  if (existsSync(dest)) {
    let version = record?.fetched_at ?? 0;
    if (!record || record.ok !== 1 || record.local_path !== dest) {
      version = Math.floor(statSync(dest).mtimeMs);
      deps.setRecord({
        shortcode,
        thumbnail_url: record?.thumbnail_url ?? null,
        local_path: dest,
        fetched_at: version,
        ok: 1,
      });
    }
    return { path: dest, source: "cache", version };
  }

  if (
    !opts.force &&
    !opts.remoteUrl &&
    record &&
    record.ok === 0 &&
    now - record.fetched_at < THUMB_NEGATIVE_TTL_MS
  ) {
    return null;
  }

  const reel = deps.getReel(shortcode);
  const token = deps.graphToken?.() ?? null;
  const mediaId = reel?.post_id ?? null;
  const video = deps.videoPath?.(shortcode) ?? null;
  const remoteUrl = opts.remoteUrl ?? record?.thumbnail_url ?? null;
  const order = thumbSourceOrder({
    hasCacheFile: false,
    remoteUrl,
    graphAvailable: Boolean(token && mediaId),
    hasPermalink: Boolean(reel?.url && deps.ogImage),
    hasLocalVideo: Boolean(video),
    now,
  });

  const fetchImpl = deps.fetchImpl ?? fetch;
  for (const source of order) {
    let imageUrl: string | null = null;
    let got = false;
    try {
      if (source === "remote") {
        imageUrl = remoteUrl;
      } else if (source === "graph" && token && mediaId) {
        imageUrl = await fetchGraphThumbnail(mediaId, token, fetchImpl);
      } else if (source === "og" && reel?.url && deps.ogImage) {
        imageUrl = await deps.ogImage(reel.url);
      } else if (source === "ffmpeg" && video) {
        got = await (deps.extractFrame ?? extractVideoFrame)(video, dest);
      }
      if (imageUrl) got = await downloadThumbImage(imageUrl, dest, fetchImpl);
    } catch {
      got = false;
    }
    if (got) {
      const version = deps.now?.() ?? Date.now();
      deps.setRecord({
        shortcode,
        thumbnail_url: imageUrl ?? remoteUrl,
        local_path: dest,
        fetched_at: version,
        ok: 1,
      });
      return { path: dest, source, version };
    }
  }

  deps.setRecord({
    shortcode,
    thumbnail_url: remoteUrl,
    local_path: null,
    fetched_at: now,
    ok: 0,
  });
  return null;
}

/** Test hook: forget in-flight attempts. */
export function _resetThumbInflight(): void {
  inflight.clear();
}
