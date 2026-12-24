import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { classicAgencyLayout } from "./default-layout";
import { registerBuiltinFurniture } from "./furniture/index";
import { buildFurniture, furnitureTypes, getFurnitureBuilder, hasFurniture, registerFurniture } from "./furniture/registry";
import { NavGrid, planWalls, roomAt, wallPieces } from "./plan";
import { buildOffice } from "./scene-builder";
import type { OfficeLayout } from "./types";

describe("furniture registry", () => {
  it("ships at least 30 built-in types incl. the required set", () => {
    const types = registerBuiltinFurniture();
    expect(types.length).toBeGreaterThanOrEqual(30);
    for (const t of ["desk", "chair", "monitor", "pool-table", "foosball", "sofa", "beanbag", "plant", "kitchen-island", "bar-stool", "conference-table", "wall-screen", "bookshelf", "trophy", "globe", "ticker-wall", "chandelier", "palm", "lounge-chair", "pool-water", "rug", "lamp", "whiteboard", "server-rack"])
      expect(hasFurniture(t), t).toBe(true);
  });
  it("every builder returns a non-empty object sitting on the floor", () => {
    registerBuiltinFurniture();
    for (const type of furnitureTypes()) {
      const o = buildFurniture({ item: { id: `t-${type}`, type, x: 0, z: 0, rot: 0 }, lighting: "night" });
      const box = new THREE.Box3().setFromObject(o);
      expect(box.isEmpty(), type).toBe(false);
      expect(box.min.y, type).toBeGreaterThan(-0.15);
      expect(o.userData.furnitureId).toBe(`t-${type}`);
    }
  });
  it("registerFurniture adds/overrides types (branch B hook) and aliases resolve", () => {
    registerFurniture("test-crate", () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)));
    expect(hasFurniture("test-crate")).toBe(true);
    expect(getFurnitureBuilder("screen")).toBe(getFurnitureBuilder("wall-screen"));
    const unknown = buildFurniture({ item: { id: "u", type: "no-such-thing", x: 0, z: 0, rot: 0 }, lighting: "day" });
    expect(unknown.userData.placeholder).toBe(true);
  });
});

describe("floor plan", () => {
  const layout = classicAgencyLayout();
  it("emits shared walls once with a door each, and one street entrance", () => {
    const walls = planWalls(layout);
    const shared = walls.filter((w) => w.otherRoomId);
    const keys = shared.map((w) => [w.roomId, w.otherRoomId].sort().join("|") + `@${w.axis}${w.at}:${w.from}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(shared.every((w) => w.doors.length === 1)).toBe(true);
    expect(walls.filter((w) => w.doors.some((d) => d.entrance))).toHaveLength(1);
    // garden is open-air: no walls
    expect(walls.some((w) => w.roomId === "garden" || w.otherRoomId === "garden")).toBe(false);
    for (const w of walls) {
      const pieces = wallPieces(w);
      expect(pieces[0]!.from).toBeCloseTo(w.from);
      expect(pieces[pieces.length - 1]!.to).toBeCloseTo(w.to);
    }
  });
  it("roomAt resolves points", () => {
    expect(roomAt(layout, 10, 5)?.id).toBe("bullpen");
    expect(roomAt(layout, 22, 20)?.id).toBe("lobby");
    expect(roomAt(layout, -5, -5)).toBeNull();
  });
});

describe("scene builder", () => {
  const layout = classicAgencyLayout();
  const built = buildOffice(layout);
  it("builds every room with seats, lights and hit boxes", () => {
    expect(built.rooms.size).toBe(layout.rooms.length);
    expect(built.seats.filter((s) => s.kind === "desk").length).toBeGreaterThanOrEqual(24);
    expect(built.seats.some((s) => s.roomId === "lounge" && s.kind === "leisure")).toBe(true);
    expect(built.furniture.length).toBe(layout.rooms.reduce((n, r) => n + r.furniture.length, 0));
    expect(built.lights.some((l) => l.ambient)).toBe(true);
    expect(built.cutaway.length).toBeGreaterThan(0);
    expect(built.rooms.get("lounge")!.spots.some((s) => s.label === "Playing pool")).toBe(true);
  });
  it("batches static meshes (draw calls well under placed pieces)", () => {
    expect(built.stats.furniture).toBeGreaterThan(100);
    expect(built.stats.meshes).toBeLessThan(900);
  });
  it("nav grid connects a bullpen desk to the lounge, kitchen and street", () => {
    const desk = built.seats.find((s) => s.roomId === "bullpen" && s.kind === "desk")!;
    for (const [x, z] of [[13, 20], [27, 13], [22, 30]] as const) {
      const p = built.nav.findPath(desk.x, desk.z, x, z);
      expect(p, `${x},${z}`).not.toBeNull();
      expect(p!.length).toBeGreaterThan(1);
    }
    // walls block: straight line through the exec/bullpen wall away from the door is not free
    expect(built.nav.isWall(7, 1)).toBe(true);
  });
  it("rebuilds an arbitrary custom layout without throwing", () => {
    const custom: OfficeLayout = {
      ...layout,
      id: "c",
      rooms: [
        { id: "a", name: "A", kind: "trading", x: 0, z: 0, w: 10, d: 8, floor: "#334455", wall: "#ffffff", furniture: [{ id: "t", type: "ticker-wall", x: 5, z: 0.2, rot: 0 }], assignedAgentIds: [] },
        { id: "b", name: "B", kind: "pool", x: 0, z: 8, w: 10, d: 6, floor: "stone", wall: "none", furniture: [{ id: "p", type: "pool-water", x: 5, z: 3, rot: 0 }], assignedAgentIds: [] },
      ],
    };
    const b = buildOffice(custom);
    expect(b.rooms.size).toBe(2);
    expect(b.nav).toBeInstanceOf(NavGrid);
    b.dispose();
  });
});
