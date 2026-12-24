/**
 * <ib-jet-layer> — Jet on screen: the character (jet-character), its flight
 * (curved paths, banking, thrust boost, landing beside targets and following
 * them on scroll/resize), a light canvas particle trail, idle reactions
 * (blink, wave, hover bob) and the speech bubble / mini chat.
 *
 * Mounted once on <html> (outside the zoomed body) by jet/index.ts. The root
 * never takes pointer events — only Jet and its bubble do — so the app
 * underneath keeps working.
 */

import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, state } from "lit/decorators.js";
import { icons } from "../icons";
import { ensureGuideLayer, guideController } from "../guide/index";
import { sameChatSession } from "../user-input/store";
import { VIDEO_STATE_EVENT, effectiveVoice, installVideoWatch, lessonVideoPlaying, setVoiceChoice, voiceChoice } from "./jet-voice";
import { parseProgress } from "../learn-content/jet-live";
import { deepQueryAll, isVisible } from "../../learn/guided/resolve-target";
import type { ActiveHighlight, GuideState } from "../guide/runner";
import type { RevealPlan } from "../../../../src/ui-targets/types.js";
import { speakText, stopTTS } from "../controllers/tts";
import { speakInBrowser } from "../lib/browser-tts";
import { startVoiceCall } from "../views/voice-robovoice/console-state";
import { extractText } from "../chat/message-extract";
import { jetCharacterStyles, jetSvg, type JetMood } from "./jet-character";
import { currentStep, initialJetState, isLastStep, jetReduce, type JetEvent, type JetState, type JetStep } from "./jet-machine";
import {
  bubbleSpot,
  dockSpot,
  flightDuration,
  flightPath,
  flightPoint,
  follow,
  isMobile,
  jetSize,
  landingSpot,
  onScreen,
  type FlightPath,
  type Pt,
  type Rect,
} from "./jet-geometry";
import { agentPrompt, askHelp, doItForMe, jetSessionKey, liveDiagnosis, needsLiveState, resolvePlan, sendToAgent, type JetAnswer, type RequestFn, type RevealPlanLike } from "./jet-brain";
import { buildLessonPrompt, lessonHeadline, lessonJetSteps, type LessonContext } from "./jet-lesson";
import { loadJetPrefs, saveJetPrefs, type JetHost, type JetLayerApi, type JetPrefs } from "./index";

type Msg = { id: number; who: "jet" | "you"; text: string; pending?: boolean; breadcrumb?: string };
type Particle = { x: number; y: number; vx: number; vy: number; life: number; max: number; r: number; hue: number };

const SUGGESTIONS = ["Give me a quick tour", "Where do I add an API key?", "How do agents work?", "Connect Telegram"];
/**
 * Quick tour stops. Each lists selectors for Simple AND Advanced layouts (the
 * first visible one wins) plus a registry fallback, so the tour always flies
 * between real, on-screen features whatever the mode / width.
 */
const TOUR: Array<{ sels: string[]; fallback?: string; title: string; text: string }> = [
  { sels: ['[data-testid="simple-new-chat"]', '[data-cb-item="chat"]', '[data-testid="mnav-new-chat"]'], title: "Chat", text: "Start a chat with your agent here. It can use tools, browse the web and run coders for you." },
  { sels: ['[data-testid="agent-contacts"]', '[data-cb-item="live"]', '[data-mnav-tab="mesh"]'], fallback: "id:page:agents", title: "Agents", text: "Your AI team. Give each agent a brain, tools and a job, then talk to any of them." },
  { sels: ['[data-ib-target="control:topbar/mega-nav"]'], title: "Panels & modes", text: "Open the agent sidebar, activity, approvals and notifications, or try hand control and holo mode." },
  { sels: ['[data-cb-item="learn"]', '[data-testid="simple-explore"]', '[data-mnav-tab="more"]'], fallback: "id:page:learn", title: "Learn & explore", text: "Short guided lessons and extra powers. Hit Do it with InfiniBot on any lesson and I'll fly you through it." },
  { sels: ['[data-testid="mode-advanced"]'], fallback: "id:page:apikeys", title: "Simple or Advanced", text: "Switch to Advanced any time to see every page, plugin and setting." },
];

function reducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function vp() {
  return { width: window.innerWidth, height: window.innerHeight };
}

function rectOf(el: Element | null | undefined): Rect | null {
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

@customElement("ib-jet-layer")
export class IbJetLayer extends LitElement implements JetLayerApi {
  @state() private s: JetState = initialJetState(false);
  @state() private panel = false;
  @state() private prefs: JetPrefs = loadJetPrefs();
  @state() private msgs: Msg[] = [];
  @state() private busy = false;
  @state() private input = "";
  @state() private lessonCtx: LessonContext | null = null;
  /** Inside the Learn Build Companion (its panel hosts the chat). */
  private embedded = false;
  @state() private briefOpen = false;
  @state() private answer: JetAnswer | null = null;
  @state() private bubbleBox: { left: number; top: number; sheet: boolean; side: string } | null = null;
  @state() private docked = false;
  @state() private speaking = false;

  private host_: JetHost | null = null;
  private pos: Pt = { x: -200, y: -200 };
  private bank = 0;
  private thrust = 0.3;
  private flight: { path: FlightPath; start: number; dur: number } | null = null;
  private targetEl: Element | null = null;
  private pointing: "left" | "right" | null = null;
  private particles: Particle[] = [];
  private raf = 0;
  private lastFrame = 0;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private dpr = 1;
  private unsubGuide: (() => void) | null = null;
  private pendingHighlight = false;
  @state() private expanded = new Set<number>();
  private blinkTimer = 0;
  private idleTimer = 0;
  private moodTimer = 0;
  private msgSeq = 0;
  private agentRun: { runId: string | null; msgId: number } | null = null;
  private mood: JetMood = "idle";
  private onResize = () => {
    this.sizeCanvas();
    this.kick();
  };
  private onScroll = () => this.kick();
  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.panel && !guideController()?.state.highlight) {
      this.panel = false;
      this.kick();
    }
  };

  static override styles = [
    jetCharacterStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        pointer-events: none;
        z-index: 2147483100;
        font-family: var(--font-sans, Inter, system-ui, sans-serif);
        --jet-gold: #f0c766;
        --jet-gold-2: #b8862f;
        --jet-ink: #f6f0e1;
        --jet-dim: #a99f88;
        --jet-glass: rgba(14, 12, 10, 0.9);
      }
      :host([hidden-jet]) {
        display: none;
      }
      /* A modal dialog (secret request, approvals, confirms) owns the screen: Jet steps aside. */
      :host([under-modal]) {
        visibility: hidden;
      }
      canvas.trail {
        position: fixed;
        inset: 0;
        width: 100vw;
        height: 100vh;
        pointer-events: none;
      }
      .jet-bot {
        position: fixed;
        left: 0;
        top: 0;
        width: var(--jet-size, 76px);
        height: var(--jet-size, 76px);
        pointer-events: auto;
        cursor: pointer;
        border: 0;
        padding: 0;
        background: none;
        will-change: transform;
        -webkit-tap-highlight-color: transparent;
        transition: width 240ms ease, height 240ms ease;
      }
      .jet-bot:focus-visible {
        outline: 2px solid var(--jet-gold);
        outline-offset: 4px;
        border-radius: 50%;
      }
      .jet-bot .halo {
        position: absolute;
        inset: 12% 8% 4%;
        border-radius: 50%;
        background: radial-gradient(closest-side, rgba(240, 199, 102, 0.22), transparent);
        filter: blur(6px);
        pointer-events: none;
      }
      :host([data-speaking]) .mouth {
        animation: jet-talk 0.18s ease-in-out infinite alternate;
        transform-box: fill-box;
        transform-origin: 50% 50%;
      }
      @keyframes jet-talk {
        from { transform: scaleY(0.6); }
        to { transform: scaleY(1.6); }
      }

      /* ── bubble ───────────────────────────────────────────── */
      .bubble {
        position: fixed;
        width: min(360px, calc(100vw - 16px));
        max-height: min(70vh, 560px);
        display: flex;
        flex-direction: column;
        pointer-events: auto;
        color: var(--jet-ink);
        background:
          linear-gradient(180deg, rgba(240, 199, 102, 0.07), rgba(240, 199, 102, 0) 38%),
          var(--jet-glass);
        backdrop-filter: blur(18px) saturate(1.2);
        -webkit-backdrop-filter: blur(18px) saturate(1.2);
        border: 1px solid rgba(240, 199, 102, 0.32);
        border-radius: 20px;
        box-shadow:
          0 24px 60px rgba(0, 0, 0, 0.55),
          0 0 0 1px rgba(0, 0, 0, 0.4),
          inset 0 1px 0 rgba(255, 241, 196, 0.12);
        animation: jet-pop 220ms cubic-bezier(0.2, 1.2, 0.4, 1);
        transform-origin: var(--origin, 0 100%);
        overflow: hidden;
      }
      .bubble.sheet {
        width: calc(100vw - 16px);
        max-height: 52vh;
      }
      @keyframes jet-pop {
        from { opacity: 0; transform: scale(0.92) translateY(6px); }
        to { opacity: 1; transform: none; }
      }
      @media (prefers-reduced-motion: reduce) {
        .bubble { animation: none; }
      }
      .head {
        position: relative;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 12px 12px 11px 12px;
        background: linear-gradient(180deg, rgba(240, 199, 102, 0.08), transparent);
      }
      /* gradient hairline under the header */
      .head::after {
        content: "";
        position: absolute;
        left: 12px;
        right: 12px;
        bottom: 0;
        height: 1px;
        background: linear-gradient(90deg, transparent, rgba(240, 199, 102, 0.55), transparent);
      }
      .avatar {
        position: relative;
        flex: 0 0 auto;
        width: 40px;
        height: 40px;
        border-radius: 13px;
        display: grid;
        place-items: center;
        background: radial-gradient(circle at 50% 35%, rgba(240, 199, 102, 0.22), rgba(20, 18, 14, 0.9) 70%);
        box-shadow: inset 0 0 0 1px rgba(240, 199, 102, 0.4), 0 4px 14px rgba(0, 0, 0, 0.45);
      }
      .avatar svg {
        width: 32px;
        height: 32px;
      }
      .avatar .dot {
        position: absolute;
        right: -2px;
        bottom: -2px;
        width: 11px;
        height: 11px;
        border-radius: 50%;
        background: #4ade80;
        box-shadow: 0 0 0 2px #0e0c0a, 0 0 8px rgba(74, 222, 128, 0.7);
      }
      .avatar[data-state="busy"] .dot,
      .avatar[data-state="speaking"] .dot {
        background: #f0c766;
        box-shadow: 0 0 0 2px #0e0c0a, 0 0 10px rgba(240, 199, 102, 0.9);
        animation: jet-dot-pulse 0.9s ease-in-out infinite;
      }
      .avatar[data-state="voice"] .dot {
        background: #f0c766;
      }
      @keyframes jet-dot-pulse {
        50% { transform: scale(1.3); }
      }
      @media (prefers-reduced-motion: reduce) {
        .avatar .dot { animation: none !important; }
      }
      .who {
        flex: 1;
        min-width: 0;
      }
      .name {
        font-weight: 800;
        font-size: 15.5px;
        letter-spacing: 0.02em;
        background: linear-gradient(90deg, #fff1c4, #f0c766 50%, #d9a441);
        -webkit-background-clip: text;
        background-clip: text;
        color: transparent;
      }
      .sub {
        font-size: 12px;
        color: #c9bfa6;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .tools {
        display: flex;
        gap: 4px;
      }
      .ib {
        display: inline-grid;
        place-items: center;
        width: 32px;
        height: 32px;
        border-radius: 10px;
        border: 1px solid transparent;
        background: transparent;
        color: #c9bfa6;
        cursor: pointer;
        padding: 0;
        transition: background 140ms, color 140ms, border-color 140ms;
      }
      .ib:hover {
        color: var(--jet-ink);
        background: rgba(255, 255, 255, 0.06);
        border-color: rgba(240, 199, 102, 0.3);
      }
      .ib.send {
        border-color: rgba(240, 199, 102, 0.3);
        background: rgba(240, 199, 102, 0.08);
        color: #f5d27e;
      }
      .ib[aria-pressed="true"] {
        color: #17130b;
        background: linear-gradient(180deg, #ffe7a3, #e2b04f);
        border-color: #f5d27e;
      }
      .ib:focus-visible,
      .btn:focus-visible,
      .chip:focus-visible,
      .link:focus-visible,
      .guide-row:focus-visible,
      input:focus-visible {
        outline: 2px solid var(--jet-gold);
        outline-offset: 2px;
      }
      .body > * {
        flex-shrink: 0;
      }
      .body {
        position: relative;
        -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 12px);
        mask-image: linear-gradient(to bottom, transparent 0, #000 12px);
        padding: 12px 14px;
        overflow: auto;
        display: flex;
        flex-direction: column;
        gap: 10px;
        min-height: 0;
        flex: 1;
      }
      .msg {
        font-size: 13.5px;
        line-height: 1.5;
        max-width: 92%;
        padding: 8px 11px;
        border-radius: 14px;
        white-space: pre-wrap;
        word-wrap: break-word;
      }
      .msg.jet {
        align-self: flex-start;
        background: rgba(255, 255, 255, 0.055);
        border-top-left-radius: 4px;
      }
      .msg.clamp {
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        cursor: pointer;
      }
      .msg.you {
        align-self: flex-end;
        color: #17130b;
        background: linear-gradient(180deg, #ffe7a3, #e8b955);
        border-top-right-radius: 4px;
      }
      .msg .crumb {
        display: block;
        margin-top: 6px;
        font-size: 11.5px;
        color: var(--jet-gold);
      }
      .dots {
        display: inline-flex;
        gap: 4px;
      }
      .dots i {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--jet-gold);
        opacity: 0.4;
        animation: jet-dot 1s infinite;
      }
      .dots i:nth-child(2) { animation-delay: 0.15s; }
      .dots i:nth-child(3) { animation-delay: 0.3s; }
      @keyframes jet-dot {
        50% { opacity: 1; transform: translateY(-2px); }
      }
      .card {
        border-radius: 14px;
        padding: 12px 13px;
        background: linear-gradient(180deg, rgba(240, 199, 102, 0.13), rgba(240, 199, 102, 0.04));
        border: 1px solid rgba(240, 199, 102, 0.36);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 241, 196, 0.1);
      }
      .card .k {
        font-size: 10.5px;
        letter-spacing: 0.12em;
        text-transform: uppercase;
        color: var(--jet-gold);
        font-weight: 700;
      }
      .card h4 {
        margin: 3px 0 4px;
        font-size: 14px;
        font-weight: 650;
      }
      .card p {
        margin: 0;
        font-size: 13px;
        line-height: 1.5;
        color: #e9e1cc;
      }
      .card .crumb {
        margin-top: 6px;
        font-size: 11.5px;
        color: var(--jet-gold);
      }
      .prog {
        display: flex;
        gap: 4px;
        margin: 8px 0 2px;
      }
      .prog span {
        flex: 1;
        height: 3px;
        border-radius: 2px;
        background: rgba(255, 255, 255, 0.1);
      }
      .prog span.on {
        background: linear-gradient(90deg, #ffe7a3, #e2b04f);
      }
      .row {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        margin-top: 9px;
        align-items: center;
      }
      .btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 32px;
        padding: 0 12px;
        border-radius: 10px;
        font: inherit;
        font-size: 12.5px;
        font-weight: 600;
        color: var(--jet-ink);
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(240, 199, 102, 0.22);
        cursor: pointer;
      }
      .btn:hover {
        border-color: rgba(240, 199, 102, 0.5);
      }
      .btn.gold {
        color: #17130b;
        background: linear-gradient(180deg, #ffe7a3, #e2b04f);
        border-color: #f5d27e;
        box-shadow: 0 6px 18px rgba(226, 176, 79, 0.25);
      }
      .btn[disabled] {
        color: #bdb39a;
        background: transparent;
        border-color: rgba(240, 199, 102, 0.14);
        box-shadow: none;
        cursor: default;
      }
      .btn.ghost {
        background: transparent;
        color: #f5d27e;
        border-color: rgba(240, 199, 102, 0.38);
      }
      .card .meta {
        margin-top: 6px;
        font-size: 12px;
        color: #c9bfa6;
      }
      .links {
        display: flex;
        gap: 14px;
        margin-top: 8px;
      }
      .link {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 4px 0;
        border: 0;
        background: none;
        font: inherit;
        font-size: 12.5px;
        color: #e9cf8a;
        cursor: pointer;
        text-decoration: underline;
        text-decoration-color: rgba(240, 199, 102, 0.35);
        text-underline-offset: 3px;
      }
      .link:hover {
        color: #fff1c4;
      }
      .link svg {
        width: 14px;
        height: 14px;
      }
      .guide-row {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        margin-top: 10px;
        padding: 9px 10px;
        text-align: left;
        font: inherit;
        color: var(--jet-ink);
        background: rgba(0, 0, 0, 0.25);
        border: 1px solid rgba(240, 199, 102, 0.22);
        border-radius: 12px;
        cursor: pointer;
      }
      .guide-row:hover {
        border-color: rgba(240, 199, 102, 0.5);
      }
      .guide-row .gi {
        display: grid;
        place-items: center;
        width: 28px;
        height: 28px;
        flex: 0 0 auto;
        border-radius: 9px;
        color: #17130b;
        background: linear-gradient(180deg, #ffe7a3, #e2b04f);
      }
      .guide-row .gt {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      .guide-row b {
        font-size: 12.5px;
        font-weight: 650;
      }
      .guide-row small {
        font-size: 11.5px;
        color: #c9bfa6;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .guide-row svg {
        width: 15px;
        height: 15px;
      }
      .spacer {
        flex: 1;
      }
      .brief {
        margin-top: 10px;
        padding: 11px 12px;
        border-radius: 12px;
        background: rgba(0, 0, 0, 0.28);
        border: 1px solid rgba(240, 199, 102, 0.2);
      }
      .brief .bt {
        margin-top: 3px;
        font-size: 13px;
        font-weight: 650;
      }
      .brief .bg {
        margin: 3px 0 8px;
        font-size: 12.5px;
        color: #d9cfb6;
      }
      .bsteps {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .bsteps li {
        display: flex;
        align-items: center;
        gap: 9px;
        font-size: 12.5px;
      }
      .bsteps .bn {
        flex: 0 0 auto;
        display: grid;
        place-items: center;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        font-size: 11px;
        font-weight: 700;
        color: #d9cfb6;
        border: 1px solid rgba(240, 199, 102, 0.3);
      }
      .bsteps .bn svg {
        width: 12px;
        height: 12px;
      }
      .bsteps li.now .bn {
        color: #17130b;
        background: linear-gradient(180deg, #ffe7a3, #e2b04f);
        border-color: #f5d27e;
      }
      .bsteps li.done .bn {
        color: #4ade80;
        border-color: rgba(74, 222, 128, 0.5);
      }
      .bsteps .bx {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      .bsteps .bx b {
        font-weight: 550;
      }
      .bsteps li.todo .bx b {
        color: #c9bfa6;
      }
      .bsteps small {
        font-size: 11px;
        color: #e9cf8a;
      }
      .bsteps .bs {
        font-size: 10.5px;
        letter-spacing: 0.1em;
        text-transform: uppercase;
        color: var(--jet-gold);
        font-weight: 700;
      }
      .brief .bnote {
        margin: 9px 0 0;
        font-size: 11.5px;
        color: #c9bfa6;
      }
      pre.brief {
        margin: 8px 0 0;
        max-height: 160px;
        overflow: auto;
        font-size: 11px;
        line-height: 1.45;
        white-space: pre-wrap;
        color: #d8cfb7;
        background: rgba(0, 0, 0, 0.35);
        border: 1px solid rgba(240, 199, 102, 0.14);
        border-radius: 10px;
        padding: 8px 10px;
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .chip {
        font: inherit;
        font-size: 12px;
        padding: 7px 11px;
        border-radius: 12px;
        color: var(--jet-ink);
        background: rgba(255, 255, 255, 0.04);
        border: 1px solid rgba(240, 199, 102, 0.24);
        cursor: pointer;
      }
      .chip:hover {
        border-color: rgba(240, 199, 102, 0.55);
      }
      form.ask {
        display: flex;
        gap: 6px;
        padding: 10px 12px 12px;
        border-top: 1px solid rgba(240, 199, 102, 0.14);
      }
      form.ask input {
        flex: 1;
        min-width: 0;
        height: 36px;
        border-radius: 11px;
        border: 1px solid rgba(240, 199, 102, 0.22);
        background: rgba(0, 0, 0, 0.35);
        color: var(--jet-ink);
        font: inherit;
        font-size: 13px;
        padding: 0 12px;
      }
      form.ask input::placeholder {
        color: #a39a84;
      }
      .send {
        width: 36px;
        height: 36px;
        border-radius: 11px;
      }
      .voice-note {
        font-size: 11.5px;
        color: var(--jet-gold);
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .live-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #4ade80;
        box-shadow: 0 0 8px #4ade80;
      }
      /* Phones: every control is a 44px hit target. */
      @media (max-width: 640px) {
        .tools { gap: 2px; }
        .ib { width: 44px; height: 44px; border-radius: 12px; }
        .avatar { width: 36px; height: 36px; }
        .avatar svg { width: 28px; height: 28px; }
        .btn { height: 44px; padding: 0 14px; font-size: 13px; }
        .chip { min-height: 44px; padding: 0 13px; font-size: 13px; }
        .link { min-height: 44px; }
        .guide-row { min-height: 52px; }
        form.ask input { height: 44px; font-size: 16px; }
        .send { width: 44px; height: 44px; }
        .head { padding: 8px 8px 8px 10px; }
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
      }
    `,
  ];

  // ── lifecycle ─────────────────────────────────────────────────────────────

  private onVideoState = (e: Event) => {
    // A lesson video just started: cut Jet off unless the user chose voice on by hand.
    if ((e as CustomEvent<{ playing?: boolean }>).detail?.playing && voiceChoice() !== true) {
      stopTTS("jet");
      this.speaking = false;
      this.toggleAttribute("data-speaking", false);
    }
    this.requestUpdate();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    installVideoWatch();
    window.addEventListener(VIDEO_STATE_EVENT, this.onVideoState);
    window.addEventListener("resize", this.onResize);
    window.addEventListener("scroll", this.onScroll, true);
    window.addEventListener("keydown", this.onKey);
    this.toggleAttribute("hidden-jet", true);
    this.scheduleBlink();
    this.modalTimer = window.setInterval(this.checkModal, 700);
  }

  private modalTimer = 0;
  // (a dialog that holds Jet's own target is the thing being explained — stay visible)
  /** Hide while any other modal dialog is open so Jet never sits over (or blocks) it. */
  private checkModal = (): void => {
    if (this.hasAttribute("hidden-jet")) return;
    const open = deepQueryAll('[aria-modal="true"], dialog[open]').some(
      (el) => !this.contains(el) && !this.shadowRoot?.contains(el) && !holds(el, this.targetEl) && isVisible(el),
    );
    if (open !== this.hasAttribute("under-modal")) this.toggleAttribute("under-modal", open);
  };

  override disconnectedCallback(): void {
    window.removeEventListener(VIDEO_STATE_EVENT, this.onVideoState);
    super.disconnectedCallback();
    window.removeEventListener("resize", this.onResize);
    window.removeEventListener("scroll", this.onScroll, true);
    window.removeEventListener("keydown", this.onKey);
    this.unsubGuide?.();
    cancelAnimationFrame(this.raf);
    clearInterval(this.modalTimer);
    clearTimeout(this.blinkTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.moodTimer);
  }

  protected override firstUpdated(): void {
    this.sizeCanvas();
  }

  protected override updated(c: PropertyValues): void {
    if (c.has("msgs") || c.has("busy") || c.has("lessonCtx")) {
      // The Learn Build Companion mirrors Jet's chat (learn-jet-results-1221).
      window.dispatchEvent(new CustomEvent("infinibot:jet-messages", {
        detail: {
          busy: this.busy,
          lesson: this.lessonCtx ? { lessonId: this.lessonCtx.lessonId, step: this.s.index } : null,
          messages: this.msgs.filter((m) => !m.pending || m.text).map((m) => ({ who: m.who, text: m.text, pending: !!m.pending })),
        },
      }));
    }
    this.placeBubble();
    if (c.has("msgs") || c.has("s") || c.has("lessonCtx")) {
      const b = this.renderRoot.querySelector<HTMLElement>(".body");
      if (b) {
        // Show the newest block from its top (a step/lesson card if there is one), never cut mid-line.
        const card = b.querySelector<HTMLElement>(".card");
        const msgs = b.querySelectorAll<HTMLElement>(".msg");
        const lastBlock = card ?? msgs[msgs.length - 1] ?? null;
        b.scrollTop = lastBlock ? Math.max(0, Math.min(b.scrollHeight, lastBlock.offsetTop - 10)) : b.scrollHeight;
      }
    }
  }

  // ── public API (JetLayerApi) ──────────────────────────────────────────────

  setHost(h: JetHost): void {
    this.host_ = h;
    this.attachGuide();
  }

  summon(opts: { openPanel?: boolean; greet?: boolean } = {}): void {
    this.attachGuide();
    const wasHidden = this.s.status === "hidden";
    this.dispatch({ type: "summon" });
    this.toggleAttribute("hidden-jet", false);
    this.prefs = loadJetPrefs();
    if (wasHidden) {
      // Take off from the bar's Jet button (or the top-right corner) to the dock.
      // Take off from whichever Jet button is on screen (control bar, Simple sidebar, phone header).
      const btn = deepQueryAll('[data-cb-item="jet"]').find(isVisible) ?? null;
      const r = rectOf(btn);
      const size = jetSize(vp());
      this.pos = r && r.width ? { x: r.left + r.width / 2 - size / 2, y: r.top + r.height } : { x: vp().width - size - 20, y: -size };
      this.flyToPoint(this.homeSpot(), () => this.react("wave", 1400));
    }
    if (opts.openPanel) this.panel = true;
    if (opts.greet && !this.msgs.length) this.say("Hi, I'm Jet! Ask me anything about InfiniBot. I can fly you to any feature and explain it step by step.", { speak: false });
    if (opts.openPanel && this.prefs.voice) this.startVoice();
    this.kick();
  }

  dismiss(): void {
    stopTTS("jet");
    this.dispatch({ type: "dismiss" });
    this.panel = false;
    this.answer = null;
    this.lessonCtx = null;
    if (guideController()?.state.highlight?.agent.via === "jet") guideController()?.clear();
    this.targetEl = null;
    this.flight = null;
    this.particles = [];
    this.toggleAttribute("hidden-jet", true);
  }

  async ask(question: string): Promise<void> {
    const q = question.trim();
    if (!q) return;
    if (this.s.status === "hidden") this.summon({ openPanel: !this.embedded, greet: false });
    this.panel = !this.embedded;
    this.push({ who: "you", text: q });
    if (/^(give me a )?(quick )?tour\b|^show me around/i.test(q)) {
      this.startTour();
      return;
    }
    const req = this.req();
    if (!req) {
      this.say(this.lessonCtx?.result
        ? `I build this with you inside your InfiniBot workspace. Open this lesson there and I'll make ${this.lessonCtx.result.title.replace(/^Your /, "your ")} with you.`
        : "I'm not connected to InfiniBot yet. Give me a second and try again.");
      return;
    }
    if (this.lessonCtx?.result) {
      // A Learn build: Jet is the builder. Straight to the agent with the full packet.
      await this.askAgent(buildLessonPrompt(this.lessonCtx, q));
      return;
    }
    this.busy = true;
    this.setMood("think");
    const pending = this.push({ who: "jet", text: "", pending: true });
    // Fly early: the registry finds the place in ~1 s while the expert answer loads.
    let helpDone = false;
    void resolvePlan(req, `q:${q}`).then((plan) => {
      if (!plan || helpDone || !plan.selectors.length) return;
      void this.present(plan, { title: plan.title, text: `Here's ${plan.title}. Getting the details…`, target: `id:${plan.targetId}` });
    });
    try {
      const prev = [...this.msgs].reverse().find((m) => m.who === "jet" && !m.pending)?.text;
      const a = await askHelp(req, q, prev);
      helpDone = true;
      if (a.weak) {
        this.drop(pending);
        await this.askAgent(this.lessonCtx ? buildLessonPrompt(this.lessonCtx, q) : agentPrompt(q, this.screen()));
        return;
      }
      this.answer = a;
      this.replace(pending, { text: a.text, breadcrumb: a.breadcrumb });
      this.speak(a.text);
      if (needsLiveState(q)) {
        // Live facts about THEIR setup arrive a bit later; say them when they do.
        void liveDiagnosis(req, q)
          .then((lines) => {
            if (lines.length) this.say(`Live check: ${lines.join(" ")}`);
          })
          .catch(() => undefined);
      }
      if (a.steps.length) {
        this.dispatch({ type: "explain", steps: a.steps });
        await this.goToStep(0);
      } else {
        this.setMood("happy", 1600);
      }
    } catch (e) {
      this.drop(pending);
      await this.askAgent(agentPrompt(q, this.screen())).catch(() => this.say(`Hmm, I couldn't reach InfiniBot (${String((e as Error)?.message ?? e).slice(0, 80)}).`));
    } finally {
      this.busy = false;
    }
  }

  async lesson(ctx: LessonContext): Promise<void> {
    if (this.s.status === "hidden") this.summon({ openPanel: !this.embedded, greet: false });
    this.panel = !this.embedded;
    this.lessonCtx = ctx;
    this.briefOpen = false;
    this.answer = null;
    const steps = lessonJetSteps(ctx);
    if (ctx.opener) {
      // Learn course lesson (learn-jet-results-1221): one specific next action from the
      // context packet. The lesson action already opened the tool; Jet stays with the user.
      this.say(ctx.opener);
      this.dispatch({ type: "explain", steps, index: ctx.stepIndex });
      this.flyToPoint(this.homeSpot());
      return;
    }
    this.say(`Let's do "${ctx.lesson}" together. I'll fly you to each spot, or tap Do it for me and I'll run it with you.`);
    this.dispatch({ type: "explain", steps, index: ctx.stepIndex });
    await this.goToStep(ctx.stepIndex);
  }

  syncLessonStep(lessonId: string, index: number, doneIds: string[]): void {
    const c = this.lessonCtx;
    if (!c || c.lessonId !== lessonId) return;
    const stepIndex = Math.max(0, Math.min(c.steps.length - 1, index));
    if (stepIndex === c.stepIndex && doneIds.length === c.completedStepIds.length) return;
    this.lessonCtx = { ...c, stepIndex, completedStepIds: doneIds.filter((id) => c.steps.some((s) => s.id === id)) };
    if (this.s.steps.length && this.s.index !== stepIndex) this.dispatch({ type: "explain", steps: this.s.steps, index: stepIndex });
  }

  /** Embedded in the Learn Build Companion: its panel shows Jet's chat, so Jet's own bubble stays closed. */
  setEmbedded(on: boolean): void {
    this.embedded = on;
    if (on) this.panel = false;
  }

  /** Tool calls on Jet's session → the Build Companion's live action rows (jet-live-actions-1222). */
  onAgentEvent(payload: unknown): void {
    const p = (payload ?? {}) as { sessionKey?: string; runId?: string; stream?: string; ts?: number; data?: Record<string, unknown> };
    if (p.stream !== "tool" && p.stream !== "tool_status") return;
    if (!p.sessionKey || !sameChatSession(p.sessionKey, this.sessionKey())) return;
    const d = p.data ?? {};
    const id = typeof d.toolCallId === "string" ? d.toolCallId : "";
    const phase = d.phase === "result" ? "result" : d.phase === "update" ? "update" : "start";
    if (!id) return;
    window.dispatchEvent(new CustomEvent("infinibot:jet-tool", { detail: { id, name: typeof d.name === "string" ? d.name : "tool", phase, args: phase === "start" ? d.args : undefined, isError: d.isError === true, ts: typeof p.ts === "number" ? p.ts : Date.now() } }));
  }

  onChatEvent(payload: unknown): void {
    const p = (payload ?? {}) as { sessionKey?: string; runId?: string; state?: string; message?: unknown; errorMessage?: string };
    if (!this.agentRun || p.sessionKey !== this.sessionKey()) return;
    const run = this.agentRun;
    if (run.runId && p.runId && p.runId !== run.runId) return;
    const raw = extractText(p.message) ?? "";
    const prog = parseProgress(raw);
    const text = prog.text;
    if (prog.done.length) window.dispatchEvent(new CustomEvent("infinibot:jet-progress", { detail: { done: prog.done } }));
    if (p.state === "delta" && text) this.replace(run.msgId, { text, pending: false });
    else if (p.state === "final") {
      const final = text || this.msgs.find((m) => m.id === run.msgId)?.text || "Done.";
      this.replace(run.msgId, { text: final, pending: false });
      this.agentRun = null;
      this.busy = false;
      this.speak(final);
      this.setMood("happy", 1600);
    } else if (p.state === "error" || p.state === "aborted") {
      this.replace(run.msgId, { text: p.errorMessage ? `That didn't go through: ${p.errorMessage}` : "That stopped early.", pending: false });
      this.agentRun = null;
      this.busy = false;
    }
  }

  snapshot(): Record<string, unknown> {
    return {
      status: this.s.status,
      panel: this.panel,
      prefs: this.prefs,
      target: this.s.target,
      step: this.s.steps.length ? { index: this.s.index, total: this.s.steps.length, ...currentStep(this.s) } : null,
      pos: { ...this.pos },
      bank: this.bank,
      flying: !!this.flight,
      particles: this.particles.length,
      docked: this.docked,
      lesson: this.lessonCtx ? { course: this.lessonCtx.course, lesson: this.lessonCtx.lesson, step: this.lessonCtx.stepIndex } : null,
      injectedPrompt: this.lessonCtx ? buildLessonPrompt(this.lessonCtx) : null,
      messages: this.msgs.map((m) => ({ who: m.who, text: m.text })),
    };
  }

  // ── state + helpers ───────────────────────────────────────────────────────

  private dispatch(e: JetEvent): void {
    this.s = jetReduce(this.s, e);
  }

  private req(): RequestFn | null {
    const c = this.host_?.client;
    return c ? ((m, p, o) => c.request(m, p ?? {}, o)) as RequestFn : null;
  }

  private sessionKey(): string {
    return jetSessionKey(this.host_?.assistantAgentId);
  }

  private screen(): { route: string; title?: string } {
    const h = document.querySelector("h1");
    return { route: window.location.pathname + window.location.search, title: (h?.textContent ?? "").trim().slice(0, 60) || undefined };
  }

  private push(m: Omit<Msg, "id">): number {
    const id = ++this.msgSeq;
    this.msgs = [...this.msgs.slice(-24), { ...m, id }];
    void this.updateComplete.then(() => {
      const b = this.renderRoot.querySelector(".body");
      if (b) b.scrollTop = b.scrollHeight;
    });
    return id;
  }

  private replace(id: number, patch: Partial<Msg>): void {
    this.msgs = this.msgs.map((m) => (m.id === id ? { ...m, pending: false, ...patch } : m));
  }

  private drop(id: number): void {
    this.msgs = this.msgs.filter((m) => m.id !== id);
  }

  private say(text: string, opts: { speak?: boolean } = {}): void {
    this.push({ who: "jet", text });
    if (opts.speak !== false) this.speak(text);
  }

  private speak(text: string): void {
    // Never over a playing lesson video unless the user turned voice on by hand this session.
    if (!effectiveVoice(this.prefs.tts) || !text.trim()) return;
    this.speaking = true;
    this.toggleAttribute("data-speaking", true);
    this.requestUpdate();
    const done = () => {
      this.speaking = false;
      this.toggleAttribute("data-speaking", false);
      this.requestUpdate();
    };
    speakText(text, "jet")
      .then(() => setTimeout(done, Math.min(12_000, 600 + text.length * 55)))
      .catch(() => speakInBrowser(text, null).then(done, done));
  }

  private async askAgent(prompt: string): Promise<void> {
    const req = this.req();
    if (!req) return;
    this.busy = true;
    this.setMood("think");
    const msgId = this.push({ who: "jet", text: "", pending: true });
    this.agentRun = { runId: null, msgId };
    try {
      const runId = await sendToAgent(req, this.sessionKey(), prompt);
      if (this.agentRun?.msgId === msgId) this.agentRun.runId = null; // chat events carry the gateway run id; match by session
      void runId;
    } catch (e) {
      this.replace(msgId, { text: `I couldn't reach the agent: ${String((e as Error)?.message ?? e).slice(0, 120)}` });
      this.agentRun = null;
      this.busy = false;
    }
  }

  private startVoice(): void {
    try {
      startVoiceCall({ source: "jet", sessionKey: this.sessionKey(), ...(this.host_?.assistantAgentId ? { agentId: this.host_.assistantAgentId } : {}), stay: true });
    } catch {
      /* voice path unavailable */
    }
  }

  private setPref(patch: Partial<JetPrefs>): void {
    this.prefs = saveJetPrefs(patch);
    if (patch.tts !== undefined) setVoiceChoice(patch.tts);
    if (patch.tts === false) stopTTS("jet");
    if (patch.voice === true) {
      this.startVoice();
      this.say("Voice mode is on. Talk to me through the call bar.", { speak: false });
    }
  }

  private setMood(m: JetMood, ms = 0): void {
    clearTimeout(this.moodTimer);
    this.mood = m;
    this.setAttribute("data-mood", m);
    if (ms > 0) this.moodTimer = window.setTimeout(() => this.setMood(this.restingMood()), ms);
  }

  private restingMood(): JetMood {
    if (this.flight) return "flying";
    if (this.s.status === "explaining" || this.s.status === "landed") return this.targetEl ? "focus" : "happy";
    return "idle";
  }

  private react(m: JetMood, ms: number): void {
    if (this.flight) return;
    this.setMood(m, ms);
  }

  private scheduleBlink(): void {
    clearTimeout(this.blinkTimer);
    this.blinkTimer = window.setTimeout(() => {
      if (!reducedMotion() && this.s.status !== "hidden") {
        this.setAttribute("data-blink", "");
        setTimeout(() => this.removeAttribute("data-blink"), 130);
      }
      this.scheduleBlink();
    }, 2400 + Math.random() * 3200);
  }

  private armIdle(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => {
      if (this.s.status === "idle" && !this.panel && !this.flight) {
        this.react("wave", 1300);
        this.kick();
      }
      this.armIdle();
    }, 22_000);
  }

  // ── guide integration (reuse the overlay for navigate + spotlight) ─────────

  private attachGuide(): void {
    if (this.unsubGuide) return;
    const c = guideController();
    if (!c) return;
    this.unsubGuide = c.subscribe((st) => this.onGuide(st));
  }

  private onGuide(st: GuideState): void {
    if (this.s.status === "hidden") return;
    const h: ActiveHighlight | null = st.highlight;
    if (!h) {
      if (this.pendingHighlight) return; // our own highlight is resolving
      if (this.targetEl) {
        this.targetEl = null;
        this.pointing = null;
        this.removeAttribute("data-pointing");
        if (!this.s.steps.length) {
          this.dispatch({ type: "home" });
          this.flyToPoint(this.homeSpot());
        }
      }
      return;
    }
    if (h.agent.via === "jet") return; // Jet's own presentation (handled in present())
    // Someone else (an agent's ui_navigate, a guided tour session) is pointing: fly alongside.
    if (h.element) {
      this.targetEl = h.element;
      this.dispatch({ type: "flyTo", target: { key: `ext:${h.plan.targetId}`, title: h.plan.title } });
      this.flyToTarget();
    }
  }

  private async goToStep(index: number): Promise<void> {
    const step: JetStep | undefined = this.s.steps[index];
    if (!step) return;
    const req = this.req();
    const plan = req ? await resolvePlan(req, this.tourTarget(step.target), step.route) : null;
    if (!plan) {
      // Nothing to point at: explain from where Jet is.
      if (this.targetEl && guideController()?.state.highlight?.agent.via === "jet") guideController()?.clear();
      this.targetEl = null;
      this.dispatch({ type: "targetLost" });
      if (this.s.status !== "explaining") this.dispatch({ type: "explain", steps: this.s.steps, index });
      this.flyToPoint(this.homeSpot());
      return;
    }
    await this.present(plan, step);
  }

  private async present(plan: RevealPlanLike, step: JetStep): Promise<void> {
    const c = guideController();
    if (!c) return;
    await ensureGuideLayer().catch(() => undefined);
    this.dispatch({ type: "flyTo", target: { key: plan.targetId, title: plan.title }, explain: true });
    this.setMood("flying");
    this.pendingHighlight = true;
    let out;
    try {
      out = await c.highlight(
        { plan: plan as unknown as RevealPlan, text: step.text, title: step.title, style: "spotlight", durationMs: 0 },
        { name: "Jet", via: "jet" },
        { navigate: true, waitMs: 6000 },
      );
    } finally {
      this.pendingHighlight = false;
    }
    if (!out?.element) {
      this.targetEl = null;
      this.dispatch({ type: "targetLost" });
      if (plan.selectors.length) this.say(`I can't spot "${plan.title}" on this screen right now.`, { speak: false });
      this.flyToPoint(this.homeSpot());
      return;
    }
    this.targetEl = out.element;
    this.flyToTarget();
  }

  private async stepBy(delta: 1 | -1): Promise<void> {
    if (delta > 0 && isLastStep(this.s)) {
      this.finishSteps();
      return;
    }
    this.dispatch({ type: delta > 0 ? "next" : "back" });
    const st = currentStep(this.s);
    if (st) this.speak(st.text);
    await this.goToStep(this.s.index);
  }

  private finishSteps(): void {
    if (guideController()?.state.highlight?.agent.via === "jet") guideController()?.clear();
    this.targetEl = null;
    this.answer = null;
    const wasLesson = this.lessonCtx;
    this.dispatch({ type: "home" });
    this.say(wasLesson ? `Nice work on "${wasLesson.lesson}"!` : "All done! Ask me anything else.");
    this.flyToPoint(this.homeSpot(), () => this.react("happy", 1800));
  }

  private async doIt(): Promise<void> {
    const req = this.req();
    const st = currentStep(this.s);
    if (!req || this.busy) return;
    if (this.lessonCtx) {
      this.push({ who: "you", text: "Do it for me" });
      await this.askAgent(buildLessonPrompt({ ...this.lessonCtx, stepIndex: this.s.index }));
      return;
    }
    const words = st?.text ?? this.msgs.filter((m) => m.who === "you").pop()?.text ?? "";
    if (!words) return;
    this.push({ who: "you", text: "Do it for me" });
    this.busy = true;
    this.setMood("think");
    const r = await doItForMe(req, words);
    this.busy = false;
    if (!r) {
      const q = this.msgs.filter((m) => m.who === "you" && m.text !== "Do it for me").pop()?.text ?? words;
      await this.askAgent(`[Jet · do it for me] ${agentPrompt(`Do this for me: ${words} (they asked: "${q}")`, this.screen())}`);
      return;
    }
    this.say(r.summary);
    this.setMood(r.status === "done" ? "happy" : "focus", 1800);
  }

  /** `tour:<n>` → the first visible selector of that stop right now (or its registry fallback). */
  private tourTarget(target: string | null | undefined): string | null | undefined {
    if (!target?.startsWith("tour:")) return target;
    const t = TOUR[Number(target.slice(5))];
    if (!t) return null;
    const vis = t.sels.find((sel) => deepQueryAll(sel).some(isVisible));
    return vis ? `sel:${vis}` : (t.fallback ?? null);
  }

  private startTour(): void {
    // Stops resolve when Jet gets there (tourTarget), so a layout change mid-tour can't strand it.
    const stops = TOUR.map((t, i) => ({ t, i })).filter(({ t }) => t.fallback || t.sels.some((sel) => deepQueryAll(sel).some(isVisible)));
    const steps: JetStep[] = stops.map(({ t, i }, n) => ({ title: `${n + 1}. ${t.title}`, text: t.text, target: `tour:${i}` }));
    this.answer = null;
    this.say("Buckle up! Here's a quick lap around InfiniBot.");
    this.dispatch({ type: "explain", steps });
    void this.goToStep(0);
  }

  private async startGuide(guideId: string): Promise<void> {
    const req = this.req();
    if (!req) return;
    try {
      await req("guides.start", { guideId });
      this.say("Starting the full guided tour. I'll fly along with every step.", { speak: false });
      this.dispatch({ type: "home" });
      this.answer = null;
    } catch (e) {
      this.say(`Couldn't start that tour: ${String((e as Error)?.message ?? e).slice(0, 100)}`, { speak: false });
    }
  }

  // ── flight + follow loop ──────────────────────────────────────────────────

  private homeSpot(): Pt {
    const v = vp();
    if (this.panel && isMobile(v) && this.bubbleBox?.sheet && this.bubbleBox.side === "bottom") {
      // Perch on top of the bottom sheet's right edge.
      const s = jetSize(v);
      return { x: v.width - s - 14, y: Math.max(8, this.bubbleBox.top - s + 10) };
    }
    if (this.panel && !isMobile(v)) {
      const s = jetSize(v);
      return { x: v.width - s - 28, y: v.height - s - 110 };
    }
    return dockSpot(v);
  }

  private landingFor(el: Element): { pt: Pt; side: string } | null {
    const r = rectOf(el);
    const v = vp();
    if (!onScreen(r, v)) return null;
    const avoid: Rect[] = [];
    const card = document.querySelector("ib-guide-layer")?.shadowRoot?.querySelector(".card");
    const cr = rectOf(card);
    if (cr && cr.width) avoid.push(cr);
    avoid.push(...this.nearbyControls(el, r, v));
    // Never land behind Jet's own panel (phones: the bottom sheet).
    const bub = this.panel ? this.renderRoot.querySelector(".bubble")?.getBoundingClientRect() : null;
    if (bub && bub.width) avoid.push({ left: bub.left, top: bub.top, width: bub.width, height: bub.height });
    const spot = landingSpot(r, v, avoid);
    const sz = jetSize(v) * (this.docked ? 0.82 : 1);
    if (bub && bub.width && spot.top + sz > bub.top && spot.top < bub.bottom && spot.left + sz > bub.left && spot.left < bub.right) {
      // Still under it (page-sized target, crowded edges): perch just above the panel instead.
      spot.top = Math.max(8, bub.top - sz - 6);
    }
    return { pt: { x: spot.left, y: spot.top }, side: spot.side };
  }

  /** Clickable things around the target (other than it): Jet lands clear of them so it
   *  never sits on a neighbouring button. Scanned once per flight, stored relative to the
   *  target so the per-frame follow just translates them. */
  private nearCache: { el: Element; offs: Rect[] } | null = null;
  private nearbyControls(el: Element, r: Rect, v: { width: number; height: number }): Rect[] {
    if (this.nearCache?.el !== el) {
      const s = jetSize(v);
      const zone = { left: r.left - s * 1.6, top: r.top - s * 1.6, width: r.width + s * 3.2, height: r.height + s * 3.2 };
      const offs: Rect[] = [];
      for (const c of deepQueryAll(CONTROL_SEL)) {
        if (c === el || holds(c, el) || holds(el, c) || holds(this, c)) continue;
        const b = c.getBoundingClientRect();
        if (b.width < 4 || b.height < 4) continue;
        if (b.right < zone.left || b.left > zone.left + zone.width || b.bottom < zone.top || b.top > zone.top + zone.height) continue;
        offs.push({ left: b.left - r.left, top: b.top - r.top, width: b.width, height: b.height });
        if (offs.length >= 48) break;
      }
      this.nearCache = { el, offs };
    }
    return this.nearCache.offs.map((o) => ({ ...o, left: o.left + r.left, top: o.top + r.top }));
  }

  private flyToTarget(): void {
    const el = this.targetEl;
    if (!el) return;
    this.nearCache = null;
    const land = this.landingFor(el);
    if (!land) {
      // Target exists but isn't on screen (closed drawer on a phone, scrolled away):
      // settle where Jet can be seen and keep explaining; the follow loop flies over once it shows.
      this.flyToPoint(this.homeSpot(), () => this.dispatch({ type: "arrive" }));
      return;
    }
    this.flyToPoint(land.pt, () => {
      this.dispatch({ type: "arrive" });
      const r = rectOf(el);
      if (r) {
        this.pointing = r.left + r.width / 2 < this.pos.x ? "left" : "right";
        this.setAttribute("data-pointing", this.pointing);
      }
      this.setMood("happy", 900);
      setTimeout(() => this.mood === "idle" || this.flight ? undefined : this.setMood(this.restingMood()), 950);
    });
  }

  private flyToPoint(to: Pt, onArrive?: () => void): void {
    const from = { ...this.pos };
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    if (reducedMotion() || dist < 4 || from.x < -150) {
      this.pos = { ...to };
      this.flight = null;
      this.applyTransform();
      onArrive?.();
      this.armIdle();
      this.kick();
      return;
    }
    this.removeAttribute("data-pointing");
    this.flight = { path: flightPath(from, to), start: performance.now(), dur: flightDuration(dist) };
    this.setMood("flying");
    this.arrive = onArrive ?? null;
    this.burst(10);
    this.kick();
  }

  private arrive: (() => void) | null = null;

  /** (Re)start the frame loop. */
  private kick(): void {
    if (this.raf) return;
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private frame(now: number): void {
    this.raf = 0;
    if (this.s.status === "hidden") return;
    const dt = Math.min(48, now - this.lastFrame);
    this.lastFrame = now;
    const v = vp();
    let keep = false;
    if (this.flight) {
      const f = this.flight;
      const t = Math.min(1, (now - f.start) / f.dur);
      // Re-aim mid-flight when the target moved (scroll during flight).
      if (this.targetEl && t > 0.2 && t < 0.95) {
        const land = this.landingFor(this.targetEl);
        if (land && Math.hypot(land.pt.x - f.path.p1.x, land.pt.y - f.path.p1.y) > 24) {
          f.path = { ...f.path, p1: land.pt };
        }
      }
      const p = flightPoint(f.path, t);
      this.pos = { x: p.x, y: p.y };
      this.bank = p.bank;
      this.thrust = p.thrust;
      this.emitTrail();
      this.emit(p.thrust, dt, p.heading);
      if (t >= 1) {
        this.flight = null;
        this.bank = 0;
        this.thrust = 0.3;
        const cb = this.arrive;
        this.arrive = null;
        this.burst(5);
        if (this.mood === "flying") this.setMood(this.restingMood());
        cb?.();
        this.armIdle();
      }
      keep = true;
    } else if (this.targetEl) {
      // Landed: follow the target through scroll / resize / layout shifts.
      const land = this.landingFor(this.targetEl);
      if (land && Math.hypot(land.pt.x - this.pos.x, land.pt.y - this.pos.y) > 160) {
        // Big jump (target appeared / page re-laid out): a real flight, not a slide.
        this.flyToTarget();
        keep = true;
      } else if (land) {
        const next = follow(this.pos, land.pt, 0.3);
        if (next.x !== this.pos.x || next.y !== this.pos.y) {
          this.bank = Math.max(-10, Math.min(10, (next.x - this.pos.x) * 0.8));
          this.pos = next;
          keep = true;
        } else this.bank = 0;
      }
      this.emit(0.25, dt, Math.PI / 2);
      keep = keep || this.particles.length > 0;
    } else {
      // Idle: settle at home (panel may have opened/closed, viewport changed).
      const home = this.homeSpot();
      const next = follow(this.pos, home, 0.18);
      if (next.x !== this.pos.x || next.y !== this.pos.y) {
        this.pos = next;
        keep = true;
      }
      this.bank = 0;
      if (!this.docked) this.emit(0.2, dt, Math.PI / 2);
    }
    const mobileDock = isMobile(v) && !this.panel && !this.targetEl && !this.flight;
    if (mobileDock !== this.docked) this.docked = mobileDock;
    this.applyTransform();
    this.drawParticles(dt);
    if (this.particles.length) keep = true;
    // Bubble tracks Jet while it moves.
    if (this.panel || this.s.status === "explaining") this.placeBubble();
    if (keep || this.flight) this.raf = requestAnimationFrame((t) => this.frame(t));
    else if (this.targetEl) {
      // Light polling while parked on a target (catches scroll in inner scrollers).
      setTimeout(() => this.kick(), 120);
    }
  }

  private applyTransform(): void {
    const el = this.renderRoot.querySelector<HTMLElement>(".jet-bot");
    if (!el) return;
    const size = this.docked ? jetSize(vp()) * 0.82 : jetSize(vp());
    el.style.setProperty("--jet-size", `${size}px`);
    el.style.transform = `translate3d(${this.pos.x.toFixed(1)}px, ${this.pos.y.toFixed(1)}px, 0)`;
    el.style.setProperty("--bank", this.bank.toFixed(2));
    el.style.setProperty("--thrust", this.thrust.toFixed(2));
  }

  // ── particle trail (canvas) ───────────────────────────────────────────────

  private sizeCanvas(): void {
    const c = this.renderRoot.querySelector<HTMLCanvasElement>("canvas.trail");
    if (!c) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(window.innerWidth * this.dpr);
    c.height = Math.round(window.innerHeight * this.dpr);
    this.ctx2d = c.getContext("2d");
  }

  private nozzles(): Pt[] {
    const s = jetSize(vp()) * (this.docked ? 0.82 : 1);
    const rad = (this.bank * Math.PI) / 180;
    const cx = this.pos.x + s / 2;
    const cy = this.pos.y + s * 0.55;
    return [0.35, 0.65].map((fx) => {
      const dx = (fx - 0.5) * s;
      const dy = (100 / 132 - 0.55) * s + s * 0.1;
      return { x: cx + dx * Math.cos(rad) - dy * Math.sin(rad), y: cy + dx * Math.sin(rad) + dy * Math.cos(rad) };
    });
  }

  private lastNozzles: Pt[] | null = null;

  /** Flight trail: particles laid along the path the nozzles travelled this frame (continuous ribbon, no clumps). */
  private emitTrail(): void {
    if (reducedMotion() || document.hidden) return;
    const cur = this.nozzles();
    const last = this.lastNozzles;
    this.lastNozzles = cur;
    if (!last) return;
    cur.forEach((c, i) => {
      const l = last[i]!;
      const d = Math.hypot(c.x - l.x, c.y - l.y);
      const n = Math.min(12, Math.ceil(d / 2.8));
      for (let k = 0; k < n && this.particles.length < 300; k++) {
        const f = k / n;
        const max = 220 + Math.random() * 240;
        this.particles.push({
          x: l.x + (c.x - l.x) * f + (Math.random() - 0.5) * 2.4,
          y: l.y + (c.y - l.y) * f + (Math.random() - 0.5) * 2.4,
          vx: (Math.random() - 0.5) * 0.03,
          vy: 0.015 + Math.random() * 0.03,
          life: max,
          max,
          r: 1.1 + Math.random() * 1.7,
          hue: 30 + Math.random() * 20,
        });
      }
    });
  }

  private emit(thrust: number, dt: number, heading: number): void {
    if (reducedMotion() || document.hidden) return;
    if (!this.flight) this.lastNozzles = null;
    const rate = thrust > 0.6 ? 0.2 : 0.022; // particles per ms (idle hover: a faint wisp; the moving trail comes from emitTrail)
    let n = rate * dt * (0.6 + thrust);
    const back = heading + Math.PI;
    for (const nz of this.nozzles()) {
      let k = n / 2;
      while (k > 0 && this.particles.length < 220) {
        if (k < 1 && Math.random() > k) break;
        k -= 1;
        const spread = (Math.random() - 0.5) * 0.9;
        const speed = (thrust > 0.6 ? 0.12 : 0.04) + Math.random() * 0.08;
        const dir = thrust > 0.6 ? back + spread : Math.PI / 2 + spread * 0.6;
        const max = (thrust > 0.6 ? 220 : 240) + Math.random() * (thrust > 0.6 ? 220 : 160);
        this.particles.push({
          x: nz.x + (Math.random() - 0.5) * 3,
          y: nz.y + (Math.random() - 0.5) * 3,
          vx: Math.cos(dir) * speed,
          vy: Math.sin(dir) * speed + 0.02,
          life: max,
          max,
          r: (thrust > 0.6 ? 2.2 : 1.3) + Math.random() * 2.2,
          hue: 32 + Math.random() * 18,
        });
      }
    }
    n = 0;
  }

  private burst(count: number): void {
    if (reducedMotion()) return;
    for (const nz of this.nozzles()) {
      for (let i = 0; i < count / 2; i++) {
        const a = Math.PI / 2 + (Math.random() - 0.5) * 2.2;
        const sp = 0.08 + Math.random() * 0.22;
        const max = 300 + Math.random() * 380;
        this.particles.push({ x: nz.x, y: nz.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: max, max, r: 1.5 + Math.random() * 2.5, hue: 28 + Math.random() * 22 });
      }
    }
  }

  private drawParticles(dt: number): void {
    const ctx = this.ctx2d;
    if (!ctx) return;
    const d = this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    if (!this.particles.length) return;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.globalCompositeOperation = "lighter";
    const alive: Particle[] = [];
    // Once Jet is down, the trail dies out quickly instead of lingering over the page.
    const decay = this.flight ? 1 : 1.9;
    for (const p of this.particles) {
      p.life -= dt * decay;
      if (p.life <= 0) continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.985;
      p.vy = p.vy * 0.985 + 0.00012 * dt;
      const k = p.life / p.max;
      const r = p.r * (0.6 + (1 - k) * 0.8);
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 2.2);
      g.addColorStop(0, `hsla(${p.hue + 14}, 100%, ${68 + k * 18}%, ${0.62 * k})`);
      g.addColorStop(0.45, `hsla(${p.hue}, 95%, 55%, ${0.28 * k})`);
      g.addColorStop(1, `hsla(${p.hue - 12}, 90%, 40%, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 2.2, 0, Math.PI * 2);
      ctx.fill();
      alive.push(p);
    }
    this.particles = alive;
    ctx.globalCompositeOperation = "source-over";
  }

  // ── bubble placement ──────────────────────────────────────────────────────

  private placeBubble(): void {
    const b = this.renderRoot.querySelector<HTMLElement>(".bubble");
    if (!b) return;
    const v = vp();
    const s = jetSize(v);
    const jet: Rect = { left: this.pos.x, top: this.pos.y, width: s, height: s };
    const target = rectOf(this.targetEl);
    const tabs = deepQueryAll('[data-testid="mnav-tabs"]').find(isVisible);
    const inset = tabs ? Math.max(0, v.height - tabs.getBoundingClientRect().top) : 0;
    const spot = bubbleSpot(jet, onScreen(target, v) ? target : null, { w: b.offsetWidth || 360, h: b.offsetHeight || 260 }, v, inset);
    const cur = this.bubbleBox;
    if (!cur || Math.abs(cur.left - spot.left) > 0.5 || Math.abs(cur.top - spot.top) > 0.5 || cur.sheet !== spot.sheet) {
      this.bubbleBox = { left: spot.left, top: spot.top, sheet: spot.sheet, side: spot.side };
    }
  }

  // ── render ────────────────────────────────────────────────────────────────

  private renderStep() {
    const st = currentStep(this.s);
    if (!st || this.s.status === "hidden" || this.lessonCtx) return nothing;
    const n = this.s.steps.length;
    return html`<div class="card" data-jet="step" aria-live="polite">
      <div class="k">${this.lessonCtx ? "Lesson step" : this.s.target ? "Here it is" : "Next up"} · ${this.s.index + 1} / ${n}</div>
      ${/^step \d+( of \d+)?$/i.test(st.title.trim()) ? nothing : html`<h4>${st.title}</h4>`}
      <p>${st.text}</p>
      ${n > 1 ? html`<div class="prog" aria-hidden="true">${this.s.steps.map((_, i) => html`<span class=${i <= this.s.index ? "on" : ""}></span>`)}</div>` : nothing}
      <div class="row">
        <button class="btn" data-jet-btn="back" ?disabled=${this.s.index === 0} @click=${() => void this.stepBy(-1)}>${icons.arrowLeft} Back</button>
        <button class="btn gold" data-jet-btn="next" @click=${() => void this.stepBy(1)}>${isLastStep(this.s) ? "Done" : "Next"} ${isLastStep(this.s) ? icons.check : icons.arrowRight}</button>
        <span class="spacer"></span>
        ${this.lessonCtx ? nothing : html`<button class="btn" data-jet-btn="do-it" ?disabled=${this.busy} title="Jet does this step with InfiniBot's own actions (approvals still apply)" @click=${() => void this.doIt()}>${icons.wand} Do it for me</button>`}
      </div>
      ${this.answer?.guideId && this.s.index === 0
        ? html`<button class="guide-row" data-jet-btn="full-guide" @click=${() => void this.startGuide(this.answer!.guideId!)}>
            <span class="gi">${icons.play}</span>
            <span class="gt"><b>Full guided tour</b><small>${this.answer.guideTitle || this.answer.guideId}</small></span>
            ${icons.arrowRight}
          </button>`
        : nothing}
    </div>`;
  }

  private renderLesson() {
    const c = this.lessonCtx;
    if (!c) return nothing;
    const st = currentStep(this.s);
    const n = this.s.steps.length || c.steps.length || 1;
    const i = this.s.steps.length ? this.s.index : c.stepIndex;
    return html`<div class="card lesson" data-jet="lesson" aria-live="polite">
      <div class="k">${icons.book} Learn · Step ${i + 1} / ${n}</div>
      <h4>${st?.title ?? c.lesson}</h4>
      <p>${st?.text ?? c.goal}</p>
      <div class="meta">${c.course} · ${c.lesson}</div>
      ${n > 1 ? html`<div class="prog" aria-hidden="true">${Array.from({ length: n }, (_, k) => html`<span class=${k <= i ? "on" : ""}></span>`)}</div>` : nothing}
      <div class="row">
        ${this.s.steps.length
          ? html`<button class="btn" data-jet-btn="back" ?disabled=${this.s.index === 0} @click=${() => void this.stepBy(-1)}>${icons.arrowLeft} Back</button>
              <button class="btn gold" data-jet-btn="next" @click=${() => void this.stepBy(1)}>${isLastStep(this.s) ? "Done" : "Next"} ${isLastStep(this.s) ? icons.check : icons.arrowRight}</button>`
          : nothing}
        <span class="spacer"></span>
        <button class="btn ghost" data-jet-btn="lesson-do" ?disabled=${this.busy} title="Jet does this step with InfiniBot's own actions (approvals still apply)" @click=${() => void this.doIt()}>${icons.wand} Do it for me</button>
      </div>
      <div class="links">
        <button class="link" data-jet-btn="lesson-brief" aria-expanded=${this.briefOpen ? "true" : "false"} @click=${() => (this.briefOpen = !this.briefOpen)}>${icons.fileText} ${this.briefOpen ? "Hide lesson brief" : "Lesson brief"}</button>
        <button class="link" data-jet-btn="lesson-exit" @click=${() => {
          this.lessonCtx = null;
          this.finishSteps();
        }}>Exit lesson</button>
      </div>
      ${this.briefOpen ? this.renderBrief(c, i) : nothing}
    </div>`;
  }

  /** The lesson brief Jet hands the agent, shown as a readable plan (the raw prompt stays in snapshot().injectedPrompt). */
  private renderBrief(c: LessonContext, now: number) {
    const done = new Set(c.completedStepIds);
    return html`<div class="brief" data-jet="brief">
      <div class="k">Lesson brief</div>
      <div class="bt">${c.course} · ${c.lesson}</div>
      <p class="bg">${c.goal}</p>
      <ol class="bsteps">
        ${c.steps.map((st, k) => {
          const state = done.has(st.id) ? "done" : k === now ? "now" : "todo";
          return html`<li class=${state}>
            <span class="bn">${state === "done" ? icons.check : k + 1}</span>
            <span class="bx"><b>${st.title}</b>${st.practice ? html`<small>Practice only: Jet explains, you decide</small>` : nothing}</span>
            <span class="bs">${state === "done" ? "Done" : state === "now" ? "Now" : ""}</span>
          </li>`;
        })}
      </ol>
      <p class="bnote">Jet uses InfiniBot's own help, navigation and actions. Anything that changes settings still asks for your approval.</p>
    </div>`;
  }

  private statusKind(): "busy" | "flying" | "speaking" | "voice" | "ready" {
    if (this.msgs.some((m) => m.pending)) return "busy";
    if (this.flight && this.s.target) return "flying";
    if (this.hasAttribute("data-speaking")) return "speaking";
    if (this.prefs.voice) return "voice";
    return "ready";
  }

  private statusLine(): string {
    const k = this.statusKind();
    if (k === "busy") return "Thinking…";
    if (k === "flying") return "Flying you there…";
    if (k === "speaking") return "Speaking";
    if (this.lessonCtx) {
      const n = this.s.steps.length || this.lessonCtx.steps.length;
      return `Lesson · step ${(this.s.steps.length ? this.s.index : this.lessonCtx.stepIndex) + 1} of ${n}`;
    }
    if (k === "voice") return "Voice mode on";
    return "Online · ready to guide";
  }

  override render() {
    return html`<canvas class="trail"></canvas>${this.s.status === "hidden" ? nothing : this.renderJet()}`;
  }

  private renderJet() {
    const bb = this.bubbleBox;
    const showBubble = this.panel;
    const v = vp();
    return html`
      <button
        class="jet-bot"
        data-jet="character"
        data-status=${this.s.status}
        aria-label=${this.panel ? "Jet, your InfiniBot guide (hide chat)" : "Jet, your InfiniBot guide (open chat)"}
        aria-expanded=${this.panel ? "true" : "false"}
        @click=${() => {
          this.panel = !this.panel;
          if (this.panel && this.prefs.voice) this.startVoice();
          this.react("happy", 900);
          this.kick();
        }}
      >
        <span class="halo"></span>
        <div class="tilt"><div class="bob">${jetSvg("jt")}</div></div>
      </button>
      ${showBubble
        ? html`<section
            class="bubble ${bb?.sheet ? "sheet" : ""}"
            data-jet="bubble"
            role="dialog"
            aria-label="Jet, your InfiniBot guide"
            style=${bb ? `left:${bb.left}px;top:${bb.top}px` : `right:16px;bottom:${isMobile(v) ? 12 : 200}px`}
          >
            <header class="head">
              <span class="avatar" data-state=${this.statusKind()} aria-hidden="true">${JET_FACE}<i class="dot"></i></span>
              <div class="who">
                <div class="name">Jet</div>
                <div class="sub" title=${this.lessonCtx ? lessonHeadline(this.lessonCtx) : ""}>${this.statusLine()}</div>
              </div>
              <div class="tools">
                <button class="ib" data-jet-btn="tts" aria-pressed=${effectiveVoice(this.prefs.tts) ? "true" : "false"} title=${effectiveVoice(this.prefs.tts) ? "Jet speaks replies (on)" : lessonVideoPlaying() && this.prefs.tts && voiceChoice() === null ? "Voice is off while the lesson video plays" : "Jet speaks replies (off)"} aria-label="Speak replies"
                  @click=${() => this.setPref({ tts: !effectiveVoice(this.prefs.tts) })}>${effectiveVoice(this.prefs.tts) ? icons.volumeUp : icons.volumeMute}</button>
                <button class="ib" data-jet-btn="voice" aria-pressed=${this.prefs.voice ? "true" : "false"} title=${this.prefs.voice ? "Voice mode (on)" : "Voice mode (off)"} aria-label="Voice mode"
                  @click=${() => this.setPref({ voice: !this.prefs.voice })}>${icons.mic}</button>
                <button class="ib" data-jet-btn="minimize" title="Hide chat" aria-label="Hide chat" @click=${() => {
                  this.panel = false;
                  this.kick();
                }}>${icons.chevronDown}</button>
                <button class="ib" data-jet-btn="dismiss" title="Send Jet home" aria-label="Dismiss Jet" @click=${() => {
                  saveJetPrefs({ open: false });
                  this.dismiss();
                }}>${icons.x}</button>
              </div>
            </header>
            <div class="body">
              ${(this.s.status === "explaining" || this.lessonCtx ? this.msgs.slice(-1) : this.msgs).map(
                (m) => html`<div class="msg ${m.who} ${bb?.sheet && this.s.steps.length && m.who === "jet" && !this.expanded.has(m.id) ? "clamp" : ""}"
                  @click=${() => {
                    if (!this.expanded.has(m.id)) {
                      this.expanded = new Set([...this.expanded, m.id]);
                    }
                  }}>${m.pending ? html`<span class="dots" aria-label="Jet is thinking"><i></i><i></i><i></i></span>` : m.text}${m.breadcrumb ? html`<span class="crumb">${m.breadcrumb}</span>` : nothing}</div>`,
              )}
              ${this.renderLesson()} ${this.renderStep()}
              ${!this.lessonCtx && this.msgs.filter((m) => m.who === "you").length === 0
                ? html`<div class="chips">${SUGGESTIONS.map((sug) => html`<button class="chip" @click=${() => void this.ask(sug)}>${sug}</button>`)}</div>`
                : nothing}
              ${this.prefs.voice ? html`<div class="voice-note"><span class="live-dot"></span>Voice mode on — talk to Jet on the call bar</div>` : nothing}
            </div>
            <form
              class="ask"
              @submit=${(e: Event) => {
                e.preventDefault();
                const q = this.input;
                this.input = "";
                void this.ask(q);
              }}
            >
              <label class="sr" for="jet-ask">Ask Jet</label>
              <input id="jet-ask" data-ib-composer="jet" data-jet="input" autocomplete="off" placeholder="Ask Jet anything about InfiniBot…" .value=${this.input} @input=${(e: Event) => (this.input = (e.target as HTMLInputElement).value)} />
              <button class="ib send" type="submit" aria-label="Send" ?disabled=${this.busy || !this.input.trim()}>${icons.send}</button>
            </form>
          </section>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-jet-layer": IbJetLayer;
  }
}

/** Small Jet face for the panel header (same visor + eyes as the character). */
const JET_FACE = html`<svg viewBox="0 0 40 40" width="40" height="40">
  <defs><linearGradient id="jf-g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff1c4" /><stop offset="1" stop-color="#d9a441" /></linearGradient></defs>
  <line x1="20" y1="3" x2="20" y2="8" stroke="url(#jf-g)" stroke-width="1.6" stroke-linecap="round" />
  <circle cx="20" cy="3" r="1.8" fill="#ffe7a3" />
  <rect x="5" y="8" width="30" height="25" rx="11" fill="#141210" stroke="url(#jf-g)" stroke-width="1.6" />
  <rect x="9" y="13" width="22" height="13" rx="6.5" fill="#050505" stroke="rgba(240,199,102,.35)" stroke-width="0.8" />
  <ellipse class="eye" cx="15.5" cy="19.5" rx="2.4" ry="2.8" fill="#ffd977" />
  <ellipse class="eye" cx="24.5" cy="19.5" rx="2.4" ry="2.8" fill="#ffd977" />
  <path d="M17.5 23.6 q2.5 1.8 5 0" stroke="#ffd977" stroke-width="1.2" fill="none" stroke-linecap="round" />
</svg>`;

const CONTROL_SEL = 'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="link"], [role="menuitem"]';

/** True when `inner` sits inside `outer`, walking up through shadow roots. */
function holds(outer: Element, inner: Element | null): boolean {
  for (let n: Node | null = inner; n; n = n.parentNode ?? (n as ShadowRoot).host ?? null) {
    if (n === outer) return true;
  }
  return false;
}
