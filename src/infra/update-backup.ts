/**
 * Verified pre-update snapshots of the InfiniBot state dir (`~/.infinibot`).
 *
 * Every update path — the desktop auto-updater, `infinibot update`, the
 * gateway self-updater, the npm/pnpm global install from the UI and plugin
 * updates — calls {@link ensureBackupBeforeUpdate} first. When the snapshot
 * cannot be written AND read back with matching checksums the call throws an
 * {@link UpdateBackupError} and the caller must abort the update.
 *
 * Layout (outside the state dir so a restore never rotates its own source):
 *
 *   <backupsRoot>/<id>/state.tar.gz     gzip tar of the state dir (modes kept)
 *   <backupsRoot>/<id>/manifest.json    version, reason, per-file sha256, archive sha256
 *
 * `<backupsRoot>` = $INFINIBOT_UPDATE_BACKUP_DIR or `<stateDir>-backups`
 * (`~/.infinibot-backups`). Directories are 0700 and files 0600 because the
 * archive carries `secrets/`, credentials and session transcripts.
 */

import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import * as tar from "tar";

import { resolveSharedDir } from "../config/paths.js";
import { readInfinibotVersion } from "./backup.js";

export const UPDATE_BACKUP_FORMAT_VERSION = 1;
export const DEFAULT_UPDATE_BACKUP_KEEP = 5;
/** Free space that must remain after the archive is written. */
export const UPDATE_BACKUP_MIN_FREE_BYTES = 512 * 1024 * 1024;
/** Single files above this are recorded as skipped (VM images, model blobs). */
export const UPDATE_BACKUP_MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;

const ARCHIVE_NAME = "state.tar.gz";
const MANIFEST_NAME = "manifest.json";

/** Top-level dirs of the state dir that are caches, build trees or tool runtimes. */
const TOP_LEVEL_EXCLUDES = new Set<string>([
  "browser",
  "browser-profiles",
  "chrome-wall",
  "media",
  "sandboxes",
  "logs",
  "tmp",
  "build",
  "worktrees",
  "backups",
  "spawn-runs",
  "subagents",
  "verification",
  "manual-runs",
  "tools",
  "mt5-tools",
  "mt5-wine",
  "android-build-tools",
  "robovoice-runtime-test",
  "cumulative-skills",
  "work-activity",
]);

/** Dir names that are never user data, at any depth. */
const ANY_DEPTH_EXCLUDES = new Set<string>([
  "node_modules",
  ".git",
  ".cache",
  "Cache",
  "Code Cache",
  "GPUCache",
  "__pycache__",
  ".venv",
  "venv",
]);

function isExcludedFile(name: string): boolean {
  // Keep `-wal` (it holds the newest SQLite pages of a running gateway); the
  // shared-memory index, sockets, locks and pid files are rebuilt on start.
  return (
    name.endsWith("-shm") ||
    name.endsWith(".sock") ||
    name.endsWith(".lock") ||
    name.endsWith(".pid") ||
    name === "auto-update-state.json"
  );
}

export type UpdateBackupReason =
  | "desktop-update"
  | "cli-update"
  | "gateway-update"
  | "npm-update"
  | "plugin-update"
  | "manual"
  | "pre-restore"
  | (string & {});

export type UpdateBackupFile = { path: string; size: number; sha256: string; mode: number };

export type UpdateBackupManifest = {
  format: number;
  id: string;
  createdAt: string;
  reason: UpdateBackupReason;
  appVersion: string | null;
  targetVersion: string | null;
  sourceDir: string;
  hostname: string;
  platform: string;
  archive: { name: string; bytes: number; sha256: string };
  fileCount: number;
  totalBytes: number;
  files: UpdateBackupFile[];
  skipped: Array<{ path: string; reason: string }>;
};

export type UpdateBackupSummary = Omit<UpdateBackupManifest, "files"> & {
  dir: string;
  archivePath: string;
};

export type UpdateBackupErrorCode =
  | "disk-space"
  | "create-failed"
  | "verify-failed"
  | "file-locked"
  | "not-found"
  | "restore-failed";

export class UpdateBackupError extends Error {
  readonly code: UpdateBackupErrorCode;
  constructor(code: UpdateBackupErrorCode, message: string) {
    super(message);
    this.name = "UpdateBackupError";
    this.code = code;
  }
}

export type UpdateBackupLogger = { info?: (msg: string) => void; warn?: (msg: string) => void };

export function resolveUpdateBackupRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.INFINIBOT_UPDATE_BACKUP_DIR?.trim();
  if (override) return path.resolve(override);
  const shared = resolveSharedDir(env).replace(/[\\/]+$/, "");
  return `${shared}-backups`;
}

export function resolveUpdateBackupKeep(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.INFINIBOT_UPDATE_BACKUP_KEEP);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_UPDATE_BACKUP_KEEP;
}

function backupId(now: Date, reason: string): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const safeReason = reason.replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 32) || "backup";
  return `${stamp}_${safeReason}`;
}

type PlannedFile = { rel: string; size: number };

async function planFiles(
  sourceDir: string,
  maxFileBytes: number,
): Promise<{ files: PlannedFile[]; skipped: Array<{ path: string; reason: string }> }> {
  const files: PlannedFile[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  const walk = async (rel: string): Promise<void> => {
    const abs = rel ? path.join(sourceDir, rel) : sourceDir;
    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(abs, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        skipped.push({
          path: rel.split(path.sep).join("/") || ".",
          reason: `folder could not be read (${(err as NodeJS.ErrnoException).code ?? "error"})`,
        });
      }
      return;
    }
    for (const entry of entries) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!rel && TOP_LEVEL_EXCLUDES.has(entry.name)) continue;
        if (ANY_DEPTH_EXCLUDES.has(entry.name)) continue;
        if (entry.name.startsWith(".bak-") || /\.bak-\d/.test(entry.name)) continue;
        await walk(childRel);
        continue;
      }
      if (!entry.isFile() || isExcludedFile(entry.name)) continue;
      let size = 0;
      try {
        size = (await fs.stat(path.join(sourceDir, childRel))).size;
      } catch {
        continue; // vanished
      }
      const posixRel = childRel.split(path.sep).join("/");
      if (size > maxFileBytes) {
        skipped.push({ path: posixRel, reason: `larger than ${formatBytes(maxFileBytes)}` });
        continue;
      }
      files.push({ rel: posixRel, size });
    }
  };
  await walk("");
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, skipped };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export type FreeSpaceProbe = (dir: string) => Promise<number | null>;

const defaultFreeSpace: FreeSpaceProbe = async (dir) => {
  try {
    const s = await fs.statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
};

async function sha256File(file: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    fsSync
      .createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return hash.digest("hex");
}

// ── writing the archive from a folder that is in use ────────────────────────
// The gateway keeps running during the backup, so files appear, shrink, get
// replaced and vanish while we read. tar's own file mode turns any of those
// into an error for the WHOLE archive, which refused the update. Each file is
// read to a stable copy first, so a change under our feet costs one re-read.

/** Files up to this size are held in memory; larger ones get a copy on disk. */
const STABLE_IN_MEMORY_BYTES = 16 * 1024 * 1024;
const READ_AHEAD = 8;
/** Another program (antivirus, search indexer, a database) may hold a file for a moment. */
const LOCKED_RETRY_DELAYS_MS = [100, 300, 1000, 2500];
const LOCKED_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ETXTBSY", "EAGAIN"]);

type StableFile = {
  rel: string;
  size: number;
  mode: number;
  mtime: Date;
  content: Buffer | { copy: string };
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function readStableOnce(abs: string, rel: string, copy: string): Promise<StableFile> {
  const fh = await fs.open(abs, "r");
  try {
    const st = await fh.stat();
    const meta = { rel, mode: st.mode & 0o777, mtime: st.mtime };
    if (st.size <= STABLE_IN_MEMORY_BYTES) {
      const content = await fh.readFile();
      return { ...meta, size: content.length, content };
    }
    // `end` bounds a file that grows while we copy it.
    await pipeline(
      fh.createReadStream({ start: 0, end: st.size - 1, autoClose: false }),
      fsSync.createWriteStream(copy, { mode: 0o600 }),
    );
    return { ...meta, size: (await fs.stat(copy)).size, content: { copy } };
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/** null = the file was removed while the backup ran, so there is nothing to keep. */
async function readStable(
  sourceDir: string,
  rel: string,
  copy: string,
  delays: number[],
): Promise<StableFile | null> {
  const abs = path.join(sourceDir, ...rel.split("/"));
  let missing = 0;
  for (let attempt = 0; ; ) {
    try {
      return await readStableOnce(abs, rel, copy);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (code === "ENOENT") {
        // A rename-over replaces the file in two steps on some systems: look twice.
        if (missing++ > 0) return null;
        await wait(50);
        continue;
      }
      if (!LOCKED_CODES.has(code)) throw err;
      if (attempt >= delays.length) {
        throw new UpdateBackupError(
          "file-locked",
          `"${rel}" is being used by another program and can't be read (${code})`,
        );
      }
      await wait(delays[attempt++]);
    }
  }
}

async function writeArchive(opts: {
  sourceDir: string;
  rels: string[];
  archivePath: string;
  lockedRetryDelaysMs: number[];
  onBytes: (n: number) => void;
}): Promise<{ written: UpdateBackupFile[]; vanished: string[] }> {
  const written: UpdateBackupFile[] = [];
  const vanished: string[] = [];
  const pack = new tar.Pack({ gzip: { level: 6 }, portable: true });
  const out = fsSync.createWriteStream(opts.archivePath, { mode: 0o600 });
  const closed = new Promise<void>((resolve, reject) => {
    out.on("close", resolve);
    out.on("error", reject);
    pack.on("error", reject);
  });
  closed.catch(() => undefined);
  // Rejects when the archive can't be written (disk full), never resolves.
  const failed = closed.then(() => new Promise<never>(() => undefined));
  failed.catch(() => undefined);
  pack.pipe(out);

  const load = (i: number) => {
    const p = readStable(
      opts.sourceDir,
      opts.rels[i],
      `${opts.archivePath}.copy-${i}`,
      opts.lockedRetryDelaysMs,
    );
    p.catch(() => undefined);
    return p;
  };
  const ahead: Array<Promise<StableFile | null>> = [];
  try {
    for (let i = 0; i < opts.rels.length; i++) {
      while (ahead.length < READ_AHEAD && i + ahead.length < opts.rels.length) {
        ahead.push(load(i + ahead.length));
      }
      const file = await ahead.shift()!;
      if (!file) {
        vanished.push(opts.rels[i]);
        continue;
      }
      const entry = new tar.ReadEntry(
        new tar.Header({
          path: file.rel,
          mode: file.mode,
          size: file.size,
          mtime: file.mtime,
          type: "File",
        }),
      );
      const done = new Promise<void>((resolve) => entry.on("end", () => resolve()));
      pack.write(entry);
      const hash = crypto.createHash("sha256");
      const chunks = Buffer.isBuffer(file.content)
        ? [file.content]
        : fsSync.createReadStream(file.content.copy, { highWaterMark: 1 << 20 });
      for await (const chunk of chunks as AsyncIterable<Buffer>) {
        hash.update(chunk);
        opts.onBytes(chunk.length);
        if (chunk.length > 0 && !entry.write(chunk)) {
          await Promise.race([new Promise<void>((r) => entry.once("drain", () => r())), failed]);
        }
      }
      entry.end();
      await Promise.race([done, failed]);
      if (!Buffer.isBuffer(file.content)) await fs.rm(file.content.copy, { force: true });
      written.push({
        path: file.rel,
        size: file.size,
        sha256: hash.digest("hex"),
        mode: file.mode,
      });
    }
    pack.end();
    await closed;
  } catch (err) {
    await Promise.allSettled(ahead);
    out.destroy();
    throw err;
  }
  return { written, vanished };
}

/** Read every entry of the archive back and hash its content. */
async function hashArchiveEntries(
  archivePath: string,
  opts: { empty: boolean; onBytes?: (n: number) => void },
): Promise<UpdateBackupFile[]> {
  const out: UpdateBackupFile[] = [];
  const pending: Promise<void>[] = [];
  await tar.t({
    file: archivePath,
    // Strict tar calls an archive without entries "unrecognized".
    strict: !opts.empty,
    onReadEntry: (entry) => {
      if (entry.type !== "File") {
        entry.resume();
        return;
      }
      const hash = crypto.createHash("sha256");
      let size = 0;
      const p = new Promise<void>((resolve, reject) => {
        entry.on("data", (chunk: Buffer) => {
          hash.update(chunk);
          size += chunk.length;
          opts.onBytes?.(chunk.length);
        });
        entry.on("end", () => {
          out.push({
            path: entry.path.replace(/^\.\//, ""),
            size,
            sha256: hash.digest("hex"),
            mode: (entry.mode ?? 0o600) & 0o777,
          });
          resolve();
        });
        entry.on("error", reject);
      });
      pending.push(p);
    },
  });
  await Promise.all(pending);
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

async function ensurePrivateDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700).catch(() => undefined);
}

export type CreateUpdateBackupOptions = {
  reason: UpdateBackupReason;
  appVersion?: string | null;
  targetVersion?: string | null;
  sourceDir?: string;
  backupsRoot?: string;
  keep?: number;
  /** Never pruned by this call (e.g. the backup being restored). */
  protectIds?: string[];
  maxFileBytes?: number;
  freeSpace?: FreeSpaceProbe;
  logger?: UpdateBackupLogger;
  now?: () => Date;
  /** 0–100, at most about once a second, also while nothing moves forward. */
  onProgress?: (percent: number) => void;
  /** Waits between tries on a file another program holds. */
  lockedRetryDelaysMs?: number[];
};

let inFlight: Promise<unknown> = Promise.resolve();

/** Serialise backups/restores in this process (two updaters must not race). */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = inFlight.then(fn, fn);
  inFlight = run.catch(() => undefined);
  return run;
}

export function createUpdateBackup(opts: CreateUpdateBackupOptions): Promise<UpdateBackupSummary> {
  return serialized(() => createUpdateBackupUnlocked(opts));
}

async function createUpdateBackupUnlocked(
  opts: CreateUpdateBackupOptions,
): Promise<UpdateBackupSummary> {
  const sourceDir = path.resolve(opts.sourceDir ?? resolveSharedDir());
  const root = path.resolve(opts.backupsRoot ?? resolveUpdateBackupRoot());
  const keep = opts.keep ?? resolveUpdateBackupKeep();
  const now = (opts.now ?? (() => new Date()))();
  const logger = opts.logger;

  if (root === sourceDir || root.startsWith(sourceDir + path.sep)) {
    throw new UpdateBackupError(
      "create-failed",
      `backup folder ${root} is inside the folder being backed up (${sourceDir})`,
    );
  }

  const planned = await planFiles(sourceDir, opts.maxFileBytes ?? UPDATE_BACKUP_MAX_FILE_BYTES);
  const totalBytes = planned.files.reduce((n, f) => n + f.size, 0);

  try {
    await ensurePrivateDir(root);
  } catch (err) {
    throw new UpdateBackupError(
      "create-failed",
      `cannot create the backup folder ${root}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Disk-space guard: the archive can never be larger than the files it
  // holds (plus tar headers), and the machine must keep breathing room. Big
  // files are copied before they are archived, a few at a time.
  const copies = planned.files
    .map((f) => f.size)
    .filter((n) => n > STABLE_IN_MEMORY_BYTES)
    .sort((a, b) => b - a)
    .slice(0, READ_AHEAD + 1)
    .reduce((a, b) => a + b, 0);
  const free = await (opts.freeSpace ?? defaultFreeSpace)(root);
  const needed = totalBytes + copies + planned.files.length * 1024 + UPDATE_BACKUP_MIN_FREE_BYTES;
  if (free !== null && free < needed) {
    throw new UpdateBackupError(
      "disk-space",
      `not enough free disk space for a backup: ${formatBytes(free)} free, ${formatBytes(needed)} needed ` +
        `(${formatBytes(totalBytes)} of data in ${sourceDir}). Free up space, then try the update again.`,
    );
  }

  const id = backupId(now, opts.reason);
  const finalDir = path.join(root, id);
  const workDir = path.join(root, `.partial-${id}-${process.pid}`);
  await fs.rm(workDir, { recursive: true, force: true });
  await ensurePrivateDir(workDir);
  const archivePath = path.join(workDir, ARCHIVE_NAME);

  try {
    let moved = 0;
    let reportedAt = 0;
    const onBytes = (n: number) => {
      moved += n;
      if (!opts.onProgress || Date.now() - reportedAt < 1000) return;
      reportedAt = Date.now();
      // Every byte passes twice: once into the archive, once when it is read back.
      opts.onProgress(Math.min(99, Math.floor((moved / Math.max(1, totalBytes * 2)) * 100)));
    };
    const { written, vanished } = await writeArchive({
      sourceDir,
      rels: planned.files.map((f) => f.rel),
      archivePath,
      lockedRetryDelaysMs: opts.lockedRetryDelaysMs ?? LOCKED_RETRY_DELAYS_MS,
      onBytes,
    });
    await fs.chmod(archivePath, 0o600).catch(() => undefined);
    for (const rel of vanished) {
      planned.skipped.push({ path: rel, reason: "removed while the backup was running" });
    }

    // ── verify: read the whole archive back; every file must match what was read ──
    const files = await hashArchiveEntries(archivePath, {
      empty: written.length === 0,
      onBytes,
    });
    const readBack = new Map(files.map((f) => [f.path, f]));
    if (files.length !== written.length) {
      throw new UpdateBackupError(
        "verify-failed",
        `backup archive holds ${files.length} of ${written.length} files`,
      );
    }
    for (const f of written) {
      const got = readBack.get(f.path);
      if (got?.sha256 !== f.sha256 || got.size !== f.size) {
        throw new UpdateBackupError("verify-failed", `backup of "${f.path}" does not match`);
      }
    }
    const archiveStat = await fs.stat(archivePath);
    const manifest: UpdateBackupManifest = {
      format: UPDATE_BACKUP_FORMAT_VERSION,
      id,
      createdAt: now.toISOString(),
      reason: opts.reason,
      appVersion: opts.appVersion ?? (await readInfinibotVersion()),
      targetVersion: opts.targetVersion ?? null,
      sourceDir,
      hostname: os.hostname(),
      platform: process.platform,
      archive: {
        name: ARCHIVE_NAME,
        bytes: archiveStat.size,
        sha256: await sha256File(archivePath),
      },
      fileCount: files.length,
      totalBytes: files.reduce((n, f) => n + f.size, 0),
      files,
      skipped: planned.skipped,
    };
    await fs.writeFile(path.join(workDir, MANIFEST_NAME), JSON.stringify(manifest, null, 2), {
      mode: 0o600,
    });
    await fs.rename(workDir, finalDir);
    logger?.info?.(
      `[update-backup] ${id}: ${manifest.fileCount} files, ${formatBytes(manifest.archive.bytes)} → ${finalDir}`,
    );
    await pruneUpdateBackups({
      backupsRoot: root,
      keep,
      protectIds: [id, ...(opts.protectIds ?? [])],
    });
    return toSummary(manifest, finalDir);
  } catch (err) {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    if (err instanceof UpdateBackupError) throw err;
    throw new UpdateBackupError(
      "create-failed",
      `backup failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function toSummary(manifest: UpdateBackupManifest, dir: string): UpdateBackupSummary {
  const { files: _files, ...rest } = manifest;
  return { ...rest, dir, archivePath: path.join(dir, manifest.archive.name) };
}

async function readManifest(dir: string): Promise<UpdateBackupManifest | null> {
  try {
    const raw = await fs.readFile(path.join(dir, MANIFEST_NAME), "utf-8");
    const parsed = JSON.parse(raw) as UpdateBackupManifest;
    if (parsed?.format !== UPDATE_BACKUP_FORMAT_VERSION || !parsed.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Newest first. Partial / unreadable folders are ignored. */
export async function listUpdateBackups(
  opts: { backupsRoot?: string } = {},
): Promise<UpdateBackupSummary[]> {
  const root = path.resolve(opts.backupsRoot ?? resolveUpdateBackupRoot());
  let names: string[] = [];
  try {
    names = await fs.readdir(root);
  } catch {
    return [];
  }
  const out: UpdateBackupSummary[] = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const dir = path.join(root, name);
    const manifest = await readManifest(dir);
    if (!manifest) continue;
    out.push(toSummary(manifest, dir));
  }
  out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return out;
}

export async function pruneUpdateBackups(opts: {
  backupsRoot?: string;
  keep?: number;
  protectIds?: string[];
}): Promise<string[]> {
  const keep = Math.max(1, opts.keep ?? resolveUpdateBackupKeep());
  const protect = new Set(opts.protectIds ?? []);
  const all = await listUpdateBackups({ backupsRoot: opts.backupsRoot });
  const removed: string[] = [];
  let kept = 0;
  for (const b of all) {
    if (protect.has(b.id) || kept < keep) {
      kept += 1;
      continue;
    }
    await fs.rm(b.dir, { recursive: true, force: true }).catch(() => undefined);
    removed.push(b.id);
  }
  return removed;
}

async function resolveBackup(
  idOrLatest: string | undefined,
  backupsRoot?: string,
): Promise<{ dir: string; manifest: UpdateBackupManifest }> {
  const all = await listUpdateBackups({ backupsRoot });
  const pick =
    !idOrLatest || idOrLatest === "latest"
      ? (all.find((b) => b.reason !== "pre-restore") ?? all[0])
      : all.find((b) => b.id === idOrLatest);
  if (!pick) {
    throw new UpdateBackupError(
      "not-found",
      idOrLatest && idOrLatest !== "latest" ? `no backup with id ${idOrLatest}` : "no backups yet",
    );
  }
  const manifest = await readManifest(pick.dir);
  if (!manifest) throw new UpdateBackupError("not-found", `backup ${pick.id} has no manifest`);
  return { dir: pick.dir, manifest };
}

/** Recompute the archive sha256 and every entry checksum against the manifest. */
export async function verifyUpdateBackup(
  id: string,
  opts: { backupsRoot?: string } = {},
): Promise<{ ok: true; id: string; fileCount: number }> {
  const { dir, manifest } = await resolveBackup(id, opts.backupsRoot);
  const archivePath = path.join(dir, manifest.archive.name);
  let sha: string;
  try {
    sha = await sha256File(archivePath);
  } catch (err) {
    throw new UpdateBackupError(
      "verify-failed",
      `backup ${manifest.id} archive is unreadable: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (sha !== manifest.archive.sha256) {
    throw new UpdateBackupError("verify-failed", `backup ${manifest.id} archive checksum mismatch`);
  }
  const files = await hashArchiveEntries(archivePath, { empty: manifest.files.length === 0 });
  const expected = new Map(manifest.files.map((f) => [f.path, f.sha256]));
  if (files.length !== expected.size) {
    throw new UpdateBackupError("verify-failed", `backup ${manifest.id} file count mismatch`);
  }
  for (const f of files) {
    if (expected.get(f.path) !== f.sha256) {
      throw new UpdateBackupError(
        "verify-failed",
        `backup ${manifest.id}: ${f.path} checksum mismatch`,
      );
    }
  }
  return { ok: true, id: manifest.id, fileCount: files.length };
}

export type RestoreUpdateBackupResult = {
  id: string;
  restoredFiles: number;
  targetDir: string;
  safetyBackupId: string | null;
};

/**
 * Put a backup back. The archive is verified first; then the current state
 * is itself snapshotted ("pre-restore", so the restore can be undone) and the
 * backed-up files are written over the state dir. Files created after the
 * backup are left in place. Restart the gateway afterwards.
 */
export function restoreUpdateBackup(opts: {
  id?: string;
  targetDir?: string;
  backupsRoot?: string;
  safetySnapshot?: boolean;
  logger?: UpdateBackupLogger;
}): Promise<RestoreUpdateBackupResult> {
  return serialized(async () => {
    const root = path.resolve(opts.backupsRoot ?? resolveUpdateBackupRoot());
    const { dir, manifest } = await resolveBackup(opts.id, root);
    await verifyUpdateBackup(manifest.id, { backupsRoot: root });
    const targetDir = path.resolve(opts.targetDir ?? resolveSharedDir());

    let safetyBackupId: string | null = null;
    if (opts.safetySnapshot !== false && fsSync.existsSync(targetDir)) {
      const safety = await createUpdateBackupUnlocked({
        reason: "pre-restore",
        sourceDir: targetDir,
        backupsRoot: root,
        protectIds: [manifest.id],
        logger: opts.logger,
      });
      safetyBackupId = safety.id;
    }

    const staging = path.join(root, `.restore-${manifest.id}-${process.pid}`);
    await fs.rm(staging, { recursive: true, force: true });
    await ensurePrivateDir(staging);
    try {
      await tar.x({
        file: path.join(dir, manifest.archive.name),
        cwd: staging,
        strict: manifest.files.length > 0,
        preservePaths: false,
      });
      // Second line of defence: what was extracted must match the manifest.
      for (const f of manifest.files) {
        const sha = await sha256File(path.join(staging, ...f.path.split("/")));
        if (sha !== f.sha256) {
          throw new UpdateBackupError("restore-failed", `${f.path} changed while extracting`);
        }
      }
      await ensurePrivateDir(targetDir);
      await fs.cp(staging, targetDir, { recursive: true, force: true });
      for (const f of manifest.files) {
        await fs
          .chmod(path.join(targetDir, ...f.path.split("/")), f.mode || 0o600)
          .catch(() => undefined);
      }
      opts.logger?.info?.(
        `[update-backup] restored ${manifest.fileCount} files from ${manifest.id} → ${targetDir}`,
      );
      return { id: manifest.id, restoredFiles: manifest.files.length, targetDir, safetyBackupId };
    } catch (err) {
      if (err instanceof UpdateBackupError) throw err;
      throw new UpdateBackupError(
        "restore-failed",
        `restore failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}

export type EnsureBackupOptions = CreateUpdateBackupOptions & {
  /** Reuse a verified backup of the same reason made within this window. */
  reuseWithinMs?: number;
};

/**
 * The gate every update path calls. Resolves with the verified backup, or
 * throws {@link UpdateBackupError} — in which case the update MUST NOT run.
 */
export async function ensureBackupBeforeUpdate(
  opts: EnsureBackupOptions,
): Promise<UpdateBackupSummary> {
  if (opts.reuseWithinMs && opts.reuseWithinMs > 0) {
    const nowMs = (opts.now ?? (() => new Date()))().getTime();
    const recent = (await listUpdateBackups({ backupsRoot: opts.backupsRoot })).find(
      (b) => b.reason === opts.reason && nowMs - Date.parse(b.createdAt) < opts.reuseWithinMs!,
    );
    if (recent) return recent;
  }
  return createUpdateBackup(opts);
}

/** Message shown when an update is refused because the backup failed. */
export function describeBackupAbort(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  return `Update cancelled: InfiniBot could not make a verified backup of your data first (${detail}). Nothing was changed.`;
}
