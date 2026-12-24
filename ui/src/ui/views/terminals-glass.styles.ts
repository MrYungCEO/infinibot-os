// ============================================================
// Terminals — rounded clear-glass panes (visionOS-style material)
// ============================================================
//
// Loaded LAST inside `terminalsStyles` (light DOM, /terminals) and inside the
// <terminal-grid-panel> shadow root (/grid), so these rules win over the older
// flush-tile styles without touching their geometry code.
//
// Rules of the road (rounded clear glass on a proper grid; xterm cols/rows are UNCHANGED versus
// the flush layout for the same window and pane count):
//   - Geometry stays flush and the canvas keeps its old size and position. The
//     gutter is drawn INSIDE each tile (tile padding g/2), so neighbouring
//     cards are g apart and the edge gap is g/2 (lib/grid-geometry.ts).
//   - The gutter is paid for by chrome, never by xterm: the overlay scrollbar
//     reserve shrinks by g (width) and the pane header shrinks by g (height).
//     FitAddon therefore measures byte-identical width/height to before.
//   - The floating toolbar fits inside the old 48 px toolbar band, and the
//     activity bar takes no vertical margin, so the canvas does not move.
//   - Clear body (default): ONE backdrop blur per pane (on the card) shows the
//     background photo through a light-clarity tint; header/footer are lighter
//     tints over that same backdrop (no nested filters, nothing per line).
//     Text gets a soft shadow so it stays legible on light and dark photos.
//     "solid" is the optional max-contrast body.
//   - The radius corners sit inside the header (>= 24 px) and the footer
//     (19.4 px) on /terminals; /grid panes (no footer) keep the 12 px bottom
//     clip they always had, so the rounded clip never cuts more text than the
//     flush layout did.
//   - Tokens: reads the shared glass system and the Appearance preference
//     (`--glass-clarity`, 0..1, or the cached glassClarity mirrored inline).

import {
  PANE_GUTTER,
  PANE_SCROLLBAR_SIZE,
  XTERM_DEFAULT_SCROLLBAR,
} from "../lib/grid-geometry";

/** Shared custom properties. Scoped to the page / panel host — never :root. */
const TOKENS = `
  --tg-gutter: ${PANE_GUTTER}px;
  --tg-half: ${PANE_GUTTER / 2}px;
  --tg-radius: 16px;
  /* Read by directives/xterm.ts: thinner overlay scrollbar = smaller FitAddon
     reserve, which pays for the horizontal gutter (cols unchanged). */
  --term-scrollbar-size: ${PANE_SCROLLBAR_SIZE}px;
  --tg-clarity: var(--glass-clarity, 0.6);
  /* Pane material: one frosted backdrop per pane + light-clarity tint. */
  /* Contrast comes mostly from brightness(): it dims what shows through in
     proportion, so a light photo drops to a legible mid-dark while a dark
     photo keeps its lights (a thick constant tint would turn it black). */
  --tg-body-blur: blur(calc(14px + (1 - var(--tg-clarity)) * 16px)) saturate(150%) brightness(calc(0.5 + var(--tg-clarity) * 0.14));
  --tg-body: rgba(16, 17, 22, calc(0.45 - var(--tg-clarity) * 0.3));
  --tg-text-shadow: 0 0 2px rgba(0, 0, 0, 0.9), 0 1px 2px rgba(0, 0, 0, 0.7);
  --tg-text: rgba(236, 237, 242, 0.96);
  /* Chrome (header / footer / toolbar): lighter sheen over the same glass. */
  --tg-sheen: linear-gradient(180deg, rgba(255, 255, 255, 0.12) 0%, rgba(255, 255, 255, 0.05) 100%);
  --tg-chrome-tint: rgba(30, 31, 38, calc(0.6 - var(--tg-clarity) * 0.3));
  --tg-chrome: var(--tg-sheen), var(--tg-chrome-tint);
  --tg-chrome-blur: blur(20px) saturate(165%);
  --tg-rim:
    inset 0 1px 0 rgba(255, 255, 255, 0.34),
    inset 0 0 0 1px rgba(255, 255, 255, 0.10),
    inset 0 -1px 0 rgba(0, 0, 0, 0.22);
  --tg-depth: 0 1px 2px rgba(0, 0, 0, 0.2), 0 12px 30px -12px rgba(0, 0, 0, 0.6);
  --tg-fg: rgba(255, 255, 255, 0.92);
  --tg-fg-2: rgba(255, 255, 255, 0.66);
  --tg-pill: rgba(255, 255, 255, 0.09);
  --tg-pill-hover: rgba(255, 255, 255, 0.17);
  --tg-pill-stroke: rgba(255, 255, 255, 0.14);
  --tg-gold: var(--g-primary, #fbbf24);
`;

/** Max-contrast body ("solid"): near-opaque, no text shadow needed. */
const SOLID = `
  --tg-body: rgba(7, 8, 11, 0.94);
  --tg-text-shadow: none;
  --tg-text: inherit;
`;

/** Low-power: no per-pane blur, still see-through. */
const LOW_POWER = `
  --tg-chrome-blur: none;
  --tg-body-blur: none;
  --tg-chrome-tint: rgba(28, 29, 36, calc(0.66 - var(--tg-clarity) * 0.25));
  --tg-body: rgba(14, 15, 20, calc(0.84 - var(--tg-clarity) * 0.25));
`;

/** Pill control look shared by the header buttons on both pages. */
const PILL = `
  border-radius: 999px !important;
  border: 1px solid var(--tg-pill-stroke) !important;
  background: var(--tg-pill) !important;
  color: var(--tg-fg-2) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14) !important;
`;

/** Text over glass: crisp glyphs, soft shadow, lighter default foreground. */
const XTERM_TEXT = (scope: string) => `
  /* xterm 6 paints the theme background inline on .xterm-scrollable-element. */
  ${scope} .xterm,
  ${scope} .xterm-viewport,
  ${scope} .xterm-scrollable-element,
  ${scope} .xterm-screen,
  ${scope} .xterm-rows {
    background-color: transparent !important;
  }
  ${scope} .xterm-rows {
    color: var(--tg-text);
    text-shadow: var(--tg-text-shadow);
  }
  /* xterm 6 draws an (empty) overview-ruler canvas once overviewRuler.width
     is set; we only use that option to size the scrollbar. */
  ${scope} .xterm-decoration-overview-ruler { display: none !important; }
  ${scope} .xterm .xterm-scrollable-element > .scrollbar > .slider {
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.28) !important;
  }
`;

export const TERMINALS_GLASS_CSS = `
  /* ── Tokens + clarity modes ─────────────────────────────── */
  .term-page { ${TOKENS} }
  .term-page[data-term-body="solid"] { ${SOLID} }

  /* The Appearance photo layer is already blurred once; do not blur it a
     second time under the whole page. translateZ keeps the page the
     containing block for fixed children (the old backdrop-filter did that). */
  .term-page {
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    transform: translateZ(0);
  }

  /* ── Floating pill toolbar inside the old 48 px band ────── */
  .term-page .grid-toolbar {
    border-radius: var(--tg-radius) !important;
    /* Keep the border box (phones size the toolbar by content; a removed
       border would move the canvas and change rows). */
    border-color: transparent !important;
    background: var(--tg-chrome) !important;
    backdrop-filter: var(--tg-chrome-blur) !important;
    -webkit-backdrop-filter: var(--tg-chrome-blur) !important;
    box-shadow: var(--tg-rim), var(--tg-depth) !important;
  }
  @media (min-width: 769px) {
    /* margin-top + height === 48 px, the band the canvas has always started
       under, so the canvas (and every tile rect) keeps its old position. */
    .term-page .grid-toolbar {
      margin: var(--tg-half) var(--tg-half) 0 !important;
      height: calc(48px - var(--tg-half)) !important;
    }
  }
  .term-page .grid-toolbar .term-btn,
  .term-page .grid-toolbar .term-btn-icon,
  .term-page .grid-toolbar .term-quicklaunch-btn,
  .term-page .grid-toolbar .toolbar-btn,
  .term-page .grid-toolbar .workspace-btn {
    border-radius: 999px !important;
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
  }
  .term-page .grid-toolbar .term-btn-icon,
  .term-page .grid-toolbar .term-btn,
  .term-page .grid-toolbar .term-quicklaunch-btn {
    background: var(--tg-pill) !important;
    border-color: var(--tg-pill-stroke) !important;
    color: var(--tg-fg-2) !important;
  }
  .term-page .grid-toolbar .term-btn-icon:hover,
  .term-page .grid-toolbar .term-btn:hover,
  .term-page .grid-toolbar .term-quicklaunch-btn:hover {
    background: var(--tg-pill-hover) !important;
    color: var(--tg-fg) !important;
  }
  .term-page .grid-toolbar .term-btn.primary {
    background: color-mix(in srgb, var(--tg-gold) 22%, rgba(255, 255, 255, 0.06)) !important;
    border-color: color-mix(in srgb, var(--tg-gold) 45%, transparent) !important;
    color: var(--tg-gold) !important;
  }
  /* Selected item: a lighter frosted pill (not a coloured block). */
  .term-page .grid-toolbar .workspace-btn.active,
  .term-page .grid-toolbar .toolbar-btn.active {
    background: rgba(255, 255, 255, 0.2) !important;
    border-color: rgba(255, 255, 255, 0.3) !important;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35) !important;
  }

  /* ── Grid: flush canvas + padded tiles = the gutter ──────── */
  .term-page .term-grid-canvas { overflow: visible !important; }
  .term-page .term-grid-canvas .term-tile {
    padding: var(--tg-half) !important;
    overflow: visible !important;
  }

  /* ── Pane card: rounded clear glass, ONE backdrop per pane ─ */
  .term-page .term-grid-canvas .term-card {
    border-radius: var(--tg-radius) !important;
    overflow: hidden !important;
    background: var(--tg-body) !important;
    backdrop-filter: var(--tg-body-blur) !important;
    -webkit-backdrop-filter: var(--tg-body-blur) !important;
    border: 0 !important;
    box-shadow: var(--tg-depth) !important;
    isolation: isolate;
  }
  .term-page .term-grid-canvas .term-card:hover { background: var(--tg-body) !important; }
  /* Specular rim drawn ABOVE the content (an inset shadow on the card itself
     would be painted under the header/body backgrounds). Zero layout. */
  .term-page .term-grid-canvas .term-card::after {
    display: block !important;
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    z-index: 8;
    box-shadow: var(--tg-rim);
    background: none;
    opacity: 1;
  }
  .term-page .term-grid-canvas .term-card.active::after,
  .term-page .term-grid-canvas .term-card.focused::after {
    box-shadow: var(--tg-rim), inset 0 0 0 1.5px color-mix(in srgb, var(--tg-gold) 55%, transparent);
  }
  .term-page .term-grid-canvas .term-card.drag-over::after {
    box-shadow: var(--tg-rim), inset 0 0 0 2px var(--tg-gold);
  }
  /* Federation node colour: a top light line instead of a 3 px border (no
     layout shift between local and remote panes). */
  .term-page .term-grid-canvas .term-card.term-node-hi { border-top: 0 !important; }
  .term-page .term-grid-canvas .term-card.term-node-hi::after {
    box-shadow: var(--tg-rim), inset 0 2px 0 var(--tnc);
  }
  .term-page .term-grid-canvas .term-tile.is-dragging .term-card {
    box-shadow: 0 24px 60px -18px rgba(0, 0, 0, 0.75) !important;
  }

  /* Header: sheen over the pane glass, exactly PANE_GUTTER shorter than the
     flush header (pays for the vertical gutter, rows unchanged). The flush
     header is 5 px + content + 5 px + 1 px border; content height depends on
     font rounding (32 px at 100 %, 33.35 CSS px at the 0.698 laptop zoom), so
     the header loses the gutter from its PADDING, never a fixed height, and
     no header child changes size. */
  .term-page .term-grid-canvas .term-card-header {
    padding-top: calc(5px - var(--tg-half)) !important;
    padding-bottom: calc(5px - var(--tg-half)) !important;
    padding-left: 12px !important;
    padding-right: 6px !important;
    background: var(--tg-sheen) !important;
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    border-bottom: 1px solid rgba(255, 255, 255, 0.10) !important;
  }
  .term-page .term-grid-stack .term-card-header {
    background: var(--tg-sheen) !important;
    border-bottom: 1px solid rgba(255, 255, 255, 0.10) !important;
  }
  .term-page .term-grid-canvas .term-card-title { color: var(--tg-fg) !important; }
  .term-page .term-grid-canvas .term-cli-indicator {
    border-radius: 999px !important;
    background: rgba(255, 255, 255, 0.08) !important;
    opacity: 0.9;
  }
  .term-page .term-grid-canvas .term-card-node { border-radius: 999px !important; }
  .term-page .term-grid-canvas .term-card-action-btn {
    ${PILL}
    padding: 2px 5px !important; /* flush size: header content height unchanged */
  }
  .term-page .term-grid-canvas .term-card-action-btn:hover {
    background: var(--tg-pill-hover) !important;
    color: var(--tg-fg) !important;
  }
  .term-page .term-grid-canvas .term-card-action-btn.close:hover {
    background: rgba(239, 68, 68, 0.22) !important;
    border-color: rgba(239, 68, 68, 0.45) !important;
    color: #fecaca !important;
  }

  /* Body: the pane glass shows straight through (no second surface). The
     xterm host keeps inset 0, so FitAddon measures the flush box. */
  .term-page .term-grid-canvas .term-output,
  .term-page .term-grid-stack .term-output { background: transparent !important; }
  ${XTERM_TEXT(".term-page .term-output")}

  /* Footer: sheen over the pane glass, same box as before. */
  .term-page .term-grid-canvas .term-card-footer {
    background: var(--tg-sheen) !important;
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    border-top: 1px solid rgba(255, 255, 255, 0.08) !important;
    padding-left: 14px !important;
    padding-right: 14px !important;
  }
  .term-page .term-grid-canvas .term-pill { border-radius: 999px !important; }
  .term-page .term-grid-canvas .term-timestamp { color: var(--tg-fg-2) !important; }

  /* Resize handles sit in the gutter (the tile edge), outside the glass. */
  .term-page .term-grid-canvas .term-tile .term-resize-n,
  .term-page .term-grid-canvas .term-tile .term-resize-s { left: calc(var(--tg-radius) + var(--tg-half)) !important; right: calc(var(--tg-radius) + var(--tg-half)) !important; }
  .term-page .term-grid-canvas .term-tile .term-resize-e,
  .term-page .term-grid-canvas .term-tile .term-resize-w { top: calc(var(--tg-radius) + var(--tg-half)) !important; bottom: calc(var(--tg-radius) + var(--tg-half)) !important; }

  /* No permanent corner glyphs in the gutter; the handle lights up on hover. */
  .term-page .term-grid-canvas .term-tile .term-resize-handle::after { border: 0 !important; }

  /* Snap guides / dock preview follow the same radius language. */
  .term-page .term-dock-preview { border-radius: var(--tg-radius) !important; }

  /* Maximized pane keeps the half gutter + radius instead of a square bleed. */
  .term-page .term-grid-canvas .term-card.expanded {
    inset: var(--tg-half) !important;
    width: auto !important;
    height: auto !important;
  }

  /* Phones: the stacked column already had its own 4 px edge, so it keeps its
     old geometry, header and the default 14 px scrollbar (cols/rows
     unchanged) and only takes the rounded glass look. */
  .term-page .term-grid-stack {
    --term-scrollbar-size: ${XTERM_DEFAULT_SCROLLBAR}px;
    background: transparent !important;
  }
  .term-page .term-grid-stack > .term-card {
    border-radius: var(--tg-radius) !important;
    overflow: hidden !important;
    background: var(--tg-body) !important;
    backdrop-filter: var(--tg-body-blur) !important;
    -webkit-backdrop-filter: var(--tg-body-blur) !important;
    box-shadow: var(--tg-rim), var(--tg-depth) !important;
  }

  /* Activity bar below the grid: glass + radius, horizontal inset only (a
     vertical margin would shrink the canvas and change rows). */
  .term-page .term-lower-section {
    margin: 0 var(--tg-half) !important;
    border-radius: var(--tg-radius) var(--tg-radius) 0 0 !important;
    background: var(--tg-chrome) !important;
    box-shadow: var(--tg-rim) !important;
  }

  /* ── Fallbacks ───────────────────────────────────────────── */
  @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
    .term-page { --tg-chrome-tint: rgba(30, 30, 36, 0.92); --tg-body: rgba(12, 13, 17, 0.9); }
  }
  @media (prefers-reduced-transparency: reduce) {
    .term-page { --tg-chrome-tint: rgba(28, 28, 33, 0.97); --tg-chrome-blur: none; ${SOLID} }
  }
  /* Low-power / GPU-off (low-power.css drops every backdrop-filter): the pane
     stays CLEAR — a lighter tint over the already-blurred background layer,
     text shadow kept — it just skips its own blur. */
  :root.perf-mode .term-page,
  :root.low-power .term-page,
  :root[data-gpu-mode="off"] .term-page { ${LOW_POWER} }
  :root[data-theme="light"] .term-page { --tg-chrome-tint: rgba(44, 44, 52, calc(0.66 - var(--tg-clarity) * 0.25)); }
`;

/**
 * The same material for a terminal pane embedded in the /grid page
 * (<terminal-grid-panel>, which hides the inner card header/footer and uses
 * the panel's own `.ep-header`). The host keeps its flush absolute rect and
 * pads the visible card by g/2; the header gives back the vertical gutter
 * (padding 6 -> 2 px top and bottom) and the scrollbar the horizontal one.
 */
export const TERMINAL_GRID_PANEL_GLASS_CSS = `
  :host { ${TOKENS}
    padding: var(--tg-half);
    border-radius: 0 !important;
    overflow: visible !important;
    box-shadow: none !important;
    background: transparent !important;
  }
  :host([data-term-body="solid"]) { ${SOLID} }
  :host(.active) .ep-panel::after {
    box-shadow: var(--tg-rim), inset 0 0 0 1.5px color-mix(in srgb, var(--tg-gold) 55%, transparent);
  }
  .ep-panel {
    position: relative;
    border-radius: var(--tg-radius) var(--tg-radius) 12px 12px !important;
    background: var(--tg-body) !important;
    box-shadow: var(--tg-depth) !important;
    /* The pane's one backdrop layer. */
    backdrop-filter: var(--tg-body-blur) !important;
    -webkit-backdrop-filter: var(--tg-body-blur) !important;
    isolation: isolate;
  }
  .ep-panel::after {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    z-index: 40;
    box-shadow: var(--tg-rim);
  }
  /* Flush header = 6 px + content + 6 px + 1 px: the gutter comes out of the
     padding only, so the header is exactly PANE_GUTTER shorter. */
  .ep-header {
    padding-top: calc(6px - var(--tg-half)) !important;
    padding-bottom: calc(6px - var(--tg-half)) !important;
    padding-left: 12px !important;
    border-radius: var(--tg-radius) var(--tg-radius) 0 0;
    background: var(--tg-sheen) !important;
    border-bottom: 1px solid rgba(255, 255, 255, 0.10) !important;
  }
  .ep-title { color: var(--tg-fg) !important; }
  .ep-ctrl-btn { ${PILL} }
  .ep-ctrl-btn:hover { background: var(--tg-pill-hover) !important; color: var(--tg-fg) !important; }
  .ep-ctrl-btn.close:hover { background: rgba(239, 68, 68, 0.22) !important; color: #fecaca !important; }
  .ep-select, .ep-input, .tg-session-swap { border-radius: 999px !important; }
  /* The body keeps its own clip (the panel lets header popovers escape), so
     it carries the bottom radius — the same 12 px clip the flush panel had. */
  .ep-body {
    border-radius: 0 0 12px 12px;
    background: transparent !important;
    padding: 0 !important;
  }
  .ep-body .term-card, .ep-body .term-output {
    background: transparent !important;
    box-shadow: none !important;
    /* Keep the flush card's 1 px border box (FitAddon box unchanged). */
    border-color: transparent !important;
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
  }
  ${XTERM_TEXT(".ep-body")}
  /* Very narrow panes wrap the header to a 74 px min-height block (flush
     rule); give the gutter back there too. */
  @container (max-width: 280px) {
    .ep-header { min-height: calc(74px - var(--tg-gutter)) !important; }
  }
  @media (prefers-reduced-transparency: reduce) {
    :host { --tg-chrome-tint: rgba(28, 28, 33, 0.97); --tg-chrome-blur: none; ${SOLID} }
  }
`;

/**
 * /grid (masonry-grid shadow root): the same gutter for EVERY panel type, so
 * a terminal pane lines up with the chat / chart / kanban panes next to it.
 * Panel rects and the workspace keep their flush size (the layout engine is
 * untouched); every panel host pads its visible card by g/2. Outer-scope
 * rules beat the children's own `:host` rules, so their shadow DOM is untouched.
 */
export const GRID_PANE_GUTTER_CSS = `
  :host { --tg-gutter: ${PANE_GUTTER}px; --tg-half: ${PANE_GUTTER / 2}px; --tg-radius: 16px; }
  .grid-workspace-with-sidebar > :is(masonry-panel, terminal-grid-panel, canvas-grid-panel,
      chart-grid-panel, video-grid-panel, voice-grid-panel, gpu-grid-panel,
      kanban-grid-panel, database-grid-panel, activity-grid-panel) {
    padding: var(--tg-half);
    box-sizing: border-box;
    border-radius: 0;
    overflow: visible;
    box-shadow: none;
    background: transparent;
  }
  /* Light-DOM shell panels: a transparent border is the half gutter; the
     clip (overflow) follows the padding box, i.e. the visible rounded card. */
  .grid-workspace-with-sidebar > .grid-panel-shell,
  .grid-workspace-with-sidebar > .panel-recycle-placeholder {
    box-sizing: border-box;
    border: var(--tg-half) solid transparent !important;
    background-clip: padding-box !important;
    border-radius: calc(16px + var(--tg-half)) !important;
  }
`;

/**
 * Document-level rule for the pages that host glass panes. The app shell runs
 * a permanent `crt-flicker` opacity animation (styles/layout.css); opacity < 1
 * makes `.shell` a Backdrop Root, so a pane's backdrop-filter could never
 * reach the background layer (it lives at body level) and the "frosted" pane
 * was only see-through. Stop the flicker while /terminals or /grid is shown.
 */
const GLASS_PAGE_GLOBAL_CSS = `
  .shell:has(> .content--terminals, > .content--grid, .term-page) {
    animation: none !important;
    opacity: 1 !important;
  }
`;

export function ensureTerminalGlassGlobalStyles(doc: Document | undefined = globalThis.document): void {
  if (!doc?.head || doc.getElementById("tg-glass-global")) return;
  const style = doc.createElement("style");
  style.id = "tg-glass-global";
  style.textContent = GLASS_PAGE_GLOBAL_CSS;
  doc.head.appendChild(style);
}
