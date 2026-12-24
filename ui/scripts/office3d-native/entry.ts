// Native bundle: the 3D agent office (baked scene, touch rig, live binding) shared with <office-3d-view>.
import { registerPresetFurniture } from "../../src/ui/views/office3d/presets/furniture";
import { registerBuiltinFurniture } from "../../src/ui/views/office3d/furniture/index";
import { registerWallScreenFurniture } from "../../src/ui/views/office3d/wall-screens/screen-furniture";

let registered = false;
/** Furniture builders, once, in the web's order (engine → presets → live screens). */
export function registerOffice(): void {
  if (registered) return;
  registered = true;
  registerBuiltinFurniture();
  registerPresetFurniture();
  registerWallScreenFurniture();
}
export { NativeOfficeScene, frameDue } from "../../src/ui/views/office3d/native/scene";
export { OfficeLive, OFFICE_EVENTS, builtInLayout, expandLayout, finishLayout, MAX_OCCUPANTS } from "../../src/ui/views/office3d/native/live";
export { bakeOffice } from "../../src/ui/views/office3d/native/bake";
export { TouchRig } from "../../src/ui/views/office3d/native/rig";
export { fitText, textWidth, decodeBase64, QuadList } from "../../src/ui/views/office3d/native/text";
export { solvePose, newRigPose, ringPulse } from "../../src/ui/views/office3d/avatar-pose";
export { applyPreset, PRESET_IDS } from "../../src/ui/views/office3d/presets/index";
export { PHASE_CSS, PHASE_LABEL, VERDICT_CSS, VERDICT_TEXT, formatElapsed } from "../../src/ui/views/office3d/run-phase";
export { SOURCES } from "../../src/ui/views/office3d/wall-screens/sources";
export { docTiedToAgent } from "../../src/ui/components/mesh-world-3d/pinned-world";
