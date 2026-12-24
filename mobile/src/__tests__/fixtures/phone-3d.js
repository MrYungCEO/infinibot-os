/** Opens the app's 3D views on fixtures/expo-gl-native.js, wired as the screens wire them. */
import { createRequire } from 'module';
import path from 'path';
import { installExpoGL } from './expo-gl-native';
import { glSurfaceFor } from '../../kg/kg-gl-surface';
import * as Office from '../../lib/office3d/generated/office3d';

export const O = Office;
export const SIZE = { w: 390, h: 844 };
export let gl;
let frames = [];

/** Phone globals for the whole file; frames run only when a test asks (`frame()`). */
export function usePhone() {
  const saved = {};
  beforeAll(() => {
    gl = installExpoGL();
    for (const k of ['requestAnimationFrame', 'cancelAnimationFrame']) saved[k] = globalThis[k];
    globalThis.requestAnimationFrame = (fn) => frames.push(fn);
    globalThis.cancelAnimationFrame = (id) => { frames[id - 1] = null; };
    O.registerOffice();
  });
  afterAll(() => { Object.assign(globalThis, saved); gl.restore(); });
}
export function frame(now) {
  const due = frames;
  frames = [];
  for (const fn of due) fn?.(now);
}

/** These two import three's ES-module effects, which jest cannot require: bundle them first (as Metro does). */
export function esBundle(file) {
  const esbuild = createRequire(path.resolve(__dirname, '../../../../ui/package.json'))('esbuild');
  const { outputFiles } = esbuild.buildSync({ entryPoints: [path.resolve(__dirname, file)], bundle: true, format: 'cjs', write: false, logLevel: 'silent', nodePaths: [path.resolve(__dirname, '../../../node_modules')] });
  const module = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', outputFiles[0].text)(module, module.exports);
  return module.exports;
}

/** Same wiring as Office3DView.onContextCreate. */
export function openOffice(opts = {}) {
  const errors = [];
  const log = [];
  const context = gl.createContext();
  const surface = glSurfaceFor(context, { size: () => SIZE });
  const scene = new O.NativeOfficeScene(
    { gl: context, canvas: surface.canvas, size: () => SIZE, dpr: 3, present: surface.present },
    { onError: (e) => errors.push(e), onReady: () => log.push('ready'), onMode: (m) => log.push(m) },
    { quality: 'auto', lighting: 'night', reducedMotion: false, ...opts },
  );
  const build = (layout) => {
    scene.setLayout(layout);
    for (let i = 0; scene.job && i < 5000; i++) scene.runJob();
    if (errors.length) throw errors[0];
  };
  return { scene, context, errors, log, build };
}
export const run = (scene, frames = 3) => { for (let i = 0; i < frames; i++) scene.tick(1 / 30); };

export const AGENTS = ['suit', 'hoodie', 'casual', 'lab', 'streetwear', 'robe'].flatMap((outfit, i) =>
  ['none', 'glasses', 'headset', 'cap', 'chain', 'watch'].map((accessory, j) => ({
    id: `a${i}${j}`, agentId: `a${i}${j}`, name: `Agent ${i}${j}`, sessionKey: `agent:a${i}${j}:main`,
    status: ['working', 'thinking', 'idle', 'waiting', 'error'][(i + j) % 5], task: 'Checking the release', tool: 'Bash: pnpm test',
    skin: { agentId: `a${i}${j}`, bodyColor: '#c9a227', outfit, hair: '#2b1a10', accessory },
  })));
export const models = () => Object.keys(O.SOURCES).flatMap((source) => {
  const base = { source, title: O.SOURCES[source].title, kpis: [], rows: [], sources: [], updatedAt: 0 };
  return [
    { ...base, state: 'loading' },
    { ...base, state: 'not-connected', message: 'Connect this source' },
    { ...base, state: 'error', message: 'The gateway did not answer' },
    {
      ...base, state: 'live', subtitle: 'Today', kpis: [{ label: 'Runs', value: '1,204', sub: '+4%', tone: 'good' }, { label: 'Café — ½ “ok”', value: '€9' }],
      rows: [{ label: 'Release', meta: '2 min', value: 'Done', tone: 'good', progress: 0.4 }], rowsTitle: 'Latest',
      series: { label: 'Week', values: [1, 4, 2, 0], kind: 'line' }, segments: [{ label: 'Open', value: 3, tone: 'warn' }, { label: 'Done', value: 0 }],
    },
    { ...base, state: 'live', series: { label: 'Bars', values: [3, 1], kind: 'bars', labels: ['Mon', 'Tue'] } },
  ];
});
