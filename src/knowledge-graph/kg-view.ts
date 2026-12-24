/**
 * Gateway-side facts about the knowledge-graph UIControlBus view (the browser
 * side lives in ui/src/ui/components/knowledge-graph-control.ts).
 *
 * The view only exists while the graph page is mounted, so the gateway opens
 * the page itself (page:memory/graph) when a get_state / dispatch / highlight
 * addresses it and the tab answers "view not registered".
 */

export const KG_VIEW = "knowledge-graph";
export const KG_VIEW_NAMES = ["knowledge-graph", "knowledge_graph", "kg", "graph"] as const;
export const KG_PAGE_TARGET = "page:memory/graph";
export const KG_PAGE_ROUTE = "/memory?view=graph";
export const KG_TARGET_ALIASES = [
  KG_PAGE_TARGET,
  "page:knowledge-graph",
  "page:knowledge_graph",
  "knowledge-graph",
  "knowledge_graph",
] as const;

export function isKgViewName(view: unknown): boolean {
  return (
    typeof view === "string" &&
    (KG_VIEW_NAMES as readonly string[]).includes(view.trim().toLowerCase())
  );
}

export function isKgPageTarget(target: unknown): boolean {
  if (typeof target !== "string") return false;
  const t = target.trim().split("?")[0].toLowerCase();
  return (
    (KG_TARGET_ALIASES as readonly string[]).includes(t) ||
    (t === "/memory" && /view=graph/.test(target))
  );
}

export function isViewNotRegistered(r: { ok?: unknown; error?: unknown }): boolean {
  return (
    r.ok === false &&
    typeof r.error === "string" &&
    /view not registered|unknown view/i.test(r.error)
  );
}

/** The documented actions (kept in sync with KG_ACTIONS in the UI; asserted by tests). */
export const KG_VIEW_ACTIONS = [
  "highlight_node",
  "focus",
  "zoom_to",
  "select",
  "clear_highlight",
  "search",
  "filter",
  "group",
  "toggle_hulls",
  "expand",
  "collapse",
  "show_path",
  "add_node",
  "edit_node",
  "delete_node",
  "link",
  "edit_edge",
  "unlink",
  "layout_reset",
  "fit",
  "screenshot",
] as const;

/** Shown by list_views when the graph page is not mounted in the answering tab. */
export const KG_ON_DEMAND_VIEW = {
  view: KG_VIEW,
  aliases: ["knowledge_graph"],
  mounted: false,
  page: KG_PAGE_TARGET,
  route: KG_PAGE_ROUTE,
  description:
    "Knowledge graph (Memory › Knowledge graph). Not mounted in this tab right now — get_state / dispatch on view 'knowledge-graph' opens the page automatically. Nodes are names or ids.",
  actions: [...KG_VIEW_ACTIONS],
  examples: [
    {
      action: "dispatch",
      view: KG_VIEW,
      op: "highlight_node",
      args: { node: "InfiniBot", hops: 1 },
    },
    { action: "highlight_text", args: { query: "InfiniBot", view: KG_VIEW } },
    { tool: "ui_navigate", target: KG_PAGE_TARGET, params: { node: "InfiniBot" } },
    { tool: "knowledge_graph", action: "highlight", id: "InfiniBot" },
  ],
};
