/** Decor, lighting fixtures, plants and exterior pieces. */
import * as THREE from "three";
import { colorMaterial, propMaterial } from "../materials";
import { setSeats } from "./office";
import { box, cone, cyl, lathe, part, plane, rbox, sphere, torus, type FurnitureBuildContext, registerFurniture, aliasFurniture } from "./registry";

/** Leaf blade geometry (curved, double-sided) — shared. */
let leafGeo: THREE.BufferGeometry | null = null;
function leaf(): THREE.BufferGeometry {
  if (leafGeo) return leafGeo;
  const g = new THREE.PlaneGeometry(0.14, 0.5, 2, 6);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) + 0.25; // 0..0.5
    const t = y / 0.5;
    const x = p.getX(i) * Math.sin(Math.PI * Math.min(1, t * 1.05 + 0.05));
    p.setXYZ(i, x, y, -0.25 * t * t + Math.abs(p.getX(i)) * 0.4);
  }
  g.computeVertexNormals();
  g.userData.shared = true;
  leafGeo = g;
  return g;
}

let frondGeo: THREE.BufferGeometry | null = null;
function frond(): THREE.BufferGeometry {
  if (frondGeo) return frondGeo;
  const g = new THREE.PlaneGeometry(0.5, 1.8, 4, 12);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) + 0.9;
    const t = y / 1.8;
    const w = Math.sin(Math.PI * Math.min(1, t * 1.1)) * (1 - t * 0.3);
    const x = p.getX(i) * w;
    p.setXYZ(i, x, y * 0.9, -0.9 * t * t + Math.abs(x) * 0.3);
  }
  g.computeVertexNormals();
  g.userData.shared = true;
  frondGeo = g;
  return g;
}

function pottedPlant(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const big = (ctx.item.scale ?? 1) >= 1;
  part(g, lathe("pot", [[0, 0], [0.16, 0], [0.2, 0.36], [0.21, 0.38], [0.19, 0.38], [0, 0.36]], 24), propMaterial("pot", ctx.item.color), 0, 0, 0);
  part(g, cyl(0.18, 0.18, 0.02, 20), propMaterial("soil"), 0, 0.36, 0);
  const lm = [propMaterial("leaf"), propMaterial("leaf-dark")];
  const n = big ? 16 : 10;
  for (let i = 0; i < n; i++) {
    const a = i * 2.39996;
    const tilt = 0.25 + (i % 4) * 0.18;
    const l = part(g, leaf(), lm[i % 2]!, 0, 0.36, 0);
    l.rotation.set(-tilt, a, 0, "YXZ");
    l.scale.setScalar(big ? 1.4 + (i % 3) * 0.25 : 1);
  }
  return g;
}

function palm(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const trunkMat = colorMaterial(0x7a5a3a, 0.95);
  const H = 3.2 * (ctx.item.scale ?? 1) > 0 ? 3.2 : 3.2;
  // segmented, gently curved trunk
  for (let i = 0; i < 10; i++) {
    const t = i / 10;
    part(g, cyl(0.11 - t * 0.04, 0.13 - t * 0.04, H / 10 + 0.02, 10), trunkMat, Math.sin(t * 1.4) * 0.35, (i + 0.5) * (H / 10), 0);
  }
  const top = new THREE.Vector3(Math.sin(1.4) * 0.35, H, 0);
  for (let i = 0; i < 11; i++) {
    const f = part(g, frond(), propMaterial(i % 2 ? "leaf" : "leaf-dark"), top.x, top.y, top.z);
    f.rotation.set(-0.5 - (i % 3) * 0.25, (i / 11) * Math.PI * 2, 0, "YXZ");
  }
  for (let i = 0; i < 4; i++) part(g, sphere(0.07, 10, 8), colorMaterial(0x5a4020, 0.7), top.x + Math.sin(i * 1.6) * 0.1, top.y - 0.1, Math.cos(i * 1.6) * 0.1);
  return g;
}

function tree(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(0.12, 0.18, 2.2, 10), colorMaterial(0x4a3524, 0.95), 0, 1.1, 0);
  const crown = colorMaterial(ctx.item.color ?? 0x2f5e2a, 0.85);
  const crown2 = colorMaterial(0x3d7434, 0.85);
  const blobs: Array<[number, number, number, number]> = [[0, 2.8, 0, 1.1], [0.6, 2.4, 0.3, 0.8], [-0.5, 2.5, -0.3, 0.85], [0.1, 3.4, -0.2, 0.75], [-0.2, 2.3, 0.6, 0.7]];
  blobs.forEach(([x, y, z, r], i) => part(g, sphere(r, 16, 12), i % 2 ? crown2 : crown, x, y, z));
  return g;
}

function bush(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const m = colorMaterial(ctx.item.color ?? 0x2f6a2c, 0.9);
  for (let i = 0; i < 4; i++) part(g, sphere(0.45 - i * 0.05, 14, 10), m, Math.sin(i * 2) * 0.35, 0.35, Math.cos(i * 2) * 0.25);
  return g;
}

function hedge(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(3, 1.0, 0.7, 0.2, 3), colorMaterial(ctx.item.color ?? 0x2b5e28, 0.95), 0, 0.5, 0);
  return g;
}

function trophy(ctx: FurnitureBuildContext): THREE.Object3D {
  // Trophy cabinet with gold cups
  const g = new THREE.Group();
  const wood = propMaterial("dark-wood");
  part(g, rbox(1.2, 0.9, 0.45, 0.02, 2), wood, 0, 0.45, 0);
  part(g, rbox(1.2, 1.0, 0.4, 0.01, 1), propMaterial("glass"), 0, 1.4, 0);
  part(g, rbox(1.22, 0.04, 0.45, 0.01, 1), wood, 0, 1.92, 0);
  part(g, box(1.15, 0.02, 0.38), propMaterial("glass"), 0, 1.4, 0);
  const gold = propMaterial("gold", ctx.item.color);
  const cup = lathe("cup", [[0, 0], [0.07, 0], [0.07, 0.02], [0.015, 0.04], [0.015, 0.12], [0.06, 0.14], [0.09, 0.26], [0.085, 0.27], [0.05, 0.16], [0, 0.15]], 24);
  for (let i = 0; i < 3; i++) part(g, cup, gold, -0.35 + i * 0.35, 0.92, 0).scale.setScalar(i === 1 ? 1.4 : 1);
  for (let i = 0; i < 4; i++) part(g, rbox(0.12, 0.16, 0.03, 0.01, 1), i % 2 ? propMaterial("brass") : gold, -0.4 + i * 0.27, 1.5, 0, 0.1 * (i - 1.5));
  g.userData.light = { color: 0xffe0a0, intensity: 0.5, distance: 2, y: 1.7 };
  return g;
}

function globe(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const wood = propMaterial("dark-wood");
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    part(g, cyl(0.02, 0.025, 0.65, 8), wood, Math.sin(a) * 0.18, 0.32, Math.cos(a) * 0.18, 0, Math.cos(a) * 0.18, -Math.sin(a) * 0.18);
  }
  part(g, torus(0.3, 0.015, 8, 40), propMaterial("brass"), 0, 0.95, 0, 0, Math.PI / 2);
  const sph = new THREE.Mesh(sphere(0.27, 32, 24), globeMaterial(ctx.item.color));
  sph.position.y = 0.95;
  sph.rotation.z = 0.41;
  sph.castShadow = true;
  sph.userData.dynamic = true;
  sph.userData.spin = 0.15;
  g.add(sph);
  return g;
}

let globeTex: THREE.Texture | null = null;
function globeMaterial(color?: string): THREE.Material {
  if (typeof document !== "undefined" && !globeTex) {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 256;
    const x = c.getContext("2d");
    if (x) {
      x.fillStyle = "#d9c79a";
      x.fillRect(0, 0, 512, 256);
      x.fillStyle = "#6a7f4a";
      let s = 3;
      const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      for (let i = 0; i < 26; i++) {
        x.beginPath();
        const cx = r() * 512;
        const cy = 40 + r() * 176;
        for (let k = 0; k < 9; k++) {
          const a = (k / 9) * Math.PI * 2;
          const rr = 18 + r() * 36;
          const px = cx + Math.cos(a) * rr * 1.4;
          const py = cy + Math.sin(a) * rr;
          if (k) x.lineTo(px, py);
          else x.moveTo(px, py);
        }
        x.fill();
      }
      x.strokeStyle = "rgba(80,50,20,0.25)";
      for (let i = 0; i < 12; i++) {
        x.beginPath();
        x.moveTo((i * 512) / 12, 0);
        x.lineTo((i * 512) / 12, 256);
        x.stroke();
      }
    }
    globeTex = new THREE.CanvasTexture(c);
    globeTex.colorSpace = THREE.SRGBColorSpace;
  }
  return new THREE.MeshPhysicalMaterial({ color: color ?? 0xffffff, map: globeTex, roughness: 0.35, clearcoat: 0.6 });
}

function chandelier(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const gold = propMaterial("gold", ctx.item.color);
  const Y = 2.45;
  part(g, cyl(0.008, 0.008, 0.5, 6), gold, 0, Y + 0.25, 0);
  part(g, sphere(0.08, 16, 12), gold, 0, Y, 0);
  part(g, torus(0.45, 0.015, 8, 48), gold, 0, Y - 0.12, 0, 0, Math.PI / 2);
  part(g, torus(0.28, 0.012, 8, 40), gold, 0, Y + 0.02, 0, 0, Math.PI / 2);
  const crystal = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0, metalness: 0, transparent: true, opacity: 0.6, clearcoat: 1, emissive: 0xffe6c0, emissiveIntensity: 0.25 });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    part(g, cyl(0.02, 0.02, 0.1, 8), propMaterial("ceramic"), Math.sin(a) * 0.45, Y - 0.06, Math.cos(a) * 0.45);
    part(g, sphere(0.035, 10, 8), propMaterial("emissive-warm"), Math.sin(a) * 0.45, Y + 0.02, Math.cos(a) * 0.45).castShadow = false;
    part(g, cone(0.025, 0.12, 6), crystal, Math.sin(a + 0.26) * 0.4, Y - 0.25, Math.cos(a + 0.26) * 0.4, 0, Math.PI).castShadow = false;
  }
  g.userData.light = { color: 0xffd8a8, intensity: 1.3, distance: 7, y: Y - 0.2 };
  g.userData.blocks = false;
  return g;
}

function pendantLight(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(0.004, 0.004, 0.9, 6), propMaterial("black-metal"), 0, 2.4, 0);
  part(g, lathe("dome", [[0, 0.25], [0.03, 0.25], [0.24, 0.04], [0.25, 0], [0.23, 0], [0.02, 0.22], [0, 0.22]], 32), propMaterial("black-metal", ctx.item.color), 0, 1.72, 0);
  part(g, sphere(0.06, 12, 8), propMaterial("emissive-warm"), 0, 1.74, 0).castShadow = false;
  g.userData.light = { color: 0xffcf90, intensity: 2.2, distance: 5, y: 1.6 };
  g.userData.blocks = false;
  return g;
}

function floorLamp(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(0.16, 0.18, 0.03, 24), propMaterial("black-metal"), 0, 0.015, 0);
  part(g, cyl(0.012, 0.012, 1.5, 8), propMaterial("brass"), 0, 0.77, 0);
  const shadeMat = new THREE.MeshStandardMaterial({ color: ctx.item.color ?? 0xf3e6cc, emissive: 0xffc070, emissiveIntensity: 0.9, roughness: 0.9, side: THREE.DoubleSide });
  part(g, cyl(0.16, 0.22, 0.3, 24, ), shadeMat, 0, 1.55, 0).castShadow = false;
  g.userData.light = { color: 0xffc98a, intensity: 1.4, distance: 4, y: 1.5 };
  return g;
}

function painting(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(1.3, 0.9, 0.05, 0.01, 1), propMaterial("gold"), 0, 1.6, 0);
  part(g, box(1.18, 0.78, 0.01), paintingMaterial(ctx.item.id, ctx.item.color), 0, 1.6, 0.028);
  return g;
}

function paintingMaterial(seed: string, color?: string): THREE.Material {
  if (typeof document === "undefined") return colorMaterial(color ?? 0x335577, 0.8);
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 170;
  const x = c.getContext("2d")!;
  let s = [...seed].reduce((a, ch) => a + ch.charCodeAt(0), 7);
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const pal = [["#1b2a4a", "#d4af37", "#e8e0d0"], ["#4a1b1b", "#e0a060", "#f0e8d8"], ["#123a2a", "#9fd0a8", "#f2efe6"]][Math.floor(r() * 3)]!;
  x.fillStyle = color ?? pal[0]!;
  x.fillRect(0, 0, 256, 170);
  for (let i = 0; i < 7; i++) {
    x.fillStyle = pal[1 + (i % 2)]!;
    x.globalAlpha = 0.5 + r() * 0.4;
    if (r() > 0.5) {
      x.beginPath();
      x.arc(r() * 256, r() * 170, 10 + r() * 50, 0, Math.PI * 2);
      x.fill();
    } else x.fillRect(r() * 256, r() * 170, 20 + r() * 90, 6 + r() * 40);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({ map: t, roughness: 0.75 });
}

/** Illuminated sign ("AGENT OFFICE") — text from item.color? no: from item.id suffix after "sign-". */
function sign(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const text = (ctx.room?.name && ctx.room.kind === "lobby" ? "AGENT OFFICE" : ctx.room?.name ?? "AGENT OFFICE").toUpperCase();
  part(g, rbox(3.2, 0.9, 0.08, 0.02, 2), propMaterial("dark-wood"), 0, 1.9, 0);
  const tex = textTexture(text, ctx.item.color ?? "#ffd27a");
  const m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: tex ? 0.95 : 0, transparent: true, alphaMap: tex ?? null });
  const p = new THREE.Mesh(plane(3.0, 0.75), m);
  p.position.set(0, 1.9, 0.045);
  p.userData.dynamic = true;
  g.add(p);
  g.userData.light = { color: 0xffd27a, intensity: 0.35, distance: 3, y: 1.9, z: 0.5 };
  return g;
}

function textTexture(text: string, color: string): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 256;
  const x = c.getContext("2d")!;
  x.fillStyle = "#000";
  x.fillRect(0, 0, 1024, 256);
  x.fillStyle = color;
  let size = 120;
  x.font = `800 ${size}px Inter, system-ui, sans-serif`;
  while (x.measureText(text).width > 940 && size > 30) {
    size -= 6;
    x.font = `800 ${size}px Inter, system-ui, sans-serif`;
  }
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.shadowColor = color;
  x.shadowBlur = 18;
  x.fillStyle = "#ffffff";
  x.fillText(text, 512, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function piano(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const lac = new THREE.MeshPhysicalMaterial({ color: ctx.item.color ?? 0x0a0a0c, roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.05 });
  const shape = new THREE.Shape();
  shape.moveTo(-0.75, 0);
  shape.lineTo(0.75, 0);
  shape.lineTo(0.75, -0.6);
  shape.bezierCurveTo(0.75, -1.4, 0.1, -1.1, -0.1, -1.9);
  shape.lineTo(-0.75, -1.9);
  shape.lineTo(-0.75, 0);
  const body = new THREE.ExtrudeGeometry(shape, { depth: 0.32, bevelEnabled: true, bevelSize: 0.02, bevelThickness: 0.02, bevelSegments: 2 });
  body.rotateX(Math.PI / 2);
  const b = part(g, body, lac, 0, 1.0, 0.3);
  b.userData.ownGeometry = true;
  part(g, box(1.4, 0.04, 0.16), propMaterial("plastic-white"), 0, 0.72, 0.4);
  for (let i = 0; i < 20; i++) part(g, box(0.02, 0.02, 0.09), propMaterial("plastic-black"), -0.65 + i * 0.07, 0.75, 0.37);
  for (const p of [[-0.6, 0.15], [0.6, 0.15], [0, -1.4]] as const) part(g, cyl(0.04, 0.05, 0.68, 10), lac, p[0], 0.34, p[1] + 0.3);
  const lid = part(g, box(1.4, 0.02, 1.6), lac, 0, 1.4, -0.45, 0, -0.5);
  lid.castShadow = true;
  return g;
}

function staircase(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const step = propMaterial("marble");
  const rail = propMaterial("gold", ctx.item.color);
  for (let i = 0; i < 12; i++) {
    part(g, rbox(2.2 - i * 0.02, 0.18, 0.32, 0.02, 2), step, 0, 0.09 + i * 0.18, -i * 0.3);
  }
  for (const s of [-1, 1]) {
    const len = Math.hypot(12 * 0.3, 12 * 0.18);
    part(g, cyl(0.025, 0.025, len, 8), rail, s * 1.05, 0.9 + 1.1, -1.65, 0, Math.PI / 2 - Math.atan2(0.18, 0.3));
    for (let i = 0; i < 12; i += 2) part(g, cyl(0.012, 0.012, 0.9, 6), rail, s * 1.05, 0.18 * i + 0.6, -i * 0.3);
  }
  return g;
}

function statue(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, rbox(0.6, 0.9, 0.6, 0.02, 2), propMaterial("black-marble"), 0, 0.45, 0);
  const gold = propMaterial("gold", ctx.item.color);
  part(g, lathe("statue", [[0, 0], [0.2, 0], [0.2, 0.05], [0.1, 0.1], [0.14, 0.5], [0.08, 0.7], [0.12, 0.8], [0.06, 0.95], [0, 0.98]], 28), gold, 0, 0.9, 0);
  part(g, sphere(0.1, 20, 14), gold, 0, 1.95, 0);
  return g;
}

// ── Exterior ────────────────────────────────────────────────────────────────

function poolWater(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const W = 6;
  const D = 3;
  // tiled coping + basin; water surface is dynamic (shader ripple via normal scroll)
  part(g, rbox(W + 0.5, 0.12, D + 0.5, 0.03, 2), propMaterial("stone"), 0, 0.06, 0);
  const basin = part(g, box(W, 0.02, D), colorMaterial(0x1d8fb3, 0.3), 0, 0.12, 0);
  basin.receiveShadow = true;
  const water = new THREE.Mesh(box(W - 0.02, 0.01, D - 0.02), waterMaterial(ctx.item.color));
  water.position.y = 0.13;
  water.userData.dynamic = true;
  water.userData.water = true;
  water.receiveShadow = true;
  g.add(water);
  g.userData.light = { color: 0x5fd0ff, intensity: 1.2, distance: 5, y: 0.3 };
  g.userData.blocks = true;
  return g;
}

function waterMaterial(color?: string): THREE.MeshPhysicalMaterial {
  const m = new THREE.MeshPhysicalMaterial({ color: color ?? 0x27b6d8, roughness: 0.04, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, transparent: true, opacity: 0.85, emissive: 0x0a4a66, emissiveIntensity: 0.6, envMapIntensity: 2 });
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const x = c.getContext("2d")!;
    x.fillStyle = "#8080ff";
    x.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 400; i++) {
      x.fillStyle = `rgba(${100 + Math.random() * 60},${100 + Math.random() * 60},255,0.25)`;
      x.beginPath();
      x.ellipse(Math.random() * 256, Math.random() * 256, 6 + Math.random() * 14, 3 + Math.random() * 6, Math.random() * 3, 0, Math.PI * 2);
      x.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(3, 1.5);
    m.normalMap = t;
    m.normalScale.set(0.35, 0.35);
    m.userData.scrollTexture = t;
  }
  return m;
}

function sunLounger(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const frame = propMaterial("teak");
  part(g, rbox(0.7, 0.06, 1.3, 0.02, 2), frame, 0, 0.32, 0.25);
  part(g, rbox(0.7, 0.06, 0.7, 0.02, 2), frame, 0, 0.55, -0.6, 0, 0.6);
  part(g, rbox(0.64, 0.06, 1.25, 0.03, 2), propMaterial("fabric-cream", ctx.item.color), 0, 0.38, 0.25);
  for (const sx of [-1, 1]) for (const z of [-0.3, 0.8]) part(g, box(0.05, 0.3, 0.05), frame, sx * 0.3, 0.15, z);
  part(g, rbox(0.5, 0.1, 0.25, 0.05, 3), propMaterial("fabric-cream"), 0, 0.72, -0.72, 0, 0.6);
  setSeats(g, [{ x: 0, z: 0.1, rot: 0 }]);
  return g;
}

function umbrella(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(0.25, 0.3, 0.08, 20), propMaterial("stone"), 0, 0.04, 0);
  part(g, cyl(0.025, 0.025, 2.4, 8), propMaterial("teak"), 0, 1.2, 0);
  const canopy = new THREE.MeshPhysicalMaterial({ color: ctx.item.color ?? 0xefe6d2, roughness: 0.9, sheen: 0.5, side: THREE.DoubleSide });
  part(g, cone(1.3, 0.45, 8), canopy, 0, 2.35, 0);
  return g;
}

function fountain(): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(1.3, 1.4, 0.45, 40), propMaterial("stone"), 0, 0.22, 0);
  const w = new THREE.Mesh(cyl(1.18, 1.18, 0.02, 40), waterMaterial());
  w.position.y = 0.4;
  w.userData.dynamic = true;
  g.add(w);
  part(g, lathe("fountain", [[0, 0], [0.18, 0], [0.12, 0.6], [0.5, 0.9], [0.52, 0.95], [0.1, 0.95], [0.08, 1.3], [0, 1.3]], 28), propMaterial("stone"), 0, 0.4, 0);
  return g;
}

function streetLamp(): THREE.Object3D {
  const g = new THREE.Group();
  part(g, cyl(0.06, 0.09, 3.6, 10), propMaterial("black-metal"), 0, 1.8, 0);
  part(g, rbox(0.3, 0.12, 0.3, 0.03, 2), propMaterial("black-metal"), 0, 3.6, 0);
  part(g, box(0.24, 0.02, 0.24), propMaterial("emissive-warm"), 0, 3.53, 0).castShadow = false;
  g.userData.light = { color: 0xffc98a, intensity: 3, distance: 9, y: 3.4, exterior: true };
  return g;
}

function bench(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  for (let i = 0; i < 4; i++) part(g, rbox(1.6, 0.03, 0.09, 0.01, 1), propMaterial("teak", ctx.item.color), 0, 0.45, -0.15 + i * 0.1);
  for (let i = 0; i < 3; i++) part(g, rbox(1.6, 0.09, 0.03, 0.01, 1), propMaterial("teak", ctx.item.color), 0, 0.6 + i * 0.11, -0.22, 0, -0.15);
  for (const s of [-1, 1]) part(g, rbox(0.05, 0.45, 0.45, 0.01, 1), propMaterial("black-metal"), s * 0.7, 0.225, 0);
  setSeats(g, [{ x: -0.4, z: 0, rot: 0 }, { x: 0.4, z: 0, rot: 0 }]);
  return g;
}

function rock(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const geo = new THREE.IcosahedronGeometry(0.5, 1);
  const p = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const f = 0.8 + ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1 * 0.35;
    p.setXYZ(i, p.getX(i) * f, Math.max(-0.1, p.getY(i) * f * 0.7), p.getZ(i) * f);
  }
  geo.computeVertexNormals();
  const m = part(g, geo, colorMaterial(ctx.item.color ?? 0x7d776d, 0.9), 0, 0.2, 0);
  m.userData.ownGeometry = true;
  return g;
}

function car(ctx: FurnitureBuildContext): THREE.Object3D {
  const g = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({ color: ctx.item.color ?? 0x111114, roughness: 0.25, metalness: 0.6, clearcoat: 1, clearcoatRoughness: 0.05 });
  part(g, rbox(1.9, 0.55, 4.4, 0.2, 4), paint, 0, 0.55, 0);
  part(g, rbox(1.7, 0.5, 2.2, 0.22, 4), paint, 0, 1.0, -0.2);
  part(g, rbox(1.72, 0.42, 2.0, 0.18, 3), propMaterial("glass"), 0, 1.02, -0.2);
  for (const sx of [-1, 1]) for (const sz of [-1.4, 1.4]) part(g, cyl(0.36, 0.36, 0.25, 24), propMaterial("rubber"), sx * 0.88, 0.36, sz, 0, 0, Math.PI / 2);
  for (const sx of [-0.6, 0.6]) part(g, box(0.4, 0.1, 0.02), propMaterial("emissive-cool"), sx, 0.68, 2.21).castShadow = false;
  for (const sx of [-0.6, 0.6]) part(g, box(0.4, 0.1, 0.02), colorMaterial(0x200000, 0.3, 0, 0xff2020, 2), sx, 0.7, -2.21).castShadow = false;
  return g;
}

function sculptureSign(ctx: FurnitureBuildContext): THREE.Object3D {
  // Freestanding monument sign at the entrance path.
  const g = new THREE.Group();
  part(g, rbox(2.6, 0.9, 0.4, 0.05, 3), propMaterial("black-marble"), 0, 0.45, 0);
  const tex = textTexture((ctx.room?.name ?? "AGENT OFFICE").toUpperCase(), "#ffd27a");
  const m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: tex ? 2 : 0, transparent: true, alphaMap: tex ?? null });
  const p = new THREE.Mesh(plane(2.4, 0.6), m);
  p.position.set(0, 0.5, 0.205);
  p.userData.dynamic = true;
  g.add(p);
  return g;
}

export function registerDecorFurniture(): void {
  registerFurniture("plant", pottedPlant);
  registerFurniture("palm", palm);
  registerFurniture("tree", tree);
  registerFurniture("bush", bush);
  registerFurniture("hedge", hedge);
  registerFurniture("trophy", trophy);
  registerFurniture("globe", globe);
  registerFurniture("chandelier", chandelier);
  registerFurniture("pendant-light", pendantLight);
  registerFurniture("lamp", floorLamp);
  registerFurniture("painting", painting);
  registerFurniture("sign", sign);
  registerFurniture("piano", piano);
  registerFurniture("staircase", staircase);
  registerFurniture("statue", statue);
  registerFurniture("pool-water", poolWater);
  registerFurniture("sun-lounger", sunLounger);
  registerFurniture("umbrella", umbrella);
  registerFurniture("fountain", fountain);
  registerFurniture("street-lamp", streetLamp);
  registerFurniture("bench", bench);
  registerFurniture("rock", rock);
  registerFurniture("car", car);
  registerFurniture("monument-sign", sculptureSign);
  aliasFurniture("floor-lamp", "lamp");
  aliasFurniture("pool", "pool-water");
  aliasFurniture("trophy-case", "trophy");
  aliasFurniture("art", "painting");
  aliasFurniture("lounger", "sun-lounger");
}

export { leaf as leafGeometry };
