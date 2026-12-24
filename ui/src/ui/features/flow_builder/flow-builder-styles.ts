/**
 * Shadow-DOM styles for <ib-flow-builder>. Same dark-glass + gold look as
 * <ib-workflow-builder>; every token has a hard fallback so the standalone
 * bundle looks right inside KinglyVault with no InfiniBot global CSS.
 */
import { css } from "lit";

export const flowBuilderStyles = css`
  :host {
    display: block;
    min-width: 0;
    position: relative;
    color: var(--fb-text);
    font-family: var(--glass-font, var(--font-body, Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif));
    font-size: 14px;
    line-height: 1.4;
    --fb-text: var(--text, #e4e4e7);
    --fb-strong: var(--text-strong, #ffffff);
    --fb-muted: var(--muted, #a1a1aa);
    --fb-bg: var(--g-surface-strong, #09090b);
    --fb-surface: var(--g-surface, rgba(24, 23, 20, 0.82));
    --fb-surface-2: rgba(255, 255, 255, 0.035);
    --fb-border: var(--g-border, rgba(255, 255, 255, 0.09));
    --fb-accent: var(--g-primary, #d4af37);
    --fb-accent-ink: var(--accent-foreground, #111111);
    --fb-ok: #30a46c;
    --fb-err: #e5484d;
    --fb-warn: #f5a524;
    --fb-info: #3b82f6;
    --fb-radius: var(--g-radius-sm, 12px);
    --fb-gold: linear-gradient(135deg, #f3d77a 0%, var(--fb-accent) 45%, #b8922a 100%);
    --fb-canvas-h: 560px;
  }
  :host([compact]) { --fb-canvas-h: 380px; }
  * { box-sizing: border-box; }
  button, input, select, textarea { font: inherit; color: inherit; }
  .fb-ico { width: 16px; height: 16px; flex: none; }
  .fb {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    border-radius: calc(var(--fb-radius) + 6px);
    border: 1px solid var(--fb-border);
    background:
      radial-gradient(120% 80% at 0% 0%, color-mix(in srgb, var(--fb-accent) 7%, transparent) 0%, transparent 55%),
      linear-gradient(180deg, rgba(255, 255, 255, 0.025), transparent 40%),
      var(--fb-bg);
    box-shadow: 0 20px 60px -30px rgba(0, 0, 0, 0.7);
  }

  /* ── buttons ── */
  .fb-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 38px; padding: 6px 12px; border-radius: 10px;
    border: 1px solid var(--fb-border); background: var(--fb-surface-2); color: var(--fb-text);
    font-size: 13px; font-weight: 500; cursor: pointer; white-space: nowrap;
    transition: border-color 0.15s, background 0.15s, color 0.15s;
    text-decoration: none;
  }
  .fb-btn:hover:not([disabled]) { border-color: color-mix(in srgb, var(--fb-accent) 60%, transparent); color: var(--fb-strong); }
  .fb-btn[disabled] { opacity: 0.5; cursor: not-allowed; }
  .fb-btn--primary { background: var(--fb-gold); border-color: transparent; color: var(--fb-accent-ink); font-weight: 650; box-shadow: 0 6px 20px -8px color-mix(in srgb, var(--fb-accent) 70%, transparent); }
  .fb-btn--primary:hover:not([disabled]) { color: var(--fb-accent-ink); filter: brightness(1.06); }
  .fb-btn--danger:hover:not([disabled]) { border-color: var(--fb-err); color: var(--fb-err); }
  .fb-btn--icon { width: 38px; padding: 0; }
  .fb-btn--sm { min-height: 32px; padding: 4px 10px; font-size: 12px; }
  .fb-btn--ghost { background: transparent; border-color: transparent; }
  .fb-link { color: var(--fb-accent); background: none; border: none; cursor: pointer; padding: 4px 0; font-size: 13px; }

  /* ── toolbar ── */
  .fb-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .fb-name {
    flex: 0 1 360px; min-width: 0; font-size: 16px; font-weight: 650; color: var(--fb-strong);
    background: transparent; border: 1px solid transparent; border-radius: 10px; padding: 7px 10px; min-height: 40px;
  }
  .fb-name:hover, .fb-name:focus { border-color: var(--fb-border); outline: none; background: var(--fb-surface-2); }
  .fb-name[readonly] { pointer-events: none; }
  .fb-ver { font-size: 12px; font-weight: 600; padding: 3px 8px; border-radius: 999px; color: var(--fb-accent); border: 1px solid color-mix(in srgb, var(--fb-accent) 35%, transparent); background: color-mix(in srgb, var(--fb-accent) 10%, transparent); }
  .fb-save { font-size: 12px; color: var(--fb-muted); }
  .fb-save--dirty { color: var(--fb-warn); }
  .fb-check { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; padding: 4px 9px; border-radius: 999px; border: 1px solid var(--fb-border); background: none; cursor: pointer; color: var(--fb-muted); min-height: 30px; }
  .fb-check--ok { color: var(--fb-ok); border-color: color-mix(in srgb, var(--fb-ok) 40%, transparent); }
  .fb-check--err { color: var(--fb-err); border-color: color-mix(in srgb, var(--fb-err) 45%, transparent); }
  .fb-check .fb-ico { width: 13px; height: 13px; }
  .fb-spacer { flex: 1; }
  .fb-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }

  /* ── banners ── */
  .fb-banner {
    display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 14px; border-radius: var(--fb-radius);
    border: 1px solid color-mix(in srgb, var(--fb-accent) 35%, transparent);
    background: linear-gradient(90deg, color-mix(in srgb, var(--fb-accent) 14%, transparent), color-mix(in srgb, var(--fb-accent) 4%, transparent));
  }
  .fb-banner__ico { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; color: var(--fb-accent); background: color-mix(in srgb, var(--fb-accent) 14%, transparent); flex: none; }
  .fb-banner__txt { flex: 1 1 220px; min-width: 0; }
  .fb-banner__title { font-weight: 650; color: var(--fb-strong); }
  .fb-banner__sub { font-size: 13px; color: var(--fb-muted); }

  /* ── main grid ── */
  .fb-main { display: grid; grid-template-columns: 210px minmax(0, 1fr) 300px; gap: 10px; align-items: stretch; }
  .fb--compact .fb-main { grid-template-columns: minmax(0, 1fr) 280px; }
  .fb--narrow .fb-main { grid-template-columns: minmax(0, 1fr); }
  .fb--readonly .fb-main { grid-template-columns: minmax(0, 1fr) 300px; }
  .fb--readonly.fb--narrow .fb-main { grid-template-columns: minmax(0, 1fr); }
  .fb-panel {
    border: 1px solid var(--fb-border); border-radius: var(--fb-radius); background: var(--fb-surface);
    -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
    min-width: 0;
  }

  /* palette */
  .fb-palette { height: var(--fb-canvas-h); overflow-y: auto; padding: 10px 8px; scrollbar-width: thin; }
  .fb-pal-group + .fb-pal-group { margin-top: 10px; }
  .fb-pal-lbl { font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--fb-muted); padding: 0 6px 4px; }
  .fb-pal-items { display: flex; flex-direction: column; gap: 4px; }
  .fb-chip {
    display: flex; align-items: center; gap: 9px; min-height: 44px; padding: 6px 8px; width: 100%; text-align: left;
    border-radius: 10px; border: 1px solid transparent; background: transparent; cursor: grab; touch-action: pan-y; user-select: none;
  }
  .fb-chip:hover { border-color: var(--fb-border); background: var(--fb-surface-2); }
  .fb-chip__ico { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; flex: none; color: var(--c); background: color-mix(in srgb, var(--c) 15%, transparent); border: 1px solid color-mix(in srgb, var(--c) 30%, transparent); }
  .fb-chip__txt { min-width: 0; display: flex; flex-direction: column; }
  .fb-chip__name { font-size: 13px; font-weight: 550; color: var(--fb-strong); }
  .fb-chip__blurb { font-size: 12px; color: var(--fb-muted); }
  .fb-palette .fb-chip__blurb { display: none; }

  /* canvas */
  .fb-canvas-wrap { position: relative; min-width: 0; }
  .fb-canvas {
    position: relative; overflow: hidden; height: var(--fb-canvas-h); border-radius: var(--fb-radius);
    border: 1px solid var(--fb-border); outline: none; touch-action: none; cursor: grab;
    background-color: color-mix(in srgb, var(--fb-bg) 70%, #000);
    background-image: radial-gradient(color-mix(in srgb, var(--fb-text) 13%, transparent) 1px, transparent 1px);
  }
  .fb-canvas--panning { cursor: grabbing; }
  .fb-canvas--drop { border-color: var(--fb-accent); box-shadow: inset 0 0 0 1px var(--fb-accent); }
  .fb-stage { position: absolute; left: 0; top: 0; width: 1px; height: 1px; transform-origin: 0 0; }
  .fb-links { position: absolute; left: 0; top: 0; overflow: visible; width: 1px; height: 1px; }
  .fb-edge { cursor: pointer; }
  .fb-edge-hit { fill: none; stroke: transparent; stroke-width: 16; pointer-events: stroke; }
  .fb-edge-line { fill: none; stroke: color-mix(in srgb, var(--fb-text) 38%, transparent); stroke-width: 2; pointer-events: none; }
  .fb-edge--true .fb-edge-line { stroke: color-mix(in srgb, var(--fb-ok) 75%, transparent); }
  .fb-edge--false .fb-edge-line { stroke: color-mix(in srgb, var(--fb-err) 70%, transparent); }
  .fb-edge--sel .fb-edge-line { stroke: var(--fb-accent); stroke-width: 3; }
  .fb-edge--live .fb-edge-line { stroke-dasharray: 6 6; animation: fb-dash 0.8s linear infinite; }
  .fb-edge-temp { fill: none; stroke: var(--fb-accent); stroke-width: 2; stroke-dasharray: 5 5; }
  .fb-arrow { fill: color-mix(in srgb, var(--fb-text) 50%, transparent); }

  .fb-node {
    position: absolute; display: flex; align-items: center; gap: 10px; padding: 8px 14px 8px 10px;
    border-radius: 14px; border: 1px solid color-mix(in srgb, var(--c) 30%, var(--fb-border));
    background: linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.01)), color-mix(in srgb, var(--fb-bg) 88%, var(--c));
    box-shadow: 0 8px 24px -10px rgba(0, 0, 0, 0.6), inset 3px 0 0 var(--c);
    cursor: grab; user-select: none; touch-action: none; transition: border-color 0.15s, box-shadow 0.2s, opacity 0.2s;
  }
  .fb-node:focus-visible { outline: 2px solid var(--fb-accent); outline-offset: 2px; }
  .fb-node--sel { border-color: var(--fb-accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--fb-accent) 40%, transparent), 0 10px 28px -10px rgba(0, 0, 0, 0.7), inset 3px 0 0 var(--c); }
  .fb-node--drop { border-style: dashed; border-color: var(--fb-accent); }
  .fb-node--dragging { cursor: grabbing; opacity: 0.92; z-index: 3; }
  .fb-node--off { opacity: 0.5; }
  .fb-node--running { border-color: var(--fb-info); animation: fb-pulse 1.1s ease-in-out infinite; }
  .fb-node--done { border-color: color-mix(in srgb, var(--fb-ok) 80%, transparent); }
  .fb-node--error { border-color: var(--fb-err); box-shadow: 0 0 0 2px color-mix(in srgb, var(--fb-err) 30%, transparent), inset 3px 0 0 var(--fb-err); }
  .fb-node--waiting_approval { border-color: var(--fb-warn); box-shadow: 0 0 0 2px color-mix(in srgb, var(--fb-warn) 30%, transparent), inset 3px 0 0 var(--fb-warn); }
  .fb-node--skipped { opacity: 0.6; }
  .fb-node__ico { width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; flex: none; color: var(--c); background: color-mix(in srgb, var(--c) 16%, transparent); border: 1px solid color-mix(in srgb, var(--c) 32%, transparent); }
  .fb-node__ico .fb-ico { width: 19px; height: 19px; }
  .fb-node__txt { min-width: 0; flex: 1; }
  .fb-node__title { font-size: 13.5px; font-weight: 620; color: var(--fb-strong); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .fb-node__sub { font-size: 11.5px; color: var(--fb-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .fb-node__st { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; flex: none; }
  .fb-node__st .fb-ico { width: 13px; height: 13px; }
  .fb-node__st--running { color: var(--fb-info); }
  .fb-node__st--running .fb-ico { animation: fb-spin 0.9s linear infinite; }
  .fb-node__st--done { background: var(--fb-ok); color: #fff; }
  .fb-node__st--error { background: var(--fb-err); color: #fff; }
  .fb-node__st--waiting_approval { background: var(--fb-warn); color: #111; }
  .fb-node__st--skipped { color: var(--fb-muted); border: 1px dashed var(--fb-muted); }
  .fb-node__note {
    position: absolute; left: 0; top: calc(100% + 6px); white-space: nowrap; font-size: 11.5px; font-weight: 600;
    padding: 3px 9px; border-radius: 999px; color: #111; background: var(--fb-warn); pointer-events: none;
  }
  .fb-risk {
    position: absolute; left: 12px; top: -11px; display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 8px;
    border-radius: 999px; font-size: 11px; font-weight: 600; color: var(--fb-warn); white-space: nowrap;
    background: color-mix(in srgb, var(--fb-bg) 80%, var(--fb-warn)); border: 1px solid color-mix(in srgb, var(--fb-warn) 50%, transparent);
  }
  .fb-risk .fb-ico { width: 12px; height: 12px; }
  .fb-issue {
    position: absolute; right: -8px; top: -8px; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 999px;
    display: grid; place-items: center; font-size: 11px; font-weight: 700; color: #fff; background: var(--fb-err);
    border: 2px solid var(--fb-bg);
  }
  .fb-issue--warn { background: var(--fb-warn); color: #111; }
  .fb-port {
    position: absolute; width: 16px; height: 16px; margin: -8px 0 0 -8px; border-radius: 50%;
    background: var(--fb-bg); border: 2px solid color-mix(in srgb, var(--c) 80%, #fff 0%);
  }
  .fb-port--in { left: 0; top: 50%; pointer-events: none; }
  .fb-port--out { left: 100%; cursor: crosshair; touch-action: none; background: var(--c); border-color: var(--fb-bg); box-shadow: 0 0 0 2px color-mix(in srgb, var(--c) 50%, transparent); }
  .fb-port--out::before { content: ""; position: absolute; inset: -12px; border-radius: 50%; }
  .fb-port--true { background: var(--fb-ok); box-shadow: 0 0 0 2px color-mix(in srgb, var(--fb-ok) 45%, transparent); }
  .fb-port--false { background: var(--fb-err); box-shadow: 0 0 0 2px color-mix(in srgb, var(--fb-err) 45%, transparent); }
  .fb-port__lbl { position: absolute; left: 16px; top: -9px; font-size: 10.5px; font-weight: 700; color: var(--fb-text); padding: 1px 5px; border-radius: 6px; background: color-mix(in srgb, var(--fb-bg) 85%, transparent); pointer-events: none; }
  .fb-empty-hint { position: absolute; inset: 0; display: grid; place-items: center; text-align: center; color: var(--fb-muted); font-size: 14px; padding: 24px; pointer-events: none; }

  .fb-zoom { position: absolute; right: 10px; bottom: 10px; display: flex; gap: 4px; padding: 4px; border-radius: 12px; border: 1px solid var(--fb-border); background: color-mix(in srgb, var(--fb-bg) 82%, transparent); -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px); }
  .fb-zoom .fb-btn { min-height: 36px; width: 36px; padding: 0; border-color: transparent; background: transparent; }
  .fb-zoom__pct { font-size: 12px; color: var(--fb-muted); align-self: center; min-width: 40px; text-align: center; }
  .fb-fab { position: absolute; left: 10px; bottom: 10px; min-height: 44px; padding: 0 16px; border-radius: 999px; }
  .fb-edgebar { position: absolute; left: 50%; top: 10px; transform: translateX(-50%); display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 12px; border-radius: 999px; border: 1px solid var(--fb-border); background: color-mix(in srgb, var(--fb-bg) 90%, transparent); font-size: 13px; white-space: nowrap; }

  /* inspector */
  .fb-insp { height: var(--fb-canvas-h); overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 12px; scrollbar-width: thin; }
  .fb-insp__head { display: flex; gap: 10px; align-items: flex-start; }
  .fb-insp__title { font-weight: 650; font-size: 15px; color: var(--fb-strong); }
  .fb-insp__blurb { font-size: 13px; color: var(--fb-muted); }
  .fb-note { font-size: 12.5px; padding: 9px 11px; border-radius: 10px; border: 1px solid var(--fb-border); background: var(--fb-surface-2); color: var(--fb-muted); }
  .fb-note--warn { color: var(--fb-warn); border-color: color-mix(in srgb, var(--fb-warn) 40%, transparent); background: color-mix(in srgb, var(--fb-warn) 8%, transparent); display: flex; gap: 8px; align-items: flex-start; }
  .fb-note--err { color: var(--fb-err); border-color: color-mix(in srgb, var(--fb-err) 40%, transparent); background: color-mix(in srgb, var(--fb-err) 8%, transparent); }
  .fb-note--ok { color: var(--fb-ok); border-color: color-mix(in srgb, var(--fb-ok) 40%, transparent); }
  .fb-field { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; color: var(--fb-muted); }
  .fb-field__lbl { font-weight: 550; color: var(--fb-text); }
  .fb-field__help { font-size: 12px; color: var(--fb-muted); }
  .fb-field__err { font-size: 12px; color: var(--fb-err); }
  .fb-input, .fb-field input:not([type="checkbox"]), .fb-field select, .fb-field textarea {
    width: 100%; min-height: 40px; padding: 8px 10px; border-radius: 9px; font-size: 14px; color: var(--fb-text);
    background: rgba(0, 0, 0, 0.35); border: 1px solid var(--fb-border); outline: none;
  }
  .fb-field input:focus, .fb-field select:focus, .fb-field textarea:focus, .fb-input:focus { border-color: color-mix(in srgb, var(--fb-accent) 65%, transparent); }
  .fb-field textarea { resize: vertical; min-height: 72px; }
  .fb-mono, .fb-field textarea.fb-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
  .fb-field--bad input, .fb-field--bad textarea { border-color: var(--fb-err); }
  .fb-toggle { display: flex; align-items: center; gap: 10px; min-height: 40px; cursor: pointer; color: var(--fb-text); font-size: 13px; }
  .fb-toggle input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .fb-switch { position: relative; width: 40px; height: 24px; border-radius: 999px; background: rgba(255, 255, 255, 0.12); flex: none; transition: background 0.15s; }
  .fb-switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: transform 0.15s; }
  .fb-toggle input:checked + .fb-switch { background: var(--fb-accent); }
  .fb-toggle input:checked + .fb-switch::after { transform: translateX(16px); }
  .fb-toggle input:focus-visible + .fb-switch { outline: 2px solid var(--fb-accent); outline-offset: 2px; }
  .fb-toggle input:disabled + .fb-switch { opacity: 0.45; }
  .fb-issues { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
  .fb-issues li { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; }
  .fb-issues button { all: unset; cursor: pointer; display: flex; gap: 8px; align-items: flex-start; }
  .fb-issues .fb-ico { width: 14px; height: 14px; margin-top: 2px; }
  .fb-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; margin-top: 6px; background: var(--fb-err); }
  .fb-dot--warning { background: var(--fb-warn); }
  .fb-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .fb-tip { font-size: 13px; color: var(--fb-muted); display: flex; flex-direction: column; gap: 8px; }
  .fb-tip b { color: var(--fb-text); font-weight: 600; }

  /* tabs */
  .fb-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--fb-border); overflow-x: auto; scrollbar-width: none; }
  .fb-tab { min-height: 44px; padding: 0 14px; border: none; background: none; color: var(--fb-muted); cursor: pointer; font-size: 14px; font-weight: 550; border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; display: inline-flex; gap: 6px; align-items: center; }
  .fb-tab--on { color: var(--fb-strong); border-bottom-color: var(--fb-accent); }
  .fb-tab__n { font-size: 11px; padding: 1px 7px; border-radius: 999px; background: var(--fb-surface-2); border: 1px solid var(--fb-border); }
  .fb-tabpanel { padding: 12px 2px 2px; display: flex; flex-direction: column; gap: 10px; }
  .fb-card { padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .fb-card__head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .fb-card__title { font-weight: 620; color: var(--fb-strong); }
  .fb-card__sub { font-size: 12px; color: var(--fb-muted); }
  .fb-meta { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; }
  .fb-meta div { font-size: 12px; color: var(--fb-muted); }
  .fb-meta b { display: block; font-size: 13px; color: var(--fb-text); font-weight: 550; }
  .fb-code { position: relative; }
  .fb-code pre, .fb-codeline { margin: 0; padding: 10px 12px; border-radius: 10px; background: rgba(0, 0, 0, 0.45); border: 1px solid var(--fb-border); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; color: var(--fb-text); overflow-x: auto; white-space: pre; }
  .fb-codeline { display: flex; align-items: center; gap: 8px; white-space: nowrap; padding: 4px 4px 4px 12px; }
  .fb-codeline span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .fb-code .fb-btn { position: absolute; right: 6px; top: 6px; }
  .fb-chipst { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 650; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--fb-border); white-space: nowrap; }
  .fb-chipst::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .fb-chipst--ok { color: var(--fb-ok); border-color: color-mix(in srgb, var(--fb-ok) 40%, transparent); }
  .fb-chipst--err { color: var(--fb-err); border-color: color-mix(in srgb, var(--fb-err) 40%, transparent); }
  .fb-chipst--warn { color: var(--fb-warn); border-color: color-mix(in srgb, var(--fb-warn) 40%, transparent); }
  .fb-chipst--busy { color: var(--fb-info); border-color: color-mix(in srgb, var(--fb-info) 40%, transparent); }
  .fb-chipst--idle { color: var(--fb-muted); }
  .fb-chipst--preview { color: var(--fb-accent); border-color: color-mix(in srgb, var(--fb-accent) 40%, transparent); }
  .fb-chipst--preview::before { display: none; }
  .fb-list { display: flex; flex-direction: column; gap: 6px; }
  .fb-runrow { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: center; width: 100%; text-align: left; min-height: 48px; padding: 8px 12px; border-radius: 10px; border: 1px solid var(--fb-border); background: var(--fb-surface-2); cursor: pointer; }
  .fb-runrow:hover, .fb-runrow--open { border-color: color-mix(in srgb, var(--fb-accent) 45%, transparent); }
  .fb-runrow__main { min-width: 0; display: flex; flex-direction: column; }
  .fb-runrow__t { font-size: 13px; color: var(--fb-text); }
  .fb-runrow__s { font-size: 12px; color: var(--fb-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .fb-runrow__err { color: var(--fb-err); }
  .fb-rundetail { padding: 10px 12px 12px; margin-top: -2px; border: 1px solid var(--fb-border); border-top: none; border-radius: 0 0 10px 10px; display: flex; flex-direction: column; gap: 10px; }
  .fb-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .fb-table th { text-align: left; font-weight: 550; color: var(--fb-muted); padding: 6px 8px; border-bottom: 1px solid var(--fb-border); }
  .fb-table td { padding: 7px 8px; border-bottom: 1px solid color-mix(in srgb, var(--fb-border) 60%, transparent); vertical-align: top; }
  .fb-table .fb-mono { word-break: break-all; color: var(--fb-muted); }
  .fb-scroll-x { overflow-x: auto; }
  .fb-filerow { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; padding: 8px 12px; border-radius: 10px; border: 1px solid var(--fb-border); background: var(--fb-surface-2); }
  .fb-filerow--sel { border-color: var(--fb-accent); }
  .fb-filerow__main { flex: 1 1 180px; min-width: 0; }
  .fb-filerow__name { font-size: 13.5px; color: var(--fb-strong); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fb-filerow__s { font-size: 12px; color: var(--fb-muted); }
  .fb-empty { padding: 18px; text-align: center; color: var(--fb-muted); font-size: 13px; border: 1px dashed var(--fb-border); border-radius: 10px; }
  .fb-hidden-input { display: none; }

  /* sheets (phone + compact) */
  .fb-scrim { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.5); z-index: 40; animation: fb-fade 0.15s ease both; }
  .fb-sheet {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 41; max-height: 78vh; overflow-y: auto;
    padding: 8px 14px calc(16px + env(safe-area-inset-bottom, 0px)); border-radius: 20px 20px 0 0;
    border: 1px solid var(--fb-border); border-bottom: none; background: color-mix(in srgb, var(--fb-bg) 94%, #1a1814);
    box-shadow: 0 -20px 50px -20px rgba(0, 0, 0, 0.8); animation: fb-up 0.2s ease both;
  }
  .fb-sheet__grip { width: 40px; height: 4px; border-radius: 4px; background: rgba(255, 255, 255, 0.2); margin: 4px auto 8px; }
  .fb-sheet__head { display: flex; align-items: center; gap: 8px; position: sticky; top: -8px; padding: 4px 0 8px; background: inherit; z-index: 1; }
  .fb-sheet__title { flex: 1; font-weight: 650; font-size: 16px; color: var(--fb-strong); }
  .fb-sheet .fb-pal-items { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 6px; }
  .fb-sheet .fb-chip { border-color: var(--fb-border); background: var(--fb-surface-2); align-items: flex-start; cursor: pointer; }
  .fb-sheet .fb-chip__blurb { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .fb-clamp { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; font-size: 12px; color: var(--fb-muted); }
  .fb-sheet .fb-insp { height: auto; padding: 0; overflow: visible; }
  .fb-ghost { position: fixed; z-index: 50; pointer-events: none; transform: translate(-50%, -50%); padding: 8px 12px; border-radius: 10px; border: 1px solid var(--fb-accent); background: var(--fb-bg); font-size: 13px; }

  .fb-notice { position: fixed; left: 50%; bottom: calc(18px + env(safe-area-inset-bottom, 0px)); transform: translateX(-50%); z-index: 45; max-width: calc(100% - 24px); padding: 9px 16px; border-radius: 999px; font-size: 13px; background: color-mix(in srgb, var(--fb-bg) 92%, #222); border: 1px solid var(--fb-border); box-shadow: 0 10px 30px -10px rgba(0, 0, 0, 0.8); text-align: center; }
  .fb-notice--err { border-color: var(--fb-err); color: #ffb4b6; }
  .fb-notice--ok { border-color: color-mix(in srgb, var(--fb-ok) 60%, transparent); }
  .fb-loading { padding: 40px; text-align: center; color: var(--fb-muted); }
  .fb-spin { animation: fb-spin 0.9s linear infinite; }

  @keyframes fb-spin { to { transform: rotate(360deg); } }
  @keyframes fb-dash { to { stroke-dashoffset: -12; } }
  @keyframes fb-pulse { 0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--fb-info) 55%, transparent), inset 3px 0 0 var(--fb-info); } 50% { box-shadow: 0 0 0 7px color-mix(in srgb, var(--fb-info) 0%, transparent), inset 3px 0 0 var(--fb-info); } }
  @keyframes fb-up { from { transform: translateY(30px); opacity: 0; } }
  @keyframes fb-fade { from { opacity: 0; } }
  @media (prefers-reduced-motion: reduce) {
    .fb-node--running, .fb-edge--live .fb-edge-line, .fb-spin, .fb-node__st--running .fb-ico { animation: none; }
  }

  /* phone */
  .fb--narrow { padding: 10px; gap: 8px; border-radius: 14px; }
  .fb--narrow .fb-canvas { height: min(52vh, 440px); min-height: 300px; }
  .fb--narrow .fb-name { flex-basis: 100%; }
  .fb--narrow .fb-actions { width: 100%; }
  .fb--narrow .fb-actions .fb-btn--grow { flex: 1 1 0; }
  .fb--narrow .fb-lbl-wide { display: none; }
  .fb--narrow .fb-zoom__pct { display: none; }
  .fb--narrow .fb-banner { padding: 10px 12px; gap: 8px; }
  .fb--narrow .fb-banner__ico { display: none; }
  .fb--narrow .fb-banner__title { font-size: 14px; }
  .fb--narrow .fb-banner__sub { font-size: 12.5px; }
  .fb--narrow .fb-banner .fb-btn { width: 100%; }
  .fb--narrow .fb-table th:nth-child(3), .fb--narrow .fb-table td:nth-child(3) { white-space: nowrap; }
`;
