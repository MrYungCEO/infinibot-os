/**
 * Live previews for the CLI character editor:
 *   - draw2DPreview: the real 2D mesh sprite (agent-sprites PNG) with the same
 *     body-colour wash, glow halo, outfit marker and accessory the Pixi map
 *     draws (activity-map.ts drawCharacterDetails), or the round portrait.
 *   - Avatar3DPreview: the real 3D AvatarRig (world-agents.ts) with the same
 *     colour logic as the world (applyCharacterLook), idle / working poses.
 */
import * as THREE from "three";
import { AGENT_SPRITE_SRC } from "./agent-sprites";
import { hexInt, type CliCharacterProfile } from "./cli-characters";
import {
  AvatarRig,
  accessoryFlags,
  applyCharacterLook,
  poseFor,
  restPose,
  type AvatarColors,
} from "../../components/mesh-world-3d/world-agents";
import { worldThemeFrom } from "../../components/mesh-world-3d/world-theme";

const imgCache = new Map<string, Promise<HTMLImageElement>>();
export function loadPreviewImage(src: string): Promise<HTMLImageElement> {
  let p = imgCache.get(src);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => {
        imgCache.delete(src);
        reject(new Error(`image failed: ${src}`));
      };
      img.src = src;
    });
    imgCache.set(src, p);
  }
  return p;
}

const css = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
function lighten(n: number, k: number): number {
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (Math.round(r + (255 - r) * k) << 16) | (Math.round(g + (255 - g) * k) << 8) | Math.round(b + (255 - b) * k);
}

export interface Preview2DOpts {
  slot: string;
  working: boolean;
  /** 0..1 animation phase (glow pulse / bob). */
  t: number;
  /** Fallback accent (backend colour) when no tag / glow colour is set. */
  accent: number;
}

/** Draw the 2D character into `canvas` (CSS size × devicePixelRatio handled by caller). */
export async function draw2DPreview(canvas: HTMLCanvasElement, ch: CliCharacterProfile, o: Preview2DOpts): Promise<void> {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;
  const k = H / 104; // world px → canvas px (64px sprite + plate room)
  const sprite = await loadPreviewImage(AGENT_SPRITE_SRC[ch.sprite ?? o.slot] ?? AGENT_SPRITE_SRC.default);
  const portrait = ch.imageUrl ? await loadPreviewImage(ch.imageUrl).catch(() => null) : null;
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.scale(k, k);
  const cx = W / k / 2;
  const posY = 64; // anchor; feet at posY + 16
  const bob = o.working ? Math.sin(o.t * Math.PI * 2) * (ch.workAnim === "bounce" ? 3.4 : 1.4) : ch.idleAnim === "bounce" ? Math.sin(o.t * Math.PI * 2) * 2.2 : 0;
  const y = posY + bob;
  const glow = hexInt(ch.glowColor);
  const accent = hexInt(ch.tagColor) ?? glow ?? o.accent;
  // Contact shadow + glow halo.
  ctx.fillStyle = "rgba(0,0,0,0.3)";
  ctx.beginPath();
  ctx.ellipse(cx, posY + 12, 14, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();
  if (glow !== null) {
    const pulse = o.working && ch.workAnim === "pulse" ? 0.5 + 0.5 * Math.sin(o.t * Math.PI * 4) : o.working ? 0.75 : 0.4;
    ctx.fillStyle = css(glow) + Math.round((0.14 + 0.2 * pulse) * 255).toString(16).padStart(2, "0");
    ctx.beginPath();
    ctx.ellipse(cx, posY + 13, 17 + 4 * pulse, 5.5 + 1.5 * pulse, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = css(glow);
    ctx.globalAlpha = 0.35 + 0.45 * pulse;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  if (portrait) {
    const d = 40;
    const py = y - 8;
    ctx.fillStyle = "#0b0d14";
    ctx.beginPath();
    ctx.arc(cx, py, d / 2 + 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, py, d / 2, 0, Math.PI * 2);
    ctx.clip();
    const s = Math.min(portrait.naturalWidth, portrait.naturalHeight);
    ctx.drawImage(portrait, (portrait.naturalWidth - s) / 2, (portrait.naturalHeight - s) / 2, s, s, cx - d / 2, py - d / 2, d, d);
    ctx.restore();
    ctx.strokeStyle = css(o.working && glow !== null ? lighten(glow, 0.45) : accent);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, py, d / 2 + 1.4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }
  // Sprite with the multiplicative body wash (same as PIXI tint).
  const sh = 64;
  const sw = (sprite.naturalWidth / sprite.naturalHeight) * sh;
  const off = document.createElement("canvas");
  off.width = Math.ceil(sw * k);
  off.height = Math.ceil(sh * k);
  const oc = off.getContext("2d")!;
  oc.imageSmoothingEnabled = false;
  oc.drawImage(sprite, 0, 0, off.width, off.height);
  const body = hexInt(ch.bodyColor);
  const tint = o.working && glow !== null && Math.sin(o.t * Math.PI * 2) > 0.6 ? lighten(glow, 0.45) : body !== null ? lighten(body, 0.38) : null;
  if (tint !== null) {
    oc.globalCompositeOperation = "multiply";
    oc.fillStyle = css(tint);
    oc.fillRect(0, 0, off.width, off.height);
    oc.globalCompositeOperation = "destination-in";
    oc.drawImage(sprite, 0, 0, off.width, off.height);
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, cx - sw / 2, y + 16 - sh, sw, sh);
  drawDetails(ctx, ch, cx, y, accent, glow);
  ctx.restore();
}

/** Canvas twin of AgentRoom.drawCharacterDetails (outfit marker + accessory + hair). */
function drawDetails(ctx: CanvasRenderingContext2D, c: CliCharacterProfile, x: number, posY: number, accent: number, glow: number | null): void {
  const hy = posY - 38;
  const body = css(hexInt(c.bodyColor) ?? accent);
  const line = (w: number, color: string, f: () => void) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    f();
    ctx.stroke();
  };
  switch (c.outfit) {
    case "hoodie":
      line(3, body, () => ctx.arc(x, hy + 2, 10.5, Math.PI * 0.95, Math.PI * 2.05));
      break;
    case "suit":
      ctx.fillStyle = css(hexInt(c.tagColor) ?? 0x8f2f3a);
      ctx.beginPath();
      ctx.moveTo(x - 1.6, hy + 12); ctx.lineTo(x + 1.6, hy + 12); ctx.lineTo(x + 2.2, hy + 21); ctx.lineTo(x, hy + 23.5); ctx.lineTo(x - 2.2, hy + 21);
      ctx.fill();
      break;
    case "lab":
      line(2.2, "#f4f6fa", () => { ctx.moveTo(x - 7, hy + 11); ctx.lineTo(x - 2, hy + 24); ctx.moveTo(x + 7, hy + 11); ctx.lineTo(x + 2, hy + 24); });
      break;
    case "robe":
      line(3, body, () => { ctx.moveTo(x - 8, hy + 12); ctx.lineTo(x + 8, hy + 27); });
      break;
    case "streetwear":
      ctx.fillStyle = body;
      ctx.fillRect(x - 8, hy + 17, 16, 3);
      break;
    default:
      break;
  }
  switch (c.accessory) {
    case "glasses":
      ctx.fillStyle = css(glow ?? 0x9fd8ff) + "8c";
      ctx.strokeStyle = "#0b0d14";
      ctx.lineWidth = 1.4;
      for (const dx of [-7.5, 1.5]) {
        ctx.beginPath();
        ctx.roundRect(x + dx, hy - 2, 6, 4, 1.5);
        ctx.fill();
        ctx.stroke();
      }
      break;
    case "headset":
      line(2, "#14161a", () => ctx.arc(x, hy, 10, Math.PI * 1.05, Math.PI * 1.95));
      ctx.fillStyle = css(glow ?? 0x14161a);
      ctx.beginPath();
      ctx.roundRect(x - 11.5, hy - 2, 3.5, 6, 1.5);
      ctx.roundRect(x + 8, hy - 2, 3.5, 6, 1.5);
      ctx.fill();
      break;
    case "cap":
      ctx.fillStyle = css(hexInt(c.tagColor) ?? hexInt(c.bodyColor) ?? accent);
      ctx.beginPath();
      ctx.roundRect(x - 8.5, hy - 12, 17, 6, 3);
      ctx.fill();
      ctx.fillRect(x - 2, hy - 7.5, 12, 2.5);
      break;
    case "chain":
      line(1.6, "#e6c45a", () => ctx.arc(x, hy + 10, 6.5, Math.PI * 0.1, Math.PI * 0.9));
      ctx.fillStyle = "#e6c45a";
      ctx.beginPath();
      ctx.arc(x, hy + 16.5, 1.8, 0, Math.PI * 2);
      ctx.fill();
      break;
    case "watch":
      ctx.fillStyle = "#e6c45a";
      ctx.fillRect(x - 13, hy + 22, 3.4, 2.6);
      break;
    default:
      break;
  }
  if (c.hair && c.accessory !== "cap" && c.outfit !== "hoodie") {
    ctx.fillStyle = c.hair;
    ctx.beginPath();
    ctx.ellipse(x, hy - 9, 7.5, 2.6, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** One-avatar three.js preview using the world's own rig + colour logic. */
export class Avatar3DPreview {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  private rig = new AvatarRig(1, false);
  private pose = restPose();
  private cols: AvatarColors = { body: new THREE.Color(), limb: new THREE.Color(), shell: new THREE.Color(), visor: new THREE.Color(), badge: new THREE.Color() };
  private tmp = new THREE.Color();
  private mRoot = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private sc = new THREE.Vector3(1, 1, 1);
  private hitPos = new THREE.Vector3();
  private raf = 0;
  private t0 = performance.now();
  private theme = worldThemeFrom({ mode: "dark" });
  private disposed = false;
  ch: CliCharacterProfile = {};
  bot = true;
  working = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.scene.add(new THREE.HemisphereLight(0xfff4e0, 0x1a1712, 1.4));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2, 4, 3);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xd4af37, 1.4);
    rim.position.set(-3, 2, -2);
    this.scene.add(rim);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(0.9, 40), new THREE.MeshStandardMaterial({ color: 0x15140f, roughness: 0.7, metalness: 0.3 }));
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);
    this.scene.add(this.rig.group);
    this.camera.position.set(1.4, 1.35, 3.4);
    this.camera.lookAt(0, 0.78, 0);
  }

  resize(w: number, h: number): void {
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
  }

  start(): void {
    if (this.raf || this.disposed) return;
    const loop = () => {
      this.raf = requestAnimationFrame(loop);
      this.frame((performance.now() - this.t0) / 1000);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  /** Render one frame at time t (seconds). */
  frame(t: number): void {
    const T = this.theme;
    const ch = this.ch;
    const working = this.working;
    let activity: "idle" | "type" | "think" = working ? (ch.workAnim === "think" ? "think" : "type") : "idle";
    const still = !working && ch.idleAnim === "still";
    poseFor({ activity, walking: false, seated: false, lying: false, t, celebrate: 0, motion: !still }, this.pose);
    if (working && activity === "type") activity = "type";
    const bounce = working ? ch.workAnim === "bounce" : ch.idleAnim === "bounce";
    if (bounce) this.pose.bob += Math.abs(Math.sin(t * 6)) * 0.12;
    if (!working && ch.idleAnim === "breathe") this.pose.headYaw *= 0.2;
    const c = this.cols;
    c.body.setHex(T.avatarBody).lerp(this.tmp.setHex(T.accentDeep), 0.15);
    c.limb.setHex(T.avatarLimb);
    c.shell.setHex(T.avatarShell).lerp(this.tmp.setHex(this.bot ? T.metalHi : T.bodyHi), this.bot ? 0.45 : 0.1);
    const glow = hexInt(ch.glowColor);
    let visorK = working ? 1.1 : 0.55;
    if (working && ch.workAnim === "pulse") visorK *= 0.7 + 0.6 * (0.5 + 0.5 * Math.sin(t * 5));
    c.visor.setHex(glow ?? (working ? T.accentHi : T.state.idle)).multiplyScalar(visorK);
    c.badge.setHex(glow !== null && working ? glow : working ? T.state.working : T.state.idle).multiplyScalar(working ? 1.4 : 1);
    if (Object.keys(ch).length) applyCharacterLook(c, ch, T.avatarBody, glow, this.tmp);
    this.q.setFromAxisAngle(this.v.set(0, 1, 0), 0.35 + Math.sin(t * 0.4) * 0.25);
    this.mRoot.compose(this.v.set(0, 0, 0), this.q, this.sc.set(1, 1, 1));
    this.rig.begin();
    this.rig.push("preview", this.mRoot, this.pose, this.bot, c, null, 1, this.hitPos, accessoryFlags(ch.accessory, ch.outfit));
    this.rig.end(false);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.rig.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m !== (this.rig.hit as unknown)) {
        m.geometry?.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      }
    });
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}
