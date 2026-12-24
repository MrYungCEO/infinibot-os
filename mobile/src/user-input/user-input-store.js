/**
 * Mobile store for agent → user prompts (user-input requests + approvals).
 * One module-level store (like the web's ui/src/ui/user-input/store.ts):
 * attachPromptGateway(gateway) on every (re)connect reloads the open ones with
 * user_input.list / approvals.list and keeps them in sync with the
 * user_input.* / approval.* / exec.approval.* events, so a reload, reconnect
 * or gateway restart never loses a request. Works the same whatever answers
 * on the other end (API agent, Claude Code, Codex, Gemini, OpenCode — they all
 * reach these through the gateway / InfiniBot MCP tools).
 *
 * Secrets: provideSecret() sends the value once and keeps nothing; never log it.
 */
import {
  applyApproval,
  applyApprovalList,
  applyList,
  applyRecord,
  checkMessage,
  dismissPrompt,
  dropApproval,
  focusPrompt,
  initialPromptState,
  parseApproval,
  parseRecord,
} from './user-input-model';

let state = initialPromptState();
let gw = null;
let unsubs = [];
const listeners = new Set();

function set(next) {
  state = next;
  for (const l of listeners) {
    try { l(); } catch { /* a listener must not break the store */ }
  }
}

export function getPromptState() {
  return state;
}

export function subscribePrompts(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function friendly(err) {
  return String(err?.message || err || '').replace(/^Error:\s*/, '') || 'Something went wrong.';
}

async function call(method, params) {
  if (!gw?.sendReq) throw new Error('Not connected to InfiniBot.');
  return gw.sendReq(method, params);
}

/** Reload the open requests + approvals (on connect / reconnect / manual refresh). */
export async function refreshPrompts() {
  if (!gw?.sendReq) return;
  try {
    set(applyList(state, await call('user_input.list', { status: 'pending' })));
  } catch (err) {
    // An older gateway has no user_input.* — keep approvals working.
    if (/unknown method|not found|unsupported/i.test(String(err?.message || ''))) set({ ...state, supported: false });
  }
  try {
    set(applyApprovalList(state, await call('approvals.list', { status: 'pending', limit: 100 })));
  } catch {
    /* approvals are optional on old gateways */
  }
}

/**
 * Wire (or re-wire) the store to the app's gateway. Safe to call on every
 * render: it only re-subscribes when the gateway object or its status changes.
 */
export function attachPromptGateway(gateway) {
  for (const u of unsubs) { try { u(); } catch { /* ignore */ } }
  unsubs = [];
  gw = gateway || null;
  if (!gw || gw.status !== 'connected' || typeof gw.subscribeEvent !== 'function') return;
  const on = (event, fn) => unsubs.push(gw.subscribeEvent(event, fn));
  const onRecord = (payload) => {
    const rec = parseRecord(payload);
    if (rec) set(applyRecord(state, rec));
  };
  on('user_input.requested', onRecord);
  on('user_input.resolved', onRecord);
  on('approval.requested', (p) => {
    const a = parseApproval(p);
    if (a) set(applyApproval(state, a));
  });
  on('approval.resolved', (p) => {
    const a = parseApproval(p);
    if (a) set(applyApproval(state, { ...a, status: a.status === 'pending' ? 'resolved' : a.status }));
  });
  // Exec approvals are mirrored into approvals.* with the same id; this just
  // closes the card fast when the exec side resolves first.
  on('exec.approval.resolved', (p) => set(dropApproval(state, p?.id)));
  refreshPrompts();
}

/** The Approvals screen is visible: approvals stay out of the global sheet. */
export function setApprovalsInboxOpen(open) {
  if (Boolean(state.approvalsInboxOpen) === Boolean(open)) return;
  set({ ...state, approvalsInboxOpen: Boolean(open) });
}

export function focusRequest(id) {
  set(focusPrompt(state, id));
}

/** "Later": hide the modal for this one; the chat chip keeps it reachable. */
export function laterRequest(id) {
  set(dismissPrompt(state, id));
}

async function run(fn) {
  set({ ...state, busy: true, error: null });
  try {
    const out = await fn();
    set({ ...state, busy: false });
    return out;
  } catch (err) {
    set({ ...state, busy: false, error: friendly(err) });
    return null;
  }
}

export async function answerRequest(id, answer) {
  const rec = parseRecord(await run(() => call('user_input.answer', { id, answer })));
  if (rec) set(applyRecord(state, rec));
  return Boolean(rec);
}

export async function declineRequest(id) {
  const rec = parseRecord(await run(() => call('user_input.cancel', { id, reason: 'declined by the user' })));
  if (rec) set(applyRecord(state, rec));
  return Boolean(rec);
}

/** Send the secret once. The caller clears its input whatever the outcome. */
export async function provideSecret(id, value, validate) {
  const res = await run(() => call('user_input.provide_secret', { id, value, ...(typeof validate === 'boolean' ? { validate } : {}) }));
  if (!res) return false;
  if (res.ok === false) {
    const message = res.error || 'That key was rejected.';
    set({ ...state, error: message, check: { id, ok: false, message } });
    return false;
  }
  const rec = parseRecord(res.record);
  if (rec) set(applyRecord(state, rec));
  return true;
}

/** Setup's "Check key" (quickstart.providers.validate) — nothing is stored. */
export async function checkProviderKey(id, provider, value) {
  const res = await run(() => call('quickstart.providers.validate', { provider, apiKey: value }));
  if (!res) return false;
  const { ok, message } = checkMessage(res);
  set({ ...state, check: { id, ok, message } });
  return ok;
}

export async function resolveApproval(id, action, note) {
  const res = await run(() => call('approvals.resolve', { id, action, ...(note ? { note } : {}) }));
  if (res == null) return false;
  set(dropApproval(state, id));
  return true;
}

/** For tests. */
export function _resetPromptStore() {
  state = initialPromptState();
  gw = null;
  unsubs = [];
  listeners.clear();
}
