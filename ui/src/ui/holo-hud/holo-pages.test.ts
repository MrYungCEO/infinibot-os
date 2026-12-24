import { describe, expect, it } from "vitest";
import { HoloGestureDetector } from "./gestures.js";
import { snapPanel, type HoloPanel } from "./layout.js";
import { NO_EMBED, holoPages, livePagePanels, searchPages } from "./pages.js";
import type { HandPose } from "../hand-control/types.js";

const run = (d: HoloGestureDetector, seq: Array<[HandPose | null, number]>, at = { x: 500, y: 400 }, step = 33) => {
  let t = 1000;
  let fired = false;
  for (const [pose, ms] of seq) {
    for (let e = 0; e < ms; e += step) {
      if (d.feed({ t, pose, cursor: at })) fired = true;
      t += step;
    }
  }
  return fired;
};

describe("picker gesture (bloom)", () => {
  it("fires on a quick fist then open hand", () => {
    expect(run(new HoloGestureDetector("bloom"), [["point", 300], ["fist", 300], ["openPalm", 300]])).toBe(true);
  });
  it("still fires when snapshots arrive slowly (busy GPU, ~4 fps)", () => {
    expect(run(new HoloGestureDetector("bloom"), [["point", 500], ["fist", 250], ["openPalm", 750]], { x: 500, y: 400 }, 250)).toBe(true);
  });
  it("ignores aiming with an open hand, pinches and a long fist (hand-off)", () => {
    expect(run(new HoloGestureDetector("bloom"), [["openPalm", 3000]])).toBe(false);
    expect(run(new HoloGestureDetector("bloom"), [["fist", 1000], ["openPalm", 300]])).toBe(false);
    expect(run(new HoloGestureDetector("bloom"), [["fist", 60], ["openPalm", 300]])).toBe(false);
    expect(run(new HoloGestureDetector("bloom"), [["fist", 300], ["point", 100], ["openPalm", 300]])).toBe(false);
    expect(run(new HoloGestureDetector("bloom"), [["fist", 300], [null, 900], ["openPalm", 300]])).toBe(false);
  });
  it("palmHold variant needs 2 s of still palm; none never fires", () => {
    expect(run(new HoloGestureDetector("palmHold"), [["openPalm", 1500]])).toBe(false);
    expect(run(new HoloGestureDetector("palmHold"), [["openPalm", 2300]])).toBe(true);
    expect(run(new HoloGestureDetector("none"), [["fist", 300], ["openPalm", 300]])).toBe(false);
  });
});

describe("page catalog", () => {
  it("lists real nav pages with routes and marks no-embed ones honestly", () => {
    const pages = holoPages();
    expect(pages.length).toBeGreaterThan(20);
    const notes = pages.find((p) => p.tab === "notes");
    expect(notes?.route).toBe("/notes");
    expect(notes?.embed).toBe(true);
    const keys = pages.find((p) => p.tab === "apikeys");
    expect(keys?.embed).toBe(false);
    expect(keys?.reason).toBe(NO_EMBED.apikeys);
  });
  it("searches by spoken phrases", () => {
    const pages = holoPages();
    const hits = searchPages(pages, "open notes and projects please");
    expect(hits.slice(0, 2).map((p) => p.tab).sort()).toEqual(["notes", "projects"]);
    expect(searchPages(pages, "zzzz")).toEqual([]);
  });
  it("caps live frames, newest focus first, minimised and card-only never live", () => {
    const mk = (id: string, z: number, o: Partial<HoloPanel> = {}) => ({ id, source: "page", z, x: 0, y: 0, w: 0.3, h: 0.3, pinned: false, ...o });
    const live = livePagePanels([mk("a", 1), mk("b", 5), mk("c", 3), mk("d", 9, { min: true }), mk("e", 8, { embed: false })], 2);
    expect([...live]).toEqual(["b", "c"]);
  });
});

describe("snapping", () => {
  it("snaps to screen edges and beside a neighbour", () => {
    const p: HoloPanel = { id: "p", source: "tasks", x: 0.012, y: 0.4, w: 0.25, h: 0.3, pinned: false, z: 1 };
    expect(snapPanel(p, [], 1440, 900).x).toBeCloseTo(10 / 1440, 4);
    const o: HoloPanel = { id: "o", source: "notes", x: 0.3, y: 0.4, w: 0.2, h: 0.3, pinned: false, z: 2 };
    const q = snapPanel({ ...p, x: 0.505 }, [o], 1440, 900);
    expect(q.x).toBeCloseTo(0.5 + 10 / 1440, 3);
  });
});
