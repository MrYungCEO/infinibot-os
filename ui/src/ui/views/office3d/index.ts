/**
 * Agent Office 3D — public entry (lazy chunk: pulls in three.js).
 *
 *   import { mountOffice3D, registerFurniture } from "./views/office3d";
 */
export { mountOffice3D, OfficeScene, type OfficeSceneOptions, type FrameInfo } from "./office-scene";
export { registerFurniture, aliasFurniture, furnitureTypes, hasFurniture, buildFurniture, type FurnitureBuilder, type FurnitureBuildContext } from "./furniture/registry";
export { registerBuiltinFurniture, ENGINE_FURNITURE_TYPES } from "./furniture/index";
export { classicAgencyLayout } from "./default-layout";
export { bindOfficeAgents, type OfficeAgentData, type OfficeStatus } from "./agent-binding";
export { Office3DView, OFFICE_EVENT } from "./office-3d-view";
export * from "./types";
