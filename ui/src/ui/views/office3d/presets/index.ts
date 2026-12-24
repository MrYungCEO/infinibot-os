/**
 * presets/index.ts — preset registry + the pure `applyPreset` helper.
 *
 * `applyPreset(id, opts)` returns a complete, valid OfficeLayout (rooms,
 * furniture, lighting, exterior, agent skins, default seating). It has no
 * side effects and no three.js dependency, so branch D's agent tool can call
 * it server-side:
 *
 *   import { applyPreset } from "ui/src/ui/views/office3d/presets";
 *   const layout = applyPreset("wolf-wallstreet", { agents: ["main", "coder"] });
 *   await rpc("office.layout.save", { layout, activate: true });
 */
import type { AgentSkin, LightingMode, OfficeLayout, OfficePresetId, OfficeRoom } from "../types";
import { CATALOG_BY_TYPE, footprintHalfExtents } from "./catalog";
import type { OfficeRoomExt, PresetDefinition } from "./dsl";
import { CLASSIC_AGENCY } from "./preset-classic";
import { MANSION_VILLA } from "./preset-mansion";
import { HIGHRISE_PENTHOUSE } from "./preset-penthouse";
import { THAILAND_VILLA } from "./preset-thailand";
import { WOLF_WALLSTREET } from "./preset-wallstreet";
import { isValidSurface } from "./surfaces";
import { resolveRoleRooms, roleOfRoom } from "../role-rooms";

export type { PresetDefinition } from "./dsl";

export const PRESETS: readonly PresetDefinition[] = [CLASSIC_AGENCY, WOLF_WALLSTREET, MANSION_VILLA, HIGHRISE_PENTHOUSE, THAILAND_VILLA];

export type BuiltInPresetId = PresetDefinition["id"];

export const PRESET_IDS: readonly BuiltInPresetId[] = PRESETS.map((p) => p.id);

export function getPreset(id: string): PresetDefinition | undefined {
  return PRESETS.find((p) => p.id === id);
}

export function listPresets(): Array<{ id: BuiltInPresetId; name: string; tagline: string; accent: string; lighting: LightingMode }> {
  return PRESETS.map(({ id, name, tagline, accent, lighting }) => ({ id, name, tagline, accent, lighting }));
}

export interface AgentRef {
  id: string;
  name?: string;
}

export interface ApplyPresetOptions {
  /** Agents to seat. Strings are agent ids. Default: none (empty office). */
  agents?: Array<string | AgentRef>;
  /** Existing skins to keep (customisations survive a preset switch). */
  keepSkins?: AgentSkin[];
  /** Keep the current layout id/name (re-theme in place) instead of a fresh id. */
  layoutId?: string;
  name?: string;
  lighting?: LightingMode;
  backgroundUrl?: string;
  updatedBy?: string;
  now?: number;
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic, preset-flavoured default skin for an agent. */
export function defaultSkinFor(preset: PresetDefinition, agent: AgentRef, index: number): AgentSkin {
  const st = preset.agentStyle;
  const h = hash(agent.id) + index;
  const skin: AgentSkin = {
    agentId: agent.id,
    bodyColor: st.bodyColors[h % st.bodyColors.length],
    outfit: index === 0 ? st.outfits[0] : st.outfits[h % st.outfits.length],
    hair: st.hair[(h >>> 3) % st.hair.length],
    accessory: st.accessories[(h >>> 5) % st.accessories.length],
  };
  if (agent.name) skin.displayName = agent.name;
  return skin;
}

function seatCapacity(room: OfficeRoomExt): number {
  if (typeof room.seats === "number") return room.seats;
  return room.furniture.filter((f) => /chair|stool|recliner|sofa|cushion/.test(f.type)).length || 1;
}

/** Distribute agents over rooms in the preset's seating order (lead agent gets the first room). */
export function seatAgents(rooms: OfficeRoom[], order: string[], agentIds: string[]): void {
  for (const r of rooms) r.assignedAgentIds = [];
  const byId = new Map(rooms.map((r) => [r.id, r as OfficeRoomExt]));
  const ordered = [...order.map((id) => byId.get(id)).filter((r): r is OfficeRoomExt => !!r), ...rooms.filter((r) => !order.includes(r.id))];
  if (!ordered.length) return;
  let ri = 0;
  for (const id of agentIds) {
    let guard = 0;
    while (ordered[ri].assignedAgentIds.length >= seatCapacity(ordered[ri]) && guard < ordered.length) {
      ri = (ri + 1) % ordered.length;
      guard++;
    }
    ordered[ri].assignedAgentIds.push(id);
    // Lead agent sits alone in the first room; everyone after fills in order.
    if (ordered[ri] === ordered[0]) ri = Math.min(1, ordered.length - 1);
  }
}

export function applyPreset(id: OfficePresetId, opts: ApplyPresetOptions = {}): OfficeLayout {
  const preset = getPreset(id) ?? CLASSIC_AGENCY;
  const now = opts.now ?? Date.now();
  const rooms: OfficeRoom[] = structuredClone(preset.rooms) as OfficeRoom[];
  const agents: AgentRef[] = (opts.agents ?? []).map((a) => (typeof a === "string" ? { id: a } : a));
  const keep = new Map((opts.keepSkins ?? []).map((s) => [s.agentId, s]));
  const skins = agents.map((a, i) => {
    const kept = keep.get(a.id);
    if (kept) return { ...structuredClone(kept), ...(a.name && !kept.displayName ? { displayName: a.name } : {}) };
    return defaultSkinFor(preset, a, i);
  });
  seatAgents(
    rooms,
    preset.seatingOrder,
    agents.map((a) => a.id),
  );
  // Role rooms win over the legacy seating order (Acme CEO → CEO office, CMO team → Creative…).
  const roles = resolveRoleRooms({ layout: { rooms, preset: preset.id }, agents: agents.map((a) => a.id) });
  for (const [agentId, asg] of roles) {
    if (asg.source === "legacy") continue;
    for (const r of rooms) r.assignedAgentIds = r.assignedAgentIds.filter((x) => x !== agentId);
    rooms.find((r) => r.id === asg.roomId)?.assignedAgentIds.push(agentId);
  }
  const layout: OfficeLayout = {
    version: 1,
    id: opts.layoutId ?? `${preset.id}-${now.toString(36)}`,
    name: opts.name ?? preset.name,
    preset: preset.id,
    lighting: opts.lighting ?? preset.lighting,
    exterior: preset.exterior,
    rooms,
    agents: skins,
    updatedAt: now,
  };
  if (opts.backgroundUrl) layout.backgroundUrl = opts.backgroundUrl;
  if (opts.updatedBy) layout.updatedBy = opts.updatedBy;
  return layout;
}

// ── validation (used by tests, the editor's save gate and D's agent tool) ───

export interface LayoutIssue {
  level: "error" | "warning";
  code: "room-overlap" | "furniture-out-of-room" | "unknown-type" | "bad-surface" | "bad-room" | "duplicate-id" | "unknown-agent";
  message: string;
  roomId?: string;
  furnitureId?: string;
}

const EPS = 0.02;

export function roomsOverlap(a: Pick<OfficeRoom, "x" | "z" | "w" | "d">, b: Pick<OfficeRoom, "x" | "z" | "w" | "d">): boolean {
  return a.x < b.x + b.w - EPS && b.x < a.x + a.w - EPS && a.z < b.z + b.d - EPS && b.z < a.z + a.d - EPS;
}

export function validateLayout(layout: OfficeLayout, opts: { isTypeRegistered?: (type: string) => boolean } = {}): LayoutIssue[] {
  const issues: LayoutIssue[] = [];
  const known = opts.isTypeRegistered ?? ((t: string) => CATALOG_BY_TYPE.has(t));
  const ids = new Set<string>();
  const agentIds = new Set(layout.agents.map((a) => a.agentId));
  layout.rooms.forEach((r, i) => {
    if (ids.has(r.id)) issues.push({ level: "error", code: "duplicate-id", message: `duplicate room id ${r.id}`, roomId: r.id });
    ids.add(r.id);
    if (!(r.w > 0 && r.d > 0) || !Number.isFinite(r.x) || !Number.isFinite(r.z)) {
      issues.push({ level: "error", code: "bad-room", message: `room ${r.id} has invalid bounds`, roomId: r.id });
    }
    if (!isValidSurface(r.floor) || !isValidSurface(r.wall)) {
      issues.push({ level: "warning", code: "bad-surface", message: `room ${r.id} uses unknown surface ${r.floor}/${r.wall}`, roomId: r.id });
    }
    for (let j = i + 1; j < layout.rooms.length; j++) {
      const o = layout.rooms[j];
      if (roomsOverlap(r, o)) issues.push({ level: "error", code: "room-overlap", message: `rooms ${r.id} and ${o.id} overlap`, roomId: r.id });
    }
    for (const f of r.furniture) {
      if (ids.has(f.id)) issues.push({ level: "error", code: "duplicate-id", message: `duplicate furniture id ${f.id}`, furnitureId: f.id });
      ids.add(f.id);
      if (!known(f.type)) issues.push({ level: "error", code: "unknown-type", message: `unknown furniture type ${f.type}`, roomId: r.id, furnitureId: f.id });
      const { hx, hz } = footprintHalfExtents(f.type, f.rot, f.scale ?? 1);
      if (f.x - hx < -EPS || f.x + hx > r.w + EPS || f.z - hz < -EPS || f.z + hz > r.d + EPS) {
        issues.push({
          level: "error",
          code: "furniture-out-of-room",
          message: `${f.id} (${f.type}) at ${f.x},${f.z} exceeds ${r.id} ${r.w}x${r.d}`,
          roomId: r.id,
          furnitureId: f.id,
        });
      }
    }
    for (const a of r.assignedAgentIds) {
      if (!agentIds.has(a)) issues.push({ level: "warning", code: "unknown-agent", message: `room ${r.id} seats unknown agent ${a}`, roomId: r.id });
    }
  });
  return issues;
}

/** Bounding box of all rooms (world metres). */
export function layoutBounds(layout: Pick<OfficeLayout, "rooms">): { minX: number; minZ: number; maxX: number; maxZ: number } {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const r of layout.rooms) {
    minX = Math.min(minX, r.x);
    minZ = Math.min(minZ, r.z);
    maxX = Math.max(maxX, r.x + r.w);
    maxZ = Math.max(maxZ, r.z + r.d);
  }
  if (!Number.isFinite(minX)) return { minX: 0, minZ: 0, maxX: 10, maxZ: 10 };
  return { minX, minZ, maxX, maxZ };
}

/**
 * Saved layouts made before the role rooms existed (or by older builds) lack
 * the preset's Creative / Auditor / Research / … rooms. Merge every role-wing
 * room the layout doesn't have yet (and that doesn't overlap an existing room) so every built-in office has every role room. Pure: returns
 * the same object when nothing changes.
 */
export function ensurePresetRoleRooms<L extends Pick<OfficeLayout, "rooms" | "preset">>(layout: L): L {
  const preset = getPreset(layout.preset);
  if (!preset || !Array.isArray(layout.rooms) || !layout.rooms.length) return layout;
  const ids = new Set(layout.rooms.map((r) => r.id));
  const add: OfficeRoom[] = [];
  for (const r of preset.rooms) {
    // Only the explicit role-wing rooms (role-wing.ts) are merged in; the user's own rooms stay as they are.
    if (!r.role || !roleOfRoom(r, preset.id) || ids.has(r.id)) continue;
    if ([...layout.rooms, ...add].some((x) => roomsOverlap(x, r))) continue;
    add.push(structuredClone(r) as OfficeRoom);
  }
  return add.length ? { ...layout, rooms: [...layout.rooms, ...add] } : layout;
}
