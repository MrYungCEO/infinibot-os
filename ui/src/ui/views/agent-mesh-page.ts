/**
 * Agent Mesh page (/mesh) — the canonical isometric agent mesh, full-bleed.
 *
 * Composes <agency-world-viz> (the same element the Dashboard band and the
 * Voice HUD backdrop use) rather than forking it. Each <agency-world-viz>
 * owns its own ActivityMap engine, Pixi canvas and AgencyDataBridge — there
 * is no module-level singleton to share or fight over — and the element
 * already pauses its ticker when the document is hidden or its host leaves
 * the viewport (IntersectionObserver), and tears everything down on
 * disconnect, so leaving the tab releases the GPU context.
 *
 * Mounted WITHOUT `no-overlays`: this is a full surface, so it gets the
 * recently-completed pinboard, active-agents breakdown and in-engine zoom
 * controls, and it is the surface that publishes the camera for mobile.
 * Clicking an agent opens the global Agent Focus modal (window.openAgentFocus).
 *
 * 2D / 3D: a toggle in the HUD switches to the 3D world (<mesh-world-3d>),
 * remembered per device. 3D is lazy-loaded with three.js only when chosen and
 * renders the viz's own MeshWorldModel, so both views show the same live
 * world; the 2D engine pauses (data keeps flowing) while 3D is on screen.
 *
 * Office: a third mode (<office-3d-view>, views/office3d) renders the agents
 * as people in a customizable 3D office (rooms, furniture, day/night,
 * walk-through) bound to the same live MeshWorldModel. Deep link: /mesh?view=office.
 */
import { LitElement, css, html, nothing } from "lit";
import { isTabAvailable } from "../plugin-host.js";
import { isReducedGpu, onGpuModeChange } from "../perf/gpu-mode.js";
import { customElement, property, state } from "lit/decorators.js";
import "../components/agency-world-viz";
import "../components/mesh-demo/mesh-demo-layer.js";
import type { WorldSyncHost } from "../components/mesh-demo/mesh-demo-world-sync.js";
import "../components/mesh-devices-dock.js";
import type { AppViewState } from "../app-view-state.js";
import { getGatewayClient } from "../gateway-client.js";
import type { GatewayBrowserClient } from "../gateway.js";
import type { MeshWorldModel } from "./agent-ops/mesh-world-model.js";
import { icons } from "../icons.js";
import { CHARACTER_EDIT_EVENT, type CharacterEditTarget } from "./agent-ops/character-editor-bus.js";

let customizePanelChunk: Promise<unknown> | null = null;
/** Lazy chunk: the Customize map panel (+ its asset picker). */
function loadCustomizePanel(): Promise<unknown> {
  customizePanelChunk ??= import("./agent-ops/mesh-customize-panel.js").catch((err) => {
    customizePanelChunk = null;
    throw err;
  });
  return customizePanelChunk;
}

let characterEditorChunk: Promise<unknown> | null = null;
/** Lazy chunk: the CLI character editor (+ its three.js avatar preview). */
function loadCharacterEditor(): Promise<unknown> {
  characterEditorChunk ??= import("./agent-ops/mesh-character-editor.js").catch((err) => {
    characterEditorChunk = null;
    throw err;
  });
  return characterEditorChunk;
}

type WorldViz = HTMLElement & {
  zoomToFit?: () => void;
  setSuspended?: (on: boolean) => void;
  world?: MeshWorldModel;
  injectWorldEvents?: (events: never) => void;
  followAgent?: (sessionKey: string | null) => void;
};

type MeshView = "2d" | "3d" | "office";
/** Office during a simulated Director demo: no pinned (real) agents, only the running demo team. */
const NO_PINNED: string[] = [];

/** `/mesh?demo=sim|live`: force how Director demo agents show (default auto = real agents first). */
function demoForce(): "auto" | "sim" | "live" {
  try {
    const v = new URLSearchParams(window.location.search).get("demo");
    return v === "sim" || v === "live" ? v : "auto";
  } catch {
    return "auto";
  }
}
export const MESH_VIEW_KEY = "infinibot.mesh.view";

function readView(): MeshView {
  try {
    const q = new URLSearchParams(window.location.search).get("view");
    if (q === "office" || q === "3d" || q === "2d") return q;
    // Deep link into an agent (/mesh?agent=<id>&tab=chat|call|docs) opens the 3D world's agent dock.
    if (/[?&]agent=/.test(window.location.search)) return "3d";
    const v = localStorage.getItem(MESH_VIEW_KEY);
    return v === "3d" || v === "office" ? v : "2d";
  } catch {
    return "2d";
  }
}

type Mesh3DModule = typeof import("../components/mesh-world-3d/mesh-world-3d.js");
let mesh3dModule: Promise<Mesh3DModule> | null = null;
/** Lazy chunk: three.js + the 3D world. Only fetched when 3D is chosen. */
export function loadMesh3D(): Promise<Mesh3DModule> {
  mesh3dModule ??= import("../components/mesh-world-3d/mesh-world-3d.js").catch((err) => {
    mesh3dModule = null;
    throw err;
  });
  return mesh3dModule;
}

type OfficeModule = typeof import("./office3d/office-3d-view.js");
let officeModule: Promise<OfficeModule> | null = null;
/** Lazy chunk: three.js + the Agent Office engine. Only fetched when Office is chosen. */
export function loadOffice3D(): Promise<OfficeModule> {
  officeModule ??= import("./office3d/office-3d-view.js").catch((err) => {
    officeModule = null;
    throw err;
  });
  return officeModule;
}

@customElement("agent-mesh-page")
export class AgentMeshPage extends LitElement {
  @property({ attribute: false }) state: AppViewState | null = null;
  @property({ attribute: false }) client: GatewayBrowserClient | null = null;
  @state() private view: MeshView = readView();
  @state() private mod3d: Mesh3DModule | null = null;
  @state() private modOffice: OfficeModule | null = null;
  @state() private notice: string | null = null;
  /** "Customize map" side panel open (2D map only). */
  @state() private customizing = false;
  @state() private customizeReady = false;
  /** CLI character editor target (open while set). */
  @state() private charTarget: CharacterEditTarget | null = null;
  @state() private charReady = false;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private mobileMql: MediaQueryList | null = null;
  @state() private mobile = false;
  /** GPU mode low/none: the 3D (three.js) world is off; the 2D map is static. */
  @state() private gpuReduced = isReducedGpu();
  private gpuModeOff: (() => void) | null = null;

  static override styles = css`
    :host {
      position: relative;
      display: block;
      width: 100%;
      height: 100%;
      min-height: 0;
      overflow: hidden;
      contain: strict;
    }
    agency-world-viz {
      position: absolute;
      inset: 0;
      display: block;
      width: 100%;
      height: 100%;
      /* Own stacking context: the viz's high z-index overlays stay inside it,
         so the 3D view and its floating HUD can sit above it. */
      z-index: 0;
      isolation: isolate;
    }
    /* 3D on screen: the 2D map stays mounted (paused, still fed) so toggling
       back is instant and pixel-identical to before. */
    agency-world-viz.is-hidden {
      visibility: hidden;
      pointer-events: none;
    }
    office-3d-view {
      position: absolute;
      inset: 0;
      z-index: 2;
    }
    mesh-world-3d {
      position: absolute;
      inset: 0;
      z-index: 2;
    }
    /* Demo puppets (mesh.demo.*): above both views, below the HUD. */
    mesh-demo-layer {
      z-index: 4;
    }
    .mesh-hud--float {
      position: absolute;
      top: 10px;
      left: 10px;
      z-index: 6;
    }
    /* Office mode: the office has its own top-left / top-right bars — centre the view switch. */
    /* The office's agent control modal covers the view: its header owns the top edge. */
    office-3d-view[control-open] + .mesh-hud--office {
      display: none;
    }
    .mesh-hud--office .mesh-hud--float {
      left: 50%;
      transform: translateX(-50%);
      z-index: 9;
    }
    @media (max-width: 720px) {
      .mesh-hud--office .mesh-hud--float {
        left: 8px;
        transform: none;
      }
    }
    .seg {
      display: inline-flex;
      padding: 2px;
      gap: 2px;
      border-radius: 7px;
      background: color-mix(in srgb, var(--g-primary, #d4af37) 10%, transparent);
    }
    .seg button {
      padding: 3px 9px;
      font-weight: 700;
    }
    .seg button[aria-pressed="true"] {
      background: var(--g-primary, #d4af37);
      color: #0b0b0d;
    }
    .loading3d,
    .notice {
      position: absolute;
      left: 50%;
      top: 50%;
      transform: translate(-50%, -50%);
      z-index: 7;
      padding: 10px 16px;
      border: 1px solid color-mix(in srgb, var(--g-primary, #d4af37) 30%, transparent);
      border-radius: 10px;
      background: color-mix(in srgb, #0b0b0d 82%, transparent);
      color: var(--g-primary, #d4af37);
      font-size: 12px;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .notice {
      top: auto;
      bottom: 60px;
      transform: translateX(-50%);
      color: var(--text, #e8e6e3);
    }
    /* Projected into the viz's top-left HUD toolbar row (slot="hud-toolbar"),
       so it stacks with Broadcast / Auto-focus / Spread instead of floating
       over them at narrow widths. */
    .mesh-hud {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 2px 3px 2px 10px;
      border: 1px solid color-mix(in srgb, var(--g-primary, #d4af37) 28%, transparent);
      border-radius: 8px;
      background: color-mix(in srgb, #0b0b0d 72%, transparent);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      color: var(--g-primary, #d4af37);
      font-size: 10.5px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      pointer-events: auto;
    }
    .mesh-hud__title {
      font-weight: 600;
      white-space: nowrap;
    }
    .mesh-hud__dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
      box-shadow: 0 0 8px currentColor;
    }
    .mesh-hud__dot.is-off {
      background: var(--muted, #777);
      box-shadow: none;
    }
    button {
      all: unset;
      cursor: pointer;
      padding: 4px 8px;
      border-radius: 6px;
      color: var(--text, #e8e6e3);
      letter-spacing: 0.08em;
      white-space: nowrap;
    }
    button:hover,
    button:focus-visible {
      background: color-mix(in srgb, var(--g-primary, #d4af37) 16%, transparent);
      color: var(--g-primary, #d4af37);
    }
    .mesh-hud__custom {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .mesh-hud__custom svg {
      width: 13px;
      height: 13px;
    }
    .mesh-hud__custom[aria-pressed="true"] {
      background: color-mix(in srgb, var(--g-primary, #d4af37) 22%, transparent);
      color: var(--g-primary, #d4af37);
    }
    mesh-character-editor {
      position: absolute;
      top: 12px;
      left: 12px;
      bottom: 12px;
      z-index: 9;
      animation: mesh-editor-in 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    @keyframes mesh-editor-in {
      from {
        opacity: 0;
        transform: translateX(-16px);
      }
    }
    mesh-customize-panel {
      position: absolute;
      top: 12px;
      right: 12px;
      bottom: 12px;
      z-index: 8;
      animation: mesh-panel-in 0.22s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    @keyframes mesh-panel-in {
      from {
        opacity: 0;
        transform: translateX(16px);
      }
    }
    @media (max-width: 640px) {
      mesh-character-editor {
        top: auto;
        left: 0;
        right: 0;
        bottom: 0;
        max-height: 82%;
        z-index: 12;
        animation-name: mesh-sheet-in;
      }
      mesh-customize-panel {
        top: auto;
        left: 0;
        right: 0;
        bottom: 0;
        max-height: 72%;
        animation-name: mesh-sheet-in;
      }
      @keyframes mesh-sheet-in {
        from {
          opacity: 0;
          transform: translateY(24px);
        }
      }
      .mesh-hud__custom span {
        display: none;
      }
    }
    @media (max-width: 640px) {
      .mesh-hud {
        gap: 4px;
        padding: 2px 2px 2px 7px;
      }
      .mesh-hud__title,
      .mesh-hud__infi {
        display: none;
      }
      .seg button {
        padding: 3px 7px;
      }
    }
  `;

  override connectedCallback(): void {
    super.connectedCallback();
    this.mobileMql = window.matchMedia?.("(max-width: 640px), (pointer: coarse)") ?? null;
    this.mobile = !!this.mobileMql?.matches;
    this.mobileMql?.addEventListener?.("change", this.onMobileChange);
    window.addEventListener(CHARACTER_EDIT_EVENT, this.onCharacterEdit as EventListener);
    this.gpuReduced = isReducedGpu();
    this.gpuModeOff ??= onGpuModeChange(() => {
      this.gpuReduced = isReducedGpu();
      if (!this.gpuReduced && this.view === "3d") void this.ensure3D();
      if (!this.gpuReduced && this.view === "office") void this.ensureOffice();
    });
    if (this.view === "3d" && !this.gpuReduced) void this.ensure3D();
    if (this.view === "office" && !this.gpuReduced) void this.ensureOffice();
    // Warm the Customize panel chunk while idle so opening it is instant.
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const warm = () => void loadCustomizePanel().then(() => (this.customizeReady = true)).catch(() => {});
    if (idle) idle(warm, { timeout: 4000 });
    else setTimeout(warm, 2000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.mobileMql?.removeEventListener?.("change", this.onMobileChange);
    window.removeEventListener(CHARACTER_EDIT_EVENT, this.onCharacterEdit as EventListener);
    this.gpuModeOff?.();
    this.gpuModeOff = null;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
  }

  override updated(): void {
    const viz = this.viz();
    viz?.setSuspended?.((this.view === "3d" && !!this.mod3d) || (this.view === "office" && !!this.modOffice && !this.gpuReduced));
    // First 3D render can run before the viz is in the DOM — hand the model over now.
    const w3 = this.renderRoot.querySelector("mesh-world-3d") as (HTMLElement & { model: MeshWorldModel | null }) | null;
    if (w3 && !w3.model && viz?.world) w3.model = viz.world;
    const office = this.renderRoot.querySelector("office-3d-view") as (HTMLElement & { model: MeshWorldModel | null }) | null;
    if (office && !office.model && viz?.world) office.model = viz.world;
  }

  private readonly onMobileChange = (): void => {
    this.mobile = !!this.mobileMql?.matches;
  };

  private viz(): WorldViz | null {
    return this.renderRoot.querySelector("agency-world-viz") as WorldViz | null;
  }

  private async ensure3D(): Promise<void> {
    if (this.mod3d) return;
    try {
      this.mod3d = await loadMesh3D();
    } catch (err) {
      console.warn("[agent-mesh] 3D chunk failed to load", err);
      this.fallback("3D view failed to load — showing the 2D map");
    }
  }

  private async ensureOffice(): Promise<void> {
    if (this.modOffice) return;
    try {
      this.modOffice = await loadOffice3D();
    } catch (err) {
      console.warn("[agent-mesh] Office chunk failed to load", err);
      this.fallback("Office view failed to load — showing the 2D map");
    }
  }

  private setView(view: MeshView): void {
    if (view === this.view) return;
    this.view = view;
    try {
      localStorage.setItem(MESH_VIEW_KEY, view);
    } catch {
      /* storage unavailable: the choice lasts for this page */
    }
    if (view === "3d" && !this.gpuReduced) void this.ensure3D();
    if (view === "office" && !this.gpuReduced) void this.ensureOffice();
  }

  /** Drop to 2D. `remember` (no WebGL at all) also stores 2D so the next visit doesn't retry. */
  private fallback(text: string, remember = false): void {
    if (remember) this.setView("2d");
    this.view = "2d";
    this.notice = text;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => (this.notice = null), 5000);
  }

  private fit(): void {
    this.viz()?.zoomToFit?.();
  }

  private readonly onCharacterEdit = (e: CustomEvent<CharacterEditTarget>): void => {
    if (!e.detail) return;
    this.charTarget = { ...e.detail };
    if (!this.charReady) {
      void loadCharacterEditor()
        .then(() => (this.charReady = true))
        .catch((err) => {
          console.warn("[agent-mesh] character editor failed to load", err);
          this.charTarget = null;
          this.fallback("Character editor failed to load — try again");
        });
    }
  };

  private toggleCustomize(force?: boolean): void {
    const next = force ?? !this.customizing;
    this.customizing = next;
    if (next && !this.customizeReady) {
      void loadCustomizePanel()
        .then(() => (this.customizeReady = true))
        .catch((err) => {
          console.warn("[agent-mesh] customize panel failed to load", err);
          this.customizing = false;
          this.fallback("Customize panel failed to load — try again");
        });
    }
  }

  private openInfiCode(): void {
    this.state?.setTab?.("inficode");
  }

  /**
   * Director demo agents (mesh.demo puppets) are fed into THIS map — 2D, 3D
   * and Office all read the viz's shared world model — instead of being drawn
   * as overlay cards. Stable object so the layer binds once.
   */
  /** A Director demo team is simulated on the map (only demo agents are shown). */
  @state() private demoSim = false;

  private readonly demoWorldHost: WorldSyncHost = {
    clean: (on) => {
      const v = this.viz() as (WorldViz & { demoClean?: boolean }) | null;
      if (v) v.demoClean = on;
      this.demoSim = on;
    },
    inject: (events) => this.viz()?.injectWorldEvents?.(events as never),
    agents: () => this.viz()?.world?.agents.values() ?? [],
    // A Director demo is starting: fetch the 3D + Office chunks now so the view switches land fast.
    prefetch: () => {
      if (this.gpuReduced) return;
      void loadMesh3D().catch(() => {});
      void loadOffice3D().catch(() => {});
    },
    // The live bridge's first snapshot carries the nodes: until then, "no real agent working" is unknown.
    ready: () => (this.viz()?.world?.nodes.size ?? 0) > 0,
    follow: (key) => {
      this.viz()?.followAgent?.(key);
      const w3 = this.renderRoot.querySelector("mesh-world-3d") as (HTMLElement & { scene?: { setFollow?: (k: string | null) => void; resetView?: (ms?: number) => void } }) | null;
      try {
        if (key) w3?.scene?.setFollow?.(key);
        else {
          w3?.scene?.setFollow?.(null);
          w3?.scene?.resetView?.();
        }
      } catch {
        /* 3D not mounted */
      }
    },
  };

  override render() {
    const client = this.client ?? this.state?.client ?? getGatewayClient() ?? null;
    const live = this.state ? this.state.connected : Boolean(client);
    // Low/no-VRAM GPU mode: the WebGL 3D world stays off (the toggle explains why).
    const three = this.view === "3d" && !this.gpuReduced;
    const ready3d = three && this.mod3d;
    const office = this.view === "office" && !this.gpuReduced;
    const readyOffice = office && this.modOffice;
    const hud = (float: boolean) => html`
      <div
        class="mesh-hud ${float ? "mesh-hud--float" : ""}"
        slot=${float ? nothing : "hud-toolbar"}
        role="toolbar"
        aria-label="Agent mesh controls"
        data-ib-target="control:mesh/hud"
      >
        <span class="mesh-hud__dot ${live ? "" : "is-off"}" aria-hidden="true"></span>
        <span class="mesh-hud__title">Agent Mesh</span>
        <span class="seg" role="group" aria-label="Map view">
          <button type="button" data-view="2d" title="Isometric 2D map" aria-pressed=${three || office ? "false" : "true"} @click=${() => this.setView("2d")}>2D</button>
          <button type="button" data-view="3d" title=${this.gpuReduced ? "3D needs full GPU mode (Settings › Appearance › GPU mode)" : "Live 3D world"} ?disabled=${this.gpuReduced} aria-pressed=${three ? "true" : "false"} @click=${() => this.setView("3d")}>3D</button>
          <button type="button" data-view="office" title=${this.gpuReduced ? "The 3D office needs full GPU mode (Settings › Appearance › GPU mode)" : "Your agents at work in a 3D office"} ?disabled=${this.gpuReduced} aria-pressed=${office ? "true" : "false"} @click=${() => this.setView("office")}>Office</button>
        </span>
        ${three
          ? html`<button
              type="button"
              class="mesh-hud__custom"
              title="Customize CLI agent characters"
              aria-pressed=${this.customizing ? "true" : "false"}
              data-ib-target="control:mesh/customize-characters"
              @click=${() => this.toggleCustomize()}
            >${icons.person}<span>Characters</span></button>`
          : nothing}
        ${three || office
          ? nothing
          : html`<button type="button" title="Fit every agent in view" @click=${() => this.fit()}>Fit</button>
              <button
                type="button"
                class="mesh-hud__custom"
                title="Customize the map: theme, backdrop, agent images, rooms, decorations"
                aria-pressed=${this.customizing ? "true" : "false"}
                data-ib-target="control:mesh/customize"
                @click=${() => this.toggleCustomize()}
              >${icons.palette}<span>Customize</span></button>
              ${isTabAvailable("inficode")
                ? html`<button type="button" class="mesh-hud__infi" title="Open the InfiCode sector mesh map" @click=${() => this.openInfiCode()}>
                    InfiCode mesh →
                  </button>`
                : nothing}`}
      </div>
    `;
    return html`
      <agency-world-viz review-layer class=${ready3d || readyOffice ? "is-hidden" : ""} .client=${client}>${ready3d || readyOffice ? nothing : hud(false)}</agency-world-viz>
      ${readyOffice
        ? html`<office-3d-view
              ?mobile=${this.mobile}
              .client=${client}
              .model=${this.viz()?.world ?? null}
              .agentsList=${this.state?.agentsList ?? null}
              .pinnedOverride=${this.demoSim ? NO_PINNED : null}
              @office3d-fallback=${() => this.fallback("3D isn't available on this device — showing the 2D map", true)}
            ></office-3d-view>
            <div class="mesh-hud--office">${hud(true)}</div>`
        : nothing}
      ${office && !this.modOffice ? html`<div class="loading3d">Loading the office…</div>${hud(true)}` : nothing}
      ${ready3d
        ? html`<mesh-world-3d
              ?mobile=${this.mobile}
              .model=${this.viz()?.world ?? null}
              .actions=${this.mod3d!.webActions(client)}
              .client=${client}
              @mesh3d-fallback=${(e: CustomEvent<{ reason: string }>) =>
                e.detail?.reason === "webgl-context-lost"
                  ? this.fallback("3D view lost its GPU context — showing the 2D map")
                  : this.fallback("3D isn't available on this device — showing the 2D map", true)}
            ></mesh-world-3d>
            ${hud(true)}`
        : nothing}
      <mesh-demo-layer .client=${client} .worldHost=${this.demoWorldHost} .worldForce=${demoForce()} view=${ready3d ? "3d" : "2d"}></mesh-demo-layer>
      ${this.charTarget ? nothing : html`<mesh-devices-dock .client=${client} ?mobile=${this.mobile}></mesh-devices-dock>`}
      ${three && !this.mod3d ? html`<div class="loading3d">Loading 3D world…</div>${hud(true)}` : nothing}
      ${this.customizing && !office
        ? html`<mesh-customize-panel .client=${client as never} section=${three ? "characters" : "theme"} @close=${() => this.toggleCustomize(false)}></mesh-customize-panel>`
        : nothing}
      ${this.charTarget && this.charReady
        ? html`<mesh-character-editor
            data-testid="mesh-character-editor"
            ?mobile=${this.mobile}
            .client=${client as never}
            .target=${this.charTarget}
            @close=${() => (this.charTarget = null)}
          ></mesh-character-editor>`
        : nothing}
      ${this.notice ? html`<div class="notice" role="status">${this.notice}</div>` : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "agent-mesh-page": AgentMeshPage;
  }
}
