/**
 * alpha-png — a tiny one-colour PNG whose transparency varies, as a data URI.
 * Used for the local dim over a background photo: ~48x27 px, stretched by the
 * GPU, so it costs nothing to draw. No compression library needed at this size.
 */
import { bytesToBase64 } from './jpeg-luma';

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i += 1) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
function chunk(type, data) {
  const body = [...type].map((c) => c.charCodeAt(0)).concat(data);
  return [...u32(data.length), ...body, ...u32(crc32(body))];
}

/** @param {number[]} alpha 0-1 per pixel, row by row. @param {number} grey 0-255 */
export function alphaPng(alpha, cols, rows, grey = 0) {
  const raw = [];
  for (let y = 0; y < rows; y += 1) {
    raw.push(0); // no filter
    for (let x = 0; x < cols; x += 1) raw.push(grey, Math.round(Math.max(0, Math.min(1, alpha[y * cols + x])) * 255));
  }
  let a = 1;
  let b = 0;
  for (const v of raw) { a = (a + v) % 65521; b = (b + a) % 65521; }
  const z = [0x78, 0x01];
  for (let i = 0; i < raw.length; i += 65535) {
    const part = raw.slice(i, i + 65535);
    const n = part.length;
    z.push(i + n >= raw.length ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255, ...part);
  }
  z.push(...u32(((b << 16) | a) >>> 0));
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', [...u32(cols), ...u32(rows), 8, 4, 0, 0, 0]), // 8-bit grey + alpha
    ...chunk('IDAT', z), ...chunk('IEND', [])];
  return `data:image/png;base64,${bytesToBase64(png)}`;
}
