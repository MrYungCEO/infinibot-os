import { describe, expect, it } from "vitest";

import type { GraphSnapshot } from "./graph-global.js";
import { createKgHandlers, extractId, linkParams, normalizeTags, type KgDeps } from "./kg.js";
import type { GatewayRequestHandlerOptions } from "./types.js";

function snapshot(): GraphSnapshot {
  return {
    generatedAt: 1,
    nodes: [
      { id: "client:acme", kind: "client", label: "Acme Corp", meta: { clientId: "c1" } },
      { id: "project:p1", kind: "project", label: "Website relaunch", meta: { projectId: "p1" } },
      { id: "task:t1", kind: "task", label: "Hero section", meta: { tags: ["design"] } },
      { id: "person:ana", kind: "person", label: "Ana Ruiz" },
      { id: "note:n1", kind: "note", label: "Launch plan", meta: { tags: ["launch"] } },
      { id: "note:n2", kind: "note", label: "Launch plan copy", meta: { tags: ["draft"] } },
      { id: "note:doc:d1", kind: "note", label: "Imported doc" },
      { id: "agent:main", kind: "agent", label: "Main agent" },
    ],
    edges: [
      { source: "client:acme", target: "project:p1", rel: "client of" },
      { source: "project:p1", target: "task:t1", rel: "contains" },
      { source: "task:t1", target: "person:ana", rel: "assigned to" },
      { source: "note:n2", target: "person:ana", rel: "inspired by" },
      { source: "note:n2", target: "agent:main", rel: "mentions", inferred: true },
    ],
    typeStats: {} as GraphSnapshot["typeStats"],
  };
}

function harness(rels: Array<Record<string, unknown>> = []) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const uiCalls: Array<{ op: string; args: Record<string, unknown>; sessionKey?: string }> = [];
  let invalidated = 0;
  let nextId = 100;
  const deps: KgDeps = {
    snapshot: async () => snapshot(),
    call: async (method, params) => {
      calls.push({ method, params });
      if (method === "objrel.list") {
        return {
          relations: rels.filter(
            (r) =>
              r.fromType === params.fromType &&
              r.fromId === params.fromId &&
              r.toType === params.toType &&
              r.toId === params.toId,
          ),
        };
      }
      if (method === "objrel.link") return { id: `rel-${nextId++}`, ...params };
      if (method.endsWith(".create"))
        return method === "kanban.projects.create"
          ? { project: { id: `p${nextId++}` } }
          : { id: `x${nextId++}` };
      return { ok: true };
    },
    ui: async (op, args, sessionKey) => {
      uiCalls.push({ op, args, sessionKey });
      return { ok: true, shown: true };
    },
    invalidate: () => {
      invalidated++;
    },
  };
  const h = createKgHandlers(deps);
  const invoke = async (method: string, params: Record<string, unknown>) => {
    let out: { ok: boolean; payload?: unknown; error?: { code?: string; message?: string } } = {
      ok: false,
    };
    await h[method]!({
      params,
      respond: (ok: boolean, payload?: unknown, error?: unknown) => {
        out = { ok, payload, error: error as never };
      },
    } as unknown as GatewayRequestHandlerOptions);
    return out as {
      ok: boolean;
      payload: Record<string, any>;
      error?: { code?: string; message?: string };
    };
  };
  return {
    invoke,
    calls,
    uiCalls,
    get invalidated() {
      return invalidated;
    },
  };
}

describe("kg.* handlers", () => {
  it("kg.search ranks by label and reports degree", async () => {
    const t = harness();
    const r = await t.invoke("kg.search", { query: "launch plan" });
    expect(r.ok).toBe(true);
    expect(r.payload.hits[0]).toMatchObject({ id: "note:n1", kind: "note", tags: ["launch"] });
    expect(r.payload.hits[1].id).toBe("note:n2");
    expect((await t.invoke("kg.search", {})).ok).toBe(false);
  });

  it("kg.node.get returns the N-hop neighbourhood", async () => {
    const t = harness();
    const r = await t.invoke("kg.node.get", { id: "Website relaunch", hops: 2 });
    expect(r.ok).toBe(true);
    expect(r.payload.node.id).toBe("project:p1");
    const byId = Object.fromEntries(r.payload.neighbours.map((n: any) => [n.id, n.hops]));
    expect(byId).toMatchObject({ "client:acme": 1, "task:t1": 1, "person:ana": 2 });
    expect(r.payload.text).toContain("client of: Acme Corp");
  });

  it("kg.path finds and labels the shortest path; reports none", async () => {
    const t = harness();
    const r = await t.invoke("kg.path", { from: "Acme", to: "Ana Ruiz" });
    expect(r.payload).toMatchObject({
      found: true,
      hops: 3,
      ids: ["client:acme", "project:p1", "task:t1", "person:ana"],
    });
    expect(r.payload.text).toBe(
      "Acme Corp —client of→ Website relaunch —contains→ Hero section —assigned to→ Ana Ruiz",
    );
    const none = await t.invoke("kg.path", { from: "Acme", to: "Imported doc" });
    expect(none.payload.found).toBe(false);
    const amb = await t.invoke("kg.path", { from: "launch", to: "Acme" });
    expect(amb.ok).toBe(false);
    expect(amb.error?.code).toBe("AMBIGUOUS");
  });

  it("kg.node.create delegates to the kind's own RPC and links under a project", async () => {
    const t = harness();
    const r = await t.invoke("kg.node.create", {
      kind: "task",
      label: "Write copy",
      tags: "Copy, #Launch",
      linkTo: "Website relaunch",
    });
    expect(r.ok).toBe(true);
    expect(t.calls[0]).toEqual({
      method: "kanban.tasks.create",
      params: { title: "Write copy", description: "", projectId: "p1", tags: ["copy", "launch"] },
    });
    expect(r.payload.id).toMatch(/^task:x\d+$/);
    // Under a project the projectId carries the link — no extra objrel row.
    expect(t.calls.some((c) => c.method === "objrel.link")).toBe(false);
    expect(t.invalidated).toBe(1);

    const p = await t.invoke("kg.node.create", {
      kind: "project",
      label: "New thing",
      linkTo: "Acme",
    });
    expect(p.payload.id).toMatch(/^project:p\d+$/);
    const link = t.calls.find((c) => c.method === "objrel.link")!;
    expect(link.params).toMatchObject({
      fromType: "project",
      toType: "client",
      toId: "c1",
      edge: "relates_to",
    });

    expect((await t.invoke("kg.node.create", { kind: "agent", label: "x" })).ok).toBe(false);
    expect((await t.invoke("kg.node.create", { kind: "note" })).ok).toBe(false);
  });

  it("kg.node.update edits label/tags/notes and returns the previous values for undo", async () => {
    const t = harness();
    const r = await t.invoke("kg.node.update", {
      id: "note:n1",
      label: "Launch plan (final)",
      tags: ["launch", "final"],
      notes: "body",
    });
    expect(t.calls[0]).toEqual({
      method: "notes.update",
      params: { id: "n1", name: "Launch plan (final)", body: "body", tags: ["launch", "final"] },
    });
    expect(r.payload.previous).toEqual({ label: "Launch plan", tags: ["launch"] });
    const doc = await t.invoke("kg.node.update", { id: "note:doc:d1", label: "x" });
    expect(doc.error?.code).toBe("UNSUPPORTED");
    const empty = await t.invoke("kg.node.update", { id: "person:ana" });
    expect(empty.ok).toBe(false);
  });

  it("kg.node.update with a new kind re-creates, relinks stored edges and deletes the old record", async () => {
    const t = harness();
    const r = await t.invoke("kg.node.update", { id: "note:n2", kind: "decision" });
    expect(r.ok).toBe(true);
    expect(t.calls.map((c) => c.method)).toEqual([
      "decision.create",
      "objrel.link",
      "notes.delete",
    ]);
    expect(t.calls[1].params).toMatchObject({
      fromType: "decision",
      toType: "person",
      toId: "ana",
      meta: { label: "inspired by" },
    });
    expect(r.payload).toMatchObject({ previousId: "note:n2", kind: "decision", relinked: 1 });
  });

  it("kg.node.delete deletes through the object RPC and clears its stored links", async () => {
    const t = harness();
    const r = await t.invoke("kg.node.delete", { id: "Hero section" });
    expect(r.ok).toBe(true);
    expect(t.calls.map((c) => c.method)).toEqual([
      "kanban.tasks.delete",
      "objrel.unlink",
      "objrel.unlink",
    ]);
    expect(t.calls[0].params).toEqual({ id: "t1" });
    expect((await t.invoke("kg.node.delete", { id: "agent:main" })).error?.code).toBe(
      "UNSUPPORTED",
    );
  });

  it("kg.link uses typed edges, or relates_to with a label", async () => {
    const t = harness();
    await t.invoke("kg.link", { from: "task:t1", to: "project:p1" });
    expect(t.calls[0].params).toMatchObject({
      fromType: "project",
      fromId: "p1",
      toType: "task",
      toId: "t1",
      edge: "project_has_task",
    });
    await t.invoke("kg.link", { from: "note:n1", to: "person:ana", label: "written by" });
    expect(t.calls[1].params).toMatchObject({ edge: "relates_to", meta: { label: "written by" } });
    expect((await t.invoke("kg.link", { from: "note:n1", to: "note:n1" })).ok).toBe(false);
  });

  it("kg.link.update relabels stored links; kg.unlink removes them and returns a restore list", async () => {
    const rels = [
      {
        id: "r9",
        fromType: "note",
        fromId: "n2",
        toType: "person",
        toId: "ana",
        edge: "relates_to",
        meta: { label: "inspired by" },
      },
    ];
    const t = harness(rels);
    const up = await t.invoke("kg.link.update", {
      from: "note:n2",
      to: "person:ana",
      label: "co-written",
    });
    expect(up.payload).toMatchObject({ updated: 1, previous: ["inspired by"] });
    expect(t.calls.find((c) => c.method === "objrel.update")!.params).toEqual({
      id: "r9",
      meta: { label: "co-written" },
    });
    const un = await t.invoke("kg.unlink", { from: "person:ana", to: "note:n2" });
    expect(un.payload.removed).toBe(1);
    expect(un.payload.restore[0]).toMatchObject({ fromId: "n2", toId: "ana", edge: "relates_to" });
    const none = await t.invoke("kg.unlink", { from: "client:acme", to: "project:p1" });
    expect(none.error?.code).toBe("NOT_FOUND");
  });

  it("kg.merge relinks the duplicates' stored edges, unions tags and deletes them", async () => {
    const t = harness();
    const r = await t.invoke("kg.merge", { keep: "note:n1", merge: ["note:n2"] });
    expect(r.ok).toBe(true);
    expect(t.calls.map((c) => c.method)).toEqual(["objrel.link", "notes.update", "notes.delete"]);
    expect(t.calls[0].params).toMatchObject({
      fromType: "note",
      fromId: "n1",
      toType: "person",
      toId: "ana",
    });
    expect(t.calls[1].params).toEqual({ id: "n1", tags: ["launch", "draft"] });
    expect(r.payload).toMatchObject({ deleted: ["note:n2"], relinked: 1 });
    const mixed = await t.invoke("kg.merge", { keep: "note:n1", merge: ["person:ana"] });
    expect(mixed.ok).toBe(false);
  });

  it("kg.ui path resolves names to ids server-side and animates them in the open view", async () => {
    const t = harness();
    const r = await t.invoke("kg.ui", {
      op: "path",
      from: "Acme",
      to: "Ana",
      sessionKey: "agent:main:main",
    });
    expect(r.ok).toBe(true);
    expect(t.uiCalls[0]).toMatchObject({
      op: "path",
      sessionKey: "agent:main:main",
      args: { ids: ["client:acme", "project:p1", "task:t1", "person:ana"] },
    });
    expect(r.payload.text).toContain("Acme Corp —client of→");
    const hl = await t.invoke("kg.ui", { op: "highlight", id: "Launch plan", hops: 2 });
    expect(t.uiCalls[1].args).toMatchObject({ ids: ["note:n1"], hops: 2, kinds: ["note"] });
    expect(hl.payload.shown).toBe(true);
    await t.invoke("kg.ui", { op: "filter", kinds: ["project", "client"] });
    expect(t.uiCalls[2]).toMatchObject({ op: "filter", args: { kinds: ["project", "client"] } });
    expect((await t.invoke("kg.ui", { op: "explode" })).ok).toBe(false);
    // Pass-through view ops: names resolved server-side when they're nodes.
    await t.invoke("kg.ui", { op: "expand", id: "Launch plan", hops: 2 });
    expect(t.uiCalls[3]).toMatchObject({
      op: "expand",
      args: { ids: ["note:n1"], kinds: ["note"], hops: 2 },
    });
    await t.invoke("kg.ui", { op: "toggle_hulls", on: false });
    expect(t.uiCalls[4]).toMatchObject({ op: "toggle_hulls", args: { on: false } });
    expect(
      (await t.invoke("kg.ui", { op: "path", from: "Acme", to: "Imported doc" })).payload.code,
    ).toBe("NO_PATH");
  });
});

describe("kg helpers", () => {
  it("extracts ids from every create response shape", () => {
    expect(extractId({ id: "a" })).toBe("a");
    expect(extractId({ project: { id: "p" } })).toBe("p");
    expect(extractId({ client: { id: "c" } })).toBe("c");
    expect(extractId(null)).toBeUndefined();
  });
  it("normalizes tags", () => {
    expect(normalizeTags("A b, #c,, A b")).toEqual(["a-b", "c"]);
    expect(normalizeTags(undefined)).toBeUndefined();
  });
  it("refuses unlinkable kinds", () => {
    expect(linkParams({ id: "run:1", kind: "run" }, { id: "note:1", kind: "note" })).toHaveProperty(
      "error",
    );
  });
});
