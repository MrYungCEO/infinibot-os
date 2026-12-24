/**
 * Workspace voice: the composer buttons (<ws-voice-tools>) and the panel above
 * the composer (<ws-voice-panel>).
 *
 *   Dictate   mic → words stream into the composer (lib/stt/streaming-dictation,
 *             local gateway speech-to-text first)
 *   Call      hands-free voice call bound to THIS workspace session, so the
 *             selected model/agent answers and the transcript lands in the
 *             conversation (<chat-call-button> → voice call session)
 *   Transcribe  audio/video file → timestamped transcript saved in the workspace
 *
 * No new engines: everything rides the voice stack the Voice page uses.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import type { GatewayBrowserClient } from "../gateway";
import { icons } from "../icons";
import { openCapture } from "../lib/stt/audio-capture.js";
import { StreamingDictation, type DictationPhase } from "../lib/stt/streaming-dictation.js";
import { SttSession, transcribeOnGateway } from "../lib/stt/stt-service.js";
import { encodeWav } from "../lib/stt/audio-capture.js";
import {
  WS_TRANSCRIBE_EVENT,
  downloadText,
  transcribeFile,
  transcribeJob,
  type TranscribeJob,
} from "../lib/workspace-voice-store.js";
import { VOICE_CALL_STATE_EVENT, voiceCall } from "../views/voice-robovoice/call-store.js";
import type { TranscriptLine } from "../views/voice-robovoice/console-state.js";
import "./chat-call-button";

const BARGE_KEY = "ib.voice.bargeIn";

const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

@customElement("ws-voice-tools")
export class WsVoiceTools extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property() sessionKey = "";
  @property() directoryId = "";
  @property() draft = "";
  @property({ type: Boolean }) disabled = false;
  /** Composer text changed by dictation. */
  @property({ attribute: false }) onDictate: (text: string, final: boolean) => void = () => undefined;
  /** The call ended: reload the conversation so the spoken turns show. */
  @property({ attribute: false }) onCallEnded: () => void = () => undefined;

  @state() private phase: DictationPhase = "idle";
  @state() private dictError = "";
  @state() private job: TranscribeJob = transcribeJob.get();
  @state() private onCall = false;

  private stt: SttSession | null = null;
  private dictation: StreamingDictation | null = null;
  private wasOnCall = false;

  static styles = css`
    :host { display: inline-flex; align-items: center; gap: 2px; position: relative; }
    button.ib {
      display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; border: 0;
      background: transparent; color: var(--muted, #a1a1aa); cursor: pointer; border-radius: 8px; position: relative;
    }
    button.ib svg { width: 18px; height: 18px; }
    button.ib:hover:not(:disabled) { background: var(--wc-hover, rgba(255,255,255,.06)); color: var(--text-strong, #fff); }
    button.ib:focus-visible { outline: 2px solid var(--g-primary, #d4af37); outline-offset: 1px; }
    button.ib:disabled { opacity: .4; cursor: default; }
    button.ib.rec { color: #fca5a5; background: color-mix(in srgb, #ef4444 16%, transparent); }
    button.ib.rec::after {
      content: ""; position: absolute; inset: 2px; border-radius: 8px; border: 1px solid #ef4444; opacity: .6;
      animation: wsv-pulse 1.4s ease-out infinite;
    }
    @keyframes wsv-pulse { from { transform: scale(.9); opacity: .7; } to { transform: scale(1.25); opacity: 0; } }
    .err {
      position: absolute; bottom: calc(100% + 8px); left: 0; z-index: 30; width: max-content; max-width: 260px; padding: 7px 10px;
      border-radius: 8px; font-size: 12px; line-height: 1.35; color: var(--text, #f4f4f5); background: var(--card, #18181b);
      border: 1px solid color-mix(in srgb, #f87171 55%, transparent);
    }
    input[type="file"] { display: none; }
    @media (prefers-reduced-motion: reduce) { button.ib.rec::after { animation: none; } }
  `;

  private onJob = () => (this.job = transcribeJob.get());
  private onCallState = () => {
    const s = voiceCall.state;
    this.onCall = s.sessionKey === this.sessionKey && voiceCall.inProgress();
    if (this.wasOnCall && !this.onCall) setTimeout(() => this.onCallEnded(), 600);
    this.wasOnCall = this.onCall;
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(WS_TRANSCRIBE_EVENT, this.onJob);
    window.addEventListener(VOICE_CALL_STATE_EVENT, this.onCallState);
    this.stt = new SttSession(() => undefined);
    this.dictation = new StreamingDictation(
      {
        openCapture: () => openCapture(),
        transcribePartial: (audio) => transcribeOnGateway(encodeWav(audio)),
        transcribeFinal: async (audio) => (await this.stt!.transcribeAudio(audio)).text,
        setInterval: (fn, ms) => window.setInterval(fn, ms),
        clearInterval: (h) => window.clearInterval(h as number),
      },
      {
        onPhase: (p, err) => {
          this.phase = p;
          this.dictError = p === "error" ? err || "Dictation failed" : "";
        },
        onText: (text, final) => this.onDictate(text, final),
      },
    );
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(WS_TRANSCRIBE_EVENT, this.onJob);
    window.removeEventListener(VOICE_CALL_STATE_EVENT, this.onCallState);
    this.dictation?.cancel();
    this.stt?.dispose();
  }

  private toggleDictation() {
    if (this.phase === "listening") void this.dictation?.stop();
    else if (this.phase === "idle" || this.phase === "error") void this.dictation?.start(this.draft);
  }

  private onFile(e: Event) {
    const el = e.target as HTMLInputElement;
    const f = el.files?.[0];
    el.value = "";
    if (f && this.client) void transcribeFile(this.client, f, this.directoryId || null);
  }

  render() {
    const listening = this.phase === "listening";
    const busyDict = this.phase === "starting" || this.phase === "finishing";
    const working = this.job.phase === "working";
    const dictTitle = listening ? "Stop dictation" : busyDict ? "Working…" : "Dictate: speak and the words appear in the message box";
    return html`
      <button class="ib ${listening ? "rec" : ""}" type="button" data-testid="workspace-dictate" data-phase=${this.phase}
        title=${dictTitle} aria-label=${dictTitle} aria-pressed=${listening ? "true" : "false"}
        ?disabled=${this.disabled || busyDict || this.onCall} @click=${() => this.toggleDictation()}>
        ${busyDict ? icons.loader : listening ? icons.micOff : icons.mic}
      </button>
      <chat-call-button .sessionKey=${this.sessionKey} source="workspace" ?disabled=${this.disabled || !this.sessionKey}></chat-call-button>
      <button class="ib" type="button" data-testid="workspace-transcribe-file" title="Transcribe an audio or video file"
        aria-label="Transcribe an audio or video file" ?disabled=${this.disabled || working || !this.client}
        @click=${() => this.renderRoot.querySelector<HTMLInputElement>("input[type=file]")?.click()}>
        ${working ? icons.loader : icons.captions}
      </button>
      <input type="file" accept="audio/*,video/*,.wav,.mp3,.m4a,.ogg,.webm,.mp4,.mov,.mkv" data-testid="workspace-transcribe-input" @change=${(e: Event) => this.onFile(e)} />
      ${this.dictError ? html`<span class="err" role="status" data-testid="workspace-dictate-error">${this.dictError}</span>` : nothing}
    `;
  }
}

@customElement("ws-voice-panel")
export class WsVoicePanel extends LitElement {
  @property() sessionKey = "";
  @property() modelLabel = "";
  @property({ attribute: false }) onOpenFile: (path: string) => void = () => undefined;

  @state() private call = voiceCall.state;
  @state() private job: TranscribeJob = transcribeJob.get();
  @state() private muted = false;
  @state() private barge = (() => {
    try {
      return localStorage.getItem(BARGE_KEY) !== "0";
    } catch {
      return true;
    }
  })();
  @state() private copied = false;

  private unsub: (() => void) | null = null;

  static styles = css`
    :host { display: block; }
    .card {
      border: 1px solid color-mix(in srgb, var(--g-primary, #d4af37) 28%, transparent); border-radius: 12px; padding: 10px 12px;
      background: color-mix(in srgb, var(--g-primary, #d4af37) 5%, rgba(0,0,0,.25)); font-size: 12.5px; color: var(--text, #eee);
      display: flex; flex-direction: column; gap: 8px; margin-bottom: 6px;
    }
    .row { display: flex; align-items: center; gap: 8px; }
    .row.wrap { flex-wrap: wrap; }
    .clip { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .grow { flex: 1; min-width: 0; }
    .title { font-weight: 650; display: flex; align-items: center; gap: 7px; }
    .title svg { width: 15px; height: 15px; color: var(--g-primary, #d4af37); }
    .sub { opacity: .62; font-size: 11.5px; }
    .live-dot { width: 7px; height: 7px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 0 3px rgba(34,197,94,.2); }
    .caps { display: flex; flex-direction: column; gap: 5px; max-height: 150px; overflow-y: auto; scrollbar-width: thin; }
    .cap { line-height: 1.4; }
    .cap b { font-size: 10.5px; letter-spacing: .05em; text-transform: uppercase; margin-right: 6px; opacity: .6; }
    .cap.you b { color: var(--g-primary, #d4af37); opacity: 1; }
    .cap.partial { opacity: .65; font-style: italic; }
    .empty { opacity: .55; }
    button {
      display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 999px; font: inherit; font-size: 12px;
      cursor: pointer; color: inherit; background: transparent; border: 1px solid color-mix(in srgb, var(--g-primary, #d4af37) 30%, transparent);
    }
    button svg { width: 14px; height: 14px; }
    button:hover { background: color-mix(in srgb, var(--g-primary, #d4af37) 12%, transparent); }
    button[aria-pressed="true"] { background: color-mix(in srgb, var(--g-primary, #d4af37) 20%, transparent); }
    button.end { color: #fca5a5; border-color: color-mix(in srgb, #ef4444 50%, transparent); }
    button:focus-visible { outline: 2px solid var(--g-primary, #d4af37); outline-offset: 1px; }
    button.x { border: 0; padding: 4px; }
    .segs { max-height: 130px; overflow-y: auto; display: flex; flex-direction: column; gap: 3px; scrollbar-width: thin; }
    .seg { display: flex; gap: 8px; line-height: 1.35; }
    .seg time { font-variant-numeric: tabular-nums; opacity: .55; flex: none; }
    .err { color: #f19a8c; }
    .spin { animation: wsv-spin 1s linear infinite; display: inline-flex; }
    @keyframes wsv-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsub = voiceCall.subscribe((s) => {
      this.call = s;
      if (!voiceCall.inProgress()) this.muted = false;
    });
    window.addEventListener(WS_TRANSCRIBE_EVENT, this.onJob);
    this.applyBarge();
  }
  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    window.removeEventListener(WS_TRANSCRIBE_EVENT, this.onJob);
  }
  private onJob = () => (this.job = transcribeJob.get());

  private applyBarge() {
    try {
      localStorage.setItem(BARGE_KEY, this.barge ? "1" : "0");
    } catch {
      /* private mode */
    }
  }

  private get live(): boolean {
    const s = this.call;
    return s.sessionKey === this.sessionKey && voiceCall.inProgress();
  }

  private renderCall() {
    const lines: TranscriptLine[] = this.call.transcript.slice(-8);
    const agent = this.call.agentState;
    return html`
      <div class="card" data-testid="workspace-call-panel" data-phase=${this.call.phase} data-audio-in=${String(this.call.audioIn)} data-silent-replies=${this.call.silentReplies}>
        <div class="row">
          <span class="live-dot" aria-hidden="true"></span>
          <div class="grow">
            <div class="title">${icons.audioWaveform} Voice call</div>
            <div class="sub">${this.modelLabel ? `With ${this.modelLabel}` : "With the selected workspace model"} · ${this.call.phase}${agent ? ` · ${agent}` : ""}</div>
          </div>
        </div>
        <div class="row wrap">
          <button type="button" data-testid="workspace-call-mute" aria-pressed=${this.muted ? "true" : "false"}
            title=${this.muted ? "Unmute microphone" : "Mute microphone"}
            @click=${() => { this.muted = !this.muted; void voiceCall.setMuted(this.muted); }}>
            ${this.muted ? icons.micOff : icons.mic} ${this.muted ? "Unmute" : "Mute"}
          </button>
          <button type="button" data-testid="workspace-call-barge" aria-pressed=${this.barge ? "true" : "false"}
            title="Interrupt the reply by speaking over it" @click=${() => { this.barge = !this.barge; this.applyBarge(); }}>
            ${icons.volumeMute} Barge-in ${this.barge ? "on" : "off"}
          </button>
          <button type="button" class="end" data-testid="workspace-call-end" title="End the call" @click=${() => void voiceCall.end()}>
            ${icons.phoneOff} End
          </button>
        </div>
        <div class="caps" data-testid="workspace-call-captions" aria-live="polite">
          ${lines.length
            ? lines.map((l) => html`<div class="cap ${l.who} ${l.final ? "" : "partial"}" data-who=${l.who}><b>${l.who === "you" ? "You" : "Agent"}</b>${l.text || l.stable || ""}</div>`)
            : html`<div class="empty">Listening… start speaking.</div>`}
        </div>
        ${this.call.error ? html`<div class="err" role="alert">${this.call.error}</div>` : nothing}
      </div>`;
  }

  private renderJob() {
    const j = this.job;
    if (j.phase === "idle") return nothing;
    if (j.phase === "working")
      return html`<div class="card" data-testid="workspace-transcribe-panel" data-phase="working">
        <div class="row"><span class="spin">${icons.loader}</span><div class="grow"><div class="title">Transcribing ${j.name}</div><div class="sub">${j.note}</div></div></div></div>`;
    if (j.phase === "error")
      return html`<div class="card" data-testid="workspace-transcribe-panel" data-phase="error">
        <div class="row"><div class="grow"><div class="title">Couldn't transcribe ${j.name}</div><div class="err">${j.message}</div></div>
        <button class="x" aria-label="Dismiss" @click=${() => transcribeJob.set({ phase: "idle" })}>${icons.x}</button></div></div>`;
    const base = j.name.replace(/\.[^.]+$/, "") || "transcript";
    return html`<div class="card" data-testid="workspace-transcribe-panel" data-phase="done">
      <div class="row">
        <div class="grow"><div class="title">${icons.captions} <span class="clip">Transcript: ${j.name}</span></div>
          <div class="sub">${j.segments.length} segments · ${clock(j.durationSec)}${j.files ? " · saved in transcripts/" : ""}</div></div>
        <button class="x" aria-label="Dismiss" @click=${() => transcribeJob.set({ phase: "idle" })}>${icons.x}</button>
      </div>
      <div class="row wrap">
        ${j.files ? html`<button type="button" data-testid="workspace-transcript-open" @click=${() => this.onOpenFile(j.files!.md)}>${icons.fileText} Open</button>` : nothing}
        <button type="button" data-testid="workspace-transcript-copy" @click=${async () => { await navigator.clipboard?.writeText(j.txt).catch(() => undefined); this.copied = true; setTimeout(() => (this.copied = false), 1500); }}>${icons.copy} ${this.copied ? "Copied" : "Copy"}</button>
        <button type="button" data-testid="workspace-transcript-txt" @click=${() => downloadText(`${base}.txt`, j.txt)}>${icons.download} .txt</button>
        <button type="button" data-testid="workspace-transcript-srt" @click=${() => downloadText(`${base}.srt`, j.srt, "application/x-subrip")}>${icons.download} .srt</button>
      </div>
      <div class="segs" data-testid="workspace-transcript-segments">
        ${j.segments.map((s) => html`<div class="seg"><time>${clock(s.start)}</time><span>${s.text}</span></div>`)}
      </div></div>`;
  }

  render() {
    return html`${this.live ? this.renderCall() : nothing}${this.renderJob()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "ws-voice-tools": WsVoiceTools;
    "ws-voice-panel": WsVoicePanel;
  }
}
