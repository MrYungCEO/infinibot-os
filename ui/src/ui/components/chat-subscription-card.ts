/**
 * <ib-chat-subscription-card> — a chat turn routed through the user's own AI
 * account (ChatGPT / Grok / Google / Claude) failed. Shows one friendly
 * sentence and ONE fix:
 *
 *   subscription_signed_out  "Sign in again"            browser sign-in for the active account, then a test message
 *   subscription_limit       "Switch to Gemini"  set up / connect Google; else "Try again in X min"
 *   subscription_missing     "Set it up again"          reinstall + sign in + test message (same flow as onboarding)
 *   timeout / failed         "Try again"                resend the last message
 *
 *   every other brain failure (chat/brain-issue.ts: bad/missing key, 401/403,
 *   quota, billing, outage, no brain, model gone)
 *                            "Fix in AI Brain setup"    /setup?step=model focused on the provider
 *
 * Every card also links "Fix in AI Brain setup" when its primary is an
 * in-place fix. Fires `brain-setup` (detail: { route, provider }, cancelable:
 * the chat stashes the draft and navigates; uncancelled → the card navigates),
 * `resend` (detail: { text }) when the user should send the message again,
 * and `dismiss`. The fix flows reuse onboarding/cli-setup.ts.
 *
 * Raw-error kinds the shared classifier (src/shared/brain-errors.ts) knows get
 * their own fix in place:
 *   model_unavailable  inline model picker (the CLI's own model list) → resend
 *   cli_outdated       "Update <CLI>" one click, with progress → resend
 *   tool_schema        "Restart this chat" (InfiniBot already fixed the tool list)
 * Every card keeps "Show details" with the raw error, copyable.
 *
 * Copy rules: plain sentences, no jargon, no emoji; raw errors only in details.
 */
import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { CliRoutingModel, type SubscriptionErrorCode } from "../controllers/cli-routing";
import { getGatewayClient } from "../gateway-client.js";
import { icon } from "../icons";
import { CliSetupRunner, GOOGLE_ID } from "../onboarding/cli-setup";
import { brainSetupRoute, type BrainIssueKind } from "../chat/brain-issue";
import { brainBackendLabel, classifyBrainError, type BrainErrorInfo } from "../../../../src/shared/brain-errors.js";
import { loadCliModels, type CliModelOption } from "../chat/cli-models";
import type { CliBackendId } from "../chat/chat-route";
import "./brain-error-details";
import {
  BRAIN_CONNECTED_EVENT,
  openBrainSetupInApp,
  startBrainConnect,
  type BrainConnectedDetail,
} from "./brain-connect-sheet";

let cardSeq = 0;

const TITLE: Record<string, string> = {
  subscription_limit: "You've reached your plan's limit for now",
  subscription_signed_out: "You're signed out",
  subscription_missing: "Your AI app needs setting up again",
  subscription_timeout: "That took too long",
  subscription_unsupported: "This account can't be used here",
  subscription_plan: "Your plan doesn't include this",
  subscription_untrusted: "Gemini CLI couldn't start",
  subscription_failed: "That message didn't go through",
};

/** "resets in 2 hours" / "try again in 45 minutes" → minutes, when present. */
export function parseRetryMinutes(text: string): number | null {
  const m = text.match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/i);
  if (!m) return null;
  const n = parseFloat(m[1]!);
  if (!Number.isFinite(n) || n <= 0) return null;
  return /^h/i.test(m[2]!) ? Math.round(n * 60) : Math.round(n);
}

@customElement("ib-chat-subscription-card")
export class ChatSubscriptionCard extends LitElement {
  @property() code: SubscriptionErrorCode | string = "subscription_failed";
  @property() message = "";
  /** The user's last message (resent after a fix). */
  @property() text = "";
  /** Non-subscription brain failures: kind + headline + reason (chat/brain-issue.ts). */
  @property() kind: BrainIssueKind | "" = "";
  @property() heading = "";
  @property() reason = "";
  /** Provider / CLI backend to focus in setup. */
  @property() provider = "";
  /** CLI backend of the failed turn (claude-code / codex / grok / gemini / opencode), when known. */
  @property() backend = "";
  /** Model the failed turn used, when known. */
  @property() failedModel = "";
  /** Chat session (for switching its model); defaults to ?session= in the URL. */
  @property() sessionKey = "";
  @state() private models: CliModelOption[] | null = null;
  @state() private pickedModel = "";
  @state() private busy = "";
  @state() private progress = 0;
  @state() private progressLog: string[] = [];
  @state() private fixError = "";

  private model = new CliRoutingModel(this, () => getGatewayClient(), { onSignedIn: (id) => this.runner.onSignedIn(id) });
  private runner = new CliSetupRunner(this, this.model, null, { onUseApiKey: () => this.openSetup() });
  @state() private loaded = false;
  @state() private pasted = "";
  /** "Choose another AI": the other key-less brains, connected right here. */
  @state() private choosing = false;
  private readonly source = `subscription-card:${++cardSeq}`;

  connectedCallback(): void {
    super.connectedCallback();
    void this.model.load(true).then(() => (this.loaded = true));
    window.addEventListener(BRAIN_CONNECTED_EVENT, this.onBrainConnected);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(BRAIN_CONNECTED_EVENT, this.onBrainConnected);
  }

  /** The brain this card started connecting is the default now: send the message again. */
  private onBrainConnected = (ev: Event) => {
    const d = (ev as CustomEvent<BrainConnectedDetail>).detail;
    if (d?.source !== this.source) return;
    this.choosing = false;
    this.resend();
  };

  private connectOther(id: string, label: string): void {
    startBrainConnect(id, { source: this.source, label, ...(this.text ? { pendingText: this.text } : {}) });
  }


  /** Classified raw error (shared with Settings › Coders). */
  private get info(): BrainErrorInfo {
    return classifyBrainError(this.message || this.reason, {
      backend: this.backend || undefined,
      model: this.failedModel || undefined,
    });
  }

  /** Kinds this card fixes in place from the raw error. */
  private special(info: BrainErrorInfo): boolean {
    return info.kind === "tool_schema" || info.kind === "model_unavailable" || info.kind === "cli_outdated";
  }

  private chatKey(): string {
    if (this.sessionKey) return this.sessionKey;
    try {
      return new URL(window.location.href).searchParams.get("session")?.trim() ?? "";
    } catch {
      return "";
    }
  }

  private async ensureModels(info: BrainErrorInfo): Promise<void> {
    if (this.models) return;
    const backend = (info.backend === "grok-build" ? "grok" : info.backend) as CliBackendId | undefined;
    const all = await loadCliModels(getGatewayClient());
    const entry = backend ? all[backend] : undefined;
    const bad = (info.model ?? "").toLowerCase();
    this.models = (entry?.models ?? []).filter((m) => m.id.toLowerCase() !== bad);
    if (!this.pickedModel) this.pickedModel = entry?.defaultModel && entry.defaultModel.toLowerCase() !== bad ? entry.defaultModel : (this.models[0]?.id ?? "");
  }

  private async useModel(info: BrainErrorInfo): Promise<void> {
    const model = this.pickedModel;
    if (!model) return;
    this.busy = "model";
    this.fixError = "";
    try {
      const client = getGatewayClient();
      const key = this.chatKey();
      if (client && key && info.backend) {
        await client.request("chat.cli.mode", { sessionKey: key, mode: "cli", backend: info.backend, model });
      } else if (client && key) {
        await client.request("sessions.patch", { key, model });
      }
      this.dispatchEvent(new CustomEvent("model-picked", { detail: { backend: info.backend, model }, bubbles: true, composed: true }));
      this.resend();
    } catch (err) {
      this.fixError = `Couldn't switch the model: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.busy = "";
    }
  }

  /** One-click CLI update (coders.update picks managed / self-update / managed copy), then resend. */
  private async updateCli(info: BrainErrorInfo): Promise<void> {
    const client = getGatewayClient();
    const id = info.backend === "grok" ? "grok-build" : (info.backend ?? "claude-code");
    if (!client) return;
    this.busy = "update";
    this.fixError = "";
    this.progress = 0.05;
    this.progressLog = [];
    const PHASE: Record<string, number> = { queued: 0.05, checking: 0.15, removing: 0.25, downloading: 0.45, linking: 0.7, verifying: 0.85, done: 1 };
    try {
      await client.request("coders.update", { id });
      for (let i = 0; i < 600; i++) {
        await new Promise((r) => setTimeout(r, 1200));
        const res = await client.request<{ coder?: { job?: { phase: string; ok?: boolean; error?: string; finishedAt?: number; log: string[] } } }>("coders.status", { id });
        const job = res?.coder?.job;
        if (!job) continue;
        this.progress = PHASE[job.phase] ?? this.progress;
        this.progressLog = job.log ?? [];
        if (job.finishedAt) {
          if (!job.ok) throw new Error(job.error || "The update didn't finish.");
          this.progress = 1;
          this.busy = "updated";
          return;
        }
      }
      throw new Error("The update is taking too long.");
    } catch (err) {
      this.busy = "";
      this.fixError = err instanceof Error ? err.message : String(err);
    }
  }

  private renderSpecial(info: BrainErrorInfo): TemplateResult {
    const label = brainBackendLabel(info.backend);
    if (info.kind === "model_unavailable") {
      void this.ensureModels(info);
      const models = this.models;
      return html`<div class="fixbox" data-testid="chat-model-picker">
        ${models === null
          ? html`<p class="line"><span class="spin"></span> Loading the models ${label} offers…</p>`
          : models.length === 0
            ? html`<p class="line">No other models were found for ${label}.</p>`
            : html`<label class="pick">
                <span>Models available to ${label}</span>
                <select data-testid="chat-model-select" .value=${this.pickedModel} @change=${(e: Event) => (this.pickedModel = (e.target as HTMLSelectElement).value)}>
                  ${models.map((m) => html`<option value=${m.id} ?selected=${m.id === this.pickedModel}>${m.label}</option>`)}
                </select>
              </label>`}
        <div class="row">
          <button type="button" class="btn primary" data-testid="chat-model-use" ?disabled=${!this.pickedModel || this.busy === "model"} @click=${() => void this.useModel(info)}>
            ${this.busy === "model" ? html`<span class="spin"></span>` : nothing}Use this model and resend
          </button>
          <button type="button" class="link" data-testid="chat-brain-setup" @click=${() => this.goToSetup()}>Fix in AI Brain setup</button>
          <button type="button" class="link" @click=${() => this.dismiss()}>Dismiss</button>
        </div>
      </div>`;
    }
    if (info.kind === "cli_outdated") {
      const pct = Math.round(this.progress * 100);
      return html`<div class="fixbox" data-testid="chat-cli-update">
        ${this.busy === "update" || this.busy === "updated"
          ? html`<div class="bar" role="progressbar" aria-label="Update progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${pct}><span style=${`width:${pct}%`}></span></div>
              <p class="line" aria-live="polite">${this.busy === "updated" ? html`${icon("checkCircle")} ${label} is up to date.` : `Updating ${label}…`}</p>
              <ib-brain-error-details label="Details" .raw=${this.progressLog.join("\n")}></ib-brain-error-details>`
          : nothing}
        <div class="row">
          ${this.busy === "updated"
            ? html`<button type="button" class="btn primary" data-testid="chat-cli-resend" @click=${() => this.resend()}>Send my message again</button>`
            : html`<button type="button" class="btn primary" data-testid="chat-cli-update-btn" ?disabled=${this.busy === "update"} @click=${() => void this.updateCli(info)}>
                ${this.busy === "update" ? html`<span class="spin"></span>` : icon("download")}Update ${label}
              </button>`}
          <button type="button" class="link" @click=${() => this.dismiss()}>Dismiss</button>
        </div>
      </div>`;
    }
    // tool_schema: the tool list is rebuilt on the next turn, so a fresh send works.
    return html`<div class="row" data-testid="chat-tool-schema">
      <button type="button" class="btn primary" data-testid="chat-restart" @click=${() => this.restartChat()}>${icon("refresh")}Restart this chat</button>
      <button type="button" class="link" @click=${() => this.dismiss()}>Dismiss</button>
    </div>`;
  }

  /** Cancelable `restart-chat`; uncancelled, the message is simply sent again (each turn re-reads the tools). */
  private restartChat(): void {
    const ev = new CustomEvent("restart-chat", { detail: { text: this.text }, bubbles: true, composed: true, cancelable: true });
    if (this.dispatchEvent(ev)) this.resend();
  }

  private resend(): void {
    this.dispatchEvent(new CustomEvent("resend", { detail: { text: this.text }, bubbles: true, composed: true }));
  }

  /** "Fix in AI Brain setup": the AI-brain step, focused on the failing provider. */
  private goToSetup(): void {
    const activeId = this.model.status?.active ?? null;
    const provider = this.provider || (this.code.startsWith("subscription_") ? activeId ?? "" : "");
    const kind: BrainIssueKind = (this.kind || (this.code === "subscription_signed_out" ? "signed_out" : this.code === "subscription_limit" ? "quota" : "subscription")) as BrainIssueKind;
    const route = brainSetupRoute({ kind, ...(provider ? { provider } : {}) });
    const ev = new CustomEvent("brain-setup", {
      detail: { route, provider: provider || undefined, kind, text: this.text },
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    if (this.dispatchEvent(ev)) openBrainSetupInApp(route);
  }

  private isBrainOnly(): boolean {
    return !this.code.startsWith("subscription_");
  }

  private dismiss(): void {
    this.dispatchEvent(new CustomEvent("dismiss", { bubbles: true, composed: true }));
  }

  /** Another brain, in place: the key-less ones connect here; keys / local open Setup inside the app. */
  private openSetup(): void {
    this.choosing = true;
  }

  private renderChoices(): TemplateResult {
    const st = this.model.status;
    const activeId = st?.active ?? null;
    const others = (st?.backends ?? []).filter((b) => b.id !== activeId);
    return html`<div class="choices" data-testid="chat-sub-choices">
      ${others.map(
        (b) => html`<button
          type="button"
          class="btn ghostbtn"
          data-testid=${`chat-sub-choice-${b.id}`}
          @click=${() => this.connectOther(b.id, b.account || b.label)}
        >${b.ready ? `Use ${b.account || b.label}` : `${b.signInLabel || `Connect ${b.label}`}`}</button>`,
      )}
      <div class="row">
        <button type="button" class="link" data-testid="chat-sub-setup" @click=${() => openBrainSetupInApp("/setup?step=model")}>Use an API key or a local model</button>
        <button type="button" class="link" @click=${() => (this.choosing = false)}>Back</button>
      </div>
    </div>`;
  }

  private fix(): { label: string; run: () => void } {
    if (this.isBrainOnly()) return { label: "Fix in AI Brain setup", run: () => this.goToSetup() };
    const st = this.model.status;
    const active = this.model.backend(st?.active ?? null);
    const google = this.model.backend(GOOGLE_ID);
    switch (this.code) {
      case "subscription_signed_out": {
        // Sign in to the CLI the error is about (a Claude Code error while
        // Grok is the routing default must not offer "Sign in with Grok").
        const errBackend = this.info.backend;
        const target = (errBackend && this.model.backend(`${errBackend === "claude-code" ? "claude" : errBackend}-cli`)) || active;
        return {
          label: target ? `${target.signInLabel} again` : "Sign in again",
          run: () => {
            if (!target) return this.resend();
            this.runner.backendId = target.id;
            void this.runner.fix("relogin");
          },
        };
      }
      case "subscription_limit": {
        const canGoogle = google && active?.id !== GOOGLE_ID && (google.ready || google.installed || Boolean(google.coderId));
        if (canGoogle) return { label: "Switch to Gemini", run: () => void this.runner.startFromClick(GOOGLE_ID) };
        const mins = parseRetryMinutes(this.message);
        const when = !mins ? "" : mins >= 90 ? ` in about ${Math.round(mins / 60)} hours` : mins >= 60 ? " in about an hour" : ` in ${mins} min`;
        return { label: `Try again${when}`, run: () => this.resend() };
      }
      case "subscription_unsupported":
      case "subscription_plan":
        return { label: "Choose another AI", run: () => void this.openSetup() };
      case "subscription_missing":
        return {
          label: "Set it up again",
          run: () => (active ? void this.runner.startFromClick(active.id) : this.resend()),
        };
      default:
        return { label: "Try again", run: () => this.resend() };
    }
  }

  private renderFlow(): TemplateResult {
    const v = this.runner.view();
    const pct = Math.round(v.progress * 100);
    const onPrimary = () => {
      const p = v.primary;
      if (!p || p.busy) return;
      if (p.id === "chat") {
        this.runner.reset();
        return this.resend();
      }
      if (p.id === "code") return void this.runner.submitCode(this.pasted);
      if (p.id === "retry" || p.id === "google" || p.id === "relogin" || p.id === "guide" || p.id === "apikey") return this.runner.fix(p.id);
      this.runner.primary(p.id);
    };
    const label = v.phase === "done" ? "Send my message again" : (v.primary?.label ?? "");
    return html`
      <div class="bar" role="progressbar" aria-label="Fix progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${pct}><span style=${`width:${pct}%`}></span></div>
      <p class="line" aria-live="polite">${v.phase === "error" ? (v.error?.message ?? v.line) : v.line}</p>
      ${v.login?.userCode ? html`<div class="code">${v.login.userCode}</div>` : nothing}
      ${v.login?.needsCode
        ? html`<input
            class="paste"
            placeholder="Paste the code from the sign-in page"
            autocomplete="off"
            .value=${this.pasted}
            @input=${(e: Event) => (this.pasted = (e.target as HTMLInputElement).value)}
          />`
        : nothing}
      <div class="row">
        ${v.primary
          ? html`<button type="button" class="btn primary" data-testid="chat-sub-fix" ?disabled=${Boolean(v.primary.busy)} @click=${onPrimary}>
              ${v.primary.busy ? html`<span class="spin"></span>` : nothing}${label}
            </button>`
          : nothing}
        ${v.nudge
          ? html`<button type="button" class="link" data-testid="chat-sub-reopen" @click=${() => this.runner.nudge(v.nudge!.action)}>${v.nudge.text}</button>`
          : html`<button type="button" class="link" @click=${() => (this.runner.reset(), this.dismiss())}>Not now</button>`}
      </div>
    `;
  }

  render() {
    const info = this.info;
    if (this.special(info) && !this.runner.active && !this.choosing) {
      return html`<div class="card" role="alert" data-testid="chat-sub-error" data-code=${this.code} data-kind=${info.kind}>
        <div class="head">${icon(info.kind === "cli_outdated" ? "download" : info.kind === "tool_schema" ? "wrench" : "alertCircle")}<strong>${info.title}</strong></div>
        <p class="line" data-testid="chat-brain-reason">${info.message}</p>
        ${this.fixError ? html`<p class="msg err">${this.fixError}</p>` : nothing}
        ${this.renderSpecial(info)}
        <ib-brain-error-details .raw=${info.raw}></ib-brain-error-details>
      </div>`;
    }
    const fix = this.fix();
    const brainOnly = this.isBrainOnly();
    const title = this.heading || TITLE[this.code] || TITLE.subscription_failed;
    // Brain-only kinds that can be retried in place (outage / rate limit).
    const retry = brainOnly && (this.kind === "outage" || this.kind === "quota" || this.kind === "timeout");
    return html`<div class="card" role="alert" data-testid="chat-sub-error" data-code=${this.code} data-kind=${this.kind || nothing} data-provider=${this.provider || nothing}>
      <div class="head">${icon("alertCircle")}<strong>${title}</strong></div>
      ${this.reason ? html`<p class="line" data-testid="chat-brain-reason">${this.reason}</p>` : nothing}
      ${this.message ? html`<p class="msg">${this.message}</p>` : nothing}
      ${this.runner.active
        ? this.renderFlow()
        : this.choosing
          ? this.renderChoices()
          : html`<div class="row">
            <button type="button" class="btn primary" data-testid=${brainOnly ? "chat-brain-setup" : "chat-sub-fix"} ?disabled=${!brainOnly && !this.loaded && this.code !== "subscription_failed" && this.code !== "subscription_timeout"} @click=${fix.run}>
              ${fix.label}
            </button>
            ${brainOnly
              ? retry
                ? html`<button type="button" class="link" data-testid="chat-brain-retry" @click=${() => this.resend()}>Try again</button>`
                : nothing
              : html`<button type="button" class="link" data-testid="chat-brain-setup" @click=${() => this.goToSetup()}>Fix in AI Brain setup</button>`}
            <button type="button" class="link" @click=${() => this.dismiss()}>Dismiss</button>
          </div>`}
      <ib-brain-error-details .raw=${this.message || this.reason}></ib-brain-error-details>
    </div>`;
  }

  static styles = css`
    :host { display: block; margin: 10px 0 4px; --gold: var(--glass-gold, var(--g-primary, #d4af37)); }
    .card {
      display: grid; gap: 10px; padding: 14px 16px; border-radius: 16px; color: var(--text);
      border: 1px solid color-mix(in srgb, var(--warn, #e0a33a) 40%, transparent);
      background: color-mix(in srgb, var(--warn, #e0a33a) 7%, var(--panel, transparent));
    }
    .head { display: flex; align-items: center; gap: 8px; font-size: 14.5px; }
    .head svg { width: 17px; height: 17px; color: var(--warn, #e0a33a); flex: none; }
    .msg, .line { margin: 0; font-size: 13.5px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
    .line { color: var(--text); }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .btn {
      appearance: none; font: inherit; font-size: 13.5px; font-weight: 600; cursor: pointer; min-height: 40px; padding: 0 16px;
      border-radius: 10px; display: inline-flex; align-items: center; gap: 8px; border: 1px solid var(--gold);
      color: var(--bg, #0b0a08); background: linear-gradient(180deg, color-mix(in srgb, var(--gold) 82%, var(--text)), var(--gold));
    }
    .btn[disabled] { opacity: 0.55; cursor: not-allowed; }
    .btn:focus-visible, .link:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
    .link { appearance: none; background: none; border: 0; padding: 4px 2px; font: inherit; font-size: 13px; color: var(--muted); cursor: pointer; text-decoration: underline; text-underline-offset: 3px; min-height: 36px; }
    .link:hover { color: var(--text); }
    .choices { display: grid; gap: 8px; }
    .fixbox { display: grid; gap: 10px; }
    .pick { display: grid; gap: 6px; font-size: 12.5px; color: var(--muted); }
    .pick select {
      min-height: 42px; padding: 0 12px; border-radius: 10px; font: inherit; font-size: 14px; color: var(--text); width: 100%;
      border: 1px solid color-mix(in srgb, var(--gold) 40%, transparent); background: color-mix(in srgb, #000 30%, var(--panel, transparent));
    }
    .pick select:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
    .line svg { width: 15px; height: 15px; vertical-align: -3px; color: var(--ok, #3fb37f); }
    .msg.err { color: var(--danger, #e5484d); }
    .btn svg { width: 15px; height: 15px; flex: none; }
    .choices .ghostbtn { color: var(--text); background: transparent; justify-content: flex-start; }
    .bar { height: 5px; border-radius: 999px; overflow: hidden; background: color-mix(in srgb, var(--text) 8%, transparent); }
    .bar span { display: block; height: 100%; background: var(--gold); border-radius: inherit; transition: width 0.4s; }
    .code { font: 600 22px/1 ui-monospace, monospace; letter-spacing: 0.16em; color: var(--gold); padding: 10px 14px; border-radius: 12px; border: 1px dashed color-mix(in srgb, var(--gold) 50%, transparent); width: fit-content; }
    .paste { min-height: 40px; padding: 0 12px; border-radius: 10px; font: inherit; color: inherit; border: 1px solid var(--border, #444); background: transparent; }
    .spin { width: 13px; height: 13px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (max-width: 520px) { .btn { flex: 1 1 100%; justify-content: center; } }
    @media (prefers-reduced-motion: reduce) { .spin { animation: none; } .bar span { transition: none; } }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-chat-subscription-card": ChatSubscriptionCard;
  }
}
