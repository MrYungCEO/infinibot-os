import { describe, expect, it } from "vitest";
import { classicAgencyLayout } from "../../default-layout";
import { applyPreset, PRESET_IDS } from "../../presets/index";
import type { OfficeLayout, OfficeRoom } from "../../types";
import { isFreestandingRoom, isOpenAirRoom, planDoorLookup, screenPlacements, setScreenSource, sourceForRoom, wallSpots, withWallScreens, SCREEN_TYPES } from "../placement";
import type { WallScreenFurniture } from "../types";

const room = (p: Partial<OfficeRoom>): OfficeRoom => ({ id: "r", name: "Room", kind: "custom", x: 0, z: 0, w: 8, d: 6, floor: "oak", wall: "#fff", furniture: [], assignedAgentIds: [], ...p });

describe("room kind / role → screen source", () => {
  it("maps roles, names and kinds", () => {
    expect(sourceForRoom({ ...room({ kind: "conference" }), role: "audit" })).toBe("audit-verdicts");
    expect(sourceForRoom(room({ kind: "exec", name: "CEO Office" }))).toBe("ceo-kpis");
    expect(sourceForRoom(room({ kind: "exec", name: "Corner office" }), 0)).toBe("ceo-kpis");
    expect(sourceForRoom(room({ kind: "exec", name: "Office B" }), 1)).toBe("finance");
    expect(sourceForRoom(room({ kind: "bullpen", name: "Bullpen" }))).toBe("eng-runs");
    expect(sourceForRoom(room({ kind: "lobby", name: "Lobby" }))).toBe("lobby-health");
    expect(sourceForRoom(room({ kind: "library", name: "Library" }))).toBe("research-reports");
    expect(sourceForRoom(room({ kind: "trading", name: "Floor" }))).toBe("trading-summary");
    expect(sourceForRoom(room({ kind: "studio", name: "Media room" }))).toBe("creative-pipeline");
    expect(sourceForRoom(room({ kind: "conference", name: "Sales & Clients" }))).toBe("sales-pipeline");
    expect(sourceForRoom(room({ kind: "kitchen", name: "Kitchen" }))).toBeNull();
  });
  it("open-air rooms get no screen", () => {
    expect(isOpenAirRoom(room({ kind: "pool" }))).toBe(true);
    const l: OfficeLayout = { ...classicAgencyLayout(), rooms: [room({ id: "deck", kind: "terrace", name: "Library deck" })] };
    expect(screenPlacements(withWallScreens(l))).toHaveLength(0);
  });
});

describe("wall spots", () => {
  it("avoids cluttered walls and doors", () => {
    const r = room({ w: 10, d: 8, furniture: [{ id: "b", type: "bookshelf", x: 5, z: 0.3, rot: 0 }] });
    expect(wallSpots(r)[0]!.wall).not.toBe("north");
    const doors = [{ axis: "x" as const, at: 8, from: 4, to: 6 }]; // south wall door at the middle
    const spots = wallSpots(r, doors);
    expect(spots.find((s) => s.wall === "south" && s.x === 5)!.score).toBeGreaterThanOrEqual(100);
    // …but sliding along that wall clears the door.
    expect(spots.find((s) => s.wall === "south" && s.x !== 5)!.score).toBeLessThan(100);
  });
  it("rejects walls shorter than the panel", () => {
    const r = room({ w: 2, d: 8 });
    const s = wallSpots(r);
    expect(s.find((x) => x.wall === "north")!.score).toBeGreaterThanOrEqual(100);
    expect(["west", "east"]).toContain(s[0]!.wall);
  });
});

describe("withWallScreens on all 5 presets", () => {
  for (const id of PRESET_IDS) {
    it(`${id}: every mapped walled room gets a screen inside the room, off doors, idempotent`, () => {
      const base = applyPreset(id, { agents: [{ id: "main" }, { id: "coder" }] });
      const doors = planDoorLookup(base);
      const out = withWallScreens(base);
      const places = screenPlacements(out);
      expect(places.length).toBeGreaterThanOrEqual(3);
      const rows: string[] = [];
      let execIdx = 0;
      for (const r of out.rooms) {
        const screens = r.furniture.filter((f) => SCREEN_TYPES.has(f.type)) as WallScreenFurniture[];
        const want = sourceForRoom(r, r.kind === "exec" ? execIdx++ : 0);
        if (want && !isOpenAirRoom(r)) {
          // Narrow alcoves may have no wall long enough — must be the only exception.
          if (!screens.length) expect(Math.max(r.w, r.d)).toBeLessThan(3.1);
        }
        for (const s of screens) {
          expect(s.screen).toBeTruthy();
          expect(s.x).toBeGreaterThanOrEqual(0);
          expect(s.x).toBeLessThanOrEqual(r.w);
          expect(s.z).toBeGreaterThanOrEqual(0);
          expect(s.z).toBeLessThanOrEqual(r.d);
          // Not inside a door gap.
          const onNS = Math.abs(s.z - 0.12) < 0.01 || Math.abs(s.z - (r.d - 0.12)) < 0.01;
          const at = onNS ? (s.z < 1 ? r.z : r.z + r.d) : s.x < 1 ? r.x : r.x + r.w;
          const c = onNS ? r.x + s.x : r.z + s.z;
          if (s.id.startsWith("ws-") && !s.stand) {
            for (const g of doors(r)) if (g.axis === (onNS ? "x" : "z") && Math.abs(g.at - at) < 0.35) expect(g.to <= c - 1.3 || g.from >= c + 1.3).toBe(true);
          }
          // Never on top of wall-mounted decor (lobby sign, art, clocks).
          if (s.id.startsWith("ws-")) {
            for (const f of r.furniture) {
              if (!/^wall-(?!screen)|sign|logo|painting|clock|mirror/.test(f.type)) continue;
              const sameWall = onNS ? Math.abs(f.z - s.z) < 0.8 : Math.abs(f.x - s.x) < 0.8;
              const along = onNS ? Math.abs(f.x - s.x) : Math.abs(f.z - s.z);
              if (sameWall) expect(along, `${r.id}: ${s.id} vs ${f.id}`).toBeGreaterThan(1.6);
            }
          }
          rows.push(`${r.kind}/${r.name} → ${s.screen}`);
        }
      }
      // Open-air pavilions get freestanding LED boards.
      for (const r of out.rooms) if (isFreestandingRoom(r)) for (const f of r.furniture) if (f.id.startsWith("ws-")) expect((f as WallScreenFurniture).stand).toBe(true);
      // Idempotent.
      expect(withWallScreens(out)).toBe(out);
      // Each preset shows the lobby/command desk and engineering or CEO data somewhere.
      const sources = new Set(places.map((p) => p.source));
      expect(sources.size).toBeGreaterThanOrEqual(3);
      console.log(`[${id}] ${rows.join(" | ")}`);
    });
  }

  it("kind-based defaults don't repeat a source: classic's 2nd meeting room becomes the Auditor screen", () => {
    const out = withWallScreens(applyPreset("classic-agency"));
    const srcs = screenPlacements(out).map((p) => p.source);
    expect(srcs).toContain("audit-verdicts");
    expect(srcs).toContain("ceo-kpis");
    expect(srcs).toContain("lobby-health");
    expect(srcs).toContain("eng-runs");
    expect(srcs).toContain("eng-kanban");
    expect(srcs).toContain("creative-pipeline");
    expect(new Set(srcs).size).toBe(srcs.length);
  });

  it("Auditor role rooms keep the north wall free for the roles branch's verdict screen", () => {
    const l: OfficeLayout = { ...classicAgencyLayout(), rooms: [{ ...room({ id: "audit", name: "Auditor Room", kind: "conference", w: 10, d: 8 }), role: "audit" } as OfficeRoom] };
    const p = withWallScreens(l).rooms[0]!.furniture.find((f) => f.id === "ws-audit")!;
    expect((p as WallScreenFurniture).screen).toBe("audit-verdicts");
    expect(Math.hypot(p.x - 5, p.z - 0.12)).toBeGreaterThan(2.6);
  });

  it("binds the classic layout's existing wall screens instead of adding duplicates", () => {
    const base = classicAgencyLayout();
    const existing = base.rooms.flatMap((r) => r.furniture.filter((f) => f.type === "wall-screen").map((f) => f.id));
    expect(existing.length).toBeGreaterThan(0);
    const out = withWallScreens(base);
    for (const id of existing) expect(screenPlacements(out).some((p) => p.id === id)).toBe(true);
    for (const r of out.rooms) {
      const n = r.furniture.filter((f) => SCREEN_TYPES.has(f.type) && !f.id.endsWith("-2")).length;
      expect(n).toBeLessThanOrEqual(Math.max(1, base.rooms.find((b) => b.id === r.id)!.furniture.filter((f) => SCREEN_TYPES.has(f.type)).length));
    }
  });

  it("layout.wallScreens + setScreenSource override what a screen shows", () => {
    const out = withWallScreens(applyPreset("classic-agency"));
    const p = screenPlacements(out)[0]!;
    const next = withWallScreens(setScreenSource(out, p.roomId, p.id, "audit-verdicts"));
    expect(screenPlacements(next).find((x) => x.id === p.id)!.source).toBe("audit-verdicts");
    // Room-level override from the office tool (works for preset markers too).
    const base = applyPreset("mansion-villa");
    const r = base.rooms.find((x) => !isOpenAirRoom(x) && sourceForRoom(x))!;
    const o = withWallScreens({ ...base, wallScreens: { [r.id]: "finance" } } as OfficeLayout);
    expect(screenPlacements(o).find((x) => x.roomId === r.id)!.source).toBe("finance");
  });
});
