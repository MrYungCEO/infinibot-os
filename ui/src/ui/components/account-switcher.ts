import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import type { GatewayBrowserClient } from "../gateway";
import { icons } from "../icons";
import {
  desktopAccounts,
  desktopDataSource,
  loadPlan,
  refreshPlan,
  subscribePlan,
  type DesktopAccount,
  type DesktopAccountsView,
  type EffectivePlanView,
} from "../lib/plan-store";

/**
 * <ib-account-switcher>: the account menu on the desktop app (control bar,
 * mobile nav, simple sidebar). Shows THE plan, every saved account with
 * one-click switching, "Add account", "Refresh plan" and "Sign out".
 *
 * Accounts come from the desktop shell (window.desktopAccounts, electron/
 * accounts.js). In a plain browser (npm / self-host) only the plan and
 * "Refresh plan" are shown. Switching swaps the gateway's account token and
 * the plan-gated UI re-renders in place — no restart.
 */
@customElement("ib-account-switcher")
export class AccountSwitcher extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  /**
   * "topbar" (chip with email + plan) | "compact" (avatar + plan, mobile nav) |
   * "avatar" (avatar with a plan ring only, narrow sidebar footers; the plan is in the menu).
   */
  @property({ reflect: true }) variant: "topbar" | "compact" | "avatar" = "topbar";
  /** Open the menu upwards (the switcher sits at the bottom of a sidebar). */
  @property({ type: Boolean, reflect: true, attribute: "menu-up" }) menuUp = false;

  @state() private open = false;
  @state() private plan: EffectivePlanView | null = null;
  @state() private view: DesktopAccountsView | null = null;
  @state() private busy: "" | "add" | "refresh" | "signout" | `switch:${string}` = "";
  @state() private msg = "";
  /** Desktop only: which InfiniBot the user is looking at ("local" = this computer). */
  @state() private dataSource: "local" | "cloud" | null = null;

  private unsubPlan: (() => void) | null = null;
  private unsubAccounts: (() => void) | null = null;
  private unsubDataSource: (() => void) | null = null;

  private pickDataSource(source: "local" | "cloud") {
    const ds = desktopDataSource();
    if (!ds) return;
    void ds.set(source).then((r) => (this.dataSource = r?.source === "cloud" ? "cloud" : "local")).catch((err: unknown) => {
      this.msg = String(err instanceof Error ? err.message : err);
    });
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubPlan = subscribePlan((p) => {
      this.plan = p;
    });
    void loadPlan({ client: this.client }).then((p) => {
      this.plan = p;
    });
    const desk = desktopAccounts();
    if (desk) {
      void desk.list().then((v) => (this.view = v)).catch(() => undefined);
      this.unsubAccounts =
        desk.onChanged?.((v) => {
          if (v) this.view = v;
          else void desk.list().then((x) => (this.view = x));
        }) ?? null;
    }
    const ds = desktopDataSource();
    if (ds) {
      void ds.get().then((v) => (this.dataSource = v?.source === "cloud" ? "cloud" : "local")).catch(() => undefined);
      this.unsubDataSource = ds.onChanged?.((v) => (this.dataSource = v?.source === "cloud" ? "cloud" : "local")) ?? null;
    }
    document.addEventListener("pointerdown", this.onDocPointer, true);
    document.addEventListener("keydown", this.onDocKey, true);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubPlan?.();
    this.unsubAccounts?.();
    this.unsubDataSource?.();
    document.removeEventListener("pointerdown", this.onDocPointer, true);
    document.removeEventListener("keydown", this.onDocKey, true);
  }

  private onDocPointer = (ev: Event) => {
    if (!this.open) return;
    if (!ev.composedPath().includes(this)) this.open = false;
  };
  private onDocKey = (ev: KeyboardEvent) => {
    if (this.open && ev.key === "Escape") this.open = false;
  };

  private active(): DesktopAccount | null {
    return this.view?.accounts.find((a) => a.active) ?? null;
  }

  private async run(kind: typeof this.busy, fn: () => Promise<{ ok: boolean; error?: string } | void>) {
    if (this.busy) return;
    this.busy = kind;
    this.msg = "";
    try {
      const r = await fn();
      if (r && !r.ok && r.error) this.msg = r.error;
      const desk = desktopAccounts();
      if (desk) this.view = await desk.list().catch(() => this.view);
    } catch (err) {
      this.msg = String(err instanceof Error ? err.message : err);
    } finally {
      this.busy = "";
    }
  }

  private switchTo(id: string) {
    const desk = desktopAccounts();
    if (!desk) return;
    void this.run(`switch:${id}`, async () => {
      const r = await desk.switchTo(id);
      await refreshPlan(this.client);
      return r;
    });
  }

  private add() {
    const desk = desktopAccounts();
    if (!desk) return;
    void this.run("add", async () => {
      const r = await desk.add();
      await refreshPlan(this.client);
      return r;
    });
  }

  private signOut() {
    const desk = desktopAccounts();
    const a = this.active();
    if (!desk || !a) return;
    void this.run("signout", async () => {
      const r = await desk.signOut(a.id);
      await refreshPlan(this.client);
      return r;
    });
  }

  private refresh() {
    void this.run("refresh", async () => {
      const { plan, error } = await refreshPlan(this.client);
      this.plan = plan;
      if (!error) this.msg = `Plan checked: ${plan?.name ?? "Free"}.`;
      return error ? { ok: false, error } : { ok: true };
    });
  }

  private renderAvatar(a: Pick<DesktopAccount, "avatarUrl" | "email" | "name"> | null, size: "sm" | "lg" = "sm"): TemplateResult {
    const label = (a?.name || a?.email || "").trim();
    const ch = label.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase();
    return html`<span class="av av--${size}" aria-hidden="true">
      ${a?.avatarUrl
        ? html`<img src=${a.avatarUrl} alt="" referrerpolicy="no-referrer" />`
        : ch
          ? html`<span class="av__ch">${ch}</span>`
          : html`<span class="av__icon">${icons.person}</span>`}
    </span>`;
  }

  /**
   * menu-up (sidebar footer): sidebars clip overflow, so the menu goes to the browser's top
   * layer (popover) and is placed above the avatar, clamped to the viewport.
   */
  protected updated(): void {
    if (!this.open || !this.menuUp) return;
    const menu = this.renderRoot.querySelector<HTMLElement>(".menu");
    const chip = this.renderRoot.querySelector<HTMLElement>(".chip");
    if (!menu || !chip) return;
    const pop = menu as HTMLElement & { showPopover?: () => void; matches(s: string): boolean };
    try {
      if (pop.showPopover && !pop.matches(":popover-open")) pop.showPopover();
    } catch {
      /* no popover support: stays in flow */
    }
    if (window.innerWidth <= 520) return;
    const r = chip.getBoundingClientRect();
    const w = Math.min(340, window.innerWidth - 24);
    menu.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - w - 12))}px`;
    menu.style.bottom = `${Math.max(12, window.innerHeight - r.top + 8)}px`;
  }

  private planName(raw: string | null | undefined): string {
    const v = (raw || "free").toLowerCase();
    return v.charAt(0).toUpperCase() + v.slice(1);
  }

  render(): TemplateResult {
    const desk = desktopAccounts();
    const act = this.active();
    const plan = this.plan;
    const planLabel = plan ? plan.name : "Checking";
    const premium = plan ? !plan.upgrade : false;
    const others = (this.view?.accounts ?? []).filter((a) => !a.active);
    return html`<div class="wrap">
      <button
        class="chip ${this.open ? "is-open" : ""} ${premium ? "is-premium" : ""}"
        data-testid="account-switcher-chip"
        aria-haspopup="menu"
        aria-expanded=${this.open ? "true" : "false"}
        title=${`${act?.email ? `Signed in as ${act.email}` : "Account"} · ${planLabel} plan`}
        @click=${() => (this.open = !this.open)}
      >
        ${this.renderAvatar(act)}
        ${this.variant === "topbar"
          ? html`<span class="chip__label">${act?.email ?? "Account"}</span>`
          : nothing}
        ${this.variant === "avatar"
          ? nothing
          : html`<span class="tier ${premium ? "tier--gold" : ""}" data-testid="account-switcher-tier">${planLabel}</span>`}
        ${this.variant === "topbar" ? html`<span class="chev">${icons.chevronDown}</span>` : nothing}
      </button>
      ${this.open
        ? html`<div
            class="menu"
            role="menu"
            aria-label="Account"
            data-testid="account-switcher-menu"
            popover=${this.menuUp ? "manual" : nothing}
          >
            <div class="head">
              ${this.renderAvatar(act, "lg")}
              <div class="who">
                <div class="name">${act?.name ?? (act ? act.email : "Not signed in")}</div>
                <div class="email">${act?.email ?? (desk ? "Add your InfiniBot account to use your plan here." : "This InfiniBot")}</div>
              </div>
            </div>
            <div class="plan" data-testid="account-switcher-plan" data-plan=${plan?.tier ?? "loading"}>
              <span class="plan__icon">${icons.crown}</span>
              <div class="plan__text">
                <div class="plan__name">InfiniBot <span class=${premium ? "gold" : ""}>${planLabel}</span></div>
                <div class="plan__src">${plan?.warn ?? (plan && plan.source !== "none" ? `From ${sourceLabel(plan.source)}` : "No paid plan on this account")}</div>
              </div>
            </div>
            ${others.length
              ? html`<div class="sect">Switch account</div>
                  ${others.map(
                    (a) => html`<button
                      class="item item--acct"
                      role="menuitem"
                      data-testid="account-switcher-account"
                      data-account-id=${a.id}
                      ?disabled=${Boolean(this.busy)}
                      @click=${() => this.switchTo(a.id)}
                    >
                      ${this.renderAvatar(a)}
                      <span class="item__main"><span class="item__email">${a.email ?? a.id}</span>${a.error ? html`<span class="item__err">${a.error}</span>` : nothing}</span>
                      <span class="tier tier--sm">${this.busy === `switch:${a.id}` ? "Switching" : this.planName(a.plan)}</span>
                    </button>`,
                  )}`
              : nothing}
            ${this.dataSource
              ? html`<div class="sect">Show</div>
                  <div class="seg" role="radiogroup" aria-label="Which InfiniBot to show" data-testid="data-source-switch">
                    <button role="radio" aria-checked=${this.dataSource === "local" ? "true" : "false"} class="seg__opt ${this.dataSource === "local" ? "is-on" : ""}" data-testid="data-source-local" @click=${() => this.pickDataSource("local")}>This computer</button>
                    <button role="radio" aria-checked=${this.dataSource === "cloud" ? "true" : "false"} class="seg__opt ${this.dataSource === "cloud" ? "is-on" : ""}" data-testid="data-source-cloud" @click=${() => this.pickDataSource("cloud")}>Cloud</button>
                  </div>
                  <p class="seg__note">${this.dataSource === "cloud"
                    ? "InfiniBot Cloud is open in its own window. This window always shows this computer's agents and chats."
                    : "Your agents and chats on this computer. Signing in never changes this."}</p>`
              : nothing}
            <div class="sep"></div>
            ${desk
              ? html`<button class="item" role="menuitem" data-testid="account-switcher-add" ?disabled=${Boolean(this.busy)} @click=${() => this.add()}>
                  <span class="item__icon">${icons.personPlus}</span><span>${this.busy === "add" ? "Finish signing in in the window that opened" : "Add account"}</span>
                </button>`
              : nothing}
            <button class="item" role="menuitem" data-testid="account-switcher-refresh" ?disabled=${Boolean(this.busy)} @click=${() => this.refresh()}>
              <span class="item__icon ${this.busy === "refresh" ? "spin" : ""}">${icons.refresh}</span><span>${this.busy === "refresh" ? "Checking your plan" : "Refresh plan"}</span>
            </button>
            ${desk && act
              ? html`<button class="item item--danger" role="menuitem" data-testid="account-switcher-signout" ?disabled=${Boolean(this.busy)} @click=${() => this.signOut()}>
                  <span class="item__icon">${icons.arrowLeft}</span><span>${this.busy === "signout" ? "Signing out" : `Sign out ${act.email ?? ""}`.trim()}</span>
                </button>`
              : nothing}
            ${this.msg ? html`<p class="msg" role="status">${this.msg}</p>` : nothing}
          </div>`
        : nothing}
    </div>`;
  }

  static styles = css`
    :host { display: inline-flex; position: relative; --gold: var(--glass-gold, var(--g-primary, #d4af37));
      font-family: var(--glass-font, var(--font-ui, "Inter", system-ui, -apple-system, "Segoe UI", sans-serif)); color: var(--text, #f4f1ea); }
    .wrap { position: relative; display: inline-flex; }
    .seg { display: flex; gap: 4px; margin: 2px 12px 4px; padding: 3px; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.1); background: rgba(255, 255, 255, 0.03); }
    .seg__opt { flex: 1; height: 30px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: 12.5px; cursor: pointer; opacity: 0.72; }
    .seg__opt:hover { opacity: 1; background: rgba(255, 255, 255, 0.05); }
    .seg__opt.is-on { opacity: 1; background: color-mix(in srgb, var(--gold) 18%, transparent); color: var(--gold); font-weight: 600; }
    .seg__note { margin: 0 14px 6px; font-size: 11.5px; line-height: 1.4; opacity: 0.62; }
    .chip { display: inline-flex; align-items: center; gap: 8px; height: 34px; padding: 0 10px 0 4px; border-radius: 999px; cursor: pointer;
      border: 1px solid rgba(255, 255, 255, 0.12); background: rgba(255, 255, 255, 0.04); color: inherit; font: inherit; font-size: 13px;
      transition: border-color 0.15s ease, background 0.15s ease; max-width: 280px; }
    .chip:hover, .chip.is-open { border-color: color-mix(in srgb, var(--gold) 45%, transparent); background: color-mix(in srgb, var(--gold) 8%, rgba(255,255,255,0.03)); }
    .chip:focus-visible, .item:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
    :host([variant="compact"]) .chip { padding: 0 8px 0 3px; gap: 6px; }
    :host([variant="avatar"]) .chip { padding: 2px; gap: 0; height: 32px; width: 32px; justify-content: center; }
    :host([variant="avatar"]) .chip.is-premium { border-color: transparent; background: linear-gradient(135deg, #f5d27a, var(--gold)); }
    :host([menu-up]) .menu { position: fixed; top: auto; bottom: 72px; right: auto; left: 12px; margin: 0; inset-block-start: auto; color: inherit; overflow: visible; }
    .chip__label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; color: var(--muted, #cfc8bb); }
    .chev { display: inline-flex; width: 14px; height: 14px; color: var(--muted, #b9b2a5); }
    .chev svg, .item__icon svg, .plan__icon svg, .av__icon svg { width: 100%; height: 100%; }
    .av { flex: none; display: inline-grid; place-items: center; border-radius: 50%; overflow: hidden; font-weight: 700;
      background: linear-gradient(135deg, color-mix(in srgb, var(--gold) 70%, #fff 0%), #6b4f12); color: #140e02; }
    .av--sm { width: 26px; height: 26px; font-size: 12px; }
    .av--lg { width: 40px; height: 40px; font-size: 16px; }
    .av img { width: 100%; height: 100%; object-fit: cover; }
    .av__icon { width: 60%; height: 60%; display: inline-flex; }
    .tier { flex: none; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; padding: 3px 8px; border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.14); color: var(--muted, #cfc8bb); }
    .tier--gold { color: #1d1200; border-color: transparent; background: linear-gradient(135deg, #f5d27a, var(--gold)); }
    .tier--sm { font-size: 10px; padding: 2px 7px; }
    .menu { position: absolute; top: calc(100% + 8px); right: 0; z-index: 1000; width: min(340px, calc(100vw - 24px)); padding: 10px;
      border-radius: 16px; border: 1px solid color-mix(in srgb, var(--gold) 26%, rgba(255,255,255,0.08));
      background: linear-gradient(160deg, color-mix(in srgb, var(--gold) 7%, #12100d), #0b0a09 70%);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.05); display: grid; gap: 4px;
      backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px); }
    .head { display: flex; align-items: center; gap: 12px; padding: 6px 6px 10px; }
    .who { min-width: 0; }
    .name { font-weight: 600; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .email { font-size: 12px; color: var(--muted, #b9b2a5); overflow: hidden; text-overflow: ellipsis; }
    .plan { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 12px;
      border: 1px solid color-mix(in srgb, var(--gold) 22%, transparent); background: color-mix(in srgb, var(--gold) 7%, transparent); }
    .plan__icon { width: 18px; height: 18px; color: var(--gold); display: inline-flex; flex: none; }
    .plan__name { font-weight: 600; font-size: 14px; }
    .plan__src { font-size: 12px; color: var(--muted, #b9b2a5); }
    .gold { background: linear-gradient(135deg, #f5d27a, var(--gold)); -webkit-background-clip: text; background-clip: text; color: transparent; }
    .sect { font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted, #8f887c); padding: 10px 8px 4px; }
    .sep { height: 1px; margin: 6px 4px; background: rgba(255, 255, 255, 0.07); }
    .item { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 40px; padding: 6px 10px; border: 0; border-radius: 10px;
      background: transparent; color: inherit; font: inherit; font-size: 13.5px; text-align: left; cursor: pointer; }
    .item:hover:not(:disabled) { background: rgba(255, 255, 255, 0.06); }
    .item:disabled { opacity: 0.55; cursor: default; }
    .item__icon { width: 16px; height: 16px; display: inline-flex; color: var(--muted, #cfc8bb); flex: none; }
    .item__main { display: grid; min-width: 0; flex: 1; }
    .item__email { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .item__err { font-size: 11px; color: #fcd34d; }
    .item--danger { color: #fca5a5; }
    .item--danger .item__icon { color: #fca5a5; }
    .msg { margin: 6px 8px 2px; font-size: 12px; color: var(--muted, #cfc8bb); }
    .spin { animation: spin 0.9s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (max-width: 520px) { .menu, :host([menu-up]) .menu { position: fixed; top: 56px; bottom: auto; right: 12px; left: 12px; width: auto; } }
  `;
}

function sourceLabel(src: string): string {
  switch (src) {
    case "account":
      return "your InfiniBot account";
    case "kv-licence":
      return "your KinglyVault sign-in";
    case "kv-plugins":
      return "your linked KinglyVault plan";
    case "owner":
      return "the owner licence";
    default:
      return "this InfiniBot";
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-account-switcher": AccountSwitcher;
  }
}
