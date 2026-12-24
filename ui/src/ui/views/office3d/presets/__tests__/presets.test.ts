import { describe, expect, it } from "vitest";
import { isFurnitureRegistered, registeredFurnitureTypes } from "../../editor/scene-port";
import { CATALOG_BY_TYPE, FURNITURE_CATALOG } from "../catalog";
import { PRESET_FURNITURE_TYPES, registerPresetFurniture } from "../furniture";
import { PRESETS, PRESET_IDS, applyPreset, roomsOverlap, validateLayout } from "../index";
import { roomWithRole } from "../../role-rooms";
import { isValidSurface } from "../surfaces";

registerPresetFurniture();

const AGENTS = ["main", "coder", "researcher", "designer", "marketer", "analyst", "ops", "sales"];

describe("office presets", () => {
  it("ships the 5 owner-requested presets", () => {
    expect([...PRESET_IDS].sort()).toEqual(
      ["classic-agency", "highrise-penthouse", "mansion-villa", "thailand-villa", "wolf-wallstreet"].sort(),
    );
  });

  for (const preset of PRESETS) {
    describe(preset.id, () => {
      const layout = applyPreset(preset.id, { agents: AGENTS, now: 1_700_000_000_000 });

      it("produces a full OfficeLayout", () => {
        expect(layout.version).toBe(1);
        expect(layout.preset).toBe(preset.id);
        expect(["day", "sunset", "night"]).toContain(layout.lighting);
        expect(["grass", "city", "ocean", "jungle", "none"]).toContain(layout.exterior);
        expect(layout.rooms.length).toBeGreaterThanOrEqual(6);
        expect(layout.agents.map((a) => a.agentId)).toEqual(AGENTS);
        const furnitureCount = layout.rooms.reduce((n, r) => n + r.furniture.length, 0);
        expect(furnitureCount).toBeGreaterThan(50);
      });

      it("has no validation errors", () => {
        const errors = validateLayout(layout, { isTypeRegistered: isFurnitureRegistered }).filter((i) => i.level === "error");
        expect(errors.map((e) => e.message)).toEqual([]);
      });

      it("rooms never overlap", () => {
        for (let i = 0; i < layout.rooms.length; i++)
          for (let j = i + 1; j < layout.rooms.length; j++)
            expect(roomsOverlap(layout.rooms[i], layout.rooms[j]), `${layout.rooms[i].id}/${layout.rooms[j].id}`).toBe(false);
      });

      it("every furniture type is registered and catalogued", () => {
        for (const r of layout.rooms)
          for (const f of r.furniture) {
            expect(isFurnitureRegistered(f.type), f.type).toBe(true);
            expect(CATALOG_BY_TYPE.has(f.type), f.type).toBe(true);
          }
      });

      it("uses known floor/wall surfaces", () => {
        for (const r of layout.rooms) {
          expect(isValidSurface(r.floor), r.floor).toBe(true);
          expect(isValidSurface(r.wall), r.wall).toBe(true);
        }
      });

      it("seats every agent exactly once, main at the command desk", () => {
        const seated = layout.rooms.flatMap((r) => r.assignedAgentIds);
        expect([...seated].sort()).toEqual([...AGENTS].sort());
        const cmd = roomWithRole(layout, "command");
        expect(cmd?.assignedAgentIds).toContain("main");
      });
    });
  }

  it("presets are distinct (different signature furniture)", () => {
    const sig = PRESETS.map((p) => new Set(p.rooms.flatMap((r) => r.furniture.map((f) => f.type))));
    for (let i = 0; i < sig.length; i++)
      for (let j = i + 1; j < sig.length; j++) {
        const onlyI = [...sig[i]].filter((t) => !sig[j].has(t));
        expect(onlyI.length, `${PRESETS[i].id} vs ${PRESETS[j].id}`).toBeGreaterThan(2);
      }
  });

  it("every catalogue entry has a registered builder", () => {
    for (const c of FURNITURE_CATALOG) expect(PRESET_FURNITURE_TYPES, c.type).toContain(c.type);
    expect(registeredFurnitureTypes().length).toBeGreaterThanOrEqual(FURNITURE_CATALOG.length);
  });

  it("applyPreset keeps customised skins and is pure", () => {
    const a = applyPreset("mansion-villa", { agents: [{ id: "main", name: "Jarvis" }], now: 1 });
    const kept = { ...a.agents[0], bodyColor: "#123456", outfit: "robe" as const };
    const b = applyPreset("thailand-villa", { agents: ["main"], keepSkins: [kept], layoutId: a.id, now: 2 });
    expect(b.agents[0].bodyColor).toBe("#123456");
    expect(b.id).toBe(a.id);
    expect(b.preset).toBe("thailand-villa");
    // presets are not mutated by seating
    expect(PRESETS.every((p) => p.rooms.every((r) => r.assignedAgentIds.length === 0))).toBe(true);
  });

  it("validateLayout flags overlap, out-of-room furniture and unknown types", () => {
    const l = applyPreset("classic-agency", { now: 1 });
    l.rooms[1].x = l.rooms[0].x + 1;
    l.rooms[0].furniture[0].x = 999;
    l.rooms[0].furniture.push({ id: "zzz", type: "warp-drive", x: 1, z: 1, rot: 0 });
    const codes = validateLayout(l).map((i) => i.code);
    expect(codes).toContain("room-overlap");
    expect(codes).toContain("furniture-out-of-room");
    expect(codes).toContain("unknown-type");
  });
});
