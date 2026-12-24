/**
 * rich-http — the HTTP half of rich chat replies on the phone.
 *
 * Files an agent points at are served by the gateway's /api/chat/file route
 * (allowlisted roots, auth required), link cards by /api/chat/unfurl. The web
 * control UI leans on its httpOnly session cookie for <img>/<video>; the app
 * never does: every request carries the active connection's credential as an
 * `Authorization: Bearer …` header (gateway secret, or a fresh Clerk token on
 * InfiniBot Cloud), so it works the same on LAN, over Tailscale MagicDNS
 * (`wss://box.tailnet.ts.net` → `https://box.tailnet.ts.net`) and in the cloud.
 *
 *   native  <Image source={{ uri, headers }}> and expo-video `{ uri, headers }`
 *   web     react-native-web's <Image> can't send headers, so the bytes are
 *           fetched with the header and shown from a blob: URL
 */
import { useEffect, useState } from 'react';
import { Platform, Share } from 'react-native';

import { getGatewayAuthHeaders, getGatewayUrl } from '../../utils/storage';
import { gatewayHttpOrigin } from '../../utils/gatewayHost';
import { absoluteUrl, isGatewayFileUrl } from './rich-model';

// Clerk session tokens live ~60 s: never reuse a header set for long.
const AUTH_TTL_MS = 30_000;
let cached = null; // { at, promise }

/** { origin, headers } for the active connection (cached for a few seconds). */
export function getChatHttp({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cached.at < AUTH_TTL_MS) return cached.promise;
  const promise = (async () => {
    const [url, headers] = await Promise.all([getGatewayUrl().catch(() => null), getGatewayAuthHeaders().catch(() => ({}))]);
    let origin = gatewayHttpOrigin(url);
    if (!origin && Platform.OS === 'web' && typeof window !== 'undefined') origin = window.location.origin;
    return { origin, headers: headers || {} };
  })();
  cached = { at: Date.now(), promise };
  promise.catch(() => { cached = null; });
  return promise;
}

/** Test hook. */
export function __resetChatHttpForTests() {
  cached = null;
}

/** React: the connection's { origin, headers, ready }. */
export function useChatHttp() {
  const [cfg, setCfg] = useState({ origin: '', headers: {}, ready: false });
  useEffect(() => {
    let alive = true;
    getChatHttp().then((c) => { if (alive) setCfg({ ...c, ready: true }); }, () => { if (alive) setCfg((x) => ({ ...x, ready: true })); });
    return () => { alive = false; };
  }, []);
  return cfg;
}

/** Headers for `url`: the credential only goes to the gateway itself, never to third-party hosts. */
export function headersFor(url, http) {
  return isGatewayFileUrl(url, http.origin) ? http.headers : {};
}

// ── authed media source ────────────────────────────────────────────────────

const blobCache = new Map(); // url → { promise, refs, objectUrl }

function webBlobUrl(url, headers) {
  let e = blobCache.get(url);
  if (!e) {
    e = { refs: 0, objectUrl: null, promise: null };
    e.promise = fetch(url, { headers }).then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      e.objectUrl = URL.createObjectURL(blob);
      return e.objectUrl;
    });
    e.promise.catch(() => blobCache.delete(url));
    blobCache.set(url, e);
  }
  e.refs += 1;
  return e;
}

function releaseBlob(url) {
  const e = blobCache.get(url);
  if (!e) return;
  e.refs -= 1;
  if (e.refs > 0) return;
  // Keep it briefly: a list re-render / lightbox re-mount reuses it.
  setTimeout(() => {
    const cur = blobCache.get(url);
    if (cur !== e || cur.refs > 0) return;
    blobCache.delete(url);
    if (e.objectUrl) URL.revokeObjectURL(e.objectUrl);
  }, 60_000);
}

/**
 * The source to hand <Image> / the video player for `url` (absolute or a
 * gateway-relative `/api/chat/file?…`): `{ source: { uri, headers? }, error }`.
 * `source` is null while a web blob is still loading.
 */
export function useAuthedSource(url) {
  const http = useChatHttp();
  const [state, setState] = useState({ source: null, error: null });
  useEffect(() => {
    if (!http.ready || !url) return undefined;
    const abs = absoluteUrl(http.origin, url);
    const headers = headersFor(abs, http);
    const authed = Object.keys(headers).length > 0;
    if (Platform.OS !== 'web' || !authed) {
      setState({ source: authed ? { uri: abs, headers } : { uri: abs }, error: null });
      return undefined;
    }
    let alive = true;
    setState({ source: null, error: null });
    const e = webBlobUrl(abs, headers);
    e.promise.then(
      (u) => { if (alive) setState({ source: { uri: u }, error: null }); },
      (err) => { if (alive) setState({ source: null, error: String(err?.message || err) }); },
    );
    return () => {
      alive = false;
      releaseBlob(abs);
    };
  }, [http, url]);
  return state;
}

// ── existence check, unfurl ────────────────────────────────────────────────

const existsCache = new Map();

/** HEAD the file route: bare paths detected loosely only show once they exist. */
export function fileExists(url) {
  let p = existsCache.get(url);
  if (!p) {
    p = getChatHttp().then(({ origin, headers }) =>
      fetch(absoluteUrl(origin, url), { method: 'HEAD', headers }).then((r) => r.ok).catch(() => false),
    );
    existsCache.set(url, p);
  }
  return p;
}

const unfurlCache = new Map();

/** Link preview metadata from /api/chat/unfurl ({ ok, title, description, siteName, image, favicon }). */
export function unfurl(url) {
  let p = unfurlCache.get(url);
  if (!p) {
    p = getChatHttp()
      .then(async ({ origin, headers }) => {
        if (!origin) return { ok: false, url, error: 'offline' };
        const res = await fetch(`${origin}/api/chat/unfurl?url=${encodeURIComponent(url)}`, { headers: { ...headers, accept: 'application/json' } });
        return res.json().catch(() => ({ ok: false, url, error: `HTTP ${res.status}` }));
      })
      .catch((e) => ({ ok: false, url, error: String(e?.message || e) }));
    unfurlCache.set(url, p);
  }
  return p;
}

// ── open / share a file ────────────────────────────────────────────────────

/**
 * Open a gateway file outside the chat: web → authed download; native →
 * download to the cache with the header, then the system share/open sheet
 * (PDF viewer, Files, another app).
 */
export async function openGatewayFile(url, name) {
  const { origin, headers } = await getChatHttp({ fresh: true });
  const abs = absoluteUrl(origin, url);
  const h = headersFor(abs, { origin, headers });
  const fileName = String(name || 'file').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'file';
  if (Platform.OS === 'web') {
    const res = await fetch(abs, { headers: h });
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
    const blobUrl = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fileName;
    a.target = '_blank';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    return 'downloaded';
  }
  const FS = require('expo-file-system');
  const Sharing = require('expo-sharing');
  const dest = new FS.File(FS.Paths.cache, fileName);
  try {
    if (dest.exists) dest.delete();
  } catch {
    /* stale cache entry */
  }
  const file = await FS.File.downloadFileAsync(abs, dest, { headers: h });
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, { dialogTitle: fileName });
    return 'shared';
  }
  await Share.share({ url: file.uri, title: fileName });
  return 'shared';
}
