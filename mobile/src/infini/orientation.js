/**
 * orientation — the app follows the phone: every screen works in portrait and
 * landscape, so nothing locks the orientation by default.
 *
 * Runtime calls (expo-screen-orientation) rather than app.json alone, because
 * Expo Go doesn't apply the app's orientation setting, and installs updated
 * over an older build may still hold its portrait lock.
 *
 *   allowRotation()             — app start; also releases a lock
 *   useRotationWhileFocused()   — makes sure the focused screen can rotate
 *   lockPortrait()              — for a screen with a real reason; pair it with
 *                                 allowRotation() on blur. Nothing uses it today.
 *
 * The user's own rotation lock (control centre / quick settings) still wins.
 * All calls are best-effort: no-ops on web and when the native module is
 * missing (an older dev client), never throw.
 */
import { useCallback } from 'react';
import { Platform } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';

let SO = null;
try {
  // eslint-disable-next-line global-require
  SO = Platform.OS === 'web' ? null : require('expo-screen-orientation');
} catch {
  SO = null;
}

export function lockPortrait() {
  if (!SO?.lockAsync) return Promise.resolve(false);
  return SO.lockAsync(SO.OrientationLock.PORTRAIT_UP).then(
    () => true,
    () => false,
  );
}

export function allowRotation() {
  if (!SO?.unlockAsync) return Promise.resolve(false);
  return SO.unlockAsync().then(
    () => true,
    () => false,
  );
}

/** Make sure the focused screen can rotate. Leaving it changes nothing: the rest of the app rotates too. */
export function useRotationWhileFocused() {
  useFocusEffect(
    useCallback(() => {
      void allowRotation();
    }, []),
  );
}
