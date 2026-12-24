/**
 * Topbar GPU-mode quick toggle + the "Low-VRAM mode (local LLM running)" chip.
 *
 *   auto + local LLM  → gold chip "Low-VRAM · <runtime>"  [Use full effects]
 *   auto + overridden → muted chip "Full effects · <runtime>" [Back to low-VRAM]
 *   low / none chosen → chip "Low-VRAM" / "No-VRAM" (click → menu)
 *   auto, nothing running → a small GPU glyph button (click → menu)
 *
 * Ctrl/Cmd+Shift+G cycles auto → low → none → full. No blur, no animation:
 * this element must never cost GPU memory itself.
 */

import { LitElement, css, html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import "./gpu-clear-card";
import {
  GPU_MODE_PREFS,
  describeLocalLlm,
  getGpuModeState,
  onGpuModeChange,
  overrideAutoGpuMode,
  setGpuModePref,
  type GpuModePref,
  type GpuModeState,
} from "../perf/gpu-mode";

export const GPU_MODE_LABELS: Record<GpuModePref, { label: string; hint: string }> = {
  auto: { label: "Auto", hint: "Low-VRAM while a local LLM is on the GPU, full otherwise" },
  full: { label: "Full", hint: "Every effect: WebGL backgrounds, live 3D map, glass blur" },
  low: { label: "Low-VRAM", hint: "Static backgrounds and map, no blur, capped animation" },
  none: { label: "No-VRAM", hint: "Low + no WebGL at all — about what a plain page uses" },
};

const CYCLE: GpuModePref[] = ["auto", "low", "none", "full"];
let hotkeyBound = false;

function bindHotkey(): void {
  if (hotkeyBound || typeof window === "undefined") return;
  hotkeyBound = true;
  window.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || (e.key !== "G" && e.key !== "g")) return;
    e.preventDefault();
    const cur = getGpuModeState().pref;
    setGpuModePref(CYCLE[(CYCLE.indexOf(cur) + 1) % CYCLE.length]!);
  });
}

@customElement("gpu-mode-chip")
export class GpuModeChip extends LitElement {
  /** Sidebar placement: shorter labels, menu opens upward. */
  @property({ type: Boolean, reflect: true }) compact = false;
  @state() private s: GpuModeState = getGpuModeState();
  @state() private open = false;
  private off: (() => void) | null = null;

  static override styles = css`
    :host {
      position: relative;
      display: inline-flex;
      align-items: center;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 26px;
      padding: 0 4px 0 10px;
      border: 1px solid rgba(212, 175, 55, 0.4);
      border-radius: 999px;
      background: rgba(14, 13, 11, 0.92);
      color: #f4f1ea;
      font: inherit;
      font-size: 11.5px;
      white-space: nowrap;
      cursor: pointer;
    }
    .chip--quiet {
      padding: 0 9px;
      border-color: rgba(212, 175, 55, 0.28);
      color: rgba(212, 175, 55, 0.85);
      font-weight: 600;
      letter-spacing: 0.04em;
    }
    .chip--quiet:hover {
      color: #d4af37;
      border-color: rgba(212, 175, 55, 0.45);
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #d4af37;
      flex: none;
    }
    .dot--off {
      background: rgba(244, 241, 234, 0.35);
    }
    .lbl {
      color: #d4af37;
      font-weight: 700;
    }
    .sub {
      color: rgba(244, 241, 234, 0.66);
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .act {
      padding: 2px 8px;
      border: 1px solid rgba(212, 175, 55, 0.55);
      border-radius: 999px;
      background: transparent;
      color: #d4af37;
      font: inherit;
      font-size: 11px;
      font-weight: 700;
      cursor: pointer;
    }
    .act:hover {
      background: #d4af37;
      color: #0b0b0d;
    }
    .menu {
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      z-index: 1000;
      width: min(340px, 92vw);
      max-height: 80vh;
      overflow-y: auto;
      padding: 6px;
      border: 1px solid rgba(212, 175, 55, 0.35);
      border-radius: 12px;
      background: #0e0d0b;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
    }
    .menu h4 {
      margin: 4px 8px 6px;
      font-size: 10.5px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: rgba(244, 241, 234, 0.55);
    }
    .opt {
      display: grid;
      grid-template-columns: 14px 1fr;
      gap: 2px 8px;
      width: 100%;
      padding: 7px 8px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: #f4f1ea;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .opt:hover {
      background: rgba(212, 175, 55, 0.1);
    }
    .opt b {
      font-size: 12.5px;
    }
    .opt small {
      grid-column: 2;
      color: rgba(244, 241, 234, 0.55);
      font-size: 11px;
      line-height: 1.35;
    }
    .opt .tick {
      color: #d4af37;
      font-weight: 700;
    }
    :host([compact]) .menu {
      top: auto;
      bottom: calc(100% + 6px);
      right: auto;
      left: 0;
      width: 260px;
    }
    :host([compact]) .sub {
      display: none;
    }
    :host([compact]) .chip {
      height: 30px;
      max-width: 100%;
      overflow: hidden;
    }
    /* Translated labels ("Baja VRAM · Usar completo") are longer than English:
       in the narrow sidebar footer the chip shrinks and ellipsizes instead of
       covering the Settings link next to it. */
    :host([compact]) {
      min-width: 0;
      max-width: 62%;
    }
    :host([compact]) .lbl,
    :host([compact]) .act {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .foot {
      margin: 6px 8px 2px;
      font-size: 11px;
      color: rgba(244, 241, 234, 0.5);
    }
  `;

  override connectedCallback(): void {
    super.connectedCallback();
    bindHotkey();
    // One floating Clear GPU card for the whole app, in <body> (a transformed ancestor would mis-anchor it).
    if (!document.querySelector("gpu-clear-host")) document.body.appendChild(document.createElement("gpu-clear-host"));
    this.s = getGpuModeState();
    this.off = onGpuModeChange((s) => (this.s = s));
    document.addEventListener("pointerdown", this.onDocDown, true);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    this.off = null;
    document.removeEventListener("pointerdown", this.onDocDown, true);
  }

  private readonly onDocDown = (e: Event): void => {
    if (this.open && !e.composedPath().includes(this)) this.open = false;
  };

  private pick(p: GpuModePref): void {
    setGpuModePref(p);
    this.open = false;
  }

  private renderMenu() {
    const s = this.s;
    return html`<div class="menu" role="menu" aria-label="GPU mode">
      <h4>GPU mode</h4>
      ${GPU_MODE_PREFS.map(
        (p) => html`<button class="opt" role="menuitemradio" aria-checked=${s.pref === p ? "true" : "false"}
          data-gpu-pref=${p} @click=${() => this.pick(p)}>
          <span class="tick">${s.pref === p ? "✓" : ""}</span><b>${GPU_MODE_LABELS[p].label}</b>
          <small>${GPU_MODE_LABELS[p].hint}</small>
        </button>`,
      )}
      <gpu-clear-card variant="popover"></gpu-clear-card>
      <div class="foot">Now: ${s.mode === "full" ? "full effects" : s.mode === "low" ? "low-VRAM" : "no-VRAM"}${s.localLlm?.active ? ` · ${describeLocalLlm(s.localLlm)} running` : ""} · Ctrl+Shift+G cycles</div>
    </div>`;
  }

  override render() {
    const s = this.s;
    const llm = s.localLlm?.active ? describeLocalLlm(s.localLlm) : "";
    const toggle = () => (this.open = !this.open);
    let chip;
    if (s.reason === "local-llm") {
      chip = html`<span class="chip" data-gpu-chip="local-llm" title="Low-VRAM mode while ${llm} uses the GPU — click for options" @click=${toggle}>
        <span class="dot"></span><span class="lbl">Low-VRAM</span><span class="sub">local LLM running</span>
        <button class="act" title="Use full effects until the local model stops"
          @click=${(e: Event) => {
            e.stopPropagation();
            overrideAutoGpuMode("full");
          }}>Use full</button>
      </span>`;
    } else if (s.reason === "override") {
      chip = html`<span class="chip chip--quiet" data-gpu-chip="override" title="Full effects although ${llm} is using the GPU" @click=${toggle}>
        <span class="dot dot--off"></span><span class="sub">Full · local LLM running</span>
        <button class="act" @click=${(e: Event) => {
          e.stopPropagation();
          overrideAutoGpuMode(null);
        }}>Low-VRAM</button>
      </span>`;
    } else if (s.mode !== "full") {
      chip = html`<button class="chip" data-gpu-chip=${s.mode} title="GPU mode: ${GPU_MODE_LABELS[s.pref].label} — click to change" @click=${toggle}>
        <span class="dot"></span><span class="lbl">${s.mode === "none" ? "No-VRAM" : "Low-VRAM"}</span>${s.reason === "device" ? html`<span class="sub">light device</span>` : nothing}
      </button>`;
    } else {
      chip = html`<button class="chip chip--quiet" data-gpu-chip="full" aria-label="GPU mode" title="GPU mode: ${GPU_MODE_LABELS[s.pref].label} (full effects) — click to change" @click=${toggle}>
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
          <rect x="3" y="3" width="10" height="10" rx="1.5"/><rect x="6" y="6" width="4" height="4"/>
          <path d="M6 1v2M10 1v2M6 13v2M10 13v2M1 6h2M1 10h2M13 6h2M13 10h2"/>
        </svg><span>GPU</span>
      </button>`;
    }
    return html`${chip}${this.open ? this.renderMenu() : nothing}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "gpu-mode-chip": GpuModeChip;
  }
}
