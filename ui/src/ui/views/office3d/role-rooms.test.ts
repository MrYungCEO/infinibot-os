import { describe, expect, it } from "vitest";
import { PRESETS, applyPreset, ensurePresetRoleRooms, roomsOverlap } from "./presets/index";
import { OFFICE_ROLES, assignAgentRoom, resolveRoleRooms, roleOfAgent, roleOfRoom, roleOfRun, roomCandidates, roomWithRole } from "./role-rooms";
import type { OfficeLayout } from "./types";

const LIVE_AGENTS = [
  "main", "acme-ceo", "cmo", "content-director", "scriptwriter", "brand-designer", "video-editor-agent", "designer", "graphic-designer",
  "cdo", "head-of-dev", "coder", "coder-claude", "coder-codex", "coder-opencode", "webdev", "qa", "overseer", "monitor", "ledger",
  "client-director", "inbox-handler", "outreach", "research", "scout", "archivist", "archaeologist", "infinitrade-analyst",
  "web-manager", "app-manager", "infinibot-manager", "docs-manager", "pm",
];

const CREATIVE_TEAM = ["content-director", "scriptwriter", "brand-designer", "video-editor-agent", "designer", "graphic-designer"];

describe("role → room resolution", () => {
  it("knows every role from the owner's table", () => {
    expect(roleOfAgent("acme-ceo")).toBe("ceo");
    expect(roleOfAgent("cmo")).toBe("creative");
    for (const id of CREATIVE_TEAM) expect(roleOfAgent(id)).toBe("creative");
    for (const id of ["cdo", "head-of-dev", "coder", "coder-claude", "coder-codex", "coder-opencode", "webdev"]) expect(roleOfAgent(id)).toBe("engineering");
    for (const id of ["qa", "overseer", "monitor"]) expect(roleOfAgent(id)).toBe("audit");
    expect(roleOfAgent("ledger")).toBe("finance");
    for (const id of ["client-director", "inbox-handler", "outreach"]) expect(roleOfAgent(id)).toBe("sales");
    for (const id of ["research", "scout", "archivist", "archaeologist"]) expect(roleOfAgent(id)).toBe("research");
    expect(roleOfAgent("infinitrade-analyst")).toBe("trading");
    for (const id of ["web-manager", "app-manager", "infinibot-manager", "docs-manager", "pm"]) expect(roleOfAgent(id)).toBe("product");
    expect(roleOfAgent("main")).toBe("command");
    // Only acme-ceo is the CEO.
    expect(roleOfAgent("ops-ceo-briefing")).not.toBe("ceo");
  });

  it("main's sub-agent coder runs are engineering workers", () => {
    expect(roleOfRun("main", { isBuild: true })).toBe("engineering");
    expect(roleOfRun("main", {})).toBe("engineering");
    expect(roleOfRun("cmo", {})).toBe("creative");
    expect(roleOfRun("archivist", {})).toBe("research");
  });

  for (const preset of PRESETS) {
    describe(preset.id, () => {
      const layout = applyPreset(preset.id, { agents: LIVE_AGENTS, now: 1 });
      const roles = resolveRoleRooms({ layout, agents: LIVE_AGENTS });
      const roomOf = (id: string) => layout.rooms.find((r) => r.id === roles.get(id)?.roomId);

      it("has a room for every role (CEO, Creative, Auditor, …)", () => {
        for (const role of OFFICE_ROLES) expect(roomWithRole(layout, role), role).toBeTruthy();
        expect(layout.rooms.some((r) => roleOfRoom(r, preset.id) === "audit" && r.glassWalls)).toBe(true);
      });

      it("Acme CEO always sits in the CEO office", () => {
        expect(roleOfRoom(roomOf("acme-ceo")!, preset.id)).toBe("ceo");
        expect(roomWithRole(layout, "ceo")!.assignedAgentIds).toContain("acme-ceo");
        // …even when 30 other agents are seated first and nobody else is a CEO.
        const crowd = resolveRoleRooms({ layout, agents: [...LIVE_AGENTS.filter((a) => a !== "acme-ceo"), "acme-ceo"] });
        expect(roleOfRoom(layout.rooms.find((r) => r.id === crowd.get("acme-ceo")!.roomId)!, preset.id)).toBe("ceo");
      });

      it("CMO owns the Creative office with the creative team", () => {
        expect(roleOfRoom(roomOf("cmo")!, preset.id)).toBe("creative");
        const placed = CREATIVE_TEAM.filter((id) => roleOfRoom(roomOf(id)!, preset.id) === "creative");
        expect(placed.length).toBeGreaterThanOrEqual(5);
      });

      it("seats auditors in the Auditor room and product managers in Product", () => {
        for (const id of ["qa", "overseer", "monitor"]) expect(roleOfRoom(roomOf(id)!, preset.id)).toBe("audit");
        expect(roleOfRoom(roomOf("pm")!, preset.id)).toBe("product");
        expect(roleOfRoom(roomOf("main")!, preset.id) === "command" || roomOf("main")?.kind === "bullpen").toBe(true);
      });

      it("role rooms never overlap other rooms", () => {
        for (let i = 0; i < layout.rooms.length; i++) for (let j = i + 1; j < layout.rooms.length; j++) expect(roomsOverlap(layout.rooms[i]!, layout.rooms[j]!), `${layout.rooms[i]!.id}/${layout.rooms[j]!.id}`).toBe(false);
      });
    });
  }

  it("manual assignment (editor / office tool) wins and persists in roleAssignments", () => {
    const layout = applyPreset("classic-agency", { agents: LIVE_AGENTS, now: 1 });
    const moved = assignAgentRoom(layout, "scout", "auditor");
    expect(moved.roleAssignments?.scout).toBe("auditor");
    expect(moved.rooms.find((r) => r.id === "auditor")!.assignedAgentIds).toContain("scout");
    expect(layout.roleAssignments?.scout).toBeUndefined(); // input untouched
    expect(resolveRoleRooms({ layout: moved, agents: LIVE_AGENTS }).get("scout")).toMatchObject({ roomId: "auditor", source: "manual" });
    const cleared = assignAgentRoom(moved, "scout", null);
    expect(resolveRoleRooms({ layout: cleared, agents: LIVE_AGENTS }).get("scout")?.source).toBe("role");
  });

  it("role rules override legacy auto-seating from old saved layouts", () => {
    // Shape of the live default.json before this change: coder in the CEO office, no acme-ceo, no Creative/Auditor rooms.
    const old = applyPreset("classic-agency", { agents: [], now: 1 });
    old.rooms = old.rooms.filter((r) => !r.role);
    old.rooms.find((r) => r.id === "exec-ceo")!.assignedAgentIds = ["coder"];
    const merged = ensurePresetRoleRooms(old as OfficeLayout);
    for (const id of ["auditor", "creative-studio", "research", "client-suite", "finance", "product"]) expect(merged.rooms.some((r) => r.id === id), id).toBe(true);
    const roles = resolveRoleRooms({ layout: merged, agents: ["coder", "acme-ceo", "qa"] });
    expect(roles.get("acme-ceo")!.roomId).toBe("exec-ceo");
    expect(roles.get("coder")!.roomId).toBe("bullpen");
    expect(roles.get("qa")!.roomId).toBe("auditor");
    expect(ensurePresetRoleRooms(merged)).toBe(merged); // idempotent
  });

  it("room candidates: assigned room, the role's rooms, then fallbacks", () => {
    const layout = applyPreset("classic-agency", { agents: [], now: 1 });
    expect(roomCandidates(layout, "creative", "creative-studio").slice(0, 2)).toEqual(["creative-studio", "exec-2"]);
    expect(roomCandidates(layout, "engineering")[0]).toBe("bullpen");
  });
});
