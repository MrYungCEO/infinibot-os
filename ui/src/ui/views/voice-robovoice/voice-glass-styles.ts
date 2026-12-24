/**
 * Voice page — clear glass + dynamic lighting.
 *
 * The Voice page used to paint its own near-black "holo" canvas over the app
 * window. This sheet moves it onto the app's glass system instead:
 *
 *   - no page canvas: the app window's frosted glass (styles/glass/
 *     materials.css, which honours Appearance → Background photo, blur, dim
 *     and clarity) shows straight through;
 *   - panels, pills, device pickers and transcript are the INSIDE-the-window
 *     tiers (--glass-thin fill, white specular hairlines, --glass-selected
 *     pills), exactly like every other page; no second backdrop blur;
 *   - gold stays the accent (primary button, focus, orb), white Inter ink;
 *   - lighting layers (voice-lighting.ts) sit under the glass and on its rim.
 *
 * Only --glass-* tokens are read; nothing here defines a global token.
 * Scope: `.vg` on the session's .hud-container (+ the console host sheet),
 * one class stronger than the holo sheet so its !important rules lose.
 */

import { css, unsafeCSS } from "lit";

const S = unsafeCSS(".hud-container.hx-holo.vg:not(.live-action-on)");

/** Rim mask: paint only a 1px ring of the element's box. */
const RING = css`
  padding: 1px;
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
`;

/** <voice-session-view> additions (appended last). */
export const voiceSessionGlass = css`
  :host {
    --vl-cool: 150 192 255;
    --vl-warm-rgb: 255 194 96;
    --vg-panel-radius: var(--glass-radius-lg, 20px);
    --vg-ink: var(--glass-fg, #fff);
    --vg-ink-2: var(--glass-fg-2, rgba(255, 255, 255, 0.78));
    --vg-ink-3: var(--glass-fg-3, rgba(255, 255, 255, 0.66));
    --vg-stroke: var(--glass-stroke, rgba(255, 255, 255, 0.1));
    --vg-stroke-2: var(--glass-stroke-strong, rgba(255, 255, 255, 0.17));
    --vg-thin: var(--glass-thin, rgba(255, 255, 255, 0.07));
    --vg-well: rgba(0, 0, 0, 0.22);
    --vg-font: var(--font-ui, "Inter", system-ui, sans-serif);
    /* The holo palette's text tints → glass ink (gold stays for accents). */
    --hx-meta: var(--vg-ink-3);
    --hx-font-sans: var(--vg-font);
    --hx-font-head: var(--vg-font);
  }

  /* ── Canvas: the window glass shows through ─────────────────────── */
  ${S} {
    background: transparent !important;
    border-radius: inherit !important;
  }
  ${S} > .hud-frame-corners,
  ${S} .center-scanlines,
  ${S} .center-vignette,
  ${S} .center-corners,
  ${S} hud-corners { display: none !important; }

  /* Everything on the stage sits above the ambient light. */
  ${S} > :is(.hud-header, .panel-left, .panel-right, .hud-footer) { position: relative; z-index: 1; }
  ${S} > .panel-center { z-index: 1; }
  ${S} > .vc-floating-pills { z-index: 3; }

  /* ── Header ─────────────────────────────────────────────────────── */
  ${S} .hud-header .system-title {
    color: var(--vg-ink); text-shadow: none; font: 650 12px/1 var(--vg-font); letter-spacing: var(--glass-tracking-caps, 0.14em);
  }
  ${S} .hud-header .system-title svg { color: var(--glass-gold); }
  ${S} .hud-header .hx-brand-mark { color: var(--vg-ink); text-shadow: 0 0 24px rgba(255, 255, 255, 0.25); font-family: var(--vg-font); font-weight: 300; letter-spacing: 0.6em; }
  ${S} .hud-header .hx-brand-mark::before, ${S} .hud-header .hx-brand-mark::after { background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.35), transparent) !important; }
  ${S} .hud-header .hx-brand-sub { color: var(--vg-ink-3); font-family: var(--vg-font); letter-spacing: 0.32em; }
  ${S} .system-time { color: var(--vg-ink-2); font-family: var(--glass-font-mono, ui-monospace, monospace); }
  ${S} .system-time::before { display: none; }
  ${S} .status-badge {
    border: 0 !important; color: var(--vg-ink-2); font-family: var(--vg-font); letter-spacing: 0.1em;
    background: var(--vg-thin) !important; box-shadow: inset 0 0 0 1px var(--vg-stroke), inset 0 1px 0 rgba(255, 255, 255, 0.1) !important;
  }
  ${S} .status-badge.live { color: #b7f7c9; box-shadow: inset 0 0 0 1px rgba(74, 222, 128, 0.35), 0 0 14px -6px rgba(74, 222, 128, 0.7) !important; }

  /* ── Glass panels: left (transcript + log) and right (system) ───── */
  ${S} .panel-left,
  ${S} .panel-right {
    isolation: isolate;
    margin: 4px 0 8px;
    border-radius: var(--vg-panel-radius) !important;
    background: var(--vg-thin) !important;
    box-shadow: var(--glass-thin-shadow, inset 0 1px 0 rgba(255, 255, 255, 0.07)), 0 18px 40px -28px rgba(0, 0, 0, 0.55) !important;
    overflow: hidden;
  }
  ${S} .panel-left { padding: 6px !important; margin-left: 4px; }
  ${S} .panel-right { padding: 0 6px 6px !important; margin-right: 4px; }
  ${S} .panel-left::before, ${S} .panel-right::before { display: none !important; }
  ${S} .vc-left-transcript,
  ${S} .vc-left-log {
    background: transparent !important; border-radius: calc(var(--vg-panel-radius) - 6px) !important;
  }
  ${S} .vc-left-log { background: var(--vg-well) !important; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.05) !important; }
  ${S} .vc-left-splitter { background: transparent !important; }
  ${S} .panel-header::after, ${S} .vc-left-transcript > .panel-header::after {
    background: linear-gradient(90deg, rgba(255, 255, 255, 0.16), transparent) !important;
  }
  ${S} .panel-header .panel-title,
  ${S} .panel-header .panel-title span,
  ${S} .log-title,
  ${S} .module-title {
    font: 650 11px/1 var(--vg-font) !important; letter-spacing: var(--glass-tracking-caps, 0.14em) !important;
    color: var(--vg-ink) !important; text-shadow: none !important;
  }
  ${S} .panel-title svg, ${S} .log-title svg, ${S} .module-title svg { color: var(--glass-gold) !important; }
  ${S} .panel-badge {
    color: var(--vg-ink-2) !important; border: 0 !important; background: var(--vg-thin) !important;
    box-shadow: inset 0 0 0 1px var(--vg-stroke) !important;
  }
  ${S} .module-label { color: var(--vg-ink-3) !important; font: 600 9.5px/1.3 var(--vg-font) !important; letter-spacing: 0.1em; }
  ${S} .module-value { color: var(--vg-ink) !important; }
  ${S} .module-value.gold { color: var(--glass-gold-hi) !important; }
  ${S} .module-row { border-bottom-color: rgba(255, 255, 255, 0.06) !important; }
  ${S} .log-time { color: var(--vg-ink-3); }
  ${S} .log-entry.info .log-text { color: var(--vg-ink-2); }
  ${S} .empty-state span { color: var(--vg-ink-2); }
  ${S} .empty-state svg { color: var(--vg-ink-2); opacity: 0.6; }
  ${S} .hx-convo-status { color: var(--vg-ink-3); }
  ${S} .hx-convo-status b { color: var(--vg-ink-2); }

  /* Device pickers, selects, inputs: frosted wells. */
  ${S} .device-select,
  ${S} select.device-select {
    color: var(--vg-ink) !important; font-family: var(--vg-font) !important; border-radius: 12px !important;
    border: 1px solid var(--vg-stroke) !important; font-size: 12px !important;
    background:
      linear-gradient(45deg, transparent 50%, currentColor 50%) calc(100% - 15px) 50% / 5px 5px no-repeat,
      linear-gradient(135deg, currentColor 50%, transparent 50%) calc(100% - 10px) 50% / 5px 5px no-repeat,
      rgba(255, 255, 255, 0.07) !important;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.1) !important;
  }
  ${S} .device-select:hover:not(:disabled) { border-color: var(--vg-stroke-2) !important; }
  ${S} .device-select option, ${S} .vs-agent-select option, ${S} .vc-pill--select select option { background: #1a1a1e; color: #fff; }
  ${S} .vs-toggle-row { color: var(--vg-ink-2); }
  ${S} .vs-volume::-webkit-slider-runnable-track {
    height: 4px; background: linear-gradient(90deg, rgba(255, 255, 255, 0.85), rgba(255, 255, 255, 0.85) var(--pct, 100%), rgba(255, 255, 255, 0.16) var(--pct, 100%)); box-shadow: none;
  }
  ${S} .vs-volume::-webkit-slider-thumb {
    width: 16px; height: 16px; margin-top: -6px; background: #fff; border: 0; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.45);
  }

  /* ── Pills + controls: chrome glass pills, gold primary ─────────── */
  ${S} .vc-pill,
  ${S} .ctrl-btn:not(.primary):not(.danger),
  ${S} .log-clear-btn,
  ${S} .vs-mini-btn,
  ${S} .blob-style-toggle,
  ${S} .right-panel-collapse-btn,
  ${S} .vc-model-settings-btn {
    color: var(--vg-ink) !important; font-family: var(--vg-font) !important; letter-spacing: 0.08em !important;
    border: 0 !important; border-radius: 999px !important;
    background: var(--glass-sheen), rgba(255, 255, 255, 0.1) !important;
    box-shadow: inset 0 0 0 1px var(--vg-stroke), inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 6px 18px -10px rgba(0, 0, 0, 0.6) !important;
    text-shadow: var(--glass-chrome-text-shadow, none);
  }
  ${S} .vc-pill:hover:not(:disabled),
  ${S} .ctrl-btn:not(.primary):not(.danger):hover:not(:disabled),
  ${S} .log-clear-btn:hover, ${S} .vs-mini-btn:hover:not(:disabled), ${S} .blob-style-toggle:hover {
    background: var(--glass-sheen), var(--glass-selected-hover, rgba(255, 255, 255, 0.2)) !important; transform: none;
  }
  ${S} select.vs-agent-select {
    color: var(--vg-ink) !important; font-family: var(--vg-font) !important; letter-spacing: 0.08em !important;
    border: 0 !important; border-radius: 999px !important; text-shadow: var(--glass-chrome-text-shadow, none);
    background:
      linear-gradient(45deg, transparent 50%, currentColor 50%) calc(100% - 19px) 55% / 4px 4px no-repeat,
      linear-gradient(135deg, currentColor 50%, transparent 50%) calc(100% - 15px) 55% / 4px 4px no-repeat,
      var(--glass-sheen), rgba(255, 255, 255, 0.1) !important;
    box-shadow: inset 0 0 0 1px var(--vg-stroke), inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 6px 18px -10px rgba(0, 0, 0, 0.6) !important;
  }
  ${S} .ctrl-btn.active, ${S} .vc-pill.is-live {
    background: var(--glass-sheen), var(--glass-selected, rgba(255, 255, 255, 0.15)) !important;
    box-shadow: inset 0 0 0 1px var(--glass-stroke-gold), inset 0 1px 0 rgba(255, 255, 255, 0.24), 0 0 18px -8px var(--glass-gold-a40) !important;
  }
  ${S} .vc-pill.is-off { color: #fecaca !important; box-shadow: inset 0 0 0 1px rgba(248, 113, 113, 0.45) !important; }
  ${S} .vc-pill-dot { opacity: 0.8; }
  ${S} .ctrl-btn.primary {
    color: var(--glass-ink, #0b0906) !important; border: 0 !important; border-radius: 999px !important; font-family: var(--vg-font) !important;
    background: var(--glass-gold-fill) !important; letter-spacing: 0.14em !important;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65), 0 0 0 1px rgba(122, 88, 22, 0.35),
      0 0 calc(10px + 24px * var(--vl-i, 0.2)) -6px rgb(var(--vl-warm-rgb) / 0.8), 0 10px 26px -14px rgba(0, 0, 0, 0.8) !important;
  }
  ${S} .ctrl-btn.danger {
    color: #fff !important; border: 0 !important; border-radius: 999px !important; font-family: var(--vg-font) !important;
    background: rgba(239, 68, 68, 0.28) !important; box-shadow: inset 0 0 0 1px rgba(248, 113, 113, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.18) !important;
  }
  ${S} .mic-btn { box-shadow: inset 0 0 0 1px var(--vg-stroke-2), 0 0 30px -10px rgb(var(--vl-warm-rgb) / 0.6); }
  ${S} .hud-footer .divider { background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.22), transparent) !important; }

  /* Status line under the orb. */
  ${S} .status-text { color: var(--vg-ink) !important; font-family: var(--vg-font) !important; font-weight: 300; letter-spacing: 0.42em !important; text-shadow: 0 0 22px rgba(255, 255, 255, 0.25) !important; }
  ${S} .status-text.speaking { color: var(--glass-gold-hi) !important; text-shadow: 0 0 22px rgb(var(--vl-warm-rgb) / 0.55) !important; }
  ${S} .status-sub { color: var(--vg-ink-3) !important; font-family: var(--vg-font) !important; letter-spacing: 0.1em !important; }

  /* Notices on the stage. */
  ${S} .vs-notice, ${S} .vs-tts-fault, ${S} .vs-audio-unlock { font-family: var(--vg-font); }

  /* ═════════════════════════ DYNAMIC LIGHTING ═════════════════════════
     Layers (written by voice-lighting.ts: --vl-i, --vl-warm, --vl-px/py;
     --vl-x/--vl-y = orb centre, set per element on resize):
       .vl-ambient  whole-stage glow from the orb, under every panel
       .vl-spill    the orb's light on a panel's glass, under its content
       .vl-rim      specular rim: the panel edge facing the orb catches light
     Only opacity/transform change per frame, so the compositor does it. */
  .vl-ambient, .vl-spill, .vl-rim { position: absolute; inset: 0; pointer-events: none; border-radius: inherit; }
  .vl-ambient { z-index: 0; overflow: hidden; contain: strict; }
  .vl-ambient > i, .vl-spill > i { position: absolute; inset: 0; border-radius: inherit; will-change: opacity; }
  .vl-ambient > i {
    inset: -40px;
    transform: translate3d(calc(var(--vl-px, 0) * -14px), calc(var(--vl-py, 0) * -10px), 0);
    will-change: opacity, transform;
  }
  .vl-ambient > .cool {
    opacity: calc(var(--vl-i, 0.2) * (1 - var(--vl-warm, 0)) * 0.9);
    background: radial-gradient(52% 58% at var(--vl-x, 50%) var(--vl-y, 48%), rgb(var(--vl-cool) / 0.3) 0%, rgb(var(--vl-cool) / 0.1) 38%, transparent 72%);
  }
  .vl-ambient > .warm {
    opacity: calc(var(--vl-i, 0.2) * var(--vl-warm, 0));
    background: radial-gradient(54% 60% at var(--vl-x, 50%) var(--vl-y, 48%), rgb(var(--vl-warm-rgb) / 0.4) 0%, rgb(var(--vl-warm-rgb) / 0.13) 40%, transparent 74%);
  }
  .vl-ambient > .pulse {
    opacity: 0;
    background: radial-gradient(40% 46% at var(--vl-x, 50%) var(--vl-y, 48%), rgb(255 226 170 / 0.32), transparent 70%);
  }
  .hud-container[data-vl-state="thinking"] .vl-ambient > .pulse { animation: vl-think 1.7s ease-in-out infinite; }
  @keyframes vl-think { 0%, 100% { opacity: 0.08; } 50% { opacity: 0.85; } }

  .vl-spill { z-index: -1; overflow: hidden; }
  .vl-spill > .cool {
    opacity: calc(var(--vl-i, 0.2) * (1 - var(--vl-warm, 0)));
    background: radial-gradient(circle at var(--vl-x, 120%) var(--vl-y, 50%), rgb(var(--vl-cool) / 0.3) 0, rgb(var(--vl-cool) / 0.13) 480px, rgb(var(--vl-cool) / 0.04) 820px, transparent 1100px);
  }
  .vl-spill > .warm {
    opacity: calc(var(--vl-i, 0.2) * var(--vl-warm, 0));
    background: radial-gradient(circle at var(--vl-x, 120%) var(--vl-y, 50%), rgb(var(--vl-warm-rgb) / 0.42) 0, rgb(var(--vl-warm-rgb) / 0.18) 480px, rgb(var(--vl-warm-rgb) / 0.05) 820px, transparent 1100px);
  }
  .vl-rim {
    z-index: 2;
    ${RING}
    opacity: calc(0.35 + var(--vl-i, 0.2) * 0.65);
    will-change: opacity;
    background:
      radial-gradient(circle at var(--vl-x, 120%) var(--vl-y, 50%), rgba(255, 246, 228, 1) 0, rgba(255, 246, 228, 0.6) 480px, rgba(255, 246, 228, 0.12) 900px, rgba(255, 255, 255, 0.04) 1200px),
      var(--glass-specular-edge, linear-gradient(155deg, rgba(255, 255, 255, 0.5), rgba(255, 255, 255, 0.05)));
  }
  /* The orb itself breathes with the light (a halo, not a re-render). */
  .orb-container::before {
    content: ""; position: absolute; left: 50%; top: 50%; width: 120%; aspect-ratio: 1; translate: -50% -50%;
    border-radius: 50%; pointer-events: none; z-index: -1;
    background: radial-gradient(circle, rgb(var(--vl-warm-rgb) / 0.22), rgb(var(--vl-cool) / 0.08) 45%, transparent 68%);
    opacity: var(--vl-i, 0.2); will-change: opacity;
  }

  @media (prefers-reduced-motion: reduce) {
    .vl-ambient > i { transform: none; }
    .hud-container[data-vl-state="thinking"] .vl-ambient > .pulse { animation: none; opacity: 0.4; }
  }
  /* Low-power: no blur anywhere already; keep a static tint, drop the parallax layer size. */
  :host-context(html.low-power) .vl-ambient > i { inset: 0; transform: none; will-change: auto; }
  :host-context(html.low-power) .hud-container[data-vl-state="thinking"] .vl-ambient > .pulse { opacity: 0.4; }

  /* Phone stack: panels stack full width, keep their glass but tighter. */
  @media (max-width: 900px) {
    ${S} .panel-left, ${S} .panel-right { margin: 6px 4px; }
  }
  /* Light theme: dark ink on the light frosted window. */
  :host-context(html[data-theme="light"]) {
    --vg-ink: #17140f; --vg-ink-2: rgba(23, 20, 15, 0.78); --vg-ink-3: rgba(23, 20, 15, 0.62);
    --vg-stroke: rgba(23, 20, 15, 0.12); --vg-well: rgba(255, 255, 255, 0.4); --vg-thin: rgba(255, 255, 255, 0.45);
  }
`;

/**
 * Adopted into the shadow roots of the voice page's own instances of shared
 * components (holo-panel is also used by Content Studio, so its class sheet
 * stays untouched): glass rows instead of smoked holo cards.
 */
export const voiceChildSkin = css`
  /* <holo-panel frame="brackets"> modules in the System panel */
  :host([frame="brackets"]) .hp {
    background: transparent !important; box-shadow: none !important;
    backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07) !important; border-radius: 0 !important;
  }
  :host([frame="brackets"]) .tick { display: none !important; }
  /* <voice-live-pipeline> card */
  .card {
    background: var(--glass-thin, rgba(255, 255, 255, 0.07)) !important;
    border: 0 !important; border-radius: 16px !important;
    box-shadow: inset 0 0 0 1px var(--glass-stroke, rgba(255, 255, 255, 0.1)), inset 0 1px 0 rgba(255, 255, 255, 0.14) !important;
    backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
  }
  /* <voice-core>: the stage grid fights the photo; keep the orb + beam. */
  .grid { opacity: 0.35; }
`;

/** <voice-terminal-stream> under the session: a thin glass bar. */
export const voiceStreamSkin = css`
  section.panel {
    background: var(--glass-sheen), var(--glass-thin, rgba(255, 255, 255, 0.07)) !important;
    border: 0 !important; border-radius: 16px !important;
    box-shadow: inset 0 0 0 1px var(--glass-stroke, rgba(255, 255, 255, 0.1)), inset 0 1px 0 rgba(255, 255, 255, 0.16) !important;
    backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
  }
`;

/** <voice-persona-library> (Personas tab): thin glass cards, wells and pills; the editor drawer keeps its solid sheet. */
export const voicePersonaSkin = css`
  .card, .glass {
    background: var(--glass-sheen), var(--glass-thin, rgba(255, 255, 255, 0.07)) !important;
    box-shadow: var(--glass-thin-shadow, inset 0 1px 0 rgba(255, 255, 255, 0.07));
  }
  .glass:not(.card) { border-color: var(--glass-stroke, rgba(255, 255, 255, 0.1)); }
  .btn:not(.gold), .icons button:not(.on), .radio button:not(.on) {
    background: rgba(255, 255, 255, 0.08); border-color: var(--glass-stroke, rgba(255, 255, 255, 0.1)); color: var(--glass-fg, #fff);
  }
  .btn:not(.gold):hover { background: var(--glass-selected, rgba(255, 255, 255, 0.15)); }
  .search, .seg, input:not([type="search"]):not(.title):not([type="checkbox"]):not([type="range"]), select, textarea {
    background-color: rgba(0, 0, 0, 0.22); border-color: var(--glass-stroke, rgba(255, 255, 255, 0.1));
  }
  .seg button { color: var(--glass-fg-2, rgba(255, 255, 255, 0.78)); }
  .seg button.on { background: var(--glass-selected, rgba(255, 255, 255, 0.15)); color: var(--glass-fg, #fff); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16); }
`;

/** Add a sheet to one element's shadow root (instance only, idempotent). */
export function adoptSkin(el: Element | null | undefined, sheet: CSSStyleSheet | undefined): void {
  const root = (el as HTMLElement | null)?.shadowRoot;
  if (!root || !sheet || !("adoptedStyleSheets" in root)) return;
  if (root.adoptedStyleSheets.includes(sheet)) return;
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

/** <voice-robovoice-console>: the page frame + sub-tab bar + settings cards. */
export const voiceConsoleGlass = css`
  /* The frame IS the app's glass window: same box + radius as <main>, no canvas. */
  :host([data-win]) {
    top: var(--rv-win-top) !important;
    left: var(--rv-win-left) !important;
    width: var(--rv-win-width);
    height: var(--rv-win-height);
    right: auto !important;
    bottom: auto !important;
    border-radius: var(--rv-win-radius, 0px);
    transition: none;
  }
  :host,
  :host([section="session"]) {
    background: transparent !important;
    color: var(--glass-fg, #fff);
    font-family: var(--font-ui, "Inter", system-ui, sans-serif);
  }
  :host-context(html[data-theme="light"]) { color: #17140f; }

  /* Sub-tabs: the app's frosted segmented pill (.ib-page-strip look). */
  .subtabs {
    background: rgba(0, 0, 0, 0.2) !important;
    border: 0 !important;
    box-shadow: inset 0 0 0 1px var(--glass-stroke, rgba(255, 255, 255, 0.1)), inset 0 1px 2px rgba(0, 0, 0, 0.2) !important;
  }
  .subtabs button,
  .director,
  .bound-chip {
    font: 600 12px/1 var(--font-ui, "Inter", system-ui, sans-serif) !important;
    letter-spacing: 0.04em !important;
    text-transform: none !important;
    text-shadow: none !important;
  }
  .subtabs button { color: var(--glass-fg-2, rgba(255, 255, 255, 0.78)); }
  .subtabs button:hover:not(:disabled) { color: var(--glass-fg, #fff); background: var(--glass-hover, rgba(255, 255, 255, 0.07)); }
  .subtabs button.on {
    color: var(--glass-fg, #fff);
    border-color: transparent;
    background: var(--glass-selected, rgba(255, 255, 255, 0.15));
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 2px 8px -3px rgba(0, 0, 0, 0.35);
  }
  .director,
  .bound-chip {
    color: var(--glass-fg, #fff) !important;
    border: 0 !important;
    background: var(--glass-sheen), rgba(255, 255, 255, 0.1) !important;
    box-shadow: inset 0 0 0 1px var(--glass-stroke, rgba(255, 255, 255, 0.1)), inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 6px 18px -10px rgba(0, 0, 0, 0.6) !important;
  }
  .director svg { color: var(--glass-gold); }
  .director:hover { background: var(--glass-sheen), var(--glass-selected-hover, rgba(255, 255, 255, 0.2)) !important; }
  .bound-chip .muted { color: var(--glass-fg-3, rgba(255, 255, 255, 0.66)); letter-spacing: 0.1em; }
  .bound-chip b { color: var(--glass-gold-hi); }
  .subtabs button:focus-visible, .director:focus-visible { outline: 2px solid var(--glass-gold); outline-offset: 2px; }

  /* Settings / personas tabs: thin glass cards, frosted wells. */
  .card, .stat, .phase {
    background: var(--glass-thin, rgba(255, 255, 255, 0.07)) !important;
    border: 0 !important;
    box-shadow: var(--glass-thin-shadow, inset 0 1px 0 rgba(255, 255, 255, 0.07)), inset 0 0 0 1px var(--glass-stroke, rgba(255, 255, 255, 0.1));
  }
  .card { border-radius: var(--glass-radius-lg, 20px); }
  .hero.compact {
    background: var(--glass-thick, rgba(20, 20, 23, 0.8)) !important;
    border: 0 !important;
    box-shadow: var(--glass-thick-shadow) !important;
    border-radius: var(--glass-radius-xl, 26px) !important;
  }
  input, select { background: rgba(0, 0, 0, 0.22); border-color: var(--glass-stroke, rgba(255, 255, 255, 0.1)); }
`;
