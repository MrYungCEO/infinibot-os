/**
 * Office lighting rig + world surroundings.
 *
 *   - a small warm room as environment map for reflections and fill;
 *   - sun / moon with soft shadows that only gets in through windows and
 *     skylights (sunBlocker), so it draws window patterns on the floor;
 *   - pendant light for every room from one baked texture (room-light.ts), plus
 *     a few real point lights for lamps the furniture brings along;
 *   - overview: the building on its base in front of a warm studio backdrop;
 *   - walking: sky, stars, fog and the land outside (grass / city skyline /
 *     ocean / jungle).
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Backdrop, sunBlocker } from "./backdrop";
import { colorMaterial, propMaterial, rng, surfaceMaterial } from "./materials";
import { LightMaps, lampPlan } from "./native/gpu-bake";
import { detailTexture, paintSurfaces } from "./native/patterns";
import { shared } from "./native/shaders";
import { BASE_TOP } from "./sunlight";
import { lampGain } from "./room-light";
import type { BuiltOffice, LightRequest } from "./scene-builder";
import { MODES, type ModeSpec } from "./lighting-modes";
import type { LightingMode, OfficeLayout } from "./types";

/** Candela per unit of a LightRequest intensity (physically based lights, decay 2). */
const LIGHT_SCALE = 14;
/** Pendant texture → scene light. */
const LAMP_GAIN = 1.5;
/** Lawn level: the building and its terrace stand a step above it. */
const GROUND_Y = -0.62;
/** Terrace width around the plan (metres). */
const TERRACE = 1.3;

/** One tree crown: seven faceted clumps, darker underneath, so a tree reads as leaves instead of a ball. */
function leafyCrown(): THREE.BufferGeometry {
  const r = rng(11);
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 7; i++) {
    const g = new THREE.IcosahedronGeometry(i ? 0.5 + r() * 0.16 : 0.72, 1);
    const a = i * 1.05;
    if (i) g.translate(Math.cos(a) * 0.55, -0.22 + r() * 0.75, Math.sin(a) * 0.55);
    parts.push(g);
  }
  const g = mergeGeometries(parts);
  for (const p of parts) p.dispose();
  const pos = g.attributes.position!;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const v = 0.5 + 0.5 * THREE.MathUtils.smoothstep(pos.getY(i), -0.7, 0.9);
    col.set([v, v, v * 0.92], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  return g;
}

/** What polished wood, brass and glass reflect: a warm room with bright windows and lamps. */
function warmRoom(): THREE.Scene {
  const s = new THREE.Scene();
  const glow = (w: number, h: number, d: number, x: number, y: number, z: number, c: number, k: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), side: THREE.DoubleSide }));
    m.position.set(x, y, z);
    s.add(m);
  };
  glow(20, 9, 20, 0, 3, 0, 0x9a7458, 0.75);
  glow(19, 0.1, 19, 0, -1.4, 0, 0x5a321c, 0.8);
  glow(19, 0.1, 19, 0, 7.4, 0, 0xcdb294, 1.1);
  for (const x of [-6, -1.5, 3]) glow(3, 3.6, 0.1, x, 2.6, 9.8, 0xfff0d8, 9);
  for (const z of [-4, 2]) glow(0.1, 3.6, 3.4, -9.8, 2.6, z, 0xffe2b8, 8);
  for (const x of [-5, 0, 5]) for (const z of [-5, 0, 5]) glow(0.9, 0.5, 0.9, x, 5.4, z, 0xffb060, 14);
  return s;
}

export class LightingRig {
  readonly group = new THREE.Group();
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  private points: Array<{ light: THREE.PointLight; req: LightRequest }> = [];
  private sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private stars: THREE.Points;
  /** Base the building stands on (always) and the land around it (walking only). */
  private base = new THREE.Group();
  private exterior = new THREE.Group();
  private backdrop = new Backdrop(GROUND_Y);
  private blocker: THREE.Mesh | null = null;
  private lamps: LightMaps | null = null;
  private envRT: THREE.WebGLRenderTarget | null = null;
  mode: LightingMode = "night";
  private current: ModeSpec = { ...MODES.night };
  private target: ModeSpec = MODES.night;
  private shadowSize = 2048;
  /** Set by the scene from camera distance (1 = close, → 0.4 far). */
  fogScale = 1;

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGLRenderer) {
    this.group.name = "lighting";
    scene.add(this.group);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = warmRoom();
    this.envRT = pmrem.fromScene(room, 0.03);
    room.traverse((o) => {
      (o as THREE.Mesh).geometry?.dispose();
      ((o as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
    });
    scene.environment = this.envRT.texture;
    pmrem.dispose();

    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.radius = 4;
    this.group.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 0.5);
    this.group.add(this.hemi);

    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { top: { value: new THREE.Color() }, bottom: { value: new THREE.Color() }, glow: { value: new THREE.Color() }, sunDir: { value: new THREE.Vector3(0, 1, 0) } },
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 top; uniform vec3 bottom; uniform vec3 glow; uniform vec3 sunDir; varying vec3 vDir;
        void main(){ float h = clamp(vDir.y*1.4+0.15,0.0,1.0); vec3 c = mix(bottom, top, pow(h,0.8));
          float s = max(dot(normalize(vDir), normalize(sunDir)),0.0); c += glow * pow(s, 18.0) * 0.6 + glow * pow(s, 400.0) * 2.0;
          gl_FragColor = vec4(c,1.0); }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(400, 32, 16), this.skyMat);
    this.sky.name = "sky";
    this.sky.renderOrder = -10;
    this.group.add(this.sky);

    const starGeo = new THREE.BufferGeometry();
    const r = rng(99);
    const pts: number[] = [];
    for (let i = 0; i < 1600; i++) {
      const th = r() * Math.PI * 2;
      const ph = Math.acos(r() * 0.9 + 0.08);
      pts.push(Math.sin(ph) * Math.cos(th) * 380, Math.cos(ph) * 380, Math.sin(ph) * Math.sin(th) * 380);
    }
    starGeo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    this.stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 1.4, sizeAttenuation: false, transparent: true, opacity: 1, fog: false, depthWrite: false }));
    this.group.add(this.stars);
    this.exterior.visible = this.sky.visible = false;
    this.group.add(this.base, this.exterior, this.backdrop.mesh);
    scene.fog = new THREE.FogExp2(0x000000, 0.01);
  }

  /** Fit shadows + create point lights for a freshly built office. */
  attach(office: BuiltOffice, layout: OfficeLayout, maxLights: number, shadows: boolean, shadowSize = 2048): void {
    for (const p of this.points) p.light.removeFromParent();
    this.points = [];
    this.shadowSize = shadowSize;
    // Pendants and room light come from the lamp texture; the brightest furniture lamps are real.
    const ranked = office.lights
      .filter((r) => !r.ambient)
      .map((r) => ({ r, pri: r.intensity }))
      .sort((a, b) => b.pri - a.pri)
      .slice(0, maxLights);
    for (const { r } of ranked) {
      const l = new THREE.PointLight(r.color, 0, r.distance * 1.6, 2);
      l.position.copy(r.position);
      l.castShadow = false;
      this.group.add(l);
      this.points.push({ light: l, req: r });
    }
    const b = office.bounds;
    const size = b.getSize(new THREE.Vector3());
    const c = b.getCenter(new THREE.Vector3());
    const half = Math.max(size.x, size.z) * 0.62 + 4;
    const cam = this.sun.shadow.camera as THREE.OrthographicCamera;
    cam.left = -half;
    cam.right = half;
    cam.top = half;
    cam.bottom = -half;
    cam.near = 1;
    cam.far = 200;
    cam.updateProjectionMatrix();
    this.sun.target.position.copy(c);
    this.sun.castShadow = shadows;
    this.sun.shadow.mapSize.set(shadowSize, shadowSize);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
    shared.uDetail.value = detailTexture();
    this.clearLight();
    this.blocker = sunBlocker(layout, office);
    this.group.add(this.blocker);
    this.lamps = new LightMaps(lampPlan(layout, office));
    this.lamps.draw(this.renderer, 1024);
    this.buildExterior(layout, office);
    // Everything the layout needs is known now: paint its surfaces before the first frame.
    paintSurfaces(this.renderer);
    this.applyNow();
  }

  private clearLight(): void {
    this.lamps?.dispose();
    this.lamps = null;
    if (!this.blocker) return;
    this.blocker.geometry.dispose();
    (this.blocker.material as THREE.Material).dispose();
    this.blocker.customDepthMaterial?.dispose();
    this.blocker.removeFromParent();
    this.blocker = null;
  }

  setShadows(on: boolean, size = this.shadowSize): void {
    this.sun.castShadow = on;
    if (size !== this.shadowSize) {
      this.shadowSize = size;
      this.sun.shadow.mapSize.set(size, size);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
  }

  setMode(mode: LightingMode, instant = false): void {
    this.mode = mode;
    this.target = MODES[mode];
    this.backdrop.setMode(mode);
    if (instant) {
      this.current = { ...this.target, sun: { ...this.target.sun }, hemi: { ...this.target.hemi } };
      this.applyNow();
    }
  }

  get bloomStrength(): number {
    return this.current.bloom;
  }

  get exposure(): number {
    return this.current.exposure;
  }

  /** Smooth mode transitions (≈1 s). Returns true while animating. */
  update(dt: number, t: number): boolean {
    const k = 1 - Math.exp(-dt * 3);
    const c = this.current;
    const tg = this.target;
    let moving = false;
    const lerpN = (a: number, b: number) => {
      if (Math.abs(a - b) > 1e-3) moving = true;
      return a + (b - a) * k;
    };
    const lerpC = (a: number, b: number) => {
      if (a === b) return a;
      moving = true;
      const ca = new THREE.Color(a).lerp(new THREE.Color(b), k);
      const h = ca.getHex();
      return Math.abs(h - b) < 0x030303 ? b : h;
    };
    c.skyTop = lerpC(c.skyTop, tg.skyTop);
    c.skyBottom = lerpC(c.skyBottom, tg.skyBottom);
    c.fog = lerpC(c.fog, tg.fog);
    c.fogDensity = lerpN(c.fogDensity, tg.fogDensity);
    c.sun = { color: lerpC(c.sun.color, tg.sun.color), intensity: lerpN(c.sun.intensity, tg.sun.intensity), elev: lerpN(c.sun.elev, tg.sun.elev), azim: lerpN(c.sun.azim, tg.sun.azim) };
    c.hemi = { sky: lerpC(c.hemi.sky, tg.hemi.sky), ground: lerpC(c.hemi.ground, tg.hemi.ground), intensity: lerpN(c.hemi.intensity, tg.hemi.intensity) };
    for (const key of ["env", "interior", "exterior", "exposure", "bloom", "stars", "windowGlow"] as const) c[key] = lerpN(c[key], tg[key]);
    this.applyNow(t);
    return moving;
  }

  private applyNow(t = 0): void {
    const c = this.current;
    this.skyMat.uniforms.top!.value.setHex(c.skyTop);
    this.skyMat.uniforms.bottom!.value.setHex(c.skyBottom);
    (this.scene.fog as THREE.FogExp2).color.setHex(c.fog);
    // Fog thins as the camera pulls back (phones frame from further away) so overviews stay crisp.
    (this.scene.fog as THREE.FogExp2).density = this.walking ? c.fogDensity * this.fogScale : 0;
    this.scene.environmentIntensity = c.env;
    const tc = this.sun.target.position;
    const dir = new THREE.Vector3(Math.cos(c.sun.azim) * Math.cos(c.sun.elev), Math.sin(c.sun.elev), Math.sin(c.sun.azim) * Math.cos(c.sun.elev));
    this.sun.position.copy(tc).addScaledVector(dir, 60);
    this.sun.color.setHex(c.sun.color);
    this.sun.intensity = c.sun.intensity;
    this.skyMat.uniforms.sunDir!.value.copy(dir);
    this.skyMat.uniforms.glow!.value.setHex(c.sun.color).multiplyScalar(this.mode === "night" ? 0.15 : 1);
    this.hemi.color.setHex(c.hemi.sky);
    this.hemi.groundColor.setHex(c.hemi.ground);
    this.hemi.intensity = c.hemi.intensity;
    (this.stars.material as THREE.PointsMaterial).opacity = c.stars;
    this.stars.visible = this.walking && c.stars > 0.02;
    for (const { light, req } of this.points) {
      const flicker = req.exterior ? 1 : 1 + Math.sin(t * 1.3 + light.position.x) * 0.01;
      light.intensity = req.intensity * LIGHT_SCALE * 0.55 * (req.exterior ? c.exterior : c.interior) * flicker;
      light.visible = light.intensity > 0.05;
    }
    const [lr, lg, lb] = MODES.night.bake.lamp;
    const [r, g, b] = this.target.bake.lamp;
    const k = LAMP_GAIN;
    lampGain.value.setRGB((r / lr) * k, (g / lg) * k, (b / lb) * k, THREE.LinearSRGBColorSpace);
    this.exterior.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (m?.userData?.windowGlow) m.emissiveIntensity = 0.2 + c.windowGlow * 1.6;
    });
  }

  private fade = { value: new THREE.Vector2(90, 155) };
  private walking = false;
  private owned: THREE.Material[] = [];

  /** Overview: a model in front of a backdrop. Walking: sky, horizon and the land outside. */
  setWalking(on: boolean): void {
    if (on === this.walking) return;
    this.walking = on;
    this.exterior.visible = this.sky.visible = on;
    this.backdrop.mesh.visible = !on;
    this.applyNow();
  }

  /** Dark timber base with a brass line; its top is what the office stands on (lawn, stone, deck …). */
  private buildBase(c: THREE.Vector3, size: THREE.Vector3, top: string): void {
    const w = size.x + TERRACE * 2;
    const d = size.z + TERRACE * 2;
    const y = -0.312;
    const slab = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), surfaceMaterial(top));
    const p = slab.geometry.attributes.position as THREE.BufferAttribute;
    const uv = slab.geometry.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i), -p.getZ(i));
    slab.position.set(c.x, y, c.z);
    slab.receiveShadow = true;
    slab.name = "terrace";
    const box = new THREE.Mesh(new THREE.BoxGeometry(w + 0.12, y - GROUND_Y - 0.01, d + 0.12), propMaterial("dark-wood"));
    box.position.set(c.x, (y + GROUND_Y) / 2 - 0.005, c.z);
    box.receiveShadow = true;
    this.base.add(slab, box);
    for (const s of [-1, 1]) {
      const a = new THREE.Mesh(new THREE.BoxGeometry(w + 0.16, 0.045, 0.05), propMaterial("brass"));
      a.position.set(c.x, y - 0.03, c.z + s * (d / 2 + 0.055));
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.045, d + 0.16), propMaterial("brass"));
      b.position.set(c.x + s * (w / 2 + 0.055), y - 0.03, c.z);
      this.base.add(a, b);
    }
    this.backdrop.setBase(c.x, c.z, w / 2, d / 2);
  }

  /** Foliage shaded by the vertex colours of leafyCrown(). */
  private leafMaterial(): THREE.Material {
    const m = new THREE.MeshStandardMaterial({ color: 0x4d7040, roughness: 0.95, vertexColors: true, flatShading: true });
    this.owned.push(m);
    return m;
  }

  /** Grass / city / ocean / jungle surroundings. */
  private buildExterior(layout: OfficeLayout, office: BuiltOffice): void {
    for (const ch of [...this.base.children, ...this.exterior.children]) {
      ch.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && !m.geometry.userData.shared) m.geometry.dispose();
      });
      ch.removeFromParent();
    }
    for (const m of this.owned.splice(0)) m.dispose();
    const kind = layout.exterior ?? "grass";
    const c = office.bounds.getCenter(new THREE.Vector3());
    const size = office.bounds.getSize(new THREE.Vector3());
    this.buildBase(c, size, BASE_TOP[kind] ?? "stone");
    if (kind === "none") return;
    const R = Math.max(size.x, size.z) * 0.5;
    const r = rng(7);
    const base = kind === "ocean" ? -0.34 : GROUND_Y;
    const groundKey = kind === "ocean" ? "grass" : kind === "city" ? "polished-concrete" : "grass";
    const gGeo = new THREE.PlaneGeometry(320, 320);
    gGeo.rotateX(-Math.PI / 2);
    const uv = gGeo.attributes.uv as THREE.BufferAttribute;
    const pos = gGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, pos.getX(i), -pos.getZ(i));
    // The land fades into the sky at the horizon.
    const half = new THREE.Vector2(size.x / 2 + TERRACE, size.z / 2 + TERRACE);
    const land = surfaceMaterial(groundKey).clone();
    land.transparent = true;
    land.onBeforeCompile = (sh) => {
      sh.uniforms.uFade = this.fade;
      sh.uniforms.uHalf = { value: half };
      sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vLand;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvLand = position.xz;");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vLand;\nuniform vec2 uFade;\nuniform vec2 uHalf;")
        .replace("#include <map_fragment>", "#include <map_fragment>\ndiffuseColor.a *= 1.0 - smoothstep(uFade.x, uFade.y, length(max(abs(vLand) - uHalf, 0.0)));");
    };
    this.owned.push(land);
    const ground = new THREE.Mesh(gGeo, land);
    ground.position.set(c.x, base, c.z);
    ground.renderOrder = -5;
    ground.receiveShadow = true;
    ground.name = "ground";
    this.exterior.add(ground);

    if (kind === "ocean") {
      const sea = new THREE.Mesh(new THREE.PlaneGeometry(600, 300).rotateX(-Math.PI / 2), new THREE.MeshPhysicalMaterial({ color: 0x0f5f86, roughness: 0.06, clearcoat: 1, transparent: true, opacity: 0.94 }));
      sea.position.set(c.x, -0.5, c.z + R + 160);
      sea.name = "ocean";
      this.exterior.add(sea);
      const sand = new THREE.Mesh(new THREE.PlaneGeometry(600, 14).rotateX(-Math.PI / 2), colorMaterial(0xdcc8a0, 1));
      sand.position.set(c.x, -0.32, c.z + R + 12);
      sand.receiveShadow = true;
      this.exterior.add(sand);
    }
    if (kind === "city") {
      // Skyline ring of towers with lit windows (instanced).
      const tex = windowTexture();
      const mat = new THREE.MeshStandardMaterial({ color: 0x1a1e28, roughness: 0.4, metalness: 0.4, emissive: 0xffd9a0, emissiveMap: tex, emissiveIntensity: 1.2 });
      mat.userData.windowGlow = true;
      const n = 90;
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, n);
      const m = new THREE.Matrix4();
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + r() * 0.05;
        const dist = R + 45 + r() * 70;
        const w = 8 + r() * 14;
        const h = 20 + r() * 90;
        m.compose(new THREE.Vector3(c.x + Math.cos(a) * dist, h / 2 - 0.4, c.z + Math.sin(a) * dist), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * Math.PI), new THREE.Vector3(w, h, w * (0.7 + r() * 0.6)));
        im.setMatrixAt(i, m);
      }
      im.name = "skyline";
      // From above, towers on the viewer's side would stand in front of the office: they sink away.
      const eye = { value: new THREE.Vector3() };
      mat.onBeforeCompile = (sh) => {
        sh.uniforms.uEye = eye;
        sh.uniforms.uMid = { value: new THREE.Vector2(c.x, c.z) };
        sh.vertexShader = sh.vertexShader
          .replace("#include <common>", "#include <common>\nuniform vec3 uEye;\nuniform vec2 uMid;")
          .replace("#include <begin_vertex>", `#include <begin_vertex>
            vec2 toEye = uEye.xz - uMid;
            float side = dot(toEye / max(length(toEye), 0.001), instanceMatrix[3].xz - uMid);
            transformed *= 1.0 - smoothstep(-28.0, -8.0, side) * smoothstep(5.0, 11.0, uEye.y);`);
      };
      im.onBeforeRender = (_r, _s, cam) => void eye.value.setFromMatrixPosition(cam.matrixWorld);
      this.exterior.add(im);
    }
    // Trees ring (instanced) — grass / jungle / ocean
    if (kind !== "city") {
      const n = kind === "jungle" ? 220 : 70;
      const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.15, 0.25, 1, 8), colorMaterial(0x4a3524, 0.95), n);
      const crown = new THREE.InstancedMesh(kind === "jungle" ? new THREE.ConeGeometry(1, 1.4, 9) : leafyCrown(), kind === "jungle" ? colorMaterial(0x1f5a2a, 0.9) : this.leafMaterial(), n);
      const m = new THREE.Matrix4();
      let k = 0;
      for (let i = 0; i < n * 3 && k < n; i++) {
        const a = r() * Math.PI * 2;
        const dist = R + 7 + r() * (kind === "jungle" ? 34 : 18);
        const x = c.x + Math.cos(a) * dist * (size.x / Math.max(size.x, size.z) * 0.6 + 0.6);
        const z = c.z + Math.sin(a) * dist * (size.z / Math.max(size.x, size.z) * 0.6 + 0.6);
        if (kind === "ocean" && z > c.z + R + 4) continue;
        if (x > office.bounds.min.x - 4 && x < office.bounds.max.x + 4 && z > office.bounds.min.z - 4 && z < office.bounds.max.z + 4) continue;
        const h = 3 + r() * 4;
        m.compose(new THREE.Vector3(x, h / 2 + base, z), new THREE.Quaternion(), new THREE.Vector3(1, h, 1));
        trunk.setMatrixAt(k, m);
        const cs = 1.4 + r() * 1.6;
        m.compose(new THREE.Vector3(x, h + cs * 0.4 + base, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * 6), new THREE.Vector3(cs, cs * (kind === "jungle" ? 1.6 : 1.05), cs));
        crown.setMatrixAt(k, m);
        k++;
      }
      trunk.count = k;
      crown.count = k;
      for (const im of [trunk, crown]) {
        im.castShadow = true;
        im.receiveShadow = true;
        this.exterior.add(im);
      }
      // Distant hills silhouette
      const hills = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), colorMaterial(0x23401f, 1), 14);
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        const s = 30 + r() * 30;
        m.compose(new THREE.Vector3(c.x + Math.cos(a) * 170, -1, c.z + Math.sin(a) * 170), new THREE.Quaternion(), new THREE.Vector3(s, s * 0.35, s));
        hills.setMatrixAt(i, m);
      }
      hills.name = "hills";
      this.exterior.add(hills);
    }
  }

  dispose(): void {
    this.clearLight();
    this.backdrop.dispose();
    this.envRT?.dispose();
    this.sun.shadow.map?.dispose();
    this.sky.geometry.dispose();
    this.skyMat.dispose();
    this.stars.geometry.dispose();
    (this.stars.material as THREE.Material).dispose();
    for (const g of [this.base, this.exterior]) g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !m.geometry.userData.shared) m.geometry.dispose();
    });
    for (const m of this.owned.splice(0)) m.dispose();
    this.group.removeFromParent();
    this.scene.environment = null;
    this.scene.fog = null;
  }
}

function windowTexture(): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 128;
  const x = c.getContext("2d")!;
  x.fillStyle = "#000";
  x.fillRect(0, 0, 64, 128);
  const r = rng(5);
  for (let i = 0; i < 8; i++)
    for (let j = 0; j < 16; j++) {
      if (r() < 0.45) continue;
      x.fillStyle = r() < 0.8 ? "#ffd9a0" : "#9fd0ff";
      x.globalAlpha = 0.4 + r() * 0.6;
      x.fillRect(i * 8 + 2, j * 8 + 2, 4, 5);
    }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 4);
  return t;
}
