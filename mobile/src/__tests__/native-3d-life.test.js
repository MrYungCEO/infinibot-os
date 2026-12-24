/** The office in use, a lost GL context, and the other 3D views, on a phone's GL context. */
import { AGENTS, O, SIZE, esBundle, frame, gl, openOffice, run, usePhone } from './fixtures/phone-3d';
import { glSurfaceFor, probeHalfFloat } from '../kg/kg-gl-surface';

usePhone();

test('light, quality, reviews, walking, following, picking, rotating and closing', () => {
  const { scene, errors, build } = openOffice({ reducedMotion: true });
  build(O.builtInLayout());
  scene.setAgents(AGENTS);
  for (const mode of ['day', 'sunset']) {
    scene.setLighting(mode);
    for (let i = 0; scene.job && i < 5000; i++) scene.runJob();
    run(scene, 2);
  }
  for (const q of ['battery', 'high', 'auto']) { scene.setQuality(q); run(scene, 2); }
  scene.setReviewRows([null, 'VERIFIED', 'UNVERIFIED', 'FAILED', 'DONE'].map((verdict, i) => ({ key: `r${i}`, label: `Run ${i}`, stage: verdict ? 'verdict' : 'audit', verdict, since: 0 })));
  scene.setJourneys(['to-audit', 'audit', 'verdict', 'to-spawner', 'leave'].map((stage, i) => ({ id: AGENTS[i].id, stage, spawnerId: AGENTS[9].id, verdict: 'VERIFIED' })));
  const at = { label: 'x', text: 'Ship it', at: 0 };
  scene.playBeat({ id: 1, kind: 'assign', from: AGENTS[0].id, to: AGENTS[1].id, ...at });
  scene.playBeat({ id: 2, kind: 'verdict', key: AGENTS[0].id, verdict: 'VERIFIED', ...at });
  scene.playBeat({ id: 3, kind: 'burst', key: AGENTS[1].id, success: true, at: 0 });
  run(scene, 20);
  for (const r of scene.layout.rooms) { scene.focusRoom(r.id); run(scene, 1); }
  scene.followAgent(AGENTS[0].id); run(scene, 4);
  scene.select(AGENTS[0].id); run(scene, 2);
  scene.startWalk(); run(scene, 4);
  for (const s of scene.baked.screens) scene.approachScreen(s.id);
  for (let x = 20; x < 390; x += 60) for (let y = 40; y < 844; y += 90) scene.pick(x, y);
  scene.overview(); scene.setInsets(50, 100); scene.resize(); run(scene, 3);
  scene.snapshot();
  scene.dispose();
  scene.dispose();
  expect(errors).toEqual([]);
});

test('a context lost and made again opens a second office', () => {
  const layout = O.finishLayout(O.applyPreset(O.PRESET_IDS[0], { agents: [] }));
  const first = openOffice();
  first.build(layout);
  first.scene.dispose();
  const second = openOffice();
  second.build(layout);
  run(second.scene);
  expect(second.errors).toEqual([]);
  second.scene.dispose();
});

test('the 3D agent mesh and the knowledge graph open and draw on the same context', () => {
  const Mesh = esBundle('../../lib/mesh/generated/mesh3d.js');
  const KG = esBundle('../../kg/generated/kg-stage.js');
  const open = (context) => {
    const half = probeHalfFloat(context);
    return glSurfaceFor(context, { size: () => SIZE, halfFloat: half, bloom: true, bloomDivisor: 2, pause: KG.manualPause(true), writeLabels: () => {}, obstacles: () => [] });
  };
  const [a, b] = [gl.createContext(), gl.createContext()];
  const mesh = new Mesh.MeshWorldScene({ surface: open(a), mobile: true, reducedMotion: false, quality: 'auto', labels: false, reflections: true }, {});
  mesh.setLayout(new Mesh.MeshWorldModel().layout());
  mesh.setActive(true);
  const node = (id, x) => ({ id, label: id, color: '#d4af37', r: 6, x, y: 0, z: 0 });
  const stage = new KG.KnowledgeGraph3DStage(null, { emphasisFor: () => 1, labelFor: () => null, liveFor: () => 0, onHover() {}, onOpen() {}, onUserMoved() {}, onContextLost() {} }, { reducedMotion: false, mobile: true, surface: open(b) });
  stage.setGraph([node('one', 0), node('two', 40)], [{ s: 0, t: 1, style: { color: '#8ab4f8', width: 1, opacity: 1 } }], { x: 0, y: 0, z: 0 }, []);
  for (let i = 1; i < 6; i++) frame(i * 40);
  for (const c of [a, b]) {
    expect(c.calls.endFrameEXP).toBeGreaterThan(0);
    expect((c.calls.drawElements || 0) + (c.calls.drawArrays || 0) + (c.calls.drawElementsInstanced || 0) + (c.calls.drawArraysInstanced || 0)).toBeGreaterThan(0);
  }
  mesh.dispose();
  stage.dispose();
});
