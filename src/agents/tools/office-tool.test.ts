import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createOfficeHandlers } from "../../gateway/server-methods/office.js";
import { OfficeStore } from "../../office/store.js";
import { createOfficeTool } from "./office-tool.js";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("gen"),
]);

let dir: string;
let store: OfficeStore;
let events: string[];
let runTool: ReturnType<typeof vi.fn>;
let tool: ReturnType<typeof createOfficeTool>;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "office-tool-"));
  store = new OfficeStore(dir);
  events = [];
  runTool = vi.fn(async () => ({
    details: { ok: true, jobId: "fp-9", status: "succeeded", urls: ["https://cdn/x.png"] },
  }));
  const handlers = createOfficeHandlers({
    store: () => store,
    runTool: runTool as never,
    fetcher: (async () => new Response(PNG)) as never,
  });
  // Same RPCs the real tool reaches through callGateway.
  const call = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      void handlers[method]!({
        params,
        respond: (ok: boolean, payload?: unknown, error?: { message: string }) =>
          ok ? resolve(payload) : reject(new Error(error?.message)),
        context: { broadcast: (e: string) => events.push(e) },
      } as never);
    });
  tool = createOfficeTool({ agentId: "designer", call });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

async function run(args: Record<string, unknown>) {
  const r = (await tool.execute!("t", args as never)) as { details: any };
  return r.details;
}

describe("office tool", () => {
  it("apply_preset stores + activates a marker layout, re-apply just activates", async () => {
    const r = await run({ action: "apply_preset", presetId: "highrise-penthouse" });
    expect(r.ok).toBe(true);
    expect(r.layout).toMatchObject({
      id: "preset-highrise-penthouse",
      preset: "highrise-penthouse",
      lighting: "night",
      rooms: [],
      updatedBy: "designer",
    });
    expect((await run({ action: "get_layout" })).id).toBe("preset-highrise-penthouse");
    await run({ action: "apply_preset", presetId: "thailand-villa" });
    const again = await run({ action: "apply_preset", presetId: "highrise-penthouse" });
    expect(again.activated).toBe("preset-highrise-penthouse");
    expect((await run({ action: "list_layouts" })).layouts).toHaveLength(2);
    expect(events).toContain("office.layout.changed");
  });

  it("apply_preset re-creates the marker when the designer re-themed that layout id", async () => {
    await run({ action: "apply_preset", presetId: "classic-agency" });
    // The office designer saves in place: preset-classic-agency now holds a Wall Street office.
    const marker = store.getLayout("preset-classic-agency");
    store.saveLayout(
      {
        ...marker,
        preset: "wolf-wallstreet",
        rooms: [
          {
            id: "floor",
            name: "Floor",
            kind: "trading",
            x: 0,
            z: 0,
            w: 10,
            d: 8,
            floor: "red-carpet",
            wall: "mahogany",
            furniture: [],
            assignedAgentIds: [],
          },
        ],
      },
      { activate: true },
    );
    const r = await run({ action: "apply_preset", presetId: "classic-agency" });
    expect(r.applied).toBe("classic-agency");
    const active = await run({ action: "get_layout" });
    expect(active.preset).toBe("classic-agency");
    expect(active.rooms).toEqual([]);
  });

  it("update_room creates then edits; add_furniture; set_lighting; set_agent_skin", async () => {
    const missing = await run({ action: "update_room", roomId: "bar", name: "Bar" });
    expect(missing.ok).toBe(false);
    const created = await run({
      action: "update_room",
      roomId: "bar",
      name: "Bar",
      kind: "lounge",
      x: 0,
      z: 0,
      w: 8,
      d: 6,
    });
    expect(created.room).toMatchObject({ id: "bar", kind: "lounge", w: 8 });
    const edited = await run({
      action: "update_room",
      roomId: "bar",
      floor: "marble",
      glassWalls: true,
    });
    expect(edited.room).toMatchObject({ floor: "marble", glassWalls: true, name: "Bar" });
    const f = await run({
      action: "add_furniture",
      roomId: "bar",
      furnitureType: "pool-table",
      x: 2,
      z: 3,
      rot: 1.57,
    });
    expect(f.furniture).toMatchObject({ type: "pool-table", x: 2, z: 3, rot: 1.57 });
    expect((await run({ action: "add_furniture", roomId: "nope", furnitureType: "desk" })).ok).toBe(
      false,
    );
    expect(
      (await run({ action: "set_lighting", lighting: "sunset", exterior: "ocean" })).lighting,
    ).toBe("sunset");
    const skin = await run({
      action: "set_agent_skin",
      agentId: "main",
      outfit: "hoodie",
      bodyColor: "#ff0000",
    });
    expect(skin.skin).toMatchObject({ agentId: "main", outfit: "hoodie", bodyColor: "#ff0000" });
    const layout = store.getLayout();
    expect(layout.rooms[0]!.furniture).toHaveLength(1);
    expect(layout.lighting).toBe("sunset");
    expect(layout.exterior).toBe("ocean");
    expect(layout.agents).toHaveLength(1);
    expect(runTool).not.toHaveBeenCalled();
  });

  it("set_background with a prompt generates via FlyPic and stores the local url", async () => {
    const r = await run({
      action: "set_background",
      prompt: "luxury penthouse office at night, city skyline",
    });
    expect(r.ok).toBe(true);
    expect(r.flypicJobId).toBe("fp-9");
    expect(r.backgroundUrl).toMatch(/^\/office-assets\/background-/);
    expect(store.getLayout().backgroundUrl).toBe(r.backgroundUrl);
    expect(runTool.mock.calls[0]![1].aspectRatio).toBe("16:9");
  });

  it("mesh actions: agent image (url + prompt), background, theme, decoration", async () => {
    await run({ action: "mesh_set_agent_image", agentId: "coder", url: "https://img/coder.png" });
    const gen = await run({
      action: "mesh_set_agent_image",
      agentId: "main",
      prompt: "gold robot ceo",
      style: "pixel-sprite",
    });
    expect(gen.imageUrl).toMatch(/^\/office-assets\/agent-image-/);
    expect(runTool.mock.calls[0]![1].prompt).toMatch(/pixel art/);
    await run({ action: "mesh_set_background", url: "/office-assets/background-abc.png" });
    await run({ action: "mesh_set_theme", themeId: "midnight-gold" });
    await run({
      action: "mesh_add_decoration",
      url: "https://img/plant.png",
      x: 10,
      y: 20,
      scale: 2,
    });
    await run({ action: "mesh_add_decoration", url: "https://img/lamp.png", x: 1, y: 2 });
    const mesh = await run({ action: "mesh_get" });
    expect(mesh.agentImages).toEqual({ coder: "https://img/coder.png", main: gen.imageUrl });
    expect(mesh.backgroundUrl).toBe("/office-assets/background-abc.png");
    expect(mesh.themeId).toBe("midnight-gold");
    expect(mesh.decorations).toHaveLength(2);
    expect(mesh.updatedBy).toBe("designer");
    expect(events.filter((e) => e === "mesh.customization.changed")).toHaveLength(6);
  });

  it("rejects unsafe urls", async () => {
    const r = await run({ action: "mesh_set_background", url: "javascript:alert(1)" });
    expect(r.ok).toBe(false);
  });
  it("assign_agent_room seats an agent (persists roleAssignments) and clears back to the role room", async () => {
    await run({
      action: "update_room",
      roomId: "auditor",
      name: "Auditor Room",
      kind: "conference",
      x: 0,
      z: 0,
      w: 8,
      d: 8,
    });
    await run({
      action: "update_room",
      roomId: "bullpen",
      name: "Bullpen",
      kind: "bullpen",
      x: 8,
      z: 0,
      w: 8,
      d: 8,
    });
    const r = await run({ action: "assign_agent_room", agentId: "scout", roomId: "auditor" });
    expect(r).toMatchObject({ ok: true, agentId: "scout", roomId: "auditor" });
    const l = await run({ action: "get_layout" });
    expect(l.roleAssignments).toEqual({ scout: "auditor" });
    expect(l.rooms.find((x: { id: string }) => x.id === "auditor").assignedAgentIds).toContain(
      "scout",
    );
    expect((await run({ action: "assign_agent_room", agentId: "scout", roomId: "nope" })).ok).toBe(
      false,
    );
    await run({ action: "assign_agent_room", agentId: "scout", roomId: "" });
    const cleared = await run({ action: "get_layout" });
    expect(cleared.roleAssignments).toEqual({});
    expect(
      cleared.rooms.every(
        (x: { assignedAgentIds: string[] }) => !x.assignedAgentIds.includes("scout"),
      ),
    ).toBe(true);
    expect(events).toContain("office.layout.changed");
  });
});

describe("office tool — CLI characters", () => {
  it("set_cli_character styles a backend with colour words and broadcasts", async () => {
    const r = await run({
      action: "set_cli_character",
      backend: "Codex",
      outfit: "hoodie",
      glowColor: "green",
    });
    expect(r.ok).toBe(true);
    expect(r.target).toEqual({ backend: "codex" });
    expect(r.character).toEqual({ outfit: "hoodie", glowColor: "#33ff66" });
    expect(events).toContain("mesh.customization.changed");
    expect(store.getMesh().cliCharacters?.backends.codex?.outfit).toBe("hoodie");
  });

  it("presets, label patterns, run overrides and list_cli_characters resolve in order", async () => {
    await run({ action: "set_cli_character", backend: "claude-code", preset: "exec" });
    await run({
      action: "set_cli_character",
      labelPattern: "Office3D*",
      displayName: "Architect",
      bodyColor: "#123456",
    });
    await run({ action: "set_cli_character", runId: "run-7", bodyColor: "#abcdef" });
    const l = await run({
      action: "list_cli_characters",
      backend: "claude",
      labelPattern: "Office3D engine",
      runId: "run-7",
    });
    expect(l.ok).toBe(true);
    expect(l.resolved).toMatchObject({
      outfit: "suit",
      displayName: "Architect",
      bodyColor: "#abcdef",
    });
    expect(l.resolved.sources).toEqual(["backend:claude-code", "label:Office3D*", "run:run-7"]);
    expect(Object.keys(l.characters.labels)).toEqual(["Office3D*"]);
  });

  it("validates targets, colours and supports clear / resetAll", async () => {
    expect((await run({ action: "set_cli_character", outfit: "hoodie" })).ok).toBe(false);
    expect(
      (await run({ action: "set_cli_character", backend: "codex", runId: "x", outfit: "hoodie" }))
        .ok,
    ).toBe(false);
    expect(
      (await run({ action: "set_cli_character", backend: "cobol", outfit: "hoodie" })).error,
    ).toMatch(/unknown backend/);
    expect(
      (await run({ action: "set_cli_character", backend: "codex", glowColor: "sparkly" })).error,
    ).toMatch(/not a hex colour/);
    await run({ action: "set_cli_character", pinnedAgentId: "main", accessory: "glasses" });
    expect(store.getMesh().cliCharacters?.pinned.main).toEqual({ accessory: "glasses" });
    await run({ action: "set_cli_character", pinnedAgentId: "main", clear: true });
    expect(store.getMesh().cliCharacters).toBeUndefined();
    await run({ action: "set_cli_character", backend: "gemini", sprite: "gemini" });
    await run({ action: "set_cli_character", resetAll: true });
    expect(store.getMesh().cliCharacters).toBeUndefined();
  });

  it("portrait from a url works without FlyPic", async () => {
    const r = await run({
      action: "set_cli_character",
      backend: "opencode",
      url: "/office-assets/agent-image-abc.png",
    });
    expect(r.character).toEqual({ imageUrl: "/office-assets/agent-image-abc.png" });
    expect(runTool).not.toHaveBeenCalled();
  });
});

describe("office tool — wall screens", () => {
  it("set_screen sets what a wall screen shows (room furniture + layout.wallScreens map, preset markers too)", async () => {
    await run({ action: "apply_preset", presetId: "classic-agency" });
    // Marker layout (rooms built in the UI): stored as a room-level override.
    let r = await run({ action: "set_screen", roomId: "lobby", source: "lobby-health" });
    expect(r).toMatchObject({ ok: true, roomId: "lobby", screenId: null, source: "lobby-health" });
    expect((await run({ action: "get_layout" })).wallScreens).toEqual({ lobby: "lobby-health" });
    // A real room with a screen: the furniture item gets `screen` and the map is keyed by its id.
    await run({
      action: "update_room",
      roomId: "ops",
      name: "Ops",
      kind: "bullpen",
      x: 0,
      z: 0,
      w: 10,
      d: 8,
    });
    const add = await run({
      action: "add_furniture",
      roomId: "ops",
      furnitureType: "wall-screen",
      x: 5,
      z: 0.12,
    });
    r = await run({ action: "set_screen", roomId: "ops", source: "eng-kanban" });
    expect(r).toMatchObject({ ok: true, screenId: add.furniture.id, source: "eng-kanban" });
    const layout = await run({ action: "get_layout" });
    const item = layout.rooms.find((x: { id: string }) => x.id === "ops").furniture[0];
    expect(item.screen).toBe("eng-kanban");
    expect(layout.wallScreens[add.furniture.id]).toBe("eng-kanban");
    expect((await run({ action: "set_screen", roomId: "ops", source: "nope" })).ok).toBe(false);
    expect(
      (await run({ action: "set_screen", roomId: "ops", screenId: "missing", source: "finance" }))
        .ok,
    ).toBe(false);
  });
});
