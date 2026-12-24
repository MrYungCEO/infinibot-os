/**
 * Layout maths for both orientations. Pure (no React Native imports) so it is
 * unit tested; `use-layout.js` feeds it the live window size and insets.
 *
 * Words used here:
 *   landscape      the window is wider than it is tall, and wide enough to be a
 *                  turned phone (a 390 px phone whose window shrank behind a
 *                  keyboard is still portrait)
 *   compactHeight  a phone on its side: under 500 px of height, so every
 *                  horizontal bar costs a lot
 *   rail           landscape + compactHeight: the dock becomes a side rail
 *   twoPane        enough width for a list beside its detail
 */

/** Width of the dock when it is a side rail (landscape phones). */
export const RAIL_WIDTH = 64;
/** Space to leave under scrolling content when the dock is not at the bottom. */
export const RAIL_BOTTOM_SPACE = 12;
export const LANDSCAPE_MIN_WIDTH = 480;
export const COMPACT_HEIGHT_MAX = 500;
export const TWO_PANE_MIN = 560;
/** Longest comfortable line / form / sheet width. */
export const READING_MAX = 640;

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

export function isLandscape(width, height) {
  return width > height && width >= LANDSCAPE_MIN_WIDTH;
}

export function layoutFor({ width, height, insets = NO_INSETS }) {
  const landscape = isLandscape(width, height);
  const compactHeight = landscape && height < COMPACT_HEIGHT_MAX;
  return { width, height, landscape, compactHeight, twoPane: landscape && width >= TWO_PANE_MIN, insets };
}

/** The dock is a side rail (true) or a bottom pill (false). */
export function usesRail(width, height) {
  return layoutFor({ width, height }).compactHeight;
}

/**
 * What the dock takes from the window. `bottom` excludes the safe-area inset
 * (as DOCK_BOTTOM_SPACE always has); left / right are rail only, also without
 * the notch.
 */
export function dockSpaceFor({ width, height, bottomSpace, hidden = false }) {
  if (hidden) return { bottom: 0, left: 0, right: 0 };
  return usesRail(width, height)
    ? { bottom: RAIL_BOTTOM_SPACE, left: RAIL_WIDTH, right: 0 }
    : { bottom: bottomSpace, left: 0, right: 0 };
}

/**
 * How a navigator insets one scene, so no screen has to know about the rail or
 * the notch.
 *   window   { width, height }
 *   insets   safe-area insets around the scene
 *   dock     the rail / pill sits over this scene (tab screens)
 *   hidden   the dock is hidden right now (immersive screen)
 *   bleed    the scene draws edge to edge and insets its own controls
 * Returns the padding to apply, the insets left for the screen to handle and
 * the size the screen really has.
 */
export function sceneFrameFor({ window, insets = NO_INSETS, dock = false, hidden = false, bleed = false }) {
  const full = { paddingLeft: 0, paddingRight: 0, insets, width: window.width, height: window.height };
  if (bleed || (dock && hidden)) return full;
  const rail = dock && usesRail(window.width, window.height) ? RAIL_WIDTH : 0;
  const paddingLeft = insets.left + rail;
  const paddingRight = insets.right;
  if (!paddingLeft && !paddingRight) return full;
  return {
    paddingLeft,
    paddingRight,
    insets: { ...insets, left: 0, right: 0 },
    width: Math.max(0, window.width - paddingLeft - paddingRight),
    height: window.height,
  };
}

/** Columns of at least `min` px that fit `width`, between 1 and `max`. */
export function columnsFor(width, min, { gap = 0, max = 12, least = 1 } = {}) {
  return Math.max(least, Math.min(max, Math.floor((width + gap) / (min + gap)) || 1));
}

/**
 * Board column width: one column plus a peek of the next in portrait, about
 * three side by side in landscape.
 */
export function boardColumnWidth(width, landscape, peek = 0.78) {
  if (!landscape) return width * peek;
  const shown = width >= 900 ? 4 : 3;
  return Math.max(208, Math.min(340, Math.floor((width - 24) / shown) - 8));
}
