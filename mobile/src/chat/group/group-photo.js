/**
 * Group chat photos on mobile — the twin of ui/src/ui/chat/group-photo-store.ts:
 * batched `groupchat.photo.get` with the versions already cached (unchanged
 * photos come back without bytes), refetch on the `groupchat` meta event,
 * set / remove. Without the gateway methods it returns nothing and rows show
 * the member collage.
 */
import { useSyncExternalStore } from 'react';

const cache = new Map(); // groupKey → { v, dataUrl } | null
const membersOf = new Map();
const checked = new Set();
const inflight = new Set();
const listeners = new Set();
let version = 0;
let gw = null;
let unsub = null;

function bump() {
  version += 1;
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function groupPhotoUrl(key) {
  return (key && cache.get(key)?.dataUrl) || null;
}

export function groupMembersOf(key) {
  return membersOf.get(key) || null;
}

export async function ensureGroupPhotos(keys, force = false) {
  if (!gw?.sendReq) return;
  const want = [...new Set(keys || [])].filter((k) => /:groupchat-/.test(k) && !inflight.has(k) && (force || !checked.has(k)));
  if (!want.length) return;
  for (const k of want) inflight.add(k);
  try {
    const known = {};
    for (const k of want) if (cache.get(k)?.v) known[k] = cache.get(k).v;
    const res = await gw.sendReq('groupchat.photo.get', { keys: want, known });
    let changed = false;
    for (const k of want) {
      checked.add(k);
      const p = res?.photos?.[k];
      if (Array.isArray(p?.members) && p.members.join() !== (membersOf.get(k) || []).join()) {
        membersOf.set(k, p.members);
        changed = true;
      }
      if (p?.unchanged) continue;
      const next = p?.dataUrl && p.v ? { v: p.v, dataUrl: p.dataUrl } : null;
      if ((cache.get(k)?.v || null) !== (next?.v || null)) changed = true;
      cache.set(k, next);
    }
    if (changed) bump();
  } catch {
    /* older gateway (needs a restart) / transient: keep the collage */
  } finally {
    for (const k of want) inflight.delete(k);
  }
}

export function handleGroupPhotoEvent(e) {
  if (e?.type === 'meta' && e.groupKey) void ensureGroupPhotos([e.groupKey], true);
}

export async function setGroupPhoto(key, dataUrl) {
  if (!gw?.sendReq) throw new Error('Not connected to InfiniBot.');
  const mimeType = dataUrl.slice(5, dataUrl.indexOf(';'));
  const res = await gw.sendReq('groupchat.photo.set', { key, data: dataUrl, mimeType });
  cache.set(key, { v: res?.v || Date.now(), dataUrl });
  checked.add(key);
  bump();
}

export async function clearGroupPhoto(key) {
  if (!gw?.sendReq) throw new Error('Not connected to InfiniBot.');
  await gw.sendReq('groupchat.photo.clear', { key });
  cache.set(key, null);
  checked.add(key);
  bump();
}

export function groupPhotoErrorText(err) {
  const msg = String(err?.message || err || '');
  if (/operator\.admin|missing scope/i.test(msg)) return "Only the group's owner or an admin can change its photo.";
  if (/unknown method|not found.*method/i.test(msg)) return 'This gateway needs a restart before group photos work.';
  return msg.replace(/^Error:\s*/, '') || 'Something went wrong.';
}

export function attachGroupPhotoGateway(gateway) {
  unsub?.();
  unsub = null;
  gw = gateway && typeof gateway.sendReq === 'function' ? gateway : null;
  if (gw && typeof gw.subscribeEvent === 'function') unsub = gw.subscribeEvent('groupchat', handleGroupPhotoEvent);
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useGroupPhotosVersion() {
  return useSyncExternalStore(subscribe, () => version);
}

/** Tests only. */
export function __resetGroupPhotosForTests() {
  cache.clear();
  membersOf.clear();
  checked.clear();
  inflight.clear();
  listeners.clear();
  version = 0;
  gw = null;
  unsub = null;
}
