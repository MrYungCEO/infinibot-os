/**
 * <channel-setup-sheet> — full setup for one messaging channel, opened from
 * the Channels page and the Connections (API keys) page.
 *
 *   Setup tab        step-by-step help + links, the essential fields (masked
 *                    secrets), Discord invite-link generator
 *   All settings     every option the channel's plugin supports, rendered from
 *                    its live config schema
 *   Footer           Test connection (probes the UNSAVED draft), Save & apply
 *                    (restarts only this channel), Ask AI, Guided walkthrough
 *
 * Secrets: saved secrets arrive as the redaction sentinel and are shown as
 * "Saved"; typed values live only in this element's draft until Save and are
 * dropped right after. Nothing secret is ever put in the Ask AI prompt.
 *
 * Events (bubbling, composed):
 *   channel-setup-close             the user closed the sheet
 *   channel-setup-saved {entry}     after a successful save
 *
 * Light DOM on purpose: the shared config-form renderer is styled globally.
 */
import "./channel-access";
import { LitElement, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import type { GatewayBrowserClient } from "../gateway";
import { icons } from "../icons";
import type { ConfigUiHints } from "../types";
import { analyzeConfigSchema, renderNode } from "../views/config-form";
import { renderChannelLogo } from "../views/channels.logos";
import {
  buildDiscordInviteUrl,
  DISCORD_DEFAULT_PERMISSION_KEYS,
  DISCORD_PERMISSIONS,
  discordClientIdFromToken,
  guideFor,
  type ChannelSetupGuide,
  type SetupField,
} from "../views/channels.setup-guides";
import {
  buildAskAiPrompt,
  type ChannelSaveResult,
  type ChannelSetupDescribe,
  type ChannelSetupEntry,
  type ChannelTestResult,
  connectionTone,
  diffMergePatch,
  fieldVisible,
  formatList,
  getPath,
  isSecretSaved,
  missingRequired,
  normalizeDraft,
  parseList,
  REDACTED_SENTINEL,
  scopeFieldsToAccount,
  setPath,
  shapeWarning,
  TONE_LABEL,
} from "../views/channels.setup-model";
import { channelSetupStyles } from "./channel-setup-sheet.styles";

type Tab = "setup" | "all";
type Json = Record<string, unknown>;

@customElement("channel-setup-sheet")
export class ChannelSetupSheet extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property({ type: String }) channel = "";
  /** Rendered inline (no overlay), e.g. inside a page section. */
  @property({ type: Boolean }) inline = false;
  /**
   * Edit one named account instead of the channel's top level: the Setup
   * tab's fields write to `accounts.<account>.*` and Test probes that
   * account. Empty = top level (Channels / Connections pages).
   */
  @property({ type: String }) account = "";

  @state() private data: ChannelSetupDescribe | null = null;
  @state() private loadError: string | null = null;
  @state() private draft: Json = {};
  @state() private tab: Tab = "setup";
  @state() private testing = false;
  @state() private test: ChannelTestResult | null = null;
  @state() private saving = false;
  @state() private saveNote: { tone: "ok" | "warn" | "error"; text: string } | null = null;
  @state() private saveIssues: Array<{ path: string; message: string }> = [];
  @state() private revealed = new Set<string>();
  @state() private invite = { clientId: "", guildId: "", perms: [...DISCORD_DEFAULT_PERMISSION_KEYS] };
  @state() private copied = false;

  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFocus: Element | null = null;

  protected createRenderRoot(): HTMLElement | DocumentFragment {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.lastFocus = document.activeElement;
    window.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKey);
    if (this.pollTimer) clearTimeout(this.pollTimer);
    // Typed secrets never outlive the sheet.
    this.draft = {};
    if (!this.inline) (this.lastFocus as HTMLElement | null)?.focus?.();
  }

  protected updated(changed: Map<string, unknown>): void {
    if ((changed.has("channel") || changed.has("client") || changed.has("account")) && this.channel && this.client) {
      void this.load();
    }
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !this.inline) this.close();
  };

  private get guide(): ChannelSetupGuide {
    const g = guideFor(this.channel, this.data?.label);
    return this.account ? { ...g, fields: scopeFieldsToAccount(g.fields, this.account) } : g;
  }

  private get tokenPath(): string {
    return this.account ? `accounts.${this.account}.token` : "token";
  }

  private get dirtyPatch(): Json | null {
    if (!this.data) return null;
    return diffMergePatch(this.data.value, normalizeDraft(this.draft, this.guide.fields));
  }

  async load(): Promise<void> {
    if (!this.client || !this.channel) return;
    this.loadError = null;
    try {
      const res = await this.client.request<ChannelSetupDescribe>("channels.setup.describe", {
        channel: this.channel,
      });
      this.data = res;
      this.draft = structuredClone(res.value ?? {});
      if (this.channel === "discord") this.syncInviteFromToken();
    } catch (err) {
      this.loadError = errorMessage(err);
    }
  }

  private async refreshStatus(): Promise<void> {
    if (!this.client || !this.data) return;
    try {
      const res = await this.client.request<ChannelSetupDescribe>("channels.setup.describe", {
        channel: this.channel,
      });
      // Keep the user's draft; refresh status + saved value baseline.
      this.data = res;
    } catch {
      /* gateway reloading: next poll */
    }
  }

  private pollAfterSave(tries = 10): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (tries <= 0) return;
    this.pollTimer = setTimeout(async () => {
      await this.refreshStatus();
      const tone = connectionTone(this.data);
      if (tone !== "connected" && tone !== "error") this.pollAfterSave(tries - 1);
      else if (tone === "connected") this.saveNote = { tone: "ok", text: `${this.data?.label ?? this.channel} is connected.` };
    }, 1500);
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("channel-setup-close", { bubbles: true, composed: true }));
  }

  private setField(path: string, value: unknown): void {
    this.draft = setPath(this.draft, path, value);
    this.saveNote = null;
    if (this.channel === "discord" && path === this.tokenPath) this.syncInviteFromToken();
  }

  private syncInviteFromToken(): void {
    const token = getPath(this.draft, this.tokenPath);
    if (typeof token === "string" && token !== REDACTED_SENTINEL) {
      const id = discordClientIdFromToken(token);
      if (id && !this.invite.clientId) this.invite = { ...this.invite, clientId: id };
    }
  }

  // ── actions ──────────────────────────────────────────────────────────────

  private async runTest(): Promise<void> {
    if (!this.client) return;
    this.testing = true;
    this.test = null;
    try {
      this.test = await this.client.request<ChannelTestResult>("channels.setup.test", {
        channel: this.channel,
        draft: this.dirtyPatch ?? {},
        ...(this.account ? { accountId: this.account } : {}),
      });
      const appId = (this.test.details?.applicationId as string | undefined) ?? null;
      if (this.channel === "discord" && appId && !this.invite.clientId) {
        this.invite = { ...this.invite, clientId: appId };
      }
    } catch (err) {
      this.test = {
        ok: false,
        configured: false,
        accountId: this.account || "default",
        error: errorMessage(err),
        hint: null,
        status: null,
        elapsedMs: 0,
        identity: null,
        details: null,
      };
    } finally {
      this.testing = false;
    }
  }

  private async save(opts: { enable?: boolean; channelEnabled?: boolean } = {}): Promise<void> {
    if (!this.client || !this.data) return;
    let patch = this.dirtyPatch ?? {};
    if (opts.channelEnabled !== undefined) {
      // Account mode switches only that account; otherwise the whole channel.
      patch = this.account
        ? setPath(patch, `accounts.${this.account}.enabled`, opts.channelEnabled)
        : { ...patch, enabled: opts.channelEnabled };
    }
    const enable = opts.enable ?? (!this.data.pluginEnabled && opts.channelEnabled !== false);
    this.saving = true;
    this.saveNote = null;
    this.saveIssues = [];
    try {
      const res = await this.client.request<ChannelSaveResult>("channels.setup.save", {
        channel: this.channel,
        patch,
        enable,
      });
      const label = this.data.label;
      if (!res.changed) {
        this.saveNote = { tone: "ok", text: "Nothing changed." };
      } else if (res.apply === "channel-restart") {
        this.saveNote = { tone: "ok", text: `Saved. Reconnecting ${label} (only this channel restarts)…` };
        this.pollAfterSave();
      } else if (res.apply === "gateway-restart") {
        this.saveNote = {
          tone: "warn",
          text: `Saved. The gateway is reloading once to load ${label}; this page reconnects by itself.`,
        };
        this.pollAfterSave(20);
      } else if (res.apply === "saved-only") {
        this.saveNote = {
          tone: "warn",
          text: "Saved. Live reload is off on this gateway (gateway.reload.mode), so restart it to apply.",
        };
      } else {
        this.saveNote = { tone: "ok", text: "Saved." };
      }
      // Fresh baseline (secrets come back as the sentinel; typed values dropped).
      this.revealed = new Set();
      await this.load();
      if (res.entry) {
        this.dispatchEvent(
          new CustomEvent("channel-setup-saved", { detail: { entry: res.entry }, bubbles: true, composed: true }),
        );
      }
    } catch (err) {
      const details = (err as { details?: { issues?: Array<{ path: string; message: string }> } })?.details;
      this.saveIssues = details?.issues ?? [];
      this.saveNote = { tone: "error", text: errorMessage(err) };
    } finally {
      this.saving = false;
    }
  }

  private async reconnect(): Promise<void> {
    if (!this.client) return;
    this.saveNote = { tone: "ok", text: `Reconnecting ${this.data?.label ?? this.channel}…` };
    try {
      await this.client.request("channels.setup.restart", {
        channel: this.channel,
        ...(this.account ? { accountId: this.account } : {}),
      });
      this.pollAfterSave();
    } catch (err) {
      this.saveNote = { tone: "error", text: errorMessage(err) };
    }
  }

  private askAi(): void {
    const prompt = buildAskAiPrompt({
      label: this.data?.label ?? this.guide.title,
      id: this.channel,
      entry: this.data,
      test: this.test,
      guideId: this.guide.guideId,
    });
    try {
      sessionStorage.setItem("ib:webchat-prefill", JSON.stringify({ text: prompt, at: Date.now() }));
    } catch {
      /* storage blocked */
    }
    const app = document.querySelector("infinibot-app") as unknown as { setTab?: (t: string) => void } | null;
    app?.setTab?.("webchat");
    window.dispatchEvent(new CustomEvent("ib:webchat-prefill"));
    this.close();
  }

  private async startGuide(): Promise<void> {
    if (!this.client || !this.guide.guideId) return;
    try {
      await this.client.request("guides.start", { guideId: this.guide.guideId });
      this.close();
    } catch (err) {
      this.saveNote = { tone: "error", text: errorMessage(err) };
    }
  }

  // ── render ───────────────────────────────────────────────────────────────

  render(): TemplateResult {
    const body = this.renderBody();
    if (this.inline) return html`${channelSetupStyles}<div class="chs chs--inline">${body}</div>`;
    return html`
      ${channelSetupStyles}
      <div class="chs-backdrop" @click=${() => this.close()}></div>
      <section
        class="chs"
        role="dialog"
        aria-modal="true"
        aria-labelledby="chs-title"
        data-testid="channel-setup-sheet"
        data-channel=${this.channel}
      >
        ${body}
      </section>
    `;
  }

  private renderBody(): TemplateResult {
    const d = this.data;
    const g = this.guide;
    const tone = connectionTone(d);
    return html`
      <header class="chs-head">
        <div class="chs-logo">${renderChannelLogo(this.channel, 40)}</div>
        <div class="chs-head__text">
          <h2 id="chs-title">${d?.label ?? g.title} setup</h2>
          <p>${g.tagline}</p>
        </div>
        <span class="chs-pill chs-pill--${tone}" data-testid="channel-setup-status">
          <span class="chs-dot"></span>${TONE_LABEL[tone]}
        </span>
        ${this.inline
          ? nothing
          : html`<button class="chs-icon-btn" type="button" aria-label="Close" @click=${() => this.close()}>${icons.x}</button>`}
      </header>

      ${this.loadError
        ? html`<div class="chs-callout chs-callout--error" role="alert">
            ${icons.alertCircle}<span>${this.loadError}</span>
            <button class="chs-btn" type="button" @click=${() => this.load()}>Retry</button>
          </div>`
        : nothing}
      ${!d && !this.loadError ? html`<div class="chs-skeleton" role="status" aria-label="Loading"><span></span><span></span><span></span></div>` : nothing}
      ${d ? this.renderLoaded(d) : nothing}
    `;
  }

  private renderLoaded(d: ChannelSetupDescribe): TemplateResult {
    const g = this.guide;
    return html`
      ${this.renderEnableRow(d)}
      <nav class="chs-tabs" role="tablist" aria-label="Setup sections">
        ${(["setup", "all"] as Tab[]).map(
          (t) => html`<button
            role="tab"
            type="button"
            class="chs-tab ${this.tab === t ? "is-active" : ""}"
            aria-selected=${this.tab === t ? "true" : "false"}
            @click=${() => (this.tab = t)}
          >${t === "setup" ? "Setup" : "All settings"}</button>`,
        )}
      </nav>
      <div class="chs-scroll">
        ${this.tab === "setup" ? this.renderSetupTab(d, g) : this.renderAllTab(d)}
      </div>
      ${this.renderFooter(d)}
    `;
  }

  private renderEnableRow(d: ChannelSetupDescribe): TemplateResult {
    if (!d.pluginEnabled) {
      return html`<div class="chs-callout chs-callout--warn" data-testid="channel-setup-off">
        ${icons.plug}
        <span><b>${d.label} is installed but turned off.</b> Fill in the settings and click <b>Save &amp; turn on</b>:
        the gateway reloads once to load it (about 10 seconds). After that, saves only reconnect ${d.label}.</span>
      </div>`;
    }
    const enabled = this.account
      ? d.channelEnabled && getPath(d.value, `accounts.${this.account}.enabled`) !== false
      : d.channelEnabled;
    return html`<div class="chs-enable">
      <label class="chs-switch">
        <input
          type="checkbox"
          .checked=${enabled}
          ?disabled=${this.saving}
          @change=${(e: Event) => void this.save({ channelEnabled: (e.target as HTMLInputElement).checked })}
        />
        <span class="chs-switch__track"><span class="chs-switch__thumb"></span></span>
        <span>${enabled ? "Enabled" : "Disabled"}${this.account ? html` <span class="chs-muted">(account ${this.account})</span>` : nothing}</span>
      </label>
      <span class="chs-muted">${d.status.lastError ? html`<span class="chs-err-inline">${d.status.lastError}</span>` : d.status.configured ? "Credentials found" : "No credentials yet"}</span>
      ${d.loaded
        ? html`<button class="chs-btn chs-btn--ghost" type="button" @click=${() => this.reconnect()}>${icons.refresh} Reconnect</button>`
        : nothing}
    </div>`;
  }

  private renderSetupTab(d: ChannelSetupDescribe, g: ChannelSetupGuide): TemplateResult {
    const fields = g.fields.filter((f) => fieldVisible(f, this.draft));
    const missing = missingRequired(g.fields, this.draft);
    const envSet = d.env.filter((e) => e.set);
    return html`
      ${g.loginNote ? html`<div class="chs-callout">${icons.smartphone}<span>${g.loginNote}</span></div>` : nothing}
      <ol class="chs-steps" data-testid="channel-setup-steps">
        ${g.steps.map(
          (s, i) => html`<li>
            <span class="chs-step__n">${i + 1}</span>
            <div>
              <div class="chs-step__t">${s.title}</div>
              <div class="chs-step__b">${s.body}</div>
              ${s.link
                ? html`<a class="chs-link" href=${s.link.href} target="_blank" rel="noopener noreferrer">${s.link.label} ${icons.externalLink}</a>`
                : nothing}
            </div>
          </li>`,
        )}
      </ol>

      ${this.channel === "discord" ? this.renderDiscordInvite() : nothing}
      ${this.channel === "discord"
        ? html`<channel-access-requests channel="discord" variant="chat"></channel-access-requests>
            <channel-dm-access channel="discord" .showCommunity=${!this.inline}></channel-dm-access>`
        : nothing}

      ${fields.length
        ? html`<div class="chs-section-title">Credentials &amp; access</div>
            <div class="chs-fields">${fields.map((f) => this.renderField(f))}</div>`
        : html`<div class="chs-muted">This channel's options are all under <b>All settings</b>.</div>`}
      ${envSet.length
        ? html`<div class="chs-callout">${icons.key}<span>Also reading ${envSet.map((e) => html`<code>${e.name}</code> `)} from this machine's environment. A value saved here takes priority.</span></div>`
        : nothing}
      ${missing.length
        ? html`<div class="chs-muted chs-missing">Still needed: ${missing.map((f) => f.label).join(", ")}</div>`
        : nothing}

      <div class="chs-links">
        ${g.links.map(
          (l) => html`<a class="chs-link" href=${l.href} target="_blank" rel="noopener noreferrer">${icons.book} ${l.label}</a>`,
        )}
        ${d.docsPath
          ? html`<a class="chs-link" href=${`https://docs.infinibot.ai${d.docsPath}`} target="_blank" rel="noopener noreferrer">${icons.docs} InfiniBot docs</a>`
          : nothing}
      </div>
    `;
  }

  private renderField(f: SetupField): TemplateResult {
    const id = `chs-${this.channel}-${f.path.replace(/\./g, "-")}`;
    const value = getPath(this.draft, f.path);
    const warning = shapeWarning(f, value);
    const label = html`<label class="chs-label" for=${id}>${f.label}${f.required ? html`<span class="chs-req" aria-hidden="true">*</span>` : nothing}</label>`;
    const help = f.help ? html`<div class="chs-help">${f.help}</div>` : nothing;
    if (f.kind === "toggle") {
      return html`<div class="chs-field chs-field--toggle">
        <label class="chs-switch" for=${id}>
          <input id=${id} type="checkbox" .checked=${value === true} @change=${(e: Event) => this.setField(f.path, (e.target as HTMLInputElement).checked)} />
          <span class="chs-switch__track"><span class="chs-switch__thumb"></span></span>
          <span>${f.label}</span>
        </label>${help}
      </div>`;
    }
    if (f.kind === "select") {
      return html`<div class="chs-field">${label}
        <select id=${id} class="chs-input" .value=${typeof value === "string" ? value : ""} @change=${(e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          this.setField(f.path, v || undefined);
        }}>
          <option value="" ?selected=${!value}>Default</option>
          ${(f.options ?? []).map((o) => html`<option value=${o.value} ?selected=${value === o.value}>${o.label}</option>`)}
        </select>${help}
      </div>`;
    }
    if (f.kind === "list") {
      return html`<div class="chs-field">${label}
        <textarea id=${id} class="chs-input chs-input--area" rows="2" placeholder=${f.placeholder ?? ""}
          .value=${formatList(value)}
          @change=${(e: Event) => {
            const list = parseList((e.target as HTMLTextAreaElement).value);
            this.setField(f.path, list.length ? list : undefined);
          }}></textarea>${help}
      </div>`;
    }
    if (f.kind === "secret" || f.kind === "secret-text") {
      const saved = isSecretSaved(this.draft, f.path);
      const shown = this.revealed.has(f.path);
      const typed = !saved && typeof value === "string" ? value : "";
      const placeholder = saved ? "Saved. Type to replace" : (f.placeholder ?? "");
      const onInput = (e: Event) => {
        const raw = (e.target as HTMLInputElement | HTMLTextAreaElement).value;
        if (raw === "") {
          // Empty means "keep what's saved" (the sentinel) or nothing.
          const original = getPath(this.data?.value, f.path);
          this.setField(f.path, original === REDACTED_SENTINEL ? REDACTED_SENTINEL : undefined);
        } else this.setField(f.path, raw);
      };
      return html`<div class="chs-field">${label}
        <div class="chs-secret">
          ${f.kind === "secret-text"
            ? html`<textarea id=${id} class="chs-input chs-input--area chs-input--mono ${shown ? "" : "is-masked"}" rows="3"
                autocomplete="off" spellcheck="false" placeholder=${placeholder} .value=${typed} @input=${onInput}></textarea>`
            : html`<input id=${id} class="chs-input chs-input--mono" type=${shown ? "text" : "password"}
                autocomplete="new-password" spellcheck="false" placeholder=${placeholder} .value=${typed} @input=${onInput}
                data-testid=${`channel-setup-secret-${f.path}`} />`}
          <button class="chs-icon-btn" type="button" aria-label=${shown ? "Hide" : "Show"} title=${shown ? "Hide" : "Show"}
            @click=${() => {
              const next = new Set(this.revealed);
              if (shown) next.delete(f.path);
              else next.add(f.path);
              this.revealed = next;
            }}>${shown ? icons.eyeOff : icons.eye}</button>
          ${saved
            ? html`<button class="chs-icon-btn" type="button" aria-label=${`Remove saved ${f.label}`} title="Remove saved value"
                @click=${() => this.setField(f.path, undefined)}>${icons.trash}</button>`
            : nothing}
        </div>
        ${saved ? html`<div class="chs-saved">${icons.lock} Saved securely on the gateway, never shown again</div>` : nothing}
        ${warning ? html`<div class="chs-warn">${warning}</div>` : nothing}${help}
      </div>`;
    }
    return html`<div class="chs-field">${label}
      <input id=${id} class="chs-input" type=${f.kind === "number" ? "number" : f.kind === "url" ? "url" : "text"}
        placeholder=${f.placeholder ?? ""} .value=${value == null ? "" : String(value)}
        @input=${(e: Event) => {
          const raw = (e.target as HTMLInputElement).value;
          if (f.kind === "number") this.setField(f.path, raw.trim() === "" ? undefined : Number(raw));
          else this.setField(f.path, raw.trim() === "" ? undefined : raw);
        }} />
      ${warning ? html`<div class="chs-warn">${warning}</div>` : nothing}${help}
    </div>`;
  }

  private renderDiscordInvite(): TemplateResult {
    const url = buildDiscordInviteUrl(this.invite.clientId, this.invite.perms, this.invite.guildId);
    return html`<div class="chs-card" data-testid="discord-invite-generator">
      <div class="chs-section-title">${icons.link} Invite link generator</div>
      <div class="chs-grid2">
        <div class="chs-field">
          <label class="chs-label" for="chs-invite-client">Application (client) ID</label>
          <input id="chs-invite-client" class="chs-input chs-input--mono" inputmode="numeric" placeholder="Filled from the token or Test"
            .value=${this.invite.clientId}
            @input=${(e: Event) => (this.invite = { ...this.invite, clientId: (e.target as HTMLInputElement).value.trim() })} />
        </div>
        <div class="chs-field">
          <label class="chs-label" for="chs-invite-guild">Server ID (optional)</label>
          <input id="chs-invite-guild" class="chs-input chs-input--mono" inputmode="numeric" placeholder="Pre-selects the server"
            .value=${this.invite.guildId}
            @input=${(e: Event) => (this.invite = { ...this.invite, guildId: (e.target as HTMLInputElement).value.trim() })} />
        </div>
      </div>
      <div class="chs-perms" role="group" aria-label="Bot permissions">
        ${DISCORD_PERMISSIONS.map(
          (p) => html`<label class="chs-chip ${this.invite.perms.includes(p.key) ? "is-on" : ""}">
            <input type="checkbox" .checked=${this.invite.perms.includes(p.key)} ?disabled=${p.required}
              @change=${(e: Event) => {
                const on = (e.target as HTMLInputElement).checked;
                const perms = on ? [...this.invite.perms, p.key] : this.invite.perms.filter((k) => k !== p.key);
                this.invite = { ...this.invite, perms };
              }} />${p.label}</label>`,
        )}
      </div>
      <div class="chs-invite-row">
        <code class="chs-invite-url" data-testid="discord-invite-url">${url ?? "Enter the application ID (Developer Portal › General Information)"}</code>
        <button class="chs-btn" type="button" ?disabled=${!url} @click=${async () => {
          if (!url) return;
          try {
            await navigator.clipboard.writeText(url);
            this.copied = true;
            setTimeout(() => (this.copied = false), 1600);
          } catch {
            /* clipboard blocked: the link is still selectable */
          }
        }}>${this.copied ? icons.check : icons.copy} ${this.copied ? "Copied" : "Copy"}</button>
        ${url
          ? html`<a class="chs-btn chs-btn--gold" href=${url} target="_blank" rel="noopener noreferrer">${icons.externalLink} Invite bot</a>`
          : nothing}
      </div>
    </div>`;
  }

  private renderAllTab(d: ChannelSetupDescribe): TemplateResult {
    if (!d.schema) {
      return html`<div class="chs-callout chs-callout--error">${icons.alertCircle}<span>${d.loadError ?? "This channel did not publish a settings schema."}</span></div>`;
    }
    const analysis = analyzeConfigSchema(d.schema);
    if (!analysis.schema) return html`<div class="chs-muted">No settings.</div>`;
    return html`<div class="config-form chs-allform" data-testid="channel-setup-all">
      ${renderNode({
        schema: analysis.schema,
        value: this.draft,
        path: [],
        hints: (d.uiHints ?? {}) as ConfigUiHints,
        unsupported: new Set(analysis.unsupportedPaths),
        disabled: this.saving,
        showLabel: false,
        onPatch: (path, value) => {
          this.draft = setPath(this.draft, path.map(String), value);
          this.saveNote = null;
        },
      })}
    </div>`;
  }

  private renderFooter(d: ChannelSetupDescribe): TemplateResult {
    const t = this.test;
    const dirty = Boolean(this.dirtyPatch);
    const saveLabel = !d.pluginEnabled ? "Save & turn on" : "Save & apply";
    return html`
      ${t ? this.renderTestResult(t) : nothing}
      ${this.saveNote
        ? html`<div class="chs-callout chs-callout--${this.saveNote.tone === "error" ? "error" : this.saveNote.tone === "warn" ? "warn" : "ok"}" role="status" data-testid="channel-setup-save-note">
            ${this.saveNote.tone === "error" ? icons.alertCircle : icons.checkCircle}<span>${this.saveNote.text}
            ${this.saveIssues.length
              ? html`<ul class="chs-issues">${this.saveIssues.map((i) => html`<li><code>${i.path}</code> ${i.message}</li>`)}</ul>`
              : nothing}</span>
          </div>`
        : nothing}
      <footer class="chs-foot">
        <div class="chs-foot__left">
          <button class="chs-btn chs-btn--ghost" type="button" @click=${() => this.askAi()} data-testid="channel-setup-ask-ai">${icons.sparkles} Ask AI</button>
          ${this.guide.guideId
            ? html`<button class="chs-btn chs-btn--ghost" type="button" @click=${() => this.startGuide()}>${icons.target} Guided walkthrough</button>`
            : nothing}
        </div>
        <div class="chs-foot__right">
          <button class="chs-btn" type="button" ?disabled=${this.testing}
            @click=${() => this.runTest()} data-testid="channel-setup-test">
            ${this.testing ? icons.loader : icons.activity} ${this.testing ? "Testing…" : "Test connection"}
          </button>
          <button class="chs-btn chs-btn--gold" type="button" ?disabled=${this.saving || (!dirty && d.pluginEnabled)}
            @click=${() => this.save()} data-testid="channel-setup-save">
            ${this.saving ? icons.loader : icons.save} ${this.saving ? "Saving…" : saveLabel}
          </button>
        </div>
      </footer>
    `;
  }

  private renderTestResult(t: ChannelTestResult): TemplateResult {
    const intents = t.details?.intents as Record<string, string> | undefined;
    if (t.ok && !t.unsupported) {
      return html`<div class="chs-callout chs-callout--ok" role="status" data-testid="channel-setup-test-result" data-ok="true">
        ${icons.checkCircle}<span><b>Connected${t.identity?.name ? ` as ${t.identity.name}` : ""}.</b>
        ${t.elapsedMs ? html`<span class="chs-muted"> ${t.elapsedMs} ms</span>` : nothing}
        ${intents
          ? html`<div class="chs-intents">Message Content: <b>${intents.messageContent}</b> · Members: <b>${intents.guildMembers}</b> · Presence: <b>${intents.presence}</b></div>`
          : nothing}
        ${t.hint ? html`<div class="chs-warn">${t.hint}</div>` : nothing}</span>
      </div>`;
    }
    if (t.ok && t.unsupported) {
      return html`<div class="chs-callout" role="status" data-testid="channel-setup-test-result" data-ok="unsupported">${icons.alertCircle}<span>${t.hint}</span></div>`;
    }
    return html`<div class="chs-callout chs-callout--error" role="alert" data-testid="channel-setup-test-result" data-ok="false">
      ${icons.xCircle}<span><b>${t.error ?? "Test failed."}</b>${t.hint ? html`<div class="chs-help">${t.hint}</div>` : nothing}</span>
    </div>`;
  }
}

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
  return String(err);
}

declare global {
  interface HTMLElementTagNameMap {
    "channel-setup-sheet": ChannelSetupSheet;
  }
}
