/**
 * blur-budget — how many live blur views may exist at once.
 *
 * Each live blur is redrawn by the GPU on every scrolled frame, and Android
 * pays the most. Past the limit a panel draws the still (slightly denser) glass
 * instead, which looks almost the same over the soft background photo.
 */
import { useLayoutEffect, useState } from 'react';
import { Platform } from 'react-native';

export function blurLimit(os = Platform.OS, version = Platform.Version) {
  if (os === 'ios') return 14;
  if (os === 'android') return Number(version) >= 31 ? 6 : 0;
  return 24;
}

let used = 0;
const waiting = new Set();

export function takeSlot(limit) {
  if (used >= limit) return false;
  used += 1;
  return true;
}
export function freeSlot() {
  used = Math.max(0, used - 1);
  const next = waiting.values().next().value;
  if (next) { waiting.delete(next); next(); }
}
export const slotsUsed = () => used;

/** True while this panel may draw a live blur. `always`: bars and sheets, which are few and never wait. */
export function useBlurSlot(wanted, always = false) {
  const limit = blurLimit();
  const possible = wanted && limit > 0;
  const [on, setOn] = useState(() => possible && (always || used < limit));
  useLayoutEffect(() => {
    if (!possible) { setOn(false); return undefined; }
    if (always) { setOn(true); return undefined; }
    let mine = false;
    const ask = () => {
      mine = takeSlot(limit);
      setOn(mine);
      if (!mine) waiting.add(ask);
    };
    ask();
    return () => { waiting.delete(ask); if (mine) freeSlot(); };
  }, [possible, always, limit]);
  return possible && on;
}
