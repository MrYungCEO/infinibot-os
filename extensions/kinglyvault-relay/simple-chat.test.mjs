// node --test extensions/kinglyvault-relay/simple-chat.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

process.env.INFINIBOT_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kvsc-test-'));
const sc = await import('./simple-chat.mjs');
const relay = await import('./relay-client.mjs');

const AVATAR = `data:image/png;base64,${'A'.repeat(400)}`;

function fakeGw({ contacts, catalog, sessions, history = {} }) {
  const calls = [];
  return {
    calls,
    async request(method, params) {
      calls.push({ method, params });
      if (method === 'agentContacts.list') return { contacts, catalog };
      if (method === 'sessions.list') return { sessions };
      if (method === 'chat.history') return { messages: history[params.sessionKey] ?? [], total: (history[params.sessionKey] ?? []).length };
      if (method === 'agents.list') return { agents: [{ id: 'main', name: 'INFINI' }], defaultId: 'main' };
      if (method === 'coder.backends.list') return { backends: [] };
      throw new Error(`unexpected ${method}`);
    },
  };
}

const base = () =>
  fakeGw({
    contacts: [
      { agentId: 'main', sessionKey: 'agent:main:contact', name: 'INFINI', available: true, working: false, unread: 0, updatedAt: 3, lastMessagePreview: 'hi' },
      { agentId: 'cmo', sessionKey: 'agent:cmo:contact', name: 'CMO', label: 'Marketing', available: true, working: true, unread: 2, updatedAt: 2 },
    ],
    catalog: [
      { id: 'main', name: 'INFINI', category: 'main', avatarUrl: AVATAR },
      { id: 'cmo', name: 'CMO', category: 'executive' },
      { id: 'scout', name: 'Scout', category: 'research' },
    ],
    sessions: [
      { key: 'agent:main:webchat-abc123', derivedTitle: 'Plan the launch', updatedAt: 10 },
      { key: 'agent:cmo:webchat-zz9', label: 'Ads review', updatedAt: 20 },
      { key: 'agent:scout:webchat-q1', derivedTitle: 'Not pinned', updatedAt: 30 },
      { key: 'agent:main:groupchat-x', derivedTitle: 'Group', updatedAt: 40 },
      { key: 'agent:main:contact', updatedAt: 50 },
      { key: 'agent:main:cron:job1', updatedAt: 60 },
    ],
    history: {
      'agent:main:webchat-abc123': [
        { role: 'user', content: '[KinglyVault context]\nlesson 1\n\n[Message]\nhello there', timestamp: 1 },
        { role: 'assistant', content: [{ type: 'text', text: 'Hi! [message_id: 9]' }, { type: 'tool_use', name: 'x' }], timestamp: 2 },
        { role: 'tool', content: 'ignored' },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'web_search', arguments: { q: 'kv' } }], timestamp: 3 },
        { role: 'toolResult', toolCallId: 'tc1', toolName: 'web_search', content: [{ type: 'text', text: 'found 3' }], timestamp: 4 },
        { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], timestamp: 5 },
      ],
    },
  });

test('readSimpleChat mirrors pinned contacts in order with names, avatars and state', async () => {
  sc.resetSimpleChatCaches();
  const out = await sc.readSimpleChat(base());
  assert.deepEqual(out.contacts.map((c) => c.agentId), ['main', 'cmo']);
  assert.equal(out.contacts[1].name, 'Marketing');
  assert.equal(out.contacts[0].isDefault, true);
  assert.equal(out.contacts[0].avatar, sc.avatarDigest(AVATAR));
  assert.equal(out.contacts[0].avatarUrl, undefined, 'data avatars are fetched separately');
  assert.equal(out.contacts[1].working, true);
  assert.equal(out.contacts[1].unread, 2);
  assert.equal(out.contacts[0].thread, 'ib-contact');
});

test('readSimpleChat lists only pinned agents\' chat sessions, newest first, never group/cron/contact rows', async () => {
  sc.resetSimpleChatCaches();
  const out = await sc.readSimpleChat(base());
  assert.deepEqual(out.sessions.map((s) => s.key), ['agent:cmo:webchat-zz9', 'agent:main:webchat-abc123']);
  assert.equal(out.sessions[0].title, 'Ads review');
  assert.equal(out.sessions[1].title, 'Plan the launch');
  assert.equal(out.sessions[1].thread, 'ib-webchat-abc123');
  assert.match(out.sessions[1].alias, /^cs_ib[0-9a-f]{24}$/);
});

test('history by alias strips envelopes, tool rows and message ids', async () => {
  sc.resetSimpleChatCaches();
  const gw = base();
  const out = await sc.simpleChatHistory(gw, sc.sessionAlias('agent:main:webchat-abc123'));
  assert.deepEqual(out.history.map((m) => [m.role, m.text]), [['user', 'hello there'], ['assistant', 'Hi!'], ['assistant', ''], ['assistant', 'Done.']]);
  assert.deepEqual(out.history[1].tools, [{ id: '', name: 'x', args: '' }]);
  assert.deepEqual(out.history[2].tools, [{ id: 'tc1', name: 'web_search', args: '{\n  "q": "kv"\n}', result: 'found 3' }]);
});

test('toolEventFrom maps gateway agent tool events to relay tool events', () => {
  const start = relay.toolEventFrom({ event: 'agent', payload: { stream: 'tool', ts: 5, data: { phase: 'start', toolCallId: 't1', name: 'exec', args: { cmd: 'ls' } } } });
  assert.deepEqual(start, { type: 'tool', text: 'Using exec', data: { id: 't1', name: 'exec', phase: 'start', ts: 5, args: '{\n  "cmd": "ls"\n}' } });
  const done = relay.toolEventFrom({ event: 'agent', payload: { stream: 'tool_status', ts: 9, data: { phase: 'result', toolCallId: 't1', name: 'exec', isError: true } } });
  assert.deepEqual(done, { type: 'tool', text: 'exec failed', data: { id: 't1', name: 'exec', phase: 'result', ts: 9, isError: true } });
  assert.equal(relay.toolEventFrom({ event: 'agent', payload: { stream: 'tool', data: { phase: 'update', toolCallId: 't1' } } }), null);
  assert.equal(relay.toolEventFrom({ event: 'chat', payload: {} }), null);
});

test('unknown or non-chat aliases are refused', async () => {
  sc.resetSimpleChatCaches();
  await assert.rejects(sc.simpleChatHistory(base(), sc.sessionAlias('agent:main:cron:job1')), /No such chat/);
});

test('avatars come back by digest', async () => {
  sc.resetSimpleChatCaches();
  const gw = base();
  const d = sc.avatarDigest(AVATAR);
  const out = await sc.simpleChatAvatars(gw, `cs_ibav${d}`);
  assert.equal(out.avatars[d], AVATAR);
});

test('ib- thread ids map to the gateway session; anything else is refused or falls through', () => {
  assert.equal(sc.keyForIbThread('main', 'ib-webchat-abc123'), 'agent:main:webchat-abc123');
  assert.equal(sc.keyForIbThread('cmo', 'ib-contact'), 'agent:cmo:contact');
  assert.equal(sc.keyForIbThread('main', 'lesson-42'), null);
  assert.equal(sc.keyForIbThread('main', undefined), null);
  assert.throws(() => sc.keyForIbThread('main', 'ib-cron-job1'), /not valid/);
  assert.throws(() => sc.keyForIbThread('main', 'ib-groupchat-x'), /not valid/);
});

test('titleFor never shows raw ids', () => {
  assert.equal(sc.titleFor({ displayName: 'webchat:g-agent-main-webchat-mwdwqjwno6' }), 'New chat');
  assert.equal(sc.titleFor({ label: 'mwdwqjwno6' }), 'New chat');
  assert.equal(sc.titleFor({ derivedTitle: 'Introduction' }), 'Introduction');
});

test('agents.list carries simpleChat; cli.sessions.history routes cs_ib ids and needs chat', async () => {
  sc.resetSimpleChatCaches();
  relay.resetCapsMemoForTests();
  const gw = base();
  const state = { connectionId: 'c1', grantedScopes: ['chat'] };
  const caps = await relay.runAction('agents.list', {}, { gw, state, emit: async () => {}, scope: 'chat' });
  assert.deepEqual(caps.simpleChat.contacts.map((c) => c.agentId), ['main', 'cmo']);
  const alias = caps.simpleChat.sessions.find((s) => s.key === 'agent:main:webchat-abc123').alias;
  const h = await relay.runAction('cli.sessions.history', { id: alias, kind: 'agent' }, { gw, state, emit: async () => {}, scope: 'chat' });
  assert.equal(h.history.length, 4);
  await assert.rejects(
    relay.runAction('cli.sessions.history', { id: alias, kind: 'agent' }, { gw, state: { ...state, grantedScopes: ['coder.spawn'] }, emit: async () => {}, scope: 'coder.spawn' }),
    /chat permission/,
  );
});

test('agents.list reuses recent capabilities instead of re-probing every call', async () => {
  sc.resetSimpleChatCaches();
  relay.resetCapsMemoForTests();
  const gw = base();
  const state = { connectionId: 'c1', grantedScopes: ['chat'] };
  await relay.runAction('agents.list', {}, { gw, state, emit: async () => {}, scope: 'chat' });
  await relay.runAction('agents.list', {}, { gw, state, emit: async () => {}, scope: 'chat' });
  assert.equal(gw.calls.filter((c) => c.method === 'coder.backends.list').length, 1);
  assert.equal(gw.calls.filter((c) => c.method === 'agentContacts.list').length, 2);
});
