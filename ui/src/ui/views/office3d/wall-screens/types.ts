/**
 * Wall screens — shared types (pure, no three.js / DOM).
 *
 * A wall screen is an office furniture item of type "wall-screen" (aliases
 * "screen", "tv") with an optional `screen: <WallScreenSourceId>` field
 * (contract-compatible extension: the gateway schema passes unknown fields
 * through). `layout.wallScreens` maps furnitureId | roomId → source and wins
 * over the item field, so the `office` tool's set_screen also works on preset
 * layouts whose rooms are expanded in the UI.
 */
import type { OfficeFurniture, OfficeLayout } from "../types";

export type WallScreenSourceId =
  | "ceo-kpis"
  | "creative-pipeline"
  | "eng-runs"
  | "eng-kanban"
  | "audit-verdicts"
  | "sales-pipeline"
  | "finance"
  | "research-reports"
  | "product-health"
  | "lobby-health"
  | "trading-summary";

export const WALL_SCREEN_SOURCE_IDS: readonly WallScreenSourceId[] = [
  "ceo-kpis",
  "creative-pipeline",
  "eng-runs",
  "eng-kanban",
  "audit-verdicts",
  "sales-pipeline",
  "finance",
  "research-reports",
  "product-health",
  "lobby-health",
  "trading-summary",
];

export function isWallScreenSource(v: unknown): v is WallScreenSourceId {
  return typeof v === "string" && (WALL_SCREEN_SOURCE_IDS as readonly string[]).includes(v);
}

export type WallScreenFurniture = OfficeFurniture & { screen?: WallScreenSourceId; label?: string; /** Freestanding LED board on legs (open-air rooms). */ stand?: boolean };
export type OfficeLayoutWithScreens = OfficeLayout & { wallScreens?: Record<string, string> };

export type Tone = "gold" | "good" | "warn" | "bad" | "info" | "muted";

export interface PanelKpi {
  label: string;
  value: string;
  sub?: string;
  tone?: Tone;
}

export interface PanelRow {
  label: string;
  meta?: string;
  value?: string;
  tone?: Tone;
  /** 0..1 progress bar under the row. */
  progress?: number;
}

export interface PanelSeries {
  label: string;
  values: number[];
  /** "line" sparkline or "bars". */
  kind: "line" | "bars";
  tone?: Tone;
  /** Optional x labels (first/last are drawn). */
  labels?: string[];
}

/** Columns / segments (kanban columns, pipeline stages, verdict split). */
export interface PanelSegment {
  label: string;
  value: number;
  tone?: Tone;
}

export type PanelState = "live" | "loading" | "not-connected" | "error";

/** What a screen draws (and the hover card / modal header show). */
export interface PanelModel {
  source: WallScreenSourceId;
  title: string;
  subtitle?: string;
  state: PanelState;
  /** Shown when state is not-connected / error. */
  message?: string;
  kpis: PanelKpi[];
  rows: PanelRow[];
  rowsTitle?: string;
  series?: PanelSeries;
  segments?: PanelSegment[];
  segmentsTitle?: string;
  /** Per-source sub-status: which RPCs answered. */
  sources: Array<{ name: string; ok: boolean; note?: string }>;
  updatedAt: number;
}

/** Placed screen (resolved from the layout). */
export interface ScreenPlacement {
  /** Furniture id (= screen id used in deep links / interactScreen). */
  id: string;
  roomId: string;
  roomName: string;
  source: WallScreenSourceId;
  /** True when injected by placement (not saved in the layout yet). */
  injected: boolean;
}
