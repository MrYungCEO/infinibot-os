/**
 * `contributes.ui` in a v2 plugin manifest: the plugin's addressable UI
 * targets (tabs, panels, per-item places) and actions (settings + primary
 * buttons → their RPC / tool). Parsed + linted here; dependency-free so the
 * manifest parser, the UI tests and the coverage script share it.
 *
 *   "contributes": {
 *     "ui": {
 *       "targets": [{ "id": "plugin:infinitrade/copier/strategy", "title": "Signal Copier › Strategy",
 *                     "route": "/infinitrade/copier", "reveal": [...], "selectors": [...] }],
 *       "actions": [{ "id": "infinitrade.copier.source.enable", "title": "Turn a copier source on/off",
 *                     "rpc": "infinitrade.copier.sources.setEnabled", "target": "plugin:infinitrade/copier/feed",
 *                     "params": { "type": "object", "properties": { ... } } }]
 *     }
 *   }
 *
 * Lint rules (a manifest that breaks them does not load — new pages and
 * actions can't ship half-registered):
 *   - action ids start with `<pluginId>.`; target ids with `plugin:<pluginId>/` or `page:`
 *   - an action names exactly one of `rpc` (declared in contributes.rpc / rpcAliases) or
 *     `tool` (declared in contributes.tools)
 *   - a write RPC can't be declared `read: true`; risk is safe | confirm | approval
 *   - a target's route path belongs to one of the plugin's pages (or /plugins)
 *   - every `{param}` placeholder used by a target is declared in `params`
 */

import type { UiActionSpec, UiEntitySpec, UiParamSchema } from "./types.js";

export type ParsedPluginUi = {
  targets: Array<Record<string, unknown>>;
  actions: UiActionSpec[];
};

type Ctx = {
  pluginId: string;
  /** method → scope ("read" | "write" | "admin" | undefined). */
  rpc: Map<string, string | undefined>;
  tools: Set<string>;
  /** Page route paths the plugin contributes (`/infinitrade/copier`). */
  pageRoutes: string[];
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const strs = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];

const RISKS = new Set(["safe", "confirm", "approval"]);
const KINDS = new Set(["page", "section", "nav", "control", "plugin", "setup-check", "modal"]);

/** `{name}` placeholders used anywhere in a JSON value. */
export function placeholdersIn(value: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string") for (const m of v.matchAll(/\{([a-zA-Z][\w]*)\}/g)) out.add(m[1]!);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (isRecord(v)) Object.values(v).forEach(walk);
  };
  walk(value);
  return [...out];
}

function parseEntities(v: unknown, where: string): Record<string, UiEntitySpec> | string {
  if (v === undefined) return {};
  if (!isRecord(v)) return `${where}.entities must be an object`;
  const out: Record<string, UiEntitySpec> = {};
  for (const [k, e] of Object.entries(v)) {
    if (!isRecord(e)) return `${where}.entities.${k} must be an object`;
    if (!str(e.rpc) && !str(e.tool)) return `${where}.entities.${k} needs rpc or tool`;
    out[k] = {
      ...(str(e.rpc) ? { rpc: str(e.rpc) } : {}),
      ...(str(e.tool) ? { tool: str(e.tool) } : {}),
      ...(isRecord(e.args) ? { args: e.args } : {}),
      ...(isRecord(e.params) ? { params: e.params } : {}),
      ...(str(e.list) ? { list: str(e.list) } : {}),
      ...(str(e.id) ? { id: str(e.id) } : {}),
      ...(strs(e.label).length ? { label: strs(e.label) } : {}),
      ...(str(e.noun) ? { noun: str(e.noun) } : {}),
    };
  }
  return out;
}

function routePath(route: string): string {
  return (route.split("?")[0] ?? "").replace(/\/+$/, "") || "/";
}

function parseTarget(raw: unknown, i: number, ctx: Ctx): Record<string, unknown> | string {
  const where = `contributes.ui.targets[${i}]`;
  if (!isRecord(raw)) return `${where} must be an object`;
  const id = str(raw.id);
  const title = str(raw.title);
  if (!id || !title) return `${where} needs id + title`;
  if (!id.startsWith(`plugin:${ctx.pluginId}/`) && !id.startsWith("page:"))
    return `${where}: id "${id}" must start with "plugin:${ctx.pluginId}/"`;
  const kind = str(raw.kind) ?? "section";
  if (!KINDS.has(kind)) return `${where}: unknown kind "${kind}"`;
  const route = str(raw.route);
  if (route) {
    const p = routePath(route);
    const ok =
      p === "/plugins" ||
      ctx.pageRoutes.some((r) => p === routePath(r) || p.startsWith(`${routePath(r)}/`));
    if (!ok) return `${where}: route "${route}" is not one of the plugin's pages`;
  }
  const params = strs(raw.params);
  const used = placeholdersIn([raw.route, raw.reveal, raw.selectors, raw.fallbackSelectors]);
  const missing = used.filter((u) => !params.includes(u));
  if (missing.length) return `${where}: placeholder {${missing[0]}} is not declared in params`;
  const entities = parseEntities(raw.entities, where);
  if (typeof entities === "string") return entities;
  if (isRecord(raw.state)) {
    const sr = str(raw.state.rpc);
    if (sr && !ctx.rpc.has(sr)) return `${where}.state.rpc "${sr}" is not in contributes.rpc`;
  }
  return {
    ...raw,
    id,
    title,
    kind,
    ...(params.length ? { params } : {}),
    ...(Object.keys(entities).length ? { entities } : {}),
    pluginId: ctx.pluginId,
    availability: { ...(isRecord(raw.availability) ? raw.availability : {}), plugin: ctx.pluginId },
    source: "plugin-manifest",
  };
}

function parseParams(v: unknown): UiParamSchema | undefined {
  return isRecord(v) ? (v as UiParamSchema) : undefined;
}

function parseAction(raw: unknown, i: number, ctx: Ctx): UiActionSpec | string {
  const where = `contributes.ui.actions[${i}]`;
  if (!isRecord(raw)) return `${where} must be an object`;
  const id = str(raw.id);
  const title = str(raw.title);
  if (!id || !title) return `${where} needs id + title`;
  if (!id.startsWith(`${ctx.pluginId}.`))
    return `${where}: id "${id}" must start with "${ctx.pluginId}."`;
  const rpc = str(raw.rpc);
  const tool = str(raw.tool);
  if (Boolean(rpc) === Boolean(tool)) return `${where} (${id}) needs exactly one of rpc / tool`;
  if (rpc && !ctx.rpc.has(rpc))
    return `${where} (${id}): rpc "${rpc}" is not declared in contributes.rpc`;
  if (tool && !ctx.tools.has(tool))
    return `${where} (${id}): tool "${tool}" is not declared in contributes.tools`;
  const risk = str(raw.risk) ?? "safe";
  if (!RISKS.has(risk)) return `${where} (${id}): risk must be safe | confirm | approval`;
  const scope = rpc ? (ctx.rpc.get(rpc) ?? "write") : undefined;
  if (raw.read === true && scope && scope !== "read")
    return `${where} (${id}): read:true but ${rpc} is a ${scope} method`;
  const entities = parseEntities(raw.entities, where);
  if (typeof entities === "string") return entities;
  const fanOut = str(raw.fanOut);
  if (fanOut && !entities[fanOut]) return `${where} (${id}): fanOut "${fanOut}" has no entity`;
  return {
    id,
    title,
    ...(str(raw.description) ? { description: str(raw.description) } : {}),
    ...(strs(raw.keywords).length ? { keywords: strs(raw.keywords) } : {}),
    ...(str(raw.target) ? { target: str(raw.target) } : {}),
    ...(strs(raw.covers).length ? { covers: strs(raw.covers) } : {}),
    ...(rpc ? { rpc } : {}),
    ...(tool ? { tool } : {}),
    ...(isRecord(raw.fixed) ? { fixed: raw.fixed } : {}),
    ...(isRecord(raw.map) ? { map: raw.map as Record<string, string> } : {}),
    ...(str(raw.pathValueInto) ? { pathValueInto: str(raw.pathValueInto) } : {}),
    ...(parseParams(raw.params) ? { params: parseParams(raw.params) } : {}),
    ...(Object.keys(entities).length ? { entities } : {}),
    ...(fanOut ? { fanOut } : {}),
    risk: risk as UiActionSpec["risk"],
    ...(scope ? { scope: scope as UiActionSpec["scope"] } : {}),
    ...(raw.read === true ? { read: true } : {}),
    ...(raw.ownerOnly === true ? { ownerOnly: true } : {}),
    ...(str(raw.doneText) ? { doneText: str(raw.doneText) } : {}),
    pluginId: ctx.pluginId,
    availability: { ...(isRecord(raw.availability) ? raw.availability : {}), plugin: ctx.pluginId },
    source: "plugin-manifest",
  };
}

/**
 * Parse + lint `contributes.ui`. Returns an error string (manifest refused)
 * or the normalised block. `undefined` input → empty block.
 */
export function parsePluginUiContribution(
  raw: unknown,
  input: {
    pluginId: string;
    rpc: Array<{ method: string; scope?: string }>;
    rpcAliases?: Array<{ method: string; target: string }>;
    tools: string[];
    pages: Array<{ route: string }>;
  },
): ParsedPluginUi | string {
  if (raw === undefined || raw === null) return { targets: [], actions: [] };
  if (!isRecord(raw)) return "contributes.ui must be an object { targets?, actions? }";
  const rpc = new Map<string, string | undefined>();
  for (const r of input.rpc) rpc.set(r.method, r.scope);
  for (const a of input.rpcAliases ?? [])
    if (!rpc.has(a.method)) rpc.set(a.method, rpc.get(a.target));
  const ctx: Ctx = {
    pluginId: input.pluginId,
    rpc,
    tools: new Set(input.tools),
    pageRoutes: input.pages.map((p) => p.route),
  };
  const targets: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  for (const [i, t] of (Array.isArray(raw.targets) ? raw.targets : []).entries()) {
    const r = parseTarget(t, i, ctx);
    if (typeof r === "string") return r;
    if (seen.has(r.id as string)) return `contributes.ui.targets: duplicate id "${String(r.id)}"`;
    seen.add(r.id as string);
    targets.push(r);
  }
  const actions: UiActionSpec[] = [];
  const seenA = new Set<string>();
  for (const [i, a] of (Array.isArray(raw.actions) ? raw.actions : []).entries()) {
    const r = parseAction(a, i, ctx);
    if (typeof r === "string") return r;
    if (seenA.has(r.id)) return `contributes.ui.actions: duplicate id "${r.id}"`;
    seenA.add(r.id);
    actions.push(r);
  }
  return { targets, actions };
}
