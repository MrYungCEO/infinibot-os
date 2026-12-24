/**
 * <ig-connect-flow> — guided Instagram (Meta Graph API) connection.
 *
 * One modal used by Content › Pages (Integrations / Analytics) and
 * Content › Intelligence (empty state, header, expiry banner):
 *
 *   1. Check     — requirements (Professional account, linked Facebook Page,
 *                  Meta app, the 4 permissions) with how-to links
 *   2. Get token — numbered Graph API Explorer walkthrough with deep links
 *   3. Verify    — paste → `instagram.setup.test` with a live checklist
 *                  (format → token active → permissions → Business account)
 *   4. Confirm   — detected @handle, avatar, followers, token expiry
 *   5. Connected — `instagram.setup.connect`, token expiry +
 *                  Reconnect / Disconnect; expired → back to Verify
 *
 * Every failure is mapped to a titled problem with a concrete fix and a
 * "Fix it" button that jumps to the right step (content-connect-model.ts).
 *
 * Events (bubbling, composed): `ig-connected` {status}, `ig-disconnected`,
 * `ig-close`.
 */

import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  classifyConnectError,
  formatDate,
  igDaysLeft,
  igHealth,
  igHealthBanner,
  igStepIndex,
  IG_FLOW_STEPS,
  IG_LINKS,
  IG_REQUIRED_SCOPES,
  IG_REQUIREMENTS,
  IG_TOKEN_STEPS,
  tokenFormatProblem,
  type ConnectErrorView,
  type IgFlowStep,
  type IgStatusLike,
} from "./content-connect-model.js";

export type ConnectRequestFn = <T = unknown>(method: string, params?: unknown) => Promise<T>;

export interface IgStatus extends IgStatusLike {
  igBusinessAccountId?: string | null;
  connectedAt?: number | null;
}

interface IgProfilePreview {
  username: string;
  name?: string;
  followersCount: number;
  mediaCount: number;
  profilePictureUrl: string;
  biography: string;
  tokenExpiresAt: number | null;
}

type CheckState = "pending" | "running" | "ok" | "fail";
interface Check {
  id: "format" | "token" | "scopes" | "account";
  label: string;
  state: CheckState;
}

const CHECKS: Array<Pick<Check, "id" | "label">> = [
  { id: "format", label: "Token looks right" },
  { id: "token", label: "Meta accepts the token" },
  { id: "scopes", label: "All 4 permissions granted" },
  { id: "account", label: "Business/Creator account found" },
];

const fmt = (n: number | null | undefined): string => {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}K`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
};

const igGlyph = (size = 22) => html`<svg width=${size} height=${size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.4" cy="6.6" r="1.1" fill="currentColor" stroke="none"/></svg>`;
const checkGlyph = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5L20 7"/></svg>`;
const crossGlyph = html`<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
const extGlyph = html`<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg>`;
const warnGlyph = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 20h20L12 3Z M12 10v4 M12 17h.01"/></svg>`;

@customElement("ig-connect-flow")
export class IgConnectFlow extends LitElement {
  /** `client.request` / `gatewayCall` — the flow only uses existing RPCs. */
  @property({ attribute: false }) request: ConnectRequestFn | null = null;
  /** Known status (skips the initial `instagram.setup.status` probe). */
  @property({ attribute: false }) status: IgStatus | null = null;
  /** First screen; "auto" picks from the status (connected → manage, expired → verify). */
  @property() start: "auto" | IgFlowStep = "auto";

  @state() private step: IgFlowStep = "requirements";
  @state() private loadingStatus = false;
  @state() private token = "";
  @state() private showToken = false;
  @state() private busy: null | "validating" | "connecting" | "disconnecting" = null;
  @state() private checks: Check[] = CHECKS.map((c) => ({ ...c, state: "pending" }));
  @state() private profile: IgProfilePreview | null = null;
  @state() private error: ConnectErrorView | null = null;
  @state() private ticked = new Set<string>();
  @state() private confirmDisconnect = false;
  @state() private copied = false;
  /** Reconnecting an existing (often expired) account. */
  @state() private reconnecting = false;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.status) this.applyStart();
    else void this.loadStatus().then(() => this.applyStart());
    window.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKey);
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") this.close();
  };

  private async call<T>(method: string, params: unknown = {}): Promise<T> {
    if (!this.request) throw new Error("Not connected to the gateway yet — try again in a moment.");
    return this.request<T>(method, params);
  }

  private async loadStatus(): Promise<void> {
    this.loadingStatus = true;
    try {
      this.status = await this.call<IgStatus>("instagram.setup.status", {});
    } catch {
      this.status = this.status ?? { connected: false };
    } finally {
      this.loadingStatus = false;
    }
  }

  private applyStart(): void {
    if (this.start !== "auto") {
      this.step = this.start;
      if (this.start === "paste" && this.status?.connected) this.reconnecting = true;
      return;
    }
    const h = igHealth(this.status);
    if (h === "disconnected") this.step = "requirements";
    else if (h === "expired") {
      this.reconnecting = true;
      this.step = "paste";
    } else this.step = "connected";
  }

  private emit(name: string, detail?: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private close(): void {
    this.emit("ig-close");
  }

  private go(step: IgFlowStep): void {
    this.step = step;
    this.error = null;
    this.confirmDisconnect = false;
    if (step === "paste") this.resetChecks();
  }

  private resetChecks(): void {
    this.checks = CHECKS.map((c) => ({ ...c, state: "pending" }));
  }

  private setCheck(id: Check["id"], s: CheckState): void {
    this.checks = this.checks.map((c) => (c.id === id ? { ...c, state: s } : c));
  }

  // ── Actions ────────────────────────────────────────────────────────────

  private async validate(): Promise<void> {
    if (this.busy) return;
    this.error = null;
    this.resetChecks();
    const problem = tokenFormatProblem(this.token);
    if (problem) {
      this.setCheck("format", "fail");
      this.error = { ...classifyConnectError(problem), title: "Check the token", fix: problem, kind: "token_invalid", fixStep: "paste" };
      return;
    }
    this.setCheck("format", "ok");
    this.setCheck("token", "running");
    this.busy = "validating";
    try {
      const res = await this.call<{
        valid: boolean;
        username?: string;
        name?: string;
        followersCount?: number;
        mediaCount?: number;
        profilePictureUrl?: string;
        biography?: string;
        tokenExpiresAt?: number | null;
      }>("instagram.setup.test", { accessToken: this.token.trim() });
      if (!res?.valid) throw new Error("That Instagram token is invalid (Graph error 190).");
      for (const id of ["token", "scopes", "account"] as const) this.setCheck(id, "ok");
      this.profile = {
        username: res.username ?? "",
        name: res.name,
        followersCount: res.followersCount ?? 0,
        mediaCount: res.mediaCount ?? 0,
        profilePictureUrl: res.profilePictureUrl ?? "",
        biography: res.biography ?? "",
        tokenExpiresAt: res.tokenExpiresAt ?? null,
      };
      await new Promise((r) => setTimeout(r, 350));
      this.step = "confirm";
    } catch (e) {
      const err = classifyConnectError(e);
      const failAt: Check["id"] =
        err.kind === "missing_permission" ? "scopes" : err.kind === "not_business" ? "account" : "token";
      const order: Check["id"][] = ["token", "scopes", "account"];
      for (const id of order) {
        if (id === failAt) {
          this.setCheck(id, "fail");
          break;
        }
        this.setCheck(id, "ok");
      }
      this.error = err;
    } finally {
      this.busy = null;
    }
  }

  private async connect(): Promise<void> {
    if (this.busy) return;
    this.busy = "connecting";
    this.error = null;
    try {
      const res = await this.call<{
        connected: boolean;
        accountName?: string;
        igBusinessAccountId?: string;
        tokenExpiresAt?: number | null;
        daysUntilExpiry?: number | null;
      }>("instagram.setup.connect", { accessToken: this.token.trim() });
      if (!res?.connected) throw new Error("Connection failed. Try again.");
      const next: IgStatus = {
        connected: true,
        accountName: res.accountName ?? this.profile?.username,
        igBusinessAccountId: res.igBusinessAccountId ?? null,
        tokenExpiresAt: res.tokenExpiresAt ?? this.profile?.tokenExpiresAt ?? null,
        daysUntilExpiry: res.daysUntilExpiry ?? null,
        expired: false,
      };
      this.status = next;
      this.token = "";
      this.reconnecting = false;
      this.step = "connected";
      this.emit("ig-connected", { status: next });
    } catch (e) {
      this.error = classifyConnectError(e);
    } finally {
      if (this.busy === "connecting") this.busy = null;
    }
  }

  private async disconnect(): Promise<void> {
    if (!this.confirmDisconnect) {
      this.confirmDisconnect = true;
      return;
    }
    this.busy = "disconnecting";
    try {
      await this.call("instagram.setup.disconnect", {});
      this.status = { connected: false };
      this.confirmDisconnect = false;
      this.profile = null;
      this.emit("ig-disconnected");
      this.step = "requirements";
    } catch (e) {
      this.error = classifyConnectError(e);
    } finally {
      this.busy = null;
    }
  }

  private async copyScopes(): Promise<void> {
    try {
      await navigator.clipboard.writeText(IG_REQUIRED_SCOPES.join(","));
      this.copied = true;
      setTimeout(() => (this.copied = false), 1400);
    } catch {
      // clipboard blocked — the text is selectable
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────

  render(): TemplateResult {
    return html`
      <div class="scrim" @click=${(e: MouseEvent) => e.target === e.currentTarget && this.close()}>
        <section class="sheet" role="dialog" aria-modal="true" aria-label="Connect Instagram">
          <header class="head">
            <div class="brand">${igGlyph(20)}</div>
            <div class="head-text">
              <h2>${this.headTitle}</h2>
              <p>${this.headSub}</p>
            </div>
            <button class="x" aria-label="Close" @click=${() => this.close()}>${crossGlyph}</button>
          </header>
          ${this.renderStepper()}
          <div class="body">
            ${this.loadingStatus
              ? html`<div class="loading"><span class="spin"></span> Checking your Instagram connection…</div>`
              : this.renderStep()}
          </div>
        </section>
      </div>
    `;
  }

  private get headTitle(): string {
    switch (this.step) {
      case "requirements":
        return "Connect Instagram";
      case "guide":
        return "Get your access token";
      case "paste":
        return this.reconnecting ? "Reconnect Instagram" : "Paste & verify your token";
      case "confirm":
        return "Is this your account?";
      case "connected":
        return "Instagram connected";
    }
  }

  private get headSub(): string {
    switch (this.step) {
      case "requirements":
        return "Takes about 5 minutes. It links your account for stats and publishing.";
      case "guide":
        return "Meta issues the token — InfiniBot never sees your password.";
      case "paste":
        return this.reconnecting
          ? "Paste a fresh token — your reels, scores and history stay as they are."
          : "We check it with Meta before anything is saved.";
      case "confirm":
        return "Check the account before we save the token on this computer.";
      case "connected":
        return "Saved only on this computer (secrets/instagram.json, owner-only file).";
    }
  }

  private renderStepper(): TemplateResult {
    const cur = igStepIndex(this.step);
    return html`<ol class="stepper" aria-label="Progress">
      ${IG_FLOW_STEPS.map(
        (s, i) => html`<li class="st ${i === cur ? "is-cur" : ""} ${i < cur ? "is-done" : ""}" aria-current=${i === cur ? "step" : "false"}>
          <span class="dot">${i < cur ? checkGlyph : i + 1}</span><span class="lbl">${s.label}</span>
        </li>${i < IG_FLOW_STEPS.length - 1 ? html`<li class="bar ${i < cur ? "is-done" : ""}" aria-hidden="true"></li>` : nothing}`,
      )}
    </ol>`;
  }

  private renderStep(): TemplateResult {
    switch (this.step) {
      case "requirements":
        return this.renderRequirements();
      case "guide":
        return this.renderGuide();
      case "paste":
        return this.renderPaste();
      case "confirm":
        return this.renderConfirm();
      case "connected":
        return this.renderConnected();
    }
  }

  private renderError(): TemplateResult | typeof nothing {
    const e = this.error;
    if (!e) return nothing;
    return html`<div class="err" role="alert">
      <div class="err-icon">${warnGlyph}</div>
      <div class="err-main">
        <div class="err-title">${e.title}</div>
        <div class="err-fix"><b>How to fix:</b> ${e.fix}</div>
        ${e.message && e.message !== e.fix ? html`<div class="err-raw">Instagram said: ${e.message}</div>` : nothing}
        <div class="err-actions">
          ${e.fixStep !== this.step
            ? html`<button class="btn sm" @click=${() => this.go(e.fixStep)}>Fix it → ${IG_FLOW_STEPS.find((s) => s.id === e.fixStep)?.label}</button>`
            : nothing}
          ${e.link ? html`<a class="btn sm ghost" href=${e.link.href} target="_blank" rel="noopener">${e.link.label} ${extGlyph}</a>` : nothing}
        </div>
      </div>
    </div>`;
  }

  private renderRequirements(): TemplateResult {
    return html`
      <p class="lead">Before you start, make sure all four are true:</p>
      <ul class="reqs">
        ${IG_REQUIREMENTS.map((r, i) => {
          const on = this.ticked.has(r.id);
          return html`<li class="req ${on ? "is-on" : ""}">
            <button class="tick" role="checkbox" aria-checked=${on ? "true" : "false"} aria-label=${r.title}
              @click=${() => {
                const s = new Set(this.ticked);
                if (on) s.delete(r.id);
                else s.add(r.id);
                this.ticked = s;
              }}>${on ? checkGlyph : i + 1}</button>
            <div class="req-main">
              <div class="req-title">${r.title}</div>
              <div class="req-detail">${r.id === "scopes" ? html`<code>${r.detail}</code>` : r.detail}</div>
            </div>
            ${r.link ? html`<a class="link" href=${r.link.href} target="_blank" rel="noopener">${r.link.label} ${extGlyph}</a>` : nothing}
          </li>`;
        })}
      </ul>
      ${this.renderError()}
      <div class="note">No Business account? You can still <b>Import CSV</b> from Meta Business Suite on the Intelligence page — no token needed.</div>
      <footer class="foot">
        <button class="btn ghost" @click=${() => this.go("paste")}>I already have a token</button>
        <button class="btn primary" @click=${() => this.go("guide")}>
          ${this.ticked.size === IG_REQUIREMENTS.length ? "All set — get my token →" : "Continue →"}
        </button>
      </footer>
    `;
  }

  private renderGuide(): TemplateResult {
    return html`
      <ol class="guide">
        ${IG_TOKEN_STEPS.map(
          (s, i) => html`<li class="g">
            <span class="g-n">${i + 1}</span>
            <div class="g-main">
              <div class="g-title">${s.title}</div>
              <div class="g-detail">${s.detail}</div>
              ${s.code
                ? html`<div class="scopes">
                    ${IG_REQUIRED_SCOPES.map((sc) => html`<code>${sc}</code>`)}
                    <button class="btn xs ghost" @click=${() => void this.copyScopes()}>${this.copied ? "Copied ✓" : "Copy"}</button>
                  </div>`
                : nothing}
              ${s.link ? html`<a class="btn sm ghost g-link" href=${s.link.href} target="_blank" rel="noopener">${s.link.label} ${extGlyph}</a>` : nothing}
            </div>
          </li>`,
        )}
      </ol>
      <div class="note">Short-lived tokens die after ~1 hour — step 4 makes it last 60 days. We'll warn you a week before it expires.
        <a href=${IG_LINKS.docs} target="_blank" rel="noopener">Meta's docs ${extGlyph}</a></div>
      <footer class="foot">
        <button class="btn ghost" @click=${() => this.go("requirements")}>← Back</button>
        <button class="btn primary" @click=${() => this.go("paste")}>I have my token →</button>
      </footer>
    `;
  }

  private renderPaste(): TemplateResult {
    const validating = this.busy === "validating";
    const touched = this.checks.some((c) => c.state !== "pending");
    const banner = this.reconnecting ? igHealthBanner(this.status) : null;
    return html`
      ${banner ? html`<div class="warn ${igHealth(this.status) === "expired" ? "warn--bad" : ""}">${warnGlyph}<span>${banner}</span></div>` : nothing}
      <label class="field">
        <span class="field-label">Access token</span>
        <div class="input-row">
          <input
            class="input"
            type=${this.showToken ? "text" : "password"}
            placeholder="EAAG… (long-lived Graph API token)"
            autocomplete="off"
            spellcheck="false"
            .value=${this.token}
            ?disabled=${validating}
            @input=${(e: InputEvent) => {
              this.token = (e.target as HTMLInputElement).value;
              this.error = null;
              this.resetChecks();
            }}
            @keydown=${(e: KeyboardEvent) => e.key === "Enter" && void this.validate()}
          />
          <button class="btn sm ghost" @click=${() => (this.showToken = !this.showToken)}>${this.showToken ? "Hide" : "Show"}</button>
        </div>
        <span class="hint">Don't have one? <button class="linkbtn" @click=${() => this.go("guide")}>Follow the 4-step guide</button>.</span>
      </label>
      ${touched || validating
        ? html`<ul class="checks" aria-live="polite">
            ${this.checks.map(
              (c) => html`<li class="ck ck--${c.state}">
                <span class="ck-i">${c.state === "ok" ? checkGlyph : c.state === "fail" ? crossGlyph : c.state === "running" ? html`<span class="spin sm"></span>` : html`<span class="ck-dot"></span>`}</span>
                ${c.label}
              </li>`,
            )}
          </ul>`
        : nothing}
      ${validating ? html`<div class="status-line"><span class="spin sm"></span> Verifying with Instagram…</div>` : nothing}
      ${this.renderError()}
      <footer class="foot">
        <button class="btn ghost" @click=${() => this.go(this.reconnecting && this.status?.connected ? "connected" : "guide")}>← Back</button>
        <button class="btn primary" ?disabled=${!this.token.trim() || validating} @click=${() => void this.validate()}>
          ${validating ? "Verifying…" : this.error ? "Try again" : "Verify token →"}
        </button>
      </footer>
    `;
  }

  private renderConfirm(): TemplateResult {
    const p = this.profile;
    const connecting = this.busy === "connecting";
    if (!p) return html`<div class="loading">No account detected — go back and verify a token.</div>`;
    const initial = (p.username || "?").slice(0, 1).toUpperCase();
    return html`
      <div class="acct">
        ${p.profilePictureUrl
          ? html`<img class="avatar" src=${p.profilePictureUrl} alt="" referrerpolicy="no-referrer"
              @error=${(e: Event) => ((e.target as HTMLElement).replaceWith(Object.assign(document.createElement("div"), { className: "avatar avatar--fallback", textContent: initial })))} />`
          : html`<div class="avatar avatar--fallback">${initial}</div>`}
        <div class="acct-main">
          <div class="acct-handle">@${p.username}</div>
          ${p.name ? html`<div class="acct-name">${p.name}</div>` : nothing}
          <div class="acct-stats">
            <span><b>${fmt(p.followersCount)}</b> followers</span>
            <span><b>${fmt(p.mediaCount)}</b> posts</span>
          </div>
          ${p.biography ? html`<div class="acct-bio">${p.biography}</div>` : nothing}
        </div>
      </div>
      <dl class="facts">
        <div><dt>Account type</dt><dd>Business / Creator ✓</dd></div>
        <div><dt>Permissions</dt><dd>All 4 granted ✓</dd></div>
        <div><dt>Token expires</dt><dd>${p.tokenExpiresAt ? `${formatDate(p.tokenExpiresAt)} (${igDaysLeft({ connected: true, tokenExpiresAt: p.tokenExpiresAt })} days)` : "Never (Page token)"}</dd></div>
      </dl>
      ${this.renderError()}
      <footer class="foot">
        <button class="btn ghost" @click=${() => this.go("paste")}>Not me — use another token</button>
        <button class="btn primary" ?disabled=${connecting} @click=${() => void this.connect()}>
          ${connecting ? "Connecting…" : `Connect @${p.username} →`}
        </button>
      </footer>
    `;
  }

  private renderConnected(): TemplateResult {
    const s = this.status ?? { connected: false };
    const h = igHealth(s);
    const days = igDaysLeft(s);
    const banner = igHealthBanner(s);
    const pill =
      h === "expired" ? html`<span class="pill pill--bad">Token expired</span>`
      : h === "expiring" ? html`<span class="pill pill--warn">Expires in ${days}d</span>`
      : html`<span class="pill pill--ok"><span class="live"></span>Connected</span>`;
    return html`
      ${banner
        ? html`<div class="warn ${h === "expired" ? "warn--bad" : ""}">${warnGlyph}<span>${banner}</span>
            <button class="btn sm" @click=${() => { this.reconnecting = true; this.go("paste"); }}>Reconnect</button></div>`
        : nothing}
      <div class="acct">
        <div class="avatar avatar--fallback">${(s.accountName ?? "I").slice(0, 1).toUpperCase()}</div>
        <div class="acct-main">
          <div class="acct-handle">@${s.accountName ?? "instagram"} ${pill}</div>
        </div>
      </div>
      <dl class="facts">
        <div><dt>Token expires</dt><dd class=${h === "expired" ? "bad" : h === "expiring" ? "warn-t" : ""}>${s.tokenExpiresAt ? `${formatDate(s.tokenExpiresAt)}${days !== null ? ` · ${h === "expired" ? "expired" : `${days} days left`}` : ""}` : "Not reported"}</dd></div>
        <div><dt>Stored</dt><dd>On this computer only (secrets/instagram.json)</dd></div>
      </dl>
      ${this.renderError()}
      <footer class="foot foot--wrap">
        <button class="btn ghost danger" ?disabled=${this.busy === "disconnecting"} @click=${() => void this.disconnect()}>
          ${this.busy === "disconnecting" ? "Disconnecting…" : this.confirmDisconnect ? "Click again to disconnect" : "Disconnect"}
        </button>
        <span class="grow"></span>
        <button class="btn ghost" @click=${() => { this.reconnecting = true; this.go("paste"); }}>Reconnect</button>
      </footer>
    `;
  }

  static styles = css`
    :host {
      --gold: var(--glass-gold, #d9b45f);
      --gold-hi: var(--glass-gold-hi, #f1d38a);
      --fg: var(--glass-fg, #f4f1ea);
      --fg2: rgba(244, 241, 234, 0.7);
      --fg3: rgba(244, 241, 234, 0.48);
      --line: rgba(217, 180, 95, 0.16);
      --line2: rgba(217, 180, 95, 0.34);
      color: var(--fg);
      font-family: var(--glass-font, Inter, -apple-system, "Segoe UI", sans-serif);
    }
    *, *::before, *::after { box-sizing: border-box; }
    button, input { font: inherit; }
    .scrim {
      position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center;
      padding: 24px; background: rgba(6, 5, 3, 0.66); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px);
    }
    .sheet {
      width: min(640px, 100%); max-height: min(88vh, 900px); display: flex; flex-direction: column; overflow: hidden;
      border-radius: 20px; border: 1px solid var(--line2);
      background:
        radial-gradient(520px 220px at 0% 0%, rgba(217, 180, 95, 0.13), transparent 70%),
        linear-gradient(180deg, rgba(30, 27, 22, 0.96), rgba(16, 14, 11, 0.97));
      box-shadow: 0 40px 100px -20px rgba(0, 0, 0, 0.75), inset 0 1px 0 rgba(255, 255, 255, 0.05);
      animation: rise 0.22s cubic-bezier(0.22, 1, 0.36, 1);
    }
    @keyframes rise { from { opacity: 0; transform: translateY(12px) scale(0.985); } }
    .head { display: flex; gap: 14px; align-items: flex-start; padding: 20px 22px 12px; }
    .brand {
      width: 40px; height: 40px; flex: 0 0 auto; border-radius: 12px; display: grid; place-items: center; color: var(--gold-hi);
      background: linear-gradient(140deg, rgba(217, 180, 95, 0.28), rgba(217, 180, 95, 0.06)); border: 1px solid var(--line2);
    }
    .head-text { flex: 1; min-width: 0; }
    h2 { margin: 0; font-size: 18px; font-weight: 650; letter-spacing: -0.01em; }
    .head p { margin: 4px 0 0; font-size: 13px; color: var(--fg2); line-height: 1.45; }
    .x {
      width: 32px; height: 32px; border-radius: 9px; border: 1px solid var(--line); background: rgba(255, 255, 255, 0.04);
      color: var(--fg2); display: grid; place-items: center; cursor: pointer;
    }
    .x:hover { color: var(--fg); background: rgba(255, 255, 255, 0.09); }
    .stepper { list-style: none; margin: 0; padding: 4px 22px 14px; display: flex; align-items: center; gap: 6px; border-bottom: 1px solid var(--line); }
    .st { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--fg3); white-space: nowrap; }
    .dot {
      width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 11px; font-weight: 650;
      border: 1px solid var(--line2); color: var(--fg3); background: rgba(255, 255, 255, 0.03);
    }
    .st.is-cur { color: var(--fg); }
    .st.is-cur .dot { background: linear-gradient(180deg, var(--gold-hi), var(--gold)); color: #1a1408; border-color: transparent; box-shadow: 0 0 0 4px rgba(217, 180, 95, 0.16); }
    .st.is-done { color: var(--fg2); }
    .st.is-done .dot { color: var(--gold-hi); border-color: var(--line2); background: rgba(217, 180, 95, 0.14); }
    .bar { flex: 1; min-width: 10px; height: 1px; background: var(--line); }
    .bar.is-done { background: var(--line2); }
    .body { padding: 18px 22px 20px; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; }
    .lead { margin: 0; font-size: 13.5px; color: var(--fg2); }
    .loading { padding: 40px 0; text-align: center; color: var(--fg2); font-size: 13px; display: flex; gap: 10px; justify-content: center; align-items: center; }
    .reqs, .guide, .checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .req {
      display: flex; gap: 12px; align-items: flex-start; padding: 12px 14px; border-radius: 14px;
      border: 1px solid var(--line); background: rgba(255, 255, 255, 0.025); transition: border-color 0.15s, background 0.15s;
    }
    .req.is-on { border-color: var(--line2); background: rgba(217, 180, 95, 0.06); }
    .tick {
      width: 26px; height: 26px; flex: 0 0 auto; border-radius: 8px; border: 1px solid var(--line2); cursor: pointer;
      background: rgba(255, 255, 255, 0.03); color: var(--fg2); font-size: 12px; font-weight: 650; display: grid; place-items: center;
    }
    .req.is-on .tick { background: linear-gradient(180deg, var(--gold-hi), var(--gold)); color: #1a1408; border-color: transparent; }
    .req-main, .g-main { flex: 1; min-width: 0; }
    .req-title, .g-title { font-size: 14px; font-weight: 600; }
    .req-detail, .g-detail { font-size: 12.5px; color: var(--fg2); line-height: 1.5; margin-top: 3px; }
    code {
      font-family: var(--mono, ui-monospace, "SF Mono", Menlo, monospace); font-size: 11.5px; color: var(--gold-hi);
      background: rgba(217, 180, 95, 0.1); border: 1px solid var(--line); padding: 1px 6px; border-radius: 6px; word-break: break-word;
    }
    .link, .note a, .linkbtn {
      color: var(--gold-hi); font-size: 12px; text-decoration: none; white-space: nowrap; display: inline-flex; align-items: center; gap: 4px;
    }
    .linkbtn { background: none; border: 0; padding: 0; cursor: pointer; font-size: inherit; text-decoration: underline; text-underline-offset: 2px; }
    .link:hover, .note a:hover { text-decoration: underline; }
    .g { display: flex; gap: 12px; padding: 12px 14px; border-radius: 14px; border: 1px solid var(--line); background: rgba(255, 255, 255, 0.025); }
    .g-n {
      width: 26px; height: 26px; flex: 0 0 auto; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700;
      color: #1a1408; background: linear-gradient(180deg, var(--gold-hi), var(--gold));
    }
    .g-link { margin-top: 8px; }
    .scopes { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; align-items: center; }
    .note {
      font-size: 12.5px; color: var(--fg2); line-height: 1.5; padding: 10px 12px; border-radius: 12px;
      border: 1px dashed var(--line2); background: rgba(217, 180, 95, 0.04);
    }
    .note b { color: var(--fg); }
    .field { display: flex; flex-direction: column; gap: 7px; }
    .field-label { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--fg3); font-weight: 650; }
    .input-row { display: flex; gap: 8px; }
    .input {
      flex: 1; min-width: 0; height: 44px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--line2);
      background: rgba(0, 0, 0, 0.35); color: var(--fg); font-family: var(--mono, ui-monospace, Menlo, monospace); font-size: 13px; outline: none;
    }
    .input:focus { border-color: var(--gold); box-shadow: 0 0 0 3px rgba(217, 180, 95, 0.2); }
    .hint { font-size: 12px; color: var(--fg3); }
    .ck { display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--fg3); }
    .ck-i { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; border: 1px solid var(--line); flex: 0 0 auto; }
    .ck-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--fg3); }
    .ck--ok { color: var(--fg); }
    .ck--ok .ck-i { background: rgba(120, 200, 140, 0.16); border-color: rgba(120, 200, 140, 0.45); color: #8fe0a6; }
    .ck--fail { color: #ffb4a8; }
    .ck--fail .ck-i { background: rgba(240, 110, 90, 0.16); border-color: rgba(240, 110, 90, 0.5); color: #ff9a88; }
    .ck--running { color: var(--fg); }
    .status-line { display: flex; gap: 10px; align-items: center; font-size: 13px; color: var(--gold-hi); }
    .err {
      display: flex; gap: 12px; padding: 13px 14px; border-radius: 14px; border: 1px solid rgba(240, 110, 90, 0.38);
      background: linear-gradient(180deg, rgba(240, 110, 90, 0.1), rgba(240, 110, 90, 0.04));
    }
    .err-icon { color: #ff9a88; padding-top: 1px; }
    .err-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
    .err-title { font-weight: 650; font-size: 14px; color: #ffc9bf; }
    .err-fix { font-size: 13px; line-height: 1.5; color: var(--fg); }
    .err-raw { font-size: 11.5px; color: var(--fg3); line-height: 1.45; }
    .err-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
    .warn {
      display: flex; gap: 10px; align-items: center; padding: 11px 13px; border-radius: 13px; font-size: 13px; line-height: 1.45;
      border: 1px solid rgba(217, 180, 95, 0.45); background: rgba(217, 180, 95, 0.1); color: var(--gold-hi);
    }
    .warn span { flex: 1; color: var(--fg); }
    .warn--bad { border-color: rgba(240, 110, 90, 0.45); background: rgba(240, 110, 90, 0.09); color: #ff9a88; }
    .acct { display: flex; gap: 14px; align-items: center; padding: 14px; border-radius: 16px; border: 1px solid var(--line2); background: rgba(255, 255, 255, 0.03); }
    .avatar { width: 64px; height: 64px; border-radius: 50%; object-fit: cover; flex: 0 0 auto; border: 2px solid var(--gold); box-shadow: 0 0 0 4px rgba(217, 180, 95, 0.14); }
    .avatar--fallback { display: grid; place-items: center; font-size: 24px; font-weight: 700; color: #1a1408; background: linear-gradient(140deg, var(--gold-hi), #a07a2c); }
    .acct-main { flex: 1; min-width: 0; }
    .acct-handle { font-size: 17px; font-weight: 650; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .acct-name { font-size: 13px; color: var(--fg2); margin-top: 1px; }
    .acct-stats { display: flex; gap: 14px; font-size: 12.5px; color: var(--fg2); margin-top: 6px; flex-wrap: wrap; }
    .acct-stats b { color: var(--fg); }
    .acct-bio { font-size: 12px; color: var(--fg3); margin-top: 6px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .facts { margin: 0; display: grid; gap: 1px; border-radius: 14px; overflow: hidden; border: 1px solid var(--line); background: var(--line); }
    .facts > div { display: flex; gap: 12px; padding: 10px 14px; background: rgba(18, 16, 12, 0.92); font-size: 13px; }
    .facts dt { width: 120px; flex: 0 0 auto; color: var(--fg3); }
    .facts dd { margin: 0; color: var(--fg); flex: 1; min-width: 0; }
    .facts dd.bad { color: #ff9a88; }
    .facts dd.warn-t { color: var(--gold-hi); }
    .pill { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 999px; letter-spacing: 0.02em; }
    .pill--ok { color: #8fe0a6; background: rgba(120, 200, 140, 0.12); border: 1px solid rgba(120, 200, 140, 0.35); }
    .pill--warn { color: var(--gold-hi); background: rgba(217, 180, 95, 0.12); border: 1px solid var(--line2); }
    .pill--bad { color: #ff9a88; background: rgba(240, 110, 90, 0.12); border: 1px solid rgba(240, 110, 90, 0.4); }
    .live { width: 6px; height: 6px; border-radius: 50%; background: #8fe0a6; box-shadow: 0 0 8px #8fe0a6; }
    .foot { display: flex; gap: 10px; justify-content: flex-end; align-items: center; padding-top: 4px; flex-wrap: wrap; }
    .grow { flex: 1; }
    .btn {
      height: 40px; padding: 0 16px; border-radius: 11px; cursor: pointer; font-size: 13.5px; font-weight: 600; white-space: nowrap;
      display: inline-flex; align-items: center; justify-content: center; gap: 6px; text-decoration: none;
      border: 1px solid var(--line2); background: rgba(255, 255, 255, 0.05); color: var(--fg);
    }
    .btn:hover:not([disabled]) { background: rgba(255, 255, 255, 0.1); }
    .btn[disabled] { opacity: 0.5; cursor: not-allowed; }
    .btn.primary {
      border-color: transparent; color: #1a1408;
      background: linear-gradient(180deg, var(--gold-hi), var(--gold)); box-shadow: 0 8px 22px -10px rgba(217, 180, 95, 0.8);
    }
    .btn.primary:hover:not([disabled]) { background: linear-gradient(180deg, #f8e2a6, var(--gold-hi)); }
    .btn.ghost { background: transparent; }
    .btn.danger { color: #ffb4a8; border-color: rgba(240, 110, 90, 0.35); }
    .btn.sm { height: 32px; padding: 0 12px; font-size: 12.5px; border-radius: 9px; }
    .btn.xs { height: 24px; padding: 0 9px; font-size: 11.5px; border-radius: 7px; }
    .spin { width: 16px; height: 16px; border-radius: 50%; border: 2px solid rgba(217, 180, 95, 0.25); border-top-color: var(--gold-hi); animation: spin 0.8s linear infinite; display: inline-block; }
    .spin.sm { width: 13px; height: 13px; }
    @keyframes spin { to { transform: rotate(360deg); } }
    :focus-visible { outline: none; box-shadow: 0 0 0 3px rgba(217, 180, 95, 0.35); }
    @media (max-width: 560px) {
      .scrim { padding: 0; align-items: flex-end; }
      .sheet { width: 100%; max-height: 94vh; border-radius: 20px 20px 0 0; }
      .head { padding: 16px 16px 10px; }
      .stepper { padding: 2px 16px 12px; }
      .st .lbl { display: none; }
      .st.is-cur .lbl { display: inline; }
      .body { padding: 14px 16px 18px; }
      .req { flex-wrap: wrap; row-gap: 6px; }
      .req-main { flex: 1 1 calc(100% - 40px); }
      .req .link { margin-left: 38px; }
      .foot .btn { flex: 1 1 auto; }
      .foot--wrap .grow { display: none; }
      .facts dt { width: 96px; }
      .avatar { width: 52px; height: 52px; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ig-connect-flow": IgConnectFlow;
  }
}
