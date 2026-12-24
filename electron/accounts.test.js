import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createAccountsManager, writeGatewayAccountCache, planOfToken, isWorkspaceRequest } = require('./accounts');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const entToken = (plan, sub) => `${b64({ alg: 'EdDSA' })}.${b64({ sub, ent: { plan } })}.sig`;

// A fake OS keychain: proves secrets are never written in the clear when one exists.
const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.concat([Buffer.from('ENC:'), Buffer.from(s).map((c) => c ^ 0x5a)]),
  decryptString: (b) => Buffer.from(b.slice(4)).map((c) => c ^ 0x5a).toString(),
};

let tmp;
let stateDir;
let active; // what the gateway's account-entitlements.json holds
let notified;
let browserSessions; // partition → signed-in user (or null)
let cloudPlans; // userId → plan

function makeManager(extra = {}) {
  return createAccountsManager({
    dir: path.join(tmp, 'accounts'),
    cloudUrl: 'https://cloud.test',
    safeStorage: fakeSafeStorage,
    sleep: async () => {},
    probeTimeoutMs: 50,
    signInTimeoutMs: 50,
    openWindow: (partition) => {
      let destroyed = false;
      return {
        loadURL: async () => {},
        executeJavaScript: async () => {
          const who = browserSessions.get(partition);
          if (who === undefined) return { state: 'loading' };
          if (who === null) return { state: 'signed-out' };
          return { state: 'signed-in', jwt: `clerk-${who.userId}`, ...who };
        },
        close: () => { destroyed = true; },
        isDestroyed: () => destroyed,
      };
    },
    clearPartition: async (p) => { browserSessions.delete(p); },
    fetchImpl: async (url, init) => {
      expect(url).toBe('https://cloud.test/api/me/entitlements/token');
      const userId = String(init.headers.authorization).replace('Bearer clerk-', '');
      const plan = cloudPlans.get(userId);
      if (!plan) return new Response('{"error":"Session token is invalid"}', { status: 401 });
      return new Response(JSON.stringify({ ok: true, token: entToken(plan, userId) }), { status: 200 });
    },
    writeActiveToken: (t) => {
      active = t;
      writeGatewayAccountCache(stateDir, t, 'https://cloud.test');
    },
    notify: async () => { notified += 1; },
    ...extra,
  });
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-accounts-'));
  stateDir = path.join(tmp, 'state');
  active = undefined;
  notified = 0;
  browserSessions = new Map();
  cloudPlans = new Map([['u_pro', 'pro'], ['u_free', 'free'], ['u_agency', 'agency']]);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('desktop accounts', () => {
  it('add → token stored encrypted per account → active token written for the gateway', async () => {
    const m2 = makeManagerSigningIn([{ userId: 'u_pro', email: 'pro@example.com', name: 'Pro Person' }]);
    const r = await m2.add();
    expect(r.ok).toBe(true);
    expect(r.account).toMatchObject({ email: 'pro@example.com', plan: 'pro', active: true });
    expect(planOfToken(active)).toBe('pro');
    const cache = JSON.parse(fs.readFileSync(path.join(stateDir, 'account-entitlements.json'), 'utf8'));
    expect(cache).toMatchObject({ version: 1, session: null, source: 'desktop-accounts' });
    expect(planOfToken(cache.token)).toBe('pro');
    expect(fs.statSync(path.join(stateDir, 'account-entitlements.json')).mode & 0o777).toBe(0o600);
    // secret file is encrypted (no token in the clear), one per account
    const secrets = fs.readdirSync(path.join(tmp, 'accounts')).filter((f) => f.endsWith('.secret'));
    expect(secrets).toHaveLength(1);
    const raw = fs.readFileSync(path.join(tmp, 'accounts', secrets[0]));
    expect(raw.slice(0, 4).toString()).toBe('ENC:');
    expect(raw.toString()).not.toContain(active);
    expect(fs.statSync(path.join(tmp, 'accounts', secrets[0])).mode & 0o777).toBe(0o600);
    expect(notified).toBeGreaterThan(0);
  });

  it('two accounts: one-click switch swaps the gateway token instantly (no restart), sign out falls back', async () => {
    const m = makeManagerSigningIn([
      { userId: 'u_pro', email: 'pro@example.com' },
      { userId: 'u_free', email: 'free@example.com' },
    ]);
    const a = await m.add();
    const b = await m.add();
    expect(a.ok && b.ok).toBe(true);
    expect(m.list().accounts.map((x) => x.email)).toEqual(['pro@example.com', 'free@example.com']);
    expect(planOfToken(active)).toBe('free'); // newest added is active
    const before = notified;
    const sw = await m.switchTo(a.account.id);
    expect(sw.ok).toBe(true);
    expect(planOfToken(active)).toBe('pro');
    expect(notified).toBeGreaterThan(before);
    expect(m.list().activeId).toBe(a.account.id);
    const out = await m.signOut(a.account.id);
    expect(out.ok).toBe(true);
    expect(m.list().accounts.map((x) => x.email)).toEqual(['free@example.com']);
    expect(planOfToken(active)).toBe('free');
    await m.signOut();
    expect(m.list()).toEqual({ activeId: null, accounts: [] });
    expect(active).toBeNull();
  });

  it('refresh picks up an upgrade (free → pro) without re-signing in', async () => {
    const m = makeManagerSigningIn([{ userId: 'u_free', email: 'up@example.com' }]);
    await m.add();
    expect(planOfToken(active)).toBe('free');
    cloudPlans.set('u_free', 'pro'); // Whop webhook upgraded the member
    const r = await m.refresh();
    expect(r).toMatchObject({ ok: true, plan: 'pro' });
    expect(planOfToken(active)).toBe('pro');
  });

  it('refresh while signed out on Cloud keeps the saved plan and reports it', async () => {
    const m = makeManagerSigningIn([{ userId: 'u_pro', email: 'pro@example.com' }]);
    const a = await m.add();
    browserSessions.set(m._partitionOf(a.account.id), null);
    for (const k of browserSessions.keys()) browserSessions.set(k, null);
    const r = await m.refresh();
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Signed out/);
    expect(planOfToken(active)).toBe('pro');
    expect(m.list().accounts[0].error).toMatch(/Signed out/);
  });

  it('the same person signing in twice reuses one entry', async () => {
    const m = makeManagerSigningIn([
      { userId: 'u_pro', email: 'pro@example.com' },
      { userId: 'u_pro', email: 'pro@example.com' },
    ]);
    await m.add();
    await m.add();
    expect(m.list().accounts).toHaveLength(1);
  });

  it('a closed sign-in window adds nothing', async () => {
    const m = makeManager({
      openWindow: () => ({
        loadURL: async () => {},
        executeJavaScript: async () => ({ state: 'loading' }),
        close: () => {},
        isDestroyed: () => true,
      }),
    });
    const r = await m.add();
    expect(r).toMatchObject({ ok: false, error: 'Sign-in window closed' });
    expect(m.list().accounts).toHaveLength(0);
  });

  it('focus refresh is throttled', async () => {
    let t = 1_000_000;
    const m = makeManagerSigningIn([{ userId: 'u_pro', email: 'pro@example.com' }], { now: () => t });
    await m.add();
    expect(m.refreshOnFocus()).not.toBeNull();
    t += 1000;
    expect(m.refreshOnFocus()).toBeNull();
    t += 11 * 60_000;
    expect(m.refreshOnFocus()).not.toBeNull();
  });
});

// openWindow that signs in the queued users, one per new partition.
function makeManagerSigningIn(queue, extra = {}) {
  const pending = [...queue];
  const signedPartitions = new Map();
  return makeManager({
    ...extra,
    openWindow: (partition, opts) => {
      if (opts && opts.show && !signedPartitions.has(partition)) {
        const who = pending.shift();
        signedPartitions.set(partition, who);
        browserSessions.set(partition, who);
      }
      let destroyed = false;
      return {
        loadURL: async () => {},
        executeJavaScript: async () => {
          const who = browserSessions.get(partition);
          if (who === undefined) return { state: 'loading' };
          if (who === null) return { state: 'signed-out' };
          return { state: 'signed-in', jwt: `clerk-${who.userId}`, ...who };
        },
        close: () => { destroyed = true; },
        isDestroyed: () => destroyed,
      };
    },
  });
}

// 2026-12-14 P0 "updating wiped my agents / group chats": the sign-in window
// loaded the full Cloud workspace (cloud.infinibotos.com/app/), whose agents and
// group chats look exactly like this computer's. It must stay sign-in only.
describe('sign-in windows never show a Cloud workspace', () => {
  it('blocks the fleet orchestrator and every gateway WebSocket, allows sign-in', () => {
    expect(isWorkspaceRequest('https://cloud.infinibotos.com/fleet/resolve')).toBe(true);
    expect(isWorkspaceRequest('https://orch.example.fly.dev/fleet/resolve')).toBe(true);
    expect(isWorkspaceRequest('https://cloud.infinibotos.com/api/fleet/resolve')).toBe(true);
    expect(isWorkspaceRequest('wss://t-abc.fly.dev/')).toBe(true);
    expect(isWorkspaceRequest('https://t-abc.fly.dev/', 'webSocket')).toBe(true);
    expect(isWorkspaceRequest('https://cloud.infinibotos.com/app/')).toBe(false);
    expect(isWorkspaceRequest('https://clerk.kinglyvault.com/v1/client?_clerk_js_version=5')).toBe(false);
    expect(isWorkspaceRequest('https://accounts.kinglyvault.com/sign-in')).toBe(false);
    expect(isWorkspaceRequest('https://cloud.infinibotos.com/api/me/entitlements/token')).toBe(false);
    expect(isWorkspaceRequest('not a url')).toBe(false);
  });

  it('hides the window the moment the sign-in is seen (before the plan check), then closes it', async () => {
    const events = [];
    const m = makeManager({
      openWindow: (partition) => {
        browserSessions.set(partition, { userId: 'u_pro', email: 'pro@x.test' });
        let destroyed = false;
        return {
          loadURL: async () => {},
          hide: () => events.push('hide'),
          executeJavaScript: async () => ({ state: 'signed-in', jwt: 'clerk-u_pro', userId: 'u_pro', email: 'pro@x.test' }),
          close: () => { events.push('close'); destroyed = true; },
          isDestroyed: () => destroyed,
        };
      },
      fetchImpl: async () => {
        events.push('mint');
        return new Response(JSON.stringify({ ok: true, token: entToken('pro', 'u_pro') }), { status: 200 });
      },
    });
    const r = await m.add();
    expect(r.ok).toBe(true);
    expect(events).toEqual(['hide', 'mint', 'close']);
  });

  it('signing in never touches the local data folder (only account-entitlements.json)', async () => {
    fs.mkdirSync(path.join(stateDir, 'agents', 'alpha-scout', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(stateDir, 'infinibot.json'), '{"agents":{"list":[{"id":"main"},{"id":"alpha-scout"}]}}');
    fs.writeFileSync(path.join(stateDir, 'agents', 'alpha-scout', 'sessions', 'sessions.json'), '{"agent:main:groupchat-abc":{}}');
    const before = fs.readdirSync(stateDir).sort();
    const m = makeManagerSigningIn([{ userId: 'u_pro', email: 'pro@x.test' }]);
    expect((await m.add()).ok).toBe(true);
    expect(fs.readdirSync(stateDir).sort()).toEqual([...before, 'account-entitlements.json'].sort());
    expect(fs.readFileSync(path.join(stateDir, 'infinibot.json'), 'utf8')).toContain('alpha-scout');
    expect(fs.readFileSync(path.join(stateDir, 'agents', 'alpha-scout', 'sessions', 'sessions.json'), 'utf8')).toContain('groupchat-abc');
  });
});
