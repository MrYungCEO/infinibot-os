/**
 * Gateway-side AI-first action registry: core actions (./core.ts) + every
 * enabled v2 plugin's `contributes.ui.actions`, searchable with the same
 * deterministic resolver the UI target registry uses.
 */

import { searchTargets } from "../ui-targets/resolve.js";
import type { UiTarget, UiTargetEnv } from "../ui-targets/types.js";
import { CORE_ACTIONS } from "./core.js";
import type { UiActionSpec } from "./types.js";

export type PluginActionSource = {
  id: string;
  enabled?: boolean;
  status?: string;
  contributes?: { ui?: { actions?: unknown[] } };
};

let pluginSourceProvider: (() => PluginActionSource[]) | null = null;

/** Tests / alternate hosts. */
export function setUiActionPluginProvider(fn: (() => PluginActionSource[]) | null): void {
  pluginSourceProvider = fn;
}

async function pluginSources(): Promise<PluginActionSource[]> {
  if (pluginSourceProvider) return pluginSourceProvider();
  try {
    const { getActivePluginRegistry } = await import("../plugins/runtime.js");
    return (getActivePluginRegistry()?.plugins ?? []) as unknown as PluginActionSource[];
  } catch {
    return [];
  }
}

/** Pure: actions from explicit plugin sources (plus core). */
export function buildUiActions(plugins: PluginActionSource[]): UiActionSpec[] {
  const out: UiActionSpec[] = CORE_ACTIONS.map((a) => ({ ...a, source: "core" as const }));
  const seen = new Set(out.map((a) => a.id));
  for (const p of plugins) {
    for (const raw of p.contributes?.ui?.actions ?? []) {
      const a = raw as UiActionSpec;
      if (!a || typeof a.id !== "string" || seen.has(a.id)) continue;
      seen.add(a.id);
      out.push({ ...a, pluginId: p.id, source: "plugin-manifest" });
    }
  }
  return out;
}

export function isPluginLoaded(p: PluginActionSource): boolean {
  return p.enabled !== false && (p.status ?? "loaded") === "loaded";
}

export async function listUiActions(opts: { includeDisabled?: boolean } = {}): Promise<{
  actions: UiActionSpec[];
  enabledPlugins: Set<string>;
}> {
  const plugins = await pluginSources();
  const enabledPlugins = new Set(plugins.filter(isPluginLoaded).map((p) => p.id));
  const all = buildUiActions(plugins);
  return {
    actions: opts.includeDisabled
      ? all
      : all.filter((a) => !a.pluginId || enabledPlugins.has(a.pluginId)),
    enabledPlugins,
  };
}

export async function getUiAction(id: string): Promise<UiActionSpec | undefined> {
  const { actions } = await listUiActions({ includeDisabled: true });
  const want = id.trim().replace(/^action:/, "");
  return (
    actions.find((a) => a.id === want) ??
    actions.find((a) => a.id.toLowerCase() === want.toLowerCase())
  );
}

/** Actions as pseudo-targets so the target resolver can rank them. */
export function actionAsTarget(a: UiActionSpec): UiTarget {
  return {
    id: `action:${a.id}`,
    kind: "control",
    title: a.title,
    description: a.description,
    keywords: [...(a.keywords ?? []), ...(a.pluginId ? [a.pluginId] : [])],
    source: "curated",
    ...(a.pluginId ? { pluginId: a.pluginId, availability: { plugin: a.pluginId } } : {}),
  };
}

export function searchUiActions(
  actions: UiActionSpec[],
  query: string,
  opts: { limit?: number; env?: UiTargetEnv } = {},
): Array<{ action: UiActionSpec; confidence: number }> {
  const byId = new Map(actions.map((a) => [`action:${a.id}`, a]));
  return searchTargets(actions.map(actionAsTarget), query, {
    limit: opts.limit ?? 6,
    env: opts.env,
  })
    .map((m) => ({ action: byId.get(m.target.id)!, confidence: m.confidence }))
    .filter((m) => m.action);
}

/** Map target id → action ids that change it (for coverage + ui_find). */
export function actionsByTarget(actions: UiActionSpec[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const a of actions) {
    if (!a.target) continue;
    const key = a.target;
    m.set(key, [...(m.get(key) ?? []), a.id]);
  }
  return m;
}
