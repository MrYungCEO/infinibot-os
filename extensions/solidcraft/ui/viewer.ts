/**
 * <solidcraft-viewer> — three.js viewer for SolidCraft GLB frames.
 *
 *  - holo mode: transparent canvas, gradient fresnel "hologram" shader,
 *    glowing edges, scanlines, a holodesk base ring, and a scan-in sweep when
 *    a new frame arrives (you watch the part being built).
 *  - solid mode: the design's own appearance colours on a gradient backdrop.
 *  - orbit / zoom / pan (OrbitControls on pointer + wheel, so hand control's
 *    pinch-drag, scroll and zoom gestures drive it unchanged), explode
 *    slider, click-to-select bodies, fit, wireframe.
 *  - hand control: a two-finger pose moving over the viewer pans.
 */
import { css, html, LitElement, nothing } from "lit";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import { handController } from "../../../ui/src/ui/hand-control/controller.js";
import { icon } from "./icons.js";
import { withGatewayToken } from "./shared.js";

const VERT = /* glsl */ `
  varying vec3 vN;
  varying vec3 vView;
  varying float vH;
  uniform float uMinY;
  uniform float uMaxY;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vN = normalize(mat3(modelMatrix) * normal);
    vView = normalize(cameraPosition - world.xyz);
    vH = clamp((world.y - uMinY) / max(uMaxY - uMinY, 1e-4), 0.0, 1.0);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;
const FRAG = /* glsl */ `
  varying vec3 vN;
  varying vec3 vView;
  varying float vH;
  uniform vec3 uA;
  uniform vec3 uB;
  uniform float uTime;
  uniform float uReveal;
  uniform float uOpacity;
  uniform float uHi;
  void main() {
    if (vH > uReveal + 0.002) discard;
    float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vView))), 2.2);
    vec3 col = mix(uA, uB, vH);
    float scan = 0.06 * step(0.55, fract(vH * 48.0 - uTime * 0.6));
    float band = smoothstep(0.035, 0.0, abs(vH - uReveal)) * step(uReveal, 0.999);
    col += band * vec3(0.9, 1.0, 1.0) + uHi * vec3(0.35, 0.3, 0.05);
    float a = (0.16 + fres * 0.75 + scan + band * 0.8 + uHi * 0.25) * uOpacity;
    gl_FragColor = vec4(col * (0.75 + fres * 0.9), clamp(a, 0.0, 1.0));
  }
`;

interface Part {
  mesh: THREE.Mesh;
  home: THREE.Vector3;
  dir: THREE.Vector3;
  solid: THREE.Material | THREE.Material[];
  holo: THREE.ShaderMaterial;
  edges: THREE.LineSegments;
}

function cssColor(el: Element, name: string, fallback: string): THREE.Color {
  const raw = getComputedStyle(el).getPropertyValue(name).trim();
  try {
    return new THREE.Color(raw && !raw.startsWith("var(") ? raw : fallback);
  } catch {
    return new THREE.Color(fallback);
  }
}

export class SolidcraftViewer extends LitElement {
  static properties = {
    url: { type: String },
    holo: { type: Boolean, reflect: true },
    label: { type: String },
    progress: { type: Number },
    building: { type: Boolean, reflect: true },
    compact: { type: Boolean, reflect: true },
    explode: { state: true },
    mode: { state: true },
    wire: { state: true },
    spin: { state: true },
    selected: { state: true },
    loading: { state: true },
    error: { state: true },
    bodies: { state: true },
  };

  declare url: string;
  declare holo: boolean;
  declare label: string;
  declare progress: number;
  declare building: boolean;
  declare compact: boolean;
  declare explode: number;
  declare mode: "orbit" | "pan";
  declare wire: boolean;
  declare spin: boolean;
  declare selected: string;
  declare loading: boolean;
  declare error: string;
  declare bodies: number;

  private renderer?: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100_000);
  private controls?: OrbitControls;
  private root = new THREE.Group();
  private desk = new THREE.Group();
  private parts: Part[] = [];
  private outgoing: { group: THREE.Group; parts: Part[]; t0: number } | null = null;
  private size = 100;
  private fitted = false;
  private loadedUrl = "";
  private loadSeq = 0;
  private revealT0 = 0;
  private revealMs = 900;
  private raf = 0;
  private visible = true;
  private io?: IntersectionObserver;
  private ro?: ResizeObserver;
  private clock = new THREE.Clock();
  private down: { x: number; y: number } | null = null;
  private unsubHand?: () => void;
  private lastHand: { x: number; y: number } | null = null;
  private colorA = new THREE.Color("#7dd3fc");
  private colorB = new THREE.Color("#a78bfa");

  constructor() {
    super();
    this.url = "";
    this.holo = false;
    this.label = "";
    this.progress = -1;
    this.building = false;
    this.compact = false;
    this.explode = 0;
    this.mode = "orbit";
    this.wire = false;
    this.spin = false;
    this.selected = "";
    this.loading = false;
    this.error = "";
    this.bodies = 0;
  }

  static styles = css`
    :host { position: relative; display: block; min-height: 220px; border-radius: 14px; overflow: hidden; color: var(--text, #e6edf7); font-family: var(--font-body, system-ui); }
    :host(:not([holo])) { background: radial-gradient(120% 90% at 30% 10%, color-mix(in srgb, var(--accent, #7dd3fc) 16%, transparent), transparent 60%), linear-gradient(160deg, var(--panel-strong, #111a2e), var(--bg, #070b14)); border: 1px solid var(--border, #1f2a44); }
    :host([holo]) { background: transparent; }
    canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; outline: none; }
    .hud { position: absolute; left: 10px; right: 10px; top: 10px; display: flex; gap: 8px; align-items: flex-start; justify-content: space-between; pointer-events: none; }
    .chip { pointer-events: auto; display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 999px; font-size: 12px; line-height: 1.2; background: color-mix(in srgb, #050a16 62%, transparent); border: 1px solid color-mix(in srgb, var(--accent, #7dd3fc) 35%, transparent); backdrop-filter: blur(8px); max-width: 60%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chip.live { border-color: color-mix(in srgb, #34d399 60%, transparent); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #34d399; box-shadow: 0 0 8px #34d399; animation: pulse 1.1s ease-in-out infinite; }
    @keyframes pulse { 50% { opacity: .35; } }
    .bar { position: absolute; left: 0; bottom: 0; height: 2px; background: linear-gradient(90deg, var(--accent, #7dd3fc), #a78bfa); transition: width .3s ease; }
    .tools { position: absolute; left: 0; right: 0; margin-inline: auto; width: fit-content; bottom: 10px; display: flex; gap: 6px; align-items: center; padding: 6px; border-radius: 14px; background: color-mix(in srgb, #050a16 66%, transparent); border: 1px solid color-mix(in srgb, var(--accent, #7dd3fc) 28%, transparent); backdrop-filter: blur(10px); max-width: calc(100% - 20px); flex-wrap: wrap; justify-content: center; }
    button { all: unset; box-sizing: border-box; cursor: pointer; min-width: 40px; height: 40px; padding: 0 10px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 12px; color: inherit; border: 1px solid transparent; }
    button:hover { background: color-mix(in srgb, var(--accent, #7dd3fc) 14%, transparent); }
    button[aria-pressed="true"] { background: color-mix(in srgb, var(--accent, #7dd3fc) 22%, transparent); border-color: color-mix(in srgb, var(--accent, #7dd3fc) 55%, transparent); }
    button:focus-visible { outline: 2px solid var(--accent, #7dd3fc); outline-offset: 1px; }
    label.ex { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 0 6px; }
    input[type="range"] { width: 96px; accent-color: var(--accent, #7dd3fc); height: 28px; }
    :host([compact]) .tools button span { display: none; }
    .empty { position: absolute; inset: 0; display: grid; place-items: center; text-align: center; padding: 24px; font-size: 13px; color: var(--muted, #94a3b8); pointer-events: none; }
    .empty b { display: block; color: var(--text, #e6edf7); font-size: 15px; margin-bottom: 4px; }
    .err { color: var(--danger, #f87171); }
    svg { width: 16px; height: 16px; }
  `;

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubHand = handController().subscribe((s) => this.onHand(s.enabled && !s.paused ? s.state : null));
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.io?.disconnect();
    this.ro?.disconnect();
    this.unsubHand?.();
    this.controls?.dispose();
    this.disposeParts(this.parts);
    if (this.outgoing) this.disposeParts(this.outgoing.parts);
    this.renderer?.dispose();
    this.renderer = undefined;
  }

  protected firstUpdated(): void {
    const canvas = this.renderRoot.querySelector("canvas")!;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: false, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;
    // Synthetic hand pointers may not be capturable; never let that break orbiting.
    const cap = canvas.setPointerCapture.bind(canvas);
    canvas.setPointerCapture = (id: number) => {
      try {
        cap(id);
      } catch {
        /* synthetic pointer */
      }
    };
    this.colorA = cssColor(this, "--accent", "#7dd3fc");
    this.colorB = new THREE.Color("#a78bfa");
    this.scene.add(new THREE.HemisphereLight(0xdbeafe, 0x0b1020, 1.1));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(1, 2, 1.5);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x93c5fd, 0.5);
    fill.position.set(-1.5, 0.5, -1);
    this.scene.add(fill);
    this.scene.add(this.desk, this.root);
    this.camera.position.set(120, 90, 120);
    const controls = new OrbitControls(this.camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    this.controls = controls;
    this.applyMode();
    canvas.addEventListener("pointerdown", (e) => (this.down = { x: e.clientX, y: e.clientY }));
    canvas.addEventListener("pointerup", (e) => {
      if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < 6) this.pick(e.clientX, e.clientY);
      this.down = null;
    });
    this.buildDesk();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this);
    this.io = new IntersectionObserver((entries) => {
      this.visible = entries.some((x) => x.isIntersecting);
      if (this.visible) this.loop();
    });
    this.io.observe(this);
    this.resize();
    this.loop();
    if (this.url) void this.load(this.url);
  }

  protected updated(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("url") && this.renderer && this.url && this.url !== this.loadedUrl) void this.load(this.url);
    if (changed.has("holo") || changed.has("wire")) this.applyLook();
    if (changed.has("explode")) this.applyExplode();
    if (changed.has("mode")) this.applyMode();
    if (changed.has("spin") && this.controls) {
      this.controls.autoRotate = this.spin;
      this.controls.autoRotateSpeed = 1.4;
    }
    if (changed.has("holo")) this.buildDesk();
  }

  // ── public API (page, overlay, tests) ──
  fit(): void {
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 1e-6);
    const dist = r / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 1.15;
    const dir = new THREE.Vector3(1, 0.75, 1).normalize();
    this.camera.position.copy(sphere.center).addScaledVector(dir, dist);
    this.camera.near = Math.max(dist / 1000, 0.01);
    this.camera.far = dist * 50;
    this.camera.updateProjectionMatrix();
    this.controls?.target.copy(sphere.center);
    this.controls?.update();
  }

  /** Debug/test hook: what is on screen. */
  info(): Record<string, unknown> {
    return { url: this.loadedUrl, bodies: this.parts.length, explode: this.explode, mode: this.mode, holo: this.holo, selected: this.selected, size: this.size, revealing: performance.now() - this.revealT0 < this.revealMs };
  }

  // ── loading ──
  private async load(url: string): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.error = "";
    try {
      const gltf = await new GLTFLoader().loadAsync(withGatewayToken(url));
      if (seq !== this.loadSeq || !this.renderer) return;
      const group = new THREE.Group();
      group.add(gltf.scene);
      // SolidCraft models are millimetres, Z-up; glTF is Y-up, the loader already converted.
      const prev = { group: this.root, parts: this.parts };
      this.scene.remove(this.root);
      if (this.outgoing) {
        this.scene.remove(this.outgoing.group);
        this.disposeParts(this.outgoing.parts);
      }
      this.outgoing = prev.parts.length ? { ...prev, t0: performance.now() } : null;
      if (this.outgoing) this.scene.add(this.outgoing.group);
      this.root = group;
      this.scene.add(group);
      this.parts = this.collectParts(group);
      this.bodies = this.parts.length;
      this.loadedUrl = url;
      const box = new THREE.Box3().setFromObject(group);
      this.size = box.isEmpty() ? 100 : box.getSize(new THREE.Vector3()).length();
      this.revealMs = this.outgoing ? 520 : 1000;
      this.revealT0 = performance.now();
      this.applyLook();
      this.applyExplode();
      this.buildDesk();
      if (!this.fitted) {
        this.fit();
        this.fitted = true;
      }
      if (this.selected && !this.parts.some((p) => p.mesh.name === this.selected)) this.selected = "";
      this.dispatchEvent(new CustomEvent("frame-loaded", { detail: { url, bodies: this.parts.length }, bubbles: true, composed: true }));
    } catch (e) {
      if (seq === this.loadSeq) this.error = `Could not load the model: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      if (seq === this.loadSeq) this.loading = false;
    }
  }

  private collectParts(group: THREE.Group): Part[] {
    group.updateMatrixWorld(true);
    const whole = new THREE.Box3().setFromObject(group);
    const center = whole.getCenter(new THREE.Vector3());
    const span = whole.isEmpty() ? 1 : whole.getSize(new THREE.Vector3()).length();
    const out: Part[] = [];
    group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (!mesh.name) mesh.name = mesh.parent?.name || `Body${out.length + 1}`;
      const c = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
      const dir = c.sub(center);
      // A body at the middle lifts straight up when exploded.
      if (dir.length() < span * 0.03) dir.set(0, span * 0.35, 0);
      const holo = new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uA: { value: this.colorA.clone() },
          uB: { value: this.colorB.clone() },
          uTime: { value: 0 },
          uReveal: { value: 0 },
          uOpacity: { value: 1 },
          uHi: { value: 0 },
          uMinY: { value: 0 },
          uMaxY: { value: 1 },
        },
      });
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 28), new THREE.LineBasicMaterial({ color: this.colorA, transparent: true, opacity: 0.85 }));
      edges.raycast = () => {};
      mesh.add(edges);
      out.push({ mesh, home: mesh.position.clone(), dir: mesh.parent ? mesh.parent.worldToLocal(mesh.getWorldPosition(new THREE.Vector3()).add(dir)).sub(mesh.position) : dir, solid: mesh.material, holo, edges });
    });
    return out;
  }

  private disposeParts(parts: Part[]): void {
    for (const p of parts) {
      p.holo.dispose();
      p.edges.geometry.dispose();
      (p.edges.material as THREE.Material).dispose();
      p.mesh.geometry.dispose();
      for (const m of ([] as THREE.Material[]).concat(p.solid)) m.dispose();
    }
  }

  // ── look ──
  private applyLook(): void {
    const box = new THREE.Box3().setFromObject(this.root);
    const minY = box.isEmpty() ? 0 : box.min.y;
    const maxY = box.isEmpty() ? 1 : box.max.y;
    for (const p of this.parts) {
      p.holo.uniforms.uMinY.value = minY;
      p.holo.uniforms.uMaxY.value = maxY;
      p.mesh.material = this.holo ? p.holo : p.solid;
      for (const m of ([] as THREE.Material[]).concat(p.mesh.material)) {
        if ("wireframe" in m) (m as THREE.MeshStandardMaterial).wireframe = this.wire && !this.holo;
      }
      const em = p.edges.material as THREE.LineBasicMaterial;
      em.color.copy(this.holo ? this.colorA : new THREE.Color(0x0b1220));
      em.opacity = this.holo ? 0.9 : 0.55;
      if (this.holo) {
        p.mesh.renderOrder = 2;
        em.blending = THREE.AdditiveBlending;
      } else {
        em.blending = THREE.NormalBlending;
      }
      em.needsUpdate = true;
    }
    this.highlight();
  }

  private applyExplode(): void {
    const k = this.explode;
    for (const p of this.parts) p.mesh.position.copy(p.home).addScaledVector(p.dir, k * 1.4);
  }

  private applyMode(): void {
    if (!this.controls) return;
    this.controls.mouseButtons = this.mode === "pan"
      ? { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE }
      : { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.controls.touches = this.mode === "pan" ? { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE } : { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  }

  private buildDesk(): void {
    for (const c of [...this.desk.children]) {
      this.desk.remove(c);
      const m = c as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    }
    const box = new THREE.Box3().setFromObject(this.root);
    const r = box.isEmpty() ? 0.05 : Math.max(box.getSize(new THREE.Vector3()).x, box.getSize(new THREE.Vector3()).z) * 0.85 + this.size * 0.1;
    const y = box.isEmpty() ? 0 : box.min.y - this.size * 0.02;
    const cx = box.isEmpty() ? 0 : (box.min.x + box.max.x) / 2;
    const cz = box.isEmpty() ? 0 : (box.min.z + box.max.z) / 2;
    const col = this.holo ? this.colorA : new THREE.Color(0x64748b);
    const polar = new THREE.PolarGridHelper(r, 12, 4, 64, col, col);
    (polar.material as THREE.Material).transparent = true;
    (polar.material as THREE.Material).opacity = this.holo ? 0.28 : 0.18;
    polar.position.set(cx, y, cz);
    const ring = new THREE.Mesh(new THREE.RingGeometry(r * 0.98, r * 1.02, 96), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: this.holo ? 0.55 : 0.25, side: THREE.DoubleSide, blending: this.holo ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(cx, y, cz);
    this.desk.add(polar, ring);
  }

  private resize(): void {
    if (!this.renderer) return;
    const w = Math.max(this.clientWidth, 1);
    const h = Math.max(this.clientHeight, 1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private loop = (): void => {
    if (this.raf || !this.renderer) return;
    const tick = () => {
      this.raf = 0;
      if (!this.renderer || !this.visible || document.hidden) return;
      const t = this.clock.getElapsedTime();
      const now = performance.now();
      const reveal = Math.min(1, (now - this.revealT0) / this.revealMs);
      const eased = 1 - Math.pow(1 - reveal, 3);
      for (const p of this.parts) {
        p.holo.uniforms.uTime.value = t;
        p.holo.uniforms.uReveal.value = this.holo ? eased * 1.001 : 1.01;
      }
      if (this.outgoing) {
        const f = Math.min(1, (now - this.outgoing.t0) / this.revealMs);
        for (const p of this.outgoing.parts) {
          p.holo.uniforms.uOpacity.value = 1 - f;
          p.holo.uniforms.uReveal.value = 1.01;
          (p.edges.material as THREE.LineBasicMaterial).opacity = 0.9 * (1 - f);
        }
        if (f >= 1 || !this.holo) {
          this.scene.remove(this.outgoing.group);
          this.disposeParts(this.outgoing.parts);
          this.outgoing = null;
        }
      }
      this.desk.rotation.y = this.holo ? t * 0.05 : 0;
      this.controls?.update();
      this.renderer.render(this.scene, this.camera);
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  };

  // ── selection ──
  private pick(x: number, y: number): void {
    const canvas = this.renderer?.domElement;
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = ray.intersectObjects(this.parts.map((p) => p.mesh), false)[0];
    const name = hit ? (hit.object as THREE.Mesh).name : "";
    this.selected = name === this.selected ? "" : name;
    this.highlight();
    this.dispatchEvent(new CustomEvent("body-selected", { detail: { name: this.selected }, bubbles: true, composed: true }));
  }

  private highlight(): void {
    for (const p of this.parts) {
      const on = !!this.selected && p.mesh.name === this.selected;
      p.holo.uniforms.uHi.value = on ? 1 : 0;
      for (const m of ([] as THREE.Material[]).concat(p.solid)) {
        const std = m as THREE.MeshStandardMaterial;
        if (std.emissive) std.emissive.set(on ? 0x3b5bdb : 0x000000);
      }
    }
  }

  // ── hand control: two-finger pose pans the view ──
  private onHand(state: { pose: string | null; cursor: { x: number; y: number } | null } | null): void {
    if (!state || state.pose !== "twoFinger" || !state.cursor || !this.controls) {
      this.lastHand = null;
      return;
    }
    const r = this.getBoundingClientRect();
    const { x, y } = state.cursor;
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) {
      this.lastHand = null;
      return;
    }
    if (this.lastHand) this.panBy(x - this.lastHand.x, y - this.lastHand.y);
    this.lastHand = { x, y };
  }

  /** Pan by screen pixels (also used by tests). */
  panBy(dx: number, dy: number): void {
    if (!this.controls) return;
    const dist = this.camera.position.distanceTo(this.controls.target);
    const scale = (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))) / Math.max(this.clientHeight, 1);
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0).multiplyScalar(-dx * scale);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1).multiplyScalar(dy * scale);
    const d = right.add(up);
    this.camera.position.add(d);
    this.controls.target.add(d);
  }

  zoomBy(factor: number): void {
    if (!this.controls) return;
    const off = this.camera.position.clone().sub(this.controls.target).multiplyScalar(factor);
    this.camera.position.copy(this.controls.target).add(off);
  }

  render() {
    const pct = this.progress >= 0 ? Math.max(0, Math.min(1, this.progress)) * 100 : -1;
    return html`
      <canvas tabindex="0" aria-label="3D model view. Drag to orbit, scroll to zoom."></canvas>
      ${!this.loadedUrl && !this.loading
        ? html`<div class="empty"><div>${this.error ? html`<b class="err">${this.error}</b>` : html`<b>No model yet</b>Ask an agent to build a part, or pick a design. Frames stream here as it is built.`}</div></div>`
        : nothing}
      <div class="hud">
        ${this.label || this.building
          ? html`<span class="chip ${this.building ? "live" : ""}" title=${this.label}>${this.building ? html`<span class="dot"></span>` : nothing}${this.label || "Building"}</span>`
          : html`<span></span>`}
        ${this.selected
          ? html`<span class="chip" title="Selected body">${icon("target")}${this.selected}</span>`
          : this.error && this.loadedUrl
            ? html`<span class="chip err">${this.error}</span>`
            : nothing}
      </div>
      ${pct >= 0 ? html`<div class="bar" style="width:${pct}%"></div>` : nothing}
      <div class="tools" role="toolbar" aria-label="View controls">
        <button aria-pressed=${this.mode === "orbit"} title="Orbit (drag)" @click=${() => (this.mode = "orbit")}>${icon("orbit")}<span>Orbit</span></button>
        <button aria-pressed=${this.mode === "pan"} title="Pan (drag)" @click=${() => (this.mode = "pan")}>${icon("move")}<span>Pan</span></button>
        <button title="Zoom in" aria-label="Zoom in" @click=${() => this.zoomBy(0.8)}>${icon("zoomIn")}</button>
        <button title="Zoom out" aria-label="Zoom out" @click=${() => this.zoomBy(1.25)}>${icon("zoomOut")}</button>
        <button title="Fit to view" @click=${() => this.fit()}>${icon("fit")}<span>Fit</span></button>
        <label class="ex" title="Explode bodies apart">${icon("explode")}<span>Explode</span>
          <input type="range" min="0" max="1" step="0.01" .value=${String(this.explode)} @input=${(e: Event) => (this.explode = Number((e.target as HTMLInputElement).value))} aria-label="Explode" />
        </label>
        <button aria-pressed=${this.spin} title="Turntable" @click=${() => (this.spin = !this.spin)}>${icon("spin")}</button>
        ${this.holo ? nothing : html`<button aria-pressed=${this.wire} title="Wireframe" @click=${() => (this.wire = !this.wire)}>${icon("wire")}</button>`}
      </div>
    `;
  }
}

if (!customElements.get("solidcraft-viewer")) customElements.define("solidcraft-viewer", SolidcraftViewer);

declare global {
  interface HTMLElementTagNameMap {
    "solidcraft-viewer": SolidcraftViewer;
  }
}
