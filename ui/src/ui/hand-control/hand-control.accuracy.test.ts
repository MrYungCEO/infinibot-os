/**
 * Click-vs-drag accuracy on NOISY, realistic pinch sequences (jitter, hand rotation, distance,
 * low fps, pre-pinch drift, a pinch that never fully closes, the middle finger curling along).
 *
 * Writes a before/after table when the pre-fix baseline is checked out next to this file
 * (`__baseline__/`, extracted from 9a18d7c23 — see docs/hand-control/PINCH.md); otherwise it
 * only asserts the new pipeline's accuracy.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HandPipeline } from "./pipeline.js";
import { DEFAULT_HAND_SETTINGS } from "./settings.js";
import { syntheticHand } from "./synthetic-hand.js";
import type { HandEvent, HandFrame, Landmark } from "./types.js";

const VIEW = { width: 1440, height: 900 };
const HERE = dirname(fileURLToPath(import.meta.url));

/** Deterministic PRNG. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(Math.max(1e-9, r()))) * Math.cos(2 * Math.PI * r());
}

interface Cond {
  name: string;
  fps: number;
  jitter: number; // landmark noise σ (normalised)
  size: number; // palm size (frame-height fraction): distance from camera
  pitch: number; // fingers tilted toward the camera (rad)
  roll: number; // in-plane rotation (rad)
  gap: number; // thumb–index gap at "touch" (hand sizes): MediaPipe rarely reads 0
}

const CONDS: Cond[] = [
  { name: "clean 30fps", fps: 30, jitter: 0.001, size: 0.16, pitch: 0, roll: 0, gap: 0.12 },
  { name: "jitter", fps: 30, jitter: 0.004, size: 0.16, pitch: 0, roll: 0, gap: 0.16 },
  { name: "rotated (pitch 50°, roll 25°)", fps: 30, jitter: 0.002, size: 0.16, pitch: 0.87, roll: 0.44, gap: 0.16 },
  { name: "far (small hand)", fps: 30, jitter: 0.003, size: 0.08, pitch: 0.3, roll: 0, gap: 0.18 },
  { name: "near (big hand)", fps: 30, jitter: 0.003, size: 0.26, pitch: 0.2, roll: 0.2, gap: 0.14 },
  { name: "low fps (12)", fps: 12, jitter: 0.003, size: 0.15, pitch: 0.3, roll: 0.2, gap: 0.16 },
  { name: "all at once", fps: 12, jitter: 0.004, size: 0.1, pitch: 0.7, roll: 0.35, gap: 0.2 },
];

/**
 * A "real" pinch frame: synthetic pinch pose, then the thumb backed off to `gap`, the middle tip
 * pulled in next to the thumb (it curls along), 3D rotation (pitch → z + foreshortening, roll),
 * and per-landmark jitter.
 */
function realisticHand(x: number, y: number, closure: number, c: Cond, r: () => number) {
  const open = syntheticHand({ x, y, shape: "relaxed", size: c.size });
  const pin = syntheticHand({ x, y, shape: "pinchIndex", size: c.size });
  const L: Landmark[] = open.landmarks.map((p, i) => {
    const q = pin.landmarks[i];
    return { x: p.x + (q.x - p.x) * closure, y: p.y + (q.y - p.y) * closure, z: 0 };
  });
  // Thumb never fully meets the index: keep `gap` hand sizes between the tips at full closure.
  const scale = c.size; // ≈ palm length in frame-height units
  const aspect = 4 / 3;
  const ti = L[8];
  const tt = L[4];
  let vx = (tt.x - ti.x) * aspect;
  let vy = tt.y - ti.y;
  const vl = Math.hypot(vx, vy) || 1e-6;
  const want = Math.max(vl, c.gap * scale * closure + vl * (1 - closure));
  vx = (vx / vl) * want;
  vy = (vy / vl) * want;
  L[4] = { x: ti.x + vx / aspect, y: ti.y + vy, z: 0 };
  // Middle finger curls along: its tip sits just past the thumb.
  if (closure > 0.5) {
    const k = (closure - 0.5) * 2;
    const mt = L[12];
    const goal = { x: L[4].x + (0.07 * scale) / aspect, y: L[4].y - 0.05 * scale };
    L[12] = { x: mt.x + (goal.x - mt.x) * k * 0.8, y: mt.y + (goal.y - mt.y) * k * 0.8, z: 0 };
  }
  // 3D: pitch about the wrist's horizontal axis (foreshortens y, adds z), then roll in-plane.
  const w = L[0];
  for (let i = 0; i < 21; i += 1) {
    const p = L[i];
    const dy = p.y - w.y;
    let px = p.x;
    let py = w.y + dy * Math.cos(c.pitch);
    const pz = -dy * Math.sin(c.pitch) / aspect;
    const dx = (px - w.x) * aspect;
    const ey = py - w.y;
    px = w.x + (dx * Math.cos(c.roll) - ey * Math.sin(c.roll)) / aspect;
    py = w.y + dx * Math.sin(c.roll) + ey * Math.cos(c.roll);
    L[i] = { x: px + gauss(r) * c.jitter, y: py + gauss(r) * c.jitter, z: pz + gauss(r) * c.jitter };
  }
  return { landmarks: L, handedness: "right" as const, score: 0.85 + r() * 0.12 };
}

type Trial = { kind: "click" | "drag"; frames: HandFrame[] };

/** Click: aim, close over ~120 ms while the palm drifts a little, hold 120–900 ms (slow clickers too), release. */
function clickTrial(c: Cond, r: () => number): Trial {
  const frames: HandFrame[] = [];
  const dt = 1000 / c.fps;
  let t = 0;
  const x0 = 0.35 + r() * 0.3;
  const y0 = 0.3 + r() * 0.25;
  const push = (x: number, y: number, cl: number) => frames.push({ t: (t += dt), width: 640, height: 480, hands: [realisticHand(x, y, cl, c, r)] });
  for (let i = 0; i < 400 / dt; i += 1) push(x0, y0, 0);
  const closeN = Math.max(2, Math.round(120 / dt));
  const drift = { x: (r() - 0.5) * 0.02, y: 0.006 + r() * 0.01 }; // closing fingers drags the palm a bit
  for (let i = 1; i <= closeN; i += 1) push(x0 + (drift.x * i) / closeN, y0 + (drift.y * i) / closeN, i / closeN);
  const holdMs = 120 + r() * 780;
  for (let i = 0; i < holdMs / dt; i += 1) push(x0 + drift.x + (r() - 0.5) * 0.006, y0 + drift.y + (r() - 0.5) * 0.006, 1);
  for (let i = 1; i <= closeN; i += 1) push(x0 + drift.x, y0 + drift.y, 1 - i / closeN);
  for (let i = 0; i < 300 / dt; i += 1) push(x0 + drift.x, y0 + drift.y, 0);
  return { kind: "click", frames };
}

/** Drag: pinch, hold still ~500 ms, move ~0.18 of the frame over 500 ms, release. */
function dragTrial(c: Cond, r: () => number): Trial {
  const frames: HandFrame[] = [];
  const dt = 1000 / c.fps;
  let t = 0;
  const x0 = 0.35 + r() * 0.1;
  const y0 = 0.35 + r() * 0.1;
  const push = (x: number, y: number, cl: number) => frames.push({ t: (t += dt), width: 640, height: 480, hands: [realisticHand(x, y, cl, c, r)] });
  for (let i = 0; i < 400 / dt; i += 1) push(x0, y0, 0);
  for (let i = 1; i <= 3; i += 1) push(x0, y0, i / 3);
  for (let i = 0; i < 500 / dt; i += 1) push(x0, y0, 1);
  const n = Math.round(500 / dt);
  for (let i = 1; i <= n; i += 1) push(x0 + (0.18 * i) / n, y0 + (0.05 * i) / n, 1);
  for (let i = 1; i <= 3; i += 1) push(x0 + 0.18, y0 + 0.05, 1 - i / 3);
  for (let i = 0; i < 300 / dt; i += 1) push(x0 + 0.18, y0 + 0.05, 0);
  return { kind: "drag", frames };
}

type PipeLike = { process(f: HandFrame): { events: HandEvent[] } };

function score(make: () => PipeLike, trials: Trial[]) {
  let clickOk = 0;
  let clickMissed = 0;
  let clickAsDrag = 0;
  let clickN = 0;
  let dragOk = 0;
  let dragN = 0;
  let dragAsClick = 0;
  for (const tr of trials) {
    const pipe = make();
    const ev: HandEvent[] = [];
    for (const f of tr.frames) ev.push(...pipe.process(f).events);
    const clicks = ev.filter((e) => e.type === "click").length;
    const drags = ev.filter((e) => e.type === "dragStart").length;
    if (tr.kind === "click") {
      clickN += 1;
      if (clicks === 1 && drags === 0) clickOk += 1;
      else if (drags > 0) clickAsDrag += 1;
      else {
        clickMissed += 1;
        if (process.env.HAND_BENCH_DEBUG) console.log("OLDMISS", ev.filter((e) => e.type !== "move").map((e) => e.type).join(","), tr.frames.length);
      }
    } else {
      dragN += 1;
      if (drags === 1 && clicks === 0 && ev.some((e) => e.type === "dragEnd")) dragOk += 1;
      else if (clicks > 0) dragAsClick += 1;
    }
  }
  return { clickAcc: clickOk / clickN, clickMissed: clickMissed / clickN, clickAsDrag: clickAsDrag / clickN, dragAcc: dragOk / dragN, dragAsClick: dragAsClick / dragN };
}

function trialsFor(c: Cond, seed: number): Trial[] {
  const r = rng(seed);
  const out: Trial[] = [];
  for (let i = 0; i < 40; i += 1) out.push(clickTrial(c, r));
  for (let i = 0; i < 15; i += 1) out.push(dragTrial(c, r));
  return out;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

describe("pinch accuracy on noisy realistic sequences", () => {
  it("new pipeline: ≥ 90 % clicks and ≥ 90 % drags in every condition; corners all reachable", async () => {
    const rows: string[] = [];
    let baseline: null | { HandPipeline: new (s: unknown, v: typeof VIEW) => PipeLike; DEFAULT_HAND_SETTINGS: unknown } = null;
    const baseDir = join(HERE, "__baseline__");
    if (existsSync(join(baseDir, "pipeline.ts"))) {
      const p = await import(/* @vite-ignore */ join(baseDir, "pipeline.ts"));
      const s = await import(/* @vite-ignore */ join(baseDir, "settings.ts"));
      baseline = { HandPipeline: p.HandPipeline, DEFAULT_HAND_SETTINGS: s.DEFAULT_HAND_SETTINGS };
    }
    rows.push("| condition | BEFORE click ok | before missed | before →drag | BEFORE drag ok | AFTER click ok | after missed | after →drag | AFTER drag ok |");
    rows.push("|---|---|---|---|---|---|---|---|---|");
    const results: Array<ReturnType<typeof score>> = [];
    CONDS.forEach((c, i) => {
      const trials = trialsFor(c, 1000 + i);
      const after = score(() => new HandPipeline(DEFAULT_HAND_SETTINGS, VIEW), trials);
      results.push(after);
      const before = baseline ? score(() => new baseline!.HandPipeline(baseline!.DEFAULT_HAND_SETTINGS, VIEW), trials) : null;
      rows.push(
        `| ${c.name} | ${before ? pct(before.clickAcc) : "—"} | ${before ? pct(before.clickMissed) : "—"} | ${before ? pct(before.clickAsDrag) : "—"} | ${before ? pct(before.dragAcc) : "—"} | ${pct(after.clickAcc)} | ${pct(after.clickMissed)} | ${pct(after.clickAsDrag)} | ${pct(after.dragAcc)} |`,
      );
    });
    const outDir = process.env.HAND_BENCH_OUT;
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "pinch-accuracy.md"), `# Pinch accuracy (40 clicks + 15 drags per condition)\n\n${rows.join("\n")}\n`);
    }
    console.log(rows.join("\n"));
    for (const r of results) {
      expect(r.clickAcc).toBeGreaterThanOrEqual(0.9);
      expect(r.clickAsDrag).toBeLessThanOrEqual(0.05);
      expect(r.dragAcc).toBeGreaterThanOrEqual(0.9);
    }
  });

  it("hand travel needed to cross the screen: before vs after (fraction of the camera frame)", async () => {
    // Sweep the hand left→right slowly; find the hand travel between cursor x=0 and x=W-1.
    const travel = (make: () => { process(f: HandFrame): { state: { cursor: { x: number; y: number } | null } } }) => {
      const pipe = make();
      let t = 0;
      let first: number | null = null;
      let last: number | null = null;
      for (let x = 0.0; x <= 1.0001; x += 0.002) {
        // settle a few frames per step (slow, deliberate sweep)
        let c: { x: number; y: number } | null = null;
        for (let k = 0; k < 3; k += 1) c = pipe.process({ t: (t += 33), width: 640, height: 480, hands: [syntheticHand({ x, y: 0.4, shape: "relaxed" })] }).state.cursor;
        if (!c) continue;
        if (first === null && c.x > 1) first = x;
        if (last === null && c.x >= VIEW.width - 2) last = x;
      }
      return first !== null && last !== null ? last - first : NaN;
    };
    const after = travel(() => new HandPipeline(DEFAULT_HAND_SETTINGS, VIEW) as never);
    let before = NaN;
    const baseDir = join(HERE, "__baseline__");
    if (existsSync(join(baseDir, "pipeline.ts"))) {
      const p = await import(/* @vite-ignore */ join(baseDir, "pipeline.ts"));
      const s = await import(/* @vite-ignore */ join(baseDir, "settings.ts"));
      before = travel(() => new p.HandPipeline(s.DEFAULT_HAND_SETTINGS, VIEW));
    }
    const line = `Hand travel to cross the screen (fraction of camera frame width, slow sweep): BEFORE ${Number.isFinite(before) ? before.toFixed(3) : "edge never reached in a full-frame sweep (needed clutching)"} → AFTER ${after.toFixed(3)}`;
    console.log(line);
    if (process.env.HAND_BENCH_OUT) writeFileSync(join(process.env.HAND_BENCH_OUT, "travel.md"), line + "\n");
    expect(after).toBeLessThan(0.25);
  });

  it("corner reach: a comfortable hand box reaches all four corners and the centre, no clutching", () => {
    const pipe = new HandPipeline(DEFAULT_HAND_SETTINGS, VIEW);
    const b = DEFAULT_HAND_SETTINGS.calibration;
    let t = 0;
    const at = (x: number, y: number) => {
      let last = { x: -1, y: -1 };
      for (let i = 0; i < 20; i += 1) {
        const out = pipe.process({ t: (t += 33), width: 640, height: 480, hands: [syntheticHand({ x, y, shape: "relaxed" })] });
        if (out.state.cursor) last = out.state.cursor;
      }
      return last;
    };
    // Hand stays INSIDE the control box (corners at 3 % inset) — never needs to leave it or reset.
    const ix = (b.x1 - b.x0) * 0.03;
    const iy = (b.y1 - b.y0) * 0.03;
    const corners = [
      at(b.x0 + ix, b.y0 + iy),
      at(b.x1 - ix, b.y0 + iy),
      at(b.x1 - ix, b.y1 - iy),
      at(b.x0 + ix, b.y1 - iy),
    ];
    const W = VIEW.width - 1;
    const H = VIEW.height - 1;
    const want = [
      { x: 0, y: 0 },
      { x: W, y: 0 },
      { x: W, y: H },
      { x: 0, y: H },
    ];
    corners.forEach((c, i) => {
      expect(Math.abs(c.x - want[i].x)).toBeLessThanOrEqual(2);
      expect(Math.abs(c.y - want[i].y)).toBeLessThanOrEqual(2);
    });
    // Back to the first corner after a full lap: same spot (no drift accumulated).
    const again = at(b.x0 + ix, b.y0 + iy);
    expect(Math.hypot(again.x - corners[0].x, again.y - corners[0].y)).toBeLessThanOrEqual(2);
    const mid = at((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    expect(Math.abs(mid.x - W / 2)).toBeLessThan(30);
    expect(Math.abs(mid.y - H / 2)).toBeLessThan(30);
  });
});
