/**
 * Office Tool
 *
 * Lets agents customize the 3D agent office and the agent mesh map. Every
 * action goes through the office.* / mesh.customization.* gateway RPCs
 * (src/gateway/server-methods/office.ts), so writes land in the same store
 * and broadcast the same change events as edits made in the UI.
 */

import { Type } from "@sinclair/typebox";

import { callGateway } from "../../gateway/call.js";
import {
  CHARACTER_ACCESSORIES,
  CHARACTER_MODELS_3D,
  CHARACTER_OUTFITS,
  CHARACTER_PRESETS,
  CHARACTER_SPRITES,
  CHARACTER_ZONES,
  CLI_BACKENDS,
  IDLE_ANIMS,
  WORK_ANIMS,
  colorValue,
  normalizeBackend,
  resolveCliCharacter,
  type CliCharacters,
} from "../../office/cli-characters.js";
import { optionalStringEnum, stringEnum } from "../schema/typebox.js";
import type { AnyAgentTool } from "./common.js";
import { jsonResult, readStringParam } from "./common.js";

const ACTIONS = [
  "get_layout",
  "list_layouts",
  "apply_preset",
  "update_room",
  "add_furniture",
  "set_agent_skin",
  "assign_agent_room",
  "set_lighting",
  "set_background",
  "mesh_get",
  "mesh_set_agent_image",
  "mesh_set_background",
  "mesh_set_theme",
  "mesh_add_decoration",
  "set_cli_character",
  "list_cli_characters",
  "set_screen",
] as const;

/** Wall-screen data sources (ui/src/ui/views/office3d/wall-screens/sources.ts — keep in sync). */
export const WALL_SCREEN_SOURCES = [
  "ceo-kpis",
  "creative-pipeline",
  "eng-runs",
  "eng-kanban",
  "audit-verdicts",
  "sales-pipeline",
  "finance",
  "research-reports",
  "product-health",
  "lobby-health",
  "trading-summary",
] as const;

const PRESETS = [
  "classic-agency",
  "wolf-wallstreet",
  "mansion-villa",
  "highrise-penthouse",
  "thailand-villa",
  "custom",
] as const;
const ROOM_KINDS = [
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
const STYLES = [
  "3d-avatar",
  "pixel-sprite",
  "portrait",
  "background-scene",
  "isometric-room",
] as const;

const OfficeToolSchema = Type.Object({
  action: stringEnum(ACTIONS),
  layoutId: Type.Optional(
    Type.String({ description: "Layout to edit (default: the active layout)" }),
  ),
  presetId: optionalStringEnum(PRESETS),
  roomId: Type.Optional(
    Type.String({ description: "Room id (update_room / add_furniture / set_screen)" }),
  ),
  screenId: Type.Optional(
    Type.String({
      description: "set_screen: wall-screen furniture id (default: the room's first wall screen)",
    }),
  ),
  source: Type.Optional(
    stringEnum(WALL_SCREEN_SOURCES, {
      description: "set_screen: what the wall screen shows (live data)",
    }),
  ),
  name: Type.Optional(Type.String({ description: "Room name (update_room)" })),
  kind: optionalStringEnum(ROOM_KINDS),
  x: Type.Optional(
    Type.Number({
      description:
        "X in metres (room: world space; furniture: room-local; decoration: mesh map px)",
    }),
  ),
  z: Type.Optional(Type.Number({ description: "Z in metres" })),
  y: Type.Optional(Type.Number({ description: "Y (mesh decoration position)" })),
  w: Type.Optional(Type.Number({ description: "Room width in metres" })),
  d: Type.Optional(Type.Number({ description: "Room depth in metres" })),
  floor: Type.Optional(
    Type.String({
      description:
        "Floor material key (herringbone-oak, red-carpet, marble, teak, concrete) or hex",
    }),
  ),
  wall: Type.Optional(Type.String({ description: "Wall material key or hex" })),
  glassWalls: Type.Optional(Type.Boolean()),
  furnitureType: Type.Optional(
    Type.String({
      description:
        "Furniture type: desk, chair, pool-table, sofa, plant, screen, bar-stool, ticker-wall…",
    }),
  ),
  rot: Type.Optional(Type.Number({ description: "Rotation in radians around Y" })),
  scale: Type.Optional(Type.Number()),
  color: Type.Optional(Type.String({ description: "Hex colour" })),
  agentId: Type.Optional(
    Type.String({ description: "Agent id (set_agent_skin / mesh_set_agent_image)" }),
  ),
  displayName: Type.Optional(Type.String()),
  bodyColor: Type.Optional(Type.String({ description: "Hex body colour" })),
  outfit: optionalStringEnum(["suit", "hoodie", "casual", "lab", "streetwear", "robe"] as const),
  hair: Type.Optional(Type.String({ description: "Hex hair colour" })),
  accessory: optionalStringEnum(["none", "glasses", "headset", "cap", "chain", "watch"] as const),
  lighting: optionalStringEnum(["day", "sunset", "night"] as const),
  exterior: optionalStringEnum(["grass", "city", "ocean", "jungle", "none"] as const),
  prompt: Type.Optional(
    Type.String({
      description:
        "FlyPic prompt — generates the image (set_background, mesh_* image actions, set_agent_skin)",
    }),
  ),
  url: Type.Optional(
    Type.String({
      description: "Existing image URL (https or /office-assets/…) instead of generating",
    }),
  ),
  style: optionalStringEnum(STYLES),
  themeId: Type.Optional(Type.String({ description: "Mesh map theme id" })),
  // ── CLI agent characters (set_cli_character / list_cli_characters) ──
  backend: Type.Optional(
    Type.String({
      description: `CLI backend whose agents to style: ${CLI_BACKENDS.join(", ")} (also "claude", "codex_coder")`,
    }),
  ),
  runId: Type.Optional(
    Type.String({ description: "Style one specific run (runId or sessionKey)" }),
  ),
  labelPattern: Type.Optional(
    Type.String({
      description:
        'Style every run whose label matches this glob ("Office3D*", "*review*"); no wildcard = prefix match',
    }),
  ),
  pinnedAgentId: Type.Optional(
    Type.String({ description: "Style a pinned / configured agent's own avatar (agent id)" }),
  ),
  preset: optionalStringEnum(Object.keys(CHARACTER_PRESETS) as [string, ...string[]]),
  title: Type.Optional(Type.String({ description: "Character title shown under the name" })),
  sprite: optionalStringEnum(CHARACTER_SPRITES),
  model3d: optionalStringEnum(CHARACTER_MODELS_3D),
  glowColor: Type.Optional(
    Type.String({ description: "Visor/badge glow — hex or a colour word (green, gold, cyan…)" }),
  ),
  tagColor: Type.Optional(Type.String({ description: "Name-tag colour — hex or colour word" })),
  badge: Type.Optional(Type.Boolean({ description: "Show the provider logo badge" })),
  idleAnim: optionalStringEnum(IDLE_ANIMS),
  workAnim: optionalStringEnum(WORK_ANIMS),
  homeZone: optionalStringEnum(CHARACTER_ZONES),
  voiceId: Type.Optional(Type.String({ description: "Voice id used when you call this agent" })),
  clear: Type.Optional(
    Type.Boolean({ description: "Remove this saved character (back to the default look)" }),
  ),
  resetAll: Type.Optional(
    Type.Boolean({ description: "set_cli_character: wipe ALL saved CLI characters" }),
  ),
});

type Call = (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>;
type Layout = Record<string, unknown> & {
  id: string;
  rooms: Array<Record<string, unknown> & { id: string; furniture: Array<Record<string, unknown>> }>;
  agents: Array<Record<string, unknown> & { agentId: string }>;
};

const GENERATE_TIMEOUT_MS = 6 * 60_000;

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "item"
  );
}
function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function createOfficeTool(opts?: { agentId?: string; call?: Call }): AnyAgentTool {
  const by = opts?.agentId || "agent";
  const call: Call =
    opts?.call ??
    ((method, params, timeoutMs) =>
      callGateway({ method, params, ...(timeoutMs ? { timeoutMs } : {}) }));

  const getLayout = async (layoutId?: string) =>
    (await call("office.layout.get", layoutId ? { id: layoutId } : {})) as Layout;
  const saveLayout = async (layout: Layout, activate = false) =>
    (await call("office.layout.save", { layout, activate, updatedBy: by })) as Layout;
  const patchMesh = async (patch: Record<string, unknown>) =>
    await call("mesh.customization.save", { patch, updatedBy: by });

  /** url as given, or a fresh FlyPic generation stored in office assets. */
  const resolveImage = async (
    params: Record<string, unknown>,
    kind: "agent-image" | "background" | "decoration",
    defaultStyle: string,
  ): Promise<{ url: string; flypicJobId?: string } | null> => {
    const url = readStringParam(params, "url");
    if (url) {
      if (!/^https?:\/\//i.test(url) && !url.startsWith("/office-assets/")) {
        throw new Error("url must be https://… or /office-assets/…");
      }
      return { url };
    }
    const prompt = readStringParam(params, "prompt");
    if (!prompt) return null;
    const style = readStringParam(params, "style") || defaultStyle;
    const agentId = readStringParam(params, "agentId");
    return (await call(
      "office.asset.generate",
      { kind, prompt, style, ...(agentId ? { agentId } : {}) },
      GENERATE_TIMEOUT_MS,
    )) as { url: string; flypicJobId?: string };
  };

  return {
    label: "Agent Office",
    name: "office",
    description: `Customize the 3D agent office and the agent mesh map (changes show live in the UI).

Office actions (edit the active layout unless layoutId is given):
- get_layout / list_layouts
- apply_preset {presetId: classic-agency | wolf-wallstreet | mansion-villa | highrise-penthouse | thailand-villa} — switch the whole office theme
- update_room {roomId, name?, kind?, x?, z?, w?, d?, floor?, wall?, glassWalls?} — edits a room, or creates it when roomId is new (needs name, kind, x, z, w, d)
- add_furniture {roomId, furnitureType, x, z, rot?, scale?, color?}
- set_agent_skin {agentId, bodyColor?, outfit?, hair?, accessory?, displayName?, url?|prompt?} — prompt generates a 2D sprite/portrait with FlyPic
- assign_agent_room {agentId, roomId} — seat an agent in a room (manual override of the role rules; roomId "" = back to its role room). Role rules otherwise seat Acme CEO in the CEO office, CMO + creative team in the Creative office, qa/overseer/monitor in the Auditor room, coders in Engineering…
- set_lighting {lighting: day|sunset|night, exterior?}
- set_background {prompt | url} — sky/backdrop image (prompt → FlyPic background-scene)
- set_screen {roomId, screenId?, source} — what a wall screen shows: ${WALL_SCREEN_SOURCES.join(" | ")} (live data; click it in the office for the full control modal)

Mesh map actions:
- mesh_get
- mesh_set_agent_image {agentId, prompt | url, style?} — agent picture on the mesh map (prompt → FlyPic, default 3d-avatar)
- mesh_set_background {prompt | url}
- mesh_set_theme {themeId}
- mesh_add_decoration {prompt | url, x, y, scale?}

CLI agent characters (coder runs: Claude Code, Codex, OpenCode, Grok, Gemini) on the Agent Mesh 2D + 3D:
- list_cli_characters {backend?, runId?, labelPattern?} — saved profiles; with backend/runId/label also the resolved look
- set_cli_character {backend | runId | labelPattern | pinnedAgentId, preset?, displayName?, title?, sprite?, model3d?, bodyColor?, outfit?, hair?, accessory?, glowColor?, tagColor?, badge?, idleAnim?, workAnim?, homeZone?, voiceId?, url?|prompt?, clear?}
  Precedence: run > label pattern > pinned agent > backend default. Colours take hex or words ("green").
  Presets: ${Object.keys(CHARACTER_PRESETS).join(", ")}. e.g. "make all Codex agents wear hoodies with a green glow" → {action:"set_cli_character", backend:"codex", outfit:"hoodie", glowColor:"green"}.
  prompt → FlyPic portrait (needs FlyPic credit; url/upload works without it).

FlyPic styles: 3d-avatar, pixel-sprite, portrait, background-scene, isometric-room. Generation takes 10-90 s.`,
    parameters: OfficeToolSchema,
    execute: async (_toolCallId, args) => {
      const params = args as Record<string, unknown>;
      const action = readStringParam(params, "action", { required: true });
      const layoutId = readStringParam(params, "layoutId");
      try {
        switch (action) {
          case "get_layout":
            return jsonResult(await getLayout(layoutId));
          case "list_layouts":
            return jsonResult(await call("office.layout.list", {}));
          case "apply_preset": {
            const presetId = readStringParam(params, "presetId", { required: true });
            const id = presetId === "custom" ? "custom" : `preset-${presetId}`;
            const list = (await call("office.layout.list", {})) as {
              layouts: Array<{ id: string; preset?: string }>;
            };
            // Re-apply just activates — but only if that layout still IS this preset
            // (the designer saves in place, so preset-<id> may have been re-themed).
            if (list.layouts.some((l) => l.id === id && (!l.preset || l.preset === presetId))) {
              const layout = await call("office.layout.activate", { id });
              return jsonResult({ ok: true, activated: id, layout });
            }
            const presets = (await call("office.presets.list", {})) as {
              presets: Array<{ id: string; name: string }>;
            };
            const preset = presets.presets.find((p) => p.id === presetId);
            const marker: Layout = {
              version: 1,
              id,
              name: preset?.name ?? "Custom office",
              preset: presetId,
              lighting: presetId === "highrise-penthouse" ? "night" : "day",
              exterior:
                presetId === "highrise-penthouse" || presetId === "wolf-wallstreet"
                  ? "city"
                  : presetId === "thailand-villa"
                    ? "jungle"
                    : "grass",
              rooms: [],
              agents: [],
              updatedAt: Date.now(),
            };
            const saved = await saveLayout(marker, true);
            return jsonResult({
              ok: true,
              applied: presetId,
              layout: saved,
              note: "The office view builds the preset's rooms.",
            });
          }
          case "update_room": {
            const roomId = readStringParam(params, "roomId", { required: true });
            const layout = await getLayout(layoutId);
            const fields: Record<string, unknown> = {};
            for (const k of ["name", "kind", "floor", "wall"] as const) {
              const v = readStringParam(params, k);
              if (v) fields[k] = v;
            }
            for (const k of ["x", "z", "w", "d"] as const) {
              const v = num(params[k]);
              if (v !== undefined) fields[k] = v;
            }
            if (typeof params.glassWalls === "boolean") fields.glassWalls = params.glassWalls;
            const idx = layout.rooms.findIndex((r) => r.id === roomId);
            if (idx >= 0) {
              layout.rooms[idx] = { ...layout.rooms[idx]!, ...fields };
            } else {
              const missing = ["name", "kind", "x", "z", "w", "d"].filter(
                (k) => fields[k] === undefined,
              );
              if (missing.length) {
                return jsonResult({
                  ok: false,
                  error: `room ${roomId} not found; to create it pass ${missing.join(", ")}`,
                });
              }
              layout.rooms.push({
                id: roomId,
                floor: "herringbone-oak",
                wall: "#e8e4dc",
                furniture: [],
                assignedAgentIds: [],
                ...fields,
              } as Layout["rooms"][number]);
            }
            const saved = await saveLayout(layout);
            return jsonResult({
              ok: true,
              room: saved.rooms.find((r) => r.id === roomId),
              layoutId: saved.id,
            });
          }
          case "add_furniture": {
            const roomId = readStringParam(params, "roomId", { required: true });
            const type = readStringParam(params, "furnitureType", { required: true });
            const layout = await getLayout(layoutId);
            const room = layout.rooms.find((r) => r.id === roomId);
            if (!room)
              return jsonResult({
                ok: false,
                error: `room ${roomId} not found`,
                rooms: layout.rooms.map((r) => r.id),
              });
            const item: Record<string, unknown> = {
              id: uid(slug(type)),
              type,
              x: num(params.x) ?? 0,
              z: num(params.z) ?? 0,
              rot: num(params.rot) ?? 0,
            };
            const scale = num(params.scale);
            if (scale !== undefined) item.scale = scale;
            const color = readStringParam(params, "color");
            if (color) item.color = color;
            room.furniture.push(item);
            const saved = await saveLayout(layout);
            return jsonResult({ ok: true, furniture: item, roomId, layoutId: saved.id });
          }
          case "set_screen": {
            const roomId = readStringParam(params, "roomId", { required: true });
            const source = readStringParam(params, "source", { required: true });
            if (!(WALL_SCREEN_SOURCES as readonly string[]).includes(source)) {
              return jsonResult({
                ok: false,
                error: `unknown source ${source}`,
                sources: WALL_SCREEN_SOURCES,
              });
            }
            const screenId = readStringParam(params, "screenId");
            const layout = await getLayout(layoutId);
            const ext = layout as Layout & { wallScreens?: Record<string, string> };
            const room = layout.rooms.find((r) => r.id === roomId);
            let target = screenId ?? "";
            if (room) {
              const screens = room.furniture.filter((f) =>
                /^(wall-screen|screen|tv)$/.test(String(f.type)),
              );
              const hit = screenId ? screens.find((f) => f.id === screenId) : screens[0];
              if (hit) {
                (hit as Record<string, unknown>).screen = source;
                target = String(hit.id);
              } else if (screenId) {
                return jsonResult({
                  ok: false,
                  error: `screen ${screenId} not found in ${roomId}`,
                  screens: screens.map((f) => f.id),
                });
              }
            }
            // Layout-level map: also works for preset layouts whose rooms are built in the UI.
            ext.wallScreens = { ...(ext.wallScreens ?? {}), [target || roomId]: source };
            const saved = await saveLayout(layout);
            return jsonResult({
              ok: true,
              roomId,
              screenId: target || null,
              source,
              layoutId: saved.id,
            });
          }
          case "set_agent_skin": {
            const agentId = readStringParam(params, "agentId", { required: true });
            const layout = await getLayout(layoutId);
            const image = await resolveImage(params, "agent-image", "3d-avatar");
            const existing = layout.agents.find((a) => a.agentId === agentId);
            const skin: Record<string, unknown> = existing ?? {
              agentId,
              bodyColor: "#3b82f6",
              outfit: "suit",
            };
            for (const k of ["displayName", "bodyColor", "outfit", "hair", "accessory"] as const) {
              const v = readStringParam(params, k);
              if (v) skin[k] = v;
            }
            if (image) skin.imageUrl = image.url;
            if (!existing) layout.agents.push(skin as Layout["agents"][number]);
            const saved = await saveLayout(layout);
            return jsonResult({
              ok: true,
              skin,
              layoutId: saved.id,
              ...(image?.flypicJobId ? { flypicJobId: image.flypicJobId } : {}),
            });
          }
          case "assign_agent_room": {
            const agentId = readStringParam(params, "agentId", { required: true });
            const roomId = readStringParam(params, "roomId") ?? "";
            const layout = await getLayout(layoutId);
            if (roomId && layout.rooms.length && !layout.rooms.some((r) => r.id === roomId)) {
              return jsonResult({
                ok: false,
                error: `room ${roomId} not found`,
                rooms: layout.rooms.map((r) => ({ id: r.id, name: r.name, role: r.role })),
              });
            }
            for (const r of layout.rooms) {
              const ids = Array.isArray(r.assignedAgentIds) ? (r.assignedAgentIds as string[]) : [];
              r.assignedAgentIds = ids.filter((a) => a !== agentId);
              if (r.id === roomId) (r.assignedAgentIds as string[]).push(agentId);
            }
            // Persistent manual override (preset markers without rooms keep it for when the view expands them).
            const map = {
              ...((layout.roleAssignments as Record<string, string> | undefined) ?? {}),
            };
            if (roomId) map[agentId] = roomId;
            else delete map[agentId];
            layout.roleAssignments = map;
            const saved = await saveLayout(layout);
            return jsonResult({
              ok: true,
              agentId,
              roomId: roomId || null,
              layoutId: saved.id,
              note: roomId
                ? "Seated; the office moves the agent live."
                : "Override cleared; the agent returns to its role room.",
            });
          }
          case "set_lighting": {
            const lighting = readStringParam(params, "lighting", { required: true });
            const layout = await getLayout(layoutId);
            layout.lighting = lighting;
            const exterior = readStringParam(params, "exterior");
            if (exterior) layout.exterior = exterior;
            const saved = await saveLayout(layout);
            return jsonResult({
              ok: true,
              lighting: saved.lighting,
              exterior: saved.exterior,
              layoutId: saved.id,
            });
          }
          case "set_background": {
            const image = await resolveImage(params, "background", "background-scene");
            if (!image) return jsonResult({ ok: false, error: "pass prompt (FlyPic) or url" });
            const layout = await getLayout(layoutId);
            layout.backgroundUrl = image.url;
            const saved = await saveLayout(layout);
            return jsonResult({
              ok: true,
              backgroundUrl: image.url,
              layoutId: saved.id,
              ...(image.flypicJobId ? { flypicJobId: image.flypicJobId } : {}),
            });
          }
          case "mesh_get":
            return jsonResult(await call("mesh.customization.get", {}));
          case "mesh_set_agent_image": {
            const agentId = readStringParam(params, "agentId", { required: true });
            const image = await resolveImage(params, "agent-image", "3d-avatar");
            if (!image) return jsonResult({ ok: false, error: "pass prompt (FlyPic) or url" });
            const mesh = await patchMesh({ agentImages: { [agentId]: image.url } });
            return jsonResult({
              ok: true,
              agentId,
              imageUrl: image.url,
              mesh,
              ...(image.flypicJobId ? { flypicJobId: image.flypicJobId } : {}),
            });
          }
          case "mesh_set_background": {
            const image = await resolveImage(params, "background", "background-scene");
            if (!image) return jsonResult({ ok: false, error: "pass prompt (FlyPic) or url" });
            const mesh = await patchMesh({ backgroundUrl: image.url });
            return jsonResult({
              ok: true,
              backgroundUrl: image.url,
              mesh,
              ...(image.flypicJobId ? { flypicJobId: image.flypicJobId } : {}),
            });
          }
          case "mesh_set_theme": {
            const themeId = readStringParam(params, "themeId", { required: true });
            return jsonResult({ ok: true, mesh: await patchMesh({ themeId }) });
          }
          case "mesh_add_decoration": {
            const image = await resolveImage(params, "decoration", "isometric-room");
            if (!image) return jsonResult({ ok: false, error: "pass prompt (FlyPic) or url" });
            const current = (await call("mesh.customization.get", {})) as {
              decorations?: unknown[];
            };
            const decoration: Record<string, unknown> = {
              id: uid("decor"),
              imageUrl: image.url,
              x: num(params.x) ?? 0,
              y: num(params.y) ?? 0,
            };
            const scale = num(params.scale);
            if (scale !== undefined) decoration.scale = scale;
            const mesh = await patchMesh({
              decorations: [...(current.decorations ?? []), decoration],
            });
            return jsonResult({ ok: true, decoration, mesh });
          }
          case "list_cli_characters": {
            const mesh = (await call("mesh.customization.get", {})) as {
              cliCharacters?: CliCharacters;
            };
            const chars = mesh.cliCharacters ?? { backends: {}, runs: {}, labels: {}, pinned: {} };
            const backend = readStringParam(params, "backend");
            const runId = readStringParam(params, "runId");
            const label = readStringParam(params, "labelPattern");
            const resolved =
              backend || runId || label
                ? resolveCliCharacter(chars, {
                    backend: backend ? (normalizeBackend(backend) ?? backend) : undefined,
                    runId,
                    sessionKey: runId,
                    label,
                  })
                : undefined;
            return jsonResult({
              ok: true,
              characters: chars,
              ...(resolved ? { resolved } : {}),
              backends: CLI_BACKENDS,
              presets: Object.keys(CHARACTER_PRESETS),
              zones: CHARACTER_ZONES,
              precedence: "run > label pattern > pinned agent > backend default > built-in",
            });
          }
          case "set_cli_character": {
            if (params.resetAll === true) {
              const mesh = await patchMesh({ cliCharacters: { reset: true } });
              return jsonResult({ ok: true, reset: true, mesh });
            }
            const rawBackend = readStringParam(params, "backend");
            const backend = rawBackend ? normalizeBackend(rawBackend) : null;
            if (rawBackend && !backend) {
              return jsonResult({
                ok: false,
                error: `unknown backend "${rawBackend}" — use ${CLI_BACKENDS.join(", ")}`,
              });
            }
            const runId = readStringParam(params, "runId");
            const labelPattern = readStringParam(params, "labelPattern");
            const pinnedAgentId = readStringParam(params, "pinnedAgentId");
            const targets = [backend, runId, labelPattern, pinnedAgentId].filter(Boolean);
            if (targets.length !== 1) {
              return jsonResult({
                ok: false,
                error: "pass exactly one of backend, runId, labelPattern or pinnedAgentId",
              });
            }
            const bucket = backend
              ? "backends"
              : runId
                ? "runs"
                : labelPattern
                  ? "labels"
                  : "pinned";
            const slotKey = (backend ?? runId ?? labelPattern ?? pinnedAgentId)!;
            const target = {
              [bucket === "backends"
                ? "backend"
                : bucket === "runs"
                  ? "runId"
                  : bucket === "labels"
                    ? "labelPattern"
                    : "pinnedAgentId"]: slotKey,
            };
            const put = (profile: Record<string, unknown> | null) => ({
              [bucket]: { [slotKey]: profile },
            });
            if (params.clear === true) {
              const mesh = await patchMesh({ cliCharacters: put(null) });
              return jsonResult({ ok: true, cleared: target, mesh });
            }
            const profile: Record<string, unknown> = {};
            const presetId = readStringParam(params, "preset");
            if (presetId) {
              const preset = CHARACTER_PRESETS[presetId];
              if (!preset) {
                return jsonResult({
                  ok: false,
                  error: `unknown preset "${presetId}" — use ${Object.keys(CHARACTER_PRESETS).join(", ")}`,
                });
              }
              Object.assign(profile, preset);
            }
            for (const k of [
              "displayName",
              "title",
              "sprite",
              "model3d",
              "outfit",
              "accessory",
              "idleAnim",
              "workAnim",
              "homeZone",
              "voiceId",
            ] as const) {
              const v = readStringParam(params, k);
              if (v) profile[k] = v;
            }
            for (const k of ["bodyColor", "hair", "glowColor", "tagColor"] as const) {
              const raw = readStringParam(params, k);
              if (!raw) continue;
              const v = colorValue(raw);
              if (!v)
                return jsonResult({
                  ok: false,
                  error: `${k}: "${raw}" is not a hex colour or a known colour word`,
                });
              profile[k] = v;
            }
            if (typeof params.badge === "boolean") profile.badge = params.badge;
            const image = await resolveImage(params, "agent-image", "3d-avatar");
            if (image) profile.imageUrl = image.url;
            if (!Object.keys(profile).length) {
              return jsonResult({
                ok: false,
                error:
                  "nothing to set — pass preset or fields (outfit, bodyColor, glowColor, sprite, model3d, accessory, displayName, …) or clear:true",
              });
            }
            const mesh = (await patchMesh({ cliCharacters: put(profile) })) as {
              cliCharacters?: CliCharacters;
            };
            const c = mesh.cliCharacters;
            const saved = (c?.[bucket] as Record<string, unknown> | undefined)?.[slotKey];
            return jsonResult({
              ok: true,
              target,
              character: saved,
              note: "Every open Agent Mesh (2D + 3D) updates live.",
              ...(image?.flypicJobId ? { flypicJobId: image.flypicJobId } : {}),
            });
          }
          default:
            return jsonResult({ ok: false, error: `unknown action: ${action}` });
        }
      } catch (err) {
        return jsonResult({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
  };
}

export default createOfficeTool;
