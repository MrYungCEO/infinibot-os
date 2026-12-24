/**
 * NativeOfficeScene — the agent office on expo-gl.
 *
 * Same layout, rooms, seats, nav grid, agent behaviour and journeys as the web
 * office (scene-builder / agents / role-rooms / journey-points); drawing is a
 * baked, mostly-static scene in a few dozen cheap draw calls (bake.ts), agents
 * are instanced (avatar-batch.ts) and all text is one GL call (text.ts).
 *
 * Touch input arrives as method calls from the React Native host; nothing here
 * touches the DOM or React.
 */
import * as THREE from "three";
import { OfficeAgents, type Occupant } from "../agents";
import { STATUS_LABEL, type OfficeAgentData } from "../agent-binding";
import type { Beat } from "../comms-model";
import { auditSpotsFor, errandForCue, exitPointFor, type JourneyCue } from "../journey-points";
import type { ReviewRow } from "../office-comms";
import { roomAt } from "../plan";
import { roomWithRole } from "../role-rooms";
import { PHASE_CSS, PHASE_LABEL, VERDICT_CSS, VERDICT_TEXT } from "../run-phase";
import { STATUS_COLORS, ringPulse } from "../avatar-pose";
import type { LightingMode, OfficeLayout } from "../types";
import type { PanelModel, WallScreenSourceId } from "../wall-screens/types";
import { Avatar } from "./avatar-lite";
import { AvatarBatch, SpriteBatch, SunShadows, type DrawnAvatar } from "./avatar-batch";
import { bakeOffice, type BakedOffice } from "./bake";
import { DeskScreens, OUT_DISPLAY } from "../desk-screens";
import { MODES } from "../lighting-modes";
import type { PhaseInfo } from "../run-phase";
import { detailTexture, forgetSurfaces, paintSurfaces } from "./patterns";
import { PANEL_H, PANEL_W, paintModel, paintReviews } from "./panel-paint";
import { TouchRig, type RigMode } from "./rig";
import { shared } from "./shaders";
import { LabelLayer, MAX_ANCHORS, QuadList, cssHex, fitText, panelMesh, rgba, textWidth } from "./text";

/** Whether to draw now when capped at `fps`. The first frame (no `last`) always draws. */
export function frameDue(now: number, last: number, fps: number): boolean {
  return fps >= 60 || !last || now - last >= 1000 / fps - 4;
}

/**
 * Low Power Mode caps apps at 30 frames a second. That looks like a slow phone,
 * except that drawing fewer pixels changes nothing: frames keep arriving every
 * 33 ms, evenly. Then sharpness is given back and the pace accepted.
 */
export function looksCapped(ms: number, worst: number, atLowest: boolean): boolean {
  return atLowest && ms > 31 && ms < 36 && worst < 45;
}

export type QualitySetting = "auto" | "high" | "battery";

export interface GLHost {
  gl: WebGL2RenderingContext;
  canvas: HTMLCanvasElement;
  /** Layout size in points. */
  size(): { w: number; h: number };
  /** Screen pixels per point. */
  dpr: number;
  present(): void;
}

export type OfficePick =
  | { kind: "agent"; id: string }
  | { kind: "screen"; id: string; source: WallScreenSourceId | null; roomId: string }
  | { kind: "reviews" }
  | { kind: "furniture"; id: string; type: string; roomId: string }
  | { kind: "floor"; x: number; z: number; roomId: string | null };

export interface SceneEvents {
  onProgress?(p: number): void;
  onReady?(): void;
  onError?(e: unknown): void;
  onMode?(m: RigMode): void;
  onRoom?(id: string | null, name: string): void;
  /** Agent right in front of the walker (or null). */
  onNear?(id: string | null): void;
  /** A journey walk ended (feeds the comms director). */
  onArrived?(id: string, stage: string): void;
  /** Walk-to finished. */
  onReached?(p: OfficePick): void;
  onStep?(): void;
}

const IDLE_PHASE: PhaseInfo = { phase: "idle", label: "Idle" };

interface Tier { scale: number; min: number; fxaa: boolean; fps: number; blinds: boolean; near: number; maps: number }
const TIERS: Record<QualitySetting, Tier> = {
  auto: { scale: 1.6, min: 0.8, fxaa: true, fps: 60, blinds: true, near: 11, maps: 1536 },
  high: { scale: 2, min: 1.25, fxaa: true, fps: 60, blinds: true, near: 18, maps: 2048 },
  battery: { scale: 1, min: 0.7, fxaa: false, fps: 30, blinds: false, near: 6, maps: 1024 },
};
const FRAME_BUDGET = 1000 / 54;

const PACKET: Record<string, number> = { assign: 0x38bdf8, report: 0xf5c542, message: 0xb48bff };
interface Arc { from: THREE.Vector3; to: THREE.Vector3; t: number; dur: number; color: number; text: string }
interface Burst { x: number; z: number; t: number; color: number; big: boolean }
interface LabelItem { id: string; kind: "agent" | "room"; w: number; h: number; pri: number; shown: number; sx: number; sy: number; up: number }

export class NativeOfficeScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(42, 1, 0.12, 600);
  readonly rig: TouchRig;
  layout: OfficeLayout | null = null;
  baked: BakedOffice | null = null;
  agents: OfficeAgents | null = null;
  quality: QualitySetting = "auto";
  lighting: LightingMode = "night";
  /** Live frame numbers (poll them; nothing is pushed per frame). */
  readonly stats = { fps: 0, frameMs: 0, cpuMs: 0, calls: 0, triangles: 0, scale: 1, vertices: 0, frames: 0, worst: 0, powerSave: false };

  private data: OfficeAgentData[] = [];
  private cues: JourneyCue[] = [];
  private auditSpots: Array<{ x: number; z: number; rot: number }> = [];
  private exitPoint: { x: number; z: number } | null = null;
  private batch = new AvatarBatch(48);
  private decals = new SpriteBatch(144, false);
  private sunShade = new SunShadows(48);
  private halos = new SpriteBatch(160, true);
  private screens = new DeskScreens(OUT_DISPLAY);
  private deskPhase = new Map<string, PhaseInfo>();
  private glow = new SpriteBatch(96, true);
  private labels = new LabelLayer();
  private labelSig = "";
  private labelItems: LabelItem[] = [];
  private labelAt = 0;
  private declutterAt = 0;
  private panels = new Map<string, { mesh: THREE.Mesh; key: string }>();
  private models = new Map<WallScreenSourceId, PanelModel>();
  private reviews: ReviewRow[] = [];
  private reviewPanel: { mesh: THREE.Mesh; matrix: THREE.Matrix4; w: number; center: THREE.Vector3; normal: THREE.Vector3 } | null = null;
  private arcs: Arc[] = [];
  private bursts: Burst[] = [];
  private job: Generator<number, BakedOffice, void> | null = null;
  private jobLayout: OfficeLayout | null = null;
  private jobFrame = true;
  private active = false;
  private raf = 0;
  private last = 0;
  private time = 0;
  private scale = 1.6;
  private accMax = 0;
  private slow = 0;
  private capped = 0;
  private fast = 0;
  private acc = 0;
  private accN = 0;
  private accAt = 0;
  private rt: THREE.WebGLRenderTarget | null = null;
  private blitScene = new THREE.Scene();
  private blitCam = new THREE.Camera();
  private blit: THREE.ShaderMaterial;
  private overlay = new THREE.Scene();
  private frustum = new THREE.Frustum();
  private m4 = new THREE.Matrix4();
  private v = new THREE.Vector3();
  private sph = new THREE.Sphere();
  private ray = new THREE.Raycaster();
  private selected: string | null = null;
  private room: string | null = null;
  private near: string | null = null;
  private pending: OfficePick | null = null;
  private insets = { top: 0, bottom: 0 };
  private disposed = false;
  private shadowColor = new THREE.Color();

  constructor(readonly host: GLHost, readonly ev: SceneEvents = {}, opts: { quality?: QualitySetting; lighting?: LightingMode; reducedMotion?: boolean } = {}) {
    this.renderer = new THREE.WebGLRenderer({ canvas: host.canvas, context: host.gl, antialias: false, alpha: false, depth: true, stencil: false, powerPreference: "high-performance" });
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;
    this.renderer.shadowMap.enabled = false;
    this.renderer.toneMapping = THREE.NoToneMapping;
    // Shaders already write display colours.
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.sortObjects = true;
    this.scene.matrixWorldAutoUpdate = false;
    this.scene.add(this.batch.group, this.sunShade.mesh, this.decals.mesh, this.glow.mesh, this.halos.mesh, this.screens.group);
    this.halos.mesh.renderOrder = 7;
    this.overlay.add(this.labels.mesh);
    this.rig = new TouchRig(this.camera, !!opts.reducedMotion);
    this.rig.onArrive = () => {
      const p = this.pending;
      this.pending = null;
      if (p) this.ev.onReached?.(p);
    };
    this.rig.onStep = () => this.ev.onStep?.();
    this.blit = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { uT: { value: null }, uPx: { value: new THREE.Vector2() }, uAA: { value: 1 } },
      vertexShader: `varying vec2 vUv2; void main(){ vUv2 = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      // Compact FXAA: only edge pixels pay for the extra taps.
      fragmentShader: `uniform sampler2D uT; uniform vec2 uPx; uniform float uAA; varying vec2 vUv2;
        float L(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }
        void main(){ vec3 m = texture2D(uT, vUv2).rgb;
          if (uAA > 0.5) {
            float nw = L(texture2D(uT, vUv2 + vec2(-0.5, -0.5) * uPx).rgb), ne = L(texture2D(uT, vUv2 + vec2(0.5, -0.5) * uPx).rgb);
            float sw = L(texture2D(uT, vUv2 + vec2(-0.5, 0.5) * uPx).rgb), se = L(texture2D(uT, vUv2 + vec2(0.5, 0.5) * uPx).rgb), c = L(m);
            float lo = min(c, min(min(nw, ne), min(sw, se))), hi = max(c, max(max(nw, ne), max(sw, se)));
            if (hi - lo > max(0.045, hi * 0.11)) {
              vec2 d = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
              d = clamp(d / (min(abs(d.x), abs(d.y)) + max((nw + ne + sw + se) * 0.03125, 0.0078)), -6.0, 6.0) * uPx;
              vec3 a = 0.5 * (texture2D(uT, vUv2 - d / 6.0).rgb + texture2D(uT, vUv2 + d / 6.0).rgb);
              vec3 b = a * 0.5 + 0.25 * (texture2D(uT, vUv2 - d * 0.5).rgb + texture2D(uT, vUv2 + d * 0.5).rgb);
              float lb = L(b); m = (lb < lo || lb > hi) ? a : b;
            }
          }
          gl_FragColor = vec4(m, 1.0); }`,
    });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const q = new THREE.Mesh(tri, this.blit);
    q.frustumCulled = false;
    this.blitScene.add(q);
    this.lighting = opts.lighting ?? "night";
    // Browsers can take the graphics context away and give it back empty (a phone app never does).
    (host.canvas as Partial<HTMLCanvasElement>).addEventListener?.("webglcontextrestored", this.restored);
    this.setQuality(opts.quality ?? "auto");
    this.resize();
  }

  private restored = (): void => {
    if (this.disposed || !this.baked) return;
    forgetSurfaces(this.renderer);
    paintSurfaces(this.renderer);
    this.baked.maps.draw(this.renderer, TIERS[this.quality].maps);
  };

  // ── Lifecycle ────────────────────────────────────────────────────────────

  setActive(on: boolean): void {
    if (this.disposed || on === this.active || (on && this.failed)) return;
    this.active = on;
    if (on) {
      this.last = 0;
      this.raf = requestAnimationFrame(this.frame);
    } else {
      cancelAnimationFrame(this.raf);
      this.rig.move = { x: 0, y: 0, run: false };
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.setActive(false);
    this.disposed = true;
    (this.host.canvas as Partial<HTMLCanvasElement>).removeEventListener?.("webglcontextrestored", this.restored);
    this.agents?.dispose();
    this.baked?.dispose();
    for (const p of this.panels.values()) p.mesh.geometry.dispose();
    this.reviewPanel?.mesh.geometry.dispose();
    this.batch.dispose();
    this.decals.dispose();
    this.glow.dispose();
    this.halos.dispose();
    this.sunShade.dispose();
    this.screens.dispose();
    this.labels.dispose();
    this.rt?.dispose();
    this.blit.dispose();
    this.renderer.dispose();
  }

  setQuality(q: QualitySetting): void {
    this.quality = q;
    const t = TIERS[q];
    this.scale = Math.min(t.scale, this.host.dpr);
    this.slow = this.fast = 0;
    if (this.baked) this.applyTier();
    this.resize();
  }
  private applyTier(): void {
    const b = this.baked?.group.getObjectByName("blinds");
    if (b) b.visible = TIERS[this.quality].blinds;
    const maps = this.baked?.maps;
    if (maps && maps.size !== TIERS[this.quality].maps) maps.draw(this.renderer, TIERS[this.quality].maps);
  }
  /** Overview: a model on a warm backdrop. Walking: ceilings, sky and the land outside. */
  private stage(walking: boolean): void {
    const b = this.baked;
    if (!b) return;
    b.ceilings.visible = b.world.visible = walking;
    b.orbit.visible = !walking;
    shared.uFogD.value = walking ? MODES[this.lighting].fogDensity : 0;
  }
  /** Upload and compile what only walking shows, so the first step does not stutter. */
  private warm(): void {
    const b = this.baked!;
    const r = this.renderer;
    const rt = new THREE.WebGLRenderTarget(8, 8, { depthBuffer: true });
    const back: THREE.Object3D[] = [];
    b.group.traverse((o) => {
      if (o.frustumCulled) {
        o.frustumCulled = false;
        back.push(o);
      }
    });
    b.ceilings.visible = b.world.visible = b.orbit.visible = true;
    r.setRenderTarget(rt);
    r.render(this.scene, this.camera);
    r.setRenderTarget(null);
    for (const o of back) o.frustumCulled = true;
    rt.dispose();
  }

  setLighting(m: LightingMode): void {
    if (m === this.lighting) return;
    this.lighting = m;
    if (this.layout) this.setLayout(this.layout, false);
  }

  /** Build (or rebuild) the office a few ms per frame; the old one stays up meanwhile. */
  setLayout(layout: OfficeLayout, frame = true): void {
    this.jobLayout = layout;
    this.jobFrame = frame || !this.baked;
    this.job = bakeOffice(layout, this.lighting);
    this.ev.onProgress?.(0);
  }

  private runJob(): void {
    const t0 = performance.now();
    // First build: spend most of the frame on it; rebuilds share with rendering.
    const budget = this.baked ? 7 : 24;
    try {
      while (this.job && performance.now() - t0 < budget) {
        const r = this.job.next();
        if (r.done) {
          this.job = null;
          this.adopt(r.value);
        } else this.ev.onProgress?.(r.value);
      }
    } catch (e) {
      this.job = null;
      this.ev.onError?.(e);
    }
  }

  private adopt(b: BakedOffice): void {
    const first = !this.baked;
    this.baked?.dispose();
    for (const p of this.panels.values()) {
      p.mesh.removeFromParent();
      p.mesh.geometry.dispose();
    }
    this.panels.clear();
    this.baked = b;
    this.layout = this.jobLayout;
    shared.uDetail.value = detailTexture();
    paintSurfaces(this.renderer);
    this.scene.add(b.group);
    b.group.updateMatrixWorld(true);
    b.group.matrixAutoUpdate = false;
    this.applyTier();
    this.halos.begin();
    for (const h of b.halos) this.halos.push(h.x, h.y, h.z, h.size, h.color, h.alpha);
    this.halos.end();
    this.screens.setMonitors(b.office.monitors);
    this.warm();
    this.stage(this.rig.walking);
    this.stats.vertices = b.stats.vertices;
    this.rig.nav = b.office.nav;
    this.auditSpots = auditSpotsFor(b.layout, b.office);
    this.exitPoint = exitPointFor(b.layout, b.office);
    if (this.agents) this.agents.setOffice(b.office);
    else {
      this.agents = new OfficeAgents(b.office);
      this.agents.onArrive = (id, stage) => this.ev.onArrived?.(id, stage);
    }
    this.agents.entry = this.exitPoint;
    if (this.data.length) this.agents.sync(this.data);
    this.mountReviews();
    this.paintScreens();
    this.labelSig = "";
    if (first || this.jobFrame) this.fit(first);
    this.rig.touch();
    this.ev.onReady?.();
  }

  // ── Data ─────────────────────────────────────────────────────────────────

  setAgents(list: OfficeAgentData[]): void {
    this.data = list;
    this.agents?.sync(list);
    if (this.selected) this.mark(this.selected);
  }

  setJourneys(cues: readonly JourneyCue[]): void {
    const next = new Set(cues.map((c) => c.id));
    for (const c of this.cues) if (!next.has(c.id)) this.agents?.setErrand(c.id, null);
    this.cues = [...cues];
    let k = 0;
    for (const c of cues) {
      const inAudit = c.stage === "to-audit" || c.stage === "audit" || c.stage === "verdict";
      this.agents?.setErrand(c.id, errandForCue(c, inAudit ? k++ : 0, this.auditSpots, this.exitPoint, (id) => this.agents?.positionOf(id) ?? null));
    }
  }

  playBeat(b: Beat): void {
    if (b.kind === "assign" || b.kind === "report" || b.kind === "message") {
      const from = this.headOf(b.from);
      const to = this.headOf(b.to);
      if (!from || !to || this.arcs.length > 10) return;
      this.arcs.push({ from, to, t: 0, dur: Math.min(2.6, 1.1 + from.distanceTo(to) * 0.05), color: PACKET[b.kind]!, text: b.text });
      if (b.kind !== "message") this.burst(to.x, to.z, PACKET[b.kind]!, true);
      return;
    }
    const p = this.agents?.positionOf(b.key);
    if (!p) return;
    if (b.kind === "burst") this.burst(p.x, p.z, b.success ? 0x3ddc84 : 0xff4d4d, true);
    else this.burst(p.x, p.z, cssHex(VERDICT_CSS[b.verdict]), true);
  }
  pulse(id: string, color: number): void {
    const p = this.agents?.positionOf(id);
    if (p) this.burst(p.x, p.z, color, false);
  }
  private burst(x: number, z: number, color: number, big: boolean): void {
    if (this.bursts.length < 24) this.bursts.push({ x, z, t: 0, color, big });
  }
  private headOf(id: string): THREE.Vector3 | null {
    if (id === "__auditor") return this.reviewPanel ? this.reviewPanel.center.clone() : null;
    const o = this.agents?.occupants.get(id);
    return o ? this.agents!.anchor(o) : null;
  }

  setScreenModel(m: PanelModel): void {
    this.models.set(m.source, m);
    this.paintScreens(m.source);
  }
  setReviewRows(rows: readonly ReviewRow[]): void {
    const key = (r: readonly ReviewRow[]) => r.map((x) => `${x.key}:${x.stage}:${x.verdict ?? ""}`).join("|");
    if (key(rows) === key(this.reviews)) return;
    this.reviews = [...rows];
    this.mountReviews();
  }
  /** Sources somebody could read right now (for the host's polling). */
  visibleSources(): WallScreenSourceId[] {
    const out = new Set<WallScreenSourceId>();
    for (const s of this.baked?.screens ?? []) {
      if (!s.source) continue;
      const p = this.panels.get(s.id);
      if (!p || this.inView(s.center, 1.5)) out.add(s.source);
    }
    return [...out];
  }

  private paintScreens(only?: WallScreenSourceId): void {
    if (!this.baked) return;
    for (const s of this.baked.screens) {
      if (!s.source || (only && s.source !== only)) continue;
      const m = this.models.get(s.source) ?? { source: s.source, title: "Loading", state: "loading" as const, kpis: [], rows: [], sources: [], updatedAt: 0 };
      const key = JSON.stringify([m.state, m.title, m.message, m.kpis, m.rows, m.segments, m.series?.values]);
      const cur = this.panels.get(s.id);
      if (cur?.key === key) continue;
      if (cur) {
        cur.mesh.removeFromParent();
        cur.mesh.geometry.dispose();
      }
      const mesh = panelMesh(paintModel(m), s.matrix, PANEL_W, PANEL_H, s.w);
      mesh.matrixWorld.copy(mesh.matrix);
      mesh.name = `screen:${s.id}`;
      this.scene.add(mesh);
      this.panels.set(s.id, { mesh, key });
    }
  }

  private mountReviews(): void {
    if (this.reviewPanel) {
      this.reviewPanel.mesh.removeFromParent();
      this.reviewPanel.mesh.geometry.dispose();
      this.reviewPanel = null;
    }
    const r = this.layout && roomWithRole(this.layout, "audit");
    if (!r) return;
    const w = Math.max(2.4, Math.min(4.2, r.w - 1.6));
    const matrix = new THREE.Matrix4().makeTranslation(r.x + r.w / 2, 1.68, r.z + 0.2);
    const mesh = panelMesh(paintReviews(this.reviews), matrix, PANEL_W, PANEL_H, w);
    mesh.matrixWorld.copy(mesh.matrix);
    this.scene.add(mesh);
    this.reviewPanel = { mesh, matrix, w, center: new THREE.Vector3().setFromMatrixPosition(matrix), normal: new THREE.Vector3(0, 0, 1) };
  }

  // ── Camera ───────────────────────────────────────────────────────────────

  private frameBox(): THREE.Box3 {
    const b = new THREE.Box3();
    for (const i of this.baked!.office.rooms.values()) if (!i.openAir) b.union(i.box);
    if (b.isEmpty()) b.copy(this.baked!.office.bounds);
    return b;
  }
  /** Points covered by overlays (the overview fits into what's left). */
  setInsets(top: number, bottom: number): void {
    if (top === this.insets.top && bottom === this.insets.bottom) return;
    this.insets = { top, bottom };
    if (this.rig.framed) this.fit(true);
  }
  private fit(instant = false): void {
    if (!this.baked) return;
    const h = Math.max(1, this.host.size().h);
    this.rig.frame(this.frameBox(), { top: Math.min(0.4, this.insets.top / h), bottom: Math.min(0.4, this.insets.bottom / h) }, instant);
  }
  overview(): void {
    if (!this.baked) return;
    this.rig.release();
    if (this.rig.walking) this.exitWalk();
    this.fit();
  }
  focusRoom(id: string): void {
    const i = this.baked?.office.rooms.get(id);
    if (!i) return;
    if (this.rig.walking) {
      this.startWalk(id);
      return;
    }
    this.rig.release();
    const s = Math.max(i.room.w / Math.min(1, this.camera.aspect * 1.1), i.room.d);
    this.rig.flyTo(i.center.clone().setY(0.8), s * 1.15 + 3.5, { pol: 0.72 });
  }
  followAgent(id: string | null): void {
    if (!id) {
      this.rig.release();
      this.ev.onMode?.(this.rig.mode);
      return;
    }
    if (this.rig.walking) this.exitWalk();
    this.rig.followPos(() => this.agents?.positionOf(id) ?? null);
    this.ev.onMode?.(this.rig.mode);
  }
  startWalk(roomId?: string): void {
    const b = this.baked;
    if (!b) return;
    let p: { x: number; z: number } | null = null;
    let look: THREE.Vector3 | null = null;
    if (roomId && b.office.rooms.has(roomId)) {
      const i = b.office.rooms.get(roomId)!;
      // Step in at the end of the room that shows most of it, never right behind somebody's chair.
      let best = -Infinity;
      for (const [u, v] of [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]] as const) {
        const free = b.office.nav.nearestFree(i.center.x + u * Math.max(0, i.room.w / 2 - 1), i.center.z + v * Math.max(0, i.room.d / 2 - 1), 2);
        if (!free || roomAt(this.layout!, free[0], free[1])?.id !== roomId) continue;
        const [x, z] = free;
        const far = Math.hypot(i.center.x - x, i.center.z - z);
        let room = 3;
        for (const o of this.agents?.occupants.values() ?? []) {
          const q = this.agents!.positionOf(o.data.id);
          if (!q) continue;
          const dx = q.x - x, dz = q.z - z, d = Math.hypot(dx, dz);
          // Only people in front of the camera are in the way.
          if (far < 0.1 || (dx * (i.center.x - x) + dz * (i.center.z - z)) / (d * far + 1e-6) > 0.3) room = Math.min(room, d);
        }
        const score = room * 2 + Math.min(far, 5);
        if (score > best) {
          best = score;
          p = { x, z };
        }
      }
      if (!p) {
        const free = b.office.nav.nearestFree(i.center.x, i.center.z, 6);
        p = free ? { x: free[0], z: free[1] } : { x: i.center.x, z: i.center.z };
      }
      look = i.center.clone();
      if (Math.hypot(look.x - p.x, look.z - p.z) < 0.5) look = i.room.w >= i.room.d ? new THREE.Vector3(i.room.x + i.room.w, 1.5, i.center.z) : new THREE.Vector3(i.center.x, 1.5, i.room.z);
    } else {
      p = this.exitPoint;
      look = b.office.bounds.getCenter(new THREE.Vector3());
    }
    if (!p) p = { x: look.x, z: look.z };
    this.rig.walk(p.x, p.z, Math.atan2(p.x - look.x, p.z - look.z));
    this.stage(true);
    this.lens();
    this.ev.onMode?.("walk");
  }
  exitWalk(): void {
    this.rig.exitWalk();
    this.stage(false);
    this.setNear(null);
    this.pending = null;
    this.lens();
    this.ev.onMode?.(this.rig.mode);
  }
  /** Walk up to an agent; `onReached` fires when there. */
  walkToAgent(id: string): boolean {
    const p = this.agents?.positionOf(id);
    if (!p) return false;
    if (!this.rig.walking) this.startWalk();
    const me = this.camera.position;
    const look = new THREE.Vector3(p.x, 1.4, p.z);
    if (Math.hypot(me.x - p.x, me.z - p.z) < 1.8) {
      this.ev.onReached?.({ kind: "agent", id });
      return true;
    }
    const ok = this.rig.walkTo(p.x, p.z, look, 1.5);
    this.pending = ok ? { kind: "agent", id } : null;
    return ok;
  }
  walkToPoint(x: number, z: number, look: THREE.Vector3 | null, then: OfficePick | null = null): boolean {
    const free = this.rig.nav?.nearestFree(x, z, 3) ?? [x, z];
    const ok = this.rig.walkTo(free[0], free[1], look);
    this.pending = ok ? then : null;
    return ok;
  }
  /** Stand in front of a wall screen. */
  approachScreen(id: string): boolean {
    const s = this.baked?.screens.find((x) => x.id === id);
    if (!s) return false;
    const d = 1.9;
    return this.walkToPoint(s.center.x + s.normal.x * d, s.center.z + s.normal.z * d, s.center.clone(), { kind: "screen", id: s.id, source: s.source, roomId: s.roomId });
  }

  select(id: string | null): void {
    if (this.selected) this.agents?.occupants.get(this.selected)?.avatar.setSelected(false);
    this.selected = id;
    if (id) this.mark(id);
    this.labelSig = "";
  }
  private mark(id: string): void {
    this.agents?.occupants.get(id)?.avatar.setSelected(true);
  }

  // ── Picking ──────────────────────────────────────────────────────────────

  /** What is under a tap (layout points). */
  pick(x: number, y: number): OfficePick | null {
    const b = this.baked;
    if (!b || !this.agents) return null;
    const { w, h } = this.host.size();
    // Name tags first: they are what people aim for.
    for (const it of this.labelItems) if (it.kind === "agent" && it.shown > 0.4 && Math.abs(x - it.sx) < it.w / 2 + 6 && y > it.sy - it.h - 6 && y < it.sy + 6) return { kind: "agent", id: it.id };
    this.camera.updateMatrixWorld();
    this.ray.setFromCamera(new THREE.Vector2((x / w) * 2 - 1, 1 - (y / h) * 2), this.camera);
    const far = this.rig.walking ? 16 : Infinity;
    const r = this.ray.ray;
    const hitAgent = this.agents.pick(this.ray);
    const hits: Array<{ d: number; p: OfficePick }> = [];
    const at = (d: number, p: OfficePick) => d < far && hits.push({ d, p });
    if (hitAgent) at(this.agents.positionOf(hitAgent)!.distanceTo(r.origin) - 0.6, { kind: "agent", id: hitAgent });
    const plane = (c: THREE.Vector3, n: THREE.Vector3, pw: number, ph: number, p: OfficePick) => {
      const den = r.direction.dot(n);
      if (den > -0.05) return;
      const t = this.v.copy(c).sub(r.origin).dot(n) / den;
      if (t < 0) return;
      const q = r.at(t, new THREE.Vector3()).sub(c);
      if (Math.abs(q.y) < ph / 2 + 0.1 && Math.hypot(q.x, q.z) < pw / 2 + 0.1) at(t - 0.2, p);
    };
    for (const s of b.screens) plane(s.center, s.normal, s.w, s.h, { kind: "screen", id: s.id, source: s.source, roomId: s.roomId });
    if (this.reviewPanel) plane(this.reviewPanel.center, this.reviewPanel.normal, this.reviewPanel.w, (this.reviewPanel.w * PANEL_H) / PANEL_W, { kind: "reviews" });
    for (const f of b.office.furniture) {
      if (f.type === "wall-screen" || f.type === "screen" || f.type === "tv" || /rug|carpet/.test(f.type)) continue;
      const p = r.intersectBox(f.box, this.v);
      if (p) at(p.distanceTo(r.origin), { kind: "furniture", id: f.id, type: f.type, roomId: f.roomId });
    }
    if (r.direction.y < -0.01) {
      const t = -r.origin.y / r.direction.y;
      const p = r.at(t, new THREE.Vector3());
      at(t, { kind: "floor", x: p.x, z: p.z, roomId: this.layout ? (roomAt(this.layout, p.x, p.z)?.id ?? null) : null });
    }
    hits.sort((a, c) => a.d - c.d);
    return hits[0]?.p ?? null;
  }
  /** Where to stand to use a piece of furniture. */
  standAt(furnitureId: string): { x: number; z: number; look: THREE.Vector3 } | null {
    const f = this.baked?.office.furniture.find((x) => x.id === furnitureId);
    const nav = this.rig.nav;
    if (!f || !nav) return null;
    const c = f.box.getCenter(new THREE.Vector3());
    const me = this.camera.position;
    const dx = me.x - c.x;
    const dz = me.z - c.z;
    const l = Math.hypot(dx, dz) || 1;
    const reach = Math.hypot(f.box.max.x - f.box.min.x, f.box.max.z - f.box.min.z) / 2 + 0.5;
    const p = nav.nearestFree(c.x + (dx / l) * reach, c.z + (dz / l) * reach, 4);
    return p ? { x: p[0], z: p[1], look: c.setY(Math.max(0.9, Math.min(1.5, f.box.max.y))) } : null;
  }

  // ── Frame ────────────────────────────────────────────────────────────────

  private lens(): void {
    const { w, h } = this.host.size();
    const a = w / Math.max(1, h);
    this.camera.aspect = a;
    this.camera.fov = this.rig.walking ? (a < 1 ? 74 : 58) : a < 1 ? 46 : 38;
    this.camera.near = this.rig.walking ? 0.08 : 0.6;
    this.camera.updateProjectionMatrix();
    this.rig.touch();
  }

  /** Layout size changed (rotation, split view): no rebuild, nothing is lost. */
  resize(): void {
    const { w, h } = this.host.size();
    if (w < 2 || h < 2) return;
    this.renderer.setDrawingBufferSize(w, h, this.host.dpr);
    const s = Math.min(this.scale, this.host.dpr);
    const tw = Math.max(2, Math.round(w * s));
    const th = Math.max(2, Math.round(h * s));
    const aa = TIERS[this.quality].fxaa;
    const direct = !aa && s >= this.host.dpr - 0.01;
    if (direct) {
      this.rt?.dispose();
      this.rt = null;
    } else if (!this.rt) {
      this.rt = new THREE.WebGLRenderTarget(tw, th, { depthBuffer: true, stencilBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
      this.blit.uniforms.uT!.value = this.rt.texture;
    } else if (this.rt.width !== tw || this.rt.height !== th) this.rt.setSize(tw, th);
    this.blit.uniforms.uPx!.value.set(1 / tw, 1 / th);
    this.blit.uniforms.uAA!.value = aa ? 1 : 0;
    this.labels.viewport(w, h);
    this.stats.scale = s;
    this.lens();
    // The phone turned while looking at the whole office: fit it again.
    if (this.rig.framed) this.fit(true);
  }

  private frame = (now: number): void => {
    if (!this.active || this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    try {
      this.step(now);
    } catch (e) {
      this.fail(e);
    }
  };

  /**
   * An error thrown from requestAnimationFrame is fatal in a release app, so a
   * broken frame stops the scene and tells the host once.
   */
  private failed = false;
  private fail(e: unknown): void {
    if (this.failed) return;
    this.setActive(false);
    this.failed = true;
    this.ev.onError?.(e);
  }

  private step(now: number): void {
    const tier = TIERS[this.quality];
    if (!frameDue(now, this.last, tier.fps)) return;
    const since = this.last ? now - this.last : 16.7;
    this.last = now;
    if (this.job) this.runJob();
    if (!this.baked) return;
    this.tick(Math.min(0.1, since / 1000), since);
  }

  /** One frame (public for tests and benchmarks). */
  tick(dt: number, since = dt * 1000): void {
    const c0 = performance.now();
    this.time += dt;
    const t = this.time;
    shared.uTime.value = t;
    const walking = this.rig.walking;
    this.rig.update(dt);
    if (!walking) shared.uView.value.set(Math.sin(this.rig.az), Math.cos(this.rig.az));
    else shared.uView.value.set(0, 0);
    this.camera.updateMatrixWorld();
    this.m4.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    this.agents?.update(dt, t, performance.now(), this.camera);
    this.cullRooms();
    if (!this.rig.walking) this.aimBackdrop();
    this.liveScreens(t);
    this.drawAgents(t, dt);
    this.drawFx(dt);
    this.layoutLabels(t, dt);
    if (this.time - this.labelAt > 0.25) {
      this.labelAt = this.time;
      this.whereAmI();
    }

    const r = this.renderer;
    r.info.reset();
    r.setRenderTarget(this.rt);
    r.clear(true, true, false);
    r.render(this.scene, this.camera);
    if (this.rt) {
      r.setRenderTarget(null);
      r.render(this.blitScene, this.blitCam);
    }
    if (this.labels.mesh.visible) r.render(this.overlay, this.camera);
    this.host.present();
    this.measure(since, performance.now() - c0);
  }

  private measure(since: number, cpu: number): void {
    const s = this.stats;
    s.frames++;
    s.cpuMs += (cpu - s.cpuMs) * 0.05;
    s.calls = this.renderer.info.render.calls;
    s.triangles = this.renderer.info.render.triangles;
    if (since > 400) return; // came back from the background
    this.acc += since;
    this.accN++;
    this.accMax = Math.max(this.accMax, since);
    s.worst = Math.max(s.worst, since);
    if (this.acc < 500) return;
    s.frameMs = this.acc / this.accN;
    s.fps = Math.round(1000 / s.frameMs);
    // One hitch says nothing about fill rate: judge the resolution without it.
    const ms = this.accN > 8 ? (this.acc - this.accMax) / (this.accN - 1) : s.frameMs;
    const worst = this.accMax;
    this.acc = this.accN = this.accMax = 0;
    if (this.quality === "battery" || this.job) return;
    if (s.powerSave) {
      // Back to full speed (charger, setting off), or really too slow after all.
      if (ms < 24 || ms > 40) {
        s.powerSave = false;
        this.capped = 0;
      }
      return;
    }
    // Adaptive resolution: drop fast, come back slowly.
    const tier = TIERS[this.quality];
    this.capped = looksCapped(ms, worst, this.scale <= tier.min + 0.01) ? this.capped + 1 : 0;
    if (this.capped >= 3) {
      s.powerSave = true;
      this.slow = this.fast = 0;
      this.scale = Math.min(1.25, this.host.dpr);
      this.resize();
      return;
    }
    if (ms > FRAME_BUDGET) {
      this.fast = 0;
      if (++this.slow >= (ms > 25 ? 1 : 2) && this.scale > tier.min) {
        this.slow = 0;
        this.scale = Math.max(tier.min, this.scale * (ms > 28 ? 0.72 : 0.86));
        this.accAt = this.time;
        this.resize();
      }
    } else {
      this.slow = 0;
      const top = Math.min(tier.scale, this.host.dpr);
      if (ms < 17.4 && this.scale < top && this.time - this.accAt > 12 && ++this.fast >= 8) {
        this.fast = 0;
        this.accAt = this.time;
        this.scale = Math.min(top, this.scale * 1.12);
        this.resize();
      }
    }
  }

  private inView(p: THREE.Vector3, r: number): boolean {
    this.sph.center.copy(p);
    this.sph.radius = r;
    return this.frustum.intersectsSphere(this.sph);
  }

  /** Walking: only furnish rooms close enough to matter (walls hide the rest). */
  private cullRooms(): void {
    const b = this.baked!;
    const walk = this.rig.walking;
    const p = this.camera.position;
    for (const r of b.rooms) {
      if (!r.mesh) continue;
      r.mesh.visible = !walk || Math.hypot(p.x - r.center.x, p.z - r.center.z) - r.radius < 15;
    }
    for (const s of b.screens) {
      const m = this.panels.get(s.id)?.mesh;
      if (m) m.visible = p.distanceTo(s.center) < (walk ? 24 : 80) && this.v.copy(p).sub(s.center).dot(s.normal) > 0;
    }
  }

  private aimBackdrop(): void {
    const m = this.baked!.orbit.children[0] as THREE.Mesh | undefined;
    const u = (m?.material as THREE.ShaderMaterial | undefined)?.uniforms;
    if (!u) return;
    const e = this.camera.matrixWorld.elements;
    const k = Math.tan((this.camera.fov * Math.PI) / 360);
    u.uX!.value.set(e[0], e[1], e[2]).multiplyScalar(k * this.camera.aspect);
    u.uY!.value.set(e[4], e[5], e[6]).multiplyScalar(k);
    u.uZ!.value.set(-e[8]!, -e[9]!, -e[10]!);
  }

  /** Every desk monitor shows the state of whoever works there. */
  private liveScreens(t: number): void {
    this.deskPhase.clear();
    for (const o of this.agents!.occupants.values()) if (o.home) this.deskPhase.set(o.home.furnitureId, o.data.phase ?? IDLE_PHASE);
    this.screens.update(t, (id) => this.deskPhase.get(id), 1.2);
  }

  private drawn: DrawnAvatar[] = [];
  private lights = new Map<string, { c: THREE.Color; at: number }>();
  private drawAgents(t: number, _dt: number): void {
    const list = this.drawn;
    list.length = 0;
    this.decals.begin();
    this.sunShade.begin();
    const tier = TIERS[this.quality];
    const eye = this.camera.position;
    for (const o of this.agents!.occupants.values()) {
      const p = o.avatar.root.position;
      this.v.set(p.x, 0.9, p.z);
      if (!this.inView(this.v, 1.2)) continue;
      const d = eye.distanceTo(this.v);
      if (this.rig.walking && (d > 34 || d < 0.45)) continue;
      let l = this.lights.get(o.data.id);
      if (!l) this.lights.set(o.data.id, (l = { c: new THREE.Color(), at: -1 }));
      if (t - l.at > 0.12) {
        this.baked!.lightAt(p.x, p.z, this.shadowColor);
        const m = this.shadowColor;
        // Keep people readable in dark corners.
        const lum = Math.max(m.r, m.g, m.b, 1e-3);
        const k = Math.max(0.42, Math.min(2.2, lum * 1.15)) / lum;
        m.multiplyScalar(k);
        if (l.at < 0) l.c.copy(m);
        else l.c.lerp(m, 0.35);
        l.at = t;
      }
      const a = o.avatar as unknown as Avatar;
      list.push({ a, light: l.c, near: d < tier.near });
      this.sunShade.push(p.x, p.z, p.y < -0.2 ? 1.2 : 1.7);
      this.decals.push(p.x, 0.012, p.z, 0.46, 0, 1.75);
      const r = ringPulse(a.status, t, a.selected);
      this.decals.push(p.x, 0.02, p.z, 0.48 * r.scale, STATUS_COLORS[a.status] ?? STATUS_COLORS.idle!, r.opacity);
    }
    this.sunShade.end();
    this.batch.draw(list, t);
  }

  private drawFx(dt: number): void {
    for (const b of this.bursts) {
      b.t += dt / (b.big ? 1.3 : 0.8);
      const e = 1 - (1 - Math.min(1, b.t)) ** 3;
      this.decals.push(b.x, 0.026, b.z, 0.4 + e * (b.big ? 1.9 : 0.8), b.color, 0.9 * (1 - b.t));
    }
    this.bursts = this.bursts.filter((b) => b.t < 1);
    this.decals.end();
    this.glow.begin();
    for (const a of this.arcs) {
      a.t += dt / a.dur;
      const lift = 1.2 + a.from.distanceTo(a.to) * 0.16;
      for (let i = 0; i < 9; i++) {
        const u = a.t - i * 0.022;
        if (u < 0 || u > 1) continue;
        const e = u * u * (3 - 2 * u);
        this.glow.push(a.from.x + (a.to.x - a.from.x) * e, a.from.y + (a.to.y - a.from.y) * e + Math.sin(Math.PI * e) * lift, a.from.z + (a.to.z - a.from.z) * e, i ? 0.17 * (1 - i / 11) : 0.3, a.color, i ? 0.5 * (1 - i / 10) : 1);
      }
    }
    this.arcs = this.arcs.filter((a) => a.t < 1.25);
    this.glow.end();
  }

  // ── Labels ───────────────────────────────────────────────────────────────

  private buildLabels(): void {
    const q = new QuadList();
    const items: LabelItem[] = [];
    const occ = [...this.agents!.occupants.values()];
    for (const o of occ) {
      if (items.length >= MAX_ANCHORS) break;
      const d = o.data;
      const phase = d.phase?.phase ?? "idle";
      const busy = phase !== "idle";
      const sel = d.id === this.selected;
      q.anchor = items.length;
      const name = fitText(d.name, 13, 128);
      const color = cssHex(PHASE_CSS[phase], 0x8fa6c4);
      const status = d.phase?.verdict ? VERDICT_TEXT[d.phase.verdict as keyof typeof VERDICT_TEXT] : busy ? (d.phase?.label ?? PHASE_LABEL[phase]) : STATUS_LABEL[d.status];
      const sub = fitText(status, 10.5, 128);
      const task = (busy || sel) && this.agents!.bubble(o) ? fitText(this.agents!.bubble(o)!, 10.5, 168) : "";
      const w = Math.max(textWidth(name, 13) + 30, textWidth(sub, 10.5) + 30, task ? textWidth(task, 10.5) + 20 : 0);
      const h = task ? 50 : 35;
      q.rect(-w / 2, -h - 4, w, h, 9, rgba(0x0b0d13, 0.86));
      q.rect(-w / 2, -h - 4, w, h, 9, rgba(sel ? 0xe3c165 : busy ? color : 0xffffff, sel ? 1 : busy ? 0.7 : 0.16), 1);
      q.rect(-w / 2 + 9, -h + 3, 8, 8, 4, rgba(color));
      q.text(name, -w / 2 + 22, -h - 1.5, 13, rgba(0xf6f1e4));
      q.text(sub, -w / 2 + 22, -h + 14, 10.5, rgba(busy ? color : 0xa6afc0));
      if (task) q.text(task, -w / 2 + 10, -h + 29, 10.5, rgba(0xd9d3c4, 0.95));
      items.push({ id: d.id, kind: "agent", w, h: h + 4, pri: sel ? 100 : busy ? 60 : d.pinned ? 30 : 20, shown: this.labelItems.find((x) => x.id === d.id)?.shown ?? 0, sx: 0, sy: 0, up: 0 });
    }
    for (const r of this.layout!.rooms) {
      if (items.length >= MAX_ANCHORS) break;
      q.anchor = items.length;
      const name = fitText(r.name, 11, 150);
      const w = textWidth(name, 11) + 18;
      q.rect(-w / 2, -10, w, 20, 10, rgba(0x0b0d13, 0.62));
      q.text(name, 0, -7, 11, rgba(0xe9d9a8, 0.95), "c");
      items.push({ id: r.id, kind: "room", w, h: 20, pri: 40, shown: this.labelItems.find((x) => x.id === r.id)?.shown ?? 0, sx: 0, sy: 0, up: 2.4 });
    }
    this.labelItems = items;
    this.labels.set(q);
  }

  private labelWant = new Float32Array(MAX_ANCHORS);
  private labelDist = new Float32Array(MAX_ANCHORS);
  private layoutLabels(t: number, dt: number): void {
    let sig = `${this.selected}|${this.layout?.id}|${this.layout?.rooms.length}`;
    for (const o of this.agents!.occupants.values()) sig += `;${o.data.id},${o.data.phase?.phase},${o.data.phase?.label},${o.data.phase?.verdict},${o.data.name},${o.data.status === "idle" && o.data.id !== this.selected ? "" : (this.agents!.bubble(o) ?? "")}`;
    if (sig !== this.labelSig) {
      this.labelSig = sig;
      this.buildLabels();
    }
    const { w, h } = this.host.size();
    const walk = this.rig.walking;
    const eye = this.camera.position;
    const A = this.labels.anchors;
    const here = walk ? (roomAt(this.layout!, eye.x, eye.z)?.id ?? null) : null;
    for (let i = 0; i < this.labelItems.length; i++) {
      const it = this.labelItems[i]!;
      const a = A[i]!;
      if (it.kind === "agent") {
        const o = this.agents!.occupants.get(it.id);
        if (!o) {
          a.w = 0;
          continue;
        }
        this.agents!.anchor(o as Occupant, this.v);
        a.x = this.v.x;
        a.z = this.v.z;
        // Ease the height so tags don't jump when someone sits down.
        const y = this.v.y + (walk ? 0.02 : 0.1);
        a.y = a.y ? a.y + (y - a.y) * (1 - Math.exp(-dt * 8)) : y;
      } else {
        const c = this.baked!.office.rooms.get(it.id)!.center;
        a.set(c.x, it.up, c.z, a.w);
      }
      this.v.set(a.x, a.y, a.z);
      const d = eye.distanceTo(this.v);
      this.labelDist[i] = d;
      this.v.project(this.camera);
      const behind = this.v.z > 1;
      it.sx = (this.v.x * 0.5 + 0.5) * w;
      // Tags near the edge slide inwards instead of being cut off.
      const half = it.w / 2 + 6;
      if (!behind && it.kind === "agent" && it.sx > -20 && it.sx < w + 20 && half * 2 < w) {
        const shift = Math.max(half, Math.min(w - half, it.sx)) - it.sx;
        if (shift) {
          const k = (2 * d * Math.tan((this.camera.fov * Math.PI) / 360)) / h;
          const e = this.camera.matrixWorld.elements;
          a.x += e[0]! * shift * k;
          a.y += e[1]! * shift * k;
          a.z += e[2]! * shift * k;
          it.sx += shift;
        }
      }
      it.sy = (0.5 - this.v.y * 0.5) * h;
      this.labels.scales[i] = walk ? Math.max(0.72, Math.min(1.15, 5.5 / Math.max(2, d))) : 1;
      if (behind || it.sx < -60 || it.sx > w + 60 || it.sy < -10 || it.sy > h + 60) this.labelWant[i] = 0;
      else if (walk) this.labelWant[i] = it.kind === "agent" && (d < 3.5 || it.id === this.near || (d < 15 && here !== null && roomAt(this.layout!, a.x, a.z)?.id === here)) ? 1 : 0; // no tags through walls
      else if (t - this.declutterAt > 0.16) this.labelWant[i] = -1;
    }
    if (walk || t - this.declutterAt > 0.16) {
      this.declutterAt = t;
      // Greedy: most important first, whatever doesn't fit waits its turn.
      // Walking: the nearest person wins.
      const rank = (it: LabelItem, i: number) => (walk ? (it.id === this.near ? 100 : 0) - this.labelDist[i]! + it.shown * 0.4 : it.pri + it.shown * 4);
      const order = this.labelItems.map((it, i) => ({ it, i, r: rank(it, i) })).filter((x) => this.labelWant[x.i] !== 0).sort((p, q) => q.r - p.r);
      const used: Array<[number, number, number, number]> = [];
      for (const { it, i } of order) {
        const g = this.labels.scales[i]!;
        const top = it.kind === "agent" ? it.sy - it.h * g : it.sy - it.h / 2;
        const box: [number, number, number, number] = [it.sx - (it.w * g) / 2, top, it.sx + (it.w * g) / 2, top + it.h * g];
        const hit = used.some((u) => box[0] < u[2] + 3 && box[2] > u[0] - 3 && box[1] < u[3] + 2 && box[3] > u[1] - 2);
        this.labelWant[i] = hit ? 0 : 1;
        if (!hit) used.push(box);
      }
    }
    const k = 1 - Math.exp(-dt * 12);
    for (let i = 0; i < this.labelItems.length; i++) {
      const it = this.labelItems[i]!;
      it.shown += (Math.max(0, this.labelWant[i]!) - it.shown) * k;
      A[i]!.w = it.shown < 0.02 ? 0 : it.shown;
    }
    for (let i = this.labelItems.length; i < MAX_ANCHORS; i++) A[i]!.w = 0;
  }

  /** Current room + the agent in front of the walker. */
  private whereAmI(): void {
    if (!this.rig.walking) {
      if (this.room !== null) {
        this.room = null;
        this.ev.onRoom?.(null, "");
      }
      return;
    }
    const p = this.camera.position;
    const r = this.layout ? roomAt(this.layout, p.x, p.z) : null;
    if ((r?.id ?? null) !== this.room) {
      this.room = r?.id ?? null;
      this.ev.onRoom?.(this.room, r?.name ?? "Outside");
    }
    let best: string | null = null;
    let bd = 3.4;
    const fx = -Math.sin(this.rig.yaw);
    const fz = -Math.cos(this.rig.yaw);
    for (const o of this.agents!.occupants.values()) {
      const q = o.avatar.root.position;
      const dx = q.x - p.x;
      const dz = q.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d < bd && (dx * fx + dz * fz) / (d || 1) > 0.78) {
        bd = d;
        best = o.data.id;
      }
    }
    this.setNear(best);
  }
  private setNear(id: string | null): void {
    if (id === this.near) return;
    this.near = id;
    this.ev.onNear?.(id);
  }

  /** Test hook: who is where. */
  snapshot(): { mode: RigMode; room: string | null; near: string | null; pos: number[]; agents: Array<{ id: string; name: string; phase?: string; room?: string; x: number; z: number }> } {
    const p = this.camera.position;
    return {
      mode: this.rig.mode, room: this.room, near: this.near, pos: [p.x, p.y, p.z],
      agents: [...(this.agents?.occupants.values() ?? [])].map((o) => ({ id: o.data.id, name: o.data.name, phase: o.data.phase?.phase, room: o.home?.roomId, x: o.avatar.root.position.x, z: o.avatar.root.position.z })),
    };
  }
}
