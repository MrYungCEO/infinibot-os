/**
 * Appearance → Background: a photo behind the whole app (built-in or
 * uploaded), its blur, a dim/tint scrim and the glass clarity.
 *
 * A per-user server-side preference (`ui.appearance.*`,
 * src/gateway/server-methods/ui-appearance.ts; contract in
 * ui-appearance.ts), so it follows the user across desktop, Cloud and
 * mobile. localStorage is only the first-paint cache.
 *
 * Rendering: ONE fixed layer (.ib-bg-photo) under the app with the blur
 * applied once via `filter` on that layer, so panels never blur a blurred
 * page twice. The scrim is raised automatically (glass-materials.ts
 * requiredScrim) so secondary text on the clearest glass stays WCAG AA over
 * any photo; the user's dim slider is the floor.
 */

import { appAssetUrl } from "../app-base";
import {
  photoExtremes,
  requiredScrim,
  type GlassTheme,
} from "../glass-materials";

export interface AppearanceRecord {
  backgroundPhoto: string | null;
  backgroundBlur: number;
  backgroundDim: number;
  glassClarity: number;
  orbPhoto: string | null;
  photoId: string | null;
  updatedAt: number;
}

export const APPEARANCE_DEFAULTS: AppearanceRecord = Object.freeze({
  backgroundPhoto: null,
  backgroundBlur: 12,
  backgroundDim: 25,
  glassClarity: 60,
  orbPhoto: null,
  photoId: null,
  updatedAt: 0,
}) as AppearanceRecord;

export interface BuiltinBackground {
  id: string;
  label: string;
  tone: GlassTheme;
}

/** Shipped in ui/public/backgrounds (Unsplash License, see CREDITS.md). */
export const BUILTIN_BACKGROUNDS: BuiltinBackground[] = [
  { id: "lounge", label: "Lounge", tone: "light" },
  { id: "dunes", label: "Dunes", tone: "light" },
  { id: "alpenglow", label: "Alpenglow", tone: "dark" },
  { id: "city-night", label: "City night", tone: "dark" },
  { id: "lake", label: "Morning lake", tone: "light" },
  { id: "forest-mist", label: "Forest mist", tone: "dark" },
  { id: "coast", label: "Coast", tone: "light" },
  { id: "summit-night", label: "Summit night", tone: "dark" },
];

export const APPEARANCE_CACHE_KEY = "infinibot.appearance.v1";
export const APPEARANCE_PHOTO_CACHE_KEY = "infinibot.appearance.photo.v1";
const STATS_CACHE_KEY = "infinibot.appearance.stats.v1";
export const APPEARANCE_EVENT = "infinibot:appearance";
export const APPEARANCE_CHANGED_EVENT = "ui.appearance.changed";

type Client = {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  subscribe?: (handler: (evt: { event?: string; payload?: unknown }) => void) => () => void;
};

// ── Normalisation (mirrors the server; the server stays authoritative) ──

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n))) : fallback;
}

const PHOTO_RE = /^(custom|builtin:[a-z0-9][a-z0-9-]{0,40})$/;

export function normalizeRecord(raw: unknown): AppearanceRecord {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const photo = (v: unknown, extra: string[] = []) =>
    typeof v === "string" && (PHOTO_RE.test(v) || extra.includes(v)) ? v : null;
  return {
    backgroundPhoto: photo(r.backgroundPhoto),
    backgroundBlur: clampInt(r.backgroundBlur, 0, 40, APPEARANCE_DEFAULTS.backgroundBlur),
    backgroundDim: clampInt(r.backgroundDim, 0, 80, APPEARANCE_DEFAULTS.backgroundDim),
    glassClarity: clampInt(r.glassClarity, 0, 100, APPEARANCE_DEFAULTS.glassClarity),
    orbPhoto: photo(r.orbPhoto, ["inherit", "none"]),
    photoId: typeof r.photoId === "string" ? r.photoId : null,
    updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : 0,
  };
}

/** URL of a photo ref (built-in path, or the cached custom data URL). */
export function photoUrl(ref: string | null, customDataUrl: string | null = _customDataUrl): string | null {
  if (!ref) return null;
  if (ref === "custom") return customDataUrl;
  const id = ref.startsWith("builtin:") ? ref.slice(8) : "";
  return BUILTIN_BACKGROUNDS.some((b) => b.id === id) ? appAssetUrl(`./backgrounds/${id}.jpg`) : null;
}

export function thumbUrl(id: string): string {
  return appAssetUrl(`./backgrounds/${id}.thumb.jpg`);
}

// ── Cache ──

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readJson<T>(key: string): T | null {
  try {
    const raw = storage()?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): boolean {
  try {
    storage()?.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // quota — the server copy is the source of truth
  }
}

// ── State ──

let _record: AppearanceRecord = normalizeRecord(readJson(APPEARANCE_CACHE_KEY) ?? APPEARANCE_DEFAULTS);
let _customDataUrl: string | null = (() => {
  const c = readJson<{ photoId?: string; dataUrl?: string }>(APPEARANCE_PHOTO_CACHE_KEY);
  return c?.dataUrl && c.photoId && c.photoId === _record.photoId ? c.dataUrl : null;
})();
let _client: Client | null = null;
let _unsub: (() => void) | null = null;
let _localVersion = 0;
let _effectiveScrim = _record.backgroundDim / 100;
let _lastError: string | null = null;
const _listeners = new Set<(r: AppearanceRecord) => void>();
const _stats: Record<string, { bright: number; dark: number; mean: number }> =
  readJson<Record<string, { bright: number; dark: number; mean: number }>>(STATS_CACHE_KEY) ?? {};

export function getAppearance(): AppearanceRecord {
  return _record;
}

/** The scrim actually applied (≥ the user's dim when the photo needs it for AA). */
export function getEffectiveScrim(): number {
  return _effectiveScrim;
}

export function getAppearanceError(): string | null {
  return _lastError;
}

export function onAppearanceChange(fn: (r: AppearanceRecord) => void): () => void {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

function emit(): void {
  for (const fn of _listeners) {
    try {
      fn(_record);
    } catch {
      /* a listener must not break the others */
    }
  }
  try {
    globalThis.dispatchEvent?.(new CustomEvent(APPEARANCE_EVENT, { detail: _record }));
  } catch {
    /* non-DOM env */
  }
}

function currentTheme(): GlassTheme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function statsKey(ref: string): string {
  return ref === "custom" ? `custom:${_record.photoId ?? ""}` : ref;
}

/** Sample the photo once at 48×27 (≈ what the blurred layer shows). */
function samplePhoto(url: string, key: string): void {
  if (typeof Image === "undefined" || typeof document === "undefined" || _stats[key]) return;
  const img = new Image();
  img.decoding = "async";
  img.onload = () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = 48;
      canvas.height = 27;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 48, 27);
      _stats[key] = photoExtremes(ctx.getImageData(0, 0, 48, 27).data);
      writeJson(STATS_CACHE_KEY, _stats);
      applyToDom();
    } catch {
      /* tainted canvas etc. — keep the conservative scrim */
    }
  };
  img.src = url;
}

/** Compute the scrim for the current record/theme (conservative until sampled). */
export function computeScrim(
  record: AppearanceRecord = _record,
  theme: GlassTheme = currentTheme(),
  stats: { bright: number; dark: number } | undefined = record.backgroundPhoto
    ? _stats[statsKey(record.backgroundPhoto)]
    : undefined,
): number {
  const dim = record.backgroundDim / 100;
  if (!record.backgroundPhoto) return dim;
  const extreme = stats ? (theme === "dark" ? stats.bright : stats.dark) : theme === "dark" ? 1 : 0;
  return requiredScrim(theme, extreme, record.glassClarity / 100, dim);
}

let _layer: HTMLDivElement | null = null;
let _img: HTMLDivElement | null = null;
let _themeObserver: MutationObserver | null = null;

function ensureLayer(): void {
  if (_layer || typeof document === "undefined" || !document.body) return;
  _layer = document.createElement("div");
  _layer.className = "ib-bg-photo";
  _layer.setAttribute("aria-hidden", "true");
  _img = document.createElement("div");
  _img.className = "ib-bg-photo__img";
  _layer.appendChild(_img);
  document.body.prepend(_layer);
}

/** Reflect the record onto <html> + the fixed photo layer. */
export function applyToDom(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const r = _record;
  root.style.setProperty("--glass-clarity", String(r.glassClarity / 100));
  const url = photoUrl(r.backgroundPhoto);
  if (!url) {
    root.removeAttribute("data-bg-photo");
    root.removeAttribute("data-bg-tone");
    _effectiveScrim = r.backgroundDim / 100;
    if (_layer) _layer.hidden = true;
    return;
  }
  if (!document.body) {
    document.addEventListener("DOMContentLoaded", () => applyToDom(), { once: true });
    return;
  }
  ensureLayer();
  if (!_layer || !_img) return;
  const key = statsKey(r.backgroundPhoto!);
  const theme = currentTheme();
  _effectiveScrim = computeScrim(r, theme);
  root.setAttribute("data-bg-photo", r.backgroundPhoto!.startsWith("builtin:") ? r.backgroundPhoto!.slice(8) : "custom");
  const stats = _stats[key];
  root.setAttribute("data-bg-tone", stats ? (stats.mean > 0.5 ? "light" : "dark") : "unknown");
  root.style.setProperty("--bg-photo-blur", `${r.backgroundBlur}px`);
  root.style.setProperty("--bg-scrim", _effectiveScrim.toFixed(3));
  const css = `url("${url.replace(/"/g, "%22")}")`;
  if (_img.style.backgroundImage !== css) _img.style.backgroundImage = css;
  _layer.hidden = false;
  if (!stats) samplePhoto(url, key);
  if (!_themeObserver && typeof MutationObserver !== "undefined") {
    _themeObserver = new MutationObserver(() => {
      const next = computeScrim();
      if (Math.abs(next - _effectiveScrim) > 0.001) applyToDom();
    });
    _themeObserver.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  }
}

function adopt(record: AppearanceRecord, opts: { persist?: boolean } = {}): void {
  _record = record;
  writeJson(APPEARANCE_CACHE_KEY, record);
  applyToDom();
  if (opts.persist !== false) emit();
}

/** First paint: apply the cached record before the gateway answers. */
export function bootAppearance(): void {
  applyToDom();
  if (typeof window !== "undefined") {
    (window as unknown as { __ibAppearance?: unknown }).__ibAppearance = {
      get: getAppearance,
      set: setAppearance,
      reset: resetAppearance,
      scrim: getEffectiveScrim,
    };
  }
}

async function loadCustomPhoto(client: Client): Promise<void> {
  if (_record.backgroundPhoto !== "custom" && _record.orbPhoto !== "custom") return;
  if (_customDataUrl && readJson<{ photoId?: string }>(APPEARANCE_PHOTO_CACHE_KEY)?.photoId === _record.photoId) return;
  const res = await client.request<{ dataUrl?: string | null; photoId?: string | null }>("ui.appearance.photo.get", {});
  if (res?.dataUrl) {
    _customDataUrl = res.dataUrl;
    writeJson(APPEARANCE_PHOTO_CACHE_KEY, { photoId: res.photoId ?? _record.photoId, dataUrl: res.dataUrl });
    applyToDom();
    emit();
  }
}

function isUnknownMethod(err: unknown): boolean {
  const msg = String((err as { message?: unknown })?.message ?? err ?? "").toLowerCase();
  return msg.includes("unknown method") || msg.includes("method not found") || msg.includes("not allowed");
}

/** Load the server copy (on every connect) and follow peer changes. */
export async function hydrateAppearance(client: Client | null | undefined): Promise<AppearanceRecord> {
  if (!client) return _record;
  if (_client !== client) {
    _unsub?.();
    _client = client;
    _unsub =
      client.subscribe?.((evt) => {
        if (evt?.event !== APPEARANCE_CHANGED_EVENT) return;
        const at = (evt.payload as { updatedAt?: number } | undefined)?.updatedAt ?? 0;
        if (at && at <= _record.updatedAt) return; // our own write echoing back
        void hydrateAppearance(client);
      }) ?? null;
  }
  const startedAt = _localVersion;
  try {
    const res = await client.request("ui.appearance.get", {});
    if (startedAt === _localVersion) {
      const next = normalizeRecord(res);
      const changed = JSON.stringify(next) !== JSON.stringify(_record);
      if (changed) adopt(next);
      await loadCustomPhoto(client);
    }
  } catch (err) {
    // A gateway from before this feature keeps the cached look.
    if (!isUnknownMethod(err)) _lastError = String((err as Error)?.message ?? err);
  }
  return _record;
}

let _saveTimer: ReturnType<typeof setTimeout> | null = null;
let _pendingPatch: Partial<AppearanceRecord> = {};
/** Every caller waiting on the debounced save (a newer edit supersedes the timer, not the promise). */
let _waiters: Array<() => void> = [];

async function flushSave(client: Client): Promise<void> {
  const send = _pendingPatch;
  const waiters = _waiters;
  _pendingPatch = {};
  _waiters = [];
  _saveTimer = null;
  try {
    const saved = normalizeRecord(await client.request("ui.appearance.set", { patch: send }));
    _lastError = null;
    // Keep a newer local edit; otherwise take the server's clamped copy.
    if (!Object.keys(_pendingPatch).length) adopt(saved, { persist: false });
  } catch (err) {
    _lastError = isUnknownMethod(err)
      ? "This gateway is older than the background feature — saved on this device only."
      : `Couldn't save appearance: ${String((err as Error)?.message ?? err)}`;
    emit();
  } finally {
    for (const done of waiters) done();
  }
}

/**
 * Optimistic update: applied to the DOM immediately (slider drags stay at
 * 60 fps), persisted with a short debounce as ONE merged patch.
 */
export function setAppearance(patch: Partial<AppearanceRecord>, opts: { debounceMs?: number } = {}): Promise<void> {
  _localVersion += 1;
  const next = normalizeRecord({ ..._record, ...patch, updatedAt: Date.now() });
  if (next.backgroundPhoto === "custom" && !_customDataUrl) next.backgroundPhoto = _record.backgroundPhoto;
  adopt(next);
  _pendingPatch = { ..._pendingPatch, ...patch };
  const client = _client;
  if (!client) return Promise.resolve();
  if (_saveTimer) clearTimeout(_saveTimer);
  const done = new Promise<void>((resolve) => _waiters.push(resolve));
  _saveTimer = setTimeout(() => void flushSave(client), opts.debounceMs ?? 250);
  return done;
}

export async function resetAppearance(): Promise<void> {
  _localVersion += 1;
  _customDataUrl = null;
  try {
    storage()?.removeItem(APPEARANCE_PHOTO_CACHE_KEY);
  } catch {
    /* ignore */
  }
  adopt({ ...APPEARANCE_DEFAULTS, updatedAt: Date.now() });
  if (!_client) return;
  try {
    adopt(normalizeRecord(await _client.request("ui.appearance.reset", {})), { persist: false });
    _lastError = null;
  } catch (err) {
    _lastError = `Couldn't reset: ${String((err as Error)?.message ?? err)}`;
    emit();
  }
}

export const MAX_UPLOAD_EDGE = 2560;

/** Downscale to ≤ 2560 px and re-encode as JPEG (strips EXIF/GPS too). */
export async function prepareUpload(file: Blob): Promise<string> {
  if (!/^image\/(jpeg|png|webp|avif|gif|bmp|heic|heif)$/i.test(file.type || "")) {
    throw new Error("Choose a JPEG, PNG or WebP photo.");
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_UPLOAD_EDGE / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't process images.");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  let q = 0.86;
  let url = canvas.toDataURL("image/jpeg", q);
  while (url.length > 5.5 * 1024 * 1024 && q > 0.5) {
    q -= 0.12;
    url = canvas.toDataURL("image/jpeg", q);
  }
  return url;
}

/** Upload a photo from the user's device and switch to it. */
export async function uploadAppearancePhoto(file: Blob): Promise<void> {
  const dataUrl = await prepareUpload(file);
  _localVersion += 1;
  if (!_client) throw new Error("Not connected to the gateway.");
  const saved = normalizeRecord(await _client.request("ui.appearance.photo.upload", { dataUrl }));
  _customDataUrl = dataUrl;
  writeJson(APPEARANCE_PHOTO_CACHE_KEY, { photoId: saved.photoId, dataUrl });
  _lastError = null;
  adopt(saved);
}

export function hasCustomPhoto(): boolean {
  return Boolean(_customDataUrl);
}

/** Test hook: reset module state. */
export function __resetAppearanceForTests(): void {
  _record = normalizeRecord(APPEARANCE_DEFAULTS);
  _customDataUrl = null;
  _client = null;
  _unsub = null;
  _localVersion = 0;
  _lastError = null;
  _pendingPatch = {};
  _waiters = [];
  if (_saveTimer) clearTimeout(_saveTimer);
  _saveTimer = null;
  for (const k of Object.keys(_stats)) delete _stats[k];
  _listeners.clear();
}

export function __setStatsForTests(key: string, s: { bright: number; dark: number; mean: number }): void {
  _stats[key] = s;
}
