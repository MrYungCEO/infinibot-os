/**
 * <ib-mobile-nav> — the phone shell (below 720 px).
 *
 * Mirrors the Expo app's information architecture instead of squeezing the
 * desktop chrome onto a phone:
 *   - a compact top bar: menu · page title · one action (New chat). The Chat
 *     page keeps its own header, so the bar is not shown there.
 *   - a bottom tab bar: Chat · Agents · Files · More, above the safe area,
 *     hidden while the on-screen keyboard is up so it never sits between the
 *     composer and the keyboard.
 *   - a "More" sheet: the rest of the Simple menu first, then Advanced pages,
 *     the Simple/Advanced switch and the language picker (slotted in by the
 *     shell so it shares the topbar's handler).
 *
 * At 720 px and wider the element renders nothing (:host display:none), so
 * the desktop shell is unchanged. Layout hooks for the rest of the shell
 * (hiding the desktop topbar/sidebar, padding for the bars) live in
 * styles/mobile-shell.css, keyed off `html[data-mnav]` which this element sets.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { icons } from "../icons";
import type { Tab } from "../navigation";
import { titleForTab } from "../navigation";
import { closeAllPanelModals } from "../chat-panels/panel-nav";
import { isChatPanelModalOpen } from "../chat-panels/chat-panel-modal";
import { SIMPLE_NAV_OPEN_EVENT, openTab, openWebchat } from "../views/simple-mode";
import { openLaunchpad } from "../views/launchpad";
import { JET_CHANGED, isJetOpen, toggleJet } from "../jet/index";
import {
  MOBILE_TAB_BAR,
  NAV_ESSENTIALS,
  essentialById,
  type EssentialId,
} from "../../../../src/shared/nav-model.js";

/** Phones only: from 720 px up the desktop sidebar (labelled) is used. */
export const MOBILE_NAV_MAX = 719;

type IconName = keyof typeof icons;
type Item = { tab: Tab; label: string; icon: IconName; also?: readonly Tab[] };

/** One essential as a phone tab / More tile (src/shared/nav-model.ts is the source). */
function essentialItem(id: EssentialId): Item {
  const e = essentialById(id)!;
  const also = [...new Set([...e.tabs, ...(e.also ?? [])])].filter((t) => t !== e.tab);
  return { tab: e.tab as Tab, label: e.label, icon: e.icon as IconName, also: also as Tab[] };
}

/** Bottom tabs: the essentials bar (Chat, Voice, Tasks, Agents) — More is drawn after them. */
export const MOBILE_TABS: readonly Item[] = MOBILE_TAB_BAR.filter(
  (id): id is EssentialId => id !== "more",
).map(essentialItem);

/** More sheet — the rest of the essentials, then Settings (always shown). */
export const MORE_SIMPLE: readonly Item[] = [
  ...NAV_ESSENTIALS.filter((e) => !MOBILE_TAB_BAR.includes(e.id)).map((e) => essentialItem(e.id)),
  {
    tab: "settings",
    label: "Settings",
    icon: "settings",
    also: ["setup", "config", "appearance", "apikeys", "coders", "transfer", "profiles", "credits", "channels", "mcp", "skills", "mobile"],
  },
];

/** More sheet — Advanced pages (shown in Advanced mode). */
export const MORE_ADVANCED: readonly Item[] = [
  { tab: "dashboard", label: "Home", icon: "house", also: ["overview"] },
  { tab: "agents", label: "Agent roster", icon: "users" },
  { tab: "sessions", label: "Sessions", icon: "layoutList" },
  { tab: "browser", label: "Browser", icon: "globe" },
  { tab: "reports", label: "Reports", icon: "barChart" },
  { tab: "plugins", label: "Plugins", icon: "puzzle" },
];

function matches(it: Item, tab: Tab): boolean {
  return it.tab === tab || !!it.also?.includes(tab);
}

@customElement("ib-mobile-nav")
export class IbMobileNav extends LitElement {
  @property({ attribute: false }) currentTab: Tab = "webchat";
  @property({ type: Boolean }) simple = true;
  /** Optional title override (e.g. the instance's page title). */
  @property() heading = "";
  /** First-run setup: only Chat + More (settings, language, account), no other pages yet. */
  @property({ type: Boolean, reflect: true }) onboarding = false;
  /** Opens the app-wide notifications panel (the phone shell has no topbar bell). */
  @property({ attribute: false }) onNotifications: (() => void) | null = null;
  @property({ type: Number }) notifCount = 0;
  @state() private moreOpen = false;
  @state() private keyboard = false;
  @state() private active = false;
  @state() private panelOpen = false;
  /** Cloud (Advanced): the account menu is slotted in, since the topbar is hidden on phones. */
  private get hasAccount(): boolean {
    return !!this.querySelector(':scope > [slot="account"]');
  }

  private mq: MediaQueryList | null = null;
  private poll: number | null = null;

  private onMq = (): void => {
    this.active = !!this.mq?.matches;
    this.syncRootFlags();
  };

  /**
   * On-screen keyboard: a text field has focus AND the viewport shrank
   * (Android with interactive-widget=resizes-content shrinks the layout
   * viewport; iOS shrinks the visual one). The tab bar then hides so the
   * composer sits right on the keyboard. --ib-kb-inset is what the keyboard
   * still covers (iOS overlays it).
   */
  private onVv = (): void => {
    const vv = window.visualViewport;
    const w = window.innerWidth;
    // Baseline = tallest layout/visual height seen at this width (reset on rotation).
    if (w !== this.baseW) {
      this.baseW = w;
      this.baseH = 0;
    }
    const h = Math.min(window.innerHeight, vv ? vv.height : window.innerHeight);
    if (!this.isEditing()) this.baseH = Math.max(this.baseH, window.innerHeight);
    const gap = vv ? Math.max(0, window.innerHeight - (vv.height + vv.offsetTop)) : 0;
    document.documentElement.style.setProperty("--ib-kb-inset", `${Math.round(gap)}px`);
    // The visible box. While the keyboard is up the shell is pinned to it
    // (styles/mobile-shell.css), so the composer sits right on the keyboard
    // on iOS too, where the keyboard overlays the page instead of resizing it.
    document.documentElement.style.setProperty("--ib-vvh", `${Math.round(vv ? vv.height : window.innerHeight)}px`);
    document.documentElement.style.setProperty("--ib-vv-top", `${Math.round(vv ? vv.offsetTop : 0)}px`);
    // A focused field alone is not enough: pages autofocus the composer, and
    // phones only raise the keyboard on a tap. Require the viewport to shrink.
    const kb = this.coarse && this.isEditing() && this.baseH > 0 && h < this.baseH - 120;
    if (kb !== this.keyboard) {
      this.keyboard = kb;
      this.toggleAttribute("kb", kb);
      this.syncRootFlags();
    }
  };

  private baseW = 0;
  private baseH = 0;
  private coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;

  private onFocus = (): void => {
    // Some browsers resize the visual viewport a frame later than focus.
    this.onVv();
    window.setTimeout(this.onVv, 60);
    window.setTimeout(this.onVv, 400);
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && this.moreOpen) this.moreOpen = false;
  };

  private isEditing(): boolean {
    let el: Element | null = document.activeElement;
    while (el && (el as HTMLElement).shadowRoot?.activeElement) el = (el as HTMLElement).shadowRoot!.activeElement;
    if (!el) return false;
    const t = el.tagName;
    return t === "TEXTAREA" || (t === "INPUT" && !/^(button|checkbox|radio|range|submit|reset|file|color)$/i.test((el as HTMLInputElement).type)) || (el as HTMLElement).isContentEditable;
  }

  private onJet = () => this.requestUpdate();

  connectedCallback(): void {
    super.connectedCallback();
    this.mq = window.matchMedia(`(max-width: ${MOBILE_NAV_MAX}px)`);
    this.mq.addEventListener?.("change", this.onMq);
    this.onMq();
    window.visualViewport?.addEventListener("resize", this.onVv);
    window.visualViewport?.addEventListener("scroll", this.onVv);
    window.addEventListener("resize", this.onVv);
    this.onVv();
    document.addEventListener("focusin", this.onFocus, true);
    document.addEventListener("focusout", this.onFocus, true);
    window.addEventListener("keydown", this.onKey);
    window.addEventListener(JET_CHANGED, this.onJet);
    this.poll = window.setInterval(() => {
      const v = isChatPanelModalOpen();
      if (v !== this.panelOpen) this.panelOpen = v;
    }, 400);
  }

  disconnectedCallback(): void {
    this.mq?.removeEventListener?.("change", this.onMq);
    window.visualViewport?.removeEventListener("resize", this.onVv);
    window.visualViewport?.removeEventListener("scroll", this.onVv);
    window.removeEventListener("resize", this.onVv);
    document.removeEventListener("focusin", this.onFocus, true);
    document.removeEventListener("focusout", this.onFocus, true);
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener(JET_CHANGED, this.onJet);
    if (this.poll) window.clearInterval(this.poll);
    const root = document.documentElement;
    root.removeAttribute("data-mnav");
    root.removeAttribute("data-mnav-kb");
    root.removeAttribute("data-mnav-top");
    super.disconnectedCallback();
  }

  protected updated(changed: PropertyValues<this>): void {
    if (changed.has("simple")) this.syncRootFlags();
    if (changed.has("currentTab")) {
      this.moreOpen = false;
      this.syncRootFlags();
    }
  }

  /** Root flags drive styles/mobile-shell.css (hide desktop chrome, pad for the bars). */
  private syncRootFlags(): void {
    const root = document.documentElement;
    if (!this.active) {
      root.removeAttribute("data-mnav");
      root.removeAttribute("data-mnav-kb");
      root.removeAttribute("data-mnav-top");
      return;
    }
    root.setAttribute("data-mnav", this.simple ? "simple" : "advanced");
    root.toggleAttribute("data-mnav-kb", this.keyboard);
    root.toggleAttribute("data-mnav-top", this.showTop());
  }

  private showTop(): boolean {
    return this.currentTab !== "webchat" && this.currentTab !== "chat";
  }

  private go(tab: Tab): void {
    this.moreOpen = false;
    if (isChatPanelModalOpen()) closeAllPanelModals();
    if (tab === "webchat") {
      if (this.currentTab !== "webchat") openWebchat(null);
      return;
    }
    if (tab !== this.currentTab) openTab(tab);
  }

  private openMenu(): void {
    this.moreOpen = false;
    if (this.simple) window.dispatchEvent(new CustomEvent(SIMPLE_NAV_OPEN_EVENT));
    else openLaunchpad();
  }

  private allPages(): void {
    this.moreOpen = false;
    openLaunchpad();
  }

  private renderTile(it: Item) {
    const on = matches(it, this.currentTab);
    return html`<button
      class="tile ${on ? "on" : ""}"
      type="button"
      data-mnav-more=${it.tab}
      aria-current=${on ? "page" : "false"}
      @click=${() => this.go(it.tab)}
    >
      <span class="tile-ico">${icons[it.icon]}</span><span class="tile-lbl">${it.label}</span>
    </button>`;
  }

  render() {
    if (!this.active) return nothing;
    const moreOn =
      this.moreOpen ||
      !MOBILE_TABS.some((t) => matches(t, this.currentTab));
    const title = this.heading || titleForTab(this.currentTab);
    return html`
      ${this.showTop()
        ? html`<header class="top" data-testid="mnav-top">
            <button class="ib" type="button" aria-label="Open menu" data-testid="mnav-menu" @click=${() => this.openMenu()}>
              ${icons.menu}
            </button>
            <h1 class="title">${title}</h1>
            <slot name="top-action"></slot>
            <button class="ib jet" type="button" data-testid="mnav-jet" data-cb-item="jet"
              aria-pressed=${isJetOpen() ? "true" : "false"}
              aria-label=${isJetOpen() ? "Dismiss Jet, your InfiniBot guide" : "Summon Jet, your InfiniBot guide"}
              @click=${() => { toggleJet(); this.requestUpdate(); }}>
              ${icons.jet}
            </button>
            <button class="ib" type="button" aria-label="New chat" data-testid="mnav-new-chat" @click=${() => { this.moreOpen = false; if (isChatPanelModalOpen()) closeAllPanelModals(); openWebchat(null); }}>
              ${icons.penLine}
            </button>
          </header>`
        : nothing}
      ${this.moreOpen
        ? html`<div class="scrim" @click=${() => (this.moreOpen = false)}></div>
            <section class="sheet" role="dialog" aria-modal="true" aria-label="More" data-testid="mnav-sheet">
              <div class="grab" aria-hidden="true"></div>
              <div class="sheet-head">
                <span class="sheet-title">More</span>
                <button class="ib sm" type="button" aria-label="Close" @click=${() => (this.moreOpen = false)}>${icons.x}</button>
              </div>
              <div class="grid">
                ${this.onboarding
                  ? MORE_SIMPLE.filter((it) => it.tab === "settings").map((it) => this.renderTile(it))
                  : html`${MORE_SIMPLE.map((it) => this.renderTile(it))}
                      <button class="tile" type="button" data-mnav-more="chats" @click=${() => this.openMenu()}>
                        <span class="tile-ico">${this.simple ? icons.users : icons.grid}</span><span class="tile-lbl">${this.simple ? "Chats & agents" : "All pages"}</span>
                      </button>`}
              </div>
              ${this.simple || this.onboarding
                ? nothing
                : html`<div class="sec">Advanced</div>
                    <div class="grid">${MORE_ADVANCED.map((it) => this.renderTile(it))}</div>`}
              <div class="rows">
                ${this.onNotifications && !this.onboarding
                  ? html`<button class="row link notif-bell" type="button" data-testid="mnav-notifications"
                      @click=${() => { this.moreOpen = false; this.onNotifications?.(); }}>
                      <span class="row-lbl">Notifications</span>
                      ${this.notifCount > 0 ? html`<span class="notif-count">${this.notifCount > 99 ? "99+" : this.notifCount}</span>` : nothing}
                    </button>`
                  : nothing}
                <div class="row"><span class="row-lbl">Interface</span><slot name="mode"></slot></div>
                <div class="row"><span class="row-lbl">Language</span><slot name="language"></slot></div>
                <div class="row account" ?hidden=${!this.hasAccount}><span class="row-lbl">Account</span><slot name="account"></slot></div>
                ${this.simple || this.onboarding
                  ? nothing
                  : html`<button class="row link" type="button" @click=${() => this.allPages()}>
                      <span class="row-lbl">Search every page</span>${icons.search}
                    </button>`}
              </div>
            </section>`
        : nothing}
      <nav class="tabs ${this.panelOpen ? "over-panel" : ""}" aria-label="Main" data-testid="mnav-tabs">
        ${(this.onboarding ? MOBILE_TABS.slice(0, 1) : MOBILE_TABS).map((it) => {
          const on = !this.moreOpen && matches(it, this.currentTab);
          return html`<button
            class="tab ${on ? "on" : ""}"
            type="button"
            data-mnav-tab=${it.tab}
            aria-current=${on ? "page" : "false"}
            @click=${() => this.go(it.tab)}
          >
            <span class="tab-ico">${icons[it.icon]}</span><span class="tab-lbl">${it.label}</span>
          </button>`;
        })}
        <button
          class="tab ${moreOn ? "on" : ""}"
          type="button"
          data-mnav-tab="more"
          aria-expanded=${this.moreOpen ? "true" : "false"}
          @click=${() => (this.moreOpen = !this.moreOpen)}
        >
          <span class="tab-ico">${icons.moreVertical}</span><span class="tab-lbl">More</span>
        </button>
      </nav>
    `;
  }

  static styles = css`
    :host {
      --mn-gold: var(--g-primary, #d4af37);
      --mn-fg: var(--g-fg, #f5f5f4);
      --mn-dim: color-mix(in srgb, var(--mn-fg) 60%, transparent);
      --mn-line: color-mix(in srgb, var(--mn-fg) 9%, transparent);
      --mn-bg: color-mix(in srgb, #0a0a0c 86%, transparent);
      display: contents;
      /* Always the UI sans (some themes set a monospace body font). */
      font-family: "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
      color: var(--mn-fg);
    }
    @media (min-width: 720px) {
      :host {
        display: none;
      }
    }
    button,
    h1 {
      font: inherit;
      color: inherit;
      -webkit-tap-highlight-color: transparent;
      touch-action: manipulation;
    }
    svg {
      width: 20px;
      height: 20px;
      flex-shrink: 0;
    }

    /* ── top bar ── */
    .top {
      position: fixed;
      z-index: 940;
      top: 0;
      left: 0;
      right: 0;
      height: calc(var(--mnav-top-h, 52px) + env(safe-area-inset-top, 0px));
      padding: env(safe-area-inset-top, 0px) max(6px, env(safe-area-inset-right, 0px)) 0
        max(6px, env(safe-area-inset-left, 0px));
      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: 4px;
      background: var(--mn-bg);
      border-bottom: 1px solid var(--mn-line);
      backdrop-filter: blur(18px) saturate(1.2);
      -webkit-backdrop-filter: blur(18px) saturate(1.2);
    }
    .title {
      flex: 1;
      min-width: 0;
      margin: 0;
      font-size: 17px;
      font-weight: 650;
      letter-spacing: -0.01em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      text-align: center;
    }
    .ib {
      width: 48px;
      height: 48px;
      display: grid;
      place-items: center;
      border: 0;
      border-radius: 14px;
      background: none;
      cursor: pointer;
    }
    .ib.jet[aria-pressed="true"] {
      color: #f5d27e;
      background: rgba(240, 199, 102, 0.14);
      box-shadow: inset 0 0 0 1px rgba(240, 199, 102, 0.5);
      filter: drop-shadow(0 0 6px rgba(240, 199, 102, 0.45));
    }
    .ib:active {
      background: color-mix(in srgb, var(--mn-fg) 8%, transparent);
    }
    .ib.sm {
      width: 44px;
      height: 44px;
    }

    /* ── bottom tabs ── */
    .tabs {
      position: fixed;
      z-index: 945;
      left: 0;
      right: 0;
      bottom: 0;
      height: calc(var(--mnav-tabs-h, 58px) + env(safe-area-inset-bottom, 0px));
      padding: 0 max(4px, env(safe-area-inset-right, 0px)) env(safe-area-inset-bottom, 0px)
        max(4px, env(safe-area-inset-left, 0px));
      box-sizing: border-box;
      display: grid;
      grid-template-columns: repeat(5, 1fr);
      background: var(--mn-bg);
      border-top: 1px solid var(--mn-line);
      backdrop-filter: blur(18px) saturate(1.2);
      -webkit-backdrop-filter: blur(18px) saturate(1.2);
    }
    /* A full-screen chat panel (Agent map etc.) sits above everything: keep the bar on top. */
    :host([onboarding]) .tabs {
      grid-template-columns: repeat(2, 1fr);
    }
    .tabs.over-panel {
      z-index: 2147483000;
    }
    :host([kb]) .tabs {
      display: none;
    }
    .tab {
      min-height: 52px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3px;
      border: 0;
      background: none;
      color: var(--mn-dim);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.01em;
      cursor: pointer;
    }
    .tab-ico {
      width: 52px;
      height: 28px;
      display: grid;
      place-items: center;
      border-radius: 999px;
      transition: background 160ms ease;
    }
    .tab.on {
      color: var(--mn-fg);
    }
    .tab.on .tab-ico {
      color: #111;
      background: linear-gradient(180deg, #f1d27a, var(--mn-gold));
    }

    /* ── More sheet ── */
    .scrim {
      position: fixed;
      inset: 0;
      z-index: 946;
      background: rgb(0 0 0 / 0.55);
      animation: fade 160ms ease-out;
    }
    .sheet {
      position: fixed;
      z-index: 947;
      left: 0;
      right: 0;
      bottom: calc(var(--mnav-tabs-h, 58px) + env(safe-area-inset-bottom, 0px));
      max-height: calc(100dvh - 120px);
      overflow: auto;
      overscroll-behavior: contain;
      box-sizing: border-box;
      padding: 6px 14px 14px;
      border-radius: 22px 22px 0 0;
      border: 1px solid var(--mn-line);
      border-bottom: 0;
      background: color-mix(in srgb, #0d0d10 96%, transparent);
      box-shadow: 0 -18px 50px #000a;
      animation: up 220ms cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .grab {
      width: 40px;
      height: 4px;
      margin: 4px auto 6px;
      border-radius: 99px;
      background: var(--mn-line);
    }
    .sheet-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 0 4px 4px;
    }
    .sheet-title {
      font-size: 17px;
      font-weight: 650;
    }
    .sec {
      margin: 14px 4px 8px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--mn-gold);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    .tile {
      min-height: 76px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 8px 4px;
      border-radius: 16px;
      border: 1px solid var(--mn-line);
      background: color-mix(in srgb, var(--mn-fg) 4%, transparent);
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      text-align: center;
    }
    .tile.on {
      border-color: color-mix(in srgb, var(--mn-gold) 55%, transparent);
      background: color-mix(in srgb, var(--mn-gold) 12%, transparent);
    }
    .tile-ico {
      color: var(--mn-gold);
    }
    .tile-lbl {
      line-height: 1.2;
    }
    .rows {
      margin-top: 14px;
      display: grid;
      gap: 8px;
    }
    .row {
      min-height: 52px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 6px 6px 6px 14px;
      border-radius: 14px;
      border: 1px solid var(--mn-line);
      background: color-mix(in srgb, var(--mn-fg) 3%, transparent);
      box-sizing: border-box;
      width: 100%;
    }
    .row[hidden] {
      display: none;
    }
    .row.link {
      padding-right: 14px;
      cursor: pointer;
      text-align: left;
    }
    .notif-count {
      min-width: 22px;
      height: 22px;
      padding: 0 7px;
      border-radius: 11px;
      background: #ef4444;
      color: #fff;
      font-size: 12px;
      font-weight: 700;
      line-height: 22px;
      text-align: center;
    }
    .row-lbl {
      font-size: 14px;
      font-weight: 600;
    }
    ::slotted([slot="mode"]) {
      width: 200px;
      max-width: 60%;
    }
    @keyframes up {
      from {
        transform: translateY(24px);
        opacity: 0;
      }
    }
    @keyframes fade {
      from {
        opacity: 0;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .sheet,
      .scrim {
        animation: none;
      }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-mobile-nav": IbMobileNav;
  }
}
