// node --test extensions/kinglyvault-relay/kv-setup.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { RELAY_FEATURES, auditParams, runAction, signEnvelope, verifyEnvelope } from './relay-client.mjs';
import { SETUP_ACTIONS, applySetupStep, buildSetupSteps, readSetupStatus, sanitizeBusinessInput } from './kv-setup.mjs';

/** A fake gateway that keeps state like the real RPCs do. */
function fakeGateway(over = {}) {
  const state = {
    models: 'needs-setup',
    channels: 'optional',
    coders: [
      { id: 'claude-code', installed: true, auth: 'signed-out', installable: true },
      { id: 'codex', installed: false, auth: 'n/a', installable: true },
      { id: 'aider', installed: true, auth: 'signed-in', installable: true },
    ],
    businesses: [],
    activeId: null,
    profile: null,
    saas: false,
    logins: new Map(),
    calls: [],
    ...over,
  };
  const handlers = {
    'setup.status': () => ({
      checks: [
        { id: 'core.models', title: 'Model provider', state: state.models, reason: state.models === 'ready' ? '' : 'No model provider key yet' },
        { id: 'core.channels', title: 'Messaging channel', state: state.channels, reason: '' , action: { label: 'Connect a channel', tab: 'channels' } },
      ],
      cloud: state.saas,
      evaluatedAt: 1,
    }),
    'coders.status': (p) => (p.id ? { coder: state.coders.find((c) => c.id === p.id) } : { coders: state.coders }),
    'business.list': () => {
      if (state.noBusinessPack) throw new Error('unknown method: business.list');
      return { businesses: state.businesses, activeId: state.activeId };
    },
    'business.save': (p) => {
      const b = { id: 'b1', name: p.name, industry: p.industry, context: p.context, website: p.website ?? null };
      state.businesses = [b];
      state.activeId = 'b1';
      return { profile: b };
    },
    'saas.onboarding.business.save': (p) => {
      if (!state.saas) throw new Error('not a SaaS workspace');
      state.tenantBusiness = { name: p.name, description: p.description };
      return { ok: true };
    },
    'saas.onboarding.status': () => (state.saas ? { saasMode: true, required: true, business: state.tenantBusiness ?? null } : { saasMode: false, required: false }),
    'onboarding.profile.get': () => ({ profile: state.profile }),
    'onboarding.profile.set': (p) => {
      state.profile = p.profile;
      return { profile: p.profile };
    },
    'coders.install': () => ({ started: true }),
    'coders.login.start': (p) => {
      state.logins.set('sess_123456', { sessionId: 'sess_123456', coderId: p.id, status: 'waiting', url: 'https://claude.ai/oauth/authorize?x=1', needsCode: true, output: 'SECRET-ish output' });
      return state.logins.get('sess_123456');
    },
    'coders.login.poll': (p) => state.logins.get(p.sessionId),
    'coders.login.submit': (p) => {
      assert.equal(p.code, 'auth-code-xyz');
      const s = state.logins.get(p.sessionId);
      s.status = 'succeeded';
      state.models = 'ready';
      state.coders[0].auth = 'signed-in';
      return { ok: true };
    },
    'coders.login.cancel': () => ({ ok: true }),
  };
  return {
    state,
    async request(method, params = {}) {
      state.calls.push([method, params]);
      const h = handlers[method];
      if (!h) throw new Error(`unknown method ${method}`);
      return h(params);
    },
  };
}

test('setup actions are accepted by the relay client only with the right scope', () => {
  const state = { token: 't'.repeat(43), grantedScopes: ['chat', 'setup.manage'] };
  const env = (action, scope, nonce) => {
    const e = { id: 'r1', nonce, action, paramsJson: '{}', scope, ts: Date.now() };
    return { ...e, sig: signEnvelope(e, state.token) };
  };
  assert.equal(verifyEnvelope(env('setup.status', 'chat', 'n1'), state).ok, true);
  assert.equal(verifyEnvelope(env('setup.apply', 'setup.manage', 'n2'), state).ok, true);
  assert.equal(verifyEnvelope(env('setup.apply', 'chat', 'n3'), state).ok, false); // chat may read, never write
  assert.equal(verifyEnvelope(env('setup.apply', 'setup.manage', 'n4'), { ...state, grantedScopes: ['chat'] }).ok, false);
  assert.deepEqual(SETUP_ACTIONS['setup.apply'], ['setup.manage']);
  assert.ok(RELAY_FEATURES.includes('kv-setup'));
});

test('a fresh InfiniBot: required steps are todo, built from the gateway registry', async () => {
  const gw = fakeGateway();
  const s = await readSetupStatus(gw);
  assert.equal(s.ready, false);
  assert.equal(s.left, 3);
  const ai = s.steps.find((x) => x.id === 'ai');
  assert.equal(ai.state, 'todo');
  assert.deepEqual(ai.coders.map((c) => c.id), ['claude-code', 'codex']); // only CLI logins KV offers, aider dropped
  assert.equal(s.steps.find((x) => x.id === 'channels').state, 'optional');
  assert.ok(gw.state.calls.some(([m, p]) => m === 'setup.status' && p.force === true));
});

test('Claude Code sign-in: start → submit code → AI step done; output never returned', async () => {
  const gw = fakeGateway();
  const start = await applySetupStep(gw, { step: 'ai', op: 'login.start', coder: 'claude-code' });
  assert.equal(start.result.login.url, 'https://claude.ai/oauth/authorize?x=1');
  assert.equal(start.result.login.needsCode, true);
  assert.equal('output' in start.result.login, false);
  const done = await applySetupStep(gw, { step: 'ai', op: 'login.submit', sessionId: 'sess_123456', code: 'auth-code-xyz' });
  assert.equal(done.status.steps.find((x) => x.id === 'ai').state, 'done');
});

test('login.start on an uninstalled coder installs it first', async () => {
  const gw = fakeGateway();
  const r = await applySetupStep(gw, { step: 'ai', op: 'login.start', coder: 'codex' });
  assert.equal(r.result.installing, true);
  assert.ok(gw.state.calls.some(([m]) => m === 'coders.install'));
});

test('only Claude Code / Codex can be started; API keys are never accepted', async () => {
  const gw = fakeGateway();
  await assert.rejects(() => applySetupStep(gw, { step: 'ai', op: 'login.start', coder: 'aider' }), /Claude Code or Codex/);
  await assert.rejects(() => applySetupStep(gw, { step: 'ai', op: 'key.save', apiKey: 'sk-live-123' }), /Unknown AI step/);
  await assert.rejects(() => applySetupStep(gw, { step: 'channels', op: 'save', token: '123:abc' }), /Open InfiniBot/);
  assert.equal(gw.state.calls.some(([, p]) => JSON.stringify(p).includes('sk-live-123') || JSON.stringify(p).includes('123:abc')), false);
});

test('business on desktop uses business.save; on Cloud the quickstart save', async () => {
  const gw = fakeGateway();
  const r = await applySetupStep(gw, { step: 'business', op: 'save', business: { name: 'Kingly Media', industry: 'Agency', description: 'Short videos', audience: 'Coaches', website: 'https://kingly.example' } });
  assert.equal(r.result.via, 'business.save');
  assert.equal(r.status.steps.find((x) => x.id === 'business').state, 'done');
  assert.match(gw.state.businesses[0].context, /Customers: Coaches/);

  const cloud = fakeGateway({ saas: true });
  const c = await applySetupStep(cloud, { step: 'business', op: 'save', business: { name: 'Cloud Co' } });
  assert.equal(c.result.via, 'saas.onboarding.business.save');
  assert.equal(c.status.cloudOnboardingRequired, true);
  assert.equal(c.status.steps.find((x) => x.id === 'business').state, 'done'); // read back from the tenant's quickstart record
});

test('desktop without the Business pack: the business step is left out (like the InfiniBot quickstart)', async () => {
  const gw = fakeGateway({ noBusinessPack: true });
  const s = await readSetupStatus(gw);
  assert.equal(s.steps.some((x) => x.id === 'business'), false);
  assert.equal(s.left, 2); // ai + goals
});

test('goals keep the rest of the onboarding profile and drop unknown ids', async () => {
  const gw = fakeGateway({ profile: { useCases: [], courses: ['c1'], plugins: ['p1'], agents: [], updatedAt: 1, completedAt: 5 } });
  const r = await applySetupStep(gw, { step: 'goals', op: 'save', useCases: ['business', 'content', 'hacking'] });
  assert.deepEqual(gw.state.profile.useCases, ['business', 'content']);
  assert.deepEqual(gw.state.profile.courses, ['c1']);
  assert.equal(gw.state.profile.completedAt, 5);
  assert.equal(r.status.ready, false); // AI still missing
});

test('two-way sync: a step finished in InfiniBot shows done on the next read', async () => {
  const gw = fakeGateway();
  assert.equal((await readSetupStatus(gw)).steps[0].state, 'todo');
  gw.state.models = 'ready'; // member added a key on InfiniBot's own page
  assert.equal((await readSetupStatus(gw)).steps[0].state, 'done');
});

test('buildSetupSteps: placeholder "New Business" does not count as set up', () => {
  const s = buildSetupSteps({ snapshot: { checks: [] }, coders: null, business: { businesses: [{ id: 'x', name: 'New Business' }], activeId: 'x' }, profile: null });
  assert.equal(s.steps.find((x) => x.id === 'business').state, 'todo');
});

test('sanitizeBusinessInput needs a name and drops non-http websites', () => {
  assert.throws(() => sanitizeBusinessInput({ name: '  ' }), /business name/);
  assert.equal(sanitizeBusinessInput({ name: 'A', website: 'javascript:alert(1)' }).website, '');
});

test('runAction routes setup.* to kv-setup', async () => {
  const gw = fakeGateway();
  const r = await runAction('setup.status', {}, { gw, state: { grantedScopes: ['setup.manage'] }, emit: () => {}, scope: 'setup.manage', policy: { allowedWorkdirs: ['/tmp'] } });
  assert.equal(r.steps.length, 5);
});

test('the local audit log never keeps a sign-in code or business text', () => {
  const a = auditParams('setup.apply', { step: 'ai', op: 'login.submit', sessionId: 'sess_123456', code: 'one-time-code' });
  assert.equal(JSON.stringify(a).includes('one-time-code'), false);
  assert.deepEqual(a, { step: 'ai', op: 'login.submit', coder: undefined });
  assert.equal(JSON.stringify(auditParams('setup.apply', { step: 'business', op: 'save', business: { name: 'Secret Co' } })).includes('Secret Co'), false);
});
