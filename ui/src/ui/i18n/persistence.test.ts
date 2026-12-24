import { beforeEach, describe, expect, it, vi } from "vitest";

// node env: minimal browser globals for storage.ts
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
});
vi.stubGlobal("location", { protocol: "http:", host: "127.0.0.1:18789", hostname: "127.0.0.1", pathname: "/", search: "" });
vi.stubGlobal("navigator", { language: "es-ES", languages: ["es-ES", "en"] });
vi.stubGlobal("window", { location: globalThis.location, localStorage: globalThis.localStorage, navigator: globalThis.navigator });

const KEY = "infinibot.control.settings.v1";
const { loadSettings, saveSettings } = await import("../storage.js");

describe("language preference persistence", () => {
  beforeEach(() => store.clear());

  it("a fresh install defaults to Auto (device language)", () => {
    expect(loadSettings().locale).toBe("auto");
  });

  it("an explicit choice survives a reload", () => {
    saveSettings({ ...loadSettings(), locale: "ja", localeChosen: true });
    const again = loadSettings();
    expect(again.locale).toBe("ja");
    expect(again.localeChosen).toBe(true);
  });

  it("the old builds' auto-detected value migrates to Auto", () => {
    store.set(KEY, JSON.stringify({ locale: "es" })); // old default = detectLocale() = es here
    expect(loadSettings().locale).toBe("auto");
  });

  it("an old non-default choice is kept", () => {
    store.set(KEY, JSON.stringify({ locale: "de" }));
    expect(loadSettings().locale).toBe("de");
  });

  it("unknown values fall back to Auto", () => {
    store.set(KEY, JSON.stringify({ locale: "xx" }));
    expect(loadSettings().locale).toBe("auto");
  });
});
