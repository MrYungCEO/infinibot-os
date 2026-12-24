/** The live "wall-screen" furniture builder (replaces the engine's static dashboard). Node-safe. */
import * as THREE from "three";
import { registerBuiltinFurniture } from "../furniture/index";
import { registerFurniture, type FurnitureBuildContext } from "../furniture/registry";
import { propMaterial } from "../materials";

export const SCREEN_W = 2.6;
export const SCREEN_H = 1.4625; // 16:9
export const SCREEN_Y = 1.75;

// ── furniture builder (replaces the engine's static-dashboard "wall-screen") ──

let placeholderMat: THREE.MeshBasicMaterial | null = null;
function placeholder(): THREE.MeshBasicMaterial {
  placeholderMat ??= new THREE.MeshBasicMaterial({ color: 0x07090e, toneMapped: false });
  return placeholderMat;
}

const geoCache: { frame?: THREE.BoxGeometry; plane?: THREE.PlaneGeometry; glow?: THREE.PlaneGeometry } = {};

function wallScreenBuilder(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  geoCache.frame ??= Object.assign(new THREE.BoxGeometry(SCREEN_W + 0.08, SCREEN_H + 0.08, 0.06), {});
  geoCache.plane ??= new THREE.PlaneGeometry(SCREEN_W, SCREEN_H);
  geoCache.glow ??= new THREE.PlaneGeometry(SCREEN_W + 0.14, SCREEN_H + 0.14);
  geoCache.frame.userData.shared = true;
  geoCache.plane.userData.shared = true;
  geoCache.glow.userData.shared = true;
  const frame = new THREE.Mesh(geoCache.frame, propMaterial("plastic-black"));
  frame.position.set(0, SCREEN_Y, 0);
  frame.castShadow = false;
  g.add(frame);
  const scr = new THREE.Mesh(geoCache.plane, placeholder());
  scr.position.set(0, SCREEN_Y, 0.032);
  scr.userData.dynamic = true;
  scr.userData.screen = true;
  scr.userData.wallScreen = { id: ctx.item.id, roomId: ctx.room?.id ?? "" };
  scr.name = `wall-screen:${ctx.item.id}`;
  g.add(scr);
  // Hover glow (behind the panel, additive gold) — hidden until hovered.
  const glow = new THREE.Mesh(geoCache.glow, new THREE.MeshBasicMaterial({ color: 0xe3c165, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
  glow.position.set(0, SCREEN_Y, 0.031);
  glow.userData.dynamic = true;
  glow.userData.wallScreenGlow = ctx.item.id;
  glow.userData.ownMaterial = true;
  glow.visible = false;
  g.add(glow);
  if ((ctx.item as { stand?: boolean }).stand) {
    // Freestanding LED board: two brushed posts + feet (open-air pavilions).
    const post = propMaterial("plastic-black");
    for (const sx of [-SCREEN_W / 2 + 0.25, SCREEN_W / 2 - 0.25]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.07, SCREEN_Y, 0.07), post);
      leg.position.set(sx, SCREEN_Y / 2, -0.06);
      g.add(leg);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.04, 0.7), post);
      foot.position.set(sx, 0.02, -0.06);
      g.add(foot);
    }
  } else g.userData.blocks = false;
  g.userData.light = { color: 0x9fc8ff, intensity: 0.5, distance: 5, y: SCREEN_Y, z: 0.6 };
  return g;
}

/** Register the live wall-screen builder (after the engine builtins, so it wins). Idempotent. */
export function registerWallScreenFurniture(): void {
  registerBuiltinFurniture();
  registerFurniture("wall-screen", wallScreenBuilder);
}

