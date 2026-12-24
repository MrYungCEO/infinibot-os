/**
 * Windowed thread rendering: only a bounded slice of a long chat's turns is in
 * the DOM. The slice is remembered by turn ids (not indices), so prepending an
 * older page or appending a live reply never moves what the user is reading.
 *
 * `lastId === null` means "follow the newest turn" (the normal chat view).
 */

/** Max turns in the DOM at once. */
export const TURN_WINDOW = 240;
/** Turns added/dropped per slide. */
export const TURN_WINDOW_STEP = 80;

export type TurnWindow = { firstId: string | null; lastId: string | null };

export const FOLLOW_NEWEST: TurnWindow = { firstId: null, lastId: null };

/** [start, end) of the turns to render. */
export function resolveTurnWindow(
  ids: readonly string[],
  win: TurnWindow,
  size = TURN_WINDOW,
): { start: number; end: number } {
  const n = ids.length;
  let end = n;
  if (win.lastId !== null) {
    const i = ids.indexOf(win.lastId);
    end = i >= 0 ? i + 1 : n;
  }
  let start = Math.max(0, end - size);
  if (win.firstId !== null) {
    const i = ids.indexOf(win.firstId);
    if (i >= 0 && i < end) start = Math.max(i, end - size);
  }
  return { start, end };
}

/** Slide the window toward older turns (scrolling up). Null when already at the oldest loaded turn. */
export function slideOlder(
  ids: readonly string[],
  win: TurnWindow,
  size = TURN_WINDOW,
  step = TURN_WINDOW_STEP,
): TurnWindow | null {
  const { start, end } = resolveTurnWindow(ids, win, size);
  if (start <= 0) return null;
  const nextStart = Math.max(0, start - step);
  const nextEnd = Math.min(end, nextStart + size);
  return { firstId: ids[nextStart] ?? null, lastId: nextEnd >= ids.length ? null : (ids[nextEnd - 1] ?? null) };
}

/** Slide toward newer turns (scrolling down). Null when already following the newest. */
export function slideNewer(
  ids: readonly string[],
  win: TurnWindow,
  size = TURN_WINDOW,
  step = TURN_WINDOW_STEP,
): TurnWindow | null {
  const { end } = resolveTurnWindow(ids, win, size);
  if (end >= ids.length) return win.lastId === null ? null : FOLLOW_NEWEST;
  const nextEnd = Math.min(ids.length, end + step);
  const nextStart = Math.max(0, nextEnd - size);
  if (nextEnd >= ids.length) return FOLLOW_NEWEST;
  return { firstId: ids[nextStart] ?? null, lastId: ids[nextEnd - 1] ?? null };
}
