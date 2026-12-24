'use strict';
/**
 * Saved InfiniBot accounts + one-click switching for the desktop app.
 *
 * Each account signs in once (InfiniBot Cloud sign-in, the KinglyVault account)
 * inside its OWN persistent browser partition, so several accounts stay signed
 * in side by side. What the gateway needs is the Cloud-signed entitlement token
 * (POST /api/me/entitlements/token, EdDSA, 14 days): it is stored per account in
 * secure storage (Electron safeStorage → OS keychain / DPAPI / libsecret; a 0600
 * file only where no keyring exists) and the ACTIVE account's token is written to
 * <state>/account-entitlements.json, the file the gateway's plan resolver reads
 * on every call. Switching therefore needs no gateway or app restart: write the
 * file, ask the gateway to re-check (account.plan.refresh), and the plan-gated UI
 * re-renders.
 *
 * Refresh: on launch, on window focus (throttled), after checkout and from the
 * "Refresh plan" action, a hidden window on the account's partition asks Clerk
 * for a fresh session token and mints a new entitlement token.
 *
 * Pure-ish: every Electron / network dependency is injected so the unit tests
 * drive the whole flow without a display.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const INDEX_FILE = 'accounts.json';
const PROBE_TIMEOUT_MS = 25_000;
const SIGN_IN_TIMEOUT_MS = 15 * 60_000;
const FOCUS_REFRESH_MIN_MS = 10 * 60_000;

// Runs inside the Cloud page: the signed-in Clerk session, if any.
const CLERK_PROBE = `(async () => {
  const c = window.Clerk;
  if (!c || !c.loaded) return { state: 'loading' };
  if (!c.session || !c.user) return { state: 'signed-out' };
  const jwt = await c.session.getToken();
  if (!jwt) return { state: 'loading' };
  const u = c.user;
  return {
    state: 'signed-in',
    jwt,
    userId: u.id || null,
    email: (u.primaryEmailAddress && u.primaryEmailAddress.emailAddress) || null,
    name: u.fullName || u.firstName || null,
    avatarUrl: u.imageUrl || null,
  };
})()`;

// The sign-in / plan-check windows load the Cloud site only to read the Clerk
// session. They must NEVER open the member's Cloud workspace (its agents and
// group chats look exactly like this computer's and were mistaken for the
// desktop's own data after 2026.12.13). Every request that boots or talks to a
// Cloud workspace — the fleet orchestrator (/fleet/*) and gateway WebSockets —
// is cancelled in those windows' sessions (main.js openWindow).
function isWorkspaceRequest(url, resourceType) {
  if (resourceType === 'webSocket') return true;
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol === 'ws:' || u.protocol === 'wss:') return true;
  return /(^|\/)fleet\//.test(u.pathname);
}

function decodeJwtPayload(token) {
  try {
    const part = String(token).split('.')[1];
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function planOfToken(token) {
  const p = decodeJwtPayload(token);
  const plan = p && p.ent && typeof p.ent.plan === 'string' ? p.ent.plan : null;
  return plan;
}

function createAccountsManager(deps) {
  const {
    dir, // where accounts.json + <id>.secret live (userData/accounts)
    cloudUrl = 'https://cloud.infinibotos.com',
    safeStorage = null,
    fetchImpl = globalThis.fetch,
    // (partition, { show }) → { loadURL, executeJavaScript, close, isDestroyed, onClosed(cb) }
    openWindow,
    // (partition) → Promise<void>: wipe that account's cookies / storage
    clearPartition = async () => {},
    // (token | null) → void: write the gateway's account-entitlements.json
    writeActiveToken,
    // () → Promise<void>: tell the gateway + renderers the plan may have changed
    notify = async () => {},
    log = () => {},
    now = () => Date.now(),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    probeTimeoutMs = PROBE_TIMEOUT_MS,
    signInTimeoutMs = SIGN_IN_TIMEOUT_MS,
  } = deps;
  const base = String(cloudUrl).replace(/\/+$/, '');

  // ── storage ────────────────────────────────────────────────────
  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  function readIndex() {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, INDEX_FILE), 'utf8'));
      return {
        version: 1,
        activeId: typeof raw.activeId === 'string' ? raw.activeId : null,
        accounts: Array.isArray(raw.accounts) ? raw.accounts.filter((a) => a && typeof a.id === 'string') : [],
      };
    } catch {
      return { version: 1, activeId: null, accounts: [] };
    }
  }
  function writeIndex(idx) {
    ensureDir();
    const file = path.join(dir, INDEX_FILE);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(idx, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  const secretPath = (id) => path.join(dir, `${id.replace(/[^a-zA-Z0-9_-]/g, '')}.secret`);
  function writeSecret(id, data) {
    ensureDir();
    const json = JSON.stringify(data);
    let buf;
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      buf = safeStorage.encryptString(json);
    } else {
      buf = Buffer.from(JSON.stringify({ __plain: true, ...data }), 'utf8');
    }
    fs.writeFileSync(secretPath(id), buf, { mode: 0o600 });
  }
  function readSecret(id) {
    let buf;
    try {
      buf = fs.readFileSync(secretPath(id));
    } catch {
      return null;
    }
    if (buf.slice(0, 1).toString('utf8') === '{') {
      try {
        const o = JSON.parse(buf.toString('utf8'));
        if (o && o.__plain) {
          const { __plain, ...rest } = o;
          return rest;
        }
      } catch {/* fall through */}
    }
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      try {
        return JSON.parse(safeStorage.decryptString(buf));
      } catch {
        return null;
      }
    }
    return null;
  }
  const partitionOf = (id) => `persist:ib-account-${id}`;

  function publicView() {
    const idx = readIndex();
    return {
      activeId: idx.activeId,
      accounts: idx.accounts.map((a) => ({
        id: a.id,
        email: a.email || null,
        name: a.name || null,
        avatarUrl: a.avatarUrl || null,
        plan: a.plan || null,
        lastRefreshAt: a.lastRefreshAt || null,
        error: a.error || null,
        active: a.id === idx.activeId,
      })),
    };
  }

  function patchAccount(id, patch) {
    const idx = readIndex();
    const i = idx.accounts.findIndex((a) => a.id === id);
    if (i < 0) return null;
    idx.accounts[i] = { ...idx.accounts[i], ...patch };
    writeIndex(idx);
    return idx.accounts[i];
  }

  async function applyActive() {
    const idx = readIndex();
    const token = idx.activeId ? readSecret(idx.activeId)?.token ?? null : null;
    writeActiveToken(token);
    await notify();
  }

  // ── Cloud calls ────────────────────────────────────────────────
  async function mint(jwt) {
    const res = await fetchImpl(`${base}/api/me/entitlements/token`, {
      method: 'POST',
      headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
      body: '{}',
    });
    let body = null;
    try { body = await res.json(); } catch {/* non-json */}
    if (!res.ok || !body || typeof body.token !== 'string') {
      const msg = (body && (body.error || body.message)) || `HTTP ${res.status}`;
      const err = new Error(`InfiniBot Cloud refused the plan check: ${msg}`);
      err.status = res.status;
      throw err;
    }
    return body.token;
  }

  async function probeUntil(win, { timeoutMs, wantSignedIn = true }) {
    const deadline = now() + timeoutMs;
    let last = { state: 'loading' };
    while (now() < deadline) {
      if (win.isDestroyed()) return { state: 'closed' };
      try {
        last = (await win.executeJavaScript(CLERK_PROBE)) || { state: 'loading' };
      } catch {
        last = { state: 'loading' };
      }
      if (last.state === 'signed-in') return last;
      if (!wantSignedIn && last.state === 'signed-out') return last;
      await sleep(1000);
    }
    return last.state === 'signed-in' ? last : { state: last.state === 'signed-out' ? 'signed-out' : 'timeout' };
  }

  // ── actions ────────────────────────────────────────────────────
  let adding = null;
  /** Open the sign-in window for a NEW account; resolves once it is saved + active. */
  function add() {
    if (adding) return adding;
    adding = (async () => {
      const id = crypto.randomBytes(6).toString('hex');
      const partition = partitionOf(id);
      const win = openWindow(partition, { show: true, title: 'Sign in to InfiniBot — your data stays on this computer' });
      try {
        await win.loadURL(`${base}/app/`).catch(() => {});
        const who = await probeUntil(win, { timeoutMs: signInTimeoutMs });
        // Signed in: the window has done its job; never leave a Cloud page on screen.
        if (who.state === 'signed-in') { try { if (win.hide && !win.isDestroyed()) win.hide(); } catch {/* closed */} }
        if (who.state !== 'signed-in') {
          await clearPartition(partition).catch(() => {});
          return { ok: false, error: who.state === 'closed' ? 'Sign-in window closed' : 'Sign-in timed out' };
        }
        const idx = readIndex();
        // Same person signed in again: reuse that entry instead of a duplicate.
        const dup = idx.accounts.find((a) => (who.userId && a.userId === who.userId) || (who.email && a.email === who.email));
        const token = await mint(who.jwt);
        const targetId = dup ? dup.id : id;
        if (dup) await clearPartition(partitionOf(dup.id)).catch(() => {});
        writeSecret(targetId, { token });
        const entry = {
          id: targetId,
          userId: who.userId,
          email: who.email,
          name: who.name,
          avatarUrl: who.avatarUrl,
          plan: planOfToken(token),
          addedAt: dup ? dup.addedAt : now(),
          lastRefreshAt: now(),
          error: null,
          partition: dup ? partition : partition,
        };
        idx.accounts = dup ? idx.accounts.map((a) => (a.id === dup.id ? { ...a, ...entry } : a)) : [...idx.accounts, entry];
        idx.activeId = targetId;
        writeIndex(idx);
        await applyActive();
        log(`accounts: added ${who.email || targetId} (${entry.plan || 'free'})`);
        return { ok: true, account: publicView().accounts.find((a) => a.id === targetId) };
      } catch (err) {
        await clearPartition(partition).catch(() => {});
        return { ok: false, error: String(err && err.message ? err.message : err) };
      } finally {
        try { if (!win.isDestroyed()) win.close(); } catch {/* closed */}
        adding = null;
      }
    })();
    return adding;
  }

  const refreshing = new Map();
  /** Re-mint the entitlement token for one account (default: the active one). */
  function refresh(id) {
    const idx = readIndex();
    const target = id || idx.activeId;
    if (!target) return Promise.resolve({ ok: false, error: 'No account signed in' });
    if (refreshing.has(target)) return refreshing.get(target);
    const p = (async () => {
      const acct = idx.accounts.find((a) => a.id === target);
      if (!acct) return { ok: false, error: 'Unknown account' };
      const win = openWindow(acct.partition || partitionOf(target), { show: false });
      try {
        await win.loadURL(`${base}/app/`).catch(() => {});
        const who = await probeUntil(win, { timeoutMs: probeTimeoutMs, wantSignedIn: false });
        if (who.state !== 'signed-in') {
          const error = who.state === 'signed-out'
            ? 'Signed out on InfiniBot Cloud. Sign in again to keep your plan.'
            : 'Could not reach InfiniBot Cloud. Your saved plan keeps working offline.';
          patchAccount(target, { error });
          if (target === readIndex().activeId) await notify();
          return { ok: false, error };
        }
        const token = await mint(who.jwt);
        writeSecret(target, { token });
        patchAccount(target, {
          plan: planOfToken(token),
          email: who.email || acct.email,
          name: who.name || acct.name,
          avatarUrl: who.avatarUrl || acct.avatarUrl,
          lastRefreshAt: now(),
          error: null,
        });
        if (target === readIndex().activeId) await applyActive();
        return { ok: true, plan: planOfToken(token) };
      } catch (err) {
        const error = String(err && err.message ? err.message : err);
        patchAccount(target, { error });
        return { ok: false, error };
      } finally {
        try { if (!win.isDestroyed()) win.close(); } catch {/* closed */}
        refreshing.delete(target);
      }
    })();
    refreshing.set(target, p);
    return p;
  }

  let lastFocusRefresh = 0;
  /** Window focus: refresh at most every 10 minutes. */
  function refreshOnFocus() {
    if (now() - lastFocusRefresh < FOCUS_REFRESH_MIN_MS) return null;
    if (!readIndex().activeId) return null;
    lastFocusRefresh = now();
    return refresh();
  }

  /** Make `id` the active account. Instant (its saved token), then a background re-check. */
  async function switchTo(id) {
    const idx = readIndex();
    if (!idx.accounts.some((a) => a.id === id)) return { ok: false, error: 'Unknown account' };
    idx.activeId = id;
    writeIndex(idx);
    await applyActive();
    void refresh(id);
    return { ok: true, ...publicView() };
  }

  /** Forget an account on this computer: its token, its browser session, its entry. */
  async function signOut(id) {
    const idx = readIndex();
    const target = id || idx.activeId;
    const acct = idx.accounts.find((a) => a.id === target);
    if (!acct) return { ok: false, error: 'Unknown account' };
    try { fs.rmSync(secretPath(target), { force: true }); } catch {/* gone */}
    await clearPartition(acct.partition || partitionOf(target)).catch(() => {});
    idx.accounts = idx.accounts.filter((a) => a.id !== target);
    if (idx.activeId === target) idx.activeId = idx.accounts[0] ? idx.accounts[0].id : null;
    writeIndex(idx);
    await applyActive();
    return { ok: true, ...publicView() };
  }

  return {
    list: publicView,
    add,
    refresh,
    refreshOnFocus,
    switchTo,
    signOut,
    applyActive,
    // exposed for tests
    _readSecret: readSecret,
    _partitionOf: partitionOf,
  };
}

/** The gateway's account cache file (src/license/account-entitlements.ts AccountCacheFile). */
function writeGatewayAccountCache(stateDir, token, cloudUrl) {
  const file = path.join(stateDir, 'account-entitlements.json');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  const data = {
    version: 1,
    token: token || null,
    // The desktop shell refreshes the token itself (per-account sessions), so the
    // gateway must not try to with a stale session.
    session: null,
    cloudUrl: cloudUrl || null,
    rev: null,
    verifiedAt: token ? Date.now() : null,
    lastRefreshAt: token ? Date.now() : null,
    lastError: null,
    source: 'desktop-accounts',
  };
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = {
  createAccountsManager,
  isWorkspaceRequest,
  writeGatewayAccountCache,
  planOfToken,
  CLERK_PROBE,
  FOCUS_REFRESH_MIN_MS,
};
