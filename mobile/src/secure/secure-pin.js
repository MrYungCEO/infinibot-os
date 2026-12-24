/**
 * secure-pin — the non-biometric unlock paths for Secure Files.
 *
 *   · Mobile-web on a password gateway: the same gateway password the web UI
 *     signs in with, compared in constant time against the credential the app
 *     already holds for this connection (never stored a second time).
 *   · Otherwise (token / tailnet gateways on web, phones with no biometrics or
 *     passcode): an app PIN, stored only as a salted, stretched SHA-256 hash.
 *
 * Wrong attempts back off (5 free, then 30 s doubling up to 15 min). Pure +
 * synchronous so it runs the same on Hermes and in an http:// (non-secure
 * context) browser where crypto.subtle is missing. Unit-tested in
 * src/__tests__/secure-lock.test.js.
 */

// ── SHA-256 (FIPS 180-4), bytes in → hex out ───────────────────────────

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8(str) {
  const s = unescape(encodeURIComponent(String(str)));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

export function sha256Hex(input) {
  const msg = typeof input === 'string' ? utf8(input) : input;
  const len = msg.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[len] = 0x80;
  const bits = len * 8;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 4, bits >>> 0);
  dv.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) W[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const a = W[i - 15];
      const b = W[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const mj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + mj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H, (x) => x.toString(16).padStart(8, '0')).join('');
}

/** Constant-time string compare (length leak only). */
export function safeEqual(a, b) {
  const x = String(a ?? '');
  const y = String(b ?? '');
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i += 1) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

// ── PIN ────────────────────────────────────────────────────────────────

export const PIN_ROUNDS = 2000;
export const PIN_MIN = 4;
export const PIN_MAX = 12;

export function validatePin(pin) {
  const p = String(pin ?? '');
  if (!/^\d+$/.test(p)) return 'Use digits only.';
  if (p.length < PIN_MIN) return `At least ${PIN_MIN} digits.`;
  if (p.length > PIN_MAX) return `At most ${PIN_MAX} digits.`;
  if (/^(\d)\1+$/.test(p)) return 'Too easy to guess — avoid repeating one digit.';
  if ('0123456789012'.includes(p) || '9876543210987'.includes(p)) return 'Too easy to guess — avoid a straight run.';
  return null;
}

export function randomSalt(rand = Math.random) {
  let s = '';
  const g = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (g && typeof g.getRandomValues === 'function') {
    const b = new Uint8Array(16);
    g.getRandomValues(b);
    for (const x of b) s += x.toString(16).padStart(2, '0');
    return s;
  }
  for (let i = 0; i < 32; i += 1) s += Math.floor(rand() * 16).toString(16);
  return s;
}

export function hashPin(pin, salt, rounds = PIN_ROUNDS) {
  let h = sha256Hex(`${salt}:${pin}`);
  for (let i = 1; i < rounds; i += 1) h = sha256Hex(`${h}${salt}`);
  return h;
}

/** → the record to persist: { v, salt, rounds, hash } (never the PIN). */
export function makePinRecord(pin, salt = randomSalt(), rounds = PIN_ROUNDS) {
  return { v: 1, salt, rounds, hash: hashPin(pin, salt, rounds) };
}

export function verifyPin(pin, record) {
  if (!record || !record.salt || !record.hash) return false;
  return safeEqual(hashPin(String(pin ?? ''), record.salt, record.rounds || PIN_ROUNDS), record.hash);
}

/** Gateway password check for mobile-web (password-mode profiles). */
export function verifyGatewayPassword(typed, profileSecret) {
  if (!profileSecret) return false;
  return safeEqual(sha256Hex(String(typed ?? '')), sha256Hex(String(profileSecret)));
}

// ── Attempt throttling ─────────────────────────────────────────────────

export const FREE_ATTEMPTS = 5;
export const BASE_LOCKOUT_MS = 30_000;
export const MAX_LOCKOUT_MS = 15 * 60_000;

/** { failures, until } → after a failure. */
export function recordFailure(t = { failures: 0, until: 0 }, now = Date.now()) {
  const failures = (t.failures || 0) + 1;
  const over = failures - FREE_ATTEMPTS;
  const until = over > 0 ? now + Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * 2 ** (over - 1)) : 0;
  return { failures, until };
}

export function lockoutLeft(t, now = Date.now()) {
  return t && t.until > now ? t.until - now : 0;
}

/**
 * Which local unlock this device/platform gets.
 *   caps = { platform, hasHardware, enrolled, securityLevel, authMode, hasPin }
 * → 'biometric' (native, LocalAuthentication incl. device-passcode fallback)
 *   'password'  (web, password-mode gateway — the web UI's own credential)
 *   'pin'       (anything else; set up on first use)
 */
export function chooseUnlockMethod(caps = {}) {
  if (caps.platform !== 'web') {
    if (caps.hasHardware && caps.enrolled) return 'biometric';
    if (Number(caps.securityLevel) >= 1) return 'biometric'; // device passcode only (SecurityLevel.SECRET)
    return 'pin';
  }
  if (caps.authMode === 'password' && caps.hasSecret) return 'password';
  return 'pin';
}
