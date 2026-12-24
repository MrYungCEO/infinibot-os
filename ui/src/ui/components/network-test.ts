/**
 * <ib-network-test> — "Test connection": asks the gateway (`saas.network.test`)
 * whether this workspace can reach provider and channel APIs, and lists each
 * host with its HTTP status / failure reason. Public endpoints only; no keys
 * are sent. Shown next to a "Couldn't reach …" error so the user can tell a
 * rejected key from a workspace with no internet access.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import type { GatewayBrowserClient } from "../gateway";

import {
  summarizeNetworkTest,
  type NetworkTestResponse,
} from "../onboarding/network-test-model";

export { isNetworkErrorText } from "../onboarding/network-test-model";

@customElement("ib-network-test")
export class IbNetworkTest extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @state() private busy = false;
  @state() private res: NetworkTestResponse | null = null;
  @state() private error: string | null = null;

  static styles = css`
    :host { display: block; margin-top: 10px; font: inherit; color: inherit; }
    button {
      font: inherit; font-size: 13px; font-weight: 600; cursor: pointer;
      padding: 7px 14px; border-radius: 999px;
      color: var(--sob-gold, #e8c46a); background: transparent;
      border: 1px solid color-mix(in srgb, var(--sob-gold, #e8c46a) 55%, transparent);
    }
    button:hover:not([disabled]) { background: color-mix(in srgb, var(--sob-gold, #e8c46a) 12%, transparent); }
    button[disabled] { opacity: 0.6; cursor: progress; }
    .sum { margin: 10px 0 6px; font-size: 13px; line-height: 1.45; }
    .sum.ok { color: var(--sob-ok, #6fd39a); }
    .sum.bad { color: var(--sob-danger, #ff8a7a); }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
    li { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; gap: 8px; align-items: baseline; font-size: 12.5px; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--sob-ok, #6fd39a); transform: translateY(-1px); }
    li.fail .dot { background: var(--sob-danger, #ff8a7a); }
    .host { opacity: 0.6; }
    .meta { opacity: 0.75; font-variant-numeric: tabular-nums; text-align: right; }
    li.fail .meta { opacity: 1; color: var(--sob-danger, #ff8a7a); }
    li > span { min-width: 0; overflow-wrap: anywhere; }
    @media (max-width: 520px) {
      /* Narrow: the failure reason goes on its own line under the service name. */
      li.fail .meta { grid-column: 2 / -1; text-align: left; }
      .host { display: block; }
    }
  `;

  private async run(): Promise<void> {
    if (!this.client || this.busy) return;
    this.busy = true;
    this.error = null;
    try {
      this.res = await this.client.request<NetworkTestResponse>("saas.network.test", {});
    } catch (err) {
      this.res = null;
      this.error = `Couldn't run the test: ${String((err as Error)?.message ?? err)}`;
    }
    this.busy = false;
  }

  render() {
    const res = this.res;
    return html`
      <button type="button" data-testid="net-test-run" ?disabled=${this.busy || !this.client} @click=${() => void this.run()}>
        ${this.busy ? "Testing connection…" : res ? "Test again" : "Test connection"}
      </button>
      ${this.error ? html`<div class="sum bad" role="alert">${this.error}</div>` : nothing}
      ${res
        ? html`<div class="sum ${res.ok ? "ok" : "bad"}" role="status" data-testid="net-test-summary">${summarizeNetworkTest(res)}</div>
            <ul data-testid="net-test-results">
              ${res.results.map(
                (r) => html`<li class=${r.ok ? "ok" : "fail"}>
                  <span class="dot"></span>
                  <span>${r.label} <span class="host">${r.host}</span></span>
                  <span class="meta">${r.ok ? `reachable · ${r.ms} ms` : `${r.hint ?? "failed"}${r.code ? ` (${r.code})` : ""}`}</span>
                </li>`,
              )}
            </ul>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-network-test": IbNetworkTest;
  }
}
