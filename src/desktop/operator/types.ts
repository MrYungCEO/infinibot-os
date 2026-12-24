/**
 * Desktop operator — shared types.
 *
 * Perception returns COMPACT element lists (id, role, name, global bounds) so
 * the brain picks targets by id, never by pixels. Coordinates are the
 * DesktopAdapter's global space (Hyprland/sway layout px, Windows physical px).
 */

import type { Rect, WindowRef } from "../control/adapter.js";

export type PerceptionSource = "atspi" | "cdp" | "uia" | "vision";

export interface OpElement {
  /** Stable id inside its source ("e12" AT-SPI, "d7" CDP, "u3" UIA, "v2" vision). */
  id: string;
  role: string;
  name: string;
  /** Global bounds. */
  rect: Rect;
  /** Flags: f focused, d disabled, e editable, c checked/pressed, s selected, x expanded. */
  st?: string;
  value?: string;
  /** Password field / secret input: never typed into. */
  secret?: boolean;
  /** CDP: link href (for "open the link"). */
  href?: string;
}

export interface OpSnapshot {
  source: PerceptionSource;
  window: { id: string; title: string; app: string; pid?: number; rect?: Rect } | null;
  /** Browser: the page URL. */
  url?: string;
  elements: OpElement[];
  /** Monotonic tree revision (cheap change detection). */
  rev: number;
  truncated: boolean;
  /** Time to produce this snapshot. */
  ms: number;
  cached?: boolean;
}

/** One perception backend bound to a window / page. */
export interface PerceptionBackend {
  readonly source: PerceptionSource;
  /** Can this backend see the given window? */
  covers(w: WindowRef): Promise<boolean>;
  snapshot(w: WindowRef, opts?: { fresh?: boolean; maxNodes?: number }): Promise<OpSnapshot>;
  /** Element-level action (no pointer). Throws when the element has none (caller falls back to a pointer click). */
  act(
    w: WindowRef,
    el: OpElement,
    action: ElementAction,
    text?: string,
  ): Promise<{ done: boolean; via: string }>;
  /** Resolve when the tree changed after `sinceRev` or the timeout passed. */
  waitChange(
    w: WindowRef,
    sinceRev: number,
    timeoutMs: number,
  ): Promise<{ changed: boolean; rev: number }>;
  close?(): void;
}

export type ElementAction =
  | "click"
  | "focus"
  | "set_text"
  | "insert_text"
  | "select"
  | "toggle"
  | "expand";

/** One step the brain asks for. */
export type OpAction =
  | { do: "click"; id: string; double?: boolean; button?: "left" | "right" }
  | { do: "type"; id?: string; text: string; replace?: boolean; enter?: boolean }
  | { do: "key"; keys: string }
  | { do: "scroll"; id?: string; dy: number }
  | { do: "drag"; from: string; to: string }
  | { do: "menu"; path: string[] }
  | { do: "open_url"; url: string; app?: string }
  | { do: "launch"; app: string }
  | { do: "focus"; app?: string; title?: string }
  | { do: "window"; op: "maximize" | "minimize" | "close" | "fullscreen"; app?: string }
  | { do: "wait"; ms: number }
  | { do: "confirm"; question: string }
  | { do: "done"; say?: string }
  | { do: "fail"; say: string };

export type ActionRisk = "prep" | "normal" | "side_effect" | "destructive";

export interface TraceEntry {
  turnId: string;
  t: number;
  /** ms since the turn started (speech start when known). */
  at: number;
  kind:
    | "start"
    | "early"
    | "perceive"
    | "plan"
    | "highlight"
    | "act"
    | "verify"
    | "blocked"
    | "confirm"
    | "cancel"
    | "done"
    | "error";
  action?: OpAction;
  target?: { id: string; role: string; name: string; rect: Rect };
  source?: PerceptionSource;
  ms?: number;
  ok?: boolean;
  note?: string;
}
