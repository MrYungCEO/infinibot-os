/**
 * Agent tool — `knowledge_graph`: search, read and manage the user's knowledge
 * graph (every project, client, note, person, decision, issue, task … and the
 * links between them), and animate it in the user's open graph view.
 *
 * Every action is a `kg.*` gateway RPC (src/gateway/server-methods/kg.ts), the
 * same methods the graph page's buttons call, so writes share the objects' own
 * validation and approvals: deletes and merges go through the owner gate
 * (src/agents/owner-access.ts — "delete_node" is a destructive verb, "merge" is
 * listed as risky) exactly like other object deletes.
 *
 * UI actions (highlight / show_path / focus / filter / clear) open the graph in
 * the user's InfiniBot window when it isn't on screen and animate there:
 * "show me how Acme connects to the launch plan" → show_path {from, to}.
 */

import { Type } from "@sinclair/typebox";

import { stringEnum } from "../schema/typebox.js";
import { type AnyAgentTool, jsonResult } from "./common.js";
import { callGatewayTool } from "./gateway.js";

export const KG_TOOL_ACTIONS = [
  "search",
  "get",
  "path",
  "create_node",
  "update_node",
  "delete_node",
  "link",
  "relabel_link",
  "unlink",
  "merge",
  "highlight",
  "highlight_node",
  "show_path",
  "focus",
  "zoom_to",
  "select",
  "filter",
  "group",
  "toggle_hulls",
  "expand",
  "collapse",
  "layout_reset",
  "fit",
  "screenshot",
  "clear",
] as const;
export type KgToolAction = (typeof KG_TOOL_ACTIONS)[number];

const NODE_KINDS = [
  "note",
  "project",
  "task",
  "person",
  "decision",
  "issue",
  "opportunity",
  "client",
] as const;

const Schema = Type.Object({
  action: stringEnum(KG_TOOL_ACTIONS, {
    description:
      "search {query} · get {id, hops?} node + neighbours · path {from, to} shortest connection · " +
      "create_node {kind, label, tags?, notes?, linkTo?, linkLabel?} · update_node {id, label?, tags?, notes?, kind?} · " +
      "delete_node {id} · link {from, to, label?} · relabel_link {from, to, label} · unlink {from, to} · " +
      "merge {keep, merge:[ids]} · highlight / highlight_node {id:'InfiniBot', hops?} animated glow + connected edges · show_path {from, to} · " +
      "focus / zoom_to {id} · select {id|ids} · filter {kinds?, hide?, search?} · group {mode} · toggle_hulls {on?} · " +
      "expand / collapse {id} neighbours · layout_reset · fit · screenshot · clear. " +
      "Nodes are ids from search (e.g. note:abc) or plain names.",
  }),
  query: Type.Optional(Type.String({ description: "search: words to find." })),
  id: Type.Optional(Type.String({ description: "Node id or name." })),
  ids: Type.Optional(Type.Array(Type.String(), { description: "highlight/focus several nodes." })),
  from: Type.Optional(
    Type.String({ description: "path / link / show_path: start node (id or name)." }),
  ),
  to: Type.Optional(
    Type.String({ description: "path / link / show_path: end node (id or name)." }),
  ),
  hops: Type.Optional(
    Type.Number({ description: "get / highlight: neighbourhood depth 1-3 (default 1)." }),
  ),
  kind: Type.Optional(
    stringEnum(NODE_KINDS, { description: "create_node / update_node (change type)." }),
  ),
  label: Type.Optional(Type.String({ description: "Node title, or a link's relation label." })),
  tags: Type.Optional(Type.Array(Type.String())),
  notes: Type.Optional(Type.String({ description: "Body / description text." })),
  linkTo: Type.Optional(
    Type.String({ description: "create_node: link the new node to this node." }),
  ),
  linkLabel: Type.Optional(Type.String()),
  keep: Type.Optional(Type.String({ description: "merge: the node that survives." })),
  merge: Type.Optional(
    Type.Array(Type.String(), { description: "merge: duplicates folded into keep, then deleted." }),
  ),
  kinds: Type.Optional(
    Type.Array(Type.String(), { description: "search / filter: node kinds to show." }),
  ),
  hide: Type.Optional(Type.Array(Type.String(), { description: "filter: node kinds to hide." })),
  search: Type.Optional(Type.String({ description: "filter: search text in the open graph." })),
  limit: Type.Optional(Type.Number()),
  mode: Type.Optional(Type.String({ description: "group: orbit | brain | project | status | …" })),
  on: Type.Optional(Type.Boolean({ description: "toggle_hulls: true / false (omit = toggle)." })),
});

type Caller = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** tool action → RPC + params (pure; exported for tests). */
export function kgRpcFor(
  action: KgToolAction,
  a: Record<string, unknown>,
  sessionKey?: string,
): { method: string; params: Record<string, unknown> } {
  const pick = (...keys: string[]) => {
    const out: Record<string, unknown> = {};
    for (const k of keys) if (a[k] !== undefined) out[k] = a[k];
    return out;
  };
  const ui = (op: string, extra: Record<string, unknown>) => ({
    method: "kg.ui",
    params: { op, ...extra, ...(sessionKey ? { sessionKey } : {}) },
  });
  switch (action) {
    case "search":
      return { method: "kg.search", params: pick("query", "kinds", "limit") };
    case "get":
      return { method: "kg.node.get", params: pick("id", "hops", "limit") };
    case "path":
      return { method: "kg.path", params: pick("from", "to") };
    case "create_node":
      return {
        method: "kg.node.create",
        params: pick("kind", "label", "tags", "notes", "linkTo", "linkLabel"),
      };
    case "update_node":
      return { method: "kg.node.update", params: pick("id", "label", "tags", "notes", "kind") };
    case "delete_node":
      return { method: "kg.node.delete", params: pick("id") };
    case "link":
      return { method: "kg.link", params: pick("from", "to", "label") };
    case "relabel_link":
      return { method: "kg.link.update", params: pick("from", "to", "label") };
    case "unlink":
      return { method: "kg.unlink", params: pick("from", "to") };
    case "merge":
      return { method: "kg.merge", params: pick("keep", "merge") };
    case "highlight":
    case "highlight_node":
      return ui("highlight", pick("id", "ids", "hops"));
    case "show_path":
      return ui("path", pick("from", "to"));
    case "focus":
      return ui("focus", pick("id", "ids"));
    case "select":
      return ui("select", pick("id", "ids"));
    case "zoom_to":
      return ui("zoom_to", pick("id"));
    case "expand":
    case "collapse":
      return ui(action, pick("id", "hops"));
    case "group":
      return ui("group", pick("mode"));
    case "toggle_hulls":
      return ui("toggle_hulls", pick("on"));
    case "layout_reset":
    case "fit":
    case "screenshot":
      return ui(action, {});
    case "filter":
      return ui("filter", pick("kinds", "hide", "search"));
    case "clear":
      return ui("clear", {});
  }
}

export function createKnowledgeGraphTool(opts?: {
  agentSessionKey?: string;
  call?: Caller;
}): AnyAgentTool {
  const call: Caller =
    opts?.call ?? ((method, params) => callGatewayTool(method, { timeoutMs: 30_000 }, params));
  return {
    name: "knowledge_graph",
    label: "Knowledge Graph",
    description:
      "The user's knowledge graph: every project, client, note, task, person, decision, issue, opportunity, report, " +
      "agent and file, and how they connect. Read it (search, get a node + neighbours, find the path between two), " +
      "manage it (create / update / delete nodes, link / relabel / unlink, merge duplicates) and SHOW it: highlight, " +
      "show_path, focus and filter animate the graph in the user's InfiniBot window (it opens the graph if needed). " +
      'For "how does X connect to Y" call show_path {from:X, to:Y} and read back its text. Names work wherever ids do.',
    parameters: Schema,
    execute: async (_id: string, args: Record<string, unknown>) => {
      const action = String(args.action ?? "") as KgToolAction;
      if (!(KG_TOOL_ACTIONS as readonly string[]).includes(action))
        return jsonResult({
          ok: false,
          error: `Unknown action. Use one of: ${KG_TOOL_ACTIONS.join(", ")}`,
        });
      const { method, params } = kgRpcFor(action, args, opts?.agentSessionKey);
      try {
        const res = await call(method, params);
        if (action === "screenshot") return jsonResult(await saveGraphShot(res));
        return jsonResult(res ?? { ok: true });
      } catch (err) {
        const e = err as { message?: string; details?: unknown };
        return jsonResult({
          ok: false,
          action,
          error: e?.message ?? String(err),
          ...(e?.details ? { details: e.details } : {}),
        });
      }
    },
  };
}

/** kg.ui screenshot → PNG file under the state dir (never a base64 blob in the transcript). */
async function saveGraphShot(res: unknown): Promise<Record<string, unknown>> {
  const r = (res && typeof res === "object" ? res : {}) as Record<string, unknown>;
  const inner = (r.result && typeof r.result === "object" ? r.result : {}) as Record<
    string,
    unknown
  >;
  const m = /^data:image\/png;base64,(.+)$/.exec(
    typeof inner.dataUrl === "string" ? inner.dataUrl : "",
  );
  if (!m) return { ...r, result: { ...inner, dataUrl: undefined } };
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const { resolveStateDir } = await import("../../config/paths.js");
  const dir = path.join(resolveStateDir(), "media", "ui-screenshots");
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `knowledge-graph-${Date.now()}.png`);
  await fs.writeFile(file, Buffer.from(m[1], "base64"));
  const { dataUrl: _drop, ...meta } = inner;
  return { ...r, result: { ...meta, path: file } };
}
