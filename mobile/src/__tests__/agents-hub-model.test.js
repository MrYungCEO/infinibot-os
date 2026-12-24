/** Agents hub: tabs, links, roster rows and the constellation map. */
import { HUB_TABS, hubEntryForPath, hubEntryForScreen, hubTarget, mountedTabs } from '../lib/agents/hub-tabs';
import { buildAgentEntries, filterChoices, modelOptions, narrowRoster, readConfigSnapshot } from '../lib/agents/agent-entries';
import { MAX_SCALE, MIN_SCALE, NODE, fitCamera, layoutConstellation, rings, zoomAt } from '../lib/agents/constellation-layout';

describe('hub tabs', () => {
  test('every tab of the web Agents section is there, in order', () => {
    expect(HUB_TABS.map((t) => t.key)).toEqual(['agents', 'mesh', 'office', 'activity', 'workflows', 'autonomy', 'reviews', 'issues']);
  });

  test('light tabs stay mounted, 3D tabs go when another tab opens', () => {
    let m = mountedTabs(['agents'], 'mesh');
    expect(m).toEqual(['agents', 'mesh']);
    m = mountedTabs(m, 'issues');
    expect(m).toEqual(['agents', 'issues']);
    expect(mountedTabs(m, 'agents')).toBe(m); // same list, no re-render
    expect(mountedTabs(['agents', 'mesh'], 'office')).toEqual(['agents', 'office']); // never two GL views
  });

  test('route params', () => {
    expect(hubTarget({ tab: 'mesh' })).toEqual({ tab: 'mesh', agentId: null, agentTab: null });
    expect(hubTarget({ agentId: 'main', agentTab: 'voice' })).toEqual({ tab: 'agents', agentId: 'main', agentTab: 'voice' });
    expect(hubTarget({ agent: 'main', tab: 'settings' })).toEqual({ tab: 'agents', agentId: 'main', agentTab: 'settings' });
    expect(hubTarget({ tab: 'nope' })).toEqual({ tab: null, agentId: null, agentTab: null });
    expect(hubTarget(undefined)).toEqual({ tab: null, agentId: null, agentTab: null });
  });

  test.each([
    ['/mesh', 'mesh'], ['/mesh?view=office', 'office'], ['/activity', 'activity'], ['/workflows/', 'workflows'],
    ['/autonomy', 'autonomy'], ['/reviews', 'reviews'], ['/oversight', 'reviews'], ['/issues', 'issues'], ['/agents', 'agents'],
  ])('%s opens the %s tab', (path, tab) => {
    expect(hubEntryForPath(path)).toMatchObject({ tab: 'Agents', params: { tab } });
  });

  test('links keep their details; views the native tab lacks stay on the web', () => {
    expect(hubEntryForPath('/reviews?run=r7').params).toEqual({ tab: 'reviews', runId: 'r7' });
    expect(hubEntryForPath('/agents?agent=main&tab=settings').params).toMatchObject({ tab: 'agents', agent: 'main', agentTab: 'settings' });
    expect(hubEntryForPath('/autonomy?view=goals')).toBeNull();
    expect(hubEntryForPath('/cdo')).toBeNull();
    expect(hubEntryForScreen('VaultScreen')).toBeNull();
  });
});

describe('roster rows', () => {
  const now = 10_000_000;
  const list = [
    { id: 'main', default: true, model: { primary: 'p/m' }, tools: { allow: ['read'] }, identity: { avatar: 'me.png', description: 'd' } },
    { id: 'cli', type: 'cli', cliCommand: 'claude', archived: true, department: 'Eng' },
    null,
    { name: 'no id' },
  ];
  const rows = buildAgentEntries(list, [
    { key: 'agent:main:main', updatedAt: now - 1000 },
    { key: 'agent:main:subagent:x', updatedAt: now - 300000 },
    { key: 'agent:main:old', updatedAt: now - 300000 },
  ], now);

  test('config and sessions become one row per agent', () => {
    expect(rows.map((r) => r.id)).toEqual(['main', 'cli']);
    expect(rows[0]).toMatchObject({ model: 'p/m', isDefault: true, sessionCount: 3, activeSessionCount: 2, avatarUrl: '/avatar/main', avatarViaGateway: true, tools: ['read'] });
    expect(rows[1]).toMatchObject({ name: 'cli', type: 'cli', model: 'default', sessionCount: 0, lastSessionAt: null });
  });

  test('archived agents only show when asked for; filters combine', () => {
    const views = [{ id: 'main', state: 'working', model: 'p/m' }, { id: 'cli', state: 'idle', backend: 'claude' }];
    const by = new Map(rows.map((r) => [r.id, r]));
    const ids = (f) => narrowRoster(views, by, f).map((v) => v.id);
    expect(ids({ status: 'all' })).toEqual(['main']);
    expect(ids({ status: 'archived' })).toEqual(['cli']);
    expect(ids({ status: 'idle' })).toEqual([]);
    expect(ids({ status: 'all', brain: 'p/m' })).toEqual(['main']);
    expect(ids({ status: 'all', department: 'Eng' })).toEqual([]);
    expect(filterChoices(views, rows)).toMatchObject({ departments: ['Eng'], brains: [{ key: 'cli:claude', count: 1 }, { key: 'p/m', count: 1 }] });
  });

  test('config snapshot and model list', () => {
    expect(readConfigSnapshot({ hash: 'h', config: { agents: { list, defaults: { model: 'p/m' } } } })).toMatchObject({ hash: 'h', defaultModel: 'p/m' });
    expect(readConfigSnapshot(null).list).toEqual([]);
    expect(modelOptions({ b: ['2', '1'], a: ['x'] }).map((o) => o.value)).toEqual(['a/x', 'b/1', 'b/2']);
  });
});

describe('constellation', () => {
  const view = (id, team, isDefault = false) => ({ id, isDefault, cluster: { key: team, label: team } });
  const views = [
    ...Array.from({ length: 40 }, (_, i) => view(`a${i}`, 'big')),
    view('main', 'home', true),
    ...Array.from({ length: 12 }, (_, i) => view(`c${i}`, `t${i % 4}`)),
  ];

  test.each([0.5, 1, 2])('nobody overlaps and nobody falls off the map (aspect %s)', (aspect) => {
    const { nodes, box } = layoutConstellation(views, aspect);
    expect(nodes.map((n) => n.id).sort()).toEqual(views.map((v) => v.id).sort());
    for (const [i, a] of nodes.entries()) {
      expect(a.x - NODE >= 0 && a.y - NODE >= 0 && a.x + NODE <= box.w && a.y + NODE <= box.h).toBe(true);
      for (const b of nodes.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(NODE * 2);
    }
  });

  test('rings hold everyone; an empty roster is fine', () => {
    for (const n of [0, 1, 6, 7, 55]) expect(rings(n).reduce((s, c) => s + c, 0)).toBe(n);
    expect(layoutConstellation([], 1).nodes).toEqual([]);
  });

  test('the camera centres the map and zooms around the fingers', () => {
    const cam = fitCamera({ w: 1000, h: 500 }, 400, 600);
    expect(cam.x + 500 * cam.k).toBeCloseTo(200);
    expect(cam.y + 250 * cam.k).toBeCloseTo(300);
    const z = zoomAt(cam, cam.k * 2, 100, 100);
    expect((100 - z.x) / z.k).toBeCloseTo((100 - cam.x) / cam.k);
    expect(zoomAt(cam, 99, 0, 0).k).toBe(MAX_SCALE);
    expect(zoomAt(cam, 0.001, 0, 0).k).toBe(MIN_SCALE);
  });
});
