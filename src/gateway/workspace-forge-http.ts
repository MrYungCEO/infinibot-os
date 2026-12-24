/**
 * Workspace Live / Replay — files for UI Forge runs.
 *
 *   GET /api/workspace/forge/<runId>/file/<rel>            shots, interaction clips, the built app (app/dist, base './')
 *   GET /api/workspace/forge/<runId>/replay/replay-<v>[.components|.sections].mp4  rendered replay (v = 16x9 | 9x16), ?download=1 to save
 *
 *   GET /api/workspace/forge/<runId>/site/<rel>            the run's built site (app/dist, or app/ when it is plain HTML)
 *   GET /api/workspace/forge/<runId>/thumb                 project card cover (640 px webp of the newest screenshot)
 *
 * Gated like every /api/ route (cookie / bearer; Cloud previews via the
 * workspace ticket). Paths resolve only through ui-forge's runFile(), which
 * allows rounds/, final/ and app/dist/ and rejects traversal. Range requests
 * are honoured so <video> can seek.
 */
import { createReadStream, mkdirSync, renameSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";

import { coverShot, rebaseSiteLinks, siteFile, siteRoot } from "../workspace/forge/projects.js";
import { FORGE_HTTP_PREFIX, FORGE_RUN_ID_RE, getTimeline } from "../workspace/forge/ui-forge.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".txt": "text/plain; charset=utf-8",
};

export function forgeMime(file: string): string {
  return MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

function send(res: ServerResponse, status: number, text: string): true {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(text);
  return true;
}

/** Stream a file with HTTP Range support (206 / 416). */
export function streamFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  headers: Record<string, string> = {},
): void {
  let size: number;
  try {
    size = statSync(file).size;
  } catch {
    send(res, 404, "not found");
    return;
  }
  const base = { "Content-Type": forgeMime(file), "Accept-Ranges": "bytes", ...headers };
  const range = req.headers.range;
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2])) {
    let start: number;
    let end: number;
    if (!m[1]) {
      // suffix range: last N bytes
      start = Math.max(0, size - Number(m[2]));
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    }
    if (start > end || start >= size) {
      res.writeHead(416, { ...base, "Content-Range": `bytes */${size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...base,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1),
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...base, "Content-Length": String(size) });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(file).pipe(res);
}

/** A file of a built site, with its root-relative links pointed at `base` (see rebaseSiteLinks). */
function sendSiteFile(
  req: IncomingMessage,
  res: ServerResponse,
  site: { root: string; file: string; base: string },
  headers: Record<string, string>,
): void {
  const text = rebaseSiteLinks(site.root, site.file, site.base);
  if (text === null) {
    streamFile(req, res, site.file, headers);
    return;
  }
  const body = Buffer.from(text, "utf8");
  res.writeHead(200, {
    "Content-Type": forgeMime(site.file),
    ...headers,
    "Content-Length": String(body.length),
  });
  res.end(req.method === "HEAD" ? undefined : body);
}

const THUMB_WIDTH = 640;

/** Small webp of a 1440 px screenshot, cached in the temp dir; the screenshot itself when that fails. */
async function thumbFile(runId: string, cover: { file: string; mtime: number }): Promise<string> {
  const dir = path.join(os.tmpdir(), `infinibot-forge-thumbs-${process.getuid?.() ?? 0}`);
  const out = path.join(dir, `${runId}-${Math.round(cover.mtime)}.webp`);
  try {
    if (statSync(out).size > 0) return out;
  } catch {
    /* not cached yet */
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const sharp = (await import("sharp")).default;
    const tmp = `${out}.${process.pid}-${Math.random().toString(36).slice(2)}`;
    await sharp(cover.file).resize({ width: THUMB_WIDTH }).webp({ quality: 76 }).toFile(tmp);
    renameSync(tmp, out);
    return out;
  } catch {
    return cover.file;
  }
}

export async function handleWorkspaceForgeHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  if (!req.url || !req.url.startsWith(FORGE_HTTP_PREFIX)) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    res.end();
    return true;
  }
  const url = new URL(req.url, "http://gateway.local");
  const parts = url.pathname.slice(FORGE_HTTP_PREFIX.length).split("/");
  let runId: string;
  let rest: string[];
  try {
    runId = decodeURIComponent(parts[0] ?? "");
    rest = parts.slice(2).map((p) => decodeURIComponent(p));
  } catch {
    return send(res, 400, "bad path");
  }
  const kind = parts[1];
  if (!FORGE_RUN_ID_RE.test(runId) || runId.startsWith(".")) return send(res, 400, "bad run id");
  if (rest.some((p) => p === ".." || p === "." || p.includes("\0") || p.includes("\\"))) {
    return send(res, 403, "forbidden");
  }

  let tl: Awaited<ReturnType<typeof getTimeline>>;
  try {
    tl = await getTimeline();
  } catch {
    return send(res, 404, "UI Forge is not available on this host");
  }

  if (kind === "file") {
    const rel = rest.join("/") || "app/dist/index.html";
    let file: string | null = null;
    try {
      file = tl.runFile(runId, rel.endsWith("/") ? `${rel}index.html` : rel);
      // directory-style request into the build (…/app/dist) → its index.html
      if (!file && !path.extname(rel))
        file = tl.runFile(runId, `${rel.replace(/\/$/, "")}/index.html`);
    } catch {
      file = null;
    }
    if (!file) return send(res, 404, "file not found");
    const immutable = /\/(assets)\//.test(file) || /\.png$/i.test(file);
    const headers = {
      "Cache-Control": immutable ? "private, max-age=300" : "no-cache",
      "X-Content-Type-Options": "nosniff",
    };
    if (rel.startsWith("app/dist/")) {
      const base = `${FORGE_HTTP_PREFIX}${encodeURIComponent(runId)}/file/app/dist`;
      const root = path.join(tl.runDir(runId), "app", "dist");
      sendSiteFile(req, res, { root, file, base }, headers);
    } else streamFile(req, res, file, headers);
    return true;
  }

  if (kind === "site") {
    if (parts.length === 2) {
      // Without the slash the page's ./assets would resolve one level up.
      res.writeHead(302, {
        Location: `${url.pathname.split("/").pop()}/`,
        "Cache-Control": "no-store",
      });
      res.end();
      return true;
    }
    const root = siteRoot(tl.runDir(runId))?.dir;
    const file = siteFile(tl.runDir(runId), rest.join("/"));
    if (!root || !file) return send(res, 404, "file not found");
    const base = `${FORGE_HTTP_PREFIX}${encodeURIComponent(runId)}/site`;
    sendSiteFile(
      req,
      res,
      { root, file, base },
      {
        "Cache-Control": /\/assets\//.test(file) ? "private, max-age=300" : "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    );
    return true;
  }

  if (kind === "thumb") {
    const cover = coverShot(tl.runDir(runId));
    if (!cover) return send(res, 404, "no screenshot yet");
    streamFile(req, res, await thumbFile(runId, cover), {
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
    return true;
  }

  if (kind === "replay") {
    const m = /^replay-((?:16x9|9x16)(?:\.(?:components|sections))?)\.mp4$/.exec(rest[0] ?? "");
    if (!m || rest.length !== 1) return send(res, 404, "not found");
    const file = path.join(tl.OUT_DIR, runId, `replay-${m[1]}.mp4`);
    if (!path.resolve(file).startsWith(path.resolve(tl.OUT_DIR) + path.sep))
      return send(res, 403, "forbidden");
    const download = url.searchParams.get("download") === "1";
    streamFile(req, res, file, {
      "Cache-Control": "private, max-age=60",
      ...(download
        ? { "Content-Disposition": `attachment; filename="${runId}-replay-${m[1]}.mp4"` }
        : {}),
    });
    return true;
  }

  return send(res, 404, "not found");
}
