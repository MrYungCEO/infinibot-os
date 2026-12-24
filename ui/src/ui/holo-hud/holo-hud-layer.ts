/**
 * <holo-hud-layer> — the Holographic HUD mode of hand control.
 *
 * The camera feed fills the screen (mirrored, on-device only) and floating
 * glass panels sit on top of it like an AR interface. Every panel comes from
 * the generic registry (./registry.ts) and can be grabbed, moved, resized,
 * pinned and flung closed — by hand (the hand-control bridge sends real DOM
 * pointer / wheel / contextmenu events) or by mouse / touch.
 *
 * Gestures (default hand-control mapping):
 *   index pinch tap  → press a button / open a row's detail card
 *   pinch + drag     → grab a panel by its header, or its corner to resize
 *   fast drag + open → fling the panel off screen (closes it; pinned panels never fling)
 *   middle pinch     → radial menu at the cursor (summon any data)
 *   ring pinch zoom  → scale the panel under the cursor
 *   two-finger       → scroll a panel's list
 *   thumbs up        → talk to Infini (voice)
 *   fist hold / Esc  → hand control off; the HUD closes and the camera is released
 *
 * Safety: the HUD is read-only. Approvals are view-only; destructive,
 * payment, trading, approval and secret actions never exist here and the
 * hand-control safety guard blocks them anywhere else.
 *
 * Toggles: the Holo pill beside the Hand orb, Ctrl+Alt+G, ?holo=1, the
 * BroadcastChannel "infinibot-holo-hud" (desktop orb), and ui_control view
 * "holo_hud" (voice / agents).
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { attachViewController, type RegistrationHandle } from "../control-bus.js";
import { handController, type HandController, type HandSnapshot } from "../hand-control/controller.js";
import { getGpuModeState, overrideAutoGpuMode } from "../perf/gpu-mode.js";
import { defaultVoiceSessionKey, getDefaultVoiceAgentId } from "../voice-default-agent.js";
import { icons as navIcons, type IconName } from "../icons.js";
import { HoloGestureDetector, PICKER_GESTURES, PICKER_GESTURE_LABELS, type PickerGesture } from "./gestures.js";
import { holoIcon } from "./icons.js";
import { MEGA_NAV_PRESENCE_EVENT, megaNavHostsLaunchers } from "../components/mega-nav-presence.js";
import { LIVE_PAGE_CAP, embedUrl, holoPages, livePagePanels, searchPages, type HoloPage } from "./pages.js";
import {
  LAYOUT_SLOTS,
  QualityGovernor,
  bringToFront,
  clamp,
  defaultLayout,
  fitPanel,
  isFling,
  loadStore,
  maskTitle,
  maskValue,
  panelId,
  placeNew,
  saveStore,
  snapPanel,
  type DragSample,
  type HoloLayoutStore,
  type HoloPanel,
  type QualityPref,
  type QualityTier,
} from "./layout.js";
import { holoErrorText, holoSource, holoSources, matchHoloSource, type HoloItem } from "./registry.js";

type GatewayLike = { request: <T = unknown>(method: string, params?: unknown) => Promise<T> } | null;

export const HOLO_CHANNEL = "infinibot-holo-hud";
const PICKER_KEY = "infinibot.holoHud.pickerGesture";

function loadPickerGesture(): PickerGesture {
  try {
    const v = localStorage.getItem(PICKER_KEY) as PickerGesture | null;
    return v && PICKER_GESTURES.includes(v) ? v : "bloom";
  } catch {
    return "bloom";
  }
}

/**
 * While the HUD covers the screen, the page underneath stops rendering (it is fully hidden anyway):
 * routed content + sidebars only — overlays (toasts, voice call, approvals) stay live.
 */
function ensureCoverStyle(): void {
  if (document.getElementById("holo-hud-cover")) return;
  const st = document.createElement("style");
  st.id = "holo-hud-cover";
  st.textContent = [
    'html[data-holo-hud="on"] .shell > main',
    'html[data-holo-hud="on"] .shell > nav',
    'html[data-holo-hud="on"] .shell > header',
    'html[data-holo-hud="on"] .shell > .topbar',
    'html[data-holo-hud="on"] .shell > ib-simple-sidebar',
    'html[data-holo-hud="on"] .shell > agent-chat-sidebar',
  ].join(",\n") + " { visibility: hidden !important; content-visibility: hidden !important; }";
  document.head.appendChild(st);
}

/** Running inside a frame (a live page panel, a Grid embed) → the HUD never mounts there. */
function framed(): boolean {
  try {
    return window.top !== window.self;
  } catch {
    return true;
  }
}

interface SourceData {
  items: HoloItem[];
  error: string | null;
  loading: boolean;
  at: number;
}

interface DragState {
  id: string;
  kind: "move" | "resize";
  startX: number;
  startY: number;
  orig: HoloPanel;
  samples: DragSample[];
  el: HTMLElement;
}

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)"; // easeOutQuint

function reducedMotion(): boolean {
  try {
    return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  } catch {
    return false;
  }
}

/**
 * Inside a live HUD page panel (?holo=panel in a frame): the page is a secondary view, so its animation
 * frames are capped (~15 fps) to keep the HUD itself smooth. One-shot callbacks still run, just later.
 */
function capPanelFrames(): void {
  try {
    if (!framed() || new URLSearchParams(location.search).get("holo") !== "panel") return;
    const w = window as Window & { __holoPanelCap?: boolean };
    if (w.__holoPanelCap) return;
    w.__holoPanelCap = true;
    const raf = window.requestAnimationFrame.bind(window);
    const caf = window.cancelAnimationFrame.bind(window);
    const live = new Map<number, number>();
    let seq = 2_000_000_000;
    let gate = -Infinity; // timestamp of the frame that is allowed to run callbacks
    window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      const id = seq++;
      const step = (ts: number) => {
        if (ts !== gate && ts - gate < 64) {
          live.set(id, raf(step));
          return;
        }
        if (ts !== gate) gate = ts; // every callback due in this frame runs together
        live.delete(id);
        cb(ts);
      };
      live.set(id, raf(step));
      return id;
    };
    window.cancelAnimationFrame = (id: number): void => {
      const native = live.get(id);
      if (native !== undefined) {
        caf(native);
        live.delete(id);
      } else caf(id);
    };
  } catch {
    /* not in a browser */
  }
}
capPanelFrames();

@customElement("holo-hud-layer")
export class HoloHudLayer extends LitElement {
  @property({ attribute: false }) client: GatewayLike = null;
  /** The top-bar mega-nav lists Holo mode: the floating launcher hides while it is on screen. */
  @state() private launcherHosted = megaNavHostsLaunchers();
  private onPresence = () => {
    this.launcherHosted = megaNavHostsLaunchers();
  };

  @state() private open = false;
  @state() private panels: HoloPanel[] = [];
  @state() private data: Record<string, SourceData> = {};
  @state() private privacy = false;
  @state() private qualityPref: QualityPref = "auto";
  @state() private tier: QualityTier = "high";
  @state() private radial: { x: number; y: number } | null = null;
  @state() private layoutsOpen = false;
  @state() private toast: string | null = null;
  @state() private hand: HandSnapshot | null = null;
  @state() private zoom = 1;
  @state() private vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  @state() private vh = typeof window !== "undefined" ? window.innerHeight : 900;
  @state() private paintFps = 0;
  @state() private flinging: Record<string, { dx: number; dy: number }> = {};
  @state() private hot: string | null = null;
  @state() private pickerOpen = false;
  @state() private pickerQuery = "";
  @state() private pickerSel: string[] = [];
  @state() private pickerGesture: PickerGesture = loadPickerGesture();
  @state() private listening = false;

  private ctl: HandController | null = null;
  private store: HoloLayoutStore = loadStore();
  private unsub: Array<() => void> = [];
  private drag: DragState | null = null;
  private governor = new QualityGovernor("high");
  private rafId = 0;
  private frames = 0;
  private fpsAt = 0;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private startedHand = false;
  private handSeenOn = false;
  private testStream: MediaStream | null = null;
  private channel: BroadcastChannel | null = null;
  private viewHandle: RegistrationHandle | null = null;
  private rm = reducedMotion();
  private detector = new HoloGestureDetector(loadPickerGesture());
  private readonly inFrame = framed();
  private collapsedHandPanel = false;
  private compactTried = false;
  private gpuOverridden = false;

  // ── lifecycle ──────────────────────────────────────────────────────────
  connectedCallback(): void {
    super.connectedCallback();
    if (this.inFrame) return;
    this.ctl = handController();
    this.privacy = this.store.privacy;
    this.qualityPref = this.store.quality;
    this.unsub.push(this.ctl.subscribe((s) => this.onHand(s)));
    window.addEventListener("keydown", this.onKey, true);
    window.addEventListener("resize", this.onResize);
    try {
      this.channel = new BroadcastChannel(HOLO_CHANNEL);
      this.channel.onmessage = (e: MessageEvent) => {
        const t = (e.data as { type?: string })?.type;
        if (t === "toggle") this.toggle();
        else if (t === "open") void this.openHud();
        else if (t === "close") this.closeHud();
      };
    } catch {
      this.channel = null;
    }
    this.viewHandle = attachViewController(this.viewController());
    this.exposeTestHooks();
    window.addEventListener(MEGA_NAV_PRESENCE_EVENT, this.onPresence);
    this.launcherHosted = megaNavHostsLaunchers();
    try {
      if (new URLSearchParams(location.search).get("holo") === "1") setTimeout(() => void this.openHud(), 400);
    } catch {
      /* no location */
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(MEGA_NAV_PRESENCE_EVENT, this.onPresence);
    for (const u of this.unsub) u();
    this.unsub = [];
    window.removeEventListener("keydown", this.onKey, true);
    window.removeEventListener("resize", this.onResize);
    this.channel?.close();
    this.viewHandle?.unregister();
    this.stopLoops();
  }

  protected updated(): void {
    const probe = this.renderRoot.querySelector<HTMLElement>(".zprobe");
    if (probe) {
      const z = probe.getBoundingClientRect().width / 100;
      if (z > 0.2 && z < 5 && Math.abs(z - this.zoom) > 0.001) this.zoom = z;
    }
    if (this.open) this.attachVideo();
  }

  // ── hand control link ─────────────────────────────────────────────────
  private onHand(s: HandSnapshot): void {
    const prev = this.hand;
    this.hand = s;
    if (!this.open) return;
    if (s.enabled) this.handSeenOn = true;
    if (!this.compactTried && (s.enabled || s.starting)) this.compactTried = this.handPanelCompact(true);
    if (s.enabled && !this.pickerOpen && !s.paused && this.detector.feed({ t: performance.now(), pose: s.state?.pose ?? null, cursor: s.state?.cursor ?? null })) {
      this.openPicker();
    }
    // Hand control went off (fist, Esc, Off, orb) → the HUD closes and the camera is released.
    if (prev?.enabled && !s.enabled && !s.starting && this.handSeenOn) {
      this.closeHud(true);
      this.flash("Holographic HUD closed — camera released");
    }
  }

  private videoEl(): HTMLVideoElement | null {
    return this.renderRoot.querySelector<HTMLVideoElement>("video.cam");
  }

  private attachVideo(): void {
    const v = this.videoEl();
    if (!v) return;
    const src = (this.ctl?.cameraVideo()?.srcObject as MediaStream | null) ?? this.testStream;
    if (v.srcObject !== src) {
      v.srcObject = src;
      if (src) void v.play().catch(() => undefined);
    }
  }

  private cameraState(): { on: boolean; label: string; kind: "camera" | "test" | "off" | "starting" | "error" } {
    const s = this.hand;
    if (s?.starting) return { on: false, label: "Starting camera", kind: "starting" };
    if (s?.enabled && s.source === "camera") return { on: true, label: "Camera on · stays on this device", kind: "camera" };
    if (this.testStream) return { on: true, label: "Test feed · no camera", kind: "test" };
    if (s?.enabled && s.source === "scripted") return { on: false, label: "Simulated hand · no camera", kind: "test" };
    if (s?.error) return { on: false, label: s.error, kind: "error" };
    return { on: false, label: "Camera off", kind: "off" };
  }

  // ── open / close ──────────────────────────────────────────────────────
  toggle(): void {
    if (this.open) this.closeHud();
    else void this.openHud();
  }

  async openHud(opts: { source?: "camera" | "scripted" } = {}): Promise<void> {
    if (this.open) return;
    this.vw = window.innerWidth;
    this.vh = window.innerHeight;
    this.store = loadStore();
    const cur = this.store.current.length ? this.store.current : defaultLayout(this.vw, this.vh);
    this.panels = cur.map((p) => fitPanel(p, this.vw, this.vh));
    this.privacy = this.store.privacy;
    this.qualityPref = this.store.quality;
    // A full-screen mode the owner just asked for: lift the "auto → low while a local LLM runs" frame cap
    // (same as the 2D mesh does). An explicit Low / No-GPU choice is respected → lite tier.
    const gpu = getGpuModeState();
    if (gpu.pref === "auto" && gpu.mode !== "full") {
      overrideAutoGpuMode("full");
      this.gpuOverridden = true;
    }
    if (gpu.pref === "low" || gpu.pref === "none") this.governor = new QualityGovernor("lite");
    this.tier = this.qualityPref === "auto" ? this.governor.tier : this.qualityPref;
    this.radial = null;
    this.layoutsOpen = false;
    this.open = true;
    this.handSeenOn = false;
    document.documentElement.dataset.holoHud = "on";
    ensureCoverStyle();
    this.broadcast();
    this.startLoops();
    this.refreshAll(true);
    const h = this.ctl?.snapshot();
    if (h && !h.enabled && !h.starting) {
      this.startedHand = true;
      await this.ctl?.enable(opts.source ?? "camera");
    } else {
      this.startedHand = false;
    }
    if (this.ctl?.snapshot().enabled) this.handSeenOn = true;
    this.compactTried = false;
    setTimeout(() => {
      if (!this.compactTried) this.compactTried = this.handPanelCompact(true);
    }, 250);
  }

  /** The hand-control status card would cover HUD panels: slim it while the HUD is open, restore after. */
  private handPanelCompact(on: boolean): boolean {
    try {
      const layer = document.querySelector("hand-control-layer") ?? this.findDeep("HAND-CONTROL-LAYER");
      const hud = layer?.shadowRoot?.querySelector(".hud");
      if (!hud) return false;
      const compact = hud.classList.contains("compact");
      if (on && !compact) {
        hud.querySelector<HTMLButtonElement>("button.mini")?.click();
        this.collapsedHandPanel = true;
      } else if (!on && compact && this.collapsedHandPanel) {
        hud.querySelector<HTMLButtonElement>("button.mini")?.click();
        this.collapsedHandPanel = false;
      }
      return true;
    } catch {
      return false;
    }
  }

  private findDeep(tag: string, root: Document | ShadowRoot = document): Element | null {
    for (const el of root.querySelectorAll("*")) {
      if (el.tagName === tag) return el;
      if (el.shadowRoot) {
        const f = this.findDeep(tag, el.shadowRoot);
        if (f) return f;
      }
    }
    return null;
  }

  closeHud(fromHand = false): void {
    if (!this.open) return;
    this.persist();
    this.open = false;
    this.radial = null;
    this.layoutsOpen = false;
    this.pickerOpen = false;
    this.drag = null;
    const v = this.videoEl();
    if (v) v.srcObject = null;
    delete document.documentElement.dataset.holoHud;
    this.stopLoops();
    this.handPanelCompact(false);
    if (this.gpuOverridden) {
      overrideAutoGpuMode(null);
      this.gpuOverridden = false;
    }
    // If the HUD turned the camera on, exiting turns it off again (camera released).
    if (!fromHand && this.startedHand) void this.ctl?.disable("button");
    this.startedHand = false;
    this.broadcast();
  }

  private broadcast(): void {
    try {
      this.channel?.postMessage({ type: "state", open: this.open });
    } catch {
      /* closed */
    }
  }

  // ── loops: paint FPS + quality governor, data refresh ────────────────
  private startLoops(): void {
    this.stopLoops();
    this.frames = 0;
    this.fpsAt = performance.now();
    const tick = (t: number) => {
      this.frames += 1;
      if (t - this.fpsAt >= 1000) {
        this.paintFps = Math.round((this.frames * 1000) / (t - this.fpsAt));
        this.frames = 0;
        this.fpsAt = t;
        if (this.qualityPref === "auto" && !document.hidden) {
          const next = this.governor.sample(this.paintFps);
          if (next !== this.tier) this.tier = next;
        }
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
    this.refreshTimer = setInterval(() => this.refreshAll(false), 5000);
  }

  private stopLoops(): void {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = null;
  }

  // ── data ──────────────────────────────────────────────────────────────
  private async fetchRpc(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const c = this.client;
    if (!c) throw new Error("Gateway not connected");
    return await Promise.race([
      c.request(method, params ?? {}),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 15_000)),
    ]);
  }

  private refreshAll(force: boolean): void {
    const ids = new Set(this.panels.map((p) => (p.source === "detail" ? p.parent : p.source === "page" ? undefined : p.source)).filter((x): x is string => !!x));
    for (const id of ids) void this.load(id, force);
  }

  private async load(id: string, force = false): Promise<void> {
    const src = holoSource(id);
    if (!src) return;
    const cur = this.data[id];
    if (cur?.loading) return;
    if (!force && cur && Date.now() - cur.at < (src.refreshMs ?? 30_000)) return;
    this.data = { ...this.data, [id]: { items: cur?.items ?? [], error: null, loading: true, at: cur?.at ?? 0 } };
    try {
      const items = await src.load((m, p) => this.fetchRpc(m, p));
      this.data = { ...this.data, [id]: { items, error: null, loading: false, at: Date.now() } };
    } catch (err) {
      this.data = { ...this.data, [id]: { items: cur?.items ?? [], error: holoErrorText(err), loading: false, at: Date.now() } };
    }
  }

  // ── panel ops ─────────────────────────────────────────────────────────
  private persist(): void {
    this.store = { ...this.store, current: this.panels, privacy: this.privacy, quality: this.qualityPref };
    saveStore(this.store);
  }

  private setPanels(next: HoloPanel[]): void {
    this.panels = next;
    this.persist();
  }

  summon(sourceId: string, at?: { x: number; y: number } | null): HoloPanel | null {
    const src = holoSource(sourceId);
    if (!src) return null;
    const existing = this.panels.find((p) => p.source === sourceId);
    if (existing) {
      this.setPanels(bringToFront(this.panels, existing.id));
      this.pulse(existing.id);
      return existing;
    }
    const p = placeNew(sourceId, at ?? null, this.vw, this.vh, this.panels);
    this.setPanels([...this.panels, p]);
    void this.load(sourceId, true);
    return p;
  }

  private openDetail(parent: HoloPanel, item: HoloItem): void {
    const existing = this.panels.find((p) => p.source === "detail" && p.parent === parent.source && p.itemId === item.id);
    if (existing) {
      this.setPanels(bringToFront(this.panels, existing.id));
      return;
    }
    // Next to its list panel, on whichever side has room.
    const phone = this.vw < 700;
    const w = phone ? 0.94 : 0.24;
    const right = parent.x + parent.w + 0.012;
    const x = phone ? 0.03 : right + w <= 1 ? right : parent.x - w - 0.012;
    const z = this.panels.reduce((m, p) => Math.max(m, p.z), 0) + 1;
    const p = fitPanel({ id: panelId("d"), source: "detail", parent: parent.source, itemId: item.id, x, y: phone ? 0.2 : parent.y, w, h: phone ? 0.5 : 0.44, pinned: false, z }, this.vw, this.vh);
    this.setPanels([...this.panels, p]);
  }

  closePanel(id: string, fling?: { vx: number; vy: number }): void {
    const p = this.panels.find((x) => x.id === id);
    if (!p) return;
    if (fling && !this.rm) {
      const k = 520;
      this.flinging = { ...this.flinging, [id]: { dx: fling.vx * k, dy: fling.vy * k } };
      setTimeout(() => {
        const { [id]: _gone, ...rest } = this.flinging;
        this.flinging = rest;
        this.setPanels(this.panels.filter((x) => x.id !== id));
      }, 240);
      return;
    }
    this.setPanels(this.panels.filter((x) => x.id !== id));
  }

  // ── page picker + live page panels ────────────────────────────────────
  openPicker(query = ""): void {
    if (!this.open) return;
    this.pickerOpen = true;
    this.pickerQuery = query;
    this.pickerSel = [];
    this.radial = null;
    this.layoutsOpen = false;
  }

  private togglePick(tab: string): void {
    this.pickerSel = this.pickerSel.includes(tab) ? this.pickerSel.filter((t) => t !== tab) : [...this.pickerSel, tab];
  }

  /** Open several pages at once as panels, tiled from the centre. */
  openPages(tabs: string[]): HoloPanel[] {
    const pages = holoPages();
    const out: HoloPanel[] = [];
    let next = [...this.panels];
    tabs.forEach((tab, i) => {
      const pg = pages.find((p) => p.tab === tab);
      if (!pg) return;
      const existing = next.find((p) => p.source === "page" && p.route === pg.route);
      if (existing) {
        next = bringToFront(next.map((p) => (p.id === existing.id ? { ...p, min: false } : p)), existing.id);
        out.push(existing);
        return;
      }
      const phone = this.vw < 700;
      const w = phone ? 0.94 : pg.embed ? 0.4 : 0.26;
      const h = phone ? 0.62 : pg.embed ? 0.62 : 0.3;
      const cols = Math.min(3, tabs.length);
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = phone ? 0.03 : 0.5 - (cols * w) / 2 + col * (w + 0.01) - (cols > 1 ? 0.005 : 0);
      const y = phone ? 0.19 + row * 0.03 : 0.13 + row * 0.06;
      const z = next.reduce((m, p) => Math.max(m, p.z), 0) + 1;
      const p = fitPanel({ id: panelId("pg"), source: "page", route: pg.route, label: pg.title, embed: pg.embed, x, y, w, h, pinned: false, z }, this.vw, this.vh);
      next.push(p);
      out.push(p);
    });
    this.setPanels(next);
    return out;
  }

  private setMin(id: string, min: boolean): void {
    const next = this.panels.map((p) => (p.id === id ? { ...p, min } : p));
    this.setPanels(min ? next : bringToFront(next, id));
  }

  private pickerVoice(): void {
    type SR = { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void };
    const W = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
    const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!Ctor) {
      this.flash("Say it to Infini instead: \u201copen notes and projects in the HUD\u201d");
      this.startVoice();
      return;
    }
    try {
      const r = new Ctor();
      r.lang = navigator.language || "en-US";
      r.interimResults = true;
      r.onresult = (e) => {
        const res = e.results[e.results.length - 1];
        this.pickerQuery = res?.[0]?.transcript ?? this.pickerQuery;
      };
      r.onend = () => (this.listening = false);
      r.onerror = () => (this.listening = false);
      this.listening = true;
      r.start();
    } catch {
      this.listening = false;
      this.flash("Voice search is not available here");
    }
  }

  setPickerGesture(g: PickerGesture): void {
    this.pickerGesture = g;
    this.detector = new HoloGestureDetector(g);
    try {
      localStorage.setItem(PICKER_KEY, g);
    } catch {
      /* private mode */
    }
  }

  /** Same-origin live frame: hide the frame's own hand dock (the parent HUD drives it). */
  private onFrameLoad(e: Event): void {
    try {
      const doc = (e.target as HTMLIFrameElement).contentDocument;
      if (!doc || doc.getElementById("holo-embed-style")) return;
      const st = doc.createElement("style");
      st.id = "holo-embed-style";
      st.textContent = "hand-control-layer, holo-hud-layer { display: none !important; }";
      doc.head.appendChild(st);
    } catch {
      /* cross-origin: nothing to hide */
    }
  }

  private togglePin(id: string): void {
    this.setPanels(this.panels.map((p) => (p.id === id ? { ...p, pinned: !p.pinned } : p)));
  }

  private pulse(id: string): void {
    const el = this.renderRoot.querySelector<HTMLElement>(`[data-panel="${id}"]`);
    if (!el || this.rm) return;
    el.animate([{ boxShadow: "0 0 0 0 var(--h-a)" }, { boxShadow: "0 0 0 10px transparent" }], { duration: 260, easing: EASE });
  }

  setPrivacy(on: boolean): void {
    this.privacy = on;
    this.persist();
    this.flash(on ? "Privacy on — sensitive values hidden" : "Privacy off");
  }

  setQuality(q: QualityPref): void {
    this.qualityPref = q;
    if (q !== "auto") this.tier = q;
    else this.governor = new QualityGovernor(this.tier);
    this.persist();
  }

  saveLayout(name: string): void {
    const n = name.trim().slice(0, 32) || "Layout";
    this.store = { ...this.store, saved: { ...this.store.saved, [n]: this.panels } };
    this.persist();
    this.flash(`Layout saved · ${n}`);
  }

  loadLayout(name: string): boolean {
    const saved = this.store.saved[name];
    if (!saved) return false;
    this.setPanels(saved.map((p) => fitPanel({ ...p, id: panelId() }, this.vw, this.vh)));
    this.refreshAll(true);
    this.flash(`Layout · ${name}`);
    return true;
  }

  private defaultLayoutNow(): void {
    // Pinned panels stay.
    const pinned = this.panels.filter((p) => p.pinned);
    const fresh = defaultLayout(this.vw, this.vh).filter((p) => !pinned.some((q) => q.source === p.source));
    this.setPanels([...pinned, ...fresh]);
    this.refreshAll(true);
  }

  private flash(text: string): void {
    this.toast = text;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (this.toast = null), 2600);
  }

  private startVoice(): void {
    void import("../views/voice-robovoice/console-state.js")
      .then(({ startVoiceCall }) => {
        const agentId = getDefaultVoiceAgentId();
        startVoiceCall({ source: "holo-hud", agentId, sessionKey: defaultVoiceSessionKey(agentId) });
        this.flash("Talking to Infini");
      })
      .catch(() => this.flash("Voice is not available here"));
  }

  private openFullPage(route: string, sourceId: string): void {
    this.closeHud();
    if (sourceId === "approvals") {
      const inbox = (window as unknown as { approvalsInbox?: { open?: () => void } }).approvalsInbox;
      if (inbox?.open) {
        inbox.open();
        return;
      }
    }
    const base = (document.querySelector("base")?.getAttribute("href") ?? "").replace(/\/$/, "");
    const path = route.startsWith(base) || !base ? route : `${base}${route}`;
    window.history.pushState({}, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }

  // ── pointer: move / resize / fling ────────────────────────────────────
  private onGripDown(e: PointerEvent, p: HoloPanel, kind: "move" | "resize"): void {
    if (e.button !== 0) return;
    const el = (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-panel]");
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* synthetic */
    }
    this.setPanels(bringToFront(this.panels, p.id));
    this.drag = { id: p.id, kind, startX: e.clientX, startY: e.clientY, orig: { ...p }, samples: [{ x: e.clientX, y: e.clientY, t: performance.now() }], el };
    el.classList.add(kind === "move" ? "grabbed" : "resizing");
  }

  private onGripMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    const now = performance.now();
    d.samples.push({ x: e.clientX, y: e.clientY, t: now });
    if (d.samples.length > 24) d.samples.shift();
    const dx = (e.clientX - d.startX) / this.vw;
    const dy = (e.clientY - d.startY) / this.vh;
    const o = d.orig;
    const next = d.kind === "move" ? fitPanel({ ...o, x: o.x + dx, y: o.y + dy }, this.vw, this.vh) : fitPanel({ ...o, w: o.w + dx, h: o.h + dy }, this.vw, this.vh);
    // Direct style write while dragging (no re-render per frame).
    d.el.style.left = `${next.x * this.vw}px`;
    d.el.style.top = `${next.y * this.vh}px`;
    d.el.style.width = `${next.w * this.vw}px`;
    d.el.style.height = `${next.h * this.vh}px`;
  }

  private onGripUp(e: PointerEvent, cancelled = false): void {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    d.el.classList.remove("grabbed", "resizing");
    d.samples.push({ x: e.clientX, y: e.clientY, t: performance.now() });
    const dx = (e.clientX - d.startX) / this.vw;
    const dy = (e.clientY - d.startY) / this.vh;
    const o = d.orig;
    const cur = this.panels.find((p) => p.id === d.id) ?? o;
    if (cancelled) {
      this.panels = [...this.panels];
      return;
    }
    if (d.kind === "move") {
      const fling = isFling(d.samples, cur.pinned);
      if (fling) {
        this.closePanel(d.id, fling);
        return;
      }
      this.setPanels(this.panels.map((p) => (p.id === d.id ? snapPanel(fitPanel({ ...p, x: o.x + dx, y: o.y + dy }, this.vw, this.vh), this.panels, this.vw, this.vh) : p)));
    } else {
      this.setPanels(this.panels.map((p) => (p.id === d.id ? fitPanel({ ...p, w: o.w + dx, h: o.h + dy }, this.vw, this.vh) : p)));
    }
  }

  /** Ring-pinch zoom (ctrl+wheel from the hand bridge, or a trackpad pinch) scales the panel. */
  private onPanelWheel(e: WheelEvent, p: HoloPanel): void {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const f = Math.exp(-e.deltaY * 0.004);
    const w = p.w * f;
    const h = p.h * f;
    this.setPanels(this.panels.map((q) => (q.id === p.id ? fitPanel({ ...q, w, h, x: q.x + (q.w - w) / 2, y: q.y + (q.h - h) / 2 }, this.vw, this.vh) : q)));
  }

  // Hand hover (synthetic pointerover does not set CSS :hover) → a glow on the target.
  private onOver = (e: PointerEvent): void => {
    const path = e.composedPath() as Element[];
    const hot = path.find((n) => n instanceof HTMLElement && n.dataset?.hot);
    const id = (hot as HTMLElement | undefined)?.dataset.hot ?? null;
    if (id !== this.hot) this.hot = id;
  };

  private onBackdropMenu = (e: MouseEvent): void => {
    e.preventDefault();
    this.openRadial(e.clientX, e.clientY);
  };

  openRadial(x: number, y: number): void {
    const r = this.vw < 700 ? 130 : 168;
    const phone = this.vw < 700;
    this.radial = { x: clamp(x, r + 8, this.vw - r - 8), y: clamp(y, r + (phone ? 150 : 72), this.vh - r - (phone ? 130 : 8)) };
    this.layoutsOpen = false;
  }

  // ── keys / resize ─────────────────────────────────────────────────────
  private onKey = (e: KeyboardEvent): void => {
    if ((e.key === "g" || e.key === "G") && e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey) {
      e.preventDefault();
      this.toggle();
      return;
    }
    if (!this.open) return;
    if (e.key === "Escape") {
      if (this.radial || this.layoutsOpen || this.pickerOpen) {
        this.radial = null;
        this.layoutsOpen = false;
        this.pickerOpen = false;
        e.stopPropagation();
        return;
      }
      this.closeHud();
    }
  };

  private onResize = (): void => {
    this.vw = window.innerWidth;
    this.vh = window.innerHeight;
    if (this.open) this.panels = this.panels.map((p) => fitPanel(p, this.vw, this.vh));
  };

  // ── ui_control (voice / agents) ───────────────────────────────────────
  private viewController() {
    return {
      viewName: "holo_hud",
      description:
        "Holographic HUD (hand control AR mode): full-screen mirrored camera with floating glass panels of InfiniBot data. Read-only. Ops: open, close, toggle, summon {source}, close_panel {source|id}, pin {source|id, on?}, detail {source, query}, privacy {on}, quality {tier: auto|high|balanced|lite}, save_layout {name}, load_layout {name}, default_layout, radial {x?,y?}, voice, list_sources, pages {query, open?, count?} (page picker; open:true opens the matches as live panels), open_page {page|pages[]}, minimise {id|page, on?}, picker_gesture {gesture: bloom|palmHold|none}.",
      getState: () => ({
        open: this.open,
        camera: this.cameraState(),
        privacy: this.privacy,
        quality: { pref: this.qualityPref, tier: this.tier, paintFps: this.paintFps, trackingFps: this.hand?.stats.fps ?? 0 },
        panels: this.panels.map((p) => ({ id: p.id, source: p.source, page: p.label, minimised: !!p.min, item: p.itemId, pinned: p.pinned, items: p.source === "detail" ? undefined : (this.data[p.source]?.items.length ?? null), error: this.data[p.source]?.error ?? null })),
        layouts: Object.keys(this.store.saved),
        sources: holoSources().map((s) => s.id),
      }),
      describeActions: () => [
        { type: "open", doc: "Open the HUD (turns hand control + camera on)" },
        { type: "close", doc: "Close the HUD (camera released if the HUD started it)" },
        { type: "summon", args: { source: "projects|tasks|clients|opportunities|agents|notes|schedule|apps|approvals or free text" } },
        { type: "close_panel", args: { source: "string", id: "string" } },
        { type: "detail", args: { source: "string", query: "item title text" } },
        { type: "privacy", args: { on: "boolean" } },
        { type: "quality", args: { tier: "auto|high|balanced|lite" } },
        { type: "save_layout", args: { name: "string" } },
        { type: "load_layout", args: { name: "string" } },
      ],
      dispatch: async (a: { type: string; [k: string]: unknown }) => {
        const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : "");
        switch (a.type) {
          case "open":
            await this.openHud();
            return { ok: true };
          case "close":
            this.closeHud();
            return { ok: true };
          case "toggle":
            this.toggle();
            return { ok: true, result: { open: this.open } };
          case "summon": {
            if (!this.open) await this.openHud();
            const src = holoSource(str("source")) ?? matchHoloSource(str("source") || str("query") || str("text"));
            if (!src) return { ok: false, error: `unknown source; one of ${holoSources().map((s) => s.id).join(", ")}` };
            const p = this.summon(src.id);
            return { ok: true, result: { panel: p?.id, source: src.id } };
          }
          case "close_panel": {
            const p = this.panels.find((x) => x.id === str("id") || x.source === str("source"));
            if (!p) return { ok: false, error: "no such panel" };
            this.closePanel(p.id);
            return { ok: true };
          }
          case "pin": {
            const p = this.panels.find((x) => x.id === str("id") || x.source === str("source"));
            if (!p) return { ok: false, error: "no such panel" };
            if (typeof a.on !== "boolean" || a.on !== p.pinned) this.togglePin(p.id);
            return { ok: true };
          }
          case "detail": {
            const src = holoSource(str("source")) ?? matchHoloSource(str("source"));
            if (!src) return { ok: false, error: "unknown source" };
            const parent = this.summon(src.id);
            await this.load(src.id, false);
            const q = str("query").toLowerCase();
            const item = this.data[src.id]?.items.find((i) => i.title.toLowerCase().includes(q) || i.id === str("query"));
            if (!parent || !item) return { ok: false, error: "item not found" };
            this.openDetail(this.panels.find((p) => p.source === src.id) ?? parent, item);
            return { ok: true, result: { item: item.id } };
          }
          case "privacy":
            this.setPrivacy(typeof a.on === "boolean" ? a.on : !this.privacy);
            return { ok: true, result: { privacy: this.privacy } };
          case "quality": {
            const t = str("tier");
            if (!["auto", "high", "balanced", "lite"].includes(t)) return { ok: false, error: "tier: auto|high|balanced|lite" };
            this.setQuality(t as QualityPref);
            return { ok: true };
          }
          case "save_layout":
            this.saveLayout(str("name"));
            return { ok: true };
          case "load_layout":
            return this.loadLayout(str("name")) ? { ok: true } : { ok: false, error: `no layout named ${str("name")}` };
          case "default_layout":
            this.defaultLayoutNow();
            return { ok: true };
          case "radial":
            this.openRadial(typeof a.x === "number" ? a.x : this.vw / 2, typeof a.y === "number" ? a.y : this.vh / 2);
            return { ok: true };
          case "voice":
            this.startVoice();
            return { ok: true };
          case "pages": {
            if (!this.open) await this.openHud();
            const q = str("query") || str("text");
            const hits = searchPages(holoPages(), q);
            if (a.open === true && hits.length) {
              const n = typeof a.count === "number" ? Math.max(1, Math.min(6, a.count)) : q.split(/\band\b|,/).length;
              const opened = this.openPages(hits.slice(0, n).map((p) => p.tab));
              return { ok: true, result: { opened: opened.map((p) => p.label) } };
            }
            this.openPicker(q);
            return { ok: true, result: { matches: hits.slice(0, 12).map((p) => ({ tab: p.tab, title: p.title, live: p.embed })) } };
          }
          case "open_page": {
            if (!this.open) await this.openHud();
            const tabs = Array.isArray(a.pages) ? (a.pages as unknown[]).map(String) : [str("page") || str("tab")];
            const all = holoPages();
            const resolved = tabs.map((t) => all.find((p) => p.tab === t)?.tab ?? searchPages(all, t)[0]?.tab).filter((x): x is string => !!x);
            if (!resolved.length) return { ok: false, error: "no matching page" };
            return { ok: true, result: { opened: this.openPages(resolved).map((p) => p.label) } };
          }
          case "minimise":
          case "minimize": {
            const p = this.panels.find((x) => x.id === str("id") || x.source === str("source") || x.label?.toLowerCase() === str("page").toLowerCase());
            if (!p) return { ok: false, error: "no such panel" };
            this.setMin(p.id, a.on !== false);
            return { ok: true };
          }
          case "picker_gesture": {
            const g = str("gesture") as PickerGesture;
            if (!PICKER_GESTURES.includes(g)) return { ok: false, error: `gesture: ${PICKER_GESTURES.join("|")}` };
            this.setPickerGesture(g);
            return { ok: true };
          }
          case "list_sources":
            return { ok: true, result: holoSources().map((s) => ({ id: s.id, title: s.title, description: s.description, route: s.route })) };
          default:
            return { ok: false, error: `unknown holo_hud op: ${a.type}` };
        }
      },
    };
  }

  private exposeTestHooks(): void {
    (window as unknown as { __ibHolo?: unknown }).__ibHolo = {
      open: (o?: { source?: "camera" | "scripted" }) => this.openHud(o),
      close: () => this.closeHud(),
      toggle: () => this.toggle(),
      summon: (id: string, at?: { x: number; y: number }) => this.summon(id, at)?.id ?? null,
      radial: (x: number, y: number) => this.openRadial(x, y),
      privacy: (on: boolean) => this.setPrivacy(on),
      quality: (q: QualityPref) => this.setQuality(q),
      saveLayout: (n: string) => this.saveLayout(n),
      loadLayout: (n: string) => this.loadLayout(n),
      picker: (q?: string) => this.openPicker(q ?? ""),
      openPages: (tabs: string[]) => this.openPages(tabs).map((p) => p.id),
      minimise: (id: string, on = true) => this.setMin(id, on),
      pickerGesture: (g: PickerGesture) => this.setPickerGesture(g),
      pages: () => holoPages().map((p) => ({ tab: p.tab, title: p.title, embed: p.embed })),
      useStream: (s: MediaStream | null) => {
        this.testStream = s;
        this.requestUpdate();
      },
      state: () => ({
        open: this.open,
        panels: this.panels.map((p) => ({ ...p })),
        privacy: this.privacy,
        tier: this.tier,
        qualityPref: this.qualityPref,
        paintFps: this.paintFps,
        trackingFps: this.hand?.stats.fps ?? 0,
        radial: this.radial,
        pickerOpen: this.pickerOpen,
        layoutsOpen: this.layoutsOpen,
        pickerSel: [...this.pickerSel],
        livePages: [...livePagePanels(this.panels, LIVE_PAGE_CAP[this.tier])],
        camera: this.cameraState(),
        data: Object.fromEntries(Object.entries(this.data).map(([k, v]) => [k, { n: v.items.length, error: v.error, loading: v.loading }])),
      }),
    };
  }

  // ── render ────────────────────────────────────────────────────────────
  render() {
    if (this.inFrame) return nothing;
    return html`<span class="zprobe" aria-hidden="true"></span>
      ${this.open ? this.renderStage() : this.launcherHosted ? nothing : this.renderLauncher()}`;
  }

  private renderLauncher() {
    const handOn = !!this.hand?.enabled;
    return html`<button class="launch ${handOn ? "hand-on" : ""}" aria-label="Holographic HUD" title="Holographic HUD — camera AR view of your InfiniBot data (Ctrl+Alt+G)" @click=${() => void this.openHud()}>
      ${holoIcon("holo", 18)}
    </button>`;
  }

  private renderStage() {
    const cam = this.cameraState();
    const z = this.zoom || 1;
    const mirror = this.hand?.settings.mirror !== false;
    const tracking = this.hand?.stats.fps ?? 0;
    const live = livePagePanels(this.panels, LIVE_PAGE_CAP[this.tier]);
    return html`<div
      class="stage q-${this.tier} ${this.privacy ? "priv" : ""} ${this.rm ? "rm" : ""}"
      style="zoom:${1 / z};width:${this.vw}px;height:${this.vh}px"
      role="application"
      aria-label="Holographic HUD"
      @pointerover=${this.onOver}
      @pointermove=${(e: PointerEvent) => this.onGripMove(e)}
      @pointerup=${(e: PointerEvent) => this.onGripUp(e)}
      @pointercancel=${(e: PointerEvent) => this.onGripUp(e, true)}
    >
      <video class="cam ${mirror ? "mirror" : ""} ${cam.on ? "" : "off"}" autoplay muted playsinline aria-hidden="true"></video>
      ${cam.on ? nothing : html`<div class="nocam" aria-hidden="true"></div>`}
      <div class="fx" aria-hidden="true"><div class="grid"></div><div class="vig"></div>${this.tier === "high" ? html`<div class="scan"></div>` : nothing}</div>
      <div class="backdrop" aria-label="Open the summon menu" @contextmenu=${this.onBackdropMenu} @click=${() => (this.radial = null)}></div>

      <header class="chrome">
        <span class="brand">${holoIcon("holo", 18)}<b>INFINIBOT</b><i>HOLO</i></span>
        <span class="cam-ind ${cam.kind}" role="status" title=${cam.label}><i></i>${cam.label}</span>
        <span class="perf" title="Paint frames per second · hand tracking frames per second · quality tier">${holoIcon("gauge", 14)} ${this.paintFps || "–"} fps · track ${tracking || "–"} · ${this.tier}${this.qualityPref === "auto" ? " (auto)" : ""}</span>
        ${this.privacy ? html`<span class="badge priv-badge">${holoIcon("eyeOff", 14)} Privacy</span>` : nothing}
        <span class="sp"></span>
        <nav class="tools" aria-label="HUD controls">
          ${this.tool("radial", "Summon", () => this.openRadial(this.vw / 2, this.vh / 2), "summon")}
          ${this.tool("pages", "Pages", () => this.openPicker(), "pages")}
          ${this.tool("layout", "Layouts", () => {
            this.layoutsOpen = !this.layoutsOpen;
            this.radial = null;
          }, "layouts")}
          ${this.tool(this.privacy ? "eyeOff" : "eye", this.privacy ? "Show values" : "Privacy", () => this.setPrivacy(!this.privacy), "privacy", this.privacy)}
          ${this.tool("gauge", `Quality ${this.qualityPref}`, () => this.setQuality(({ auto: "high", high: "balanced", balanced: "lite", lite: "auto" } as const)[this.qualityPref]), "quality")}
          ${this.tool("mic", "Talk to Infini", () => this.startVoice(), "voice")}
          ${this.tool("power", "Exit", () => this.closeHud(), "exit")}
        </nav>
      </header>

      ${repeat(
        [...this.panels].filter((p) => !p.min).sort((a, b) => a.z - b.z),
        (p) => p.id,
        (p) => this.renderPanel(p, live),
      )}
      ${this.renderTray()}
      ${this.panels.length === 0 ? html`<div class="hint" role="status">${holoIcon("radial", 22)}<b>No panels open</b><span>Middle-finger pinch anywhere, or press Summon, to bring up your data.</span></div>` : nothing}
      ${this.radial ? this.renderRadial() : nothing}
      ${this.layoutsOpen ? this.renderLayouts() : nothing}
      ${this.pickerOpen ? this.renderPicker() : nothing}
      <footer class="legend" aria-label="Gestures">
        <span><b>Pinch</b> press</span><span><b>Pinch + drag</b> move · corner resizes</span><span><b>Fling</b> close</span><span><b>Middle pinch</b> summon</span>${this.pickerGesture !== "none" ? html`<span><b>${this.pickerGesture === "bloom" ? "Fist, then open" : "Palm hold"}</b> pages</span>` : nothing}<span><b>Two fingers</b> scroll</span><span><b>Thumbs up</b> Infini</span><span><b>Fist / Esc</b> exit</span>
      </footer>
      ${this.toast ? html`<div class="toast" role="status">${this.toast}</div>` : nothing}
    </div>`;
  }

  private tool(icon: string, label: string, fn: () => void, key: string, active = false) {
    return html`<button class="tool ${active ? "on" : ""} ${this.hot === `t-${key}` ? "hot" : ""}" data-hot="t-${key}" aria-label=${label} title=${label} @click=${(e: Event) => {
      e.stopPropagation();
      fn();
    }}>${holoIcon(icon, 20)}<span>${label}</span></button>`;
  }

  private panelStyle(p: HoloPanel): string {
    const f = this.flinging[p.id];
    const t = f ? `transform: translate(${f.dx}px, ${f.dy}px) scale(.9) rotate(${clamp(f.dx / 60, -14, 14)}deg); opacity: 0;` : "";
    return `left:${p.x * this.vw}px;top:${p.y * this.vh}px;width:${p.w * this.vw}px;height:${p.h * this.vh}px;z-index:${10 + p.z};${t}`;
  }

  private renderPanel(p: HoloPanel, live: Set<string>) {
    if (p.source === "detail") return this.renderDetail(p);
    if (p.source === "page") return this.renderPage(p, live.has(p.id));
    const src = holoSource(p.source);
    if (!src) return nothing;
    const d = this.data[p.source];
    const items = d?.items ?? [];
    return html`<section class="panel ${p.pinned ? "pinned" : ""} ${this.flinging[p.id] ? "fling" : ""}" data-panel=${p.id} data-source=${p.source} style=${this.panelStyle(p)} aria-label=${`${src.title} panel`}
      @wheel=${(e: WheelEvent) => this.onPanelWheel(e, p)}>
      <div class="ph" aria-label="Move panel" data-hot="g-${p.id}" @pointerdown=${(e: PointerEvent) => this.onGripDown(e, p, "move")}>
        <span class="pi">${holoIcon(src.icon, 18)}</span>
        <span class="pt">${src.title}</span>
        <span class="pc">${d?.loading && !items.length ? "…" : d ? String(items.length) : ""}</span>
        <span class="sp"></span>
        <button class="pb ${p.pinned ? "on" : ""}" aria-label=${p.pinned ? "Unpin panel" : "Pin panel"} title=${p.pinned ? "Unpin" : "Pin (stays put, never flings)"} @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.togglePin(p.id)}>${holoIcon(p.pinned ? "pin" : "pinOff", 16)}</button>
        <button class="pb" aria-label="Refresh panel" title="Refresh" @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => void this.load(p.source, true)}>${holoIcon("refresh", 16)}</button>
        <button class="pb" aria-label="Open page" title="Open the full page" @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.openFullPage(src.route, src.id)}>${holoIcon("open", 16)}</button>
        <button class="pb" aria-label="Minimise panel" title="Minimise to the tray" @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.setMin(p.id, true)}>${holoIcon("minimise", 16)}</button>
        <button class="pb" aria-label="Close panel" title="Close (or fling it away)" @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.closePanel(p.id)}>${holoIcon("close", 16)}</button>
      </div>
      ${src.readOnlyNote ? html`<div class="ro">${holoIcon("lock", 13)}<span>${src.readOnlyNote}</span></div>` : nothing}
      <div class="pbody">
        ${d?.error ? html`<div class="state err">${holoIcon("alert", 18)}<span>${d.error}</span></div>` : nothing}
        ${!d || (d.loading && !items.length) ? html`<div class="state">${holoIcon("refresh", 18)}<span>Loading ${src.title.toLowerCase()}…</span></div>` : nothing}
        ${d && !d.loading && !d.error && !items.length ? html`<div class="state">${holoIcon("empty", 18)}<span>${src.emptyText}</span></div>` : nothing}
        <ul class="rows">
          ${repeat(
            items,
            (it) => it.id,
            (it, i) => html`<li>
              <button class="row t-${it.tone ?? "muted"} ${this.hot === `r-${p.id}-${i}` ? "hot" : ""}" data-hot="r-${p.id}-${i}" aria-label=${`Details ${i + 1} of ${items.length}`} @click=${() => this.openDetail(p, it)}>
                <span class="dot"></span>
                <span class="rt">${this.privacy && (it.titleSensitive || src.titlesSensitive) ? maskTitle(it.title) : it.title}</span>
                ${it.subtitle ? html`<span class="rs">${this.privacy && (it.titleSensitive || src.titlesSensitive) && it.subtitle.includes("@") ? maskValue(it.subtitle) : it.subtitle}</span>` : nothing}
                ${it.meta ? html`<span class="rm">${it.meta}</span>` : nothing}
                ${it.progress !== undefined ? html`<span class="bar"><i style="width:${Math.round(it.progress * 100)}%"></i></span>` : nothing}
              </button>
            </li>`,
          )}
        </ul>
      </div>
      <div class="rz" aria-label="Resize panel" data-hot="z-${p.id}" @pointerdown=${(e: PointerEvent) => this.onGripDown(e, p, "resize")}>${holoIcon("resize", 18)}</div>
    </section>`;
  }

  private renderPage(p: HoloPanel, isLive: boolean) {
    const pg = holoPages().find((x) => x.route === p.route);
    const reason = pg?.reason;
    const route = p.route ?? "/";
    return html`<section class="panel page ${p.pinned ? "pinned" : ""} ${this.flinging[p.id] ? "fling" : ""} ${p.embed === false ? "compact" : ""}" data-panel=${p.id} data-source="page" data-route=${route} style=${this.panelStyle(p)} aria-label=${`${p.label ?? "Page"} live panel`}>
      <div class="ph" aria-label="Move panel" data-hot="g-${p.id}" @pointerdown=${(e: PointerEvent) => this.onGripDown(e, p, "move")}>
        <span class="pi">${this.pageIcon(pg)}</span>
        <span class="pt">${p.label ?? "Page"}</span>
        ${p.embed !== false ? html`<span class="pc">${isLive ? "LIVE" : "PAUSED"}</span>` : nothing}
        <span class="sp"></span>
        <button class="pb ${p.pinned ? "on" : ""}" aria-label=${p.pinned ? "Unpin panel" : "Pin panel"} @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.togglePin(p.id)}>${holoIcon(p.pinned ? "pin" : "pinOff", 16)}</button>
        <button class="pb" aria-label="Open page" title="Open the full page" @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.openFullPage(route, "page")}>${holoIcon("open", 16)}</button>
        <button class="pb" aria-label="Minimise panel" title="Minimise to the tray" @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.setMin(p.id, true)}>${holoIcon("minimise", 16)}</button>
        <button class="pb" aria-label="Close panel" @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.closePanel(p.id)}>${holoIcon("close", 16)}</button>
      </div>
      <div class="pframe">
        ${p.embed === false
          ? html`<div class="state col">${holoIcon("lock", 20)}<b>${p.label}</b><span>${reason ?? "This page runs full page only."}</span>
              <button class="cta ${this.hot === `o-${p.id}` ? "hot" : ""}" data-hot="o-${p.id}" aria-label="Open page" @click=${() => this.openFullPage(route, "page")}>${holoIcon("open", 18)}<span>Open full page</span></button></div>`
          : isLive
            ? html`<iframe src=${embedUrl(route)} title=${`${p.label ?? "Page"} (live)`} loading="lazy" referrerpolicy="same-origin" @load=${(e: Event) => this.onFrameLoad(e)}></iframe>`
            : html`<div class="state col">${holoIcon("pause", 20)}<b>Paused to keep the HUD smooth</b><span>${LIVE_PAGE_CAP[this.tier]} live pages run at once on this quality tier. Bring this one forward to resume it.</span>
                <button class="cta ${this.hot === `r-${p.id}` ? "hot" : ""}" data-hot="r-${p.id}" aria-label="Resume live view" @click=${() => this.setPanels(bringToFront(this.panels, p.id))}>${holoIcon("play", 18)}<span>Resume live view</span></button></div>`}
      </div>
      <div class="rz" aria-label="Resize panel" data-hot="z-${p.id}" @pointerdown=${(e: PointerEvent) => this.onGripDown(e, p, "resize")}>${holoIcon("resize", 18)}</div>
    </section>`;
  }

  private pageIcon(pg: HoloPage | undefined) {
    const ic = pg ? (navIcons as Record<string, unknown>)[pg.icon as IconName] : undefined;
    return ic ? html`<span class="nav-ic">${ic}</span>` : holoIcon("pages", 18);
  }

  private renderTray() {
    const mins = this.panels.filter((p) => p.min);
    if (!mins.length) return nothing;
    return html`<div class="tray" role="toolbar" aria-label="Minimised panels">
      ${mins.map((p) => {
        const label = p.source === "page" ? (p.label ?? "Page") : p.source === "detail" ? "Card" : (holoSource(p.source)?.title ?? p.source);
        const icon = p.source === "page" ? this.pageIcon(holoPages().find((x) => x.route === p.route)) : holoIcon(holoSource(p.source)?.icon ?? "holo", 18);
        return html`<button class="chip ${this.hot === `c-${p.id}` ? "hot" : ""}" data-hot="c-${p.id}" aria-label=${`Restore ${label}`} @click=${() => this.setMin(p.id, false)}>${icon}<span>${label}</span></button>`;
      })}
    </div>`;
  }

  private renderPicker() {
    const all = holoPages();
    const hits = searchPages(all, this.pickerQuery);
    const groups = new Map<string, HoloPage[]>();
    for (const p of hits) groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
    const n = this.pickerSel.length;
    return html`<div class="radial-scrim" @click=${() => (this.pickerOpen = false)}></div>
      <section class="picker" role="dialog" aria-label="Page picker">
        <div class="pk-h">
          ${holoIcon("pages", 20)}<b>Open pages on the HUD</b>
          <span class="sp"></span>
          <button class="pb" aria-label="Close picker" @click=${() => (this.pickerOpen = false)}>${holoIcon("close", 18)}</button>
        </div>
        <div class="pk-s">
          <input type="search" placeholder="Search pages, or tap the mic and say them" aria-label="Search pages" .value=${this.pickerQuery} @input=${(e: Event) => (this.pickerQuery = (e.target as HTMLInputElement).value)} />
          <button class="tool ${this.listening ? "on" : ""}" aria-label="Search by voice" @click=${() => this.pickerVoice()}>${holoIcon("mic", 20)}<span>${this.listening ? "Listening" : "Voice"}</span></button>
        </div>
        <div class="pk-body">
          ${hits.length
            ? [...groups.entries()].map(
                ([g, pages]) => html`<h4>${g}</h4><div class="tiles">
                  ${pages.map((pg) => {
                    const sel = this.pickerSel.includes(pg.tab);
                    return html`<button class="tile ${sel ? "sel" : ""} ${pg.embed ? "" : "card-only"} ${this.hot === `k-${pg.tab}` ? "hot" : ""}" data-hot="k-${pg.tab}" role="checkbox" aria-checked=${sel ? "true" : "false"} aria-label=${`Pick ${pg.title}`}
                      title=${pg.embed ? `${pg.title} — opens as a live panel` : `${pg.title} — ${pg.reason}`} @click=${() => this.togglePick(pg.tab)}>
                      <span class="ti">${this.pageIcon(pg)}</span><span class="tt">${pg.title}</span>
                      <span class="tk">${sel ? holoIcon("check", 16) : pg.embed ? "" : holoIcon("lock", 14)}</span>
                    </button>`;
                  })}
                </div>`,
              )
            : html`<div class="state">${holoIcon("empty", 18)}<span>No page matches “${this.pickerQuery}”</span></div>`}
        </div>
        <div class="pk-f">
          <span class="pk-n">${n ? `${n} selected` : "Pinch tiles to select several"}</span>
          <span class="sp"></span>
          ${n ? html`<button class="sb" aria-label="Clear selection" @click=${() => (this.pickerSel = [])}>${holoIcon("close", 16)}<span>Clear selection</span></button>` : nothing}
          <button class="cta slim" aria-label="Open selected pages" ?disabled=${!n} @click=${() => {
            this.openPages(this.pickerSel);
            this.pickerOpen = false;
          }}>${holoIcon("open", 18)}<span>${n > 1 ? `Open ${n} pages` : "Open page"}</span></button>
        </div>
        <div class="pk-g">Picker gesture:
          ${PICKER_GESTURES.map((g) => html`<button class="gchip ${this.pickerGesture === g ? "on" : ""}" aria-pressed=${this.pickerGesture === g ? "true" : "false"} @click=${() => this.setPickerGesture(g)}>${PICKER_GESTURE_LABELS[g]}</button>`)}
        </div>
      </section>`;
  }

  private renderDetail(p: HoloPanel) {
    const src = holoSource(p.parent ?? "");
    const item = src ? this.data[src.id]?.items.find((i) => i.id === p.itemId) : undefined;
    const sens = !!(item?.titleSensitive || src?.titlesSensitive);
    return html`<section class="panel detail ${p.pinned ? "pinned" : ""} ${this.flinging[p.id] ? "fling" : ""}" data-panel=${p.id} data-source="detail" style=${this.panelStyle(p)} aria-label="Detail card"
      @wheel=${(e: WheelEvent) => this.onPanelWheel(e, p)}>
      <div class="ph" aria-label="Move card" data-hot="g-${p.id}" @pointerdown=${(e: PointerEvent) => this.onGripDown(e, p, "move")}>
        <span class="pi">${holoIcon(src?.icon ?? "holo", 18)}</span>
        <span class="pt">${src?.title ?? "Item"}</span>
        <span class="sp"></span>
        <button class="pb ${p.pinned ? "on" : ""}" aria-label=${p.pinned ? "Unpin card" : "Pin card"} @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.togglePin(p.id)}>${holoIcon(p.pinned ? "pin" : "pinOff", 16)}</button>
        <button class="pb" aria-label="Close card" @pointerdown=${(e: Event) => e.stopPropagation()} @click=${() => this.closePanel(p.id)}>${holoIcon("close", 16)}</button>
      </div>
      <div class="pbody">
        ${item
          ? html`<h3 class="dt">${this.privacy && sens ? maskTitle(item.title) : item.title}</h3>
              ${item.subtitle ? html`<p class="ds">${this.privacy && sens && item.subtitle.includes("@") ? maskValue(item.subtitle) : item.subtitle}</p>` : nothing}
              ${item.progress !== undefined ? html`<span class="bar big"><i style="width:${Math.round(item.progress * 100)}%"></i></span>` : nothing}
              <dl class="fields">
                ${item.fields.map(
                  (f) => html`<div class="f"><dt>${f.label}</dt><dd class=${this.privacy && f.sensitive ? "masked" : ""}>${this.privacy && f.sensitive ? maskValue(f.value) : f.value}</dd></div>`,
                )}
              </dl>
              ${src?.readOnlyNote ? html`<div class="ro">${holoIcon("lock", 13)}<span>${src.readOnlyNote}</span></div>` : nothing}`
          : html`<div class="state">${holoIcon("empty", 18)}<span>This item is no longer in the list.</span></div>`}
      </div>
      ${src
        ? html`<div class="dfoot">
            <button class="cta ${this.hot === `o-${p.id}` ? "hot" : ""}" data-hot="o-${p.id}" aria-label="Open page" @click=${() => this.openFullPage(item?.route ?? src.route, src.id)}>${holoIcon("open", 18)}<span>Open full page</span></button>
          </div>`
        : nothing}
      <div class="rz" aria-label="Resize card" data-hot="z-${p.id}" @pointerdown=${(e: PointerEvent) => this.onGripDown(e, p, "resize")}>${holoIcon("resize", 18)}</div>
    </section>`;
  }

  private renderRadial() {
    const r = this.radial!;
    const list = holoSources();
    const phone = this.vw < 700;
    const R = phone ? 104 : 132;
    return html`<div class="radial-scrim" @click=${() => (this.radial = null)} @contextmenu=${(e: Event) => e.preventDefault()}></div>
      <div class="radial" role="menu" aria-label="Summon data" style="left:${r.x}px;top:${r.y}px">
        <svg class="ring" viewBox="-200 -200 400 400" aria-hidden="true"><circle r=${R} class="r1"></circle><circle r=${R - 44} class="r2"></circle></svg>
        ${list.map((s, i) => {
          const a = (i / list.length) * Math.PI * 2 - Math.PI / 2;
          const open = this.panels.some((p) => p.source === s.id);
          return html`<button role="menuitem" class="ri ${open ? "open" : ""} ${this.hot === `m-${s.id}` ? "hot" : ""}" data-hot="m-${s.id}" style="--dx:${Math.cos(a) * R}px;--dy:${Math.sin(a) * R}px;--i:${i}"
            aria-label=${`Show ${s.id === "approvals" ? "pending reviews" : s.title}`} title=${s.description}
            @click=${(e: Event) => {
              e.stopPropagation();
              this.summon(s.id, { x: r.x, y: r.y });
              this.radial = null;
            }}>${holoIcon(s.icon, phone ? 20 : 22)}<span>${s.title}</span></button>`;
        })}
        <button class="rc" aria-label="Close menu" @click=${() => (this.radial = null)}>${holoIcon("close", 20)}</button>
      </div>`;
  }

  private renderLayouts() {
    const saved = this.store.saved;
    return html`<div class="sheet" role="dialog" aria-label="Layouts">
      <div class="sh-h">${holoIcon("layout", 18)}<b>Layouts</b><span class="sp"></span><button class="pb" aria-label="Close layouts" @click=${() => (this.layoutsOpen = false)}>${holoIcon("close", 16)}</button></div>
      <p class="sh-n">Save what is on screen to a slot, load it later. Pinned panels stay when you switch to the default.</p>
      <div class="slots">
        ${LAYOUT_SLOTS.map(
          (n) => html`<div class="slot">
            <b>${n}</b><small>${saved[n] ? `${saved[n].length} panels` : "Empty"}</small>
            <button class="sb" aria-label=${`Load layout ${n}`} ?disabled=${!saved[n]} @click=${() => {
              this.loadLayout(n);
              this.layoutsOpen = false;
            }}>${holoIcon("layout", 16)}<span>Load</span></button>
            <button class="sb" aria-label=${`Save layout ${n}`} @click=${() => this.saveLayout(n)}>${holoIcon("save", 16)}<span>Save</span></button>
          </div>`,
        )}
      </div>
      <button class="sb wide" aria-label="Default layout" @click=${() => {
        this.defaultLayoutNow();
        this.layoutsOpen = false;
      }}>${holoIcon("layout", 16)}<span>Default layout</span></button>
    </div>`;
  }

  static styles = css`
    :host {
      --h-a: var(--g-primary, #d9b657);
      --h-b: var(--g-accent, #9c7526);
      --h-grad: var(--g-gradient-accent, linear-gradient(135deg, var(--h-a), var(--h-b)));
      --h-ink: #f2f5f8;
      --h-mute: color-mix(in srgb, #f2f5f8 64%, transparent);
      --h-line: color-mix(in srgb, var(--h-a) 42%, transparent);
      --h-glass: color-mix(in srgb, #04070c 46%, transparent);
      --h-ease: cubic-bezier(0.22, 1, 0.36, 1);
      --h-mono: ui-monospace, "JetBrains Mono", "SF Mono", Menlo, monospace;
      font-family: var(--font-sans, Inter, system-ui, sans-serif);
      color: var(--h-ink);
    }
    * { box-sizing: border-box; }
    button { font: inherit; color: inherit; cursor: pointer; }
    .zprobe { position: fixed; left: 0; top: 0; width: 100px; height: 1px; visibility: hidden; pointer-events: none; }

    .launch {
      position: fixed; right: 74px; bottom: calc(97px + var(--ib-dock-lift, 0px)); z-index: 2147482990;
      width: 36px; height: 36px; border-radius: 50%; border: 0; display: grid; place-items: center;
      color: var(--h-a);
      background: radial-gradient(120% 120% at 30% 25%, color-mix(in srgb, var(--h-a) 16%, #101217), #07080b 72%);
      box-shadow: 0 8px 22px rgba(0, 0, 0, 0.5), inset 0 0 0 1px color-mix(in srgb, var(--h-a) 30%, transparent);
      transition: transform 200ms var(--h-ease), box-shadow 200ms var(--h-ease);
    }
    .launch:hover, .launch:focus-visible { transform: translateY(-1px) scale(1.06); box-shadow: 0 10px 26px rgba(0, 0, 0, 0.55), inset 0 0 0 1px var(--h-a); }
    .launch.hand-on { box-shadow: 0 0 0 3px color-mix(in srgb, var(--h-a) 22%, transparent), 0 8px 22px rgba(0, 0, 0, 0.5); }

    .stage { position: fixed; left: 0; top: 0; z-index: 2147482900; overflow: hidden; background: #020407; isolation: isolate; }
    .cam { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; filter: saturate(0.85) contrast(1.05) brightness(0.8); }
    .cam.mirror { transform: scaleX(-1); }
    .cam.off { opacity: 0; }
    .nocam { position: absolute; inset: 0; z-index: 0; background: radial-gradient(120% 90% at 50% 30%, color-mix(in srgb, var(--h-a) 10%, #05080d), #010204 70%); }
    .fx { position: absolute; inset: 0; z-index: 1; pointer-events: none; }
    .fx .grid {
      position: absolute; inset: 0; opacity: 0.22;
      background-image: linear-gradient(color-mix(in srgb, var(--h-a) 30%, transparent) 1px, transparent 1px), linear-gradient(90deg, color-mix(in srgb, var(--h-a) 30%, transparent) 1px, transparent 1px);
      background-size: 64px 64px;
      mask-image: radial-gradient(80% 70% at 50% 55%, transparent 35%, #000 100%);
    }
    .fx .vig { position: absolute; inset: 0; background: radial-gradient(90% 80% at 50% 50%, transparent 55%, rgba(0, 0, 0, 0.6)); }
    .fx .scan { position: absolute; left: 0; right: 0; height: 22%; top: -22%; background: linear-gradient(transparent, color-mix(in srgb, var(--h-a) 9%, transparent), transparent); animation: scan 6.5s linear infinite; }
    @keyframes scan { to { top: 100%; } }
    .backdrop { position: absolute; inset: 0; z-index: 2; }

    .chrome {
      position: absolute; left: 14px; right: 14px; top: 12px; z-index: 5000; display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
      padding: 8px 10px 8px 14px; border-radius: 18px; background: var(--h-glass); border: 1px solid var(--h-line);
      box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.06);
    }
    .brand { display: inline-flex; align-items: center; gap: 7px; color: var(--h-a); letter-spacing: 0.18em; font-size: 12px; }
    .brand b { font-weight: 700; color: var(--h-ink); }
    .brand i { font-style: normal; padding: 2px 7px; border-radius: 999px; background: var(--h-grad); color: #07080b; font-weight: 800; letter-spacing: 0.14em; font-size: 10px; }
    .cam-ind { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--h-mute); max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cam-ind i { width: 8px; height: 8px; border-radius: 50%; background: #6b7280; flex: none; }
    .cam-ind.camera i { background: #ff4d4f; box-shadow: 0 0 0 0 rgba(255, 77, 79, 0.6); animation: rec 1.6s var(--h-ease) infinite; }
    .cam-ind.camera { color: var(--h-ink); }
    .cam-ind.test i { background: #60a5fa; }
    .cam-ind.error { color: #ffb4b4; }
    .cam-ind.error i { background: #ff6b6b; }
    @keyframes rec { 70% { box-shadow: 0 0 0 7px rgba(255, 77, 79, 0); } 100% { box-shadow: 0 0 0 0 rgba(255, 77, 79, 0); } }
    .perf { display: inline-flex; align-items: center; gap: 5px; font: 11px var(--h-mono); color: var(--h-mute); }
    .badge { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--h-line); color: var(--h-a); }
    .sp { flex: 1; }
    .tools { display: flex; gap: 6px; flex-wrap: wrap; }
    .tool {
      min-height: 48px; min-width: 48px; padding: 0 14px; border-radius: 14px; display: inline-flex; align-items: center; gap: 8px;
      border: 1px solid color-mix(in srgb, var(--h-a) 26%, transparent); background: color-mix(in srgb, #0a0f16 55%, transparent);
      font-size: 13px; transition: background 200ms var(--h-ease), border-color 200ms var(--h-ease), transform 200ms var(--h-ease);
    }
    .tool:hover, .tool.hot, .tool:focus-visible { border-color: var(--h-a); background: color-mix(in srgb, var(--h-a) 18%, #0a0f16); transform: translateY(-1px); }
    .tool.on { background: var(--h-grad); color: #07080b; border-color: transparent; }

    .panel {
      position: absolute; display: flex; flex-direction: column; border-radius: 20px; overflow: hidden;
      background: linear-gradient(160deg, color-mix(in srgb, var(--h-a) 12%, transparent), transparent 42%), var(--h-glass);
      border: 1px solid var(--h-line);
      box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.03) inset, 0 18px 50px rgba(0, 0, 0, 0.5), 0 0 28px color-mix(in srgb, var(--h-a) 14%, transparent);
      transition: transform 240ms var(--h-ease), opacity 240ms var(--h-ease), box-shadow 200ms var(--h-ease);
      animation: pin 260ms var(--h-ease) both;
    }
    @keyframes pin { from { opacity: 0; transform: translateY(10px) scale(0.97); } }
    .panel::before { content: ""; position: absolute; inset: 0; pointer-events: none; border-radius: inherit; background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--h-a) 60%, transparent), transparent) top / 100% 1px no-repeat; }
    .panel.grabbed { transition: none; box-shadow: 0 30px 70px rgba(0, 0, 0, 0.6), 0 0 0 2px var(--h-a), 0 0 44px color-mix(in srgb, var(--h-a) 30%, transparent); cursor: grabbing; }
    .panel.resizing { transition: none; box-shadow: 0 0 0 2px var(--h-a); }
    .panel.pinned { border-color: var(--h-a); }
    .panel.fling { pointer-events: none; }
    .ph { display: flex; align-items: center; gap: 8px; min-height: 52px; padding: 6px 8px 6px 14px; cursor: grab; touch-action: none; border-bottom: 1px solid color-mix(in srgb, var(--h-a) 18%, transparent); }
    .ph > .pi, .ph > .pt, .ph > .pc, .ph > .sp { pointer-events: none; }
    .ph[data-hot].hotg { background: color-mix(in srgb, var(--h-a) 8%, transparent); }
    .pi { color: var(--h-a); display: inline-flex; }
    .pt { font-weight: 650; font-size: 14px; letter-spacing: 0.02em; }
    .pc { font: 11px var(--h-mono); color: var(--h-mute); }
    .pb { width: 40px; height: 40px; border-radius: 12px; border: 1px solid transparent; background: transparent; display: grid; place-items: center; color: var(--h-mute); transition: background 180ms var(--h-ease), color 180ms var(--h-ease); }
    .pb:hover, .pb:focus-visible { background: color-mix(in srgb, var(--h-a) 16%, transparent); color: var(--h-ink); }
    .pb.on { color: var(--h-a); }
    .ro { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--h-mute); padding: 6px 14px; background: color-mix(in srgb, var(--h-a) 7%, transparent); }
    .pbody { flex: 1; overflow: auto; padding: 8px; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: color-mix(in srgb, var(--h-a) 40%, transparent) transparent; }
    .state { display: flex; align-items: center; gap: 8px; padding: 14px 10px; color: var(--h-mute); font-size: 13px; }
    .state.err { color: #ffc4c4; }
    .rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
    .row {
      width: 100%; text-align: left; display: grid; grid-template-columns: 10px 1fr auto; grid-template-areas: "d t m" ". s s" ". b b"; column-gap: 10px; row-gap: 3px;
      min-height: 52px; padding: 10px 12px; border-radius: 14px; border: 1px solid transparent; background: color-mix(in srgb, #0b1119 50%, transparent);
      transition: border-color 180ms var(--h-ease), background 180ms var(--h-ease), transform 180ms var(--h-ease);
    }
    .row:hover, .row.hot, .row:focus-visible { border-color: var(--h-line); background: color-mix(in srgb, var(--h-a) 12%, #0b1119); transform: translateX(2px); }
    .row .dot { grid-area: d; align-self: center; width: 8px; height: 8px; border-radius: 50%; background: #64748b; }
    .row.t-ok .dot { background: #34d399; }
    .row.t-warn .dot { background: #fbbf24; }
    .row.t-live .dot { background: var(--h-a); box-shadow: 0 0 10px var(--h-a); }
    .rt { grid-area: t; font-size: 14px; font-weight: 560; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .rs { grid-area: s; font-size: 12px; color: var(--h-mute); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .rm { grid-area: m; font: 11px var(--h-mono); color: var(--h-mute); white-space: nowrap; }
    .bar { grid-area: b; display: block; height: 4px; border-radius: 4px; background: rgba(255, 255, 255, 0.08); overflow: hidden; margin-top: 4px; }
    .bar i { display: block; height: 100%; background: var(--h-grad); }
    .bar.big { height: 6px; margin: 8px 0; }
    .rz { position: absolute; right: 0; bottom: 0; width: 44px; height: 44px; display: grid; place-items: center; color: color-mix(in srgb, var(--h-a) 70%, transparent); cursor: nwse-resize; touch-action: none; }
    .rz > * { pointer-events: none; }

    .detail .dt { margin: 6px 6px 4px; font-size: 18px; line-height: 1.25; }
    .detail .ds { margin: 0 6px 6px; color: var(--h-mute); font-size: 13px; }
    .fields { margin: 6px 0 0; display: flex; flex-direction: column; gap: 2px; }
    .f { display: grid; grid-template-columns: minmax(90px, 36%) 1fr; gap: 10px; padding: 7px 6px; border-top: 1px solid rgba(255, 255, 255, 0.05); }
    .f dt { font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--h-mute); }
    .f dd { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
    .f dd.masked { letter-spacing: 0.12em; color: var(--h-mute); }
    .dfoot { padding: 8px 52px 10px 10px; }
    .cta { min-height: 52px; width: 100%; display: inline-flex; align-items: center; justify-content: center; gap: 8px; border-radius: 14px; border: 0; background: var(--h-grad); color: #07080b; font-weight: 700; transition: transform 180ms var(--h-ease), filter 180ms var(--h-ease); }
    .cta:hover, .cta.hot { transform: translateY(-1px); filter: brightness(1.08); }

    .radial-scrim { position: absolute; inset: 0; z-index: 6000; background: radial-gradient(circle at center, rgba(0, 0, 0, 0.2), rgba(0, 0, 0, 0.45)); }
    .radial { position: absolute; z-index: 6001; width: 0; height: 0; }
    .ring { position: absolute; left: -200px; top: -200px; width: 400px; height: 400px; pointer-events: none; overflow: visible; }
    .ring circle { fill: none; stroke: color-mix(in srgb, var(--h-a) 55%, transparent); }
    .ring .r1 { stroke-width: 1.2; stroke-dasharray: 3 7; animation: spin 18s linear infinite; transform-origin: center; }
    .ring .r2 { stroke-width: 22; stroke: color-mix(in srgb, var(--h-a) 8%, transparent); }
    @keyframes spin { to { transform: rotate(360deg); } }
    .ri, .rc {
      position: absolute; left: 0; top: 0; width: 84px; height: 84px; margin: -42px 0 0 -42px; border-radius: 50%;
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; font-size: 10.5px; text-align: center; line-height: 1.1;
      border: 1px solid var(--h-line); background: color-mix(in srgb, #05090f 72%, transparent); color: var(--h-ink);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
      transform: translate(var(--dx), var(--dy));
      animation: bloom 260ms var(--h-ease) both; animation-delay: calc(var(--i) * 18ms);
      transition: background 180ms var(--h-ease), border-color 180ms var(--h-ease), box-shadow 180ms var(--h-ease);
    }
    .ri svg { color: var(--h-a); }
    .ri.open { border-color: var(--h-a); }
    .ri:hover, .ri.hot, .ri:focus-visible { background: color-mix(in srgb, var(--h-a) 22%, #05090f); border-color: var(--h-a); box-shadow: 0 0 26px color-mix(in srgb, var(--h-a) 40%, transparent); }
    .rc { --dx: 0px; --dy: 0px; --i: 0; width: 64px; height: 64px; margin: -32px 0 0 -32px; color: var(--h-mute); }
    @keyframes bloom { from { opacity: 0; transform: translate(0, 0) scale(0.6); } }

    .sheet {
      position: absolute; left: 50%; transform: translateX(-50%); top: 84px; z-index: 6002; width: min(420px, calc(100% - 28px)); padding: 14px; border-radius: 20px;
      background: color-mix(in srgb, #04070c 70%, transparent); border: 1px solid var(--h-line); box-shadow: 0 20px 60px rgba(0, 0, 0, 0.55);
      animation: sheetin 220ms var(--h-ease) both;
    }
    @keyframes sheetin { from { opacity: 0; transform: translate(-50%, 8px); } }
    .sh-h { display: flex; align-items: center; gap: 8px; color: var(--h-a); }
    .sh-h b { color: var(--h-ink); }
    .sh-n { font-size: 12px; color: var(--h-mute); margin: 8px 0 12px; }
    .slots { display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px; }
    .slot { display: grid; grid-template-columns: 1fr auto auto; grid-template-areas: "n l s" "c l s"; align-items: center; column-gap: 8px; padding: 8px 8px 8px 12px; border-radius: 14px; background: rgba(255, 255, 255, 0.03); }
    .slot b { grid-area: n; font-size: 14px; }
    .slot small { grid-area: c; color: var(--h-mute); font-size: 11px; }
    .sb { min-height: 48px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--h-line); background: transparent; display: inline-flex; align-items: center; gap: 6px; font-size: 13px; }
    .sb:disabled { opacity: 0.4; cursor: default; }
    .sb:hover:not(:disabled) { background: color-mix(in srgb, var(--h-a) 16%, transparent); }
    .sb.wide { width: 100%; justify-content: center; }

    .hint { position: absolute; left: 50%; top: 46%; transform: translate(-50%, -50%); z-index: 4; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 22px 26px; border-radius: 20px; background: var(--h-glass); border: 1px solid var(--h-line); text-align: center; color: var(--h-mute); max-width: 340px; pointer-events: none; }
    .hint svg { color: var(--h-a); }
    .hint b { color: var(--h-ink); }
    .legend { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 4000; display: flex; flex-wrap: wrap; justify-content: center; gap: 6px 14px; padding: 8px 16px; border-radius: 999px; background: var(--h-glass); border: 1px solid color-mix(in srgb, var(--h-a) 20%, transparent); font-size: 11.5px; color: var(--h-mute); pointer-events: none; max-width: calc(100% - 28px); }
    .legend b { color: var(--h-a); font-weight: 600; }
    .toast { position: absolute; left: 50%; top: 92px; transform: translateX(-50%); z-index: 7000; padding: 10px 16px; border-radius: 999px; background: color-mix(in srgb, #04070c 80%, transparent); border: 1px solid var(--h-line); font-size: 13px; animation: pin 220ms var(--h-ease) both; pointer-events: none; }

    .page .pframe { flex: 1; position: relative; background: #05080d; }
    .page iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: #05080d; }
    .page.compact .pframe { background: transparent; }
    .state.col { flex-direction: column; align-items: center; justify-content: center; text-align: center; height: 100%; gap: 8px; padding: 18px; }
    .state.col b { color: var(--h-ink); }
    .state.col .cta { max-width: 280px; margin-top: 6px; }
    .nav-ic { display: inline-flex; }
    .nav-ic svg { width: 18px; height: 18px; }
    .tray { position: absolute; left: 50%; bottom: 58px; transform: translateX(-50%); z-index: 4500; display: flex; gap: 8px; padding: 6px; border-radius: 18px; background: var(--h-glass); border: 1px solid var(--h-line); max-width: calc(100% - 28px); overflow-x: auto; }
    .chip { min-height: 48px; padding: 0 14px; border-radius: 14px; border: 1px solid color-mix(in srgb, var(--h-a) 26%, transparent); background: transparent; display: inline-flex; align-items: center; gap: 8px; font-size: 13px; white-space: nowrap; color: var(--h-ink); }
    .chip:hover, .chip.hot { background: color-mix(in srgb, var(--h-a) 18%, transparent); border-color: var(--h-a); }
    .chip svg { color: var(--h-a); }
    .picker {
      position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); z-index: 6003; width: min(980px, calc(100% - 28px)); max-height: calc(100% - 110px); margin-top: 30px;
      display: flex; flex-direction: column; border-radius: 24px; background: color-mix(in srgb, #04070c 74%, transparent); border: 1px solid var(--h-line);
      box-shadow: 0 30px 90px rgba(0, 0, 0, 0.6), 0 0 40px color-mix(in srgb, var(--h-a) 14%, transparent); animation: pin 260ms var(--h-ease) both;
    }
    .pk-h { display: flex; align-items: center; gap: 10px; padding: 14px 14px 6px 18px; color: var(--h-a); }
    .pk-h b { color: var(--h-ink); font-size: 16px; }
    .pk-s { display: flex; gap: 8px; padding: 6px 14px 10px; }
    .pk-s input { flex: 1; min-height: 52px; border-radius: 14px; border: 1px solid var(--h-line); background: rgba(255, 255, 255, 0.04); color: var(--h-ink); font: inherit; font-size: 15px; padding: 0 16px; outline: none; }
    .pk-s input:focus { border-color: var(--h-a); }
    .pk-body { flex: 1; overflow: auto; padding: 0 14px 6px; }
    .pk-body h4 { margin: 10px 4px 8px; font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--h-mute); font-weight: 600; }
    .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
    .tile { position: relative; min-height: 76px; border-radius: 16px; border: 1px solid color-mix(in srgb, var(--h-a) 20%, transparent); background: rgba(255, 255, 255, 0.03); display: flex; flex-direction: column; align-items: flex-start; justify-content: space-between; gap: 6px; padding: 12px; text-align: left; transition: background 180ms var(--h-ease), border-color 180ms var(--h-ease), transform 180ms var(--h-ease); }
    .tile:hover, .tile.hot { border-color: var(--h-a); background: color-mix(in srgb, var(--h-a) 12%, transparent); transform: translateY(-1px); }
    .tile.sel { border-color: var(--h-a); background: color-mix(in srgb, var(--h-a) 20%, transparent); box-shadow: inset 0 0 0 1px var(--h-a); }
    .tile .ti { color: var(--h-a); }
    .tile .tt { font-size: 13.5px; font-weight: 600; }
    .tile .tk { position: absolute; right: 10px; top: 10px; color: var(--h-a); }
    .tile.card-only .tk { color: var(--h-mute); }
    .pk-f { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-top: 1px solid color-mix(in srgb, var(--h-a) 16%, transparent); }
    .pk-n { font-size: 12.5px; color: var(--h-mute); }
    .cta.slim { width: auto; padding: 0 18px; }
    .cta:disabled { opacity: 0.45; cursor: default; filter: grayscale(0.4); }
    .pk-g { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 0 14px 14px; font-size: 11.5px; color: var(--h-mute); }
    .gchip { min-height: 36px; padding: 0 12px; border-radius: 999px; border: 1px solid color-mix(in srgb, var(--h-a) 22%, transparent); background: transparent; font-size: 11.5px; color: var(--h-mute); }
    .gchip.on { color: #07080b; background: var(--h-grad); border-color: transparent; }

    /* Quality tiers: glass blur is the expensive part over a playing video. */
    .q-high .panel, .q-high .chrome, .q-high .sheet { backdrop-filter: blur(14px) saturate(1.3); -webkit-backdrop-filter: blur(14px) saturate(1.3); }
    .q-balanced .panel, .q-balanced .chrome, .q-balanced .sheet { backdrop-filter: blur(5px); -webkit-backdrop-filter: blur(5px); }
    .q-balanced .ring .r1 { animation: none; }
    .q-lite { --h-glass: color-mix(in srgb, #04070c 80%, transparent); }
    .q-lite .panel { box-shadow: 0 10px 26px rgba(0, 0, 0, 0.5); }
    .q-lite .fx .grid, .q-lite .ring .r1 { display: none; animation: none; }
    .q-lite .cam { filter: brightness(0.75); }

    /* Reduced motion: no movement, instant state changes. */
    .rm *, .rm *::before { animation: none !important; transition: none !important; }

    @media (max-width: 700px) {
      .launch { right: 66px; bottom: 153px; }
      /* Phones: the hand-control strip owns the top; HUD controls sit at the bottom (thumb reach). */
      .chrome { left: 8px; right: 8px; top: auto; bottom: 8px; padding: 8px; gap: 6px; }
      .toast { top: auto; bottom: 132px; }
      .sheet { top: auto; bottom: 132px; }
      .cam-ind { max-width: 170px; font-size: 11px; }
      .perf { display: none; }
      .tools { width: 100%; justify-content: space-between; }
      .tool { padding: 0; width: 48px; justify-content: center; }
      .tool span { display: none; }
      .legend { display: none; }
      .ri { width: 72px; height: 72px; margin: -36px 0 0 -36px; font-size: 9.5px; }
      .tiles { grid-template-columns: repeat(2, 1fr); }
      .picker { top: 150px; bottom: 128px; transform: translateX(-50%); max-height: none; margin-top: 0; animation: none; }
      .pk-g { display: none; }
      .tray { bottom: 12px; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "holo-hud-layer": HoloHudLayer;
  }
}
