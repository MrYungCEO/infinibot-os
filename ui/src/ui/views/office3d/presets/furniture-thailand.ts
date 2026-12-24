/**
 * furniture-thailand.ts — tropical villa pieces: tiered Thai sala pavilion,
 * rattan chair/sofa, infinity pool with vanishing edge, coconut palm,
 * frangipani, floating meeting deck, teak daybed, lanterns, bamboo screen,
 * lotus pond, floor cushions, low table, banana plant, sea horizon.
 */
import * as THREE from "three";
import { registerFurniture, type FurnitureBuildContext } from "../editor/scene-port";
import { cushion } from "./furniture-common";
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
  tinted,
  torus,
  wantsLights,
} from "./three-kit";

function hipRoof(w: number, d: number, h: number, m: THREE.Material): THREE.Mesh {
  // 4-sided hip roof with upswept eaves: pyramid frustum + ridge.
  const geo = new THREE.BufferGeometry();
  const hw = w / 2;
  const hd = d / 2;
  const rw = w * 0.18;
  const v = [
    [-hw, 0, -hd],
    [hw, 0, -hd],
    [hw, 0, hd],
    [-hw, 0, hd],
    [-rw, h, 0],
    [rw, h, 0],
  ];
  const faces = [
    [0, 1, 5, 0, 5, 4],
    [1, 2, 5],
    [2, 3, 4, 2, 4, 5],
    [3, 0, 4],
  ].flat();
  const pos: number[] = [];
  for (const i of faces) pos.push(...v[i]);
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, m);
  return mesh;
}

function salaRoof({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const teak = M.teak();
  const roofMat = std(`salaRoof:${item.color ?? ""}`, { color: item.color ?? "#6e2f1c", roughness: 0.8, side: THREE.DoubleSide });
  const g = grp();
  // raised teak platform
  g.add(at(rbox(6.0, 0.25, 6.0, teak, 0.02), 0, 0.125, 0));
  for (const s of [-1, 1]) g.add(at(rbox(6.0, 0.02, 0.08, M.gold(), 0.005), 0, 0.26, s * 2.97));
  // carved posts with bases + capitals
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const x = sx * 2.6;
      const z = sz * 2.6;
      g.add(at(lathe([[0, 0], [0.16, 0], [0.16, 0.12], [0.11, 0.2], [0.1, 2.6], [0.14, 2.7], [0.16, 2.8], [0, 2.8]], M.walnut(), 12), x, 0.25, z));
      g.add(at(rbox(0.5, 0.3, 0.06, M.gold(), 0.01), x, 2.75, z, sx * sz > 0 ? Math.PI / 4 : -Math.PI / 4));
    }
  }
  // beams
  for (const s of [-1, 1]) {
    g.add(at(rbox(5.6, 0.18, 0.16, M.walnut(), 0.02), 0, 3.1, s * 2.6));
    g.add(at(rbox(0.16, 0.18, 5.6, M.walnut(), 0.02), s * 2.6, 3.1, 0));
  }
  // two-tier hip roof with gold chofa finials
  const lower = at(hipRoof(7.6, 7.6, 1.4, roofMat), 0, 3.2, 0);
  const upper = at(hipRoof(4.4, 4.4, 1.5, roofMat), 0, 4.1, 0);
  const ridge = at(rbox(1.7, 0.08, 0.08, M.gold(), 0.02), 0, 5.62, 0);
  for (const m of [lower, upper, ridge]) m.userData.cutaway = true;
  g.add(lower, upper, ridge);
  for (const sx of [-1, 1]) {
    const chofa = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(sx * 0.2, 0.25, 0), new THREE.Vector3(sx * 0.05, 0.55, 0)), 12, 0.04, 6),
      M.gold(),
    );
    chofa.position.set(sx * 0.85, 5.62, 0);
    chofa.userData.cutaway = true;
    g.add(chofa);
    for (const sz of [-1, 1]) {
      g.add(at(new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.4, 8), M.gold()), sx * 3.75, 3.35, sz * 3.75, 0, sz * -0.6, sx * 0.6));
    }
  }
  // hanging lantern in the centre
  g.add(at(cyl(0.004, 0.004, 1.1, M.blackMetal(), 4), 0, 3.0, 0));
  g.add(at(sphere(0.2, M.paper(), 16), 0, 2.35, 0));
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffb85c", 3.2, 7), 0, 2.3, 0));
  return finish(g, "sala-roof");
}

function rattanWeave(w: number, h: number, d: number): THREE.Group {
  const g = grp(rbox(w, h, d, M.rattan(), Math.min(0.06, h / 2.2)));
  for (let i = 0; i < Math.floor(w / 0.06); i++) {
    g.add(at(cyl(0.008, 0.008, h * 0.98, std("rattanDark", { color: "#8a6334", roughness: 0.85 }), 5), -w / 2 + 0.03 + i * 0.06, 0, d / 2 + 0.002));
  }
  return g;
}

function rattanChair({ item }: FurnitureBuildContext): THREE.Object3D {
  const g = grp();
  const back = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.04, 10, 28, Math.PI), M.rattan());
  back.position.set(0, 0.5, -0.2);
  back.scale.set(1, 1.3, 1);
  const fan = new THREE.Mesh(new THREE.CircleGeometry(0.42, 28, 0, Math.PI), std("rattanFan", { color: "#b8884c", roughness: 0.9, side: THREE.DoubleSide }));
  fan.position.set(0, 0.5, -0.21);
  fan.scale.set(1, 1.3, 1);
  const seat = at(cyl(0.38, 0.32, 0.16, M.rattan(), 24), 0, 0.4, 0.04);
  const pad = at(cyl(0.36, 0.36, 0.08, tinted(M.linen(), item.color), 24), 0, 0.52, 0.04);
  const legs = grp();
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    legs.add(at(cyl(0.02, 0.025, 0.36, M.rattan(), 8), Math.cos(a) * 0.26, 0.18, Math.sin(a) * 0.26 + 0.04));
  }
  g.add(back, fan, seat, pad, legs, at(cushion(0.36, 0.3, 0.1, M.cushionTeal()), 0, 0.72, -0.12, 0, -0.2));
  return finish(g, "rattan-chair");
}

function rattanSofa({ item }: FurnitureBuildContext): THREE.Object3D {
  const base = at(rattanWeave(2.1, 0.36, 0.95), 0, 0.26, 0);
  const back = at(rattanWeave(2.1, 0.5, 0.12), 0, 0.68, -0.42);
  const arms = grp(at(rattanWeave(0.12, 0.3, 0.95), -1.0, 0.58, 0), at(rattanWeave(0.12, 0.3, 0.95), 1.0, 0.58, 0));
  const seats = grp(at(cushion(0.92, 0.14, 0.72, tinted(M.linen(), item.color)), -0.47, 0.5, 0.06), at(cushion(0.92, 0.14, 0.72, tinted(M.linen(), item.color)), 0.47, 0.5, 0.06));
  const pillows = grp(at(cushion(0.4, 0.38, 0.12, M.cushionTeal()), -0.6, 0.72, -0.25, 0.2, -0.2), at(cushion(0.4, 0.38, 0.12, M.cushionSaffron()), 0.6, 0.72, -0.25, -0.2, -0.2));
  const feet = legs4(2.0, 0.85, 0.1, M.teak(), 0.05, 0.03, 0.03);
  return finish(grp(base, back, arms, seats, pillows, feet), "rattan-sofa");
}

function infinityPool({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const w = 12;
  const d = 4.5;
  const deck = M.travertine();
  const waterMat = tinted(
    std("infinityWater", { color: "#2fc6d8", roughness: 0.04, metalness: 0.15, transparent: true, opacity: 0.88 }),
    item.color,
  );
  const g = grp(
    // back + side coping; the FRONT edge (+z) is the vanishing edge
    at(rbox(w + 0.6, 0.12, 0.3, deck, 0.02), 0, 0.06, -d / 2 - 0.15),
    at(rbox(0.3, 0.12, d, deck, 0.02), -w / 2 - 0.15, 0.06, 0),
    at(rbox(0.3, 0.12, d, deck, 0.02), w / 2 + 0.15, 0.06, 0),
    at(rbox(w, 0.05, d, std("poolTileDeep", { color: "#127a8f", roughness: 0.3 }), 0.005), 0, -0.7, 0),
    at(new THREE.Mesh(new THREE.PlaneGeometry(w, d), waterMat), 0, 0.07, 0, 0, -Math.PI / 2),
    // overflow lip + catch basin below the vanishing edge
    at(rbox(w, 0.04, 0.08, std("glassTile", { color: "#7fe0ea", roughness: 0.1, metalness: 0.2 }), 0.01), 0, 0.05, d / 2),
    at(rbox(w, 0.8, 0.06, std("waterfallSheet", { color: "#7fe0ea", transparent: true, opacity: 0.6, roughness: 0.02, emissive: "#2aa6bd", emissiveIntensity: 0.2 }), 0.005), 0, -0.35, d / 2 + 0.05),
  );
  // submerged steps + ledge loungers
  for (let i = 0; i < 3; i++) g.add(at(rbox(2.0 - i * 0.3, 0.06, 0.4, M.poolTile(), 0.01), -w / 2 + 1.1, -0.15 - i * 0.18, -d / 2 + 0.3 + i * 0.4));
  if (wantsLights(lighting)) for (const x of [-4, 0, 4]) g.add(at(pointGlow("#43e0ff", 2.2, 4), x, -0.3, 0));
  return finish(g, "infinity-pool");
}

function palmFrond(len: number): THREE.Group {
  const g = grp();
  const rachis = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, len * 0.25, len * 0.5), new THREE.Vector3(0, -len * 0.25, len)), 10, 0.02, 5),
    M.palmTrunk(),
  );
  g.add(rachis);
  for (let i = 1; i < 12; i++) {
    const t = i / 12;
    const p = new THREE.Vector3(0, len * 0.25 * 2 * t * (1 - t) * 2 - len * 0.25 * t * t, len * t);
    for (const s of [-1, 1]) {
      const leaf = leafBlade(0.55 * (1 - t * 0.5), 0.09, i % 2 ? M.leaf() : M.leafLight(), 0.25);
      leaf.position.copy(p);
      leaf.rotation.set(0.6, s * 1.2, s * 0.6);
      g.add(leaf);
    }
  }
  return g;
}

function palm({ item }: FurnitureBuildContext): THREE.Object3D {
  const h = 5.2;
  const trunkCurve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.25, h * 0.4, 0.1), new THREE.Vector3(0.65, h * 0.8, 0.2), new THREE.Vector3(0.75, h, 0.25)]);
  const trunk = new THREE.Mesh(new THREE.TubeGeometry(trunkCurve, 24, 0.13, 10), tinted(M.palmTrunk(), item.color));
  const rings = grp();
  for (let i = 1; i < 18; i++) {
    const p = trunkCurve.getPoint(i / 18);
    rings.add(at(torus(0.14, 0.02, std("palmRing", { color: "#5e4a35", roughness: 1 })), p.x, p.y, p.z, 0, Math.PI / 2));
  }
  const top = trunkCurve.getPoint(1);
  const crown = grp();
  for (let i = 0; i < 11; i++) {
    const f = palmFrond(2.0 + (i % 3) * 0.3);
    f.rotation.set(-0.2 + (i % 2) * 0.25, (i / 11) * Math.PI * 2, 0);
    crown.add(f);
  }
  for (let i = 0; i < 5; i++) crown.add(at(sphere(0.11, std("coconut", { color: "#4a5a1e", roughness: 0.6 }), 10), Math.cos(i * 1.3) * 0.15, -0.15, Math.sin(i * 1.3) * 0.15));
  crown.position.copy(top);
  const base = at(cyl(0.6, 0.65, 0.12, M.soil(), 20), 0, 0.06, 0);
  return finish(grp(base, trunk, rings, crown), "palm");
}

function frangipani({ item }: FurnitureBuildContext): THREE.Object3D {
  const bark = std("frangBark", { color: "#7d7064", roughness: 0.9 });
  const g = grp(at(cyl(0.07, 0.1, 1.3, bark, 10), 0, 0.65, 0));
  const flower = tinted(M.frangipani(), item.color);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const br = at(cyl(0.035, 0.05, 1.0, bark, 8), Math.cos(a) * 0.3, 1.6, Math.sin(a) * 0.3, 0, -Math.sin(a) * 0.55, Math.cos(a) * -0.55);
    g.add(br);
    const tip = new THREE.Vector3(Math.cos(a) * 0.6, 2.05, Math.sin(a) * 0.6);
    for (let k = 0; k < 6; k++) {
      const leaf = leafBlade(0.4, 0.12, M.leaf(), 0.2);
      leaf.position.copy(tip);
      leaf.rotation.set(-0.9, (k / 6) * Math.PI * 2, 0);
      g.add(leaf);
    }
    for (let k = 0; k < 5; k++) g.add(at(sphere(0.045, k % 2 ? flower : M.pink(), 8), tip.x + Math.cos(k) * 0.08, tip.y + 0.06, tip.z + Math.sin(k) * 0.08));
  }
  // fallen flowers
  for (let k = 0; k < 8; k++) g.add(at(sphere(0.03, flower, 6), Math.cos(k * 2.1) * 0.6, 0.02, Math.sin(k * 2.1) * 0.6));
  return finish(g, "frangipani");
}

function floatingDeck({ item, lighting }: FurnitureBuildContext): THREE.Object3D {
  const g = grp();
  // pond under the deck (part of the piece so it always floats on water)
  g.add(at(rbox(6.0, 0.04, 5.0, M.water(), 0.02), 0, 0.02, 0));
  const deck = tinted(M.teak(), item.color);
  for (let i = 0; i < 14; i++) g.add(at(rbox(0.26, 0.08, 4.2, deck, 0.01), -1.69 + i * 0.26, 0.28, 0));
  for (const sx of [-1, 1]) for (const sz of [-1, 0, 1]) g.add(at(cyl(0.07, 0.07, 0.4, M.walnut(), 8), sx * 1.6, 0.12, sz * 1.8));
  // low table + floor cushions
  g.add(at(rbox(1.8, 0.06, 0.9, M.teak(), 0.015), 0, 0.62, 0), legs4(1.6, 0.7, 0.3, M.teak(), 0.05, 0.03, 0.03));
  g.children[g.children.length - 1].position.y = 0.32;
  const cols = [M.cushionTeal(), M.cushionSaffron(), M.linen()];
  for (let i = 0; i < 3; i++) {
    for (const sz of [-1, 1]) g.add(at(cushion(0.6, 0.12, 0.6, cols[(i + (sz > 0 ? 1 : 0)) % 3]), -0.7 + i * 0.7, 0.38, sz * 0.95));
  }
  // lotus pads around the deck
  for (let k = 0; k < 10; k++) {
    const a = k * 0.63;
    const x = Math.cos(a) * 2.5;
    const z = Math.sin(a) * 2.2;
    if (Math.abs(x) < 1.9 && Math.abs(z) < 2.2) continue;
    g.add(at(cyl(0.2, 0.2, 0.01, M.leafLight(), 16), x, 0.05, z));
    if (k % 3 === 0) g.add(at(sphere(0.07, M.pink(), 8), x, 0.1, z));
  }
  // lanterns on posts
  for (const sx of [-1, 1]) {
    g.add(at(cyl(0.03, 0.03, 1.4, M.walnut(), 8), sx * 1.6, 0.95, 1.9));
    g.add(at(sphere(0.14, M.paper(), 12), sx * 1.6, 1.75, 1.9));
  }
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffb85c", 2.5, 5), 0, 1.6, 0));
  return finish(g, "floating-deck");
}

function teakDaybed({ item }: FurnitureBuildContext): THREE.Object3D {
  const teak = M.teak();
  const g = grp(at(rbox(2.2, 0.3, 1.7, teak, 0.03), 0, 0.2, 0), at(cushion(2.1, 0.18, 1.6, tinted(M.linen(), item.color)), 0, 0.44, 0));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(at(cyl(0.04, 0.04, 2.2, teak, 8), sx * 1.05, 1.1, sz * 0.8));
  g.add(at(rbox(2.2, 0.06, 0.06, teak, 0.01), 0, 2.2, -0.8), at(rbox(2.2, 0.06, 0.06, teak, 0.01), 0, 2.2, 0.8));
  g.add(at(rbox(0.06, 0.06, 1.66, teak, 0.01), -1.05, 2.2, 0), at(rbox(0.06, 0.06, 1.66, teak, 0.01), 1.05, 2.2, 0));
  const sheer = std("sheer", { color: "#ffffff", transparent: true, opacity: 0.35, roughness: 1, side: THREE.DoubleSide, depthWrite: false });
  for (const sx of [-1, 1]) g.add(at(new THREE.Mesh(new THREE.PlaneGeometry(0.5, 2.0), sheer), sx * 1.06, 1.15, 0.55, Math.PI / 2));
  g.add(at(cushion(0.5, 0.35, 0.14, M.cushionTeal()), -0.5, 0.68, -0.7, 0, -0.2), at(cushion(0.5, 0.35, 0.14, M.cushionSaffron()), 0.1, 0.68, -0.7, 0, -0.2));
  return finish(g, "teak-daybed");
}

function lantern({ lighting }: FurnitureBuildContext): THREE.Object3D {
  const post = at(cyl(0.03, 0.04, 1.2, M.walnut(), 8), 0, 0.6, 0);
  const cage = at(lathe([[0, 0], [0.16, 0.02], [0.2, 0.18], [0.16, 0.34], [0, 0.36]], M.paper(), 16), 0, 1.2, 0);
  const cap = at(new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.14, 8), M.walnut()), 0, 1.63, 0);
  const g = grp(post, cage, cap, at(cyl(0.18, 0.2, 0.05, M.stone(), 12), 0, 0.025, 0));
  if (wantsLights(lighting)) g.add(at(pointGlow("#ffb05a", 1.3, 3.5), 0, 1.4, 0));
  return finish(g, "lantern");
}

function bambooScreen(): THREE.Object3D {
  const g = grp();
  const bamboo = std("bamboo", { color: "#b59a55", roughness: 0.6 });
  for (let i = 0; i < 22; i++) {
    const x = -0.95 + i * 0.09;
    g.add(at(cyl(0.035, 0.035, 2.0, bamboo, 10), x, 1.0, 0));
    for (const y of [0.5, 1.1, 1.7]) g.add(at(torus(0.036, 0.006, std("bambooNode", { color: "#8f7740", roughness: 0.7 })), x, y, 0, 0, Math.PI / 2));
  }
  g.add(at(rbox(2.0, 0.05, 0.08, M.walnut(), 0.01), 0, 1.6, 0.05), at(rbox(2.0, 0.05, 0.08, M.walnut(), 0.01), 0, 0.4, 0.05));
  return finish(g, "bamboo-screen");
}

function lotusPond(): THREE.Object3D {
  const g = grp(at(rbox(3.2, 0.25, 2.2, M.stone(), 0.08), 0, 0.125, 0), at(rbox(2.9, 0.02, 1.9, std("pondWater", { color: "#1e5a52", roughness: 0.05, metalness: 0.2 }), 0.02), 0, 0.22, 0));
  for (let k = 0; k < 9; k++) {
    const x = -1.1 + (k % 5) * 0.55;
    const z = k < 5 ? -0.45 : 0.45;
    g.add(at(cyl(0.18, 0.18, 0.01, M.leafLight(), 16), x, 0.24, z));
    if (k % 2 === 0) {
      const bud = at(lathe([[0, 0], [0.06, 0.03], [0.08, 0.1], [0.04, 0.16], [0, 0.18]], M.pink(), 10), x + 0.05, 0.25, z);
      g.add(bud);
    }
  }
  for (let k = 0; k < 3; k++) g.add(at(sphere(0.05, std("koi", { color: "#f97316", roughness: 0.4 }), 8), -0.6 + k * 0.6, 0.2, 0.1 * k));
  return finish(g, "lotus-pond");
}

function floorCushion({ item }: FurnitureBuildContext): THREE.Object3D {
  return finish(grp(at(cushion(0.8, 0.16, 0.8, tinted(M.cushionTeal(), item.color)), 0, 0.08, 0), at(cushion(0.7, 0.5, 0.18, tinted(M.cushionSaffron(), item.color)), 0, 0.35, -0.32, 0, -0.25)), "floor-cushion");
}

function lowTable({ item }: FurnitureBuildContext): THREE.Object3D {
  const teak = tinted(M.teak(), item.color);
  const g = grp(at(rbox(1.6, 0.07, 0.9, teak, 0.02), 0, 0.36, 0), legs4(1.5, 0.8, 0.33, teak, 0.06, 0.04, 0.04));
  g.add(at(lathe([[0, 0], [0.1, 0], [0.12, 0.06], [0.08, 0.1], [0, 0.1]], M.ceramicWhite(), 16), 0.3, 0.395, 0));
  g.add(at(cyl(0.05, 0.04, 0.08, M.ceramicWhite(), 12), -0.3, 0.435, 0.15), at(cyl(0.05, 0.04, 0.08, M.ceramicWhite(), 12), -0.15, 0.435, -0.15));
  return finish(g, "low-table");
}

function bananaPlant(): THREE.Object3D {
  const g = grp(at(cyl(0.09, 0.12, 1.3, std("bananaStem", { color: "#5f7a3a", roughness: 0.8 }), 10), 0, 0.65, 0));
  for (let i = 0; i < 8; i++) {
    const leaf = leafBlade(1.4, 0.42, i % 2 ? M.leafLight() : M.leaf(), 0.4);
    leaf.position.set(0, 1.25, 0);
    leaf.rotation.set(-0.45 - (i % 3) * 0.15, (i / 8) * Math.PI * 2, 0);
    g.add(leaf);
  }
  return finish(g, "banana-plant");
}

function seaHorizon({ lighting }: FurnitureBuildContext): THREE.Object3D {
  const sunset = lighting === "sunset";
  const night = lighting === "night";
  const sea = std(`sea:${lighting}`, {
    color: night ? "#0a1a2a" : sunset ? "#2a5a7a" : "#1f8fb0",
    roughness: 0.08,
    metalness: 0.35,
  });
  const g = grp(at(new THREE.Mesh(new THREE.PlaneGeometry(80, 40), sea), 0, -1.2, -20, 0, -Math.PI / 2));
  // karst islands (Phang Nga style) on the horizon
  const rock = std("karst", { color: night ? "#0f1a14" : "#2f4a33", roughness: 0.9 });
  for (const [x, z, h, r] of [
    [-14, -30, 7, 2.4],
    [-9, -34, 10, 3],
    [6, -28, 6, 2],
    [12, -36, 11, 3.2],
    [18, -31, 5, 1.8],
  ] as const) {
    const isle = at(lathe([[0, 0], [r, 0], [r * 0.9, h * 0.4], [r * 1.05, h * 0.75], [r * 0.6, h], [0, h * 1.05]], rock, 14), x, -1.2, z);
    g.add(isle);
  }
  if (sunset || night) {
    const sun = at(sphere(2.2, std(`sun:${lighting}`, { color: "#000", emissive: night ? "#dfe8ff" : "#ff9a4a", emissiveIntensity: 2 }), 24), 4, 3, -39);
    g.add(sun);
  }
  return finish(g, "sea-horizon");
}

const BUILDERS: Record<string, (ctx: FurnitureBuildContext) => THREE.Object3D> = {
  "sala-roof": salaRoof,
  "rattan-chair": rattanChair,
  "rattan-sofa": rattanSofa,
  "infinity-pool": infinityPool,
  palm,
  frangipani,
  "floating-deck": floatingDeck,
  "teak-daybed": teakDaybed,
  lantern,
  "bamboo-screen": bambooScreen,
  "lotus-pond": lotusPond,
  "floor-cushion": floorCushion,
  "low-table": lowTable,
  "banana-plant": bananaPlant,
  "sea-horizon": seaHorizon,
};

export const THAILAND_TYPES = Object.keys(BUILDERS);

export function registerThailandFurniture(): void {
  for (const [type, b] of Object.entries(BUILDERS)) registerFurniture(type, b);
}
