/**
 * Backup & Transfer HTTP routes.
 *
 * Self-authenticating (mounted BEFORE the gateway auth gate):
 *   /transfer-inbox/<id>[/commit|/report]  — pairing-token inbox (src/transfer/direct.ts)
 *
 * Gateway-authenticated (after the gate, under /backup/ which is protected):
 *   GET /backup/transfer/download/<name>   — stream an export made by transfer.export
 *   PUT /backup/transfer/upload?name=<n>   — stream a bundle to disk for import
 *                                            (raw body; constant memory)
 */

import { ensureLocal, storageErrorMessage } from "../open-core/hosted-compat/storage/tiering.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

import { handleTransferInbox } from "../transfer/direct.js";
import { sendJson } from "./http-common.js";
import {
  requestRestartAfterImport,
  transferExportsDir,
  transferStateDir,
  transferUploadsDir,
} from "./server-methods/transfer.js";

const MAX_UPLOAD = 200 * 1024 * 1024 * 1024;

export async function handleTransferInboxRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  return handleTransferInbox(req, res, {
    stateDir: transferStateDir(),
    homeDir: os.homedir(),
    onImported: (report) => requestRestartAfterImport(report),
    log: (m) => console.warn(`[transfer] ${m}`),
  });
}

export async function handleTransferHttpRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://local");
  if (!url.pathname.startsWith("/backup/transfer/")) return false;
  const rest = url.pathname.slice("/backup/transfer/".length);
  if ((req.method === "GET" || req.method === "HEAD") && rest.startsWith("download/")) {
    const name = decodeURIComponent(rest.slice("download/".length));
    if (!/^[\w.-]+\.ibbundle$/.test(name)) {
      sendJson(res, 400, { error: "bad name" });
      return true;
    }
    const file = path.join(transferExportsDir(), name);
    // An export archived to cloud storage comes back before it streams.
    try {
      await ensureLocal(file);
    } catch (err) {
      sendJson(res, 503, { error: storageErrorMessage(err) ?? "storage unavailable" });
      return true;
    }
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      sendJson(res, 404, { error: "export not found (it is kept for the 3 newest exports)" });
      return true;
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.setHeader("Content-Length", String(size));
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "HEAD") {
      res.end();
      return true;
    }
    fs.createReadStream(file)
      .on("error", () => res.destroy())
      .pipe(res);
    return true;
  }
  if ((req.method === "PUT" || req.method === "POST") && rest === "upload") {
    const raw = url.searchParams.get("name") ?? "upload.ibbundle";
    const base = path.basename(raw).replace(/[^\w.-]/g, "_");
    const ext = /\.zip$/i.test(base) ? ".zip" : ".ibbundle";
    const name = `${Date.now()}-${base.replace(/\.(ibbundle|zip)$/i, "").slice(0, 60)}${ext}`;
    const dir = transferUploadsDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Only the newest few uploads are kept.
    for (const old of fs.readdirSync(dir).sort().slice(0, -4))
      fs.rmSync(path.join(dir, old), { force: true });
    const file = path.join(dir, name);
    const out = fs.createWriteStream(file, { mode: 0o600 });
    let n = 0;
    try {
      for await (const c of req) {
        n += (c as Buffer).length;
        if (n > MAX_UPLOAD) throw new Error("too large");
        if (!out.write(c)) await new Promise((r) => out.once("drain", r));
      }
      await new Promise<void>((resolve, reject) =>
        out.end((err?: Error | null) => (err ? reject(err) : resolve())),
      );
    } catch (err) {
      out.destroy();
      fs.rmSync(file, { force: true });
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
      return true;
    }
    sendJson(res, 200, { file: name, bytes: n });
    return true;
  }
  sendJson(res, 404, { error: "not found" });
  return true;
}
