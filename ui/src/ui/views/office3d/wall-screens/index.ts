/** Wall screens — live data on the office walls + full control modals. */
export { attachWallScreens, registerWallScreenFurniture, SourceHub, WallScreens, type WallScreensOptions } from "./manager";
export { planDoorLookup, screenPlacements, setScreenSource, sourceForRoom, wallSpots, withWallScreens } from "./placement";
export { fetchSource, SOURCES, type Rpc, type SourceDef } from "./sources";
export * from "./types";
export { embedUrl, readScreenParam, screenDeepLink, withScreenParam } from "./links";
export { pickScreen } from "./picking";
