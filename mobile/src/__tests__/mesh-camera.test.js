// The 2D mesh map's camera: the same worklets the UI thread runs.
import {
  FOLLOW_RESUME_MS, MODE, createCamera, flyCamera, panLimits, placeCamera, rubber, screenToWorld, springStep, stepCamera, tapRadius, touchDown,
  touchMove, touchUp, unrubber, zoomCamera,
} from '../lib/mesh/camera-control';
import { covers, planRaster, rasterFor, snapToGrid } from '../lib/mesh/raster-plan';
import { flightAt, motionPhase, orbitFrames, packetFlight, planWalks, segAt } from '../lib/mesh/walk';
import { createPace, notePace } from '../lib/mesh/pace';
import { packetFromMessage, packetHead } from '../lib/mesh/motion';

const BOUNDS = { minX: -400, maxX: 2000, minY: -100, maxY: 1300 };
function cam(k = 1, x = -400, y = -300) {
  const S = createCamera();
  Object.assign(S, { w: 390, h: 844, minK: 0.12, maxK: 3.5, bounds: BOUNDS });
  placeCamera(S, k, x, y);
  return S;
}
const at = (...p) => p.map(([x, y], id) => ({ id, x, y }));
/** Run frames until the camera rests; returns the path. */
function run(S, t0, { fps = 60, max = 6000, follow = null } = {}) {
  const path = [];
  for (let t = t0; t < t0 + max; t += 1000 / fps) {
    const did = stepCamera(S, t, 1000 / fps, follow);
    path.push({ t, k: S.k, x: S.x, y: S.y });
    if (did === 2) break;
  }
  return path;
}

describe('pan', () => {
  test('tracks the finger 1:1 from where the slop was crossed, without a jump', () => {
    const S = cam();
    touchDown(S, at([200, 400]), 0);
    expect(touchMove(S, at([202, 401]), 8)).toBe(false);
    expect([S.x, S.y]).toEqual([-400, -300]); // still a tap
    expect(touchMove(S, at([206, 400]), 16)).toBe(true);
    expect(S.x).toBeCloseTo(-400, 6); // begins here
    touchMove(S, at([256, 370]), 24);
    expect(S.x).toBeCloseTo(-350, 6);
    expect(S.y).toBeCloseTo(-330, 6);
  });
  test('a tap leaves the camera alone and comes to rest at once', () => {
    const S = cam();
    touchDown(S, at([200, 400]), 0);
    touchUp(S, [], 60);
    expect(run(S, 70)).toHaveLength(1);
    expect(S).toMatchObject({ k: 1, x: -400, y: -300, mode: MODE.IDLE, moved: false });
  });
});

describe('pinch', () => {
  test('zooms about the fingers: the world point between them stays between them', () => {
    const S = cam();
    touchDown(S, at([150, 300], [250, 500]), 0);
    const mid = screenToWorld(S, 200, 400);
    touchMove(S, at([100, 200], [300, 600]), 16);
    expect(S.k).toBeCloseTo(2, 6);
    const now = screenToWorld(S, 200, 400);
    expect(now.x).toBeCloseTo(mid.x, 6);
    expect(now.y).toBeCloseTo(mid.y, 6);
  });
  test('pans and zooms together', () => {
    const S = cam();
    touchDown(S, at([150, 400], [250, 400]), 0);
    const mid = screenToWorld(S, 200, 400);
    touchMove(S, at([180, 460], [330, 460]), 16); // centre moved (+55, +60), spread × 1.5
    expect(S.k).toBeCloseTo(1.5, 6);
    expect(screenToWorld(S, 255, 460).x).toBeCloseTo(mid.x, 6);
    expect(screenToWorld(S, 255, 460).y).toBeCloseTo(mid.y, 6);
  });
  test('one → two → one finger: no jump at either hand-over', () => {
    const S = cam();
    touchDown(S, at([200, 400]), 0);
    touchMove(S, at([230, 400]), 16);
    touchMove(S, at([240, 410]), 24);
    const a = { k: S.k, x: S.x, y: S.y };
    touchDown(S, at([240, 410], [60, 700]), 32);
    touchMove(S, at([240, 410], [60, 700]), 40);
    expect(S.k).toBeCloseTo(a.k, 9);
    expect(S.x).toBeCloseTo(a.x, 9);
    expect(S.y).toBeCloseTo(a.y, 9);
    touchMove(S, at([260, 380], [40, 740]), 48);
    const b = { k: S.k, x: S.x, y: S.y };
    touchUp(S, [{ id: 1, x: 40, y: 740 }], 56);
    touchMove(S, [{ id: 1, x: 40, y: 740 }], 64);
    expect(S.k).toBeCloseTo(b.k, 9);
    expect(S.x).toBeCloseTo(b.x, 9);
    expect(S.y).toBeCloseTo(b.y, 9);
    touchMove(S, [{ id: 1, x: 50, y: 730 }], 72); // and the one left pans 1:1
    expect(S.x - b.x).toBeCloseTo(10, 6);
    expect(S.y - b.y).toBeCloseTo(-10, 6);
  });
  test('lifting the second finger a moment later does not throw the map', () => {
    const S = cam();
    touchDown(S, at([150, 400], [250, 400]), 0);
    for (let i = 1; i <= 6; i++) touchMove(S, at([150 - i * 8, 400], [250 + i * 8, 400]), i * 8);
    touchUp(S, [{ id: 0, x: 102, y: 400 }], 50);
    touchMove(S, [{ id: 0, x: 96, y: 396 }], 58);
    touchMove(S, [{ id: 0, x: 90, y: 392 }], 66);
    touchUp(S, [], 74);
    expect([S.vx, S.vy]).toEqual([0, 0]);
    const k0 = S.k;
    run(S, 80);
    expect(S.k).toBeGreaterThan(k0); // the zoom itself eases out
    expect(S.k / k0).toBeLessThan(1.5);
  });
});

describe('momentum', () => {
  const flick = (S, dx = 12) => {
    touchDown(S, at([200, 400]), 0);
    for (let i = 1; i <= 8; i++) touchMove(S, at([200 + i * dx, 400]), i * 8);
    touchUp(S, [], 70);
  };
  test('a flick keeps the finger speed, slows down smoothly and stops', () => {
    const S = cam();
    flick(S);
    expect(S.vx).toBeCloseTo(1500, 0);
    const p = run(S, 80);
    const step = p.slice(1).map((q, i) => q.x - p[i].x);
    for (let i = 1; i < step.length; i++) expect(step[i]).toBeLessThanOrEqual(step[i - 1] + 1e-9);
    expect(S.mode).toBe(MODE.IDLE);
    expect(S.y).toBeCloseTo(-300, 6);
  });
  test('a pan and a throw leave the zoom bit for bit alone, so labels are not woken', () => {
    const S = cam(0.3374, -400, -300);
    touchDown(S, at([300, 400]), 0);
    for (let i = 1; i <= 8; i++) touchMove(S, at([300 - i * 12, 400]), i * 8);
    touchUp(S, [], 66);
    const path = run(S, 70);
    expect(path.length).toBeGreaterThan(20);
    expect(new Set(path.map((p) => p.k))).toEqual(new Set([0.3374]));
  });
  test('the same path at 30, 60 and 120 Hz', () => {
    const ends = [30, 60, 120].map((fps) => {
      const S = cam();
      flick(S);
      for (let i = 0; i < fps / 2; i++) stepCamera(S, 80 + (i * 1000) / fps, 1000 / fps, null);
      return S.x;
    });
    expect(ends[1]).toBeCloseTo(ends[0], 3);
    expect(ends[2]).toBeCloseTo(ends[0], 3);
  });
  test('a finger that rested before lifting does not throw', () => {
    const S = cam();
    touchDown(S, at([200, 400]), 0);
    for (let i = 1; i <= 8; i++) touchMove(S, at([200 + i * 12, 400]), i * 8);
    touchUp(S, [], 300);
    expect([S.vx, S.vy]).toEqual([0, 0]);
  });
  test('a touch stops the throw where it is, and is not a tap', () => {
    const S = cam();
    flick(S);
    for (let i = 0; i < 6; i++) stepCamera(S, 80 + i * 16, 16, null);
    const x = S.x;
    touchDown(S, at([100, 100]), 200);
    stepCamera(S, 216, 16, null);
    expect(S.x).toBe(x);
    expect(S.caught).toBe(true);
    expect(S.mode).toBe(MODE.TOUCH);
  });
});

describe('limits', () => {
  test('rubber band: resists, never passes its size, and inverts exactly', () => {
    expect(rubber(100, 400)).toBeLessThan(60);
    expect(rubber(1e6, 400)).toBeLessThan(400);
    for (const v of [-350, -20, 0, 5, 180, 900]) expect(unrubber(rubber(v, 400), 400)).toBeCloseTo(v, 6);
  });
  test('past the edge the map lags the finger, then springs back onto the limit', () => {
    const S = cam();
    const lim = panLimits(S, 1);
    placeCamera(S, 1, lim.x1, -300);
    touchDown(S, at([100, 400]), 0);
    touchMove(S, at([110, 400]), 8);
    touchMove(S, at([310, 400]), 16);
    expect(S.x).toBeGreaterThan(lim.x1);
    expect(S.x - lim.x1).toBeLessThan(120);
    touchUp(S, [], 200);
    const p = run(S, 210);
    expect(S.x).toBeCloseTo(lim.x1, 6);
    for (const q of p) expect(q.x).toBeGreaterThanOrEqual(lim.x1 - 0.5); // no bounce to the other side
  });
  test('grabbing the map mid-spring does not jump', () => {
    const S = cam();
    const lim = panLimits(S, 1);
    placeCamera(S, 1, lim.x1 + 60, -300);
    touchDown(S, at([100, 400]), 0);
    touchMove(S, at([105, 400]), 8);
    expect(S.x).toBeCloseTo(lim.x1 + 60, 6);
  });
  test('zoom past the limit gives a little and returns about the fingers', () => {
    const S = cam(3.2, -1800, -1500);
    touchDown(S, at([150, 400], [250, 400]), 0);
    touchMove(S, at([50, 400], [350, 400]), 16);
    expect(S.k).toBeGreaterThan(3.5);
    expect(S.k).toBeLessThan(3.5 * Math.exp(0.45));
    const mid = screenToWorld(S, 200, 400);
    touchUp(S, [{ id: 0, x: 50, y: 400 }], 300);
    touchUp(S, [], 310);
    run(S, 320);
    expect(S.k).toBeCloseTo(3.5, 6);
    expect(screenToWorld(S, 200, 400).x).toBeCloseTo(mid.x, 3);
  });
  test('a hard throw cannot lose the map', () => {
    const S = cam();
    touchDown(S, at([200, 400]), 0);
    for (let i = 1; i <= 8; i++) touchMove(S, at([200 + i * 60, 400 + i * 60]), i * 8);
    touchUp(S, [], 66);
    run(S, 80);
    const lim = panLimits(S, S.k);
    expect(S.x).toBeLessThanOrEqual(lim.x1 + 0.01);
    expect(S.y).toBeLessThanOrEqual(lim.y1 + 0.01);
    expect(S.mode).toBe(MODE.IDLE);
  });
});

describe('flights, follow and the auto-director', () => {
  test('a flight centres its point and lands exactly', () => {
    const S = cam();
    expect(flyCamera(S, 1000, 700, 1.6, 700, 0)).toBe(true);
    run(S, 0);
    expect(S.k).toBeCloseTo(1.6, 9);
    expect(screenToWorld(S, 195, 422)).toEqual({ x: expect.closeTo(1000, 6), y: expect.closeTo(700, 6) });
  });
  test('replacing a flight half-way keeps its speed (no stop and start)', () => {
    const S = cam();
    flyCamera(S, 1000, 700, 1, 700, 0);
    let t = 0;
    let last = S.x;
    let v = 0;
    for (; t < 350; t += 16) { stepCamera(S, t, 16, null); v = S.x - last; last = S.x; }
    flyCamera(S, 1300, 700, 1, 700, t);
    stepCamera(S, t + 16, 16, null);
    expect((S.x - last) / v).toBeGreaterThan(0.8);
  });
  test('a chain of short director hops is one continuous move', () => {
    const S = cam();
    const steps = [];
    let last = S.x;
    for (let i = 0; i < 90; i++) {
      if (i % 9 === 0) flyCamera(S, 700 + i * 4, 700, 1, 160, i * 16, { hop: true });
      stepCamera(S, i * 16, 16, null);
      steps.push(last - S.x);
      last = S.x;
    }
    const mid = steps.slice(25, 85);
    expect(Math.min(...mid)).toBeGreaterThan(Math.max(...mid) * 0.5); // was: down to 0 on every hop
  });
  test('zoom about a point keeps that point still; quick presses add up', () => {
    const S = cam();
    const p = screenToWorld(S, 100, 200);
    zoomCamera(S, 1.25, 100, 200, 240, 0);
    stepCamera(S, 100, 16, null);
    expect(screenToWorld(S, 100, 200).x).toBeCloseTo(p.x, 6);
    zoomCamera(S, 1.25, 100, 200, 240, 100);
    run(S, 100);
    expect(S.k).toBeCloseTo(1.5625, 6);
    expect(screenToWorld(S, 100, 200).y).toBeCloseTo(p.y, 6);
  });
  test('a touch always wins: flights are dropped and refused', () => {
    const S = cam();
    flyCamera(S, 1000, 700, 1.6, 700, 0);
    stepCamera(S, 100, 16, null);
    const x = S.x;
    touchDown(S, at([200, 400]), 110);
    expect(flyCamera(S, 0, 0, 1, 700, 120)).toBe(false);
    expect(flyCamera(S, 0, 0, 1, 160, 120, { hop: true, force: true })).toBe(false);
    stepCamera(S, 130, 16, null);
    expect(S.x).toBe(x);
  });
  test('follow eases to a walking agent, yields to a touch, then resumes at the user’s zoom', () => {
    const S = cam();
    S.follow = { lk: Math.log(1.5) };
    const seg = { x0: 900, y0: 600, x1: 1200, y1: 600, t0: 0, ms: 5000 };
    let worst = 0;
    let last = null;
    for (let t = 0; t < 4000; t += 16) {
      stepCamera(S, t, 16, segAt(seg, t));
      if (t > 2000) { const d = S.x - last; worst = Math.max(worst, Math.abs(d + (0.06 * 1.5 * 16))); }
      last = S.x;
    }
    expect(worst).toBeLessThan(0.05); // steady: moves exactly as fast as the agent
    touchDown(S, at([100, 400], [200, 400]), 4000);
    touchMove(S, at([50, 400], [250, 400]), 4016);
    touchUp(S, [{ id: 0, x: 50, y: 400 }], 4200);
    touchUp(S, [], 4210);
    run(S, 4220);
    const rest = S.x;
    stepCamera(S, 4900, 16, { x: 1200, y: 600 });
    expect(S.x).toBe(rest);
    run(S, 4210 + FOLLOW_RESUME_MS + 10, { follow: { x: 1200, y: 600 } });
    expect(S.k).toBeCloseTo(3, 2);
    expect(screenToWorld(S, 195, 422).x).toBeCloseTo(1200, 0);
  });
  test('Reduce Motion: flights are cuts', () => {
    const S = cam();
    S.reduce = true;
    flyCamera(S, 1000, 700, 1.6, 700, 0);
    expect(S.k).toBeCloseTo(1.6, 9);
    expect(S.mode).toBe(MODE.IDLE);
  });
  test('spring step is exact for any frame length', () => {
    const one = springStep(100, 0, 12, 0.1);
    let two = [100, 0];
    for (let i = 0; i < 10; i++) two = springStep(two[0], two[1], 12, 0.01);
    expect(two[0]).toBeCloseTo(one[0], 9);
  });
  test('small agents stay easy to hit: ≥ 28 px of finger room at any zoom', () => {
    for (const k of [0.12, 0.3, 1, 3.5]) expect(tapRadius(k) * k).toBeGreaterThanOrEqual(28 - 1e-9);
  });
});

describe('cached station picture', () => {
  const size = { w: 390, h: 844 };
  const drawn = { minX: -700, maxX: 2300, minY: -250, maxY: 1450 };
  const c = { k: 1, x: -500, y: -200 };
  test('small pans reuse it; leaving it or another zoom redraws it', () => {
    const r = planRaster(null, c, size, drawn, true);
    expect(planRaster(r, { ...c, x: -540 }, size, drawn, true)).toBe(r);
    expect(planRaster(r, { ...c, x: -640 }, size, drawn, false)).not.toBe(r);
    expect(planRaster(r, { ...c, k: 1.2 }, size, drawn, false)).toBe(r); // mid-pinch: only moved
    expect(planRaster(r, { ...c, k: 1.2 }, size, drawn, true)).not.toBe(r); // at rest: sharp
  });
  test('it covers the view and is never larger than 2.6 screens', () => {
    for (const k of [0.15, 0.5, 1, 3.5]) {
      const cm = { k, x: 195 - 800 * k, y: 422 - 600 * k };
      const r = rasterFor(cm, size, drawn);
      expect(covers(r, cm, size, drawn)).toBe(true);
      expect(r.w * r.h).toBeLessThanOrEqual(390 * 844 * 2.6);
    }
  });
  test('its pixels line up with the screen, also after a pan', () => {
    const r = rasterFor({ k: 0.37, x: 12.34, y: 56.78 }, size, drawn);
    expect((12.34 + r.x0 * 0.37) % 1).toBeCloseTo(0, 6);
    const p = snapToGrid({ k: 0.37, x: 30.11, y: 44.9 }, r, 3);
    expect(Math.abs(p.x - 30.11)).toBeLessThan(0.34 / 2 + 1e-6);
    expect(((p.x + r.x0 * 0.37) * 3) % 1).toBeCloseTo(0, 5);
  });
});

describe('agents and packets in closed form', () => {
  test('walks at 60 px/s, keeps its identity while the spot is the same, turns from where it is', () => {
    const t1 = new Map([['a', { x: 0, y: 0 }]]);
    const w1 = planWalks(new Map(), t1, 0);
    expect(w1.get('a').ms).toBe(0);
    const w2 = planWalks(w1, new Map([['a', { x: 120, y: 0 }]]), 1000);
    expect(segAt(w2.get('a'), 2000)).toEqual({ x: 60, y: 0 });
    expect(planWalks(w2, new Map([['a', { x: 120, y: 0 }]]), 1500).get('a')).toBe(w2.get('a'));
    const w3 = planWalks(w2, new Map([['a', { x: 60, y: 60 }]]), 2000);
    expect(segAt(w3.get('a'), 2000)).toEqual({ x: 60, y: 0 });
    expect(segAt(w3.get('a'), 9999)).toEqual({ x: 60, y: 60 });
    expect(planWalks(w1, new Map([['a', { x: 5000, y: 0 }]]), 0).get('a').ms).toBe(0); // teleport
  });
  test('packets fly the web arc', () => {
    const pk = packetFromMessage({ runId: 'r1', seq: 1, kind: 'submission', to: 'reviewer' }, 1000);
    const w = { x: 0, y: 500 };
    const au = { x: 1000, y: 100 };
    const f = packetFlight(pk, w, au);
    for (const t of [1000, 1400, 2000, 2900]) {
      const a = flightAt(f, t);
      const b = packetHead(pk, w, au, t);
      expect(a.x).toBeCloseTo(b.x, 6);
      expect(a.y).toBeCloseTo(b.y, 6);
    }
    expect(flightAt(f, 99999)).toBeNull();
  });
  test('the orbit loop is the web ellipse, phases differ per agent', () => {
    const f = Object.values(orbitFrames());
    for (const { transform: [{ translateX }, { translateY }] } of f) expect(Math.hypot(translateX, translateY / 0.55)).toBeCloseTo(8, 6);
    expect(motionPhase('agent:a')).not.toBe(motionPhase('agent:b'));
  });
});

describe('pace: slows idle motion when the phone struggles', () => {
  const feed = (p, dt, ms) => { let l = 0; for (let t = 0; t < ms; t += dt) l = notePace(p, dt); return l; };
  test('levels', () => {
    const p = createPace();
    expect(feed(p, 8.3, 5000)).toBe(0);
    expect(feed(p, 33.3, 1000)).toBe(0); // a hiccup is not heat
    expect(feed(p, 33.3, 3000)).toBe(1);
    expect(feed(p, 60, 4000)).toBe(2);
    expect(feed(p, 16.7, 8000)).toBe(1);
    expect(feed(p, 16.7, 8000)).toBe(0);
    expect(notePace(p, 60000)).toBe(0); // back from the background
  });
});
