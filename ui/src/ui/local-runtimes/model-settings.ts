/**
 * <ib-local-model-settings> — per engine+model load and inference settings.
 * Renders from the gateway's capability list: what the engine can't honour is
 * shown disabled with the reason, never as a control that does nothing.
 * One instance lives on document.body, so it outlives the model picker.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { icons } from "../icons";
import {
  formatMb,
  formatMs,
  formatTps,
  localRequest,
  refreshLocalRuntimes,
  saveLocalModelSettings,
  type LocalModelRow,
  type LocalSettings,
  type ParamCapability,
} from "./store";
import { fitReading, matchCatalog, weightsMbOf, type FitReading, type HubModelLite } from "./fit";

export type ModelPreset = {
  id: string;
  label: string;
  impact: string;
  speed: "fastest" | "fast" | "balanced" | "slower";
  builtin: boolean;
  settings: LocalSettings;
};

type HubLite = { hardware: { primary: { name: string; vramMb: number } | null }; models: HubModelLite[] };

let hubCache: { at: number; data: Promise<HubLite | null> } | null = null;
/** The hub view (card + catalog) for the fit meter; cached a minute. */
export function hubLite(): Promise<HubLite | null> {
  if (!hubCache || Date.now() - hubCache.at > 60_000) {
    hubCache = { at: Date.now(), data: localRequest<HubLite>("localModels.hub").catch(() => null) };
  }
  return hubCache.data;
}

const THINK_LEVELS = ["default", "off", "low", "medium", "high"] as const;
const SPEED_LABEL: Record<ModelPreset["speed"], string> = {
  fastest: "Fastest",
  fast: "Fast",
  balanced: "Balanced",
  slower: "Slower",
};

const APPLIES: Record<ParamCapability["applies"], string> = {
  none: "",
  reload: "Reloads the model",
  restart: "Restarts the engine",
};

export function openLocalModelSettings(row: LocalModelRow): void {
  let el = document.querySelector("ib-local-model-settings");
  if (!el) {
    el = document.createElement("ib-local-model-settings");
    document.body.appendChild(el);
  }
  (el as LocalModelSettingsPanel).show(row);
}

@customElement("ib-local-model-settings")
export class LocalModelSettingsPanel extends LitElement {
  @state() private row: LocalModelRow | null = null;
  @state() private draft: Required<LocalSettings> = { load: {}, inference: {} };
  @state() private busy = false;
  @state() private message: { text: string; error: boolean } | null = null;
  @state() private copied = false;
  @state() private advanced = false;
  @state() private presets: ModelPreset[] = [];
  @state() private activePreset: string | null = null;
  @state() private hub: HubLite | null = null;
  @state() private restarting: string | null = null;

  show(row: LocalModelRow): void {
    this.row = row;
    this.message = null;
    this.draft = { load: { ...row.settings.load }, inference: { ...row.settings.inference } };
    void this.loadMeta();
  }

  private async loadMeta() {
    try {
      const [p, hub] = await Promise.all([
        localRequest<{ presets: ModelPreset[] }>("localModels.presets.list"),
        hubLite(),
      ]);
      this.presets = p?.presets ?? [];
      this.hub = hub;
    } catch {
      // older gateway: presets and the meter stay hidden
    }
  }

  private supported(key: string): boolean {
    return Boolean(this.row?.params.find((p) => p.key === key)?.supported);
  }

  private value(key: string): unknown {
    return this.draft.load[key] ?? this.draft.inference[key] ?? this.row?.defaults[key];
  }

  private setKey(key: string, value: unknown) {
    const p = this.row?.params.find((x) => x.key === key);
    if (p && p.supported) this.set(p, value);
  }

  /** Preset values the engine can't honour are dropped, the rest replace the draft's. */
  private applyPreset(p: ModelPreset) {
    const row = this.row;
    if (!row) return;
    const load = { ...this.draft.load };
    const inference = { ...this.draft.inference };
    for (const [k, v] of Object.entries(p.settings.load ?? {})) if (this.supported(k)) load[k] = v;
    for (const [k, v] of Object.entries(p.settings.inference ?? {})) if (this.supported(k)) inference[k] = v;
    const max = row.maxContext;
    if (max && typeof load.contextLength === "number" && load.contextLength > max) load.contextLength = max;
    this.draft = { load, inference };
    this.activePreset = p.id;
  }

  private catalogMatch() {
    const row = this.row;
    if (!row || !this.hub) return null;
    return matchCatalog(this.hub.models, row.model);
  }

  private fitFor(ctx: number, kv: string | undefined): FitReading | null {
    const vram = this.hub?.hardware.primary?.vramMb;
    const m = this.catalogMatch();
    if (!vram) return null;
    const moe = Number(this.value("cpuMoeLayers") ?? 0);
    if (m) return fitReading(weightsMbOf(m.model, m.quantId), m.model, ctx, kv, vram, moe);
    const est = this.row?.memoryEstimateMb;
    return est ? { needMb: est, vramMb: vram, weightsMb: est, kvMb: 0, state: est > vram ? "over" : est > vram * 0.92 ? "tight" : "ok", spill: false } : null;
  }

  private async savePreset() {
    const label = prompt("Name this preset");
    if (!label?.trim()) return;
    try {
      await localRequest("localModels.presets.save", { label, settings: this.draft, impact: "Your preset" });
      await this.loadMeta();
      this.message = { text: `Saved preset "${label.trim()}"`, error: false };
    } catch (err) {
      this.message = { text: err instanceof Error ? err.message : String(err), error: true };
    }
  }

  private async renamePreset(p: ModelPreset) {
    const label = prompt("Rename preset", p.label);
    if (!label?.trim() || label === p.label) return;
    await localRequest("localModels.presets.rename", { id: p.id, label }).catch(() => undefined);
    await this.loadMeta();
  }

  private async deletePreset(p: ModelPreset) {
    if (!confirm(`Delete preset "${p.label}"?`)) return;
    await localRequest("localModels.presets.delete", { id: p.id }).catch(() => undefined);
    if (this.activePreset === p.id) this.activePreset = null;
    await this.loadMeta();
  }

  private async exportPresets() {
    const r = await localRequest<{ json: string }>("localModels.presets.export");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([r.json], { type: "application/json" }));
    a.download = "infinibot-model-presets.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  private importPresets() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json,.json";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      try {
        const r = await localRequest<{ presets: ModelPreset[] }>("localModels.presets.import", { json: await f.text() });
        await this.loadMeta();
        this.message = { text: `Imported ${r.presets.length} preset${r.presets.length === 1 ? "" : "s"}`, error: false };
      } catch (err) {
        this.message = { text: `Import failed: ${err instanceof Error ? err.message : String(err)}`, error: true };
      }
    };
    input.click();
  }

  /** After Apply restarted the engine: follow it until it serves again. */
  private async followRestart(runtimeId: string) {
    this.restarting = "Restarting the engine with the new settings";
    const until = Date.now() + 15 * 60_000;
    let seenDown = false;
    while (this.restarting && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2000));
      const st = await refreshLocalRuntimes().catch(() => null);
      const rt = st?.status?.runtimes.find((r) => r.id === runtimeId);
      const swap = st?.status?.swap;
      if (swap && swap.runtimeId === runtimeId) this.restarting = swap.message || `Engine ${swap.phase}`;
      if (rt && rt.state !== "ready") seenDown = true;
      if (rt?.state === "failed") {
        this.restarting = null;
        this.message = { text: `Engine failed to start: ${rt.error ?? "see the log"}`, error: true };
        return;
      }
      if (rt?.state === "ready" && rt.healthy && seenDown) {
        this.restarting = null;
        this.message = { text: "Applied. The engine is running with the new settings.", error: false };
        return;
      }
    }
    this.restarting = null;
  }

  private close = () => {
    this.row = null;
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.row) this.close();
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("keydown", this.onKey);
  }

  private set(p: ParamCapability, value: unknown) {
    const group = { ...this.draft[p.group] };
    if (value === "" || value === undefined) delete group[p.key];
    else group[p.key] = value;
    this.draft = { ...this.draft, [p.group]: group };
  }

  private async save(reset: boolean) {
    const row = this.row;
    if (!row) return;
    this.busy = true;
    this.message = null;
    try {
      const next = await saveLocalModelSettings(row, reset ? null : this.draft);
      if (next) this.show(next);
      this.message = { text: reset ? "Back to defaults" : "Saved. New runs use these.", error: false };
      if (next?.restarting) void this.followRestart(row.runtimeId);
    } catch (err) {
      this.message = { text: err instanceof Error ? err.message : String(err), error: true };
    } finally {
      this.busy = false;
    }
  }

  private renderInput(p: ParamCapability, value: unknown, placeholder: string) {
    const id = `f-${p.key}`;
    if (!p.supported) {
      return html`<input id=${id} disabled placeholder="Not available" />`;
    }
    if (p.kind === "choice") {
      return html`<select
        id=${id}
        .value=${String(value ?? p.choices?.[0] ?? "")}
        @change=${(e: Event) => this.set(p, (e.target as HTMLSelectElement).value)}
      >
        ${p.choices?.map((c) => html`<option value=${c} ?selected=${String(value ?? "") === c}>${c}</option>`)}
      </select>`;
    }
    if (p.kind === "longtext" || p.kind === "list") {
      return html`<textarea
        id=${id}
        rows="3"
        placeholder=${p.kind === "list" ? "One per line" : "Empty uses InfiniBot's prompt only"}
        .value=${Array.isArray(value) ? value.join("\n") : String(value ?? "")}
        @input=${(e: Event) => {
          const v = (e.target as HTMLTextAreaElement).value;
          this.set(p, p.kind === "list" ? v.split("\n") : v);
        }}
      ></textarea>`;
    }
    const numeric = p.kind === "int" || p.kind === "float";
    return html`<input
      id=${id}
      inputmode=${numeric ? "decimal" : "text"}
      type=${numeric ? "number" : "text"}
      min=${p.min ?? ""}
      max=${p.max ?? ""}
      step=${p.step ?? "any"}
      placeholder=${placeholder}
      .value=${value === undefined ? "" : String(value)}
      @input=${(e: Event) => {
        const v = (e.target as HTMLInputElement).value;
        this.set(p, numeric && v !== "" ? Number(v) : v);
      }}
    />`;
  }

  private renderField(row: LocalModelRow, p: ParamCapability) {
    const value = this.draft[p.group][p.key];
    const def = row.defaults[p.key];
    const placeholder = def !== undefined && def !== null ? `Default ${String(def)}` : "Default";
    const changed = value !== undefined;
    const applies = APPLIES[p.applies];
    return html`<div class="field ${p.supported ? "" : "field--off"} ${p.kind === "longtext" || p.kind === "list" ? "field--wide" : ""}" data-param=${p.key}>
      <label for="f-${p.key}" title=${p.supported ? p.hint : (p.unsupportedReason ?? "")}>
        ${p.label}
        ${changed && applies ? html`<span class="tag">${applies}</span>` : nothing}
        ${p.key === "contextLength" && row.maxContext
          ? html`<span class="max">max ${row.maxContext.toLocaleString()}</span>`
          : nothing}
      </label>
      ${this.renderInput(p, value, placeholder)}
      <div class="hint">${p.supported ? p.hint : (p.unsupportedReason ?? "Not supported here.")}</div>
    </div>`;
  }

  private async copyKvCommand(cmd: string) {
    try {
      await navigator.clipboard.writeText(cmd);
      this.copied = true;
      setTimeout(() => (this.copied = false), 1800);
    } catch {
      this.message = { text: "Copy failed. Select the command and copy it.", error: true };
    }
  }

  private renderKvHint(row: LocalModelRow) {
    const kv = row.kvCache;
    if (!kv || row.engine !== "ollama" || kv.quantized) return nothing;
    const gain = kv.contextWhenQuantized
      ? `${kv.contextWhenQuantized.toLocaleString()} tokens`
      : "about twice the context";
    return html`<div class="kv" data-testid="kv-hint">
      <span class="kv-ic" aria-hidden="true">${icons.zap}</span>
      <div class="kv-body">
        <strong>Enable KV-cache compression for 2× context</strong>
        <p>
          The Ollama server stores its context cache at full precision (${kv.type}). With q8_0
          compression this GPU holds ${gain} at the same speed. Run once in a terminal (needs sudo;
          restarts Ollama):
        </p>
        <div class="kv-cmd">
          <code>${kv.enableCommand}</code>
          <button class="kv-copy" aria-label="Copy command" title="Copy command" @click=${() => void this.copyKvCommand(kv.enableCommand)}>
            ${this.copied ? icons.check : icons.copy}
          </button>
        </div>
        <p class="kv-note">InfiniBot detects it automatically and moves this model to the larger context.</p>
      </div>
    </div>`;
  }

  private renderPresets() {
    if (!this.presets.length) return nothing;
    const vram = this.hub?.hardware.primary?.vramMb;
    return html`<div class="presets">
      <div class="presets-head">
        <h3>Presets</h3>
        <div class="presets-tools">
          <button class="mini" title="Save the current settings as a preset" @click=${() => void this.savePreset()}>${icons.save}<span>Save</span></button>
          <button class="mini" title="Export your presets as JSON" @click=${() => void this.exportPresets()}>${icons.download}<span>Export</span></button>
          <button class="mini" title="Import presets from a JSON file" @click=${() => this.importPresets()}>${icons.upload}<span>Import</span></button>
        </div>
      </div>
      <div class="chips">
        ${this.presets.map((p) => {
          const ctx = Number(p.settings.load?.contextLength ?? this.value("contextLength") ?? 0);
          const fit = ctx && vram ? this.fitFor(ctx, String(p.settings.load?.kvCacheType ?? this.value("kvCacheType") ?? "")) : null;
          return html`<div class="chip ${this.activePreset === p.id ? "chip--on" : ""} ${fit?.state === "over" ? "chip--over" : ""}">
            <button class="chip-main" data-preset=${p.id} @click=${() => this.applyPreset(p)} title=${p.impact}>
              <strong>${p.label}</strong>
              <span class="chip-impact">${p.impact}</span>
              <span class="chip-meta">
                <span class="speed speed--${p.speed}">${SPEED_LABEL[p.speed]}</span>
                ${fit ? html`<span class="vram">${(fit.needMb / 1024).toFixed(1)} GB${fit.state === "over" ? (fit.spill ? " · spills to RAM" : " · too big") : ""}</span>` : nothing}
              </span>
            </button>
            ${p.builtin
              ? nothing
              : html`<span class="chip-edit">
                  <button aria-label="Rename ${p.label}" title="Rename" @click=${() => void this.renamePreset(p)}>${icons.edit}</button>
                  <button aria-label="Delete ${p.label}" title="Delete" @click=${() => void this.deletePreset(p)}>${icons.trash}</button>
                </span>`}
          </div>`;
        })}
      </div>
    </div>`;
  }

  private ctxNow(row: LocalModelRow): number {
    return Number(this.value("contextLength") ?? row.effectiveContext ?? row.maxContext ?? 8192);
  }

  private renderMeter(row: LocalModelRow) {
    const ctx = this.ctxNow(row);
    const fit = ctx ? this.fitFor(ctx, this.value("kvCacheType") as string | undefined) : null;
    if (!fit) return nothing;
    const pct = Math.min(100, (fit.needMb / fit.vramMb) * 100);
    const gpu = this.hub?.hardware.primary?.name ?? "GPU";
    return html`<div class="meter meter--${fit.state}" data-testid="vram-meter">
      <div class="meter-top">
        <span>Fits on ${gpu}</span>
        <strong>${(fit.needMb / 1024).toFixed(1)} / ${(fit.vramMb / 1024).toFixed(0)} GB</strong>
      </div>
      <div class="bar" aria-hidden="true">
        <i class="w" style="width:${Math.min(100, ((fit.weightsMb) / fit.vramMb) * 100)}%"></i>
        <i class="k" style="width:${Math.max(0, pct - Math.min(100, (fit.weightsMb / fit.vramMb) * 100))}%"></i>
      </div>
      <div class="meter-note">
        ${fit.state === "over"
          ? fit.spill
            ? "Bigger than the card: the experts spill into system RAM (slower). Lower Context or use a smaller memory format."
            : "Will not fit: loading would run out of graphics memory. Lower Context or the memory format."
          : fit.state === "tight"
            ? "Tight: other apps using the GPU can push this over."
            : "Fits with room to spare."}
        <span class="est">Estimate: weights + conversation memory + working space.</span>
      </div>
    </div>`;
  }

  private renderSimple(row: LocalModelRow) {
    const thinkOk = this.supported("thinkingLevel");
    const level = String(this.value("thinkingLevel") ?? "default");
    const ctxOk = this.supported("contextLength");
    const ctx = this.ctxNow(row);
    const max = row.maxContext ?? 262144;
    const steps = [2048, 4096, 8192, 16384, 32768, 65536, 98304, 131072, 196608, 262144].filter((v) => v <= max);
    const idx = Math.max(0, steps.findIndex((v) => v >= ctx));
    const tempOk = this.supported("temperature");
    const temp = Number(this.value("temperature") ?? 0.7);
    const reason = (k: string) => row.params.find((p) => p.key === k)?.unsupportedReason ?? "";
    return html`<div class="simple">
      <div class="knob ${thinkOk ? "" : "knob--off"}" title=${thinkOk ? "How hard the model thinks before it answers." : reason("thinkingLevel")}>
        <div class="knob-head"><span>Thinking</span><em>${thinkOk ? (level === "default" ? "Follows the chat" : level) : "Not available"}</em></div>
        <div class="seg" role="radiogroup" aria-label="Thinking">
          ${THINK_LEVELS.map(
            (l) => html`<button role="radio" aria-checked=${level === l} class=${level === l ? "on" : ""} ?disabled=${!thinkOk} @click=${() => this.setKey("thinkingLevel", l)}>${l === "default" ? "Auto" : l[0].toUpperCase() + l.slice(1)}</button>`,
          )}
        </div>
        ${thinkOk && this.supported("thinkingBudget") && level !== "off"
          ? html`<label class="sub">Budget <output>${this.value("thinkingBudget") ? `${Number(this.value("thinkingBudget")).toLocaleString()} tokens` : "No limit"}</output></label>
              <input type="range" min="0" max="32768" step="512" aria-label="Thinking budget" .value=${String(this.value("thinkingBudget") ?? 0)}
                @input=${(e: Event) => { const v = Number((e.target as HTMLInputElement).value); this.setKey("thinkingBudget", v || undefined); }} />`
          : nothing}
      </div>
      <div class="knob ${ctxOk ? "" : "knob--off"}" title=${ctxOk ? "How much text it remembers at once." : reason("contextLength")}>
        <div class="knob-head"><span>Context</span><em>${ctxOk ? `${(steps[idx] ?? ctx).toLocaleString()} tokens` : "Set by the engine"}</em></div>
        <input type="range" min="0" max=${steps.length - 1} step="1" aria-label="Context length" .value=${String(idx)} ?disabled=${!ctxOk}
          @input=${(e: Event) => this.setKey("contextLength", steps[Number((e.target as HTMLInputElement).value)])} />
        ${this.renderMeter(row)}
      </div>
      <div class="knob ${tempOk ? "" : "knob--off"}" title="Higher is more varied and creative; lower is more focused.">
        <div class="knob-head"><span>Creativity</span><em>${temp.toFixed(2)}</em></div>
        <input type="range" min="0" max="1.5" step="0.05" aria-label="Creativity (temperature)" .value=${String(temp)} ?disabled=${!tempOk}
          @input=${(e: Event) => this.setKey("temperature", Number((e.target as HTMLInputElement).value))} />
        <div class="ends"><span>Focused</span><span>Creative</span></div>
      </div>
    </div>`;
  }

  render() {
    const row = this.row;
    if (!row) return nothing;
    const group = (g: ParamCapability["group"]) => row.params.filter((p) => p.group === g);
    const ctx = this.draft.load.contextLength as number | undefined;
    // The run needs 16,000 tokens of budget; Ollama's budget is half its context.
    const lowAt = row.engine === "ollama" ? 32_000 : 16_000;
    const low = typeof ctx === "number" && ctx < lowAt;
    const sp = row.speed;
    return html`<div class="scrim" @click=${this.close}></div>
      <section class="panel" role="dialog" aria-modal="true" aria-label="Settings for ${row.model}">
        <header>
          <div class="title">
            <h2>${row.model.replace(/:latest$/, "")}</h2>
            <p>
              ${row.runtimeLabel}${row.family ? ` · ${row.family}` : ""}${row.quantization ? ` · ${row.quantization}` : ""}
              · ${row.loaded ? "Loaded" : "Not loaded"}
            </p>
          </div>
          <button class="x" aria-label="Close" @click=${this.close}>${icons.x}</button>
        </header>
        <div class="stats">
          <div>
            <span>Memory estimate</span>
            <strong>${row.memoryEstimateMb
              ? `≈ ${formatMb(row.memoryEstimateMb)}`
              : (() => {
                  const f = this.fitFor(this.ctxNow(row), this.value("kvCacheType") as string | undefined);
                  return f ? `≈ ${formatMb(f.needMb)}` : "Unknown";
                })()}</strong>
            ${row.memoryNote ? html`<em>${row.memoryNote}</em>` : nothing}
          </div>
          <div>
            <span>Context in use</span>
            <strong data-testid="ctx-in-use">${row.effectiveContext ?? row.maxContext ? `${(row.effectiveContext ?? row.maxContext)!.toLocaleString()} tokens` : "Unknown"}</strong>
            ${row.kvCache && row.engine === "ollama"
              ? html`<em class="kvstate">${row.kvCache.quantized ? icons.shieldCheck : nothing}KV cache ${row.kvCache.type}${row.kvCache.quantized ? " (compressed)" : ""}</em>`
              : nothing}
          </div>
          <div>
            <span>Last speed</span>
            <strong>${sp ? formatTps(sp.tokensPerSec) : "No runs yet"}</strong>
            ${sp ? html`<em>${sp.source === "engine" ? "engine" : "measured"} · first token ${formatMs(sp.ttftMs)}</em>` : nothing}
          </div>
        </div>
        <div class="scroll">
          ${this.renderPresets()}
          <div class="mode" role="tablist" aria-label="Settings view">
            <button role="tab" aria-selected=${!this.advanced} class=${this.advanced ? "" : "on"} @click=${() => (this.advanced = false)}>Simple</button>
            <button role="tab" aria-selected=${this.advanced} class=${this.advanced ? "on" : ""} @click=${() => (this.advanced = true)}>Advanced</button>
          </div>
          ${low
            ? html`<p class="warn">Agent runs need at least ${lowAt.toLocaleString()} here. A smaller value stops InfiniBot running this model.</p>`
            : nothing}
          ${this.advanced
            ? html`${this.renderKvHint(row)}
                ${this.renderMeter(row)}
                <h3>Load</h3>
                <div class="grid">${group("load").map((p) => this.renderField(row, p))}</div>
                <h3>Inference</h3>
                <div class="grid">${group("inference").map((p) => this.renderField(row, p))}</div>`
            : this.renderSimple(row)}
        </div>
        <footer>
          ${this.message
            ? html`<span class="msg ${this.message.error ? "msg--err" : ""}" role="status">${this.message.text}</span>`
            : html`<span class="msg"></span>`}
          ${this.restarting
            ? html`<span class="restart" role="status"><span class="spin" aria-hidden="true">${icons.loader}</span>${this.restarting}</span>`
            : nothing}
          <button class="btn" ?disabled=${this.busy} @click=${() => void this.save(true)}>Reset to defaults</button>
          <button class="btn btn--gold" ?disabled=${this.busy || Boolean(this.restarting)} @click=${() => void this.save(false)}>
            ${row.params.some((p) => p.applies === "restart" && p.supported) ? "Apply" : "Save"}
          </button>
        </footer>
      </section>`;
  }

  static styles = css`
    :host { position: fixed; inset: 0; z-index: 100000; display: block; pointer-events: none; color: var(--text, #ece7da); font: 13px/1.4 var(--font-sans, system-ui, sans-serif); }
    .scrim { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.5); pointer-events: auto; }
    .panel {
      position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
      width: min(820px, calc(100vw - 32px)); max-height: min(94vh, 980px);
      display: flex; flex-direction: column; pointer-events: auto;
      background: linear-gradient(160deg, rgba(34, 34, 42, 0.82), rgba(14, 14, 18, 0.9));
      -webkit-backdrop-filter: blur(22px) saturate(1.4); backdrop-filter: blur(22px) saturate(1.4);
      border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 18px;
      box-shadow: 0 30px 90px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.06); overflow: hidden;
    }
    .presets-head { display: flex; align-items: center; gap: 8px; }
    .presets-head h3 { flex: 1; }
    .presets-tools { display: flex; gap: 6px; }
    .mini { display: inline-flex; align-items: center; gap: 5px; min-height: 30px; padding: 0 9px; font: inherit; font-size: 11.5px; color: var(--muted, #a09a8c); background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 8px; cursor: pointer; }
    .mini:hover { color: #e8c874; border-color: rgba(216, 180, 90, 0.45); }
    .mini svg, .chip-edit svg, .restart svg { width: 13px; height: 13px; }
    .chips { display: grid; grid-template-columns: repeat(auto-fill, minmax(178px, 1fr)); gap: 8px; }
    .chip { position: relative; border-radius: 12px; border: 1px solid rgba(255, 255, 255, 0.09); background: linear-gradient(150deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.015)); transition: border-color 0.15s, transform 0.15s; }
    .chip:hover { border-color: rgba(216, 180, 90, 0.4); transform: translateY(-1px); }
    .chip--on { border-color: #d8b45a; box-shadow: 0 0 0 1px rgba(216, 180, 90, 0.35), 0 8px 24px rgba(216, 180, 90, 0.12); background: linear-gradient(150deg, rgba(216, 180, 90, 0.16), rgba(216, 180, 90, 0.03)); }
    .chip--over .vram { color: #e0894a; }
    .chip-main { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; width: 100%; padding: 10px 11px; font: inherit; color: inherit; text-align: left; background: none; border: 0; cursor: pointer; }
    .chip-main strong { font-size: 13px; }
    .chip-impact { font-size: 11px; color: var(--muted, #a09a8c); line-height: 1.3; }
    .chip-meta { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 3px; font-size: 10.5px; font-variant-numeric: tabular-nums; }
    .speed { padding: 1px 7px; border-radius: 99px; border: 1px solid currentColor; }
    .speed--fastest { color: #7fd6a4; } .speed--fast { color: #9fc8ff; } .speed--balanced { color: #d8b45a; } .speed--slower { color: #e0a080; }
    .vram { color: var(--muted, #a09a8c); padding: 1px 0; }
    .chip-edit { position: absolute; top: 6px; right: 6px; display: flex; gap: 2px; }
    .chip-edit button { display: grid; place-items: center; width: 24px; height: 24px; border: 0; border-radius: 6px; background: rgba(0, 0, 0, 0.3); color: var(--muted, #a09a8c); cursor: pointer; }
    .chip-edit button:hover { color: #e8c874; }
    .mode { display: inline-flex; margin: 14px 0 4px; padding: 3px; border-radius: 10px; background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.08); }
    .mode button, .seg button { min-height: 30px; padding: 0 14px; font: inherit; font-size: 12px; font-weight: 600; color: var(--muted, #a09a8c); background: none; border: 0; border-radius: 7px; cursor: pointer; }
    .mode button.on, .seg button.on { color: #1a1408; background: linear-gradient(180deg, #e8c874, #c9a24a); }
    .seg button[disabled] { cursor: not-allowed; opacity: 0.5; }
    .simple { display: grid; gap: 12px; margin-top: 10px; }
    .knob { padding: 12px 13px; border-radius: 12px; border: 1px solid rgba(255, 255, 255, 0.08); background: rgba(255, 255, 255, 0.03); }
    .knob--off { opacity: 0.55; }
    .knob-head { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 8px; }
    .knob-head span { font-weight: 650; font-size: 13px; }
    .knob-head em { font-style: normal; font-size: 12px; color: #e8c874; font-variant-numeric: tabular-nums; text-transform: capitalize; }
    .seg { display: grid; grid-template-columns: repeat(5, 1fr); gap: 3px; padding: 3px; border-radius: 10px; background: rgba(0, 0, 0, 0.25); }
    .sub { margin-top: 10px; font-size: 12px; font-weight: 500; color: var(--muted, #a09a8c); justify-content: space-between; }
    .sub output { color: #ece7da; font-variant-numeric: tabular-nums; }
    input[type="range"] { -webkit-appearance: none; appearance: none; min-height: 28px; padding: 0; background: none; border: 0; accent-color: #d8b45a; }
    input[type="range"]::-webkit-slider-runnable-track { height: 6px; border-radius: 99px; background: linear-gradient(90deg, rgba(216, 180, 90, 0.55), rgba(255, 255, 255, 0.12)); }
    input[type="range"]::-webkit-slider-thumb { -webkit-appearance: none; width: 18px; height: 18px; margin-top: -6px; border-radius: 50%; background: #e8c874; border: 2px solid #1a1408; box-shadow: 0 0 0 3px rgba(216, 180, 90, 0.25); }
    input[type="range"]::-moz-range-track { height: 6px; border-radius: 99px; background: rgba(255, 255, 255, 0.14); }
    input[type="range"]::-moz-range-thumb { width: 16px; height: 16px; border-radius: 50%; background: #e8c874; border: 2px solid #1a1408; }
    .ends { display: flex; justify-content: space-between; font-size: 10.5px; color: var(--muted, #a09a8c); }
    .meter { margin-top: 10px; padding: 10px 11px; border-radius: 10px; background: rgba(0, 0, 0, 0.25); border: 1px solid rgba(255, 255, 255, 0.07); }
    .meter-top { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted, #a09a8c); }
    .meter-top strong { color: #ece7da; font-variant-numeric: tabular-nums; }
    .bar { display: flex; height: 8px; margin: 7px 0 6px; border-radius: 99px; overflow: hidden; background: rgba(255, 255, 255, 0.08); }
    .bar i { display: block; height: 100%; }
    .bar .w { background: linear-gradient(90deg, #8a6f2e, #d8b45a); }
    .bar .k { background: #9fc8ff; }
    .meter--tight .bar .k { background: #e0a04a; }
    .meter--over .bar .w, .meter--over .bar .k { background: #d9534f; }
    .meter--over { border-color: rgba(217, 83, 79, 0.5); }
    .meter-note { font-size: 11.5px; color: var(--muted, #a09a8c); }
    .meter--over .meter-note { color: #f08a86; }
    .est { display: block; margin-top: 2px; font-size: 10.5px; opacity: 0.75; }
    .restart { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #e8c874; }
    .spin { display: inline-grid; animation: spin 1s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    header { display: flex; align-items: flex-start; gap: 12px; padding: 16px 18px 10px; }
    .title { flex: 1; min-width: 0; }
    h2 { margin: 0; font-size: 16px; font-weight: 650; overflow-wrap: anywhere; }
    header p { margin: 2px 0 0; font-size: 12px; color: var(--muted, #8b8b8b); }
    .x { width: 36px; height: 36px; flex: none; border: 0; background: none; color: inherit; font-size: 22px; line-height: 1; cursor: pointer; border-radius: 8px; }
    .x:hover { background: rgba(127, 127, 127, 0.16); }
    .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; padding: 0 18px 12px; }
    .stats em.kvstate { display: inline-flex; align-items: center; gap: 4px; }
    .stats em.kvstate svg { width: 12px; height: 12px; color: #d8b45a; }
    .kv {
      display: flex; gap: 10px; margin: 4px 0 6px; padding: 11px 12px; border-radius: 12px;
      border: 1px solid rgba(216, 180, 90, 0.45);
      background: linear-gradient(135deg, rgba(216, 180, 90, 0.12), rgba(216, 180, 90, 0.03));
    }
    .kv-ic { flex: none; display: grid; place-items: center; width: 28px; height: 28px; border-radius: 8px; color: #d8b45a; background: rgba(216, 180, 90, 0.14); }
    .kv-body { min-width: 0; flex: 1; }
    .kv-body strong { display: block; font-size: 13px; color: #e8c874; }
    .kv-body p { margin: 4px 0 0; font-size: 12px; color: var(--muted, #a09a8c); }
    .kv-body p.kv-note { font-size: 11px; }
    .kv-cmd { display: flex; align-items: flex-start; gap: 6px; margin-top: 8px; padding: 7px 8px; border-radius: 8px; background: rgba(0, 0, 0, 0.35); border: 1px solid rgba(127, 127, 127, 0.22); }
    .kv-cmd code { flex: 1; min-width: 0; font: 11px/1.45 var(--font-mono, ui-monospace, monospace); overflow-wrap: anywhere; color: #ece7da; }
    .kv-copy { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border: 1px solid rgba(216, 180, 90, 0.4); border-radius: 7px; background: none; color: #d8b45a; cursor: pointer; }
    .kv-copy:hover { background: rgba(216, 180, 90, 0.14); }
    .stats div { display: flex; flex-direction: column; gap: 1px; padding: 9px 11px; border: 1px solid var(--border, rgba(127, 127, 127, 0.22)); border-radius: 10px; }
    .stats span { font-size: 11px; color: var(--muted, #8b8b8b); }
    .stats strong { font-size: 15px; font-weight: 650; font-variant-numeric: tabular-nums; }
    .stats em { font-style: normal; font-size: 11px; color: var(--muted, #8b8b8b); }
    .scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 0 18px 12px; overscroll-behavior: contain; }
    h3 { margin: 12px 0 8px; font-size: 11px; font-weight: 650; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted, #8b8b8b); }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 14px; }
    .field { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
    .field--wide { grid-column: 1 / -1; }
    .field--off { opacity: 0.62; }
    label { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; }
    .tag { font-size: 10px; font-weight: 600; padding: 0 6px; border-radius: 99px; border: 1px solid currentColor; color: #b98f2f; }
    .max { margin-left: auto; font-size: 11px; font-weight: 500; color: var(--muted, #8b8b8b); font-variant-numeric: tabular-nums; }
    input, select, textarea {
      width: 100%; box-sizing: border-box; min-height: 36px; padding: 7px 9px; font: inherit; font-size: 16px;
      color: inherit; background: rgba(127, 127, 127, 0.08);
      border: 1px solid var(--border, rgba(127, 127, 127, 0.28)); border-radius: 8px;
    }
    @media (min-width: 720px) { input, select, textarea { font-size: 13px; } }
    input:focus, select:focus, textarea:focus { outline: 2px solid #b98f2f; outline-offset: 0; }
    input[disabled] { cursor: not-allowed; }
    select option { color: #111; }
    textarea { resize: vertical; }
    .hint { font-size: 11px; color: var(--muted, #8b8b8b); }
    .warn { margin: 0 0 10px; padding: 8px 10px; font-size: 12px; border-radius: 8px; border: 1px solid #c48a2c; }
    footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 11px 18px calc(11px + env(safe-area-inset-bottom)); border-top: 1px solid var(--border, rgba(127, 127, 127, 0.22)); }
    .msg { flex: 1 1 140px; font-size: 12px; color: var(--muted, #8b8b8b); }
    .msg--err { color: #d9534f; }
    .btn { min-height: 36px; padding: 0 14px; font: inherit; font-size: 13px; font-weight: 600; color: inherit; cursor: pointer; background: none; border: 1px solid var(--border, rgba(127, 127, 127, 0.3)); border-radius: 8px; }
    .btn--gold { color: #1a1408; background: #d8b45a; border-color: #d8b45a; }
    .btn[disabled] { opacity: 0.5; cursor: default; }
    @media (max-width: 719px) {
      .panel { top: auto; bottom: 0; left: 0; transform: none; width: 100%; max-height: 92dvh; border-radius: 16px 16px 0 0; border-width: 1px 0 0; }
      .grid { grid-template-columns: minmax(0, 1fr); }
      .stats { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
      .stats div:first-child { grid-column: 1 / -1; }
      .kv-copy { width: 44px; height: 44px; }
      .x, .btn { min-height: 44px; }
      .msg { flex-basis: 100%; }
      .msg:empty { display: none; }
      footer .btn { flex: 1 1 0; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-local-model-settings": LocalModelSettingsPanel;
  }
}
