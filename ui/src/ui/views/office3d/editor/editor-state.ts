/**
 * editor-state.ts — the office editor's pure model: one OfficeLayout draft,
 * undo/redo history, dirty tracking and every edit operation the panel needs.
 * No DOM, no three.js — fully unit-testable.
 */
import { catalogEntry, footprintHalfExtents } from "../presets/catalog";
import { resolveRoleRooms } from "../role-rooms";
import type { OfficeFurnitureExt, OfficeRoomExt } from "../presets/dsl";
import { applyPreset, layoutBounds, roomsOverlap, type AgentRef } from "../presets/index";
import type { AgentSkin, LightingMode, OfficeFurniture, OfficeLayout, OfficePresetId, OfficeRoom, RoomKind } from "../types";
import { buildLayoutSaveParams } from "./rpc-port";

export interface HistoryEntry {
  label: string;
  layout: OfficeLayout;
  key?: string;
  at: number;
}

export type Rect = { x: number; z: number; w: number; d: number };

export const SNAP_STEPS = [0, 0.25, 0.5, 1] as const;

export function snap(v: number, step: number): number {
  if (!step) return Math.round(v * 1000) / 1000;
  return Math.round(Math.round(v / step) * step * 1000) / 1000;
}

let idCounter = 0;
export function newId(prefix: string): string {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}-${Date.now().toString(36)}${idCounter.toString(36)}`;
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

export class EditorStore {
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private current: OfficeLayout;
  private savedSnapshot: string;
  private listeners = new Set<(s: EditorStore) => void>();
  snapStep: number = 0.5;
  readonly historyLimit: number;

  constructor(layout: OfficeLayout, opts: { historyLimit?: number } = {}) {
    this.current = clone(layout);
    this.savedSnapshot = JSON.stringify(this.current);
    this.historyLimit = opts.historyLimit ?? 120;
  }

  get layout(): OfficeLayout {
    return this.current;
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  get dirty(): boolean {
    return JSON.stringify(this.current) !== this.savedSnapshot;
  }
  get undoLabel(): string | undefined {
    return this.past[this.past.length - 1]?.label;
  }
  get redoLabel(): string | undefined {
    return this.future[this.future.length - 1]?.label;
  }

  subscribe(cb: (s: EditorStore) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const l of this.listeners) l(this);
  }

  /** Replace the document (e.g. loaded from the gateway) and clear history. */
  load(layout: OfficeLayout): void {
    this.current = clone(layout);
    this.savedSnapshot = JSON.stringify(this.current);
    this.past = [];
    this.future = [];
    this.emit();
  }

  /**
   * Apply a mutation as one undoable step. A `key` coalesces rapid repeats
   * (dragging a room fires many moves but undoes as one).
   */
  commit(label: string, mutate: (draft: OfficeLayout) => void | false, opts: { key?: string } = {}): boolean {
    const draft = clone(this.current);
    if (mutate(draft) === false) return false;
    if (JSON.stringify(draft) === JSON.stringify(this.current)) return false;
    const now = Date.now();
    const top = this.past[this.past.length - 1];
    const coalesce = opts.key && top && top.key === opts.key && now - top.at < 1500 && this.future.length === 0;
    if (!coalesce) {
      this.past.push({ label, layout: this.current, key: opts.key, at: now });
      if (this.past.length > this.historyLimit) this.past.shift();
    } else top.at = now;
    this.future = [];
    draft.updatedAt = now;
    draft.updatedBy = "user";
    this.current = draft;
    this.emit();
    return true;
  }

  undo(): boolean {
    const e = this.past.pop();
    if (!e) return false;
    this.future.push({ label: e.label, layout: this.current, at: Date.now() });
    this.current = e.layout;
    this.emit();
    return true;
  }

  redo(): boolean {
    const e = this.future.pop();
    if (!e) return false;
    this.past.push({ label: e.label, layout: this.current, at: Date.now() });
    this.current = e.layout;
    this.emit();
    return true;
  }

  /** Record a successful save (the server copy becomes the clean baseline). */
  markSaved(saved: OfficeLayout): void {
    this.current = clone(saved);
    this.savedSnapshot = JSON.stringify(this.current);
    this.emit();
  }

  /** The exact RPC the panel sends. `asNew` forks the layout under a fresh id. */
  savePayload(opts: { activate?: boolean; asNew?: boolean; name?: string } = {}): ReturnType<typeof buildLayoutSaveParams> {
    const layout = clone(this.current);
    if (opts.asNew) {
      layout.id = newId(layout.preset === "custom" ? "office" : layout.preset);
      layout.name = opts.name ?? `${layout.name} copy`;
    } else if (opts.name) layout.name = opts.name;
    layout.updatedAt = Date.now();
    layout.updatedBy = "user";
    return buildLayoutSaveParams(layout, !!opts.activate);
  }

  // ── lookups ─────────────────────────────────────────────────────────────
  room(id: string): OfficeRoomExt | undefined {
    return this.current.rooms.find((r) => r.id === id);
  }

  /** Can `rect` be used by room `id` without overlapping any other room? */
  rectFree(rect: Rect, ignoreId?: string): boolean {
    if (!(rect.w > 0.5 && rect.d > 0.5)) return false;
    return !this.current.rooms.some((r) => r.id !== ignoreId && roomsOverlap(rect, r));
  }

  /** First free spot for a w x d room: right of the building, then below. */
  findFreeSpot(w: number, d: number): Rect {
    const b = layoutBounds(this.current);
    if (!this.current.rooms.length) return { x: 0, z: 0, w, d };
    for (let z = b.minZ; z <= b.maxZ + d; z += 1) {
      const r = { x: b.maxX, z, w, d };
      if (this.rectFree(r)) return r;
    }
    return { x: b.minX, z: b.maxZ, w, d };
  }

  // ── presets ─────────────────────────────────────────────────────────────
  applyPreset(id: OfficePresetId, agents: AgentRef[]): void {
    const keep = this.current.agents;
    const ids = agents.length ? agents : keep.map((a) => ({ id: a.agentId, name: a.displayName }));
    this.commit(`Apply ${id}`, (d) => {
      const next = applyPreset(id, { agents: ids, keepSkins: keep, layoutId: d.id, name: d.name, backgroundUrl: d.backgroundUrl });
      Object.assign(d, next);
      return undefined;
    });
  }

  // ── rooms ───────────────────────────────────────────────────────────────
  addRoom(kind: RoomKind = "custom", size: { w: number; d: number } = { w: 6, d: 5 }): string {
    const id = newId("room");
    const spot = this.findFreeSpot(size.w, size.d);
    this.commit("Add room", (d) => {
      d.rooms.push({ id, name: `New ${kind === "custom" ? "room" : kind}`, kind, ...spot, floor: "herringbone-oak", wall: "plaster", furniture: [], assignedAgentIds: [] });
    });
    return id;
  }

  removeRoom(id: string): void {
    this.commit("Delete room", (d) => {
      const i = d.rooms.findIndex((r) => r.id === id);
      if (i < 0) return false;
      d.rooms.splice(i, 1);
    });
  }

  duplicateRoom(id: string): string | null {
    const src = this.room(id);
    if (!src) return null;
    const nid = newId("room");
    let spot: Rect = { x: src.x + src.w, z: src.z, w: src.w, d: src.d };
    if (!this.rectFree(spot)) spot = { x: src.x, z: src.z + src.d, w: src.w, d: src.d };
    if (!this.rectFree(spot)) spot = this.findFreeSpot(src.w, src.d);
    this.commit("Duplicate room", (d) => {
      const copy = clone(src) as OfficeRoom;
      copy.id = nid;
      copy.name = `${src.name} copy`;
      Object.assign(copy, spot);
      copy.assignedAgentIds = [];
      copy.furniture = copy.furniture.map((f) => ({ ...f, id: `${nid}-${f.type}-${newId("f")}` }));
      d.rooms.push(copy);
    });
    return nid;
  }

  updateRoom(id: string, patch: Partial<Pick<OfficeRoomExt, "name" | "kind" | "floor" | "wall" | "glassWalls" | "openAir">>, key?: string): void {
    this.commit("Edit room", (d) => {
      const r = d.rooms.find((x) => x.id === id) as OfficeRoomExt | undefined;
      if (!r) return false;
      Object.assign(r, patch);
      if (patch.openAir === false) delete r.openAir;
    }, { key });
  }

  /** Move/resize; snaps to the grid and refuses overlaps. Furniture stays room-local and is clamped. */
  setRoomRect(id: string, rect: Partial<Rect>, key?: string): boolean {
    const r = this.room(id);
    if (!r) return false;
    const s = this.snapStep;
    const next: Rect = {
      x: snap(rect.x ?? r.x, s),
      z: snap(rect.z ?? r.z, s),
      w: Math.max(1, snap(rect.w ?? r.w, s || 0.001)),
      d: Math.max(1, snap(rect.d ?? r.d, s || 0.001)),
    };
    if (!this.rectFree(next, id)) return false;
    return this.commit(rect.w !== undefined || rect.d !== undefined ? "Resize room" : "Move room", (d) => {
      const room = d.rooms.find((x) => x.id === id)!;
      Object.assign(room, next);
      for (const f of room.furniture) clampFurniture(f, room);
    }, { key });
  }

  // ── furniture ───────────────────────────────────────────────────────────
  addFurniture(roomId: string, type: string, at?: { x: number; z: number }): string | null {
    const r = this.room(roomId);
    if (!r) return null;
    const id = `${roomId}-${type}-${newId("f")}`;
    this.commit(`Add ${catalogEntry(type)?.label ?? type}`, (d) => {
      const room = d.rooms.find((x) => x.id === roomId)!;
      const f: OfficeFurniture = { id, type, x: snap(at?.x ?? room.w / 2, this.snapStep), z: snap(at?.z ?? room.d / 2, this.snapStep), rot: 0 };
      clampFurniture(f, room);
      room.furniture.push(f);
    });
    return id;
  }

  updateFurniture(roomId: string, fid: string, patch: Partial<OfficeFurnitureExt>, key?: string): void {
    this.commit("Edit furniture", (d) => {
      const room = d.rooms.find((x) => x.id === roomId);
      const f = room?.furniture.find((x) => x.id === fid);
      if (!room || !f) return false;
      if (patch.x !== undefined) patch.x = snap(patch.x, this.snapStep);
      if (patch.z !== undefined) patch.z = snap(patch.z, this.snapStep);
      Object.assign(f, patch);
      if (patch.color === "") delete f.color;
      clampFurniture(f, room);
    }, { key });
  }

  /** Put a piece somewhere else, in this room or another — one undo step either way. */
  moveFurniture(roomId: string, fid: string, toRoomId: string, x: number, z: number, key?: string): boolean {
    return this.commit("Move furniture", (d) => {
      const from = d.rooms.find((r) => r.id === roomId);
      const to = d.rooms.find((r) => r.id === toRoomId);
      const i = from?.furniture.findIndex((f) => f.id === fid) ?? -1;
      if (!from || !to || i < 0) return false;
      const f = from.furniture[i]!;
      f.x = x;
      f.z = z;
      clampFurniture(f, to);
      if (from !== to) {
        from.furniture.splice(i, 1);
        to.furniture.push(f);
      }
    }, { key });
  }

  /** Same piece again, just beside the first (the nearest side that fits the room). */
  duplicateFurniture(roomId: string, fid: string): string | null {
    const room = this.room(roomId);
    const src = room?.furniture.find((f) => f.id === fid);
    if (!room || !src) return null;
    const { hx, hz } = footprintHalfExtents(src.type, src.rot, src.scale ?? 1);
    const spots = [
      [src.x + hx * 2 + 0.1, src.z],
      [src.x - hx * 2 - 0.1, src.z],
      [src.x, src.z + hz * 2 + 0.1],
      [src.x, src.z - hz * 2 - 0.1],
    ] as const;
    const fits = spots.find(([x, z]) => x - hx >= 0 && x + hx <= room.w && z - hz >= 0 && z + hz <= room.d) ?? spots[0];
    const id = `${roomId}-${src.type}-${newId("f")}`;
    this.commit("Duplicate furniture", (d) => {
      const r = d.rooms.find((x) => x.id === roomId)!;
      const copy: OfficeFurniture = { ...clone(src), id, x: fits[0], z: fits[1] };
      clampFurniture(copy, r);
      r.furniture.push(copy);
    });
    return id;
  }

  rotateFurniture(roomId: string, fid: string, delta: number): void {
    const f = this.room(roomId)?.furniture.find((x) => x.id === fid);
    if (!f) return;
    const rot = Math.round((((f.rot + delta) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) * 10000) / 10000;
    this.updateFurniture(roomId, fid, { rot });
  }

  removeFurniture(roomId: string, fid: string): void {
    this.commit("Delete furniture", (d) => {
      const room = d.rooms.find((x) => x.id === roomId);
      const i = room?.furniture.findIndex((x) => x.id === fid) ?? -1;
      if (!room || i < 0) return false;
      room.furniture.splice(i, 1);
    });
  }

  // ── agents ──────────────────────────────────────────────────────────────
  skin(agentId: string): AgentSkin | undefined {
    return this.current.agents.find((a) => a.agentId === agentId);
  }

  updateAgent(agentId: string, patch: Partial<AgentSkin>, key?: string): void {
    this.commit("Edit agent", (d) => {
      let s = d.agents.find((a) => a.agentId === agentId);
      if (!s) {
        s = { agentId, bodyColor: "#c9a24a", outfit: "casual", accessory: "none" };
        d.agents.push(s);
      }
      Object.assign(s, patch, { agentId });
      if (patch.imageUrl === "") delete s.imageUrl;
    }, { key });
  }

  /** Seat an agent in a room (null = unassign). Creates a default skin if needed. */
  assignAgent(agentId: string, roomId: string | null): void {
    this.commit("Assign agent", (d) => {
      if (roomId && !d.rooms.some((x) => x.id === roomId)) return false;
      for (const r of d.rooms) r.assignedAgentIds = r.assignedAgentIds.filter((a) => a !== agentId);
      // Manual seat: persists as a roleAssignments override (role-rooms.ts); clearing it hands the agent back to its role room.
      const map = { ...(d.roleAssignments ?? {}) };
      if (roomId) {
        d.rooms.find((x) => x.id === roomId)!.assignedAgentIds.push(agentId);
        map[agentId] = roomId;
      } else delete map[agentId];
      d.roleAssignments = map;
      if (!d.agents.some((a) => a.agentId === agentId)) d.agents.push({ agentId, bodyColor: "#c9a24a", outfit: "casual", accessory: "none" });
    });
  }

  roomOfAgent(agentId: string): string | null {
    const manual = this.current.roleAssignments?.[agentId];
    if (manual && this.current.rooms.some((r) => r.id === manual)) return manual;
    // Where the role rules seat it (Acme CEO → CEO office, CMO → Creative…).
    return resolveRoleRooms({ layout: this.current, agents: [agentId] }).get(agentId)?.roomId ?? this.current.rooms.find((r) => r.assignedAgentIds.includes(agentId))?.id ?? null;
  }

  // ── scene ───────────────────────────────────────────────────────────────
  setLighting(mode: LightingMode): void {
    this.commit("Lighting", (d) => {
      d.lighting = mode;
    });
  }
  setExterior(ext: OfficeLayout["exterior"]): void {
    this.commit("Exterior", (d) => {
      d.exterior = ext;
    });
  }
  setBackground(url: string | undefined): void {
    this.commit("Background", (d) => {
      if (url) d.backgroundUrl = url;
      else delete d.backgroundUrl;
    });
  }
  rename(name: string): void {
    this.commit("Rename layout", (d) => {
      d.name = name.trim() || d.name;
    }, { key: "rename" });
  }
}

/** Keep a placement's footprint inside its room. */
export function clampFurniture(f: OfficeFurniture, room: Pick<OfficeRoom, "w" | "d">): void {
  const { hx, hz } = footprintHalfExtents(f.type, f.rot, f.scale ?? 1);
  const cx = (v: number, half: number, max: number) => (half * 2 >= max ? max / 2 : Math.min(max - half, Math.max(half, v)));
  f.x = Math.round(cx(f.x, hx, room.w) * 1000) / 1000;
  f.z = Math.round(cx(f.z, hz, room.d) * 1000) / 1000;
}
