/**
 * Where a dropdown / popover goes next to its trigger: below or above (the side
 * with room), its height capped to that room so every row stays reachable by
 * scrolling, and kept inside the viewport horizontally. On narrow screens it
 * becomes a bottom sheet.
 *
 * Everything is in viewport (screen) pixels — the caller converts to CSS px
 * when the page is zoomed (body `zoom`). DOM-free so it runs under vitest.
 */

export type AnchorRect = { top: number; bottom: number; left: number; right: number };

export type PlacementOptions = {
  /** Preferred popover width. */
  width: number;
  /** Tallest the popover may get, wherever it is. */
  maxHeight: number;
  /** Natural content height, when known (smaller menus don't need to flip). */
  contentHeight?: number;
  /** Line up the popover's left (`start`) or right (`end`) edge with the trigger. */
  align?: "start" | "end";
  /** Space between trigger and popover. */
  gap?: number;
  /** Space kept clear at the viewport edges. */
  margin?: number;
  /** Viewport width below which the popover is a bottom sheet. */
  sheetBelow?: number;
  /** Sheet height as a share of the viewport. */
  sheetRatio?: number;
};

export type Placement = {
  mode: "below" | "above" | "sheet";
  left: number;
  width: number;
  /** Set for `below`: the popover's top edge. */
  top?: number;
  /** Set for `above` and `sheet`: distance from the viewport bottom to the popover's bottom edge (it grows upward). */
  bottom?: number;
  maxHeight: number;
};

export function placePopover(
  anchor: AnchorRect,
  viewport: { width: number; height: number },
  opts: PlacementOptions,
): Placement {
  const gap = opts.gap ?? 6;
  const margin = opts.margin ?? 8;
  const vw = Math.max(0, viewport.width);
  const vh = Math.max(0, viewport.height);

  if (opts.sheetBelow && vw < opts.sheetBelow) {
    const ratio = opts.sheetRatio ?? 0.86;
    return {
      mode: "sheet",
      left: 0,
      width: vw,
      bottom: 0,
      maxHeight: Math.max(0, Math.floor(Math.min(vh * ratio, vh - margin * 2))),
    };
  }

  const width = Math.max(0, Math.min(opts.width, vw - margin * 2));
  const wanted = Math.min(opts.maxHeight, opts.contentHeight ?? opts.maxHeight);
  const below = Math.max(0, vh - anchor.bottom - gap - margin);
  const above = Math.max(0, anchor.top - gap - margin);
  // Stay below when the content fits there or below is the roomier side;
  // otherwise flip up.
  const goBelow = below >= wanted || below >= above;
  const room = goBelow ? below : above;
  const maxHeight = Math.max(0, Math.floor(Math.min(opts.maxHeight, room)));

  const preferredLeft = opts.align === "end" ? anchor.right - width : anchor.left;
  const left = Math.round(Math.min(Math.max(margin, preferredLeft), Math.max(margin, vw - margin - width)));

  return goBelow
    ? { mode: "below", left, width, top: Math.round(anchor.bottom + gap), maxHeight }
    : { mode: "above", left, width, bottom: Math.round(vh - anchor.top + gap), maxHeight };
}
