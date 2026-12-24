import { html } from "lit";

/**
 * Black/gold glass for <channel-setup-sheet> (light DOM, so every rule is
 * scoped under .chs / .chs-backdrop). Full-screen sheet at phone widths.
 */
export const channelSetupStyles = html`<style>
  .chs, .chs-backdrop {
    --chs-gold: var(--glass-gold, var(--g-primary, #d4af37));
    --chs-gold-soft: color-mix(in srgb, var(--chs-gold) 14%, transparent);
    --chs-stroke: color-mix(in srgb, var(--chs-gold) 22%, var(--border, #2a2a2a));
    --chs-stroke-strong: color-mix(in srgb, var(--chs-gold) 46%, var(--border-strong, #3a3a3a));
    --chs-panel: color-mix(in srgb, var(--panel, #0d0d0f) 92%, transparent);
    --chs-panel-2: color-mix(in srgb, var(--panel, #0d0d0f) 70%, #000 30%);
  }
  .chs-backdrop {
    position: fixed; inset: 0; z-index: var(--z-modal, 1200);
    background: color-mix(in srgb, #000 62%, transparent);
    backdrop-filter: blur(6px);
    animation: chs-fade 160ms ease-out;
  }
  .chs {
    position: fixed; z-index: calc(var(--z-modal, 1200) + 1);
    top: 50%; left: 50%; transform: translate(-50%, -50%);
    width: min(760px, calc(100vw - 32px)); max-height: min(88vh, 920px);
    display: flex; flex-direction: column; overflow: hidden;
    border-radius: 20px; border: 1px solid var(--chs-stroke-strong);
    background:
      radial-gradient(120% 60% at 0% 0%, color-mix(in srgb, var(--chs-gold) 9%, transparent), transparent 60%),
      linear-gradient(180deg, var(--chs-panel), var(--chs-panel-2));
    backdrop-filter: blur(24px) saturate(140%);
    box-shadow: 0 30px 80px rgba(0,0,0,.55), 0 0 0 1px color-mix(in srgb, var(--chs-gold) 8%, transparent) inset;
    color: var(--text, #f4f1ea);
    animation: chs-rise 200ms cubic-bezier(.2,.8,.2,1);
  }
  .chs--inline { position: static; transform: none; width: 100%; max-height: none; animation: none; box-shadow: none; }
  @keyframes chs-fade { from { opacity: 0; } }
  @keyframes chs-rise { from { opacity: 0; transform: translate(-50%, -46%); } }
  .chs-head { display: flex; align-items: center; gap: 14px; padding: 18px 20px 12px; border-bottom: 1px solid var(--chs-stroke); }
  .chs-logo { flex: none; display: grid; place-items: center; }
  .chs-head__text { flex: 1; min-width: 0; }
  .chs-head h2 { margin: 0; font-size: 18px; font-weight: 650; letter-spacing: -.01em; }
  .chs-head p { margin: 2px 0 0; font-size: 13px; color: var(--muted, #a29d92); }
  .chs-pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600;
    border: 1px solid var(--chs-stroke); background: color-mix(in srgb, var(--panel, #111) 60%, transparent); white-space: nowrap; }
  .chs-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted, #888); }
  .chs-pill--connected { color: var(--ok, #4ade80); border-color: color-mix(in srgb, var(--ok, #4ade80) 40%, transparent); }
  .chs-pill--connected .chs-dot { background: var(--ok, #4ade80); box-shadow: 0 0 8px var(--ok, #4ade80); }
  .chs-pill--error { color: var(--danger, #f87171); border-color: color-mix(in srgb, var(--danger, #f87171) 40%, transparent); }
  .chs-pill--error .chs-dot { background: var(--danger, #f87171); }
  .chs-pill--pending .chs-dot, .chs-pill--unconfigured .chs-dot { background: var(--chs-gold); }
  .chs-pill--pending { color: var(--chs-gold); }
  .chs-icon-btn { flex: none; display: grid; place-items: center; width: 34px; height: 34px; border-radius: 10px; border: 1px solid var(--chs-stroke);
    background: transparent; color: var(--text, #eee); cursor: pointer; }
  .chs-icon-btn:hover { border-color: var(--chs-stroke-strong); color: var(--chs-gold); }
  .chs-enable { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 20px; border-bottom: 1px solid var(--chs-stroke); }
  .chs-muted { color: var(--muted, #a29d92); font-size: 12.5px; }
  .chs-err-inline { color: var(--danger, #f87171); }
  .chs-switch { display: inline-flex; align-items: center; gap: 10px; cursor: pointer; font-size: 13.5px; font-weight: 550; }
  .chs-switch input { position: absolute; opacity: 0; width: 1px; height: 1px; }
  .chs-switch__track { width: 38px; height: 22px; border-radius: 999px; background: color-mix(in srgb, var(--panel, #222) 60%, #000); border: 1px solid var(--chs-stroke);
    position: relative; transition: background 160ms; flex: none; }
  .chs-switch__thumb { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--muted, #999); transition: transform 160ms, background 160ms; }
  .chs-switch input:checked + .chs-switch__track { background: var(--chs-gold-soft); border-color: var(--chs-stroke-strong); }
  .chs-switch input:checked + .chs-switch__track .chs-switch__thumb { transform: translateX(16px); background: var(--chs-gold); }
  .chs-switch input:focus-visible + .chs-switch__track { outline: 2px solid var(--chs-gold); outline-offset: 2px; }
  .chs-tabs { display: flex; gap: 6px; padding: 10px 20px 0; }
  .chs-tab { padding: 8px 14px; border-radius: 10px 10px 0 0; border: 1px solid transparent; border-bottom: none; background: transparent;
    color: var(--muted, #a29d92); font-weight: 600; font-size: 13px; cursor: pointer; }
  .chs-tab.is-active { color: var(--chs-gold); border-color: var(--chs-stroke); background: color-mix(in srgb, var(--chs-gold) 6%, transparent); }
  .chs-scroll { flex: 1; overflow: auto; padding: 16px 20px; border-top: 1px solid var(--chs-stroke); overscroll-behavior: contain; }
  .chs--inline .chs-scroll { overflow: visible; }
  .chs-steps { list-style: none; margin: 0 0 16px; padding: 0; display: grid; gap: 10px; }
  .chs-steps li { display: flex; gap: 12px; align-items: flex-start; }
  .chs-step__n { flex: none; width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700;
    color: #0b0b0c; background: linear-gradient(135deg, var(--chs-gold), color-mix(in srgb, var(--chs-gold) 70%, #fff)); }
  .chs-step__t { font-weight: 620; font-size: 13.5px; }
  .chs-step__b { font-size: 13px; line-height: 1.5; margin-top: 2px; color: color-mix(in srgb, var(--text, #eee) 72%, transparent); }
  .chs-link { display: inline-flex; align-items: center; gap: 5px; margin-top: 4px; font-size: 12.5px; font-weight: 600; color: var(--chs-gold); text-decoration: none; }
  .chs-link svg { width: 13px; height: 13px; }
  .chs-link:hover { text-decoration: underline; }
  .chs-links { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 14px; }
  .chs-section-title { display: flex; align-items: center; gap: 8px; font-size: 11.5px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase;
    color: var(--chs-gold); margin: 6px 0 10px; }
  .chs-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 14px; }
  .chs-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .chs-field--toggle { justify-content: center; }
  .chs-label { font-size: 12.5px; font-weight: 600; color: color-mix(in srgb, var(--text, #eee) 88%, transparent); }
  .chs-req { color: var(--chs-gold); margin-left: 3px; }
  .chs-help { font-size: 12px; color: var(--muted, #a29d92); line-height: 1.45; }
  .chs-warn { font-size: 12px; color: var(--chs-gold); }
  .chs-saved { display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--ok, #4ade80); }
  .chs-saved svg { width: 12px; height: 12px; }
  .chs-input { width: 100%; box-sizing: border-box; min-height: 40px; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--chs-stroke);
    background: color-mix(in srgb, #000 45%, var(--panel, #111)); color: var(--text, #eee); font: inherit; font-size: 13.5px; }
  .chs-input:focus { outline: none; border-color: var(--chs-stroke-strong); box-shadow: 0 0 0 3px var(--chs-gold-soft); }
  .chs-input--mono { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12.5px; }
  .chs-input--area { resize: vertical; min-height: 64px; }
  .chs-input.is-masked { -webkit-text-security: disc; }
  .chs-secret { display: flex; gap: 6px; align-items: flex-start; }
  .chs-secret .chs-input { flex: 1; }
  .chs-card { border: 1px solid var(--chs-stroke); border-radius: 14px; padding: 14px; margin: 0 0 16px;
    background: linear-gradient(180deg, color-mix(in srgb, var(--chs-gold) 5%, transparent), transparent); }
  .chs-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 14px; }
  .chs-perms { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0; }
  .chs-chip { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 999px; border: 1px solid var(--chs-stroke);
    font-size: 12px; cursor: pointer; color: var(--muted, #aaa); }
  .chs-chip input { accent-color: var(--chs-gold); margin: 0; }
  .chs-chip.is-on { color: var(--text, #eee); border-color: var(--chs-stroke-strong); background: var(--chs-gold-soft); }
  .chs-invite-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .chs-invite-url { flex: 1 1 260px; min-width: 0; padding: 9px 10px; border-radius: 10px; border: 1px dashed var(--chs-stroke);
    font-size: 11.5px; overflow-wrap: anywhere; color: color-mix(in srgb, var(--text, #eee) 80%, transparent); user-select: all; }
  .chs-callout { display: flex; gap: 10px; align-items: flex-start; margin: 0 20px 10px; padding: 10px 12px; border-radius: 12px;
    border: 1px solid var(--chs-stroke); font-size: 13px; line-height: 1.45; background: color-mix(in srgb, var(--panel, #111) 50%, transparent); }
  .chs-scroll .chs-callout { margin: 10px 0; }
  .chs-callout > svg { flex: none; width: 18px; height: 18px; margin-top: 1px; color: var(--chs-gold); }
  .chs-callout--ok { border-color: color-mix(in srgb, var(--ok, #4ade80) 40%, transparent); }
  .chs-callout--ok > svg { color: var(--ok, #4ade80); }
  .chs-callout--error { border-color: color-mix(in srgb, var(--danger, #f87171) 45%, transparent); background: color-mix(in srgb, var(--danger, #f87171) 7%, transparent); }
  .chs-callout--error > svg { color: var(--danger, #f87171); }
  .chs-callout--warn { border-color: var(--chs-stroke-strong); background: var(--chs-gold-soft); }
  .chs-head + .chs-callout, .chs-enable + .chs-callout { margin-top: 10px; }
  .chs-intents { font-size: 12px; margin-top: 4px; color: var(--muted, #aaa); }
  .chs-issues { margin: 6px 0 0; padding-left: 16px; font-size: 12px; }
  .chs-missing { margin-top: 10px; }
  .chs-foot { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 12px 20px 16px; border-top: 1px solid var(--chs-stroke);
    background: color-mix(in srgb, #000 30%, transparent); }
  .chs-foot__left, .chs-foot__right { display: flex; gap: 8px; flex-wrap: wrap; }
  .chs-btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 40px; padding: 0 14px; border-radius: 11px;
    border: 1px solid var(--chs-stroke); background: color-mix(in srgb, var(--panel, #111) 70%, transparent); color: var(--text, #eee);
    font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; text-decoration: none; white-space: nowrap; }
  .chs-btn svg { width: 15px; height: 15px; }
  .chs-btn:hover:not([disabled]) { border-color: var(--chs-stroke-strong); color: var(--chs-gold); }
  .chs-btn[disabled] { opacity: .45; cursor: not-allowed; }
  .chs-btn--ghost { background: transparent; }
  .chs .chs-btn--gold, .chs-btn--gold { color: #0b0b0c; border-color: transparent;
    background: linear-gradient(135deg, var(--chs-gold), color-mix(in srgb, var(--chs-gold) 72%, #fff)); box-shadow: 0 6px 18px color-mix(in srgb, var(--chs-gold) 25%, transparent); }
  .chs .chs-btn--gold:hover:not([disabled]) { color: #000; filter: brightness(1.06); }
  .chs-skeleton { display: grid; gap: 10px; padding: 20px; }
  .chs-skeleton span { height: 14px; border-radius: 6px; background: linear-gradient(90deg, var(--chs-gold-soft), transparent); animation: chs-pulse 1.2s infinite alternate; }
  @keyframes chs-pulse { to { opacity: .4; } }
  .chs-allform { --cfg-gap: 10px; }
  .chs code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; }
  @media (max-width: 640px) {
    .chs { top: 0; left: 0; transform: none; width: 100vw; max-height: none; height: 100dvh; border-radius: 0; border-left: none; border-right: none;
      padding-bottom: env(safe-area-inset-bottom); animation: chs-up 200ms cubic-bezier(.2,.8,.2,1); }
    @keyframes chs-up { from { opacity: 0; transform: translateY(24px); } }
    .chs-head { padding: calc(14px + env(safe-area-inset-top)) 14px 10px; }
    .chs-head p { display: none; }
    .chs-enable, .chs-tabs { padding-left: 14px; padding-right: 14px; }
    .chs-scroll { padding: 14px; }
    .chs-callout { margin-left: 14px; margin-right: 14px; }
    .chs-fields, .chs-grid2 { grid-template-columns: 1fr; }
    .chs-foot { padding: 10px 14px 12px; }
    .chs-foot__left, .chs-foot__right { width: 100%; }
    .chs-foot__right .chs-btn, .chs-foot__left .chs-btn { flex: 1; }
    .chs-input { font-size: 16px; }
    /* Inline (Community Hub wizard): stay in the host column, not full-screen. */
    .chs.chs--inline { width: 100%; height: auto; border-radius: 14px; border-left: 1px solid var(--chs-stroke-strong);
      border-right: 1px solid var(--chs-stroke-strong); padding-bottom: 0; animation: none; }
    .chs--inline .chs-head { padding-top: 14px; }
  }
  @media (prefers-reduced-motion: reduce) { .chs, .chs-backdrop { animation: none; } }
</style>`;
