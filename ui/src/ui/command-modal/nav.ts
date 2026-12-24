/**
 * Keyboard navigation for the command modal as a pure reducer, so the whole
 * key map is unit-tested without a DOM.
 *
 *   ↑/↓  move (wraps)      Home/End  first/last     PgUp/PgDn  ±8
 *   Enter  pick item / open category
 *   Tab    open category / pick item (autocomplete convention)
 *   ←/→    previous / next source filter inside a category
 *   Backspace on an empty query inside a category → back to the root
 *   Esc    back to the root, then close
 *   ⌘/Ctrl+P  pin / unpin the highlighted item
 */
import type { CommandItem } from "./types";

export const ROOT = "root";

export interface NavState {
  level: string;
  index: number;
  /** Provider filter inside a category ("all" or a provider id). */
  filter: string;
}

export type NavEffect = "none" | "pick" | "drill" | "back" | "close" | "pin";

export interface NavContext {
  /** Selectable rows in display order. */
  rows: CommandItem[];
  query: string;
  /** Filter chip ids for the current category (first is "all"). */
  filters: string[];
}

export interface NavResult {
  state: NavState;
  effect: NavEffect;
  /** True when the key belongs to the modal (caller must preventDefault). */
  handled: boolean;
}

export interface NavKey {
  key: string;
  shift?: boolean;
  mod?: boolean;
}

export function initialNav(level = ROOT): NavState {
  return { level, index: 0, filter: "all" };
}

function clamp(i: number, n: number): number {
  if (n <= 0) return 0;
  return Math.max(0, Math.min(n - 1, i));
}

export function navKey(state: NavState, k: NavKey, ctx: NavContext): NavResult {
  const n = ctx.rows.length;
  const cur = ctx.rows[clamp(state.index, n)];
  const same = (effect: NavEffect = "none", handled = true): NavResult => ({ state, effect, handled });
  const move = (index: number): NavResult => ({ state: { ...state, index }, effect: "none", handled: true });

  switch (k.key) {
    case "ArrowDown":
      return move(n ? (state.index + 1) % n : 0);
    case "ArrowUp":
      return move(n ? (state.index - 1 + n) % n : 0);
    case "Home":
      return move(0);
    case "End":
      return move(Math.max(0, n - 1));
    case "PageDown":
      return move(clamp(state.index + 8, n));
    case "PageUp":
      return move(clamp(state.index - 8, n));
    case "Enter":
      if (k.shift) return same("none", false);
      if (!cur) return same("none", n === 0 && state.level !== ROOT);
      return same(cur.kind === "category" ? "drill" : "pick");
    case "Tab":
      if (!cur) return same("none", true);
      return same(cur.kind === "category" ? "drill" : "pick");
    case "ArrowRight":
    case "ArrowLeft": {
      if (state.level === ROOT || ctx.filters.length < 2) return same("none", false);
      const at = Math.max(0, ctx.filters.indexOf(state.filter));
      const step = k.key === "ArrowRight" ? 1 : -1;
      const next = ctx.filters[(at + step + ctx.filters.length) % ctx.filters.length];
      return { state: { ...state, filter: next, index: 0 }, effect: "none", handled: true };
    }
    case "Backspace":
      if (state.level !== ROOT && ctx.query === "") return { state: initialNav(), effect: "back", handled: true };
      return same("none", false);
    case "Escape":
      if (state.level !== ROOT) return { state: initialNav(), effect: "back", handled: true };
      return same("close");
    case "p":
    case "P":
      if (k.mod && cur && cur.kind !== "category") return same("pin");
      return same("none", false);
    default:
      return same("none", false);
  }
}
