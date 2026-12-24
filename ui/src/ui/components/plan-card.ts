/** <ib-plan-card>: the open-source build has no plans, so it only says what is included. */
import { LitElement, html } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { GatewayBrowserClient } from "../gateway";

@customElement("ib-plan-card")
export class PlanCard extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property() variant: "card" | "compact" = "card";
  @property() from = "plan-card";

  protected createRenderRoot() {
    return this;
  }

  render() {
    return html`<div class="card" style="padding:14px 16px">
      <b>Open-source build</b>
      <div>Free plugins are included. Paid plugins are sold separately and are not part of this build.</div>
    </div>`;
  }
}
