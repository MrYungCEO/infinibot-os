import { describe, expect, it } from "vitest";
import type { FlowGraph } from "../../../../../src/shared/flows/types.js";
import {
  NODE_H,
  NODE_W,
  checkUpload,
  clampZoom,
  curlExample,
  edgeShapes,
  fieldVisible,
  fitView,
  formatBytes,
  formatDuration,
  inPortPos,
  isTerminal,
  isValidSecretName,
  nodeAt,
  nodeStatusMap,
  outPortPos,
  quickAdd,
  runTone,
  tidyLayout,
  toHex,
  toWorld,
  tryConnect,
  zoomAt,
} from "./flow-builder-logic";

const n = (id: string, type: string, x = 0, y = 0) => ({ id, type: type as never, x, y, config: {} });
const graph = (): FlowGraph => ({
  schema: 1,
  nodes: [n("t", "trigger.manual", 500, 300), n("i", "logic.if", 10, 10), n("a", "transform.limit", 0, 400), n("b", "transform.limit", 0, 0)],
  edges: [
    { id: "e1", source: "t", target: "i" },
    { id: "e2", source: "i", target: "a", sourcePort: "true" },
    { id: "e3", source: "i", target: "b", sourcePort: "false" },
  ],
});

describe("geometry", () => {
  it("puts if/else ports at 1/3 and 2/3", () => {
    const i = n("i", "logic.if", 100, 100);
    expect(outPortPos(i, "true")).toEqual({ x: 100 + NODE_W, y: 100 + NODE_H / 3 });
    expect(outPortPos(i, "false")).toEqual({ x: 100 + NODE_W, y: 100 + (2 * NODE_H) / 3 });
    expect(outPortPos(n("x", "transform.limit", 0, 0)).y).toBe(NODE_H / 2);
    expect(inPortPos(i)).toEqual({ x: 100, y: 100 + NODE_H / 2 });
  });
  it("hit-tests the topmost node", () => {
    const g = graph();
    expect(nodeAt(g, 15, 15)?.id).toBe("b");
    expect(nodeAt(g, 15, 15, "b")?.id).toBe("i");
    expect(nodeAt(g, 2000, 2000)).toBeNull();
  });
  it("builds one shape per edge", () => {
    const shapes = edgeShapes(graph());
    expect(shapes).toHaveLength(3);
    expect(shapes[1].port).toBe("true");
    expect(shapes[0].path.startsWith("M")).toBe(true);
  });
});

describe("pan / zoom", () => {
  it("clamps zoom", () => {
    expect(clampZoom(10)).toBe(2);
    expect(clampZoom(0.01)).toBe(0.3);
  });
  it("zooms around a fixed point", () => {
    const v = zoomAt({ x: 0, y: 0, zoom: 1 }, 2, 100, 50);
    expect(v.zoom).toBe(2);
    expect(toWorld(v, 100, 50)).toEqual({ x: 100, y: 50 });
  });
  it("fits a graph and never zooms in past 1", () => {
    const g = tidyLayout(graph());
    const v = fitView(g, 2000, 2000);
    expect(v.zoom).toBe(1);
    const small = fitView(g, 300, 300, 0.5);
    expect(small.zoom).toBe(0.5);
  });
});

describe("tidy layout", () => {
  it("places nodes in topo layers, yes above no", () => {
    const g = tidyLayout(graph());
    const p = Object.fromEntries(g.nodes.map((x) => [x.id, x]));
    expect(p.t.x).toBeLessThan(p.i.x);
    expect(p.i.x).toBeLessThan(p.a.x);
    expect(p.a.x).toBe(p.b.x);
    expect(p.a.y).toBeLessThan(p.b.y);
  });
});

describe("editing", () => {
  it("rejects links into triggers and cycles", () => {
    const g = graph();
    expect(tryConnect(g, "a", "t").error).toMatch(/start step/);
    const g2 = tryConnect(g, "a", "b").graph;
    expect(tryConnect(g2, "b", "a").error).toMatch(/circle/);
    expect(tryConnect(g, "i", "a", "true").graph).toBe(g);
  });
  it("quick-adds after the selected node and links it", () => {
    const g = graph();
    const res = quickAdd(g, "output.file", "a");
    const added = res.graph.nodes.find((x) => x.id === res.nodeId)!;
    expect(added.config.format).toBe("csv");
    expect(res.graph.edges.some((e) => e.source === "a" && e.target === res.nodeId)).toBe(true);
    const t = quickAdd(g, "trigger.webhook", null);
    expect(t.graph.edges).toHaveLength(3);
  });
  it("hides fields that do not apply", () => {
    expect(fieldVisible("file.input", "inlineText", { source: "inline" })).toBe(true);
    expect(fieldVisible("file.input", "inlineText", { source: "kv_upload" })).toBe(false);
    expect(fieldVisible("trigger.schedule", "cron", { mode: "interval" })).toBe(false);
  });
  it("accepts secret names only", () => {
    expect(isValidSecretName("STRIPE_KEY")).toBe(true);
    expect(isValidSecretName("sk-live 123")).toBe(false);
  });
});

describe("status + format", () => {
  it("maps run detail to node statuses", () => {
    const m = nodeStatusMap({ detail: { graphVersion: 1, outputs: [], nodes: [{ nodeId: "a", type: "ai.prompt", status: "waiting_approval", itemsIn: 1, itemsOut: 0 }] } });
    expect(m.get("a")).toBe("waiting_approval");
    expect(isTerminal("completed")).toBe(true);
    expect(isTerminal("waiting_approval")).toBe(false);
    expect(runTone("failed")).toBe("err");
  });
  it("formats", () => {
    expect(formatBytes(10 * 1024 * 1024)).toBe("10.0 MB");
    expect(formatDuration("2026-01-01T00:00:00Z", "2026-01-01T00:00:02.500Z")).toBe("2.5 s");
    expect(toHex(new Uint8Array([0, 255, 16]))).toBe("00ff10");
  });
  it("checks uploads", () => {
    expect(checkUpload({ name: "a.csv", size: 10 })).toBeNull();
    expect(checkUpload({ name: "a.exe", size: 10 })).toMatch(/not allowed/);
    expect(checkUpload({ name: "a.csv", size: 11 * 1024 * 1024 })).toMatch(/too big/);
  });
  it("builds a curl without the secret", () => {
    const c = curlExample("https://kinglyvault.com/hooks/abc");
    expect(c).toContain("X-KV-Signature: v1=$SIG");
    expect(c).toContain("v1:%s:%s:%s");
    expect(c).toContain("paste-your-signing-secret");
  });
});
