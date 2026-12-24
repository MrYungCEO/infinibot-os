import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pageBarInset } from "./page-top-bar";

const r = (top: number, height: number) => ({ top, bottom: top + height, height });

describe("pageBarInset (phone page-owned top bars)", () => {
  it("is 0 with nothing tracked", () => expect(pageBarInset([])).toBe(0));
  it("uses the lowest bottom edge of the visible bars", () => {
    expect(pageBarInset([r(0, 56), r(52, 53)])).toBe(105);
  });
  it("ignores hidden bars and bars laid out far down the page", () => {
    expect(pageBarInset([r(0, 0), r(400, 40), r(-80, 40)])).toBe(0);
  });
});

describe("shell-layers.css contract", () => {
  const css = readFileSync(fileURLToPath(new URL("../../styles/shell-layers.css", import.meta.url)), "utf8");
  const z = (name: string) => Number(new RegExp(`--z-${name}:\\s*(\\d+)`).exec(css)?.[1]);
  it("orders modals > top bar/popovers > toasts > dock > floating > content", () => {
    expect(z("modal")).toBeGreaterThan(z("popover"));
    expect(z("popover")).toBeGreaterThan(z("topbar"));
    expect(z("topbar")).toBeGreaterThan(z("toast"));
    expect(z("toast")).toBeGreaterThan(z("dock"));
    expect(z("dock")).toBeGreaterThan(z("floating"));
    expect(z("floating")).toBeGreaterThan(z("content"));
  });
  it("anchors the dock, toasts and bell panel to the shared insets", () => {
    expect(css).toMatch(/agent-chat-modal:not\(\[integrated\]\)\s*{\s*top:\s*var\(--ib-top-inset\)/);
    expect(css).toMatch(/\.gn-stack\s*{[^}]*right:\s*calc\(16px \+ var\(--ib-chat-dock-reserve/);
    expect(css).toMatch(/\.np-panel\s*{[^}]*top:\s*calc\(var\(--ib-top-inset\) \+ 8px\)/);
  });
  it("is imported last in styles.css so it wins over legacy placements", () => {
    const main = readFileSync(fileURLToPath(new URL("../../styles.css", import.meta.url)), "utf8");
    const imports = [...main.matchAll(/@import "([^"]+)"/g)].map((m) => m[1]);
    expect(imports.at(-1)).toBe("./styles/shell-layers.css");
  });
});
