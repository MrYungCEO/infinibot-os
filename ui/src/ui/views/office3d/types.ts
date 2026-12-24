// ui/src/ui/views/office3d/types.ts — shared contract, do not edit without integrator
import type { CliCharacters } from "../agent-ops/cli-characters";
export type OfficePresetId =
  | "classic-agency"      // reference-style: bullpen, exec offices, lounge w/ pool tables, kitchen, conference, lobby
  | "wolf-wallstreet"     // 90s trading floor, mahogany, brass, ticker walls, corner exec office, bullpen roar
  | "mansion-villa"       // luxury mansion: marble, chandeliers, grand staircase, pool deck, library office
  | "highrise-penthouse"  // floor-to-ceiling glass, city skyline at night, minimalist black/gold, rooftop terrace
  | "thailand-villa"      // teak + rattan open-air pavilions, infinity pool, palms, jungle/sea view, sala meeting hut
  | "custom";

export type RoomKind =
  | "bullpen" | "exec" | "lounge" | "kitchen" | "conference" | "lobby" | "trading"
  | "pool" | "terrace" | "library" | "gym" | "server" | "studio" | "garden" | "custom";

export type LightingMode = "day" | "sunset" | "night";

export interface OfficeFurniture {
  id: string;
  type: string;            // e.g. "desk", "chair", "pool-table", "sofa", "plant", "screen", "bar-stool", "ticker-wall"
  x: number; z: number;    // metres, room-local
  rot: number;             // radians, Y axis
  scale?: number;
  color?: string;          // hex override
}

export interface OfficeRoom {
  id: string;
  name: string;
  kind: RoomKind;
  x: number; z: number; w: number; d: number;  // metres, world space, axis-aligned footprint
  floor: string;           // material key ("herringbone-oak","red-carpet","marble","teak","concrete") or hex
  wall: string;            // material key or hex
  glassWalls?: boolean;
  furniture: OfficeFurniture[];
  assignedAgentIds: string[];
  /** Office role this room serves (role-rooms.ts OfficeRole: ceo, creative, audit, …). Inferred when absent. */
  role?: string;
}

export interface AgentSkin {
  agentId: string;
  displayName?: string;
  bodyColor: string;       // hex
  outfit: "suit" | "hoodie" | "casual" | "lab" | "streetwear" | "robe";
  hair?: string;           // hex
  accessory?: "none" | "glasses" | "headset" | "cap" | "chain" | "watch";
  imageUrl?: string;       // 2D sprite / portrait (uploaded or FlyPic) — used by mesh map + 3D billboard fallback
  modelUrl?: string;       // optional GLB
}

export interface OfficeLayout {
  version: 1;
  id: string;
  name: string;
  preset: OfficePresetId;
  lighting: LightingMode;
  backgroundUrl?: string;  // sky/backdrop image (uploaded or FlyPic generated)
  exterior: "grass" | "city" | "ocean" | "jungle" | "none";
  rooms: OfficeRoom[];
  agents: AgentSkin[];
  updatedAt: number;
  updatedBy?: string;      // "user" | agentId
  /** Manual agent → room overrides (editor / office tool assign_agent_room); role rules seat everyone else. */
  roleAssignments?: Record<string, string>;
}

export interface MeshMapCustomization {
  version: 1;
  themeId?: string;
  backgroundUrl?: string;
  agentImages: Record<string, string>;   // agentId -> image URL (2D sprite/portrait)
  roomOverrides?: Record<string, { name?: string; color?: string; imageUrl?: string }>;
  decorations?: Array<{ id: string; imageUrl: string; x: number; y: number; scale?: number }>;
  /** CLI agent characters (per backend / run / label pattern / pinned agent) — see agent-ops/cli-characters.ts. */
  cliCharacters?: CliCharacters;
  updatedAt: number;
  updatedBy?: string;
}

// Gateway RPCs (implemented by branch D, consumed by A/B/C):
//   office.layout.get {id?} -> OfficeLayout            (active layout when id omitted)
//   office.layout.list {} -> {layouts: {id,name,preset,updatedAt}[], activeId}
//   office.layout.save {layout: OfficeLayout, activate?: boolean} -> OfficeLayout
//   office.layout.activate {id} -> OfficeLayout
//   office.layout.delete {id}
//   office.presets.list {} -> {presets: {id,name,thumbnailUrl?}[]}
//   office.asset.upload {kind:"agent-image"|"background"|"decoration", agentId?, filename, dataBase64, mime} -> {url}
//   office.asset.generate {kind, agentId?, prompt, style?} -> {url, flypicJobId}   (FlyPic generate_image, waits for job)
//   mesh.customization.get {} -> MeshMapCustomization
//   mesh.customization.save {patch: Partial<MeshMapCustomization>} -> MeshMapCustomization
//     patch.cliCharacters: CliCharactersPatch (per-entry merge; null clears a field / removes a profile)
// Events broadcast on change: "office.layout.changed" {id}, "mesh.customization.changed" {}
// Assets served at /office-assets/<file> (gateway static route).
export const OFFICE_RPC = {
  layoutGet: "office.layout.get", layoutList: "office.layout.list", layoutSave: "office.layout.save",
  layoutActivate: "office.layout.activate", layoutDelete: "office.layout.delete",
  presetsList: "office.presets.list", assetUpload: "office.asset.upload", assetGenerate: "office.asset.generate",
  meshGet: "mesh.customization.get", meshSave: "mesh.customization.save",
} as const;
