/**
 * furniture-edit.ts — direct manipulation of one furniture piece in the 3D view.
 *
 * The editor owns selection and history; this shows a floor plate under the
 * selected piece and, while it is dragged, a translucent copy at the snapped
 * spot it will land on (gold = fits, red = outside every room). Dropping calls
 * `onDrop`, which the editor commits as ONE undo step.
 */
import * as THREE from "three";
import { footprintHalfExtents } from "../presets/catalog";
import { buildFurniture } from "../furniture/registry";
import { roomAt } from "../plan";
import type { OfficeFurniture, OfficeLayout, OfficeRoom } from "../types";
import { clampFurniture, snap } from "./editor-state";

export interface FurnitureDrop {
  id: string;
  fromRoom: string;
  toRoom: string;
  x: number;
  z: number;
}

/** Where a piece lands when its centre is dragged to world (wx, wz): snapped and kept inside that room. Null outside. */
export function landingSpot(layout: OfficeLayout, item: OfficeFurniture, wx: number, wz: number, step: number): { room: OfficeRoom; x: number; z: number } | null {
  const room = roomAt(layout, wx, wz);
  if (!room) return null;
  const f = { ...item, x: snap(wx - room.x, step), z: snap(wz - room.z, step) };
  clampFurniture(f, room);
  return { room, x: f.x, z: f.z };
}

const GOLD = 0xe0b04a;
const RED = 0xff4d4d;

export class FurnitureEdit {
  readonly group = new THREE.Group();
  private plate = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: GOLD, transparent: true, opacity: 0.2, depthWrite: false, toneMapped: false }));
  private edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)), new THREE.LineBasicMaterial({ color: GOLD, transparent: true, depthTest: false, toneMapped: false }));
  private nose = new THREE.Mesh(new THREE.CircleGeometry(0.13, 3, -Math.PI / 2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: GOLD, depthTest: false, transparent: true, toneMapped: false }));
  private ghost: THREE.Object3D | null = null;
  private ghostMat = new THREE.MeshStandardMaterial({ color: GOLD, transparent: true, opacity: 0.5, roughness: 0.6, emissive: GOLD, emissiveIntensity: 0.25, depthWrite: false });
  private layout: OfficeLayout | null = null;
  private id: string | null = null;
  private grab: { dx: number; dz: number } | null = null;
  private drop: FurnitureDrop | null = null;
  step = 0.5;

  constructor(private floorY: (roomId: string) => number) {
    this.group.name = "furniture-edit";
    this.edge.renderOrder = this.nose.renderOrder = 20;
    this.plate.renderOrder = 5;
    this.group.add(this.plate, this.edge, this.nose);
    this.group.visible = false;
  }

  get selectedId(): string | null {
    return this.id;
  }
  get dragging(): boolean {
    return !!this.grab;
  }

  private find(): { room: OfficeRoom; item: OfficeFurniture } | null {
    if (!this.id) return null;
    const room = this.layout?.rooms.find((r) => r.furniture.some((f) => f.id === this.id));
    const item = room?.furniture.find((f) => f.id === this.id);
    return room && item ? { room, item } : null;
  }

  select(layout: OfficeLayout, id: string | null): void {
    this.layout = layout;
    this.id = id;
    const s = this.find();
    this.group.visible = !!s;
    if (s && !this.grab) this.place(s.item, s.room, s.item.x, s.item.z);
  }

  /** The office was rebuilt: keep the same piece selected at its new spot. */
  refresh(layout: OfficeLayout): void {
    this.select(layout, this.id);
  }

  private place(item: OfficeFurniture, room: OfficeRoom, x: number, z: number): void {
    const { hx, hz } = footprintHalfExtents(item.type, item.rot, item.scale ?? 1);
    const y = this.floorY(room.id);
    const wx = room.x + x;
    const wz = room.z + z;
    this.plate.position.set(wx, y + 0.03, wz);
    this.edge.position.set(wx, y + 0.035, wz);
    this.plate.scale.set(hx * 2 + 0.16, 1, hz * 2 + 0.16);
    this.edge.scale.copy(this.plate.scale);
    // Little arrow on the side the piece faces.
    const reach = Math.abs(Math.sin(item.rot)) * hx + Math.abs(Math.cos(item.rot)) * hz + 0.28;
    this.nose.position.set(wx + Math.sin(item.rot) * reach, y + 0.04, wz + Math.cos(item.rot) * reach);
    this.nose.rotation.y = item.rot;
    this.ghost?.position.set(wx, y, wz);
  }

  begin(p: THREE.Vector3): boolean {
    const s = this.find();
    if (!s) return false;
    this.grab = { dx: s.room.x + s.item.x - p.x, dz: s.room.z + s.item.z - p.z };
    this.drop = null;
    return true;
  }

  move(p: THREE.Vector3): void {
    const s = this.find();
    if (!s || !this.grab || !this.layout) return;
    if (!this.ghost) {
      this.ghost = buildFurniture({ item: s.item, room: s.room, lighting: this.layout.lighting });
      this.ghost.rotation.y = s.item.rot || 0;
      this.ghost.scale.setScalar(s.item.scale || 1);
      this.ghost.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.material = this.ghostMat;
        m.castShadow = false;
      });
      this.group.add(this.ghost);
    }
    const spot = landingSpot(this.layout, s.item, p.x + this.grab.dx, p.z + this.grab.dz, this.step);
    this.tint(spot ? GOLD : RED);
    this.drop = spot && { id: s.item.id, fromRoom: s.room.id, toRoom: spot.room.id, x: spot.x, z: spot.z };
    if (spot) this.place(s.item, spot.room, spot.x, spot.z);
  }

  /** Finish the drag; the drop to commit, or null (nothing moved / not in a room). */
  end(): FurnitureDrop | null {
    const s = this.find();
    const d = this.drop;
    this.cancel();
    if (!s || !d || (d.toRoom === s.room.id && d.x === s.item.x && d.z === s.item.z)) return null;
    return d;
  }

  cancel(): void {
    this.grab = null;
    this.drop = null;
    this.ghost?.removeFromParent();
    this.ghost = null; // geometry is shared through the furniture cache
    this.tint(GOLD);
    const s = this.find();
    if (s) this.place(s.item, s.room, s.item.x, s.item.z);
  }

  private tint(c: number): void {
    for (const m of [this.plate.material, this.edge.material, this.nose.material, this.ghostMat]) (m as THREE.MeshBasicMaterial).color.setHex(c);
    this.ghostMat.emissive.setHex(c);
  }

  dispose(): void {
    this.cancel();
    for (const m of [this.plate, this.edge, this.nose]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.ghostMat.dispose();
    this.group.removeFromParent();
  }
}
