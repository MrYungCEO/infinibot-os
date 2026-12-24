/**
 * furniture-penthouse.ts — high-rise penthouse pieces: night skyline backdrop
 * (towers with lit windows, extends outward behind its anchor), sunken lounge,
 * fire pit, gold pendants, glass balustrade, floating black desk, sculpture,
 * outdoor sofa, lit wine wall, telescope, hot tub.
 */
import * as THREE from "three";
import { registerFurniture, type FurnitureBuildContext } from "../editor/scene-port";
import { cushion, monitor } from "./furniture-common";
import {
  M,
  at,
  cyl,
  finish,
  grp,
  lathe,
  pointGlow,
  rbox,
  sphere,
  std,
  textTexture,
  tinted,
  torus,
  wantsLights,
} from "./three-kit";

function windowTexture(seed: number, lit: boolean): THREE.Texture | null {
  return textTexture(`tower:${seed}:${lit}`, 64, 256, (ctx, w, h) => {
    ctx.fillStyle = lit ? "#0b1220" : "#5a6676";
    ctx.fillRect(0, 0, w, h);
    let s = seed * 9301 + 49297;
    const rnd = () => {
      s = (s * 9301 + 49297) % 233280;
      return s / 233280;
    };
    for (let y = 4; y < h; y += 8) {
      for (let x = 3; x < w; x += 7) {
        const on = rnd() > (lit ? 0.45 : 0.9);
        ctx.fillStyle = on ? (rnd() > 0.7 ? "#ffd58a" : "#fff1c9") : lit ? "#111a2a" : "#7d8a9a";
        ctx.fillRect(x, y, 4, 5);
      }
    }
  });
}

function skylineBackdrop({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const night = lighting !== "day";
  const g = grp();
  // Towers stand BEHIND the anchor (negative local z), 6–40 m away, so the
  // backdrop reads as a distant city through the glass.
  let seed = 11;
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 9; i++) {
      seed = (seed * 31 + 7) % 997;
      const w = 2 + (seed % 5) * 0.6;
      const h = 8 + ((seed * 7) % 26) + row * 6;
      const tex = windowTexture(seed % 6, night);
      const m = std(`tower:${seed % 6}:${night}`, {
        color: night ? "#0f1622" : "#8b97a6",
        emissive: night ? "#ffffff" : "#000000",
        emissiveMap: night ? tex : null,
        emissiveIntensity: night ? 0.9 : 0,
        map: night ? null : tex,
        roughness: 0.3,
        metalness: 0.6,
      });
      const tower = at(rbox(w, h, w, m, 0.05), -14 + i * 3.4 + (row % 2) * 1.6, h / 2 - 6, -8 - row * 12);
      g.add(tower);
      if (seed % 4 === 0) g.add(at(cyl(0.05, 0.05, 3, M.blackMetal(), 6), tower.position.x, h - 6 + 1.5, tower.position.z));
      if (seed % 4 === 0 && night) g.add(at(sphere(0.18, std("beacon", { color: "#ff2d2d", emissive: "#ff2d2d", emissiveIntensity: 3 }), 8), tower.position.x, h - 6 + 3.05, tower.position.z));
    }
  }
  // haze card
  const haze = at(new THREE.Mesh(new THREE.PlaneGeometry(40, 10), std(`haze:${night}`, { color: night ? "#1b1030" : "#c9d6e6", transparent: true, opacity: 0.35, emissive: night ? "#3a1f5c" : "#000000", emissiveIntensity: 0.4, depthWrite: false })), 0, -1, -40);
  g.add(haze);
  void item;
  // Kept out of the merged room mesh: the scene hides it when it would stand between the viewer and the office.
  g.userData.dynamic = true;
  g.userData.backdrop = true;
  return finish(g, "skyline-backdrop");
}

function sunkenLounge({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const fab = tinted(M.boucle(), item.color);
  const g = grp();
  // stepped black-marble rim + recessed floor (drawn just above room floor so it never z-fights)
  g.add(at(rbox(6.0, 0.04, 5.0, M.blackMarble(), 0.01), 0, 0.02, 0));
  g.add(at(rbox(5.2, 0.02, 4.2, std("pitCarpet", { color: "#3a3631", roughness: 1 }), 0.005), 0, 0.045, 0));
  for (const [w, d, x, z] of [
    [6, 0.4, 0, -2.3],
    [6, 0.4, 0, 2.3],
    [0.4, 4.2, -2.8, 0],
    [0.4, 4.2, 2.8, 0],
  ] as const) {
    g.add(at(rbox(w, 0.12, d, M.blackMarble(), 0.01), x, 0.06, z));
  }
  const gold = at(rbox(5.3, 0.02, 0.03, M.gold(), 0.005), 0, 0.125, -2.1);
  g.add(gold);
  // U-shaped built-in sofa
  const segs: Array<[number, number, number, number, number]> = [
    [4.6, 0.85, 0, -1.7, 0],
    [0.85, 3.0, -2.15, 0.1, 0],
    [0.85, 3.0, 2.15, 0.1, 0],
  ];
  for (const [w, d, x, z] of segs) {
    g.add(at(rbox(w, 0.38, d, fab, 0.08), x, 0.24, z));
  }
  g.add(at(rbox(4.6, 0.45, 0.22, fab, 0.1), 0, 0.62, -2.05));
  g.add(at(rbox(0.22, 0.45, 3.0, fab, 0.1), -2.5, 0.62, 0.1));
  g.add(at(rbox(0.22, 0.45, 3.0, fab, 0.1), 2.5, 0.62, 0.1));
  const cols = [M.cushionSaffron(), M.velvetNavy(), M.blackLeather()];
  for (let i = 0; i < 6; i++) g.add(at(cushion(0.45, 0.4, 0.12, cols[i % 3]), -1.8 + i * 0.72, 0.62, -1.85, 0, -0.2));
  // round brass-rim table
  g.add(at(cyl(0.9, 0.9, 0.06, M.blackMarble(), 40), 0, 0.42, 0.2));
  g.add(at(torus(0.9, 0.02, M.gold()), 0, 0.42, 0.2, 0, Math.PI / 2));
  g.add(at(cyl(0.3, 0.4, 0.38, M.gold(), 24), 0, 0.2, 0.2));
  g.add(at(lathe([[0, 0], [0.08, 0], [0.12, 0.15], [0.03, 0.32], [0.05, 0.34], [0, 0.34]], M.ceramicWhite(), 16), 0.3, 0.45, 0.1));
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffcf88", 2.5, 6), 0, 1.4, 0));
  return finish(g, "sunken-lounge");
}

function firePit({ lighting }: FurnitureBuildContext): THREE.Object3D {
  const bowl = lathe([[0, 0.2], [0.85, 0.2], [0.9, 0.45], [0.82, 0.45], [0.78, 0.3], [0, 0.3]], std("corten", { color: "#5a3424", roughness: 0.9, metalness: 0.3 }), 40);
  const plinth = at(cyl(0.7, 0.75, 0.2, M.blackMarble(), 32), 0, 0.1, 0);
  const glass = grp();
  for (let i = 0; i < 40; i++) {
    const a = i * 2.4;
    const r = 0.1 + (i % 7) * 0.09;
    glass.add(at(new THREE.Mesh(new THREE.IcosahedronGeometry(0.05), std("fireGlass", { color: "#1f2937", roughness: 0.1, metalness: 0.4 })), Math.cos(a) * r, 0.34, Math.sin(a) * r));
  }
  const flames = grp();
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const f = at(new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.5 + (i % 3) * 0.2, 10), M.fire()), Math.cos(a) * 0.3, 0.6, Math.sin(a) * 0.3);
    flames.add(f);
  }
  flames.add(at(new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.9, 12), M.fire()), 0, 0.75, 0));
  flames.onBeforeRender = () => {
    const t = performance.now() / 180;
    flames.children.forEach((c, i) => (c.scale.y = 0.85 + Math.sin(t + i) * 0.15));
  };
  const g = grp(plinth, bowl, glass, flames);
  if (wantsLights(lighting)) g.add(at(pointGlow("#ff7a2a", 5, 7), 0, 1.0, 0));
  return finish(g, "fire-pit");
}

function goldPendant({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const metal = tinted(M.gold(), item.color);
  const cord = at(cyl(0.004, 0.004, 1.2, M.blackMetal(), 4), 0, 2.9, 0);
  const shade = at(lathe([[0, 0.3], [0.08, 0.28], [0.24, 0.05], [0.28, 0], [0.26, 0], [0.05, 0.26], [0, 0.27]], metal, 32), 0, 2.0, 0);
  const bulb = at(sphere(0.07, M.warmGlow(), 12), 0, 2.02, 0);
  const g = grp(cord, shade, bulb);
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffd59a", 1.6, 4), 0, 1.9, 0));
  return finish(g, "gold-pendant");
}

function glassRailing(): THREE.Object3D {
  const g = grp(at(rbox(6.0, 1.05, 0.03, M.glass(), 0.005), 0, 0.55, 0), at(rbox(6.04, 0.05, 0.08, M.gold(), 0.01), 0, 1.1, 0), at(rbox(6.04, 0.06, 0.1, M.blackMetal(), 0.01), 0, 0.03, 0));
  for (const x of [-2.9, -1, 1, 2.9]) g.add(at(rbox(0.06, 0.16, 0.12, M.chrome(), 0.01), x, 0.12, 0));
  return finish(g, "glass-railing");
}

function minimalDesk({ item }: FurnitureBuildContext): THREE.Object3D {
  const black = tinted(std("blackLacquer", { color: "#0c0c0e", roughness: 0.15, metalness: 0.2 }), item.color);
  const top = at(rbox(2.0, 0.05, 0.9, black, 0.012), 0, 0.75, 0);
  const slab = at(rbox(0.06, 0.75, 0.86, black, 0.01), -0.97, 0.375, 0);
  const gold = at(rbox(0.04, 0.72, 0.04, M.gold(), 0.01), 0.9, 0.36, 0.38);
  const edge = at(rbox(2.0, 0.008, 0.012, M.gold(), 0.003), 0, 0.77, 0.45);
  const mon = at(monitor(0.8, 0.45, "dash"), 0.1, 1.12, -0.25);
  const tray = at(rbox(0.3, 0.02, 0.2, M.blackLeather(), 0.005), -0.6, 0.785, 0.15);
  const objet = at(sphere(0.07, M.gold(), 20), 0.7, 0.85, -0.2);
  return finish(grp(top, slab, gold, edge, mon, tray, objet), "minimal-desk");
}

function sculpture({ item }: FurnitureBuildContext): THREE.Object3D {
  const metal = tinted(M.gold(), item.color);
  const plinth = at(rbox(0.55, 0.9, 0.55, M.blackMarble(), 0.01), 0, 0.45, 0);
  const knot = at(new THREE.Mesh(new THREE.TorusKnotGeometry(0.22, 0.06, 120, 14, 2, 3), metal), 0, 1.25, 0, 0.3, 0.2);
  return finish(grp(plinth, knot), "sculpture");
}

function outdoorSofa({ item }: FurnitureBuildContext): THREE.Object3D {
  const frame = std("outdoorFrame", { color: "#2a2724", roughness: 0.8 });
  const fab = tinted(std("outdoorFab", { color: "#d8d2c6", roughness: 1 }), item.color);
  const base = at(rbox(2.6, 0.3, 1.0, frame, 0.04), 0, 0.2, 0);
  const seat = at(cushion(2.4, 0.16, 0.8, fab), 0, 0.42, 0.06);
  const back = at(cushion(2.4, 0.5, 0.2, fab), 0, 0.68, -0.38);
  const arms = grp(at(rbox(0.12, 0.5, 1.0, frame, 0.03), -1.24, 0.4, 0), at(rbox(0.12, 0.5, 1.0, frame, 0.03), 1.24, 0.4, 0));
  const throwP = at(cushion(0.45, 0.4, 0.12, M.cushionSaffron()), 0.8, 0.66, -0.2, -0.2, -0.2);
  return finish(grp(base, seat, back, arms, throwP), "outdoor-sofa");
}

function wineWall({ lighting }: FurnitureBuildContext): THREE.Object3D {
  const g = grp(at(rbox(3.0, 2.6, 0.5, M.blackMetal(), 0.02), 0, 1.3, 0));
  g.add(at(rbox(2.8, 2.4, 0.02, M.glass(), 0.005), 0, 1.3, 0.26));
  const cols = ["#3a0d14", "#5c1a1a", "#2b0a0a", "#c9b27a"];
  for (let r = 0; r < 11; r++) {
    for (let c = 0; c < 18; c++) {
      const b = at(cyl(0.035, 0.035, 0.3, std(`wine:${cols[(r + c) % 4]}`, { color: cols[(r + c) % 4], roughness: 0.1 }), 8), -1.3 + c * 0.153, 0.25 + r * 0.2, 0.05, 0, Math.PI / 2);
      g.add(b);
    }
  }
  g.add(at(rbox(2.8, 0.02, 0.02, M.warmGlow(), 0.005), 0, 2.55, 0.22));
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffc27a", 2, 3), 0, 1.4, 0.7));
  return finish(g, "wine-wall");
}

function telescope(): THREE.Object3D {
  const tripod = grp();
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    tripod.add(at(cyl(0.015, 0.02, 1.3, M.gold(), 8), Math.cos(a) * 0.22, 0.6, Math.sin(a) * 0.22, 0, Math.sin(a) * 0.35, -Math.cos(a) * 0.35));
  }
  const tube = at(cyl(0.07, 0.09, 1.0, M.ebony(), 20), 0, 1.3, 0, 0.4, 0, 1.1);
  const ring = at(torus(0.095, 0.015, M.gold()), 0.42, 1.48, 0, 0.4, 0, 1.1 + Math.PI / 2);
  return finish(grp(tripod, tube, ring), "telescope");
}

function hotTub({ lighting }: FurnitureBuildContext): THREE.Object3D {
  const shell = lathe([[0, 0], [1.2, 0], [1.2, 0.7], [1.1, 0.75], [1.0, 0.2], [0, 0.2]], M.blackMarble(), 48);
  const water = at(cyl(1.02, 1.02, 0.02, std("tubWater", { color: "#5fd3ff", emissive: "#2bb3ff", emissiveIntensity: 0.5, transparent: true, opacity: 0.85, roughness: 0.05 }), 40), 0, 0.62, 0);
  const rim = at(torus(1.15, 0.03, M.gold()), 0, 0.74, 0, 0, Math.PI / 2);
  const g = grp(shell, water, rim);
  if (wantsLights(lighting)) g.add(at(pointGlow("#43d3ff", 2.5, 3.5), 0, 0.5, 0));
  return finish(g, "hot-tub");
}



const BUILDERS: Record<string, (ctx: FurnitureBuildContext) => THREE.Object3D> = {
  "skyline-backdrop": skylineBackdrop,
  "sunken-lounge": sunkenLounge,
  "fire-pit": firePit,
  "gold-pendant": goldPendant,
  "glass-railing": glassRailing,
  "minimal-desk": minimalDesk,
  sculpture,
  "outdoor-sofa": outdoorSofa,
  "wine-wall": wineWall,
  telescope,
  "hot-tub": hotTub,
};

export const PENTHOUSE_TYPES = Object.keys(BUILDERS);

export function registerPenthouseFurniture(): void {
  for (const [type, b] of Object.entries(BUILDERS)) registerFurniture(type, b);
}
