/**
 * UI language preference on the gateway side.
 *
 * The control UI / mobile app store the user's chosen language here (per
 * user state dir → per user, and per cloud tenant since every tenant runs its
 * own gateway). Agents read it to answer in the user's language (system
 * prompt hint), and `i18n.translate` uses the same language names.
 */
import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "../config/paths.js";

export const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  "pt-BR": "Brazilian Portuguese",
  pt: "Portuguese",
  it: "Italian",
  ar: "Arabic",
  zh: "Simplified Chinese",
  ja: "Japanese",
  ko: "Korean",
  hi: "Hindi",
  ru: "Russian",
  tr: "Turkish",
  th: "Thai",
  he: "Hebrew",
  nl: "Dutch",
  pl: "Polish",
  vi: "Vietnamese",
  id: "Indonesian",
};

export type UiLanguagePreference = {
  /** "auto" or a locale code. */
  setting: string;
  /** The resolved locale the user sees (browser language when setting is auto). */
  locale: string;
  updatedAt: number;
};

const LOCALE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

export function normalizeLocale(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > 16) return null;
  if (v === "auto") return "auto";
  if (!LOCALE_RE.test(v)) return null;
  if (v.toLowerCase().startsWith("pt")) return "pt-BR";
  if (v.toLowerCase().startsWith("zh")) return "zh";
  const base = v.split("-")[0]!.toLowerCase();
  return LANGUAGE_NAMES[base] ? base : v;
}

export function languageName(locale: string): string {
  return LANGUAGE_NAMES[locale] ?? LANGUAGE_NAMES[locale.split("-")[0]!] ?? locale;
}

function prefFile(stateDir = resolveStateDir()): string {
  return path.join(stateDir, "i18n", "preference.json");
}

let cache: { file: string; mtimeMs: number; value: UiLanguagePreference | null } | null = null;

/** Cheap (mtime-cached) read — safe to call while building every system prompt. */
export function readUiLanguagePreference(stateDir?: string): UiLanguagePreference | null {
  const file = prefFile(stateDir);
  let mtimeMs = -1;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    cache = { file, mtimeMs: -1, value: null };
    return null;
  }
  if (cache && cache.file === file && cache.mtimeMs === mtimeMs) return cache.value;
  let value: UiLanguagePreference | null = null;
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<UiLanguagePreference>;
    const locale = normalizeLocale(j.locale);
    const setting = normalizeLocale(j.setting) ?? locale;
    if (locale && locale !== "auto" && setting)
      value = { setting, locale, updatedAt: Number(j.updatedAt) || 0 };
  } catch {
    value = null;
  }
  cache = { file, mtimeMs, value };
  return value;
}

export function writeUiLanguagePreference(
  pref: { setting: string; locale: string },
  stateDir?: string,
): UiLanguagePreference {
  const setting = normalizeLocale(pref.setting) ?? "auto";
  const locale = normalizeLocale(pref.locale);
  if (!locale || locale === "auto") throw new Error("locale must be a language code");
  const value: UiLanguagePreference = { setting, locale, updatedAt: Date.now() };
  const file = prefFile(stateDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  cache = null;
  return value;
}

/**
 * System-prompt section: answer in the user's app language. Empty for
 * English (the default) so English installs see no prompt change.
 */
export function buildLanguageSection(pref: UiLanguagePreference | null | undefined): string[] {
  if (!pref || !pref.locale || pref.locale === "en") return [];
  const name = languageName(pref.locale);
  return [
    "## Language",
    `The user's InfiniBot app is set to ${name} (${pref.locale}). Always reply in ${name} — including short confirmations, questions and summaries — even when the user's message is in English.`,
    `Only switch language when the user explicitly asks for another language, or writes a whole message in a language other than English and ${name}; then match it.`,
    "Keep code, commands, file paths, model ids and product names (InfiniBot, KinglyVault, FlyPic, InfiniTrade) unchanged.",
    "",
  ];
}
