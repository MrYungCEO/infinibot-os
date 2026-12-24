/**
 * <hand-control-layer> — the always-available Hand toggle (a HUD orb button)
 * plus, while hand control is on: the cursor / ripple / hint SVG overlay, the
 * status HUD (camera indicator, mode, FPS, live preview + skeleton, legend,
 * Pause / Calibrate / Settings / Off) and the settings sheet.
 *
 * Colours come from the appearance system (--g-primary / --g-accent /
 * --g-gradient-accent, inherited into the shadow root), SVG only, honours
 * prefers-reduced-motion. Everything here is marked data-hand-overlay so the
 * input bridge never "clicks" the decorations by accident — but the panel's
 * buttons are real buttons, so a hand cursor CAN press Pause / Off / Settings.
 */
import { MEGA_NAV_PRESENCE_EVENT, megaNavHostsLaunchers } from "../components/mega-nav-presence.js";
/** The mega-nav's gear opens this layer's settings sheet. */
export const HAND_SETTINGS_EVENT = "infinibot:hand-settings";
import { LitElement, css, html, nothing, svg } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { handController, type Feedback, type HandController, type HandSnapshot } from "./controller.js";
import { HAND_EDGES } from "./hand-features.js";
import { handIcons, triggerIcon, TRIGGER_SHORT } from "./icons.js";
import { listCameras } from "./landmark-source.js";
import { ACTION_LABELS, DEFAULT_HAND_SETTINGS, TRIGGER_LABELS, type HandControlSettings } from "./settings.js";
import { CLICK_METHODS, GESTURE_TRIGGERS, HAND_ACTIONS, type ClickMethod, type GestureTrigger, type HandAction, type HandEvent, type MachineState } from "./types.js";
import { defaultVoiceSessionKey, getDefaultVoiceAgentId } from "../voice-default-agent.js";

type GatewayLike = { request<T = unknown>(method: string, params?: unknown): Promise<T> } | null | undefined;

export const CLICK_METHOD_INFO: Record<ClickMethod, { name: string; how: string; drag: boolean }> = {
  pinch: { name: "Pinch", how: "Touch thumb + index, release to click. Hold still, then move to drag.", drag: true },
  thumbTap: { name: "Thumb tap", how: "Keep pointing; press your thumb onto the side of your index finger. Release to click, hold to drag.", drag: true },
  airTap: { name: "Air tap", how: "Dip your index finger forward and back up, like tapping glass. Quick and light — no drag.", drag: false },
  dwell: { name: "Dwell", how: "Hold the cursor still on a target to click. Pinch still works too.", drag: true },
};

/** Test pad target sizes (px): big → tiny (the small-target precision check). */
const PAD_SIZES = [64, 44, 28, 16] as const;

interface PadStats {
  hits: number;
  misses: number;
  falseDrags: number;
  cancelled: number;
  bySize: Record<number, { hits: number; tries: number }>;
  times: number[];
}


const MODE_LABEL: Record<string, string> = {
  noHand: "Show your hand",
  lowConfidence: "Hold steady — low confidence",
  tracking: "Tracking",
  pressed: "Click — release to click",
  dragReady: "Drag locked — move to drag",
  dragging: "Dragging",
  scrolling: "Scrolling",
  zooming: "Zooming",
  paused: "Paused",
};

@customElement("hand-control-layer")
export class HandControlLayer extends LitElement {
  @property({ attribute: false }) client: GatewayLike = null;
  /** Where the toggle sits: "app" (control UI, bottom-right) or "inline" (rendered in flow, e.g. inside a dock). */
  @property({ reflect: true }) placement: "app" | "inline" = "app";

  @state() private snap: HandSnapshot | null = null;
  @state() private ripples: Array<Extract<Feedback, { kind: "ripple" }>> = [];
  @state() private blocked: Extract<Feedback, { kind: "blocked" }> | null = null;
  @state() private toast: string | null = null;
  @state() private settingsOpen = false;
  @state() private compact = false;
  @state() private cameras: Array<{ id: string; label: string }> = [];
  /**
   * Effective CSS zoom on this element (the shell zooms <body>, e.g. 0.7).
   * Hand/pointer coordinates are viewport (visual) px, so the cursor layer
   * undoes the zoom to draw exactly at the hit-test point.
   */
  @state() private zoom = 1;
  @state() private padOpen = false;
  @state() private pad: PadStats = HandControlLayer.blankPad();
  @state() private padTarget: { x: number; y: number; size: number; shownAt: number } = { x: 0.5, y: 0.5, size: 64, shownAt: 0 };
  @state() private padFlash: "hit" | "miss" | "drag" | null = null;
  @state() private profileName = "";
  /** The top-bar mega-nav lists Hand control: the floating orb hides while it is on screen. */
  @state() private launcherHosted = megaNavHostsLaunchers();
  private onPresence = () => {
    this.launcherHosted = megaNavHostsLaunchers();
  };
  private onSettingsRequest = () => {
    if (this.placement === "app") void this.openSettings();
  };

  static blankPad(): PadStats {
    return { hits: 0, misses: 0, falseDrags: 0, cancelled: 0, bySize: {}, times: [] };
  }

  private ctl: HandController | null = null;
  private unsub: Array<() => void> = [];
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private blockedTimer: ReturnType<typeof setTimeout> | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.dataset.handOverlay = "";
    this.ctl = handController();
    this.ctl.setHooks({
      openHud: async () => {
        try {
          if (!this.client) return false;
          await this.client.request("desktopOrb.open", { action: "show" });
          return true;
        } catch {
          return false;
        }
      },
      startVoice: async () => {
        try {
          const { startVoiceCall } = await import("../views/voice-robovoice/console-state.js");
          // Hand voice = a voice chat with the default voice agent (INFINI, agent "main", default brain),
          // bound to its main chat session so the transcript lands in that chat.
          const agentId = getDefaultVoiceAgentId();
          startVoiceCall({ source: "hand-control", agentId, sessionKey: defaultVoiceSessionKey(agentId) });
          return true;
        } catch {
          return false;
        }
      },
    });
    this.unsub.push(this.ctl.subscribe((s) => (this.snap = s)));
    this.unsub.push(this.ctl.onFeedback((f) => this.onFeedback(f)));
    this.unsub.push(this.ctl.onEvent((e) => this.onPadEvent(e)));
    window.addEventListener(MEGA_NAV_PRESENCE_EVENT, this.onPresence);
    window.addEventListener(HAND_SETTINGS_EVENT, this.onSettingsRequest);
    this.unsub.push(() => {
      window.removeEventListener(MEGA_NAV_PRESENCE_EVENT, this.onPresence);
      window.removeEventListener(HAND_SETTINGS_EVENT, this.onSettingsRequest);
    });
    this.launcherHosted = megaNavHostsLaunchers();
    // Deep link from the desktop orb (Hyprland shell opens /?handControl=1): open the sheet; the user turns it on.
    try {
      if (new URLSearchParams(location.search).get("handControl") === "1" && this.placement === "app") this.openSettings();
    } catch {
      /* no location */
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const u of this.unsub) u();
    this.unsub = [];
  }

  private measureZoom(): void {
    const probe = this.renderRoot.querySelector<HTMLElement>(".zprobe");
    if (!probe) return;
    const z = probe.getBoundingClientRect().width / 100;
    if (z > 0.2 && z < 5 && Math.abs(z - this.zoom) > 0.001) this.zoom = z;
  }

  protected updated(): void {
    this.measureZoom();
  }

  private onFeedback(f: Feedback): void {
    if (f.kind === "ripple") {
      this.ripples = [...this.ripples.slice(-6), f];
      setTimeout(() => (this.ripples = this.ripples.filter((r) => r.id !== f.id)), 700);
    } else if (f.kind === "blocked") {
      this.blocked = f;
      if (this.blockedTimer) clearTimeout(this.blockedTimer);
      this.blockedTimer = setTimeout(() => (this.blocked = null), 3200);
    } else {
      this.toast = f.text;
      if (this.toastTimer) clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => (this.toast = null), 2200);
    }
  }

  // ── test pad ───────────────────────────────────────────────────────────
  private openPad(): void {
    this.settingsOpen = false;
    this.padOpen = true;
    this.pad = HandControlLayer.blankPad();
    this.nextTarget();
  }

  private nextTarget(): void {
    const size = PAD_SIZES[Math.floor(Math.random() * PAD_SIZES.length)];
    this.padTarget = { x: 0.12 + Math.random() * 0.76, y: 0.14 + Math.random() * 0.72, size, shownAt: performance.now() };
  }

  private flash(kind: "hit" | "miss" | "drag"): void {
    this.padFlash = kind;
    setTimeout(() => {
      if (this.padFlash === kind) this.padFlash = null;
    }, 380);
  }

  private padHit(e: Event): void {
    e.stopPropagation();
    const size = this.padTarget.size;
    const b = { ...this.pad.bySize };
    b[size] = { hits: (b[size]?.hits ?? 0) + 1, tries: (b[size]?.tries ?? 0) + 1 };
    this.pad = { ...this.pad, hits: this.pad.hits + 1, bySize: b, times: [...this.pad.times.slice(-49), performance.now() - this.padTarget.shownAt] };
    this.flash("hit");
    this.nextTarget();
  }

  private padMiss(): void {
    const size = this.padTarget.size;
    const b = { ...this.pad.bySize };
    b[size] = { hits: b[size]?.hits ?? 0, tries: (b[size]?.tries ?? 0) + 1 };
    this.pad = { ...this.pad, misses: this.pad.misses + 1, bySize: b };
    this.flash("miss");
  }

  private onPadEvent(e: HandEvent): void {
    if (!this.padOpen) return;
    if (e.type === "dragStart") {
      this.pad = { ...this.pad, falseDrags: this.pad.falseDrags + 1 };
      this.flash("drag");
    } else if (e.type === "clickCancelled") {
      this.pad = { ...this.pad, cancelled: this.pad.cancelled + 1 };
    }
  }

  private async openSettings(): Promise<void> {
    this.settingsOpen = true;
    try {
      this.cameras = await listCameras();
    } catch {
      this.cameras = [];
    }
  }

  private set(patch: Partial<HandControlSettings>): void {
    this.ctl?.updateSettings(patch);
  }

  // ── render ─────────────────────────────────────────────────────────────
  render() {
    const s = this.snap;
    const on = !!s?.enabled;
    const starting = !!s?.starting;
    return html`
      <span class="zprobe" aria-hidden="true"></span>
      ${this.placement === "app" && this.launcherHosted ? nothing : this.renderToggle(on, starting)}
      ${on ? this.renderCursorLayer(s!) : nothing}
      ${on || starting || s?.error ? this.renderHud(s!) : nothing}
      ${s?.calibrating ? this.renderCalibration(s) : nothing}
      ${s?.clickCalibrating ? this.renderClickCalibration(s) : nothing}
      ${this.settingsOpen && s ? this.renderSettings(s.settings) : nothing}
      ${this.padOpen && s ? this.renderPad(s) : nothing}
      ${this.toast ? html`<div class="toast" role="status">${handIcons.hand(15)}<span>${this.toast}</span></div>` : nothing}
    `;
  }

  private renderToggle(on: boolean, starting: boolean) {
    return html`<div class="dock ${on ? "on" : ""}" data-hand-overlay>
      <button
        class="orb ${on ? "on" : ""} ${starting ? "starting" : ""}"
        aria-pressed=${on ? "true" : "false"}
        aria-label=${on ? "Turn hand control off (Esc)" : "Turn hand control on — control InfiniBot with your hand"}
        title=${on ? "Hand control on — click or press Esc to turn off" : "Hand control (Ctrl+Alt+H)"}
        @click=${() => this.ctl?.toggle()}
      >
        <span class="ring" aria-hidden="true"></span>
        ${handIcons.hand(20)}
        ${on ? html`<span class="cam-dot" aria-hidden="true"></span>` : nothing}
      </button>
      <button class="sat" aria-label="Hand control settings" title="Hand control settings" @click=${() => void this.openSettings()}>${handIcons.gear(14)}</button>
    </div>`;
  }

  private renderCursorLayer(s: HandSnapshot) {
    const st = s.state;
    const c = st?.cursor;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const mode = st?.mode ?? "noHand";
    const R = 15;
    const circ = 2 * Math.PI * (R + 6);
    const hold = st?.holdProgress ?? 0;
    const dwell = st?.dwellProgress ?? 0;
    return html`<svg class="cursor-layer" style="zoom:${1 / this.zoom}" data-hand-overlay viewBox="0 0 ${W} ${H}" width=${W} height=${H} aria-hidden="true">
      <defs>
        <linearGradient id="hc-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style="stop-color:var(--hc-a)"></stop>
          <stop offset="1" style="stop-color:var(--hc-b)"></stop>
        </linearGradient>
        <radialGradient id="hc-glow"><stop offset="0" style="stop-color:var(--hc-a);stop-opacity:.35"></stop><stop offset="1" style="stop-color:var(--hc-a);stop-opacity:0"></stop></radialGradient>
      </defs>
      ${s.target && (mode === "tracking" || mode === "pressed") && !s.paused
        ? svg`<rect class="target-hl ${mode === "pressed" ? "armed" : ""}" x=${s.target.x - 4} y=${s.target.y - 4} width=${s.target.w + 8} height=${s.target.h + 8} rx="9" fill="none" stroke="url(#hc-g)" stroke-width=${mode === "pressed" ? 3 : 1.6} stroke-dasharray=${mode === "pressed" ? "none" : "6 4"}></rect>`
        : nothing}
      ${this.ripples.map(
        (r) => svg`<g class="ripple ${r.variant}" transform="translate(${r.x} ${r.y})">
          <circle r="18" fill="none" stroke="url(#hc-g)" stroke-width="2.5"></circle>
          ${r.variant === "double" ? svg`<circle r="10" fill="none" stroke="url(#hc-g)" stroke-width="2" class="inner"></circle>` : nothing}
        </g>`,
      )}
      ${c && !s.clickCalibrating
        ? svg`<g class="cursor m-${mode}" transform="translate(${c.x} ${c.y})">
            <circle r="34" fill="url(#hc-glow)" class="glow"></circle>
            ${mode === "dragging" || mode === "dragReady"
              ? svg`<rect class="ring drag-box" x=${-R} y=${-R} width=${R * 2} height=${R * 2} rx="5" fill=${mode === "dragging" ? "rgba(255,170,40,.28)" : "rgba(255,170,40,.14)"} stroke="#ffb347" stroke-width="3.4" stroke-dasharray=${mode === "dragReady" ? "5 3" : "none"}></rect>
                 <circle r="4.5" fill="#ffb347"></circle>`
              : mode === "pressed"
                ? svg`<circle r=${R - 4} class="ring click-ring" fill="rgba(0,0,0,.4)" stroke="url(#hc-g)" stroke-width="4.5"></circle>
                   <circle r="6" fill="url(#hc-g)"></circle>`
                : svg`<circle r=${R} class="ring" fill="rgba(0,0,0,.18)" stroke="url(#hc-g)" stroke-width="2" stroke-dasharray=${mode === "lowConfidence" || mode === "noHand" ? "4 4" : "none"}></circle>
                   <circle r="3" fill="url(#hc-g)"></circle>`}
            ${hold > 0 ? svg`<circle r=${R + 6} class="arc" fill="none" stroke="url(#hc-g)" stroke-width="3" stroke-dasharray="${(hold * circ).toFixed(1)} ${circ.toFixed(1)}" transform="rotate(-90)"></circle>` : nothing}
            ${dwell > 0 ? svg`<circle r=${R + 6} class="arc dwell" fill="none" stroke="var(--hc-a)" stroke-width="2.4" stroke-dasharray="${(dwell * circ).toFixed(1)} ${circ.toFixed(1)}" transform="rotate(-90)"></circle>` : nothing}
            ${this.modeGlyph(mode)}
          </g>`
        : nothing}
      ${this.blocked
        ? svg`<g class="blocked-ring" transform="translate(${this.blocked.x} ${this.blocked.y})"><circle r="22" fill="none" stroke="#ff5a5a" stroke-width="2.5" stroke-dasharray="5 4"></circle></g>`
        : nothing}
    </svg>
    ${this.blocked ? this.renderBlocked(this.blocked) : nothing}`;
  }

  private modeGlyph(mode: string) {
    switch (mode) {
      case "dragReady":
        return svg`<g class="glyph lock-glyph" transform="translate(24 -24)" stroke="#ffb347" stroke-width="1.8" fill="none" stroke-linecap="round"><rect x="-5" y="-2" width="10" height="8" rx="1.5"></rect><path d="M-3-2v-3a3 3 0 0 1 6 0v3"></path></g>`;
      case "dragging":
        return svg`<g class="glyph" transform="translate(22 -22)" stroke="var(--hc-a)" stroke-width="1.6" fill="none" stroke-linecap="round"><path d="M0-7v14M-7 0h14M0-7l-2.5 2.5M0-7l2.5 2.5M0 7l-2.5-2.5M0 7l2.5-2.5M-7 0l2.5-2.5M-7 0l2.5 2.5M7 0l-2.5-2.5M7 0l-2.5 2.5"></path></g>`;
      case "scrolling":
        return svg`<g class="glyph" transform="translate(24 0)" stroke="var(--hc-a)" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M-4-6 0-10 4-6M-4 6 0 10 4 6"></path><path d="M0-3v6" opacity=".6"></path></g>`;
      case "zooming":
        return svg`<g class="glyph" transform="translate(24 -16)" stroke="var(--hc-a)" stroke-width="1.8" fill="none" stroke-linecap="round"><circle r="6"></circle><path d="M-3 0h6M0-3v6M4.5 4.5l4 4"></path></g>`;
      case "paused":
        return svg`<g class="glyph" transform="translate(0 0)" stroke="var(--hc-a)" stroke-width="2.4" stroke-linecap="round"><path d="M-3.5-5v10M3.5-5v10"></path></g>`;
      default:
        return nothing;
    }
  }

  private renderBlocked(b: Extract<Feedback, { kind: "blocked" }>) {
    const left = Math.min(window.innerWidth - 300, Math.max(12, b.x + 26));
    const top = Math.min(window.innerHeight - 110, Math.max(12, b.y - 20));
    return html`<div class="blocked" role="alert" style="zoom:${1 / this.zoom};left:${left}px;top:${top}px" data-hand-overlay>
      <span class="lock">${handIcons.lock(18)}</span>
      <div>
        <b>Needs a real click</b>
        <p>${b.reason} can't be done by gesture${b.label ? html` — <q>${b.label.slice(0, 48)}</q>` : nothing}. Use your mouse or keyboard.</p>
      </div>
    </div>`;
  }

  private renderHud(s: HandSnapshot) {
    const st = s.state;
    const mode = s.starting ? "starting" : st?.mode ?? "noHand";
    const label = s.starting ? "Loading hand tracking…" : s.error && !s.enabled ? s.error : (MODE_LABEL[mode] ?? mode);
    const ov = s.settings.overlay;
    const pct = Math.round((st?.confidence ?? 0) * 100);
    return html`<section class="hud ${this.compact ? "compact" : ""} ${s.error && !s.enabled ? "err" : ""}" aria-label="Hand control status" data-hand-overlay>
      <header>
        ${s.enabled && s.source === "camera"
          ? html`<span class="live" title=${`Camera on${s.stats.cameraLabel ? ` · ${s.stats.cameraLabel}` : ""} — processed on this device only`}><i></i>Camera on</span>`
          : s.enabled
            ? html`<span class="live sim" title="Driven by a scripted / recorded hand, not the camera"><i></i>Simulated</span>`
            : html`<span class="live off"><i></i>Camera off</span>`}
        <b class="title">Hand control</b>
        <span class="spacer"></span>
        ${ov.fps && s.enabled ? html`<span class="fps" title="Tracking frames per second · model time per frame">${s.stats.fps} fps${s.stats.inferMs ? html` · ${s.stats.inferMs.toFixed(0)}ms` : nothing}</span>` : nothing}
        <button class="mini" aria-label=${this.compact ? "Expand hand control panel" : "Collapse hand control panel"} @click=${() => (this.compact = !this.compact)}>
          ${this.compact ? handIcons.expand(13) : handIcons.minimize(13)}
        </button>
      </header>
      <div class="status m-${mode}">
        <span class="dot"></span><span class="mode">${label}</span>
        ${s.enabled && st ? html`<span class="conf" title="Tracking confidence — nothing is clicked below ${Math.round(s.settings.minConfidence * 100)} %">${pct}%</span>` : nothing}
        ${s.lastAction && s.enabled ? html`<span class="last">${s.lastAction}</span>` : nothing}
      </div>
      ${s.enabled && s.stats.note ? html`<div class="note" role="status">${s.stats.note}</div>` : nothing}
      ${s.enabled && st ? this.renderClickMeter(st, s) : nothing}
      ${s.recording
        ? html`<div class="rec" role="status"><i></i><b>REC</b><span>${s.recording.seconds.toFixed(0)} s · ${s.recording.marks} marks${s.recording.truncated ? " · full" : ""}</span>
            <button class="chip" @click=${() => this.ctl?.markRecording("miss")} title="Mark: I just tried to click and it went wrong">Mark miss</button>
            <button class="chip" @click=${() => this.ctl?.stopRecording()}>Stop</button></div>`
        : nothing}
      ${this.compact
        ? nothing
        : html`
            ${ov.preview || ov.skeleton ? this.renderPreview(s) : nothing}
            ${ov.legend ? this.renderLegend(s.settings) : nothing}
            <div class="actions">
              ${s.enabled
                ? html`<button class="act pause ${s.paused ? "is-paused" : ""}" title="Pause / resume (Ctrl+Alt+P)" @click=${() => this.ctl?.setPaused(!s.paused)}>${s.paused ? handIcons.play(14) : handIcons.pause(14)}<span>${s.paused ? "Resume" : "Pause"}</span><kbd>Ctrl+Alt+P</kbd></button>
                    <button class="act" title="Re-centre the control box on your hand (Ctrl+Alt+C)" @click=${() => this.ctl?.recenter()}>${handIcons.recenter(14)}<span>Re-centre</span></button>
                    <button class="act" title="Guided calibration: rest pose + easy reach" @click=${() => this.ctl?.startCalibration()} ?disabled=${!!s.calibrating}>${handIcons.target(14)}<span>Calibrate</span></button>
                    <button class="act" title="Practice and measure clicking" @click=${() => this.openPad()}>${handIcons.pad(14)}<span>Test pad</span></button>`
                : nothing}
              <button class="act" @click=${() => void this.openSettings()}>${handIcons.gear(14)}<span>Settings</span></button>
              ${s.enabled || s.starting
                ? html`<button class="act off" @click=${() => void this.ctl?.disable("button")}>${handIcons.power(14)}<span>Off</span><kbd>Esc</kbd></button>`
                : html`<button class="act" @click=${() => void this.ctl?.enable()}>${handIcons.camera(14)}<span>Try again</span></button>`}
            </div>
          `}
    </section>`;
  }

  private renderPreview(s: HandSnapshot) {
    const aspect = s.frameAspect || 4 / 3;
    const vw = 100 * aspect;
    const mirror = s.settings.mirror;
    const L = s.hand?.landmarks;
    const px = (x: number) => (mirror ? 1 - x : x) * vw;
    const video = this.ctl?.cameraVideo();
    return html`<div class="preview" style="aspect-ratio:${aspect}">
      ${s.settings.overlay.preview && video ? html`<div class="vid ${mirror ? "mirror" : ""}">${video}</div>` : html`<div class="vid empty"></div>`}
      ${s.settings.overlay.skeleton
        ? html`<svg viewBox="0 0 ${vw} 100" preserveAspectRatio="none" aria-hidden="true">
            ${L
              ? svg`${HAND_EDGES.map(([a, b]) => svg`<line x1=${px(L[a].x)} y1=${L[a].y * 100} x2=${px(L[b].x)} y2=${L[b].y * 100} stroke="url(#hc-g2)" stroke-width="2" stroke-linecap="round"></line>`)}
                ${L.map((p, i) => svg`<circle cx=${px(p.x)} cy=${p.y * 100} r=${i === 4 || i === 8 ? 2.1 : 1.3} fill=${i === 4 || i === 8 ? "var(--hc-a)" : "#fff"} opacity=".9"></circle>`)}`
              : nothing}
            <defs><linearGradient id="hc-g2" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2=${vw} y2="100"><stop offset="0" style="stop-color:var(--hc-a)"></stop><stop offset="1" style="stop-color:var(--hc-b)"></stop></linearGradient></defs>
          </svg>`
        : nothing}
      ${this.renderGuide(s, vw)}
      ${!L && s.enabled ? html`<span class="nohand">${handIcons.palm(22)}<small>Raise a hand into view</small></span>` : nothing}
    </div>`;
  }

  private renderLegend(st: HandControlSettings) {
    const rows = GESTURE_TRIGGERS.filter((t) => st.gestures[t] !== "none" && !(t === "indexPinch" && st.clickMethod !== "pinch" && st.clickMethod !== "dwell" && st.gestures[t] === "click"));
    return html`<ul class="legend" aria-label="Gestures">
      ${st.clickMethod === "thumbTap" || st.clickMethod === "airTap"
        ? html`<li><span class="g">${handIcons.pinch(15)}</span><span class="t">${CLICK_METHOD_INFO[st.clickMethod].name}</span><span class="a">${st.clickMethod === "thumbTap" ? "Click · hold-to-drag" : "Click"}</span></li>`
        : nothing}
      ${rows.map(
        (t) => html`<li><span class="g">${triggerIcon(t, 15)}</span><span class="t">${TRIGGER_SHORT[t]}</span><span class="a">${ACTION_LABELS[st.gestures[t]]}</span></li>`,
      )}
      ${st.dwell.enabled || st.clickMethod === "dwell" ? html`<li><span class="g">${handIcons.target(15)}</span><span class="t">Hold still</span><span class="a">Click (dwell)</span></li>` : nothing}
    </ul>`;
  }

  /** Click gesture meter: live reading vs the start / release levels (filled = closer to a click). */
  private renderClickMeter(st: MachineState, s: HandSnapshot) {
    const c = st.click;
    if (!c) return nothing;
    const method = c.method;
    if (method === "dwell" && !st.dwellProgress) return html`<div class="meter dwell"><span class="lbl">Dwell</span><span class="bar"><i style="width:0%"></i></span><span class="val">hold still</span></div>`;
    // Ratio methods: smaller = more closed. Air tap: bigger dip = more closed. Normalise to 0..1 "closedness".
    const air = method === "airTap";
    const top = air ? Math.max(c.on * 1.6, 0.01) : Math.max(c.off * 1.6, 0.01);
    const closed = air ? Math.min(1, c.ratio / top) : Math.min(1, Math.max(0, 1 - c.ratio / top));
    const onPos = air ? c.on / top : 1 - c.on / top;
    const offPos = air ? c.off / top : 1 - c.off / top;
    const pressed = st.mode === "pressed" || st.mode === "dragReady" || st.mode === "dragging";
    return html`<div class="meter ${pressed ? "on" : ""}" title="Live click reading — the cursor clicks when the fill passes the solid mark and releases at the dashed one">
      <span class="lbl">${CLICK_METHOD_INFO[method].name}</span>
      <span class="bar"><i style="width:${(closed * 100).toFixed(1)}%"></i><b class="mk on" style="left:${(onPos * 100).toFixed(1)}%"></b><b class="mk off" style="left:${(offPos * 100).toFixed(1)}%"></b></span>
      <span class="val">${pressed ? "pressed" : `${Math.round(closed * 100)}%`}${s.latencyMs ? html` · ${s.latencyMs}ms` : nothing}</span>
    </div>`;
  }

  /** Positioning guide on the camera preview: the control box, its rest point and where the hand is. */
  private renderGuide(s: HandSnapshot, vw: number) {
    const b = s.box;
    if (!b || !s.enabled) return nothing;
    // Box + anchor are in mirrored (user-view) coords; the preview draws in the same orientation as the video.
    const mx = (x: number) => (s.settings.mirror ? x : 1 - x) * vw;
    const x0 = Math.min(mx(b.x0), mx(b.x1));
    const x1 = Math.max(mx(b.x0), mx(b.x1));
    const cx = b.cx !== undefined ? mx(b.cx) : (x0 + x1) / 2;
    const cy = (b.cy ?? (b.y0 + b.y1) / 2) * 100;
    const a = s.anchor;
    const inside = a ? a.x >= b.x0 && a.x <= b.x1 && a.y >= b.y0 && a.y <= b.y1 : false;
    const hint = !a ? "" : inside ? "" : a.x < b.x0 ? "→" : a.x > b.x1 ? "←" : a.y < b.y0 ? "↓" : "↑";
    return html`<svg class="guide" viewBox="0 0 ${vw} 100" preserveAspectRatio="none" aria-hidden="true">
        <rect x=${x0} y=${b.y0 * 100} width=${Math.max(1, x1 - x0)} height=${Math.max(1, (b.y1 - b.y0) * 100)} rx="2" fill="color-mix(in srgb, var(--hc-a) 7%, transparent)" stroke="var(--hc-a)" stroke-width="0.8" stroke-dasharray="2.5 1.8" vector-effect="non-scaling-stroke"></rect>
        <path d="M${cx - 2.5} ${cy}h5M${cx} ${cy - 2.5}v5" stroke="var(--hc-a)" stroke-width="0.9" opacity=".8" vector-effect="non-scaling-stroke"></path>
        ${a ? svg`<circle cx=${mx(a.x)} cy=${a.y * 100} r="2.6" fill=${inside ? "var(--hc-a)" : "#ff9a5a"} stroke="#000" stroke-width=".6"></circle>` : nothing}
      </svg>
      ${hint ? html`<span class="guide-hint" role="status">${hint} back into the box</span>` : nothing}`;
  }

  private renderCalibration(s: HandSnapshot) {
    const c = s.calibrating!;
    const left = Math.max(0, (c.until - performance.now()) / 1000);
    const circ = 2 * Math.PI * 22;
    return html`<div class="calib" role="dialog" aria-label="Calibrating your reach" data-hand-overlay>
      <div class="calib-card wide">
        <div class="steps"><span class=${c.phase === "rest" ? "cur" : "done"}>1 · Rest pose</span><span class=${c.phase === "reach" ? "cur" : ""}>2 · Easy reach</span></div>
        ${c.phase === "rest"
          ? html`<svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="22" fill="none" stroke="rgba(255,255,255,.12)" stroke-width="4"></circle>
                <circle cx="28" cy="28" r="22" fill="none" stroke="var(--hc-a)" stroke-width="4" stroke-linecap="round" stroke-dasharray="${(c.still * circ).toFixed(1)} ${circ.toFixed(1)}" transform="rotate(-90 28 28)"></circle></svg>
              <b>Rest your hand where it's comfortable</b>
              <p>Elbow on the desk or armrest, palm any angle, either hand. Hold it still — this spot becomes the centre of the screen.</p>`
          : html`${handIcons.target(28)}
              <b>Now trace your easy reach</b>
              <p>Move slowly around the area you can reach <em>without stretching</em> — up, down, left, right. That range becomes the whole screen. ${left.toFixed(0)} s</p>
              <small>${c.samples} samples</small>`}
        <button class="ghost" @click=${() => this.ctl?.cancelCalibration()}>Cancel</button>
      </div>
    </div>`;
  }

  private renderClickCalibration(s: HandSnapshot) {
    const c = s.clickCalibrating!;
    const info = CLICK_METHOD_INFO[c.method];
    const dots = Array.from({ length: c.needed }, (_, i) => i < c.presses);
    return html`<div class="calib" role="dialog" aria-label="Calibrating your click" data-hand-overlay>
      <div class="calib-card wide">
        <div class="steps"><span class=${c.phase === "open" ? "cur" : "done"}>1 · Relaxed</span><span class=${c.phase === "press" ? "cur" : ""}>2 · ${c.needed} clicks</span></div>
        ${handIcons.pinch(26)}
        <b>${c.phase === "open" ? "Hold your hand the way you aim" : `Do ${c.needed} ${info.name.toLowerCase()} clicks — your natural way`}</b>
        <p>${c.phase === "open" ? "Relaxed, fingers apart. Measuring your open hand…" : info.how}</p>
        ${c.phase === "press"
          ? html`<div class="dots" aria-label=${`${c.presses} of ${c.needed} clicks`}>${dots.map((d) => html`<i class=${d ? "on" : ""}></i>`)}</div>
              <small>${c.pressing ? "press detected — now release" : "waiting for a click"}</small>`
          : nothing}
        <button class="ghost" @click=${() => this.ctl?.cancelCalibration()}>Cancel</button>
      </div>
    </div>`;
  }

  private renderPad(s: HandSnapshot) {
    const p = this.pad;
    const tries = p.hits + p.misses + p.falseDrags + p.cancelled;
    const rate = tries ? Math.round((p.hits / tries) * 100) : null;
    const st = s.state;
    const t = this.padTarget;
    const avg = p.times.length ? Math.round(p.times.reduce((a, b) => a + b, 0) / p.times.length) : null;
    return html`<div class="sheet-scrim" data-hand-overlay @click=${(e: Event) => e.target === e.currentTarget && (this.padOpen = false)}>
      <section class="sheet padsheet" role="dialog" aria-label="Hand control test pad">
        <header>
          <span class="badge">${handIcons.pad(18)}</span>
          <div><b>Test pad</b><small>Click the glowing target with your hand. Misses, false drags and cancels are counted.</small></div>
          <span class="spacer"></span>
          <button class="mini" aria-label="Close test pad" @click=${() => (this.padOpen = false)}>${handIcons.close(15)}</button>
        </header>
        <div class="pad-body">
          <div class="pad ${this.padFlash ?? ""}" role="group" aria-label="Target area" @click=${() => this.padMiss()}>
            <button class="pad-target" aria-label=${`Target ${t.size} px`} style="left:${(t.x * 100).toFixed(1)}%;top:${(t.y * 100).toFixed(1)}%;width:${t.size}px;height:${t.size}px" @click=${(e: Event) => this.padHit(e)}></button>
            ${!s.enabled ? html`<span class="pad-hint">Turn hand control on to practise — the mouse works here too.</span>` : nothing}
          </div>
          <aside class="pad-side">
            <div class="kpi"><b>${rate === null ? "—" : `${rate}%`}</b><span>success</span></div>
            <ul class="pad-stats">
              <li><span>Hits</span><b>${p.hits}</b></li>
              <li><span>Misses</span><b>${p.misses}</b></li>
              <li><span>False drags</span><b>${p.falseDrags}</b></li>
              <li><span>Cancelled</span><b>${p.cancelled}</b></li>
              <li><span>Avg time</span><b>${avg === null ? "—" : `${(avg / 1000).toFixed(1)} s`}</b></li>
            </ul>
            <div class="sizes">${PAD_SIZES.map((z) => {
              const b = p.bySize[z];
              return html`<span title=${`${z} px targets`}><i style="width:${Math.max(6, z / 3)}px;height:${Math.max(6, z / 3)}px"></i>${z}px <b>${b?.tries ? `${Math.round((b.hits / b.tries) * 100)}%` : "—"}</b></span>`;
            })}</div>
            <div class="pad-live">
              <div><span>State</span><b>${st ? (MODE_LABEL[st.mode] ?? st.mode) : "off"}</b></div>
              <div><span>Pose</span><b>${st?.pose ?? "—"}</b></div>
              <div><span>Confidence</span><b>${st ? `${Math.round(st.confidence * 100)}%` : "—"}</b></div>
              <div><span>Speed</span><b>${s.stats.fps} fps · ${s.latencyMs} ms</b></div>
            </div>
            ${st ? this.renderClickMeter(st, s) : nothing}
            <div class="row btns">
              <button class="ghost" @click=${() => (this.pad = HandControlLayer.blankPad())}>Reset</button>
              <button class="ghost" ?disabled=${!s.enabled} @click=${() => {
                this.padOpen = false;
                this.ctl?.startClickCalibration();
              }}>${handIcons.pinch(14)} Calibrate click</button>
            </div>
          </aside>
        </div>
      </section>
    </div>`;
  }

  private renderSettings(st: HandControlSettings) {
    type NumKey = "sensitivity" | "smoothing" | "precision" | "acceleration" | "pointerDeadzonePx" | "pinchThreshold" | "pinchRelease" | "tapThreshold" | "tapRelease" | "airTapDepth" | "minConfidence" | "dragHoldMs" | "dragDeadzonePx" | "edgeMargin" | "snapRadius";
    const slider = (label: string, key: NumKey, min: number, max: number, step: number, fmt: (v: number) => string, hint?: string) =>
      html`<label class="row" title=${hint ?? ""}><span>${label}</span>
        <input type="range" min=${min} max=${max} step=${step} .value=${String(st[key])}
          @input=${(e: Event) => this.set({ [key]: Number((e.target as HTMLInputElement).value) } as Partial<HandControlSettings>)} />
        <output>${fmt(st[key])}</output></label>`;
    const snap = this.snap;
    const profiles = snap?.profiles ?? [];
    return html`<div class="sheet-scrim" data-hand-overlay @click=${(e: Event) => e.target === e.currentTarget && (this.settingsOpen = false)}>
      <section class="sheet" role="dialog" aria-label="Hand control settings">
        <header>
          <span class="badge">${handIcons.hand(18)}</span>
          <div><b>Hand control</b><small>Control InfiniBot like a mouse, with your hand.</small></div>
          <span class="spacer"></span>
          <button class="mini" aria-label="Close settings" @click=${() => (this.settingsOpen = false)}>${handIcons.close(15)}</button>
        </header>
        <div class="sheet-body">
          <div class="cta">
            ${snap?.enabled
              ? html`<button class="primary off" @click=${() => void this.ctl?.disable("button")}>${handIcons.power(15)} Turn off</button>`
              : html`<button class="primary" @click=${() => void this.ctl?.enable()}>${handIcons.camera(15)} Turn on</button>`}
            <p class="privacy">Video is processed on this device by a local model. No frames are uploaded. The camera stops when you turn this off.</p>
          </div>

          <div class="quick">
            <button class="ghost" ?disabled=${!snap?.enabled} @click=${() => {
              this.settingsOpen = false;
              this.ctl?.startCalibration();
            }}>${handIcons.target(14)} Guided calibration</button>
            <button class="ghost" ?disabled=${!snap?.enabled} @click=${() => {
              this.settingsOpen = false;
              this.ctl?.startClickCalibration();
            }}>${handIcons.pinch(14)} Calibrate click</button>
            <button class="ghost" @click=${() => this.openPad()}>${handIcons.pad(14)} Test pad</button>
          </div>

          <h4>Click</h4>
          <div class="methods" role="radiogroup" aria-label="Click method">
            ${CLICK_METHODS.map(
              (m) => html`<button role="radio" aria-checked=${st.clickMethod === m ? "true" : "false"} class="method ${st.clickMethod === m ? "on" : ""}" @click=${() => this.set({ clickMethod: m })}>
                <b>${CLICK_METHOD_INFO[m].name}</b><small>${CLICK_METHOD_INFO[m].how}</small></button>`,
            )}
          </div>
          ${st.clickMethod === "pinch" || st.clickMethod === "dwell"
            ? html`${slider("Pinch start", "pinchThreshold", 0.15, 0.6, 0.01, (v) => v.toFixed(2), "Higher = a lighter pinch clicks")}
                ${slider("Pinch release", "pinchRelease", 0.2, 0.9, 0.01, (v) => v.toFixed(2))}`
            : nothing}
          ${st.clickMethod === "thumbTap"
            ? html`${slider("Tap start", "tapThreshold", 0.08, 0.5, 0.01, (v) => v.toFixed(2), "Higher = a lighter thumb press clicks")}
                ${slider("Tap release", "tapRelease", 0.12, 0.8, 0.01, (v) => v.toFixed(2))}`
            : nothing}
          ${st.clickMethod === "airTap" ? slider("Tap depth", "airTapDepth", 0.15, 0.7, 0.01, (v) => v.toFixed(2), "Lower = a smaller finger dip clicks") : nothing}
          ${st.clickMethod === "dwell" || st.dwell.enabled
            ? html`<label class="row"><span>Dwell time</span><input type="range" min="400" max="2500" step="50" .value=${String(st.dwell.ms)} @input=${(e: Event) => this.set({ dwell: { ...st.dwell, ms: Number((e.target as HTMLInputElement).value) } })} /><output>${st.dwell.ms} ms</output></label>`
            : nothing}
          ${st.clickMethod !== "dwell"
            ? html`<label class="row check"><span>Also click by dwelling</span><input type="checkbox" .checked=${st.dwell.enabled} @change=${(e: Event) => this.set({ dwell: { ...st.dwell, enabled: (e.target as HTMLInputElement).checked } })} /></label>`
            : nothing}
          ${slider("Magnetic snap", "snapRadius", 0, 80, 2, (v) => (v ? `${Math.round(v)} px` : "off"), "A click within this distance of a button lands on it")}
          ${slider("Hold before drag", "dragHoldMs", 150, 1200, 25, (v) => `${Math.round(v)} ms`)}
          ${slider("Drag dead zone", "dragDeadzonePx", 12, 160, 2, (v) => `${Math.round(v)} px`)}
          ${slider("Min. confidence", "minConfidence", 0.5, 0.95, 0.01, (v) => `${Math.round(v * 100)}%`)}
          <label class="row check"><span>Click sound</span><input type="checkbox" .checked=${st.sound} @change=${(e: Event) => this.set({ sound: (e.target as HTMLInputElement).checked })} /></label>
          <div class="row btns"><button class="ghost" @click=${() => this.set({ pinchThreshold: DEFAULT_HAND_SETTINGS.pinchThreshold, pinchRelease: DEFAULT_HAND_SETTINGS.pinchRelease, tapThreshold: DEFAULT_HAND_SETTINGS.tapThreshold, tapRelease: DEFAULT_HAND_SETTINGS.tapRelease, airTapDepth: DEFAULT_HAND_SETTINGS.airTapDepth })}>Reset click levels</button></div>

          <h4>Pointer</h4>
          <label class="row"><span>Mode</span>
            <select @change=${(e: Event) => this.set({ pointerMode: (e.target as HTMLSelectElement).value as HandControlSettings["pointerMode"] })}>
              <option value="absolute" ?selected=${st.pointerMode === "absolute"}>Control box (whole screen, no resetting)</option>
              <option value="adaptive" ?selected=${st.pointerMode === "adaptive"}>Trackpad (relative, clutch at frame edge, auto-recentre)</option>
            </select></label>
          ${slider("Speed (gain)", "sensitivity", 0.4, 2.5, 0.05, (v) => `${v.toFixed(2)}×`, "Higher = a smaller hand movement crosses the screen")}
          ${slider("Precision", "precision", 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, "Slow hand = finer cursor, for small targets")}
          ${slider("Acceleration", "acceleration", 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, "How quickly speed brings back full gain")}
          ${slider("Dead zone", "pointerDeadzonePx", 0, 20, 1, (v) => `${Math.round(v)} px`, "Tremor below this never moves a resting cursor")}
          ${slider("Smoothing", "smoothing", 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, "Lower = less lag, more jitter")}
          ${slider("Edge assist", "edgeMargin", 0, 0.2, 0.01, (v) => `${Math.round(v * 100)}%`)}
          <div class="row btns">
            <button class="ghost" ?disabled=${!snap?.enabled} @click=${() => this.ctl?.recenter()}>${handIcons.recenter(14)} Re-centre on hand</button>
            <button class="ghost" @click=${() => this.set({ calibration: DEFAULT_HAND_SETTINGS.calibration })}>Reset reach</button>
          </div>

          <h4>Profiles</h4>
          <div class="row prof">
            <input class="txt" placeholder="Profile name (e.g. Desk, Couch)" .value=${this.profileName} @input=${(e: Event) => (this.profileName = (e.target as HTMLInputElement).value)} />
            <button class="ghost" ?disabled=${!this.profileName.trim()} @click=${() => {
              this.ctl?.saveProfile(this.profileName);
              this.profileName = "";
            }}>${handIcons.save(14)} Save current</button>
          </div>
          ${profiles.length
            ? html`<ul class="profiles">${profiles.map(
                (p) => html`<li><b>${p.name}</b><small>${CLICK_METHOD_INFO[p.settings.clickMethod].name} · ${p.settings.sensitivity.toFixed(1)}× · ${p.settings.pointerMode === "absolute" ? "box" : "trackpad"}</small>
                  <button class="chip" @click=${() => this.ctl?.loadProfile(p.name)}>Load</button><button class="chip" aria-label=${`Delete ${p.name}`} @click=${() => this.ctl?.deleteProfile(p.name)}>${handIcons.close(12)}</button></li>`,
              )}</ul>`
            : html`<p class="privacy">Save your calibration + settings per place or posture, switch in one tap.</p>`}

          <h4>Gestures</h4>
          <div class="remap">
            ${GESTURE_TRIGGERS.map(
              (t) => html`<label class="row gesture"><span class="g">${triggerIcon(t as GestureTrigger, 16)}</span><span class="lbl">${TRIGGER_LABELS[t]}</span>
                <select aria-label=${`Action for ${TRIGGER_LABELS[t]}`} @change=${(e: Event) => this.set({ gestures: { ...st.gestures, [t]: (e.target as HTMLSelectElement).value as HandAction } })}>
                  ${HAND_ACTIONS.map((a) => html`<option value=${a} ?selected=${st.gestures[t] === a}>${ACTION_LABELS[a]}</option>`)}
                </select></label>`,
            )}
          </div>
          <p class="note">${handIcons.lock(13)} Delete, payment, trading, approval and secret actions can never be done by gesture — they need a real click or the keyboard. Esc and the fist always turn hand control off. Ctrl+Alt+P pauses, Ctrl+Alt+C re-centres.</p>

          <h4>Diagnostics</h4>
          <p class="privacy">“Record my gestures” saves only hand landmark points (no camera image) on this device, so missed clicks can be tuned. Off unless you start it; nothing is uploaded — you download the file yourself.</p>
          <div class="row btns">
            ${snap?.recording
              ? html`<button class="ghost rec-on" @click=${() => this.ctl?.markRecording("miss")}>Mark a miss</button><button class="ghost" @click=${() => this.ctl?.stopRecording()}>Stop recording</button>`
              : html`<button class="ghost" ?disabled=${!snap?.enabled} @click=${() => this.ctl?.startRecording()}>${handIcons.record(14)} Record my gestures</button>`}
            ${snap?.recordingReady && !snap?.recording
              ? html`<button class="ghost" @click=${() => this.ctl?.downloadRecording()}>${handIcons.download(14)} Download</button><button class="ghost" @click=${() => this.ctl?.discardRecording()}>Discard</button>`
              : nothing}
          </div>

          <h4>Camera &amp; hand</h4>
          <label class="row"><span>Camera</span>
            <select @change=${(e: Event) => this.set({ cameraId: (e.target as HTMLSelectElement).value || null })}>
              <option value="" ?selected=${!st.cameraId}>Default camera</option>
              ${this.cameras.map((c) => html`<option value=${c.id} ?selected=${st.cameraId === c.id}>${c.label}</option>`)}
            </select></label>
          <label class="row"><span>Hand</span>
            <select @change=${(e: Event) => this.set({ handedness: (e.target as HTMLSelectElement).value as HandControlSettings["handedness"] })}>
              ${(["auto", "right", "left"] as const).map((h) => html`<option value=${h} ?selected=${st.handedness === h}>${h === "auto" ? "Either (first seen)" : h === "right" ? "Right hand" : "Left hand"}</option>`)}
            </select></label>
          <label class="row"><span>Processor</span>
            <select @change=${(e: Event) => this.set({ delegate: (e.target as HTMLSelectElement).value as HandControlSettings["delegate"] })}>
              <option value="auto" ?selected=${st.delegate === "auto"}>Auto (GPU if available)</option>
              <option value="gpu" ?selected=${st.delegate === "gpu"}>GPU</option>
              <option value="cpu" ?selected=${st.delegate === "cpu"}>CPU</option>
            </select><output></output></label>
          <label class="row check"><span>Mirror (selfie view)</span><input type="checkbox" .checked=${st.mirror} @change=${(e: Event) => this.set({ mirror: (e.target as HTMLInputElement).checked })} /></label>

          <h4>Overlay</h4>
          ${(["skeleton", "preview", "legend", "fps"] as const).map(
            (k) => html`<label class="row check"><span>${k === "skeleton" ? "Hand skeleton" : k === "preview" ? "Camera preview" : k === "legend" ? "Gesture hints" : "FPS meter"}</span>
              <input type="checkbox" .checked=${st.overlay[k]} @change=${(e: Event) => this.set({ overlay: { ...st.overlay, [k]: (e.target as HTMLInputElement).checked } })} /></label>`,
          )}
          <div class="row btns"><button class="ghost" @click=${() => this.set({ ...DEFAULT_HAND_SETTINGS, cameraId: st.cameraId })}>Reset all to defaults</button></div>
        </div>
      </section>
    </div>`;
  }

  static styles = css`
    :host {
      --hc-a: var(--g-primary, #d9b657);
      --hc-b: var(--g-accent, #9c7526);
      --hc-grad: var(--g-gradient-accent, linear-gradient(135deg, var(--hc-a), var(--hc-b)));
      --hc-glass: color-mix(in srgb, #07080b 78%, transparent);
      --hc-line: color-mix(in srgb, var(--hc-a) 28%, transparent);
      --hc-ink: #f4f1ea;
      --hc-mute: color-mix(in srgb, #f4f1ea 62%, transparent);
      --hc-mono: ui-monospace, "JetBrains Mono", "SF Mono", Menlo, monospace;
      --hc-ease: cubic-bezier(0.2, 0.8, 0.2, 1);
      font-family: var(--font-sans, Inter, system-ui, sans-serif);
      color: var(--hc-ink);
    }
    :host([placement="app"]) .dock { position: fixed; right: 18px; bottom: calc(92px + var(--ib-dock-lift, 0px)); z-index: 2147482990; }
    :host([placement="inline"]) .dock { position: relative; }
    button { font: inherit; color: inherit; cursor: pointer; }
    .dock { display: flex; flex-direction: column; align-items: center; gap: 6px; }
    .orb {
      position: relative; width: 46px; height: 46px; border-radius: 50%; border: 0; padding: 0;
      display: grid; place-items: center; color: var(--hc-a);
      background: radial-gradient(120% 120% at 30% 25%, color-mix(in srgb, var(--hc-a) 18%, #101217), #07080b 70%);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55), inset 0 0 0 1px color-mix(in srgb, var(--hc-a) 30%, transparent);
      transition: transform 180ms var(--hc-ease), box-shadow 180ms var(--hc-ease);
    }
    .orb:hover { transform: translateY(-1px) scale(1.04); }
    .orb:focus-visible { outline: 2px solid var(--hc-a); outline-offset: 3px; }
    .orb .ring { position: absolute; inset: -3px; border-radius: 50%; padding: 2px; background: var(--hc-grad);
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); -webkit-mask-composite: xor; mask-composite: exclude; opacity: 0.55; }
    .orb.on { color: #0b0b0d; background: var(--hc-grad); box-shadow: 0 0 0 4px color-mix(in srgb, var(--hc-a) 22%, transparent), 0 12px 32px color-mix(in srgb, var(--hc-a) 35%, transparent); }
    .orb.on .ring { opacity: 1; inset: -6px; animation: spin 6s linear infinite; background: conic-gradient(from 0deg, var(--hc-a), transparent 30%, var(--hc-b) 55%, transparent 80%, var(--hc-a)); }
    .orb.starting .ring { opacity: 1; animation: spin 1.1s linear infinite; background: conic-gradient(var(--hc-a), transparent 60%); }
    .cam-dot { position: absolute; top: 1px; right: 1px; width: 10px; height: 10px; border-radius: 50%; background: #ff4d4d; box-shadow: 0 0 0 2px #07080b, 0 0 10px #ff4d4d; animation: pulse 1.6s ease-in-out infinite; }
    .sat { width: 28px; height: 28px; border-radius: 50%; border: 0; display: grid; place-items: center; color: var(--hc-mute);
      background: var(--hc-glass); box-shadow: inset 0 0 0 1px var(--hc-line); backdrop-filter: blur(10px); opacity: 0; transform: scale(0.8); transition: opacity 160ms, transform 160ms var(--hc-ease); }
    .dock:hover .sat, .dock:focus-within .sat, .dock.on .sat { opacity: 1; transform: none; }
    .sat:hover { color: var(--hc-a); }

.zprobe { position: fixed; left: 0; top: 0; width: 100px; height: 1px; visibility: hidden; pointer-events: none; }
    .cursor-layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483000; overflow: visible; }
    .cursor .glow { opacity: 0.8; }
    .cursor.m-noHand, .cursor.m-lowConfidence { opacity: 0.45; }
    .cursor.m-paused { opacity: 0.6; }
    .cursor .ring { transition: stroke-width 120ms; }
    .ripple circle { transform-origin: center; animation: ripple 650ms var(--hc-ease) forwards; }
    .ripple .inner { animation-delay: 90ms; }
    .ripple.right circle { stroke-dasharray: 6 4; }
    .ripple.dwell circle { stroke-width: 3.5; }

    .blocked { position: fixed; z-index: 2147483001; display: flex; gap: 10px; max-width: 280px; padding: 10px 12px; border-radius: 14px;
      background: color-mix(in srgb, #1a0b0b 86%, transparent); box-shadow: 0 14px 40px rgba(0, 0, 0, 0.5), inset 0 0 0 1px rgba(255, 90, 90, 0.45);
      backdrop-filter: blur(12px); animation: rise 220ms var(--hc-ease); pointer-events: none; }
    .blocked .lock { color: #ff7a7a; padding-top: 2px; }
    .blocked b { font-size: 13px; display: block; }
    .blocked p { margin: 2px 0 0; font-size: 12px; color: var(--hc-mute); line-height: 1.35; }
    .blocked q { color: var(--hc-ink); }

    .hud { position: fixed; right: 86px; bottom: 24px; z-index: 2147482995; width: 316px; border-radius: 18px; padding: 12px;
      background: var(--hc-glass); backdrop-filter: blur(18px) saturate(1.2);
      box-shadow: 0 22px 60px rgba(0, 0, 0, 0.55), inset 0 0 0 1px var(--hc-line); animation: rise 240ms var(--hc-ease); }
    .hud::before { content: ""; position: absolute; inset: 0 14px auto; height: 1px; background: var(--hc-grad); opacity: 0.8; }
    .hud header { display: flex; align-items: center; gap: 8px; }
    .hud .title { white-space: nowrap; font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; font-family: var(--hc-mono); font-weight: 600; }
    .spacer { flex: 1; }
    .live { white-space: nowrap; flex: none; display: inline-flex; align-items: center; gap: 6px; font-size: 10.5px; padding: 3px 8px 3px 6px; border-radius: 99px; font-family: var(--hc-mono);
      background: rgba(255, 77, 77, 0.14); color: #ffb3b3; box-shadow: inset 0 0 0 1px rgba(255, 77, 77, 0.4); }
    .live i { width: 7px; height: 7px; border-radius: 50%; background: #ff4d4d; box-shadow: 0 0 8px #ff4d4d; animation: pulse 1.6s ease-in-out infinite; }
    .live.sim { background: color-mix(in srgb, var(--hc-a) 14%, transparent); color: var(--hc-a); box-shadow: inset 0 0 0 1px var(--hc-line); }
    .live.sim i { background: var(--hc-a); box-shadow: none; animation: none; }
    .live.off { background: rgba(255, 255, 255, 0.06); color: var(--hc-mute); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1); }
    .live.off i { background: #777; box-shadow: none; animation: none; }
    .fps { white-space: nowrap; font-family: var(--hc-mono); font-size: 10.5px; color: var(--hc-mute); }
    .mini { width: 24px; height: 24px; border-radius: 8px; border: 0; display: grid; place-items: center; background: rgba(255, 255, 255, 0.05); color: var(--hc-mute); }
    .mini:hover { color: var(--hc-ink); background: rgba(255, 255, 255, 0.1); }
    .status { display: flex; align-items: center; gap: 8px; margin: 10px 0 2px; font-size: 13px; }
    .status .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--hc-grad); box-shadow: 0 0 10px var(--hc-a); }
    .status.m-noHand .dot, .status.m-lowConfidence .dot { background: #8a8a8a; box-shadow: none; }
    .status.m-paused .dot { background: #f0b429; }
    .status.m-starting .dot { animation: pulse 0.9s ease-in-out infinite; }
    .note { margin: 2px 0 0 16px; font-size: 11px; color: var(--hc-mute); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .status .mode { font-weight: 600; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .hud.err .status .mode { white-space: normal; color: #ffb3b3; font-weight: 500; font-size: 12.5px; }
    .status .conf, .status .last { font-family: var(--hc-mono); font-size: 10.5px; color: var(--hc-mute); padding: 2px 6px; border-radius: 6px; background: rgba(255, 255, 255, 0.05); }
    .preview { position: relative; margin-top: 10px; width: 100%; border-radius: 12px; overflow: hidden; background: #050506; box-shadow: inset 0 0 0 1px var(--hc-line); }
    .preview .vid, .preview .vid video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .preview .vid { opacity: 0.55; filter: saturate(0.7) contrast(1.05); }
    .preview .vid.mirror video { transform: scaleX(-1); }
    .preview .vid.empty { background: radial-gradient(80% 80% at 50% 40%, color-mix(in srgb, var(--hc-a) 10%, #0b0c10), #050506); opacity: 1; }
    .preview svg { position: absolute; inset: 0; width: 100%; height: 100%; }
    .preview .nohand { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 4px; color: var(--hc-mute); font-size: 11px; }
    .legend { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 3px; }
    .legend li { display: grid; grid-template-columns: 20px 1fr auto; align-items: center; gap: 6px; font-size: 11.5px; padding: 3px 4px; border-radius: 7px; }
    .legend li:nth-child(odd) { background: rgba(255, 255, 255, 0.025); }
    .legend .g { color: var(--hc-a); display: grid; place-items: center; }
    .legend .t { color: var(--hc-mute); }
    .legend .a { font-weight: 600; text-align: right; }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    .act { flex: 1 1 auto; display: inline-flex; align-items: center; justify-content: center; gap: 5px; border: 0; border-radius: 10px; padding: 7px 9px; font-size: 12px;
      background: rgba(255, 255, 255, 0.06); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); }
    .act:hover { background: rgba(255, 255, 255, 0.1); }
    .act:disabled { opacity: 0.45; cursor: default; }
    .act.off { color: #ffb3b3; box-shadow: inset 0 0 0 1px rgba(255, 90, 90, 0.35); }
    .act kbd { font-family: var(--hc-mono); font-size: 9.5px; padding: 1px 4px; border-radius: 4px; background: rgba(255, 255, 255, 0.08); color: var(--hc-mute); }
    .hud.compact { width: auto; min-width: 230px; }

    .toast { position: fixed; left: 50%; bottom: 96px; transform: translateX(-50%); z-index: 2147483002; display: inline-flex; align-items: center; gap: 8px;
      padding: 9px 14px; border-radius: 99px; font-size: 13px; background: var(--hc-glass); backdrop-filter: blur(14px);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45), inset 0 0 0 1px var(--hc-line); color: var(--hc-ink); animation: rise 200ms var(--hc-ease); pointer-events: none; }
    .toast svg { color: var(--hc-a); }

    .calib { position: fixed; inset: 0; z-index: 2147482998; display: grid; place-items: center; pointer-events: none;
      background: radial-gradient(60% 60% at 50% 50%, transparent, rgba(0, 0, 0, 0.45)); box-shadow: inset 0 0 0 3px color-mix(in srgb, var(--hc-a) 50%, transparent); }
    .calib-card { display: grid; justify-items: center; gap: 6px; padding: 18px 22px; border-radius: 18px; background: var(--hc-glass); backdrop-filter: blur(14px);
      box-shadow: inset 0 0 0 1px var(--hc-line); text-align: center; max-width: 340px; color: var(--hc-a); }
    .calib-card b { color: var(--hc-ink); font-size: 15px; }
    .calib-card p { margin: 0; color: var(--hc-mute); font-size: 13px; }
    .calib-card small { color: var(--hc-mute); font-family: var(--hc-mono); font-size: 11px; }

    .sheet-scrim { position: fixed; inset: 0; z-index: 2147482999; display: grid; place-items: center; background: rgba(0, 0, 0, 0.45); backdrop-filter: blur(3px); animation: fade 160ms; }
    .sheet { width: min(520px, calc(100vw - 24px)); max-height: min(82vh, 760px); display: flex; flex-direction: column; border-radius: 20px; overflow: hidden;
      background: color-mix(in srgb, #08090c 92%, transparent); box-shadow: 0 30px 80px rgba(0, 0, 0, 0.6), inset 0 0 0 1px var(--hc-line); animation: rise 240ms var(--hc-ease); }
    .sheet header { display: flex; align-items: center; gap: 10px; padding: 14px 16px; border-bottom: 1px solid rgba(255, 255, 255, 0.06); position: relative; }
    .sheet header::after { content: ""; position: absolute; left: 16px; right: 16px; bottom: -1px; height: 1px; background: var(--hc-grad); opacity: 0.6; }
    .sheet header b { display: block; font-size: 15px; }
    .sheet header small { color: var(--hc-mute); font-size: 12px; }
    .badge { width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; background: var(--hc-grad); color: #0b0b0d; }
    .sheet-body { overflow: auto; padding: 6px 16px 16px; overscroll-behavior: contain; }
    .sheet h4 { margin: 16px 0 6px; font-size: 10.5px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--hc-a); font-family: var(--hc-mono); }
    .cta { display: grid; gap: 8px; margin-top: 10px; }
    .primary { display: inline-flex; align-items: center; justify-content: center; gap: 8px; border: 0; border-radius: 12px; padding: 11px 14px; font-weight: 700; font-size: 14px; color: #0b0b0d; background: var(--hc-grad); }
    .primary.off { background: rgba(255, 90, 90, 0.16); color: #ffb3b3; box-shadow: inset 0 0 0 1px rgba(255, 90, 90, 0.4); }
    .privacy, .note { margin: 0; font-size: 12px; color: var(--hc-mute); line-height: 1.45; }
    .note { display: flex; gap: 6px; align-items: flex-start; margin-top: 10px; padding: 8px 10px; border-radius: 10px; background: rgba(255, 255, 255, 0.03); }
    .note svg { flex: none; margin-top: 2px; color: var(--hc-a); }
    .row { display: grid; grid-template-columns: 150px 1fr auto; align-items: center; gap: 10px; padding: 6px 0; font-size: 13px; }
    .row > span { color: var(--hc-mute); }
    .row.check { grid-template-columns: 1fr auto; }
    .row.btns { grid-template-columns: auto auto; justify-content: start; }
    .row.gesture { grid-template-columns: 22px 1fr 170px; }
    .row.gesture .g { color: var(--hc-a); display: grid; place-items: center; }
    .row.gesture .lbl { color: var(--hc-ink); font-size: 12.5px; }
    .row output { font-family: var(--hc-mono); font-size: 11px; color: var(--hc-mute); min-width: 46px; text-align: right; }
    select, input[type="range"] { width: 100%; min-width: 0; }
    select { background: #0e1014; color: var(--hc-ink); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 9px; padding: 6px 8px; font: inherit; font-size: 12.5px; }
    input[type="range"] { accent-color: var(--hc-a); }
    input[type="checkbox"] { accent-color: var(--hc-a); width: 16px; height: 16px; }
    .ghost { display: inline-flex; align-items: center; gap: 6px; border: 0; border-radius: 10px; padding: 7px 10px; font-size: 12.5px; background: rgba(255, 255, 255, 0.06); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); }
    .ghost:disabled { opacity: 0.45; }

    .target-hl { opacity: 0.75; transition: opacity 120ms; }
    .target-hl.armed { opacity: 1; }
    .meter { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 8px; margin: 8px 0 0; font-size: 11px; color: var(--hc-mute); }
    .meter .lbl { font-family: var(--hc-mono); font-size: 10px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--hc-a); }
    .meter .bar { position: relative; height: 8px; border-radius: 99px; background: rgba(255, 255, 255, 0.07); overflow: visible; }
    .meter .bar i { position: absolute; inset: 0 auto 0 0; border-radius: 99px; background: var(--hc-grad); opacity: 0.55; transition: width 60ms linear; }
    .meter.on .bar i { opacity: 1; box-shadow: 0 0 10px var(--hc-a); }
    .meter .mk { position: absolute; top: -3px; width: 2px; height: 14px; border-radius: 1px; background: var(--hc-ink); transform: translateX(-1px); }
    .meter .mk.off { background: transparent; border-left: 2px dashed var(--hc-mute); width: 0; }
    .meter .val { font-family: var(--hc-mono); font-size: 10.5px; min-width: 64px; text-align: right; }
    .rec { display: flex; align-items: center; gap: 6px; margin-top: 8px; padding: 5px 8px; border-radius: 10px; font-size: 11px; background: rgba(255, 77, 77, 0.1); box-shadow: inset 0 0 0 1px rgba(255, 77, 77, 0.35); }
    .rec i { width: 8px; height: 8px; border-radius: 50%; background: #ff4d4d; animation: pulse 1.2s ease-in-out infinite; }
    .rec b { font-family: var(--hc-mono); color: #ffb3b3; font-size: 10.5px; }
    .rec span { flex: 1; color: var(--hc-mute); }
    .chip { border: 0; border-radius: 8px; padding: 4px 8px; font-size: 11px; background: rgba(255, 255, 255, 0.08); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1); display: inline-flex; align-items: center; gap: 4px; }
    .chip:hover { background: rgba(255, 255, 255, 0.14); }
    .act.pause { flex-basis: 100%; padding: 9px; font-weight: 600; }
    .act.pause.is-paused { background: color-mix(in srgb, #f0b429 18%, transparent); box-shadow: inset 0 0 0 1px rgba(240, 180, 41, 0.5); color: #ffd98a; }
    .preview .guide { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
    .guide-hint { position: absolute; left: 50%; bottom: 6px; transform: translateX(-50%); font-size: 10.5px; padding: 2px 8px; border-radius: 99px; background: rgba(0, 0, 0, 0.6); color: #ffcf9e; white-space: nowrap; }
    .calib { pointer-events: auto; }
    .calib-card.wide { max-width: 420px; gap: 8px; background: color-mix(in srgb, #08090c 95%, transparent); box-shadow: 0 24px 70px rgba(0, 0, 0, 0.6), inset 0 0 0 1px var(--hc-line); }
    .calib-card em { color: var(--hc-ink); font-style: normal; font-weight: 600; }
    .steps { display: flex; gap: 6px; font-family: var(--hc-mono); font-size: 10px; letter-spacing: 0.06em; text-transform: uppercase; }
    .steps span { padding: 3px 8px; border-radius: 99px; color: var(--hc-mute); background: rgba(255, 255, 255, 0.05); }
    .steps span.cur { color: #0b0b0d; background: var(--hc-grad); }
    .steps span.done { color: var(--hc-a); box-shadow: inset 0 0 0 1px var(--hc-line); }
    .dots { display: flex; gap: 8px; margin: 4px 0; }
    .dots i { width: 14px; height: 14px; border-radius: 50%; box-shadow: inset 0 0 0 2px var(--hc-line); }
    .dots i.on { background: var(--hc-grad); box-shadow: 0 0 10px var(--hc-a); }
    .quick { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
    .methods { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; margin-bottom: 6px; }
    .method { text-align: left; border: 0; border-radius: 12px; padding: 9px 10px; background: rgba(255, 255, 255, 0.04); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); display: grid; gap: 3px; }
    .method b { font-size: 13px; }
    .method small { font-size: 11px; color: var(--hc-mute); line-height: 1.35; }
    .method.on { background: color-mix(in srgb, var(--hc-a) 12%, transparent); box-shadow: inset 0 0 0 1.5px var(--hc-a); }
    .row.prof { grid-template-columns: 1fr auto; }
    .txt { background: #0e1014; color: var(--hc-ink); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 9px; padding: 7px 9px; font: inherit; font-size: 12.5px; min-width: 0; }
    .profiles { list-style: none; margin: 4px 0 0; padding: 0; display: grid; gap: 4px; }
    .profiles li { display: grid; grid-template-columns: auto 1fr auto auto; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 10px; background: rgba(255, 255, 255, 0.03); font-size: 12.5px; }
    .profiles small { color: var(--hc-mute); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .rec-on { color: #ffb3b3; }
    .padsheet { width: min(920px, calc(100vw - 24px)); max-height: min(88vh, 720px); }
    .pad-body { display: grid; grid-template-columns: 1fr 250px; gap: 12px; padding: 12px; min-height: 0; flex: 1; overflow: auto; overscroll-behavior: contain; }
    .pad { position: relative; min-height: 380px; border-radius: 14px; background: radial-gradient(90% 90% at 50% 40%, color-mix(in srgb, var(--hc-a) 6%, #0a0b0f), #060709); box-shadow: inset 0 0 0 1px var(--hc-line); overflow: hidden; cursor: crosshair; transition: box-shadow 160ms; }
    .pad.hit { box-shadow: inset 0 0 0 2px color-mix(in srgb, #3ddc84 70%, transparent); }
    .pad.miss { box-shadow: inset 0 0 0 2px rgba(255, 90, 90, 0.7); }
    .pad.drag { box-shadow: inset 0 0 0 2px rgba(255, 170, 40, 0.8); }
    .pad-target { position: absolute; transform: translate(-50%, -50%); border: 0; padding: 0; border-radius: 50%; background: var(--hc-grad); box-shadow: 0 0 0 4px color-mix(in srgb, var(--hc-a) 25%, transparent), 0 0 24px var(--hc-a); animation: pop 220ms var(--hc-ease); }
    .pad-hint { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); font-size: 12px; color: var(--hc-mute); white-space: nowrap; }
    .pad-side { display: grid; align-content: start; gap: 10px; font-size: 12px; }
    .kpi { display: grid; justify-items: start; padding: 10px 12px; border-radius: 12px; background: rgba(255, 255, 255, 0.04); box-shadow: inset 0 0 0 1px var(--hc-line); }
    .kpi b { font-size: 30px; line-height: 1; background: var(--hc-grad); -webkit-background-clip: text; background-clip: text; color: transparent; font-weight: 800; }
    .kpi span { color: var(--hc-mute); font-family: var(--hc-mono); font-size: 10px; letter-spacing: 0.1em; text-transform: uppercase; }
    .pad-stats { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }
    .pad-stats li, .pad-live div { display: flex; justify-content: space-between; gap: 6px; padding: 4px 8px; border-radius: 8px; background: rgba(255, 255, 255, 0.03); }
    .pad-stats span, .pad-live span { color: var(--hc-mute); }
    .sizes { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; font-family: var(--hc-mono); font-size: 10.5px; color: var(--hc-mute); }
    .sizes span { display: flex; align-items: center; gap: 6px; }
    .sizes i { border-radius: 50%; background: var(--hc-grad); display: inline-block; }
    .sizes b { color: var(--hc-ink); margin-left: auto; }
    .pad-live { display: grid; gap: 3px; }
    @keyframes pop { from { transform: translate(-50%, -50%) scale(0.4); opacity: 0; } to { transform: translate(-50%, -50%) scale(1); opacity: 1; } }

    @media (max-width: 640px) {
      .pad-body { grid-template-columns: 1fr; }
      .pad { min-height: 300px; }
      .methods { grid-template-columns: 1fr; }
      :host([placement="app"]) .dock { right: 12px; bottom: calc(148px + var(--ib-dock-lift, 0px)); }
      /* Phones: a slim status strip at the top (never over the bottom nav or the toggle). */
      .hud { left: 10px; right: 10px; top: 64px; bottom: auto; width: auto; padding: 10px; }
      .hud .legend, .hud .preview { display: none; }
      .hud .actions { margin-top: 8px; }
      .act { padding: 6px 8px; }
      .toast { bottom: 210px; }
      .row { grid-template-columns: 110px 1fr auto; }
      .row.gesture { grid-template-columns: 22px 1fr 130px; }
    }

    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
    @keyframes ripple { from { transform: scale(0.4); opacity: 1; } to { transform: scale(2.3); opacity: 0; } }
    @keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
    .toast { animation-name: toast-rise; }
    @keyframes toast-rise { from { opacity: 0; transform: translate(-50%, 8px); } to { opacity: 1; transform: translate(-50%, 0); } }
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { animation-duration: 1ms !important; animation-iteration-count: 1 !important; transition: none !important; }
      .ripple circle { animation: none; opacity: 0.8; }
      .orb.on .ring { animation: none; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "hand-control-layer": HandControlLayer;
  }
}
