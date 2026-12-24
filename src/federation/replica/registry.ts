/**
 * Which stores replicate, and how they are found under a node's state dir.
 *
 * Replicated (full copy on every node):
 *   - config            agents.list + plugins.entries (infinibot.json)
 *   - contacts:*        pinned agent contacts (ui/[users/<scope>/]agent-contacts.json)
 *   - file:ui/*         nav sidebar + ui mode prefs
 *   - file:business.json, files:plugin-data/<id>, files:business-hub
 *   - sqlite:<rel>      every plugin / business SQLite store under the state dir
 *
 * Node-local on purpose (never replicated):
 *   - derived indexes (sessions-search, memory/*.sqlite vector index)
 *   - execution queues and run state (queue, autonomous-tasks, cron, kanban
 *     dispatch, subagents, coders) — replicating them would run work twice
 *   - metering/audit/auth (credits ledger, audit, users, push tokens, email
 *     account credentials)
 *   - trading execution state (infinitrade copier/broker/secrets/mt5) so a
 *     satellite can never place a duplicate live order
 *   - bulk media (content-studio media, venvs, backups)
 */

import fs from "node:fs";
import path from "node:path";
import type { SqliteCtor } from "./journal.js";
import { ConfigStore, type ConfigStoreDeps } from "./stores/config-store.js";
import { AgentContactsStore, FileTreeStore } from "./stores/file-stores.js";
import { SqliteStore } from "./stores/sqlite-store.js";
import type { StoreAdapter } from "./types.js";

const SQLITE_RE = /\.(db|sqlite|sqlite3)$/i;

/** Relative paths (posix) never replicated as SQLite stores. */
export const SQLITE_EXCLUDE: RegExp[] = [
  /^sessions-search\.sqlite$/,
  /^memory\//,
  /^credits\//,
  /^queue\.db$/,
  /^autonomous-tasks\.db$/,
  /^audit\.db$/,
  /^file-transfers\.db$/,
  /^push_tokens\.db$/,
  /^notifications\//,
  /^proactive-popups\.db$/,
  /^users\.sqlite$/,
  /^email-accounts\.db$/,
  /^kanban\.db$/,
  /^replica\//,
  /(^|\/)(backups?|archive|cache|tmp|logs?|browser[^/]*|chrome[^/]*|build|coders|subagents|cli-sessions|agents|media|cron|extensions|plugin-packages|node_modules)\//,
  /\.(before|pre)[-.]/,
  /[-.]bak/,
  /^backups?[-_]/,
  /(^|\/)(secrets|credentials|copier|broker|mt5)\//,
];

/** Directories under plugin-data/<id>/ that never replicate as files. */
const PLUGIN_FILE_SKIP =
  /(\.(db|sqlite|sqlite3)(-wal|-shm|-journal)?$)|(\.tmp$)|(\.lock$)|(\.bak[^/]*$)|(^|\/)(node_modules|\.git|cache|tmp|logs?|media|bin|backups?|[^/]*venv[^/]*|render-jobs?|secrets|credentials|copier|broker|mt5)(\/|$)/i;

const MAX_SQLITE_BYTES = 300 * 1024 * 1024;

export function isExcludedSqlite(rel: string): boolean {
  return SQLITE_EXCLUDE.some((re) => re.test(rel));
}

/** Find SQLite stores under the state dir (depth ≤ 4). */
export function discoverSqliteStores(stateDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string, depth: number) => {
    let ents: fs.Dirent[];
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        const sub = path.join(dir, e.name);
        // Another instance's state dir (test sandboxes, nested profiles) is not ours.
        if (
          fs.existsSync(path.join(sub, "infinibot.json")) ||
          /(^|[-_])test$|^state$/i.test(e.name)
        )
          continue;
        if (depth < 4 && !isExcludedSqlite(`${r}/x.db`)) walk(sub, r, depth + 1);
      } else if (e.isFile() && SQLITE_RE.test(e.name) && !isExcludedSqlite(r)) {
        try {
          const st = fs.statSync(path.join(dir, e.name));
          if (st.size > 0 && st.size <= MAX_SQLITE_BYTES) out.push(r);
        } catch {
          /* raced */
        }
      }
    }
  };
  walk(stateDir, "", 0);
  return out.sort();
}

export interface RegistryOptions {
  stateDir: string;
  Sqlite: SqliteCtor;
  config?: ConfigStoreDeps;
}

function toAbs(stateDir: string, rel: string): string {
  return path.join(stateDir, ...rel.split("/"));
}

/** Build an adapter from a store id (used for stores a peer has and we do not yet). */
export function adapterForStoreId(
  opts: RegistryOptions,
  storeId: string,
): StoreAdapter | undefined {
  const [kind, ...restParts] = storeId.split(":");
  const rel = restParts.join(":");
  if (!rel || rel.split("/").includes("..") || rel.startsWith("/")) return undefined;
  switch (kind) {
    case "sqlite":
      if (!SQLITE_RE.test(rel) || isExcludedSqlite(rel)) return undefined;
      return new SqliteStore({ id: storeId, file: toAbs(opts.stateDir, rel), Sqlite: opts.Sqlite });
    case "contacts":
      if (!/^ui\/(users\/[^/]+\/)?agent-contacts\.json$/.test(rel)) return undefined;
      return new AgentContactsStore(storeId, toAbs(opts.stateDir, rel));
    case "file":
      if (!/^(ui\/(users\/[^/]+\/)?(nav-sidebar|ui-mode)\.json|business\.json)$/.test(rel))
        return undefined;
      return new FileTreeStore({ id: storeId, root: toAbs(opts.stateDir, rel) });
    case "files":
      if (!/^(plugin-data\/[^/]+|business-hub)$/.test(rel)) return undefined;
      return new FileTreeStore({
        id: storeId,
        root: toAbs(opts.stateDir, rel),
        skip: PLUGIN_FILE_SKIP,
      });
    case "config":
      return undefined;
    default:
      return undefined;
  }
}

export function buildAdapters(opts: RegistryOptions): StoreAdapter[] {
  const { stateDir } = opts;
  const ids = new Set<string>();
  ids.add("contacts:ui/agent-contacts.json");
  ids.add("file:ui/nav-sidebar.json");
  ids.add("file:ui/ui-mode.json");
  ids.add("file:business.json");
  ids.add("files:business-hub");
  try {
    for (const scope of fs.readdirSync(path.join(stateDir, "ui", "users"))) {
      ids.add(`contacts:ui/users/${scope}/agent-contacts.json`);
      ids.add(`file:ui/users/${scope}/nav-sidebar.json`);
      ids.add(`file:ui/users/${scope}/ui-mode.json`);
    }
  } catch {
    /* no per-user scopes */
  }
  try {
    for (const e of fs.readdirSync(path.join(stateDir, "plugin-data"), { withFileTypes: true })) {
      if (e.isDirectory()) ids.add(`files:plugin-data/${e.name}`);
    }
  } catch {
    /* none */
  }
  for (const rel of discoverSqliteStores(stateDir)) ids.add(`sqlite:${rel}`);
  const adapters: StoreAdapter[] = [];
  if (opts.config) adapters.push(new ConfigStore(opts.config));
  for (const id of ids) {
    const a = adapterForStoreId(opts, id);
    if (a) adapters.push(a);
  }
  return adapters;
}
