/**
 * Passphrase encryption for the secrets part of a .ibbundle.
 *
 * Format (IBENC1): magic "IBENC1\n" | salt(16) | baseNonce(12) | frames...
 *   frame = u32be plaintextLength | ciphertext | gcmTag(16)
 * Key = scrypt(passphrase, salt, N=2^15, r=8, p=1) → 32 bytes (≈32 MiB RAM).
 * Each frame uses nonce = baseNonce XOR frameIndex and AAD = "ib:<index>:<final>",
 * so frames can't be reordered, dropped or truncated without the final tag
 * failing. Streaming: 1 MiB frames, constant memory.
 */

import crypto from "node:crypto";

import { asyncIter } from "./tar.js";

export const ENC_MAGIC = Buffer.from("IBENC1\n", "latin1");
const FRAME = 1024 * 1024;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

export class WrongPassphraseError extends Error {
  constructor() {
    super("wrong passphrase (or the encrypted secrets were tampered with)");
    this.name = "WrongPassphraseError";
  }
}

export function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return crypto.scryptSync(passphrase.normalize("NFKC"), salt, 32, SCRYPT);
}

function nonceFor(base: Buffer, index: number): Buffer {
  const n = Buffer.from(base);
  const tail = n.readUInt32BE(8) ^ index;
  n.writeUInt32BE(tail >>> 0, 8);
  return n;
}

function aad(index: number, final: boolean): Buffer {
  return Buffer.from(`ib:${index}:${final ? 1 : 0}`);
}

/** Encrypt a chunk stream. Yields the encrypted container. */
export async function* encryptStream(
  source: AsyncIterable<Buffer> | Iterable<Buffer>,
  passphrase: string,
): AsyncGenerator<Buffer> {
  if (!passphrase || passphrase.length < 8) {
    throw new Error("passphrase must be at least 8 characters");
  }
  const salt = crypto.randomBytes(16);
  const base = crypto.randomBytes(12);
  const key = deriveKey(passphrase, salt);
  yield Buffer.concat([ENC_MAGIC, salt, base]);
  let index = 0;
  let pending = Buffer.alloc(0);
  const seal = (plain: Buffer, final: boolean): Buffer => {
    const c = crypto.createCipheriv("aes-256-gcm", key, nonceFor(base, index));
    c.setAAD(aad(index, final));
    const ct = Buffer.concat([c.update(plain), c.final()]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(plain.length, 0);
    index += 1;
    return Buffer.concat([len, ct, c.getAuthTag()]);
  };
  for await (const chunk of source as AsyncIterable<Buffer>) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
    // Keep at least one byte back so the final frame is always flagged final.
    while (pending.length > FRAME) {
      yield seal(pending.subarray(0, FRAME), false);
      pending = pending.subarray(FRAME);
    }
  }
  yield seal(pending, true);
}

/** Decrypt an IBENC1 container stream. Throws WrongPassphraseError on any auth failure. */
export async function* decryptStream(
  source: AsyncIterable<Buffer> | Iterable<Buffer>,
  passphrase: string,
): AsyncGenerator<Buffer> {
  let buf: Buffer = Buffer.alloc(0);
  const it = asyncIter(source);
  let done = false;
  const fill = async (n: number) => {
    while (buf.length < n && !done) {
      const r = await it.next();
      if (r.done) done = true;
      else buf = buf.length ? Buffer.concat([buf, r.value]) : Buffer.from(r.value);
    }
    return buf.length >= n;
  };
  if (!(await fill(ENC_MAGIC.length + 28))) throw new Error("encrypted secrets are truncated");
  if (!buf.subarray(0, ENC_MAGIC.length).equals(ENC_MAGIC)) {
    throw new Error("not an InfiniBot encrypted payload");
  }
  const salt = buf.subarray(ENC_MAGIC.length, ENC_MAGIC.length + 16);
  const base = buf.subarray(ENC_MAGIC.length + 16, ENC_MAGIC.length + 28);
  buf = buf.subarray(ENC_MAGIC.length + 28);
  const key = deriveKey(passphrase, Buffer.from(salt));
  let index = 0;
  for (;;) {
    if (!(await fill(4))) throw new WrongPassphraseError();
    const len = buf.readUInt32BE(0);
    if (len > FRAME) throw new WrongPassphraseError();
    if (!(await fill(4 + len + 16))) throw new WrongPassphraseError();
    const ct = buf.subarray(4, 4 + len);
    const tag = buf.subarray(4 + len, 4 + len + 16);
    buf = buf.subarray(4 + len + 16);
    const atEnd = buf.length === 0 && (done || !(await fill(1)));
    const d = crypto.createDecipheriv("aes-256-gcm", key, nonceFor(Buffer.from(base), index));
    d.setAAD(aad(index, atEnd));
    d.setAuthTag(tag);
    let plain: Buffer;
    try {
      plain = Buffer.concat([d.update(ct), d.final()]);
    } catch {
      throw new WrongPassphraseError();
    }
    index += 1;
    if (plain.length) yield plain;
    if (atEnd) return;
  }
}

export async function collect(source: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const p of source) parts.push(p);
  return Buffer.concat(parts);
}

export function sha256(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/** One-time pairing tokens are stored only as a hash. */
export function hashToken(token: string): string {
  return sha256(`ibtransfer:${token}`);
}

export function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ab.length === bb.length && ab.length > 0 && crypto.timingSafeEqual(ab, bb);
}
