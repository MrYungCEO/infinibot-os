/**
 * files-api — the IO half of the native Files / Secure Files screens.
 *
 * Everything goes over the gateway WebSocket RPCs the web Files page uses
 * (files.* / files.secure.* / files.context.*) — no new gateway routes, no
 * restart. Bytes travel as base64 in the RPC payload (files.upload /
 * files.download / files.secure.download), exactly like the web.
 *
 * Normal-lane previews that need a file:// (native video / audio / PDF) are
 * written into one cache sub-dir (`ib-files-preview`) and cleared when the
 * viewer closes. Secure bytes NEVER go through here to disk — see
 * src/secure/secure-temp.js.
 */
import { Platform, Share } from 'react-native';

import { base64ToBytes, bytesToBase64, createLimiter, createLru, mimeOf } from './files-model';

export const PREVIEW_DIR = 'ib-files-preview';

let FS = null;
let Sharing = null;
function fsMod() {
  // The web build's stub throws on every call; previews there use blob URLs.
  if (Platform.OS === 'web') return null;
  if (FS === null) {
    try { FS = require('expo-file-system'); } catch { FS = false; }
  }
  return FS || null;
}
function sharingMod() {
  if (Sharing === null) {
    try { Sharing = require('expo-sharing'); } catch { Sharing = false; }
  }
  return Sharing || null;
}
export { fsMod };

// ── Listing / ops ──────────────────────────────────────────────────────

export const filesApi = (sendReq) => ({
  list: (path = '') => sendReq('files.list', { path }),
  recent: (count = 40) => sendReq('files.recent', { count }),
  search: (query, path = '') => sendReq('files.search', { query, path, limit: 200 }),
  roots: () => sendReq('files.roots.list', {}),
  read: (path) => sendReq('files.read', { path }),
  stat: (path) => sendReq('files.stat', { path }),
  mkdir: (path) => sendReq('files.mkdir', { path }),
  rename: (oldPath, newPath) => sendReq('files.rename', { oldPath, newPath }),
  copy: (src, dest) => sendReq('files.copy', { src, dest }),
  remove: (path) => sendReq('files.delete', { path }),
  download: (path) => sendReq('files.download', { path }),
  upload: (path, content) => sendReq('files.upload', { path, content }),
  thumb: (path, size = 240) => sendReq('files.thumb', { path, size }),
  context: (ref) => sendReq('files.context.get', ref),
  ocrRerun: (ref) => sendReq('files.ocr.rerun', ref),
  videoGet: (ref) => sendReq('files.video.get', ref),
  videoFrame: (ref, frame) => sendReq('files.video.frame', { ...ref, frame }),
});

export const secureApi = (sendReq) => ({
  list: () => sendReq('files.secure.list', {}),
  collections: () => sendReq('files.secure.collections.list', {}),
  upload: (name, content, collectionId) => sendReq('files.secure.upload', { name, content, ...(collectionId ? { collectionId } : {}) }),
  download: (id) => sendReq('files.secure.download', { id }),
  remove: (id) => sendReq('files.secure.delete', { id }),
  update: (id, patch) => sendReq('files.secure.update', { id, ...patch }),
  bulkUpdate: (ids, patch) => sendReq('files.secure.bulkUpdate', { ids, ...patch }),
  createCollection: (name, parentId) => sendReq('files.secure.collections.create', { name, ...(parentId ? { parentId } : {}) }),
  renameCollection: (id, name) => sendReq('files.secure.collections.rename', { id, name }),
  deleteCollection: (id) => sendReq('files.secure.collections.delete', { id }),
  search: (query) => sendReq('files.context.search', { query, secure: true }),
  context: (id) => sendReq('files.context.get', { id, secure: true }),
  videoFrame: async (id) => {
    const v = await sendReq('files.video.get', { id, secure: true });
    const kf = v?.video?.keyframes?.[0];
    if (!kf) return null;
    const f = await sendReq('files.video.frame', { id, secure: true, frame: kf.id });
    return f?.found && f.content ? `data:${f.mime || 'image/jpeg'};base64,${f.content}` : null;
  },
});

// ── Thumbnails (memory only) ───────────────────────────────────────────

const thumbCache = createLru(160);
const thumbLimit = createLimiter(4);

/** data: URI for an image thumbnail, cached in memory by path+mtime. */
export function loadThumb(sendReq, item) {
  const key = `${item.path}@${item.modified || 0}`;
  if (thumbCache.has(key)) return Promise.resolve(thumbCache.get(key));
  return thumbLimit(async () => {
    if (thumbCache.has(key)) return thumbCache.get(key);
    try {
      const r = await sendReq('files.thumb', { path: item.path, size: 240 });
      const uri = r?.content ? `data:${r.mime || 'image/webp'};base64,${r.content}` : null;
      thumbCache.set(key, uri);
      return uri;
    } catch {
      thumbCache.set(key, null);
      return null;
    }
  });
}

export function clearThumbs() { thumbCache.clear(); }

// ── Reading picked assets ──────────────────────────────────────────────

/** Picker asset (image picker / camera / document picker) → base64 (no data: prefix). */
export async function readAssetBase64(asset) {
  if (asset?.base64) return asset.base64;
  if (Platform.OS === 'web') {
    const blob = asset.file instanceof Blob ? asset.file : await (await fetch(asset.uri)).blob();
    return await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = () => reject(r.error || new Error('Could not read the file'));
      r.readAsDataURL(blob);
    });
  }
  const fs = fsMod();
  if (fs?.File) {
    const f = new fs.File(asset.uri);
    if (typeof f.bytes === 'function') return bytesToBase64(await f.bytes());
  }
  const res = await fetch(asset.uri);
  const buf = new Uint8Array(await res.arrayBuffer());
  return bytesToBase64(buf);
}

// ── Saving / sharing (normal lane) ─────────────────────────────────────

/** Web: trigger a browser download from bytes (Blob URL, revoked right away). */
export function webDownload(bytes, name, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime || mimeOf(name) }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function previewDir() {
  const fs = fsMod();
  if (!fs?.Directory || !fs?.Paths?.cache) return null;
  const dir = new fs.Directory(fs.Paths.cache, PREVIEW_DIR);
  try { dir.create({ intermediates: true, idempotent: true }); } catch { /* exists */ }
  return dir;
}

/** Write bytes to the preview cache → file:// uri (native only). */
export function writePreviewFile(name, bytes) {
  const fs = fsMod();
  const dir = previewDir();
  if (!fs || !dir) return null;
  const f = new fs.File(dir, String(name).replace(/[\\/:*?"<>|]+/g, '_'));
  try { if (f.exists) f.delete(); } catch { /* stale */ }
  f.create({ overwrite: true });
  if (typeof f.writeSync === 'function') f.writeSync(bytes);
  else f.write(bytes);
  return f.uri;
}

/** Drop every normal-lane preview file. */
export function clearPreviewFiles() {
  const fs = fsMod();
  if (!fs?.Directory || !fs?.Paths?.cache) return;
  try {
    const dir = new fs.Directory(fs.Paths.cache, PREVIEW_DIR);
    if (dir.exists) dir.delete();
  } catch { /* ignore */ }
}

/** Hand a normal-lane file to the native share sheet (web: download). */
export async function shareFile(sendReq, item) {
  const r = await sendReq('files.download', { path: item.path });
  const bytes = base64ToBytes(r?.content || '');
  const name = r?.name || item.name;
  if (Platform.OS === 'web') {
    webDownload(bytes, name);
    return 'downloaded';
  }
  const uri = writePreviewFile(name, bytes);
  if (!uri) throw new Error('File access is unavailable in this build.');
  const S = sharingMod();
  if (S && (await S.isAvailableAsync())) {
    await S.shareAsync(uri, { mimeType: mimeOf(name), dialogTitle: name });
    return 'shared';
  }
  await Share.share({ url: uri, title: name });
  return 'shared';
}

export { sharingMod };
