/**
 * Mesh map customization — pure logic (no Pixi, no DOM).
 *
 * The 2D Agent Mesh reads one MeshMapCustomization (shared contract in
 * ../office3d/types.ts): a theme, a backdrop image, per-agent portraits/sprites,
 * room (sector) overrides and free-floating image decorations. Users edit it in
 * the Customize panel; agents edit it through the gateway (mesh.customization.save),
 * and every surface live-updates on "mesh.customization.changed".
 *
 * Everything here is deterministic and unit-tested
 * (__tests__/mesh-customization.test.ts): merge semantics, normalisation of
 * untrusted payloads, cover-fit maths for the backdrop and the diff that tells
 * the renderer which layers to rebuild.
 */
import type { MeshMapCustomization } from "../office3d/types.js";
import {
  isEmptyCliCharacters,
  mergeCliCharacters,
  normalizeCliCharacters,
  type CliCharactersPatch,
} from "./cli-characters.js";

export type { MeshMapCustomization };

export type MeshDecoration = NonNullable<MeshMapCustomization["decorations"]>[number];
export type MeshRoomOverride = NonNullable<MeshMapCustomization["roomOverrides"]>[string];

/** A map theme = an accent for the galactic palette plus an optional backdrop tint. */
export interface MeshTheme {
  id: string;
  name: string;
  /** Accent colour baked into the world (hex int). */
  accent: number;
  /** Tint laid over a custom backdrop so labels stay readable (hex int). */
  wash: number;
}

/**
 * Existing galactic accent presets (the in-canvas theme picker) plus a few named
 * looks agents can ask for by name ("make it neon Tokyo").
 */
export const MESH_THEMES: readonly MeshTheme[] = [
  { id: "gold", name: "Gold", accent: 0xd4af37, wash: 0x0b0b0d },
  { id: "cyan", name: "Cyan", accent: 0x3ec6d8, wash: 0x06121a },
  { id: "violet", name: "Violet", accent: 0x9a6cf0, wash: 0x0d0818 },
  { id: "emerald", name: "Emerald", accent: 0x3ed88e, wash: 0x06140d },
  { id: "crimson", name: "Crimson", accent: 0xe05a5a, wash: 0x160707 },
  { id: "ice", name: "Ice", accent: 0xa8cfee, wash: 0x0a1018 },
  { id: "neon-tokyo", name: "Neon Tokyo", accent: 0xff3ea5, wash: 0x0b0414 },
  { id: "synthwave", name: "Synthwave", accent: 0xff8a3d, wash: 0x120618 },
  { id: "matrix", name: "Matrix", accent: 0x33ff66, wash: 0x020a04 },
];

export const DEFAULT_THEME_ID = "gold";

/** Resolve a theme by id or loose name ("Neon Tokyo", "neon_tokyo"). */
export function resolveMeshTheme(themeId: string | undefined | null): MeshTheme | null {
  if (!themeId) return null;
  const key = String(themeId).trim().toLowerCase().replace(/[\s_]+/g, "-");
  return MESH_THEMES.find((t) => t.id === key || t.name.toLowerCase().replace(/\s+/g, "-") === key) ?? null;
}

export function emptyCustomization(): MeshMapCustomization {
  return { version: 1, agentImages: {}, roomOverrides: {}, decorations: [], updatedAt: 0 };
}

const MAX_URL = 4_000_000; // data: URLs from the offline fallback can be large
const MAX_DECORATIONS = 60;

/** Allow http(s), same-origin paths and image data URLs only. */
export function isSafeImageUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  const u = url.trim();
  if (!u || u.length > MAX_URL) return false;
  if (u.startsWith("/") && !u.startsWith("//")) return true;
  if (/^https?:\/\//i.test(u)) return true;
  return /^data:image\/(png|jpe?g|webp|gif|avif);base64,/i.test(u);
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finite = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

export function normalizeDecoration(raw: unknown): MeshDecoration | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isSafeImageUrl(r.imageUrl)) return null;
  const id = typeof r.id === "string" && r.id.trim() ? r.id.trim().slice(0, 64) : "";
  if (!id) return null;
  return {
    id,
    imageUrl: r.imageUrl.trim(),
    x: clamp(finite(r.x, 0), -20_000, 20_000),
    y: clamp(finite(r.y, 0), -20_000, 20_000),
    scale: clamp(finite(r.scale, 1), 0.1, 8),
  };
}

function normalizeRoomOverride(raw: unknown): MeshRoomOverride | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const out: MeshRoomOverride = {};
  if (typeof r.name === "string" && r.name.trim()) out.name = r.name.trim().slice(0, 40);
  if (typeof r.color === "string" && HEX.test(r.color.trim())) out.color = r.color.trim().toLowerCase();
  if (isSafeImageUrl(r.imageUrl)) out.imageUrl = r.imageUrl.trim();
  return Object.keys(out).length ? out : null;
}

/** Coerce any payload (gateway, localStorage, agent) into a valid customization. */
export function normalizeCustomization(raw: unknown): MeshMapCustomization {
  const base = emptyCustomization();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  if (typeof r.themeId === "string" && r.themeId.trim()) base.themeId = r.themeId.trim().slice(0, 40);
  if (isSafeImageUrl(r.backgroundUrl)) base.backgroundUrl = r.backgroundUrl.trim();
  if (r.agentImages && typeof r.agentImages === "object") {
    for (const [id, url] of Object.entries(r.agentImages as Record<string, unknown>)) {
      if (id && isSafeImageUrl(url)) base.agentImages[id] = url.trim();
    }
  }
  if (r.roomOverrides && typeof r.roomOverrides === "object") {
    for (const [id, ov] of Object.entries(r.roomOverrides as Record<string, unknown>)) {
      const n = normalizeRoomOverride(ov);
      if (id && n) base.roomOverrides![id] = n;
    }
  }
  if (Array.isArray(r.decorations)) {
    const seen = new Set<string>();
    for (const d of r.decorations) {
      const n = normalizeDecoration(d);
      if (n && !seen.has(n.id)) {
        seen.add(n.id);
        base.decorations!.push(n);
      }
      if (base.decorations!.length >= MAX_DECORATIONS) break;
    }
  }
  if (r.cliCharacters && typeof r.cliCharacters === "object") {
    const chars = normalizeCliCharacters(r.cliCharacters);
    if (!isEmptyCliCharacters(chars)) base.cliCharacters = chars;
  }
  base.updatedAt = finite(r.updatedAt, 0);
  if (typeof r.updatedBy === "string" && r.updatedBy) base.updatedBy = r.updatedBy.slice(0, 80);
  return base;
}

/**
 * A patch as saved by the panel or an agent. Same shape as Partial<MeshMapCustomization>,
 * with deletion semantics: an empty string / null clears a scalar, an agentImages or
 * roomOverrides entry set to "" / null is removed, and `decorations` replaces the list.
 */
export type MeshCustomizationPatch = {
  themeId?: string | null;
  backgroundUrl?: string | null;
  agentImages?: Record<string, string | null>;
  roomOverrides?: Record<string, { name?: string | null; color?: string | null; imageUrl?: string | null } | null>;
  decorations?: MeshMapCustomization["decorations"];
  cliCharacters?: CliCharactersPatch;
  updatedBy?: string;
};

/** Apply a patch; pure (returns a new object). Mirrors the gateway's merge. */
export function mergeCustomization(
  base: MeshMapCustomization,
  patch: MeshCustomizationPatch,
  now: number = Date.now(),
): MeshMapCustomization {
  const next: MeshMapCustomization = {
    ...base,
    agentImages: { ...base.agentImages },
    roomOverrides: { ...base.roomOverrides },
    decorations: [...(base.decorations ?? [])],
  };
  if ("themeId" in patch) {
    if (patch.themeId) next.themeId = patch.themeId;
    else delete next.themeId;
  }
  if ("backgroundUrl" in patch) {
    if (patch.backgroundUrl) next.backgroundUrl = patch.backgroundUrl;
    else delete next.backgroundUrl;
  }
  for (const [id, url] of Object.entries(patch.agentImages ?? {})) {
    if (url) next.agentImages[id] = url;
    else delete next.agentImages[id];
  }
  for (const [id, ov] of Object.entries(patch.roomOverrides ?? {})) {
    if (!ov) {
      delete next.roomOverrides![id];
      continue;
    }
    const merged: Record<string, string | null | undefined> = { ...next.roomOverrides![id], ...ov };
    for (const k of Object.keys(merged)) if (!merged[k]) delete merged[k];
    next.roomOverrides![id] = merged as MeshRoomOverride;
  }
  if (patch.decorations) next.decorations = [...patch.decorations];
  if (patch.cliCharacters) next.cliCharacters = mergeCliCharacters(base.cliCharacters, patch.cliCharacters);
  if (patch.updatedBy) next.updatedBy = patch.updatedBy;
  next.updatedAt = now;
  return normalizeCustomization(next);
}

export interface CustomizationDiff {
  theme: boolean;
  background: boolean;
  /** agentIds whose image changed (added, swapped or cleared). */
  agents: string[];
  rooms: boolean;
  decorations: boolean;
  /** CLI agent characters changed. */
  characters: boolean;
}

export function diffCustomization(prev: MeshMapCustomization | null, next: MeshMapCustomization): CustomizationDiff {
  const p = prev ?? emptyCustomization();
  const agents = new Set<string>();
  for (const id of new Set([...Object.keys(p.agentImages), ...Object.keys(next.agentImages)])) {
    if (p.agentImages[id] !== next.agentImages[id]) agents.add(id);
  }
  return {
    theme: (p.themeId ?? "") !== (next.themeId ?? ""),
    background: (p.backgroundUrl ?? "") !== (next.backgroundUrl ?? ""),
    agents: [...agents],
    rooms: JSON.stringify(p.roomOverrides ?? {}) !== JSON.stringify(next.roomOverrides ?? {}),
    decorations: JSON.stringify(p.decorations ?? []) !== JSON.stringify(next.decorations ?? []),
    characters: JSON.stringify(p.cliCharacters ?? null) !== JSON.stringify(next.cliCharacters ?? null),
  };
}

export function isDefaultCustomization(c: MeshMapCustomization): boolean {
  return (
    !c.themeId &&
    !c.backgroundUrl &&
    Object.keys(c.agentImages).length === 0 &&
    Object.keys(c.roomOverrides ?? {}).length === 0 &&
    (c.decorations ?? []).length === 0 &&
    isEmptyCliCharacters(c.cliCharacters)
  );
}

/** Image for an agent: exact agentId, then the agentId parsed from a session key. */
export function agentImageFor(
  c: MeshMapCustomization | null,
  agent: { agentId?: string; sessionKey?: string },
): string | null {
  if (!c) return null;
  if (agent.agentId && c.agentImages[agent.agentId]) return c.agentImages[agent.agentId];
  const m = /^agent:([^:]+):/.exec(agent.sessionKey ?? "");
  if (m && c.agentImages[m[1]]) return c.agentImages[m[1]];
  return null;
}

export interface CoverRect {
  /** Uniform scale applied to the image (never distorts). */
  scale: number;
  width: number;
  height: number;
  /** Top-left in box space (≤ 0 when the image overflows). */
  x: number;
  y: number;
}

/**
 * object-fit: cover — uniform scale so the image covers the box, centred.
 * `overscan` (≥ 1) enlarges it so a parallax shift of up to
 * (overscan - 1) / 2 × box size never reveals an edge.
 */
export function coverRect(imgW: number, imgH: number, boxW: number, boxH: number, overscan = 1): CoverRect {
  if (!(imgW > 0 && imgH > 0 && boxW > 0 && boxH > 0)) return { scale: 1, width: 0, height: 0, x: 0, y: 0 };
  const scale = Math.max(boxW / imgW, boxH / imgH) * Math.max(1, overscan);
  const width = imgW * scale;
  const height = imgH * scale;
  return { scale, width, height, x: (boxW - width) / 2, y: (boxH - height) / 2 };
}

/** Clamp a parallax offset so a cover-fit image with `overscan` never shows an edge. */
export function clampParallax(offset: number, boxSize: number, overscan: number): number {
  const max = ((Math.max(1, overscan) - 1) * boxSize) / 2;
  return clamp(offset, -max, max);
}

/**
 * Decide how to draw an agent image: art with a transparent surround (a sprite
 * cut-out) stands on the floor as-is; an opaque photo/illustration becomes a
 * circle-masked portrait. `rgba` is the image's pixel data (any size).
 */
export function imageDrawMode(rgba: ArrayLike<number>, width: number, height: number): "sprite" | "portrait" {
  if (width < 2 || height < 2 || rgba.length < width * height * 4) return "portrait";
  const alphaAt = (x: number, y: number) => rgba[(y * width + x) * 4 + 3];
  const pts: Array<[number, number]> = [
    [0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1],
    [Math.floor(width / 2), 0], [0, Math.floor(height / 2)], [width - 1, Math.floor(height / 2)],
  ];
  const clear = pts.filter(([x, y]) => alphaAt(x, y) < 24).length;
  return clear >= 5 ? "sprite" : "portrait";
}

/** New decoration id (stable-ish, collision-safe within one map). */
export function newDecorationId(existing: readonly { id: string }[], now = Date.now()): string {
  let n = 0;
  let id = `deco-${now.toString(36)}`;
  const ids = new Set(existing.map((d) => d.id));
  while (ids.has(id)) id = `deco-${now.toString(36)}-${++n}`;
  return id;
}

/** "#ff3ea5" → 0xff3ea5; invalid → null. */
export function hexToNumber(hex: string | undefined | null): number | null {
  if (!hex || !HEX.test(hex)) return null;
  let h = hex.slice(1);
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  return parseInt(h, 16);
}
