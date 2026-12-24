/**
 * WallScreens — live data displays on the office walls.
 *
 *   const ws = attachWallScreens(scene, { rpc, host });
 *   ws.interactScreen("ws-exec");      // open a screen's control modal (walk Space/E, tests)
 *   ws.dispose();
 *
 * - Wraps scene.setLayout so every layout (gateway, preset, editor preview)
 *   gets its screens placed/bound (placement.ts).
 * - One CanvasTexture per screen (mipmaps + max anisotropy, 1920×1080 on every device),
 *   painted from a shared per-SOURCE data hub; textures are
 *   repainted at most once per second and only when the model or hover changes.
 * - Off-camera screens neither fetch nor repaint (frustum + distance check).
 * - Hover: highlight frame + brighter glow + pointer cursor + HTML preview card.
 *   Click (or Space/E in Walk): full control modal (modal.ts) embedding the real
 *   page. Deep link: /mesh?view=office&screen=<screenId|sourceId>.
 */
import * as THREE from "three";
import type { OfficeScene } from "../office-scene";
import type { OfficeLayout } from "../types";
import { paintPanel, TONE } from "./painter";
import { screenPlacements, setScreenSource, withWallScreens } from "./placement";
import { fetchSource, headline, loadingModel, SOURCES, type Rpc } from "./sources";
import type { OfficeLayoutWithScreens, PanelModel, ScreenPlacement, WallScreenSourceId } from "./types";
import { isWallScreenSource } from "./types";
import { readScreenParam, withScreenParam } from "./links";
import { pickScreen } from "./picking";
import "./modal";
import type { O3dScreenModal } from "./modal";

import { registerWallScreenFurniture } from "./screen-furniture";
export { registerWallScreenFurniture };

// ── data hub (one fetch per source, shared by every screen showing it) ──────

interface HubEntry {
  model: PanelModel;
  fetchedAt: number;
  inflight: Promise<PanelModel> | null;
}

export class SourceHub {
  private entries = new Map<WallScreenSourceId, HubEntry>();
  constructor(private rpc: () => Rpc | null) {}

  get(id: WallScreenSourceId): PanelModel {
    return this.entries.get(id)?.model ?? loadingModel(id);
  }

  /** Refresh when stale (or forced). Resolves with the latest model. */
  refresh(id: WallScreenSourceId, force = false, now = Date.now()): Promise<PanelModel> | null {
    const rpc = this.rpc();
    if (!rpc) return null;
    let e = this.entries.get(id);
    if (!e) {
      e = { model: loadingModel(id, now), fetchedAt: 0, inflight: null };
      this.entries.set(id, e);
    }
    if (e.inflight) return e.inflight;
    if (!force && now - e.fetchedAt < SOURCES[id].intervalMs) return null;
    const entry = e;
    entry.inflight = fetchSource(id, rpc).then(
      (m) => {
        entry.model = m;
        entry.fetchedAt = Date.now();
        entry.inflight = null;
        return m;
      },
      () => {
        entry.fetchedAt = Date.now();
        entry.inflight = null;
        return entry.model;
      },
    );
    return entry.inflight;
  }
}

// ── manager ─────────────────────────────────────────────────────────────────

interface LiveScreen {
  place: ScreenPlacement;
  mesh: THREE.Mesh;
  glow: THREE.Mesh | null;
  canvas: HTMLCanvasElement;
  tex: THREE.CanvasTexture;
  mat: THREE.MeshBasicMaterial;
  paintedKey: string;
  paintedAt: number;
  onCamera: boolean;
}

export interface WallScreensOptions {
  /** Gateway request (null while disconnected). */
  rpc: () => Rpc | null;
  /** Element (or shadow root) that hosts the hover card + modal. */
  host: HTMLElement | ShadowRoot;
  mobile?: boolean;
  /** Persist a new source for a screen (default: office.layout.get → wallScreens map → office.layout.save). */
  saveSource?: (p: ScreenPlacement, source: WallScreenSourceId) => Promise<void>;
  /** Read the URL for ?screen= on attach (default true). */
  deepLink?: boolean;
}

const HOVER_CSS = `
.o3d-ws-card{position:absolute;z-index:40;pointer-events:none;min-width:240px;max-width:320px;padding:12px 14px 11px;border-radius:12px;
background:rgba(9,11,16,.92);border:1px solid rgba(227,193,101,.55);box-shadow:0 14px 40px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.04) inset;
color:#f3eee2;font:500 12px/1.35 Inter,system-ui,sans-serif;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);transition:opacity .12s;opacity:0}
.o3d-ws-card.on{opacity:1}
.o3d-ws-card h4{margin:0 0 2px;font-size:13px;font-weight:700;letter-spacing:.01em;color:#f6efdc}
.o3d-ws-card .rm{color:#8d95a8;font-size:11px;margin-bottom:8px;display:flex;gap:6px;align-items:center}
.o3d-ws-card .dot{width:7px;height:7px;border-radius:50%;display:inline-block}
.o3d-ws-card .g{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;margin-bottom:9px}
.o3d-ws-card .k{color:#8d95a8;font-size:10px;text-transform:uppercase;letter-spacing:.08em}
.o3d-ws-card .v{font-size:17px;font-weight:700;color:#fff;font-variant-numeric:tabular-nums}
.o3d-ws-card .msg{color:#d8d2c2;margin:2px 0 9px}
.o3d-ws-card .cta{color:#e3c165;font-weight:700;font-size:11px;letter-spacing:.06em;text-transform:uppercase}
`;

export class WallScreens {
  private screens = new Map<string, LiveScreen>();
  private hub: SourceHub;
  private timer: ReturnType<typeof setInterval> | null = null;
  private raycaster = new THREE.Raycaster();
  private hovered: string | null = null;
  private card: HTMLDivElement;
  private style: HTMLStyleElement;
  private modal: O3dScreenModal | null = null;
  private openId: string | null = null;
  private origSetLayout: OfficeScene["setLayout"];
  private origInteract: (() => string | null) | null = null;
  private disposed = false;
  private down: { x: number; y: number; t: number } | null = null;
  private frustum = new THREE.Frustum();
  private m4 = new THREE.Matrix4();
  private lastMove = 0;
  private pendingDeepLink: string | null = null;
  private attachedAt = performance.now();
  readonly maxAniso: number;

  constructor(readonly scene: OfficeScene, private opts: WallScreensOptions) {
    registerWallScreenFurniture();
    this.hub = new SourceHub(opts.rpc);
    this.maxAniso = scene.renderer.capabilities.getMaxAnisotropy();
    this.style = document.createElement("style");
    this.style.textContent = HOVER_CSS;
    this.card = document.createElement("div");
    this.card.className = "o3d-ws-card";
    const container = scene.container;
    container.append(this.style, this.card);
    // Every layout gets its screens placed.
    this.origSetLayout = scene.setLayout.bind(scene);
    scene.setLayout = (layout: OfficeLayout, frame?: boolean) => {
      this.origSetLayout(withWallScreens(layout), frame);
      this.rescan();
    };
    // Walk: Space/E on a screen under the crosshair.
    const interact = (scene as unknown as { interact?: () => string | null }).interact;
    if (typeof interact === "function") {
      this.origInteract = interact.bind(scene);
      (scene as unknown as { interact: () => string | null }).interact = () => {
        const agent = this.origInteract!();
        if (agent) return agent;
        const id = this.screenAtCenter();
        if (id) {
          scene.rig.freeMouse();
          this.interactScreen(id);
          return `screen:${id}`;
        }
        return null;
      };
    }
    const canvas = scene.renderer.domElement;
    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointerleave", this.onLeave);
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointerup", this.onUp);
    if (opts.deepLink !== false) this.pendingDeepLink = readScreenParam();
    // Rebuild the current layout through the wrapper (injects screens now).
    scene.setLayout(scene.layout);
    this.timer = setInterval(() => this.tick(), 1000);
    this.tick();
  }

  /** Current screen placements (for tests / the HUD). */
  get placements(): ScreenPlacement[] {
    return [...this.screens.values()].map((s) => s.place);
  }

  model(id: string): PanelModel | null {
    const s = this.screens.get(id);
    return s ? this.hub.get(s.place.source) : null;
  }

  /** True when a furniture id is a live wall screen (the view skips its room-focus). */
  isScreen(furnitureId: string): boolean {
    return this.screens.has(furnitureId);
  }

  /** Furniture click from the scene (overview / room / follow). Returns true when handled. */
  handleFurnitureClick(furnitureId: string): boolean {
    if (!this.screens.has(furnitureId)) return false;
    this.interactScreen(furnitureId);
    return true;
  }

  /** Open a screen's full control modal by screen id or source id. */
  interactScreen(idOrSource: string): boolean {
    const s = this.resolve(idOrSource);
    if (!s) return false;
    this.openModal(s);
    return true;
  }

  /** Fly the camera square onto a screen (room focus); the panel fills ~70% of the view height. */
  focusScreen(idOrSource: string): boolean {
    const s = this.resolve(idOrSource);
    if (!s || this.scene.cameraMode === "walk") return false;
    const cam = this.scene.camera;
    const c = s.mesh.getWorldPosition(new THREE.Vector3());
    const n = new THREE.Vector3(0, 0, 1).transformDirection(s.mesh.matrixWorld).setY(0).normalize();
    const fov = THREE.MathUtils.degToRad(cam.fov);
    const fitH = (1.4625 / 2 / Math.tan(fov / 2)) / 0.72;
    const fitW = (2.6 / 2 / Math.tan(fov / 2) / Math.max(0.3, cam.aspect)) / 0.9;
    const dist = Math.max(fitH, fitW);
    this.scene.rig.setMode("room");
    this.scene.rig.flyTo(c.clone().addScaledVector(n, dist).setY(c.y + 0.05), c, 1);
    return true;
  }

  private resolve(idOrSource: string): LiveScreen | null {
    return this.screens.get(idOrSource) ?? [...this.screens.values()].find((s) => s.place.source === idOrSource) ?? null;
  }

  // ── scan / textures ──────────────────────────────────────────────────────

  private rescan(): void {
    const layout = this.scene.layout;
    const places = new Map(screenPlacements(layout).map((p) => [p.id, p]));
    const meshes = new Map<string, THREE.Mesh>();
    const glows = new Map<string, THREE.Mesh>();
    this.scene.scene.traverse((o) => {
      const ws = o.userData.wallScreen as { id: string } | undefined;
      if (ws && (o as THREE.Mesh).isMesh) meshes.set(ws.id, o as THREE.Mesh);
      const g = o.userData.wallScreenGlow as string | undefined;
      if (g && (o as THREE.Mesh).isMesh) glows.set(g, o as THREE.Mesh);
    });
    const keep = new Set<string>();
    for (const [id, mesh] of meshes) {
      const place = places.get(id);
      if (!place) continue;
      keep.add(id);
      let s = this.screens.get(id);
      if (!s) {
        const canvas = document.createElement("canvas");
        // Full 1080p on phones too: they're viewed at 2-3x DPR, so 720p reads soft up close.
        canvas.width = 1920;
        canvas.height = 1080;
        const tex = new THREE.CanvasTexture(canvas);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = this.maxAniso;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        // Slightly under 1.0 so bloom doesn't haze the type.
        const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, color: new THREE.Color(0.78, 0.78, 0.78) });
        s = { place, mesh, glow: null, canvas, tex, mat, paintedKey: "", paintedAt: 0, onCamera: true };
        this.screens.set(id, s);
      }
      if (s.place.source !== place.source) s.paintedKey = "";
      s.place = place;
      s.mesh = mesh;
      s.glow = glows.get(id) ?? null;
      mesh.material = s.mat;
    }
    for (const [id, s] of this.screens) {
      if (keep.has(id)) continue;
      s.tex.dispose();
      s.mat.dispose();
      this.screens.delete(id);
    }
    this.paintAll(true);
    // Deep link: the built-in layout renders first, the saved one a moment later — keep trying for 30 s.
    if (this.pendingDeepLink && this.screens.size) {
      const id = this.pendingDeepLink;
      if (this.interactScreen(id)) this.pendingDeepLink = null;
      else if (performance.now() - this.attachedAt > 30_000) {
        this.pendingDeepLink = null;
        console.warn(`[office3d] screen "${id}" not found`);
      }
    }
  }

  private visibleNow(s: LiveScreen): boolean {
    const cam = this.scene.camera;
    const p = s.mesh.getWorldPosition(new THREE.Vector3());
    if (p.distanceTo(cam.position) > 120) return false;
    this.m4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    s.mesh.geometry.computeBoundingSphere();
    const sphere = s.mesh.geometry.boundingSphere!.clone().applyMatrix4(s.mesh.matrixWorld);
    if (!this.frustum.intersectsSphere(sphere)) return false;
    // Facing check: the screen front (+z local) must face the camera.
    const n = new THREE.Vector3(0, 0, 1).transformDirection(s.mesh.matrixWorld);
    return n.dot(cam.position.clone().sub(p)) > 0;
  }

  private tick(): void {
    if (this.disposed) return;
    if (this.pendingDeepLink && this.screens.size && this.interactScreen(this.pendingDeepLink)) this.pendingDeepLink = null;
    const now = Date.now();
    const need = new Set<WallScreenSourceId>();
    for (const s of this.screens.values()) {
      s.onCamera = this.visibleNow(s) || s.place.id === this.openId || s.place.id === this.hovered;
      if (s.onCamera) need.add(s.place.source);
    }
    for (const id of need) {
      const p = this.hub.refresh(id, false, now);
      if (p) void p.then(() => this.paintAll());
    }
    this.paintAll();
    if (this.openId && this.modal) {
      const s = this.screens.get(this.openId);
      if (s) this.modal.model = this.hub.get(s.place.source);
    }
  }

  /** Repaint changed, visible screens (≤ 1 Hz per screen unless forced). */
  private paintAll(force = false): void {
    const now = performance.now();
    for (const s of this.screens.values()) {
      if (!force && !s.onCamera) continue;
      const model = this.hub.get(s.place.source);
      const hov = this.hovered === s.place.id;
      const key = `${model.updatedAt}|${model.state}|${hov}|${s.place.source}|${s.place.roomName}`;
      if (key === s.paintedKey) continue;
      if (!force && !hov && now - s.paintedAt < 950) continue;
      s.paintedKey = key;
      s.paintedAt = now;
      paintPanel(s.canvas, model, { icon: SOURCES[s.place.source].icon, roomName: s.place.roomName, hover: hov, compact: !!this.opts.mobile, onIconReady: () => {
        s.paintedKey = "";
      } });
      s.tex.needsUpdate = true;
    }
  }

  // ── picking / hover ──────────────────────────────────────────────────────

  private ndc(e: PointerEvent): THREE.Vector2 {
    const r = this.scene.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  /** Screen id under the given NDC point (front face, nearest). */
  pick(ndc: THREE.Vector2, maxDist = Infinity): string | null {
    if (!this.screens.size) return null;
    this.raycaster.setFromCamera(ndc, this.scene.camera);
    return pickScreen(this.raycaster, [...this.screens.values()].map((s) => s.mesh), maxDist);
  }

  private screenAtCenter(): string | null {
    return this.pick(new THREE.Vector2(0, 0), 12);
  }

  private walkLook(): boolean {
    return this.scene.cameraMode === "walk" && this.scene.rig.input.phase === "look";
  }

  private onMove = (e: PointerEvent): void => {
    const now = performance.now();
    // The scene's own hover handler resets the cursor; keep the pointer while a screen is hovered.
    if (this.hovered) this.scene.renderer.domElement.style.cursor = "pointer";
    if (now - this.lastMove < 40) {
      if (this.hovered) this.placeCard(e);
      return;
    }
    this.lastMove = now;
    if (this.walkLook() || this.openId) return this.setHover(null);
    const id = this.pick(this.ndc(e));
    this.setHover(id, e);
    if (id) this.scene.renderer.domElement.style.cursor = "pointer";
  };

  private onLeave = (): void => this.setHover(null);

  private onDown = (e: PointerEvent): void => {
    this.down = { x: e.clientX, y: e.clientY, t: performance.now() };
  };

  /** Walk "free" mode: the scene ignores furniture clicks, so screens handle their own. */
  private onUp = (e: PointerEvent): void => {
    const d = this.down;
    this.down = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || performance.now() - d.t > 600) return;
    if (this.scene.cameraMode !== "walk" || this.walkLook()) return;
    const id = this.pick(this.ndc(e), 14);
    if (id) this.interactScreen(id);
  };

  private setHover(id: string | null, e?: PointerEvent): void {
    if (id !== this.hovered) {
      const prev = this.hovered ? this.screens.get(this.hovered) : null;
      if (prev?.glow) prev.glow.visible = false;
      this.hovered = id;
      const s = id ? this.screens.get(id) : null;
      if (s?.glow) {
        s.glow.visible = true;
        (s.glow.material as THREE.MeshBasicMaterial).opacity = 0.42;
      }
      if (!id && !this.openId) this.scene.renderer.domElement.style.cursor = "";
      this.paintAll();
    }
    if (!id) {
      this.card.classList.remove("on");
      return;
    }
    this.renderCard(id);
    if (e) this.placeCard(e);
  }

  private renderCard(id: string): void {
    const s = this.screens.get(id)!;
    const m = this.hub.get(s.place.source);
    const k = headline(m);
    const tone = m.state === "live" ? TONE.good : m.state === "loading" ? TONE.info : m.state === "error" ? TONE.bad : TONE.muted;
    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
    const body =
      m.state === "live" && k.length
        ? `<div class="g">${k.map((x) => `<div><div class="k">${esc(x.label)}</div><div class="v">${esc(x.value)}</div></div>`).join("")}</div>`
        : `<div class="msg">${esc(m.state === "loading" ? "Loading live data…" : (m.message ?? "Not connected"))}</div>`;
    this.card.innerHTML = `<h4>${esc(m.title)}</h4><div class="rm"><span class="dot" style="background:${tone}"></span>${esc(s.place.roomName)} · ${esc(m.state === "live" ? "live" : m.state.replace("-", " "))}</div>${body}<div class="cta">${m.state === "not-connected" ? "Click to connect" : "Click to open"}</div>`;
    this.card.classList.add("on");
  }

  private placeCard(e: PointerEvent): void {
    const host = this.scene.container;
    const r = host.getBoundingClientRect();
    const zoom = host.clientWidth > 0 ? r.width / host.clientWidth : 1;
    const x = (e.clientX - r.left) / zoom;
    const y = (e.clientY - r.top) / zoom;
    const cw = this.card.offsetWidth || 260;
    const ch = this.card.offsetHeight || 140;
    const W = host.clientWidth;
    const H = host.clientHeight;
    const left = x + 18 + cw > W - 8 ? x - cw - 18 : x + 18;
    const top = Math.min(Math.max(8, y + 16), H - ch - 8);
    this.card.style.transform = `translate(${Math.round(Math.max(8, left))}px,${Math.round(top)}px)`;
    this.card.style.left = "0";
    this.card.style.top = "0";
  }

  // ── modal ────────────────────────────────────────────────────────────────

  private openModal(s: LiveScreen): void {
    this.setHover(null);
    if (this.scene.cameraMode === "walk") this.scene.rig.freeMouse();
    this.openId = s.place.id;
    const def = SOURCES[s.place.source];
    void this.hub.refresh(s.place.source, true)?.then(() => this.tick());
    if (!this.modal) {
      this.modal = document.createElement("o3d-screen-modal") as O3dScreenModal;
      this.modal.addEventListener("close", () => this.closeModal());
      this.modal.addEventListener("refresh", () => void this.hub.refresh(this.screens.get(this.openId ?? "")?.place.source ?? s.place.source, true)?.then(() => this.tick()));
      this.modal.addEventListener("set-source", (ev) => void this.changeSource((ev as CustomEvent<{ source: WallScreenSourceId }>).detail.source));
      this.opts.host.appendChild(this.modal);
    }
    this.modal.mobile = !!this.opts.mobile;
    this.modal.placement = s.place;
    this.modal.def = def;
    this.modal.model = this.hub.get(s.place.source);
    this.modal.open = true;
    writeScreenParam(s.place.id);
  }

  closeModal(): void {
    if (!this.openId) return;
    this.openId = null;
    if (this.modal) this.modal.open = false;
    writeScreenParam(null);
    this.scene.renderer.domElement.focus();
  }

  get openScreen(): string | null {
    return this.openId;
  }

  private async changeSource(source: WallScreenSourceId): Promise<void> {
    const s = this.openId ? this.screens.get(this.openId) : null;
    if (!s || !isWallScreenSource(source)) return;
    const place = { ...s.place };
    // Show it right away…
    this.origSetLayout(withWallScreens(setScreenSource(this.scene.layout, place.roomId, place.id, source)));
    this.rescan();
    const now = this.screens.get(place.id);
    if (now && this.modal) {
      this.modal.placement = now.place;
      this.modal.def = SOURCES[source];
      this.modal.model = this.hub.get(source);
      void this.hub.refresh(source, true)?.then(() => this.tick());
    }
    // …then persist (same office.layout.* RPCs the office editor / office tool use).
    try {
      await (this.opts.saveSource ?? this.defaultSave)(place, source);
    } catch (err) {
      console.warn("[office3d] couldn't save screen source", err);
      if (this.modal) this.modal.note = `Shown now, but not saved: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private defaultSave = async (p: ScreenPlacement, source: WallScreenSourceId): Promise<void> => {
    const rpc = this.opts.rpc();
    if (!rpc) throw new Error("gateway not connected");
    const res = (await rpc("office.layout.get", {})) as { layout?: OfficeLayoutWithScreens } & OfficeLayoutWithScreens;
    const layout = (res?.layout ?? res) as OfficeLayoutWithScreens;
    if (!layout?.id) throw new Error("no saved office layout");
    const room = layout.rooms?.find((r) => r.id === p.roomId);
    const item = room?.furniture.find((f) => f.id === p.id) as (OfficeLayout["rooms"][number]["furniture"][number] & { screen?: string }) | undefined;
    if (item) item.screen = source;
    layout.wallScreens = { ...(layout.wallScreens ?? {}), [p.id]: source };
    await rpc("office.layout.save", { layout });
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    const canvas = this.scene.renderer.domElement;
    canvas.removeEventListener("pointermove", this.onMove);
    canvas.removeEventListener("pointerleave", this.onLeave);
    canvas.removeEventListener("pointerdown", this.onDown);
    canvas.removeEventListener("pointerup", this.onUp);
    this.scene.setLayout = this.origSetLayout;
    if (this.origInteract) (this.scene as unknown as { interact: () => string | null }).interact = this.origInteract;
    for (const s of this.screens.values()) {
      s.tex.dispose();
      s.mat.dispose();
    }
    this.screens.clear();
    this.card.remove();
    this.style.remove();
    this.modal?.remove();
    this.modal = null;
  }
}

function writeScreenParam(id: string | null): void {
  if (typeof history === "undefined" || typeof location === "undefined") return;
  try {
    history.replaceState(history.state, "", withScreenParam(location.href, id));
  } catch {
    /* ignore */
  }
}

export function attachWallScreens(scene: OfficeScene, opts: WallScreensOptions): WallScreens {
  const ws = new WallScreens(scene, opts);
  (window as unknown as { __office3dScreens?: WallScreens }).__office3dScreens = ws;
  return ws;
}
