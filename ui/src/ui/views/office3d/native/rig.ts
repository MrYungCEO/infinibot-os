/**
 * Touch camera: orbit (one finger turns, two pinch + pan), follow, and
 * first-person walk (joystick + drag look) with the web office's collision
 * rules (walk-input.ts slideMove / findClearSpot on the same NavGrid).
 */
import * as THREE from "three";
import type { NavGrid } from "../plan";
import { WalkInput, clampPitch, findClearSpot, slideMove } from "../walk-input";

export type RigMode = "orbit" | "follow" | "walk";
const EYE = 1.62;
const LOOK = 0.0052; // rad per pt

interface Fly { t: number; dur: number; p0: THREE.Vector3; p1: THREE.Vector3; y0: number; y1: number; x0: number; x1: number; r0: number; r1: number }

export class TouchRig {
  mode: RigMode = "orbit";
  nav: NavGrid | null = null;
  readonly target = new THREE.Vector3();
  /** Orbit: angle around / above the target, distance. */
  az = 0.75;
  pol = 0.85;
  dist = 30;
  yaw = 0;
  pitch = -0.05;
  /** Joystick −1..1 (x right, y down) + run. */
  move = { x: 0, y: 0, run: false };
  minDist = 3;
  maxDist = 90;
  /** Showing the whole office, untouched since: safe to re-fit when the view changes. */
  framed = false;
  onArrive: (() => void) | null = null;
  onStep: (() => void) | null = null;
  private input = new WalkInput();
  private vel = new THREE.Vector3();
  private bob = 0;
  private vAz = 0;
  private vPol = 0;
  private fly: Fly | null = null;
  private follow: (() => THREE.Vector3 | null) | null = null;
  private path: Array<[number, number]> = [];
  private pathLook: THREE.Vector3 | null = null;
  private dirty = true;

  constructor(readonly camera: THREE.PerspectiveCamera, readonly reducedMotion = false) {}

  get walking(): boolean {
    return this.mode === "walk";
  }
  /** Something is moving: keep full frame rate. */
  get busy(): boolean {
    return !!this.fly || this.path.length > 0 || Math.abs(this.vAz) + Math.abs(this.vPol) > 1e-3 || this.vel.lengthSq() > 1e-3 || this.move.x !== 0 || this.move.y !== 0;
  }

  // ── gestures ──
  orbitBy(dx: number, dy: number): void {
    this.framed = false;
    this.fly = null;
    this.az -= dx * 0.0062;
    this.pol = Math.max(0.12, Math.min(1.45, this.pol - dy * 0.0052));
    this.dirty = true;
  }
  /** Release velocity (pt/s) → inertia. */
  fling(vx: number, vy: number): void {
    if (this.mode === "walk" || this.reducedMotion) return;
    this.vAz = -vx * 0.0062;
    this.vPol = -vy * 0.0052;
  }
  grab(): void {
    this.vAz = this.vPol = 0;
  }
  zoomBy(f: number): void {
    this.framed = false;
    this.fly = null;
    this.dist = Math.max(this.minDist, Math.min(this.maxDist, this.dist / f));
    this.dirty = true;
  }
  panBy(dx: number, dy: number, height: number): void {
    this.framed = false;
    if (this.mode === "follow") this.release();
    const k = (2 * this.dist * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, height);
    const fx = -Math.sin(this.az);
    const fz = -Math.cos(this.az);
    this.target.x -= (-fz * dx - (fx * dy) / Math.max(0.35, Math.sin(1.57 - this.pol))) * k;
    this.target.z -= (fx * dx - (fz * dy) / Math.max(0.35, Math.sin(1.57 - this.pol))) * k;
    this.dirty = true;
  }
  lookBy(dx: number, dy: number): void {
    this.yaw -= dx * LOOK;
    this.pitch = clampPitch(this.pitch - dy * LOOK);
    this.pathLook = null;
    this.dirty = true;
  }

  // ── moves ──
  flyTo(target: THREE.Vector3, dist: number, opts: { az?: number; pol?: number; dur?: number } = {}): void {
    if (this.mode === "walk") return;
    this.framed = false;
    this.vAz = this.vPol = 0;
    const dur = this.reducedMotion ? 0.001 : (opts.dur ?? 0.9);
    let az = opts.az ?? this.az;
    az = this.az + Math.atan2(Math.sin(az - this.az), Math.cos(az - this.az));
    this.fly = { t: 0, dur, p0: this.target.clone(), p1: target.clone(), y0: this.az, y1: az, x0: this.pol, x1: opts.pol ?? this.pol, r0: this.dist, r1: dist };
  }
  /**
   * Fit a box exactly into the part of the view left free by overlays
   * (insets: fractions of the height), for the current aspect.
   */
  frame(box: THREE.Box3, insets = { top: 0, bottom: 0 }, instant = false): void {
    const c = box.getCenter(new THREE.Vector3());
    const s = box.getSize(new THREE.Vector3());
    const tall = this.camera.aspect < 1;
    // Portrait: look along the building's long side so it fills the screen height.
    const az = tall === s.x > s.z ? Math.PI / 2 - 0.2 : 0.42;
    const pol = tall ? 0.62 : 0.8;
    const back = new THREE.Vector3(Math.sin(az) * Math.sin(pol), Math.cos(pol), Math.cos(az) * Math.sin(pol));
    const right = new THREE.Vector3(Math.cos(az), 0, -Math.sin(az));
    const up = new THREE.Vector3().crossVectors(back, right);
    const tv = Math.tan((this.camera.fov * Math.PI) / 360);
    const th = tv * this.camera.aspect * 0.95;
    const hi = (1 - 2 * insets.top) * tv;
    const lo = (-1 + 2 * insets.bottom) * tv;
    let xr = -Infinity;
    let xl = -Infinity;
    let yt = -Infinity;
    let yb = Infinity;
    const q = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      q.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(c);
      const x = q.dot(right);
      const y = q.dot(up);
      const z = q.dot(back);
      xr = Math.max(xr, x / th + z);
      xl = Math.max(xl, -x / th + z);
      yt = Math.max(yt, y + hi * z);
      yb = Math.min(yb, y + lo * z);
    }
    // Distance at which both axes fit, and the sideways / vertical shift that centres it.
    const d = Math.max((xr + xl) / 2, (yt - yb) / Math.max(0.2 * tv, hi - lo));
    const eye = c.clone().addScaledVector(back, d).addScaledVector(right, (th * (xr - xl)) / 2).addScaledVector(up, (yt - hi * d + yb - lo * d) / 2);
    const dist = (eye.y - 0.6) / back.y;
    const target = eye.addScaledVector(back, -dist);
    this.maxDist = dist * 2;
    if (instant) {
      this.target.copy(target);
      this.az = az;
      this.pol = pol;
      this.dist = dist;
      this.fly = null;
      this.dirty = true;
    } else this.flyTo(target, dist, { az, pol });
    this.framed = true;
  }
  followPos(fn: () => THREE.Vector3 | null): void {
    this.framed = false;
    this.mode = "follow";
    this.follow = fn;
    const p = fn();
    if (p) this.flyTo(new THREE.Vector3(p.x, 1, p.z), Math.min(this.dist, 8.5), { pol: 1.05 });
  }
  release(): void {
    if (this.mode === "follow") this.mode = "orbit";
    this.follow = null;
  }

  walk(x: number, z: number, yaw: number): void {
    this.framed = false;
    this.fly = null;
    this.follow = null;
    this.mode = "walk";
    this.input.enter();
    const p = findClearSpot(x, z, (a, b) => this.blocked(a, b)) ?? [x, z];
    this.camera.position.set(p[0], EYE, p[1]);
    this.vel.set(0, 0, 0);
    this.path = [];
    this.yaw = yaw;
    this.pitch = -0.17;
    this.dirty = true;
  }
  exitWalk(): void {
    if (this.mode !== "walk") return;
    const p = this.camera.position;
    this.target.set(p.x, 0.8, p.z);
    this.az = this.yaw;
    this.dist = 4;
    this.pol = 1.1;
    this.mode = "orbit";
    this.move = { x: 0, y: 0, run: false };
    this.input.exit();
    this.path = [];
    this.dirty = true;
  }
  /** Walk along the nav path to a spot, then face `look`. False when unreachable. */
  walkTo(x: number, z: number, look: THREE.Vector3 | null, stop = 0): boolean {
    if (this.mode !== "walk" || !this.nav) return false;
    const p = this.camera.position;
    const path = this.nav.findPath(p.x, p.z, x, z);
    if (!path?.length) return false;
    const pts = path.slice(1);
    // Stop short of the target (talk distance).
    while (stop > 0 && pts.length > 1 && Math.hypot(pts[pts.length - 1]![0] - x, pts[pts.length - 1]![1] - z) < stop && Math.hypot(pts[pts.length - 2]![0] - x, pts[pts.length - 2]![1] - z) < stop) pts.pop();
    if (stop > 0 && pts.length) {
      const last = pts[pts.length - 1]!;
      const prev = pts.length > 1 ? pts[pts.length - 2]! : ([p.x, p.z] as [number, number]);
      const l = Math.hypot(last[0] - prev[0], last[1] - prev[1]);
      const over = stop - Math.hypot(last[0] - x, last[1] - z);
      if (over > 0 && l > 1e-3) {
        const k = Math.max(0, 1 - over / l);
        pts[pts.length - 1] = [prev[0] + (last[0] - prev[0]) * k, prev[1] + (last[1] - prev[1]) * k];
      }
    }
    this.path = pts;
    this.pathLook = look;
    return true;
  }
  stopPath(): void {
    this.path = [];
    this.pathLook = null;
  }

  blocked(x: number, z: number): boolean {
    const n = this.nav;
    if (!n) return false;
    return !n.walkable(x, z) || !n.walkable(x + 0.18, z) || !n.walkable(x - 0.18, z) || !n.walkable(x, z + 0.18) || !n.walkable(x, z - 0.18);
  }

  private turnTo(yaw: number, k: number): void {
    const d = Math.atan2(Math.sin(yaw - this.yaw), Math.cos(yaw - this.yaw));
    this.yaw += d * k;
  }

  /** Returns true when the view changed. */
  update(dt: number): boolean {
    const cam = this.camera;
    if (this.mode === "walk") {
      const p = cam.position;
      const manual = this.move.x !== 0 || this.move.y !== 0;
      if (manual) this.stopPath();
      let wx = 0;
      let wz = 0;
      if (this.path.length) {
        const [nx, nz] = this.path[0]!;
        const dx = nx - p.x;
        const dz = nz - p.z;
        const d = Math.hypot(dx, dz);
        const sp = 3.2;
        if (d < 0.12 + sp * dt) {
          this.path.shift();
          if (!this.path.length) this.onArrive?.();
        } else {
          wx = (dx / d) * sp;
          wz = (dz / d) * sp;
          this.turnTo(Math.atan2(-dx, -dz), 1 - Math.exp(-dt * 5));
          this.pitch += (-0.17 - this.pitch) * (1 - Math.exp(-dt * 3));
        }
        this.vel.set(wx, 0, wz);
        p.x += this.vel.x * dt;
        p.z += this.vel.z * dt;
      } else {
        const it = this.input.intent(this.move);
        const fx = -Math.sin(this.yaw);
        const fz = -Math.cos(this.yaw);
        const sp = this.move.run ? 5 : 2.6;
        wx = (fx * it.forward - fz * it.strafe) * sp;
        wz = (fz * it.forward + fx * it.strafe) * sp;
        const k = 1 - Math.exp(-dt * 10);
        this.vel.x += (wx - this.vel.x) * k;
        this.vel.z += (wz - this.vel.z) * k;
        if (this.pathLook) {
          const l = this.pathLook;
          this.turnTo(Math.atan2(p.x - l.x, p.z - l.z), 1 - Math.exp(-dt * 6));
          if (Math.abs(Math.atan2(Math.sin(Math.atan2(p.x - l.x, p.z - l.z) - this.yaw), Math.cos(Math.atan2(p.x - l.x, p.z - l.z) - this.yaw))) < 0.01) this.pathLook = null;
          this.dirty = true;
        }
        if (this.vel.lengthSq() > 1e-4) {
          const steps = Math.max(1, Math.ceil((Math.hypot(this.vel.x, this.vel.z) * dt) / 0.1));
          for (let i = 0; i < steps; i++) {
            const n = slideMove(p.x, p.z, (this.vel.x * dt) / steps, (this.vel.z * dt) / steps, (x, z) => this.blocked(x, z));
            p.x = n[0];
            p.z = n[1];
          }
        } else this.vel.set(0, 0, 0);
      }
      const v = Math.hypot(this.vel.x, this.vel.z);
      const moved = v > 0.02;
      if (moved && !this.reducedMotion) {
        const before = Math.floor(this.bob / Math.PI);
        this.bob += dt * v * 2.4;
        if (Math.floor(this.bob / Math.PI) !== before) this.onStep?.();
        p.y = EYE + Math.sin(this.bob * 2) * 0.022;
      }
      const changed = moved || this.dirty;
      this.dirty = false;
      if (changed) {
        cam.rotation.set(this.pitch, this.yaw, 0, "YXZ");
        cam.updateMatrixWorld(true);
      }
      return changed;
    }
    if (this.fly) {
      const f = this.fly;
      f.t = Math.min(1, f.t + dt / f.dur);
      const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
      this.target.lerpVectors(f.p0, f.p1, e);
      this.az = f.y0 + (f.y1 - f.y0) * e;
      this.pol = f.x0 + (f.x1 - f.x0) * e;
      this.dist = f.r0 + (f.r1 - f.r0) * e + Math.sin(Math.PI * e) * Math.min(3, this.target.distanceTo(f.p0) * 0.1);
      if (f.t >= 1) {
        this.dist = f.r1;
        this.fly = null;
      }
      this.dirty = true;
    }
    if (this.mode === "follow" && this.follow && !this.fly) {
      const p = this.follow();
      if (p) {
        const k = 1 - Math.exp(-dt * 4);
        const dx = p.x - this.target.x;
        const dz = p.z - this.target.z;
        if (Math.abs(dx) + Math.abs(dz) > 1e-3) {
          this.target.x += dx * k;
          this.target.z += dz * k;
          this.dirty = true;
        }
      }
    }
    if (this.vAz || this.vPol) {
      this.az += this.vAz * dt;
      this.pol = Math.max(0.12, Math.min(1.45, this.pol + this.vPol * dt));
      const k = Math.exp(-dt * 4.5);
      this.vAz *= k;
      this.vPol *= k;
      if (Math.abs(this.vAz) + Math.abs(this.vPol) < 0.01) this.vAz = this.vPol = 0;
      this.dirty = true;
    }
    if (!this.dirty) return false;
    this.dirty = false;
    const s = Math.sin(this.pol);
    cam.position.set(this.target.x + Math.sin(this.az) * s * this.dist, this.target.y + Math.cos(this.pol) * this.dist, this.target.z + Math.cos(this.az) * s * this.dist);
    cam.lookAt(this.target);
    cam.updateMatrixWorld(true);
    return true;
  }
  touch(): void {
    this.dirty = true;
  }
}
