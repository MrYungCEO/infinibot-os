/**
 * <ib-topbar-mega-nav> — ONE top-bar trigger for the panels and modes that
 * used to be four round icon buttons (Agent sidebar, Activity feed,
 * Approvals, Notifications) plus the floating Hand control + Holo HUD
 * launchers.
 *
 * - Panels come from the shell (`.panels`): each entry runs the exact same
 *   handler its old button ran, so behaviour is unchanged.
 * - Modes are owned here: Hand control (handController().toggle(), the same
 *   call as the old orb, Ctrl+Alt+H still works) and Holo HUD
 *   (window.__ibHolo.toggle(), Ctrl+Alt+G still works). Their on/off state is
 *   live: the hand controller's subscription and html[data-holo-hud].
 * - While a trigger is visible the floating launchers hide (mega-nav-presence);
 *   in Simple mode / embeds / the phone Chat page they come back.
 *
 * The menu renders into a portal on <body> (its own shadow root) so no
 * top-bar stacking context or the phone header's backdrop-filter can clip it.
 * Desktop: an anchored glass dropdown. Phones (<=640 px): a bottom sheet.
 * Keyboard: Enter / Space / ArrowDown open; arrows / Home / End move; Esc and
 * Tab close; focus returns to the trigger. Click outside closes.
 */
import { LitElement, css, html, nothing, render as litRender, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { icons, type IconName } from "../icons";
import { handController, type HandSnapshot } from "../hand-control/controller.js";
import { APPROVALS_COUNT_EVENT } from "./approvals-inbox";
import { setMegaNavVisible } from "./mega-nav-presence";

export type MegaNavPanelItem = {
  id: string;
  label: string;
  description: string;
  icon: IconName;
  /** The panel is open right now. */
  active?: boolean;
  badge?: number;
  badgeTone?: "gold" | "red" | "cyan";
  /** Extra live hint shown on the right, e.g. "3 running". */
  hint?: string;
  onSelect: () => void;
};

type Row = {
  id: string;
  kind: "panel" | "toggle";
  label: string;
  description: string;
  icon: IconName;
  active: boolean;
  busy?: boolean;
  badge?: number;
  badgeTone?: "gold" | "red" | "cyan";
  hint?: string;
  kbd?: string;
  onSelect: () => void;
  secondary?: { label: string; icon: TemplateResult; onSelect: () => void };
};

const SHEET_MAX = 640;
const HAND_SETTINGS_EVENT = "infinibot:hand-settings";

function holoOpen(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.holoHud !== undefined;
}

function toggleHolo(): void {
  const hooks = (window as unknown as { __ibHolo?: { toggle?: () => void } }).__ibHolo;
  if (hooks?.toggle) {
    hooks.toggle();
    return;
  }
  try {
    const ch = new BroadcastChannel("infinibot-holo-hud");
    ch.postMessage({ type: "toggle" });
    ch.close();
  } catch {
    /* no holo layer on this page */
  }
}

const gear = html`<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z"/></svg>`;

let _uid = 0;

@customElement("ib-topbar-mega-nav")
export class TopbarMegaNav extends LitElement {
  /** Panels from the shell, in display order. */
  @property({ attribute: false }) panels: MegaNavPanelItem[] = [];
  /** Phone header variant: icon-only 44 px trigger. */
  @property({ type: Boolean, reflect: true }) compact = false;

  @state() private open = false;
  @state() private sheet = false;
  @state() private hand: { on: boolean; starting: boolean; error: boolean } = { on: false, starting: false, error: false };
  @state() private holo = false;
  @state() private approvals = { count: 0, open: false };
  @state() private pos = { top: 56, right: 16 };

  private readonly menuId = `ib-mega-nav-menu-${++_uid}`;
  private portal: HTMLDivElement | null = null;
  private portalRoot: ShadowRoot | null = null;
  private unsubHand: (() => void) | null = null;
  private holoObs: MutationObserver | null = null;
  private ro: ResizeObserver | null = null;
  private focusIndex = 0;
  private returnFocus = true;

  private onApprovals = (e: Event) => {
    const d = (e as CustomEvent<{ count?: number; open?: boolean }>).detail ?? {};
    this.approvals = { count: Number(d.count) || 0, open: !!d.open };
  };
  private onDocPointer = (e: PointerEvent) => {
    if (!this.open) return;
    const path = e.composedPath();
    if (path.includes(this) || (this.portal && path.includes(this.portal))) return;
    this.returnFocus = false;
    this.close();
  };
  private onWinResize = () => {
    if (this.open) this.place();
  };
  private onGlobalKey = (e: KeyboardEvent) => {
    if (this.open && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };

  connectedCallback(): void {
    super.connectedCallback();
    const ctl = handController();
    const apply = (s: HandSnapshot) => {
      const next = { on: !!s.enabled, starting: !!s.starting, error: !!s.error && !s.enabled };
      if (next.on !== this.hand.on || next.starting !== this.hand.starting || next.error !== this.hand.error) this.hand = next;
    };
    apply(ctl.snapshot());
    this.unsubHand = ctl.subscribe(apply);
    this.holo = holoOpen();
    this.holoObs = new MutationObserver(() => {
      const h = holoOpen();
      if (h !== this.holo) this.holo = h;
    });
    this.holoObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-holo-hud"] });
    const inbox = (window as unknown as { approvalsInbox?: { count?: () => number } }).approvalsInbox;
    this.approvals = { count: inbox?.count?.() ?? 0, open: false };
    window.addEventListener(APPROVALS_COUNT_EVENT, this.onApprovals);
    window.addEventListener("resize", this.onWinResize);
    this.ro = new ResizeObserver(() => this.reportPresence());
    this.ro.observe(this);
    this.reportPresence();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubHand?.();
    this.unsubHand = null;
    this.holoObs?.disconnect();
    this.ro?.disconnect();
    window.removeEventListener(APPROVALS_COUNT_EVENT, this.onApprovals);
    window.removeEventListener("resize", this.onWinResize);
    this.detachGlobal();
    setMegaNavVisible(this, false);
    this.portal?.remove();
    this.portal = null;
    this.portalRoot = null;
  }

  private reportPresence(): void {
    const r = this.getBoundingClientRect();
    setMegaNavVisible(this, this.isConnected && r.width > 0 && r.height > 0);
  }

  // ── rows ───────────────────────────────────────────────────────────────
  private rows(): Row[] {
    const panels: Row[] = this.panels.map((p) => {
      const isApprovals = p.id === "approvals";
      const badge = isApprovals ? this.approvals.count : p.badge;
      return {
        id: p.id,
        kind: "panel",
        label: p.label,
        description: isApprovals
          ? this.approvals.count
            ? `${this.approvals.count} waiting on you · also on Telegram`
            : p.description
          : p.description,
        icon: p.icon,
        active: isApprovals ? this.approvals.open : !!p.active,
        badge: badge && badge > 0 ? badge : undefined,
        badgeTone: isApprovals ? "gold" : p.badgeTone,
        hint: p.hint,
        onSelect: p.onSelect,
      };
    });
    const h = this.hand;
    const modes: Row[] = [
      {
        id: "hand",
        kind: "toggle",
        label: "Hand control",
        description: h.starting
          ? "Starting the camera…"
          : h.on
            ? "On — your hand moves the cursor. Fist or Esc turns it off."
            : "Move the cursor with your hand (webcam)",
        icon: "hand",
        active: h.on,
        busy: h.starting,
        kbd: "Ctrl+Alt+H",
        onSelect: () => handController().toggle(),
        secondary: {
          label: "Hand control settings",
          icon: gear,
          onSelect: () => window.dispatchEvent(new CustomEvent(HAND_SETTINGS_EVENT)),
        },
      },
      {
        id: "holo",
        kind: "toggle",
        label: "Holo mode",
        description: this.holo ? "On — the holographic HUD is open" : "Camera AR view of your InfiniBot data",
        icon: "holo",
        active: this.holo,
        kbd: "Ctrl+Alt+G",
        onSelect: () => toggleHolo(),
      },
    ];
    return [...panels, ...modes];
  }

  // ── open / close ───────────────────────────────────────────────────────
  private trigger(): HTMLButtonElement | null {
    return this.renderRoot.querySelector<HTMLButtonElement>("button.trigger");
  }

  private place(): void {
    this.sheet = window.innerWidth <= SHEET_MAX;
    const r = this.trigger()?.getBoundingClientRect();
    if (!r) return;
    const right = Math.max(8, window.innerWidth - r.right);
    this.pos = { top: Math.round(r.bottom + 10), right: Math.round(right) };
  }

  openMenu(focus: "first" | "last" = "first"): void {
    if (this.open) return;
    this.place();
    this.open = true;
    this.returnFocus = true;
    this.focusIndex = focus === "first" ? 0 : this.rows().length - 1;
    document.addEventListener("pointerdown", this.onDocPointer, true);
    window.addEventListener("keydown", this.onGlobalKey, true);
    void this.updateComplete.then(() => this.focusItem(this.focusIndex));
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.detachGlobal();
    if (this.returnFocus) void this.updateComplete.then(() => this.trigger()?.focus());
  }

  private detachGlobal(): void {
    document.removeEventListener("pointerdown", this.onDocPointer, true);
    window.removeEventListener("keydown", this.onGlobalKey, true);
  }

  private toggleMenu(): void {
    if (this.open) this.close();
    else this.openMenu();
  }

  private items(): HTMLElement[] {
    return [...(this.portalRoot?.querySelectorAll<HTMLElement>('[role="menuitem"],[role="menuitemcheckbox"]') ?? [])];
  }

  private focusItem(i: number): void {
    const list = this.items();
    if (!list.length) return;
    this.focusIndex = (i + list.length) % list.length;
    list[this.focusIndex]?.focus();
  }

  private activate(row: Row): void {
    this.close();
    // Run after the menu is gone so panels that measure / steal focus land cleanly.
    queueMicrotask(() => row.onSelect());
  }

  private onTriggerKey(e: KeyboardEvent): void {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      this.openMenu("first");
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      this.openMenu("last");
    }
  }

  private onMenuKey(e: KeyboardEvent): void {
    const list = this.items();
    const cur = list.indexOf((this.portalRoot?.activeElement as HTMLElement) ?? (null as unknown as HTMLElement));
    const at = cur >= 0 ? cur : this.focusIndex;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        this.focusItem(at + 1);
        break;
      case "ArrowUp":
        e.preventDefault();
        this.focusItem(at - 1);
        break;
      case "Home":
        e.preventDefault();
        this.focusItem(0);
        break;
      case "End":
        e.preventDefault();
        this.focusItem(list.length - 1);
        break;
      case "Tab":
        this.returnFocus = false;
        this.close();
        break;
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        this.close();
        break;
    }
  }

  // ── render ─────────────────────────────────────────────────────────────
  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    this.renderPortal();
  }

  private ensurePortal(): ShadowRoot {
    if (this.portalRoot && this.portal?.isConnected) return this.portalRoot;
    const host = document.createElement("div");
    host.setAttribute("data-ib-mega-nav-portal", "");
    host.style.cssText = "position:fixed;inset:0 auto auto 0;width:0;height:0;z-index:10050;";
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(PANEL_CSS.cssText);
    root.adoptedStyleSheets = [sheet];
    this.portal = host;
    this.portalRoot = root;
    return root;
  }

  private renderPortal(): void {
    if (!this.open && !this.portalRoot) return;
    const root = this.ensurePortal();
    litRender(this.open ? this.renderMenu() : nothing, root, { host: this });
  }

  private renderRow(row: Row, index: number) {
    const role = row.kind === "toggle" ? "menuitemcheckbox" : "menuitem";
    return html`<div class="row ${row.active ? "on" : ""} ${row.kind}" data-row=${row.id}>
      <button
        type="button"
        class="item"
        role=${role}
        tabindex=${index === this.focusIndex ? "0" : "-1"}
        aria-checked=${row.kind === "toggle" ? (row.active ? "true" : "false") : nothing}
        aria-describedby="${this.menuId}-d-${row.id}"
        data-mega-item=${row.id}
        @click=${() => this.activate(row)}
      >
        <span class="tile" aria-hidden="true">${icons[row.icon]}${row.badge
          ? html`<span class="badge ${row.badgeTone ?? "red"}">${row.badge > 99 ? "99+" : row.badge}</span>`
          : nothing}</span>
        <span class="text">
          <span class="label">${row.label}${row.kbd ? html`<kbd>${row.kbd}</kbd>` : nothing}</span>
          <span class="desc" id="${this.menuId}-d-${row.id}">${row.description}</span>
        </span>
        ${row.kind === "toggle"
          ? html`<span class="switch ${row.active ? "on" : ""} ${row.busy ? "busy" : ""}" aria-hidden="true"><span class="knob"></span></span>`
          : html`<span class="state ${row.active ? "on" : ""}" aria-hidden="true">${row.active ? "Open" : row.hint ?? ""}${icons.chevronRight}</span>`}
      </button>
      ${row.secondary
        ? html`<button
            type="button"
            class="aux"
            role="menuitem"
            tabindex="-1"
            aria-label=${row.secondary.label}
            title=${row.secondary.label}
            data-mega-aux=${row.id}
            @click=${() => this.activate({ ...row, onSelect: row.secondary!.onSelect })}
          >${row.secondary.icon}</button>`
        : row.kind === "toggle"
          ? html`<span class="aux-spacer" aria-hidden="true"></span>`
          : nothing}
    </div>`;
  }

  private renderMenu() {
    const rows = this.rows();
    const panels = rows.filter((r) => r.kind === "panel");
    const modes = rows.filter((r) => r.kind === "toggle");
    let i = 0;
    const style = this.sheet ? "" : `top:${this.pos.top}px;right:${this.pos.right}px;`;
    return html`
      ${this.sheet ? html`<div class="scrim" @click=${() => this.close()}></div>` : nothing}
      <section
        id=${this.menuId}
        class="menu ${this.sheet ? "sheet" : "drop"}"
        role="menu"
        aria-label="Panels and modes"
        style=${style}
        data-ib-mega-nav-menu
        @keydown=${(e: KeyboardEvent) => this.onMenuKey(e)}
      >
        ${this.sheet ? html`<div class="grab" aria-hidden="true"></div>` : nothing}
        <header class="head">
          <span class="mark" aria-hidden="true">${icons.controlDeck}</span>
          <span class="htext"><b>Panels &amp; modes</b><small>Side panels, inboxes and hands-free modes</small></span>
          ${this.sheet
            ? html`<button type="button" class="x" aria-label="Close" @click=${() => this.close()}>${icons.x}</button>`
            : nothing}
        </header>
        ${panels.length
          ? html`<div class="sec" role="presentation">Panels</div>
              <div class="group" role="group" aria-label="Panels">${panels.map((r) => this.renderRow(r, i++))}</div>`
          : nothing}
        <div class="sec" role="presentation">Modes</div>
        <div class="group" role="group" aria-label="Modes">${modes.map((r) => this.renderRow(r, i++))}</div>
      </section>
    `;
  }

  render() {
    const rows = this.rows();
    const urgent = this.approvals.count;
    const unread = rows.filter((r) => r.kind === "panel" && r.id !== "approvals").reduce((n, r) => n + (r.badgeTone === "red" ? r.badge ?? 0 : 0), 0);
    const liveModes = [this.hand.on ? "Hand control on" : "", this.holo ? "Holo mode on" : ""].filter(Boolean);
    const anyOpen = rows.some((r) => r.kind === "panel" && r.active);
    const title = ["Panels & modes", urgent ? `${urgent} approval${urgent === 1 ? "" : "s"} waiting` : "", unread ? `${unread} notifications` : "", ...liveModes]
      .filter(Boolean)
      .join(" · ");
    return html`<button
      type="button"
      class="trigger ${this.open ? "open" : ""} ${urgent ? "urgent" : ""} ${anyOpen ? "panel-on" : ""}"
      aria-haspopup="menu"
      aria-expanded=${this.open ? "true" : "false"}
      aria-controls=${this.menuId}
      aria-label=${title}
      title=${title}
      data-ib-target="control:topbar/mega-nav"
      @click=${() => this.toggleMenu()}
      @keydown=${(e: KeyboardEvent) => this.onTriggerKey(e)}
    >
      <span class="glyph" aria-hidden="true">${icons.controlDeck}</span>
      ${this.compact ? nothing : html`<span class="lbl">Panels</span><span class="caret" aria-hidden="true">${icons.chevronDown}</span>`}
      ${urgent
        ? html`<span class="pip gold" aria-hidden="true">${urgent > 99 ? "99+" : urgent}</span>`
        : unread
          ? html`<span class="pip red" aria-hidden="true">${unread > 9 ? "9+" : unread}</span>`
          : nothing}
      ${liveModes.length ? html`<span class="live" aria-hidden="true"></span>` : nothing}
    </button>`;
  }

  static styles = css`
    :host {
      display: inline-flex;
      position: relative;
      font-family: "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
      --mg-gold: var(--g-primary, #d4af37);
      --mg-fg: var(--text, #ece8df);
    }
    .trigger {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 30px;
      padding: 0 10px 0 9px;
      border-radius: 999px;
      border: 1px solid color-mix(in srgb, var(--mg-gold) 26%, rgba(255, 255, 255, 0.08));
      background:
        linear-gradient(180deg, rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0.015)),
        radial-gradient(120% 140% at 20% 0%, color-mix(in srgb, var(--mg-gold) 16%, transparent), transparent 60%),
        rgba(18, 16, 12, 0.72);
      color: var(--mg-fg);
      font-family: inherit;
      font-size: 12px;
      font-weight: 600;
      line-height: 1;
      letter-spacing: 0.01em;
      cursor: pointer;
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.08),
        0 1px 0 rgba(0, 0, 0, 0.5),
        0 6px 18px -8px rgba(0, 0, 0, 0.7);
      transition: border-color 0.18s ease, box-shadow 0.18s ease, transform 0.18s ease;
    }
    .trigger:hover {
      border-color: color-mix(in srgb, var(--mg-gold) 55%, transparent);
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.1),
        0 0 0 3px color-mix(in srgb, var(--mg-gold) 10%, transparent),
        0 8px 22px -8px rgba(0, 0, 0, 0.75);
    }
    .trigger.open,
    .trigger.panel-on {
      border-color: color-mix(in srgb, var(--mg-gold) 70%, transparent);
      background:
        linear-gradient(180deg, color-mix(in srgb, var(--mg-gold) 22%, transparent), color-mix(in srgb, var(--mg-gold) 6%, transparent)),
        rgba(18, 16, 12, 0.82);
    }
    .trigger:focus-visible {
      outline: 2px solid var(--mg-gold);
      outline-offset: 2px;
    }
    .glyph {
      display: grid;
      place-items: center;
      color: var(--mg-gold);
      filter: drop-shadow(0 0 6px color-mix(in srgb, var(--mg-gold) 45%, transparent));
    }
    .glyph svg {
      width: 15px;
      height: 15px;
    }
    .caret {
      display: grid;
      place-items: center;
      opacity: 0.6;
      transition: transform 0.2s ease;
    }
    .caret svg {
      width: 12px;
      height: 12px;
    }
    .trigger.open .caret {
      transform: rotate(180deg);
    }
    .pip {
      position: absolute;
      top: -4px;
      right: -7px;
      min-width: 17px;
      height: 17px;
      padding: 0 4px;
      box-sizing: border-box;
      border-radius: 999px;
      font-family: inherit;
      font-size: 10px;
      font-weight: 700;
      line-height: 14px;
      text-align: center;
      color: #0b0906;
      border: 1.5px solid #0b0906;
    }
    .pip.gold {
      background: linear-gradient(180deg, #f5d77a, #d4af37);
      box-shadow: 0 0 10px rgba(212, 175, 55, 0.55);
    }
    .pip.red {
      background: linear-gradient(180deg, #ff6b6b, #e53e3e);
      color: #fff;
    }
    .trigger.urgent {
      animation: mg-glow 2.4s ease-in-out infinite;
    }
    @keyframes mg-glow {
      50% {
        box-shadow:
          inset 0 1px 0 rgba(255, 255, 255, 0.08),
          0 0 16px color-mix(in srgb, var(--mg-gold) 40%, transparent);
      }
    }
    .live {
      position: absolute;
      bottom: -1px;
      right: 6px;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #5ee6ff;
      box-shadow: 0 0 8px #5ee6ff;
      border: 1.5px solid #0b0906;
    }
    :host([compact]) .trigger {
      width: 44px;
      height: 44px;
      padding: 0;
      justify-content: center;
      border-radius: 14px;
    }
    :host([compact]) .glyph svg {
      width: 20px;
      height: 20px;
    }
    :host([compact]) .pip {
      top: 4px;
      right: 1px;
    }
    @media (prefers-reduced-motion: reduce) {
      .trigger,
      .caret {
        transition: none;
      }
      .trigger.urgent {
        animation: none;
      }
    }
  `;
}

/** Styles for the portalled menu (dropdown on desktop, bottom sheet on phones). */
const PANEL_CSS = css`
  :host {
    all: initial;
  }
  * {
    box-sizing: border-box;
  }
  .menu {
    --mg-gold: #d4af37;
    --mg-fg: #ece8df;
    --mg-dim: rgba(236, 232, 223, 0.58);
    position: fixed;
    z-index: 10050;
    font-family: "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    color: var(--mg-fg);
    background:
      radial-gradient(130% 60% at 85% -10%, rgba(212, 175, 55, 0.16), transparent 60%),
      radial-gradient(90% 50% at 0% 110%, rgba(94, 230, 255, 0.06), transparent 60%),
      linear-gradient(180deg, rgba(26, 23, 18, 0.94), rgba(11, 10, 8, 0.96));
    border: 1px solid rgba(212, 175, 55, 0.24);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.07),
      0 0 0 1px rgba(0, 0, 0, 0.6),
      0 30px 70px -20px rgba(0, 0, 0, 0.85),
      0 12px 30px -12px rgba(212, 175, 55, 0.18);
    backdrop-filter: blur(22px) saturate(1.3);
    -webkit-backdrop-filter: blur(22px) saturate(1.3);
    padding: 8px;
    outline: none;
  }
  .menu.drop {
    width: 420px;
    max-width: calc(100vw - 16px);
    max-height: calc(100vh - 80px);
    overflow-y: auto;
    border-radius: 18px;
    transform-origin: top right;
    animation: mg-in 0.16s cubic-bezier(0.2, 0.9, 0.3, 1.2);
  }
  .menu.drop::before {
    content: "";
    position: absolute;
    top: -6px;
    right: 34px;
    width: 11px;
    height: 11px;
    transform: rotate(45deg);
    background: rgba(28, 25, 19, 0.98);
    border-left: 1px solid rgba(212, 175, 55, 0.24);
    border-top: 1px solid rgba(212, 175, 55, 0.24);
  }
  @keyframes mg-in {
    from {
      opacity: 0;
      transform: translateY(-6px) scale(0.97);
    }
  }
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 10049;
    background: rgba(0, 0, 0, 0.5);
    backdrop-filter: blur(2px);
    animation: mg-fade 0.18s ease;
  }
  @keyframes mg-fade {
    from {
      opacity: 0;
    }
  }
  .menu.sheet {
    left: 0;
    right: 0;
    bottom: 0;
    width: 100%;
    max-height: 86vh;
    overflow-y: auto;
    border-radius: 22px 22px 0 0;
    border-bottom: 0;
    padding: 6px 10px calc(22px + env(safe-area-inset-bottom, 0px));
    animation: mg-up 0.24s cubic-bezier(0.2, 0.9, 0.3, 1);
  }
  @keyframes mg-up {
    from {
      transform: translateY(100%);
    }
  }
  .grab {
    width: 38px;
    height: 4px;
    margin: 4px auto 6px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.22);
  }
  .head {
    display: flex;
    align-items: center;
    gap: 11px;
    padding: 8px 8px 12px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    margin-bottom: 4px;
  }
  .mark {
    width: 34px;
    height: 34px;
    display: grid;
    place-items: center;
    border-radius: 11px;
    color: #0b0906;
    background: linear-gradient(145deg, #f7dc85, #c9992a 60%, #8d6a17);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.5),
      0 6px 16px -6px rgba(212, 175, 55, 0.7);
  }
  .mark svg {
    width: 18px;
    height: 18px;
  }
  .htext {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .htext b {
    font-size: 13.5px;
    font-weight: 650;
    letter-spacing: -0.005em;
  }
  .htext small {
    font-size: 11.5px;
    color: var(--mg-dim);
  }
  .x {
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
    background: rgba(255, 255, 255, 0.05);
    color: var(--mg-fg);
    cursor: pointer;
  }
  .x svg {
    width: 18px;
    height: 18px;
  }
  .sec {
    padding: 10px 10px 5px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: rgba(212, 175, 55, 0.75);
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .row {
    position: relative;
    display: flex;
    align-items: stretch;
    gap: 4px;
  }
  .item {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 10px;
    min-height: 56px;
    border: 1px solid transparent;
    border-radius: 13px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background 0.14s ease, border-color 0.14s ease;
  }
  .item:hover,
  .item:focus-visible {
    background: linear-gradient(90deg, rgba(212, 175, 55, 0.1), rgba(255, 255, 255, 0.025));
    border-color: rgba(212, 175, 55, 0.2);
  }
  .item:focus-visible,
  .aux:focus-visible,
  .x:focus-visible {
    outline: 2px solid var(--mg-gold);
    outline-offset: 1px;
  }
  .tile {
    position: relative;
    flex-shrink: 0;
    width: 38px;
    height: 38px;
    display: grid;
    place-items: center;
    border-radius: 12px;
    color: var(--mg-gold);
    background:
      linear-gradient(180deg, rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0.01)),
      rgba(212, 175, 55, 0.07);
    border: 1px solid rgba(212, 175, 55, 0.2);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.08),
      0 4px 12px -6px rgba(0, 0, 0, 0.8);
  }
  .tile svg {
    width: 18px;
    height: 18px;
  }
  .row.on .tile {
    color: #0b0906;
    background: linear-gradient(145deg, #f7dc85, #c9992a 65%, #9a751c);
    border-color: rgba(255, 230, 150, 0.6);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.5),
      0 0 18px -4px rgba(212, 175, 55, 0.7);
  }
  .row.toggle.on .tile {
    background: linear-gradient(145deg, #a6f4ff, #3cc8e6 60%, #1b7f99);
    border-color: rgba(166, 244, 255, 0.6);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.5),
      0 0 18px -4px rgba(94, 230, 255, 0.75);
  }
  .badge {
    position: absolute;
    top: -6px;
    right: -7px;
    min-width: 17px;
    height: 17px;
    padding: 0 4px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 700;
    line-height: 14px;
    text-align: center;
    border: 1.5px solid #12100c;
    color: #fff;
    background: linear-gradient(180deg, #ff6b6b, #e53e3e);
  }
  .badge.gold {
    color: #0b0906;
    background: linear-gradient(180deg, #f5d77a, #d4af37);
  }
  .badge.cyan {
    color: #0b0906;
    background: linear-gradient(180deg, #a6f4ff, #3cc8e6);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13.5px;
    font-weight: 600;
    letter-spacing: -0.005em;
  }
  kbd {
    font: 600 9.5px/1 ui-monospace, "SF Mono", Menlo, monospace;
    padding: 3px 5px;
    border-radius: 5px;
    color: var(--mg-dim);
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
  }
  .desc {
    font-size: 11.5px;
    line-height: 1.35;
    color: var(--mg-dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .state {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 11px;
    font-weight: 600;
    color: var(--mg-dim);
  }
  .state svg {
    width: 14px;
    height: 14px;
    opacity: 0.55;
  }
  .state.on {
    color: var(--mg-gold);
  }
  .switch {
    flex-shrink: 0;
    position: relative;
    width: 38px;
    height: 22px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.6);
    transition: background 0.2s ease, border-color 0.2s ease;
  }
  .knob {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: linear-gradient(180deg, #f2efe8, #b9b4a8);
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.5);
    transition: transform 0.2s cubic-bezier(0.3, 1.4, 0.5, 1);
  }
  .switch.on {
    background: linear-gradient(90deg, rgba(60, 200, 230, 0.55), rgba(94, 230, 255, 0.85));
    border-color: rgba(166, 244, 255, 0.7);
    box-shadow:
      inset 0 1px 3px rgba(0, 0, 0, 0.35),
      0 0 12px rgba(94, 230, 255, 0.45);
  }
  .switch.on .knob {
    transform: translateX(16px);
    background: linear-gradient(180deg, #ffffff, #dff9ff);
  }
  .switch.busy .knob {
    animation: mg-pulse 0.9s ease-in-out infinite;
  }
  @keyframes mg-pulse {
    50% {
      opacity: 0.45;
    }
  }
  .aux {
    flex-shrink: 0;
    width: 44px;
    display: grid;
    place-items: center;
    border: 1px solid transparent;
    border-radius: 13px;
    background: transparent;
    color: var(--mg-dim);
    cursor: pointer;
  }
  .aux-spacer {
    flex-shrink: 0;
    width: 44px;
  }
  .aux:hover {
    color: var(--mg-gold);
    background: rgba(255, 255, 255, 0.04);
    border-color: rgba(212, 175, 55, 0.18);
  }
  .menu.sheet .item {
    min-height: 62px;
  }
  .menu.sheet .desc {
    white-space: normal;
  }
  .menu.sheet kbd {
    display: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .menu,
    .scrim,
    .knob {
      animation: none !important;
      transition: none !important;
    }
  }
`;

declare global {
  interface HTMLElementTagNameMap {
    "ib-topbar-mega-nav": TopbarMegaNav;
  }
}
