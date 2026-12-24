/**
 * <community-setup-wizard> — the plain-English setup at /community?step=<n>.
 *
 *   1 Create your bot      Developer Portal walk-through with direct links + pictures
 *   2 Paste the token      checked, then stored in InfiniBot's channel config (never shown again);
 *                          turns on the Discord connection if needed (one restart)
 *   3 Invite & pick        invite link with exactly the permissions the features need (copy button),
 *                          waits for the bot to arrive, then pick the server
 *   4 Choose features      one line per feature; everything starts in test mode
 *   5 Channels & roles     auto-detected from names, "create it for me" for anything missing
 *   6 Fine-tune            optional per-feature settings (greeting copy, questions, moderation…)
 *   7 Check my setup       green / red checklist with a fix for every red item → start test mode
 *   8 Test & go live       "Send a test" per feature, then its own Go live switch
 *
 * Every step saves as it goes (resumable). The bot token is typed into a password field and
 * sent to `setup.validateToken` / `setup.saveToken`; it is never read back.
 *
 * Events: `community-changed` after a save, `community-done` when the user opens the dashboard.
 */

import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";

import {
  CHANNEL_PURPOSES,
  FEATURE_META,
  FEATURES,
  ROLE_PURPOSES,
  TEMPLATE_IDS,
  type ChannelPurpose,
  type Feature,
  type FeatureState,
  type GuildDiscovery,
  type GuildSummary,
  type HealthCheck,
  type IntakeQuestion,
  type ModPreset,
  type Offer,
  type RolePurpose,
  type SetupCheckItem,
  type SetupCheckResult,
  type Settings,
  type StatusResponse,
  type TeamMember,
  type TemplateId,
  type TemplateSummary,
  type TestRunResult,
  type TokenValidation,
} from "../src/contract.js";
import { channelCreateSpec, neededPurposes, neededRoles, roleCreateSpec, unmetPurposes } from "../src/features.js";
import { offerLabels, offersOf, renderWelcomeDm, roleKeyOf, routingMatrix } from "../src/routing.js";
import { templateSummaries } from "../src/templates.js";
import { icon } from "../../../ui/src/ui/icons.js";
import intentsSvg from "../assets/step-intents.svg?raw";
import inviteSvg from "../assets/step-invite.svg?raw";
import tokenSvg from "../assets/step-token.svg?raw";
import { CommunityApi, type GatewayCallable } from "./api.js";
// Shared channel setup sheet (same as Channels + Connections), scoped to the community bot's account.
import "../../../ui/src/ui/components/channel-setup-sheet.js";
import {
  checkCounts,
  featureStage,
  groupChecks,
  LAST_STEP,
  parseList,
  parseStep,
  STAGE_LABEL,
  stepStates,
  weightTotal,
  withStep,
  WIZARD_STEPS,
  type WizardStepN,
} from "./logic.js";

const PORTAL = "https://discord.com/developers/applications";

const PRESET_COPY: Record<ModPreset, { title: string; body: string }> = {
  relaxed: { title: "Relaxed", body: "Accounts older than 1 day get in straight away. Raid alert at 20 joins a minute. Invite links allowed." },
  standard: { title: "Standard", body: "Accounts younger than 7 days get a manual check. Raid alert at 10 joins a minute. Invite links removed." },
  strict: { title: "Strict", body: "Accounts younger than 30 days get a manual check. Raid alert at 6 joins a minute. Invite links removed." },
};
const isText = (c: GuildDiscovery["channels"][number]) => c.type === 0 || c.type === 5 || c.type === "text" || c.type === "announcement";
const purposeMeta = (p: ChannelPurpose) => CHANNEL_PURPOSES.find((x) => x.id === p)!;

@customElement("community-setup-wizard")
export class CommunitySetupWizard extends LitElement {
  @property({ attribute: false }) client: GatewayCallable | null = null;

  @state() private step: WizardStepN = 1;
  @state() private settings: Settings | null = null;
  @state() private status: StatusResponse | null = null;
  @state() private team: TeamMember[] = [];
  @state() private busy = false;
  @state() private err: string | null = null;
  @state() private notice: string | null = null;
  @state() private issues: string[] = [];

  // step-local state
  @state() private tokenInput = "";
  @state() private validation: (TokenValidation & { source?: string }) | null = null;
  @state() private needsRestart = false;
  @state() private restarting = false;
  @state() private invite: string | null = null;
  @state() private guilds: GuildSummary[] | null = null;
  @state() private discovery: GuildDiscovery | null = null;
  @state() private channelMap: Settings["channelMap"] = {};
  @state() private roleMap: Settings["roleMap"] = {};
  @state() private trading: string[] = [];
  @state() private suggested = new Set<string>();
  @state() private featureDraft: Record<Feature, boolean> = {} as Record<Feature, boolean>;
  @state() private questions: IntakeQuestion[] = [];
  @state() private welcomeDm = "";
  @state() private offerLinks: Settings["offerLinks"] = {};
  @state() private greetingIntro = "";
  @state() private greetingLinksText = "";
  @state() private preset: ModPreset = "strict";
  @state() private claimsText = "";
  @state() private domainsText = "";
  @state() private disclaimer = "";
  @state() private repostEvery = 50;
  @state() private regionsText = "";
  @state() private check: SetupCheckResult | null = null;
  @state() private dryRun: TestRunResult | null = null;
  @state() private testing: Feature | null = null;
  @state() private copied = false;

  private api: CommunityApi | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;

  protected createRenderRoot() {
    return this;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopPoll();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("client") && this.client) {
      this.api = new CommunityApi(this.client);
      void this.load();
    }
  }

  private async load(): Promise<void> {
    if (!this.api) return;
    try {
      const st = await this.api.setupState();
      this.apply(st);
      this.hydrate(st.settings);
      const fromUrl = parseStep(location.search);
      await this.go(fromUrl ?? (Math.min(LAST_STEP, Math.max(1, st.settings.setupStep)) as WizardStepN));
    } catch (err) {
      this.err = err instanceof Error ? err.message : String(err);
    }
  }

  private apply(st: { settings: Settings; team: TeamMember[]; status: StatusResponse }) {
    this.settings = st.settings;
    this.status = st.status;
    this.team = st.team;
    this.check = st.settings.lastCheck ?? this.check;
  }

  private hydrate(s: Settings) {
    this.channelMap = { ...s.channelMap };
    this.roleMap = { ...s.roleMap };
    this.trading = [...s.compliance.tradingChannelIds];
    this.featureDraft = Object.fromEntries(FEATURES.map((f) => [f, Boolean(s.features?.[f]?.on)])) as Record<Feature, boolean>;
    this.questions = structuredClone(s.questions);
    this.welcomeDm = s.welcomeDm;
    this.offerLinks = { ...(s.offerLinks ?? {}) };
    this.greetingIntro = s.greetingIntro ?? "";
    this.greetingLinksText = (s.greetingLinks ?? []).map((l) => `${l.label} | ${l.url}`).join("\n");
    this.preset = s.moderation.preset;
    this.claimsText = s.moderation.extraBannedClaims.join("\n");
    this.domainsText = s.moderation.extraScamDomains.join("\n");
    this.disclaimer = s.compliance.disclaimer;
    this.repostEvery = s.compliance.repostEvery;
    this.regionsText = s.compliance.blockedRegions.join(", ");
    this.dryRun = s.testRun;
  }

  private async go(step: WizardStepN) {
    this.stopPoll();
    this.err = null;
    this.notice = null;
    this.issues = [];
    this.step = step;
    history.replaceState(history.state, "", withStep(location.href, step));
    this.scrollIntoView?.({ block: "start", behavior: "smooth" });
    const api = this.api;
    if (!api) return;
    try {
      const tokenSaved = this.status?.connection.tokenConfigured;
      if (step === 2 && tokenSaved && !this.validation) this.validation = await api.validateToken();
      if (step === 3 && tokenSaved) {
        this.invite = (await api.inviteUrl()).inviteUrl;
        await this.loadGuilds();
        if (!this.settings?.guildId) this.poll = setInterval(() => void this.loadGuilds(), 3000);
      }
      if (step === 5 && this.settings?.guildId) await this.loadDiscovery(true);
      if (step === 7 && !this.check) await this.runCheck();
    } catch (err) {
      this.err = err instanceof Error ? err.message : String(err);
    }
  }

  private stopPoll() {
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
  }

  private async loadGuilds() {
    try {
      this.guilds = (await this.api!.guilds()).guilds;
      if (this.guilds.length && this.poll && this.settings?.guildId) this.stopPoll();
    } catch (err) {
      this.guilds = null;
      this.err = err instanceof Error ? err.message : String(err);
    }
  }

  /** Discovery + auto-detect: pre-fills empty purposes from channel / role names (not saved). */
  private async loadDiscovery(autodetect: boolean) {
    const r = await this.api!.suggestMapping();
    this.discovery = r.discovery;
    if (autodetect) {
      const fresh = r.suggested.filter((k) => {
        const [kind, purpose] = k.split(":") as ["channel" | "role", string];
        return kind === "channel" ? !this.channelMap[purpose as ChannelPurpose] : !this.roleMap[purpose as RolePurpose];
      });
      this.channelMap = { ...r.channelMap, ...this.channelMap };
      this.roleMap = { ...r.roleMap, ...this.roleMap };
      this.suggested = new Set(fresh);
      if (fresh.length) this.notice = `We matched ${fresh.length} channel(s) and role(s) by name: they're marked "auto". Check them, then save.`;
    }
  }

  private async run(fn: () => Promise<void>) {
    this.busy = true;
    this.err = null;
    try {
      await fn();
      this.dispatchEvent(new CustomEvent("community-changed", { bubbles: true, composed: true }));
    } catch (err) {
      this.err = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }

  private async reloadState() {
    this.apply(await this.api!.setupState());
  }

  /** After a planned restart: poll until the gateway answers with Discord on, then continue. */
  private waitForRestart(next: WizardStepN) {
    this.restarting = true;
    const started = Date.now();
    const tick = setInterval(async () => {
      try {
        const st = await this.api!.setupState();
        if (st.status.connection.discordPluginEnabled || Date.now() - started > 120_000) {
          clearInterval(tick);
          this.restarting = false;
          this.apply(st);
          this.notice = st.status.connection.discordPluginEnabled ? "InfiniBot restarted with the Discord connection on." : null;
          await this.go(next);
        }
      } catch {
        /* still restarting */
      }
    }, 3000);
  }

  // ── chrome ──────────────────────────────────────────────────────────────

  render() {
    if (!this.settings) {
      return html`<div class="cmx-panel"><div class="cmx-empty">${this.err ? html`<span class="cmx-err">${this.err}</span>` : "Loading setup…"}</div></div>`;
    }
    const states = stepStates(this.settings, this.status, this.step);
    return html`<div class="cmx-wiz" data-testid="community-wizard" data-step=${this.step}>
      <ol class="cmx-steps" data-learn-id="community-steps">
        ${WIZARD_STEPS.map(
          (s, i) => html`<li class=${states[i]}><button @click=${() => this.go(s.n)} aria-current=${s.n === this.step ? "step" : "false"}>
            <span class="num">${states[i] === "done" ? icon("check") : s.n}</span><span class="lbl">${s.label}</span></button></li>`,
        )}
      </ol>
      <section class="cmx-panel"><div class="cmx-panel-b cmx-step">
        ${this.restarting
          ? html`<div class="cmx-banner warn" data-testid="restarting">${icon("refresh")}<span><b>InfiniBot is restarting</b> to turn on its Discord connection. This page carries on by itself in about 20 seconds.</span></div>`
          : nothing}
        ${this.renderStep()}
        ${this.err ? html`<div class="cmx-banner fail">${icon("alert")}<span>${this.err}</span></div>` : nothing}
        ${this.notice ? html`<div class="cmx-banner">${icon("checkCircle")}<span>${this.notice}</span></div>` : nothing}
        ${this.issues.length ? html`<div class="cmx-banner warn">${icon("alert")}<span>${this.issues.join(" ")}</span></div>` : nothing}
        <div class="cmx-nav">
          <button class="cmx-btn" ?disabled=${this.step === 1} @click=${() => this.go((this.step - 1) as WizardStepN)}>${icon("arrowLeft")} Back</button>
          ${this.step < LAST_STEP ? html`<button class="cmx-btn" @click=${() => this.go((this.step + 1) as WizardStepN)}>Skip for now ${icon("arrowRight")}</button>` : nothing}
        </div>
      </div></section>
    </div>`;
  }

  private head(title: string, body: string | TemplateResult) {
    return html`<div class="cmx-step-h"><div><div class="cmx-kicker">Step ${this.step} of ${LAST_STEP}</div><h2>${title}</h2><p>${body}</p></div></div>`;
  }

  private health(checks: HealthCheck[]) {
    if (!checks.length) return nothing;
    return html`<div class="cmx-health" data-testid="health-strip">${checks.map(
      (c) => html`<span class="cmx-check ${c.state}" title=${c.detail}>${icon(c.state === "ok" ? "checkCircle" : c.state === "warn" ? "alertCircle" : "xCircle")}<b>${c.label}</b><small>${c.detail}</small></span>`,
    )}</div>`;
  }

  private renderStep(): TemplateResult {
    switch (this.step) {
      case 1: return this.stepCreate();
      case 2: return this.stepToken();
      case 3: return this.stepServer();
      case 4: return this.stepFeatures();
      case 5: return this.stepMapping();
      case 6: return this.stepTune();
      case 7: return this.stepCheck();
      default: return this.stepLive();
    }
  }

  // ── 1. Create your bot ──────────────────────────────────────────────────

  private stepCreate() {
    const card = (n: number, title: string, body: TemplateResult, art?: string) => html`<li class="cmx-howto">
      <span class="n">${n}</span>
      <div class="cmx-howto-b"><b>${title}</b><div>${body}</div>${art ? html`<figure class="cmx-art">${unsafeHTML(art)}</figure>` : nothing}</div>
    </li>`;
    return html`
      ${this.head("Create your Discord bot", "A bot is the helper account that does the work in your server. You make it once in Discord's free Developer Portal. It takes about 3 minutes; keep this page open next to it.")}
      <ol class="cmx-howtos" data-testid="create-bot-guide" data-learn-id="community-create-bot">
        ${card(1, "Open the Developer Portal and make an app", html`<p><a class="cmx-btn sm primary" href=${PORTAL} target="_blank" rel="noopener">${icon("externalLink")} Open discord.com/developers</a></p>
          <p>Log in with your Discord account, click <b>New Application</b> (top right), give it a name your members will recognise (for example <i>${this.settings?.guildName ? `${this.settings.guildName} Helper` : "My Server Helper"}</i>), tick the box and press <b>Create</b>.</p>`)}
        ${card(2, "Turn on two switches", html`<p>In the menu on the left click <b>Bot</b>. Scroll to <b>Privileged Gateway Intents</b> and turn on <b>Server Members Intent</b> (so it sees people join) and <b>Message Content Intent</b> (so it can spot scams). Leave Presence off. Press <b>Save Changes</b>.</p>`, intentsSvg)}
        ${card(3, "Make it private and copy the token", html`<p>Still on the <b>Bot</b> page: turn <b>Public Bot</b> off, so only you can add it to a server. Then press <b>Reset Token</b>, confirm, and press <b>Copy</b>.</p>`, tokenSvg)}
        ${card(4, "Keep the token secret", html`<p>The token is the bot's password. You paste it in the next step: InfiniBot keeps it in its own protected settings and never shows it again. If it ever leaks, just press Reset Token again and paste the new one.</p>`)}
      </ol>
      <div><button class="cmx-btn primary" data-testid="have-token" @click=${() => this.go(2)}>I've copied my token ${icon("arrowRight")}</button></div>
    `;
  }

  // ── 2. Paste the token ──────────────────────────────────────────────────

  private stepToken() {
    const v = this.validation;
    const saved = this.status?.connection.tokenConfigured;
    const appId = v?.application?.id;
    const fixFor = (c: HealthCheck) =>
      c.state !== "ok" && appId && /intent|public/.test(c.id)
        ? html` <a class="cmx-btn sm" href=${`${PORTAL}/${appId}/bot`} target="_blank" rel="noopener">${icon("externalLink")} Fix on the Bot page</a>`
        : nothing;
    return html`
      ${this.head("Paste your bot token", "We check it with Discord first. It's saved in InfiniBot's protected settings, never shown again and never sent anywhere except Discord.")}
      ${saved ? html`<div class="cmx-banner">${icon("lock")}<span>A token is already saved. Paste a new one only to replace it.</span>
        <button class="cmx-btn sm" ?disabled=${this.busy} @click=${() => this.run(async () => { this.validation = await this.api!.validateToken(); })}>${icon("refresh")} Check again</button></div>` : nothing}
      <div class="cmx-row">
        <label class="grow"><span class="cmx-label">Bot token</span>
          <input class="cmx-input" type="password" autocomplete="off" spellcheck="false" placeholder=${saved ? "•••••••• saved — paste to replace" : "Paste the token you copied"}
            data-testid="token-input" data-learn-id="community-token" .value=${this.tokenInput} @input=${(e: Event) => (this.tokenInput = (e.target as HTMLInputElement).value)} /></label>
        <button class="cmx-btn primary" data-testid="save-token" ?disabled=${this.busy || !this.tokenInput.trim()} @click=${() => this.saveToken(false)}>${icon("shieldCheck")} Check & save</button>
      </div>
      ${this.needsRestart
        ? html`<div class="cmx-banner warn" data-testid="needs-restart">${icon("alert")}<span><b>One more thing:</b> InfiniBot's Discord connection is off. Turning it on restarts InfiniBot once (about 20 seconds); agents pick up where they left off.</span>
            <button class="cmx-btn sm primary" ?disabled=${this.busy || !this.tokenInput.trim()} data-testid="save-and-restart" @click=${() => this.saveToken(true)}>${icon("refresh")} Save & turn on Discord</button></div>`
        : nothing}
      ${v?.bot ? html`<div class="cmx-bot" data-testid="bot-identity">
          ${v.bot.avatarUrl ? html`<img src=${v.bot.avatarUrl} alt="" />` : html`<span class="ph">${icon("bot")}</span>`}
          <div><b>${v.bot.globalName ?? v.bot.username}</b> <span class="meta">@${v.bot.username}</span></div></div>` : nothing}
      ${v ? html`<ul class="cmx-checklist">${v.checks.map((c) => html`<li class=${c.state}>${icon(c.state === "ok" ? "checkCircle" : c.state === "warn" ? "alertCircle" : "xCircle")}<b>${c.label}</b><span>${c.detail}${fixFor(c)}</span></li>`)}</ul>` : nothing}
      ${v?.error && !this.needsRestart ? html`<div class="cmx-err">${v.error}</div>` : nothing}
      ${saved && v?.ok ? html`<div><button class="cmx-btn primary" @click=${() => this.go(3)}>Continue ${icon("arrowRight")}</button></div>` : nothing}
      <details class="cmx-adv" data-testid="token-all-settings">
        <summary>${icon("sliders")} All Discord settings for this bot</summary>
        <p class="cmx-sub">The same setup as Channels › Discord: token, DM and server rules, every option, Test connection. Saves to this bot's account (<span class="cmx-mono">${this.status?.accountId ?? "community"}</span>) and reconnects only Discord.</p>
        <channel-setup-sheet inline channel="discord" account=${this.status?.accountId ?? ""} .client=${this.client}
          @channel-setup-saved=${() => this.afterSharedSave()}></channel-setup-sheet>
      </details>
    `;
  }

  /** Token saved through the shared sheet: re-check it with Discord and refresh the step state. */
  private afterSharedSave() {
    void this.run(async () => {
      await this.reloadState();
      if (this.status?.connection.tokenConfigured) this.validation = await this.api!.validateToken();
    });
  }

  private saveToken(allowRestart: boolean) {
    void this.run(async () => {
      const r = await this.api!.saveToken(this.tokenInput.trim(), allowRestart);
      this.validation = r;
      this.needsRestart = r.needsRestart === true;
      if (r.saved) {
        this.tokenInput = "";
        this.needsRestart = false;
        if (r.restarting) {
          this.waitForRestart(3);
          return;
        }
        await this.reloadState();
        this.notice = `Saved. Your bot is ${r.bot?.username}.`;
        if (r.ok) await this.go(3);
      }
    });
  }

  // ── 3. Invite & pick server ─────────────────────────────────────────────

  private stepServer() {
    const sel = this.settings!.guildId;
    const url = this.invite;
    return html`
      ${this.head("Invite the bot and pick your server", "The link below adds your bot with exactly the permissions your features need (no Administrator). You need to be the owner or have Manage Server.")}
      ${url
        ? html`<div class="cmx-howto-b cmx-invite" data-learn-id="community-invite">
            <div class="cmx-row"><input class="cmx-input grow cmx-mono" readonly .value=${url} data-testid="invite-url" />
              <button class="cmx-btn" data-testid="copy-invite" @click=${() => { void navigator.clipboard?.writeText(url); this.copied = true; setTimeout(() => (this.copied = false), 2000); }}>${icon(this.copied ? "check" : "copy")} ${this.copied ? "Copied" : "Copy link"}</button>
              <a class="cmx-btn primary" href=${url} target="_blank" rel="noopener">${icon("externalLink")} Open invite</a></div>
            <p class="cmx-note">Pick your server in the box, keep the permissions ticked, press <b>Authorize</b>. Come back here: the server shows up by itself.</p>
            <figure class="cmx-art">${unsafeHTML(inviteSvg)}</figure></div>`
        : html`<div class="cmx-banner warn">${icon("alert")}<span>Save your bot token first (step 2): the invite link is made from it.</span></div>`}
      ${this.guilds?.length
        ? html`<div class="cmx-label">Servers your bot is in</div><div class="cmx-guilds">${this.guilds.map((g) => html`<button class="cmx-guild ${g.id === sel ? "sel" : ""}" ?disabled=${this.busy} data-testid="guild-card"
            @click=${() => this.run(async () => {
              const r = await this.api!.selectGuild(g.id);
              this.settings = r.settings;
              this.stopPoll();
              this.notice = `${g.name} picked.`;
              await this.reloadState();
            })}>
            <span class="gi">${g.iconUrl ? html`<img src=${g.iconUrl} alt="" />` : g.name.slice(0, 2).toUpperCase()}</span>
            <span><b>${g.name}</b><span>${g.memberCount?.toLocaleString("en-US") ?? "?"} members${g.id === sel ? " · picked" : ""}</span></span>
          </button>`)}</div>`
        : url ? this.health([{ id: "poll", label: "Waiting for your server", state: "warn", detail: "Checking every 3 seconds…" }]) : nothing}
      ${sel ? html`<div><button class="cmx-btn primary" data-testid="server-continue" @click=${() => this.go(4)}>Continue ${icon("arrowRight")}</button></div>` : nothing}
    `;
  }

  // ── 4. Choose features ──────────────────────────────────────────────────

  private stepFeatures() {
    const spec = (x: ChannelPurpose) => channelCreateSpec(this.settings ?? {}, x).name;
    const purposeName = (p: ChannelPurpose | ChannelPurpose[]) => (Array.isArray(p) ? p.map((x) => `#${spec(x)}`).join(" or ") : `#${spec(p)}`);
    const count = FEATURES.filter((f) => this.featureDraft[f]).length;
    const current = this.settings?.template ?? "custom";
    return html`
      ${this.head("Choose what to turn on", "Start from a template for your kind of community (it sets neutral wording, questions, rules and next steps you can edit later on Customize), then pick the jobs you want help with. Everything starts in test mode until you flip that feature's Go live switch in step 8.")}
      <div class="cmx-label">Start from a template</div>
      <div class="cmx-templates" data-testid="template-picker">${templateSummaries().map((t: TemplateSummary) => html`<button class="cmx-template ${current === t.id ? "sel" : ""}" data-template=${t.id} ?disabled=${this.busy}
          @click=${() => this.applyTemplate(t.id)}><b>${t.label}</b><span>${t.description}</span><small>Next steps: ${t.offers.join(", ")}</small></button>`)}</div>
      <div class="cmx-features" data-testid="feature-picker" data-learn-id="community-features">${FEATURES.map((f) => {
        const m = FEATURE_META[f];
        const on = this.featureDraft[f];
        return html`<label class="cmx-feature ${on ? "on" : ""}" data-feature=${f}>
          <input type="checkbox" class="cmx-switch" .checked=${on} @change=${(e: Event) => (this.featureDraft = { ...this.featureDraft, [f]: (e.target as HTMLInputElement).checked })} />
          <span class="cmx-feature-b"><b>${m.label}</b><span>${m.oneLiner}</span>
            ${m.channels.length ? html`<small>Uses ${m.channels.map(purposeName).join(", ")}</small>` : nothing}</span>
        </label>`;
      })}</div>
      <div class="cmx-row"><span class="cmx-note">${count} of ${FEATURES.length} on</span>
        <button class="cmx-btn primary" data-testid="save-features" ?disabled=${this.busy || !count} @click=${() => this.run(async () => {
          const r = await this.api!.saveFeatures(this.featureDraft);
          this.settings = r.settings;
          await this.reloadState();
          await this.go(5);
        })}>${icon("save")} Save & continue</button></div>
    `;
  }

  // ── 5. Channels & roles ─────────────────────────────────────────────────

  private stepMapping() {
    const d = this.discovery;
    if (!d) return html`${this.head("Channels and roles", "Pick your server first (step 3).")}`;
    const feats = this.settings!.features!;
    const needC = neededPurposes(feats);
    const needR = neededRoles(feats);
    const unmet = unmetPurposes(feats, this.channelMap);
    const text = d.channels.filter(isText);
    const channelRow = (p: ChannelPurpose) => {
      const meta = purposeMeta(p);
      const value = this.channelMap[p];
      return html`<div class="cmx-map-item ${unmet.has(p) ? "missing" : ""}" data-purpose=${p}>
        <span class="cmx-label">${meta.label}${needC.has(p) ? html` <em class="need">needed</em>` : nothing}${this.suggested.has(`channel:${p}`) && value ? html` <em class="auto">auto</em>` : nothing}</span>
        <select class="cmx-select" @change=${(e: Event) => (this.channelMap = { ...this.channelMap, [p]: (e.target as HTMLSelectElement).value || undefined })}>
          <option value="">— none —</option>
          ${text.map((c) => html`<option value=${c.id} ?selected=${value === c.id}>#${c.name}</option>`)}
        </select>
        <small>${meta.hint}</small>
        ${!value && (unmet.has(p) || !needC.has(p)) ? html`<button class="cmx-btn sm" ?disabled=${this.busy} data-testid="create-channel-${p}" @click=${() => this.createChannel(p)}>${icon("plus")} Create #${channelCreateSpec(this.settings ?? {}, p).name}${channelCreateSpec(this.settings ?? {}, p).private ? " (staff only)" : ""}</button>` : nothing}
      </div>`;
    };
    const roleRow = (r: RolePurpose) => {
      const label = ROLE_PURPOSES.find((x) => x.id === r)?.label ?? roleCreateSpec(this.settings ?? {}, r).name;
      const value = this.roleMap[r];
      return html`<div class="cmx-map-item ${needR.has(r) && !value ? "missing" : ""}">
        <span class="cmx-label">${label}${needR.has(r) ? html` <em class="need">needed</em>` : nothing}${this.suggested.has(`role:${r}`) && value ? html` <em class="auto">auto</em>` : nothing}</span>
        <select class="cmx-select" @change=${(e: Event) => (this.roleMap = { ...this.roleMap, [r]: (e.target as HTMLSelectElement).value || undefined })}>
          <option value="">— none —</option>
          ${d.roles.filter((x) => !x.managed).map((x) => html`<option value=${x.id} ?selected=${value === x.id}>@${x.name}${x.aboveBot ? " (above the bot)" : ""}</option>`)}
        </select>
        ${!value ? html`<button class="cmx-btn sm" ?disabled=${this.busy} data-testid="create-role-${r}" @click=${() => this.createRole(r)}>${icon("plus")} Create @${roleCreateSpec(this.settings ?? {}, r).name}</button>` : nothing}
      </div>`;
    };
    const optionalC = CHANNEL_PURPOSES.map((p) => p.id).filter((p) => !needC.has(p) && (feats.onboarding.on || !p.startsWith("offer-")));
    const interestRoles = [...new Set(offersOf(this.settings).map(roleKeyOf))] as RolePurpose[];
    const roleIds = [...ROLE_PURPOSES.map((r) => r.id), ...(feats.onboarding.on ? interestRoles : [])];
    const missing = unmet.size + [...needR].filter((r) => !this.roleMap[r]).length;
    return html`
      ${this.head("Channels and roles", "Tell the bot which of your channels and roles to use. We filled in what we could from the names. Anything missing? Press Create and the bot makes it for you.")}
      ${this.health([
        ...d.checks,
        { id: "mapped", label: "Needed by your features", state: missing ? "fail" : "ok", detail: missing ? `${missing} still to pick` : "All set" },
      ])}
      <div class="cmx-row"><button class="cmx-btn sm" ?disabled=${this.busy} @click=${() => this.run(() => this.loadDiscovery(true))}>${icon("wand")} Auto-detect again</button></div>
      <div class="cmx-label">Channels your features need</div>
      <div class="cmx-map" data-testid="needed-channels" data-learn-id="community-mapping">${[...needC].map(channelRow)}${needC.has("test") ? nothing : channelRow("test")}</div>
      <details class="cmx-more"><summary>Optional channels (${optionalC.filter((p) => p !== "test").length})</summary>
        <div class="cmx-map">${optionalC.filter((p) => p !== "test").map(channelRow)}</div></details>
      <div class="cmx-label">Roles</div>
      <div class="cmx-map" data-testid="roles">${roleIds.filter((r) => needR.has(r) || ["staff", "moderator", "tester"].includes(r)).map(roleRow)}</div>
      ${feats.onboarding.on ? html`<details class="cmx-more"><summary>Interest roles (optional)</summary><div class="cmx-map">${roleIds.filter((r) => r.startsWith("interest-") || r === "onboarder").map(roleRow)}</div></details>` : nothing}
      ${feats.disclaimer.on ? html`<div class="cmx-label">Disclaimer channels (your disclaimer is attached there)</div>
        <div class="cmx-offers">${text.map((c) => html`<button class="cmx-chip ${this.trading.includes(c.id) ? "on" : ""}" @click=${() => (this.trading = this.trading.includes(c.id) ? this.trading.filter((x) => x !== c.id) : [...this.trading, c.id])}>#${c.name}</button>`)}</div>` : nothing}
      <div><button class="cmx-btn primary" data-testid="save-mapping" ?disabled=${this.busy} @click=${() => this.run(async () => {
        const r = await this.api!.saveMapping({ channelMap: this.channelMap, roleMap: this.roleMap, tradingChannelIds: this.trading });
        this.settings = r.settings;
        this.issues = r.issues;
        if (!r.issues.length) {
          await this.reloadState();
          await this.go(6);
        }
      })}>${icon("save")} Save & continue</button></div>
    `;
  }

  private applyTemplate(id: TemplateId) {
    if (!(TEMPLATE_IDS as string[]).includes(id)) return;
    const s = this.settings;
    if (s && s.template && s.template !== id && s.template !== "custom" && s.mode !== "setup" && !confirm("Apply this template? Your wording, questions, rules, next steps and auto-responses are replaced. Channels, roles and live features stay as they are.")) return;
    if (s && s.template === "custom" && !confirm("Apply this template? Your edited wording, questions, rules, next steps and auto-responses are replaced. Channels and roles stay.")) return;
    void this.run(async () => {
      const r = await this.api!.applyTemplate(id);
      this.settings = r.settings;
      this.hydrate(r.settings);
      this.notice = `Template applied: ${templateSummaries().find((t) => t.id === id)?.label ?? id}. Edit anything on the Customize tab.`;
      this.dispatchEvent(new CustomEvent("community-changed", { bubbles: true, composed: true }));
    });
  }

  private createChannel(p: ChannelPurpose) {
    void this.run(async () => {
      const r = await this.api!.createChannel(p);
      this.channelMap = { ...this.channelMap, [p]: r.channel.id };
      this.settings = r.settings;
      await this.loadDiscovery(false);
      this.notice = `Created #${r.channel.name}.`;
    });
  }

  private createRole(r: RolePurpose) {
    void this.run(async () => {
      const res = await this.api!.createRole(r);
      this.roleMap = { ...this.roleMap, [r]: res.role.id };
      this.settings = res.settings;
      await this.loadDiscovery(false);
      this.notice = `Created @${res.role.name}.`;
    });
  }

  // ── 6. Fine-tune ───────────────────────────────────────────────────────

  private stepTune() {
    const f = this.settings!.features!;
    const sec = (id: string, title: string, sub: string, body: () => TemplateResult) =>
      html`<details class="cmx-tune" data-tune=${id}><summary><b>${title}</b><span>${sub}</span></summary><div class="cmx-tune-b">${body()}</div></details>`;
    return html`
      ${this.head("Fine-tune (optional)", "Sensible defaults are already set. Open a section only if you want to change the wording or how strict things are.")}
      <div class="cmx-col">
        ${f.greeting.on ? sec("greeting", "Welcome greeting", "What new members read", () => this.tuneGreeting()) : nothing}
        ${f.moderation.on ? sec("moderation", "Moderation", `${PRESET_COPY[this.preset].title}: how strict the bot is`, () => this.tuneModeration()) : nothing}
        ${f.onboarding.on ? sec("onboarding", "Verify, questions & leads", `${this.questions.length} questions, welcome DM, where people are pointed`, () => this.tuneIntake()) : nothing}
        ${f.onboarding.on || f.tickets.on || f.guide.on ? sec("team", "Your team", `${this.team.filter((t) => t.active).length} member(s): who gets leads and hand-offs`, () => this.tuneTeam()) : nothing}
        ${f.disclaimer.on ? sec("disclaimer", "Risk disclaimer", "The text and how often it's repeated", () => this.tuneCompliance()) : nothing}
        ${f.guide.on ? html`<div class="cmx-banner">${icon("messageSquare")}<span>1:1 guide threads have their own settings (when to open one, caps, staff roles) on the <b>1:1 Guides</b> tab after setup. They start in staff test mode.</span></div>` : nothing}
      </div>
      <div><button class="cmx-btn primary" data-testid="tune-continue" @click=${() => this.go(7)}>Looks good ${icon("arrowRight")}</button></div>
    `;
  }

  private tuneGreeting() {
    const s = this.settings!;
    const preview = { ...s, greetingIntro: this.greetingIntro };
    return html`
      <label><span class="cmx-label">Line 1 of the greeting ("① Read #start-here: …")</span>
        <input class="cmx-input" .value=${this.greetingIntro} placeholder="read the rules and grab your roles" @input=${(e: Event) => (this.greetingIntro = (e.target as HTMLInputElement).value)} /></label>
      <label><span class="cmx-label">Link buttons under the greeting (one per line: Label | https://link, up to 5)</span>
        <textarea class="cmx-textarea" placeholder="Our website | https://example.com" .value=${this.greetingLinksText} @input=${(e: Event) => (this.greetingLinksText = (e.target as HTMLTextAreaElement).value)}></textarea></label>
      <div class="cmx-preview"><span class="who">${s.guildName ?? "Your server"}</span><span class="bot">BOT</span>
        <div style="margin-top:4px;white-space:pre-line">Welcome @new-member!<br />① Read #start-here: ${preview.greetingIntro || "read the rules"}<br />② Say hi in #introductions<br />③ Questions? #support</div></div>
      <div><button class="cmx-btn primary" ?disabled=${this.busy} @click=${() => this.run(async () => {
        const links = this.greetingLinksText.split("\n").map((l) => l.split("|").map((x) => x.trim())).filter((x) => x.length === 2 && x[0] && x[1]).map(([label, url]) => ({ label: label!, url: url! }));
        const r = await this.api!.saveGreeting({ greetingIntro: this.greetingIntro, greetingLinks: links });
        this.settings = r.settings;
        this.notice = "Greeting saved.";
      })}>${icon("save")} Save greeting</button></div>`;
  }

  private tuneIntake() {
    const total = weightTotal(this.questions);
    const set = (qi: number, patch: Partial<IntakeQuestion>) => {
      this.questions = this.questions.map((q, i) => (i === qi ? { ...q, ...patch } : q));
    };
    const setOpt = (qi: number, oi: number, patch: Record<string, unknown>) => {
      set(qi, { options: this.questions[qi]!.options.map((o, j) => (j === oi ? { ...o, ...patch } : o)) });
    };
    return html`
      <p class="cmx-note">After Verify, members answer these as Discord menus. Each answer gives points (0–100); the weights add up to 100 and make the lead score. 60 or more is a hot lead and goes straight to your team.</p>
      ${this.health([
        { id: "weights", label: "Weights", state: total === 100 ? "ok" : "fail", detail: `${total} / 100` },
        { id: "count", label: "Questions", state: this.questions.length <= 5 ? "ok" : "fail", detail: `${this.questions.length} (max 5)` },
      ])}
      <div class="cmx-split">
        <div class="cmx-col">${this.questions.map((q, qi) => html`<div class="cmx-q">
          <div class="cmx-q-h"><input class="cmx-input" .value=${q.label} @input=${(e: Event) => set(qi, { label: (e.target as HTMLInputElement).value })} />
            <input class="cmx-input" type="number" min="0" max="100" title="Weight" .value=${String(q.weight)} @input=${(e: Event) => set(qi, { weight: Number((e.target as HTMLInputElement).value) })} /></div>
          ${q.options.map((o, oi) => html`<div class="cmx-opt">
            <input class="cmx-input" .value=${o.label} @input=${(e: Event) => setOpt(qi, oi, { label: (e.target as HTMLInputElement).value })} />
            <input class="cmx-input" type="number" min="0" max="100" title="Points" .value=${String(o.points)} @input=${(e: Event) => setOpt(qi, oi, { points: Number((e.target as HTMLInputElement).value) })} />
            <select class="cmx-select" title="Where this answer points" @change=${(e: Event) => setOpt(qi, oi, { offer: ((e.target as HTMLSelectElement).value || undefined) as Offer | undefined })}>
              <option value="">— none</option>${offersOf(this.settings).map((of) => html`<option value=${of.id} ?selected=${o.offer === of.id}>${of.label}</option>`)}
              <option value="none" ?selected=${o.offer === "none"}>No preference</option>
            </select></div>`)}
        </div>`)}</div>
        <div class="cmx-col">
          <label><span class="cmx-label">Welcome DM ({name} = member, {server} = server name, {offers} = their next step)</span><textarea class="cmx-textarea" .value=${this.welcomeDm} @input=${(e: Event) => (this.welcomeDm = (e.target as HTMLTextAreaElement).value)}></textarea></label>
          <div class="cmx-label">Preview</div>
          <div class="cmx-preview" data-testid="welcome-preview"><span class="who">Community Manager</span><span class="bot">BOT</span>
            <div style="margin-top:4px;white-space:pre-line">${renderWelcomeDm(this.welcomeDm, "maya", { ...this.settings, channelMap: this.channelMap, offerLinks: this.offerLinks, guildName: this.settings?.guildName ?? null })}</div></div>
          ${this.renderRoutingMatrix()}
          <div class="cmx-banner">${icon("sliders")}<span>Names, wording, channels and links of your next steps (and which ones need an age or eligibility check) are edited on the <b>Customize</b> tab.</span></div>
        </div>
      </div>
      <div class="cmx-row"><span class="cmx-weights ${total === 100 ? "good" : "bad"}">Weights: ${total} / 100</span>
        <button class="cmx-btn primary" ?disabled=${this.busy} @click=${() => this.run(async () => {
          const r = await this.api!.saveQuestions(this.questions, this.welcomeDm, this.offerLinks);
          this.settings = r.settings;
          this.issues = r.issues;
          if (!r.issues.length) this.notice = "Questions saved.";
        })}>${icon("save")} Save questions</button></div>
    `;
  }

  private renderRoutingMatrix() {
    const rows = routingMatrix(this.questions, this.settings ? { ...this.settings, channelMap: this.channelMap, offerLinks: this.offerLinks } : null);
    const labels = offerLabels(this.settings);
    return html`<div class="cmx-label">Who goes where (everyone gets a next step)</div>
      <div class="cmx-matrix" data-testid="routing-matrix">${rows.map((r) => html`<div class="cmx-matrix-row ${r.id === "fallback" ? "fallback" : ""}">
        <span class="who">${r.who}</span>
        <span class="offers"><span class="cmx-offer">${labels[r.route.primaryOffer]}</span>${r.route.secondaryOffer !== r.route.primaryOffer ? html`<span class="cmx-offer2">+ ${labels[r.route.secondaryOffer]}</span>` : nothing}</span>
        <span class="cta">${r.route.cta.split("\n")[0]}</span></div>`)}</div>`;
  }

  private tuneModeration() {
    return html`
      <p class="cmx-note">Scam links and banned claims are deleted in seconds and the author gets a 1 hour timeout. Bans, kicks and longer timeouts always wait for your OK (here, on Telegram and on mobile).</p>
      <div class="cmx-presets">${(["relaxed", "standard", "strict"] as ModPreset[]).map((p) => html`<button class="cmx-preset ${this.preset === p ? "sel" : ""}" @click=${() => (this.preset = p)}><b>${PRESET_COPY[p].title}</b><span>${PRESET_COPY[p].body}</span></button>`)}</div>
      <div class="cmx-row">
        <label class="grow"><span class="cmx-label">Extra phrases to remove (one per line)</span><textarea class="cmx-textarea" .value=${this.claimsText} @input=${(e: Event) => (this.claimsText = (e.target as HTMLTextAreaElement).value)}></textarea></label>
        <label class="grow"><span class="cmx-label">Extra scam websites (one per line)</span><textarea class="cmx-textarea" .value=${this.domainsText} @input=${(e: Event) => (this.domainsText = (e.target as HTMLTextAreaElement).value)}></textarea></label>
      </div>
      <div><button class="cmx-btn primary" ?disabled=${this.busy} @click=${() => this.run(async () => {
        const r = await this.api!.savePreset({ preset: this.preset, extraBannedClaims: parseList(this.claimsText), extraScamDomains: parseList(this.domainsText) });
        this.settings = r.settings;
        this.notice = "Moderation saved.";
      })}>${icon("save")} Save moderation</button></div>`;
  }

  private tuneTeam() {
    const set = (i: number, patch: Partial<TeamMember>) => (this.team = this.team.map((t, j) => (j === i ? { ...t, ...patch } : t)));
    return html`
      <p class="cmx-note">Add the people who help run the server by Discord user id (in Discord: Settings → Advanced → Developer Mode on, then right-click a name → Copy User ID). Leads go to the least-busy onboarder.</p>
      ${this.team.map((t, i) => html`<div class="cmx-team-row">
        <input class="cmx-input cmx-mono" placeholder="Discord user id" .value=${t.discordId} @input=${(e: Event) => set(i, { discordId: (e.target as HTMLInputElement).value.trim() })} />
        <input class="cmx-input" placeholder="Name" .value=${t.name} @input=${(e: Event) => set(i, { name: (e.target as HTMLInputElement).value })} />
        <select class="cmx-select" @change=${(e: Event) => set(i, { role: (e.target as HTMLSelectElement).value as TeamMember["role"] })}>
          ${(["onboarder", "moderator", "manager"] as const).map((r) => html`<option value=${r} ?selected=${t.role === r}>${r}</option>`)}</select>
        <button class="cmx-btn sm" title="Remove" @click=${() => (this.team = this.team.filter((_, j) => j !== i))}>${icon("trash")}</button>
      </div>`)}
      <div class="cmx-row">
        <button class="cmx-btn" @click=${() => (this.team = [...this.team, { discordId: "", name: "", role: "onboarder", offers: [], active: true }])}>${icon("personPlus")} Add someone</button>
        <button class="cmx-btn primary" ?disabled=${this.busy} @click=${() => this.run(async () => {
          this.team = (await this.api!.saveTeam(this.team)).team;
          this.notice = "Team saved.";
        })}>${icon("save")} Save team</button>
      </div>`;
  }

  private tuneCompliance() {
    return html`
      <p class="cmx-note">Attached to every bot message in your trading channels and re-posted every N messages. This is a starting draft: have it checked by someone qualified before you rely on it.</p>
      <label><span class="cmx-label">Risk disclaimer</span><textarea class="cmx-textarea" .value=${this.disclaimer} @input=${(e: Event) => (this.disclaimer = (e.target as HTMLTextAreaElement).value)}></textarea></label>
      <div class="cmx-row">
        <label style="min-width:200px"><span class="cmx-label">Re-post every N messages</span><input class="cmx-input" type="number" min="5" max="500" .value=${String(this.repostEvery)} @input=${(e: Event) => (this.repostEvery = Number((e.target as HTMLInputElement).value))} /></label>
        <label class="grow"><span class="cmx-label">Blocked regions (comma separated)</span><input class="cmx-input" .value=${this.regionsText} @input=${(e: Event) => (this.regionsText = (e.target as HTMLInputElement).value)} /></label>
      </div>
      <div><button class="cmx-btn primary" ?disabled=${this.busy || !this.disclaimer.trim()} @click=${() => this.run(async () => {
        const r = await this.api!.savePreset({ preset: this.preset, compliance: { disclaimer: this.disclaimer, repostEvery: this.repostEvery, blockedRegions: parseList(this.regionsText) } });
        this.settings = r.settings;
        this.notice = "Disclaimer saved.";
      })}>${icon("save")} Save disclaimer</button></div>`;
  }

  // ── 7. Check my setup ───────────────────────────────────────────────────

  private async runCheck() {
    this.check = await this.api!.check();
    await this.reloadState();
  }

  private stepCheck() {
    const c = this.check;
    const counts = c ? checkCounts(c.items) : null;
    const s = this.settings!;
    return html`
      ${this.head("Check my setup", "One click checks everything: your bot, its switches, the server, and every channel and role it uses. Anything red has a fix button next to it.")}
      <div class="cmx-row">
        <button class="cmx-btn primary" data-testid="run-check" data-learn-id="community-check" ?disabled=${this.busy} @click=${() => this.run(() => this.runCheck())}>${icon("shieldCheck")} ${c ? "Check again" : "Check my setup"}</button>
        ${counts ? html`<span class="cmx-score-line" data-testid="check-summary"><b class="ok">${counts.ok} green</b>${counts.warn ? html` · <b class="warn">${counts.warn} to look at</b>` : nothing}${counts.fail ? html` · <b class="fail">${counts.fail} to fix</b>` : nothing}</span>` : nothing}
      </div>
      ${c ? this.renderChecklist(c.items) : nothing}
      <div class="cmx-modes">
        <div class="cmx-preset ${s.mode !== "setup" ? "sel" : ""}">
          <b>${icon("eye")} Test mode</b>
          <span>The bot watches your server and writes down what it would do, but doesn't do anything yet. You'll switch features on one at a time in the next step.</span>
          ${s.mode === "setup"
            ? html`<button class="cmx-btn primary" data-testid="start-test-mode" ?disabled=${this.busy || !c || counts!.fail > 0} title=${!c ? "Run the check first" : counts!.fail ? "Fix the red items first" : ""}
                @click=${() => this.run(async () => {
                  const r = await this.api!.goLive("shadow");
                  if (!r.ok) {
                    this.issues = r.blockers ?? [];
                    return;
                  }
                  await this.reloadState();
                  await this.go(8);
                })}>${icon("play")} Start test mode</button>`
            : html`<span class="cmx-pill cmx-tone-shadow"><span class="cmx-dot"></span>Running</span>`}
        </div>
        <div class="cmx-preset">
          <b>${icon("bot")} Dry run (optional)</b>
          <span>Plays a pretend member through every feature inside InfiniBot, without touching Discord at all.</span>
          <button class="cmx-btn" data-testid="dry-run" ?disabled=${this.busy} @click=${() => this.run(async () => { this.dryRun = await this.api!.testRun(); await this.reloadState(); })}>${icon("play")} ${this.dryRun ? "Run again" : "Run dry run"}</button>
        </div>
      </div>
      ${this.dryRun ? html`<ul class="cmx-steprun">${this.dryRun.steps.map((x) => html`<li class=${x.ok ? "ok" : "fail"}>${icon(x.ok ? "checkCircle" : "xCircle")}<b>${x.label}</b><span>${x.detail}</span></li>`)}</ul>` : nothing}
      ${s.mode !== "setup" ? html`<div><button class="cmx-btn primary" @click=${() => this.go(8)}>Continue ${icon("arrowRight")}</button></div>` : nothing}
    `;
  }

  renderChecklist(items: SetupCheckItem[]) {
    return html`<div class="cmx-checkgroups" data-testid="checklist">${groupChecks(items).map(
      (g) => html`<div class="cmx-checkgroup"><div class="cmx-label">${g.label}</div><ul class="cmx-checklist">${g.items.map(
        (i) => html`<li class=${i.state} data-check=${i.id}>${icon(i.state === "ok" ? "checkCircle" : i.state === "warn" ? "alertCircle" : "xCircle")}<b>${i.label}</b>
          <span>${i.detail}${i.fix && i.state !== "ok" ? html`<span class="fix">${this.fixButton(i)}</span>` : nothing}</span></li>`,
      )}</ul></div>`,
    )}</div>`;
  }

  private fixButton(i: SetupCheckItem) {
    const f = i.fix!;
    if (f.action === "create-channel" && f.purpose) {
      return html`<button class="cmx-btn sm primary" ?disabled=${this.busy} @click=${() => this.run(async () => { await this.api!.createChannel(f.purpose!); await this.runCheck(); })}>${icon("plus")} ${f.label}</button>`;
    }
    if (f.action === "create-role" && f.purpose) {
      return html`<button class="cmx-btn sm primary" ?disabled=${this.busy} @click=${() => this.run(async () => { await this.api!.createRole(f.purpose!); await this.runCheck(); })}>${icon("plus")} ${f.label}</button>`;
    }
    if (f.action === "enable-discord") {
      return html`<button class="cmx-btn sm primary" ?disabled=${this.busy} data-testid="enable-discord" @click=${() => this.run(async () => {
        if (!confirm("Turn on InfiniBot's Discord connection? InfiniBot restarts once (about 20 seconds).")) return;
        const r = await this.api!.enableDiscord(true);
        if (r.restarting) this.waitForRestart(this.step);
      })}>${icon("plug")} ${f.label}</button>`;
    }
    if (f.href) return html`<a class="cmx-btn sm" href=${f.href} target="_blank" rel="noopener">${icon("externalLink")} ${f.label}</a>`;
    if (f.step) return html`<button class="cmx-btn sm" @click=${() => this.go(f.step as WizardStepN)}>${icon("arrowRight")} ${f.label}</button>`;
    return html`<span class="cmx-note">${f.label}</span>`;
  }

  // ── 8. Test & go live ───────────────────────────────────────────────────

  private stepLive() {
    const feats = this.status?.features ?? this.settings!.features!;
    const on = FEATURES.filter((f) => feats[f].on);
    const off = FEATURES.filter((f) => !feats[f].on);
    return html`
      ${this.head("Send a test, then go live", "For each feature: press Send a test. The bot posts a real sample where only your staff can see it (your bot test channel or a private thread). If it looks right, flip Go live. You can always switch a feature back to test mode or pause everything.")}
      ${this.settings!.mode === "setup" ? html`<div class="cmx-banner warn">${icon("alert")}<span>Start test mode first (step 7).</span><button class="cmx-btn sm" @click=${() => this.go(7)}>Go to step 7</button></div>` : nothing}
      <div class="cmx-golive" data-testid="go-live-list" data-learn-id="community-golive">${on.map((f) => this.featureCard(f, feats[f]))}</div>
      ${off.length ? html`<p class="cmx-note">Turned off: ${off.map((f) => FEATURE_META[f].label).join(", ")}. <a href="#" @click=${(e: Event) => { e.preventDefault(); void this.go(4); }}>Change features</a></p>` : nothing}
      <div><button class="cmx-btn primary" data-testid="open-dashboard" @click=${() => this.dispatchEvent(new CustomEvent("community-done", { bubbles: true, composed: true }))}>${icon("layoutGrid")} Open the dashboard</button></div>
    `;
  }

  featureCard(f: Feature, st: FeatureState) {
    const m = FEATURE_META[f];
    const stage = featureStage(st);
    const t = st.test;
    const canLive = Boolean(t?.ok) && this.settings!.mode !== "setup";
    return html`<div class="cmx-fcard ${stage}" data-feature=${f}>
      <div class="cmx-fcard-h"><b>${m.label}</b><span class="cmx-stage ${stage}" data-testid="stage-${f}">${STAGE_LABEL[stage]}</span></div>
      <p>${m.oneLiner}</p>
      ${t ? html`<div class="cmx-test ${t.ok ? "ok" : "fail"}">${icon(t.ok ? "checkCircle" : "xCircle")}<span>${t.ok ? "Test passed" : "Test failed"} · ${t.detail}</span></div>
          ${t.steps.length ? html`<ul class="cmx-mini">${t.steps.map((x) => html`<li class=${x.ok ? "ok" : "fail"}>${icon(x.ok ? "check" : "x")} ${x.label}: ${x.detail}</li>`)}</ul>` : nothing}` : nothing}
      <div class="cmx-fcard-a">
        <button class="cmx-btn sm" data-testid="test-${f}" ?disabled=${this.busy || this.testing !== null} @click=${() => this.sendTest(f)}>${icon(this.testing === f ? "loader" : "send")} ${this.testing === f ? "Sending…" : t ? "Send another test" : "Send a test"}</button>
        <label class="cmx-golive-switch ${canLive ? "" : "disabled"}" title=${canLive ? "" : "Send a test that passes first"}>
          <input type="checkbox" class="cmx-switch" data-testid="live-${f}" .checked=${st.live} ?disabled=${this.busy || (!canLive && !st.live)}
            @change=${(e: Event) => this.setLive(f, (e.target as HTMLInputElement).checked)} />
          <span>${st.live ? "Live" : "Go live"}</span>
        </label>
      </div>
    </div>`;
  }

  private sendTest(f: Feature) {
    this.testing = f;
    void this.run(async () => {
      try {
        const r = await this.api!.featureTest(f);
        await this.reloadState();
        this.notice = r.test.ok ? `${FEATURE_META[f].label}: test sent. Check it in Discord, then flip Go live.` : null;
        if (!r.test.ok) this.err = `${FEATURE_META[f].label}: ${r.test.detail}`;
      } finally {
        this.testing = null;
      }
    });
  }

  private setLive(f: Feature, live: boolean) {
    void this.run(async () => {
      const post = live && f === "onboarding" ? confirm("Post the Verify panel in your start channel now?") : false;
      const r = await this.api!.featureGoLive(f, live, post);
      if (!r.ok) this.issues = r.blockers ?? [];
      await this.reloadState();
      if (r.ok) this.notice = `${FEATURE_META[f].label} ${live ? "is live" : "is back in test mode"}.`;
    });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "community-setup-wizard": CommunitySetupWizard;
  }
}
