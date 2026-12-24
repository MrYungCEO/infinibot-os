/**
 * <ib-voice-setup-panel> — Setup › Voice.
 *
 *   ┌ Your voice pipeline: Speech-to-text [Local ▾]  ·  Voice [ElevenLabs ▾] ┐
 *   ├ Local voice ─────────────────────┬ Cloud voices (your keys) ────────────┤
 *   │ [ Start local voice ]            │ OpenAI      STT+TTS  [key] Test&save │
 *   │ Speech-to-text  ● Ready          │ ElevenLabs  TTS      ••••abcd ✓      │
 *   │ Voice           ◌ Downloading 42%│ Deepgram / Groq / Cartesia …         │
 *   │ GPU / memory · self-test · auto  │                                      │
 *   └──────────────────────────────────┴──────────────────────────────────────┘
 *
 * Everything runs in the gateway (voice.local.* / voice.keys.* /
 * voice.pipeline.* RPCs); live statuses arrive on `voice.local.progress`
 * (bridged to LOCAL_VOICE_WINDOW_EVENT) with status polling as a fallback.
 * Keys are sent once to be checked and saved; the panel only ever shows a
 * masked last-4.
 */
import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

import { icon } from "../icons.js";
import { LOCAL_VOICE_WINDOW_EVENT } from "../onboarding/local-voice-model.js";
import "./local-voice-setup.js";
import "./upgrade-gate/upgrade-gate.js";

type Requester = { request: (method: string, params?: unknown) => Promise<unknown> };

export type ComponentPhase =
  | "not-installed"
  | "stopped"
  | "downloading"
  | "starting"
  | "warming"
  | "ready"
  | "error";

export interface PanelComponent {
  id: "stt" | "tts";
  label: string;
  phase: ComponentPhase;
  percent: number | null;
  detail: string;
  backend: "engine" | "docker" | "cloud" | "none";
  provider: string;
  model?: string;
  container?: string | null;
  error: {
    code: string;
    title: string;
    message: string;
    action: string;
    fixes?: Array<{ id: "cpu" | "smaller-model" | "retry"; label: string; detail: string }>;
  } | null;
  actions: Array<"start" | "stop" | "restart">;
}

export interface PanelPipeline {
  supported: boolean;
  message?: string;
  components: PanelComponent[];
  ready: boolean;
  hasLocal: boolean;
  gpu: {
    available: boolean;
    name?: string;
    usedMb?: number;
    totalMb?: number;
    freeMb?: number;
    busy: boolean;
    processes: Array<{ label: string; usedMb: number }>;
  } | null;
  ram: { totalGb: number; freeGb: number; low: boolean };
  warnings: string[];
  autoStart: boolean;
  selfTest: {
    ok: boolean;
    heard: string | null;
    summary: string;
    tts: { ms: number; provider: string };
    stt: { ms: number; provider: string };
  } | null;
  busy: boolean;
}

export interface PanelKey {
  provider: string;
  capabilities: Array<"stt" | "tts">;
  hasKey: boolean;
  source: "voice.json" | "infinibot" | "env" | null;
  masked: string | null;
  signupUrl?: string;
}

export interface PanelChoice {
  configured: boolean;
  stt: { provider: string; local: boolean; model?: string; hasKey: boolean };
  tts: { provider: string; local: boolean; model?: string; hasKey: boolean };
  sttOptions?: Array<{ id: string; label: string }>;
  ttsOptions?: Array<{ id: string; label: string }>;
  localSupported?: boolean;
  /** Local voice engine (voice.native.tts): kokoro | chatterbox. */
  ttsEngine?: string;
  ttsEngineOptions?: Array<{ id: string; label: string; available: boolean; hint?: string }>;
}

const NAMES: Record<string, string> = {
  native: "Local (this computer)",
  openai: "OpenAI",
  elevenlabs: "ElevenLabs",
  groq: "Groq",
  deepgram: "Deepgram",
  cartesia: "Cartesia",
  speaches: "Speaches",
  kokoro: "Kokoro",
  engine: "Built-in engine",
};
const BLURB: Record<string, string> = {
  openai: "Speech-to-text (Whisper) and voices",
  elevenlabs: "Natural studio voices",
  deepgram: "Fast speech-to-text (Nova)",
  groq: "Very fast Whisper speech-to-text",
  cartesia: "Low-latency voices (Sonic)",
};

const PHASE_LABEL: Record<ComponentPhase, string> = {
  "not-installed": "Not set up",
  stopped: "Stopped",
  downloading: "Downloading",
  starting: "Starting",
  warming: "Warming up model",
  ready: "Ready",
  error: "Needs attention",
};

const LIVE_PHASES = new Set<ComponentPhase>(["downloading", "starting", "warming"]);

@customElement("ib-voice-setup-panel")
export class VoiceSetupPanel extends LitElement {
  @property({ attribute: false }) client: Requester | null = null;
  /** Previews / screenshots: render the given data, never call the gateway. */
  @property({ type: Boolean }) frozen = false;
  @property({ attribute: false }) pipeline: PanelPipeline | null = null;
  @property({ attribute: false }) keys: PanelKey[] = [];
  @property({ attribute: false }) choice: PanelChoice | null = null;

  @state() private drafts: Record<string, string> = {};
  @state() private keyMsg: Record<string, { ok: boolean; text: string } | undefined> = {};
  @state() private keyBusy: Record<string, boolean> = {};
  @state() private acting: string | null = null;
  @state() private rpcError: string | null = null;
  @state() private showDetails = false;
  @state() private testing = false;

  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private onProgress = (e: Event) => {
    const p = (e as CustomEvent<{ pipeline?: PanelPipeline }>).detail?.pipeline;
    if (p && !this.frozen) this.pipeline = p;
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(LOCAL_VOICE_WINDOW_EVENT, this.onProgress);
    if (!this.frozen) void this.refresh();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(LOCAL_VOICE_WINDOW_EVENT, this.onProgress);
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private async rpc<T>(method: string, params: unknown = {}): Promise<T | null> {
    if (!this.client || this.frozen) return null;
    try {
      this.rpcError = null;
      return (await this.client.request(method, params)) as T;
    } catch (err) {
      this.rpcError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  private async refresh(): Promise<void> {
    const [pipe, keys, choice] = await Promise.all([
      this.rpc<PanelPipeline>("voice.local.pipeline"),
      this.rpc<{ providers: PanelKey[] }>("voice.keys.status"),
      this.rpc<PanelChoice>("voice.pipeline.get"),
    ]);
    if (pipe) this.pipeline = pipe;
    if (keys) this.keys = keys.providers;
    if (choice) this.choice = choice;
    this.schedulePoll();
  }

  private schedulePoll(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.frozen || !this.isConnected) return;
    const live =
      this.pipeline?.busy || this.pipeline?.components.some((c) => LIVE_PHASES.has(c.phase));
    this.pollTimer = setTimeout(
      async () => {
        const pipe = await this.rpc<PanelPipeline>("voice.local.pipeline");
        if (pipe) this.pipeline = pipe;
        this.schedulePoll();
      },
      live ? 2000 : 15000,
    );
  }

  private async act(method: string, params: Record<string, unknown> = {}, key = method) {
    this.acting = key;
    const r = await this.rpc<PanelPipeline>(method, params);
    if (r && "components" in r) this.pipeline = r;
    this.acting = null;
    this.schedulePoll();
  }

  private async selfTest(): Promise<void> {
    this.testing = true;
    await this.rpc("voice.local.selfTest");
    const pipe = await this.rpc<PanelPipeline>("voice.local.pipeline");
    if (pipe) this.pipeline = pipe;
    this.testing = false;
  }

  private async saveKey(provider: string): Promise<void> {
    const apiKey = (this.drafts[provider] ?? "").trim();
    this.keyBusy = { ...this.keyBusy, [provider]: true };
    if (!apiKey) {
      // Nothing typed: check the key that is already saved.
      const r = await this.rpc<{ ok: boolean; message: string }>("voice.setup.validateKey", {
        provider,
        useSaved: true,
      });
      if (r) this.keyMsg = { ...this.keyMsg, [provider]: { ok: r.ok, text: r.message } };
    } else {
      const r = await this.rpc<{
        saved: boolean;
        validation: { ok: boolean; message: string };
        providers?: PanelKey[];
      }>("voice.keys.set", { provider, apiKey });
      if (r) {
        this.keyMsg = {
          ...this.keyMsg,
          [provider]: {
            ok: r.saved,
            text: r.saved ? `${r.validation.message} · saved` : r.validation.message,
          },
        };
        if (r.saved) {
          this.drafts = { ...this.drafts, [provider]: "" };
          if (r.providers) this.keys = r.providers;
          const choice = await this.rpc<PanelChoice>("voice.pipeline.get");
          if (choice) this.choice = choice;
        }
      }
    }
    this.keyBusy = { ...this.keyBusy, [provider]: false };
  }

  private async removeKey(provider: string): Promise<void> {
    const r = await this.rpc<{ providers: PanelKey[] }>("voice.keys.delete", { provider });
    if (r) this.keys = r.providers;
    this.keyMsg = { ...this.keyMsg, [provider]: { ok: true, text: "Key removed" } };
  }

  private async chooseEngine(engine: string): Promise<void> {
    const r = await this.rpc<PanelChoice>("voice.pipeline.set", { tts: { engine } });
    if (r) this.choice = { ...this.choice, ...r } as PanelChoice;
  }

  private renderEngine(): TemplateResult | null {
    const c = this.choice;
    if (!c?.ttsEngineOptions?.length || c.tts?.provider !== "native") return null;
    const current = c.ttsEngine ?? "kokoro";
    const sel = c.ttsEngineOptions.find((o) => o.id === current);
    return html`<div class="engine-row">
      <label
        ><span class="lbl">Local voice engine</span>
        <select
          aria-label="Local voice engine"
          data-testid="voice-choice-tts-engine"
          .value=${current}
          @change=${(e: Event) => void this.chooseEngine((e.target as HTMLSelectElement).value)}
        >
          ${c.ttsEngineOptions.map(
            (o) =>
              html`<option value=${o.id} ?selected=${o.id === current}>
                ${o.label}${o.available ? "" : " — not running"}
              </option>`,
          )}
        </select></label
      >
      ${
        current === "chatterbox"
          ? html`<span class="hint"
            >${
              sel?.available === false
                ? sel.hint
                : "Falls back to Kokoro automatically if Chatterbox is down or slow."
            }</span
          >`
          : null
      }
    </div>`;
  }

  private async choose(kind: "stt" | "tts", provider: string): Promise<void> {
    const r = await this.rpc<PanelChoice>("voice.pipeline.set", { [kind]: { provider } });
    if (r) this.choice = { ...this.choice, ...r };
    const pipe = await this.rpc<PanelPipeline>("voice.local.pipeline");
    if (pipe) this.pipeline = pipe;
  }

  // ── render ───────────────────────────────────────────────────────────────

  render(): TemplateResult {
    return html`
      ${this.renderChoice()}
      ${this.rpcError ? html`<div class="banner err" role="alert">${icon("alertCircle")} ${this.rpcError}</div>` : nothing}
      <div class="cols">
        ${this.renderLocal()} ${this.renderCloud()}
      </div>
    `;
  }

  private keyFor(provider: string): PanelKey | undefined {
    return this.keys.find((k) => k.provider === provider);
  }

  private renderChoice(): TemplateResult {
    const c = this.choice;
    const opt = (kind: "stt" | "tts") => {
      const list = (kind === "stt" ? c?.sttOptions : c?.ttsOptions) ?? [
        { id: "native", label: NAMES.native! },
      ];
      const current = c ? (kind === "stt" ? c.stt.provider : c.tts.provider) : "native";
      return html`<select
        aria-label=${kind === "stt" ? "Speech-to-text provider" : "Voice provider"}
        data-testid=${`voice-choice-${kind}`}
        .value=${current}
        @change=${(e: Event) => void this.choose(kind, (e.target as HTMLSelectElement).value)}
      >
        ${list.map((o) => {
          const needsKey = o.id !== "native" && !this.keyFor(o.id)?.hasKey;
          const localOff = o.id === "native" && c?.localSupported === false;
          return html`<option value=${o.id} ?selected=${o.id === current} ?disabled=${localOff}>
            ${NAMES[o.id] ?? o.label}${needsKey ? " — add key" : ""}
          </option>`;
        })}
      </select>`;
    };
    const comp = (id: "stt" | "tts") => this.pipeline?.components?.find((x) => x.id === id);
    const dot = (id: "stt" | "tts") => {
      const p = comp(id)?.phase;
      return html`<span class="dot ${p ?? "stopped"}" title=${p ? PHASE_LABEL[p] : ""}></span>`;
    };
    return html`<section class="glass choice" data-testid="voice-pipeline-choice">
      <div class="eyebrow">Your voice pipeline</div>
      <div class="choice-row">
        <label><span class="lbl">${dot("stt")} <span>Speech-to-text</span></span> ${opt("stt")}</label>
        <span class="arrow" aria-hidden="true">→</span>
        <label class="brain"><span>Your agent replies</span></label>
        <span class="arrow" aria-hidden="true">→</span>
        <label><span class="lbl">${dot("tts")} <span>Voice</span></span> ${opt("tts")}</label>
      </div>
      ${this.renderEngine()}
      <div class="hint">
        Mix and match: local is private and free; cloud uses your own keys. Voice mode, chat
        read-aloud and the phone app all use this pipeline.
      </div>
    </section>`;
  }

  private renderLocal(): TemplateResult {
    const p = this.pipeline;
    if (p && p.supported === false) {
      // Local voice needs this machine's hardware: the shared gate explains it
      // and points at cloud voice (just below) or the desktop app.
      return html`<section class="voice-local-gate" data-testid="voice-local">
        <ib-upgrade-gate
          feature="voice-local"
          detail=${p.message ?? ""}
          .context=${{ capability: "missing", missingReason: "machine" }}
          @ib-gate-setup=${(e: Event) => {
            e.preventDefault();
            this.renderRoot.querySelector('[data-testid="voice-cloud"]')?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
        ></ib-upgrade-gate>
      </section>`;
    }
    const comps = p?.components ?? [];
    const local = comps.filter((c) => c.backend !== "cloud");
    const allReady = local.length > 0 && local.every((c) => c.phase === "ready");
    const anyLive = local.some((c) => LIVE_PHASES.has(c.phase)) || !!p?.busy;
    const anyRunning = local.some((c) => c.phase === "ready" || LIVE_PHASES.has(c.phase));
    const notSetUp = local.length > 0 && local.every((c) => c.phase === "not-installed");
    const startLabel = anyLive
      ? "Starting…"
      : allReady
        ? "Local voice is running"
        : notSetUp
          ? "Set up & start local voice"
          : "Start local voice";
    return html`<section class="glass card" data-testid="voice-local">
      <div class="head">
        <div>
          <div class="eyebrow">Local voice · private · free</div>
          <h3>Runs on this computer</h3>
        </div>
        ${allReady ? html`<span class="pill ok">${icon("check")} Ready</span>` : nothing}
      </div>
      ${
        local.length === 0 && p
          ? html`
              <p class="muted">
                Both parts use cloud voices right now. Pick “Local” above to run one on this computer.
              </p>
            `
          : html`
            <div class="actions">
              <button
                class="btn gold"
                data-testid="voice-local-start"
                ?disabled=${anyLive || allReady || this.acting !== null}
                @click=${() => void this.act("voice.local.start", { component: "all" }, "start-all")}
              >
                ${
                  anyLive
                    ? html`
                        <span class="spin"></span>
                      `
                    : icon("play")
                } ${startLabel}
              </button>
              ${
                anyRunning
                  ? html`<button class="btn ghost" data-testid="voice-local-stop" ?disabled=${this.acting !== null}
                      @click=${() => void this.act("voice.local.stop", { component: "all" }, "stop-all")}>
                      ${icon("square")} Stop
                    </button>
                    <button class="btn ghost" ?disabled=${this.acting !== null}
                      @click=${() => void this.act("voice.local.restart", { component: "all" }, "restart-all")}>
                      ${icon("refresh")} Restart
                    </button>`
                  : nothing
              }
            </div>
            <ul class="comps">
              ${local.map((c) => this.renderComponent(c))}
            </ul>
          `
      }
      ${
        p?.warnings?.length
          ? html`<div class="banner warn">${icon("alert")}<div>${p.warnings.map((w) => html`<div>${w}</div>`)}</div></div>`
          : nothing
      }
      ${this.renderHardware()}
      ${this.renderSelfTest()}
      <label class="toggle">
        <input
          type="checkbox"
          data-testid="voice-autostart"
          .checked=${p?.autoStart ?? true}
          @change=${(e: Event) =>
            void this.rpc("voice.local.autoStart", {
              enabled: (e.target as HTMLInputElement).checked,
            }).then(() => this.refresh())}
        />
        <span>Start local voice when InfiniBot starts</span>
      </label>
      <button class="link" @click=${() => (this.showDetails = !this.showDetails)}>
        ${this.showDetails ? "Hide" : "Show"} setup details (engine choice, Docker help, log)
      </button>
      ${
        this.showDetails && !this.frozen
          ? html`<ib-local-voice-setup .client=${this.client} context="settings"></ib-local-voice-setup>`
          : nothing
      }
    </section>`;
  }

  private renderComponent(c: PanelComponent): TemplateResult {
    const btn = (a: "start" | "stop" | "restart") =>
      html`<button
        class="btn tiny ghost"
        data-testid=${`voice-${c.id}-${a}`}
        ?disabled=${this.acting !== null}
        @click=${() => void this.act(`voice.local.${a}`, { component: c.id }, `${a}-${c.id}`)}
      >
        ${a === "start" ? "Start" : a === "stop" ? "Stop" : "Restart"}
      </button>`;
    const where = [NAMES[c.provider] ?? c.provider, c.model].filter(Boolean).join(" · ");
    return html`<li class="comp ${c.phase}" data-testid=${`voice-comp-${c.id}`} data-phase=${c.phase}>
      <div class="comp-head">
        <span class="dot ${c.phase}"></span>
        <div class="comp-title">
          <strong>${c.label}</strong>
          <span class="muted small" title=${where}>${where}</span>
        </div>
        <span class="status ${c.phase}">
          ${PHASE_LABEL[c.phase]}${c.phase === "downloading" && c.percent != null ? ` ${c.percent}%` : ""}
        </span>
        <span class="comp-actions">${c.actions.map(btn)}</span>
      </div>
      ${
        c.phase === "downloading"
          ? html`<div class="bar"><span style="width:${Math.max(2, c.percent ?? 0)}%"></span></div>`
          : LIVE_PHASES.has(c.phase)
            ? html`
                <div class="bar indet"><span></span></div>
              `
            : nothing
      }
      ${c.phase !== "error" && c.detail ? html`<div class="muted small detail">${c.detail}</div>` : nothing}
      ${
        c.error
          ? html`<div class="fix" role="status">
            <div class="fix-title">${icon("alertCircle")} ${c.error.title}</div>
            <div>${c.error.message}</div>
            <div class="fix-action"><b>Fix:</b> ${c.error.action}</div>
            ${
              c.error.fixes?.length
                ? html`<div class="fix-buttons">
                  ${c.error.fixes.map(
                    (f) => html`<button
                      class="btn tiny ${f.id === "cpu" ? "gold" : "ghost"}"
                      title=${f.detail}
                      data-testid=${`voice-gpufix-${f.id}`}
                      ?disabled=${this.acting !== null}
                      @click=${() => void this.act("voice.local.gpuFix", { fix: f.id }, `fix-${f.id}`)}
                    >
                      ${f.label}
                    </button>`,
                  )}
                </div>`
                : nothing
            }
          </div>`
          : nothing
      }
    </li>`;
  }

  private renderHardware(): TemplateResult | typeof nothing {
    const p = this.pipeline;
    if (!p) return nothing;
    const gpu = p.gpu;
    const gb = (mb?: number) => (mb == null ? "?" : `${(mb / 1024).toFixed(1)} GB`);
    return html`<div class="hw" data-testid="voice-hw">
      <div>
        <span class="muted small">Graphics card</span>
        <div>
          ${
            gpu?.available
              ? html`${gpu.name} · ${gb(gpu.usedMb)} of ${gb(gpu.totalMb)} used${
                  gpu.busy
                    ? html`
                        <span class="pill warn">nearly full</span>
                      `
                    : nothing
                }`
              : html`
                  None found — voice runs on the processor
                `
          }
        </div>
        ${
          gpu?.available && gpu.processes.length
            ? html`<div class="muted small">Using it: ${gpu.processes
                .slice(0, 3)
                .map((x) => `${x.label} (${gb(x.usedMb)})`)
                .join(", ")}</div>`
            : nothing
        }
      </div>
      <div>
        <span class="muted small">Memory</span>
        <div>${p.ram.freeGb} GB free of ${p.ram.totalGb} GB${
          p.ram.low
            ? html`
                <span class="pill warn">low</span>
              `
            : nothing
        }</div>
      </div>
    </div>`;
  }

  private renderSelfTest(): TemplateResult {
    const t = this.pipeline?.selfTest;
    return html`<div class="selftest" data-testid="voice-selftest">
      <button class="btn ghost" ?disabled=${this.testing || this.acting !== null} @click=${() => void this.selfTest()}>
        ${
          this.testing
            ? html`
                <span class="spin"></span>
              `
            : icon("mic")
        } Test the whole pipeline
      </button>
      <span class="muted small">Speaks “Hello! Your voice is ready.” and listens to it.</span>
      ${
        t
          ? html`<div class="result ${t.ok ? "ok" : "bad"}">
            ${t.ok ? icon("check") : icon("alertCircle")} ${t.summary}
            <span class="muted small">voice ${t.tts.ms} ms · speech-to-text ${t.stt.ms} ms</span>
          </div>`
          : nothing
      }
    </div>`;
  }

  private renderCloud(): TemplateResult {
    const order = ["openai", "elevenlabs", "deepgram", "groq", "cartesia"];
    const rows = order
      .map(
        (id) =>
          this.keyFor(id) ?? {
            provider: id,
            capabilities: [],
            hasKey: false,
            source: null,
            masked: null,
          },
      )
      .map((k) => this.renderKey(k as PanelKey));
    return html`<section class="glass card" data-testid="voice-cloud">
      <div class="head">
        <div>
          <div class="eyebrow">Cloud voices · your own keys</div>
          <h3>Use a provider you already pay for</h3>
        </div>
      </div>
      <p class="muted small">
        Keys are checked with a free call, then saved in InfiniBot's API keys (the same place as
        Setup › API keys). They never leave this computer except to the provider.
      </p>
      <ul class="keys">${rows}</ul>
    </section>`;
  }

  private renderKey(k: PanelKey): TemplateResult {
    const id = k.provider;
    const caps = (k.capabilities?.length ? k.capabilities : id === "openai" ? ["stt", "tts"] : [])
      .map((c) => (c === "stt" ? "Speech-to-text" : "Voice"))
      .join(" + ");
    const msg = this.keyMsg[id];
    const src =
      k.source === "env"
        ? "from environment"
        : k.source === "voice.json"
          ? "from voice settings"
          : "saved in InfiniBot";
    return html`<li class="key" data-testid=${`voice-key-${id}`}>
      <div class="key-head">
        <div>
          <strong>${NAMES[id] ?? id}</strong>
          <span class="muted small">${caps}${BLURB[id] ? ` · ${BLURB[id]}` : ""}</span>
        </div>
        ${
          k.hasKey
            ? html`<span class="pill ok" title=${src}>${icon("key")} ${k.masked} · ${src}</span>`
            : html`
                <span class="pill dim">No key</span>
              `
        }
      </div>
      <div class="key-row">
        <input
          type="password"
          autocomplete="off"
          spellcheck="false"
          placeholder=${k.hasKey ? "Paste a new key to replace it" : `Paste your ${NAMES[id] ?? id} API key`}
          aria-label=${`${NAMES[id] ?? id} API key`}
          .value=${this.drafts[id] ?? ""}
          @input=${(e: Event) => (this.drafts = { ...this.drafts, [id]: (e.target as HTMLInputElement).value })}
          @keydown=${(e: KeyboardEvent) => e.key === "Enter" && void this.saveKey(id)}
        />
        <button
          class="btn tiny gold"
          data-testid=${`voice-key-${id}-save`}
          ?disabled=${this.keyBusy[id] || (!k.hasKey && !(this.drafts[id] ?? "").trim())}
          @click=${() => void this.saveKey(id)}
        >
          ${
            this.keyBusy[id]
              ? html`
                  <span class="spin"></span>
                `
              : nothing
          }
          ${(this.drafts[id] ?? "").trim() || !k.hasKey ? "Test & save" : "Test key"}
        </button>
        ${
          k.hasKey && k.source === "infinibot"
            ? html`<button class="btn tiny ghost" @click=${() => void this.removeKey(id)}>Remove</button>`
            : nothing
        }
      </div>
      <div class="key-foot">
        ${msg ? html`<span class="${msg.ok ? "ok-text" : "err-text"}">${msg.text}</span>` : nothing}
        ${
          k.signupUrl
            ? html`<a href=${k.signupUrl} target="_blank" rel="noopener">Get a key ↗</a>`
            : nothing
        }
      </div>
    </li>`;
  }

  static styles = css`
    :host {
      display: grid;
      gap: 16px;
      color: var(--g-fg, var(--text, #ece7da));
      --gold: var(--g-primary, #d4af37);
      --line: color-mix(in srgb, var(--gold) 16%, var(--g-border, #2a2a2a));
      --surface: color-mix(in srgb, var(--g-surface, #121212) 82%, transparent);
      font-size: 14px;
    }
    .glass {
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 18px 20px;
      background:
        radial-gradient(
          120% 140% at 0% 0%,
          color-mix(in srgb, var(--gold) 7%, transparent),
          transparent 55%
        ),
        var(--surface);
      backdrop-filter: blur(14px) saturate(1.2);
      -webkit-backdrop-filter: blur(14px) saturate(1.2);
      box-shadow:
        var(--g-shadow, 0 10px 30px rgba(0, 0, 0, 0.35)),
        inset 0 1px 0 rgba(255, 255, 255, 0.04);
      min-width: 0;
    }
    .cols {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
      gap: 16px;
      align-items: start;
    }
    .voice-local-gate { grid-column: 1 / -1; }
    .card {
      display: grid;
      gap: 14px;
    }
    .head {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      align-items: flex-start;
    }
    h3 {
      margin: 4px 0 0;
      font-size: 17px;
      font-weight: 650;
      color: var(--g-fg, #f5f1e6);
    }
    .eyebrow {
      font-size: 11px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      font-weight: 650;
      color: var(--gold);
    }
    .muted {
      color: var(--g-fg-dim, var(--muted, #9a958a));
    }
    .small {
      font-size: 12.5px;
    }
    p {
      margin: 0;
      line-height: 1.5;
    }
    .choice {
      display: grid;
      gap: 10px;
    }
    .choice-row {
      display: flex;
      flex-wrap: wrap;
      gap: 10px 14px;
      align-items: center;
    }
    .choice-row label {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
    }
    .choice-row .lbl {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .choice-row .brain span {
      padding: 6px 12px;
      border-radius: 999px;
      border: 1px dashed var(--line);
      color: var(--g-fg-dim, #9a958a);
      font-weight: 500;
    }
    .engine-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 12px;
      align-items: center;
    }
    .engine-row label {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
    }
    .arrow {
      color: var(--gold);
      opacity: 0.7;
    }
    .hint {
      font-size: 12.5px;
      color: var(--g-fg-dim, #9a958a);
    }
    select,
    input {
      background: color-mix(in srgb, var(--g-bg-deep, #0a0a0a) 75%, transparent);
      color: inherit;
      border: 1px solid var(--line);
      border-radius: 10px;
      padding: 8px 10px;
      font: inherit;
      min-width: 0;
    }
    select:focus-visible,
    input:focus-visible,
    button:focus-visible {
      outline: 2px solid color-mix(in srgb, var(--gold) 70%, transparent);
      outline-offset: 2px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      border-radius: 11px;
      padding: 10px 16px;
      font: inherit;
      font-weight: 650;
      cursor: pointer;
      border: 1px solid var(--line);
      background: transparent;
      color: inherit;
      min-height: 40px;
      transition:
        background 0.15s,
        border-color 0.15s,
        opacity 0.15s;
    }
    .btn:disabled {
      opacity: 0.55;
      cursor: default;
    }
    .btn.gold {
      background: linear-gradient(
        180deg,
        color-mix(in srgb, var(--gold) 92%, #fff 8%),
        color-mix(in srgb, var(--gold) 80%, #000 20%)
      );
      color: #15110a;
      border-color: color-mix(in srgb, var(--gold) 70%, #000);
      box-shadow: 0 6px 22px color-mix(in srgb, var(--gold) 28%, transparent);
    }
    .btn.ghost:hover:not(:disabled) {
      background: color-mix(in srgb, var(--gold) 9%, transparent);
    }
    .btn.tiny {
      padding: 6px 11px;
      min-height: 32px;
      font-size: 13px;
      border-radius: 9px;
    }
    .link {
      background: none;
      border: 0;
      padding: 0;
      color: var(--gold);
      cursor: pointer;
      font: inherit;
      font-size: 12.5px;
      justify-self: start;
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .comps,
    .keys {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 10px;
    }
    .comp,
    .key {
      border: 1px solid var(--line);
      border-radius: 12px;
      padding: 12px 14px;
      background: color-mix(in srgb, var(--g-bg-deep, #0a0a0a) 45%, transparent);
      display: grid;
      gap: 8px;
      min-width: 0;
    }
    .comp.error {
      border-color: color-mix(in srgb, #e5484d 45%, var(--line));
    }
    .comp.ready {
      border-color: color-mix(in srgb, #3dd68c 30%, var(--line));
    }
    .comp-head {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .comp-title {
      display: grid;
      flex: 1 1 140px;
      min-width: 0;
    }
    .comp-title .small {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .comp-actions {
      display: inline-flex;
      gap: 6px;
    }
    .status {
      font-weight: 650;
      font-size: 13px;
    }
    .status.ready {
      color: #3dd68c;
    }
    .status.error {
      color: #ff6b6b;
    }
    .status.downloading,
    .status.starting,
    .status.warming {
      color: var(--gold);
    }
    .status.stopped,
    .status.not-installed {
      color: var(--g-fg-dim, #9a958a);
    }
    .dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #5a564d;
      flex: none;
    }
    .dot.ready {
      background: #3dd68c;
      box-shadow: 0 0 10px #3dd68c88;
    }
    .dot.error {
      background: #ff6b6b;
    }
    .dot.downloading,
    .dot.starting,
    .dot.warming {
      background: var(--gold);
      animation: pulse 1.2s ease-in-out infinite;
    }
    @keyframes pulse {
      50% {
        opacity: 0.35;
      }
    }
    .bar {
      height: 6px;
      border-radius: 99px;
      background: color-mix(in srgb, var(--gold) 12%, transparent);
      overflow: hidden;
    }
    .bar span {
      display: block;
      height: 100%;
      background: var(--gold);
      border-radius: 99px;
      transition: width 0.4s;
    }
    .bar.indet span {
      width: 35%;
      animation: slide 1.4s ease-in-out infinite;
    }
    @keyframes slide {
      0% {
        transform: translateX(-100%);
      }
      100% {
        transform: translateX(300%);
      }
    }
    .fix {
      border-radius: 10px;
      padding: 10px 12px;
      display: grid;
      gap: 6px;
      line-height: 1.45;
      background: color-mix(in srgb, #e5484d 9%, transparent);
      border: 1px solid color-mix(in srgb, #e5484d 30%, transparent);
    }
    .fix-title {
      display: flex;
      gap: 6px;
      align-items: center;
      font-weight: 650;
      color: #ffb4b4;
    }
    .fix-buttons {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 2px;
    }
    .banner {
      display: flex;
      gap: 8px;
      align-items: flex-start;
      border-radius: 10px;
      padding: 10px 12px;
      line-height: 1.45;
    }
    .banner.warn {
      background: color-mix(in srgb, var(--gold) 9%, transparent);
      border: 1px solid color-mix(in srgb, var(--gold) 30%, transparent);
    }
    .banner.err {
      background: color-mix(in srgb, #e5484d 10%, transparent);
      border: 1px solid color-mix(in srgb, #e5484d 35%, transparent);
    }
    .hw {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
      gap: 10px;
      font-size: 13px;
      align-items: start;
    }
    .hw > div {
      display: grid;
      gap: 2px;
      min-width: 0;
      align-content: start;
    }
    .selftest {
      display: grid;
      gap: 6px;
      justify-items: start;
    }
    .result {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
      font-weight: 600;
    }
    .result.ok {
      color: #3dd68c;
    }
    .result.bad {
      color: #ffb4b4;
    }
    .toggle {
      display: flex;
      gap: 8px;
      align-items: center;
      font-size: 13px;
      cursor: pointer;
    }
    .toggle input {
      accent-color: var(--gold);
      width: 16px;
      height: 16px;
      padding: 0;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border-radius: 999px;
      padding: 3px 10px;
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
    }
    .pill.ok {
      color: #3dd68c;
      background: color-mix(in srgb, #3dd68c 12%, transparent);
    }
    .pill.warn {
      color: var(--gold);
      background: color-mix(in srgb, var(--gold) 14%, transparent);
    }
    .pill.dim {
      color: var(--g-fg-dim, #9a958a);
      border: 1px solid var(--line);
    }
    .key-head {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
    }
    .key-head > div {
      display: grid;
      min-width: 0;
    }
    .key-row {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .key-row input {
      flex: 1 1 180px;
    }
    .key-foot {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      font-size: 12.5px;
      flex-wrap: wrap;
    }
    .key-foot a {
      color: var(--gold);
      text-decoration: none;
    }
    .ok-text {
      color: #3dd68c;
    }
    .err-text {
      color: #ff8a8a;
    }
    .spin {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 2px solid currentColor;
      border-right-color: transparent;
      animation: spin 0.8s linear infinite;
      display: inline-block;
    }
    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (max-width: 520px) {
      .glass {
        padding: 14px;
        border-radius: 14px;
      }
      .cols {
        grid-template-columns: minmax(0, 1fr);
      }
      .arrow,
      .choice-row .brain {
        display: none;
      }
      .choice-row label {
        width: 100%;
        flex-direction: column;
        align-items: stretch;
        gap: 6px;
      }
      .choice-row select {
        width: 100%;
      }
      .actions .btn {
        flex: 1 1 auto;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .dot,
      .bar.indet span,
      .spin {
        animation: none;
      }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-voice-setup-panel": VoiceSetupPanel;
  }
}
