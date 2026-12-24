/**
 * GET /plugins/content-studio/thumb?shortcode=<sc> (served by the
 * content-studio plugin) — the reel cover the Content Intelligence page shows.
 *
 * Serves `<stateDir>/content-intel-thumbs/<sc>.jpg`. On a miss it resolves a
 * cover once (fresh CDN URL → Graph `thumbnail_url` → og:image → ffmpeg frame
 * from the local mp4, see src/content/intelligence/reel-thumbs.ts), caches it
 * and serves it. 404 when nothing worked — the UI then draws its poster.
 */

import { createReadStream, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";

import { isSafeShortcode } from "../content/intelligence/reel-thumbs.js";

export async function serveReelThumbnail(
  shortcode: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  if (!shortcode || !isSafeShortcode(shortcode)) {
    res.statusCode = 400;
    res.end();
    return true;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET, HEAD");
    res.end();
    return true;
  }

  const { ensureLiveReelThumbnail } = await import("../content/intelligence/reel-thumbs-live.js");
  let path: string | null = null;
  try {
    path = (await ensureLiveReelThumbnail(shortcode))?.path ?? null;
  } catch {
    path = null;
  }

  let size = 0;
  if (path) {
    try {
      size = statSync(path).size;
    } catch {
      path = null;
    }
  }
  if (!path) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end("no cover for this reel");
    return true;
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Content-Length", String(size));
  // Versioned URLs (`&v=`) change whenever the cover is re-fetched.
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  createReadStream(path).pipe(res);
  return true;
}
