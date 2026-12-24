/**
 * Agent Office 3D + mesh-map customization — payload schemas.
 *
 * Mirrors the shared contract in ui/src/ui/views/office3d/types.ts (the UI
 * tree is outside this package's rootDir, so the shapes are restated here as
 * zod schemas and the TS types are inferred from them). Objects are
 * `.passthrough()` so fields another branch adds through `extends` survive a
 * save → get round trip instead of being silently dropped.
 */

import { z } from "zod";

import { CliCharactersPatchSchema, CliCharactersSchema } from "./cli-characters.js";

export const OFFICE_PRESET_IDS = [
  "classic-agency",
  "wolf-wallstreet",
  "mansion-villa",
  "highrise-penthouse",
  "thailand-villa",
  "custom",
] as const;
export type OfficePresetId = (typeof OFFICE_PRESET_IDS)[number];

export const ROOM_KINDS = [
  "bullpen",
  "exec",
  "lounge",
  "kitchen",
  "conference",
  "lobby",
  "trading",
  "pool",
  "terrace",
  "library",
  "gym",
  "server",
  "studio",
  "garden",
  "custom",
] as const;

export const LIGHTING_MODES = ["day", "sunset", "night"] as const;
export const OUTFITS = ["suit", "hoodie", "casual", "lab", "streetwear", "robe"] as const;
export const ACCESSORIES = ["none", "glasses", "headset", "cap", "chain", "watch"] as const;
export const EXTERIORS = ["grass", "city", "ocean", "jungle", "none"] as const;

/** Layout / furniture / room ids: short, URL- and filename-safe. */
export const OfficeIdSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, "id must be letters, digits, '-', '_' or '.'")
  .refine((s) => !s.includes(".."), "id must not contain '..'");

const finite = z.number().finite();
const shortText = z.string().max(200);
/** Image references stored in layouts: served office assets, http(s) or data-less relative paths. */
export const ImageUrlSchema = z
  .string()
  .max(2048)
  .refine(
    (s) => s === "" || /^https?:\/\//i.test(s) || s.startsWith("/office-assets/"),
    "image url must be http(s) or /office-assets/…",
  );

export const OfficeFurnitureSchema = z
  .object({
    id: z.string().min(1).max(120),
    type: z.string().min(1).max(60),
    x: finite,
    z: finite,
    rot: finite,
    scale: finite.optional(),
    color: z.string().max(32).optional(),
  })
  .passthrough();

export const OfficeRoomSchema = z
  .object({
    id: z.string().min(1).max(120),
    name: shortText,
    kind: z.enum(ROOM_KINDS),
    x: finite,
    z: finite,
    w: finite,
    d: finite,
    floor: z.string().max(64),
    wall: z.string().max(64),
    glassWalls: z.boolean().optional(),
    furniture: z.array(OfficeFurnitureSchema).max(2000),
    assignedAgentIds: z.array(z.string().max(120)).max(500),
  })
  .passthrough();

export const AgentSkinSchema = z
  .object({
    agentId: z.string().min(1).max(120),
    displayName: shortText.optional(),
    bodyColor: z.string().max(32),
    outfit: z.enum(OUTFITS),
    hair: z.string().max(32).optional(),
    accessory: z.enum(ACCESSORIES).optional(),
    imageUrl: ImageUrlSchema.optional(),
    modelUrl: ImageUrlSchema.optional(),
  })
  .passthrough();

export const OfficeLayoutSchema = z
  .object({
    version: z.literal(1),
    id: OfficeIdSchema,
    name: shortText.min(1),
    preset: z.enum(OFFICE_PRESET_IDS),
    lighting: z.enum(LIGHTING_MODES),
    backgroundUrl: ImageUrlSchema.optional(),
    exterior: z.enum(EXTERIORS),
    rooms: z.array(OfficeRoomSchema).max(300),
    agents: z.array(AgentSkinSchema).max(500),
    updatedAt: z.number().finite(),
    updatedBy: z.string().max(120).optional(),
  })
  .passthrough();

export type OfficeFurniture = z.infer<typeof OfficeFurnitureSchema>;
export type OfficeRoom = z.infer<typeof OfficeRoomSchema>;
export type AgentSkin = z.infer<typeof AgentSkinSchema>;
export type OfficeLayout = z.infer<typeof OfficeLayoutSchema>;
export type LightingMode = (typeof LIGHTING_MODES)[number];

const DecorationSchema = z
  .object({
    id: z.string().min(1).max(120),
    imageUrl: ImageUrlSchema,
    x: finite,
    y: finite,
    scale: finite.optional(),
  })
  .passthrough();

const RoomOverrideSchema = z
  .object({
    name: shortText.optional(),
    color: z.string().max(32).optional(),
    imageUrl: ImageUrlSchema.optional(),
  })
  .passthrough();

export const MeshMapCustomizationSchema = z
  .object({
    version: z.literal(1),
    themeId: z.string().max(80).optional(),
    backgroundUrl: ImageUrlSchema.optional(),
    agentImages: z.record(z.string().max(120), ImageUrlSchema),
    roomOverrides: z.record(z.string().max(120), RoomOverrideSchema).optional(),
    decorations: z.array(DecorationSchema).max(500).optional(),
    cliCharacters: CliCharactersSchema.optional(),
    updatedAt: z.number().finite(),
    updatedBy: z.string().max(120).optional(),
  })
  .passthrough();
export type MeshMapCustomization = z.infer<typeof MeshMapCustomizationSchema>;

/**
 * Patch for mesh.customization.save. `null` (or "") on a scalar / map entry
 * clears it; `decorations` replaces the whole list when present.
 */
export const MeshPatchSchema = z.object({
  themeId: z.string().max(80).nullable().optional(),
  backgroundUrl: ImageUrlSchema.nullable().optional(),
  agentImages: z.record(z.string().max(120), ImageUrlSchema.nullable()).optional(),
  roomOverrides: z.record(z.string().max(120), RoomOverrideSchema.nullable()).optional(),
  decorations: z.array(DecorationSchema).max(500).nullable().optional(),
  /** CLI agent characters: per-entry merge (null clears a field / removes a profile; reset wipes all). */
  cliCharacters: CliCharactersPatchSchema.optional(),
  // Accepted (a client may echo a whole MeshMapCustomization) but ignored:
  // the store owns version / updatedAt / updatedBy.
  version: z.literal(1).optional(),
  updatedAt: z.number().optional(),
  updatedBy: z.string().optional(),
});
export type MeshPatch = z.infer<typeof MeshPatchSchema>;

export const ASSET_KINDS = ["agent-image", "background", "decoration"] as const;
export type OfficeAssetKind = (typeof ASSET_KINDS)[number];

export const GENERATE_STYLES = [
  "3d-avatar",
  "pixel-sprite",
  "portrait",
  "background-scene",
  "isometric-room",
] as const;
export type OfficeGenerateStyle = (typeof GENERATE_STYLES)[number];

/** Short human-readable message for a zod failure (first 3 issues). */
export function formatZodError(err: z.ZodError): string {
  return err.issues
    .slice(0, 3)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}
