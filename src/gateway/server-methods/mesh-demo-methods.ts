/** mesh.demo.* method names (kept import-light for server-methods-list.ts). */

export const MESH_DEMO_READ_METHODS = ["mesh.demo.state"] as const;

export const MESH_DEMO_WRITE_METHODS = [
  "mesh.demo.spawn",
  "mesh.demo.update",
  "mesh.demo.link",
  "mesh.demo.unlink",
  "mesh.demo.remove",
  "mesh.demo.clear",
  "mesh.demo.stage",
  "mesh.demo.fx",
] as const;
