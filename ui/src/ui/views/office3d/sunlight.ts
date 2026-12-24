/**
 * Where the sun comes from, where it gets in, and where the ceiling lamps hang.
 * Pure plan maths shared by the web lighting rig and the phone baker, so both
 * offices are lit by the same windows, skylights and pendants.
 */
import * as THREE from "three";
import { MODES } from "./lighting-modes";
import { WALL_HEIGHT, isOpenAir } from "./plan";
import type { LightingMode, OfficeLayout, OfficeRoom } from "./types";

/** Unit vector towards the sun (or moon). */
export function sunDirection(mode: LightingMode, out = new THREE.Vector3()): THREE.Vector3 {
  const { elev, azim } = MODES[mode].sun;
  return out.set(Math.cos(azim) * Math.cos(elev), Math.sin(elev), Math.sin(azim) * Math.cos(elev));
}

/** Rectangle on the floor plan. */
export interface PlanRect { x0: number; z0: number; x1: number; z1: number }
export interface Skylight extends PlanRect { roomId: string }

const BAR = 0.07;
const EDGE = 0.4;

/**
 * One roof window per room (two in long rooms), placed up-sun so its light
 * lands around the middle of the floor. Roofs are only drawn while walking;
 * the light they let in is there in every view.
 */
export function planSkylights(layout: Pick<OfficeLayout, "rooms">): Skylight[] {
  const d = sunDirection("day");
  const kx = (d.x / d.y) * WALL_HEIGHT;
  const kz = (d.z / d.y) * WALL_HEIGHT;
  const out: Skylight[] = [];
  for (const r of layout.rooms) {
    if (isOpenAir(r) || r.w < 2.4 || r.d < 2.4) continue;
    const n = r.w > 11 ? 2 : 1;
    const cell = r.w / n;
    const w = Math.min(4.4, Math.max(1.5, cell * 0.5));
    const h = Math.min(2.6, Math.max(1.1, r.d * 0.36));
    const fit = (c: number, half: number, a: number, b: number) => Math.min(b - EDGE - half, Math.max(a + EDGE + half, c));
    for (let i = 0; i < n; i++) {
      const cx = fit(r.x + cell * (i + 0.5) + kx, w / 2, r.x, r.x + r.w);
      const cz = fit(r.z + r.d / 2 + kz, h / 2, r.z, r.z + r.d);
      out.push({ roomId: r.id, x0: cx - w / 2, x1: cx + w / 2, z0: cz - h / 2, z1: cz + h / 2 });
    }
  }
  return out;
}

/** Glazing bars of a skylight (they draw the window pattern on the floor). */
export function skylightBars(s: PlanRect): PlanRect[] {
  const out: PlanRect[] = [];
  const nx = Math.max(2, Math.round((s.x1 - s.x0) / 0.85));
  for (let i = 1; i < nx; i++) {
    const x = s.x0 + ((s.x1 - s.x0) * i) / nx;
    out.push({ x0: x - BAR / 2, x1: x + BAR / 2, z0: s.z0, z1: s.z1 });
  }
  const zm = (s.z0 + s.z1) / 2;
  out.push({ x0: s.x0, x1: s.x1, z0: zm - BAR / 2, z1: zm + BAR / 2 });
  return out;
}

/** The roof as rectangles that stop the sun: every indoor room minus its skylights, plus the bars. */
export function roofPlan(layout: Pick<OfficeLayout, "rooms">, sky: readonly Skylight[] = planSkylights(layout)): PlanRect[] {
  const out: PlanRect[] = [];
  const O = 0.1; // covers the wall tops
  for (const r of layout.rooms) {
    if (isOpenAir(r)) continue;
    let rest: PlanRect[] = [{ x0: r.x - O, z0: r.z - O, x1: r.x + r.w + O, z1: r.z + r.d + O }];
    for (const s of sky) if (s.roomId === r.id) rest = rest.flatMap((p) => cut(p, s));
    out.push(...rest);
  }
  for (const s of sky) out.push(...skylightBars(s));
  return out;
}

function cut(p: PlanRect, h: PlanRect): PlanRect[] {
  if (h.x0 >= p.x1 || h.x1 <= p.x0 || h.z0 >= p.z1 || h.z1 <= p.z0) return [p];
  return [
    { x0: p.x0, x1: p.x1, z0: p.z0, z1: h.z0 },
    { x0: p.x0, x1: p.x1, z0: h.z1, z1: p.z1 },
    { x0: p.x0, x1: h.x0, z0: Math.max(p.z0, h.z0), z1: Math.min(p.z1, h.z1) },
    { x0: h.x1, x1: p.x1, z0: Math.max(p.z0, h.z0), z1: Math.min(p.z1, h.z1) },
  ].filter((q) => q.x1 - q.x0 > 1e-3 && q.z1 - q.z0 > 1e-3);
}

/** What the building's base is covered with, per surroundings. */
export const BASE_TOP: Record<string, string> = { grass: "grass", jungle: "grass", city: "polished-concrete", ocean: "teak", none: "stone" };

export interface Pendant { x: number; y: number; z: number; roomId: string; cool: boolean }
/** Height of the lamp glass. */
export const PENDANT_Y = 2.12;
export const BEAM_Y = WALL_HEIGHT - 0.12;

/** A grid of pendant lamps per indoor room, clear of lamps the furniture brings along. */
export function planPendants(layout: Pick<OfficeLayout, "rooms">, taken: ReadonlyArray<{ x: number; z: number }> = []): Pendant[] {
  const out: Pendant[] = [];
  for (const r of layout.rooms) {
    if (isOpenAir(r) || r.w < 2 || r.d < 2) continue;
    const { nx, nz } = lampGrid(r);
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const x = r.x + ((i + 0.5) * r.w) / nx;
        const z = r.z + ((j + 0.5) * r.d) / nz;
        if (taken.some((t) => Math.hypot(t.x - x, t.z - z) < 1.7)) continue;
        out.push({ x, y: PENDANT_Y, z, roomId: r.id, cool: r.kind === "server" });
      }
  }
  return out;
}

export function lampGrid(r: Pick<OfficeRoom, "w" | "d">): { nx: number; nz: number } {
  return { nx: Math.max(1, Math.round(r.w / 3.7)), nz: Math.max(1, Math.round(r.d / 4.4)) };
}
