/**
 * <infini-face> — the InfiniBot character, the same animated face as the
 * mobile Infini voice page (mobile/src/infini/InfiniFace.js): a gold glass
 * orb wearing a dark visor, the logo's infinity loop as its eyes with a pupil
 * in each loop, and a mouth that morphs from a smile to an open "ah".
 *
 *   <infini-face size="32" state="thinking" label="Infini"></infini-face>
 *
 * Attributes / properties
 *   size     px (optional; without it the host's own CSS sizes the face, so
 *            existing avatar classes like `.chat-avatar` keep working)
 *   state    idle | listening | thinking | speaking | error | connecting
 *   level    0..1 mic / TTS amplitude (speaking without a level lip-syncs to
 *            a synthetic syllable envelope)
 *   muted    lips sealed
 *   label    accessible name; empty = decorative (aria-hidden)
 *
 * Geometry comes from infini-face-math.ts, a line-for-line port of the mobile
 * face-math.js, so both platforms draw the identical character.
 *
 * Cost: every face on the page shares ONE requestAnimationFrame loop. A face
 * only redraws while it is on screen (IntersectionObserver) and the tab is
 * visible; small faces redraw at a lower rate (avatar 20 fps, medium 30 fps,
 * hero 60 fps), and each frame only rewrites a handful of SVG attributes.
 * prefers-reduced-motion freezes the clock: no breathing, blinking or
 * wobble, but expressions still change per state.
 *
 * Hero sizes (>= 96 px) also get the aura (bloom, amplitude ring); every size
 * shows the thinking swirl as a CSS-rotated comet arc (compositor only).
 */
import { LitElement, css, html, nothing, svg, unsafeCSS } from "lit";
import { customElement, property } from "lit/decorators.js";
import {
  FACE_COLORS,
  type FaceState,
  type FaceWeights,
  blobPath,
  envelopeStep,
  faceFrame,
  faceFrameInterval,
  normalizeFaceState,
  infinityEyes,
  mouthShape,
  syntheticSpeechLevel,
} from "./infini-face-math";

const WEIGHT_KEYS: (keyof FaceWeights)[] = ["idle", "listen", "think", "speak", "error", "connect"];
const STATE_TO_KEY: Record<string, keyof FaceWeights> = {
  idle: "idle",
  listening: "listen",
  thinking: "think",
  speaking: "speak",
  error: "error",
  connecting: "connect",
};
const TRANSITION_MS = 420;
const HERO_PX = 96;

function easeInOutCubic(p: number) {
  return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
}


// ── shared scheduler ──────────────────────────────────────────────────────

const live = new Set<InfiniFace>();
let rafId = 0;
let io: IntersectionObserver | null = null;
let ro: ResizeObserver | null = null;
let reducedMq: MediaQueryList | null = null;

/** Is a chat reply being read aloud right now? (controllers/tts → `infinibot:tts-playback`). */
let ttsPlaying = false;
const TTS_EVENT = "infinibot:tts-playback";
let ttsListening = false;
function followTts() {
  if (ttsListening || typeof window === "undefined") return;
  ttsListening = true;
  window.addEventListener(TTS_EVENT, (e) => {
    const playing = Boolean((e as CustomEvent<{ playing?: boolean }>).detail?.playing);
    if (playing === ttsPlaying) return;
    ttsPlaying = playing;
    for (const f of live) if (f.live) f.requestUpdate();
  });
}

function reducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  reducedMq ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  return reducedMq.matches;
}

function tick(now: number) {
  rafId = 0;
  let any = false;
  for (const f of live) {
    if (!f.isAnimating()) continue;
    any = true;
    f.advance(now);
  }
  if (any) schedule();
}

function schedule() {
  if (!rafId && typeof requestAnimationFrame === "function") rafId = requestAnimationFrame(tick);
}

function observe(f: InfiniFace) {
  if (typeof IntersectionObserver === "function") {
    io ??= new IntersectionObserver((entries) => {
      for (const e of entries) (e.target as InfiniFace).setOnScreen(e.isIntersecting);
      schedule();
    });
    io.observe(f);
  } else {
    f.setOnScreen(true);
  }
  if (typeof ResizeObserver === "function") {
    ro ??= new ResizeObserver((entries) => {
      for (const e of entries) (e.target as InfiniFace).setMeasured(e.contentRect.width);
    });
    ro.observe(f);
  }
}

function unobserve(f: InfiniFace) {
  io?.unobserve(f);
  ro?.unobserve(f);
}

// ── element ───────────────────────────────────────────────────────────────

@customElement("infini-face")
export class InfiniFace extends LitElement {
  static override styles = css`
    :host {
      display: inline-block;
      position: relative;
      width: 32px;
      height: 32px;
      flex: none;
      line-height: 0;
      vertical-align: middle;
      /* The orb is its own round frame: drop avatar plates/borders that
         host classes (.chat-avatar, .wc-avatar…) give an <img>. */
      background: transparent !important;
      border-color: transparent !important;
      box-shadow: none !important;
      padding: 0 !important;
      overflow: visible !important;
      contain: layout style;
      user-select: none;
      -webkit-user-select: none;
    }
    .stage,
    .art,
    .aura,
    .swirl {
      position: absolute;
      pointer-events: none;
    }
    .stage {
      inset: 0;
    }
    .art {
      inset: 0;
      width: 100%;
      height: 100%;
      overflow: visible;
      transform-origin: 50% 50%;
      will-change: transform;
    }
    .aura {
      inset: -50%;
      border-radius: 50%;
      background: radial-gradient(
        circle,
        color-mix(in srgb, ${unsafe(FACE_COLORS.gold)} 55%, transparent) 15%,
        color-mix(in srgb, ${unsafe(FACE_COLORS.goldMid)} 20%, transparent) 30%,
        transparent 50%
      );
      opacity: 0.3;
      will-change: opacity;
    }
    .aura.sad {
      background: radial-gradient(circle, color-mix(in srgb, ${unsafe(FACE_COLORS.sad)} 45%, transparent) 15%, transparent 48%);
    }
    .ring {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      overflow: visible;
    }
    /* Thinking: two comet arcs orbiting the orb (pure CSS rotation). */
    .swirl {
      inset: -15%;
      width: 130%;
      height: 130%;
      opacity: 0;
      transition: opacity 0.42s ease;
      animation: if-spin 2.57s linear infinite;
      animation-play-state: paused;
    }
    :host([data-small]) .swirl {
      inset: -9%;
      width: 118%;
      height: 118%;
    }
    :host([data-shown="thinking"]) .swirl,
    :host([data-shown="connecting"]) .swirl {
      opacity: 0.85;
      animation-play-state: running;
    }
    :host([data-shown="connecting"]) .swirl {
      opacity: 0.5;
      animation-duration: 4.4s;
    }
    @keyframes if-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .swirl {
        animation: none;
      }
    }
  `;

  @property({ type: Number, reflect: false }) size: number | undefined;
  @property({ type: String, reflect: true }) state: FaceState = "idle";
  @property({ type: Number }) level: number | undefined;
  @property({ type: Boolean, reflect: true }) muted = false;
  @property({ type: String }) label = "";
  /**
   * The "current" Infini (the streaming reply, a hero, the launcher): while
   * a chat reply is read aloud (TTS) an idle live face switches to speaking.
   */
  @property({ type: Boolean, reflect: true }) live = false;

  /** The state actually drawn (`state`, or speaking while TTS plays for a live face). */
  get shownState(): FaceState {
    const s = normalizeFaceState(this.state);
    return this.live && ttsPlaying && (s === "idle" || s === "thinking") ? "speaking" : s;
  }
  private drawnState: FaceState | null = null;

  // animation state
  private clock = 1.3; // start mid-cycle so the first blink isn't at a fixed moment
  private last = 0;
  private lastDraw = 0;
  private env = 0;
  private weights: FaceWeights = { idle: 1, listen: 0, think: 0, speak: 0, error: 0, connect: 0 };
  private from: FaceWeights = { ...this.weights };
  private target: FaceWeights = { ...this.weights };
  private tweenStart = -1;
  private onScreen = false;
  private measured = 0;
  private els: {
    art?: SVGSVGElement;
    body?: SVGPathElement;
    eyes?: SVGPathElement;
    mouth?: SVGPathElement;
    pl?: SVGCircleElement;
    pr?: SVGCircleElement;
    gl?: SVGCircleElement;
    gr?: SVGCircleElement;
    brows?: SVGGElement;
    tint?: SVGUseElement;
    aura?: HTMLElement;
    ring?: SVGCircleElement;
  } = {};

  /** Effective pixel size (attribute first, then the laid-out width). */
  get px(): number {
    return this.size && this.size > 0 ? this.size : this.measured || 32;
  }

  override connectedCallback() {
    super.connectedCallback();
    live.add(this);
    followTts();
    observe(this);
    this.applySize();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    live.delete(this);
    unobserve(this);
  }

  setOnScreen(v: boolean) {
    this.onScreen = v;
    if (v) this.draw();
  }

  setMeasured(w: number) {
    const was = this.px >= HERO_PX;
    this.measured = w;
    this.toggleAttribute("data-small", this.px < 48);
    if (was !== this.px >= HERO_PX) this.requestUpdate();
  }

  isAnimating(): boolean {
    if (!this.onScreen || !this.isConnected) return false;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
    return !reducedMotion() || this.tweenStart >= 0;
  }

  private applySize() {
    if (this.size && this.size > 0) {
      this.style.width = `${this.size}px`;
      this.style.height = `${this.size}px`;
    }
    this.toggleAttribute("data-small", this.px < 48);
  }

  override willUpdate(changed: Map<string, unknown>) {
    if (changed.has("size")) this.applySize();
    const shown = this.shownState;
    if (shown !== this.drawnState) {
      this.drawnState = shown;
      this.dataset.shown = shown;
      const on = STATE_TO_KEY[shown] ?? "idle";
      const next = Object.fromEntries(WEIGHT_KEYS.map((k) => [k, k === on ? 1 : 0])) as FaceWeights;
      if (reducedMotion() || !this.hasUpdated) {
        this.weights = { ...next };
        this.target = next;
        this.tweenStart = -1;
      } else {
        this.from = { ...this.weights };
        this.target = next;
        this.tweenStart = typeof performance !== "undefined" ? performance.now() : 0;
        schedule();
      }
    }
  }

  override updated() {
    const r = this.renderRoot as ShadowRoot;
    const q = <T extends Element>(s: string) => (r.querySelector(s) as T | null) ?? undefined;
    this.els = {
      art: q<SVGSVGElement>(".art"),
      body: q<SVGPathElement>("#b"),
      eyes: q<SVGPathElement>("#e"),
      mouth: q<SVGPathElement>(".mouth"),
      pl: q<SVGCircleElement>(".pl"),
      pr: q<SVGCircleElement>(".pr"),
      gl: q<SVGCircleElement>(".gl"),
      gr: q<SVGCircleElement>(".gr"),
      brows: q<SVGGElement>(".brows"),
      tint: q<SVGUseElement>(".tint"),
      aura: q<HTMLElement>(".aura"),
      ring: q<SVGCircleElement>(".ring circle"),
    };
    this.draw();
    schedule();
  }

  /** One scheduler tick: advance the clock / tween, redraw if due. */
  advance(now: number) {
    const dt = this.last ? Math.min(64, now - this.last) : 16;
    this.last = now;
    const motion = reducedMotion() ? 0 : 1;
    if (motion) this.clock += dt / 1000;
    if (this.tweenStart >= 0) {
      const p = Math.min(1, (now - this.tweenStart) / TRANSITION_MS);
      const e = easeInOutCubic(p);
      for (const k of WEIGHT_KEYS) this.weights[k] = this.from[k] + (this.target[k] - this.from[k]) * e;
      if (p >= 1) this.tweenStart = -1;
    }
    const audio = this.weights.listen + this.weights.speak > 0.001;
    let raw = 0;
    if (audio) {
      if (typeof this.level === "number" && Number.isFinite(this.level)) raw = this.level;
      else if (this.drawnState === "speaking") raw = syntheticSpeechLevel(this.clock);
    }
    this.env = motion ? envelopeStep(this.env, raw, dt, 40, 180) : raw;
    const every = faceFrameInterval(this.px);
    if (every && now - this.lastDraw < every && this.tweenStart < 0) return;
    this.lastDraw = now;
    this.draw();
  }

  /** Write one frame into the SVG (a handful of attribute sets). */
  draw() {
    const el = this.els;
    if (!el.body) return;
    const motion = reducedMotion() ? 0 : 1;
    const f = faceFrame(this.weights, this.clock, this.env, motion, 0, 0);
    const eyes = infinityEyes({ a: f.eyeA, height: f.eyeH, squash: f.blink, steps: this.px < 48 ? 28 : 40 });
    const pupilR = 6.6 * Math.max(0.15, eyes.openness) * f.pupil.grow;
    el.body.setAttribute("d", blobPath(this.clock, { wobble: f.wobble, energy: this.env }));
    el.eyes?.setAttribute("d", eyes.d);
    if (el.mouth) el.mouth.setAttribute("d", mouthShape(f.mouth));
    const set = (c: SVGCircleElement | undefined, x: number, y: number, r: number) => {
      if (!c) return;
      c.setAttribute("cx", x.toFixed(2));
      c.setAttribute("cy", y.toFixed(2));
      c.setAttribute("r", r.toFixed(2));
    };
    const { dx, dy } = f.pupil;
    set(el.pl, eyes.left.x + dx, eyes.left.y + 6 + dy, pupilR);
    set(el.pr, eyes.right.x + dx, eyes.right.y + 6 + dy, pupilR);
    set(el.gl, eyes.left.x + dx + 2.2, eyes.left.y + 3.8 + dy, pupilR * 0.34);
    set(el.gr, eyes.right.x + dx + 2.2, eyes.right.y + 3.8 + dy, pupilR * 0.34);
    el.brows?.setAttribute("opacity", f.brows.toFixed(3));
    el.tint?.setAttribute("opacity", f.tint.toFixed(3));
    if (el.art) {
      // floatY is in face units (160 per face box) → % of the box.
      const ty = (f.floatY / 160) * 100;
      el.art.style.transform = `translateY(${ty.toFixed(2)}%) scale(${f.sx.toFixed(4)}, ${f.sy.toFixed(4)})`;
    }
    if (el.aura) {
      el.aura.style.opacity = (f.glow * 0.9).toFixed(3);
      el.aura.style.transform = `scale(${(0.82 + 0.18 * this.env).toFixed(3)})`;
    }
    if (el.ring) {
      const show = f.ring.opacity > 0.004;
      el.ring.setAttribute("opacity", show ? f.ring.opacity.toFixed(3) : "0");
      if (show) {
        el.ring.setAttribute("r", (f.ring.r * (50 / 80)).toFixed(2));
        el.ring.setAttribute("stroke-width", (f.ring.width * 0.6).toFixed(2));
      }
    }
  }

  override render() {
    const hero = this.px >= HERO_PX;
    const deco = !this.label;
    return html`<div
      class="stage"
      role=${deco ? nothing : "img"}
      aria-label=${deco ? nothing : this.label}
      aria-hidden=${deco ? "true" : nothing}
      data-face-state=${this.muted ? "muted" : this.shownState}
    >
      ${hero
        ? html`<div class="aura ${this.shownState === "error" ? "sad" : ""}"></div>
            <svg class="ring" viewBox="0 0 100 100" aria-hidden="true">
              <circle cx="50" cy="50" r="47" fill="none" stroke=${FACE_COLORS.goldHi} opacity="0"></circle>
            </svg>`
        : nothing}
      ${swirlSvg}
      <svg class="art" viewBox="20 20 160 160" aria-hidden="true">${faceSvg(this.muted)}</svg>
    </div>`;
  }
}

/** Palette constants inside the css`` template. */
function unsafe(v: string) {
  return unsafeCSS(v);
}

const swirlSvg = html`<svg class="swirl" viewBox="0 0 208 208" aria-hidden="true">
  <defs>
    <linearGradient id="c" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color=${FACE_COLORS.goldHi} stop-opacity="0"></stop>
      <stop offset="1" stop-color=${FACE_COLORS.goldHi} stop-opacity="1"></stop>
    </linearGradient>
  </defs>
  <path d="M104 6 A98 98 0 0 1 202 104" stroke="url(#c)" stroke-width="3.2" stroke-linecap="round" fill="none"></path>
  <path d="M104 202 A98 98 0 0 1 6 104" stroke="url(#c)" stroke-width="2.2" stroke-linecap="round" fill="none" opacity="0.6"></path>
</svg>`;

/**
 * The face art — mirrors InfiniFace.js. Animated shapes are defined once
 * (#b body, #e eyes) and drawn through <use>, so each frame sets each path
 * only once however many layers reuse it.
 */
function faceSvg(muted: boolean) {
  const C = FACE_COLORS;
  return svg`
    <defs>
      <radialGradient id="body" cx="36%" cy="28%" r="80%">
        <stop offset="0" stop-color="#fff6d6"></stop>
        <stop offset="0.16" stop-color=${C.goldHi}></stop>
        <stop offset="0.42" stop-color=${C.gold}></stop>
        <stop offset="0.76" stop-color=${C.goldMid}></stop>
        <stop offset="1" stop-color="#5e3a0c"></stop>
      </radialGradient>
      <radialGradient id="inner" cx="50%" cy="44%" r="54%">
        <stop offset="0.72" stop-color="#3a2204" stop-opacity="0"></stop>
        <stop offset="1" stop-color="#2a1702" stop-opacity="0.6"></stop>
      </radialGradient>
      <linearGradient id="rim" x1="0.15" y1="0.05" x2="0.85" y2="0.95">
        <stop offset="0" stop-color="#fff8e1" stop-opacity="0.95"></stop>
        <stop offset="0.4" stop-color="#fff8e1" stop-opacity="0"></stop>
        <stop offset="0.75" stop-color="#8fe1ff" stop-opacity="0"></stop>
        <stop offset="1" stop-color="#8fe1ff" stop-opacity="0.55"></stop>
      </linearGradient>
      <linearGradient id="visor" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#2a1f0e"></stop>
        <stop offset="0.5" stop-color=${C.visor}></stop>
        <stop offset="1" stop-color="#010101"></stop>
      </linearGradient>
      <linearGradient id="visorEdge" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fbe6a2" stop-opacity="0.75"></stop>
        <stop offset="0.5" stop-color="#fbe6a2" stop-opacity="0.15"></stop>
        <stop offset="1" stop-color="#fbe6a2" stop-opacity="0.5"></stop>
      </linearGradient>
      <radialGradient id="eyeGlow" cx="50%" cy="55%" r="50%">
        <stop offset="0" stop-color=${C.feature} stop-opacity="0.22"></stop>
        <stop offset="1" stop-color=${C.feature} stop-opacity="0"></stop>
      </radialGradient>
      <linearGradient id="shine" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#ffffff" stop-opacity="0.75"></stop>
        <stop offset="1" stop-color="#ffffff" stop-opacity="0"></stop>
      </linearGradient>
      <clipPath id="orbClip"><circle cx="100" cy="100" r="72"></circle></clipPath>
      <linearGradient id="stroke" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color=${C.featureHot}></stop>
        <stop offset="1" stop-color=${C.feature}></stop>
      </linearGradient>
      <path id="b" d="M100 26 A74 74 0 1 1 99.9 26 Z"></path>
      <path id="e" d=""></path>
    </defs>

    <use href="#b" fill="url(#body)"></use>
    <use href="#b" fill="url(#inner)"></use>
    <g stroke=${C.goldDeep} stroke-width="1.4" fill="none" opacity="0.36" clip-path="url(#orbClip)">
      <path d="M42 66 Q100 50 158 66"></path>
      <path d="M100 27 L100 58"></path>
      <path d="M66 34 Q74 52 72 62 M134 34 Q126 52 128 62"></path>
      <path d="M44 150 Q100 168 156 150"></path>
      <path d="M100 154 L100 174"></path>
    </g>
    <use href="#b" fill="none" stroke="url(#rim)" stroke-width="2.2"></use>
    <ellipse cx="72" cy="50" rx="32" ry="16" fill="url(#shine)" transform="rotate(-26 72 50)" opacity="0.85"></ellipse>
    <ellipse cx="60" cy="58" rx="6" ry="3.2" fill="#ffffff" opacity="0.85" transform="rotate(-30 60 58)"></ellipse>
    <ellipse cx="140" cy="160" rx="22" ry="6" fill="#fff1c4" opacity="0.14" transform="rotate(-24 140 160)"></ellipse>
    <use class="tint" href="#b" fill=${C.sad} opacity="0"></use>

    <ellipse cx="100" cy="108" rx="60" ry="42" fill="url(#visor)" stroke="url(#visorEdge)" stroke-width="1.4"></ellipse>
    <ellipse cx="100" cy="100" rx="52" ry="30" fill="url(#eyeGlow)"></ellipse>
    <path d="M52 96 Q100 70 148 96 Q100 80 52 96 Z" fill="#ffffff" opacity="0.07"></path>

    <g transform="translate(0 6)">
      <use href="#e" stroke=${C.feature} stroke-width="10" stroke-linejoin="round" fill="none" opacity="0.16"></use>
      <use href="#e" stroke="url(#stroke)" stroke-width="4.4" stroke-linejoin="round" fill="none"></use>
    </g>
    <circle class="pl" cx="72.7" cy="98" r="6.6" fill=${C.featureHot}></circle>
    <circle class="pr" cx="127.3" cy="98" r="6.6" fill=${C.featureHot}></circle>
    <circle class="gl" cx="74.9" cy="95.8" r="2.2" fill="#ffffff" opacity="0.95"></circle>
    <circle class="gr" cx="129.5" cy="95.8" r="2.2" fill="#ffffff" opacity="0.95"></circle>

    <g class="brows" stroke=${C.sad} stroke-width="3" stroke-linecap="round" opacity="0">
      <path d="M64 73 L81 67"></path>
      <path d="M136 73 L119 67"></path>
    </g>

    ${muted
      ? svg`<g class="sealed">
          <path d="M85 129 H115" stroke=${C.feature} stroke-width="3.4" stroke-linecap="round"></path>
          <path d="M90 125.5 V132.5 M100 125.5 V132.5 M110 125.5 V132.5" stroke=${C.feature} stroke-width="2" stroke-linecap="round" opacity="0.8"></path>
        </g>`
      : svg`<path class="mouth" d="M85 128.2 Q100 135.2 115 128.2 Q100 135.2 85 128.2 Z" stroke=${C.feature} stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" fill="#2a1a05"></path>`}
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "infini-face": InfiniFace;
  }
}
