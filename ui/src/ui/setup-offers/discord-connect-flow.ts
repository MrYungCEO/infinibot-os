/**
 * <ib-discord-connect-flow offer-id="…"> — the real Discord setup inside the
 * "Let InfiniBot use Discord" setup modal. Steps (model: ./discord-flow-model.ts):
 *
 *   1 portal    open the Developer Portal in the person's Chrome (setup_offer.open,
 *               falls back to a new tab here)
 *   2 bot       create the app + bot, turn on Message Content + Server Members
 *   3 token     masked field → Test (channels.setup.discord.status: 401, intents,
 *               bad shape…) → Save & apply (channels.setup.save: only Discord
 *               reconnects, no gateway restart)
 *   4 invite    invite link with the right permissions → open it → polls until
 *               the bot is in a server
 *   5 channels  pick the server's reply channels (allowlist) or "every channel"
 *   6 done      live check: the gateway's Discord connection is up → the card
 *               completes (setup_offer.complete re-verifies server-side)
 *
 * The step is remembered per offer, so a reload / session switch resumes it.
 * The token only lives in this element until Save and is never sent anywhere
 * but the gateway; a working saved token is never replaced without the person
 * typing a new one and pressing Save.
 */

import { LitElement, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { buildDiscordInviteUrl, DISCORD_DEFAULT_PERMISSION_KEYS } from "../views/channels.setup-guides";
import {
  accountPrefix,
  allowlistPatch,
  blockingProblem,
  completedSteps,
  DISCORD_PORTAL_URL,
  DISCORD_STEPS,
  type DiscordFlowStatus,
  type DiscordProblem,
  type DiscordStep,
  intentLabel,
  isOnline,
  recallStep,
  rememberStep,
  startStep,
  stepIndex,
  tokenPatch,
} from "./discord-flow-model";
import { completeOffer, gatewaySupports, getSetupOfferClient, getSetupOfferState } from "./store";

type Channel = { id: string; name: string; type: string; parent: string | null };

@customElement("ib-discord-connect-flow")
export class DiscordConnectFlow extends LitElement {
  @property({ attribute: "offer-id" }) offerId = "";
  @state() private step: DiscordStep = "portal";
  @state() private saved: DiscordFlowStatus | null = null;
  @state() private draft: DiscordFlowStatus | null = null;
  @state() private token = "";
  @state() private reveal = false;
  @state() private busy: string | null = null;
  @state() private note: { tone: "ok" | "warn" | "error"; text: string } | null = null;
  @state() private replacing = false;
  @state() private pluginEnabled = true;
  @state() private guildId = "";
  @state() private channels: Channel[] | null = null;
  @state() private picked: string[] = [];
  @state() private policy: "allowlist" | "open" = "allowlist";
  @state() private loaded = false;
  /** Gateway older than channels.setup.discord.*: fall back to the channel setup sheet. */
  @state() private legacy = false;
  private poll: ReturnType<typeof setTimeout> | null = null;

  protected createRenderRoot() {
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.init();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopPoll();
    this.token = ""; // typed secrets never outlive the modal
  }

  private get client() {
    return getSetupOfferClient();
  }

  private async init(): Promise<void> {
    if (!gatewaySupports("channels.setup.discord.status")) {
      this.legacy = true;
      this.loaded = true;
      void import("../components/channel-setup-sheet");
      return;
    }
    // Only the Discord status gates the first paint; "is the plugin on" loads
    // alongside. A slow gateway shows the steps after 15 s instead of a spinner.
    void this.client
      ?.request<{ pluginEnabled?: boolean }>("channels.setup.describe", { channel: "discord" })
      .then((d) => (this.pluginEnabled = d?.pluginEnabled !== false))
      .catch(() => {
        /* older gateway: Save reports it */
      });
    const slow = new Promise<"slow">((r) => setTimeout(() => r("slow"), 15_000));
    const first = await Promise.race([this.refreshSaved(), slow]);
    this.go(startStep(this.saved, recallStep(this.offerId)), false);
    if (first === "slow") {
      // After go(): it clears notes.
      this.note = { tone: "warn", text: "InfiniBot is slow to answer right now. The steps work anyway; the check keeps retrying." };
      void this.refreshSaved().then(() => {
        if (this.step === "portal" && this.saved?.ok) this.go(startStep(this.saved, null), false);
      });
    }
    this.loaded = true;
  }

  private async refreshSaved(): Promise<DiscordFlowStatus | null> {
    if (!this.client) return null;
    try {
      this.saved = await this.client.request<DiscordFlowStatus>("channels.setup.discord.status", {});
    } catch (err) {
      this.note = { tone: "error", text: msg(err) };
    }
    return this.saved;
  }

  private go(step: DiscordStep, remember = true): void {
    this.stopPoll();
    this.step = step;
    this.note = null;
    if (remember && this.offerId) rememberStep(this.offerId, step);
    if (step === "invite") this.pollGuilds();
    if (step === "channels") void this.loadChannels();
    if (step === "done") void this.liveCheck();
  }

  private stopPoll(): void {
    if (this.poll) clearTimeout(this.poll);
    this.poll = null;
  }

  // ── actions ──────────────────────────────────────────────────────────────

  private async openInChrome(url: string): Promise<void> {
    const id = this.offerId;
    let ok = false;
    if (this.client && id && !id.startsWith("local:")) {
      this.busy = "open";
      try {
        const r = await this.client.request<{ ok?: boolean; error?: string }>("setup_offer.open", { id, url });
        ok = r?.ok === true;
      } catch {
        ok = false;
      }
      this.busy = null;
    }
    if (ok) {
      this.note = { tone: "ok", text: "Opened in your Chrome. Switch to that tab." };
    } else {
      window.open(url, "_blank", "noopener");
      this.note = { tone: "ok", text: "Opened in a new tab." };
    }
  }

  private async test(): Promise<void> {
    if (!this.client) return;
    this.busy = "test";
    this.note = null;
    try {
      this.draft = await this.client.request<DiscordFlowStatus>("channels.setup.discord.status", {
        draftToken: this.token,
        ...(this.saved?.accountId ? { accountId: this.saved.accountId } : {}),
      });
    } catch (err) {
      this.draft = null;
      this.note = { tone: "error", text: msg(err) };
    }
    this.busy = null;
  }

  private async save(patch: Record<string, unknown>, label: string): Promise<boolean> {
    if (!this.client) return false;
    this.busy = "save";
    try {
      const r = await this.client.request<{ changed?: boolean; apply?: string }>("channels.setup.save", {
        channel: "discord",
        patch,
        enable: !this.pluginEnabled,
      });
      this.note = {
        tone: r?.apply === "saved-only" ? "warn" : "ok",
        text: !r?.changed
          ? `${label}: nothing changed.`
          : r.apply === "gateway-restart"
            ? `${label}. Discord was turned off, so InfiniBot reloads once (about 10 s) to load it.`
            : r.apply === "saved-only"
              ? `${label}. Live reload is off on this gateway, so it applies on the next restart.`
              : `${label}. Only Discord reconnects — no gateway restart.`,
      };
      this.pluginEnabled = true;
      return true;
    } catch (err) {
      const issues = (err as { details?: { issues?: Array<{ path: string; message: string }> } })?.details?.issues;
      this.note = { tone: "error", text: `${msg(err)}${issues?.length ? `: ${issues.map((i) => `${i.path} ${i.message}`).join("; ")}` : ""}` };
      return false;
    } finally {
      this.busy = null;
    }
  }

  private async saveToken(): Promise<void> {
    if (!this.draft?.ok) return;
    const ok = await this.save(tokenPatch(accountPrefix(this.saved), this.token), "Token saved");
    if (!ok) return;
    this.token = "";
    this.draft = null;
    this.replacing = false;
    await this.refreshSaved();
    this.go(this.saved?.guilds.length ? "channels" : "invite");
  }

  private pollGuilds(tries = 75): void {
    this.stopPoll();
    if (tries <= 0) return;
    this.poll = setTimeout(async () => {
      const before = this.saved?.guilds.length ?? 0;
      await this.refreshSaved();
      const after = this.saved?.guilds.length ?? 0;
      if (this.step !== "invite") return;
      if (after > before) this.note = { tone: "ok", text: `${this.saved?.bot?.name ?? "The bot"} joined ${this.saved?.guilds.at(-1)?.name}.` };
      this.pollGuilds(tries - 1);
    }, 4000);
  }

  private async loadChannels(): Promise<void> {
    const guilds = this.saved?.guilds ?? [];
    if (!this.guildId || !guilds.some((g) => g.id === this.guildId)) this.guildId = guilds[0]?.id ?? "";
    this.policy = this.saved?.groupPolicy === "open" ? "open" : "allowlist";
    this.picked = [...(this.saved?.allowlist?.[this.guildId] ?? [])];
    this.channels = null;
    if (!this.guildId || !this.client) return;
    try {
      const r = await this.client.request<{ ok: boolean; channels: Channel[]; problem?: DiscordProblem }>(
        "channels.setup.discord.channels",
        { guildId: this.guildId, ...(this.saved?.accountId ? { accountId: this.saved.accountId } : {}) },
      );
      this.channels = r.channels ?? [];
      if (!r.ok && r.problem) this.note = { tone: "error", text: problemText(r.problem) };
    } catch (err) {
      this.channels = [];
      this.note = { tone: "error", text: msg(err) };
    }
  }

  private async saveChannels(): Promise<void> {
    const previous = this.saved?.allowlist?.[this.guildId] ?? [];
    if (this.policy === "allowlist" && this.picked.length === 0) {
      this.note = { tone: "warn", text: "Pick at least one channel, or choose “Every channel”." };
      return;
    }
    const ok = await this.save(
      allowlistPatch(accountPrefix(this.saved), this.guildId, this.policy, this.picked, previous),
      "Channels saved",
    );
    if (!ok) return;
    await this.refreshSaved();
    this.go("done");
  }

  private async liveCheck(tries = 12): Promise<void> {
    this.stopPoll();
    await this.refreshSaved();
    if (this.step !== "done") return;
    if (isOnline(this.saved)) {
      const rec = getSetupOfferState().records.find((r) => r.id === this.offerId);
      if (rec?.status === "pending") await completeOffer(this.offerId, "connected");
      return;
    }
    if (tries > 0 && this.saved?.ok) this.poll = setTimeout(() => void this.liveCheck(tries - 1), 2500);
  }

  // ── render ───────────────────────────────────────────────────────────────

  render(): TemplateResult {
    if (this.legacy) {
      return html`<div class="so-flow" data-testid="discord-flow" data-step="legacy">
        <p class="so-flow__p">This InfiniBot hasn't updated to the guided Discord setup yet, so here is the full Discord setup: paste the token, Test, Save &amp; apply, then use the invite link.</p>
        <channel-setup-sheet inline channel="discord" .client=${this.client}></channel-setup-sheet>
      </div>`;
    }
    if (!this.loaded) return html`<div class="so-flow" data-testid="discord-flow"><p class="so-reason" style="margin:0">Checking Discord…</p></div>`;
    const done = completedSteps(this.saved);
    const cur = stepIndex(this.step);
    return html`<div class="so-flow" data-testid="discord-flow" data-step=${this.step}>
      <ol class="so-stepper" aria-label="Discord setup steps">
        ${DISCORD_STEPS.map((s, i) => {
          const ok = done.has(s.id);
          return html`<li>
            <button type="button" class="so-stepper__b ${i === cur ? "is-cur" : ""} ${ok ? "is-ok" : ""}"
              aria-current=${i === cur ? "step" : "false"} data-testid=${`discord-step-${s.id}`} @click=${() => this.go(s.id)}>
              <span class="n">${ok ? "✓" : i + 1}</span><span class="t">${s.title}</span>
            </button>
          </li>`;
        })}
      </ol>
      <div class="so-flow__body">${this.renderStep()}</div>
      ${this.note
        ? html`<p class="so-flow__note" data-tone=${this.note.tone} role="status" data-testid="discord-note">${this.note.text}</p>`
        : nothing}
    </div>`;
  }

  private renderStep(): TemplateResult {
    switch (this.step) {
      case "portal":
        return html`
          <h3 class="so-flow__h">Open the Discord Developer Portal</h3>
          <p class="so-flow__p">Sign in there with your Discord account — you type your password yourself, it never goes through the chat.</p>
          ${this.saved?.ok
            ? html`<p class="so-flow__ok" data-testid="discord-saved-ok">A bot is already saved and working: <b>${this.saved.bot?.name}</b>${this.saved.accountId && this.saved.accountId !== "default" ? html` (account ${this.saved.accountId})` : nothing}. You can skip to the invite step.</p>`
            : nothing}
          <div class="so-actions">
            <button class="so-btn" data-testid="discord-open-portal" ?disabled=${this.busy === "open"}
              @click=${() => void this.openInChrome(DISCORD_PORTAL_URL)}>${this.busy === "open" ? "Opening…" : "Open Developer Portal"}</button>
            <button class="so-ghost" @click=${() => this.go("bot")}>Next</button>
            ${this.saved?.ok ? html`<button class="so-link" @click=${() => this.go("invite")}>Skip to invite</button>` : nothing}
          </div>`;
      case "bot":
        return html`
          <h3 class="so-flow__h">Create the bot and turn on its intents</h3>
          <ol class="so-steps">
            <li><span class="n">a</span><span><b>New Application</b> (top right) → name it (e.g. “InfiniBot”) → Create.</span></li>
            <li><span class="n">b</span><span><b>Bot</b> tab → <b>Reset Token</b> → copy the token. <span class="sub">It's shown once. You paste it on the next step, into a masked field.</span></span></li>
            <li><span class="n">c</span><span>Same tab, <b>Privileged Gateway Intents</b>: turn on <b>Message Content Intent</b> and <b>Server Members Intent</b> → <b>Save Changes</b>.
              <span class="sub">Without Message Content the bot only sees messages that @mention it.</span></span></li>
          </ol>
          <div class="so-actions">
            <button class="so-ghost" @click=${() => void this.openInChrome(DISCORD_PORTAL_URL)}>Open the portal again</button>
            <button class="so-btn" data-testid="discord-bot-next" @click=${() => this.go("token")}>I copied the token</button>
          </div>`;
      case "token":
        return this.renderToken();
      case "invite":
        return this.renderInvite();
      case "channels":
        return this.renderChannels();
      default:
        return this.renderDone();
    }
  }

  private renderStatus(s: DiscordFlowStatus, testid: string): TemplateResult {
    const block = blockingProblem(s);
    const warns = s.problems.filter((p) => p.severity === "warn");
    return html`<div class="so-flow__result" data-ok=${s.ok ? "true" : "false"} data-testid=${testid}>
      ${block
        ? html`<p class="so-flow__err"><b>${block.message}</b>${block.fix ? html`<span class="sub">${block.fix}</span>` : nothing}</p>`
        : html`<p class="so-flow__ok"><b>Discord accepted it: ${s.bot?.name ?? "bot"}.</b>${s.elapsedMs ? html` <span class="sub-inline">${s.elapsedMs} ms</span>` : nothing}</p>`}
      ${s.intents
        ? html`<p class="so-flow__intents">Message Content: <b data-v=${s.intents.messageContent}>${intentLabel(s.intents.messageContent)}</b> ·
            Server Members: <b data-v=${s.intents.guildMembers}>${intentLabel(s.intents.guildMembers)}</b></p>`
        : nothing}
      ${warns.map((w) => html`<p class="so-flow__warn">${w.message}${w.fix ? html`<span class="sub">${w.fix}</span>` : nothing}</p>`)}
    </div>`;
  }

  private renderToken(): TemplateResult {
    const saved = this.saved;
    if (saved?.ok && !this.replacing) {
      return html`
        <h3 class="so-flow__h">Bot token</h3>
        ${this.renderStatus(saved, "discord-saved-status")}
        <p class="so-flow__p">The saved token works, so nothing needs to change. Replace it only if you made a new bot.</p>
        <div class="so-actions">
          <button class="so-btn" data-testid="discord-token-next" @click=${() => this.go(saved.guilds.length ? "channels" : "invite")}>Next</button>
          <button class="so-ghost" data-testid="discord-token-replace" @click=${() => (this.replacing = true)}>Use a different token</button>
        </div>`;
    }
    const d = this.draft;
    return html`
      <h3 class="so-flow__h">Paste the bot token, then Test</h3>
      ${saved && !saved.ok && saved.tokenSource !== "none"
        ? html`<div class="so-flow__result" data-ok="false" data-testid="discord-saved-status">
            <p class="so-flow__err"><b>The saved token doesn't work: ${blockingProblem(saved)?.message ?? "unknown error"}</b>
              ${blockingProblem(saved)?.fix ? html`<span class="sub">${blockingProblem(saved)!.fix}</span>` : nothing}</p></div>`
        : nothing}
      <label class="so-flow__label" for="so-discord-token">Bot token</label>
      <div class="so-secret">
        <input id="so-discord-token" class="so-input" type=${this.reveal ? "text" : "password"} autocomplete="off" spellcheck="false"
          data-testid="discord-token" placeholder="MTIz…  (Bot tab › Reset Token)" .value=${this.token}
          @input=${(e: Event) => {
            this.token = (e.target as HTMLInputElement).value;
            this.draft = null;
          }}
          @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.token.trim() && void this.test()} />
        <button class="so-ghost so-eye" type="button" aria-label=${this.reveal ? "Hide token" : "Show token"} @click=${() => (this.reveal = !this.reveal)}>${this.reveal ? "Hide" : "Show"}</button>
      </div>
      <p class="so-flow__fine">Stored on this InfiniBot only. It isn't shown again after you save, and it never goes into the chat.</p>
      ${d ? this.renderStatus(d, "discord-test-result") : nothing}
      <div class="so-actions">
        <button class="${d?.ok ? "so-ghost" : "so-btn"}" data-testid="discord-test" ?disabled=${!this.token.trim() || this.busy === "test"}
          @click=${() => void this.test()}>${this.busy === "test" ? "Testing…" : "Test"}</button>
        <button class="${d?.ok ? "so-btn" : "so-ghost"}" data-testid="discord-save-token" ?disabled=${!d?.ok || this.busy === "save"}
          @click=${() => void this.saveToken()}>${this.busy === "save" ? "Saving…" : "Save & apply"}</button>
        ${saved?.ok ? html`<button class="so-link" @click=${() => { this.replacing = false; this.token = ""; this.draft = null; }}>Keep the saved token</button>` : nothing}
      </div>`;
  }

  private renderInvite(): TemplateResult {
    const s = this.saved;
    const url = s?.applicationId ? buildDiscordInviteUrl(s.applicationId, DISCORD_DEFAULT_PERMISSION_KEYS) : null;
    if (!s?.ok) {
      return html`<h3 class="so-flow__h">Invite the bot</h3>
        <p class="so-flow__err"><b>Save a working token first.</b></p>
        <div class="so-actions"><button class="so-btn" @click=${() => this.go("token")}>Back to the token</button></div>`;
    }
    return html`
      <h3 class="so-flow__h">Invite ${s.bot?.name ?? "the bot"} to your server</h3>
      <p class="so-flow__p">The link asks for: view channels, send messages, read history, threads, embeds, files, reactions and slash commands. Pick your server and press Authorize.</p>
      ${url
        ? html`<code class="so-flow__code" data-testid="discord-invite-url">${url}</code>`
        : html`<p class="so-flow__warn">Discord didn't return the application id. Copy it from the portal's General Information page and use Channels › Discord › Invite link generator.</p>`}
      <div class="so-flow__guilds" data-testid="discord-guilds">
        ${s.guilds.length
          ? html`<span class="so-live so-live--ok">In ${s.guilds.length} server${s.guilds.length === 1 ? "" : "s"}:</span> ${s.guilds.map((g) => html`<b class="so-pill">${g.name}</b>`)}`
          : s.guildsKnown === false
            ? html`<span class="so-live">Discord is busy, checking the server list again…</span>`
            : html`<span class="so-live">Waiting for the bot to join a server…</span>`}
      </div>
      <div class="so-actions">
        ${url
          ? html`<button class="so-btn" data-testid="discord-open-invite" @click=${() => void this.openInChrome(url)}>Open invite link</button>
              <button class="so-ghost" @click=${() => void navigator.clipboard?.writeText(url).then(() => (this.note = { tone: "ok", text: "Invite link copied." }))}>Copy link</button>`
          : nothing}
        <button class="${s.guilds.length ? "so-btn" : "so-ghost"}" data-testid="discord-invite-next" ?disabled=${!s.guilds.length}
          @click=${() => this.go("channels")}>${s.guilds.length ? "Next" : "Waiting for the bot…"}</button>
      </div>`;
  }

  private renderChannels(): TemplateResult {
    const s = this.saved;
    const guilds = s?.guilds ?? [];
    if (!guilds.length) {
      return html`<h3 class="so-flow__h">Pick channels</h3><p class="so-flow__err"><b>The bot isn't in a server yet.</b></p>
        <div class="so-actions"><button class="so-btn" @click=${() => this.go("invite")}>Back to the invite</button></div>`;
    }
    const chans = this.channels;
    return html`
      <h3 class="so-flow__h">Where should it answer?</h3>
      ${guilds.length > 1
        ? html`<label class="so-flow__label" for="so-discord-guild">Server</label>
            <select id="so-discord-guild" class="so-input" .value=${this.guildId} @change=${(e: Event) => {
              this.guildId = (e.target as HTMLSelectElement).value;
              void this.loadChannels();
            }}>${guilds.map((g) => html`<option value=${g.id} ?selected=${g.id === this.guildId}>${g.name}</option>`)}</select>`
        : html`<p class="so-flow__p">Server: <b>${guilds[0]!.name}</b></p>`}
      <div class="so-radio" role="radiogroup" aria-label="Reply policy">
        <label><input type="radio" name="so-dpol" .checked=${this.policy === "allowlist"} @change=${() => (this.policy = "allowlist")} />
          <span><b>Only the channels I pick</b><span class="sub">Recommended. Everywhere else it stays quiet.</span></span></label>
        <label><input type="radio" name="so-dpol" .checked=${this.policy === "open"} @change=${() => (this.policy = "open")} data-testid="discord-policy-open" />
          <span><b>Every channel, when @mentioned</b></span></label>
      </div>
      ${this.policy === "allowlist"
        ? chans === null
          ? html`<p class="so-flow__p">Loading channels…</p>`
          : html`<div class="so-chans" data-testid="discord-channels">
              ${chans.map(
                (c) => html`<label class="so-chan ${this.picked.includes(c.id) ? "is-on" : ""}">
                  <input type="checkbox" .checked=${this.picked.includes(c.id)} @change=${(e: Event) => {
                    const on = (e.target as HTMLInputElement).checked;
                    this.picked = on ? [...this.picked, c.id] : this.picked.filter((x) => x !== c.id);
                  }} /># ${c.name}${c.parent ? html`<span class="sub-inline">${c.parent}</span>` : nothing}</label>`,
              )}
              ${chans.length ? nothing : html`<p class="so-flow__warn">No text channels visible to the bot. Check its View Channels permission.</p>`}
            </div>`
        : nothing}
      <div class="so-actions">
        <button class="so-btn" data-testid="discord-save-channels" ?disabled=${this.busy === "save"} @click=${() => void this.saveChannels()}>${this.busy === "save" ? "Saving…" : "Save & apply"}</button>
        <button class="so-link" @click=${() => this.go("done")}>Keep the current channels</button>
      </div>`;
  }

  private renderDone(): TemplateResult {
    const s = this.saved;
    const online = isOnline(s);
    const block = blockingProblem(s);
    return html`
      <div class="so-flow__final" data-online=${online ? "true" : "false"} data-testid="discord-final">
        ${online
          ? html`<p class="so-flow__big">✓ Connected</p>
              <p class="so-flow__p"><b>${s?.bot?.name}</b> is online${s?.guilds.length ? html` in ${s.guilds.map((g) => g.name).join(", ")}` : nothing}. InfiniBot is answering on Discord now.</p>`
          : block
            ? html`<p class="so-flow__err"><b>${block.message}</b>${block.fix ? html`<span class="sub">${block.fix}</span>` : nothing}</p>`
            : s?.runtime?.lastError
              ? html`<p class="so-flow__err" data-testid="discord-runtime-error"><b>InfiniBot's Discord connection failed: ${explainRuntimeError(s.runtime.lastError)}</b>
                  <span class="sub">Raw error: ${s.runtime.lastError}</span></p>`
              : s?.runtime?.running
                ? html`<p class="so-live">Discord is logging in… this takes a few seconds.</p>`
                : html`<p class="so-flow__warn"><b>Discord isn't running in InfiniBot yet.</b><span class="sub">Save the token (step 3), then press Check again.</span></p>`}
        ${s?.ok ? this.renderStatus(s, "discord-final-status") : nothing}
      </div>
      <div class="so-actions">
        <button class="so-ghost" data-testid="discord-recheck" @click=${() => void this.liveCheck()}>Check again</button>
        ${block || /\b4004\b/.test(s?.runtime?.lastError ?? "")
          ? html`<button class="so-btn" data-testid="discord-fix-token" @click=${() => { this.replacing = true; this.go("token"); }}>Fix the token</button>`
          : nothing}
      </div>`;
  }
}

function msg(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err ?? "");
  return m.replace(/^Error:\s*/, "").slice(0, 240) || "Something went wrong.";
}

/** Discord gateway close codes → plain English. */
export function explainRuntimeError(err: string): string {
  if (/\b4004\b|authentication failed|401/i.test(err)) return "Discord rejected the bot token at login. Reset it in the Developer Portal and save the new one.";
  if (/\b4014\b|disallowed intent/i.test(err)) return "a privileged intent is switched on here but not in the Developer Portal (Bot › Privileged Gateway Intents).";
  if (/\b4013\b|invalid intent/i.test(err)) return "the intents setting is invalid.";
  if (/ENOTFOUND|ECONNRESET|ETIMEDOUT|network/i.test(err)) return "this computer couldn't reach Discord.";
  return "see the error below.";
}

function problemText(p: DiscordProblem): string {
  return p.fix ? `${p.message} ${p.fix}` : p.message;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-discord-connect-flow": DiscordConnectFlow;
  }
}
