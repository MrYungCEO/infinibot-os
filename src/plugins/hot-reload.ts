/**
 * Hot reload ONE plugin inside the running gateway — no gateway restart.
 *
 * Used after a plugin's files changed on disk (update, rollback, auto-update):
 *
 *   1. stop the plugin's services and take everything it registered out of
 *      the running registry (tools, RPC methods, HTTP routes, hooks,
 *      commands, panels, setup checks, providers of media/voice);
 *   2. load the new code from disk into a detached registry (fresh module
 *      cache, the same core methods and config the gateway uses);
 *   3. run the plugin's `migrate` (if it defines one) against a snapshot of
 *      its data folder;
 *   4. merge the new registrations in and start its services.
 *
 * Any failure in 2–4 puts the OLD registrations back (their code is still in
 * memory) and restarts the old services, so the plugin keeps working; the
 * caller then puts the old files back on disk (atomic rename) — the
 * "auto-rollback on load failure".
 *
 * Some plugins can't be swapped in place (chat channels and model providers
 * are wired into long-lived managers at startup; the memory slot is chosen
 * once). For those the answer is `mode: "restart"` and nothing is touched.
 */

import fs from "node:fs";
import path from "node:path";

import type { InfinibotConfig } from "../config/config.js";
import { registerInternalHook, unregisterInternalHook } from "../hooks/internal-hooks.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { clearPluginCommandsForPlugin, registerPluginCommand } from "./commands.js";
import {
  getGatewayLoadContext,
  loadInfiniBotPlugins,
  pluginMigrationOf,
  rebindActivePluginRegistry,
} from "./loader.js";
import { resolvePluginDataDir } from "./plugin-data.js";
import { appendPluginLog, markPluginHealthy } from "./plugin-logs.js";
import { resolvePackagePaths } from "./packages/store.js";
import type { PluginRecord, PluginRegistry } from "./registry.js";
import { getActivePluginRegistry, getGatewayPluginRegistry } from "./runtime.js";
import { attachPluginServices, detachPluginServices } from "./services.js";
import type { PluginLogger } from "./types.js";

const log = createSubsystemLogger("plugins");

export type HotReloadOutcome =
  | { mode: "hot"; record: PluginRecord; fromVersion?: string; toVersion?: string; tookMs: number }
  | { mode: "restart"; reason: string }
  | { mode: "failed"; error: string; restored: boolean };

/** Registry arrays whose entries carry the owning `pluginId`. */
const OWNED_LISTS = [
  "tools",
  "hooks",
  "typedHooks",
  "channels",
  "providers",
  "voiceProviders",
  "mediaProviders",
  "httpHandlers",
  "httpRoutes",
  "cliRegistrars",
  "services",
  "commands",
  "panelKinds",
  "setupChecks",
] as const;
type OwnedList = (typeof OWNED_LISTS)[number];
type AnyEntry = { pluginId?: string } & Record<string, unknown>;

function list(registry: PluginRegistry, key: OwnedList): AnyEntry[] {
  const r = registry as unknown as Record<string, AnyEntry[] | undefined>;
  if (!r[key]) r[key] = [];
  return r[key] as AnyEntry[];
}

/** Why this plugin can't be swapped in place, or null when it can. */
export function hotReloadBlocker(record: PluginRecord, registry: PluginRegistry): string | null {
  if (record.kind === "memory")
    return "it is the memory plugin, which is chosen when the gateway starts";
  if (
    (record.declaredChannels?.length ?? 0) > 0 ||
    registry.channels.some((c) => c.pluginId === record.id)
  )
    return "it adds a chat channel, which is connected when the gateway starts";
  if (
    (record.declaredProviders?.length ?? 0) > 0 ||
    registry.providers.some((p) => p.pluginId === record.id)
  )
    return "it adds a model provider, which is set up when the gateway starts";
  return null;
}

type Detached = {
  index: number;
  record: PluginRecord;
  lists: Partial<Record<OwnedList, AnyEntry[]>>;
  handlers: Record<string, unknown>;
  diagnostics: PluginRegistry["diagnostics"];
};

function unregisterHooks(entries: AnyEntry[]): void {
  for (const h of entries as unknown as PluginRegistry["hooks"]) {
    if (!h.registered || !h.handler) continue;
    for (const ev of h.events) unregisterInternalHook(ev, h.handler);
  }
}

function registerHooks(entries: AnyEntry[]): void {
  for (const h of entries as unknown as PluginRegistry["hooks"]) {
    if (!h.registered || !h.handler) continue;
    for (const ev of h.events) registerInternalHook(ev, h.handler);
  }
}

function registerCommands(entries: AnyEntry[]): void {
  for (const c of entries as unknown as PluginRegistry["commands"]) {
    registerPluginCommand(c.pluginId, c.command);
  }
}

/** Take every registration of `id` out of `registry` (services must be stopped first). */
function detach(registry: PluginRegistry, id: string): Detached | null {
  const index = registry.plugins.findIndex((p) => p.id === id && p.status === "loaded");
  if (index < 0) return null;
  const record = registry.plugins[index]!;
  registry.plugins.splice(index, 1);
  const lists: Detached["lists"] = {};
  for (const key of OWNED_LISTS) {
    const all = list(registry, key);
    const mine = all.filter((e) => e.pluginId === id);
    if (!mine.length) continue;
    lists[key] = mine;
    const keep = all.filter((e) => e.pluginId !== id);
    all.length = 0;
    all.push(...keep);
  }
  const handlers: Record<string, unknown> = {};
  for (const method of record.gatewayMethods) {
    if (method in registry.gatewayHandlers) {
      handlers[method] = registry.gatewayHandlers[method];
      delete registry.gatewayHandlers[method];
    }
  }
  const diagnostics = registry.diagnostics.filter((d) => d.pluginId === id);
  const otherDiags = registry.diagnostics.filter((d) => d.pluginId !== id);
  registry.diagnostics.length = 0;
  registry.diagnostics.push(...otherDiags);
  unregisterHooks(lists.hooks ?? []);
  clearPluginCommandsForPlugin(id);
  return { index, record, lists, handlers, diagnostics };
}

/** Put a detached plugin back exactly as it was (its code is still in memory). */
function reattach(registry: PluginRegistry, d: Detached): void {
  const at = registry.plugins.findIndex((p) => p.id === d.record.id);
  if (at >= 0) registry.plugins.splice(at, 1, d.record);
  else registry.plugins.splice(Math.min(d.index, registry.plugins.length), 0, d.record);
  for (const [key, entries] of Object.entries(d.lists) as [OwnedList, AnyEntry[]][]) {
    list(registry, key).push(...entries);
  }
  Object.assign(registry.gatewayHandlers, d.handlers);
  registry.diagnostics.push(...d.diagnostics);
  registerHooks(d.lists.hooks ?? []);
  registerCommands(d.lists.commands ?? []);
}

/** Undo the global side effects a (discarded) detached load had. */
function discardLoad(fresh: PluginRegistry, id: string): void {
  unregisterHooks(list(fresh, "hooks").filter((e) => e.pluginId === id));
  clearPluginCommandsForPlugin(id);
}

/**
 * Discard a single-plugin load made only to read its schema / probe (channel
 * setup for a plugin that is turned off): drops its hooks and commands.
 */
export function discardIsolatedPluginLoad(fresh: PluginRegistry, id: string): void {
  discardLoad(fresh, id);
}

/** Merge a fresh single-plugin registry into the running one. Returns skipped duplicates. */
function merge(
  registry: PluginRegistry,
  fresh: PluginRegistry,
  record: PluginRecord,
  at: number,
): string[] {
  const skipped: string[] = [];
  registry.plugins.splice(Math.min(at, registry.plugins.length), 0, record);
  for (const key of OWNED_LISTS) {
    const incoming = list(fresh, key).filter((e) => e.pluginId === record.id);
    if (!incoming.length) continue;
    if (key === "httpRoutes") {
      const taken = new Set(registry.httpRoutes.map((r) => r.path));
      for (const r of incoming as unknown as PluginRegistry["httpRoutes"]) {
        if (taken.has(r.path)) skipped.push(`http ${r.path}`);
        else registry.httpRoutes.push(r);
      }
      continue;
    }
    list(registry, key).push(...incoming);
  }
  for (const method of record.gatewayMethods) {
    const handler = fresh.gatewayHandlers[method];
    if (!handler) continue;
    if (registry.gatewayHandlers[method]) skipped.push(`rpc ${method}`);
    else registry.gatewayHandlers[method] = handler;
  }
  registry.diagnostics.push(...fresh.diagnostics.filter((d) => d.pluginId === record.id));
  return skipped;
}

const MIGRATIONS_FILE = "migrations.json";

function migrationsFile(): string {
  return path.join(resolvePackagePaths().stateDir, MIGRATIONS_FILE);
}

/** Last version each plugin's `migrate` saw (so a restart-path update migrates once). */
export function readMigratedVersions(): Record<string, string> {
  try {
    const v = JSON.parse(fs.readFileSync(migrationsFile(), "utf8")) as unknown;
    return v && typeof v === "object" ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function writeMigratedVersion(id: string, version: string | undefined): void {
  if (!version) return;
  const all = readMigratedVersions();
  if (all[id] === version) return;
  all[id] = version;
  const file = migrationsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Run `record`'s migrate hook from `fromVersion`, with the plugin's data
 * folder snapshotted first and restored if the migration throws.
 */
export async function runPluginMigration(
  record: PluginRecord,
  fromVersion: string | undefined,
  logger: PluginLogger = log,
): Promise<{ ran: boolean; error?: string }> {
  const migrate = pluginMigrationOf(record);
  if (!migrate || !fromVersion || fromVersion === record.version) {
    writeMigratedVersion(record.id, record.version);
    return { ran: false };
  }
  const dataDir = resolvePluginDataDir(record.id);
  const backup = path.join(
    resolvePackagePaths().stateDir,
    "data-backups",
    `${record.id}-${fromVersion}-${Date.now()}`,
  );
  const hadData = fs.existsSync(dataDir);
  if (hadData) {
    fs.mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
    fs.cpSync(dataDir, backup, { recursive: true, preserveTimestamps: true });
  }
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    await migrate({ fromVersion, toVersion: record.version, dataDir, logger });
    appendPluginLog(record.id, "info", `migrated data ${fromVersion} → ${record.version}`);
    writeMigratedVersion(record.id, record.version);
    if (hadData) fs.rmSync(backup, { recursive: true, force: true });
    return { ran: true };
  } catch (err) {
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (hadData) fs.renameSync(backup, dataDir);
    const error = `data migration ${fromVersion} → ${record.version} failed: ${String(err)}`;
    appendPluginLog(record.id, "error", `${error} (data restored)`);
    return { ran: true, error };
  }
}

const inFlight = new Set<string>();

/**
 * Swap plugin `id` for the code now on disk. `config` is the config that
 * describes the new files (written already). Never throws.
 */
export async function hotReloadPlugin(
  id: string,
  config: InfinibotConfig,
  opts: { registry?: PluginRegistry | null } = {},
): Promise<HotReloadOutcome> {
  const started = Date.now();
  const registry = opts.registry ?? getGatewayPluginRegistry() ?? getActivePluginRegistry();
  if (!registry) return { mode: "restart", reason: "the plugin system isn't running" };
  const current = registry.plugins.find((p) => p.id === id && p.status === "loaded");
  if (!current) return { mode: "restart", reason: `${id} isn't running` };
  const blocker = hotReloadBlocker(current, registry);
  if (blocker)
    return { mode: "restart", reason: `${current.name} needs a gateway restart: ${blocker}` };
  if (inFlight.has(id))
    return { mode: "failed", error: `${id} is already being reloaded`, restored: true };
  inFlight.add(id);
  const ctx = getGatewayLoadContext();
  const fromVersion = current.version;
  let oldServices: Awaited<ReturnType<typeof detachPluginServices>> = [];
  let detached: Detached | null = null;
  try {
    oldServices = await detachPluginServices(id);
    detached = detach(registry, id);
    if (!detached) {
      await attachPluginServices(oldServices, current.catalog);
      return { mode: "failed", error: `${id} isn't running`, restored: true };
    }

    const restore = async (error: string): Promise<HotReloadOutcome> => {
      reattach(registry, detached!);
      await attachPluginServices(oldServices, current.catalog);
      appendPluginLog(
        id,
        "warn",
        `hot reload failed, kept ${fromVersion ?? "the old version"}: ${error}`,
      );
      // The new version's load errors are about a version that is NOT running.
      markPluginHealthy(id);
      log.warn(`plugin ${id}: hot reload failed (${error}); previous version restored`);
      return { mode: "failed", error, restored: true };
    };

    let fresh: PluginRegistry;
    try {
      fresh = loadInfiniBotPlugins({
        config,
        workspaceDir: ctx.workspaceDir,
        logger: ctx.logger,
        coreGatewayHandlers: ctx.coreGatewayHandlers,
        isolate: { pluginId: id },
        cache: false,
      });
    } catch (err) {
      clearPluginCommandsForPlugin(id);
      return await restore(`could not load the new version: ${String(err)}`);
    }
    const next = fresh.plugins.find((p) => p.id === id);
    if (!next || next.status !== "loaded") {
      discardLoad(fresh, id);
      return await restore(next?.error ?? "the new version did not load");
    }
    const newBlocker = hotReloadBlocker(next, fresh);
    if (newBlocker) {
      discardLoad(fresh, id);
      reattach(registry, detached);
      await attachPluginServices(oldServices, current.catalog);
      return {
        mode: "restart",
        reason: `${next.name} ${next.version ?? ""} needs a gateway restart: ${newBlocker}`,
      };
    }
    const migration = await runPluginMigration(next, fromVersion, ctx.logger ?? log);
    if (migration.error) {
      discardLoad(fresh, id);
      return await restore(migration.error);
    }

    const skipped = merge(registry, fresh, next, detached.index);
    const failedServices = await attachPluginServices(
      list(fresh, "services").filter((e) => e.pluginId === id) as never,
      next.catalog,
    );
    if (failedServices.length) {
      // The new code registered but its services crash: back out completely.
      await detachPluginServices(id);
      detach(registry, id);
      return await restore(
        `service ${failedServices.map((f) => `${f.id}: ${f.error}`).join("; ")} failed to start`,
      );
    }
    rebindActivePluginRegistry(registry, config, ctx.workspaceDir);
    markPluginHealthy(id);
    const tookMs = Date.now() - started;
    appendPluginLog(
      id,
      "info",
      `reloaded in place ${fromVersion ?? "?"} → ${next.version ?? "?"} in ${tookMs} ms (no gateway restart)${skipped.length ? `; skipped already-taken ${skipped.join(", ")}` : ""}`,
    );
    return { mode: "hot", record: next, fromVersion, toVersion: next.version, tookMs };
  } catch (err) {
    // Unexpected: best effort to leave the old plugin running.
    if (detached && !registry.plugins.some((p) => p.id === id && p.status === "loaded")) {
      try {
        reattach(registry, detached);
        await attachPluginServices(oldServices, current.catalog);
      } catch {
        /* reported below */
      }
    }
    return { mode: "failed", error: String(err), restored: Boolean(detached) };
  } finally {
    inFlight.delete(id);
  }
}

/**
 * Gateway start: a plugin updated through a restart (or by hand) runs its
 * `migrate` once, before its services start. The first time a plugin is seen
 * its version is only recorded (there is nothing to migrate from).
 */
export async function runStartupMigrations(
  registry: PluginRegistry,
  logger: PluginLogger = log,
): Promise<{ id: string; error?: string }[]> {
  const seen = readMigratedVersions();
  const out: { id: string; error?: string }[] = [];
  for (const record of registry.plugins) {
    if (record.status !== "loaded" || !record.version) continue;
    const from = seen[record.id];
    if (!from) {
      if (pluginMigrationOf(record)) writeMigratedVersion(record.id, record.version);
      continue;
    }
    if (from === record.version) continue;
    const r = await runPluginMigration(record, from, logger);
    if (r.ran) out.push({ id: record.id, ...(r.error ? { error: r.error } : {}) });
  }
  return out;
}
