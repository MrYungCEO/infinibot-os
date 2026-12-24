/** Built-in furniture catalogue. Import once; idempotent. */
import { registerDecorFurniture } from "./decor";
import { registerLoungeFurniture } from "./lounge";
import { registerOfficeFurniture } from "./office";
import { furnitureTypes } from "./registry";

let done = false;
/** Types the engine provides itself (branch B's scene-port uses this to skip its fallbacks). */
export let ENGINE_FURNITURE_TYPES: string[] = [];

export function registerBuiltinFurniture(): string[] {
  if (!done) {
    registerOfficeFurniture();
    registerLoungeFurniture();
    registerDecorFurniture();
    ENGINE_FURNITURE_TYPES = furnitureTypes();
    done = true;
  }
  return ENGINE_FURNITURE_TYPES;
}

export * from "./registry";
export { setSeats, type SeatSpec } from "./office";
