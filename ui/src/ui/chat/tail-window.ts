/**
 * Tail window for long chat transcripts: only the newest `size` items are in
 * the DOM; scrolling near the top grows the window upward. Real DOM nodes only:
 * no estimated-height spacers. Those made scrollHeight jump by thousands of
 * pixels whenever the guessed heights were wrong (owner bug 12-04 "chat pages
 * glitchy when scrolling", Grid chat panes).
 *
 * The window only grows (it never slides back down), so the latest turns are
 * always rendered and following the newest reply never has to change it. It
 * resets when the transcript is replaced (session switch).
 */
export const TAIL_WINDOW_INITIAL = 60;
export const TAIL_WINDOW_STEP = 40;
/** Distance (px) from the top of the scroller that pulls older items in. */
export const TAIL_WINDOW_EDGE_PX = 600;

/** Index of the first rendered item. */
export function tailWindowStart(total: number, size: number): number {
  return Math.max(0, total - Math.max(1, Math.floor(size)));
}

/** Next window size after the reader reached the top edge (unchanged when all items are rendered). */
export function growTailWindow(total: number, size: number, step = TAIL_WINDOW_STEP): number {
  if (tailWindowStart(total, size) === 0) return size;
  return Math.min(total, size + step);
}

/** Should a scroll at `scrollTop` pull older items into the window? */
export function shouldGrowTail(scrollTop: number, total: number, size: number, edgePx = TAIL_WINDOW_EDGE_PX): boolean {
  return scrollTop < edgePx && tailWindowStart(total, size) > 0;
}
