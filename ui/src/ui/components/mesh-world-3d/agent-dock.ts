/**
 * <mesh-agent-dock> — talk to, call and work with any agent straight from the
 * 3D Agent Mesh.
 *
 * Desktop: a right-side glass panel next to the canvas. Phone: a bottom sheet
 * (peek / half / full, drag the handle or flick), safe-area aware, lifted over
 * the on-screen keyboard (visualViewport) so the chat composer stays visible.
 *
 * Tabs reuse the app's real building blocks — nothing here is a toy copy:
 *   Chat      <agent-chat-modal integrated locked-agent session-suffix="contact">
 *             — the same streaming chat as the sidebar dock, on the agent's ONE
 *             stable contact session (`agent:<id>:contact`), so the sidebar
 *             contact, the Chat page and the 3D world share one conversation.
 *   Call      the voice-call path (<chat-call-button> → `infinibot:voice-call`
 *             → call-store), bound to that same session; live phase, mute,
 *             agent/mic level meters.
 *   Docs      documents.* RPCs (same store as the Documents page): this
 *             agent's docs + recent docs, an inline viewer, <ib-doc-editor>
 *             editing with save, and "New doc" (tagged `agent:<id>`).
 *   Activity  live task / tool / progress / recent beats + quick actions
 *             (open the chat page, Agent focus, stop, follow, task, message).
 *
 * `embedded`: no chrome (handle / header / tab bar) and fills its parent — the
 * Office agent control modal (views/office3d/agent-control) hosts the same
 * Chat / Call / Docs panels inside its own full-size tabbed modal.
 *
 * The host (mesh-world-3d) owns selection; this element only emits:
 *   dock-close, dock-tab {tab}, dock-sheet {snap}, dock-pin {pin}, dock-action {act}.
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { keyed } from "lit/directives/keyed.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { icons } from "../../icons";
import { renderBrandAvatar } from "../../chat/brand-avatar";
import { toSanitizedMarkdownHtml } from "../../markdown/render";
import { slugify } from "../../lib/slugs";
import { inferBasePathFromPathname } from "../../navigation";
import type { CallState } from "../../views/voice-robovoice/console-state.js";
import type { DocDetail, DocSummary } from "../../views/documents/model";
import "../agent-chat-modal";
import "../chat-call-button";
import {
  CONTACT_STATUS_COLOR,
  CONTACT_STATUS_LABEL,
  DOCK_TABS,
  agentDocTag,
  docTiedToAgent,
  keyboardInset,
  sheetHeight,
  sheetSnapFor,
  type ContactStatus,
  type DockTab,
  type SheetSnap,
} from "./pinned-world";

type Client = {
  request: <T = unknown>(method: string, params?: unknown) => Promise<T>;
};

/** Live activity the host shows on the Activity tab (mesh-world-3d PanelData subset). */
export interface DockActivity {
  stateLabel: string;
  tone: string;
  task: string;
  tool: string;
  progress: number | null;
  elapsed: string;
  zone: string;
  recent: Array<{ text: string; ago: string }>;
  running: boolean;
  following: boolean;
  canTask: boolean;
  hasRun: boolean;
}

const TAB_LABEL: Record<DockTab, string> = { chat: "Chat", call: "Call", docs: "Docs", activity: "Activity" };
const TAB_ICON: Record<DockTab, unknown> = { chat: icons.messageSquare, call: icons.phone, docs: icons.fileText, activity: icons.activity };
const hex = (n: number) => "#" + n.toString(16).padStart(6, "0");

type DocMode = { kind: "list" } | { kind: "view"; id: string } | { kind: "edit"; id: string };

@customElement("mesh-agent-dock")
export class MeshAgentDock extends LitElement {
  @property({ attribute: false }) client: Client | null = null;
  @property() agentId = "";
  /** The agent's stable contact session key (`agent:<id>:contact`). */
  @property() sessionKey = "";
  @property() name = "";
  @property({ type: Boolean }) pinned = false;
  @property({ type: Boolean }) canPin = true;
  @property() status: ContactStatus = "idle";
  @property() nodeLabel: string | null = null;
  @property({ type: Number }) unread = 0;
  @property({ attribute: false }) activity: DockActivity | null = null;
  @property() tab: DockTab = "chat";
  @property({ type: Boolean, reflect: true }) mobile = false;
  /** Chrome-less: just the active tab's panel, filling the parent (agent control modal). */
  @property({ type: Boolean, reflect: true }) embedded = false;

  @state() private snap: SheetSnap = "half";
  @state() private dragH: number | null = null;
  @state() private kb = 0;
  @state() private call: CallState | null = null;
  @state() private levels = { agent: 0, mic: 0 };
  @state() private muted = false;
  @state() private docs: DocSummary[] = [];
  @state() private docsLoading = false;
  @state() private docsError: string | null = null;
  @state() private docQuery = "";
  @state() private docHits: Array<{ id: string; title: string; snippet: string }> | null = null;
  @state() private docMode: DocMode = { kind: "list" };
  @state() private doc: DocDetail | null = null;
  @state() private docBusy = false;
  @state() private docNote: { text: string; err?: boolean; href?: string } | null = null;
  @state() private editorReady = false;

  private draftBody: string | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubCall: (() => void) | null = null;
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private drag: { y: number; h: number; t: number; lastY: number; lastT: number } | null = null;
  private voice: typeof import("../../views/voice-robovoice/call-store.js") | null = null;

  static override styles = css`
    :host {
      --gold: var(--g-primary, #d4af37);
      --line: color-mix(in srgb, var(--gold) 28%, transparent);
      --ink: #ece6d6;
      --dim: rgba(236, 230, 214, 0.62);
      position: absolute;
      z-index: 8;
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      color: var(--ink);
      font-family: Inter, "Space Grotesk", system-ui, sans-serif;
      background:
        linear-gradient(165deg, color-mix(in srgb, var(--gold) 7%, transparent), transparent 38%),
        color-mix(in srgb, #08080b 84%, transparent);
      border: 1px solid var(--line);
      backdrop-filter: blur(18px) saturate(150%);
      -webkit-backdrop-filter: blur(18px) saturate(150%);
      box-shadow: 0 18px 60px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.04);
      overflow: hidden;
      contain: layout paint;
    }
    :host(:not([mobile])) {
      top: 58px;
      right: 10px;
      bottom: 10px;
      width: min(440px, calc(100% - 20px), 44vw);
      min-width: min(360px, calc(100% - 20px));
      border-radius: 16px;
    }
    :host([mobile]) {
      left: 0;
      right: 0;
      bottom: var(--kb, 0px);
      border-radius: 18px 18px 0 0;
      border-bottom: 0;
      padding-bottom: env(safe-area-inset-bottom, 0px);
      max-height: calc(100% - var(--kb, 0px));
      transition: height 0.22s cubic-bezier(0.22, 1, 0.36, 1);
    }
    :host([mobile][dragging]) {
      transition: none;
    }
    :host([embedded]) {
      position: relative;
      inset: auto;
      top: auto;
      right: auto;
      bottom: auto;
      left: auto;
      width: 100%;
      min-width: 0;
      height: 100%;
      max-height: none;
      border: 0;
      border-radius: 0;
      padding-bottom: 0;
      background: transparent;
      box-shadow: none;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      transition: none;
    }
    :host([embedded]) .grab,
    :host([embedded]) header,
    :host([embedded]) nav {
      display: none;
    }
    * {
      box-sizing: border-box;
    }
    button {
      all: unset;
      box-sizing: border-box;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      min-height: 34px;
      padding: 6px 10px;
      border-radius: 9px;
      font-size: 12px;
      color: var(--ink);
      white-space: nowrap;
      transition: background 0.15s, color 0.15s;
    }
    button:hover,
    button:focus-visible {
      background: color-mix(in srgb, var(--gold) 15%, transparent);
      color: var(--gold);
    }
    button:disabled {
      opacity: 0.4;
      cursor: not-allowed;
    }
    button svg {
      width: 15px;
      height: 15px;
    }
    @media (pointer: coarse) {
      button {
        min-height: 44px;
      }
    }
    .grab {
      display: none;
      touch-action: none;
      padding: 8px 0 2px;
      cursor: grab;
    }
    :host([mobile]) .grab {
      display: flex;
      justify-content: center;
    }
    .grab i {
      width: 42px;
      height: 5px;
      border-radius: 3px;
      background: color-mix(in srgb, var(--ink) 30%, transparent);
    }
    header {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px 12px 10px 14px;
      border-bottom: 1px solid color-mix(in srgb, var(--gold) 14%, transparent);
      min-width: 0;
    }
    :host([mobile]) header {
      padding-top: 4px;
      touch-action: none;
    }
    .brand {
      width: 26px;
      height: 26px;
      flex: none;
      opacity: 0.95;
    }
    .brand img {
      width: 26px;
      height: 26px;
      object-fit: contain;
    }
    .chat-logo-avatar--mark {
      object-view-box: inset(18% 18% 18% 18%);
    }
    .who {
      flex: 1;
      min-width: 0;
    }
    .who h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 650;
      letter-spacing: 0.01em;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .who .sub {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 2px;
      font-size: 11px;
      color: var(--dim);
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
    }
    .ring {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      flex: none;
      border: 2px solid currentColor;
      box-shadow: 0 0 8px currentColor;
    }
    .node {
      padding: 1px 6px;
      border-radius: 6px;
      border: 1px solid var(--line);
      color: var(--gold);
      font-size: 10px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .hbtns {
      display: flex;
      gap: 2px;
      flex: none;
    }
    .hbtns button {
      padding: 6px 8px;
    }
    nav {
      display: flex;
      gap: 4px;
      padding: 8px 10px;
      border-bottom: 1px solid color-mix(in srgb, var(--gold) 10%, transparent);
    }
    nav button {
      flex: 1;
      min-width: 0;
      padding: 7px 6px;
      font-size: 11.5px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--dim);
      position: relative;
    }
    nav button[aria-selected="true"] {
      color: #0b0b0d;
      background: var(--gold);
      font-weight: 700;
    }
    nav .badge {
      position: absolute;
      top: 2px;
      right: 4px;
      min-width: 16px;
      height: 16px;
      padding: 0 4px;
      border-radius: 8px;
      background: #ef4444;
      color: #fff;
      font-size: 9.5px;
      line-height: 16px;
      text-align: center;
      letter-spacing: 0;
    }
    .body {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .pad {
      padding: 14px;
      overflow: auto;
      flex: 1;
      min-height: 0;
      overscroll-behavior: contain;
    }
    agent-chat-modal {
      flex: 1;
      min-height: 0;
      --ib-chat-integrated-min-h: 0px;
    }
    /* Call */
    .call {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
      padding: 22px 14px;
      text-align: center;
    }
    .orb {
      position: relative;
      width: 128px;
      height: 128px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: radial-gradient(circle at 50% 40%, color-mix(in srgb, var(--gold) 26%, #0b0b0d), #07070a 70%);
      border: 2px solid var(--orb, var(--line));
      box-shadow: 0 0 calc(18px + var(--lvl, 0) * 60px) color-mix(in srgb, var(--orb, var(--gold)) 70%, transparent);
      transform: scale(calc(1 + var(--lvl, 0) * 0.12));
      transition: transform 0.08s linear, box-shadow 0.08s linear;
    }
    .orb svg {
      width: 40px;
      height: 40px;
      color: var(--gold);
    }
    .orb.live::after {
      content: "";
      position: absolute;
      inset: -10px;
      border-radius: 50%;
      border: 2px solid var(--orb);
      opacity: 0.5;
      animation: ring 1.6s ease-out infinite;
    }
    @keyframes ring {
      from {
        transform: scale(0.92);
        opacity: 0.7;
      }
      to {
        transform: scale(1.25);
        opacity: 0;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .orb.live::after {
        animation: none;
      }
    }
    .phase {
      font-size: 13px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--gold);
    }
    .meters {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 6px 10px;
      width: min(280px, 100%);
      font-size: 11px;
      color: var(--dim);
      align-items: center;
    }
    .meter {
      height: 6px;
      border-radius: 3px;
      background: rgba(255, 255, 255, 0.07);
      overflow: hidden;
    }
    .meter i {
      display: block;
      height: 100%;
      background: linear-gradient(90deg, var(--gold), #f5e9c8);
      transition: width 0.08s linear;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      justify-content: center;
    }
    .primary {
      background: var(--gold);
      color: #0b0b0d;
      font-weight: 700;
      padding: 9px 16px;
    }
    .primary:hover,
    .primary:focus-visible {
      background: #f0cf63;
      color: #0b0b0d;
    }
    .ghost {
      border: 1px solid var(--line);
    }
    .transcript {
      width: 100%;
      max-height: 180px;
      overflow: auto;
      text-align: left;
      font-size: 12.5px;
      line-height: 1.45;
      border-top: 1px solid color-mix(in srgb, var(--gold) 12%, transparent);
      padding-top: 10px;
    }
    .transcript p {
      margin: 0 0 6px;
    }
    .transcript b {
      color: var(--gold);
      font-weight: 600;
      margin-right: 6px;
    }
    .hint {
      font-size: 12px;
      color: var(--dim);
      line-height: 1.45;
      max-width: 320px;
    }
    .err {
      color: #f87171;
    }
    /* Docs */
    .docbar {
      display: flex;
      gap: 6px;
      padding: 10px 12px;
      border-bottom: 1px solid color-mix(in srgb, var(--gold) 10%, transparent);
      align-items: center;
    }
    .docbar input {
      all: unset;
      flex: 1;
      min-width: 0;
      font-size: 13px;
      padding: 8px 10px;
      border-radius: 9px;
      border: 1px solid var(--line);
      background: rgba(255, 255, 255, 0.03);
    }
    .section {
      font-size: 10.5px;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: var(--gold);
      margin: 6px 0 6px;
    }
    .doc {
      display: flex;
      width: 100%;
      justify-content: flex-start;
      text-align: left;
      gap: 10px;
      padding: 9px 10px;
      white-space: normal;
      align-items: flex-start;
    }
    .doc .t {
      font-size: 13px;
      font-weight: 600;
      display: block;
    }
    .doc .s {
      font-size: 11.5px;
      color: var(--dim);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .doc svg {
      margin-top: 2px;
      color: var(--gold);
    }
    .doctitle {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 10px 12px;
      border-bottom: 1px solid color-mix(in srgb, var(--gold) 10%, transparent);
      min-width: 0;
    }
    .doctitle h3 {
      flex: 1;
      min-width: 0;
      margin: 0;
      font-size: 14px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .md {
      font-size: 13.5px;
      line-height: 1.6;
      word-wrap: break-word;
    }
    .md :is(h1, h2, h3) {
      color: #f5e9c8;
      line-height: 1.25;
    }
    .md pre {
      overflow: auto;
      padding: 10px;
      border-radius: 8px;
      background: rgba(0, 0, 0, 0.35);
    }
    .md a {
      color: var(--gold);
    }
    ib-doc-editor {
      display: block;
      min-height: 260px;
      --g-primary: var(--gold);
    }
    .note {
      margin: 8px 12px 10px;
      font-size: 12px;
      color: var(--gold);
    }
    .note a {
      color: inherit;
      margin-left: 6px;
    }
    /* Activity */
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid currentColor;
      font-size: 11px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .task {
      margin: 12px 0 8px;
      font-size: 13.5px;
      line-height: 1.45;
    }
    .bar {
      height: 5px;
      border-radius: 3px;
      background: rgba(255, 255, 255, 0.07);
      overflow: hidden;
      margin-bottom: 12px;
    }
    .bar i {
      display: block;
      height: 100%;
      background: var(--gold);
    }
    dl {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 5px 12px;
      margin: 0 0 12px;
      font-size: 12px;
    }
    dt {
      color: var(--dim);
    }
    dd {
      margin: 0;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .acts {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }
    .acts button {
      border: 1px solid var(--line);
      justify-content: flex-start;
    }
    .recent {
      margin-top: 14px;
      font-size: 12px;
      color: var(--dim);
    }
    .recent div {
      display: flex;
      justify-content: space-between;
      gap: 10px;
      padding: 4px 0;
      border-bottom: 1px dashed rgba(255, 255, 255, 0.06);
    }
  `;

  // ── lifecycle ──

  override connectedCallback(): void {
    super.connectedCallback();
    window.visualViewport?.addEventListener("resize", this.onViewport);
    window.visualViewport?.addEventListener("scroll", this.onViewport);
    void import("../../views/voice-robovoice/call-store.js").then((m) => {
      if (!this.isConnected) return;
      this.voice = m;
      this.unsubCall = m.voiceCall.subscribe((s) => {
        this.call = s;
        this.syncLevelTimer();
      });
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.visualViewport?.removeEventListener("resize", this.onViewport);
    window.visualViewport?.removeEventListener("scroll", this.onViewport);
    this.unsubCall?.();
    this.unsubCall = null;
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.levelTimer = null;
    void this.flushSave();
  }

  override willUpdate(changed: PropertyValues): void {
    if (changed.has("agentId") && changed.get("agentId") !== undefined) {
      this.docMode = { kind: "list" };
      this.doc = null;
      this.docs = [];
      this.docHits = null;
      this.docQuery = "";
      this.docNote = null;
    }
  }

  override updated(changed: PropertyValues): void {
    if ((changed.has("tab") || changed.has("agentId")) && this.tab === "docs" && !this.docs.length && !this.docsLoading) void this.loadDocs();
    if (changed.has("tab") || changed.has("agentId")) this.syncLevelTimer();
    if (this.embedded) {
      this.style.height = "";
    } else if (this.mobile) {
      const vh = this.hostHeight();
      const h = this.dragH ?? (this.kb ? Math.max(sheetHeight("half", vh), vh - this.kb - 58) : sheetHeight(this.snap, vh));
      this.style.height = `${Math.round(Math.min(h, vh - this.kb))}px`;
    } else this.style.height = "";
    this.style.setProperty("--kb", `${this.kb}px`);
  }

  /** The 3D world element we sit in (our parent is its shadow root). */
  private hostEl(): HTMLElement | null {
    const root = this.getRootNode() as ShadowRoot | Document;
    return (root instanceof ShadowRoot ? (root.host as HTMLElement) : this.parentElement) ?? null;
  }

  private hostHeight(): number {
    return this.hostEl()?.clientHeight || window.innerHeight;
  }

  /** Current sheet snap (host pauses the scene while it is full). */
  get sheetSnap(): SheetSnap {
    return this.kb ? "full" : this.snap;
  }

  setSnap(snap: SheetSnap): void {
    if (snap === this.snap) return;
    this.snap = snap;
    this.emit("dock-sheet", { snap });
  }

  private emit(name: string, detail: unknown = {}): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private readonly onViewport = (): void => {
    // Only the part of OUR host the keyboard covers: when the app shell already
    // shrinks to the visual viewport, the overlap is 0 and nothing moves twice.
    let kb = 0;
    const vv = window.visualViewport;
    if (this.mobile && vv && keyboardInset(window.innerHeight, vv) > 0) {
      const r = this.hostEl()?.getBoundingClientRect();
      kb = r ? Math.max(0, Math.round(r.bottom - (vv.offsetTop + vv.height))) : keyboardInset(window.innerHeight, vv);
    }
    if (kb !== this.kb) {
      const wasFull = this.sheetSnap === "full";
      this.kb = kb;
      if ((this.sheetSnap === "full") !== wasFull) this.emit("dock-sheet", { snap: this.sheetSnap });
    }
  };

  // ── sheet drag ──

  private onGrabDown(e: PointerEvent): void {
    if (!this.mobile) return;
    if ((e.target as HTMLElement).closest("button")) return;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    const h = this.getBoundingClientRect().height;
    const t = performance.now();
    this.drag = { y: e.clientY, h, t, lastY: e.clientY, lastT: t };
    this.setAttribute("dragging", "");
  }

  private onGrabMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    const vh = this.hostHeight();
    this.dragH = Math.max(140, Math.min(vh - 8, d.h + (d.y - e.clientY)));
    d.lastY = e.clientY;
    d.lastT = performance.now();
  }

  private onGrabUp(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    this.removeAttribute("dragging");
    const moved = Math.abs(e.clientY - d.y);
    const vh = this.hostHeight();
    if (moved < 6) {
      // Tap on the handle: cycle peek → half → full → peek.
      this.dragH = null;
      this.setSnap(this.snap === "peek" ? "half" : this.snap === "half" ? "full" : "peek");
      return;
    }
    const dt = Math.max(1, performance.now() - d.t);
    const v = (e.clientY - d.y) / dt;
    const h = this.dragH ?? d.h;
    this.dragH = null;
    // Dragged well below peek: close.
    if (h < sheetHeight("peek", vh) * 0.6) {
      this.emit("dock-close");
      return;
    }
    this.setSnap(sheetSnapFor(h, vh, v));
  }

  // ── call ──

  private syncLevelTimer(): void {
    const live = !!this.call && ["starting", "connecting", "active"].includes(this.call.phase) && this.isThisCall();
    const want = live && this.tab === "call";
    if (want && !this.levelTimer) {
      this.levelTimer = setInterval(() => {
        const l = this.voice?.voiceCall.levels();
        if (!l) return;
        const mic = Math.max(0, Math.min(1, l.mic?.level ?? 0));
        this.levels = { agent: Math.max(0, Math.min(1, l.agentLevel || 0)), mic };
      }, 100);
    } else if (!want && this.levelTimer) {
      clearInterval(this.levelTimer);
      this.levelTimer = null;
      this.levels = { agent: 0, mic: 0 };
    }
  }

  private isThisCall(): boolean {
    const c = this.call;
    if (!c) return false;
    return c.sessionKey ? c.sessionKey === this.sessionKey : c.agentId === this.agentId;
  }

  private async toggleMute(): Promise<void> {
    this.muted = !this.muted;
    await this.voice?.voiceCall.setMuted(this.muted);
  }

  // ── docs ──

  private async loadDocs(): Promise<void> {
    const c = this.client;
    if (!c) {
      this.docsError = "Not connected to the gateway";
      return;
    }
    this.docsLoading = true;
    this.docsError = null;
    try {
      const res = await c.request<{ nodes: DocSummary[] }>("documents.tree", {});
      this.docs = (res?.nodes ?? []).filter((n) => n.kind === "doc" && !n.deletedAt);
    } catch (err) {
      this.docsError = `Couldn't load documents: ${(err as Error)?.message ?? err}`;
    } finally {
      this.docsLoading = false;
    }
  }

  private docLists(): { mine: DocSummary[]; recent: DocSummary[] } {
    const byUpdated = [...this.docs].sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));
    const mine = byUpdated.filter((d) => docTiedToAgent(d, this.agentId, this.name));
    const mineIds = new Set(mine.map((d) => d.id));
    return { mine: mine.slice(0, 30), recent: byUpdated.filter((d) => !mineIds.has(d.id)).slice(0, 10) };
  }

  private async searchDocs(q: string): Promise<void> {
    this.docQuery = q;
    if (!q.trim()) {
      this.docHits = null;
      return;
    }
    try {
      const res = await this.client?.request<{ hits: Array<{ id: string; kind: string; title: string; snippet: string }> }>("documents.search", { query: q, limit: 30 });
      if (this.docQuery !== q) return;
      this.docHits = (res?.hits ?? []).filter((h) => h.kind === "doc");
    } catch {
      this.docHits = [];
    }
  }

  private async openDoc(id: string, edit = false): Promise<void> {
    await this.flushSave();
    this.docBusy = true;
    this.docNote = null;
    try {
      const d = await this.client!.request<DocDetail>("documents.get", { id });
      this.doc = d;
      this.draftBody = null;
      this.docMode = edit ? { kind: "edit", id } : { kind: "view", id };
      if (edit) await this.ensureEditor();
    } catch (err) {
      this.docNote = { text: `Couldn't open: ${(err as Error)?.message ?? err}`, err: true };
    } finally {
      this.docBusy = false;
    }
  }

  private async ensureEditor(): Promise<void> {
    if (this.editorReady) return;
    await import("../doc-editor/doc-editor.js");
    this.editorReady = true;
  }

  private async startEdit(): Promise<void> {
    if (!this.doc) return;
    await this.ensureEditor();
    this.draftBody = null;
    this.docMode = { kind: "edit", id: this.doc.node.id };
  }

  private onDocChange(md: string): void {
    this.draftBody = md;
    this.docNote = { text: "Editing…" };
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flushSave(), 1500);
  }

  /** Save pending edits (documents.update — the Documents page's own save RPC). */
  async flushSave(): Promise<boolean> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const d = this.doc;
    const body = this.draftBody;
    if (!d || body === null || !this.client) return true;
    if (body === (d.body ?? "")) {
      this.draftBody = null;
      return true;
    }
    this.docNote = { text: "Saving…" };
    try {
      const res = await this.client.request<{ node: DocSummary }>("documents.update", { id: d.node.id, body, snapshot: true });
      if (this.doc?.node.id === d.node.id) {
        this.doc = { ...d, node: res?.node ?? d.node, body };
        if (this.draftBody === body) this.draftBody = null;
      }
      this.docs = this.docs.map((n) => (n.id === d.node.id && res?.node ? res.node : n));
      this.docNote = { text: "Saved to Documents", href: this.docHref(d.node) };
      this.emit("dock-doc-saved", { id: d.node.id });
      return true;
    } catch (err) {
      this.docNote = { text: `Save failed: ${(err as Error)?.message ?? err}`, err: true };
      return false;
    }
  }

  private async newDoc(): Promise<void> {
    if (!this.client) return;
    await this.flushSave();
    this.docBusy = true;
    try {
      const title = `${this.name || this.agentId} — notes ${new Date().toLocaleDateString()}`;
      const res = await this.client.request<{ node: DocSummary }>("documents.create", {
        kind: "doc",
        title,
        parentId: null,
        body: `# ${title}\n\n`,
        tags: [agentDocTag(this.agentId)],
      });
      if (res?.node) {
        this.docs = [res.node, ...this.docs];
        await this.openDoc(res.node.id, true);
        this.docNote = { text: "New doc created in Documents", href: this.docHref(res.node) };
      }
    } catch (err) {
      this.docNote = { text: `Couldn't create: ${(err as Error)?.message ?? err}`, err: true };
    } finally {
      this.docBusy = false;
    }
  }

  private docHref(n: Pick<DocSummary, "id" | "title">): string {
    const base = inferBasePathFromPathname(window.location.pathname);
    return `${base && base !== "/" ? base.replace(/\/+$/, "") : ""}/notes/${encodeURIComponent(slugify(n.title || "doc", n.id))}`;
  }

  private openDocumentsPage(n: Pick<DocSummary, "id" | "title">): void {
    void this.flushSave().then(() => {
      window.history.pushState({}, "", this.docHref(n));
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
  }

  private async backToList(): Promise<void> {
    await this.flushSave();
    this.docMode = { kind: "list" };
    this.doc = null;
  }

  // ── render ──

  private setTab(t: DockTab): void {
    if (t === this.tab) return;
    if (this.tab === "docs") void this.flushSave();
    this.tab = t;
    this.emit("dock-tab", { tab: t });
  }

  override render() {
    const tone = hex(CONTACT_STATUS_COLOR[this.status]);
    return html`
      <div
        class="grab"
        aria-hidden="true"
        @pointerdown=${(e: PointerEvent) => this.onGrabDown(e)}
        @pointermove=${(e: PointerEvent) => this.onGrabMove(e)}
        @pointerup=${(e: PointerEvent) => this.onGrabUp(e)}
        @pointercancel=${(e: PointerEvent) => this.onGrabUp(e)}
      ><i></i></div>
      <header
        @pointerdown=${(e: PointerEvent) => this.onGrabDown(e)}
        @pointermove=${(e: PointerEvent) => this.onGrabMove(e)}
        @pointerup=${(e: PointerEvent) => this.onGrabUp(e)}
        @pointercancel=${(e: PointerEvent) => this.onGrabUp(e)}
      >
        <span class="brand">${renderBrandAvatar("brand-img", "InfiniBot")}</span>
        <div class="who">
          <h2 data-testid="dock-agent-name">${this.name || this.agentId}</h2>
          <div class="sub">
            <span class="ring" style="color:${tone}" aria-hidden="true"></span>
            <span data-testid="dock-status">${CONTACT_STATUS_LABEL[this.status]}</span>
            <span>· ${this.agentId}</span>
            ${this.nodeLabel ? html`<span class="node" title="Runs on node ${this.nodeLabel}">${this.nodeLabel}</span>` : nothing}
          </div>
        </div>
        <div class="hbtns">
          ${this.canPin
            ? html`<button
                data-testid="dock-pin"
                title=${this.pinned ? "Unpin — removes it from your sidebar Agents" : "Pin — adds it to your sidebar Agents"}
                aria-pressed=${this.pinned ? "true" : "false"}
                style=${this.pinned ? "color:var(--gold)" : ""}
                @click=${() => this.emit("dock-pin", { pin: !this.pinned })}
              >${icons.pin}${this.mobile ? nothing : html`<span>${this.pinned ? "Pinned" : "Pin"}</span>`}</button>`
            : nothing}
          <button
            data-testid="dock-customize-character"
            title="Customize character — look, colours, portrait, voice"
            aria-label="Customize character"
            @click=${() => this.emit("dock-action", { act: "character" })}
          >${icons.palette}${this.mobile ? nothing : html`<span>Character</span>`}</button>
          <button title="Close (Esc)" aria-label="Close agent dock" data-testid="dock-close" @click=${() => this.emit("dock-close")}>${icons.x}</button>
        </div>
      </header>
      <nav role="tablist" aria-label="Agent dock">
        ${DOCK_TABS.map(
          (t) => html`<button
            role="tab"
            data-tab=${t}
            aria-selected=${this.tab === t ? "true" : "false"}
            @click=${() => this.setTab(t)}
          >${TAB_ICON[t]}<span>${TAB_LABEL[t]}</span>${t === "chat" && this.unread > 0 && this.tab !== "chat" ? html`<span class="badge">${this.unread > 99 ? "99+" : this.unread}</span>` : nothing}</button>`,
        )}
      </nav>
      <div class="body" role="tabpanel" data-testid="dock-panel-${this.tab}">${this.renderTab()}</div>
    `;
  }

  private renderTab() {
    switch (this.tab) {
      case "chat":
        return keyed(
          this.agentId,
          html`<agent-chat-modal
            integrated
            locked-agent
            agent-id=${this.agentId}
            session-suffix="contact"
            .client=${this.client}
            data-testid="dock-chat"
          ></agent-chat-modal>`,
        );
      case "call":
        return this.renderCall();
      case "docs":
        return this.renderDocs();
      default:
        return this.renderActivity();
    }
  }

  private renderCall() {
    const c = this.call;
    const mine = this.isThisCall();
    const phase = c && mine ? c.phase : "idle";
    const live = phase === "starting" || phase === "connecting" || phase === "active";
    const busyElsewhere = !!c && !mine && ["starting", "connecting", "active"].includes(c.phase);
    const speaking = mine && c?.agentState === "speaking";
    const lvl = live ? Math.max(this.levels.agent, speaking ? 0.25 : 0) : 0;
    const orb = live ? hex(CONTACT_STATUS_COLOR["in-call"]) : "";
    const phaseText =
      phase === "active"
        ? speaking
          ? `${this.name} is speaking`
          : c?.agentState === "thinking"
            ? "Thinking…"
            : c?.agentState === "listening"
              ? "Listening"
              : "On call"
        : phase === "starting" || phase === "connecting"
          ? "Connecting…"
          : phase === "failed"
            ? "Call failed"
            : phase === "ended"
              ? "Call ended"
              : "Ready to call";
    const lines = mine ? (c?.transcript ?? []).slice(-8) : [];
    return html`<div class="pad"><div class="call" data-testid="dock-call" data-phase=${phase}>
      <div class="orb ${live ? "live" : ""}" style="--lvl:${lvl.toFixed(2)};${orb ? `--orb:${orb}` : ""}" aria-hidden="true">${icons.phone}</div>
      <div class="phase" data-testid="dock-call-phase">${phaseText}</div>
      <div class="hint">
        ${live
          ? html`Voice call with <b>${this.name}</b> on its contact chat — replies and the transcript land in the Chat tab.`
          : busyElsewhere
            ? "A voice call is already running in another chat. End it first."
            : html`Talk to <b>${this.name}</b> with your voice. The call runs on InfiniBot's own voice and is bound to this agent's chat.`}
        ${phase === "failed" && c?.error ? html`<div class="err">${c.error}</div>` : nothing}
      </div>
      <div class="row">
        <chat-call-button show-label source="mesh3d" .sessionKey=${this.sessionKey} .agentId=${this.agentId} data-testid="dock-call-button"></chat-call-button>
        ${live
          ? html`<button class="ghost" aria-pressed=${this.muted ? "true" : "false"} @click=${() => this.toggleMute()}>${this.muted ? icons.volumeMute : icons.mic}${this.muted ? "Unmute" : "Mute"}</button>`
          : nothing}
        ${live && c?.playback === "blocked"
          ? html`<button class="primary" @click=${() => void this.voice?.voiceCall.enableAudio()}>${icons.volumeUp}Tap to hear</button>`
          : nothing}
      </div>
      ${live
        ? html`<div class="meters" aria-label="Audio levels">
            <span>${this.name}</span><div class="meter"><i style="width:${Math.round(this.levels.agent * 100)}%"></i></div>
            <span>You</span><div class="meter"><i style="width:${Math.round(this.levels.mic * 100)}%"></i></div>
          </div>`
        : nothing}
      ${lines.length
        ? html`<div class="transcript">${lines.map((l) => html`<p><b>${l.who === "you" ? "You" : this.name}</b>${l.text}</p>`)}</div>`
        : nothing}
    </div></div>`;
  }

  private renderDocs() {
    const mode = this.docMode;
    if (mode.kind !== "list" && this.doc) {
      const d = this.doc;
      const editing = mode.kind === "edit";
      return html`
        <div class="doctitle">
          <button title="Back to documents" aria-label="Back" @click=${() => this.backToList()}>${icons.arrowLeft}</button>
          <h3 data-testid="dock-doc-title">${d.node.title || "Untitled"}</h3>
          ${editing
            ? html`<button class="primary" data-testid="dock-doc-save" @click=${() => void this.flushSave()}>${icons.save}Save</button>
                <button class="ghost" @click=${() => void this.flushSave().then((ok) => ok && (this.docMode = { kind: "view", id: d.node.id }))}>${icons.eye}View</button>`
            : html`<button class="primary" data-testid="dock-doc-edit" @click=${() => this.startEdit()}>${icons.edit}Edit</button>`}
          <button title="Open on the Documents page" aria-label="Open on the Documents page" @click=${() => this.openDocumentsPage(d.node)}>${icons.externalLink}</button>
        </div>
        ${this.docNote ? this.renderDocNote() : nothing}
        <div class="pad">
          ${editing
            ? this.editorReady
              ? html`<ib-doc-editor
                  data-testid="dock-doc-editor"
                  .value=${d.body ?? ""}
                  placeholder="Start writing — type / for blocks"
                  @doc-change=${(e: CustomEvent<{ markdown: string }>) => this.onDocChange(e.detail.markdown)}
                  @doc-save=${() => void this.flushSave()}
                ></ib-doc-editor>`
              : html`<div class="hint">Loading editor…</div>`
            : d.body?.trim()
              ? html`<div class="md" data-testid="dock-doc-view">${unsafeHTML(toSanitizedMarkdownHtml(d.body))}</div>`
              : d.extracted
                ? html`<div class="md" data-testid="dock-doc-view"><pre>${d.extracted.slice(0, 6000)}</pre></div>`
                : html`<div class="hint">This document is empty. Tap Edit to write.</div>`}
        </div>
      `;
    }
    const { mine, recent } = this.docLists();
    const hits = this.docHits;
    return html`
      <div class="docbar">
        <input
          type="search"
          placeholder="Search documents"
          aria-label="Search documents"
          .value=${this.docQuery}
          @input=${(e: InputEvent) => void this.searchDocs((e.target as HTMLInputElement).value)}
        />
        <button class="primary" data-testid="dock-doc-new" ?disabled=${this.docBusy} @click=${() => this.newDoc()}>${icons.plus}New doc</button>
      </div>
      ${this.docNote ? this.renderDocNote() : nothing}
      <div class="pad" data-testid="dock-docs-list">
        ${this.docsLoading ? html`<div class="hint">Loading documents…</div>` : nothing}
        ${this.docsError ? html`<div class="hint err">${this.docsError} <button class="ghost" @click=${() => this.loadDocs()}>Retry</button></div>` : nothing}
        ${hits
          ? html`<div class="section">Search results</div>
              ${hits.length ? hits.map((h) => this.docRow(h.id, h.title, h.snippet)) : html`<div class="hint">No documents match.</div>`}`
          : html`<div class="section">${this.name}'s documents</div>
              ${mine.length
                ? mine.map((d) => this.docRow(d.id, d.title, d.preview ?? ""))
                : html`<div class="hint">No documents for ${this.name} yet. "New doc" creates one tied to this agent — it shows on the Documents page too.</div>`}
              <div class="section" style="margin-top:14px">Recent documents</div>
              ${recent.length ? recent.map((d) => this.docRow(d.id, d.title, d.preview ?? "")) : this.docsLoading ? nothing : html`<div class="hint">No documents yet.</div>`}`}
      </div>
    `;
  }

  private renderDocNote() {
    const n = this.docNote!;
    return html`<div class="note ${n.err ? "err" : ""}" role="status" data-testid="dock-doc-note">${n.text}${n.href
      ? html`<a
          href=${n.href}
          @click=${(e: Event) => {
            e.preventDefault();
            if (this.doc) this.openDocumentsPage(this.doc.node);
          }}
        >Open in Documents</a>`
      : nothing}</div>`;
  }

  private docRow(id: string, title: string, snippet: string) {
    return html`<button class="doc" data-doc-id=${id} @click=${() => this.openDoc(id)}>
      ${icons.fileText}
      <span><span class="t">${title || "Untitled"}</span>${snippet ? html`<span class="s">${snippet.slice(0, 160)}</span>` : nothing}</span>
    </button>`;
  }

  private renderActivity() {
    const a = this.activity;
    const act = (name: string) => () => this.emit("dock-action", { act: name });
    return html`<div class="pad" data-testid="dock-activity">
      ${a
        ? html`<span class="chip" style="color:${a.tone}"><span class="ring" style="width:7px;height:7px"></span>${a.stateLabel}</span>
            <div class="task">${a.task || (a.hasRun ? "No task reported" : `${this.name} is ready — message or call it.`)}</div>
            ${a.progress !== null ? html`<div class="bar" aria-label="Progress ${Math.round(a.progress)}%"><i style="width:${Math.round(a.progress)}%"></i></div>` : nothing}
            <dl>
              ${a.tool ? html`<dt>Tool</dt><dd>${a.tool}</dd>` : nothing}
              <dt>Where</dt><dd>${a.zone || "—"}</dd>
              <dt>Runtime</dt><dd>${a.elapsed}</dd>
              <dt>Session</dt><dd title=${this.sessionKey}>${this.sessionKey}</dd>
            </dl>`
        : html`<div class="task">${this.name} is ready — message or call it.</div>`}
      <div class="acts">
        <button data-act="open-session" @click=${act("open-session")}>${icons.messageSquare}Open chat page</button>
        <button data-act="message" @click=${() => this.setTab("chat")}>${icons.send}Message</button>
        <button data-act="call" @click=${() => this.setTab("call")}>${icons.phone}Call</button>
        <button data-act="details" ?disabled=${!a?.hasRun} @click=${act("details")}>${icons.externalLink}Agent focus</button>
        <button data-act="character" data-testid="dock-character" title="Customize this agent's character on the mesh" @click=${act("character")}>${icons.person}Character</button>
        <button data-act="follow" aria-pressed=${a?.following ? "true" : "false"} @click=${act("follow")}>${icons.target}${a?.following ? "Following" : "Follow"}</button>
        <button data-act="stop" ?disabled=${!a?.running} @click=${act("stop")}>${icons.stop}Stop</button>
        ${a?.canTask ? html`<button data-act="task" @click=${act("task")}>${icons.kanban}Task</button>` : nothing}
      </div>
      ${a?.recent.length
        ? html`<div class="recent"><div class="section">Recent</div>${a.recent.map((r) => html`<div><span>${r.text}</span><span>${r.ago}</span></div>`)}</div>`
        : nothing}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mesh-agent-dock": MeshAgentDock;
  }
}
