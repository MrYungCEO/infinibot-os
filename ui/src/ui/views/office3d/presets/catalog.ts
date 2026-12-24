/**
 * catalog.ts — pure-data furniture catalog (no three.js import).
 *
 * Every furniture `type` used by a preset or placeable from the editor is
 * listed here with its footprint (metres at scale 1, rot 0: `w` along x,
 * `d` along z) so presets can be validated and the editor can snap/clamp.
 * Builders live in furniture-*.ts and register under the same type keys.
 */
export type FurnitureCategory =
  | "work"
  | "seating"
  | "tables"
  | "storage"
  | "decor"
  | "lighting"
  | "leisure"
  | "outdoor"
  | "architecture"
  | "tech";

export type FurnitureTheme = "common" | "wallstreet" | "mansion" | "penthouse" | "thailand";

export interface CatalogEntry {
  type: string;
  label: string;
  w: number;
  d: number;
  category: FurnitureCategory;
  theme: FurnitureTheme;
  /** Mounted on/against a wall or hung from the ceiling — may sit on the room edge. */
  wall?: boolean;
  /** Sits on top of another piece (lamps on desks) — overlap is expected. */
  onTop?: boolean;
}

const e = (
  type: string,
  label: string,
  w: number,
  d: number,
  category: FurnitureCategory,
  theme: FurnitureTheme,
  extra: Partial<CatalogEntry> = {},
): CatalogEntry => ({ type, label, w, d, category, theme, ...extra });

export const FURNITURE_CATALOG: readonly CatalogEntry[] = [
  // ── common office ─────────────────────────────────────────────
  e("desk", "Desk + monitors", 1.6, 0.8, "work", "common"),
  e("office-chair", "Office chair", 0.62, 0.62, "seating", "common"),
  e("exec-desk", "Executive desk", 2.2, 1.0, "work", "common"),
  e("sofa", "Sofa", 2.2, 0.92, "seating", "common"),
  e("armchair", "Armchair", 0.92, 0.9, "seating", "common"),
  e("coffee-table", "Coffee table", 1.2, 0.62, "tables", "common"),
  e("plant", "Potted plant", 0.6, 0.6, "decor", "common"),
  e("bookshelf", "Bookshelf", 1.6, 0.4, "storage", "common", { wall: true }),
  e("tv-screen", "Wall screen", 2.0, 0.2, "tech", "common", { wall: true }),
  e("pool-table", "Pool table", 2.6, 1.5, "leisure", "common"),
  e("bar-counter", "Bar counter", 3.2, 0.8, "tables", "common"),
  e("bar-stool", "Bar stool", 0.45, 0.45, "seating", "common"),
  e("conference-table", "Conference table", 4.2, 1.5, "tables", "common"),
  e("rug", "Rug", 3.0, 2.0, "decor", "common"),
  e("kitchen-counter", "Kitchen run", 3.4, 0.7, "storage", "common", { wall: true }),
  e("fridge", "Fridge", 0.85, 0.75, "storage", "common", { wall: true }),
  e("floor-lamp", "Floor lamp", 0.45, 0.45, "lighting", "common"),
  e("whiteboard", "Whiteboard", 1.8, 0.5, "work", "common"),
  e("reception-desk", "Reception desk", 3.2, 1.1, "work", "common"),
  e("server-rack", "Server rack", 0.7, 1.0, "tech", "common"),
  e("dining-table", "Dining table", 2.4, 1.1, "tables", "common"),
  e("wall-sign", "Wall sign", 3.2, 0.12, "decor", "common", { wall: true }),
  e("water-cooler", "Water cooler", 0.4, 0.4, "decor", "common"),
  e("planter-box", "Planter box", 2.0, 0.5, "decor", "common"),

  // ── Wall Street ──────────────────────────────────────────────
  e("trading-desk", "Trading desk (6 screens)", 3.2, 1.05, "work", "wallstreet"),
  e("ticker-wall", "LED ticker wall", 7.0, 0.3, "tech", "wallstreet", { wall: true }),
  e("banker-lamp", "Banker's lamp", 0.35, 0.25, "lighting", "wallstreet", { onTop: true }),
  e("mahogany-desk", "Mahogany partner desk", 2.5, 1.15, "work", "wallstreet"),
  e("leather-exec-chair", "Leather executive chair", 0.78, 0.78, "seating", "wallstreet"),
  e("chesterfield", "Chesterfield sofa", 2.4, 0.98, "seating", "wallstreet"),
  e("bull-statue", "Bronze bull", 1.6, 0.8, "decor", "wallstreet"),
  e("brass-rail", "Brass rail + posts", 3.0, 0.12, "architecture", "wallstreet"),
  e("world-clocks", "World clocks", 3.2, 0.1, "decor", "wallstreet", { wall: true }),
  e("carpet-runner", "Red carpet runner", 1.4, 6.0, "decor", "wallstreet"),
  e("liquor-shelf", "Back-bar liquor shelf", 3.0, 0.45, "storage", "wallstreet", { wall: true }),
  e("globe-bar", "Globe bar", 0.7, 0.7, "decor", "wallstreet"),

  // ── Mansion ─────────────────────────────────────────────────
  e("chandelier", "Crystal chandelier", 1.6, 1.6, "lighting", "mansion", { onTop: true }),
  e("grand-staircase", "Grand staircase", 6.0, 5.0, "architecture", "mansion"),
  e("marble-column", "Marble column", 0.7, 0.7, "architecture", "mansion"),
  e("fountain", "Tiered fountain", 2.6, 2.6, "outdoor", "mansion"),
  e("grand-piano", "Grand piano", 1.6, 2.1, "leisure", "mansion"),
  e("cinema-screen", "Cinema screen", 6.0, 0.4, "tech", "mansion", { wall: true }),
  e("cinema-recliner", "Cinema recliner", 1.0, 1.05, "seating", "mansion"),
  e("pool", "Swimming pool", 9.0, 4.5, "outdoor", "mansion"),
  e("cabana", "Poolside cabana", 3.0, 3.0, "outdoor", "mansion"),
  e("sun-lounger", "Sun lounger", 0.8, 2.0, "outdoor", "mansion"),
  e("hedge", "Clipped hedge", 3.0, 0.8, "outdoor", "mansion"),
  e("topiary", "Topiary", 0.8, 0.8, "outdoor", "mansion"),
  e("statue", "Marble statue", 0.9, 0.9, "decor", "mansion"),
  e("fireplace", "Marble fireplace", 2.4, 0.7, "architecture", "mansion", { wall: true }),

  // ── Penthouse ───────────────────────────────────────────────
  e("skyline-backdrop", "Night skyline", 12.0, 0.5, "architecture", "penthouse", { wall: true }),
  e("sunken-lounge", "Sunken lounge", 6.0, 5.0, "seating", "penthouse"),
  e("fire-pit", "Fire pit", 1.8, 1.8, "outdoor", "penthouse"),
  e("gold-pendant", "Gold pendant light", 0.6, 0.6, "lighting", "penthouse", { onTop: true }),
  e("glass-railing", "Glass balustrade", 6.0, 0.12, "architecture", "penthouse"),
  e("minimal-desk", "Floating black desk", 2.0, 0.9, "work", "penthouse"),
  e("sculpture", "Gold sculpture", 0.8, 0.8, "decor", "penthouse"),
  e("outdoor-sofa", "Outdoor lounge sofa", 2.6, 1.0, "outdoor", "penthouse"),
  e("wine-wall", "Lit wine wall", 3.0, 0.5, "storage", "penthouse", { wall: true }),
  e("telescope", "Telescope", 0.8, 0.8, "decor", "penthouse"),
  e("hot-tub", "Hot tub", 2.4, 2.4, "outdoor", "penthouse"),

  // ── Thailand ────────────────────────────────────────────────
  e("sala-roof", "Thai sala pavilion", 6.0, 6.0, "architecture", "thailand"),
  e("rattan-chair", "Rattan chair", 0.85, 0.85, "seating", "thailand"),
  e("rattan-sofa", "Rattan sofa", 2.1, 0.95, "seating", "thailand"),
  e("infinity-pool", "Infinity pool", 12.0, 4.5, "outdoor", "thailand"),
  e("palm", "Coconut palm", 1.6, 1.6, "outdoor", "thailand"),
  e("frangipani", "Frangipani tree", 1.6, 1.6, "outdoor", "thailand"),
  e("floating-deck", "Floating meeting deck", 6.0, 5.0, "tables", "thailand"),
  e("teak-daybed", "Teak daybed", 2.2, 1.7, "seating", "thailand"),
  e("lantern", "Paper lantern", 0.45, 0.45, "lighting", "thailand"),
  e("bamboo-screen", "Bamboo screen", 2.0, 0.15, "architecture", "thailand"),
  e("lotus-pond", "Lotus pond", 3.2, 2.2, "outdoor", "thailand"),
  e("floor-cushion", "Floor cushion", 0.8, 0.8, "seating", "thailand"),
  e("low-table", "Low teak table", 1.6, 0.9, "tables", "thailand"),
  e("banana-plant", "Banana plant", 1.3, 1.3, "outdoor", "thailand"),
  e("sea-horizon", "Sea horizon + islands", 12.0, 0.5, "architecture", "thailand", { wall: true }),
];

export const CATALOG_BY_TYPE: ReadonlyMap<string, CatalogEntry> = new Map(
  FURNITURE_CATALOG.map((c) => [c.type, c]),
);

/**
 * Placed by the engine, not picked from the catalogue. Without a size the designer took live screens for
 * 1 x 1 m blocks: it refused to save any office that had one and pushed them off the wall when moved.
 */
const ENGINE_PIECES = new Map<string, CatalogEntry>([["wall-screen", e("wall-screen", "Live wall screen", 2.6, 0.2, "tech", "common", { wall: true })]]);

export function catalogEntry(type: string): CatalogEntry | undefined {
  return CATALOG_BY_TYPE.get(type) ?? ENGINE_PIECES.get(type);
}

/** Axis-aligned half extents of a placement (rotation + scale aware). */
export function footprintHalfExtents(type: string, rot: number, scale = 1): { hx: number; hz: number } {
  const c = CATALOG_BY_TYPE.get(type) ?? ENGINE_PIECES.get(type);
  const w = (c?.w ?? 1) * scale;
  const d = (c?.d ?? 1) * scale;
  const cos = Math.abs(Math.cos(rot));
  const sin = Math.abs(Math.sin(rot));
  return { hx: (w * cos + d * sin) / 2, hz: (w * sin + d * cos) / 2 };
}
