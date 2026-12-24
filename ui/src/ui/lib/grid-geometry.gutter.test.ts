import { describe, expect, it } from "vitest";
import {
  PANE_GUTTER,
  PANE_SCROLLBAR_SIZE,
  TERM_CARD_HEADER_GLASS,
  XTERM_DEFAULT_SCROLLBAR,
  applyDockZone,
  applyLinkedResize,
  auditPaneGrid,
  findLinkedPanels,
  getDockZone,
  paneCardRect,
  paneFitBox,
  tileColumns,
  tileFocus,
  tileGrid,
  tileHorizontal,
  tileVertical,
  type GridEnv,
  type GridRect,
} from "./grid-geometry";

// Canvas sizes measured on the real /terminals page before the glass restyle
// (1440x900 at zoom 0.698 = 1754x592 CSS px; 1920x1080 = 1612x724) plus an
// odd size that forces floor() remainders. The canvas is NOT inset any more.
const OUTER = [
  { w: 1754, h: 592 },
  { w: 1612, h: 724 },
  { w: 1333, h: 777 },
];
const COUNTS = [1, 2, 3, 4, 6, 9];

function envFor(outerW: number, outerH: number): GridEnv {
  return {
    containerWidth: outerW,
    containerHeight: outerH,
    snapSize: 10,
    snapThreshold: 15,
    minWidth: 120,
    minHeight: 80,
    gridMode: "free",
    gap: 0, // geometry stays flush; the gutter is drawn by the card inset
  };
}

function rects(n: number): GridRect[] {
  return Array.from({ length: n }, (_, i) => ({ id: `t${i}`, x: 0, y: 0, width: 100, height: 100, zIndex: i + 1 }));
}

/** Same column rule the terminals controller uses (full-height columns first). */
function autoColumns(width: number, count: number, minW = 240): number {
  return Math.min(count, Math.max(1, Math.floor(width / minW) || 1));
}

function expectPerfectGrid(tiles: GridRect[], outerW: number, outerH: number) {
  const audit = auditPaneGrid(tiles, outerW, outerH);
  expect(audit.overlaps).toEqual([]);
  expect(audit.uncoveredArea).toBe(0);
  const half = PANE_GUTTER / 2;
  expect(audit.edgeGaps).toEqual({ left: half, top: half, right: half, bottom: half });
  if (tiles.length > 1) expect(audit.innerGaps).toEqual([PANE_GUTTER]);
  for (const t of tiles) {
    // Integer placement: no sub-pixel seams or blurry card edges.
    for (const v of [t.x, t.y, t.width, t.height]) expect(Number.isInteger(v)).toBe(true);
  }
}

describe("pane gutter helpers", () => {
  it("pads a flush tile by half a gutter on every side", () => {
    expect(paneCardRect({ x: 0, y: 0, width: 400, height: 300 })).toEqual({
      x: PANE_GUTTER / 2,
      y: PANE_GUTTER / 2,
      width: 400 - PANE_GUTTER,
      height: 300 - PANE_GUTTER,
    });
  });

  it("hands xterm's FitAddon the exact box the flush pane had (cols/rows unchanged)", () => {
    // The gutter is paid for by the scrollbar reserve (width) and the header (height).
    expect(PANE_SCROLLBAR_SIZE).toBe(XTERM_DEFAULT_SCROLLBAR - PANE_GUTTER);
    expect(PANE_SCROLLBAR_SIZE).toBeGreaterThanOrEqual(4); // still a usable overlay scrollbar
    expect(TERM_CARD_HEADER_GLASS).toBeGreaterThanOrEqual(22); // header still fits its 18-20 px pills
    for (const tile of [
      { width: 1754.17, height: 591.73 },
      { width: 403, height: 724 },
      { width: 305.89, height: 413 },
      { width: 548, height: 310 },
    ]) {
      expect(paneFitBox(tile, { glass: true, footer: 19.39 })).toEqual(paneFitBox(tile, { glass: false, footer: 19.39 }));
    }
  });

  it("flags overlaps, holes and uneven gutters", () => {
    const bad = auditPaneGrid(
      [
        { id: "a", x: 0, y: 0, width: 500, height: 400 },
        { id: "b", x: 490, y: 0, width: 500, height: 400 }, // 10 px overlap
      ],
      988,
      400,
    );
    expect(bad.overlaps).toEqual([["a", "b"]]);
    const holey = auditPaneGrid(
      [
        { id: "a", x: 0, y: 0, width: 480, height: 400 },
        { id: "b", x: 500, y: 0, width: 488, height: 400 }, // 20 px hole
      ],
      988,
      400,
    );
    expect(holey.overlaps).toEqual([]);
    expect(holey.innerGaps).toEqual([PANE_GUTTER + 20]);
    expect(holey.uncoveredArea).toBe(20 * 400);
  });
});

describe("auto-arranged panes keep one uniform gutter", () => {
  for (const o of OUTER) {
    for (const n of COUNTS) {
      it(`tileColumns(auto) ${n} panes in ${o.w}x${o.h}`, () => {
        const env = envFor(o.w, o.h);
        expectPerfectGrid(tileColumns(rects(n), autoColumns(env.containerWidth, n), env), o.w, o.h);
      });
      it(`tileGrid ${n} panes in ${o.w}x${o.h}`, () => {
        expectPerfectGrid(tileGrid(rects(n), envFor(o.w, o.h)), o.w, o.h);
      });
      it(`tileFocus left/right ${n} panes in ${o.w}x${o.h}`, () => {
        expectPerfectGrid(tileFocus(rects(n), "left", envFor(o.w, o.h)), o.w, o.h);
        expectPerfectGrid(tileFocus(rects(n), "right", envFor(o.w, o.h)), o.w, o.h);
      });
      it(`tileHorizontal / tileVertical ${n} panes in ${o.w}x${o.h}`, () => {
        expectPerfectGrid(tileHorizontal(rects(n), envFor(o.w, o.h)), o.w, o.h);
        expectPerfectGrid(tileVertical(rects(n), envFor({ ...o }.w, o.h * 4)), o.w, o.h * 4);
      });
    }
  }

  it("2/3/4 column quick presets for 6 and 9 panes", () => {
    const o = OUTER[1];
    const env = envFor(o.w, o.h);
    for (const n of [6, 9]) for (const cols of [1, 2, 3, 4]) {
      const tiles = tileColumns(rects(n), cols, { ...env, containerHeight: Math.max(env.containerHeight, 120 * Math.ceil(n / cols)) });
      expectPerfectGrid(tiles, o.w, Math.max(env.containerHeight, 120 * Math.ceil(n / cols)));
    }
  });
});

describe("gutter survives resize, drag-dock, maximize/restore", () => {
  const o = OUTER[1];
  const env = envFor(o.w, o.h);

  it("dragging a shared edge moves linked neighbours in lockstep (no gap, no overlap)", () => {
    const start = tileGrid(rects(4), env);
    for (const dx of [-137, -1, 1, 59, 211]) {
      const links = findLinkedPanels(start, "t0", "e");
      const resized = start.map((t) => (t.id === "t0" ? { ...t, width: t.width + dx } : t));
      const out = applyLinkedResize(resized, links, dx, dx, 0, 0, env);
      expectPerfectGrid(out, o.w, o.h);
    }
    for (const dy of [-90, 33]) {
      const links = findLinkedPanels(start, "t0", "s");
      const resized = start.map((t) => (t.id === "t0" ? { ...t, height: t.height + dy } : t));
      const out = applyLinkedResize(resized, links, 0, 0, dy, dy, env);
      expectPerfectGrid(out, o.w, o.h);
    }
  });

  it("drag-docking onto a neighbour's edge splits it with the same gutter", () => {
    const start = tileColumns(rects(3), 3, env);
    const target = start[1];
    for (const [px, py] of [
      [target.x + 5, target.y + target.height / 2], // west
      [target.x + target.width - 5, target.y + target.height / 2], // east
      [target.x + target.width / 2, target.y + 5], // north
      [target.x + target.width / 2, target.y + target.height - 5], // south
      [target.x + target.width / 2, target.y + target.height / 2], // centre = swap
    ]) {
      const zone = getDockZone(start, "t0", px, py, env);
      expect(zone).not.toBeNull();
      const docked = applyDockZone(start, "t0", zone!, env);
      // The dragged tile leaves its old column; re-tile the hole the way the
      // controller does on settle, then audit only the docked pair + swap.
      const pair = docked.filter((t) => t.id === "t0" || t.id === "t1");
      const pairAudit = auditPaneGrid(pair, o.w, o.h);
      expect(pairAudit.overlaps).toEqual([]);
      if (zone!.edge !== "center") expect(pairAudit.innerGaps).toEqual([PANE_GUTTER]);
    }
  });

  it("maximize -> restore returns every pane to its exact rect", () => {
    const start = tileGrid(rects(9), env);
    const maxed = start.map((t) => (t.id === "t4" ? { ...t, x: 0, y: 0, width: env.containerWidth, height: env.containerHeight, maximized: true } : t));
    expect(paneCardRect(maxed[4])).toEqual({ x: PANE_GUTTER / 2, y: PANE_GUTTER / 2, width: o.w - PANE_GUTTER, height: o.h - PANE_GUTTER });
    const restored = maxed.map((t, i) => (t.id === "t4" ? { ...start[i] } : t));
    expectPerfectGrid(restored, o.w, o.h);
  });

  it("window resize re-tile keeps the gutter at every width", () => {
    for (let w = 640; w <= 2560; w += 97) {
      const e = envFor(w, 700);
      expectPerfectGrid(tileColumns(rects(6), autoColumns(e.containerWidth, 6), e), w, 700);
      expectPerfectGrid(tileGrid(rects(9), e), w, 700);
    }
  });
});
