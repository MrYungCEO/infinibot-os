/**
 * Robovoice removal (2026-11): the Robovoice plugin, its sign-in / device-code
 * linking / credits and the cloud-voice mandate are gone from InfiniBot. Voice
 * runs locally (Setup › Voice → Start) or with the user's own cloud keys.
 *
 * Configs that still point at Robovoice are rewritten at gateway boot by
 * persistRobovoiceRemoval() (never a blocking "legacy config" error — the
 * gateway must keep starting on an un-migrated config; until the rewrite,
 * leftovers are validation warnings, see config/validation.ts):
 *   plugins.entries.robovoice / allow / deny / load lists  → removed
 *   voice.backend "robovoice"                               → removed ("auto" = local)
 *   voice.robovoiceUrl                                      → removed
 * voice.json providers named "robovoice" fall back to local voice in
 * normalizeVoiceConfig (src/gateway/voice/config.ts).
 */

import { getRecord, type LegacyConfigMigration } from "./legacy.shared.js";
import type { InfinibotConfig } from "./types.js";

/** Plugin ids that no longer exist; config entries for them are dropped. */
export const RETIRED_PLUGIN_IDS: Record<string, string> = {
  robovoice:
    "Robovoice was removed from InfiniBot — voice runs on this computer or with your own cloud voice keys (Setup › Voice).",
};

export function isRetiredPluginId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(RETIRED_PLUGIN_IDS, id);
}

const ROBOVOICE = "robovoice";

function dropFromList(rec: Record<string, unknown>, key: string, label: string, changes: string[]) {
  const list = rec[key];
  if (!Array.isArray(list)) return;
  const next = list.filter((v) => !(typeof v === "string" && isRetiredPluginId(v.trim())));
  if (next.length !== list.length) {
    rec[key] = next;
    changes.push(`Removed the retired Robovoice plugin from ${label}.`);
  }
}

/** Pure on a cloned raw config (mutates `raw`, appends human-readable changes). */
export function migrateRobovoiceRemoval(raw: Record<string, unknown>, changes: string[]): void {
  const plugins = getRecord(raw.plugins);
  if (plugins) {
    const entries = getRecord(plugins.entries);
    if (entries) {
      for (const id of Object.keys(entries)) {
        if (!isRetiredPluginId(id)) continue;
        delete entries[id];
        changes.push(`Removed plugins.entries.${id} (${RETIRED_PLUGIN_IDS[id]})`);
      }
    }
    dropFromList(plugins, "allow", "plugins.allow", changes);
    dropFromList(plugins, "deny", "plugins.deny", changes);
    const load = getRecord(plugins.load);
    if (load && Array.isArray(load.paths)) {
      const next = load.paths.filter((p) => !(typeof p === "string" && isRetiredPluginPath(p)));
      if (next.length !== load.paths.length) {
        load.paths = next;
        changes.push("Removed the Robovoice extension path from plugins.load.paths.");
      }
    }
  }
  const voice = getRecord(raw.voice);
  if (voice) {
    if (typeof voice.backend === "string" && voice.backend.trim().toLowerCase() === ROBOVOICE) {
      delete voice.backend;
      changes.push('voice.backend "robovoice" → local voice (Robovoice was removed).');
    }
    if ("robovoiceUrl" in voice) {
      delete voice.robovoiceUrl;
      changes.push("Removed voice.robovoiceUrl (Robovoice was removed).");
    }
  }
}

export const LEGACY_CONFIG_MIGRATIONS_PART_4: LegacyConfigMigration[] = [
  {
    id: "robovoice-removal",
    describe: "Remove the retired Robovoice plugin and point voice at local voice",
    apply: (raw, changes) => migrateRobovoiceRemoval(raw, changes),
  },
];

/** True for a plugins.load.paths entry pointing at a removed extension. */
export function isRetiredPluginPath(p: string): boolean {
  return /[\\/]extensions[\\/]robovoice([\\/]|$)/.test(p);
}

/**
 * Gateway boot step: drop Robovoice from the config file as written (pre
 * $include / \${ENV} resolution) and persist via writeConfigFile (validation,
 * *.bak rotation, 0600). Returns the applied changes; [] when nothing to do.
 */
export async function persistRobovoiceRemoval(): Promise<string[]> {
  const { readConfigFileSnapshot, writeConfigFile } = await import("./io.js");
  const snap = await readConfigFileSnapshot();
  if (!snap.exists) return [];
  const raw = snap.parsed;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const next = structuredClone(raw) as Record<string, unknown>;
  const changes: string[] = [];
  migrateRobovoiceRemoval(next, changes);
  if (changes.length === 0) return [];
  await writeConfigFile(next as InfinibotConfig);
  return changes;
}
