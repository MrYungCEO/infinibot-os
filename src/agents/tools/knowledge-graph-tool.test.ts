import { describe, expect, it } from "vitest";

import { ownerGateReason } from "../owner-access.js";
import { createKnowledgeGraphTool, kgRpcFor, KG_TOOL_ACTIONS } from "./knowledge-graph-tool.js";

describe("knowledge_graph tool", () => {
  it("maps every action to a kg.* RPC", () => {
    for (const a of KG_TOOL_ACTIONS) expect(kgRpcFor(a, {}).method).toMatch(/^kg\./);
    expect(kgRpcFor("show_path", { from: "Acme", to: "Ana" }, "agent:main:main")).toEqual({
      method: "kg.ui",
      params: { op: "path", from: "Acme", to: "Ana", sessionKey: "agent:main:main" },
    });
    expect(kgRpcFor("merge", { keep: "a", merge: ["b"], junk: 1 })).toEqual({
      method: "kg.merge",
      params: { keep: "a", merge: ["b"] },
    });
  });

  it("calls the gateway and returns its result; errors come back as ok:false", async () => {
    const seen: string[] = [];
    const tool = createKnowledgeGraphTool({
      agentSessionKey: "agent:main:main",
      call: async (method, params) => {
        seen.push(method);
        if (method === "kg.path")
          throw Object.assign(new Error("no such node"), { details: { candidates: [] } });
        return { ok: true, echo: params };
      },
    });
    const ok = (await tool.execute("1", { action: "highlight", id: "Acme", hops: 2 })) as {
      details: any;
    };
    expect(ok.details).toMatchObject({
      ok: true,
      echo: { op: "highlight", id: "Acme", hops: 2, sessionKey: "agent:main:main" },
    });
    const bad = (await tool.execute("2", { action: "path", from: "x", to: "y" })) as {
      details: any;
    };
    expect(bad.details).toMatchObject({ ok: false, error: "no such node" });
    const unknown = (await tool.execute("3", { action: "nope" })) as { details: any };
    expect(unknown.details.ok).toBe(false);
    expect(seen).toEqual(["kg.ui", "kg.path"]);
  });

  it("deletes and merges need the owner's approval like other object writes", () => {
    expect(ownerGateReason("knowledge_graph", { action: "delete_node", id: "x" })).toBeTruthy();
    expect(
      ownerGateReason("knowledge_graph", { action: "merge", keep: "a", merge: ["b"] }),
    ).toBeTruthy();
    expect(ownerGateReason("knowledge_graph", { action: "show_path" })).toBeNull();
    expect(ownerGateReason("knowledge_graph", { action: "create_node" })).toBeNull();
  });

  it("maps the new view actions to kg.ui ops", () => {
    expect(kgRpcFor("highlight_node", { id: "InfiniBot", hops: 2 }).params).toMatchObject({
      op: "highlight",
      id: "InfiniBot",
      hops: 2,
    });
    expect(kgRpcFor("expand", { id: "InfiniBot" }).params).toMatchObject({
      op: "expand",
      id: "InfiniBot",
    });
    expect(kgRpcFor("group", { mode: "project" }).params).toMatchObject({
      op: "group",
      mode: "project",
    });
    expect(kgRpcFor("toggle_hulls", { on: false }).params).toMatchObject({
      op: "toggle_hulls",
      on: false,
    });
    for (const a of ["layout_reset", "fit", "screenshot"] as const)
      expect(kgRpcFor(a, {}).params).toEqual({ op: a });
  });
});
