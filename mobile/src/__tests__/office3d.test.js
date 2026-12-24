/**
 * The native 3D office: touch maths, the bundle's freshness, and the engine
 * itself (bake, walking, live data) run headless.
 */
import { execFileSync } from 'child_process';
import path from 'path';
import * as O from '../lib/office3d/generated/office3d';
import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { RUN_AT, STICK_RADIUS, TAP_SLOP, createLookRouter, inStickZone, stickBase, stickVector } from '../lib/office3d/touch';
import { clampTo, headingDeg, mapFrame, nearestTurn } from '../lib/office3d/map-model';
import { barsOf, docsFor, elapsed, fullName, ownerOf, sortPeople } from '../lib/office3d/office-card';
import { OfficeFeed } from '../lib/office3d/office-feed';

O.registerOffice();
const bake = (layout, mode = 'night') => {
  const job = O.bakeOffice(layout, mode);
  let last = 0;
  for (;;) {
    const r = job.next();
    if (r.done) return r.value;
    expect(r.value).toBeGreaterThanOrEqual(last);
    last = r.value;
  }
};

test('office3d.js is up to date with ui/src', () => {
  const script = path.resolve(__dirname, '../../../ui/scripts/build-office3d-native.mjs');
  let code = 0;
  let out = '';
  try { execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8', stdio: 'pipe' }); } catch (e) { code = e.status ?? 1; out = `${e.stdout}${e.stderr}`; }
  expect({ code, out }).toEqual({ code: 0, out: '' });
});

describe('joystick', () => {
  test('dead zone, smooth start, full travel, run only past the rim', () => {
    expect(stickVector(3, 2)).toMatchObject({ x: 0, y: 0, run: false });
    const small = stickVector(0, -STICK_RADIUS * 0.2);
    expect(small.y).toBeLessThan(0);
    expect(small.y).toBeGreaterThan(-0.1);
    const full = stickVector(STICK_RADIUS, 0);
    expect(full.x).toBeCloseTo(1);
    expect(full.run).toBe(false);
    const over = stickVector(STICK_RADIUS * (2.1 - RUN_AT), 0);
    expect(over.run).toBe(true);
    expect(Math.hypot(over.kx, over.ky)).toBeCloseTo(STICK_RADIUS);
  });
  test('zone is the lower left in both orientations and the base stays on screen', () => {
    expect(inStickZone(80, 700, 390, 844)).toBe(true);
    expect(inStickZone(80, 200, 390, 844)).toBe(false);
    expect(inStickZone(300, 700, 390, 844)).toBe(false);
    expect(inStickZone(120, 260, 844, 390)).toBe(true);
    expect(inStickZone(600, 260, 844, 390)).toBe(false);
    const b = stickBase(2, 842, 390, 844, { left: 8, bottom: 20 });
    expect(b.x).toBeGreaterThanOrEqual(STICK_RADIUS + 8);
    expect(b.y).toBeLessThanOrEqual(844 - 20 - STICK_RADIUS);
  });
});

describe('look router', () => {
  const make = (mode = 'orbit') => {
    const calls = [];
    let t = 0;
    const rec = (n) => (...a) => calls.push([n, ...a]);
    const r = createLookRouter({ mode: () => mode, size: () => ({ w: 390, h: 844 }), ...Object.fromEntries(['orbitBy', 'lookBy', 'zoomBy', 'panBy', 'fling', 'grab', 'tap', 'doubleTap'].map((n) => [n, rec(n)])) }, { now: () => t });
    return { r, calls, names: () => calls.map((c) => c[0]), at: (v) => { t = v; } };
  };
  test('tap, double tap, and a slow press is neither', () => {
    const { r, at, names } = make();
    r.down(1, 50, 50); at(80); r.up(1, 52, 50);
    at(200); r.down(1, 52, 52); at(260); r.up(1, 52, 52);
    at(900); r.down(1, 50, 50); at(1600); r.up(1, 50, 50);
    expect(names().filter((n) => n !== 'grab')).toEqual(['tap', 'doubleTap']);
  });
  test('drag orbits without a jump at the start and flings on release', () => {
    const { r, at, calls } = make();
    r.down(1, 100, 100);
    for (let i = 1; i <= 8; i++) { at(i * 16); r.move(1, 100 + i * 12, 100); }
    at(130); r.up(1, 196, 100);
    const orbit = calls.filter((c) => c[0] === 'orbitBy');
    expect(Math.max(...orbit.map((c) => c[1]))).toBeLessThanOrEqual(TAP_SLOP + 2);
    expect(calls.find((c) => c[0] === 'fling')[1]).toBeGreaterThan(100);
    expect(calls.some((c) => c[0] === 'tap')).toBe(false);
  });
  test('two fingers zoom and pan; the finger left behind does not tap', () => {
    const { r, calls, names } = make();
    r.down(1, 100, 400); r.down(2, 200, 400);
    r.move(2, 300, 400);
    expect(calls.find((c) => c[0] === 'zoomBy')[1]).toBeCloseTo(2);
    expect(calls.find((c) => c[0] === 'panBy').slice(1)).toEqual([50, 0, 844]);
    r.up(2, 300, 400); r.up(1, 100, 400);
    expect(names()).not.toContain('tap');
  });
  test('walking: one finger looks, never orbits', () => {
    const { r, names } = make('walk');
    r.down(7, 600, 100); r.move(7, 620, 100); r.move(7, 640, 110);
    expect(names()).toContain('lookBy');
    expect(names()).not.toContain('orbitBy');
  });
});

describe('engine', () => {
  const layout = O.builtInLayout();
  const baked = bake(layout);
  test('a whole office is few meshes with every room and wall screen', () => {
    expect(baked.office.rooms.size).toBe(layout.rooms.length);
    expect(baked.screens.length).toBeGreaterThan(8);
    let meshes = 0;
    baked.group.traverse((o) => { if (o.isMesh) meshes++; });
    expect(meshes).toBeLessThan(45);
    expect(baked.stats.vertices).toBeLessThan(300_000);
  });
  test.each(O.PRESET_IDS.slice(0, 2))('preset %s bakes', (id) => {
    expect(bake(O.finishLayout(O.applyPreset(id, { agents: [{ id: 'main', name: 'Main' }] }))).stats.vertices).toBeGreaterThan(50_000);
  });

  const rigIn = (roomId) => {
    const cam = new PerspectiveCamera(60, 1, 0.1, 200);
    const rig = new O.TouchRig(cam);
    rig.nav = baked.office.nav;
    const c = baked.office.rooms.get(roomId).center;
    const f = rig.nav.nearestFree(c.x, c.z, 6);
    rig.walk(f[0], f[1], 0);
    return { rig, cam };
  };
  test('the joystick walks, collides with walls and never ends up inside one', () => {
    const { rig, cam } = rigIn(layout.rooms[0].id);
    const from = cam.position.clone();
    let moved = 0;
    for (let turn = 0; turn < 12; turn++) {
      rig.yaw = (turn * Math.PI) / 6;
      rig.move = { x: 0, y: -1, run: turn % 2 === 0 };
      for (let i = 0; i < 150; i++) {
        rig.update(1 / 60);
        expect(rig.blocked(cam.position.x, cam.position.z)).toBe(false);
      }
      moved = Math.max(moved, cam.position.distanceTo(from));
    }
    expect(moved).toBeGreaterThan(2);
  });
  test('tap-to-walk goes room to room through doors, from any room to any other', () => {
    const inside = layout.rooms.filter((r) => !baked.office.rooms.get(r.id).openAir);
    const { rig, cam } = rigIn(inside[0].id);
    for (const r of inside) {
      const c = baked.office.rooms.get(r.id).center;
      const f = rig.nav.nearestFree(c.x, c.z, 6);
      let done = false;
      rig.onArrive = () => { done = true; };
      expect([r.name, rig.walkTo(f[0], f[1], null)]).toEqual([r.name, true]);
      for (let i = 0; i < 60 * 60 && !done; i++) rig.update(1 / 60);
      expect(Math.hypot(cam.position.x - f[0], cam.position.z - f[1])).toBeLessThan(0.6);
    }
  });
  test('turning the phone keeps the orbit target', () => {
    const cam = new PerspectiveCamera(46, 0.46, 0.1, 400);
    const rig = new O.TouchRig(cam);
    rig.target.copy(new Vector3(4, 0, 2));
    rig.zoomBy(2);
    rig.update(0.016);
    cam.aspect = 2.1;
    rig.touch();
    rig.update(0.016);
    expect(rig.target.x).toBe(4);
    expect(rig.dist).toBe(15);
  });
});

describe('live data', () => {
  class World {
    constructor() { this.agents = new Map(); this.tools = new Map(); this.lastEffectId = 0; }
    apply() {}
    loadSnapshot({ agents, tools }) { this.agents = new Map(agents.map((a) => [a.sessionKey, { ...a, agentId: 'main', label: a.label || a.name, status: 'working' }])); this.tools = tools; }
    effectsSince() { return []; }
  }
  test('reads only, shows pinned and running agents, and lets go of everything on stop', async () => {
    const calls = [];
    const subs = new Map();
    const answers = {
      'agents.list': { defaultId: 'main', agents: [{ id: 'main', name: 'Main' }, { id: 'qa', name: 'QA' }, { id: 'idle-one', name: 'Idle' }] },
      'agentContacts.list': { contacts: [{ agentId: 'qa' }] },
      'sessions.list': { sessions: [{ key: 'agent:main:main', kind: 'main', active: true }] },
    };
    const gw = {
      status: 'connected',
      sendReq: (m) => { calls.push(m); return answers[m] ? Promise.resolve(answers[m]) : Promise.reject(new Error('no')); },
      subscribeEvent: (ev, fn) => { subs.set(fn, ev); return () => subs.delete(fn); },
    };
    const feed = new OfficeFeed({ office: O, World, gateway: () => gw });
    feed.start();
    const listening = subs.size;
    await new Promise((r) => setTimeout(r, 30));
    const ids = feed.live.list.map((a) => a.id);
    feed.stop(); // before any expect: its timers would keep jest alive
    expect(ids).toContain('main');
    expect(ids).toContain('qa');
    expect(ids).not.toContain('idle-one');
    expect(listening).toBeGreaterThan(10);
    expect(subs.size).toBe(0);
    expect(calls.every((m) => /(list|get|status|tree)$/.test(m))).toBe(true);
  });
});

test('the overview fits the whole office between the overlays, in both orientations', () => {
  const box = new Box3(new Vector3(-20, 0, -12), new Vector3(22, 3, 18));
  for (const [w, h] of [[390, 700], [844, 390], [768, 1024]]) {
    const cam = new PerspectiveCamera(w < h ? 46 : 38, w / h, 0.1, 600);
    const rig = new O.TouchRig(cam);
    const insets = { top: 52 / h, bottom: 120 / h };
    rig.frame(box, insets, true);
    rig.update(0.016);
    expect(rig.framed).toBe(true);
    let reach = 0;
    for (let i = 0; i < 8; i++) {
      const p = new Vector3(i & 1 ? 22 : -20, i & 2 ? 3 : 0, i & 4 ? 18 : -12).project(cam);
      expect(Math.abs(p.x)).toBeLessThanOrEqual(1.001);
      expect((1 - p.y) / 2).toBeGreaterThanOrEqual(insets.top - 0.002);
      expect((1 + p.y) / 2).toBeGreaterThanOrEqual(insets.bottom - 0.002);
      reach = Math.max(reach, Math.abs(p.x), 0);
    }
    expect(reach).toBeGreaterThan(0.4);
    rig.orbitBy(5, 0);
    expect(rig.framed).toBe(false);
  }
});

test('mini-map: office and map points convert both ways; the arrow turns the short way', () => {
  const f = mapFrame([{ x: -10, z: -5, w: 10, d: 5 }, { x: 0, z: 0, w: 20, d: 15 }], 100);
  expect(f.w).toBeCloseTo(100);
  const p = f.toMap(7, 3);
  expect(f.toOffice(p.x, p.y)).toEqual({ x: expect.closeTo(7), z: expect.closeTo(3) });
  expect(clampTo(f, { x: -50, y: 999 })).toEqual({ x: 4, y: f.h - 4 });
  expect(headingDeg(Math.PI / 2)).toBeCloseTo(-90);
  expect(nearestTurn(170, -170)).toBe(190);
  expect(mapFrame([], 100)).toBeNull();
});

test('card helpers', () => {
  expect(ownerOf({ id: 'agent:coder:subagent:9', agentId: 'agent:coder:subagent:9', worker: true, run: {} })).toBe('coder');
  expect(ownerOf({ id: 'k', agentId: 'k', worker: true, run: { ownerAgentId: 'dev' } })).toBe('dev');
  expect(fullName({ worker: true, name: 'Mobile Agen…', run: { label: 'Mobile Agents  tabs' } })).toBe('Mobile Agents tabs');
  expect([elapsed(0, 30_000), elapsed(0, 42 * 60_000), elapsed(0, 125 * 60_000)]).toEqual(['just started', '42 min', '2 h 5 min']);
  expect(ownerOf({ id: 'agent:main:subagent:1', agentId: 'main' })).toBe('main');
  expect(ownerOf({ id: 'qa' })).toBe('qa');
  expect(sortPeople([{ name: 'B', pinned: true }, { name: 'C' }, { name: 'Z', phase: { phase: 'tool' } }]).map((a) => a.name)).toEqual(['Z', 'B', 'C']);
  expect(barsOf({ values: [0, 5, 10] })).toEqual([0, 0.5, 1]);
  expect(barsOf({ values: [0, 0] })).toEqual([0, 0]);
  const docs = [{ id: 1, kind: 'doc', title: 'QA plan', updatedAt: '1' }, { id: 2, kind: 'doc', title: 'x', updatedAt: '2' }, { id: 3, kind: 'folder' }, { id: 4, kind: 'doc', deletedAt: 'y' }];
  const out = docsFor(docs, (d) => O.docTiedToAgent(d, 'qa', 'QA plan'));
  expect([out.mine.map((d) => d.id), out.recent.map((d) => d.id)]).toEqual([[1], [2]]);
});

test('Battery draws its first frame, then holds 30 fps', () => {
  // `last` is 0 on a fresh or resumed scene: waiting there never ends.
  expect(O.frameDue(5, 0, 30)).toBe(true);
  let last = 0;
  let drawn = 0;
  for (let i = 1; i <= 60; i++) if (O.frameDue(i * 16.7, last, 30)) { last = i * 16.7; drawn++; }
  expect(drawn).toBe(30);
  expect(O.frameDue(16.7, 8, 60)).toBe(true);
});

test('review state: the list is read once, then only the runs that changed', async () => {
  const calls = [];
  let news = [];
  let old = false;
  const rec = (runId, verdict) => ({ runId, childSessionKey: `agent:x:${runId}`, state: 'done', review: { verdict } });
  const live = new O.OfficeLive(async (method, p) => {
    calls.push(method + (p.runId ? `:${p.runId}` : ''));
    if (method === 'verification.events') { if (old) throw new Error('unknown method'); return { events: news, cursor: 8 }; }
    if (method === 'verification.get') return { record: rec(p.runId, 'failed') };
    return { records: [rec('a', 'verified'), rec('b', 'verified')], cursor: 7 };
  });
  const poll = async () => { calls.length = 0; await live.pollVerification(); return calls.join(); };
  expect(await poll()).toBe('verification.list');
  expect(await poll()).toBe('verification.events');
  news = [{ runId: 'b' }, { runId: 'b' }];
  expect(await poll()).toBe('verification.events,verification.get:b');
  expect(live.verMap.get('agent:x:b').verdict).toBe('failed');
  // The audit wall screen shares them, newest first, without another read.
  calls.length = 0;
  const shared = await live.sourceRequest('verification.list', { limit: 40 });
  expect(shared.records.map((r) => r.runId)).toEqual(['b', 'a']);
  expect(calls).toEqual([]);
  news = Array.from({ length: 20 }, (_, i) => ({ runId: `n${i}` }));
  expect(await poll()).toBe('verification.events,verification.list');
  old = true; // a gateway without the event feed
  expect(await poll()).toBe('verification.events,verification.list');
});
