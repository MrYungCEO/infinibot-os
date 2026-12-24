/**
 * Import a .ibbundle into a target instance.
 *
 *   inspectBundle  — stream pass: integrity (sha256 of every entry vs the
 *                    manifest), secrets decryptable, manifest + header.
 *   preflight      — version/format compatibility (+ migrations), disk space,
 *                    plugin availability/entitlement on the target, per-component
 *                    conflicts, channels, memory re-embedding, gateway running.
 *   importBundle   — dry-run report, or apply with a journal (every overwritten
 *                    target file is moved to transfer/rollback/<id>/ first) and
 *                    a ROLLBACK on any failure, then post-import verification.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createGunzip } from "node:zlib";
import { isDeepStrictEqual } from "node:util";

import { componentDef } from "./components.js";
import { decidePluginJson, readDeclaredRules, type JsonMergeRule } from "./plugin-merge.js";
import {
  planVaultSet,
  readVaultDir,
  vaultFileLabel,
  vaultPathOf,
  verifyVaultDir,
  type VaultPlan,
} from "./keyed-vault.js";
import { pluginDataOnly, pluginIdOfStatePath } from "./export.js";
import { decryptStream, WrongPassphraseError } from "./crypto.js";
import { readConfigFile, scanInstance, type InstanceScan } from "./inventory.js";
import { readTar } from "./tar.js";
import {
  disarmLive,
  isJsonText,
  isRewritableText,
  makePathRewriter,
  mergeConfigSecrets,
  repairRequiredSecrets,
  MACHINE_CONFIG_KEYS,
  SECRET_PLACEHOLDER,
  stripLiveState,
  TRADING_PLUGINS,
  countArmed,
  type ConfigSecret,
  type PathMap,
} from "./transform.js";
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  HEADER_ENTRY,
  MANIFEST_ENTRY,
  SECRETS_ENTRY,
  type BundleManifest,
  type ManifestFile,
  type PluginRecord,
  type ProgressEvent,
  type SecretsManifest,
} from "./types.js";

export type ComponentMode = "merge" | "replace" | "skip" | "auto";
export type ChannelMode = "move" | "copy" | "skip";

export type PluginCheck = {
  available: boolean;
  how: "bundled" | "installed" | "marketplace" | "bundle-code" | "missing";
  needsEntitlement?: boolean;
  entitled?: boolean;
  version?: string | null;
  reason?: string;
};

export type PluginInstaller = {
  check: (p: PluginRecord, ctx: { stateDir: string }) => Promise<PluginCheck>;
  install: (
    p: PluginRecord,
    ctx: { stateDir: string },
  ) => Promise<{ ok: boolean; version?: string | null; error?: string }>;
};

export type ImportOptions = {
  bundlePath: string;
  stateDir: string;
  homeDir?: string;
  passphrase?: string;
  dryRun?: boolean;
  /** Components to apply (default: everything in the bundle). */
  components?: string[];
  /** Per-component mode; default "auto" = replace when the target has no data for it, else merge. */
  modes?: Record<string, ComponentMode>;
  defaultMode?: ComponentMode;
  /** Per-channel: move (live here; disable on source), copy (imported disabled here), skip. Default copy. */
  channels?: Record<string, ChannelMode>;
  /** Override where a workspace root lands (rootKey → abs path). */
  workspaceTargets?: Record<string, string>;
  pluginInstaller?: PluginInstaller | null;
  bundledPluginsDir?: string | null;
  /** The target's embedding provider/model (to decide memory re-embedding). */
  targetEmbedding?: { provider?: string | null; model?: string | null } | null;
  /** Drop copied memory indexes when the embedding model differs (forces a clean re-embed). */
  dropMismatchedMemoryIndex?: boolean;
  /** Allow writing into a state dir whose gateway is running (RPC/inbox imports restart afterwards). */
  allowRunning?: boolean;
  /** Free-bytes probe override (tests). */
  freeBytes?: (dir: string) => Promise<number>;
  onProgress?: (e: ProgressEvent) => void;
  /** Test hook: fail after writing N files (exercises rollback). */
  failAfterFiles?: number;
  /** Keep the rollback journal after success (default true). */
  keepRollback?: boolean;
  /**
   * Continue an import that was left incomplete (crash, reboot, kill): the id of
   * its transfer/rollback/<id>/ journal. Files the journal already marks as
   * written (and whose hash still matches) are not written again.
   */
  resumeImportId?: string;
  /** Free-form tags kept in the journal state (e.g. the inbox pairing id). */
  meta?: Record<string, string>;
  /** Cap write throughput (MB/s). Default: 40 on small (≤ 4 GB) machines, else none. Env INFINIBOT_TRANSFER_MAX_MBPS. */
  maxWriteMBps?: number;
  /** Test hook: simulate a process crash after N files (no rollback, journal left "applying"). */
  crashAfterFiles?: number;
  /** File operations used to put files in place (tests simulate Windows locks: EBUSY on unlink/rename). */
  fsOps?: Partial<FsOps>;
  /** Back-off between retries of a locked file (default 150, 400, 1000, 2000 ms). */
  lockRetryDelaysMs?: number[];
};

// ── locked files (Windows) ───────────────────────────────────────────────────
//
// On Windows a file the running gateway holds open (SQLite DBs such as
// content-intel.db open without FILE_SHARE_DELETE) can't be renamed or unlinked:
// EBUSY / EPERM / EACCES. A transient lock is retried with back-off. A file
// that stays locked is DEFERRED: the verified incoming copy is parked in the
// journal (transfer/rollback/<id>/pending/), the import finishes with
// restartRequired, and applyPendingImports() puts it in place at the next
// process start — before anything opens it (gateway run, and the in-process
// restart; if still locked there the gateway exits with
// GATEWAY_RESTART_EXIT_CODE so its supervisor starts a fresh process).

export type FsOps = {
  rename: (from: string, to: string) => Promise<void>;
  rm: (p: string, o?: { force?: boolean; recursive?: boolean }) => Promise<void>;
  copyFile: (from: string, to: string) => Promise<void>;
};

const realFsOps: FsOps = {
  rename: (a, b) => fsp.rename(a, b),
  rm: (p, o) => fsp.rm(p, o),
  copyFile: (a, b) => fsp.copyFile(a, b),
};

/** Exit code a gateway uses to ask its supervisor (desktop app, watchdog) for a fresh process. */
export const GATEWAY_RESTART_EXIT_CODE = 75;

const LOCK_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ETXTBSY"]);
export function isLockError(err: unknown): boolean {
  return LOCK_CODES.has(String((err as NodeJS.ErrnoException)?.code ?? ""));
}

const DEFAULT_LOCK_DELAYS = [150, 400, 1000, 2000];

export async function retryLocked<T>(
  fn: () => Promise<T>,
  delays: number[] = DEFAULT_LOCK_DELAYS,
): Promise<T> {
  for (let i = 0; ; i += 1) {
    try {
      return await fn();
    } catch (err) {
      if (!isLockError(err) || i >= delays.length) throw err;
      await new Promise((r) => setTimeout(r, delays[i]));
    }
  }
}

/** rename, falling back to copy + delete only across volumes (never for a lock). */
async function moveFile(ops: FsOps, from: string, to: string): Promise<void> {
  try {
    await ops.rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "EXDEV") throw err;
    await ops.copyFile(from, to);
    await ops.rm(from, { force: true });
  }
}

function sqliteSiblings(dest: string): string[] {
  return [`${dest}-wal`, `${dest}-shm`, `${dest}-journal`].filter((x) => fs.existsSync(x));
}

/** Thrown by the crashAfterFiles test hook: leaves the journal exactly as a real crash would. */
export class SimulatedCrashError extends Error {
  constructor() {
    super("simulated crash (test hook)");
    this.name = "SimulatedCrashError";
  }
}

export type Check = { id: string; label: string; status: "ok" | "warn" | "fail"; detail: string };

export type ComponentReport = {
  id: string;
  label: string;
  mode: Exclude<ComponentMode, "auto"> | "n/a";
  expected: number;
  written: number;
  same: number;
  keptTarget: number;
  removed: number;
  verified: number;
  status: "ok" | "warn" | "fail" | "skipped";
  note?: string;
  /** Files that were locked by the running instance; put in place at the next start. */
  pending?: number;
  /** Plugin-data files merged structurally (both sides' records kept). */
  merged?: number;
};

/**
 * Plugin-data files where this instance's own copy was kept (or merged). The
 * incoming copy of each is set aside in the import's journal so the user can
 * "Use the incoming version" (useIncomingPluginData) in one click.
 */
export type KeptPluginData = {
  pluginId: string;
  files: {
    rel: string;
    how: "kept" | "merged";
    reason: string;
    notes?: string[];
    appliedAt?: string;
  }[];
};

export type ImportReport = {
  importId: string;
  bundleId: string;
  dryRun: boolean;
  ok: boolean;
  rolledBack: boolean;
  rollbackDir: string | null;
  source: BundleManifest["source"];
  target: { stateDir: string; homeDir: string; running: boolean };
  integrity: { ok: boolean; checked: number; mismatches: string[]; missing: string[] };
  checks: Check[];
  components: ComponentReport[];
  plugins: (PluginRecord & { check: PluginCheck; installed?: boolean; error?: string })[];
  channels: { id: string; mode: ChannelMode; enabledOnTarget: boolean; note: string }[];
  infinitrade: {
    present: boolean;
    disarmedFlags: number;
    armedOnTarget: number;
    stateIdentical: boolean | null;
    note: string;
    /** Copier signal sources (not account routes) in the bundle / on this instance after the import. */
    sourcesInBundle?: number;
    sourcesOnTarget?: number;
  };
  memory: { reembed: boolean; detail: string };
  pathRewrites: { files: number; hits: number; map: PathMap };
  warnings: string[];
  error?: string;
  durationMs: number;
  /** Some files were in use (Windows locks): InfiniBot must restart to put them in place. */
  restartRequired?: boolean;
  /** Relative paths of those files (first 50). */
  pendingFiles?: string[];
  /** Plugin data kept/merged from this instance, per plugin (never silently dropped). */
  keptPluginData?: KeptPluginData[];
  /** Keyed secret sets (Infinitrade Telegram login, broker logins …) and whether they open here. */
  vaults?: VaultReport[];
};

export type VaultReport = {
  pluginId: string;
  dirRel: string;
  /** Which key the set uses now. */
  key: "incoming" | "target";
  ok: boolean;
  files: {
    name: string;
    label: string;
    action: string;
    readableAtSource: boolean;
    /** null = the file was in use; it is put in place at the next restart. */
    readableOnTarget: boolean | null;
  }[];
};

const SUPPORTED_FORMAT = BUNDLE_FORMAT_VERSION;

// ── bundle reading ───────────────────────────────────────────────────────────

type InspectResult = {
  header: Record<string, unknown> | null;
  manifest: BundleManifest;
  integrity: ImportReport["integrity"];
  secrets: SecretsManifest | null;
  secretsError: string | null;
  config: Record<string, unknown> | null;
  /** Bundle-content hashes of JSON files under trading plugin data (for the identical-state proof). */
  tradingDocs: Map<string, unknown>;
};

async function* openBundle(file: string) {
  const gunzip = createGunzip();
  fs.createReadStream(file, { highWaterMark: 1024 * 1024 }).pipe(gunzip);
  yield* readTar(gunzip);
}

async function readBody(body: AsyncGenerator<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const p of body) parts.push(p);
  return Buffer.concat(parts);
}

function isTradingDoc(p: string): boolean {
  const m = /^data\/state\/plugin-data\/([^/]+)\/.+\.json$/.exec(p);
  if (!m || !TRADING_PLUGINS.has(m[1] as string)) return false;
  // History/audit logs keep their true record (an old "armed: true" entry there
  // arms nothing); only live settings are disarmed.
  const base = p.split("/").pop() ?? "";
  return !/(change|journal|audit|history|archive|log|reports?|health|cache)/i.test(base);
}

/** Detect the legacy `infinibot backup` zip (format v1). */
export async function isLegacyBackupZip(file: string): Promise<boolean> {
  try {
    const fd = await fsp.open(file, "r");
    const buf = Buffer.alloc(4);
    await fd.read(buf, 0, 4, 0);
    await fd.close();
    return buf[0] === 0x50 && buf[1] === 0x4b;
  } catch {
    return false;
  }
}

/**
 * Migration v1 → v2: unpack a legacy backup zip and re-export it as a .ibbundle
 * (with an ephemeral passphrase so its plaintext secrets stay encrypted at rest).
 */
export async function migrateLegacyBackup(
  zipPath: string,
  workDir: string,
): Promise<{ bundlePath: string; passphrase: string; legacy: Record<string, unknown> }> {
  const { extractArchive } = await import("../infra/archive.js");
  const unpack = path.join(workDir, "legacy");
  await fsp.mkdir(unpack, { recursive: true });
  await extractArchive({ archivePath: zipPath, destDir: unpack, timeoutMs: 10 * 60_000 });
  const legacyManifest = JSON.parse(
    await fsp.readFile(path.join(unpack, "manifest.json"), "utf8"),
  ) as {
    version?: number;
    sharedDirSource?: string;
    workspaceDirSource?: string | null;
    infinibotVersion?: string | null;
  };
  if (legacyManifest.version !== 1)
    throw new Error(`unknown legacy backup version ${String(legacyManifest.version)}`);
  const { exportBundle } = await import("./export.js");
  const passphrase = crypto.randomBytes(24).toString("base64url");
  const stateDir = path.join(unpack, "shared");
  const homeDir = legacyManifest.sharedDirSource
    ? path.dirname(legacyManifest.sharedDirSource)
    : os.homedir();
  const ws = path.join(unpack, "workspace");
  const res = await exportBundle({
    stateDir,
    homeDir,
    outPath: path.join(workDir, "migrated.ibbundle"),
    passphrase,
    workspaceDirs: fs.existsSync(ws) ? [{ key: "ws-main", path: ws, agentIds: ["main"] }] : [],
    infinibotVersion: legacyManifest.infinibotVersion ?? null,
  });
  // Re-point the recorded source paths at the ORIGINAL machine so path rewriting works.
  res.manifest.source.stateDir = legacyManifest.sharedDirSource ?? stateDir;
  for (const r of res.manifest.roots) {
    if (r.key === "state") r.sourcePath = legacyManifest.sharedDirSource ?? r.sourcePath;
    if (r.key === "ws-main" && legacyManifest.workspaceDirSource)
      r.sourcePath = legacyManifest.workspaceDirSource;
  }
  await rewriteManifestInPlace(res.outPath as string, res.manifest, workDir);
  return {
    bundlePath: res.outPath as string,
    passphrase,
    legacy: legacyManifest as Record<string, unknown>,
  };
}

/** Replace manifest.json in a bundle (used only by the v1 migration). */
async function rewriteManifestInPlace(file: string, manifest: BundleManifest, workDir: string) {
  const { TarWriter } = await import("./tar.js");
  const { createGzip } = await import("node:zlib");
  const tmp = path.join(workDir, "rewrite.ibbundle");
  const out = fs.createWriteStream(tmp);
  const gz = createGzip({ level: 6 });
  gz.pipe(out);
  const done = new Promise<void>((resolve, reject) => {
    out.on("finish", () => resolve());
    out.on("error", reject);
  });
  const w = new TarWriter(gz);
  for await (const e of openBundle(file)) {
    if (e.name === MANIFEST_ENTRY) {
      await e.skip();
      continue;
    }
    await w.addStream(e.name, e.size, e.body());
  }
  manifest.formatVersion = BUNDLE_FORMAT_VERSION;
  (manifest as BundleManifest & { migratedFrom?: string }).migratedFrom = "infinibot-backup@1";
  await w.addBuffer(MANIFEST_ENTRY, Buffer.from(JSON.stringify(manifest)));
  await w.finish();
  gz.end();
  await done;
  await fsp.rename(tmp, file);
}

/** Format migrations for older .ibbundle manifests (none yet beyond v1 zip → v2). */
export function migrateManifest(m: BundleManifest): {
  manifest: BundleManifest;
  applied: string[];
} {
  const applied: string[] = [];
  if (m.formatVersion > SUPPORTED_FORMAT) {
    throw new Error(
      `this bundle was made by a newer InfiniBot (format v${m.formatVersion}; this install reads up to v${SUPPORTED_FORMAT}) — update InfiniBot on this machine first`,
    );
  }
  return { manifest: m, applied };
}

export async function inspectBundle(file: string, passphrase?: string): Promise<InspectResult> {
  let header: Record<string, unknown> | null = null;
  let manifest: BundleManifest | null = null;
  const hashes = new Map<string, { h: string; s: number }>();
  let secrets: SecretsManifest | null = null;
  let secretsError: string | null = null;
  let config: Record<string, unknown> | null = null;
  const tradingDocs = new Map<string, unknown>();
  let secretsBlobHash: string | null = null;
  const innerHashes = new Map<string, string>();
  for await (const e of openBundle(file)) {
    if (e.name === HEADER_ENTRY) {
      header = JSON.parse((await readBody(e.body())).toString("utf8")) as Record<string, unknown>;
      continue;
    }
    if (e.name === MANIFEST_ENTRY) {
      manifest = JSON.parse((await readBody(e.body())).toString("utf8")) as BundleManifest;
      continue;
    }
    if (e.name === SECRETS_ENTRY) {
      const hash = crypto.createHash("sha256");
      if (!passphrase) {
        for await (const c of e.body()) hash.update(c);
        secretsError = "encrypted secrets present — passphrase not provided";
      } else {
        const { PassThrough } = await import("node:stream");
        const pt = new PassThrough();
        const feeder = (async () => {
          for await (const c of e.body()) {
            hash.update(c);
            if (!pt.write(c)) await new Promise((r) => pt.once("drain", r));
          }
          pt.end();
        })();
        try {
          const plain = decryptStream(pt, passphrase);
          for await (const inner of readTar(plain)) {
            if (inner.name === "secrets-manifest.json") {
              secrets = JSON.parse(
                (await readBody(inner.body())).toString("utf8"),
              ) as SecretsManifest;
            } else {
              const h = crypto.createHash("sha256");
              for await (const c of inner.body()) h.update(c);
              innerHashes.set(inner.name, h.digest("hex"));
            }
          }
        } catch (err) {
          secretsError =
            err instanceof WrongPassphraseError
              ? err.message
              : `secrets unreadable: ${err instanceof Error ? err.message : String(err)}`;
          pt.resume();
        }
        await feeder;
      }
      secretsBlobHash = hash.digest("hex");
      continue;
    }
    const hash = crypto.createHash("sha256");
    const keep = e.name === "data/state/infinibot.json" || isTradingDoc(e.name);
    const parts: Buffer[] = [];
    for await (const c of e.body()) {
      hash.update(c);
      if (keep) parts.push(c);
    }
    hashes.set(e.name, { h: hash.digest("hex"), s: e.size });
    if (keep) {
      try {
        const doc = JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
        if (e.name === "data/state/infinibot.json") config = doc as Record<string, unknown>;
        else tradingDocs.set(e.name, doc);
      } catch {
        // not JSON
      }
    }
  }
  if (!manifest)
    throw new Error("not a complete .ibbundle — manifest.json missing (truncated transfer?)");
  if (manifest.format !== BUNDLE_FORMAT)
    throw new Error(`not an InfiniBot bundle (format ${String(manifest.format)})`);
  const mismatches: string[] = [];
  const missing: string[] = [];
  for (const f of manifest.files) {
    const got = hashes.get(f.p);
    if (!got) missing.push(f.p);
    else if (got.h !== f.h || got.s !== f.s) mismatches.push(f.p);
  }
  if (manifest.secrets.encrypted) {
    if (
      manifest.secrets.blobSha256 &&
      secretsBlobHash &&
      manifest.secrets.blobSha256 !== secretsBlobHash
    ) {
      mismatches.push(SECRETS_ENTRY);
    }
    if (!secretsBlobHash) missing.push(SECRETS_ENTRY);
    if (secrets) {
      for (const f of secrets.files) {
        const h = innerHashes.get(f.p);
        if (!h) missing.push(f.p);
        else if (h !== f.h) mismatches.push(f.p);
      }
    }
  }
  return {
    header,
    manifest,
    integrity: {
      ok: mismatches.length === 0 && missing.length === 0,
      checked: hashes.size + innerHashes.size,
      mismatches,
      missing,
    },
    secrets,
    secretsError,
    config,
    tradingDocs,
  };
}

// ── helpers ─────────────────────────────────────────────────────────────────

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function isGatewayRunning(stateDir: string): boolean {
  try {
    const pid = Number(fs.readFileSync(path.join(stateDir, "gateway.pid"), "utf8").trim());
    return Number.isFinite(pid) && pid > 0 && pid !== process.pid && pidAlive(pid);
  } catch {
    return false;
  }
}

async function defaultFreeBytes(dir: string): Promise<number> {
  let probe = dir;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const st = await fsp.statfs(probe);
  return Number(st.bavail) * Number(st.bsize);
}

function countCopierSources(file: string): number {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as { sources?: { routeOf?: string }[] };
    return (j.sources ?? []).filter((x) => !x.routeOf).length;
  } catch {
    return 0;
  }
}

function sha256Buf(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function sha256File(file: string): Promise<string | null> {
  try {
    const h = crypto.createHash("sha256");
    for await (const c of fs.createReadStream(file)) h.update(c as Buffer);
    return h.digest("hex");
  } catch {
    return null;
  }
}

let sqliteMod: typeof import("node:sqlite") | null | undefined;
function loadSqlite(): typeof import("node:sqlite") | null {
  if (sqliteMod !== undefined) return sqliteMod;
  try {
    // node:sqlite is resolved lazily so Node < 22.5 still imports this module.
    sqliteMod = (
      process as unknown as { getBuiltinModule?: (id: string) => unknown }
    ).getBuiltinModule?.("node:sqlite") as typeof import("node:sqlite") | null;
  } catch {
    sqliteMod = null;
  }
  return sqliteMod ?? null;
}

export function sqliteRowCount(file: string): number {
  const sqlite = loadSqlite();
  if (!sqlite) return 1; // unknown → treat as having data (never clobber silently)
  try {
    const db = new sqlite.DatabaseSync(file, { readOnly: true });
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[];
      let n = 0;
      for (const t of tables) {
        const row = db
          .prepare(`SELECT COUNT(*) AS n FROM "${t.name.replace(/"/g, '""')}"`)
          .get() as { n: number };
        n += Number(row?.n ?? 0);
        if (n > 0) break;
      }
      return n;
    } finally {
      db.close();
    }
  } catch {
    return 1;
  }
}

function jsonIsEmpty(text: string): boolean {
  try {
    const v = JSON.parse(text) as unknown;
    if (v === null) return true;
    if (Array.isArray(v)) return v.length === 0;
    if (typeof v === "object") {
      return Object.values(v as object).every(
        (x) =>
          x === null ||
          (Array.isArray(x) && x.length === 0) ||
          (typeof x === "object" && x !== null && Object.keys(x).length === 0),
      );
    }
  } catch {
    // not JSON
  }
  return false;
}

/** Deep merge for config: incoming wins on conflicts; arrays of {id} merge by id. */
export function mergeConfig(target: unknown, incoming: unknown): unknown {
  if (Array.isArray(target) && Array.isArray(incoming)) {
    const byId = (a: unknown[]) =>
      a.every((x) => x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string");
    if (byId(target) && byId(incoming)) {
      const out = new Map<string, unknown>();
      for (const t of target) out.set((t as { id: string }).id, t);
      for (const i of incoming) {
        const id = (i as { id: string }).id;
        // Same id on both sides: the incoming definition wins whole. Deep-merging two
        // agents' tool policies can produce combinations the schema rejects
        // (e.g. allow + alsoAllow in one scope).
        out.set(id, i);
      }
      return [...out.values()];
    }
    return incoming;
  }
  if (
    target &&
    incoming &&
    typeof target === "object" &&
    typeof incoming === "object" &&
    !Array.isArray(target) &&
    !Array.isArray(incoming)
  ) {
    const out: Record<string, unknown> = { ...(target as Record<string, unknown>) };
    for (const [k, v] of Object.entries(incoming as Record<string, unknown>)) {
      out[k] = k in out ? mergeConfig(out[k], v) : v;
    }
    return out;
  }
  return incoming === undefined ? target : incoming;
}

// ── journal (write-ahead, fsync'd) ──────────────────────────────────────────
//
// transfer/rollback/<importId>/
//   state.json     status applying | done | rolled-back, the bundle + options, checkpoint
//   journal.jsonl  one record per touched target path, written + fdatasync'd BEFORE the
//                  destructive rename; {done,h} records mark files fully written
//   files/         the target's original files (moved, not copied)
//
// A crash at any point leaves enough on disk to either RESUME (re-run with
// resumeImportId; done files are skipped) or ROLL BACK (rollbackJournal).

export type ImportJournalState = {
  v: 1;
  importId: string;
  /** pending-restart: everything is in place except files that were locked (applied at the next start). */
  status: "applying" | "done" | "rolled-back" | "pending-restart";
  /** Files still waiting for the next start (status pending-restart). */
  pending?: number;
  bundlePath: string;
  bundleSize: number;
  stateDir: string;
  homeDir: string;
  startedAt: string;
  updatedAt: string;
  /** Resume needs the bundle (and, when it carries secrets, the passphrase — never stored). */
  needsPassphrase: boolean;
  options: Pick<
    ImportOptions,
    "components" | "modes" | "defaultMode" | "channels" | "workspaceTargets"
  >;
  meta?: Record<string, string>;
  /** Files written so far (checkpoint). */
  written: number;
  total: number;
  /** Boot recovery attempts (a resume that keeps crashing is rolled back instead). */
  attempts: number;
};

type JournalRec = {
  dest: string;
  backup: string | null;
  /** Whether dest existed when the record was written (absent in v1 journals). */
  existed?: boolean;
};

type Journal = {
  importId: string;
  dir: string;
  seq: number;
  fh: fsp.FileHandle;
  dirty: boolean;
  /** dest → sha256 of what an earlier (interrupted) run of this import wrote. */
  done: Map<string, string>;
  /** dest paths an earlier run already backed up (their original is safe in files/). */
  backedUp: Set<string>;
};

function journalDirFor(stateDir: string, importId: string): string {
  return path.join(stateDir, "transfer", "rollback", importId);
}

async function fsyncDir(dir: string): Promise<void> {
  try {
    const fh = await fsp.open(dir, "r");
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
  } catch {
    // not supported on every platform (Windows) — best effort
  }
}

/** Atomic + durable JSON write (tmp, fsync, rename, fsync dir). */
async function writeJsonDurable(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}`;
  const fh = await fsp.open(tmp, "w", 0o600);
  try {
    await fh.writeFile(JSON.stringify(value, null, 2));
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, file);
  await fsyncDir(path.dirname(file));
}

export async function readImportState(dir: string): Promise<ImportJournalState | null> {
  try {
    return JSON.parse(
      await fsp.readFile(path.join(dir, "state.json"), "utf8"),
    ) as ImportJournalState;
  } catch {
    return null;
  }
}

async function readJournalLines(dir: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  const file = path.join(dir, "journal.jsonl");
  if (!fs.existsSync(file)) return out;
  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Record<string, unknown>);
    } catch {
      // a torn last line from a crash mid-append: ignore it
    }
  }
  return out;
}

async function openJournal(stateDir: string, importId: string, resume: boolean): Promise<Journal> {
  const dir = journalDirFor(stateDir, importId);
  await fsp.mkdir(path.join(dir, "files"), { recursive: true });
  const done = new Map<string, string>();
  const backedUp = new Set<string>();
  let seq = 0;
  if (resume) {
    for (const r of await readJournalLines(dir)) {
      seq += 1;
      if (typeof r.done === "string" && typeof r.h === "string") done.set(r.done, r.h);
      // Only when the original really was moved aside (a lock-failed record's backup never appeared).
      else if (
        typeof r.dest === "string" &&
        (typeof r.backup !== "string" || fs.existsSync(r.backup))
      )
        backedUp.add(r.dest);
    }
  }
  const fh = await fsp.open(path.join(dir, "journal.jsonl"), "a", 0o600);
  await fsyncDir(dir);
  return { importId, dir, seq, fh, dirty: false, done, backedUp };
}

async function journalAppend(
  j: Journal,
  rec: Record<string, unknown>,
  sync: boolean,
): Promise<void> {
  await j.fh.appendFile(`${JSON.stringify(rec)}\n`);
  j.seq += 1;
  j.dirty = true;
  if (sync) {
    await j.fh.datasync();
    j.dirty = false;
  }
}

/**
 * Write-ahead: the record (with the planned backup path) is durable BEFORE the
 * original is moved aside, so a crash between the two can never lose it.
 */
async function journalBackup(j: Journal, dest: string, ops: FsOps = realFsOps): Promise<void> {
  const existed = fs.existsSync(dest);
  const backup = existed ? path.join(j.dir, "files", `${j.seq}-${path.basename(dest)}`) : null;
  await journalAppend(j, { dest, backup, existed }, true);
  if (backup) {
    try {
      await moveFile(ops, dest, backup);
    } catch (err) {
      // A locked original stays where it is (the record's backup never appears,
      // so rollback treats dest as untouched). Clean a partial cross-volume copy.
      await fsp.rm(backup, { force: true }).catch(() => undefined);
      throw err;
    }
  }
}

/** Has an earlier record of this journal really moved dest's original aside? */
function originalSaved(lines: Record<string, unknown>[], dest: string): boolean {
  return lines.some(
    (r) => r.dest === dest && typeof r.backup === "string" && fs.existsSync(r.backup),
  );
}

/** Mark dest fully written (hash of the final content). Synced with the next record / checkpoint. */
async function journalDone(j: Journal, dest: string, h: string): Promise<void> {
  await journalAppend(j, { done: dest, h }, false);
}

async function journalClose(j: Journal): Promise<void> {
  try {
    if (j.dirty) await j.fh.datasync();
  } catch {
    // closing anyway
  }
  await j.fh.close().catch(() => undefined);
}

export async function rollbackJournal(
  dir: string,
): Promise<{ restored: number; removed: number; untouched: number }> {
  const importId = path.basename(dir);
  const all = await readJournalLines(dir);
  for (const r of all)
    if (typeof r.tmp === "string" && r.tmp.endsWith(`.ib-import-${importId}`))
      await fsp.rm(r.tmp, { force: true }).catch(() => undefined);
  const lines = all.filter(
    (r): r is JournalRec & Record<string, unknown> => typeof r.dest === "string",
  );
  let restored = 0;
  let removed = 0;
  let untouched = 0;
  // Reverse order: the first backup of a path is the original.
  for (const e of lines.reverse()) {
    await fsp.rm(`${e.dest}.ib-import-${importId}`, { force: true }).catch(() => undefined);
    if (e.backup && fs.existsSync(e.backup)) {
      await retryLocked(() => fsp.rm(e.dest, { force: true, recursive: true })).catch(
        () => undefined,
      );
      await fsp.mkdir(path.dirname(e.dest), { recursive: true });
      try {
        await retryLocked(() => fsp.rename(e.backup as string, e.dest));
      } catch {
        await fsp.copyFile(e.backup, e.dest);
      }
      restored += 1;
    } else if (e.existed === true) {
      // Crash between the journal record and moving the original aside: dest is
      // still the original — leave it.
      untouched += 1;
    } else {
      await fsp.rm(e.dest, { force: true, recursive: true }).catch(() => undefined);
      removed += 1;
    }
  }
  await fsp.writeFile(path.join(dir, "ROLLED_BACK"), new Date().toISOString());
  const st = await readImportState(dir);
  if (st)
    await writeJsonDurable(path.join(dir, "state.json"), {
      ...st,
      status: "rolled-back",
      updatedAt: new Date().toISOString(),
    });
  return { restored, removed, untouched };
}

// ── bounded memory + throttling ─────────────────────────────────────────────

const LINE_STREAM_REWRITE_BYTES = 1024 * 1024;

/**
 * Rewrite paths in bounded memory: the file is processed in ~1 MB slices cut at
 * a newline (paths never span one), so bytes outside the rewritten paths —
 * CRLF, trailing newline, everything — stay exactly as they were.
 */
async function streamRewriteFile(
  file: string,
  rewriter: (text: string, json?: boolean) => { text: string; hits: number },
  json = false,
): Promise<{ hits: number; hash: string }> {
  const tmp2 = `${file}.rw`;
  const out = fs.createWriteStream(tmp2);
  const hash = crypto.createHash("sha256");
  let hits = 0;
  let carry: Buffer = Buffer.alloc(0);
  const emit = async (buf: Buffer) => {
    if (!buf.length) return;
    const rw = rewriter(buf.toString("utf8"), json);
    hits += rw.hits;
    const outBuf = rw.hits ? Buffer.from(rw.text, "utf8") : buf;
    hash.update(outBuf);
    if (!out.write(outBuf)) await new Promise((r) => out.once("drain", r));
  };
  try {
    for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) {
      const buf = carry.length ? Buffer.concat([carry, chunk as Buffer]) : (chunk as Buffer);
      const cut = buf.lastIndexOf(0x0a);
      if (cut < 0) {
        carry = buf;
        continue;
      }
      await emit(buf.subarray(0, cut + 1));
      carry = Buffer.from(buf.subarray(cut + 1));
    }
    await emit(carry);
    await new Promise<void>((resolve, reject) =>
      out.end((err?: Error | null) => (err ? reject(err) : resolve())),
    );
  } catch (err) {
    out.destroy();
    await fsp.rm(tmp2, { force: true }).catch(() => undefined);
    throw err;
  }
  if (hits) await fsp.rename(tmp2, file);
  else await fsp.rm(tmp2, { force: true });
  return { hits, hash: hash.digest("hex") };
}

/** sha256 of the first `n` bytes of a file (streamed). */
async function sha256Prefix(file: string, n: number): Promise<string> {
  const hash = crypto.createHash("sha256");
  if (n > 0)
    for await (const c of fs.createReadStream(file, {
      start: 0,
      end: n - 1,
      highWaterMark: 1024 * 1024,
    }))
      hash.update(c as Buffer);
  return hash.digest("hex");
}

type Pacer = { file: (bytes: number) => Promise<void> };

async function makePacer(opts: ImportOptions, log: (m: string) => void): Promise<Pacer> {
  let total: number | null = null;
  let readAvail: () => number | null = () => null;
  let hardMb = 0;
  try {
    const mm = await import("../agents/machine-memory.js");
    const ma = await import("../agents/memory-admission.js");
    total = mm.readMemTotalMb();
    readAvail = mm.readMemAvailableMb;
    hardMb = ma.defaultFloorsForTotal(total).hardMb;
  } catch {
    // not Linux / module unavailable
  }
  const small = total !== null && total <= 4096;
  const envMbps = Number(process.env.INFINIBOT_TRANSFER_MAX_MBPS);
  const mbps =
    opts.maxWriteMBps ?? (Number.isFinite(envMbps) && envMbps > 0 ? envMbps : small ? 40 : 0);
  const t0 = Date.now();
  let bytes = 0;
  let files = 0;
  return {
    async file(n: number) {
      bytes += n;
      files += 1;
      // Let the event loop breathe (health checks, RPCs) between files.
      if (files % 25 === 0) await new Promise((r) => setImmediate(r));
      if (mbps > 0) {
        const ahead = bytes / (mbps * 1024 * 1024) - (Date.now() - t0) / 1000;
        if (ahead > 0.05) await new Promise((r) => setTimeout(r, Math.min(2000, ahead * 1000)));
      }
      // Memory admission (run 8fm0 floors): below the hard floor, pause — up to 60 s.
      if (hardMb > 0 && files % 10 === 0) {
        let avail = readAvail();
        if (avail !== null && avail < hardMb) {
          log(`low memory (${avail} MB < ${hardMb} MB floor) — pausing the import`);
          const until = Date.now() + 60_000;
          while (avail !== null && avail < hardMb && Date.now() < until) {
            await new Promise((r) => setTimeout(r, 500));
            avail = readAvail();
          }
        }
      }
    },
  };
}

function mapPathFactory(
  manifest: BundleManifest,
  target: { stateDir: string; homeDir: string },
  overrides: Record<string, string>,
) {
  const srcHome = manifest.source.homeDir;
  const rootTargets = new Map<string, string>();
  const mapAbs = (p: string): string => {
    const norm = p.replace(/\\/g, "/");
    const home = srcHome.replace(/\\/g, "/");
    const state = manifest.source.stateDir.replace(/\\/g, "/");
    if (norm === state || norm.startsWith(`${state}/`))
      return path.join(target.stateDir, norm.slice(state.length));
    if (norm === home || norm.startsWith(`${home}/`))
      return path.join(target.homeDir, norm.slice(home.length));
    return path.join(
      target.homeDir,
      "infinibot-imported",
      norm.replace(/^[A-Za-z]:/, "").replace(/^\/+/, ""),
    );
  };
  for (const r of manifest.roots) {
    if (r.kind === "state") rootTargets.set(r.key, target.stateDir);
    else rootTargets.set(r.key, overrides[r.key] ?? mapAbs(r.sourcePath));
  }
  const map: PathMap = [];
  for (const r of manifest.roots) {
    const to = rootTargets.get(r.key);
    if (to && r.sourcePath !== to) map.push({ from: r.sourcePath, to });
  }
  if (manifest.source.stateDir !== target.stateDir)
    map.push({ from: manifest.source.stateDir, to: target.stateDir });
  if (srcHome !== target.homeDir) map.push({ from: srcHome, to: target.homeDir });
  return { rootTargets, map };
}

function destFor(
  p: string,
  rootTargets: Map<string, string>,
): { root: string; rel: string; dest: string } | null {
  const m = /^(data|s)\/([^/]+)\/(.+)$/.exec(p);
  if (!m) return null;
  const root = m[2] as string;
  const rel = m[3] as string;
  const base = rootTargets.get(root);
  if (!base) return null;
  const dest = path.resolve(base, rel);
  // Zip-slip guard: never write outside the mapped root.
  if (dest !== base && !dest.startsWith(base + path.sep)) return null;
  return { root, rel, dest };
}

// ── default plugin installer (marketplace / KV CEO path) ─────────────────────

/** No downloader (offline / --no-plugins-download): bundled + bundle code only. */
function offlineCheck(p: PluginRecord, bundledDir: string | null | undefined): PluginCheck {
  if (p.origin !== "marketplace" && bundledDir && fs.existsSync(path.join(bundledDir, p.id))) {
    return { available: true, how: "bundled" };
  }
  if (p.origin === "local") return { available: true, how: "bundle-code" };
  if (p.origin === "marketplace") {
    return {
      available: false,
      how: "missing",
      reason: "marketplace download switched off for this import",
    };
  }
  return { available: false, how: "missing" };
}

export function createMarketplaceInstaller(): PluginInstaller {
  return {
    async check(p, ctx) {
      const { resolveBundledPluginsDir } = await import("../plugins/bundled-dir.js");
      const bundled = resolveBundledPluginsDir();
      if (p.origin !== "marketplace" && bundled && fs.existsSync(path.join(bundled, p.id))) {
        return { available: true, how: "bundled" };
      }
      const cfg = (await readConfigFile(path.join(ctx.stateDir, "infinibot.json"))) as {
        plugins?: { installs?: Record<string, { version?: string; source?: string }> };
      } | null;
      const inst = cfg?.plugins?.installs?.[p.id];
      if (inst && (!p.version || inst.version === p.version))
        return { available: true, how: "installed", version: inst.version ?? null };
      if (p.origin === "local") return { available: true, how: "bundle-code" };
      // No code anywhere on the source (a retired plugin that left data behind):
      // nothing to download; its data is still restored.
      if (p.origin === "unknown") return { available: false, how: "missing" };
      try {
        const { fetchRegistryDetail } =
          (await import("../plugins/packages/registry-client.js")) as unknown as {
            fetchRegistryDetail?: (o: {
              id: string;
              registryUrl?: string;
            }) => Promise<{ paid?: boolean; versions?: { version: string }[] } | null>;
          };
        if (typeof fetchRegistryDetail === "function") {
          const d = await fetchRegistryDetail({
            id: p.id,
            registryUrl: p.registryUrl ?? undefined,
          });
          if (!d) return { available: false, how: "missing", reason: "not in the marketplace" };
        }
      } catch {
        // registry probe best-effort; install() reports the real error
      }
      const ent = fs.existsSync(path.join(ctx.stateDir, "plugin-entitlements.json"));
      return {
        available: true,
        how: "marketplace",
        needsEntitlement: p.paid,
        entitled: p.paid ? ent : undefined,
        reason:
          p.paid && !ent
            ? "paid plugin: sign in to the marketplace/KinglyVault on this instance first"
            : undefined,
      };
    },
    async install(p) {
      try {
        const { prepareRegistryInstall } = await import("../plugins/packages/updates.js");
        const { commitPluginPackage } = await import("../plugins/packages/install.js");
        const { loadConfig, writeConfigFile } = await import("../config/io.js");
        const config = loadConfig();
        const { inspection } = await prepareRegistryInstall(
          { id: p.id, version: p.version ?? undefined, registryUrl: p.registryUrl ?? undefined },
          { config },
        );
        if (inspection.action === "already-installed")
          return { ok: true, version: inspection.currentVersion ?? p.version };
        const result = await commitPluginPackage(inspection, {
          config,
          // The owner reviewed these permissions on the source instance.
          acceptedPermissions: inspection.permissionKeys,
          allowReinstall: true,
          overrideBundled: true,
        });
        try {
          await writeConfigFile(result.config);
        } catch (err) {
          result.undo();
          throw err;
        }
        return { ok: true, version: inspection.manifest.version };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}

// ── import ──────────────────────────────────────────────────────────────────

export async function importBundle(opts: ImportOptions): Promise<ImportReport> {
  const started = Date.now();
  const resuming = Boolean(opts.resumeImportId);
  if (resuming && !/^imp-[\w-]+$/.test(String(opts.resumeImportId)))
    throw new Error(`bad import id: ${opts.resumeImportId}`);
  const importId =
    opts.resumeImportId ??
    `imp-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${crypto.randomBytes(3).toString("hex")}`;
  const stateDir = path.resolve(opts.stateDir);
  const homeDir = opts.homeDir ?? os.homedir();
  const warnings: string[] = [];
  const checks: Check[] = [];
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ib-import-"));
  let bundlePath = opts.bundlePath;
  let passphrase = opts.passphrase;
  try {
    // v1 legacy backup zip → migrate to v2 first.
    if (await isLegacyBackupZip(bundlePath)) {
      const mig = await migrateLegacyBackup(bundlePath, workDir);
      bundlePath = mig.bundlePath;
      passphrase = mig.passphrase;
      checks.push({
        id: "migration",
        label: "Format migration",
        status: "ok",
        detail: "legacy infinibot backup (v1 zip) migrated to .ibbundle v2",
      });
    }
    const inspected = await inspectBundle(bundlePath, passphrase);
    const { manifest: rawManifest } = inspected;
    const { manifest, applied } = migrateManifest(rawManifest);
    if (applied.length)
      checks.push({
        id: "migration",
        label: "Format migration",
        status: "ok",
        detail: applied.join("; "),
      });
    checks.push({
      id: "format",
      label: "Bundle format",
      status: "ok",
      detail: `.ibbundle v${manifest.formatVersion} from InfiniBot ${manifest.source.infinibotVersion ?? "?"} (${manifest.source.instanceKind}, ${manifest.source.platform})`,
    });
    checks.push({
      id: "integrity",
      label: "Integrity (sha256 per file)",
      status: inspected.integrity.ok ? "ok" : "fail",
      detail: inspected.integrity.ok
        ? `${inspected.integrity.checked} entries match the manifest`
        : `${inspected.integrity.mismatches.length} mismatched, ${inspected.integrity.missing.length} missing`,
    });
    const hasSecrets = manifest.secrets.encrypted;
    const secretsReady = hasSecrets && !inspected.secretsError && Boolean(inspected.secrets);
    checks.push({
      id: "secrets",
      label: "Encrypted secrets",
      status: !hasSecrets ? "warn" : secretsReady ? "ok" : passphrase ? "fail" : "warn",
      detail: !hasSecrets
        ? (manifest.secrets.skippedReason ?? "bundle carries no secrets") +
          " — reconnect accounts/keys on the target"
        : secretsReady
          ? `${manifest.secrets.files} secret file(s) + ${manifest.secrets.configSecrets} config secret(s) decrypted`
          : (inspected.secretsError ?? "not decrypted"),
    });

    const running = isGatewayRunning(stateDir);
    checks.push({
      id: "running",
      label: "Target gateway",
      status: running && !opts.allowRunning ? "fail" : running ? "warn" : "ok",
      detail: running
        ? opts.allowRunning
          ? "running — it is restarted after the import so every store reloads"
          : "a gateway is running on this state dir: stop it (or import from the app, which restarts it)"
        : "stopped",
    });

    // Target scan (for conflicts + replace).
    const target: InstanceScan = await scanInstance({
      stateDir,
      homeDir,
      includeWorkspaces: false,
      bundledPluginsDir: opts.bundledPluginsDir,
    });
    const targetFresh = !target.files.some(
      (f) => f.component === "agents" && /\/sessions\/.+\.jsonl$/.test(f.rel),
    );

    const { rootTargets, map } = mapPathFactory(
      manifest,
      { stateDir, homeDir },
      opts.workspaceTargets ?? {},
    );
    const rewriter = makePathRewriter(map);

    const selected = new Set(
      (opts.components?.length ? opts.components : manifest.selection).filter((c) =>
        manifest.selection.includes(c),
      ),
    );
    const pdOnly = pluginDataOnly(manifest.selection);
    const resolveMode = (c: string): Exclude<ComponentMode, "auto"> => {
      const m = opts.modes?.[c] ?? opts.defaultMode ?? "auto";
      if (!selected.has(c)) return "skip";
      if (m !== "auto") return m;
      const hasData = target.files.some((f) => f.component === c);
      return !hasData || targetFresh ? "replace" : "merge";
    };

    // Disk space: everything written + what the journal keeps.
    const incomingBytes = manifest.totals.bytes;
    const free = await (opts.freeBytes ?? defaultFreeBytes)(stateDir);
    const needed = Math.ceil(incomingBytes * 1.15) + 64 * 1024 * 1024;
    checks.push({
      id: "disk",
      label: "Disk space",
      status: free >= needed ? "ok" : "fail",
      detail: `${(free / 1e9).toFixed(1)} GB free, ~${(needed / 1e9).toFixed(2)} GB needed`,
    });

    // Plugins.
    const installer =
      opts.pluginInstaller === undefined ? createMarketplaceInstaller() : opts.pluginInstaller;
    const pluginRows: ImportReport["plugins"] = [];
    if (selected.has("plugins")) {
      for (const p of manifest.plugins) {
        const check: PluginCheck = installer
          ? await installer.check(p, { stateDir }).catch((err: unknown) => ({
              available: false,
              how: "missing" as const,
              reason: String(err),
            }))
          : offlineCheck(p, opts.bundledPluginsDir);
        if (!check.available && p.origin === "unknown") {
          check.reason = "not installed on the source either (only its data travels)";
        }
        pluginRows.push({ ...p, check });
      }
      const missing = pluginRows.filter(
        (p) => !p.check.available && p.enabled && p.origin !== "unknown",
      );
      const dataOnly = pluginRows.filter((p) => !p.check.available && p.origin === "unknown");
      const unlicensed = pluginRows.filter((p) => p.check.needsEntitlement && !p.check.entitled);
      checks.push({
        id: "plugins",
        label: "Plugins available on target",
        status: missing.length ? "warn" : unlicensed.length ? "warn" : "ok",
        detail: `${pluginRows.filter((p) => p.check.available).length}/${pluginRows.length} available${missing.length ? `; missing: ${missing.map((m) => m.id).join(", ")}` : ""}${unlicensed.length ? `; licence needed: ${unlicensed.map((m) => m.id).join(", ")}` : ""}${dataOnly.length ? `; data only (no code on the source either): ${dataOnly.map((m) => m.id).join(", ")}` : ""}`,
      });
    }

    // Memory re-embedding.
    const srcModels = [
      ...new Set(manifest.memory.map((m) => `${m.provider ?? "?"}/${m.model ?? "?"}`)),
    ];
    const tgt = opts.targetEmbedding;
    const reembed = Boolean(
      tgt &&
      manifest.memory.some(
        (m) => m.model && (m.model !== tgt.model || (tgt.provider && m.provider !== tgt.provider)),
      ),
    );
    const memory = {
      reembed,
      detail: manifest.memory.length
        ? reembed
          ? `source embeddings ${srcModels.join(", ")} ≠ target ${tgt?.provider ?? "?"}/${tgt?.model ?? "?"}: memory is re-embedded from the transferred memory files on first start`
          : `embeddings ${srcModels.join(", ")} reused as-is`
        : "no memory index in bundle",
    };
    checks.push({ id: "memory", label: "Memory index", status: "ok", detail: memory.detail });

    // Channels.
    const channelRows: ImportReport["channels"] = [];
    if (selected.has("config")) {
      for (const ch of manifest.channels) {
        const mode = opts.channels?.[ch.id] ?? "copy";
        channelRows.push({
          id: ch.id,
          mode,
          enabledOnTarget: mode === "move" && ch.enabled,
          note:
            mode === "move"
              ? "live here; turn it off on the source (Transfer does this for you after verification)"
              : mode === "copy"
                ? "imported switched OFF: a bot token can only be live on one instance — enable it here after you stop it on the source"
                : "not imported",
        });
      }
    }

    // Plan: per-component conflict counts against the target.
    const targetByDest = new Map<string, number>();
    for (const f of target.files) targetByDest.set(f.abs, f.size);
    const allFiles: ManifestFile[] = [...manifest.files, ...(inspected.secrets?.files ?? [])];
    const compReports = new Map<string, ComponentReport>();
    const comp = (id: string): ComponentReport => {
      let r = compReports.get(id);
      if (!r) {
        const def = componentDef(id);
        r = {
          id,
          label: def?.label ?? id,
          mode: id === "plugins" ? "n/a" : resolveMode(id),
          expected: 0,
          written: 0,
          same: 0,
          keptTarget: 0,
          removed: 0,
          verified: 0,
          status: "ok",
        };
        compReports.set(id, r);
      }
      return r;
    };
    for (const c of manifest.components) if (c.included && c.id !== "machine") comp(c.id);
    for (const f of allFiles) comp(f.c).expected += 1;

    const preflightFail = checks.filter((c) => c.status === "fail");
    const baseReport = (): ImportReport => ({
      importId,
      bundleId: manifest.bundleId,
      dryRun: Boolean(opts.dryRun),
      ok: false,
      rolledBack: false,
      rollbackDir: null,
      source: manifest.source,
      target: { stateDir, homeDir, running },
      integrity: inspected.integrity,
      checks,
      components: [...compReports.values()],
      plugins: pluginRows,
      channels: channelRows,
      infinitrade: {
        present: manifest.infinitrade.present,
        disarmedFlags: 0,
        armedOnTarget: 0,
        stateIdentical: null,
        note: manifest.infinitrade.present
          ? "LIVE arming is always forced OFF on the target"
          : "not in bundle",
      },
      memory,
      pathRewrites: { files: 0, hits: 0, map },
      warnings: [...warnings, ...manifest.warnings.slice(0, 50)],
      durationMs: 0,
    });

    const declaredRules = new Map<string, JsonMergeRule[]>();
    const rulesFor = (pluginId: string): JsonMergeRule[] => {
      let r = declaredRules.get(pluginId);
      if (!r) {
        r = readDeclaredRules(
          [
            path.join(stateDir, "extensions", pluginId),
            path.join(stateDir, "plugins", pluginId),
            opts.bundledPluginsDir ? path.join(opts.bundledPluginsDir, pluginId) : "",
          ].filter(Boolean),
        );
        declaredRules.set(pluginId, r);
      }
      return r;
    };
    const secretsApply =
      secretsReady && selected.has("secrets") && resolveMode("secrets") !== "skip";
    const usableCache = new Map<string, boolean>();
    /** Will the incoming encrypted credentials of this plugin be readable here after the import? */
    const secretsUsable = async (pluginId: string): Promise<boolean> => {
      const hit = usableCache.get(pluginId);
      if (hit !== undefined) return hit;
      let ok = secretsApply;
      if (ok) {
        // Secret entries live under s/<root>/ in the bundle (plain ones under data/<root>/).
        const mine = (inspected.secrets?.files ?? []).filter(
          (f) =>
            /^(?:data|s)\/state\//.test(f.p) &&
            f.p.replace(/^(?:data|s)\/state\//, "").startsWith(`plugin-data/${pluginId}/`),
        );
        if (!mine.length) ok = false;
        else if (resolveMode("secrets") !== "replace") {
          for (const f of mine) {
            // Keyed sets (.key + *.enc) are re-sealed for this instance's key: always usable.
            const vrel = /^(?:data|s)\/state\/(.+)$/.exec(f.p)?.[1];
            if (vrel && vaultPathOf(vrel)) continue;
            const dd = destFor(f.p, rootTargets);
            if (dd && fs.existsSync(dd.dest) && (await sha256File(dd.dest)) !== f.h) {
              ok = false;
              break;
            }
          }
        }
      }
      usableCache.set(pluginId, ok);
      return ok;
    };
    if (opts.dryRun) {
      // Predict actions without writing.
      for (const f of allFiles) {
        const d = destFor(f.p, rootTargets);
        const r = comp(f.c);
        if (!d || r.mode === "skip") continue;
        if (!targetByDest.has(d.dest) && !fs.existsSync(d.dest)) continue;
        if (r.mode === "merge") {
          const h = await sha256File(d.dest);
          if (h === f.h) r.same += 1;
          else {
            // Plugin data with a known incoming doc (trading plugins): predict the
            // pristine-takeover / structural merge the apply will do.
            const pd =
              f.c === "plugin-data" && d.root === "state"
                ? /^plugin-data\/([^/]+)\/(.+)$/.exec(d.rel)
                : null;
            const srcDoc = inspected.tradingDocs.get(f.p);
            if (pd && srcDoc !== undefined && fs.existsSync(d.dest)) {
              const pluginId = pd[1] as string;
              const dec = decidePluginJson({
                pluginId,
                rel: pd[2] as string,
                targetText: await fsp.readFile(d.dest, "utf8").catch(() => ""),
                incomingText: JSON.stringify(srcDoc),
                secretsUsable: await secretsUsable(pluginId),
                declared: rulesFor(pluginId),
              });
              if (dec.action === "merged") r.merged = (r.merged ?? 0) + 1;
              else if (dec.action === "keep") r.keptTarget += 1;
            } else r.keptTarget += 1;
          }
        }
      }
      for (const r of compReports.values()) {
        if (r.mode === "skip") r.status = "skipped";
        r.note =
          r.mode === "merge" && r.keptTarget
            ? `${r.keptTarget} file(s) differ on the target — kept (choose replace to overwrite)`
            : r.note;
        if (r.merged)
          r.note = `${r.note ? `${r.note}; ` : ""}${r.merged} file(s) will be merged (records from both instances kept)`;
      }
      const rep = baseReport();
      rep.components = [...compReports.values()];
      rep.ok = preflightFail.length === 0;
      rep.infinitrade.armedOnTarget = 0;
      rep.infinitrade.disarmedFlags = [...inspected.tradingDocs.values()].reduce<number>(
        (a, d) => a + countArmed(d),
        0,
      );
      rep.durationMs = Date.now() - started;
      return rep;
    }

    if (preflightFail.length) {
      const rep = baseReport();
      rep.error = `preflight failed: ${preflightFail.map((c) => `${c.label}: ${c.detail}`).join("; ")}`;
      rep.durationMs = Date.now() - started;
      return rep;
    }

    // ── APPLY ──
    if (resuming && opts.dryRun) throw new Error("resume cannot be a dry run");
    const priorState = resuming ? await readImportState(journalDirFor(stateDir, importId)) : null;
    if (resuming && (!priorState || priorState.status !== "applying"))
      throw new Error(
        `import ${importId} is not resumable (${priorState ? `status ${priorState.status}` : "no journal state"})`,
      );
    const journal = await openJournal(stateDir, importId, resuming);
    const statePath = path.join(journal.dir, "state.json");
    const bundleStat = await fsp.stat(bundlePath);
    const jstate: ImportJournalState = {
      v: 1,
      importId,
      status: "applying",
      bundlePath: path.resolve(bundlePath),
      bundleSize: bundleStat.size,
      stateDir,
      homeDir,
      startedAt: priorState?.startedAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      needsPassphrase: Boolean(inspected.secrets) && selected.has("secrets"),
      options: {
        components: opts.components,
        modes: opts.modes,
        defaultMode: opts.defaultMode,
        channels: opts.channels,
        workspaceTargets: opts.workspaceTargets,
      },
      meta: { ...priorState?.meta, ...opts.meta },
      written: 0,
      total: allFiles.length,
      attempts: priorState?.attempts ?? 0,
    };
    await writeJsonDurable(statePath, jstate);
    const checkpoint = async (status?: ImportJournalState["status"]) => {
      if (journal.dirty) {
        await journal.fh.datasync().catch(() => undefined);
        journal.dirty = false;
      }
      jstate.written = written;
      jstate.updatedAt = new Date().toISOString();
      if (status) jstate.status = status;
      await writeJsonDurable(statePath, jstate);
    };
    const pacer = await makePacer(opts, (m) => warnings.push(m));
    let resumedSkips = 0;
    let lastCheckpoint = Date.now();
    const expectedHash = new Map<string, string>(); // dest → sha256 of what we wrote
    const writtenDest = new Set<string>();
    const ops: FsOps = { ...realFsOps, ...opts.fsOps };
    const lockDelays = opts.lockRetryDelaysMs ?? DEFAULT_LOCK_DELAYS;
    /** Locked files parked for the next start: dest → rel. */
    const pendingDest = new Map<string, string>();
    /** Destinations whose existing target file was KEPT (merge): never "differs". */
    const keptDests = new Set<string>();
    /** Plugin-data destinations written as a structural merge (expected to differ from the bundle). */
    const mergedDests = new Set<string>();
    /** Incoming copies set aside for "Use the incoming version". */
    const asideDir = path.join(journal.dir, "kept-incoming");
    const aside: {
      dest: string;
      rel: string;
      pluginId: string;
      file: string;
      h: string;
      how: "kept" | "merged";
      reason: string;
      notes?: string[];
    }[] = [];
    let rewriteFiles = 0;
    let rewriteHits = 0;
    let cfgVerifiedAt = 0;
    let disarmed = 0;
    let written = 0;
    const total = allFiles.length;
    let incomingConfig: Record<string, unknown> | null = null;
    const secretCfg: ConfigSecret[] = inspected.secrets?.configSecrets ?? [];
    const mcpSecrets: ConfigSecret[] = inspected.secrets?.mcpSecrets ?? [];
    const manifestByPath = new Map(allFiles.map((f) => [f.p, f]));
    /** Keyed secret sets (.key + *.enc), applied together after the stream. */
    const vaultIncoming = new Map<
      string,
      {
        dirRel: string;
        pluginId: string;
        absDir: string;
        files: Map<string, Buffer>;
        comps: Map<string, string>;
      }
    >();
    const vaultPlans: { plan: VaultPlan; absDir: string }[] = [];

    /** Put a verified temp file in place (journalled; a locked file waits for the next start). */
    const placeFile = async (a: {
      tmp: string;
      d: { rel: string; dest: string };
      finalHash: string;
      isDb: boolean;
      r: ComponentReport;
      size: number;
    }) => {
      const { tmp, d, finalHash, isDb, r, size } = a;
      let deferred = false;
      try {
        await retryLocked(async () => {
          // Always journalled (a new file records existed:false so undo removes it).
          if (!journal.backedUp.has(d.dest)) {
            await journalBackup(journal, d.dest, ops);
            journal.backedUp.add(d.dest);
          } else await ops.rm(d.dest, { force: true });
          if (isDb)
            for (const sib of sqliteSiblings(d.dest)) await journalBackup(journal, sib, ops);
          await moveFile(ops, tmp, d.dest);
        }, lockDelays);
      } catch (err) {
        if (!isLockError(err)) throw err;
        // Still locked (the running gateway holds it): park the verified copy in
        // the journal; applyPendingImports() puts it in place at the next start.
        const pend = path.join(journal.dir, "pending", `${journal.seq}-${path.basename(d.dest)}`);
        await fsp.mkdir(path.dirname(pend), { recursive: true });
        await moveFile(realFsOps, tmp, pend);
        await journalAppend(
          journal,
          { pending: d.dest, src: pend, h: finalHash, rel: d.rel, sqlite: isDb },
          true,
        );
        pendingDest.set(d.dest, d.rel);
        r.pending = (r.pending ?? 0) + 1;
        warnings.push(
          `${d.rel} is in use by the running InfiniBot (${(err as NodeJS.ErrnoException).code}) — it is put in place at the next restart`,
        );
        deferred = true;
      }
      if (!deferred) {
        await journalDone(journal, d.dest, finalHash);
        expectedHash.set(d.dest, finalHash);
      }
      writtenDest.add(d.dest);
      r.written += 1;
      written += 1;
      opts.onProgress?.({ phase: "import", done: written, total, file: d.rel });
      if (written % 100 === 0 || Date.now() - lastCheckpoint > 2000) {
        lastCheckpoint = Date.now();
        await checkpoint();
      }
      await pacer.file(size);
    };

    const writeEntry = async (name: string, size: number, body: AsyncGenerator<Buffer>) => {
      const mf = manifestByPath.get(name);
      const d = destFor(name, rootTargets);
      if (!mf || !d) {
        for await (const _ of body) {
          // not ours / unsafe path
        }
        return;
      }
      const r = comp(mf.c);
      if (r.mode === "skip" || (mf.c === "secrets" && !secretsReady)) {
        for await (const _ of body) {
          // skipped component
        }
        return;
      }
      if (d.root === "state" && d.rel === "infinibot.json") {
        incomingConfig = JSON.parse((await readBody(body)).toString("utf8")) as Record<
          string,
          unknown
        >;
        return;
      }
      // Keyed secret sets (.key + the *.enc it seals) are applied as ONE set after the stream.
      const vp = d.root === "state" && size <= 16 * 1024 * 1024 ? vaultPathOf(d.rel) : null;
      if (vp) {
        const absDir = path.dirname(d.dest);
        let v = vaultIncoming.get(absDir);
        if (!v) {
          v = {
            dirRel: vp.dirRel,
            pluginId: vp.pluginId,
            absDir,
            files: new Map(),
            comps: new Map(),
          };
          vaultIncoming.set(absDir, v);
        }
        const buf = await readBody(body);
        if (sha256Buf(buf) !== mf.h) throw new Error(`checksum mismatch while reading ${d.rel}`);
        v.files.set(vp.name, buf);
        v.comps.set(vp.name, mf.c);
        return;
      }
      // Resume: written by the interrupted run and still intact → done.
      const prior = journal.done.get(d.dest);
      if (prior && (await sha256File(d.dest)) === prior) {
        for await (const _ of body) {
          // already written
        }
        expectedHash.set(d.dest, prior);
        writtenDest.add(d.dest);
        r.written += 1;
        written += 1;
        resumedSkips += 1;
        return;
      }
      // An earlier run already moved this path's original aside: don't back up
      // our own half-written file as if it were the original.
      const exists = fs.existsSync(d.dest) && !journal.backedUp.has(d.dest);
      // Stream to a temp file next to the destination, hashing as we go.
      await fsp.mkdir(path.dirname(d.dest), { recursive: true });
      const tmp = `${d.dest}.ib-import-${importId}`;
      // So a crash mid-stream can't leave the temp file behind (rollback removes it).
      await journalAppend(journal, { tmp }, false);
      const hash = crypto.createHash("sha256");
      const out = fs.createWriteStream(tmp);
      try {
        for await (const c of body) {
          hash.update(c);
          if (!out.write(c)) await new Promise((res) => out.once("drain", res));
        }
        await new Promise<void>((resolve, reject) =>
          out.end((err?: Error | null) => (err ? reject(err) : resolve())),
        );
      } catch (err) {
        out.destroy();
        await fsp.rm(tmp, { force: true }).catch(() => undefined);
        throw err;
      }
      const got = hash.digest("hex");
      if (got !== mf.h) {
        await fsp.rm(tmp, { force: true });
        throw new Error(`checksum mismatch while writing ${d.rel}`);
      }
      // Merge: identical → skip; differing → keep target unless the target copy is empty
      // (fresh instance placeholders) or a prefix of the incoming append-only log.
      // Plugin data: a default/pristine target file takes the incoming one, two real
      // docs are merged structurally where the plugin has rules, and a kept file's
      // incoming copy is set aside ("Use the incoming version").
      let mergedNow: {
        asideTmp: string;
        pluginId: string;
        reason: string;
        notes: string[];
      } | null = null;
      let keepAside: { pluginId: string; reason: string } | null = null;
      if (exists && r.mode === "merge") {
        const cur = await sha256File(d.dest);
        if (cur === got) {
          r.same += 1;
          expectedHash.set(d.dest, got);
          await fsp.rm(tmp, { force: true });
          return;
        }
        let takeIncoming = false;
        const pd =
          mf.c === "plugin-data" && d.root === "state"
            ? /^plugin-data\/([^/]+)\/(.+)$/.exec(d.rel)
            : null;
        if (pd && /\.json$/i.test(d.rel) && size <= 32 * 1024 * 1024) {
          const st = await fsp.stat(d.dest);
          if (st.size <= 32 * 1024 * 1024) {
            const pluginId = pd[1] as string;
            const decision = decidePluginJson({
              pluginId,
              rel: pd[2] as string,
              targetText: await fsp.readFile(d.dest, "utf8"),
              incomingText: await fsp.readFile(tmp, "utf8"),
              secretsUsable: await secretsUsable(pluginId),
              declared: rulesFor(pluginId),
            });
            if (decision.action === "incoming") takeIncoming = true;
            else if (decision.action === "merged") {
              // Keep the incoming copy aside (transformed below), write the union.
              const asideTmp = `${tmp}.incoming`;
              await journalAppend(journal, { tmp: asideTmp }, false);
              await fsp.rename(tmp, asideTmp);
              await fsp.writeFile(tmp, JSON.stringify(decision.doc, null, 2));
              mergedNow = {
                asideTmp,
                pluginId,
                reason: decision.reason,
                notes: decision.notes,
              };
              takeIncoming = true;
            } else {
              keepAside = { pluginId, reason: decision.reason };
            }
          }
        }
        if (takeIncoming || keepAside) {
          // decided by the plugin-aware merge above
        } else if (mf.k === "sqlite") takeIncoming = sqliteRowCount(d.dest) === 0;
        else {
          const st = await fsp.stat(d.dest);
          if (st.size === 0) takeIncoming = true;
          else if (/\.(json|jsonl|md|txt)$/i.test(d.rel)) {
            // Bounded memory: only tiny files are parsed; the append-only prefix check streams.
            if (st.size <= 64 * 1024 && jsonIsEmpty(await fsp.readFile(d.dest, "utf8")))
              takeIncoming = true;
            else if (st.size <= size && cur)
              takeIncoming = (await sha256Prefix(tmp, st.size)) === cur;
          }
        }
        if (!takeIncoming) {
          r.keptTarget += 1;
          keptDests.add(d.dest);
          const pid =
            mf.c === "plugin-data" && d.root === "state" ? pluginIdOfStatePath(d.rel) : null;
          if (pid && !keepAside)
            keepAside = { pluginId: pid, reason: "both sides have their own data" };
          if (!keepAside) {
            await fsp.rm(tmp, { force: true });
            return;
          }
        }
      }
      // Transforms: path rewrite (text) and LIVE disarm (trading plugin JSON).
      const isTrading = isTradingDoc(name);
      const transform = async (file: string, baseHash: string, count: boolean): Promise<string> => {
        let h = baseHash;
        if (
          rewriter &&
          !isTrading &&
          isRewritableText(d.rel, size) &&
          size > LINE_STREAM_REWRITE_BYTES
        ) {
          // Large text (session logs): rewrite line by line, never the whole file in memory.
          const rw = await streamRewriteFile(file, rewriter, isJsonText(d.rel));
          if (rw.hits) {
            if (count) {
              rewriteFiles += 1;
              rewriteHits += rw.hits;
            }
            h = rw.hash;
          }
        } else if ((rewriter && isRewritableText(d.rel, size)) || isTrading) {
          let text = await fsp.readFile(file, "utf8");
          let changed = false;
          if (rewriter && isRewritableText(d.rel, size)) {
            const rw = rewriter(text, isJsonText(d.rel));
            if (rw.hits) {
              text = rw.text;
              if (count) {
                rewriteFiles += 1;
                rewriteHits += rw.hits;
              }
              changed = true;
            }
          }
          if (isTrading) {
            try {
              const doc = JSON.parse(text) as unknown;
              const n = disarmLive(doc);
              if (n > 0 || /"armed"\s*:/.test(text)) {
                if (count) disarmed += n;
                text = JSON.stringify(doc, null, 2);
                changed = true;
              }
            } catch {
              // not JSON — leave it
            }
          }
          if (changed) {
            await fsp.writeFile(file, text);
            h = crypto.createHash("sha256").update(text).digest("hex");
          }
        }
        return h;
      };
      const park = async (
        file: string,
        h: string,
        how: "kept" | "merged",
        info: { pluginId: string; reason: string; notes?: string[] },
      ) => {
        await fsp.mkdir(asideDir, { recursive: true });
        const stored = path.join(asideDir, `${aside.length}-${path.basename(d.dest)}`);
        await moveFile(realFsOps, file, stored);
        aside.push({
          dest: d.dest,
          rel: d.rel,
          pluginId: info.pluginId,
          file: stored,
          h,
          how,
          reason: info.reason,
          notes: info.notes,
        });
      };
      const baseHash = mergedNow ? ((await sha256File(tmp)) ?? got) : got;
      const finalHash = await transform(tmp, baseHash, !keepAside);
      if (keepAside) {
        // This instance's copy stays; the (disarmed, path-rewritten) incoming one waits aside.
        await park(tmp, finalHash, "kept", keepAside);
        return;
      }
      if (mergedNow) {
        const ah = await transform(mergedNow.asideTmp, got, false);
        await park(mergedNow.asideTmp, ah, "merged", mergedNow);
        mergedDests.add(d.dest);
        r.merged = (r.merged ?? 0) + 1;
      }
      // Put it in place. SQLite: a stale -wal/-shm of the OLD database would be
      // replayed onto the new file, so they are moved aside with it.
      await placeFile({ tmp, d, finalHash, isDb: mf.k === "sqlite", r, size });
      if (opts.failAfterFiles !== undefined && written >= opts.failAfterFiles) {
        throw new Error("import aborted mid-way (test hook)");
      }
      if (opts.crashAfterFiles !== undefined && written >= opts.crashAfterFiles) {
        throw new SimulatedCrashError();
      }
    };

    try {
      for await (const e of openBundle(bundlePath)) {
        if (e.name === HEADER_ENTRY || e.name === MANIFEST_ENTRY) {
          await e.skip();
          continue;
        }
        if (e.name === SECRETS_ENTRY) {
          if (!secretsReady || !selected.has("secrets")) {
            await e.skip();
            continue;
          }
          const { PassThrough } = await import("node:stream");
          const pt = new PassThrough();
          const feeder = (async () => {
            for await (const c of e.body())
              if (!pt.write(c)) await new Promise((r) => pt.once("drain", r));
            pt.end();
          })();
          for await (const inner of readTar(decryptStream(pt, passphrase as string))) {
            if (inner.name === "secrets-manifest.json") await inner.skip();
            else await writeEntry(inner.name, inner.size, inner.body());
          }
          await feeder;
          continue;
        }
        await writeEntry(e.name, e.size, e.body());
      }

      // Keyed secret sets: one consistent key + files per directory (re-sealed for this
      // instance's key when it keeps its own), the incoming set saved for "repair".
      let vaultIdx = 0;
      for (const v of vaultIncoming.values()) {
        const anyComp = [...v.comps.values()][0] as string;
        const mode = comp(anyComp).mode === "replace" ? "replace" : "merge";
        const plan = planVaultSet({
          dirRel: v.dirRel,
          pluginId: v.pluginId,
          incoming: v.files,
          target: readVaultDir(v.absDir),
          mode,
        });
        const saveDir = path.join(journal.dir, "vaults", String(vaultIdx++));
        await fsp.mkdir(saveDir, { recursive: true, mode: 0o700 });
        for (const [n, buf] of v.files)
          await fsp.writeFile(path.join(saveDir, n === ".key" ? "_key" : n), buf, { mode: 0o600 });
        await fsp.writeFile(
          path.join(saveDir, "meta.json"),
          JSON.stringify({
            dirRel: v.dirRel,
            pluginId: v.pluginId,
            absDir: v.absDir,
            names: [...v.files.keys()],
          }),
          { mode: 0o600 },
        );
        await fsp.mkdir(v.absDir, { recursive: true, mode: 0o700 });
        for (const n of v.files.keys())
          if (!plan.writes.has(n)) {
            const r = comp(v.comps.get(n) as string);
            r.keptTarget += 1;
            keptDests.add(path.join(v.absDir, n));
          }
        for (const [n, buf] of plan.writes) {
          const dest = path.join(v.absDir, n);
          const tmp = `${dest}.ib-import-${importId}`;
          await journalAppend(journal, { tmp }, false);
          await fsp.writeFile(tmp, buf, { mode: 0o600 });
          const r = comp(v.comps.get(n) ?? anyComp);
          await placeFile({
            tmp,
            d: { rel: `${v.dirRel}/${n}`, dest },
            finalHash: sha256Buf(buf),
            isDb: false,
            r,
            size: buf.length,
          });
          // A file the target had on its own (re-sealed) isn't one of the bundle's.
          if (!v.files.has(n)) {
            r.written -= 1;
            written -= 1;
          }
        }
        vaultPlans.push({ plan, absDir: v.absDir });
      }

      // A "moved to another PC" pause marker left here by an earlier move away
      // would keep the copier paused on the PC that now receives it back.
      if (manifest.infinitrade.present && selected.has("plugin-data")) {
        const ho = path.join(stateDir, "plugin-data", "infinitrade", "copier", "handoff.json");
        if (fs.existsSync(ho)) {
          await journalBackup(journal, ho, ops).catch(() => undefined);
          warnings.push(
            "infinitrade: this PC's “moved to another PC” pause was cleared (it is the active PC again)",
          );
        }
      }

      // Config last: machine keys from the target, channels move/copy, secrets, paths.
      if (incomingConfig && comp("config").mode !== "skip") {
        const cfgPath = path.join(stateDir, "infinibot.json");
        const current = (await readConfigFile(cfgPath)) ?? {};
        const mode = comp("config").mode;
        let next = (
          mode === "merge"
            ? mergeConfig(current, incomingConfig)
            : { ...(incomingConfig as Record<string, unknown>) }
        ) as Record<string, unknown>;
        for (const k of MACHINE_CONFIG_KEYS) {
          if (k in current) next[k] = (current as Record<string, unknown>)[k];
          else delete next[k];
        }
        // Where the bundle carries no secret, keep the target's own value (its API keys,
        // tokens) instead of dropping the key; bundle secrets (below) still win.
        keepTargetSecrets(next, current as Record<string, unknown>);
        const sec = mergeConfigSecrets(
          next,
          secretsReady && selected.has("secrets")
            ? secretCfg.filter((s) => !MACHINE_CONFIG_KEYS.includes(String(s.path[0]) as never))
            : null,
        );
        if (sec.dropped) {
          try {
            const { validateConfigObject } = await import("../config/validation.js");
            const fixed = repairRequiredSecrets(next, sec.droppedPaths, (c) => {
              const r = validateConfigObject(c);
              return r.ok ? { ok: true } : { ok: false, issues: r.issues };
            });
            if (fixed.length)
              warnings.push(`reconnect needed (secret not in the bundle): ${fixed.join(", ")}`);
          } catch {
            // schema unavailable: verification reports it
          }
        }
        if (sec.dropped)
          warnings.push(
            `${sec.dropped} config secret(s) not restored (no passphrase) — re-enter those keys on the target`,
          );
        const chans = (next.channels ?? {}) as Record<string, Record<string, unknown>>;
        for (const row of channelRows) {
          if (row.mode === "skip") delete chans[row.id];
          else if (row.mode === "copy" && chans[row.id])
            chans[row.id] = { ...chans[row.id], enabled: false };
        }
        // Trading plugins: config-level arming flags too.
        disarmed += disarmLive(
          (next.plugins as Record<string, unknown> | undefined)?.entries ?? {},
        );
        let text = JSON.stringify(next, null, 2);
        if (rewriter) {
          const rw = rewriter(text, true);
          if (rw.hits) {
            rewriteFiles += 1;
            rewriteHits += rw.hits;
            text = rw.text;
            next = JSON.parse(text) as Record<string, unknown>;
          }
        }
        if (text.includes(SECRET_PLACEHOLDER))
          throw new Error("internal: secret placeholder left in config");
        // Atomic: a crash can leave the old or the new config, never none / half.
        const cfgTmp = `${cfgPath}.ib-import-${importId}`;
        await fsp.writeFile(cfgTmp, text, { mode: 0o600 });
        if (!journal.backedUp.has(cfgPath)) await journalBackup(journal, cfgPath);
        await fsp.rename(cfgTmp, cfgPath);
        const cfgHash = crypto.createHash("sha256").update(text).digest("hex");
        // Checked at once: a running gateway may legitimately rewrite its config right
        // after (hot reload, plugin agent reconcile) — that's not a failed write.
        if ((await sha256File(cfgPath)) !== cfgHash)
          throw new Error("config checksum differs right after the atomic write");
        cfgVerifiedAt = Date.now();
        await journalDone(journal, cfgPath, cfgHash);
        expectedHash.set(cfgPath, cfgHash);
        writtenDest.add(cfgPath);
        comp("config").written += 1;
      }
      // mcp-servers.json secrets.
      const mcpPath = path.join(stateDir, "mcp-servers.json");
      if (mcpSecrets.length && writtenDest.has(mcpPath) && secretsReady) {
        const doc = JSON.parse(await fsp.readFile(mcpPath, "utf8")) as Record<string, unknown>;
        mergeConfigSecrets(doc, mcpSecrets);
        const text = JSON.stringify(doc, null, 2);
        await fsp.writeFile(`${mcpPath}.ib-import-${importId}`, text, { mode: 0o600 });
        await fsp.rename(`${mcpPath}.ib-import-${importId}`, mcpPath);
        expectedHash.set(mcpPath, crypto.createHash("sha256").update(text).digest("hex"));
      } else if (writtenDest.has(mcpPath)) {
        const doc = JSON.parse(await fsp.readFile(mcpPath, "utf8")) as Record<string, unknown>;
        mergeConfigSecrets(doc, null);
        const text = JSON.stringify(doc, null, 2);
        await fsp.writeFile(`${mcpPath}.ib-import-${importId}`, text);
        await fsp.rename(`${mcpPath}.ib-import-${importId}`, mcpPath);
        expectedHash.set(mcpPath, crypto.createHash("sha256").update(text).digest("hex"));
      }

      // Replace mode: remove target files of that component that aren't in the bundle.
      const incomingDest = new Set(
        allFiles.map((f) => destFor(f.p, rootTargets)?.dest).filter((x): x is string => Boolean(x)),
      );
      for (const f of target.files) {
        const r = compReports.get(f.component);
        if (!r || r.mode !== "replace" || f.component === "config") continue;
        if (f.secret && !secretsReady) continue;
        if (incomingDest.has(f.abs)) continue;
        // Written by this import (e.g. a target-only sealed file re-sealed under the moved key).
        if (writtenDest.has(f.abs)) continue;
        // A per-plugin bundle ("plugin-data:<id>") only replaces those plugins' data.
        if (pdOnly.length && f.component === "plugin-data") {
          const pid = pluginIdOfStatePath(f.rel);
          if (pid && !pdOnly.includes(pid)) continue;
        }
        await journalBackup(journal, f.abs);
        r.removed += 1;
      }

      // Memory: optionally drop mismatched indexes so they rebuild cleanly.
      if (reembed && opts.dropMismatchedMemoryIndex) {
        for (const m of manifest.memory) {
          const dest = path.join(stateDir, m.file);
          if (fs.existsSync(dest)) {
            await journalBackup(journal, dest);
            expectedHash.delete(dest);
          }
        }
      }

      // Plugins: re-download marketplace/paid plugins through the marketplace.
      if (selected.has("plugins") && installer) {
        for (const row of pluginRows) {
          if (row.check.how !== "marketplace" || !row.check.available) continue;
          if (row.check.needsEntitlement && !row.check.entitled) {
            row.error = row.check.reason ?? "licence needed";
            continue;
          }
          const res = await installer.install(row, { stateDir });
          row.installed = res.ok;
          if (!res.ok) row.error = res.error;
        }
      }

      // ── VERIFY ──
      const verifyChecks: Check[] = [];
      let hashFails = 0;
      const cfgFile = path.join(stateDir, "infinibot.json");
      for (const [dest, h] of expectedHash) {
        const got = await sha256File(dest);
        if (got !== h) {
          if (dest === cfgFile && cfgVerifiedAt && opts.allowRunning) {
            // Verified at write; the live gateway re-saved it since. Schema check below still gates.
            warnings.push(
              "config was re-saved by the running gateway after the import wrote (and verified) it",
            );
            continue;
          }
          hashFails += 1;
          warnings.push(`verify: ${dest} checksum differs after write`);
        }
      }
      for (const f of allFiles) {
        const d = destFor(f.p, rootTargets);
        if (!d) continue;
        const r = comp(f.c);
        if (r.mode === "skip") continue;
        if (expectedHash.has(d.dest) && fs.existsSync(d.dest)) r.verified += 1;
      }
      if (pendingDest.size) {
        const names = [...pendingDest.values()];
        verifyChecks.push({
          id: "in-use",
          label: "Files in use",
          status: "warn",
          detail: `${names.length} file(s) were in use by the running InfiniBot (${names.slice(0, 3).join(", ")}${names.length > 3 ? ", …" : ""}). Their verified copies are put in place when InfiniBot restarts (automatic).`,
        });
      }
      verifyChecks.push({
        id: "checksums",
        label: "Checksums after write",
        status: hashFails ? "fail" : "ok",
        detail: hashFails
          ? `${hashFails} file(s) differ`
          : `${expectedHash.size} file(s) match (manifest sha256, or the recorded hash after path rewrite / disarm)`,
      });

      // Config loads + agents present.
      const finalCfg = await readConfigFile(path.join(stateDir, "infinibot.json"));
      if (selected.has("config")) {
        let schemaDetail = "parsed";
        let schemaStatus: Check["status"] = finalCfg ? "ok" : "fail";
        if (finalCfg) {
          try {
            const { validateConfigObject } = await import("../config/validation.js");
            const v = validateConfigObject(finalCfg);
            // Was the SOURCE config valid? Then an invalid result is ours to fix → fail
            // (and roll back). An already-invalid source only gets a warning.
            let sourceValid = false;
            if (inspected.config) {
              const src = JSON.parse(JSON.stringify(inspected.config)) as Record<string, unknown>;
              const srcDrop = mergeConfigSecrets(src, null);
              repairRequiredSecrets(src, srcDrop.droppedPaths, (c) => {
                const r = validateConfigObject(c);
                return r.ok ? { ok: true } : { ok: false, issues: r.issues };
              });
              sourceValid = validateConfigObject(src).ok;
            }
            if (!v.ok) {
              schemaStatus = sourceValid ? "fail" : "warn";
              schemaDetail = `parsed; ${v.issues.length} schema note(s) (doctor migrates on start): ${v.issues
                .slice(0, 3)
                .map((i) => `${i.path}: ${i.message}`)
                .join("; ")}`;
            } else schemaDetail = "valid against this version's schema";
          } catch (err) {
            schemaStatus = "warn";
            schemaDetail = `parsed; schema check unavailable (${err instanceof Error ? err.message : String(err)})`;
          }
        }
        verifyChecks.push({
          id: "config",
          label: "Settings load",
          status: schemaStatus,
          detail: schemaDetail,
        });
        const agentIds = (
          (finalCfg?.agents as { list?: { id?: string }[] } | undefined)?.list ?? []
        )
          .map((a) => a.id)
          .filter(Boolean) as string[];
        const bundledAgentDirs = new Set(
          manifest.files
            .map((f) => /^data\/state\/agents\/([^/]+)\//.exec(f.p)?.[1])
            .filter(Boolean) as string[],
        );
        const missingAgents = agentIds.filter(
          (id) => bundledAgentDirs.has(id) && !fs.existsSync(path.join(stateDir, "agents", id)),
        );
        verifyChecks.push({
          id: "agents",
          label: "Agents load",
          status: missingAgents.length ? "fail" : "ok",
          detail: missingAgents.length
            ? `missing agent dirs: ${missingAgents.join(", ")}`
            : `${agentIds.length} configured agent(s), ${bundledAgentDirs.size} agent dir(s) present`,
        });
      }
      // Plugins enabled as on the source.
      if (selected.has("plugins")) {
        const entries =
          (finalCfg?.plugins as { entries?: Record<string, { enabled?: boolean }> } | undefined)
            ?.entries ?? {};
        const off = manifest.plugins.filter((p) => p.enabled && entries[p.id]?.enabled === false);
        const notInstalled = pluginRows.filter(
          (p) => p.check.how === "marketplace" && p.enabled && !p.installed,
        );
        verifyChecks.push({
          id: "plugins-enabled",
          label: "Plugins enabled",
          status: off.length ? "fail" : notInstalled.length ? "warn" : "ok",
          detail: off.length
            ? `disabled on target: ${off.map((p) => p.id).join(", ")}`
            : `${manifest.plugins.filter((p) => p.enabled).length} enabled as on the source${notInstalled.length ? `; still to download: ${notInstalled.map((p) => `${p.id}${p.error ? ` (${p.error})` : ""}`).join(", ")}` : ""}`,
        });
      }
      // A sample of sessions opens.
      const sessions = manifest.files.filter((f) =>
        /^data\/state\/agents\/[^/]+\/sessions\/[^/]+\.jsonl$/.test(f.p),
      );
      if (sessions.length && selected.has("agents")) {
        const sample = [
          sessions[0],
          sessions[Math.floor(sessions.length / 2)],
          sessions[sessions.length - 1],
        ].filter(Boolean) as ManifestFile[];
        let okN = 0;
        let lines = 0;
        const bad: string[] = [];
        for (const s of sample) {
          const d = destFor(s.p, rootTargets);
          if (!d) continue;
          try {
            const { createInterface } = await import("node:readline");
            const rl = createInterface({
              input: fs.createReadStream(d.dest, "utf8"),
              crlfDelay: Infinity,
            });
            for await (const line of rl) {
              if (!line.trim()) continue;
              JSON.parse(line);
              lines += 1;
            }
            okN += 1;
          } catch (err) {
            bad.push(`${d.rel}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        verifyChecks.push({
          id: "session",
          label: "Sample sessions open",
          status: bad.length ? "fail" : "ok",
          detail: bad.length
            ? bad.join("; ")
            : `${okN} session file(s), ${lines} message line(s) parsed`,
        });
      }
      // Infinitrade: identical apart from arming; nothing armed.
      let armedOnTarget = 0;
      let identical: boolean | null = null;
      if (manifest.infinitrade.present && selected.has("plugin-data")) {
        identical = true;
        for (const [p, srcDoc] of inspected.tradingDocs) {
          const d = destFor(p, rootTargets);
          if (!d || !fs.existsSync(d.dest)) continue;
          // Only files this import actually WROTE are compared. Kept (merge) or
          // skipped files are the target's own and are expected to differ.
          if (keptDests.has(d.dest) || !writtenDest.has(d.dest)) continue;
          try {
            const tgtDoc = JSON.parse(await fsp.readFile(d.dest, "utf8")) as unknown;
            armedOnTarget += countArmed(tgtDoc);
            // A structural merge holds both sides' records: it differs by design.
            if (mergedDests.has(d.dest)) continue;
            const a = rewriter ? JSON.parse(rewriter(JSON.stringify(srcDoc), true).text) : srcDoc;
            if (!isDeepStrictEqual(stripLiveState(a), stripLiveState(tgtDoc))) {
              identical = false;
              warnings.push(`infinitrade: ${d.rel} differs beyond the LIVE flags`);
            }
          } catch {
            // non-JSON
          }
        }
        verifyChecks.push({
          id: "infinitrade",
          label: "Infinitrade copier state",
          // Only LIVE arming on the target is fatal; a content mismatch is reported, not rolled back.
          status: armedOnTarget > 0 ? "fail" : identical ? "ok" : "warn",
          detail: `${inspected.tradingDocs.size} JSON file(s) ${identical ? "identical" : "DIFFER"} apart from arming; LIVE armed on target: ${armedOnTarget} (cleared ${disarmed} flag(s)) — re-arm with the typed phrase`,
        });
      }
      // Keyed secret sets: every file that opened on the source must open here.
      const vaultReports: VaultReport[] = [];
      for (const { plan, absDir } of vaultPlans) {
        const now = verifyVaultDir(absDir, plan.dirRel, plan.pluginId);
        const rows: VaultReport["files"] = plan.files.map((f) => {
          const dest = path.join(absDir, f.name);
          const onT = now.files.find((x) => x.name === f.name);
          return {
            name: f.name,
            label: vaultFileLabel(plan.pluginId, f.name),
            action: f.action,
            readableAtSource: f.readableAtSource,
            readableOnTarget: pendingDest.has(dest) ? null : Boolean(onT?.readable),
          };
        });
        const broken = rows.filter((x) => x.readableAtSource && x.readableOnTarget === false);
        const unreadable = rows.filter((x) => !x.readableAtSource);
        vaultReports.push({
          pluginId: plan.pluginId,
          dirRel: plan.dirRel,
          key: plan.key,
          ok: broken.length === 0,
          files: rows,
        });
        verifyChecks.push({
          id: `vault:${plan.pluginId}:${plan.dirRel}`,
          label: `${plan.pluginId} logins (${rows.map((x) => x.label).join(", ") || "key only"})`,
          // Not rolled back (the rest of the move is fine) but loud: transfer.vault.repair fixes it.
          status: broken.length ? "fail" : unreadable.length ? "warn" : "ok",
          detail: broken.length
            ? `CAN'T BE OPENED on this PC: ${broken.map((x) => x.label).join(", ")} — use "Fix logins" (transfer.vault.repair) to put the moved set in place`
            : `${rows.filter((x) => x.readableOnTarget).length}/${rows.length} sealed file(s) open with this PC's key (${plan.key === "incoming" ? "the moved key" : "this PC's own key — re-sealed"})${unreadable.length ? `; ${unreadable.map((x) => x.label).join(", ")} was already unreadable on the source` : ""}`,
        });
      }
      checks.push(...verifyChecks);
      const failed = verifyChecks.filter((c) => c.status === "fail" && !c.id.startsWith("vault:"));
      for (const r of compReports.values()) {
        if (r.mode === "skip") r.status = "skipped";
        else if (r.id === "plugins") {
          const dataOnly = pluginRows
            .filter((p) => !p.check.available && p.origin === "unknown")
            .map((p) => p.id);
          r.status = pluginRows.some(
            (p) => p.enabled && !p.check.available && p.origin !== "unknown",
          )
            ? "warn"
            : "ok";
          r.expected = pluginRows.length;
          r.verified = pluginRows.filter((p) => p.check.available).length;
          if (dataOnly.length)
            r.note = `${dataOnly.join(", ")}: no code on the source either; data restored`;
        } else if (r.written + r.same + r.keptTarget < r.expected) {
          r.status = r.id === "secrets" && !secretsReady ? "warn" : "fail";
          r.note = `${r.expected - (r.written + r.same + r.keptTarget)} file(s) not written`;
        } else if (r.keptTarget) {
          r.status = "warn";
          r.note = `${r.keptTarget} differing file(s) kept from the target (merge)${r.id === "plugin-data" && aside.some((a) => a.how === "kept") ? " — the incoming copies are saved: use “Use the incoming version” to switch" : ""}`;
        }
        if (r.merged)
          r.note = `${r.note ? `${r.note}; ` : ""}${r.merged} file(s) merged (records from both instances kept)`;
      }
      if (failed.length || [...compReports.values()].some((r) => r.status === "fail")) {
        throw new Error(
          `verification failed: ${[...failed.map((c) => `${c.label}: ${c.detail}`), ...[...compReports.values()].filter((r) => r.status === "fail").map((r) => `${r.label}: ${r.note}`)].join("; ")}`,
        );
      }
      if (pendingDest.size) {
        jstate.pending = pendingDest.size;
        await checkpoint("pending-restart");
      } else await checkpoint("done");
      await journalClose(journal);
      const rep = baseReport();
      rep.ok = true;
      if (pendingDest.size) {
        rep.restartRequired = true;
        rep.pendingFiles = [...pendingDest.values()].slice(0, 50);
        for (const c of compReports.values())
          if (c.pending)
            c.note = `${c.note ? `${c.note}; ` : ""}${c.pending} in use — put in place at the next restart`;
      }
      rep.rollbackDir = journal.dir;
      rep.components = [...compReports.values()];
      if (vaultReports.length) rep.vaults = vaultReports;
      if (aside.length) {
        await writeJsonDurable(path.join(journal.dir, "kept-incoming.json"), {
          v: 1,
          importId,
          files: aside,
        });
        rep.keptPluginData = groupAside(aside);
      }
      rep.infinitrade = {
        present: manifest.infinitrade.present,
        disarmedFlags: disarmed,
        armedOnTarget,
        stateIdentical: identical,
        note: manifest.infinitrade.present
          ? `copier state ${mergedDests.size ? "merged with this instance's" : identical ? "identical" : "imported"}; LIVE disarmed on this instance (${disarmed} flag(s) cleared) — re-arm with the typed phrase`
          : "not in bundle",
        sourcesInBundle: manifest.infinitrade.present ? manifest.infinitrade.sources : undefined,
        sourcesOnTarget: manifest.infinitrade.present
          ? countCopierSources(
              path.join(stateDir, "plugin-data", "infinitrade", "copier", "settings.json"),
            )
          : undefined,
      };
      rep.pathRewrites = { files: rewriteFiles, hits: rewriteHits, map };
      if (resuming)
        rep.checks.push({
          id: "resume",
          label: "Resumed interrupted import",
          status: "ok",
          detail: `continued ${importId} from its journal: ${resumedSkips} file(s) already written were kept (hash-checked), ${written - resumedSkips} written now`,
        });
      rep.warnings = [...rep.warnings, ...warnings];
      rep.durationMs = Date.now() - started;
      await fsp.writeFile(path.join(journal.dir, "report.json"), JSON.stringify(rep, null, 2));
      return rep;
    } catch (err) {
      if (err instanceof SimulatedCrashError) {
        // Like a real crash: journal stays "applying", nothing is rolled back.
        await checkpoint().catch(() => undefined);
        await journalClose(journal);
        throw err;
      }
      await journalClose(journal);
      // Clean temp files of this import, then roll back everything we touched.
      const rb = await rollbackJournal(journal.dir);
      const rep = baseReport();
      rep.ok = false;
      rep.rolledBack = true;
      rep.rollbackDir = journal.dir;
      rep.components = [...compReports.values()];
      rep.error = `${err instanceof Error ? err.message : String(err)} — rolled back (${rb.restored} restored, ${rb.removed} removed)`;
      rep.warnings = [...rep.warnings, ...warnings];
      rep.durationMs = Date.now() - started;
      await fsp
        .writeFile(path.join(journal.dir, "report.json"), JSON.stringify(rep, null, 2))
        .catch(() => undefined);
      return rep;
    }
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Fill placeholders from the target's existing config at the same path. */
export function keepTargetSecrets(
  next: Record<string, unknown>,
  current: Record<string, unknown>,
): number {
  let kept = 0;
  const walk = (node: unknown, cur: unknown) => {
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const c = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[k] : undefined;
      if (v === SECRET_PLACEHOLDER) {
        if (c !== undefined && c !== SECRET_PLACEHOLDER && c !== null) {
          (node as Record<string, unknown>)[k] = c;
          kept += 1;
        }
      } else walk(v, c);
    }
  };
  walk(next, current);
  return kept;
}

/** Every component row ✓? (for the completeness report). */
export function isComplete(rep: ImportReport): boolean {
  return rep.ok && rep.components.every((c) => c.status === "ok" || c.status === "skipped");
}

// ── boot recovery ────────────────────────────────────────────────────────────

export type RecoveryResult = {
  importId: string;
  action: "resumed" | "rolled-back" | "failed";
  detail: string;
  report?: ImportReport;
  meta?: Record<string, string>;
};

/** Imports whose journal says "applying" (the process died mid-import). */
export async function findIncompleteImports(
  stateDir: string,
): Promise<{ dir: string; state: ImportJournalState }[]> {
  const root = path.join(stateDir, "transfer", "rollback");
  const out: { dir: string; state: ImportJournalState }[] = [];
  let names: string[] = [];
  try {
    names = await fsp.readdir(root);
  } catch {
    return out;
  }
  for (const n of names.sort()) {
    const dir = path.join(root, n);
    if (fs.existsSync(path.join(dir, "ROLLED_BACK"))) continue;
    const st = await readImportState(dir);
    if (st?.status === "applying") out.push({ dir, state: st });
  }
  return out;
}

/**
 * Run before the gateway loads its config. Every import left incomplete is
 * either RESUMED (bundle still on disk, no passphrase needed, < 2 boot attempts)
 * or ROLLED BACK to the target's original files. Never leaves a half import.
 *
 * mode: "auto" (default) resume when possible else roll back; "rollback" always
 * roll back. Env INFINIBOT_TRANSFER_BOOT_RECOVERY=auto|rollback|off.
 */
export async function recoverIncompleteImports(
  stateDir: string,
  opts: {
    mode?: "auto" | "rollback";
    log?: (m: string) => void;
    importOverrides?: Partial<ImportOptions>;
  } = {},
): Promise<RecoveryResult[]> {
  const envMode = process.env.INFINIBOT_TRANSFER_BOOT_RECOVERY?.trim();
  if (envMode === "off") return [];
  const mode = opts.mode ?? (envMode === "rollback" ? "rollback" : "auto");
  const log = opts.log ?? (() => undefined);
  const results: RecoveryResult[] = [];
  for (const { dir, state } of await findIncompleteImports(stateDir)) {
    const id = state.importId;
    let why = "";
    const bundleOk =
      fs.existsSync(state.bundlePath) && fs.statSync(state.bundlePath).size === state.bundleSize;
    if (mode === "rollback") why = "boot recovery set to roll back";
    else if (!bundleOk) why = "the bundle is no longer on disk";
    else if (state.needsPassphrase) why = "the bundle's secrets need the passphrase (never stored)";
    else if ((state.attempts ?? 0) >= 2) why = `resume already tried ${state.attempts}× at boot`;
    if (!why) {
      await writeJsonDurable(path.join(dir, "state.json"), {
        ...state,
        attempts: (state.attempts ?? 0) + 1,
        updatedAt: new Date().toISOString(),
      });
      log(
        `transfer: resuming interrupted import ${id} (${state.written}/${state.total} files written before the stop)`,
      );
      try {
        const report = await importBundle({
          bundlePath: state.bundlePath,
          stateDir,
          homeDir: state.homeDir,
          ...state.options,
          allowRunning: true,
          resumeImportId: id,
          ...opts.importOverrides,
        });
        results.push({
          importId: id,
          action: report.ok ? "resumed" : "rolled-back",
          detail: report.ok
            ? `resumed and verified (${report.checks.find((c) => c.id === "resume")?.detail ?? "ok"})`
            : `resume failed verification and was rolled back: ${report.error ?? ""}`,
          report,
          meta: state.meta,
        });
        log(
          `transfer: ${id} ${report.ok ? "resumed + verified" : `rolled back (${report.error})`}`,
        );
        continue;
      } catch (err) {
        why = `resume threw: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    try {
      const rb = await rollbackJournal(dir);
      const detail = `rolled back (${why}): ${rb.restored} restored, ${rb.removed} removed, ${rb.untouched} untouched`;
      log(`transfer: ${id} ${detail}`);
      results.push({ importId: id, action: "rolled-back", detail, meta: state.meta });
    } catch (err) {
      const detail = `rollback failed: ${err instanceof Error ? err.message : String(err)}`;
      log(`transfer: ${id} ${detail}`);
      results.push({ importId: id, action: "failed", detail, meta: state.meta });
    }
  }
  return results;
}

// ── files that were locked during an import (Windows) ────────────────────────

export type PendingApplyResult = {
  importId: string;
  applied: number;
  remaining: number;
  errors: string[];
  meta?: Record<string, string>;
};

/** Imports that finished except for locked files (status pending-restart). */
export async function hasPendingImports(stateDir: string): Promise<boolean> {
  const root = path.join(stateDir, "transfer", "rollback");
  let names: string[] = [];
  try {
    names = await fsp.readdir(root);
  } catch {
    return false;
  }
  for (const n of names) {
    if (fs.existsSync(path.join(root, n, "ROLLED_BACK"))) continue;
    if ((await readImportState(path.join(root, n)))?.status === "pending-restart") return true;
  }
  return false;
}

/**
 * Put the parked copies of locked files in place. Run at process start BEFORE
 * anything opens them (gateway run, before the config is read) and on an
 * in-process restart. Each original is journalled first (so "undo import"
 * still restores it), stale SQLite -wal/-shm are moved aside with the DB, and
 * every file is hash-checked after the move. A file that is STILL locked stays
 * parked; the caller restarts the process (GATEWAY_RESTART_EXIT_CODE).
 */
export async function applyPendingImports(
  stateDir: string,
  opts: { fsOps?: Partial<FsOps>; lockRetryDelaysMs?: number[]; log?: (m: string) => void } = {},
): Promise<PendingApplyResult[]> {
  const ops: FsOps = { ...realFsOps, ...opts.fsOps };
  const delays = opts.lockRetryDelaysMs ?? DEFAULT_LOCK_DELAYS;
  const log = opts.log ?? (() => undefined);
  const root = path.join(stateDir, "transfer", "rollback");
  const out: PendingApplyResult[] = [];
  let names: string[] = [];
  try {
    names = (await fsp.readdir(root)).sort();
  } catch {
    return out;
  }
  for (const n of names) {
    const dir = path.join(root, n);
    if (fs.existsSync(path.join(dir, "ROLLED_BACK"))) continue;
    const st = await readImportState(dir);
    if (st?.status !== "pending-restart") continue;
    const lines = await readJournalLines(dir);
    const applied = new Set(
      lines.filter((r) => typeof r.applied === "string").map((r) => r.applied as string),
    );
    // Latest parked copy per destination.
    const todo = new Map<string, { src: string; h: string; rel: string; sqlite: boolean }>();
    for (const r of lines)
      if (typeof r.pending === "string" && typeof r.src === "string" && typeof r.h === "string")
        todo.set(r.pending, {
          src: r.src,
          h: r.h,
          rel: typeof r.rel === "string" ? r.rel : path.basename(r.pending),
          sqlite: r.sqlite === true,
        });
    const res: PendingApplyResult = {
      importId: st.importId,
      applied: 0,
      remaining: 0,
      errors: [],
      meta: st.meta,
    };
    const j = await openJournal(stateDir, st.importId, true);
    try {
      for (const [dest, p] of todo) {
        if (applied.has(dest)) continue;
        if (!fs.existsSync(p.src)) {
          if ((await sha256File(dest)) === p.h) {
            await journalAppend(j, { applied: dest, h: p.h }, true);
            res.applied += 1;
          } else {
            res.remaining += 1;
            res.errors.push(`${p.rel}: the parked copy is missing`);
          }
          continue;
        }
        try {
          await retryLocked(async () => {
            // Back up the original once; a lock-failed earlier record never moved it.
            if (originalSaved(await readJournalLines(dir), dest))
              await ops.rm(dest, { force: true });
            else await journalBackup(j, dest, ops);
            if (p.sqlite) for (const sib of sqliteSiblings(dest)) await journalBackup(j, sib, ops);
            await fsp.mkdir(path.dirname(dest), { recursive: true });
            await moveFile(ops, p.src, dest);
          }, delays);
          const got = await sha256File(dest);
          if (got !== p.h) {
            res.remaining += 1;
            res.errors.push(`${p.rel}: checksum differs after the move`);
            continue;
          }
          await journalAppend(j, { applied: dest, h: p.h }, true);
          res.applied += 1;
          log(`transfer: ${st.importId} put ${p.rel} in place (it was in use during the import)`);
        } catch (err) {
          res.remaining += 1;
          res.errors.push(`${p.rel}: ${(err as NodeJS.ErrnoException)?.code ?? String(err)}`);
        }
      }
    } finally {
      await journalClose(j);
    }
    await writeJsonDurable(path.join(dir, "state.json"), {
      ...st,
      status: res.remaining ? "pending-restart" : "done",
      pending: res.remaining,
      attempts: (st.attempts ?? 0) + (res.remaining ? 1 : 0),
      updatedAt: new Date().toISOString(),
    });
    if (!res.remaining) {
      // The saved report now says the import is complete.
      try {
        const rp = path.join(dir, "report.json");
        const rep = JSON.parse(await fsp.readFile(rp, "utf8")) as ImportReport;
        rep.restartRequired = false;
        const c = rep.checks.find((x) => x.id === "in-use");
        if (c) {
          c.status = "ok";
          c.detail = `${res.applied} file(s) that were in use were put in place at the restart and hash-checked`;
        }
        await fsp.writeFile(rp, JSON.stringify(rep, null, 2));
      } catch {
        // no report (CLI import) — fine
      }
      log(
        `transfer: ${st.importId} complete — ${res.applied} file(s) that were in use are now in place`,
      );
    } else
      log(
        `transfer: ${st.importId} still has ${res.remaining} file(s) in use: ${res.errors.join("; ")}`,
      );
    out.push(res);
  }
  return out;
}

// ── plugin data kept from the target: "Use the incoming version" ─────────────

type AsideEntry = {
  dest: string;
  rel: string;
  pluginId: string;
  file: string;
  h: string;
  how: "kept" | "merged";
  reason: string;
  notes?: string[];
  appliedAt?: string;
  appliedBy?: string;
};

function groupAside(entries: AsideEntry[]): KeptPluginData[] {
  const by = new Map<string, KeptPluginData>();
  for (const e of entries) {
    let g = by.get(e.pluginId);
    if (!g) by.set(e.pluginId, (g = { pluginId: e.pluginId, files: [] }));
    g.files.push({
      rel: e.rel,
      how: e.how,
      reason: e.reason,
      ...(e.notes?.length ? { notes: e.notes } : {}),
      ...(e.appliedAt ? { appliedAt: e.appliedAt } : {}),
    });
  }
  return [...by.values()];
}

/** What an import kept/merged from the target, with the incoming copies still available. */
export async function readKeptPluginData(
  stateDir: string,
  importId: string,
): Promise<KeptPluginData[]> {
  if (!/^imp-[\w-]+$/.test(importId)) throw new Error(`bad import id: ${importId}`);
  try {
    const doc = JSON.parse(
      await fsp.readFile(
        path.join(journalDirFor(stateDir, importId), "kept-incoming.json"),
        "utf8",
      ),
    ) as { files?: AsideEntry[] };
    return groupAside(doc.files ?? []);
  } catch {
    return [];
  }
}

export type UseIncomingResult = {
  ok: boolean;
  /** The journal of this re-apply (undo it like any import). */
  importId: string;
  sourceImportId: string;
  applied: { pluginId: string; rel: string }[];
  skipped: { rel: string; reason: string }[];
  armedOnTarget: number;
  rollbackDir: string | null;
  error?: string;
};

/**
 * Put the incoming copies an import set aside (kept or merged plugin data) in
 * place, replacing this instance's files. Journalled like an import: undo with
 * rollbackJournal / transfer.rollback on the returned importId. The copies were
 * already path-rewritten and LIVE-disarmed when they were set aside; this checks
 * again that nothing arrives armed.
 */
export async function useIncomingPluginData(opts: {
  stateDir: string;
  importId: string;
  pluginId?: string;
  /** State-relative paths (plugin-data/<id>/…); default every file of pluginId (or all). */
  files?: string[];
  fsOps?: Partial<FsOps>;
}): Promise<UseIncomingResult> {
  const stateDir = path.resolve(opts.stateDir);
  if (!/^imp-[\w-]+$/.test(opts.importId)) throw new Error(`bad import id: ${opts.importId}`);
  const srcDir = journalDirFor(stateDir, opts.importId);
  if (fs.existsSync(path.join(srcDir, "ROLLED_BACK")))
    throw new Error(`import ${opts.importId} was undone — its incoming copies no longer apply`);
  const keptFile = path.join(srcDir, "kept-incoming.json");
  let doc: { v: number; importId: string; files: AsideEntry[] };
  try {
    doc = JSON.parse(await fsp.readFile(keptFile, "utf8")) as typeof doc;
  } catch {
    throw new Error(`import ${opts.importId} kept no plugin data from this instance`);
  }
  const want = doc.files.filter(
    (e) =>
      (!opts.pluginId || e.pluginId === opts.pluginId) &&
      (!opts.files?.length || opts.files.includes(e.rel)),
  );
  if (!want.length) throw new Error("no matching kept files");
  const importId = `imp-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-use-${crypto.randomBytes(3).toString("hex")}`;
  const journal = await openJournal(stateDir, importId, false);
  const ops: FsOps = { ...realFsOps, ...opts.fsOps };
  const statePath = path.join(journal.dir, "state.json");
  const now = new Date().toISOString();
  await writeJsonDurable(statePath, {
    v: 1,
    importId,
    status: "applying",
    bundlePath: "",
    bundleSize: 0,
    stateDir,
    homeDir: os.homedir(),
    startedAt: now,
    updatedAt: now,
    needsPassphrase: false,
    options: {},
    meta: { kind: "use-incoming", sourceImportId: opts.importId },
    written: 0,
    total: want.length,
    attempts: 0,
  } satisfies ImportJournalState);
  const applied: UseIncomingResult["applied"] = [];
  const skipped: UseIncomingResult["skipped"] = [];
  let armed = 0;
  let srcReport: Partial<ImportReport> | null = null;
  try {
    srcReport = JSON.parse(
      await fsp.readFile(path.join(srcDir, "report.json"), "utf8"),
    ) as ImportReport;
  } catch {
    // no report
  }
  try {
    for (const e of want) {
      if ((await sha256File(e.file)) !== e.h) {
        skipped.push({ rel: e.rel, reason: "the saved incoming copy is missing or changed" });
        continue;
      }
      await fsp.mkdir(path.dirname(e.dest), { recursive: true });
      const tmp = `${e.dest}.ib-import-${importId}`;
      await journalAppend(journal, { tmp }, false);
      await fsp.copyFile(e.file, tmp);
      await retryLocked(async () => {
        if (!journal.backedUp.has(e.dest)) {
          await journalBackup(journal, e.dest, ops);
          journal.backedUp.add(e.dest);
        } else await ops.rm(e.dest, { force: true });
        await moveFile(ops, tmp, e.dest);
      });
      await journalDone(journal, e.dest, e.h);
      if ((await sha256File(e.dest)) !== e.h)
        throw new Error(`${e.rel}: checksum differs right after the write`);
      if (isTradingDoc(`data/state/${e.rel}`)) {
        try {
          armed += countArmed(JSON.parse(await fsp.readFile(e.dest, "utf8")));
        } catch {
          // not JSON
        }
      }
      applied.push({ pluginId: e.pluginId, rel: e.rel });
    }
    if (armed > 0) throw new Error(`LIVE armed on target after the re-apply: ${armed}`);
    if (!applied.length) throw new Error(skipped.map((s) => `${s.rel}: ${s.reason}`).join("; "));
    const at = new Date().toISOString();
    for (const e of doc.files)
      if (applied.some((a) => a.rel === e.rel)) {
        e.appliedAt = at;
        e.appliedBy = importId;
      }
    await writeJsonDurable(keptFile, doc);
    if (srcReport) {
      srcReport.keptPluginData = groupAside(doc.files);
      await fsp
        .writeFile(path.join(srcDir, "report.json"), JSON.stringify(srcReport, null, 2))
        .catch(() => undefined);
    }
    await writeJsonDurable(statePath, {
      ...(JSON.parse(await fsp.readFile(statePath, "utf8")) as object),
      status: "done",
      written: applied.length,
      updatedAt: at,
    });
    await journalClose(journal);
    const rep = {
      importId,
      ok: true,
      rolledBack: false,
      dryRun: false,
      error: null,
      source: srcReport?.source ?? null,
      kind: "use-incoming",
      sourceImportId: opts.importId,
      applied,
      skipped,
      checks: [
        {
          id: "use-incoming",
          label: "Use the incoming version",
          status: skipped.length ? "warn" : "ok",
          detail: `${applied.length} file(s) from import ${opts.importId} replaced this instance's copy${skipped.length ? `; ${skipped.length} skipped` : ""}; LIVE armed: 0`,
        },
      ],
      components: [],
    };
    await fsp.writeFile(path.join(journal.dir, "report.json"), JSON.stringify(rep, null, 2));
    return {
      ok: true,
      importId,
      sourceImportId: opts.importId,
      applied,
      skipped,
      armedOnTarget: 0,
      rollbackDir: journal.dir,
    };
  } catch (err) {
    await journalClose(journal);
    await rollbackJournal(journal.dir).catch(() => undefined);
    const msg = err instanceof Error ? err.message : String(err);
    await fsp
      .writeFile(
        path.join(journal.dir, "report.json"),
        JSON.stringify({ importId, ok: false, rolledBack: true, error: msg }, null, 2),
      )
      .catch(() => undefined);
    return {
      ok: false,
      importId,
      sourceImportId: opts.importId,
      applied: [],
      skipped,
      armedOnTarget: armed,
      rollbackDir: journal.dir,
      error: `${msg} — rolled back`,
    };
  }
}
