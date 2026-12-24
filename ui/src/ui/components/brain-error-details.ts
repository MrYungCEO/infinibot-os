/**
 * <ib-brain-error-details> — "Show details" for a friendly error card: the
 * raw CLI / API error, collapsed by default, selectable and copyable. Used by
 * the chat error card and Settings › Coders (update log, Test failures).
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { icon } from "../icons";

@customElement("ib-brain-error-details")
export class BrainErrorDetails extends LitElement {
  /** Raw text (or log lines joined with \n). */
  @property() raw = "";
  @property() label = "Show details";
  @property({ type: Boolean, reflect: true }) open = false;
  @state() private copied = false;

  private async copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.raw);
    } catch {
      // Insecure context (plain http on a LAN IP): select the text instead.
      const pre = this.renderRoot.querySelector("pre");
      if (pre) {
        const r = document.createRange();
        r.selectNodeContents(pre);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(r);
        try {
          document.execCommand("copy");
        } catch {
          /* selected; the user can press Ctrl+C */
        }
      }
    }
    this.copied = true;
    setTimeout(() => (this.copied = false), 1600);
  }

  render() {
    if (!this.raw.trim()) return nothing;
    return html`
      <button
        type="button"
        class="toggle"
        aria-expanded=${this.open ? "true" : "false"}
        data-testid="brain-error-details-toggle"
        @click=${() => (this.open = !this.open)}
      >
        ${icon(this.open ? "chevronUp" : "chevronDown")}${this.open ? "Hide details" : this.label}
      </button>
      ${this.open
        ? html`<div class="box">
            <pre data-testid="brain-error-raw">${this.raw}</pre>
            <button type="button" class="copy" data-testid="brain-error-copy" @click=${() => void this.copy()}>
              ${icon(this.copied ? "check" : "copy")}${this.copied ? "Copied" : "Copy"}
            </button>
          </div>`
        : nothing}
    `;
  }

  static styles = css`
    :host { display: block; --gold: var(--glass-gold, var(--g-primary, #d4af37)); }
    .toggle {
      appearance: none; background: none; border: 0; padding: 4px 0; min-height: 36px; cursor: pointer;
      font: inherit; font-size: 12.5px; color: var(--muted); display: inline-flex; align-items: center; gap: 6px;
    }
    .toggle:hover { color: var(--text); }
    .toggle svg, .copy svg { width: 14px; height: 14px; flex: none; }
    .toggle:focus-visible, .copy:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; border-radius: 6px; }
    .box {
      position: relative; margin-top: 4px; border-radius: 10px;
      border: 1px solid color-mix(in srgb, var(--text) 12%, transparent);
      background: color-mix(in srgb, #000 35%, transparent);
    }
    pre {
      margin: 0; padding: 10px 12px 34px; max-height: 220px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere;
      font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: color-mix(in srgb, var(--text) 85%, transparent);
      user-select: text;
    }
    .copy {
      position: absolute; right: 8px; bottom: 6px; appearance: none; cursor: pointer; font: inherit; font-size: 12px; min-height: 28px;
      display: inline-flex; align-items: center; gap: 6px; padding: 0 10px; border-radius: 8px; color: var(--gold);
      border: 1px solid color-mix(in srgb, var(--gold) 45%, transparent); background: color-mix(in srgb, var(--gold) 10%, transparent);
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-brain-error-details": BrainErrorDetails;
  }
}
