/**
 * Pixi side of mesh map customization (see mesh-customization.ts for the data).
 *
 *  - Agent image textures: an uploaded/FlyPic image is pre-rasterised once into a
 *    256 px canvas (circle-masked portrait, or an alpha cut-out sprite kept as-is)
 *    with LINEAR + mipmapped sampling, so it stays crisp at 2× DPR and smooth
 *    when the camera zooms out (the engine defaults to NEAREST for pixel art).
 *  - MeshBackdrop: a screen-space cover-fit image under the world (never
 *    stretched), overscanned so the gentle camera parallax never shows an edge,
 *    plus a theme wash so labels stay readable.
 *  - MeshDecorLayer: world-space image decorations; draggable in edit mode.
 *  - Sector (room) overrides: name / colour / floor image consumed by
 *    iso/sector-layout.ts when the station is (re)built.
 */
import * as PIXI from "pixi.js";
import {
  clampParallax,
  coverRect,
  hexToNumber,
  imageDrawMode,
  type MeshDecoration,
  type MeshRoomOverride,
} from "./mesh-customization.js";

// ── Texture cache ───────────────────────────────────────────────────────────

export interface CustomImageTexture {
  texture: PIXI.Texture;
  mode: "sprite" | "portrait";
  /** Source aspect (w/h) of the drawn art. */
  aspect: number;
}

type Entry = { state: "loading" } | { state: "ready"; value: CustomImageTexture } | { state: "failed" };
type TextureKind = "agent" | "plain" | "cover";

const cache = new Map<string, Entry>();
const readyListeners = new Set<(url: string) => void>();

/** Notified whenever a texture finishes loading (the engine redraws agents/rooms). */
export function onCustomTextureReady(fn: (url: string) => void): () => void {
  readyListeners.add(fn);
  return () => readyListeners.delete(fn);
}

const AGENT_PX = 256;

function loadHtmlImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!url.startsWith("data:")) img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image failed: ${url.slice(0, 80)}`));
    img.src = url;
  });
}

function canvasTexture(canvas: HTMLCanvasElement): PIXI.Texture {
  const base = PIXI.BaseTexture.from(canvas, {
    scaleMode: PIXI.SCALE_MODES.LINEAR,
    mipmap: PIXI.MIPMAP_MODES.ON,
  });
  return new PIXI.Texture(base);
}

function rasterAgent(img: HTMLImageElement): CustomImageTexture {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  // Probe transparency on a small copy (cheap, and tolerant of huge sources).
  let mode: "sprite" | "portrait" = "portrait";
  try {
    const probe = document.createElement("canvas");
    probe.width = 32;
    probe.height = 32;
    const pc = probe.getContext("2d", { willReadFrequently: true })!;
    pc.drawImage(img, 0, 0, 32, 32);
    mode = imageDrawMode(pc.getImageData(0, 0, 32, 32).data, 32, 32);
  } catch {
    mode = "portrait"; // tainted canvas — can't read pixels; portrait is safe
  }
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  if (mode === "portrait") {
    canvas.width = AGENT_PX;
    canvas.height = AGENT_PX;
    const r = coverRect(w, h, AGENT_PX, AGENT_PX);
    ctx.save();
    ctx.beginPath();
    ctx.arc(AGENT_PX / 2, AGENT_PX / 2, AGENT_PX / 2 - 1, 0, Math.PI * 2);
    ctx.clip();
    // Faces sit in the upper half of most portraits: bias the crop upward.
    const y = Math.min(0, Math.max(AGENT_PX - r.height, r.y * 0.6));
    ctx.drawImage(img, r.x, y, r.width, r.height);
    ctx.restore();
    return { texture: canvasTexture(canvas), mode, aspect: 1 };
  }
  const k = AGENT_PX / Math.max(w, h);
  canvas.width = Math.max(1, Math.round(w * k));
  canvas.height = Math.max(1, Math.round(h * k));
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { texture: canvasTexture(canvas), mode, aspect: w / h };
}

function rasterPlain(img: HTMLImageElement, maxEdge: number): CustomImageTexture {
  const k = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { texture: canvasTexture(canvas), mode: "sprite", aspect: img.naturalWidth / img.naturalHeight };
}

/**
 * Sync accessor: returns the texture when ready, else null and starts loading
 * (listeners fire when it lands). Failures are remembered (no retry storm).
 */
export function customTexture(url: string | null | undefined, kind: TextureKind = "plain"): CustomImageTexture | null {
  if (!url) return null;
  const key = `${kind}|${url}`;
  const hit = cache.get(key);
  if (hit) return hit.state === "ready" ? hit.value : null;
  cache.set(key, { state: "loading" });
  void loadHtmlImage(url)
    .then((img) => {
      const value = kind === "agent" ? rasterAgent(img) : rasterPlain(img, kind === "cover" ? 2560 : 1024);
      cache.set(key, { state: "ready", value });
      for (const fn of [...readyListeners]) fn(url);
    })
    .catch((err) => {
      console.warn("[mesh-customization] image failed to load", err);
      cache.set(key, { state: "failed" });
    });
  return null;
}

// ── Agent image registry (read by AgentRoom.drawAgent) ─────────────────────

let agentImageResolver: ((agent: { agentId?: string; sessionKey?: string }) => string | null) | null = null;

/** The engine installs the resolver that maps an agent to its custom image URL. */
export function setAgentImageResolver(fn: typeof agentImageResolver): void {
  agentImageResolver = fn;
}

export function customAgentTexture(agent: { agentId?: string; sessionKey?: string }, characterUrl?: string | null): CustomImageTexture | null {
  // A configured CLI character portrait wins over the per-agent image (textures are cached per URL).
  const url = characterUrl || (agentImageResolver?.(agent) ?? null);
  return url ? customTexture(url, "agent") : null;
}

// ── Sector (room) overrides (read by iso/sector-layout.ts on build) ────────

let sectorOverrides: Record<string, MeshRoomOverride> = {};

export function setSectorOverrides(next: Record<string, MeshRoomOverride> | undefined): void {
  sectorOverrides = next ?? {};
}

export function sectorOverride(id: string): MeshRoomOverride | undefined {
  return sectorOverrides[id];
}

/**
 * Paint a sector's custom colour + floor image into `layer`, mapped onto the
 * iso diamond (top → right → left corners) with an affine transform, so the
 * image lies flat on the floor like a rug instead of floating.
 */
export function paintSectorOverride(
  layer: PIXI.Container,
  id: string,
  corners: { top: PIXI.IPointData; right: PIXI.IPointData; bottom: PIXI.IPointData; left: PIXI.IPointData },
  sectorAspect: number,
): void {
  const ov = sectorOverrides[id];
  if (!ov) return;
  const poly = [corners.top.x, corners.top.y, corners.right.x, corners.right.y, corners.bottom.x, corners.bottom.y, corners.left.x, corners.left.y];
  const tex = ov.imageUrl ? customTexture(ov.imageUrl, "cover") : null;
  if (tex) {
    const floor = new PIXI.Container();
    floor.transform.setFromMatrix(
      new PIXI.Matrix(
        corners.right.x - corners.top.x,
        corners.right.y - corners.top.y,
        corners.left.x - corners.top.x,
        corners.left.y - corners.top.y,
        corners.top.x,
        corners.top.y,
      ),
    );
    const sprite = new PIXI.Sprite(coverCrop(tex.texture, sectorAspect));
    sprite.width = 1;
    sprite.height = 1;
    sprite.alpha = 0.62;
    floor.addChild(sprite);
    layer.addChild(floor);
  }
  const color = hexToNumber(ov.color);
  if (color !== null) {
    const g = new PIXI.Graphics();
    g.beginFill(color, tex ? 0.12 : 0.2);
    g.drawPolygon(poly);
    g.endFill();
    g.lineStyle(1.5, color, 0.85);
    g.drawPolygon(poly);
    layer.addChild(g);
  }
}

/** A frame of `tex` cropped (centred) to aspect w/h — cover semantics, no distortion. */
function coverCrop(tex: PIXI.Texture, aspect: number): PIXI.Texture {
  const tw = tex.baseTexture.width;
  const th = tex.baseTexture.height;
  if (!(tw > 0 && th > 0 && aspect > 0)) return tex;
  let w = tw;
  let h = tw / aspect;
  if (h > th) {
    h = th;
    w = th * aspect;
  }
  return new PIXI.Texture(tex.baseTexture, new PIXI.Rectangle((tw - w) / 2, (th - h) / 2, w, h));
}

// ── Backdrop (screen space) ────────────────────────────────────────────────

const OVERSCAN = 1.08;
const PARALLAX = 0.04;

export class MeshBackdrop {
  readonly container = new PIXI.Container();
  private sprite: PIXI.Sprite | null = null;
  private wash = new PIXI.Graphics();
  private url: string | null = null;
  private w = 1;
  private h = 1;
  private px = 0;
  private py = 0;
  private washColor = 0x0b0b0d;

  constructor() {
    this.container.visible = false;
    this.container.addChild(this.wash);
  }

  /** Returns true when the image is ready (or cleared). */
  setImage(url: string | null | undefined): boolean {
    const next = url || null;
    if (!next) {
      this.url = null;
      this.sprite?.destroy();
      this.sprite = null;
      this.container.visible = false;
      return true;
    }
    this.url = next;
    const tex = customTexture(next, "cover");
    if (!tex) return false; // engine calls back via onCustomTextureReady
    if (!this.sprite) {
      this.sprite = new PIXI.Sprite(tex.texture);
      this.container.addChildAt(this.sprite, 0);
    } else {
      this.sprite.texture = tex.texture;
    }
    this.container.visible = true;
    this.layout();
    return true;
  }

  get currentUrl(): string | null {
    return this.url;
  }

  setWash(color: number): void {
    this.washColor = color;
    this.drawWash();
  }

  resize(width: number, height: number): void {
    this.w = Math.max(1, width);
    this.h = Math.max(1, height);
    this.layout();
  }

  /** Camera moved: shift a touch against it (clamped inside the overscan). */
  setParallax(dx: number, dy: number): void {
    this.px = clampParallax(-dx * PARALLAX, this.w, OVERSCAN);
    this.py = clampParallax(-dy * PARALLAX, this.h, OVERSCAN);
    if (this.sprite) this.layout();
  }

  private layout(): void {
    this.drawWash();
    const s = this.sprite;
    if (!s) return;
    const tw = s.texture.width;
    const th = s.texture.height;
    const r = coverRect(tw, th, this.w, this.h, OVERSCAN);
    s.scale.set(r.scale); // uniform: object-fit cover, never stretched
    s.position.set(r.x + this.px, r.y + this.py);
  }

  private drawWash(): void {
    this.wash.clear();
    this.wash.beginFill(this.washColor, 0.38);
    this.wash.drawRect(0, 0, this.w, this.h);
    this.wash.endFill();
  }

  destroy(): void {
    this.container.destroy({ children: true });
    this.sprite = null;
  }
}

// ── Decorations (world space) ──────────────────────────────────────────────

const DECOR_BASE_PX = 120;

export interface DecorLayerHooks {
  /** World point under a global (screen) point. */
  toWorld(global: PIXI.IPointData): PIXI.IPointData;
  /** Pause/resume map panning while a decoration is dragged. */
  setPanEnabled(on: boolean): void;
  onMoved(id: string, x: number, y: number): void;
  onSelected(id: string | null): void;
}

export class MeshDecorLayer {
  readonly container = new PIXI.Container();
  private items = new Map<string, { sprite: PIXI.Sprite; data: MeshDecoration; ring: PIXI.Graphics }>();
  private editable = false;
  private selected: string | null = null;
  private dragging: { id: string; dx: number; dy: number } | null = null;
  private data: MeshDecoration[] = [];

  constructor(private hooks: DecorLayerHooks) {
    this.container.sortableChildren = true;
  }

  sync(decorations: readonly MeshDecoration[]): void {
    this.data = [...decorations];
    const keep = new Set(decorations.map((d) => d.id));
    for (const [id, it] of this.items) {
      if (!keep.has(id) || it.data.imageUrl !== decorations.find((d) => d.id === id)?.imageUrl) {
        it.sprite.destroy();
        it.ring.destroy();
        this.items.delete(id);
      }
    }
    for (const d of decorations) {
      if (this.dragging?.id === d.id) continue; // don't yank it from under the pointer
      const tex = customTexture(d.imageUrl, "plain");
      if (!tex) continue; // re-synced when it loads
      let it = this.items.get(d.id);
      if (!it) {
        const sprite = new PIXI.Sprite(tex.texture);
        sprite.anchor.set(0.5, 0.5);
        const ring = new PIXI.Graphics();
        this.container.addChild(sprite, ring);
        it = { sprite, data: d, ring };
        this.items.set(d.id, it);
        this.wire(d.id, sprite);
      }
      it.data = d;
      const scale = (DECOR_BASE_PX * (d.scale ?? 1)) / Math.max(tex.texture.width, tex.texture.height);
      it.sprite.scale.set(scale);
      it.sprite.position.set(d.x, d.y);
      it.sprite.zIndex = d.y;
    }
    this.applyEditable();
  }

  /** Re-run sync after late texture loads. */
  resync(): void {
    this.sync(this.data);
  }

  setEditable(on: boolean): void {
    this.editable = on;
    if (!on) this.select(null);
    this.applyEditable();
  }

  select(id: string | null): void {
    this.selected = id;
    this.applyEditable();
  }

  private applyEditable(): void {
    for (const [id, it] of this.items) {
      const s = it.sprite as PIXI.Sprite & { interactive: boolean; buttonMode: boolean; cursor: string };
      s.interactive = this.editable;
      s.buttonMode = this.editable;
      s.cursor = this.editable ? "grab" : "default";
      it.ring.clear();
      if (this.editable) {
        const b = it.sprite.getLocalBounds();
        const w = b.width * it.sprite.scale.x;
        const h = b.height * it.sprite.scale.y;
        const on = id === this.selected;
        it.ring.lineStyle(on ? 2 : 1, 0xd4af37, on ? 0.95 : 0.45);
        it.ring.drawRoundedRect(it.sprite.x - w / 2 - 4, it.sprite.y - h / 2 - 4, w + 8, h + 8, 6);
        it.ring.zIndex = it.sprite.zIndex + 0.5;
      }
    }
  }

  private wire(id: string, sprite: PIXI.Sprite): void {
    const s = sprite as PIXI.Sprite & { on: (ev: string, fn: (e: PIXI.InteractionEvent) => void) => void };
    s.on("pointerdown", (e) => {
      if (!this.editable) return;
      e.stopPropagation();
      const p = this.hooks.toWorld(e.data.global);
      this.dragging = { id, dx: sprite.x - p.x, dy: sprite.y - p.y };
      this.hooks.setPanEnabled(false);
      this.select(id);
      this.hooks.onSelected(id);
    });
    s.on("pointermove", (e) => {
      if (!this.dragging || this.dragging.id !== id) return;
      const p = this.hooks.toWorld(e.data.global);
      sprite.position.set(p.x + this.dragging.dx, p.y + this.dragging.dy);
      sprite.zIndex = sprite.y;
      this.applyEditable();
    });
    const end = () => {
      if (!this.dragging || this.dragging.id !== id) return;
      this.dragging = null;
      this.hooks.setPanEnabled(true);
      this.hooks.onMoved(id, Math.round(sprite.x), Math.round(sprite.y));
    };
    s.on("pointerup", end);
    s.on("pointerupoutside", end);
  }

  destroy(): void {
    this.container.destroy({ children: true });
    this.items.clear();
  }
}
