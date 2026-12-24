/**
 * Install solidcraft-cli from the OFFICIAL GitHub release of
 * tangency-labs/solidcraft only, into the user's home (no sudo / admin):
 *
 *  1. read the release from api.github.com (a pinned tag or "latest", which
 *     GitHub defines as the newest non-prerelease),
 *  2. pick the CLI archive for this OS/arch and SHA256SUMS.txt,
 *  3. refuse any download URL outside github.com/tangency-labs/solidcraft,
 *  4. check free disk space, download, verify SHA-256 against SHA256SUMS.txt
 *     (no published checksum = no install),
 *  5. extract into <installRoot>/<version>/ and point current.json at it.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { installRoot, REPO, versionOf } from "./locate.js";

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
}
export interface Release {
  tag_name: string;
  prerelease: boolean;
  assets: ReleaseAsset[];
}

export interface InstallResult {
  ok: true;
  version: string;
  binary: string;
  asset: string;
  sha256: string;
  dir: string;
  alreadyInstalled: boolean;
}

export type InstallProgress = (stage: string, detail?: Record<string, unknown>) => void;

const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const MAX_ASSET_BYTES = 700 * 1024 * 1024;

/** The CLI archive suffix for an OS/arch, or null when SolidCraft ships none. */
export function cliAssetSuffix(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  if (platform === "linux") return arch === "x64" ? "linux-x86_64.tar.gz" : arch === "arm64" ? "linux-aarch64.tar.gz" : null;
  if (platform === "darwin") return "macos-universal.zip";
  if (platform === "win32") return arch === "x64" ? "windows-x64.zip" : arch === "arm64" ? "windows-arm64.zip" : arch === "ia32" ? "windows-x86.zip" : null;
  if (platform === "freebsd") return arch === "x64" ? "freebsd-x86_64.tar.gz" : null;
  return null;
}

export function pickCliAsset(release: Release, platform: NodeJS.Platform = process.platform, arch: string = process.arch): { asset: ReleaseAsset; sums: ReleaseAsset } {
  const suffix = cliAssetSuffix(platform, arch);
  if (!suffix) throw new Error(`SolidCraft publishes no CLI build for ${platform}/${arch}.`);
  const asset = release.assets.find((a) => a.name.startsWith("solidcraft-cli-") && a.name.endsWith(`-${suffix}`));
  if (!asset) throw new Error(`Release ${release.tag_name} has no solidcraft-cli asset for ${platform}/${arch} (*-${suffix}).`);
  const sums = release.assets.find((a) => a.name === "SHA256SUMS.txt");
  if (!sums) throw new Error(`Release ${release.tag_name} publishes no SHA256SUMS.txt, so the download cannot be verified. Not installing.`);
  for (const a of [asset, sums]) assertOfficialUrl(a.browser_download_url);
  if (asset.size > MAX_ASSET_BYTES) throw new Error(`${asset.name} is ${asset.size} bytes, larger than the ${MAX_ASSET_BYTES} byte safety cap.`);
  return { asset, sums };
}

export function assertOfficialUrl(url: string): void {
  if (!url.startsWith(DOWNLOAD_PREFIX) || url.includes("..")) {
    throw new Error(`Refusing download from ${url}: only official ${REPO} GitHub releases are allowed.`);
  }
}

/** Parse "hash  name" lines. */
export function parseSha256Sums(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());
    if (m) out.set(m[2], m[1].toLowerCase());
  }
  return out;
}

export function versionFromTag(tag: string): string {
  return tag.replace(/^v/i, "");
}

async function fetchJson(url: string, fetchImpl: typeof fetch): Promise<unknown> {
  const res = await fetchImpl(url, { headers: { accept: "application/vnd.github+json", "user-agent": "infinibot-solidcraft-plugin" } });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}${res.status === 403 ? " (rate limited? try again later)" : ""}`);
  return res.json();
}

export async function fetchRelease(tag: string, fetchImpl: typeof fetch = fetch): Promise<Release> {
  const url = tag === "latest" ? `https://api.github.com/repos/${REPO}/releases/latest` : `https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`;
  const r = (await fetchJson(url, fetchImpl)) as Release;
  if (!r || typeof r.tag_name !== "string" || !Array.isArray(r.assets)) throw new Error(`Unexpected GitHub release payload from ${url}`);
  return r;
}

async function download(url: string, dest: string, fetchImpl: typeof fetch, progress?: InstallProgress): Promise<string> {
  assertOfficialUrl(url);
  const res = await fetchImpl(url, { headers: { "user-agent": "infinibot-solidcraft-plugin" }, redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status} for ${url}`);
  const hash = createHash("sha256");
  const out = fs.createWriteStream(dest);
  let bytes = 0;
  let lastReport = 0;
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_ASSET_BYTES) throw new Error("Download exceeded the size cap.");
      hash.update(value);
      if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
      if (progress && bytes - lastReport > 8 * 1024 * 1024) {
        lastReport = bytes;
        progress("downloading", { bytes });
      }
    }
  } finally {
    await new Promise<void>((r) => out.end(() => r()));
  }
  return hash.digest("hex");
}

function run(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout: 300_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, _o, stderr) =>
      err ? reject(new Error(`${cmd} ${args.join(" ")} failed: ${String(stderr || err.message).trim().slice(0, 400)}`)) : resolve(),
    );
  });
}

function findBinary(dir: string, depth = 3): string | null {
  const exe = process.platform === "win32" ? "solidcraft-cli.exe" : "solidcraft-cli";
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) if (e.isFile() && e.name === exe) return path.join(dir, e.name);
  if (depth <= 0) return null;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = findBinary(path.join(dir, e.name), depth - 1);
    if (hit) return hit;
  }
  return null;
}

export function freeBytes(dir: string): number | null {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

export async function installSolidcraft(opts: { tag?: string; fetchImpl?: typeof fetch; root?: string; progress?: InstallProgress } = {}): Promise<InstallResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const root = opts.root ?? installRoot();
  const progress = opts.progress;
  progress?.("release", { tag: opts.tag ?? "latest" });
  const release = await fetchRelease(opts.tag ?? "latest", fetchImpl);
  const version = versionFromTag(release.tag_name);
  const { asset, sums } = pickCliAsset(release);
  const dir = path.join(root, version);

  const existing = findBinary(dir);
  if (existing) {
    const v = await versionOf(existing).catch(() => null);
    if (v) {
      writeCurrent(root, version, existing);
      return { ok: true, version, binary: existing, asset: asset.name, sha256: "", dir, alreadyInstalled: true };
    }
  }

  const free = freeBytes(root);
  const need = asset.size * 3 + 200 * 1024 * 1024;
  if (free !== null && free < need) {
    throw new Error(`Not enough disk space in ${root}: ${Math.round(free / 1e6)} MB free, ~${Math.round(need / 1e6)} MB needed.`);
  }

  const staging = path.join(root, `.staging-${version}-${process.pid}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    progress?.("checksums", { asset: sums.name });
    const sumsFile = path.join(staging, "SHA256SUMS.txt");
    await download(sums.browser_download_url, sumsFile, fetchImpl);
    const expected = parseSha256Sums(fs.readFileSync(sumsFile, "utf8")).get(asset.name);
    if (!expected) throw new Error(`SHA256SUMS.txt has no line for ${asset.name}. Not installing.`);

    progress?.("downloading", { asset: asset.name, size: asset.size });
    const archive = path.join(staging, asset.name);
    const actual = await download(asset.browser_download_url, archive, fetchImpl, progress);
    if (actual !== expected) throw new Error(`Checksum mismatch for ${asset.name}: expected ${expected}, got ${actual}. Download deleted.`);

    progress?.("extracting", { asset: asset.name });
    const extractDir = path.join(staging, "x");
    fs.mkdirSync(extractDir);
    // bsdtar (macOS, Windows 10+) also reads .zip; GNU tar handles .tar.gz.
    await run("tar", asset.name.endsWith(".zip") ? ["-xf", archive] : ["-xzf", archive], extractDir);
    const bin = findBinary(extractDir);
    if (!bin) throw new Error(`${asset.name} contained no solidcraft-cli executable.`);
    if (process.platform !== "win32") fs.chmodSync(bin, 0o755);

    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(extractDir, dir);
    const finalBin = findBinary(dir);
    if (!finalBin) throw new Error("Install folder lost the binary after the move.");
    const v = await versionOf(finalBin);
    writeCurrent(root, v, finalBin);
    progress?.("done", { version: v });
    return { ok: true, version: v, binary: finalBin, asset: asset.name, sha256: actual, dir, alreadyInstalled: false };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function writeCurrent(root: string, version: string, binary: string): void {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "current.json"), `${JSON.stringify({ version, binary, repo: REPO, installedAt: new Date().toISOString() }, null, 2)}\n`);
}
