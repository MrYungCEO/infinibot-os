import {
  __resetNavStatusForTests,
  deriveNavStatus,
  groupActivityLabel,
  ingestNavAgent,
  ingestNavChat,
  ingestNavGroup,
  attachNavStatusGateway,
  navStatusFor,
  seedNavSnapshot,
  setNavActiveKey,
  subscribeNavStatus,
  turnActivity,
} from '../chat/nav-status';
import { __resetGroupPhotosForTests, attachGroupPhotoGateway, ensureGroupPhotos, groupMembersOf, groupPhotoErrorText, groupPhotoUrl, handleGroupPhotoEvent, setGroupPhoto, clearGroupPhoto } from '../chat/group/group-photo';

const A = 'agent:main:webchat-aaa';
const B = 'agent:cmo:webchat-bbb';
const G = 'agent:main:groupchat-g1';
const delta = (sessionKey, runId, text) => ingestNavChat({ sessionKey, runId, state: 'delta', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const tool = (sessionKey, runId, id, phase, name = 'exec') => ingestNavAgent({ sessionKey, runId, stream: 'tool', data: { phase, toolCallId: id, name } });

describe('mobile nav status (mirror of src/shared/chat/nav-status.ts)', () => {
  beforeEach(() => __resetNavStatusForTests());

  it('derives typing / working / waiting / error / idle', () => {
    expect(turnActivity({ text: 'hi', textAt: 2, tools: [] }).kind).toBe('typing');
    expect(turnActivity({ tools: [{ name: 'exec' }, { name: 'read' }] }).label).toBe('Running 2 tools…');
    expect(turnActivity({ tools: [{ name: 'claude_coder' }] }).label).toBe('Sub-agent running…');
    expect(deriveNavStatus({ waiting: 1, turn: { text: 'x', textAt: 1 } }).kind).toBe('waiting');
    expect(deriveNavStatus({ error: true }).kind).toBe('error');
    expect(deriveNavStatus({}).kind).toBe('idle');
    expect(groupActivityLabel([{ name: 'CMO', kind: 'typing' }, { name: 'Ledger', kind: 'typing' }])).toBe('CMO and Ledger are typing…');
  });

  it('two background sessions animate from real events and clear on finish', () => {
    delta(A, 'r1', 'Hello');
    tool(B, 'r2', 't1', 'start');
    tool(B, 'r2', 't2', 'start');
    expect(navStatusFor(A).kind).toBe('typing');
    expect(navStatusFor(B).label).toBe('Running 2 tools…');
    ingestNavChat({ sessionKey: A, runId: 'r1', state: 'final', message: { role: 'assistant' } });
    ingestNavAgent({ sessionKey: B, runId: 'r2', stream: 'lifecycle', data: { phase: 'end' } });
    expect(navStatusFor(A).kind).toBe('idle');
    expect(navStatusFor(B).kind).toBe('idle');
  });

  it('typing again when the next message after a tool streams (shorter text)', () => {
    delta(A, 'r1', 'Step 1 of 3: checking part one');
    tool(A, 'r1', 't1', 'start');
    tool(A, 'r1', 't1', 'result');
    delta(A, 'r1', 'Step 2');
    expect(navStatusFor(A).kind).toBe('typing');
  });

  it('error until the next turn or until opened', () => {
    ingestNavChat({ sessionKey: A, runId: 'r1', state: 'final', message: { role: 'assistant', stopReason: 'error', errorMessage: 'boom' } });
    expect(navStatusFor(A).kind).toBe('error');
    setNavActiveKey(A);
    expect(navStatusFor(A).kind).toBe('idle');
  });

  it('a message-less final is confirmed as an error from history', async () => {
    attachNavStatusGateway({
      subscribeEvent: () => () => {},
      sendReq: async (m) => (m === 'chat.history'
        ? { messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: [], errorMessage: '401 bad key', stopReason: 'error' }] }
        : {}),
    });
    ingestNavChat({ sessionKey: A, runId: 'r1', state: 'final' });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(navStatusFor(A).kind).toBe('error');
  });

  it('group rows know which members are active', () => {
    ingestNavGroup({ type: 'turn.start', groupKey: G, agentId: 'cmo', memberKey: 'agent:cmo:gcmember-g1', runId: 'm1' });
    ingestNavGroup({ type: 'turn.start', groupKey: G, agentId: 'ledger', memberKey: 'agent:ledger:gcmember-g1', runId: 'm2' });
    delta('agent:cmo:gcmember-g1', 'm1', 'On it');
    const names = { cmo: 'CMO', ledger: 'Ledger' };
    expect(navStatusFor(G, { nameOf: (id) => names[id] }).label).toBe('CMO is typing, Ledger is working…');
    ingestNavGroup({ type: 'round.end', groupKey: G });
    expect(navStatusFor(G).kind).toBe('idle');
  });

  it('a reload is seeded from chat.turn.snapshot', () => {
    seedNavSnapshot({ turns: [{ sessionKey: A, runId: 'r5', startedAt: 1, text: 'part', tools: [{ toolCallId: 'x', name: 'exec' }] }], running: [B] });
    expect(navStatusFor(A).label).toBe('Running a tool…');
    expect(navStatusFor(B)).toMatchObject({ kind: 'working', label: 'Working…' });
  });

  it('notifies subscribers on every change (no timers)', () => {
    let n = 0;
    const off = subscribeNavStatus(() => n++);
    delta(A, 'r1', 'a');
    tool(A, 'r1', 't', 'start');
    off();
    expect(n).toBe(2);
  });
});

describe('mobile group photo store', () => {
  beforeEach(() => __resetGroupPhotosForTests());

  it('fetches with known versions, sets, clears and follows meta events', async () => {
    const server = new Map([[G, { v: 3, dataUrl: 'data:image/webp;base64,AAA' }]]);
    const calls = [];
    const gw = {
      subscribeEvent: () => () => {},
      sendReq: async (method, params) => {
        calls.push({ method, params });
        if (method === 'groupchat.photo.get') {
          const photos = {};
          for (const k of params.keys) {
            const p = server.get(k);
            photos[k] = p ? (params.known[k] === p.v ? { v: p.v, unchanged: true, members: ['cmo', 'ledger'] } : { ...p, members: ['cmo', 'ledger'] }) : { v: null, members: ['cmo'] };
          }
          return { photos };
        }
        if (method === 'groupchat.photo.set') return { v: 9 };
        if (method === 'groupchat.photo.clear') return { v: null };
        throw new Error('unknown method');
      },
    };
    attachGroupPhotoGateway(gw);
    await ensureGroupPhotos([G]);
    expect(groupPhotoUrl(G)).toBe('data:image/webp;base64,AAA');
    expect(groupMembersOf(G)).toEqual(['cmo', 'ledger']);
    handleGroupPhotoEvent({ type: 'meta', groupKey: G });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls[1].params.known).toEqual({ [G]: 3 });
    await setGroupPhoto(G, 'data:image/jpeg;base64,BBB');
    expect(calls.at(-1)).toMatchObject({ method: 'groupchat.photo.set', params: { key: G, mimeType: 'image/jpeg' } });
    expect(groupPhotoUrl(G)).toBe('data:image/jpeg;base64,BBB');
    await clearGroupPhoto(G);
    expect(groupPhotoUrl(G)).toBeNull();
    expect(groupPhotoErrorText(new Error('missing scope: operator.admin'))).toMatch(/owner or an admin/);
  });
});
