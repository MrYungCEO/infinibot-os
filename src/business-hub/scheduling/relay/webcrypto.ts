/**
 * Booking relay crypto — ONE source for both sides.
 *
 * `createBookingCrypto` is self-contained (no imports, no outer references)
 * and only uses WebCrypto, so the gateway calls it directly on Node and the
 * public booking page ships the very same function via `toString()`.
 *
 * Protocol v1
 * - Booking requests are sealed in the browser to the instance's ECDH P-256
 *   public key: ephemeral ECDH → HKDF-SHA256(salt = requestId) → AES-256-GCM
 *   with the requestId as AAD. The relay stores ciphertext only.
 * - Gateway → relay calls carry an HMAC-SHA256 over
 *   method · path · timestamp · nonce · sha256(body) with a shared relay
 *   secret; the relay rejects >5 min clock skew and reused nonces.
 * - Anti-spam proof of work: sha256(`${requestId}:${nonce}`) must start with
 *   `bits` zero bits.
 */

export type SealedEnvelope = {
  v: 1;
  requestId: string;
  epk: { kty: "EC"; crv: "P-256"; x: string; y: string };
  iv: string;
  ct: string;
  pow: string;
};

export function createBookingCrypto() {
  const subtle = globalThis.crypto.subtle;
  const te = new TextEncoder();
  const td = new TextDecoder();
  const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;

  function b64u(bytes: ArrayBuffer | Uint8Array): string {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = "";
    for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function unb64u(s: string): Uint8Array<ArrayBuffer> {
    const b = atob(
      String(s).replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4),
    );
    const out = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
    return out;
  }
  function randomId(bytes = 16): string {
    return b64u(globalThis.crypto.getRandomValues(new Uint8Array(bytes)));
  }
  async function sha256(data: string | Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
    return new Uint8Array(
      await subtle.digest("SHA-256", typeof data === "string" ? te.encode(data) : data),
    );
  }
  async function sha256Hex(data: string | Uint8Array<ArrayBuffer>): Promise<string> {
    return Array.from(await sha256(data), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  function leadingZeroBits(h: Uint8Array): number {
    let n = 0;
    for (const byte of h) {
      if (byte === 0) {
        n += 8;
        continue;
      }
      return n + Math.clz32(byte) - 24;
    }
    return n;
  }
  async function powOk(requestId: string, nonce: string, bits: number): Promise<boolean> {
    if (!bits) return true;
    return leadingZeroBits(await sha256(`${requestId}:${nonce}`)) >= bits;
  }
  async function solvePow(requestId: string, bits: number): Promise<string> {
    for (let i = 0; ; i++) {
      const nonce = i.toString(36);
      if (await powOk(requestId, nonce, bits)) return nonce;
    }
  }

  async function generateEncryptionKey(): Promise<{
    publicJwk: JsonWebKey;
    privateJwk: JsonWebKey;
  }> {
    const kp = (await subtle.generateKey(ECDH, true, ["deriveBits"])) as CryptoKeyPair;
    const publicJwk = await subtle.exportKey("jwk", kp.publicKey);
    const privateJwk = await subtle.exportKey("jwk", kp.privateKey);
    return {
      publicJwk: { kty: "EC", crv: "P-256", x: publicJwk.x, y: publicJwk.y },
      privateJwk,
    };
  }
  async function keyFingerprint(jwk: JsonWebKey): Promise<string> {
    return (await sha256Hex(`${jwk.crv}:${jwk.x}:${jwk.y}`)).slice(0, 16);
  }

  async function aesKey(shared: ArrayBuffer, requestId: string): Promise<CryptoKey> {
    const ikm = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    return subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: te.encode(requestId),
        info: te.encode("ib-booking-v1"),
      },
      ikm,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  }

  /** Browser side: seal a request to the instance's public key (+ proof of work). */
  async function seal(
    publicJwk: JsonWebKey,
    payload: unknown,
    opts: { requestId?: string; powBits?: number } = {},
  ): Promise<SealedEnvelope> {
    const requestId = opts.requestId ?? randomId(16);
    const recipient = await subtle.importKey("jwk", { ...publicJwk, ext: true }, ECDH, false, []);
    const eph = (await subtle.generateKey(ECDH, true, ["deriveBits"])) as CryptoKeyPair;
    const shared = await subtle.deriveBits(
      { name: "ECDH", public: recipient },
      eph.privateKey,
      256,
    );
    const key = await aesKey(shared, requestId);
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: te.encode(requestId) },
      key,
      te.encode(JSON.stringify(payload)),
    );
    const epk = await subtle.exportKey("jwk", eph.publicKey);
    return {
      v: 1,
      requestId,
      epk: { kty: "EC", crv: "P-256", x: String(epk.x), y: String(epk.y) },
      iv: b64u(iv),
      ct: b64u(ct),
      pow: await solvePow(requestId, opts.powBits ?? 0),
    };
  }

  /** Instance side: open a sealed request (throws on any tampering). */
  async function open(privateJwk: JsonWebKey, env: SealedEnvelope): Promise<unknown> {
    if (!env || env.v !== 1) throw new Error("unsupported envelope");
    const priv = await subtle.importKey("jwk", privateJwk, ECDH, false, ["deriveBits"]);
    const epk = await subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x: env.epk.x, y: env.epk.y, ext: true },
      ECDH,
      false,
      [],
    );
    const shared = await subtle.deriveBits({ name: "ECDH", public: epk }, priv, 256);
    const key = await aesKey(shared, env.requestId);
    const pt = await subtle.decrypt(
      { name: "AES-GCM", iv: unb64u(env.iv), additionalData: te.encode(env.requestId) },
      key,
      unb64u(env.ct),
    );
    return JSON.parse(td.decode(pt));
  }

  async function hmacKey(secret: string): Promise<CryptoKey> {
    return subtle.importKey("raw", unb64u(secret), { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]);
  }
  async function authString(method: string, path: string, ts: string, nonce: string, body: string) {
    return `${method.toUpperCase()}\n${path}\n${ts}\n${nonce}\n${await sha256Hex(body)}`;
  }
  /** Headers for an instance → relay call. */
  async function signRequest(
    secret: string,
    method: string,
    path: string,
    body: string,
    now = Date.now(),
  ): Promise<Record<string, string>> {
    const ts = String(Math.floor(now / 1000));
    const nonce = randomId(12);
    const mac = await subtle.sign(
      "HMAC",
      await hmacKey(secret),
      te.encode(await authString(method, path, ts, nonce, body)),
    );
    return { "x-ib-ts": ts, "x-ib-nonce": nonce, "x-ib-sig": b64u(mac) };
  }
  /** Relay side: verify an instance call. Returns the nonce (caller stores it to block replays). */
  async function verifyRequest(
    secret: string,
    method: string,
    path: string,
    body: string,
    headers: { ts?: string | null; nonce?: string | null; sig?: string | null },
    now = Date.now(),
  ): Promise<{ ok: true; nonce: string } | { ok: false; reason: string }> {
    const { ts, nonce, sig } = headers;
    if (!ts || !nonce || !sig) return { ok: false, reason: "missing auth" };
    if (!/^\d{9,11}$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300)
      return { ok: false, reason: "clock skew" };
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(nonce)) return { ok: false, reason: "bad nonce" };
    let mac: Uint8Array<ArrayBuffer>;
    try {
      mac = unb64u(sig);
    } catch {
      return { ok: false, reason: "bad signature" };
    }
    const ok = await subtle.verify(
      "HMAC",
      await hmacKey(secret),
      mac,
      te.encode(await authString(method, path, ts, nonce, body)),
    );
    return ok ? { ok: true, nonce } : { ok: false, reason: "bad signature" };
  }

  return {
    b64u,
    unb64u,
    randomId,
    sha256Hex,
    powOk,
    solvePow,
    generateEncryptionKey,
    keyFingerprint,
    seal,
    open,
    signRequest,
    verifyRequest,
  };
}

export type BookingCrypto = ReturnType<typeof createBookingCrypto>;
export const bookingCrypto: BookingCrypto = createBookingCrypto();
