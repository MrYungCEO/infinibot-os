/**
 * furniture-mansion.ts — luxury mansion villa pieces: crystal chandelier,
 * double grand staircase, marble columns, tiered fountain, grand piano,
 * home cinema, pool, cabana, loungers, hedges, topiary, statue, fireplace.
 */
import * as THREE from "three";
import { registerFurniture, type FurnitureBuildContext } from "../editor/scene-port";
import { cushion, screenMaterial } from "./furniture-common";
import {
  M,
  at,
  cyl,
  finish,
  grp,
  lathe,
  legs4,
  pointGlow,
  rbox,
  sphere,
  std,
  tinted,
  torus,
  wantsLights,
} from "./three-kit";

function chandelier({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const metal = tinted(M.gold(), item.color);
  const top = 3.4;
  const g = grp(at(cyl(0.01, 0.01, 0.5, metal, 6), 0, top - 0.25, 0));
  const tiers: Array<[number, number, number]> = [
    [0.75, top - 0.95, 16],
    [0.5, top - 0.7, 12],
    [0.28, top - 0.5, 8],
  ];
  for (const [r, y, n] of tiers) {
    g.add(at(torus(r, 0.018, metal), 0, y, 0, 0, Math.PI / 2));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      g.add(at(cyl(0.012, 0.018, 0.08, metal, 8), x, y + 0.05, z));
      g.add(at(sphere(0.022, M.warmGlow(), 8), x, y + 0.11, z));
      const drop = at(new THREE.Mesh(new THREE.OctahedronGeometry(0.035), M.crystal()), x, y - 0.12, z);
      drop.scale.y = 1.8;
      g.add(drop, at(cyl(0.002, 0.002, 0.08, M.crystal(), 4), x, y - 0.04, z));
    }
  }
  const body = at(lathe([[0, 0], [0.12, 0.05], [0.08, 0.3], [0.14, 0.5], [0.05, 0.7], [0, 0.72]], metal, 20), 0, top - 1.25, 0);
  const finial = at(new THREE.Mesh(new THREE.OctahedronGeometry(0.08), M.crystal()), 0, top - 1.35, 0);
  finial.scale.y = 2;
  g.add(body, finial);
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffdca0", 6, 9), 0, top - 0.9, 0));
  return finish(g, "chandelier");
}

function grandStaircase({ item }: FurnitureBuildContext): THREE.Object3D {
  // Double "imperial" staircase: one central flight rising toward -z to a landing,
  // splitting into two curved return flights to a gallery at y = 3.2.
  const stone = tinted(M.marble(), item.color);
  const g = grp();
  const steps = 10;
  const rise = 0.17;
  for (let i = 0; i < steps; i++) {
    g.add(at(rbox(2.0, rise * (i + 1), 0.3, stone, 0.01), 0, (rise * (i + 1)) / 2, 2.2 - i * 0.3));
    g.add(at(rbox(2.0, 0.02, 0.12, M.velvetRed(), 0.005), 0, rise * (i + 1) + 0.005, 2.2 - i * 0.3));
  }
  const landingY = rise * steps;
  g.add(at(rbox(6.0, landingY, 1.6, stone, 0.02), 0, landingY / 2, -1.6));
  // curved returns
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 0.5;
      const r = 1.7;
      const x = sx * (1.3 + Math.sin(a) * r * 0.55);
      const z = -0.9 + Math.cos(a) * 0.1 + i * 0.28;
      const y = landingY + rise * (i + 1);
      g.add(at(rbox(1.3, rise, 0.32, stone, 0.01), x + sx * 0.6, y - rise / 2, z, sx * a * 0.25));
      g.add(at(rbox(1.3, y - rise, 0.32, M.travertine(), 0.01), x + sx * 0.6, (y - rise) / 2, z, sx * a * 0.25));
    }
  }
  // balustrades (gold rail + balusters) on the main flight
  for (const sx of [-1, 1]) {
    const rail = new THREE.Mesh(
      new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3([
          new THREE.Vector3(sx * 1.05, 1.0, 2.4),
          new THREE.Vector3(sx * 1.05, 1.0 + landingY, -0.6),
          new THREE.Vector3(sx * 1.9, 1.0 + landingY + 0.5, -1.2),
          new THREE.Vector3(sx * 2.6, 1.0 + landingY + 1.4, 1.2),
        ]),
        40,
        0.035,
        8,
        false,
      ),
      M.gold(),
    );
    g.add(rail);
    for (let i = 0; i < steps; i += 1) {
      g.add(at(lathe([[0, 0], [0.04, 0], [0.025, 0.2], [0.045, 0.45], [0.02, 0.8], [0.03, 0.84], [0, 0.84]], M.whiteLacquer(), 10), sx * 1.05, rise * (i + 1), 2.2 - i * 0.3));
    }
    g.add(at(lathe([[0, 0], [0.14, 0], [0.14, 0.9], [0.1, 1.0], [0.12, 1.06], [0, 1.15]], stone, 16), sx * 1.05, 0, 2.45));
    g.add(at(sphere(0.1, M.gold(), 14), sx * 1.05, 1.2, 2.45));
  }
  return finish(g, "grand-staircase");
}

function marbleColumn({ item }: FurnitureBuildContext): THREE.Object3D {
  const stone = tinted(M.marble(), item.color);
  const shaft = lathe(
    [
      [0, 0],
      [0.34, 0],
      [0.34, 0.12],
      [0.28, 0.16],
      [0.26, 0.24],
      [0.22, 3.1],
      [0.27, 3.2],
      [0.33, 3.32],
      [0.35, 3.4],
      [0, 3.4],
    ],
    stone,
    32,
  );
  const flutes = grp();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    flutes.add(at(cyl(0.012, 0.014, 2.9, M.travertine(), 6), Math.cos(a) * 0.235, 1.68, Math.sin(a) * 0.235));
  }
  const cap = at(rbox(0.72, 0.1, 0.72, M.gold(), 0.02), 0, 3.42, 0);
  return finish(grp(shaft, flutes, cap), "marble-column");
}

function fountain({ lighting }: FurnitureBuildContext): THREE.Object3D {
  const stone = M.travertine();
  const basin = lathe([[0, 0], [1.3, 0], [1.3, 0.45], [1.18, 0.5], [1.15, 0.12], [0, 0.12]], stone, 48);
  const water = at(cyl(1.15, 1.15, 0.02, M.water(), 48), 0, 0.38, 0);
  const tier1 = at(lathe([[0, 0], [0.18, 0], [0.12, 0.6], [0.6, 0.75], [0.62, 0.85], [0, 0.8]], stone, 32), 0, 0.1, 0);
  const water2 = at(cyl(0.56, 0.56, 0.02, M.water(), 32), 0, 0.92, 0);
  const tier2 = at(lathe([[0, 0], [0.09, 0], [0.07, 0.4], [0.32, 0.5], [0.33, 0.56], [0, 0.54]], stone, 24), 0, 0.9, 0);
  const top = at(lathe([[0, 0], [0.06, 0], [0.04, 0.2], [0.09, 0.3], [0, 0.42]], M.gold(), 16), 0, 1.45, 0);
  const sprays = grp();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const arc = new THREE.Mesh(
      new THREE.TubeGeometry(
        new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 1.75, 0), new THREE.Vector3(Math.cos(a) * 0.4, 2.0, Math.sin(a) * 0.4), new THREE.Vector3(Math.cos(a) * 0.55, 1.0, Math.sin(a) * 0.55)),
        12,
        0.012,
        5,
      ),
      std("spray", { color: "#dff6ff", transparent: true, opacity: 0.55, emissive: "#bfefff", emissiveIntensity: 0.4 }),
    );
    sprays.add(arc);
  }
  const g = grp(basin, water, tier1, water2, tier2, top, sprays);
  if (wantsLights(lighting)) g.add(at(pointGlow("#8fe3ff", 2.5, 5), 0, 0.5, 0));
  return finish(g, "fountain");
}

function grandPiano({ item }: FurnitureBuildContext): THREE.Object3D {
  const lac = tinted(std("piano", { color: "#050506", roughness: 0.08, metalness: 0.1 }), item.color);
  const shape = new THREE.Shape();
  shape.moveTo(-0.75, 1.0);
  shape.lineTo(0.75, 1.0);
  shape.lineTo(0.75, 0.2);
  shape.bezierCurveTo(0.75, -0.6, 0.2, -0.4, 0.15, -1.05);
  shape.lineTo(-0.75, -1.05);
  shape.closePath();
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.35, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, curveSegments: 24 }), lac);
  body.rotation.x = -Math.PI / 2;
  body.position.y = 0.62;
  const lid = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.02, bevelEnabled: false, curveSegments: 24 }), lac);
  lid.rotation.set(-Math.PI / 2, 0, 0);
  lid.position.set(0, 1.0, 0);
  const lidPivot = grp(lid);
  lidPivot.rotation.z = 0.55;
  lidPivot.position.set(-0.75, 0, 0);
  lid.position.x = 0.75;
  const keys = at(rbox(1.4, 0.03, 0.18, M.ceramicWhite(), 0.004), 0, 0.82, 1.08);
  const blacks = grp();
  for (let i = 0; i < 26; i++) if (i % 7 !== 2 && i % 7 !== 6) blacks.add(at(rbox(0.025, 0.02, 0.1, M.ebony(), 0.003), -0.66 + i * 0.053, 0.845, 1.04));
  const legs = grp(at(cyl(0.05, 0.04, 0.62, lac, 12), -0.62, 0.31, 0.85), at(cyl(0.05, 0.04, 0.62, lac, 12), 0.62, 0.31, 0.85), at(cyl(0.05, 0.04, 0.62, lac, 12), 0.2, 0.31, -0.85));
  const bench = grp(at(rbox(0.8, 0.08, 0.36, M.blackLeather(), 0.03), 0, 0.5, 1.55), legs4(0.75, 0.3, 0.46, lac, 0.03, 0.02, 0.018));
  bench.children[1].position.z = 1.55;
  return finish(grp(body, lidPivot, keys, blacks, legs, bench), "grand-piano");
}

function cinemaScreen({ lighting }: FurnitureBuildContext): THREE.Object3D {
  const frame = at(rbox(6.0, 3.0, 0.12, M.blackMetal(), 0.02), 0, 2.0, 0);
  const scr = at(new THREE.Mesh(new THREE.PlaneGeometry(5.7, 2.75), screenMaterial("film")), 0, 2.0, 0.065);
  const curtains = grp();
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 6; i++) curtains.add(at(cyl(0.09, 0.09, 3.6, M.velvetRed(), 10), sx * (3.05 + i * 0.1), 1.8, 0.1 + (i % 2) * 0.05));
  }
  const pelmet = at(rbox(6.8, 0.4, 0.3, M.velvetRed(), 0.04), 0, 3.7, 0.12);
  const stage = at(rbox(6.4, 0.25, 0.4, M.ebony(), 0.02), 0, 0.125, 0.1);
  const speakers = grp(at(rbox(0.4, 1.2, 0.35, M.ebony(), 0.03), -2.7, 0.85, 0.2), at(rbox(0.4, 1.2, 0.35, M.ebony(), 0.03), 2.7, 0.85, 0.2));
  const g = grp(frame, scr, curtains, pelmet, stage, speakers);
  if (wantsLights(lighting)) g.add(at(pointGlow("#8b5cf6", 3, 7), 0, 2.0, 1.5));
  return finish(g, "cinema-screen");
}

function cinemaRecliner({ item }: FurnitureBuildContext): THREE.Object3D {
  const fab = tinted(M.velvetRed(), item.color);
  const base = at(rbox(0.86, 0.36, 0.9, fab, 0.06), 0, 0.22, 0);
  const seat = at(cushion(0.66, 0.16, 0.7, fab), 0, 0.46, 0.06);
  const back = at(cushion(0.7, 0.75, 0.2, fab), 0, 0.85, -0.38, 0, -0.18);
  const arms = grp(at(cushion(0.12, 0.3, 0.86, M.blackLeather()), -0.44, 0.52, 0), at(cushion(0.12, 0.3, 0.86, M.blackLeather()), 0.44, 0.52, 0));
  const cup = at(cyl(0.05, 0.045, 0.04, M.chrome(), 14), 0.44, 0.68, 0.3);
  const foot = at(cushion(0.6, 0.1, 0.36, fab), 0, 0.3, 0.55, 0, 0.3);
  return finish(grp(base, seat, back, arms, cup, foot), "cinema-recliner");
}

function pool({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const w = 9;
  const d = 4.5;
  const coping = M.travertine();
  const g = grp(
    at(rbox(w + 0.5, 0.08, 0.25, coping, 0.02), 0, 0.04, d / 2 + 0.12),
    at(rbox(w + 0.5, 0.08, 0.25, coping, 0.02), 0, 0.04, -d / 2 - 0.12),
    at(rbox(0.25, 0.08, d, coping, 0.02), w / 2 + 0.12, 0.04, 0),
    at(rbox(0.25, 0.08, d, coping, 0.02), -w / 2 - 0.12, 0.04, 0),
    at(rbox(w, 0.04, d, tinted(M.poolTile(), item.color), 0.005), 0, -0.6, 0),
    at(rbox(w, 0.6, 0.04, M.poolTile(), 0.005), 0, -0.3, d / 2),
    at(rbox(w, 0.6, 0.04, M.poolTile(), 0.005), 0, -0.3, -d / 2),
    at(rbox(0.04, 0.6, d, M.poolTile(), 0.005), w / 2, -0.3, 0),
    at(rbox(0.04, 0.6, d, M.poolTile(), 0.005), -w / 2, -0.3, 0),
    at(new THREE.Mesh(new THREE.PlaneGeometry(w, d), M.water()), 0, 0.035, 0, 0, -Math.PI / 2),
    at(new THREE.Mesh(new THREE.PlaneGeometry(w, d), std("poolFloor", { color: "#2f9fc0", roughness: 0.3 })), 0, 0.012, 0, 0, -Math.PI / 2),
  );
  // ladder
  for (const dz of [-0.25, 0.25]) g.add(at(torus(0.3, 0.02, M.chrome(), Math.PI), w / 2 - 0.4, 0.05, dz, Math.PI / 2, 0, Math.PI / 2));
  if (wantsLights(lighting)) {
    for (const x of [-w / 3, 0, w / 3]) g.add(at(pointGlow("#43d3ff", 2.2, 4), x, -0.3, 0));
  }
  return finish(g, "pool");
}

function cabana({ item }: FurnitureBuildContext): THREE.Object3D {
  const fabric = tinted(M.linen(), item.color);
  const g = grp();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(at(cyl(0.05, 0.05, 2.6, M.teak(), 10), sx * 1.4, 1.3, sz * 1.4));
  const roof = at(new THREE.Mesh(new THREE.ConeGeometry(2.15, 0.9, 4, 1, true), std(`cabanaRoof:${item.color ?? ""}`, { color: item.color ?? "#efe7d6", roughness: 0.95, side: THREE.DoubleSide })), 0, 3.05, 0, Math.PI / 4);
  const valance = grp();
  for (let i = 0; i < 4; i++) valance.add(at(rbox(2.85, 0.18, 0.02, M.velvetNavy(), 0.005), Math.sin((i * Math.PI) / 2) * 1.42, 2.55, Math.cos((i * Math.PI) / 2) * 1.42, (i * Math.PI) / 2));
  const drapes = grp();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) drapes.add(at(cyl(0.12, 0.2, 2.4, fabric, 10, ), sx * 1.4, 1.3, sz * 1.25));
  const bed = grp(at(rbox(2.0, 0.35, 2.0, M.teak(), 0.03), 0, 0.18, 0), at(cushion(1.9, 0.18, 1.9, M.boucle()), 0, 0.44, 0), at(cushion(0.6, 0.35, 0.15, M.velvetNavy()), -0.4, 0.68, -0.8, 0, -0.2), at(cushion(0.6, 0.35, 0.15, M.cushionSaffron()), 0.4, 0.68, -0.8, 0, -0.2));
  return finish(grp(g, roof, valance, drapes, bed), "cabana");
}

function sunLounger({ item }: FurnitureBuildContext): THREE.Object3D {
  const frame = tinted(M.teak(), item.color);
  const base = at(rbox(0.72, 0.08, 1.4, frame, 0.02), 0, 0.3, 0.25);
  const back = at(rbox(0.72, 0.08, 0.7, frame, 0.02), 0, 0.5, -0.65, 0, 0.6);
  const pad = grp(at(cushion(0.68, 0.08, 1.36, M.whiteLacquer()), 0, 0.38, 0.25), at(cushion(0.68, 0.08, 0.66, M.whiteLacquer()), 0, 0.57, -0.6, 0, 0.6));
  const towel = at(rbox(0.5, 0.02, 0.7, M.velvetNavy(), 0.005), 0, 0.43, 0.4);
  const legs = legs4(0.66, 1.8, 0.3, frame, 0.04, 0.025, 0.025);
  return finish(grp(base, back, pad, towel, legs), "sun-lounger");
}

function hedge({ item }: FurnitureBuildContext): THREE.Object3D {
  const leaf = tinted(M.hedge(), item.color);
  const g = grp(at(rbox(3.0, 1.1, 0.8, leaf, 0.18), 0, 0.55, 0));
  for (let i = 0; i < 10; i++) g.add(at(sphere(0.2, leaf, 8), -1.35 + i * 0.3, 1.05 + (i % 3) * 0.03, (i % 2 ? 0.2 : -0.2)));
  return finish(g, "hedge");
}

function topiary({ item }: FurnitureBuildContext): THREE.Object3D {
  const leaf = tinted(M.hedge(), item.color);
  const pot = lathe([[0, 0], [0.26, 0], [0.32, 0.45], [0.36, 0.5], [0, 0.48]], M.travertine(), 24);
  return finish(grp(pot, at(cyl(0.03, 0.03, 0.8, M.palmTrunk(), 8), 0, 0.85, 0), at(sphere(0.34, leaf, 18), 0, 1.4, 0), at(sphere(0.22, leaf, 14), 0, 1.92, 0)), "topiary");
}

function statue({ item }: FurnitureBuildContext): THREE.Object3D {
  const stone = tinted(M.marble(), item.color);
  const plinth = lathe([[0, 0], [0.42, 0], [0.42, 0.1], [0.32, 0.16], [0.3, 0.9], [0.4, 0.98], [0.4, 1.05], [0, 1.05]], stone, 24);
  const figure = grp(
    at(lathe([[0, 0], [0.2, 0], [0.16, 0.5], [0.2, 0.75], [0.12, 0.95], [0, 0.98]], stone, 20), 0, 1.05, 0),
    at(sphere(0.11, stone, 16), 0, 2.15, 0),
    at(cyl(0.04, 0.035, 0.6, stone, 10), 0.22, 1.75, 0, 0, 0, 0.5),
    at(cyl(0.04, 0.035, 0.55, stone, 10), -0.2, 1.7, 0.05, 0, 0, -0.25),
  );
  return finish(grp(plinth, figure), "statue");
}

function fireplace({ lighting }: FurnitureBuildContext): THREE.Object3D {
  const stone = M.marble();
  const surround = grp(
    at(rbox(0.35, 1.3, 0.5, stone, 0.03), -1.0, 0.65, 0),
    at(rbox(0.35, 1.3, 0.5, stone, 0.03), 1.0, 0.65, 0),
    at(rbox(2.4, 0.18, 0.62, stone, 0.03), 0, 1.38, 0.04),
    at(rbox(2.0, 0.26, 0.5, stone, 0.03), 0, 1.17, 0),
    at(rbox(1.66, 1.05, 0.05, M.ebony(), 0.01), 0, 0.52, -0.22),
    at(rbox(2.4, 0.06, 0.8, M.blackMarble(), 0.01), 0, 0.03, 0.15),
  );
  const logs = grp(at(cyl(0.07, 0.07, 0.9, M.walnut(), 10), 0, 0.15, -0.05, 0.2, 0, Math.PI / 2), at(cyl(0.06, 0.06, 0.8, M.walnut(), 10), 0, 0.26, -0.08, -0.25, 0, Math.PI / 2));
  const flames = grp();
  for (let i = 0; i < 5; i++) {
    const f = at(new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.45 + (i % 2) * 0.15, 10), M.fire()), -0.3 + i * 0.15, 0.45, -0.06);
    flames.add(f);
  }
  const mirror = at(rbox(1.5, 1.1, 0.04, std("mirrorGold", { color: "#9aa3ad", roughness: 0.03, metalness: 1 }), 0.01), 0, 2.15, -0.2);
  const mirrorFrame = at(torus(0.62, 0.04, M.gold()), 0, 2.15, -0.18);
  mirrorFrame.scale.set(1.25, 0.95, 1);
  const g = grp(surround, logs, flames, mirror, mirrorFrame);
  if (wantsLights(lighting)) g.add(at(pointGlow("#ff8a3d", 3, 5), 0, 0.6, 0.5));
  return finish(g, "fireplace");
}

const BUILDERS: Record<string, (ctx: FurnitureBuildContext) => THREE.Object3D> = {
  chandelier,
  "grand-staircase": grandStaircase,
  "marble-column": marbleColumn,
  fountain,
  "grand-piano": grandPiano,
  "cinema-screen": cinemaScreen,
  "cinema-recliner": cinemaRecliner,
  pool,
  cabana,
  "sun-lounger": sunLounger,
  hedge,
  topiary,
  statue,
  fireplace,
};

export const MANSION_TYPES = Object.keys(BUILDERS);

export function registerMansionFurniture(): void {
  for (const [type, b] of Object.entries(BUILDERS)) registerFurniture(type, b);
}
