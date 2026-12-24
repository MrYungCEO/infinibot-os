// node --test extensions/kinglyvault-relay/kv-chat-protocol.test.mjs
//
// KinglyVault AI Chat ↔ InfiniBot chat transcripts with no gaps, plus the
// ask_user / request_secret round trip, against a mocked gateway that keeps
// real transcripts and a real-shaped user_input registry.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kvcp-test-'));
process.env.INFINIBOT_STATE_DIR = stateDir;
const sc = await import('./simple-chat.mjs');
const ui = await import('./user-input-relay.mjs');
const choices = await import('./chat-choices.mjs');
const relay = await import('./relay-client.mjs');

const SECRET = 'sk-or-v1-THIS-IS-A-TEST-KEY-0123456789abcdef';

/**
 * A gateway with transcripts. `runnerWrites`: does the agent run persist the
 * user line itself (normal) or not (a run that fails / a path that skips it)?
 */
function mockGateway({ runnerWrites = true, reply = 'Done.', askDuringTurn = null } = {}) {
  const transcripts = new Map();
  const listeners = new Set();
  const requests = new Map();
  const calls = [];
  const stored = [];
  let n = 0;
  const push = (key, msg) => transcripts.set(key, [...(transcripts.get(key) ?? []), { ...msg, timestamp: Date.now() }]);
  const emit = (evt) => setImmediate(() => [...listeners].forEach((l) => l(evt)));
  const gw = {
    calls,
    transcripts,
    requests,
    stored,
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async request(method, params) {
      calls.push({ method, params: JSON.parse(JSON.stringify(params ?? {})) });
      switch (method) {
        case 'agentContacts.list':
          return {
            contacts: [{ agentId: 'kinglyvault', sessionKey: 'agent:kinglyvault:contact', name: 'KinglyVault', available: true }],
            catalog: [{ id: 'kinglyvault', name: 'KinglyVault', category: 'main' }],
          };
        case 'sessions.list':
          return { sessions: [] };
        case 'brains.list':
        case 'models.list':
          return {};
        case 'chat.history':
          return { messages: transcripts.get(params.sessionKey) ?? [] };
        case 'chat.send': {
          if (params.passive) {
            push(params.sessionKey, { role: 'user', content: [{ type: 'text', text: params.message }] });
            emit({ event: 'chat', payload: { runId: `passive-${++n}`, sessionKey: params.sessionKey, state: 'final', message: { role: 'user', content: [{ type: 'text', text: params.message }] } } });
            return { ok: true, passive: true };
          }
          const runId = params.idempotencyKey;
          setTimeout(async () => {
            if (runnerWrites) push(params.sessionKey, { role: 'user', content: params.message });
            if (askDuringTurn) await askDuringTurn(gw, params.sessionKey);
            push(params.sessionKey, { role: 'assistant', content: [{ type: 'text', text: reply }] });
            emit({ event: 'chat', payload: { runId, sessionKey: params.sessionKey, state: 'final', message: { role: 'assistant', content: [{ type: 'text', text: reply }] } } });
          }, 5);
          return { runId, status: 'started' };
        }
        case 'user_input.list':
          return { requests: [...requests.values()].filter((r) => r.status === 'pending') };
        case 'user_input.answer': {
          const r = requests.get(params.id);
          if (!r || r.status !== 'pending') throw new Error('not pending');
          r.status = 'answered';
          r.result = { answer: params.answer };
          r.resolve?.(r);
          return r;
        }
        case 'user_input.cancel': {
          const r = requests.get(params.id);
          r.status = 'cancelled';
          r.resolve?.(r);
          return r;
        }
        case 'user_input.provide_secret': {
          const r = requests.get(params.id);
          stored.push(params.value);
          r.status = 'stored';
          r.result = { profileId: 'openrouter:default' };
          r.resolve?.(r);
          return { ok: true, record: { ...r } };
        }
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
  };
  return gw;
}

function addRequest(gw, rec) {
  const full = { status: 'pending', createdAt: Date.now(), expiresAt: Date.now() + 60_000, title: 'Q', prompt: '', ...rec };
  full.done = new Promise((r) => (full.resolve = r));
  gw.requests.set(full.id, full);
  return full;
}

const state = { connectionId: 'c1', grantedScopes: ['chat'] };
const ctx = (gw, extra = {}) => ({ gw, state, emit: async () => {}, scope: 'chat', ...extra });

test('KV send → the gateway transcript has the member text as a USER message (envelope hidden)', async () => {
  sc.resetSimpleChatCaches();
  const gw = mockGateway();
  const out = await relay.runAction('chat.send', { agentId: 'kinglyvault', threadId: 'ib-contact', message: 'What is lesson 3 about?', context: 'Course: Trading 101' }, ctx(gw));
  assert.equal(out.sessionKey, 'agent:kinglyvault:contact');
  assert.equal(out.text, 'Done.');
  const raw = gw.transcripts.get('agent:kinglyvault:contact');
  assert.equal(raw.filter((m) => m.role === 'user').length, 1, 'exactly one user line (no duplicate append)');
  const views = raw.map(sc.messageView).filter(Boolean);
  assert.deepEqual(views.map((v) => [v.role, v.text]), [['user', 'What is lesson 3 about?'], ['assistant', 'Done.']]);
  // KV reload: the same messages through cli.sessions.history.
  const h = await relay.runAction('cli.sessions.history', { id: sc.sessionAlias('agent:kinglyvault:contact'), kind: 'agent' }, ctx(gw));
  assert.deepEqual(h.history.map((v) => [v.role, v.text]), [['user', 'What is lesson 3 about?'], ['assistant', 'Done.']]);
  assert.deepEqual(h.pending, []);
});

test('a run that never writes the user line still leaves it in the transcript (appended once, passive)', async () => {
  sc.resetSimpleChatCaches();
  const gw = mockGateway({ runnerWrites: false });
  await relay.runAction('chat.send', { agentId: 'kinglyvault', threadId: 'ib-contact', message: 'hello from KV' }, ctx(gw));
  const users = gw.transcripts.get('agent:kinglyvault:contact').filter((m) => m.role === 'user');
  assert.equal(users.length, 1);
  assert.equal(sc.messageView(users[0]).text, 'hello from KV');
  const passive = gw.calls.filter((c) => c.method === 'chat.send' && c.params.passive);
  assert.equal(passive.length, 1, 'passive append = no second agent turn');
});

test('while the turn runs, history already shows the KV line (inflight), then the real one', async () => {
  sc.resetSimpleChatCaches();
  let mid = null;
  const gw = mockGateway({
    runnerWrites: false,
    askDuringTurn: async (g) => {
      mid = await relay.runAction('cli.sessions.history', { id: sc.sessionAlias('agent:kinglyvault:contact'), kind: 'agent' }, ctx(g));
    },
  });
  await relay.runAction('chat.send', { agentId: 'kinglyvault', threadId: 'ib-contact', message: 'mid-turn check' }, ctx(gw));
  assert.deepEqual(mid.history.map((v) => [v.role, v.text, !!v.pending]), [['user', 'mid-turn check', true]]);
  const after = await relay.runAction('cli.sessions.history', { id: sc.sessionAlias('agent:kinglyvault:contact'), kind: 'agent' }, ctx(gw));
  // Fallback path (the run never wrote it): the real line is appended after the turn, once, and the inflight copy is gone.
  const rows = after.history.map((v) => [v.role, v.text, !!v.pending]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.filter((r) => r[0] === 'user'), [['user', 'mid-turn check', false]]);
  assert.deepEqual(rows.filter((r) => r[0] === 'assistant'), [['assistant', 'Done.', false]]);
});

test('pending ask_user question round-trip: history shows it, KV answers, the agent gets the answer', async () => {
  sc.resetSimpleChatCaches();
  ui.resetUserInputRelay();
  let req;
  const gw = mockGateway({
    reply: 'Great, Pro it is.',
    askDuringTurn: async (g, key) => {
      req = addRequest(g, {
        id: 'uin_abc_1',
        kind: 'question',
        title: 'Which plan?',
        prompt: 'Pick one',
        question: { type: 'single', options: [{ value: 'free', label: 'Free' }, { value: 'pro', label: 'Pro' }], allowOther: true },
        requester: { agentId: 'kinglyvault', sessionKey: key, label: 'KinglyVault' },
      });
      // KV polls history, sees the card, answers through cli.sessions.send.
      const h = await relay.runAction('cli.sessions.history', { id: sc.sessionAlias(key), kind: 'agent' }, ctx(g));
      assert.equal(h.pending.length, 1);
      const p = h.pending[0];
      assert.match(p.id, /^cs_ibq[0-9a-f]{24}$/);
      assert.equal(p.kind, 'question');
      assert.equal(p.question.type, 'single');
      assert.deepEqual(p.question.options.map((o) => o.value), ['free', 'pro']);
      assert.equal(p.question.allowOther, true);
      assert.equal(p.from, 'KinglyVault');
      const r = await relay.runAction('cli.sessions.send', { id: p.id, kind: 'agent', message: JSON.stringify({ op: 'answer', answer: 'pro' }) }, ctx(g));
      assert.equal(r.ok, true);
      assert.equal(r.status, 'answered');
      const answered = await req.done; // the agent's wait_user_input resolves
      assert.equal(answered.result.answer, 'pro');
    },
  });
  const out = await relay.runAction('chat.send', { agentId: 'kinglyvault', threadId: 'ib-contact', message: 'Set me up' }, ctx(gw));
  assert.equal(out.text, 'Great, Pro it is.');
  const h = await relay.runAction('cli.sessions.history', { id: sc.sessionAlias('agent:kinglyvault:contact'), kind: 'agent' }, ctx(gw));
  assert.deepEqual(h.pending, [], 'answered questions leave pending');
  // Multi + confirm + decline go through the same path.
  addRequest(gw, { id: 'uin_m', kind: 'question', question: { type: 'multi', options: [{ value: 'a' }, { value: 'b' }] }, requester: { agentId: 'kinglyvault', sessionKey: 'agent:kinglyvault:contact' } });
  addRequest(gw, { id: 'uin_c', kind: 'question', question: { type: 'confirm' }, requester: { agentId: 'kinglyvault', sessionKey: 'agent:kinglyvault:contact' } });
  const h2 = await relay.runAction('cli.sessions.history', { id: sc.sessionAlias('agent:kinglyvault:contact'), kind: 'agent' }, ctx(gw));
  assert.deepEqual(h2.pending.map((p) => p.question.type), ['multi', 'confirm']);
  await relay.runAction('cli.sessions.send', { id: ui.inputAlias('uin_m'), kind: 'agent', message: JSON.stringify({ op: 'answer', answer: ['a', 'b'] }) }, ctx(gw));
  assert.deepEqual(gw.requests.get('uin_m').result.answer, ['a', 'b']);
  await relay.runAction('cli.sessions.send', { id: ui.inputAlias('uin_c'), kind: 'agent', message: JSON.stringify({ op: 'decline' }) }, ctx(gw));
  assert.equal(gw.requests.get('uin_c').status, 'cancelled');
});

test('questions from other sessions are not listed; answering needs the chat scope', async () => {
  sc.resetSimpleChatCaches();
  ui.resetUserInputRelay();
  const gw = mockGateway();
  addRequest(gw, { id: 'uin_other', kind: 'question', question: { type: 'text' }, requester: { agentId: 'main', sessionKey: 'agent:main:cron:job1' } });
  await sc.readSimpleChat(gw);
  const h = await sc.simpleChatHistory(gw, sc.sessionAlias('agent:kinglyvault:contact'));
  assert.deepEqual(h.pending, []);
  await assert.rejects(
    relay.runAction('cli.sessions.send', { id: ui.inputAlias('uin_other'), kind: 'agent', message: JSON.stringify({ op: 'answer', answer: 'x' }) }, ctx(gw)),
    /cannot open/,
  );
  await assert.rejects(
    relay.runAction('cli.sessions.send', { id: ui.inputAlias('uin_other'), kind: 'agent', message: '{}' }, ctx(gw, { state: { ...state, grantedScopes: ['coder.spawn'] }, scope: 'coder.spawn' })),
    /chat permission/,
  );
});

test('secret: sealed in the browser, stored here, never in params/audit/results/logs in the clear', async () => {
  sc.resetSimpleChatCaches();
  ui.resetUserInputRelay();
  const gw = mockGateway();
  addRequest(gw, {
    id: 'uin_sec_1',
    kind: 'secret',
    title: 'OpenRouter key',
    secret: { target: 'provider', provider: 'openrouter', hint: 'Starts with sk-or-', helpUrl: 'https://openrouter.ai/keys', validate: true },
    requester: { agentId: 'kinglyvault', sessionKey: 'agent:kinglyvault:contact' },
  });
  const logged = [];
  const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => logged.push(a.map(String).join(' '));
  try {
    const h = await relay.runAction('cli.sessions.history', { id: sc.sessionAlias('agent:kinglyvault:contact'), kind: 'agent' }, ctx(gw));
    const p = h.pending[0];
    assert.equal(p.kind, 'secret');
    assert.equal(p.secret.provider, 'openrouter');
    assert.equal(p.secret.validate, true);
    assert.equal(p.seal.alg, 'ECDH-P256/AES-256-GCM');
    // What the KV browser does (src/lib/ibSeal.ts uses the same WebCrypto calls).
    const sealed = await ui.sealSecret(p.seal.key, p.id, SECRET);
    const params = { id: p.id, kind: 'agent', message: JSON.stringify({ op: 'secret', sealed, validate: true }) };
    assert.ok(!JSON.stringify(params).includes(SECRET), 'the envelope KV stores carries ciphertext only');
    // Wrong request id (replay into another request) cannot be opened.
    await assert.rejects(ui.openSealed(sealed, ui.inputAlias('uin_other')), /could not be read/);
    const r = await relay.runAction('cli.sessions.send', params, ctx(gw));
    assert.equal(r.ok, true);
    assert.equal(r.status, 'stored');
    assert.equal(r.profileId, 'openrouter:default');
    assert.deepEqual(gw.stored, [SECRET], 'the gateway got the real value once');
    assert.ok(!JSON.stringify(r).includes(SECRET), 'the result (stored by KV) has references only');
    const audit = relay.auditParams('cli.sessions.send', params);
    assert.equal(audit.sealed, '[redacted]');
    assert.ok(!JSON.stringify(audit).includes(sealed.ct), 'not even the ciphertext is audited');
    // The exact audit write RelayLink.handle() makes for an accepted envelope, then read the real file back.
    relay.localAudit({ actor: 'kv', action: 'cli.sessions.send', scope: 'chat', requestId: 'req-secret-1', outcome: 'accepted', params: relay.auditParams('cli.sessions.send', params) });
    const auditLog = fs.readFileSync(path.join(relay.relayDir(), 'audit.jsonl'), 'utf8');
    const entry = auditLog.trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.requestId === 'req-secret-1');
    assert.ok(entry, 'the audit line was written');
    assert.deepEqual(entry.params, { id: p.id, kind: 'agent', op: 'secret', sealed: '[redacted]' });
    assert.ok(!auditLog.includes(SECRET), 'audit.jsonl has no key');
    assert.ok(!auditLog.includes(sealed.ct) && !auditLog.includes(sealed.epk), 'audit.jsonl has no ciphertext');
    assert.deepEqual(h.pending.length, 1);
    const after = await sc.simpleChatHistory(gw, sc.sessionAlias('agent:kinglyvault:contact'));
    assert.deepEqual(after.pending, []);
  } finally {
    Object.assign(console, orig);
  }
  assert.ok(!logged.join('\n').includes(SECRET), 'nothing logged the key');
  const stateFiles = fs.readdirSync(stateDir, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(stateDir, f)).isFile());
  assert.ok(stateFiles.some((f) => f.endsWith('audit.jsonl')), 'the scan covers the real audit log');
  for (const f of stateFiles) assert.ok(!fs.readFileSync(path.join(stateDir, f), 'utf8').includes(SECRET), `${f} has no key`);
  assert.ok(logged.length >= 0 && !logged.some((l) => l.includes(SECRET)), 'no console line had the key');
});

test('assistant quick replies come with history exactly like InfiniBot renders them', () => {
  const fenced = sc.messageView({ role: 'assistant', content: 'Which one?\n\n```choices\n- Starter\n- Pro\n- Team\n```' });
  assert.equal(fenced.text, 'Which one?');
  assert.deepEqual(fenced.choices, { prompt: null, type: 'single', options: ['Starter', 'Pro', 'Team'], placeholder: null, source: 'block' });
  const listed = sc.messageView({ role: 'assistant', content: 'What should we do next?\n\n1. Write the post\n2. Make the video' });
  assert.equal(listed.text, 'What should we do next?\n\n1. Write the post\n2. Make the video');
  assert.deepEqual(listed.choices.options, ['Write the post', 'Make the video']);
  assert.equal(listed.choices.source, 'list');
  assert.equal(sc.messageView({ role: 'assistant', content: 'Steps:\n\n1. a\n2. b' }).choices, undefined, 'no question, no buttons');
  assert.deepEqual(choices.parseChoicesBody('type: confirm\nShip it?'), { prompt: 'Ship it?', type: 'confirm', options: ['Yes', 'No'], placeholder: null });
  assert.deepEqual(choices.parseChoicesBody('{"question":"Pick","multi":true,"options":["a",{"label":"b"}]}').options, ['a', 'b']);
  // Inside code a list is not a question.
  assert.equal(choices.extractChoices('Run?\n```\n1. a\n2. b\n```').choices, null);
});

test('stripKvEnvelope handles a stored envelope whose newlines were collapsed to spaces', async () => {
  const { stripKvEnvelope } = await import('./simple-chat.mjs');
  const assert = (await import('node:assert/strict')).default;
  assert.equal(stripKvEnvelope('[KinglyVault context] Page open: / Title: Home [Message] hello there'), 'hello there');
  assert.equal(stripKvEnvelope('[KinglyVault context]\nlesson 1\n\n[Message]\nhello'), 'hello');
  assert.equal(stripKvEnvelope('plain text'), 'plain text');
});
