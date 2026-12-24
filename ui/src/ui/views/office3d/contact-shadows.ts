/**
 * Soft contact shadows under furniture: one instanced quad per piece, one draw
 * call for the building. They ground chairs, desks and sofas at night (when the
 * sun shadow is faint) and on tiers without ambient occlusion.
 */
import * as THREE from "three";
import type { BuiltOffice } from "./scene-builder";

const PAD = 0.22;

export class ContactShadows {
  readonly group = new THREE.Group();
  private mesh: THREE.InstancedMesh | null = null;
  private mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    vertexShader: `attribute vec2 aSize; varying vec2 vP; varying vec2 vH;
      void main(){ vH = aSize * 0.5; vP = position.xz * (aSize + ${(PAD * 2).toFixed(2)}); gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position.x * (aSize.x + ${(PAD * 2).toFixed(2)}), position.y, position.z * (aSize.y + ${(PAD * 2).toFixed(2)}), 1.0); }`,
    fragmentShader: `varying vec2 vP; varying vec2 vH;
      void main(){ vec2 d = abs(vP) - max(vH - 0.12, vec2(0.0)); float r = length(max(d, 0.0)); float a = 0.46 * (1.0 - smoothstep(0.0, ${(PAD + 0.12).toFixed(2)}, r)); if (a < 0.01) discard; gl_FragColor = vec4(0.0, 0.0, 0.0, a); }`,
  });

  constructor() {
    this.group.name = "contact-shadows";
  }

  setOffice(office: BuiltOffice): void {
    this.clear();
    // Only pieces that stand on the floor (rugs are flat, screens and art hang on walls).
    const list = office.furniture.filter((f) => f.box.min.y < 0.12 && f.box.max.y > 0.18);
    if (!list.length) return;
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const size = new Float32Array(list.length * 2);
    const im = new THREE.InstancedMesh(geo, this.mat, list.length);
    const m = new THREE.Matrix4();
    list.forEach((f, i) => {
      size[i * 2] = f.box.max.x - f.box.min.x;
      size[i * 2 + 1] = f.box.max.z - f.box.min.z;
      const open = office.rooms.get(f.roomId)?.openAir;
      im.setMatrixAt(i, m.makeTranslation((f.box.min.x + f.box.max.x) / 2, (open ? -0.3 : 0) + 0.012, (f.box.min.z + f.box.max.z) / 2));
    });
    geo.setAttribute("aSize", new THREE.InstancedBufferAttribute(size, 2));
    im.frustumCulled = false;
    im.renderOrder = 1;
    this.mesh = im;
    this.group.add(im);
  }

  private clear(): void {
    this.mesh?.geometry.dispose();
    this.mesh?.dispose();
    this.mesh?.removeFromParent();
    this.mesh = null;
  }

  dispose(): void {
    this.clear();
    this.mat.dispose();
    this.group.removeFromParent();
  }
}
