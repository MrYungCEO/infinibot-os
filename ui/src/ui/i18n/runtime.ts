/**
 * Full-app translation runtime: one place that owns the active UI locale.
 *
 *   setting ("auto" | locale) ──resolve──▶ locale
 *     ├─ <html lang dir>  (RTL for ar)
 *     ├─ Intl defaults    (dates / numbers / currency follow the UI locale)
 *     ├─ catalog          static i18n/<locale>.json + t() table + runtime cache
 *     └─ DomTranslator    rewrites rendered text (document + open shadow roots)
 *
 * Runtime fallback for strings the static catalog does not know yet (dynamic
 * or new text, plugin data): misses are batched + debounced, looked up in the
 * IndexedDB cache, then translated on the user's own device — the browser's
 * on-device Translator API when available, else the gateway's `i18n.translate`
 * (the user's own brain, cached server-side per locale). Results are cached
 * and applied in place. Nothing leaves the user's own InfiniBot.
 */
import { Catalog, tidyCjk } from "./catalog.js";
import { DomTranslator } from "./dom-translator.js";
import { intlTag, isRtl, resolveLocaleSetting, type UiLocale, type UiLocaleSetting } from "./locales.js";
import { isTranslatableText, normalizeText } from "./text-rules.js";

type GatewayLike = {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  supports?: (method: string) => boolean;
  serverMethods?: ReadonlySet<string> | null;
};

/** true / false once the gateway advertised its methods; null = not known yet. */
function gatewaySupports(gw: GatewayLike, method: string): boolean | null {
  if (!gw.serverMethods) return gw.supports ? null : true;
  return gw.supports ? gw.supports(method) : true;
}

const catalogs = new Map<string, Catalog>();
const loading = new Map<string, Promise<Catalog>>();
let extraEntries: ((locale: UiLocale) => Iterable<[string, string]>) | null = null;
let activeLocale: UiLocale = "en";
let activeSetting: UiLocaleSetting = "auto";
let translator: DomTranslator | null = null;
const listeners = new Set<(locale: UiLocale) => void>();

/** Register the key-based t() table so both systems share one catalog. */
export function registerCatalogSource(fn: (locale: UiLocale) => Iterable<[string, string]>): void {
  extraEntries = fn;
  for (const [loc, cat] of catalogs) cat.addAll(fn(loc as UiLocale));
}

export function getUiLocale(): UiLocale {
  return activeLocale;
}

export function getUiLocaleSetting(): UiLocaleSetting {
  return activeSetting;
}

export function onUiLocaleChange(cb: (locale: UiLocale) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Synchronous lookup in the active catalog (null = unknown / English). */
export function translateText(text: string, locale: UiLocale = activeLocale): string | null {
  if (locale === "en") return null;
  return catalogs.get(locale)?.lookup(text) ?? null;
}

/**
 * For text drawn on a canvas / WebGL (no DOM text node to translate):
 * the translation in the active locale, else the English source.
 */
export function trUi(text: string): string {
  return translateText(text) ?? text;
}

/**
 * A sentence composed at runtime, translated as a whole:
 * trFmt("{n} agents are ready.", { n: 3 }). The English template is the
 * catalog key (extracted from this call), so word order stays natural.
 */
export function trFmt(english: string, params: Record<string, string | number> = {}): string {
  const tpl = translateText(english) ?? english;
  return tidyCjk(activeLocale, tpl.replace(/\{(\w+)\}/g, (whole, k: string) => (k in params ? String(params[k]) : whole)));
}

async function fetchJson(url: string): Promise<Record<string, string>> {
  try {
    const res = await fetch(url);
    if (!res.ok) return {};
    const j = (await res.json()) as { entries?: Record<string, string> };
    return j.entries ?? {};
  } catch {
    return {};
  }
}

/**
 * Where the static bundles live: next to index.html (Vite copies ui/public/i18n
 * into the build root). Derived from the app's own module script so it works
 * at "/", under a base path ("/app" on the cloud, controlUi.basePath) and in
 * Electron (file://). Kept import-free on purpose: this module is imported by
 * i18n.ts, which navigation.ts imports — app-base.ts would make a cycle.
 */
/** Changes with every UI build (the hashed entry chunk), so a UI swap never serves a stale catalog. */
function buildVersion(): string {
  try {
    const src = document.querySelector<HTMLScriptElement>('script[type="module"][src*="assets/"]')?.src ?? "";
    return /assets\/([\w.-]+?)\.js/.exec(src)?.[1] ?? "1";
  } catch {
    return "1";
  }
}

export function catalogUrl(locale: string): string {
  const file = `i18n/${locale}.json?v=${encodeURIComponent(buildVersion())}`;
  try {
    const configured = (window as unknown as { __INFINIBOT_CONTROL_UI_BASE_PATH__?: string }).__INFINIBOT_CONTROL_UI_BASE_PATH__;
    if (typeof configured === "string" && configured.trim()) return `${configured.trim().replace(/\/+$/, "")}/${file}`;
    // Electron / file://: next to index.html
    if (location.protocol === "file:") return new URL(file, document.baseURI).href;
    // Cloud build: Vite base "/app/"; root builds use "./" → served from "/"
    const viteBase = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
    if (viteBase.startsWith("/")) return `${viteBase.replace(/\/+$/, "")}/${file}`;
  } catch {
    /* fall through */
  }
  return `/${file}`;
}

/** Load (once) the catalog for a locale: static bundle + t() table + caches. */
export function loadCatalog(locale: UiLocale): Promise<Catalog> {
  const have = catalogs.get(locale);
  if (have) return Promise.resolve(have);
  const pending = loading.get(locale);
  if (pending) return pending;
  const p = (async () => {
    const cat = new Catalog(locale);
    const [bundle, cached] = await Promise.all([fetchJson(catalogUrl(locale)), idbLoad(locale)]);
    cat.addAll(bundle);
    cat.addAll(cached);
    if (extraEntries) cat.addAll(extraEntries(locale));
    catalogs.set(locale, cat);
    loading.delete(locale);
    return cat;
  })();
  loading.set(locale, p);
  return p;
}

/** Seed a catalog directly (tests, server-pushed entries). */
export function seedCatalog(locale: UiLocale, entries: Record<string, string>): Catalog {
  const cat = catalogs.get(locale) ?? new Catalog(locale);
  cat.addAll(entries);
  catalogs.set(locale, cat);
  return cat;
}

function applyDocumentLocale(locale: UiLocale): void {
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  html.lang = intlTag(locale);
  html.dir = isRtl(locale) ? "rtl" : "ltr";
  html.dataset.uiLocale = locale;
  installIntlDefaults();
}

/**
 * Switch the whole UI. Instant: the DOM is re-translated in place, no reload.
 * The catalog is fetched once per locale (≈1-3 MB static JSON, cached).
 */
export async function setUiLocale(setting: UiLocaleSetting): Promise<UiLocale> {
  activeSetting = setting;
  const locale = resolveLocaleSetting(setting);
  const changed = locale !== activeLocale;
  activeLocale = locale;
  applyDocumentLocale(locale);
  if (typeof window === "undefined") return locale;
  if (!translator) {
    translator = new DomTranslator(window);
    // Lit assigns adoptedStyleSheets right after attachShadow (replacing the
    // array), so adopt one microtask later.
    translator.onRoot = (root) => queueMicrotask(() => adoptLocaleSheet(root));
  }
  updateLocaleSheet(locale);
  installLanguageChangeListener();
  syncPreference(setting, locale);
  if (locale === "en") {
    translator.setTranslator(null);
  } else {
    // First switch at boot: keep the English frame from flashing while the
    // catalog loads (capped so a slow network never hides the app).
    const cloak = !catalogs.has(locale) && !booted ? cloakDocument() : null;
    booted = true;
    try {
      await loadCatalog(locale);
    } finally {
      cloak?.();
    }
    if (activeLocale !== locale) return activeLocale; // superseded by a newer switch
    translator.setTranslator((s) => translateText(s, locale), queueMiss);
  }
  if (changed) for (const cb of listeners) {
    try {
      cb(locale);
    } catch {
      /* ignore */
    }
  }
  return locale;
}

// Tell the gateway (per user / per cloud tenant) so agents reply in this
// language and the mobile app can follow. Retries until a client is connected.
let prefWanted: { setting: string; locale: string } | null = null;
let prefSent = "";
let prefTimer: ReturnType<typeof setTimeout> | null = null;
function syncPreference(setting: UiLocaleSetting, locale: UiLocale): void {
  prefWanted = { setting, locale };
  if (!prefTimer) prefTimer = setTimeout(trySyncPreference, 50);
}
let prefTries = 0;
function trySyncPreference(): void {
  prefTimer = null;
  const want = prefWanted;
  if (!want) return;
  const sig = `${want.setting}|${want.locale}`;
  if (sig === prefSent) return;
  const gw = gateway();
  const ok = gw ? gatewaySupports(gw, "i18n.preference.set") : null;
  if (!gw || ok === null) {
    if (prefTries++ < 120) prefTimer = setTimeout(trySyncPreference, 2000);
    return;
  }
  if (ok === false) return; // gateway build without i18n (restart pending)
  gw.request("i18n.preference.set", want).then(
    () => {
      prefSent = sig;
    },
    (err: unknown) => {
      // older gateway (method unknown until restart): stop quietly
      if (!/unknown method/i.test(String((err as Error)?.message ?? err)) && prefTries++ < 120) prefTimer = setTimeout(trySyncPreference, 4000);
    },
  );
}

// ── Script-aware CSS ────────────────────────────────────────────────────
// Letter-spacing (eyebrows, mono labels) breaks Arabic letter joining and
// Devanagari/Thai clusters, and looks wrong in CJK. User content inside an RTL
// UI keeps its own direction (bidi isolation). Adopted into the document and
// every open shadow root (Lit styles live there).
const NO_TRACKING = new Set(["ar", "zh", "ja", "ko", "hi", "th"]);
let localeSheet: CSSStyleSheet | null = null;
function sheet(): CSSStyleSheet | null {
  if (localeSheet) return localeSheet;
  try {
    localeSheet = new CSSStyleSheet();
  } catch {
    localeSheet = null;
  }
  return localeSheet;
}
function updateLocaleSheet(locale: UiLocale): void {
  const s = sheet();
  if (!s) return;
  const rules: string[] = [];
  if (NO_TRACKING.has(locale)) rules.push("*, *::before, *::after { letter-spacing: normal !important; }");
  if (isRtl(locale)) rules.push("[data-user-content], .chat-text, .wc-bubble, .wc-md, input, textarea { unicode-bidi: plaintext; }");
  // The UI's mono label font (JetBrains Mono / SF Mono) has no Arabic glyphs, so
  // Arabic in eyebrows/badges fell back to a monospace Arabic font. Map the
  // Arabic ranges of those families to a proportional Arabic face (code stays
  // monospace: only Arabic letters are re-routed).
  if (locale === "ar") {
    const range = "U+0600-06FF, U+0750-077F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF";
    // local() matches full / PostScript names, one face per weight.
    const faces = [
      { weight: "100 549", src: 'local("Noto Sans Arabic Regular"), local("NotoSansArabic-Regular"), local("Noto Naskh Arabic Regular"), local("Geeza Pro"), local("Segoe UI"), local("Tahoma")' },
      { weight: "550 900", src: 'local("Noto Sans Arabic Bold"), local("NotoSansArabic-Bold"), local("Noto Naskh Arabic Bold"), local("Geeza Pro Bold"), local("Segoe UI Bold"), local("Tahoma Bold")' },
    ];
    for (const fam of ["JetBrains Mono", "SF Mono", "Fira Code"]) {
      for (const f of faces) rules.push(`@font-face { font-family: "${fam}"; src: ${f.src}; font-weight: ${f.weight}; unicode-range: ${range}; }`);
    }
  }
  try {
    s.replaceSync(rules.join("\n"));
  } catch {
    /* ignore */
  }
  if (typeof document !== "undefined") adoptLocaleSheet(document);
}
function adoptLocaleSheet(root: Document | ShadowRoot): void {
  const s = sheet();
  if (!s) return;
  try {
    if (!root.adoptedStyleSheets.includes(s)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, s];
  } catch {
    /* old browsers */
  }
}

let booted = false;
function cloakDocument(): () => void {
  const el = document.documentElement;
  const prev = el.style.visibility;
  el.style.visibility = "hidden";
  let done = false;
  const undo = () => {
    if (done) return;
    done = true;
    el.style.visibility = prev;
  };
  setTimeout(undo, 1500);
  return () => requestAnimationFrame(undo);
}

let langListener = false;
/** "Auto" follows the device: re-resolve when the OS/browser language changes. */
function installLanguageChangeListener(): void {
  if (langListener || typeof window === "undefined") return;
  langListener = true;
  window.addEventListener("languagechange", () => {
    if (activeSetting === "auto") void setUiLocale("auto");
  });
}

// ── Intl defaults ───────────────────────────────────────────────────────
// 385 call sites use toLocaleString()/toLocaleDateString() with no locale, which
// follows the BROWSER language. Make "no locale given" follow the UI locale.
let intlInstalled = false;
function installIntlDefaults(): void {
  if (intlInstalled || typeof window === "undefined") return;
  intlInstalled = true;
  const pick = (locales: unknown) => (locales === undefined || (Array.isArray(locales) && !locales.length)) && activeLocale !== "en" ? intlTag(activeLocale) : locales;
  const wrap = <T extends object>(proto: T, name: keyof T) => {
    const orig = proto[name] as unknown as (this: unknown, ...a: unknown[]) => string;
    if (typeof orig !== "function") return;
    (proto as Record<string, unknown>)[name as string] = function (this: unknown, locales?: unknown, ...rest: unknown[]) {
      return orig.call(this, pick(locales), ...rest);
    };
  };
  wrap(Date.prototype, "toLocaleString");
  wrap(Date.prototype, "toLocaleDateString");
  wrap(Date.prototype, "toLocaleTimeString");
  wrap(Number.prototype, "toLocaleString");
}

// ── Runtime fallback (dynamic / new strings) ────────────────────────────
const pendingMisses = new Set<string>();
const inFlight = new Set<string>();
const failedForLocale = new Map<string, Set<string>>();
let missTimer: ReturnType<typeof setTimeout> | null = null;
let gatewayUnsupported = false;
let runtimeDisabled = false;
const MAX_PER_BATCH = 120;

export function setRuntimeTranslateEnabled(on: boolean): void {
  runtimeDisabled = !on;
}

function gateway(): GatewayLike | null {
  const c = (window as unknown as { __infinibotGatewayClient?: GatewayLike | null }).__infinibotGatewayClient;
  return c && typeof c.request === "function" ? c : null;
}

function queueMiss(text: string): void {
  if (runtimeDisabled || activeLocale === "en") return;
  if (catalogs.get(activeLocale)?.isTranslation(text)) return; // already in the target language
  if (text.length > 600 || !isTranslatableText(text)) return;
  if (inFlight.has(text) || failedForLocale.get(activeLocale)?.has(text)) return;
  pendingMisses.add(text);
  if (pendingMisses.size > 2000) return; // back-pressure; next flush picks them up
  if (!missTimer) missTimer = setTimeout(flushMisses, 450);
}

async function flushMisses(): Promise<void> {
  missTimer = null;
  const locale = activeLocale;
  if (locale === "en" || !pendingMisses.size) return;
  const batch = [...pendingMisses].slice(0, MAX_PER_BATCH);
  for (const s of batch) {
    pendingMisses.delete(s);
    inFlight.add(s);
  }
  let got: Record<string, string> = {};
  try {
    got = await translateRuntime(batch, locale);
  } catch {
    got = {};
  } finally {
    for (const s of batch) inFlight.delete(s);
  }
  const failed = failedForLocale.get(locale) ?? new Set<string>();
  for (const s of batch) if (!got[s]) failed.add(s);
  failedForLocale.set(locale, failed);
  const keys = Object.keys(got);
  if (keys.length) {
    catalogs.get(locale)?.addAll(got);
    void idbSave(locale, got);
    if (activeLocale === locale) translator?.refreshAll();
  }
  if (pendingMisses.size) missTimer = setTimeout(flushMisses, 600);
}

/**
 * Translate strings at runtime on the user's own device: Chrome's on-device
 * Translator API first (free, offline), then the gateway (user's own brain).
 */
export async function translateRuntime(texts: string[], locale: UiLocale): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const rest: string[] = [];
  const onDevice = await browserTranslator(locale);
  if (onDevice) {
    for (const s of texts) {
      try {
        const r = await onDevice.translate(s);
        if (r && r.trim() && r.trim() !== s) out[s] = r.trim();
        else rest.push(s);
      } catch {
        rest.push(s);
      }
    }
  } else rest.push(...texts);
  const gw = gateway();
  if (gw && gatewaySupports(gw, "i18n.translate") === false) gatewayUnsupported = true;
  if (rest.length && gw && !gatewayUnsupported) {
    try {
      const res = await gw.request<{ translations?: Record<string, string> }>("i18n.translate", { locale, texts: rest, kind: "ui" });
      Object.assign(out, res?.translations ?? {});
    } catch (err) {
      if (/unknown method|not found|unsupported/i.test(String((err as Error)?.message ?? err))) gatewayUnsupported = true;
    }
  }
  return out;
}

type OnDeviceTranslator = { translate: (s: string) => Promise<string> };
const browserTranslators = new Map<string, Promise<OnDeviceTranslator | null>>();
function browserTranslator(locale: UiLocale): Promise<OnDeviceTranslator | null> {
  const have = browserTranslators.get(locale);
  if (have) return have;
  const p = (async () => {
    try {
      const T = (globalThis as unknown as { Translator?: { availability: (o: unknown) => Promise<string>; create: (o: unknown) => Promise<OnDeviceTranslator> } }).Translator;
      if (!T) return null;
      const opts = { sourceLanguage: "en", targetLanguage: locale === "zh" ? "zh" : locale.split("-")[0] };
      const avail = await T.availability(opts);
      if (avail !== "available") return null; // never trigger a model download from here
      return await T.create(opts);
    } catch {
      return null;
    }
  })();
  browserTranslators.set(locale, p);
  return p;
}

// ── IndexedDB cache ─────────────────────────────────────────────────────
const IDB_NAME = "infinibot-i18n";
const IDB_STORE = "runtime";

function idbOpen(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbLoad(locale: string): Promise<Record<string, string>> {
  const db = await idbOpen();
  if (!db) return {};
  return new Promise((resolve) => {
    try {
      const req = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(locale);
      req.onsuccess = () => resolve((req.result as Record<string, string>) ?? {});
      req.onerror = () => resolve({});
    } catch {
      resolve({});
    }
  });
}

async function idbSave(locale: string, entries: Record<string, string>): Promise<void> {
  const db = await idbOpen();
  if (!db) return;
  const prev = await idbLoad(locale);
  const next = { ...prev, ...entries };
  try {
    db.transaction(IDB_STORE, "readwrite").objectStore(IDB_STORE).put(next, locale);
  } catch {
    /* quota etc. */
  }
}

/** On-demand translation of user content (messages, notes) — never stored over the original. */
export async function translateUserContent(text: string, locale: UiLocale = activeLocale): Promise<string | null> {
  const s = text.trim();
  if (!s) return null;
  const target = locale === "en" ? "en" : locale;
  const gw = gateway();
  if (gw && gatewaySupports(gw, "i18n.translate") === false) gatewayUnsupported = true;
  if (gw && !gatewayUnsupported) {
    try {
      const res = await gw.request<{ translations?: Record<string, string> }>("i18n.translate", { locale: target, texts: [s], kind: "content" });
      const r = res?.translations?.[s];
      if (r) return r;
    } catch (err) {
      if (/unknown method/i.test(String((err as Error)?.message ?? err))) gatewayUnsupported = true;
    }
  }
  if (target !== "en") {
    const onDevice = await browserTranslator(target);
    if (onDevice) {
      try {
        return await onDevice.translate(s);
      } catch {
        /* fall through */
      }
    }
  }
  return null;
}

export const __test = {
  reset(): void {
    catalogs.clear();
    loading.clear();
    pendingMisses.clear();
    failedForLocale.clear();
    translator?.disconnect();
    translator = null;
    activeLocale = "en";
    activeSetting = "auto";
    gatewayUnsupported = false;
  },
  pendingMisses,
  get translator() {
    return translator;
  },
  normalizeText,
};
