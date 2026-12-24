/**
 * <channels-setup-hub> — every messaging channel this gateway can run (also
 * the ones whose plugin is turned off) as compact tiles, each opening the
 * full <channel-setup-sheet>. Used on the Channels page and on the
 * Connections (API keys) page, local and Cloud alike.
 *
 * Any card can open the sheet with:
 *   window.dispatchEvent(new CustomEvent("ib:channel-setup-open", { detail: { channel: "discord" } }))
 *
 * Events (bubbling, composed): channel-setup-saved {entry} after a save.
 */
import { LitElement, html, nothing, render, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { getGatewayClient, type GatewayBrowserClient } from "../gateway-client";
import { icons } from "../icons";
import { renderChannelLogo } from "../views/channels.logos";
import { guideFor } from "../views/channels.setup-guides";
import { type ChannelSetupEntry, connectionTone, TONE_LABEL } from "../views/channels.setup-model";
import "./channel-setup-sheet";

export const CHANNEL_SETUP_OPEN_EVENT = "ib:channel-setup-open";

/** `?add=<channel>` on the current URL (lower-case id), else null. */
export function channelFromAddParam(search = typeof window === "undefined" ? "" : window.location.search): string | null {
  try {
    const v = new URLSearchParams(search).get("add");
    return v && /^[a-z0-9-]{2,32}$/i.test(v) && v.toLowerCase() !== "gmail" ? v.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function openChannelSetup(channel: string): void {
  window.dispatchEvent(new CustomEvent(CHANNEL_SETUP_OPEN_EVENT, { detail: { channel } }));
}

@customElement("channels-setup-hub")
export class ChannelsSetupHub extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  /** "channels" (Channels page) or "connections" (API keys / Connections page). */
  @property({ type: String }) variant: "channels" | "connections" = "channels";
  /** Channel ids whose tile is hidden (plan-locked on Cloud, etc.). */
  @property({ attribute: false }) excludeIds: string[] = [];

  @state() private entries: ChannelSetupEntry[] | null = null;
  @state() private error: string | null = null;
  @state() private openId: string | null = null;
  @state() private showOff = false;

  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The open sheet is mounted at <body> level, not inside this page: page
   * views form their own stacking context, so a sibling like the Channels /
   * Inbox sub-tabs (z-index 2) painted over a sheet nested in here.
   */
  private portal: HTMLDivElement | null = null;

  protected createRenderRoot(): HTMLElement | DocumentFragment {
    return this;
  }

  private get gw(): GatewayBrowserClient | null {
    return this.client ?? getGatewayClient();
  }

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(CHANNEL_SETUP_OPEN_EVENT, this.onOpen as EventListener);
    // Deep link from a chat setup card / docs: /channels?add=discord opens that
    // channel's sheet straight away (it used to land on the page and stop).
    const add = channelFromAddParam();
    if (add && this.variant === "channels") this.openId = add;
    void this.reload();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(CHANNEL_SETUP_OPEN_EVENT, this.onOpen as EventListener);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.unmountSheet();
  }

  protected updated(): void {
    this.renderSheet();
  }

  private unmountSheet(): void {
    if (!this.portal) return;
    render(nothing, this.portal);
    this.portal.remove();
    this.portal = null;
  }

  private renderSheet(): void {
    if (!this.openId) {
      this.unmountSheet();
      return;
    }
    if (!this.portal) {
      this.portal = document.createElement("div");
      this.portal.dataset.channelSetupPortal = "";
      document.body.appendChild(this.portal);
    }
    render(
      html`<channel-setup-sheet
        .client=${this.gw}
        channel=${this.openId}
        @channel-setup-close=${() => {
          this.openId = null;
          void this.reload();
        }}
        @channel-setup-saved=${() => void this.reload()}
      ></channel-setup-sheet>`,
      this.portal,
      { host: this },
    );
  }

  private onOpen = (e: CustomEvent<{ channel?: string }>) => {
    const id = e.detail?.channel;
    if (id) this.openId = id;
  };

  async reload(): Promise<void> {
    const gw = this.gw;
    if (!gw) {
      // The app client connects a moment after first paint.
      this.retryTimer = setTimeout(() => void this.reload(), 800);
      return;
    }
    try {
      const res = await gw.request<{ channels: ChannelSetupEntry[] }>("channels.setup.list", {});
      this.entries = res.channels ?? [];
      this.error = null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Older gateway without channels.setup.*: say so plainly.
      this.error = /unknown method|not found/i.test(msg)
        ? "This gateway is older than the channel setup screen. Update or restart it to configure channels here."
        : msg;
      if (/not connected/i.test(msg)) this.retryTimer = setTimeout(() => void this.reload(), 1500);
    }
  }

  render(): TemplateResult {
    const list = (this.entries ?? []).filter((e) => !this.excludeIds.includes(e.id));
    const on = list.filter((e) => e.pluginEnabled);
    const off = list.filter((e) => !e.pluginEnabled);
    const title = this.variant === "connections" ? "Messaging channels" : "Set up a channel";
    const sub =
      this.variant === "connections"
        ? "Bot tokens and credentials for every chat app your agents talk through. Secrets stay on the gateway, masked."
        : "Every channel this InfiniBot can run. Enter credentials, test them and apply without editing config.";
    return html`
      <style>
        .csh { margin: 0 0 18px; border: 1px solid var(--gs-stroke, color-mix(in srgb, var(--g-primary, #d4af37) 18%, var(--border))); border-radius: 18px;
          padding: 16px; background: var(--gs-1, color-mix(in srgb, var(--panel) 76%, transparent)); backdrop-filter: var(--gs-blur, blur(20px)); }
        .csh-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
        .csh-head h3 { margin: 0; font-size: 15px; font-weight: 650; }
        .csh-head p { margin: 3px 0 0; font-size: 12.5px; color: var(--muted); max-width: 640px; }
        .csh-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
        .csh-tile { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 13px; cursor: pointer; text-align: left; font: inherit;
          border: 1px solid var(--gs-stroke, var(--border)); background: color-mix(in srgb, #000 30%, var(--panel)); color: var(--text); min-height: 56px; }
        .csh-tile:hover, .csh-tile:focus-visible { border-color: var(--gs-stroke-strong, var(--g-primary)); outline: none;
          box-shadow: 0 0 0 3px color-mix(in srgb, var(--g-primary, #d4af37) 12%, transparent); }
        .csh-tile__text { flex: 1; min-width: 0; }
        .csh-tile__name { font-size: 13.5px; font-weight: 620; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .csh-tile__state { font-size: 11.5px; color: var(--muted); display: flex; align-items: center; gap: 5px; }
        .csh-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); flex: none; }
        .csh-tile[data-tone="connected"] .csh-dot { background: var(--ok, #4ade80); box-shadow: 0 0 6px var(--ok, #4ade80); }
        .csh-tile[data-tone="error"] .csh-dot { background: var(--danger, #f87171); }
        .csh-tile[data-tone="pending"] .csh-dot, .csh-tile[data-tone="unconfigured"] .csh-dot { background: var(--g-primary, #d4af37); }
        .csh-tile__go { color: var(--g-primary, #d4af37); flex: none; display: grid; }
        .csh-more { margin-top: 10px; display: inline-flex; align-items: center; gap: 6px; background: none; border: none; color: var(--g-primary, #d4af37);
          font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; padding: 6px 0; min-height: 36px; }
        .csh-err { font-size: 13px; color: var(--danger, #f87171); display: flex; gap: 8px; align-items: center; }
        .csh-sub { font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin: 14px 0 8px; }
        @media (max-width: 640px) { .csh { padding: 12px; border-radius: 14px; } .csh-grid { grid-template-columns: 1fr 1fr; gap: 8px; }
          .csh-tile { padding: 9px 10px; gap: 8px; } .csh-tile__go { display: none; } }
      </style>
      <section class="csh" data-testid="channels-setup-hub" data-variant=${this.variant} data-ib-target=${`control:${this.variant}/channel-setup`}>
        <div class="csh-head">
          <div><h3>${title}</h3><p>${sub}</p></div>
          <span class="chs-muted" style="font-size:12px;color:var(--muted)">${on.length} on · ${off.length} available</span>
        </div>
        ${this.error ? html`<div class="csh-err" role="alert">${icons.alertCircle} ${this.error}</div>` : nothing}
        ${!this.entries && !this.error ? html`<div class="csh-tile__state">${icons.loader} Loading channels…</div>` : nothing}
        ${on.length ? html`<div class="csh-grid">${on.map((e) => this.renderTile(e))}</div>` : nothing}
        ${off.length
          ? html`
              ${this.variant === "connections" || this.showOff || on.length === 0
                ? html`<div class="csh-sub">Installed, turned off</div><div class="csh-grid">${off.map((e) => this.renderTile(e))}</div>`
                : html`<button class="csh-more" type="button" @click=${() => (this.showOff = true)}>${icons.plus} ${off.length} more channels: Slack, Signal, Teams…</button>`}
            `
          : nothing}
      </section>
    `;
  }

  private renderTile(e: ChannelSetupEntry): TemplateResult {
    const tone = connectionTone(e);
    const g = guideFor(e.id, e.label);
    return html`<button class="csh-tile" type="button" data-tone=${tone} data-channel=${e.id}
      aria-label=${`Set up ${e.label}: ${TONE_LABEL[tone]}`} @click=${() => (this.openId = e.id)}>
      ${renderChannelLogo(e.id, 32)}
      <span class="csh-tile__text">
        <span class="csh-tile__name">${e.label}</span>
        <span class="csh-tile__state"><span class="csh-dot"></span>${e.pluginEnabled ? TONE_LABEL[tone] : g.tagline}</span>
      </span>
      <span class="csh-tile__go">${icons.chevronRight}</span>
    </button>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "channels-setup-hub": ChannelsSetupHub;
  }
}
