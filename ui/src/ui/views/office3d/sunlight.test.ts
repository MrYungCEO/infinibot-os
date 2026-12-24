import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { throughAces } from "./backdrop";
import { MODES } from "./lighting-modes";
import { lampPlan, roomLamps, LAMPS } from "./native/gpu-bake";
import { looksCapped } from "./native/scene";
import { WALL_HEIGHT, isOpenAir } from "./plan";
import { classicAgencyLayout } from "./default-layout";
import { buildOffice } from "./scene-builder";
import { planPendants, planSkylights, roofPlan, sunDirection } from "./sunlight";

const layout = classicAgencyLayout();
const inside = (p: { x0: number; x1: number; z0: number; z1: number }, x: number, z: number) => x > p.x0 && x < p.x1 && z > p.z0 && z < p.z1;

describe("sunlight plan", () => {
  it("every indoor room gets a skylight whose light lands inside that room", () => {
    const sky = planSkylights(layout);
    const d = sunDirection("day");
    for (const r of layout.rooms.filter((q) => !isOpenAir(q) && q.w >= 2.4 && q.d >= 2.4)) {
      const mine = sky.filter((s) => s.roomId === r.id);
      expect(mine.length, r.id).toBeGreaterThan(0);
      const s = mine[0]!;
      const x = (s.x0 + s.x1) / 2 - (d.x / d.y) * WALL_HEIGHT;
      const z = (s.z0 + s.z1) / 2 - (d.z / d.y) * WALL_HEIGHT;
      expect(inside({ x0: r.x, x1: r.x + r.w, z0: r.z, z1: r.z + r.d }, x, z), r.id).toBe(true);
    }
  });
  it("the roof is closed everywhere except the skylight panes", () => {
    const sky = planSkylights(layout);
    const roof = roofPlan(layout, sky);
    for (const r of layout.rooms.filter((q) => !isOpenAir(q)))
      for (let i = 0; i < 200; i++) {
        const x = r.x + ((i * 0.618) % 1) * r.w;
        const z = r.z + ((i * 0.377) % 1) * r.d;
        if (!sky.some((s) => inside(s, x, z))) expect(roof.some((p) => inside(p, x, z)), `${r.id} ${x} ${z}`).toBe(true);
      }
    const s = sky[0]!;
    expect(roof.some((p) => inside(p, s.x0 + 0.2, s.z0 + 0.2))).toBe(false);
  });
  it("pendants keep clear of lamps that are already there and stay in their room", () => {
    const all = planPendants(layout);
    expect(all.length).toBeGreaterThan(8);
    for (const p of all) {
      const r = layout.rooms.find((q) => q.id === p.roomId)!;
      expect(inside({ x0: r.x, x1: r.x + r.w, z0: r.z, z1: r.z + r.d }, p.x, p.z)).toBe(true);
    }
    expect(planPendants(layout, [all[0]!]).length).toBe(all.length - 1);
  });
  it("the lamp texture plan covers the building and caps lamps per room", () => {
    const office = buildOffice(layout, { lighting: "night" });
    const plan = lampPlan(layout, office);
    expect(plan.rooms).toHaveLength(layout.rooms.length);
    for (const r of plan.rooms) expect(r.lamps.length).toBeLessThanOrEqual(LAMPS);
    const bull = layout.rooms.find((r) => r.kind === "bullpen")!;
    expect(roomLamps(office, bull.id, "night").length).toBeGreaterThan(3);
    office.dispose();
  });
});

describe("backdrop colour", () => {
  it("comes back out of the film curve as the chosen colour", () => {
    const renderer = (c: THREE.Color, exposure: number) => {
      // three's ACESFilmicToneMapping.
      const s = exposure / 0.6;
      const [r, g, b] = [c.r * s, c.g * s, c.b * s];
      const f = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
      const [x, y, z] = [f(0.59719 * r + 0.35458 * g + 0.04823 * b), f(0.076 * r + 0.90834 * g + 0.01566 * b), f(0.0284 * r + 0.13383 * g + 0.83777 * b)] as const;
      return new THREE.Color(1.60475 * x - 0.53108 * y - 0.07367 * z, -0.10208 * x + 1.10813 * y - 0.00605 * z, -0.00327 * x - 0.07276 * y + 1.07602 * z);
    };
    for (const m of Object.values(MODES))
      for (const hex of [m.backdrop.mid, m.backdrop.edge]) {
        const got = renderer(throughAces(hex, m.exposure), m.exposure);
        const want = new THREE.Color(hex);
        for (const k of ["r", "g", "b"] as const) expect(Math.abs(got[k] - want[k])).toBeLessThan(0.02);
      }
  });
});

describe("Low Power Mode", () => {
  it("is told apart from a slow phone", () => {
    expect(looksCapped(33.4, 36, true)).toBe(true);
    expect(looksCapped(33.4, 36, false)).toBe(false); // resolution can still drop
    expect(looksCapped(33.4, 70, true)).toBe(false); // uneven: really struggling
    expect(looksCapped(28, 34, true)).toBe(false);
  });
});
