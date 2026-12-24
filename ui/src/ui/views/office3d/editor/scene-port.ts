/**
 * scene-port.ts — thin adapter between branch B (presets + editor) and the
 * branch A three.js engine (`OfficeScene`, `registerFurniture`, `mountOffice3D`).
 *
 * Branch B is built in parallel with the engine, so everything here is coded
 * against the shared contract only. The integrator wires the real engine with
 * two calls (no edits in B's modules needed):
 *
 *   import { bindFurnitureRegistry, bindScene } from "./editor/scene-port";
 *   bindFurnitureRegistry(registerFurniture);         // A's registry
 *   bindScene(officeScene);                            // A's OfficeScene instance
 *
 * Until then, builders land in a local registry (used by the preview harness
 * and by tests) and scene calls are no-ops on a null scene.
 *
 * Coordinate convention (documented for A): furniture `x`/`z` are metres from
 * the room's min corner (room.x, room.z), i.e. inside [0, w] x [0, d]. Builders
 * return an Object3D centred on its own origin, sitting on y = 0, facing +z at
 * rot = 0. The engine positions it at (room.x + item.x, 0, room.z + item.z)
 * and applies rotation.y = item.rot and uniform scale = item.scale ?? 1.
 */
import type * as THREE from "three";
import type { LightingMode, OfficeFurniture, OfficeLayout, OfficeRoom } from "../types";

export interface FurnitureBuildContext {
  item: OfficeFurniture;
  room?: OfficeRoom;
  lighting: LightingMode;
}

/** A builder returns a fresh object for one placement. */
export type FurnitureBuilder = (ctx: FurnitureBuildContext) => THREE.Object3D;

/** The engine's registry function (A). Accepts our builder signature. */
export type RegisterFurnitureFn = (type: string, builder: FurnitureBuilder) => void;

const localRegistry = new Map<string, FurnitureBuilder>();
/** Types registered as generic fallbacks (engine versions win for these). */
const fallbackTypes = new Set<string>();
let engineRegister: RegisterFurnitureFn | null = null;
/** Types the engine already provides. */
const engineTypes = new Set<string>();

function forward(type: string, builder: FurnitureBuilder): void {
  if (!engineRegister) return;
  if (fallbackTypes.has(type) && engineTypes.has(type)) return;
  engineRegister(type, builder);
}

/**
 * Register a preset-specific (themed) builder. Themed builders are the look the
 * owner asked for (ticker wall, chandelier, palm…) and DO replace an engine
 * builder of the same name once forwarded.
 */
export function registerFurniture(type: string, builder: FurnitureBuilder): void {
  localRegistry.set(type, builder);
  fallbackTypes.delete(type);
  forward(type, builder);
}

/** Register a generic piece only if nobody claimed the type; the engine's version wins. */
export function registerFurnitureFallback(type: string, builder: FurnitureBuilder): void {
  if (localRegistry.has(type)) return;
  localRegistry.set(type, builder);
  fallbackTypes.add(type);
  forward(type, builder);
}

/**
 * Wire A's registry: `bindFurnitureRegistry(registerFurniture, ENGINE_FURNITURE_TYPES)`.
 * Call it AFTER A's registerBuiltinFurniture() so themed overrides land last.
 */
export function bindFurnitureRegistry(fn: RegisterFurnitureFn, engineProvidedTypes: Iterable<string> = []): void {
  engineRegister = fn;
  for (const t of engineProvidedTypes) engineTypes.add(t);
  for (const [type, builder] of localRegistry) forward(type, builder);
}

export function getFurnitureBuilder(type: string): FurnitureBuilder | undefined {
  return localRegistry.get(type);
}

export function isFurnitureRegistered(type: string): boolean {
  return localRegistry.has(type) || engineTypes.has(type);
}

export function registeredFurnitureTypes(): string[] {
  return [...new Set([...localRegistry.keys(), ...engineTypes])].sort();
}

// ── OfficeScene port ────────────────────────────────────────────────────────

export interface ScenePick {
  roomId?: string;
  agentId?: string;
  furnitureId?: string;
}

/** Shape of A's OfficeScene as given in the shared brief. */
export interface OfficeScenePort {
  setLayout(layout: OfficeLayout): void;
  focusRoom(roomId: string): void;
  focusAgent(agentId: string): void;
  setLighting(mode: LightingMode): void;
  screenshot(opts?: { width?: number; height?: number }): Promise<string> | string;
  getRoomAt(x: number, z: number): string | null | undefined;
  onRoomClick(cb: (roomId: string) => void): (() => void) | void;
  onAgentClick(cb: (agentId: string) => void): (() => void) | void;
  onFurnitureClick(cb: (furnitureId: string, roomId?: string) => void): (() => void) | void;
  /** Mark one piece as movable in the 3D view (null = none). */
  selectFurniture?(roomId: string | null, furnitureId: string | null, snapStep?: number): void;
  /** The selected piece was dragged to a new spot. */
  onFurnitureMove?(cb: (drop: { id: string; fromRoom: string; toRoom: string; x: number; z: number }) => void): (() => void) | void;
}

/** Null scene: every call is safe before the engine mounts. */
export const NULL_SCENE: OfficeScenePort = {
  setLayout() {},
  focusRoom() {},
  focusAgent() {},
  setLighting() {},
  screenshot() {
    return "";
  },
  getRoomAt() {
    return null;
  },
  onRoomClick() {},
  onAgentClick() {},
  onFurnitureClick() {},
};

let boundScene: OfficeScenePort = NULL_SCENE;
const sceneListeners = new Set<(s: OfficeScenePort) => void>();

export function bindScene(scene: OfficeScenePort | null): void {
  boundScene = scene ?? NULL_SCENE;
  for (const l of sceneListeners) l(boundScene);
}

export function currentScene(): OfficeScenePort {
  return boundScene;
}

export function onSceneBound(cb: (s: OfficeScenePort) => void): () => void {
  sceneListeners.add(cb);
  return () => sceneListeners.delete(cb);
}
