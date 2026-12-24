/** Lounge + kitchen + games furniture. */
import * as THREE from "three";
import { colorMaterial, propMaterial } from "../materials";
import { setSeats } from "./office";
import { box, cyl, lathe, part, rbox, sphere, torus, type FurnitureBuildContext, registerFurniture, aliasFurniture } from "./registry";

function poolTable(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const wood = propMaterial("mahogany");
  const felt = propMaterial("felt-green", ctx.item.color);
  const L = 2.5;
  const W = 1.4;
  part(g, rbox(L, 0.18, W, 0.04, 3), wood, 0, 0.72, 0);
  part(g, box(L - 0.2, 0.02, W - 0.2), felt, 0, 0.815, 0);
  // cushions
  for (const s of [-1, 1]) {
    part(g, rbox(L - 0.3, 0.05, 0.06, 0.02, 2), felt, 0, 0.84, s * (W / 2 - 0.13));
    part(g, rbox(0.06, 0.05, W - 0.3, 0.02, 2), felt, s * (L / 2 - 0.13), 0.84, 0);
  }
  // pockets
  const pocket = propMaterial("rubber");
  for (const sx of [-1, 0, 1]) for (const sz of [-1, 1]) part(g, cyl(0.055, 0.055, 0.03, 16), pocket, sx * (L / 2 - 0.1), 0.82, sz * (W / 2 - 0.1));
  // legs
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(g, lathe("pool-leg", [[0, 0], [0.09, 0], [0.09, 0.05], [0.06, 0.1], [0.07, 0.35], [0.05, 0.55], [0.08, 0.63], [0, 0.63]], 16), wood, sx * (L / 2 - 0.2), 0, sz * (W / 2 - 0.2));
  // balls: rack triangle + cue ball
  const cols = [0xf2c418, 0x1f4fbf, 0xd0302a, 0x5a2a8a, 0xff7a1a, 0x1f8a4a, 0x7a1a1a, 0x111111, 0xf2c418, 0x1f4fbf];
  let k = 0;
  for (let row = 0; row < 4; row++)
    for (let i = 0; i <= row; i++) {
      part(g, sphere(0.028, 14, 10), colorMaterial(cols[k++ % cols.length]!, 0.15), 0.55 + row * 0.05, 0.853, (i - row / 2) * 0.058);
    }
  part(g, sphere(0.028, 14, 10), propMaterial("ceramic"), -0.6, 0.853, 0.05);
  // cue resting on the table
  part(g, cyl(0.008, 0.014, 1.45, 8), propMaterial("light-wood"), -0.1, 0.86, -0.4, 0.15, 0, Math.PI / 2);
  // hanging lamp above (requests a real light)
  // Three billiard pendants (green glass domes on a brass rail) hanging over the felt.
  const shade = new THREE.Group();
  part(shade, cyl(0.012, 0.012, 1.5, 8), propMaterial("brass"), 0, 0.45, 0, 0, 0, Math.PI / 2);
  for (const s of [-1, 1]) part(shade, cyl(0.005, 0.005, 0.7, 6), propMaterial("brass"), s * 0.7, 0.8, 0);
  const domeMat = colorMaterial(0x1d6a42, 0.25, 0.1, 0x0d3a22, 0.4);
  for (const x of [-0.6, 0, 0.6]) {
    part(shade, cyl(0.004, 0.004, 0.4, 6), propMaterial("brass"), x, 0.25, 0);
    part(shade, lathe("pool-dome", [[0, 0.16], [0.03, 0.16], [0.17, 0.02], [0.18, 0], [0.165, 0], [0.025, 0.14], [0, 0.14]], 24), domeMat, x, 0, 0);
    part(shade, sphere(0.045, 10, 8), propMaterial("emissive-warm"), x, 0.03, 0).castShadow = false;
  }
  shade.position.y = 1.55;
  g.add(shade);
  g.userData.light = { color: 0xffd9a0, intensity: 1.7, distance: 4.5, y: 1.6 };
  return g;
}

function foosball(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const body = propMaterial("dark-wood", ctx.item.color);
  part(g, rbox(1.3, 0.24, 0.75, 0.02, 2), body, 0, 0.82, 0);
  part(g, box(1.2, 0.01, 0.65), propMaterial("felt-green"), 0, 0.78, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(g, rbox(0.08, 0.72, 0.08, 0.01, 1), body, sx * 0.55, 0.36, sz * 0.28);
  // rods + little players
  const red = colorMaterial(0xc62828, 0.35);
  const blue = colorMaterial(0x1e4fbf, 0.35);
  for (let i = 0; i < 8; i++) {
    const x = -0.52 + i * 0.15;
    part(g, cyl(0.008, 0.008, 1.05, 8), propMaterial("chrome"), x, 0.9, 0, 0, Math.PI / 2);
    const n = i % 3 === 0 ? 1 : i % 3 === 1 ? 2 : 3;
    for (let j = 0; j < n; j++) {
      const z = (j - (n - 1) / 2) * 0.2;
      part(g, rbox(0.03, 0.12, 0.05, 0.012, 2), i % 2 ? red : blue, x, 0.86, z);
    }
    // handles
    part(g, cyl(0.02, 0.02, 0.1, 10), propMaterial("plastic-black"), x, 0.9, (i % 2 ? 1 : -1) * 0.58, 0, Math.PI / 2);
  }
  return g;
}

function sofa(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const fab = propMaterial("fabric-cream", ctx.item.color);
  const W = 2.2;
  part(g, rbox(W, 0.22, 0.9, 0.06, 3), fab, 0, 0.2, 0);
  for (const s of [-1, 1]) part(g, rbox(0.2, 0.62, 0.9, 0.08, 3), fab, s * (W / 2 - 0.1), 0.31, 0);
  part(g, rbox(W - 0.1, 0.55, 0.22, 0.08, 3), fab, 0, 0.55, -0.34);
  // seat cushions
  for (let i = 0; i < 3; i++) part(g, rbox((W - 0.45) / 3 - 0.02, 0.14, 0.66, 0.06, 3), fab, -((W - 0.45) / 3) + i * ((W - 0.45) / 3), 0.38, 0.06);
  // throw pillows
  part(g, rbox(0.36, 0.34, 0.12, 0.08, 3), propMaterial("velvet-green"), -0.7, 0.62, -0.18, 0.2, -0.2);
  part(g, rbox(0.36, 0.34, 0.12, 0.08, 3), colorMaterial(0xc9a24f, 0.8), 0.72, 0.62, -0.18, -0.2, -0.2);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(g, cyl(0.025, 0.02, 0.09, 8), propMaterial("brass"), sx * (W / 2 - 0.1), 0.045, sz * 0.36);
  setSeats(g, [{ x: -0.55, z: 0.1, rot: 0 }, { x: 0, z: 0.1, rot: 0 }, { x: 0.55, z: 0.1, rot: 0 }]);
  return g;
}

function armchair(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const fab = propMaterial("leather-brown", ctx.item.color);
  part(g, rbox(0.9, 0.3, 0.85, 0.06, 3), fab, 0, 0.25, 0);
  for (const s of [-1, 1]) part(g, rbox(0.16, 0.58, 0.85, 0.07, 3), fab, s * 0.37, 0.33, 0);
  part(g, rbox(0.86, 0.6, 0.18, 0.07, 3), fab, 0, 0.62, -0.34, 0, -0.08);
  part(g, rbox(0.56, 0.12, 0.6, 0.05, 3), fab, 0, 0.45, 0.05);
  setSeats(g, [{ x: 0, z: 0.05, rot: 0 }]);
  return g;
}

function loungeChair(ctx: FurnitureBuildContext): THREE.Object3D {
  // Mid-century lounge chair (shell + ottoman)
  const g = new THREE.Group();
  const shell = propMaterial("dark-wood");
  const pad = propMaterial("leather-black", ctx.item.color);
  part(g, cyl(0.02, 0.02, 0.32, 8), propMaterial("chrome"), 0, 0.16, 0);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    part(g, rbox(0.03, 0.02, 0.32, 0.008, 1), propMaterial("black-metal"), Math.sin(a) * 0.15, 0.02, Math.cos(a) * 0.15, a);
  }
  part(g, rbox(0.78, 0.1, 0.7, 0.06, 3), shell, 0, 0.38, 0.02, 0, -0.12);
  part(g, rbox(0.7, 0.12, 0.6, 0.06, 3), pad, 0, 0.46, 0.04, 0, -0.12);
  part(g, rbox(0.74, 0.6, 0.12, 0.06, 3), shell, 0, 0.75, -0.33, 0, -0.35);
  part(g, rbox(0.66, 0.54, 0.1, 0.06, 3), pad, 0, 0.76, -0.27, 0, -0.35);
  const ott = new THREE.Group();
  part(ott, rbox(0.55, 0.12, 0.45, 0.05, 3), pad, 0, 0.38, 0);
  part(ott, cyl(0.02, 0.02, 0.3, 8), propMaterial("chrome"), 0, 0.17, 0);
  ott.position.z = 0.75;
  g.add(ott);
  setSeats(g, [{ x: 0, z: 0.05, rot: 0 }]);
  return g;
}

function beanbag(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const col = ctx.item.color ?? ["#d68a2e", "#c2412d", "#2d6ec2", "#3a9a5a", "#8a5ac2"][(ctx.item.id.length * 7) % 5]!;
  const mat = new THREE.MeshPhysicalMaterial({ color: col, roughness: 0.75, sheen: 0.8, sheenColor: new THREE.Color(col).multiplyScalar(1.5), sheenRoughness: 0.5 });
  const geo = new THREE.SphereGeometry(0.45, 32, 20);
  // Squash + slump: flatten bottom, dent the seat.
  const p = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    let y = p.getY(i);
    let z = p.getZ(i);
    y = y < 0 ? y * 0.45 : y * 0.85;
    const dent = Math.max(0, 1 - Math.hypot(x, z + 0.08) / 0.32) * (y > 0 ? 0.18 : 0);
    y -= dent;
    if (z < -0.1 && y > 0) y += 0.12 * (-z / 0.45);
    x *= 1.05;
    p.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  const m = part(g, geo, mat, 0, 0.22, 0);
  m.userData.ownGeometry = true;
  setSeats(g, [{ x: 0, z: 0.05, rot: 0, y: -0.1 }]);
  return g;
}

function coffeeTable(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(1.2, 0.05, 0.65, 0.02, 2), propMaterial("black-marble", ctx.item.color), 0, 0.4, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(g, cyl(0.02, 0.02, 0.38, 8), propMaterial("brass"), sx * 0.5, 0.19, sz * 0.25);
  part(g, rbox(0.3, 0.05, 0.22, 0.004, 1), colorMaterial(0x1d3a6b, 0.7), -0.2, 0.45, 0.05, 0.2);
  part(g, lathe("vase", [[0, 0], [0.05, 0], [0.07, 0.06], [0.04, 0.16], [0.05, 0.2], [0, 0.2]], 20), propMaterial("ceramic"), 0.35, 0.425, 0);
  return g;
}

function rug(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const col = ctx.item.color ?? "#2a3550";
  const mat = new THREE.MeshPhysicalMaterial({ color: col, roughness: 1, sheen: 0.7, sheenColor: new THREE.Color(col).multiplyScalar(1.6), sheenRoughness: 0.6 });
  const r = part(g, rbox(3, 0.012, 2, 0.005, 1), mat, 0, 0.006, 0);
  r.castShadow = false;
  const border = part(g, rbox(2.8, 0.013, 1.8, 0.004, 1), colorMaterial(new THREE.Color(col).multiplyScalar(1.6).getHex(), 1), 0, 0.007, 0);
  border.castShadow = false;
  const inner = part(g, rbox(2.6, 0.014, 1.6, 0.004, 1), mat, 0, 0.008, 0);
  inner.castShadow = false;
  g.userData.blocks = false;
  return g;
}

function arcadeMachine(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const body = colorMaterial(ctx.item.color ?? 0x1b1340, 0.4, 0.1);
  part(g, rbox(0.7, 1.75, 0.75, 0.02, 2), body, 0, 0.875, 0);
  part(g, box(0.56, 0.44, 0.01), colorMaterial(0x05060a, 0.2, 0, 0xff4af0, 1.0), 0, 1.38, 0.33, 0, -0.25).castShadow = false;
  part(g, box(0.66, 0.16, 0.01), colorMaterial(0x05060a, 0.2, 0, 0x4af0ff, 2.0), 0, 1.75, 0.38).castShadow = false;
  part(g, rbox(0.66, 0.06, 0.3, 0.01, 1), colorMaterial(0x111111, 0.4), 0, 1.02, 0.45);
  part(g, sphere(0.03, 12, 8), colorMaterial(0xff2a2a, 0.3), -0.15, 1.08, 0.45);
  for (let i = 0; i < 3; i++) part(g, cyl(0.022, 0.022, 0.02, 12), colorMaterial([0xffd400, 0x2aff6a, 0x2a8aff][i]!, 0.3), 0.05 + i * 0.08, 1.06, 0.47);
  return g;
}

function dartboard(): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(0.24, 0.24, 0.04, 40), colorMaterial(0x1a1a1a, 0.8), 0, 1.73, 0, 0, Math.PI / 2);
  for (let i = 0; i < 3; i++) part(g, torus(0.2 - i * 0.065, 0.012, 6, 40), colorMaterial(i % 2 ? 0x1f8a4a : 0xc62828, 0.7), 0, 1.73, 0.022);
  part(g, cyl(0.015, 0.015, 0.01, 12), colorMaterial(0xc62828, 0.6), 0, 1.73, 0.025, 0, Math.PI / 2);
  return g;
}

// ── Kitchen ─────────────────────────────────────────────────────────────────

function kitchenIsland(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(2.6, 0.88, 1.0, 0.02, 2), propMaterial("dark-wood", ctx.item.color), 0, 0.44, 0);
  part(g, rbox(2.9, 0.05, 1.25, 0.02, 2), propMaterial("marble"), 0, 0.905, 0.08);
  part(g, cyl(0.2, 0.2, 0.02, 24), propMaterial("chrome"), -0.6, 0.94, -0.1);
  part(g, lathe("faucet", [[0, 0], [0.025, 0], [0.02, 0.3], [0.015, 0.32], [0, 0.32]], 12), propMaterial("chrome"), -0.6, 0.93, -0.32);
  // fruit bowl + mugs
  part(g, lathe("bowl", [[0, 0], [0.12, 0.02], [0.16, 0.1], [0.15, 0.1], [0.1, 0.03], [0, 0.03]], 24), propMaterial("ceramic"), 0.5, 0.93, 0.1);
  for (let i = 0; i < 4; i++) part(g, sphere(0.04, 12, 8), colorMaterial([0xe0502a, 0xf2c418, 0x6fbf3a, 0xe0502a][i]!, 0.4), 0.45 + (i % 2) * 0.08, 1.0, 0.07 + Math.floor(i / 2) * 0.07);
  // pendant lamps above
  for (const s of [-1, 0, 1]) {
    part(g, cyl(0.004, 0.004, 0.9, 6), propMaterial("black-metal"), s * 0.9, 2.3, 0.08);
    part(g, lathe("pendant", [[0, 0.22], [0.03, 0.22], [0.14, 0.02], [0.15, 0], [0.13, 0], [0.025, 0.2], [0, 0.2]], 24), propMaterial("brass"), s * 0.9, 1.65, 0.08);
    part(g, sphere(0.05, 12, 8), propMaterial("emissive-warm"), s * 0.9, 1.66, 0.08).castShadow = false;
  }
  g.userData.light = { color: 0xffcf90, intensity: 2.2, distance: 5, y: 1.6 };
  return g;
}

function barStool(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(0.2, 0.22, 0.02, 24), propMaterial("chrome"), 0, 0.01, 0);
  part(g, cyl(0.025, 0.025, 0.66, 10), propMaterial("chrome"), 0, 0.34, 0);
  part(g, torus(0.16, 0.012, 8, 24), propMaterial("chrome"), 0, 0.3, 0, 0, Math.PI / 2);
  part(g, cyl(0.19, 0.17, 0.08, 24), propMaterial("leather-black", ctx.item.color), 0, 0.7, 0);
  part(g, rbox(0.34, 0.2, 0.05, 0.02, 2), propMaterial("leather-black", ctx.item.color), 0, 0.85, -0.16, 0, -0.15);
  setSeats(g, [{ x: 0, z: 0, rot: 0, y: 0.25 }]);
  return g;
}

function counter(ctx: FurnitureBuildContext): THREE.Object3D {
  // Back-wall kitchen run: base cabinets, worktop, upper cabinets, splashback.
  const g = new THREE.Group();
  const cab = propMaterial("plastic-white", ctx.item.color ?? "#e9e6df");
  const W = 3.6;
  part(g, rbox(W, 0.86, 0.6, 0.01, 1), cab, 0, 0.43, 0);
  part(g, rbox(W + 0.04, 0.04, 0.64, 0.01, 1), propMaterial("black-marble"), 0, 0.88, 0.01);
  for (let i = 0; i < 6; i++) {
    part(g, box(W / 6 - 0.02, 0.8, 0.005), cab, -W / 2 + W / 12 + (i * W) / 6, 0.43, 0.303);
    part(g, rbox(0.12, 0.012, 0.02, 0.005, 1), propMaterial("brass"), -W / 2 + W / 12 + (i * W) / 6, 0.75, 0.315);
  }
  part(g, box(W, 0.6, 0.02), propMaterial("ceramic"), 0, 1.2, -0.29);
  part(g, rbox(W, 0.7, 0.35, 0.01, 1), cab, 0, 1.95, -0.12);
  // under-cabinet LED strip
  part(g, box(W - 0.1, 0.01, 0.02), propMaterial("emissive-warm"), 0, 1.595, 0.04).castShadow = false;
  // coffee machine + kettle
  const cm = new THREE.Group();
  part(cm, rbox(0.32, 0.4, 0.36, 0.03, 2), propMaterial("chrome"), 0, 0.2, 0);
  part(cm, rbox(0.3, 0.06, 0.2, 0.02, 2), propMaterial("plastic-black"), 0, 0.37, 0.1);
  part(cm, cyl(0.035, 0.03, 0.08, 12), propMaterial("ceramic"), 0, 0.09, 0.12);
  cm.position.set(1.2, 0.9, -0.05);
  g.add(cm);
  part(g, lathe("kettle", [[0, 0], [0.09, 0], [0.1, 0.12], [0.06, 0.22], [0, 0.22]], 20), propMaterial("black-metal"), 0.6, 0.9, -0.05);
  return g;
}

function fridge(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(0.9, 2.0, 0.72, 0.03, 2), propMaterial("chrome", ctx.item.color ?? "#c9ccd1"), 0, 1.0, 0);
  part(g, box(0.005, 1.9, 0.01), propMaterial("plastic-black"), 0, 1.0, 0.365);
  for (const s of [-1, 1]) part(g, rbox(0.03, 0.6, 0.04, 0.012, 2), propMaterial("black-metal"), s * 0.06, 1.2, 0.39);
  part(g, box(0.14, 0.2, 0.005), colorMaterial(0x0a0c10, 0.3, 0, 0x4aa3ff, 0.6), -0.25, 1.4, 0.365);
  return g;
}

function diningTable(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(0.6, 0.6, 0.04, 48), propMaterial("light-wood", ctx.item.color), 0, 0.74, 0);
  part(g, lathe("dt-base", [[0, 0], [0.32, 0], [0.32, 0.03], [0.06, 0.08], [0.05, 0.72], [0, 0.72]], 24), propMaterial("black-metal"), 0, 0, 0);
  const seats: Array<{ x: number; z: number; rot: number }> = [];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const c = new THREE.Group();
    part(c, cyl(0.21, 0.2, 0.05, 24), colorMaterial(0xe9e6df, 0.5), 0, 0.46, 0);
    part(c, lathe("tulip", [[0, 0], [0.2, 0], [0.2, 0.02], [0.04, 0.1], [0.035, 0.44], [0, 0.44]], 16), colorMaterial(0xe9e6df, 0.4), 0, 0, 0);
    c.position.set(Math.sin(a) * 0.85, 0, Math.cos(a) * 0.85);
    c.rotation.y = a + Math.PI;
    g.add(c);
    seats.push({ x: Math.sin(a) * 0.85, z: Math.cos(a) * 0.85, rot: a + Math.PI });
  }
  setSeats(g, seats);
  return g;
}

const BOTTLE_COLS = [0x2f6b3a, 0x7a3a1a, 0xd4b060, 0x8a1a2a, 0xdddddd];
const bottleMats: THREE.Material[] = [];
function bottleMaterial(i: number): THREE.Material {
  return (bottleMats[i] ??= new THREE.MeshPhysicalMaterial({ color: BOTTLE_COLS[i], roughness: 0.08, transparent: true, opacity: 0.82, clearcoat: 1 }));
}

function bar(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const W = 3.2;
  part(g, rbox(W, 1.05, 0.6, 0.03, 2), propMaterial("dark-wood", ctx.item.color), 0, 0.525, 0);
  part(g, rbox(W + 0.1, 0.06, 0.75, 0.025, 2), propMaterial("black-marble"), 0, 1.08, 0.05);
  part(g, box(W - 0.05, 0.015, 0.01), colorMaterial(0xd4af37, 0.3, 0.8, 0xffc860, 1.6), 0, 0.12, 0.305).castShadow = false;
  // back shelf with bottles
  part(g, rbox(W, 0.04, 0.3, 0.01, 1), propMaterial("dark-wood"), 0, 1.55, -0.8);
  part(g, rbox(W, 0.04, 0.3, 0.01, 1), propMaterial("dark-wood"), 0, 1.95, -0.8);
  for (let s = 0; s < 2; s++)
    for (let i = 0; i < 12; i++) {
      const m = bottleMaterial((i + s) % BOTTLE_COLS.length);
      part(g, lathe("bottle", [[0, 0], [0.04, 0], [0.04, 0.2], [0.015, 0.26], [0.013, 0.32], [0, 0.32]], 12), m, -W / 2 + 0.15 + i * 0.26, 1.57 + s * 0.4, -0.8);
    }
  part(g, box(W, 0.01, 0.02), propMaterial("emissive-warm"), 0, 1.535, -0.66).castShadow = false;
  g.userData.light = { color: 0xffb870, intensity: 1.6, distance: 4, y: 1.8, z: -0.4 };
  return g;
}

function vendingMachine(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(0.9, 1.9, 0.8, 0.02, 2), colorMaterial(ctx.item.color ?? 0xb3121f, 0.35, 0.2), 0, 0.95, 0);
  part(g, box(0.6, 1.3, 0.01), colorMaterial(0x101418, 0.1, 0, 0xcfe8ff, 0.5), -0.1, 1.15, 0.405).castShadow = false;
  for (let r = 0; r < 5; r++)
    for (let c = 0; c < 4; c++) part(g, cyl(0.03, 0.03, 0.12, 10), colorMaterial([0xc62828, 0x1e88e5, 0xffb300, 0x43a047][c]!, 0.3), -0.32 + c * 0.14, 0.62 + r * 0.25, 0.33);
  return g;
}

export function registerLoungeFurniture(): void {
  registerFurniture("pool-table", poolTable);
  registerFurniture("foosball", foosball);
  registerFurniture("sofa", sofa);
  registerFurniture("armchair", armchair);
  registerFurniture("lounge-chair", loungeChair);
  registerFurniture("beanbag", beanbag);
  registerFurniture("coffee-table", coffeeTable);
  registerFurniture("rug", rug);
  registerFurniture("arcade-machine", arcadeMachine);
  registerFurniture("dartboard", dartboard);
  registerFurniture("kitchen-island", kitchenIsland);
  registerFurniture("bar-stool", barStool);
  registerFurniture("counter", counter);
  registerFurniture("fridge", fridge);
  registerFurniture("dining-table", diningTable);
  registerFurniture("bar", bar);
  registerFurniture("vending-machine", vendingMachine);
  aliasFurniture("couch", "sofa");
  aliasFurniture("kitchen-counter", "counter");
  aliasFurniture("stool", "bar-stool");
}
