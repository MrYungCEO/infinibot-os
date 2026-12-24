/**
 * <ib-stt-settings> — the speech-to-text picker every mic follows.
 *
 *   ● On-device Whisper  FREE · private        [Recommended]
 *       Model  [Auto ▾]  Downloaded · Whisper base · WebGPU   [Remove]
 *   ○ Browser speech     FREE · your browser's speech service
 *   ○ This InfiniBot     its own engine / your provider key
 *   ─ Live voice (plan minutes) · low-latency calls on the Voice page  [Upgrade]
 *
 * Prefs are per device (lib/stt/stt-prefs.ts). Dark + gold, icons only, 390 px.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { icons } from "../icons.js";
import { isCloudBuild } from "../cloud/cloud-env.js";
import {
  ENGINE_LABEL,
  ENGINE_NOTE,
  WHISPER_MODELS,
  autoEngine,
  engineSupported,
  pickWhisperDevice,
  pickWhisperSize,
  type SttCaps,
  type SttEngineId,
  type SttEnginePref,
  type WhisperSizePref,
} from "../lib/stt/stt-engines.js";
import { loadSttPrefs, saveSttPrefs, STT_PREFS_EVENT, type SttPrefs } from "../lib/stt/stt-prefs.js";
import { detectSttCaps, probeWebGpu, sharedSttSession } from "../lib/stt/stt-service.js";
import { modelLine, renderSttMeter, sttStatusStyles } from "../lib/stt/stt-status.js";
import { whisperClient, type WhisperState } from "../lib/stt/whisper-client.js";
import { clearWhisperCache, whisperCacheStatus } from "../lib/stt/whisper-model-cache.js";

type Requester = { request: (method: string, params?: unknown) => Promise<unknown> };

const ENGINES: SttEngineId[] = ["whisper-local", "browser", "gateway"];

type SttLive = {
  liveModel: string | null;
  configuredModel: string;
  device: string | null;
  computeType: string | null;
  reachable: boolean;
  lastLatencyMs: number | null;
  lastAudioSec: number | null;
  warnings: string[];
  settings?: { language: string; vocabulary: string[] };
};

@customElement("ib-stt-settings")
export class SttSettings extends LitElement {
  @property({ attribute: false }) client: Requester | null = null;
  /** compact = inside the chat speech popover. */
  @property({ type: Boolean }) compact = false;

  @state() private prefs: SttPrefs = loadSttPrefs();
  @state() private caps: SttCaps = detectSttCaps();
  @state() private model: WhisperState = whisperClient().state;
  @state() private cached: Record<"tiny" | "base", boolean> = { tiny: false, base: false };
  @state() private serverLabel = "This InfiniBot";
  @state() private testing = false;
  @state() private testText: string | null = null;
  @state() private testView: ReturnType<typeof sharedSttSession>["state"] | null = null;
  /** voice.stt.status: what the live listener ACTUALLY runs (null = older gateway / cloud). */
  @state() private live: SttLive | null = null;
  @state() private vocabText = "";
  @state() private language = "en";
  @state() private vocabState: "idle" | "saving" | "saved" | "error" = "idle";

  private unsub: (() => void) | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsub = whisperClient().subscribe((m) => {
      const wasLoading = this.model.phase !== "ready" && m.phase === "ready";
      this.model = m;
      if (wasLoading) void this.refreshCache();
    });
    globalThis.addEventListener(STT_PREFS_EVENT, this.onPrefs);
    void probeWebGpu().then(() => (this.caps = detectSttCaps()));
    void this.refreshCache();
    void this.loadServerLabel();
    void this.loadLive(true);
  }

  private async loadLive(withSettings = false) {
    if (isCloudBuild() || !this.client) return;
    try {
      const r = (await this.client.request("voice.stt.status")) as SttLive;
      this.live = r;
      if (withSettings && r.settings) {
        this.vocabText = r.settings.vocabulary.join(", ");
        this.language = r.settings.language;
      }
    } catch {
      this.live = null; // gateway without voice.stt.status: hide the panel
    }
  }

  private async saveVocab() {
    if (!this.client) return;
    this.vocabState = "saving";
    try {
      const r = (await this.client.request("voice.stt.settings.set", {
        language: this.language,
        vocabulary: this.vocabText.split(/[\n,]+/).map((t) => t.trim()).filter(Boolean),
      })) as { vocabulary: string[]; language: string };
      this.vocabText = r.vocabulary.join(", ");
      this.language = r.language;
      this.vocabState = "saved";
      void this.loadLive();
    } catch {
      this.vocabState = "error";
    }
  }

  private renderServer() {
    const l = this.live;
    if (!l) return nothing;
    const fmtModel = (m: string | null) => (m ? m.replace(/^.*\//, "").replace(/-ct2$/, "") : "unknown");
    const dev = l.device === "cuda" ? "GPU" : l.device === "cpu" ? "CPU" : (l.device ?? "?");
    return html`<div class="model server" data-stt-live>
      <div class="model-status" data-stt-live-model=${l.liveModel ?? ""}>
        ${l.reachable && !l.warnings.length ? html`<span class="ok">${icons.checkCircle}</span>` : nothing}
        <span>Live: <b>${fmtModel(l.liveModel)}</b> · ${dev}${l.computeType ? ` ${l.computeType}` : ""}${
          l.lastLatencyMs != null
            ? ` · last ${(l.lastLatencyMs / 1000).toFixed(2)} s${l.lastAudioSec != null ? ` for ${l.lastAudioSec.toFixed(1)} s of speech` : ""}`
            : ""
        }</span>
        <button type="button" class="link" @click=${() => void this.loadLive()}>Refresh</button>
      </div>
      ${l.warnings.map((w) => html`<div class="err" role="alert" data-stt-warning>${w}</div>`)}
      <label class="field">
        <span>Language</span>
        <select @change=${(e: Event) => (this.language = (e.target as HTMLSelectElement).value)}>
          ${[["en", "English"], ["auto", "Detect each time"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["pt", "Portuguese"], ["it", "Italian"], ["nl", "Dutch"], ["ja", "Japanese"], ["zh", "Chinese"], ["ar", "Arabic"], ["hi", "Hindi"]].map(
            ([v, t]) => html`<option value=${v} ?selected=${this.language === v}>${t}</option>`,
          )}
        </select>
      </label>
      <label class="vocab">
        <span>Custom vocabulary <span class="muted">· names and words it should spell right, comma separated</span></span>
        <textarea rows="3" data-stt-vocab .value=${this.vocabText}
          @input=${(e: Event) => {
            this.vocabText = (e.target as HTMLTextAreaElement).value;
            this.vocabState = "idle";
          }}></textarea>
      </label>
      <div class="model-status">
        <button type="button" class="link" data-stt-action="save-vocab" ?disabled=${this.vocabState === "saving"} @click=${() => void this.saveVocab()}>
          ${icons.check}<span>${this.vocabState === "saving" ? "Saving…" : "Save"}</span>
        </button>
        <span class="muted">${this.vocabState === "saved" ? "Saved · used from the next sentence" : this.vocabState === "error" ? "Could not save" : "Applies from the next sentence, no restart"}</span>
      </div>
    </div>`;
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsub?.();
    globalThis.removeEventListener(STT_PREFS_EVENT, this.onPrefs);
  }

  private onPrefs = () => {
    this.prefs = loadSttPrefs();
  };

  private async refreshCache() {
    const [tiny, base] = await Promise.all([whisperCacheStatus("tiny"), whisperCacheStatus("base")]);
    this.cached = { tiny: tiny.cached, base: base.cached };
  }

  /** "This InfiniBot" says what actually answers: a provider key or the machine's own engine. */
  private async loadServerLabel() {
    try {
      const r = (await this.client?.request("voice.pipeline.get")) as { stt?: { provider?: string; local?: boolean; hasKey?: boolean } } | undefined;
      const p = r?.stt?.provider;
      const names: Record<string, string> = { groq: "Groq", openai: "OpenAI", deepgram: "Deepgram" };
      if (p && names[p] && r?.stt?.hasKey) this.serverLabel = `${names[p]} (your key)`;
      else this.serverLabel = isCloudBuild() ? "Your cloud machine (Whisper tiny)" : "This computer (InfiniBot)";
    } catch {
      /* keep the generic label */
    }
  }

  private set(p: Partial<SttPrefs>) {
    this.prefs = { ...this.prefs, ...p };
    saveSttPrefs(this.prefs);
  }

  private get size() {
    return pickWhisperSize(this.prefs.modelSize, this.caps);
  }

  private async download() {
    await sharedSttSession().preload().catch(() => undefined);
    await this.refreshCache();
  }

  private async removeModel() {
    whisperClient().reset();
    await clearWhisperCache(this.size);
    await this.refreshCache();
  }

  private async test() {
    const s = sharedSttSession();
    if (this.testing) {
      this.testText = (await s.stop()) || null;
      this.testing = false;
      return;
    }
    this.testText = null;
    this.testing = true;
    const view = () => {
      this.testView = { ...s.state };
      if (this.testing) requestAnimationFrame(view);
    };
    await s.start();
    if (s.state.phase === "error") {
      this.testing = false;
      this.testView = { ...s.state };
      return;
    }
    view();
  }

  private renderModel() {
    const size = this.size;
    const device = this.model.phase === "ready" && this.model.device ? this.model.device : pickWhisperDevice(this.caps);
    const info = WHISPER_MODELS[size];
    const dl = modelLine({ model: this.model });
    const isCached = this.cached[size];
    return html`<div class="model">
      <label class="field">
        <span>Model</span>
        <select data-stt-field="model-size" .value=${this.prefs.modelSize} @change=${(e: Event) => this.set({ modelSize: (e.target as HTMLSelectElement).value as WhisperSizePref })}>
          <option value="auto" ?selected=${this.prefs.modelSize === "auto"}>Auto (${WHISPER_MODELS[pickWhisperSize("auto", this.caps)].label})</option>
          <option value="tiny" ?selected=${this.prefs.modelSize === "tiny"}>Tiny · fastest · ~${WHISPER_MODELS.tiny.approxMb[device]} MB</option>
          <option value="base" ?selected=${this.prefs.modelSize === "base"}>Base · more accurate · ~${WHISPER_MODELS.base.approxMb[device]} MB</option>
        </select>
      </label>
      <div class="model-status" data-stt-cache=${isCached ? "cached" : "missing"}>
        ${dl
          ? html`<span class="muted">${dl}</span>`
          : isCached
            ? html`<span class="ok">${icons.checkCircle}</span><span>Downloaded · ${info.label} · ${device === "webgpu" ? "WebGPU" : "WASM"}</span>
                <button type="button" class="link" @click=${() => void this.removeModel()}>Remove</button>`
            : html`<span class="muted">Downloads once (~${info.approxMb[device]} MB), then works offline · ${device === "webgpu" ? "WebGPU" : "WASM"}</span>
                <button type="button" class="link" data-stt-action="download" @click=${() => void this.download()}>${icons.download}<span>Download now</span></button>`}
      </div>
    </div>`;
  }

  render() {
    const p = this.prefs;
    const rec = autoEngine(this.caps);
    const active: SttEngineId = p.engine === "auto" ? rec : p.engine;
    const pick = (id: SttEngineId) => this.set({ engine: (id === rec ? "auto" : id) as SttEnginePref });
    return html`<section class="stt ${this.compact ? "compact" : ""}" aria-label="Speech-to-text engine">
      ${this.compact ? nothing : html`<header><span class="hico">${icons.mic}</span><div><h3>Speech-to-text</h3><p>Every mic button in InfiniBot uses this — chats, the Voice page, voice notes.</p></div></header>`}
      <div class="engines" role="radiogroup" aria-label="Speech-to-text engine">
        ${ENGINES.map((id) => {
          const ok = engineSupported(id, this.caps);
          const on = active === id;
          const label = id === "gateway" ? this.serverLabel : ENGINE_LABEL[id];
          return html`<button type="button" role="radio" aria-checked=${on ? "true" : "false"} class="engine ${on ? "on" : ""}" ?disabled=${!ok}
              data-stt-engine=${id} @click=${() => pick(id)}>
              <span class="radio" aria-hidden="true"></span>
              <span class="etext">
                <span class="ename">${label}
                  ${id !== "gateway" ? html`<span class="free">Free</span>` : nothing}
                  ${id === rec ? html`<span class="rec">Recommended</span>` : nothing}
                </span>
                <span class="enote">${ok ? ENGINE_NOTE[id] : id === "browser" ? "This browser has no speech service (try Chrome, Edge or Safari)" : "Not available in this browser"}</span>
              </span>
            </button>
            ${on && id === "whisper-local" ? this.renderModel() : nothing}
            ${on && id === "gateway" && !this.compact ? this.renderServer() : nothing}`;
        })}
        <a class="engine live" href=${isCloudBuild() ? "./voice" : "#voice"} data-stt-engine="livekit"
          @click=${(e: Event) => {
            if (isCloudBuild()) return;
            e.preventDefault();
            (document.querySelector("infinibot-app") as unknown as { setTab?: (t: string) => void } | null)?.setTab?.("voice");
          }}>
          <span class="lico" aria-hidden="true">${icons.radio}</span>
          <span class="etext">
            <span class="ename">Live voice <span class="plan">Plan minutes</span></span>
            <span class="enote">Real-time, low-latency calls on the Voice page${isCloudBuild() ? " — an upgrade, not needed for the mic" : ""}</span>
          </span>
          <span class="go">${isCloudBuild() ? "Upgrade" : "Open"}${icons.chevronRight}</span>
        </a>
      </div>
      <div class="test">
        <button type="button" class="tbtn ${this.testing ? "on" : ""}" data-stt-action="test" @click=${() => void this.test()}>
          ${this.testing ? icons.stop : icons.mic}<span>${this.testing ? "Stop & transcribe" : "Test the mic"}</span>
        </button>
        ${this.testView && (this.testView.phase === "recording" || this.testView.phase === "transcribing") ? html`<div class="tview">${renderSttMeter(this.testView)}</div>` : nothing}
        ${this.testText ? html`<div class="heard" data-stt-heard>“${this.testText}” <span class="by">· ${sharedSttSession().state.engineLabel ?? ""}</span></div>` : nothing}
        ${this.testView?.error ? html`<div class="err" role="alert">${this.testView.error.message}${this.testView.error.help ? html` <span>${this.testView.error.help}</span>` : nothing}</div>` : nothing}
      </div>
    </section>`;
  }

  static styles = [
    sttStatusStyles,
    css`
      :host {
        display: block;
        color: var(--g-fg, #f5f5f4);
        font-size: 13px;
      }
      header {
        display: flex;
        gap: 12px;
        align-items: flex-start;
        margin-bottom: 12px;
      }
      .hico {
        display: inline-grid;
        place-items: center;
        width: 34px;
        height: 34px;
        border-radius: 10px;
        flex: none;
        color: var(--g-primary, #fbbf24);
        background: color-mix(in srgb, var(--g-primary, #fbbf24) 12%, transparent);
        border: 1px solid color-mix(in srgb, var(--g-primary, #fbbf24) 30%, transparent);
      }
      .hico svg,
      .lico svg {
        width: 18px;
        height: 18px;
      }
      h3 {
        margin: 0 0 2px;
        font-size: 15px;
        font-weight: 650;
      }
      header p {
        margin: 0;
        opacity: 0.65;
        font-size: 12.5px;
      }
      .engines {
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .engine {
        all: unset;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        padding: 10px 12px;
        border-radius: 12px;
        cursor: pointer;
        background: rgba(255, 255, 255, 0.025);
        border: 1px solid rgba(255, 255, 255, 0.08);
        transition: border-color 120ms, background 120ms;
      }
      .engine:hover:not([disabled]) {
        border-color: color-mix(in srgb, var(--g-primary, #fbbf24) 40%, transparent);
      }
      .engine:focus-visible {
        outline: 2px solid var(--g-primary, #fbbf24);
        outline-offset: 2px;
      }
      .engine.on {
        border-color: color-mix(in srgb, var(--g-primary, #fbbf24) 65%, transparent);
        background: color-mix(in srgb, var(--g-primary, #fbbf24) 7%, transparent);
      }
      .engine[disabled] {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .radio {
        width: 16px;
        height: 16px;
        border-radius: 50%;
        flex: none;
        border: 2px solid color-mix(in srgb, var(--g-fg, #f5f5f4) 35%, transparent);
      }
      .engine.on .radio {
        border-color: var(--g-primary, #fbbf24);
        background: radial-gradient(circle, var(--g-primary, #fbbf24) 0 40%, transparent 45%);
      }
      .etext {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        flex: 1;
      }
      .ename {
        font-weight: 600;
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
      }
      .enote {
        font-size: 11.5px;
        opacity: 0.65;
      }
      .free,
      .rec,
      .plan {
        font-size: 10px;
        font-weight: 700;
        letter-spacing: 0.04em;
        text-transform: uppercase;
        padding: 1px 6px;
        border-radius: 999px;
      }
      .free {
        color: #0b0b0d;
        background: linear-gradient(135deg, #fde68a, var(--g-primary, #fbbf24));
      }
      .rec {
        color: var(--g-primary, #fbbf24);
        border: 1px solid color-mix(in srgb, var(--g-primary, #fbbf24) 40%, transparent);
      }
      .plan {
        color: #c4b5fd;
        border: 1px solid rgba(196, 181, 253, 0.35);
      }
      .live {
        text-decoration: none;
        color: inherit;
        border-style: dashed;
      }
      .lico {
        width: 16px;
        display: inline-grid;
        place-items: center;
        color: #c4b5fd;
        flex: none;
      }
      .go {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        font-size: 12px;
        font-weight: 600;
        color: var(--g-primary, #fbbf24);
      }
      .go svg {
        width: 14px;
        height: 14px;
      }
      .model {
        margin: -2px 0 2px 26px;
        padding: 8px 10px;
        border-radius: 10px;
        background: rgba(0, 0, 0, 0.25);
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .field {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
      }
      .field span {
        opacity: 0.7;
        min-width: 44px;
      }
      select {
        flex: 1;
        min-width: 0;
        background: #111014;
        color: inherit;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 8px;
        padding: 6px 8px;
        font: inherit;
        font-size: 12.5px;
      }
      .vocab {
        display: flex;
        flex-direction: column;
        gap: 4px;
        font-size: 12px;
      }
      textarea {
        background: #111014;
        color: inherit;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 8px;
        padding: 6px 8px;
        font: inherit;
        font-size: 12.5px;
        resize: vertical;
        min-height: 54px;
      }
      .server .err {
        font-size: 11.5px;
        color: #fca5a5;
      }
      .model-status {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        font-size: 11.5px;
      }
      .model-status svg {
        width: 14px;
        height: 14px;
      }
      .ok {
        color: #4ade80;
        display: inline-flex;
      }
      .muted {
        opacity: 0.7;
      }
      .link {
        all: unset;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        color: var(--g-primary, #fbbf24);
        font-weight: 600;
        margin-left: auto;
      }
      .link svg {
        width: 13px;
        height: 13px;
      }
      .test {
        margin-top: 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .tbtn {
        all: unset;
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        align-self: flex-start;
        padding: 7px 12px;
        border-radius: 10px;
        cursor: pointer;
        font-weight: 600;
        font-size: 12.5px;
        color: #0b0b0d;
        background: linear-gradient(135deg, #fde68a, var(--g-primary, #fbbf24));
        min-height: 36px;
      }
      .tbtn.on {
        color: var(--g-fg, #f5f5f4);
        background: rgba(248, 113, 113, 0.18);
        border: 1px solid rgba(248, 113, 113, 0.5);
      }
      .tbtn svg {
        width: 15px;
        height: 15px;
      }
      .heard {
        padding: 8px 10px;
        border-radius: 10px;
        background: rgba(74, 222, 128, 0.08);
        border: 1px solid rgba(74, 222, 128, 0.25);
        overflow-wrap: anywhere;
      }
      .by {
        opacity: 0.6;
        font-size: 11.5px;
      }
      .err {
        color: #fca5a5;
        font-size: 12px;
      }
      .err span {
        display: block;
        opacity: 0.8;
      }
      .compact .engine {
        padding: 8px 10px;
      }
    `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-stt-settings": SttSettings;
  }
}
