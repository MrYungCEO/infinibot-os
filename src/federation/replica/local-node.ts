/**
 * This gateway's replica node. Runs INSIDE the replica worker thread
 * (worker.ts): scans hash every replicated record synchronously (seconds on a
 * big install), which must never block the gateway's event loop.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { issuesFromValidation, rawConfigDeps } from "./config-file.js";
import type { ReplicaLogger } from "./engine.js";
import type { SqliteCtor } from "./journal.js";
import {
  handleMasterExchange,
  installPluginBundle,
  listPluginIds,
  openReplicaNode,
  runSatelliteSync,
  snapshotStateDir,
  type ReplicaNode,
  type SatelliteSyncReport,
} from "./sync.js";
import { exchangeUrlFromMasterUrl, postExchange } from "./transport.js";
import type { ExchangeRequest, ExchangeResponse, ReplicaRole } from "./types.js";

let node: ReplicaNode | null = null;
let nodeRole: ReplicaRole | null = null;
let lastSatelliteReport: (SatelliteSyncReport & { at: number }) | null = null;
let log: ReplicaLogger = { info: () => {}, warn: () => {} };

export function setReplicaLogger(l: ReplicaLogger): void {
  log = l;
}

function sqlite(): SqliteCtor {
  return createRequire(import.meta.url)("better-sqlite3") as SqliteCtor;
}

async function pluginRoots(): Promise<string[]> {
  const { resolveBundledPluginsDir } = await import("../../plugins/bundled-dir.js");
  const { resolveConfigDir } = await import("../../utils.js");
  return [resolveBundledPluginsDir(), path.join(resolveConfigDir(), "extensions")].filter(
    (d): d is string => !!d,
  );
}

async function pluginDirIndex(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const root of await pluginRoots()) {
    let ents: fs.Dirent[] = [];
    try {
      ents = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const dir = path.join(root, e.name);
      try {
        const m = JSON.parse(fs.readFileSync(path.join(dir, "infinibot.plugin.json"), "utf-8")) as {
          id?: string;
        };
        const id = m.id || e.name;
        if (!out.has(id)) out.set(id, dir);
      } catch {
        /* not a plugin */
      }
    }
  }
  return out;
}

export async function getLocalReplicaNode(role?: ReplicaRole): Promise<ReplicaNode> {
  const {
    loadConfig,
    parseConfigJson5,
    resolveConfigPath,
    resolveStateDir,
    validateConfigObjectWithPlugins,
  } = await import("../../config/config.js");
  const want: ReplicaRole =
    role ?? (loadConfig().federation?.mode === "satellite" ? "satellite" : "master");
  if (node && nodeRole === want) return node;
  node?.close();
  const roots = await pluginRoots();
  let ids = new Set(listPluginIds(roots));
  let idsAt = Date.now();
  node = openReplicaNode({
    stateDir: resolveStateDir(),
    role: want,
    Sqlite: sqlite(),
    log,
    config: rawConfigDeps({
      file: resolveConfigPath(),
      parse: (raw) => {
        const r = parseConfigJson5(raw) as { ok: boolean; parsed?: unknown };
        if (!r.ok) throw new Error("config parse failed");
        return r.parsed;
      },
      validate: (cfg) => issuesFromValidation(validateConfigObjectWithPlugins(cfg)),
      pluginAvailable: (id) => {
        if (Date.now() - idsAt > 10_000) {
          ids = new Set(listPluginIds(roots));
          idsAt = Date.now();
        }
        return ids.has(id);
      },
    }),
  });
  nodeRole = want;
  return node;
}

export async function scanNow(force = false) {
  const n = await getLocalReplicaNode();
  return n.engine.scan({ force });
}

export async function masterExchange(req: ExchangeRequest): Promise<ExchangeResponse> {
  const n = await getLocalReplicaNode("master");
  const { loadConfig } = await import("../../config/config.js");
  const dirs = await pluginDirIndex();
  return handleMasterExchange(n, req, {
    enabledPlugins: () =>
      Object.entries(loadConfig().plugins?.entries ?? {})
        .filter(([, e]) => (e as { enabled?: boolean } | undefined)?.enabled === true)
        .map(([id]) => id),
    pluginDir: (id) => dirs.get(id) ?? null,
  });
}

export async function runSatelliteSyncOnce(target: {
  masterUrl: string;
  token: unknown;
}): Promise<SatelliteSyncReport> {
  const n = await getLocalReplicaNode("satellite");
  const roots = await pluginRoots();
  const { resolveConfigDir } = await import("../../utils.js");
  const url = exchangeUrlFromMasterUrl(target.masterUrl);
  const report = await runSatelliteSync(n, {
    post: (req) => postExchange(url, target.token, req),
    havePlugins: () => listPluginIds(roots),
    installPlugin: (b) => {
      const ok = installPluginBundle(resolveConfigDir(), b);
      if (ok) log.info(`replica: installed plugin ${b.id} from master (restart to load)`);
      return ok;
    },
    log,
  });
  lastSatelliteReport = { ...report, at: Date.now() };
  if (report.pushed || report.pulled) {
    log.info(
      `replica sync: pushed ${report.pushed}, pulled ${report.pulled}, applied ${report.applied}, deferred ${report.deferred}, failed ${report.failed}`,
    );
  }
  return report;
}

export async function replicaStatus(): Promise<Record<string, unknown>> {
  const n = await getLocalReplicaNode();
  return {
    role: n.role,
    deviceId: n.engine.deviceId,
    host: os.hostname(),
    seq: n.journal.currentSeq(),
    stores: n.journal.stats(),
    pending: n.journal.pendingCount(),
    peers: n.journal.db.prepare("SELECT * FROM peers").all(),
    lastSatelliteSync: lastSatelliteReport,
  };
}

export async function snapshotNow(label = "replica-snapshot") {
  const { resolveStateDir } = await import("../../config/config.js");
  return snapshotStateDir(resolveStateDir(), sqlite(), label);
}
