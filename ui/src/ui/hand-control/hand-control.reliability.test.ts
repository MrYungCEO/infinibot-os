/**
 * Click reliability bench .
 *
 * Harsh, realistic, NOISY sequences — the failure modes real webcams produce, not clean poses:
 *  - occlusion: confidence dips (and a dropped frame) exactly while the fingers close
 *  - landmark spikes: a one-frame thumb outlier in the middle of a held pinch
 *  - slow clickers: long holds while the palm drifts slowly (classic false drag)
 *  - quick taps, release bounce, weak pinches that never fully close
 *  - everything at once on a 12 fps camera
 * plus false clicks while just pointing, small-target precision, step lag, the alternative click
 * methods, and corner reach from a guided (rest-centred, off-centre) calibration.
 *
 * BEFORE = the code that was live at the start of this run (copied into the untracked `__baseline__/`
 * from 1c305c7c3 — see docs/hand-control/CLICK_RELIABILITY.md). Without it only AFTER is asserted.
 * HAND_BENCH_OUT=<dir> writes the tables as markdown.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HandPipeline } from "./pipeline.js";
import { guidedCalibration } from "./pointer-mapper.js";
import { clickLevelsFromPresses, DEFAULT_HAND_SETTINGS, type HandControlSettings } from "./settings.js";
import { syntheticHand, type SyntheticShape } from "./synthetic-hand.js";
import { computeFeatures } from "./hand-features.js";
import type { ClickMethod, DetectedHand, HandEvent, HandFrame, Landmark, Point } from "./types.js";

const VIEW = { width: 1440, height: 900 };
const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = join(HERE, "__baseline__");
const HAVE_BASE = existsSync(join(BASE, "pipeline.ts"));

type Pipe = { process(f: HandFrame): { events: HandEvent[]; state: { cursor: Point | null } } };
type MakePipe = (s?: Partial<HandControlSettings>) => Pipe;

const after: MakePipe = (s = {}) => new HandPipeline({ ...DEFAULT_HAND_SETTINGS, ...s }, VIEW);
let before: MakePipe | null = null;
async function loadBefore(): Promise<MakePipe | null> {
  if (!HAVE_BASE) return null;
  if (before) return before;
  const p = await import(/* @vite-ignore */ join(BASE, "pipeline.ts"));
  const st = await import(/* @vite-ignore */ join(BASE, "settings.ts"));
  before = (s = {}) => new p.HandPipeline({ ...st.DEFAULT_HAND_SETTINGS, ...s }, VIEW);
  return before;
}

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
  jitter: number;
  size: number;
  pitch: number;
  roll: number;
  /** Thumb–index gap at "touch" (hand sizes). */
  gap: number;
  /** Confidence dip (and one dropped frame) while the fingers close. */
  occlusion?: boolean;
  /** Probability per held frame of a one-frame thumb outlier. */
  spikes?: number;
  /** Hold range ms. */
  hold?: [number, number];
  /** Slow palm drift during the hold (normalised units / s). */
  drift?: number;
  /** One-frame re-close shortly after release. */
  bounce?: boolean;
}

const CONDS: Cond[] = [
  { name: "clean 30 fps", fps: 30, jitter: 0.0015, size: 0.16, pitch: 0, roll: 0, gap: 0.12 },
  { name: "occlusion dip at closure", fps: 30, jitter: 0.003, size: 0.15, pitch: 0.3, roll: 0.1, gap: 0.15, occlusion: true },
  { name: "landmark spikes while held", fps: 30, jitter: 0.003, size: 0.15, pitch: 0.2, roll: 0.1, gap: 0.14, spikes: 0.12, hold: [250, 700] },
  { name: "slow clicker + palm drift", fps: 30, jitter: 0.003, size: 0.15, pitch: 0.2, roll: 0.1, gap: 0.14, hold: [700, 1300], drift: 0.035 },
  { name: "quick tap (40–90 ms)", fps: 30, jitter: 0.003, size: 0.15, pitch: 0.2, roll: 0.1, gap: 0.14, hold: [40, 90] },
  { name: "release bounce", fps: 30, jitter: 0.003, size: 0.15, pitch: 0.2, roll: 0.1, gap: 0.14, bounce: true },
  { name: "everything, 12 fps", fps: 12, jitter: 0.004, size: 0.1, pitch: 0.6, roll: 0.3, gap: 0.18, occlusion: true, spikes: 0.08, hold: [120, 1100], drift: 0.025, bounce: true },
];

type Gesture = "pinch" | "thumbTap" | "airTap";

/** Landmarks between the relaxed aiming hand and a click shape, with gap / rotation / jitter. */
function hand(x: number, y: number, closure: number, c: Cond, r: () => number, g: Gesture = "pinch", spike = false): DetectedHand {
  const shape: SyntheticShape = g === "pinch" ? "pinchIndex" : g === "thumbTap" ? "tapThumb" : "airTapDown";
  const open = syntheticHand({ x, y, shape: "relaxed", size: c.size });
  const closed = syntheticHand({ x, y, shape, size: c.size });
  const L: Landmark[] = open.landmarks.map((p, i) => {
    const q = closed.landmarks[i];
    return { x: p.x + (q.x - p.x) * closure, y: p.y + (q.y - p.y) * closure, z: 0 };
  });
  const aspect = 4 / 3;
  if (g === "pinch") {
    // The thumb never quite meets the index: keep `gap` hand sizes between the tips at full closure.
    const ti = L[8];
    const tt = L[4];
    let vx = (tt.x - ti.x) * aspect;
    let vy = tt.y - ti.y;
    const vl = Math.hypot(vx, vy) || 1e-6;
    const want = Math.max(vl, c.gap * c.size * closure + vl * (1 - closure));
    vx = (vx / vl) * want;
    vy = (vy / vl) * want;
    L[4] = { x: ti.x + vx / aspect, y: ti.y + vy, z: 0 };
    if (closure > 0.5) {
      // The middle finger curls along.
      const k = (closure - 0.5) * 2;
      const goal = { x: L[4].x + (0.07 * c.size) / aspect, y: L[4].y - 0.05 * c.size };
      L[12] = { x: L[12].x + (goal.x - L[12].x) * k * 0.8, y: L[12].y + (goal.y - L[12].y) * k * 0.8, z: 0 };
    }
  } else if (g === "thumbTap" && closure > 0) {
    L[4] = { x: L[4].x + ((c.gap * 0.5 * c.size) / aspect) * closure, y: L[4].y, z: 0 };
  }
  if (spike) L[4] = { x: L[4].x + (0.45 * c.size) / aspect, y: L[4].y + 0.3 * c.size, z: 0 };
  const w = L[0];
  for (let i = 0; i < 21; i += 1) {
    const p = L[i];
    const dy = p.y - w.y;
    let px = p.x;
    let py = w.y + dy * Math.cos(c.pitch);
    const pz = (-dy * Math.sin(c.pitch)) / aspect;
    const dx = (px - w.x) * aspect;
    const ey = py - w.y;
    px = w.x + (dx * Math.cos(c.roll) - ey * Math.sin(c.roll)) / aspect;
    py = w.y + dx * Math.sin(c.roll) + ey * Math.cos(c.roll);
    L[i] = { x: px + gauss(r) * c.jitter, y: py + gauss(r) * c.jitter, z: pz + gauss(r) * c.jitter };
  }
  return { landmarks: L, handedness: "right", score: 0.86 + r() * 0.1 };
}

interface Trial {
  kind: "click" | "drag";
  frames: HandFrame[];
  /** Index of the last frame before the click gesture starts (aim point = cursor there). */
  aimAt: number;
}

function trial(kind: "click" | "drag", c: Cond, r: () => number, g: Gesture = "pinch"): Trial {
  const frames: HandFrame[] = [];
  const dt = 1000 / c.fps;
  let t = 0;
  // Targets on screen: inside the default control box (gain 2.2 → ~0.23 × 0.2 of the frame).
  const x0 = 0.43 + r() * 0.14;
  const y0 = 0.32 + r() * 0.12;
  const push = (x: number, y: number, cl: number, opts: { score?: number; gone?: boolean; spike?: boolean } = {}) => {
    t += dt;
    if (opts.gone) {
      frames.push({ t, width: 640, height: 480, hands: [] });
      return;
    }
    const h = hand(x, y, cl, c, r, g, opts.spike);
    if (opts.score !== undefined) h.score = opts.score;
    frames.push({ t, width: 640, height: 480, hands: [h] });
  };
  const n = (ms: number) => Math.max(1, Math.round(ms / dt));
  // Approach + settle on the target.
  for (let i = 0; i < n(450); i += 1) push(x0 - 0.03 + (0.03 * i) / n(450), y0, 0);
  for (let i = 0; i < n(280); i += 1) push(x0, y0, 0);
  const aimAt = frames.length - 1;
  // Close over 90–170 ms; the palm creeps a little as the fingers close.
  const nc = n(90 + r() * 80);
  const creep = { x: (r() - 0.5) * 0.012, y: 0.004 + r() * 0.006 };
  let px = x0;
  let py = y0;
  for (let i = 1; i <= nc; i += 1) {
    px = x0 + (creep.x * i) / nc;
    py = y0 + (creep.y * i) / nc;
    const cl = i / nc;
    const dip = c.occlusion && cl > 0.55;
    push(px, py, cl, { score: dip ? 0.42 + r() * 0.1 : undefined, gone: c.occlusion && i === nc - 1 && nc > 2 });
  }
  if (kind === "click") {
    const [h0, h1] = c.hold ?? [80, 600];
    const hold = h0 + r() * (h1 - h0);
    const nh = n(hold);
    const dir = r() * Math.PI * 2;
    for (let i = 0; i < nh; i += 1) {
      const k = (i * dt) / 1000;
      const dx = c.drift ? Math.cos(dir) * c.drift * k : 0;
      const dy = c.drift ? Math.sin(dir) * c.drift * k : 0;
      const spike = !!c.spikes && i > 0 && i < nh - 1 && r() < c.spikes;
      push(px + dx, py + dy, 1, { spike, score: c.occlusion && i < 2 ? 0.5 : undefined });
    }
    if (c.drift) {
      px += Math.cos(dir) * c.drift * ((nh * dt) / 1000);
      py += Math.sin(dir) * c.drift * ((nh * dt) / 1000);
    }
  } else {
    for (let i = 0; i < n(480 + r() * 160); i += 1) push(px, py, 1);
    // Brisk move ~250–400 px, toward the screen centre side (a drag stays on screen).
    const ang = Math.atan2(0.385 - py, 0.5 - px) + (r() - 0.5) * 1.6;
    const len = 0.04 + r() * 0.025;
    const nm = n(300 + r() * 200);
    const sx = px;
    const sy = py;
    for (let i = 1; i <= nm; i += 1) {
      px = sx + Math.cos(ang) * len * (i / nm);
      py = sy + Math.sin(ang) * len * (i / nm);
      push(px, py, 1);
    }
    for (let i = 0; i < n(150); i += 1) push(px, py, 1);
  }
  // Release over ~80 ms, optional bounce, rest.
  const nr = n(80);
  for (let i = nr - 1; i >= 0; i -= 1) push(px, py, i / nr);
  if (c.bounce) {
    for (let i = 0; i < n(50); i += 1) push(px, py, 0);
    push(px, py, 0.85);
  }
  for (let i = 0; i < n(500); i += 1) push(px, py, 0);
  return { kind, frames, aimAt };
}

interface Score {
  clickOk: number;
  missed: number;
  falseDrag: number;
  extra: number;
  offTarget: number;
  dragOk: number;
  n: number;
  nd: number;
}

let LABEL = "";
function score(make: () => Pipe, trials: Trial[], label = ""): Score {
  LABEL = label;
  const s: Score = { clickOk: 0, missed: 0, falseDrag: 0, extra: 0, offTarget: 0, dragOk: 0, n: 0, nd: 0 };
  for (const tr of trials) {
    const pipe = make();
    let aim: Point | null = null;
    const ev: HandEvent[] = [];
    tr.frames.forEach((f, i) => {
      const o = pipe.process(f);
      ev.push(...o.events);
      if (i === tr.aimAt) aim = o.state.cursor;
    });
    const clicks = ev.filter((e): e is Extract<HandEvent, { type: "click" }> => e.type === "click");
    const drags = ev.filter((e) => e.type === "dragStart").length;
    if (tr.kind === "click") {
      s.n += 1;
      if (drags) s.falseDrag += 1;
      else if (!clicks.length) s.missed += 1;
      else if (clicks.length > 1 || clicks[0].count !== 1) s.extra += 1;
      else if (aim && Math.hypot(clicks[0].x - (aim as Point).x, clicks[0].y - (aim as Point).y) > 30) s.offTarget += 1;
      else s.clickOk += 1;
      if (process.env.HAND_BENCH_DEBUG && (drags || clicks.length !== 1)) console.log("CLICKFAIL" + LABEL, ev.filter((e) => e.type !== "move" && e.type !== "dragMove").map((e) => e.type + ("count" in e ? e.count : "")).join(","));
    } else {
      s.nd += 1;
      const ended = ev.some((e) => e.type === "dragEnd" && !e.cancelled);
      if (drags === 1 && ended && !clicks.length) s.dragOk += 1;
      else if (process.env.HAND_BENCH_DEBUG) console.log("DRAGFAIL" + LABEL, ev.filter((e) => e.type !== "move" && e.type !== "dragMove").map((e) => e.type).join(","));
    }
  }
  return s;
}

const pct = (v: number, n: number) => `${n ? Math.round((v / n) * 100) : 0}%`;

function trialsFor(c: Cond, seed: number, g: Gesture = "pinch", clicks = 40, drags = 15): Trial[] {
  const r = rng(seed);
  const out: Trial[] = [];
  for (let i = 0; i < clicks; i += 1) out.push(trial("click", c, r, g));
  for (let i = 0; i < drags; i += 1) out.push(trial("drag", c, r, g));
  return out;
}

/** Free pointing: the hand roams, fingers fidget (half-closures that are NOT clicks). Clicks per minute. */
function freePointing(make: () => Pipe, seed: number, fidget: Gesture, c: Cond): number {
  const r = rng(seed);
  const pipe = make();
  const dt = 1000 / c.fps;
  let t = 0;
  let x = 0.5;
  let y = 0.4;
  let vx = 0;
  let vy = 0;
  let clicks = 0;
  const N = Math.round(60000 / dt);
  let cl = 0;
  let clTarget = 0;
  for (let i = 0; i < N; i += 1) {
    vx = vx * 0.92 + (r() - 0.5) * 0.004;
    vy = vy * 0.92 + (r() - 0.5) * 0.004;
    x = Math.min(0.7, Math.max(0.3, x + vx));
    y = Math.min(0.6, Math.max(0.25, y + vy));
    if (r() < 0.03) clTarget = r() * 0.45; // relaxed fidgeting: fingers drift up to ~45 % closed
    cl += (clTarget - cl) * 0.2;
    t += dt;
    const o = pipe.process({ t, width: 640, height: 480, hands: [hand(x, y, cl, c, r, fidget)] });
    clicks += o.events.filter((e) => e.type === "click" || e.type === "dragStart").length;
  }
  return clicks;
}

describe("click reliability bench (noisy realistic sequences)", () => {
  it("pinch: click success / false drag / extra clicks, before vs after", async () => {
    const mk = await loadBefore();
    const rows: string[] = [
      "| condition | BEFORE click ok | missed | false drag | extra/double | off target | drag ok | AFTER click ok | missed | false drag | extra/double | off target | drag ok |",
      "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ];
    const results: Score[] = [];
    let bAll: Score | null = null;
    let aAll: Score | null = null;
    const add = (a: Score | null, b: Score) => (a ? (Object.fromEntries(Object.keys(b).map((k) => [k, (a as never)[k] + (b as never)[k]])) as unknown as Score) : { ...b });
    CONDS.forEach((c, i) => {
      const trials = trialsFor(c, 7000 + i);
      const a = score(() => after(), trials, `-A[${c.name}]`);
      const b = mk ? score(() => mk(), trials, "-B") : null;
      results.push(a);
      aAll = add(aAll, a);
      if (b) bAll = add(bAll, b);
      const cells = (s: Score | null) =>
        s ? [pct(s.clickOk, s.n), pct(s.missed, s.n), pct(s.falseDrag, s.n), pct(s.extra, s.n), pct(s.offTarget, s.n), pct(s.dragOk, s.nd)] : ["—", "—", "—", "—", "—", "—"];
      rows.push(`| ${c.name} | ${cells(b).join(" | ")} | ${cells(a).join(" | ")} |`);
    });
    const tot = (s: Score | null) => (s ? [pct(s.clickOk, s.n), pct(s.missed, s.n), pct(s.falseDrag, s.n), pct(s.extra, s.n), pct(s.offTarget, s.n), pct(s.dragOk, s.nd)] : ["—", "—", "—", "—", "—", "—"]);
    rows.push(`| **all conditions** | ${tot(bAll).join(" | ")} | ${tot(aAll).join(" | ")} |`);
    const md = `# Pinch click reliability (40 clicks + 15 drags per condition, seeded)\n\n${rows.join("\n")}\n`;
    console.log(md);
    if (process.env.HAND_BENCH_OUT) {
      mkdirSync(process.env.HAND_BENCH_OUT, { recursive: true });
      writeFileSync(join(process.env.HAND_BENCH_OUT, "click-reliability.md"), md);
    }
    for (const r of results) {
      expect(r.clickOk / r.n).toBeGreaterThanOrEqual(0.9);
      expect(r.falseDrag / r.n).toBeLessThanOrEqual(0.05);
      expect(r.dragOk / r.nd).toBeGreaterThanOrEqual(0.86);
    }
  });

  it("weak pinch (thumb never gets close): default vs the guided click calibration", async () => {
    const mk = await loadBefore();
    const c: Cond = { name: "weak pinch", fps: 30, jitter: 0.003, size: 0.15, pitch: 0.3, roll: 0.1, gap: 0.32 };
    const trials = trialsFor(c, 4242);
    // Wizard: 1.5 s relaxed + 5 deliberate presses (per-press minimum), from the same simulated user.
    const r = rng(99);
    const open: number[] = [];
    const mins: number[] = [];
    const ratio = (h: DetectedHand) => computeFeatures(h, { width: 640, height: 480 })!.pinch.index;
    for (let i = 0; i < 45; i += 1) open.push(ratio(hand(0.5, 0.4, r() * 0.15, c, r)));
    for (let p = 0; p < 5; p += 1) {
      let m = Infinity;
      for (let i = 0; i < 8; i += 1) m = Math.min(m, ratio(hand(0.5, 0.4, 0.8 + 0.2 * (i / 7), c, r)));
      mins.push(m);
    }
    const lv = clickLevelsFromPresses(open, mins)!;
    expect(lv).not.toBeNull();
    const b = mk ? score(() => mk(), trials) : null;
    const a0 = score(() => after(), trials);
    const a1 = score(() => after({ pinchThreshold: lv.threshold, pinchRelease: lv.release }), trials);
    const line = `| weak pinch (gap ${c.gap}) | BEFORE default ${b ? pct(b.clickOk, b.n) : "—"} | AFTER default ${pct(a0.clickOk, a0.n)} | AFTER + click calibration (${lv.threshold}/${lv.release}) ${pct(a1.clickOk, a1.n)} · false drag ${pct(a1.falseDrag, a1.n)} · drag ok ${pct(a1.dragOk, a1.nd)} |`;
    console.log(line);
    if (process.env.HAND_BENCH_OUT) writeFileSync(join(process.env.HAND_BENCH_OUT, "weak-pinch.md"), `# Weak pinch + calibration\n\n${line}\n`);
    expect(a1.clickOk / a1.n).toBeGreaterThanOrEqual(0.9);
    expect(a1.falseDrag / a1.n).toBeLessThanOrEqual(0.05);
  });

  it("false clicks while just pointing with fidgeting fingers (per minute)", async () => {
    const mk = await loadBefore();
    const c: Cond = { name: "fidget", fps: 30, jitter: 0.003, size: 0.15, pitch: 0.3, roll: 0.15, gap: 0.12 };
    const a = freePointing(() => after(), 31, "pinch", c);
    const b = mk ? freePointing(() => mk(), 31, "pinch", c) : NaN;
    const tap = freePointing(() => after({ clickMethod: "thumbTap" }), 32, "thumbTap", c);
    const air = freePointing(() => after({ clickMethod: "airTap" }), 33, "airTap", c);
    const line = `False clicks/drags per minute of fidgety pointing — pinch BEFORE ${Number.isNaN(b) ? "—" : b} → AFTER ${a}; thumb tap ${tap}; air tap ${air}`;
    console.log(line);
    if (process.env.HAND_BENCH_OUT) writeFileSync(join(process.env.HAND_BENCH_OUT, "false-clicks.md"), line + "\n");
    expect(a).toBeLessThanOrEqual(1);
    expect(tap).toBeLessThanOrEqual(1);
    expect(air).toBeLessThanOrEqual(1);
  });

  it("alternative click methods: thumb tap, air tap, dwell", () => {
    const rows: string[] = ["| method | condition | click ok | missed | false drag | extra | off target | drag ok |", "|---|---|---|---|---|---|---|---|"];
    const conds = [CONDS[0], CONDS[1], CONDS[2], { ...CONDS[6], name: "12 fps, rotated, noisy", spikes: 0, occlusion: false, bounce: false }];
    const res: Array<{ m: ClickMethod; s: Score }> = [];
    for (const m of ["thumbTap", "airTap"] as const) {
      conds.forEach((c, i) => {
        const trials = trialsFor(c, 9100 + i, m, 40, m === "airTap" ? 0 : 15).map((t) =>
          // An air tap is a quick dip (no hold); a thumb tap holds like a pinch.
          m === "airTap" ? { ...t, frames: t.frames } : t,
        );
        const cc = m === "airTap" ? { ...c, hold: [40, 220] as [number, number], drift: 0 } : c;
        const tr = m === "airTap" ? trialsFor(cc, 9100 + i, m, 40, 0) : trials;
        const s = score(() => after({ clickMethod: m }), tr);
        res.push({ m, s });
        rows.push(`| ${m} | ${c.name} | ${pct(s.clickOk, s.n)} | ${pct(s.missed, s.n)} | ${pct(s.falseDrag, s.n)} | ${pct(s.extra, s.n)} | ${pct(s.offTarget, s.n)} | ${s.nd ? pct(s.dragOk, s.nd) : "n/a"} |`);
      });
    }
    // Dwell: aim and hold still ~1.2 s (no finger gesture at all).
    {
      const r = rng(555);
      let ok = 0;
      const N = 30;
      for (let k = 0; k < N; k += 1) {
        const pipe = after({ clickMethod: "dwell", dwell: { enabled: false, ms: 900 } });
        let t = 0;
        const x = 0.38 + r() * 0.24;
        const y = 0.3 + r() * 0.2;
        let aim: Point | null = null;
        const ev: HandEvent[] = [];
        for (let i = 0; i < 15; i += 1) ev.push(...pipe.process({ t: (t += 33), width: 640, height: 480, hands: [hand(x - 0.05 + i * 0.0033, y, 0, CONDS[1], r)] }).events);
        for (let i = 0; i < 40; i += 1) {
          const o = pipe.process({ t: (t += 33), width: 640, height: 480, hands: [hand(x, y, 0, CONDS[1], r)] });
          if (i === 3) aim = o.state.cursor;
          ev.push(...o.events);
        }
        const cl = ev.filter((e): e is Extract<HandEvent, { type: "click" }> => e.type === "click");
        if (cl.length === 1 && aim && Math.hypot(cl[0].x - (aim as Point).x, cl[0].y - (aim as Point).y) < 30) ok += 1;
      }
      rows.push(`| dwell | noisy hold 1.3 s | ${pct(ok, N)} | | | | | n/a |`);
      res.push({ m: "dwell", s: { clickOk: ok, n: N, missed: 0, falseDrag: 0, extra: 0, offTarget: 0, dragOk: 0, nd: 0 } });
    }
    const md = `# Alternative click methods (AFTER only — new)\n\n${rows.join("\n")}\n`;
    console.log(md);
    if (process.env.HAND_BENCH_OUT) writeFileSync(join(process.env.HAND_BENCH_OUT, "click-methods.md"), md);
    for (const { s } of res) {
      expect(s.clickOk / s.n).toBeGreaterThanOrEqual(0.85);
      expect(s.falseDrag / s.n).toBeLessThanOrEqual(0.05);
    }
  });

  it("small-target precision + lag: closed-loop aiming at a 16 px target, step response", async () => {
    const mk = await loadBefore();
    // A simple human aiming model: correct the VISIBLE error with the nominal gain, with tremor.
    const aimTest = (make: () => Pipe, seed: number) => {
      const r = rng(seed);
      let acquired = 0;
      let inside = 0;
      let samples = 0;
      let timeSum = 0;
      const TRIALS = 30;
      for (let k = 0; k < TRIALS; k += 1) {
        const pipe = make();
        const tx = 300 + r() * 840;
        const ty = 200 + r() * 500;
        // Nominal: absolute control box mapping at default gain (the user's internal model).
        const box = DEFAULT_HAND_SETTINGS.calibration;
        const g = DEFAULT_HAND_SETTINGS.sensitivity;
        const bw = (box.x1 - box.x0) / g;
        const bh = (box.y1 - box.y0) / g;
        const toHand = (px: number, py: number) => ({ x: 0.5 - bw / 2 + (px / VIEW.width) * bw, y: (box.y0 + box.y1) / 2 - bh / 2 + (py / VIEW.height) * bh });
        let h = toHand(tx + (r() - 0.5) * 200, ty + (r() - 0.5) * 200);
        let t = 0;
        let cur: Point | null = null;
        let inRow = 0;
        let acqT = -1;
        for (let i = 0; i < 90; i += 1) {
          const tremor = { x: gauss(r) * 0.0012, y: gauss(r) * 0.0012 };
          const o = pipe.process({ t: (t += 33), width: 640, height: 480, hands: [syntheticHand({ x: h.x + tremor.x, y: h.y + tremor.y, shape: "relaxed", size: 0.15 })] });
          cur = o.state.cursor;
          if (!cur) continue;
          const ex = tx - cur.x;
          const ey = ty - cur.y;
          const isIn = Math.abs(ex) <= 8 && Math.abs(ey) <= 8;
          if (i >= 30) {
            samples += 1;
            if (isIn) inside += 1;
          }
          inRow = isIn ? inRow + 1 : 0;
          if (inRow >= 9 && acqT < 0) acqT = i * 33;
          // Correct 35 % of the visible error per frame (reaction-limited), in hand units.
          h = { x: h.x + (ex / VIEW.width) * bw * 0.35, y: h.y + (ey / VIEW.height) * bh * 0.35 };
        }
        if (acqT >= 0) {
          acquired += 1;
          timeSum += acqT;
        }
      }
      return { acquired: acquired / TRIALS, inside: samples ? inside / samples : 0, meanMs: acquired ? timeSum / acquired : NaN };
    };
    const step = (make: () => Pipe) => {
      // Fast hand jump of 25 % of the box: frames until the cursor covers 90 % of the move.
      const pipe = make();
      let t = 0;
      for (let i = 0; i < 20; i += 1) pipe.process({ t: (t += 33), width: 640, height: 480, hands: [syntheticHand({ x: 0.45, y: 0.4, shape: "relaxed" })] });
      const c0 = pipe.process({ t: (t += 33), width: 640, height: 480, hands: [syntheticHand({ x: 0.45, y: 0.4, shape: "relaxed" })] }).state.cursor!;
      let c = c0;
      for (let i = 0; i < 60; i += 1) c = pipe.process({ t: (t += 33), width: 640, height: 480, hands: [syntheticHand({ x: 0.51, y: 0.4, shape: "relaxed" })] }).state.cursor!;
      const end = c.x;
      const p2 = make();
      t = 0;
      for (let i = 0; i < 21; i += 1) p2.process({ t: (t += 33), width: 640, height: 480, hands: [syntheticHand({ x: 0.45, y: 0.4, shape: "relaxed" })] });
      for (let i = 1; i <= 60; i += 1) {
        const cc = p2.process({ t: (t += 33), width: 640, height: 480, hands: [syntheticHand({ x: 0.51, y: 0.4, shape: "relaxed" })] }).state.cursor!;
        if (Math.abs(cc.x - c0.x) >= 0.9 * Math.abs(end - c0.x)) return i * 33;
      }
      return NaN;
    };
    const a = aimTest(() => after(), 77);
    const b = mk ? aimTest(() => mk(), 77) : null;
    const la = step(() => after());
    const lb = mk ? step(() => mk()) : NaN;
    const f = (x: { acquired: number; inside: number; meanMs: number } | null) =>
      x ? `acquired ${Math.round(x.acquired * 100)}% · mean ${Number.isNaN(x.meanMs) ? "—" : Math.round(x.meanMs)} ms · on-target while holding ${Math.round(x.inside * 100)}%` : "—";
    const md = `# Small target (16 px) + lag\n\n- BEFORE: ${f(b)}\n- AFTER: ${f(a)}\n- Step response (fast 6 % frame move, 90 % travel): BEFORE ${Number.isNaN(lb) ? "—" : lb} ms → AFTER ${la} ms\n`;
    console.log(md);
    if (process.env.HAND_BENCH_OUT) writeFileSync(join(process.env.HAND_BENCH_OUT, "precision-lag.md"), md);
    expect(a.acquired).toBeGreaterThanOrEqual(0.9);
    if (b) expect(a.inside).toBeGreaterThanOrEqual(b.inside);
    if (!Number.isNaN(lb)) expect(la).toBeLessThanOrEqual(lb + 34);
  });

  it("corner reach from a guided calibration: off-centre elbow-rested hand, either hand", () => {
    // Rest low-right (elbow on the desk), easy reach asymmetric: more to the left/up than right/down.
    const rest = { x: 0.64, y: 0.62 };
    const reach = { left: 0.17, right: 0.09, up: 0.18, down: 0.07 };
    const r = rng(5);
    const restS: Point[] = Array.from({ length: 40 }, () => ({ x: rest.x + gauss(r) * 0.004, y: rest.y + gauss(r) * 0.004 }));
    const reachS: Point[] = [];
    for (let i = 0; i < 160; i += 1) {
      const a = (i / 160) * Math.PI * 2 * 2;
      const cx = Math.cos(a);
      const cy = Math.sin(a);
      reachS.push({ x: rest.x + (cx < 0 ? reach.left : reach.right) * cx, y: rest.y + (cy < 0 ? reach.up : reach.down) * cy });
    }
    const box = guidedCalibration(restS, reachS, "right")!;
    expect(box).not.toBeNull();
    const W = VIEW.width - 1;
    const H = VIEW.height - 1;
    const lines: string[] = [];
    for (const who of ["right", "left"] as const) {
      const pipe = new HandPipeline({ ...DEFAULT_HAND_SETTINGS, calibration: box, sensitivity: 1 }, VIEW);
      let t = 0;
      // The left hand mirrors the whole pose (the user moves the same way with the other arm).
      const mx = (x: number) => (who === "left" ? 1 - x : x);
      const at = (x: number, y: number) => {
        let last = { x: -1, y: -1 };
        for (let i = 0; i < 25; i += 1) {
          const o = pipe.process({ t: (t += 33), width: 640, height: 480, hands: [syntheticHand({ x: mx(x), y, shape: "relaxed", handedness: who })] });
          if (o.state.cursor) last = o.state.cursor;
        }
        return last;
      };
      // 85 % of the traced easy reach — never a stretch.
      const k = 0.85;
      const corners = [
        at(rest.x - reach.left * k, rest.y - reach.up * k),
        at(rest.x + reach.right * k, rest.y - reach.up * k),
        at(rest.x + reach.right * k, rest.y + reach.down * k),
        at(rest.x - reach.left * k, rest.y + reach.down * k),
      ];
      const want = who === "right" ? [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }] : [{ x: W, y: 0 }, { x: 0, y: 0 }, { x: 0, y: H }, { x: W, y: H }];
      corners.forEach((c, i) => {
        expect(Math.abs(c.x - want[i].x)).toBeLessThanOrEqual(2);
        expect(Math.abs(c.y - want[i].y)).toBeLessThanOrEqual(2);
      });
      const mid = at(rest.x, rest.y);
      expect(Math.abs(mid.x - W / 2)).toBeLessThan(40);
      expect(Math.abs(mid.y - H / 2)).toBeLessThan(40);
      lines.push(`- ${who} hand: corners ${corners.map((c) => `(${Math.round(c.x)},${Math.round(c.y)})`).join(" ")} · rest → (${Math.round(mid.x)},${Math.round(mid.y)}) of ${W}×${H}`);
    }
    const md = `# Corner reach from a guided calibration\n\nRest (${rest.x}, ${rest.y}) — elbow-rested, off-centre; traced easy reach L ${reach.left} / R ${reach.right} / U ${reach.up} / D ${reach.down}; probed at 85 % of that reach.\nBox: ${JSON.stringify(box)}\n\n${lines.join("\n")}\n`;
    console.log(md);
    if (process.env.HAND_BENCH_OUT) writeFileSync(join(process.env.HAND_BENCH_OUT, "corner-reach.md"), md);
  });
});
