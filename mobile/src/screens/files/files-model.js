/**
 * files-model — pure helpers for the native Files + Secure Files screens
 * (web parity: ui/src/ui/views/files.ts, components/file-browser.ts,
 * files-organize.ts). No React, no RPC — unit-tested in
 * src/__tests__/files-model.test.js.
 *
 * Paths are the gateway's Files-root relative paths ("" = root, "a/b.txt"),
 * or absolute paths inside a registered external root ("/home/x/Proj/a.txt").
 */

// ── Kinds ───────────────────────────────────────────────────────────────

const EXT_KIND = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'heif', 'tif', 'tiff', 'avif', 'ico'],
  video: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', '3gp'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'opus', 'weba'],
  pdf: ['pdf'],
  markdown: ['md', 'markdown', 'mdx'],
  code: [
    'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp',
    'cs', 'php', 'sh', 'bash', 'zsh', 'sql', 'css', 'scss', 'less', 'html', 'htm', 'xml', 'json', 'jsonc', 'yaml', 'yml',
    'toml', 'ini', 'lua', 'dart', 'vue', 'svelte', 'dockerfile', 'makefile', 'gradle',
  ],
  text: ['txt', 'log', 'csv', 'tsv', 'env', 'conf', 'cfg', 'rtf', 'srt', 'vtt'],
  office: ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'pages', 'numbers', 'key', 'epub'],
  archive: ['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar'],
};

const KIND_BY_EXT = Object.fromEntries(
  Object.entries(EXT_KIND).flatMap(([kind, exts]) => exts.map((e) => [e, kind])),
);

/** "Report.Final.PDF" → "pdf"; "Makefile" → "makefile"; "" for none. */
export function extOf(name) {
  const base = basename(name).toLowerCase();
  if (base === 'dockerfile' || base === 'makefile') return base;
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1) : '';
}

/** image | video | audio | pdf | markdown | code | text | office | archive | folder | file */
export function kindOf(item) {
  if (!item) return 'file';
  if (item.isDirectory) return 'folder';
  return KIND_BY_EXT[extOf(item.name || item.path || '')] || 'file';
}

export const KIND_ICON = {
  folder: 'folder',
  image: 'image-outline',
  video: 'film-outline',
  audio: 'musical-notes-outline',
  pdf: 'document-attach-outline',
  markdown: 'reader-outline',
  code: 'code-slash-outline',
  text: 'document-text-outline',
  office: 'briefcase-outline',
  archive: 'archive-outline',
  file: 'document-outline',
};

export function iconFor(item) {
  return KIND_ICON[kindOf(item)] || KIND_ICON.file;
}

/** Can this be previewed inline as text (read via files.read or decoded bytes)? */
export function isTextual(item) {
  const k = kindOf(item);
  return k === 'code' || k === 'text' || k === 'markdown';
}

/** Images the RN <Image>/browser can render (heic/tiff can't everywhere). */
export function isRenderableImage(item, platform = 'web') {
  if (kindOf(item) !== 'image') return false;
  const ext = extOf(item.name || '');
  if (ext === 'tif' || ext === 'tiff') return false;
  if ((ext === 'heic' || ext === 'heif') && platform !== 'ios') return false;
  return true;
}

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  bmp: 'image/bmp', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif',
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', webm: 'video/webm', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', flac: 'audio/flac', opus: 'audio/opus',
  pdf: 'application/pdf', json: 'application/json', md: 'text/markdown', txt: 'text/plain', csv: 'text/csv', html: 'text/html',
  zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function mimeOf(name) {
  return MIME[extOf(name)] || (isTextual({ name }) ? 'text/plain' : 'application/octet-stream');
}

// ── Paths ───────────────────────────────────────────────────────────────

export function normPath(p) {
  const s = String(p || '').replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (s === '/') return '/';
  return s.replace(/\/$/, '').replace(/^\.\//, '');
}

export function basename(p) {
  const s = normPath(p);
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

export function dirname(p) {
  const s = normPath(p);
  const i = s.lastIndexOf('/');
  if (i < 0) return '';
  if (i === 0) return '/';
  return s.slice(0, i);
}

export function joinPath(dir, name) {
  const d = normPath(dir);
  const n = String(name || '').replace(/^\/+/, '');
  if (!d) return n;
  if (d === '/') return `/${n}`;
  return `${d}/${n}`;
}

/**
 * Breadcrumb trail for `path` under a root.
 *   crumbs('a/b', { label: 'Files' }) → [{label:'Files',path:''},{label:'a',path:'a'},{label:'b',path:'a/b'}]
 * For external roots pass { rootPath: '/home/x/Proj', label: 'Proj' }.
 */
export function crumbs(path, { rootPath = '', label = 'Files' } = {}) {
  const root = normPath(rootPath);
  const p = normPath(path);
  const out = [{ label, path: root }];
  let rest = p;
  if (root) {
    if (p !== root && !p.startsWith(`${root}/`)) return out;
    rest = p.slice(root.length).replace(/^\//, '');
  }
  if (!rest) return out;
  let acc = root;
  for (const part of rest.split('/').filter(Boolean)) {
    acc = joinPath(acc, part);
    out.push({ label: part, path: acc });
  }
  return out;
}

const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]/;

/** null when the name is usable, else a human reason. */
export function validateName(name, siblings = []) {
  const n = String(name ?? '').trim();
  if (!n) return 'Give it a name.';
  if (n === '.' || n === '..') return 'That name is reserved.';
  if (BAD_NAME.test(n)) return 'Names can’t contain / \\ : * ? " < > |';
  if (n.length > 200) return 'That name is too long.';
  if (n.startsWith('.')) return 'Hidden names (starting with a dot) aren’t shown in Files.';
  if (siblings.some((s) => String(s).toLowerCase() === n.toLowerCase())) return 'Something with that name is already here.';
  return null;
}

/** files.rename params for renaming `item` in place. */
export function renameParams(item, newName) {
  return { oldPath: item.path, newPath: joinPath(dirname(item.path), String(newName).trim()) };
}

/** Is `dest` the same as or inside `src`? (moving a folder into itself) */
export function isInside(dest, src) {
  const d = normPath(dest);
  const s = normPath(src);
  return d === s || d.startsWith(`${s}/`);
}

/**
 * Plan a copy/move of `items` into `destDir`. Returns { ops, skipped } where
 * ops = [{ method, params, item }] and skipped = [{ item, reason }]. Names
 * that collide in the destination get " copy", " copy 2"… (copy) or are
 * skipped (move — never overwrite).
 */
export function planTransfer(items, destDir, mode, existingNames = []) {
  const taken = new Set(existingNames.map((n) => String(n).toLowerCase()));
  const ops = [];
  const skipped = [];
  for (const item of items || []) {
    if (!item?.path) continue;
    if (item.isDirectory && isInside(destDir, item.path)) {
      skipped.push({ item, reason: 'A folder can’t go inside itself.' });
      continue;
    }
    const sameDir = normPath(dirname(item.path)) === normPath(destDir);
    if (mode === 'move') {
      if (sameDir) { skipped.push({ item, reason: 'Already in this folder.' }); continue; }
      if (taken.has(item.name.toLowerCase())) { skipped.push({ item, reason: `“${item.name}” already exists there.` }); continue; }
      taken.add(item.name.toLowerCase());
      ops.push({ method: 'files.rename', params: { oldPath: item.path, newPath: joinPath(destDir, item.name) }, item });
    } else {
      const name = uniqueName(item.name, taken, !!item.isDirectory);
      taken.add(name.toLowerCase());
      ops.push({ method: 'files.copy', params: { src: item.path, dest: joinPath(destDir, name) }, item });
    }
  }
  return { ops, skipped };
}

/** "a.txt" → "a copy.txt" → "a copy 2.txt" until free (case-insensitive). */
export function uniqueName(name, taken, isDirectory = false) {
  const set = taken instanceof Set ? taken : new Set([...(taken || [])].map((n) => String(n).toLowerCase()));
  if (!set.has(String(name).toLowerCase())) return name;
  const dot = isDirectory ? -1 : name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; i < 1000; i += 1) {
    const cand = `${stem} copy${i === 1 ? '' : ` ${i}`}${ext}`;
    if (!set.has(cand.toLowerCase())) return cand;
  }
  return `${stem} ${Date.now()}${ext}`;
}

// ── Sort / filter ───────────────────────────────────────────────────────

export const SORTS = [
  { key: 'name', label: 'Name' },
  { key: 'modified', label: 'Modified' },
  { key: 'size', label: 'Size' },
  { key: 'kind', label: 'Kind' },
];

export const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'folder', label: 'Folders' },
  { key: 'image', label: 'Images' },
  { key: 'video', label: 'Video' },
  { key: 'audio', label: 'Audio' },
  { key: 'doc', label: 'Docs' },
  { key: 'code', label: 'Code' },
];

const DOC_KINDS = new Set(['pdf', 'markdown', 'text', 'office']);

export function matchesFilter(item, filter) {
  if (!filter || filter === 'all') return true;
  const k = kindOf(item);
  if (filter === 'doc') return DOC_KINDS.has(k);
  return k === filter;
}

/**
 * Folders first (like the web browser), then by `sort`. `dir` 'asc'|'desc'.
 * Stable: ties fall back to the name.
 */
export function sortItems(items, sort = 'name', dir = 'asc') {
  const sign = dir === 'desc' ? -1 : 1;
  const byName = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: 'base' });
  const cmp = {
    name: byName,
    modified: (a, b) => (Number(a.modified) || 0) - (Number(b.modified) || 0) || byName(a, b),
    size: (a, b) => (Number(a.size) || 0) - (Number(b.size) || 0) || byName(a, b),
    kind: (a, b) => kindOf(a).localeCompare(kindOf(b)) || byName(a, b),
  }[sort] || byName;
  return [...(items || [])].sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1;
    if (!a.isDirectory && b.isDirectory) return 1;
    return sign * cmp(a, b);
  });
}

/** listing → visible rows: name filter, kind filter, sort. */
export function visibleItems(items, { query = '', filter = 'all', sort = 'name', dir = 'asc' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const rows = (items || []).filter((it) => it && it.name && (!q || it.name.toLowerCase().includes(q)) && matchesFilter(it, filter));
  return sortItems(rows, sort, dir);
}

// ── Selection ───────────────────────────────────────────────────────────

export function toggleSelected(set, key) {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** Drop selected keys that are no longer in the listing. */
export function pruneSelected(set, items, keyOf = (i) => i.path) {
  const keys = new Set((items || []).map(keyOf));
  const next = new Set([...set].filter((k) => keys.has(k)));
  return next.size === set.size ? set : next;
}

// ── Formatting ──────────────────────────────────────────────────────────

export function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '';
  if (v < 1024) return `${v} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i += 1; }
  return `${x >= 100 ? Math.round(x) : x.toFixed(1)} ${units[i]}`;
}

export function relTime(ms, now = Date.now()) {
  const t = Number(ms);
  if (!t) return '';
  const s = Math.round((now - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d ago`;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function itemSubtitle(item, now = Date.now()) {
  if (!item) return '';
  if (item.isDirectory) return relTime(item.modified, now) || 'Folder';
  return [formatBytes(item.size), relTime(item.modified, now)].filter(Boolean).join(' · ');
}

export function errorText(err) {
  const m = String(err?.message || err || 'Something went wrong');
  if (/Not connected/i.test(m)) return 'Not connected to your InfiniBot.';
  if (/timeout/i.test(m)) return 'The gateway took too long to answer.';
  return m.replace(/^Error:\s*/, '');
}

// ── Uploads ─────────────────────────────────────────────────────────────

/** Normal Files: the gateway rejects > 30 MB (files.upload). */
export const UPLOAD_MAX_BYTES = 30 * 1024 * 1024;
/**
 * Secure Files: the gateway allows 40 MB, but the base64 frame must also fit
 * the 50 MB WebSocket cap, so the app stops at 36 MB.
 */
export const SECURE_UPLOAD_MAX_BYTES = 36 * 1024 * 1024;

/** A picker asset (image picker, camera or document picker) → upload name. */
export function assetName(asset, now = Date.now()) {
  const uri = String(asset?.uri || '');
  const fromUri = /^(blob|data):/i.test(uri) ? '' : basename(uri.split('?')[0]);
  const raw = asset?.fileName || asset?.name || fromUri || '';
  const clean = String(raw).split('?')[0].replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim();
  if (clean && /\.[a-z0-9]{1,8}$/i.test(clean)) return clean.slice(0, 120);
  const mime = String(asset?.mimeType || asset?.type || '');
  const ext = mime.includes('/') ? mime.split('/')[1].replace('jpeg', 'jpg').replace('quicktime', 'mov').split(';')[0] : '';
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const stem = clean || `${String(asset?.type || 'upload').split('/')[0]}-${stamp}`;
  return `${stem}${ext ? `.${ext}` : ''}`.slice(0, 120);
}

/**
 * Upload progress over a batch. `done` bytes of finished files + the active
 * file's phase weight (reading 0.2, sending 0.9). Returns 0..1.
 */
export function uploadProgress(batch) {
  const items = batch?.items || [];
  const total = items.reduce((s, it) => s + Math.max(1, Number(it.size) || 1), 0);
  if (!total) return 0;
  const W = { queued: 0, reading: 0.2, sending: 0.6, done: 1, failed: 1, skipped: 1 };
  const got = items.reduce((s, it) => s + Math.max(1, Number(it.size) || 1) * (W[it.state] ?? 0), 0);
  return Math.max(0, Math.min(1, got / total));
}

export function uploadSummary(batch) {
  const items = batch?.items || [];
  const done = items.filter((i) => i.state === 'done').length;
  const failed = items.filter((i) => i.state === 'failed' || i.state === 'skipped').length;
  const active = items.find((i) => i.state === 'reading' || i.state === 'sending');
  if (active) return `Uploading ${done + failed + 1} of ${items.length} · ${active.name}`;
  if (failed && !done) return `Upload failed${items.length > 1 ? ` (${failed})` : ''}`;
  if (failed) return `Uploaded ${done}, ${failed} failed`;
  return `Uploaded ${done} file${done === 1 ? '' : 's'}`;
}

/** base64 → bytes and back, without Buffer (RN/web safe). */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_REV = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i += 1) t[B64.charCodeAt(i)] = i;
  return t;
})();

export function base64ToBytes(b64) {
  const s = String(b64 || '').replace(/^data:[^,]*,/, '').replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const a = B64_REV[s.charCodeAt(i)];
    const b = B64_REV[s.charCodeAt(i + 1)];
    const c = i + 2 < s.length ? B64_REV[s.charCodeAt(i + 2)] : -1;
    const d = i + 3 < s.length ? B64_REV[s.charCodeAt(i + 3)] : -1;
    out[o++] = (a << 2) | (b >> 4);
    if (c >= 0) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (d >= 0) out[o++] = ((c & 3) << 6) | d;
  }
  return o === out.length ? out : out.slice(0, o);
}

export function bytesToBase64(bytes) {
  let out = '';
  const n = bytes.length;
  for (let i = 0; i < n; i += 3) {
    const a = bytes[i];
    const b = i + 1 < n ? bytes[i + 1] : 0;
    const c = i + 2 < n ? bytes[i + 2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < n ? B64[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < n ? B64[c & 63] : '=';
  }
  return out;
}

/** UTF-8 decode (TextDecoder when present; manual fallback for old Hermes). */
export function utf8Decode(bytes) {
  if (typeof TextDecoder !== 'undefined') {
    try { return new TextDecoder('utf-8').decode(bytes); } catch { /* fall through */ }
  }
  let s = '';
  for (let i = 0; i < bytes.length; ) {
    const c = bytes[i++];
    if (c < 0x80) s += String.fromCharCode(c);
    else if (c < 0xe0) s += String.fromCharCode(((c & 31) << 6) | (bytes[i++] & 63));
    else if (c < 0xf0) s += String.fromCharCode(((c & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63));
    else {
      const cp = ((c & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
      const u = cp - 0x10000;
      s += String.fromCharCode(0xd800 + (u >> 10), 0xdc00 + (u & 1023));
    }
  }
  return s;
}

// ── Thumbnail cache (memory only, LRU) ──────────────────────────────────

export function createLru(max = 150) {
  const map = new Map();
  return {
    get(k) {
      if (!map.has(k)) return undefined;
      const v = map.get(k);
      map.delete(k);
      map.set(k, v);
      return v;
    },
    set(k, v) {
      if (map.has(k)) map.delete(k);
      map.set(k, v);
      while (map.size > max) map.delete(map.keys().next().value);
    },
    has: (k) => map.has(k),
    clear: () => map.clear(),
    get size() { return map.size; },
  };
}

/** Run async jobs with at most `limit` in flight (thumbnail fetches). */
export function createLimiter(limit = 4) {
  let active = 0;
  const queue = [];
  const pump = () => {
    while (active < limit && queue.length) {
      const { fn, resolve, reject } = queue.shift();
      active += 1;
      Promise.resolve().then(fn).then(resolve, reject).finally(() => { active -= 1; pump(); });
    }
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); pump(); });
}

// ── Secure Files organisation (web: files-organize.ts) ──────────────────

/** files.secure.list entry → a browser row. */
export function secureRow(e) {
  return {
    key: e.id,
    id: e.id,
    name: e.displayName || e.name,
    fileName: e.name,
    size: e.size,
    modified: e.createdAt || e.updatedAt,
    isDirectory: false,
    status: e.status,
    collectionId: e.collectionId ?? null,
    collectionPath: e.collectionPath || '',
    tags: Array.isArray(e.tags) ? e.tags : [],
    notes: e.notes || '',
    projectId: e.projectId ?? e.source?.projectId ?? null,
    mime: e.mime,
    secure: true,
  };
}

/** scope: 'all' | 'root' (unfiled) | <collectionId>; tag filter optional. */
export function secureVisible(rows, { scope = 'all', tag = '', query = '', sort = 'modified', dir = 'desc', collections = [] } = {}) {
  const inScope = scopeIds(scope, collections);
  const q = String(query || '').trim().toLowerCase();
  const t = String(tag || '').toLowerCase();
  const out = (rows || []).filter((r) => {
    if (scope === 'root' && r.collectionId) return false;
    if (inScope && !inScope.has(r.collectionId)) return false;
    if (t && !r.tags.some((x) => x.toLowerCase() === t)) return false;
    if (q && !(`${r.name} ${r.fileName} ${r.tags.join(' ')} ${r.notes}`.toLowerCase().includes(q))) return false;
    return true;
  });
  return sortItems(out, sort, dir);
}

/** A collection and every collection nested under it. null for all/root. */
export function scopeIds(scope, collections) {
  if (!scope || scope === 'all' || scope === 'root') return null;
  const ids = new Set([scope]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of collections || []) {
      if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) { ids.add(c.id); grew = true; }
    }
  }
  return ids;
}

/** collections → depth-ordered rows [{...c, depth}] (parents before children). */
export function collectionRows(collections) {
  const list = Array.isArray(collections) ? collections : [];
  const kids = new Map();
  for (const c of list) {
    const p = c.parentId && list.some((x) => x.id === c.parentId) ? c.parentId : null;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(c);
  }
  for (const arr of kids.values()) arr.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const out = [];
  const walk = (pid, depth) => {
    for (const c of kids.get(pid) || []) {
      out.push({ ...c, depth });
      if (depth < 8) walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** tags typed as "a, b  c" → ['a','b','c'] (deduped, trimmed, ≤ 40 chars). */
export function parseTags(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text || '').split(/[,\n]+|\s{2,}/)) {
    const t = raw.trim().replace(/^#/, '').slice(0, 40);
    if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
  }
  return out;
}
