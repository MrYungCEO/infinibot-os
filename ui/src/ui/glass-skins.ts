/**
 * Glass skins for shadow-DOM chrome.
 *
 * The essentials sidebar, Apps page, Settings home and mode switch are Lit
 * elements whose styles live in their shadow roots, so the global glass
 * stylesheet cannot reach them. Rather than editing those components (the
 * navigation build owns their structure), this module appends one extra
 * stylesheet per element: it is pushed onto the class's `elementStyles`
 * (instances created later adopt it) and adopted into instances that
 * already exist. Every rule only re-points colour, material and radius;
 * layout stays with the component.
 *
 * Material tokens (--glass-chrome, --glass-selected, …) are inherited
 * custom properties from :root (styles/glass/tokens.css), so the skins
 * follow theme, clarity and reduced-transparency automatically.
 */

import { css, type CSSResult } from "lit";

const EDGE = css`
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
`;

/** Essentials / Simple sidebar: a floating chrome rail with pill selection. */
const SIDEBAR = css`
  :host {
    --sm-fg: var(--glass-fg, #fff);
    --sm-dim: var(--glass-fg-2, rgba(255, 255, 255, 0.78));
    --sm-faint: var(--glass-fg-3, rgba(255, 255, 255, 0.66));
    --sm-line: var(--glass-stroke, rgba(255, 255, 255, 0.1));
    --sm-hover: var(--glass-hover, rgba(255, 255, 255, 0.07));
    --sm-ivory: var(--glass-fg, #fff);
    --sm-muted: var(--glass-fg-2, rgba(255, 255, 255, 0.78));
    --sm-head-bg: transparent;
  }
  @media (min-width: 800px) {
    :host {
      padding: 10px 0 10px 10px;
      box-sizing: border-box;
    }
    :host .side {
      position: relative;
      border: 0;
      border-radius: 26px;
      background: var(--glass-chrome);
      backdrop-filter: var(--glass-chrome-blur);
      -webkit-backdrop-filter: var(--glass-chrome-blur);
      box-shadow: var(--glass-chrome-shadow);
      /* Clear glass: a soft halo keeps labels crisp where the photo is busy. */
      text-shadow: var(--glass-chrome-text-shadow, 0 1px 2px rgba(0, 0, 0, 0.45));
    }
    :host .side::before {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: inherit;
      padding: 1px;
      background: var(--glass-specular-edge);
      pointer-events: none;
      z-index: 0;
      ${EDGE}
    }
  }
  @media (max-width: 799px) {
    :host .side {
      background: var(--glass-thick);
      backdrop-filter: var(--glass-thick-blur);
      -webkit-backdrop-filter: var(--glass-thick-blur);
      border-radius: 0 26px 26px 0;
      box-shadow: var(--glass-thick-shadow);
    }
    :host .sec-head {
      --sm-head-bg: transparent;
    }
  }
  :host .brand {
    color: var(--glass-fg);
    letter-spacing: -0.01em;
  }
  :host .icon-btn {
    border-radius: 999px;
    color: var(--glass-fg-2);
  }
  :host .icon-btn:hover {
    background: var(--glass-hover);
    color: var(--glass-fg);
  }
  :host .new {
    border-radius: 999px;
    border: 1px solid var(--glass-stroke);
    background: var(--glass-thin);
    box-shadow: var(--glass-thin-shadow), 0 4px 14px -8px rgba(0, 0, 0, 0.35);
    color: var(--glass-fg);
    font-weight: 600;
  }
  :host .new:hover {
    border-color: var(--glass-stroke-strong);
    background: var(--glass-selected);
    box-shadow: var(--glass-thin-shadow), 0 8px 20px -10px rgba(0, 0, 0, 0.4);
  }
  :host .new svg {
    color: var(--glass-gold-hi, var(--sm-gold));
  }
  :host .search {
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.18);
    border: 1px solid var(--glass-stroke);
    box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.2);
  }
  :host .search:focus-within {
    border-color: var(--glass-stroke-gold);
    box-shadow: var(--glass-focus-ring);
  }
  :host .item {
    border-radius: 12px;
    color: var(--glass-fg-2);
    font-weight: 500;
    letter-spacing: -0.006em;
  }
  :host .item svg {
    color: var(--glass-fg-3);
  }
  :host .item:hover {
    background: var(--glass-hover);
    color: var(--glass-fg);
  }
  :host .item:hover svg {
    color: var(--glass-fg);
  }
  :host .item.active,
  :host .item[aria-current="page"] {
    background: var(--glass-selected);
    color: var(--glass-fg);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 2px 8px -4px rgba(0, 0, 0, 0.3);
  }
  :host .item.active svg,
  :host .item[aria-current="page"] svg {
    color: var(--glass-gold-hi, var(--sm-gold));
  }
  :host .sec-title {
    color: var(--glass-fg-2);
    font-weight: 700;
  }
  :host .count {
    background: var(--glass-thin);
    color: var(--glass-fg-2);
    border-color: var(--glass-stroke);
    font-size: 11px;
  }
  :host .kbd {
    font-size: 11px;
    color: var(--glass-fg-2);
  }
  /* Empty states + captions: fg-2 ink, halo and a local scrim — the rail stays clear. */
  :host .empty {
    color: var(--glass-fg-2);
    font-size: 13px;
    font-weight: 500;
    background: var(--glass-text-scrim, rgba(8, 8, 12, 0.22));
    border-color: var(--glass-stroke-strong, rgba(255, 255, 255, 0.22));
    text-shadow: var(--glass-text-halo, 0 1px 2px rgba(0, 0, 0, 0.5));
  }
  :host .pages-h,
  :host .page-hit small {
    color: var(--glass-fg-2);
  }
  :host .foot {
    border-top-color: var(--glass-stroke);
  }
  @media (prefers-reduced-transparency: reduce) {
    :host .side {
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      background: var(--glass-solid);
    }
  }
`;

/** Sidebar "Agents" contacts: readable empty state + captions on clear glass. */
const AGENT_CONTACTS = css`
  :host {
    --ac-muted: var(--glass-fg-2, rgba(255, 255, 255, 0.78));
    --ac-dim: var(--glass-fg-2, rgba(255, 255, 255, 0.78));
    --ac-ivory: var(--glass-fg, #fff);
  }
  .sec-title {
    font-weight: 700;
  }
  .count {
    font-size: 11px;
  }
  .empty {
    background: var(--glass-text-scrim, rgba(8, 8, 12, 0.22));
    border-color: color-mix(in srgb, var(--glass-gold, #d4af37) 34%, transparent);
    text-shadow: var(--glass-text-halo, 0 1px 2px rgba(0, 0, 0, 0.5));
  }
  .empty-ico {
    flex: none;
  }
  .empty-title {
    font-size: 13.5px;
    color: var(--glass-fg, #fff);
  }
  .empty-sub {
    font-size: 13px;
    font-weight: 500;
    color: var(--glass-fg-2, rgba(255, 255, 255, 0.78));
  }
`;

/** Light theme tweaks shared by every skin (dark ink on porcelain glass). */
const LIGHT = css`
  :host-context(:root[data-theme="light"]) .search {
    background: rgba(255, 255, 255, 0.55);
    box-shadow: inset 0 1px 2px rgba(40, 32, 20, 0.08);
  }
  :host-context(:root[data-theme="light"]) .item.active,
  :host-context(:root[data-theme="light"]) .item[aria-current="page"] {
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 2px 8px -4px rgba(40, 32, 20, 0.18);
  }
`;

/** Apps page + Settings home: module cards as thin glass tiles. */
const APPS = css`
  :host .card {
    border-radius: 22px;
    border: 0;
    background: var(--glass-thin);
    box-shadow: var(--glass-thin-shadow), inset 0 0 0 1px var(--glass-stroke), 0 10px 30px -22px rgba(0, 0, 0, 0.6);
    transition:
      transform var(--glass-dur-fast, 140ms) var(--glass-spring, ease),
      background var(--glass-dur-fast, 140ms) var(--glass-ease, ease),
      box-shadow var(--glass-dur, 240ms) var(--glass-ease, ease);
  }
  :host .card:hover {
    transform: translateY(-2px);
    background: var(--glass-selected);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), inset 0 0 0 1px var(--glass-stroke-strong), 0 18px 40px -22px rgba(0, 0, 0, 0.6);
  }
  :host .badge {
    border-radius: 14px;
    background: var(--glass-selected);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16);
    color: var(--glass-gold-hi, #f3d98b);
  }
  :host .name {
    color: var(--glass-fg);
    letter-spacing: -0.012em;
  }
  :host .blurb {
    color: var(--glass-fg-2);
  }
  :host .btn {
    border-radius: 999px;
    border: 1px solid var(--glass-stroke);
    background: var(--glass-thin);
    color: var(--glass-fg);
  }
  :host .btn:hover {
    background: var(--glass-selected);
    border-color: var(--glass-stroke-strong);
  }
  :host .btn--on {
    background: var(--glass-selected);
    border-color: var(--glass-stroke-strong);
  }
  :host .search {
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.18);
    border: 1px solid var(--glass-stroke);
  }
  :host .mock {
    border-radius: 14px;
    background: rgba(0, 0, 0, 0.18);
    box-shadow: inset 0 0 0 1px var(--glass-stroke);
  }
  :host .everything,
  :host .foot {
    border-radius: 20px;
    background: var(--glass-thin);
    box-shadow: inset 0 0 0 1px var(--glass-stroke);
  }
  :host .hit {
    border-radius: 14px;
  }
  :host .hit:hover {
    background: var(--glass-hover);
  }
`;

/** Essentials ⇄ Show-everything switch: a frosted segmented pill. */
const MODE_SWITCH = css`
  :host .seg {
    border-radius: 999px;
    background: rgba(0, 0, 0, 0.2);
    box-shadow: inset 0 0 0 1px var(--glass-stroke), inset 0 1px 2px rgba(0, 0, 0, 0.2);
  }
  :host .thumb {
    border-radius: 999px;
    background: var(--glass-selected);
    border: 0;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18), 0 2px 8px -3px rgba(0, 0, 0, 0.35);
  }
  :host .opt {
    color: var(--glass-fg-2);
  }
  :host .opt[aria-checked="true"] {
    color: var(--glass-fg);
    background: none;
  }
`;

/** Chat: composer + bubbles + inline onboarding cards as thin glass on the window. */
const WEBCHAT = css`
  :host .wc-top {
    border-bottom-color: var(--glass-stroke);
  }
  :host .wc-composer {
    border-radius: 26px;
    border: 1px solid var(--glass-stroke-strong);
    background: var(--glass-chrome-fill);
    box-shadow: var(--glass-inner-highlight), 0 16px 40px -22px rgba(0, 0, 0, 0.6);
  }
  /* The composer shell shows focus; no square outline inside the pill. */
  :host .wc-composer :is(textarea, input):focus-visible {
    outline: none;
  }
  :host .wc-composer:focus-within {
    border-color: var(--glass-stroke-gold);
    box-shadow: var(--glass-inner-highlight), 0 0 0 3px var(--glass-gold-a10), 0 16px 40px -22px rgba(0, 0, 0, 0.6);
  }
  :host .wc-asst .wc-bubble,
  :host .wc-asst-body {
    color: var(--glass-fg);
  }
  :host .ocs-msg--bot {
    background: var(--glass-thin);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    box-shadow: var(--glass-thin-shadow), inset 0 0 0 1px var(--glass-stroke);
  }
  :host .ocs-msg--step {
    border-radius: 22px;
    border-top-left-radius: 8px;
    box-shadow: var(--glass-thin-shadow), inset 0 0 0 1px var(--glass-stroke), 0 18px 44px -26px rgba(0, 0, 0, 0.55);
  }
  :host .ocs-msg--user {
    background: color-mix(in srgb, var(--glass-gold) 16%, var(--glass-selected));
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 0 0 1px var(--glass-stroke-gold);
  }
  :host .ocs-avatar {
    background: var(--glass-selected);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16);
  }
  :host .ocs-actions {
    border-top-color: var(--glass-stroke);
    border-radius: 0 0 22px 22px;
    background: var(--glass-thick-fill);
    -webkit-backdrop-filter: var(--glass-thick-blur);
    backdrop-filter: var(--glass-thick-blur);
  }
  :host .sob-opt {
    border-radius: 18px;
    background: rgba(255, 255, 255, 0.045);
    border-color: var(--glass-stroke);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  }
  :host .sob-opt:hover {
    background: var(--glass-hover);
    border-color: var(--glass-stroke-strong);
  }
  :host .sob-opt.is-selected {
    background: var(--glass-selected);
    border-color: var(--glass-stroke-gold);
  }
  /* Onboarding step caption: readable size on clear glass (was 10.5px mono). */
  :host .ocs-pill {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.14em;
    text-shadow: var(--glass-text-halo, none);
  }
  :host .sob-opt__icon {
    border-radius: 12px;
    background: var(--glass-selected);
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
  }
`;


/** Shared: gold keyboard focus ring + 44px phone targets inside shadow roots. */
const FOCUS = css`
  :is(button, a, input, select, textarea, [role="button"]):focus-visible {
    outline: 2px solid var(--glass-gold, #d4af37);
    outline-offset: 2px;
  }
  /* Top-rail icon buttons: a soft gold halo on top of the outline, so the
     ring reads on clear glass over light and dark photos alike. */
  :is(.icon-btn, .wc-icon-btn, .ib, .trigger, .rail-toggle, .notif-bell, .jet-summon):focus-visible {
    outline: 2px solid var(--glass-gold, #d4af37);
    outline-offset: 2px;
    box-shadow: 0 0 0 5px var(--glass-gold-a40, rgba(212, 175, 55, 0.4));
  }
  @media (max-width: 799px) {
    .icon-btn,
    .wc-icon-btn {
      min-width: 44px;
      min-height: 44px;
    }
    .opt,
    .wc-opts-toggle,
    .ocs-link {
      min-height: 44px;
    }
    .ocs-link {
      display: inline-flex;
      align-items: center;
    }
  }
`;

/** Phone 44px targets for dense views we only restyle (no structure change). */
const PHONE_TAPS = css`
  @media (max-width: 799px) {
    button,
    a.open,
    input:not([type="checkbox"]):not([type="radio"]):not([type="range"]) {
      min-height: 44px;
    }
    a.open,
    .icon-btn {
      min-width: 44px;
      display: inline-grid;
      place-items: center;
    }
  }
`;

/** memory-agents-view: house title, readable captions, phone 2x2 stats. */
const MEMORY_AGENTS = css`
  .gt-scope.ma {
    --gt-faint: var(--glass-fg-3, rgba(255, 255, 255, 0.66));
  }
  .gt-title {
    width: fit-content;
    max-width: 100%;
    background: linear-gradient(90deg, var(--glass-fg, #fff) 45%, var(--glass-gold-hi, #f1d27a));
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
  .kpi span,
  .gt-stat-label {
    font-size: 11px;
  }
  @media (max-width: 799px) {
    .ma .gt-stats.ma-stats {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
  }
`;

/** Chat model picker trigger: provider badge + DEFAULT pill at >= 11px, fg-2 ink. */
const MODEL_PICKER = css`
  .mp-pill {
    font-size: 11px;
    color: var(--glass-fg-2, rgba(255, 255, 255, 0.78));
  }
  .mp-badge {
    width: 22px;
    height: 22px;
    font-size: 11px;
    letter-spacing: 0;
  }
`;

/** webchat: glass language select. */
const WEBCHAT_SELECT = css`
  select {
    -webkit-appearance: none;
    appearance: none;
    min-height: 36px;
    padding: 0 34px 0 14px;
    border: 0;
    border-radius: 999px;
    color: var(--glass-fg, #fff);
    font: inherit;
    font-size: 13px;
    background:
      url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23ffffffb3' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")
        no-repeat right 12px center / 12px,
      var(--glass-selected, rgba(255, 255, 255, 0.12));
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 0 0 1px var(--glass-stroke, rgba(255, 255, 255, 0.1));
    cursor: pointer;
  }
  select option {
    color: #111;
  }
  @media (max-width: 799px) {
    select {
      min-height: 44px;
    }
  }
`;

/** <ib-mobile-nav>: phone bars as floating chrome glass (top bar + pill tab bar). */
const MOBILE_NAV = css`
  .top {
    background: var(--glass-chrome-fill, rgba(30, 30, 34, 0.5));
    border-bottom: 1px solid var(--glass-stroke, rgba(255, 255, 255, 0.1));
    backdrop-filter: var(--glass-chrome-blur, blur(40px) saturate(1.8));
    -webkit-backdrop-filter: var(--glass-chrome-blur, blur(40px) saturate(1.8));
  }
  .top,
  .tabs {
    text-shadow: var(--glass-chrome-text-shadow, 0 1px 2px rgba(0, 0, 0, 0.45));
  }
  .tabs {
    left: max(10px, env(safe-area-inset-left, 0px));
    right: max(10px, env(safe-area-inset-right, 0px));
    bottom: calc(8px + env(safe-area-inset-bottom, 0px));
    height: var(--mnav-tabs-h, 58px);
    padding: 3px 4px;
    border: 0;
    border-radius: 26px;
    background: var(--glass-chrome-fill, rgba(30, 30, 34, 0.5));
    backdrop-filter: var(--glass-chrome-blur, blur(40px) saturate(1.8));
    -webkit-backdrop-filter: var(--glass-chrome-blur, blur(40px) saturate(1.8));
    box-shadow:
      var(--glass-chrome-shadow, 0 12px 32px rgba(0, 0, 0, 0.35)),
      inset 0 1px 0 rgba(255, 255, 255, 0.16);
  }
  .tab {
    min-height: 0;
    border-radius: 22px;
    color: var(--glass-fg-2, rgba(255, 255, 255, 0.78));
  }
  .tab.on {
    color: var(--glass-fg, #fff);
    background: var(--glass-selected, rgba(255, 255, 255, 0.15));
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
  }
  .tab.on .tab-ico {
    color: var(--glass-gold-hi, #f1d27a);
    background: none;
  }
  .sheet {
    bottom: calc(var(--mnav-tabs-h, 58px) + 16px + env(safe-area-inset-bottom, 0px));
    left: 10px;
    right: 10px;
    border-radius: 26px;
    border: 0;
    background: var(--glass-thick-fill, rgba(20, 20, 23, 0.8));
    backdrop-filter: var(--glass-thick-blur, blur(48px) saturate(1.6));
    -webkit-backdrop-filter: var(--glass-thick-blur, blur(48px) saturate(1.6));
    box-shadow:
      0 18px 50px rgba(0, 0, 0, 0.5),
      inset 0 1px 0 rgba(255, 255, 255, 0.14);
  }
  :host-context([data-theme="light"]) .tab.on .tab-ico {
    color: var(--glass-gold-deep, #8a6a14);
  }
  @media (prefers-reduced-transparency: reduce) {
    .top,
    .tabs,
    .sheet {
      background: var(--glass-solid, #161618);
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
    }
  }
`;


export const GLASS_SKINS: Record<string, CSSResult[]> = {
  "ib-simple-sidebar": [SIDEBAR, LIGHT, FOCUS],
  "ib-agent-contacts": [AGENT_CONTACTS, FOCUS],
  "ib-apps-library": [APPS, LIGHT, FOCUS],
  "ib-settings-home": [APPS, LIGHT, FOCUS],
  "ib-explore-more": [APPS, LIGHT, FOCUS],
  "ib-mode-switch": [MODE_SWITCH, FOCUS],
  "webchat-view": [WEBCHAT, LIGHT, WEBCHAT_SELECT, FOCUS],
  "ib-mobile-nav": [MOBILE_NAV, FOCUS],
  "ib-topbar-mega-nav": [FOCUS],
  "webchat-model-picker": [MODEL_PICKER],
  "memory-agents-view": [MEMORY_AGENTS, PHONE_TAPS, FOCUS],
  "ib-secure-toggle": [PHONE_TAPS, FOCUS],
};

type SkinnableCtor = CustomElementConstructor & {
  elementStyles?: Array<CSSResult | CSSStyleSheet>;
  __glassSkinned?: boolean;
};

function sheetOf(style: CSSResult): CSSStyleSheet | null {
  try {
    return style.styleSheet ?? null;
  } catch {
    return null;
  }
}

/** Add the skin to one element class (idempotent) and its live instances. */
export function skinElement(tag: string, ctor: SkinnableCtor, skins: CSSResult[]): boolean {
  if (ctor.__glassSkinned) return false;
  ctor.__glassSkinned = true;
  if (Array.isArray(ctor.elementStyles)) ctor.elementStyles.push(...skins);
  if (typeof document === "undefined") return true;
  const sheets = skins.map(sheetOf).filter((s): s is CSSStyleSheet => Boolean(s));
  const visit = (root: ParentNode) => {
    for (const el of root.querySelectorAll(tag)) {
      const sr = (el as HTMLElement).shadowRoot;
      if (sr && sheets.length) {
        const missing = sheets.filter((s) => !sr.adoptedStyleSheets.includes(s));
        if (missing.length) sr.adoptedStyleSheets = [...sr.adoptedStyleSheets, ...missing];
      }
    }
  };
  visit(document);
  return true;
}

/** Install every skin once its element is defined (call at boot). */
export function installGlassSkins(registry: CustomElementRegistry | undefined = globalThis.customElements): void {
  if (!registry) return;
  for (const [tag, skins] of Object.entries(GLASS_SKINS)) {
    void registry.whenDefined(tag).then((ctor) => skinElement(tag, ctor as SkinnableCtor, skins));
  }
}
