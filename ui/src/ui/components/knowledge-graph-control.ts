/**
 * Knowledge-graph UIControlBus contract (pure, unit-tested).
 *
 * The graph page registers ONE controller under two view names:
 *   • "knowledge-graph"  — the canonical name (matches the page id / targets)
 *   • "knowledge_graph"  — legacy alias (older kg.ui / knowledge_graph tool builds)
 *
 * Every action accepts nodes by id ("project:abc") OR by name ("InfiniBot");
 * names are resolved against the loaded graph first, then the gateway
 * (kg.search) for nodes on layers that are not switched on yet.
 */

import { resolveNodeRef, type KgNodeLike } from "../../../../src/knowledge-graph/graph-query";

export const KG_VIEW_NAME = "knowledge-graph";
export const KG_VIEW_ALIASES = ["knowledge_graph"] as const;

export const KG_VIEW_DESCRIPTION =
  "Knowledge graph page (Memory › Knowledge graph, route /memory?view=graph). Nodes are ids or plain names. " +
  "highlight_node {node:'InfiniBot', hops?} glows the node with animated connected edges; focus / zoom_to flies the camera; " +
  "show_path {from,to} animates the shortest path; search / filter / expand / collapse / groups / hulls / layout_reset; " +
  "add_node / edit_node / delete_node / link / edit_edge / unlink manage it; screenshot returns the graph canvas.";

export interface KgActionDoc {
  type: string;
  args?: Record<string, string>;
  doc: string;
}

/** The documented action set (list_views shows exactly this). */
export const KG_ACTIONS: KgActionDoc[] = [
  { type: "highlight_node", args: { node: "name or id (or nodes: string[])", hops: "1-3 (default 1)" }, doc: "Animated gold glow on the node + its connected edges/neighbours (particles flow outward), rest dims, camera frames it." },
  { type: "focus", args: { node: "name or id" }, doc: "Fly the camera to a node and pulse it (alias: zoom_to, focus_node)." },
  { type: "zoom_to", args: { node: "name or id (optional)", zoom: "number (2D scale, optional)" }, doc: "Zoom to a node, or set/fit the zoom when no node is given." },
  { type: "select", args: { node: "name or id (or nodes: string[])" }, doc: "Select node(s) — opens the inspector / bulk bar." },
  { type: "clear_highlight", doc: "Clear highlight, path, tags and search (alias: clear)." },
  { type: "search", args: { query: "text", fly: "boolean (default true)" }, doc: "Type into the graph search; returns the top matches and flies to the best one." },
  { type: "filter", args: { kinds: "string[] show only", hide: "string[]", show: "string[] add", search: "string" }, doc: "Filter by node type (project, client, note, person, decision, issue, task, topic, idea, opportunity, …)." },
  { type: "group", args: { mode: "orbit | brain | kind | project | client | … (see state.groupModes)" }, doc: "Change how nodes are grouped." },
  { type: "toggle_hulls", args: { on: "boolean (omit = toggle)" }, doc: "Show/hide group region hulls." },
  { type: "expand", args: { node: "name or id", hops: "1-3" }, doc: "Expand a node's neighbours (projects load their tasks); grows the highlight ring." },
  { type: "collapse", args: { node: "name or id" }, doc: "Collapse a node's expanded neighbours." },
  { type: "show_path", args: { from: "name or id", to: "name or id" }, doc: "Animate the shortest path between two nodes, hop by hop (alias: path)." },
  { type: "add_node", args: { kind: "note|project|task|person|decision|issue|opportunity|client", label: "title", tags: "string[]", notes: "text", linkTo: "name or id", linkLabel: "relation" }, doc: "Create a node (optionally linked); it flies into view." },
  { type: "edit_node", args: { node: "name or id", label: "new title", kind: "new type", tags: "string[]", notes: "text" }, doc: "Edit a node's title / type / tags / notes." },
  { type: "delete_node", args: { node: "name or id", confirm: "true to delete without the dialog" }, doc: "Delete a node (opens the confirm dialog unless confirm:true). Undo is available." },
  { type: "link", args: { from: "name or id", to: "name or id", label: "relation" }, doc: "Link two nodes (alias: add_edge)." },
  { type: "edit_edge", args: { from: "name or id", to: "name or id", label: "new relation" }, doc: "Relabel the link between two nodes." },
  { type: "unlink", args: { from: "name or id", to: "name or id" }, doc: "Remove the link between two nodes (alias: delete_edge)." },
  { type: "layout_reset", doc: "Forget saved positions and re-run the layout." },
  { type: "fit", doc: "Frame the whole graph (alias: reset_view)." },
  { type: "screenshot", args: { maxWidth: "px (default 1280)" }, doc: "PNG data URL of the graph canvas (for a full window use ui_control action:'screenshot')." },
];

const ALIASES: Record<string, string> = {
  highlight: "highlight_node",
  highlight_text: "highlight_node",
  glow: "highlight_node",
  spotlight: "highlight_node",
  focus_node: "focus",
  fly_to: "focus",
  path: "show_path",
  find_path: "show_path",
  clear: "clear_highlight",
  reset_highlight: "clear_highlight",
  add_edge: "link",
  link_nodes: "link",
  delete_edge: "unlink",
  remove_edge: "unlink",
  relabel_edge: "edit_edge",
  create_node: "add_node",
  update_node: "edit_node",
  remove_node: "delete_node",
  expand_neighbors: "expand",
  collapse_neighbors: "collapse",
  hulls: "toggle_hulls",
  set_group: "group",
  group_by: "group",
  reset_layout: "layout_reset",
  reset_view: "fit",
};

/** Canonical action name for a wire-level op (aliases folded in). */
export function canonicalKgAction(type: string): string {
  const t = String(type ?? "").trim().toLowerCase().replace(/-/g, "_");
  return ALIASES[t] ?? t;
}

export function isKgAction(type: string): boolean {
  const t = canonicalKgAction(type);
  return KG_ACTIONS.some((a) => a.type === t);
}

const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim()) : typeof v === "string" && v.trim() ? [v.trim()] : [];

/** Every node reference an action carries (nodes[] / ids[] / node / id / name / query / text). */
export function nodeRefsOf(a: Record<string, unknown>, keys: string[] = ["nodes", "ids", "node", "id", "name", "query", "text"]): string[] {
  for (const k of keys) {
    const v = strList(a[k]);
    if (v.length) return v;
  }
  return [];
}

export interface ResolvedRefs<N extends KgNodeLike> {
  nodes: N[];
  /** References that did not resolve on the loaded graph (try the gateway). */
  missing: string[];
  /** References that matched several nodes — the agent should pass an id. */
  ambiguous: Array<{ ref: string; candidates: Array<{ id: string; kind: string; label: string }> }>;
}

/** Resolve names / ids against the loaded nodes. */
export function resolveRefs<N extends KgNodeLike>(nodes: readonly N[], refs: string[]): ResolvedRefs<N> {
  const out: ResolvedRefs<N> = { nodes: [], missing: [], ambiguous: [] };
  for (const ref of refs) {
    const r = resolveNodeRef(nodes, ref);
    if (r.ok) {
      if (!out.nodes.includes(r.node)) out.nodes.push(r.node);
    } else if (r.candidates.length) out.ambiguous.push({ ref, candidates: r.candidates });
    else out.missing.push(ref);
  }
  return out;
}

export interface KgStateInput {
  nodes: ReadonlyArray<{ id: string; kind: string; label: string }>;
  edges: ReadonlyArray<{ source: string; target: string; rel?: string }>;
  degree?: (id: string) => number;
  maxNodes?: number;
  maxEdges?: number;
}

/**
 * Compact node/edge listing for get_state: hubs first (by degree) so a capped
 * list still names the nodes an owner is likely to ask about.
 */
export function compactGraphState(s: KgStateInput) {
  const maxN = s.maxNodes ?? 250;
  const maxE = s.maxEdges ?? 400;
  const deg = s.degree ?? (() => 0);
  const ranked = [...s.nodes].sort((a, b) => deg(b.id) - deg(a.id) || a.label.localeCompare(b.label));
  const nodes = ranked.slice(0, maxN).map((n) => ({ id: n.id, kind: n.kind, label: n.label, degree: deg(n.id) }));
  const listed = new Set(nodes.map((n) => n.id));
  const edges = s.edges
    .filter((e) => listed.has(e.source) && listed.has(e.target))
    .slice(0, maxE)
    .map((e) => ({ source: e.source, target: e.target, rel: e.rel ?? "linked" }));
  return {
    counts: { nodes: s.nodes.length, edges: s.edges.length },
    nodes,
    edges,
    truncated: s.nodes.length > nodes.length || edges.length < s.edges.length,
  };
}
