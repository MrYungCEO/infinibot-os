/**
 * Office camera: damped orbit overview, cinematic fly-to (rooms / agents),
 * follow-agent, and first-person walk (pointer-lock mouse look, WASD/arrows, Ctrl frees
 * the mouse, wall sliding). Input rules live in walk-input.ts.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { NavGrid } from "./plan";
import { clampPitch, findClearSpot, slideMove, WalkInput, type WalkPhase } from "./walk-input";

/** Tangents of the half-angles of the unobstructed part of the view. */
export interface ViewFit {
  tx: number;
  ty: number;
}

export type CameraMode = "overview" | "room" | "follow" | "walk";

const EYE = 1.62;

export class CameraRig {
  readonly controls: OrbitControls;
  mode: CameraMode = "overview";
  private fly: { pos: THREE.Vector3; target: THREE.Vector3; t: number; dur: number; start: number; fromPos: THREE.Vector3; fromTarget: THREE.Vector3 } | null = null;
  private followFn: (() => THREE.Vector3 | null) | null = null;
  private followOffset = new THREE.Vector3(3.4, 4.6, 6.2);
  // walk state
  private yaw = 0;
  private pitch = 0;
  readonly input = new WalkInput();
  private vel = new THREE.Vector3();
  private bob = 0;
  /** Touch look (right half of the screen) — phones have no pointer lock. */
  private touchLook: { id: number; x: number; y: number } | null = null;
  /** Touch / no-pointer-lock devices never request a lock. */
  touchOnly = false;
  nav: NavGrid | null = null;
  /** The camera still shows the framed overview (nobody has orbited since). */
  atHome = false;
  /** Cuts instead of flights (prefers-reduced-motion). */
  reducedMotion = false;
  private home = { pos: new THREE.Vector3(), target: new THREE.Vector3() };
  /** Called when walk mode ends (Esc / pointer-lock exit). */
  onExitWalk: (() => void) | null = null;
  /** Space / E (or a click while looking): interact with whatever is under the crosshair. */
  onInteract: (() => void) | null = null;
  /** Walk phase changed (off / free mouse / mouse-look) — HUD re-renders. */
  onPhase: ((phase: WalkPhase) => void) | null = null;

  constructor(readonly camera: THREE.PerspectiveCamera, private dom: HTMLElement) {
    this.controls = new OrbitControls(camera, dom);
    this.controls.addEventListener("start", () => (this.atHome = false));
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.screenSpacePanning = false;
    this.controls.maxPolarAngle = 1.38;
    this.controls.minPolarAngle = 0.15;
    this.controls.minDistance = 3;
    this.controls.maxDistance = 95;
    this.controls.zoomSpeed = 0.9;
    this.controls.rotateSpeed = 0.6;
    this.controls.panSpeed = 0.8;
    this.controls.zoomToCursor = true;
    this.controls.keys = { LEFT: "", UP: "", RIGHT: "", BOTTOM: "" };
    // Window + capture phase: walk keys work whatever was last clicked (HUD button, popover…)
    // and are swallowed before any app-wide hotkey (2D map director, palette, simple mode).
    window.addEventListener("keydown", this.onKey, true);
    window.addEventListener("keyup", this.onKeyUp, true);
    window.addEventListener("blur", this.onBlur);
    document.addEventListener("visibilitychange", this.onBlur);
    dom.addEventListener("pointerdown", this.onDown);
    window.addEventListener("pointermove", this.onMove);
    window.addEventListener("pointerup", this.onUp);
    window.addEventListener("pointercancel", this.onUp);
    document.addEventListener("pointerlockchange", this.onLockChange);
    document.addEventListener("pointerlockerror", this.onLockError);
  }

  /**
   * Distance and target that put every corner of `box` inside the free part of
   * the view (half-extents `fit`), looking along `dir` (target → camera).
   */
  private fitBox(box: THREE.Box3, dir: THREE.Vector3, fit: ViewFit): { pos: THREE.Vector3; target: THREE.Vector3; dist: number } {
    const target = box.getCenter(new THREE.Vector3()).setY(Math.min(1, box.max.y * 0.3));
    const fwd = dir.clone().negate();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd);
    // Ground direction that moves the picture up/down (keeps the target on the floor plane).
    const slide = new THREE.Vector3(fwd.x, 0, fwd.z).normalize();
    const lift = Math.max(0.2, slide.dot(up));
    const tx = fit.tx * 0.95;
    const ty = fit.ty * 0.93;
    let dist = 1;
    const p = new THREE.Vector3();
    for (let it = 0; it < 6; it++) {
      dist = 1;
      const corners: Array<[number, number, number]> = [];
      for (let i = 0; i < 8; i++) {
        p.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(target);
        const c: [number, number, number] = [p.dot(right), p.dot(up), p.dot(fwd)];
        corners.push(c);
        dist = Math.max(dist, Math.abs(c[0]) / tx - c[2], Math.abs(c[1]) / ty - c[2]);
      }
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      for (const [x, y, z] of corners) {
        x0 = Math.min(x0, x / (dist + z));
        x1 = Math.max(x1, x / (dist + z));
        y0 = Math.min(y0, y / (dist + z));
        y1 = Math.max(y1, y / (dist + z));
      }
      target.addScaledVector(right, ((x0 + x1) / 2) * dist);
      target.addScaledVector(slide, (((y0 + y1) / 2) * dist) / lift);
    }
    return { pos: target.clone().addScaledVector(dir, dist), target, dist };
  }

  /** Frame the whole plan (overview "home"). */
  frame(bounds: THREE.Box3, fit: ViewFit, instant = false): void {
    const size = bounds.getSize(new THREE.Vector3());
    const portrait = fit.tx / fit.ty < 0.8;
    // Portrait: look along the long axis so the plan fills the tall screen.
    const long = size.x >= size.z;
    const dir = (portrait ? (long ? new THREE.Vector3(-0.85, 2, 0.12) : new THREE.Vector3(-0.12, 2, 0.85)) : new THREE.Vector3(-0.3, 0.9, 0.82)).normalize();
    const f = this.fitBox(bounds, dir, fit);
    this.home.target.copy(f.target);
    this.home.pos.copy(f.pos);
    this.controls.maxDistance = f.dist * 1.9;
    if (instant) {
      this.fly = null;
      this.camera.position.copy(this.home.pos);
      this.controls.target.copy(this.home.target);
      this.controls.update();
    } else this.flyTo(this.home.pos, this.home.target, 1.3);
    this.atHome = true;
  }

  /** Straight-down floor-plan view of the same bounds. */
  topView(bounds: THREE.Box3, fit: ViewFit): void {
    const size = bounds.getSize(new THREE.Vector3());
    const turn = fit.tx / fit.ty < 0.8 && size.x > size.z;
    const dir = (turn ? new THREE.Vector3(-0.17, 1, 0) : new THREE.Vector3(0, 1, 0.17)).normalize();
    const f = this.fitBox(bounds, dir, fit);
    this.setMode("overview");
    this.flyTo(f.pos, f.target, 1.1);
    this.atHome = false;
  }

  overview(): void {
    this.setMode("overview");
    this.flyTo(this.home.pos, this.home.target, 1.3);
    this.atHome = true;
  }

  flyTo(pos: THREE.Vector3, target: THREE.Vector3, dur = 1.1): void {
    // Drop leftover drag inertia, or it would push the camera past where it is being sent.
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = true;
    if (this.reducedMotion) {
      this.fly = null;
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      return;
    }
    this.fly = { pos: pos.clone(), target: target.clone(), t: 0, dur, start: performance.now(), fromPos: this.camera.position.clone(), fromTarget: this.controls.target.clone() };
  }

  /** Fly into a room footprint (cutaway angle, a little closer). */
  focusBox(box: THREE.Box3, fit: ViewFit): void {
    this.setMode("room");
    this.atHome = false;
    const size = box.getSize(new THREE.Vector3());
    const c = box.getCenter(new THREE.Vector3());
    const portrait = fit.tx / fit.ty < 0.8;
    // Keep the viewer's side of the building, snapped to a three-quarter angle.
    const side = Math.atan2(this.camera.position.x - c.x, this.camera.position.z - c.z);
    const az = portrait ? (size.x >= size.z ? -Math.PI / 2 : 0) : THREE.MathUtils.clamp(side, -0.7, 0.7);
    const dir = new THREE.Vector3(Math.sin(az) * 0.85, portrait ? 1.25 : 0.85, Math.cos(az) * 0.85).normalize();
    const b = box.clone();
    b.max.y = Math.min(b.max.y, 2);
    const f = this.fitBox(b, dir, fit);
    this.flyTo(f.pos, f.target, 1.1);
  }

  follow(getPos: () => THREE.Vector3 | null): void {
    this.setMode("follow");
    this.atHome = false;
    this.followFn = getPos;
    const p = getPos();
    if (p) {
      const t = p.clone().setY(1.0);
      this.flyTo(t.clone().add(this.followOffset), t, 1.0);
    }
  }

  setMode(mode: CameraMode): void {
    if (this.mode === "walk" && mode !== "walk") {
      this.input.exit();
      if (this.isLocked()) document.exitPointerLock?.();
      this.touchLook = null;
      this.touchMove = { x: 0, y: 0 };
      this.camera.position.y = Math.max(this.camera.position.y, 3);
      this.onPhase?.("off");
    }
    this.mode = mode;
    this.controls.enabled = mode !== "walk";
    if (mode !== "follow") this.followFn = null;
  }

  /** Enter first-person at a world point (e.g. lobby entrance), facing `yaw`. */
  walk(at: THREE.Vector3, yaw: number): void {
    this.fly = null;
    const wasWalking = this.mode === "walk";
    this.setMode("walk");
    // Guaranteed-walkable spawn: never start inside a wall or furniture footprint.
    const spot = findClearSpot(at.x, at.z, (x, z) => this.blocked(x, z)) ?? [at.x, at.z];
    this.camera.position.set(spot[0], EYE, spot[1]);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = -0.05;
    this.applyLook();
    if (!wasWalking) this.input.enter();
    this.onPhase?.(this.input.phase);
    this.capture();
  }

  /** Current walk phase (off / free / look). */
  get walkPhase(): WalkPhase {
    return this.input.phase;
  }

  /** Free the mouse (exit pointer lock) but stay in walk mode — e.g. to type in a popover. */
  freeMouse(): void {
    if (this.input.free() && this.isLocked()) document.exitPointerLock?.();
    this.onPhase?.(this.input.phase);
  }

  /** (Re-)capture the mouse for mouse-look. Must run inside a user gesture (click / keydown). */
  capture(): void {
    if (this.mode !== "walk" || this.touchOnly || this.isLocked()) return;
    this.requestPointerLock();
  }

  /** Pointer lock lives on the canvas inside a shadow root: document.pointerLockElement is retargeted to the host. */
  isLocked(): boolean {
    const root = this.dom.getRootNode() as Document | ShadowRoot;
    return (root.pointerLockElement ?? document.pointerLockElement) === this.dom;
  }

  private applyLook(): void {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, "YXZ"));
    this.camera.quaternion.copy(q);
  }

  private onKey = (e: KeyboardEvent): void => {
    if (this.mode !== "walk") return;
    const { handled, action } = this.input.keyDown(e);
    if (!handled) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (action === "exit") this.onExitWalk?.();
    else if (action === "free") {
      if (this.isLocked()) document.exitPointerLock?.();
      this.onPhase?.(this.input.phase);
    } else if (action === "capture") this.capture();
    else if (action === "interact") this.onInteract?.();
  };
  private onKeyUp = (e: KeyboardEvent): void => {
    if (this.input.keyUp(e) && this.mode === "walk") e.stopImmediatePropagation();
  };
  private onBlur = (): void => {
    this.input.releaseAll();
    this.touchMove = { x: 0, y: 0 };
  };
  private onDown = (e: PointerEvent): void => {
    if (this.mode !== "walk" || e.pointerType === "mouse") return;
    // Touch: drag on the right half looks around (the left half has the joystick).
    const r = this.dom.getBoundingClientRect();
    if (e.clientX < r.left + r.width / 2) return;
    this.touchLook = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  private onMove = (e: PointerEvent): void => {
    if (this.mode !== "walk") return;
    if (this.touchLook && e.pointerId === this.touchLook.id) {
      const dx = e.clientX - this.touchLook.x;
      const dy = e.clientY - this.touchLook.y;
      this.touchLook.x = e.clientX;
      this.touchLook.y = e.clientY;
      this.yaw -= dx * 0.005;
      this.pitch = clampPitch(this.pitch - dy * 0.005);
      this.applyLook();
      return;
    }
    if (!this.isLocked()) return; // free mouse: the view stays put
    const next = this.input.look(this.yaw, this.pitch, e.movementX, e.movementY);
    if (next.yaw === this.yaw && next.pitch === this.pitch) return;
    this.yaw = next.yaw;
    this.pitch = next.pitch;
    this.applyLook();
  };
  private onUp = (e: PointerEvent): void => {
    if (this.touchLook && e.pointerId === this.touchLook.id) this.touchLook = null;
  };
  private onLockChange = (): void => {
    const action = this.input.lockChanged(this.isLocked(), document.hasFocus() && document.visibilityState === "visible");
    if (action === "exit") this.onExitWalk?.();
    this.onPhase?.(this.mode === "walk" ? this.input.phase : "off");
  };
  private onLockError = (): void => {
    // Lock refused (no gesture / sandbox): stay in "free" — a click on the view retries.
    this.onPhase?.(this.input.phase);
  };

  /** Virtual joystick / touch input for walk mode (−1..1). */
  touchMove = { x: 0, y: 0 };

  update(dt: number): boolean {
    let moving = false;
    if (this.fly) {
      const f = this.fly;
      // Wall-clock progress: flights land on time even when frames are slow.
      f.t = Math.min(1, (performance.now() - f.start) / 1000 / f.dur);
      const e = f.t < 0.5 ? 4 * f.t * f.t * f.t : 1 - Math.pow(-2 * f.t + 2, 3) / 2;
      // Arc: lift the camera a little mid-flight so fly-ins feel cinematic.
      const lift = Math.sin(Math.PI * e) * Math.min(4, f.fromPos.distanceTo(f.pos) * 0.12);
      this.camera.position.lerpVectors(f.fromPos, f.pos, e).y += lift;
      this.controls.target.lerpVectors(f.fromTarget, f.target, e);
      if (f.t >= 1) this.fly = null;
      moving = true;
    }
    if (this.mode === "walk") {
      const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
      const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
      const it = this.input.intent(this.touchMove);
      const want = new THREE.Vector3().addScaledVector(fwd, it.forward).addScaledVector(right, it.strafe);
      const speed = it.run ? 5 : 2.6;
      this.vel.lerp(want.multiplyScalar(speed), 1 - Math.exp(-dt * 10));
      if (this.vel.lengthSq() > 1e-4) {
        moving = true;
        const p = this.camera.position;
        // Sub-step so a slow frame can't tunnel through a thin wall (cell = 0.25 m).
        const steps = Math.max(1, Math.ceil((this.vel.length() * dt) / 0.1));
        for (let i = 0; i < steps; i++) {
          const [nx, nz] = slideMove(p.x, p.z, (this.vel.x * dt) / steps, (this.vel.z * dt) / steps, (x, z) => this.blocked(x, z));
          p.x = nx;
          p.z = nz;
        }
        this.bob += dt * this.vel.length() * 2.4;
        p.y = EYE + Math.sin(this.bob * 2) * 0.025;
      }
      return true;
    }
    if (this.mode === "follow" && this.followFn) {
      const p = this.followFn();
      if (p) {
        const t = p.clone().setY(1.0);
        if (!this.fly) {
          const delta = t.clone().sub(this.controls.target);
          const k = 1 - Math.exp(-dt * 4);
          this.controls.target.addScaledVector(delta, k);
          this.camera.position.addScaledVector(delta, k);
        }
        moving = true;
      }
    }
    const changed = this.controls.update(dt);
    return moving || changed;
  }

  blocked(x: number, z: number): boolean {
    if (!this.nav) return false;
    // Player radius ~0.25 m: probe a small cross.
    // Walls and furniture footprints are solid (rugs / hanging lamps are not).
    for (const [dx, dz] of [[0, 0], [0.18, 0], [-0.18, 0], [0, 0.18], [0, -0.18]] as const) if (!this.nav.walkable(x + dx, z + dz)) return true;
    return false;
  }

  requestPointerLock(): void {
    try {
      const p = this.dom.requestPointerLock?.() as unknown as Promise<void> | undefined;
      void p?.catch?.((err: unknown) => {
        // Refused (no user gesture, or re-requested too soon after a release): stay "free";
        // the next click on the view retries.
        console.debug("[office3d] pointer lock refused", err);
        this.onPhase?.(this.input.phase);
      });
    } catch {
      /* optional */
    }
  }

  dispose(): void {
    this.controls.dispose();
    if (this.isLocked()) document.exitPointerLock?.();
    window.removeEventListener("keydown", this.onKey, true);
    window.removeEventListener("keyup", this.onKeyUp, true);
    window.removeEventListener("blur", this.onBlur);
    document.removeEventListener("visibilitychange", this.onBlur);
    this.dom.removeEventListener("pointerdown", this.onDown);
    window.removeEventListener("pointermove", this.onMove);
    window.removeEventListener("pointerup", this.onUp);
    window.removeEventListener("pointercancel", this.onUp);
    document.removeEventListener("pointerlockchange", this.onLockChange);
    document.removeEventListener("pointerlockerror", this.onLockError);
  }
}
