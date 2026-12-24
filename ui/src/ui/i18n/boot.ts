/**
 * Start translating before anything renders (cloud sign-in gate, connect
 * screen, chunk-error pages): read ?lang= or the saved setting and boot the
 * runtime. The app later re-applies the same setting through applySettings.
 */
import { isUiLocaleSetting, type UiLocaleSetting } from "./locales.js";
import { setUiLocale } from "./runtime.js";

const SETTINGS_KEY = "infinibot.control.settings.v1";

export function bootI18n(): void {
  let setting: UiLocaleSetting = "auto";
  try {
    const q = new URLSearchParams(location.search).get("lang");
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") as { locale?: unknown };
    if (q && isUiLocaleSetting(q)) {
      setting = q;
      // persist now so the app's own settings load agrees (no en → xx flicker at mount)
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...saved, locale: q, localeChosen: q !== "auto" }));
    } else if (isUiLocaleSetting(saved.locale)) setting = saved.locale;
  } catch {
    /* storage blocked → auto */
  }
  void setUiLocale(setting);
}
