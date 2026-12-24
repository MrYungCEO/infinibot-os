import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { buildOffice } from "../../scene-builder";
import { embedUrl, readScreenParam, screenDeepLink, withScreenParam } from "../links";
import { pickScreen } from "../picking";
import { screenPlacements, withWallScreens } from "../placement";
import { registerWallScreenFurniture } from "../screen-furniture";
import { applyPreset } from "../../presets/index";

function screenMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => o.userData.wallScreen && (o as THREE.Mesh).isMesh && out.push(o as THREE.Mesh));
  return out;
}

describe("hover / click hit-testing", () => {
  registerWallScreenFurniture();
  const layout = withWallScreens(applyPreset("classic-agency"));
  const office = buildOffice(layout, { lighting: "night" });
  office.root.updateMatrixWorld(true);
  const meshes = screenMeshes(office.root);

  it("every placed screen builds one tagged, un-batched screen mesh", () => {
    const ids = screenPlacements(layout).map((p) => p.id).sort();
    expect(meshes.map((m) => (m.userData.wallScreen as { id: string }).id).sort()).toEqual(ids);
  });

  it("a ray at the screen centre from in front picks it; from behind / beside it does not", () => {
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500);
    const ray = new THREE.Raycaster();
    for (const m of meshes) {
      const c = m.getWorldPosition(new THREE.Vector3());
      const n = new THREE.Vector3(0, 0, 1).transformDirection(m.matrixWorld);
      cam.position.copy(c).addScaledVector(n, 3);
      cam.lookAt(c);
      cam.updateMatrixWorld(true);
      ray.setFromCamera(new THREE.Vector2(0, 0), cam);
      expect(pickScreen(ray, meshes)).toBe((m.userData.wallScreen as { id: string }).id);
      // Max distance (walk crosshair reach).
      expect(pickScreen(ray, meshes, 1)).toBeNull();
      // From behind the wall: back face → no pick of this screen.
      cam.position.copy(c).addScaledVector(n, -3);
      cam.lookAt(c);
      cam.updateMatrixWorld(true);
      ray.setFromCamera(new THREE.Vector2(0, 0), cam);
      expect(pickScreen(ray, [m])).toBeNull();
      // Aim well off the panel edge.
      cam.position.copy(c).addScaledVector(n, 3);
      cam.lookAt(c.clone().add(new THREE.Vector3(0, 3, 0)));
      cam.updateMatrixWorld(true);
      ray.setFromCamera(new THREE.Vector2(0, 0), cam);
      expect(pickScreen(ray, [m])).toBeNull();
    }
  });

  it("screen furniture boxes are reported to the scene's furniture click path", () => {
    const ids = new Set(screenPlacements(layout).map((p) => p.id));
    expect(office.furniture.filter((f) => ids.has(f.id)).length).toBe(ids.size);
  });
});

describe("deep link", () => {
  it("reads and writes ?screen=", () => {
    expect(readScreenParam("http://h/mesh?view=office&screen=ws-lobby")).toBe("ws-lobby");
    expect(readScreenParam("http://h/mesh?view=office&screen=ceo-kpis")).toBe("ceo-kpis");
    expect(readScreenParam("http://h/mesh?view=office&screen=%3Cscript%3E")).toBeNull();
    expect(readScreenParam("http://h/mesh?view=office")).toBeNull();
    expect(screenDeepLink("ws-exec")).toBe("/mesh?view=office&screen=ws-exec");
    expect(withScreenParam("http://h/mesh?view=office", "ws-a")).toBe("/mesh?view=office&screen=ws-a");
    expect(withScreenParam("http://h/mesh", "ws-a")).toBe("/mesh?screen=ws-a&view=office");
    expect(withScreenParam("http://h/mesh?view=office&screen=ws-a", null)).toBe("/mesh?view=office");
  });
  it("embeds the real page with the embed flag", () => {
    expect(embedUrl("/projects", "/mesh")).toBe("/projects?o3dEmbed=1");
    expect(embedUrl("/hub?view=funnel", "/mesh")).toBe("/hub?view=funnel&o3dEmbed=1");
  });
});
