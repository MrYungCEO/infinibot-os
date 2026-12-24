/**
 * role-wing.ts — standard ROLE rooms every preset gets:
 * a Creative office for the CMO's team, a glass Auditor room every run visits
 * before completion, Research, Sales & Clients, Finance and Product & Strategy
 * offices, plus a CEO suite where a preset lacks one. Each room carries an
 * explicit `role` (role-rooms.ts) so seating works by role, not by room id.
 *
 * Furniture x/z are room-local metres from the min corner (dsl.ts convention).
 */
import { HALF, PI, buildRoom, deskWithChair, type F, type OfficeRoomExt } from "./dsl";

export interface WingStyle {
  floor: string;
  wall: string;
  /** Floor of the glass Auditor room (defaults to `floor`). */
  auditFloor?: string;
  glass?: boolean;
  openAir?: boolean;
  plant?: string;
}

type Rect = [number, number, number, number];

/** Desks (facing -z, chair behind) packed into a w×d area starting at (x0, z0). */
function deskRows(w: number, d: number, max: number, x0 = 1.4, z0 = 1.9, dx = 2.3, dz = 2.6): F[] {
  const out: F[] = [];
  let n = 0;
  for (let z = z0; z + 1.2 <= d - 0.6 && n < max; z += dz) {
    for (let x = x0; x + 0.8 <= w - 0.4 && n < max; x += dx) {
      out.push(...deskWithChair("desk", "office-chair", x, z, 0.75));
      n++;
    }
  }
  return out;
}

const M = 0.85; // plant clearance from walls (banana plants are wide)
const plants = (w: number, d: number, plant = "plant"): F[] => [
  [plant, M, d - M],
  [plant, w - M, d - M],
];

export function creativeRoom(id: string, name: string, rect: Rect, st: WingStyle, desks = 6): OfficeRoomExt {
  const [, , w, d] = rect;
  return buildRoom({
    id,
    name,
    kind: "studio",
    role: "creative",
    rect,
    floor: st.floor,
    wall: st.wall,
    glass: st.glass,
    openAir: st.openAir,
    seats: desks,
    items: [["whiteboard", w / 2, 0.5, 0], ...deskRows(w, d, desks), ["floor-lamp", w - 0.5, 0.5], ...plants(w, d, st.plant)],
  });
}

/** Glass review room: three review desks facing the big verdict screen on the north wall. */
export function auditorRoom(id: string, name: string, rect: Rect, st: WingStyle): OfficeRoomExt {
  const [, , w, d] = rect;
  const zDesk = Math.min(d - 1.5, Math.max(3.6, d * 0.62));
  return buildRoom({
    id,
    name,
    kind: "conference",
    role: "audit",
    rect,
    floor: st.auditFloor ?? st.floor,
    wall: st.wall,
    glass: true,
    seats: 3,
    items: [
      ...deskWithChair("desk", "office-chair", w * 0.24, zDesk, 0.75),
      ...deskWithChair("desk", "office-chair", w * 0.5, zDesk, 0.75),
      ...deskWithChair("desk", "office-chair", w * 0.76, zDesk, 0.75),
      [st.plant ?? "plant", M, M],
      [st.plant ?? "plant", w - M, M],
    ],
  });
}

export function researchRoom(id: string, name: string, rect: Rect, st: WingStyle, desks = 3): OfficeRoomExt {
  const [, , w, d] = rect;
  return buildRoom({
    id,
    name,
    kind: "library",
    role: "research",
    rect,
    floor: st.floor,
    wall: st.wall,
    glass: st.glass,
    openAir: st.openAir,
    seats: desks,
    items: [["bookshelf", w * 0.3, 0.25, 0], ["bookshelf", w * 0.7, 0.25, 0], ...deskRows(w, d, desks, 1.4, 2.4), ["armchair", w - 0.9, d - 0.9, -PI * 0.75], [st.plant ?? "plant", M, d - M]],
  });
}

export function clientRoom(id: string, name: string, rect: Rect, st: WingStyle, desks = 4): OfficeRoomExt {
  const [, , w, d] = rect;
  return buildRoom({
    id,
    name,
    kind: "conference",
    role: "sales",
    rect,
    floor: st.floor,
    wall: st.wall,
    glass: st.glass,
    openAir: st.openAir,
    seats: desks,
    items: [["tv-screen", w / 2, 0.15, 0], ...deskRows(w, d - 1.8, desks), ["sofa", w / 2, d - 0.7, PI], [st.plant ?? "plant", M, M]],
  });
}

export function financeRoom(id: string, name: string, rect: Rect, st: WingStyle): OfficeRoomExt {
  const [, , w, d] = rect;
  return buildRoom({
    id,
    name,
    kind: "exec",
    role: "finance",
    rect,
    floor: st.floor,
    wall: st.wall,
    glass: st.glass,
    openAir: st.openAir,
    seats: 2,
    items: [["bookshelf", w / 2, 0.25, 0], ["exec-desk", w / 2, 2.0, PI], ["office-chair", w / 2, 1.1, 0], ...(d >= 6.5 ? deskWithChair("desk", "office-chair", w / 2, 4.2, 0.75) : []), [st.plant ?? "plant", w - M, d - M]],
  });
}

export function productRoom(id: string, name: string, rect: Rect, st: WingStyle, desks = 5): OfficeRoomExt {
  const [, , w, d] = rect;
  return buildRoom({
    id,
    name,
    kind: "exec",
    role: "product",
    rect,
    floor: st.floor,
    wall: st.wall,
    glass: st.glass,
    openAir: st.openAir,
    seats: desks + 1,
    items: [["whiteboard", 0.5, d / 2, HALF], ["exec-desk", w / 2, 1.8, PI], ["office-chair", w / 2, 0.95, 0], ...deskRows(w, d, desks, 1.4, 3.9), [st.plant ?? "plant", w - M, M]],
  });
}

export function ceoSuite(id: string, name: string, rect: Rect, st: WingStyle): OfficeRoomExt {
  const [, , w, d] = rect;
  return buildRoom({
    id,
    name,
    kind: "exec",
    role: "ceo",
    rect,
    floor: st.floor,
    wall: st.wall,
    glass: st.glass ?? true,
    openAir: st.openAir,
    seats: 1,
    items: [["bookshelf", w * 0.33, 0.25, 0], ["bookshelf", w * 0.67, 0.25, 0], ["exec-desk", w / 2, 2.2, PI], ["leather-exec-chair", w / 2, 1.25, 0], ["sofa", w / 2, d - 0.7, PI], ["coffee-table", w / 2, d - 1.8, 0], [st.plant ?? "plant", M, d - M]],
  });
}
