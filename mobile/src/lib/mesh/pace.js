// pace.js — notices when the phone cannot keep up (hot, Low Power Mode, busy).
//
// iOS does not tell JavaScript about Low Power Mode or heat without an extra
// native module, but both show up as longer frames. This watches the display's
// own frame times and answers how strained the phone is:
//   0  fine
//   1  under ~45 fps for 2 s   → idle motion drops to 8 steps / s
//   2  under ~26 fps for 2 s   → idle motion stops
// It relaxes one level at a time after 6 good seconds, so it cannot flap.

const BAD_1 = 22;
const BAD_2 = 38;
const WORSE_AFTER_MS = 2000;
const BETTER_AFTER_MS = 6000;

export function createPace() {
  return { avg: 16.7, level: 0, badMs: 0, goodMs: 0 };
}

/** Feed one frame's length; returns the level. Mutates `p`. */
export function notePace(p, dtMs) {
  'worklet';
  // A gap this long is the app coming back from the background, not a slow frame.
  if (dtMs > 250) return p.level;
  p.avg += (dtMs - p.avg) * Math.min(1, dtMs / 400);
  const want = p.avg > BAD_2 ? 2 : p.avg > BAD_1 ? 1 : 0;
  if (want > p.level) {
    p.goodMs = 0;
    p.badMs += dtMs;
    if (p.badMs >= WORSE_AFTER_MS) { p.level = want; p.badMs = 0; }
  } else if (want < p.level) {
    p.badMs = 0;
    p.goodMs += dtMs;
    if (p.goodMs >= BETTER_AFTER_MS) { p.level -= 1; p.goodMs = 0; }
  } else {
    p.badMs = 0;
    p.goodMs = 0;
  }
  return p.level;
}
