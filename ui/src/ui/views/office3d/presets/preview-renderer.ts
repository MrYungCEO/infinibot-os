/**
 * preview-renderer.ts — a self-contained three.js renderer for OfficeLayouts.
 *
 * Used for preset thumbnails, the verification harness, and as the editor's
 * fallback viewport until branch A's engine is bound through scene-port. It
 * implements the OfficeScenePort surface so the editor can drive it the same
 * way it drives the real engine.
 */
import * as THREE from "three";
import { detailTexture, paintSurfaces } from "../native/patterns";
import { shared } from "../native/shaders";
import type { AgentSkin, LightingMode, OfficeLayout, OfficeRoom } from "../types";
import { getFurnitureBuilder, type OfficeScenePort } from "../editor/scene-port";
import type { OfficeRoomExt } from "./dsl";
import { registerPresetFurniture } from "./furniture";
import { layoutBounds } from "./index";
import { M, at, cyl, finish, grp, rbox, sphere, std, surfaceMaterial } from "./three-kit";

const WALL_H = 2.9;
const WALL_T = 0.14;

interface LightRig {
  hemi: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  ambient: THREE.AmbientLight;
}

const LIGHTING: Record<LightingMode, { sky: string; ground: string; hemi: number; sun: number; sunColor: string; sunPos: [number, number, number]; fog: string; exposure: number; ceiling: number }> = {
  day: { sky: "#9cc8ef", ground: "#6f7f5a", hemi: 1.1, sun: 2.6, sunColor: "#fff4e0", sunPos: [-30, 60, 25], fog: "#b9d6ef", exposure: 1.0, ceiling: 0 },
  sunset: { sky: "#f0a46a", ground: "#4a3a3a", hemi: 0.65, sun: 2.2, sunColor: "#ffb06a", sunPos: [-60, 22, 30], fog: "#d88a62", exposure: 1.05, ceiling: 0.6 },
  night: { sky: "#0b1022", ground: "#1a1a28", hemi: 0.5, sun: 0.6, sunColor: "#8aa2ff", sunPos: [30, 50, -20], fog: "#0b1022", exposure: 1.3, ceiling: 1.0 },
};

function nameSprite(text: string, color: string): THREE.Sprite | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "rgba(10,10,14,0.78)";
  ctx.beginPath();
  ctx.roundRect(4, 8, 248, 48, 24);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(30, 32, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#f5efe2";
  ctx.font = "600 26px Inter, system-ui, sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillText(text.slice(0, 14), 48, 33);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(1.6, 0.4, 1);
  s.renderOrder = 10;
  return s;
}

/** Stylised agent figure: outfit body, head, hair, accessory. */
export function buildAgentFigure(skin: AgentSkin): THREE.Group {
  const body = std(`agentBody:${skin.bodyColor}:${skin.outfit}`, {
    color: skin.bodyColor,
    roughness: skin.outfit === "suit" ? 0.45 : 0.85,
  });
  const skinMat = std("agentSkin", { color: "#e8b98f", roughness: 0.6 });
  const hairMat = std(`agentHair:${skin.hair ?? "#2b1a10"}`, { color: skin.hair ?? "#2b1a10", roughness: 0.7 });
  const g = grp();
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.45, 6, 14), body);
  torso.position.y = 0.95;
  const hips = at(rbox(0.36, 0.2, 0.24, std("agentPants", { color: skin.outfit === "suit" ? "#15161a" : "#2a3340", roughness: 0.8 }), 0.06), 0, 0.62, 0);
  const legs = grp(at(cyl(0.07, 0.06, 0.55, hips.material as THREE.Material, 10), -0.09, 0.3, 0), at(cyl(0.07, 0.06, 0.55, hips.material as THREE.Material, 10), 0.09, 0.3, 0));
  const shoes = grp(at(rbox(0.11, 0.07, 0.22, M.ebony(), 0.03), -0.09, 0.035, 0.04), at(rbox(0.11, 0.07, 0.22, M.ebony(), 0.03), 0.09, 0.035, 0.04));
  const arms = grp(at(new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.42, 4, 8), body), -0.27, 0.95, 0, 0, 0, 0.12), at(new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.42, 4, 8), body), 0.27, 0.95, 0, 0, 0, -0.12));
  const head = at(sphere(0.16, skinMat, 20), 0, 1.5, 0);
  const hair = at(new THREE.Mesh(new THREE.SphereGeometry(0.17, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hairMat), 0, 1.53, -0.01);
  g.add(torso, hips, legs, shoes, arms, head, hair);
  if (skin.outfit === "suit") {
    g.add(at(rbox(0.06, 0.32, 0.02, std("tie", { color: "#7a1416", roughness: 0.5 }), 0.01), 0, 1.02, 0.19));
    g.add(at(rbox(0.16, 0.08, 0.02, std("shirt", { color: "#f4f1ea", roughness: 0.7 }), 0.01), 0, 1.2, 0.18));
  } else if (skin.outfit === "hoodie") {
    g.add(at(new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.05, 8, 20, Math.PI), body), 0, 1.33, -0.05, 0, Math.PI / 2));
  } else if (skin.outfit === "lab") {
    g.add(at(new THREE.Mesh(new THREE.CapsuleGeometry(0.215, 0.5, 6, 14), std("labcoat", { color: "#f7f7f5", roughness: 0.8 })), 0, 0.88, 0));
  } else if (skin.outfit === "robe") {
    g.add(at(new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.9, 16, 1, true), body), 0, 0.5, 0));
  }
  switch (skin.accessory) {
    case "glasses":
      g.add(at(rbox(0.24, 0.05, 0.03, M.blackMetal(), 0.01), 0, 1.53, 0.15));
      break;
    case "headset":
      g.add(at(new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.018, 8, 20, Math.PI), M.graphite()), 0, 1.52, 0), at(sphere(0.05, M.graphite(), 10), 0.17, 1.48, 0), at(sphere(0.05, M.graphite(), 10), -0.17, 1.48, 0));
      break;
    case "cap":
      g.add(at(new THREE.Mesh(new THREE.SphereGeometry(0.175, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), body), 0, 1.56, 0), at(rbox(0.2, 0.02, 0.16, body, 0.01), 0, 1.58, 0.18));
      break;
    case "chain":
      g.add(at(new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.015, 6, 24), M.gold()), 0, 1.2, 0.08, 0, Math.PI / 2.4));
      break;
    case "watch":
      g.add(at(cyl(0.04, 0.04, 0.03, M.gold(), 12), 0.31, 0.72, 0.02, 0, 0, Math.PI / 2));
      break;
  }
  return finish(g, `agent:${skin.agentId}`) as THREE.Group;
}

const ghosts = new Map<string, THREE.Material>();
/** Roofs are drawn as a faint ghost in the overhead dollhouse view so interiors stay visible. */
function ghostOf(m: THREE.Material): THREE.Material {
  let g = ghosts.get(m.uuid);
  if (!g) {
    g = m.clone();
    g.transparent = true;
    g.opacity = 0.22;
    g.depthWrite = false;
    ghosts.set(m.uuid, g);
  }
  return g;
}

function seatsIn(room: OfficeRoom): Array<{ x: number; z: number; rot: number }> {
  const seats = room.furniture
    .filter((f) => /chair|stool|recliner|cushion/.test(f.type))
    .map((f) => ({ x: f.x, z: f.z, rot: f.rot + Math.PI }));
  if (!seats.length) seats.push({ x: room.w / 2, z: room.d / 2, rot: 0 }, { x: room.w / 2 + 1, z: room.d / 2, rot: 0 });
  return seats;
}

export interface PreviewRenderer extends OfficeScenePort {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  render(): void;
  resize(w: number, h: number): void;
  setView(v: { azimuth?: number; elevation?: number; zoom?: number }): void;
  setSelection(roomId: string | null): void;
  dispose(): void;
}

export function createPreviewRenderer(canvas: HTMLCanvasElement, opts: { preserveDrawingBuffer?: boolean } = {}): PreviewRenderer {
  registerPresetFurniture();
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: opts.preserveDrawingBuffer ?? true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  shared.uDetail.value = detailTexture();
  paintSurfaces(renderer);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 600);
  const rig: LightRig = {
    hemi: new THREE.HemisphereLight("#ffffff", "#444444", 1),
    sun: new THREE.DirectionalLight("#ffffff", 2),
    ambient: new THREE.AmbientLight("#ffffff", 0.15),
  };
  rig.sun.castShadow = true;
  rig.sun.shadow.mapSize.set(2048, 2048);
  rig.sun.shadow.bias = -0.0004;
  rig.sun.shadow.normalBias = 0.03;
  scene.add(rig.hemi, rig.sun, rig.sun.target, rig.ambient);

  let world = new THREE.Group();
  scene.add(world);
  let layout: OfficeLayout | null = null;
  let lighting: LightingMode = "night";
  let view = { azimuth: -0.72, elevation: 0.82, zoom: 1 };
  let focus: { x: number; z: number; size: number } | null = null;
  const roomFloors = new Map<string, THREE.Mesh>();
  const agentNodes = new Map<string, THREE.Object3D>();
  const furnitureNodes = new Map<string, THREE.Object3D>();
  let selection: THREE.Mesh | null = null;
  const roomCbs = new Set<(id: string) => void>();
  const agentCbs = new Set<(id: string) => void>();
  const furnCbs = new Set<(id: string, roomId?: string) => void>();

  function buildExterior(l: OfficeLayout, b: ReturnType<typeof layoutBounds>): THREE.Group {
    const g = grp();
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const size = Math.max(b.maxX - b.minX, b.maxZ - b.minZ) + 160;
    const groundKey = l.exterior === "city" ? "polished-concrete" : l.exterior === "ocean" ? "tile" : l.exterior === "none" ? "#101014" : "grass";
    const ground = at(new THREE.Mesh(new THREE.PlaneGeometry(size, size), l.exterior === "city" ? std("asphalt", { color: "#2a2b2e", roughness: 0.9 }) : surfaceMaterial(groundKey, 40)), cx, -0.06, cz, 0, -Math.PI / 2);
    ground.receiveShadow = true;
    g.add(ground);
    // plinth / foundation under the building
    g.add(at(rbox(b.maxX - b.minX + 1.2, 0.3, b.maxZ - b.minZ + 1.2, M.stone(), 0.05), cx, -0.2, cz));
    if (l.exterior === "ocean" || l.exterior === "jungle") {
      const water = at(new THREE.Mesh(new THREE.PlaneGeometry(size, size * 0.6), std("oceanFar", { color: lighting === "night" ? "#0b2236" : "#1f8fb0", roughness: 0.08, metalness: 0.3 })), cx, -0.08, b.maxZ + 18 + size * 0.3, 0, -Math.PI / 2);
      g.add(water);
      const sand = at(new THREE.Mesh(new THREE.PlaneGeometry(size, 14), std("sand", { color: "#e3cf9f", roughness: 1 })), cx, -0.07, b.maxZ + 11, 0, -Math.PI / 2);
      g.add(sand);
    }
    if (l.exterior === "jungle" || l.exterior === "grass") {
      const palm = getFurnitureBuilder(l.exterior === "jungle" ? "palm" : "topiary");
      const bush = getFurnitureBuilder(l.exterior === "jungle" ? "banana-plant" : "hedge");
      let k = 0;
      for (let x = b.minX - 6; x <= b.maxX + 6; x += 5) {
        for (const z of [b.minZ - 5, b.minZ - 10]) {
          const t = (k++ % 2 ? bush : palm)?.({ item: { id: `ext${k}`, type: "palm", x: 0, z: 0, rot: k }, lighting });
          if (t) g.add(at(t, x + (k % 3), 0, z, k));
        }
      }
      for (let z = b.minZ; z <= b.maxZ; z += 6) {
        for (const x of [b.minX - 5, b.maxX + 5]) {
          const t = (k++ % 2 ? bush : palm)?.({ item: { id: `ext${k}`, type: "palm", x: 0, z: 0, rot: k }, lighting });
          if (t) g.add(at(t, x, 0, z + (k % 2), k));
        }
      }
    }
    if (l.exterior === "city") {
      // street + sidewalks + a ring of towers
      g.add(at(new THREE.Mesh(new THREE.PlaneGeometry(size, 8), std("road", { color: "#1b1c1f", roughness: 0.85 })), cx, -0.05, b.maxZ + 7, 0, -Math.PI / 2));
      for (let x = b.minX - 40; x < b.maxX + 40; x += 4) g.add(at(rbox(2, 0.02, 0.18, std("laneMark", { color: "#e6d27a", emissive: "#6a5a20", emissiveIntensity: lighting === "night" ? 0.6 : 0 }), 0.01), x, -0.03, b.maxZ + 7));
      const sky = getFurnitureBuilder("skyline-backdrop");
      if (sky) {
        g.add(at(sky({ item: { id: "ext-sky-n", type: "skyline-backdrop", x: 0, z: 0, rot: 0 }, lighting }), cx, 0, b.minZ - 6));
        g.add(at(sky({ item: { id: "ext-sky-w", type: "skyline-backdrop", x: 0, z: 0, rot: 0 }, lighting }), b.minX - 6, 0, cz, Math.PI / 2));
      }
      const lamp = getFurnitureBuilder("floor-lamp");
      if (lamp) for (let x = b.minX; x <= b.maxX; x += 8) g.add(at(lamp({ item: { id: "sl", type: "floor-lamp", x: 0, z: 0, rot: 0, scale: 2 }, lighting }), x, 0, b.maxZ + 3.5));
    }
    return g;
  }

  function buildRoom(r: OfficeRoomExt): THREE.Group {
    const g = grp();
    g.position.set(r.x, 0, r.z);
    const floorMat = surfaceMaterial(r.floor, 1);
    const floorGeo = new THREE.BoxGeometry(r.w, 0.1, r.d);
    // UVs in metres so procedural textures tile at a real-world scale
    const uv = floorGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * r.w) / 4, (uv.getY(i) * r.d) / 4);
    const floor = at(new THREE.Mesh(floorGeo, floorMat), r.w / 2, -0.05, r.d / 2);
    floor.receiveShadow = true;
    floor.userData.roomId = r.id;
    roomFloors.set(r.id, floor);
    g.add(floor);
    const wallMat = surfaceMaterial(r.wall, 1);
    const sides: Array<[number, number, number, number, number]> = [
      [r.w / 2, 0, r.w, WALL_T, 0],
      [r.w / 2, r.d, r.w, WALL_T, 1],
      [0, r.d / 2, WALL_T, r.d, 2],
      [r.w, r.d / 2, WALL_T, r.d, 3],
    ];
    for (const [x, z, w, d, side] of sides) {
      // Dollhouse cut-away: the two camera-facing walls (+z, +x) are knee-height.
      const near = side === 1 || side === 2;
      if (r.openAir) {
        g.add(at(rbox(w, 0.12, d, M.teak(), 0.02), x, 0.06, z));
        continue;
      }
      if (r.glassWalls) {
        const h = near ? 1.0 : WALL_H;
        g.add(at(rbox(w, h, d * 0.35, M.glass(), 0.005), x, h / 2, z));
        const n = Math.max(2, Math.round(Math.max(w, d) / 1.6));
        for (let i = 0; i <= n; i++) {
          const t = i / n;
          const px = w > d ? x - w / 2 + w * t : x;
          const pz = w > d ? z : z - d / 2 + d * t;
          g.add(at(rbox(0.06, h, 0.06, M.blackMetal(), 0.01), px, h / 2, pz));
        }
        g.add(at(rbox(w + 0.02, 0.06, d * 0.6, M.blackMetal(), 0.01), x, h, z));
        continue;
      }
      const h = near ? 0.9 : WALL_H;
      const wall = at(rbox(w, h, d, wallMat, 0.01), x, h / 2, z);
      g.add(wall);
      g.add(at(rbox(w + 0.01, 0.1, d + 0.03, M.walnut(), 0.01), x, 0.05, z));
      if (!near) g.add(at(rbox(w + 0.01, 0.06, d + 0.05, M.whiteLacquer(), 0.01), x, h - 0.03, z));
    }
    // ceiling glow strips for night/sunset
    if (LIGHTING[lighting].ceiling > 0 && !r.openAir) {
      const pl = new THREE.PointLight("#ffd9a0", (6 + r.w * r.d * 0.12) * LIGHTING[lighting].ceiling, Math.max(r.w, r.d) * 1.3, 1.6);
      pl.position.set(r.w / 2, WALL_H - 0.3, r.d / 2);
      g.add(pl);
    }
    for (const f of r.furniture) {
      const b = getFurnitureBuilder(f.type);
      if (!b) continue;
      const o = b({ item: f, room: r, lighting });
      o.position.set(f.x, 0, f.z);
      o.rotation.y = f.rot;
      const s = f.scale ?? 1;
      o.scale.setScalar(s);
      o.traverse((c) => {
        const m = c as THREE.Mesh;
        if (m.isMesh && m.userData.cutaway) {
          m.material = ghostOf(m.material as THREE.Material);
          m.castShadow = false;
        }
      });
      o.userData.furnitureId = f.id;
      o.userData.roomId = r.id;
      furnitureNodes.set(f.id, o);
      g.add(o);
    }
    const skins = new Map((layout?.agents ?? []).map((a) => [a.agentId, a]));
    const seats = seatsIn(r);
    r.assignedAgentIds.forEach((id, i) => {
      const skin = skins.get(id) ?? { agentId: id, bodyColor: "#c9a24a", outfit: "casual" as const };
      const fig = buildAgentFigure(skin);
      const seat = seats[i % seats.length];
      const ring = Math.floor(i / seats.length);
      fig.position.set(seat.x + ring * 0.6, 0, seat.z + ring * 0.3);
      fig.rotation.y = seat.rot;
      fig.userData.agentId = id;
      const label = nameSprite(skin.displayName ?? id, skin.bodyColor);
      if (label) {
        label.position.set(0, 2.05, 0);
        fig.add(label);
      }
      agentNodes.set(id, fig);
      g.add(fig);
    });
    return g;
  }

  function applyLighting(): void {
    const L = LIGHTING[lighting];
    scene.background = new THREE.Color(L.sky);
    scene.fog = new THREE.Fog(L.fog, 80, 260);
    rig.hemi.color.set(L.sky);
    rig.hemi.groundColor.set(L.ground);
    rig.hemi.intensity = L.hemi;
    rig.sun.color.set(L.sunColor);
    rig.sun.intensity = L.sun;
    rig.ambient.intensity = lighting === "night" ? 0.45 : 0.15;
    renderer.toneMappingExposure = L.exposure;
  }

  function rebuild(): void {
    scene.remove(world);
    world.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry?.dispose();
    });
    world = new THREE.Group();
    roomFloors.clear();
    agentNodes.clear();
    furnitureNodes.clear();
    selection = null;
    scene.add(world);
    if (!layout) return;
    applyLighting();
    const b = layoutBounds(layout);
    world.add(buildExterior(layout, b));
    for (const r of layout.rooms) world.add(buildRoom(r as OfficeRoomExt));
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const span = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
    const [sx, sy, sz] = LIGHTING[lighting].sunPos;
    rig.sun.position.set(cx + sx, sy, cz + sz);
    rig.sun.target.position.set(cx, 0, cz);
    const sc = rig.sun.shadow.camera;
    sc.left = sc.bottom = -span * 0.8;
    sc.right = sc.top = span * 0.8;
    sc.near = 1;
    sc.far = 200;
    sc.updateProjectionMatrix();
    placeCamera();
  }

  function placeCamera(): void {
    if (!layout) return;
    const b = layoutBounds(layout);
    const target = focus ?? { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2, size: Math.max(b.maxX - b.minX, (b.maxZ - b.minZ) * camera.aspect * 0.8) };
    const dist = (target.size * 0.6) / view.zoom / Math.tan((camera.fov * Math.PI) / 360) / Math.max(0.9, camera.aspect * 0.75);
    const az = view.azimuth;
    const el = view.elevation;
    camera.position.set(target.x + Math.sin(az) * Math.cos(el) * dist, Math.sin(el) * dist, target.z + Math.cos(az) * Math.cos(el) * dist);
    camera.lookAt(target.x, 0, target.z);
  }

  const raycaster = new THREE.Raycaster();
  function pick(ev: PointerEvent): void {
    const rect = canvas.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1), camera);
    const hits = raycaster.intersectObjects(world.children, true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o) {
        if (o.userData.agentId) return agentCbs.forEach((cb) => cb(o!.userData.agentId));
        if (o.userData.furnitureId) return furnCbs.forEach((cb) => cb(o!.userData.furnitureId, o!.userData.roomId));
        if (o.userData.roomId) return roomCbs.forEach((cb) => cb(o!.userData.roomId));
        o = o.parent;
      }
    }
  }
  canvas.addEventListener("pointerdown", pick);

  const sub = <T>(set: Set<T>, cb: T) => {
    set.add(cb);
    return () => set.delete(cb);
  };

  const api: PreviewRenderer = {
    renderer,
    scene,
    camera,
    setLayout(l) {
      layout = l;
      lighting = l.lighting;
      rebuild();
      api.render();
    },
    setLighting(m) {
      lighting = m;
      if (layout) layout = { ...layout, lighting: m };
      rebuild();
      api.render();
    },
    focusRoom(id) {
      const r = layout?.rooms.find((x) => x.id === id);
      focus = r ? { x: r.x + r.w / 2, z: r.z + r.d / 2, size: Math.max(r.w, r.d) * 1.4 } : null;
      placeCamera();
      api.setSelection(id);
    },
    focusAgent(id) {
      const n = agentNodes.get(id);
      if (!n) return;
      const p = new THREE.Vector3();
      n.getWorldPosition(p);
      focus = { x: p.x, z: p.z, size: 6 };
      placeCamera();
      api.render();
    },
    screenshot() {
      api.render();
      return canvas.toDataURL("image/jpeg", 0.9);
    },
    getRoomAt(x, z) {
      return layout?.rooms.find((r) => x >= r.x && x <= r.x + r.w && z >= r.z && z <= r.z + r.d)?.id ?? null;
    },
    onRoomClick: (cb) => sub(roomCbs, cb),
    onAgentClick: (cb) => sub(agentCbs, cb),
    onFurnitureClick: (cb) => sub(furnCbs, cb),
    render() {
      renderer.render(scene, camera);
    },
    resize(w, h) {
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      placeCamera();
      api.render();
    },
    setView(v) {
      view = { ...view, ...v };
      placeCamera();
      api.render();
    },
    setSelection(id) {
      if (selection) selection.parent?.remove(selection);
      selection = null;
      const r = layout?.rooms.find((x) => x.id === id);
      if (r) {
        const edges = new THREE.Mesh(new THREE.BoxGeometry(r.w + 0.1, 0.04, r.d + 0.1), std("selection", { color: "#c9a24a", emissive: "#c9a24a", emissiveIntensity: 0.8, transparent: true, opacity: 0.35, depthWrite: false }));
        edges.position.set(r.x + r.w / 2, 0.03, r.z + r.d / 2);
        selection = edges;
        world.add(edges);
      }
      api.render();
    },
    dispose() {
      canvas.removeEventListener("pointerdown", pick);
      renderer.dispose();
    },
  };
  return api;
}
