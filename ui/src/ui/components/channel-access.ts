/**
 * Channel DM access — no CLI needed.
 *
 *   <channel-access-requests>   "Pending access requests": people who DMed one of
 *                               your bots (Discord, Telegram, Slack…) and are
 *                               waiting for you. Approve / Deny, with their
 *                               name, avatar and user id. Mounted on the
 *                               Channels page and at the top of the owner's chat.
 *   <channel-dm-access channel="discord">
 *                               Who may DM the bot: pairing / allowlist / open,
 *                               plain explanations, an allowlist editor (user ids
 *                               or usernames) and the people you already approved.
 *
 * RPCs: channels.pairing.list / approve / deny, channels.allowlist.get /
 * remove, channels.setup.save (dm policy + config allowFrom, hot-applied).
 * Live updates: channel.pairing.changed + approval.* events.
 */

import { LitElement, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { getGatewayClient, type GatewayBrowserClient } from "../gateway-client";
import { icons } from "../icons";
import {
  DM_POLICY_COPY,
  startCommunitySetupWithAgent as startCommunitySetup,
  type DmPolicy,
} from "./channel-access-model";

export { DM_POLICY_COPY } from "./channel-access-model";

function startCommunitySetupWithAgent(): void {
  startCommunitySetup({
    storage: sessionStorage,
    navigate: navigateInApp,
    dispatch: (name) => window.dispatchEvent(new CustomEvent(name)),
  });
}

export type PendingAccessRequest = {
  channel: string;
  channelLabel: string;
  id: string;
  code: string;
  name: string;
  tag?: string;
  avatarUrl?: string;
  createdAt: string;
  expiresAt: string;
  approvalId: string | null;
};

function navigateInApp(path: string): void {
  window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

function initials(name: string): string {
  const parts = name.replace(/^@/, "").split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

function ago(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const m = Math.round(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

const SHARED_STYLES = html`<style>
  .cax { border: 1px solid var(--gs-stroke, color-mix(in srgb, var(--g-primary, #d4af37) 22%, var(--border)));
    border-radius: 18px; padding: 14px 16px; margin: 0 0 16px;
    background: var(--gs-1, color-mix(in srgb, var(--panel) 80%, transparent)); backdrop-filter: var(--gs-blur, blur(18px)); }
  .cax-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
  .cax-head h3 { margin: 0; font-size: 15px; font-weight: 650; display: flex; align-items: center; gap: 8px; }
  .cax-badge { font-size: 11px; font-weight: 700; border-radius: 999px; padding: 2px 8px;
    background: color-mix(in srgb, var(--g-primary, #d4af37) 22%, transparent); color: var(--g-primary, #d4af37); }
  .cax-sub { margin: 2px 0 0; font-size: 12.5px; color: var(--muted); }
  .cax-row { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent); }
  .cax-row:first-of-type { border-top: none; }
  .cax-av { width: 40px; height: 40px; border-radius: 50%; flex: none; object-fit: cover; display: grid; place-items: center;
    font-weight: 700; font-size: 14px; background: color-mix(in srgb, #5865f2 40%, var(--panel)); color: #fff; }
  .cax-who { flex: 1; min-width: 0; }
  .cax-name { font-weight: 640; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .cax-meta { font-size: 12px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 4px 10px; }
  .cax-meta code { font-size: 11.5px; }
  .cax-actions { display: flex; gap: 8px; flex: none; }
  .cax-btn { min-height: 36px; padding: 0 14px; border-radius: 10px; font: inherit; font-size: 13px; font-weight: 650; cursor: pointer;
    border: 1px solid var(--gs-stroke, var(--border)); background: transparent; color: var(--text); display: inline-flex; align-items: center; gap: 6px; }
  .cax-btn--ok { background: var(--g-primary, #d4af37); color: #111; border-color: transparent; }
  .cax-btn:disabled { opacity: .55; cursor: default; }
  .cax-err { color: var(--danger, #f87171); font-size: 12.5px; margin-top: 6px; }
  .cax-done { color: var(--ok, #4ade80); font-size: 12.5px; margin-top: 6px; }
  @media (max-width: 560px) { .cax-row { flex-wrap: wrap; } .cax-actions { width: 100%; } .cax-actions .cax-btn { flex: 1; justify-content: center; } }
  .cda-pols { display: grid; gap: 8px; grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 8px 0 12px; }
  @media (max-width: 560px) { .cda-pols { grid-template-columns: 1fr; } }
  .cda-pol { text-align: left; border: 1px solid var(--gs-stroke, var(--border)); border-radius: 12px; padding: 10px 12px; cursor: pointer;
    background: color-mix(in srgb, #000 22%, var(--panel)); color: var(--text); font: inherit; }
  .cda-pol[aria-checked="true"] { border-color: var(--g-primary, #d4af37); box-shadow: 0 0 0 2px color-mix(in srgb, var(--g-primary, #d4af37) 25%, transparent); }
  .cda-pol b { display: block; font-size: 13px; margin-bottom: 3px; }
  .cda-pol span { font-size: 12px; color: var(--muted); line-height: 1.4; }
  .cda-label { font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin: 12px 0 6px; }
  .cda-chips { display: flex; flex-wrap: wrap; gap: 6px; }
  .cda-chip { display: inline-flex; align-items: center; gap: 6px; border-radius: 999px; padding: 4px 6px 4px 10px; font-size: 12.5px;
    border: 1px solid var(--gs-stroke, var(--border)); background: color-mix(in srgb, #000 20%, var(--panel)); }
  .cda-chip button { border: none; background: none; color: var(--muted); cursor: pointer; display: grid; padding: 2px; min-width: 24px; min-height: 24px; place-items: center; }
  .cda-add { display: flex; gap: 8px; margin-top: 8px; }
  .cda-add input { flex: 1; min-height: 36px; border-radius: 10px; border: 1px solid var(--gs-stroke, var(--border)); background: transparent;
    color: var(--text); padding: 0 10px; font: inherit; font-size: 13px; }
  .cda-link { margin-top: 14px; padding: 10px 12px; border-radius: 12px; font-size: 12.5px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap;
    background: color-mix(in srgb, #5865f2 14%, transparent); border: 1px solid color-mix(in srgb, #5865f2 35%, transparent); }
  .cda-link a, .cda-link button:not(.cax-btn) { color: var(--g-primary, #d4af37); font-weight: 650; background: none; border: none; cursor: pointer; font: inherit; padding: 0; text-decoration: underline; }
  .cda-muted { font-size: 12px; color: var(--muted); }
</style>`;

abstract class GatewayAware extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  protected unsub: (() => void) | null = null;
  protected retry: ReturnType<typeof setTimeout> | null = null;

  protected createRenderRoot(): HTMLElement | DocumentFragment {
    return this;
  }

  protected get gw(): GatewayBrowserClient | null {
    return this.client ?? getGatewayClient();
  }

  protected abstract reload(): Promise<void>;
  protected abstract wantsEvent(event: string): boolean;

  connectedCallback(): void {
    super.connectedCallback();
    void this.boot();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    this.unsub = null;
    if (this.retry) clearTimeout(this.retry);
  }

  private async boot(): Promise<void> {
    const gw = this.gw;
    if (!gw) {
      this.retry = setTimeout(() => void this.boot(), 800);
      return;
    }
    this.unsub ??= gw.subscribe((evt) => {
      if (this.wantsEvent(evt.event)) void this.reload();
    });
    await this.reload();
  }
}

/** One shared in-flight list per filter: several cards mount on one page. */
const inflight = new Map<string, { at: number; p: Promise<PendingAccessRequest[]> }>();
function listPending(gw: GatewayBrowserClient, channel: string): Promise<PendingAccessRequest[]> {
  const key = channel || "*";
  const hit = inflight.get(key);
  if (hit && Date.now() - hit.at < 1500) return hit.p;
  const p = gw
    .request<{ requests?: PendingAccessRequest[] }>("channels.pairing.list", channel ? { channel } : {})
    .then((res) => res.requests ?? []);
  inflight.set(key, { at: Date.now(), p });
  p.catch(() => inflight.delete(key));
  return p;
}
function invalidatePending(): void {
  inflight.clear();
}

@customElement("channel-access-requests")
export class ChannelAccessRequests extends GatewayAware {
  /** Restrict to one channel (e.g. "discord"); empty = every channel. */
  @property({ type: String }) channel = "";
  /** "page" shows an empty state; "chat" renders nothing when there are none. */
  @property({ type: String }) variant: "page" | "chat" = "page";

  @state() private requests: PendingAccessRequest[] = [];
  @state() private busy = new Set<string>();
  @state() private error: string | null = null;
  @state() private flash: string | null = null;
  @state() private loaded = false;

  protected wantsEvent(event: string): boolean {
    if (event === "channel.pairing.changed" || event === "approval.resolved") invalidatePending();
    return event === "channel.pairing.changed" || event === "approval.resolved";
  }

  async reload(): Promise<void> {
    const gw = this.gw;
    if (!gw) return;
    try {
      this.requests = await listPending(gw, this.channel);
      this.error = null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Older gateway: stay quiet in chat, explain on the page.
      this.error = /unknown method/i.test(msg) ? null : msg;
      this.requests = [];
    }
    this.loaded = true;
  }

  private async decide(r: PendingAccessRequest, action: "approve" | "deny"): Promise<void> {
    const gw = this.gw;
    if (!gw) return;
    const key = `${r.channel}:${r.code}`;
    this.busy = new Set([...this.busy, key]);
    this.error = null;
    try {
      const res = await gw.request<{ ok?: boolean; message?: string; error?: string }>(
        action === "approve" ? "channels.pairing.approve" : "channels.pairing.deny",
        { channel: r.channel, code: r.code },
      );
      if (res && res.ok === false) {
        this.error = res.message ?? res.error ?? "That didn't work.";
      } else {
        this.flash =
          action === "approve"
            ? `${r.name} can now message your agent on ${r.channelLabel}. They've been told.`
            : `Ignored ${r.name}.`;
      }
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    const next = new Set(this.busy);
    next.delete(key);
    this.busy = next;
    invalidatePending();
    await this.reload();
  }

  private renderRow(r: PendingAccessRequest): TemplateResult {
    const key = `${r.channel}:${r.code}`;
    const busy = this.busy.has(key);
    return html`<div class="cax-row" data-testid="channel-access-request" data-channel=${r.channel} data-user=${r.id}>
      ${r.avatarUrl
        ? html`<img class="cax-av" src=${r.avatarUrl} alt="" loading="lazy" referrerpolicy="no-referrer" />`
        : html`<span class="cax-av" aria-hidden="true">${initials(r.name)}</span>`}
      <div class="cax-who">
        <div class="cax-name">${r.name}</div>
        <div class="cax-meta">
          <span>${r.channelLabel} DM</span>
          <span>ID <code>${r.id}</code></span>
          ${r.tag && r.tag !== r.name ? html`<span>${r.tag}</span>` : nothing}
          <span>${ago(r.createdAt)}</span>
        </div>
      </div>
      <div class="cax-actions">
        <button class="cax-btn" type="button" ?disabled=${busy} @click=${() => void this.decide(r, "deny")}>Deny</button>
        <button class="cax-btn cax-btn--ok" type="button" ?disabled=${busy}
          data-testid="channel-access-approve" @click=${() => void this.decide(r, "approve")}>
          ${busy ? icons.loader : icons.check} Approve
        </button>
      </div>
    </div>`;
  }

  render(): TemplateResult | typeof nothing {
    if (this.variant === "chat" && this.requests.length === 0 && !this.flash) return nothing;
    if (this.variant === "page" && !this.loaded) return nothing;
    return html`${SHARED_STYLES}
      <section class="cax" data-testid="channel-access-requests" data-variant=${this.variant}>
        <div class="cax-head">
          <div>
            <h3>${icons.users} Pending access requests
              ${this.requests.length ? html`<span class="cax-badge">${this.requests.length}</span>` : nothing}</h3>
            <p class="cax-sub">People who DMed your bots and are waiting for you. Approve to let them talk to your agent.</p>
          </div>
        </div>
        ${this.requests.map((r) => this.renderRow(r))}
        ${this.requests.length === 0 && this.variant === "page"
          ? html`<div class="cda-muted">No one is waiting. When a stranger DMs your bot you'll see them here and on Telegram.</div>`
          : nothing}
        ${this.error ? html`<div class="cax-err" role="alert">${this.error}</div>` : nothing}
        ${this.flash ? html`<div class="cax-done" role="status">${this.flash}</div>` : nothing}
      </section>`;
  }
}

type AllowlistInfo = {
  dmPolicy: DmPolicy;
  configAllowFrom: string[];
  approved: string[];
};

@customElement("channel-dm-access")
export class ChannelDmAccess extends GatewayAware {
  @property({ type: String }) channel = "discord";
  /** Show the Community Manager cross-link (Discord). */
  @property({ type: Boolean, attribute: "show-community" }) showCommunity = false;

  @state() private info: AllowlistInfo | null = null;
  @state() private draft = "";
  @state() private saving = false;
  @state() private error: string | null = null;
  @state() private note: string | null = null;

  protected wantsEvent(event: string): boolean {
    return event === "channel.pairing.changed";
  }

  async reload(): Promise<void> {
    const gw = this.gw;
    if (!gw) return;
    try {
      const res = await gw.request<AllowlistInfo>("channels.allowlist.get", { channel: this.channel });
      this.info = {
        dmPolicy: (res.dmPolicy ?? "pairing") as DmPolicy,
        configAllowFrom: res.configAllowFrom ?? [],
        approved: res.approved ?? [],
      };
      this.error = null;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  /** Discord/Slack keep DM settings under `dm`; the rest at the top level. */
  private dmPatch(policy: DmPolicy, allowFrom: string[]): Record<string, unknown> {
    const list = policy === "open" ? Array.from(new Set([...allowFrom.filter((x) => x !== "*"), "*"])) : allowFrom.filter((x) => x !== "*");
    if (this.channel === "discord" || this.channel === "slack") {
      return { dm: { enabled: policy !== "disabled", policy, allowFrom: list } };
    }
    return { dmPolicy: policy, allowFrom: list };
  }

  private async save(policy: DmPolicy, allowFrom: string[], note: string): Promise<void> {
    const gw = this.gw;
    if (!gw) return;
    this.saving = true;
    this.error = null;
    try {
      const res = await gw.request<{ ok?: boolean; apply?: string }>("channels.setup.save", {
        channel: this.channel,
        patch: this.dmPatch(policy, allowFrom),
      });
      this.note = res.apply === "gateway-restart" ? `${note} Applies after a quick restart.` : note;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.error = msg;
    }
    this.saving = false;
    await this.reload();
  }

  private async removeApproved(entry: string): Promise<void> {
    const gw = this.gw;
    if (!gw) return;
    try {
      await gw.request("channels.allowlist.remove", { channel: this.channel, entry });
      this.note = `Removed ${entry}.`;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    await this.reload();
  }

  private addEntry(): void {
    const info = this.info;
    const raw = this.draft.trim().replace(/^<@!?(\d+)>$/, "$1");
    if (!info || !raw) return;
    const entries = raw.split(/[\s,]+/).filter(Boolean);
    const next = Array.from(new Set([...info.configAllowFrom.filter((x) => x !== "*"), ...entries]));
    this.draft = "";
    void this.save(info.dmPolicy, next, `Added ${entries.join(", ")}.`);
  }

  render(): TemplateResult {
    const info = this.info;
    const policy = info?.dmPolicy ?? "pairing";
    const listed = (info?.configAllowFrom ?? []).filter((x) => x !== "*");
    const label = this.channel === "discord" ? "Discord" : this.channel;
    return html`${SHARED_STYLES}
      <section class="cax" data-testid="channel-dm-access" data-channel=${this.channel}>
        <div class="cax-head">
          <div>
            <h3>${icons.messageSquare} Who can DM your agent on ${label}</h3>
            <p class="cax-sub">${label} as a messaging channel: people DM the bot (or @mention it) to talk to your agent.</p>
          </div>
        </div>
        <div class="cda-pols" role="radiogroup" aria-label="DM access policy">
          ${(Object.keys(DM_POLICY_COPY) as DmPolicy[]).map(
            (p) => html`<button type="button" class="cda-pol" role="radio" aria-checked=${p === policy ? "true" : "false"}
              data-policy=${p} ?disabled=${this.saving || !info}
              @click=${() => p !== policy && info && void this.save(p, listed, `DM access: ${DM_POLICY_COPY[p].title}.`)}>
              <b>${DM_POLICY_COPY[p].title}</b><span>${DM_POLICY_COPY[p].body}</span>
            </button>`,
          )}
        </div>

        <div class="cda-label">Allowlist (user ids or usernames)</div>
        <div class="cda-chips" data-testid="dm-allowlist">
          ${listed.length
            ? listed.map(
                (e) => html`<span class="cda-chip">${e}<button type="button" aria-label=${`Remove ${e}`}
                  @click=${() => info && void this.save(policy, listed.filter((x) => x !== e), `Removed ${e}.`)}>${icons.x}</button></span>`,
              )
            : html`<span class="cda-muted">Nobody yet.</span>`}
        </div>
        <div class="cda-add">
          <input type="text" .value=${this.draft} placeholder=${this.channel === "discord" ? "Discord user id (e.g. 110000000000000003) or username" : "User id or username"}
            aria-label="Add to allowlist" @input=${(e: Event) => (this.draft = (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.addEntry()} />
          <button class="cax-btn" type="button" ?disabled=${this.saving || !this.draft.trim()} @click=${() => this.addEntry()}>${icons.plus} Add</button>
        </div>
        ${this.channel === "discord"
          ? html`<div class="cda-muted" style="margin-top:6px">Find a user id: Discord › Settings › Advanced › Developer Mode on, then right-click the person › Copy User ID.</div>`
          : nothing}

        <div class="cda-label">Approved from requests</div>
        <div class="cda-chips" data-testid="dm-approved">
          ${(info?.approved ?? []).length
            ? (info?.approved ?? []).map(
                (e) => html`<span class="cda-chip">${e}<button type="button" aria-label=${`Remove ${e}`}
                  @click=${() => void this.removeApproved(e)}>${icons.x}</button></span>`,
              )
            : html`<span class="cda-muted">No one approved yet.</span>`}
        </div>

        ${this.error ? html`<div class="cax-err" role="alert">${this.error}</div>` : nothing}
        ${this.note && !this.error ? html`<div class="cax-done" role="status">${this.note}</div>` : nothing}

        ${this.channel === "discord" && this.showCommunity
          ? html`<div class="cda-link" data-testid="dm-community-link">
              ${icons.community}
              <span>Want the bot to run your <b>server</b> too: welcome flows, roles, moderation, signals? That's
                <button type="button" @click=${() => navigateInApp("/community")}>Discord community management</button>,
                set up with the Community Manager plugin.</span>
              <button type="button" class="cax-btn cax-btn--ok" data-testid="dm-community-agent"
                @click=${() => startCommunitySetupWithAgent()}>${icons.bot} Set it up with my agent</button>
            </div>`
          : nothing}
      </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "channel-access-requests": ChannelAccessRequests;
    "channel-dm-access": ChannelDmAccess;
  }
}
