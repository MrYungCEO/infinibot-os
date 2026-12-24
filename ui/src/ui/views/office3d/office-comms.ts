/**
 * OfficeComms — the office's live communication + audit visuals (three.js).
 *
 *   • Arcs: glowing packet + dotted trail between two avatars (assignment on
 *     spawn, report on hand-off to the spawner, cross messages). ONE
 *     InstancedMesh for every arc (MAX_ARCS × (DOTS+1) instances); endpoints
 *     follow the walking avatars.
 *   • Bursts: expanding floor rings (tool pulse in the tool-family colour,
 *     completion burst green/red, alarm pulse, spawn ring) — one InstancedMesh.
 *   • Desk glow: the screen in front of every working agent glows in the
 *     colour of its current tool — one InstancedMesh.
 *   • Auditor screen: a big canvas-texture wall screen in the Auditor room
 *     listing the runs under review and their verdicts (redrawn on change).
 *
 * Everything is preallocated; update() does no allocations.
 */
import * as THREE from "three";
import type { ArcBeat } from "./comms-model";
import { VERDICT_CSS, VERDICT_TEXT, type Verdict } from "./run-phase";

export const MAX_ARCS = 24;
const DOTS = 22;
const PER_ARC = DOTS + 1;
const MAX_BURSTS = 32;
export const MAX_GLOWS = 48;
const TRAVEL_MIN = 1.0;
const TRAVEL_MAX = 2.4;
const HOLD = 2.6;
const FADE = 0.7;

export const ARC_COLORS: Record<string, number> = { assign: 0x38bdf8, report: 0xf5c542, message: 0xf472b6, review: 0xb48bff, operator: 0xff9f43 };

export interface ArcInfo {
  beat: ArcBeat;
  fromId: string;
  toId: string;
  /** Screen position of the packet / midpoint (CSS px), updated by the scene's overlay pass. */
  sx: number;
  sy: number;
  onScreen: boolean;
  /** Travel progress (1 = delivered; keeps growing while it holds). */
  progress: number;
  alive: boolean;
}

interface ArcSlot {
  active: boolean;
  info: ArcInfo | null;
  t0: number;
  travel: number;
  color: THREE.Color;
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  big: boolean;
}

interface BurstSlot {
  active: boolean;
  x: number;
  z: number;
  t0: number;
  dur: number;
  r0: number;
  r1: number;
  color: THREE.Color;
}

export interface GlowSpec {
  x: number;
  z: number;
  rot: number;
  color: number;
  y?: number;
}

export interface ReviewRow {
  key: string;
  label: string;
  stage: string;
  verdict: Verdict | null;
  since: number;
  agent?: string;
}

export type PosFn = (id: string, out: THREE.Vector3) => boolean;

const tmpM = new THREE.Matrix4();
const rotX = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
const tmpV = new THREE.Vector3();
const tmpC = new THREE.Color();
const WHITE = new THREE.Color(0xffffff);
const HIDE = new THREE.Matrix4().makeScale(0, 0, 0);

export class OfficeComms {
  readonly group = new THREE.Group();
  private arcMesh: THREE.InstancedMesh;
  private burstMesh: THREE.InstancedMesh;
  private glowMesh: THREE.InstancedMesh;
  private arcs: ArcSlot[] = [];
  private bursts: BurstSlot[] = [];
  private screen: { mesh: THREE.Mesh; frame: THREE.Mesh; tex: THREE.CanvasTexture; canvas: HTMLCanvasElement; lastKey: string; anchor: THREE.Vector3 } | null = null;
  private time = 0;
  private live: ArcInfo[] = [];

  constructor() {
    this.group.name = "office-comms";
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
    this.arcMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.085, 1), dotMat, MAX_ARCS * PER_ARC);
    this.arcMesh.renderOrder = 20;
    this.arcMesh.name = "comms-arcs";
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide });
    this.burstMesh = new THREE.InstancedMesh(new THREE.RingGeometry(0.86, 1, 48), ringMat, MAX_BURSTS);
    this.burstMesh.renderOrder = 19;
    this.burstMesh.name = "comms-bursts";
    const glowMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide });
    this.glowMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.62, 0.36), glowMat, MAX_GLOWS);
    this.glowMesh.name = "comms-desk-glow";
    for (const m of [this.arcMesh, this.burstMesh, this.glowMesh]) {
      m.frustumCulled = false;
      for (let i = 0; i < m.count; i++) {
        m.setMatrixAt(i, HIDE);
        m.setColorAt(i, WHITE);
      }
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(m);
    }
    for (let i = 0; i < MAX_ARCS; i++) this.arcs.push({ active: false, info: null, t0: 0, travel: 1, color: new THREE.Color(), a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), big: false });
    for (let i = 0; i < MAX_BURSTS; i++) this.bursts.push({ active: false, x: 0, z: 0, t0: 0, dur: 1, r0: 0.3, r1: 1.4, color: new THREE.Color() });
  }

  // ── Arcs ───────────────────────────────────────────────────────────────

  /** Start an arc for a beat (pool: reuses the oldest slot when full). False when an end can't be placed. */
  addArc(beat: ArcBeat, fromId: string, toId: string, pos: PosFn): boolean {
    if (!pos(fromId, tmpV) || !pos(toId, tmpV)) return false;
    let idx = this.arcs.findIndex((s) => !s.active);
    if (idx < 0) {
      idx = 0;
      for (let i = 1; i < MAX_ARCS; i++) if (this.arcs[i]!.t0 < this.arcs[idx]!.t0) idx = i;
    }
    const slot = this.arcs[idx]!;
    if (slot.info) slot.info.alive = false;
    const info: ArcInfo = { beat, fromId, toId, sx: 0, sy: 0, onScreen: false, progress: 0, alive: true };
    slot.active = true;
    slot.info = info;
    slot.t0 = this.time;
    slot.big = beat.kind === "report" || beat.kind === "assign";
    const key = beat.kind === "message" ? (beat.via === "subagent_message" ? "operator" : beat.via === "review" ? "review" : "message") : beat.kind;
    slot.color.setHex(ARC_COLORS[key] ?? ARC_COLORS.message!);
    pos(fromId, slot.a);
    pos(toId, slot.b);
    slot.travel = THREE.MathUtils.clamp(slot.a.distanceTo(slot.b) / 7, TRAVEL_MIN, TRAVEL_MAX);
    const base = idx * PER_ARC;
    for (let j = 0; j < PER_ARC; j++) this.arcMesh.setColorAt(base + j, j === DOTS ? tmpC.copy(slot.color).lerp(WHITE, 0.35) : slot.color);
    if (this.arcMesh.instanceColor) this.arcMesh.instanceColor.needsUpdate = true;
    return true;
  }

  get liveArcs(): number {
    let n = 0;
    for (const s of this.arcs) if (s.active) n++;
    return n;
  }

  private bez(s: ArcSlot, t: number, out: THREE.Vector3): THREE.Vector3 {
    const u = 1 - t;
    return out.set(u * u * s.a.x + 2 * u * t * s.c.x + t * t * s.b.x, u * u * s.a.y + 2 * u * t * s.c.y + t * t * s.b.y, u * u * s.a.z + 2 * u * t * s.c.z + t * t * s.b.z);
  }

  /** World position of the packet (or the arc midpoint once delivered). */
  arcAnchor(info: ArcInfo, out: THREE.Vector3): THREE.Vector3 | null {
    for (const s of this.arcs) if (s.active && s.info === info) return this.bez(s, info.progress >= 1 ? 0.5 : Math.max(0, info.progress), out);
    return null;
  }

  /** Live arcs (reused array — read, don't keep). */
  activeArcInfos(): readonly ArcInfo[] {
    this.live.length = 0;
    for (const s of this.arcs) if (s.active && s.info) this.live.push(s.info);
    return this.live;
  }

  /** Arc whose packet/midpoint is within `radius` CSS px of (x, y). */
  pickArc(x: number, y: number, radius = 24): ArcInfo | null {
    let best: ArcInfo | null = null;
    let bd = radius;
    for (const s of this.arcs) {
      const info = s.info;
      if (!s.active || !info?.onScreen) continue;
      const d = Math.hypot(info.sx - x, info.sy - y);
      if (d < bd) {
        bd = d;
        best = info;
      }
    }
    return best;
  }

  // ── Bursts ─────────────────────────────────────────────────────────────

  burst(x: number, z: number, color: number, kind: "tool" | "complete" | "alarm" | "spawn" = "tool"): void {
    let idx = this.bursts.findIndex((b) => !b.active);
    if (idx < 0) {
      idx = 0;
      for (let i = 1; i < MAX_BURSTS; i++) if (this.bursts[i]!.t0 < this.bursts[idx]!.t0) idx = i;
    }
    const b = this.bursts[idx]!;
    b.active = true;
    b.x = x;
    b.z = z;
    b.t0 = this.time;
    b.dur = kind === "complete" ? 1.1 : kind === "alarm" ? 1.4 : kind === "spawn" ? 1.0 : 0.65;
    b.r0 = kind === "tool" ? 0.35 : 0.4;
    b.r1 = kind === "complete" ? 2.2 : kind === "alarm" ? 1.8 : kind === "spawn" ? 1.6 : 1.1;
    b.color.setHex(color);
  }

  // ── Auditor screen ─────────────────────────────────────────────────────

  /** Mount the verdict screen on the Auditor room's north wall (room = world rect). */
  mountScreen(room: { x: number; z: number; w: number; d: number } | null, openAir = false): void {
    this.disposeScreen();
    if (!room || typeof document === "undefined") return;
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 512;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const w = Math.max(2.4, Math.min(4.6, room.w - 1.6));
    const h = w / 2;
    const y = openAir ? 1.75 : 1.68;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    mesh.position.set(room.x + room.w / 2, y, room.z + 0.24);
    mesh.name = "auditor-screen";
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x0b0c10, roughness: 0.35, metalness: 0.6 });
    const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.16, h + 0.16, 0.08), frameMat);
    frame.position.set(mesh.position.x, y, room.z + 0.18);
    if (openAir) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, y, 0.08), frameMat);
      post.position.set(-w / 2 + 0.1, -y / 2, 0);
      const post2 = post.clone();
      post2.position.x = w / 2 - 0.1;
      frame.add(post, post2);
    }
    this.group.add(frame, mesh);
    this.screen = { mesh, frame, tex, canvas, lastKey: "", anchor: new THREE.Vector3(mesh.position.x, y + h / 2 + 0.3, mesh.position.z) };
    this.drawScreen([], true);
  }

  get screenMesh(): THREE.Mesh | null {
    return this.screen?.mesh ?? null;
  }

  screenAnchor(): THREE.Vector3 | null {
    return this.screen?.anchor ?? null;
  }

  /** Redraw when the review list changes (cheap no-op otherwise; ages refresh every 5 s). */
  drawScreen(rows: readonly ReviewRow[], force = false, now = Date.now()): void {
    const sc = this.screen;
    if (!sc) return;
    const key = `${rows.map((r) => `${r.key}:${r.stage}:${r.verdict ?? ""}`).join("|")}|${Math.floor(now / 5000)}`;
    if (!force && key === sc.lastKey) return;
    sc.lastKey = key;
    const g = sc.canvas.getContext("2d");
    if (!g) return;
    const W = sc.canvas.width;
    const H = sc.canvas.height;
    const bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#161129");
    bg.addColorStop(1, "#07070d");
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = "rgba(180,139,255,.6)";
    g.lineWidth = 6;
    g.strokeRect(3, 3, W - 6, H - 6);
    g.fillStyle = "#b48bff";
    g.font = "700 30px Inter, system-ui, sans-serif";
    g.fillText("AUDITOR · VERIFIED-COMPLETION REVIEW", 34, 56);
    const reviewing = rows.filter((r) => r.stage === "audit" || r.stage === "to-audit").length;
    g.fillStyle = "rgba(242,239,232,.72)";
    g.font = "600 22px Inter, system-ui, sans-serif";
    g.fillText(`${reviewing} under review · ${rows.filter((r) => r.verdict).length} verdicts`, 34, 92);
    const last = rows.find((r) => r.verdict);
    if (last?.verdict) {
      g.fillStyle = VERDICT_CSS[last.verdict];
      g.font = "800 46px Inter, system-ui, sans-serif";
      const t = VERDICT_TEXT[last.verdict].toUpperCase();
      g.fillText(t, W - g.measureText(t).width - 34, 80);
    }
    const list = rows.slice(0, 6);
    g.font = "600 25px Inter, system-ui, sans-serif";
    if (!list.length) {
      g.fillStyle = "rgba(242,239,232,.45)";
      g.fillText("No runs under review — every run reports here before it completes.", 34, 190);
    }
    list.forEach((r, i) => {
      const y = 150 + i * 58;
      g.fillStyle = i % 2 ? "rgba(255,255,255,.03)" : "rgba(255,255,255,.06)";
      g.fillRect(24, y - 34, W - 48, 50);
      g.fillStyle = "#f2efe8";
      g.font = "600 25px Inter, system-ui, sans-serif";
      g.fillText(r.label.length > 36 ? `${r.label.slice(0, 35)}…` : r.label, 40, y);
      const chip = r.verdict ? VERDICT_TEXT[r.verdict] : r.stage === "to-audit" ? "Arriving…" : "Reviewing…";
      g.font = "700 22px Inter, system-ui, sans-serif";
      const cw = g.measureText(chip).width + 28;
      g.fillStyle = r.verdict ? VERDICT_CSS[r.verdict] : "#b48bff";
      roundRect(g, W - cw - 150, y - 27, cw, 36, 18);
      g.fill();
      g.fillStyle = "#0b0b0d";
      g.fillText(chip, W - cw - 136, y - 1);
      g.fillStyle = "rgba(242,239,232,.6)";
      g.font = "600 21px Inter, system-ui, sans-serif";
      const secs = Math.max(0, Math.round((now - r.since) / 1000));
      g.fillText(secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m`, W - 118, y - 1);
    });
    sc.tex.needsUpdate = true;
  }

  private disposeScreen(): void {
    if (!this.screen) return;
    const { mesh, frame, tex } = this.screen;
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
    frame.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    (frame.material as THREE.Material).dispose();
    tex.dispose();
    mesh.removeFromParent();
    frame.removeFromParent();
    this.screen = null;
  }

  // ── Frame ──────────────────────────────────────────────────────────────

  update(dt: number, pos: PosFn, glows: readonly GlowSpec[], glowCount: number): void {
    this.time += dt;
    const T = this.time;
    for (let i = 0; i < MAX_ARCS; i++) {
      const s = this.arcs[i]!;
      const base = i * PER_ARC;
      if (!s.active || !s.info) continue;
      const age = T - s.t0;
      if (age > s.travel + HOLD + FADE) {
        s.active = false;
        s.info.alive = false;
        s.info = null;
        for (let j = 0; j < PER_ARC; j++) this.arcMesh.setMatrixAt(base + j, HIDE);
        continue;
      }
      // Follow the walking avatars (chest height).
      if (pos(s.info.fromId, tmpV)) s.a.set(tmpV.x, 1.55, tmpV.z);
      if (pos(s.info.toId, tmpV)) s.b.set(tmpV.x, 1.55, tmpV.z);
      const dist = Math.hypot(s.b.x - s.a.x, s.b.z - s.a.z);
      s.c.set((s.a.x + s.b.x) / 2, 2.3 + Math.min(2.2, dist * 0.08), (s.a.z + s.b.z) / 2);
      const prog = Math.min(1, age / s.travel);
      s.info.progress = age / s.travel;
      const fade = age > s.travel + HOLD ? 1 - (age - s.travel - HOLD) / FADE : 1;
      for (let j = 0; j < DOTS; j++) {
        const t = j / (DOTS - 1);
        if (t > prog) {
          this.arcMesh.setMatrixAt(base + j, HIDE);
          continue;
        }
        const flow = 0.6 + 0.4 * Math.sin((t * 9 - T * 6) * Math.PI * 0.5);
        const sc = (s.big ? 1.05 : 0.85) * flow * fade;
        this.bez(s, t, tmpV);
        tmpM.makeScale(sc, sc, sc).setPosition(tmpV);
        this.arcMesh.setMatrixAt(base + j, tmpM);
      }
      const pop = prog >= 1 ? 1 + Math.max(0, 0.6 - (age - s.travel)) * 2.2 : 1;
      const hs = (s.big ? 3.4 : 2.6) * pop * (prog >= 1 ? Math.max(0, fade) * 0.75 : 1) * (0.92 + Math.sin(T * 14) * 0.08);
      this.bez(s, prog, tmpV);
      tmpM.makeScale(hs, hs, hs).setPosition(tmpV);
      this.arcMesh.setMatrixAt(base + DOTS, tmpM);
    }
    this.arcMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < MAX_BURSTS; i++) {
      const b = this.bursts[i]!;
      if (!b.active) continue;
      const k = (T - b.t0) / b.dur;
      if (k >= 1) {
        b.active = false;
        this.burstMesh.setMatrixAt(i, HIDE);
        continue;
      }
      const e = 1 - (1 - k) * (1 - k);
      const r = b.r0 + (b.r1 - b.r0) * e;
      tmpM.copy(rotX).scale(tmpV.set(r, r, r)).setPosition(b.x, 0.05, b.z);
      this.burstMesh.setMatrixAt(i, tmpM);
      this.burstMesh.setColorAt(i, tmpC.copy(b.color).multiplyScalar(1 - k));
    }
    this.burstMesh.instanceMatrix.needsUpdate = true;
    if (this.burstMesh.instanceColor) this.burstMesh.instanceColor.needsUpdate = true;
    const n = Math.min(glowCount, MAX_GLOWS);
    for (let i = 0; i < MAX_GLOWS; i++) {
      if (i >= n) {
        this.glowMesh.setMatrixAt(i, HIDE);
        continue;
      }
      const gl = glows[i]!;
      tmpM.makeRotationY(gl.rot + Math.PI).setPosition(gl.x + Math.sin(gl.rot) * 0.62, gl.y ?? 1.02, gl.z + Math.cos(gl.rot) * 0.62);
      this.glowMesh.setMatrixAt(i, tmpM);
      const flick = 0.65 + 0.35 * Math.sin(T * 7 + i * 1.7) * Math.sin(T * 3.1 + i);
      this.glowMesh.setColorAt(i, tmpC.setHex(gl.color).multiplyScalar(0.55 + flick * 0.45));
    }
    this.glowMesh.instanceMatrix.needsUpdate = true;
    if (this.glowMesh.instanceColor) this.glowMesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.disposeScreen();
    for (const m of [this.arcMesh, this.burstMesh, this.glowMesh]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      m.dispose();
    }
    this.group.removeFromParent();
  }
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
