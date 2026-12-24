/** /terminals: the Terminals | Subagents | All switch and the two live layouts. */
export const LIVE_VIEW_CSS = `
  .term-view-toggle { display: inline-flex; flex: none; align-items: center; gap: 2px; padding: 3px; border-radius: 999px; background: rgba(0, 0, 0, 0.28); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1); }
  .term-view-toggle button { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px; border: 0; border-radius: 999px; background: transparent; color: var(--tg-fg-2); font: 600 12.5px/1 Inter, system-ui, sans-serif; letter-spacing: 0; text-transform: none; cursor: pointer; white-space: nowrap; }
  .term-view-toggle button:hover { color: var(--tg-fg); }
  .term-view-toggle button[aria-selected="true"] { background: rgba(255, 255, 255, 0.2); color: var(--tg-fg); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35); }
  .term-view-toggle button:focus-visible { outline: 2px solid var(--tg-gold); outline-offset: 1px; }
  .term-view-toggle span { font-variant-numeric: tabular-nums; opacity: 0.72; }
  .term-view-toggle i { width: 7px; height: 7px; border-radius: 50%; background: #fbbf24; }

  .term-page[data-view="subagents"] .term-topbar-right { margin-left: auto; }

  .term-body > live-sessions-grid, .term-all { flex: 1; min-width: 0; min-height: 0; }
  .term-all { display: flex; flex-direction: column; gap: 6px; }
  .term-all-live { flex: 1.15 1 0; min-height: 0; }
  .term-all-terms { flex: 1 1 0; min-height: 0; display: flex; position: relative; }
  .term-all-terms > * { flex: 1; min-width: 0; }

  /* Light theme: the panes stay dark glass, so make them dark enough for the
     text on them; headings sit on the light page and turn dark. */
  :root[data-theme="light"] live-sessions-grid {
    --tg-body: rgba(22, 23, 29, 0.86);
    --tg-chrome: var(--tg-sheen), rgba(34, 36, 44, 0.9);
    --tg-text-shadow: none;
    --lg-heading: #1c1b18;
    --lg-heading-2: #57534a;
  }

  :root[data-theme="light"] .term-page { --tg-chrome-tint: rgba(38, 39, 47, 0.88); }
  :root[data-theme="light"] .term-page .term-title { color: #fff; }
  :root[data-theme="light"] .term-page .term-fed-select .fns-summary-name { color: #f4f4f5; }

  /* Laptops: the app zooms <body> to 0.7 (styles/viewport-scale.css). Fill the
     window anyway, and keep the live text readable at that scale. */
  @media (min-width: 1101px) and (max-width: 1680px) {
    .term-page { height: calc(100vh / var(--ui-viewport-zoom, 0.7) - 56px); }
    live-sessions-grid { zoom: 1.28; }
    .term-view-toggle button { font-size: 14.5px; height: 30px; }
  }

  @media (max-width: 768px) {
    .term-page .term-view-toggle { order: -1; width: 100%; grid-column: 1 / -1; }
    .term-view-toggle button { flex: 1; height: 44px; justify-content: center; }
    .term-all { overflow: auto; display: block; }
    .term-all-live { height: 62dvh; }
    .term-all-terms { height: 72dvh; margin-top: 8px; }
  }
`;
