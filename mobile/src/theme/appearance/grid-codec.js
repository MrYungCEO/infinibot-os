/** Brightness grids as short strings (one byte per cell) for storage. */
import { base64ToBytes, bytesToBase64 } from './jpeg-luma';

export function packGrid(g) {
  if (!g) return null;
  const b = (a) => bytesToBase64(Uint8Array.from(a, (v) => Math.round(v * 255)));
  return { cols: g.cols, rows: g.rows, width: g.width, height: g.height, max: b(g.max), min: b(g.min) };
}

export function unpackGrid(p) {
  if (!p || !(p.cols > 0) || !(p.rows > 0)) return null;
  const f = (s) => Array.from(base64ToBytes(String(s || '')), (v) => v / 255);
  const max = f(p.max);
  const min = f(p.min);
  const n = p.cols * p.rows;
  if (max.length < n || min.length < n) return null;
  return { cols: p.cols, rows: p.rows, width: p.width, height: p.height, max: max.slice(0, n), min: min.slice(0, n) };
}
