/**
 * Per-ActivityMap controller for mesh map customization.
 *
 * Follows the shared store (mesh-customization-client.ts) and applies only what
 * changed (diffCustomization): theme accent → world re-bake, backdrop → screen
 * layer, agent images → redraw those agents, rooms → station re-bake,
 * decorations → world layer. Edit mode (decoration drag) is toggled by the
 * Customize panel through window events so every mounted map follows along.
 */
import * as PIXI from "pixi.js";
import type { Viewport } from "pixi-viewport";
import {
  agentImageFor,
  diffCustomization,
  resolveMeshTheme,
  DEFAULT_THEME_ID,
  type MeshMapCustomization,
} from "./mesh-customization.js";
import { meshCustomizationStore } from "./mesh-customization-client.js";
import {
  MeshBackdrop,
  MeshDecorLayer,
  onCustomTextureReady,
  setAgentImageResolver,
  setSectorOverrides,
} from "./mesh-custom-layers.js";

/** Every portrait URL referenced by a CLI character profile. */
function characterImageUrls(c: MeshMapCustomization): Set<string> {
  const out = new Set<string>();
  const ch = c.cliCharacters;
  if (!ch) return out;
  for (const group of [ch.backends, ch.runs, ch.labels, ch.pinned]) {
    for (const p of Object.values(group ?? {})) if (p?.imageUrl) out.add(p.imageUrl);
  }
  return out;
}

/** Window events between the Customize panel (DOM) and the Pixi maps. */
export const MESH_EDIT_EVENT = "mesh-customize-edit"; // detail: { on: boolean; selected?: string | null }
export const MESH_DECOR_SELECTED_EVENT = "mesh-decoration-selected"; // detail: { id: string | null }
/** Ask a map for the world point at the centre of its view (new decorations drop there). */
export const MESH_VIEW_CENTER_REQUEST = "mesh-view-center-request"; // detail: { reply(x, y) }

let editing = false;
let editingSelected: string | null = null;

export interface CustomizationHost {
  stage: PIXI.Container;
  viewport: Viewport;
  /** World layer the decorations sit directly above (under nodes/agents). */
  backgroundLayer: PIXI.Container;
  forEachAgentRoom(fn: (room: { refreshCustomImage(): void; data: { agentId?: string; sessionKey?: string } }) => void): void;
  /** Re-bake the station (palette / room overrides). No-op before the first bake. */
  rebuildWorld(): void;
  setAccent(color: number): void;
  /** World point the parallax is measured from (station centre). */
  worldCenter: { x: number; y: number };
}

export class MeshCustomization {
  private current: MeshMapCustomization | null = null;
  readonly backdrop = new MeshBackdrop();
  private decor: MeshDecorLayer;
  private offStore: () => void;
  private offTex: () => void;
  private rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(private host: CustomizationHost) {
    setAgentImageResolver((agent) => agentImageFor(meshCustomizationStore.get(), agent));
    // Above the starfield (stage index 0), below the viewport.
    const vpIndex = host.stage.getChildIndex(host.viewport);
    host.stage.addChildAt(this.backdrop.container, Math.max(0, vpIndex));
    this.decor = new MeshDecorLayer({
      toWorld: (g) => host.viewport.toWorld(g.x, g.y),
      setPanEnabled: (on) => {
        const plugins = host.viewport.plugins as unknown as { pause(n: string): void; resume(n: string): void };
        if (on) plugins.resume("drag");
        else plugins.pause("drag");
      },
      onMoved: (id, x, y) => {
        const list = (meshCustomizationStore.get().decorations ?? []).map((d) => (d.id === id ? { ...d, x, y } : d));
        void meshCustomizationStore.save({ decorations: list }).catch((err) => console.warn("[mesh-customization] save failed", err));
      },
      onSelected: (id) => window.dispatchEvent(new CustomEvent(MESH_DECOR_SELECTED_EVENT, { detail: { id } })),
    });
    host.viewport.addChildAt(this.decor.container, host.viewport.getChildIndex(host.backgroundLayer) + 1);
    host.viewport.on("moved", this.onCamera);
    host.viewport.on("zoomed", this.onCamera);
    window.addEventListener(MESH_EDIT_EVENT, this.onEdit as EventListener);
    window.addEventListener(MESH_VIEW_CENTER_REQUEST, this.onCenterRequest as EventListener);
    this.offStore = meshCustomizationStore.subscribe((c) => this.apply(c));
    this.offTex = onCustomTextureReady((url) => this.onTextureReady(url));
    this.decor.setEditable(editing);
    this.decor.select(editingSelected);
    this.apply(meshCustomizationStore.get());
  }

  /** Accent the world should use, or null for "follow the app theme". */
  accentOverride(): number | null {
    return resolveMeshTheme(this.current?.themeId)?.accent ?? null;
  }

  apply(next: MeshMapCustomization): void {
    if (this.destroyed) return;
    const diff = diffCustomization(this.current, next);
    const first = this.current === null;
    this.current = next;
    if (diff.rooms || first) setSectorOverrides(next.roomOverrides);
    const theme = resolveMeshTheme(next.themeId);
    if (diff.theme) {
      this.host.setAccent((theme ?? resolveMeshTheme(DEFAULT_THEME_ID)!).accent);
    } else if (diff.rooms && !first) {
      this.scheduleRebuild();
    }
    this.backdrop.setWash(theme?.wash ?? 0x0b0b0d);
    if (diff.background || first) this.backdrop.setImage(next.backgroundUrl);
    if (diff.agents.length || diff.characters || first) this.host.forEachAgentRoom((r) => r.refreshCustomImage());
    if (diff.decorations || first) this.decor.sync(next.decorations ?? []);
  }

  private onTextureReady(url: string): void {
    const c = this.current;
    if (!c || this.destroyed) return;
    if (c.backgroundUrl === url) this.backdrop.setImage(url);
    if (Object.values(c.agentImages).includes(url) || characterImageUrls(c).has(url)) this.host.forEachAgentRoom((r) => r.refreshCustomImage());
    if ((c.decorations ?? []).some((d) => d.imageUrl === url)) this.decor.resync();
    if (Object.values(c.roomOverrides ?? {}).some((o) => o.imageUrl === url)) this.scheduleRebuild();
  }

  private scheduleRebuild(): void {
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null;
      if (!this.destroyed) this.host.rebuildWorld();
    }, 120);
  }

  resize(width: number, height: number): void {
    this.backdrop.resize(width, height);
    this.onCamera();
  }

  private readonly onCamera = (): void => {
    const vp = this.host.viewport;
    const s = vp.scale.x || 1;
    this.backdrop.setParallax((vp.center.x - this.host.worldCenter.x) * s, (vp.center.y - this.host.worldCenter.y) * s);
  };

  private readonly onEdit = (e: CustomEvent<{ on: boolean; selected?: string | null }>): void => {
    editing = !!e.detail?.on;
    editingSelected = e.detail?.selected ?? null;
    this.decor.setEditable(editing);
    this.decor.select(editingSelected);
  };

  private readonly onCenterRequest = (e: CustomEvent<{ reply(x: number, y: number): void }>): void => {
    const c = this.host.viewport.center;
    e.detail?.reply?.(Math.round(c.x), Math.round(c.y));
  };

  destroy(): void {
    this.destroyed = true;
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    this.offStore();
    this.offTex();
    window.removeEventListener(MESH_EDIT_EVENT, this.onEdit as EventListener);
    window.removeEventListener(MESH_VIEW_CENTER_REQUEST, this.onCenterRequest as EventListener);
    this.host.viewport.off("moved", this.onCamera);
    this.host.viewport.off("zoomed", this.onCamera);
    this.decor.destroy();
    this.backdrop.destroy();
  }
}
