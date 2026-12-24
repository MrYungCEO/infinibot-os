import { describe, expect, it } from "vitest";
import { Catalog } from "./catalog.js";
import { detectBrowserLocale, intlTag, isRtl, matchLocaleTag, resolveLocaleSetting } from "./locales.js";
import { englishScore, isTranslatableText, looksEnglish } from "./text-rules.js";
// @ts-expect-error plain .mjs build script
import { extractFromSource, looksLikeUiText } from "../../../../scripts/i18n/extract-ui-strings.mjs";

describe("catalog lookup", () => {
  const cat = new Catalog("es");
  cat.addAll({
    Save: "Guardar",
    "Open settings": "Abrir ajustes",
    "{0} agents running": "{0} agentes en ejecución",
    "Page {0} of {1}": "Página {0} de {1}",
    "Delete {0}?": "¿Eliminar {0}?",
    Running: "En ejecución",
  });

  it("matches exact + whitespace-collapsed text", () => {
    expect(cat.lookup("Save")).toBe("Guardar");
    expect(cat.lookup("  Open \n  settings ")).toBe("Abrir ajustes");
  });

  it("keeps decorations around a known core", () => {
    expect(cat.lookup("Save:")).toBe("Guardar:");
    expect(cat.lookup("• Save")).toBe("• Guardar");
    expect(cat.lookup("Open settings…")).toBe("Abrir ajustes…");
    expect(cat.lookup("(Save)")).toBe("(Guardar)");
  });

  it("folds case and keeps ALL CAPS", () => {
    expect(cat.lookup("OPEN SETTINGS")).toBe("ABRIR AJUSTES");
    expect(cat.lookup("open settings")).toBe("Abrir ajustes");
  });

  it("fills pattern holes and translates known holes", () => {
    expect(cat.lookup("3 agents running")).toBe("3 agentes en ejecución");
    expect(cat.lookup("Page 2 of 9")).toBe("Página 2 de 9");
    expect(cat.lookup("Delete Running?")).toBe("¿Eliminar En ejecución?");
  });

  it("short patterns never swallow a whole sentence", () => {
    const c = new Catalog("es");
    c.add("Business {0}", "Negocio {0}");
    expect(c.lookup("Business & Agency is turned off")).toBeNull();
    expect(c.lookup("Business 42")).toBe("Negocio 42");
  });

  it("prefers the most specific pattern and rejects split function words", () => {
    const c = new Catalog("es");
    c.add("{0} tools", "{0} herramientas");
    c.add("{0} of {1} tools", "{0} de {1} herramientas");
    expect(c.lookup("3 of 143 tools")).toBe("3 de 143 herramientas");
    const d = new Catalog("es");
    d.add("{0} tools", "{0} herramientas");
    expect(d.lookup("of 143 tools")).toBeNull();
  });

  it("Japanese: no stray space where a hole was filled", () => {
    const c = new Catalog("ja");
    c.add("{0} isn't in your menu.", "{0} はメニューにありません。");
    expect(c.lookup("エージェント isn't in your menu.")).toBe("エージェントはメニューにありません。");
  });

  it("returns null for unknown text", () => {
    expect(cat.lookup("Something brand new")).toBeNull();
  });

  it("knows its own translations (no re-translate loop)", () => {
    expect(cat.isTranslation("Guardar")).toBe(true);
    expect(cat.isTranslation("Save")).toBe(false);
  });

  it("ignores all-hole patterns", () => {
    const c = new Catalog("ja");
    c.add("{0} {1}", "{1}{0}");
    expect(c.lookup("hello world")).toBeNull();
  });
});

describe("locales", () => {
  it("auto picks the first supported browser language", () => {
    expect(detectBrowserLocale({ language: "es-MX", languages: ["es-MX", "en"] })).toBe("es");
    expect(detectBrowserLocale({ language: "pt-PT", languages: ["pt-PT"] })).toBe("pt-BR");
    expect(detectBrowserLocale({ language: "nl-NL", languages: ["nl-NL", "ja-JP"] })).toBe("ja");
    expect(detectBrowserLocale({ language: "xx", languages: [] })).toBe("en");
    expect(resolveLocaleSetting("auto", { language: "ar-EG", languages: ["ar-EG"] })).toBe("ar");
    expect(resolveLocaleSetting("de", { language: "ar-EG", languages: ["ar-EG"] })).toBe("de");
  });
  it("RTL + Intl tags", () => {
    expect(isRtl("ar")).toBe(true);
    expect(isRtl("he-IL")).toBe(true);
    expect(isRtl("ja")).toBe(false);
    expect(intlTag("zh")).toBe("zh-CN");
    expect(matchLocaleTag("zh-TW")).toBe("zh");
  });
});

describe("skip rules + English detector", () => {
  it("never translates code, paths, ids, brands", () => {
    for (const s of ["~/.infinibot/config.json", "claude-opus-5-5", "InfiniBot", "npm i -g", "v2026.11.7", "https://x.dev", "a1b2c3d4e5", "GPU", "camelCaseId"])
      expect(isTranslatableText(s), s).toBe(s === "npm i -g");
  });
  it("detects English vs translated text", () => {
    expect(looksEnglish("Open the settings page")).toBe(true);
    expect(looksEnglish("Abrir la página de ajustes")).toBe(false);
    expect(looksEnglish("設定を開く")).toBe(false);
    expect(looksEnglish("InfiniBot Cloud")).toBe(false);
    expect(englishScore("Connect your Telegram account").ratio).toBeGreaterThan(0.5);
  });
});

describe("extraction pass", () => {
  it("collects template text, attributes, toasts and label props; skips code", () => {
    const src = `
      import { html, css } from "lit";
      const styles = css\`.a { color: red; }\`;
      const KEY = "infinibot.settings.v1";
      function r(n) {
        showToast("Settings saved");
        console.log("debug only message here");
        el.querySelector(".chat-text");
        const items = [{ id: "home", label: "Home page", icon: "home" }];
        return html\`<div title="Open the menu" class="x-y">
          <h2>Welcome back</h2>
          <p>\${n} agents running</p>
          <input placeholder="Search \${n} files" />
          <code>npm run build</code>
          <button aria-label="Close dialog">×</button>
        </div>\`;
      }
      if (mode === "advanced") {}
      throw new Error(\`Could not load \${x}\`);
    `;
    const out = [...extractFromSource(src, "x.ts")];
    expect(out).toEqual(
      expect.arrayContaining(["Settings saved", "Home page", "Open the menu", "Welcome back", "agents running", "Search {0} files", "Close dialog", "Could not load {0}"]),
    );
    for (const bad of ["infinibot.settings.v1", "debug only message here", ".chat-text", "npm run build", "advanced", "home", "x-y"]) expect(out).not.toContain(bad);
  });
  it("heuristic keeps UI words and drops identifiers", () => {
    expect(looksLikeUiText("Save")).toBe(true);
    expect(looksLikeUiText("Get started now")).toBe(true);
    expect(looksLikeUiText("sessionKey")).toBe(false);
    expect(looksLikeUiText("chat-bubble streaming")).toBe(false);
    expect(looksLikeUiText("/api/health")).toBe(false);
    expect(looksLikeUiText("var(--accent)")).toBe(false);
  });
});
