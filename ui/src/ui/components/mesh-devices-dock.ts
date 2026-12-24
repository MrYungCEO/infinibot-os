/**
 * <mesh-devices-dock> — federation devices on the agent mesh map (2026-12-06).
 *
 * Mounted once by <agent-mesh-page>, so the 2D map, the 3D world and the
 * Office all show the same live list: every device (master + satellites,
 * including OFFLINE ones the master remembers), its load, running tasks and
 * VERIFIED capabilities (ready / installed-not-running / missing + how to set
 * it up), plus "Add device" (one-time pairing code + command + QR).
 *
 * Data: federation.capabilities.registry (10 s poll) + live refresh on the
 * federation.capabilities.updated / federation.work / node.* events.
 */

import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { GatewayBrowserClient, GatewayEventFrame } from "../gateway";
import { renderQrSvg } from "../qr-svg";
import { unsafeSVG } from "lit/directives/unsafe-svg.js";

type CapStatus = "ready" | "installed" | "configured" | "missing" | "error";

interface CapEntry {
  id: string;
  category: string;
  label: string;
  status: CapStatus;
  detail?: string;
  setup?: { summary: string; steps: string[] };
}

interface DeviceRow {
  nodeId: string;
  nodeName: string;
  online: boolean;
  isLocal: boolean;
  stale: boolean;
  ageMs: number;
  receivedAt: number;
  runningTasks: number;
  tasks: { id: string; title: string; state: string }[];
  report: {
    platform: string;
    cpu: { model: string; cores: number; loadPct: number };
    memory: { totalMB: number; freeMB: number; usedPct: number };
    disk: { freeGB: number; totalGB: number; usedPct: number } | null;
    gpus: { name: string; vramMB: number; vramFreeMB: number; utilPct: number }[];
    entries: CapEntry[];
  } | null;
}

interface PairInfo {
  code: string;
  expiresAt: number;
  reachable: boolean;
  bind: string;
  commands: { installAndJoin: string; join: string; perUrl: { type: string; command: string }[] };
  qrText: string;
}

/** Capabilities worth a chip on the map (the rest stay in the detail list). */
const KEY_CAPS = ["gpu.nvidia", "image.comfyui", "video.h3", "video.ffmpeg", "voice.tts", "voice.stt", "llm.ollama", "browser.chrome", "coder.claude", "coder.codex", "coder.opencode", "coder.gemini"];
const SHORT: Record<string, string> = {
  "gpu.nvidia": "GPU",
  "image.comfyui": "ComfyUI",
  "video.h3": "H3 video",
  "video.ffmpeg": "FFmpeg",
  "voice.tts": "TTS",
  "voice.stt": "STT",
  "llm.ollama": "Ollama",
  "browser.chrome": "Browser",
  "coder.claude": "Claude",
  "coder.codex": "Codex",
  "coder.opencode": "OpenCode",
  "coder.gemini": "Gemini",
};

function ago(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

@customElement("mesh-devices-dock")
export class MeshDevicesDock extends LitElement {
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @property({ type: Boolean, reflect: true }) mobile = false;
  @state() private rows: DeviceRow[] = [];
  @state() private open = false;
  @state() private selected: string | null = null;
  @state() private loaded = false;
  @state() private error: string | null = null;
  @state() private pair: PairInfo | null = null;
  @state() private pairBusy = false;
  @state() private copied = false;
  private timer?: ReturnType<typeof setInterval>;
  private unsub?: () => void;
  private refreshQueued?: ReturnType<typeof setTimeout>;

  static styles = css`
    :host {
      position: absolute;
      left: 14px;
      /* sit above the world-overlays mode picker (Burn / Activity / Failures),
         which owns bottom-left at 14px and is ~36px tall */
      bottom: 58px;
      z-index: 5;
      font-family: inherit;
      color: var(--text, #e8e6e3);
      pointer-events: none;
      max-width: calc(100% - 20px);
    }
    .pill,
    .panel {
      pointer-events: auto;
      border: 1px solid color-mix(in srgb, var(--g-primary, #d4af37) 28%, transparent);
      background: color-mix(in srgb, #0b0b0d 80%, transparent);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      border-radius: 10px;
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
    }
    .pill {
      all: unset;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 7px 12px;
      cursor: pointer;
      border: 1px solid color-mix(in srgb, var(--g-primary, #d4af37) 28%, transparent);
      background: color-mix(in srgb, #0b0b0d 80%, transparent);
      backdrop-filter: blur(10px);
      border-radius: 10px;
      color: var(--g-primary, #d4af37);
      font-size: 10.5px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      font-weight: 600;
      min-height: 20px;
    }
    .pill:focus-visible,
    button:focus-visible {
      outline: 2px solid var(--g-primary, #d4af37);
      outline-offset: 2px;
    }
    .dots {
      display: inline-flex;
      gap: 3px;
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #3ddc97;
      box-shadow: 0 0 8px #3ddc9799;
      flex: none;
    }
    .dot.off {
      background: #6b6b70;
      box-shadow: none;
    }
    .dot.stale {
      background: #e0b84a;
      box-shadow: 0 0 6px #e0b84a88;
    }
    .muted {
      color: var(--muted, #9a9aa0);
      letter-spacing: 0.04em;
      text-transform: none;
      font-weight: 500;
    }
    .panel {
      width: 360px;
      max-width: 100%;
      max-height: min(70vh, 620px);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      margin-bottom: 8px;
    }
    /* Phone: clear the bottom activity toolbar (~80px) and keep a right
       gutter for the floating hand-control button; stay under the top HUD. */
    :host([mobile]) {
      left: 8px;
      right: 62px;
      bottom: 98px;
    }
    :host([mobile]) .panel {
      width: auto;
      max-height: min(52vh, calc(100dvh - 330px));
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px 8px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    }
    header h3 {
      margin: 0;
      font-size: 11px;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      color: var(--g-primary, #d4af37);
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    button {
      all: unset;
      cursor: pointer;
      padding: 5px 9px;
      border-radius: 7px;
      font-size: 11px;
      color: var(--g-primary, #d4af37);
      border: 1px solid color-mix(in srgb, var(--g-primary, #d4af37) 30%, transparent);
      min-height: 18px;
      display: inline-flex;
      align-items: center;
    }
    button.ghost {
      border-color: transparent;
      color: var(--muted, #9a9aa0);
    }
    .list {
      overflow: auto;
      padding: 6px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .dev {
      border: 1px solid rgba(255, 255, 255, 0.07);
      border-radius: 9px;
      padding: 9px 10px;
      background: rgba(255, 255, 255, 0.02);
      cursor: pointer;
    }
    .dev[data-off] {
      opacity: 0.5;
      filter: grayscale(0.85);
      border-style: dashed;
    }
    .dev[aria-expanded="true"] {
      border-color: color-mix(in srgb, var(--g-primary, #d4af37) 35%, transparent);
    }
    .row1 {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .name {
      font-weight: 600;
      font-size: 12.5px;
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tag {
      font-size: 9.5px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--muted, #9a9aa0);
    }
    .tag.off {
      color: #e57373;
    }
    .meters {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
      margin: 8px 0 6px;
    }
    .meter span {
      display: block;
      font-size: 9.5px;
      color: var(--muted, #9a9aa0);
      margin-bottom: 3px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .bar {
      height: 4px;
      border-radius: 3px;
      background: rgba(255, 255, 255, 0.08);
      overflow: hidden;
    }
    .bar i {
      display: block;
      height: 100%;
      background: linear-gradient(90deg, var(--g-primary, #d4af37), #f2d98a);
    }
    .bar i.hot {
      background: linear-gradient(90deg, #e57373, #ffab91);
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
    }
    .chip {
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: var(--muted, #9a9aa0);
      white-space: nowrap;
    }
    .chip.ready {
      color: #3ddc97;
      border-color: #3ddc9755;
      background: #3ddc9714;
    }
    .chip.installed,
    .chip.configured {
      color: #e0b84a;
      border-color: #e0b84a55;
    }
    .chip.missing,
    .chip.error {
      opacity: 0.55;
      text-decoration: line-through;
    }
    .tasks {
      margin-top: 6px;
      font-size: 11px;
      color: var(--text, #e8e6e3);
    }
    .tasks div {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .detail {
      margin-top: 8px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      padding-top: 6px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 11px;
    }
    .cap {
      display: grid;
      grid-template-columns: 14px 1fr;
      gap: 6px;
      align-items: start;
    }
    .cap small {
      display: block;
      color: var(--muted, #9a9aa0);
      font-size: 10px;
      word-break: break-word;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10.5px;
      background: rgba(255, 255, 255, 0.05);
      padding: 1px 4px;
      border-radius: 4px;
      word-break: break-all;
    }
    .pairbox {
      padding: 10px 12px 12px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      display: grid;
      gap: 8px;
      font-size: 11px;
    }
    .code {
      font-size: 22px;
      letter-spacing: 0.18em;
      font-weight: 700;
      color: var(--g-primary, #d4af37);
      text-align: center;
    }
    .qr {
      justify-self: center;
      width: 132px;
      height: 132px;
      background: #fff;
      border-radius: 8px;
      padding: 4px;
    }
    .qr svg {
      width: 100%;
      height: 100%;
    }
    .warn {
      color: #e0b84a;
    }
    .empty {
      padding: 14px;
      font-size: 11.5px;
      color: var(--muted, #9a9aa0);
    }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    this.timer = setInterval(() => void this.refresh(), 10_000);
    void this.refresh();
    this.attach();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    clearInterval(this.timer);
    clearTimeout(this.refreshQueued);
    this.unsub?.();
    this.unsub = undefined;
  }

  protected updated(changed: Map<string, unknown>): void {
    if (changed.has("client")) {
      this.unsub?.();
      this.unsub = undefined;
      this.attach();
      void this.refresh();
    }
  }

  private attach(): void {
    if (!this.client || this.unsub) return;
    this.unsub = this.client.subscribe((evt: GatewayEventFrame) => {
      const e = evt.event ?? "";
      if (e === "federation.capabilities.updated" || e === "federation.work" || e.startsWith("node.") || e === "federation.nodes.updated") {
        clearTimeout(this.refreshQueued);
        this.refreshQueued = setTimeout(() => void this.refresh(), 400);
      }
    });
  }

  private async refresh(): Promise<void> {
    if (!this.client) return;
    try {
      const res = (await this.client.request("federation.capabilities.registry", {})) as { rows?: DeviceRow[] };
      const rows = Array.isArray(res?.rows) ? res.rows : [];
      rows.sort((a, b) => Number(b.isLocal) - Number(a.isLocal) || Number(b.online) - Number(a.online) || a.nodeName.localeCompare(b.nodeName));
      this.rows = rows;
      this.error = null;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.loaded = true;
  }

  private async makeCode(): Promise<void> {
    if (!this.client || this.pairBusy) return;
    this.pairBusy = true;
    try {
      this.pair = (await this.client.request("federation.pair.create", { label: "new device" })) as PairInfo;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    this.pairBusy = false;
  }

  private async copy(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.copied = true;
      setTimeout(() => (this.copied = false), 1500);
    } catch {
      /* clipboard blocked: the command stays selectable */
    }
  }

  private meter(label: string, pct: number | undefined) {
    const v = Math.max(0, Math.min(100, Math.round(pct ?? 0)));
    return html`<div class="meter"><span>${label} ${pct == null ? "—" : `${v}%`}</span><div class="bar"><i class=${v >= 85 ? "hot" : ""} style="width:${v}%"></i></div></div>`;
  }

  private renderDevice(d: DeviceRow) {
    const r = d.report;
    const expanded = this.selected === d.nodeId;
    const entries = r?.entries ?? [];
    const chips = KEY_CAPS.map((id) => entries.find((e) => e.id === id)).filter((e): e is CapEntry => !!e && e.status !== "missing");
    const missingCount = entries.filter((e) => e.status !== "ready").length;
    const gpu = r?.gpus?.[0];
    const vramPct = gpu ? 100 - (gpu.vramFreeMB / Math.max(1, gpu.vramMB)) * 100 : undefined;
    return html`<div
      class="dev"
      role="button"
      tabindex="0"
      aria-expanded=${expanded ? "true" : "false"}
      data-node=${d.nodeId}
      ?data-off=${!d.online}
      @click=${() => (this.selected = expanded ? null : d.nodeId)}
      @keydown=${(e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && (this.selected = expanded ? null : d.nodeId)}
    >
      <div class="row1">
        <span class="dot ${!d.online ? "off" : d.stale ? "stale" : ""}"></span>
        <span class="name" title=${d.nodeName}>${d.nodeName}</span>
        <span class="tag ${d.online ? "" : "off"}">${d.isLocal ? "master" : d.online ? "satellite" : "offline"}</span>
      </div>
      ${r
        ? html`<div class="meters">
            ${this.meter("CPU", r.cpu.loadPct)} ${this.meter("RAM", r.memory.usedPct)}
            ${gpu ? this.meter("VRAM", vramPct) : this.meter(`Disk ${r.disk ? `${r.disk.freeGB}G free` : ""}`, r.disk?.usedPct)}
          </div>`
        : html`<div class="tasks muted">Capabilities not probed yet</div>`}
      <div class="chips">
        ${chips.map((c) => html`<span class="chip ${c.status}" title=${`${c.label}: ${c.status}${c.detail ? ` — ${c.detail}` : ""}`}>${SHORT[c.id] ?? c.id}${c.status === "ready" ? "" : " ◐"}</span>`)}
        ${missingCount ? html`<span class="chip" title="Tap for setup steps">${missingCount} to set up</span>` : nothing}
      </div>
      <div class="tasks">
        ${d.tasks.length
          ? d.tasks.map((t) => html`<div>▸ ${t.title} <span class="muted">${t.state}</span></div>`)
          : html`<span class="muted">${d.online ? "idle" : `last seen ${ago(Date.now() - d.receivedAt)}`}</span>`}
      </div>
      ${expanded && r
        ? html`<div class="detail" @click=${(e: Event) => e.stopPropagation()}>
            <div class="muted">${r.platform} · ${r.cpu.cores} cores · ${Math.round(r.memory.totalMB / 1024)} GB RAM${gpu ? ` · ${gpu.name}` : ""} · probed ${ago(d.ageMs)}${d.stale ? " (stale)" : ""}</div>
            ${entries.map(
              (e) => html`<div class="cap">
                <span>${e.status === "ready" ? "✔" : e.status === "missing" ? "✖" : "◐"}</span>
                <div>
                  ${e.label} <span class="muted">${e.status}</span>
                  ${e.status !== "ready" && e.setup
                    ? html`<small>${e.setup.summary}: ${e.setup.steps.map((s) => html`<code>${s}</code> `)}</small>`
                    : e.detail
                      ? html`<small>${e.detail}</small>`
                      : nothing}
                </div>
              </div>`,
            )}
          </div>`
        : nothing}
    </div>`;
  }

  private renderPair() {
    const p = this.pair;
    if (!p) return nothing;
    return html`<div class="pairbox" data-testid="pairbox">
      <div class="muted">On the new device run (code works once, expires ${new Date(p.expiresAt).toLocaleTimeString()}):</div>
      <div class="code">${p.code}</div>
      <code>${p.commands.installAndJoin}</code>
      ${p.reachable ? nothing : html`<div class="warn">This master only listens on loopback (gateway.bind=${p.bind}). Set it to tailnet or lan first.</div>`}
      <div class="qr" aria-label="QR of the join command">${unsafeSVG(renderQrSvg(p.commands.join, { cell: 3, pad: 2 }))}</div>
      <div style="display:flex;gap:6px;justify-content:center">
        <button @click=${() => this.copy(p.commands.installAndJoin)}>${this.copied ? "Copied" : "Copy command"}</button>
        <button class="ghost" @click=${() => (this.pair = null)}>Done</button>
      </div>
    </div>`;
  }

  render() {
    const online = this.rows.filter((r) => r.online).length;
    const offline = this.rows.length - online;
    const running = this.rows.reduce((n, r) => n + (r.runningTasks || 0), 0);
    if (!this.open) {
      return html`<button class="pill" data-testid="mesh-devices-pill" aria-expanded="false" @click=${() => (this.open = true)} title="Devices on this mesh">
        <span class="dots">${this.rows.slice(0, 6).map((r) => html`<span class="dot ${r.online ? (r.stale ? "stale" : "") : "off"}"></span>`)}</span>
        Devices ${this.loaded ? this.rows.length : "…"}
        ${offline ? html`<span class="muted">· ${offline} offline</span>` : nothing}
        ${running ? html`<span class="muted">· ${running} task${running === 1 ? "" : "s"}</span>` : nothing}
      </button>`;
    }
    return html`<div class="panel" data-testid="mesh-devices-panel">
      <header>
        <h3 title=${`${online} online, ${offline} offline`}>Devices · ${online} on${offline ? ` · ${offline} off` : ""}</h3>
        <button data-testid="add-device" @click=${() => this.makeCode()} ?disabled=${this.pairBusy}>${this.pairBusy ? "…" : "+ Add device"}</button>
        <button class="ghost" aria-label="Close devices" @click=${() => (this.open = false)}>✕</button>
      </header>
      ${this.renderPair()}
      <div class="list">
        ${this.error && !this.rows.length ? html`<div class="empty">Device registry unavailable: ${this.error}</div>` : nothing}
        ${this.loaded && !this.rows.length && !this.error ? html`<div class="empty">Only this device so far. Use “Add device” to connect a laptop or PC.</div>` : nothing}
        ${this.rows.map((r) => this.renderDevice(r))}
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "mesh-devices-dock": MeshDevicesDock;
  }
}
