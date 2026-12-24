/**
 * <mesh-demo-layer>: draws DEMO agents (puppets from the `mesh.demo` gateway
 * event) over the agent mesh map, in both the 2D map and the 3D world.
 *
 * Puppets are display-only. This element never calls a model, a tool, kanban
 * or the sub-agent registry: it reads `mesh.demo.state` once and then
 * listens to `mesh.demo` events. With no puppets it renders nothing and
 * runs no animation frame.
 *
 * Motion is GPU-friendly: puppet cards move with transform/opacity only
 * (compositor), and links, packets and bursts are drawn on one DPR-scaled
 * canvas in the same stage plane, so in 3D view (`view="3d"`) the whole stage
 * tilts onto a floor and the cards stand up on it.
 *
 * FX: spawnBurst · brainPlug · packets · thinking · progress · verified ·
 * focus · assemble · resetCamera.
 */
import { LitElement, css, html, nothing, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { providerLogoMark } from "../../lib/provider-logos";
import {
  BRAIN_LABEL,
  STATE_LABEL,
  applyDemoPayload,
  brainLogoId,
  easeInOutCubic,
  emptyDemoState,
  focusTransform,
  layoutDemo,
  linkControl,
  quadAt,
  type DemoAgentView,
  type DemoFxView,
  type MeshDemoPayload,
  type MeshDemoState,
  type Pt,
} from "./mesh-demo-model";
import { MeshDemoWorldSync, type WorldSyncHost } from "./mesh-demo-world-sync";

type ClientLike = {
  request?: <T = unknown>(method: string, params?: unknown) => Promise<T>;
  subscribe?: (h: (evt: { event: string; payload?: unknown }) => void) => () => void;
  connected?: boolean;
};

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  r: number;
  hue: "gold" | "white" | "ember";
};

type Packet = {
  from: string;
  to: string;
  start: number;
  dur: number;
  trail: Pt[];
  arrived: boolean;
};

type Ring = { id: string; start: number; dur: number; r0: number; r1: number; w: number };

const GOLD = "232, 193, 90";
const GOLD_HI = "255, 226, 150";
const EMBER = "255, 170, 70";

/** Rolling FPS the verification harness reads (window.__meshDemoFps). */
declare global {
  interface Window {
    __meshDemoFps?: number;
    __meshDemoLayer?: MeshDemoLayer;
  }
  interface HTMLElementTagNameMap {
    "mesh-demo-layer": MeshDemoLayer;
  }
}

@customElement("mesh-demo-layer")
export class MeshDemoLayer extends LitElement {
  @property({ attribute: false }) client: ClientLike | null = null;
  /** "2d" (flat, matches the isometric map) or "3d" (tilted floor). */
  @property({ reflect: true }) view: "2d" | "3d" = "2d";
  /** Preview mode for the Director page: always shows the stage floor. */
  @property({ type: Boolean, reflect: true }) preview = false;
  /**
   * In-map mode (the real /mesh page): puppets are fed into the REAL map (2D,
   * 3D and Office) through `worldHost` instead of being drawn as overlay cards,
   * and the dark "hide real" veil is never drawn. See mesh-demo-world-sync.ts.
   */
  @property({ attribute: false }) worldHost: WorldSyncHost | null = null;
  /** "auto" (default: real agents first), or force "sim" / "live" (`/mesh?demo=sim`). */
  @property() worldForce: "auto" | "sim" | "live" = "auto";

  @state() private tick = 0;
  @state() private cam = { tx: 0, ty: 0, s: 1, focus: null as string | null };

  private model: MeshDemoState = emptyDemoState();
  private synced = false;
  private lastSyncTry = 0;
  private unsub: (() => void) | null = null;
  private subscribedTo: ClientLike | null = null;
  private ro: ResizeObserver | null = null;
  private size = { w: 0, h: 0 };
  private cardScale = 1;
  /** Target positions (layout). */
  private pos = new Map<string, Pt>();
  /** Drawn positions: eased toward `pos` every frame, shared by cards and canvas so links never lag. */
  private cur = new Map<string, Pt>();
  private moving = false;
  private reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  private particles: Particle[] = [];
  private packets: Packet[] = [];
  private rings: Ring[] = [];
  private raf = 0;
  private lastFrame = 0;
  private fpsAcc = { n: 0, t: 0 };
  private dash = 0;
  /** transient per-agent CSS classes: id → (class → until ms) */
  private flags = new Map<string, Map<string, number>>();
  private flagTimer: ReturnType<typeof setTimeout> | null = null;
  private progressAnim = new Map<string, { from: number; to: number; start: number; dur: number }>();
  private worldSync: MeshDemoWorldSync | null = null;
  private worldTimer: ReturnType<typeof setInterval> | null = null;

  /** Real-map sync state ("off" | "sim" | "live") for harnesses / verification. */
  get worldMode(): string {
    return this.worldSync?.mode ?? "off";
  }

  private get inMap(): boolean {
    return !!this.worldHost && !this.preview;
  }

  private syncWorld(fx?: DemoFxView): void {
    if (!this.inMap) return;
    this.worldSync ??= new MeshDemoWorldSync(this.worldHost!, { force: this.worldForce === "auto" ? null : this.worldForce });
    try {
      this.worldSync.sync(this.model, fx);
    } catch (err) {
      console.warn("[mesh-demo] world sync failed", err);
    }
    const on = (this.worldSync.mode === "sim" || this.worldSync.pending) && this.model.agents.size > 0;
    if (on && !this.worldTimer) {
      this.worldTimer = setInterval(() => {
        try {
          // Still waiting for the map's first snapshot: retry the decision.
          if (this.worldSync?.pending) {
            this.syncWorld();
            this.tick++;
          } else this.worldSync?.tick(this.model);
        } catch (err) {
          console.warn("[mesh-demo] world tick failed", err);
        }
      }, 1000);
    } else if (!on && this.worldTimer) {
      clearInterval(this.worldTimer);
      this.worldTimer = null;
    }
  }

  static override styles = css`
    :host {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
      contain: strict;
      --gold: #e8c15a;
      --gold-hi: #ffe296;
      --gold-lo: #8a6a1f;
      --ink: #07070a;
      /* Names and bubbles read at a glance on camera (sans); meta and logs stay terminal-mono. */
      --demo-sans: "Inter", "Geist", "SF Pro Text", system-ui, -apple-system, "Segoe UI", sans-serif;
      font-family: var(--demo-sans);
    }
    :host([hidden-empty]) {
      display: none;
    }
    .sim-badge {
      position: absolute;
      left: 14px;
      bottom: 14px;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 5px 11px;
      border-radius: 999px;
      font: 600 11px/1.2 var(--demo-sans);
      letter-spacing: 0.02em;
      color: rgba(255, 236, 190, 0.92);
      background: rgba(10, 9, 6, 0.62);
      border: 1px solid rgba(232, 193, 90, 0.35);
      backdrop-filter: blur(6px);
    }
    .sim-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--gold);
      box-shadow: 0 0 8px var(--gold);
    }
    .veil {
      position: absolute;
      inset: 0;
      opacity: 0;
      transition: opacity 700ms ease;
      background:
        radial-gradient(1200px 700px at 50% 55%, rgba(30, 24, 10, 0.55), rgba(5, 5, 8, 0.94) 70%),
        #050507;
    }
    .veil.on,
    :host([preview]) .veil {
      opacity: 1;
    }
    .vignette {
      position: absolute;
      inset: 0;
      background: radial-gradient(ellipse at 50% 55%, transparent 45%, rgba(0, 0, 0, 0.55) 100%);
    }
    .persp {
      position: absolute;
      inset: 0;
      perspective: 1500px;
      perspective-origin: 50% 30%;
    }
    .tilt {
      position: absolute;
      inset: 0;
      transform-origin: 50% 50%;
      transform-style: preserve-3d;
    }
    .stage {
      position: absolute;
      inset: 0;
      transform-origin: 50% 50%;
      transform-style: preserve-3d;
      will-change: transform;
      transition: transform 1100ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .floor {
      position: absolute;
      left: 50%;
      top: 54%;
      width: min(1100px, 92%);
      aspect-ratio: 1.9;
      transform: translate(-50%, -50%);
      border-radius: 50%;
      opacity: 0;
      transition: opacity 600ms ease;
      background:
        radial-gradient(closest-side, rgba(232, 193, 90, 0.1), transparent 70%),
        repeating-radial-gradient(closest-side, transparent 0 38px, rgba(232, 193, 90, 0.07) 38px 39px);
      box-shadow: inset 0 0 80px rgba(232, 193, 90, 0.06);
    }
    .floor.on {
      opacity: 1;
    }
    canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }
    .node {
      position: absolute;
      left: 0;
      top: 0;
      width: 150px;
      margin-left: -75px;
      margin-top: -48px;
      display: flex;
      flex-direction: column;
      align-items: center;
      transform-style: preserve-3d;
      /* transform only: will-change opacity is a grouping property in Chrome and
         would flatten the 3D stage (cards must stand up on the tilted floor). */
      will-change: transform;
      /* position is eased per frame in JS (in sync with the link canvas) */
      transition: opacity 500ms ease;
    }
    .node.dim .pop {
      opacity: 0.32;
      transition: opacity 500ms ease;
    }
    .upright {
      display: flex;
      flex-direction: column;
      align-items: center;
      transform: scale(var(--card-scale, 1));
      transform-origin: 50% 40%;
      transition: transform 900ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    :host([view="3d"]) .upright {
      transform: rotateX(-56deg) translateZ(18px) scale(var(--card-scale, 1));
      transform-origin: 50% 100%;
    }
    .pop {
      display: flex;
      flex-direction: column;
      align-items: center;
    }
    .node.spawn .pop {
      animation: pop-in 820ms cubic-bezier(0.18, 1.4, 0.4, 1) both;
    }
    @keyframes pop-in {
      0% {
        transform: scale(0.1);
        opacity: 0;
        filter: blur(6px) brightness(2.2);
      }
      55% {
        opacity: 1;
        filter: blur(0) brightness(1.6);
      }
      100% {
        transform: scale(1);
        filter: none;
      }
    }
    .orb {
      position: relative;
      width: 84px;
      height: 84px;
      display: grid;
      place-items: center;
    }
    .halo {
      position: absolute;
      inset: -14px;
      border-radius: 50%;
      background: radial-gradient(closest-side, rgba(232, 193, 90, 0.32), rgba(232, 193, 90, 0) 72%);
      opacity: 0.5;
      will-change: transform, opacity;
    }
    .s-thinking .halo,
    .f-thinking .halo {
      animation: think 1.35s ease-in-out infinite;
    }
    @keyframes think {
      0%,
      100% {
        transform: scale(0.92);
        opacity: 0.35;
      }
      50% {
        transform: scale(1.22);
        opacity: 0.95;
      }
    }
    .core {
      position: relative;
      width: 64px;
      height: 64px;
      border-radius: 50%;
      background:
        radial-gradient(circle at 34% 28%, rgba(255, 255, 255, 0.16), transparent 42%),
        radial-gradient(circle at 50% 60%, #17140c, #0a090c 70%);
      box-shadow:
        inset 0 0 0 1px rgba(232, 193, 90, 0.55),
        inset 0 -8px 18px rgba(0, 0, 0, 0.6),
        0 10px 30px rgba(0, 0, 0, 0.55),
        0 0 22px rgba(232, 193, 90, 0.18);
      display: grid;
      place-items: center;
      overflow: hidden;
    }
    .s-done .core {
      box-shadow:
        inset 0 0 0 1.5px var(--gold-hi),
        0 10px 30px rgba(0, 0, 0, 0.55),
        0 0 34px rgba(232, 193, 90, 0.55);
    }
    .logo {
      width: 30px;
      height: 30px;
      color: #f4efe2;
      display: grid;
      place-items: center;
      filter: drop-shadow(0 0 6px rgba(232, 193, 90, 0.35));
    }
    .logo svg,
    .logo img {
      width: 100%;
      height: 100%;
      display: block;
    }
    .f-plug .logo {
      animation: plug 900ms cubic-bezier(0.3, 1.5, 0.45, 1) both;
    }
    @keyframes plug {
      0% {
        transform: translateY(-64px) scale(1.7) rotate(-18deg);
        opacity: 0;
      }
      60% {
        transform: translateY(3px) scale(0.92) rotate(0);
        opacity: 1;
      }
      100% {
        transform: none;
      }
    }
    .socket {
      position: absolute;
      inset: 6px;
      border-radius: 50%;
      border: 1px dashed rgba(232, 193, 90, 0.35);
      opacity: 0;
    }
    .f-plug .socket {
      animation: socket 900ms ease-out both;
    }
    @keyframes socket {
      0% {
        opacity: 0.9;
        transform: scale(1.5) rotate(0);
      }
      60% {
        opacity: 1;
        transform: scale(1) rotate(90deg);
        border-color: var(--gold-hi);
      }
      100% {
        opacity: 0;
        transform: scale(0.9) rotate(120deg);
      }
    }
    /* working: a gold arc orbiting the core */
    .orbit {
      position: absolute;
      inset: 2px;
      border-radius: 50%;
      opacity: 0;
      background: conic-gradient(from 0deg, transparent 0 62%, rgba(232, 193, 90, 0.95) 80%, transparent 82%);
      -webkit-mask: radial-gradient(closest-side, transparent 86%, #000 88%);
      mask: radial-gradient(closest-side, transparent 86%, #000 88%);
      will-change: transform;
    }
    .s-working .orbit,
    .s-handoff .orbit {
      opacity: 1;
      animation: spin 1.1s linear infinite;
    }
    .s-handoff .orbit {
      animation-duration: 0.55s;
    }
    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }
    /* verifying: a scan line sweeping the core */
    .scan {
      position: absolute;
      left: 0;
      right: 0;
      height: 40%;
      top: -40%;
      background: linear-gradient(180deg, transparent, rgba(255, 226, 150, 0.4), transparent);
      opacity: 0;
    }
    .s-verifying .scan {
      opacity: 1;
      animation: scan 1.2s ease-in-out infinite;
    }
    @keyframes scan {
      0% {
        transform: translateY(0);
      }
      100% {
        transform: translateY(350%);
      }
    }
    .ring {
      position: absolute;
      inset: 0;
      transform: rotate(-90deg);
      overflow: visible;
    }
    .ring .track {
      fill: none;
      stroke: rgba(232, 193, 90, 0.14);
      stroke-width: 3;
    }
    .ring .val {
      fill: none;
      stroke: url(#ib-demo-gold);
      stroke-width: 3.2;
      stroke-linecap: round;
      filter: drop-shadow(0 0 4px rgba(232, 193, 90, 0.8));
    }
    .pct {
      position: absolute;
      right: -6px;
      bottom: 2px;
      min-width: 30px;
      padding: 1px 5px;
      border-radius: 9px;
      font: 700 11px/1.4 var(--font-mono, ui-monospace, monospace);
      color: #120f06;
      background: linear-gradient(180deg, var(--gold-hi), var(--gold));
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5);
      text-align: center;
      font-variant-numeric: tabular-nums;
    }
    .check {
      position: absolute;
      inset: -10px;
      overflow: visible;
      opacity: 0;
    }
    .check path {
      fill: none;
      stroke: var(--gold-hi);
      stroke-width: 6;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-dasharray: 60;
      stroke-dashoffset: 60;
      filter: drop-shadow(0 0 8px rgba(232, 193, 90, 0.9));
    }
    .f-verified .check {
      animation: check-fade 1700ms ease both;
    }
    .f-verified .check path {
      animation: check-draw 520ms 120ms cubic-bezier(0.6, 0, 0.3, 1) forwards;
    }
    .f-verified .core {
      animation: verified-flash 900ms ease-out;
    }
    @keyframes check-draw {
      to {
        stroke-dashoffset: 0;
      }
    }
    @keyframes check-fade {
      0%,
      70% {
        opacity: 1;
      }
      100% {
        opacity: 0;
      }
    }
    @keyframes verified-flash {
      0% {
        filter: brightness(2.4);
      }
      100% {
        filter: none;
      }
    }
    .badge {
      position: absolute;
      top: -2px;
      right: 4px;
      width: 20px;
      height: 20px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: linear-gradient(180deg, var(--gold-hi), var(--gold));
      color: #120f06;
      box-shadow: 0 0 12px rgba(232, 193, 90, 0.7);
      transform: scale(0);
      transition: transform 400ms cubic-bezier(0.3, 1.6, 0.5, 1);
    }
    .s-done .badge {
      transform: scale(1);
    }
    .f-receive .core {
      animation: receive 600ms ease-out;
    }
    @keyframes receive {
      0% {
        transform: scale(1.12);
        filter: brightness(1.8);
      }
      100% {
        transform: none;
        filter: none;
      }
    }
    .card {
      margin-top: 8px;
      padding: 6px 10px 7px;
      min-width: 112px;
      max-width: 150px;
      text-align: center;
      border-radius: 10px;
      background: linear-gradient(180deg, rgba(22, 19, 12, 0.92), rgba(9, 9, 12, 0.92));
      border: 1px solid rgba(232, 193, 90, 0.28);
      box-shadow:
        0 8px 24px rgba(0, 0, 0, 0.55),
        inset 0 1px 0 rgba(255, 255, 255, 0.05);
    }
    .name {
      font: 650 13.5px/1.2 var(--demo-sans);
      letter-spacing: 0.01em;
      color: #f6f1e4;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .meta {
      margin-top: 3px;
      display: flex;
      gap: 5px;
      justify-content: center;
      align-items: center;
      font: 600 10.5px/1 var(--font-mono, ui-monospace, monospace);
      letter-spacing: 0.07em;
      text-transform: uppercase;
      color: rgba(232, 193, 90, 0.85);
      white-space: nowrap;
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: rgba(232, 193, 90, 0.4);
    }
    .s-thinking .dot,
    .s-working .dot,
    .s-handoff .dot,
    .s-verifying .dot {
      background: var(--gold-hi);
      box-shadow: 0 0 8px var(--gold);
    }
    .s-done .dot {
      background: #9be38d;
      box-shadow: 0 0 8px rgba(155, 227, 141, 0.7);
    }
    .log {
      margin-top: 5px;
      font: 500 10.5px/1.35 var(--font-mono, ui-monospace, monospace);
      color: rgba(244, 241, 234, 0.72);
      text-align: left;
      max-height: 2.8em;
      overflow: hidden;
    }
    .log div {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      animation: line-in 380ms ease both;
    }
    .log div::before {
      content: "› ";
      color: rgba(232, 193, 90, 0.7);
    }
    @keyframes line-in {
      from {
        opacity: 0;
        transform: translateY(4px);
      }
    }
    .bwrap {
      position: absolute;
      bottom: calc(100% + 4px);
      left: 50%;
      width: max-content;
      max-width: 230px;
      transform: translateX(-24%);
    }
    .bwrap.c {
      transform: translateX(-50%);
    }
    .bwrap.r {
      transform: translateX(-78%);
    }
    .bubble {
      padding: 7px 11px;
      border-radius: 12px;
      font: 500 12.5px/1.38 var(--demo-sans);
      color: #f8f3e6;
      background: linear-gradient(180deg, rgba(34, 28, 14, 0.96), rgba(16, 14, 10, 0.96));
      border: 1px solid rgba(232, 193, 90, 0.5);
      box-shadow:
        0 10px 28px rgba(0, 0, 0, 0.6),
        0 0 18px rgba(232, 193, 90, 0.14);
      transform-origin: 50% 100%;
      animation: bubble-in 420ms cubic-bezier(0.2, 1.3, 0.4, 1) both;
    }
    @keyframes bubble-in {
      from {
        opacity: 0;
        transform: translateY(8px) scale(0.85);
      }
    }
    @media (max-width: 640px) {
      .node {
        width: 108px;
        margin-left: -54px;
      }
      .orb {
        width: 62px;
        height: 62px;
      }
      .core {
        width: 48px;
        height: 48px;
      }
      .logo {
        width: 22px;
        height: 22px;
      }
      .card {
        min-width: 86px;
        padding: 4px 7px 5px;
      }
      .name {
        font-size: 11px;
      }
      .log {
        display: none;
      }
      .bwrap {
        max-width: 150px;
      }
      .bubble {
        font-size: 11px;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .stage,
      .node,
      .upright {
        transition-duration: 1ms;
      }
      .halo,
      .orbit,
      .scan,
      .pop,
      .logo,
      .bubble {
        animation-duration: 1ms !important;
        animation-iteration-count: 1 !important;
      }
    }
  `;

  // ---- lifecycle -------------------------------------------------------

  override connectedCallback(): void {
    super.connectedCallback();
    window.__meshDemoLayer = this;
    this.ro = new ResizeObserver(() => this.measure());
    this.ro.observe(this);
    this.bind();
    document.addEventListener("visibilitychange", this.onVis);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    this.unsub = null;
    this.subscribedTo = null;
    this.ro?.disconnect();
    this.ro = null;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.flagTimer) clearTimeout(this.flagTimer);
    document.removeEventListener("visibilitychange", this.onVis);
    if (this.worldTimer) clearInterval(this.worldTimer);
    this.worldTimer = null;
    this.worldSync = null;
    if (window.__meshDemoLayer === this) window.__meshDemoLayer = undefined;
  }

  override firstUpdated(): void {
    this.size = { w: 0, h: 0 };
    this.measure();
  }

  override updated(changed: Map<string, unknown>): void {
    if (changed.has("client")) this.bind();
    if (changed.has("view") && changed.get("view") !== undefined) {
      this.relayout();
      this.kick();
    }
    if (changed.has("worldHost") && this.inMap) this.syncWorld();
    this.toggleAttribute(
      "hidden-empty",
      this.inMap ? !(this.worldSync?.mode === "sim" && this.model.agents.size > 0) : this.model.agents.size === 0 && !this.model.hideReal && !this.preview,
    );
  }

  private onVis = () => {
    if (!document.hidden) this.kick();
  };

  private bind(): void {
    const c = this.client;
    if (!c || c === this.subscribedTo) return;
    this.unsub?.();
    this.subscribedTo = c;
    this.unsub =
      c.subscribe?.((evt) => {
        if (evt.event === "mesh.demo") this.ingest(evt.payload as MeshDemoPayload);
        // Not synced yet (mounted before the socket was up): retry on the next event.
        else if (!this.synced && Date.now() - this.lastSyncTry > 3000) void this.resync();
      }) ?? null;
    void this.resync();
  }

  /** Pull the current puppets (after mount or a reconnect). */
  async resync(): Promise<void> {
    const c = this.client;
    if (!c?.request) return;
    this.lastSyncTry = Date.now();
    try {
      const snap = await c.request<MeshDemoPayload>("mesh.demo.state", {});
      this.synced = true;
      this.ingest({ ...snap, op: "snapshot" });
    } catch (err) {
      /* gateway without mesh.demo (older build) or not connected yet */
      // No demo methods here: stop polling an unknown method.
      if (/unknown method/i.test(String((err as Error)?.message ?? err))) this.synced = true;
    }
  }

  private measure(): void {
    // Layout px, not getBoundingClientRect(): the app shell applies CSS `zoom`
    // (UI scale), and the puppets are positioned in the layer's own CSS px.
    const r = { width: this.clientWidth, height: this.clientHeight };
    if (r.width === this.size.w && r.height === this.size.h) return;
    this.size = { w: r.width, h: r.height };
    // Bigger cards on big stages (a 1080p monitor at UI zoom), never below 1.
    // Big stages (a 1080p monitor at UI zoom) get bigger cards; small embedded
    // stages (the Director preview) get minis. Phones (< 640 px) keep full size.
    const fit = Math.min(r.width / 1150, r.height / 760);
    // Preview stages are always minis (a phone-width preview is still a small embed).
    this.cardScale = r.width < 640 && !this.preview ? 1 : Math.max(0.62, Math.min(1.45, fit));
    this.style.setProperty("--card-scale", this.cardScale.toFixed(3));
    this.relayout();
    const cv = this.canvas();
    if (cv) {
      // Backing store = on-screen pixels: layout px × UI zoom × DPR (capped), so a
      // zoomed shell never pays for pixels nobody sees.
      const visual = this.getBoundingClientRect().width / Math.max(1, r.width) || 1;
      const dpr = Math.min(2, window.devicePixelRatio || 1) * visual;
      cv.width = Math.max(1, Math.round(r.width * dpr));
      cv.height = Math.max(1, Math.round(r.height * dpr));
    }
    this.kick();
  }

  private canvas(): HTMLCanvasElement | null {
    return this.renderRoot.querySelector("canvas");
  }

  // ---- data ------------------------------------------------------------

  /** Feed one `mesh.demo` payload (public so tests/harnesses can drive it). */
  ingest(p: MeshDemoPayload): void {
    const ch = applyDemoPayload(this.model, p);
    const now = performance.now();
    if (ch.cleared) {
      this.particles = [];
      this.packets = [];
      this.rings = [];
      this.flags.clear();
      this.cam = { tx: 0, ty: 0, s: 1, focus: null };
    }
    this.relayout();
    for (const id of ch.spawned) {
      this.flag(id, "spawn", 900);
      this.burst(id, 34, now);
      this.flag(id, "plug", 1000, 260);
    }
    for (const id of ch.brainChanged) this.plug(id);
    for (const id of ch.stateChanged) {
      const a = this.model.agents.get(id);
      if (a?.state === "done") this.verified(id);
    }
    if (this.inMap) {
      this.syncWorld(ch.fx);
      this.tick++;
      return;
    }
    if (ch.fx) this.runFx(ch.fx);
    if (this.cam.focus && !this.model.agents.has(this.cam.focus)) this.cam = { tx: 0, ty: 0, s: 1, focus: null };
    this.tick++;
    this.kick();
  }

  private relayout(): void {
    const { w, h } = this.size;
    if (!w || !h) return;
    this.pos = layoutDemo(this.model, w, h, this.cardScale, this.view === "3d" ? 1.7 : 1);
    for (const [id, p] of this.pos) if (!this.cur.has(id)) this.cur.set(id, { ...p });
    for (const id of [...this.cur.keys()]) if (!this.pos.has(id)) this.cur.delete(id);
    this.moving = true;
    if (this.cam.focus) {
      const p = this.pos.get(this.cam.focus);
      if (p) this.cam = { ...focusTransform(p, w, h, this.cam.s), focus: this.cam.focus };
    }
  }

  // ---- fx --------------------------------------------------------------

  private runFx(fx: DemoFxView): void {
    const o = fx.opts ?? {};
    const num = (k: string, d: number) => (typeof o[k] === "number" ? (o[k] as number) : d);
    const now = performance.now();
    switch (fx.fx) {
      case "spawnBurst":
        if (fx.target) {
          this.flag(fx.target, "spawn", 900);
          this.burst(fx.target, num("count", 46), now);
        }
        break;
      case "brainPlug":
        if (fx.target) this.plug(fx.target);
        break;
      case "packets": {
        if (!fx.from || !fx.to) break;
        const count = Math.max(1, Math.min(24, num("count", 6)));
        const dur = Math.max(300, Math.min(6000, num("ms", 1150)));
        const gap = Math.max(40, num("gap", 140));
        for (let i = 0; i < count; i++)
          this.packets.push({ from: fx.from, to: fx.to, start: now + i * gap, dur, trail: [], arrived: false });
        break;
      }
      case "thinking":
        if (fx.target) this.flag(fx.target, "thinking", Math.max(400, Math.min(20000, num("ms", 3200))));
        break;
      case "progress":
        if (fx.target) {
          const a = this.model.agents.get(fx.target);
          const to = Math.max(0, Math.min(100, num("to", a?.progress ?? 100)));
          const from = Math.max(0, Math.min(100, num("from", 0)));
          this.progressAnim.set(fx.target, { from, to, start: now, dur: Math.max(300, num("ms", 1600)) });
        }
        break;
      case "verified":
        if (fx.target) this.verified(fx.target);
        break;
      case "focus":
        if (fx.target) {
          const p = this.pos.get(fx.target);
          if (p) this.cam = { ...focusTransform(p, this.size.w, this.size.h, num("zoom", 1.7)), focus: fx.target };
        }
        break;
      case "assemble":
        // formation is applied by the model; light the team up as they move in
        for (const id of fx.ids ?? []) {
          this.flag(id, "receive", 700, 500);
          this.rings.push({ id, start: now + 650, dur: 900, r0: 30, r1: 90, w: 2 });
        }
        this.cam = { tx: 0, ty: 0, s: 1, focus: null };
        break;
      case "resetCamera":
        this.cam = { tx: 0, ty: 0, s: 1, focus: null };
        break;
    }
  }

  private plug(id: string): void {
    this.flag(id, "plug", 1000);
    const now = performance.now();
    this.rings.push({ id, start: now + 520, dur: 650, r0: 26, r1: 64, w: 2.5 });
    window.setTimeout(() => this.burst(id, 14, performance.now(), 0.5), 520);
  }

  private verified(id: string): void {
    this.flag(id, "verified", 1800);
    const now = performance.now();
    this.rings.push({ id, start: now, dur: 900, r0: 30, r1: 120, w: 3 });
    this.rings.push({ id, start: now + 180, dur: 1100, r0: 30, r1: 170, w: 1.5 });
    this.burst(id, 40, now, 1.2);
  }

  private burst(id: string, count: number, now: number, power = 1): void {
    const p = this.cur.get(id) ?? this.pos.get(id);
    if (!p) return;
    if (this.reducedMotion) count = Math.min(count, 8);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.4;
      const sp = (1.6 + Math.random() * 3.4) * power;
      this.particles.push({
        x: p.x,
        y: p.y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 0,
        max: 46 + Math.random() * 34,
        r: 1 + Math.random() * 2.2,
        hue: i % 5 === 0 ? "white" : i % 3 === 0 ? "ember" : "gold",
      });
    }
    this.rings.push({ id, start: now, dur: 750, r0: 20, r1: 95 * power, w: 2 });
    if (this.particles.length > 900) this.particles.splice(0, this.particles.length - 900);
  }

  private flag(id: string, cls: string, ms: number, delay = 0): void {
    const set = () => {
      let m = this.flags.get(id);
      if (!m) this.flags.set(id, (m = new Map()));
      // restart CSS animations: drop, then re-add next frame
      if (m.has(cls)) {
        m.delete(cls);
        this.tick++;
        requestAnimationFrame(() => {
          this.flags.get(id)?.set(cls, performance.now() + ms);
          this.tick++;
          this.scheduleFlagSweep();
        });
        return;
      }
      m.set(cls, performance.now() + ms);
      this.tick++;
      this.scheduleFlagSweep();
    };
    if (delay) window.setTimeout(set, delay);
    else set();
  }

  private scheduleFlagSweep(): void {
    if (this.flagTimer) return;
    this.flagTimer = setTimeout(() => {
      this.flagTimer = null;
      const now = performance.now();
      let any = false;
      for (const m of this.flags.values())
        for (const [k, until] of m) {
          if (until <= now) {
            m.delete(k);
            this.tick++;
          } else any = true;
        }
      if (any) this.scheduleFlagSweep();
    }, 120);
  }

  // ---- animation loop --------------------------------------------------

  private needsFrames(): boolean {
    return (
      this.moving ||
      (this.model.links.size > 0 && !this.reducedMotion) ||
      this.particles.length > 0 ||
      this.packets.length > 0 ||
      this.rings.length > 0 ||
      this.progressAnim.size > 0 ||
      [...this.model.agents.values()].some((a) => a.state !== "idle" && a.state !== "done")
    );
  }

  private kick(): void {
    if (this.raf || document.hidden || this.inMap) return;
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (t: number) => {
    this.raf = 0;
    const dt = Math.min(50, t - this.lastFrame);
    this.lastFrame = t;
    this.fpsAcc.n++;
    this.fpsAcc.t += dt;
    if (this.fpsAcc.t >= 500) {
      window.__meshDemoFps = Math.round((this.fpsAcc.n * 1000) / this.fpsAcc.t);
      this.fpsAcc = { n: 0, t: 0 };
    }
    this.stepPositions(dt);
    this.draw(t, dt / 16.67);
    if (this.progressAnim.size) this.tick++;
    if (this.needsFrames() && !document.hidden) this.raf = requestAnimationFrame(this.frame);
    else {
      this.clearCanvasIfIdle();
    }
  };

  /** Ease drawn positions toward the layout (≈ the old 900 ms CSS ease-out) and move the cards directly. */
  private stepPositions(dt: number): void {
    if (!this.moving) return;
    const k = this.reducedMotion ? 1 : 1 - Math.exp(-dt / 170);
    let still = true;
    const els = this.renderRoot.querySelectorAll<HTMLElement>(".node[data-demo-id]");
    const byId = new Map<string, HTMLElement>();
    els.forEach((el) => byId.set(el.dataset.demoId ?? "", el));
    for (const [id, target] of this.pos) {
      const c = this.cur.get(id);
      if (!c) continue;
      const dx = target.x - c.x;
      const dy = target.y - c.y;
      if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) {
        c.x = target.x;
        c.y = target.y;
      } else {
        c.x += dx * k;
        c.y += dy * k;
        still = false;
      }
      const el = byId.get(id);
      if (el) el.style.transform = `translate3d(${c.x}px, ${c.y}px, 0)`;
    }
    if (still) this.moving = false;
  }

  private clearCanvasIfIdle(): void {
    const cv = this.canvas();
    const ctx = cv?.getContext("2d");
    if (cv && ctx && this.model.links.size === 0) ctx.clearRect(0, 0, cv.width, cv.height);
  }

  private draw(t: number, k: number): void {
    const cv = this.canvas();
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx || !this.size.w) return;
    const sc = cv.width / this.size.w;
    ctx.setTransform(sc, 0, 0, sc, 0, 0);
    ctx.clearRect(0, 0, this.size.w, this.size.h);
    const center = { x: this.size.w / 2, y: this.size.h / 2 };
    if (!this.reducedMotion) this.dash = (this.dash + 0.6 * k) % 1000;

    // links: soft gold glow + flowing dashes
    ctx.lineCap = "round";
    for (const l of this.model.links.values()) {
      const a = this.cur.get(l.from);
      const b = this.cur.get(l.to);
      if (!a || !b) continue;
      const c = linkControl(a, b, center);
      const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      g.addColorStop(0, `rgba(${GOLD}, 0.55)`);
      g.addColorStop(0.5, `rgba(${GOLD_HI}, 0.75)`);
      g.addColorStop(1, `rgba(${GOLD}, 0.55)`);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(c.x, c.y, b.x, b.y);
      ctx.strokeStyle = `rgba(${GOLD}, 0.12)`;
      ctx.lineWidth = 9;
      ctx.stroke();
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([2, 9]);
      ctx.lineDashOffset = -this.dash;
      ctx.stroke();
      ctx.setLineDash([]);
      if (l.label) {
        const m = quadAt(a, c, b, 0.5);
        ctx.font = "600 10px ui-monospace, monospace";
        ctx.textAlign = "center";
        ctx.fillStyle = `rgba(${GOLD}, 0.8)`;
        ctx.fillText(l.label.toUpperCase(), m.x, m.y - 8);
      }
    }

    // packets along the link curve, with comet trails
    ctx.globalCompositeOperation = "lighter";
    this.packets = this.packets.filter((pk) => {
      const a = this.cur.get(pk.from);
      const b = this.cur.get(pk.to);
      if (!a || !b) return false;
      const u = (t - pk.start) / pk.dur;
      if (u < 0) return true;
      const c = linkControl(a, b, center);
      const p = quadAt(a, c, b, easeInOutCubic(Math.min(1, u)));
      pk.trail.push(p);
      if (pk.trail.length > 14) pk.trail.shift();
      for (let i = 0; i < pk.trail.length; i++) {
        const q = pk.trail[i]!;
        const f = i / pk.trail.length;
        ctx.fillStyle = `rgba(${GOLD}, ${0.05 + f * 0.35})`;
        ctx.beginPath();
        ctx.arc(q.x, q.y, 1.5 + f * 3, 0, Math.PI * 2);
        ctx.fill();
      }
      const rg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 14);
      rg.addColorStop(0, `rgba(255, 250, 230, 1)`);
      rg.addColorStop(0.35, `rgba(${GOLD_HI}, 0.85)`);
      rg.addColorStop(1, `rgba(${GOLD}, 0)`);
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
      ctx.fill();
      if (u >= 1 && !pk.arrived) {
        pk.arrived = true;
        this.flag(pk.to, "receive", 600);
        this.rings.push({ id: pk.to, start: t, dur: 500, r0: 24, r1: 58, w: 1.5 });
      }
      return u < 1.05;
    });

    // shock rings
    this.rings = this.rings.filter((r) => {
      const p = this.cur.get(r.id);
      const u = (t - r.start) / r.dur;
      if (!p) return false;
      if (u < 0) return true;
      if (u >= 1) return false;
      const e = 1 - (1 - u) ** 3;
      ctx.strokeStyle = `rgba(${GOLD_HI}, ${0.75 * (1 - u)})`;
      ctx.lineWidth = r.w * (1 - u * 0.6);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r.r0 + (r.r1 - r.r0) * e, 0, Math.PI * 2);
      ctx.stroke();
      return true;
    });

    // spark particles
    this.particles = this.particles.filter((p) => {
      p.life += k;
      if (p.life >= p.max) return false;
      p.x += p.vx * k;
      p.y += p.vy * k;
      p.vx *= 0.955 ** k;
      p.vy *= 0.955 ** k;
      const f = 1 - p.life / p.max;
      const col = p.hue === "white" ? "255, 248, 225" : p.hue === "ember" ? EMBER : GOLD_HI;
      ctx.fillStyle = `rgba(${col}, ${f})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * (0.5 + f), 0, Math.PI * 2);
      ctx.fill();
      return true;
    });
    ctx.globalCompositeOperation = "source-over";

    // progress tweens finish
    for (const [id, pa] of this.progressAnim) if (t - pa.start > pa.dur + 50) this.progressAnim.delete(id);
  }

  // ---- render ----------------------------------------------------------

  private shownProgress(a: DemoAgentView): number {
    const pa = this.progressAnim.get(a.id);
    if (!pa) return a.progress;
    const u = Math.min(1, Math.max(0, (performance.now() - pa.start) / pa.dur));
    return pa.from + (pa.to - pa.from) * easeInOutCubic(u);
  }

  private logo(a: DemoAgentView) {
    const id = brainLogoId(a.brain);
    const mark = id ? providerLogoMark(id) : null;
    if (mark) return svg`<svg viewBox=${mark.viewBox} fill="currentColor" aria-hidden="true">${mark.body}</svg>`;
    return html`<img src="/providers/infinibot.png" alt="" />`;
  }

  private renderNode(a: DemoAgentView) {
    const p = this.cur.get(a.id) ?? this.pos.get(a.id);
    if (!p) return nothing;
    const f = this.flags.get(a.id);
    const fl = f ? [...f.keys()].map((k) => (k === "spawn" ? k : `f-${k}`)) : [];
    const team = this.model.formation;
    const dim = team && !team.includes(a.id);
    const prog = this.shownProgress(a);
    const R = 39;
    const C = 2 * Math.PI * R;
    const showRing = prog > 0 || a.state === "working" || a.state === "verifying";
    // speech bubbles open toward the stage centre so they never clip at an edge
    const side = p.x > this.size.w * 0.66 ? "r" : p.x < this.size.w * 0.34 ? "l" : "c";
    const cls = ["node", `s-${a.state}`, dim ? "dim" : "", ...fl].join(" ");
    return html`<div
      class=${cls}
      data-demo-id=${a.id}
      data-demo="true"
      data-state=${a.state}
      style="transform: translate3d(${p.x}px, ${p.y}px, 0)"
    >
      <div class="upright">
        <div class="pop">
          <div class="orb">
            ${a.say ? html`<div class="bwrap ${side}"><div class="bubble">${a.say}</div></div>` : nothing}
            <div class="halo"></div>
            ${showRing
              ? html`<svg class="ring" viewBox="-42 -42 84 84">
                  <circle class="track" r=${R}></circle>
                  <circle class="val" r=${R} stroke-dasharray=${C} stroke-dashoffset=${C * (1 - prog / 100)}></circle>
                </svg>`
              : nothing}
            <div class="orbit"></div>
            <div class="core">
              <div class="socket"></div>
              <div class="logo" title=${BRAIN_LABEL[a.brain]}>${this.logo(a)}</div>
              <div class="scan"></div>
            </div>
            <svg class="check" viewBox="0 0 84 84"><path d="M24 44 L37 56 L61 30"></path></svg>
            <div class="badge">
              <svg width="11" height="11" viewBox="0 0 12 12"
                ><path d="M2 6.5 L5 9 L10 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"
              /></svg>
            </div>
            ${showRing && a.state !== "done" ? html`<div class="pct">${Math.round(prog)}%</div>` : nothing}
          </div>
          <div class="card">
            <div class="name">${a.name}</div>
            <div class="meta">
              <span class="dot"></span><span>${STATE_LABEL[a.state]}</span><span>·</span><span>${a.role}</span>
            </div>
            ${a.log.length ? html`<div class="log">${a.log.slice(-2).map((l) => html`<div>${l}</div>`)}</div>` : nothing}
          </div>
        </div>
      </div>
    </div>`;
  }

  override render() {
    void this.tick;
    if (this.inMap) {
      // The real map draws the demo team; only a small honest label, bottom-left, off the map's centre.
      return this.worldSync?.mode === "sim" && this.model.agents.size
        ? html`<div class="sim-badge" role="status" aria-label="Simulated demo team">
            <span class="sim-dot"></span>Demo team · simulated · nothing runs or sends
          </div>`
        : nothing;
    }
    const agents = [...this.model.agents.values()];
    // 3D: the floor tilts away from the camera; cards counter-rotate to stand up on it.
    const tilt = this.view === "3d" ? "rotateX(56deg) translateY(-6%)" : "";
    const { tx, ty, s } = this.cam;
    return html`
      <svg width="0" height="0" style="position:absolute" aria-hidden="true">
        <defs>
          <linearGradient id="ib-demo-gold" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#ffe296"></stop>
            <stop offset="1" stop-color="#b88a2a"></stop>
          </linearGradient>
        </defs>
      </svg>
      <div class="veil ${this.model.hideReal ? "on" : ""}"></div>
      <div class="persp">
        <div class="tilt" style=${tilt ? `transform:${tilt}` : ""}>
          <div class="stage" style="transform: translate3d(${tx}px, ${ty}px, 0) scale(${s})">
            <div class="floor ${agents.length || this.preview ? "on" : ""}"></div>
            <canvas></canvas>
            ${agents.map((a) => this.renderNode(a))}
          </div>
        </div>
      </div>
      ${agents.length ? html`<div class="vignette"></div>` : nothing}
    `;
  }
}
