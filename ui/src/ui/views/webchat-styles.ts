/**
 * The Chat page's styles (<webchat-view>), shared so other surfaces draw chat
 * turns exactly like the Chat page: the Voice page transcript
 * (views/voice-robovoice/voice-chat-transcript.ts) adopts the same sheet.
 * Moved verbatim out of views/webchat.ts.
 */
import { css, unsafeCSS } from "lit";
import { navStatusCss } from "../chat/nav-status-ui";
import { TOOL_STACK_CSS } from "../chat/tool-stack";
import { memberIdentityCss } from "../features/group_chat/member-identity";

export const webchatStyles = css`
    ${navStatusCss}
    ${memberIdentityCss}
    .wc-item > .nsa { margin-right: 14px; }
    .wc-av { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; display: inline-grid; place-items: center; font-size: 11px; font-weight: 700; color: #fff; background: hsl(var(--h, 210) 50% 40%); user-select: none; box-sizing: border-box; overflow: hidden; }
    .wc-av--group { background: color-mix(in srgb, var(--accent, #d4af37) 14%, var(--bg-elevated, #16181d)); color: var(--accent, #d4af37); border: 1px solid color-mix(in srgb, var(--accent, #d4af37) 35%, transparent); }
    .wc-av--group svg { width: 15px; height: 15px; }
    .wc-av--collage { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; background: var(--bg, #0d0e11); padding: 0; }
    .wc-av--collage > * { width: 100% !important; height: 100% !important; border-radius: 0 !important; font-size: 7px !important; }
    .wc-av--collage:has(> :nth-child(2):last-child) > * { grid-row: span 2; }
    .wc-av-mini { width: 100%; height: 100%; border-radius: 50%; display: inline-grid; place-items: center; font-size: 7px; font-weight: 700; color: #fff; background: hsl(var(--h, 210) 50% 40%); object-fit: cover; overflow: hidden; }
    .wc-item-status { display: inline-flex; min-width: 0; max-width: 100%; }
    .wc-item--unread .wc-item-title { font-weight: 650; color: var(--text-strong, var(--text)); }
    :host {
      display: block;
      height: 100%;
      min-height: 0;
      color: var(--text);
      font-family: var(--font-body, inherit);
      --wc-surface: var(--g-surface, var(--card));
      --wc-surface-strong: var(--g-surface-strong, var(--bg-elevated));
      --wc-hover: var(--g-surface-hover, var(--bg-hover));
      --wc-border: var(--g-border, var(--border));
      --wc-border-strong: var(--g-border-strong, var(--border-strong));
      --wc-accent: var(--g-primary, var(--accent));
      --wc-accent-soft: var(--g-primary-muted, var(--accent-subtle));
      --wc-radius: var(--g-radius, 14px);
      --wc-radius-sm: var(--g-radius-sm, 10px);
    }
    *, *::before, *::after { box-sizing: border-box; }
    button { font: inherit; color: inherit; }
    svg { width: 16px; height: 16px; flex: none; }

    .wc {
      /* Chats sidebar width follows the main app nav: narrower while the main
         nav is expanded (two stacked sidebars), roomier when it's collapsed. */
      --wc-side-w: calc(290px / var(--wc-zoom, 1));
      --wc-rail-w: calc(60px / var(--wc-zoom, 1));
      --wc-ease: var(--ease-out, cubic-bezier(0.22, 1, 0.36, 1));
      --wc-side-solid: var(--bg-elevated, var(--bg));
      --wc-side-bg: var(--wc-side-solid);
      --wc-row-hover: color-mix(in srgb, var(--text) 6%, transparent);
      position: relative;
      display: grid;
      grid-template-columns: var(--wc-side-w) minmax(0, 1fr);
      height: 100%;
      min-height: 0;
      overflow: hidden;
      transition: grid-template-columns 0.28s var(--wc-ease);
    }
    .wc--nav-expanded { --wc-side-w: calc(244px / var(--wc-zoom, 1)); }
    .wc--mid { --wc-side-w: calc(264px / var(--wc-zoom, 1)); }
    .wc--rail { grid-template-columns: var(--wc-rail-w) minmax(0, 1fr); }
    .wc--mobile { grid-template-columns: minmax(0, 1fr); }

    /* ── sidebar ── */
    .wc-side {
      position: relative;
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
      background: var(--wc-side-bg);
      border-right: 1px solid var(--wc-border);
      backdrop-filter: var(--g-blur, none);
      -webkit-backdrop-filter: var(--g-blur, none);
    }
    /* Fixed-width inner column so the width animation clips instead of reflowing. */
    .wc-side-inner {
      display: flex;
      flex-direction: column;
      width: var(--wc-side-w);
      min-width: 100%;
      max-width: 100%;
      height: 100%;
      min-height: 0;
      animation: wc-fade-in 0.24s var(--wc-ease) both;
    }
    .wc--mobile .wc-side {
      position: absolute;
      inset: 0 auto 0 0;
      width: min(304px, 86vw);
      z-index: 30;
      background: var(--wc-side-solid);
      border-right-color: var(--wc-border-strong);
      box-shadow: 0 24px 64px color-mix(in srgb, #000 45%, transparent);
      transform: translateX(0);
      transition: transform 0.28s var(--wc-ease), box-shadow 0.28s var(--wc-ease);
    }
    .wc--mobile .wc-side-inner { width: 100%; }
    .wc--mobile.wc--collapsed .wc-side { transform: translateX(-104%); box-shadow: none; }
    .wc-backdrop {
      position: absolute;
      inset: 0;
      z-index: 20;
      background: color-mix(in srgb, var(--bg) 55%, transparent);
      backdrop-filter: blur(2px);
      -webkit-backdrop-filter: blur(2px);
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.24s var(--wc-ease);
    }
    .wc-backdrop--on { opacity: 1; pointer-events: auto; }

    /* rail */
    .wc-side--rail {
      align-items: center;
      gap: 6px;
      padding: 12px 0;
    }
    .wc-rail-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 38px;
      height: 38px;
      border-radius: var(--wc-radius-sm);
      border: 1px solid transparent;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
      animation: wc-fade-in 0.24s var(--wc-ease) both;
      transition: background 0.15s, color 0.15s, border-color 0.15s;
    }
    .wc-rail-btn svg { width: 18px; height: 18px; }
    .wc-rail-btn:hover { background: var(--wc-hover); color: var(--text-strong, var(--text)); }
    .wc-rail-btn--new {
      margin: 4px 0;
      color: var(--wc-accent);
      background: var(--wc-accent-soft);
      border-color: color-mix(in srgb, var(--wc-accent) 35%, transparent);
    }
    .wc-rail-btn--new:hover {
      color: var(--wc-accent);
      background: var(--wc-accent-soft);
      border-color: var(--wc-accent);
    }
    .wc-rail-btn:focus-visible, .wc-new:focus-visible, .wc-item:focus-visible, .wc-list-empty-btn:focus-visible {
      outline: 2px solid color-mix(in srgb, var(--wc-accent) 70%, transparent);
      outline-offset: 1px;
    }

    /* sticky header: title + new chat + search */
    .wc-side-top {
      flex: none;
      padding: 12px 12px 10px;
      border-bottom: 1px solid transparent;
      transition: border-color 0.2s, box-shadow 0.2s;
    }
    .wc-side-top--scrolled {
      border-bottom-color: color-mix(in srgb, var(--wc-border) 80%, transparent);
      box-shadow: 0 6px 14px -12px color-mix(in srgb, #000 60%, transparent);
    }
    .wc-side-head {
      display: flex;
      align-items: center;
      gap: 8px;
      min-height: 34px;
      margin-bottom: 10px;
      padding-left: 4px;
    }
    .wc-side-head-spacer { flex: 1; }
    .wc-brand {
      font-family: var(--font-display, inherit);
      font-weight: 600;
      font-size: 15px;
      letter-spacing: 0.01em;
      color: var(--text-strong, var(--text));
    }
    .wc-brand-count {
      min-width: 20px;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      text-align: center;
      color: var(--wc-accent);
      background: var(--wc-accent-soft);
    }
    .wc-new-row {
      display: flex;
      gap: 6px;
    }
    .wc-new-row .wc-new {
      flex: 1 1 auto;
      min-width: 0;
    }
    .wc-new-row .wc-new--group {
      flex: 0 0 auto;
      width: auto;
    }
    .wc-item-group {
      display: inline-flex;
      vertical-align: -2px;
      margin-right: 6px;
      color: var(--wc-accent);
    }
    .wc-item-group svg {
      width: 14px;
      height: 14px;
    }
    .wc-group {
      flex: 1;
      min-height: 0;
    }
    .wc-new {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      margin-bottom: 8px;
      padding: 9px 12px;
      border-radius: var(--wc-radius-sm);
      border: 1px solid color-mix(in srgb, var(--wc-accent) 40%, transparent);
      background: linear-gradient(
        180deg,
        color-mix(in srgb, var(--wc-accent) 16%, transparent),
        color-mix(in srgb, var(--wc-accent) 7%, transparent)
      );
      color: var(--text-strong, var(--text));
      cursor: pointer;
      font-size: 13px;
      font-weight: 600;
      text-align: left;
      transition: border-color 0.15s, background 0.15s, transform 0.15s var(--wc-ease), box-shadow 0.15s;
    }
    .wc-new:hover {
      border-color: var(--wc-accent);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--wc-accent) 12%, transparent);
    }
    .wc-new:active { transform: translateY(1px); }
    .wc-new-ico {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      border-radius: 7px;
      background: var(--wc-accent);
      color: var(--accent-foreground, #000);
    }
    .wc-new-ico svg { width: 14px; height: 14px; }
    .wc-search {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 0 10px;
      border-radius: var(--wc-radius-sm);
      border: 1px solid var(--wc-border);
      background: color-mix(in srgb, var(--bg) 40%, transparent);
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    .wc-search:focus-within {
      border-color: color-mix(in srgb, var(--wc-accent) 60%, transparent);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--wc-accent) 12%, transparent);
    }
    .wc-search-ico { display: inline-flex; color: var(--muted); }
    .wc-search-ico svg { width: 14px; height: 14px; }
    .wc-search input {
      flex: 1;
      min-width: 0;
      padding: 8px 0;
      border: 0;
      outline: 0;
      background: transparent;
      color: var(--text);
      font: inherit;
      font-size: 13px;
    }
    .wc-search input::placeholder { color: var(--muted); }

    /* list */
    .wc-list {
      flex: 1;
      min-height: 0;
      overflow-x: hidden;
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 0 8px 16px;
      scrollbar-width: thin;
      scrollbar-color: transparent transparent;
      transition: scrollbar-color 0.2s;
    }
    .wc-list:hover { scrollbar-color: color-mix(in srgb, var(--muted) 40%, transparent) transparent; }
    .wc-list::-webkit-scrollbar { width: 8px; }
    .wc-list::-webkit-scrollbar-track { background: transparent; }
    .wc-list::-webkit-scrollbar-thumb {
      border-radius: 999px;
      border: 2px solid transparent;
      background-clip: padding-box;
      background-color: transparent;
    }
    .wc-list:hover::-webkit-scrollbar-thumb { background-color: color-mix(in srgb, var(--muted) 40%, transparent); }
    .wc-group { padding-bottom: 6px; }
    .wc-group-label {
      position: sticky;
      top: 0;
      z-index: 2;
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 0 -8px 2px;
      padding: 12px 18px 6px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--muted-strong, var(--muted));
      background: linear-gradient(
        180deg,
        var(--wc-side-solid) 70%,
        color-mix(in srgb, var(--wc-side-solid) 0%, transparent)
      );
    }
    .wc-group-count {
      margin-left: auto;
      font-weight: 500;
      letter-spacing: 0;
      color: var(--muted);
      opacity: 0.7;
    }
    .wc-group-ico { display: inline-flex; color: var(--wc-accent); }
    .wc-group-ico svg { width: 12px; height: 12px; }
    .wc-group--pinned .wc-group-label { color: var(--wc-accent); }

    .wc-item {
      position: relative;
      display: flex;
      align-items: center;
      min-height: 48px;
      margin: 1px 0;
      padding: 7px 10px 7px 14px;
      border-radius: var(--wc-radius-sm);
      border: 1px solid transparent;
      cursor: pointer;
      color: var(--text);
      outline: none;
      animation: wc-row-in 0.28s var(--wc-ease) both;
      transition: background 0.15s, border-color 0.15s, color 0.15s;
    }
    .wc-item::before {
      content: "";
      position: absolute;
      left: 4px;
      top: 50%;
      width: 3px;
      height: 0;
      border-radius: 3px;
      background: var(--wc-accent);
      box-shadow: 0 0 10px color-mix(in srgb, var(--wc-accent) 60%, transparent);
      transform: translateY(-50%);
      transition: height 0.22s var(--wc-ease);
    }
    .wc-item:hover { background: var(--wc-row-hover); }
    .wc-item--active {
      background: linear-gradient(
        90deg,
        color-mix(in srgb, var(--wc-accent) 16%, transparent),
        color-mix(in srgb, var(--wc-accent) 5%, transparent)
      );
      border-color: color-mix(in srgb, var(--wc-accent) 26%, transparent);
      color: var(--text-strong, var(--text));
    }
    .wc-item--active::before { height: 22px; }
    .wc-item--active:hover {
      background: linear-gradient(
        90deg,
        color-mix(in srgb, var(--wc-accent) 20%, transparent),
        color-mix(in srgb, var(--wc-accent) 8%, transparent)
      );
    }
    .wc-item-main {
      display: flex;
      flex-direction: column;
      gap: 2px;
      flex: 1;
      min-width: 0;
    }
    .wc-item-title {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      font-size: 13px;
      font-weight: 500;
      line-height: 1.35;
    }
    .wc-item--active .wc-item-title { font-weight: 600; }
    .wc-item-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      font-size: 11px;
      line-height: 1.3;
      color: var(--muted);
    }
    .wc-item-time { white-space: nowrap; font-variant-numeric: tabular-nums; }
    .wc-brain-resume { display: grid; gap: 8px; margin: 10px 0 4px; padding: 14px 16px; border-radius: 16px; border: 1px solid color-mix(in srgb, var(--accent, #d4af37) 45%, transparent); background: color-mix(in srgb, var(--accent, #d4af37) 7%, transparent); font-size: 14px; }
    .wc-brain-resume__msg { color: var(--glass-fg-3, var(--muted)); font-size: 13.5px; overflow-wrap: anywhere; }
    .wc-brain-resume__row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .wc-brain-resume__btn { appearance: none; font: inherit; font-weight: 600; font-size: 13.5px; min-height: 40px; padding: 0 18px; border-radius: 10px; cursor: pointer; border: 1px solid var(--accent, #d4af37); color: var(--bg, #0b0a08); background: var(--accent, #d4af37); }
    .wc-brain-resume__link { appearance: none; background: none; border: 0; font: inherit; font-size: 13px; color: var(--glass-fg-3, var(--muted)); text-decoration: underline; cursor: pointer; min-height: 36px; }
    @media (max-width: 520px) { .wc-brain-resume__btn { flex: 1 1 100%; } }
    .wc-item-working { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; color: var(--accent, #d4af37); font-weight: 500; }
    .wc-item-agent + .wc-item-working::before { content: "·"; margin-right: 1px; opacity: 0.6; color: var(--glass-fg-4, inherit); }
    .wc-working-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: wc-working-pulse 1.2s ease-in-out infinite; }
    @keyframes wc-working-pulse { 0%, 100% { opacity: 0.35; transform: scale(0.85); } 50% { opacity: 1; transform: scale(1); } }
    @media (prefers-reduced-motion: reduce) { .wc-working-dot { animation: none; } }
    .wc-item-agent {
      min-width: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      padding: 0 6px;
      border-radius: 999px;
      border: 1px solid var(--wc-border);
      background: color-mix(in srgb, var(--bg) 30%, transparent);
    }
    .wc-item-agent + .wc-item-time::before { content: "·"; margin-right: 6px; opacity: 0.6; }
    .wc-item--active .wc-item-meta { color: var(--muted-strong, var(--muted)); }
    /* Actions float over the row's right edge; the text fades under them via
       a mask, so revealing them never shifts layout. */
    .wc-item-actions {
      position: absolute;
      right: 6px;
      top: 50%;
      display: inline-flex;
      align-items: center;
      gap: 1px;
      opacity: 0;
      pointer-events: none;
      transform: translate(4px, -50%);
      transition: opacity 0.15s, transform 0.18s var(--wc-ease);
    }
    .wc-item:hover .wc-item-actions,
    .wc-item:focus-visible .wc-item-actions,
    .wc-item:has(.wc-mini:focus-visible) .wc-item-actions,
    .wc--mobile .wc-item--active .wc-item-actions {
      opacity: 1;
      pointer-events: auto;
      transform: translate(0, -50%);
    }
    .wc-item:hover .wc-item-main,
    .wc-item:focus-visible .wc-item-main,
    .wc-item:has(.wc-mini:focus-visible) .wc-item-main,
    .wc--mobile .wc-item--active .wc-item-main {
      -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 96px), transparent calc(100% - 68px));
      mask-image: linear-gradient(90deg, #000 calc(100% - 96px), transparent calc(100% - 68px));
    }
    .wc-item-actions .wc-mini { width: 24px; height: 24px; border-radius: 7px; }
    .wc-item-actions .wc-mini svg { width: 13px; height: 13px; }
    .wc-rename {
      flex: 1;
      min-width: 0;
      padding: 6px 8px;
      border-radius: 8px;
      border: 1px solid var(--wc-accent);
      background: var(--input, transparent);
      color: var(--text);
      font: inherit;
      font-size: 13px;
      outline: none;
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--wc-accent) 14%, transparent);
    }

    /* empty / loading */
    .wc-list-empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      margin: 28px 8px;
      padding: 20px 12px;
      text-align: center;
      border-radius: var(--wc-radius);
      border: 1px dashed var(--wc-border);
      color: var(--muted);
      font-size: 12px;
      animation: wc-fade-in 0.3s var(--wc-ease) both;
    }
    .wc-list-empty-ico {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      margin-bottom: 4px;
      border-radius: 50%;
      color: var(--wc-accent);
      background: var(--wc-accent-soft);
    }
    .wc-list-empty-title { font-size: 13px; font-weight: 600; color: var(--text-strong, var(--text)); }
    .wc-list-empty-sub { max-width: 100%; overflow-wrap: anywhere; }
    .wc-list-empty-btn {
      margin-top: 6px;
      padding: 5px 12px;
      border-radius: 999px;
      border: 1px solid color-mix(in srgb, var(--wc-accent) 45%, transparent);
      background: transparent;
      color: var(--wc-accent);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.15s;
    }
    .wc-list-empty-btn:hover { background: var(--wc-accent-soft); }
    .wc-list-skel { padding: 12px 6px; }
    .wc-list-skel-row { display: flex; flex-direction: column; gap: 6px; padding: 10px 8px; }
    .wc-list-skel-row i {
      display: block;
      height: 9px;
      width: 80%;
      border-radius: 6px;
      background: linear-gradient(90deg, var(--wc-hover), color-mix(in srgb, var(--wc-hover) 40%, transparent), var(--wc-hover));
      background-size: 200% 100%;
      animation: wc-shimmer 1.3s linear infinite;
    }
    .wc-list-skel-row i + i { width: 40%; height: 7px; }

    @keyframes wc-fade-in { from { opacity: 0; } to { opacity: 1; } }
    @keyframes wc-row-in {
      from { opacity: 0; transform: translateY(3px); }
      to { opacity: 1; transform: none; }
    }
    @keyframes wc-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
    @media (prefers-reduced-motion: reduce) {
      .wc, .wc-side, .wc-backdrop, .wc-item, .wc-item::before, .wc-item-actions, .wc-new, .wc-side-top {
        transition: none !important;
      }
      .wc-side-inner, .wc-rail-btn, .wc-item, .wc-list-empty, .wc-list-skel-row i { animation: none !important; }
    }

    /* ── buttons ── */
    .wc-icon-btn, .wc-mini {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 0;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
      border-radius: 8px;
    }
    .wc-icon-btn { width: 34px; height: 34px; }
    .wc-icon-btn svg { width: 18px; height: 18px; }
    .wc-mini { width: 26px; height: 26px; }
    .wc-mini svg { width: 14px; height: 14px; }
    .wc-icon-btn:hover, .wc-mini:hover { background: var(--wc-hover); color: var(--text-strong, var(--text)); }
    .wc-mini--on { color: var(--wc-accent); }
    .wc-mini--danger:hover { color: var(--danger); background: var(--danger-subtle); }
    .wc-mini:disabled { opacity: 0.35; cursor: default; }
    .wc-btn {
      padding: 6px 14px;
      border-radius: 999px;
      border: 1px solid var(--wc-border-strong);
      background: transparent;
      cursor: pointer;
      font-size: 13px;
    }
    .wc-btn--primary { background: var(--wc-accent); border-color: var(--wc-accent); color: var(--accent-foreground); }

    /* ── main ── */
    .wc-main {
      position: relative;
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
    }
    .wc-top {
      display: flex;
      align-items: center;
      gap: 6px;
      min-height: 52px;
      padding: 8px 14px;
      border-bottom: 1px solid color-mix(in srgb, var(--wc-border) 60%, transparent);
    }
    .wc-top-title {
      flex: 1;
      min-width: 0;
      text-align: center;
      font-size: 13px;
      color: var(--muted);
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      padding-right: 8px;
    }
    .wc-offline {
      font-size: 11px;
      color: var(--warn);
      border: 1px solid currentColor;
      border-radius: 999px;
      padding: 1px 8px;
    }
    .wc-agent { position: relative; }
    .wc-agent-btn {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px;
      border: 0;
      border-radius: var(--wc-radius-sm);
      background: transparent;
      cursor: pointer;
      font-size: 15px;
      font-weight: 600;
      color: var(--text-strong, var(--text));
    }
    .wc-agent-btn:hover { background: var(--wc-hover); }
    .wc-agent-name { max-width: 200px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .wc-chev { display: inline-flex; color: var(--muted); }
    .wc-chev svg { width: 14px; height: 14px; }
    .wc-agent-menu {
      position: absolute;
      top: calc(100% + 6px);
      left: 0;
      z-index: 40;
      width: min(320px, 84vw);
      padding: 6px;
      border-radius: var(--wc-radius);
      border: 1px solid var(--wc-border-strong);
      background: var(--popover, var(--bg-elevated));
      box-shadow: var(--g-shadow, 0 12px 40px rgba(0, 0, 0, 0.4));
    }
    .wc-agent-filter {
      width: 100%;
      padding: 8px 10px;
      margin-bottom: 4px;
      border-radius: var(--wc-radius-sm);
      border: 1px solid var(--wc-border);
      background: var(--input, transparent);
      color: var(--text);
      font: inherit;
      font-size: 13px;
      outline: none;
    }
    .wc-agent-list { max-height: 320px; overflow-y: auto; }
    .wc-agent-opt {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 8px 10px;
      border: 0;
      border-radius: var(--wc-radius-sm);
      background: transparent;
      cursor: pointer;
      text-align: left;
      font-size: 13px;
    }
    .wc-agent-opt:hover { background: var(--wc-hover); }
    .wc-agent-opt--on { background: var(--wc-accent-soft); }
    .wc-agent-opt-name { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    .wc-agent-opt-id { font-size: 11px; color: var(--muted); font-family: var(--mono); }
    .wc-agent-check { display: inline-flex; color: var(--wc-accent); }
    .wc-agent-emoji { width: 20px; text-align: center; }
    .wc-agent-none { padding: 12px 10px; color: var(--muted); font-size: 12px; }

    /* ── thread ── */
    .wc-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      scroll-behavior: auto;
      /* The transcript is the only thing that scrolls: no chaining into the
         page / pull-to-refresh / rubber-banding the whole app on phones. */
      overscroll-behavior-y: contain;
      -webkit-overflow-scrolling: touch;
      touch-action: pan-y;
    }
    .wc-jump {
      position: absolute;
      left: 50%;
      top: -46px;
      transform: translateX(-50%);
      z-index: 3;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 36px;
      padding: 0 14px 0 11px;
      border-radius: 999px;
      border: 1px solid var(--glass-stroke-strong, var(--wc-border));
      background: var(--glass-4, var(--bg-elevated, #151515));
      color: var(--glass-fg, var(--text));
      font: 600 12.5px/1 var(--glass-font, inherit);
      box-shadow: var(--glass-elev-3, 0 8px 24px rgba(0, 0, 0, 0.35));
      cursor: pointer;
      animation: wc-jump-in 0.16s ease-out;
    }
    .wc-jump--live { border-color: color-mix(in srgb, var(--glass-gold, #f5b301) 55%, transparent); }
    .wc-jump--live::after {
      content: "";
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--glass-gold, #f5b301);
      margin-left: 2px;
    }
    @keyframes wc-jump-in { from { opacity: 0; transform: translate(-50%, 6px); } }
    @media (prefers-reduced-motion: reduce) { .wc-jump { animation: none; } }
    /* Without CSS scroll anchoring (iOS Safari) a turn sizing itself as it
       enters the viewport would shove the text you're reading: render all of
       the (already windowed) turns there instead. Mask on a scroller forces a
       repaint per scrolled frame on phones, so the fade is desktop-only. */
    @supports not (overflow-anchor: auto) {
      .wc-col > .wc-user, .wc-col > .wc-asst { content-visibility: visible !important; }
    }
    .wc-col { width: 100%; max-width: 768px; margin: 0 auto; padding: 0 20px; }
    .wc-scroll .wc-col { padding-top: 24px; padding-bottom: 24px; display: flex; flex-direction: column; gap: 22px; }
    .wc-user { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
    .wc-bubble {
      max-width: min(85%, 620px);
      padding: 10px 16px;
      border-radius: 20px;
      background: var(--wc-surface-strong);
      border: 1px solid var(--wc-border);
      color: var(--text-strong, var(--text));
      white-space: pre-wrap;
      word-wrap: break-word;
      line-height: 1.55;
    }
    .wc-user-imgs { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
    .wc-img-wrap { position: relative; display: inline-flex; }
    .wc-img-ocr { position: absolute; right: 6px; bottom: 6px; display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--wg-gold, #d9b45a) 45%, transparent); background: rgba(10, 11, 15, 0.72); color: var(--wg-gold, #d9b45a); font-size: 11px; font-weight: 600; cursor: pointer; }
    .wc-img-ocr svg { width: 12px; height: 12px; }
    .wc-img-ocr:focus-visible { outline: 2px solid var(--wg-gold, #d9b45a); outline-offset: 2px; }
    .wc-user-imgs img { max-width: 220px; max-height: 220px; border-radius: 12px; border: 1px solid var(--wc-border); object-fit: cover; }
    .wc-actions { display: flex; gap: 2px; opacity: 0; transition: opacity 0.15s; }
    .wc-user:hover .wc-actions, .wc-asst:hover .wc-actions, .wc-actions:focus-within { opacity: 1; }
    .wc--mobile .wc-actions { opacity: 1; }
    .wc-user--edit { align-items: stretch; }
    .wc-edit {
      width: 100%;
      min-height: 90px;
      padding: 12px 14px;
      border-radius: var(--wc-radius);
      border: 1px solid var(--wc-accent);
      background: var(--wc-surface-strong);
      color: var(--text);
      font: inherit;
      line-height: 1.5;
      resize: vertical;
      outline: none;
    }
    .wc-edit-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 6px; }

    .wc-asst { display: flex; flex-direction: column; gap: 6px; }
    /* Long chats: the browser skips layout/paint for turns far off screen. */
    .wc-col > .wc-user, .wc-col > .wc-asst { content-visibility: auto; contain-intrinsic-size: auto 160px; }
    .wc-older { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 36px; font-size: 12px; color: var(--wc-muted, rgba(255,255,255,.55)); }
    .wc-older-btn { background: none; border: 1px solid var(--wc-border); color: inherit; border-radius: 999px; padding: 4px 12px; font: inherit; cursor: pointer; }
    .wc-older-spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: wc-rt-spin 0.8s linear infinite; }
    .wc-tool-more { margin-top: 6px; background: none; border: 1px solid var(--wc-border); color: inherit; border-radius: 8px; padding: 3px 10px; font-size: 12px; cursor: pointer; }
    .wc-asst-head { display: flex; align-items: center; gap: 8px; }
    .wc-avatar {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      border-radius: 50%;
      border: 1px solid var(--wc-border-strong);
      background: var(--wc-accent-soft);
      color: var(--wc-accent);
      font-size: 14px;
    }
    /* Brand-logo avatars (img): fill the round frame, never distort. */
    .wc-avatar.chat-logo-avatar,
    .wc-empty-avatar.chat-logo-avatar {
      display: block;
      flex-shrink: 0;
      box-sizing: border-box;
      object-fit: contain;
      object-position: center;
      user-select: none;
    }
    .chat-logo-avatar--mark { object-view-box: inset(18% 21% 23% 20.5%); }
    .wc-asst-name { font-weight: 600; font-size: 13px; color: var(--text-strong, var(--text)); }
    .wc-asst-model { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11px; color: var(--muted); font-family: var(--mono); }
    .wc-asst-body { padding-left: 36px; min-width: 0; }
    .wc-asst .wc-actions { padding-left: 32px; }

    .wc-md { line-height: 1.65; overflow-wrap: anywhere; }
    .wc-md > :first-child { margin-top: 0; }
    .wc-md > :last-child { margin-bottom: 0; }
    .wc-md p { margin: 0 0 0.8em; }
    .wc-md h1, .wc-md h2, .wc-md h3, .wc-md h4 { color: var(--text-strong, var(--text)); margin: 1.1em 0 0.5em; line-height: 1.3; }
    .wc-md h1 { font-size: 1.35em; } .wc-md h2 { font-size: 1.2em; } .wc-md h3 { font-size: 1.07em; }
    .wc-md a { color: var(--wc-accent); }
    .wc-md ul, .wc-md ol { padding-left: 1.4em; margin: 0 0 0.8em; }
    .wc-md li { margin: 0.2em 0; }
    .wc-md blockquote { margin: 0 0 0.8em; padding: 2px 14px; border-left: 3px solid var(--wc-accent); color: var(--muted); }
    .wc-md code { font-family: var(--mono); font-size: 0.88em; padding: 1px 5px; border-radius: 5px; background: var(--wc-surface-strong); }
    .wc-md table { border-collapse: collapse; display: block; overflow-x: auto; margin: 0 0 0.8em; }
    .wc-md th, .wc-md td { border: 1px solid var(--wc-border); padding: 6px 10px; }
    .wc-md th { background: var(--wc-surface); }
    .wc-md img { max-width: 100%; border-radius: 10px; }
    .wc-md hr { border: 0; border-top: 1px solid var(--wc-border); }
    .md-copyable--block {
      position: relative;
      display: block;
      margin: 0 0 0.9em;
      border-radius: var(--wc-radius-sm);
      border: 1px solid var(--wc-border);
      background: var(--bg-accent, var(--bg));
      overflow: hidden;
    }
    .md-copyable--block pre { margin: 0; padding: 36px 14px 14px; overflow-x: auto; font-family: var(--mono); font-size: 12.5px; line-height: 1.55; }
    .md-copyable--block pre code { padding: 0; background: transparent; font-size: inherit; }
    .md-copyable--inline { display: inline-flex; align-items: center; gap: 4px; }
    .md-copy-button {
      position: absolute;
      top: 6px;
      right: 6px;
      padding: 3px 10px;
      border-radius: 6px;
      border: 1px solid var(--wc-border);
      background: var(--wc-surface-strong);
      color: var(--muted);
      font-size: 11px;
      cursor: pointer;
    }
    .md-copy-button:hover, .md-copy-button:focus-visible, .md-copy-button[data-copied="1"] { color: var(--wc-accent); border-color: var(--wc-accent); outline: none; }
    /* Inline snippets: the Copy chip floats above the code on hover/focus — no ghost label or gap in the sentence. */
    .md-copyable--inline { position: relative; }
    .md-copy-button--inline { position: absolute; bottom: calc(100% + 2px); right: 0; z-index: 2; padding: 1px 6px; font-size: 10px; opacity: 0; pointer-events: none; transition: opacity .14s ease; }
    .md-copyable--inline:hover .md-copy-button--inline, .md-copy-button--inline:focus-visible, .md-copy-button--inline[data-copied="1"] { opacity: 1; pointer-events: auto; }

    .wc-tool {
      margin: 0 0 0.8em;
      border-radius: var(--wc-radius-sm);
      border: 1px solid var(--wc-border);
      background: var(--wc-surface);
      font-size: 12.5px;
    }
    .wc-tool summary {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 10px;
      cursor: pointer;
      list-style: none;
      color: var(--muted);
    }
    .wc-tool summary::-webkit-details-marker { display: none; }
    .wc-tool-ico { display: inline-flex; color: var(--wc-accent); }
    .wc-tool-ico svg { width: 14px; height: 14px; }
    .wc-tool--pending .wc-tool-ico svg { animation: wc-spin 1s linear infinite; }
    .wc-tool-name { font-family: var(--mono); color: var(--text); }
    .wc-tool-state { flex: 1; font-size: 11px; }
    .wc-tool[open] .wc-chev { transform: rotate(90deg); }
    .wc-tool-sec { padding: 0 10px 10px; }
    .wc-tool-lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin-bottom: 4px; }
    .wc-tool pre {
      margin: 0;
      max-height: 280px;
      overflow: auto;
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--bg-accent, var(--bg));
      font-family: var(--mono);
      font-size: 11.5px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .wc-typing { display: inline-flex; gap: 5px; padding: 8px 0; }
    .wc-compacting {
      margin: 4px 0 6px; font-size: 12.5px; letter-spacing: .01em;
      color: color-mix(in srgb, var(--wc-accent) 70%, var(--text-muted, #9a9a9a));
      opacity: .85; animation: wc-compacting-pulse 1.6s ease-in-out infinite;
    }
    @keyframes wc-compacting-pulse { 0%, 100% { opacity: .55; } 50% { opacity: .95; } }
    @media (prefers-reduced-motion: reduce) { .wc-compacting { animation: none; } }
    .wc-rt {
      display: flex; align-items: center; gap: 11px; margin: 4px 0 6px; padding: 10px 14px;
      max-width: 520px; border-radius: 12px;
      border: 1px solid color-mix(in srgb, var(--wc-accent) 34%, transparent);
      background: color-mix(in srgb, var(--wc-accent) 8%, transparent);
    }
    .wc-rt--fail { border-color: rgba(255, 122, 122, 0.4); background: rgba(255, 122, 122, 0.08); }
    .wc-rt--ready { border-color: rgba(111, 208, 160, 0.4); background: rgba(111, 208, 160, 0.07); }
    .wc-rt-ico { display: inline-flex; width: 18px; height: 18px; flex: none; color: var(--wc-accent); }
    .wc-rt--fail .wc-rt-ico { color: #ff7a7a; }
    .wc-rt--ready .wc-rt-ico { color: #6fd0a0; }
    .wc-rt-ico svg { width: 100%; height: 100%; }
    .wc-rt-spin { animation: wc-rt-spin 0.9s linear infinite; }
    @keyframes wc-rt-spin { to { transform: rotate(360deg); } }
    .wc-rt-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 7px; }
    .wc-rt-msg { font-size: 13.5px; font-weight: 550; line-height: 1.35; }
    .wc-rt-bar { display: block; height: 3px; border-radius: 99px; background: rgba(127, 127, 127, 0.18); overflow: hidden; }
    .wc-rt-bar span { display: block; height: 100%; border-radius: inherit; background: var(--wc-accent); transition: width 1s linear; }
    .wc-rt-time { font-size: 11.5px; opacity: 0.6; font-variant-numeric: tabular-nums; }
    .wc-thinking { display: flex; align-items: center; gap: 10px; color: var(--muted); font-size: 12.5px; }
    .wc-thinking-label b { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text); }
    .wc-tool-state { font-variant-numeric: tabular-nums; }
    .wc-md--timeout {
      padding: 10px 14px;
      border-radius: var(--wc-radius-sm);
      border: 1px solid var(--warn-muted, rgba(234, 179, 8, 0.45));
      background: var(--warn-subtle, rgba(234, 179, 8, 0.08));
    }
    .wc-timeout-actions { display: flex; align-items: center; gap: 10px; margin-top: 10px; flex-wrap: wrap; }
    .wc-continue { display: inline-flex; align-items: center; gap: 6px; }
    .wc-continue svg { width: 14px; height: 14px; }
    .wc-timeout-hint { font-size: 11.5px; color: var(--muted); }
    .wc-typing i { width: 7px; height: 7px; border-radius: 50%; background: var(--wc-accent); animation: wc-bounce 1.2s infinite ease-in-out; }
    .wc-typing i:nth-child(2) { animation-delay: 0.15s; }
    .wc-typing i:nth-child(3) { animation-delay: 0.3s; }
    .wc-caret { display: inline-block; width: 8px; height: 16px; margin-left: 2px; background: var(--wc-accent); vertical-align: text-bottom; animation: wc-blink 1s steps(2) infinite; }
    .wc-error {
      padding: 10px 14px;
      border-radius: var(--wc-radius-sm);
      border: 1px solid var(--danger-muted, var(--danger));
      background: var(--danger-subtle);
      color: var(--danger);
      font-size: 13px;
    }
    .wc-skel { display: flex; flex-direction: column; gap: 14px; }
    .wc-skel div { height: 16px; border-radius: 8px; background: var(--wc-surface-strong); animation: wc-pulse 1.4s infinite; }
    .wc-skel div:nth-child(1) { width: 40%; align-self: flex-end; }
    .wc-skel div:nth-child(2) { width: 90%; }
    .wc-skel div:nth-child(3) { width: 70%; }

    /* ── composer ── */
    /* Bottom padding clears the app-wide floating <cmo-chat> launcher
       (fixed, bottom-centre) so it never sits on top of the composer. */
    .wc-dock { padding: 8px 0 100px; }
    .wc-composer {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 10px 10px 8px 14px;
      border-radius: 24px;
      border: 1px solid var(--wc-border-strong);
      background: var(--wc-surface-strong);
      box-shadow: var(--g-shadow-sm, none);
      backdrop-filter: var(--g-blur, none);
      -webkit-backdrop-filter: var(--g-blur, none);
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    .wc-composer:focus-within { border-color: var(--wc-accent); box-shadow: var(--g-glow-primary, var(--focus-glow, none)); }
    .wc-input {
      width: 100%;
      min-height: 26px;
      max-height: 240px;
      padding: 4px 2px;
      border: 0;
      outline: 0;
      resize: none;
      background: transparent;
      color: var(--text-strong, var(--text));
      font: inherit;
      font-size: 15px;
      line-height: 1.5;
    }
    .wc-input::placeholder { color: var(--muted); }
    .wc-composer-row { display: flex; align-items: center; gap: 6px; }
    /* Phones: the tool chips wrap to a second line instead of pushing Send off-screen. */
    .wc--mobile .wc-composer-row { flex-wrap: wrap; row-gap: 6px; }
    .wc--mobile .wc-composer-row > .wc-send:not(.wc-send--stop) { margin-left: auto; }
    /* Phones: the composer sits right above the tab bar. The 100 px above is
       for the desktop <cmo-chat> launcher, which phones never show; the shell
       already reserves the tab bar + safe area (styles/mobile-shell.css), so
       nothing else is added here (safe area counted exactly once). */
    .wc--mobile .wc-dock { padding-bottom: 8px; }
    /* Phones: textarea grows to ~5 lines, then scrolls. */
    .wc--mobile .wc-input { max-height: calc(5 * 1.5em + 8px); overflow-y: auto; }
    /* z-index: its "…" menu / speech popover paint over the overlay pills. */
    .wc--mobile .wc-composer { padding: 8px 8px 6px 12px; z-index: 4; }
    .wc--mobile .wc-composer-row { gap: 4px; }
    .wc-more-btn--open { color: var(--glass-gold, var(--accent)); }
    .wc-more-pop {
      position: absolute;
      right: 8px;
      bottom: calc(100% + 8px);
      z-index: 20;
      min-width: 210px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 6px;
      border-radius: 16px;
      border: 1px solid var(--glass-stroke-strong, var(--wc-border-strong));
      background: var(--glass-solid, var(--popover, var(--bg-elevated)));
      box-shadow: var(--glass-elev-3, 0 12px 32px rgba(0, 0, 0, 0.45));
    }
    .wc-more-item {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 44px;
      padding: 0 12px;
      border: 0;
      border-radius: 10px;
      background: transparent;
      color: var(--glass-fg, var(--text));
      font: inherit;
      font-size: 14px;
      text-align: left;
      cursor: pointer;
    }
    .wc-more-item:hover, .wc-more-item:focus-visible { background: var(--glass-hover, rgba(255, 255, 255, 0.06)); }
    .wc-more-item--toggle { cursor: default; padding: 0 6px; }
    .wc-more-item svg { width: 16px; height: 16px; }
    /* ── Agent | CLI mode (chat-mode-switcher) ── */
    .wc-composer { position: relative; }
    .wc-mode-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 28px;
      max-width: 260px;
      padding: 0 10px;
      border-radius: 999px;
      border: 1px solid var(--wc-border);
      background: color-mix(in srgb, var(--text) 4%, transparent);
      color: var(--muted-strong, var(--muted));
      font: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .wc-mode-chip svg { width: 14px; height: 14px; flex-shrink: 0; }
    .wc-mode-chip:hover { color: var(--text); border-color: var(--wc-border-strong); }
    .wc-mode-chip--cli {
      color: var(--text);
      border-color: color-mix(in srgb, var(--wc-accent) 55%, transparent);
      background: color-mix(in srgb, var(--wc-accent) 14%, transparent);
    }
    .wc-mode-chip-lbl { overflow: hidden; text-overflow: ellipsis; }
    .wc-mode-chip-sub {
      overflow: hidden;
      text-overflow: ellipsis;
      font-family: var(--mono);
      font-weight: 500;
      font-size: 11px;
      color: var(--muted);
    }
    .wc-route-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 1px 7px;
      border-radius: 999px;
      border: 1px solid var(--wc-border);
      font-size: 10.5px;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: var(--muted);
      white-space: nowrap;
    }
    .wc-route-badge svg { width: 11px; height: 11px; }
    .wc-route-badge--cli {
      color: var(--text);
      border-color: color-mix(in srgb, var(--wc-accent) 45%, transparent);
      background: color-mix(in srgb, var(--wc-accent) 10%, transparent);
    }
    .wc-user-route { display: flex; justify-content: flex-end; margin-top: 4px; }
    .wc-voice-badge {
      color: var(--wc-accent, #fbbf24);
      border-color: color-mix(in srgb, var(--wc-accent, #fbbf24) 40%, transparent);
      background: color-mix(in srgb, var(--wc-accent, #fbbf24) 8%, transparent);
    }
    .wc-voice-tools { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .wc-voice-tool {
      display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px;
      border: 1px solid var(--wc-border); font-size: 11px; color: var(--muted);
      font-family: var(--mono, ui-monospace, monospace);
    }
    .wc-voice-tool svg { width: 11px; height: 11px; }
    .wc-avatar.wc-avatar--cli {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: color-mix(in srgb, var(--text) 6%, transparent);
    }
    .wc-divider {
      display: flex;
      align-items: center;
      gap: 12px;
      margin: 6px 0;
      color: var(--muted);
      font-size: 11.5px;
      font-weight: 600;
    }
    .wc-divider::before, .wc-divider::after {
      content: "";
      flex: 1;
      height: 1px;
      background: linear-gradient(90deg, transparent, var(--wc-border-strong), transparent);
    }
    .wc-divider-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px;
      border-radius: 999px;
      border: 1px solid var(--wc-border);
      background: var(--wc-surface);
    }
    .wc-divider-chip svg { width: 13px; height: 13px; }
    ${unsafeCSS(TOOL_STACK_CSS)}
    .wc-hint { flex: 1; font-size: 11px; color: var(--muted-strong, var(--muted)); }
    .wc-send {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 34px;
      height: 34px;
      border-radius: 50%;
      border: 0;
      cursor: pointer;
      background: var(--wc-accent);
      color: var(--accent-foreground);
      transition: opacity 0.15s, transform 0.1s;
    }
    .wc-send:disabled { opacity: 0.3; cursor: default; }
    .wc-send:not(:disabled):active { transform: scale(0.94); }
    .wc-send--stop { background: var(--text-strong, var(--text)); color: var(--bg); }
    .wc-send--queue { margin-right: 6px; }
    .wc-queue-tray { display: block; }
    .wc-atts { display: flex; gap: 8px; flex-wrap: wrap; padding-bottom: 4px; }
    .wc-att { position: relative; }
    .wc-att img { width: 56px; height: 56px; object-fit: cover; border-radius: 10px; border: 1px solid var(--wc-border); }
    .wc-att--video {
      min-width: 240px; max-width: min(560px, 100%); border-radius: 12px;
      border: 1px solid color-mix(in srgb, var(--wg-gold, #d9b45a) 35%, var(--wc-border));
      background: color-mix(in srgb, var(--wg-gold, #d9b45a) 6%, transparent);
    }
    .wc-att-video { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 6px 8px; padding: 8px 30px 8px 8px; }
    .wc-att-video-ic { width: 30px; height: 30px; border-radius: 8px; display: grid; place-items: center; color: var(--wg-gold, #d9b45a); background: rgba(255, 255, 255, 0.05); }
    .wc-att-video-ic svg { width: 16px; height: 16px; }
    .wc-att-video-name { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .wc-att-video ib-video-attach-picker { grid-column: 1 / -1; }
    .wc-att-x {
      position: absolute;
      top: -6px;
      right: -6px;
      width: 20px;
      height: 20px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border-radius: 50%;
      border: 1px solid var(--wc-border-strong);
      background: var(--bg-elevated);
      cursor: pointer;
      padding: 0;
    }
    .wc-att-x svg { width: 11px; height: 11px; }

    /* ── empty state ── */
    .wc-setup-chip { display: flex; justify-content: center; margin: 0 0 10px; }
    .wc-scroll--setup { padding-top: 18px; }
    /* Setup conversation: no bottom fade, so the sticky Continue / Skip bar
       (onboarding-chat.ts .ocs-actions) is never dimmed against the composer. */
    .wc-scroll.wc-scroll--setup {
      -webkit-mask-image: linear-gradient(180deg, transparent 0, #000 18px);
      mask-image: linear-gradient(180deg, transparent 0, #000 18px);
    }
    .wc-scroll--setup .wc-col { padding-bottom: 12px; }
    .wc-empty { flex: 1; min-height: 0; overflow-y: auto; display: flex; align-items: center; justify-content: center; padding: 24px 20px; }
    .wc-empty-inner { width: 100%; max-width: 720px; display: flex; flex-direction: column; align-items: center; gap: 10px; }
    .wc-empty-avatar {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 56px;
      height: 56px;
      border-radius: 50%;
      font-size: 26px;
      border: 1px solid var(--wc-border-strong);
      background: var(--wc-accent-soft);
      color: var(--wc-accent);
      box-shadow: var(--g-glow-primary, none);
    }
    .wc-empty-avatar svg { width: 26px; height: 26px; }
    .wc-greet { margin: 6px 0 0; font-size: clamp(24px, 4vw, 34px); font-weight: 600; color: var(--text-strong, var(--text)); letter-spacing: -0.01em; }
    .wc-sub { margin: 0 0 14px; color: var(--muted); text-align: center; }
    .wc-sub strong { color: var(--wc-accent); font-weight: 600; }
    .wc-composer--hero { width: 100%; }
    .wc-composer--secure, .wc-composer--secure:focus-within {
      border-color: var(--ib-secure-ring, rgba(52, 211, 153, 0.5));
      box-shadow: var(--ib-secure-glow, 0 0 0 1px rgba(52, 211, 153, 0.35));
    }
    .wc-secure-badge {
      display: inline-flex; align-items: center; gap: 5px; min-width: 0; padding: 2px 9px; border-radius: 999px;
      font-size: 11.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      color: var(--ib-secure, #34d399); background: var(--ib-secure-soft, rgba(52, 211, 153, 0.13));
      border: 1px solid var(--ib-secure-ring, rgba(52, 211, 153, 0.5));
    }
    .wc-secure-badge svg { width: 12px; height: 12px; }
    @media (max-width: 640px) { .wc-secure-badge__text { display: none; } }
    .wc-secure-badge--locked { color: var(--muted); background: transparent; border-style: dashed; }
    .wc-secure-toggle { flex: none; }
    .wc-item-secure { display: inline-flex; color: var(--ib-secure, #34d399); margin-right: 4px; vertical-align: -2px; }
    .wc-item-secure svg { width: 12px; height: 12px; }
    .wc-chips { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; width: 100%; margin-top: 10px; }
    .wc-chip {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 10px 14px;
      border-radius: var(--wc-radius);
      border: 1px solid var(--wc-border);
      background: var(--wc-surface);
      text-align: left;
      cursor: pointer;
      transition: border-color 0.15s, background 0.15s;
    }
    .wc-chip:hover { border-color: var(--wc-accent); background: var(--wc-hover); }
    .wc-first-chips { margin: 6px 0 4px; }
    .wc-first-chip { text-align: left; min-height: 56px; cursor: pointer; font: inherit; color: inherit; }
    .wc-first-chip .wc-chip-sub { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .wc-first-hint {
      display: inline-flex; align-items: center; gap: 6px; margin: 6px 0 -2px; font-size: 12.5px; color: var(--wc-accent);
      animation: wc-first-nudge 1.8s ease-in-out infinite;
    }
    .wc-first-hint svg { width: 14px; height: 14px; }
    @keyframes wc-first-nudge { 0%, 100% { transform: translateY(0); opacity: 0.75; } 50% { transform: translateY(3px); opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .wc-first-hint { animation: none; } }
    .wc-chip-title { font-weight: 600; font-size: 13px; color: var(--text-strong, var(--text)); }
    .wc-chip-sub { font-size: 12px; color: var(--muted); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

    .wc-toast {
      position: absolute;
      left: 50%;
      top: 64px;
      transform: translateX(-50%);
      z-index: 50;
      max-width: min(90%, 480px);
      padding: 9px 16px;
      border-radius: 999px;
      border: 1px solid var(--wc-border-strong);
      background: var(--popover, var(--bg-elevated));
      box-shadow: var(--g-shadow-sm, none);
      font-size: 13px;
    }

    @media (max-width: 820px) {
      .wc-col { padding: 0 12px; }
      .wc-chips { grid-template-columns: minmax(0, 1fr); }
      .wc-hint { display: none; }
      .wc-bubble { max-width: 88%; }
      .wc-asst-body { padding-left: 0; }
      .wc-asst .wc-actions { padding-left: 0; }
      .wc-agent-name { max-width: 140px; }
      .wc-top { padding: 8px 8px; }
    }

    /* ── Premium glass layer (styles/glass, docs/ui/GLASS.md) ─────────
       Reads the global --glass-* tokens (they pierce the shadow root), so
       theme, palette, reduced-transparency and reduced-motion all follow.
       Assistant = frosted glass bubble; user = solid gold-tint bubble. */
    :host {
      font-family: var(--glass-font, inherit);
      --wc-side-solid: var(--glass-solid, var(--bg-elevated));
    }
    .wc { --wc-side-bg: var(--glass-sheen), var(--glass-1, var(--wc-side-solid)); }
    .wc-side {
      backdrop-filter: var(--glass-blur, none);
      -webkit-backdrop-filter: var(--glass-blur, none);
      border-right: 1px solid var(--glass-stroke, var(--wc-border));
      box-shadow: inset -1px 0 0 rgba(255, 255, 255, 0.02);
    }
    .wc--mobile .wc-side { background: var(--glass-sheen), var(--glass-4, var(--wc-side-solid)); box-shadow: var(--glass-elev-4); }
    .wc-brand { font: 600 15px/1.2 var(--font-ui-display, inherit); letter-spacing: -0.015em; }
    .wc-new {
      border-radius: var(--glass-radius-sm, 10px);
      background: var(--glass-sheen), var(--glass-gold-tint);
      border: 1px solid color-mix(in srgb, var(--glass-gold) 40%, transparent);
      box-shadow: var(--glass-specular), 0 10px 26px -16px var(--glass-gold-a40);
      color: var(--glass-fg);
      font-weight: 600;
      transition: transform var(--glass-dur-fast) var(--glass-spring), box-shadow var(--glass-dur) var(--glass-ease), border-color var(--glass-dur-fast);
    }
    .wc-new:hover { transform: var(--glass-lift); border-color: color-mix(in srgb, var(--glass-gold) 70%, transparent); box-shadow: var(--glass-specular), 0 14px 30px -14px color-mix(in srgb, var(--glass-gold) 60%, transparent); }
    .wc-new:active { transform: scale(0.98); }
    .wc-new-ico { background: var(--glass-gold-fill); color: var(--glass-ink); box-shadow: 0 0 12px var(--glass-gold-a40); }
    .wc-search {
      border-radius: var(--glass-radius-sm, 10px);
      background: color-mix(in srgb, var(--glass-base) 45%, transparent);
      border-color: var(--glass-stroke);
      box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.25);
    }
    .wc-search:focus-within { border-color: color-mix(in srgb, var(--glass-gold) 60%, transparent); box-shadow: var(--glass-focus-ring); }
    .wc-group-label { font-family: var(--glass-font); letter-spacing: var(--glass-tracking-caps); color: var(--glass-fg-4); }
    .wc-item { border-radius: var(--glass-radius-sm, 10px); transition: background-color var(--glass-dur-fast), border-color var(--glass-dur-fast), transform var(--glass-dur-fast) var(--glass-spring); }
    .wc-item:hover { background: var(--glass-hover); border-color: var(--glass-stroke); }
    .wc-item:active { transform: scale(0.99); }
    .wc-item--active,
    .wc-item--active:hover {
      background: linear-gradient(90deg, var(--glass-gold-a16), var(--glass-gold-a06) 60%, transparent), var(--glass-hover);
      border-color: color-mix(in srgb, var(--glass-gold) 26%, transparent);
      box-shadow: var(--glass-specular), 0 8px 22px -14px var(--glass-gold-a40);
    }
    .wc-item--active::before { background: var(--glass-gold-fill); }
    .wc-item-title { font-weight: 500; letter-spacing: -0.006em; }
    .wc-item-meta, .wc-item-time { font-variant-numeric: tabular-nums; color: var(--glass-fg-4); }

    .wc-top {
      background: var(--glass-sheen), color-mix(in srgb, var(--glass-2) 70%, transparent);
      backdrop-filter: var(--glass-blur-sm, none);
      -webkit-backdrop-filter: var(--glass-blur-sm, none);
      border-bottom: 1px solid var(--glass-stroke);
      position: relative;
      z-index: 2;
    }
    .wc-top-title { color: var(--glass-fg-3); font-weight: 500; }
    .wc-agent-btn { border-radius: var(--glass-radius-sm, 10px); }
    .wc-agent-btn:hover { background: var(--glass-hover); }
    .wc-agent-menu {
      background: var(--glass-sheen), var(--glass-4);
      backdrop-filter: var(--glass-blur-lg, none);
      -webkit-backdrop-filter: var(--glass-blur-lg, none);
      border: 1px solid var(--glass-stroke-strong);
      border-radius: var(--glass-radius, 14px);
      box-shadow: var(--glass-elev-4);
    }
    /* Transcript fades under the header/composer instead of hard-cutting. */
    .wc-scroll {
      -webkit-mask-image: linear-gradient(180deg, transparent 0, #000 18px, #000 calc(100% - 22px), transparent 100%);
      mask-image: linear-gradient(180deg, transparent 0, #000 18px, #000 calc(100% - 22px), transparent 100%);
    }
    @media (pointer: coarse) {
      .wc-scroll:not(.wc-scroll--setup) { -webkit-mask-image: none; mask-image: none; }
    }
    .wc-scroll .wc-col { gap: 26px; }

    .wc-bubble {
      padding: 11px 16px;
      border-radius: 20px 20px 6px 20px;
      background: var(--glass-gold-tint);
      border: 1px solid color-mix(in srgb, var(--glass-gold) 34%, transparent);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), 0 12px 30px -18px var(--glass-gold-a40);
      color: var(--glass-fg);
      font-size: 14.5px;
      letter-spacing: -0.004em;
      animation: wc-msg-in var(--glass-dur-slow) var(--glass-spring) both;
    }
    .wc-asst { animation: wc-msg-in var(--glass-dur-slow) var(--glass-spring) both; }
    .wc-avatar { border-color: color-mix(in srgb, var(--glass-gold) 40%, transparent); box-shadow: 0 0 0 3px var(--glass-gold-a06), 0 4px 14px -4px var(--glass-gold-a40); }
    .wc-asst-name { letter-spacing: -0.005em; }
    .wc-asst-model { color: var(--glass-fg-2, var(--glass-fg-3)); }
    .wc-asst-body {
      position: relative;
      margin-left: 36px;
      padding: 14px 18px;
      border-radius: 6px 20px 20px 20px;
      background: var(--glass-sheen), var(--glass-3);
      border: 1px solid var(--glass-stroke);
      border-top-color: var(--glass-stroke-strong);
      box-shadow: var(--glass-elev-1);
      color: var(--glass-fg);
      font-size: 14.5px;
      letter-spacing: -0.004em;
    }
    .wc-asst-body::before {
      content: "";
      position: absolute;
      left: 18px;
      right: 40%;
      top: -1px;
      height: 1px;
      background: linear-gradient(90deg, color-mix(in srgb, var(--glass-gold) 55%, transparent), transparent);
      pointer-events: none;
    }
    .wc-md h1, .wc-md h2, .wc-md h3 { font-family: var(--font-ui-display, inherit); letter-spacing: -0.015em; }
    .wc-md code { font-family: var(--glass-font-mono); background: var(--glass-gold-a10); border: 1px solid var(--glass-stroke-gold); color: var(--glass-gold-hi); }
    :host-context([data-theme="light"]) .wc-md code { color: var(--glass-gold-deep); }
    .wc-md table {
      display: table;
      border-collapse: separate;
      border-spacing: 0;
      border: 1px solid var(--glass-stroke);
      border-radius: 12px;
      overflow: hidden;
      font-variant-numeric: tabular-nums;
      background: color-mix(in srgb, var(--glass-base) 30%, transparent);
    }
    .wc-md th, .wc-md td { border: 0; border-bottom: 1px solid var(--glass-stroke); padding: 8px 14px; }
    .wc-md tr:last-child td { border-bottom: 0; }
    .wc-md th { background: var(--glass-hover); color: var(--glass-fg-3); font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; text-align: left; }
    .wc-md td + td, .wc-md th + th { border-left: 1px solid var(--glass-stroke); }
    .wc-md pre, .md-copyable--block pre { border-radius: 12px; border: 1px solid var(--glass-stroke); background: color-mix(in srgb, var(--glass-base) 70%, transparent); }

    .wc-tool {
      border-radius: 12px;
      border: 1px solid var(--glass-stroke);
      background: var(--glass-sheen), var(--glass-2);
      box-shadow: var(--glass-specular);
      transition: border-color var(--glass-dur-fast), box-shadow var(--glass-dur);
      overflow: hidden;
    }
    .wc-tool:hover, .wc-tool[open] { border-color: var(--glass-stroke-gold); box-shadow: var(--glass-specular), var(--glass-glow-soft); }
    .wc-tool summary { padding: 8px 12px; gap: 10px; }
    .wc-tool-ico {
      width: 22px; height: 22px; justify-content: center; align-items: center;
      border-radius: 7px;
      background: var(--glass-gold-a10);
      box-shadow: inset 0 0 0 1px var(--glass-stroke-gold);
      color: var(--glass-gold);
    }
    .wc-tool-name { font-family: var(--glass-font-mono); font-size: 12px; font-weight: 500; color: var(--glass-fg); }
    .wc-tool-state { flex: 1; display: inline-flex; }
    .wc-tool-state:not(:empty) {
      flex: 0 0 auto;
      margin-right: auto;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 600;
      color: #6fe3a4;
      background: rgba(111, 227, 164, 0.1);
      border: 1px solid rgba(111, 227, 164, 0.28);
    }
    .wc-tool--pending .wc-tool-state {
      color: var(--glass-gold);
      background: var(--glass-gold-a10);
      border-color: var(--glass-stroke-gold);
    }
    .wc-tool--pending { border-color: var(--glass-stroke-gold); }
    .wc-tool pre { border-radius: 10px; background: color-mix(in srgb, var(--glass-base) 70%, transparent); border: 1px solid var(--glass-stroke); }
    .wc-typing i { background: var(--glass-gold); box-shadow: 0 0 8px var(--glass-gold-a40); }
    .wc-caret { width: 2px; border-radius: 2px; background: var(--glass-gold); box-shadow: 0 0 10px var(--glass-gold); }

    .wc-dock { position: relative; }
    .wc-composer {
      border-radius: 26px;
      border: 1px solid var(--glass-stroke-strong);
      background: var(--glass-sheen), var(--glass-2);
      backdrop-filter: var(--glass-blur, none);
      -webkit-backdrop-filter: var(--glass-blur, none);
      box-shadow: var(--glass-elev-3);
      transition: border-color var(--glass-dur) var(--glass-ease), box-shadow var(--glass-dur) var(--glass-ease);
    }
    .wc-composer:focus-within {
      border-color: color-mix(in srgb, var(--glass-gold) 60%, transparent);
      box-shadow: var(--glass-elev-3), var(--glass-focus-ring), 0 0 48px -14px var(--glass-gold-a40);
    }
    .wc-input { font-family: var(--glass-font); letter-spacing: -0.004em; color: var(--glass-fg); }
    .wc-input::placeholder { color: var(--glass-fg-4); }
    .wc-hint { color: var(--glass-fg-4); }
    .wc-send {
      background: var(--glass-gold-fill);
      color: var(--glass-ink);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45), 0 6px 18px -6px var(--glass-gold-a40);
      transition: transform var(--glass-dur-fast) var(--glass-spring), opacity var(--glass-dur-fast), box-shadow var(--glass-dur);
    }
    .wc-send:not(:disabled):hover { transform: translateY(-1px) scale(1.04); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5), 0 10px 24px -6px color-mix(in srgb, var(--glass-gold) 65%, transparent); }
    .wc-send:disabled { opacity: 0.35; box-shadow: none; }
    .wc-icon-btn { border-radius: var(--glass-radius-sm, 10px); transition: background-color var(--glass-dur-fast), color var(--glass-dur-fast), transform var(--glass-dur-fast) var(--glass-spring); }
    .wc-icon-btn:hover { background: var(--glass-hover); color: var(--glass-gold); }
    .wc-icon-btn:active { transform: scale(0.94); }
    .wc-chip {
      border-radius: var(--glass-radius, 14px);
      background: var(--glass-sheen), var(--glass-2);
      border-color: var(--glass-stroke);
      box-shadow: var(--glass-elev-1);
      transition: transform var(--glass-dur) var(--glass-spring), border-color var(--glass-dur-fast), box-shadow var(--glass-dur);
    }
    .wc-chip:hover { transform: var(--glass-lift); border-color: var(--glass-stroke-gold); box-shadow: var(--glass-elev-2), var(--glass-glow-soft); }
    .wc-greet { font-family: var(--font-ui-display, inherit); letter-spacing: -0.025em; }
    @media (max-width: 820px) {
      .wc-asst-body { margin-left: 0; padding: 12px 14px; }
      .wc-scroll .wc-col { gap: 20px; }
    }
    /* ── Transcript width + text zoom (chat/chat-view-prefs.ts) ────────
       --chat-col-max: "none" (Full width) or a zoom-scaled prose cap
       (Centered). --chat-tz scales transcript text via font-size only.
       Phones (wc--mobile) keep the original column + padding. */
    .wc:not(.wc--mobile) .wc-col {
      max-width: var(--chat-col-max, 768px);
      padding-left: clamp(20px, 2vw, 32px);
      padding-right: clamp(20px, 2vw, 32px);
    }
    .wc--w-full:not(.wc--mobile) .wc-bubble { max-width: min(78%, calc(960px * var(--chat-tz, 1))); }
    .wc--w-centered .wc-bubble { max-width: min(85%, calc(620px * var(--chat-tz, 1))); }
    .wc-bubble, .wc-asst-body, .wc-edit { font-size: calc(14.5px * var(--chat-tz, 1)); }
    .wc-asst-name { font-size: calc(13px * var(--chat-tz, 1)); }
    .wc-asst-model { font-size: calc(11px * var(--chat-tz, 1)); }
    .md-copyable--block pre { font-size: calc(12.5px * var(--chat-tz, 1)); }
    .md-copy-button { font-size: calc(11px * var(--chat-tz, 1)); }
    .wc-md th { font-size: calc(11px * var(--chat-tz, 1)); }
    .wc-tool { font-size: calc(12.5px * var(--chat-tz, 1)); }
    .wc-tool-name { font-size: calc(12px * var(--chat-tz, 1)); }
    .wc-tool-state:not(:empty) { font-size: calc(10.5px * var(--chat-tz, 1)); }
    .wc-tool-lbl { font-size: calc(10px * var(--chat-tz, 1)); }
    .wc-tool pre { font-size: calc(11.5px * var(--chat-tz, 1)); max-height: calc(280px * var(--chat-tz, 1)); }
    .wc-tool-ico svg { width: calc(14px * var(--chat-tz, 1)); height: calc(14px * var(--chat-tz, 1)); }
    .wc-error { font-size: calc(13px * var(--chat-tz, 1)); }
    .wc-input { font-size: calc(15px * var(--chat-tz, 1)); }
    .wc-top ib-chat-view-controls { margin-left: auto; }
    /* Phones: the squeezed session title collapses to a stray glyph — the zoom control takes its slot. */
    .wc--mobile .wc-top-title { display: none; }
    /* backdrop-filter makes the topbar the containing block for the model
       picker's position:fixed bottom sheet, which then hangs off the topbar
       (clipped under the nav) instead of the viewport. Phones: no topbar blur. */
    .wc--mobile .wc-top { backdrop-filter: none; -webkit-backdrop-filter: none; }

    @keyframes wc-msg-in { from { opacity: 0; transform: translateY(6px) scale(0.995); } to { opacity: 1; transform: none; } }

    @keyframes wc-bounce { 0%, 80%, 100% { transform: scale(0.6); opacity: 0.4; } 40% { transform: scale(1); opacity: 1; } }
    @keyframes wc-blink { to { opacity: 0; } }
    @keyframes wc-spin { to { transform: rotate(360deg); } }
    @keyframes wc-pulse { 50% { opacity: 0.45; } }
    @media (prefers-reduced-motion: reduce) {
      .wc, .wc-side { transition: none; }
      .wc-rt-spin, .wc-typing i, .wc-caret, .wc-skel div, .wc-tool--pending .wc-tool-ico svg, .wc-bubble, .wc-asst { animation: none; }
    }
    /* ── Simple mode (controllers/ui-mode.ts) ───────────────────────── */
    .wc--simple { grid-template-columns: minmax(0, 1fr) !important; }
    /* Footnote / citation reference chips (markdown/render.ts) */
    .wc-md sup.ref-chip { vertical-align: 0.35em; line-height: 0; }
    .wc-md sup.ref-chip a { display: inline-grid; place-items: center; min-width: 17px; height: 17px; padding: 0 4px; box-sizing: border-box; border-radius: 999px; font: 700 10px/1 var(--font-mono, ui-monospace, monospace); color: #17130a; background: var(--wg-gold, #d9b45a); text-decoration: none; }
    .wc-md sup.ref-chip a:hover { background: var(--wg-gold-hi, #ecd28a); }
    .wc--simple .wc-top { border-bottom-color: transparent; background: transparent; }
    .wc-hint-spacer { flex: 1; }
    .wc-opts-toggle {
      display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px 0 9px;
      border-radius: 999px; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer;
      color: color-mix(in srgb, var(--g-fg, #f5f5f4) 72%, transparent);
      background: color-mix(in srgb, var(--g-fg, #f5f5f4) 4%, transparent);
      border: 1px solid color-mix(in srgb, var(--g-fg, #f5f5f4) 11%, transparent);
      transition: border-color 0.18s, color 0.18s, background 0.18s; white-space: nowrap; flex: none;
    }
    .wc-opts-toggle svg { width: 14px; height: 14px; }
    .wc-opts-toggle:hover { color: var(--g-fg, #f5f5f4); border-color: color-mix(in srgb, var(--g-primary, #d4af37) 45%, transparent); }
    .wc-opts-toggle--on { color: var(--g-fg, #f5f5f4); border-color: color-mix(in srgb, var(--g-primary, #d4af37) 55%, transparent); background: color-mix(in srgb, var(--g-primary, #d4af37) 12%, transparent); }
    .wc-opts-toggle--on > svg:first-child { color: var(--g-primary, #d4af37); }
    .wc-opts-chev { display: inline-flex; transition: transform 0.18s; opacity: 0.7; }
    .wc-opts-toggle--on .wc-opts-chev { transform: rotate(180deg); }
    .wc--simple .wc-top { flex-wrap: wrap; row-gap: 6px; }
    .wc-discover {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      margin: 0 0 10px;
      padding: 10px 12px 10px 14px;
      border-radius: 16px;
      border: 1px solid color-mix(in srgb, var(--g-primary, #d4af37) 30%, transparent);
      background:
        linear-gradient(90deg, color-mix(in srgb, var(--g-primary, #d4af37) 12%, transparent), transparent 70%),
        color-mix(in srgb, #0b0b0d 70%, transparent);
      font-size: 13.5px;
      line-height: 1.45;
      animation: wc-discover-in 0.3s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .wc-discover__ico { color: var(--g-primary, #d4af37); display: inline-flex; }
    .wc-discover__ico svg { width: 16px; height: 16px; }
    .wc-discover__text { flex: 1 1 220px; min-width: 0; color: color-mix(in srgb, var(--g-fg, #f5f5f4) 82%, transparent); }
    .wc-discover__text b { color: var(--g-fg, #f5f5f4); font-weight: 600; }
    .wc-discover__actions { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .wc-discover__btn {
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      padding: 7px 12px;
      border-radius: 999px;
      border: 1px solid color-mix(in srgb, var(--g-fg, #f5f5f4) 14%, transparent);
      background: none;
      color: inherit;
      cursor: pointer;
      white-space: nowrap;
    }
    .wc-discover__btn:hover { border-color: color-mix(in srgb, var(--g-primary, #d4af37) 50%, transparent); }
    .wc-discover__btn--gold { border-color: transparent; color: #111; background: linear-gradient(180deg, #f1d27a, var(--g-primary, #d4af37)); }
    .wc-discover__x {
      width: 28px; height: 28px; display: grid; place-items: center;
      border: 0; border-radius: 8px; background: none; color: inherit; opacity: 0.6; cursor: pointer;
    }
    .wc-discover__x:hover { opacity: 1; background: color-mix(in srgb, var(--g-fg, #f5f5f4) 6%, transparent); }
    .wc-discover__x svg { width: 14px; height: 14px; }
    @keyframes wc-discover-in { from { opacity: 0; transform: translateY(6px); } }
    @media (prefers-reduced-motion: reduce) { .wc-discover { animation: none; } }

  `;
