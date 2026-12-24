/**
 * Scan an instance: walk the state dir + agent workspaces, classify every file
 * (components.ts), and summarise plugins, channels, memory indexes and
 * Infinitrade. Shared by `export --dry-run`, the export itself and the
 * Backup & Transfer page.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { COMPONENTS, classifyStatePath, skipWorkspacePath } from "./components.js";
import type { BundleRoot, ComponentSummary, InfinitradeSummary, PluginRecord } from "./types.js";
import { countArmed } from "./transform.js";

export type ScannedFile = {
  root: string; // root key
  abs: string;
  rel: string; // POSIX, relative to root
  size: number;
  mtimeMs: number;
  component: string;
  secret: boolean;
};

export type InstanceScan = {
  stateDir: string;
  homeDir: string;
  roots: BundleRoot[];
  files: ScannedFile[];
  skipped: Record<string, { files: number; bytes: number }>;
  uncovered: string[];
  config: Record<string, unknown> | null;
  plugins: PluginRecord[];
  channels: { id: string; enabled: boolean; hasToken: boolean }[];
  infinitrade: InfinitradeSummary;
  components: ComponentSummary[];
  warnings: string[];
};

export type ScanOptions = {
  stateDir: string;
  homeDir?: string;
  /** Extra/explicit workspace dirs; default = config workspaces + ~/infinibot. */
  workspaceDirs?: { key: string; path: string; agentIds?: string[] }[];
  /** Bundled plugins dir of THIS install (to tell bundled vs local plugins apart). */
  bundledPluginsDir?: string | null;
  includeWorkspaces?: boolean;
};

export function readJsonSafe<T = unknown>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Parse infinibot.json (JSON5-tolerant: falls back to the json5 package). */
export async function readConfigFile(file: string): Promise<Record<string, unknown> | null> {
  let raw: string;
  try {
    raw = await fsp.readFile(file, "utf8");
  } catch {
    return null;
  }
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    try {
      const JSON5 = (await import("json5")).default;
      return JSON5.parse(raw) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

async function walk(
  root: string,
  visit: (rel: string, abs: string, st: { size: number; mtimeMs: number; dir: boolean }) => void,
  shouldDescend: (rel: string) => boolean,
  rel = "",
): Promise<void> {
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(rel ? path.join(root, rel) : root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    const abs = path.join(root, childRel);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) {
      if (shouldDescend(childRel)) await walk(root, visit, shouldDescend, childRel);
      else {
        visit(childRel, abs, { size: 0, mtimeMs: 0, dir: true });
      }
      continue;
    }
    if (!e.isFile()) continue;
    try {
      const st = await fsp.stat(abs);
      visit(childRel, abs, { size: st.size, mtimeMs: st.mtimeMs, dir: false });
    } catch {
      // vanished mid-scan
    }
  }
}

function workspaceDirsFromConfig(
  config: Record<string, unknown> | null,
  homeDir: string,
): { key: string; path: string; agentIds: string[] }[] {
  const out = new Map<string, { key: string; path: string; agentIds: string[] }>();
  const add = (p: unknown, agentId: string) => {
    if (typeof p !== "string" || !p.trim()) return;
    const abs = path.resolve(p.replace(/^~(?=$|[/\\])/, homeDir));
    const hit = out.get(abs);
    if (hit) {
      if (!hit.agentIds.includes(agentId)) hit.agentIds.push(agentId);
      return;
    }
    out.set(abs, {
      key: `ws-${agentId.replace(/[^a-zA-Z0-9._-]/g, "_")}`,
      path: abs,
      agentIds: [agentId],
    });
  };
  const agents = (config?.agents ?? {}) as { defaults?: { workspace?: unknown }; list?: unknown[] };
  add(agents.defaults?.workspace, "main");
  for (const a of agents.list ?? []) {
    const rec = a as { id?: unknown; workspace?: unknown };
    if (typeof rec.id === "string") add(rec.workspace, rec.id);
  }
  return [...out.values()];
}

function summarizeInfinitrade(stateDir: string): InfinitradeSummary {
  const base = path.join(stateDir, "plugin-data", "infinitrade");
  const summary: InfinitradeSummary = {
    present: fs.existsSync(base),
    sources: 0,
    routes: 0,
    armedOnSource: 0,
    strategies: 0,
    journalEntries: 0,
    indicators: 0,
    files: 0,
  };
  if (!summary.present) return summary;
  const settings = readJsonSafe<{ sources?: { routeOf?: string }[] }>(
    path.join(base, "copier", "settings.json"),
  );
  for (const s of settings?.sources ?? []) {
    if (s.routeOf) summary.routes += 1;
    else summary.sources += 1;
  }
  summary.armedOnSource += settings ? countArmed(settings) : 0;
  const journal = readJsonSafe<unknown>(path.join(base, "copier", "journal.json"));
  const jr = journal as { entries?: unknown[]; feed?: unknown[] } | null;
  summary.journalEntries = Array.isArray(journal)
    ? journal.length
    : Array.isArray(jr?.feed)
      ? jr.feed.length
      : Array.isArray(jr?.entries)
        ? jr.entries.length
        : 0;
  const indicators = readJsonSafe<unknown>(path.join(base, "omnitrade", "indicators.json"));
  summary.indicators = Array.isArray(indicators)
    ? indicators.length
    : Array.isArray((indicators as { indicators?: unknown[] } | null)?.indicators)
      ? (indicators as { indicators: unknown[] }).indicators.length
      : 0;
  try {
    summary.strategies = fs
      .readdirSync(path.join(base, "copier", "strategy"))
      .filter((f) => f.endsWith(".json")).length;
  } catch {
    // none
  }
  return summary;
}

function pluginRecords(
  stateDir: string,
  config: Record<string, unknown> | null,
  bundledDir: string | null | undefined,
  files: ScannedFile[],
): PluginRecord[] {
  const plugins = (config?.plugins ?? {}) as {
    entries?: Record<string, { enabled?: boolean }>;
    installs?: Record<string, { source?: string; version?: string; registryUrl?: string }>;
  };
  const updates = readJsonSafe<{
    plugins?: Record<string, { currentVersion?: string; paid?: boolean; registryUrl?: string }>;
  }>(path.join(stateDir, "plugin-packages", "updates.json"));
  const ent = readJsonSafe<{ token?: string; entitlements?: unknown }>(
    path.join(stateDir, "plugin-entitlements.json"),
  );
  const ids = new Set<string>([
    ...Object.keys(plugins.entries ?? {}),
    ...Object.keys(plugins.installs ?? {}),
  ]);
  try {
    for (const d of fs.readdirSync(path.join(stateDir, "plugin-data"))) ids.add(d);
  } catch {
    // none
  }
  const out: PluginRecord[] = [];
  for (const id of [...ids].sort()) {
    const install = plugins.installs?.[id];
    const upd = updates?.plugins?.[id];
    const bundled = Boolean(bundledDir && fs.existsSync(path.join(bundledDir, id)));
    const local =
      fs.existsSync(path.join(stateDir, "extensions", id)) ||
      fs.existsSync(path.join(stateDir, "plugins", id));
    let origin: PluginRecord["origin"] = "unknown";
    if (install?.source === "registry") origin = "marketplace";
    else if (bundled) origin = "bundled";
    else if (install || local) origin = "local";
    let version = upd?.currentVersion ?? install?.version ?? null;
    if (!version && bundled && bundledDir) {
      const pkg = readJsonSafe<{ version?: string }>(path.join(bundledDir, id, "package.json"));
      version = pkg?.version ?? null;
    }
    const dataFiles = files.filter(
      (f) => f.root === "state" && f.rel.startsWith(`plugin-data/${id}/`),
    );
    out.push({
      id,
      enabled: plugins.entries?.[id]?.enabled !== false && Boolean(plugins.entries?.[id]),
      version,
      origin,
      paid: upd?.paid === true,
      registryUrl: install?.registryUrl ?? upd?.registryUrl ?? null,
      entitled: Boolean(ent?.token),
      dataFiles: dataFiles.length,
      dataBytes: dataFiles.reduce((a, f) => a + f.size, 0),
    });
  }
  return out;
}

export async function scanInstance(opts: ScanOptions): Promise<InstanceScan> {
  const stateDir = path.resolve(opts.stateDir);
  const homeDir = opts.homeDir ?? os.homedir();
  const warnings: string[] = [];
  const config = await readConfigFile(path.join(stateDir, "infinibot.json"));
  if (!config)
    warnings.push("infinibot.json is missing or unreadable — settings are not in this export");
  const files: ScannedFile[] = [];
  const skipped: Record<string, { files: number; bytes: number }> = {};
  const uncovered = new Set<string>();
  const roots: BundleRoot[] = [{ key: "state", kind: "state", sourcePath: stateDir }];

  const skipTop = (top: string, size: number) => {
    const s = (skipped[top] ??= { files: 0, bytes: 0 });
    s.files += 1;
    s.bytes += size;
  };

  await walk(
    stateDir,
    (rel, abs, st) => {
      if (st.dir) {
        skipTop(rel.split("/")[0] ?? rel, 0);
        return;
      }
      const cls = classifyStatePath(rel);
      if (cls.skip) {
        skipTop(rel.split("/")[0] ?? rel, st.size);
        return;
      }
      if (cls.component === "other-state") uncovered.add(rel.split("/")[0] ?? rel);
      files.push({
        root: "state",
        abs,
        rel,
        size: st.size,
        mtimeMs: st.mtimeMs,
        component: cls.component,
        secret: cls.secret,
      });
    },
    // Don't descend into machine-only top-level dirs (browser profiles can be GBs).
    (rel) => {
      const cls = classifyStatePath(`${rel}/x`);
      return !(cls.skip && cls.reason === "machine");
    },
  );

  if (opts.includeWorkspaces !== false) {
    const wsDirs =
      opts.workspaceDirs ??
      (() => {
        const fromCfg = workspaceDirsFromConfig(config, homeDir);
        const def = path.join(homeDir, "infinibot");
        if (!fromCfg.some((w) => w.path === def) && fs.existsSync(def)) {
          fromCfg.unshift({ key: "ws-main", path: def, agentIds: ["main"] });
        }
        return fromCfg;
      })();
    for (const ws of wsDirs) {
      const abs = path.resolve(ws.path);
      if (!fs.existsSync(abs)) continue;
      // Inside the state dir → already covered.
      if (abs === stateDir || abs.startsWith(stateDir + path.sep)) continue;
      // Skip the home dir itself or a parent of the state dir (misconfigured).
      if (abs === homeDir || stateDir.startsWith(abs + path.sep)) {
        warnings.push(`workspace ${ws.path} is the home dir or contains the state dir — skipped`);
        continue;
      }
      if (roots.some((r) => r.sourcePath === abs)) continue;
      roots.push({ key: ws.key, kind: "workspace", sourcePath: abs, agentIds: ws.agentIds });
      await walk(
        abs,
        (rel, fileAbs, st) => {
          if (st.dir) return;
          const base = rel.split("/").pop() ?? "";
          const secret =
            base === ".env" || /\.env\.[\w.-]+$/.test(base) || base === "auth-profiles.json";
          files.push({
            root: ws.key,
            abs: fileAbs,
            rel,
            size: st.size,
            mtimeMs: st.mtimeMs,
            component: secret ? "secrets" : "workspace",
            secret,
          });
        },
        (rel) => !skipWorkspacePath(`${rel}/x`) && !skipWorkspacePath(rel),
      );
    }
  }

  const plugins = pluginRecords(stateDir, config, opts.bundledPluginsDir, files);
  // Marketplace / paid plugin CODE is never exported (re-downloaded on the target).
  const blocked = new Set(
    plugins.filter((p) => p.origin === "marketplace" || p.paid).map((p) => p.id),
  );
  const kept = files.filter((f) => {
    if (f.root !== "state" || f.component !== "custom-plugins") return true;
    const id = f.rel.split("/")[1] ?? "";
    if (blocked.has(id)) {
      skipTop(`${f.rel.split("/")[0]}/${id} (marketplace code)`, f.size);
      return false;
    }
    return true;
  });

  const channelsCfg = (config?.channels ?? {}) as Record<string, Record<string, unknown>>;
  const channels = Object.entries(channelsCfg)
    .filter(([, v]) => v && typeof v === "object")
    .map(([id, v]) => ({
      id,
      enabled: v.enabled !== false,
      hasToken:
        JSON.stringify(v).match(/"(botToken|token|appToken|apiKey|password)"\s*:\s*"[^"]+"/) !==
        null,
    }));

  const components: ComponentSummary[] = COMPONENTS.map((c) => {
    if (c.id === "machine") {
      const vals = Object.values(skipped);
      return {
        id: c.id,
        label: c.label,
        class: c.class,
        included: false,
        files: vals.reduce((a, v) => a + v.files, 0),
        bytes: vals.reduce((a, v) => a + v.bytes, 0),
      };
    }
    const mine = kept.filter((f) => f.component === c.id);
    return {
      id: c.id,
      label: c.label,
      class: c.class,
      included: true,
      files: c.id === "plugins" ? plugins.length : mine.length,
      bytes: mine.reduce((a, f) => a + f.size, 0),
    };
  });

  return {
    stateDir,
    homeDir,
    roots,
    files: kept,
    skipped,
    uncovered: [...uncovered].sort(),
    config,
    plugins,
    channels,
    infinitrade: summarizeInfinitrade(stateDir),
    components,
    warnings,
  };
}

export function toPosixPath(p: string): string {
  return toPosix(p);
}
