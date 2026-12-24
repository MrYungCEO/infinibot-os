/**
 * <community-guide-panel> — "1:1 Guides" tab of /community: the settings for private 1:1 guide
 * threads (mode Off / Staff test / On, criteria toggles, guards, channels + roles) and the list
 * of guide threads with route, hand-off state and summary. Light DOM; shares styles.ts.
 */

import { LitElement, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import {
  GUIDE_TRIGGERS,
  type GuideMode,
  type GuideSession,
  type GuideSettings,
  type GuideTrigger,
} from "../src/contract.js";
import { icon } from "../../../ui/src/ui/icons.js";
import { CommunityApi, type GatewayCallable } from "./api.js";
import { parseIdList, relTime } from "./logic.js";
import { ensureCommunityStyles } from "./styles.js";

const MODES: Array<{ id: GuideMode; label: string; hint: string }> = [
  { id: "off", label: "Off", hint: "Never opens a guide thread. Default." },
  { id: "test", label: "Staff test", hint: "Only members with the test role (or listed ids) are guided." },
  { id: "on", label: "On", hint: "Every eligible member. The guards below still apply." },
];

@customElement("community-guide-panel")
export class CommunityGuidePanel extends LitElement {
  @property({ attribute: false }) client: GatewayCallable | null = null;

  @state() private guide: GuideSettings | null = null;
  @state() private labels: Record<GuideTrigger, string> | null = null;
  @state() private resolved: { threadChannelId: string | null; summaryChannelId: string | null; staffRoleIds: string[]; engine: string } | null = null;
  @state() private sessions: GuideSession[] = [];
  @state() private warnings: string[] = [];
  @state() private notice: string | null = null;
  @state() private busy = false;
  @state() private error: string | null = null;
  @state() private offerNames: Record<string, string> = {};

  private offerLabel(id: string): string {
    return this.offerNames[id] ?? id;
  }

  private api: CommunityApi | null = null;

  protected createRenderRoot() {
    ensureCommunityStyles();
    return this;
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("client") && this.client) {
      this.api = new CommunityApi(this.client);
      void this.load();
    }
  }

  async load(): Promise<void> {
    if (!this.api) return;
    try {
      const [cfg, list] = await Promise.all([this.api.guideConfig(), this.api.guideSessions(false)]);
      this.guide = cfg.guide;
      this.labels = cfg.triggers;
      this.resolved = cfg.resolved;
      this.sessions = list.sessions;
      this.error = null;
      const c = await this.api.customization().catch(() => null);
      if (c) this.offerNames = Object.fromEntries(c.customization.offers.map((o) => [o.id, o.label]));
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  private patch(p: Partial<GuideSettings>) {
    if (this.guide) this.guide = { ...this.guide, ...p };
  }

  private async save() {
    if (!this.api || !this.guide) return;
    this.busy = true;
    try {
      const r = await this.api.saveGuideConfig(this.guide);
      this.guide = r.guide;
      this.warnings = r.warnings;
      this.notice = "Saved — applies to the next message (no restart).";
      await this.load();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }

  private async close(id: string) {
    if (!this.api) return;
    this.busy = true;
    try {
      await this.api.closeGuide(id);
      this.notice = "Closed — summary posted to staff.";
      await this.load();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }

  private num(label: string, key: keyof GuideSettings, min: number, max: number, hint: string) {
    const g = this.guide!;
    return html`<label class="cmx-gd-field"><span class="cmx-label">${label}</span>
      <input class="cmx-input" type="number" min=${min} max=${max} data-testid="guide-${String(key)}" .value=${String(g[key] as number)}
        @input=${(e: Event) => this.patch({ [key]: Number((e.target as HTMLInputElement).value) } as Partial<GuideSettings>)} />
      <small class="cmx-note">${hint}</small></label>`;
  }

  private ids(label: string, key: "testUserIds" | "allowChannelIds" | "denyChannelIds" | "allowRoleIds" | "denyRoleIds" | "staffRoleIds", hint: string) {
    const g = this.guide!;
    return html`<label class="cmx-gd-field wide"><span class="cmx-label">${label}</span>
      <input class="cmx-input cmx-mono" placeholder="Discord ids, comma separated" data-testid="guide-${key}" .value=${g[key].join(", ")}
        @change=${(e: Event) => this.patch({ [key]: parseIdList((e.target as HTMLInputElement).value) } as Partial<GuideSettings>)} />
      <small class="cmx-note">${hint}</small></label>`;
  }

  render() {
    if (this.error && !this.guide) return html`<div class="cmx-banner fail">${icon("alert")}<span>${this.error}</span></div>`;
    const g = this.guide;
    if (!g) return html`<section class="cmx-panel"><div class="cmx-empty">Loading…</div></section>`;
    const r = this.resolved;
    const open = this.sessions.filter((x) => x.state !== "closed");
    return html`
      <div class="cmx-col" data-testid="guide-panel">
        <section class="cmx-panel">
          <div class="cmx-panel-h"><h2>${icon("messageSquare")} 1:1 guide threads</h2>
            <span class="cmx-pill" data-testid="guide-engine">${g.mode === "off" ? "Off" : g.mode === "test" ? "Staff test" : "On"} · engine ${r?.engine ?? "—"}</span></div>
          <div class="cmx-panel-b">
            <p class="cmx-note">Under the criteria below, the guide opens a <b>private thread</b> for one member (invite-only: the member + the bot; staff with
              <i>Manage Threads</i> on the channel can see it). It qualifies them, routes them to the right offer with direct links
              (your next steps from the Customize tab; gated ones only for members who pass their checks), unlocks the interest roles they're entitled to,
              and hands off to staff on request or when stuck. Idle threads are archived and a summary goes to staff.</p>
            <div class="cmx-modes cmx-gd-modes">
              ${MODES.map((m) => html`<button class="cmx-preset ${g.mode === m.id ? "sel" : ""}" data-testid="guide-mode-${m.id}" aria-pressed=${g.mode === m.id ? "true" : "false"}
                @click=${() => this.patch({ mode: m.id })}><b>${m.label}</b><span>${m.hint}</span></button>`)}
            </div>
            <div class="cmx-gd-grid">
              <label class="cmx-gd-field"><span class="cmx-label">Test role id</span>
                <input class="cmx-input cmx-mono" data-testid="guide-testRoleId" placeholder="e.g. a 'Guide tester' role" .value=${g.testRoleId ?? ""}
                  @change=${(e: Event) => this.patch({ testRoleId: parseIdList((e.target as HTMLInputElement).value)[0] ?? null })} />
                <small class="cmx-note">Staff test mode guides only this role.</small></label>
              ${this.ids("Test member ids", "testUserIds", "Extra members guided in staff test mode.")}
            </div>
            <h3 class="cmx-gd-h">Criteria</h3>
            <div class="cmx-gd-triggers">
              ${GUIDE_TRIGGERS.map((t) => html`<label class="cmx-check"><input type="checkbox" data-testid="guide-trigger-${t}" .checked=${g.triggers[t]}
                @change=${(e: Event) => this.patch({ triggers: { ...g.triggers, [t]: (e.target as HTMLInputElement).checked } })} />
                <span>${this.labels?.[t] ?? t}</span></label>`)}
            </div>
            <h3 class="cmx-gd-h">Guards</h3>
            <div class="cmx-gd-grid">
              ${this.num("Cooldown (hours)", "cooldownHours", 1, 2160, "No new thread for the same member within this time.")}
              ${this.num("Max threads per day", "maxThreadsPerDay", 1, 500, "Server-wide, rolling 24 h.")}
              ${this.num("Max threads per member", "maxThreadsPerMember", 1, 50, "Lifetime — it never repeats endlessly.")}
              ${this.num("AI replies per thread", "maxAiTurns", 0, 50, "Then it hands off to staff.")}
              ${this.num("Close after idle (hours)", "idleCloseHours", 1, 720, "Archive + summary to staff.")}
              ${this.num("Stuck window (minutes)", "stuckWindowMinutes", 2, 1440, "Asked twice in this window, no reply → stuck.")}
              ${this.num("Min intake score", "minIntakeScore", 0, 100, "Finished onboarding: only at or above this score.")}
              <label class="cmx-gd-field"><span class="cmx-label">AI replies</span>
                <label class="cmx-check"><input type="checkbox" data-testid="guide-aiReplies" .checked=${g.aiReplies} @change=${(e: Event) => this.patch({ aiReplies: (e.target as HTMLInputElement).checked })} />
                  <span>Answer free text with your default model</span></label>
                <small class="cmx-note">Off = buttons + fixed replies only.</small></label>
            </div>
            <div class="cmx-gd-grid">
              ${this.ids("Only these channels trigger", "allowChannelIds", "Empty = every channel except staff, mod log, support, onboarding desk and trading.")}
              ${this.ids("Never these channels", "denyChannelIds", "Messages here never open a guide.")}
              ${this.ids("Only members with these roles", "allowRoleIds", "Empty = everyone.")}
              ${this.ids("Never members with these roles", "denyRoleIds", "E.g. muted / probation roles.")}
              ${this.ids("Staff roles", "staffRoleIds", "Never guided; pinged on hand-off. The mapped Staff / Onboarder / Moderator roles are always included.")}
              <label class="cmx-gd-field wide"><span class="cmx-label">Summary channel id</span>
                <input class="cmx-input cmx-mono" data-testid="guide-summaryChannelId" placeholder="default: Staff, then Mod log" .value=${g.summaryChannelId ?? ""}
                  @change=${(e: Event) => this.patch({ summaryChannelId: parseIdList((e.target as HTMLInputElement).value)[0] ?? null })} /></label>
            </div>
            <p class="cmx-note">Threads open under: <b class="cmx-mono">${r?.threadChannelId ? `#${r.threadChannelId}` : "— map a Guide channel in Setup → Mapping"}</b> ·
              summaries to <b class="cmx-mono">${r?.summaryChannelId ?? "—"}</b> · staff roles <b class="cmx-mono">${r?.staffRoleIds.length ? r.staffRoleIds.join(", ") : "—"}</b></p>
            ${this.warnings.length ? html`<div class="cmx-banner warn" data-testid="guide-warnings">${icon("alert")}<span>${this.warnings.join(" ")}</span></div>` : nothing}
            ${this.notice ? html`<p class="cmx-note" role="status">${this.notice}</p>` : nothing}
            <div><button class="cmx-btn primary" data-testid="guide-save" ?disabled=${this.busy} @click=${() => this.save()}>${icon("save")} Save guide settings</button></div>
          </div>
        </section>

        <section class="cmx-panel" data-testid="guide-sessions">
          <div class="cmx-panel-h"><h2>${icon("users")} Guide threads</h2><span class="cmx-pill">${open.length} open</span></div>
          ${this.sessions.length
            ? html`<table class="cmx-table collapse"><thead><tr><th>Updated</th><th>Member</th><th>Why</th><th>Route</th><th>State</th><th>Msgs</th><th></th></tr></thead>
                <tbody>${this.sessions.map((x) => html`<tr>
                  <td>${relTime(x.updatedAt, Date.now())}</td>
                  <td>@${x.username}</td>
                  <td>${this.labels?.[x.trigger] ?? x.trigger}${x.triggerDetail ? html`<div class="cmx-note">${x.triggerDetail}</div>` : nothing}</td>
                  <td>${x.primaryOffer ? html`<span class="cmx-offer">${this.offerLabel(x.primaryOffer)}</span>` : "—"}</td>
                  <td>${x.state}${x.handoffReason ? html`<div class="cmx-note">${x.handoffReason}</div>` : nothing}</td>
                  <td>${x.memberMessages} / ${x.aiTurns}${x.humanJoined ? " · staff" : ""}</td>
                  <td>${x.state !== "closed" ? html`<button class="cmx-btn sm" ?disabled=${this.busy} @click=${() => this.close(x.id)}>Close</button>` : nothing}</td>
                </tr>`)}</tbody></table>`
            : html`<div class="cmx-empty">No guide threads yet.${g.mode === "off" ? " Turn on Staff test mode to try it with your test role." : ""}</div>`}
        </section>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "community-guide-panel": CommunityGuidePanel;
  }
}
