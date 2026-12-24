/**
 * <office-voice-layer> — proximity voice for the Agent Office.
 *
 * Voice ON → the mic is open (VAD, ~700 ms silence ends an utterance; or hold
 * V for push-to-talk). The agent CLOSEST to you (camera in Walk, look point in
 * Overview / Room / Follow — facing cone in Walk, 8 m range, hysteresis) is in
 * focus: gold outline + ground halo + mic badge over the head. Focus locks
 * when you start talking. The note goes to that agent's contact chat (or as an
 * operator message to a running coder run); its reply is spoken in the agent's
 * voice through a Web Audio HRTF panner at its head — louder as you walk
 * closer, quieter and panned as you walk away or turn. Talking again barges in.
 *
 * Reuses the app's voice stack: /api/voice/stt (gateway faster-whisper,
 * on-device Whisper when the user's STT prefs say so, browser speech as the
 * fallback) and /api/voice/tts with `agentId` (the agent's own voice binding).
 */
import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import * as THREE from "three";
import { gatewayHttpBase } from "../../../gateway-http-auth";
import { icons } from "../../../icons";
import { listenWithBrowser, speechRecognitionCtor, type BrowserListen } from "../../../lib/stt/browser-speech";
import { SttError, transcribeOnGateway, transcribeWavOnDevice } from "../../../lib/stt/stt-service";
import { voiceErrorText, voiceFetch } from "../../../voice-http";
import type { OfficeAgentData } from "../agent-binding";
import type { OfficeScene } from "../office-scene";
import { isTypingTarget, keyName } from "../walk-input";
import { FOCUS_DEFAULTS, selectFocus, type FocusResult } from "./focus";
import { FocusHighlight } from "./focus-highlight";
import { OfficeMic, micErrorText, type MicError } from "./office-mic";
import { deliverVoiceNote, routeFor, speakableText, waitForReply } from "./routing";
import { SPATIAL_DEFAULTS, SpatialVoice, distanceGain, unlockAudio, voiceAudioContext } from "./spatial";
import { VoiceController, type AgentVoiceState, type PendingReply, type VoiceLogEntry } from "./voice-controller";

type Client = { request: (method: string, params?: unknown) => Promise<unknown> } | null;
type CamMode = "overview" | "room" | "follow" | "walk";

const PTT_KEY = "infinibot.office3d.voice.ptt";
/** Set while voice is on; survives the office being torn down by a gateway reconnect (sessionStorage). */
const WAS_ON_KEY = "infinibot.office3d.voice.wasOn";
const PENDING_KEY = "infinibot.office3d.voice.pending";
const MUTED_KEY = "infinibot.office3d.voice.muted";
/** Notes still waiting for a reply survive a remount for this long. */
const PENDING_MAX_AGE_MS = 5 * 60_000;
function readPending(): PendingReply[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(PENDING_KEY) || "[]") as PendingReply[];
    return Array.isArray(v) ? v.filter((p) => p && typeof p.id === "string" && Date.now() - p.at < PENDING_MAX_AGE_MS) : [];
  } catch {
    return [];
  }
}
function writePending(list: PendingReply[]): void {
  try {
    if (list.length) sessionStorage.setItem(PENDING_KEY, JSON.stringify(list));
    else sessionStorage.removeItem(PENDING_KEY);
  } catch {
    /* ignore */
  }
}
function ss(op: "get" | "set" | "del"): boolean {
  try {
    if (op === "set") sessionStorage.setItem(WAS_ON_KEY, "1");
    else if (op === "del") sessionStorage.removeItem(WAS_ON_KEY);
    else return sessionStorage.getItem(WAS_ON_KEY) === "1";
  } catch {
    /* ignore */
  }
  return false;
}
const STATE_LABEL: Record<AgentVoiceState, string> = {
  idle: "Ready",
  listening: "Listening",
  transcribing: "Transcribing",
  sending: "Sending",
  thinking: "Thinking",
  speaking: "Speaking",
  error: "Error",
};

export interface GainSample {
  t: number;
  agentId: string;
  distance: number;
  gain: number;
  outRms: number;
  mode: CamMode;
}

/** Text-to-speech in the agent's own voice (gateway resolves the per-agent binding). */
async function synthAgentSpeech(text: string, agentId: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const res = await voiceFetch(
    `${gatewayHttpBase()}/api/voice/tts`,
    () => ({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: text, agentId, response_format: "mp3", channel: "office" }),
    }),
    { signal },
  );
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as unknown;
    throw new Error(voiceErrorText(data, `TTS failed (HTTP ${res.status})`));
  }
  return await res.arrayBuffer();
}

@customElement("office-voice-layer")
export class OfficeVoiceLayer extends LitElement {
  @property({ attribute: false }) scene: OfficeScene | null = null;
  @property({ attribute: false }) agents: OfficeAgentData[] = [];
  @property({ attribute: false }) client: Client = null;
  @property({ type: Boolean }) mobile = false;
  /** The office hides voice UI (designer open). */
  @property({ type: Boolean, reflect: true }) suspended = false;

  @state() private on = false;
  @state() private starting = false;
  @state() private muted = false;
  @state() private ptt = (() => {
    try {
      return localStorage.getItem(PTT_KEY) === "1";
    } catch {
      return false;
    }
  })();
  @state() private error: string | null = null;
  /** Voice was on when the office was torn down (gateway reconnect / reload): offer a one-key resume. */
  @state() private resumeHint = false;
  /** Auto-resumed after a remount but the browser still blocks sound until a gesture. */
  @state() private needsSound = false;
  /** Voice came back by itself after a remount (shown briefly in the chip). */
  @state() private resumed = false;
  @state() private focusId: string | null = null;
  @state() private reachStep = 0;
  @state() private nearestHint: string | null = null;
  @state() private sttMode: "server" | "browser" = "server";
  @state() private tick = 0;

  private ctx: AudioContext | null = null;
  private spatial: SpatialVoice | null = null;
  private mic: OfficeMic | null = null;
  private ctl: VoiceController;
  private highlight: FocusHighlight | null = null;
  private frameUnsub: (() => void) | null = null;
  private pinned: string | null = null;
  private focusRes: FocusResult | null = null;
  private lastT = performance.now();
  private browserListen: BrowserListen | null = null;
  private bubble: { text: string; agentId: string; until: number } | null = null;
  /** Latest reply as on-screen text (stays even when it can't be spoken — TTS down). */
  private recentReply: { agentId: string; at: number; until: number } | null = null;
  private gainLog: GainSample[] = [];
  private recorder: { rec: MediaRecorder; chunks: Blob[] } | null = null;
  private lastGainAt = 0;
  private v = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  private up = new THREE.Vector3();

  constructor() {
    super();
    this.ctl = new VoiceController({
      agent: (id) => this.agents.find((a) => a.id === id),
      route: routeFor,
      transcribe: (wav) => this.transcribe(wav),
      deliver: (route, text) => (this.client ? deliverVoiceNote((m, p) => this.client!.request(m, p), route, text) : Promise.resolve({ ok: false, error: "Not connected" })),
      waitReply: (route, sent, signal, exclude) =>
        this.client && route.kind !== "run" && route.kind !== "none"
          ? waitForReply((m, p) => this.client!.request(m, p), route.sessionKey, sent, { signal, exclude })
          : Promise.resolve(""),
      speak: (agentId, text, signal) => this.speak(agentId, text, signal),
      stopSpeaking: () => this.spatial?.stop(),
      persist: {
        save: (p) => writePending([...readPending().filter((x) => x.id !== p.id), p]),
        drop: (id) => writePending(readPending().filter((x) => x.id !== id)),
      },
    });
    this.ctl.listeners.add(() => {
      const last = this.ctl.log[this.ctl.log.length - 1];
      if (last?.kind === "you" && last.agentId) this.bubble = { text: last.text, agentId: last.agentId, until: performance.now() + 5000 };
      if (last?.kind === "agent" && last.agentId && this.recentReply?.at !== last.at) {
        this.recentReply = { agentId: last.agentId, at: last.at, until: performance.now() + Math.min(30_000, Math.max(10_000, last.text.length * 70)) };
      }
      this.tick++;
    });
  }

  static override styles = css`
    :host {
      position: absolute;
      inset: 0;
      z-index: 7;
      pointer-events: none;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      color: #f2efe8;
      --gold: var(--g-primary, #d4af37);
      --cyan: #7fd6ff;
    }
    :host([suspended]) {
      display: none;
    }
    button {
      all: unset;
      cursor: pointer;
      box-sizing: border-box;
    }
    button:focus-visible {
      outline: 2px solid var(--gold);
      outline-offset: 2px;
    }
    .glass {
      background: rgba(12, 13, 18, 0.74);
      border: 1px solid rgba(255, 255, 255, 0.1);
      backdrop-filter: blur(14px) saturate(1.2);
      -webkit-backdrop-filter: blur(14px) saturate(1.2);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
    }
    .panel {
      position: absolute;
      right: 12px;
      bottom: 12px;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 7px 10px 7px 7px;
      border-radius: 16px;
      pointer-events: auto;
      max-width: min(420px, calc(100% - 24px));
    }
    .mic {
      position: relative;
      width: 46px;
      height: 46px;
      flex: 0 0 46px;
      border-radius: 50%;
      display: grid;
      place-items: center;
      background: rgba(255, 255, 255, 0.06);
      color: rgba(242, 239, 232, 0.85);
      transition: background 0.2s, color 0.2s;
    }
    .ic-wrap {
      display: grid;
      place-items: center;
    }
    .ic-wrap svg {
      width: 20px;
      height: 20px;
    }
    .mic:hover {
      background: rgba(255, 255, 255, 0.12);
    }
    .mic.on {
      background: color-mix(in srgb, var(--gold) 22%, transparent);
      color: var(--gold);
    }
    .mic.on.talking {
      background: color-mix(in srgb, var(--cyan) 24%, transparent);
      color: var(--cyan);
    }
    .mic.muted {
      color: #ff8a8a;
    }
    .reach {
      position: absolute;
      inset: -3px;
      width: calc(100% + 6px);
      height: calc(100% + 6px);
      transform: rotate(-90deg);
      pointer-events: none;
    }
    .reach circle {
      fill: none;
      stroke-width: 3;
    }
    .reach .bg {
      stroke: rgba(255, 255, 255, 0.08);
    }
    .reach .fg {
      stroke: var(--gold);
      stroke-linecap: round;
      transition: stroke-dashoffset 0.25s ease, opacity 0.25s;
    }
    .info {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .chip {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12.5px;
      font-weight: 650;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .chip .st {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.07);
      color: rgba(242, 239, 232, 0.75);
    }
    .chip .st.listening {
      color: var(--cyan);
      background: color-mix(in srgb, var(--cyan) 14%, transparent);
    }
    .chip .st.thinking,
    .chip .st.transcribing,
    .chip .st.sending {
      color: #ffcf6b;
      background: rgba(255, 181, 71, 0.13);
    }
    .chip .st.speaking {
      color: var(--gold);
      background: color-mix(in srgb, var(--gold) 16%, transparent);
    }
    .chip.dim {
      color: rgba(242, 239, 232, 0.76);
      font-weight: 550;
    }
    .sub {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      color: rgba(242, 239, 232, 0.76);
    }
    .meter {
      display: flex;
      align-items: flex-end;
      gap: 2px;
      height: 12px;
    }
    .meter i {
      width: 3px;
      height: 3px;
      border-radius: 2px;
      background: rgba(255, 255, 255, 0.25);
      transition: height 0.06s linear;
    }
    .meter.live i {
      background: var(--cyan);
    }
    .tools {
      display: flex;
      gap: 4px;
      margin-left: 2px;
    }
    .tool {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 28px;
      padding: 0 9px;
      border-radius: 9px;
      font-size: 11px;
      font-weight: 650;
      color: rgba(242, 239, 232, 0.75);
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.08);
    }
    .tool:hover {
      background: rgba(255, 255, 255, 0.1);
      color: #fff;
    }
    .tool[aria-pressed="true"] {
      border-color: color-mix(in srgb, var(--gold) 60%, transparent);
      color: var(--gold);
    }
    .tool svg {
      width: 14px;
      height: 14px;
    }
    kbd {
      font: 600 9.5px/1.3 "JetBrains Mono", ui-monospace, monospace;
      padding: 0 4px;
      border-radius: 4px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      color: #fff;
    }
    .err {
      position: absolute;
      right: 12px;
      bottom: 74px;
      max-width: min(380px, calc(100% - 24px));
      display: flex;
      gap: 9px;
      align-items: flex-start;
      padding: 10px 12px;
      border-radius: 12px;
      font-size: 12px;
      line-height: 1.4;
      color: #ffd2d2;
      border-color: rgba(255, 90, 90, 0.35);
      pointer-events: auto;
    }
    .err svg {
      flex: 0 0 auto;
      color: #ff7a7a;
      margin-top: 1px;
    }
    .err button {
      margin-left: auto;
      color: rgba(255, 255, 255, 0.6);
    }
    /* Over-head badge + subtitles + speech bubble (positioned per frame). */
    .badge {
      position: absolute;
      left: 0;
      top: 0;
      display: none;
      align-items: center;
      gap: 5px;
      padding: 4px 9px 4px 6px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      color: #0b0b0d;
      background: var(--gold);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--gold) 28%, transparent), 0 6px 18px rgba(0, 0, 0, 0.4);
      white-space: nowrap;
      will-change: transform;
    }
    .badge svg {
      width: 13px;
      height: 13px;
    }
    .badge.listening {
      background: var(--cyan);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--cyan) 30%, transparent), 0 6px 18px rgba(0, 0, 0, 0.4);
    }
    .badge.speaking {
      animation: pulse 0.9s ease-in-out infinite;
    }
    @keyframes pulse {
      50% {
        box-shadow: 0 0 0 7px color-mix(in srgb, var(--gold) 16%, transparent), 0 6px 18px rgba(0, 0, 0, 0.4);
      }
    }
    .subs {
      position: absolute;
      left: 0;
      top: 0;
      display: none;
      max-width: 340px;
      padding: 9px 12px;
      border-radius: 12px;
      font-size: 13px;
      line-height: 1.42;
      color: #fff;
      border-color: color-mix(in srgb, var(--gold) 40%, transparent);
      will-change: transform;
    }
    .subs b {
      display: block;
      font-size: 10px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--gold);
      margin-bottom: 3px;
    }
    .you {
      position: absolute;
      left: 0;
      top: 0;
      display: none;
      max-width: 320px;
      padding: 8px 12px;
      border-radius: 14px 14px 4px 14px;
      font-size: 12.5px;
      line-height: 1.4;
      color: #0b0b0d;
      background: color-mix(in srgb, var(--cyan) 88%, #fff);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
      will-change: transform;
    }
    svg.arc {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      overflow: visible;
      pointer-events: none;
    }
    svg.arc path {
      fill: none;
      stroke: var(--cyan);
      stroke-width: 2;
      stroke-dasharray: 6 7;
      animation: flow 0.8s linear infinite;
      filter: drop-shadow(0 0 4px rgba(127, 214, 255, 0.7));
    }
    @keyframes flow {
      to {
        stroke-dashoffset: -13;
      }
    }
    @media (max-width: 720px) {
      .panel {
        right: 10px;
        bottom: 66px;
        padding: 8px;
        border-radius: 999px;
        max-width: calc(100% - 150px);
      }
      .mic {
        width: 64px;
        height: 64px;
        flex-basis: 64px;
      }
      .ic-wrap svg {
        width: 26px;
        height: 26px;
      }
      .panel.off .info,
      .panel.off .tools {
        display: none;
      }
      .panel.off.resume .info {
        display: flex;
      }
      .tools .ptt {
        display: none;
      }
      .err {
        bottom: 150px;
        right: 10px;
        left: 10px;
        max-width: none;
      }
      .subs,
      .you {
        max-width: 240px;
        font-size: 12px;
      }
    }
  `;

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  override connectedCallback(): void {
    super.connectedCallback();
    // Window + capture, registered before the walk rig's own listener so hold-V works in Walk too.
    window.addEventListener("keydown", this.onKeyDown, true);
    window.addEventListener("keyup", this.onKeyUp, true);
    window.addEventListener("blur", this.onBlur);
    (window as unknown as { __officeVoice?: unknown }).__officeVoice = this.debugApi();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKeyDown, true);
    window.removeEventListener("keyup", this.onKeyUp, true);
    window.removeEventListener("blur", this.onBlur);
    // Torn down (e.g. the app unmounts the office while the gateway reconnects): release the mic,
    // but remember voice was on so the remounted office offers a one-key resume.
    const wasOn = this.on;
    this.turnOff(false);
    if (wasOn) ss("set");
    this.frameUnsub?.();
    this.frameUnsub = null;
    this.highlight?.dispose();
    this.highlight = null;
  }

  protected override updated(changed: PropertyValues): void {
    if (changed.has("scene")) {
      this.frameUnsub?.();
      this.frameUnsub = null;
      this.highlight?.dispose();
      this.highlight = null;
      if (this.scene) {
        this.highlight = new FocusHighlight(this.scene.scene);
        this.frameUnsub = this.scene.onFrame(() => this.onFrame());
        // Remounted while voice was on (gateway reconnect / page reload): come back on by itself.
        if (ss("get") && !this.on && !this.starting) void this.autoResume();
      }
    }
  }

  // ── Public hooks (office-3d-view) ─────────────────────────────────────────

  get active(): boolean {
    return this.on;
  }

  /** Click / E on an agent: pin voice focus to it until you walk away. */
  pin(agentId: string | null): void {
    if (!this.on) return;
    this.pinned = agentId;
  }

  // ── Voice on / off ────────────────────────────────────────────────────────

  async toggle(): Promise<void> {
    if (this.on) this.turnOff();
    else await this.turnOn();
  }

  /**
   * Reconnect-safe resume: reopen the mic (permission is already granted, so no prompt), restore
   * mute, then pick up every note still waiting for a reply. If the browser keeps audio locked
   * until a gesture (autoplay policy), the first click / key press unlocks it.
   */
  private async autoResume(): Promise<void> {
    const wasMuted = (() => {
      try {
        return sessionStorage.getItem(MUTED_KEY) === "1";
      } catch {
        return false;
      }
    })();
    await this.turnOn();
    if (!this.on) {
      this.resumeHint = true; // mic couldn't reopen without a gesture: press V
      return;
    }
    this.resumed = true;
    if (wasMuted) this.setMuted(true);
    if (this.ctx && this.ctx.state !== "running") {
      this.needsSound = true;
      const unlock = () => {
        window.removeEventListener("pointerdown", unlock, true);
        window.removeEventListener("keydown", unlock, true);
        if (this.ctx) void unlockAudio(this.ctx).then(() => (this.needsSound = this.ctx?.state !== "running"));
      };
      window.addEventListener("pointerdown", unlock, true);
      window.addEventListener("keydown", unlock, true);
    }
    for (const p of readPending()) void this.ctl.resume(p);
  }

  async turnOn(): Promise<void> {
    if (this.on || this.starting) return;
    this.error = null;
    this.starting = true;
    // Everything audio happens inside this click (iOS unlock).
    const ctx = voiceAudioContext();
    if (!ctx) {
      this.error = micErrorText("unsupported");
      this.starting = false;
      return;
    }
    this.ctx = ctx;
    void unlockAudio(ctx);
    this.spatial ??= new SpatialVoice(ctx, SPATIAL_DEFAULTS);
    this.mic = new OfficeMic(ctx, {
      onStart: () => this.onSpeechStart(),
      onUtterance: (wav) => void this.onUtterance(wav),
      onDiscard: () => {
        this.browserListen?.abort();
        this.browserListen = null;
        this.ctl.speechDiscard();
      },
      onLevel: (level, speaking) => this.paintMeter(level, speaking),
    });
    this.mic.pushToTalk = this.ptt;
    try {
      await this.mic.start();
      if (ctx.state !== "running") await ctx.resume().catch(() => undefined);
      this.on = true;
      this.resumeHint = false;
      ss("set");
      this.muted = false;
    } catch (err) {
      const code = ((err as { code?: MicError }).code ?? "failed") as MicError;
      this.error = micErrorText(code, err instanceof Error ? err.message : undefined);
      this.mic = null;
    } finally {
      this.starting = false;
    }
  }

  /** `explicit` = the user turned voice off (forget it); false = torn down by a remount (keep for resume). */
  turnOff(explicit = true): void {
    if (explicit) {
      ss("del");
      writePending([]);
      try {
        sessionStorage.removeItem(MUTED_KEY);
      } catch {
        /* ignore */
      }
    }
    this.resumeHint = false;
    this.mic?.stop();
    this.mic = null;
    this.browserListen?.abort();
    this.browserListen = null;
    this.ctl.shutdown();
    this.on = false;
    this.pinned = null;
    this.focusRes = null;
    this.focusId = null;
    this.highlight?.setTarget(null);
    this.paintOverlay(null);
  }

  private setMuted(m: boolean): void {
    this.muted = m;
    try {
      if (m) sessionStorage.setItem(MUTED_KEY, "1");
      else sessionStorage.removeItem(MUTED_KEY);
    } catch {
      /* ignore */
    }
    this.mic?.setMuted(m);
    if (m) this.ctl.speechDiscard();
  }

  private setPtt(p: boolean): void {
    this.ptt = p;
    if (this.mic) this.mic.pushToTalk = p;
    try {
      localStorage.setItem(PTT_KEY, p ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

  // ── Speech pipeline ───────────────────────────────────────────────────────

  private onSpeechStart(): void {
    const id = this.focusRes?.id ?? null;
    this.ctl.speechStart(id);
    if (this.sttMode === "browser") {
      this.browserListen?.abort();
      this.browserListen = listenWithBrowser({});
    }
  }

  private async onUtterance(wav: Blob): Promise<void> {
    if (this.sttMode === "browser" && this.browserListen) {
      const l = this.browserListen;
      this.browserListen = null;
      const text = await l.stop();
      this.ctl.utterance(null, text);
      return;
    }
    this.ctl.utterance(wav);
  }

  private async transcribe(wav: Blob): Promise<string> {
    const local = await transcribeWavOnDevice(wav).catch(() => null);
    if (local) return local;
    try {
      return await transcribeOnGateway(wav);
    } catch (err) {
      // Server STT down → switch to the browser's speech service for the next utterances.
      if (err instanceof SttError && (err.code === "network" || err.code === "engine") && speechRecognitionCtor()) {
        this.sttMode = "browser";
        throw new Error(`${err.message.replace(/^Speech-to-text failed:\s*/i, "")} — switched to browser speech, say it again`);
      }
      throw err;
    }
  }

  private async speak(agentId: string, text: string, signal: AbortSignal): Promise<"ended" | "stopped"> {
    const spatial = this.spatial;
    if (!spatial) throw new Error("audio off");
    const say = speakableText(text);
    if (!say) return "ended";
    const bytes = await synthAgentSpeech(say, this.ttsAgentId(agentId), signal);
    if (signal.aborted) return "stopped";
    const buf = await spatial.decode(bytes);
    if (signal.aborted) return "stopped";
    // Right after a remount the avatars may not be seated yet: wait briefly for the speaker's head.
    let head = this.headOf(agentId);
    for (let i = 0; !head && i < 40 && !signal.aborted; i++) {
      await new Promise((r) => setTimeout(r, 250));
      head = this.headOf(agentId);
    }
    head ??= { x: 0, y: 1.6, z: 0 };
    const h = spatial.play(agentId, buf, head);
    signal.addEventListener("abort", () => h.stop(), { once: true });
    return await h.done;
  }

  /** Contractor desks speak with their run's agent voice. */
  private ttsAgentId(id: string): string {
    const a = this.agents.find((x) => x.id === id);
    return (a?.contractor ? a.run?.agentId : a?.id) || id;
  }

  // ── Keys ─────────────────────────────────────────────────────────────────

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.suspended || e.metaKey || e.ctrlKey || e.altKey || !this.isConnected || !this.scene || this.clientWidth === 0) return;
    if (isTypingTarget(e)) return;
    const k = keyName(e);
    // V while voice is off turns it on (a key press is a user gesture — works in Walk where the
    // mouse is pointer-locked and can't reach the HUD). Shift+V turns it off.
    if (k === "v" && !this.on) {
      e.preventDefault();
      if (!e.repeat) void this.turnOn();
      return;
    }
    if (!this.on) return;
    if (k === "v" && e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) this.turnOff();
      return;
    }
    if (k === "v") {
      e.preventDefault();
      if (e.repeat) return;
      if (!this.ptt) {
        // Holding V while hands-free = talk now (skip the VAD start delay).
        this.mic?.pttDown();
        this.holdFromVad = true;
        if (this.mic) this.mic.pushToTalk = true;
      } else this.mic?.pttDown();
    } else if (k === "m") {
      e.preventDefault();
      if (!e.repeat) this.setMuted(!this.muted);
    }
  };
  private holdFromVad = false;

  private onKeyUp = (e: KeyboardEvent): void => {
    if (!this.on || keyName(e) !== "v") return;
    this.mic?.pttUp();
    if (this.holdFromVad && this.mic) {
      this.mic.pushToTalk = this.ptt;
      this.holdFromVad = false;
    }
  };

  private onBlur = (): void => {
    if (this.mic && (this.ptt || this.holdFromVad)) this.mic.pttUp();
  };

  // ── Per frame ────────────────────────────────────────────────────────────

  private headOf(id: string): { x: number; y: number; z: number } | null {
    const t = this.scene?.voiceTargets().find((x) => x.id === id);
    return t ? { x: t.head.x, y: t.head.y, z: t.head.z } : null;
  }

  /** Listener point: the camera in Walk; the camera's look point (raised to ear height) otherwise. */
  private listenerPose(): { pos: THREE.Vector3; forward: THREE.Vector3; up: THREE.Vector3; mode: CamMode } | null {
    const s = this.scene;
    if (!s) return null;
    const cam = s.camera;
    const mode = s.cameraMode as CamMode;
    cam.getWorldDirection(this.fwd);
    this.up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    if (mode === "walk") this.v.copy(cam.position);
    else this.v.copy(s.rig.controls.target).setY(1.6);
    return { pos: this.v, forward: this.fwd, up: this.up, mode };
  }

  private onFrame(): void {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastT) / 1000);
    this.lastT = now;
    if (!this.on || !this.scene) {
      this.highlight?.setTarget(null);
      this.highlight?.update(dt, now / 1000);
      return;
    }
    const pose = this.listenerPose();
    if (!pose) return;
    const targets = this.scene.voiceTargets();
    const res = selectFocus({
      listener: pose.pos,
      forward: pose.forward,
      walk: pose.mode === "walk",
      // In Walk you can't talk through walls; from above (Overview / Room) everyone in range can hear.
      agents: targets.map((t) => ({
        id: t.id,
        pos: t.root.position,
        blocked: pose.mode === "walk" && this.scene!.wallBetween(pose.pos.x, pose.pos.z, t.root.position.x, t.root.position.z),
      })),
      current: this.focusRes?.id ?? null,
      pinned: this.pinned,
      locked: this.ctl.locked,
    });
    if (res.pinDropped) this.pinned = null;
    this.focusRes = res;
    // Who is talking / being talked to drives the outline colour + pulse.
    const speakingId = this.spatial?.playing?.agentId ?? null;
    const shownId = speakingId ?? res.id;
    const root = shownId ? (targets.find((t) => t.id === shownId)?.root ?? null) : null;
    const hl = this.highlight;
    if (hl) {
      hl.setTarget(root);
      const reach = shownId === res.id ? res.reach : 0.6;
      hl.setStrength(res.reason === "locked" ? Math.max(0.55, reach) : 0.2 + 0.8 * reach);
      hl.speaking = !!speakingId && speakingId === shownId;
      hl.listening = !!this.ctl.locked && this.ctl.locked === shownId;
      hl.update(dt, now / 1000);
    }
    // Spatial audio: listener follows the camera / look point every frame.
    if (this.spatial) {
      this.spatial.setPose({ pos: pose.pos, forward: pose.forward, up: pose.up });
      if (speakingId) {
        const head = targets.find((t) => t.id === speakingId)?.head;
        if (head) {
          this.spatial.setSourcePos(head);
          if (now - this.lastGainAt > 250) {
            this.lastGainAt = now;
            const d = head.distanceTo(pose.pos);
            this.gainLog.push({ t: Date.now(), agentId: speakingId, distance: +d.toFixed(2), gain: +distanceGain(d).toFixed(4), outRms: +this.spatial.outputRms().toFixed(5), mode: pose.mode });
            if (this.gainLog.length > 2000) this.gainLog.splice(0, 500);
          }
        }
      }
    }
    if (this.mic) this.mic.ducking = !!speakingId;
    // Lit state only when something visible changes.
    const step = Math.round(res.reach * 20);
    if (res.id !== this.focusId) this.focusId = res.id;
    if (step !== this.reachStep) this.reachStep = step;
    const hint = res.id ? null : res.nearestId && Number.isFinite(res.nearestDistance) ? res.nearestId : null;
    if (hint !== this.nearestHint) this.nearestHint = hint;
    this.paintOverlay(res);
  }

  /** Badge over the focused head, subtitles by the speaking agent, your bubble + comms arc. */
  private paintOverlay(res: FocusResult | null): void {
    const root = this.renderRoot as ShadowRoot | undefined;
    const badge = root?.querySelector<HTMLElement>(".badge");
    const subs = root?.querySelector<HTMLElement>(".subs");
    const you = root?.querySelector<HTMLElement>(".you");
    const arc = root?.querySelector<SVGPathElement>("svg.arc path");
    if (!badge || !subs || !you || !arc) return;
    const s = this.scene;
    const W = this.clientWidth;
    const H = this.clientHeight;
    const place = (id: string | null) => (id && s ? s.agentScreen(id) : null);
    // Badge.
    const fp = res?.id ? place(res.id) : null;
    if (fp && this.on) {
      const st = this.ctl.states.get(res!.id!) ?? "idle";
      badge.style.display = "flex";
      badge.style.transform = `translate(${fp.x}px,${fp.y - (this.mobile ? 52 : 64)}px) translate(-50%,-100%)`;
      badge.className = `badge ${st === "listening" ? "listening" : st === "speaking" ? "speaking" : ""}`;
      badge.style.opacity = String(0.45 + 0.55 * (res!.reason === "locked" ? 1 : res!.reach));
      const label = badge.querySelector("span");
      const txt = st === "idle" ? "Voice" : STATE_LABEL[st];
      if (label && label.textContent !== txt) label.textContent = txt;
    } else badge.style.display = "none";
    // Subtitles near the speaking agent.
    const playing = this.spatial?.playing?.agentId ?? null;
    const recent = this.recentReply && performance.now() < this.recentReply.until ? this.recentReply.agentId : null;
    const sp = playing ?? recent;
    const subsId = sp ?? [...this.ctl.states].find(([, v]) => v === "thinking")?.[0] ?? null;
    const subText = sp ? this.ctl.subtitles.get(sp) : null;
    const pp = place(sp);
    if (pp && subText && this.on) {
      subs.style.display = "block";
      const w = subs.offsetWidth || 300;
      const x = Math.max(8, Math.min(W - w - 8, pp.x + 70));
      const y = Math.max(60, Math.min(H - (subs.offsetHeight || 80) - 80, pp.y - 30));
      subs.style.transform = `translate(${x}px,${y}px)`;
      const name = this.agents.find((a) => a.id === sp)?.name ?? "";
      const p = subs.querySelector("p");
      const b = subs.querySelector("b");
      const short = subText.length > 260 ? `${subText.slice(0, 260)}…` : subText;
      if (p && p.textContent !== short) p.textContent = short;
      if (b && b.textContent !== name) b.textContent = name;
    } else subs.style.display = "none";
    void subsId;
    // Your speech bubble + arc toward the agent.
    const bub = this.bubble && performance.now() < this.bubble.until ? this.bubble : null;
    const bp = bub ? place(bub.agentId) : null;
    if (bub && this.on) {
      you.style.display = "block";
      const w = you.offsetWidth || 260;
      const h = you.offsetHeight || 40;
      const x = Math.max(8, Math.min(W - w - 8, W / 2 - w / 2));
      const y = H - h - (this.mobile ? 170 : 120);
      you.style.transform = `translate(${x}px,${y}px)`;
      if (you.textContent !== bub.text) you.textContent = bub.text;
      if (bp) {
        const sx = x + w / 2;
        const sy = y;
        const cx = (sx + bp.x) / 2;
        const cy = Math.min(sy, bp.y) - 80;
        arc.setAttribute("d", `M${sx.toFixed(1)},${sy.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${bp.x.toFixed(1)},${(bp.y - 8).toFixed(1)}`);
        arc.style.display = "";
      } else arc.style.display = "none";
    } else {
      you.style.display = "none";
      arc.style.display = "none";
    }
  }

  private paintMeter(level: number, speaking: boolean): void {
    const m = this.renderRoot?.querySelector<HTMLElement>(".meter");
    if (!m) return;
    m.classList.toggle("live", speaking);
    const bars = m.querySelectorAll("i");
    const v = Math.min(1, level * 9);
    bars.forEach((b, i) => {
      const k = Math.max(0, Math.min(1, v * 1.6 - i * 0.12 + (i % 2 ? 0.05 : 0)));
      (b as HTMLElement).style.height = `${3 + k * 9}px`;
    });
  }

  // ── Proof / automation hook ──────────────────────────────────────────────

  private debugApi() {
    return {
      state: () => ({
        on: this.on,
        muted: this.muted,
        ptt: this.ptt,
        sttMode: this.sttMode,
        focus: this.focusRes,
        pinned: this.pinned,
        locked: this.ctl.locked,
        states: Object.fromEntries(this.ctl.states),
        log: this.ctl.log.slice(-20),
        speaking: this.spatial?.playing?.agentId ?? null,
        resumed: this.resumed,
        queued: Object.fromEntries([...this.ctl.states.keys()].map((k) => [k, this.ctl.queued(k)]).filter(([, n]) => (n as number) > 0)),
        inFlight: [...this.ctl.states.keys()].filter((k) => this.ctl.inFlight(k)),
        needsSound: this.needsSound,
        audioState: this.ctx?.state ?? null,
        pending: readPending().map((p) => ({ agentId: p.agentId, sent: p.sent, ageMs: Date.now() - p.at })),
        error: this.error,
      }),
      gainLog: () => this.gainLog.slice(),
      clearGainLog: () => {
        this.gainLog = [];
      },
      outputRms: () => this.spatial?.outputRms() ?? 0,
      pin: (id: string | null) => this.pin(id),
      toggle: () => this.toggle(),
      /** Re-speak the last reply of `agentId` (proof: measure gain at several distances). */
      replay: (agentId: string) => {
        const t = this.ctl.subtitles.get(agentId);
        if (!t) return false;
        const ac = new AbortController();
        void this.speak(agentId, t, ac.signal).catch(() => undefined);
        return true;
      },
      distanceGain,
      focusDefaults: FOCUS_DEFAULTS,
      /** Proof: record what you hear (spatial replies) + the mic into a webm. */
      recordStart: () => {
        if (!this.ctx || !this.spatial) return false;
        const dest = this.ctx.createMediaStreamDestination();
        this.spatial.monitor = dest;
        if (this.mic) {
          const g = this.ctx.createGain();
          g.gain.value = 0.6;
          g.connect(dest);
          this.mic.tap(g);
        }
        const chunks: Blob[] = [];
        const rec = new MediaRecorder(dest.stream, { mimeType: "audio/webm" });
        rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
        rec.start(250);
        this.recorder = { rec, chunks };
        return true;
      },
      recordStop: async (): Promise<string | null> => {
        const r = this.recorder;
        if (!r) return null;
        this.recorder = null;
        await new Promise<void>((res) => {
          r.rec.onstop = () => res();
          r.rec.stop();
        });
        if (this.spatial) this.spatial.monitor = null;
        const buf = new Uint8Array(await new Blob(r.chunks, { type: "audio/webm" }).arrayBuffer());
        let bin = "";
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return btoa(bin);
      },
    };
  }

  // ── Render ───────────────────────────────────────────────────────────────

  private renderChip() {
    if (this.on && this.needsSound) return html`<div class="chip" data-voice-needs-sound>Voice back on — click or press any key to enable sound</div>`;
    if (!this.on && this.resumeHint && !this.starting)
      return html`<div class="chip" data-voice-resume>Voice paused (the office reloaded) — ${this.mobile ? "tap the mic" : html`press <kbd>V</kbd>`} to resume</div>`;
    if (!this.on) return html`<div class="chip dim">${this.starting ? "Opening the mic…" : "Voice off — talk to the agent nearest you"}</div>`;
    if (this.muted) {
      // Muted, but keep showing what the agent is doing (thinking / speaking / queued notes).
      const id = this.focusId ?? [...this.ctl.states].find(([, v]) => v !== "idle")?.[0] ?? null;
      const st = id ? (this.ctl.states.get(id) ?? "idle") : "idle";
      const q = id ? this.ctl.queued(id) : 0;
      return html`<div class="chip dim">Muted — press <kbd>M</kbd> to talk${st !== "idle" || q ? html` <span class="st ${st}">${STATE_LABEL[st]}${q ? ` +${q}` : ""}</span>` : nothing}</div>`;
    }
    const a = this.focusId ? this.agents.find((x) => x.id === this.focusId) : undefined;
    if (!a) {
      const n = this.nearestHint ? this.agents.find((x) => x.id === this.nearestHint) : undefined;
      return html`<div class="chip dim">No agent in range${n ? html` — move closer to ${n.name}` : " — move closer"}</div>`;
    }
    const st = this.ctl.states.get(a.id) ?? "idle";
    const q = this.ctl.queued(a.id);
    return html`<div class="chip" data-voice-focus=${a.id}>
      <span style="overflow:hidden;text-overflow:ellipsis">Talking to ${a.name}</span>
      <span class="st ${st}">${STATE_LABEL[st]}${q ? ` +${q}` : ""}</span>
    </div>`;
  }

  override render() {
    void this.tick;
    const reach = this.on && this.focusId ? this.reachStep / 20 : 0;
    const C = 2 * Math.PI * 24;
    const talking = !!this.mic?.speaking;
    const quality = !this.on ? "" : !this.focusId ? "Out of range" : reach > 0.8 ? "Heard clearly" : reach > 0.4 ? "Heard" : "Faint — move closer";
    const lastErr = [...this.ctl.log].reverse().find((l: VoiceLogEntry) => l.kind === "error" && Date.now() - l.at < 8000);
    const err = this.error ?? lastErr?.text ?? null;
    return html`
      <svg class="arc" aria-hidden="true"><path style="display:none"></path></svg>
      <div class="badge" aria-hidden="true">${icons.mic}<span>Voice</span></div>
      <div class="subs glass" role="status" aria-live="polite"><b></b><p style="margin:0"></p></div>
      <div class="you" aria-hidden="true"></div>
      ${err
        ? html`<div class="err glass" role="alert">${icons.alertCircle}<span>${err}</span><button aria-label="Dismiss" @click=${() => {
            this.error = null;
            if (lastErr) lastErr.at = 0;
            this.tick++;
          }}>${icons.x}</button></div>`
        : nothing}
      <div class="panel glass ${this.on ? "on" : "off"} ${!this.on && this.resumeHint ? "resume" : ""}" data-voice-panel>
        <button
          class="mic ${this.on ? "on" : ""} ${talking ? "talking" : ""} ${this.muted ? "muted" : ""}"
          aria-pressed=${this.on ? "true" : "false"}
          aria-label=${this.on ? "Turn voice off" : "Turn voice on (opens the microphone)"}
          title=${this.on ? "Voice on — click (or Shift+V) to turn off" : "Voice: talk to the nearest agent (V)"}
          data-voice-toggle
          @click=${() => void this.toggle()}
        >
          <svg class="reach" viewBox="0 0 52 52" aria-hidden="true">
            <circle class="bg" cx="26" cy="26" r="24"></circle>
            <circle class="fg" cx="26" cy="26" r="24" stroke-dasharray=${C.toFixed(1)} stroke-dashoffset=${(C * (1 - reach)).toFixed(1)} style="opacity:${0.35 + 0.65 * reach}"></circle>
          </svg>
          <span class="ic-wrap">${this.muted ? icons.volumeMute : icons.mic}</span>
        </button>
        <div class="info">
          ${this.renderChip()}
          <div class="sub">
            <span class="meter ${talking ? "live" : ""}" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
            <span data-voice-reach=${reach.toFixed(2)}>${this.on ? `${quality}${this.focusRes?.id && Number.isFinite(this.focusRes.distance) ? ` · ${this.focusRes.distance.toFixed(1)} m` : ""}` : this.mobile ? "Tap the mic" : html`Press <kbd>V</kbd> to start`}</span>
            ${this.sttMode === "browser" ? html`<span title="Server speech-to-text is unavailable">Browser STT</span>` : nothing}
          </div>
        </div>
        ${this.on
          ? html`<div class="tools">
              <button class="tool ptt" aria-pressed=${this.ptt ? "true" : "false"} title="Push-to-talk: hold V to talk (otherwise the mic is open and listens for speech)" @click=${() => this.setPtt(!this.ptt)}>${icons.radio}<span>PTT</span></button>
              <button class="tool" aria-pressed=${this.muted ? "true" : "false"} title="Mute (M)" aria-label=${this.muted ? "Unmute" : "Mute"} @click=${() => this.setMuted(!this.muted)}>${this.muted ? icons.volumeMute : icons.volumeUp}</button>
            </div>`
          : nothing}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "office-voice-layer": OfficeVoiceLayer;
  }
}
