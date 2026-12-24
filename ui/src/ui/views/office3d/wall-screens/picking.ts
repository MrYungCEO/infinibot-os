/** Ray → wall screen (pure three.js, no WebGL) — shared by hover, click and Walk crosshair. */
import * as THREE from "three";

/** Screen id under the ray: nearest FRONT-face hit on a mesh tagged userData.wallScreen. */
export function pickScreen(raycaster: THREE.Raycaster, meshes: THREE.Object3D[], maxDist = Infinity): string | null {
  if (!meshes.length) return null;
  const far = raycaster.far;
  raycaster.far = maxDist;
  const hits = raycaster.intersectObjects(meshes, false);
  raycaster.far = far;
  for (const hit of hits) {
    const id = (hit.object.userData.wallScreen as { id?: string } | undefined)?.id;
    if (!id) continue;
    if (hit.face) {
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
      if (n.dot(raycaster.ray.direction) > 0) continue; // back side
    }
    return id;
  }
  return null;
}
