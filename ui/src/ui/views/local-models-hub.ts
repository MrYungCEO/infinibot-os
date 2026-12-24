/**
 * <ib-local-models-hub> — Local Models: the detected card, engines, "Best for
 * your card" picks, every catalog model with published speeds (sourced) and
 * your measured speed, and one-click Download & set up per engine.
 */
import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { GatewayBrowserClient } from "../gateway";
import "../components/gpu-clear-card";
import { icons } from "../icons";
import { openLocalModelSettings } from "../local-runtimes/model-settings";
import { refreshLocalModels } from "../local-runtimes/store";

type EngineId = "llamacpp" | "strata" | "basalt" | "ollama" | "lmstudio";
type Fit = "fits" | "offload" | "no";
type Published = { engine: EngineId | "unstated"; gpu: string; vramGb: number; quant: string | null; tps: number; tpsMax?: number; kind: string; note?: string; source: string };
type Configured = { engine: EngineId; provider: string; modelRef: string; runtimeId?: string; quantId?: string };
type Measured = { engine: EngineId; provider: string; tps: number; prefillTps?: number; aggregateTps?: number; concurrency?: number; at: number };
type HubModel = {
  id: string; name: string; maker: string; variant: "normal" | "uncensored"; warning?: string; moe: boolean;
  paramsB: number; activeB: number; tags: string[]; quality: string; qualityTier: number;
  quants: Array<{ id: string; label: string; bytes: number; format?: "gguf" | "basalt" }>;
  fits: Record<string, Fit>; localFiles: Record<string, string | null>;
  publishedForCard: Published[]; published: Published[]; configured: Configured[]; measured: Measured[];
  compat: Record<EngineId, { ok: boolean; reason?: string; installed: boolean }>;
  engines: Record<EngineId, { supported: boolean; tag?: string; note?: string; quants?: string[] }>;
};
type Candidate = { modelId: string; quantId: string; engine: EngineId; fit: Fit; publishedTps: number | null };
type Engine = { id: EngineId; label: string; installed: boolean; version?: string; running: boolean; canInstall: boolean; installNote: string; installUrl?: string };
type Job = { id: string; kind: string; title: string; state: "running" | "done" | "error"; step?: string; done?: number; total?: number; error?: string };
type Hub = {
  hardware: { primary: { name: string; vramMb: number; vendor: string; computeCap?: string } | null; vramClassGb: number; ramMb: number; disk: { freeMb: number; path: string }; platform: string };
  engines: Engine[]; catalogUpdated: string;
  sources: Record<string, { title: string; url: string; date: string | null }>;
  models: HubModel[];
  picks: Record<"normal" | "uncensored", { top: Candidate | null; fastest: Candidate | null; smartest: Candidate | null }>;
  jobs: Job[];
  preferredEngine?: EngineId | null;
};

const ENGINE_LABEL: Record<EngineId | "unstated", string> = { llamacpp: "llama.cpp", strata: "Strata", basalt: "Basalt", ollama: "Ollama", lmstudio: "LM Studio", unstated: "Engine not stated" };
const PREFER_WHY: Partial<Record<EngineId, string>> = {
  basalt: "Recommended: Blackwell card with every Qwen4 expert on it",
  strata: "Recommended: streams experts from RAM fastest on 8 GB cards",
};
/** Quants an engine can run: Basalt only its packs, the others only GGUF files. */
function quantsFor(m: HubModel, e: EngineId) {
  const allowed = m.engines[e]?.quants;
  return m.quants.filter((q) => ((q.format ?? "gguf") === "basalt") === (e === "basalt") && (!allowed || allowed.includes(q.id)));
}
const FIT_LABEL: Record<Fit, string> = { fits: "Fits in VRAM", offload: "Runs, experts in RAM", no: "Too big" };
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

@customElement("ib-local-models-hub")
export class LocalModelsHub extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @state() private hub: Hub | null = null;
  @state() private error: string | null = null;
  @state() private variant: "normal" | "uncensored" = "normal";
  @state() private choice: Record<string, { quant: string; engine: EngineId; setDefault: boolean }> = {};
  @state() private jobs: Job[] = [];
  @state() private busy = false;
  private poll: number | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.poll) clearInterval(this.poll);
  }

  updated(changed: Map<string, unknown>) {
    if (changed.has("client") && this.client && !this.hub) void this.load();
  }

  private async rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.client) throw new Error("Not connected");
    return this.client.request<T>(method, params);
  }

  private async load() {
    if (!this.client) return;
    try {
      this.hub = await this.rpc<Hub>("localModels.hub");
      this.jobs = this.hub.jobs;
      this.error = null;
      if (this.jobs.some((j) => j.state === "running")) this.watchJobs();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  private watchJobs() {
    if (this.poll) return;
    this.poll = window.setInterval(async () => {
      try {
        const r = await this.rpc<{ jobs: Job[] }>("localModels.jobs");
        const wasRunning = this.jobs.some((j) => j.state === "running");
        this.jobs = r.jobs;
        if (!r.jobs.some((j) => j.state === "running")) {
          clearInterval(this.poll!);
          this.poll = null;
          if (wasRunning) void this.load();
        }
      } catch {
        /* keep polling */
      }
    }, 1200);
  }

  private pick(m: HubModel) {
    const saved = this.choice[m.id];
    if (saved) return saved;
    const cardPick = this.hub ? Object.values(this.hub.picks[m.variant]).find((c) => c?.modelId === m.id) : null;
    const quant = cardPick?.quantId ?? m.quants.find((q) => m.fits[q.id] === "fits")?.id ?? m.quants[0].id;
    const okEngines = (Object.keys(m.compat) as EngineId[]).filter((e) => m.compat[e].ok);
    const engine = cardPick?.engine ?? okEngines.find((e) => m.compat[e].installed) ?? okEngines[0] ?? "llamacpp";
    const allowed = quantsFor(m, engine);
    return { quant: allowed.some((q) => q.id === quant) ? quant : (allowed[0]?.id ?? quant), engine, setDefault: false };
  }

  private setChoice(m: HubModel, patch: Partial<{ quant: string; engine: EngineId; setDefault: boolean }>) {
    const next = { ...this.pick(m), ...patch };
    // Switching engine keeps the size when it can run it, else its first size.
    const allowed = quantsFor(m, next.engine);
    if (allowed.length && !allowed.some((q) => q.id === next.quant)) next.quant = allowed[0].id;
    this.choice = { ...this.choice, [m.id]: next };
  }

  private async setup(m: HubModel) {
    const c = this.pick(m);
    try {
      await this.rpc("localModels.setup", { modelId: m.id, quantId: c.quant, engine: c.engine, setDefault: c.setDefault });
      await this.refreshJobs();
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  private async install(e: Engine) {
    if (!e.canInstall) {
      if (e.installUrl) window.open(e.installUrl, "_blank", "noopener");
      return;
    }
    await this.rpc("localModels.engine.install", { engine: e.id }).catch((err) => (this.error = String(err?.message ?? err)));
    await this.refreshJobs();
  }

  private async bench(m: HubModel, c: Configured) {
    const model = c.modelRef.slice(c.provider.length + 1);
    await this.rpc("localModels.bench", { provider: c.provider, model, modelId: m.id, engine: c.engine }).catch((err) => (this.error = String(err?.message ?? err)));
    await this.refreshJobs();
  }

  private async openSettings(c: Configured) {
    const rows = await refreshLocalModels();
    const model = c.modelRef.slice(c.provider.length + 1);
    const row = rows.find((r) => (c.runtimeId ? r.runtimeId === c.runtimeId : r.provider === c.provider) && r.model === model) ?? rows.find((r) => r.model === model);
    if (row) openLocalModelSettings(row);
    else this.error = "This model's settings appear once its engine has been registered. Refresh in a moment.";
  }

  private async refreshJobs() {
    const r = await this.rpc<{ jobs: Job[] }>("localModels.jobs").catch(() => ({ jobs: this.jobs }));
    this.jobs = r.jobs;
    this.watchJobs();
  }

  private async refreshCatalog() {
    this.busy = true;
    try {
      await this.rpc("localModels.catalog.refresh");
      await this.load();
    } finally {
      this.busy = false;
    }
  }

  // ── render ────────────────────────────────────────────────────────────────

  private renderGpu(h: Hub) {
    const g = h.hardware.primary;
    return html`<section class="gpu glass" data-testid="gpu-card">
      <div class="gpu-ic" aria-hidden="true">${icons.monitor}</div>
      <div class="gpu-main">
        <span class="eyebrow">Detected graphics card</span>
        <h2>${g ? g.name : "No GPU found"}</h2>
        <div class="gpu-stats">
          <span><strong>${g ? (g.vramMb / 1024).toFixed(0) : 0} GB</strong> VRAM</span>
          <span><strong>${h.hardware.vramClassGb || "-"} GB</strong> class</span>
          <span><strong>${(h.hardware.ramMb / 1024).toFixed(0)} GB</strong> RAM</span>
          <span><strong>${(h.hardware.disk.freeMb / 1024).toFixed(0)} GB</strong> free disk</span>
        </div>
      </div>
      <button class="ghost" ?disabled=${this.busy} @click=${() => void this.refreshCatalog()} title="Fetch the newest model list">
        ${icons.refresh}<span>Catalog ${h.catalogUpdated}</span>
      </button>
    </section>
    <gpu-clear-card class="gpu-clear" variant="panel"></gpu-clear-card>`;
  }

  private renderEngines(h: Hub) {
    return html`<section class="engines">
      ${h.engines.map(
        (e) => html`<div class="engine glass ${e.installed ? "engine--on" : ""} ${h.preferredEngine === e.id ? "engine--pref" : ""}" data-engine=${e.id}>
          <div class="engine-top">
            <strong>${e.label}</strong>
            ${h.preferredEngine === e.id ? html`<span class="pref" title=${PREFER_WHY[e.id] ?? ""}>${icons.starFilled}For your card</span>` : nothing}
            <span class="dot ${e.running ? "dot--run" : e.installed ? "dot--ok" : ""}" title=${e.running ? "Serving" : e.installed ? "Installed" : "Not installed"}></span>
          </div>
          <span class="engine-sub">${e.installed ? `Installed${e.version ? ` · ${e.version}` : ""}${e.running ? " · healthy, serving" : ""}` : "Not installed"}</span>
          ${e.installed
            ? nothing
            : html`<button class="btn btn--sm" @click=${() => void this.install(e)} title=${e.installNote}>
                ${e.canInstall ? html`${icons.download}<span>Install</span>` : html`${icons.externalLink}<span>Get LM Studio</span>`}
              </button>`}
        </div>`,
      )}
    </section>`;
  }

  private renderPick(h: Hub, label: string, sub: string, c: Candidate | null, icon: unknown) {
    if (!c) return html`<div class="pick glass"><span class="eyebrow">${label}</span><p class="muted">Nothing in the catalog fits this card.</p></div>`;
    const m = h.models.find((x) => x.id === c.modelId)!;
    const q = m.quants.find((x) => x.id === c.quantId)!;
    return html`<button class="pick glass" @click=${() => {
      this.setChoice(m, { quant: c.quantId, engine: c.engine });
      this.renderRoot.querySelector(`[data-model="${m.id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }}>
      <span class="pick-ic" aria-hidden="true">${icon}</span>
      <span class="eyebrow">${label}</span>
      <strong>${m.name}</strong>
      <span class="pick-sub">${q.label} · ${ENGINE_LABEL[c.engine]} · ${FIT_LABEL[c.fit]}</span>
      <span class="pick-tps">${c.publishedTps ? html`<b>${c.publishedTps}</b> tok/s published` : "No published number for this card"}</span>
      <span class="pick-why">${sub}</span>
    </button>`;
  }

  private renderPublished(h: Hub, m: HubModel) {
    const rows = m.publishedForCard;
    if (!rows.length) return html`<div class="pub pub--none">No published number for a ${h.hardware.vramClassGb} GB card</div>`;
    return html`<ul class="pub">
      ${rows.map((p) => {
        const s = h.sources[p.source];
        return html`<li>
          <span class="pub-eng">${ENGINE_LABEL[p.engine]}</span>
          <span class="pub-tps"><b>${p.tps}${p.tpsMax ? `-${p.tpsMax}` : ""}</b> tok/s</span>
          <span class="pub-ctx">${p.gpu}${p.quant ? ` · ${p.quant}` : ""}${p.note ? ` · ${p.note}` : ""}</span>
          <a href=${s.url} target="_blank" rel="noopener" title=${s.title}>${s.title.split(":")[0]}${s.date ? ` · ${s.date}` : ""}</a>
        </li>`;
      })}
    </ul>`;
  }

  private renderModel(h: Hub, m: HubModel) {
    const c = this.pick(m);
    const fit = m.fits[c.quant];
    const q = m.quants.find((x) => x.id === c.quant)!;
    const local = m.localFiles[c.quant];
    const job = this.jobs.find((j) => j.state === "running" && j.title.startsWith(`${m.name} `));
    const engines = Object.keys(m.compat) as EngineId[];
    const ok = m.compat[c.engine];
    const configuredHere = m.configured.find((x) => x.engine === c.engine && (!x.quantId || x.quantId === c.quant));
    return html`<article class="model glass ${m.variant === "uncensored" ? "model--unc" : ""}" data-model=${m.id}>
      <header>
        <div>
          <h3>${m.name}</h3>
          <span class="maker">${m.maker} · ${m.moe ? `${m.paramsB}B MoE, ${m.activeB}B active` : `${m.paramsB}B`}</span>
        </div>
        ${m.variant === "uncensored" ? html`<span class="badge badge--unc">Uncensored</span>` : html`<span class="badge">Normal</span>`}
      </header>
      ${m.warning ? html`<p class="warnline">${icons.alert}<span>${m.warning}</span></p>` : nothing}
      <p class="quality">${m.quality}</p>
      ${this.renderPublished(h, m)}
      ${m.measured.length
        ? html`<div class="measured">${icons.activity}<span>Your measured speed:</span>
            ${m.measured.map((x) => html`<b>${x.tps} tok/s</b>${x.aggregateTps ? html`<b>${x.aggregateTps} tok/s</b><em>${x.concurrency} at once</em>` : nothing}<em>${ENGINE_LABEL[x.engine]}</em>`)}</div>`
        : nothing}
      <div class="compat" aria-label="Engine compatibility">
        ${engines.map((e) => {
          const s = m.compat[e];
          const configured = m.configured.some((x) => x.engine === e);
          return html`<button class="eng ${s.ok ? "" : "eng--off"} ${c.engine === e ? "eng--on" : ""}" ?disabled=${!s.ok}
            title=${s.ok ? (s.installed ? `${ENGINE_LABEL[e]} can run this` : `${ENGINE_LABEL[e]} can run this once installed`) : (s.reason ?? "")}
            @click=${() => this.setChoice(m, { engine: e })}>
            ${s.ok ? (configured ? icons.checkCircle : icons.circle) : icons.xCircle}<span>${ENGINE_LABEL[e]}</span>
          </button>`;
        })}
      </div>
      ${!ok.ok ? html`<p class="reason">${ok.reason}</p>` : nothing}
      <div class="row">
        <label class="sel">
          <span>Size</span>
          <select @change=${(e: Event) => this.setChoice(m, { quant: (e.target as HTMLSelectElement).value })}>
            ${quantsFor(m, c.engine).map((x) => html`<option value=${x.id} ?selected=${x.id === c.quant}>${x.label} · ${gb(x.bytes)}</option>`)}
          </select>
        </label>
        <span class="fit fit--${fit}">${FIT_LABEL[fit]}</span>
        ${local ? html`<span class="fit fit--local" title=${local}>${icons.folder}Files on disk</span>` : nothing}
      </div>
      ${job
        ? html`<div class="job">
            <span>${job.step ?? "Working"}${job.total ? ` · ${Math.round(((job.done ?? 0) / job.total) * 100)}%` : ""}</span>
            <div class="jbar"><i style="width:${job.total ? Math.round(((job.done ?? 0) / job.total) * 100) : 8}%"></i></div>
          </div>`
        : html`<div class="actions">
            ${configuredHere
              ? html`<span class="ready">${icons.checkCircle}Set up on ${ENGINE_LABEL[c.engine]}</span>
                  <button class="btn btn--sm" @click=${() => void this.bench(m, configuredHere)}>${icons.zap}<span>Speed test</span></button>
                  <button class="btn btn--sm" @click=${() => void this.openSettings(configuredHere)}>${icons.sliders}<span>Settings</span></button>`
              : html`<label class="def"><input type="checkbox" .checked=${c.setDefault} @change=${(e: Event) => this.setChoice(m, { setDefault: (e.target as HTMLInputElement).checked })} />Set as default</label>
                  <button class="btn btn--gold" ?disabled=${!ok.ok || !ok.installed || fit === "no"} @click=${() => void this.setup(m)}
                    title=${!ok.installed ? `Install ${ENGINE_LABEL[c.engine]} first` : fit === "no" ? "Too big for this card" : ""}>
                    ${icons.download}<span>${local ? "Set up with files on disk" : `Download & set up · ${gb(q.bytes)}`}</span>
                  </button>`}
          </div>`}
    </article>`;
  }

  render() {
    const h = this.hub;
    if (!h) {
      return html`<div class="wrap">${this.error ? html`<p class="err">${this.error}</p>` : html`<p class="muted loading">${icons.loader} Reading your graphics card and engines</p>`}</div>`;
    }
    const picks = h.picks[this.variant];
    const models = h.models.filter((m) => m.variant === this.variant);
    const failed = this.jobs.filter((j) => j.state === "error");
    return html`<div class="wrap">
      <div class="title">
        <div>
          <h1>Local Models</h1>
          <p class="muted">Private AI on your own card. Published speeds are quoted from their sources; nothing is estimated.</p>
        </div>
        <div class="toggle" role="radiogroup" aria-label="Model type">
          <button role="radio" aria-checked=${this.variant === "normal"} class=${this.variant === "normal" ? "on" : ""} @click=${() => (this.variant = "normal")}>Normal</button>
          <button role="radio" aria-checked=${this.variant === "uncensored"} class=${this.variant === "uncensored" ? "on" : ""} @click=${() => (this.variant = "uncensored")}>Uncensored</button>
        </div>
      </div>
      ${this.error ? html`<p class="err" role="alert">${this.error}<button class="x" aria-label="Dismiss" @click=${() => (this.error = null)}>${icons.x}</button></p>` : nothing}
      ${failed.map((j) => html`<p class="err">${j.title}: ${j.error}</p>`)}
      ${this.renderGpu(h)}
      ${this.renderEngines(h)}
      ${this.variant === "uncensored"
        ? html`<p class="banner">${icons.alert}<span>Uncensored models have their safety training removed. They answer harmful requests; you are responsible for how they are used.</span></p>`
        : nothing}
      <h2 class="sec">Best for your card</h2>
      <section class="picks">
        ${this.renderPick(h, "Top pick", picks.top?.fit === "offload" ? "Best balance of quality and speed; experts spill into RAM" : "Best quality that runs fully on your card", picks.top, icons.starFilled)}
        ${this.renderPick(h, "Fastest", "Highest published speed for your card class", picks.fastest, icons.zap)}
        ${this.renderPick(h, "Smartest", "Highest quality that runs here, even if slower", picks.smartest, icons.brain)}
      </section>
      <h2 class="sec">All models</h2>
      <section class="grid">${models.map((m) => this.renderModel(h, m))}</section>
      <footer class="sources">
        <span>Sources:</span>
        ${Object.values(h.sources).map((s) => html`<a href=${s.url} target="_blank" rel="noopener">${s.title}${s.date ? ` (${s.date})` : ""}</a>`)}
      </footer>
    </div>`;
  }

  static styles = css`
    :host { display: block; color: var(--text, #ece7da); font: 13px/1.45 var(--font-sans, system-ui, sans-serif); }
    .wrap { max-width: 1280px; margin: 0 auto; padding: 22px 24px 48px; }
    .glass {
      background: linear-gradient(155deg, rgba(255, 255, 255, 0.055), rgba(255, 255, 255, 0.015));
      border: 1px solid rgba(255, 255, 255, 0.09); border-radius: 16px;
      -webkit-backdrop-filter: blur(16px) saturate(1.3); backdrop-filter: blur(16px) saturate(1.3);
      box-shadow: 0 10px 34px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.05);
    }
    .title { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 14px; margin-bottom: 16px; }
    h1 { margin: 0; font-size: 26px; font-weight: 700; letter-spacing: -0.01em; background: linear-gradient(90deg, #f3e2b0, #d8b45a); -webkit-background-clip: text; background-clip: text; color: transparent; }
    .muted { color: var(--muted, #9a9486); margin: 4px 0 0; }
    .loading { display: flex; align-items: center; gap: 8px; }
    .loading svg { width: 16px; height: 16px; animation: spin 1s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .eyebrow { font-size: 10.5px; font-weight: 650; letter-spacing: 0.1em; text-transform: uppercase; color: #b9a26a; }
    .toggle { display: inline-flex; padding: 3px; border-radius: 11px; background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.09); }
    .toggle button { min-height: 34px; padding: 0 16px; font: inherit; font-weight: 600; color: var(--muted, #9a9486); background: none; border: 0; border-radius: 8px; cursor: pointer; }
    .toggle button.on { color: #1a1408; background: linear-gradient(180deg, #e8c874, #c9a24a); }
    .gpu { display: flex; align-items: center; gap: 16px; padding: 18px 20px; margin-bottom: 12px; position: relative; overflow: hidden; }
    .gpu::after { content: ""; position: absolute; inset: -40% -10% auto auto; width: 360px; height: 260px; background: radial-gradient(circle, rgba(216, 180, 90, 0.18), transparent 65%); pointer-events: none; }
    .gpu-ic { display: grid; place-items: center; width: 52px; height: 52px; flex: none; border-radius: 14px; color: #e8c874; background: rgba(216, 180, 90, 0.12); border: 1px solid rgba(216, 180, 90, 0.3); }
    .gpu-ic svg { width: 26px; height: 26px; }
    .gpu-main { flex: 1; min-width: 0; }
    .gpu-clear { margin: 0 0 12px; }
    .gpu h2 { margin: 2px 0 6px; font-size: 20px; }
    .gpu-stats { display: flex; flex-wrap: wrap; gap: 6px 18px; color: var(--muted, #9a9486); }
    .gpu-stats strong { color: #ece7da; font-variant-numeric: tabular-nums; }
    .ghost, .btn { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 0 13px; font: inherit; font-weight: 600; color: inherit; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 9px; cursor: pointer; white-space: nowrap; }
    .ghost:hover, .btn:hover { border-color: rgba(216, 180, 90, 0.5); color: #f0d68f; }
    .ghost svg, .btn svg { width: 14px; height: 14px; }
    .btn--sm { min-height: 32px; padding: 0 10px; font-size: 12px; }
    .btn--gold { color: #1a1408; background: linear-gradient(180deg, #e8c874, #c9a24a); border-color: #d8b45a; }
    .btn--gold:hover { color: #1a1408; filter: brightness(1.06); }
    .btn[disabled] { opacity: 0.45; cursor: not-allowed; filter: none; }
    .engines { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; margin-bottom: 18px; }
    .engine--pref { border-color: rgba(216, 180, 90, 0.45); box-shadow: 0 0 0 1px rgba(216, 180, 90, 0.18) inset; }
    .pref { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; margin-right: 8px; font-size: 10.5px; color: #d8b45a; white-space: nowrap; }
    .pref svg { width: 11px; height: 11px; }
    .engine { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; }
    .engine--on { border-color: rgba(127, 214, 164, 0.25); }
    .engine-top { display: flex; align-items: center; justify-content: space-between; }
    .engine-sub { font-size: 11.5px; color: var(--muted, #9a9486); }
    .engine .btn { margin-top: 4px; align-self: flex-start; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: rgba(255, 255, 255, 0.18); }
    .dot--ok { background: #d8b45a; }
    .dot--run { background: #7fd6a4; box-shadow: 0 0 0 4px rgba(127, 214, 164, 0.18); }
    .banner { display: flex; gap: 10px; align-items: flex-start; padding: 11px 14px; margin: 0 0 14px; border-radius: 12px; border: 1px solid rgba(224, 137, 74, 0.5); background: rgba(224, 137, 74, 0.09); color: #f2b98c; }
    .banner svg, .warnline svg { width: 16px; height: 16px; flex: none; margin-top: 1px; }
    .sec { margin: 22px 0 10px; font-size: 12px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted, #9a9486); }
    .picks { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
    .pick { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; padding: 16px; font: inherit; color: inherit; text-align: left; cursor: pointer; position: relative; overflow: hidden; }
    .pick:hover { border-color: rgba(216, 180, 90, 0.5); transform: translateY(-1px); }
    .pick:first-child { border-color: rgba(216, 180, 90, 0.45); background: linear-gradient(155deg, rgba(216, 180, 90, 0.16), rgba(216, 180, 90, 0.03)); }
    .pick-ic { position: absolute; right: 14px; top: 14px; color: #d8b45a; opacity: 0.85; }
    .pick-ic svg { width: 20px; height: 20px; }
    .pick strong { font-size: 16px; }
    .pick-sub, .pick-why { font-size: 12px; color: var(--muted, #9a9486); }
    .pick-tps { font-size: 12.5px; }
    .pick-tps b { font-size: 20px; color: #f0d68f; font-variant-numeric: tabular-nums; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(380px, 1fr)); gap: 14px; align-items: start; }
    .model { display: flex; flex-direction: column; gap: 10px; padding: 16px; }
    .model--unc { border-color: rgba(224, 137, 74, 0.3); }
    .model header { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
    .model h3 { margin: 0; font-size: 16px; }
    .maker { font-size: 11.5px; color: var(--muted, #9a9486); }
    .badge { font-size: 10.5px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; padding: 3px 9px; border-radius: 99px; border: 1px solid rgba(127, 214, 164, 0.4); color: #7fd6a4; }
    .badge--unc { border-color: rgba(224, 137, 74, 0.55); color: #f2a06a; }
    .warnline { display: flex; gap: 8px; margin: 0; padding: 8px 10px; border-radius: 9px; font-size: 12px; background: rgba(224, 137, 74, 0.08); color: #f2b98c; }
    .quality { margin: 0; color: #d6d0c2; }
    .pub { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
    .pub li { display: grid; grid-template-columns: auto auto 1fr; gap: 2px 10px; align-items: baseline; padding: 8px 10px; border-radius: 10px; background: rgba(0, 0, 0, 0.22); border: 1px solid rgba(255, 255, 255, 0.05); }
    .pub-eng { font-weight: 650; font-size: 12px; }
    .pub-tps b { font-size: 15px; color: #f0d68f; font-variant-numeric: tabular-nums; }
    .pub-ctx { font-size: 11.5px; color: var(--muted, #9a9486); min-width: 0; }
    .pub a { grid-column: 1 / -1; font-size: 11px; color: #b9a26a; text-decoration: none; }
    .pub a:hover { text-decoration: underline; }
    .pub--none { padding: 8px 10px; border-radius: 10px; font-size: 12px; color: var(--muted, #9a9486); background: rgba(0, 0, 0, 0.18); border: 1px dashed rgba(255, 255, 255, 0.1); }
    .measured { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; color: #7fd6a4; }
    .measured svg { width: 14px; height: 14px; }
    .measured em { font-style: normal; color: var(--muted, #9a9486); margin-right: 6px; }
    .compat { display: flex; flex-wrap: wrap; gap: 6px; }
    .eng { display: inline-flex; align-items: center; gap: 5px; min-height: 30px; padding: 0 10px; font: inherit; font-size: 12px; font-weight: 600; color: #d6d0c2; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 99px; cursor: pointer; }
    .eng svg { width: 13px; height: 13px; color: #7fd6a4; }
    .eng--on { border-color: #d8b45a; background: rgba(216, 180, 90, 0.14); color: #f0d68f; }
    .eng--off { opacity: 0.5; cursor: not-allowed; text-decoration: line-through; text-decoration-color: rgba(255, 255, 255, 0.3); }
    .eng--off svg { color: #b06a5a; }
    .reason { margin: -2px 0 0; font-size: 11.5px; color: #c99a8a; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .sel { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--muted, #9a9486); }
    select { min-height: 34px; padding: 0 8px; font: inherit; font-size: 13px; color: inherit; background: rgba(0, 0, 0, 0.3); border: 1px solid rgba(255, 255, 255, 0.12); border-radius: 8px; }
    select option { color: #111; }
    .fit { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 600; padding: 3px 9px; border-radius: 99px; }
    .fit svg { width: 12px; height: 12px; }
    .fit--fits { color: #7fd6a4; background: rgba(127, 214, 164, 0.1); }
    .fit--offload { color: #e8c874; background: rgba(216, 180, 90, 0.12); }
    .fit--no { color: #f08a86; background: rgba(217, 83, 79, 0.12); }
    .fit--local { color: #9fc8ff; background: rgba(159, 200, 255, 0.1); }
    .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: auto; }
    .actions .btn--gold { margin-left: auto; }
    .def { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted, #9a9486); cursor: pointer; }
    .def input { accent-color: #d8b45a; width: 16px; height: 16px; }
    .ready { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; color: #7fd6a4; margin-right: auto; }
    .ready svg { width: 14px; height: 14px; }
    .job { display: grid; gap: 6px; font-size: 12px; color: #e8c874; }
    .jbar { height: 6px; border-radius: 99px; background: rgba(255, 255, 255, 0.08); overflow: hidden; }
    .jbar i { display: block; height: 100%; background: linear-gradient(90deg, #8a6f2e, #e8c874); transition: width 0.4s; }
    .err { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(217, 83, 79, 0.5); background: rgba(217, 83, 79, 0.08); color: #f3a3a0; }
    .err .x { margin-left: auto; display: grid; place-items: center; width: 28px; height: 28px; border: 0; background: none; color: inherit; cursor: pointer; }
    .err svg { width: 14px; height: 14px; }
    .sources { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 26px; padding-top: 14px; border-top: 1px solid rgba(255, 255, 255, 0.07); font-size: 11.5px; color: var(--muted, #9a9486); }
    .sources a { color: #b9a26a; text-decoration: none; }
    .sources a:hover { text-decoration: underline; }
    @media (max-width: 900px) {
      .engines { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .picks { grid-template-columns: minmax(0, 1fr); }
    }
    @media (max-width: 560px) {
      .wrap { padding: 14px 12px 40px; }
      .grid { grid-template-columns: minmax(0, 1fr); }
      .gpu { flex-wrap: wrap; padding: 14px; }
      .gpu .ghost { width: 100%; justify-content: center; }
      .title { align-items: stretch; }
      .toggle { width: 100%; }
      .toggle button { flex: 1; min-height: 40px; }
      .btn, .eng { min-height: 40px; }
      .actions .btn--gold { width: 100%; justify-content: center; margin-left: 0; }
      .pub li { grid-template-columns: auto 1fr; }
      .pub-ctx { grid-column: 1 / -1; }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ib-local-models-hub": LocalModelsHub;
  }
}
