/**
 * Built-in "classic-agency" office — used until the gateway's office.layout.get
 * RPC (branch D) is available, and as the reset target.
 *
 * Coordinates (shared convention): rooms are axis-aligned footprints whose
 * (x, z) is the MIN corner in world metres; furniture (x, z) is metres from that
 * corner; rot is radians about +Y, with a piece's front facing +z at rot 0.
 * Doors are generated automatically in the middle of every wall two rooms
 * share; the lobby gets the street entrance on its outer edge. Rooms of kind
 * garden / terrace / pool are open-air (no walls).
 *
 *        x→ 0       7                 19     25        32
 *   z 0  ┌──Exec A─┬──────Bullpen───────────┬──Exec B──┐
 *        │         │  (red carpet, cubes)   │          │
 *     8  ├─Confer.─┤                        ├─Kitchen──┤
 *    12  │         ├──────Lounge──────┬Lobby┤          │
 *    16  ├─Library─┤  pool · foosball │     ├─Servers──┤
 *    24  └─────────┴──────────────────┴─▼───┴──────────┘
 *    32        front garden: path, fountain, trees, parking
 */
import type { OfficeFurniture, OfficeLayout, OfficeRoom } from "./types";

const H = Math.PI / 2;
const P = Math.PI;

let seq = 0;
const f = (type: string, x: number, z: number, rot = 0, extra: Partial<OfficeFurniture> = {}): OfficeFurniture => ({
  id: `${type}-${++seq}`,
  type,
  x,
  z,
  rot,
  ...extra,
});

function room(r: Omit<OfficeRoom, "assignedAgentIds"> & { assignedAgentIds?: string[] }): OfficeRoom {
  return { assignedAgentIds: [], ...r };
}

export function classicAgencyLayout(): OfficeLayout {
  seq = 0;
  const bullpenDesks: OfficeFurniture[] = [];
  for (const z of [3.6, 6.6, 9.5])
    for (const x of [2.6, 4.3, 6.0, 7.7, 10.3, 12.0, 13.7, 15.4]) bullpenDesks.push(f("cubicle", x, z, 0));

  const rooms: OfficeRoom[] = [
    room({
      id: "exec-a",
      name: "CEO Office",
      kind: "exec",
      x: 0, z: 0, w: 7, d: 8,
      floor: "herringbone-walnut",
      wall: "wood-panel",
      glassWalls: true,
      furniture: [
        f("rug", 3.5, 3.6, 0, { color: "#3a2430" }),
        f("exec-desk", 3.5, 2.5, P),
        f("bookshelf", 2.0, 0.28, 0),
        f("bookshelf", 5.0, 0.28, 0),
        f("guest-chair", 2.9, 4.0, P),
        f("guest-chair", 4.1, 4.0, P),
        f("globe", 6.2, 1.0, 0.6),
        f("trophy", 0.35, 6.2, H),
        f("plant", 6.4, 7.3, 0, { scale: 1.2 }),
        f("lamp", 0.6, 1.0),
        f("painting", 6.85, 5.8, -H),
        f("sofa", 4.0, 7.2, P, { color: "#2a2a2e" }),
        f("chandelier", 3.5, 4.2),
      ],
    }),
    room({
      id: "bullpen",
      name: "Bullpen",
      kind: "bullpen",
      x: 7, z: 0, w: 18, d: 12,
      floor: "red-carpet",
      wall: "warm-plaster",
      furniture: [
        f("wall-screen", 9, 0.12, 0),
        f("plant", 0.5, 0.5, 0, { scale: 1.2 }),
        f("plant", 17.5, 0.5, 0, { scale: 1.2 }),
        f("plant", 9.0, 3.6),
        f("plant", 9.0, 9.5),
        ...bullpenDesks,
        f("printer", 17.4, 6.8, -H),
        f("water-cooler", 17.5, 2.0, -H),
        f("corkboard", 4.0, 0.08, 0),
        f("corkboard", 14.0, 0.08, 0),
        f("clock", 12.6, 0.1, 0),
        f("pendant-light", 4.4, 6.6),
        f("pendant-light", 13.5, 6.6),
      ],
    }),
    room({
      id: "exec-b",
      name: "Strategy Office",
      kind: "exec",
      x: 25, z: 0, w: 7, d: 8,
      floor: "herringbone-oak",
      wall: "mahogany-panel",
      glassWalls: true,
      furniture: [
        f("rug", 3.5, 3.5, 0, { color: "#1e2f4a" }),
        f("exec-desk", 3.5, 2.5, P),
        f("bookshelf", 2.0, 0.28, 0),
        f("bookshelf", 5.0, 0.28, 0),
        f("guest-chair", 2.9, 4.0, P),
        f("guest-chair", 4.1, 4.0, P),
        f("globe", 0.9, 1.0, -0.4),
        f("trophy", 6.65, 6.0, -H),
        f("plant", 0.6, 7.3, 0, { scale: 1.2 }),
        f("armchair", 5.8, 6.8, -2.4),
        f("lamp", 6.4, 1.0),
        f("painting", 0.12, 5.8, H),
      ],
    }),
    room({
      id: "conference",
      name: "Boardroom",
      kind: "conference",
      x: 0, z: 8, w: 7, d: 8,
      floor: "grey-carpet",
      wall: "dark-plaster",
      glassWalls: true,
      furniture: [
        f("conference-table", 3.4, 4.2, H),
        f("wall-screen", 0.12, 4.2, H),
        f("whiteboard", 6.85, 6.5, -H),
        f("plant", 0.5, 0.6),
        f("plant", 0.5, 7.4),
        f("pendant-light", 3.4, 3.2),
        f("pendant-light", 3.4, 5.2),
      ],
    }),
    room({
      id: "kitchen",
      name: "Kitchen",
      kind: "kitchen",
      x: 25, z: 8, w: 7, d: 8,
      floor: "checker-tile",
      wall: "plaster",
      furniture: [
        f("counter", 6.65, 4.4, -H),
        f("fridge", 6.55, 1.0, -H),
        f("kitchen-island", 4.0, 4.4, -H),
        f("bar-stool", 2.95, 3.5, H),
        f("bar-stool", 2.95, 4.4, H),
        f("bar-stool", 2.95, 5.3, H),
        f("dining-table", 1.6, 1.8),
        f("vending-machine", 0.55, 7.3, H),
        f("water-cooler", 6.6, 7.4, -H),
        f("plant", 6.5, 0.5 + 7.0),
      ],
    }),
    room({
      id: "lounge",
      name: "Lounge",
      kind: "lounge",
      x: 7, z: 12, w: 12, d: 12,
      floor: "herringbone-oak",
      wall: "warm-plaster",
      furniture: [
        f("pool-table", 3.2, 3.6, 0),
        f("pool-table", 8.8, 3.6, 0),
        f("foosball", 3.2, 7.6, 0),
        f("rug", 8.6, 9.6, 0, { color: "#203a5a" }),
        f("sofa", 8.6, 11.3, P, { color: "#7a2a26" }),
        f("coffee-table", 8.6, 9.7),
        f("armchair", 6.6, 9.3, H + 0.3),
        f("beanbag", 4.0, 10.6, 0.5),
        f("beanbag", 5.2, 11.0, -0.3),
        f("beanbag", 2.6, 11.0, 0.9),
        f("arcade-machine", 11.55, 9.0, -H),
        f("arcade-machine", 11.55, 10.2, -H),
        f("dartboard", 0.1, 4.0, H),
        f("plant", 0.5, 0.5, 0, { scale: 1.3 }),
        f("plant", 11.5, 0.5, 0, { scale: 1.3 }),
        f("plant", 0.6, 11.4, 0, { scale: 1.3 }),
        f("lamp", 10.9, 11.4),
        f("bar", 11.4, 4.0, -H),
        f("bar-stool", 10.4, 3.0, H),
        f("bar-stool", 10.4, 4.0, H),
        f("bar-stool", 10.4, 5.0, H),
      ],
    }),
    room({
      id: "lobby",
      name: "Lobby",
      kind: "lobby",
      x: 19, z: 12, w: 6, d: 12,
      floor: "marble",
      wall: "wood-panel",
      furniture: [
        f("sign", 3.0, 3.5, 0),
        f("reception-desk", 3.0, 5.6, 0),
        f("chandelier", 3.0, 8.6),
        f("lounge-chair", 0.9, 9.0, H),
        f("lounge-chair", 5.1, 9.0, -H),
        f("plant", 0.6, 11.4, 0, { scale: 1.4 }),
        f("plant", 5.4, 11.4, 0, { scale: 1.4 }),
        f("plant", 0.6, 0.6),
        f("rug", 3.0, 9.2, 0, { color: "#4a1c20" }),
        f("statue", 5.3, 6.2),
      ],
    }),
    room({
      id: "library",
      name: "Library",
      kind: "library",
      x: 0, z: 16, w: 7, d: 8,
      floor: "herringbone-walnut",
      wall: "mahogany-panel",
      furniture: [
        f("bookshelf", 0.25, 1.6, H),
        f("bookshelf", 0.25, 3.2, H),
        f("bookshelf", 0.25, 4.8, H),
        f("bookshelf", 0.25, 6.4, H),
        f("bookshelf", 2.2, 7.75, P),
        f("bookshelf", 3.8, 7.75, P),
        f("rug", 3.8, 4.0, 0, { color: "#3b2418" }),
        f("armchair", 3.0, 3.0, 0.6),
        f("armchair", 4.7, 3.0, -0.6),
        f("coffee-table", 3.9, 4.4, 0),
        f("lamp", 5.9, 2.0),
        f("piano", 5.6, 6.8, -H - 0.3),
        f("globe", 1.6, 1.0),
      ],
    }),
    room({
      id: "servers",
      name: "Server Room",
      kind: "server",
      x: 25, z: 16, w: 7, d: 8,
      floor: "polished-concrete",
      wall: "dark-plaster",
      glassWalls: true,
      furniture: [
        ...[1.4, 2.1, 2.8, 3.5, 4.2, 4.9, 5.6, 6.3].map((z) => f("server-rack", 2.8, z, H)),
        ...[1.4, 2.1, 2.8, 3.5, 4.2, 4.9, 5.6, 6.3].map((z) => f("server-rack", 5.6, z, -H)),
        f("workstation", 1.0, 7.0, H),
      ],
    }),
    room({
      id: "garden",
      name: "Front Garden",
      kind: "garden",
      x: 0, z: 24, w: 32, d: 9,
      floor: "grass",
      wall: "none",
      furniture: [
        f("monument-sign", 19.5, 3.2, 0),
        f("fountain", 11.0, 4.5),
        f("bench", 7.2, 4.5, H),
        f("bench", 14.8, 4.5, -H),
        f("tree", 2.0, 3.0),
        f("tree", 5.0, 6.5),
        f("tree", 27.0, 6.5),
        f("tree", 30.0, 3.0),
        f("street-lamp", 20.0, 1.2),
        f("street-lamp", 24.0, 1.2),
        f("street-lamp", 8.0, 7.6),
        f("street-lamp", 16.0, 7.6),
        f("hedge", 3.0, 0.8),
        f("hedge", 9.0, 0.8),
        f("hedge", 29.0, 0.8),
        f("bush", 13.5, 1.0),
        f("bush", 26.0, 1.0),
        f("car", 26.0, 4.0, H, { color: "#101014" }),
        f("car", 29.5, 6.6, H, { color: "#8a1a1a" }),
        f("palm", 17.0, 1.2),
        f("palm", 26.8, 1.2),
      ],
    }),
  ];

  // Give the default agent the corner office, everyone else the bullpen (resolved at runtime).
  return {
    version: 1,
    id: "classic-agency",
    name: "Classic Agency",
    preset: "classic-agency",
    lighting: "night",
    exterior: "grass",
    rooms,
    agents: [],
    updatedAt: 0,
  };
}

/** Kinds that are open-air: no walls, no doors, no ceiling. */
export const OPEN_AIR_KINDS = new Set(["garden", "terrace", "pool"]);
