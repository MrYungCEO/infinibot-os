import { describe, expect, it } from "vitest";

import { GLASS_SKINS, installGlassSkins, skinElement } from "./glass-skins";

describe("glass skins", () => {
  it("covers the essentials sidebar and the Apps page", () => {
    expect(Object.keys(GLASS_SKINS)).toEqual(
      expect.arrayContaining(["ib-simple-sidebar", "ib-apps-library", "ib-settings-home", "ib-mode-switch", "webchat-view", "ib-mobile-nav"]),
    );
  });

  it("selected items are a frosted pill, not a gold block", () => {
    const sidebar = GLASS_SKINS["ib-simple-sidebar"]!.map((s) => s.cssText).join("\n");
    expect(sidebar).toMatch(/\.item\.active[\s\S]*?background: var\(--glass-selected\)/);
    expect(sidebar).toContain("var(--glass-chrome)");
    expect(sidebar).toContain("prefers-reduced-transparency");
  });

  it("sidebar empty states and captions read at fg-2 on clear glass (no darker rail)", () => {
    const sidebar = GLASS_SKINS["ib-simple-sidebar"]!.map((s) => s.cssText).join("\n");
    expect(sidebar).toMatch(/\.empty \{[\s\S]*?color: var\(--glass-fg-2\)/);
    expect(sidebar).toMatch(/\.sec-title \{[\s\S]*?color: var\(--glass-fg-2\)/);
    expect(sidebar).toContain("--glass-text-scrim");
    // The rail itself keeps the clear chrome material.
    expect(sidebar).toMatch(/:host \.side \{[\s\S]*?background: var\(--glass-chrome\)/);
    const contacts = GLASS_SKINS["ib-agent-contacts"]!.map((s) => s.cssText).join("\n");
    expect(contacts).toMatch(/\.empty-sub \{[\s\S]*?font-size: 13px;[\s\S]*?color: var\(--glass-fg-2/);
  });

  it("top-rail icon buttons get a visible gold focus ring", () => {
    for (const tag of ["ib-simple-sidebar", "ib-mobile-nav", "ib-topbar-mega-nav", "webchat-view"]) {
      const css = GLASS_SKINS[tag]!.map((s) => s.cssText).join("\n");
      expect(css, tag).toMatch(/\.icon-btn[\s\S]*?:focus-visible \{[\s\S]*?var\(--glass-gold-a40/);
    }
  });

  it("appends once to a Lit element class's styles", () => {
    const ctor = class {} as unknown as CustomElementConstructor & { elementStyles: unknown[] };
    ctor.elementStyles = ["base"];
    expect(skinElement("x-test", ctor, GLASS_SKINS["ib-mode-switch"]!)).toBe(true);
    expect(skinElement("x-test", ctor, GLASS_SKINS["ib-mode-switch"]!)).toBe(false);
    expect(ctor.elementStyles).toHaveLength(1 + GLASS_SKINS["ib-mode-switch"]!.length);
  });

  it("waits for each element definition", async () => {
    const asked: string[] = [];
    const registry = {
      whenDefined: (tag: string) => {
        asked.push(tag);
        return new Promise(() => undefined);
      },
    } as unknown as CustomElementRegistry;
    installGlassSkins(registry);
    expect(asked).toEqual(Object.keys(GLASS_SKINS));
  });
});
