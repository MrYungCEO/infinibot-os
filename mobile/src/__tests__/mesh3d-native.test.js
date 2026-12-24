/**
 * Native 3D Agent Mesh: the committed bundle matches ui/src
 * (node ui/scripts/build-mesh3d-native.mjs --check), and the touch router maps
 * gestures onto the scene's camera / tap API.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { DOUBLE_TAP_ZOOM, TAP_MS, createMesh3DTouchRouter } from '../lib/mesh/mesh3d-gestures';

describe('mesh3d native bundle', () => {
  test('mobile/src/lib/mesh/generated/mesh3d.js is up to date with ui/src', () => {
    const script = path.resolve(__dirname, '../../../ui/scripts/build-mesh3d-native.mjs');
    let out = '';
    let code = 0;
    try {
      out = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      code = e.status ?? 1;
      out = `${e.stdout || ''}${e.stderr || ''}`;
    }
    expect({ code, out }).toEqual({ code: 0, out: '' });
  });

  test('three stays external and the only DOM use is the guarded label atlas', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../lib/mesh/generated/mesh3d.js'), 'utf8');
    expect(src).toMatch(/from "three"/);
    expect(src).not.toMatch(/three\.module|REVISION = "/);
    expect((src.match(/\bdocument\./g) || []).length).toBe(1);
    expect(src).toMatch(/opts\.labels\) != null \? _c : typeof document !== "undefined"/);
  });
});

function fakeScene() {
  const calls = [];
  const rec = (name) => (...args) => calls.push([name, ...args]);
  return { calls, orbitBy: rec('orbitBy'), tiltBy: rec('tiltBy'), zoomBy: rec('zoomBy'), panBy: rec('panBy'), tapAt: rec('tapAt') };
}

describe('mesh3d touch router', () => {
  test('a quick still touch is a tap at the lift point', () => {
    let t = 0;
    const s = fakeScene();
    const r = createMesh3DTouchRouter(s, { now: () => t });
    r.start([{ x: 100, y: 200 }]);
    t = 120;
    r.end([], { x: 102, y: 201 });
    expect(s.calls).toEqual([['tapAt', 102, 201, true]]);
  });

  test('a long press is not a tap', () => {
    let t = 0;
    const s = fakeScene();
    const r = createMesh3DTouchRouter(s, { now: () => t });
    r.start([{ x: 10, y: 10 }]);
    t = TAP_MS + 1;
    r.end([], { x: 10, y: 10 });
    expect(s.calls).toEqual([]);
  });

  test('one-finger drag orbits and tilts, and never taps', () => {
    const s = fakeScene();
    const r = createMesh3DTouchRouter(s, { now: () => 0 });
    r.start([{ x: 100, y: 100 }]);
    r.move([{ x: 130, y: 90 }]);
    r.move([{ x: 160, y: 80 }]);
    r.end([], { x: 160, y: 80 });
    const names = s.calls.map((c) => c[0]);
    expect(names).toContain('orbitBy');
    expect(names).toContain('tiltBy');
    expect(names).not.toContain('tapAt');
    // Dragging right orbits the camera the other way (world follows the finger).
    expect(s.calls.find((c) => c[0] === 'orbitBy')[1]).toBeLessThan(0);
  });

  test('pinch out zooms in immediately; two-finger drag pans', () => {
    const s = fakeScene();
    const r = createMesh3DTouchRouter(s, { now: () => 0 });
    r.start([{ x: 100, y: 100 }]);
    r.start([{ x: 100, y: 100 }, { x: 200, y: 100 }]);
    r.move([{ x: 50, y: 100 }, { x: 250, y: 100 }]);
    const zoom = s.calls.find((c) => c[0] === 'zoomBy');
    expect(zoom[1]).toBeCloseTo(0.5);
    expect(zoom[2]).toBe(0);
    r.move([{ x: 60, y: 120 }, { x: 260, y: 120 }]);
    const pan = s.calls.filter((c) => c[0] === 'panBy').pop();
    expect(pan[1]).toBeLessThan(0);
    expect(pan[2]).toBeLessThan(0);
    r.end([{ x: 60, y: 120 }], null);
    expect(r.mode).toBe('drain');
    r.end([], null);
    expect(r.mode).toBe('idle');
    expect(s.calls.map((c) => c[0])).not.toContain('tapAt');
  });

  test('a flick keeps orbiting after the finger lifts, and a new touch stops it', () => {
    let t = 0;
    const frames = [];
    const s = fakeScene();
    const motion = [];
    const r = createMesh3DTouchRouter(s, { now: () => t, raf: (f) => { frames.push(f); return frames.length; }, caf: () => {}, onMotion: (on) => motion.push(on) });
    r.start([{ x: 100, y: 100 }]);
    for (let i = 1; i <= 5; i++) { t += 16; r.move([{ x: 100 + i * 20, y: 100 }]); }
    r.end([], { x: 200, y: 100 });
    expect(r.coasting).toBe(true);
    const before = s.calls.filter((c) => c[0] === 'orbitBy').length;
    t += 16; frames.shift()();
    t += 16; frames.shift()();
    expect(s.calls.filter((c) => c[0] === 'orbitBy').length).toBe(before + 2);
    r.start([{ x: 10, y: 10 }]);
    expect(r.coasting).toBe(false);
    expect(motion[0]).toBe(true);
  });

  test('a slow release does not coast', () => {
    let t = 0;
    const s = fakeScene();
    const r = createMesh3DTouchRouter(s, { now: () => t, raf: () => 1, caf: () => {} });
    r.start([{ x: 100, y: 100 }]);
    for (let i = 1; i <= 5; i++) { t += 16; r.move([{ x: 100 + i * 3, y: 100 }]); }
    t += 300;
    r.end([], { x: 115, y: 100 });
    expect(r.coasting).toBe(false);
  });

  test('two-finger twist rotates the world; double tap zooms in instead of a second tap', () => {
    let t = 0;
    const s = fakeScene();
    const r = createMesh3DTouchRouter(s, { now: () => t, raf: () => 1, caf: () => {} });
    r.start([{ x: 100, y: 100 }, { x: 200, y: 100 }]);
    r.move([{ x: 100, y: 90 }, { x: 200, y: 110 }]); // clockwise twist, same spacing-ish
    expect(s.calls.some((c) => c[0] === 'orbitBy' && c[1] < 0)).toBe(true);
    r.end([], null);
    s.calls.length = 0;
    t = 1000;
    r.start([{ x: 50, y: 50 }]); t += 60; r.end([], { x: 50, y: 50 });
    t += 120;
    r.start([{ x: 52, y: 51 }]); t += 60; r.end([], { x: 52, y: 51 });
    expect(s.calls).toEqual([['tapAt', 50, 50, true], ['zoomBy', DOUBLE_TAP_ZOOM]]);
  });
});

describe('mesh3d label refresh', () => {
  test('anchorsSig ignores sub-pixel jitter and sees real moves / changes', () => {
    const { anchorsSig } = require('../lib/mesh/label-sig');
    const a = [{ kind: 'agent', id: 'a', name: 'DEV', x: 10, y: 20, alpha: 1, state: 'working' }];
    expect(anchorsSig(a)).toBe(anchorsSig([{ ...a[0], x: 10.1, y: 20.1 }]));
    expect(anchorsSig(a)).not.toBe(anchorsSig([{ ...a[0], x: 13 }]));
    expect(anchorsSig(a)).not.toBe(anchorsSig([{ ...a[0], state: 'idle' }]));
  });
});
