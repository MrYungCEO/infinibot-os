import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { OfficeAgentData } from "../agent-binding";
import { deskPose } from "../avatar-pose";
import { screenColor, screenGlyph } from "../desk-screens";
import { FurnitureEdit, landingSpot } from "../editor/furniture-edit";
import { EditorStore } from "../editor/editor-state";
import { arrangeLabels, type LabelBox } from "../labels";
import { applyPreset, validateLayout } from "../presets/index";
import { elapsedShort, filterTeam, groupOf, nextNeedsYou, taskLine, teamCounts } from "../roster";
import { withWallScreens } from "../wall-screens/placement";
import type { OfficePhase } from "../run-phase";

const who = (id: string, phase: OfficePhase, extra: Record<string, unknown> = {}) =>
  ({ id, name: id, status: "idle", phase: { phase, label: phase }, ...extra }) as unknown as OfficeAgentData;

describe("team list", () => {
  const team = [who("ann", "idle"), who("bob", "tool", { task: "Ship checkout", roomId: "r1" }), who("cy", "approval"), who("di", "failed"), who("ed", "done"), who("fay", "audit")];

  it("groups every phase", () => {
    expect(["idle", "thinking", "working", "tool", "audit", "approval", "blocked", "failed", "done"].map((p) => groupOf(who("x", p as OfficePhase)))).toEqual(["idle", "busy", "busy", "busy", "busy", "needs", "needs", "needs", "done"]);
    expect(teamCounts(team)).toEqual({ all: 6, needs: 2, busy: 2, done: 1, idle: 1 });
  });
  it("puts people who need you first, then filters and searches name, task and room", () => {
    expect(filterTeam(team, "all", "").map((a) => a.id)).toEqual(["cy", "di", "bob", "fay", "ed", "ann"]);
    expect(filterTeam(team, "busy", "").map((a) => a.id)).toEqual(["bob", "fay"]);
    expect(filterTeam(team, "all", "checkout SHIP").map((a) => a.id)).toEqual(["bob"]);
    expect(filterTeam(team, "all", "lounge", (r) => (r === "r1" ? "Lounge" : "")).map((a) => a.id)).toEqual(["bob"]);
    expect(filterTeam(team, "idle", "bob")).toEqual([]);
  });
  it("cycles through whoever needs you", () => {
    expect(nextNeedsYou(team, null)).toBe("cy");
    expect(nextNeedsYou(team, "cy")).toBe("di");
    expect(nextNeedsYou(team, "di")).toBe("cy");
    expect(nextNeedsYou([team[0]!], null)).toBeNull();
  });
  it("never repeats the status as the task and shows no time for idle people", () => {
    expect(taskLine(who("x", "working", { task: "working" }))).toBe("");
    expect(taskLine(who("x", "tool", { phase: { phase: "tool", label: "Tool", toolLabel: "Read: a.ts" } }))).toBe("Read: a.ts");
    expect(elapsedShort(who("x", "idle", { phase: { phase: "idle", label: "", elapsedMs: 9e6 } }))).toBe("");
  });
});

describe("status in the room", () => {
  it("poses: hand up for approval, slumped when stuck", () => {
    expect(deskPose("waiting", "approval")).toBe("raise");
    expect(deskPose("error", "failed")).toBe("slump");
    expect(deskPose("working", "tool")).toBe("type");
    expect(deskPose("idle", "idle")).toBe("sit");
  });
  it("desk screens: off without a person, one picture per state", () => {
    expect(screenGlyph(undefined)).toBe(0);
    expect(screenColor(undefined)).toBe(0);
    expect(new Set((["idle", "tool", "thinking", "approval", "failed", "done"] as const).map(screenGlyph)).size).toBe(6);
    expect(screenColor({ phase: "failed", label: "" })).toBe(0xff4d4d);
  });
});

describe("labels", () => {
  const area = { left: 0, right: 800, top: 0, bottom: 600 };
  const box = (id: string, x: number, y: number, rank: LabelBox["rank"]): LabelBox => ({ id, x, y, w: 120, h: 34, rank });
  it("gives people who need you a full label in a crowd and drops idle ones", () => {
    const crowd = [...Array.from({ length: 30 }, (_, i) => box(`i${i}`, 400 + (i % 5), 300, 0)), box("help", 402, 300, 2)];
    const { places } = arrangeLabels(crowd, area);
    expect(places.get("help")!.mode).toBe("full");
    expect(crowd.filter((b) => places.get(b.id)!.mode === "hidden").length).toBeGreaterThan(20);
  });
  it("hides people who are off screen", () => {
    expect(arrangeLabels([box("out", -50, 300, 2)], area).places.get("out")!.mode).toBe("hidden");
  });
});

describe("moving furniture", () => {
  const layout = () => applyPreset("classic-agency", { agents: ["main"], now: 1, layoutId: "L1" });
  const firstPiece = (s: EditorStore) => {
    const room = s.layout.rooms.find((r) => r.furniture.some((f) => /desk/.test(f.type)))!;
    return { room, f: room.furniture.find((x) => /desk/.test(x.type))! };
  };

  it("moves to another room and back in one undo step each, keeping every property", () => {
    const s = new EditorStore(layout());
    const { room, f } = firstPiece(s);
    const before = structuredClone(f);
    const to = s.layout.rooms.find((r) => r.id !== room.id && r.w > 3 && r.d > 3)!;
    expect(s.moveFurniture(room.id, f.id, to.id, to.w / 2, to.d / 2)).toBe(true);
    const moved = s.room(to.id)!.furniture.find((x) => x.id === f.id)!;
    expect({ ...moved, x: before.x, z: before.z }).toEqual(before);
    expect(s.room(room.id)!.furniture.some((x) => x.id === f.id)).toBe(false);
    s.undo();
    expect(s.room(room.id)!.furniture.find((x) => x.id === f.id)).toEqual(before);
    expect(s.dirty).toBe(false);
    expect(s.moveFurniture("nope", f.id, to.id, 1, 1)).toBe(false);
  });
  it("duplicates beside the original, inside the room, with a new id", () => {
    const s = new EditorStore(layout());
    const { room, f } = firstPiece(s);
    const id = s.duplicateFurniture(room.id, f.id)!;
    const copy = s.room(room.id)!.furniture.find((x) => x.id === id)!;
    expect(id).not.toBe(f.id);
    expect(copy.type).toBe(f.type);
    expect(Math.hypot(copy.x - f.x, copy.z - f.z)).toBeGreaterThan(0.3);
    expect(validateLayout(s.layout).filter((i) => i.level === "error")).toEqual([]);
    expect(s.duplicateFurniture(room.id, "nope")).toBeNull();
  });
  it("coalesces a run of nudges into one undo", () => {
    const s = new EditorStore(layout());
    const { room, f } = firstPiece(s);
    for (let i = 1; i <= 4; i++) s.moveFurniture(room.id, f.id, room.id, f.x + i * 0.5, f.z, "nudge");
    s.undo();
    expect(s.canUndo).toBe(false);
  });
  it("snaps and clamps where a dragged piece lands, and refuses spots outside the building", () => {
    const L = layout();
    const room = L.rooms[0]!;
    const item = { id: "p", type: "plant", x: 1, z: 1, rot: 0 };
    const spot = landingSpot(L, item, room.x + 1.63, room.z + 1.2, 0.5)!;
    expect([spot.room.id, spot.x, spot.z]).toEqual([room.id, 1.5, 1]);
    expect(landingSpot(L, item, 9999, 9999, 0.5)).toBeNull();
  });
  it("drag → drop reports the new spot once; a click without movement reports nothing", () => {
    const L = layout();
    const room = L.rooms.find((r) => r.furniture.some((f) => f.type === "plant"))!;
    const f = room.furniture.find((x) => x.type === "plant")!;
    const e = new FurnitureEdit(() => 0);
    e.select(L, f.id);
    const at = new THREE.Vector3(room.x + f.x, 0, room.z + f.z);
    expect(e.begin(at)).toBe(true);
    expect(e.end()).toBeNull();
    e.begin(at);
    e.move(new THREE.Vector3(room.x + room.w / 2, 0, room.z + room.d / 2));
    const d = e.end()!;
    expect(d).toMatchObject({ id: f.id, fromRoom: room.id, toRoom: room.id });
    expect(e.end()).toBeNull();
    e.begin(at);
    e.move(new THREE.Vector3(9999, 0, 9999));
    expect(e.end()).toBeNull();
    e.dispose();
  });
});

describe("saving an office with live wall screens", () => {
  it("auto-placed screens pass the save check and stay on the wall when nudged", () => {
    for (const id of ["classic-agency", "wolf-wallstreet", "mansion-villa", "highrise-penthouse", "thailand-villa"] as const) {
      const L = withWallScreens(applyPreset(id, { agents: ["main"], now: 1, layoutId: "L1" }));
      expect(validateLayout(L).filter((i) => i.level === "error" && i.code !== "unknown-type").map((i) => i.message)).toEqual([]);
    }
    const s = new EditorStore(withWallScreens(applyPreset("classic-agency", { agents: ["main"], now: 1, layoutId: "L1" })));
    const room = s.layout.rooms.find((r) => r.furniture.some((f) => f.type === "wall-screen" && f.z < 0.2))!;
    const f = room.furniture.find((x) => x.type === "wall-screen" && x.z < 0.2)!;
    s.moveFurniture(room.id, f.id, room.id, f.x + 0.5, f.z);
    expect(s.room(room.id)!.furniture.find((x) => x.id === f.id)!.z).toBeCloseTo(f.z, 2);
  });
});
