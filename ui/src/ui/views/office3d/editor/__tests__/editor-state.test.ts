import { describe, expect, it } from "vitest";
import { applyPreset, validateLayout } from "../../presets/index";
import { OFFICE_RPC } from "../../types";
import { EditorStore, snap } from "../editor-state";
import { createMemoryRpcPort, rpcPortFromClient } from "../rpc-port";

const base = () => applyPreset("classic-agency", { agents: ["main", "coder"], now: 1, layoutId: "L1" });

describe("EditorStore", () => {
  it("starts clean with no history", () => {
    const s = new EditorStore(base());
    expect(s.dirty).toBe(false);
    expect(s.canUndo).toBe(false);
    expect(s.canRedo).toBe(false);
  });

  it("undo / redo round-trips edits and tracks dirty", () => {
    const s = new EditorStore(base());
    const before = JSON.stringify(s.layout.rooms);
    s.updateRoom("lobby", { name: "Front Desk" });
    s.setLighting("day");
    expect(s.dirty).toBe(true);
    expect(s.layout.rooms[0].name).toBe("Front Desk");
    expect(s.undo()).toBe(true);
    expect(s.layout.lighting).toBe("night");
    expect(s.undo()).toBe(true);
    expect(JSON.stringify(s.layout.rooms)).toBe(before);
    expect(s.dirty).toBe(false);
    expect(s.canRedo).toBe(true);
    s.redo();
    s.redo();
    expect(s.layout.rooms[0].name).toBe("Front Desk");
    expect(s.layout.lighting).toBe("day");
    expect(s.canRedo).toBe(false);
  });

  it("a new edit clears the redo stack", () => {
    const s = new EditorStore(base());
    s.setLighting("day");
    s.undo();
    s.setExterior("city");
    expect(s.canRedo).toBe(false);
  });

  it("coalesces a drag into one undo step", () => {
    const s = new EditorStore(base());
    const x0 = s.room("finance")!.x;
    s.snapStep = 0;
    // free space to the right of the finance office (x 36+)
    expect(s.setRoomRect("finance", { x: x0 + 1 }, "drag")).toBe(true);
    expect(s.setRoomRect("finance", { x: x0 + 2 }, "drag")).toBe(true);
    expect(s.setRoomRect("finance", { x: x0 + 3 }, "drag")).toBe(true);
    expect(s.room("finance")!.x).toBe(x0 + 3);
    s.undo();
    expect(s.room("finance")!.x).toBe(x0);
    expect(s.canUndo).toBe(false);
  });

  it("refuses overlapping room moves", () => {
    const s = new EditorStore(base());
    expect(s.setRoomRect("exec-1", { x: 10, z: 0 })).toBe(false);
    expect(s.room("exec-1")!.x).toBe(22);
  });

  it("add / duplicate / delete rooms stay valid", () => {
    const s = new EditorStore(base());
    const id = s.addRoom("gym");
    const dup = s.duplicateRoom("conference")!;
    expect(s.room(id)).toBeTruthy();
    expect(s.room(dup)!.furniture.length).toBe(s.room("conference")!.furniture.length);
    expect(validateLayout(s.layout).filter((i) => i.level === "error")).toEqual([]);
    s.removeRoom(id);
    expect(s.room(id)).toBeUndefined();
  });

  it("furniture placement snaps, clamps into the room, rotates and deletes", () => {
    const s = new EditorStore(base());
    const fid = s.addFurniture("kitchen", "pool-table", { x: 99, z: -5 })!;
    const f = () => s.room("kitchen")!.furniture.find((x) => x.id === fid)!;
    expect(f().x).toBeLessThanOrEqual(7 - 1.3);
    expect(f().z).toBeGreaterThanOrEqual(0.75);
    s.updateFurniture("kitchen", fid, { x: 2.37 });
    expect(f().x).toBe(snap(2.37, 0.5));
    s.rotateFurniture("kitchen", fid, Math.PI / 2);
    expect(f().rot).toBeCloseTo(Math.PI / 2, 3);
    expect(validateLayout(s.layout).filter((i) => i.code === "furniture-out-of-room")).toEqual([]);
    s.removeFurniture("kitchen", fid);
    expect(s.room("kitchen")!.furniture.some((x) => x.id === fid)).toBe(false);
  });

  it("agent skin edits + room assignment", () => {
    const s = new EditorStore(base());
    s.updateAgent("coder", { displayName: "Codey", bodyColor: "#ff0000", outfit: "hoodie", accessory: "headset", imageUrl: "/office-assets/c.png" });
    s.assignAgent("coder", "lounge");
    expect(s.roomOfAgent("coder")).toBe("lounge");
    expect(s.layout.rooms.filter((r) => r.assignedAgentIds.includes("coder")).length).toBe(1);
    expect(s.skin("coder")).toMatchObject({ displayName: "Codey", outfit: "hoodie", imageUrl: "/office-assets/c.png" });
    s.assignAgent("newbie", "lounge");
    expect(s.skin("newbie")).toBeTruthy();
  });

  it("applying a preset is undoable and keeps agent customisations", () => {
    const s = new EditorStore(base());
    s.updateAgent("main", { bodyColor: "#123456" });
    s.applyPreset("wolf-wallstreet", []);
    expect(s.layout.preset).toBe("wolf-wallstreet");
    expect(s.layout.id).toBe("L1");
    expect(s.skin("main")!.bodyColor).toBe("#123456");
    s.undo();
    expect(s.layout.preset).toBe("classic-agency");
  });

  it("save payload targets office.layout.save with the full layout", () => {
    const s = new EditorStore(base());
    s.setLighting("sunset");
    const p = s.savePayload({ activate: true });
    expect(p.method).toBe(OFFICE_RPC.layoutSave);
    expect(p.method).toBe("office.layout.save");
    expect(p.params.activate).toBe(true);
    expect(p.params.layout.id).toBe("L1");
    expect(p.params.layout.lighting).toBe("sunset");
    expect(p.params.layout.version).toBe(1);
    const n = s.savePayload({ asNew: true });
    expect(n.params.layout.id).not.toBe("L1");
    expect(n.params.layout.name).toMatch(/copy$/);
    expect(n.params.activate).toBe(false);
  });

  it("saving through the RPC port clears the dirty flag", async () => {
    const s = new EditorStore(base());
    const rpc = createMemoryRpcPort([s.layout]);
    s.setExterior("ocean");
    const { params } = s.savePayload({ activate: true });
    const saved = await rpc.layoutSave(params.layout, params.activate);
    s.markSaved(saved);
    expect(s.dirty).toBe(false);
    expect(rpc.activeId).toBe("L1");
    expect(rpc.calls.at(-1)).toMatchObject({ method: "office.layout.save", params: { activate: true } });
  });

  it("rpcPortFromClient maps to contract method names", async () => {
    const calls: Array<[string, unknown]> = [];
    const port = rpcPortFromClient({ request: async (m: string, p?: unknown) => (calls.push([m, p]), {} as never) });
    await port.layoutSave(base(), true);
    await port.layoutActivate("L1");
    await port.layoutList();
    await port.assetGenerate({ kind: "agent-image", agentId: "main", prompt: "x" });
    expect(calls.map((c) => c[0])).toEqual(["office.layout.save", "office.layout.activate", "office.layout.list", "office.asset.generate"]);
  });
});
