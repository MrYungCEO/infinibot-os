/**
 * Live status for the mobile chat nav rows (sessions drawer, agent contacts)
 * — the twin of the web's nav-status-store.ts + src/shared/chat/nav-status.ts:
 *
 *   waiting  approvals / ask_user / sign-in pending        → pulsing gold badge
 *   typing   the running turn's newest activity is text    → three-dot bubble
 *   working  tools / sub-agents running, or thinking       → gold ring + "Running 2 tools…"
 *   error    the last turn ended in an error               → red dot
 *   idle
 *
 * Derived only from real gateway events (chat / agent / groupchat), seeded on
 * connect from chat.turn.snapshot {} so a reload shows what's mid-turn. Group
 * members run in their own `gcmember-<id>` sessions, so a group row knows
 * WHICH members are typing / working. No timers.
 */
import { useEffect, useSyncExternalStore } from 'react';

import { getPromptState, subscribePrompts } from '../user-input/user-input-store';

// ── pure derivation (mirror of src/shared/chat/nav-status.ts) ──

const SUBAGENT_TOOLS = new Set(['claude_coder', 'codex_coder', 'grok_coder', 'opencode_coder', 'gemini_coder', 'sessions_spawn', 'queue_run', 'goal_run']);

export function openTools(turn) {
  return (turn?.tools || []).filter((t) => !t.endedAt);
}

export function turnActivity(turn) {
  if (!turn) return null;
  const open = openTools(turn);
  if (open.length) {
    const subagents = open.filter((t) => SUBAGENT_TOOLS.has(t.name)).length;
    const label = subagents === open.length
      ? (subagents === 1 ? 'Sub-agent running…' : `${subagents} sub-agents running…`)
      : open.length === 1 ? 'Running a tool…' : `Running ${open.length} tools…`;
    return { kind: 'working', label, toolsRunning: open.length };
  }
  const lastToolAt = Math.max(0, ...(turn.tools || []).map((t) => t.endedAt || 0));
  if (!turn.pending && turn.text && (turn.textAt || 0) >= lastToolAt) return { kind: 'typing', label: 'typing…', toolsRunning: 0 };
  return { kind: 'working', label: turn.pending && !turn.text ? 'Working…' : 'Thinking…', toolsRunning: 0 };
}

function joinNames(names) {
  if (names.length <= 1) return names[0] || '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} +${names.length - 2}`;
}

export function groupActivityLabel(members) {
  const typing = members.filter((m) => m.kind === 'typing').map((m) => m.name);
  const working = members.filter((m) => m.kind === 'working').map((m) => m.name);
  const part = (names, verb) => (names.length ? `${joinNames(names)} ${names.length === 1 ? 'is' : 'are'} ${verb}` : '');
  const t = part(typing, 'typing');
  const w = part(working, 'working');
  if (t && w && typing.length + working.length <= 3) return `${t}, ${w}…`;
  if (t) return `${t}…`;
  return w ? `${w}…` : '';
}

export function deriveNavStatus(input = {}) {
  const unread = Math.max(0, input.unread || 0);
  const members = [];
  for (const m of input.members || []) {
    const a = turnActivity(m.turn);
    if (a) members.push({ agentId: m.agentId, name: m.name, kind: a.kind });
  }
  members.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'typing' ? -1 : 1));
  const base = { unread, members };
  if ((input.waiting || 0) > 0) return { ...base, kind: 'waiting', label: 'Waiting on you', toolsRunning: 0 };
  const own = turnActivity(input.turn);
  if (members.length) {
    return { ...base, kind: members.some((m) => m.kind === 'typing') ? 'typing' : 'working', label: groupActivityLabel(members), toolsRunning: own?.toolsRunning || 0 };
  }
  if (own) return { ...base, ...own };
  if (input.error) return { ...base, kind: 'error', label: 'Last turn failed', toolsRunning: 0 };
  return { ...base, kind: 'idle', label: '', toolsRunning: 0 };
}

export function groupIdOf(key) {
  const m = /^agent:[^:]+:(?:groupchat-|gcmember-)(.+)$/.exec(String(key || '').trim().toLowerCase());
  return m ? m[1] : null;
}

function agentOfKey(key) {
  const m = /^agent:([^:]+):/.exec(key || '');
  return m ? m[1] : null;
}

function restOf(key) {
  const m = /^agent:[^:]+:(.+)$/.exec(String(key || ''));
  return m ? m[1] : String(key || '');
}

/** Same chat (alias vs canonical key). */
export function sameChat(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (restOf(a) !== restOf(b)) return false;
  const x = agentOfKey(a);
  const y = agentOfKey(b);
  return !x || !y || x === y;
}

// ── store ──

const IDLE_MS = 10 * 60_000;
const turns = new Map(); // sessionKey → { runId, text, textAt, tools:[{id,name,endedAt}], updatedAt, pending }
const errors = new Map();
const seenFinals = new Set();
let activeKey = null;
let version = 0;
const listeners = new Set();
let unsubs = [];
let gw = null;
// Read-only handle for e2e / support diagnostics.
if (typeof globalThis !== 'undefined') globalThis.__ibNavStatus = { turns, errors, attached: () => Boolean(gw) };

function bump() {
  version += 1;
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

function findKey(map, key) {
  if (map.has(key)) return key;
  for (const k of map.keys()) if (sameChat(k, key)) return k;
  return null;
}

function getTurn(key, now = Date.now()) {
  const k = findKey(turns, key);
  if (!k) return null;
  const t = turns.get(k);
  if (now - t.updatedAt > (t.pending ? 45_000 : IDLE_MS)) {
    turns.delete(k);
    return null;
  }
  return t;
}

function upsert(key, runId, now) {
  const k = findKey(turns, key);
  const hit = k ? turns.get(k) : null;
  if (hit && (hit.runId === runId || hit.runIds?.includes(runId))) return hit;
  if (hit && k) turns.delete(k);
  const fresh = { runId, runIds: [runId], text: '', textAt: 0, tools: [], updatedAt: now, pending: false };
  turns.set(key, fresh);
  return fresh;
}

function textOf(message) {
  if (!message || typeof message !== 'object') return null;
  if (typeof message.text === 'string') return message.text;
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return null;
  const parts = message.content.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text);
  return parts.length ? parts.join('\n') : null;
}

function clearTurn(key) {
  const k = findKey(turns, key);
  if (k) turns.delete(k);
  return Boolean(k);
}

export function ingestNavChat(p, now = Date.now()) {
  if (!p?.sessionKey) return;
  const key = p.sessionKey;
  if (p.state === 'delta') {
    if (!p.runId) return;
    const t = upsert(key, p.runId, now);
    const text = textOf(p.message);
    // Any new streamed text — also the shorter start of the next assistant
    // message after a tool — means the agent is typing right now.
    if (typeof text === 'string' && text !== t.lastDelta) {
      t.lastDelta = text;
      t.textAt = now;
    }
    if (typeof text === 'string' && text.length > t.text.length) t.text = text;
    t.pending = false;
    t.updatedAt = now;
    const e = findKey(errors, key);
    if (e) errors.delete(e);
    bump();
    return;
  }
  if (p.state !== 'final' && p.state !== 'error' && p.state !== 'aborted') return;
  const id = `${key}|${p.runId || ''}|${p.state}`;
  if (seenFinals.has(id)) return;
  seenFinals.add(id);
  if (seenFinals.size > 300) seenFinals.delete(seenFinals.values().next().value);
  const k = findKey(turns, key);
  if (k && (!p.runId || turns.get(k).runIds.includes(p.runId) || turns.get(k).pending)) turns.delete(k);
  const m = p.message || {};
  const failed = p.state === 'error' || (p.state === 'final' && ((typeof m.errorMessage === 'string' && m.errorMessage.trim()) || m.stopReason === 'error'));
  const offScreen = !/:gcmember-/.test(key) && !(activeKey && sameChat(activeKey, key));
  if (failed && offScreen) errors.set(key, now);
  // A provider failure ends as a message-less final: the error is only in the
  // transcript. Confirm it there (same check the open chat makes).
  else if (p.state === 'final' && !p.message && offScreen && gw?.sendReq) void probeErroredFinal(key);
  bump();
}

function erroredTail(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1, seen = 0; i >= 0 && seen < 12; i--, seen++) {
    const m = list[i];
    if (!m || typeof m !== 'object') continue;
    const role = String(m.role || '').toLowerCase();
    if (role === 'user') return false;
    if (role === 'assistant') return Boolean((typeof m.errorMessage === 'string' && m.errorMessage.trim()) || m.stopReason === 'error');
  }
  return false;
}

async function probeErroredFinal(key) {
  try {
    const res = await gw.sendReq('chat.history', { sessionKey: key, limit: 4 });
    if ((activeKey && sameChat(activeKey, key)) || getTurn(key)) return;
    if (erroredTail(res?.messages)) {
      errors.set(key, Date.now());
      bump();
    }
  } catch {
    /* best-effort */
  }
}

export function ingestNavAgent(p, now = Date.now()) {
  if (!p?.sessionKey || !p.runId) return;
  const data = p.data || {};
  const phase = typeof data.phase === 'string' ? data.phase : '';
  if (p.stream === 'lifecycle') {
    if (phase === 'start') {
      if (!getTurn(p.sessionKey, now)) {
        upsert(p.sessionKey, p.runId, now);
        bump();
      }
    } else if (phase === 'end' || phase === 'error') {
      const k = findKey(turns, p.sessionKey);
      const t = k ? turns.get(k) : null;
      if (t && t.runIds[0] === p.runId) {
        turns.delete(k);
        bump();
      }
    }
    return;
  }
  if (p.stream !== 'tool' && p.stream !== 'tool_status') return;
  const id = typeof data.toolCallId === 'string' ? data.toolCallId : '';
  if (!id) return;
  const t = getTurn(p.sessionKey, now) || upsert(p.sessionKey, p.runId, now);
  if (!t.runIds.includes(p.runId)) t.runIds.push(p.runId);
  let tool = t.tools.find((x) => x.id === id);
  if (!tool) {
    tool = { id, name: typeof data.name === 'string' ? data.name : 'tool', endedAt: 0 };
    t.tools.push(tool);
    if (t.tools.length > 50) t.tools.splice(0, t.tools.length - 50);
  }
  if (phase === 'result') tool.endedAt = now;
  t.pending = false;
  t.updatedAt = now;
  bump();
}

export function ingestNavGroup(e, now = Date.now()) {
  if (!e?.groupKey) return;
  const gid = groupIdOf(e.groupKey);
  if (e.type === 'turn.start' && e.memberKey) {
    if (!getTurn(e.memberKey, now)) {
      const t = upsert(e.memberKey, e.runId || `group:${now}`, now);
      t.pending = true;
      bump();
    }
  } else if (e.type === 'turn.end') {
    let changed = false;
    for (const k of [...turns.keys()]) {
      if (/:gcmember-/.test(k) && groupIdOf(k) === gid && agentOfKey(k) === e.agentId) changed = clearTurn(k) || changed;
    }
    if (e.ok === false && !(activeKey && sameChat(activeKey, e.groupKey))) {
      errors.set(e.groupKey, now);
      changed = true;
    }
    if (changed) bump();
  } else if (e.type === 'round.end') {
    let changed = false;
    for (const k of [...turns.keys()]) if (/:gcmember-/.test(k) && groupIdOf(k) === gid) changed = clearTurn(k) || changed;
    if (changed) bump();
  }
}

/** chat.turn.snapshot {} after (re)connect: what is mid-turn right now. */
export function seedNavSnapshot(res, now = Date.now()) {
  for (const s of res?.turns || []) {
    if (!s?.sessionKey || !s.runId) continue;
    const t = upsert(s.sessionKey, s.runId, s.startedAt || now);
    if (typeof s.text === 'string' && s.text.length > t.text.length) {
      t.text = s.text;
      t.textAt = s.updatedAt || now;
    }
    for (const tool of s.tools || []) {
      if (!t.tools.some((x) => x.id === tool.toolCallId)) t.tools.push({ id: tool.toolCallId, name: tool.name, endedAt: tool.endedAt || 0 });
    }
    t.updatedAt = now;
  }
  for (const key of res?.running || []) {
    if (!getTurn(key, now)) {
      const t = upsert(key, `pending:${key}`, now);
      t.pending = true;
    }
  }
  bump();
}

export function setNavActiveKey(key) {
  activeKey = key || null;
  if (!key) return;
  const e = findKey(errors, key);
  if (e) {
    errors.delete(e);
    bump();
  }
}

function waitingFor(key) {
  const s = getPromptState();
  const gid = groupIdOf(key);
  const match = (k) => k && (sameChat(k, key) || (gid && groupIdOf(k) === gid));
  return (s.pending || []).filter((r) => match(r.requester?.sessionKey)).length
    + (s.approvals || []).filter((a) => match(a.requester?.sessionKey || a.sessionKey)).length;
}

/** Live status of one nav row. opts: { nameOf(agentId), unread, running }. */
export function navStatusFor(key, opts = {}, now = Date.now()) {
  const gid = /:groupchat-/.test(key || '') ? groupIdOf(key) : null;
  const members = gid
    ? [...turns.keys()]
      .filter((k) => /:gcmember-/.test(k) && groupIdOf(k) === gid && getTurn(k, now))
      .map((k) => {
        const agentId = agentOfKey(k) || 'agent';
        return { agentId, name: opts.nameOf ? opts.nameOf(agentId) : agentId, turn: getTurn(k, now) };
      })
    : [];
  let turn = getTurn(key, now);
  if (!turn && opts.running) turn = { pending: true };
  return deriveNavStatus({ turn, members, waiting: waitingFor(key), error: Boolean(findKey(errors, key)), unread: opts.unread || 0 });
}

let promptsHooked = false;

function subscribe(fn) {
  if (!promptsHooked) {
    promptsHooked = true;
    subscribePrompts(bump); // ask_user / approvals change "waiting on you"
  }
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Re-render when any nav status changes (one version counter for the whole list). */
export function useNavStatusVersion() {
  return useSyncExternalStore(subscribe, () => version);
}

/** Non-React subscription (tests / other stores). */
export function subscribeNavStatus(fn) {
  return subscribe(fn);
}

export function attachNavStatusGateway(gateway) {
  for (const u of unsubs) {
    try { u(); } catch { /* ignore */ }
  }
  unsubs = [];
  gw = gateway && typeof gateway.subscribeEvent === 'function' ? gateway : null;
  if (!gw) return;
  unsubs.push(gw.subscribeEvent('chat', (p) => ingestNavChat(p)));
  unsubs.push(gw.subscribeEvent('agent', (p) => ingestNavAgent(p)));
  unsubs.push(gw.subscribeEvent('groupchat', (p) => ingestNavGroup(p)));
  if (typeof gw.sendReq === 'function') {
    Promise.resolve(gw.sendReq('chat.turn.snapshot', {}))
      .then((res) => seedNavSnapshot(res))
      .catch(() => { /* older gateway / member connection */ });
  }
}

/** Mount once on the chat screen. */
export function useNavStatusGateway(gateway, key) {
  const status = gateway?.status;
  useEffect(() => {
    if (status !== 'connected') return undefined;
    attachNavStatusGateway(gateway);
    return () => attachNavStatusGateway(null);
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setNavActiveKey(key);
  }, [key]);
}

/** Tests only. */
export function __resetNavStatusForTests() {
  turns.clear();
  errors.clear();
  seenFinals.clear();
  activeKey = null;
  version = 0;
  listeners.clear();
  unsubs = [];
  gw = null;
}
