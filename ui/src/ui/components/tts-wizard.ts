/**
 * <ib-tts-wizard> — pick and set up the voice InfiniBot speaks with.
 *
 *   ElevenLabs (featured, Free tier: 10k credits/mo, models + verified limits)
 *   OpenAI · Deepgram Aura-2 · Cartesia Sonic · Kokoro (desktop) · Browser voice
 *
 * Per provider: 1 get a free key → 2 paste it (checked, stored in the encrypted
 * key store via voice.keys.set — never shown again, never in voice.json) →
 * 3 voice with previews → 4 model with speed/quality/cost → 5 test → 6 default.
 * Used on Setup › Voice, the Voice page and the onboarding voice step.
 */
import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { icons } from "../icons.js";
import { BROWSER_TTS_KEY, loadBrowserTts, saveBrowserTts, type BrowserTtsPref } from "../lib/browser-tts.js";

type Requester = { request: (method: string, params?: unknown) => Promise<unknown> };

interface Model {
  id: string;
  label: string;
  speed: "fastest" | "fast" | "standard";
  quality: "good" | "high" | "best";
  cost: string;
  creditsPerChar?: number;
  maxChars?: number;
  languages?: string;
  note?: string;
  recommended?: boolean;
  deprecated?: string;
}
interface Voice {
  id: string;
  name: string;
  note?: string;
  previewUrl?: string;
}
interface Provider {
  id: string;
  label: string;
  tagline: string;
  needsKey: boolean;
  keyUrl?: string;
  signupUrl?: string;
  pricingUrl?: string;
  free?: { badge: string; summary: string; details: string[]; commercialUse: boolean; attribution?: string };
  models: Model[];
  defaultModel?: string;
  defaultVoice?: string;
  voices: Voice[];
  featured?: boolean;
  availability: string;
  sources: string[];
  verifiedAt: string;
  warning?: string;
  hasKey: boolean;
  masked: string | null;
}
interface Catalog {
  providers: Provider[];
  current: { provider: string; voice: string | null; model: string | null } | null;
  localSupported: boolean;
}
interface Quota {
  tier: string | null;
  used: number;
  limit: number;
  remaining: number;
  resetAt: string | null;
  charsLeft: Array<{ model: string; label: string; chars: number }>;
  upgradeUrl?: string;
}
interface TtsError {
  kind: string;
  message: string;
  upgradeUrl?: string;
}

const SPEED: Record<Model["speed"], string> = { fastest: "Fastest", fast: "Fast", standard: "Standard" };
const QUALITY: Record<Model["quality"], string> = { good: "Good", high: "High", best: "Best" };
const n = (v: number) => v.toLocaleString();

@customElement("ib-tts-wizard")
export class TtsWizard extends LitElement {
  @property({ attribute: false }) client: Requester | null = null;
  /** onboarding = shorter intro, no outer card. */
  @property({ type: Boolean }) compact = false;

  @state() private catalog: Catalog | null = null;
  @state() private loadError: string | null = null;
  /** This InfiniBot is older than the wizard (no voice.tts.* yet): show a short note, not an error. */
  @state() private unsupported = false;
  @state() private open: string | null = null;
  @state() private keyDraft = "";
  @state() private keyBusy = false;
  @state() private keyMsg: { ok: boolean; text: string } | null = null;
  @state() private voices: Record<string, Voice[]> = {};
  @state() private voicesLive: Record<string, boolean> = {};
  @state() private pickVoice: Record<string, string> = {};
  @state() private pickModel: Record<string, string> = {};
  @state() private quota: Record<string, Quota | null> = {};
  @state() private testBusy = false;
  @state() private testErr: { error: TtsError; quota: Quota | null } | null = null;
  @state() private playing: string | null = null;
  @state() private savedMsg: string | null = null;
  @state() private browser: BrowserTtsPref = loadBrowserTts();
  @state() private browserVoices: Array<{ id: string; name: string; note?: string }> = [];

  private audio: HTMLAudioElement | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.readBrowserVoices();
    globalThis.speechSynthesis?.addEventListener?.("voiceschanged", this.readBrowserVoices);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopAudio();
    globalThis.speechSynthesis?.removeEventListener?.("voiceschanged", this.readBrowserVoices);
  }

  private readBrowserVoices = () => {
    const vs = globalThis.speechSynthesis?.getVoices?.() ?? [];
    this.browserVoices = vs.slice(0, 40).map((v) => ({ id: v.voiceURI, name: v.name, note: v.lang + (v.localService ? " · on device" : "") }));
  };

  private async rpc<T>(method: string, params?: unknown): Promise<T> {
    if (!this.client) throw new Error("Not connected");
    return (await this.client.request(method, params)) as T;
  }

  private async load() {
    try {
      this.catalog = await this.rpc<Catalog>("voice.tts.catalog");
      this.loadError = null;
      if (!this.open) this.open = this.catalog.current?.provider && this.catalog.current.provider !== "native" ? this.catalog.current.provider : "elevenlabs";
      void this.onOpen(this.open);
    } catch (e) {
      const msg = (e as Error).message;
      if (/unknown method|method not found|not found: voice\.tts|unsupported/i.test(msg)) this.unsupported = true;
      else this.loadError = msg;
    }
  }

  private provider(id: string | null): Provider | undefined {
    return this.catalog?.providers.find((p) => p.id === id);
  }

  private async onOpen(id: string | null) {
    const p = this.provider(id);
    if (!p) return;
    this.keyDraft = "";
    this.keyMsg = null;
    this.testErr = null;
    this.savedMsg = null;
    const cur = this.catalog?.current;
    this.pickModel = { ...this.pickModel, [p.id]: this.pickModel[p.id] ?? (cur?.provider === p.id && cur.model ? cur.model : p.defaultModel ?? "") };
    this.pickVoice = { ...this.pickVoice, [p.id]: this.pickVoice[p.id] ?? (cur?.provider === p.id && cur.voice ? cur.voice : p.defaultVoice ?? "") };
    if (p.id === "browser" || p.id === "native") return;
    try {
      const r = await this.rpc<{ voices: Voice[]; live: boolean }>("voice.tts.voices", { provider: p.id });
      this.voices = { ...this.voices, [p.id]: r.voices };
      this.voicesLive = { ...this.voicesLive, [p.id]: r.live };
    } catch {
      this.voices = { ...this.voices, [p.id]: p.voices };
    }
    if (p.id === "elevenlabs" && p.hasKey) void this.loadQuota("elevenlabs");
  }

  private async loadQuota(id: string) {
    try {
      const r = await this.rpc<{ quota: Quota | null }>("voice.tts.quota", { provider: id });
      this.quota = { ...this.quota, [id]: r.quota };
    } catch {
      /* quota is a nice-to-have */
    }
  }

  private async saveKey(p: Provider) {
    const apiKey = this.keyDraft.trim();
    if (!apiKey) return;
    this.keyBusy = true;
    this.keyMsg = null;
    try {
      const r = await this.rpc<{ saved: boolean; validation: { ok: boolean; message: string } }>("voice.keys.set", { provider: p.id, apiKey });
      this.keyDraft = "";
      this.keyMsg = { ok: r.saved, text: r.saved ? "Key works — saved securely." : r.validation.message };
      if (r.saved) {
        await this.load();
        await this.onOpen(p.id);
        this.keyMsg = { ok: true, text: "Key works — saved securely." };
      }
    } catch (e) {
      this.keyMsg = { ok: false, text: (e as Error).message };
    } finally {
      this.keyBusy = false;
    }
  }

  private stopAudio() {
    this.audio?.pause();
    this.audio = null;
    globalThis.speechSynthesis?.cancel?.();
    this.playing = null;
  }

  private play(src: string, key: string) {
    this.stopAudio();
    const a = new Audio(src);
    this.audio = a;
    this.playing = key;
    a.onended = () => {
      if (this.playing === key) this.playing = null;
    };
    a.onerror = () => {
      if (this.playing === key) this.playing = null;
    };
    void a.play().catch(() => (this.playing = null));
  }

  private async test(p: Provider, voiceOverride?: string) {
    if (p.id === "browser") return this.testBrowser(voiceOverride ?? this.browser.voice);
    const voice = voiceOverride ?? this.pickVoice[p.id];
    this.testBusy = true;
    this.testErr = null;
    try {
      const r = await this.rpc<{ ok: boolean; audioBase64?: string; mime?: string; error?: TtsError; quota?: Quota | null }>("voice.tts.test", {
        provider: p.id,
        voice,
        model: this.pickModel[p.id],
      });
      if (r.ok && r.audioBase64) this.play(`data:${r.mime ?? "audio/mpeg"};base64,${r.audioBase64}`, `test:${p.id}:${voice}`);
      else this.testErr = { error: r.error ?? { kind: "other", message: "No audio came back." }, quota: r.quota ?? null };
      if (p.id === "elevenlabs") void this.loadQuota("elevenlabs");
    } catch (e) {
      this.testErr = { error: { kind: "other", message: (e as Error).message }, quota: null };
    } finally {
      this.testBusy = false;
    }
  }

  private testBrowser(voiceURI: string | null) {
    const synth = globalThis.speechSynthesis;
    if (!synth) {
      this.testErr = { error: { kind: "other", message: "This browser has no built-in voices." }, quota: null };
      return;
    }
    this.stopAudio();
    const u = new SpeechSynthesisUtterance("Hi! This is how I'll sound when I read your replies aloud.");
    const v = synth.getVoices().find((x) => x.voiceURI === voiceURI);
    if (v) u.voice = v;
    this.playing = `browser:${voiceURI ?? ""}`;
    u.onend = () => (this.playing = null);
    synth.speak(u);
  }

  private async setDefault(p: Provider) {
    this.savedMsg = null;
    if (p.id === "browser") {
      saveBrowserTts({ enabled: true, voice: this.browser.voice });
      this.browser = loadBrowserTts();
      this.savedMsg = "Browser voice is now the default on this device.";
      return;
    }
    try {
      await this.rpc("voice.tts.setDefault", { provider: p.id, voice: this.pickVoice[p.id], model: p.id === "native" ? undefined : this.pickModel[p.id] });
      // A server voice is the default now: stop overriding it with the browser voice.
      saveBrowserTts({ enabled: false, voice: this.browser.voice });
      this.browser = loadBrowserTts();
      await this.load();
      this.savedMsg = `${p.label} is now InfiniBot's voice.`;
    } catch (e) {
      this.testErr = { error: { kind: "other", message: (e as Error).message }, quota: null };
    }
  }

  private isDefault(p: Provider): boolean {
    if (this.browser.enabled) return p.id === "browser";
    return this.catalog?.current?.provider === p.id;
  }

  // ── render ────────────────────────────────────────────────────────────────

  private renderFree(p: Provider, big: boolean) {
    if (!p.free) return nothing;
    return html`<div class="free ${big ? "big" : ""}" data-tts-free=${p.id}>
      <div class="free-head"><span class="badge free-badge">${icons.sparkles}${p.free.badge}</span><span>${p.free.summary}</span></div>
      ${big && p.free.details.length
        ? html`<ul class="free-list">${p.free.details.map((d) => html`<li>${icons.check}<span>${d}</span></li>`)}</ul>`
        : nothing}
      ${big && p.free.attribution
        ? html`<div class="lic">${icons.alertCircle}<span>${p.free.commercialUse ? "Commercial use included." : "No commercial license on the free plan."} ${p.free.attribution}.</span></div>`
        : nothing}
    </div>`;
  }

  private renderModels(p: Provider) {
    if (!p.models.length) return nothing;
    const cur = this.pickModel[p.id];
    return html`<div class="step" data-tts-step="model">
      <div class="step-h"><span class="num">4</span><span>Model</span></div>
      <div class="models" role="radiogroup" aria-label="${p.label} model">
        ${p.models.map(
          (m) => html`<button type="button" role="radio" aria-checked=${cur === m.id ? "true" : "false"} class="model ${cur === m.id ? "on" : ""}" data-tts-model=${m.id}
            @click=${() => (this.pickModel = { ...this.pickModel, [p.id]: m.id })}>
            <span class="m-top"><strong>${m.label}</strong>${m.recommended ? html`<span class="badge rec">Recommended</span>` : nothing}${m.deprecated ? html`<span class="badge warn">${m.deprecated}</span>` : nothing}</span>
            <span class="m-hints"><span>${icons.zap}${SPEED[m.speed]}</span><span>${icons.star}${QUALITY[m.quality]}</span><span>${icons.dollarSign}${m.cost}</span></span>
            ${m.note || m.languages || m.maxChars
              ? html`<span class="m-note">${[m.note, m.languages, m.maxChars ? `up to ${n(m.maxChars)} chars per request` : ""].filter(Boolean).join(" · ")}</span>`
              : nothing}
          </button>`,
        )}
      </div>
    </div>`;
  }

  private renderVoices(p: Provider) {
    const list = p.id === "browser" ? this.browserVoices : (this.voices[p.id] ?? p.voices);
    const cur = p.id === "browser" ? (this.browser.voice ?? "") : this.pickVoice[p.id];
    const canPreview = p.id === "browser" || !p.needsKey || p.hasKey;
    return html`<div class="step" data-tts-step="voice">
      <div class="step-h"><span class="num">${p.needsKey ? 3 : 1}</span><span>Voice</span>
        ${this.voicesLive[p.id] ? html`<span class="muted">· from your ${p.label} account</span>` : nothing}</div>
      ${list.length
        ? html`<div class="voices" role="radiogroup" aria-label="Voice">
            ${list.map((v) => {
              const on = cur === v.id;
              const key = p.id === "browser" ? `browser:${v.id}` : `prev:${p.id}:${v.id}`;
              const isPlaying = this.playing === key || this.playing === `test:${p.id}:${v.id}`;
              return html`<div class="voice ${on ? "on" : ""}" data-tts-voice=${v.id}>
                <button type="button" role="radio" aria-checked=${on ? "true" : "false"} class="v-pick"
                  @click=${() => {
                    if (p.id === "browser") this.browser = { ...this.browser, voice: v.id };
                    else this.pickVoice = { ...this.pickVoice, [p.id]: v.id };
                  }}>
                  <span class="radio" aria-hidden="true"></span>
                  <span class="v-text"><span class="v-name">${v.name}</span>${v.note ? html`<span class="v-note">${v.note}</span>` : nothing}</span>
                </button>
                <button type="button" class="v-play ${isPlaying ? "on" : ""}" ?disabled=${!canPreview}
                  aria-label=${isPlaying ? `Stop ${v.name}` : `Preview ${v.name}`} title=${canPreview ? "Preview" : "Add your key to preview"}
                  data-tts-preview=${v.id}
                  @click=${() => {
                    if (isPlaying) return this.stopAudio();
                    if (p.id === "browser") return this.testBrowser(v.id);
                    { const url = (v as Voice).previewUrl; if (url) return this.play(url, key); }
                    void this.test(p, v.id);
                  }}>${isPlaying ? icons.stop : icons.play}</button>
              </div>`;
            })}
          </div>`
        : html`<div class="muted">${p.id === "browser" ? "This browser has no built-in voices." : "No voices yet."}</div>`}
    </div>`;
  }

  private renderKey(p: Provider) {
    if (!p.needsKey) return nothing;
    return html`<div class="step" data-tts-step="key">
      <div class="step-h"><span class="num">1</span><span>Get a ${p.free ? "free " : ""}key</span></div>
      <a class="cta-link" href=${p.keyUrl ?? p.signupUrl ?? "#"} target="_blank" rel="noopener noreferrer" data-tts-getkey=${p.id}>
        ${icons.key}<span>Get a ${p.free ? "free " : ""}${p.label} key</span>${icons.externalLink}
      </a>
      <div class="step-h"><span class="num">2</span><span>Paste it here</span></div>
      ${p.hasKey
        ? html`<div class="saved" data-tts-key="saved">${icons.lock}<span>Saved securely <code>${p.masked}</code></span><span class="muted">Encrypted in your InfiniBot — never shown again.</span></div>`
        : nothing}
      <form class="keyrow" @submit=${(e: Event) => {
        e.preventDefault();
        void this.saveKey(p);
      }}>
        <input type="password" name="tts-key-${p.id}" autocomplete="off" autocapitalize="off" spellcheck="false" data-1p-ignore
          placeholder=${p.hasKey ? "Paste a new key to replace it" : `${p.label} API key`} aria-label="${p.label} API key"
          .value=${this.keyDraft} @input=${(e: Event) => (this.keyDraft = (e.target as HTMLInputElement).value)} />
        <button class="btn gold" type="submit" ?disabled=${this.keyBusy || !this.keyDraft.trim()} data-tts-action="save-key">
          ${this.keyBusy ? html`<span class="spin" aria-hidden="true"></span>` : icons.shieldCheck}<span>${this.keyBusy ? "Checking…" : "Check & save"}</span>
        </button>
      </form>
      ${this.keyMsg ? html`<div class="msg ${this.keyMsg.ok ? "ok" : "bad"}" role="status">${this.keyMsg.ok ? icons.checkCircle : icons.xCircle}<span>${this.keyMsg.text}</span></div>` : nothing}
    </div>`;
  }

  private renderQuota(p: Provider) {
    const q = this.quota[p.id];
    if (p.id !== "elevenlabs" || !q) return nothing;
    const pct = q.limit ? Math.round((q.remaining / q.limit) * 100) : 0;
    const pick = q.charsLeft.find((c) => c.model === this.pickModel[p.id]);
    return html`<div class="quota" data-tts-quota>
      <div class="q-top"><span>${n(q.remaining)} of ${n(q.limit)} credits left${q.tier ? ` · ${q.tier} plan` : ""}</span>
        ${q.resetAt ? html`<span class="muted">resets ${new Date(q.resetAt).toLocaleDateString()}</span>` : nothing}</div>
      <span class="q-bar"><i style="width:${pct}%"></i></span>
      ${pick ? html`<span class="muted">≈ ${n(pick.chars)} characters with ${pick.label}</span>` : nothing}
    </div>`;
  }

  private renderError() {
    const e = this.testErr;
    if (!e) return nothing;
    return html`<div class="msg bad" role="alert" data-tts-error=${e.error.kind}>
      ${icons.alertCircle}<span>${e.error.message}
        ${e.quota ? html` ${n(e.quota.remaining)} of ${n(e.quota.limit)} credits left${e.quota.resetAt ? ` until ${new Date(e.quota.resetAt).toLocaleDateString()}` : ""}.` : nothing}
        ${e.error.upgradeUrl ? html` <a href=${e.error.upgradeUrl} target="_blank" rel="noopener noreferrer">Upgrade</a>` : nothing}</span>
    </div>`;
  }

  private renderPanel(p: Provider): TemplateResult {
    const ready = !p.needsKey || p.hasKey;
    const def = this.isDefault(p);
    return html`<div class="panel" data-tts-panel=${p.id}>
      ${p.featured ? this.renderFree(p, true) : p.free ? this.renderFree(p, false) : nothing}
      ${p.featured ? this.renderModelTable(p) : nothing}
      ${p.warning ? html`<div class="note">${icons.alertCircle}<span>${p.warning}</span></div>` : nothing}
      ${this.renderKey(p)}
      ${this.renderQuota(p)}
      ${ready ? this.renderVoices(p) : nothing}
      ${ready ? this.renderModels(p) : nothing}
      ${ready
        ? html`<div class="step actions" data-tts-step="test">
            <button class="btn" type="button" ?disabled=${this.testBusy} data-tts-action="test" @click=${() => void this.test(p)}>
              ${this.testBusy ? html`<span class="spin" aria-hidden="true"></span>` : icons.volumeUp}<span>${this.testBusy ? "Making a sample…" : "Test voice"}</span>
            </button>
            <button class="btn gold" type="button" ?disabled=${def} data-tts-action="default" @click=${() => void this.setDefault(p)}>
              ${def ? icons.checkCircle : icons.star}<span>${def ? "Default voice" : "Set as default"}</span>
            </button>
          </div>`
        : nothing}
      ${this.renderError()}
      ${this.savedMsg ? html`<div class="msg ok" role="status">${icons.checkCircle}<span>${this.savedMsg}</span></div>` : nothing}
      ${p.sources.length
        ? html`<div class="src" data-tts-sources>Free tier, models and prices verified ${p.verifiedAt} from
            ${p.sources.map((u, i) => html`${i ? ", " : ""}<a href=${u} target="_blank" rel="noopener noreferrer">${u.replace(/^https:\/\/(www\.)?/, "").replace(/\/hc\/en-us\/articles\/(\d+).*$/, "/help/$1")}</a>`)}</div>`
        : nothing}
    </div>`;
  }

  /** ElevenLabs card: every model at a glance with credits per character. */
  private renderModelTable(p: Provider) {
    return html`<div class="mtable" role="table" aria-label="ElevenLabs models" data-tts-models>
      <div class="mrow mhead" role="row"><span role="columnheader">Model</span><span role="columnheader">Speed</span><span role="columnheader">Credits / char</span><span role="columnheader">Free chars / mo</span></div>
      ${p.models.map(
        (m) => html`<div class="mrow" role="row"><span role="cell"><strong>${m.label}</strong>${m.languages ? html`<small>${m.languages}</small>` : nothing}</span>
          <span role="cell">${SPEED[m.speed]}</span><span role="cell">${m.creditsPerChar ?? "—"}</span>
          <span role="cell">${m.creditsPerChar ? `≈ ${n(Math.floor(10000 / m.creditsPerChar))}` : "—"}</span></div>`,
      )}
    </div>`;
  }

  render() {
    if (this.unsupported)
      return html`<div class="card" data-tts-unsupported><div class="note">${icons.refresh}<span>The new voice setup (ElevenLabs free tier and more) arrives with your InfiniBot's next update. Your current voice keeps working.</span></div></div>`;
    if (this.loadError)
      return html`<div class="card"><div class="msg bad">${icons.alertCircle}<span>Couldn't load voices: ${this.loadError}</span>
        <button class="link" @click=${() => void this.load()}>Retry</button></div></div>`;
    if (!this.catalog) return html`<div class="card"><span class="spin" aria-hidden="true"></span> Loading voices…</div>`;
    const cur = this.catalog.current;
    const curP = this.browser.enabled ? this.provider("browser") : this.provider(cur?.provider ?? null);
    return html`<section class="card ${this.compact ? "compact" : ""}" aria-label="Voices (text-to-speech)">
      <header>
        <span class="hico">${icons.volumeUp}</span>
        <div class="htext"><h3>Voice (text-to-speech)</h3>
          <p>How InfiniBot sounds when it reads replies aloud and on calls. ElevenLabs has a free tier — set it up in a minute.</p></div>
        ${curP ? html`<span class="cur" data-tts-current=${curP.id}>${icons.checkCircle}${curP.label}</span>` : nothing}
      </header>
      <div class="list">
        ${this.catalog.providers.map((p) => {
          const isOpen = this.open === p.id;
          return html`<div class="prov ${p.featured ? "featured" : ""} ${isOpen ? "open" : ""}" data-tts-provider=${p.id}>
            <button type="button" class="prov-h" aria-expanded=${isOpen ? "true" : "false"}
              @click=${() => {
                this.stopAudio();
                this.open = isOpen ? null : p.id;
                if (!isOpen) void this.onOpen(p.id);
              }}>
              <span class="p-text">
                <span class="p-name">${p.label}
                  ${p.free ? html`<span class="badge ${p.featured ? "free-badge" : "soft"}">${p.free.badge}</span>` : nothing}
                  ${p.featured ? html`<span class="badge rec">Featured</span>` : nothing}
                  ${this.isDefault(p) ? html`<span class="badge def">Default</span>` : nothing}
                  ${p.hasKey ? html`<span class="badge soft">${icons.lock}Key saved</span>` : nothing}</span>
                <span class="p-tag">${p.tagline}</span>
              </span>
              <span class="chev ${isOpen ? "up" : ""}">${icons.chevronDown}</span>
            </button>
            ${isOpen ? this.renderPanel(p) : nothing}
          </div>`;
        })}
      </div>
    </section>`;
  }

  static styles = css`
    :host { display: block; color: var(--g-fg, #f5f5f4); font-size: 13px; }
    .card { border-radius: 16px; padding: 16px; background: linear-gradient(180deg, rgba(251, 191, 36, 0.05), rgba(255, 255, 255, 0.015)); border: 1px solid rgba(251, 191, 36, 0.16); }
    .card.compact { padding: 0; background: none; border: 0; }
    header { display: flex; gap: 12px; align-items: flex-start; margin-bottom: 14px; flex-wrap: wrap; }
    .hico { display: inline-grid; place-items: center; width: 36px; height: 36px; border-radius: 10px; flex: none; color: var(--g-primary, #fbbf24);
      background: color-mix(in srgb, var(--g-primary, #fbbf24) 12%, transparent); border: 1px solid color-mix(in srgb, var(--g-primary, #fbbf24) 30%, transparent); }
    svg { width: 15px; height: 15px; flex: none; }
    .hico svg { width: 18px; height: 18px; }
    .htext { flex: 1; min-width: 200px; }
    h3 { margin: 0 0 3px; font-size: 15px; font-weight: 650; }
    header p { margin: 0; opacity: 0.68; font-size: 12.5px; line-height: 1.45; }
    .cur { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 600; color: #4ade80; padding: 4px 10px; border-radius: 999px; border: 1px solid rgba(74, 222, 128, 0.3); }
    .list { display: flex; flex-direction: column; gap: 10px; }
    .prov { border-radius: 14px; border: 1px solid rgba(255, 255, 255, 0.08); background: rgba(255, 255, 255, 0.02); overflow: hidden; }
    .prov.featured { border-color: color-mix(in srgb, var(--g-primary, #fbbf24) 55%, transparent);
      background: linear-gradient(135deg, rgba(251, 191, 36, 0.09), rgba(184, 134, 11, 0.03)); box-shadow: 0 0 0 1px rgba(251, 191, 36, 0.06), 0 8px 30px -18px rgba(251, 191, 36, 0.6); }
    .prov-h { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 10px; width: 100%; padding: 12px 14px; cursor: pointer; min-height: 52px; }
    .prov-h:focus-visible { outline: 2px solid var(--g-primary, #fbbf24); outline-offset: -2px; }
    .p-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
    .p-name { font-weight: 650; font-size: 14px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .p-tag { font-size: 12px; opacity: 0.65; }
    .chev { transition: transform 150ms; opacity: 0.7; }
    .chev.up { transform: rotate(180deg); }
    .badge { display: inline-flex; align-items: center; gap: 3px; font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; padding: 2px 7px; border-radius: 999px; white-space: nowrap; }
    .badge svg { width: 11px; height: 11px; }
    .free-badge { color: #0b0b0d; background: linear-gradient(135deg, #fde68a, var(--g-primary, #fbbf24)); }
    .soft { color: var(--g-primary, #fbbf24); border: 1px solid color-mix(in srgb, var(--g-primary, #fbbf24) 35%, transparent); }
    .rec { color: #fde68a; border: 1px solid rgba(253, 230, 138, 0.35); }
    .def { color: #4ade80; border: 1px solid rgba(74, 222, 128, 0.35); }
    .warn { color: #fca5a5; border: 1px solid rgba(252, 165, 165, 0.35); text-transform: none; letter-spacing: 0; }
    .panel { padding: 0 14px 14px; display: flex; flex-direction: column; gap: 12px; }
    .free { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-radius: 12px; background: rgba(0, 0, 0, 0.28); border: 1px solid rgba(251, 191, 36, 0.18); }
    .free-head { display: flex; gap: 8px; align-items: flex-start; flex-wrap: wrap; line-height: 1.45; }
    .free.big .free-head { font-size: 13px; font-weight: 600; }
    .free-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
    .free-list li { display: flex; gap: 6px; align-items: flex-start; opacity: 0.85; }
    .free-list svg { color: var(--g-primary, #fbbf24); margin-top: 1px; }
    .lic { display: flex; gap: 6px; font-size: 11.5px; color: #fde68a; opacity: 0.9; }
    .mtable { display: flex; flex-direction: column; border-radius: 10px; overflow: hidden; border: 1px solid rgba(255, 255, 255, 0.08); font-size: 12px; }
    .mrow { display: grid; grid-template-columns: 1.6fr 0.9fr 0.9fr 1.1fr; gap: 6px; padding: 7px 10px; align-items: center; }
    .mrow:nth-child(odd):not(.mhead) { background: rgba(255, 255, 255, 0.025); }
    .mhead { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.05em; opacity: 0.6; background: rgba(0, 0, 0, 0.3); }
    .mrow small { display: block; opacity: 0.6; font-size: 10.5px; }
    .note { display: flex; gap: 6px; font-size: 11.5px; opacity: 0.75; line-height: 1.4; }
    .step { display: flex; flex-direction: column; gap: 8px; }
    .step-h { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 12.5px; }
    .num { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; font-size: 11px; font-weight: 700; color: #0b0b0d; background: var(--g-primary, #fbbf24); flex: none; }
    .cta-link { display: inline-flex; align-items: center; gap: 7px; align-self: flex-start; padding: 8px 12px; border-radius: 10px; color: var(--g-primary, #fbbf24); text-decoration: none; font-weight: 600;
      border: 1px solid color-mix(in srgb, var(--g-primary, #fbbf24) 45%, transparent); min-height: 40px; box-sizing: border-box; }
    .cta-link:hover { background: rgba(251, 191, 36, 0.08); }
    .keyrow { display: flex; gap: 8px; flex-wrap: wrap; }
    .keyrow input { flex: 1; min-width: 180px; background: #0f0e12; color: inherit; border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 10px; padding: 9px 11px; font: inherit; min-height: 40px; box-sizing: border-box; }
    .keyrow input:focus { outline: none; border-color: var(--g-primary, #fbbf24); }
    .saved { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; font-size: 12px; color: #4ade80; }
    .saved code { color: inherit; }
    .saved .muted { color: var(--g-fg, #f5f5f4); }
    .btn { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 8px 14px; border-radius: 10px; cursor: pointer; font-weight: 600; font-size: 12.5px;
      border: 1px solid rgba(255, 255, 255, 0.16); min-height: 40px; }
    .btn:hover:not([disabled]) { border-color: var(--g-primary, #fbbf24); }
    .btn.gold { color: #0b0b0d; background: linear-gradient(135deg, #fde68a, var(--g-primary, #fbbf24)); border-color: transparent; }
    .btn[disabled] { opacity: 0.55; cursor: default; }
    .actions { flex-direction: row; flex-wrap: wrap; gap: 8px; }
    .voices { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 6px; max-height: 260px; overflow: auto; padding-right: 2px; }
    .voice { display: flex; align-items: center; border-radius: 10px; border: 1px solid rgba(255, 255, 255, 0.08); background: rgba(255, 255, 255, 0.02); min-width: 0; }
    .voice.on { border-color: color-mix(in srgb, var(--g-primary, #fbbf24) 65%, transparent); background: rgba(251, 191, 36, 0.06); }
    .v-pick { all: unset; flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding: 8px 10px; cursor: pointer; min-height: 40px; box-sizing: border-box; }
    .radio { width: 14px; height: 14px; border-radius: 50%; flex: none; border: 2px solid rgba(245, 245, 244, 0.35); }
    .voice.on .radio, .model.on .radio { border-color: var(--g-primary, #fbbf24); background: radial-gradient(circle, var(--g-primary, #fbbf24) 0 40%, transparent 45%); }
    .v-text { display: flex; flex-direction: column; min-width: 0; }
    .v-name { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .v-note { font-size: 11px; opacity: 0.6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .v-play { all: unset; display: inline-grid; place-items: center; width: 40px; height: 40px; cursor: pointer; color: var(--g-primary, #fbbf24); flex: none; border-radius: 10px; }
    .v-play.on { color: #f87171; }
    .v-play[disabled] { opacity: 0.35; cursor: default; }
    .models { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 8px; }
    .model { all: unset; box-sizing: border-box; display: flex; flex-direction: column; gap: 5px; padding: 10px 12px; border-radius: 12px; cursor: pointer; border: 1px solid rgba(255, 255, 255, 0.08); background: rgba(255, 255, 255, 0.02); }
    .model.on { border-color: color-mix(in srgb, var(--g-primary, #fbbf24) 65%, transparent); background: rgba(251, 191, 36, 0.06); }
    .m-top { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
    .m-hints { display: flex; flex-wrap: wrap; gap: 10px; font-size: 11.5px; opacity: 0.8; }
    .m-hints span { display: inline-flex; gap: 3px; align-items: center; }
    .m-hints svg { width: 12px; height: 12px; color: var(--g-primary, #fbbf24); }
    .m-note { font-size: 11px; opacity: 0.6; }
    .quota { display: flex; flex-direction: column; gap: 5px; padding: 10px 12px; border-radius: 12px; background: rgba(0, 0, 0, 0.25); font-size: 12px; }
    .q-top { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-weight: 600; }
    .q-bar { height: 5px; border-radius: 3px; background: rgba(251, 191, 36, 0.14); overflow: hidden; }
    .q-bar i { display: block; height: 100%; background: linear-gradient(90deg, #b8860b, var(--g-primary, #fbbf24)); }
    .msg { display: flex; gap: 7px; align-items: flex-start; font-size: 12.5px; line-height: 1.4; padding: 8px 10px; border-radius: 10px; }
    .msg.ok { color: #4ade80; background: rgba(74, 222, 128, 0.07); }
    .msg.bad { color: #fca5a5; background: rgba(248, 113, 113, 0.08); }
    .msg a, .src a { color: var(--g-primary, #fbbf24); font-weight: 600; }
    .src { font-size: 11px; opacity: 0.6; line-height: 1.5; overflow-wrap: anywhere; }
    .muted { opacity: 0.6; font-weight: 400; }
    .link { all: unset; cursor: pointer; color: var(--g-primary, #fbbf24); font-weight: 600; margin-left: 6px; }
    .spin { width: 13px; height: 13px; border-radius: 50%; border: 2px solid rgba(251, 191, 36, 0.25); border-top-color: var(--g-primary, #fbbf24); animation: rot 0.8s linear infinite; display: inline-block; }
    @keyframes rot { to { transform: rotate(360deg); } }
    @media (max-width: 480px) {
      .card { padding: 12px; }
      .mrow { grid-template-columns: 1.5fr 0.8fr 0.8fr 1fr; font-size: 11px; padding: 6px 8px; }
      .voices, .models { grid-template-columns: 1fr; }
      .actions .btn { flex: 1; }
    }
    @media (prefers-reduced-motion: reduce) { .spin { animation: none; } .chev { transition: none; } }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-tts-wizard": TtsWizard;
  }
}

export { BROWSER_TTS_KEY };
