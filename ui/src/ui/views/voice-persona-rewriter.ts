/**
 * <voice-persona-rewriter> — "Local style rewriter" controls of ONE 18+ /
 * private persona (custom 18+ personas can turn
 * it on). The cloud brain thinks and uses tools; a local model restyles each
 * sentence into the persona's voice before TTS. Shown only inside private
 * personas' editors (Agents › Voice tab, Voice › Personas); every other
 * persona never gets it.
 *
 * Mode (off / local model / same brain), the local model picker (installed
 * Ollama / llama.cpp models), GPU or CPU, rewrite strength, the max added
 * latency, a status chip (on/off + last latency), help when the local model
 * is not running or not installed, and a Test box: original vs rewritten
 * with per-sentence path and timing.
 *
 * RPCs: voice.persona.rewriter.status / .test / .pull, localRuntimes.start.
 * Edits are emitted as `rewriter-change` ({ rewriter }); the host editor saves.
 */

import { LitElement, css, html, nothing, svg, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";

type Client = { request: (method: string, params?: unknown) => Promise<unknown> };

export type RewriterSettings = {
  mode: "off" | "local" | "brain";
  runtime?: string;
  model?: string;
  strength: number;
  budgetMs: number;
  device?: "gpu" | "cpu";
};
type ModelRow = { runtime: string; model: string; loaded: boolean; sizeMb?: number; params?: string; recommended: boolean };
type Last = { at: number; firstSentenceAddedMs: number | null; rewritten: number; kept: number; reasons: string[] };
type Pull = { model: string; status: string; completed?: number; total?: number; error?: string; done: boolean };
type Status = {
  runtimeUp: boolean;
  ollamaUp: boolean;
  models: ModelRow[];
  defaultModel: string;
  defaultInstalled: boolean;
  chatterboxOnGpu: boolean;
  eligible: boolean;
  settings: RewriterSettings | null;
  last: Last | null;
  pull: Pull | null;
};
type Sentence = { original: string; text: string; path: "rewritten" | "original"; reason?: string; ms: number };
type TestResult = {
  original: string;
  rewritten: string;
  model: string;
  device?: string;
  budgetMs: number;
  firstSentenceAddedMs: number | null;
  totalMs: number;
  sentences: Sentence[];
};
type PersonaLike = { id: string; name: string; presetId?: string; rewriter?: RewriterSettings } & Record<string, unknown>;

const P = (d: TemplateResult) =>
  html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  wand: P(svg`<path d="M4 20L15 9"/><path d="M14 4l1 2.5L17.5 7.5 15 8.5 14 11l-1-2.5L10.5 7.5 13 6.5z"/><path d="M19 13l.6 1.4L21 15l-1.4.6L19 17l-.6-1.4L17 15l1.4-.6z"/>`),
  chip: P(svg`<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/>`),
  gpu: P(svg`<rect x="2" y="7" width="20" height="11" rx="2"/><circle cx="9" cy="12.5" r="2.6"/><circle cx="16" cy="12.5" r="2.6"/><path d="M5 18v3M19 18v3"/>`),
  play: P(svg`<path d="M8 5l11 7-11 7z"/>`),
  down: P(svg`<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>`),
  power: P(svg`<path d="M12 3v8"/><path d="M6.4 7.5a8 8 0 1 0 11.2 0"/>`),
  lock: P(svg`<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>`),
  bolt: P(svg`<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>`),
  warn: P(svg`<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/>`),
  check: P(svg`<path d="M5 12l5 5 9-10"/>`),
};

const DEFAULTS: RewriterSettings = { mode: "off", runtime: "ollama", strength: 60, budgetMs: 350, device: "gpu" };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const gb = (mb?: number) => (mb ? (mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`) : "");
const strengthLabel = (n: number) => (n < 25 ? "Light touch" : n < 60 ? "Medium" : n < 85 ? "Strong" : "Full character");

@customElement("voice-persona-rewriter")
export class VoicePersonaRewriter extends LitElement {
  @property({ attribute: false }) client: Client | null = null;
  @property() agentId = "main";
  /** The persona being edited (unsaved draft is fine). */
  @property({ attribute: false }) persona: PersonaLike | null = null;

  @state() private status: Status | null = null;
  @state() private statusError = "";
  @state() private testText = "The deploy finished in 4 minutes and all 42 tests passed. I opened a pull request for the login fix, but it is not merged yet.";
  @state() private result: TestResult | null = null;
  @state() private busy = "";
  @state() private error = "";
  private loadedFor = "";
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  static styles = css`
    :host { display: block; min-width: 0; color: #ece6d6; font: 400 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
    * { box-sizing: border-box; }
    svg { width: 16px; height: 16px; flex: none; }
    button, input, select { font: inherit; }
    .wrap { display: grid; gap: 14px; padding: 16px; border-radius: 18px; border: 1px solid rgba(214, 166, 42, 0.28);
      background: radial-gradient(120% 80% at 0% 0%, rgba(245, 200, 75, 0.07), transparent 60%), linear-gradient(180deg, #15130e, #08080a 70%);
      box-shadow: inset 0 1px 0 rgba(255, 236, 180, 0.07), 0 18px 40px -24px rgba(0, 0, 0, 0.8); min-width: 0; }
    .head { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
    .orb { width: 40px; height: 40px; border-radius: 13px; display: grid; place-items: center; flex: none; color: #1a1405;
      background: radial-gradient(120% 120% at 30% 20%, #fff0b8, #d6a62a 60%, #7a5a12); box-shadow: 0 0 22px -6px rgba(245, 200, 75, 0.7); }
    .orb svg { width: 20px; height: 20px; }
    .ht { flex: 1; min-width: 0; display: grid; gap: 4px; }
    .ttl { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14.5px; font-weight: 650; color: #fff4d2; }
    .k { font: 600 9.5px/1 var(--mono, "JetBrains Mono", ui-monospace, monospace); letter-spacing: 0.2em; text-transform: uppercase; color: rgba(236, 230, 214, 0.5); }
    .sub { color: rgba(236, 230, 214, 0.62); font-size: 12.5px; }
    .chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 9px; border-radius: 999px; font: 600 10px/1.2 var(--mono, ui-monospace, monospace);
      letter-spacing: 0.06em; text-transform: uppercase; border: 1px solid rgba(236, 230, 214, 0.18); color: rgba(236, 230, 214, 0.7); white-space: nowrap; }
    .chip svg { width: 12px; height: 12px; }
    .chip.on { color: #1a1405; background: linear-gradient(180deg, #ffe49a, #d6a62a); border-color: transparent; }
    .chip.warn { color: #ffd6a0; border-color: rgba(255, 170, 80, 0.45); background: rgba(120, 70, 10, 0.18); }
    .chip.r18 { color: #ffc9b8; border-color: rgba(255, 140, 110, 0.4); background: rgba(140, 50, 30, 0.14); }
    .seg { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; padding: 4px; border-radius: 13px; border: 1px solid rgba(214, 166, 42, 0.2); background: rgba(5, 5, 7, 0.6); }
    .seg button { min-height: 40px; padding: 0 8px; border-radius: 10px; border: 0; background: transparent; color: rgba(236, 230, 214, 0.72); cursor: pointer; font-weight: 600; font-size: 12.5px;
      display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 0; }
    .seg button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .seg button.on { background: rgba(245, 200, 75, 0.14); color: #ffe49a; box-shadow: inset 0 0 0 1px rgba(245, 200, 75, 0.45); }
    .grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 12px; }
    .field { display: grid; gap: 6px; min-width: 0; align-content: start; }
    .lbl { font-size: 11.5px; font-weight: 600; color: rgba(236, 230, 214, 0.75); }
    select, input[type="text"] { width: 100%; min-height: 42px; padding: 9px 12px; border-radius: 11px; border: 1px solid rgba(214, 166, 42, 0.22);
      background: rgba(4, 4, 6, 0.75); color: #fff4d2; font-size: 13px; }
    select option { background: #0b0b0d; }
    .dev { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 4px; border-radius: 12px; border: 1px solid rgba(214, 166, 42, 0.2); background: rgba(5, 5, 7, 0.6); }
    .dev button { min-height: 34px; border-radius: 9px; border: 0; background: transparent; color: rgba(236, 230, 214, 0.72); cursor: pointer; font-weight: 600; font-size: 12px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
    .dev button.on { background: rgba(245, 200, 75, 0.14); color: #ffe49a; box-shadow: inset 0 0 0 1px rgba(245, 200, 75, 0.45); }
    .slider { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; align-items: center; }
    .slider .lbl { grid-column: 1; }
    .slider output { grid-column: 2; grid-row: 1; font: 600 12px/1 var(--mono, ui-monospace, monospace); color: #ffe49a; font-variant-numeric: tabular-nums; }
    .slider input { grid-column: 1 / -1; width: 100%; accent-color: #d6a62a; min-height: 28px; }
    .slider .ends { grid-column: 1 / -1; display: flex; justify-content: space-between; font-size: 10.5px; color: rgba(236, 230, 214, 0.42); margin-top: -6px; }
    .hint { font-size: 11px; color: rgba(236, 230, 214, 0.5); }
    .help { display: flex; gap: 10px; align-items: flex-start; padding: 12px 14px; border-radius: 12px; border: 1px solid rgba(255, 170, 80, 0.38); background: rgba(120, 70, 10, 0.14); color: #ffe2bd; }
    .help .t { flex: 1; min-width: 0; display: grid; gap: 8px; }
    .help.ok { border-color: rgba(214, 166, 42, 0.22); background: rgba(245, 200, 75, 0.05); color: rgba(236, 230, 214, 0.75); }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; }
    .btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 0 14px; border-radius: 12px; cursor: pointer;
      border: 1px solid rgba(214, 166, 42, 0.32); background: rgba(10, 10, 12, 0.7); color: #f3e6c0; font-weight: 600; font-size: 12.5px; }
    .btn:hover { border-color: rgba(245, 200, 75, 0.7); background: rgba(245, 200, 75, 0.08); }
    .btn.gold { color: #1a1405; border-color: transparent; background: linear-gradient(180deg, #ffe49a, #d6a62a); }
    .btn[disabled] { opacity: 0.45; pointer-events: none; }
    button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid #f5c84b; outline-offset: 2px; }
    .bar { height: 5px; border-radius: 5px; background: rgba(236, 230, 214, 0.1); overflow: hidden; }
    .bar i { display: block; height: 100%; background: linear-gradient(90deg, #a77d1c, #f5c84b); }
    .test { display: grid; gap: 10px; padding-top: 12px; border-top: 1px solid rgba(214, 166, 42, 0.14); }
    .row { display: flex; gap: 8px; align-items: stretch; flex-wrap: wrap; }
    .row input { flex: 1 1 240px; }
    .cmp { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .pane { padding: 12px 14px; border-radius: 12px; border: 1px solid rgba(214, 166, 42, 0.18); background: rgba(0, 0, 0, 0.4); display: grid; gap: 6px; min-width: 0; }
    .pane.new { border-color: rgba(245, 200, 75, 0.45); background: rgba(245, 200, 75, 0.06); }
    .pane p { margin: 0; color: #fff4d2; overflow-wrap: anywhere; }
    .timing { display: flex; gap: 8px; flex-wrap: wrap; }
    .sents { display: grid; gap: 6px; }
    .sent { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px; align-items: baseline; font-size: 12px; color: rgba(236, 230, 214, 0.75); }
    .sent b { font: 600 9.5px/1.4 var(--mono, ui-monospace, monospace); letter-spacing: 0.08em; text-transform: uppercase; padding: 1px 6px; border-radius: 6px; }
    .sent b.rw { color: #1a1405; background: #e2b23a; }
    .sent b.kp { color: #ffd6a0; border: 1px solid rgba(255, 170, 80, 0.4); }
    .sent span { overflow-wrap: anywhere; }
    .sent em { font-style: normal; font: 600 11px/1 var(--mono, ui-monospace, monospace); color: #ffe49a; font-variant-numeric: tabular-nums; }
    .err { padding: 10px 12px; border-radius: 12px; border: 1px solid rgba(255, 120, 100, 0.4); color: #ffd0c8; background: rgba(140, 40, 30, 0.14); }
    .gate { display: flex; gap: 8px; align-items: flex-start; font-size: 11.5px; color: rgba(236, 230, 214, 0.58); }
    .gate svg { width: 14px; height: 14px; margin-top: 2px; color: #e2b23a; }
    @media (max-width: 560px) {
      .wrap { padding: 14px; }
      .grid, .cmp { grid-template-columns: minmax(0, 1fr); }
      .seg button { font-size: 12px; gap: 4px; }
      .seg button svg { display: none; }
    }
  `;

  private get settings(): RewriterSettings {
    return { ...DEFAULTS, ...(this.status?.settings ?? {}), ...(this.persona?.rewriter ?? {}) } as RewriterSettings;
  }

  private async rpc<T>(method: string, params?: unknown): Promise<T> {
    if (!this.client) throw new Error("Not connected to the gateway.");
    return (await this.client.request(method, params)) as T;
  }

  protected updated(changed: Map<string, unknown>) {
    const key = `${this.agentId}:${this.persona?.id ?? ""}:${this.client ? 1 : 0}`;
    if ((changed.has("persona") || changed.has("client")) && key !== this.loadedFor && this.persona && this.client) {
      this.loadedFor = key;
      this.result = null;
      void this.loadStatus();
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    if (this.pollTimer) clearTimeout(this.pollTimer);
  }

  private async loadStatus() {
    try {
      this.status = await this.rpc<Status>("voice.persona.rewriter.status", { agentId: this.agentId, persona: this.persona });
      this.statusError = "";
      if (this.status.pull && !this.status.pull.done) this.schedulePoll();
    } catch (err) {
      this.statusError = errText(err);
    }
  }

  private schedulePoll() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => void this.loadStatus(), 1500);
  }

  private change(patch: Partial<RewriterSettings>) {
    const next = { ...this.settings, ...patch };
    if (next.mode === "local" && !next.model) next.model = this.status?.defaultModel;
    this.dispatchEvent(new CustomEvent("rewriter-change", { detail: { rewriter: next }, bubbles: true, composed: true }));
  }

  private async runTest() {
    this.busy = "test";
    this.error = "";
    try {
      this.result = await this.rpc<TestResult>("voice.persona.rewriter.test", {
        agentId: this.agentId,
        persona: this.persona,
        rewriter: this.settings,
        text: this.testText,
      });
    } catch (err) {
      this.error = errText(err);
    } finally {
      this.busy = "";
    }
  }

  private async startRuntime() {
    this.busy = "start";
    this.error = "";
    try {
      await this.rpc("localRuntimes.start", { runtimeId: this.settings.runtime || "ollama" });
      setTimeout(() => void this.loadStatus(), 2500);
    } catch (err) {
      this.error = errText(err);
    } finally {
      this.busy = "";
    }
  }

  private async pull(model: string) {
    this.busy = "pull";
    this.error = "";
    try {
      await this.rpc("voice.persona.rewriter.pull", { model });
      await this.loadStatus();
      this.schedulePoll();
    } catch (err) {
      this.error = errText(err);
    } finally {
      this.busy = "";
    }
  }

  private statusChip(): TemplateResult {
    const s = this.settings;
    const st = this.status;
    if (s.mode === "off") return html`<span class="chip" data-testid="rewriter-chip">Off</span>`;
    const installed = s.mode !== "local" || st?.models.some((m) => m.model === s.model);
    if (s.mode === "local" && st && (!st.ollamaUp || !installed))
      return html`<span class="chip warn" data-testid="rewriter-chip">${I.warn} ${!st.ollamaUp ? "Local model not running" : "Model not installed"}</span>`;
    const ms = this.result?.firstSentenceAddedMs ?? st?.last?.firstSentenceAddedMs;
    return html`<span class="chip on" data-testid="rewriter-chip">${I.bolt} On${ms != null ? html` · +${ms} ms` : nothing}</span>`;
  }

  private renderHelp(): TemplateResult | typeof nothing {
    const s = this.settings;
    const st = this.status;
    if (s.mode !== "local" || !st) return nothing;
    const pull = st.pull;
    if (pull && !pull.done) {
      const pct = pull.total ? Math.round(((pull.completed ?? 0) / pull.total) * 100) : 0;
      return html`<div class="help ok" role="status">${I.down}<div class="t"><span>Downloading ${pull.model}: ${pull.status}${pull.total ? ` · ${pct}%` : ""}</span>
        <div class="bar" aria-hidden="true"><i style="width:${pct}%"></i></div></div></div>`;
    }
    if (!st.ollamaUp)
      return html`<div class="help" role="alert" data-testid="rewriter-help">${I.warn}<div class="t">
        <span>The local model is not running, so replies are spoken in the brain's own words (no delay). Start Ollama to turn the rewriter on.</span>
        <div class="acts"><button class="btn gold" ?disabled=${this.busy === "start"} @click=${() => void this.startRuntime()}>${I.power} ${this.busy === "start" ? "Starting…" : "Start local models"}</button>
        <button class="btn" @click=${() => void this.loadStatus()}>Check again</button></div></div></div>`;
    const model = s.model || st.defaultModel;
    if (!st.models.some((m) => m.model === model))
      return html`<div class="help" role="alert" data-testid="rewriter-help">${I.down}<div class="t">
        <span>${model} is not installed yet. It is a small, fast model (about 1 GB) that fits beside Chatterbox on the GPU.</span>
        ${pull?.error ? html`<span>Last download failed: ${pull.error}</span>` : nothing}
        <div class="acts"><button class="btn gold" ?disabled=${this.busy === "pull"} @click=${() => void this.pull(model)}>${I.down} Download ${model.split("/").pop()}</button></div></div></div>`;
    return nothing;
  }

  private renderModelPicker(): TemplateResult {
    const s = this.settings;
    const st = this.status;
    const models = st?.models ?? [];
    const current = s.model || st?.defaultModel || "";
    const known = models.some((m) => m.model === current);
    const row = models.find((m) => m.model === current);
    const big = (row?.sizeMb ?? 0) > 6000;
    return html`<div class="grid">
      <div class="field"><label class="lbl" for="rw-model">Local model</label>
        <select id="rw-model" data-testid="rewriter-model" @change=${(e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          const m = models.find((x) => `${x.runtime}|${x.model}` === v);
          if (m) this.change({ runtime: m.runtime, model: m.model });
        }}>
          ${known ? nothing : html`<option selected value="">${current} (not installed)</option>`}
          ${models.map(
            (m) => html`<option value=${`${m.runtime}|${m.model}`} ?selected=${m.model === current}>${m.model}${m.params ? ` · ${m.params}` : ""}${m.sizeMb ? ` · ${gb(m.sizeMb)}` : ""}${m.recommended ? " · recommended" : ""}${m.loaded ? " · loaded" : ""}</option>`,
          )}
        </select>
        <span class="hint">${big ? "Large model: slower per sentence and shared with your other agents. A small model is faster." : `Default: ${st?.defaultModel ?? "a small instruct model"}. Installed Ollama and llama.cpp models are listed.`}</span></div>
      <div class="field"><span class="lbl">Runs on</span>
        <div class="dev" role="radiogroup" aria-label="Where the rewriter runs">
          <button role="radio" aria-checked=${s.device !== "cpu" ? "true" : "false"} class=${s.device !== "cpu" ? "on" : ""} data-testid="rewriter-gpu" @click=${() => this.change({ device: "gpu" })}>${I.gpu} GPU</button>
          <button role="radio" aria-checked=${s.device === "cpu" ? "true" : "false"} class=${s.device === "cpu" ? "on" : ""} data-testid="rewriter-cpu" @click=${() => this.change({ device: "cpu" })}>${I.chip} CPU</button>
        </div>
        <span class="hint">${s.device === "cpu" ? "No GPU memory used; a little slower per sentence." : st?.chatterboxOnGpu ? "Shares the GPU with Chatterbox. Pick CPU if voices stutter." : "Fastest."}</span></div>
    </div>`;
  }

  private renderTest(): TemplateResult {
    const r = this.result;
    return html`<div class="test" data-testid="rewriter-test">
      <span class="k">Test the rewriter</span>
      <div class="row">
        <input type="text" maxlength="600" aria-label="Sentence to rewrite" data-testid="rewriter-test-input" .value=${this.testText}
          @input=${(e: Event) => (this.testText = (e.target as HTMLInputElement).value)} />
        <button class="btn gold" data-testid="rewriter-test-run" ?disabled=${this.busy === "test" || !this.testText.trim()} @click=${() => void this.runTest()}>${I.play} ${this.busy === "test" ? "Rewriting…" : "Test"}</button>
      </div>
      ${this.error ? html`<div class="err" role="alert">${this.error}</div>` : nothing}
      ${r
        ? html`<div class="cmp" data-testid="rewriter-result">
              <div class="pane"><span class="k">Brain's words</span><p>${r.original}</p></div>
              <div class="pane new"><span class="k">Spoken as ${this.persona?.name}</span><p data-testid="rewriter-rewritten">${r.rewritten}</p></div>
            </div>
            <div class="timing">
              <span class="chip on">${I.bolt} First sentence +${r.firstSentenceAddedMs ?? 0} ms</span>
              <span class="chip">Total ${r.totalMs} ms</span>
              <span class="chip">${r.model}${r.device === "cpu" ? " · CPU" : ""}</span>
              <span class="chip">Budget ${r.budgetMs} ms</span>
            </div>
            <div class="sents">${r.sentences.map(
              (s) => html`<div class="sent"><b class=${s.path === "rewritten" ? "rw" : "kp"}>${s.path === "rewritten" ? "Rewritten" : "Kept"}</b>
                <span>${s.path === "rewritten" ? s.text : `${s.original}${s.reason ? ` (${s.reason})` : ""}`}</span><em>${s.ms} ms</em></div>`,
            )}</div>`
        : html`<span class="hint">Shows the brain's words next to what this persona would say, with the time each sentence took. Numbers, names, links and "not" always stay; anything that changes the meaning is spoken as the brain said it.</span>`}
    </div>`;
  }

  render() {
    if (!this.persona) return nothing;
    const s = this.settings;
    const modes: Array<{ id: RewriterSettings["mode"]; label: string; icon: TemplateResult }> = [
      { id: "off", label: "Off", icon: I.power },
      { id: "local", label: "Local model", icon: I.chip },
      { id: "brain", label: "Same brain", icon: I.wand },
    ];
    return html`<section class="wrap" data-testid="persona-rewriter" aria-label="Local style rewriter">
      <div class="head">
        <div class="orb">${I.wand}</div>
        <div class="ht">
          <div class="ttl">Local style rewriter ${this.statusChip()} <span class="chip r18">18+ / private</span></div>
          <span class="sub">The cloud brain does the thinking and tools. A local model rewrites each sentence into ${this.persona.name}'s slang, humor and wording before it is spoken, one sentence at a time.</span>
        </div>
      </div>
      ${this.statusError ? html`<div class="err" role="alert">${this.statusError}</div>` : nothing}
      <div class="seg" role="radiogroup" aria-label="Style rewriter">
        ${modes.map(
          (m) => html`<button role="radio" aria-checked=${s.mode === m.id ? "true" : "false"} class=${s.mode === m.id ? "on" : ""} data-testid=${`rewriter-mode-${m.id}`}
            @click=${() => this.change({ mode: m.id })}>${m.icon}<span>${m.label}</span></button>`,
        )}
      </div>
      ${s.mode === "off"
        ? html`<span class="hint">Off: ${this.persona.name} speaks the brain's own words (the persona prompt still shapes them).</span>`
        : html`
            ${s.mode === "local" ? this.renderModelPicker() : html`<span class="hint">Uses your fast voice brain for the rewrite: no local model needed, but each sentence costs a cloud round trip.</span>`}
            ${this.renderHelp()}
            <div class="grid">
              <div class="slider"><label class="lbl" for="rw-strength">Rewrite strength</label><output>${strengthLabel(s.strength)}</output>
                <input id="rw-strength" type="range" min="0" max="100" step="5" data-testid="rewriter-strength" .value=${String(s.strength)}
                  @input=${(e: Event) => this.change({ strength: Number((e.target as HTMLInputElement).value) })} />
                <div class="ends"><span>Light touch</span><span>Full character</span></div></div>
              <div class="slider"><label class="lbl" for="rw-budget">Max added wait</label><output>${s.budgetMs} ms</output>
                <input id="rw-budget" type="range" min="100" max="1500" step="50" data-testid="rewriter-budget" .value=${String(s.budgetMs)}
                  @input=${(e: Event) => this.change({ budgetMs: Number((e.target as HTMLInputElement).value) })} />
                <div class="ends"><span>Snappier</span><span>More rewrites</span></div></div>
            </div>
            <span class="hint">If the local model is slower than this, errors, or changes the meaning, that sentence is spoken as the brain said it. The rewrite uses this persona's style rules, Vocabulary and Never-say lists.</span>`}
      <div class="gate">${I.lock}<span>Only on your own private one-to-one voice calls. Never on Discord, groups, other callers, scheduled jobs, lead DMs, Content Studio or video voice-overs.</span></div>
      ${s.mode === "off" ? nothing : this.renderTest()}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "voice-persona-rewriter": VoicePersonaRewriter;
  }
}
