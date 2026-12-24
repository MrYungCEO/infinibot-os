/**
 * <ib-tailscale-dashboard-link> — the MagicDNS web link of this dashboard, so
 * any device on the user's tailnet can open it.
 *
 * Shows the link (never with a secret in it), Copy / Open / QR, a separate
 * explicit "Copy link with access" (fetches the token-bearing link on click
 * only), live status (installed / running / signed in / connected / MagicDNS /
 * HTTPS) and plain-English help with one-click fixes that reuse the existing
 * remote-access RPCs (sign in, `tailscale serve` for this gateway only).
 *
 * Data: the single RPC `network.tailscale.dashboardLink`. Used by Setup ›
 * Remote access and Settings › Access; works the same in the desktop app
 * (loopback UI → openExternal bridge), the web UI and mobile web. Hosted
 * Cloud builds skip the RPC and show the workspace's own link instead.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { isCloudBuild } from "../cloud/cloud-env.js";
import { icon } from "../icons.js";
import { renderQrSvg } from "../qr-svg.js";
import { isSaasMode } from "../saas-clerk.js";
import { REMOTE_LINK_EVENT, openExternal } from "../onboarding/remote-access-model.js";
import {
  DASHBOARD_LINK_RPC,
  copyText,
  dashLinkDemoState,
  demoDashboardLink,
  statusPill,
  type DashboardLink,
} from "../onboarding/tailscale-dashboard-link-model.js";

type Requester = { request: (method: string, params?: unknown) => Promise<unknown> };

const POLL_MS = 6000;
const WAITING = new Set(["not-installed", "not-running", "logged-out", "needs-approval", "no-magicdns"]);

function errText(err: unknown): string {
  return String((err as Error)?.message ?? err).replace(/^Error:\s*/, "").slice(0, 300);
}

@customElement("ib-tailscale-dashboard-link")
export class TailscaleDashboardLink extends LitElement {
  @property({ attribute: false }) client: Requester | null = null;
  /** Where it is mounted; only changes the UI target id. */
  @property({ reflect: true }) context: "setup" | "settings" = "setup";

  @state() private link: DashboardLink | null = null;
  @state() private loading = false;
  @state() private busy: "login" | "create" | "access" | null = null;
  @state() private error: string | null = null;
  @state() private flash: string | null = null;
  @state() private showQr = false;
  @state() private confirmAccess = false;

  private readonly demo = dashLinkDemoState();
  private readonly hosted = isCloudBuild() || isSaasMode();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;
  /** <ib-remote-access-setup> fires `remote-link` when it creates/removes the link. */
  private readonly onRemoteLink = () => void this.load(true);

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(REMOTE_LINK_EVENT, this.onRemoteLink);
    if (this.demo) {
      this.link = demoDashboardLink(this.demo);
      return;
    }
    if (this.hosted) return;
    if (this.client) void this.load();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(REMOTE_LINK_EVENT, this.onRemoteLink);
    this.stopPoll();
    if (this.flashTimer) clearTimeout(this.flashTimer);
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has("client") && this.client && !this.link && !this.loading && !this.demo && !this.hosted) void this.load();
  }

  private async rpc<T>(method: string, params?: unknown): Promise<T> {
    if (!this.client) throw new Error("Not connected to InfiniBot yet.");
    return (await this.client.request(method, params ?? {})) as T;
  }

  async load(quiet = false): Promise<void> {
    if (this.demo || this.hosted) return;
    if (!quiet) this.loading = true;
    try {
      const l = await this.rpc<DashboardLink>(DASHBOARD_LINK_RPC);
      this.link = l;
      if (!quiet) this.error = null;
      if (WAITING.has(l.state)) this.startPoll();
      else this.stopPoll();
    } catch (err) {
      if (!quiet) this.error = errText(err);
    } finally {
      this.loading = false;
    }
  }

  private startPoll() {
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => void this.load(true), POLL_MS);
  }

  private stopPoll() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  private say(text: string) {
    this.flash = text;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => (this.flash = null), 2400);
  }

  private async copy(text: string, what = "Link copied.") {
    if (await copyText(text)) this.say(what);
    else this.error = "Couldn't copy. Select the link and copy it by hand.";
  }

  private async open(url: string) {
    if (this.demo) return this.say("Demo: nothing opened.");
    const how = await openExternal(url, this.client);
    this.say(how === "tab" ? "Opened in a new tab." : "Opened in your web browser.");
  }

  /** Explicit, two-step: fetch the token-bearing link only now, copy it, never render it. */
  private async copyWithAccess() {
    if (this.demo) {
      this.confirmAccess = false;
      return this.say("Demo: nothing copied.");
    }
    this.busy = "access";
    this.error = null;
    try {
      const l = await this.rpc<DashboardLink>(DASHBOARD_LINK_RPC, { withAccess: true });
      if (!l.accessUrl) throw new Error("This gateway can't make a link with access (no token set).");
      await this.copy(l.accessUrl, "Link with access copied. Only paste it on your own devices.");
    } catch (err) {
      this.error = errText(err);
    } finally {
      this.busy = null;
      this.confirmAccess = false;
    }
  }

  private async signIn() {
    this.busy = "login";
    this.error = null;
    try {
      const r = await this.rpc<{ authUrl: string | null; connected: boolean }>("network.tailscale.remote.login");
      if (r.authUrl) await this.open(r.authUrl);
      this.startPoll();
      await this.load(true);
    } catch (err) {
      this.error = errText(err);
    } finally {
      this.busy = null;
    }
  }

  private async enableHttps() {
    this.busy = "create";
    this.error = null;
    try {
      const r = await this.rpc<{ note: string | null }>("network.tailscale.remote.create");
      if (r.note) this.say(r.note);
      await this.load(true);
    } catch (err) {
      this.error = errText(err);
    } finally {
      this.busy = null;
    }
  }

  // ── render ──

  private renderChecks(l: DashboardLink) {
    if (!l.checks.length) return nothing;
    return html`<ul class="checks" data-testid="tdl-checks">
      ${l.checks.map(
        (c) => html`<li class="check ${c.ok === true ? "is-ok" : c.ok === false ? "is-todo" : "is-unknown"}" data-check=${c.id} title=${c.label}>
          <span class="check__dot">${c.ok === true ? icon("check") : c.ok === false ? icon("circle") : icon("clock")}</span>
          <span>${c.label}</span>
        </li>`,
      )}
    </ul>`;
  }

  private renderLink(url: string, l: DashboardLink) {
    let qr = "";
    if (this.showQr) {
      try {
        qr = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderQrSvg(url))}`;
      } catch {
        qr = "";
      }
    }
    return html`<div class="link ${l.scheme === "https" ? "is-ok" : "is-warn"}">
        <span class="link__icon">${l.scheme === "https" ? icon("lock") : icon("alert")}</span>
        <code class="link__url" data-testid="tdl-url">${url}</code>
      </div>
      <div class="row">
        <button class="btn" data-testid="tdl-copy" @click=${() => void this.copy(url)}>${icon("copy")} Copy</button>
        <button class="btn" data-testid="tdl-open" @click=${() => void this.open(url)}>${icon("externalLink")} Open</button>
        <button class="btn" data-testid="tdl-qr" @click=${() => (this.showQr = !this.showQr)}>${icon("smartphone")} ${this.showQr ? "Hide QR" : "QR code"}</button>
        ${l.access.canShareAccess
          ? html`<button class="btn" data-testid="tdl-copy-access" ?disabled=${this.busy === "access"} @click=${() => (this.confirmAccess = !this.confirmAccess)}>
              ${icon("key")} Copy link with access
            </button>`
          : nothing}
      </div>
      ${this.confirmAccess
        ? html`<div class="confirm" role="alertdialog" data-testid="tdl-access-confirm">
            <p>${icon("shieldCheck")} This link includes your access token, so whoever opens it is signed in as you. Only paste it on your own devices. It isn't shown on screen.</p>
            <div class="row">
              <button class="btn primary" data-testid="tdl-access-yes" ?disabled=${this.busy === "access"} @click=${() => void this.copyWithAccess()}>
                ${this.busy === "access" ? "Copying…" : "Copy it"}
              </button>
              <button class="btn" @click=${() => (this.confirmAccess = false)}>Cancel</button>
            </div>
          </div>`
        : nothing}
      ${this.showQr && qr
        ? html`<div class="qrwrap"><img class="qr" data-testid="tdl-qr-img" alt="QR code for ${url}" src=${qr} />
            <p class="hint">Scan with a phone that has Tailscale on and signed in to the same account.</p></div>`
        : nothing}
      ${l.ipUrl && l.ipUrl !== url
        ? html`<p class="hint" data-testid="tdl-ip">Tailnet IP fallback: <code>${l.ipUrl}</code>
            <button class="mini" @click=${() => void this.copy(l.ipUrl!)}>Copy</button></p>`
        : nothing}
      <p class="hint">${l.access.note}</p>`;
  }

  private renderFix(l: DashboardLink) {
    const buttons = [];
    if (l.action === "login") {
      buttons.push(html`<button class="btn primary" data-testid="tdl-signin" ?disabled=${this.busy === "login"} @click=${() => void this.signIn()}>
        ${icon("lock")} ${this.busy === "login" ? "Starting…" : "Sign in to Tailscale"}</button>`);
    }
    if (l.action === "create-https") {
      buttons.push(html`<button class="btn primary" data-testid="tdl-enable-https" ?disabled=${this.busy === "create"} @click=${() => void this.enableHttps()}>
        ${icon("link")} ${this.busy === "create" ? "Turning on…" : "Turn on HTTPS link"}</button>`);
    }
    if (l.state === "not-installed") {
      buttons.push(html`<button class="btn primary" data-testid="tdl-download" @click=${() => void this.open("https://tailscale.com/download")}>
        ${icon("download")} Download Tailscale</button>`);
    }
    if (l.state === "needs-approval") {
      buttons.push(html`<button class="btn primary" @click=${() => void this.open("https://login.tailscale.com/admin/machines")}>${icon("externalLink")} Open Machines</button>`);
    }
    if (l.state === "no-magicdns") {
      buttons.push(html`<button class="btn primary" @click=${() => void this.open("https://login.tailscale.com/admin/dns")}>${icon("externalLink")} Open DNS settings</button>`);
    }
    buttons.push(html`<button class="btn" data-testid="tdl-refresh" ?disabled=${this.loading} @click=${() => void this.load()}>${icon("refresh")} Check again</button>`);
    return html`${l.help.length ? html`<ol class="steps" data-testid="tdl-help">${l.help.map((h) => html`<li>${h}</li>`)}</ol>` : nothing}
      <div class="row">${buttons}</div>`;
  }

  private renderHosted() {
    const url = `${window.location.origin}${window.location.pathname.replace(/\/[^/]*$/, "")}/dashboard`;
    return html`<p class="sub">Your InfiniBot Cloud workspace already has a web link that works on every device. Tailscale isn't needed.</p>
      <div class="link is-ok"><span class="link__icon">${icon("globe")}</span><code class="link__url" data-testid="tdl-url">${url}</code></div>
      <div class="row"><button class="btn" data-testid="tdl-copy" @click=${() => void this.copy(url)}>${icon("copy")} Copy</button></div>`;
  }

  render() {
    const l = this.link;
    const hosted = this.hosted || l?.state === "cloud";
    const pill = hosted ? { tone: "ok", text: "Cloud" } : statusPill(l);
    return html`<section
      class="card"
      data-testid="tailscale-dashboard-link"
      data-state=${hosted ? "cloud" : (l?.state ?? "loading")}
      data-ib-target=${this.context === "settings" ? "control:access/tailscale-dashboard-link" : "control:setup/tailscale-dashboard-link"}
    >
      <header class="head">
        <span class="head__icon">${icon("link")}</span>
        <div class="head__text">
          <div class="eyebrow">Tailscale · MagicDNS</div>
          <h3>Tailscale dashboard link</h3>
          ${hosted ? nothing : html`<p class="sub">Open this dashboard from any phone or computer signed in to your tailnet.</p>`}
        </div>
        <span class="pill is-${pill.tone}" data-testid="tdl-pill">${pill.text}</span>
      </header>
      ${this.demo ? html`<p class="demo">Demo preview: ${this.demo}. Nothing here is real.</p>` : nothing}
      ${hosted
        ? this.renderHosted()
        : l
          ? html`${this.renderChecks(l)}
              ${l.url ? this.renderLink(l.url, l) : html`<p class="msg">${l.message}</p>`}
              ${l.warnings.map((w) => html`<p class="warn">${icon("alert")} ${w}</p>`)}
              ${l.state !== "ready" ? this.renderFix(l) : nothing}`
          : this.loading
            ? html`<p class="wait"><span class="spin"></span>Checking Tailscale on this computer…</p>`
            : nothing}
      ${this.flash ? html`<p class="note" role="status" data-testid="tdl-flash">${icon("check")} ${this.flash}</p>` : nothing}
      ${this.error ? html`<p class="err" role="alert" data-testid="tdl-error">${icon("alert")} ${this.error}</p>` : nothing}
    </section>`;
  }

  static styles = css`
    :host { display: block; color: var(--text, #e8e6e1); font-size: 14px; }
    .card { border: 1px solid rgba(212, 175, 55, 0.22); border-radius: 16px; padding: 20px 22px; background: rgba(12, 12, 16, 0.72); display: grid; gap: 12px; min-width: 0; }
    .head { display: flex; gap: 14px; align-items: flex-start; }
    .head__text { flex: 1; min-width: 0; }
    .head__icon { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; color: #d4af37; background: rgba(212, 175, 55, 0.1); border: 1px solid rgba(212, 175, 55, 0.25); flex-shrink: 0; }
    .head__icon svg { width: 20px; height: 20px; }
    .eyebrow { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: #d4af37; font-weight: 650; }
    h3 { margin: 2px 0 4px; font-size: 17px; font-weight: 650; color: #fff; }
    .sub, .msg { margin: 0; color: rgba(255, 255, 255, 0.62); line-height: 1.5; }
    .pill { flex-shrink: 0; font-size: 12px; font-weight: 650; padding: 4px 10px; border-radius: 999px; border: 1px solid; white-space: nowrap; }
    .pill.is-ok { color: #4ade80; border-color: rgba(74, 222, 128, 0.4); background: rgba(74, 222, 128, 0.08); }
    .pill.is-warn { color: #fbbf24; border-color: rgba(251, 191, 36, 0.4); background: rgba(251, 191, 36, 0.08); }
    .pill.is-off { color: rgba(255, 255, 255, 0.6); border-color: rgba(255, 255, 255, 0.18); }
    .checks { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .check { display: flex; gap: 8px; align-items: center; padding: 7px 10px; border-radius: 10px; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.06); color: rgba(255, 255, 255, 0.65); min-width: 0; }
    .check > span:last-child { min-width: 0; overflow-wrap: anywhere; line-height: 1.35; }
    .check__dot { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; flex-shrink: 0; }
    .check__dot svg { width: 13px; height: 13px; }
    .check.is-ok { color: #fff; border-color: rgba(74, 222, 128, 0.25); }
    .check.is-ok .check__dot { background: rgba(74, 222, 128, 0.16); color: #4ade80; }
    .check.is-todo .check__dot { color: #d4af37; }
    .check.is-unknown .check__dot { color: rgba(255, 255, 255, 0.35); }
    .row { display: flex; gap: 8px; flex-wrap: wrap; }
    .btn { display: inline-flex; align-items: center; gap: 7px; padding: 9px 14px; min-height: 40px; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.14); background: rgba(255, 255, 255, 0.05); color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
    .btn:hover:not(:disabled) { border-color: rgba(212, 175, 55, 0.5); }
    .btn:disabled { opacity: 0.55; cursor: progress; }
    .btn.primary { background: linear-gradient(135deg, #d4af37, #b8902a); color: #111; border-color: #c9951d; }
    .btn svg { width: 15px; height: 15px; }
    .mini { margin-left: 6px; font: inherit; font-size: 12px; color: #d4af37; background: none; border: 1px solid rgba(212, 175, 55, 0.35); border-radius: 8px; padding: 2px 8px; cursor: pointer; }
    .hint { margin: 0; color: rgba(255, 255, 255, 0.55); font-size: 13px; line-height: 1.5; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; background: rgba(255, 255, 255, 0.06); padding: 2px 6px; border-radius: 6px; word-break: break-all; }
    .link { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-radius: 12px; background: rgba(0, 0, 0, 0.35); border: 1px solid rgba(212, 175, 55, 0.3); min-width: 0; }
    .link.is-ok { border-color: rgba(74, 222, 128, 0.45); }
    .link.is-warn { border-color: rgba(251, 191, 36, 0.45); }
    .link__icon { color: #d4af37; display: grid; flex-shrink: 0; }
    .link.is-ok .link__icon { color: #4ade80; }
    .link.is-warn .link__icon { color: #fbbf24; }
    .link__icon svg { width: 18px; height: 18px; }
    .link__url { background: none; padding: 0; font-size: 14px; color: #fff; min-width: 0; }
    .confirm { border: 1px solid rgba(251, 191, 36, 0.35); background: rgba(251, 191, 36, 0.06); border-radius: 12px; padding: 12px 14px; display: grid; gap: 10px; }
    .confirm p { margin: 0; display: flex; gap: 8px; line-height: 1.5; color: #fde68a; font-size: 13px; }
    .confirm svg, .note svg, .err svg, .warn svg { width: 15px; height: 15px; flex-shrink: 0; margin-top: 2px; }
    .qrwrap { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }
    .qr { width: 180px; height: 180px; background: #fff; padding: 8px; border-radius: 12px; image-rendering: pixelated; }
    .qrwrap .hint { flex: 1; min-width: 160px; }
    .steps { margin: 0; padding-left: 20px; display: grid; gap: 4px; color: rgba(255, 255, 255, 0.8); line-height: 1.5; }
    .warn { margin: 0; display: flex; gap: 8px; color: #fbbf24; font-size: 13px; line-height: 1.5; }
    .note { margin: 0; display: flex; gap: 8px; color: #e9d48b; font-size: 13px; line-height: 1.5; }
    .err { margin: 0; display: flex; gap: 8px; color: #fca5a5; font-size: 13px; line-height: 1.5; }
    .wait { margin: 0; display: flex; align-items: center; gap: 8px; color: rgba(255, 255, 255, 0.55); font-size: 13px; }
    .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid rgba(212, 175, 55, 0.25); border-top-color: #d4af37; animation: spin 0.9s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .demo { margin: 0; font-size: 12px; color: #fbbf24; }
    @media (max-width: 900px) { .checks { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 560px) {
      .card { padding: 16px; }
      .head { flex-wrap: wrap; gap: 6px 12px; }
      .head__text { flex: 1 1 calc(100% - 54px); }
      .pill { margin-left: 52px; }
      .checks { grid-template-columns: 1fr; }
      .btn { flex: 1 1 auto; justify-content: center; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-tailscale-dashboard-link": TailscaleDashboardLink;
  }
}
