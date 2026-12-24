/**
 * <voice-call-picker> — "who am I calling" on the Voice page.
 *
 * A chip in the sub-tab bar names the chat the next call runs on (a pinned
 * contact or a recent chat, call-contacts.ts) with an "Open chat" link to it;
 * tapping it opens the list: pinned contacts then recent chats, most recent
 * first, each with a one-tap Call button and a pin toggle. Data loading and
 * calling live in the console; this element only renders and emits:
 *
 *   pick      { contact }            select (no call)
 *   call      { contact }            select and call now
 *   pin       { agentId, pinned }    pin / unpin an agent contact
 *   open-chat { key }                open that chat
 *   refresh                          the list was opened (reload it)
 */

import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { shortAge, type CallContact } from "./call-contacts.js";

@customElement("voice-call-picker")
export class VoiceCallPicker extends LitElement {
  @property({ attribute: false }) contacts: CallContact[] = [];
  @property({ attribute: false }) selected: CallContact | null = null;
  /** A remembered chat that can't be called any more (shown instead of silently picking another). */
  @property({ attribute: false }) missing: { label: string; reason: string } | null = null;
  @property({ type: Boolean }) loading = false;
  @property() error = "";
  /** A call is live: the target can't change, Call buttons are off. */
  @property({ type: Boolean }) busy = false;

  @state() private open = false;

  static styles = css`
    :host { position: relative; display: inline-flex; min-width: 0; flex: 0 1 auto; }
    * { box-sizing: border-box; }
    .chip {
      display: inline-flex; align-items: center; gap: 8px; min-width: 0; max-width: min(440px, 52vw);
      padding: 4px 6px 4px 12px; border-radius: 999px;
      font: 600 12px/1 var(--font-ui, "Inter", system-ui, sans-serif); color: var(--glass-fg-2, rgba(255, 255, 255, 0.78));
      /* Clear glass pill (same as the Voice page's other pills, voice-glass-styles.ts). */
      border: 0; background: var(--glass-sheen, none), rgba(255, 255, 255, 0.1);
      box-shadow: inset 0 0 0 1px var(--glass-stroke, rgba(255, 255, 255, 0.1)), inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 6px 18px -10px rgba(0, 0, 0, 0.6);
    }
    .chip.bad { box-shadow: inset 0 0 0 1px rgba(248, 113, 113, 0.6); }
    .who {
      display: inline-flex; align-items: center; gap: 8px; min-width: 0; min-height: 30px; padding: 0; border: 0; background: transparent;
      color: inherit; font: inherit; cursor: pointer;
    }
    .who:disabled { cursor: default; }
    .k { color: var(--glass-fg-3, rgba(255, 255, 255, 0.66)); text-transform: uppercase; letter-spacing: 0.12em; font-size: 9.5px; flex: none; }
    .who b { color: #ffe49a; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .chip.bad .who b { color: #fca5a5; }
    .caret { flex: none; opacity: 0.7; }
    .open {
      flex: none; display: inline-flex; align-items: center; gap: 4px; min-height: 28px; padding: 0 10px; border-radius: 999px; cursor: pointer;
      font: 600 10px/1 var(--mono, ui-monospace, monospace); letter-spacing: 0.12em; text-transform: uppercase; color: #ffe49a;
      border: 1px solid rgba(214, 166, 42, 0.35); background: rgba(245, 200, 75, 0.06);
    }
    .open:hover { background: rgba(245, 200, 75, 0.14); }
    .open:focus-visible, .who:focus-visible, .row button:focus-visible { outline: 1px solid #ffe49a; outline-offset: 2px; }
    .panel {
      position: absolute; top: calc(100% + 8px); left: 0; z-index: 80; width: min(420px, calc(100vw - 24px)); max-height: min(70vh, 560px); overflow-y: auto;
      padding: 8px; border-radius: 14px; border: 1px solid rgba(214, 166, 42, 0.32);
      background: linear-gradient(180deg, #14110a, #060709);
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.6), 0 0 24px -10px rgba(245, 200, 75, 0.5);
    }
    @media (max-width: 640px) { .panel { width: calc(100vw - 16px); max-height: 62vh; } .chip { max-width: calc(100vw - 16px); } }
    .sect { padding: 10px 8px 6px; font: 600 9.5px/1 var(--mono, ui-monospace, monospace); letter-spacing: 0.2em; text-transform: uppercase; color: rgba(226, 222, 212, 0.45); }
    .row { display: flex; align-items: center; gap: 10px; padding: 6px 6px 6px 8px; border-radius: 10px; border: 1px solid transparent; }
    .row:hover { background: rgba(245, 200, 75, 0.05); }
    .row.on { border-color: rgba(245, 200, 75, 0.45); background: rgba(245, 200, 75, 0.08); }
    .row.off { opacity: 0.55; }
    .av {
      flex: none; width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; font: 700 12px/1 ui-sans-serif, system-ui, sans-serif;
      color: #1a1405; background: linear-gradient(180deg, #ffe49a, #c99a2e);
    }
    .row[data-kind="recent"] .av { color: #ffe49a; background: rgba(245, 200, 75, 0.1); border: 1px solid rgba(245, 200, 75, 0.35); }
    .row[data-kind="cli"] .av { color: #ffe49a; background: #0b0d10; border: 1px solid rgba(245, 200, 75, 0.35); font-size: 10px; }
    .txt { flex: 1 1 auto; min-width: 0; display: grid; gap: 3px; text-align: left; border: 0; background: transparent; color: inherit; cursor: pointer; padding: 0; font: inherit; }
    .txt .n { color: #f4efe2; font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .txt .s { color: rgba(226, 222, 212, 0.5); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .age { flex: none; color: rgba(226, 222, 212, 0.45); font: 500 10.5px/1 var(--mono, ui-monospace, monospace); }
    .pin, .call {
      flex: none; display: inline-grid; place-items: center; min-width: 34px; min-height: 34px; border-radius: 999px; cursor: pointer;
      border: 1px solid rgba(214, 166, 42, 0.3); background: transparent; color: rgba(226, 222, 212, 0.6);
    }
    .pin[aria-pressed="true"] { color: #ffe49a; border-color: rgba(245, 200, 75, 0.55); }
    .call { color: #04130a; background: #22c55e; border-color: #22c55e; }
    .call:disabled, .pin:disabled { opacity: 0.4; cursor: not-allowed; }
    svg { width: 15px; height: 15px; }
    .msg { padding: 14px 10px; color: rgba(226, 222, 212, 0.6); font-size: 12.5px; }
    .msg.bad { color: #fca5a5; }
    @media (pointer: coarse) { .pin, .call { min-width: 44px; min-height: 44px; } }
  `;

  private onDocClick = (e: MouseEvent) => {
    if (!this.open) return;
    if (!e.composedPath().includes(this)) this.open = false;
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.open) this.open = false;
  };

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("click", this.onDocClick, true);
    document.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("click", this.onDocClick, true);
    document.removeEventListener("keydown", this.onKey);
  }

  private emit(name: string, detail: unknown = {}) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private toggle() {
    if (this.busy) return;
    this.open = !this.open;
    if (this.open) this.emit("refresh");
  }

  render() {
    const sel = this.selected;
    const bad = Boolean(this.missing);
    const name = this.missing ? `${this.missing.label} — unavailable` : sel?.label ?? (this.loading ? "Loading…" : "Pick who to call");
    return html`<div class="chip ${bad ? "bad" : ""}" data-testid="voice-call-target" data-target-key=${sel?.key ?? ""}
        title=${this.missing ? this.missing.reason : sel?.key ? `Calls run in chat ${sel.key}` : ""}>
        <button class="who" ?disabled=${this.busy} aria-haspopup="listbox" aria-expanded=${this.open ? "true" : "false"}
          data-testid="voice-call-target-toggle" @click=${() => this.toggle()}>
          <span class="k">${this.busy ? "On call" : "Call"}</span><b>${name}</b>
          ${this.busy ? nothing : html`<svg class="caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>`}
        </button>
        ${sel?.key && !bad
          ? html`<button class="open" data-testid="voice-open-chat" title="Open this chat — the call's transcript is saved there"
              @click=${() => this.emit("open-chat", { key: sel.key })}>Open chat</button>`
          : nothing}
      </div>
      ${this.open ? this.renderPanel() : nothing}`;
  }

  private renderPanel() {
    const pinned = this.contacts.filter((c) => c.pinned);
    const recent = this.contacts.filter((c) => !c.pinned && c.kind !== "cli");
    const cli = this.contacts.filter((c) => c.kind === "cli");
    return html`<div class="panel" role="listbox" aria-label="Who to call" data-testid="voice-call-picker">
      ${this.missing ? html`<div class="msg bad" role="status" data-testid="voice-call-missing">${this.missing.label}: ${this.missing.reason}. Pick another chat below.</div>` : nothing}
      ${this.error ? html`<div class="msg bad" role="status">${this.error}</div>` : nothing}
      ${cli.length ? html`<div class="sect">Voice routing</div>${cli.map((c) => this.renderRow(c))}` : nothing}
      <div class="sect">Pinned</div>
      ${pinned.length
        ? pinned.map((c) => this.renderRow(c))
        : html`<div class="msg">${this.loading ? "Loading contacts…" : "No pinned contacts yet — pin an agent with the star."}</div>`}
      <div class="sect">Recent</div>
      ${recent.length ? recent.map((c) => this.renderRow(c)) : html`<div class="msg">${this.loading ? "Loading chats…" : "No recent chats."}</div>`}
    </div>`;
  }

  private renderRow(c: CallContact) {
    const on = this.selected?.key === c.key && this.selected?.kind === c.kind;
    const initial = c.kind === "cli" ? "CLI" : (c.label.trim()[0] ?? "?").toUpperCase();
    const pick = () => {
      this.open = false;
      this.emit("pick", { contact: c });
    };
    return html`<div class="row ${on ? "on" : ""} ${c.available ? "" : "off"}" role="option" aria-selected=${on ? "true" : "false"}
      data-kind=${c.kind} data-contact-key=${c.key} data-testid="voice-call-row">
      <span class="av" aria-hidden="true">${initial}</span>
      <button class="txt" ?disabled=${!c.available} @click=${pick} title=${c.key ? `Chat ${c.key}` : "The Voice page's CLI session"}>
        <span class="n">${c.label}</span>
        ${c.sub ? html`<span class="s">${c.sub}</span>` : nothing}
      </button>
      <span class="age">${shortAge(c.lastAt)}</span>
      ${c.kind === "cli"
        ? nothing
        : html`<button class="pin" aria-pressed=${c.pinned ? "true" : "false"} data-testid="voice-call-pin"
            title=${c.pinned ? `Unpin ${c.label}` : `Pin ${c.label} as a contact`}
            @click=${() => this.emit("pin", { agentId: c.agentId, pinned: !c.pinned })}>
            <svg viewBox="0 0 24 24" fill=${c.pinned ? "currentColor" : "none"} stroke="currentColor" stroke-width="2"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg>
          </button>`}
      <button class="call" ?disabled=${this.busy || !c.available} data-testid="voice-call-row-call" title=${`Call ${c.label}`} aria-label=${`Call ${c.label}`}
        @click=${() => {
          this.open = false;
          this.emit("call", { contact: c });
        }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m22 16.92-3.06-.85a2 2 0 0 0-1.9.5L15 18.6a16 16 0 0 1-9.6-9.6l2.43-2.04a2 2 0 0 0 .5-1.9L7.5 2A2 2 0 0 0 5.4.84a2 2 0 0 0-1.4.59L2.6 2.83A4 4 0 0 0 2 5.34c.6 7.5 6.16 13.06 13.66 13.66a4 4 0 0 0 2.5-.59l1.4-1.4a2 2 0 0 0 .43-2.09Z"/></svg>
      </button>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "voice-call-picker": VoiceCallPicker;
  }
}
