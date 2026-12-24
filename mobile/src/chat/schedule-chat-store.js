/**
 * schedule-chat-store — mobile twin of the web's ui/src/ui/schedules/store.ts:
 * the schedule proposals (schedule_propose) and schedule cards (schedule_show)
 * agents put in a chat. One module-level store: attachScheduleGateway() on
 * every (re)connect reloads them with schedule_chat.list and keeps them live
 * from schedule_chat.requested / schedule_chat.resolved. Confirm / decline go
 * through schedule_chat.confirm / schedule_chat.cancel — the same RPCs as the
 * web modal, so a proposal answered on one device closes on every other.
 *
 * The pure parts (parseRecord, applyRecord, recordsForSession) are unit-tested
 * in src/__tests__/chat-parity.test.js.
 */
import { sameChatSession } from '../user-input/user-input-model';

const REQUESTED = 'schedule_chat.requested';
const RESOLVED = 'schedule_chat.resolved';
const KEEP = 200;

export function initialScheduleState() {
  return { records: [], busyId: null, error: null, supported: null };
}

function isRecord(v) {
  return Boolean(v && typeof v === 'object' && typeof v.id === 'string'
    && (v.kind === 'proposal' || v.kind === 'card') && typeof v.title === 'string');
}

export function parseScheduleRecord(payload) {
  const rec = payload && typeof payload === 'object' ? (payload.record ?? payload) : null;
  return isRecord(rec) ? rec : null;
}

/** Insert / replace a record (pure). */
export function applyScheduleRecord(state, rec) {
  const records = [...state.records.filter((r) => r.id !== rec.id), rec]
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    .slice(-KEEP);
  return { ...state, records };
}

/** This chat's cards + proposals, oldest first; pending ones always kept (pure). */
export function scheduleRecordsForSession(state, sessionKey, limit = 3, now = Date.now()) {
  if (!sessionKey) return [];
  const mine = state.records.filter((r) => sameChatSession(r.requester?.sessionKey, sessionKey));
  const live = (r) => r.status === 'pending' && (!r.expiresAt || r.expiresAt > now);
  const pending = mine.filter(live);
  const rest = mine.filter((r) => !live(r)).slice(-Math.max(0, limit - pending.length));
  return [...rest, ...pending].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

/** A short human line for a record's status (pure). */
export function scheduleStatusLabel(rec, now = Date.now()) {
  if (rec.kind === 'card') return `${rec.entries?.length || 0} schedule${rec.entries?.length === 1 ? '' : 's'}`;
  if (rec.status === 'pending' && rec.expiresAt && rec.expiresAt <= now) return 'Expired';
  switch (rec.status) {
    case 'pending': return rec.action === 'delete' ? 'Waiting for you — delete' : rec.action === 'update' ? 'Waiting for you — change' : 'Waiting for you';
    case 'confirmed': return rec.result?.edited ? 'Saved (edited)' : 'Saved';
    case 'cancelled': return 'Declined';
    case 'expired': return 'Expired';
    case 'failed': return rec.result?.error ? `Failed: ${rec.result.error}` : 'Failed';
    default: return rec.status || '';
  }
}

/** Plain label for a proposal's draft cadence (pure; the web adds a live preview). */
export function draftCadenceLabel(cadence) {
  if (!cadence || typeof cadence !== 'object') return '';
  if (cadence.kind === 'every') {
    const min = Math.round((cadence.everyMs || 0) / 60000);
    if (min >= 60 && min % 60 === 0) return `Every ${min / 60} hour${min === 60 ? '' : 's'}`;
    return `Every ${min} minute${min === 1 ? '' : 's'}`;
  }
  if (cadence.kind === 'at') {
    try { return `Once · ${new Date(cadence.atMs).toLocaleString()}`; } catch { return 'Once'; }
  }
  if (cadence.kind === 'cron') return `Cron ${cadence.expr}${cadence.tz ? ` (${cadence.tz})` : ''}`;
  return '';
}

/** What the scheduled thing does (pure). */
export function draftTargetLabel(target) {
  if (!target || typeof target !== 'object') return '';
  if (target.kind === 'workflow') return `Runs workflow ${target.workflowName || target.workflowId}`;
  if (target.kind === 'reminder') return `Reminder: ${target.text}`;
  if (target.kind === 'prompt') return `Asks ${target.agentId || 'the agent'}: ${target.message}`;
  return '';
}

// ── store ────────────────────────────────────────────────────────────────

let state = initialScheduleState();
let gw = null;
let unsubs = [];
const listeners = new Set();

function set(next) {
  state = next;
  for (const l of listeners) {
    try { l(); } catch { /* listener errors must not break the store */ }
  }
}

export function getScheduleState() { return state; }

export function subscribeSchedule(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function friendly(err) {
  return String(err?.message || err || '').replace(/^Error:\s*/, '') || 'Something went wrong.';
}

export async function loadScheduleRecords() {
  if (!gw?.sendReq) return state;
  try {
    const res = await gw.sendReq('schedule_chat.list', { status: 'all', limit: KEEP });
    const records = (res?.records || []).filter(isRecord).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    set({ ...state, records, supported: true });
  } catch {
    set({ ...state, supported: false });
  }
  return state;
}

/** Wire (or re-wire) the store to the gateway; call on every connect. */
export function attachScheduleGateway(gateway) {
  for (const u of unsubs) { try { u(); } catch { /* ignore */ } }
  unsubs = [];
  gw = gateway || null;
  if (!gw || gw.status !== 'connected' || typeof gw.subscribeEvent !== 'function') return;
  const onRecord = (payload) => {
    const rec = parseScheduleRecord(payload);
    if (rec) set(applyScheduleRecord(state, rec));
  };
  unsubs.push(gw.subscribeEvent(REQUESTED, onRecord));
  unsubs.push(gw.subscribeEvent(RESOLVED, onRecord));
  loadScheduleRecords();
}

async function act(id, method, params) {
  if (!gw?.sendReq) {
    set({ ...state, error: 'Not connected to InfiniBot.' });
    return false;
  }
  set({ ...state, busyId: id, error: null });
  try {
    const res = await gw.sendReq(method, params);
    if (res?.ok === false) {
      set({ ...state, busyId: null, error: res.error || 'Could not save the schedule.' });
      return false;
    }
    const rec = parseScheduleRecord(res?.record ?? res);
    set({ ...(rec ? applyScheduleRecord(state, rec) : state), busyId: null });
    return true;
  } catch (err) {
    set({ ...state, busyId: null, error: friendly(err) });
    return false;
  }
}

export function confirmSchedule(id) {
  return act(id, 'schedule_chat.confirm', { id });
}

export function declineSchedule(id) {
  return act(id, 'schedule_chat.cancel', { id, reason: 'declined by the user' });
}

export function clearScheduleError() {
  set({ ...state, error: null });
}

export function __resetScheduleStoreForTests() {
  state = initialScheduleState();
  gw = null;
  unsubs = [];
  listeners.clear();
}
