/**
 * Resumable model downloads from the maker's Hugging Face repo, verified
 * against the sha256 Hugging Face publishes in its LFS metadata. Nothing that
 * is downloaded is ever executed; only .gguf files and Basalt .basalt packs are accepted.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CatalogFile } from "./catalog.js";

export type RemoteFile = CatalogFile & { sha256: string; size: number; url: string };

const HF = "https://huggingface.co";

/** sha256 + size from Hugging Face's tree API (LFS oid is the sha256). */
export async function resolveRemote(
  file: CatalogFile,
  f: typeof fetch = fetch,
): Promise<RemoteFile> {
  if (!/\.(gguf|basalt)$/.test(file.path) || file.path.includes(".."))
    throw new Error(`refusing ${file.path}`);
  const dir = path.posix.dirname(file.path);
  const api = `${HF}/api/models/${file.repo}/tree/main${dir === "." ? "" : `/${dir}`}`;
  const res = await f(api, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Hugging Face tree ${file.repo}: HTTP ${res.status}`);
  const rows = (await res.json()) as Array<{
    path: string;
    size: number;
    lfs?: { oid?: string; size?: number };
  }>;
  const row = rows.find((r) => r.path === file.path);
  const sha = row?.lfs?.oid;
  if (!row || !sha || !/^[a-f0-9]{64}$/.test(sha))
    throw new Error(`no published sha256 for ${file.repo}/${file.path}`);
  return {
    ...file,
    sha256: sha,
    size: row.lfs?.size ?? row.size,
    url: `${HF}/${file.repo}/resolve/main/${file.path}`,
  };
}

export async function sha256File(p: string): Promise<string> {
  const h = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(p, { highWaterMark: 8 << 20 })
      .on("data", (c) => h.update(c))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return h.digest("hex");
}

export type Progress = { done: number; total: number; phase: "download" | "verify" | "done" };

/**
 * Download to `<dest>.part` (resuming with a Range request), verify, then
 * rename. A file already at `dest` with the right hash is kept as is.
 */
export async function downloadVerified(
  remote: RemoteFile,
  dest: string,
  opts?: { fetch?: typeof fetch; onProgress?: (p: Progress) => void; signal?: AbortSignal },
): Promise<{ path: string; sha256: string; reused: boolean }> {
  const f = opts?.fetch ?? fetch;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest) && fs.statSync(dest).size === remote.size) {
    opts?.onProgress?.({ done: remote.size, total: remote.size, phase: "verify" });
    const got = await sha256File(dest);
    if (got === remote.sha256) return { path: dest, sha256: got, reused: true };
    fs.rmSync(dest);
  }
  const part = `${dest}.part`;
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  if (have > remote.size) {
    fs.rmSync(part);
    have = 0;
  }
  if (have < remote.size) {
    const res = await f(remote.url, {
      headers: have ? { Range: `bytes=${have}-` } : {},
      redirect: "follow",
      signal: opts?.signal,
    });
    if (!res.ok || !res.body) throw new Error(`download ${remote.path}: HTTP ${res.status}`);
    if (have && res.status !== 206) have = 0; // server ignored Range: start over
    const out = fs.createWriteStream(part, { flags: have ? "a" : "w" });
    let done = have;
    let last = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", () => r()));
        done += chunk.byteLength;
        if (Date.now() - last > 500) {
          last = Date.now();
          opts?.onProgress?.({ done, total: remote.size, phase: "download" });
        }
      }
    } finally {
      await new Promise<void>((r) => out.end(() => r()));
    }
  }
  opts?.onProgress?.({ done: remote.size, total: remote.size, phase: "verify" });
  const got = await sha256File(part);
  if (got !== remote.sha256) {
    fs.rmSync(part);
    throw new Error(`sha256 mismatch for ${remote.path}: expected ${remote.sha256}, got ${got}`);
  }
  fs.renameSync(part, dest);
  opts?.onProgress?.({ done: remote.size, total: remote.size, phase: "done" });
  return { path: dest, sha256: got, reused: false };
}
