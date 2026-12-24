/**
 * AI-first UI tools — the same four verbs for every brain (embedded API
 * models, local models, and Claude Code / Codex / OpenCode / Grok CLI brains
 * through the InfiniBot MCP server, which lists these like any agent tool):
 *
 *   ui_find      fuzzy search over every place (pages, tabs, panels, settings) and action
 *   ui_navigate  open a place in the user's own InfiniBot window + highlight it (deep link when none is open)
 *   ui_do        run an action — the same RPC / gated tool the UI's button uses, same approvals
 *   ui_state     what a place shows right now (its read RPC) / what the user is looking at
 *
 * Schemas are deliberately tiny: action parameter schemas are loaded lazily
 * (ui_find returns them for the top hits; ui_do returns the schema on a bad call).
 */

import { KG_PAGE_TARGET, KG_VIEW, isKgPageTarget } from "../../knowledge-graph/kg-view.js";
import { Type } from "@sinclair/typebox";

import { checkOwnerGate, isSharedSessionKey } from "../owner-access.js";
import { coerceString } from "../../shared/text/coerce.js";
import type { UiTarget } from "../../ui-targets/types.js";
import {
  describeParams,
  fillDeep,
  resolveEntities,
  entityRows,
  type Caller,
} from "../../ui-actions/params.js";
import { compact, runUiAction, unwrapToolResult } from "../../ui-actions/run.js";
import type { UiActionSpec } from "../../ui-actions/types.js";
import { type AnyAgentTool, jsonResult } from "./common.js";
import { callGatewayTool } from "./gateway.js";

type Opts = {
  agentSessionKey?: string;
  /** Every tool this agent has (ui_do runs plugin tools through them). */
  tools?: () => AnyAgentTool[];
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === "object" && !Array.isArray(v);

function agentIdOf(sessionKey?: string): string | undefined {
  const m = /^agent:([^:]+):/.exec(sessionKey ?? "");
  return m?.[1];
}

function dryRun(): boolean {
  return process.env.INFINIBOT_UI_DO_DRYRUN === "1";
}

async function linkFor(route: string | undefined): Promise<{ link?: string; deepLink?: string }> {
  if (!route) return {};
  try {
    const { gatewayLinkPair } = await import("../../notifications/public-base.js");
    const pair = gatewayLinkPair({ kind: "web", path: route });
    return { deepLink: pair.deepLink, ...(pair.webUrl ? { link: pair.webUrl } : {}) };
  } catch {
    return {};
  }
}

function makeCaller(opts: Opts): Caller {
  return async (s) => {
    if (s.rpc) return callGatewayTool(s.rpc, { timeoutMs: 30_000 }, s.params ?? {});
    if (s.tool) {
      const t = opts.tools?.().find((x) => x.name === s.tool);
      if (!t) throw new Error(`tool ${s.tool} unavailable`);
      return unwrapToolResult(await t.execute(`ui-ai-${Date.now()}`, s.params ?? {}));
    }
    return undefined;
  };
}

/** No InfiniBot window open (Telegram / voice / phone): the UI call fails with this. */
function noWindow(r: Record<string, unknown>): boolean {
  return (
    r.ok === false &&
    /no infinibot window|not connected|no connected|broadcaster not initialized/i.test(
      String(r.error ?? ""),
    )
  );
}

/** `params.node` (or highlight / id / name) for the knowledge-graph page. */
function kgNodeParam(params: Record<string, unknown>): string | undefined {
  for (const k of ["node", "highlight", "nodeId", "name", "id"]) {
    const v = params[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return undefined;
}

/** Glow a node on the graph page (the gateway opens the page when needed). */
async function highlightKgNode(
  node: string,
  params: Record<string, unknown>,
  sessionKey: string | undefined,
): Promise<Record<string, unknown>> {
  const { invokeUIControlAction } = await import("../../gateway/server-methods/ui-control.js");
  const hops = typeof params.hops === "number" ? params.hops : Number(params.hops) || 1;
  const r = (await invokeUIControlAction({
    action: "dispatch",
    view: KG_VIEW,
    op: "highlight_node",
    args: { node, hops },
    sessionKey,
    timeoutMs: 15_000,
  } as never)) as Record<string, unknown>;
  return {
    ok: r.ok !== false,
    highlighted: r.ok !== false,
    ...(r.ok === false ? { error: r.error, code: r.code } : { result: r.payload ?? r.result }),
  };
}

async function openInUi(
  target: string,
  text: string,
  sessionKey: string | undefined,
  highlight: boolean,
): Promise<Record<string, unknown>> {
  const { invokeUIControlAction } = await import("../../gateway/server-methods/ui-control.js");
  return invokeUIControlAction({
    action: highlight ? "highlight" : "navigate",
    target,
    ...(highlight ? { text, style: "pulse", durationMs: 9000 } : {}),
    sessionKey,
  } as never);
}

/**
 * Parameterised target + params → a concrete registered target id. Missing
 * params are guessed from the query ("channel settings for Alex") when the
 * target names entities.
 */
async function concretize(
  t: UiTarget,
  params: Record<string, unknown>,
  query: string | undefined,
  call: Caller,
): Promise<
  | { ok: true; target: UiTarget; resolved: Record<string, string> }
  | { ok: false; error: string; candidates?: unknown }
> {
  const values: Record<string, unknown> = { ...params };
  // Guess missing entity params from the user's words.
  for (const [name, spec] of Object.entries(t.entities ?? {})) {
    if (values[name] !== undefined || !query) continue;
    try {
      const rows = entityRows(
        await call({ rpc: spec.rpc, tool: spec.tool, params: spec.rpc ? spec.params : spec.args }),
        spec,
      );
      const q = ` ${query.toLowerCase()} `;
      const hits = rows.filter((r) =>
        r.labels.some(
          (l) =>
            (l.length > 1 && q.includes(` ${l.toLowerCase()} `.replace(/\s+/g, " "))) ||
            q.includes(l.toLowerCase()),
        ),
      );
      if (hits.length === 1) values[name] = hits[0]!.id;
    } catch {
      /* listing unavailable */
    }
  }
  const ent = await resolveEntities(t.entities, values, call);
  if (!ent.ok) return { ok: false, error: ent.error, candidates: ent.candidates };
  const required = (t.params ?? []).filter((p) => t.entities?.[p]);
  const missing = required.filter((p) => ent.params[p] === undefined || ent.params[p] === "");
  if (missing.length) {
    const spec = t.entities![missing[0]!]!;
    let candidates: unknown;
    try {
      candidates = entityRows(
        await call({ rpc: spec.rpc, tool: spec.tool, params: spec.rpc ? spec.params : spec.args }),
        spec,
      )
        .slice(0, 15)
        .map((r) => ({ id: r.id, label: r.labels[0] ?? r.id }));
    } catch {
      /* ignore */
    }
    return {
      ok: false,
      error: `which ${spec.noun ?? missing[0]}? pass params.${missing[0]}`,
      candidates,
    };
  }
  const filled = fillDeep(
    {
      route: t.route,
      reveal: t.reveal,
      selectors: t.selectors,
      fallbackSelectors: t.fallbackSelectors,
      state: t.state,
    },
    ent.params,
  );
  const suffix = (t.params ?? [])
    .filter((p) => ent.params[p] !== undefined && ent.params[p] !== "")
    .map((p) => `${p}=${encodeURIComponent(String(ent.params[p]))}`)
    .join("&");
  const labels = Object.fromEntries(
    Object.entries(ent.resolved).map(([k, r]) => [k, r.labels.join(" + ")]),
  );
  const concrete: UiTarget = {
    ...t,
    ...filled,
    id: suffix ? `${t.id}?${suffix}` : t.id,
    title: Object.values(labels).length
      ? `${t.title} (${Object.values(labels).join(", ")})`
      : t.title,
    params: undefined,
    entities: undefined,
    aliases: undefined,
  };
  const { registerConcreteUiTarget } = await import("../../ui-targets/registry.js");
  registerConcreteUiTarget(concrete);
  return { ok: true, target: concrete, resolved: labels };
}

/** Same rule as the browser runner: same path, every wanted query param present. */
export function routeReached(current: string, want: string): boolean {
  const [cp, cq] = current.split("?");
  const [wp, wq] = want.split("?");
  const norm = (x: string | undefined) => (x || "/").replace(/\/+$/, "") || "/";
  if (norm(cp) !== norm(wp)) return false;
  const have = new URLSearchParams(cq ?? "");
  for (const [k, v] of new URLSearchParams(wq ?? "")) if (have.get(k) !== v) return false;
  return true;
}

function actionSummary(a: UiActionSpec, withParams: boolean): Record<string, unknown> {
  return {
    id: a.id,
    title: a.title,
    ...(withParams && a.params ? { params: describeParams(a.params) } : {}),
    ...(a.risk && a.risk !== "safe" ? { risk: a.risk } : {}),
    ...(a.read ? { read: true } : {}),
    ...(a.target ? { shows: a.target } : {}),
    ...(withParams && a.description ? { about: a.description.slice(0, 200) } : {}),
  };
}

export function createUiAiTools(opts: Opts = {}): AnyAgentTool[] {
  const sessionKey = opts.agentSessionKey;
  const call = makeCaller(opts);

  const uiFind: AnyAgentTool = {
    label: "Find in InfiniBot",
    name: "ui_find",
    description:
      "Find any place (page, tab, panel, setting) or action in InfiniBot from the user's words. Returns target ids for ui_navigate and action ids (+ params) for ui_do. Covers core and every enabled plugin.",
    parameters: Type.Object({
      query: Type.String({
        description:
          "The user's words, e.g. 'skip calls past TP1', 'telegram login', 'move to another pc'.",
      }),
      limit: Type.Optional(Type.Number({ description: "Max results per kind (default 5)." })),
    }),
    execute: async (_id, args) => {
      const p = (args ?? {}) as { query?: string; limit?: number };
      const query = coerceString(p.query)?.trim() ?? "";
      if (!query) return jsonResult({ ok: false, error: "query required" });
      const limit = Math.max(1, Math.min(12, p.limit ?? 5));
      const { searchUiTargets, getUiTargetRegistry } = await import("../../ui-targets/registry.js");
      const { listUiActions, searchUiActions } = await import("../../ui-actions/registry.js");
      const [targets, { actions }, reg] = await Promise.all([
        searchUiTargets(query, { limit }),
        listUiActions(),
        getUiTargetRegistry(),
      ]);
      const acts = searchUiActions(actions, query, { limit, env: reg.env });
      const byTarget = new Map<string, string[]>();
      for (const a of actions)
        if (a.target) byTarget.set(a.target, [...(byTarget.get(a.target) ?? []), a.id]);
      return jsonResult({
        ok: true,
        targets: (targets as Array<Record<string, unknown> & { confidence: number }>).map((t) => {
          const full = reg.targets.find((x) => x.id === String(t.id));
          return {
            id: t.id,
            title: t.title,
            kind: t.kind,
            ...(t.available === false ? { available: false, why: t.unavailableReason } : {}),
            ...(full?.params?.length ? { params: full.params } : {}),
            ...(byTarget.get(String(t.id))?.length ? { actions: byTarget.get(String(t.id)) } : {}),
            confidence: t.confidence,
          };
        }),
        actions: acts.map((m, i) => ({
          ...actionSummary(m.action, i < 3),
          confidence: Number(m.confidence.toFixed(3)),
        })),
        next: "Show it: ui_navigate {target:<id>, params?}. Do it: ui_do {action:<id>, params}.",
      });
    },
  };

  const uiNavigate: AnyAgentTool = {
    label: "Open in InfiniBot",
    name: "ui_navigate",
    description:
      "Open any InfiniBot page, tab, panel or setting ON SCREEN for the user and highlight it — use for EVERY 'where is / show me / open / take me to' request (Community Manager, Channels, Agents, Settings, Plugins, Schedules, Backup & Transfer, Studio…) instead of describing the path. Opens it in the user's own InfiniBot window (sidebar dock, desktop app, mobile web, Cloud). Pass a target id from ui_find or the user's words as query; params fill per-item places ({source:'Alex'}). Returns a link when no InfiniBot window is open (Telegram / voice): send it.",
    parameters: Type.Object({
      target: Type.Optional(Type.String({ description: "Target id (ui_find), tab id or /route." })),
      query: Type.Optional(
        Type.String({ description: "The user's words when you don't know the id." }),
      ),
      params: Type.Optional(
        Type.Object(
          {},
          {
            additionalProperties: true,
            description:
              "Per-item params, e.g. {source:'Alex'} or {id:'coder'}. Knowledge graph: target page:memory/graph + {node:'InfiniBot', hops?} opens it and glows that node with its connected edges.",
          },
        ),
      ),
      text: Type.Optional(
        Type.String({ description: "Callout next to the highlight (one short line)." }),
      ),
      highlight: Type.Optional(
        Type.Boolean({ description: "Highlight after opening (default true)." }),
      ),
    }),
    execute: async (_id, args) => {
      const p = (args ?? {}) as {
        target?: string;
        query?: string;
        params?: Record<string, unknown>;
        text?: string;
        highlight?: boolean;
      };
      const targetIn = coerceString(p.target)?.trim();
      const query = coerceString(p.query)?.trim();
      if (!targetIn && !query) return jsonResult({ ok: false, error: "target or query required" });
      const { resolveUiTarget } = await import("../../ui-targets/registry.js");
      // Knowledge graph route / tab id + a node name → open + glow in one call.
      const kgNodeEarly = kgNodeParam(isRecord(p.params) ? p.params : {});
      if (targetIn && kgNodeEarly && isKgPageTarget(targetIn) && !targetIn.startsWith("page:")) {
        const kg = await highlightKgNode(
          kgNodeEarly,
          isRecord(p.params) ? p.params : {},
          sessionKey,
        );
        return jsonResult({ target: KG_PAGE_TARGET, node: kgNodeEarly, ...kg });
      }
      // Routes / tab ids go straight to the browser.
      if (targetIn && (targetIn.startsWith("/") || !targetIn.includes(":"))) {
        const r = await openInUi(targetIn, coerceString(p.text) ?? "", sessionKey, false);
        const route = targetIn.startsWith("/")
          ? targetIn
          : String((r as { result?: { route?: string } }).result?.route ?? `/${targetIn}`);
        return jsonResult(
          noWindow(r)
            ? {
                ok: true,
                opened: false,
                ...(await linkFor(route)),
                say: "Send the user this link.",
              }
            : { ...r, ...(await linkFor(route)) },
        );
      }
      const res = await resolveUiTarget({ target: targetIn?.split("?")[0], query });
      if (!res.ok) {
        return jsonResult({
          ok: false,
          code: res.reason === "ambiguous" ? "AMBIGUOUS_TARGET" : "TARGET_NOT_FOUND",
          candidates: res.candidates
            .slice(0, 6)
            .map((c) => ({ id: c.id, title: c.title, confidence: c.confidence })),
          instruction: "Pick one candidate id and call ui_navigate again (ui_find helps).",
        });
      }
      let target = res.target;
      let resolved: Record<string, string> | undefined;
      // `id?k=v` from an earlier call, or explicit params.
      const params: Record<string, unknown> = { ...(isRecord(p.params) ? p.params : {}) };
      if (targetIn?.includes("?"))
        for (const [k, v] of new URLSearchParams(targetIn.split("?")[1])) params[k] ??= v;
      if (target.params?.length) {
        const c = await concretize(target, params, query, call);
        if (!c.ok)
          return jsonResult({
            ok: false,
            code: "NEEDS_PARAM",
            error: c.error,
            candidates: c.candidates,
            target: target.id,
          });
        target = c.target;
        resolved = c.resolved;
      }
      if (!res.available) {
        return jsonResult({
          ok: false,
          code: "UNAVAILABLE",
          error: res.unavailableReason,
          fix: res.fixTarget
            ? { action: "ui_do plugins.enable or ui_navigate", target: res.fixTarget }
            : undefined,
        });
      }
      const text = coerceString(p.text) ?? "";
      let r = await openInUi(target.id, text, sessionKey, p.highlight !== false);
      let highlighted = p.highlight !== false && r.ok !== false;
      // The page opened but its highlight anchor isn't on screen (collapsed
      // sidebar, narrow window): that's still a successful navigation. If it
      // didn't even get there, retry as a plain navigate.
      if (r.ok === false && !noWindow(r)) {
        const reached = String((r.result as { route?: string } | undefined)?.route ?? "");
        if (!(target.route && reached && routeReached(reached, target.route))) {
          const nav = await openInUi(target.id, text, sessionKey, false);
          if (nav.ok !== false) r = nav;
        } else r = { ...r, ok: true };
        highlighted = false;
      }
      const links = await linkFor(target.route);
      if (noWindow(r))
        return jsonResult({
          ok: true,
          opened: false,
          target: target.id,
          title: target.title,
          ...links,
          say: links.link
            ? `No InfiniBot window is open: send this link so they can open ${target.title}.`
            : "No InfiniBot window is open and there is no public link; tell them where it is in one line.",
        });
      const result = isRecord(r.result) ? r.result : {};
      // Knowledge graph + a node name: glow that node (animated, connected edges).
      const kgNode = kgNodeParam(params);
      if (r.ok !== false && kgNode && isKgPageTarget(target.id)) {
        const kg = await highlightKgNode(kgNode, params, sessionKey);
        return jsonResult({
          ok: kg.ok !== false,
          target: target.id,
          title: target.title,
          route: result.route,
          node: kgNode,
          ...kg,
          ...links,
          say:
            kg.ok === false
              ? undefined
              : `Opened the knowledge graph and highlighted ${kgNode}. Say so in one line.`,
        });
      }
      return jsonResult({
        ok: r.ok !== false,
        target: target.id,
        title: target.title,
        ...(resolved ? { resolved } : {}),
        ...(r.ok === false ? { error: r.error } : {}),
        found: result.found,
        highlighted,
        route: result.route,
        ...links,
        say: r.ok === false ? undefined : `Opened ${target.title}. Say so in one line.`,
      });
    },
  };

  const uiDo: AnyAgentTool = {
    label: "Do it in InfiniBot",
    name: "ui_do",
    description:
      "Change / set up / turn on / connect anything in InfiniBot (plugins, channels, agents, schedules, theme, backups, community…) — the same RPC / tool the UI's button uses, same approval rules — then open the result on screen. Use for 'set up / turn on / change / connect X'. Get the action id from ui_find; pass the user's words for named things ({source:'both groups'}). approval_required → tell the user, wait_approval, repeat the same call.",
    parameters: Type.Object({
      action: Type.String({
        description:
          "Action id from ui_find (e.g. 'plugins.enable', 'infinitrade.copier.setting').",
      }),
      params: Type.Optional(
        Type.Object(
          {},
          { additionalProperties: true, description: "Action params (see ui_find)." },
        ),
      ),
      show: Type.Optional(
        Type.Boolean({ description: "Open + highlight the result afterwards (default true)." }),
      ),
    }),
    execute: async (_id, args) => {
      const p = (args ?? {}) as {
        action?: string;
        params?: Record<string, unknown>;
        show?: boolean;
      };
      const id = coerceString(p.action)?.trim() ?? "";
      if (!id) return jsonResult({ ok: false, error: "action required (ui_find returns ids)" });
      const { getUiAction, listUiActions, searchUiActions } =
        await import("../../ui-actions/registry.js");
      let action = await getUiAction(id);
      if (!action) {
        const { actions } = await listUiActions();
        const hits = searchUiActions(actions, id, { limit: 4 });
        if (
          hits[0] &&
          hits[0].confidence >= 0.7 &&
          (!hits[1] || hits[0].confidence - hits[1].confidence > 0.08)
        )
          action = hits[0].action;
        else
          return jsonResult({
            ok: false,
            code: "UNKNOWN_ACTION",
            candidates: hits.map((h) => actionSummary(h.action, true)),
            instruction: "Use one of these action ids (or ui_find).",
          });
      }
      const { listUiActions: list } = await import("../../ui-actions/registry.js");
      const { enabledPlugins } = await list();
      if (action.pluginId && !enabledPlugins.has(action.pluginId))
        return jsonResult({
          ok: false,
          code: "PLUGIN_OFF",
          error: `${action.pluginId} is turned off.`,
          fix: { action: "plugins.enable", params: { id: action.pluginId } },
        });
      const { invokeUIControlAction, broadcastUiSync } =
        await import("../../gateway/server-methods/ui-control.js");
      const { getUiTarget } = await import("../../ui-targets/registry.js");
      const params: Record<string, unknown> = {
        ...(isRecord(p.params) ? p.params : {}),
        ...(p.show === false ? { show: false } : {}),
      };
      const result = await runUiAction(action, params, {
        callRpc: (method, prm) => callGatewayTool(method, { timeoutMs: 60_000 }, prm),
        callTool: (name, a) => {
          const t = opts.tools?.().find((x) => x.name === name);
          return t ? Promise.resolve(t.execute(`ui-do-${Date.now()}`, a)) : undefined;
        },
        dispatchUi: async (view, op, a) => {
          const r = await invokeUIControlAction({
            action: "dispatch",
            view,
            op,
            args: a,
            sessionKey,
          } as never);
          return {
            ok: r.ok !== false,
            error: typeof r.error === "string" ? r.error : undefined,
            result: r.result ?? r.payload,
          };
        },
        gate: (toolName, a, reason) =>
          checkOwnerGate({ toolName, args: a, sessionKey, agentId: agentIdOf(sessionKey), reason }),
        show: async (target, text) => {
          const base = target.split("?")[0]!;
          let t = await getUiTarget(base);
          let id = target;
          if (t?.params?.length) {
            const prm: Record<string, unknown> = {};
            if (target.includes("?"))
              for (const [k, v] of new URLSearchParams(target.split("?")[1])) prm[k] = v;
            for (const k of t.params)
              if (prm[k] === undefined && params[k] !== undefined) prm[k] = params[k];
            const c = await concretize(t, prm, undefined, call);
            if (c.ok) ((t = c.target), (id = c.target.id));
          }
          const r = await openInUi(id, text, sessionKey, true);
          const links = await linkFor(t?.route);
          return noWindow(r)
            ? { opened: false, ...links }
            : { opened: r.ok !== false, target: id, ...links };
        },
        broadcast: (payload) => broadcastUiSync(payload),
        tabOf: async (target) => (await getUiTarget(target.split("?")[0]!))?.tab,
        shared: isSharedSessionKey(sessionKey),
        dryRun: dryRun(),
        by: agentIdOf(sessionKey),
      });
      if (!result.ok && result.code === "INVALID_PARAMS")
        (result as Record<string, unknown>).expected = describeParams(action.params);
      return jsonResult(result);
    },
  };

  const uiState: AnyAgentTool = {
    label: "Read InfiniBot screen",
    name: "ui_state",
    description:
      "What a place in InfiniBot shows right now (its live data), or — without an id — what the user is looking at in their window (route, tab, selection). Use before changing 'these settings' / 'this page'.",
    parameters: Type.Object({
      id: Type.Optional(
        Type.String({ description: "Target id (ui_find); omit for the user's current screen." }),
      ),
      params: Type.Optional(Type.Object({}, { additionalProperties: true })),
    }),
    execute: async (_id, args) => {
      const p = (args ?? {}) as { id?: string; params?: Record<string, unknown> };
      const { currentScreenFor } = await import("../../gateway/server-methods/ui-control.js");
      const { renderScreenLine } = await import("../../ui-actions/prompt.js");
      const screen = currentScreenFor(sessionKey);
      const screenOut = screen
        ? {
            route: screen.route,
            title: screen.title,
            ...(screen.context ? { context: screen.context } : {}),
            line: renderScreenLine(screen.context, screen),
          }
        : null;
      const id = coerceString(p.id)?.trim();
      const { getUiTarget, getUiTargetRegistry } = await import("../../ui-targets/registry.js");
      if (!id) {
        // Which registered place is that?
        let place: Record<string, unknown> | undefined;
        if (screen?.route) {
          const { targets } = await getUiTargetRegistry();
          const path = screen.route.split("?")[0];
          const t =
            targets.find((x) => x.route === screen.route) ??
            targets.find((x) => x.kind === "page" && x.route?.split("?")[0] === path);
          if (t) place = { id: t.id, title: t.title, ...(t.state ? { readable: true } : {}) };
        }
        return jsonResult({
          ok: true,
          open: Boolean(screen),
          screen: screenOut,
          ...(place ? { place } : {}),
          ...(screen ? {} : { note: "No InfiniBot window is open for this user." }),
        });
      }
      let t = await getUiTarget(id.split("?")[0]!);
      if (!t) return jsonResult({ ok: false, error: `unknown target ${id} (ui_find)` });
      const prm: Record<string, unknown> = { ...(isRecord(p.params) ? p.params : {}) };
      if (id.includes("?"))
        for (const [k, v] of new URLSearchParams(id.split("?")[1])) prm[k] ??= v;
      if (t.params?.length) {
        const c = await concretize(t, prm, undefined, call);
        if (!c.ok)
          return jsonResult({
            ok: false,
            code: "NEEDS_PARAM",
            error: c.error,
            candidates: c.candidates,
          });
        t = c.target;
      }
      // Walk up to the nearest place that declares a read.
      let reader: UiTarget | null = t;
      for (let i = 0; reader && !reader.state && reader.parent && i < 4; i++)
        reader = await getUiTarget(reader.parent);
      const state = reader?.state;
      const onScreen = Boolean(
        screen?.route && t.route && screen.route.split("?")[0] === t.route.split("?")[0],
      );
      if (!state)
        return jsonResult({
          ok: true,
          target: t.id,
          title: t.title,
          onScreen,
          screen: onScreen ? screenOut : undefined,
          note: "This place has no data read registered; ui_navigate opens it.",
        });
      try {
        const data = await call({
          rpc: state.rpc,
          tool: state.tool,
          params: fillDeep(state.rpc ? (state.params ?? {}) : (state.args ?? {}), prm),
        });
        return jsonResult({
          ok: true,
          target: t.id,
          title: t.title,
          onScreen,
          data: compact(data, 3500),
        });
      } catch (err) {
        return jsonResult({
          ok: false,
          target: t.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };

  return [uiFind, uiNavigate, uiDo, uiState];
}

/**
 * infinibot_help predates the ui_* tools and asks to be called before any
 * where/how answer; small models then answer with a breadcrumb instead of
 * opening the place. Point "show me / open / set up / change" at ui_navigate
 * and ui_do first (the knowledge module's own description stays intact).
 */
export function withAiFirstHelpDescription<T extends AnyAgentTool>(tool: T): T {
  return {
    ...tool,
    description:
      'For "where is / show me / open X" call ui_navigate (it opens it on screen) and for "set up / turn on / change X" call ui_find + ui_do (it does it) — not this. Use infinibot_help for HOW something works, WHY something is unavailable, and diagnostics. ' +
      (tool.description ?? ""),
  };
}
