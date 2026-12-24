/**
 * dsl.ts — tiny helpers so preset layouts stay readable as data.
 */
import type { AgentSkin, LightingMode, OfficeFurniture, OfficeLayout, OfficePresetId, OfficeRoom, RoomKind } from "../types";

/** Optional extras B writes into the shared JSON (unknown fields are ignored by other branches). */
export type OfficeFurnitureExt = OfficeFurniture & { label?: string };
export type OfficeRoomExt = OfficeRoom & {
  /** Open-air pavilion / deck: engines should skip solid walls (glassWalls is set as a fallback). */
  openAir?: boolean;
  /** Seats used by applyPreset when distributing agents. */
  seats?: number;
};

export const PI = Math.PI;
export const HALF = Math.PI / 2;

/** [type, x, z, rot?, extra?] — room-local metres from the room's min corner. */
export type F = [string, number, number, number?, Partial<OfficeFurnitureExt>?];

export interface RoomSpec {
  id: string;
  name: string;
  kind: RoomKind;
  rect: [number, number, number, number];
  floor: string;
  wall: string;
  glass?: boolean;
  openAir?: boolean;
  seats?: number;
  /** Office role (role-rooms.ts): ceo, creative, audit, research, sales, finance, product… */
  role?: string;
  items: F[];
}

export function buildRoom(spec: RoomSpec): OfficeRoomExt {
  const counts = new Map<string, number>();
  const furniture: OfficeFurniture[] = spec.items.map(([type, x, z, rot = 0, extra = {}]) => {
    const n = (counts.get(type) ?? 0) + 1;
    counts.set(type, n);
    const f: OfficeFurnitureExt = { id: `${spec.id}-${type}-${n}`, type, x: round(x), z: round(z), rot: round(rot, 4), ...extra };
    return f;
  });
  const [x, z, w, d] = spec.rect;
  const room: OfficeRoomExt = {
    id: spec.id,
    name: spec.name,
    kind: spec.kind,
    x,
    z,
    w,
    d,
    floor: spec.floor,
    wall: spec.wall,
    furniture,
    assignedAgentIds: [],
  };
  if (spec.glass || spec.openAir) room.glassWalls = true;
  if (spec.openAir) room.openAir = true;
  if (spec.seats) room.seats = spec.seats;
  if (spec.role) room.role = spec.role;
  return room;
}

export function round(v: number, p = 3): number {
  const m = 10 ** p;
  return Math.round(v * m) / m;
}

/** A desk facing -z (monitors at the back), with its chair in front (+z). */
export function deskWithChair(desk: string, chair: string, x: number, z: number, gap = 0.78, extra: Partial<OfficeFurnitureExt> = {}): F[] {
  return [
    [desk, x, z, 0, extra],
    [chair, x, z + gap, PI],
  ];
}

/** Grid of positions. */
export function grid(xs: number[], zs: number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const z of zs) for (const x of xs) out.push([x, z]);
  return out;
}

/** Chairs around a rectangular table at (cx, cz) whose long axis is x. */
export function chairsAround(chair: string, cx: number, cz: number, xs: number[], dz: number, ends?: number): F[] {
  const out: F[] = [];
  for (const dx of xs) {
    out.push([chair, cx + dx, cz - dz, 0]);
    out.push([chair, cx + dx, cz + dz, PI]);
  }
  if (ends) {
    out.push([chair, cx - ends, cz, HALF]);
    out.push([chair, cx + ends, cz, -HALF]);
  }
  return out;
}

export interface AgentStyle {
  outfits: AgentSkin["outfit"][];
  bodyColors: string[];
  hair: string[];
  accessories: NonNullable<AgentSkin["accessory"]>[];
}

export interface PresetDefinition {
  id: Exclude<OfficePresetId, "custom">;
  name: string;
  tagline: string;
  lighting: LightingMode;
  exterior: OfficeLayout["exterior"];
  accent: string;
  rooms: OfficeRoomExt[];
  /** Room ids in seating priority order (first = the lead agent's office). */
  seatingOrder: string[];
  agentStyle: AgentStyle;
}
