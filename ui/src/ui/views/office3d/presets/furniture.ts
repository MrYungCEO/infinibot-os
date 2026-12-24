/**
 * furniture.ts — registers every preset furniture builder exactly once.
 * Call `registerPresetFurniture()` after binding the engine registry (or
 * before; `bindFurnitureRegistry` replays everything registered so far).
 */
import { COMMON_TYPES, registerCommonFurniture } from "./furniture-common";
import { MANSION_TYPES, registerMansionFurniture } from "./furniture-mansion";
import { PENTHOUSE_TYPES, registerPenthouseFurniture } from "./furniture-penthouse";
import { THAILAND_TYPES, registerThailandFurniture } from "./furniture-thailand";
import { WALLSTREET_TYPES, registerWallStreetFurniture } from "./furniture-wallstreet";

let done = false;

export function registerPresetFurniture(): void {
  if (done) return;
  done = true;
  registerWallStreetFurniture();
  registerMansionFurniture();
  registerPenthouseFurniture();
  registerThailandFurniture();
  registerCommonFurniture();
}

export const PRESET_FURNITURE_TYPES: readonly string[] = [
  ...COMMON_TYPES,
  ...WALLSTREET_TYPES,
  ...MANSION_TYPES,
  ...PENTHOUSE_TYPES,
  ...THAILAND_TYPES,
];
