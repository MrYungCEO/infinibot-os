import { describe, expect, it } from "vitest";

import { buildAdjacency, neighbourhood, shortestPath } from "../../../../src/knowledge-graph/graph-query";
import { minimapPick, miniTransform, placeTags, pointAlong, polylinePrefix, drawFx, emptyFx, fxActive } from "./knowledge-graph-fx";
import {
  ManageHistory,
  parseTags,
  planCreate,
  planDelete,
  planEdit,
  planLinkPair,
  planMerge,
  planRelabel,
  planUnlink,
  runUndoDelete,
  suggestKeeper,
  type MNode,
} from "./knowledge-graph-manage";
import type { RpcCall } from "./knowledge-graph-ops";

const note: MNode = { id: "note:n1", kind: "note", label: "Launch plan", meta: { tags: ["launch"] } };
const note2: MNode = { id: "note:n2", kind: "note", label: "Launch plan copy", meta: { tags: [] } };
const person: MNode = { id: "person:ana", kind: "person", label: "Ana" };
const doc: MNode = { id: "note:doc:d1", kind: "note", label: "Imported" };
const run: MNode = { id: "run:r1", kind: "run", label: "Run" };

/** A tiny in-memory gateway that speaks kg.* so undo can be checked end to end. */
function fakeGateway() {
  const nodes = new Map<string, MNode>([[note.id, { ...note }], [person.id, { ...person }]]);
  const links: Array<{ id: string; from: string; to: string; label?: string }> = [];
  let seq = 0;
  const log: string[] = [];
  const call = async (c: RpcCall): Promise<unknown> => {
    const p = c.params as Record<string, any>;
    log.push(c.method);
    switch (c.method) {
      case "kg.node.create": {
        const id = `${p.kind}:new${++seq}`;
        nodes.set(id, { id, kind: p.kind, label: p.label, meta: { tags: p.tags ?? [] } });
        return { id };
      }
      case "kg.node.update": {
        const n = nodes.get(p.id)!;
        if (p.label) n.label = p.label;
        if (p.tags) n.meta = { ...n.meta, tags: p.tags };
        return { id: p.id };
      }
      case "kg.node.delete":
        nodes.delete(p.id);
        return { ok: true };
      case "kg.link": {
        const id = `rel${++seq}`;
        links.push({ id, from: p.from, to: p.to, label: p.label });
        return { relationId: id };
      }
      case "kg.unlink": {
        const before = links.length;
        for (let i = links.length - 1; i >= 0; i--) if (links[i].id === p.relationId) links.splice(i, 1);
        return { removed: before - links.length };
      }
      default:
        throw new Error(`unexpected ${c.method}`);
    }
  };
  return { nodes, links, call, log };
}

describe("knowledge-graph manage planners", () => {
  it("create → undo deletes the new node", async () => {
    const gw = fakeGateway();
    const hist = new ManageHistory();
    const plan = planCreate({ kind: "note", label: "  Idea  ", tags: "A, b c", notes: "", linkTo: "person:ana", linkLabel: "for" });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.call.params).toEqual({ kind: "note", label: "Idea", tags: ["a", "b-c"], linkTo: "person:ana", linkLabel: "for" });
    const res = await gw.call(plan.call);
    hist.push({ label: plan.label, calls: plan.undo(res) });
    expect(gw.nodes.has("note:new1")).toBe(true);
    expect(await hist.undo(gw.call)).toEqual({ label: "Created Idea", failed: 0 });
    expect(gw.nodes.has("note:new1")).toBe(false);
    expect(planCreate({ kind: "note", label: " ", tags: "", notes: "" }).ok).toBe(false);
  });

  it("edit sends only changes and undo restores the previous title + tags", async () => {
    const gw = fakeGateway();
    const hist = new ManageHistory();
    const plan = planEdit(note, { label: "Launch plan v3", tags: "launch, final", notes: "" });
    expect(plan.ok && plan.call.params).toEqual({ id: "note:n1", label: "Launch plan v3", tags: ["launch", "final"] });
    if (!plan.ok) return;
    hist.push({ label: plan.label, calls: plan.undo(await gw.call(plan.call)) });
    expect(gw.nodes.get("note:n1")!.label).toBe("Launch plan v3");
    await hist.undo(gw.call);
    expect(gw.nodes.get("note:n1")).toMatchObject({ label: "Launch plan", meta: { tags: ["launch"] } });
    expect(planEdit(note, { label: "Launch plan", tags: "launch" }).ok).toBe(false);
    expect(planEdit(doc, { label: "x" }).ok).toBe(false);
    // Re-typing: undo changes the NEW id back to the old type.
    const retype = planEdit(note, { kind: "decision" });
    expect(retype.ok && retype.undo({ id: "decision:z" })).toEqual([{ method: "kg.node.update", params: { id: "decision:z", kind: "note" } }]);
  });

  it("delete → undo re-creates the node and its stored links", async () => {
    const gw = fakeGateway();
    const edges = [
      { source: "note:n1", target: "person:ana", rel: "written by" },
      { source: "note:n1", target: "project:p", rel: "mentions", inferred: true },
    ];
    const plan = planDelete(note, edges);
    expect(plan.ok).toBe(true);
    if (!plan.ok || !plan.restore) return;
    expect(plan.restore.links).toEqual([{ other: "person:ana", rel: "written by" }]);
    await gw.call(plan.call);
    expect(gw.nodes.has("note:n1")).toBe(false);
    const hist = new ManageHistory();
    const restore = plan.restore;
    hist.push({ label: plan.label, calls: [], run: (c) => runUndoDelete(restore, c) });
    await hist.undo(gw.call);
    const back = [...gw.nodes.values()].find((n) => n.label === "Launch plan")!;
    expect(back).toMatchObject({ kind: "note", meta: { tags: ["launch"] } });
    expect(gw.links).toEqual([expect.objectContaining({ from: back.id, to: "person:ana", label: "written by" })]);
    expect(planDelete(run, []).ok).toBe(false);
  });

  it("link → undo unlinks by relation id; labels are optional", async () => {
    const gw = fakeGateway();
    const plan = planLinkPair(note, person, "  written by ");
    expect(plan.ok && plan.call).toEqual({ method: "kg.link", params: { from: "note:n1", to: "person:ana", label: "written by" } });
    if (!plan.ok) return;
    const undo = plan.undo(await gw.call(plan.call));
    expect(gw.links).toHaveLength(1);
    for (const c of undo) await gw.call(c);
    expect(gw.links).toHaveLength(0);
    expect(planLinkPair(note, note, "").ok).toBe(false);
    const adj = new Map([["note:n1", new Set(["person:ana"])]]);
    expect(planLinkPair(note, person, "", adj).ok).toBe(false);
    expect(planLinkPair(note, person, "second", adj).ok).toBe(true);
  });

  it("relabel undo writes the previous label; unlink undo re-creates the rows", () => {
    const re = planRelabel(note, person, "co-author", "written by");
    expect(re.ok && re.undo(null)).toEqual([{ method: "kg.link.update", params: { from: "note:n1", to: "person:ana", label: "written by" } }]);
    expect(planRelabel(note, person, "same", "same").ok).toBe(false);
    const un = planUnlink(note, person);
    expect(un.ok && un.undo({ restore: [{ fromType: "note", fromId: "n1", toType: "person", toId: "ana", edge: "relates_to", meta: { label: "x" } }] })).toEqual([
      {
        method: "objrel.link",
        params: { fromType: "note", fromId: "n1", toType: "person", toId: "ana", edge: "relates_to", meta: { label: "x" }, createdBy: "knowledge-graph" },
      },
    ]);
  });

  it("merge needs one type and a keeper; keeper = most connected", () => {
    const adj = buildAdjacency([
      { source: "note:n2", target: "person:ana", rel: "x" },
      { source: "note:n2", target: "project:p", rel: "y" },
    ]);
    expect(suggestKeeper([note, note2], adj)!.id).toBe("note:n2");
    const m = planMerge(note2, [note, note2]);
    expect(m.ok && m.call).toEqual({ method: "kg.merge", params: { keep: "note:n2", merge: ["note:n1"] } });
    expect(planMerge(note, [note, person]).ok).toBe(false);
    expect(planMerge(note, [note]).ok).toBe(false);
  });

  it("history is bounded and pops newest first", async () => {
    const h = new ManageHistory(2);
    const seen: string[] = [];
    const call = async (c: RpcCall) => seen.push(c.method);
    h.push({ label: "a", calls: [{ method: "a", params: {} }] });
    h.push({ label: "b", calls: [{ method: "b", params: {} }] });
    h.push({ label: "c", calls: [{ method: "c", params: {} }] });
    h.push({ label: "empty", calls: [] });
    expect(h.size).toBe(2);
    await h.undo(call);
    await h.undo(call);
    expect(await h.undo(call)).toBeNull();
    expect(seen).toEqual(["c", "b"]);
  });

  it("parses tags", () => {
    expect(parseTags("#One, two  words,one")).toEqual(["one", "two-words"]);
  });
});

describe("path + neighbourhood (shared graph-query)", () => {
  const edges = [
    { source: "a", target: "b", rel: "r" },
    { source: "b", target: "c", rel: "r" },
    { source: "c", target: "d", rel: "r" },
    { source: "a", target: "x", rel: "r" },
    { source: "x", target: "d", rel: "r" },
  ];
  it("finds the shortest of two routes", () => {
    expect(shortestPath(buildAdjacency(edges), "a", "d")).toEqual(["a", "x", "d"]);
  });
  it("grows the spotlight hop by hop", () => {
    const n = neighbourhood(buildAdjacency(edges), "a", 2);
    expect([...n.entries()].sort()).toEqual([["a", 0], ["b", 1], ["c", 2], ["d", 2], ["x", 1]]);
  });
});

describe("fx geometry", () => {
  const pts = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
  ];
  it("walks a polyline by length", () => {
    expect(pointAlong(pts, 0)).toEqual({ x: 0, y: 0 });
    expect(pointAlong(pts, 0.25)).toEqual({ x: 5, y: 0 });
    expect(pointAlong(pts, 0.75)).toEqual({ x: 10, y: 5 });
    expect(pointAlong(pts, 1)).toEqual({ x: 10, y: 10 });
  });
  it("reveals a prefix of the path", () => {
    expect(polylinePrefix(pts, 0.75)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }]);
    expect(polylinePrefix(pts, 1)).toHaveLength(3);
  });
  it("places name tags without overlapping each other or node discs", () => {
    // Four nodes stacked on one spot (a client hub with its people) still get four separate tags.
    const items = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 2, y: 100, r: 6, w: 70 }));
    const boxes = placeTags(items).filter((b): b is NonNullable<typeof b> => !!b);
    expect(boxes).toHaveLength(4);
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        expect(a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y).toBe(false);
      }
  });
  it("minimap fits bounds and picks the nearest node", () => {
    const nodes = [
      { id: "a", x: -100, y: 0, color: "#fff" },
      { id: "b", x: 100, y: 50, color: "#fff" },
    ];
    const t = miniTransform(nodes, 120, 80)!;
    expect(minimapPick(nodes, t, 8, 25)?.id).toBe("a");
    expect(minimapPick(nodes, t, 60, 70, 5)).toBeNull();
    expect(miniTransform([], 120, 80)).toBeNull();
  });
  it("keeps animating a path but goes static under reduced motion", () => {
    const calls: string[] = [];
    const ctx = new Proxy(
      {},
      {
        get: (_t, k) =>
          k === "createLinearGradient" || k === "createRadialGradient"
            ? () => ({ addColorStop: () => {} })
            : typeof k === "string" && /^(clearRect|save|restore|beginPath|moveTo|lineTo|stroke|arc|fill|fillRect|strokeRect)$/.test(k)
              ? () => calls.push(k)
              : undefined,
        set: () => true,
      },
    ) as unknown as CanvasRenderingContext2D;
    const s = emptyFx();
    s.path = ["a", "b"];
    s.pathStart = 0;
    const pos: Record<string, { x: number; y: number; r: number }> = { a: { x: 0, y: 0, r: 4 }, b: { x: 50, y: 0, r: 4 } };
    expect(fxActive(s)).toBe(true);
    expect(drawFx(ctx, 100, 100, 5000, s, (id) => pos[id] ?? null, false)).toBe(true);
    expect(drawFx(ctx, 100, 100, 5000, s, (id) => pos[id] ?? null, true)).toBe(false);
    expect(calls).toContain("stroke");
    s.path = null;
    s.pulses = [{ id: "a", start: 0 }];
    drawFx(ctx, 100, 100, 99999, s, (id) => pos[id] ?? null, false);
    expect(s.pulses).toEqual([]); // expired pulses are dropped
  });
});
