/**
 * Layout → three.js scene.
 *
 * Produces the static office (floors, walls with door gaps, glass partitions
 * with blinds, ceilings for walk mode, furniture, plinth) plus everything the
 * runtime needs: seat + wander points per room, furniture hit boxes, light
 * requests, exterior walls for the cutaway, dynamic meshes and the nav grid.
 *
 * Static furniture is merged into one mesh per (material, shadow) bucket per
 * building — draw calls stay in the low hundreds even for 300+ placed pieces,
 * which is what keeps 60 fps at 1440p (the "instanced where repeated" budget).
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { buildFurniture, type FurnitureLightRequest } from "./furniture/registry";
import { registerBuiltinFurniture } from "./furniture/index";
import type { MonitorSpec } from "./furniture/office";
import { colorMaterial, propMaterial, surfaceMaterial } from "./materials";
import { BEAM_Y, PENDANT_Y, planPendants, planSkylights, skylightBars, type Pendant, type Skylight } from "./sunlight";
import { DOOR_HEIGHT, NavGrid, WALL_HEIGHT, WALL_THICK, isOpenAir, layoutBounds, planWalls, wallPieces, type Footprint, type WallSegment } from "./plan";
import type { LightingMode, OfficeLayout, OfficeRoom } from "./types";

export interface Seat {
  id: string;
  roomId: string;
  furnitureId: string;
  furnitureType: string;
  x: number;
  y: number;
  z: number;
  rot: number;
  /** "desk" seats are work seats; others are leisure. */
  kind: "desk" | "leisure";
}

export interface RoomInfo {
  room: OfficeRoom;
  center: THREE.Vector3;
  box: THREE.Box3;
  seats: Seat[];
  /** Standing spots near furniture (pool table, island, bar). */
  spots: Array<{ x: number; z: number; rot: number; label: string }>;
  openAir: boolean;
}

export interface LightRequest extends FurnitureLightRequest {
  position: THREE.Vector3;
  roomId: string;
  exterior?: boolean;
  /** Room ceiling light (vs a furniture lamp). */
  ambient?: boolean;
}

export interface CutawayWall {
  object: THREE.Object3D;
  outward: THREE.Vector3;
  center: THREE.Vector3;
}

export interface FurnitureHit {
  id: string;
  type: string;
  roomId: string;
  box: THREE.Box3;
}

/** A desk monitor's panel in world space (desk-screens.ts draws the picture). */
export interface DeskMonitor {
  furnitureId: string;
  roomId: string;
  matrix: THREE.Matrix4;
  w: number;
  h: number;
}

export interface BuiltOffice {
  monitors: DeskMonitor[];
  root: THREE.Group;
  ceilings: THREE.Group;
  rooms: Map<string, RoomInfo>;
  seats: Seat[];
  furniture: FurnitureHit[];
  lights: LightRequest[];
  cutaway: CutawayWall[];
  /** Ceiling lamps (every indoor room). */
  pendants: Pendant[];
  skylights: Skylight[];
  dynamic: THREE.Object3D[];
  blinds: THREE.InstancedMesh[];
  nav: NavGrid;
  walls: WallSegment[];
  bounds: THREE.Box3;
  stats: { furniture: number; meshes: number; drawCalls: number };
  dispose(): void;
}

export interface BuildOptions {
  lighting?: LightingMode;
  /** Merge static meshes into material batches (default true). */
  batch?: boolean;
}

const DESK_SEAT_RE = /(^|-)desk$|workstation/;
const LEISURE_TYPES = new Set(["sofa", "beanbag", "armchair", "lounge-chair", "bar-stool", "dining-table", "bench", "sun-lounger", "guest-chair"]);
const SPOT_TYPES: Record<string, string> = {
  "pool-table": "Playing pool",
  foosball: "Playing foosball",
  "kitchen-island": "Grabbing a coffee",
  counter: "Making coffee",
  bar: "At the bar",
  "water-cooler": "At the water cooler",
  "arcade-machine": "Gaming",
  bookshelf: "Browsing books",
  whiteboard: "Sketching ideas",
  "vending-machine": "Getting a snack",
  dartboard: "Playing darts",
  fountain: "Getting some air",
  printer: "Printing",
  piano: "Playing piano",
  "server-rack": "Checking servers",
};

function metreUVs(geo: THREE.BufferGeometry, axis: "xz" | "xy" | "zy", ox = 0, oz = 0): void {
  const p = geo.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) + ox;
    const y = p.getY(i);
    const z = p.getZ(i) + oz;
    if (axis === "xz") {
      uv[i * 2] = x;
      uv[i * 2 + 1] = -z;
    } else if (axis === "xy") {
      uv[i * 2] = x;
      uv[i * 2 + 1] = y;
    } else {
      uv[i * 2] = z;
      uv[i * 2 + 1] = y;
    }
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** Box whose UVs are in world metres on every face (wall plaster / panels tile correctly). */
function wallBoxGeometry(len: number, h: number, thick: number, axis: "x" | "z", worldStart: number): THREE.BufferGeometry {
  const geo = axis === "x" ? new THREE.BoxGeometry(len, h, thick) : new THREE.BoxGeometry(thick, h, len);
  const p = geo.attributes.position as THREE.BufferAttribute;
  const n = geo.attributes.normal as THREE.BufferAttribute;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const along = (axis === "x" ? p.getX(i) : p.getZ(i)) + worldStart + len / 2;
    const y = p.getY(i) + h / 2;
    const ny = Math.abs(n.getY(i));
    uv[i * 2] = ny > 0.5 ? along : along;
    uv[i * 2 + 1] = ny > 0.5 ? (axis === "x" ? p.getZ(i) : p.getX(i)) : y;
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return geo;
}

function addMesh(parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, cast = true, receive = true): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = cast;
  m.receiveShadow = receive;
  parent.add(m);
  return m;
}

function wallMaterial(key: string): THREE.Material {
  if (!key || key === "none") return surfaceMaterial("plaster");
  return surfaceMaterial(key, "plaster");
}

const trimMat = () => propMaterial("dark-wood");
const frameMat = () => propMaterial("wood", "#5e331b"); // timber window frames, like the wall caps

/** Rounded-off timber cap: from above every wall ends in a warm wooden edge. */
function wallCap(seg: THREE.Group, w: WallSegment, len: number, mid: number, place: (along: number, y: number, across?: number) => [number, number, number]): void {
  const strip = (h: number, t: number) => (w.axis === "x" ? new THREE.BoxGeometry(len, h, t) : new THREE.BoxGeometry(t, h, len));
  addMesh(seg, strip(0.05, WALL_THICK + 0.05), propMaterial("wood", "#7d4324"), ...place(mid, WALL_HEIGHT + 0.025), false, false);
}

/** Art prints: paper, big shape, small shape (muted house colours). */
const PRINTS = [["#e9dcc3", "#b5532f", "#2f4a3a"], ["#23392f", "#d9a441", "#e9dcc3"], ["#e4d2b0", "#2b4560", "#c4622f"], ["#7a2a1f", "#e9c78a", "#23392f"]] as const;

/** Plaster walls get what a real room has: timber panelling with a rail, and framed prints where nothing stands in front. */
function dressWall(seg: THREE.Group, w: WallSegment, layout: OfficeLayout, len: number, mid: number, place: (along: number, y: number, across?: number) => [number, number, number]): void {
  const box = (l: number, h: number, t: number) => (w.axis === "x" ? new THREE.BoxGeometry(l, h, t) : new THREE.BoxGeometry(t, h, l));
  const wood = propMaterial("wood", "#6b3a20");
  for (const s of [-1, 1]) {
    const [px, , pz] = place(mid, 0, s * 0.4);
    const room = layout.rooms.find((r) => px > r.x && px < r.x + r.w && pz > r.z && pz < r.z + r.d);
    if (!room || isOpenAir(room) || !/^(warm-|dark-)?plaster$/.test(room.wall || "plaster")) continue;
    const at = (t: number) => s * (WALL_THICK / 2 + t);
    addMesh(seg, box(len, 0.86, 0.014), wood, ...place(mid, 0.43, at(0.012)), false, true);
    addMesh(seg, box(len, 0.045, 0.035), trimMat(), ...place(mid, 0.88, at(0.016)), false, true);
    const n = Math.floor(len / 2.6);
    for (let i = 0; i < n; i++) {
      const a = mid + ((i + 0.5) / n - 0.5) * len;
      const [x, , z] = place(a, 0, s * 0.5);
      if (room.furniture.some((f) => Math.hypot(room.x + f.x - x, room.z + f.z - z) < 1.7)) continue;
      const [paper, big, small] = PRINTS[Math.abs(Math.round(a * 3 + w.at * 5)) % PRINTS.length]!;
      const disc = (r: number) => new THREE.CircleGeometry(r, 20).rotateY(w.axis === "x" ? (s > 0 ? 0 : Math.PI) : (s * Math.PI) / 2);
      addMesh(seg, box(0.74, 0.96, 0.03), trimMat(), ...place(a, 1.62, at(0.02)), false, true);
      addMesh(seg, box(0.64, 0.86, 0.01), colorMaterial(new THREE.Color(paper).getHex(), 0.9), ...place(a, 1.62, at(0.034)), false, true);
      addMesh(seg, disc(0.2), colorMaterial(new THREE.Color(big).getHex(), 0.9), ...place(a + 0.05, 1.7, at(0.042)), false, true);
      addMesh(seg, box(0.42, 0.13, 0.004), colorMaterial(new THREE.Color(small).getHex(), 0.9), ...place(a - 0.03, 1.42, at(0.043)), false, true);
    }
  }
}

/** Build one wall segment (solid pieces, headers over doors, frames, glass + blinds). */
function buildWall(w: WallSegment, layout: OfficeLayout, out: { group: THREE.Group; blinds: THREE.Matrix4[]; cutaway: CutawayWall[] }): void {
  const room = layout.rooms.find((r) => r.id === w.roomId)!;
  const other = w.otherRoomId ? layout.rooms.find((r) => r.id === w.otherRoomId) : undefined;
  const mat = wallMaterial(room.wall);
  const seg = new THREE.Group();
  seg.name = `wall:${w.roomId}:${w.axis}:${w.at.toFixed(2)}`;
  const place = (along: number, y: number, across = 0): [number, number, number] => (w.axis === "x" ? [along, y, w.at + across] : [w.at + across, y, along]);
  for (const p of wallPieces(w)) {
    const len = p.to - p.from;
    const mid = (p.from + p.to) / 2;
    if (p.door) {
      // Header above the opening + slim frame posts.
      const hh = WALL_HEIGHT - DOOR_HEIGHT;
      if (w.glass) {
        addMesh(seg, w.axis === "x" ? new THREE.BoxGeometry(len, 0.06, 0.08) : new THREE.BoxGeometry(0.08, 0.06, len), frameMat(), ...place(mid, DOOR_HEIGHT));
        addMesh(seg, w.axis === "x" ? new THREE.BoxGeometry(len, hh - 0.06, 0.02) : new THREE.BoxGeometry(0.02, hh - 0.06, len), propMaterial("glass"), ...place(mid, DOOR_HEIGHT + hh / 2), false, false);
      } else {
        const g = wallBoxGeometry(len, hh, WALL_THICK, w.axis, p.from);
        addMesh(seg, g, mat, ...place(mid, DOOR_HEIGHT + hh / 2));
        wallCap(seg, w, len, mid, place);
      }
      for (const edge of [p.from, p.to]) {
        addMesh(seg, w.axis === "x" ? new THREE.BoxGeometry(0.06, DOOR_HEIGHT, WALL_THICK + 0.04) : new THREE.BoxGeometry(WALL_THICK + 0.04, DOOR_HEIGHT, 0.06), trimMat(), ...place(edge, DOOR_HEIGHT / 2));
      }
      continue;
    }
    if (w.glass) {
      // Glass partition: base rail, top rail, mullions every ~1.2 m, glass pane, blinds on the upper half.
      addMesh(seg, w.axis === "x" ? new THREE.BoxGeometry(len, 0.1, 0.1) : new THREE.BoxGeometry(0.1, 0.1, len), frameMat(), ...place(mid, 0.05));
      addMesh(seg, w.axis === "x" ? new THREE.BoxGeometry(len, 0.08, 0.1) : new THREE.BoxGeometry(0.1, 0.08, len), frameMat(), ...place(mid, WALL_HEIGHT - 0.04));
      const n = Math.max(1, Math.round(len / 1.25));
      for (let i = 0; i <= n; i++) {
        const a = p.from + (len * i) / n;
        addMesh(seg, w.axis === "x" ? new THREE.BoxGeometry(0.05, WALL_HEIGHT, 0.08) : new THREE.BoxGeometry(0.08, WALL_HEIGHT, 0.05), frameMat(), ...place(a, WALL_HEIGHT / 2));
      }
      const pane = addMesh(seg, w.axis === "x" ? new THREE.BoxGeometry(len, WALL_HEIGHT - 0.18, 0.012) : new THREE.BoxGeometry(0.012, WALL_HEIGHT - 0.18, len), propMaterial("glass"), ...place(mid, WALL_HEIGHT / 2), false, false);
      pane.renderOrder = 2;
      pane.userData.glass = true;
      // Venetian blinds (interior partitions + exec offices), half-lowered.
      if (!w.outward || room.kind === "exec" || room.kind === "conference") {
        const slats = 16;
        for (let s = 0; s < slats; s++) {
          const y = WALL_HEIGHT - 0.2 - s * 0.055;
          const m = new THREE.Matrix4();
          const [x, yy, z] = place(mid, y, 0.05);
          m.compose(new THREE.Vector3(x, yy, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(w.axis === "x" ? 0.5 : 0, w.axis === "x" ? 0 : Math.PI / 2, 0)), new THREE.Vector3(len - 0.04, 1, 1));
          out.blinds.push(m);
        }
      }
    } else {
      const g = wallBoxGeometry(len, WALL_HEIGHT, WALL_THICK, w.axis, p.from);
      addMesh(seg, g, mat, ...place(mid, WALL_HEIGHT / 2));
      // Baseboards both sides + dark top cap (reads as a clean cut in overview).
      for (const s of [-1, 1]) addMesh(seg, w.axis === "x" ? new THREE.BoxGeometry(len, 0.12, 0.02) : new THREE.BoxGeometry(0.02, 0.12, len), trimMat(), ...place(mid, 0.06, s * (WALL_THICK / 2 + 0.01)), false, true);
      dressWall(seg, w, layout, len, mid, place);
      wallCap(seg, w, len, mid, place);
    }
  }
  // Street side: timber cladding instead of bare plaster.
  if (w.outward && !w.glass) {
    const side = (w.axis === "x" ? w.outward.z : w.outward.x) > 0 ? 1 : -1;
    for (const p of wallPieces(w)) {
      const len = p.to - p.from;
      const y0 = p.door ? DOOR_HEIGHT : 0;
      const h = WALL_HEIGHT - y0;
      addMesh(seg, w.axis === "x" ? new THREE.BoxGeometry(len, h, 0.02) : new THREE.BoxGeometry(0.02, h, len), propMaterial("wood", "#5e331b"), ...place((p.from + p.to) / 2, y0 + h / 2, side * (WALL_THICK / 2 + 0.024)), false, true);
    }
  }
  // The other room's wall colour on its face: a thin skin, so shared walls read per room.
  if (other && !w.glass && other.wall && other.wall !== room.wall && other.wall !== "none") {
    const omat = wallMaterial(other.wall);
    const side = (w.axis === "x" ? other.z > w.at - 0.01 : other.x > w.at - 0.01) ? 1 : -1;
    for (const p of wallPieces(w)) {
      const len = p.to - p.from;
      const y0 = p.door ? DOOR_HEIGHT : 0;
      const geo = wallBoxGeometry(len, WALL_HEIGHT - y0 - 0.01, 0.01, w.axis, p.from);
      addMesh(seg, geo, omat, ...place((p.from + p.to) / 2, (WALL_HEIGHT + y0) / 2, side * (WALL_THICK / 2 + 0.006)), false, true);
    }
  }
  out.group.add(seg);
  if (w.outward && !w.glass) {
    const c = new THREE.Vector3(...place((w.from + w.to) / 2, WALL_HEIGHT / 2));
    out.cutaway.push({ object: seg, outward: new THREE.Vector3(w.outward.x, 0, w.outward.z), center: c });
  }
}

const skylightMat = (mode: LightingMode) => (mode === "night" ? colorMaterial(0x05070c, 0.4, 0, 0x5f78b8, 0.35) : colorMaterial(0x2a2118, 0.4, 0, mode === "day" ? 0xfff0d4 : 0xffc78a, 1.6));

/** Amber glass pendants: brass cap and cord. */
function buildLamps(pendants: readonly Pendant[], batch: boolean): THREE.Group {
  const g = new THREE.Group();
  g.name = "lamps";
  const profile = [[0, 0.2], [0.035, 0.2], [0.05, 0.185], [0.13, 0.13], [0.165, 0.05], [0.15, -0.02], [0.1, -0.045], [0, -0.05]].map(([x, y]) => new THREE.Vector2(x, y));
  // The browser gets smooth shades; the phone keeps the light outline.
  const glass = new THREE.LatheGeometry(batch ? new THREE.SplineCurve(profile.reverse()).getPoints(22).map((p) => p.setX(Math.max(0, p.x))) : profile.reverse(), batch ? 32 : 20);
  const cap = new THREE.CylinderGeometry(0.03, 0.055, 0.07, 12);
  const cord = new THREE.CylinderGeometry(0.006, 0.006, BEAM_Y - PENDANT_Y - 0.24, 5);
  const warm = colorMaterial(0x7a3410, 0.35, 0, 0xff8a34, 1.35);
  const cool = colorMaterial(0xcfe4ff, 0.35, 0, 0xbcd8ff, 1.6);
  for (const p of pendants) {
    addMesh(g, glass, p.cool ? cool : warm, p.x, p.y, p.z, false, false);
    addMesh(g, cap, propMaterial("brass"), p.x, p.y + 0.23, p.z, false, false);
    addMesh(g, cord, colorMaterial(0x17120e, 0.7), p.x, (BEAM_Y + p.y + 0.24) / 2, p.z, false, false);
  }
  if (batch) batchStatic(g);
  return g;
}

/** Timber ceiling beams (walking only: from above they would cross out the desks and name tags). */
function buildBeams(ceilings: THREE.Group, layout: OfficeLayout, pendants: readonly Pendant[], sky: readonly Skylight[]): void {
  for (const r of layout.rooms) {
    if (isOpenAir(r)) continue;
    const rows = new Set(pendants.filter((p) => p.roomId === r.id).map((p) => p.z));
    const n = Math.max(1, Math.round(r.d / 1.7));
    for (let i = 0; i < n; i++) {
      const z = r.z + ((i + 0.5) * r.d) / n;
      if ([...rows].every((q) => Math.abs(q - z) > 0.7) && !sky.some((s) => s.roomId === r.id && z > s.z0 - 0.1 && z < s.z1 + 0.1)) rows.add(z);
    }
    for (const z of rows) addMesh(ceilings, new THREE.BoxGeometry(r.w - WALL_THICK, 0.16, 0.13), propMaterial("dark-wood"), r.x + r.w / 2, WALL_HEIGHT - 0.08, z, false, false);
  }
}

/** Merge static meshes under `group` into per-material batches. Dynamic ones are kept. */
export function batchStatic(group: THREE.Group): number {
  group.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const buckets = new Map<string, { mat: THREE.Material; cast: boolean; geos: THREE.BufferGeometry[] }>();
  const remove: THREE.Mesh[] = [];
  const keepDynamic = (o: THREE.Object3D): boolean => {
    for (let p: THREE.Object3D | null = o; p && p !== group; p = p.parent) if (p.userData.dynamic) return true;
    return false;
  };
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || (m as unknown as THREE.InstancedMesh).isInstancedMesh || keepDynamic(m) || Array.isArray(m.material)) return;
    if ((m.material as THREE.Material).transparent) return; // keep sorting for glass
    const geo = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    for (const k of Object.keys(geo.attributes)) if (!["position", "normal", "uv"].includes(k)) geo.deleteAttribute(k);
    if (!geo.attributes.normal) geo.computeVertexNormals();
    if (!geo.attributes.uv) geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(geo.attributes.position!.count * 2), 2));
    geo.clearGroups();
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    const mat = m.material as THREE.Material;
    const key = `${mat.uuid}|${m.castShadow ? 1 : 0}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { mat, cast: m.castShadow, geos: [] }));
    b.geos.push(geo);
    remove.push(m);
  });
  for (const m of remove) {
    m.removeFromParent();
    if (m.userData.ownGeometry) m.geometry.dispose();
  }
  let n = 0;
  for (const b of buckets.values()) {
    const merged = mergeGeometries(b.geos, false);
    for (const g of b.geos) g.dispose();
    if (!merged) continue;
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, b.mat);
    mesh.castShadow = b.cast;
    mesh.receiveShadow = true;
    mesh.userData.batched = true;
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    n++;
  }
  // Prune empty groups left behind.
  const empties: THREE.Object3D[] = [];
  group.traverse((o) => {
    if (o !== group && !(o as THREE.Mesh).isMesh && o.children.length === 0 && !o.userData.keep) empties.push(o);
  });
  for (const e of empties) e.removeFromParent();
  return n;
}

export function buildOffice(layout: OfficeLayout, opts: BuildOptions = {}): BuiltOffice {
  registerBuiltinFurniture();
  const lighting = opts.lighting ?? layout.lighting ?? "night";
  const root = new THREE.Group();
  root.name = `office:${layout.id}`;
  const ceilings = new THREE.Group();
  ceilings.name = "ceilings";
  ceilings.visible = false;
  root.add(ceilings);
  const allFurniture = new THREE.Group();
  allFurniture.name = "furniture";
  const rooms = new Map<string, RoomInfo>();
  const seats: Seat[] = [];
  const monitors: DeskMonitor[] = [];
  const furniture: FurnitureHit[] = [];
  const lights: LightRequest[] = [];
  const dynamic: THREE.Object3D[] = [];
  const footprints: Footprint[] = [];
  let furnitureCount = 0;

  const skylights = planSkylights(layout);
  const b = layoutBounds(layout);
  const bounds = new THREE.Box3(new THREE.Vector3(b.minX, 0, b.minZ), new THREE.Vector3(b.maxX, WALL_HEIGHT, b.maxZ));

  // Plinth under the walled building.
  const walled = layout.rooms.filter((r) => !isOpenAir(r));
  if (walled.length) {
    const wb = layoutBounds({ rooms: walled });
    const pw = wb.maxX - wb.minX + 0.8;
    const pd = wb.maxZ - wb.minZ + 0.8;
    const plinth = addMesh(root, new THREE.BoxGeometry(pw, 0.32, pd), surfaceMaterial("concrete"), (wb.minX + wb.maxX) / 2, -0.17, (wb.minZ + wb.maxZ) / 2, false, true);
    metreUVs(plinth.geometry, "xz");
    plinth.name = "plinth";
  }

  for (const room of layout.rooms) {
    const rg = new THREE.Group();
    rg.name = `room:${room.id}`;
    rg.userData.roomId = room.id;
    const open = isOpenAir(room);
    // Floor (UVs in world metres).
    const floorGeo = new THREE.BoxGeometry(room.w, 0.06, room.d);
    floorGeo.translate(room.x + room.w / 2, -0.03, room.z + room.d / 2);
    metreUVs(floorGeo, "xz");
    const floor = addMesh(rg, floorGeo, surfaceMaterial(room.floor, open ? "grass" : "herringbone-oak"), 0, open ? -0.3 : 0, 0, false, true);
    floor.name = `floor:${room.id}`;
    floor.userData.floor = room.id;
    if (!open) {
      // Ceiling (walk mode only) with recessed light panels.
      const ceil = addMesh(ceilings, new THREE.BoxGeometry(room.w, 0.05, room.d), surfaceMaterial("plaster"), room.x + room.w / 2, WALL_HEIGHT + 0.025, room.z + room.d / 2, false, false);
      ceil.name = `ceiling:${room.id}`;
      for (const sl of skylights) {
        if (sl.roomId !== room.id) continue;
        const w = sl.x1 - sl.x0;
        const d = sl.z1 - sl.z0;
        const y = WALL_HEIGHT - 0.012;
        addMesh(ceilings, new THREE.BoxGeometry(w, 0.02, d), skylightMat(lighting), (sl.x0 + sl.x1) / 2, y, (sl.z0 + sl.z1) / 2, false, false);
        for (const p of [...skylightBars(sl), { ...sl, x1: sl.x0 + 0.08 }, { ...sl, x0: sl.x1 - 0.08 }, { ...sl, z1: sl.z0 + 0.08 }, { ...sl, z0: sl.z1 - 0.08 }])
          addMesh(ceilings, new THREE.BoxGeometry(p.x1 - p.x0, 0.05, p.z1 - p.z0), propMaterial("dark-wood"), (p.x0 + p.x1) / 2, y - 0.02, (p.z0 + p.z1) / 2, false, false);
      }
    }
    const info: RoomInfo = {
      room,
      center: new THREE.Vector3(room.x + room.w / 2, 0, room.z + room.d / 2),
      box: new THREE.Box3(new THREE.Vector3(room.x, open ? -0.3 : 0, room.z), new THREE.Vector3(room.x + room.w, WALL_HEIGHT, room.z + room.d)),
      seats: [],
      spots: [],
      openAir: open,
    };
    rooms.set(room.id, info);

    // Room ceiling lights (ambient room light; budgeted later by the lighting rig).
    if (!open) {
      const area = room.w * room.d;
      const count = area > 150 ? 3 : area > 70 ? 2 : 1;
      const along = room.w >= room.d;
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        lights.push({
          position: new THREE.Vector3(room.x + (along ? room.w * t : room.w / 2), WALL_HEIGHT - 0.35, room.z + (along ? room.d / 2 : room.d * t)),
          color: room.kind === "server" ? 0x9fd0ff : room.kind === "kitchen" ? 0xfff0dc : 0xffd8a8,
          intensity: Math.min(1.35, 0.45 + area / count / 110) * (room.floor === "marble" || room.floor === "tile" || room.floor === "checker-tile" ? 0.7 : 1),
          distance: Math.max(room.w / count, room.d) * 1.1 + 3,
          y: WALL_HEIGHT - 0.35,
          roomId: room.id,
          ambient: true,
        });
      }
    }

    // Furniture.
    const fg = new THREE.Group();
    fg.name = `furniture:${room.id}`;
    for (const item of room.furniture ?? []) {
      const obj = buildFurniture({ item, room, lighting });
      obj.position.set(room.x + item.x, open ? -0.3 : 0, room.z + item.z);
      obj.rotation.y = item.rot || 0;
      const s = item.scale && item.scale > 0 ? item.scale : 1;
      obj.scale.setScalar(s);
      fg.add(obj);
      obj.updateMatrixWorld(true);
      furnitureCount++;
      const box = new THREE.Box3().setFromObject(obj);
      if (!box.isEmpty()) {
        furniture.push({ id: item.id, type: item.type, roomId: room.id, box });
        if (obj.userData.blocks !== false && box.max.y > 0.25) {
          // Wall-mounted pieces (screens, clocks) high off the floor don't block walking.
          if (box.min.y < 1.2) footprints.push({ minX: box.min.x, minZ: box.min.z, maxX: box.max.x, maxZ: box.max.z });
        }
      }
      const toWorld = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyMatrix4(obj.matrixWorld);
      let seatsHere = (obj.userData.seats as Array<{ x: number; z: number; rot: number; y?: number }> | undefined) ?? [];
      // Themed desk builders (presets) don't declare seats: a desk faces -z with its chair at +z
      // (dsl deskWithChair), so the worker sits there facing the desk. Without this the bullpen
      // and the role rooms had no work seats and everyone piled into the conference room.
      if (!seatsHere.length && DESK_SEAT_RE.test(item.type)) seatsHere = [{ x: 0, z: 0.75, rot: Math.PI }];
      seatsHere.forEach((st, i) => {
        const p = toWorld(st.x, st.y ?? 0, st.z);
        const isDesk = !LEISURE_TYPES.has(item.type) && item.type !== "chair";
        const seat: Seat = { id: `${item.id}#${i}`, roomId: room.id, furnitureId: item.id, furnitureType: item.type, x: p.x, y: (st.y ?? 0) + (open ? -0.3 : 0), z: p.z, rot: (item.rot || 0) + st.rot, kind: isDesk ? "desk" : "leisure" };
        seats.push(seat);
        info.seats.push(seat);
      });
      for (const mo of (obj.userData.monitors as MonitorSpec[] | undefined) ?? []) {
        const local = new THREE.Matrix4().compose(new THREE.Vector3(mo.x, mo.y, mo.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), mo.rot), new THREE.Vector3(mo.w, mo.h, 1));
        monitors.push({ furnitureId: item.id, roomId: room.id, matrix: local.premultiply(obj.matrixWorld), w: mo.w, h: mo.h });
      }
      const spotLabel = SPOT_TYPES[item.type];
      if (spotLabel && !box.isEmpty()) {
        // Stand just off the long side facing the piece.
        const c = box.getCenter(new THREE.Vector3());
        const front = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), item.rot || 0);
        const size = box.getSize(new THREE.Vector3());
        const off = Math.max(size.x, size.z) * 0.5 * (Math.abs(front.x) > 0.5 ? size.x / Math.max(size.x, size.z) : size.z / Math.max(size.x, size.z)) + 0.55;
        for (const dir of [1, -1]) {
          const sx = c.x + front.x * off * dir;
          const sz = c.z + front.z * off * dir;
          info.spots.push({ x: sx, z: sz, rot: Math.atan2(c.x - sx, c.z - sz), label: spotLabel });
        }
      }
      const lr = obj.userData.light as (FurnitureLightRequest & { z?: number; exterior?: boolean }) | undefined;
      if (lr) lights.push({ ...lr, position: toWorld(0, lr.y, lr.z ?? 0), roomId: room.id, exterior: lr.exterior || open });
      obj.traverse((o) => {
        if (o.userData.dynamic || o.userData.water || o.userData.spin) dynamic.push(o);
      });
    }
    allFurniture.add(fg);
    root.add(rg);
  }
  // One batch per material for the whole building: every render pass (depth, shadow, colour) walks a
  // fraction of the objects, which matters more than culling single rooms.
  if (opts.batch !== false) batchStatic(allFurniture);
  root.add(allFurniture);

  // Pendant lamps on timber beams, clear of the lamps some furniture brings along.
  const pendants = planPendants(layout, lights.filter((l) => !l.ambient && !l.exterior && l.y > 1.2 && l.y < 2.6).map((l) => l.position));
  root.add(buildLamps(pendants, opts.batch !== false));
  buildBeams(ceilings, layout, pendants, skylights);

  // Brass border let into every indoor floor, a hand's width off the walls.
  const inlay = new THREE.Group();
  inlay.name = "floor-inlay";
  for (const r of layout.rooms) {
    if (isOpenAir(r) || r.w < 3 || r.d < 3) continue;
    const m = 0.32;
    const brass = propMaterial("brass");
    for (const z of [r.z + m, r.z + r.d - m]) addMesh(inlay, new THREE.BoxGeometry(r.w - m * 2, 0.006, 0.025), brass, r.x + r.w / 2, 0.002, z, false, true);
    for (const x of [r.x + m, r.x + r.w - m]) addMesh(inlay, new THREE.BoxGeometry(0.025, 0.006, r.d - m * 2), brass, x, 0.002, r.z + r.d / 2, false, true);
  }
  if (opts.batch !== false) batchStatic(inlay);
  root.add(inlay);

  // Walls, doors, glass, blinds.
  const walls = planWalls(layout);
  const wallGroup = new THREE.Group();
  wallGroup.name = "walls";
  const blindMats: THREE.Matrix4[] = [];
  const cutaway: CutawayWall[] = [];
  for (const w of walls) buildWall(w, layout, { group: wallGroup, blinds: blindMats, cutaway });
  root.add(wallGroup);
  // Batch interior (non-cutaway) wall meshes; cutaway segments stay individual so they can drop.
  const cutSet = new Set(cutaway.map((c) => c.object));
  const interior = new THREE.Group();
  interior.name = "walls:interior";
  for (const seg of [...wallGroup.children]) if (!cutSet.has(seg)) interior.add(seg);
  wallGroup.add(interior);
  if (opts.batch !== false) {
    batchStatic(interior);
    for (const c of cutaway) batchStatic(c.object as THREE.Group);
  }
  const blinds: THREE.InstancedMesh[] = [];
  if (blindMats.length) {
    const slat = new THREE.BoxGeometry(1, 0.008, 0.05);
    const im = new THREE.InstancedMesh(slat, colorMaterial(0xa8764a, 0.6, 0), blindMats.length);
    blindMats.forEach((m, i) => im.setMatrixAt(i, m));
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = true;
    im.receiveShadow = true;
    im.name = "blinds";
    root.add(im);
    blinds.push(im);
  }

  const nav = NavGrid.fromLayout(layout, walls, footprints);
  let meshes = 0;
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) meshes++;
  });

  return {
    root,
    ceilings,
    rooms,
    seats,
    monitors,
    furniture,
    lights,
    pendants,
    skylights,
    cutaway,
    dynamic,
    blinds,
    nav,
    walls,
    bounds,
    stats: { furniture: furnitureCount, meshes, drawCalls: meshes },
    dispose() {
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.geometry && !m.geometry.userData.shared) m.geometry.dispose();
      });
      root.removeFromParent();
    },
  };
}
