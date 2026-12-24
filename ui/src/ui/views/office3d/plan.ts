/**
 * Office floor-plan maths — pure (no three.js, no DOM), unit-tested.
 *
 *   planWalls(layout)  → wall segments with door gaps (shared walls once,
 *                        exterior walls flagged for the cutaway camera)
 *   NavGrid            → walkability grid (walls + furniture footprints) with
 *                        A* pathing for avatars and collision for walk mode
 */
import { OPEN_AIR_KINDS } from "./default-layout";
import type { OfficeLayout, OfficeRoom } from "./types";

export const WALL_HEIGHT = 2.9;
export const WALL_THICK = 0.14;
export const DOOR_WIDTH = 1.5;
export const DOOR_HEIGHT = 2.3;
const EPS = 1e-3;

export interface WallSegment {
  /** Axis the wall runs along: "x" = horizontal (constant z), "z" = vertical (constant x). */
  axis: "x" | "z";
  /** Constant coordinate (z for axis x, x for axis z). */
  at: number;
  from: number;
  to: number;
  /** Room that owns the material (the room on the -normal side for shared walls, else the only room). */
  roomId: string;
  /** Neighbouring room on the other side, if shared. */
  otherRoomId?: string;
  /** Outward normal for exterior walls (x,z unit vector); undefined for shared walls. */
  outward?: { x: number; z: number };
  glass: boolean;
  /** Door gaps along [from,to]. */
  doors: Array<{ from: number; to: number; entrance?: boolean }>;
}

export const isOpenAir = (r: Pick<OfficeRoom, "kind" | "wall">) => OPEN_AIR_KINDS.has(r.kind) || r.wall === "none";

type Edge = { axis: "x" | "z"; at: number; from: number; to: number; side: -1 | 1 };

function edgesOf(r: OfficeRoom): Edge[] {
  // side: which side of the line the room interior lies (+1 = greater coord).
  return [
    { axis: "x", at: r.z, from: r.x, to: r.x + r.w, side: 1 }, // north (min z)
    { axis: "x", at: r.z + r.d, from: r.x, to: r.x + r.w, side: -1 }, // south
    { axis: "z", at: r.x, from: r.z, to: r.z + r.d, side: 1 }, // west
    { axis: "z", at: r.x + r.w, from: r.z, to: r.z + r.d, side: -1 }, // east
  ];
}

/** Subtract intervals from [a,b]. */
function subtract(a: number, b: number, cuts: Array<[number, number]>): Array<[number, number]> {
  let out: Array<[number, number]> = [[a, b]];
  for (const [c0, c1] of cuts) {
    const next: Array<[number, number]> = [];
    for (const [s, e] of out) {
      if (c1 <= s + EPS || c0 >= e - EPS) {
        next.push([s, e]);
        continue;
      }
      if (c0 > s + EPS) next.push([s, c0]);
      if (c1 < e - EPS) next.push([c1, e]);
    }
    out = next;
  }
  return out.filter(([s, e]) => e - s > 0.05);
}

function centeredDoor(from: number, to: number, width = DOOR_WIDTH): { from: number; to: number } | null {
  const len = to - from;
  if (len < width + 0.4) return len > 1.0 ? { from: from + 0.15, to: to - 0.15 } : null;
  const mid = (from + to) / 2;
  return { from: mid - width / 2, to: mid + width / 2 };
}

/** Build every wall segment of the plan (shared walls appear once). */
export function planWalls(layout: Pick<OfficeLayout, "rooms">): WallSegment[] {
  const rooms = layout.rooms.filter((r) => !isOpenAir(r) && r.w > 0 && r.d > 0);
  const walls: WallSegment[] = [];
  for (const r of rooms) {
    for (const e of edgesOf(r)) {
      // Neighbours: rooms with the opposite-facing edge on the same line, overlapping.
      const shared: Array<{ room: OfficeRoom; from: number; to: number }> = [];
      for (const o of rooms) {
        if (o === r) continue;
        for (const oe of edgesOf(o)) {
          if (oe.axis !== e.axis || Math.abs(oe.at - e.at) > EPS || oe.side === e.side) continue;
          const from = Math.max(e.from, oe.from);
          const to = Math.min(e.to, oe.to);
          if (to - from > EPS) shared.push({ room: o, from, to });
        }
      }
      // Shared parts: emitted once, by the room with the smaller id.
      for (const s of shared) {
        if (r.id > s.room.id) continue;
        const door = centeredDoor(s.from, s.to);
        walls.push({
          axis: e.axis,
          at: e.at,
          from: s.from,
          to: s.to,
          roomId: r.id,
          otherRoomId: s.room.id,
          glass: !!(r.glassWalls || s.room.glassWalls),
          doors: door ? [door] : [],
        });
      }
      // Exterior parts.
      for (const [from, to] of subtract(e.from, e.to, shared.map((s) => [s.from, s.to] as [number, number]))) {
        const outward = e.axis === "x" ? { x: 0, z: -e.side } : { x: -e.side, z: 0 };
        walls.push({
          axis: e.axis,
          at: e.at,
          from,
          to,
          roomId: r.id,
          outward,
          glass: ["lobby", "lounge", "conference", "terrace", "studio", "gym"].includes(r.kind),
          doors: [],
        });
      }
    }
  }
  // Street entrance: lobby's longest exterior wall facing +z (else any exterior wall).
  const lobby = rooms.find((r) => r.kind === "lobby");
  if (lobby) {
    const ext = walls.filter((w) => w.roomId === lobby.id && w.outward);
    ext.sort((a, b) => (b.outward!.z - a.outward!.z) || (b.to - b.from) - (a.to - a.from));
    const w = ext[0];
    if (w) {
      const d = centeredDoor(w.from, w.to, 2.4);
      if (d) w.doors.push({ ...d, entrance: true });
    }
  }
  // Rooms with no door at all (isolated by layout) get one on their longest exterior wall.
  for (const r of rooms) {
    const mine = walls.filter((w) => w.roomId === r.id || w.otherRoomId === r.id);
    if (mine.some((w) => w.doors.length)) continue;
    const ext = mine.filter((w) => w.outward).sort((a, b) => b.to - b.from - (a.to - a.from))[0];
    const d = ext && centeredDoor(ext.from, ext.to);
    if (d) ext.doors.push(d);
  }
  return walls;
}

/** Split a wall into solid pieces around its door gaps. */
export function wallPieces(w: WallSegment): Array<{ from: number; to: number; door: boolean }> {
  const out: Array<{ from: number; to: number; door: boolean }> = [];
  const doors = [...w.doors].sort((a, b) => a.from - b.from);
  let cur = w.from;
  for (const d of doors) {
    if (d.from > cur + EPS) out.push({ from: cur, to: d.from, door: false });
    out.push({ from: d.from, to: d.to, door: true });
    cur = d.to;
  }
  if (w.to > cur + EPS) out.push({ from: cur, to: w.to, door: false });
  return out;
}

export function roomAt(layout: Pick<OfficeLayout, "rooms">, x: number, z: number): OfficeRoom | null {
  // Walled rooms win over open-air ones when overlapping.
  let hit: OfficeRoom | null = null;
  for (const r of layout.rooms) {
    if (x >= r.x && x <= r.x + r.w && z >= r.z && z <= r.z + r.d) {
      if (!hit || (isOpenAir(hit) && !isOpenAir(r))) hit = r;
    }
  }
  return hit;
}

export function layoutBounds(layout: Pick<OfficeLayout, "rooms">): { minX: number; minZ: number; maxX: number; maxZ: number } {
  if (!layout.rooms.length) return { minX: -10, minZ: -10, maxX: 10, maxZ: 10 };
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const r of layout.rooms) {
    minX = Math.min(minX, r.x);
    minZ = Math.min(minZ, r.z);
    maxX = Math.max(maxX, r.x + r.w);
    maxZ = Math.max(maxZ, r.z + r.d);
  }
  return { minX, minZ, maxX, maxZ };
}

// ── Nav grid ───────────────────────────────────────────────────────────────

export interface Footprint {
  /** Axis-aligned world rect. */
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/** Depth (m, each side of the wall) kept free of furniture through every door. */
const DOOR_CLEAR = 0.9;

export class NavGrid {
  readonly cols: number;
  readonly rows: number;
  /** 0 = free, 1 = wall, 2 = furniture. */
  readonly cells: Uint8Array;

  constructor(
    readonly minX: number,
    readonly minZ: number,
    maxX: number,
    maxZ: number,
    readonly cell = 0.25,
  ) {
    this.cols = Math.max(1, Math.ceil((maxX - minX) / cell));
    this.rows = Math.max(1, Math.ceil((maxZ - minZ) / cell));
    this.cells = new Uint8Array(this.cols * this.rows);
  }

  static fromLayout(layout: Pick<OfficeLayout, "rooms">, walls: WallSegment[], footprints: Footprint[], margin = 3): NavGrid {
    const b = layoutBounds(layout);
    const g = new NavGrid(b.minX - margin, b.minZ - margin, b.maxX + margin, b.maxZ + margin);
    const half = WALL_THICK / 2 + 0.18; // agent radius
    for (const w of walls) {
      for (const p of wallPieces(w)) {
        if (p.door) continue;
        if (w.axis === "x") g.fill(p.from - 0.1, w.at - half, p.to + 0.1, w.at + half, 1);
        else g.fill(w.at - half, p.from - 0.1, w.at + half, p.to + 0.1, 1);
      }
    }
    for (const f of footprints) g.fill(f.minX - 0.15, f.minZ - 0.15, f.maxX + 0.15, f.maxZ + 0.15, 2, true);
    // Door openings stay walkable: a plant or desk placed in a doorway (e.g. the lobby's
    // street door) must never seal a room, so clear furniture from a corridor through each door.
    for (const w of walls)
      for (const d of w.doors) {
        const a = d.from + 0.15;
        const b = d.to - 0.15;
        if (b <= a) continue;
        if (w.axis === "x") g.clear(a, w.at - DOOR_CLEAR, b, w.at + DOOR_CLEAR, 2);
        else g.clear(w.at - DOOR_CLEAR, a, w.at + DOOR_CLEAR, b, 2);
      }
    return g;
  }

  /** Reset cells holding `only` (e.g. furniture) back to free inside the box. */
  clear(x0: number, z0: number, x1: number, z1: number, only: number): void {
    const [c0, r0] = this.toCell(Math.min(x0, x1), Math.min(z0, z1));
    const [c1, r1] = this.toCell(Math.max(x0, x1), Math.max(z0, z1));
    for (let r = Math.max(0, r0); r <= Math.min(this.rows - 1, r1); r++)
      for (let c = Math.max(0, c0); c <= Math.min(this.cols - 1, c1); c++) {
        const i = this.idx(c, r);
        if (this.cells[i] === only) this.cells[i] = 0;
      }
  }

  idx(c: number, r: number): number {
    return r * this.cols + c;
  }

  toCell(x: number, z: number): [number, number] {
    return [Math.floor((x - this.minX) / this.cell), Math.floor((z - this.minZ) / this.cell)];
  }

  toWorld(c: number, r: number): [number, number] {
    return [this.minX + (c + 0.5) * this.cell, this.minZ + (r + 0.5) * this.cell];
  }

  inBounds(c: number, r: number): boolean {
    return c >= 0 && r >= 0 && c < this.cols && r < this.rows;
  }

  fill(x0: number, z0: number, x1: number, z1: number, v: number, keepWalls = false): void {
    const [c0, r0] = this.toCell(Math.min(x0, x1), Math.min(z0, z1));
    const [c1, r1] = this.toCell(Math.max(x0, x1), Math.max(z0, z1));
    for (let r = Math.max(0, r0); r <= Math.min(this.rows - 1, r1); r++)
      for (let c = Math.max(0, c0); c <= Math.min(this.cols - 1, c1); c++) {
        const i = this.idx(c, r);
        if (keepWalls && this.cells[i] === 1) continue;
        this.cells[i] = v;
      }
  }

  walkable(x: number, z: number, allowFurniture = false): boolean {
    const [c, r] = this.toCell(x, z);
    if (!this.inBounds(c, r)) return false;
    const v = this.cells[this.idx(c, r)]!;
    return v === 0 || (allowFurniture && v === 2);
  }

  isWall(x: number, z: number): boolean {
    const [c, r] = this.toCell(x, z);
    return !this.inBounds(c, r) || this.cells[this.idx(c, r)] === 1;
  }

  /** Nearest free cell centre (BFS) — for seats inside furniture footprints. */
  nearestFree(x: number, z: number, maxRadius = 12): [number, number] | null {
    const [c0, r0] = this.toCell(x, z);
    for (let rad = 0; rad <= maxRadius; rad++) {
      let best: [number, number] | null = null;
      let bestD = Infinity;
      for (let dr = -rad; dr <= rad; dr++)
        for (let dc = -rad; dc <= rad; dc++) {
          if (Math.max(Math.abs(dr), Math.abs(dc)) !== rad) continue;
          const c = c0 + dc;
          const r = r0 + dr;
          if (!this.inBounds(c, r) || this.cells[this.idx(c, r)] !== 0) continue;
          const d = dc * dc + dr * dr;
          if (d < bestD) {
            bestD = d;
            best = [c, r];
          }
        }
      if (best) return this.toWorld(best[0], best[1]);
    }
    return null;
  }

  /** A* over free cells (8-connected, no corner cutting). Returns world waypoints (smoothed), or null. */
  findPath(sx: number, sz: number, tx: number, tz: number): Array<[number, number]> | null {
    const start = this.walkable(sx, sz) ? this.toCell(sx, sz) : (() => {
      const n = this.nearestFree(sx, sz);
      return n ? this.toCell(n[0], n[1]) : null;
    })();
    const goalW = this.walkable(tx, tz) ? [tx, tz] : this.nearestFree(tx, tz);
    if (!start || !goalW) return null;
    const goal = this.toCell(goalW[0]!, goalW[1]!);
    const N = this.cols * this.rows;
    const g = new Float32Array(N).fill(Infinity);
    const came = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const heap = new MinHeap();
    const si = this.idx(start[0], start[1]);
    const gi = this.idx(goal[0], goal[1]);
    g[si] = 0;
    const h = (c: number, r: number) => {
      const dx = Math.abs(c - goal[0]);
      const dy = Math.abs(r - goal[1]);
      return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy);
    };
    heap.push(si, h(start[0], start[1]));
    let iter = 0;
    while (heap.size && iter++ < 60000) {
      const cur = heap.pop();
      if (cur === gi) break;
      if (closed[cur]) continue;
      closed[cur] = 1;
      const c = cur % this.cols;
      const r = (cur - c) / this.cols;
      for (let dr = -1; dr <= 1; dr++)
        for (let dc = -1; dc <= 1; dc++) {
          if (!dr && !dc) continue;
          const nc = c + dc;
          const nr = r + dr;
          if (!this.inBounds(nc, nr)) continue;
          const ni = this.idx(nc, nr);
          if (this.cells[ni] !== 0 || closed[ni]) continue;
          if (dr && dc && (this.cells[this.idx(c + dc, r)] !== 0 || this.cells[this.idx(c, r + dr)] !== 0)) continue;
          const ng = g[cur]! + (dr && dc ? Math.SQRT2 : 1);
          if (ng < g[ni]!) {
            g[ni] = ng;
            came[ni] = cur;
            heap.push(ni, ng + h(nc, nr));
          }
        }
    }
    if (si !== gi && came[gi] === -1) return null;
    const cellsPath: number[] = [];
    for (let i = gi; i !== -1; i = came[i]!) {
      cellsPath.push(i);
      if (i === si) break;
    }
    cellsPath.reverse();
    const pts = cellsPath.map((i) => this.toWorld(i % this.cols, Math.floor(i / this.cols)));
    return this.smooth(pts);
  }

  /** Line-of-sight string pulling. */
  smooth(pts: Array<[number, number]>): Array<[number, number]> {
    if (pts.length <= 2) return pts;
    const out: Array<[number, number]> = [pts[0]!];
    let anchor = 0;
    for (let i = 2; i < pts.length; i++) {
      if (!this.lineFree(pts[anchor]!, pts[i]!)) {
        out.push(pts[i - 1]!);
        anchor = i - 1;
      }
    }
    out.push(pts[pts.length - 1]!);
    return out;
  }

  lineFree(a: [number, number], b: [number, number]): boolean {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.ceil(d / (this.cell * 0.5));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (!this.walkable(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return false;
    }
    return true;
  }
}

class MinHeap {
  private ids: number[] = [];
  private keys: number[] = [];
  get size(): number {
    return this.ids.length;
  }
  push(id: number, key: number): void {
    this.ids.push(id);
    this.keys.push(key);
    let i = this.ids.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p]! <= key) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): number {
    const top = this.ids[0]!;
    const lastId = this.ids.pop()!;
    const lastKey = this.keys.pop()!;
    if (this.ids.length) {
      this.ids[0] = lastId;
      this.keys[0] = lastKey;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.ids.length && this.keys[l]! < this.keys[m]!) m = l;
        if (r < this.ids.length && this.keys[r]! < this.keys[m]!) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number): void {
    [this.ids[a], this.ids[b]] = [this.ids[b]!, this.ids[a]!];
    [this.keys[a], this.keys[b]] = [this.keys[b]!, this.keys[a]!];
  }
}
