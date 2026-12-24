/**
 * The 3D views on a phone's GL context (fixtures/expo-gl-native.js): what the
 * web export cannot show. The Office tab failed on iPhone with "WebGL 1 is not
 * supported since r163" while every browser test passed.
 */
import { UNIMPLEMENTED, UNREADABLE } from './fixtures/expo-gl-native';
import { AGENTS, O, SIZE, gl, models, openOffice, run, usePhone } from './fixtures/phone-3d';
import { glSurfaceFor } from '../kg/kg-gl-surface';

usePhone();

test('the stand-in is a phone: no document, WebGL2 extends WebGL1, expo-gl gaps throw', () => {
  expect(typeof document).toBe('undefined');
  expect(globalThis.window).toBe(globalThis);
  const c = gl.createContext();
  expect(Object.getPrototypeOf(WebGL2RenderingContext)).toBe(WebGLRenderingContext);
  expect(WebGLRenderingContext.prototype.isPrototypeOf(c)).toBe(true);
  expect([...UNIMPLEMENTED]).toEqual(expect.arrayContaining(['getBufferSubData', 'renderbufferStorageMultisample']));
  expect(UNREADABLE.has('TEXTURE_BINDING_2D')).toBe(true);
  expect(() => c.renderbufferStorageMultisample()).toThrow(/isn't implemented/);
  expect(() => c.getParameter(c.VERTEX_ARRAY_BINDING)).toThrow(/doesn't support/);
});

test('after the surface is made a WebGL2 context is told apart from WebGL1, as in a browser', () => {
  const c = gl.createContext();
  glSurfaceFor(c, { size: () => SIZE });
  glSurfaceFor(gl.createContext(), { size: () => SIZE }); // a second view changes nothing
  expect(c instanceof WebGLRenderingContext).toBe(false);
  expect(c instanceof WebGL2RenderingContext).toBe(true);
  expect(Object.create(WebGLRenderingContext.prototype) instanceof WebGLRenderingContext).toBe(true);
  expect(Object.create(WebGLRenderingContext.prototype) instanceof WebGL2RenderingContext).toBe(false);
  expect({} instanceof WebGLRenderingContext).toBe(false);
});

test.each(['built-in', ...O.PRESET_IDS])('office "%s" opens, draws people and every wall screen', (id) => {
  const { scene, context, errors, log, build } = openOffice();
  build(id === 'built-in' ? O.builtInLayout() : O.finishLayout(O.applyPreset(id, { agents: AGENTS.slice(0, 8).map(({ id: a, name }) => ({ id: a, name })) })));
  expect(log).toContain('ready');
  scene.setAgents(AGENTS);
  // Every screen source, whatever the preset hangs on its walls.
  const screens = scene.baked.screens;
  const kinds = Object.keys(O.SOURCES);
  screens.forEach((s, i) => { s.source = kinds[i % kinds.length]; });
  for (const m of models()) scene.setScreenModel(m);
  run(scene);
  expect(scene.stats.calls).toBeGreaterThan(5);
  expect(context.calls.endFrameEXP).toBe(3);
  expect((context.calls.drawElements || 0) + (context.calls.drawArrays || 0)).toBeGreaterThan(10);
  scene.dispose();
  expect(errors).toEqual([]);
});
