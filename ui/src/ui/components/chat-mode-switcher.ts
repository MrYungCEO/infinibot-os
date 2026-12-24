/**
 * <chat-mode-switcher> — the chat composer's Agent | CLI switch.
 *
 * Desktop: a segmented pill next to Send. "Agent" talks to the InfiniBot
 * gateway agent; "CLI" talks to a coding CLI (Claude Code / Codex / OpenCode /
 * Gemini CLI). The caret on the active segment opens a panel with the agent
 * list, the CLIs (brand mark + status dot: ready / needs sign-in / not
 * installed), and in CLI mode the working folder and model.
 *
 * Narrow (`compact`): one icon button showing the current target; the same
 * panel opens as a bottom sheet.
 *
 * `openPalette()` (Ctrl/Cmd+K in the chat) opens the panel focused on the
 * first entry so the arrows + Enter, or a digit, switch target.
 *
 * Emits:
 *   route-change  { route: ChatRoute }
 *   agent-change  { agentId: string }
 *   cli-sessions-query  { query: CliSessionsQuery, more?: boolean }  (host loads cli.resume.list)
 *   mcp-reset     (host restarts this chat's InfiniBot tools: chat.cli.mcpReset)
 *   cli-session-pick    { session: CliSessionRow }  (host binds the chat to it)
 *
 * The "CLI sessions" section lists every session each CLI's own /resume
 * would offer (all CLIs, grouped), with search, a project filter, an
 * open-now badge and relative times. Picking one continues it here.
 */

import { cachedCliModels, cliModelEntry } from "../chat/cli-models";
import { LitElement, adoptStyles, css, html, nothing, render as litRender, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import {
  CLI_LABELS,
  CLI_MODEL_CHOICES,
  folderName,
  type ChatRoute,
  type CliBackendId,
  type CliBackendInfo,
} from "../chat/chat-route";
import { CLI_MCP_LABEL, type CliMcpStatus } from "../chat/cli-mcp";
import { cliLogo } from "../chat/cli-logos";
import {
  EMPTY_SESSIONS_LIST,
  EMPTY_SESSIONS_QUERY,
  filterSessions,
  groupSessionsByBackend,
  openBadge,
  sessionSubtitle,
  type CliLink,
  type CliSessionRow,
  type CliSessionsList,
  type CliSessionsQuery,
} from "../chat/cli-sessions";
import { icons } from "../icons";

export type SwitcherAgent = { id: string; name: string };
export type SwitcherFolder = { path: string; label?: string; kind: "repo" | "recent" | "home" };

const STATUS_TEXT: Record<CliBackendInfo["status"], string> = {
  ready: "Ready",
  login: "Needs sign-in",
  unavailable: "Not installed",
};

@customElement("chat-mode-switcher")
export class ChatModeSwitcher extends LitElement {
  @property({ attribute: false }) route: ChatRoute = { mode: "agent" };
  @property({ attribute: false }) agents: SwitcherAgent[] = [];
  @property({ type: String }) agentId = "main";
  @property({ attribute: false }) backends: CliBackendInfo[] = [];
  @property({ attribute: false }) folders: SwitcherFolder[] = [];
  @property({ type: Boolean, reflect: true }) compact = false;
  @property({ type: Boolean }) disabled = false;
  /** Agent picking is locked (e.g. an existing agent thread). */
  @property({ type: Boolean }) agentLocked = false;
  /** CLI sessions from the gateway (cli.resume.list); null = gateway has no index. */
  @property({ attribute: false }) sessions: CliSessionsList | null = null;
  @property({ type: Boolean }) sessionsLoading = false;
  /** The CLI session this chat is bound to (highlighted in the list). */
  @property({ attribute: false }) boundSession: CliLink | null = null;
  /** Health of this chat's InfiniBot tools (CLI mode); null = the gateway doesn't report it. */
  @property({ attribute: false }) mcp: CliMcpStatus | null = null;
  /** A reset is running. */
  @property({ type: Boolean }) mcpBusy = false;
  /** Only the InfiniBot-tools dot and its panel (Simple view, which has no switcher). */
  @property({ type: Boolean }) mcpOnly = false;

  @state() private sq: CliSessionsQuery = EMPTY_SESSIONS_QUERY;
  @state() private sessionsOpen = true;
  private sqTimer: ReturnType<typeof setTimeout> | null = null;

  @state() private open = false;
  @state() private customFolder = "";
  @state() private editingFolder = false;
  @state() private allAgents = false;
  /** Popover opens upward (above the composer) unless there's clearly more room below. */
  @state() private dropDown = false;
  /**
   * The narrow-width bottom sheet renders into a host on <body>: the composer
   * has backdrop-filter, which would trap a position:fixed sheet inside it.
   */
  private sheetHost: HTMLElement | null = null;
  private onDocDown = (e: Event) => {
    if (!this.open) return;
    const path = e.composedPath();
    if (!path.includes(this) && !(this.sheetHost && path.includes(this.sheetHost))) this.close();
  };

  /** Where the panel's options live (the sheet host's shadow root when portaled). */
  private panelRoot(): ParentNode {
    return this.sheetHost?.shadowRoot ?? this.renderRoot;
  }

  private syncSheet() {
    const want = this.compact && this.open;
    if (!want) {
      if (this.sheetHost) {
        litRender(nothing, this.sheetHost.shadowRoot!, { host: this });
        this.sheetHost.remove();
        this.sheetHost = null;
      }
      return;
    }
    if (!this.sheetHost) {
      const host = document.createElement("div");
      host.setAttribute("data-mode-switcher-sheet", "");
      host.style.cssText = "position:fixed;top:0;left:0;width:0;height:0;z-index:1000;";
      const root = host.attachShadow({ mode: "open" });
      adoptStyles(root, [ChatModeSwitcher.styles]);
      document.body.appendChild(host);
      this.sheetHost = host;
    }
    litRender(this.renderPanel(), this.sheetHost.shadowRoot!, { host: this });
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("pointerdown", this.onDocDown, true);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("pointerdown", this.onDocDown, true);
    this.open = false;
    this.syncSheet();
  }

  /** Open the panel with keyboard focus on the first target (Ctrl/Cmd+K). */
  openPalette(): void {
    this.fitPanel();
    this.open = true;
    void this.updateComplete.then(() => {
      const root = this.panelRoot();
      const first =
        root.querySelector<HTMLElement>(".ms-opt--on") ?? root.querySelector<HTMLElement>(".ms-opt:not([disabled])");
      first?.focus();
    });
  }

  /** Desktop popover height: whatever fits between the top bar and the trigger. */
  private fitPanel() {
    if (this.compact) return;
    const r = this.getBoundingClientRect();
    // Anchor to the composer box (not the pill) so the panel never covers the text box.
    const box = (this.closest(".wc-composer") as HTMLElement | null)?.getBoundingClientRect() ?? r;
    const above = box.top - 72;
    const below = window.innerHeight - box.bottom - 16;
    this.dropDown = above < 340 && below > above;
    this.style.setProperty("--ms-gap-up", `${Math.max(0, r.top - box.top) + 12}px`);
    this.style.setProperty("--ms-gap-down", `${Math.max(0, box.bottom - r.bottom) + 8}px`);
    const room = this.dropDown ? below : above;
    this.style.setProperty("--ms-max-h", `${Math.max(220, Math.min(620, room))}px`);
  }



  /** Current agent first, then the rest: 6 chips until "+N more" is tapped. */
  private agentList(): SwitcherAgent[] {
    if (this.agentLocked) return this.agents.filter((a) => a.id === this.agentId);
    const cur = this.agents.filter((a) => a.id === this.agentId);
    return [...cur, ...this.agents.filter((a) => a.id !== this.agentId)];
  }

  private visibleAgents(): SwitcherAgent[] {
    const all = this.agentList();
    return this.allAgents ? all : all.slice(0, 6);
  }

  private hiddenAgentCount(): number {
    return this.agentList().length - this.visibleAgents().length;
  }

  close(): void {
    this.open = false;
    this.editingFolder = false;
  }

  get isOpen(): boolean {
    return this.open;
  }

  protected updated(changed: PropertyValues): void {
    this.syncSheet();
    if (changed.has("open")) {
      this.dispatchEvent(new CustomEvent("switcher-toggle", { detail: { open: this.open }, bubbles: true, composed: true }));
    }
  }

  private emitRoute(route: ChatRoute) {
    this.dispatchEvent(new CustomEvent("route-change", { detail: { route }, bubbles: true, composed: true }));
  }

  private pickAgent(id: string) {
    if (this.route.mode !== "agent") this.emitRoute({ mode: "agent" });
    if (id !== this.agentId) {
      this.dispatchEvent(new CustomEvent("agent-change", { detail: { agentId: id }, bubbles: true, composed: true }));
    }
    this.close();
  }

  private pickBackend(b: CliBackendInfo) {
    if (b.status === "unavailable" || b.needsUpdate) return;
    const prev = this.route.mode === "cli" ? this.route : null;
    this.emitRoute({
      mode: "cli",
      backend: b.id,
      ...(prev?.cwd ? { cwd: prev.cwd } : {}),
      // A model name is backend-specific: keep it only on the same backend.
      ...(prev?.backend === b.id && prev.model ? { model: prev.model } : {}),
    });
    // Stay open on first pick so the folder is visible; close on re-pick.
    if (prev) this.close();
  }

  private setFolder(path: string) {
    if (this.route.mode !== "cli") return;
    const p = path.trim();
    this.emitRoute({ ...this.route, cwd: p || undefined });
    this.editingFolder = false;
    this.customFolder = "";
  }

  private setModel(model: string) {
    if (this.route.mode !== "cli") return;
    const m = model.trim();
    const next: ChatRoute = { mode: "cli", backend: this.route.backend, ...(this.route.cwd ? { cwd: this.route.cwd } : {}) };
    if (m) next.model = m;
    this.emitRoute(next);
  }

  private onSegment(mode: "agent" | "cli") {
    if (this.disabled) return;
    if (mode === "agent") {
      if (this.route.mode === "agent") {
        this.fitPanel();
        this.open = !this.open;
      }
      else this.emitRoute({ mode: "agent" });
      return;
    }
    if (this.route.mode === "cli") {
      this.fitPanel();
      this.open = !this.open;
      return;
    }
    // Switch to the last CLI if the host remembered one, else open the list.
    this.dispatchEvent(new CustomEvent("cli-requested", { bubbles: true, composed: true }));
  }

  private onPanelKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    const target = e.target as HTMLElement;
    if (target.tagName === "INPUT") return;
    const opts = [...this.panelRoot().querySelectorAll<HTMLElement>(".ms-opt:not([disabled])")];
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const i = opts.indexOf(target);
      const next = e.key === "ArrowDown" ? opts[(i + 1) % opts.length] : opts[(i - 1 + opts.length) % opts.length];
      next?.focus();
    } else if (/^[1-9]$/.test(e.key)) {
      const all = [...this.panelRoot().querySelectorAll<HTMLElement>(".ms-opt")];
      const hit = all[Number(e.key) - 1];
      if (hit && !hit.hasAttribute("disabled")) {
        e.preventDefault();
        hit.click();
      }
    }
  }

  // ── CLI sessions ──

  private setSessionsQuery(patch: Partial<CliSessionsQuery>, immediate = false) {
    this.sq = { ...this.sq, ...patch };
    if (this.sqTimer) clearTimeout(this.sqTimer);
    const fire = () => {
      this.sqTimer = null;
      this.dispatchEvent(new CustomEvent("cli-sessions-query", { detail: { query: this.sq }, bubbles: true, composed: true }));
    };
    if (immediate) fire();
    else this.sqTimer = setTimeout(fire, 220);
  }

  private moreSessions() {
    this.dispatchEvent(new CustomEvent("cli-sessions-query", { detail: { query: this.sq, more: true }, bubbles: true, composed: true }));
  }

  @state() private renamingSession: string | null = null;

  private startSessionRename(s: CliSessionRow) {
    this.renamingSession = `${s.backend}:${s.id}`;
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector<HTMLInputElement>("[data-session-rename]");
      el?.focus();
      el?.select();
    });
  }

  /** Emits `cli-session-rename` { session, title } — the host persists it (cli.resume.rename). */
  private commitSessionRename(s: CliSessionRow, value: string) {
    if (this.renamingSession !== `${s.backend}:${s.id}`) return;
    this.renamingSession = null;
    const title = value.trim();
    if (title === s.title) return;
    this.dispatchEvent(new CustomEvent("cli-session-rename", { detail: { session: s, title }, bubbles: true, composed: true }));
  }

  private pickSession(s: CliSessionRow) {
    this.dispatchEvent(new CustomEvent("cli-session-pick", { detail: { session: s }, bubbles: true, composed: true }));
    this.close();
  }

  private renderSessions() {
    const list = this.sessions ?? EMPTY_SESSIONS_LIST;
    // Filter locally too so typing narrows instantly while the gateway answers.
    const rows = filterSessions(list.sessions, this.sq);
    const groups = groupSessionsByBackend(rows);
    const totalAll = list.backends.reduce((n, b) => n + b.total, 0);
    const openAll = list.backends.reduce((n, b) => n + b.open, 0);
    const now = Date.now();
    const bound = this.boundSession;
    const tab = (id: CliBackendId | null, label: unknown, total: number, open: number) => html`<button
      class="ms-stab ${this.sq.backend === id ? "ms-stab--on" : ""}"
      data-sessions-tab=${id ?? "all"}
      title=${`${total} session${total === 1 ? "" : "s"}${open ? ` · ${open} open now` : ""}`}
      @click=${() => this.setSessionsQuery({ backend: id, cwd: "" }, true)}
    >
      ${label}<span class="ms-stab-n">${total}</span>${open ? html`<i class="ms-live-dot" aria-label="${open} open"></i>` : nothing}
    </button>`;
    return html`<div class="ms-sessions" data-cli-sessions>
      <button class="ms-sec-h ms-sec-h--btn" aria-expanded=${this.sessionsOpen ? "true" : "false"} @click=${() => (this.sessionsOpen = !this.sessionsOpen)}>
        CLI sessions
        <span class="ms-sec-note">${totalAll ? `${totalAll} on this machine${openAll ? ` · ${openAll} open` : ""}` : "every CLI's /resume list"}</span>
        <span class="ms-caret ${this.sessionsOpen ? "ms-caret--up" : ""}">${icons.chevronDown}</span>
      </button>
      ${this.sessionsOpen
        ? html`
            <div class="ms-stabs" role="tablist">
              ${tab(null, "All", totalAll, openAll)}
              ${list.backends
                .filter((b) => b.total > 0)
                .map((b) => tab(b.backend, html`<span class="ms-stab-ico">${cliLogo(b.backend, 12)}</span>${CLI_LABELS[b.backend]}`, b.total, b.open))}
            </div>
            <div class="ms-stools">
              <input
                class="ms-input ms-ssearch"
                type="search"
                placeholder="Search sessions, prompts, folders…"
                data-sessions-search
                .value=${this.sq.query}
                @input=${(e: Event) => this.setSessionsQuery({ query: (e.target as HTMLInputElement).value })}
              />
              <select
                class="ms-select ms-sproject"
                data-sessions-project
                title="Project folder"
                .value=${this.sq.cwd}
                @change=${(e: Event) => this.setSessionsQuery({ cwd: (e.target as HTMLSelectElement).value }, true)}
              >
                <option value="" ?selected=${!this.sq.cwd}>All projects</option>
                ${list.projects.map(
                  (p) => html`<option value=${p.cwd} ?selected=${p.cwd === this.sq.cwd}>${folderName(p.cwd)} (${p.count}) — ${p.cwd}</option>`,
                )}
              </select>
              <label class="ms-sopen" title="Only sessions open right now">
                <input
                  type="checkbox"
                  data-sessions-open
                  .checked=${this.sq.openOnly}
                  @change=${(e: Event) => this.setSessionsQuery({ openOnly: (e.target as HTMLInputElement).checked }, true)}
                />Open now
              </label>
            </div>
            <div class="ms-slist" role="listbox" aria-label="CLI sessions">
              ${groups.map(
                (g) => html`<div class="ms-sgroup" data-sessions-group=${g.backend}>
                  ${this.sq.backend ? nothing : html`<div class="ms-sgroup-h">${cliLogo(g.backend, 12)} ${g.label}</div>`}
                  ${g.sessions.map((s) => {
                    const badge = openBadge(s);
                    const on = bound?.backend === s.backend && bound.id === s.id;
                    if (this.renamingSession === `${s.backend}:${s.id}`) {
                      return html`<div class="ms-sess ms-sess--renaming">
                        <span class="ms-opt-ico ms-opt-ico--brand">${cliLogo(s.backend, 14)}</span>
                        <input
                          class="ms-input ms-srename"
                          aria-label="Session name"
                          data-session-rename
                          .value=${s.title}
                          @click=${(e: Event) => e.stopPropagation()}
                          @keydown=${(e: KeyboardEvent) => {
                            e.stopPropagation();
                            if (e.key === "Enter") this.commitSessionRename(s, (e.target as HTMLInputElement).value);
                            if (e.key === "Escape") this.renamingSession = null;
                          }}
                          @blur=${(e: Event) => this.commitSessionRename(s, (e.target as HTMLInputElement).value)}
                        />
                      </div>`;
                    }
                    return html`<button
                      class="ms-sess ${on ? "ms-sess--on" : ""}"
                      role="option"
                      aria-selected=${on ? "true" : "false"}
                      data-session=${`${s.backend}:${s.id}`}
                      title=${`${s.title}
${s.cwd ?? ""}
${s.resumeCommand}`}
                      @click=${() => this.pickSession(s)}
                    >
                      <span class="ms-opt-ico ms-opt-ico--brand">${cliLogo(s.backend, 14)}</span>
                      <span class="ms-opt-main">
                        <span class="ms-sess-title" title="Double-click to rename" @dblclick=${(e: Event) => {
                          e.stopPropagation();
                          e.preventDefault();
                          this.startSessionRename(s);
                        }}>${s.title}</span>
                        <span class="ms-opt-sub">${sessionSubtitle(s, now)}</span>
                      </span>
                      ${badge ? html`<span class="ms-badge ms-badge--${badge.tone}"><i></i>${badge.text}</span>` : nothing}
                      ${on ? html`<span class="ms-check">${icons.check}</span>` : nothing}
                    </button>`;
                  })}
                </div>`,
              )}
              ${!rows.length
                ? html`<div class="ms-empty">${this.sessionsLoading ? "Reading CLI sessions…" : this.sq.query || this.sq.cwd || this.sq.openOnly ? "No sessions match." : "No CLI sessions on this machine yet."}</div>`
                : nothing}
              ${list.nextOffset != null && rows.length
                ? html`<button class="ms-mini ms-smore" data-sessions-more ?disabled=${this.sessionsLoading} @click=${() => this.moreSessions()}>
                    ${this.sessionsLoading ? "Loading…" : `Show more (${list.total - list.sessions.length} left)`}
                  </button>`
                : nothing}
            </div>
          `
        : nothing}
    </div>`;
  }

  // ── InfiniBot tools (MCP) ──

  private mcpState(): CliMcpStatus["state"] {
    return this.mcpBusy ? "reconnecting" : (this.mcp?.state ?? "unknown");
  }

  /** The dot beside the pill. Works during a reply too, when the pill itself is locked. */
  private renderMcpDot() {
    if (this.route.mode !== "cli" || !this.mcp) return nothing;
    const state = this.mcpState();
    const label = `InfiniBot tools: ${CLI_MCP_LABEL[state]}`;
    return html`<button
      class="ms-mcp ms-mcp--${state}"
      title=${`${label}. Click to check or reset.`}
      aria-label=${label}
      aria-haspopup="dialog"
      aria-expanded=${this.open ? "true" : "false"}
      data-mcp-dot=${state}
      @click=${() => {
        this.fitPanel();
        this.open = !this.open;
      }}
    >
      <i class="ms-mcp-dot"></i>${this.compact ? nothing : html`<span>Tools</span>`}
    </button>`;
  }

  private renderMcpRow() {
    if (this.route.mode !== "cli" || !this.mcp) return nothing;
    const state = this.mcpState();
    const tools = state === "connected" && this.mcp.tools ? ` · ${this.mcp.tools} tools` : "";
    return html`<div class="ms-mcprow" data-mcp-row=${state}>
      <span class="ms-opt-main">
        <span class="ms-opt-name">InfiniBot tools</span>
        <span class="ms-opt-sub" role="status"><i class="ms-mcp-dot ms-mcp-dot--${state}"></i>${this.mcpBusy ? "Resetting…" : `${CLI_MCP_LABEL[state]}${tools}`}</span>
        ${state === "down" ? html`<span class="ms-mcp-why">${this.mcp.detail}</span>` : nothing}
      </span>
      <button
        class="ms-mini ms-mcp-reset"
        data-mcp-reset
        title="Restart this chat's InfiniBot tools. The conversation stays as it is."
        aria-disabled=${this.mcpBusy ? "true" : "false"}
        @click=${() => {
          // aria-disabled, not disabled: a disabled button drops the focus, and Escape with it.
          if (!this.mcpBusy) this.dispatchEvent(new CustomEvent("mcp-reset", { bubbles: true, composed: true }));
        }}
      >
        ${icons.refresh}<span>Reset MCP</span>
      </button>
    </div>`;
  }

  // ── render ──

  private renderTrigger() {
    const r = this.route;
    const agentName = this.agents.find((a) => a.id === this.agentId)?.name ?? this.agentId;
    if (this.compact) {
      return html`<button
        class="ms-icon ${r.mode === "cli" ? "ms-icon--cli" : ""}"
        title=${r.mode === "cli" ? `Chatting with ${CLI_LABELS[r.backend]} · tap to switch` : `Chatting with ${agentName} · tap to switch`}
        aria-label="Switch between agent and CLI"
        aria-haspopup="dialog"
        aria-expanded=${this.open ? "true" : "false"}
        ?disabled=${this.disabled}
        data-mode-switcher-trigger
        @click=${() => (this.open = !this.open)}
      >
        ${r.mode === "cli" ? cliLogo(r.backend, 16) : icons.bot}
        <span class="ms-icon-dot ${r.mode === "cli" ? "ms-icon-dot--cli" : ""}"></span>
      </button>`;
    }
    return html`<div class="ms-seg" role="group" aria-label="Chat target" data-mode-switcher-trigger>
      <button
        class="ms-seg-btn ${r.mode === "agent" ? "ms-seg-btn--on" : ""}"
        aria-pressed=${r.mode === "agent" ? "true" : "false"}
        title=${r.mode === "agent" ? "InfiniBot agent · click for agents" : "Switch to the InfiniBot agent"}
        ?disabled=${this.disabled}
        @click=${() => this.onSegment("agent")}
      >
        <span class="ms-seg-ico">${icons.bot}</span>
        <span class="ms-seg-lbl">${r.mode === "agent" ? agentName : "Agent"}</span>
        ${r.mode === "agent" ? html`<span class="ms-caret">${icons.chevronDown}</span>` : nothing}
      </button>
      <button
        class="ms-seg-btn ${r.mode === "cli" ? "ms-seg-btn--on ms-seg-btn--cli" : ""}"
        aria-pressed=${r.mode === "cli" ? "true" : "false"}
        title=${r.mode === "cli" ? `${CLI_LABELS[r.backend]} in ${r.cwd ?? "home"} · click to change` : "Chat with a coding CLI (Ctrl+K)"}
        ?disabled=${this.disabled}
        data-mode-cli
        @click=${() => this.onSegment("cli")}
      >
        <span class="ms-seg-ico">${r.mode === "cli" ? cliLogo(r.backend, 14) : icons.terminal}</span>
        <span class="ms-seg-lbl">${r.mode === "cli" ? CLI_LABELS[r.backend] : "CLI"}</span>
        ${r.mode === "cli" ? html`<span class="ms-caret">${icons.chevronDown}</span>` : nothing}
      </button>
    </div>`;
  }

  private renderPanel() {
    const r = this.route;
    let n = 0;
    // Every option takes the next digit (the palette's 1–9 keys), shown only where it can be used.
    const num = (show: boolean) => {
      n += 1;
      return show && n <= 9 ? html`<kbd class="ms-num">${n}</kbd>` : nothing;
    };
    return html`
      ${this.compact ? html`<div class="ms-backdrop" @click=${() => this.close()}></div>` : nothing}
      <div
        class="ms-panel ${this.compact ? "ms-panel--sheet" : ""} ${this.disabled || this.mcpOnly ? "ms-panel--mcp" : ""} ${this.dropDown && !this.compact ? "ms-panel--down" : ""}"
        role="dialog"
        aria-label="Choose who this chat talks to"
        data-mode-switcher-panel
        @keydown=${(e: KeyboardEvent) => this.onPanelKey(e)}
      >
        ${this.compact ? html`<div class="ms-grab" aria-hidden="true"></div>` : nothing}
        ${this.renderMcpRow()}
        ${this.disabled || this.mcpOnly ? nothing : html`<div class="ms-cols">
        <div class="ms-col">
        <div class="ms-sec-h">Coding CLI <span class="ms-sec-note">runs on this machine</span></div>
        <div class="ms-list">
          ${this.backends.map((b) => {
            const on = r.mode === "cli" && r.backend === b.id;
            const blocked = b.status === "unavailable" || Boolean(b.needsUpdate);
            const tone = b.needsUpdate ? "update" : b.status;
            const statusText = b.needsUpdate ? "After gateway update" : STATUS_TEXT[b.status];
            return html`<button
              class="ms-opt ${on ? "ms-opt--on" : ""}"
              data-route="cli:${b.id}"
              ?disabled=${blocked}
              title=${b.needsUpdate
                ? `${b.label} chat needs the gateway update (restart) to run`
                : b.status === "login"
                  ? `${b.label} is installed but not signed in — sign in from Setup › Coders`
                  : b.status === "unavailable"
                    ? `${b.label} is not installed on this machine`
                    : `${b.label}${b.version ? ` ${b.version}` : ""}`}
              @click=${() => this.pickBackend(b)}
            >
              <span class="ms-opt-ico ms-opt-ico--brand">${cliLogo(b.id, 16)}</span>
              <span class="ms-opt-main">
                <span class="ms-opt-name">${on ? b.label : `Switch to ${b.label}`}</span>
                <span class="ms-opt-sub"><i class="ms-dot ms-dot--${tone}"></i>${statusText}${b.version ? html` · v${b.version}` : nothing}</span>
              </span>
              ${on ? html`${num(false)}<span class="ms-check">${icons.check}</span>` : num(!blocked)}
            </button>`;
          })}
          ${this.backends.length === 0 ? html`<div class="ms-empty">Checking installed CLIs…</div>` : nothing}
        </div>
        </div>
        <div class="ms-col">
        ${r.mode === "cli" ? this.renderCliSettings(r) : nothing}
        <div class="ms-sec-h">InfiniBot agent${this.agentLocked ? html`<span class="ms-sec-note">this chat's agent</span>` : nothing}</div>
        <div class="ms-chips">
          ${this.visibleAgents().map((a) => {
            const on = r.mode === "agent" && a.id === this.agentId;
            return html`<button
              class="ms-opt ms-opt--chip ${on ? "ms-opt--on" : ""}"
              data-route="agent:${a.id}"
              title=${on ? `Talking to ${a.name}` : `Switch to ${a.name} (${a.id})`}
              @click=${() => this.pickAgent(a.id)}
            >
              <span class="ms-opt-ico">${icons.bot}</span><span class="ms-chip-name">${a.name}</span>${num(false)}
            </button>`;
          })}
          ${this.hiddenAgentCount() > 0
            ? html`<button class="ms-opt ms-opt--chip ms-more" data-more-agents @click=${() => (this.allAgents = true)}>
                <span class="ms-chip-name">+${this.hiddenAgentCount()} more</span>
              </button>`
            : nothing}
        </div>
        </div>
        </div>
        ${this.sessions ? this.renderSessions() : nothing}
        <div class="ms-foot">
          <span><kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>K</kbd> switch</span>
          <span><code>/cli codex</code> · <code>/agent</code> · <code>/mcp reset</code></span>
        </div>`}
      </div>
    `;
  }

  private renderCliSettings(r: Extract<ChatRoute, { mode: "cli" }>) {
    // Gateway catalogue (chat.cli.models, loaded by the picker / on open), else built-in.
    const entry = cliModelEntry(r.backend, cachedCliModels());
    const choices = entry.models.length ? entry.models.map((m) => m.id) : CLI_MODEL_CHOICES[r.backend];
    const listId = `ms-models-${r.backend}`;
    const def = entry.defaultModel ? entry.defaultLabel : this.backends.find((b) => b.id === r.backend)?.defaultModel;
    const known = new Set(this.folders.map((f) => f.path));
    const current = r.cwd ?? "";
    return html`<div class="ms-cli">
      <label class="ms-field">
        <span class="ms-field-lbl">${icons.folder} Folder</span>
        ${this.editingFolder
          ? html`<span class="ms-folder-edit">
              <input
                class="ms-input"
                placeholder="/path/to/project or ~/project"
                .value=${this.customFolder || current}
                @input=${(e: Event) => (this.customFolder = (e.target as HTMLInputElement).value)}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    this.setFolder(this.customFolder || current);
                  }
                }}
              />
              <button class="ms-mini" @click=${() => this.setFolder(this.customFolder || current)}>Use</button>
            </span>`
          : html`<select
              class="ms-select"
              data-cli-folder
              .value=${current}
              @change=${(e: Event) => {
                const v = (e.target as HTMLSelectElement).value;
                if (v === "__custom") {
                  this.editingFolder = true;
                  this.customFolder = current;
                } else this.setFolder(v);
              }}
            >
              <option value="" ?selected=${!current}>Home folder</option>
              ${current && !known.has(current) ? html`<option value=${current} selected>${folderName(current)} — ${current}</option>` : nothing}
              ${this.folders.some((f) => f.kind === "repo")
                ? html`<optgroup label="Repos">
                    ${this.folders.filter((f) => f.kind === "repo").map(
                      (f) => html`<option value=${f.path} ?selected=${f.path === current}>${f.label ?? folderName(f.path)} — ${f.path}</option>`,
                    )}
                  </optgroup>`
                : nothing}
              ${this.folders.some((f) => f.kind === "recent")
                ? html`<optgroup label="Recent">
                    ${this.folders.filter((f) => f.kind === "recent").map(
                      (f) => html`<option value=${f.path} ?selected=${f.path === current}>${folderName(f.path)} — ${f.path}</option>`,
                    )}
                  </optgroup>`
                : nothing}
              <option value="__custom">Other folder…</option>
            </select>`}
      </label>
      <label class="ms-field">
        <span class="ms-field-lbl">${icons.sparkles} Model</span>
        <input
          class="ms-input"
          list=${listId}
          data-cli-model
          placeholder=${def ? `Default (${def})` : `Default (${entry.defaultLabel})`}
          .value=${r.model ?? ""}
          @change=${(e: Event) => this.setModel((e.target as HTMLInputElement).value)}
        />
        <datalist id=${listId}>${choices.map((m) => html`<option value=${m}></option>`)}</datalist>
      </label>
    </div>`;
  }

  render() {
    return html`${this.renderMcpDot()}${this.mcpOnly ? nothing : this.renderTrigger()}${this.open && !this.compact ? this.renderPanel() : nothing}`;
  }

  static styles = css`
    :host {
      position: relative;
      display: inline-flex;
      align-items: center;
      font: inherit;
      color: var(--text, #e6e8ed);
      --ms-border: var(--g-border, var(--border, rgba(255, 255, 255, 0.12)));
      --ms-surface: var(--g-surface-strong, var(--bg-elevated, #16181d));
      --ms-accent: var(--g-primary, var(--accent, #d4af37));
      --ms-muted: var(--muted, rgba(230, 232, 237, 0.6));
    }
    button { font: inherit; color: inherit; }
    .ms-seg {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 999px;
      border: 1px solid var(--ms-border);
      background: color-mix(in srgb, var(--text, #fff) 4%, transparent);
    }
    .ms-seg-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 28px;
      max-width: 180px;
      padding: 0 10px;
      border: 0;
      border-radius: 999px;
      background: transparent;
      color: var(--ms-muted);
      font-size: 12.5px;
      font-weight: 550;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.15s ease, color 0.15s ease;
    }
    .ms-seg-btn:hover:not([disabled]) { color: var(--text, #fff); background: color-mix(in srgb, var(--text, #fff) 7%, transparent); }
    .ms-seg-btn--on {
      color: var(--text, #fff);
      background: color-mix(in srgb, var(--ms-accent) 18%, transparent);
      box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ms-accent) 45%, transparent);
    }
    .ms-seg-btn[disabled] { opacity: 0.5; cursor: default; }
    .ms-seg-ico, .ms-caret, .ms-opt-ico, .ms-check { display: inline-flex; align-items: center; }
    .ms-seg-ico svg, .ms-opt-ico svg { width: 14px; height: 14px; }
    .ms-caret svg { width: 12px; height: 12px; opacity: 0.7; }
    .ms-seg-lbl { overflow: hidden; text-overflow: ellipsis; }

    .ms-icon {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 34px;
      height: 34px;
      border-radius: 999px;
      border: 1px solid var(--ms-border);
      background: color-mix(in srgb, var(--text, #fff) 4%, transparent);
      cursor: pointer;
    }
    .ms-icon--cli { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ms-accent) 50%, transparent); }
    .ms-icon-dot {
      position: absolute;
      right: 2px;
      bottom: 2px;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--ms-muted);
      border: 2px solid var(--ms-surface);
    }
    .ms-icon-dot--cli { background: var(--ms-accent); }

    .ms-panel {
      position: absolute;
      right: 0;
      bottom: calc(100% + var(--ms-gap-up, 8px));
      z-index: 60;
      width: 330px;
      max-height: var(--ms-max-h, min(70vh, 560px));
      overflow: auto;
      padding: 8px;
      border-radius: 14px;
      border: 1px solid var(--ms-border);
      background: var(--glass-solid, var(--ms-surface));
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
      backdrop-filter: blur(18px);
    }
    .ms-panel--down { bottom: auto; top: calc(100% + var(--ms-gap-down, 8px)); }
    .ms-cols { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 4px 10px; }
    .ms-panel:not(.ms-panel--sheet) { width: 600px; max-width: calc(100vw - 32px); }
    .ms-panel--sheet .ms-cols { display: block; }
    .ms-panel.ms-panel--mcp:not(.ms-panel--sheet) { width: 380px; }
    .ms-mcp {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 32px;
      margin-right: 6px;
      padding: 0 10px;
      border: 1px solid var(--ms-border);
      border-radius: 999px;
      background: color-mix(in srgb, var(--text, #fff) 4%, transparent);
      color: var(--ms-muted);
      font-size: 12.5px;
      font-weight: 550;
      cursor: pointer;
    }
    :host([compact]) .ms-mcp { width: 34px; height: 34px; padding: 0; justify-content: center; }
    .ms-mcp:hover { color: var(--text, #fff); background: color-mix(in srgb, var(--text, #fff) 7%, transparent); }
    .ms-mcp:focus-visible, .ms-mcp-reset:focus-visible { outline: 2px solid var(--ms-accent); outline-offset: 2px; }
    .ms-mcp--down { color: #fca5a5; border-color: rgba(248, 113, 113, 0.5); }
    .ms-mcp-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: #6b7280; }
    .ms-mcp--connected .ms-mcp-dot, .ms-mcp-dot--connected { background: #34d399; box-shadow: 0 0 6px rgba(52, 211, 153, 0.6); }
    .ms-mcp--reconnecting .ms-mcp-dot, .ms-mcp-dot--reconnecting { background: #fbbf24; animation: ms-pulse 1.2s ease-in-out infinite; }
    .ms-mcp--down .ms-mcp-dot, .ms-mcp-dot--down { background: #f87171; }
    .ms-mcprow {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 10px 12px;
      border: 1px solid var(--ms-border);
      border-radius: 12px;
      background: color-mix(in srgb, var(--text, #fff) 3%, transparent);
    }
    .ms-mcp-why { margin-top: 4px; font-size: 11.5px; line-height: 1.4; color: #fca5a5; overflow-wrap: anywhere; }
    .ms-mcp-reset { display: inline-flex; align-items: center; gap: 7px; flex: none; min-height: 34px; font-size: 12.5px; font-weight: 600; white-space: nowrap; }
    .ms-mcp-reset svg { width: 14px; height: 14px; }
    .ms-mcp-reset[aria-disabled="true"] { opacity: 0.6; cursor: default; }
    .ms-mcp-reset[aria-disabled="true"] svg { animation: ms-spin 0.9s linear infinite; }
    @keyframes ms-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      .ms-mcp-dot, .ms-mcp-reset svg { animation: none !important; }
    }
    :host([compact]) .ms-mcp-reset, .ms-panel--sheet .ms-mcp-reset { min-height: 44px; }
    .ms-col { min-width: 0; }
    .ms-col > .ms-cli:first-child { margin-top: 8px; }
    .ms-more { padding-left: 10px; color: var(--ms-muted); }
    .ms-panel { scrollbar-width: thin; }
    .ms-backdrop {
      position: fixed;
      inset: 0;
      z-index: 59;
      background: rgba(0, 0, 0, 0.6);
      backdrop-filter: blur(2px);
    }
    .ms-panel--sheet {
      position: fixed;
      left: 0;
      right: 0;
      bottom: 0;
      width: auto;
      max-height: 82vh;
      border-radius: 18px 18px 0 0;
      padding: 6px 12px calc(14px + env(safe-area-inset-bottom, 0px));
      animation: ms-up 0.2s cubic-bezier(0.22, 1, 0.36, 1);
    }
    @keyframes ms-up { from { transform: translateY(24px); opacity: 0; } to { transform: none; opacity: 1; } }
    .ms-grab { width: 40px; height: 4px; border-radius: 2px; margin: 4px auto 8px; background: var(--ms-border); }
    .ms-sec-h {
      display: flex;
      align-items: baseline;
      gap: 8px;
      padding: 8px 8px 4px;
      font-size: 11px;
      font-weight: 650;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--ms-muted);
    }
    .ms-sec-note { text-transform: none; letter-spacing: 0; font-weight: 450; opacity: 0.8; }
    .ms-list { display: flex; flex-direction: column; gap: 2px; }
    .ms-opt {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      min-height: 44px;
      padding: 6px 8px;
      border: 0;
      border-radius: 10px;
      background: transparent;
      text-align: left;
      cursor: pointer;
    }
    .ms-opt:hover:not([disabled]), .ms-opt:focus-visible { background: color-mix(in srgb, var(--text, #fff) 7%, transparent); outline: none; }
    .ms-opt--on { background: color-mix(in srgb, var(--ms-accent) 14%, transparent); }
    .ms-opt[disabled] { opacity: 0.5; cursor: not-allowed; }
    .ms-opt-ico {
      justify-content: center;
      width: 28px;
      height: 28px;
      flex: 0 0 28px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--text, #fff) 6%, transparent);
    }
    .ms-opt-ico--brand svg { width: 16px; height: 16px; }
    .ms-opt-main { display: flex; flex-direction: column; min-width: 0; flex: 1; }
    .ms-opt-name { font-size: 13.5px; font-weight: 550; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ms-opt-sub { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--ms-muted); }
    .ms-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
    .ms-dot--ready { background: #34d399; box-shadow: 0 0 6px rgba(52, 211, 153, 0.6); }
    .ms-dot--login { background: #fbbf24; }
    .ms-dot--unavailable { background: #6b7280; }
    .ms-dot--update { background: #60a5fa; }
    .ms-check svg { width: 15px; height: 15px; color: var(--ms-accent); }
    .ms-num {
      font: 600 10.5px/1 var(--font-mono, ui-monospace, monospace);
      padding: 3px 5px;
      border-radius: 5px;
      border: 1px solid var(--ms-border);
      color: var(--ms-muted);
    }
    .ms-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 2px 6px 4px; }
    .ms-opt.ms-opt--chip {
      width: auto;
      min-height: 32px;
      padding: 3px 10px 3px 4px;
      gap: 6px;
      border-radius: 999px;
      border: 1px solid var(--ms-border);
    }
    .ms-opt--chip .ms-opt-ico { width: 24px; height: 24px; flex-basis: 24px; border-radius: 50%; }
    .ms-chip-name { font-size: 12.5px; font-weight: 550; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ms-opt--chip.ms-opt--on { border-color: color-mix(in srgb, var(--ms-accent) 55%, transparent); }
    .ms-empty { padding: 10px; font-size: 12.5px; color: var(--ms-muted); }
    .ms-cli {
      display: grid;
      gap: 8px;
      margin: 8px 4px 2px;
      padding: 10px;
      border-radius: 12px;
      border: 1px solid var(--ms-border);
      background: color-mix(in srgb, var(--text, #fff) 3%, transparent);
    }
    .ms-field { display: grid; gap: 5px; }
    .ms-field-lbl { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--ms-muted); }
    .ms-field-lbl svg { width: 13px; height: 13px; }
    .ms-select, .ms-input {
      width: 100%;
      box-sizing: border-box;
      min-height: 34px;
      padding: 6px 10px;
      border-radius: 9px;
      border: 1px solid var(--ms-border);
      background: var(--ms-surface);
      color: inherit;
      font: inherit;
      font-size: 13px;
    }
    .ms-select { text-overflow: ellipsis; white-space: nowrap; overflow: hidden; padding-right: 30px; }
    .ms-folder-edit { display: flex; gap: 6px; }
    .ms-mini {
      padding: 0 12px;
      border-radius: 9px;
      border: 1px solid color-mix(in srgb, var(--ms-accent) 50%, transparent);
      background: color-mix(in srgb, var(--ms-accent) 16%, transparent);
      cursor: pointer;
    }
    .ms-foot {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding: 8px 8px 2px;
      font-size: 11px;
      color: var(--ms-muted);
    }
    .ms-foot kbd {
      font: 600 10px/1 var(--font-mono, ui-monospace, monospace);
      padding: 2px 4px;
      border-radius: 4px;
      border: 1px solid var(--ms-border);
    }
    .ms-foot code { font-size: 10.5px; }

    /* ── CLI sessions ── */
    .ms-sessions { margin-top: 6px; border-top: 1px solid var(--ms-border); padding-top: 4px; }
    .ms-sec-h--btn { width: 100%; border: 0; background: transparent; cursor: pointer; text-align: left; font-family: inherit; padding-left: 0; padding-right: 0; }
    .ms-sec-h--btn .ms-caret { margin-left: auto; }
    .ms-caret--up svg { transform: rotate(180deg); }
    .ms-stabs { display: flex; gap: 4px; flex-wrap: wrap; padding: 2px 2px 6px; }
    .ms-stab {
      display: inline-flex; align-items: center; gap: 5px;
      height: 26px; padding: 0 9px; border-radius: 999px;
      border: 1px solid var(--ms-border); background: transparent;
      color: var(--ms-muted); font-size: 11.5px; font-weight: 550; cursor: pointer;
    }
    .ms-stab:hover { color: var(--text, #fff); }
    .ms-stab--on {
      color: var(--text, #fff);
      background: color-mix(in srgb, var(--ms-accent) 16%, transparent);
      border-color: color-mix(in srgb, var(--ms-accent) 45%, transparent);
    }
    .ms-stab-ico { display: inline-flex; }
    .ms-stab-ico svg { width: 12px; height: 12px; }
    .ms-stab-n { font: 600 10.5px/1 var(--font-mono, ui-monospace, monospace); opacity: 0.7; }
    .ms-live-dot { width: 6px; height: 6px; border-radius: 50%; background: #34d399; box-shadow: 0 0 6px rgba(52, 211, 153, 0.7); }
    .ms-stools { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) auto; gap: 6px; align-items: center; padding: 0 2px 6px; }
    .ms-panel--sheet .ms-stools { grid-template-columns: 1fr 1fr; }
    .ms-panel--sheet .ms-ssearch { grid-column: 1 / -1; }
    .ms-sopen { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--ms-muted); white-space: nowrap; cursor: pointer; }
    .ms-sopen input { accent-color: var(--ms-accent); margin: 0; }
    .ms-slist { max-height: min(300px, 40vh); min-height: min(170px, 28vh); overflow-y: auto; scrollbar-width: thin; padding: 0 2px 4px; }
    .ms-sgroup-h {
      position: sticky; top: 0; z-index: 1;
      display: flex; align-items: center; gap: 6px;
      padding: 6px 6px 4px; font-size: 10.5px; font-weight: 650; letter-spacing: 0.06em; text-transform: uppercase;
      color: var(--ms-muted); background: var(--ms-surface);
    }
    .ms-sgroup-h svg { width: 12px; height: 12px; }
    .ms-sess {
      display: flex; align-items: center; gap: 10px; width: 100%;
      padding: 7px 8px; border: 0; border-radius: 10px; background: transparent;
      text-align: left; cursor: pointer; color: inherit;
    }
    .ms-sess:hover, .ms-sess:focus-visible { background: color-mix(in srgb, var(--text, #fff) 6%, transparent); outline: none; }
    .ms-sess--on { background: color-mix(in srgb, var(--ms-accent) 12%, transparent); }
    .ms-srename { flex: 1; min-width: 0; height: 30px; font-size: 12.5px; }
    .ms-sess--renaming { cursor: default; }
    .ms-sess-title { display: block; font-size: 12.5px; font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ms-sess .ms-opt-main { min-width: 0; flex: 1; }
    .ms-sess .ms-opt-sub { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ms-badge {
      flex: none; display: inline-flex; align-items: center; gap: 4px;
      padding: 2px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 600;
      color: #34d399; background: rgba(52, 211, 153, 0.12); border: 1px solid rgba(52, 211, 153, 0.35);
    }
    .ms-badge i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
    .ms-badge--busy { color: var(--ms-accent); background: color-mix(in srgb, var(--ms-accent) 12%, transparent); border-color: color-mix(in srgb, var(--ms-accent) 40%, transparent); }
    .ms-badge--busy i { animation: ms-pulse 1.2s ease-in-out infinite; }
    @keyframes ms-pulse { 50% { opacity: 0.3; } }
    .ms-smore { display: block; width: 100%; margin-top: 4px; min-height: 30px; font-size: 12px; font-weight: 550; }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "chat-mode-switcher": ChatModeSwitcher;
  }
}
