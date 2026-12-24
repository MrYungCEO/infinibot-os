/**
 * <community-manager-settings> — the plugin's section on Setup › Plugins ›
 * Community Manager (manifest `contributes.settings`, builtin
 * "community-manager-overview"). A compact read-out of what's on, what's live
 * and health, plus Pause everything and links into /community.
 */

import { LitElement, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { FEATURE_META, FEATURES, type StatusResponse } from "../src/contract.js";
import { CommunityApi, type GatewayCallable } from "./api.js";
import { featureStage, modeLabel, STAGE_LABEL } from "./logic.js";
import { ensureCommunityStyles, ensureCommunityStylesIn } from "./styles.js";

@customElement("community-manager-settings")
export class CommunityManagerSettings extends LitElement {
  @property({ attribute: false }) client: GatewayCallable | null = null;
  @state() private status: StatusResponse | null = null;
  @state() private err: string | null = null;

  protected createRenderRoot() {
    ensureCommunityStyles();
    return this;
  }

  connectedCallback(): void {
    super.connectedCallback();
    ensureCommunityStylesIn(this.getRootNode());
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has("client") && this.client) void this.load();
  }

  private async load() {
    try {
      this.status = await new CommunityApi(this.client!).status();
      this.err = null;
    } catch (err) {
      this.err = err instanceof Error ? err.message : String(err);
    }
  }

  render() {
    const s = this.status;
    const open = (step?: number) => `/community${step ? `?step=${step}` : ""}`;
    return html`<div class="cmx cmx-compact" data-testid="community-settings-section">
      ${this.err ? html`<div class="cmx-banner warn">${this.err}</div>` : nothing}
      ${s
        ? html`<div class="cmx-row"><span class="cmx-pill cmx-tone-${modeLabel(s).tone}"><span class="cmx-dot"></span>${modeLabel(s).label}</span>
            <span class="cmx-note">${s.guild?.name ?? "No server yet"}</span>
            <a class="cmx-btn sm primary" href=${open(s.mode === "setup" ? s.setupStep : undefined)}>${s.mode === "setup" ? "Continue setup" : "Open Community"}</a>
            ${s.mode !== "setup"
              ? html`<button class="cmx-btn sm ${s.paused ? "ok" : "danger"}" @click=${async () => {
                  await new CommunityApi(this.client!).pause(!s.paused);
                  await this.load();
                }}>${s.paused ? "Resume everything" : "Pause everything"}</button>`
              : nothing}</div>
          <ul class="cmx-fsum">${FEATURES.map((f) => {
            const stage = featureStage(s.features[f]);
            return html`<li class=${stage}><span class="cmx-dot ${stage === "live" ? "ok" : stage === "test" ? "warn" : ""}"></span><b>${FEATURE_META[f].label}</b><span class="cmx-stage ${stage}">${STAGE_LABEL[stage]}</span></li>`;
          })}</ul>`
        : html`<span class="cmx-note">Loading…</span>`}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "community-manager-settings": CommunityManagerSettings;
  }
}
