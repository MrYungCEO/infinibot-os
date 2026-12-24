/**
 * GET /office-assets/<file> — images uploaded or FlyPic-generated for the
 * agent office / mesh map (src/office/store.ts).
 *
 * Names are content-hashed (<kind>-<sha256>.<ext>), so responses are
 * immutable and cached for a year. Only a strict name pattern is accepted,
 * and the resolved real path must sit directly in the assets dir (no
 * traversal, no symlink escape). The mime type comes from the extension the
 * store chose after sniffing the bytes; nosniff + a sandbox CSP keep a
 * browser from re-interpreting a file.
 */

import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

import {
  EXT_MIME,
  OFFICE_ASSET_URL_PREFIX,
  getOfficeStore,
  resolveOfficeAssetPath,
} from "../office/store.js";

export async function handleOfficeAssetsHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  opts: { assetsDir?: string } = {},
): Promise<boolean> {
  const url = req.url ?? "";
  if (!url.startsWith(OFFICE_ASSET_URL_PREFIX)) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405;
    res.setHeader("Allow", "GET, HEAD");
    res.end();
    return true;
  }
  let name: string;
  try {
    name = decodeURIComponent(url.slice(OFFICE_ASSET_URL_PREFIX.length).split(/[?#]/)[0] ?? "");
  } catch {
    name = "";
  }
  const assetsDir = opts.assetsDir ?? getOfficeStore().assetsDir;
  const file = resolveOfficeAssetPath(assetsDir, name);
  if (!file) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end("not found");
    return true;
  }
  const ext = path.extname(file).slice(1).toLowerCase();
  const stat = fs.statSync(file);
  res.statusCode = 200;
  res.setHeader("Content-Type", EXT_MIME[ext] ?? "application/octet-stream");
  res.setHeader("Content-Length", String(stat.size));
  res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
  res.setHeader("ETag", `"${path.basename(file, path.extname(file))}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
  // Textures for the 3D office load through WebGL/fetch.
  res.setHeader("Cross-Origin-Resource-Policy", "same-site");
  if (req.method === "HEAD") {
    res.end();
    return true;
  }
  if (req.headers["if-none-match"] === res.getHeader("ETag")) {
    res.statusCode = 304;
    res.removeHeader("Content-Length");
    res.end();
    return true;
  }
  await new Promise<void>((resolve) => {
    const stream = fs.createReadStream(file);
    stream.on("error", () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
      resolve();
    });
    stream.on("end", () => resolve());
    stream.pipe(res);
  });
  return true;
}
