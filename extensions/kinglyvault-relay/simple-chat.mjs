// Simple-mode chat parity for KinglyVault's AI Chat (/ai-chat).
//
// KinglyVault shows the SAME pinned contacts and the SAME persistent gateway
// sessions as this InfiniBot's simple-mode sidebar, read + written through the
// relay. Nothing here is new authority: every call is a read of the pinned
// contacts / chat sessions, or a chat turn in one of the user's own chat
// sessions, and the relay already requires the "chat" scope for all of them.
//
// Wire format (rides on actions KV's relay already accepts, so no KV server
// deploy is needed):
//   agents.list               → result.simpleChat = { contacts, sessions, … }
//   cli.sessions.history      id "cs_ib<24 hex>"  → that gateway session's history
//                             id "cs_ibav<8 hex>{1,4}" → contact avatars (data URLs)
//   chat.send                 threadId "ib-<rest>" → turn in agent:<agentId>:<rest>
//   cli.sessions.history      result.pending  → open ask_user / request_secret for that chat
//   cli.sessions.send         id "cs_ibq<24 hex>" → answer one (user-input-relay.mjs)
//
// No gaps: a KV-sent message is a normal user turn on the session (the KV
// context envelope is hidden on both sides). Until the agent run writes it to
// the transcript, history returns it from `inflight`, and after the turn the
// relay checks the transcript and appends it if the run never did.
//
// Only chat sessions are reachable: `contact`, `webchat-…`, `quick-chat`,
// `cmo-chat` (the same set the simple-mode Chats list shows, minus group chats).

import { createHash } from 'node:crypto';

import { extractChoices } from './chat-choices.mjs';
import { pendingForSession } from './user-input-relay.mjs';

export const IB_THREAD_PREFIX = 'ib-';
export const IB_SESSION_ALIAS_PREFIX = 'cs_ib';
export const IB_AVATAR_ALIAS_PREFIX = 'cs_ibav';
const CHAT_PREFIXES = ['webchat-', 'quick-chat', 'cmo-chat'];
const REST_RE = /^(contact|quick-chat|cmo-chat|webchat-[a-z0-9]{1,40})$/;
const AGENT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SESSIONS_PER_AGENT = 40;
const RESULT_BUDGET = 52_000;
const AVATAR_MAX = 50_000;

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');

/** Stable short id KV uses for a gateway session (cli.sessions.history id). */
export function sessionAlias(key) {
  return `${IB_SESSION_ALIAS_PREFIX}${sha(`ibkey:${key}`).slice(0, 24)}`;
}

/** 8-hex digest of an avatar URL: KV caches by it and fetches only new ones. */
export function avatarDigest(url) {
  return url ? sha(`ibav:${url}`).slice(0, 8) : null;
}

export function isSessionAlias(id) {
  return typeof id === 'string' && /^cs_ib[0-9a-f]{24}$/.test(id);
}

export function isAvatarAlias(id) {
  return typeof id === 'string' && /^cs_ibav(?:[0-9a-f]{8}){1,4}$/.test(id);
}

/** agent:<id>:<rest> → { agentId, rest } when it is a reachable chat session, else null. */
export function parseChatKey(key) {
  const m = /^agent:([^:]+):(.+)$/.exec(String(key || ''));
  if (!m || !AGENT_RE.test(m[1]) || !REST_RE.test(m[2])) return null;
  return { agentId: m[1], rest: m[2] };
}

/** chat.send threadId "ib-<rest>" → the gateway session key, else null (normal KV thread). */
export function keyForIbThread(agentId, threadId) {
  if (typeof threadId !== 'string' || !threadId.startsWith(IB_THREAD_PREFIX)) return null;
  const rest = threadId.slice(IB_THREAD_PREFIX.length);
  if (!AGENT_RE.test(String(agentId || '')) || !REST_RE.test(rest)) {
    throw new Error('That InfiniBot chat id is not valid.');
  }
  return `agent:${agentId}:${rest}`;
}

const RAW_ID_RE = /^(webchat|agent)[:-]|^g-agent-|^(?=[a-z]*\d)[a-z0-9]{8,}$/;

function cleanText(s) {
  return String(s || '')
    .replace(/\[message_id:[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Same rules as the simple-mode sidebar's sessionTitle() (chat-sessions.ts). */
export function titleFor(row) {
  const label = cleanText(row.label);
  if (label && !RAW_ID_RE.test(label)) return label;
  for (const raw of [row.derivedTitle, row.displayName]) {
    const t = cleanText(raw);
    if (!t || RAW_ID_RE.test(t)) continue;
    const words = t.split(' ');
    return words.length <= 8 && t.length <= 60 ? t : `${words.slice(0, 6).join(' ')}…`;
  }
  const prev = cleanText(row.lastMessagePreview);
  if (prev) {
    const words = prev.split(' ');
    return words.length <= 6 ? prev : `${words.slice(0, 6).join(' ')}…`;
  }
  return 'New chat';
}

const TOOL_TEXT_MAX = 1200;
const isToolCallItem = (c) => !!c && ['toolcall', 'tool_call', 'tooluse', 'tool_use'].includes(String(c.type ?? '').toLowerCase());
const isToolResultMsg = (m) => {
  const role = String(m?.role ?? '').toLowerCase();
  return role === 'toolresult' || role === 'tool_result' || role === 'tool' || (typeof m?.toolCallId === 'string' && role !== 'assistant' && role !== 'user');
};
const clip = (t, n = TOOL_TEXT_MAX) => (t.length > n ? `${t.slice(0, n)}…` : t);
function argsText(a) {
  if (a == null) return '';
  if (typeof a === 'string') return clip(a);
  try {
    return clip(JSON.stringify(a, null, 2));
  } catch {
    return '';
  }
}
function resultText(m) {
  if (typeof m?.content === 'string') return m.content;
  if (Array.isArray(m?.content)) return m.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).filter(Boolean).join('\n');
  return typeof m?.text === 'string' ? m.text : '';
}

// Any whitespace between the parts: stored transcripts can have the newlines collapsed to spaces.
const KV_ENVELOPE_RE = /^\[KinglyVault context\][\s\S]*?\s\[Message\]\s+([\s\S]*)$/;

/** What the member typed: the KV context envelope removed (same rule as InfiniBot's chat UI). */
export function stripKvEnvelope(text) {
  const env = KV_ENVELOPE_RE.exec(String(text ?? ''));
  return env ? env[1].trim() : String(text ?? '');
}

/** The message text a chat turn carries for the member's text + optional KV context. */
export function kvEnvelope(message, context) {
  return context ? `[KinglyVault context]\n${context}\n\n[Message]\n${message}` : message;
}

/**
 * One chat.history message → { role, text, at, tools?, choices? }. `tools`
 * lists the assistant's tool calls (name, input, output preview) so KV can draw
 * the same tool cards InfiniBot's chat shows; `results` maps toolCallId →
 * result message. `choices` = the quick-reply buttons InfiniBot's chat shows.
 */
export function messageView(m, results = null) {
  if (!m || typeof m !== 'object') return null;
  const role = m.role === 'user' || m.role === 'assistant' ? m.role : null;
  if (!role) return null;
  let text = '';
  if (typeof m.content === 'string') text = m.content;
  else if (Array.isArray(m.content)) text = m.content.filter((c) => c && c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('');
  else if (typeof m.text === 'string') text = m.text;
  text = text.replace(/\[message_id:[^\]]*\]/g, '').trim();
  // KV-sent turns carry a context envelope: show only what the member typed.
  if (role === 'user') text = stripKvEnvelope(text);
  let choices = null;
  if (role === 'assistant') ({ text, choices } = extractChoices(text));
  const resultMap = results instanceof Map ? results : null;
  const tools = role === 'assistant' && Array.isArray(m.content)
    ? m.content.filter(isToolCallItem).map((c) => {
        const id = String(c.id ?? c.toolCallId ?? '');
        const r = id && resultMap ? resultMap.get(id) : undefined;
        return {
          id,
          name: String(c.name ?? 'tool'),
          args: argsText(c.arguments ?? c.args ?? c.input),
          ...(r ? { result: clip(resultText(r)), ...(r.isError === true ? { isError: true } : {}) } : {}),
        };
      })
    : [];
  if (!text && !tools.length && !choices) return null;
  const at = typeof m.timestamp === 'number' ? m.timestamp : typeof m.timestamp === 'string' ? Date.parse(m.timestamp) || null : null;
  return { role, text: text.length > 8000 ? `${text.slice(0, 8000)}…` : text, at, ...(tools.length ? { tools } : {}), ...(choices ? { choices } : {}) };
}

/** chat.history messages → views, with each tool call's result attached. */
export function historyViews(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const results = new Map();
  for (const m of list) if (isToolResultMsg(m) && typeof m.toolCallId === 'string') results.set(m.toolCallId, m);
  return list.map((m) => messageView(m, results)).filter(Boolean);
}

// ── KV-sent user lines not yet in the transcript ─────────────────────────────

const INFLIGHT_TTL_MS = 15 * 60_000;
let inflight = new Map(); // sessionKey → [{ id, text, at }]

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** The relay sent `text` into `sessionKey`: history shows it until the transcript does. */
export function noteSent(sessionKey, id, text, at = Date.now()) {
  const list = (inflight.get(sessionKey) ?? []).filter((e) => at - e.at < INFLIGHT_TTL_MS);
  list.push({ id, text: norm(text), at });
  inflight.set(sessionKey, list.slice(-10));
}

export function forgetSent(sessionKey, id) {
  const list = (inflight.get(sessionKey) ?? []).filter((e) => e.id !== id);
  if (list.length) inflight.set(sessionKey, list);
  else inflight.delete(sessionKey);
}

/** A user line with this text at/after `since` (5 s clock slack). */
function hasUserLine(views, text, since) {
  const want = norm(text);
  return views.some((v) => v.role === 'user' && norm(v.text) === want && (v.at == null || since == null || v.at >= since - 5_000));
}

/** History + the KV-sent user lines the transcript does not have yet (in send order). */
export function mergeInflight(sessionKey, views, now = Date.now()) {
  const list = (inflight.get(sessionKey) ?? []).filter((e) => now - e.at < INFLIGHT_TTL_MS);
  if (!list.length) return views;
  const missing = list.filter((e) => !hasUserLine(views, e.text, e.at));
  if (!missing.length) return views;
  return [...views, ...missing.map((e) => ({ role: 'user', text: e.text, at: e.at, pending: true }))].sort(
    (a, b) => (a.at ?? 0) - (b.at ?? 0),
  );
}

/**
 * After a KV turn: make sure the member's line is in the transcript. Runs the
 * agent normally writes it; if this one did not (or the turn failed before it
 * started), it is appended as a plain user message (chat.send passive: no
 * second agent turn). Returns "present" | "appended" | "failed".
 */
export async function ensureUserLine(gw, sessionKey, { message, text, sentAt }) {
  try {
    const res = await gw.request('chat.history', { sessionKey, limit: 40 }, { timeoutMs: 20_000 });
    const views = historyViews(res?.messages);
    if (hasUserLine(views, text, sentAt)) return 'present';
    await gw.request('chat.send', { sessionKey, message, passive: true, deliver: false, idempotencyKey: `kv-user-${sentAt}-${sha(message).slice(0, 12)}` }, { timeoutMs: 20_000 });
    return 'appended';
  } catch {
    return 'failed';
  }
}

/** Keep the newest entries that fit the relay's result cap. */
export function fitHistory(list, budget = RESULT_BUDGET) {
  let out = list;
  while (out.length > 1 && JSON.stringify(out).length > budget) out = out.slice(Math.max(1, Math.ceil(out.length * 0.1)));
  return out;
}

async function listSessions(gw) {
  const base = { limit: 400, includeDerivedTitles: true, includeLastMessage: true };
  let res = await gw.request('sessions.list', { ...base, sessionPrefixes: CHAT_PREFIXES }, { timeoutMs: 30_000 }).catch(() => null);
  if (!res) res = await gw.request('sessions.list', { ...base, limit: 1000 }, { timeoutMs: 30_000 });
  return Array.isArray(res?.sessions) ? res.sessions : [];
}

let aliasCache = new Map();
let avatarCache = new Map();

/**
 * The simple-mode sidebar's data: pinned contacts (order, names, avatar
 * digests, live state) and each pinned agent's chat sessions, newest first.
 */
export async function readSimpleChat(gw) {
  const [contactsRes, rows] = await Promise.all([
    gw.request('agentContacts.list', {}, { timeoutMs: 30_000 }),
    listSessions(gw).catch(() => []),
  ]);
  const catalog = new Map((Array.isArray(contactsRes?.catalog) ? contactsRes.catalog : []).map((a) => [a.id, a]));
  const defaultAgentId = [...catalog.values()].find((a) => a.category === 'main')?.id ?? 'main';
  const nextAvatars = new Map();
  const contacts = (Array.isArray(contactsRes?.contacts) ? contactsRes.contacts : []).map((c) => {
    const cat = catalog.get(c.agentId);
    const url = typeof cat?.avatarUrl === 'string' && /^(data:image\/|https:\/\/)/.test(cat.avatarUrl) ? cat.avatarUrl : null;
    const digest = url && url.length <= AVATAR_MAX ? avatarDigest(url) : null;
    if (digest) nextAvatars.set(digest, { agentId: c.agentId, url });
    return {
      agentId: c.agentId,
      name: (c.label && String(c.label).trim()) || c.name || cat?.name || c.agentId,
      ...(cat?.emoji ? { emoji: cat.emoji } : {}),
      ...(digest ? { avatar: digest } : {}),
      // https avatars are small enough to inline.
      ...(url && url.startsWith('https://') ? { avatarUrl: url } : {}),
      isDefault: c.agentId === defaultAgentId,
      category: cat?.category ?? 'custom',
      available: c.available !== false,
      working: !!c.working,
      unread: Number(c.unread) || 0,
      updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : null,
      preview: cleanText(c.lastMessagePreview).slice(0, 140) || null,
      sessionKey: c.sessionKey || `agent:${c.agentId}:contact`,
      alias: sessionAlias(c.sessionKey || `agent:${c.agentId}:contact`),
      thread: `${IB_THREAD_PREFIX}contact`,
    };
  });
  avatarCache = nextAvatars;
  const pinned = new Set(contacts.map((c) => c.agentId));
  const perAgent = new Map();
  const nextAliases = new Map(contacts.map((c) => [c.alias, c.sessionKey]));
  for (const r of rows) {
    const p = parseChatKey(r?.key);
    if (!p || p.rest === 'contact' || !pinned.has(p.agentId)) continue;
    const list = perAgent.get(p.agentId) ?? [];
    if (list.length >= SESSIONS_PER_AGENT) continue;
    const alias = sessionAlias(r.key);
    nextAliases.set(alias, r.key);
    list.push({
      key: r.key,
      agentId: p.agentId,
      alias,
      thread: `${IB_THREAD_PREFIX}${p.rest}`,
      title: titleFor(r),
      updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : null,
      pinned: !!r.pinned,
    });
    perAgent.set(p.agentId, list);
  }
  aliasCache = nextAliases;
  let sessions = [...perAgent.values()].flat().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const out = () => ({ version: 1, defaultAgentId, contacts, sessions, at: Date.now() });
  // Stay inside the relay's 60k result cap: drop the oldest sessions first.
  while (sessions.length && JSON.stringify(out()).length > RESULT_BUDGET) sessions = sessions.slice(0, Math.floor(sessions.length * 0.85));
  return out();
}

async function resolveAlias(gw, alias) {
  if (aliasCache.has(alias)) return aliasCache.get(alias);
  await readSimpleChat(gw);
  return aliasCache.get(alias) ?? null;
}

/**
 * cli.sessions.history for a cs_ib… alias: that gateway session's messages,
 * plus the open questions / secret requests for it (`pending`).
 */
export async function simpleChatHistory(gw, alias, limit = 200) {
  const key = await resolveAlias(gw, alias);
  if (!key || !parseChatKey(key)) throw new Error('No such chat on this InfiniBot.');
  const [res, pending] = await Promise.all([
    gw.request('chat.history', { sessionKey: key, limit: Math.min(Math.max(Number(limit) || 200, 1), 300) }, { timeoutMs: 45_000 }),
    pendingForSession(gw, key).catch(() => []),
  ]);
  const all = mergeInflight(key, historyViews(res?.messages));
  const pendingBudget = JSON.stringify(pending).length;
  const history = fitHistory(all, RESULT_BUDGET - pendingBudget);
  return { key, history, pending, truncated: history.length < all.length, total: typeof res?.total === 'number' ? res.total : all.length };
}

/** The gateway session key behind a cs_ib… alias, when it is a reachable chat. */
export async function keyForAlias(gw, alias) {
  const key = await resolveAlias(gw, alias);
  return key && parseChatKey(key) ? key : null;
}

/** Is this a session KV's AI Chat may reach (pinned contact chat sessions)? */
export function isReachableChatKey(key) {
  return !!parseChatKey(key);
}

/** cli.sessions.history for a cs_ibav… alias: avatar data URLs that fit one result. */
export async function simpleChatAvatars(gw, alias) {
  const want = (alias.slice(IB_AVATAR_ALIAS_PREFIX.length).match(/[0-9a-f]{8}/g) || []).slice(0, 4);
  if (want.some((d) => !avatarCache.has(d))) await readSimpleChat(gw);
  const avatars = {};
  const missing = [];
  let size = 0;
  for (const d of want) {
    const hit = avatarCache.get(d);
    if (!hit) continue;
    if (size + hit.url.length > RESULT_BUDGET && size > 0) {
      missing.push(d);
      continue;
    }
    avatars[d] = hit.url;
    size += hit.url.length;
  }
  return { avatars, more: missing };
}

/** Tests only. */
export function resetSimpleChatCaches() {
  aliasCache = new Map();
  avatarCache = new Map();
  inflight = new Map();
}
