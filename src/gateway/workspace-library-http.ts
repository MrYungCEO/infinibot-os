/**
 * Files for the App Builder Library panel.
 *
 *   GET /api/workspace/library/preview/<v1 preview path>   thumbnails from the UI Forge Library API
 *   GET /api/workspace/library/generated/<file>            pictures made with "Generate instead"
 *   GET /api/workspace/library/live/<key>/<file>           compiled live previews (component, motion board)
 *
 * The browser never talks to the Library API's own port. Gated like every
 * /api/ route (Cloud: the workspace ticket).
 */
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

import { liveRoot } from "../workspace/library/builder.js";
import { generatedDir } from "../workspace/library/media.js";
import { libraryPreview } from "../workspace/library/service.js";
import { streamFile } from "./workspace-forge-http.js";

export const LIBRARY_HTTP_PREFIX = "/api/workspace/library/";

function send(res: ServerResponse, status: number, text: string): true {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(text);
  return true;
}

export async function handleWorkspaceLibraryHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  if (!req.url?.startsWith(LIBRARY_HTTP_PREFIX)) return false;
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD" });
    res.end();
    return true;
  }
  let parts: string[];
  try {
    parts = new URL(req.url, "http://gateway.local").pathname
      .slice(LIBRARY_HTTP_PREFIX.length)
      .split("/")
      .map(decodeURIComponent);
  } catch {
    return send(res, 400, "bad path");
  }
  if (parts.some((p) => p === ".." || p === "." || /[\\/]/.test(p) || p.includes("\u0000")))
    return send(res, 403, "forbidden");
  const [kind, ...rest] = parts;
  const headers = { "X-Content-Type-Options": "nosniff" };

  if (kind === "preview") {
    try {
      const got = await libraryPreview(`/v1/previews/${rest.join("/")}`);
      if (!got) return send(res, 404, "not found");
      res.writeHead(200, {
        ...headers,
        "Content-Type": got.type,
        "Content-Length": String(got.body.length),
        "Cache-Control": "private, max-age=3600",
      });
      res.end(req.method === "HEAD" ? undefined : got.body);
    } catch {
      return send(res, 503, "library offline");
    }
    return true;
  }
  if (kind === "generated" && rest.length === 1) {
    const file = path.join(generatedDir(), rest[0]!);
    if (!/^gen-[\da-f]+\.(webp|png)$/.test(rest[0]!) || !fs.existsSync(file))
      return send(res, 404, "not found");
    streamFile(req, res, file, { ...headers, "Cache-Control": "private, max-age=3600" });
    return true;
  }
  if (kind === "live" && /^[\da-f]{24}$/.test(rest[0] ?? "")) {
    const file = path.join(
      liveRoot(),
      ...rest.slice(0, 1),
      ...(rest.slice(1).filter(Boolean).length ? rest.slice(1) : ["index.html"]),
    );
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, "not found");
    streamFile(req, res, file, {
      ...headers,
      "Cache-Control": file.endsWith(".html") ? "no-cache" : "private, max-age=3600",
    });
    return true;
  }
  return send(res, 404, "not found");
}
