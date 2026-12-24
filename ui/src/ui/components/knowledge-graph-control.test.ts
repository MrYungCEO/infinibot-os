import { describe, expect, it } from "vitest";

import { KG_VIEW_ACTIONS, KG_VIEW_NAMES } from "../../../../src/knowledge-graph/kg-view";
import {
  KG_ACTIONS,
  KG_VIEW_ALIASES,
  KG_VIEW_NAME,
  canonicalKgAction,
  compactGraphState,
  isKgAction,
  nodeRefsOf,
  resolveRefs,
} from "./knowledge-graph-control";

const nodes = [
  { id: "project:ib", kind: "project", label: "InfiniBot" },
  { id: "project:ibc", kind: "project", label: "InfiniBot Cloud" },
  { id: "client:acme", kind: "client", label: "Acme" },
  { id: "note:a1", kind: "note", label: "Acme kickoff" },
  { id: "note:a2", kind: "note", label: "Acme kickoff" },
];

describe("knowledge-graph control contract", () => {
  it("registers a canonical 'knowledge-graph' view and the legacy alias", () => {
    expect(KG_VIEW_NAME).toBe("knowledge-graph");
    expect(KG_VIEW_ALIASES).toContain("knowledge_graph");
    for (const n of [KG_VIEW_NAME, ...KG_VIEW_ALIASES]) expect(KG_VIEW_NAMES as readonly string[]).toContain(n);
  });

  it("documents every action the brief asks for, in sync with the gateway list", () => {
    const types = KG_ACTIONS.map((a) => a.type);
    expect(types).toEqual([...KG_VIEW_ACTIONS]);
    for (const t of ["highlight_node", "focus", "zoom_to", "select", "clear_highlight", "search", "filter", "expand", "collapse", "show_path", "toggle_hulls", "group", "add_node", "edit_node", "delete_node", "link", "edit_edge", "unlink", "layout_reset", "screenshot"])
      expect(types).toContain(t);
  });

  it("folds old and alias op names into canonical actions", () => {
    expect(canonicalKgAction("highlight")).toBe("highlight_node");
    expect(canonicalKgAction("highlight-node")).toBe("highlight_node");
    expect(canonicalKgAction("path")).toBe("show_path");
    expect(canonicalKgAction("clear")).toBe("clear_highlight");
    expect(canonicalKgAction("add_edge")).toBe("link");
    expect(canonicalKgAction("delete_edge")).toBe("unlink");
    expect(canonicalKgAction("expand_neighbors")).toBe("expand");
    expect(isKgAction("focus_node")).toBe(true);
    expect(isKgAction("nope")).toBe(false);
  });

  it("reads node refs from any of nodes / ids / node / id / name / query", () => {
    expect(nodeRefsOf({ node: "InfiniBot" })).toEqual(["InfiniBot"]);
    expect(nodeRefsOf({ ids: ["a", "b"], node: "x" })).toEqual(["a", "b"]);
    expect(nodeRefsOf({ query: " Acme " })).toEqual(["Acme"]);
    expect(nodeRefsOf({})).toEqual([]);
  });

  it("resolves a name to one node; exact label beats prefix; duplicates are ambiguous", () => {
    const r = resolveRefs(nodes, ["InfiniBot"]);
    expect(r.nodes.map((n) => n.id)).toEqual(["project:ib"]);
    expect(resolveRefs(nodes, ["project:ibc"]).nodes[0].label).toBe("InfiniBot Cloud");
    const amb = resolveRefs(nodes, ["Acme kickoff"]);
    expect(amb.nodes).toHaveLength(0);
    expect(amb.ambiguous[0].candidates.map((c) => c.id).sort()).toEqual(["note:a1", "note:a2"]);
    expect(resolveRefs(nodes, ["Zebra"]).missing).toEqual(["Zebra"]);
  });

  it("get_state lists hubs first and caps nodes/edges", () => {
    const deg: Record<string, number> = { "client:acme": 5, "project:ib": 2 };
    const s = compactGraphState({
      nodes,
      edges: [{ source: "project:ib", target: "client:acme", rel: "for" }, { source: "note:a1", target: "client:acme" }],
      degree: (id) => deg[id] ?? 0,
      maxNodes: 2,
    });
    expect(s.counts).toEqual({ nodes: 5, edges: 2 });
    expect(s.nodes.map((n) => n.id)).toEqual(["client:acme", "project:ib"]);
    expect(s.edges).toEqual([{ source: "project:ib", target: "client:acme", rel: "for" }]);
    expect(s.truncated).toBe(true);
  });
});
