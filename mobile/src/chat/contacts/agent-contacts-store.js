/**
 * agent-contacts-store — the mobile twin of the web's AgentContactsController
 * (ui/src/ui/chat/agent-contacts-store.ts). The pinned list lives on the
 * gateway (agentContacts.*) so the web sidebar and the phone show the same
 * agents; each contact chats in ONE stable session, `agent:<id>:contact`.
 *
 * One in-memory copy for the app: optimistic pin / unpin / read, refreshed
 * on `agentContacts.changed` (other devices), live "working" dots from chat /
 * agent lifecycle events. The grouping / search / diff helpers are the web's
 * own (compiled into lib/chat/web-chat.generated.js).
 */
import { useEffect, useSyncExternalStore } from 'react';

import {
  agentContactSessionKey,
  agentIdFromContactKey,
  catalogMatches,
  CATEGORY_LABELS,
  contactTitle,
  diffSelection,
  groupCatalog,
  isAgentContactKey,
} from '../../lib/chat/web-chat.generated';

export { agentContactSessionKey, agentIdFromContactKey, catalogMatches, CATEGORY_LABELS, contactTitle, diffSelection, groupCatalog, isAgentContactKey };

export const AGENT_CONTACTS_EVENT = 'agentContacts.changed';

const initial = () => ({ loaded: false, supported: true, contacts: [], catalog: [], error: null, busy: false });
let state = initial();
let gw = null; // { sendReq, subscribeEvent }
let unsubs = [];
let openKey = null;
let gen = 0;
let inflight = null;
let refreshTimer = null;
const live = new Map(); // sessionKey → working
const listeners = new Set();

function set(patch) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getContactsState() {
  return state;
}

function withLive(r) {
  const w = live.get(r.sessionKey);
  return w === undefined ? r : { ...r, working: w };
}

function patchRow(key, patch) {
  if (!state.contacts.some((r) => r.sessionKey === key)) return;
  set({ contacts: state.contacts.map((r) => (r.sessionKey === key ? { ...r, ...patch } : r)) });
}

function scheduleRefresh(ms = 300) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refreshContacts();
  }, ms);
}

/** Pure: does the error mean "this gateway predates agentContacts.*"? */
export function isUnsupportedError(err) {
  return /unknown method|method not found|not supported/i.test(String(err?.message ?? err));
}

export async function refreshContacts() {
  if (!gw) return;
  if (inflight) return inflight;
  const myGen = gen;
  inflight = (async () => {
    try {
      const res = await gw.sendReq('agentContacts.list', {});
      if (myGen !== gen) {
        scheduleRefresh(200);
        return;
      }
      const contacts = (Array.isArray(res?.contacts) ? res.contacts : []).map(withLive);
      set({ loaded: true, supported: true, error: null, contacts, catalog: Array.isArray(res?.catalog) ? res.catalog : [] });
      const openRow = contacts.find((r) => r.sessionKey === openKey);
      if (openRow && openRow.unread > 0) markContactRead(openRow.agentId);
    } catch (err) {
      const unsupported = isUnsupportedError(err);
      set({ loaded: true, supported: !unsupported, error: unsupported ? null : String(err?.message || err).replace(/^Error:\s*/, '') });
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

async function mutate(method, params, optimistic) {
  if (!gw) throw new Error('Not connected');
  gen += 1;
  if (optimistic) set(optimistic(state));
  try {
    await gw.sendReq(method, params);
  } finally {
    scheduleRefresh(100);
  }
}

/**
 * Apply the pin modal's selection in one go (unpin first, then pin, like the
 * web). Optimistic: new rows appear at once with their catalog name.
 */
export async function applySelection(selected) {
  const pinned = state.contacts.map((c) => c.agentId);
  const { pin, unpin } = diffSelection(pinned, selected instanceof Set ? selected : new Set(selected));
  if (!pin.length && !unpin.length) return { pin, unpin };
  set({ busy: true, error: null });
  try {
    gen += 1;
    const now = Date.now();
    const byId = new Map(state.catalog.map((a) => [a.id, a]));
    set({
      contacts: [
        ...state.contacts.filter((c) => !unpin.includes(c.agentId)),
        ...pin.map((id) => ({
          agentId: id,
          pinnedAt: now,
          sessionKey: agentContactSessionKey(id),
          name: byId.get(id)?.name || id,
          available: true,
          readAt: now,
          working: false,
          updatedAt: null,
          unread: 0,
        })),
      ],
    });
    if (unpin.length) await gw.sendReq('agentContacts.unpin', { agentIds: unpin });
    if (pin.length) await gw.sendReq('agentContacts.pin', { agentIds: pin });
    return { pin, unpin };
  } catch (err) {
    set({ error: String(err?.message || err).replace(/^Error:\s*/, '') });
    throw err;
  } finally {
    set({ busy: false });
    scheduleRefresh(100);
  }
}

export function unpinContact(agentId) {
  return mutate('agentContacts.unpin', { agentIds: [agentId] }, (s) => ({ contacts: s.contacts.filter((c) => c.agentId !== agentId) }));
}

export function markContactRead(agentId) {
  const row = state.contacts.find((c) => c.agentId === agentId);
  if (row) patchRow(row.sessionKey, { unread: 0, readAt: Date.now() });
  if (!gw) return Promise.resolve();
  return gw.sendReq('agentContacts.read', { agentId }).catch(() => {});
}

/** The chat currently open (its contact is "read" while it's on screen). */
export function setOpenContactKey(key) {
  openKey = key || null;
  const id = agentIdFromContactKey(openKey);
  if (!id) return;
  const row = state.contacts.find((c) => c.agentId === id);
  if (row && row.unread > 0) markContactRead(id);
}

function onChat(payload) {
  const key = payload?.sessionKey;
  if (!isAgentContactKey(key)) return;
  const st = payload.state;
  if (st === 'delta' || st === 'started') {
    if (live.get(key) !== true) {
      live.set(key, true);
      patchRow(key, { working: true });
    }
    return;
  }
  if (st === 'final' || st === 'error' || st === 'aborted') {
    live.set(key, false);
    patchRow(key, { working: false });
    if (key === openKey) {
      const id = agentIdFromContactKey(key);
      if (id) markContactRead(id);
    }
    scheduleRefresh(400);
  }
}

function onAgent(payload) {
  if (payload?.stream !== 'lifecycle' || !isAgentContactKey(payload.sessionKey)) return;
  const phase = payload.data?.phase;
  if (phase === 'start') {
    live.set(payload.sessionKey, true);
    patchRow(payload.sessionKey, { working: true });
  } else if (phase === 'end' || phase === 'error') {
    live.set(payload.sessionKey, false);
    patchRow(payload.sessionKey, { working: false });
  }
}

/** (Re)attach to the gateway; first attach loads the list. */
export function attachContactsGateway(gateway) {
  for (const u of unsubs) {
    try { u(); } catch { /* ignore */ }
  }
  unsubs = [];
  gw = gateway && typeof gateway.sendReq === 'function' ? { sendReq: gateway.sendReq, subscribeEvent: gateway.subscribeEvent } : null;
  if (!gw) return;
  if (typeof gw.subscribeEvent === 'function') {
    unsubs.push(gw.subscribeEvent(AGENT_CONTACTS_EVENT, () => scheduleRefresh(150)));
    unsubs.push(gw.subscribeEvent('chat', onChat));
    unsubs.push(gw.subscribeEvent('agent', onAgent));
  }
  refreshContacts();
}

export function useAgentContacts() {
  return useSyncExternalStore(subscribe, getContactsState, getContactsState);
}

/** Mount once per chat surface that shows the Agents section. */
export function useAgentContactsGateway(gateway, activeKey) {
  const status = gateway?.status;
  useEffect(() => {
    if (status !== 'connected') return undefined;
    attachContactsGateway(gateway);
    return () => attachContactsGateway(null);
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setOpenContactKey(activeKey);
  }, [activeKey]);
}

/** Test hook. */
export function __resetContactsForTests() {
  state = initial();
  gw = null;
  unsubs = [];
  openKey = null;
  gen = 0;
  inflight = null;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  live.clear();
}
