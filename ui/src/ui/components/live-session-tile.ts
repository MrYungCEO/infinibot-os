/**
 * <live-session-tile>: one running subagent (or read-only terminal) as a live
 * glass pane: who, what state, how long, and what it is doing right now.
 *
 * Viewing never touches the run: output arrives as parsed activity or a screen
 * copy. Messages go to the run's inbox, never to the pane as keystrokes.
 */

import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, query, state } from "lit/decorators.js";

import { icons } from "../icons";
import { ansiSpans } from "../lib/ansi-spans";
import {
  CLI_NAME,
  STATE_LABEL,
  formatAgo,
  formatElapsed,
  formatModel,
  liveSessions,
  type ActivityItem,
  type LiveOutputView,
  type LiveSession,
} from "../controllers/live-sessions";
import "./provider-logo";

const TOOL_ICON: Record<string, unknown> = {
  read: icons.fileText,
  edit: icons.penLine,
  search: icons.search,
  web: icons.globe,
  agent: icons.users,
  plan: icons.kanban,
  tool: icons.plug,
};
const TILE_ITEMS = 60;

const expandIcon = html`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M21 3l-7 7M9 21H3v-6M3 21l7-7" /></svg>`;
const stopIcon = html`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>`;
const moreIcon = html`<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>`;
const promptIcon = html`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 8 4 4-4 4M12 16h6" /></svg>`;

@customElement("live-session-tile")
export class LiveSessionTile extends LitElement {
  @property({ attribute: false }) session!: LiveSession;
  /** Full-size view (dialog). */
  @property({ type: Boolean, reflect: true }) full = false;
  /** Off screen: keep the last output, stop asking for more. */
  @property({ type: Boolean }) paused = false;

  @state() private view: LiveOutputView | undefined;
  @state() private raw: string | null = null;
  @state() private rawOn = false;
  @state() private menu = false;
  @state() private composing = false;
  @state() private confirming = false;
  @state() private busy = false;
  @state() private note: { text: string; bad?: boolean } | null = null;
  @state() private behind = false;
  @state() private draft = "";
  @query(".feed") private feed?: HTMLElement;

  private off: (() => void) | null = null;
  private watching = "";
  private raf = 0;
  private rawTimer: ReturnType<typeof setInterval> | null = null;
  private noteTimer: ReturnType<typeof setTimeout> | null = null;

  static override styles = css`
    :host { display: block; min-width: 0; height: 100%; color: var(--tg-fg, #f4f4f5); font-family: Inter, system-ui, sans-serif; }
    * { box-sizing: border-box; }
    .card {
      position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; overflow: hidden;
      border-radius: var(--tg-radius, 16px); isolation: isolate;
      background: var(--tg-body, rgba(16, 17, 22, 0.4));
      backdrop-filter: var(--tg-body-blur, blur(20px)); -webkit-backdrop-filter: var(--tg-body-blur, blur(20px));
      box-shadow: var(--tg-depth, none); container-type: inline-size;
    }
    .card::after { content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none; z-index: 8; box-shadow: var(--tg-rim, inset 0 0 0 1px rgba(255, 255, 255, 0.12)); }
    .card[data-state="waiting"]::after { box-shadow: var(--tg-rim), inset 0 0 0 1.5px color-mix(in srgb, #fbbf24 62%, transparent); }
    :host([full]) .card { background: rgba(12, 13, 17, 0.9); }

    header { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 2px 9px; align-items: center; padding: 8px 8px 7px 11px; background: var(--tg-sheen); border-bottom: 1px solid rgba(255, 255, 255, 0.1); }
    ib-provider-logo { --sob-fg: #fff; grid-row: 1 / 3; }
    .title { font-size: 13px; line-height: 18px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    :host([full]) .title { font-size: 15px; line-height: 21px; }
    .meta { grid-column: 2 / 4; display: flex; align-items: center; gap: 4px 9px; min-width: 0; font-size: 11.5px; line-height: 16px; color: var(--tg-fg-2, rgba(255, 255, 255, 0.66)); white-space: nowrap; overflow: hidden; }
    .meta > span { flex: none; }
    .meta .where { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; display: inline-flex; gap: 4px; align-items: center; }
    .where b { font-weight: 450; overflow: hidden; text-overflow: ellipsis; }
    .meta svg { width: 12px; height: 12px; }
    .num { font-variant-numeric: tabular-nums; }
    .node { color: #93c5fd; }
    @container (max-width: 400px) { .meta .opt { display: none; } }

    .state { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; color: var(--c); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--c); flex: none; }
    .state[data-s="working"], .state[data-s="open"] { --c: #4ade80; }
    .state[data-s="working"] .dot { animation: beat 1.8s ease-in-out infinite; }
    .state[data-s="waiting"], .state[data-s="unverified"] { --c: #fbbf24; }
    .state[data-s="stalled"] { --c: #fb923c; }
    .state[data-s="reviewing"] { --c: #93c5fd; }
    .state[data-s="verified"] { --c: #4ade80; }
    .state[data-s="failed"] { --c: #fca5a5; }
    .state[data-s="finished"], .state[data-s="stopped"] { --c: #d4d4d8; }
    @keyframes beat { 50% { opacity: 0.35; } }

    .acts { display: flex; gap: 4px; }
    button { font: inherit; color: inherit; cursor: pointer; }
    .ib { width: 28px; height: 28px; display: grid; place-items: center; border-radius: 999px; border: 1px solid transparent; background: transparent; color: var(--tg-fg-2); padding: 0; transition: background 0.15s, color 0.15s; }
    .ib:hover, .ib[aria-expanded="true"], .ib[aria-pressed="true"] { background: var(--tg-pill-hover, rgba(255, 255, 255, 0.17)); color: var(--tg-fg); }
    button:focus-visible, textarea:focus-visible, .feed:focus-visible { outline: 2px solid var(--tg-gold, #fbbf24); outline-offset: -2px; }
    @media (pointer: coarse) { .ib { width: 44px; height: 44px; } .acts { gap: 0; } header { padding-right: 2px; } }

    .why { display: flex; gap: 7px; padding: 7px 12px; font-size: 12.5px; line-height: 18px; color: #fde68a; background: rgba(251, 191, 36, 0.1); border-bottom: 1px solid rgba(251, 191, 36, 0.16); }
    .why[data-s="failed"] { color: #fecaca; background: rgba(239, 68, 68, 0.12); border-color: rgba(239, 68, 68, 0.2); }
    .why span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    :host([full]) .why span { -webkit-line-clamp: 8; }

    .feed { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 9px 12px 12px; font-size: 12.5px; line-height: 18px; text-shadow: var(--tg-text-shadow); scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.25) transparent; }
    :host([full]) .feed { padding: 16px max(18px, calc((100% - 940px) / 2)) 24px; font-size: 14px; line-height: 21px; }
    .it + .it { margin-top: 7px; }
    .msg { white-space: pre-wrap; overflow-wrap: anywhere; }
    :host(:not([full])) .msg { display: -webkit-box; -webkit-line-clamp: 9; -webkit-box-orient: vertical; overflow: hidden; }
    .tool { display: grid; grid-template-columns: 15px auto minmax(0, 1fr) auto; gap: 0 7px; align-items: center; }
    .tool svg { width: 13px; height: 13px; color: var(--tg-fg-2); }
    .tool .n { font-weight: 600; font-size: 12px; }
    .tool code { font: 450 11.5px/18px var(--font-mono, "JetBrains Mono", ui-monospace, monospace); color: rgba(255, 255, 255, 0.78); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    :host([full]) .tool code { font-size: 12.5px; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; }
    .end { font-size: 11.5px; color: var(--tg-fg-2); display: inline-flex; gap: 6px; align-items: center; }
    .end .bad { color: #fca5a5; }
    .add { color: #86efac; } .del { color: #fca5a5; }
    .spin { width: 11px; height: 11px; border-radius: 50%; border: 1.5px solid rgba(255, 255, 255, 0.22); border-top-color: #4ade80; animation: turn 0.9s linear infinite; }
    @keyframes turn { to { transform: rotate(1turn); } }
    pre { margin: 3px 0 0 22px; padding: 0; font: 450 11px/16px var(--font-mono, "JetBrains Mono", ui-monospace, monospace); color: rgba(255, 255, 255, 0.62); white-space: pre-wrap; overflow-wrap: anywhere; }
    .tool-out { max-height: 48px; overflow: hidden; }
    :host([full]) .tool-out { max-height: none; font-size: 12px; line-height: 18px; }
    .tool-out.bad { color: #fecaca; }
    .think { color: var(--tg-fg-2); font-style: italic; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    :host([full]) .think { -webkit-line-clamp: 12; }
    .divide { display: flex; align-items: center; gap: 9px; font-size: 11.5px; color: var(--tg-fg-2); }
    .divide::before, .divide::after { content: ""; flex: 1; height: 1px; background: rgba(255, 255, 255, 0.13); }
    .err { color: #fecaca; overflow-wrap: anywhere; }
    .screen, .raw { margin: 0; font-size: 11px; line-height: 15px; color: rgba(236, 237, 242, 0.92); white-space: pre; overflow-wrap: normal; width: max-content; min-width: 100%; }
    .raw { white-space: pre-wrap; overflow-wrap: anywhere; width: auto; }

    .blank { height: 100%; display: grid; place-content: center; justify-items: center; gap: 8px; text-align: center; color: var(--tg-fg-2); padding: 0 20px; }
    .blank svg { width: 20px; height: 20px; }
    .bar { width: 130px; height: 2px; border-radius: 2px; overflow: hidden; background: rgba(255, 255, 255, 0.12); }
    .bar i { display: block; width: 40%; height: 100%; background: rgba(255, 255, 255, 0.5); animation: slide 1.3s ease-in-out infinite alternate; }
    @keyframes slide { from { transform: translateX(-20%); } to { transform: translateX(170%); } }

    .latest { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 4; padding: 5px 13px; border-radius: 999px; border: 1px solid rgba(255, 255, 255, 0.2); background: rgba(30, 32, 40, 0.95); font-size: 12px; font-weight: 600; }
    .body { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }

    .menu { position: absolute; top: 40px; right: 8px; z-index: 12; min-width: 200px; padding: 5px; border-radius: 13px; background: rgba(27, 29, 36, 0.98); box-shadow: 0 18px 44px -10px rgba(0, 0, 0, 0.75), inset 0 0 0 1px rgba(255, 255, 255, 0.13); }
    .menu button { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 34px; padding: 0 10px; border: 0; border-radius: 9px; background: none; font-size: 13px; text-align: left; }
    .menu button:hover, .menu button:focus-visible { background: rgba(255, 255, 255, 0.1); }
    .menu .stop { color: #fca5a5; }
    @media (pointer: coarse) { .menu { top: 52px; } .menu button { min-height: 44px; } }

    .dock { padding: 9px 10px; background: rgba(22, 24, 30, 0.94); border-top: 1px solid rgba(255, 255, 255, 0.11); font-size: 12.5px; line-height: 18px; }
    .dock .row { display: flex; gap: 8px; align-items: flex-end; }
    .dock p { margin: 0 0 8px; }
    textarea { flex: 1; min-width: 0; min-height: 36px; max-height: 120px; resize: none; padding: 8px 11px; border-radius: 11px; border: 1px solid rgba(255, 255, 255, 0.17); background: rgba(0, 0, 0, 0.3); color: inherit; font: inherit; font-size: 13px; field-sizing: content; }
    @media (pointer: coarse) { textarea { font-size: 16px; min-height: 44px; } }
    textarea::placeholder { color: rgba(255, 255, 255, 0.55); }
    .btn { min-height: 36px; padding: 0 14px; border-radius: 999px; border: 1px solid rgba(255, 255, 255, 0.18); background: rgba(255, 255, 255, 0.09); font-weight: 600; font-size: 12.5px; white-space: nowrap; }
    .btn:hover { background: rgba(255, 255, 255, 0.17); }
    .btn.go { background: var(--tg-gold, #fbbf24); border-color: transparent; color: #17130a; }
    .btn.danger { background: #dc2626; border-color: transparent; color: #fff; }
    .btn:disabled { opacity: 0.55; cursor: default; }
    @media (pointer: coarse) { .btn { min-height: 44px; } }
    .note { padding: 6px 12px; font-size: 12px; line-height: 17px; color: #bbf7d0; background: rgba(22, 24, 30, 0.94); border-top: 1px solid rgba(255, 255, 255, 0.1); }
    .note.bad { color: #fecaca; }
    @media (prefers-reduced-motion: reduce) { *, *::before { animation: none !important; transition: none !important; } }
  `;

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("pointerdown", this.closeMenu, true);
    if (this.feed) this.sizes.observe(this.feed);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener("pointerdown", this.closeMenu, true);
    this.unwatch();
    this.sizes.disconnect();
    if (this.rawTimer) clearInterval(this.rawTimer);
    if (this.noteTimer) clearTimeout(this.noteTimer);
    this.rawTimer = null;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private closeMenu = (e: Event) => {
    if (!this.menu) return;
    const path = e.composedPath();
    if (!path.some((n) => n instanceof Element && (n.classList.contains("menu") || n.classList.contains("more")))) this.menu = false;
  };

  private unwatch(): void {
    this.off?.();
    this.off = null;
    this.watching = "";
  }

  override willUpdate(changed: PropertyValues): void {
    if (changed.has("session") || changed.has("paused") || !this.watching) {
      const want = this.paused || !this.isConnected || this.session.source === "none" ? "" : this.session.id;
      if (want !== this.watching) {
        this.unwatch();
        if (want) {
          this.watching = want;
          this.off = liveSessions.watch(want, this.onOutput);
        }
      }
      this.view = liveSessions.output(this.session.id) ?? this.view;
    }
  }

  /** At most one paint per frame, however fast output arrives. */
  private onOutput = () => {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      this.view = liveSessions.output(this.session.id);
    });
  };

  override updated(changed: PropertyValues): void {
    const el = this.feed;
    if (!el) return;
    if ((changed.has("view") || changed.has("raw") || changed.has("rawOn")) && !this.behind) el.scrollTop = el.scrollHeight;
    if (changed.has("composing") && this.composing) this.renderRoot.querySelector<HTMLElement>("textarea")?.focus();
    if (changed.has("confirming") && this.confirming) this.renderRoot.querySelector<HTMLElement>(".keep")?.focus();
  }

  /** A dock opening or a resize must not lose the latest line. */
  private sizes = new ResizeObserver(() => {
    if (!this.behind) this.toLatest();
  });

  override firstUpdated(): void {
    if (this.feed) this.sizes.observe(this.feed);
  }

  private onScroll = () => {
    const el = this.feed;
    if (!el) return;
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    // Only a move upwards leaves the tail; new lines arriving do not.
    if (gap <= 40) this.behind = false;
    else if (el.scrollTop < this.lastTop) this.behind = true;
    this.lastTop = el.scrollTop;
  };

  private lastTop = 0;

  private toLatest(): void {
    this.behind = false;
    if (this.feed) this.feed.scrollTop = this.feed.scrollHeight;
  }

  private say(text: string, bad = false): void {
    this.note = { text, bad };
    if (this.noteTimer) clearTimeout(this.noteTimer);
    this.noteTimer = setTimeout(() => (this.note = null), bad ? 9000 : 5000);
  }

  private toggleRaw(): void {
    this.menu = false;
    this.rawOn = !this.rawOn;
    this.behind = false;
    if (this.rawTimer) clearInterval(this.rawTimer);
    this.rawTimer = null;
    if (!this.rawOn) return;
    const load = () => {
      if (this.paused || document.hidden) return;
      void liveSessions.raw(this.session).then(
        (text) => (this.raw = text),
        (e: Error) => this.say(e.message, true),
      );
    };
    load();
    this.rawTimer = setInterval(load, 3000);
  }

  private async send(): Promise<void> {
    const text = this.draft.trim();
    if (!text || this.busy) return;
    this.busy = true;
    try {
      this.say(await liveSessions.message(this.session, text));
      this.draft = "";
      this.composing = false;
    } catch (e) {
      this.say((e as Error).message, true); // the text stays so nothing is lost
    } finally {
      this.busy = false;
    }
  }

  private async stop(): Promise<void> {
    this.busy = true;
    try {
      await liveSessions.stop(this.session);
      this.confirming = false;
      this.say("Stopped");
    } catch (e) {
      this.say((e as Error).message, true);
    } finally {
      this.busy = false;
    }
  }

  private fire(action: string): void {
    this.menu = false;
    this.dispatchEvent(new CustomEvent("live-session-action", { detail: { action, session: this.session }, bubbles: true, composed: true }));
  }

  private onKey = (e: KeyboardEvent) => {
    e.stopPropagation(); // page shortcuts must not fire while writing to an agent
    if (e.key === "Escape") {
      if (this.menu) this.menu = false;
      else if (this.composing) this.composing = false;
      else if (this.confirming) this.confirming = false;
      else if (this.full) this.fire("close");
    } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing && (e.target as HTMLElement).tagName === "TEXTAREA") {
      e.preventDefault();
      void this.send();
    }
  };

  override render() {
    const s = this.session;
    const now = liveSessions.now();
    const running = s.group === "subagent" && !s.finished;
    const model = formatModel(this.view?.model ?? s.model) || CLI_NAME[s.backend ?? ""];
    const where = s.branch ?? s.cwd?.split("/").pop();
    const since = s.startedAt ? formatElapsed((s.endedAt ?? now) - s.startedAt) : "";
    const showReason = s.reason && s.state !== "verified";
    return html`
      <article class="card" data-state=${s.state} aria-label=${`${s.label}, ${STATE_LABEL[s.state]}`} @keydown=${this.onKey}>
        <header>
          <ib-provider-logo .provider=${s.backend ?? ""} .label=${s.group === "subagent" ? (CLI_NAME[s.backend ?? ""] ?? s.label) : ">_"} .letters=${s.backend ? "" : ">_"} .size=${this.full ? 32 : 28}></ib-provider-logo>
          <div class="title" title=${s.label}>${s.label}</div>
          <div class="acts">
            ${running && s.runId ? html`<button class="ib" aria-label="Message this agent" title="Message this agent" aria-pressed=${this.composing ? "true" : "false"} @click=${() => { this.composing = !this.composing; this.confirming = false; }}>${icons.messageSquare}</button>` : nothing}
            <button class="ib more" aria-label="More" title="More" aria-haspopup="menu" aria-expanded=${this.menu ? "true" : "false"} @click=${() => (this.menu = !this.menu)}>${moreIcon}</button>
            <button class="ib" aria-label=${this.full ? "Close full size" : "Open full size"} title=${this.full ? "Close" : "Open full size"} @click=${() => this.fire(this.full ? "close" : "full")}>${this.full ? icons.x : expandIcon}</button>
          </div>
          <div class="meta">
            <span class="state" data-s=${s.state}><i class="dot"></i>${STATE_LABEL[s.state]}</span>
            ${since ? html`<span class="num" title="Time running">${since}</span>` : nothing}
            ${s.lastActivityAt && !s.finished ? html`<span class="num opt" title="Last activity">${formatAgo(now - s.lastActivityAt)}</span>` : nothing}
            ${model ? html`<span title=${`${CLI_NAME[s.backend ?? ""] ?? ""} ${s.model ?? this.view?.model ?? ""}`}>${model}</span>` : nothing}
            ${s.nodeName ? html`<span class="node">${s.nodeName}</span>` : nothing}
            ${where ? html`<span class="where" title=${s.cwd ?? where}>${icons.folder}<b>${where}</b></span>` : nothing}
          </div>
        </header>
        ${showReason ? html`<div class="why" data-s=${s.state}><span>${s.reason}</span></div>` : nothing}
        <div class="body">
          <div class="feed" tabindex="0" role="log" aria-live="off" aria-label=${`Output of ${s.label}`} @scroll=${this.onScroll}>${this.renderOutput()}</div>
          ${this.behind ? html`<button class="latest" @click=${() => this.toLatest()}>Jump to latest</button>` : nothing}
        </div>
        ${this.menu ? this.renderMenu(running) : nothing}
        ${this.note ? html`<div class="note ${this.note.bad ? "bad" : ""}" role="status">${this.note.text}</div>` : nothing}
        ${this.composing && running
          ? html`<div class="dock"><div class="row">
              <textarea rows="1" aria-label="Message" placeholder="Tell this agent something…" .value=${this.draft} @input=${(e: Event) => (this.draft = (e.target as HTMLTextAreaElement).value)}></textarea>
              <button class="btn go" ?disabled=${this.busy || !this.draft.trim()} @click=${() => this.send()}>${this.busy ? "Sending…" : "Send"}</button>
            </div></div>`
          : nothing}
        ${this.confirming && running
          ? html`<div class="dock" role="alertdialog" aria-label="Stop this run"><p>Stop this run? Files it already changed stay as they are.</p><div class="row">
              <button class="btn danger" ?disabled=${this.busy} @click=${() => this.stop()}>${this.busy ? "Stopping…" : "Stop run"}</button>
              <button class="btn keep" @click=${() => (this.confirming = false)}>Keep running</button>
            </div></div>`
          : nothing}
      </article>`;
  }

  private renderMenu(running: boolean) {
    const s = this.session;
    const item = (icon: unknown, label: string, act: () => void, cls = "") =>
      html`<button role="menuitem" class=${cls} @click=${act}>${icon}${label}</button>`;
    return html`<div class="menu" role="menu">
      ${s.runId ? item(icons.activity, "Run details", () => this.fire("details")) : nothing}
      ${s.taskId && !s.nodeId ? item(icons.kanban, "Open task", () => this.fire("task")) : nothing}
      ${s.group === "subagent" && !s.nodeId ? item(icons.globe, "Show on mesh map", () => this.fire("mesh")) : nothing}
      ${s.source === "log" ? item(promptIcon, this.rawOn ? "Readable view" : "Raw output", () => this.toggleRaw()) : nothing}
      ${running && s.terminalId && !s.nodeId ? item(promptIcon, "Take over in a terminal", () => this.fire("attach")) : nothing}
      ${s.cwd ? item(icons.copy, "Copy folder path", () => { this.menu = false; void navigator.clipboard?.writeText(s.cwd!).then(() => this.say("Copied"), () => this.say("Your browser blocked copying.", true)); }) : nothing}
      ${running && s.runId ? item(stopIcon, "Stop run", () => { this.menu = false; this.composing = false; this.confirming = true; }, "stop") : nothing}
    </div>`;
  }

  private renderOutput() {
    const s = this.session;
    if (this.rawOn)
      return this.raw === null ? this.loading("Reading the raw output") : html`<pre class="raw">${this.raw || "Nothing written yet."}</pre>`;
    if (s.source === "none")
      return html`<div class="blank">${promptIcon}<div>${s.group === "subagent" ? "This run's output isn't recorded, so there is nothing to show live." : "This session can't be viewed from here."}</div></div>`;
    const v = this.view;
    if (!v) return this.loading("Opening live output");
    if (v.screen !== undefined) {
      if (!v.screen.trim()) return html`<div class="blank">${promptIcon}<div>Nothing on screen yet.</div></div>`;
      return html`<pre class="screen">${ansiSpans(v.screen).map((p) =>
        p.fg || p.bg || p.bold || p.dim || p.italic || p.underline
          ? html`<span style=${`${p.fg ? `color:${p.fg};` : ""}${p.bg ? `background:${p.bg};` : ""}${p.bold ? "font-weight:700;" : ""}${p.dim ? "opacity:.65;" : ""}${p.italic ? "font-style:italic;" : ""}${p.underline ? "text-decoration:underline;" : ""}`}>${p.text}</span>`
          : p.text)}</pre>`;
    }
    if (v.items.length === 0)
      return s.finished
        ? html`<div class="blank">${promptIcon}<div>This run ended without any output.</div></div>`
        : this.loading("Started. Waiting for its first step");
    const items = this.full ? v.items : v.items.slice(-TILE_ITEMS);
    return items.map((i, at) => this.renderItem(i, at === items.length - 1));
  }

  private loading(text: string) {
    return html`<div class="blank"><div class="bar"><i></i></div><div>${text}…</div></div>`;
  }

  private renderItem(i: ActivityItem, last: boolean) {
    const over = this.session.finished;
    switch (i.kind) {
      case "message":
        return html`<div class="it msg">${i.text}</div>`;
      case "tool": {
        const running = i.status === "running" && !over;
        return html`<div class="it">
          <div class="tool">
            ${i.group === "run" ? promptIcon : (TOOL_ICON[i.group ?? "tool"] ?? icons.plug)}
            <span class="n">${i.tool}</span><code title=${i.text ?? ""}>${i.text}</code>
            <span class="end num">
              ${i.added ? html`<span class="add">+${i.added}</span>` : nothing}${i.removed ? html`<span class="del">−${i.removed}</span>` : nothing}
              ${running && i.elapsed ? formatElapsed(i.elapsed * 1000) : nothing}
              ${running ? html`<i class="spin" role="img" aria-label="Running"></i>` : i.status === "error" ? html`<span class="bad">failed</span>` : nothing}
            </span>
          </div>
          ${i.output ? html`<pre class="tool-out ${i.status === "error" ? "bad" : ""}">${i.output}</pre>` : nothing}
        </div>`;
      }
      case "thinking":
        if (!i.text && !last) return nothing;
        return html`<div class="it think">${i.text || "Thinking…"}</div>`;
      case "output":
        return html`<pre class="it" style="margin-left:0">${i.text}</pre>`;
      case "error":
        return html`<div class="it err">${i.text}</div>`;
      default:
        return html`<div class="it divide">${i.text}</div>`;
    }
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "live-session-tile": LiveSessionTile;
  }
}
