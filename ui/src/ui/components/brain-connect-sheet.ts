/**
 * <ib-brain-connect> — connect a key-less AI brain (Grok, ChatGPT/Codex,
 * Claude, Gemini…) IN PLACE, from wherever the user clicked its card: the chat
 * brain picker, the subscription error card, Simple-mode chips, Setup.
 *
 *   click ─► a blank tab opens inside the click (popup blockers allow it)
 *         ─► cliRouting.login starts the provider's own sign-in on the gateway
 *            (the member's private cloud Machine on InfiniBot Cloud)
 *         ─► the tab is pointed at the provider's sign-in / device page
 *         ─► this page stays put: "Waiting for Grok sign-in…", the one-time
 *            code, Open sign-in + a copyable link when the tab was blocked,
 *            Cancel, and Try again on failure
 *         ─► signed in ─► cliRouting.connect runs one test turn and makes it
 *            the default brain (chat routing, coders, the picker, onboarding)
 *         ─► toast + `ib-brain-connected` on window, so the caller carries on
 *            (chat resends the pending message, the picker re-reads status).
 *
 * Never navigates the page (no /setup?step=model, no reload). The flow itself
 * is onboarding/cli-setup.ts's CliSetupRunner, shared with onboarding.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";

import { withAppBase } from "../app-base";
import { CliRoutingModel, copyText, type CliRoutingBackendView } from "../controllers/cli-routing";
import { getGatewayClient } from "../gateway-client.js";
import { CliSetupRunner } from "../onboarding/cli-setup";
import { toastSuccess } from "../views/toast-notifications";

export const BRAIN_CONNECTED_EVENT = "ib-brain-connected";
export const BRAIN_CONNECT_STATE_EVENT = "ib-brain-connect-state";

export interface BrainConnectedDetail {
  backendId: string;
  label: string;
  /** The message the user was trying to send, when the connect started from a failed turn. */
  pendingText?: string;
  source?: string;
}

export interface BrainConnectOptions {
  pendingText?: string;
  /** Where the click came from (picker / subscription-card / onboarding / setup). */
  source?: string;
  /** Display name before cliRouting.status is read ("Grok"). */
  label?: string;
}

const AUTO_CLOSE_MS = 2200;

@customElement("ib-brain-connect")
export class BrainConnectSheet extends LitElement {
  private model = new CliRoutingModel(this, () => getGatewayClient(), {
    onSignedIn: (id) => this.runner.onSignedIn(id),
  });
  private runner = new CliSetupRunner(this, this.model, null, {
    onConnected: (b) => this.onConnected(b),
  });
  @state() private open = false;
  @state() private pasted = "";
  @state() private copied = false;
  private opts: BrainConnectOptions = {};
  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  /** Must be called synchronously from the click (it opens the sign-in tab). */
  begin(backendId: string, opts: BrainConnectOptions = {}): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = null;
    this.opts = opts;
    this.pasted = "";
    this.copied = false;
    this.open = true;
    this.emitState();
    void this.runner.startFromClick(backendId);
  }

  get backendId(): string | null {
    return this.runner.backendId;
  }

  get phase(): string {
    return this.open ? this.runner.phase : "closed";
  }

  cancel(): void {
    this.runner.reset();
    this.hide();
  }

  private hide(): void {
    this.open = false;
    this.emitState();
  }

  private emitState(): void {
    window.dispatchEvent(
      new CustomEvent(BRAIN_CONNECT_STATE_EVENT, {
        detail: { open: this.open, backendId: this.runner.backendId, phase: this.phase },
      }),
    );
  }

  private label(b?: CliRoutingBackendView | null): string {
    // The account people know ("Grok", "ChatGPT"), not the CLI's name.
    return b?.account || this.opts.label || b?.label || "your AI";
  }

  private onConnected(b: CliRoutingBackendView): void {
    const label = this.label(b);
    toastSuccess(`${label} is connected. It's now your default brain for chat and coders.`, 4000);
    const detail: BrainConnectedDetail = {
      backendId: b.id,
      label,
      ...(this.opts.pendingText ? { pendingText: this.opts.pendingText } : {}),
      ...(this.opts.source ? { source: this.opts.source } : {}),
    };
    window.dispatchEvent(new CustomEvent(BRAIN_CONNECTED_EVENT, { detail }));
    this.closeTimer = setTimeout(() => {
      this.runner.reset();
      this.hide();
    }, AUTO_CLOSE_MS);
  }

  private onPrimary(): void {
    const v = this.runner.view();
    const p = v.primary;
    if (!p || p.busy) return;
    if (p.id === "chat") {
      this.runner.reset();
      return this.hide();
    }
    if (p.id === "code") return void this.runner.submitCode(this.pasted);
    if (p.id === "retry" || p.id === "google" || p.id === "relogin" || p.id === "guide" || p.id === "apikey") {
      return this.runner.fix(p.id);
    }
    this.runner.primary(p.id);
  }

  private async copyLink(url: string): Promise<void> {
    this.copied = await copyText(url);
  }

  static styles = css`
    :host {
      position: fixed;
      right: 20px;
      bottom: 20px;
      z-index: 10050;
      width: min(420px, calc(100vw - 24px));
      font: inherit;
      color: var(--c-text, #ece6d3);
    }
    .sheet {
      border-radius: 18px;
      border: 1px solid rgba(212, 175, 55, 0.35);
      background: linear-gradient(180deg, rgba(22, 20, 14, 0.96), rgba(10, 10, 12, 0.97));
      box-shadow: 0 18px 60px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.03) inset;
      backdrop-filter: blur(18px);
      padding: 16px 16px 14px;
      display: grid;
      gap: 10px;
    }
    .head {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .title {
      margin: 0;
      font-size: 15px;
      font-weight: 650;
      flex: 1;
      min-width: 0;
    }
    .x {
      border: 0;
      background: none;
      color: var(--c-text-2, #a79f88);
      cursor: pointer;
      font-size: 18px;
      line-height: 1;
      padding: 4px;
      min-width: 32px;
      min-height: 32px;
    }
    .bar {
      height: 3px;
      border-radius: 3px;
      background: rgba(255, 255, 255, 0.08);
      overflow: hidden;
    }
    .bar span {
      display: block;
      height: 100%;
      background: linear-gradient(90deg, #b8902c, #f2d27a);
      transition: width 0.4s ease;
    }
    .line {
      margin: 0;
      font-size: 13.5px;
      line-height: 1.45;
      color: var(--c-text-2, #c9c1a9);
    }
    .line.err {
      color: #f3a59a;
    }
    .code {
      font: 600 22px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
      letter-spacing: 0.12em;
      text-align: center;
      padding: 10px;
      border-radius: 12px;
      border: 1px dashed rgba(212, 175, 55, 0.5);
      color: #f2d27a;
      user-select: all;
    }
    .link {
      display: flex;
      gap: 6px;
    }
    .link input,
    .paste {
      flex: 1;
      min-width: 0;
      font: 12.5px ui-monospace, SFMono-Regular, Menlo, monospace;
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(0, 0, 0, 0.35);
      color: inherit;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    .btn {
      border-radius: 999px;
      padding: 9px 16px;
      min-height: 40px;
      font: inherit;
      font-size: 13.5px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid rgba(212, 175, 55, 0.45);
      background: rgba(212, 175, 55, 0.08);
      color: #f2d27a;
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .btn.primary {
      background: linear-gradient(180deg, #e9c766, #b8902c);
      color: #17130a;
      border-color: transparent;
    }
    .btn[disabled] {
      opacity: 0.7;
      cursor: default;
    }
    .ghost {
      border: 0;
      background: none;
      color: var(--c-text-2, #a79f88);
      font: inherit;
      font-size: 13px;
      cursor: pointer;
      padding: 8px 6px;
      min-height: 40px;
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    .spin {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 2px solid currentColor;
      border-right-color: transparent;
      animation: s 0.8s linear infinite;
    }
    @keyframes s {
      to {
        transform: rotate(360deg);
      }
    }
    @media (max-width: 640px) {
      :host {
        left: 8px;
        right: 8px;
        bottom: calc(8px + env(safe-area-inset-bottom, 0px));
        width: auto;
      }
    }
  `;

  private heading(b: CliRoutingBackendView | null, phase: string): string {
    const label = this.label(b);
    switch (phase) {
      case "installing":
        return `Getting ${label} ready…`;
      case "signin":
        return `Waiting for ${label} sign-in…`;
      case "connecting":
        return `Connecting ${label}…`;
      case "done":
        return `${label} is connected`;
      case "error":
        return `${label} didn't connect`;
      default:
        return `Connecting ${label}…`;
    }
  }

  render() {
    if (!this.open) return nothing;
    const v = this.runner.view();
    const b = v.backend;
    const pct = Math.round(v.progress * 100);
    const login = v.login;
    const busy = Boolean(v.primary?.busy);
    const primaryLabel =
      v.phase === "done"
        ? this.opts.pendingText
          ? "Sending your message…"
          : "Continue"
        : v.primary?.id === "reopen"
          ? "Open sign-in"
          : (v.primary?.label ?? "");
    return html`<div
      class="sheet"
      role="dialog"
      aria-live="polite"
      aria-label=${this.heading(b, v.phase)}
      data-testid="bc-sheet"
      data-phase=${v.phase}
      data-backend=${this.runner.backendId ?? ""}
    >
      <div class="head">
        <h3 class="title" data-testid="bc-title">${this.heading(b, v.phase)}</h3>
        <button class="x" type="button" aria-label="Close" data-testid="bc-close" @click=${() => this.cancel()}>×</button>
      </div>
      <div class="bar" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow=${pct}>
        <span style=${`width:${pct}%`}></span>
      </div>
      <p class="line ${v.phase === "error" ? "err" : ""}" data-testid="bc-line">${v.line}</p>
      ${login?.userCode ? html`<div class="code" data-testid="bc-code">${login.userCode}</div>` : nothing}
      ${login?.url
        ? html`<div class="link">
            <input readonly aria-label="Sign-in link" data-testid="bc-link" .value=${login.url} @focus=${(e: Event) => (e.target as HTMLInputElement).select()} />
            <button class="btn" type="button" data-testid="bc-copy" @click=${() => void this.copyLink(login.url!)}>${this.copied ? "Copied" : "Copy link"}</button>
          </div>`
        : nothing}
      ${login?.needsCode
        ? html`<input
            class="paste"
            data-testid="bc-paste"
            placeholder="Paste the code from the sign-in page"
            autocomplete="off"
            .value=${this.pasted}
            @input=${(e: Event) => (this.pasted = (e.target as HTMLInputElement).value)}
          />`
        : nothing}
      <div class="row">
        ${v.primary && v.primary.id !== "chat"
          ? html`<button
              type="button"
              class="btn primary"
              data-testid=${v.primary.id === "reopen" ? "bc-open" : v.phase === "error" ? "bc-retry" : "bc-primary"}
              ?disabled=${busy}
              @click=${() => this.onPrimary()}
            >
              ${busy ? html`<span class="spin"></span>` : nothing}${primaryLabel}
            </button>`
          : v.phase === "done"
            ? html`<button type="button" class="btn primary" data-testid="bc-done" @click=${() => this.onPrimary()}>${primaryLabel}</button>`
            : nothing}
        ${login?.url && login.opened && v.phase === "signin"
          ? html`<button type="button" class="ghost" data-testid="bc-reopen" @click=${() => this.runner.primary("reopen")}>Open sign-in again</button>`
          : nothing}
        ${v.phase !== "done"
          ? html`<button type="button" class="ghost" data-testid="bc-cancel" @click=${() => this.cancel()}>Cancel</button>`
          : nothing}
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-brain-connect": BrainConnectSheet;
  }
}

let sheet: BrainConnectSheet | null = null;

/** The page's one connect sheet (created on first use). */
export function brainConnectSheet(): BrainConnectSheet {
  if (sheet && sheet.isConnected) return sheet;
  sheet = document.createElement("ib-brain-connect");
  document.body.appendChild(sheet);
  return sheet;
}

/**
 * Connect a key-less brain in place. Call it straight from the click handler
 * (not after an await): the provider's sign-in tab is opened during the click.
 */
export function startBrainConnect(backendId: string, opts: BrainConnectOptions = {}): BrainConnectSheet {
  const s = brainConnectSheet();
  s.begin(backendId, opts);
  return s;
}

/**
 * Setup › AI brain inside the running app (pushState + the app's popstate
 * router): no page load, nothing reset. For the API-key / local cards, which
 * need a form rather than a sign-in.
 */
export function openBrainSetupInApp(route = "/setup?step=model"): void {
  const url = withAppBase(route);
  window.history.pushState({}, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
