/**
 * appearance-store — the background photo and glass settings this phone shows.
 *
 * Follows the account's Appearance settings (`ui.appearance.*`, the same record
 * the web page edits) over the gateway socket. That socket is already signed
 * in, so it works the same on the local network, Tailscale and Cloud, and no
 * photo address is ever public. The last photo is kept on the phone for
 * offline use, separately for each saved connection.
 *
 * What the phone changes for itself (own photo, off, other blur / dim / glass)
 * stays on the phone. Nothing here writes to the gateway.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { APPEARANCE_DEFAULTS, effectiveAppearance, normalizeDevice, normalizeRecord } from './appearance-model';
import { builtinPhoto } from './backgrounds';
import { packGrid, unpackGrid } from './grid-codec';
import { jpegBrightnessGrid } from './jpeg-luma';
import { PHONE_EDGE, photoUri, removePhoto, savePhoto } from './photo-files';

export const APPEARANCE_CHANGED_EVENT = 'ui.appearance.changed';
const DEVICE_KEY = '@infinibot/appearance/device.v1';
const ACCOUNT_KEY = (id) => `@infinibot/appearance/account.v1/${id}`;

const listeners = new Set();
let state = {
  account: null, // which saved connection the record below belongs to
  record: { ...APPEARANCE_DEFAULTS },
  custom: null, // the account's uploaded photo { photoId, file, uri, grid }
  device: normalizeDevice(null),
  own: null, // the phone's own photo { file, uri, grid }
  status: 'idle', // idle | loading | ready | unsupported | error
  error: null,
};
let snapshot = null;
let run = 0;

function update(patch) {
  state = { ...state, ...patch };
  snapshot = null;
  listeners.forEach((l) => { try { l(); } catch { /* one listener must not break the rest */ } });
}

export function subscribeAppearance(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function photoFor(ref) {
  if (!ref) return null;
  if (ref === 'custom' || ref === 'own') {
    const p = ref === 'custom' ? state.custom : state.own;
    if (!p?.uri) return null;
    return { key: `${ref}:${p.photoId || p.file}`, source: { uri: p.uri }, grid: p.grid, width: p.grid?.width, height: p.grid?.height };
  }
  return builtinPhoto(ref);
}

/** `{ photo, blur, dim, clarity, device, record, status, error, hasOwn, accountPhoto }` (stable until it changes). */
export function getAppearance() {
  if (!snapshot) {
    const e = effectiveAppearance(state.record, state.device);
    snapshot = {
      ...e,
      ref: e.photo,
      photo: photoFor(e.photo),
      accountPhoto: photoFor(state.record.backgroundPhoto),
      ownPhoto: photoFor('own'),
      device: state.device,
      record: state.record,
      status: state.status,
      error: state.error,
    };
  }
  return snapshot;
}

async function readJson(key) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
const writeJson = (key, v) => AsyncStorage.setItem(key, JSON.stringify(v)).catch(() => {});

async function loadPhoto(saved) {
  const uri = await photoUri(saved?.file);
  return uri ? { photoId: saved.photoId || null, file: saved.file, uri, grid: unpackGrid(saved.grid) } : null;
}
const savedPhoto = (p) => (p ? { photoId: p.photoId || null, file: p.file, grid: packGrid(p.grid) } : null);

/** The phone's own choice; read once at start. */
export async function loadDeviceAppearance() {
  const raw = await readJson(DEVICE_KEY);
  if (!raw) return;
  const own = await loadPhoto(raw.own);
  const device = normalizeDevice(raw);
  if (device.photo === 'own' && !own) { device.photo = null; if (device.source === 'phone') device.source = 'web'; }
  update({ device, own });
}

const saveDevice = () => writeJson(DEVICE_KEY, { ...state.device, own: savedPhoto(state.own) });

/** Show the last known look of a saved connection before (or without) the gateway. */
export async function openAccount(id) {
  if (!id || id === state.account) return;
  const mine = ++run;
  const raw = await readJson(ACCOUNT_KEY(id));
  const custom = await loadPhoto(raw?.custom);
  if (mine !== run) return;
  update({ account: id, record: raw ? normalizeRecord(raw.record) : { ...APPEARANCE_DEFAULTS }, custom, status: 'idle', error: null });
}

const unknownMethod = (err) => /unknown method|method not found|not allowed/i.test(String(err?.message || err || ''));

/** A busy gateway can time out; without another try the page would stay bare until the next reconnect. */
export const RETRY_MS = [2000, 6000, 20000, 60000];

/** Read the account's settings, and its photo when it is new. */
export async function syncAppearance(sendReq, attempt = 0) {
  const id = state.account;
  if (!id) return;
  const mine = ++run;
  const stale = () => mine !== run || id !== state.account;
  update({ status: 'loading', error: null });
  try {
    const record = normalizeRecord(await sendReq('ui.appearance.get', {}));
    if (stale()) return;
    let custom = state.custom;
    const want = record.backgroundPhoto === 'custom' && (!custom || custom.photoId !== record.photoId);
    if (!want) {
      update({ record, status: 'ready' });
      writeJson(ACCOUNT_KEY(id), { record, custom: savedPhoto(custom) });
      return;
    }
    // The old photo stays up while the new one loads, so nothing flashes.
    // `maxEdge`: a newer gateway sends a phone-sized copy, an older one the full file.
    const res = await sendReq('ui.appearance.photo.get', { maxEdge: PHONE_EDGE });
    if (stale()) return;
    const old = custom;
    custom = null;
    if (res?.dataUrl) {
      const photoId = res.photoId || record.photoId || String(record.updatedAt);
      const saved = await savePhoto(`account-${id}-${photoId}`.replace(/[^\w-]/g, '_'), res.dataUrl);
      const grid = await jpegBrightnessGrid(saved.bytes).catch(() => null);
      if (stale()) return;
      custom = { photoId: record.photoId, file: saved.file, uri: saved.uri, grid };
    }
    update({ record, custom, status: 'ready' });
    writeJson(ACCOUNT_KEY(id), { record, custom: savedPhoto(custom) });
    if (old && old.file !== custom?.file) removePhoto(old.file);
  } catch (err) {
    if (stale()) return;
    // Offline, or a gateway from before this feature: keep the last look.
    const unsupported = unknownMethod(err);
    update({ status: unsupported ? 'unsupported' : 'error', error: String(err?.message || err) });
    if (!unsupported && attempt < RETRY_MS.length) {
      setTimeout(() => { if (!stale()) syncAppearance(sendReq, attempt + 1); }, RETRY_MS[attempt]);
    }
  }
}

/** A change made on the web reached us: is it newer than what we show? */
export const isNewer = (payload) => !payload?.updatedAt || payload.updatedAt !== state.record.updatedAt;

/** Change this phone only. `null` for blur / dim / clarity = same as the account again. */
export function setDeviceAppearance(patch) {
  update({ device: normalizeDevice({ ...state.device, ...patch }) });
  return saveDevice();
}

/** Use a photo from the phone's library (`dataUrl` from the picker). */
export async function setOwnPhoto(dataUrl) {
  const saved = await savePhoto(`own-${Date.now().toString(36)}`, dataUrl);
  const grid = await jpegBrightnessGrid(saved.bytes).catch(() => null);
  const old = state.own;
  update({ own: { file: saved.file, uri: saved.uri, grid }, device: normalizeDevice({ ...state.device, source: 'phone', photo: 'own' }) });
  await saveDevice();
  if (old) removePhoto(old.file);
}

/** Back to exactly what the account shows; the phone's own photo is deleted. */
export async function resetDeviceAppearance() {
  const old = state.own;
  update({ device: normalizeDevice(null), own: null });
  await saveDevice();
  if (old) removePhoto(old.file);
}

export function __resetAppearanceForTests() {
  listeners.clear();
  run += 1;
  state = { account: null, record: { ...APPEARANCE_DEFAULTS }, custom: null, device: normalizeDevice(null), own: null, status: 'idle', error: null };
  snapshot = null;
}
