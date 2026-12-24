/**
 * OfficeScene — the 3D Agent Office engine.
 *
 *   const scene = mountOffice3D(el, { quality: "auto" });
 *   scene.setLayout(layout); scene.setAgents(list);
 *   scene.focusRoom("lounge"); scene.walk(); scene.setLighting("sunset");
 *   const png = scene.screenshot();
 *
 * Public API (also consumed by branch B's editor through editor/scene-port):
 *   setLayout · focusRoom · focusAgent · followAgent · overview · walk ·
 *   setLighting · setQuality · screenshot · getRoomAt · onRoomClick ·
 *   onAgentClick · onFurnitureClick · onFrame · dispose
 *
 * Name tags, status dots, speech bubbles and room labels are crisp HTML in an
 * overlay positioned every frame (projected), not blurry sprites.
 */
import * as THREE from "three";
import { render } from "lit";
import { icons } from "../../icons";
import type { OfficeAgentData } from "./agent-binding";
import { ATTENTION_PHASES, AgentMarkers, type MarkerSpec } from "./agent-markers";
import { OfficeAgents } from "./agents";
import { CameraRig, type CameraMode, type ViewFit } from "./camera-rig";
import { forgetSurfaces } from "./native/patterns";
import { ContactShadows } from "./contact-shadows";
import { DeskScreens } from "./desk-screens";
import { MINI, OVERLAY_CSS, arrangeLabels, paintTag, rankOf, type LabelBox, type Tag } from "./labels";
import { classicAgencyLayout } from "./default-layout";
import { LightingRig } from "./lighting";
import { disposeMaterialLibrary, setMaxAnisotropy } from "./materials";
import { roomAt } from "./plan";
import { AutoQuality, PostChain, type OfficeQuality, type QualitySetting } from "./post";
import { buildFurniture } from "./furniture/registry";
import { buildOffice, type BuiltOffice } from "./scene-builder";
import { FurnitureEdit, type FurnitureDrop } from "./editor/furniture-edit";
import { HoverRing } from "./agent-control/hover-ring";
import { crosshairAgent, isClick, pickAgent, type PickTarget, type PressSample, type Rect } from "./agent-control/picking";
import type { Errand } from "./agents";
import type { Beat, JourneyStage } from "./comms-model";
import { MAX_GLOWS, OfficeComms, type ArcInfo, type GlowSpec, type ReviewRow } from "./office-comms";
import { auditSpotsFor, errandForCue, exitPointFor, type JourneyCue } from "./journey-points";
import { roomWithRole } from "./role-rooms";
import { ACTIVE_PHASES, PHASE_CSS, TOOL_HEX, VERDICT_CSS, type PhaseInfo } from "./run-phase";
import type { LightingMode, OfficeLayout } from "./types";

export type { JourneyCue };

export interface OfficeSceneOptions {
  quality?: QualitySetting;
  lighting?: LightingMode;
  mobile?: boolean;
  layout?: OfficeLayout;
  /** Show HTML name tags / bubbles (default true). */
  labels?: boolean;
}

export interface FrameInfo {
  fps: number;
  quality: OfficeQuality;
  mode: CameraMode;
  drawCalls: number;
  triangles: number;
}

type Unsub = () => void;

const IDLE_PHASE: PhaseInfo = { phase: "idle", label: "Idle" };

/** Shared material/texture caches are freed when the last scene unmounts. */
let liveScenes = 0;

export class OfficeScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly rig: CameraRig;
  private lighting: LightingRig;
  private post: PostChain;
  private auto: AutoQuality;
  private office: BuiltOffice | null = null;
  private agents: OfficeAgents | null = null;
  layout: OfficeLayout;
  private overlay: HTMLDivElement;
  private tags = new Map<string, Tag>();
  readonly comms = new OfficeComms();
  private cues = new Map<string, JourneyCue>();
  private auditSpots: Array<{ x: number; z: number; rot: number }> = [];
  private exitPoint: { x: number; z: number } | null = null;
  private arrivedCbs = new Set<(id: string, stage: string) => void>();
  private arcCbs = new Set<(info: ArcInfo) => void>();
  private auditCbs = new Set<() => void>();
  private glows: GlowSpec[] = Array.from({ length: MAX_GLOWS }, () => ({ x: 0, z: 0, rot: 0, color: 0xffffff }));
  private msgEls: Array<{ el: HTMLDivElement; info: ArcInfo | null; text: string }> = [];
  private auditTag: HTMLDivElement | null = null;
  private posFn = (id: string, out: THREE.Vector3): boolean => {
    const p = this.agents?.positionOf(id);
    if (p) {
      out.copy(p);
      return true;
    }
    if (id === "__auditor") {
      const a = this.comms.screenAnchor();
      if (a) {
        out.set(a.x, 0, a.z + 0.6);
        return true;
      }
    }
    return false;
  };
  private roomTags = new Map<string, { el: HTMLDivElement; busy: HTMLSpanElement; needs: HTMLSpanElement; w: number; h: number; show: boolean; key: string }>();
  private markers = new AgentMarkers();
  private screens = new DeskScreens();
  private contact = new ContactShadows();
  private motionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  private deskPhase = new Map<string, PhaseInfo>();
  /** The office designer is open: clicks pick furniture, not the people using it (or their labels). */
  get furnishing(): boolean {
    return this.furnishingOn;
  }
  set furnishing(on: boolean) {
    this.furnishingOn = on;
    this.overlay.classList.toggle("furnishing", on);
  }
  private furnishingOn = false;
  private pieceEdit = new FurnitureEdit((id) => (this.office?.rooms.get(id)?.openAir ? -0.3 : 0));
  private pieceCbs = new Set<(d: FurnitureDrop) => void>();
  private labelTick = 0;
  private liveDesks = new Set<string>();
  private raf = 0;
  private clock = new THREE.Clock();
  private elapsed = 0;
  private running = false;
  private visible = true;
  private io: IntersectionObserver | null = null;
  private ro: ResizeObserver | null = null;
  qualitySetting: QualitySetting;
  quality: OfficeQuality;
  private roomCbs = new Set<(roomId: string) => void>();
  private agentCbs = new Set<(agentId: string) => void>();
  private furnCbs = new Set<(furnitureId: string, roomId?: string) => void>();
  private frameCbs = new Set<(f: FrameInfo) => void>();
  private selectedAgent: string | null = null;
  private down: (PressSample & { travel: number; targets: PickTarget[]; local: { x: number; y: number } }) | null = null;
  /** Agent under the cursor / keyboard focus (gold floor ring + tag highlight). */
  private hovered: string | null = null;
  private agentOpenCbs = new Set<(agentId: string) => void>();
  private hoverCbs = new Set<(agentId: string | null) => void>();
  private hoverRing = new HoverRing();
  private pillDown: (PressSample & { id: string }) | null = null;
  /** A modal covers the view: render at ~20 fps, no auto-downgrade, no shadow refresh. */
  private backgrounded = false;
  private bgTick = 0;
  private raycaster = new THREE.Raycaster();
  private lastData: OfficeAgentData[] = [];
  private labels: boolean;
  private disposed = false;
  private cutawayLevel = new Map<THREE.Object3D, number>();
  /** Screen-space inset (CSS px) covered by side panels — the view centre shifts to compensate. */
  private inset = { left: 0, right: 0, top: 0, bottom: 0 };
  private frameNo = 0;
  private mobile = false;

  constructor(readonly container: HTMLElement, opts: OfficeSceneOptions = {}) {
    liveScenes++;
    this.labels = opts.labels !== false;
    this.mobile = !!opts.mobile;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", alpha: false, stencil: false, preserveDrawingBuffer: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.info.autoReset = false;
    // Shadows refresh at ~20 Hz (static office; avatars also have contact blobs).
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    setMaxAnisotropy(this.renderer.capabilities.getMaxAnisotropy());
    const canvas = this.renderer.domElement;
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;outline:none;touch-action:none";
    canvas.tabIndex = 0;
    if (getComputedStyle(container).position === "static") container.style.position = "relative";
    container.appendChild(canvas);
    this.overlay = document.createElement("div");
    this.overlay.className = "o3d-overlay";
    const style = document.createElement("style");
    style.textContent = OVERLAY_CSS;
    this.overlay.appendChild(style);
    container.appendChild(this.overlay);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 900);
    this.rig = new CameraRig(this.camera, canvas);
    this.rig.touchOnly = !!opts.mobile;
    this.rig.onInteract = () => this.interact();
    this.lighting = new LightingRig(this.scene, this.renderer);
    this.qualitySetting = opts.quality ?? "auto";
    this.quality = this.qualitySetting === "auto" ? (opts.mobile ? "medium" : "high") : this.qualitySetting;
    this.post = new PostChain(this.renderer, this.scene, this.camera, this.quality, !!opts.mobile);
    this.auto = new AutoQuality(() => this.downgrade());
    this.layout = opts.layout ?? classicAgencyLayout();
    this.lighting.setMode(opts.lighting ?? this.layout.lighting ?? "night", true);
    this.scene.add(this.comms.group, this.markers.group, this.screens.group, this.contact.group, this.pieceEdit.group);
    this.motionQuery?.addEventListener("change", this.onMotion);
    for (let i = 0; i < 10; i++) {
      const el = document.createElement("div");
      el.className = "o3d-msg";
      el.style.opacity = "0";
      el.style.pointerEvents = "none";
      const slot = { el, info: null as ArcInfo | null, text: "" };
      el.addEventListener("click", () => {
        if (slot.info) for (const cb of this.arcCbs) cb(slot.info);
      });
      this.overlay.appendChild(el);
      this.msgEls.push(slot);
    }

    // On the parent + capture: these run before the camera controls' own listeners.
    container.addEventListener("pointerdown", this.onPieceDown, true);
    container.addEventListener("pointermove", this.onPieceMove, true);
    container.addEventListener("pointerup", this.onPieceUp, true);
    container.addEventListener("pointercancel", this.onPieceUp, true);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("dblclick", this.onDblClick);
    canvas.addEventListener("pointermove", this.onHover);
    canvas.addEventListener("pointerleave", this.onPointerLeave);
    window.addEventListener("pointerup", this.onPillUp, true);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.io = new IntersectionObserver((entries) => {
      this.visible = entries.some((e) => e.isIntersecting);
      this.updateRunning();
    });
    this.io.observe(container);
    this.resize();
    this.setLayout(this.layout, true);
    this.scene.add(this.hoverRing.object);
    this.onMotion();
    this.start();
  }

  /** prefers-reduced-motion: camera cuts, no strolling, still markers and screens. Status stays visible. */
  private onMotion = (): void => {
    const calm = !!this.motionQuery?.matches;
    this.rig.reducedMotion = calm;
    this.markers.reducedMotion = calm;
    this.screens.reducedMotion = calm;
    if (this.agents) this.agents.calm = calm;
  };

  /** Name labels on / off (status rings, beacons and desk screens stay). */
  setLabels(on: boolean): void {
    this.labels = on;
    this.overlay.classList.toggle("no-labels", !on);
    if (on && !this.roomTags.size) this.buildRoomTags();
  }

  get reducedMotion(): boolean {
    return this.rig.reducedMotion;
  }

  // ── Layout ────────────────────────────────────────────────────────────────

  setLayout(layout: OfficeLayout, frame = false): void {
    const first = !this.office;
    this.layout = layout;
    const prev = this.office;
    const office = buildOffice(layout, { lighting: this.lighting.mode });
    this.scene.add(office.root);
    prev?.dispose();
    this.office = office;
    this.cutawayLevel.clear();
    const spec = this.post.spec;
    this.lighting.attach(office, layout, spec.maxLights, spec.shadows, spec.shadowSize);
    this.rig.nav = office.nav;
    this.contact.setOffice(office);
    this.screens.setMonitors(office.monitors);
    this.liveDesks = new Set(office.monitors.map((m) => m.furnitureId));
    const decks = layout.rooms.filter((r) => office.rooms.get(r.id)?.openAir);
    const floorAt = (x: number, z: number) => (decks.some((r) => x > r.x && x < r.x + r.w && z > r.z && z < r.z + r.d) ? -0.3 : 0);
    this.computeRolePoints(layout, office);
    if (this.agents) {
      this.agents.floorAt = floorAt;
      this.agents.setOffice(office);
    } else {
      this.agents = new OfficeAgents(office);
      this.agents.floorAt = floorAt;
      this.agents.onArrive = (id, stage) => {
        for (const cb of this.arrivedCbs) cb(id, stage);
      };
      this.scene.add(this.agents.group);
    }
    this.agents.entry = this.exitPoint;
    if (this.lastData.length) this.agents.sync(this.lastData);
    this.buildRoomTags();
    this.pieceEdit.refresh(layout);
    this.pickShapes.clear();
    if (first || frame || (this.rig.atHome && this.rig.mode === "overview")) this.rig.frame(this.frameBounds(), this.fit(), first);
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Auditor room review spots (in front of the verdict screen), lobby exit, screen mount. */
  private computeRolePoints(layout: OfficeLayout, office: BuiltOffice): void {
    const audit = roomWithRole(layout, "audit");
    this.auditSpots = auditSpotsFor(layout, office);
    this.comms.mountScreen(audit ?? null, !!(audit && office.rooms.get(audit.id)?.openAir));
    this.exitPoint = exitPointFor(layout, office);
  }

  /** Where each journey stage physically is (view → scene). */
  setJourneys(cues: readonly JourneyCue[]): void {
    const next = new Map(cues.map((c) => [c.id, c]));
    for (const id of this.cues.keys()) if (!next.has(id)) this.agents?.setErrand(id, null);
    this.cues = next;
    let k = 0;
    for (const c of cues) {
      const inAudit = c.stage === "to-audit" || c.stage === "audit" || c.stage === "verdict";
      this.agents?.setErrand(c.id, this.errandFor(c, inAudit ? k++ : 0));
    }
  }

  private errandFor(c: JourneyCue, slot: number): Errand | null {
    return errandForCue(c, slot, this.auditSpots, this.exitPoint, (id) => this.agents?.positionOf(id) ?? null);
  }

  onArrived(cb: (id: string, stage: string) => void): Unsub {
    this.arrivedCbs.add(cb);
    return () => this.arrivedCbs.delete(cb);
  }
  onArcClick(cb: (info: ArcInfo) => void): Unsub {
    this.arcCbs.add(cb);
    return () => this.arcCbs.delete(cb);
  }
  onAuditScreenClick(cb: () => void): Unsub {
    this.auditCbs.add(cb);
    return () => this.auditCbs.delete(cb);
  }

  /** Animate one director beat (arcs, bursts). Verdict stamps come from the occupant's phase. */
  playBeat(beat: Beat): boolean {
    if (beat.kind === "assign" || beat.kind === "report" || beat.kind === "message") {
      const ok = this.comms.addArc(beat, beat.from, beat.to, this.posFn);
      const p = ok ? this.agents?.positionOf(beat.to) : null;
      if (p && beat.kind === "assign") this.comms.burst(p.x, p.z, 0x38bdf8, "spawn");
      if (p && beat.kind === "report") this.comms.burst(p.x, p.z, 0xf5c542, "complete");
      return ok;
    }
    const p = this.agents?.positionOf(beat.key);
    if (!p) return false;
    if (beat.kind === "burst") this.comms.burst(p.x, p.z, beat.success ? 0x3ddc84 : 0xff4d4d, beat.success ? "complete" : "alarm");
    else this.comms.burst(p.x, p.z, Number.parseInt(VERDICT_CSS[beat.verdict].slice(1), 16), beat.verdict === "FAILED" || beat.verdict === "REJECTED" ? "alarm" : "complete");
    return true;
  }

  /** Floor pulse at an occupant (tool call / completion — 2D map parity). */
  pulse(id: string, color: number, kind: "tool" | "complete" | "alarm" | "spawn" = "tool"): void {
    const p = this.agents?.positionOf(id);
    if (p) this.comms.burst(p.x, p.z, color, kind);
  }

  setReviewRows(rows: readonly ReviewRow[]): void {
    this.comms.drawScreen(rows);
  }

  get liveArcs(): number {
    return this.comms.liveArcs;
  }

  /** Harness / tests: occupants with their room + phase. */
  occupantsInfo(): Array<{ id: string; name: string; roomId?: string; seatRoom?: string; phase?: string; x: number; z: number }> {
    return [...(this.agents?.occupants.values() ?? [])].map((o) => ({ id: o.data.id, name: o.data.name, roomId: o.data.roomId, seatRoom: o.home?.roomId, phase: o.data.phase?.phase, x: o.avatar.root.position.x, z: o.avatar.root.position.z }));
  }

  /** Harness: CSS-px screen position of a live arc's packet (for click tests). */
  arcScreens(): Array<{ x: number; y: number; kind: string; text: string }> {
    return this.comms.activeArcInfos().filter((a) => a.onScreen).map((a) => ({ x: a.sx, y: a.sy, kind: a.beat.kind, text: a.beat.text }));
  }

  /** Harness: focus the camera on a room by role (audit, creative, ceo…). */
  roomIdByRole(role: Parameters<typeof roomWithRole>[1]): string | null {
    return roomWithRole(this.layout, role)?.id ?? null;
  }

  setAgents(list: OfficeAgentData[]): void {
    this.lastData = list;
    this.agents?.sync(list);
    // Drop tags for departed agents.
    const ids = new Set(list.map((a) => a.id));
    for (const [id, t] of [...this.tags]) {
      if (!ids.has(id)) {
        t.el.remove();
        this.tags.delete(id);
      }
    }
  }

  // ── Camera API ────────────────────────────────────────────────────────────

  /** Overview framing: the walled building (gardens/parking only add margin). */
  private frameBounds(): THREE.Box3 {
    const o = this.office!;
    const box = new THREE.Box3();
    for (const info of o.rooms.values()) if (!info.openAir) box.union(info.box);
    if (box.isEmpty()) box.copy(o.bounds);
    box.expandByVector(new THREE.Vector3(1.2, 0, 1.2));
    return box;
  }

  /** Half-extents of the part of the view that no panel covers. */
  private fit(): ViewFit {
    const W = Math.max(1, this.container.clientWidth);
    const H = Math.max(1, this.container.clientHeight);
    const { left, right, top, bottom } = this.inset;
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const full = H + Math.abs(top - bottom);
    return { tx: (t * Math.max(120, W - left - right)) / full, ty: (t * Math.max(120, H - top - bottom)) / full };
  }

  /** Straight-down floor plan. */
  topView(): void {
    this.exitWalkQuietly();
    this.office && this.rig.topView(this.frameBounds(), this.fit());
  }

  private exitWalkQuietly(): void {
    if (this.rig.mode === "walk" && this.office) this.office.ceilings.visible = false;
  }

  /** Reserve screen space for overlay panels (CSS px); the 3D view re-centres. */
  setInsets(inset: { left?: number; right?: number; top?: number; bottom?: number }): void {
    this.inset = { left: inset.left ?? 0, right: inset.right ?? 0, top: inset.top ?? 0, bottom: inset.bottom ?? 0 };
    this.resize();
  }

  overview(): void {
    this.office && this.rig.frame(this.frameBounds(), this.fit());
    this.rig.setMode("overview");
  }

  focusRoom(roomId: string): void {
    const info = this.office?.rooms.get(roomId);
    if (!info) return;
    this.exitWalkQuietly();
    this.rig.focusBox(info.box, this.fit());
  }

  focusAgent(agentId: string): void {
    this.followAgent(agentId);
  }

  followAgent(agentId: string): void {
    const occ = this.agents?.occupants.get(agentId);
    if (!occ) return;
    this.exitWalkQuietly();
    this.select(agentId);
    this.rig.follow(() => this.agents?.occupants.get(agentId)?.avatar.root.position ?? null);
  }

  /** First-person walk: start at the street entrance (or the given room). */
  walk(roomId?: string): void {
    if (!this.office) return;
    let at: THREE.Vector3;
    let yaw = Math.PI;
    const entrance = this.office.walls.find((w) => w.doors.some((d) => d.entrance));
    const room = roomId ? this.office.rooms.get(roomId) : undefined;
    if (room) {
      const free = this.office.nav.nearestFree(room.center.x, room.center.z + room.room.d * 0.3) ?? [room.center.x, room.center.z];
      at = new THREE.Vector3(free[0], 0, free[1]);
      yaw = 0;
    } else if (entrance) {
      const d = entrance.doors.find((x) => x.entrance)!;
      const mid = (d.from + d.to) / 2;
      const out = entrance.outward!;
      at = entrance.axis === "x" ? new THREE.Vector3(mid, 0, entrance.at - out.z * 1.6) : new THREE.Vector3(entrance.at - out.x * 1.6, 0, mid);
      yaw = Math.atan2(out.x, out.z);
    } else {
      const c = this.office.bounds.getCenter(new THREE.Vector3());
      const free = this.office.nav.nearestFree(c.x, c.z) ?? [c.x, c.z];
      at = new THREE.Vector3(free[0], 0, free[1]);
    }
    this.rig.walk(at, yaw);
    this.office.ceilings.visible = true;
    this.renderer.domElement.focus({ preventScroll: true });
  }

  /** Walk from a floor point (double-click), facing away from the current camera. */
  walkAt(x: number, z: number): void {
    if (!this.office) return;
    const c = this.camera.position;
    const yaw = Math.atan2(c.x - x, c.z - z);
    this.rig.walk(new THREE.Vector3(x, 0, z), yaw);
    this.office.ceilings.visible = true;
    this.renderer.domElement.focus({ preventScroll: true });
  }

  /** Space / E / click while looking: open the agent under the crosshair (frees the mouse to type). */
  interact(): string | null {
    if (this.rig.mode !== "walk") return null;
    this.raycaster.setFromCamera(new THREE.Vector2(0, 0), this.camera);
    this.raycaster.far = 9;
    const agent = this.agents?.pick(this.raycaster) ?? null;
    this.raycaster.far = Infinity;
    if (!agent) return null;
    this.rig.freeMouse();
    for (const cb of this.agentCbs) cb(agent);
    return agent;
  }

  exitWalk(): void {
    if (this.rig.mode !== "walk") return;
    this.office && (this.office.ceilings.visible = false);
    this.overview();
  }

  get cameraMode(): CameraMode {
    return this.rig.mode;
  }

  // ── Look ──────────────────────────────────────────────────────────────────

  setLighting(mode: LightingMode): void {
    this.lighting.setMode(mode);
  }

  get lightingMode(): LightingMode {
    return this.lighting.mode;
  }

  setQuality(q: QualitySetting): void {
    this.qualitySetting = q;
    const tier: OfficeQuality = q === "auto" ? "high" : q;
    this.applyTier(tier);
  }

  private applyTier(tier: OfficeQuality): void {
    this.quality = tier;
    this.post.setTier(tier);
    const spec = this.post.spec;
    if (this.office) this.lighting.attach(this.office, this.layout, spec.maxLights, spec.shadows, spec.shadowSize);
    this.resize();
    this.auto.reset();
  }

  private downgrade(): void {
    if (this.qualitySetting !== "auto") return;
    if (this.quality === "high") this.applyTier("medium");
    else if (this.quality === "medium") this.applyTier("low");
  }

  /** PNG data URL of the current view (optionally resized). */
  screenshot(opts: { width?: number; height?: number } = {}): string {
    this.renderFrame(0);
    const src = this.renderer.domElement;
    if (!opts.width && !opts.height) return src.toDataURL("image/png");
    const w = opts.width ?? Math.round((opts.height! * src.width) / src.height);
    const h = opts.height ?? Math.round((opts.width! * src.height) / src.width);
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d")!.drawImage(src, 0, 0, w, h);
    return c.toDataURL("image/png");
  }

  getRoomAt(x: number, z: number): string | null {
    return roomAt(this.layout, x, z)?.id ?? null;
  }

  // ── Events ────────────────────────────────────────────────────────────────

  onRoomClick(cb: (roomId: string) => void): Unsub {
    this.roomCbs.add(cb);
    return () => this.roomCbs.delete(cb);
  }
  onAgentClick(cb: (agentId: string) => void): Unsub {
    this.agentCbs.add(cb);
    return () => this.agentCbs.delete(cb);
  }
  /** Double-click on an agent: open everything about them. */
  onAgentOpen(cb: (agentId: string) => void): Unsub {
    this.agentOpenCbs.add(cb);
    return () => this.agentOpenCbs.delete(cb);
  }
  onFurnitureClick(cb: (furnitureId: string, roomId?: string) => void): Unsub {
    this.furnCbs.add(cb);
    return () => this.furnCbs.delete(cb);
  }
  onFrame(cb: (f: FrameInfo) => void): Unsub {
    this.frameCbs.add(cb);
    return () => this.frameCbs.delete(cb);
  }

  select(agentId: string | null): void {
    this.selectedAgent = agentId;
    for (const [id, o] of this.agents?.occupants ?? []) o.avatar.setSelected(id === agentId);
  }

  /** Screen position (CSS px, container-relative) of an agent's tag anchor. */
  agentScreen(agentId: string): { x: number; y: number } | null {
    const occ = this.agents?.occupants.get(agentId);
    if (!occ || !this.agents) return null;
    const v = this.agents.anchor(occ).project(this.camera);
    if (v.z > 1) return null;
    // CSS px in the container's own space (the app zooms <body>, see cssZoom()).
    const W = this.container.clientWidth;
    const H = this.container.clientHeight;
    return { x: (v.x * 0.5 + 0.5) * W, y: (-v.y * 0.5 + 0.5) * H };
  }

  // ── Robust agent picking (agent-control/picking.ts) ──────────────────────

  /** Container-space CSS px of a client point (the app zooms <body>). */
  toLocal(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.container.getBoundingClientRect();
    const sx = this.container.clientWidth / Math.max(1, r.width);
    const sy = this.container.clientHeight / Math.max(1, r.height);
    return { x: (clientX - r.left) * sx, y: (clientY - r.top) * sy };
  }

  private rectLocal(el: HTMLElement, r: DOMRect, sx: number, sy: number): Rect | null {
    if (el.style.display === "none") return null;
    const b = el.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) return null;
    return { x0: (b.left - r.left) * sx, y0: (b.top - r.top) * sy, x1: (b.right - r.left) * sx, y1: (b.bottom - r.top) * sy };
  }

  /** Every agent's screen-space hit volume at its CURRENT animated position. */
  agentPickTargets(): PickTarget[] {
    const out: PickTarget[] = [];
    if (!this.agents) return out;
    const W = this.container.clientWidth;
    const H = this.container.clientHeight;
    const r = this.container.getBoundingClientRect();
    const sx = W / Math.max(1, r.width);
    const sy = H / Math.max(1, r.height);
    this.camera.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const foot = new THREE.Vector3();
    const head = new THREE.Vector3();
    const side = new THREE.Vector3();
    const mid = new THREE.Vector3();
    const toPx = (v: THREE.Vector3) => ({ x: (v.x * 0.5 + 0.5) * W, y: (-v.y * 0.5 + 0.5) * H });
    for (const o of this.agents.occupants.values()) {
      const root = o.avatar.root.position;
      foot.copy(root).setY(root.y + 0.15);
      this.agents.anchor(o, head);
      head.y -= 0.1;
      mid.copy(root).setY(root.y + 1);
      side.copy(mid).addScaledVector(right, 0.45);
      const depth = root.distanceTo(this.camera.position);
      foot.project(this.camera);
      head.project(this.camera);
      side.project(this.camera);
      mid.project(this.camera);
      const hidden = foot.z > 1 || head.z > 1 || mid.z > 1 || Math.abs(mid.x) > 1.4 || Math.abs(mid.y) > 1.4;
      const m = toPx(mid);
      const sp = toPx(side);
      const tag = this.tags.get(o.data.id);
      const rects: Rect[] = [];
      const bubbleRects: Rect[] = [];
      const softRects: Rect[] = [];
      if (tag && tag.el.style.visibility !== "hidden" && tag.el.style.opacity !== "0") {
        const a = this.rectLocal(tag.name, r, sx, sy);
        if (a) rects.push(a);
      } else if (!hidden) {
        // Label zone where the pill is drawn (same anchor + scale as updateOverlay).
        const anc = toPx(this.agents.anchor(o, side).project(this.camera));
        softRects.push({ x0: anc.x - MINI / 2, y0: anc.y - MINI, x1: anc.x + MINI / 2, y1: anc.y + 2 });
      }
      out.push({ id: o.data.id, foot: toPx(foot), head: toPx(head), depth, radiusPx: Math.hypot(sp.x - m.x, sp.y - m.y), rects, bubbleRects, softRects, hidden });
    }
    return out;
  }

  /** Proximity voice (voice/**): each occupant's avatar root + head anchor in world space. */
  voiceTargets(): Array<{ id: string; root: THREE.Object3D; head: THREE.Vector3 }> {
    if (!this.agents) return [];
    const out: Array<{ id: string; root: THREE.Object3D; head: THREE.Vector3 }> = [];
    for (const [id, o] of this.agents.occupants) {
      const head = this.agents.anchor(o);
      head.y -= 0.35; // tag anchor sits above the hair; the mouth is a bit lower
      out.push({ id, root: o.avatar.root, head });
    }
    return out;
  }

  /** Best agent at a client point (CSS px); pointerType widens touch targets. */
  pickAgentAt(clientX: number, clientY: number, pointerType?: string): string | null {
    const p = this.toLocal(clientX, clientY);
    return pickAgent(p, [this.agentPickTargets()], { pointerType })?.id ?? null;
  }

  /** Walk mode: the agent under the screen-centre crosshair (≤ 9 m away). */
  crosshairAgent(): string | null {
    const c = { x: this.container.clientWidth / 2, y: this.container.clientHeight / 2 };
    return crosshairAgent(c, this.agentPickTargets());
  }

  get hoveredAgent(): string | null {
    return this.hovered;
  }

  /** Hover / keyboard-focus highlight (ring + tag glow); fires onAgentHover. */
  setHover(agentId: string | null): void {
    if (agentId && !this.agents?.occupants.has(agentId)) agentId = null;
    if (agentId === this.hovered) return;
    this.hovered = agentId;
    this.labelTick = 0;
    this.renderer.domElement.style.cursor = agentId && this.rig.mode !== "walk" ? "pointer" : "";
    for (const cb of this.hoverCbs) cb(agentId);
  }

  onAgentHover(cb: (agentId: string | null) => void): Unsub {
    this.hoverCbs.add(cb);
    return () => this.hoverCbs.delete(cb);
  }

  /** Ids of every seated agent, nearest the camera first (Tab order). */
  agentIds(): string[] {
    return [...(this.agents?.occupants.values() ?? [])]
      .map((o) => ({ id: o.data.id, d: o.avatar.root.position.distanceTo(this.camera.position) }))
      .sort((a, b) => a.d - b.d)
      .map((x) => x.id);
  }

  /** A modal covers the office: keep rendering (camera moves) but cheaply. */
  setBackgrounded(on: boolean): void {
    if (on === this.backgrounded) return;
    this.backgrounded = on;
    this.overlay.style.opacity = on ? "0.35" : "";
    this.auto.reset();
  }

  get isBackgrounded(): boolean {
    return this.backgrounded;
  }

  /** Proximity voice: true when a wall stands between two floor points (you can't talk through walls). */
  wallBetween(ax: number, az: number, bx: number, bz: number): boolean {
    const nav = this.office?.nav;
    if (!nav) return false;
    const d = Math.hypot(bx - ax, bz - az);
    const steps = Math.ceil(d / 0.2);
    for (let i = 2; i < steps - 2; i++) {
      const t = i / steps;
      if (nav.isWall(ax + (bx - ax) * t, az + (bz - az) * t)) return true;
    }
    return false;
  }

  get fps(): number {
    return this.auto.fps;
  }

  get stats(): { drawCalls: number; triangles: number; furniture: number } {
    return { drawCalls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles, furniture: this.office?.stats.furniture ?? 0 };
  }

  // ── Input ─────────────────────────────────────────────────────────────────

  private ndc(e: MouseEvent): THREE.Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  /** Pointer-lock walk: the click lands on the crosshair, not the frozen cursor. */
  private pressPoint(e: PointerEvent): { x: number; y: number } {
    if (document.pointerLockElement === this.renderer.domElement) return { x: this.container.clientWidth / 2, y: this.container.clientHeight / 2 };
    return this.toLocal(e.clientX, e.clientY);
  }

  // ── Furniture editing (editor/furniture-edit.ts) ──────────────────────────

  selectFurniture(_roomId: string | null, furnitureId: string | null, snapStep = 0.5): void {
    this.pieceEdit.step = snapStep;
    this.pieceEdit.select(this.layout, furnitureId);
  }

  onFurnitureMove(cb: (d: FurnitureDrop) => void): Unsub {
    this.pieceCbs.add(cb);
    return () => this.pieceCbs.delete(cb);
  }

  /** Nearest piece under a client point that is in front of the floor. */
  private furnitureAt(e: MouseEvent): { id: string; roomId: string } | null {
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const ray = this.raycaster.ray;
    const hit = new THREE.Vector3();
    const near: Array<{ id: string; roomId: string; d: number }> = [];
    for (const f of this.office?.furniture ?? []) if (ray.intersectBox(f.box, hit)) near.push({ id: f.id, roomId: f.roomId, d: hit.distanceTo(ray.origin) });
    near.sort((a, b) => a.d - b.d);
    // Boxes overlap (a chair tucked under its desk): the piece whose surface is really there wins.
    let best = near[0] ?? null;
    if (near.length > 1) {
      let at = Infinity;
      for (const c of near.slice(0, 8)) {
        const obj = this.pickShape(c.id, c.roomId);
        const d = obj ? this.raycaster.intersectObject(obj, true)[0]?.distance : undefined;
        if (d !== undefined && d < at) {
          at = d;
          best = c;
        }
      }
    }
    const floor = this.floorPoint();
    return best && (!floor || best.d <= floor.distanceTo(ray.origin) + 0.01) ? best : null;
  }

  /** Exact shape of one piece for picking (the drawn furniture is merged); built on first use, dropped on layout change. */
  private pickShape(id: string, roomId: string): THREE.Object3D | null {
    const known = this.pickShapes.get(id);
    if (known) return known;
    const room = this.layout.rooms.find((r) => r.id === roomId);
    const item = room?.furniture.find((f) => f.id === id);
    if (!room || !item) return null;
    const obj = buildFurniture({ item, room, lighting: this.lighting.mode });
    obj.position.set(room.x + item.x, this.office?.rooms.get(roomId)?.openAir ? -0.3 : 0, room.z + item.z);
    obj.rotation.y = item.rot || 0;
    obj.scale.setScalar(item.scale && item.scale > 0 ? item.scale : 1);
    obj.updateMatrixWorld(true);
    this.pickShapes.set(id, obj);
    return obj;
  }
  private pickShapes = new Map<string, THREE.Object3D>();

  private floorPoint(): THREE.Vector3 | null {
    return this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  }

  /** Harness / tests: screen position (client px) of a piece's floor centre. */
  furnitureScreen(furnitureId: string): { x: number; y: number } | null {
    const f = this.office?.furniture.find((x) => x.id === furnitureId);
    if (!f) return null;
    const v = f.box.getCenter(new THREE.Vector3()).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height };
  }

  /** Capture phase, so the camera controls never see a drag that moves furniture. */
  private onPieceDown = (e: PointerEvent): void => {
    if (!this.furnishing || e.button > 0 || !e.isPrimary || !this.pieceEdit.selectedId || e.target !== this.renderer.domElement) return;
    if (this.furnitureAt(e)?.id !== this.pieceEdit.selectedId) return;
    const p = this.floorPoint();
    if (!p || !this.pieceEdit.begin(p)) return;
    e.stopImmediatePropagation();
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.renderer.domElement.style.cursor = "grabbing";
  };

  private onPieceMove = (e: PointerEvent): void => {
    if (!this.pieceEdit.dragging) return;
    e.stopImmediatePropagation();
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const p = this.floorPoint();
    if (p) this.pieceEdit.move(p);
  };

  private onPieceUp = (e: PointerEvent): void => {
    if (!this.pieceEdit.dragging) return;
    e.stopImmediatePropagation();
    this.renderer.domElement.style.cursor = "";
    if (e.type === "pointercancel") return this.pieceEdit.cancel();
    const drop = this.pieceEdit.end();
    if (drop) for (const cb of this.pieceCbs) cb(drop);
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button > 0) {
      this.down = null;
      return;
    }
    // Sample hit volumes NOW too: a walking agent may leave the cursor before release.
    this.down = { x: e.clientX, y: e.clientY, t: performance.now(), pointerType: e.pointerType, travel: 0, targets: this.agentPickTargets(), local: this.pressPoint(e) };
  };

  private onPointerUp = (e: PointerEvent): void => {
    const d = this.down;
    this.down = null;
    if (!d || !isClick(d, { x: e.clientX, y: e.clientY, t: performance.now(), pointerType: e.pointerType }, d.travel)) return;
    if (this.rig.mode === "walk") {
      if (e.pointerType !== "mouse") {
        // Touch: joystick + drag-look; a tap on an agent opens its chat.
        this.raycaster.setFromCamera(this.ndc(e), this.camera);
        const tapped = this.agents?.pick(this.raycaster);
        if (tapped) for (const cb of this.agentCbs) cb(tapped);
        return;
      }
      if (this.rig.isLocked()) {
        this.interact(); // click while looking = interact with the crosshair target
        return;
      }
      // Free mouse: click an agent to chat, anywhere else re-captures the mouse.
      this.raycaster.setFromCamera(this.ndc(e), this.camera);
      const hit = this.agents?.pick(this.raycaster);
      if (hit) for (const cb of this.agentCbs) cb(hit);
      else this.rig.capture();
      return;
    }
    if (this.furnishing) {
      // Designing: the furniture is what you came for (people are edited in the Agents tab).
      const piece = this.furnitureAt(e);
      if (piece) for (const cb of this.furnCbs) cb(piece.id, piece.roomId);
      else {
        const f = this.floorPoint();
        const room = f && this.getRoomAt(f.x, f.z);
        if (room) for (const cb of this.roomCbs) cb(room);
      }
      return;
    }
    // Message packets / beams (screen-space pick in the overlay's CSS px).
    {
      const rect = this.container.getBoundingClientRect();
      const zoom = this.cssZoom();
      const arc = this.comms.pickArc((e.clientX - rect.left) / zoom, (e.clientY - rect.top) / zoom);
      if (arc) {
        for (const cb of this.arcCbs) cb(arc);
        return;
      }
    }
    const p = this.pressPoint(e);
    const agent =
      pickAgent(p, [this.agentPickTargets(), d.targets], { pointerType: d.pointerType })?.id ??
      pickAgent(d.local, [d.targets], { pointerType: d.pointerType })?.id ??
      null;
    if (agent) {
      for (const cb of this.agentCbs) cb(agent);
      return;
    }
    const best = this.furnitureAt(e);
    const screen = this.comms.screenMesh;
    if (screen && this.auditCbs.size && this.raycaster.intersectObject(screen, false).length) {
      for (const cb of this.auditCbs) cb();
      return;
    }
    if (best) {
      // A desk (or its chair) stands for whoever works there.
      const owner = this.agents?.agentAtFurniture(best.id);
      if (owner) {
        for (const cb of this.agentCbs) cb(owner);
        return;
      }
      for (const cb of this.furnCbs) cb(best.id, best.roomId);
      if (!this.furnCbs.size) for (const cb of this.roomCbs) cb(best.roomId);
      return;
    }
    const floorHit = this.floorPoint();
    if (floorHit) {
      const room = this.getRoomAt(floorHit.x, floorHit.z);
      if (room) for (const cb of this.roomCbs) cb(room);
    }
  };

  /** Double-click a floor spot = start walking from there. */
  private onDblClick = (e: MouseEvent): void => {
    if (this.rig.mode === "walk" || !this.office || this.furnishing) return;
    const agent = this.pickAgentAt(e.clientX, e.clientY);
    if (agent) {
      for (const cb of this.agentOpenCbs) cb(agent);
      return;
    }
    this.raycaster.setFromCamera(this.ndc(e), this.camera);
    const p = this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (!p || !this.getRoomAt(p.x, p.z)) return;
    e.preventDefault();
    this.walkAt(p.x, p.z);
    this.container.dispatchEvent(new CustomEvent("office3d-walk", { detail: { x: p.x, z: p.z }, bubbles: true, composed: true }));
  };

  private hoverAt = 0;
  private onHover = (e: PointerEvent): void => {
    if (this.down) this.down.travel = Math.max(this.down.travel, Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y));
    const now = performance.now();
    if (now - this.hoverAt < 50 || this.rig.mode === "walk" || e.pointerType === "touch") return;
    this.hoverAt = now;
    if (this.furnishing) {
      if (!this.down) this.renderer.domElement.style.cursor = this.furnitureAt(e) ? "grab" : "";
      return this.setHover(null);
    }
    // Dragging (orbit) never hovers.
    if (this.down && this.down.travel > 6) return this.setHover(null);
    this.setHover(this.pickAgentAt(e.clientX, e.clientY, e.pointerType));
  };

  private onPillUp = (e: PointerEvent): void => {
    const d = this.pillDown;
    this.pillDown = null;
    if (!d || !isClick(d, { x: e.clientX, y: e.clientY, t: performance.now(), pointerType: e.pointerType })) return;
    if (!this.agents?.occupants.has(d.id)) return;
    for (const cb of this.agentCbs) cb(d.id);
  };

  private onPointerLeave = (): void => {
    if (this.rig.mode !== "walk") this.setHover(null);
  };

  private onContextLost = (e: Event): void => {
    e.preventDefault();
    this.stop();
    this.container.dispatchEvent(new CustomEvent("office3d-context-lost", { bubbles: true, composed: true }));
  };

  /** Chrome can reclaim a context (too many live contexts / GPU reset); three re-uploads on restore — resume the loop. */
  private onContextRestored = (): void => {
    if (this.disposed) return;
    // Painted surfaces and lamp light lived only on the graphics card.
    forgetSurfaces(this.renderer);
    this.setLayout(this.layout);
    this.updateRunning();
  };

  private onVisibility = (): void => this.updateRunning();

  // ── Loop ──────────────────────────────────────────────────────────────────

  private resize(): void {
    const r = this.container.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(r.height));
    this.camera.fov = w / h < 0.8 ? 50 : 34;
    // Insets are CSS px; the canvas size above is in zoomed px. The view centre moves to the free area.
    const zoom = this.cssZoom();
    const sx = w > 720 ? Math.round((this.inset.left - this.inset.right) * zoom) : 0;
    const sy = Math.round((this.inset.top - this.inset.bottom) * zoom);
    this.camera.aspect = w / h;
    if (sx || sy) this.camera.setViewOffset(w + Math.abs(sx), h + Math.abs(sy), sx > 0 ? 0 : -sx, sy > 0 ? 0 : -sy, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
    this.post.setSize(w, h);
    // Still looking at the framed overview: keep it framed in the new space.
    if (this.office && this.rig.atHome && this.rig.mode === "overview") this.rig.frame(this.frameBounds(), this.fit(), true);
  }

  private updateRunning(): void {
    const should = !document.hidden && this.visible && !this.disposed;
    if (should && !this.running) this.start();
    else if (!should && this.running) this.stop();
  }

  start(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.clock.getDelta();
    this.auto.reset();
    const loop = () => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(loop);
      // Behind a modal: every 3rd frame (≈20 fps), and never auto-downgrade from it.
      if (this.backgrounded && ++this.bgTick % 3) return;
      const dt = Math.min(0.1, this.clock.getDelta());
      this.renderFrame(dt);
      if (!this.backgrounded) this.auto.sample(dt, this.qualitySetting === "auto");
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private renderFrame(dt: number): void {
    this.elapsed += dt;
    const t = this.elapsed;
    const now = performance.now();
    this.rig.update(dt);
    this.lighting.fogScale = THREE.MathUtils.clamp(45 / Math.max(1, this.camera.position.distanceTo(this.rig.controls.target)), 0.35, 1);
    this.lighting.update(dt, t);
    this.renderer.toneMappingExposure = this.lighting.exposure;
    this.post.setBloom(this.lighting.bloomStrength);
    this.agents?.update(dt, t, now, this.camera);
    this.hoverRing.update((this.hovered && this.agents?.occupants.get(this.hovered)?.avatar.root.position) || null, dt, t);
    this.lighting.setWalking(this.rig.mode === "walk");
    this.updateStatus(t);
    this.comms.update(this.reducedMotion ? dt * 4 : dt, this.posFn, this.glows, this.fillGlows());
    this.updateDynamic(dt, t);
    this.updateCutaway(dt);
    if ((++this.frameNo % (this.quality === "low" ? 12 : 3) === 0 && !this.backgrounded) || dt === 0) this.renderer.shadowMap.needsUpdate = true;
    this.renderer.info.reset();
    this.post.render(dt);
    if (this.labels) this.updateOverlay();
    if (this.frameCbs.size) {
      const info: FrameInfo = { fps: this.auto.fps, quality: this.quality, mode: this.rig.mode, drawCalls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles };
      for (const cb of this.frameCbs) cb(info);
    }
  }

  private *markerSpecs(): Generator<MarkerSpec> {
    for (const o of this.agents?.occupants.values() ?? []) {
      const p = o.avatar.root.position;
      this.spec.x = p.x;
      this.spec.y = p.y;
      this.spec.z = p.z;
      this.spec.phase = o.data.phase?.phase ?? "idle";
      this.spec.selected = o.data.id === this.selectedAgent;
      yield this.spec;
    }
  }
  private spec: MarkerSpec = { x: 0, y: 0, z: 0, phase: "idle", selected: false };

  /** Floor rings, beacons and every desk monitor follow the real run state. */
  private updateStatus(t: number): void {
    if (!this.agents) return;
    this.markers.group.visible = this.rig.mode !== "walk";
    this.markers.update(this.markerSpecs(), t, this.agents.occupants.size);
    this.deskPhase.clear();
    for (const o of this.agents.occupants.values()) if (o.home) this.deskPhase.set(o.home.furnitureId, o.data.phase ?? IDLE_PHASE);
    this.screens.update(t, (id) => this.deskPhase.get(id), this.lighting.mode === "day" ? 1.5 : 1.1);
  }

  /** Desks whose built-in monitors are not live (themed presets) glow in the tool colour instead. */
  private fillGlows(): number {
    let n = 0;
    for (const o of this.agents?.occupants.values() ?? []) {
      if (n >= MAX_GLOWS) break;
      const ph = o.data.phase?.phase;
      if ((ph !== "working" && ph !== "tool" && ph !== "thinking") || !o.home || this.liveDesks.has(o.home.furnitureId) || o.target?.seat !== o.home || o.path.length) continue;
      const g = this.glows[n++]!;
      g.x = o.home.x;
      g.z = o.home.z;
      g.rot = o.home.rot;
      g.y = 1.02;
      g.color = ph === "thinking" ? 0x7cc4ff : TOOL_HEX[o.data.phase?.toolFamily ?? "other"];
    }
    return n;
  }

  private backdropEye = new THREE.Vector3();
  private updateDynamic(dt: number, t: number): void {
    for (const o of this.office?.dynamic ?? []) {
      // Backdrop towers rise behind their anchor (local -z): only seen from in front of it, or while walking.
      if (o.userData.backdrop) o.visible = this.rig.mode === "walk" || o.worldToLocal(this.backdropEye.copy(this.camera.position)).z > 0;
      if (o.userData.spin) o.rotation.y += dt * o.userData.spin;
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      const scroll = (o.userData.scrollTexture as THREE.Texture | undefined) ?? (m?.userData?.scrollTexture as THREE.Texture | undefined);
      if (scroll) scroll.offset.x = (scroll.offset.x + dt * (o.userData.water ? 0.02 : 0.06)) % 1;
      if (o.userData.water && scroll) scroll.offset.y = Math.sin(t * 0.3) * 0.05;
    }
  }

  /** Lower exterior walls between the camera and the interior (dollhouse cutaway). */
  private updateCutaway(dt: number): void {
    if (!this.office) return;
    const walk = this.rig.mode === "walk";
    const k = 1 - Math.exp(-dt * 6);
    const cam = this.camera.position;
    for (const w of this.office.cutaway) {
      const toCam = cam.clone().sub(w.center);
      const facing = !walk && toCam.dot(w.outward) > 0 && cam.y > 1.8;
      const target = facing ? 0.16 : 1;
      const cur = this.cutawayLevel.get(w.object) ?? 1;
      const next = dt === 0 ? target : cur + (target - cur) * k;
      if (Math.abs(next - cur) > 1e-4 || dt === 0) {
        w.object.scale.y = next;
        this.cutawayLevel.set(w.object, next);
      }
    }
    if (walk !== this.office.ceilings.visible) this.office.ceilings.visible = walk;
  }

  private buildRoomTags(): void {
    for (const t of this.roomTags.values()) t.el.remove();
    this.roomTags.clear();
    if (!this.labels || !this.office) return;
    for (const info of this.office.rooms.values()) {
      const el = document.createElement("div");
      el.className = "o3d-room";
      // Phones: plain names (the Rooms button lists them at a proper tap size).
      const btn = document.createElement(this.mobile ? "div" : "button");
      btn.className = "rt";
      btn.tabIndex = -1; // the room picker in the dock is the keyboard route
      const busy = document.createElement("span");
      busy.style.setProperty("--c", PHASE_CSS.tool);
      const needs = document.createElement("span");
      needs.style.setProperty("--c", PHASE_CSS.approval);
      btn.append(info.room.name, busy, needs);
      el.append(btn);
      btn.addEventListener("click", (ev: Event) => {
        // A room label drawn over an agent must not swallow the agent click.
        const e = ev as PointerEvent;
        const pe = e;
        const agent = this.pickAgentAt(e.clientX, e.clientY, pe.pointerType || undefined);
        if (agent) {
          for (const cb of this.agentCbs) cb(agent);
          return;
        }
        for (const cb of this.roomCbs) cb(info.room.id);
      });
      this.overlay.appendChild(el);
      this.roomTags.set(info.room.id, { el, busy, needs, w: btn.offsetWidth || 90, h: btn.offsetHeight || 22, show: false, key: "" });
    }
  }

  /** Walk mode: hide tags of agents behind walls (nav-grid wall cells between eye and agent). */
  private lineOfSight(p: THREE.Vector3): boolean {
    const nav = this.office?.nav;
    if (!nav) return true;
    const a = this.camera.position;
    const d = Math.hypot(p.x - a.x, p.z - a.z);
    const steps = Math.ceil(d / 0.2);
    for (let i = 2; i < steps - 2; i++) {
      const t = i / steps;
      if (nav.isWall(a.x + (p.x - a.x) * t, a.z + (p.z - a.z) * t)) return false;
    }
    // Tall furniture (signs, shelves, screens) also blocks the view of the agent's head.
    const head = p.clone().setY(1.5);
    const dir = head.clone().sub(a);
    const len = dir.length();
    const ray = new THREE.Ray(a.clone(), dir.normalize());
    const hit = new THREE.Vector3();
    for (const f of this.office?.furniture ?? []) {
      if (f.box.max.y < 1.6 || f.box.containsPoint(head)) continue;
      if (ray.intersectBox(f.box, hit) && hit.distanceTo(a) < len - 0.4) return false;
    }
    return true;
  }

  private v = new THREE.Vector3();
  /**
   * Effective CSS zoom on the container. The app shell sets `zoom` on <body>
   * (--ui-viewport-zoom, 0.7 by default), so getBoundingClientRect() is in
   * zoomed px while the overlay's translate()s are in the overlay's own CSS px.
   */
  private cssZoom(): number {
    const cw = this.container.clientWidth;
    const rw = this.container.getBoundingClientRect().width;
    return cw > 0 && rw > 0 ? rw / cw : 1;
  }

  private updateOverlay(): void {
    if (!this.office || !this.agents) return;
    // Overlay maths in the overlay's own CSS px (unzoomed), matching translate() and offsetWidth.
    const W = this.container.clientWidth;
    const H = this.container.clientHeight;
    const walk = this.rig.mode === "walk";
    const px = (v: THREE.Vector3): [number, number] => [(v.x * 0.5 + 0.5) * W, (-v.y * 0.5 + 0.5) * H];
    // Labels move every frame; who gets a full / small / no label is decided ~8x a second.
    const decide = this.labelTick-- <= 0;
    if (decide) this.labelTick = 7;
    const boxes: LabelBox[] = [];
    for (const o of this.agents.occupants.values()) {
      const id = o.data.id;
      const tag = this.tags.get(id) ?? this.makeTag(id);
      const d = o.avatar.root.position.distanceTo(this.camera.position);
      this.agents.anchor(o, this.v).project(this.camera);
      const [x, y] = px(this.v);
      const ahead = this.v.z < 1;
      if (decide) {
        const open = id === this.hovered && !walk;
        paintTag(tag, o.data, open, o.activity);
        const seen = ahead && (!walk || (d < 14 && this.lineOfSight(o.avatar.root.position)));
        boxes.push({ id, x: seen ? x : -9999, y, w: tag.w, h: tag.h, rank: rankOf(o.data, open || id === this.selectedAgent) });
      }
      if (tag.place.mode !== "hidden") {
        tag.el.style.transform = `translate(${(x + tag.place.dx).toFixed(1)}px,${(y + tag.place.dy).toFixed(1)}px)`;
        tag.el.style.zIndex = String((id === this.hovered ? 4000 : ATTENTION_PHASES.has(o.data.phase?.phase ?? "idle") ? 3000 : 1000) - Math.round(Math.min(900, d)));
      }
    }
    if (decide) {
      const m = 6;
      const area = { left: (W > 720 ? this.inset.left : 0) + m, top: this.inset.top + m, right: W - (W > 720 ? this.inset.right : 0) - m, bottom: H - this.inset.bottom - m };
      const { places, taken } = arrangeLabels(boxes, area, this.post.spec.tags, { compact: W <= 720, blocked: this.auditRect ? [this.auditRect] : [] });
      for (const b of boxes) {
        const tag = this.tags.get(b.id)!;
        const p = places.get(b.id)!;
        const changed = p.mode !== tag.place.mode;
        tag.place = p;
        const on = p.mode !== "hidden";
        tag.el.style.opacity = on ? "1" : "0";
        tag.el.style.visibility = on ? "visible" : "hidden";
        tag.name.style.pointerEvents = on ? "auto" : "none";
        if (changed) {
          const o = this.agents.occupants.get(b.id)!;
          paintTag(tag, o.data, b.id === this.hovered && !walk, o.activity);
          tag.el.style.transform = `translate(${(b.x + p.dx).toFixed(1)}px,${(b.y + p.dy).toFixed(1)}px)`;
        }
      }
      this.arrangeRooms(area, taken, px);
    }
    this.updateMessageBubbles(W, H);
    for (const [id, t] of this.roomTags) {
      if (!t.show) continue;
      this.v.copy(this.office.rooms.get(id)!.center).setY(0.1).project(this.camera);
      const [x, y] = px(this.v);
      t.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
    }
  }

  /** Room names lie on the floor plan with live counts; they give way to people. */
  private arrangeRooms(area: { left: number; top: number; right: number; bottom: number }, taken: Array<[number, number, number, number]>, px: (v: THREE.Vector3) => [number, number]): void {
    const busy = new Map<string, number>();
    const needs = new Map<string, number>();
    for (const o of this.agents!.occupants.values()) {
      const room = o.home?.roomId;
      const ph = o.data.phase?.phase ?? "idle";
      if (!room || !ACTIVE_PHASES.has(ph)) continue;
      const m = ATTENTION_PHASES.has(ph) ? needs : busy;
      m.set(room, (m.get(room) ?? 0) + 1);
    }
    for (const [id, t] of this.roomTags) {
      const b = busy.get(id) ?? 0;
      const n = needs.get(id) ?? 0;
      const key = `${b}|${n}`;
      if (key !== t.key) {
        t.key = key;
        t.busy.textContent = String(b);
        t.busy.style.display = b ? "" : "none";
        t.needs.textContent = String(n);
        t.needs.style.display = n ? "" : "none";
        t.w = (t.el.firstElementChild as HTMLElement).offsetWidth || t.w;
      }
      this.v.copy(this.office!.rooms.get(id)!.center).setY(0.1).project(this.camera);
      const [x, y] = px(this.v);
      const r: [number, number, number, number] = [x - t.w / 2, y - t.h / 2, x + t.w / 2, y + t.h / 2];
      const inside = r[0] > area.left && r[2] < area.right && r[1] > area.top && r[3] < area.bottom;
      t.show = this.rig.mode === "overview" && this.v.z < 1 && inside && !taken.some((o) => r[0] < o[2] && r[2] > o[0] && r[1] < o[3] && r[3] > o[1]);
      if (t.show) taken.push(r);
      t.el.style.opacity = t.show ? "1" : "0";
      t.el.style.pointerEvents = t.show && !this.mobile ? "auto" : "none";
    }
  }

  private auditRect: [number, number, number, number] | null = null;

  private makeTag(id: string): Tag {
    const el = document.createElement("div");
    el.className = "o3d-tag";
    const name = document.createElement("div");
    name.className = "o3d-name";
    // Press on the pill → release anywhere (the pill keeps walking with its agent,
    // so a plain "click" — same element for down+up — is often lost).
    name.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button > 0) return;
      this.pillDown = { id, x: e.clientX, y: e.clientY, t: performance.now(), pointerType: e.pointerType };
    });
    name.addEventListener("dblclick", () => {
      for (const cb of this.agentOpenCbs) cb(id);
    });
    name.addEventListener("pointerenter", (e) => e.pointerType !== "touch" && this.setHover(id));
    name.addEventListener("pointerleave", () => this.hovered === id && this.setHover(null));
    el.append(name);
    this.overlay.appendChild(el);
    const tag: Tag = { el, name, key: "", w: 110, h: 34, place: { mode: "hidden", dx: 0, dy: 0 } };
    this.tags.set(id, tag);
    return tag;
  }

  private mv = new THREE.Vector3();
  /** Pooled preview bubbles riding the live arcs (click → message details) + the Auditor screen label. */
  private updateMessageBubbles(W: number, H: number): void {
    let used = 0;
    for (const info of this.comms.activeArcInfos()) {
      const a = this.comms.arcAnchor(info, this.mv);
      if (!a) continue;
      a.project(this.camera);
      info.onScreen = a.z < 1 && Math.abs(a.x) < 1.05 && Math.abs(a.y) < 1.05;
      info.sx = (a.x * 0.5 + 0.5) * W;
      info.sy = (-a.y * 0.5 + 0.5) * H;
      if (!info.onScreen || used >= this.msgEls.length || info.progress > 2.2) continue;
      const slot = this.msgEls[used++]!;
      const beat = info.beat;
      const text = `${beat.id}|${beat.text}`;
      if (slot.info !== info || slot.text !== text) {
        slot.info = info;
        slot.text = text;
        const ac = beat.kind === "report" ? "#f5c542" : beat.kind === "assign" ? "#38bdf8" : beat.via === "subagent_message" ? "#ff9f43" : beat.via === "review" ? "#b48bff" : "#f472b6";
        slot.el.style.setProperty("--ac", ac);
        slot.el.innerHTML = "";
        const sm = document.createElement("small");
        sm.textContent = beat.kind === "assign" ? "Assignment" : beat.kind === "report" ? "Report" : beat.label;
        slot.el.append(sm, document.createTextNode(beat.text.length > 90 ? `${beat.text.slice(0, 89)}…` : beat.text));
      }
      const x = THREE.MathUtils.clamp(info.sx, 120, W - 120);
      const y = THREE.MathUtils.clamp(info.sy, this.inset.top + 60, H - 10);
      slot.el.style.transform = `translate(${x}px,${y}px) translate(-50%,-115%)`;
      slot.el.style.opacity = info.progress > 1.6 ? String(Math.max(0, 1 - (info.progress - 1.6) / 0.6)) : "1";
      slot.el.style.pointerEvents = "auto";
    }
    for (let i = used; i < this.msgEls.length; i++) {
      const slot = this.msgEls[i]!;
      if (slot.info) {
        slot.info = null;
        slot.el.style.opacity = "0";
        slot.el.style.pointerEvents = "none";
      }
    }
    const anchor = this.comms.screenAnchor();
    if (anchor && this.rig.mode !== "walk") {
      if (!this.auditTag) {
        this.auditTag = document.createElement("div");
        this.auditTag.className = "o3d-audit";
        render([icons.shieldCheck, "Review screen"], this.auditTag);
        this.auditTag.addEventListener("click", () => {
          for (const cb of this.auditCbs) cb();
        });
        this.overlay.appendChild(this.auditTag);
      }
      this.mv.copy(anchor).project(this.camera);
      const vis = this.mv.z < 1 && Math.abs(this.mv.x) < 0.98 && Math.abs(this.mv.y) < 0.98;
      this.auditTag.style.opacity = vis ? "1" : "0";
      this.auditTag.style.pointerEvents = vis ? "auto" : "none";
      const ax = (this.mv.x * 0.5 + 0.5) * W;
      const ay = (-this.mv.y * 0.5 + 0.5) * H;
      this.auditRect = vis ? [ax - this.auditTag.offsetWidth / 2 - 4, ay - this.auditTag.offsetHeight - 4, ax + this.auditTag.offsetWidth / 2 + 4, ay + 4] : null;
      if (vis) this.auditTag.style.transform = `translate(${(this.mv.x * 0.5 + 0.5) * W}px,${(-this.mv.y * 0.5 + 0.5) * H}px) translate(-50%,-100%)`;
    } else {
      this.auditRect = null;
      if (this.auditTag) this.auditTag.style.opacity = "0";
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    const canvas = this.renderer.domElement;
    this.container.removeEventListener("pointerdown", this.onPieceDown, true);
    this.container.removeEventListener("pointermove", this.onPieceMove, true);
    this.container.removeEventListener("pointerup", this.onPieceUp, true);
    this.container.removeEventListener("pointercancel", this.onPieceUp, true);
    this.pieceEdit.dispose();
    this.pieceCbs.clear();
    canvas.removeEventListener("pointerdown", this.onPointerDown);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("dblclick", this.onDblClick);
    canvas.removeEventListener("pointermove", this.onHover);
    canvas.removeEventListener("pointerleave", this.onPointerLeave);
    window.removeEventListener("pointerup", this.onPillUp, true);
    canvas.removeEventListener("webglcontextlost", this.onContextLost);
    canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.ro?.disconnect();
    this.io?.disconnect();
    this.agents?.dispose();
    this.hoverRing.dispose();
    this.hoverCbs.clear();
    this.comms.dispose();
    this.markers.dispose();
    this.screens.dispose();
    this.contact.dispose();
    this.motionQuery?.removeEventListener("change", this.onMotion);
    this.agentOpenCbs.clear();
    this.office?.dispose();
    this.lighting.dispose();
    this.post.dispose();
    this.rig.dispose();
    if (--liveScenes === 0) disposeMaterialLibrary();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
    this.overlay.remove();
    this.roomCbs.clear();
    this.agentCbs.clear();
    this.furnCbs.clear();
    this.frameCbs.clear();
  }
}

/** Mount the engine into `el` (fills it). */
export function mountOffice3D(el: HTMLElement, opts: OfficeSceneOptions = {}): OfficeScene {
  return new OfficeScene(el, opts);
}
