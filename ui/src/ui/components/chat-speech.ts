/**
 * Speech for the chat sidebar (<agent-chat-modal>) and chat mic: read-aloud
 * with this gateway's text-to-speech (/api/voice/tts) and talk with its
 * speech-to-text (/api/voice/stt). Which engine does each step — local on
 * this machine, or a provider key set in Setup › Voice — is the gateway's
 * choice; nothing here needs an account.
 *
 *   • speech strip under the header — read-aloud toggle and the voice
 *   • per-message Read / Stop
 *   • talk button in the composer: click to toggle, hold to push-to-talk;
 *     recording → processing → transcript in the composer (or auto-send)
 */

import { css, html, nothing, svg as svgPart, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from "lit";
import { SttSession, type SttSessionState } from "../lib/stt/stt-service.js";
import "./stt-settings.js";
import { loadBrowserTts, speakInBrowser } from "../lib/browser-tts.js";
import { renderSttMeter, sttStatusStyles } from "../lib/stt/stt-status.js";

import type { GatewayBrowserClient } from "../gateway";
import { gatewayHttpBase } from "../gateway-http-auth";
import { voiceErrorText, voiceFetch } from "../voice-http";
import {
  loadSpeechPrefs,
  reconcilePrefs,
  saveSpeechPrefs,
  speechChunks,
  speechGate,
  speechText,
  sttReady,
  ttsReady,
  type SpeechCatalog,
  type SpeechGate,
  type SpeechPrefs,
  LOCAL_SPEECH_CATALOG,
  SPEECH_PREFS_EVENT,
} from "./chat-speech-state";

type Host = ReactiveControllerHost &
  HTMLElement & {
    client: GatewayBrowserClient | null;
    /** Put a transcript in the composer (and send it when autoSend). */
    applyTranscript(text: string, autoSend: boolean): void;
  };

type TalkState = "idle" | "recording" | "processing" | "error";
type Catalog = SpeechCatalog;

/** Held longer than this = push-to-talk (release stops); shorter = toggle. */
const PUSH_TO_TALK_MS = 450;
/**
 * ui-targets id of the Talk control. The button below carries it as a literal;
 * a surface that renders a stand-in for the same control in another gate state
 * binds this constant instead, so the id
 * keeps exactly one literal site in the markup (see src/ui-targets tests).
 */
export const TALK_TARGET_ID = "control:chat/talk";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class ChatSpeechController implements ReactiveController {
  prefs: SpeechPrefs = loadSpeechPrefs(globalThis.localStorage);
  private catalog: Catalog | null = null;
  private loaded = false;
  private settingsOpen = false;

  /** Messages read aloud at least once (Read → Replay). */
  private played = new Set<string>();
  private speechError: string | null = null;

  // playback
  private playingKey: string | null = null;
  private pendingKey: string | null = null;
  private audio: HTMLAudioElement | null = null;
  private audioUrl: string | null = null;
  private playToken = 0;

  // talk
  talk: TalkState = "idle";
  private talkError: string | null = null;
  private talkHelp: string | null = null;
  /** The shared speech-to-text service (same engines + states as every other mic). */
  private stt: SttSession | null = null;
  private pressAt = 0;
  private lastTalkDone = false;
  private lastEngine: string | null = null;

  constructor(private readonly host: Host) {
    host.addController(this);
  }

  hostConnected(): void {
    globalThis.addEventListener?.(SPEECH_PREFS_EVENT, this.onPrefsChanged);
    void this.refresh();
  }

  hostDisconnected(): void {
    globalThis.removeEventListener?.(SPEECH_PREFS_EVENT, this.onPrefsChanged);
    this.stop();
    this.cancelRecording();
    this.stt?.dispose();
    this.stt = null;
  }

  /** Another composer saved prefs (e.g. flipped Transcribe): pick them up. */
  private onPrefsChanged = (e: Event) => {
    if ((e as CustomEvent).detail === this) return;
    this.prefs = loadSpeechPrefs(globalThis.localStorage);
    if (!this.prefs.transcribe && this.talk === "recording") this.cancelRecording();
    this.update();
  };

  private update() {
    this.host.requestUpdate();
  }

  get gate(): SpeechGate {
    return speechGate({ loaded: this.loaded, catalog: this.catalog });
  }

  private get cat(): Catalog | null {
    const g = this.gate;
    return g.kind === "ready" ? g.catalog : null;
  }

  /** The gateway's speech (one configured voice, one speech-to-text): pick them, no setup step. */
  refresh(_force = false): Promise<void> {
    this.catalog = LOCAL_SPEECH_CATALOG;
    this.loaded = true;
    const next = reconcilePrefs(
      {
        ...this.prefs,
        ttsProvider: "local",
        ttsVoice: "configured",
        ttsModel: null,
        sttProvider: "local",
        sttModel: "whisper",
      },
      LOCAL_SPEECH_CATALOG,
    );
    next.readAloud = this.prefs.readAloud;
    if (JSON.stringify(next) !== JSON.stringify(this.prefs)) this.setPrefs(next);
    else this.update();
    return Promise.resolve();
  }

  private setPrefs(p: SpeechPrefs) {
    this.prefs = p;
    saveSpeechPrefs(globalThis.localStorage, p);
    try {
      globalThis.dispatchEvent?.(new CustomEvent(SPEECH_PREFS_EVENT, { detail: this }));
    } catch {
      /* no window (tests) */
    }
    this.update();
  }

  /** Composer Transcribe toggle (persisted, shared by every composer). */
  get transcribeOn(): boolean {
    return this.prefs.transcribe === true;
  }

  setTranscribe(on: boolean): void {
    if (!on && (this.talk === "recording" || this.talk === "processing")) this.cancelRecording();
    if (!on && this.talk === "error") {
      this.talk = "idle";
      this.talkError = null;
    }
    this.setPrefs({ ...this.prefs, transcribe: on });
  }

  // --- read-aloud ----------------------------------------------------------------

  /** Called for every finished assistant reply of the visible thread. */
  onAssistantReply(key: string, text: string): void {
    if (!this.prefs.readAloud || this.gate.kind !== "ready" || !ttsReady(this.prefs, this.cat)) return;
    void this.speak(key, text);
  }

  async speak(key: string, text: string): Promise<void> {
    const c = this.cat;
    const client = this.host.client;
    if (!c || !client || this.gate.kind !== "ready" || !ttsReady(this.prefs, c)) return;
    this.stop();
    const token = ++this.playToken;
    const chunks = speechChunks(speechText(text), c.limits.ttsMaxChars || 2000);
    if (!chunks.length) return;
    this.pendingKey = key;
    this.speechError = null;
    this.update();
    // "Browser voice" chosen as the default on this device: speak locally, no server call.
    const browserVoice = loadBrowserTts();
    if (browserVoice.enabled) {
      const sig = { cancelled: false };
      this.cancelBrowserSpeech = () => {
        sig.cancelled = true;
        globalThis.speechSynthesis?.cancel();
      };
      this.played.add(key);
      this.pendingKey = null;
      this.playingKey = key;
      this.update();
      try {
        for (const chunk of chunks) {
          if (token !== this.playToken) return;
          await speakInBrowser(chunk, browserVoice.voice, sig);
        }
      } catch (e) {
        if (token === this.playToken) this.speechError = errText(e);
      } finally {
        if (token === this.playToken) {
          this.playingKey = null;
          this.update();
        }
      }
      return;
    }
    const synth = (chunk: string): Promise<Blob> => synthSpeech(chunk);
    try {
      // Synthesize one piece ahead of playback so long replies don't pause.
      let next: Promise<Blob> | null = synth(chunks[0]);
      this.played.add(key);
      for (let i = 0; i < chunks.length && next; i++) {
        const clip: Blob = await next;
        if (token !== this.playToken) return;
        next = i + 1 < chunks.length ? synth(chunks[i + 1]) : null;
        next?.catch(() => undefined);
        await this.play(token, key, clip);
        if (token !== this.playToken) return;
      }
    } catch (e) {
      if (token === this.playToken) this.speechError = errText(e);
    } finally {
      if (token === this.playToken) {
        this.playingKey = null;
        this.pendingKey = null;
        this.releaseAudio();
        this.update();
      }
    }
  }

  private play(token: number, key: string, clip: Blob): Promise<void> {
    this.releaseAudio();
    this.audioUrl = URL.createObjectURL(clip);
    const audio = new Audio(this.audioUrl);
    this.audio = audio;
    this.pendingKey = null;
    this.playingKey = key;
    this.update();
    return new Promise((resolve, reject) => {
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error("This browser could not play the audio."));
      audio.play().catch((e) => (token === this.playToken ? reject(e) : resolve()));
    });
  }

  private releaseAudio() {
    if (this.audio) {
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.pause();
      this.audio = null;
    }
    if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
    this.audioUrl = null;
  }

  private cancelBrowserSpeech: (() => void) | null = null;

  stop(): void {
    this.playToken++;
    this.cancelBrowserSpeech?.();
    this.cancelBrowserSpeech = null;
    this.releaseAudio();
    const had = this.playingKey || this.pendingKey;
    this.playingKey = null;
    this.pendingKey = null;
    if (had) this.update();
  }

  // --- talk ----------------------------------------------------------------------

  get talkBlockedReason(): string | null {
    const g = this.gate;
    if (g.kind !== "ready") return "Speech isn't ready";
    if (!this.prefs.transcribe) return "Transcribe is off — turn it on to talk";
    if (!sttReady(this.prefs, this.cat)) return "Pick a speech-to-text model";
    return null;
  }

  /** Start a talk recording (e.g. from a wake word); same gating as the button. */
  startTalk(): Promise<void> {
    return this.startRecording();
  }

  private session(): SttSession {
    this.stt ??= new SttSession((st) => this.onStt(st));
    return this.stt;
  }

  /** Mirror the shared session into this controller's talk state. */
  private onStt(st: SttSessionState) {
    const next: TalkState =
      st.phase === "recording" || st.phase === "requesting"
        ? "recording"
        : st.phase === "transcribing"
          ? "processing"
          : st.phase === "error"
            ? "error"
            : "idle";
    this.talk = next;
    this.talkError = st.error?.message ?? null;
    this.talkHelp = st.error?.help ?? null;
    const maxSec = this.cat?.limits.sttMaxSeconds || 0;
    if (st.phase === "recording" && maxSec && st.seconds >= maxSec) this.stopRecording();
    this.update();
  }

  get sttState(): SttSessionState | null {
    return this.stt?.state ?? null;
  }

  private async startRecording(): Promise<void> {
    if (this.talk === "recording" || this.talk === "processing") return;
    // Pressing the mic is the consent: switch Transcribe on instead of a dead button.
    if (!this.prefs.transcribe && this.gate.kind === "ready") this.setPrefs({ ...this.prefs, transcribe: true });
    const blocked = this.talkBlockedReason;
    if (blocked) {
      if (blocked.startsWith("Pick")) this.openSettings();
      return;
    }
    this.talkError = null;
    this.lastTalkDone = false;
    await this.session().start();
  }

  get recordSeconds(): number {
    return this.talk === "recording" ? (this.stt?.state.seconds ?? 0) : 0;
  }

  stopRecording(): void {
    if (this.talk !== "recording" || !this.stt) return;
    const s = this.stt;
    void s.stop().then((text) => {
      if (!text) return;
      this.lastTalkDone = true;
      this.lastEngine = s.state.engineLabel;
      this.update();
      this.host.applyTranscript(text, this.prefs.autoSend);
    });
  }

  cancelRecording(): void {
    this.stt?.cancel();
    if (this.talk === "recording" || this.talk === "processing") this.talk = "idle";
  }

  private onTalkDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (this.talk === "recording") {
      this.stopRecording();
      this.pressAt = 0;
      return;
    }
    this.pressAt = performance.now();
    void this.startRecording();
  };

  private onTalkUp = () => {
    if (this.talk === "recording" && this.pressAt && performance.now() - this.pressAt > PUSH_TO_TALK_MS) this.stopRecording();
    this.pressAt = 0;
  };

  private onTalkKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (this.talk === "recording") this.stopRecording();
    else void this.startRecording();
  };

  // --- settings ------------------------------------------------------------------

  openSettings(): void {
    this.settingsOpen = true;
    void this.refresh();
    this.update();
  }

  closeSettings(): void {
    this.settingsOpen = false;
    this.update();
  }

  /** Where speech is set up: Setup › Voice (local engines or provider keys). */
  goSetup() {
    const app = document.querySelector("infinibot-app") as unknown as { setTab?: (t: string) => void } | null;
    app?.setTab?.("setup");
    window.dispatchEvent(new CustomEvent("infinibot:setup-section", { detail: { section: "voice" } }));
  }

  // --- render --------------------------------------------------------------------

  renderStrip(): TemplateResult | typeof nothing {
    const g = this.gate;
    if (g.kind === "hidden") return nothing;
    const c = g.catalog;
    const ready = ttsReady(this.prefs, c);
    const voice = ready ? c.tts.find((t) => t.id === this.prefs.ttsProvider)?.voices.find((v) => v.id === this.prefs.ttsVoice) : null;
    return html`<div class="sp-wrap">
      <div class="sp-strip" data-speech-state="ready">
        <button
          class="sp-toggle ${this.prefs.readAloud ? "on" : ""}"
          role="switch"
          aria-checked=${this.prefs.readAloud ? "true" : "false"}
          title=${ready ? "Read replies aloud" : "Pick a voice first"}
          data-ib-target="control:chat/read-aloud"
          @click=${() => (ready ? this.setPrefs({ ...this.prefs, readAloud: !this.prefs.readAloud }) : this.openSettings())}
        >
          ${speakerIcon(this.prefs.readAloud)}<span>Read aloud</span>
        </button>
        <button class="sp-voice" aria-haspopup="dialog" aria-expanded=${this.settingsOpen ? "true" : "false"}
          title="Voice & speech-to-text" @click=${() => (this.settingsOpen ? this.closeSettings() : this.openSettings())}>
          <span class="sp-ell">${voice ? voice.name : "Pick a voice"}</span>${chevIcon()}
        </button>
        <span class="sp-spacer"></span>
      </div>
      ${this.speechError ? html`<div class="sp-note sp-err" role="status">${this.speechError}</div>` : nothing}
      ${this.settingsOpen ? this.renderSettings(c) : nothing}
    </div>`;
  }

  private renderSettings(c: Catalog): TemplateResult {
    const p = this.prefs;
    const tts = c.tts.find((t) => t.id === p.ttsProvider);
    const sel = (
      label: string,
      value: string | null,
      rows: Array<{ id: string; name?: string; label?: string; note?: string }>,
      on: (v: string | null) => void,
      target: string,
    ) => html`<label class="sp-field">
      <span>${label}</span>
      <select data-speech-field=${target} @change=${(e: Event) => on((e.target as HTMLSelectElement).value || null)}>
        <option value="" ?selected=${!value}>— choose —</option>
        ${rows.map(
          (r) => html`<option value=${r.id} ?selected=${r.id === value}>${r.label ?? r.name ?? r.id}${r.note ? ` · ${r.note}` : ""}</option>`,
        )}
      </select>
    </label>`;
    return html`<div class="sp-pop" role="dialog" aria-label="Speech settings">
      <div class="sp-pop-head">
        <strong>Speech</strong>
        <button class="sp-x" aria-label="Close speech settings" @click=${() => this.closeSettings()}>✕</button>
      </div>
      <div class="sp-sec">Read aloud (text-to-speech)</div>
      ${c.tts.length
        ? html`${sel("Provider", p.ttsProvider, c.tts, (v) =>
              this.setPrefs({ ...p, ttsProvider: v, ttsModel: null, ttsVoice: null, readAloud: false }), "tts-provider")}
            ${tts && tts.models.length
              ? sel("Model", p.ttsModel, tts.models, (v) => this.setPrefs({ ...p, ttsModel: v }), "tts-model")
              : nothing}
            ${tts ? sel("Voice", p.ttsVoice, tts.voices, (v) => this.setPrefs({ ...p, ttsVoice: v }), "tts-voice") : nothing}
`
        : html`<div class="sp-none">No text-to-speech is set up.</div>`}
      ${c.ttsUnavailable.length
        ? html`<div class="sp-unavail">${c.ttsUnavailable.map((u) => html`<span>${u.label}: ${u.reason}</span>`)}</div>`
        : nothing}
      <div class="sp-sec">Talk (speech-to-text)</div>
      <ib-stt-settings compact .client=${this.host.client}></ib-stt-settings>
      <label class="sp-check">
        <input type="checkbox" .checked=${p.autoSend} @change=${(e: Event) =>
          this.setPrefs({ ...p, autoSend: (e.target as HTMLInputElement).checked })} />
        Send the transcript automatically
      </label>
      <div class="sp-foot">Voices and provider keys:
        <button class="sp-link" @click=${() => this.goSetup()}>Change in Setup › Voice</button></div>
    </div>`;
  }

  /** The speech settings popover, when open (for hosts without the strip). */
  renderSettingsPopover(): TemplateResult | typeof nothing {
    const c = this.cat;
    return this.settingsOpen && c ? this.renderSettings(c) : nothing;
  }

  get settingsVisible(): boolean {
    return this.settingsOpen;
  }

  /** Read / Stop control under an assistant message. */
  renderMessageActions(key: string, text: string): TemplateResult | typeof nothing {
    const g = this.gate;
    if (g.kind !== "ready") return nothing;
    const playing = this.playingKey === key;
    const pending = this.pendingKey === key;
    const canRead = ttsReady(this.prefs, g.catalog);
    return html`<div class="sp-msg" data-speech-msg=${key}>
      ${playing || pending
        ? html`<button class="sp-mbtn active" @click=${() => this.stop()} title="Stop reading" aria-label="Stop reading">
            ${pending ? html`<span class="sp-spin" aria-hidden="true"></span>` : stopIcon()}<span>${pending ? "Preparing…" : "Stop"}</span>
          </button>`
        : html`<button class="sp-mbtn" ?disabled=${!canRead}
            title=${canRead ? "Read this reply aloud" : "Pick a voice in the speech settings"}
            aria-label="Read this reply aloud" @click=${() => void this.speak(key, text)}>
            ${playIcon()}<span>${this.played.has(key) ? "Replay" : "Read"}</span>
          </button>`}
    </div>`;
  }

  renderTalkButton(): TemplateResult | typeof nothing {
    const g = this.gate;
    if (g.kind !== "ready") return nothing;
    const blocked = this.talkBlockedReason;
    const rec = this.talk === "recording";
    const busy = this.talk === "processing";
    const off = !this.prefs.transcribe;
    const title = rec
      ? "Recording — click (or release) to stop"
      : busy
        ? "Transcribing…"
        : blocked ?? "Talk (speech-to-text) — click to toggle, hold to push-to-talk";
    return html`<button
      class="talk ${this.talk} ${off && !rec && !busy ? "off" : ""}"
      data-talk-state=${off && !rec && !busy ? "off" : blocked && !rec && !busy ? "blocked" : this.talk}
      data-ib-target="control:chat/talk"
      aria-label=${rec ? "Stop recording" : "Talk"}
      aria-pressed=${rec ? "true" : "false"}
      title=${title}
      ?disabled=${busy}
      @pointerdown=${this.onTalkDown}
      @pointerup=${this.onTalkUp}
      @pointerleave=${this.onTalkUp}
      @keydown=${this.onTalkKey}
    >
      ${busy ? html`<span class="sp-spin" aria-hidden="true"></span>` : micIcon(16)}
      ${rec ? html`<span class="talk-rec" aria-hidden="true"></span>` : nothing}
    </button>`;
  }

  /**
   * "Transcribe" pill next to the mic. Off: the mic records nothing and sends
   * no audio. On: click-to-toggle / hold-to-talk writes into the composer.
   */
  renderTranscribeToggle(): TemplateResult {
    const on = this.transcribeOn;
    return html`<button
      type="button"
      class="sp-transcribe ${on ? "on" : ""}"
      data-transcribe=${on ? "on" : "off"}
      aria-pressed=${on ? "true" : "false"}
      title=${on ? "Transcribe is on — the mic writes what you say into the message box" : "Transcribe is off — the mic won't record"}
      @click=${() => this.setTranscribe(!on)}
    ><span class="sp-transcribe-dot" aria-hidden="true"></span>Transcribe</button>`;
  }

  /** Recording / processing / error line above the composer (shared look: lib/stt/stt-status.ts). */
  renderTalkStatus(): TemplateResult | typeof nothing {
    const st = this.stt?.state;
    if (this.talk === "error" && this.talkError)
      return html`<div class="talk-status err" role="alert">
        <span>${this.talkError}${this.talkHelp ? html` <span class="talk-help">${this.talkHelp}</span>` : nothing}</span>
        <button class="sp-link" @click=${() => {
          this.stt?.dismissError();
          this.talk = "idle";
          this.talkError = null;
          this.update();
        }}>Dismiss</button>
      </div>`;
    if (st && (this.talk === "recording" || this.talk === "processing"))
      return html`<div class="talk-status ${this.talk === "recording" ? "rec" : "busy"}" role="status">
        ${renderSttMeter(st, () => {
          this.cancelRecording();
          this.update();
        })}
      </div>`;
    if (this.lastTalkDone && this.talk === "idle")
      return html`<div class="talk-status done" role="status">Transcribed${this.lastEngine ? ` · ${this.lastEngine}` : ""}</div>`;
    return nothing;
  }
}

/** Text-to-speech through this gateway's /api/voice/tts (local engine or provider key). */
async function synthSpeech(text: string): Promise<Blob> {
  const res = await voiceFetch(`${gatewayHttpBase()}/api/voice/tts`, () => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ input: text, response_format: "mp3" }),
  }));
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as unknown;
    throw new Error(`Text-to-speech: ${voiceErrorText(data, `failed (HTTP ${res.status})`)}`);
  }
  return res.blob();
}

const svg = (w: number, body: ReturnType<typeof svgPart>) => html`<svg width=${w} height=${w} viewBox="0 0 16 16" fill="none" stroke="currentColor"
  stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
function micIcon(w: number) {
  return svg(w, svgPart`<rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5"></rect><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5V15"></path>`);
}
function speakerIcon(on: boolean) {
  return svg(
    14,
    on
      ? svgPart`<path d="M2 6h2.5L8 3v10L4.5 10H2z"></path><path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.5a6 6 0 0 1 0 9"></path>`
      : svgPart`<path d="M2 6h2.5L8 3v10L4.5 10H2z"></path><path d="M11 6l3 4M14 6l-3 4"></path>`,
  );
}
function playIcon() {
  return svg(12, svgPart`<path d="M4 2.5l9 5.5-9 5.5z" fill="currentColor"></path>`);
}
function stopIcon() {
  return svg(12, svgPart`<rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor"></rect>`);
}
function chevIcon() {
  return svg(10, svgPart`<path d="M4 6l4 4 4-4"></path>`);
}

export const chatSpeechStyles = [sttStatusStyles, css`
  .sp-wrap {
    position: relative;
    z-index: 2;
  }
  .sp-strip {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 14px;
    min-height: 32px;
    font-size: 11.5px;
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 70%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--g-primary, #fbbf24) 10%, transparent);
  }
  .sp-hint {
    gap: 8px;
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 55%, transparent);
  }
  .sp-err {
    color: #fca5a5;
  }
  .sp-ell {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .sp-spacer {
    flex: 1;
  }
  .sp-link {
    color: var(--g-primary, #fbbf24);
    font-weight: 600;
    font-size: inherit;
    text-decoration: none;
    padding: 0;
    white-space: nowrap;
  }
  .sp-link:hover {
    text-decoration: underline;
  }
  .sp-toggle {
    flex-shrink: 0;
  }
  .sp-toggle,
  .sp-voice {
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 9px;
    border-radius: 999px;
    font-size: 11.5px;
    background: color-mix(in srgb, var(--g-fg, #f5f5f4) 6%, transparent);
    max-width: 48%;
    min-width: 0;
  }
  .sp-toggle.on {
    background: color-mix(in srgb, var(--g-primary, #fbbf24) 22%, transparent);
    color: var(--g-primary, #fbbf24);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--g-primary, #fbbf24) 40%, transparent);
  }
  .sp-toggle:disabled,
  .sp-mbtn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .sp-note {
    padding: 4px 14px;
    font-size: 11px;
  }
  .sp-pop {
    position: absolute;
    top: calc(100% - 2px);
    left: 10px;
    right: 10px;
    z-index: 5;
    padding: 12px;
    border-radius: 14px;
    background: rgba(12, 11, 16, 0.97);
    box-shadow:
      0 0 0 1px color-mix(in srgb, var(--g-primary, #fbbf24) 22%, transparent),
      0 18px 50px -12px rgba(0, 0, 0, 0.8);
    display: grid;
    gap: 8px;
    font-size: 12px;
    max-height: 60vh;
    overflow: auto;
  }
  .sp-pop-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .sp-x {
    width: 24px;
    height: 24px;
    border-radius: 50%;
  }
  .sp-sec {
    margin-top: 4px;
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--g-primary, #fbbf24);
  }
  .sp-field {
    display: grid;
    grid-template-columns: 70px 1fr;
    align-items: center;
    gap: 8px;
  }
  .sp-field span {
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 60%, transparent);
  }
  .sp-field select {
    min-width: 0;
    height: 28px;
    border-radius: 8px;
    border: 1px solid color-mix(in srgb, var(--g-fg, #f5f5f4) 14%, transparent);
    background: rgba(255, 255, 255, 0.04);
    color: inherit;
    font: inherit;
    padding: 0 6px;
  }
  .sp-field select option {
    background: #111;
  }
  .sp-price,
  .sp-none,
  .sp-unavail,
  .sp-foot {
    font-size: 11px;
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 55%, transparent);
  }
  .sp-unavail {
    display: grid;
    gap: 2px;
  }
  .sp-check {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .sp-foot {
    border-top: 1px solid color-mix(in srgb, var(--g-fg, #f5f5f4) 8%, transparent);
    padding-top: 8px;
  }
  .sp-msg {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: -6px;
    padding-left: 4px;
  }
  .sp-mbtn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: 11px;
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 60%, transparent);
    background: color-mix(in srgb, var(--g-fg, #f5f5f4) 5%, transparent);
  }
  .sp-mbtn:hover:not(:disabled),
  .sp-mbtn.active {
    color: var(--g-primary, #fbbf24);
    background: color-mix(in srgb, var(--g-primary, #fbbf24) 14%, transparent);
  }
  .sp-mbtn small {
    opacity: 0.7;
    font-family: "JetBrains Mono", "Fira Code", monospace;
    font-size: 10px;
  }
  .sp-spin {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid currentColor;
    border-right-color: transparent;
    animation: sp-spin 0.8s linear infinite;
    flex-shrink: 0;
  }
  @keyframes sp-spin {
    to {
      transform: rotate(360deg);
    }
  }
  .talk {
    position: relative;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    border-radius: 12px;
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 75%, transparent);
    background: color-mix(in srgb, var(--g-fg, #f5f5f4) 7%, transparent);
    touch-action: none;
    user-select: none;
  }
  .talk:hover:not(:disabled) {
    color: var(--g-primary, #fbbf24);
  }
  .talk.recording {
    color: #fff;
    background: #dc2626;
    box-shadow: 0 0 0 4px rgba(220, 38, 38, 0.25);
    animation: talk-pulse 1.2s ease-in-out infinite;
  }
  .talk.processing {
    color: var(--g-primary, #fbbf24);
  }
  .talk:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .talk[data-talk-state="blocked"] {
    opacity: 0.6;
  }
  .talk.off {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .sp-transcribe {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 0 10px;
    flex-shrink: 0;
    white-space: nowrap;
    border-radius: 8px;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: 0.01em;
    cursor: pointer;
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 60%, transparent);
    background: color-mix(in srgb, var(--g-fg, #f5f5f4) 5%, transparent);
    border: 1px solid color-mix(in srgb, var(--g-fg, #f5f5f4) 14%, transparent);
    transition: color 0.2s ease, background 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
  }
  .sp-transcribe:hover {
    color: var(--g-primary, #fbbf24);
    border-color: color-mix(in srgb, var(--g-primary, #fbbf24) 45%, transparent);
  }
  .sp-transcribe.on {
    color: var(--g-primary, #fbbf24);
    background: color-mix(in srgb, var(--g-primary, #fbbf24) 16%, transparent);
    border-color: var(--g-primary, #fbbf24);
    box-shadow: 0 0 14px color-mix(in srgb, var(--g-primary, #fbbf24) 35%, transparent);
  }
  .sp-transcribe:focus-visible {
    outline: 2px solid var(--g-primary, #fbbf24);
    outline-offset: 2px;
  }
  .sp-transcribe-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.5;
  }
  .sp-transcribe.on .sp-transcribe-dot {
    opacity: 1;
    box-shadow: 0 0 6px var(--g-primary, #fbbf24);
  }
  @media (pointer: coarse) {
    .sp-transcribe {
      min-height: 44px;
      padding: 0 12px;
    }
  }
  @keyframes talk-pulse {
    50% {
      box-shadow: 0 0 0 8px rgba(220, 38, 38, 0.12);
    }
  }
  .talk-status {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 16px 0;
    font-size: 11.5px;
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 70%, transparent);
    position: relative;
    z-index: 1;
  }
  .talk-status small {
    font-family: "JetBrains Mono", "Fira Code", monospace;
    color: var(--g-primary, #fbbf24);
  }
  .talk-status.rec {
    color: #fca5a5;
  }
  .talk-status.err {
    color: #fca5a5;
  }
  .talk-status.done {
    color: color-mix(in srgb, var(--g-fg, #f5f5f4) 55%, transparent);
  }
  .talk-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #ef4444;
    animation: talk-blink 1s steps(2) infinite;
  }
  @keyframes talk-blink {
    50% {
      opacity: 0.2;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .talk.recording,
    .talk-dot,
    .sp-spin {
      animation: none !important;
    }
  }
`];
