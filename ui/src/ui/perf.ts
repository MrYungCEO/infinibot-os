/**
 * Low-power mode — reduce GPU/CPU load on weak devices and while a local LLM
 * needs the GPU's memory.
 *
 * Since the GPU-mode setting (perf/gpu-mode.ts: auto | full | low | none) this
 * is a thin compatibility layer: "low power" means the resolved GPU mode is
 * `low` or `none`. auto still turns it on for weak devices (≤ 4 cores/GB or
 * prefers-reduced-motion) and now also while a local model is resident on the
 * GPU. When active:
 *   - app-branding forces the static `gradient` background (no WebGL effect)
 *   - the terminal matrix background skips its WebGL loop
 *   - low-power.css / gpu-mode.css drop backdrop-filter / animations / layers
 */

import {
  applyGpuModeToDocument,
  getGpuModeState,
  initGpuMode,
  isReducedGpu,
  setGpuModePref,
} from "./perf/gpu-mode";

/** Legacy tri-state view of the GPU-mode preference. */
export function getPerfMode(): "auto" | "on" | "off" {
  const p = getGpuModeState().pref;
  return p === "auto" ? "auto" : p === "full" ? "off" : "on";
}

/** True when the app should run in reduced-effects mode (GPU mode low/none). */
export function isLowPower(): boolean {
  return isReducedGpu();
}

/** Legacy setter: on → low, off → full, auto → auto. */
export function setPerfMode(mode: "auto" | "on" | "off"): void {
  setGpuModePref(mode === "on" ? "low" : mode === "off" ? "full" : "auto");
}

/** Reflect the current state onto <html> (class + data-gpu-mode) and install the GPU governors. */
export function applyLowPowerClass(): void {
  initGpuMode();
  applyGpuModeToDocument();
}

// Manual switch for support/power users (kept for old docs/scripts).
try {
  (window as unknown as { infinibotPerfMode?: typeof setPerfMode }).infinibotPerfMode = setPerfMode;
} catch {
  /* no window */
}

// Resolve + apply the GPU mode and install the WebGL/rAF/media governors as
// soon as this module is first imported (main.ts imports it before any module
// that creates a WebGL context).
try {
  initGpuMode();
} catch {
  /* no DOM (tests / SSR) */
}
