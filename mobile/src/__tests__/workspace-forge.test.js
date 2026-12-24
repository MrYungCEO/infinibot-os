import {
  applyForgeUpdate,
  assetFixJs,
  buildProgress,
  coverOf,
  firstReplay,
  galleryProjects,
  groupForgeProjects,
  lineTone,
  normalizeForgeRuns,
  parseMode,
  phaseLabel,
  projectOfRun,
  readableLines,
  replayUrl,
  runAppPath,
  scoreRows,
  searchForgeProjects,
  shotOf,
  shotRounds,
  sitePath,
  splitLine,
  startBlocker,
} from '../screens/workspace/forge-model';
import { boxesFor, changedLabels, chartModel, overlayGaps, overlayItems, scoreFacts } from '../screens/workspace/forge-overlay';

const run = (id, title, extra = {}) => ({ id, title, type: 'website', phase: 'done', round: 1, best: { round: 0, overall: 67.2 }, live: false, hasBuild: true, source: 'ui-forge', ...extra });
const RUNS = [
  run('202612190717-meridian-desk', 'Meridian Futures Trading Desk', { type: 'dashboard' }),
  run('202612190631-atelier-nord-v7', 'Atelier Nord – 3D Architecture Visualization Studio'),
  run('202612190602-atelier-nord-v6', 'Atelier Nord', { phase: 'slots' }),
  run('202612190601-atelier-nord-v6', 'atelier-nord-v6', { phase: 'plan', hasBuild: false }),
  run('202612190513-meridian-desk', 'Meridian Futures Trading Desk', { phase: 'slots' }),
  run('202612181935-atelier-nord', 'Atelier Nord'),
  run('202612181538-raw-halcyon-raw', '202612181538-raw-halcyon-raw'),
  run('ext-1', 'Imported app', { source: 'workspace' }),
];

describe('projects', () => {
  const live = normalizeForgeRuns({ available: true, root: '/f', runs: RUNS });
  test('a current gateway gets its projects grouped here, without timelines', () => {
    expect(live.updated).toBe(false);
    expect(live.projects.map((p) => p.title)).toEqual(['Meridian Futures Trading Desk', 'Atelier Nord', 'Raw Halcyon Raw']);
    expect(live.projects[1]).toMatchObject({ coverRunId: '202612190631-atelier-nord-v7', versions: [
      { label: 'v7' }, { label: 'v6 (2)' }, { label: 'v6' }, { label: 'v1' },
    ] });
    expect(live.projects[0].versions.map((v) => v.label)).toEqual(['v2', 'v1']);
  });
  test('an updated gateway decides the grouping itself', () => {
    const res = normalizeForgeRuns({ available: true, runs: RUNS, projects: [], job: { state: 'running' } });
    expect(res).toMatchObject({ updated: true, projects: [], job: { state: 'running' } });
  });
  test('a missing install or a broken answer is not available', () => {
    expect(normalizeForgeRuns(null)).toMatchObject({ available: false, runs: [], projects: [] });
    expect(normalizeForgeRuns({ available: false, error: 'x', runs: [] }).error).toBe('x');
  });
  test('a live build comes first and is what opens', () => {
    const [first] = groupForgeProjects([...RUNS.slice(0, 2), run('202612181000-old', 'Old', { live: true, phase: 'slots' })]);
    expect(first).toMatchObject({ title: 'Old', live: true, coverRunId: '202612181000-old' });
  });
  test('search covers titles, versions and kinds', () => {
    const titles = (q) => searchForgeProjects(live.projects, RUNS, q).map((p) => p.title);
    expect(titles(' ')).toHaveLength(3);
    expect(titles('ATELIER')).toEqual(['Atelier Nord']);
    expect(titles('nord-v6')).toEqual(['Atelier Nord']);
    expect(titles('dashboard')).toEqual(['Meridian Futures Trading Desk']);
    expect(titles('zzz')).toEqual([]);
  });
  test('finds the project of a run', () => {
    expect(projectOfRun(live.projects, '202612190601-atelier-nord-v6').title).toBe('Atelier Nord');
    expect(projectOfRun(live.projects, 'nope')).toBeNull();
  });
});

test('labels: a dead unfinished run stopped, a live one is building', () => {
  expect(phaseLabel(RUNS[2])).toBe('Stopped');
  expect(phaseLabel({ ...RUNS[2], live: true })).toBe('Building');
  expect(phaseLabel({ phase: 'round', round: 2, live: true })).toBe('Round 2');
  expect(phaseLabel(RUNS[0])).toBe('Done');
});

test('site and app paths', () => {
  expect(sitePath(RUNS[0])).toBe('/api/workspace/forge/202612190717-meridian-desk/file/app/dist/index.html');
  expect(sitePath({ ...RUNS[0], siteUrl: '/s/' }, 12.4)).toBe('/s/?v=12');
  expect(sitePath({ ...RUNS[0], hasBuild: false })).toBeNull();
  expect(runAppPath('/home/x/ui-forge/', 'r1')).toBe('/home/x/ui-forge/runs/r1/app');
  expect(runAppPath(null, 'r1')).toBeNull();
});

const SNAP = {
  id: 'r', phase: 'slots', best: { round: 0, overall: 70 },
  pages: [{ id: 'home', sections: [{ id: 'nav', stem: 'home__nav' }, { id: 'hero', stem: 'home__hero', component: 'HeroGallery' }] }],
  slotStatus: { home__nav: 'ok' },
  rounds: [
    { round: 0, overall: 70, areas: { depth: 45, bad: null }, independent: { overall: 65, areas: null }, decision: 'keep-best', shots: { home: { 1440: { viewport: '/0w' }, 390: { viewport: '/0p', full: '/0pf' } } }, pages: [{ summary: 'Good' }] },
    { round: 1, overall: 60, areas: null, independent: null, decision: 'rollback', shots: { home: { 1440: { viewport: '/1w' } } } },
  ],
  lines: [{ text: 'a' }, { text: 'b' }, { text: 'c' }],
};

describe('snapshot', () => {
  test('screenshots: newest round with that width; the cover is the best round', () => {
    expect(shotOf(SNAP)).toEqual({ url: '/1w', round: 1 });
    expect(shotOf(SNAP, { width: '390', full: true })).toEqual({ url: '/0pf', round: 0 });
    expect(shotOf(null)).toBeNull();
    expect(coverOf(SNAP)).toBe('/0w');
    expect(coverOf({ ...SNAP, best: null })).toBe('/1w');
    expect(coverOf({ rounds: [], pages: [] })).toBeNull();
  });
  test('scores, newest round first', () => {
    const rows = scoreRows(SNAP);
    expect(rows.map((r) => [r.round, r.best, r.local, r.independent])).toEqual([[1, false, 60, null], [0, true, 70, 65]]);
    expect(rows[1].areas).toEqual([['depth', 45]]);
  });
  test('progress while sections are being written', () => {
    expect(buildProgress(SNAP)).toEqual({ done: 1, total: 2, next: 'HeroGallery', lastStem: 'home__nav' });
    expect(buildProgress({ ...SNAP, phase: 'done' })).toBeNull();
  });
  test('updates replace the tail of the log, and a gap asks for a refetch', () => {
    const next = applyForgeUpdate(SNAP, { runId: 'r', base: 2, lines: [{ text: 'd' }], head: { phase: 'done' } });
    expect(next.lines.map((l) => l.text)).toEqual(['a', 'b', 'd']);
    expect(next.phase).toBe('done');
    expect(applyForgeUpdate(SNAP, { runId: 'r', base: 9, lines: [], head: {} })).toBeNull();
    expect(applyForgeUpdate(SNAP, { runId: 'other', base: 0, lines: [], head: {} })).toBe(SNAP);
  });
  test('log lines show the role once', () => {
    expect(splitLine({ role: 'coder', text: 'Coder: writing navbar' })).toEqual({ role: 'Coder', text: 'Writing navbar' });
    expect(splitLine({ role: 'system', text: 'Phase: slots' })).toEqual({ role: 'System', text: 'Phase: slots' });
    expect(lineTone({ kind: 'rollback' })).toBe('danger');
  });
});

test('replay videos come from the status call, else the run list', () => {
  const r = { replays: { '16x9': { url: '/w' }, '9x16': null } };
  expect(replayUrl(r, null, '16x9', 'elements')).toBe('/w');
  expect(replayUrl(r, null, '9x16', 'elements')).toBeNull();
  expect(replayUrl(r, { '9x16.sections': '/v' }, '9x16', 'sections')).toBe('/v');
  expect(firstReplay(r, null)).toEqual({ shape: '16x9', level: 'elements' });
  expect(firstReplay({}, { '9x16.sections': '/v' })).toEqual({ shape: '9x16', level: 'sections' });
  expect(firstReplay({}, null)).toEqual({ shape: '16x9', level: 'elements' });
});

test('starting a build: one at a time, needs the update and a brief', () => {
  const ok = { updated: true, projects: [], job: null, brief: 'A site for a bakery', starting: false };
  expect(startBlocker(ok)).toBeNull();
  expect(startBlocker({ ...ok, updated: false })).toBe('update');
  expect(startBlocker({ ...ok, projects: [{ live: true }] })).toBe('busy');
  expect(startBlocker({ ...ok, job: { state: 'preparing' } })).toBe('starting');
  expect(startBlocker({ ...ok, brief: 'short' })).toBe('brief');
});

test('mode values', () => {
  expect(parseMode('forge')).toBe('forge');
  expect(parseMode('x')).toBeNull();
});

test('picture links are fixed in the page only for gateways that do not do it', () => {
  expect(assetFixJs({ id: 'r1', siteUrl: '/x/' })).toBeNull();
  const js = assetFixJs({ id: 'r1' });
  expect(() => new Function(js)).not.toThrow();
  const R = eval(/R=(\/.*?\/g);/.exec(js)[1]);
  const fix = (v) => v.replace(R, (m, a) => `${a}/B/kit/`);
  expect(fix('/kit/a.webp')).toBe('/B/kit/a.webp');
  expect(fix('url("/kit/a.webp")')).toBe('url("/B/kit/a.webp")');
  expect(fix('/kit/a.webp 1x, /kit/b.webp 2x')).toBe('/B/kit/a.webp 1x, /B/kit/b.webp 2x');
  expect(fix('/B/kit/a.webp')).toBe('/B/kit/a.webp');
});

test('raw bookkeeping lines are left out of the log', () => {
  const lines = [{ kind: 'info', text: 'shots — round 0 · dir /tmp/x · shots [{"page"' }, { kind: 'ok', text: 'Coder: writing navbar' }, { kind: 'info', text: 'Repair: nothing left to fix' }];
  expect(readableLines(lines)).toHaveLength(2);
  expect(readableLines(undefined)).toEqual([]);
});

test('gallery: kinds with counts, app timelines on their own, best score first', () => {
  const data = normalizeForgeRuns({ available: true, runs: [
    run('202612190001-a', 'Alpha', { best: { round: 0, overall: 50 } }),
    run('202612180001-b', 'Beta', { type: 'dashboard', live: true, best: { round: 0, overall: 80 } }),
    run('ext-shop', 'Shop', { source: 'workspace' }),
  ] });
  const names = (o) => galleryProjects(data, o).list.map((p) => p.title);
  expect(galleryProjects(data).counts).toEqual({ all: 2, live: 1, website: 1, dashboard: 1, timeline: 1 });
  expect(names({ kind: 'timeline' })).toEqual(['Shop']);
  expect(names({ sort: 'best' })).toEqual(['Beta', 'Alpha']);
  expect(names({ query: 'alp' })).toEqual(['Alpha']);
});

describe('boxes and chart', () => {
  const el = (n, b, t = 'heading', l = 2) => ({ n, b, t, l });
  const set = (w) => ({ slots: { home__hero: [0, 0, 390, 400, 0], home__foot: [0, 1200, 390, 200, 0] }, elements: { home__hero: [el('Title', [20, 40, w, 40]), el('Text', [20, 100, 200, 30], 'text'), el('Card', [10, 20, 300, 200], 'card', 1)] }, docH: 1400 });
  const snap = { ...SNAP, areas: ['depth'], boxes: { rounds: { 0: { home: { 390: set(200) } }, 1: { home: { 390: set(260) } } } } };
  test('boxes fall back to the nearest earlier round', () => {
    expect(boxesFor(snap, 5, 'home', '390').round).toBe(1);
    expect(boxesFor(snap, 0, 'home', '1440')).toBeNull();
    expect(boxesFor({}, 0, 'home', '390')).toBeNull();
  });
  test('each level adds detail; what is below the first screen is left out', () => {
    const at = (mode, full) => overlayItems(set(200), mode, { w: 390, h: 844, full }, null).length;
    expect([at('off'), at('sections'), at('components'), at('elements')]).toEqual([0, 1, 2, 4]);
    expect(at('sections', true)).toBe(2);
  });
  test('a resized element is marked, and gaps are measured', () => {
    expect([...changedLabels(set(260), set(200)).values()]).toEqual(['Title 200×40 → 260×40']);
    expect(overlayGaps(overlayItems(set(200), 'elements', { w: 390, h: 844 }, null)).map((g) => g.px)).toEqual([20]);
  });
  test('score facts and chart', () => {
    expect(scoreFacts(snap)).toMatchObject({ latest: 60, delta: -10, independent: 65, weakest: null });
    expect(scoreFacts({ rounds: [] })).toBeNull();
    const c = chartModel(snap, { width: 300, height: 160 });
    expect(c.rounds.map((r) => [r.round, r.best, r.rollback])).toEqual([[0, true, false], [1, false, true]]);
    expect(c.overall).toMatch(/^M28\.0,[\d.]+L288\.0,/);
    expect(chartModel(snap, { width: 300, height: 160, hidden: new Set(['depth']) }).lines).toEqual([]);
    expect(chartModel({ rounds: [] }, { width: 1, height: 1 })).toBeNull();
  });
  test('rounds with a screenshot at a width', () => {
    expect(shotRounds(snap, 'home', '390').map((r) => r.round)).toEqual([0]);
  });
});
