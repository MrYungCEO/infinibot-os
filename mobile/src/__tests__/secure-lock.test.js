import { createSecureLock, LOCK_REASONS, lockReasonText } from '../secure/secure-lock';
import {
  chooseUnlockMethod,
  hashPin,
  lockoutLeft,
  makePinRecord,
  recordFailure,
  safeEqual,
  sha256Hex,
  validatePin,
  verifyGatewayPassword,
  verifyPin,
} from '../secure/secure-pin';

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; }, get t() { return t; } };
}

function unlocked(lock) {
  const tok = lock.begin();
  expect(lock.succeed(tok)).toBe(true);
  return tok;
}

describe('secure lock state machine', () => {
  it('starts locked and unlocks through begin/succeed', () => {
    const c = clock();
    const lock = createSecureLock({ now: c.now });
    expect(lock.isUnlocked()).toBe(false);
    expect(lock.getState().reason).toBe(LOCK_REASONS.start);
    const tok = lock.begin();
    expect(lock.getState().state).toBe('unlocking');
    expect(lock.isUnlocked()).toBe(false);
    expect(lock.succeed(tok)).toBe(true);
    expect(lock.isUnlocked()).toBe(true);
  });

  it('a failed attempt stays locked with the error', () => {
    const lock = createSecureLock();
    const tok = lock.begin();
    lock.fail(tok, 'Face not recognised');
    expect(lock.isUnlocked()).toBe(false);
    expect(lock.getState().lastError).toBe('Face not recognised');
    expect(lock.succeed(tok)).toBe(false); // not unlocking any more
  });

  it('auto-locks after the idle timeout, and touch() extends it', () => {
    const c = clock();
    const lock = createSecureLock({ now: c.now, idleMs: 60_000, maxMs: 0 });
    unlocked(lock);
    c.advance(50_000);
    expect(lock.touch()).toBe(true);
    c.advance(50_000);
    expect(lock.isUnlocked()).toBe(true); // 50 s since last touch
    expect(lock.tick()).toBe(10_000);
    c.advance(10_000);
    expect(lock.tick()).toBeNull();
    expect(lock.isUnlocked()).toBe(false);
    expect(lock.getState().reason).toBe(LOCK_REASONS.idle);
    expect(lock.touch()).toBe(false); // touching a locked gate never reopens it
  });

  it('expiry is enforced on read even if no timer fired (fail closed)', () => {
    const c = clock();
    const lock = createSecureLock({ now: c.now, idleMs: 1000, maxMs: 0 });
    unlocked(lock);
    c.advance(5000);
    expect(lock.getState().state).toBe('locked');
  });

  it('caps the session even with constant activity', () => {
    const c = clock();
    const lock = createSecureLock({ now: c.now, idleMs: 60_000, maxMs: 120_000 });
    unlocked(lock);
    for (let i = 0; i < 4; i += 1) { c.advance(30_000); lock.touch(); }
    expect(lock.isUnlocked()).toBe(false);
    expect(lock.getState().reason).toBe(LOCK_REASONS.max);
  });

  it('locks at once when the app backgrounds or goes inactive (app switcher)', () => {
    const c = clock();
    const lock = createSecureLock({ now: c.now });
    unlocked(lock);
    lock.appState('inactive');
    expect(lock.isUnlocked()).toBe(false);
    expect(lock.getState().reason).toBe(LOCK_REASONS.background);
    unlocked(lock);
    lock.appState('background');
    lock.appState('active');
    expect(lock.isUnlocked()).toBe(false); // coming back needs a fresh unlock
  });

  it('a background grace period still locks once it passes', () => {
    const c = clock();
    const lock = createSecureLock({ now: c.now, backgroundGraceMs: 5000 });
    unlocked(lock);
    lock.appState('inactive');
    c.advance(2000);
    lock.appState('active');
    expect(lock.isUnlocked()).toBe(true);
    lock.appState('background');
    c.advance(6000);
    lock.appState('active');
    expect(lock.isUnlocked()).toBe(false);
  });

  it('the biometric sheet (inactive) does not cancel an unlock, a real background does', () => {
    const lock = createSecureLock();
    const tok = lock.begin();
    lock.appState('inactive');
    lock.appState('active');
    expect(lock.succeed(tok)).toBe(true);
    lock.lock(LOCK_REASONS.leave);
    const tok2 = lock.begin();
    lock.appState('background');
    expect(lock.succeed(tok2)).toBe(false); // stale unlock after background is ignored
    expect(lock.isUnlocked()).toBe(false);
  });

  it('a late unlock result after a lock is ignored', () => {
    const lock = createSecureLock();
    const tok = lock.begin();
    lock.lock(LOCK_REASONS.leave);
    expect(lock.succeed(tok)).toBe(false);
    expect(lock.isUnlocked()).toBe(false);
  });

  it('notifies subscribers and explains reasons', () => {
    const lock = createSecureLock();
    const seen = [];
    const off = lock.subscribe((s) => seen.push(s.state));
    unlocked(lock);
    lock.lock(LOCK_REASONS.leave);
    off();
    lock.begin();
    expect(seen).toEqual(['unlocking', 'unlocked', 'locked']);
    expect(lockReasonText(LOCK_REASONS.idle)).toMatch(/inactivity/);
    expect(lockReasonText(LOCK_REASONS.background)).toMatch(/left the screen/);
  });

  it('remainingMs counts down to the nearest deadline', () => {
    const c = clock();
    const lock = createSecureLock({ now: c.now, idleMs: 60_000, maxMs: 90_000 });
    expect(lock.remainingMs()).toBe(0);
    unlocked(lock);
    c.advance(40_000);
    expect(lock.remainingMs()).toBe(20_000);
    lock.touch();
    c.advance(40_000);
    expect(lock.remainingMs()).toBe(10_000); // max cap is nearer now
  });
});

describe('PIN + password unlock', () => {
  it('sha256 matches node crypto', () => {
    const crypto = require('crypto');
    for (const s of ['', 'abc', 'héllo ✓', 'x'.repeat(1000)]) {
      expect(sha256Hex(s)).toBe(crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
    }
  });

  it('stores only a salted hash and verifies', () => {
    const rec = makePinRecord('4821', 'salt1', 50);
    expect(JSON.stringify(rec)).not.toContain('4821');
    expect(rec.hash).toBe(hashPin('4821', 'salt1', 50));
    expect(verifyPin('4821', rec)).toBe(true);
    expect(verifyPin('4822', rec)).toBe(false);
    expect(verifyPin('4821', null)).toBe(false);
    expect(makePinRecord('4821', 'salt2', 50).hash).not.toBe(rec.hash);
  });

  it('rejects weak PINs', () => {
    expect(validatePin('12')).toMatch(/At least/);
    expect(validatePin('1111')).toMatch(/repeating/);
    expect(validatePin('1234')).toMatch(/straight/);
    expect(validatePin('12a4')).toMatch(/digits/);
    expect(validatePin('4821')).toBeNull();
  });

  it('checks the gateway password in constant time', () => {
    expect(verifyGatewayPassword('hunter2', 'hunter2')).toBe(true);
    expect(verifyGatewayPassword('hunter3', 'hunter2')).toBe(false);
    expect(verifyGatewayPassword('', '')).toBe(false); // no credential → never opens
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });

  it('backs off after repeated failures', () => {
    let t = { failures: 0, until: 0 };
    for (let i = 0; i < 5; i += 1) t = recordFailure(t, 0);
    expect(lockoutLeft(t, 0)).toBe(0);
    t = recordFailure(t, 0);
    expect(lockoutLeft(t, 0)).toBe(30_000);
    t = recordFailure(t, 0);
    expect(lockoutLeft(t, 0)).toBe(60_000);
    for (let i = 0; i < 10; i += 1) t = recordFailure(t, 0);
    expect(lockoutLeft(t, 0)).toBe(15 * 60_000);
  });

  it('picks the right unlock for the platform', () => {
    expect(chooseUnlockMethod({ platform: 'ios', hasHardware: true, enrolled: true })).toBe('biometric');
    expect(chooseUnlockMethod({ platform: 'android', hasHardware: true, enrolled: false, securityLevel: 1 })).toBe('biometric');
    expect(chooseUnlockMethod({ platform: 'android', hasHardware: false, enrolled: false, securityLevel: 0 })).toBe('pin');
    expect(chooseUnlockMethod({ platform: 'web', authMode: 'password', hasSecret: true })).toBe('password');
    expect(chooseUnlockMethod({ platform: 'web', authMode: 'token', hasSecret: true })).toBe('pin');
    expect(chooseUnlockMethod({ platform: 'web', authMode: 'password', hasSecret: false })).toBe('pin');
  });
});
