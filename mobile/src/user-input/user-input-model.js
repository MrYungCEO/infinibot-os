/**
 * Agent → user prompts on mobile: user-input requests (secret / question,
 * server: src/user-input/registry.ts) and approvals (approvals.* — exec
 * approvals are mirrored into that registry too). Pure functions only; the
 * gateway wiring lives in user-input-store.js. Mirrors the web store
 * (ui/src/ui/user-input/store.ts) so both surfaces agree.
 *
 * Secrets: nothing here ever holds a secret value. The modal keeps it in its
 * own TextInput state until it is sent once with user_input.provide_secret.
 */

export const SETUP_MODEL_PATH = '/setup?step=model';

export function initialPromptState() {
  return { pending: [], approvals: [], focusId: null, dismissed: [], busy: false, error: null, check: null, supported: null };
}

const KINDS = new Set(['question', 'secret']);

export function parseRecord(payload) {
  const rec = payload && typeof payload === 'object' && payload.record && !payload.id ? payload.record : payload;
  if (!rec || typeof rec !== 'object') return null;
  if (typeof rec.id !== 'string' || !KINDS.has(rec.kind) || typeof rec.status !== 'string') return null;
  return {
    ...rec,
    title: typeof rec.title === 'string' ? rec.title : '',
    prompt: typeof rec.prompt === 'string' ? rec.prompt : '',
    requester: rec.requester && typeof rec.requester === 'object' ? rec.requester : { agentId: null, sessionKey: null, label: null, channel: null },
  };
}

/** Insert / update / drop one request (resolved or expired ones leave). Pure. */
export function applyRecord(state, rec, now = Date.now()) {
  const open = rec.status === 'pending' && !(typeof rec.expiresAt === 'number' && rec.expiresAt <= now);
  const rest = state.pending.filter((r) => r.id !== rec.id);
  const pending = open ? [...rest, rec].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)) : rest;
  const gone = !open;
  return {
    ...state,
    pending,
    focusId: gone && state.focusId === rec.id ? null : state.focusId,
    dismissed: gone ? state.dismissed.filter((id) => id !== rec.id) : state.dismissed,
    check: gone && state.check?.id === rec.id ? null : state.check,
  };
}

/** user_input.list response → state (keeps focus / dismissals of still-open ones). Pure. */
export function applyList(state, res, now = Date.now()) {
  const list = Array.isArray(res?.requests) ? res.requests : [];
  let next = { ...state, pending: [], supported: true };
  for (const raw of list) {
    const rec = parseRecord(raw);
    if (rec) next = applyRecord(next, rec, now);
  }
  const ids = new Set(next.pending.map((r) => r.id));
  return {
    ...next,
    focusId: state.focusId && (ids.has(state.focusId) || !state.pending.length) ? state.focusId : null,
    dismissed: state.dismissed.filter((id) => ids.has(id)),
  };
}

// ── approvals (approvals.list / approval.requested / approval.resolved) ──

export function parseApproval(payload) {
  const a = payload && typeof payload === 'object' && !payload.id ? payload.record || payload.request || payload : payload;
  if (!a || typeof a !== 'object' || typeof a.id !== 'string') return null;
  return {
    id: a.id,
    title: typeof a.title === 'string' && a.title ? a.title : 'Approval needed',
    summary: typeof a.summary === 'string' ? a.summary : '',
    details: typeof a.details === 'string' ? a.details : '',
    risk: typeof a.risk === 'string' ? a.risk : 'medium',
    source: typeof a.source === 'string' ? a.source : '',
    status: typeof a.status === 'string' ? a.status : 'pending',
    options: approvalOptions(a.options),
    requester: a.requester && typeof a.requester === 'object' ? a.requester : { agentId: null, sessionKey: null, label: null },
    createdAt: typeof a.requestedAt === 'number' ? a.requestedAt : typeof a.createdAt === 'number' ? a.createdAt : 0,
    expiresAt: typeof a.expiresAt === 'number' ? a.expiresAt : null,
  };
}

const APPROVAL_ACTIONS = ['approve', 'approve-always', 'deny', 'redirect'];
export const APPROVAL_LABELS = { approve: 'Approve', 'approve-always': 'Always allow', deny: 'Deny', redirect: 'Redirect' };

export function approvalOptions(raw) {
  const list = Array.isArray(raw) ? raw.filter((o) => APPROVAL_ACTIONS.includes(o)) : [];
  return list.length ? list : ['approve', 'deny'];
}

export function applyApproval(state, a, now = Date.now()) {
  const open = a.status === 'pending' && !(typeof a.expiresAt === 'number' && a.expiresAt <= now);
  const rest = state.approvals.filter((x) => x.id !== a.id);
  const approvals = open ? [...rest, a].sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0)) : rest;
  return {
    ...state,
    approvals,
    focusId: !open && state.focusId === a.id ? null : state.focusId,
    dismissed: open ? state.dismissed : state.dismissed.filter((id) => id !== a.id),
  };
}

export function applyApprovalList(state, res, now = Date.now()) {
  const list = Array.isArray(res?.requests) ? res.requests : Array.isArray(res?.approvals) ? res.approvals : Array.isArray(res) ? res : [];
  let next = { ...state, approvals: [] };
  for (const raw of list) {
    const a = parseApproval(raw);
    if (a) next = applyApproval(next, a, now);
  }
  return next;
}

/** approval.resolved / exec.approval.resolved carry only an id (+ decision). */
export function dropApproval(state, id) {
  if (!id) return state;
  return applyApproval(state, { id, status: 'resolved' });
}

// ── what the modal shows ──

/** Every open prompt, oldest first: { kind:'question'|'secret'|'approval', id, item }. */
export function openPrompts(state) {
  const rows = [
    ...state.pending.map((r) => ({ kind: r.kind, id: r.id, at: r.createdAt || 0, item: r })),
    ...state.approvals.map((a) => ({ kind: 'approval', id: a.id, at: a.createdAt || 0, item: a })),
  ];
  return rows.sort((a, b) => a.at - b.at);
}

/** The prompt the modal shows: the focused one, else the oldest not dismissed ("Later"). Pure. */
export function activePrompt(state) {
  // The Approvals inbox shows every approval with its own buttons; don't pop
  // the same request over it as a sheet (questions / secrets still pop).
  const rows = state.approvalsInboxOpen
    ? openPrompts(state).filter((r) => r.kind !== 'approval')
    : openPrompts(state);
  if (state.focusId) {
    const f = rows.find((r) => r.id === state.focusId);
    if (f) return f;
  }
  return rows.find((r) => !state.dismissed.includes(r.id)) || null;
}

export function focusPrompt(state, id) {
  return { ...state, focusId: id || null, dismissed: id ? state.dismissed.filter((x) => x !== id) : state.dismissed, error: null };
}

export function dismissPrompt(state, id) {
  if (!id) return state;
  return {
    ...state,
    focusId: state.focusId === id ? null : state.focusId,
    dismissed: state.dismissed.includes(id) ? state.dismissed : [...state.dismissed, id],
    error: null,
    check: state.check?.id === id ? null : state.check,
  };
}

// ── session matching (chat chip) ──

function splitSessionKey(key) {
  const m = /^agent:([^:]+):(.+)$/.exec(String(key));
  return m ? { agentId: m[1], rest: m[2] } : { agentId: null, rest: String(key) };
}

/**
 * Same chat thread? A CLI-routed or agent turn reports the canonical
 * `agent:<id>:<rest>` key while the chat may hold the bare alias `<rest>`.
 */
export function sameChatSession(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const x = splitSessionKey(a);
  const y = splitSessionKey(b);
  if (x.rest !== y.rest) return false;
  return !x.agentId || !y.agentId || x.agentId === y.agentId;
}

/** Open prompts asked from this chat session (the inline chip). Pure. */
export function promptsForSession(state, sessionKey) {
  if (!sessionKey) return [];
  return openPrompts(state).filter((p) => sameChatSession(p.item.requester?.sessionKey, sessionKey));
}

/** Group chat: prompts asked by any member turn (agent:<id>:gcmember-<gid>) or the group itself. Pure. */
export function promptsForGroup(state, groupId) {
  if (!groupId) return [];
  const tails = [`gcmember-${groupId}`, `groupchat-${groupId}`];
  return openPrompts(state).filter((p) => {
    const k = String(p.item.requester?.sessionKey || '');
    return tails.some((t) => k === t || k.endsWith(`:${t}`));
  });
}

/** The open QUESTIONS for this chat (group-aware) — rendered as inline cards. Pure. */
export function inlineQuestions(state, { sessionKey, groupId } = {}) {
  const rows = groupId ? promptsForGroup(state, groupId) : promptsForSession(state, sessionKey);
  return rows.filter((r) => r.kind === 'question');
}

/** The answer an inline card sends: its picks, plus the "Other" text when allowed. Pure. */
export function finalAnswer(q, answer, other) {
  const o = String(other || '').trim();
  if (q?.allowOther && o) return q.type === 'multi' ? [...(Array.isArray(answer) ? answer : []), o] : o;
  return answer;
}

// ── question / secret helpers ──

export function defaultAnswer(q) {
  if (!q) return '';
  if (q.type === 'multi') return Array.isArray(q.default) ? q.default : q.default ? [q.default] : [];
  if (q.type === 'confirm') return q.default === 'yes' || q.default === 'no' ? q.default : '';
  return typeof q.default === 'string' ? q.default : '';
}

export function answerReady(q, answer) {
  if (!q) return false;
  if (q.type === 'multi') return Array.isArray(answer) && answer.length > 0;
  return typeof answer === 'string' && answer.trim().length > 0;
}

export function toggleMulti(answer, value) {
  const cur = Array.isArray(answer) ? answer : [];
  return cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
}

export function questionOptions(q) {
  if (q?.type === 'confirm') return [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }];
  return Array.isArray(q?.options) ? q.options.filter((o) => o && typeof o.value === 'string') : [];
}

/** Where a secret will be stored — shown in the modal before Store. Pure. */
export function storageLabel(spec, agentId) {
  if (!spec) return '';
  if (spec.target === 'provider') {
    return `Saved as the ${spec.provider || 'provider'} API key (auth profile ${spec.provider || 'provider'}:default), the same place Setup › AI brain uses.`;
  }
  const who = agentId || 'this agent';
  const env = spec.envVar ? ` and exposed to ${who}'s tools as ${spec.envVar}` : '';
  return `Saved encrypted in ${who}'s secret store as "${spec.name || 'secret'}"${env}. The agent only gets a reference, never the value.`;
}

/** https only — the modal's "Get a key" link. */
export function safeHelpUrl(url) {
  return typeof url === 'string' && /^https:\/\/[^\s]+$/i.test(url) ? url : null;
}

export function checkMessage(res) {
  const ok = res?.ok === true;
  if (ok) return { ok, message: `Key works${typeof res.modelCount === 'number' ? ` — ${res.modelCount} models available` : ''}.` };
  if (/unknown provider/i.test(String(res?.error || ''))) return { ok, message: 'No live check for this provider — it will be saved as typed.' };
  return { ok, message: res?.error || 'The provider rejected this key.' };
}

// ── missing API key → where to set it ──

/**
 * A missing / rejected key message (agent error or reply) → the action the
 * chat offers: open Setup › AI brain, or ask for the key right here.
 */
export function missingKeyAction(text) {
  const s = String(text || '');
  const m = /No API key found for provider "([^"]+)"/i.exec(s) || /API key (?:not set|missing) for ([\w.-]+)/i.exec(s);
  if (!m && !/setup\?step=model/i.test(s)) return null;
  return { provider: m ? m[1] : null, link: SETUP_MODEL_PATH, label: m ? `Set the ${m[1]} API key` : 'Open Setup › AI brain' };
}

// ── deep link: /chat?input=<id> ──

export function inputIdFromParams(params) {
  const id = params && typeof params.input === 'string' ? params.input.trim() : '';
  return /^[\w-]{4,128}$/.test(id) ? id : null;
}
