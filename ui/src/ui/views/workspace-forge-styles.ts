/**
 * Shared styles for Workspace Live / Replay (<ib-ws-forge-live>, <ib-ws-forge-replay>).
 * Built on the Workspace studio HUD tokens (--ws-glass-*, --ws-stroke*, --ws-elev-*,
 * --ws-blur, --g-primary) which inherit into the shadow roots from .ws-shell--studio.
 */
import { css } from "lit";

export const forgeBaseStyles = css`
  :host {
    --fx-gold: var(--g-primary, #f2c94c);
    --fx-fg: var(--g-fg, #ece7dc);
    --fx-dim: color-mix(in srgb, var(--fx-fg) 52%, transparent);
    --fx-faint: color-mix(in srgb, var(--fx-fg) 30%, transparent);
    --fx-stroke: var(--ws-stroke, color-mix(in srgb, var(--fx-gold) 18%, rgba(255, 255, 255, 0.08)));
    --fx-stroke-strong: var(--ws-stroke-strong, color-mix(in srgb, var(--fx-gold) 42%, transparent));
    --fx-glass-1: var(--ws-glass-1, rgba(10, 10, 10, 0.78));
    --fx-glass-2: var(--ws-glass-2, rgba(10, 10, 10, 0.88));
    --fx-glass-3: var(--ws-glass-3, rgba(10, 10, 10, 0.94));
    --fx-elev-1: var(--ws-elev-1, 0 8px 24px rgba(0, 0, 0, 0.22));
    --fx-elev-2: var(--ws-elev-2, 0 16px 44px rgba(0, 0, 0, 0.34));
    --fx-glow: var(--ws-glow, 0 0 30px color-mix(in srgb, var(--fx-gold) 18%, transparent));
    --fx-red: #ff6b7d;
    --fx-green: #5ee0a1;
    --fx-neon: #3dffc5;
    display: block;
    min-width: 0;
    min-height: 0;
    color: var(--fx-fg);
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  * { box-sizing: border-box; }
  svg { flex: none; }
  button { font: inherit; }

  .fx-panel {
    position: relative;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--fx-stroke);
    border-radius: 15px;
    background:
      linear-gradient(180deg, rgba(255, 255, 255, 0.028), transparent 38%),
      var(--fx-glass-1);
    box-shadow: var(--fx-elev-2);
    overflow: hidden;
  }
  .fx-panel::before {
    content: "";
    position: absolute;
    inset: 0 0 auto 0;
    height: 1px;
    background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--fx-gold) 55%, transparent), transparent);
    opacity: 0.55;
    pointer-events: none;
  }
  .fx-panel-head {
    min-height: 40px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 11px;
    border-bottom: 1px solid var(--fx-stroke);
    background: rgba(255, 255, 255, 0.016);
    flex-wrap: wrap;
  }
  .fx-eyebrow {
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: 0.13em;
    text-transform: uppercase;
    color: var(--fx-gold);
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .fx-eyebrow svg { width: 13px; height: 13px; }
  .fx-spacer { flex: 1; }
  .fx-muted { color: var(--fx-dim); font-size: 10.5px; }

  .fx-chip {
    height: 24px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid var(--fx-stroke);
    background: rgba(0, 0, 0, 0.22);
    font-size: 10.5px;
    font-weight: 700;
    color: color-mix(in srgb, var(--fx-fg) 80%, transparent);
    white-space: nowrap;
  }
  .fx-chip--gold { color: #1a1305; border-color: var(--fx-gold); background: linear-gradient(135deg, #f7dd8a, var(--fx-gold)); box-shadow: var(--fx-glow); }
  .fx-chip--live { color: #b9ffd9; border-color: rgba(94, 224, 161, 0.45); background: rgba(94, 224, 161, 0.08); }
  .fx-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--fx-faint); flex: none; }
  .fx-dot--live { background: var(--fx-green); box-shadow: 0 0 0 0 rgba(94, 224, 161, 0.6); animation: fx-pulse 1.6s ease-out infinite; }
  @keyframes fx-pulse {
    0% { box-shadow: 0 0 0 0 rgba(94, 224, 161, 0.55); }
    100% { box-shadow: 0 0 0 9px rgba(94, 224, 161, 0); }
  }

  .fx-seg {
    display: inline-flex;
    gap: 2px;
    padding: 2px;
    border-radius: 9px;
    border: 1px solid var(--fx-stroke);
    background: rgba(0, 0, 0, 0.22);
  }
  .fx-seg button {
    height: 26px;
    min-width: 34px;
    padding: 0 9px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--fx-dim);
    font-size: 10.5px;
    font-weight: 700;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
  }
  .fx-seg button svg { width: 13px; height: 13px; }
  .fx-seg button:hover { color: var(--fx-fg); }
  .fx-seg button.on { color: var(--fx-gold); background: color-mix(in srgb, var(--fx-gold) 15%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--fx-gold) 28%, transparent); }

  .fx-btn {
    height: 30px;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 0 12px;
    border-radius: 9px;
    border: 1px solid var(--fx-stroke);
    background: rgba(255, 255, 255, 0.03);
    color: var(--fx-fg);
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
    text-decoration: none;
    white-space: nowrap;
    transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
  }
  .fx-btn svg { width: 14px; height: 14px; }
  .fx-btn:hover { border-color: var(--fx-stroke-strong); background: color-mix(in srgb, var(--fx-gold) 8%, transparent); }
  .fx-btn--gold { color: #1a1305; border-color: var(--fx-gold); background: linear-gradient(135deg, #f8e08f, var(--fx-gold) 60%, #c9962c); box-shadow: var(--fx-glow), inset 0 1px 0 rgba(255, 255, 255, 0.45); }
  .fx-btn--gold:hover { background: linear-gradient(135deg, #ffe9a3, var(--fx-gold)); }
  .fx-btn[disabled] { opacity: 0.45; cursor: default; box-shadow: none; }
  .fx-icon-btn { width: 30px; padding: 0; justify-content: center; }

  select.fx-select {
    height: 28px;
    padding: 0 26px 0 9px;
    border-radius: 8px;
    border: 1px solid var(--fx-stroke);
    background: rgba(0, 0, 0, 0.3) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' stroke='%23d8b75b' fill='none' stroke-width='1.4'/%3E%3C/svg%3E") no-repeat right 9px center;
    color: var(--fx-fg);
    font: 600 10.5px/1 inherit;
    appearance: none;
    cursor: pointer;
  }
  select.fx-select option { background: #0d0d0d; color: #eee; }

  .fx-empty {
    margin: auto;
    max-width: 420px;
    padding: 34px 22px;
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
  }
  .fx-empty-icon {
    width: 54px;
    height: 54px;
    display: grid;
    place-items: center;
    border-radius: 18px;
    border: 1px solid var(--fx-stroke-strong);
    background: color-mix(in srgb, var(--fx-gold) 9%, transparent);
    color: var(--fx-gold);
    box-shadow: var(--fx-glow);
  }
  .fx-empty-icon svg { width: 24px; height: 24px; }
  .fx-empty strong { font-size: 15px; }
  .fx-empty span { font-size: 12px; line-height: 1.55; color: var(--fx-dim); }
  .fx-err { margin: 10px; padding: 9px 11px; border-radius: 10px; border: 1px solid rgba(255, 107, 125, 0.35); background: rgba(255, 107, 125, 0.08); color: #ffb3bd; font-size: 11px; }

  .fx-progress { height: 6px; border-radius: 999px; background: rgba(255, 255, 255, 0.06); overflow: hidden; }
  .fx-progress i { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #b8862a, var(--fx-gold), #fff1bf); box-shadow: 0 0 14px color-mix(in srgb, var(--fx-gold) 60%, transparent); transition: width 0.5s ease; }

  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation-duration: 0.001ms !important; transition-duration: 0.001ms !important; }
  }
`;
