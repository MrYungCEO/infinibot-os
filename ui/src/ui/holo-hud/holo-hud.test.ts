import { describe, expect, it } from "vitest";
import { judgeTarget } from "../hand-control/safety.js";
import { QualityGovernor, defaultLayout, fitPanel, isFling, maskTitle, maskValue, placeNew, sanitizeStore, type DragSample, type HoloPanel } from "./layout.js";
import { BUILTIN_SOURCE_IDS, fieldsOf, holoErrorText, holoSource, holoSources, matchHoloSource, registerHoloSource, rowsOf } from "./registry.js";

const fakeFetch = (answers: Record<string, unknown>) => async (m: string) => {
  if (!(m in answers)) throw new Error(`unknown method: ${m}`);
  const v = answers[m];
  if (v instanceof Error) throw v;
  return v;
};

describe("holo registry", () => {
  it("ships the nine built-in read-only sources", () => {
    expect(BUILTIN_SOURCE_IDS).toEqual(["projects", "tasks", "clients", "opportunities", "agents", "notes", "schedule", "apps", "approvals"]);
    expect(holoSource("approvals")?.readOnlyNote).toMatch(/never by gesture/);
  });

  it("only ever calls read-only RPCs", async () => {
    const called: string[] = [];
    const fetch = async (m: string) => {
      called.push(m);
      return {};
    };
    for (const s of holoSources()) await s.load(fetch).catch(() => undefined);
    for (const m of called) expect(m).toMatch(/\.(list|status)$/);
  });

  it("maps projects, hides archived, keeps progress", async () => {
    const items = await holoSource("projects")!.load(
      fakeFetch({ "kanban.projects.list": { projects: [{ id: "p1", name: "Atlas", status: "in_progress", progress: 40 }, { id: "p2", name: "Old", archived: true }] } }),
    );
    expect(items.map((i) => i.title)).toEqual(["Atlas"]);
    expect(items[0].progress).toBeCloseTo(0.4);
    expect(items[0].subtitle).toBe("In progress");
  });

  it("tasks drop done ones", async () => {
    const items = await holoSource("tasks")!.load(fakeFetch({ "kanban.tasks.list": [{ id: "t1", title: "Ship", status: "todo" }, { id: "t2", title: "Old", status: "done" }] }));
    expect(items.map((i) => i.id)).toEqual(["t1"]);
  });

  it("clients fall back to business.clients.list and mark titles sensitive", async () => {
    const items = await holoSource("clients")!.load(fakeFetch({ "business.clients.list": { clients: [{ id: "c1", name: "Jane Doe", email: "jane@x.com", status: "active" }] } }));
    expect(items[0].titleSensitive).toBe(true);
    expect(items[0].fields.find((f) => f.label === "Email")?.sensitive).toBe(true);
  });

  it("agents list live runs first, then configured agents", async () => {
    const items = await holoSource("agents")!.load(
      fakeFetch({
        "agents.list": { agents: [{ id: "main", identity: { name: "Infini" } }] },
        "subagents.list": { subagents: [{ runId: "r1", label: "Build HUD", live: true, status: "working", progress: 50 }, { runId: "r2", label: "Old", live: false, status: "done" }] },
      }),
    );
    expect(items.map((i) => i.title)).toEqual(["Build HUD", "Infini"]);
    expect(items[0].tone).toBe("live");
  });

  it("schedule falls back to cron.list and sorts by next run", async () => {
    const now = Date.now();
    const items = await holoSource("schedule")!.load(
      fakeFetch({ "cron.list": { jobs: [{ id: "b", name: "Later", state: { nextRunAtMs: now + 7_200_000 } }, { id: "a", name: "Soon", state: { nextRunAtMs: now + 600_000 } }] } }),
    );
    expect(items.map((i) => i.title)).toEqual(["Soon", "Later"]);
    expect(items[0].tone).toBe("live");
  });

  it("apps merges configured channels and MCP servers", async () => {
    const items = await holoSource("apps")!.load(
      fakeFetch({ "channels.status": { channels: { telegram: { configured: true, running: true }, slack: { configured: false } }, channelLabels: { telegram: "Telegram" } }, "mcp.servers.list": { servers: [{ name: "github", status: "connected", tools: [1, 2] }] } }),
    );
    expect(items.map((i) => i.title)).toEqual(["Telegram", "github"]);
    expect(items[1].meta).toBe("2 tools");
  });

  it("approvals are view-only items (no decision fields)", async () => {
    const items = await holoSource("approvals")!.load(fakeFetch({ "approvals.list": { approvals: [{ id: "a1", title: "Deploy X", summary: "ship", risk: "high", options: [{ id: "approve" }], createdAt: Date.now() }] } }));
    expect(items[0].tone).toBe("warn");
    expect(JSON.stringify(items[0])).not.toMatch(/"options"/);
  });

  it("empty answers stay empty (no invented data) and errors explain", async () => {
    expect(await holoSource("notes")!.load(fakeFetch({ "notes.list": { notes: [] } }))).toEqual([]);
    expect(holoErrorText(new Error("unknown method: x"))).toBe("Not set up on this InfiniBot yet");
    expect(holoErrorText(new Error("timed out"))).toMatch(/Timed out/);
  });

  it("never shows secret-looking fields", () => {
    const f = fieldsOf({ name: "x", apiKey: "sk-123", password: "p", status: "ok", revenue: 10 });
    expect(f.map((x) => x.label)).not.toContain("Api Key");
    expect(f.map((x) => x.label)).not.toContain("Password");
    expect(f.find((x) => x.label === "Revenue")?.sensitive).toBe(true);
  });

  it("generic registry accepts new sources and matches free text", async () => {
    const off = registerHoloSource({ id: "invoices-demo", title: "Invoices", icon: "notes", description: "", route: "/x", emptyText: "none", load: async () => [] });
    expect(holoSource("invoices-demo")).toBeTruthy();
    off();
    expect(holoSource("invoices-demo")).toBeUndefined();
    expect(matchHoloSource("show my calendar")?.id).toBe("schedule");
    expect(matchHoloSource("open the deals")?.id).toBe("opportunities");
    expect(rowsOf({ jobs: [{ a: 1 }] }, ["jobs"])).toHaveLength(1);
  });

  it("HUD control labels never trip the gesture safety guard, approvals entry stays neutral", () => {
    for (const label of ["Move panel", "Pin panel", "Unpin panel", "Refresh panel", "Open page", "Close panel", "Details 1 of 5", "Summon", "Layouts", "Privacy", "Show values", "Talk to Infini", "Exit", "Default layout", "Save layout Ops", "Load layout Ops", "Show pending reviews", "Close menu", "Resize panel"]) {
      expect(judgeTarget({ tag: "button", label }).blocked, label).toBe(false);
    }
  });
});

describe("holo layout", () => {
  const panel = (o: Partial<HoloPanel> = {}): HoloPanel => ({ id: "a", source: "tasks", x: 0.1, y: 0.1, w: 0.25, h: 0.4, pinned: false, z: 1, ...o });

  it("fits panels inside the viewport with a pixel minimum", () => {
    const p = fitPanel(panel({ x: 0.95, y: -0.2, w: 0.01, h: 0.01 }), 1440, 900);
    expect(p.x + p.w).toBeLessThanOrEqual(1);
    expect(p.y).toBe(0);
    expect(p.w * 1440).toBeGreaterThanOrEqual(259);
  });

  it("default layout differs on phones", () => {
    expect(defaultLayout(1440, 900)).toHaveLength(4);
    const phone = defaultLayout(390, 844);
    expect(phone).toHaveLength(2);
    for (const p of phone) expect(p.w).toBeGreaterThan(0.9);
  });

  it("places new panels at the summon point and nudges duplicates", () => {
    const a = placeNew("notes", { x: 720, y: 450 }, 1440, 900, []);
    expect(a.x + a.w / 2).toBeCloseTo(0.5, 2);
    const b = placeNew("clients", { x: 720, y: 450 }, 1440, 900, [a]);
    expect(b.x).not.toBe(a.x);
    expect(b.z).toBe(a.z + 1);
  });

  it("detects a fling only for fast, long, unpinned releases", () => {
    const fast: DragSample[] = Array.from({ length: 6 }, (_, i) => ({ x: 100 + i * 60, y: 300, t: i * 30 }));
    const slow: DragSample[] = Array.from({ length: 6 }, (_, i) => ({ x: 100 + i * 10, y: 300, t: i * 30 }));
    expect(isFling(fast, false)).not.toBeNull();
    expect(isFling(fast, true)).toBeNull();
    expect(isFling(slow, false)).toBeNull();
  });

  it("sanitises stored layouts", () => {
    const s = sanitizeStore({ current: [{ source: "tasks", x: 5, y: -1, w: 0, h: 9 }, { nope: 1 }], saved: { Ops: [{ source: "agents" }] }, privacy: true, quality: "bogus" });
    expect(s?.current).toHaveLength(1);
    expect(s?.current[0].x).toBe(1);
    expect(s?.saved.Ops).toHaveLength(1);
    expect(s?.privacy).toBe(true);
    expect(s?.quality).toBe("auto");
  });

  it("quality governor steps down fast and up slowly", () => {
    const g = new QualityGovernor("high");
    g.sample(30);
    expect(g.tier).toBe("high");
    g.sample(30);
    expect(g.tier).toBe("balanced");
    for (let i = 0; i < 3; i += 1) g.sample(60);
    expect(g.tier).toBe("balanced");
    g.sample(60);
    expect(g.tier).toBe("high");
  });

  it("privacy masks never leak characters", () => {
    expect(maskValue("jane@x.com")).not.toMatch(/[a-z@]/);
    expect(maskTitle("Jane Doe")).toBe("J••• D••");
  });
});
