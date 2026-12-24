/**
 * The locales the app ships a full UI catalog for, plus the "auto" setting
 * (follow the browser / OS language). Kept dependency-free so i18n.ts, the
 * runtime translator, the tests and the build scripts can all import it.
 */

export const UI_LOCALES = [
  "en",
  "es",
  "fr",
  "de",
  "pt-BR",
  "it",
  "ar",
  "zh",
  "ja",
  "ko",
  "hi",
  "ru",
  "tr",
  "th",
] as const;

export type UiLocale = (typeof UI_LOCALES)[number];
export type UiLocaleSetting = UiLocale | "auto";

export const UI_LOCALE_LABELS: Record<UiLocale, { native: string; english: string; short: string }> = {
  en: { native: "English", english: "English", short: "EN" },
  es: { native: "Español", english: "Spanish", short: "ES" },
  fr: { native: "Français", english: "French", short: "FR" },
  de: { native: "Deutsch", english: "German", short: "DE" },
  "pt-BR": { native: "Português (Brasil)", english: "Portuguese (Brazil)", short: "PT" },
  it: { native: "Italiano", english: "Italian", short: "IT" },
  ar: { native: "العربية", english: "Arabic", short: "AR" },
  zh: { native: "简体中文", english: "Chinese (Simplified)", short: "ZH" },
  ja: { native: "日本語", english: "Japanese", short: "JA" },
  ko: { native: "한국어", english: "Korean", short: "KO" },
  hi: { native: "हिन्दी", english: "Hindi", short: "HI" },
  ru: { native: "Русский", english: "Russian", short: "RU" },
  tr: { native: "Türkçe", english: "Turkish", short: "TR" },
  th: { native: "ไทย", english: "Thai", short: "TH" },
};

/** Right-to-left scripts. */
export const RTL_LOCALES = new Set<string>(["ar", "he", "fa", "ur"]);

export function isUiLocale(value: unknown): value is UiLocale {
  return typeof value === "string" && (UI_LOCALES as readonly string[]).includes(value);
}

export function isUiLocaleSetting(value: unknown): value is UiLocaleSetting {
  return value === "auto" || isUiLocale(value);
}

/** BCP-47 tag for Intl / <html lang>. */
export function intlTag(locale: UiLocale): string {
  if (locale === "zh") return "zh-CN";
  return locale;
}

export function isRtl(locale: string): boolean {
  return RTL_LOCALES.has(locale.split("-")[0]!.toLowerCase());
}

/** Map one BCP-47 language tag to a shipped locale (null when unsupported). */
export function matchLocaleTag(tag: string | null | undefined): UiLocale | null {
  if (!tag) return null;
  const t = tag.trim().toLowerCase().replace("_", "-");
  if (!t) return null;
  if (t.startsWith("pt")) return "pt-BR";
  if (t.startsWith("zh")) return "zh"; // Simplified covers zh-CN/zh-SG; zh-TW users still read it
  const base = t.split("-")[0]!;
  return isUiLocale(base) ? base : null;
}

/** Resolve "auto" from navigator.languages (first supported wins), else en. */
export function detectBrowserLocale(nav: Pick<Navigator, "language" | "languages"> | undefined = typeof navigator !== "undefined" ? navigator : undefined): UiLocale {
  try {
    const list = [...(nav?.languages ?? []), nav?.language ?? ""];
    for (const tag of list) {
      const m = matchLocaleTag(tag);
      if (m) return m;
    }
  } catch {
    /* ignore */
  }
  return "en";
}

export function resolveLocaleSetting(setting: UiLocaleSetting | undefined | null, nav?: Pick<Navigator, "language" | "languages">): UiLocale {
  if (!setting || setting === "auto") return detectBrowserLocale(nav);
  return setting;
}
