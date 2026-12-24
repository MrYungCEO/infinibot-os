/**
 * Write a .ibbundle: gzip(tar(
 *   ibbundle.json            header (format, version, bundle id, selection)
 *   data/<root>/<rel>…       plaintext component files (config redacted)
 *   secrets.enc              optional, IBENC1(tar(secrets-manifest.json + s/<root>/<rel>…))
 *   manifest.json            full manifest with sha256 of every entry (written last)
 * )). Constant memory: every file is streamed; SQLite DBs are snapshotted with
 * the online backup API so a running gateway still yields a consistent copy.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createGzip } from "node:zlib";
import { createRequire } from "node:module";

import { COMPONENTS, PRESETS } from "./components.js";
import { encryptStream, sha256 } from "./crypto.js";
import { scanInstance, type InstanceScan, type ScannedFile, readJsonSafe } from "./inventory.js";
import { TarWriter } from "./tar.js";
import { splitConfigSecrets, type ConfigSecret } from "./transform.js";
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  HEADER_ENTRY,
  MANIFEST_ENTRY,
  SECRETS_ENTRY,
  type BundleManifest,
  type ManifestFile,
  type ProgressEvent,
  type SecretsManifest,
} from "./types.js";

const require = createRequire(import.meta.url);

export type ExportOptions = {
  stateDir: string;
  homeDir?: string;
  outPath?: string;
  /** Component ids or a preset name ("full", "essentials", "settings-only"). */
  components?: string[] | string;
  passphrase?: string;
  dryRun?: boolean;
  /** Dry run: also hash every file (slower; proves readability). */
  hash?: boolean;
  workspaceDirs?: { key: string; path: string; agentIds?: string[] }[];
  bundledPluginsDir?: string | null;
  instanceKind?: "local" | "desktop" | "cloud";
  tenantId?: string | null;
  infinibotVersion?: string | null;
  onProgress?: (e: ProgressEvent) => void;
  /** Test hook: throw after N files to exercise cleanup. */
  failAfterFiles?: number;
};

export type ExportResult = {
  manifest: BundleManifest;
  outPath: string | null;
  bytes: number;
  dryRun: boolean;
};

export function resolveSelection(input: string[] | string | undefined): string[] {
  if (!input || (Array.isArray(input) && input.length === 0)) return PRESETS.full;
  const list = Array.isArray(input) ? input : input.split(",");
  const out = new Set<string>();
  for (const raw of list) {
    const id = raw.trim();
    if (!id) continue;
    if (PRESETS[id]) PRESETS[id].forEach((x) => out.add(x));
    // Per-plugin data: "plugin-data:infinitrade" carries only that plugin's data.
    else if (/^plugin-data:[\w.-]+$/.test(id)) {
      out.add("plugin-data");
      out.add(id);
    } else if (COMPONENTS.some((c) => c.id === id && c.class !== "machine")) out.add(id);
    else
      throw new Error(
        `unknown component "${id}" (known: ${Object.keys(PRESETS).join(", ")}, ${COMPONENTS.filter(
          (c) => c.class !== "machine",
        )
          .map((c) => c.id)
          .join(", ")})`,
      );
  }
  // Plugin data without the plugin list can't be re-linked, and vice versa.
  if (out.has("plugin-data")) out.add("plugins");
  return [...out];
}

/** Plugin ids limited by "plugin-data:<id>" entries (empty = every plugin). */
export function pluginDataOnly(selection: string[]): string[] {
  return selection
    .filter((s) => s.startsWith("plugin-data:"))
    .map((s) => s.slice("plugin-data:".length));
}

export function pluginIdOfStatePath(rel: string): string | null {
  const m = /^(?:users\/[^/]+\/)?plugin-data\/([^/]+)\//.exec(rel);
  return m ? (m[1] as string) : null;
}

function isSqliteFile(abs: string, rel: string): boolean {
  if (!/\.(db|sqlite|sqlite3)$/i.test(rel)) return false;
  try {
    const fd = fs.openSync(abs, "r");
    const buf = Buffer.alloc(16);
    fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    return buf.toString("latin1") === "SQLite format 3\0";
  } catch {
    return false;
  }
}

/** Consistent snapshot of a (possibly live, WAL-mode) SQLite DB. */
async function snapshotSqlite(abs: string, dest: string): Promise<"backup" | "copy"> {
  try {
    const sqlite = require("node:sqlite") as typeof import("node:sqlite");
    const backup = (sqlite as unknown as { backup?: (db: unknown, p: string) => Promise<number> })
      .backup;
    if (typeof backup === "function") {
      const db = new sqlite.DatabaseSync(abs, { readOnly: true });
      try {
        await backup(db, dest);
      } finally {
        db.close();
      }
      return "backup";
    }
    const db = new sqlite.DatabaseSync(abs, { readOnly: true });
    try {
      db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    } finally {
      db.close();
    }
    return "backup";
  } catch {
    // node:sqlite unavailable (Node < 22.5) or the DB is locked/corrupt:
    // fall back to a raw copy (WAL not folded in — reported as a warning).
    await fsp.copyFile(abs, dest);
    return "copy";
  }
}

async function* fileChunks(abs: string): AsyncGenerator<Buffer> {
  const stream = fs.createReadStream(abs, { highWaterMark: 1024 * 1024 });
  for await (const chunk of stream) yield chunk as Buffer;
}

async function* bufferChunks(buf: Buffer): AsyncGenerator<Buffer> {
  yield buf;
}

type Prepared = {
  size: number;
  chunks: () => AsyncGenerator<Buffer>;
  kind: ManifestFile["k"];
  cleanup?: () => Promise<void>;
};

async function prepareFile(
  f: ScannedFile,
  tmpDir: string,
  warnings: string[],
  sink: { configSecrets: ConfigSecret[]; mcpSecrets: ConfigSecret[] },
): Promise<Prepared> {
  if (f.root === "state" && f.rel === "infinibot.json") {
    const raw = await fsp.readFile(f.abs, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const JSON5 = (await import("json5")).default;
      parsed = JSON5.parse(raw);
    }
    const { redacted, secrets } = splitConfigSecrets(parsed);
    sink.configSecrets.push(...secrets);
    const buf = Buffer.from(JSON.stringify(redacted, null, 2));
    return { size: buf.length, chunks: () => bufferChunks(buf), kind: "config" };
  }
  if (f.root === "state" && f.rel === "mcp-servers.json") {
    const parsed = readJsonSafe(f.abs);
    if (parsed) {
      const { redacted, secrets } = splitConfigSecrets(parsed);
      sink.mcpSecrets.push(...secrets);
      const buf = Buffer.from(JSON.stringify(redacted, null, 2));
      return { size: buf.length, chunks: () => bufferChunks(buf), kind: "config" };
    }
  }
  if (isSqliteFile(f.abs, f.rel)) {
    const dest = path.join(tmpDir, `${crypto.randomUUID()}.sqlite`);
    const how = await snapshotSqlite(f.abs, dest);
    if (how === "copy") warnings.push(`${f.rel}: raw copy (no online backup available)`);
    const st = await fsp.stat(dest);
    return {
      size: st.size,
      chunks: () => fileChunks(dest),
      kind: "sqlite",
      cleanup: () => fsp.rm(dest, { force: true }),
    };
  }
  // Plain file: size taken at open time; the tar writer pads/truncates if the
  // file changes mid-read so the archive stays valid (hash = what was stored).
  const st = await fsp.stat(f.abs);
  return { size: st.size, chunks: () => fileChunks(f.abs), kind: "file" };
}

function bundlePath(root: string, rel: string, secret: boolean): string {
  return `${secret ? "s" : "data"}/${root}/${rel}`;
}

export function buildManifestSkeleton(
  scan: InstanceScan,
  selection: string[],
  opts: Pick<ExportOptions, "instanceKind" | "tenantId" | "infinibotVersion">,
): BundleManifest {
  const cfgMeta = (scan.config?.meta ?? {}) as { lastTouchedVersion?: string };
  return {
    format: BUNDLE_FORMAT,
    formatVersion: BUNDLE_FORMAT_VERSION,
    bundleId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    source: {
      infinibotVersion: opts.infinibotVersion ?? null,
      platform: process.platform,
      instanceKind: opts.instanceKind ?? (process.env.FLEET_TENANT_ID ? "cloud" : "local"),
      tenantId: opts.tenantId ?? process.env.FLEET_TENANT_ID ?? null,
      stateDir: scan.stateDir,
      homeDir: scan.homeDir,
    },
    schemaVersions: { config: cfgMeta.lastTouchedVersion ?? null, inventory: 1 },
    selection,
    roots: scan.roots,
    components: scan.components.map((c) => ({
      ...c,
      included: c.class !== "machine" && selection.includes(c.id),
    })),
    files: [],
    secrets: { encrypted: false, files: 0, bytes: 0, configSecrets: 0 },
    plugins: scan.plugins,
    channels: scan.channels,
    memory: [],
    infinitrade: scan.infinitrade,
    skipped: { machine: scan.skipped },
    uncovered: scan.uncovered,
    totals: { files: 0, bytes: 0 },
    warnings: [...scan.warnings],
  };
}

function readMemoryMeta(scan: InstanceScan): BundleManifest["memory"] {
  const out: BundleManifest["memory"] = [];
  for (const f of scan.files) {
    if (f.component !== "memory" || !/\.sqlite$/.test(f.rel)) continue;
    try {
      const sqlite = require("node:sqlite") as typeof import("node:sqlite");
      const db = new sqlite.DatabaseSync(f.abs, { readOnly: true });
      try {
        const row = db
          .prepare("SELECT value FROM meta WHERE key = ?")
          .get("memory_index_meta_v1") as { value?: string } | undefined;
        const meta = row?.value
          ? (JSON.parse(row.value) as { provider?: string; model?: string; vectorDims?: number })
          : null;
        out.push({
          file: f.rel,
          provider: meta?.provider ?? null,
          model: meta?.model ?? null,
          dims: meta?.vectorDims ?? null,
        });
      } finally {
        db.close();
      }
    } catch {
      out.push({ file: f.rel, provider: null, model: null, dims: null });
    }
  }
  return out;
}

export async function exportBundle(opts: ExportOptions): Promise<ExportResult> {
  const selection = resolveSelection(opts.components);
  const scan = await scanInstance({
    stateDir: opts.stateDir,
    homeDir: opts.homeDir,
    workspaceDirs: opts.workspaceDirs,
    bundledPluginsDir: opts.bundledPluginsDir,
    includeWorkspaces: selection.includes("workspace"),
  });
  const manifest = buildManifestSkeleton(scan, selection, opts);
  manifest.memory = selection.includes("memory") ? readMemoryMeta(scan) : [];
  const wantSecrets = selection.includes("secrets");
  const pdOnly = pluginDataOnly(selection);
  const pdAllowed = (f: { rel: string; root: string }) => {
    if (!pdOnly.length || f.root !== "state") return true;
    const id = pluginIdOfStatePath(f.rel);
    return id === null || pdOnly.includes(id);
  };
  const chosen = scan.files.filter(
    (f) =>
      pdAllowed(f) &&
      (f.secret ? wantSecrets && Boolean(opts.passphrase) : selection.includes(f.component)),
  );
  const secretFiles = scan.files.filter((f) => f.secret && wantSecrets);
  if (wantSecrets && !opts.passphrase) {
    manifest.secrets.skippedReason = "no passphrase — secrets are never written unencrypted";
    manifest.secrets.files = 0;
    manifest.warnings.push(
      `${secretFiles.length} secret file(s) + config secrets NOT exported: set a passphrase to include them (encrypted)`,
    );
  }
  const plain = chosen.filter((f) => !f.secret);
  const secret = chosen.filter((f) => f.secret);
  const totalBytes = chosen.reduce((a, f) => a + f.size, 0);

  if (opts.dryRun) {
    for (const f of plain) {
      manifest.files.push({
        p: bundlePath(f.root, f.rel, false),
        c: f.component,
        s: f.size,
        h: opts.hash ? sha256(await fsp.readFile(f.abs)) : "",
      });
    }
    // Count config secrets without keeping them.
    if (scan.config)
      manifest.secrets.configSecrets = splitConfigSecrets(scan.config).secrets.length;
    manifest.secrets.files = opts.passphrase ? secret.length : 0;
    manifest.secrets.bytes = secret.reduce((a, f) => a + f.size, 0);
    manifest.secrets.encrypted = Boolean(opts.passphrase) && wantSecrets;
    manifest.totals = { files: manifest.files.length + manifest.secrets.files, bytes: totalBytes };
    return { manifest, outPath: null, bytes: 0, dryRun: true };
  }

  const outPath = path.resolve(
    opts.outPath ??
      path.join(
        process.cwd(),
        `infinibot-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.ibbundle`,
      ),
  );
  await fsp.mkdir(path.dirname(outPath), { recursive: true });
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "ib-export-"));
  const partPath = `${outPath}.part`;
  const sink = { configSecrets: [] as ConfigSecret[], mcpSecrets: [] as ConfigSecret[] };
  const out = fs.createWriteStream(partPath);
  const gzip = createGzip({ level: 6 });
  gzip.pipe(out);
  const outDone = new Promise<void>((resolve, reject) => {
    out.on("finish", () => resolve());
    out.on("error", reject);
    gzip.on("error", reject);
  });
  const tar = new TarWriter(gzip);
  let done = 0;
  let doneBytes = 0;
  const progress = (file?: string) =>
    opts.onProgress?.({
      phase: "export",
      done,
      total: chosen.length,
      bytes: doneBytes,
      totalBytes,
      file,
    });
  try {
    await tar.addBuffer(
      HEADER_ENTRY,
      Buffer.from(
        JSON.stringify(
          {
            format: BUNDLE_FORMAT,
            formatVersion: BUNDLE_FORMAT_VERSION,
            bundleId: manifest.bundleId,
            createdAt: manifest.createdAt,
            selection,
            source: manifest.source,
            encryptedSecrets: Boolean(opts.passphrase) && wantSecrets,
          },
          null,
          2,
        ),
      ),
    );
    for (const f of plain) {
      if (opts.failAfterFiles !== undefined && done >= opts.failAfterFiles) {
        throw new Error("export aborted (test hook)");
      }
      let prep: Prepared;
      try {
        prep = await prepareFile(f, tmpDir, manifest.warnings, sink);
      } catch (err) {
        manifest.warnings.push(
          `${f.rel}: unreadable, skipped (${err instanceof Error ? err.message : String(err)})`,
        );
        continue;
      }
      const hash = crypto.createHash("sha256");
      const name = bundlePath(f.root, f.rel, false);
      const r = await tar.addStream(name, prep.size, prep.chunks(), {
        onChunk: (b) => hash.update(b),
      });
      if (r.short) manifest.warnings.push(`${f.rel}: shrank while reading (zero-padded)`);
      await prep.cleanup?.();
      manifest.files.push({
        p: name,
        c: f.component,
        s: prep.size,
        h: hash.digest("hex"),
        ...(prep.kind !== "file" ? { k: prep.kind } : {}),
      });
      done += 1;
      doneBytes += prep.size;
      progress(f.rel);
    }

    if (wantSecrets && opts.passphrase) {
      // Inner tar (secrets) → encrypt → temp file → one outer entry.
      const encPath = path.join(tmpDir, "secrets.enc");
      const innerFiles: ManifestFile[] = [];
      const { PassThrough } = await import("node:stream");
      const inner = new PassThrough();
      const innerTar = new TarWriter(inner);
      const encOut = fs.createWriteStream(encPath);
      const encDone = (async () => {
        for await (const chunk of encryptStream(inner, opts.passphrase as string)) {
          if (!encOut.write(chunk)) await new Promise((r) => encOut.once("drain", r));
        }
        await new Promise<void>((resolve, reject) =>
          encOut.end((err?: Error | null) => (err ? reject(err) : resolve())),
        );
      })();
      for (const f of secret) {
        let prep: Prepared;
        try {
          prep = await prepareFile(f, tmpDir, manifest.warnings, sink);
        } catch (err) {
          manifest.warnings.push(
            `${f.rel}: unreadable secret, skipped (${err instanceof Error ? err.message : String(err)})`,
          );
          continue;
        }
        const hash = crypto.createHash("sha256");
        const name = bundlePath(f.root, f.rel, true);
        await innerTar.addStream(name, prep.size, prep.chunks(), {
          onChunk: (b) => hash.update(b),
        });
        await prep.cleanup?.();
        innerFiles.push({ p: name, c: f.component, s: prep.size, h: hash.digest("hex") });
        done += 1;
        doneBytes += prep.size;
        progress(f.rel);
      }
      const sm: SecretsManifest = {
        files: innerFiles,
        configSecrets: sink.configSecrets,
        mcpSecrets: sink.mcpSecrets,
      };
      await innerTar.addBuffer("secrets-manifest.json", Buffer.from(JSON.stringify(sm)));
      await innerTar.finish();
      inner.end();
      await encDone;
      const encStat = await fsp.stat(encPath);
      const encHash = crypto.createHash("sha256");
      await tar.addStream(SECRETS_ENTRY, encStat.size, fileChunks(encPath), {
        onChunk: (b) => encHash.update(b),
      });
      manifest.secrets = {
        encrypted: true,
        kdf: "scrypt",
        cipher: "aes-256-gcm",
        files: innerFiles.length,
        bytes: innerFiles.reduce((a, f) => a + f.s, 0),
        configSecrets: sink.configSecrets.length + sink.mcpSecrets.length,
        blobSha256: encHash.digest("hex"),
      };
    } else {
      manifest.secrets.configSecrets = sink.configSecrets.length + sink.mcpSecrets.length;
      if (manifest.secrets.configSecrets && !manifest.secrets.skippedReason) {
        manifest.secrets.skippedReason = "secrets component not selected";
      }
    }

    manifest.totals = {
      files: manifest.files.length + manifest.secrets.files,
      bytes: manifest.files.reduce((a, f) => a + f.s, 0) + manifest.secrets.bytes,
    };
    for (const c of manifest.components) {
      if (c.id === "machine" || c.id === "plugins") continue;
      const mine = manifest.files.filter((f) => f.c === c.id);
      if (c.id === "secrets") {
        c.files = manifest.secrets.files;
        c.bytes = manifest.secrets.bytes;
        c.included = manifest.secrets.encrypted;
        if (!manifest.secrets.encrypted && selection.includes("secrets"))
          c.note = "skipped: no passphrase";
        continue;
      }
      if (c.included) {
        c.files = mine.length;
        c.bytes = mine.reduce((a, f) => a + f.s, 0);
      }
    }
    await tar.addBuffer(MANIFEST_ENTRY, Buffer.from(JSON.stringify(manifest)));
    await tar.finish();
    gzip.end();
    await outDone;
    await fsp.rename(partPath, outPath);
    // Sidecar manifest for quick previews (no secrets in it, ever).
    await fsp.writeFile(`${outPath}.manifest.json`, JSON.stringify(manifest, null, 2));
    const st = await fsp.stat(outPath);
    opts.onProgress?.({ phase: "done", done, total: chosen.length, bytes: st.size, totalBytes });
    return { manifest, outPath, bytes: st.size, dryRun: false };
  } catch (err) {
    gzip.destroy();
    out.destroy();
    await fsp.rm(partPath, { force: true }).catch(() => undefined);
    throw err;
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
