/**
 * Catalog inputs: the live gateway (installed plugin registry, Learn catalog,
 * UI target registry) or the repo's first-party manifests (tests, docs,
 * coverage check — every plugin "as if installed").
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { CatalogInput } from "./catalog.js";
import type { LearnTrackGuideInput, PluginGuideInput } from "./generate.js";

type JsonSchemaProps = Record<
  string,
  { description?: string; writeOnly?: boolean; title?: string }
>;

function fieldsFrom(
  schemaProps: JsonSchemaProps | undefined,
  uiHints?: Record<string, { label?: string; sensitive?: boolean }>,
): PluginGuideInput["settingsFields"] {
  return Object.entries(schemaProps ?? {}).map(([key, v]) => ({
    key,
    label: uiHints?.[key]?.label ?? v.title,
    description: v.description,
    secret: Boolean(
      v.writeOnly || uiHints?.[key]?.sensitive || /token|secret|key|password/i.test(key),
    ),
  }));
}

/** Manifest JSON → generator input. */
export function pluginInputFromManifest(m: Record<string, unknown>): PluginGuideInput {
  const schema = (m.configSchema ?? {}) as { properties?: JsonSchemaProps };
  const contributes = (m.contributes ?? undefined) as Record<string, unknown> | undefined;
  const listing = (m.listing ?? {}) as { tagline?: string };
  const v2Settings = (contributes?.settings ?? undefined) as
    | { schema?: { properties?: JsonSchemaProps }; properties?: JsonSchemaProps }
    | undefined;
  const props = {
    ...(schema.properties ?? {}),
    ...(v2Settings?.schema?.properties ?? v2Settings?.properties ?? {}),
  };
  return {
    id: String(m.id),
    name: typeof m.name === "string" ? m.name : undefined,
    description: typeof m.description === "string" ? m.description : undefined,
    tagline: listing.tagline,
    manifestVersion: typeof m.manifestVersion === "number" ? m.manifestVersion : undefined,
    contributes,
    channels: Array.isArray(m.channels) ? (m.channels as string[]) : [],
    providers: Array.isArray(m.providers) ? (m.providers as string[]) : [],
    hasConfig: Object.keys(props).length > 0,
    settingsFields: fieldsFrom(props, m.uiHints as Record<string, { label?: string }> | undefined),
  };
}

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");

/** Every first-party manifest + Learn track in the repo (as if all installed). */
export async function staticCatalogInput(
  root = ROOT,
  opts: { patchManifest?: (m: Record<string, unknown>) => Record<string, unknown> } = {},
): Promise<CatalogInput & { pluginIds: string[] }> {
  const { buildUiTargets } = await import("../ui-targets/registry.js");
  const { CORE_TRACKS } = await import("../learn/guided/core/index.js");
  const { coreSetupChecks } = await import("../gateway/setup-status/core-checks.js");
  const plugins: PluginGuideInput[] = [];
  const v2: Array<Record<string, unknown>> = [];
  const learnTracks: LearnTrackGuideInput[] = [
    ...(CORE_TRACKS as unknown as LearnTrackGuideInput[]),
  ];
  const extDir = join(root, "extensions");
  for (const dir of readdirSync(extDir).sort()) {
    const mf = join(extDir, dir, "infinibot.plugin.json");
    if (!existsSync(mf)) continue;
    let m = JSON.parse(readFileSync(mf, "utf8")) as Record<string, unknown>;
    if (opts.patchManifest) m = opts.patchManifest(m);
    plugins.push(pluginInputFromManifest(m));
    if (m.manifestVersion === 2) v2.push(m);
    const learnRel = (m.contributes as { learn?: unknown } | undefined)?.learn;
    if (typeof learnRel === "string" && existsSync(join(extDir, dir, learnRel))) {
      const l = JSON.parse(readFileSync(join(extDir, dir, learnRel), "utf8")) as {
        tracks?: LearnTrackGuideInput[];
      };
      for (const t of l.tracks ?? []) learnTracks.push({ ...t, pluginId: String(m.id) });
    }
  }
  const targets = buildUiTargets({
    plugins: v2.map((m) => ({
      id: String(m.id),
      name: m.name as string,
      description: m.description as string,
      listing: m.listing as never,
      contributes: m.contributes as never,
    })),
    learnTracks: learnTracks as never,
    setupChecks: coreSetupChecks().map((c) => ({
      id: c.id,
      title: c.title,
      tabs: c.tabs,
      action: c.action,
      localOnly: c.localOnly,
      source: "core",
    })),
  });
  return { plugins, learnTracks, targets, cloud: false, pluginIds: plugins.map((p) => p.id) };
}

/** The live gateway's inputs (installed plugins only). */
export async function liveCatalogInput(): Promise<CatalogInput> {
  const { getUiTargetRegistry } = await import("../ui-targets/registry.js");
  const { targets, env } = await getUiTargetRegistry();
  const plugins: PluginGuideInput[] = [];
  try {
    const { getActivePluginRegistry } = await import("../plugins/runtime.js");
    for (const r of getActivePluginRegistry()?.plugins ?? []) {
      const rec = r as unknown as {
        id: string;
        name?: string;
        description?: string;
        manifestVersion?: number;
        contributes?: Record<string, unknown>;
        channelIds?: string[];
        providerIds?: string[];
        configSchema?: boolean;
        configJsonSchema?: { properties?: JsonSchemaProps };
        listing?: { tagline?: string };
      };
      plugins.push({
        id: rec.id,
        name: rec.name,
        description: rec.description,
        tagline: rec.listing?.tagline,
        manifestVersion: rec.manifestVersion,
        contributes: rec.contributes,
        channels: rec.channelIds ?? [],
        providers: rec.providerIds ?? [],
        hasConfig: Boolean(
          rec.configJsonSchema?.properties && Object.keys(rec.configJsonSchema.properties).length,
        ),
        settingsFields: fieldsFrom(rec.configJsonSchema?.properties),
      });
    }
  } catch {
    /* plugin runtime not loaded */
  }
  let learnTracks: LearnTrackGuideInput[] = [];
  try {
    const { buildGuidedCatalog } = await import("../learn/guided/catalog.js");
    const { learnCatalogPluginInputs } = await import("../gateway/server-methods/plugins.js");
    learnTracks = buildGuidedCatalog(learnCatalogPluginInputs())
      .tracks as unknown as LearnTrackGuideInput[];
  } catch {
    try {
      const { CORE_TRACKS } = await import("../learn/guided/core/index.js");
      learnTracks = CORE_TRACKS as unknown as LearnTrackGuideInput[];
    } catch {
      /* ignore */
    }
  }
  return { plugins, learnTracks, targets, cloud: env.cloud };
}
