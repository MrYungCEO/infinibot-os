/**
 * <ib-group-chat-dialog> — create a group chat or edit its members / mode,
 * plus the group's model + thinking level (the 1:1 <webchat-model-picker>).
 * Purely presentational: emits `submit` / `cancel`; the host does the RPC.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { GatewayBrowserClient } from "../../gateway";
import type { GatewayAgentRow } from "../../types";
import type { RepoInfo } from "../../../../../src/shared/group-chat/context.js";
import type { GroupChatBinding } from "../../../../../src/shared/group-chat/types.js";
import "./group-context-ui";
import "../../components/webchat-model-picker";
import type { GroupRunSettings } from "../../../../../src/shared/group-chat/settings.js";
import { icons } from "../../icons";
import { MODE_LABELS, type GroupDescription } from "./logic";
import {
  CLI_MEMBERS,
  groupPresets,
  isCliMemberId,
  memberIdentityCss,
  memberName,
  memberSubtitle,
  renderMemberAvatar,
} from "./member-identity";
import { memberNamesTitle } from "../../../../../src/shared/session-title.js";
import { SecureModeController } from "../../secure-mode/store";
import "../../secure-mode/secure-toggle";

export type GroupDialogValue = {
  title: string;
  members: string[];
  mode: GroupDescription["mode"];
  moderatorId: string;
  /** Shared repo / project / purpose. `null` = cleared in the edit dialog. */
  binding: GroupChatBinding | null;
  /** Group-wide model / thinking (empty = each agent's own defaults). */
  settings?: GroupRunSettings;
  /** Create as a Secure Mode group (local models, no network tools, RAM transcripts). */
  secure?: boolean;
};

@customElement("ib-group-chat-dialog")
export class GroupChatDialog extends LitElement {
  @property({ attribute: false }) agents: GatewayAgentRow[] = [];
  @property({ type: Boolean }) connected = false;
  @property({ attribute: false }) initial: Partial<GroupDialogValue> | null = null;
  @property() heading = "New group chat";
  @property() submitLabel = "Create group";
  @property({ type: Boolean }) busy = false;
  @property() error: string | null = null;
  /** For the project picker in the shared-workspace fields and the model picker's catalog (models.list). */
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  /** Live git state of the bound repo (edit dialog). */
  @property({ attribute: false }) repo: RepoInfo | null = null;
  /** Offer the "Secure group" switch (create dialog only; a group's lane is fixed). */
  @property({ type: Boolean }) secureOption = true;
  /** The gateway's own agent (shown with the InfiniBot mark, offered in presets). */
  @property() defaultAgentId = "main";

  @state() private groupName = "";
  @state() private members: string[] = [];
  @state() private mode: GroupDescription["mode"] = "everyone";
  @state() private moderatorId = "";
  @state() private filter = "";
  @state() private binding: GroupChatBinding = {};
  @state() private settings: GroupRunSettings = {};
  @state() private secure = false;
  @state() private optionsOpen = false;
  private secureMode = new SecureModeController(this);

  connectedCallback(): void {
    super.connectedCallback();
    const i = this.initial ?? {};
    this.groupName = i.title ?? "";
    this.members = [...(i.members ?? [])];
    this.mode = i.mode ?? "everyone";
    this.moderatorId = i.moderatorId ?? "";
    this.binding = { ...(i.binding ?? {}) };
    this.settings = { ...(i.settings ?? {}) };
    this.secure = i.secure === true;
    // Editing an existing group: its options are what the user came for.
    this.optionsOpen = (i.members?.length ?? 0) > 0;
    window.addEventListener("keydown", this.onKey);
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>(".gd-title")?.focus());
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKey);
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") this.cancel();
  };

  private cancel() {
    this.dispatchEvent(new CustomEvent("cancel", { bubbles: true, composed: true }));
  }

  private toggle(id: string) {
    this.members = this.members.includes(id) ? this.members.filter((m) => m !== id) : [...this.members, id];
  }

  private submit(e?: Event) {
    e?.preventDefault();
    if (this.members.length === 0 || this.busy) return;
    const moderatorId = this.members.includes(this.moderatorId) ? this.moderatorId : this.members[0];
    this.dispatchEvent(
      new CustomEvent<GroupDialogValue>("submit", {
        detail: {
          title: this.groupName.trim(),
          members: this.members,
          mode: this.mode,
          moderatorId,
          binding: Object.keys(this.binding).length ? this.binding : null,
          ...(this.settings.model || this.settings.thinkingLevel ? { settings: { ...this.settings } } : {}),
          ...(this.secureOption && this.secure && this.secureMode.active ? { secure: true } : {}),
        },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private name(a: GatewayAgentRow) {
    return memberName(a.id, this.agents);
  }

  private applyPreset(members: string[]) {
    this.members = [...members];
  }

  private presetOn(members: string[]) {
    return members.length === this.members.length && members.every((m, i) => this.members[i] === m);
  }

  private avatar(id: string, cls = "gd-av", logoSize = 18) {
    return renderMemberAvatar({ id, name: memberName(id, this.agents), cls, agents: this.agents, defaultAgentId: this.defaultAgentId, logoSize });
  }

  private renderMemberCard(id: string) {
    const on = this.members.includes(id);
    const name = memberName(id, this.agents);
    return html`<button
      type="button"
      role="option"
      aria-selected=${on ? "true" : "false"}
      data-member=${id}
      class="gd-agent ${on ? "gd-agent--on" : ""} ${isCliMemberId(id) ? "gd-agent--cli" : ""}"
      @click=${() => this.toggle(id)}
    >
      ${this.avatar(id)}
      <span class="gd-agent-txt"><span class="gd-agent-name">${name}</span><span class="gd-agent-id">${memberSubtitle(id, this.defaultAgentId)}</span></span>
      <span class="gd-check">${on ? icons.check : nothing}</span>
    </button>`;
  }

  render() {
    const f = this.filter.trim().toLowerCase();
    const match = (id: string) => !f || id.includes(f) || memberName(id, this.agents).toLowerCase().includes(f);
    // Coding-CLI members need a gateway with this build (probe: a method it added).
    const cliOk = this.client?.supports?.("cli.resume.rename") ?? true;
    const cliIds = cliOk ? CLI_MEMBERS.map((m) => m.id).filter(match) : [];
    const agentIds = [...this.agents]
      .sort((a, b) => (a.id === this.defaultAgentId ? -1 : b.id === this.defaultAgentId ? 1 : 0))
      .map((a) => a.id)
      .filter(match);
    const knownDefault = this.agents.some((a) => a.id === this.defaultAgentId);
    const presets = cliOk ? groupPresets(knownDefault ? this.defaultAgentId : null) : [];
    const chosen = this.members.map((id) => this.agents.find((a) => a.id === id) ?? ({ id } as GatewayAgentRow));
    const autoName = memberNamesTitle(this.members.map((id) => memberName(id, this.agents)));
    return html`
      <div class="gd-backdrop" @click=${() => this.cancel()}></div>
      <form class="gd" role="dialog" aria-modal="true" aria-label=${this.heading} @submit=${(e: Event) => this.submit(e)}>
        <header class="gd-head">
          <span class="gd-head-ico">${icons.users}</span>
          <h2>${this.heading}</h2>
          <button type="button" class="gd-x" aria-label="Close" @click=${() => this.cancel()}>${icons.x}</button>
        </header>
        <label class="gd-field">
          <span>Name</span>
          <input
            class="gd-title"
            placeholder=${autoName ? `${autoName} (auto)` : "Optional — named after the members"}
            maxlength="120"
            .value=${this.groupName}
            @input=${(e: Event) => (this.groupName = (e.target as HTMLInputElement).value)}
          />
        </label>
        ${(this.optionsOpen && this.members.length) || !presets.length ? nothing : html`<div class="gd-presets" role="group" aria-label="Quick picks">
          ${presets.map(
            (p) => html`<button type="button" class="gd-preset ${this.presetOn(p.members) ? "gd-preset--on" : ""}" data-preset=${p.id} @click=${() => this.applyPreset(p.members)}>
              <span class="gd-preset-stack">${p.members.slice(0, 5).map((id) => this.avatar(id, "gd-av gd-av--xs", 14))}</span>
              <span>${p.label}</span>
            </button>`,
          )}
        </div>`}
        <div class="gd-field">
          <span>Members <em>${this.members.length} selected · order sets who speaks first</em></span>
          ${chosen.length
            ? html`<div class="gd-chosen">
                ${chosen.map(
                  (a, i) => html`<span class="gd-pill">
                    ${this.avatar(a.id, "gd-av gd-av--xs", 14)}<b>${i + 1}</b>${this.name(a)}
                    <button type="button" aria-label=${`Remove ${this.name(a)}`} @click=${() => this.toggle(a.id)}>${icons.x}</button>
                  </span>`,
                )}
              </div>`
            : nothing}
          ${this.agents.length > 6
            ? html`<input class="gd-filter" placeholder="Search agents and CLIs" .value=${this.filter} @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)} />`
            : nothing}
          <div class="gd-scroll">
            ${cliIds.length
              ? html`<div class="gd-sec">Coding CLIs</div>
                  <div class="gd-agents" role="listbox" aria-multiselectable="true" aria-label="Coding CLIs">${cliIds.map((id) => this.renderMemberCard(id))}</div>`
              : nothing}
            ${cliOk
              ? nothing
              : html`<div class="gd-note" data-cli-pending>Coding CLIs (Claude Code, Codex, Gemini, Grok, OpenCode) can join group chats after the gateway restarts onto this update.</div>`}
            ${agentIds.length
              ? html`<div class="gd-sec">InfiniBot agents</div>
                  <div class="gd-agents" role="listbox" aria-multiselectable="true" aria-label="InfiniBot agents">${agentIds.map((id) => this.renderMemberCard(id))}</div>`
              : nothing}
            ${cliIds.length + agentIds.length === 0 ? html`<div class="gd-none">No agents found</div>` : nothing}
          </div>
        </div>
        <button type="button" class="gd-more" aria-expanded=${this.optionsOpen ? "true" : "false"} @click=${() => (this.optionsOpen = !this.optionsOpen)}>
          <span class="gd-more-chev ${this.optionsOpen ? "gd-more-chev--open" : ""}">${icons.chevronDown}</span>
          Options <em>who replies, shared folder, model${this.secureOption ? ", secure" : ""}</em>
        </button>
        ${this.optionsOpen ? this.renderMoreOptions(chosen) : nothing}
        ${this.error ? html`<div class="gd-error" role="alert">${this.error}</div>` : nothing}
        <footer class="gd-foot">
          <button type="button" class="gd-btn" @click=${() => this.cancel()}>Cancel</button>
          <button type="submit" class="gd-btn gd-btn--primary" ?disabled=${this.members.length === 0 || this.busy}>
            ${this.busy ? "Saving…" : this.submitLabel}
          </button>
        </footer>
      </form>
    `;
  }

  private renderMoreOptions(chosen: GatewayAgentRow[]) {
    return html`
        <div class="gd-field">
          <span>Who replies</span>
          <div class="gd-modes" role="radiogroup">
            ${(Object.keys(MODE_LABELS) as GroupDescription["mode"][]).map(
              (m) => html`<label class="gd-mode ${this.mode === m ? "gd-mode--on" : ""}">
                <input type="radio" name="mode" .checked=${this.mode === m} @change=${() => (this.mode = m)} />
                <span class="gd-mode-label">${MODE_LABELS[m].label}</span>
                <span class="gd-mode-hint">${MODE_LABELS[m].hint}</span>
              </label>`,
            )}
          </div>
          <span class="gd-tip">Tip: @mention an agent in any message to have just them answer.</span>
        </div>
        ${this.mode === "moderator" && this.members.length
          ? html`<label class="gd-field">
              <span>Moderator (lead)</span>
              <select @change=${(e: Event) => (this.moderatorId = (e.target as HTMLSelectElement).value)}>
                ${chosen.map((a) => html`<option value=${a.id} ?selected=${(this.moderatorId || this.members[0]) === a.id}>${this.name(a)}</option>`)}
              </select>
            </label>`
          : nothing}
        <ib-group-binding-fields
          .client=${this.client}
          .value=${this.binding}
          .repo=${this.repo}
          @binding-change=${(e: CustomEvent<GroupChatBinding>) => (this.binding = e.detail)}
        ></ib-group-binding-fields>
        ${this.client
          ? html`<div class="gd-field gd-field--model">
              <!-- Sheet mode: the dialog scrolls (overflow:auto) and would clip a dropdown. -->
              <span>Model &amp; thinking <em>for every member — override one later from the sliders button</em></span>
              <webchat-model-picker
                compact
                mobile
                .client=${this.client}
                .connected=${this.connected}
                .value=${this.settings.model ?? null}
                .defaultModel=${null}
                .defaultLabel=${"Agent defaults"}
                .overridden=${Boolean(this.settings.model)}
                .thinkingLevel=${this.settings.thinkingLevel ?? null}
                @model-select=${(e: CustomEvent<{ model: string | null }>) => {
                  const { model: _m, ...rest } = this.settings;
                  this.settings = e.detail.model ? { ...rest, model: e.detail.model } : rest;
                }}
                @thinking-select=${(e: CustomEvent<{ level: string | null }>) => {
                  const { thinkingLevel: _t, ...rest } = this.settings;
                  this.settings = e.detail.level ? { ...rest, thinkingLevel: e.detail.level } : rest;
                }}
              ></webchat-model-picker>
            </div>`
          : nothing}
        ${this.secureOption && this.secureMode.state.supported !== false
          ? html`<div class="gd-field gd-secure ${this.secure && this.secureMode.active ? "gd-secure--on" : ""}">
              <span>Secure group <em>${this.secureMode.active
                ? "local models only · encrypted · network tools off"
                : "turn on Secure Mode first (top bar badge or any Secure Mode switch)"}</em></span>
              <ib-secure-toggle
                compact
                mode="custom"
                label="Secure group"
                data-secure-surface="group-create"
                .on=${this.secure && this.secureMode.active}
                .disabled=${!this.secureMode.active}
                .note=${this.secureMode.active ? null : "Secure Mode is off"}
                @secure-toggle=${(e: CustomEvent<{ on: boolean }>) => (this.secure = e.detail.on)}
              ></ib-secure-toggle>
            </div>`
          : nothing}
    `;
  }

  static styles = [memberIdentityCss, css`
    :host { position: fixed; inset: 0; z-index: 10000; display: grid; place-items: center; padding: 16px; box-sizing: border-box; color: var(--text); font-family: var(--glass-font, var(--font-body, inherit)); }
    .gd-backdrop { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.55); backdrop-filter: blur(3px); }
    .gd { position: relative; width: min(560px, 100%); max-height: 100%; overflow: auto; overscroll-behavior: contain; box-sizing: border-box; display: flex; flex-direction: column; gap: 14px; padding: 18px; border-radius: var(--g-radius, 14px); background: var(--glass-solid, var(--bg-elevated, #16181d)); border: 1px solid var(--g-border, var(--border)); box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45); }
    .gd-head { display: flex; align-items: center; gap: 10px; }
    .gd-head h2 { margin: 0; font-size: 18px; flex: 1; }
    .gd-head-ico svg { width: 20px; height: 20px; color: var(--g-primary, var(--accent)); }
    .gd-x { width: 36px; height: 36px; display: grid; place-items: center; border-radius: 8px; border: none; background: transparent; color: var(--muted); cursor: pointer; }
    .gd-x svg { width: 18px; height: 18px; }
    .gd-field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
    .gd-secure { padding: 10px 12px; border-radius: 12px; border: 1px dashed var(--g-border, var(--border)); }
    .gd-secure ib-secure-toggle { align-self: flex-start; }
    .gd-secure--on { border-style: solid; border-color: var(--ib-secure-ring, rgba(52, 211, 153, 0.5)); background: var(--ib-secure-soft, rgba(52, 211, 153, 0.13)); }
    .gd-field em { font-style: normal; opacity: 0.8; margin-left: 6px; }
    .gd-field input, .gd-field select { font: inherit; font-size: 15px; color: var(--text); background: var(--g-surface, var(--card)); border: 1px solid var(--g-border, var(--border)); border-radius: 10px; padding: 9px 12px; min-height: 42px; box-sizing: border-box; }
    .gd-chosen { display: flex; flex-wrap: wrap; gap: 6px; }
    .gd-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 4px 3px 10px; border-radius: 999px; background: color-mix(in srgb, var(--g-primary, var(--accent)) 16%, transparent); color: var(--text); font-size: 13px; }
    .gd-pill b { font-size: 11px; opacity: 0.7; }
    .gd-pill button { width: 24px; height: 24px; display: grid; place-items: center; border: none; border-radius: 50%; background: transparent; color: inherit; cursor: pointer; }
    .gd-pill svg { width: 13px; height: 13px; }
    .gd-agents { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 6px; max-height: 260px; overflow: auto; }
    .gd-agent { min-width: 0; box-sizing: border-box; display: flex; align-items: center; gap: 10px; min-height: 48px; padding: 6px 10px; border-radius: 10px; border: 1px solid var(--g-border, var(--border)); background: var(--g-surface, var(--card)); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
    .gd-agent--on { border-color: var(--g-primary, var(--accent)); background: color-mix(in srgb, var(--g-primary, var(--accent)) 10%, var(--g-surface, var(--card))); }
    .gd-av { width: 32px; height: 32px; flex: none; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700; box-sizing: border-box; color: #d4af37; background: radial-gradient(circle at 30% 25%, rgba(212, 175, 55, 0.16), transparent 62%), #0b0b0e; box-shadow: inset 0 0 0 1px rgba(212, 175, 55, 0.55); object-fit: cover; }
    .gd-agent-txt { display: flex; flex-direction: column; min-width: 0; flex: 1; }
    .gd-agent-name { font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .gd-agent-id { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .gd-check { width: 18px; height: 18px; color: var(--g-primary, var(--accent)); }
    .gd-check svg { width: 18px; height: 18px; }
    .gd-none { padding: 12px; color: var(--muted); }
    .gd-modes { display: grid; gap: 6px; }
    .gd-mode { display: grid; grid-template-columns: auto 1fr; column-gap: 10px; align-items: center; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--g-border, var(--border)); cursor: pointer; }
    .gd-mode--on { border-color: var(--g-primary, var(--accent)); }
    .gd-mode input { grid-row: span 2; accent-color: var(--g-primary, var(--accent)); width: 16px; height: 16px; }
    .gd-mode-label { color: var(--text); font-size: 14px; font-weight: 600; }
    .gd-mode-hint { font-size: 12px; }
    .gd-tip { font-size: 12px; }
    .gd-field--model { position: relative; }
    .gd-field--model webchat-model-picker { align-self: flex-start; }
    .gd-error { color: var(--danger, #e5484d); font-size: 13px; }
    .gd-foot { display: flex; justify-content: flex-end; gap: 8px; position: sticky; bottom: -18px; margin: 0 -18px -18px; padding: 12px 18px 18px; background: var(--glass-solid, var(--bg-elevated, #16181d)); border-top: 1px solid color-mix(in srgb, var(--g-border, var(--border)) 60%, transparent); z-index: 1; }
    .gd-btn { min-height: 42px; padding: 0 18px; border-radius: 10px; border: 1px solid var(--g-border, var(--border)); background: transparent; color: var(--text); font: inherit; font-size: 14px; cursor: pointer; }
    .gd-btn--primary { background: var(--g-primary, var(--accent)); border-color: var(--g-primary, var(--accent)); color: var(--accent-foreground, #111); font-weight: 600; }
    .gd-btn[disabled] { opacity: 0.5; cursor: not-allowed; }
    .gd-filter { margin-bottom: 4px; }
    .gd-presets { display: flex; flex-wrap: wrap; gap: 6px; }
    .gd-preset { display: inline-flex; align-items: center; gap: 8px; min-height: 36px; padding: 4px 12px 4px 6px; border-radius: 999px; border: 1px solid var(--g-border, var(--border)); background: var(--g-surface, var(--card)); color: var(--text); font: inherit; font-size: 13px; font-weight: 550; cursor: pointer; }
    .gd-preset:hover { border-color: color-mix(in srgb, var(--g-primary, var(--accent)) 60%, var(--g-border, var(--border))); }
    .gd-preset--on { border-color: var(--g-primary, var(--accent)); background: color-mix(in srgb, var(--g-primary, var(--accent)) 14%, var(--g-surface, var(--card))); }
    .gd-preset-stack { display: inline-flex; }
    .gd-preset-stack > * { margin-left: -6px; }
    .gd-preset-stack > *:first-child { margin-left: 0; }
    .gd-av--xs { width: 22px; height: 22px; font-size: 9px; border: 1.5px solid var(--glass-solid, var(--bg-elevated, #16181d)); }
    .gd-pill .gd-av--xs { margin-left: -6px; border: 0; }
    .gd-scroll { display: flex; flex-direction: column; gap: 6px; max-height: 300px; overflow: auto; overscroll-behavior: contain; padding-right: 2px; }
    .gd-scroll .gd-agents { max-height: none; overflow: visible; }
    .gd-note { font-size: 12px; color: var(--muted); padding: 8px 10px; border-radius: 10px; border: 1px dashed var(--g-border, var(--border)); }
    .gd-sec { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); margin-top: 2px; }
    .gd-more { display: flex; align-items: center; gap: 8px; padding: 6px 0; border: 0; background: none; color: var(--text); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; text-align: left; }
    .gd-more em { font-style: normal; font-weight: 400; color: var(--muted); }
    .gd-more-chev { display: inline-grid; width: 16px; height: 16px; transition: transform 0.15s; transform: rotate(-90deg); }
    .gd-more-chev--open { transform: none; }
    .gd-more-chev svg { width: 16px; height: 16px; }
    /* Phones: the app's top bar stacks above page content, keep the sheet clear of it. */
    @media (max-width: 800px) {
      :host { padding: 68px 10px 10px; place-items: start center; }
      .gd { padding: 14px; }
      .gd-agents { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .gd-scroll { max-height: 34vh; }
      .gd-presets { flex-wrap: nowrap; overflow-x: auto; margin: 0 -14px; padding: 0 14px 2px; scrollbar-width: none; }
      .gd-presets::-webkit-scrollbar { display: none; }
      .gd-preset { flex: none; }
      .gd-agent { gap: 8px; padding: 6px 8px; }
      .gd-foot { bottom: -14px; margin: 0 -14px -14px; padding: 10px 14px 14px; }
    }
  `];
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-group-chat-dialog": GroupChatDialog;
  }
}
