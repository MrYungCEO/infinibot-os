/**
 * Workspace › Live — follow a UI Forge run (or an imported Workspace timeline)
 * as it happens: streaming human-readable agent log, per-area score chart over
 * rounds, the latest screenshots with slot boxes, a round-to-round diff slider
 * and the live build.
 *
 * Data: workspace.forge.snapshot once, then workspace.forge.subscribe →
 * 'workspace.forge.update' deltas pushed by the gateway (~1.5 s signature poll).
 */
import { LitElement, css, html, nothing, svg, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";

import {
  applyForgeUpdate,
  buildProgress,
  FORGE_UPDATE_EVENT,
  forgeSrc,
  phaseLabel,
  overlayGaps,
  overlayItems,
  type ForgeOverlay as Overlay,
  type ForgeLine,
  type ForgeRound,
  type ForgeSnapshot,
  type ForgeUpdate,
} from "../controllers/workspace-forge.js";
import type { GatewayBrowserClient, GatewayEventFrame } from "../gateway.js";
import { icons } from "../icons.js";
import { forgeBaseStyles } from "./workspace-forge-styles.js";

type Width = "1440" | "390";
type ShotKind = "viewport" | "full";
type Tab = "screens" | "compare" | "build";


const AREA_COLORS: Record<string, string> = {
  premium: "#f2c94c",
  depth: "#7aa2ff",
  motion: "#ff7eb6",
  spacing: "#5ee0c1",
  typography: "#b98cff",
  consistency: "#ffa94d",
  mobile: "#4fd1ff",
  media: "#9be15d",
  reference: "#ff8a80",
};

const ROLE_LABEL: Record<string, string> = {
  planner: "Planner",
  coder: "Coder",
  fixer: "Fixer",
  judge: "Judge",
  repair: "Repair",
  system: "System",
};

const fmtTime = (at?: string) => {
  if (!at) return "";
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
};

const roleOf = (l: ForgeLine) => (l.role && ROLE_LABEL[l.role] ? l.role : "system");

/** Rounds that have at least one screenshot for this page/width. */
function shotRounds(snap: ForgeSnapshot, page: string, width: Width): ForgeRound[] {
  return snap.rounds.filter((r) => r.shots?.[page]?.[width]?.viewport || r.shots?.[page]?.[width]?.full);
}

/** Open/closed state of the collapsible panels; both start collapsed. */
const PANEL_KEY = "ib.forge.live.panels.v1";
type PanelId = "header" | "scores";
function loadPanels(): Record<PanelId, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(PANEL_KEY) ?? "{}") as Partial<Record<PanelId, boolean>>;
    return { header: v.header === true, scores: v.scores === true };
  } catch {
    return { header: false, scores: false };
  }
}

@customElement("ib-ws-forge-live")
export class WsForgeLive extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property() runId = "";
  @property() ticket: string | null = null;

  @state() private snap: ForgeSnapshot | null = null;
  @state() private loading = false;
  @state() private error: string | null = null;
  @state() private paused = false;
  @state() private unseen = 0;
  /** null = automatic: the growing page while sections are being written, screenshots afterwards. */
  @state() private pickedTab: Tab | null = null;
  @state() private shownBuild = ""; // build on screen; the next one loads behind it and swaps in
  private followedStem = "";

  private get tab(): Tab {
    return this.pickedTab ?? (this.snap?.phase === "slots" && this.snap.buildUrl ? "build" : "screens");
  }
  @state() private page = "";
  @state() private width: Width = "1440";
  @state() private kind: ShotKind = "viewport";
  @state() private overlay: Overlay = "sections";
  @state() private shotRound: number | null = null; // null = follow latest
  @state() private roundA: number | null = null;
  @state() private roundB: number | null = null;
  @state() private divider = 50;
  @state() private blend = false;
  @state() private hiddenAreas = new Set<string>();
  @state() private lastPushAt = 0;
  @state() private imgH: Record<string, number> = {};
  @state() private open = loadPanels();
  @state() private chartW = 640;

  private unsubEvents: (() => void) | null = null;
  private resubTimer: ReturnType<typeof setInterval> | null = null;
  private subscribedRun = "";
  private stickToBottom = true;

  static styles = [
    forgeBaseStyles,
    css`
      :host { height: 100%; }
      .live {
        height: 100%;
        min-height: 0;
        display: grid;
        grid-template-columns: minmax(330px, 410px) minmax(0, 1fr);
        grid-template-rows: auto minmax(0, 1fr);
        gap: 9px;
      }
      .hdr {
        grid-column: 1 / -1;
        flex-direction: row;
        align-items: center;
        gap: 9px;
        padding: 10px 12px;
        flex-wrap: wrap;
      }
      .hdr--min { min-height: 38px; padding: 3px 5px 3px 12px; gap: 10px; flex-wrap: nowrap; }
      .hdr--min strong { min-width: 0; font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .hdr--min .best b { font-size: 15px; }
      .kv { display: inline-flex; align-items: baseline; gap: 4px; font-size: 10.5px; color: var(--fx-dim); white-space: nowrap; }
      .kv b { color: var(--fx-fg); font-size: 12px; font-variant-numeric: tabular-nums; }
      .kv .up { color: var(--fx-green); }
      .kv .down { color: var(--fx-red); }
      .scores-head { min-height: 38px; padding: 3px 5px 3px 11px; flex-wrap: nowrap; gap: 12px; }
      .scores--min .scores-head { border-bottom: 0; }
      .scores-head .fx-eyebrow { white-space: nowrap; }
      .spark { width: 120px; height: 22px; flex: none; overflow: visible; }
      .tog { width: 30px; height: 30px; flex: none; display: grid; place-items: center; padding: 0; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--fx-dim); cursor: pointer; }
      .tog:hover { color: var(--fx-gold); border-color: var(--fx-stroke); background: rgba(255, 255, 255, 0.03); }
      .tog:focus-visible { outline: 2px solid var(--fx-gold); outline-offset: 1px; }
      .tog svg { width: 15px; height: 15px; transition: transform 0.2s ease; }
      .tog[aria-expanded="true"] svg { transform: rotate(180deg); }
      .hdr-title { min-width: 0; display: flex; flex-direction: column; gap: 3px; margin-right: 4px; }
      .hdr-title strong { font-size: 15px; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 46vw; }
      .hdr-title span { font-size: 10px; color: var(--fx-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 46vw; }
      .best { display: inline-flex; align-items: baseline; gap: 5px; padding: 0 4px; }
      .best b { font-size: 20px; color: var(--fx-gold); text-shadow: 0 0 18px color-mix(in srgb, var(--fx-gold) 45%, transparent); font-variant-numeric: tabular-nums; }
      .best small { font-size: 9.5px; color: var(--fx-dim); letter-spacing: 0.08em; text-transform: uppercase; }

      /* log */
      .log-panel { grid-row: 2; }
      .log { flex: 1; min-height: 0; overflow-y: auto; padding: 6px 0 10px; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.12) transparent; }
      .ln { position: relative; display: grid; grid-template-columns: 54px 1fr; gap: 2px 8px; padding: 6px 12px 6px 14px; border-left: 2px solid transparent; }
      .ln:hover { background: rgba(255, 255, 255, 0.025); }
      .ln time { font: 500 9.5px/1.6 var(--mono, ui-monospace, monospace); color: var(--fx-faint); font-variant-numeric: tabular-nums; }
      .ln-text { font-size: 11.8px; line-height: 1.45; color: color-mix(in srgb, var(--fx-fg) 90%, transparent); min-width: 0; overflow-wrap: anywhere; }
      .ln-role { display: inline-block; margin-right: 6px; padding: 1px 6px; border-radius: 5px; font-size: 8.5px; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase; vertical-align: 1px; background: color-mix(in srgb, var(--rc) 14%, transparent); color: var(--rc); border: 1px solid color-mix(in srgb, var(--rc) 30%, transparent); }
      .ln-detail { grid-column: 2; font-size: 10.5px; line-height: 1.45; color: var(--fx-dim); overflow-wrap: anywhere; }
      .ln[data-role="planner"] { --rc: #b98cff; }
      .ln[data-role="coder"] { --rc: #7aa2ff; }
      .ln[data-role="fixer"] { --rc: #ffa94d; }
      .ln[data-role="judge"] { --rc: #f2c94c; }
      .ln[data-role="repair"] { --rc: #5ee0c1; }
      .ln[data-role="system"] { --rc: #a5adb8; }
      .ln[data-kind="reject"], .ln[data-kind="error"] { border-left-color: var(--fx-red); background: linear-gradient(90deg, rgba(255, 107, 125, 0.09), transparent 70%); }
      .ln[data-kind="rollback"] { border-left-color: var(--fx-red); background: linear-gradient(90deg, rgba(255, 107, 125, 0.14), transparent 80%); }
      .ln[data-kind="rollback"] .ln-text { color: #ffc2ca; font-weight: 700; }
      .ln[data-kind="best"] { border-left-color: var(--fx-gold); background: linear-gradient(90deg, color-mix(in srgb, var(--fx-gold) 12%, transparent), transparent 75%); }
      .ln[data-kind="best"] .ln-text { color: #ffe7a3; font-weight: 700; }
      .ln[data-kind="warn"] { border-left-color: #ffa94d; }
      .ln[data-kind="score"] .ln-text { font-weight: 650; }
      .ln-live { display: inline-block; width: 6px; height: 6px; margin-left: 6px; border-radius: 50%; background: var(--fx-green); vertical-align: 1px; animation: fx-pulse 1.6s ease-out infinite; }
      .ln-new { animation: ln-in 0.5s ease-out; }
      @keyframes ln-in { from { opacity: 0; transform: translateY(5px); background: color-mix(in srgb, var(--fx-gold) 10%, transparent); } }
      .jump {
        position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%);
        display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px;
        border-radius: 999px; border: 1px solid var(--fx-stroke-strong); background: var(--fx-glass-3);
        color: var(--fx-gold); font-size: 10.5px; font-weight: 800; cursor: pointer; box-shadow: var(--fx-elev-2);
        backdrop-filter: blur(14px);
      }
      .jump svg { width: 12px; height: 12px; }

      /* right column */
      .right { grid-row: 2; min-height: 0; display: grid; grid-template-rows: auto minmax(0, 1fr); gap: 9px; }
      .chart-wrap { padding: 6px 10px 8px; }
      .chart { width: 100%; height: 190px; display: block; overflow: visible; }
      .legend { display: flex; flex-wrap: wrap; gap: 5px; padding: 4px 10px 10px; }
      .legend button { display: inline-flex; align-items: center; gap: 5px; height: 21px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--fx-stroke); background: transparent; color: var(--fx-dim); font-size: 9.5px; font-weight: 700; cursor: pointer; }
      .legend button i { width: 9px; height: 3px; border-radius: 2px; background: var(--c); }
      .legend button.off { opacity: 0.38; }
      .legend .key { display: inline-flex; align-items: center; gap: 5px; font-size: 9.5px; color: var(--fx-faint); margin-left: auto; }
      .legend .key svg { width: 22px; height: 6px; }

      .stage { flex: 1; min-height: 0; overflow: auto; position: relative; background:
        radial-gradient(circle at 50% 0%, color-mix(in srgb, var(--fx-gold) 6%, transparent), transparent 45%),
        color-mix(in srgb, var(--g-bg, #070707) 94%, #000); padding: 14px; }
      .frame { position: relative; margin: 0 auto; border-radius: 12px; overflow: hidden; border: 1px solid rgba(255, 255, 255, 0.1); box-shadow: 0 28px 80px rgba(0, 0, 0, 0.58), 0 0 0 5px rgba(255, 255, 255, 0.015); background: #0b0b0b; }
      .frame[data-w="390"] { max-width: 390px; }
      .frame img { display: block; width: 100%; height: auto; }
      .boxes { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
      .boxes rect { fill: rgba(61, 255, 197, 0.035); stroke: var(--fx-neon); stroke-width: 1.4; vector-effect: non-scaling-stroke; filter: drop-shadow(0 0 3px rgba(61, 255, 197, 0.7)); }
      .boxes rect.fixed { stroke: #ff7eb6; stroke-dasharray: 5 4; fill: rgba(255, 126, 182, 0.03); }
      .boxes rect.l1 { fill: none; stroke: var(--c); stroke-width: 1.1; filter: drop-shadow(0 0 2px color-mix(in srgb, var(--c) 70%, transparent)); }
      .boxes rect.l2 { fill: none; stroke: var(--c); stroke-width: 0.9; stroke-opacity: 0.75; stroke-dasharray: 3 3; filter: none; }
      .boxes text.l1, .boxes text.l2 { fill: var(--c); font-weight: 650; }
      .boxes text.l2 { opacity: 0.85; }
      .boxes .tick { fill: none; stroke: var(--c); stroke-width: 2.2; vector-effect: non-scaling-stroke; }
      .boxes .xh, .boxes .base { fill: none; stroke: var(--c); stroke-width: 0.9; vector-effect: non-scaling-stroke; opacity: 0.6; }
      .boxes .base { stroke-dasharray: 1 3; opacity: 0.45; }
      .boxes .conf { fill: currentColor; opacity: 0.6; font-weight: 500; }
      .boxes text.l1 .conf, .boxes text.l2 .conf { fill: var(--c); }
      .boxes .gap path { fill: none; stroke: #e6e6e6; stroke-width: 1; vector-effect: non-scaling-stroke; opacity: 0.8; }
      .boxes .gap text { fill: #e6e6e6; font-family: var(--mono, ui-monospace, monospace); paint-order: stroke; stroke: rgba(0, 0, 0, 0.85); stroke-width: 3px; }
      /* detector-style snap-in: nested boxes lock on in a stagger; changed ones keep pulsing */
      .boxes .nest, .boxes .gap { animation: ovl-snap 420ms cubic-bezier(0.2, 0.9, 0.25, 1) both; transform-box: fill-box; transform-origin: center; }
      .boxes .nest.chg rect { fill: color-mix(in srgb, var(--c) 18%, transparent); stroke-width: 1.8; animation: ovl-flash 1.1s ease-in-out 3; }
      @keyframes ovl-snap { 0% { opacity: 0; transform: scale(1.18); } 60% { opacity: 1; } 100% { opacity: 1; transform: scale(1); } }
      @keyframes ovl-flash { 50% { fill: color-mix(in srgb, var(--c) 40%, transparent); stroke-width: 2.6; } }
      @media (prefers-reduced-motion: reduce) { .boxes .nest, .boxes .gap, .boxes .nest.chg rect { animation: none; } }
      .boxes text { fill: #c9fff0; font-family: var(--mono, ui-monospace, monospace); font-weight: 700; paint-order: stroke; stroke: rgba(0, 0, 0, 0.85); stroke-width: 3px; }
      .shot-meta { display: flex; gap: 8px; align-items: center; justify-content: center; padding: 9px 0 0; font-size: 10px; color: var(--fx-dim); flex-wrap: wrap; }
      .shot-meta b { color: var(--fx-fg); }
      .decision { padding: 1px 7px; border-radius: 999px; font-size: 9px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; border: 1px solid var(--fx-stroke); }
      .decision[data-d="rollback"] { color: #ffb3bd; border-color: rgba(255, 107, 125, 0.45); background: rgba(255, 107, 125, 0.08); }
      .decision[data-d="keep-best"] { color: #ffe7a3; border-color: color-mix(in srgb, var(--fx-gold) 50%, transparent); background: color-mix(in srgb, var(--fx-gold) 10%, transparent); }

      /* compare */
      .cmp { position: relative; user-select: none; touch-action: none; cursor: ew-resize; }
      .cmp img { display: block; width: 100%; height: auto; pointer-events: none; }
      .cmp .top { position: absolute; inset: 0; }
      .cmp .top img { height: 100%; object-fit: cover; object-position: top; }
      .cmp.blend .top { clip-path: none !important; mix-blend-mode: difference; }
      .cmp .bar { position: absolute; top: 0; bottom: 0; width: 2px; margin-left: -1px; background: var(--fx-gold); box-shadow: 0 0 16px color-mix(in srgb, var(--fx-gold) 80%, transparent); }
      .cmp .knob { position: absolute; top: 50%; left: 50%; width: 30px; height: 30px; margin: -15px 0 0 -15px; border-radius: 50%; display: grid; place-items: center; background: var(--fx-glass-3); border: 1px solid var(--fx-gold); color: var(--fx-gold); box-shadow: var(--fx-glow); }
      .cmp .knob svg { width: 14px; height: 14px; }
      .cmp .tag { position: absolute; top: 10px; padding: 3px 8px; border-radius: 7px; font-size: 10px; font-weight: 800; background: rgba(0, 0, 0, 0.66); border: 1px solid var(--fx-stroke-strong); color: var(--fx-gold); backdrop-filter: blur(8px); }
      .cmp .tag.a { left: 10px; }
      .cmp .tag.b { right: 10px; }

      .build { width: 100%; height: 100%; min-height: 420px; border: 0; background: #fff; display: block; }
      .build-frame { height: 100%; min-height: 420px; position: relative; }
      .build--next { position: absolute; inset: 0; opacity: 0; pointer-events: none; }
      .building { display: flex; align-items: center; gap: 10px; padding: 8px 12px; font-size: 12px; color: var(--fx-fg); }
      .building-bar { flex: 1; min-width: 40px; height: 4px; border-radius: 4px; background: rgba(255,255,255,.1); overflow: hidden; }
      .building-bar i { display: block; height: 100%; border-radius: 4px; background: #f2c94c; transition: width .5s ease; }
      .build-col { height: 100%; min-height: 0; display: flex; flex-direction: column; }
      .build-col .stage { flex: 1; min-height: 0; }

      .tools { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .toggle { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px; border-radius: 8px; border: 1px solid var(--fx-stroke); background: transparent; color: var(--fx-dim); font-size: 10.5px; font-weight: 700; cursor: pointer; }
      .toggle.on { color: var(--fx-neon); border-color: rgba(61, 255, 197, 0.45); background: rgba(61, 255, 197, 0.07); }
      .toggle svg { width: 13px; height: 13px; }

      @media (max-width: 1100px) {
        .live { grid-template-columns: minmax(280px, 330px) minmax(0, 1fr); }
      }
      @media (max-width: 760px) {
        :host { height: auto; }
        .live { display: flex; flex-direction: column; height: auto; }
        .hdr-title strong, .hdr-title span { max-width: 78vw; }
        .right { display: flex; flex-direction: column; order: 2; }
        .log-panel { order: 3; height: 460px; }
        .shots-panel { min-height: 520px; }
        .stage { padding: 8px; max-height: 70vh; }
        .chart { height: 160px; }
        .hide-sm { display: none; }
        .spark { width: 64px; }
        .tog { width: 44px; height: 44px; }
      }
    `,
  ];

  connectedCallback(): void {
    super.connectedCallback();
    this.resubTimer = setInterval(() => void this.resubscribe(), 15_000);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.resubTimer) clearInterval(this.resubTimer);
    this.resubTimer = null;
    this.chartObserver?.disconnect();
    this.observedChart = null;
    this.teardown();
  }

  protected willUpdate(changed: PropertyValues<this>): void {
    if ((changed.has("runId") || changed.has("client")) && this.client && this.runId && this.runId !== this.subscribedRun) {
      void this.attach();
    }
  }

  private togglePanel(id: PanelId): void {
    this.open = { ...this.open, [id]: !this.open[id] };
    try {
      localStorage.setItem(PANEL_KEY, JSON.stringify(this.open));
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  }

  private renderToggle(id: PanelId, label: string): TemplateResult {
    const open = this.open[id];
    const text = `${open ? "Collapse" : "Expand"} ${label}`;
    return html`<button class="tog" aria-expanded=${open ? "true" : "false"} aria-label=${text} title=${text} data-testid="forge-toggle-${id}" @click=${() => this.togglePanel(id)}>${icons.chevronDown}</button>`;
  }

  private chartObserver: ResizeObserver | null = null;
  private observedChart: Element | null = null;
  /** Draw the chart at its real pixel width so labels and dots aren't stretched. */
  private observeChart(): void {
    const el = this.renderRoot.querySelector(".chart");
    if (el === this.observedChart) return;
    this.chartObserver?.disconnect();
    this.observedChart = el;
    if (!el) return;
    this.chartObserver ??= new ResizeObserver((entries) => {
      const w = Math.round(entries.at(-1)?.contentRect.width ?? 0);
      if (w > 0 && w !== this.chartW) this.chartW = w;
    });
    this.chartObserver.observe(el);
  }

  protected updated(): void {
    this.observeChart();
    if (this.stickToBottom) {
      const log = this.renderRoot.querySelector<HTMLElement>(".log");
      if (log) log.scrollTop = log.scrollHeight;
    }
  }

  private teardown(): void {
    this.unsubEvents?.();
    this.unsubEvents = null;
    if (this.subscribedRun && this.client) {
      void this.client.request("workspace.forge.unsubscribe", { runId: this.subscribedRun }).catch(() => undefined);
    }
    this.subscribedRun = "";
  }

  private async attach(): Promise<void> {
    this.teardown();
    const client = this.client!;
    const runId = this.runId;
    this.subscribedRun = runId;
    this.snap = null;
    this.error = null;
    this.paused = false;
    this.stickToBottom = true;
    this.unseen = 0;
    this.shotRound = null;
    this.roundA = this.roundB = null;
    this.pickedTab = null;
    this.shownBuild = this.followedStem = "";
    this.unsubEvents = client.subscribe((evt: GatewayEventFrame) => this.onEvent(evt));
    await this.refetch();
    if (this.subscribedRun !== runId) return;
    await client.request("workspace.forge.subscribe", { runId }).catch((err: unknown) => {
      this.error = err instanceof Error ? err.message : String(err);
    });
  }

  private async resubscribe(): Promise<void> {
    if (!this.client || !this.subscribedRun || !this.snap || this.snap.phase === "done") return;
    // idempotent; also restores the subscription after a gateway reconnect
    await this.client.request("workspace.forge.subscribe", { runId: this.subscribedRun }).catch(() => undefined);
    if (Date.now() - this.lastPushAt > 45_000) void this.refetch(true);
  }

  private async refetch(quiet = false): Promise<void> {
    if (!this.client || !this.runId) return;
    const runId = this.runId;
    if (!quiet) this.loading = true;
    try {
      const snap = await this.client.request<ForgeSnapshot>("workspace.forge.snapshot", { runId });
      if (runId !== this.runId) return;
      this.mergeSnapshot(snap);
      this.lastPushAt = Date.now();
    } catch (err) {
      if (!quiet) this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.loading = false;
    }
  }

  private mergeSnapshot(next: ForgeSnapshot): void {
    const prevLen = this.snap?.lines.length ?? 0;
    const added = Math.max(0, next.lines.length - prevLen);
    this.snap = next;
    if (!this.page || !next.pages.some((p) => p.id === this.page)) this.page = next.pages[0]?.id ?? "home";
    if (this.paused && added) this.unseen += added;
    this.dispatchEvent(new CustomEvent("forge-snapshot", { detail: { phase: next.phase, round: next.round, live: next.live }, bubbles: true, composed: true }));
  }

  private onEvent(evt: GatewayEventFrame): void {
    if (evt.event !== FORGE_UPDATE_EVENT || !this.snap) return;
    const upd = evt.payload as ForgeUpdate;
    if (upd?.runId !== this.runId) return;
    this.lastPushAt = Date.now();
    const next = applyForgeUpdate(this.snap, upd);
    if (!next) {
      void this.refetch(true);
      return;
    }
    this.mergeSnapshot(next);
  }

  private onLogScroll(e: Event): void {
    const el = e.currentTarget as HTMLElement;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
    this.stickToBottom = atBottom;
    if (atBottom !== !this.paused) {
      this.paused = !atBottom;
      if (atBottom) this.unseen = 0;
    }
  }

  private jumpToLatest(): void {
    this.stickToBottom = true;
    this.paused = false;
    this.unseen = 0;
    this.requestUpdate();
  }

  // ── render ────────────────────────────────────────────────────────

  render(): TemplateResult {
    if (!this.runId) return html``;
    const s = this.snap;
    if (!s) {
      return html`<div class="fx-panel" style="height:100%">
        ${this.error
          ? html`<div class="fx-err">${this.error}</div>`
          : html`<div class="fx-empty"><span class="fx-empty-icon">${icons.loader}</span><strong>Loading run</strong><span>${this.runId}</span></div>`}
      </div>`;
    }
    return html`
      <div class="live" data-testid="forge-live">
        ${this.renderHeader(s)}
        ${this.renderLog(s)}
        <div class="right">
          ${this.renderChart(s)}
          ${this.renderShots(s)}
        </div>
      </div>
    `;
  }

  private renderHeader(s: ForgeSnapshot): TemplateResult {
    const running = s.live && s.phase !== "done";
    const buildSrc = forgeSrc(s.buildUrl, this.ticket);
    if (!this.open.header) {
      const status = running ? (s.phase === "round" ? "Iterating" : phaseLabel(s)) : s.phase === "done" ? "Done" : "Idle";
      return html`
        <header class="fx-panel hdr hdr--min" data-testid="forge-live-header">
          <span class="fx-dot ${running ? "fx-dot--live" : ""}"></span>
          <strong title="${s.title} · ${s.id}">${s.title}</strong>
          <span class="kv" data-testid="forge-phase">${status}</span>
          <span class="kv hide-sm">Round <b>${s.round}</b></span>
          ${s.best ? html`<span class="best" title="Best round ${s.best.round}"><b>${s.best.overall}</b><small class="hide-sm">best · r${s.best.round}</small></span>` : nothing}
          <span class="fx-spacer"></span>
          <span class="fx-muted hide-sm">${s.lines.length} actions</span>
          ${buildSrc
            ? html`<a class="tog" data-testid="forge-open-build" href=${buildSrc} target="_blank" rel="noopener" title="Open live build" aria-label="Open live build">${icons.externalLink}</a>`
            : nothing}
          ${this.renderToggle("header", "run details")}
        </header>
      `;
    }
    return html`
      <header class="fx-panel hdr" data-testid="forge-live-header">
        <div class="hdr-title">
          <strong title=${s.title}>${s.title}</strong>
          <span title=${s.id}>${s.source === "workspace" ? "Workspace timeline" : "UI Forge run"} · ${s.id}</span>
        </div>
        <span class="fx-chip ${running ? "fx-chip--live" : ""}"><span class="fx-dot ${running ? "fx-dot--live" : ""}"></span>${running ? "Live" : "Idle"}</span>
        <span class="fx-chip" data-testid="forge-phase">${s.phase === "done" ? "Done" : s.phase === "round" ? "Iterating" : phaseLabel(s)}</span>
        <span class="fx-chip">Round ${s.round}</span>
        ${s.best
          ? html`<span class="best" title="Best round ${s.best.round}"><b>${s.best.overall}</b><small>best · r${s.best.round}</small></span>`
          : nothing}
        <span class="fx-spacer"></span>
        <span class="fx-muted hide-sm">${s.lines.length} actions · ${s.rounds.length} rounds</span>
        ${buildSrc
          ? html`<a class="fx-btn fx-btn--gold" data-testid="forge-open-build" href=${buildSrc} target="_blank" rel="noopener">${icons.externalLink}Open live build</a>`
          : html`<button class="fx-btn" disabled title="No build yet">${icons.externalLink}Open live build</button>`}
        ${this.renderToggle("header", "run details")}
      </header>
    `;
  }

  private renderLog(s: ForgeSnapshot): TemplateResult {
    const lines = s.lines;
    const recentFrom = Math.max(0, lines.length - 3);
    return html`
      <section class="fx-panel log-panel" aria-label="Agent action log">
        <div class="fx-panel-head">
          <span class="fx-eyebrow">${icons.activity}Agent actions</span>
          <span class="fx-spacer"></span>
          ${this.paused ? html`<span class="fx-chip" title="Auto-scroll paused while you read">Paused</span>` : html`<span class="fx-muted">auto-scroll</span>`}
        </div>
        <div class="log" data-testid="forge-log" @scroll=${(e: Event) => this.onLogScroll(e)}>
          ${lines.map(
            (l, i) => html`
              <div class="ln ${i >= recentFrom && Date.now() - this.lastPushAt < 4000 ? "ln-new" : ""}" data-role=${roleOf(l)} data-kind=${l.kind ?? ""}>
                <time>${fmtTime(l.at)}</time>
                <div class="ln-text"><span class="ln-role">${ROLE_LABEL[roleOf(l)]}</span>${l.text.replace(/^(Planner|Coder|Fixer|Judge|Repair):\s*/, "")}${(l as { live?: boolean }).live && s.phase !== "done" ? html`<span class="ln-live"></span>` : nothing}</div>
                ${l.detail ? html`<div class="ln-detail">${l.detail}</div>` : nothing}
              </div>
            `,
          )}
        </div>
        ${this.paused
          ? html`<button class="jump" @click=${() => this.jumpToLatest()}>${icons.arrowDown}${this.unseen ? `${this.unseen} new · ` : ""}Jump to latest</button>`
          : nothing}
      </section>
    `;
  }

  private renderChart(s: ForgeSnapshot): TemplateResult {
    const rounds = s.rounds.filter((r) => r.overall != null || r.independent);
    const open = this.open.scores;
    const W = Math.max(240, this.chartW);
    const H = 190;
    const pad = { l: 30, r: 12, t: 12, b: 22 };
    const areas = (s.areas ?? []).filter((a) => rounds.some((r) => r.areas?.[a] != null));
    const vals: number[] = [];
    for (const r of rounds) {
      if (r.overall != null) vals.push(r.overall);
      if (r.independent?.overall != null) vals.push(r.independent.overall);
      for (const a of areas) {
        if (this.hiddenAreas.has(a)) continue;
        const v = r.areas?.[a];
        if (v != null) vals.push(v);
        const iv = r.independent?.areas?.[a];
        if (iv != null) vals.push(iv);
      }
    }
    const lo = vals.length ? Math.max(0, Math.floor((Math.min(...vals) - 4) / 10) * 10) : 40;
    const hi = vals.length ? Math.min(100, Math.ceil((Math.max(...vals) + 3) / 10) * 10) : 100;
    const allRounds = s.rounds.map((r) => r.round);
    const minR = Math.min(...allRounds, 0);
    const maxR = Math.max(...allRounds, 1);
    const x = (round: number) => pad.l + ((round - minR) / Math.max(1, maxR - minR)) * (W - pad.l - pad.r);
    const y = (v: number) => pad.t + (1 - (v - lo) / Math.max(1, hi - lo)) * (H - pad.t - pad.b);
    const path = (pts: Array<[number, number | null | undefined]>) => {
      let d = "";
      let pen = false;
      for (const [r, v] of pts) {
        if (v == null) {
          pen = false;
          continue;
        }
        d += `${pen ? "L" : "M"}${x(r).toFixed(1)},${y(v).toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    const ticks: number[] = [];
    for (let v = lo; v <= hi; v += 10) ticks.push(v);
    const rollbacks = s.rounds.filter((r) => r.decision === "rollback");
    const bestRound = s.best?.round;
    const hasData = rounds.length > 0;
    return html`
      <section class="fx-panel ${open ? "" : "scores--min"}" aria-label="Scores by round" data-testid="forge-scores">
        <div class="fx-panel-head scores-head">
          <span class="fx-eyebrow">${icons.chart}Scores<span class="hide-sm">by round</span></span>
          ${open ? nothing : this.renderSpark(rounds)}
          ${this.renderScoreFacts(s, areas)}
          <span class="fx-spacer"></span>
          ${this.renderToggle("scores", "scores chart")}
        </div>
        ${!open
          ? nothing
          : hasData
          ? html`
              <div class="chart-wrap">
                <svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Score chart" data-testid="forge-chart">
                  <defs>
                    <linearGradient id="fx-ov" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0" stop-color="#f2c94c" stop-opacity=".28"></stop>
                      <stop offset="1" stop-color="#f2c94c" stop-opacity="0"></stop>
                    </linearGradient>
                  </defs>
                  ${ticks.map(
                    (t) => svg`<line x1=${pad.l} x2=${W - pad.r} y1=${y(t)} y2=${y(t)} stroke="rgba(255,255,255,.06)" stroke-width="1"></line>
                      <text x=${pad.l - 6} y=${y(t) + 3} text-anchor="end" font-size="9" fill="rgba(236,231,220,.38)">${t}</text>`,
                  )}
                  ${rollbacks.map(
                    (r) => svg`<rect x=${x(r.round) - 9} y=${pad.t} width="18" height=${H - pad.t - pad.b} fill="rgba(255,107,125,.09)" rx="4"></rect>
                      <text x=${x(r.round)} y=${pad.t + 9} text-anchor="middle" font-size="8" font-weight="800" fill="#ff8b99">RB</text>`,
                  )}
                  ${s.rounds.map(
                    (r) => svg`<text x=${x(r.round)} y=${H - 6} text-anchor="middle" font-size="9" fill=${r.round === bestRound ? "#f2c94c" : "rgba(236,231,220,.42)"} font-weight=${r.round === bestRound ? "800" : "500"}>r${r.round}</text>`,
                  )}
                  ${areas
                    .filter((a) => !this.hiddenAreas.has(a))
                    .map((a) => {
                      const c = AREA_COLORS[a] ?? "#aaa";
                      return svg`
                        <path d=${path(rounds.map((r) => [r.round, r.areas?.[a]]))} fill="none" stroke=${c} stroke-width="1.3" stroke-opacity=".7" stroke-linejoin="round"></path>
                        <path d=${path(rounds.map((r) => [r.round, r.independent?.areas?.[a]]))} fill="none" stroke=${c} stroke-width="1.1" stroke-opacity=".55" stroke-dasharray="4 4"></path>`;
                    })}
                  <path d=${`${path(rounds.map((r) => [r.round, r.overall]))}L${x(rounds.at(-1)!.round)},${H - pad.b}L${x(rounds[0]!.round)},${H - pad.b}Z`} fill="url(#fx-ov)" stroke="none" opacity=${rounds.filter((r) => r.overall != null).length > 1 ? 1 : 0}></path>
                  <path d=${path(rounds.map((r) => [r.round, r.overall]))} fill="none" stroke="#f2c94c" stroke-width="3" stroke-linejoin="round" style="filter:drop-shadow(0 0 6px rgba(242,201,76,.55))"></path>
                  <path d=${path(rounds.map((r) => [r.round, r.independent?.overall]))} fill="none" stroke="#fff3c4" stroke-width="2.2" stroke-dasharray="6 5"></path>
                  ${rounds.map((r) =>
                    r.overall != null
                      ? svg`<circle cx=${x(r.round)} cy=${y(r.overall)} r=${r.round === bestRound ? 5 : 3.4} fill=${r.decision === "rollback" ? "#ff6b7d" : "#f2c94c"} stroke="#0b0b0b" stroke-width="1.5"><title>Round ${r.round}: ${r.overall} (${r.decision})</title></circle>`
                      : nothing,
                  )}
                  ${rounds.map((r) =>
                    r.independent?.overall != null
                      ? svg`<circle cx=${x(r.round)} cy=${y(r.independent.overall)} r="3" fill="#0b0b0b" stroke="#fff3c4" stroke-width="1.6"><title>Independent judge round ${r.round}: ${r.independent.overall}</title></circle>`
                      : nothing,
                  )}
                </svg>
              </div>
              <div class="legend">
                ${areas.map(
                  (a) => html`<button class=${this.hiddenAreas.has(a) ? "off" : ""} style="--c:${AREA_COLORS[a] ?? "#aaa"}" @click=${() => this.toggleArea(a)}><i></i>${a}</button>`,
                )}
                <span class="key"><svg viewBox="0 0 22 6"><line x1="0" x2="22" y1="3" y2="3" stroke="#f2c94c" stroke-width="3"></line></svg>overall</span>
                <span class="key"><svg viewBox="0 0 22 6"><line x1="0" x2="22" y1="3" y2="3" stroke="#fff3c4" stroke-width="2" stroke-dasharray="5 4"></line></svg>independent</span>
              </div>
            `
          : html`<div class="fx-empty" style="padding:22px"><span>${s.source === "workspace" ? "Imported timelines are not scored — the screenshots and diff below show how the app evolved." : "Scores appear after the first judged round."}</span></div>`}
      </section>
    `;
  }

  private renderSpark(rounds: ForgeRound[]): TemplateResult | typeof nothing {
    const pts = rounds.filter((r) => r.overall != null);
    if (pts.length < 2) return nothing;
    const v = pts.map((r) => r.overall!);
    const lo = Math.min(...v);
    const span = Math.max(1, Math.max(...v) - lo);
    const xy = v.map((n, i) => [3 + (i / (v.length - 1)) * 114, 19 - ((n - lo) / span) * 16] as const);
    const [ex, ey] = xy.at(-1)!;
    return html`<svg class="spark" viewBox="0 0 120 22" role="img" aria-label="Score trend over ${pts.length} rounds">
      <polyline points=${xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")} fill="none" stroke="#f2c94c" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"></polyline>
      <circle cx=${ex} cy=${ey} r="2.6" fill="#f2c94c"></circle>
    </svg>`;
  }

  /** Latest score, change since the previous scored round, independent score and weakest area. */
  private renderScoreFacts(s: ForgeSnapshot, areas: string[]): TemplateResult {
    const scored = s.rounds.filter((r) => r.overall != null);
    const last = scored.at(-1);
    if (!last) return html`<span class="fx-muted">${s.source === "workspace" ? "not scored" : "no scores yet"}</span>`;
    const prev = scored.at(-2);
    const d = prev ? Math.round((last.overall! - prev.overall!) * 10) / 10 : 0;
    const ind = [...s.rounds].reverse().find((r) => r.independent?.overall != null);
    const weak = areas
      .filter((a) => last.areas?.[a] != null)
      .sort((a, b) => last.areas![a]! - last.areas![b]!)[0];
    return html`
      <span class="kv">latest <b>${last.overall}</b>${d ? html`<span class=${d > 0 ? "up" : "down"}>${d > 0 ? "+" : ""}${d}</span>` : nothing}</span>
      ${ind ? html`<span class="kv" title="Independent judge, round ${ind.round}"><span class="hide-sm">independent</span><b>${ind.independent!.overall}</b><span>r${ind.round}</span></span>` : nothing}
      ${weak ? html`<span class="kv hide-sm">weakest <span style="color:${AREA_COLORS[weak] ?? "#aaa"}">${weak}</span><b>${last.areas![weak]}</b></span>` : nothing}
    `;
  }

  private toggleArea(a: string): void {
    const next = new Set(this.hiddenAreas);
    if (next.has(a)) next.delete(a);
    else next.add(a);
    this.hiddenAreas = next;
  }

  private renderShots(s: ForgeSnapshot): TemplateResult {
    const withShots = shotRounds(s, this.page, this.width);
    return html`
      <section class="fx-panel shots-panel" aria-label="Screenshots">
        <div class="fx-panel-head">
          <div class="fx-seg" role="tablist">
            <button class=${this.tab === "screens" ? "on" : ""} @click=${() => (this.pickedTab = "screens")}>${icons.image}Latest</button>
            <button class=${this.tab === "compare" ? "on" : ""} data-testid="forge-tab-compare" @click=${() => (this.pickedTab = "compare")}>${icons.columns}Diff</button>
            <button class=${this.tab === "build" ? "on" : ""} data-testid="forge-tab-build" @click=${() => (this.pickedTab = "build")}>${icons.globe}${buildProgress(s) ? "Building" : "Build"}</button>
          </div>
          <span class="fx-spacer"></span>
          <div class="tools">
            ${s.pages.length > 1
              ? html`<select class="fx-select" aria-label="Page" .value=${this.page} @change=${(e: Event) => (this.page = (e.target as HTMLSelectElement).value)}>
                  ${s.pages.map((p) => html`<option value=${p.id} ?selected=${p.id === this.page}>${p.label}</option>`)}
                </select>`
              : nothing}
            <div class="fx-seg" aria-label="Viewport width">
              <button class=${this.width === "1440" ? "on" : ""} title="Desktop 1440" @click=${() => (this.width = "1440")}>${icons.monitor}1440</button>
              <button class=${this.width === "390" ? "on" : ""} title="Mobile 390" data-testid="forge-w390" @click=${() => (this.width = "390")}>${icons.smartphone}390</button>
            </div>
            ${this.tab !== "build"
              ? html`<div class="fx-seg" aria-label="Capture">
                  <button class=${this.kind === "viewport" ? "on" : ""} @click=${() => (this.kind = "viewport")}>Fold</button>
                  <button class=${this.kind === "full" ? "on" : ""} @click=${() => (this.kind = "full")}>Full</button>
                </div>`
              : nothing}
            ${this.tab === "screens"
              ? html`<div class="fx-seg" aria-label="Overlay" data-testid="forge-overlay">
                  <button class=${this.overlay === "off" ? "on" : ""} title="No overlay" @click=${() => (this.overlay = "off")}>${icons.eyeOff}</button>
                  <button class=${this.overlay === "sections" ? "on" : ""} title="Section slots" @click=${() => (this.overlay = "sections")}>${icons.layoutGrid}Sections</button>
                  <button class=${this.overlay === "components" ? "on" : ""} title="Kit components and cards inside each section" data-testid="forge-overlay-components" @click=${() => (this.overlay = "components")}>Components</button>
                  <button class=${this.overlay === "elements" ? "on" : ""} title="Headings, buttons, stats, images… inside each section" data-testid="forge-overlay-elements" @click=${() => (this.overlay = "elements")}>Elements</button>
                </div>`
              : nothing}
          </div>
        </div>
        ${this.tab === "build" ? this.renderBuild(s) : this.tab === "compare" ? this.renderCompare(s, withShots) : this.renderLatest(s, withShots)}
      </section>
    `;
  }

  private shotUrl(r: ForgeRound | undefined, kind = this.kind): string | null {
    const set = r?.shots?.[this.page]?.[this.width];
    const url = (kind === "full" ? set?.full : set?.viewport) ?? set?.viewport ?? set?.full ?? null;
    return forgeSrc(url, this.ticket);
  }

  private boxesFor(s: ForgeSnapshot, round: number) {
    const keys = Object.keys(s.boxes?.rounds ?? {})
      .map(Number)
      .filter((n) => n <= round)
      .sort((a, b) => b - a);
    for (const k of keys) {
      const b = s.boxes.rounds[String(k)]?.[this.page]?.[this.width];
      if (b?.slots && Object.keys(b.slots).length) return { round: k, source: s.boxes.source?.[String(k)] ?? "", ...b };
    }
    return null;
  }

  private renderLatest(s: ForgeSnapshot, withShots: ForgeRound[]): TemplateResult {
    if (!withShots.length) {
      return html`<div class="stage"><div class="fx-empty"><span class="fx-empty-icon">${icons.camera}</span><strong>No screenshots yet</strong><span>The harness captures ${this.width}px shots after each round's build.</span></div></div>`;
    }
    const latest = withShots.at(-1)!;
    const r = this.shotRound != null ? (withShots.find((x) => x.round === this.shotRound) ?? latest) : latest;
    const src = this.shotUrl(r);
    const boxes = this.overlay !== "off" ? this.boxesFor(s, r.round) : null;
    const key = `${src}`;
    const docW = boxes?.docW ?? Number(this.width);
    const natH = this.imgH[key];
    const fullShot = this.kind === "full" && Boolean(r.shots?.[this.page]?.[this.width]?.full);
    const viewH = natH ?? (fullShot ? (boxes?.docH ?? 900) : this.width === "390" ? 844 : 900);
    const prev = boxes ? this.boxesFor(s, boxes.round - 1) : null;
    const items = boxes ? overlayItems(boxes, this.overlay, { w: docW, h: viewH, full: fullShot }, prev) : [];
    const gaps = this.overlay === "elements" ? overlayGaps(items) : [];
    const nChanged = items.filter((it) => it.changed).length;
    const nested = boxes ? Object.values(boxes.elements ?? {}).reduce((n, l) => n + (l?.length ?? 0), 0) : 0;
    return html`
      <div class="stage">
        <div class="frame" data-w=${this.width}>
          <img
            src=${src ?? ""}
            alt="Round ${r.round} ${this.page} at ${this.width}px"
            data-testid="forge-shot"
            @load=${(e: Event) => {
              const img = e.target as HTMLImageElement;
              if (this.imgH[key] !== img.naturalHeight) this.imgH = { ...this.imgH, [key]: img.naturalHeight * (docW / (img.naturalWidth || docW)) };
            }}
          />
          ${boxes
            ? html`<svg class="boxes" viewBox="0 0 ${docW} ${viewH}" preserveAspectRatio="none" data-testid="forge-boxes">
                ${keyed(
                  `${boxes.round}|${this.overlay}|${this.page}|${this.width}`,
                  svg`<g class="ovl">${items.map((it) => {
                    const cls = it.level === 0 ? (it.fixed ? "fixed" : "") : `l${it.level}${it.changed ? " chg" : ""}`;
                    const delay = it.level === 0 ? 0 : Math.min(1400, 140 + (it.order ?? 0) * 45);
                    const cx = it.x + it.w / 2;
                    const cy = it.y + it.h / 2;
                    const tick = Math.max(3, Math.min(10, it.w / 4, it.h / 4));
                    const lines = it.t === "heading" ? Math.max(1, Math.min(3, Math.round(it.h / Math.max(10, it.fs * 2.2)))) : 0;
                    return svg`<g class=${it.level ? `nest${it.changed ? " chg" : ""}` : ""} style=${`--c:${it.color};animation-delay:${delay}ms`}>
                      <rect class=${cls} x=${it.x + 1} y=${it.y + 1} width=${Math.max(0, it.w - 2)} height=${Math.max(0, it.h - 2)} rx=${it.level ? 2 : 3}></rect>
                      ${it.level === 1
                        ? svg`<path class="tick" d=${`M${it.x} ${it.y + tick}V${it.y}H${it.x + tick}M${it.x + it.w - tick} ${it.y}H${it.x + it.w}V${it.y + tick}M${it.x + it.w} ${it.y + it.h - tick}V${it.y + it.h}H${it.x + it.w - tick}M${it.x + tick} ${it.y + it.h}H${it.x}V${it.y + it.h - tick}`}></path>`
                        : nothing}
                      ${it.level === 2 && (it.t === "button" || it.t === "stat" || it.t === "avatar") && it.w > 14 && it.h > 10
                        ? svg`<path class="xh" d=${`M${cx - 6} ${cy}H${cx + 6}M${cx} ${cy - 6}V${cy + 6}`}></path>`
                        : nothing}
                      ${Array.from({ length: lines }, (_, li) => svg`<line class="base" x1=${it.x + 2} x2=${it.x + it.w - 2} y1=${it.y + (it.h / lines) * (li + 0.8)} y2=${it.y + (it.h / lines) * (li + 0.8)}></line>`)}
                      ${it.showLabel
                        ? it.level
                          ? svg`<text class=${`l${it.level}`} x=${it.x + 5} y=${it.y + it.fs + 3} font-size=${it.fs}>${it.label}<tspan class="conf" dx="5">${it.conf != null ? it.conf.toFixed(2) : ""}</tspan></text>`
                          : svg`<text x=${it.x + 8} y=${it.y + it.fs + 6} font-size=${it.fs}>${it.label}</text>`
                        : nothing}
                    </g>`;
                  })}
                  ${gaps.map((g) => svg`<g class="gap" style=${"animation-delay:900ms"}>
                    <path d=${`M${g.x} ${g.y1 + 1}V${g.y2 - 1}M${g.x - 4} ${g.y1 + 1}H${g.x + 4}M${g.x - 4} ${g.y2 - 1}H${g.x + 4}`}></path>
                    <text x=${g.x + 6} y=${(g.y1 + g.y2) / 2 + 4} font-size=${Math.max(8, Math.round(docW / 130))}>${g.px}px</text>
                  </g>`)}</g>`,
                )}
              </svg>`
            : nothing}
        </div>
        <div class="shot-meta">
          <select class="fx-select" aria-label="Round" .value=${String(this.shotRound ?? "latest")} @change=${(e: Event) => {
            const v = (e.target as HTMLSelectElement).value;
            this.shotRound = v === "latest" ? null : Number(v);
          }}>
            <option value="latest" ?selected=${this.shotRound == null}>Follow latest (r${latest.round})</option>
            ${withShots.map((x) => html`<option value=${String(x.round)} ?selected=${this.shotRound === x.round}>Round ${x.round}${x.overall != null ? ` · ${x.overall}` : ""}</option>`)}
          </select>
          <b>Round ${r.round}</b>
          ${r.overall != null ? html`<span>score ${r.overall}</span>` : nothing}
          <span class="decision" data-d=${r.decision}>${r.decision}</span>
          ${boxes
            ? html`<span>boxes from r${boxes.round}${boxes.source ? ` · ${boxes.source}` : ""}</span>
                ${this.overlay === "components" || this.overlay === "elements"
                  ? html`<span>${boxes.elements ? `${nested} nested${nChanged ? ` · ${nChanged} changed vs r${prev?.round ?? "?"}` : ""}` : "no component data for this round yet"}</span>`
                  : nothing}`
            : this.overlay !== "off" ? html`<span>no slot boxes for this round</span>` : nothing}
        </div>
      </div>
    `;
  }

  private renderCompare(s: ForgeSnapshot, withShots: ForgeRound[]): TemplateResult {
    if (withShots.length < 2) {
      return html`<div class="stage"><div class="fx-empty"><span class="fx-empty-icon">${icons.columns}</span><strong>Need two rounds</strong><span>The diff slider compares any two rounds once a second round has screenshots.</span></div></div>`;
    }
    const a = withShots.find((r) => r.round === this.roundA) ?? withShots.at(-2)!;
    const b = withShots.find((r) => r.round === this.roundB) ?? withShots.at(-1)!;
    const srcA = this.shotUrl(a);
    const srcB = this.shotUrl(b);
    const drag = (e: PointerEvent) => {
      const el = e.currentTarget as HTMLElement;
      const rect = el.getBoundingClientRect();
      this.divider = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
    };
    return html`
      <div class="stage">
        <div class="shot-meta" style="padding:0 0 10px">
          <span>A</span>
          <select class="fx-select" aria-label="Round A" @change=${(e: Event) => (this.roundA = Number((e.target as HTMLSelectElement).value))}>
            ${withShots.map((r) => html`<option value=${String(r.round)} ?selected=${r.round === a.round}>Round ${r.round}${r.overall != null ? ` · ${r.overall}` : ""}</option>`)}
          </select>
          <span>vs B</span>
          <select class="fx-select" aria-label="Round B" @change=${(e: Event) => (this.roundB = Number((e.target as HTMLSelectElement).value))}>
            ${withShots.map((r) => html`<option value=${String(r.round)} ?selected=${r.round === b.round}>Round ${r.round}${r.overall != null ? ` · ${r.overall}` : ""}</option>`)}
          </select>
          <button class="toggle ${this.blend ? "on" : ""}" data-testid="forge-blend" title="Difference blend: unchanged pixels go black" @click=${() => (this.blend = !this.blend)}>${icons.layers}Difference</button>
        </div>
        <div class="frame" data-w=${this.width}>
          <div
            class="cmp ${this.blend ? "blend" : ""}"
            data-testid="forge-compare"
            @pointerdown=${(e: PointerEvent) => {
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
              drag(e);
            }}
            @pointermove=${(e: PointerEvent) => {
              if ((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) drag(e);
            }}
          >
            <img src=${srcA ?? ""} alt="Round ${a.round}" />
            <div class="top" style="clip-path: inset(0 0 0 ${this.divider}%)"><img src=${srcB ?? ""} alt="Round ${b.round}" /></div>
            ${this.blend
              ? nothing
              : html`<div class="bar" style="left:${this.divider}%"><span class="knob">${icons.columns}</span></div>
                  <span class="tag a">r${a.round}${a.overall != null ? ` · ${a.overall}` : ""}</span>
                  <span class="tag b">r${b.round}${b.overall != null ? ` · ${b.overall}` : ""}</span>`}
          </div>
        </div>
      </div>
    `;
  }

  private renderBuild(s: ForgeSnapshot): TemplateResult {
    const src = forgeSrc(s.buildUrl, this.ticket);
    if (!src) {
      return html`<div class="stage"><div class="fx-empty"><span class="fx-empty-icon">${icons.globe}</span><strong>No build yet</strong><span>${s.source === "workspace" ? "Imported timelines keep screenshots only — open the app itself in Preview." : "The live build appears once the harness has built the app."}</span></div></div>`;
    }
    const url = `${src}${src.includes("?") ? "&" : "?"}v=${Math.round(s.builtAt ?? 0)}`;
    // Double buffer: the new build loads hidden, takes over the scroll position, then replaces the old one (no white flash).
    if (!this.shownBuild || this.shownBuild.split("?")[0] !== url.split("?")[0]) this.shownBuild = url;
    const next = url !== this.shownBuild ? url : "";
    const p = buildProgress(s);
    const frames = next ? [this.shownBuild, next] : [this.shownBuild];
    return html`
      <div class="build-col">
        ${p
          ? html`<div class="building" role="status" data-testid="forge-building">
              <span class="fx-dot fx-dot--live"></span>
              <span><b>${p.done}</b> of ${p.total} sections built${p.next ? html`<span class="hide-sm">, now writing ${p.next.replace(/([a-z])([A-Z])/g, "$1 $2")}</span>` : nothing}</span>
              <span class="building-bar"><i style="width:${p.total ? (p.done / p.total) * 100 : 0}%"></i></span>
            </div>`
          : nothing}
        <div class="stage" style="padding:10px">
          <div class="frame build-frame" data-w=${this.width}>
            ${repeat(
              frames,
              (u) => u,
              (u) => html`<iframe
                class="build ${u === next ? "build--next" : ""}"
                title=${u === next ? "Next build loading" : "UI Forge live build"}
                src=${u}
                data-testid=${u === next ? "forge-build-next" : "forge-build-frame"}
                @load=${(e: Event) => this.onBuildLoad(e.currentTarget as HTMLIFrameElement, u)}
              ></iframe>`,
            )}
          </div>
        </div>
      </div>
    `;
  }

  /** A build finished loading: keep the reader's place, swap it in, and glide to the section that was just written. */
  private onBuildLoad(frame: HTMLIFrameElement, url: string): void {
    const p = this.snap ? buildProgress(this.snap) : null;
    const shown = this.renderRoot.querySelector<HTMLIFrameElement>('[data-testid="forge-build-frame"]');
    try {
      if (shown && shown !== frame) frame.contentWindow?.scrollTo(0, shown.contentWindow?.scrollY ?? 0);
    } catch {
      /* frame navigated elsewhere: start at the top */
    }
    // let the new page paint and play its entrance while hidden, so the swap never shows a half-faded page
    setTimeout(() => {
      if (!frame.isConnected) return;
      this.shownBuild = url;
      const stem = p?.lastStem;
      if (!stem || stem === this.followedStem) return;
      this.followedStem = stem;
      try {
        // slot wrappers may be display:contents, so aim at the section inside
        const slot = frame.contentDocument?.querySelector(`[data-slot="${CSS.escape(stem)}"]`);
        (slot?.firstElementChild ?? slot)?.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        /* not readable: leave the scroll alone */
      }
    }, shown && shown !== frame ? 1500 : 350);
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-ws-forge-live": WsForgeLive;
  }
}
