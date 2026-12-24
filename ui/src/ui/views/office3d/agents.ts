/**
 * Office occupants: one Avatar per OfficeAgentData, with behaviour.
 *
 *   busy (working / thinking / waiting / error) → walk to the home desk, sit;
 *       working types, thinking strokes chin.
 *   idle → wander between leisure seats (sofas, beanbags, stools, benches)
 *       and activity spots (pool table, coffee, arcade…), dwell, sometimes
 *       return to the desk.
 *
 * Paths come from the office NavGrid (A* + string pulling), so avatars use
 * doors and walk around furniture.
 */
import * as THREE from "three";
import { type OfficeAgentData, bubbleText } from "./agent-binding";
import { Avatar, type AvatarPose } from "./avatars";
import { deskPose } from "./avatar-pose";
import { hashId } from "./avatar-skin";
import type { BuiltOffice, Seat } from "./scene-builder";

const WALK_SPEED = 1.35;

const LEISURE_LABEL: Record<string, string> = {
  sofa: "Taking a break",
  beanbag: "Chilling on a beanbag",
  armchair: "Reading",
  "lounge-chair": "Relaxing",
  "bar-stool": "Grabbing a coffee",
  "dining-table": "Having lunch",
  bench: "Getting some air",
  "sun-lounger": "Soaking up the sun",
  "guest-chair": "In a 1:1",
  "conference-table": "In a meeting",
};

type Target = { x: number; z: number; rot: number; seat?: Seat; label: string; roomName?: string };

/** A journey walk the view asks for (Auditor room, report to the spawner, leave). */
export interface Errand {
  stage: string;
  x: number;
  z: number;
  rot: number;
  label: string;
  pose?: AvatarPose;
}

export interface Occupant {
  data: OfficeAgentData;
  avatar: Avatar;
  home: Seat | null;
  path: Array<[number, number]>;
  target: Target | null;
  /** Leisure seat currently held. */
  held: Seat | null;
  dwellUntil: number;
  activity?: string;
  speed: number;
  heading: number;
  /** Journey walk in progress / held (overrides desk + wander behaviour). */
  errand: Errand | null;
  errandArrived: boolean;
  /** Identity of the wanted rooms the home desk was claimed from (re-home when they change). */
  homeKey: string;
}

export class OfficeAgents {
  readonly group = new THREE.Group();
  readonly occupants = new Map<string, Occupant>();
  private taken = new Map<string, string>(); // seatId → agentId
  private rng: () => number;
  private synced = false;
  /** Where new run workers walk in from (lobby entrance); null = appear at the desk. */
  entry: { x: number; z: number } | null = null;
  /** Called when an errand walk ends (journey `arrived`). */
  onArrive: ((id: string, stage: string) => void) | null = null;
  /** Floor height at a point (open-air decks sit lower). Unset = everyone walks at y 0 (phone engine). */
  floorAt: ((x: number, z: number) => number) | null = null;
  /** No idle strolling (prefers-reduced-motion). */
  calm = false;

  constructor(private office: BuiltOffice) {
    this.group.name = "agents";
    let s = 1234567;
    this.rng = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  }

  /** Swap the office (layout hot-reload): keep avatars, re-home everyone. */
  setOffice(office: BuiltOffice): void {
    this.office = office;
    this.taken.clear();
    for (const o of this.occupants.values()) {
      o.home = null;
      o.held = null;
      o.target = null;
      o.path = [];
    }
    for (const o of this.occupants.values()) this.place(o, true);
  }

  /** Reconcile with fresh data (add / update / remove). */
  sync(list: OfficeAgentData[]): void {
    const seen = new Set<string>();
    for (const d of list) {
      seen.add(d.id);
      const cur = this.occupants.get(d.id);
      if (cur) {
        const wasBusy = cur.data.status !== "idle";
        const skinChanged = JSON.stringify(cur.data.skin) !== JSON.stringify(d.skin);
        cur.data = d;
        if (skinChanged) {
          const pos = cur.avatar.root.position.clone();
          const rot = cur.avatar.root.rotation.y;
          cur.avatar.dispose();
          cur.avatar = new Avatar(d.skin);
          cur.avatar.root.position.copy(pos);
          cur.avatar.root.rotation.y = rot;
          this.group.add(cur.avatar.root);
        }
        cur.avatar.setStatus(d.phase?.phase ?? d.status);
        const hk = homeKeyOf(d);
        if (hk !== cur.homeKey) {
          cur.homeKey = hk;
          if (cur.home) this.taken.delete(cur.home.id);
          cur.home = null;
          if (!cur.errand) this.goHome(cur);
        }
        const busy = d.status !== "idle";
        if (busy !== wasBusy) {
          cur.dwellUntil = 0;
          if (busy) this.goHome(cur);
        }
        continue;
      }
      const avatar = new Avatar(d.skin);
      avatar.setStatus(d.phase?.phase ?? d.status);
      const occ: Occupant = { data: d, avatar, home: null, path: [], target: null, held: null, dwellUntil: 0, speed: 0, heading: 0, errand: null, errandArrived: false, homeKey: homeKeyOf(d) };
      this.occupants.set(d.id, occ);
      this.group.add(avatar.root);
      // Runs that start while the office is open walk in from the lobby to their desk.
      if (this.synced && d.worker && this.entry && !d.lingering) {
        const p = this.office.nav.nearestFree(this.entry.x, this.entry.z) ?? [this.entry.x, this.entry.z];
        avatar.root.position.set(p[0], 0, p[1]);
        this.goHome(occ);
        occ.activity = "Arriving for a new task";
      } else this.place(occ, true);
    }
    this.synced = true;
    for (const [id, o] of [...this.occupants]) {
      if (seen.has(id)) continue;
      this.release(o);
      if (o.home) this.taken.delete(o.home.id);
      o.avatar.dispose();
      this.occupants.delete(id);
    }
  }

  private claimHome(o: Occupant): Seat | null {
    if (o.home) return o.home;
    const seats = this.office.seats.filter((s) => s.kind === "desk" && !this.taken.has(s.id));
    const exec = (s: Seat) => /exec|mahogany|reception/.test(s.furnitureType);
    const lead = !!o.data.lead;
    // Role rooms in order (assigned room → the role's other rooms → fallbacks), then the old defaults.
    const wanted = o.data.rooms?.length ? o.data.rooms : o.data.roomId ? [o.data.roomId] : [];
    let pick: Seat | undefined;
    for (const roomId of wanted) {
      const inRoom = seats.filter((s) => s.roomId === roomId).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
      if (!inRoom.length) continue;
      // Leads take the private desk; team members leave it free.
      inRoom.sort((a, b) => (lead ? Number(exec(b)) - Number(exec(a)) : Number(exec(a)) - Number(exec(b))));
      pick = lead ? inRoom[0] : (inRoom[hashId(o.data.id) % Math.min(inRoom.length, 3)] ?? inRoom[0]);
      break;
    }
    if (!pick) {
      const preferRoom = o.data.isDefault ? [...this.office.rooms.values()].find((r) => r.room.kind === "exec")?.room.id : undefined;
      const inRoom = preferRoom ? seats.filter((s) => s.roomId === preferRoom) : [];
      const bullpen = seats.filter((s) => this.office.rooms.get(s.roomId)?.room.kind === "bullpen" || this.office.rooms.get(s.roomId)?.room.kind === "trading");
      const pool = inRoom.length ? inRoom : bullpen.length ? bullpen : seats;
      if (!pool.length) return null;
      // Stable choice per agent so desks don't shuffle on reload; skip exec desks for non-default agents.
      const filtered = o.data.isDefault || inRoom.length ? pool : pool.filter((s) => !exec(s));
      const list = filtered.length ? filtered : pool;
      list.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
      pick = list[hashId(o.data.id) % Math.min(list.length, 6)] ?? list[0]!;
    }
    this.taken.set(pick.id, o.data.id);
    o.home = pick;
    return pick;
  }

  /** Journey walk (null = done: back to the desk / normal behaviour). */
  setErrand(id: string, e: Errand | null): void {
    const o = this.occupants.get(id);
    if (!o) return;
    if (o.errand && e && o.errand.stage === e.stage && Math.hypot(o.errand.x - e.x, o.errand.z - e.z) < 0.6) {
      if (e.pose && o.errandArrived && o.avatar.pose !== e.pose) o.avatar.pose = e.pose;
      o.errand = { ...e, x: o.errand.x, z: o.errand.z };
      return;
    }
    if (!o.errand && !e) return;
    o.errand = e;
    o.errandArrived = false;
    if (!e) {
      this.goHome(o);
      return;
    }
    const free = this.office.nav.walkable(e.x, e.z) ? [e.x, e.z] : this.office.nav.nearestFree(e.x, e.z, 4);
    const t: Target = { x: free?.[0] ?? e.x, z: free?.[1] ?? e.z, rot: e.rot, label: e.label };
    this.walkTo(o, t);
    o.activity = e.label;
    // Unreachable / already there → arrive now.
    if (Math.hypot(o.avatar.root.position.x - t.x, o.avatar.root.position.z - t.z) < 0.15) {
      o.path = [];
      this.arrive(o, performance.now());
    }
  }

  /** Avatar foot position (for beams / errand targets). */
  positionOf(id: string): THREE.Vector3 | null {
    return this.occupants.get(id)?.avatar.root.position ?? null;
  }

  private release(o: Occupant): void {
    if (o.held) {
      this.taken.delete(o.held.id);
      o.held = null;
    }
  }

  /** Initial / re-home placement — teleport straight into position. */
  private place(o: Occupant, teleport: boolean): void {
    const home = this.claimHome(o);
    const busy = o.data.status !== "idle";
    let t: Target | null = null;
    if (busy || anchored(o) || this.rng() < 0.35) t = home ? this.seatTarget(home, "") : null;
    else t = this.pickLeisure(o);
    if (!t && home) t = this.seatTarget(home, "");
    // More people than desks and sofas: give them a spot to stand instead of a pile at the origin.
    if (!t) t = this.pickLeisure(o) ?? this.standSpot(o);
    if (!t) return;
    if (teleport) {
      o.avatar.root.position.set(t.x, 0, t.z);
      o.avatar.root.rotation.y = t.rot;
      o.heading = t.rot;
      o.target = t;
      o.path = [];
      this.arrive(o, performance.now());
    } else this.walkTo(o, t);
  }

  private seatTarget(seat: Seat, label: string): Target {
    return { x: seat.x, z: seat.z, rot: seat.rot, seat, label, roomName: this.office.rooms.get(seat.roomId)?.room.name };
  }

  /** A free place to stand in one of the agent's rooms (spread out, stable per agent). */
  private standSpot(o: Occupant): Target | null {
    const want = o.data.rooms?.length ? o.data.rooms : o.data.roomId ? [o.data.roomId] : [];
    const all = [...this.office.rooms.values()].filter((r) => !r.openAir);
    const rooms = [...all.filter((r) => want.includes(r.room.id)), ...all.filter((r) => !want.includes(r.room.id)).sort((a, b) => b.room.w * b.room.d - a.room.w * a.room.d)];
    const others = [...this.occupants.values()].filter((x) => x !== o && x.target).map((x) => x.target!);
    let k = hashId(o.data.id);
    for (const info of rooms)
      for (let i = 0; i < 40; i++) {
        k = (k * 48271) % 2147483647;
        const x = info.room.x + 0.9 + ((k % 997) / 997) * Math.max(0, info.room.w - 1.8);
        const z = info.room.z + 0.9 + ((Math.floor(k / 997) % 997) / 997) * Math.max(0, info.room.d - 1.8);
        if (!this.office.nav.walkable(x, z) || others.some((t) => Math.hypot(t.x - x, t.z - z) < 1)) continue;
        return { x, z, rot: Math.atan2(info.center.x - x, info.center.z - z), label: "Waiting for a desk", roomName: info.room.name };
      }
    return null;
  }

  /** Whoever works at this piece of furniture (desk, or the chair pulled up to it). */
  agentAtFurniture(furnitureId: string): string | null {
    for (const o of this.occupants.values()) if (o.home?.furnitureId === furnitureId || o.held?.furnitureId === furnitureId) return o.data.id;
    const chair = this.office.furniture.find((f) => f.id === furnitureId && /chair/.test(f.type));
    if (!chair) return null;
    const c = chair.box.getCenter(new THREE.Vector3());
    for (const o of this.occupants.values()) if (o.home && Math.hypot(o.home.x - c.x, o.home.z - c.z) < 0.6) return o.data.id;
    return null;
  }

  private pickLeisure(o: Occupant): Target | null {
    const opts: Target[] = [];
    for (const info of this.office.rooms.values()) {
      const k = info.room.kind;
      const social = ["lounge", "kitchen", "lobby", "library", "garden", "terrace", "pool", "gym"].includes(k);
      if (!social) continue;
      for (const s of info.seats) if (s.kind === "leisure" && !this.taken.has(s.id)) opts.push({ x: s.x, z: s.z, rot: s.rot, seat: s, label: LEISURE_LABEL[s.furnitureType] ?? "Taking a break", roomName: info.room.name });
      for (const sp of info.spots) if (this.office.nav.walkable(sp.x, sp.z)) opts.push({ x: sp.x, z: sp.z, rot: sp.rot, label: sp.label, roomName: info.room.name });
    }
    if (!opts.length) return null;
    return opts[Math.floor(this.rng() * opts.length)]!;
  }

  private goHome(o: Occupant): void {
    const home = this.claimHome(o);
    if (home) this.walkTo(o, this.seatTarget(home, ""));
  }

  private walkTo(o: Occupant, t: Target): void {
    this.release(o);
    if (t.seat && t.seat !== o.home) {
      this.taken.set(t.seat.id, o.data.id);
      o.held = t.seat;
    }
    const p = o.avatar.root.position;
    const path = this.office.nav.findPath(p.x, p.z, t.x, t.z);
    o.target = t;
    o.path = path ? [...path.slice(1), [t.x, t.z]] : [[t.x, t.z]];
    o.avatar.pose = "walk";
    o.activity = t.roomName ? `Heading to the ${t.roomName}` : undefined;
  }

  private arrive(o: Occupant, now: number): void {
    const t = o.target;
    if (!t) return;
    o.avatar.root.position.set(t.x, 0, t.z);
    o.heading = t.rot;
    if (o.errand && !t.seat) {
      o.avatar.seatY = 0;
      o.avatar.pose = o.errand.pose ?? "stand";
      o.activity = o.errand.label;
      o.dwellUntil = Infinity;
      if (!o.errandArrived) {
        o.errandArrived = true;
        this.onArrive?.(o.data.id, o.errand.stage);
      }
      return;
    }
    const st = o.data.status;
    if (t.seat) {
      o.avatar.seatY = t.seat.y - (this.floorAt?.(t.x, t.z) ?? 0);
      o.avatar.pose = t.seat === o.home ? deskPose(st, o.data.phase?.phase) : "sit";
    } else {
      o.avatar.seatY = 0;
      o.avatar.pose = "stand";
    }
    o.activity = t.seat === o.home ? (st === "idle" ? "At my desk" : undefined) : t.label;
    o.dwellUntil = now + (st === "idle" ? 9000 + this.rng() * 16000 : Infinity);
  }

  update(dt: number, t: number, now: number, camera: THREE.Camera): void {
    for (const o of this.occupants.values()) {
      const a = o.avatar;
      const root = a.root;
      if (o.path.length) {
        const [nx, nz] = o.path[0]!;
        const dx = nx - root.position.x;
        const dz = nz - root.position.z;
        const d = Math.hypot(dx, dz);
        // Runs on a journey (arriving, to the Auditor room, reporting back) move at a brisk pace.
        const pace = o.errand || o.data.worker || o.data.lingering ? 2.6 : WALK_SPEED;
        const step = pace * dt;
        if (d <= step) {
          root.position.x = nx;
          root.position.z = nz;
          o.path.shift();
          if (!o.path.length) this.arrive(o, now);
        } else {
          root.position.x += (dx / d) * step;
          root.position.z += (dz / d) * step;
          o.heading = Math.atan2(dx, dz);
        }
        o.speed = o.errand || o.data.worker || o.data.lingering ? 2.6 : WALK_SPEED;
      } else {
        o.speed = 0;
        // Busy agents parked at a leisure spot head back; idle ones roam after dwelling.
        const st = o.data.status;
        if (o.errand) {
          // Held at the errand spot (Auditor room / spawner / exit) until the view releases it.
        } else if (o.home && (st !== "idle" || anchored(o) || o.data.lingering) && o.target?.seat !== o.home) this.goHome(o);
        else if (st === "idle" && !anchored(o) && !o.data.lingering && !this.calm && now > o.dwellUntil) {
          const back = this.rng() < 0.25 && o.home && o.target?.seat !== o.home;
          const next = back ? this.seatTarget(o.home!, "") : this.pickLeisure(o);
          if (next) this.walkTo(o, next);
          else o.dwellUntil = now + 10000;
        } else if (o.target?.seat === o.home && st !== "idle") {
          const want: AvatarPose = deskPose(st, o.data.phase?.phase);
          if (a.pose !== want) a.pose = want;
        }
      }
      if (this.floorAt) root.position.y += (this.floorAt(root.position.x, root.position.z) - root.position.y) * (1 - Math.exp(-dt * 12));
      // Smooth turn
      let dh = o.heading - root.rotation.y;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      root.rotation.y += dh * (1 - Math.exp(-dt * 10));
      a.update(dt, t + (hashId(o.data.id) % 100), o.speed);
      a.faceCamera(camera);
    }
  }

  /** Text for the speech bubble. */
  bubble(o: Occupant): string | undefined {
    return bubbleText(o.data, o.activity);
  }

  /** World position of the name-tag anchor. */
  anchor(o: Occupant, out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(o.avatar.root.position);
    out.y += o.avatar.tagHeight;
    return out;
  }

  pick(raycaster: THREE.Raycaster): string | null {
    let best: string | null = null;
    let bestD = Infinity;
    const sph = new THREE.Sphere();
    const hit = new THREE.Vector3();
    for (const o of this.occupants.values()) {
      sph.center.copy(o.avatar.root.position);
      sph.center.y += o.avatar.tagHeight * 0.5;
      sph.radius = 0.55;
      if (raycaster.ray.intersectSphere(sph, hit)) {
        const d = hit.distanceTo(raycaster.ray.origin);
        if (d < bestD) {
          bestD = d;
          best = o.data.id;
        }
      }
    }
    return best;
  }

  dispose(): void {
    for (const o of this.occupants.values()) o.avatar.dispose();
    this.occupants.clear();
    this.group.removeFromParent();
  }
}

/** Agents with a role room stay in it (pinned agents never wander off to the lounge). */
function anchored(o: Occupant): boolean {
  return !!o.data.rooms?.length && !!o.home;
}

/** Identity of an occupant's wanted rooms (re-home when the role room changes). */
function homeKeyOf(d: OfficeAgentData): string {
  return `${d.rooms?.join(",") ?? ""}|${d.roomId ?? ""}`;
}
