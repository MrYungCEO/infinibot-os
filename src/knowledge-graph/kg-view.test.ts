import { describe, expect, it, vi } from "vitest";

import { highlightOnKnowledgeGraph } from "../agents/tools/ui-control-tool.js";
import { KG_ON_DEMAND_VIEW, isKgPageTarget, isKgViewName, isViewNotRegistered } from "./kg-view.js";

describe("kg-view", () => {
  it("recognises view names and page targets", () => {
    for (const v of ["knowledge-graph", "knowledge_graph", "Knowledge-Graph"])
      expect(isKgViewName(v)).toBe(true);
    expect(isKgViewName("kanban")).toBe(false);
    expect(isKgPageTarget("page:memory/graph")).toBe(true);
    expect(isKgPageTarget("page:knowledge-graph")).toBe(true);
    expect(isKgPageTarget("/memory?view=graph")).toBe(true);
    expect(isKgPageTarget("/memory?view=notes")).toBe(false);
    expect(isKgPageTarget("page:memory")).toBe(false);
  });

  it("detects the bus's not-registered error", () => {
    expect(
      isViewNotRegistered({
        ok: false,
        error: "view not registered: knowledge-graph. Available: kanban",
      }),
    ).toBe(true);
    expect(isViewNotRegistered({ ok: false, error: "No node matches" })).toBe(false);
    expect(isViewNotRegistered({ ok: true })).toBe(false);
  });

  it("on-demand list_views entry shows the one-call highlight", () => {
    expect(KG_ON_DEMAND_VIEW.view).toBe("knowledge-graph");
    expect(JSON.stringify(KG_ON_DEMAND_VIEW.examples)).toContain("highlight_node");
  });
});

describe("ui_control highlight_text → knowledge graph", () => {
  const mounted = { ok: true, payload: [{ viewName: "knowledge-graph" }, { viewName: "kanban" }] };

  it("glows the node when the graph is mounted in the user's tab", async () => {
    const invoke = vi.fn(async (p: Record<string, unknown>) =>
      p.view === "_meta"
        ? mounted
        : {
            ok: true,
            payload: { highlighted: [{ id: "project:ib", label: "InfiniBot" }], edgesAnimated: 7 },
          },
    );
    const r = await highlightOnKnowledgeGraph(
      { action: "highlight_text", args: { query: "InfiniBot" } },
      "agent:main:main",
      invoke,
    );
    expect(r).toMatchObject({ ok: true, highlightedOn: "knowledge-graph" });
    expect(invoke).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "dispatch",
        view: "knowledge-graph",
        op: "highlight_node",
        args: { node: "InfiniBot", hops: 1 },
        sessionKey: "agent:main:main",
      }),
    );
  });

  it("falls through to the DOM text highlighter when the graph is not on screen", async () => {
    const invoke = vi.fn(async () => ({ ok: true, payload: [{ viewName: "kanban" }] }));
    expect(
      await highlightOnKnowledgeGraph(
        { action: "highlight_text", args: { query: "Save" } },
        undefined,
        invoke,
      ),
    ).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("falls through when the text is not a node name (graph mounted, not explicit)", async () => {
    const invoke = vi.fn(async (p: Record<string, unknown>) =>
      p.view === "_meta" ? mounted : { ok: false, error: 'No node matches "Save"' },
    );
    expect(
      await highlightOnKnowledgeGraph(
        { action: "highlight_text", args: { query: "Save" } },
        undefined,
        invoke,
      ),
    ).toBeNull();
  });

  it("explicit view: skips the probe and reports a real failure instead of a fake ok", async () => {
    const invoke = vi.fn(async () => ({ ok: false, error: 'No node matches "Zebra"' }));
    const r = await highlightOnKnowledgeGraph(
      { action: "highlight_text", args: { query: "Zebra", view: "knowledge-graph" } },
      undefined,
      invoke,
    );
    expect(r).toMatchObject({ ok: false, error: 'No node matches "Zebra"' });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
