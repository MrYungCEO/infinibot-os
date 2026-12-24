/**
 * <infinibot-orb> — the desktop hotkey orb, as a borderless floating HUD.
 *
 *   home    no card, no frame: a core orb (drag it; tap = chat with the first
 *           pinned agent) inside thin rotating HUD rings, the 8 pinned-agent
 *           orbs on the ring, and a dock of small quick-voice orbs + Lasso
 *   agent   an agent orb EXPANDS into its control card: voice, chat, lasso,
 *           open full chat
 *   chat    quick chat with that agent (chat.history + chat.send)
 *   call    the live voice call with one agent (InfiniBot's own voice
 *           pipeline, views/voice-robovoice/call-store.ts)
 *   capture speak → /api/voice/stt → capture.structure → confirm → capture.save
 *   lasso   the selection drawn with the lasso hotkey: pick an agent, ask, send
 *
 * Every modal grows out of the orb that opened it (clip-path circle from the
 * orb's centre). Colours are the user's InfiniBot appearance tokens
 * (orb-theme.ts → --g-primary / --g-accent / --g-gradient-accent), mapped to
 * --hud-*; nothing here hard-codes a brand palette beyond fallbacks.
 * Screen watch stays OFF unless the user turns it on inside a call.
 * 180–280 ms easeOutQuint, prefers-reduced-motion respected.
 */

import { LitElement, css, html, nothing, unsafeCSS, type PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import { GatewayBrowserClient } from "../gateway.js";
import { installGatewayFetchAuth, setGatewayHttpCredentials } from "../gateway-http-auth.js";
import type { AppBrandingPayload } from "../controllers/app-branding.js";
import { HAND_CHANNEL } from "../hand-control/channel.js";
import "../components/infini-face.js";
import { icons } from "../icons.js";
import { primeMicContext, resumeMicContexts } from "../views/voice-robovoice/mic-context.js";
import { orbIcons } from "./orb-icons.js";
import { ActionTracker, actionIsOurs, detectBargeIn, hostActMessage, livePartial, parseOrbAction, type LiveLine, type OrbActionEventLite, type PartialWords } from "./orb-skydive.js";
import { createOrbHost, type HostMessage, type OrbHost } from "./orb-host.js";
import { applyCachedOrbBranding, applyOrbBranding } from "./orb-theme.js";
import {
  APPEARANCE_CHANGED_EVENT,
  APPEARANCE_DEFAULTS,
  materialVars,
  orbMaterial,
  orbPhotoRef,
  parseAppearance,
  readCachedAppearance,
  PHOTO_PROBE_GRID,
  brightestRegion,
  readCachedCustomPhoto,
  resolvePhotoUrl,
  writeCachedAppearance,
  type OrbAppearance,
} from "./orb-appearance.js";
import { agentBars, micBarsScale, smoothLevel, voiceOrbStateOf, writeMeterBars, type VoiceOrbState } from "./orb-voice-visual.js";
import {
  QUICK_ACTIONS,
  callStatusText,
  clipAttachments,
  meterLevel,
  micWarning,
  voiceStageText,
  ORB_VOICE_STEPS,
  type OrbMicWarning,
  type OrbVoiceStage,
  lassoMessage,
  modelLabel,
  readLassoAutoListen,
  readVoiceAgentId,
  statusLabel,
  voiceSessionKey,
  writeLassoAutoListen,
  writeVoiceAgentId,
  newRequestId,
  orbCredentials,
  parseOrbHash,
  readSavedControlSettings,
  toChatLines,
  toOrbAgents,
  toQuickActions,
  type CallPhaseLike,
  type LassoClip,
  type OrbAgent,
  type OrbChatLine,
  type QuickKind,
} from "./orb-model.js";

type View = "home" | "agent" | "chat" | "call" | "capture" | "lasso" | "look";
type CapturePhase = "listening" | "transcribing" | "structuring" | "confirm" | "typing" | "saving" | "saved" | "error";

interface OrbStatusLite {
  platform?: "hyprland" | "electron" | "unsupported";
  settings?: {
    hotkey?: string;
    lassoHotkey?: string;
    lassoEnabled?: boolean;
    quickActions?: string[];
    screenContext?: { enabled?: boolean };
    /** Newer gateways: the shared default voice agent + lasso auto-listen, persisted server-side. */
    voiceAgentId?: string;
    lassoAutoListen?: boolean;
  };
}

/** Stock mark (white-label logos replace it via branding). */
const STOCK_LOGO = "/infinibot-mark.png";

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)"; // easeOutQuint
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

applyCachedOrbBranding();

@customElement("infinibot-orb")
export class InfinibotOrb extends LitElement {
  @state() private view: View = "home";
  @state() private connected = false;
  @state() private connError: string | null = null;
  @state() private agents: OrbAgent[] = [];
  @state() private quick: QuickKind[] = toQuickActions(null);
  @state() private hotkeys = { orb: "Super+Space", lasso: "Super+Shift+X", lassoOn: true };
  @state() private toast: string | null = null;
  /** Where the open modal grows from (px, relative to the HUD). */
  @state() private origin = { x: 0, y: 0 };
  /** Browser-tab drag offset (the desktop shells move the window instead). */
  @state() private drag = { x: 0, y: 0 };

  // agent card + chat
  @state() private cardAgent: OrbAgent | null = null;
  @state() private chatLines: OrbChatLine[] = [];
  @state() private chatDraft = "";
  @state() private chatSending = false;
  @state() private chatWaiting = false;
  @state() private chatError: string | null = null;

  // call
  @state() private callAgent: OrbAgent | null = null;
  @state() private callPhase: CallPhaseLike = "idle";
  @state() private callAgentState: string | null = null;
  @state() private callError: string | null = null;
  @state() private callMuted = false;
  @state() private callLines: Array<{ who: string; text: string; final: boolean }> = [];
  @state() private level = 0;
  /** Which step the call is on (from the call session), the mic meter and what's wrong with the mic. */
  @state() private callStage: OrbVoiceStage | "idle" = "idle";
  @state() private callIssue: string | null = null;
  @state() private callTranscribing = 0;
  @state() private micBars: number[] = [];
  @state() private micWarn: OrbMicWarning | null = null;
  @state() private micDevices: Array<{ deviceId: string; label: string }> = [];
  @state() private micDeviceId = "";
  @state() private micDeviceCount: number | null = null;
  private onDeviceChange = () => void this.refreshMics();
  /** The loaded call store (set on the first call) — lets a tap resume audio synchronously. */
  private callStore: { voiceCall: { enableAudio(): Promise<void> } } | null = null;
  /** Any tap / key in the orb is a user gesture: start audio the engine left suspended. */
  private onGesture = () => {
    if (this.view !== "call") return;
    resumeMicContexts();
    void this.callStore?.voiceCall.enableAudio();
  };
  @state() private screenShareAllowed = false;
  @state() private screenShared = false;
  // Skydive live strip
  /** Caller's words while they speak (streaming STT). */
  @state() private partial: PartialWords | null = null;
  /** The caller talked over the agent: TTS was cancelled. */
  @state() private interrupted = false;
  /** The agent's current action, plain words ("Opening Chrome…"). */
  @state() private actionLabel = "";
  /** The desktop host glided the orb next to an action (compact strip). */
  @state() private docked = false;
  /** Latest agent words (compact strip). */
  @state() private agentLine = "";

  // capture
  @state() private capKind: QuickKind = "note";
  @state() private capPhase: CapturePhase = "listening";
  @state() private capText = "";
  @state() private capDraft: Record<string, unknown> | null = null;
  @state() private capError: string | null = null;

  // lasso
  @state() private clip: LassoClip | null = null;
  @state() private clipError: string | null = null;
  @state() private lassoTarget: string | null = null;
  @state() private lassoPrompt = "";
  @state() private lassoSending = false;
  @state() private lassoSent: OrbAgent | null = null;
  /** The default voice agent (shared with hand control); lasso voice goes to it. */
  @state() private voiceAgentId = readVoiceAgentId();
  /** Start listening as soon as a lasso lands. */
  @state() private autoListen = readLassoAutoListen();
  /** The lasso the current call is about (glow stays on screen until it ends). */
  private lassoCall = false;
  /** Hover/focus profile card over an orbit orb. */
  @state() private peek: { agent: OrbAgent; x: number; y: number } | null = null;
  private peekTimer = 0;
  /** Center logo: the brand logo (stock InfiniBot mark unless white-labelled). */
  @state() private logoUrl = STOCK_LOGO;
  @state() private logoFailed = false;
  /** Stock branding → Infini wears the animated face (same as the chat sidebar). */
  @state() private stockBrand = true;
  /** Hand control state in the InfiniBot window(s), as broadcast by their controller. */
  @state() private handOn = false;
  /** Shared per-user appearance (ui.appearance.*): blur / clarity / dim / orb photo. */
  @state() private appearance: OrbAppearance = readCachedAppearance();
  /** Resolved orb panel photo (builtin URL or the uploaded data URL), null = none. */
  @state() private photoUrl: string | null = null;
  /** false once ui.appearance.* answered "unknown method" (older gateway): saved on this device only. */
  @state() private appearanceSynced = true;
  /** Brightest region of the panel photo (sets the AA tint floor); null = unknown → white. */
  private photoBrightest: [number, number, number] | null = null;
  private probedPhoto: string | null = null;
  private appearanceTimer = 0;
  private pendingPatch: Partial<OrbAppearance> = {};
  private handChannel: BroadcastChannel | null = null;

  private host!: OrbHost;
  private client: GatewayBrowserClient | null = null;
  private recorder: MediaRecorder | null = null;
  private recStream: MediaStream | null = null;
  private levelRaf = 0;
  private callUnsub: (() => void) | null = null;
  private actions = new ActionTracker();
  private actionTimer = 0;
  private interruptTimer = 0;
  private toastTimer = 0;
  private dragState: { id: number; x0: number; y0: number; dx: number; dy: number; moved: boolean; tap?: () => void } | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.host = createOrbHost();
    this.host.onMessage((m) => this.onHost(m));
    this.handleAppearance(this.appearance); // first paint from the shared cache
    this.connect();
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("pointerdown", this.onGesture, true);
    window.addEventListener("keydown", this.onGesture, true);
    this.host.post("hello");
    try {
      // Same-origin InfiniBot windows (browser tabs, the Electron app) share this channel with the hand controller.
      this.handChannel = new BroadcastChannel(HAND_CHANNEL);
      this.handChannel.onmessage = (e: MessageEvent) => {
        const m = e.data as { type?: string; enabled?: boolean };
        if (m?.type === "state") this.handOn = !!m.enabled;
      };
    } catch {
      this.handChannel = null;
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("pointerdown", this.onGesture, true);
    window.removeEventListener("keydown", this.onGesture, true);
    this.handChannel?.close();
    this.stopRecording(true);
    this.callUnsub?.();
    this.client?.stop();
  }

  protected updated(changed: PropertyValues): void {
    if (!changed.has("view")) return;
    const prev = changed.get("view") as View | undefined;
    this.renderRoot.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    // During a call the user keeps working: give the keyboard back to their apps.
    this.host.post("keyboard", { mode: this.view === "call" ? "on-demand" : "exclusive" });
    // An orb expands into its modal: the modal's clip circle grows from the orb.
    const modal = this.renderRoot.querySelector<HTMLElement>(".modal");
    if (modal && (prev === "home" || prev === undefined) && !reducedMotion() && typeof modal.animate === "function") {
      // origin is HUD-relative; the clip circle is in the modal's own box.
      const x = this.origin.x - modal.offsetLeft;
      const y = this.origin.y - modal.offsetTop;
      modal.animate(
        [
          { clipPath: `circle(26px at ${x}px ${y}px)`, opacity: 0.4 },
          { clipPath: `circle(140% at ${x}px ${y}px)`, opacity: 1 },
        ],
        { duration: 420, easing: EASE },
      );
    }
  }

  // ── gateway ────────────────────────────────────────────────────────────
  private connect(): void {
    const parsed = parseOrbHash(location.hash);
    const { mode } = parsed;
    const { token, password } = orbCredentials(parsed, readSavedControlSettings());
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    if (mode === "lasso") this.view = "lasso";
    const wsUrl = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`;
    setGatewayHttpCredentials({ token, password, gatewayUrl: wsUrl });
    installGatewayFetchAuth();
    this.client = new GatewayBrowserClient({
      url: wsUrl,
      token,
      password,
      clientName: "infinibot-control-ui",
      mode: "webchat",
      instanceId: `orb-${Math.random().toString(36).slice(2, 8)}`,
      onHello: () => {
        this.connected = true;
        this.connError = null;
        void this.refresh();
        void this.rpc<AppBrandingPayload>("branding.get", {}).then((b) => this.onBranding(b), () => undefined);
        void this.fetchAppearance();
      },
      onClose: (info) => {
        this.connected = false;
        if (info.code !== 1000) this.connError = info.reason || "disconnected";
      },
      onEvent: (evt) => {
        if (evt.event === "agentContacts.changed") void this.refresh();
        else if (evt.event === "branding.update") this.onBranding(evt.payload as AppBrandingPayload);
        else if (evt.event === APPEARANCE_CHANGED_EVENT) void this.fetchAppearance();
        else if (evt.event === "chat") {
          this.onChatEvent(evt.payload);
          this.onAgentActivity(evt.payload);
        } else if (evt.event === "agent") this.onAgentActivity(evt.payload);
        else if (evt.event === "desktopOrb.action") this.onOrbAction(evt.payload);
      },
    });
    this.client.start();
    // "/", "@" and Ctrl/⌘K in the orb chat + lasso prompt use the shared command menu.
    void import("../command-modal/attach.js").then((m) => {
      m.registerCommandClient(() => this.client);
      m.installCommandModal();
    });
  }

  private async rpc<T = unknown>(method: string, params?: unknown): Promise<T> {
    if (!this.client) throw new Error("not connected");
    return (await this.client.request(method, params)) as T;
  }

  // ── appearance (shared with the main app's Appearance → Background) ────
  private async fetchAppearance(): Promise<void> {
    try {
      this.handleAppearance(await this.rpc("ui.appearance.get", {}));
      this.appearanceSynced = true;
    } catch {
      this.appearanceSynced = false; // gateway without ui.appearance.*: keep the cached look
    }
  }

  /** Apply a (raw) appearance record: material vars on the host + the panel photo. Public for tests. */
  handleAppearance(raw: unknown): void {
    const a = parseAppearance(raw);
    this.appearance = a;
    writeCachedAppearance(a);
    const ref = orbPhotoRef(a);
    const base = location.pathname.replace(/\/[^/]*$/, "");
    this.photoUrl = resolvePhotoUrl(ref, base, ref === "custom" ? readCachedCustomPhoto(a.photoId) : null);
    if (ref === "custom" && !this.photoUrl && this.client) {
      void this.rpc<{ dataUrl?: string | null }>("ui.appearance.photo.get", {}).then(
        (r) => (this.photoUrl = resolvePhotoUrl("custom", base, r?.dataUrl ?? null)),
        () => undefined,
      );
    }
    this.applyMaterial();
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("photoUrl") && this.photoUrl !== this.probedPhoto) this.probePhoto(this.photoUrl);
  }

  /** Measure the photo once per URL so the glass is exactly as clear as AA allows over it. */
  private probePhoto(url: string | null): void {
    this.probedPhoto = url;
    this.photoBrightest = null;
    this.applyMaterial();
    if (!url) return;
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (this.probedPhoto !== url) return;
      try {
        const n = PHOTO_PROBE_GRID;
        const c = document.createElement("canvas");
        c.width = n;
        c.height = n;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, n, n);
        this.photoBrightest = brightestRegion(ctx.getImageData(0, 0, n, n).data);
        this.applyMaterial();
      } catch {
        /* tainted / undecodable: keep the safe white assumption */
      }
    };
    img.src = url;
  }

  private applyMaterial(): void {
    const vars = materialVars(orbMaterial(this.appearance, "desktop"));
    const photo = materialVars(orbMaterial(this.appearance, "photo", this.photoBrightest ?? undefined));
    for (const [k, v] of Object.entries(vars)) this.style.setProperty(k, v);
    this.style.setProperty("--og-photo-fill-a", photo["--og-fill-a"]);
    this.style.setProperty("--og-photo-thin-a", photo["--og-thin-a"]);
  }

  /** Slider / picker change: apply now, save to the shared pref (debounced). */
  private setAppearance(patch: Partial<OrbAppearance>): void {
    this.handleAppearance({ ...this.appearance, ...patch, updatedAt: Date.now() });
    this.pendingPatch = { ...this.pendingPatch, ...patch };
    clearTimeout(this.appearanceTimer);
    this.appearanceTimer = window.setTimeout(() => {
      const p = this.pendingPatch;
      this.pendingPatch = {};
      if (!this.client || !this.appearanceSynced) return;
      void this.rpc("ui.appearance.set", { patch: p }).then(
        (rec) => this.handleAppearance(rec),
        () => (this.appearanceSynced = false),
      );
    }, 280);
  }

  private resetAppearance(): void {
    clearTimeout(this.appearanceTimer);
    this.pendingPatch = {};
    if (this.client && this.appearanceSynced) {
      void this.rpc("ui.appearance.reset", {}).then((rec) => this.handleAppearance(rec), () => this.handleAppearance(APPEARANCE_DEFAULTS));
    } else this.handleAppearance(APPEARANCE_DEFAULTS);
  }

  private onBranding(b: AppBrandingPayload | null | undefined): void {
    applyOrbBranding(b);
    const br = b?.branding as { logoDataUrl?: string; logoUrl?: string } | undefined;
    const custom = br?.logoDataUrl || br?.logoUrl || "";
    const stock = !custom || /infinibot-(logo|mark)\.png$/.test(custom);
    this.stockBrand = stock;
    this.logoUrl = stock ? STOCK_LOGO : custom;
    this.logoFailed = false;
    this.postGlowTheme();
  }

  /** The lasso glow (drawn by the desktop shell) uses the appearance gradient. */
  private postGlowTheme(): void {
    if (this.host.kind === "browser") return;
    const cs = getComputedStyle(document.documentElement);
    const a = cs.getPropertyValue("--g-primary").trim();
    const b = cs.getPropertyValue("--g-accent").trim();
    if (a) this.host.post("glow-theme", { a, b: b || a });
  }

  /** chat/agent events → the working dot on the matching pinned agent. */
  private onAgentActivity(payload: unknown): void {
    const p = payload as { sessionKey?: string; state?: string; stream?: string; data?: { phase?: string } } | null;
    const m = /^agent:([^:]+):/.exec(String(p?.sessionKey ?? ""));
    if (!m) return;
    const id = m[1];
    const st = p?.state ?? p?.data?.phase;
    let next: OrbAgent["status"] | null = null;
    if (st === "delta" || st === "start" || st === "started") next = "working";
    else if (st === "final" || st === "error" || st === "aborted" || st === "end") next = "ready";
    if (!next) return;
    const cur = this.agents.find((a) => a.id === id);
    if (!cur || cur.status === next || cur.status === "offline") return;
    this.agents = this.agents.map((a) => (a.id === id ? { ...a, status: next } : a));
  }

  private async refresh(): Promise<void> {
    try {
      // Same source as the chat sidebar: pinned rows (order) + catalog (photo, role) + agents.list (brain).
      const [res, al] = await Promise.all([
        this.rpc<{ contacts?: unknown; catalog?: unknown }>("agentContacts.list"),
        this.rpc<{ agents?: unknown }>("agents.list", {}).catch(() => null),
      ]);
      this.agents = toOrbAgents(res?.contacts, { catalog: res?.catalog, agents: al?.agents });
      if (!this.lassoTarget || !this.agents.some((a) => a.id === this.lassoTarget)) {
        this.lassoTarget = this.agents.find((a) => a.id === this.voiceAgentId)?.id ?? this.agents[0]?.id ?? null;
      }
    } catch (e) {
      this.connError = String((e as Error).message ?? e);
    }
    try {
      const st = await this.rpc<OrbStatusLite>("desktopOrb.status");
      const s = st?.settings ?? {};
      this.quick = toQuickActions(s.quickActions);
      this.hotkeys = { orb: s.hotkey ?? this.hotkeys.orb, lasso: s.lassoHotkey ?? this.hotkeys.lasso, lassoOn: s.lassoEnabled !== false };
      // Screen context is Linux/Hyprland only for now (capture runs in the gateway).
      this.screenShareAllowed = s.screenContext?.enabled === true && st?.platform === "hyprland";
      if (typeof s.voiceAgentId === "string" && s.voiceAgentId.trim()) {
        this.voiceAgentId = s.voiceAgentId.trim();
        writeVoiceAgentId(this.voiceAgentId);
      }
      if (typeof s.lassoAutoListen === "boolean") {
        this.autoListen = s.lassoAutoListen;
        writeLassoAutoListen(s.lassoAutoListen);
      }
    } catch {
      /* older gateway: defaults */
    }
  }

  // ── host messages ──────────────────────────────────────────────────────
  private onHost(m: HostMessage): void {
    if (m.type === "state" || m.type === "shown") {
      const clip = m.type === "state" ? (m.clip as LassoClip | null) : null;
      if (clip?.dataUrl) {
        const fresh = clip.capturedAt !== this.clip?.capturedAt;
        this.clip = clip;
        this.clipError = null;
        this.lassoSent = null;
        this.view = "lasso";
        this.postGlowTheme();
        if (fresh && this.autoListen) void this.talkAboutClip();
      } else if (m.mode === "lasso" && !this.clip && m.type === "shown") {
        this.view = "lasso";
      } else if (m.type === "shown" && this.view === "lasso" && !this.clip) {
        this.view = "home";
      }
      if (m.type === "state") this.screenShared = m.share;
      if (m.type === "shown") void this.refresh();
    } else if (m.type === "escape") {
      this.back();
    } else if (m.type === "glow-dismissed") {
      /* the user closed the outline on screen; the clip itself stays until sent/discarded */
    } else if (m.type === "clip-error") {
      this.view = "lasso";
      this.clip = null;
      this.clipError = m.error;
    } else if (m.type === "share") {
      this.screenShared = m.on;
    } else if (m.type === "share-stopped") {
      this.screenShared = false;
      void this.rpc("desktopScreen.share", { on: false }).catch(() => undefined);
    } else if (m.type === "event") {
      if (m.event === "dock") this.docked = (m.payload as { docked?: boolean } | null)?.docked === true;
      this.dispatchEvent(new CustomEvent("orb-event", { detail: m }));
    }
  }

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.host.kind === "browser") this.back();
  };

  private back(): void {
    if (this.view === "capture") {
      this.stopRecording(true);
      this.view = "home";
    } else if (this.view === "lasso") {
      this.discardClip();
    } else if (this.view === "call") {
      this.host.post("close"); // the call keeps running while the orb is hidden
    } else if (this.view === "agent" || this.view === "chat" || this.view === "look") {
      this.view = "home";
    } else {
      this.host.post("close");
    }
  }

  private flash(text: string): void {
    this.toast = text;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toast = null), 2600);
  }


  // ── drag ───────────────────────────────────────────────────────────────
  // Desktop shells move the surface (drag-start / drag-end); a browser tab
  // moves the HUD itself. A press that never travels is a tap.
  private onDragDown = (e: PointerEvent, tap?: () => void) => {
    if (e.button !== 0) return;
    if (!tap && (e.target as HTMLElement).closest("button")) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.dragState = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: this.drag.x, dy: this.drag.y, moved: false, tap };
  };
  private onDragMove = (e: PointerEvent) => {
    const d = this.dragState;
    if (!d || d.id !== e.pointerId) return;
    const mx = e.clientX - d.x0;
    const my = e.clientY - d.y0;
    if (!d.moved && Math.hypot(mx, my) < 5) return;
    if (!d.moved) {
      d.moved = true;
      if (this.host.kind !== "browser") this.host.post("drag-start");
    }
    if (this.host.kind === "browser") this.drag = { x: d.dx + mx, y: d.dy + my };
  };
  private onDragUp = (e: PointerEvent) => {
    const d = this.dragState;
    if (!d || d.id !== e.pointerId) return;
    this.dragState = null;
    if (d.moved) {
      if (this.host.kind !== "browser") this.host.post("drag-end");
    } else {
      d.tap?.();
    }
  };

  /** Remember where the modal should grow from: the clicked orb's centre. */
  private markOrigin(e: Event): void {
    const hud = this.renderRoot.querySelector<HTMLElement>(".hud");
    const el = (e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(".avatar, .core-ring") ?? (e.currentTarget as HTMLElement | null);
    if (!hud || !el) return;
    const h = hud.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    this.origin = { x: r.left + r.width / 2 - h.left, y: r.top + r.height / 2 - h.top };
  }

  // ── agent card + quick chat ────────────────────────────────────────────
  private openAgent(a: OrbAgent, e: Event): void {
    this.markOrigin(e);
    this.cardAgent = a;
    this.view = "agent";
  }

  private sessionOf(a: OrbAgent): string {
    return a.sessionKey ?? `agent:${a.id}:main`;
  }

  private async openChatModal(a: OrbAgent, e?: Event): Promise<void> {
    if (e && this.view === "home") this.markOrigin(e);
    this.cardAgent = a;
    this.chatError = null;
    this.chatWaiting = false;
    this.view = "chat";
    await this.loadChat();
  }

  private async loadChat(): Promise<void> {
    const a = this.cardAgent;
    if (!a) return;
    try {
      const r = await this.rpc<{ messages?: unknown }>("chat.history", { sessionKey: this.sessionOf(a), limit: 30 });
      this.chatLines = toChatLines(r?.messages, 6);
    } catch (e) {
      this.chatError = String((e as Error).message ?? e);
    }
  }

  private onChatEvent(payload: unknown): void {
    const p = payload as { sessionKey?: string; state?: string } | null;
    if (this.view !== "chat" || !this.cardAgent || !p) return;
    if (p.sessionKey && p.sessionKey !== this.sessionOf(this.cardAgent)) return;
    if (p.state === "final" || p.state === "error" || p.state === "aborted") {
      this.chatWaiting = false;
      void this.loadChat();
    }
  }

  private async sendChat(): Promise<void> {
    const a = this.cardAgent;
    const text = this.chatDraft.trim();
    if (!a || !text || this.chatSending) return;
    this.chatSending = true;
    this.chatError = null;
    try {
      await this.rpc("chat.send", { sessionKey: this.sessionOf(a), message: text, idempotencyKey: newRequestId("orbchat") });
      this.chatLines = [...this.chatLines, { role: "user" as const, text }].slice(-6);
      this.chatDraft = "";
      this.chatWaiting = true;
    } catch (e) {
      this.chatError = String((e as Error).message ?? e);
    } finally {
      this.chatSending = false;
    }
  }

  // ── Skydive live strip ─────────────────────────────────────────────────
  /** Every call-state update: live partial words, agent words, barge-in. */
  private onCallLive(prevAgentState: string | null, nextAgentState: string | null, transcript: LiveLine[]): void {
    const lines = transcript.filter((l) => l.text.trim());
    this.partial = livePartial(lines);
    const lastAgent = [...lines].reverse().find((l) => l.who === "agent");
    this.agentLine = lastAgent?.text.trim() ?? "";
    if (detectBargeIn(prevAgentState, nextAgentState, lines)) {
      this.interrupted = true;
      clearTimeout(this.interruptTimer);
      this.interruptTimer = window.setTimeout(() => (this.interrupted = false), 2200);
    } else if (nextAgentState === "speaking" || nextAgentState === "thinking") {
      // The next reply started: the interrupted badge has done its job.
      if (this.interrupted && !this.partial) this.interrupted = false;
    }
  }

  /** Gateway desktopOrb.action: current action line + (screen actions) the host glides + rings. */
  private onOrbAction(raw: unknown): void {
    const ev = parseOrbAction(raw);
    if (!ev || !actionIsOurs(ev, this.callAgent?.id ?? null)) return;
    this.applyAction(ev);
  }

  private applyAction(ev: OrbActionEventLite): void {
    const now = Date.now();
    this.actions.apply(ev, now);
    this.refreshActionLabel();
    const msg = hostActMessage(ev, reducedMotion());
    if (msg && this.host.kind !== "browser") this.host.post("act", msg);
  }

  private refreshActionLabel(): void {
    const now = Date.now();
    this.actionLabel = this.actions.label(now);
    clearTimeout(this.actionTimer);
    const next = this.actions.nextChangeAt();
    if (next !== null) this.actionTimer = window.setTimeout(() => this.refreshActionLabel(), Math.max(16, next - now + 5));
  }

  private renderLive(compact = false) {
    const p = this.partial;
    const showAgent = compact && !p && this.agentLine;
    return html`<div class="live-strip ${compact ? "compact" : ""}" aria-live="polite">
      ${this.interrupted
        ? html`<p class="live-chip intr" role="status"><span class="ic">${icons.pause}</span>Interrupted — listening</p>`
        : nothing}
      ${p
        ? html`<p class="live-words"><span class="ic mic">${icons.mic}</span><span class="st">${p.stable}</span>${p.stable && p.tentative && !/^[,.;:!?)]/.test(p.tentative) ? " " : ""}<span class="tn">${p.tentative}</span><i class="caret" aria-hidden="true"></i></p>`
        : showAgent
          ? html`<p class="live-words agent"><span class="st">${this.agentLine}</span></p>`
          : nothing}
      ${this.actionLabel
        ? html`<p class="live-act" role="status"><span class="ic">${icons.target}</span><span class="act-t">${this.actionLabel}</span><i class="act-run" aria-hidden="true"></i></p>`
        : nothing}
    </div>`;
  }

  /** The docked strip: what Skydive shows next to the action. */
  private renderDocked() {
    const a = this.callAgent;
    const speaking = this.callAgentState === "speaking";
    return html`<div class="dock-strip ${speaking ? "speaking" : ""} ${this.interrupted ? "intr" : ""}" role="dialog" aria-label="InfiniBot is working"
      @pointerdown=${(e: PointerEvent) => this.onDragDown(e)} @pointermove=${this.onDragMove} @pointerup=${this.onDragUp} @pointercancel=${this.onDragUp}>
      ${this.renderVoiceOrb(a, "sm")}
      <div class="dock-body">
        <p class="dock-status">${a ? html`<b>${a.name}</b> · ` : nothing}${this.interrupted ? "Interrupted" : this.callAgent ? callStatusText(this.callPhase, this.callAgentState, this.callError) : "Working"}</p>
        ${this.renderLive(true)}
      </div>
    </div>`;
  }

  // ── voice call ─────────────────────────────────────────────────────────
  private async startCall(a: OrbAgent): Promise<void> {
    // Before any await: an AudioContext made in the tap starts running in
    // WebKit (the Linux orb); one made later can stay suspended for good.
    primeMicContext();
    const store = await import("../views/voice-robovoice/call-store.js");
    this.callStore = store;
    const { voiceCall } = store;
    if (voiceCall.inProgress()) {
      this.view = "call";
      return;
    }
    voiceCall.primeAudio();
    this.callAgent = a;
    this.callLines = [];
    this.callError = null;
    this.callMuted = false;
    this.view = "call";
    this.callUnsub?.();
    this.callStage = "starting";
    this.callIssue = null;
    this.micWarn = null;
    this.micBars = [];
    let micListed = false;
    this.callUnsub = voiceCall.subscribe((s) => {
      this.callPhase = s.phase as CallPhaseLike;
      this.onCallLive(this.callAgentState, s.agentState, s.transcript as LiveLine[]);
      this.callAgentState = s.agentState;
      this.callError = s.error;
      this.callLines = s.transcript.filter((l) => l.text.trim()).slice(-3).map((l) => ({ who: l.who, text: l.text, final: l.final !== false }));
      if ((s.phase === "ended" || s.phase === "failed") && this.screenShared) void this.setScreenShare(false);
      // Labels are only readable once the mic is granted: list the mics then.
      if (s.phase === "active" && !micListed) {
        micListed = true;
        void this.refreshMics();
      }
      if (s.phase === "failed") void this.refreshMics();
    });
    navigator.mediaDevices?.addEventListener?.("devicechange", this.onDeviceChange);
    cancelAnimationFrame(this.levelRaf);
    let lastDiag = 0;
    let lastState = 0;
    let smooth = 0;
    const tick = () => {
      const lv = voiceCall.levels();
      // mic.level is 0..100, agentLevel too: scale both to the 0..1 orb.
      const agent = lv.agentLevel / 100;
      const target = Math.min(1, Math.max(meterLevel(lv.mic.level), agent));
      smooth = smoothLevel(smooth, target);
      this.style.setProperty("--lv", smooth.toFixed(3));
      writeMeterBars(this.renderRoot, agent > 0.01 ? agentBars(agent, performance.now(), 12) : micBarsScale(lv.mic.bars));
      const now = Date.now();
      if (now - lastState > 100) {
        lastState = now;
        this.level = smooth;
        this.micBars = lv.mic.bars;
      }
      if (now - lastDiag > 200) {
        lastDiag = now;
        const d = voiceCall.diagnostics();
        if (d) {
          this.callStage = d.stage;
          this.callIssue = d.error;
          this.callTranscribing = d.transcribing;
          this.micWarn = micWarning(d.mic, { now, muted: this.callMuted, deviceCount: this.micDeviceCount, stage: d.stage });
        }
      }
      if (this.view === "call") this.levelRaf = requestAnimationFrame(tick);
    };
    this.levelRaf = requestAnimationFrame(tick);
    try {
      await voiceCall.begin(a.id, { sessionKey: a.sessionKey });
    } catch (e) {
      this.callError = String((e as Error).message ?? e);
      this.callPhase = "failed";
    }
  }

  /** Reopen the mic and start over with the same agent (in the Retry tap). */
  private async retryCall(): Promise<void> {
    const a = this.callAgent;
    if (!a) return;
    primeMicContext();
    const { voiceCall } = await import("../views/voice-robovoice/call-store.js");
    await voiceCall.end();
    voiceCall.reset();
    await this.startCall(a);
  }

  /** Audio inputs (labels appear once the mic was granted) + the saved pick. */
  private async refreshMics(): Promise<void> {
    try {
      const all = (await navigator.mediaDevices?.enumerateDevices?.()) ?? [];
      const mics = all.filter((d) => d.kind === "audioinput");
      this.micDeviceCount = mics.length;
      this.micDevices = mics
        .filter((d) => d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications")
        .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
      const { loadAudioPrefs } = await import("../views/voice-robovoice/audio-output.js");
      this.micDeviceId = loadAudioPrefs().micDeviceId;
    } catch {
      this.micDeviceCount = null;
    }
  }

  private async pickMic(deviceId: string): Promise<void> {
    this.micDeviceId = deviceId;
    const [{ saveAudioPrefs }, { voiceCall }] = await Promise.all([import("../views/voice-robovoice/audio-output.js"), import("../views/voice-robovoice/call-store.js")]);
    saveAudioPrefs({ micDeviceId: deviceId });
    try {
      await voiceCall.setMicDevice(deviceId);
      this.flash("Microphone switched");
    } catch (e) {
      this.flash(`Couldn't switch mic: ${String((e as Error).message ?? e)}`);
    }
  }

  private async endCall(): Promise<void> {
    const { voiceCall } = await import("../views/voice-robovoice/call-store.js");
    if (this.screenShared) await this.setScreenShare(false);
    await voiceCall.end();
    cancelAnimationFrame(this.levelRaf);
    this.partial = null;
    this.interrupted = false;
    this.actions.reset();
    this.actionLabel = "";
    this.host.post("act", { phase: "clear", reducedMotion: reducedMotion() });
    navigator.mediaDevices?.removeEventListener?.("devicechange", this.onDeviceChange);
    this.callStage = "idle";
    this.micWarn = null;
    if (this.lassoCall) {
      this.lassoCall = false;
      this.host.post("glow-off");
    }
    this.view = "home";
  }

  private async toggleMute(): Promise<void> {
    const { voiceCall } = await import("../views/voice-robovoice/call-store.js");
    this.callMuted = !this.callMuted;
    await voiceCall.setMuted(this.callMuted);
  }

  /** Phase 2: per-call opt-in. The gateway owns the share state; the shell shows the pill. */
  private async setScreenShare(on: boolean): Promise<void> {
    try {
      await this.rpc("desktopScreen.share", { on, agentId: this.callAgent?.id, sessionKey: this.callAgent?.sessionKey, label: this.callAgent?.name });
      this.screenShared = on;
      this.host.post("share", { on, label: this.callAgent?.name ?? "" });
    } catch (e) {
      this.flash(String((e as Error).message ?? e));
    }
  }

  // ── quick voice capture ────────────────────────────────────────────────
  private async startCapture(kind: QuickKind): Promise<void> {
    this.capKind = kind;
    this.capText = "";
    this.capDraft = null;
    this.capError = null;
    this.capPhase = "listening";
    this.view = "capture";
    try {
      this.recStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      this.capPhase = "typing";
      this.capError = `Microphone unavailable (${(e as Error).name || "error"}) — type it instead.`;
      return;
    }
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find(
      (t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t),
    );
    const rec = new MediaRecorder(this.recStream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (ev) => ev.data.size && chunks.push(ev.data);
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
      this.releaseMic();
      if (this.recorder === rec && this.capPhase === "listening") void this.transcribe(blob);
      this.recorder = null;
    };
    this.recorder = rec;
    rec.start(250);
    this.watchSilence(this.recStream, rec);
  }

  private watchSilence(stream: MediaStream, rec: MediaRecorder): void {
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    const t0 = performance.now();
    let spoke = false;
    let quietSince = 0;
    const loop = () => {
      if (this.recorder !== rec || rec.state !== "recording") {
        void ctx.close();
        this.level = 0;
        return;
      }
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      this.level = Math.min(1, rms * 9);
      const now = performance.now();
      if (rms > 0.02) {
        spoke = true;
        quietSince = 0;
      } else if (spoke) {
        quietSince ||= now;
        if (now - quietSince > 1800) return this.stopRecording(false);
      }
      if (now - t0 > 45_000) return this.stopRecording(false);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  private stopRecording(discard: boolean): void {
    const rec = this.recorder;
    if (discard) this.recorder = null;
    if (rec && rec.state === "recording") rec.stop();
    if (discard) this.releaseMic();
  }

  private releaseMic(): void {
    this.recStream?.getTracks().forEach((t) => t.stop());
    this.recStream = null;
  }

  private async transcribe(blob: Blob): Promise<void> {
    this.capPhase = "transcribing";
    try {
      const form = new FormData();
      const ext = /ogg/.test(blob.type) ? "ogg" : /mp4/.test(blob.type) ? "m4a" : "webm";
      form.append("file", blob, `orb-capture.${ext}`);
      form.append("response_format", "json");
      const res = await fetch("/api/voice/stt", { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as { text?: string; error?: unknown } | null;
      if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : `speech-to-text HTTP ${res.status}`);
      const text = String(data?.text ?? "").trim();
      if (!text) {
        this.capPhase = "typing";
        this.capError = "Didn’t catch that — type it, or try again.";
        return;
      }
      this.capText = text;
      await this.structure();
    } catch (e) {
      this.capPhase = "typing";
      this.capError = String((e as Error).message ?? e);
    }
  }

  private async structure(): Promise<void> {
    const transcript = this.capText.trim();
    if (!transcript) return;
    this.capPhase = "structuring";
    this.capError = null;
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const r = await this.rpc<{ draft: Record<string, unknown> }>("capture.structure", { kind: this.capKind, transcript, timeZone: tz });
      this.capDraft = r.draft;
      this.capPhase = "confirm";
    } catch (e) {
      this.capPhase = "typing";
      this.capError = String((e as Error).message ?? e);
    }
  }

  private async saveCapture(): Promise<void> {
    if (!this.capDraft) return;
    this.capPhase = "saving";
    try {
      await this.rpc("capture.save", { draft: this.capDraft, clientRequestId: newRequestId("orbcap") });
      this.capPhase = "saved";
      this.flash(QUICK_ACTIONS[this.capKind].saved);
      window.setTimeout(() => {
        if (this.view === "capture" && this.capPhase === "saved") this.view = "home";
      }, 900);
    } catch (e) {
      this.capPhase = "confirm";
      this.capError = String((e as Error).message ?? e);
    }
  }

  // ── lasso ──────────────────────────────────────────────────────────────
  private discardClip(): void {
    this.clip = null;
    this.clipError = null;
    this.lassoPrompt = "";
    this.lassoSent = null;
    this.host.post("clip-done");
    this.host.post("glow-off");
    this.view = "home";
  }

  private setVoiceAgent(id: string): void {
    this.voiceAgentId = id;
    this.lassoTarget = id;
    writeVoiceAgentId(id);
    void this.rpc("desktopOrb.settings.set", { patch: { voiceAgentId: id } }).catch(() => undefined);
  }

  private setAutoListen(on: boolean): void {
    this.autoListen = on;
    writeLassoAutoListen(on);
    void this.rpc("desktopOrb.settings.set", { patch: { lassoAutoListen: on } }).catch(() => undefined);
  }

  /** The agent lasso voice goes to: the selected target, else the default voice agent (Infini). */
  private lassoAgent(): OrbAgent | null {
    const id = this.lassoTarget ?? this.voiceAgentId;
    return (
      this.agents.find((a) => a.id === id) ??
      this.agents.find((a) => a.id === this.voiceAgentId) ??
      (id ? { ...this.fallbackAgent(id) } : null)
    );
  }

  /** The default voice agent may not be pinned: still callable. */
  private fallbackAgent(id: string): OrbAgent {
    return {
      id,
      name: id === "main" ? "Infini" : id,
      initials: id.slice(0, 2).toUpperCase(),
      avatarUrl: null,
      sessionKey: null,
      hint: "",
      role: id === "main" ? "Main agent" : "Agent",
      model: null,
      status: "ready",
      unread: 0,
      infini: id === "main",
    };
  }

  /**
   * Lasso → voice: the crop + the marked full screen go into the agent's voice
   * session first (so the brain has the picture), then the call starts
   * listening on that same session. The glow stays on screen during the call.
   */
  private async talkAboutClip(): Promise<void> {
    // Auto listen after a lasso: make the mic's audio context now, while the
    // lasso's user gesture still counts (the call starts after chat.send).
    primeMicContext();
    const clip = this.clip;
    const agent = this.lassoAgent();
    if (!clip || !agent || this.lassoSending) return;
    const atts = clipAttachments(clip);
    if (!atts.length) return;
    this.lassoSending = true;
    this.clipError = null;
    const sessionKey = voiceSessionKey(agent.id);
    try {
      await this.rpc("chat.send", {
        sessionKey,
        message: lassoMessage(this.lassoPrompt, clip, { voice: !this.lassoPrompt.trim() }),
        attachments: atts,
        idempotencyKey: newRequestId("orblassovoice"),
      });
      this.clip = null;
      this.lassoPrompt = "";
      this.host.post("clip-done", { keepGlow: true });
      this.lassoCall = true;
      await this.startCall({ ...agent, sessionKey });
    } catch (e) {
      this.clipError = String((e as Error).message ?? e);
    } finally {
      this.lassoSending = false;
    }
  }

  private async sendClip(): Promise<void> {
    const clip = this.clip;
    const agent = this.lassoAgent();
    if (!clip || !agent) return;
    const atts = clipAttachments(clip);
    if (!atts.length) return;
    this.lassoSending = true;
    try {
      await this.rpc("chat.send", {
        sessionKey: agent.sessionKey ?? voiceSessionKey(agent.id),
        message: lassoMessage(this.lassoPrompt, clip),
        attachments: atts,
        idempotencyKey: newRequestId("orblasso"),
      });
      this.lassoSent = agent;
      this.clip = null; // nothing retained beyond what was sent
      this.host.post("clip-done");
    } catch (e) {
      this.clipError = String((e as Error).message ?? e);
    } finally {
      this.lassoSending = false;
    }
  }

  /**
   * Hand control lives in the InfiniBot window (it drives that UI). From the
   * orb: Electron / browser → toggle it over the shared BroadcastChannel; the
   * Hyprland shell (separate WebKit process, no shared channel) → open
   * InfiniBot on the hand control sheet, where one click turns it on.
   */
  private toggleHand(): void {
    if (this.host.kind !== "orb-shell" && this.handChannel) {
      this.handChannel.postMessage({ type: "toggle" });
      this.flash(this.handOn ? "Hand control off" : "Hand control — turning on in InfiniBot");
      return;
    }
    this.host.post("open-external", { url: `${location.origin}/?handControl=1` });
    this.flash("Opening hand control in InfiniBot");
  }

  private openChat(agent: OrbAgent): void {
    const key = agent.sessionKey ?? `agent:${agent.id}:main`;
    const url = `${location.origin}/chat?session=${encodeURIComponent(key)}`;
    if (this.host.kind === "browser") window.open(url, "_blank");
    else this.host.post("open-external", { url });
  }

  // ── render ─────────────────────────────────────────────────────────────
  render() {
    if (this.docked) return this.renderDocked();
    const modalOpen = this.view !== "home";
    return html`
      <div class="hud ${modalOpen ? "has-modal" : ""}" style="translate:${this.drag.x}px ${this.drag.y}px" role="dialog" aria-label="InfiniBot orb">
        <header class="strip" @pointerdown=${(e: PointerEvent) => this.onDragDown(e)} @pointermove=${this.onDragMove} @pointerup=${this.onDragUp} @pointercancel=${this.onDragUp}>
          <span class="tag">
            <span class="conn ${this.connected ? "on" : ""}" title=${this.connected ? "Connected" : this.connError ?? "Connecting…"}></span>
            <b>InfiniBot</b><i>//</i><span>${this.connected ? "linked" : this.connError ? "offline" : "linking"}</span>
          </span>
          <span class="spacer"></span>
          <span class="chip ${this.screenShared ? "live" : ""}" title="Screen watch stays off unless you turn it on inside a voice call">
            ${orbIcons.screen(12)} Screen ${this.screenShared ? "live" : "off"}
          </span>
          <button class="mini" aria-label="Orb look: glass and backdrop" title="Look — glass, blur and backdrop photo" @click=${(e: Event) => { this.markOrigin(e); this.view = "look"; }}>${orbIcons.tune(15)}</button>
          <button class="mini" aria-label="Close" @click=${() => this.host.post("close")}>${orbIcons.close(14)}</button>
        </header>
        <div class="field" aria-hidden=${modalOpen ? "true" : "false"}>
          <span class="ring r-orbit" aria-hidden="true"></span>
          <span class="ring r-ticks" aria-hidden="true"></span>
          <span class="ring r-inner" aria-hidden="true"></span>
          ${this.renderCore()}
          <div class="agents ${this.agents.length > 9 ? "dense" : ""}" aria-label="Pinned agents">
            ${this.agents.map((a, i) => {
              const n = Math.max(this.agents.length, 1);
              return html`<button class="circle" data-agent=${a.id} style="--a:${(-90 + (i * 360) / n).toFixed(2)}deg;--i:${i}"
                aria-label=${`${a.name} — ${a.role}, ${statusLabel(a.status)}. Open profile`} aria-describedby=${this.peek?.agent.id === a.id ? "orb-peek" : nothing}
                @click=${(e: Event) => this.openAgent(a, e)}
                @mouseenter=${(e: Event) => this.showPeek(a, e)} @mouseleave=${() => this.hidePeekSoon()}
                @focus=${(e: Event) => this.showPeek(a, e)} @blur=${() => this.hidePeekSoon()}>
                ${this.avatar(a)}<span class="dot ${a.status}" aria-hidden="true"></span><span class="label">${a.name}</span>
              </button>`;
            })}
          </div>
          ${this.renderPeek()}
          ${this.agents.length
            ? nothing
            : html`<p class="empty">${this.connected ? "Pin agents in the chat sidebar and they orbit here." : this.connError ? `Can’t reach InfiniBot — ${this.connError}` : "Connecting…"}</p>`}
        </div>
        <nav class="dock quick" aria-label="Quick voice actions">
          ${this.quick.map(
            (k, i) => html`<button class="circle small" style="--i:${i + this.agents.length}" title=${QUICK_ACTIONS[k].prompt}
              @click=${(e: Event) => { this.markOrigin(e); void this.startCapture(k); }}>
              <span class="avatar sm action">${orbIcons[k](18)}</span><span class="label">${QUICK_ACTIONS[k].label.replace(/^New /, "")}</span>
            </button>`,
          )}
          ${this.hotkeys.lassoOn
            ? html`<button class="circle small lasso-orb" title="Draw around anything on screen and send it to an agent" @click=${() => this.host.post("lasso")}>
                <span class="avatar sm action">${orbIcons.lasso(18)}</span><span class="label">Lasso</span>
              </button>`
            : nothing}
          <button class="circle small hand-orb ${this.handOn ? "on" : ""}" aria-pressed=${this.handOn ? "true" : "false"}
            title=${this.handOn ? "Hand control is on — tap to turn it off" : "Control InfiniBot with your hand (webcam, on-device)"}
            @click=${() => this.toggleHand()}>
            <span class="avatar sm action">${orbIcons.hand(18)}</span><span class="label">Hand</span>
          </button>
        </nav>
        <footer class="keys">
          <span><kbd>${this.hotkeys.orb}</kbd> orb</span>
          ${this.hotkeys.lassoOn ? html`<span><kbd>${this.hotkeys.lasso}</kbd> lasso</span>` : nothing}
          <span><kbd>Esc</kbd> close</span>
        </footer>
        ${modalOpen
          ? html`<div class="scrim" style="--ox:${this.origin.x}px;--oy:${this.origin.y}px" @click=${() => this.back()}></div>
              <section class="modal m-${this.view} ${this.photoUrl ? "has-photo" : ""}" role="dialog" aria-label=${this.titleText()}>
                ${this.photoUrl ? html`<div class="m-photo" aria-hidden="true" style="background-image:url(${JSON.stringify(this.photoUrl)})"></div>` : nothing}
                <div class="m-head">
                  <button class="mini" aria-label="Back" @click=${() => this.back()}>${orbIcons.back(15)}</button>
                  <span class="m-title"><small>${this.kickerText()}</small><b>${this.titleText()}</b></span>
                  <button class="mini" aria-label="Close" @click=${() => this.host.post("close")}>${orbIcons.close(14)}</button>
                </div>
                <div class="body">${this.renderView()}</div>
              </section>`
          : nothing}
        ${this.toast ? html`<div class="toast" role="status">${orbIcons.check(16)}<span>${this.toast}</span></div>` : nothing}
      </div>
    `;
  }

  private renderCore() {
    const first = this.agents[0];
    const tap = () => {
      if (first) void this.openChatModal(first);
    };
    return html`<div class="core ${this.connected ? "live" : ""}" role="button" tabindex="0"
      aria-label=${first ? `Chat with ${first.name} — drag to move the orb` : "InfiniBot — drag to move the orb"}
      @pointerdown=${(e: PointerEvent) => {
        const hud = this.renderRoot.querySelector<HTMLElement>(".hud");
        const core = e.currentTarget as HTMLElement;
        this.onDragDown(e, () => {
          if (hud) {
            const h = hud.getBoundingClientRect();
            const r = core.getBoundingClientRect();
            this.origin = { x: r.left + r.width / 2 - h.left, y: r.top + r.height / 2 - h.top };
          }
          tap();
        });
      }}
      @pointermove=${this.onDragMove} @pointerup=${this.onDragUp} @pointercancel=${this.onDragUp}
      @keydown=${(e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), tap())}>
      <span class="core-halo" aria-hidden="true"></span>
      <span class="core-ring" aria-hidden="true"></span>
      <span class="core-glass">${this.logoFailed
        ? orbIcons.mark(40)
        : html`<img class="core-logo" src=${this.logoUrl} alt="InfiniBot" draggable="false" @error=${() => (this.logoFailed = true)} />`}</span>
    </div>`;
  }

  private kickerText(): string {
    if (this.view === "agent") return "Agent";
    if (this.view === "chat") return "Chat";
    if (this.view === "call") return "Voice";
    if (this.view === "capture") return "Quick voice";
    if (this.view === "lasso") return "Lasso";
    if (this.view === "look") return "Appearance";
    return "";
  }

  private titleText(): string {
    if (this.view === "agent" || this.view === "chat") return this.cardAgent?.name ?? "Agent";
    if (this.view === "call") return this.callAgent?.name ?? "Voice call";
    if (this.view === "capture") return QUICK_ACTIONS[this.capKind].label;
    if (this.view === "lasso") return "Screen selection";
    if (this.view === "look") return "Orb look";
    return "InfiniBot";
  }

  private renderView() {
    if (this.view === "agent") return this.renderAgent();
    if (this.view === "chat") return this.renderChat();
    if (this.view === "call") return this.renderCall();
    if (this.view === "capture") return this.renderCapture();
    if (this.view === "lasso") return this.renderLasso();
    if (this.view === "look") return this.renderLook();
    return nothing;
  }

  /**
   * Same face as the chat sidebar (features/group_chat/member-identity.ts):
   * Infini → the animated Infini face (stock branding) or the brand logo;
   * everyone else → their profile photo; initials only when there is none.
   */
  private avatar(a: OrbAgent, size: "lg" | "sm" = "lg") {
    if (a.infini) {
      return html`<span class="avatar ${size} infini">
        ${this.stockBrand
          ? html`<infini-face class="face" state=${this.callAgent?.id === a.id && this.callAgentState === "speaking" ? "speaking" : "idle"} label=""></infini-face>`
          : html`<img src=${this.logoUrl} alt="" draggable="false" />`}
      </span>`;
    }
    return html`<span class="avatar ${size} ${a.avatarUrl ? "photo" : ""}">
      ${a.avatarUrl
        ? html`<img src=${a.avatarUrl} alt="" draggable="false" @error=${(e: Event) => {
            const img = e.target as HTMLElement;
            img.style.display = "none";
            img.parentElement?.classList.remove("photo");
          }} />`
        : nothing}
      <span class="initials">${a.initials}</span>
    </span>`;
  }

  // ── hover / focus profile card ─────────────────────────────────────────
  private showPeek(a: OrbAgent, e: Event): void {
    clearTimeout(this.peekTimer);
    const hud = this.renderRoot.querySelector<HTMLElement>(".hud");
    const el = e.currentTarget as HTMLElement | null;
    if (!hud || !el) return;
    const h = hud.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    this.peek = { agent: a, x: r.left + r.width / 2 - h.left, y: r.top + r.height / 2 - h.top };
  }

  private hidePeekSoon(): void {
    clearTimeout(this.peekTimer);
    this.peekTimer = window.setTimeout(() => (this.peek = null), 260);
  }

  private profileLines(a: OrbAgent) {
    return html`<dl class="facts">
      <div><dt>Role</dt><dd>${a.role}</dd></div>
      <div><dt>Brain</dt><dd title=${a.model ?? ""}>${modelLabel(a.model)}</dd></div>
      <div><dt>Status</dt><dd class="st ${a.status}"><i aria-hidden="true"></i>${statusLabel(a.status)}${a.unread ? html` · ${a.unread} unread` : nothing}</dd></div>
    </dl>`;
  }

  private renderPeek() {
    const p = this.peek;
    if (!p || this.view !== "home") return nothing;
    const a = this.agents.find((x) => x.id === p.agent.id) ?? p.agent;
    const hud = this.renderRoot.querySelector<HTMLElement>(".hud");
    const W = hud?.clientWidth ?? 420;
    const H = hud?.clientHeight ?? 540;
    const cw = 236;
    const ch = 196;
    // Sit on the far side of the orb from the centre, clamped inside the HUD.
    const below = p.y < H / 2;
    const left = Math.max(6, Math.min(W - cw - 6, p.x - cw / 2));
    const top = below ? Math.min(H - ch - 6, p.y + 40) : Math.max(40, p.y - 40 - ch);
    return html`<div id="orb-peek" class="peek" role="tooltip" style="left:${left}px;top:${top}px"
      @mouseenter=${() => clearTimeout(this.peekTimer)} @mouseleave=${() => this.hidePeekSoon()}>
      <div class="peek-head">
        ${this.avatar(a, "sm")}
        <span class="peek-name"><b>${a.name}</b>${a.hint ? html`<small>${a.hint}</small>` : nothing}</span>
      </div>
      ${this.profileLines(a)}
      <div class="peek-acts">
        <button class="primary sm" @click=${() => { this.peek = null; this.cardAgent = a; void this.startCall(a); }}>${orbIcons.mic(14)} Voice</button>
        <button class="ghost sm" @click=${(e: Event) => { this.peek = null; void this.openChatModal(a, e); }}>${orbIcons.chat(14)} Chat</button>
      </div>
    </div>`;
  }

  private renderAgent() {
    const a = this.cardAgent;
    if (!a) return nothing;
    return html`
      <div class="agent-card">
        <div class="hero-orb"><span class="spin" aria-hidden="true"></span>${this.avatar(a)}</div>
        <p class="hint">${a.hint || "Pinned agent — talk, type or show it your screen."}</p>
        ${this.profileLines(a)}
        <div class="acts">
          <button class="act" data-autofocus @click=${() => void this.startCall(a)}><span class="act-orb hot">${orbIcons.mic(20)}</span><span>Voice</span></button>
          <button class="act" @click=${() => void this.openChatModal(a)}><span class="act-orb">${orbIcons.chat(20)}</span><span>Chat</span></button>
          ${this.hotkeys.lassoOn
            ? html`<button class="act" @click=${() => { this.lassoTarget = a.id; this.host.post("lasso"); }}><span class="act-orb">${orbIcons.lasso(20)}</span><span>Lasso</span></button>`
            : nothing}
          <button class="act" @click=${() => this.openChat(a)}><span class="act-orb">${orbIcons.external(19)}</span><span>Full chat</span></button>
        </div>
        <p class="foot">${orbIcons.screen(13)} Screen watch is off — turn it on inside a voice call only when you want ${a.name} to see.</p>
      </div>
    `;
  }

  private renderChat() {
    const a = this.cardAgent;
    if (!a) return nothing;
    return html`
      <div class="chat">
        <div class="msgs" role="log" aria-live="polite">
          ${this.chatLines.length
            ? this.chatLines.map((l) => html`<p class="msg ${l.role}">${l.text}</p>`)
            : html`<p class="prompt">No messages yet — say hi to ${a.name}.</p>`}
          ${this.chatWaiting ? html`<p class="msg assistant typing" aria-label="${a.name} is replying"><i></i><i></i><i></i></p>` : nothing}
        </div>
        ${this.chatError ? html`<p class="error" role="alert">${this.chatError}</p>` : nothing}
        <div class="composer">
          <textarea data-autofocus data-ib-composer="orb-chat" rows="2" placeholder=${`Message ${a.name}…`} .value=${this.chatDraft}
            @input=${(e: Event) => (this.chatDraft = (e.target as HTMLTextAreaElement).value)}
            @keydown=${(e: KeyboardEvent) => e.key === "Enter" && !e.shiftKey && (e.preventDefault(), void this.sendChat())}></textarea>
          <button class="send" aria-label="Send" ?disabled=${this.chatSending || !this.chatDraft.trim()} @click=${() => void this.sendChat()}>${orbIcons.send(18)}</button>
        </div>
        <div class="row tight">
          <button class="ghost" @click=${() => void this.startCall(a)}>${orbIcons.mic(15)} Voice</button>
          <button class="ghost" @click=${() => this.openChat(a)}>${orbIcons.external(15)} Full chat</button>
        </div>
      </div>
    `;
  }

  /** One visual state for the voice orb (call view + docked strip). */
  private voiceOrbState(stage: OrbVoiceStage | "idle" = this.callStage): VoiceOrbState {
    if (this.interrupted) return "interrupted";
    if (this.callPhase === "failed" || stage === "error") return "error";
    if (!this.callAgent || this.view === "home") return this.callAgent ? voiceOrbStateOf(stage, this.callAgentState) : "idle";
    if (this.callPhase === "starting" || this.callPhase === "connecting") return "starting";
    return voiceOrbStateOf(stage, this.callAgentState);
  }

  /**
   * The voice orb: gold rings + glow scaled by the live mic / reply level
   * (--lv, written straight onto the host each frame — no re-render), ripples
   * while the agent speaks, a sweeping arc while it thinks. Transform and
   * opacity only, so WebKitGTK composites it on the GPU. The centre is a fixed
   * square: the agent photo, or the InfiniBot mark at its own aspect ratio.
   */
  private renderVoiceOrb(a: OrbAgent | null, size: "lg" | "sm", stage: OrbVoiceStage | "idle" = this.callStage) {
    const st = this.voiceOrbState(stage);
    return html`<div class="vo vo-${size}" data-state=${st} aria-hidden="true">
      <span class="vo-glow"></span>
      <span class="vo-ripple"></span><span class="vo-ripple"></span><span class="vo-ripple"></span>
      <span class="vo-ring vo-r3"></span><span class="vo-ring vo-r2"></span><span class="vo-ring vo-r1"></span>
      <span class="vo-arc"></span>
      <span class="vo-core">${a && !a.infini ? this.avatar(a, size) : html`<img class="vo-logo" src=${this.logoUrl} alt="" draggable="false" />`}</span>
      ${st === "interrupted" ? html`<span class="vo-badge">${icons.pause}</span>` : nothing}
    </div>`;
  }

  private renderSteps(stage: OrbVoiceStage | "idle") {
    const at = ORB_VOICE_STEPS.findIndex((s) => s.stage === stage);
    return html`<ol class="steps ${stage === "error" ? "err" : ""}" aria-label="Call steps">
      ${ORB_VOICE_STEPS.map(
        (s, i) => html`<li class="${i === at ? "st-now" : at > i ? "st-done" : ""}" aria-current=${i === at ? "step" : "false"}><i></i><span>${s.label}</span></li>`,
      )}
    </ol>`;
  }

  private renderMeter(stage: OrbVoiceStage | "idle") {
    const bars = this.micBars.length ? this.micBars : Array(12).fill(4);
    const pct = Math.round(Math.min(1, this.level) * 100);
    const off = stage === "starting" || stage === "error" || this.callMuted;
    return html`<div class="meter ${off ? "off" : ""} ${stage === "hearing" ? "hot" : ""} ${stage === "speaking" ? "agent" : ""}" role="meter" aria-label=${stage === "speaking" ? "Reply level" : "Microphone level"} aria-valuemin="0" aria-valuemax="100" aria-valuenow=${pct}>
      ${bars.map((h) => html`<i style="--h:${Math.max(0.08, Math.min(1, (h - 4) / 32)).toFixed(3)}"></i>`)}
    </div>`;
  }

  private renderCall() {
    const a = this.callAgent;
    if (!a) return nothing;
    const stage: OrbVoiceStage | "idle" =
      this.callPhase === "failed" ? "error" : this.callPhase === "starting" || this.callPhase === "connecting" ? "starting" : this.callStage;
    const warn = this.micWarn;
    const statusText =
      stage === "idle" ? callStatusText(this.callPhase, this.callAgentState, this.callError) : voiceStageText(stage, a.name, stage === "error" ? this.callError ?? this.callIssue : null);
    return html`
      <div class="call">
        ${this.renderVoiceOrb(a, "lg", stage)}
        <p class="call-status ${stage === "error" ? "bad" : ""}" role="status" aria-live="polite">${statusText}</p>
        ${this.renderSteps(stage)}
        ${this.renderMeter(stage)}
        ${warn ? html`<p class="mic-warn ${warn.blocking ? "blocking" : ""}" role="alert">${warn.text}</p>` : nothing}
        ${stage !== "error" && this.callIssue ? html`<p class="mic-warn">${this.callIssue}</p>` : nothing}
        <div class="lines" aria-live="polite">
          ${this.callLines.filter((l, i, all) => !(this.partial && l.who === "you" && i === all.length - 1)).map((l) => html`<p class="line ${l.who} ${l.final ? "" : "partial"}"><b>${l.who === "you" ? "You" : a.name}</b> ${l.text}${l.final ? "" : html`<span class="caret" aria-hidden="true"></span>`}</p>`)}
          ${stage === "hearing" && !this.partial ? html`<p class="line you partial"><b>You</b> <span class="dots" aria-label="hearing you"><i></i><i></i><i></i></span></p>` : nothing}
          ${this.callTranscribing > 0 ? html`<p class="line you partial"><b>You</b> transcribing your words<span class="caret" aria-hidden="true"></span></p>` : nothing}
        </div>
        ${this.renderLive()}
        ${this.micDevices.length > 1 || warn
          ? html`<label class="mic-pick"><span>${orbIcons.mic(13)} Mic</span>
              <select aria-label="Microphone" @change=${(e: Event) => void this.pickMic((e.target as HTMLSelectElement).value)}>
                <option value="" ?selected=${!this.micDeviceId}>System default</option>
                ${this.micDevices.map((d) => html`<option value=${d.deviceId} ?selected=${d.deviceId === this.micDeviceId}>${d.label}</option>`)}
              </select></label>`
          : nothing}
        ${stage === "error" || warn?.blocking
          ? html`<div class="row tight"><button class="primary" data-autofocus @click=${() => void this.retryCall()}>${orbIcons.mic(15)} Retry</button><button class="ghost" @click=${() => void this.endCall()}>Stop</button></div>`
          : nothing}
        <div class="call-actions">
          <button class="round ${this.callMuted ? "on" : ""}" aria-pressed=${this.callMuted} aria-label=${this.callMuted ? "Unmute" : "Mute"} @click=${() => void this.toggleMute()}>
            ${this.callMuted ? orbIcons.micOff(20) : orbIcons.mic(20)}
          </button>
          ${this.screenShareAllowed
            ? html`<button class="round ${this.screenShared ? "on" : ""}" aria-pressed=${this.screenShared} @click=${() => void this.setScreenShare(!this.screenShared)}
                title=${this.screenShared ? "Stop sharing your screen" : "Let the agent see your screen during this call"} aria-label="Share screen">${orbIcons.screen(20)}</button>`
            : nothing}
          <button class="round end" aria-label="End call" @click=${() => void this.endCall()}>${orbIcons.phoneEnd(22)}</button>
        </div>
        ${this.screenShared ? html`<p class="share-note">${orbIcons.screen(14)} ${a.name} can see your screen — Stop any time.</p>` : nothing}
      </div>
    `;
  }

  private renderCapture() {
    const meta = QUICK_ACTIONS[this.capKind];
    const p = this.capPhase;
    return html`
      <div class="capture">
        ${p === "listening"
          ? html`<div class="mic-orb" style="--lv:${this.level.toFixed(3)}"><span class="halo"></span><span class="avatar lg action">${orbIcons.mic(30)}</span></div>
              <p class="prompt">${meta.prompt}</p>
              <div class="row">
                <button class="ghost" @click=${() => { this.stopRecording(true); this.capPhase = "typing"; }}>${orbIcons.keyboard(16)} Type instead</button>
                <button class="primary" @click=${() => this.stopRecording(false)}>${orbIcons.check(16)} Done</button>
              </div>`
          : nothing}
        ${p === "transcribing" || p === "structuring" || p === "saving"
          ? html`<div class="spinner" aria-hidden="true"></div><p class="prompt">${p === "transcribing" ? "Transcribing…" : p === "structuring" ? "Organising…" : "Saving…"}</p>`
          : nothing}
        ${p === "typing"
          ? html`<textarea data-autofocus rows="4" placeholder=${meta.prompt} .value=${this.capText} @input=${(e: Event) => (this.capText = (e.target as HTMLTextAreaElement).value)}
                @keydown=${(e: KeyboardEvent) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && void this.structure()}></textarea>
              <div class="row">
                <button class="ghost" @click=${() => void this.startCapture(this.capKind)}>${orbIcons.mic(16)} Speak</button>
                <button class="primary" ?disabled=${!this.capText.trim()} @click=${() => void this.structure()}>Continue</button>
              </div>`
          : nothing}
        ${p === "confirm" && this.capDraft
          ? html`<div class="card">
                <span class="kind">${orbIcons[this.capKind](16)} ${this.capKind}</span>
                <input class="title-in" data-autofocus .value=${String(this.capDraft.title ?? "")} @input=${(e: Event) => (this.capDraft = { ...this.capDraft, title: (e.target as HTMLInputElement).value })} aria-label="Title" />
                ${this.capDraft.body ? html`<p class="body-text">${String(this.capDraft.body)}</p>` : nothing}
                <div class="chips">
                  ${this.capDraft.projectName ? html`<span class="chip">Project · ${String(this.capDraft.projectName)}</span>` : nothing}
                  ${this.capDraft.clientName ? html`<span class="chip">Client · ${String(this.capDraft.clientName)}</span>` : nothing}
                  ${this.capDraft.dueDate ? html`<span class="chip">Due · ${String(this.capDraft.dueDate)}${this.capDraft.dueTime ? ` ${String(this.capDraft.dueTime)}` : ""}</span>` : nothing}
                </div>
              </div>
              <div class="row">
                <button class="ghost" @click=${() => (this.view = "home")}>Discard</button>
                <button class="primary" @click=${() => void this.saveCapture()}>${orbIcons.check(16)} Save</button>
              </div>`
          : nothing}
        ${p === "saved" ? html`<div class="done">${orbIcons.check(34)}</div><p class="prompt">${meta.saved}</p>` : nothing}
        ${this.capError ? html`<p class="error" role="alert">${this.capError}</p>` : nothing}
      </div>
    `;
  }

  /** Orb look: the SAME blur / clarity / dim the app uses, plus the orb panel photo. */
  private renderLook() {
    const a = this.appearance;
    const photo = a.orbPhoto === "none" ? "none" : "inherit";
    const slider = (key: "backgroundBlur" | "glassClarity" | "backgroundDim", label: string, max: number, unit: string) =>
      html`<label class="slider">
        <span class="sl-head"><span>${label}</span><output>${Math.round(a[key])}${unit}</output></span>
        <input type="range" min="0" max=${max} step="1" .value=${String(Math.round(a[key]))} aria-label=${label}
          style="--p:${(a[key] / max) * 100}%"
          @input=${(e: Event) => this.setAppearance({ [key]: Number((e.target as HTMLInputElement).value) })} />
      </label>`;
    return html`<div class="look">
      <div class="seg" role="radiogroup" aria-label="Orb backdrop photo">
        <button role="radio" aria-checked=${photo === "inherit"} class=${photo === "inherit" ? "sel" : ""} @click=${() => this.setAppearance({ orbPhoto: "inherit" })}>${orbIcons.photo(15)} App photo</button>
        <button role="radio" aria-checked=${photo === "none"} class=${photo === "none" ? "sel" : ""} @click=${() => this.setAppearance({ orbPhoto: "none" })}>Clear glass</button>
      </div>
      ${photo === "inherit" && !a.backgroundPhoto
        ? html`<p class="look-note">No background photo yet. Pick one in InfiniBot under Settings → Appearance and it shows here too.</p>`
        : nothing}
      ${slider("backgroundBlur", "Backdrop blur", 40, " px")}
      ${slider("glassClarity", "Glass clarity", 100, "%")}
      ${slider("backgroundDim", "Dim", 80, "%")}
      <p class="look-note">${this.appearanceSynced ? "Shared with InfiniBot Appearance on every device. The glass never gets so clear that text stops being readable." : "Saved on this device. Update InfiniBot to sync it with Appearance."}</p>
      <div class="row tight"><button class="ghost" @click=${() => this.resetAppearance()}>Reset to default</button></div>
    </div>`;
  }

  private renderLasso() {
    if (this.lassoSent) {
      const a = this.lassoSent;
      return html`<div class="capture">
        <div class="done">${orbIcons.check(34)}</div>
        <p class="prompt">Sent to ${a.name}</p>
        <div class="row">
          <button class="ghost" @click=${() => this.openChat(a)}>${orbIcons.external(16)} Open chat</button>
          <button class="primary" @click=${() => { this.lassoSent = null; this.host.post("glow-off"); this.view = "home"; }}>Done</button>
        </div>
      </div>`;
    }
    if (!this.clip) {
      return html`<div class="capture">
        <p class="prompt">${this.clipError ? this.clipError : "Draw a loop around anything on screen."}</p>
        <div class="row"><button class="primary" @click=${() => this.host.post("lasso")}>${orbIcons.lasso(16)} Start lasso</button></div>
      </div>`;
    }
    const c = this.clip;
    const target = this.lassoAgent();
    // The chosen voice agent first, so it is always in view; then the pinned order.
    const pickable = [...(target ? [target] : []), ...this.agents.filter((x) => x.id !== target?.id)];
    return html`
      <div class="lasso">
        <div class="shots">
          <figure class="clip"><img src=${c.dataUrl} alt="Your screen selection" /><figcaption>Selection</figcaption></figure>
          ${c.full?.dataUrl
            ? html`<figure class="clip full"><img src=${c.full.dataUrl} alt="Your whole screen with the selection outlined" /><figcaption>Full screen · marked</figcaption></figure>`
            : nothing}
        </div>
        ${c.privateHidden ? html`<p class="privacy">${c.privateHidden} private window(s) blacked out before sending.</p>` : nothing}
        <div class="targets" role="radiogroup" aria-label="Voice agent">
          ${pickable.map(
            (a) => html`<button role="radio" aria-checked=${target?.id === a.id} class="target ${target?.id === a.id ? "sel" : ""}" @click=${() => this.setVoiceAgent(a.id)} title=${`${a.name} — make the default voice agent`}>
              ${this.avatar(a, "sm")}<span class="label">${a.name}</span>
            </button>`,
          )}
        </div>
        <textarea data-autofocus data-ib-composer="orb-lasso" rows="2" placeholder=${`Type to ${target?.name ?? "the agent"}, or tap Talk…`} .value=${this.lassoPrompt}
          @input=${(e: Event) => (this.lassoPrompt = (e.target as HTMLTextAreaElement).value)}
          @keydown=${(e: KeyboardEvent) => e.key === "Enter" && !e.shiftKey && (e.preventDefault(), void this.sendClip())}></textarea>
        ${this.clipError ? html`<p class="error" role="alert">${this.clipError}</p>` : nothing}
        <div class="row">
          <button class="ghost" @click=${() => this.discardClip()}>Discard</button>
          <button class="ghost" ?disabled=${this.lassoSending || !this.lassoPrompt.trim()} @click=${() => void this.sendClip()}>${orbIcons.send(15)} Send</button>
          <button class="primary" ?disabled=${this.lassoSending || !target} @click=${() => void this.talkAboutClip()}>${orbIcons.mic(15)} ${this.lassoSending ? "Starting…" : "Talk"}</button>
        </div>
        <label class="toggle">
          <input type="checkbox" .checked=${this.autoListen} @change=${(e: Event) => this.setAutoListen((e.target as HTMLInputElement).checked)} />
          <span class="sw" aria-hidden="true"></span>
          <span>Auto listen after lasso</span>
        </label>
      </div>
    `;
  }


  static styles = css`
    :host {
      /* Theme bridge: the user's appearance tokens (orb-theme.ts) → HUD names. */
      --hud-a: var(--g-primary, #fbbf24);
      --hud-b: var(--g-accent, #f59e0b);
      /* Black/gold glass: the theme's primary leads; the accent token only
         tints the tail of the gradient (--g-gradient-accent recipe, weighted). */
      --hud-grad: linear-gradient(135deg, color-mix(in srgb, var(--hud-a) 55%, var(--hud-ivory)), var(--hud-a) 48%, color-mix(in srgb, var(--hud-a) 72%, var(--hud-b)));
      --hud-ink: var(--g-bg, #060406);
      --hud-ivory: #fff;
      /* Secondary / tertiary text: high-contrast white (AA on every glass tier). */
      --hud-dim: rgba(255, 255, 255, 0.78);
      --hud-faint: rgba(255, 255, 255, 0.6);
      --hud-a-12: color-mix(in srgb, var(--hud-a) 12%, transparent);
      --hud-a-25: color-mix(in srgb, var(--hud-a) 25%, transparent);
      --hud-a-45: color-mix(in srgb, var(--hud-a) 45%, transparent);
      --hud-a-70: color-mix(in srgb, var(--hud-a) 70%, transparent);
      /* accent folded into gold so it tints, never leads */
      --hud-b-soft: color-mix(in srgb, var(--hud-b) 28%, var(--hud-a));
      --hud-b-40: color-mix(in srgb, color-mix(in srgb, var(--hud-b) 45%, var(--hud-a)) 30%, transparent);
      --hud-glass: var(--og-fill);
      /* ── Clear glass material (visionOS-style), see orb-appearance.ts ──
         The orb floats over the real desktop in a transparent window: CSS
         backdrop-filter only sees the page's own layers there, so legibility
         comes from the graphite tint, whose opacity has a WCAG floor computed
         against a white wallpaper (--og-fill-a / --og-thin-a, set from the
         shared appearance pref). Blur is real over the orb's own layers and
         the optional panel photo, which is blurred once. */
      --og-fill: rgb(22 22 26 / var(--og-fill-a, 0.62));
      --og-thin: rgb(22 22 26 / var(--og-thin-a, 0.6));
      --og-raise: rgba(255, 255, 255, 0.1);
      --og-raise-hi: rgba(255, 255, 255, 0.2);
      --og-spec: linear-gradient(155deg, rgba(255, 255, 255, 0.62), rgba(255, 255, 255, 0.16) 26%, rgba(255, 255, 255, 0.04) 56%, rgba(255, 255, 255, 0.2) 100%);
      --og-inner: inset 0 1px 0 rgba(255, 255, 255, 0.24), inset 0 0 0 1px rgba(255, 255, 255, 0.06);
      --og-inner-soft: inset 0 1px 0 rgba(255, 255, 255, 0.18), inset 0 0 0 1px rgba(255, 255, 255, 0.07);
      /* depth shadow kept inside the window's 10 px margin (no clipped box) */
      --og-shadow: 0 4px 10px rgba(0, 0, 0, 0.26);
      --og-blur-f: blur(var(--og-blur, 12px)) saturate(170%);
      --hud-font: var(--g-font-family, "SF Pro Text", Inter, -apple-system, "Segoe UI Variable", "Segoe UI", system-ui, sans-serif);
      --hud-mono: "JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace;
      --ease: ${unsafeCSS(EASE)};
      display: block;
      position: fixed;
      inset: 0;
      padding: 10px;
      box-sizing: border-box;
      font-family: var(--hud-font);
      color: var(--hud-ivory);
      -webkit-font-smoothing: antialiased;
    }
    /* The desktop shells size the window to the orb (440×560). Opened in a
       bigger browser tab, keep that real size, centred, instead of stretching. */
    @media (min-width: 600px) and (min-height: 640px) {
      :host {
        inset: auto;
        left: 50%;
        top: 50%;
        width: 440px;
        height: 560px;
        transform: translate(-50%, -50%);
      }
    }
    * { box-sizing: border-box; }
    button { font: inherit; }
    /* Reduced transparency: solid surfaces everywhere. */
    @media (prefers-reduced-transparency: reduce) {
      :host { --og-fill: rgb(18 18 21 / 0.97); --og-thin: rgb(18 18 21 / 0.97); --og-blur-f: none; }
      .m-photo { display: none; }
    }
    /* The specular edge: a 1 px bright-top-left hairline (masked ring). */
    .modal::after, .peek::after, .dock-strip::after, .quick::after, .tag::after, .toast::after {
      content: ""; position: absolute; inset: 0; border-radius: inherit; padding: 1px; pointer-events: none; z-index: 3;
      background: var(--og-spec);
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude;
    }

    /* ── the HUD: no card, no frame — just floating parts ─────────────── */
    .hud { position: relative; height: 100%; display: flex; flex-direction: column; justify-content: center; padding-top: 34px; animation: hud-in 320ms var(--ease) both; }
    @keyframes hud-in { from { opacity: 0; scale: 0.94; } }
    .strip { position: absolute; top: 0; left: 0; right: 0; z-index: 6; display: flex; align-items: center; gap: 8px; padding: 4px 4px 0 6px; height: 34px; cursor: grab; user-select: none; touch-action: none; }
    .strip:active { cursor: grabbing; }
    .tag { position: relative; display: inline-flex; align-items: center; gap: 7px; height: 28px; padding: 0 12px 0 10px; border-radius: 999px; font: 600 11.5px/1 var(--hud-font); letter-spacing: 0.01em; color: var(--hud-dim); background: var(--og-thin); -webkit-backdrop-filter: var(--og-blur-f); backdrop-filter: var(--og-blur-f); box-shadow: var(--og-inner-soft); }
    .tag b { font-weight: 700; letter-spacing: 0.02em; background: var(--hud-grad); -webkit-background-clip: text; background-clip: text; color: transparent; }
    .tag i { font-style: normal; color: var(--hud-faint); }
    .spacer { flex: 1; }
    .conn { width: 7px; height: 7px; border-radius: 50%; background: var(--hud-faint); }
    .conn.on { background: var(--hud-a); box-shadow: 0 0 10px var(--hud-a); animation: blink 2.6s ease-in-out infinite; }
    @keyframes blink { 50% { opacity: 0.45; } }
    .chip { display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 11px; border-radius: 999px; font: 600 11px/1 var(--hud-font); letter-spacing: 0.01em; color: var(--hud-dim); background: var(--og-thin); -webkit-backdrop-filter: var(--og-blur-f); backdrop-filter: var(--og-blur-f); box-shadow: var(--og-inner-soft); }
    .chip.live { color: var(--hud-ink); background: var(--hud-grad); }
    .mini {
      all: unset; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; cursor: pointer; flex: none;
      color: var(--hud-ivory); background: var(--og-thin); -webkit-backdrop-filter: var(--og-blur-f); backdrop-filter: var(--og-blur-f); box-shadow: var(--og-inner-soft);
      transition: color 180ms var(--ease), background 180ms var(--ease), box-shadow 180ms var(--ease);
    }
    .mini:hover, .mini:focus-visible { background: color-mix(in srgb, var(--og-thin), #fff 16%); box-shadow: var(--og-inner); }
    .modal .mini { background: var(--og-raise); -webkit-backdrop-filter: none; backdrop-filter: none; }
    .modal .mini:hover, .modal .mini:focus-visible { background: var(--og-raise-hi); }

    /* field: core + rotating HUD rings + the pinned-agent orbit */
    .field { --R: min(150px, calc(50cqmin - 46px)); position: relative; flex: 1 1 auto; min-height: 0; max-height: 470px; container-type: size; transition: opacity 260ms var(--ease), filter 260ms var(--ease), scale 260ms var(--ease); }
    .has-modal .field, .has-modal .dock, .has-modal .keys { opacity: 0.28; filter: blur(3px); scale: 0.97; pointer-events: none; }
    .ring { position: absolute; left: 50%; top: 50%; border-radius: 50%; translate: -50% -50%; pointer-events: none; }
    .r-orbit {
      width: calc(var(--R) * 2); height: calc(var(--R) * 2);
      background: conic-gradient(from 0deg, transparent 0 8%, var(--hud-a-70) 22%, transparent 38%, transparent 52%, var(--hud-b-40) 70%, transparent 86%);
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 1.4px), #000 calc(100% - 1px));
      mask: radial-gradient(farthest-side, transparent calc(100% - 1.4px), #000 calc(100% - 1px));
      animation: spin 26s linear infinite;
    }
    .r-ticks {
      width: calc(var(--R) * 2 + 76px); height: calc(var(--R) * 2 + 76px); opacity: 0.5;
      background: repeating-conic-gradient(var(--hud-a) 0 0.5deg, transparent 0.5deg 6deg);
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 5px), #000 calc(100% - 4px));
      mask: radial-gradient(farthest-side, transparent calc(100% - 5px), #000 calc(100% - 4px));
      animation: spin 90s linear infinite reverse;
    }
    .r-inner {
      width: 150px; height: 150px; opacity: 0.5;
      background: conic-gradient(from 90deg, var(--hud-a-45), transparent 30%, var(--hud-a-45) 50%, transparent 80%);
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 1px), #000 calc(100% - 0.5px));
      mask: radial-gradient(farthest-side, transparent calc(100% - 1px), #000 calc(100% - 0.5px));
      animation: spin 14s linear infinite;
    }
    @keyframes spin { to { rotate: 360deg; } }
    .core { position: absolute; left: 50%; top: 50%; width: 96px; height: 96px; translate: -50% -50%; border-radius: 50%; display: grid; place-items: center; cursor: grab; touch-action: none; outline: none; z-index: 2; }
    .core:active { cursor: grabbing; }
    .core-halo { position: absolute; inset: -22px; border-radius: 50%; background: radial-gradient(circle, var(--hud-a-12), transparent 68%); animation: breathe 4.2s ease-in-out infinite; }
    .core-ring {
      position: absolute; inset: 0; border-radius: 50%;
      background: conic-gradient(from 0deg, var(--hud-a), var(--hud-ivory) 18%, var(--hud-b-soft) 42%, transparent 62%, var(--hud-a));
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2.4px), #000 calc(100% - 2px));
      mask: radial-gradient(farthest-side, transparent calc(100% - 2.4px), #000 calc(100% - 2px));
      animation: spin 6s linear infinite;
    }
    .core-glass {
      position: absolute; inset: 7px; border-radius: 50%; display: grid; place-items: center;
      background:
        radial-gradient(80% 55% at 36% 18%, rgba(255, 255, 255, 0.34), rgba(255, 255, 255, 0) 62%),
        radial-gradient(circle at 50% 120%, color-mix(in srgb, var(--hud-a) 22%, transparent), transparent 60%),
        rgb(22 22 26 / max(var(--og-fill-a, 0.62), 0.7));
      -webkit-backdrop-filter: var(--og-blur-f); backdrop-filter: var(--og-blur-f);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5), inset 0 0 0 1px rgba(255, 255, 255, 0.1), inset 0 -10px 22px rgba(0, 0, 0, 0.35), var(--og-shadow);
      transition: scale 220ms var(--ease), box-shadow 220ms var(--ease);
    }
    .core:hover .core-glass, .core:focus-visible .core-glass { scale: 1.05; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.6), inset 0 0 0 1px rgba(255, 255, 255, 0.16), 0 0 28px var(--hud-a-25); }
    @keyframes breathe { 50% { opacity: 0.55; scale: 0.92; } }

    .agents { position: absolute; inset: 0; }
    .circle { all: unset; position: relative; display: grid; justify-items: center; cursor: pointer; }
    .agents .circle { position: absolute; left: 50%; top: 50%; width: 52px; height: 52px; transform: translate(-50%, -50%) rotate(var(--a)) translate(var(--R)) rotate(calc(-1 * var(--a))); z-index: 1; }
    .agents .avatar { animation: pop 300ms var(--ease) both, float 6s ease-in-out infinite; animation-delay: calc(var(--i) * 40ms), calc(var(--i) * -0.75s); }
    @keyframes pop { from { opacity: 0; scale: 0.6; } }
    @keyframes float { 50% { translate: 0 -3px; } }
    .label {
      position: absolute; top: calc(100% + 5px); left: 50%; translate: -50% 0; padding: 3px 8px; border-radius: 999px;
      font-size: 10.5px; font-weight: 600; letter-spacing: 0.01em; line-height: 1.2; color: var(--hud-ivory); text-align: center; max-width: 96px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none;
      background: var(--og-thin); box-shadow: var(--og-inner-soft); transition: background 180ms var(--ease);
    }
    .circle:hover .label, .circle:focus-visible .label { background: color-mix(in srgb, var(--og-thin), #fff 14%); }
    .avatar {
      position: relative; display: grid; place-items: center; border-radius: 50%; overflow: hidden;
      background: radial-gradient(80% 60% at 36% 20%, rgba(255, 255, 255, 0.22), transparent 64%), rgb(22 22 26 / max(var(--og-fill-a, 0.62), 0.72));
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.3), var(--og-shadow);
      transition: scale 220ms var(--ease), box-shadow 220ms var(--ease);
    }
    .avatar::after {
      content: ""; position: absolute; inset: 0; border-radius: 50%; padding: 1.5px; background: var(--hud-grad);
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude; opacity: 0.85;
    }
    .circle:hover .avatar, .circle:focus-visible .avatar { scale: 1.1; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.4), var(--og-shadow), 0 0 18px var(--hud-a-25); }
    .avatar.lg { width: 52px; height: 52px; }
    .avatar.sm { width: 40px; height: 40px; }
    .avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .avatar .initials { font: 700 15px/1 var(--hud-font); letter-spacing: 0.05em; background: var(--hud-grad); -webkit-background-clip: text; background-clip: text; color: transparent; }
    .avatar.sm .initials { font-size: 12px; }
    .avatar img + .initials { visibility: hidden; }
    .avatar.action { color: var(--hud-a); }
    .empty { position: absolute; left: 50%; bottom: 8%; translate: -50% 0; max-width: 80%; margin: 0; padding: 8px 14px; border-radius: 16px; text-align: center; font-size: 12.5px; color: var(--hud-ivory); background: var(--og-thin); box-shadow: var(--og-inner-soft); }

    /* dock: the small quick-voice orbs + lasso */
    .dock {
      position: relative; align-self: center; display: flex; gap: 2px; margin: 4px 0 10px; padding: 5px; border-radius: 999px;
      background: var(--og-thin); -webkit-backdrop-filter: var(--og-blur-f); backdrop-filter: var(--og-blur-f); box-shadow: var(--og-inner-soft), var(--og-shadow);
      animation: pop 300ms var(--ease) both;
    }
    .dock .circle { width: 40px; height: 40px; }
    .dock .avatar.sm { width: 40px; height: 40px; color: var(--hud-ivory); background: transparent; box-shadow: none; transition: background 180ms var(--ease), scale 180ms var(--ease); }
    .dock .avatar::after { opacity: 0; }
    .dock .circle:hover .avatar, .dock .circle:focus-visible .avatar { scale: 1; background: var(--og-raise-hi); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28); }
    .dock .hand-orb.on .avatar, .lasso-orb .avatar { color: var(--hud-ink); background: var(--hud-grad); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45); }
    .dock .circle:hover.lasso-orb .avatar, .dock .circle:focus-visible.lasso-orb .avatar { background: var(--hud-grad); scale: 1.06; }
    .dock .label { top: auto; bottom: calc(100% + 9px); opacity: 0; translate: -50% 4px; background: var(--og-fill); transition: opacity 160ms var(--ease), translate 160ms var(--ease); }
    .dock .circle:hover .label, .dock .circle:focus-visible .label { opacity: 1; translate: -50% 0; background: var(--og-fill); }
    .keys { align-self: center; display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 12px; padding: 4px 12px; border-radius: 999px; font: 500 10.5px/1.6 var(--hud-font); color: var(--hud-dim); background: var(--og-thin); box-shadow: var(--og-inner-soft); }
    kbd { font: 600 10px/1 var(--hud-font); padding: 3px 6px; border-radius: 6px; color: var(--hud-ivory); background: var(--og-raise); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14); }

    /* ── modals: grow out of the orb that opened them; glass, no frame ─── */
    /* click-away layer only: no dark box over the desktop */
    .scrim { position: absolute; inset: -10px; border-radius: 40px; background: transparent; }
    @keyframes fade { from { opacity: 0; } }
    .modal {
      position: absolute; inset: 40px 0 0; display: flex; flex-direction: column; border-radius: 30px; overflow: hidden; z-index: 5;
      /* frosted clear glass: neutral graphite tint + a soft top sheen, no gold wash */
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0) 38%), var(--og-fill);
      -webkit-backdrop-filter: var(--og-blur-f);
      backdrop-filter: var(--og-blur-f);
      box-shadow: var(--og-inner), var(--og-shadow);
    }
    /* Optional orb backdrop photo (Appearance): blurred ONCE here, the glass reads on top. */
    .m-photo {
      position: absolute; inset: calc(-1 * var(--og-blur, 12px)); z-index: 0; pointer-events: none;
      background-position: center; background-size: cover;
      filter: blur(var(--og-blur, 12px)) saturate(1.15);
    }
    .modal.has-photo { background: transparent; -webkit-backdrop-filter: none; backdrop-filter: none; }
    .modal.has-photo::before {
      /* photo → black dim → graphite AA tint (floor computed against the dimmed photo) → top sheen */
      content: ""; position: absolute; inset: 0; z-index: 1; pointer-events: none;
      background:
        linear-gradient(180deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0) 40%),
        linear-gradient(rgb(22 22 26 / var(--og-photo-fill-a, 0.4)) 0 0),
        linear-gradient(rgb(0 0 0 / var(--og-dim, 0.25)) 0 0);
    }
    .m-head { position: relative; z-index: 2; display: flex; align-items: center; gap: 10px; padding: 14px 14px 6px; }
    .m-title { flex: 1; min-width: 0; display: grid; gap: 3px; text-align: center; }
    .m-title small { font: 600 10.5px/1 var(--hud-font); letter-spacing: 0.08em; text-transform: uppercase; color: var(--hud-a); }
    .m-title b { font-size: 16px; font-weight: 650; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .body { position: relative; z-index: 2; flex: 1; display: flex; flex-direction: column; overflow: auto; padding: 6px 18px 18px; scrollbar-width: thin; }
    .body > * { flex: 1 0 auto; animation: rise 340ms var(--ease) 80ms both; }
    @keyframes rise { from { opacity: 0; translate: 0 8px; } }

    /* agent card */
    .agent-card { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; min-height: 100%; padding-bottom: 12px; }
    .hero-orb { position: relative; display: grid; place-items: center; width: 116px; height: 116px; }
    .hero-orb .avatar.lg { width: 92px; height: 92px; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), var(--og-shadow), 0 0 30px var(--hud-a-12); }
    .hero-orb .initials { font-size: 28px; }
    .spin { position: absolute; inset: 0; border-radius: 50%; background: conic-gradient(from 0deg, var(--hud-a), transparent 35%, var(--hud-b-soft) 60%, transparent 85%, var(--hud-a)); -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 1.6px), #000 calc(100% - 1.2px)); mask: radial-gradient(farthest-side, transparent calc(100% - 1.6px), #000 calc(100% - 1.2px)); animation: spin 5s linear infinite; }
    .hint { margin: 0; max-width: 320px; text-align: center; font-size: 13px; line-height: 1.45; color: var(--hud-dim); }
    .meta { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 12px; margin: 0; font: 500 9.5px/1.4 var(--hud-mono); letter-spacing: 0.08em; text-transform: uppercase; color: var(--hud-faint); }
    .acts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; width: 100%; margin-top: 8px; }
    .act { all: unset; display: grid; justify-items: center; gap: 7px; cursor: pointer; font-size: 12px; font-weight: 600; color: var(--hud-ivory); transition: color 180ms var(--ease); }
    .act-orb { display: grid; place-items: center; width: 56px; height: 56px; border-radius: 50%; color: var(--hud-ivory); background: var(--og-raise); box-shadow: var(--og-inner); transition: scale 200ms var(--ease), box-shadow 200ms var(--ease), background 200ms var(--ease); }
    .act-orb.hot { color: var(--hud-ink); background: var(--hud-grad); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5), var(--og-shadow); }
    .act:hover .act-orb:not(.hot), .act:focus-visible .act-orb:not(.hot) { background: var(--og-raise-hi); }
    .act:hover .act-orb, .act:focus-visible .act-orb { scale: 1.06; }
    .foot { display: flex; gap: 6px; align-items: center; justify-content: center; margin: 10px 0 0; text-align: center; font-size: 11.5px; color: var(--hud-dim); }

    /* chat */
    .chat { display: flex; flex-direction: column; gap: 10px; height: 100%; }
    .msgs { flex: 1; min-height: 120px; display: flex; flex-direction: column; justify-content: flex-end; gap: 8px; }
    .msg { margin: 0; max-width: 86%; padding: 9px 13px; border-radius: 18px; font-size: 13.5px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 6; -webkit-box-orient: vertical; overflow: hidden; }
    .msg.user { align-self: flex-end; color: var(--hud-ink); font-weight: 520; background: var(--hud-grad); border-bottom-right-radius: 6px; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45); }
    .msg.assistant { align-self: flex-start; color: var(--hud-ivory); background: var(--og-raise); border-bottom-left-radius: 6px; box-shadow: var(--og-inner-soft); }
    .typing { display: inline-flex; gap: 4px; }
    .typing i { width: 6px; height: 6px; border-radius: 50%; background: var(--hud-a); animation: blink 1s ease-in-out infinite; }
    .typing i:nth-child(2) { animation-delay: 0.15s; }
    .typing i:nth-child(3) { animation-delay: 0.3s; }
    .composer { display: flex; gap: 8px; align-items: flex-end; }
    .send { all: unset; display: grid; place-items: center; flex: none; width: 44px; height: 44px; border-radius: 50%; cursor: pointer; color: var(--hud-ink); background: var(--hud-grad); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.5); transition: scale 180ms var(--ease), opacity 180ms var(--ease); }
    .send[disabled] { opacity: 0.4; cursor: default; }
    .send:hover:not([disabled]) { scale: 1.06; }

    /* voice call / capture / lasso (inside the modal) */
    .call, .capture { display: flex; flex-direction: column; align-items: center; gap: 10px; padding-top: 6px; }
    .mic-orb { position: relative; display: grid; place-items: center; width: 150px; height: 150px; }
    .mic-orb .avatar.lg { width: 96px; height: 96px; }
    .halo { position: absolute; inset: 0; border-radius: 50%; background: radial-gradient(circle, var(--hud-a-45), transparent 66%); transform: scale(calc(0.78 + var(--lv, 0) * 0.5)); transition: transform 120ms linear; }
    /* ── voice orb: call view + docked strip ─────────────────────────────
       Every layer is a centred square in one grid cell; motion is transform +
       opacity only (WebKitGTK composites these on the GPU). --lv is the live
       0..1 mic / reply level, written onto the host each frame. */
    .vo { --s: 136px; position: relative; display: grid; place-items: center; width: var(--s); height: var(--s); flex: none; isolation: isolate; }
    .vo-sm { --s: 64px; }
    .vo > span { grid-area: 1 / 1; border-radius: 50%; pointer-events: none; }
    .vo-glow {
      width: 100%; height: 100%;
      background: radial-gradient(circle, color-mix(in srgb, var(--hud-a) 38%, transparent) 0%, color-mix(in srgb, var(--hud-a) 12%, transparent) 46%, transparent 70%);
      opacity: calc(0.32 + var(--lv, 0) * 0.68); transform: scale(calc(0.84 + var(--lv, 0) * 0.3));
      transition: opacity 160ms linear; will-change: transform, opacity;
    }
    .vo-ring {
      width: 70%; height: 70%; box-sizing: border-box;
      border: 1.5px solid color-mix(in srgb, var(--hud-a) 72%, transparent);
      opacity: calc(var(--o, 0.3) + var(--lv, 0) * 0.55); transform: scale(calc(1 + var(--lv, 0) * var(--k, 0.1)));
      will-change: transform, opacity;
    }
    .vo-r1 { --k: 0.1; --o: 0.5; }
    .vo-r2 { --k: 0.2; --o: 0.26; width: 80%; height: 80%; border-width: 1px; }
    .vo-r3 { --k: 0.32; --o: 0.14; width: 90%; height: 90%; border-width: 1px; border-color: color-mix(in srgb, var(--hud-a) 45%, transparent); }
    .vo-ripple { width: 68%; height: 68%; border: 1px solid color-mix(in srgb, var(--hud-a) 70%, var(--hud-ivory)); opacity: 0; will-change: transform, opacity; }
    .vo-arc {
      width: 78%; height: 78%; opacity: 0;
      background: conic-gradient(from 0deg, transparent 0 62%, color-mix(in srgb, var(--hud-a) 30%, transparent) 74%, var(--hud-a) 92%, var(--hud-ivory) 96%, transparent 97%);
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2.5px), #000 calc(100% - 2px));
      mask: radial-gradient(farthest-side, transparent calc(100% - 2.5px), #000 calc(100% - 2px));
      transition: opacity 240ms var(--ease); will-change: transform, opacity;
    }
    .vo-core {
      position: relative; display: grid; place-items: center; overflow: hidden;
      width: 62%; height: 62%; aspect-ratio: 1;
      background: radial-gradient(circle at 34% 26%, color-mix(in srgb, var(--hud-a) 20%, #19150f), #070605 72%);
      box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--hud-a) 78%, transparent), 0 0 0 4px color-mix(in srgb, var(--hud-a) 10%, transparent), inset 0 1px 0 color-mix(in srgb, var(--hud-ivory) 20%, transparent), inset 0 -12px 24px rgba(0, 0, 0, 0.6), 0 14px 36px rgba(0, 0, 0, 0.6);
      transform: scale(calc(1 + var(--lv, 0) * 0.035)); will-change: transform;
    }
    .vo-sm .vo-core { box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--hud-a) 78%, transparent), 0 6px 16px rgba(0, 0, 0, 0.55); }
    /* The mark keeps its own aspect ratio; agent photos fill the circle. */
    .vo-logo { display: block; width: 64%; height: 64%; object-fit: contain; object-position: 50% 50%; filter: drop-shadow(0 2px 8px rgba(0, 0, 0, 0.6)); user-select: none; }
    .vo-sm .vo-logo { width: 72%; height: 72%; }
    .vo-core > .avatar { width: 100%; height: 100%; box-shadow: none; animation: none; }
    .vo-core > .avatar::after { display: none; }
    .vo-lg .vo-core .initials { font-size: 28px; }
    .vo-badge {
      position: absolute; right: 13%; bottom: 13%; z-index: 2; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%;
      color: var(--hud-ink); background: var(--hud-grad); box-shadow: 0 0 0 2px var(--hud-ink), 0 0 14px var(--hud-a-45);
      animation: voPop 260ms var(--ease) both;
    }
    .vo-sm .vo-badge { width: 18px; height: 18px; right: 0; bottom: 0; }
    .vo-badge svg { width: 12px; height: 12px; }
    .vo-sm .vo-badge svg { width: 9px; height: 9px; }

    /* idle: a slow breath and a resting arc */
    .vo[data-state="idle"] .vo-r1 { animation: voBreath 4.6s ease-in-out infinite; }
    .vo[data-state="idle"] .vo-arc, .vo[data-state="starting"] .vo-arc { opacity: 0.4; animation: spin 9s linear infinite; }
    .vo[data-state="starting"] .vo-arc { opacity: 0.7; animation-duration: 1.8s; }
    /* listening: open, calm, rings follow the room */
    .vo[data-state="listening"] .vo-arc { opacity: 0.38; animation: spin 7s linear infinite; }
    .vo[data-state="listening"] .vo-r1 { --o: 0.62; }
    /* hearing: the caller's voice drives every ring */
    .vo[data-state="hearing"] .vo-r1 { --o: 0.85; --k: 0.14; border-color: color-mix(in srgb, var(--hud-a) 60%, var(--hud-ivory)); }
    .vo[data-state="hearing"] .vo-r2 { --o: 0.42; --k: 0.26; }
    .vo[data-state="hearing"] .vo-r3 { --o: 0.24; --k: 0.4; }
    /* thinking: a bright arc sweeps, the rest holds still */
    .vo[data-state="thinking"] .vo-arc { opacity: 1; animation: spin 1.15s cubic-bezier(0.45, 0.05, 0.4, 0.95) infinite; }
    .vo[data-state="thinking"] .vo-r2, .vo[data-state="thinking"] .vo-r3 { --o: 0.1; }
    .vo[data-state="thinking"] .vo-core { animation: voThink 2.2s ease-in-out infinite; }
    /* speaking: ripples leave the core, rings ride the reply level */
    .vo[data-state="speaking"] .vo-ripple { animation: voRipple 2.1s cubic-bezier(0.2, 0.6, 0.35, 1) infinite; }
    .vo[data-state="speaking"] .vo-ripple:nth-child(3) { animation-delay: 0.7s; }
    .vo[data-state="speaking"] .vo-ripple:nth-child(4) { animation-delay: 1.4s; }
    .vo[data-state="speaking"] .vo-r1 { --o: 0.75; --k: 0.16; }
    .vo[data-state="speaking"] .vo-glow { background: radial-gradient(circle, color-mix(in srgb, var(--hud-a) 34%, var(--hud-ivory) 12%) 0%, color-mix(in srgb, var(--hud-a) 12%, transparent) 48%, transparent 70%); }
    /* interrupted: the rings snap in once, the core shows a pause mark */
    .vo[data-state="interrupted"] .vo-ring { animation: voSnap 520ms var(--ease) both; }
    .vo[data-state="interrupted"] .vo-r2 { animation-delay: 40ms; }
    .vo[data-state="interrupted"] .vo-r3 { animation-delay: 80ms; }
    .vo[data-state="interrupted"] .vo-glow { opacity: 0.55; }
    /* error: no motion, a muted rim */
    .vo[data-state="error"] .vo-ring { --o: 0.12; border-color: color-mix(in srgb, #ff7a66 45%, transparent); }
    .vo[data-state="error"] .vo-core { box-shadow: 0 0 0 1.5px color-mix(in srgb, #ff7a66 55%, transparent), 0 14px 36px rgba(0, 0, 0, 0.6); }
    @keyframes voBreath { 50% { opacity: 0.28; transform: scale(0.97); } }
    @keyframes voThink { 50% { transform: scale(0.965); } }
    @keyframes voRipple { 0% { opacity: 0.6; transform: scale(0.98); } 100% { opacity: 0; transform: scale(1.5); } }
    @keyframes voSnap { 0% { transform: scale(1.18); opacity: 1; } 55% { transform: scale(0.9); } 100% { transform: scale(1); } }
    @keyframes voPop { from { opacity: 0; transform: scale(0.5); } }
    @media (prefers-reduced-motion: reduce) {
      .vo span { animation: none !important; transition: none !important; }
      .vo-glow, .vo-ring, .vo-core { transform: none !important; }
    }
    .call-status { font: 600 11px/1.3 var(--hud-mono); letter-spacing: 0.14em; text-transform: uppercase; color: var(--hud-a); margin: 0; }
    .lines { width: 100%; min-height: 64px; display: flex; flex-direction: column; gap: 6px; }
    .call-status.bad { color: color-mix(in srgb, var(--hud-a) 45%, #ffb4a6); text-transform: none; letter-spacing: 0.02em; font-size: 12px; text-align: center; }
    .steps { list-style: none; display: flex; gap: 4px; margin: 0; padding: 0; width: 100%; justify-content: center; }
    .steps li { display: grid; justify-items: center; gap: 4px; min-width: 44px; font: 600 9px/1 var(--hud-mono); letter-spacing: 0.1em; text-transform: uppercase; color: var(--hud-faint); transition: color 180ms var(--ease); }
    .steps li i { width: 8px; height: 8px; border-radius: 50%; background: color-mix(in srgb, var(--hud-ivory) 14%, transparent); transition: background 180ms var(--ease), box-shadow 180ms var(--ease); }
    .steps li.st-done { color: var(--hud-dim); }
    .steps li.st-done i { background: var(--hud-a-45); }
    .steps li.st-now { color: var(--hud-a); }
    .steps li.st-now i { background: var(--hud-a); box-shadow: 0 0 0 3px var(--hud-a-12), 0 0 12px var(--hud-a-45); }
    .steps.err li.st-now i, .steps.err li i { background: color-mix(in srgb, #ff7a66 50%, transparent); }
    .meter { display: flex; align-items: flex-end; gap: 3px; height: 30px; padding: 0 2px; }
    .meter i { width: 4px; height: 30px; border-radius: 3px; background: linear-gradient(to top, color-mix(in srgb, var(--hud-a) 70%, #5a3d0a), var(--hud-a) 60%, color-mix(in srgb, var(--hud-a) 40%, var(--hud-ivory))); opacity: 0.8; transform-origin: 50% 100%; transform: scaleY(var(--h, 0.08)); transition: transform 60ms linear; will-change: transform; }
    .meter.hot i, .meter.agent i { opacity: 1; box-shadow: 0 0 10px -1px var(--hud-a-45); }
    .meter.agent i { background: linear-gradient(to top, color-mix(in srgb, var(--hud-a) 55%, #5a3d0a), color-mix(in srgb, var(--hud-a) 60%, var(--hud-ivory))); }
    .meter.off i { opacity: 0.22; transform: scaleY(0.08); }
    .mic-warn { margin: 0; width: 100%; box-sizing: border-box; padding: 8px 12px; border-radius: 12px; font-size: 12px; line-height: 1.4; color: var(--hud-ivory); background: color-mix(in srgb, var(--hud-a) 12%, transparent); box-shadow: inset 0 0 0 1px var(--hud-a-25); }
    .mic-warn.blocking { background: color-mix(in srgb, #ff6a50 14%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, #ff6a50 40%, transparent); }
    .line.partial { color: color-mix(in srgb, var(--hud-ivory) 70%, transparent); }
    .caret { display: inline-block; width: 6px; height: 12px; margin-left: 3px; vertical-align: -1px; background: var(--hud-a); animation: blink 1s steps(2) infinite; }
    .dots { display: inline-flex; gap: 3px; vertical-align: middle; }
    .dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--hud-a); animation: blink 1s ease-in-out infinite; }
    .dots i:nth-child(2) { animation-delay: 160ms; }
    .dots i:nth-child(3) { animation-delay: 320ms; }
    .mic-pick { display: flex; align-items: center; gap: 8px; width: 100%; font-size: 11.5px; color: var(--hud-dim); }
    .mic-pick span { display: inline-flex; align-items: center; gap: 4px; flex: none; }
    .mic-pick select { flex: 1; min-width: 0; border: 0; border-radius: 10px; padding: 6px 8px; font: 12px var(--hud-font); color: var(--hud-ivory); background: color-mix(in srgb, #000 40%, transparent); box-shadow: inset 0 0 0 1px var(--hud-a-25); }
    .mic-pick select:focus { outline: none; box-shadow: inset 0 0 0 1px var(--hud-a-70), 0 0 0 3px var(--hud-a-12); }
    @media (prefers-reduced-motion: reduce) { .caret, .dots i { animation: none; } .meter i { transition: none; } }
    .line { margin: 0; font-size: 12.5px; line-height: 1.4; color: var(--hud-dim); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .line b { color: var(--hud-a); font-weight: 650; margin-right: 4px; }
    .call-actions { display: flex; gap: 16px; margin-top: 4px; }
    .round { all: unset; display: grid; place-items: center; width: 52px; height: 52px; border-radius: 50%; cursor: pointer; color: var(--hud-ivory); background: var(--og-raise); box-shadow: var(--og-inner); transition: background 180ms var(--ease), scale 180ms var(--ease); }
    .round:hover, .round:focus-visible { background: var(--og-raise-hi); scale: 1.05; }
    .round.on { background: var(--hud-a); color: var(--hud-ink); }
    .round.end { background: var(--hud-grad); color: var(--hud-ink); box-shadow: 0 8px 24px var(--hud-a-25); }
    .share-note { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--hud-a); margin: 0; }
    .empty-line, .prompt { color: var(--hud-dim); font-size: 13.5px; line-height: 1.45; text-align: center; margin: 10px 0; }
    .row { display: flex; gap: 10px; justify-content: center; width: 100%; margin-top: 6px; }
    .row.tight { margin-top: 0; }
    .primary, .ghost { all: unset; display: inline-flex; align-items: center; gap: 7px; padding: 9px 16px; border-radius: 999px; font-weight: 650; font-size: 12.5px; cursor: pointer; transition: scale 180ms var(--ease), background 180ms var(--ease), opacity 180ms var(--ease); }
    .primary { background: var(--hud-grad); color: var(--hud-ink); }
    .primary[disabled] { opacity: 0.45; cursor: default; }
    .primary:hover:not([disabled]), .primary:focus-visible { scale: 1.03; }
    .primary { box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45); }
    .ghost { color: var(--hud-ivory); background: var(--og-raise); box-shadow: var(--og-inner-soft); }
    .ghost:hover, .ghost:focus-visible { background: var(--og-raise-hi); }
    textarea, .title-in {
      width: 100%; resize: none; border: 0; border-radius: 20px; outline: none;
      background: rgba(255, 255, 255, 0.08); color: var(--hud-ivory);
      font: 13.5px/1.45 var(--hud-font); padding: 11px 15px;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12), inset 0 0 0 1px rgba(255, 255, 255, 0.1);
      transition: box-shadow 180ms var(--ease);
    }
    textarea::placeholder { color: rgba(255, 255, 255, 0.6); }
    textarea:focus, .title-in:focus { box-shadow: inset 0 0 0 1px var(--hud-a-70), 0 0 0 3px var(--hud-a-12); }
    .card { width: 100%; border-radius: 20px; padding: 14px; background: var(--og-raise); box-shadow: var(--og-inner-soft); display: flex; flex-direction: column; gap: 8px; }
    .kind { display: inline-flex; gap: 6px; align-items: center; font: 600 10px/1 var(--hud-mono); letter-spacing: 0.16em; text-transform: uppercase; color: var(--hud-a); }
    .title-in { font-weight: 650; font-size: 15px; }
    .body-text { margin: 0; font-size: 12.5px; color: var(--hud-dim); max-height: 90px; overflow: auto; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chips .chip { font-size: 10px; color: var(--hud-ivory); background: var(--hud-a-12); }
    .spinner { width: 34px; height: 34px; border-radius: 50%; border: 2px solid var(--hud-a-12); border-top-color: var(--hud-a); animation: spin 900ms linear infinite; margin-top: 30px; }
    .done { display: grid; place-items: center; width: 74px; height: 74px; border-radius: 50%; color: var(--hud-ink); background: var(--hud-grad); margin-top: 24px; animation: pop 260ms var(--ease) both; }
    .error { color: color-mix(in srgb, var(--hud-a) 55%, #ffd9d0); font-size: 12.5px; text-align: center; margin: 4px 0 0; }
    .lasso { display: flex; flex-direction: column; gap: 12px; padding-top: 4px; }
    .clip { margin: 0; border-radius: 16px; overflow: hidden; max-height: 190px; display: grid; place-items: center; background: repeating-conic-gradient(color-mix(in srgb, var(--hud-ivory) 4%, transparent) 0 25%, transparent 0 50%) 0 0 / 16px 16px; box-shadow: 0 0 0 1px var(--hud-a-25), 0 0 30px var(--hud-a-12); }
    .clip img { max-width: 100%; max-height: 190px; object-fit: contain; display: block; }
    .privacy { margin: 0; font-size: 11.5px; color: var(--hud-a); }
    .targets { display: flex; gap: 12px; overflow-x: auto; padding: 4px 2px 20px; scrollbar-width: none; }
    .target { all: unset; position: relative; display: grid; justify-items: center; cursor: pointer; opacity: 0.6; transition: opacity 180ms var(--ease); }
    .target .label { max-width: 64px; font-size: 10px; }
    .target.sel, .target:hover, .target:focus-visible { opacity: 1; }
    .target.sel .avatar { box-shadow: 0 0 0 2px var(--hud-a), 0 0 18px var(--hud-a-45); }
    /* profile photos fill the disc; status dot; Infini face */
    .avatar.photo { background: #111; }
    .avatar.infini { background: radial-gradient(circle at 35% 28%, color-mix(in srgb, var(--hud-a) 14%, #17140f), #070605 74%); overflow: visible; }
    .avatar.infini .face, .avatar.infini img { width: 100%; height: 100%; display: block; object-fit: contain; }
    .agents .dot { position: absolute; right: 1px; bottom: 1px; width: 11px; height: 11px; border-radius: 50%; z-index: 2; box-shadow: 0 0 0 2px var(--hud-ink); background: var(--hud-faint); pointer-events: none; }
    .dot.ready { background: #3fd17a; }
    .dot.working { background: var(--hud-a); box-shadow: 0 0 0 2px var(--hud-ink), 0 0 10px var(--hud-a); animation: blink 1.2s ease-in-out infinite; }
    .dot.offline { background: #6b6b6b; }
    .agents.dense .circle { width: 46px; height: 46px; }
    .agents.dense .avatar.lg { width: 46px; height: 46px; }
    .agents.dense .label { max-width: 70px; font-size: 9.5px; }
    .core-logo { width: 64%; height: 64%; object-fit: contain; filter: drop-shadow(0 2px 8px rgba(0, 0, 0, 0.6)); pointer-events: none; user-select: none; }
    .peek {
      position: absolute; z-index: 7; width: 236px; padding: 12px; border-radius: 22px; display: flex; flex-direction: column; gap: 10px;
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.07), rgba(255, 255, 255, 0) 40%), var(--og-fill);
      -webkit-backdrop-filter: var(--og-blur-f); backdrop-filter: var(--og-blur-f);
      box-shadow: var(--og-inner), var(--og-shadow);
      animation: pop 180ms var(--ease) both;
    }
    .peek-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .peek-name { display: grid; gap: 2px; min-width: 0; }
    .peek-name b { font-size: 13.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .peek-name small { font-size: 11px; color: var(--hud-dim); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .facts { margin: 0; display: grid; gap: 5px; width: 100%; max-width: 300px; }
    .facts div { display: flex; justify-content: space-between; gap: 10px; align-items: baseline; }
    .facts { padding: 10px 14px; border-radius: 18px; background: var(--og-raise); box-shadow: var(--og-inner-soft); }
    .peek .facts { padding: 0; background: none; box-shadow: none; }
    .facts dt { font: 500 12px/1.3 var(--hud-font); color: var(--hud-dim); }
    .facts dd { margin: 0; font-size: 12px; font-weight: 600; color: var(--hud-ivory); text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .facts dd.st { display: inline-flex; align-items: center; gap: 6px; }
    .facts dd.st i { width: 7px; height: 7px; border-radius: 50%; background: #3fd17a; }
    .facts dd.st.working i { background: var(--hud-a); box-shadow: 0 0 8px var(--hud-a); }
    .facts dd.st.offline i { background: #6b6b6b; }
    .peek-acts { display: flex; gap: 8px; }
    .peek-acts button { flex: 1; justify-content: center; }
    .primary.sm, .ghost.sm { padding: 7px 12px; font-size: 12px; }
    .ghost[disabled] { opacity: 0.4; cursor: default; }
    .shots { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .shots .clip:only-child { grid-column: 1 / -1; }
    .clip { position: relative; }
    .clip figcaption { position: absolute; left: 8px; bottom: 6px; font: 600 9px/1 var(--hud-mono); letter-spacing: 0.14em; text-transform: uppercase; color: var(--hud-ivory); text-shadow: 0 1px 4px #000; }
    .shots .clip, .shots .clip img { max-height: 120px; }
    .toggle { display: flex; align-items: center; gap: 10px; cursor: pointer; font-size: 12.5px; color: var(--hud-dim); justify-content: center; }
    .toggle input { position: absolute; opacity: 0; pointer-events: none; }
    .toggle .sw { width: 34px; height: 20px; border-radius: 999px; background: rgba(255, 255, 255, 0.16); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12); position: relative; transition: background 180ms var(--ease); }
    .toggle .sw::after { content: ""; position: absolute; left: 3px; top: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--hud-ivory); transition: translate 180ms var(--ease); }
    .toggle input:checked + .sw { background: var(--hud-grad); }
    .toggle input:checked + .sw::after { translate: 14px 0; background: var(--hud-ink); }
    .toggle input:focus-visible + .sw { box-shadow: 0 0 0 3px var(--hud-a-45); }
    .toast {
      position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); display: flex; gap: 8px; align-items: center; z-index: 9;
      padding: 9px 16px; border-radius: 999px; background: var(--og-fill); -webkit-backdrop-filter: var(--og-blur-f); backdrop-filter: var(--og-blur-f); box-shadow: var(--og-inner), var(--og-shadow);
      color: var(--hud-ivory); font-size: 12.5px; animation: pop 220ms var(--ease) both; white-space: nowrap;
    }
    .toast svg { color: var(--hud-a); }
    /* ── Skydive live strip ─────────────────────────────────────────── */
    .live-strip { width: 100%; display: flex; flex-direction: column; gap: 6px; }
    .live-strip p { margin: 0; }
    .live-strip .ic { display: inline-grid; place-items: center; width: 14px; height: 14px; flex: none; color: var(--hud-a); }
    .live-strip .ic svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .live-words { display: block; font-size: 13.5px; line-height: 1.45; color: var(--hud-ivory); animation: liveIn 180ms var(--ease) both; }
    .live-words .ic { vertical-align: -2px; margin-right: 6px; }
    .live-words .st { color: var(--hud-ivory); }
    .live-words .tn { color: var(--hud-faint); transition: color 160ms linear; }
    .live-words.agent .st { color: var(--hud-dim); }
    .live-words .caret { display: inline-block; width: 2px; height: 1.05em; margin-left: 3px; vertical-align: -2px; border-radius: 1px; background: var(--hud-a); animation: caret 1s steps(2, start) infinite; }
    .live-act {
      display: flex; align-items: center; gap: 7px; padding: 6px 11px; border-radius: 999px; width: fit-content; max-width: 100%;
      font: 600 11.5px/1.2 var(--hud-font); color: var(--hud-ivory);
      background: var(--og-raise); box-shadow: var(--og-inner-soft); animation: liveIn 200ms var(--ease) both;
    }
    .live-act .act-t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .live-act .act-run { flex: none; width: 22px; height: 2px; border-radius: 2px; background: linear-gradient(90deg, transparent, var(--hud-a), transparent); background-size: 200% 100%; animation: run 1.1s linear infinite; }
    .live-chip.intr {
      display: flex; align-items: center; gap: 7px; width: fit-content; padding: 5px 11px; border-radius: 999px;
      font: 700 10.5px/1.2 var(--hud-mono); letter-spacing: 0.12em; text-transform: uppercase; color: var(--hud-ink);
      background: var(--hud-grad); box-shadow: 0 0 18px var(--hud-a-45); animation: intrIn 260ms var(--ease) both;
    }
    .live-chip.intr .ic { color: var(--hud-ink); }
    @keyframes liveIn { from { opacity: 0; transform: translateY(4px); } }
    @keyframes intrIn { 0% { opacity: 0; transform: scale(0.9); } 60% { transform: scale(1.04); } }
    @keyframes caret { to { opacity: 0; } }
    @keyframes run { from { background-position: 200% 0; } to { background-position: -200% 0; } }

    /* docked: the window shrinks to the strip and glides beside the action */
    .dock-strip {
      position: fixed; inset: 10px; display: flex; align-items: center; gap: 14px; padding: 12px 16px 12px 12px;
      border-radius: 28px; cursor: grab; user-select: none;
      /* A transparent desktop window cannot blur what is under it: the tint's
         WCAG floor (vs a white wallpaper) keeps it legible over any app.
         Shadow kept inside the 10 px window margin so it never clips into a box. */
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.08), rgba(255, 255, 255, 0) 45%), var(--og-fill);
      box-shadow: var(--og-inner), var(--og-shadow);
      animation: dockIn 260ms var(--ease) both;
    }
    .dock-strip.intr { box-shadow: inset 0 0 0 1.5px var(--hud-a), var(--og-shadow); }
    .dock-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 6px; }
    .dock-status { margin: 0; font: 600 11px/1.2 var(--hud-font); letter-spacing: 0.06em; text-transform: uppercase; color: var(--hud-a); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .dock-status b { color: var(--hud-ivory); font-weight: 700; }
    .live-strip.compact .live-words { font-size: 13px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
    .live-strip.compact .live-chip.intr { display: none; }
    @keyframes dockIn { from { opacity: 0; transform: scale(0.94); } }

    /* ── Orb look: pill segmented control + glass sliders ─────────────── */
    .look { display: flex; flex-direction: column; gap: 14px; padding-top: 4px; }
    .seg { display: flex; gap: 4px; padding: 4px; border-radius: 999px; background: rgba(255, 255, 255, 0.07); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.06); }
    .seg button { all: unset; flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 8px 10px; border-radius: 999px; cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--hud-dim); transition: background 180ms var(--ease), color 180ms var(--ease); }
    .seg button:hover, .seg button:focus-visible { color: var(--hud-ivory); }
    .seg button.sel { color: var(--hud-ivory); background: var(--og-raise-hi); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.3), 0 1px 3px rgba(0, 0, 0, 0.2); }
    .slider { display: grid; gap: 8px; padding: 12px 14px; border-radius: 18px; background: var(--og-raise); box-shadow: var(--og-inner-soft); }
    .sl-head { display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; color: var(--hud-ivory); }
    .sl-head output { font-variant-numeric: tabular-nums; color: var(--hud-dim); font-weight: 500; }
    .slider input { -webkit-appearance: none; appearance: none; width: 100%; height: 6px; margin: 4px 0; border-radius: 999px; outline: none; cursor: pointer;
      background: linear-gradient(90deg, var(--hud-a) 0 var(--p), rgba(255, 255, 255, 0.18) var(--p) 100%); }
    .slider input::-webkit-slider-thumb { -webkit-appearance: none; width: 22px; height: 22px; border-radius: 50%; background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35), inset 0 -1px 0 rgba(0, 0, 0, 0.08); }
    .slider input::-moz-range-thumb { width: 22px; height: 22px; border: 0; border-radius: 50%; background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35); }
    .slider input:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 4px var(--hud-a-45); }
    .look-note { margin: 0; font-size: 12px; line-height: 1.45; color: var(--hud-dim); text-align: center; }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after, :host { animation: none !important; transition: none !important; }
      .halo { transform: none !important; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "infinibot-orb": InfinibotOrb;
  }
}
