/**
 * furniture-common.ts — generic office pieces every preset uses. Registered as
 * FALLBACKS: when branch A's engine already builds a type (desk, chair, sofa…)
 * the engine's look wins and these are not forwarded.
 */
import { paintAmbientScreen } from "../furniture/ambient-screen";
import * as THREE from "three";
import { registerFurnitureFallback, type FurnitureBuildContext } from "../editor/scene-port";
import type { OfficeFurnitureExt } from "./dsl";
import {
  M,
  at,
  cyl,
  finish,
  grp,
  leafBlade,
  lathe,
  legs4,
  pointGlow,
  rbox,
  sphere,
  std,
  textTexture,
  tinted,
  torus,
  wantsLights,
} from "./three-kit";

// ── shared sub-assemblies (exported for themed builders) ───────────────────

export function screenMaterial(kind: "chart" | "code" | "dash" | "film" = "chart"): THREE.MeshStandardMaterial {
  const tex = textTexture(`screen:${kind}`, 256, 160, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "#0b1220");
    g.addColorStop(1, "#05070c");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    if (kind === "chart") {
      ctx.strokeStyle = "#1c2a3a";
      for (let y = 20; y < h; y += 28) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      let y = h * 0.6;
      for (let x = 8; x < w - 8; x += 7) {
        const up = Math.sin(x * 0.11) + Math.cos(x * 0.05) * 1.2 > -0.2;
        const body = 6 + ((x * 13) % 14);
        ctx.fillStyle = up ? "#22c55e" : "#ef4444";
        ctx.fillRect(x, y - (up ? body : 0), 4, body);
        ctx.fillRect(x + 1.5, y - body - 4, 1, body + 8);
        y += up ? -2.2 : 2;
        y = Math.max(30, Math.min(h - 20, y));
      }
      ctx.fillStyle = "#c9a24a";
      ctx.font = "bold 14px monospace";
      ctx.fillText("SPX 4,512.20 ▲", 8, 16);
    } else if (kind === "code") {
      const cols = ["#7dd3fc", "#c084fc", "#fbbf24", "#94a3b8", "#4ade80"];
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = cols[i % cols.length];
        ctx.fillRect(10 + (i % 3) * 12, 10 + i * 12, 40 + ((i * 37) % 150), 5);
      }
    } else if (kind === "dash") {
      paintAmbientScreen(ctx, w, h);
    } else {
      const g2 = ctx.createLinearGradient(0, 0, w, h);
      g2.addColorStop(0, "#1e3a8a");
      g2.addColorStop(0.5, "#9333ea");
      g2.addColorStop(1, "#f59e0b");
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, w, h);
    }
  });
  return std(`screen:${kind}`, {
    color: "#000000",
    emissive: "#ffffff",
    emissiveMap: tex,
    emissiveIntensity: tex ? 1.1 : 0,
    roughness: 0.2,
  });
}

/** Slim monitor on a stand; screen faces +z (towards the seated person at -z… set by caller). */
export function monitor(w = 0.62, h = 0.36, kind: Parameters<typeof screenMaterial>[0] = "chart"): THREE.Group {
  const bezel = rbox(w, h, 0.03, M.blackMetal(), 0.01);
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.03, h - 0.03), screenMaterial(kind));
  scr.position.z = 0.016;
  const neck = at(rbox(0.04, 0.16, 0.03, M.graphite(), 0.005), 0, -h / 2 - 0.06, -0.02);
  const foot = at(rbox(0.22, 0.015, 0.16, M.graphite(), 0.005), 0, -h / 2 - 0.14, 0.01);
  return grp(bezel, scr, neck, foot);
}

export function keyboard(): THREE.Group {
  return grp(rbox(0.42, 0.018, 0.13, M.graphite(), 0.006), at(rbox(0.08, 0.018, 0.11, M.graphite(), 0.02), 0.32, 0, 0));
}

export function pottedPlant(h = 1.1, potColor?: string, leafy = true): THREE.Group {
  const pot = lathe(
    [
      [0, 0],
      [0.17, 0],
      [0.2, 0.05],
      [0.24, 0.38],
      [0.25, 0.4],
      [0.22, 0.4],
      [0, 0.38],
    ],
    tinted(M.ceramicWhite(), potColor),
  );
  const g = grp(pot, at(cyl(0.21, 0.21, 0.02, M.soil()), 0, 0.37, 0));
  // Broad arching leaves in three tiers: upright heart, spreading middle, drooping skirt.
  const n = leafy ? 17 : 11;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + i * 0.4;
    const tier = i % 3;
    const blade = leafBlade(h * [0.72, 0.68, 0.5][tier]!, [0.17, 0.23, 0.2][tier]!, tier === 1 ? M.leafLight() : M.leaf(), [0.22, 0.62, 0.95][tier]!);
    blade.position.set(0, 0.38, 0);
    blade.rotation.set([-0.08, -0.34, -0.62][tier]! - (i % 4) * 0.05, a, 0);
    g.add(blade);
  }
  return g;
}

export function cushion(w: number, h: number, d: number, m: THREE.Material): THREE.Mesh {
  return rbox(w, h, d, m, Math.min(0.08, h * 0.45));
}

// ── builders ───────────────────────────────────────────────────────────────

function desk({ item }: FurnitureBuildContext): THREE.Object3D {
  const top = at(rbox(1.6, 0.04, 0.8, tinted(M.oak(), item.color), 0.012), 0, 0.74, 0);
  const frame = grp(
    at(rbox(0.05, 0.72, 0.7, M.blackMetal(), 0.01), -0.74, 0.36, 0),
    at(rbox(0.05, 0.72, 0.7, M.blackMetal(), 0.01), 0.74, 0.36, 0),
    at(rbox(1.44, 0.3, 0.02, M.graphite(), 0.005), 0, 0.5, -0.33),
  );
  const m1 = at(monitor(0.6, 0.34, "code"), -0.33, 1.04, -0.22, 0.18);
  const m2 = at(monitor(0.6, 0.34, "chart"), 0.33, 1.04, -0.22, -0.18);
  const kb = at(keyboard(), 0, 0.77, 0.12);
  const mug = at(cyl(0.04, 0.035, 0.1, M.ceramicWhite(), 14), 0.6, 0.81, 0.15);
  return finish(grp(top, frame, m1, m2, kb, mug), "desk");
}

function officeChair({ item }: FurnitureBuildContext): THREE.Object3D {
  const fab = tinted(M.blackLeather(), item.color);
  const seat = at(cushion(0.52, 0.09, 0.5, fab), 0, 0.48, 0);
  const back = at(cushion(0.5, 0.62, 0.08, fab), 0, 0.86, -0.24, 0, -0.12);
  const post = at(cyl(0.03, 0.03, 0.3, M.chrome(), 12), 0, 0.3, 0);
  const base = grp();
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const arm = at(rbox(0.3, 0.03, 0.05, M.chrome(), 0.01), Math.cos(a) * 0.14, 0.08, Math.sin(a) * 0.14, -a);
    const wheel = at(sphere(0.03, M.blackMetal(), 10), Math.cos(a) * 0.28, 0.03, Math.sin(a) * 0.28);
    base.add(arm, wheel);
  }
  const arms = grp(
    at(rbox(0.05, 0.04, 0.32, M.blackMetal(), 0.015), -0.28, 0.66, 0),
    at(rbox(0.05, 0.04, 0.32, M.blackMetal(), 0.015), 0.28, 0.66, 0),
    at(rbox(0.03, 0.16, 0.03, M.blackMetal(), 0.01), -0.28, 0.58, 0.04),
    at(rbox(0.03, 0.16, 0.03, M.blackMetal(), 0.01), 0.28, 0.58, 0.04),
  );
  return finish(grp(seat, back, post, base, arms), "office-chair");
}

function execDesk({ item }: FurnitureBuildContext): THREE.Object3D {
  const wood = tinted(M.walnut(), item.color);
  const top = at(rbox(2.2, 0.06, 1.0, wood, 0.02), 0, 0.75, 0);
  const pedL = at(rbox(0.55, 0.72, 0.9, wood, 0.02), -0.8, 0.36, 0);
  const pedR = at(rbox(0.55, 0.72, 0.9, wood, 0.02), 0.8, 0.36, 0);
  const modesty = at(rbox(1.05, 0.5, 0.04, wood, 0.01), 0, 0.47, 0.4);
  const handles = grp();
  for (const x of [-0.8, 0.8]) for (const y of [0.2, 0.42, 0.62]) handles.add(at(rbox(0.16, 0.015, 0.02, M.brass(), 0.006), x, y, 0.46));
  const mon = at(monitor(0.7, 0.4, "dash"), 0, 1.1, -0.25);
  const lamp = at(cyl(0.01, 0.07, 0.03, M.brass(), 16), 0.85, 0.79, -0.25);
  const lampArm = at(cyl(0.008, 0.008, 0.38, M.brass(), 8), 0.85, 0.98, -0.25);
  const lampShade = at(lathe([[0.02, 0], [0.12, -0.12], [0.11, -0.13], [0.0, -0.01]], M.brass()), 0.85, 1.22, -0.25);
  const books = grp(
    at(rbox(0.22, 0.05, 0.3, M.velvetRed(), 0.005), -0.8, 0.81, -0.2),
    at(rbox(0.2, 0.04, 0.28, M.velvetNavy(), 0.005), -0.8, 0.855, -0.2, 0.1),
  );
  return finish(grp(top, pedL, pedR, modesty, handles, mon, lamp, lampArm, lampShade, books, at(keyboard(), 0, 0.8, 0.15)), "exec-desk");
}

function sofa({ item }: FurnitureBuildContext): THREE.Object3D {
  const fab = tinted(M.fabricGrey(), item.color);
  const base = at(rbox(2.2, 0.22, 0.9, fab, 0.06), 0, 0.25, 0);
  const back = at(rbox(2.2, 0.48, 0.2, fab, 0.08), 0, 0.6, -0.35);
  const armL = at(rbox(0.2, 0.36, 0.9, fab, 0.08), -1.0, 0.48, 0);
  const armR = at(rbox(0.2, 0.36, 0.9, fab, 0.08), 1.0, 0.48, 0);
  const seats = grp(at(cushion(0.88, 0.16, 0.66, fab), -0.45, 0.44, 0.06), at(cushion(0.88, 0.16, 0.66, fab), 0.45, 0.44, 0.06));
  const pillows = grp(
    at(cushion(0.42, 0.38, 0.12, M.cushionSaffron()), -0.6, 0.66, -0.18, 0.2, -0.2),
    at(cushion(0.42, 0.38, 0.12, M.boucle()), 0.62, 0.66, -0.18, -0.15, -0.2),
  );
  const feet = legs4(2.1, 0.8, 0.14, M.brass(), 0.05, 0.02, 0.015);
  return finish(grp(base, back, armL, armR, seats, pillows, feet), "sofa");
}

function armchair({ item }: FurnitureBuildContext): THREE.Object3D {
  const fab = tinted(M.tanLeather(), item.color);
  const shellG = new THREE.LatheGeometry(
    [
      [0.0, 0.2],
      [0.42, 0.2],
      [0.46, 0.3],
      [0.46, 0.72],
      [0.4, 0.75],
      [0.36, 0.46],
      [0.0, 0.44],
    ].map(([x, y]) => new THREE.Vector2(x, y)),
    28,
    Math.PI * 0.2,
    Math.PI * 1.6,
  );
  const body = new THREE.Mesh(shellG, fab);
  body.rotation.y = Math.PI;
  const seat = at(cyl(0.38, 0.38, 0.12, fab, 28), 0, 0.46, 0.04);
  const feet = legs4(0.6, 0.6, 0.2, M.walnut(), 0.04, 0.025, 0.015);
  return finish(grp(body, seat, feet), "armchair");
}

function coffeeTable({ item }: FurnitureBuildContext): THREE.Object3D {
  const top = at(rbox(1.2, 0.05, 0.62, tinted(M.marble(), item.color), 0.02), 0, 0.42, 0);
  const shelf = at(rbox(1.08, 0.025, 0.5, M.walnut(), 0.01), 0, 0.12, 0);
  const frame = legs4(1.14, 0.56, 0.42, M.brass(), 0.02, 0.012, 0.012);
  const deco = grp(
    at(rbox(0.3, 0.06, 0.22, M.velvetNavy(), 0.005), -0.25, 0.48, 0),
    at(lathe([[0, 0], [0.06, 0], [0.08, 0.1], [0.04, 0.2], [0.05, 0.22], [0, 0.22]], M.gold()), 0.3, 0.445, 0.05),
  );
  return finish(grp(top, shelf, frame, deco), "coffee-table");
}

function plant({ item }: FurnitureBuildContext): THREE.Object3D {
  return finish(pottedPlant(1.2, item.color), "plant");
}

function bookshelf({ item }: FurnitureBuildContext): THREE.Object3D {
  const wood = tinted(M.walnut(), item.color);
  const g = grp(
    at(rbox(1.6, 2.2, 0.04, wood, 0.01), 0, 1.1, -0.18),
    at(rbox(0.05, 2.2, 0.4, wood, 0.01), -0.78, 1.1, 0),
    at(rbox(0.05, 2.2, 0.4, wood, 0.01), 0.78, 1.1, 0),
  );
  const cols = [M.velvetRed(), M.velvetNavy(), M.tanLeather(), M.hedge(), M.boucle(), M.oxblood()];
  for (let s = 0; s < 5; s++) {
    const y = 0.05 + s * 0.52;
    g.add(at(rbox(1.52, 0.04, 0.38, wood, 0.008), 0, y, 0));
    if (s === 4) break;
    let x = -0.7;
    let i = s * 3;
    while (x < 0.66) {
      const bw = 0.03 + ((i * 7) % 5) * 0.012;
      const bh = 0.28 + ((i * 11) % 7) * 0.025;
      if ((i + s) % 9 === 4) {
        g.add(at(lathe([[0, 0], [0.06, 0], [0.08, 0.12], [0.05, 0.2], [0, 0.2]], M.gold(), 16), x + 0.08, y + 0.02, 0));
        x += 0.2;
      } else {
        g.add(at(rbox(bw, bh, 0.24, cols[i % cols.length], 0.004), x, y + 0.02 + bh / 2, 0.02, 0, 0, (i % 6 === 0 ? 0.15 : 0)));
        x += bw + 0.008;
      }
      i++;
    }
  }
  return finish(g, "bookshelf");
}

function tvScreen(): THREE.Object3D {
  const frame = at(rbox(2.0, 1.15, 0.06, M.blackMetal(), 0.015), 0, 1.6, 0);
  const scr = at(new THREE.Mesh(new THREE.PlaneGeometry(1.92, 1.07), screenMaterial("dash")), 0, 1.6, 0.032);
  const console = at(rbox(1.9, 0.42, 0.18, M.walnut(), 0.02), 0, 0.21, 0.0);
  return finish(grp(frame, scr, console), "tv-screen");
}

function poolTable({ item }: FurnitureBuildContext): THREE.Object3D {
  const wood = M.mahogany();
  const bed = at(rbox(2.3, 0.04, 1.2, tinted(M.greenFelt(), item.color), 0.005), 0, 0.8, 0);
  const rails = grp(
    at(rbox(2.6, 0.12, 0.16, wood, 0.03), 0, 0.82, 0.68),
    at(rbox(2.6, 0.12, 0.16, wood, 0.03), 0, 0.82, -0.68),
    at(rbox(0.16, 0.12, 1.5, wood, 0.03), 1.22, 0.82, 0),
    at(rbox(0.16, 0.12, 1.5, wood, 0.03), -1.22, 0.82, 0),
  );
  const apron = at(rbox(2.4, 0.22, 1.3, wood, 0.03), 0, 0.66, 0);
  const legs = grp();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) legs.add(at(lathe([[0, 0], [0.1, 0], [0.08, 0.08], [0.06, 0.3], [0.09, 0.45], [0.07, 0.56], [0, 0.56]], wood, 16), sx * 1.05, 0, sz * 0.5));
  const pockets = grp();
  for (const sx of [-1, 0, 1]) for (const sz of [-1, 1]) pockets.add(at(cyl(0.055, 0.055, 0.02, M.blackMetal(), 14), sx * 1.13, 0.83, sz * 0.58));
  const balls = grp();
  const cols = ["#f5f5f0", "#facc15", "#1d4ed8", "#dc2626", "#7c3aed", "#f97316", "#15803d", "#7f1d1d", "#111111"];
  cols.forEach((c, i) => {
    const row = Math.floor(Math.sqrt(i * 2));
    balls.add(at(sphere(0.028, std(`ball:${c}`, { color: c, roughness: 0.15 }), 12), 0.5 + row * 0.05, 0.85, (i % 3) * 0.06 - 0.06));
  });
  balls.children[0].position.set(-0.6, 0.85, 0);
  const cue = at(cyl(0.006, 0.012, 1.45, M.oak(), 8), -0.1, 0.86, 0.3, 0.1, 0, Math.PI / 2);
  const lamp = at(rbox(1.6, 0.08, 0.3, M.greenGlass(), 0.03), 0, 1.9, 0);
  const lampRods = grp(at(cyl(0.005, 0.005, 0.9, M.brass(), 6), -0.6, 2.35, 0), at(cyl(0.005, 0.005, 0.9, M.brass(), 6), 0.6, 2.35, 0));
  return finish(grp(bed, rails, apron, legs, pockets, balls, cue, lamp, lampRods), "pool-table");
}

function barCounter({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const body = at(rbox(3.2, 1.0, 0.7, tinted(M.walnut(), item.color), 0.02), 0, 0.5, 0);
  const top = at(rbox(3.3, 0.05, 0.8, M.marble(), 0.015), 0, 1.03, 0);
  const foot = at(rbox(3.0, 0.03, 0.04, M.brass(), 0.01), 0, 0.22, 0.38);
  const fluting = grp();
  for (let x = -1.5; x <= 1.5; x += 0.12) fluting.add(at(cyl(0.025, 0.025, 0.9, M.walnut(), 8), x, 0.5, 0.35));
  const bottles = grp();
  for (let i = 0; i < 6; i++) {
    const c = ["#5c2a0a", "#1d4d2a", "#d9c690", "#3a0d0d", "#ccd9e0", "#7a4a10"][i];
    bottles.add(at(lathe([[0, 0], [0.04, 0], [0.04, 0.2], [0.015, 0.26], [0.015, 0.32], [0, 0.32]], std(`bottle:${c}`, { color: c, roughness: 0.1, transparent: true, opacity: 0.85 }), 12), -1.2 + i * 0.12, 1.055, -0.22));
  }
  const g = grp(body, top, foot, fluting, bottles);
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffc36b", 2.5, 4), 0, 1.6, 0));
  return finish(g, "bar-counter");
}

function barStool({ item }: FurnitureBuildContext): THREE.Object3D {
  const seat = at(cyl(0.2, 0.18, 0.08, tinted(M.oxblood(), item.color), 24), 0, 0.78, 0);
  const post = at(cyl(0.025, 0.025, 0.72, M.brass(), 12), 0, 0.38, 0);
  const ring = at(torus(0.16, 0.012, M.brass()), 0, 0.3, 0, 0, Math.PI / 2);
  const base = at(cyl(0.2, 0.22, 0.03, M.brass(), 24), 0, 0.015, 0);
  return finish(grp(seat, post, ring, base), "bar-stool");
}

function conferenceTable({ item }: FurnitureBuildContext): THREE.Object3D {
  const shape = new THREE.Shape();
  const w = 4.2;
  const d = 1.4;
  shape.moveTo(-w / 2 + d / 2, -d / 2);
  shape.lineTo(w / 2 - d / 2, -d / 2);
  shape.absarc(w / 2 - d / 2, 0, d / 2, -Math.PI / 2, Math.PI / 2, false);
  shape.lineTo(-w / 2 + d / 2, d / 2);
  shape.absarc(-w / 2 + d / 2, 0, d / 2, Math.PI / 2, Math.PI * 1.5, false);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.06, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 2 });
  const top = new THREE.Mesh(geo, tinted(M.walnut(), item.color));
  top.rotation.x = -Math.PI / 2;
  top.position.y = 0.72;
  const inlay = at(rbox(2.6, 0.005, 0.12, M.brass(), 0.002), 0, 0.8, 0);
  const pedestals = grp(at(rbox(0.5, 0.7, 0.6, M.blackMetal(), 0.04), -1.1, 0.36, 0), at(rbox(0.5, 0.7, 0.6, M.blackMetal(), 0.04), 1.1, 0.36, 0));
  const pads = grp();
  for (let i = -1; i <= 1; i++) pads.add(at(rbox(0.3, 0.01, 0.22, M.blackLeather(), 0.004), i * 1.1, 0.8, 0.45), at(rbox(0.3, 0.01, 0.22, M.blackLeather(), 0.004), i * 1.1, 0.8, -0.45));
  return finish(grp(top, inlay, pedestals, pads), "conference-table");
}

function rug({ item }: FurnitureBuildContext): THREE.Object3D {
  const col = item.color ?? "#6b2a2a";
  const tex = textTexture(`rug:${col}`, 256, 172, (ctx, w, h) => {
    ctx.fillStyle = col;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#e7c27a";
    ctx.lineWidth = 6;
    ctx.strokeRect(10, 10, w - 20, h - 20);
    ctx.lineWidth = 2;
    ctx.strokeRect(22, 22, w - 44, h - 44);
    ctx.globalAlpha = 0.35;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.ellipse(w / 2, h / 2, 20 + i * 14, 12 + i * 9, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  });
  const m = std(`rugmat:${col}`, { color: tex ? "#ffffff" : col, map: tex, roughness: 1 });
  const body = at(rbox(3.0, 0.02, 2.0, m, 0.008), 0, 0.01, 0);
  if (tex) return finish(body, "rug");
  // No canvas (phone): the pattern is woven in as thin geometry instead.
  const g = grp(body);
  const gold = std("rug-gold", { color: "#d9b26a", roughness: 1 });
  const dark = std(`rug-dark:${col}`, { color: new THREE.Color(col).multiplyScalar(0.45), roughness: 1 });
  const frame = (w: number, d: number, t: number, mat: THREE.Material) => {
    for (const s of [-1, 1]) g.add(at(new THREE.Mesh(new THREE.BoxGeometry(w, 0.003, t), mat), 0, 0.0215, (s * (d - t)) / 2), at(new THREE.Mesh(new THREE.BoxGeometry(t, 0.003, d - t * 2), mat), (s * (w - t)) / 2, 0.0215, 0));
  };
  frame(2.86, 1.86, 0.045, gold);
  frame(2.72, 1.72, 0.16, dark);
  frame(2.34, 1.34, 0.025, gold);
  for (let i = -2; i <= 2; i++) {
    const s = i % 2 ? 0.2 : 0.34;
    const outer = at(new THREE.Mesh(new THREE.BoxGeometry(s, 0.003, s), gold), i * 0.43, 0.0215, 0);
    const inner = at(new THREE.Mesh(new THREE.BoxGeometry(s * 0.7, 0.004, s * 0.7), dark), i * 0.43, 0.0215, 0);
    outer.rotation.y = inner.rotation.y = Math.PI / 4;
    g.add(outer, inner);
  }
  // Fringe on the short sides.
  for (const s of [-1, 1]) g.add(at(new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.004, 1.96), std("rug-fringe", { color: "#e8dcc0", roughness: 1 })), s * 1.53, 0.004, 0));
  return finish(g, "rug");
}

function kitchenCounter({ item }: FurnitureBuildContext): THREE.Object3D {
  const cab = tinted(M.whiteLacquer(), item.color);
  const base = at(rbox(3.4, 0.86, 0.62, cab, 0.01), 0, 0.43, 0);
  const top = at(rbox(3.45, 0.04, 0.68, M.blackMarble(), 0.01), 0, 0.88, 0.02);
  const uppers = at(rbox(3.4, 0.7, 0.36, cab, 0.01), 0, 1.85, -0.14);
  const fronts = grp();
  for (let i = 0; i < 6; i++) fronts.add(at(rbox(0.012, 0.25, 0.015, M.brass(), 0.005), -1.4 + i * 0.56, 0.62, 0.32));
  const sink = at(rbox(0.6, 0.02, 0.4, M.chrome(), 0.01), 0.7, 0.9, 0.05);
  const tap = at(torus(0.12, 0.012, M.chrome(), Math.PI), 0.7, 1.0, -0.12, 0, 0);
  const coffee = grp(at(rbox(0.32, 0.4, 0.34, M.blackMetal(), 0.03), -1.0, 1.1, -0.05), at(cyl(0.04, 0.035, 0.09, M.ceramicWhite(), 12), -0.75, 0.95, 0.05));
  const fruit = grp(at(cyl(0.16, 0.1, 0.06, M.walnut(), 20), 0, 0.93, 0.05), at(sphere(0.045, std("apple", { color: "#b91c1c", roughness: 0.35 }), 12), -0.04, 0.99, 0.05), at(sphere(0.045, std("lemon", { color: "#facc15", roughness: 0.4 }), 12), 0.05, 0.99, 0.08));
  return finish(grp(base, top, uppers, fronts, sink, tap, coffee, fruit), "kitchen-counter");
}

function fridge({ item }: FurnitureBuildContext): THREE.Object3D {
  const body = at(rbox(0.85, 1.9, 0.72, tinted(M.chrome(), item.color), 0.04), 0, 0.95, 0);
  const seam = at(rbox(0.86, 0.01, 0.01, M.blackMetal(), 0.002), 0, 1.25, 0.36);
  const handles = grp(at(rbox(0.025, 0.5, 0.04, M.blackMetal(), 0.01), 0.34, 1.6, 0.38), at(rbox(0.025, 0.6, 0.04, M.blackMetal(), 0.01), 0.34, 0.8, 0.38));
  return finish(grp(body, seam, handles), "fridge");
}

function floorLamp({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const base = at(cyl(0.18, 0.2, 0.03, tinted(M.brass(), item.color), 24), 0, 0.015, 0);
  const pole = at(cyl(0.012, 0.012, 1.5, M.brass(), 10), 0, 0.77, 0);
  const shade = at(lathe([[0.1, 0], [0.22, -0.3], [0.21, -0.3], [0.09, 0]], M.linen(), 24), 0, 1.75, 0);
  const bulb = at(sphere(0.06, M.warmGlow(), 12), 0, 1.55, 0);
  const g = grp(base, pole, shade, bulb);
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffcf88", 2.2, 5), 0, 1.5, 0));
  return finish(g, "floor-lamp");
}

function whiteboard(): THREE.Object3D {
  const tex = textTexture("whiteboard", 256, 150, (ctx, w, h) => {
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "#dc2626";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(20, 120);
    ctx.lineTo(70, 95);
    ctx.lineTo(110, 105);
    ctx.lineTo(160, 60);
    ctx.lineTo(230, 25);
    ctx.stroke();
    ctx.fillStyle = "#1e3a8a";
    ctx.font = "bold 18px sans-serif";
    ctx.fillText("Q4 PROFITS", 20, 28);
  });
  const board = at(rbox(1.8, 1.1, 0.03, std("board", { color: tex ? "#ffffff" : "#f8fafc", map: tex, roughness: 0.3 }), 0.01), 0, 1.35, 0);
  const frame = at(rbox(1.86, 1.16, 0.02, M.chrome(), 0.01), 0, 1.35, -0.02);
  const legs = grp(at(cyl(0.015, 0.015, 1.9, M.chrome(), 8), -0.88, 0.95, -0.04), at(cyl(0.015, 0.015, 1.9, M.chrome(), 8), 0.88, 0.95, -0.04));
  const feet = grp(at(rbox(0.05, 0.03, 0.5, M.chrome(), 0.01), -0.88, 0.02, 0), at(rbox(0.05, 0.03, 0.5, M.chrome(), 0.01), 0.88, 0.02, 0));
  const tray = at(rbox(1.0, 0.03, 0.06, M.chrome(), 0.01), 0, 0.78, 0.04);
  return finish(grp(board, frame, legs, feet, tray), "whiteboard");
}

function receptionDesk({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const shape = new THREE.Shape();
  shape.moveTo(-1.6, 0);
  shape.quadraticCurveTo(0, 0.5, 1.6, 0);
  shape.lineTo(1.6, -0.6);
  shape.quadraticCurveTo(0, -0.1, -1.6, -0.6);
  shape.closePath();
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 1.05, bevelEnabled: false, curveSegments: 24 }), tinted(M.walnut(), item.color));
  body.rotation.x = -Math.PI / 2;
  body.position.set(0, 0, 0.15);
  const top = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.04, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.01 }), M.marble());
  top.rotation.x = -Math.PI / 2;
  top.position.set(0, 1.05, 0.15);
  const strip = at(rbox(3.0, 0.03, 0.02, M.warmGlow(), 0.01), 0, 0.08, 0.52);
  const mon = at(monitor(0.5, 0.3, "dash"), 0.5, 1.28, -0.05, Math.PI);
  const g = grp(body, top, strip, mon);
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffd28a", 1.5, 3), 0, 0.4, 0.8));
  return finish(g, "reception-desk");
}

function serverRack(): THREE.Object3D {
  const body = at(rbox(0.7, 2.0, 1.0, M.blackMetal(), 0.02), 0, 1.0, 0);
  const leds = grp();
  for (let i = 0; i < 14; i++) {
    leds.add(at(rbox(0.6, 0.08, 0.01, M.graphite(), 0.005), 0, 0.2 + i * 0.12, 0.505));
    leds.add(at(rbox(0.03, 0.015, 0.01, i % 3 ? std("ledg", { color: "#22c55e", emissive: "#22c55e", emissiveIntensity: 2 }) : std("ledb", { color: "#38bdf8", emissive: "#38bdf8", emissiveIntensity: 2 }), 0.004), 0.24, 0.2 + i * 0.12, 0.512));
  }
  return finish(grp(body, leds), "server-rack");
}

function diningTable({ item }: FurnitureBuildContext): THREE.Object3D {
  const top = at(rbox(2.4, 0.06, 1.1, tinted(M.oak(), item.color), 0.02), 0, 0.75, 0);
  const legs = legs4(2.2, 0.9, 0.72, M.blackMetal(), 0.06, 0.035, 0.025);
  const runner = at(rbox(1.8, 0.005, 0.32, M.linen(), 0.002), 0, 0.783, 0);
  const vase = at(lathe([[0, 0], [0.07, 0], [0.1, 0.12], [0.05, 0.26], [0.06, 0.28], [0, 0.28]], M.ceramicWhite(), 20), 0, 0.78, 0);
  return finish(grp(top, legs, runner, vase), "dining-table");
}

function wallSign({ item }: FurnitureBuildContext): THREE.Object3D {
  const text = ((item as OfficeFurnitureExt).label || "AGENT OFFICE").toUpperCase();
  const tex = textTexture(`sign:${text}`, 512, 96, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#e7c27a";
    ctx.font = "bold 56px Georgia, serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, w / 2, h / 2);
  });
  const backing = at(rbox(3.2, 0.7, 0.06, M.ebony(), 0.02), 0, 2.0, 0);
  const face = at(new THREE.Mesh(new THREE.PlaneGeometry(3.0, 0.56), std("signface", { color: "#000", emissive: "#ffffff", emissiveMap: tex, emissiveIntensity: tex ? 1.2 : 0, transparent: true, alphaMap: tex ?? undefined })), 0, 2.0, 0.035);
  return finish(grp(backing, face), "wall-sign");
}

function waterCooler(): THREE.Object3D {
  const body = at(rbox(0.36, 0.95, 0.36, M.whiteLacquer(), 0.04), 0, 0.475, 0);
  const jug = at(lathe([[0, 0], [0.13, 0.02], [0.14, 0.3], [0.05, 0.4], [0.04, 0.42], [0, 0.42]], std("jug", { color: "#7cc5ee", transparent: true, opacity: 0.6, roughness: 0.05 }), 20), 0, 0.95, 0);
  return finish(grp(body, jug), "water-cooler");
}

function planterBox({ item }: FurnitureBuildContext): THREE.Object3D {
  const box = at(rbox(2.0, 0.5, 0.5, tinted(M.graphite(), item.color), 0.02), 0, 0.25, 0);
  const g = grp(box, at(rbox(1.9, 0.02, 0.4, M.soil(), 0.005), 0, 0.49, 0));
  for (let i = 0; i < 9; i++) {
    const b = leafBlade(0.7 + (i % 3) * 0.2, 0.12, i % 2 ? M.leaf() : M.leafLight(), 0.4);
    b.position.set(-0.85 + i * 0.21, 0.5, 0);
    b.rotation.set(-0.3, i * 1.3, 0);
    g.add(b);
  }
  return finish(g, "planter-box");
}

const BUILDERS: Record<string, (ctx: FurnitureBuildContext) => THREE.Object3D> = {
  desk,
  "office-chair": officeChair,
  chair: officeChair,
  "exec-desk": execDesk,
  sofa,
  armchair,
  "coffee-table": coffeeTable,
  plant,
  bookshelf,
  "tv-screen": tvScreen,
  screen: tvScreen,
  "pool-table": poolTable,
  "bar-counter": barCounter,
  "bar-stool": barStool,
  "conference-table": conferenceTable,
  rug,
  "kitchen-counter": kitchenCounter,
  fridge,
  "floor-lamp": floorLamp,
  whiteboard,
  "reception-desk": receptionDesk,
  "server-rack": serverRack,
  "dining-table": diningTable,
  "wall-sign": wallSign,
  "water-cooler": waterCooler,
  "planter-box": planterBox,
};

export const COMMON_TYPES = Object.keys(BUILDERS);

export function registerCommonFurniture(): void {
  for (const [type, b] of Object.entries(BUILDERS)) registerFurnitureFallback(type, b);
}
