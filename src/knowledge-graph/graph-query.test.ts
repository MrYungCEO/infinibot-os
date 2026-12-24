import { describe, expect, it } from "vitest";

import {
  buildAdjacency,
  describeNode,
  neighbourhood,
  pathEdges,
  resolveNodeRef,
  searchNodes,
  shortestPath,
} from "./graph-query.js";

const nodes = [
  { id: "client:acme", kind: "client", label: "Acme Corp" },
  { id: "project:web", kind: "project", label: "Website relaunch" },
  { id: "task:hero", kind: "task", label: "Hero section", meta: { tags: ["design"] } },
  { id: "person:ana", kind: "person", label: "Ana Ruiz" },
  { id: "note:plan", kind: "note", label: "Launch plan" },
  { id: "note:plan2", kind: "note", label: "Launch plan v2" },
  { id: "note:lonely", kind: "note", label: "Lonely idea" },
];
const edges = [
  { source: "client:acme", target: "project:web", rel: "client of" },
  { source: "project:web", target: "task:hero", rel: "contains" },
  { source: "task:hero", target: "person:ana", rel: "assigned to" },
  { source: "note:plan", target: "project:web", rel: "mentions", inferred: true },
  { source: "note:plan", target: "person:ana", rel: "about" },
];

describe("graph-query", () => {
  const adj = buildAdjacency(edges);

  it("finds the fewest-hop path, deterministically", () => {
    expect(shortestPath(adj, "client:acme", "person:ana")).toEqual([
      "client:acme",
      "project:web",
      "note:plan",
      "person:ana",
    ]);
    expect(shortestPath(adj, "client:acme", "client:acme")).toEqual(["client:acme"]);
    expect(shortestPath(adj, "client:acme", "note:lonely")).toBeNull();
    expect(shortestPath(adj, "client:acme", "person:ana", 2)).toBeNull();
  });

  it("can ignore inferred edges", () => {
    const stored = buildAdjacency(edges, { stored: true });
    expect(shortestPath(stored, "client:acme", "person:ana")).toEqual([
      "client:acme",
      "project:web",
      "task:hero",
      "person:ana",
    ]);
  });

  it("returns N-hop neighbourhoods with distances", () => {
    const one = neighbourhood(adj, "project:web", 1);
    expect([...one.keys()].sort()).toEqual([
      "client:acme",
      "note:plan",
      "project:web",
      "task:hero",
    ]);
    const two = neighbourhood(adj, "client:acme", 2);
    expect(two.get("client:acme")).toBe(0);
    expect(two.get("task:hero")).toBe(2);
    expect(two.has("person:ana")).toBe(false);
  });

  it("labels path hops, preferring stored edges", () => {
    const p = ["client:acme", "project:web", "task:hero"];
    expect(pathEdges(p, edges).map((e) => e.rel)).toEqual(["client of", "contains"]);
  });

  it("ranks search hits: exact > prefix > substring, with tags", () => {
    const hits = searchNodes(nodes, "launch plan");
    expect(hits[0].node.id).toBe("note:plan");
    expect(hits[1].node.id).toBe("note:plan2");
    expect(searchNodes(nodes, "design")[0].node.id).toBe("task:hero");
    expect(searchNodes(nodes, "plan", { kinds: ["project"] })).toEqual([]);
    expect(searchNodes(nodes, "")).toEqual([]);
  });

  it("resolves ids, names, kind:label and reports ambiguity", () => {
    expect(resolveNodeRef(nodes, "task:hero")).toMatchObject({
      ok: true,
      node: { id: "task:hero" },
    });
    expect(resolveNodeRef(nodes, "acme")).toMatchObject({ ok: true, node: { id: "client:acme" } });
    expect(resolveNodeRef(nodes, "project:website")).toMatchObject({
      ok: true,
      node: { id: "project:web" },
    });
    expect(resolveNodeRef(nodes, "Launch plan")).toMatchObject({
      ok: true,
      node: { id: "note:plan" },
    });
    const amb = resolveNodeRef(nodes, "launch");
    expect(amb.ok).toBe(false);
    if (!amb.ok) expect(amb.candidates.map((c) => c.id)).toContain("note:plan2");
    expect(resolveNodeRef(nodes, "zzz").ok).toBe(false);
  });

  it("describes a node with its links", () => {
    const byId = new Map(nodes.map((n) => [n.id, n] as const));
    const text = describeNode(nodes[1], edges, byId);
    expect(text).toContain("Website relaunch (project");
    expect(text).toContain("← client of: Acme Corp (client)");
    expect(text).toContain("(inferred)");
  });
});
