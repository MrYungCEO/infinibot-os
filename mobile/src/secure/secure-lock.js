/**
 * secure-lock — the LOCAL unlock gate in front of Secure Files on mobile.
 *
 * This is a second lock on top of the gateway's Secure Mode (which holds the
 * vault key and fails every files.secure.* call closed while it is off). The
 * phone must prove the person holding it is the owner — biometrics / device
 * passcode natively, the gateway password or an app PIN on mobile-web — on
 * EVERY entry into Secure Files, and it re-locks on its own:
 *
 *   · the app goes to the background / inactive (app switcher, lock screen)
 *   · `idleMs` passes with no touch / scroll / action
 *   · the Secure Files screen is left (blur / unmount)
 *   · an absolute `maxMs` session cap passes, even with constant activity
 *
 * Pure state machine — time is injected (`now()`), timers are driven by the
 * screen calling `tick()`; `isUnlocked()` re-checks expiry itself so a
 * missed timer can never leave it open (fail closed). Unit-tested in
 * src/__tests__/secure-lock.test.js.
 *
 * States: 'locked' → begin() → 'unlocking' → succeed() → 'unlocked'
 *                              └─ fail(reason) → 'locked' (+ lastError)
 *         'unlocked' → lock(reason) | expiry → 'locked'
 */

export const LOCK_REASONS = {
  start: 'start',
  background: 'background',
  idle: 'idle',
  leave: 'leave',
  max: 'max',
  manual: 'manual',
  gateway: 'gateway',
};

export const DEFAULT_IDLE_MS = 2 * 60_000;
export const DEFAULT_MAX_MS = 15 * 60_000;
/** Seconds of 'inactive' tolerated before locking (iOS fires it for the control centre too). */
export const DEFAULT_BACKGROUND_GRACE_MS = 0;

export function createSecureLock({
  now = () => Date.now(),
  idleMs = DEFAULT_IDLE_MS,
  maxMs = DEFAULT_MAX_MS,
  backgroundGraceMs = DEFAULT_BACKGROUND_GRACE_MS,
} = {}) {
  let state = 'locked';
  let reason = LOCK_REASONS.start;
  let lastError = null;
  let unlockedAt = 0;
  let lastActivity = 0;
  let hiddenAt = 0;
  let generation = 0; // bumps on every lock — stale async unlocks are ignored
  const listeners = new Set();

  const snapshot = () => ({ state, reason, lastError, unlockedAt, lastActivity, generation, idleMs, maxMs });
  const emit = () => { const s = snapshot(); for (const fn of listeners) fn(s); };

  function lock(why = LOCK_REASONS.manual) {
    const was = state;
    state = 'locked';
    reason = why;
    unlockedAt = 0;
    lastActivity = 0;
    hiddenAt = 0;
    generation += 1;
    void was;
    emit();
    return snapshot();
  }

  /** The expiry rule, applied lazily wherever the state is read. */
  function expired(t = now()) {
    if (state !== 'unlocked') return null;
    if (maxMs > 0 && t - unlockedAt >= maxMs) return LOCK_REASONS.max;
    if (idleMs > 0 && t - lastActivity >= idleMs) return LOCK_REASONS.idle;
    if (hiddenAt && t - hiddenAt >= backgroundGraceMs) return LOCK_REASONS.background;
    return null;
  }

  return {
    getState: () => { const why = expired(); if (why) lock(why); return snapshot(); },
    isUnlocked: (t = now()) => {
      const why = expired(t);
      if (why) { lock(why); return false; }
      return state === 'unlocked';
    },

    /** Start an unlock attempt; returns a token that succeed()/fail() must carry. */
    begin() {
      if (state === 'unlocked' && !expired()) return { generation, already: true };
      state = 'unlocking';
      lastError = null;
      emit();
      return { generation };
    },
    succeed(token) {
      if (!token || token.generation !== generation || state !== 'unlocking') return false;
      const t = now();
      state = 'unlocked';
      reason = null;
      lastError = null;
      unlockedAt = t;
      lastActivity = t;
      hiddenAt = 0;
      emit();
      return true;
    },
    fail(token, message) {
      if (token && token.generation !== generation) return false;
      if (state === 'unlocking') state = 'locked';
      lastError = message ? String(message) : null;
      emit();
      return true;
    },

    /** Any user interaction while unlocked pushes the idle deadline out. */
    touch() {
      if (!this.isUnlocked()) return false;
      lastActivity = now();
      return true;
    },

    /** Feed React Native AppState ('active' | 'inactive' | 'background') or web visibility. */
    appState(next) {
      if (next === 'active') {
        // Coming back counts as "seen", not as activity: an idle / background
        // deadline that passed while away still locks.
        this.isUnlocked();
        hiddenAt = 0;
        return snapshot();
      }
      // The biometric sheet itself turns iOS 'inactive' — only a real
      // background cancels an unlock in progress.
      if (state === 'unlocking') {
        if (next === 'background') lock(LOCK_REASONS.background);
        return snapshot();
      }
      if (state !== 'unlocked') return snapshot();
      if (backgroundGraceMs <= 0) return lock(LOCK_REASONS.background);
      if (!hiddenAt) hiddenAt = now();
      return snapshot();
    },

    /** Timer heartbeat — locks when a deadline passed; returns ms to the next deadline (or null). */
    tick(t = now()) {
      const why = expired(t);
      if (why) { lock(why); return null; }
      if (state !== 'unlocked') return null;
      const deadlines = [];
      if (idleMs > 0) deadlines.push(lastActivity + idleMs);
      if (maxMs > 0) deadlines.push(unlockedAt + maxMs);
      if (hiddenAt) deadlines.push(hiddenAt + backgroundGraceMs);
      return deadlines.length ? Math.max(0, Math.min(...deadlines) - t) : null;
    },

    /** Seconds left before the idle lock (for the countdown chip). */
    remainingMs(t = now()) {
      if (!this.isUnlocked(t)) return 0;
      const a = idleMs > 0 ? lastActivity + idleMs - t : Infinity;
      const b = maxMs > 0 ? unlockedAt + maxMs - t : Infinity;
      return Math.max(0, Math.min(a, b));
    },

    lock,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

/** One shared gate for the app (Secure Files screens + its viewer share it). */
let shared = null;
export function sharedSecureLock(opts) {
  if (!shared) shared = createSecureLock(opts);
  return shared;
}
export function __resetSharedSecureLock() { shared = null; }

/** Human text for why the gate is closed. */
export function lockReasonText(why) {
  switch (why) {
    case LOCK_REASONS.background: return 'Locked when the app left the screen.';
    case LOCK_REASONS.idle: return 'Locked after a period of inactivity.';
    case LOCK_REASONS.leave: return 'Locked when you left Secure Files.';
    case LOCK_REASONS.max: return 'Locked — secure sessions end after 15 minutes.';
    case LOCK_REASONS.manual: return 'Locked.';
    case LOCK_REASONS.gateway: return 'Secure Mode was turned off on your InfiniBot.';
    default: return 'Secure Files are locked.';
  }
}
