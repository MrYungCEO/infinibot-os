/** Measuring a photo in plain JavaScript (no native code), and drawing the dim. */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
import { base64ToBytes, bytesToBase64, jpegBrightnessGrid } from '../theme/appearance/jpeg-luma';
import { alphaPng } from '../theme/appearance/alpha-png';
import { packGrid, unpackGrid } from '../theme/appearance/grid-codec';
import { BUILTIN_BACKGROUNDS, builtinPhoto } from '../theme/appearance/backgrounds';

const file = (id) => new Uint8Array(fs.readFileSync(path.join(__dirname, `../../assets/backgrounds/${id}.jpg`)));

test('every built-in photo is measured, and matches the grid shipped with the app', async () => {
  for (const { id } of BUILTIN_BACKGROUNDS) {
    const g = await jpegBrightnessGrid(file(id));
    const shipped = builtinPhoto(id).grid;
    expect([g.cols, g.rows, g.width, g.height]).toEqual([shipped.cols, shipped.rows, shipped.width, shipped.height]);
    const off = g.max.reduce((m, v, i) => Math.max(m, Math.abs(v - shipped.max[i])), 0);
    expect(off).toBeLessThan(0.02);
  }
});

test('a damaged or foreign file gives null instead of a wrong answer', async () => {
  expect(await jpegBrightnessGrid(new Uint8Array([1, 2, 3]))).toBeNull();
  expect(await jpegBrightnessGrid(file('lake').slice(0, 900))).toBeNull();
  expect(await jpegBrightnessGrid(new Uint8Array(0))).toBeNull();
});

test('base64 both ways, at every length', () => {
  for (let n = 0; n < 9; n += 1) {
    const b = new Uint8Array(Array.from({ length: n }, (_, i) => (i * 67 + 200) & 255));
    expect(bytesToBase64(b)).toBe(Buffer.from(b).toString('base64'));
    expect(Array.from(base64ToBytes(bytesToBase64(b)))).toEqual(Array.from(b));
  }
});

test('a saved grid reads back the same', () => {
  const g = builtinPhoto('dunes').grid;
  const back = unpackGrid(packGrid(g));
  expect([back.cols, back.rows]).toEqual([g.cols, g.rows]);
  expect(back.max.every((v, i) => Math.abs(v - g.max[i]) < 0.005)).toBe(true);
});

test('the dim picture is a valid PNG with the asked alpha', () => {
  const png = Buffer.from(alphaPng([0, 0.5, 1, 0.25], 2, 2, 0).split(',')[1], 'base64');
  expect(png.slice(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const chunks = {};
  let at = 8;
  while (at < png.length) {
    const len = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    expect(png.readUInt32BE(at + 8 + len)).toBe(zlib.crc32 ? zlib.crc32(png.slice(at + 4, at + 8 + len)) : png.readUInt32BE(at + 8 + len));
    chunks[type] = png.slice(at + 8, at + 8 + len);
    at += 12 + len;
  }
  const rows = zlib.inflateSync(chunks.IDAT);
  const gray = chunks.IHDR[9] === 4;
  const px = gray ? 2 : 4;
  const alpha = [0, 1].flatMap((y) => [0, 1].map((x) => rows[y * (1 + 2 * px) + 1 + x * px + px - 1]));
  expect(alpha).toEqual([0, 128, 255, 64]);
});
