import { ALL, RECENT, createGate, createRunFeed } from '../lib/agents/run-feed';

const gateway = () => {
  const g = { calls: [], total: 200, events: 0, noEvents: false };
  g.req = async (method, p) => {
    g.calls.push(method === 'verification.list' ? `list:${p.limit}` : method);
    if (method === 'verification.events') {
      if (g.noEvents) throw new Error('unknown method');
      return { events: Array(Math.min(p.limit, g.events)).fill({}) };
    }
    if (method === 'verification.list') return { cursor: 9, records: Array.from({ length: Math.min(p.limit, g.total) }, (_, i) => ({ runId: `r${g.total - i}` })) };
    return { ok: method };
  };
  return g;
};

test('newest page first, everything once, then only changes', async () => {
  const g = gateway();
  const f = createRunFeed(g.req);
  const list = () => f.request('verification.list', { limit: 500 });
  expect((await list()).records).toHaveLength(RECENT);
  expect(await f.loadAll()).toBe(true);
  expect(await f.loadAll()).toBe(false);
  expect((await list()).records).toHaveLength(200);
  g.events = 2;
  g.total = 201;
  const r = (await list()).records;
  expect(r).toHaveLength(201);
  expect(r[0].runId).toBe('r201');
  expect(new Set(r.map((x) => x.runId)).size).toBe(201);
  g.events = 500;
  await list();
  expect(g.calls).toEqual([`list:${RECENT}`, `list:${ALL}`, 'verification.events', 'verification.events', `list:${RECENT}`, 'verification.events', `list:${ALL}`]);
});

test('a gateway without the event feed still refreshes, with the small page', async () => {
  const g = gateway();
  g.noEvents = true;
  const f = createRunFeed(g.req);
  await f.request('verification.list');
  g.total = 203;
  expect((await f.request('verification.list')).records[0].runId).toBe('r203');
  expect(g.calls).not.toContain(`list:${ALL}`);
});

test('nothing is read while the gate is shut', async () => {
  const g = gateway();
  const gate = createGate();
  const f = createRunFeed(g.req, () => gate.wait());
  gate.set(true);
  const p = f.request('subagents.history', {});
  await Promise.resolve();
  expect(g.calls).toEqual([]);
  gate.set(false);
  expect(await p).toEqual({ ok: 'subagents.history' });
});
