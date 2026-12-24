/**
 * list_projects / list_tasks read the board's cached RPCs (never a raw Notion
 * scan), apply the status filter to both projects and tasks, and answer from
 * the local store inside the budget when the board read is slow.
 * Regression for 11-04: "in progress projects" returned all 1,114 rows and
 * the in-progress task query timed out (47+ Notion pages at 3–8 s each).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../databases/notion-config.js", () => ({
  getNotionApiKeyOrNull: () => "secret_test",
  isNotionEnabled: () => true,
  resolveNotionDbId: (role: string) => (role === "kanban-projects" ? "db-projects" : "db-tasks"),
}));
vi.mock("../../databases/store.js", () => ({
  getDatabasesStore: () => ({ resolveSystemRole: () => null }),
}));
const DAY = 24 * 60 * 60 * 1000;
const recent = (days: number) => new Date(Date.now() - days * DAY).toISOString();
vi.mock("../../databases/kanban-store-ops.js", () => ({
  isNotionCircuitOpen: () => false,
  tripNotionCircuit: vi.fn(),
  listNotionPendingProjects: () => [],
  listNotionPendingTasks: () => [],
  getProject: () => null,
  listProjects: () => [
    { id: "local-p1", name: "Local live project", status: "In progress", updatedAt: Date.now() },
  ],
  listTasks: () => [
    {
      id: "local-t1",
      projectId: "local-p1",
      title: "Local wip",
      status: "in_progress",
      updatedAt: Date.now(),
    },
  ],
}));

const { createKanbanTool, __setKanbanBoardCallForTests } = await import("./kanban-tool.js");

const parse = (r: unknown) =>
  JSON.parse((r as { content: Array<{ text: string }> }).content[0].text);

// 1,114 legacy rows like the live Notion board: all "Not started", long idle.
const legacy = Array.from({ length: 1_114 }, (_, i) => ({
  id: `legacy-${i}`,
  name: `Legacy ${i}`,
  status: "Not started",
  updatedAt: recent(400),
}));
const boardProjects = [
  ...legacy,
  { id: "p-flypic", name: "FlyPic", status: "Not started", updatedAt: recent(200) },
  { id: "p-gw", name: "Gateway stability", status: "In progress", updatedAt: recent(2) },
  { id: "p-done", name: "Shipped thing", status: "Completed", updatedAt: recent(1) },
];
const boardTasks = [
  {
    id: "t1",
    projectId: "p-flypic",
    title: "Fix upscaler",
    status: "in_progress",
    updatedAt: recent(0.5),
  },
  { id: "t2", projectId: "p-gw", title: "Heap guard", status: "in_progress", updatedAt: recent(1) },
  { id: "t3", projectId: "p-gw", title: "Old done", status: "done", updatedAt: recent(9) },
  {
    id: "t4",
    projectId: "legacy-3",
    title: "Ancient todo",
    status: "todo",
    updatedAt: recent(500),
  },
];

function boardCall(delayMs = 0) {
  return vi.fn(async (method: string) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (method === "kanban.projects.list") return boardProjects;
    if (method === "kanban.tasks.list") return boardTasks;
    throw new Error(`unexpected ${method}`);
  });
}

describe("kanban list reads", () => {
  const fetchSpy = vi.fn(async () => {
    throw new Error("list reads must not call Notion directly");
  });
  beforeEach(() => vi.stubGlobal("fetch", fetchSpy));
  afterEach(() => {
    __setKanbanBoardCallForTests(null);
    vi.unstubAllGlobals();
    fetchSpy.mockClear();
  });

  it("list_projects status=in_progress returns only in-progress projects (not all 1,117)", async () => {
    __setKanbanBoardCallForTests(boardCall());
    const out = parse(
      await createKanbanTool().execute("c", { action: "list_projects", status: "in_progress" }),
    );
    expect(out.source).toBe("board");
    expect(out.count).toBe(1_117);
    expect(out.matched).toBe(2);
    expect(out.projects.map((p: { name: string }) => p.name)).toEqual([
      "FlyPic",
      "Gateway stability",
    ]);
    expect(out.projects[0]).toMatchObject({
      inProgressReason: "active_tasks",
      activeTasks: ["Fix upscaler"],
    });
    expect(out.projects[1].inProgressReason).toBe("status+active_tasks");
    expect(out.note).toMatch(/not from progress %/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(["active", "In progress", "doing"])("filter_status=%s works the same", async (s) => {
    __setKanbanBoardCallForTests(boardCall());
    const out = parse(
      await createKanbanTool().execute("c", { action: "list_projects", filter_status: s }),
    );
    expect(out.matched).toBe(2);
  });

  it("default list_projects hides long-idle legacy rows and ranks by activity", async () => {
    __setKanbanBoardCallForTests(boardCall());
    const out = parse(await createKanbanTool().execute("c", { action: "list_projects" }));
    expect(out.hiddenStale).toBe(1_114);
    expect(out.projects.map((p: { name: string }) => p.name)).toEqual([
      "FlyPic",
      "Gateway stability",
      "Shipped thing",
    ]);
    const all = parse(
      await createKanbanTool().execute("c", {
        action: "list_projects",
        include_stale: true,
        limit: 500,
      }),
    );
    expect(all.matched).toBe(1_117);
  });

  it("an unknown status is an error, not the whole board", async () => {
    __setKanbanBoardCallForTests(boardCall());
    const out = parse(
      await createKanbanTool().execute("c", { action: "list_projects", status: "bananas" }),
    );
    expect(out.status).toBe("error");
  });

  it("list_tasks filter_status=in_progress filters, names projects, newest first", async () => {
    __setKanbanBoardCallForTests(boardCall());
    const out = parse(
      await createKanbanTool().execute("c", { action: "list_tasks", filter_status: "wip" }),
    );
    expect(out.source).toBe("board");
    expect(out.tasks.map((t: { title: string }) => t.title)).toEqual([
      "Fix upscaler",
      "Heap guard",
    ]);
    expect(out.tasks[0].projectName).toBe("FlyPic");
  });

  it("a slow board read answers from the local store in under 2 s", async () => {
    __setKanbanBoardCallForTests(boardCall(30_000));
    const t0 = Date.now();
    const out = parse(
      await createKanbanTool().execute("c", { action: "list_tasks", filter_status: "in_progress" }),
    );
    const took = Date.now() - t0;
    expect(took).toBeLessThan(2_000);
    expect(out.source).toBe("local");
    expect(out.tookMs).toBeLessThan(2_000);
    expect(out.tasks.map((t: { title: string }) => t.title)).toEqual(["Local wip"]);
  }, 10_000);

  it("warm board reads are fast", async () => {
    __setKanbanBoardCallForTests(boardCall());
    const out = parse(
      await createKanbanTool().execute("c", { action: "list_projects", status: "in_progress" }),
    );
    expect(out.tookMs).toBeLessThan(500);
  });
});
