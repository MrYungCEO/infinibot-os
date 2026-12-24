/**
 * Wall-screen placement — pure (no three.js / DOM), unit-tested.
 *
 *   withWallScreens(layout) → layout where every walled room that maps to a
 *   data source has a "wall-screen" furniture item with `screen: <source>`.
 *
 * Rules:
 *   - source per room: layout.wallScreens[furnitureId|roomId] > item.screen >
 *     room ROLE (room.role, set by fleet/office3d-roles-audit-comms) > room
 *     NAME keywords > room KIND (+ order: first exec = CEO, second = Finance);
 *   - an existing wall-screen / screen / tv in the room is bound (no duplicate);
 *   - otherwise one is injected on the interior wall with the fewest doors and
 *     furniture (north first), id `ws-<roomId>` — deterministic, so the office
 *     editor can move it and saving persists it like any other piece;
 *   - open-air rooms (pool decks, gardens, terraces) get none — nothing to mount on;
 *   - engineering rooms that are big enough get a second screen (kanban).
 * Idempotent: running it twice adds nothing.
 */
import { isOpenAir, planWalls } from "../plan";
import type { OfficeFurniture, OfficeLayout, OfficeRoom, RoomKind } from "../types";
import { isWallScreenSource, type OfficeLayoutWithScreens, type ScreenPlacement, type WallScreenFurniture, type WallScreenSourceId } from "./types";

export const SCREEN_TYPES = new Set(["wall-screen", "screen", "tv"]);
/** Screen width (m) at scale 1 — matches the wall-screen builder. */
export const SCREEN_W = 2.6;
const INSET = 0.12;
const WALL_DECOR = /^wall-|sign|logo|neon|mural|painting|artwork|\bart\b|clock|mirror|ticker|tapestry|frame/;
const TALL = /shelf|bookcase|cabinet|rack|board|window|art|painting|screen|tv|ticker|bar|fireplace|piano|vending|arcade|plant|palm|statue|sculpture|lamp|column|pillar|fountain|cooler|tree/;

type RoomLike = OfficeRoom & { role?: string; openAir?: boolean };

const ROLE_SOURCE: Record<string, WallScreenSourceId> = {
  ceo: "ceo-kpis",
  creative: "creative-pipeline",
  engineering: "eng-runs",
  audit: "audit-verdicts",
  finance: "finance",
  sales: "sales-pipeline",
  research: "research-reports",
  trading: "trading-summary",
  product: "product-health",
  command: "lobby-health",
};

const NAME_RULES: Array<[RegExp, WallScreenSourceId]> = [
  [/\b(ceo|founder|president|corner office|chairman)\b/i, "ceo-kpis"],
  [/audit|\bqa\b|review|verif|compliance/i, "audit-verdicts"],
  [/financ|ledger|account|treasury|cfo|vault/i, "finance"],
  [/creative|studio|content|media|design|cmo|marketing/i, "creative-pipeline"],
  [/sales|client|deal|lead|crm/i, "sales-pipeline"],
  [/research|library|archive|reading/i, "research-reports"],
  [/product|strategy|war room|planning|roadmap/i, "product-health"],
  [/trading|trade|desk floor|bull ?pit|infinitrade/i, "trading-summary"],
  [/engineer|dev|bullpen|code|server|lab|tech/i, "eng-runs"],
  [/lobby|reception|command|foyer|entrance|atrium/i, "lobby-health"],
];

const KIND_SOURCE: Partial<Record<RoomKind, WallScreenSourceId>> = {
  bullpen: "eng-runs",
  server: "eng-runs",
  trading: "trading-summary",
  studio: "creative-pipeline",
  library: "research-reports",
  conference: "product-health",
  lobby: "lobby-health",
  lounge: "sales-pipeline",
};

/** Pools, gardens, terraces: nothing to mount on and no work there → no screen. */
/** Kind-based picks avoid repeating a source the office already shows (first unused wins). */
const KIND_FALLBACK: Partial<Record<RoomKind, WallScreenSourceId[]>> = {
  exec: ["ceo-kpis", "finance", "product-health", "audit-verdicts"],
  conference: ["product-health", "audit-verdicts", "sales-pipeline", "finance"],
  lounge: ["sales-pipeline", "finance"],
  bullpen: ["eng-runs", "eng-kanban"],
  server: ["eng-runs", "lobby-health"],
  trading: ["trading-summary", "finance"],
  studio: ["creative-pipeline"],
  library: ["research-reports"],
  lobby: ["lobby-health"],
  kitchen: ["eng-runs", "audit-verdicts"],
};
/** Kinds that only take a source nobody else shows (else no screen). */
const OPTIONAL_KINDS = new Set<RoomKind>(["kitchen"]);

/** Source from the room's role or name only (null when only its kind says anything). */
export function explicitSourceForRoom(room: RoomLike): WallScreenSourceId | null {
  if (room.role && ROLE_SOURCE[room.role]) return ROLE_SOURCE[room.role]!;
  for (const [re, src] of NAME_RULES) if (re.test(room.name)) return src;
  return null;
}

/**
 * Default source per room for a whole layout: role/name first, then kind
 * fallbacks that skip sources already on another wall (so a 2nd meeting room
 * becomes the Auditor screen instead of a duplicate Product board).
 */
export function defaultSources(rooms: readonly RoomLike[]): Map<string, WallScreenSourceId | null> {
  const out = new Map<string, WallScreenSourceId | null>();
  const used = new Set<WallScreenSourceId>();
  for (const r of rooms) {
    const e = explicitSourceForRoom(r);
    if (e) {
      out.set(r.id, e);
      used.add(e);
    }
    for (const f of r.furniture ?? []) {
      const cur = (f as WallScreenFurniture).screen;
      if (SCREEN_TYPES.has(f.type) && isWallScreenSource(cur)) used.add(cur);
    }
  }
  // Optional kinds (kitchens) pick last, from what's left.
  const ordered = [...rooms.filter((r) => !OPTIONAL_KINDS.has(r.kind)), ...rooms.filter((r) => OPTIONAL_KINDS.has(r.kind))];
  for (const r of ordered) {
    if (out.has(r.id)) continue;
    const list = KIND_FALLBACK[r.kind];
    if (!list) {
      out.set(r.id, KIND_SOURCE[r.kind] ?? null);
      continue;
    }
    const free = list.find((s) => !used.has(s));
    if (!free && OPTIONAL_KINDS.has(r.kind)) {
      out.set(r.id, null);
      continue;
    }
    const pick = free ?? list[0]!;
    out.set(r.id, pick);
    used.add(pick);
    // Big bullpens / trading floors also carry the engineering pair (2nd wall).
    if (pick === "eng-runs" && r.kind !== "kitchen") used.add("eng-kanban");
    if ((r.kind === "bullpen" || r.kind === "trading") && r.w * r.d >= 48 && !used.has("eng-runs")) used.add("eng-runs");
  }
  return out;
}

export function isOpenAirRoom(room: RoomLike): boolean {
  return ["pool", "terrace", "garden"].includes(room.kind);
}

/** Open-air pavilions (Thailand salas…): the screen is a freestanding LED board on legs. */
export function isFreestandingRoom(room: RoomLike): boolean {
  return !!room.openAir || isOpenAir(room) || room.wall === "none";
}

/** Door gaps per room from the engine's wall plan (world coords). */
export function planDoorLookup(layout: Pick<OfficeLayout, "rooms">): DoorLookup {
  let segs: ReturnType<typeof planWalls> = [];
  try {
    segs = planWalls(layout);
  } catch {
    segs = [];
  }
  return (room) =>
    segs
      .filter((s) => s.roomId === room.id || s.otherRoomId === room.id)
      .flatMap((s) => s.doors.map((d) => ({ axis: s.axis, at: s.at, from: d.from, to: d.to })));
}

/** Default source for a room (before overrides). `execIndex` = this room's order among exec rooms. */
export function sourceForRoom(room: RoomLike, execIndex = 0): WallScreenSourceId | null {
  if (room.role && ROLE_SOURCE[room.role]) return ROLE_SOURCE[room.role]!;
  for (const [re, src] of NAME_RULES) if (re.test(room.name)) return src;
  if (room.kind === "exec") return execIndex === 0 ? "ceo-kpis" : execIndex === 1 ? "finance" : "product-health";
  return KIND_SOURCE[room.kind] ?? null;
}

export interface WallSpot {
  x: number;
  z: number;
  rot: number;
  wall: "north" | "south" | "west" | "east";
  score: number;
}

interface DoorSpan {
  axis: "x" | "z";
  at: number;
  from: number;
  to: number;
}

/** Door gaps, if the caller has the wall plan (scene-builder's planWalls). */
export type DoorLookup = (room: RoomLike) => DoorSpan[];

/**
 * Candidate wall spots (room-local, rot so the screen faces into the room),
 * best first. Score = furniture clutter near the spot + door overlap + glass.
 */
export function wallSpots(room: RoomLike, doors: DoorSpan[] = [], avoid: Array<{ x: number; z: number }> = [], inset = INSET): WallSpot[] {
  const { w, d } = room;
  const half = SCREEN_W / 2 + 0.3;
  const spots: WallSpot[] = [];
  // Centre first, then slid along the wall (clear of a door / shelf at the middle).
  for (const [f, pen] of [[0.5, 0], [0.3, 0.8], [0.7, 0.8], [0.2, 1.6], [0.8, 1.6]] as const) {
    const ax = Math.min(Math.max(w * f, half), w - half);
    const az = Math.min(Math.max(d * f, half), d - half);
    spots.push(
      { wall: "north", x: ax, z: inset, rot: 0, score: pen },
      { wall: "south", x: ax, z: d - inset, rot: Math.PI, score: pen + 0.4 },
      { wall: "west", x: inset, z: az, rot: Math.PI / 2, score: pen + 0.2 },
      { wall: "east", x: w - inset, z: az, rot: -Math.PI / 2, score: pen + 0.2 },
    );
  }
  for (const s of spots) {
    const len = s.wall === "north" || s.wall === "south" ? w : d;
    if (len < SCREEN_W + 0.4) s.score += 100; // wall too short for the panel
    // Furniture within the strip in front of the spot (tall pieces matter most).
    for (const f of room.furniture ?? []) {
      if (SCREEN_TYPES.has(f.type)) continue;
      const along = s.wall === "north" || s.wall === "south" ? Math.abs(f.x - s.x) : Math.abs(f.z - s.z);
      const depth = s.wall === "north" ? f.z : s.wall === "south" ? d - f.z : s.wall === "west" ? f.x : w - f.x;
      // Wall-mounted decor (signs, logos, art) is wide and sits ON the wall: never overlap it.
      if (WALL_DECOR.test(f.type) && along < half + 1.4 && depth < 0.8) s.score += 30;
      else if (along < half && depth < 1.2) s.score += TALL.test(f.type) ? 6 : 2;
      else if (along < half && depth < 2.2) s.score += TALL.test(f.type) ? 3 : 0.5;
    }
    for (const a of avoid) if (Math.hypot(a.x - s.x, a.z - s.z) < SCREEN_W) s.score += 50;
    // Door gaps on this wall line.
    const worldAxis = s.wall === "north" || s.wall === "south" ? "x" : "z";
    const at = s.wall === "north" ? room.z : s.wall === "south" ? room.z + d : s.wall === "west" ? room.x : room.x + w;
    const c = worldAxis === "x" ? room.x + s.x : room.z + s.z;
    for (const g of doors) {
      if (g.axis !== worldAxis || Math.abs(g.at - at) > 0.35) continue;
      if (g.from < c + half && g.to > c - half) s.score += 100; // never over a doorway
    }
  }
  return spots.sort((a, b) => a.score - b.score);
}

/** Resolve placements without changing the layout (for the manager / tests). */
export function screenPlacements(layout: OfficeLayout): ScreenPlacement[] {
  const out: ScreenPlacement[] = [];
  for (const room of layout.rooms) {
    for (const f of room.furniture ?? []) {
      if (!SCREEN_TYPES.has(f.type)) continue;
      const src = (f as WallScreenFurniture).screen;
      if (!isWallScreenSource(src)) continue;
      out.push({ id: f.id, roomId: room.id, roomName: room.name, source: src, injected: f.id.startsWith("ws-") });
    }
  }
  return out;
}

/**
 * Add / bind wall screens. Returns a NEW layout (input is not mutated) — or
 * the same object when nothing changed.
 */
export function withWallScreens<L extends OfficeLayout>(layout: L, doorsFor: DoorLookup = planDoorLookup(layout)): L {
  const overrides = (layout as OfficeLayoutWithScreens).wallScreens ?? {};
  let changed = false;
  const defaults = defaultSources(layout.rooms as RoomLike[]);
  const shown = new Set<string>([...defaults.values()].filter((v): v is WallScreenSourceId => !!v));
  const rooms = layout.rooms.map((r0) => {
    const room = r0 as RoomLike;
    const def = defaults.get(room.id) ?? null;
    const roomOverride = overrides[room.id];
    let furniture = room.furniture ?? [];
    let any = false;
    let firstBound = true;
    furniture = furniture.map((f) => {
      if (!SCREEN_TYPES.has(f.type)) return f;
      any = true;
      const cur = (f as WallScreenFurniture).screen;
      const want = overrides[f.id] ?? (firstBound ? roomOverride : undefined) ?? cur ?? def;
      firstBound = false;
      if (!isWallScreenSource(want) || want === cur) return f;
      changed = true;
      return { ...f, screen: want } as OfficeFurniture;
    });
    if (!any && !isOpenAirRoom(room)) {
      const src = isWallScreenSource(roomOverride) ? roomOverride : def;
      if (src) {
        const stand = isFreestandingRoom(room);
        const doors = stand ? [] : (doorsFor?.(room) ?? []);
        // fleet/office3d-roles-audit-comms mounts its own verdict screen on the Auditor room's
        // north wall (office-comms.ts mountScreen) — keep clear of it.
        const avoid = room.role === "audit" ? [{ x: room.w / 2, z: INSET }] : [];
        const spots = wallSpots(room, doors, avoid, stand ? 0.7 : INSET);
        const best = spots[0];
        if (best && best.score < 100) {
          const extra = stand ? { stand: true } : {};
          const add: OfficeFurniture[] = [{ id: `ws-${room.id}`, type: "wall-screen", x: round(best.x), z: round(best.z), rot: round(best.rot, 4), screen: src, ...extra } as WallScreenFurniture];
          // Engineering rooms with space get the kanban board on a second wall.
          const big = room.w * room.d >= 48 && (room.kind === "bullpen" || room.kind === "trading" || room.kind === "server");
          const secondSrc: WallScreenSourceId | null = !big ? null : src === "eng-runs" ? "eng-kanban" : !shown.has("eng-runs") ? "eng-runs" : null;
          if (secondSrc) shown.add(secondSrc);
          if (secondSrc) {
            const second = wallSpots(room, doors, [best], stand ? 0.7 : INSET).find((s) => s.wall !== best.wall && s.score < 20);
            if (second) {
              const id2 = `ws-${room.id}-2`;
              add.push({ id: id2, type: "wall-screen", x: round(second.x), z: round(second.z), rot: round(second.rot, 4), screen: isWallScreenSource(overrides[id2]) ? overrides[id2] : secondSrc, ...extra } as WallScreenFurniture);
            }
          }
          furniture = [...furniture, ...add];
          changed = true;
        }
      }
    }
    return furniture === room.furniture ? r0 : { ...r0, furniture };
  });
  if (!changed) return layout;
  return { ...layout, rooms };
}

/** Set what a screen shows (editor / modal picker). Pure. */
export function setScreenSource<L extends OfficeLayout>(layout: L, roomId: string, screenId: string, source: WallScreenSourceId): L {
  const ext = layout as L & OfficeLayoutWithScreens;
  const rooms = layout.rooms.map((r) =>
    r.id !== roomId ? r : { ...r, furniture: r.furniture.map((f) => (f.id === screenId ? ({ ...f, screen: source } as OfficeFurniture) : f)) },
  );
  return { ...ext, rooms, wallScreens: { ...(ext.wallScreens ?? {}), [screenId]: source } };
}

function round(v: number, p = 2): number {
  const k = 10 ** p;
  return Math.round(v * k) / k;
}
