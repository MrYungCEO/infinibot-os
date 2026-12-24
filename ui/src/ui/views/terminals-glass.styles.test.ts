import { describe, expect, it } from "vitest";
import { PANE_GUTTER, PANE_SCROLLBAR_SIZE, XTERM_DEFAULT_SCROLLBAR } from "../lib/grid-geometry";
import {
  GRID_PANE_GUTTER_CSS,
  TERMINALS_GLASS_CSS,
  TERMINAL_GRID_PANEL_GLASS_CSS,
  ensureTerminalGlassGlobalStyles,
} from "./terminals-glass.styles";

describe("terminals glass CSS keeps the flush xterm box", () => {
  it("compiles the gutter + scrollbar sizes from lib/grid-geometry", () => {
    for (const css of [TERMINALS_GLASS_CSS, TERMINAL_GRID_PANEL_GLASS_CSS]) {
      expect(css).toContain(`--tg-gutter: ${PANE_GUTTER}px`);
      expect(css).toContain(`--term-scrollbar-size: ${PANE_SCROLLBAR_SIZE}px`);
    }
    expect(GRID_PANE_GUTTER_CSS).toContain(`--tg-gutter: ${PANE_GUTTER}px`);
    // Phone stack keeps xterm's default scrollbar (its geometry is unchanged).
    expect(TERMINALS_GLASS_CSS).toContain(`--term-scrollbar-size: ${XTERM_DEFAULT_SCROLLBAR}px`);
  });

  it("takes the vertical gutter from header padding, never a fixed header height", () => {
    expect(TERMINALS_GLASS_CSS).toContain("padding-top: calc(5px - var(--tg-half))");
    expect(TERMINALS_GLASS_CSS).toContain("padding-bottom: calc(5px - var(--tg-half))");
    expect(TERMINAL_GRID_PANEL_GLASS_CSS).toContain("padding-top: calc(6px - var(--tg-half))");
    expect(TERMINALS_GLASS_CSS).not.toMatch(/term-card-header \{[^}]*[^-]height:/);
  });

  it("never moves or shrinks the canvas (no canvas margin, no workspace margin)", () => {
    expect(TERMINALS_GLASS_CSS).not.toMatch(/\.term-grid-canvas\s*\{[^}]*margin/);
    expect(GRID_PANE_GUTTER_CSS).not.toMatch(/\.grid-workspace-with-sidebar\s*\{[^}]*margin/);
  });

  it("puts ONE backdrop layer on the pane, none on header/footer or text", () => {
    expect(TERMINALS_GLASS_CSS).toMatch(/\.term-grid-canvas \.term-card \{[^}]*backdrop-filter: var\(--tg-body-blur\)/);
    expect(TERMINALS_GLASS_CSS).toMatch(/\.term-card-header \{[^}]*backdrop-filter: none/);
    expect(TERMINALS_GLASS_CSS).toMatch(/\.term-card-footer \{[^}]*backdrop-filter: none/);
  });

  it("injects the shell backdrop-root fix once", () => {
    const added: Array<{ id: string; textContent: string }> = [];
    const doc = {
      head: { appendChild: (el: { id: string; textContent: string }) => added.push(el) },
      getElementById: (id: string) => added.find((el) => el.id === id) ?? null,
      createElement: () => ({ id: "", textContent: "" }),
    } as unknown as Document;
    ensureTerminalGlassGlobalStyles(doc);
    ensureTerminalGlassGlobalStyles(doc);
    expect(added).toHaveLength(1);
    expect(added[0].textContent).toContain("animation: none");
  });
});
