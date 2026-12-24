import { describe, expect, it } from "vitest";
import { cardErrorText, humanize, normalizeCardRequest, pushCard, toCardItems } from "./cards-model.js";

describe("overlay cards model", () => {
  it("normalizes any list payload into ≤5 rows with tone", () => {
    const projects = [
      { id: "p1", name: "Launch FlyPic v3", status: "active", updatedAt: "2026-12-04T10:00:00Z", progress: 40 },
      { id: "p2", title: "Agency site", stage: "blocked" },
      { id: "p3" },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `x${i}`, name: `P${i}` })),
    ];
    const items = toCardItems("projects", projects);
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({ id: "p1", title: "Launch FlyPic v3", subtitle: "Active", status: "ok", progress: 0.4 });
    expect(items[0].meta).toMatch(/^Updated /);
    expect(items[1]).toMatchObject({ title: "Agency site", status: "warn" });
    expect(toCardItems("apps", { servers: [{ name: "notion", connected: true, tools: [1, 2, 3] }] })[0]).toMatchObject({ subtitle: "Connected", meta: "3 tools" });
    expect(toCardItems("clients", { clients: [{ id: "c", company: "Acme", email: "a@acme.co" }] })[0]).toMatchObject({ title: "Acme", meta: "a@acme.co" });
  });
  it("filters by query and project", () => {
    const tasks = [
      { id: "t1", title: "Print cards", projectId: "a", dueDate: "2026-12-12" },
      { id: "t2", title: "Edit reel", projectId: "b" },
    ];
    expect(toCardItems("tasks", tasks, { projectId: "b" }).map((t) => t.id)).toEqual(["t2"]);
    expect(toCardItems("tasks", tasks, { query: "print" })[0].meta).toMatch(/^Due /);
  });
  it("validates requests and keeps a capped, de-duplicated stack", () => {
    expect(normalizeCardRequest(null)).toBeNull();
    expect(normalizeCardRequest({ kind: "custom" })).toBeNull();
    const c = normalizeCardRequest({ kind: "custom", items: ["Ship it", { title: "Call Sam", status: "late" }], ttlMs: 999_999 })!;
    expect(c.items?.map((i) => [i.title, i.status])).toEqual([["Ship it", "muted"], ["Call Sam", "warn"]]);
    expect(c.ttlMs).toBe(60_000);
    expect(normalizeCardRequest({ kind: "weird", title: "x" })!.kind).toBe("custom");
    expect(normalizeCardRequest({ kind: "tasks" })!.title).toBe("Tasks");
    let stack = [] as ReturnType<typeof pushCard>;
    for (let i = 0; i < 6; i++) stack = pushCard(stack, { ...c, id: `c${i}` });
    expect(stack.map((x) => x.id)).toEqual(["c5", "c4", "c3", "c2"]);
    expect(pushCard(stack, { ...c, id: "c3" }).map((x) => x.id)).toEqual(["c3", "c5", "c4", "c2"]);
  });

  it("humanizes statuses and source errors", () => {
    expect(humanize("in_progress")).toBe("In progress");
    expect(humanize("TODO")).toBe("Todo");
    expect(humanize("Not started")).toBe("Not started");
    expect(cardErrorText("unknown method: clients.list")).toBe("Not set up on this InfiniBot yet");
    expect(cardErrorText("boom")).toBe("Couldn’t load right now");
    expect(toCardItems("tasks", [{ title: "x", status: "in_progress", priority: "high" }])[0]).toMatchObject({ subtitle: "In progress", meta: "High" });
  });
});
