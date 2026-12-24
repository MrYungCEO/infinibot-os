/** Day / sunset / night light + sky numbers, shared by the web rig and the native baked office. Pure data. */
import type { LightingMode } from "./types";

export interface ModeSpec {
  skyTop: number;
  skyBottom: number;
  fog: number;
  fogDensity: number;
  sun: { color: number; intensity: number; elev: number; azim: number };
  hemi: { sky: number; ground: number; intensity: number };
  env: number;
  interior: number;
  exterior: number;
  exposure: number;
  bloom: number;
  stars: number;
  windowGlow: number;
  /** Overview backdrop (display colours): middle, edges, light around the base. */
  backdrop: { mid: number; edge: number; glow: number };
  /** Linear light for the phone baker: sun, ambient from above / below, one pendant at 1 m. */
  bake: { sun: Rgb; up: Rgb; dn: Rgb; lamp: Rgb };
}
type Rgb = [number, number, number];

/**
 * Three times of day under one warm art direction: morning sun, golden hour and
 * a lamp-lit evening. The sun always stands front-left of the plan, so windows
 * and skylights throw their pattern across the floor towards the viewer.
 */
export const MODES: Record<LightingMode, ModeSpec> = {
  day: {
    skyTop: 0x5c93cf, skyBottom: 0xf3e2c8, fog: 0xe9dcc8, fogDensity: 0.0022,
    sun: { color: 0xffe2b4, intensity: 5.2, elev: 0.7, azim: 2.5 },
    hemi: { sky: 0xffeedb, ground: 0xa87850, intensity: 1.0 },
    env: 0.42, interior: 0.42, exterior: 0, exposure: 0.95, bloom: 0.16, stars: 0, windowGlow: 0.15,
    backdrop: { mid: 0xb08d6c, edge: 0x5a4334, glow: 0xd8b48c },
    bake: { sun: [4.0, 3.15, 2.3], up: [0.78, 0.68, 0.56], dn: [0.42, 0.32, 0.23], lamp: [1.5, 0.86, 0.38] },
  },
  sunset: {
    skyTop: 0x4a3f63, skyBottom: 0xffa562, fog: 0xe0a277, fogDensity: 0.0035,
    sun: { color: 0xff9f4e, intensity: 6, elev: 0.52, azim: 2.5 },
    hemi: { sky: 0xffcf9f, ground: 0x7a4326, intensity: 0.62 },
    env: 0.26, interior: 0.8, exterior: 0.5, exposure: 1.0, bloom: 0.3, stars: 0.1, windowGlow: 0.6,
    backdrop: { mid: 0x804d37, edge: 0x22141a, glow: 0xa8623c },
    bake: { sun: [6.0, 2.45, 0.72], up: [0.36, 0.22, 0.17], dn: [0.22, 0.11, 0.065], lamp: [4.2, 2.2, 0.86] },
  },
  night: {
    skyTop: 0x06070d, skyBottom: 0x1c1620, fog: 0x120d10, fogDensity: 0.004,
    sun: { color: 0xa9bfff, intensity: 1.15, elev: 0.72, azim: 2.5 },
    hemi: { sky: 0xffc894, ground: 0x4a2814, intensity: 0.6 },
    env: 0.28, interior: 1.0, exterior: 1.0, exposure: 1.06, bloom: 0.36, stars: 1, windowGlow: 1,
    backdrop: { mid: 0x5e3828, edge: 0x1a1014, glow: 0x7c4a30 },
    bake: { sun: [0.42, 0.56, 0.98], up: [0.36, 0.25, 0.185], dn: [0.24, 0.14, 0.085], lamp: [7.0, 3.9, 1.7] },
  },
};
