/**
 * Full-app translation for the Expo app (native + mobile web).
 *
 * Same catalog + rules as the web control UI (shared.js is generated from
 * ui/src/ui/i18n). The static bundle is fetched from the connected gateway
 * (`/i18n/<locale>.json`, shipped with the control UI), so the phone needs no
 * extra download and shows the same words as the desktop.
 *
 *  - mobile web (react-native-web renders DOM): the DOM translator, exactly
 *    like the control UI (text nodes + placeholders/aria-labels, skip rules).
 *  - native: every <Text> from react-native is wrapped (installNativeText) and
 *    translates its string children; <NoTranslate> (chat message bodies,
 *    code) opts a subtree out.
 *
 * Language: "auto" (device language, default) or a locale, stored on the
 * device; when the user never chose on the phone, it follows the language
 * they picked on their InfiniBot (gateway `i18n.preference.get`).
 */
import React, { createContext, forwardRef, useContext, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  Catalog,
  DomTranslator,
  UI_LOCALES,
  UI_LOCALE_LABELS,
  detectBrowserLocale,
  intlTag,
  isRtl,
  isUiLocaleSetting,
  matchLocaleTag,
} from './shared';

export { UI_LOCALES, UI_LOCALE_LABELS };

const STORE_KEY = 'infinibot.mobile.locale.v1';
const catalogs = new Map();
const listeners = new Set();
let state = { setting: 'auto', locale: 'en', chosen: false, version: 0 };
let httpOrigin = '';
let authHeaders = {};
let request = null;
let domTranslator = null;

function emit() {
  state = { ...state, version: state.version + 1 };
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function subscribeLocale(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getLocaleState() {
  return state;
}

/** Re-render on locale change (screens that format dates etc.). */
export function useLocale() {
  return useSyncExternalStore(subscribeLocale, getLocaleState, getLocaleState);
}

export function deviceLocale() {
  try {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined') return detectBrowserLocale(navigator);
    const tag = Intl.DateTimeFormat().resolvedOptions().locale;
    return matchLocaleTag(tag) || 'en';
  } catch {
    return 'en';
  }
}

function resolve(setting) {
  return !setting || setting === 'auto' ? deviceLocale() : setting;
}

/** Sync lookup (null = English / unknown). */
export function tr(text, locale = state.locale) {
  if (!text || locale === 'en') return null;
  const cat = catalogs.get(locale);
  return cat ? cat.lookup(text) : null;
}

async function loadCatalog(locale) {
  if (locale === 'en' || catalogs.has(locale)) return catalogs.get(locale) || null;
  if (!httpOrigin) return null;
  try {
    const res = await fetch(`${httpOrigin}/i18n/${locale}.json`, { headers: authHeaders });
    if (!res.ok) return null;
    const j = await res.json();
    const cat = new Catalog(locale);
    cat.addAll(j.entries || {});
    catalogs.set(locale, cat);
    return cat;
  } catch {
    return null;
  }
}

async function apply() {
  const locale = resolve(state.setting);
  await loadCatalog(locale);
  if (resolve(state.setting) !== locale) return; // superseded
  state.locale = locale;
  if (Platform.OS === 'web' && typeof document !== 'undefined') {
    document.documentElement.lang = intlTag(locale);
    document.documentElement.dir = isRtl(locale) ? 'rtl' : 'ltr';
    if (!domTranslator) domTranslator = new DomTranslator(window);
    domTranslator.setTranslator(locale === 'en' ? null : (s) => tr(s, locale));
  }
  emit();
}

/** Called by the app shell whenever the gateway connection changes. */
export async function configureI18nGateway({ origin, headers, sendReq }) {
  httpOrigin = (origin || '').replace(/\/+$/, '');
  authHeaders = headers || {};
  request = typeof sendReq === 'function' ? sendReq : null;
  if (!state.chosen && request) {
    try {
      const res = await request('i18n.preference.get', {});
      const pref = res?.preference;
      if (pref && isUiLocaleSetting(pref.setting) && pref.setting !== 'auto') state.setting = pref.setting;
    } catch { /* older gateway: device language */ }
  }
  await apply();
}

export async function initI18n() {
  try {
    const raw = await AsyncStorage.getItem(STORE_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    if (saved && isUiLocaleSetting(saved.setting)) state = { ...state, setting: saved.setting, chosen: Boolean(saved.chosen) };
    // Mobile web shares its origin with the control UI: follow its choice.
    if (!saved && Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      const web = JSON.parse(localStorage.getItem('infinibot.control.settings.v1') || '{}');
      if (isUiLocaleSetting(web.locale)) state = { ...state, setting: web.locale, chosen: Boolean(web.localeChosen) };
    }
  } catch { /* defaults */ }
  state.locale = resolve(state.setting);
  emit();
  // Web: the catalog is on this origin — translate the sign-in screen too.
  if (Platform.OS === 'web' && !httpOrigin && typeof location !== 'undefined') {
    httpOrigin = location.origin;
    await apply();
  }
}

/** The phone's language picker. Instant, persisted on the device. */
export async function setLocaleSetting(setting) {
  if (!isUiLocaleSetting(setting)) return;
  state = { ...state, setting, chosen: setting !== 'auto' };
  try {
    await AsyncStorage.setItem(STORE_KEY, JSON.stringify({ setting, chosen: state.chosen }));
  } catch { /* ignore */ }
  await apply();
  if (request && state.chosen) request('i18n.preference.set', { setting, locale: state.locale }).catch(() => {});
}

/** On-demand translation of user content (a chat message). Never stored. */
export async function translateContent(text, locale = state.locale) {
  if (!request || !text) return null;
  try {
    const res = await request('i18n.translate', { locale, texts: [text], kind: 'content' });
    return res?.translations?.[text] || null;
  } catch {
    return null;
  }
}

// ── native <Text> wrapper ───────────────────────────────────────────────
const NoTranslateContext = createContext(false);

/** Opt a subtree out (chat message bodies, code, user data). */
export function NoTranslate({ children }) {
  return React.createElement(NoTranslateContext.Provider, { value: true }, children);
}

function translateChildren(children, locale) {
  if (typeof children === 'string') return tr(children, locale) ?? children;
  if (Array.isArray(children)) {
    let changed = false;
    const next = children.map((c) => {
      if (typeof c !== 'string') return c;
      const t = tr(c, locale);
      if (t == null) return c;
      changed = true;
      const lead = /^\s*/.exec(c)[0];
      const trail = /\s*$/.exec(c)[0];
      return lead + t + trail;
    });
    return changed ? next : children;
  }
  return children;
}

let nativeInstalled = false;
/**
 * Wrap react-native's Text so every label translates. Call once, first thing
 * in index.js (before screens import Text). Native only: the web build uses
 * the DOM translator instead.
 */
export function installNativeText(RN) {
  if (nativeInstalled || Platform.OS === 'web') return;
  const desc = Object.getOwnPropertyDescriptor(RN, 'Text');
  const Orig = desc?.get ? desc.get.call(RN) : RN.Text;
  if (!Orig || !desc?.configurable) return;
  nativeInstalled = true;
  const TText = forwardRef(function TranslatedText(props, ref) {
    const skip = useContext(NoTranslateContext);
    const { locale } = useLocale();
    const children = skip || props.selectable || locale === 'en' ? props.children : translateChildren(props.children, locale);
    const extra = {};
    if (!skip && locale !== 'en' && typeof props.accessibilityLabel === 'string') {
      const a = tr(props.accessibilityLabel, locale);
      if (a) extra.accessibilityLabel = a;
    }
    return React.createElement(Orig, { ...props, ...extra, ref }, children);
  });
  TText.displayName = 'Text';
  Object.defineProperty(RN, 'Text', { configurable: true, enumerable: true, get: () => TText });
}
