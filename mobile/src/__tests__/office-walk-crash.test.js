/**
 * "Trying to walk in the office crashes the app" (iPhone, 2026-12-23): the
 * joystick's worklet threw on the UI thread, which a release build turns into
 * an app exit. These run the real compiled worklets as a phone runs them.
 */
import fs from 'fs';
import path from 'path';
import { closureNames, defaults, onUIThread, workletSources, workletsOf } from './fixtures/ui-thread';
import { frame, openOffice, usePhone, O } from './fixtures/phone-3d';
import { STICK_RADIUS, STICK_DEAD, RUN_AT, stickVector } from '../lib/office3d/touch';
import { PROBLEM_KEY, STEP_KEY, createOfficeLog } from '../lib/office3d/office-log';

usePhone();
const SRC = path.resolve(__dirname, '..');
const TOUCH = 'src/lib/office3d/touch.js';
const VIEW = 'src/components/office/Office3DView.js';
const consts = { STICK_RADIUS, STICK_DEAD, RUN_AT };
const touch = (name) => onUIThread(workletSources(TOUCH).find((c) => c.includes(`function ${name}_`)), consts);

test('the joystick maths runs on the UI thread and answers as it does in JS', () => {
  const ui = touch('stickVector');
  for (const [dx, dy] of [[0, 0], [3, 2], [20, -30], [-54, 0], [200, 200]]) expect({ ...ui(dx, dy) }).toEqual(stickVector(dx, dy));
});

test('no worklet in the app reads a captured name in a default parameter', () => {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!/__tests__|generated/.test(e.name)) walk(p); } else if (p.endsWith('.js') && /['"]worklet['"]/.test(fs.readFileSync(p, 'utf8'))) files.push(p); } };
  walk(SRC);
  let count = 0;
  const bad = [];
  for (const [f, list] of Object.entries(workletsOf(files.map((x) => path.relative(path.resolve(SRC, '..'), x))))) for (const code of list) {
    count++;
    const names = closureNames(code);
    for (const d of defaults(code)) for (const n of names) if (new RegExp(`\\b${n}\\b`).test(d)) bad.push(`${f}: ${code.slice(0, 60)}`);
  }
  expect(count).toBeGreaterThan(100);
  expect(bad).toEqual([]);
}, 60000);

/** The three finger handlers of Office3DView, compiled and run as on the UI thread. */
const fingers = (over = {}) => {
  const js = [];
  const sv = (value) => ({ value });
  const c = {
    ...consts, walking: sv(1), stickId: sv(-1), bx: sv(0), by: sv(0), t0: sv(0), far: sv(0), kx: sv(0), ky: sv(0), shown: sv(0), hot: sv(0), w: sv(390), h: sv(844),
    padV: sv({ left: 8, bottom: 40, top: 0 }), withTiming: (v) => v,
    runOnJS: (name) => (...a) => js.push([name, ...a]),
    inStickZone: touch('inStickZone'), stickBase: touch('stickBase'), stickVector: touch('stickVector'),
    ...Object.fromEntries(['steer', 'stickDown', 'lookDown', 'lookMove', 'lookUp', 'lookCancel', 'tapAt', 'failUI'].map((n) => [n, n])),
    ...over,
  };
  const all = workletSources(VIEW);
  const pick = (marks) => all.find((s) => marks.every((m) => s.includes(m)));
  c.letGo = onUIThread(pick(['stickId.value=-1', 'duration:90']), c);
  return {
    c, js,
    down: onUIThread(pick(['inStickZone(', 'lookDown']), c),
    move: onUIThread(pick(['stickVector(', 'lookMove']), c),
    up: onUIThread(pick(['tapAt', 'lookUp']), c),
    cancel: onUIThread(pick(['lookCancel', 'letGo()']), c),
  };
};
const touchAt = (id, x, y) => ({ changedTouches: [{ id, x, y }] });

describe('the finger handlers, on a UI thread', () => {
  const setup = fingers;
  const at = touchAt;

  test('thumb down, push, run, second finger looks, let go', () => {
    const { js, down, move, up } = setup();
    down(at(1, 90, 700));
    move(at(1, 90, 660));
    move(at(1, 90, 600));
    down(at(2, 300, 300));
    move(at(2, 320, 300));
    up(at(2, 320, 300));
    up(at(1, 90, 600));
    expect(js.map((x) => x[0])).toEqual(['stickDown', 'steer', 'steer', 'lookDown', 'lookMove', 'lookUp', 'steer']);
    expect(js[1][2]).toBeLessThan(0); // forward
    expect(js[2][3]).toBe(true); // running
    expect(js.at(-1).slice(1)).toEqual([0, 0, false]);
  });

  test('a fault in any handler is reported, never thrown at the native side', () => {
    const boom = () => { throw new Error('boom'); };
    const s = setup({ inStickZone: boom, stickVector: boom });
    expect(() => s.down(at(1, 90, 700))).not.toThrow();
    s.c.stickId.value = 1;
    expect(() => s.move(at(1, 90, 660))).not.toThrow();
    expect(() => s.up({})).not.toThrow();
    const t = setup({ runOnJS: (n) => (...a) => { if (n === 'lookCancel') boom(); t.js.push([n, ...a]); } });
    expect(() => t.cancel()).not.toThrow();
    expect(s.js.concat(t.js).map((x) => x[0])).toEqual(['failUI', 'failUI', 'failUI', 'failUI']);
  });
});

test('an error inside a frame stops the scene and is reported once, not thrown', () => {
  const { scene, errors, build } = openOffice();
  build(O.builtInLayout());
  scene.setActive(true);
  frame(16);
  scene.startWalk();
  scene.rig.update = () => { throw new Error('bad frame'); };
  expect(() => { frame(40); frame(60); frame(80); }).not.toThrow();
  expect(errors.map((e) => e.message)).toEqual(['bad frame']);
  scene.setActive(true); // coming back to the tab must not restart a broken scene
  expect(() => frame(100)).not.toThrow();
  expect(errors).toHaveLength(1);
  scene.dispose();
});

test('a real joystick push, start to release, moves the camera through drawn frames', () => {
  const { scene, errors, build } = openOffice();
  build(O.builtInLayout());
  scene.setActive(true);
  frame(16);
  scene.startWalk();
  // What the JS side does with each message of the finger handlers (Office3DView: steer).
  const c = fingers({ runOnJS: (name) => (...a) => { if (name === 'steer') scene.rig.move = { x: a[0], y: a[1], run: a[2] }; if (name === 'failUI') throw new Error(`worklet: ${a[0]}`); } });
  const pos = () => scene.camera.position.clone();
  let now = 16;
  const run = (n) => { for (let i = 0; i < n; i++) frame((now += 16.7)); };
  for (const push of [[0, -40], [0, 54], [-54, 0], [54, 0], [70, -70]]) {
    const a = pos();
    c.down(touchAt(1, 90, 700));
    for (let i = 1; i <= 6; i++) { c.move(touchAt(1, 90 + (push[0] * i) / 6, 700 + (push[1] * i) / 6)); run(1); }
    expect(Math.hypot(scene.rig.move.x, scene.rig.move.y)).toBeGreaterThan(0.5);
    run(12);
    const far = pos().distanceTo(a);
    c.up(touchAt(1, 90 + push[0], 700 + push[1]));
    expect(scene.rig.move).toEqual({ x: 0, y: 0, run: false });
    run(60);
    const rest = pos();
    run(5);
    expect(pos().distanceTo(rest)).toBeLessThan(0.01); // it stops
    expect(Number.isFinite(far)).toBe(true);
    if (push[1] === -40) expect(far).toBeGreaterThan(0.1);
  }
  expect(errors).toEqual([]);
  scene.dispose();
});

test('walk, resize, leave: twenty times over without an error', () => {
  const { scene, errors, build } = openOffice();
  build(O.builtInLayout());
  scene.setActive(true);
  let now = 16;
  for (let i = 0; i < 20; i++) {
    scene.startWalk();
    scene.resize(); // the hub's tabs leave: the view grows
    scene.rig.move = { x: 0.2, y: -1, run: i % 2 === 1 };
    for (let k = 0; k < 12; k++) frame((now += 16.7));
    scene.rig.lookBy(30, 4);
    scene.rig.move = { x: 0, y: 0, run: false };
    const p = scene.camera.position;
    expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
    scene.overview();
    scene.resize();
    for (let k = 0; k < 4; k++) frame((now += 16.7));
  }
  expect(errors).toEqual([]);
  scene.dispose();
});

describe('what is kept for the next crash', () => {
  const memory = () => { const m = new Map(); return { m, getItem: async (k) => m.get(k) ?? null, setItem: async (k, v) => { m.set(k, v); }, removeItem: async (k) => { m.delete(k); } }; };
  test('an app that dies on the joystick says so next time', async () => {
    const storage = memory();
    const a = createOfficeLog({ storage, now: () => 5, build: '1.0 build 9' });
    expect(await a.open()).toBe(null);
    a.step('walk');
    a.step('stick');
    const b = createOfficeLog({ storage, now: () => 9, build: '1.0 build 9' });
    expect(await b.open()).toMatchObject({ step: 'stick', at: 5, build: '1.0 build 9', error: expect.stringContaining('closed') });
    b.clear();
    expect(storage.m.has(PROBLEM_KEY)).toBe(false);
  });
  test('leaving or going to the background is not a crash; a caught error keeps its text', async () => {
    for (const s of ['left', 'background']) {
      const storage = memory();
      createOfficeLog({ storage }).step(s);
      expect(await createOfficeLog({ storage }).open()).toBe(null);
    }
    const storage = memory();
    const a = createOfficeLog({ storage, now: () => 7 });
    a.step('walking');
    a.problem(new Error('shader'));
    expect(JSON.parse(storage.m.get(STEP_KEY)).step).toBe('walking');
    expect(await createOfficeLog({ storage }).open()).toMatchObject({ step: 'walking', error: 'shader' });
  });
});
