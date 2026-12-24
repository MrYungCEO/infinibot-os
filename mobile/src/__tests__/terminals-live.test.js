import { LiveStore, formatElapsed, formatModel, mergeOutput, screenText, sortSessions } from '../terminals/live/model';

const entry = (id, over = {}) => ({ id, group: 'subagent', label: id, state: 'working', finished: false, live: true, source: 'log', startedAt: 1, ...over });

function setup(replies = {}) {
  const handlers = {};
  const calls = [];
  const gateway = {
    subscribeEvent: (name, fn) => { handlers[name] = fn; return () => { delete handlers[name]; }; },
    sendReq: jest.fn(async (method, params) => {
      calls.push([method, params]);
      const r = replies[method];
      if (r instanceof Error) throw r;
      return typeof r === 'function' ? r(params) : r || {};
    }),
  };
  const store = new LiveStore();
  const stop = store.start(gateway);
  return { store, stop, handlers, calls };
}
const flush = () => new Promise((r) => setTimeout(r, 20));

test('loads the list, follows pushes and settles finished runs', async () => {
  const { store, stop, handlers } = setup({ 'terminal.live.list': { rev: 3, entries: [entry('a')], serverTime: Date.now() } });
  store.setConnected(true);
  await flush();
  expect(store.status).toBe('ready');
  handlers['terminal.live.changed']({ rev: 4, upsert: [entry('b'), entry('a', { state: 'verified', finished: true, endedAt: 5 })], remove: [], serverTime: Date.now() });
  expect(store.list('subagent', { finished: false }).map((e) => e.id)).toEqual(['b']);
  expect(store.list('subagent', { finished: true }).map((e) => e.id)).toEqual(['a']);
  handlers['terminal.live.changed']({ rev: 5, upsert: [], remove: ['a'], serverTime: Date.now() });
  expect(store.entries.has('a')).toBe(false);
  store.setConnected(false);
  expect(store.status).toBe('offline');
  expect(store.entries.has('b')).toBe(true); // last known state stays visible
  stop();
});

test('asks only for visible tiles and ignores output of the others', async () => {
  const { store, stop, handlers, calls } = setup({
    'terminal.live.list': { rev: 1, entries: [entry('a')], serverTime: Date.now() },
    'terminal.live.watch': (p) => ({ outputs: p.ids.includes('a') ? { a: { cursor: 10, reset: true, items: [{ n: 1, kind: 'message', text: 'hi' }] } } : {} }),
  });
  store.setConnected(true);
  await flush();
  const off = store.watch('a', () => {});
  await store.sendWatch();
  handlers['terminal.live.output']({ session: 'a', cursor: 11, items: [{ n: 2, kind: 'message', text: 'two' }] });
  handlers['terminal.live.output']({ session: 'z', cursor: 11, items: [{ n: 2 }] });
  expect(store.outputs.get('a').items.map((i) => i.text)).toEqual(['hi', 'two']);
  expect(store.outputs.has('z')).toBe(false);
  off();
  await store.sendWatch();
  expect(calls.at(-1)).toEqual(['terminal.live.watch', { ids: [], cursors: {} }]);
  stop();
});

test('says so when the gateway is too old', async () => {
  const { store, stop } = setup({ 'terminal.live.list': new Error('unknown method: terminal.live.list') });
  store.setConnected(true);
  await flush();
  expect(store.status).toBe('unsupported');
  stop();
});

test('messages go to the inbox and report honestly', async () => {
  const { store, stop, calls } = setup({ 'subagents.message': (p) => ({ status: p.message === 'late' ? 'not_running' : 'queued' }) });
  await expect(store.message(entry('a', { runId: 'r' }), 'hi')).resolves.toMatch(/Queued/);
  await expect(store.message(entry('a', { runId: 'r' }), 'late')).rejects.toThrow(/already ended/);
  expect(calls.every(([m]) => m === 'subagents.message')).toBe(true); // never terminal.write
  stop();
});

test('helpers', () => {
  expect(mergeOutput({ cursor: 1, items: [{ n: 1, s: 'a' }] }, { cursor: 2, items: [{ n: 1, s: 'b' }, { n: 2 }] }).items).toEqual([{ n: 1, s: 'b' }, { n: 2 }]);
  expect(sortSessions([entry('x', { startedAt: 1 }), entry('y', { startedAt: 2, state: 'waiting' })])[0].id).toBe('y');
  expect(formatModel('claude-opus-5-5')).toBe('Opus 5.5');
  expect(formatElapsed(65000)).toBe('1m 05s');
  expect(screenText('\x1b[32mok\x1b[0m   \n\n\n')).toBe('ok');
});
