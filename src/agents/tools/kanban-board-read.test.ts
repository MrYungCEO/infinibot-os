import { describe, expect, it } from "vitest";
import {
  deriveProjectActivity,
  filterProjectsByStatus,
  isStaleProject,
  readBoardList,
} from "./kanban-board-read.js";
import { parseStatusFilter, type StatusFilter } from "./kanban-status.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-04T12:00:00Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const inProgress = parseStatusFilter("in_progress") as StatusFilter;

describe("readBoardList", () => {
  it("serves the board rows when the RPC answers inside the budget", async () => {
    const out = await readBoardList({
      call: async () => [{ id: "a" }],
      local: () => [{ id: "local" }],
      budgetMs: 200,
    });
    expect(out.source).toBe("board");
    expect(out.rows).toEqual([{ id: "a" }]);
  });

  it("falls back to the local store when the board read hangs, within the budget", async () => {
    const t0 = Date.now();
    const out = await readBoardList({
      call: () => new Promise(() => {}),
      local: () => [{ id: "local" }],
      budgetMs: 150,
    });
    const took = Date.now() - t0;
    expect(out.source).toBe("local");
    expect(out.rows).toEqual([{ id: "local" }]);
    expect(out.fallbackReason).toMatch(/150 ms/);
    expect(took).toBeGreaterThanOrEqual(140);
    expect(took).toBeLessThan(1_000);
  });

  it("falls back on an RPC error without an unhandled rejection", async () => {
    const out = await readBoardList({
      call: async () => {
        throw new Error("notion 502");
      },
      local: () => [],
      budgetMs: 200,
    });
    expect(out).toMatchObject({ source: "local", fallbackReason: "notion 502" });
  });
});

describe("deriveProjectActivity / filterProjectsByStatus", () => {
  const projects = [
    // Status says "Not started" but tasks are being worked on now.
    { id: "aaaa-1111", name: "FlyPic", status: "Not started", updatedAt: iso(200 * DAY) },
    // Status says in progress but nothing has moved for a year.
    { id: "bbbb-2222", name: "Old thing", status: "In progress", updatedAt: iso(365 * DAY) },
    // Legacy never-started row.
    { id: "cccc-3333", name: "Legacy idea", status: "Not started", updatedAt: iso(400 * DAY) },
    // Done project.
    { id: "dddd-4444", name: "Shipped", status: "Completed", updatedAt: iso(5 * DAY) },
    // Notion id differs from local id (tasks point at the Notion id, no dashes).
    {
      id: "local-5",
      notionId: "eeee-5555",
      name: "IB live release",
      status: "Paused",
      updatedAt: iso(100 * DAY),
    },
  ];
  const tasks = [
    {
      id: "t1",
      projectId: "aaaa1111",
      title: "Fix upscaler",
      status: "in_progress",
      updatedAt: iso(1 * DAY),
    },
    {
      id: "t2",
      projectId: "aaaa-1111",
      title: "Old review",
      status: "review",
      updatedAt: iso(60 * DAY),
    },
    {
      id: "t3",
      projectId: "bbbb-2222",
      title: "Stale wip",
      status: "in_progress",
      updatedAt: iso(300 * DAY),
    },
    { id: "t4", projectId: "dddd-4444", title: "done", status: "done", updatedAt: iso(5 * DAY) },
    {
      id: "t5",
      projectId: "eeee5555",
      title: "Merge voice fix",
      status: "todo",
      updatedAt: iso(2 * 60 * 60 * 1000),
    },
  ];

  it("derives in-progress from live tasks, not just the stale status", () => {
    const rows = deriveProjectActivity(projects, tasks, NOW);
    const byName = Object.fromEntries(rows.map((r) => [r.name as string, r]));
    expect(byName.FlyPic).toMatchObject({
      inProgressReason: "active_tasks",
      activeTaskCount: 1,
      activeTasks: ["Fix upscaler"],
      openTaskCount: 2,
    });
    expect(byName["Old thing"].inProgressReason).toBe("status");
    expect(byName["Old thing"].activeTaskCount).toBe(0); // 300-day-old wip is not live
    expect(byName["Old thing"].idleDays).toBeGreaterThan(290);
    expect(byName["Legacy idea"].inProgressReason).toBeUndefined();
    expect(byName.Shipped.inProgressReason).toBeUndefined();
    // Recently touched open task via the Notion-id alias.
    expect(byName["IB live release"].inProgressReason).toBe("active_tasks");
  });

  it("in_progress filter returns only in-progress projects, live ones first", () => {
    const rows = deriveProjectActivity(projects, tasks, NOW);
    const out = filterProjectsByStatus(rows, inProgress).map((r) => r.name);
    expect(out).toEqual(["IB live release", "FlyPic", "Old thing"]);
  });

  it("other filters match the project status bucket", () => {
    const rows = deriveProjectActivity(projects, tasks, NOW);
    const done = parseStatusFilter("completed") as StatusFilter;
    expect(filterProjectsByStatus(rows, done).map((r) => r.name)).toEqual(["Shipped"]);
  });

  it("flags long-idle not-started rows as stale", () => {
    const rows = deriveProjectActivity(projects, tasks, NOW);
    const stale = rows.filter((r) => isStaleProject(r, NOW)).map((r) => r.name);
    expect(stale).toEqual(["Legacy idea"]);
  });
});
