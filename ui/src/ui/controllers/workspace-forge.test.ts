import { buildProgress, nextLiveRun } from "./workspace-forge.js";
import { describe, expect, it } from "vitest";

import {
  applyForgeUpdate,
  changedLabels,
  groupForgeRuns,
  MAX_NESTED_LABELS,
  overlayGaps,
  overlayItems,
  getForgeState,
  phaseLabel,
  searchForgeProjects,
  selectForgeRun,
  setForgeMode,
  type ForgeBoxSet,
  type ForgeProject,
  type ForgeRunSummary,
  type ForgeSnapshot,
  type ForgeUpdate,
} from "./workspace-forge";

const snap = (lines: string[]): ForgeSnapshot =>
  ({ id: "r1", phase: "round", round: 1, lines: lines.map((text) => ({ text })), rounds: [] }) as unknown as ForgeSnapshot;

describe("workspace forge live updates", () => {
  it("keeps the common prefix and appends the delta", () => {
    const upd = { runId: "r1", signature: "s2", base: 1, total: 3, lines: [{ text: "b2" }, { text: "c" }], head: { phase: "round", round: 2 } } as unknown as ForgeUpdate;
    const next = applyForgeUpdate(snap(["a", "b"]), upd)!;
    expect(next.lines.map((l) => l.text)).toEqual(["a", "b2", "c"]);
    expect(next.round).toBe(2);
  });
  it("asks for a refetch when the client fell behind", () => {
    const upd = { runId: "r1", base: 5, lines: [], head: {} } as unknown as ForgeUpdate;
    expect(applyForgeUpdate(snap(["a"]), upd)).toBeNull();
  });
  it("ignores other runs", () => {
    const s = snap(["a"]);
    expect(applyForgeUpdate(s, { runId: "other", base: 0, lines: [], head: {} } as unknown as ForgeUpdate)).toBe(s);
  });
  it("groups UI Forge runs and imported timelines", () => {
    const runs = [
      { id: "a", title: "Halcyon", source: "ui-forge" },
      { id: "ws-x", title: "My app", source: "workspace" },
    ] as never;
    const g = groupForgeRuns(runs, "");
    expect(g.forge.map((r) => r.id)).toEqual(["a"]);
    expect(g.imported.map((r) => r.id)).toEqual(["ws-x"]);
    expect(groupForgeRuns(runs, "halc").imported).toEqual([]);
  });
});

describe("live screenshot overlays", () => {
  const set: ForgeBoxSet = {
    docH: 3000,
    slots: { home__hero: [0, 0, 1440, 800, 0], home__faq: [0, 2000, 1440, 600, 0] },
    elements: {
      home__hero: [
        { l: 1, t: "kit", k: "HeroSection", n: "HeroSection", b: [40, 40, 1360, 700] },
        { l: 2, t: "heading", n: "H1 48px/serif", b: [80, 120, 600, 60], fs: 48 },
        { l: 2, t: "button", n: "Button · primary", b: [80, 120, 200, 50] },
      ],
    },
  };
  it("sections mode shows slot boxes only, viewport-clipped", () => {
    const items = overlayItems(set, "sections", { w: 1440, h: 900, full: false });
    expect(items.map((i) => i.label)).toEqual(["hero"]);
    expect(overlayItems(set, "sections", { w: 1440, h: 900, full: true })).toHaveLength(2);
  });
  it("components adds l=1, elements adds l=2 with greedy label collision skipping", () => {
    expect(overlayItems(set, "components", { w: 1440, h: 900, full: true }).filter((i) => i.level === 1)).toHaveLength(1);
    const els = overlayItems(set, "elements", { w: 1440, h: 900, full: true }).filter((i) => i.level === 2);
    expect(els).toHaveLength(2);
    // both element labels sit at the same corner: only the first is labelled
    expect(els.filter((i) => i.showLabel)).toHaveLength(1);
  });
  it("handles caches without element data", () => {
    const { elements: _e, ...old } = set;
    expect(overlayItems(old, "elements", { w: 1440, h: 900, full: true })).toHaveLength(2);
    expect(overlayItems(set, "off", { w: 1440, h: 900, full: true })).toEqual([]);
  });
  it("caps nested labels at MAX_NESTED_LABELS (components + elements)", () => {
    const many: ForgeBoxSet = {
      slots: {},
      elements: { s: Array.from({ length: 80 }, (_, i) => ({ l: 2 as const, t: "item", n: "x", b: [0, i * 40, 100, 30] as [number, number, number, number] })) },
    };
    const items = overlayItems(many, "elements", { w: 1440, h: 99999, full: true });
    expect(items.filter((i) => i.showLabel).length).toBeLessThanOrEqual(MAX_NESTED_LABELS);
    expect(MAX_NESTED_LABELS).toBeGreaterThanOrEqual(12);
    expect(MAX_NESTED_LABELS).toBeLessThanOrEqual(18);
  });
  it("adds detector confidence and a stagger order to nested items", () => {
    const els = overlayItems(set, "elements", { w: 1440, h: 900, full: true }).filter((i) => i.level > 0);
    for (const e of els) {
      expect(e.conf).toBeGreaterThan(0.5);
      expect(e.conf).toBeLessThan(1);
    }
    expect(els.map((e) => e.order)).toEqual([0, 1, 2]);
  });
  it("flags only changed components with before → after labels", () => {
    const prev: ForgeBoxSet = {
      slots: { home__hero: [0, 0, 1440, 760, 0] },
      elements: {
        home__hero: [
          { l: 1, t: "kit", k: "HeroSection", n: "HeroSection", b: [40, 40, 1360, 700] },
          { l: 2, t: "heading", n: "H1 40px/sans", b: [80, 120, 600, 52], fs: 40 },
          { l: 2, t: "button", n: "Button · primary", b: [80, 120, 200, 50] },
        ],
      },
    };
    const ch = changedLabels(set, prev);
    expect([...ch.values()]).toEqual(["H1 40px/sans → 48px/serif"]);
    const items = overlayItems(set, "elements", { w: 1440, h: 900, full: true }, prev);
    const changed = items.filter((i) => i.changed);
    expect(changed).toHaveLength(1);
    expect(changed[0]!.label).toBe("H1 40px/sans → 48px/serif");
    // changed labels win the label slot over unchanged ones at the same corner
    expect(changed[0]!.showLabel).toBe(true);
    expect(changedLabels(set, null).size).toBe(0);
  });
  it("measures px gaps between stacked elements in a shared column", () => {
    const g: ForgeBoxSet = {
      slots: { s: [0, 0, 1000, 1000, 0] },
      elements: {
        s: [
          { l: 2, t: "heading", n: "H2", b: [100, 100, 500, 60] },
          { l: 2, t: "text", n: "Text 18px", b: [100, 184, 500, 80] },
          { l: 2, t: "button", n: "Button · primary", b: [800, 300, 120, 44] },
        ],
      },
    };
    const gaps = overlayGaps(overlayItems(g, "elements", { w: 1440, h: 2000, full: true }));
    expect(gaps).toEqual([{ x: 128, y1: 160, y2: 184, px: 24 }]);
  });
});

describe("live building", () => {
  const pages = [
    {
      id: "home",
      label: "Home",
      sections: [
        { id: "nav", stem: "home__nav", component: "SideNav" },
        { id: "hero", stem: "home__hero", component: "HeroGallery" },
        { id: "end", stem: "home__end" },
      ],
    },
  ];
  it("counts finished sections and names the next one", () => {
    expect(buildProgress({ phase: "slots", pages, slotStatus: { home__nav: "ok" } })).toEqual({ done: 1, total: 3, lastStem: "home__nav", next: "HeroGallery" });
    expect(buildProgress({ phase: "round", pages, slotStatus: {} })).toBeNull();
  });
  it("moves on only to another run that is building now", () => {
    const run = (id: string, live: boolean, source = "ui-forge") => ({ id, live, source, title: id, phase: live ? "slots" : "done", round: 0, best: null, hasBuild: true });
    expect(nextLiveRun([run("c", true, "workspace"), run("b", true), run("a", true)], "a")).toBe("b");
    expect(nextLiveRun([run("a", true), run("z", false)], "a")).toBeNull();
  });
});

describe("UI Forge mode", () => {
  const runs = [
    { id: "202612190631-atelier-nord-v7", title: "Atelier Nord", type: "website", phase: "done", round: 1, live: false },
    { id: "202612190602-atelier-nord-v6", title: "Atelier Nord", type: "website", phase: "slots", round: 0, live: false },
    { id: "202612190717-meridian-desk", title: "Meridian", type: "dashboard", phase: "done", round: 1, live: false },
  ] as never as ForgeRunSummary[];
  const projects = [
    { key: "atelier-nord", title: "Atelier Nord", coverRunId: runs[0]!.id, live: false, created: "", updated: "", versions: [{ runId: runs[0]!.id, label: "v7" }, { runId: runs[1]!.id, label: "v6" }] },
    { key: "meridian-desk", title: "Meridian", coverRunId: runs[2]!.id, live: false, created: "", updated: "", versions: [{ runId: runs[2]!.id, label: "v1" }] },
  ] as ForgeProject[];
  const keys = (q: string) => searchForgeProjects(projects, runs, q).map((p) => p.key);
  it("searches titles, versions and kinds", () => {
    expect(keys("")).toHaveLength(2);
    expect(keys("ATELIER")).toEqual(["atelier-nord"]);
    expect(keys("nord-v6")).toEqual(["atelier-nord"]);
    expect(keys("dashboard")).toEqual(["meridian-desk"]);
    expect(keys("zzz")).toEqual([]);
  });
  it("says a dead unfinished run stopped, and a live one is building", () => {
    expect(phaseLabel(runs[1]!)).toBe("Stopped");
    expect(phaseLabel({ ...runs[1]!, live: true })).toBe("Building");
    expect(phaseLabel(runs[0]!)).toBe("Done");
  });
  it("switching mode leaves the open build, and opening a build switches mode", () => {
    const state = {} as never;
    selectForgeRun(state, runs[0]!.id, "app");
    expect(getForgeState(state)).toMatchObject({ mode: "forge", stage: "app", runId: runs[0]!.id });
    setForgeMode(state, "builder");
    expect(getForgeState(state)).toMatchObject({ mode: "builder", stage: "app", runId: null });
  });
});
