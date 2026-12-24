/**
 * <ib-upgrade-gate> in the open-source build: says plainly that something is
 * switched off or not included. There is no plan logic here.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";

const PRODUCT_URL = "https://infinibotos.com";

@customElement("ib-upgrade-gate")
export class IbUpgradeGate extends LitElement {
  @property() feature = "";
  @property() variant: "inline" | "modal" | "chip" = "inline";
  @property() heading = "";
  @property() detail = "";
  @property() state = "";
  @property({ attribute: false }) context: { missingReason?: string } | null = null;
  @property({ attribute: false }) setupAction: { label: string } | null = null;
  @property({ attribute: false }) secondary: { label: string; onClick: () => void } | null = null;

  static styles = css`
    :host { display: block; }
    :host([variant="chip"]) { display: inline-block; }
    .card { max-width: 560px; margin: 48px auto; padding: 28px; border-radius: 16px; border: 1px solid var(--border, #3a3a3a); background: var(--card, rgba(20, 20, 22, 0.7)); color: var(--text, #eee); text-align: center; }
    h2 { margin: 0 0 10px; font-size: 20px; }
    p { margin: 0 0 16px; line-height: 1.5; }
    .chip { font-size: 12px; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--border, #3a3a3a); }
    button, a { font: inherit; color: var(--accent, #e9c46a); background: none; border: 1px solid currentColor; border-radius: 10px; padding: 8px 14px; cursor: pointer; text-decoration: none; }
  `;

  private setup = () => {
    this.dispatchEvent(new CustomEvent("ib-gate-setup", { bubbles: true, composed: true, cancelable: true }));
  };

  render() {
    if (this.state === "loading") return html`<div class="card" role="status">Loading…</div>`;
    const off = this.context?.missingReason === "off";
    const text = off ? this.detail : "This isn't included in the open-source build of InfiniBot.";
    if (this.variant === "chip") return html`<span class="chip" title=${text}>${this.heading || "Not included"}</span>`;
    return html`<div class="card">
      ${this.heading ? html`<h2>${this.heading}</h2>` : nothing}
      <p>${text}</p>
      ${off && this.setupAction
        ? html`<button type="button" @click=${this.setup}>${this.setupAction.label}</button>`
        : html`<a href=${PRODUCT_URL} target="_blank" rel="noopener">About the full product</a>`}
    </div>`;
  }
}

export function openUpgradeGate(..._a: unknown[]): void {
  window.open(PRODUCT_URL, "_blank", "noopener");
}
