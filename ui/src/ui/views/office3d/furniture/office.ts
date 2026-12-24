/** Office furniture: desks, chairs, monitors, cubicles, conference, shelving, tech. */
import { paintAmbientScreen } from "./ambient-screen";
import * as THREE from "three";
import { colorMaterial, propMaterial } from "../materials";
import { box, cyl, part, rbox, sphere, torus, type FurnitureBuildContext, registerFurniture, aliasFurniture } from "./registry";

export interface SeatSpec {
  x: number;
  z: number;
  /** Facing (radians, Y) of the seated avatar, local. */
  rot: number;
  y?: number;
}

export function setSeats(o: THREE.Object3D, seats: SeatSpec[]): void {
  o.userData.seats = seats;
}

// ── Pieces reused by composite builders ─────────────────────────────────────

/** Office chair facing +z (seat front), origin at floor centre. */
export function officeChair(color?: string, exec = false): THREE.Group {
  const g = new THREE.Group();
  const fabric = exec ? propMaterial("leather-black", color) : propMaterial("fabric-grey", color);
  const metal = propMaterial("chrome");
  const base = propMaterial("plastic-black");
  // 5-star base
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const leg = part(g, rbox(0.04, 0.03, 0.3, 0.012, 2), base, Math.sin(a) * 0.15, 0.06, Math.cos(a) * 0.15, a);
    leg.castShadow = false;
    part(g, sphere(0.025, 10, 8), base, Math.sin(a) * 0.29, 0.025, Math.cos(a) * 0.29);
  }
  part(g, cyl(0.025, 0.025, 0.32, 12), metal, 0, 0.22, 0);
  part(g, rbox(0.5, 0.08, 0.48, 0.035, 3), fabric, 0, 0.44, 0.02);
  const backH = exec ? 0.78 : 0.55;
  part(g, rbox(0.46, backH, 0.07, 0.035, 3), fabric, 0, 0.48 + backH / 2 + 0.02, -0.22, 0, -0.08);
  if (exec) part(g, rbox(0.3, 0.12, 0.08, 0.04, 3), fabric, 0, 1.33, -0.27, 0, -0.08);
  // arm rests
  for (const s of [-1, 1]) {
    part(g, cyl(0.012, 0.012, 0.18, 8), metal, s * 0.24, 0.55, 0.0);
    part(g, rbox(0.05, 0.03, 0.26, 0.012, 2), base, s * 0.24, 0.65, 0.02);
  }
  return g;
}

/** Flat panel monitor facing +z on a stand; origin at stand base. */
export function monitor(width = 0.62, on = true): THREE.Group {
  const g = new THREE.Group();
  const h = width * 0.58;
  part(g, rbox(0.22, 0.015, 0.16, 0.006, 2), propMaterial("black-metal"), 0, 0.008, 0);
  part(g, rbox(0.04, 0.2, 0.03, 0.01, 2), propMaterial("black-metal"), 0, 0.11, -0.03);
  part(g, rbox(width, h, 0.03, 0.008, 2), propMaterial("plastic-black"), 0, 0.2 + h / 2, -0.01);
  const scr = part(g, rbox(width - 0.03, h - 0.03, 0.005, 0.002, 1), on ? screenMaterial(width) : propMaterial("screen-off"), 0, 0.2 + h / 2, 0.0075);
  scr.castShadow = false;
  return g;
}

/** Varied emissive screen palettes (code editor / dashboard / chart). */
const SCREEN_TINTS = [0x4aa3ff, 0x52e0a8, 0xb48bff, 0xffb44a, 0x6fd0ff];
let screenIdx = 0;
function screenMaterial(_w: number): THREE.Material {
  const tint = SCREEN_TINTS[screenIdx++ % SCREEN_TINTS.length]!;
  return colorMaterial(0x0a0c12, 0.25, 0, tint, 0.55);
}

function keyboard(): THREE.Group {
  const g = new THREE.Group();
  part(g, rbox(0.42, 0.018, 0.14, 0.006, 2), propMaterial("plastic-black"), 0, 0.009, 0);
  part(g, rbox(0.06, 0.02, 0.1, 0.01, 2), propMaterial("plastic-black"), 0.3, 0.01, 0.0);
  return g;
}

function deskTop(g: THREE.Group, w: number, d: number, mat: THREE.Material, h = 0.75): void {
  part(g, rbox(w, 0.04, d, 0.012, 2), mat, 0, h - 0.02, 0);
}

// ── Builders ────────────────────────────────────────────────────────────────

/** Panel of a desk monitor in the desk's own space; desk-screens.ts draws the live picture on it. */
export interface MonitorSpec {
  x: number;
  y: number;
  z: number;
  rot: number;
  w: number;
  h: number;
}

/** Slim monitor on an arm whose picture is live (status of the agent at this desk). */
function statusMonitor(g: THREE.Group, x: number, z: number, rot: number, width: number): void {
  const h = width * 0.56;
  const m = new THREE.Group();
  part(m, cyl(0.075, 0.085, 0.012, 20), propMaterial("black-metal"), 0, 0.006, -0.02);
  part(m, cyl(0.013, 0.013, 0.24, 10), propMaterial("brass"), 0, 0.13, -0.03);
  part(m, rbox(width, h, 0.022, 0.008, 2), propMaterial("plastic-black"), 0, 0.17 + h / 2, 0);
  part(m, rbox(width * 0.3, 0.006, 0.024, 0.002, 1), propMaterial("brass"), 0, 0.172, 0.001);
  m.position.set(x, 0.75, z);
  m.rotation.y = rot;
  g.add(m);
  const list = (g.userData.monitors ??= []) as MonitorSpec[];
  list.push({ x: x + Math.sin(rot) * 0.0125, y: 0.75 + 0.17 + h / 2, z: z + Math.cos(rot) * 0.0125, rot, w: width - 0.024, h: h - 0.024 });
}

/** Top, legs, modesty panel and drawers — no desktop items. */
function deskFrame(ctx: FurnitureBuildContext): THREE.Group {
  const g = new THREE.Group();
  const leg = propMaterial("black-metal");
  const brass = propMaterial("brass");
  deskTop(g, 1.5, 0.75, propMaterial("wood", ctx.item.color));
  part(g, box(1.47, 0.008, 0.006), brass, 0, 0.727, 0.374);
  part(g, box(1.47, 0.008, 0.006), brass, 0, 0.727, -0.374);
  // Open steel frame on the left, drawer pedestal on the right.
  for (const sz of [-1, 1]) part(g, rbox(0.045, 0.71, 0.045, 0.008, 1), leg, -0.7, 0.355, sz * 0.31);
  part(g, rbox(0.045, 0.045, 0.6, 0.008, 1), leg, -0.7, 0.06, 0);
  part(g, rbox(0.36, 0.62, 0.62, 0.012, 2), leg, 0.55, 0.4, -0.01);
  for (let i = 0; i < 3; i++) {
    part(g, box(0.33, 0.006, 0.004), colorMaterial(0x08080a, 0.6), 0.55, 0.28 + i * 0.2, 0.301);
    part(g, rbox(0.1, 0.012, 0.014, 0.004, 1), brass, 0.55, 0.22 + i * 0.2, 0.306);
  }
  part(g, rbox(1.04, 0.36, 0.018, 0.005, 1), leg, -0.16, 0.5, -0.33);
  return g;
}

/** A desk somebody works at: monitors with live status, lamp, mat, keyboard, small personal items. */
function desk(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = deskFrame(ctx);
  let h = 0;
  for (const c of ctx.item.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  if (h % 3) {
    statusMonitor(g, -0.29, -0.17, 0.2, 0.56);
    statusMonitor(g, 0.29, -0.17, -0.2, 0.56);
  } else statusMonitor(g, 0, -0.17, 0, 0.82);
  part(g, rbox(0.82, 0.004, 0.32, 0.002, 1), propMaterial("leather-black"), 0, 0.752, 0.16);
  const k = keyboard();
  k.position.set(-0.04, 0.754, 0.15);
  g.add(k);
  // Brass task lamp
  const brass = propMaterial("brass");
  const side = h & 8 ? 1 : -1;
  part(g, cyl(0.055, 0.06, 0.014, 18), brass, side * 0.63, 0.757, -0.22);
  part(g, cyl(0.007, 0.007, 0.34, 8), brass, side * 0.63, 0.93, -0.22);
  part(g, rbox(0.2, 0.014, 0.035, 0.005, 1), brass, side * 0.56, 1.1, -0.2);
  const bulb = part(g, box(0.17, 0.004, 0.026), propMaterial("emissive-warm"), side * 0.55, 1.091, -0.2);
  bulb.castShadow = false;
  // One or two personal things, stable per desk
  const x = -side * 0.62;
  if (h & 16) part(g, cyl(0.038, 0.034, 0.09, 16), propMaterial(h & 32 ? "ceramic" : "pot"), x, 0.797, 0.1);
  if (h & 64) {
    part(g, cyl(0.045, 0.036, 0.07, 14), propMaterial("pot"), x, 0.787, -0.2);
    for (let i = 0; i < 5; i++) part(g, sphere(0.034, 8, 6), propMaterial(i % 2 ? "leaf" : "leaf-dark"), x + Math.sin(i * 1.26) * 0.032, 0.845 + (i % 3) * 0.018, -0.2 + Math.cos(i * 1.26) * 0.032);
  } else for (let i = 0; i < 3; i++) part(g, rbox(0.15, 0.022, 0.21, 0.003, 1), colorMaterial([0x2b2f3a, 0xb99a55, 0x5a1f22][(h + i) % 3]!, 0.8), x, 0.762 + i * 0.022, -0.16, (i - 1) * 0.12);
  return g;
}

/** Desk + monitors + keyboard + chair — one seat. The workhorse of every bullpen. */
function workstation(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = desk(ctx) as THREE.Group;
  const ch = officeChair(undefined);
  ch.position.set(0, 0, 0.62);
  ch.rotation.y = Math.PI;
  g.add(ch);
  setSeats(g, [{ x: 0, z: 0.62, rot: Math.PI }]);
  return g;
}

/** Cubicle pod: workstation + fabric privacy partitions (back + one side). */
function cubicle(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = workstation(ctx) as THREE.Group;
  const fab = propMaterial("fabric-grey", ctx.item.color ?? "#3d4a4f");
  const trim = propMaterial("metal");
  part(g, rbox(1.6, 1.25, 0.06, 0.02, 2), fab, 0, 0.625, -0.42);
  part(g, rbox(1.62, 0.03, 0.08, 0.01, 1), trim, 0, 1.26, -0.42);
  part(g, rbox(0.06, 1.1, 1.0, 0.02, 2), fab, -0.8, 0.55, 0.06);
  part(g, rbox(0.08, 0.03, 1.02, 0.01, 1), trim, -0.8, 1.11, 0.06);
  // pin-up board + little plant on the partition
  part(g, rbox(0.4, 0.3, 0.01, 0.004, 1), propMaterial("cork"), 0.45, 1.0, -0.385);
  part(g, rbox(0.1, 0.13, 0.005, 0.002, 1), colorMaterial(0xfff3a8, 0.9), 0.38, 1.02, -0.377);
  part(g, rbox(0.1, 0.1, 0.005, 0.002, 1), colorMaterial(0xa8e6ff, 0.9), 0.53, 0.98, -0.377);
  return g;
}

function execDesk(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const wood = propMaterial("mahogany", ctx.item.color);
  part(g, rbox(2.1, 0.06, 0.95, 0.02, 3), wood, 0, 0.76, 0);
  // pedestals
  for (const sx of [-1, 1]) {
    part(g, rbox(0.5, 0.72, 0.85, 0.015, 2), wood, sx * 0.75, 0.37, 0);
    for (let i = 0; i < 3; i++) part(g, rbox(0.06, 0.015, 0.015, 0.005, 1), propMaterial("brass"), sx * 0.75, 0.2 + i * 0.2, 0.43);
  }
  part(g, rbox(1.0, 0.6, 0.03, 0.01, 1), wood, 0, 0.42, -0.38);
  part(g, rbox(0.7, 0.005, 0.45, 0.002, 1), propMaterial("leather-black"), 0, 0.793, 0.08);
  statusMonitor(g, -0.35, -0.22, 0.25, 0.72);
  // desk lamp (banker's)
  part(g, cyl(0.06, 0.07, 0.02, 16), propMaterial("brass"), 0.75, 0.8, -0.2);
  part(g, cyl(0.01, 0.01, 0.3, 8), propMaterial("brass"), 0.75, 0.95, -0.2);
  const shade = part(g, cyl(0.04, 0.08, 0.08, 16, ), colorMaterial(0x1d5a3a, 0.3, 0.1, 0x123a24, 0.3), 0.75, 1.1, -0.15, 0, 0.5);
  shade.castShadow = false;
  part(g, rbox(0.14, 0.2, 0.02, 0.004, 1), propMaterial("gold"), 0.35, 0.89, -0.32, -0.3);
  const ch = officeChair(undefined, true);
  ch.position.set(0, 0, 0.72);
  ch.rotation.y = Math.PI;
  g.add(ch);
  // guest chairs on the far side are separate items in the layout
  setSeats(g, [{ x: 0, z: 0.72, rot: Math.PI }]);
  return g;
}

function chair(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = officeChair(ctx.item.color);
  setSeats(g, [{ x: 0, z: 0, rot: 0 }]);
  return g;
}

function guestChair(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const leather = propMaterial("leather-brown", ctx.item.color);
  const wood = propMaterial("dark-wood");
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(g, cyl(0.02, 0.018, 0.42, 8), wood, sx * 0.22, 0.21, sz * 0.2);
  part(g, rbox(0.56, 0.1, 0.52, 0.04, 3), leather, 0, 0.46, 0);
  part(g, rbox(0.56, 0.5, 0.1, 0.04, 3), leather, 0, 0.76, -0.22, 0, -0.1);
  for (const sx of [-1, 1]) part(g, rbox(0.08, 0.2, 0.5, 0.03, 2), leather, sx * 0.27, 0.6, 0);
  setSeats(g, [{ x: 0, z: 0, rot: 0 }]);
  return g;
}

function conferenceTable(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const top = propMaterial("dark-wood", ctx.item.color);
  const L = 4.2;
  const W = 1.4;
  // racetrack top: centre box + two half-cylinders
  part(g, box(L - W, 0.06, W), top, 0, 0.74, 0);
  for (const s of [-1, 1]) part(g, cyl(W / 2, W / 2, 0.06, 40), top, s * (L - W) / 2, 0.74, 0);
  part(g, rbox(L - 0.9, 0.68, 0.5, 0.05, 3), propMaterial("black-metal"), 0, 0.36, 0);
  // inset glass strip + mic/cable ports
  part(g, box(L - W - 0.4, 0.005, 0.25), propMaterial("black-marble"), 0, 0.773, 0);
  const seats: Array<{ x: number; z: number; rot: number }> = [];
  const n = 4;
  for (let i = 0; i < n; i++) {
    const x = -((L - W) / 2) + ((L - W) / (n - 1)) * i;
    for (const s of [-1, 1]) {
      const c = officeChair(undefined, true);
      c.position.set(x, 0, s * (W / 2 + 0.38));
      c.rotation.y = s > 0 ? Math.PI : 0;
      g.add(c);
      seats.push({ x, z: s * (W / 2 + 0.38), rot: s > 0 ? Math.PI : 0 });
    }
  }
  for (const s of [-1, 1]) {
    const c = officeChair(undefined, true);
    c.position.set(s * (L / 2 + 0.38), 0, 0);
    c.rotation.y = s > 0 ? -Math.PI / 2 : Math.PI / 2;
    g.add(c);
    seats.push({ x: s * (L / 2 + 0.38), z: 0, rot: s > 0 ? -Math.PI / 2 : Math.PI / 2 });
  }
  // laptops + water glasses
  for (let i = 0; i < 3; i++) {
    const lx = -1.1 + i * 1.1;
    const lap = new THREE.Group();
    part(lap, rbox(0.32, 0.012, 0.22, 0.004, 1), propMaterial("metal"), 0, 0.006, 0);
    const lid = part(lap, rbox(0.32, 0.22, 0.008, 0.004, 1), propMaterial("metal"), 0, 0.11, -0.11, 0, -0.25);
    lid.castShadow = true;
    lap.position.set(lx, 0.775, 0.38);
    lap.rotation.y = Math.PI;
    g.add(lap);
    part(g, cyl(0.03, 0.025, 0.1, 12), propMaterial("glass"), lx + 0.3, 0.82, -0.4);
  }
  setSeats(g, seats);
  return g;
}

function whiteboard(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(1.8, 1.05, 0.03, 0.01, 1), propMaterial("metal"), 0, 1.45, 0);
  part(g, box(1.72, 0.97, 0.01), colorMaterial(ctx.item.color ?? 0xf7f7f4, 0.2), 0, 1.45, 0.018);
  // scribbles: a few coloured strokes
  const cols = [0x2a6fdb, 0xd6453d, 0x2e9a53, 0x222222];
  for (let i = 0; i < 7; i++) part(g, box(0.25 + (i % 3) * 0.2, 0.012, 0.002), colorMaterial(cols[i % cols.length]!, 0.5), -0.5 + (i % 2) * 0.4, 1.75 - i * 0.1, 0.025);
  part(g, rbox(1.4, 0.03, 0.06, 0.01, 1), propMaterial("metal"), 0, 0.93, 0.03);
  return g;
}

function bookshelf(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const wood = propMaterial("dark-wood", ctx.item.color);
  const W = 1.4;
  const H = 2.2;
  part(g, box(W, H, 0.04), wood, 0, H / 2, -0.17);
  for (const s of [-1, 1]) part(g, box(0.04, H, 0.38), wood, s * (W / 2), H / 2, 0);
  const shelves = 5;
  const bookCols = [0x7a1f1f, 0x1f3a6b, 0x2d5a3a, 0xc9a24f, 0x3b2a1f, 0xe8e0d0, 0x5a3a6b];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i <= shelves; i++) {
    const y = 0.05 + i * (H - 0.1) / shelves;
    part(g, box(W - 0.04, 0.03, 0.36), wood, 0, y, 0);
    if (i === shelves) break;
    let x = -W / 2 + 0.06;
    while (x < W / 2 - 0.12) {
      const bw = 0.03 + rnd() * 0.04;
      const bh = 0.22 + rnd() * 0.12;
      if (rnd() < 0.12) {
        x += 0.12;
        continue;
      }
      const tilt = rnd() < 0.08 ? 0.25 : 0;
      part(g, box(bw, bh, 0.24), colorMaterial(bookCols[Math.floor(rnd() * bookCols.length)]!, 0.8), x + bw / 2, y + 0.015 + bh / 2, 0.02, 0, 0, tilt);
      x += bw + 0.004;
    }
  }
  return g;
}

function filingCabinet(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const m = propMaterial("black-metal", ctx.item.color);
  part(g, rbox(0.48, 1.3, 0.6, 0.015, 2), m, 0, 0.65, 0);
  for (let i = 0; i < 4; i++) part(g, rbox(0.16, 0.025, 0.02, 0.008, 1), propMaterial("chrome"), 0, 0.22 + i * 0.3, 0.31);
  return g;
}

function serverRack(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(0.62, 2.0, 1.0, 0.015, 2), propMaterial("plastic-black", ctx.item.color), 0, 1.0, 0);
  // glowing unit LEDs (emissive → bloom)
  const led = colorMaterial(0x0a0a0a, 0.4, 0, 0x3cff9a, 2.2);
  const led2 = colorMaterial(0x0a0a0a, 0.4, 0, 0x4aa3ff, 2.2);
  for (let i = 0; i < 14; i++) {
    part(g, box(0.5, 0.06, 0.005), colorMaterial(0x202226, 0.5, 0.4), 0, 0.2 + i * 0.12, 0.503);
    const l = part(g, box(0.02, 0.01, 0.004), i % 3 ? led : led2, -0.2 + (i % 4) * 0.03, 0.2 + i * 0.12, 0.507);
    l.castShadow = false;
  }
  return g;
}

/** Big wall screen / TV (facing +z), origin on the floor under it (y = mount height). */
function wallScreen(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const W = 2.6;
  const H = 1.46;
  const y = 1.75;
  part(g, rbox(W + 0.06, H + 0.06, 0.06, 0.01, 1), propMaterial("plastic-black"), 0, y, 0);
  const scr = new THREE.Mesh(box(W, H, 0.005), ambientScreenMaterial(ctx.item.color));
  scr.position.set(0, y, 0.033);
  scr.userData.dynamic = true;
  scr.userData.screen = true;
  g.add(scr);
  g.userData.light = { color: 0x9fd0ff, intensity: 0.6, distance: 5, y, z: 0.6 };
  return g;
}

let idleTex: THREE.Texture | null = null;
/** A screen with no data source bound shows the InfiniBot loop, never made-up numbers. */
function ambientScreenMaterial(color?: string): THREE.Material {
  if (typeof document === "undefined") return colorMaterial(0x0b0a09, 0.3, 0, 0xd4af37, 0.3);
  if (!idleTex) {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 288;
    const x = c.getContext("2d");
    if (x) paintAmbientScreen(x, 512, 288);
    idleTex = new THREE.CanvasTexture(c);
    idleTex.colorSpace = THREE.SRGBColorSpace;
  }
  const m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: idleTex, emissiveIntensity: 1, roughness: 0.2 });
  if (color) m.emissive.set(color);
  return m;
}

/** Scrolling stock-ticker wall (Wall St trading floors). */
function tickerWall(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const W = 5;
  part(g, rbox(W + 0.1, 0.5, 0.1, 0.02, 2), propMaterial("plastic-black"), 0, 2.3, 0);
  const tex = tickerTexture();
  const mat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: ctx.item.color ?? 0xffffff, emissiveMap: tex, emissiveIntensity: 1.6 });
  const strip = new THREE.Mesh(box(W, 0.36, 0.005), mat);
  strip.position.set(0, 2.3, 0.055);
  strip.userData.dynamic = true;
  strip.userData.scrollTexture = tex;
  g.add(strip);
  return g;
}

function tickerTexture(): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 2048;
  c.height = 128;
  const x = c.getContext("2d");
  if (x) {
    x.fillStyle = "#020302";
    x.fillRect(0, 0, 2048, 128);
    x.font = "700 64px 'JetBrains Mono', monospace";
    const syms = ["AAPL 231.4 ▲1.2", "NVDA 912.0 ▲3.4", "TSLA 188.2 ▼0.8", "MSFT 441.9 ▲0.6", "AMZN 201.3 ▲2.1", "GOOG 176.5 ▼0.3", "META 512.7 ▲1.9"];
    let px = 20;
    for (const s of syms) {
      x.fillStyle = s.includes("▼") ? "#ff4d4d" : "#3cff8a";
      x.fillText(s, px, 88);
      px += x.measureText(s).width + 60;
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.repeat.set(1.6, 1);
  return t;
}

function printer(): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(0.6, 0.7, 0.55, 0.02, 2), propMaterial("plastic-white"), 0, 0.35, 0);
  part(g, rbox(0.62, 0.35, 0.58, 0.03, 2), propMaterial("plastic-white"), 0, 0.88, 0);
  part(g, box(0.2, 0.08, 0.005), colorMaterial(0x101820, 0.3, 0, 0x4aa3ff, 0.8), 0.15, 1.0, 0.292);
  part(g, box(0.4, 0.01, 0.25), propMaterial("paper"), 0, 0.72, 0.2);
  return g;
}

function waterCooler(): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(0.34, 1.0, 0.34, 0.03, 2), propMaterial("plastic-white"), 0, 0.5, 0);
  part(g, cyl(0.14, 0.14, 0.42, 24), colorMaterial(0x7fc8ff, 0.05, 0, undefined), 0, 1.22, 0).material = new THREE.MeshPhysicalMaterial({ color: 0x9fd6ff, roughness: 0.05, transparent: true, opacity: 0.55, clearcoat: 1 });
  part(g, box(0.04, 0.04, 0.03), colorMaterial(0x3070ff, 0.4), -0.06, 0.8, 0.18);
  part(g, box(0.04, 0.04, 0.03), colorMaterial(0xff3030, 0.4), 0.06, 0.8, 0.18);
  return g;
}

function receptionDesk(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const front = propMaterial("dark-wood", ctx.item.color);
  part(g, rbox(3.2, 1.1, 0.12, 0.03, 3), front, 0, 0.55, 0.35);
  for (const s of [-1, 1]) part(g, rbox(0.12, 1.1, 0.8, 0.03, 3), front, s * 1.55, 0.55, 0);
  part(g, rbox(3.4, 0.05, 0.42, 0.02, 2), propMaterial("black-marble"), 0, 1.12, 0.3);
  part(g, rbox(3.0, 0.04, 0.7, 0.01, 1), propMaterial("light-wood"), 0, 0.75, -0.05);
  // gold accent strip (emissive → bloom)
  const strip = part(g, box(3.18, 0.02, 0.01), colorMaterial(0xd4af37, 0.3, 0.8, 0xffc860, 0.9), 0, 0.15, 0.415);
  strip.castShadow = false;
  const m = monitor(0.55);
  m.position.set(0.6, 0.77, -0.15);
  m.rotation.y = Math.PI;
  g.add(m);
  const ch = officeChair();
  ch.position.set(0, 0, -0.75);
  g.add(ch);
  setSeats(g, [{ x: 0, z: -0.75, rot: 0 }]);
  return g;
}

function corkboard(): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(1.0, 1.4, 0.04, 0.01, 1), propMaterial("dark-wood"), 0, 0.8, 0);
  part(g, box(0.9, 1.3, 0.01), propMaterial("cork"), 0, 0.8, 0.022);
  const cols = [0xfff3a8, 0xa8e6ff, 0xffc0d0, 0xc8ffb0, 0xffffff];
  for (let i = 0; i < 9; i++) part(g, box(0.18, 0.18, 0.003), colorMaterial(cols[i % cols.length]!, 0.9), -0.3 + (i % 3) * 0.3, 1.25 - Math.floor(i / 3) * 0.4, 0.03, 0, 0, (i % 2 ? 1 : -1) * 0.06);
  part(g, cyl(0.03, 0.03, 0.04, 16), propMaterial("ceramic"), 0, 0.03, 0.15);
  return g;
}

function wallClock(): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(0.22, 0.22, 0.04, 32), propMaterial("plastic-white"), 0, 2.2, 0, 0, Math.PI / 2);
  part(g, torus(0.22, 0.02, 8, 32), propMaterial("black-metal"), 0, 2.2, 0.01);
  part(g, box(0.012, 0.16, 0.005), propMaterial("plastic-black"), 0, 2.26, 0.025);
  part(g, box(0.12, 0.012, 0.005), propMaterial("plastic-black"), 0.05, 2.2, 0.025);
  return g;
}

export function registerOfficeFurniture(): void {
  registerFurniture("desk", desk);
  registerFurniture("workstation", workstation);
  registerFurniture("cubicle", cubicle);
  registerFurniture("exec-desk", execDesk);
  registerFurniture("chair", chair);
  registerFurniture("guest-chair", guestChair);
  registerFurniture("monitor", (ctx) => monitor(0.62, ctx.lighting !== undefined));
  registerFurniture("conference-table", conferenceTable);
  registerFurniture("whiteboard", whiteboard);
  registerFurniture("bookshelf", bookshelf);
  registerFurniture("filing-cabinet", filingCabinet);
  registerFurniture("server-rack", serverRack);
  registerFurniture("wall-screen", wallScreen);
  registerFurniture("ticker-wall", tickerWall);
  registerFurniture("printer", printer);
  registerFurniture("water-cooler", waterCooler);
  registerFurniture("reception-desk", receptionDesk);
  registerFurniture("corkboard", corkboard);
  registerFurniture("clock", wallClock);
  aliasFurniture("screen", "wall-screen");
  aliasFurniture("tv", "wall-screen");
  aliasFurniture("office-chair", "chair");
  aliasFurniture("trading-desk", "workstation");
}
