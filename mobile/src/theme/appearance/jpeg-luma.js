/**
 * jpeg-luma — how bright a JPEG is, and where, without decoding the picture.
 *
 * React Native cannot read pixels back from an <Image>, but the adaptive dim
 * (appearance-model.js) needs to know where a background photo is bright. A
 * JPEG already stores the mean colour of every 8x8 block (the DC coefficient),
 * so this walks the entropy-coded data, keeps only those means and throws the
 * detail away. Baseline and progressive files both work; anything else returns
 * null and the caller falls back to an even, cautious dim.
 *
 * The walk yields to the event loop, so a large photo never blocks the UI.
 */

const SOF_OK = new Set([0xc0, 0xc1, 0xc2]);

function buildHuffman(counts, symbols) {
  // Canonical code → symbol, as [firstCode, firstIndex, count] per length.
  const len = [];
  let code = 0;
  let k = 0;
  for (let i = 0; i < 16; i += 1) {
    len.push([code, k, counts[i]]);
    code = (code + counts[i]) << 1;
    k += counts[i];
  }
  return { len, symbols };
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function linearToSrgb(c) {
  const v = c < 0 ? 0 : c > 1 ? 1 : c;
  return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
}
/** The grey (0-1) with the same luminance as an sRGB colour (0-1 channels). */
export function greyOf(r, g, b) {
  return linearToSrgb(0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b));
}

/** Width and height from the header, or null. */
export function jpegSize(bytes) {
  const h = readHeaders(bytes);
  return h ? { width: h.width, height: h.height } : null;
}

function readHeaders(d) {
  if (!d || d.length < 4 || d[0] !== 0xff || d[1] !== 0xd8) return null;
  const out = { qt: [], dc: [], ac: [], comps: [], restart: 0 };
  let p = 2;
  while (p + 4 <= d.length) {
    if (d[p] !== 0xff) { p += 1; continue; }
    const m = d[p + 1];
    if (m === 0xff) { p += 1; continue; }
    p += 2;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) continue;
    if (m === 0xd9) return null;
    const size = (d[p] << 8) | d[p + 1];
    const end = p + size;
    if (size < 2 || end > d.length) return null;
    let q = p + 2;
    if (m === 0xdb) {
      while (q < end) {
        const pq = d[q] >> 4;
        const t = d[q] & 15;
        q += 1;
        out.qt[t] = pq ? (d[q] << 8) | d[q + 1] : d[q];
        q += pq ? 128 : 64;
      }
    } else if (m === 0xc4) {
      while (q < end) {
        const cls = d[q] >> 4;
        const t = d[q] & 15;
        q += 1;
        const counts = Array.from(d.subarray(q, q + 16));
        q += 16;
        const n = counts.reduce((a, b) => a + b, 0);
        (cls ? out.ac : out.dc)[t] = buildHuffman(counts, d.subarray(q, q + n));
        q += n;
      }
    } else if (m === 0xdd) {
      out.restart = (d[q] << 8) | d[q + 1];
    } else if (m >= 0xc0 && m <= 0xcf && m !== 0xc8 && m !== 0xcc) {
      if (!SOF_OK.has(m) || d[q] !== 8) return null;
      out.progressive = m === 0xc2;
      out.height = (d[q + 1] << 8) | d[q + 2];
      out.width = (d[q + 3] << 8) | d[q + 4];
      const n = d[q + 5];
      for (let i = 0; i < n; i += 1) {
        const o = q + 6 + i * 3;
        out.comps.push({ id: d[o], h: d[o + 1] >> 4, v: d[o + 1] & 15, tq: d[o + 2] });
      }
    } else if (m === 0xda) {
      if (!out.width || !out.height || !(out.comps.length === 1 || out.comps.length === 3)) return null;
      const n = d[q];
      // The first scan must carry every component's DC (it does in both the
      // baseline files browsers write and standard progressive ones).
      if (n !== out.comps.length) return null;
      for (let i = 0; i < n; i += 1) {
        const c = out.comps.find((x) => x.id === d[q + 1 + i * 2]);
        if (!c) return null;
        c.td = d[q + 2 + i * 2] >> 4;
        c.ta = d[q + 2 + i * 2] & 15;
      }
      if (out.progressive && (d[q + 1 + n * 2] !== 0 || d[q + 2 + n * 2] !== 0)) return null;
      out.shift = out.progressive ? d[q + 3 + n * 2] & 15 : 0;
      out.data = end;
      return out;
    }
    p = end;
  }
  return null;
}

const tick = () => new Promise((r) => { setTimeout(r, 0); });

/**
 * Brightness grid of a JPEG.
 * @param {Uint8Array} d
 * @param {{ cols?: number, budget?: number }} [o] grid width, and MCUs per slice
 * @returns {Promise<{ cols, rows, max: number[], min: number[], width, height } | null>}
 *          greys 0-1: the brightest and darkest 8x8 block mean in each cell
 */
export async function jpegBrightnessGrid(d, { cols = 48, budget = 6000 } = {}) {
  const h = readHeaders(d);
  if (!h) return null;
  const hMax = Math.max(...h.comps.map((c) => c.h));
  const vMax = Math.max(...h.comps.map((c) => c.v));
  const single = h.comps.length === 1;
  const mcuW = single ? 8 : hMax * 8;
  const mcuH = single ? 8 : vMax * 8;
  const mx = Math.ceil(h.width / mcuW);
  const my = Math.ceil(h.height / mcuH);
  const nc = Math.max(1, Math.min(cols, mx * (mcuW / 8)));
  const nr = Math.max(1, Math.round((nc * h.height) / h.width));
  const max = new Array(nc * nr).fill(-1);
  const min = new Array(nc * nr).fill(2);

  let pos = h.data;
  let bits = 0;
  let nbits = 0;
  let ended = false;
  const bit = () => {
    if (!nbits) {
      let b = pos < d.length ? d[pos] : 0;
      if (pos >= d.length) ended = true;
      if (b === 0xff) {
        if (d[pos + 1] === 0) pos += 2;
        else { b = 0; ended = true; } // a marker: feed zeros, stop after this MCU
      } else pos += 1;
      bits = b;
      nbits = 8;
    }
    nbits -= 1;
    return (bits >> nbits) & 1;
  };
  const read = (n) => { let v = 0; for (let i = 0; i < n; i += 1) v = (v << 1) | bit(); return v; };
  const symbol = (t) => {
    let code = 0;
    for (let i = 0; i < 16; i += 1) {
      code = (code << 1) | bit();
      const [first, idx, count] = t.len[i];
      if (code - first < count && code >= first) return t.symbols[idx + code - first];
    }
    ended = true;
    return 0;
  };

  for (const c of h.comps) {
    c.pred = 0;
    c.q = (h.qt[c.tq] || 1) / 8;
    c.n = single ? 1 : c.h * c.v;
    c.out = new Float32Array(c.n);
    if (!h.dc[c.td] || (!h.progressive && !h.ac[c.ta])) return null;
  }

  const total = mx * my;
  let done = 0;
  for (; done < total; done += 1) {
    if (h.restart && done && done % h.restart === 0) {
      nbits = 0;
      while (pos + 1 < d.length && !(d[pos] === 0xff && d[pos + 1] >= 0xd0 && d[pos + 1] <= 0xd7)) pos += 1;
      pos += 2;
      ended = false;
      for (const c of h.comps) c.pred = 0;
    }
    for (const c of h.comps) {
      for (let b = 0; b < c.n; b += 1) {
        const s = symbol(h.dc[c.td]);
        if (s) {
          const v = read(s);
          c.pred += v < 1 << (s - 1) ? v - (1 << s) + 1 : v;
        }
        c.out[b] = c.pred * (1 << h.shift) * c.q;
        if (h.progressive) continue;
        for (let k = 1; k < 64;) { // skip the detail
          const rs = symbol(h.ac[c.ta]);
          const size = rs & 15;
          if (!size) { if (rs !== 0xf0) break; k += 16; } else { read(size); k += (rs >> 4) + 1; }
        }
      }
    }
    if (ended && done < total - 1 && !h.restart) break;
    const [Y, Cb, Cr] = h.comps;
    const bx = done % mx;
    const by = Math.floor(done / mx);
    const yw = single ? 1 : Y.h;
    for (let b = 0; b < Y.n; b += 1) {
      const px = bx * mcuW + ((b % yw) + 0.5) * (mcuW / yw);
      const py = by * mcuH + (Math.floor(b / yw) + 0.5) * (mcuH / (Y.n / yw));
      if (px >= h.width + 4 || py >= h.height + 4) continue;
      const y = Y.out[b] + 128;
      const cb = single ? 0 : Cb.out[0];
      const cr = single ? 0 : Cr.out[0];
      const ch = (v) => Math.max(0, Math.min(1, v / 255));
      const g = greyOf(ch(y + 1.402 * cr), ch(y - 0.344136 * cb - 0.714136 * cr), ch(y + 1.772 * cb));
      const i = Math.min(nr - 1, Math.floor((py / h.height) * nr)) * nc + Math.min(nc - 1, Math.floor((px / h.width) * nc));
      if (g > max[i]) max[i] = g;
      if (g < min[i]) min[i] = g;
    }
    if (done % budget === budget - 1) await tick(); // eslint-disable-line no-await-in-loop
  }
  if (done < total * 0.98) return null; // truncated or damaged: do not trust it
  for (let i = 0; i < max.length; i += 1) if (max[i] < 0) { max[i] = 1; min[i] = 0; }
  return { cols: nc, rows: nr, max, min, width: h.width, height: h.height };
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
let rev = null;
export function base64ToBytes(s) {
  if (!rev) { rev = new Uint8Array(128); for (let i = 0; i < 64; i += 1) rev[B64.charCodeAt(i)] = i; }
  const str = s.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((str.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < str.length; i += 4) {
    const n = (rev[str.charCodeAt(i)] << 18) | (rev[str.charCodeAt(i + 1)] << 12)
      | ((rev[str.charCodeAt(i + 2)] || 0) << 6) | (rev[str.charCodeAt(i + 3)] || 0);
    if (o < out.length) out[o++] = n >> 16;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}
export function bytesToBase64(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] || 0) << 8) | (b[i + 2] || 0);
    s += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < b.length ? B64[n & 63] : '=');
  }
  return s;
}
