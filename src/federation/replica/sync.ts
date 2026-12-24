/**
 * Replica sync protocol (transport-agnostic).
 *
 *   satellite                                   master
 *   ─────────                                   ──────
 *   scan()  (records offline edits)
 *   push  feed(src=self, since=pushed)  ──►     applyRemote (LWW), journal src=<sat>
 *   pull  since=pulled                  ◄──     feed(excludeSrc=<sat>) — includes other
 *   applyRemote (LWW), journal src=master          satellites' edits (sat↔sat via master)
 *   install missing plugins             ◄──     plugin bundles for enabled ids it lacks
 *
 * Cursors only advance after a page is applied, so an interrupted exchange
 * (either side offline) resumes where it stopped; nothing is lost because the
 * journal is persistent on both sides.
 */

import fs from "node:fs";
import path from "node:path";
import { ReplicaEngine, type ReplicaLogger } from "./engine.js";
import { ReplicaJournal, type SqliteCtor } from "./journal.js";
import { adapterForStoreId, buildAdapters, discoverSqliteStores } from "./registry.js";
import type { ConfigStoreDeps } from "./stores/config-store.js";
import type {
  ExchangeRequest,
  ExchangeResponse,
  PluginInstallBundle,
  ReplicaRole,
} from "./types.js";

export interface ReplicaNode {
  /** Last full scan (ms); exchanges rescan at most every 30 s. */
  lastScanAt?: number;
  engine: ReplicaEngine;
  journal: ReplicaJournal;
  stateDir: string;
  role: ReplicaRole;
  close(): void;
}

export function openReplicaNode(params: {
  stateDir: string;
  role: ReplicaRole;
  Sqlite: SqliteCtor;
  config?: ConfigStoreDeps;
  log?: ReplicaLogger;
  now?: () => number;
}): ReplicaNode {
  const journal = new ReplicaJournal(
    path.join(params.stateDir, "replica", "journal.db"),
    params.Sqlite,
  );
  journal.setMeta("role", params.role);
  const regOpts = { stateDir: params.stateDir, Sqlite: params.Sqlite, config: params.config };
  const engine = new ReplicaEngine(
    journal,
    params.role,
    buildAdapters(regOpts),
    params.log,
    params.now,
    (id) => adapterForStoreId(regOpts, id),
  );
  return {
    engine,
    journal,
    stateDir: params.stateDir,
    role: params.role,
    close() {
      engine.close();
      journal.close();
    },
  };
}

// ── Master side ──────────────────────────────────────────────────────────────

export interface MasterExchangeDeps {
  /** Plugin ids enabled on the master. */
  enabledPlugins(): string[];
  /** Absolute plugin source dir on the master (bundled or installed), if any. */
  pluginDir(id: string): string | null;
}

const BUNDLE_SKIP = /(^|\/)(node_modules|\.git|dist-test|coverage|\.turbo|\.cache)(\/|$)/;
const BUNDLE_MAX_BYTES = 30 * 1024 * 1024;

export function bundlePluginDir(id: string, dir: string): PluginInstallBundle | null {
  const files: PluginInstallBundle["files"] = [];
  let total = 0;
  const walk = (abs: string, rel: string): boolean => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (BUNDLE_SKIP.test(r)) continue;
      const p = path.join(abs, e.name);
      if (e.isDirectory()) {
        if (!walk(p, r)) return false;
      } else if (e.isFile()) {
        const data = fs.readFileSync(p);
        total += data.length;
        if (total > BUNDLE_MAX_BYTES) return false;
        files.push({ path: r, b64: data.toString("base64") });
      }
    }
    return true;
  };
  try {
    if (!walk(dir, "")) return null;
  } catch {
    return null;
  }
  return files.some((f) => f.path === "infinibot.plugin.json") ? { id, files } : null;
}

export function handleMasterExchange(
  node: ReplicaNode,
  req: ExchangeRequest,
  deps?: MasterExchangeDeps,
): ExchangeResponse {
  const src = String(req.deviceId || "").slice(0, 80);
  if (!src || src === "self") throw new Error("deviceId required");
  // Our own edits since the last scan get versioned before theirs are merged
  // (throttled: a first sync is ~100 pages back to back).
  if (!node.lastScanAt || Date.now() - node.lastScanAt > 30_000) {
    node.engine.scan();
    node.lastScanAt = Date.now();
  }
  const applied = node.engine.applyRemote(Array.isArray(req.changes) ? req.changes : [], src);
  const page = node.engine.exportChanges({
    since: Math.max(0, Number(req.since) || 0),
    limit: Math.min(req.limit ?? 2000, 10_000),
    maxBytes: 16 * 1024 * 1024,
    excludeSrc: src,
  });
  node.journal.setPeer(src, { lastSyncAt: Date.now() });
  let installs: PluginInstallBundle[] | undefined;
  if (deps && Array.isArray(req.havePlugins)) {
    const have = new Set(req.havePlugins);
    for (const id of deps.enabledPlugins()) {
      if (have.has(id)) continue;
      const dir = deps.pluginDir(id);
      const bundle = dir ? bundlePluginDir(id, dir) : null;
      if (bundle) {
        installs = [bundle];
        break; // one per round keeps responses small
      }
    }
  }
  return {
    ok: true,
    masterDeviceId: node.engine.deviceId,
    accepted: applied.applied + applied.skipped,
    rejected: applied.failed + applied.deferred,
    changes: page.changes,
    next: page.next,
    more: page.more,
    installs,
  };
}

// ── Satellite side ───────────────────────────────────────────────────────────

export interface SatelliteSyncDeps {
  post(req: ExchangeRequest): Promise<ExchangeResponse>;
  /** Plugin ids loadable on this node. */
  havePlugins(): string[];
  /** Install a plugin bundle (never overwrites an existing install). */
  installPlugin?(bundle: PluginInstallBundle): boolean;
  log?: ReplicaLogger;
}

export interface SatelliteSyncReport {
  ok: boolean;
  rounds: number;
  pushed: number;
  pulled: number;
  applied: number;
  deferred: number;
  failed: number;
  installed: string[];
  error?: string;
}

export const MASTER_PEER = "master";

export async function runSatelliteSync(
  node: ReplicaNode,
  deps: SatelliteSyncDeps,
  opts: { pageSize?: number; maxRounds?: number } = {},
): Promise<SatelliteSyncReport> {
  const report: SatelliteSyncReport = {
    ok: false,
    rounds: 0,
    pushed: 0,
    pulled: 0,
    applied: 0,
    deferred: 0,
    failed: 0,
    installed: [],
  };
  const pageSize = opts.pageSize ?? 10_000;
  const maxRounds = opts.maxRounds ?? 5000;
  node.engine.scan();
  node.engine.retryPending();
  if (node.journal.getMeta("repull") === "1") {
    node.journal.setPeer(MASTER_PEER, { pulled: 0 });
    node.journal.setMeta("repull", "0");
  }
  try {
    for (;;) {
      if (report.rounds >= maxRounds) break;
      report.rounds++;
      const cur = node.journal.peer(MASTER_PEER);
      const push = node.engine.exportChanges({
        since: cur.pushed,
        limit: pageSize,
        onlySrc: "self",
      });
      const res = await deps.post({
        deviceId: node.engine.deviceId,
        since: cur.pulled,
        changes: push.changes,
        limit: pageSize,
        havePlugins: deps.havePlugins(),
      });
      if (!res?.ok) throw new Error("exchange rejected");
      report.pushed += push.changes.length;
      node.journal.setPeer(MASTER_PEER, { pushed: push.next });
      const masterSrc = `master:${res.masterDeviceId}`;
      const ap = node.engine.applyRemote(res.changes ?? [], masterSrc);
      report.pulled += res.changes?.length ?? 0;
      report.applied += ap.applied;
      report.deferred += ap.deferred;
      report.failed += ap.failed;
      node.journal.setPeer(MASTER_PEER, { pulled: res.next, lastSyncAt: Date.now() });
      let installedNow = false;
      for (const b of res.installs ?? []) {
        if (deps.installPlugin?.(b)) {
          report.installed.push(b.id);
          installedNow = true;
        }
      }
      if (installedNow) node.engine.retryPending();
      if (!push.more && !res.more && !installedNow) break;
    }
    report.ok = true;
  } catch (err) {
    report.error = err instanceof Error ? err.message : String(err);
    deps.log?.warn(`replica sync failed (will retry; local changes stay queued): ${report.error}`);
  }
  return report;
}

/** Write a plugin bundle into <stateDir>/extensions/<id> (only when absent). */
export function installPluginBundle(stateDir: string, bundle: PluginInstallBundle): boolean {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(bundle.id)) return false;
  const root = path.join(stateDir, "extensions", bundle.id);
  if (fs.existsSync(root)) return false;
  const tmp = `${root}.replica-installing`;
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const f of bundle.files) {
    const rel = f.path.replace(/\\/g, "/");
    if (rel.startsWith("/") || rel.split("/").includes("..")) continue;
    const abs = path.join(tmp, ...rel.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, Buffer.from(f.b64, "base64"));
  }
  fs.renameSync(tmp, root);
  return true;
}

/** Plugin ids found in plugin roots (dirs with infinibot.plugin.json). */
export function listPluginIds(roots: string[]): string[] {
  const ids = new Set<string>();
  for (const root of roots) {
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      try {
        const m = JSON.parse(
          fs.readFileSync(path.join(root, e.name, "infinibot.plugin.json"), "utf-8"),
        ) as {
          id?: string;
        };
        ids.add(m.id || e.name);
      } catch {
        /* not a plugin */
      }
    }
  }
  return [...ids].sort();
}

/** Snapshot the replicated state of a node before its first sync. */
export function snapshotStateDir(
  stateDir: string,
  Sqlite: SqliteCtor,
  label = "pre-replica",
): { dest: string; files: number; dbs: number; errors: string[] } {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(stateDir, "backups", `${label}-${stamp}`);
  const rels: string[] = [
    "infinibot.json",
    "business.json",
    "ui",
    "business-hub/imports",
    "replica",
  ];
  const errors: string[] = [];
  try {
    for (const e of fs.readdirSync(path.join(stateDir, "plugin-data"), { withFileTypes: true })) {
      if (e.isDirectory()) rels.push(`plugin-data/${e.name}`);
    }
  } catch {
    /* none */
  }
  let copied = 0;
  const copy = (rel: string) => {
    const src = path.join(stateDir, ...rel.split("/"));
    if (!fs.existsSync(src)) return;
    const out = path.join(dest, ...rel.split("/"));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.cpSync(src, out, {
      recursive: true,
      filter: (s) =>
        !/[\\/](media|node_modules|[^\\/]*venv[^\\/]*|backups|cache)([\\/]|$)/.test(
          s.slice(src.length),
        ),
    });
    copied++;
  };
  for (const rel of rels) {
    try {
      copy(rel);
    } catch (err) {
      errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // SQLite stores: consistent online copies (VACUUM INTO), never a raw cp of a live WAL DB.
  let dbs = 0;
  for (const rel of discoverSqliteStores(stateDir)) {
    const out = path.join(dest, "sqlite", ...rel.split("/"));
    try {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const db = new Sqlite(path.join(stateDir, ...rel.split("/")), { readonly: true });
      try {
        db.prepare("VACUUM INTO ?").run(out);
        dbs++;
      } finally {
        db.close();
      }
    } catch (err) {
      errors.push(`${rel}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { dest, files: copied, dbs, errors };
}
