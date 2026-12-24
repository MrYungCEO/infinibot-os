import { describe, expect, it } from "vitest";
import { bindOfficeAgents, type LiveRun } from "./agent-binding";
import { dedupeRuns, isRunActive, liveOfficeInputs, roomForAgent } from "./live-agents";

const NOW = 1_800_000_000_000;
const rows = [
  { id: "main", name: "Infini" },
  { id: "cmo", name: "CMO" },
  { id: "cdo", name: "CDO" },
  { id: "archivist", name: "Archivist" },
  { id: "infinitrade-analyst", name: "Analyst" },
];
const coder = (n: number, extra: Partial<LiveRun> = {}): LiveRun => ({
  sessionKey: `agent:main:subagent:uuid-${n}`,
  agentId: "main",
  label: `Coder run ${n}`,
  status: "working",
  runId: `coder-task-${n}`,
  isBuild: true,
  currentTask: `Task ${n}`,
  lastActivityAt: NOW - 1000,
  ...extra,
});

describe("isRunActive", () => {
  it("running / waiting statuses are on the floor; completed / ended are not", () => {
    expect(isRunActive(coder(1), NOW)).toBe(true);
    expect(isRunActive(coder(1, { status: "starting" }), NOW)).toBe(true);
    expect(isRunActive(coder(1, { status: "blocked" }), NOW)).toBe(true);
    expect(isRunActive(coder(1, { status: "completed" }), NOW)).toBe(false);
    expect(isRunActive(coder(1, { status: "idle" }), NOW)).toBe(false);
    // subagents.list: status "finishing" but live:false → endedAt stamped
    expect(isRunActive(coder(1, { status: "finishing", endedAt: NOW - 5000 }), NOW)).toBe(false);
  });
  it("failed runs linger briefly then leave", () => {
    expect(isRunActive(coder(1, { status: "failed", endedAt: NOW - 10_000 }), NOW)).toBe(true);
    expect(isRunActive(coder(1, { status: "failed", endedAt: NOW - 10 * 60_000 }), NOW)).toBe(false);
  });
});

describe("dedupeRuns", () => {
  it("keeps one entry per runId (reattached after a gateway restart) — the freshest", () => {
    const old = coder(1, { sessionKey: "agent:main:subagent:old", lastActivityAt: NOW - 60_000 });
    const re = coder(1, { sessionKey: "agent:main:subagent:reattached", lastActivityAt: NOW - 1000 });
    const out = dedupeRuns([old, re, coder(2)]);
    expect(out.map((r) => r.sessionKey).sort()).toEqual(["agent:main:subagent:reattached", "agent:main:subagent:uuid-2"]);
  });
  it("dedupes by session key when there is no runId", () => {
    const a = { sessionKey: "agent:cmo:main", agentId: "cmo", label: "cmo", status: "working", lastActivityAt: NOW - 9 };
    expect(dedupeRuns([a, { ...a, lastActivityAt: NOW }])).toHaveLength(1);
  });
});

describe("liveOfficeInputs → bindOfficeAgents (pinned ∪ running)", () => {
  const runs: LiveRun[] = [
    coder(1),
    coder(2, { status: "starting" }),
    coder(3, { status: "blocked" }),
    coder(4, { status: "completed", endedAt: NOW - 1000 }),
    coder(1, { sessionKey: "agent:main:subagent:dup-of-1", lastActivityAt: NOW - 90_000 }),
    { sessionKey: "agent:cdo:main", agentId: "cdo", label: "CDO", status: "working", lastActivityAt: NOW - 500 },
  ];

  it("every running sub-agent run gets its own occupant (no collapse into 'main')", () => {
    const live = liveOfficeInputs({ rows, pinnedIds: ["cmo"], runs, defaultId: "main", now: NOW });
    const list = bindOfficeAgents({ rows: live.rows, defaultId: "main", runs: live.runs, now: NOW, max: 32 });
    const workers = list.filter((a) => a.contractor);
    expect(workers.map((w) => w.run?.runId).sort()).toEqual(["coder-task-1", "coder-task-2", "coder-task-3"]);
    expect(workers.map((w) => w.status).sort()).toEqual(["waiting", "working", "working"]);
    expect(workers.every((w) => w.task && w.sessionKey.includes(":subagent:"))).toBe(true);
  });

  it("configured agents = default + pinned + busy only (not the whole roster)", () => {
    const live = liveOfficeInputs({ rows, pinnedIds: ["cmo"], runs, defaultId: "main", now: NOW });
    expect(live.rows.map((r) => r.id).sort()).toEqual(["cdo", "cmo", "main"]);
    const list = bindOfficeAgents({ rows: live.rows, defaultId: "main", runs: live.runs, now: NOW, max: 32 });
    expect(list.find((a) => a.id === "cdo")?.status).toBe("working");
    expect(list.find((a) => a.id === "cmo")?.status).toBe("idle");
    expect(list.find((a) => a.id === "main")?.status).toBe("idle");
    expect(list.some((a) => a.id === "archivist")).toBe(false);
    expect(list).toHaveLength(3 + 3);
  });

  it("pinned contacts not loaded yet → default + busy; demo flag → whole roster", () => {
    expect(liveOfficeInputs({ rows, pinnedIds: null, runs, defaultId: "main", now: NOW }).rows.map((r) => r.id).sort()).toEqual(["cdo", "main"]);
    expect(liveOfficeInputs({ rows, pinnedIds: null, runs, defaultId: "main", now: NOW, demo: true }).rows).toHaveLength(rows.length);
  });

  it("finished runs leave on the next bind", () => {
    const first = liveOfficeInputs({ rows, pinnedIds: [], runs: [coder(9)], defaultId: "main", now: NOW });
    expect(first.activeKeys).toEqual(["agent:main:subagent:uuid-9"]);
    const later = liveOfficeInputs({ rows, pinnedIds: [], runs: [coder(9, { status: "completed", endedAt: NOW })], defaultId: "main", now: NOW + 2000 });
    expect(later.activeKeys).toEqual([]);
  });

  it("budget keeps running runs ahead of idle pinned agents", () => {
    const many = Array.from({ length: 14 }, (_, i) => coder(100 + i));
    const live = liveOfficeInputs({ rows, pinnedIds: rows.map((r) => r.id), runs: many, defaultId: "main", now: NOW });
    const list = bindOfficeAgents({ rows: live.rows, defaultId: "main", runs: live.runs, now: NOW, max: 16 });
    expect(list.filter((a) => a.contractor)).toHaveLength(14);
    expect(list.some((a) => a.id === "main")).toBe(true);
  });
});

describe("roomForAgent (stub)", () => {
  const rooms = [
    { id: "ceo", kind: "exec", name: "CEO office", assignedAgentIds: ["main"] },
    { id: "eng", kind: "bullpen", name: "Engineering", assignedAgentIds: [] },
    { id: "lounge", kind: "lounge", name: "Lounge", assignedAgentIds: [] },
  ];
  it("layout assignment wins, running coders go to engineering, others unassigned", () => {
    expect(roomForAgent({ id: "main" }, rooms)).toBe("ceo");
    expect(roomForAgent({ id: "agent:main:subagent:x", run: coder(1), contractor: true }, rooms)).toBe("eng");
    expect(roomForAgent({ id: "cmo" }, rooms)).toBeUndefined();
  });
});
