/**
 * Group chat photos on the client: fetch (batched) + cache by version, set,
 * remove, and the in-browser crop → 512px WebP encode.
 *
 * Cache-busting: the gateway's `groupchat.photo.get` returns each photo with
 * its version; the client sends the versions it already has (`known`) and
 * only changed photos come back with bytes. A `groupchat` meta event (another
 * tab / device changed the photo) refetches that one group.
 *
 * Degrades to nothing (the member collage) on a gateway without the methods.
 */
import { GROUP_CHAT_EVENT, type GroupChatEvent } from "../../../../src/shared/group-chat/types.js";
import { GROUP_PHOTO_CLIENT_MAX_BYTES, GROUP_PHOTO_SIZE } from "../../../../src/shared/group-chat/photo.js";

type Client = {
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  supports?: (method: string) => boolean;
};

type Entry = { v: number; dataUrl: string };
const STORAGE_KEY = "infinibot.groupPhotos.v1";
const MAX_CACHED = 24;

const cache = new Map<string, Entry | null>();
/** Member ids per group (nav-row collage when there's no photo). */
const membersOf = new Map<string, string[]>();
const inflight = new Set<string>();
/** Keys asked of the gateway this page load (cached ones are re-confirmed once). */
const checked = new Set<string>();
const listeners = new Set<() => void>();
let loaded = false;
let lastClient: Client | null = null;

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const obj = raw ? (JSON.parse(raw) as Record<string, Entry>) : {};
    for (const [k, e] of Object.entries(obj)) if (e && typeof e.v === "number" && typeof e.dataUrl === "string") cache.set(k, e);
  } catch {
    /* ignore */
  }
}

function save(): void {
  try {
    const entries = [...cache.entries()].filter((e): e is [string, Entry] => Boolean(e[1])).slice(-MAX_CACHED);
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* quota: the in-memory cache still works */
  }
}

function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

export function subscribeGroupPhotos(fn: () => void): () => void {
  load();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function supportsGroupPhotos(client: Client | null | undefined): boolean {
  return Boolean(client && (!client.supports || client.supports("groupchat.photo.get")));
}

/** Cached photo data URL (null = none / not loaded → render the member collage). */
export function groupPhotoUrl(key: string | null | undefined): string | null {
  if (!key) return null;
  load();
  return cache.get(key)?.dataUrl ?? null;
}

/** Up to 4 member ids of a group (null until loaded). */
export function groupMembersOf(key: string): string[] | null {
  return membersOf.get(key) ?? null;
}

export function groupPhotoVersion(key: string): number | null {
  load();
  return cache.get(key)?.v ?? null;
}

/** Fetch (or confirm) the photos of these group keys. Fire-and-forget safe. */
export async function ensureGroupPhotos(client: Client | null | undefined, keys: string[], force = false): Promise<void> {
  if (!client || !supportsGroupPhotos(client)) return;
  lastClient = client;
  load();
  const want = [...new Set(keys)].filter((k) => /:groupchat-/.test(k) && !inflight.has(k) && (force || !cache.has(k) || !checked.has(k)));
  if (!want.length) return;
  for (const k of want) inflight.add(k);
  try {
    const known: Record<string, number> = {};
    for (const k of want) {
      const v = cache.get(k)?.v;
      if (v) known[k] = v;
    }
    const res = await client.request<{
      photos?: Record<string, { v: number | null; dataUrl?: string | null; unchanged?: boolean; members?: string[] } | null>;
    }>(
      "groupchat.photo.get",
      { keys: want, known },
    );
    let changed = false;
    for (const k of want) {
      checked.add(k);
      const p = res?.photos?.[k];
      if (Array.isArray(p?.members) && p.members.join() !== (membersOf.get(k) ?? []).join()) {
        membersOf.set(k, p.members);
        changed = true;
      }
      if (p?.unchanged) continue;
      const next = p?.dataUrl && p.v ? { v: p.v, dataUrl: p.dataUrl } : null;
      if ((cache.get(k)?.v ?? null) !== (next?.v ?? null)) changed = true;
      cache.set(k, next);
    }
    if (changed) {
      save();
      notify();
    }
  } catch {
    /* older gateway / transient: keep the collage */
  } finally {
    for (const k of want) inflight.delete(k);
  }
}

/** Gateway events: a group's meta changed (maybe its photo) → refetch that one. */
export function handleGroupPhotoEvent(event: string, payload: unknown, client?: Client | null): void {
  if (event !== GROUP_CHAT_EVENT) return;
  const e = payload as GroupChatEvent | undefined;
  if (e?.type !== "meta" || !e.groupKey) return;
  const c = client ?? lastClient;
  if (c) void ensureGroupPhotos(c, [e.groupKey], true);
}

/** Note a version seen in groupchat.get (refetch if it differs from the cache). */
export function noteGroupPhotoVersion(client: Client | null | undefined, key: string, v: number | null | undefined): void {
  load();
  const have = cache.get(key)?.v ?? null;
  if ((v ?? null) === have && cache.has(key)) return;
  if (!v) {
    if (cache.get(key)) {
      cache.set(key, null);
      save();
      notify();
    }
    return;
  }
  void ensureGroupPhotos(client, [key], true);
}

export async function setGroupPhoto(client: Client, key: string, dataUrl: string): Promise<number> {
  const res = await client.request<{ v: number }>("groupchat.photo.set", { key, data: dataUrl, mimeType: dataUrl.slice(5, dataUrl.indexOf(";")) });
  cache.set(key, { v: res.v, dataUrl });
  checked.add(key);
  save();
  notify();
  return res.v;
}

export async function clearGroupPhoto(client: Client, key: string): Promise<void> {
  await client.request("groupchat.photo.clear", { key });
  cache.set(key, null);
  checked.add(key);
  save();
  notify();
}

/** Readable message for a failed set (scope errors → owner/admin wording). */
export function groupPhotoErrorText(err: unknown): string {
  const msg = String((err as Error)?.message ?? err);
  if (/operator\.admin|missing scope/i.test(msg)) return "Only the group's owner or an admin can change its photo.";
  if (/unknown method|not found.*method/i.test(msg)) return "This gateway needs a restart before group photos work.";
  return msg.replace(/^Error:\s*/, "");
}

// ── crop + encode ─────────────────────────────────────────────────────────

export type CropState = { scale: number; dx: number; dy: number };

/**
 * Draw `img` into a square of `size`, covering it at `scale` (1 = cover) with
 * the image centre offset by dx/dy (fractions of the square). Pure geometry,
 * shared by the preview and the export.
 */
export function cropRect(w: number, h: number, size: number, crop: CropState) {
  const cover = Math.max(size / w, size / h) * Math.max(1, crop.scale);
  const dw = w * cover;
  const dh = h * cover;
  const maxX = Math.max(0, (dw - size) / 2);
  const maxY = Math.max(0, (dh - size) / 2);
  const ox = Math.max(-maxX, Math.min(maxX, crop.dx * size));
  const oy = Math.max(-maxY, Math.min(maxY, crop.dy * size));
  return { x: (size - dw) / 2 + ox, y: (size - dh) / 2 + oy, w: dw, h: dh };
}

/** Encode the cropped square as WebP (JPEG where WebP encode is missing), under the size target. */
export async function encodeCroppedPhoto(img: CanvasImageSource & { width: number; height: number }, crop: CropState): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = GROUP_PHOTO_SIZE;
  canvas.height = GROUP_PHOTO_SIZE;
  const ctx = canvas.getContext("2d")!;
  const iw = (img as HTMLImageElement).naturalWidth || img.width;
  const ih = (img as HTMLImageElement).naturalHeight || img.height;
  const r = cropRect(iw, ih, GROUP_PHOTO_SIZE, crop);
  ctx.fillStyle = "#111";
  ctx.fillRect(0, 0, GROUP_PHOTO_SIZE, GROUP_PHOTO_SIZE);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, r.x, r.y, r.w, r.h);
  for (const q of [0.86, 0.75, 0.6, 0.45]) {
    let url = canvas.toDataURL("image/webp", q);
    if (!url.startsWith("data:image/webp")) url = canvas.toDataURL("image/jpeg", q);
    if (url.length * 0.75 <= GROUP_PHOTO_CLIENT_MAX_BYTES) return url;
  }
  return canvas.toDataURL("image/jpeg", 0.4);
}

export const GROUP_PHOTO_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
export const GROUP_PHOTO_PICK_MAX_BYTES = 15 * 1024 * 1024;

/** Load a picked file as an image (rejects SVG / non-images / huge files). */
export function loadPickedImage(file: File): Promise<HTMLImageElement> {
  if (/svg/i.test(file.type) || /\.svg$/i.test(file.name)) return Promise.reject(new Error("SVG images aren't allowed. Use a PNG, JPEG or WebP."));
  if (file.type && !GROUP_PHOTO_ACCEPT.split(",").includes(file.type) && !/^image\/(heic|heif)$/.test(file.type))
    return Promise.reject(new Error("That file isn't a supported image. Use a PNG, JPEG or WebP."));
  if (file.size > GROUP_PHOTO_PICK_MAX_BYTES) return Promise.reject(new Error("That image is too big (max 15 MB)."));
  return loadImageUrl(URL.createObjectURL(file), true);
}

export function loadImageUrl(src: string, revoke = false): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    if (/^https?:/i.test(src)) img.crossOrigin = "anonymous";
    img.onload = () => {
      if (revoke) URL.revokeObjectURL(src);
      resolve(img);
    };
    img.onerror = () => {
      if (revoke) URL.revokeObjectURL(src);
      reject(new Error("That image couldn't be opened."));
    };
    img.src = src;
  });
}

/** Tests only. */
export function resetGroupPhotosForTest(): void {
  cache.clear();
  membersOf.clear();
  checked.clear();
  inflight.clear();
  listeners.clear();
  loaded = true;
  lastClient = null;
}
