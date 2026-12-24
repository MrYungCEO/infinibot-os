/**
 * <live-sessions-grid>: every running subagent as a live tile, then the runs
 * that just ended, then tmux sessions InfiniBot did not start. Only tiles on
 * screen stream.
 */

import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { ref } from "lit/directives/ref.js";

import type { GatewayBrowserClient } from "../gateway";
import { CLI_NAME, STATE_LABEL, formatAgo, formatElapsed, liveSessions, type LiveSession } from "../controllers/live-sessions";
import { icons } from "../icons";
import "./live-session-tile";

/** Columns (of 6) a tile takes, so the last row is always full: 5 → 3+2, 7 → 3+2+2. */
export function tileSpan(index: number, count: number): 2 | 3 | 6 {
  if (count === 1) return 6;
  if (count === 3) return 2;
  if (count <= 4) return 3;
  const wide = count % 3 === 1 ? 4 : count % 3 === 2 ? 2 : 0;
  return index >= count - wide ? 3 : 2;
}

@customElement("live-sessions-grid")
export class LiveSessionsGrid extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property({ attribute: false }) nodeId: string | null = null;
  /** "all" also lists other tmux sessions. */
  @property({ type: Boolean }) others = false;
  /** Shares the page with the terminals grid: shorter, scrolls on its own. */
  @property({ type: Boolean, reflect: true }) shared = false;

  @state() private visible = new Set<string>();
  @state() private fullId: string | null = null;
  @state() private openOther: string | null = null;
  @state() private openFinished: string | null = null;
  private off: (() => void) | null = null;
  private io: IntersectionObserver | null = null;
  private clock: ReturnType<typeof setInterval> | null = null;

  static override styles = css`
    :host { display: block; height: 100%; min-height: 0; overflow: auto; overscroll-behavior: contain; color: var(--tg-fg, #f4f4f5); font-family: Inter, system-ui, sans-serif; scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.25) transparent; }
    * { box-sizing: border-box; }
    .wrap { display: flex; flex-direction: column; gap: 14px; min-height: 100%; padding: 4px; container-type: inline-size; }
    /* Room to scroll the last rows clear of the app's floating buttons. */
    .wrap.rows-last { padding-bottom: 76px; }
    .grid { display: grid; gap: var(--tg-gutter, 8px); grid-template-columns: repeat(6, minmax(0, 1fr)); grid-auto-rows: minmax(var(--row, 300px), 1fr); flex: 1 0 auto; }
    /* The tile fills its cell and never stretches the row with its output. */
    .cell { position: relative; min-height: 0; } .cell > * { position: absolute; inset: 0; }
    .grid.few { --row: min(430px, 60vh); }
    .grid > * { grid-column: span var(--span, 3); }
    @container (max-width: 1180px) { .grid > * { grid-column: span 3; } .grid > :last-child:nth-child(odd) { grid-column: span 6; } }
    @container (max-width: 720px) { .grid > *, .grid > :last-child:nth-child(odd) { grid-column: span 6; } .grid { --row: 320px !important; } }
    :host([shared]) .grid { --row: 260px; }
    h3 { margin: 0 6px 7px; font-size: 12.5px; line-height: 18px; font-weight: 600; color: var(--lg-heading, var(--tg-fg)); text-shadow: var(--tg-text-shadow); }
    h3 small { font: inherit; font-weight: 450; color: var(--lg-heading-2, var(--tg-fg-2)); margin-left: 6px; }
    .rows { display: grid; gap: 6px; }
    .row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; gap: 11px; align-items: center; width: 100%; min-height: 44px; padding: 6px 13px; border: 0; border-radius: 13px; color: inherit; font: inherit; font-size: 13px; line-height: 18px; text-align: left; cursor: pointer; background: var(--tg-chrome, rgba(30, 31, 38, 0.6)); backdrop-filter: var(--tg-chrome-blur); -webkit-backdrop-filter: var(--tg-chrome-blur); box-shadow: var(--tg-rim); }
    /* Keep the verdict and time clear of the app's floating buttons at the right edge. */
    @container (min-width: 721px) { .row { padding-right: 84px; } }
    .row:hover { background: var(--tg-sheen), rgba(52, 54, 64, 0.65); }
    .row:focus-visible, .act:focus-visible { outline: 2px solid var(--tg-gold, #fbbf24); outline-offset: 2px; }
    .row ib-provider-logo { --sob-fg: #fff; }
    .row b { font-weight: 550; display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .row i { font-style: normal; font-size: 12px; color: var(--tg-fg-2); display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .verdict { font-weight: 600; font-size: 12px; }
    .verdict[data-s="verified"] { color: #86efac; } .verdict[data-s="failed"] { color: #fca5a5; } .verdict[data-s="unverified"] { color: #fcd34d; }
    .when { font-size: 12px; color: var(--tg-fg-2); font-variant-numeric: tabular-nums; }
    @container (max-width: 480px) { .row .when { display: none; } }
    .peek { height: 380px; margin-top: 6px; }
    .blank { flex: 1; display: grid; place-content: center; justify-items: center; gap: 7px; text-align: center; padding: 36px 20px; min-height: 220px; }
    :host([shared]) .blank { min-height: 120px; padding: 14px; }
    .blank .ico { width: 46px; height: 46px; display: grid; place-items: center; border-radius: 15px; background: var(--tg-chrome); box-shadow: var(--tg-rim); margin-bottom: 4px; }
    .blank .ico svg { width: 21px; height: 21px; }
    .blank strong { font-size: 15px; line-height: 21px; color: var(--lg-heading, inherit); } .blank p { margin: 0; max-width: 44ch; font-size: 13px; line-height: 19px; color: var(--lg-heading-2, var(--tg-fg-2)); }
    .act { margin-top: 8px; min-height: 36px; padding: 0 16px; border-radius: 999px; border: 1px solid rgba(255, 255, 255, 0.2); background: rgba(255, 255, 255, 0.1); color: inherit; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; }
    .off { display: flex; align-items: center; gap: 9px; padding: 8px 14px; border-radius: 13px; font-size: 13px; line-height: 18px; background: rgba(60, 42, 10, 0.88); color: #fde68a; }
    .sk { border-radius: var(--tg-radius, 16px); background: var(--tg-chrome); box-shadow: var(--tg-rim); animation: dim 1.5s ease-in-out infinite alternate; }
    @keyframes dim { to { opacity: 0.55; } }
    @media (prefers-reduced-motion: reduce) { .sk { animation: none; } }
    dialog { width: min(1180px, calc(100vw - 48px)); height: min(880px, calc(100dvh - 48px)); max-width: none; max-height: none; padding: 0; border: 0; background: transparent; color: inherit; overflow: visible; }
    dialog::backdrop { background: rgba(0, 0, 0, 0.62); }
    @media (max-width: 720px) { dialog { width: 100vw; height: 100dvh; margin: 0; } dialog live-session-tile { --tg-radius: 0px; } }
  `;

  override connectedCallback(): void {
    super.connectedCallback();
    liveSessions.attach(this.client);
    this.off = liveSessions.subscribe(() => this.requestUpdate());
    this.clock = setInterval(() => {
      if (!document.hidden) this.tickTiles();
    }, 1000);
    this.io = new IntersectionObserver((seen) => {
      const next = new Set(this.visible);
      for (const e of seen) {
        const id = (e.target as HTMLElement).dataset.id!;
        if (e.isIntersecting) next.add(id);
        else next.delete(id);
      }
      this.visible = next;
    }, { rootMargin: "80px" });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    this.io?.disconnect();
    if (this.clock) clearInterval(this.clock);
    this.off = this.io = this.clock = null;
  }

  override willUpdate(changed: PropertyValues): void {
    if (changed.has("client")) liveSessions.attach(this.client);
  }

  override updated(): void {
    const d = this.renderRoot.querySelector("dialog");
    if (d && !d.open) d.showModal();
  }

  /** Elapsed times move without re-rendering the whole grid. */
  private tickTiles(): void {
    this.renderRoot.querySelectorAll("live-session-tile").forEach((t) => {
      if (!t.paused) t.requestUpdate();
    });
  }

  private seen = new WeakSet<Element>();
  private observe = (el?: Element) => {
    if (!el || this.seen.has(el)) return;
    this.seen.add(el);
    this.io?.observe(el);
  };

  private onAction = (e: CustomEvent<{ action: string; session: LiveSession }>) => {
    const { action, session } = e.detail;
    if (action !== "full" && action !== "close") return; // the page opens the rest
    e.stopPropagation();
    this.fullId = action === "full" ? session.id : null;
  };

  override render() {
    const store = liveSessions;
    const running = store.list("subagent", { finished: false, nodeId: this.nodeId });
    const finished = store.list("subagent", { finished: true, nodeId: this.nodeId });
    const others = this.others ? store.list("other", { nodeId: this.nodeId }) : [];
    const full = this.fullId ? store.entries.get(this.fullId) : undefined;
    return html`<div class="wrap ${finished.length || others.length ? "rows-last" : ""}" @live-session-action=${this.onAction}>
      ${store.status === "offline" ? html`<div class="off" role="status">${icons.radio}<span>${store.entries.size ? "Not connected. This is the last known state; it updates by itself when the connection is back." : "Not connected to your InfiniBot. Trying again…"}</span></div>` : nothing}
      ${store.status === "unsupported"
        ? this.blank("Update InfiniBot to see live subagents", "The InfiniBot you are connected to is older than this page. Update and restart it.")
        : store.status === "loading"
          ? html`<div class="grid" aria-busy="true" aria-label="Loading">${[0, 1, 2, 3].map(() => html`<div class="sk"></div>`)}</div>`
          : running.length
            ? html`<div class="grid ${running.length <= 2 ? "few" : ""}" >
                ${repeat(running, (s) => s.id, (s, i) => html`<div class="cell" style=${`--span:${tileSpan(i, running.length)}`} data-id=${s.id} ${ref(this.observe)}><live-session-tile .session=${s} .paused=${!this.visible.has(s.id) || this.fullId === s.id}></live-session-tile></div>`)}
              </div>`
            : store.status === "ready" || finished.length
              ? this.blank("No subagents running", "When an agent starts Claude Code, Codex, OpenCode, Gemini or Grok, its work shows up here live.")
              : nothing}
      ${finished.length
        ? html`<section aria-label="Finished runs"><h3>Finished<small>${finished.length}, shown for a few minutes</small></h3><div class="rows">
            ${repeat(finished, (s) => s.id, (s) => this.renderRow(s, this.openFinished === s.id, () => (this.openFinished = this.openFinished === s.id ? null : s.id)))}
          </div></section>`
        : nothing}
      ${others.length
        ? html`<section aria-label="Other tmux sessions"><h3>Other tmux sessions<small>not started by InfiniBot, view only</small></h3><div class="rows">
            ${repeat(others, (s) => s.id, (s) => this.renderRow(s, this.openOther === s.id, () => (this.openOther = this.openOther === s.id ? null : s.id)))}
          </div></section>`
        : nothing}
      ${full ? html`<dialog aria-label=${full.label} @close=${() => (this.fullId = null)} @click=${(e: Event) => { if ((e.target as HTMLElement).tagName === "DIALOG") this.fullId = null; }}><live-session-tile full .session=${full}></live-session-tile></dialog>` : nothing}
    </div>`;
  }

  private renderRow(s: LiveSession, open: boolean, toggle: () => void) {
    const now = liveSessions.now();
    const sub = s.group === "subagent" ? (s.reason && s.state !== "verified" ? s.reason : [CLI_NAME[s.backend ?? ""], s.branch].filter(Boolean).join(" · ")) : s.cwd;
    return html`<div>
      <button class="row" aria-expanded=${open ? "true" : "false"} @click=${toggle}>
        <ib-provider-logo .provider=${s.backend ?? ""} .letters=${s.backend ? "" : ">_"} .label=${s.label} .size=${24}></ib-provider-logo>
        <span style="min-width:0"><b>${s.label}</b><i title=${sub ?? ""}>${sub}</i></span>
        ${s.group === "subagent" ? html`<span class="verdict" data-s=${s.state}>${STATE_LABEL[s.state]}</span>` : html`<span class="when">${s.attached ? "In use" : ""}</span>`}
        <span class="when">${s.endedAt ? `${s.startedAt ? `${formatElapsed(s.endedAt - s.startedAt)} · ` : ""}${formatAgo(now - s.endedAt)}` : s.lastActivityAt ? formatAgo(now - s.lastActivityAt) : ""}</span>
      </button>
      ${open ? html`<div class="peek"><live-session-tile .session=${s}></live-session-tile></div>` : nothing}
    </div>`;
  }

  private blank(title: string, text: string) {
    return html`<div class="blank"><div class="ico">${icons.users}</div><strong>${title}</strong><p>${text}</p></div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "live-sessions-grid": LiveSessionsGrid;
  }
}
