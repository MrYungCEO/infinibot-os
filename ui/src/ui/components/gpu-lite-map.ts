/**
 * Low-VRAM world map — a static SVG render of the same isometric station the
 * PIXI engine draws (MeshWorldModel.layout(): sectors, plugin rooms, agents,
 * conduits), used by <agency-world-viz> when the GPU mode is `low` or `none`.
 *
 * Zero WebGL, zero canvas, no animation, no filters: a plain vector document
 * the browser rasterises once. It re-renders only when the world data changes
 * (throttled by the host), so it costs next to nothing to keep on screen.
 */

import { html, svg, css, nothing, type TemplateResult } from "lit";
import { ref } from "lit/directives/ref.js";
import type { MeshWorldLayout, PlacedAgent, WorldZone } from "../views/agent-ops/mesh-world-model";
import type { GpuModeState } from "../perf/gpu-mode";
import { describeLocalLlm } from "../perf/gpu-mode";

/** Tile → screen (classic 2:1 isometric). */
const TW = 32;
const TH = 16;
const iso = (c: number, r: number) => ({ x: (c - r) * (TW / 2), y: (c + r) * (TH / 2) });

const hex = (n: number) => `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;

const STATE_COLOR: Record<PlacedAgent["state"], string> = {
  working: "#f5c542",
  waiting: "#e8a33c",
  idle: "#9a927f",
  error: "#e5534b",
  done: "#5fbf77",
};

function zonePath(z: WorldZone): string {
  const a = iso(z.c, z.r);
  const b = iso(z.c + z.w, z.r);
  const c = iso(z.c + z.w, z.r + z.h);
  const d = iso(z.c, z.r + z.h);
  return `M${a.x},${a.y} L${b.x},${b.y} L${c.x},${c.y} L${d.x},${d.y} Z`;
}

function short(s: string, n = 18): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export type LiteMapOptions = {
  gpu: GpuModeState;
  counts: { agents: number; working: number; nodes: number; plugins: number };
  /** Dashboard band: compact (no legend). */
  compact?: boolean;
  onUseFull: () => void;
  onAgentClick?: (key: string) => void;
};

/** Phones: the map is wider than the screen — start centred, then pan freely. */
const centred = new WeakSet<Element>();
function centerOnce(el: Element | undefined): void {
  if (!el || centred.has(el)) return;
  requestAnimationFrame(() => {
    const pan = el as HTMLElement;
    if (pan.scrollWidth > pan.clientWidth) {
      pan.scrollLeft = (pan.scrollWidth - pan.clientWidth) / 2;
      centred.add(el);
    }
  });
}

export function renderGpuLiteMap(layout: MeshWorldLayout, opts: LiteMapOptions): TemplateResult {
  const { minC, minR, maxC, maxR } = layout.bounds;
  // Bounds in screen space (corners of the tile rect).
  const pts = [iso(minC, minR), iso(maxC, minR), iso(maxC, maxR), iso(minC, maxR)];
  const pad = 40;
  const x0 = Math.min(...pts.map((p) => p.x)) - pad;
  const x1 = Math.max(...pts.map((p) => p.x)) + pad;
  const y0 = Math.min(...pts.map((p) => p.y)) - pad;
  const y1 = Math.max(...pts.map((p) => p.y)) + pad;
  const vb = `${x0} ${y0} ${Math.max(1, x1 - x0)} ${Math.max(1, y1 - y0)}`;

  // Floor grid every 4 tiles across the whole station.
  const grid: TemplateResult[] = [];
  for (let c = Math.floor(minC / 4) * 4; c <= maxC; c += 4) {
    const a = iso(c, minR);
    const b = iso(c, maxR);
    grid.push(svg`<line x1=${a.x} y1=${a.y} x2=${b.x} y2=${b.y} />`);
  }
  for (let r = Math.floor(minR / 4) * 4; r <= maxR; r += 4) {
    const a = iso(minC, r);
    const b = iso(maxC, r);
    grid.push(svg`<line x1=${a.x} y1=${a.y} x2=${b.x} y2=${b.y} />`);
  }

  const zones = [...layout.zones].sort((a, b) => a.c + a.r - (b.c + b.r));
  const agents = [...layout.agents].sort((a, b) => a.c + a.r - (b.c + b.r));
  const reason =
    opts.gpu.reason === "local-llm"
      ? `${describeLocalLlm(opts.gpu.localLlm)} is using the GPU`
      : opts.gpu.mode === "none"
        ? "No-VRAM mode"
        : "Low-VRAM mode";

  return html`
    <div class="lite-map" data-gpu-lite=${opts.gpu.mode}>
      <div class="lite-map__pan" ${ref(centerOnce)}>
      <svg class="lite-map__svg" viewBox=${vb} preserveAspectRatio="xMidYMid meet" role="img"
        aria-label=${`Agent world map (static): ${opts.counts.agents} agents, ${opts.counts.working} working`}>
        <g class="lite-grid">${grid}</g>
        <g class="lite-links">
          ${layout.links.map((l) => {
            const a = iso(l.from.c, l.from.r);
            const b = iso(l.to.c, l.to.r);
            return svg`<line class=${l.kind} x1=${a.x} y1=${a.y} x2=${b.x} y2=${b.y} />`;
          })}
        </g>
        <g class="lite-zones">
          ${zones.map((z) => {
            const ctr = iso(z.c + z.w / 2, z.r + z.h / 2);
            const accent = hex(z.accent);
            const busy = z.busy > 0;
            return svg`<g class="zone zone--${z.kind} ${busy ? "is-busy" : ""}">
              <path d=${zonePath(z)} style=${`--zone-accent:${accent}`} />
              <text x=${ctr.x} y=${ctr.y - 2} class="zone__name">${short(z.name.toUpperCase(), 22)}</text>
              ${z.occupants > 0
                ? svg`<text x=${ctr.x} y=${ctr.y + 11} class="zone__count">${z.occupants} agent${z.occupants === 1 ? "" : "s"}${busy ? ` · ${z.busy} busy` : ""}</text>`
                : nothing}
            </g>`;
          })}
        </g>
        <g class="lite-agents">
          ${agents.map((p) => {
            const at = iso(p.c, p.r);
            const color = STATE_COLOR[p.state] ?? STATE_COLOR.idle;
            const label = short(p.agent.label || p.agent.agentId || p.key, 16);
            return svg`<g class="agent" transform=${`translate(${at.x},${at.y})`}
                @click=${() => opts.onAgentClick?.(p.key)}>
              <title>${p.agent.label} — ${p.state}${p.tool ? ` · ${p.tool.label}` : ""}</title>
              <path class="agent__pin" d="M0,-14 L6,-8 L0,-2 L-6,-8 Z" style=${`fill:${color}`} />
              <ellipse class="agent__base" cx="0" cy="0" rx="5" ry="2.5" />
              <text class="agent__label" x="0" y="-18">${label}</text>
            </g>`;
          })}
        </g>
      </svg>
      </div>
      <div class="lite-map__chip" role="status">
        <span class="lite-map__dot" aria-hidden="true"></span>
        <span class="lite-map__title">Static map</span>
        <span class="lite-map__why"><span class="lite-map__reason">${reason} · </span>${opts.counts.agents} agents, ${opts.counts.working} working</span>
        <button type="button" class="lite-map__btn" title="Turn the live isometric world back on"
          @click=${() => opts.onUseFull()}>Show live map</button>
      </div>
      ${opts.compact
        ? nothing
        : html`<div class="lite-map__legend" aria-hidden="true">
            ${(Object.keys(STATE_COLOR) as Array<PlacedAgent["state"]>).map(
              (k) => html`<span><i style=${`background:${STATE_COLOR[k]}`}></i>${k}</span>`,
            )}
          </div>`}
    </div>
  `;
}

export const gpuLiteMapStyles = css`
  .lite-map {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background:
      radial-gradient(ellipse 70% 55% at 50% 45%, rgba(212, 175, 55, 0.07), transparent 70%),
      linear-gradient(180deg, #0b0a08, #050506);
    color: #f4f1ea;
    font-family: inherit;
  }
  .lite-map__pan {
    position: absolute;
    inset: 0;
    overflow: hidden;
  }
  .lite-map__svg {
    display: block;
    width: 100%;
    height: 100%;
  }
  @media (max-width: 760px) {
    .lite-map__pan {
      overflow: auto;
      -webkit-overflow-scrolling: touch;
      scrollbar-width: none;
    }
    .lite-map__svg {
      width: 260%;
      min-width: 900px;
    }
    .lite-map .lite-map__legend {
      display: none;
    }
    /* Phones: keep the agent count readable; the reason lives in the sidebar chip. */
    .lite-map .lite-map__reason {
      display: none;
    }
    .lite-map .lite-map__chip {
      left: 10px;
      right: 10px;
      justify-content: space-between;
    }
  }
  .lite-grid line {
    stroke: rgba(212, 175, 55, 0.07);
    stroke-width: 0.6;
  }
  .lite-links line {
    stroke: rgba(212, 175, 55, 0.35);
    stroke-width: 1;
    stroke-dasharray: 3 3;
  }
  .lite-links line.federation {
    stroke: rgba(120, 180, 255, 0.4);
  }
  .zone path {
    fill: color-mix(in srgb, var(--zone-accent, #d4af37) 9%, #0d0c0a);
    stroke: color-mix(in srgb, var(--zone-accent, #d4af37) 55%, transparent);
    stroke-width: 1;
  }
  .zone--plugin path {
    stroke-dasharray: 4 2;
  }
  .zone.is-busy path {
    fill: color-mix(in srgb, var(--zone-accent, #d4af37) 18%, #0d0c0a);
    stroke-width: 1.6;
  }
  .zone__name {
    fill: rgba(244, 241, 234, 0.78);
    font-size: 7.5px;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-anchor: middle;
  }
  .zone__count {
    fill: #d4af37;
    font-size: 6.5px;
    text-anchor: middle;
  }
  .agent {
    cursor: pointer;
  }
  .agent__pin {
    stroke: #0b0a08;
    stroke-width: 0.8;
  }
  .agent__base {
    fill: rgba(0, 0, 0, 0.55);
  }
  .agent__label {
    fill: #f4f1ea;
    font-size: 7px;
    font-weight: 600;
    text-anchor: middle;
    paint-order: stroke;
    stroke: #0b0a08;
    stroke-width: 2px;
  }
  .lite-map__chip {
    position: absolute;
    right: 12px;
    bottom: 12px;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: calc(100% - 24px);
    padding: 6px 8px 6px 12px;
    border: 1px solid rgba(212, 175, 55, 0.35);
    border-radius: 999px;
    background: rgba(12, 11, 9, 0.94);
    font-size: 11.5px;
    z-index: 3;
  }
  .lite-map__dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #d4af37;
    flex: none;
  }
  .lite-map__title {
    color: #d4af37;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    font-size: 10.5px;
    flex: none;
  }
  .lite-map__why {
    color: rgba(244, 241, 234, 0.7);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lite-map__btn {
    flex: none;
    padding: 4px 10px;
    border: 1px solid rgba(212, 175, 55, 0.6);
    border-radius: 999px;
    background: transparent;
    color: #d4af37;
    font: inherit;
    font-size: 11px;
    font-weight: 700;
    cursor: pointer;
  }
  .lite-map__btn:hover {
    background: #d4af37;
    color: #0b0b0d;
  }
  .lite-map__legend {
    position: absolute;
    left: 12px;
    bottom: 14px;
    display: flex;
    gap: 10px;
    font-size: 11.5px;
    color: rgba(244, 241, 234, 0.75);
    text-transform: capitalize;
    z-index: 3;
  }
  .lite-map__legend i {
    display: inline-block;
    width: 7px;
    height: 7px;
    margin-right: 4px;
    transform: rotate(45deg);
  }
`;

// Slot for the host page's HUD (mesh page 2D/3D toggle) above the static map.
export const gpuLiteHudStyles = css`
  slot.lite-hud {
    position: absolute;
    top: 10px;
    left: 10px;
    z-index: 4;
    display: flex;
  }
`;
