/** The rules that keep text readable on any photo, and the phone's own choices. */
import {
  APPEARANCE_DEFAULTS, PHOTO_TEXT, applyScrim, backdropLimit, effectiveAppearance, normalizeDevice, normalizeRecord, readableOn, scrimGrid, solveLook, textContrast,
} from '../theme/appearance/appearance-model';
import { BUILTIN_BACKGROUNDS, builtinPhoto } from '../theme/appearance/backgrounds';
import { BUILT_IN_PALETTES, resolveColors } from '../theme/palettes';
import { contrastRatio } from '../ui-kit/contrast';

const flat = (v, cols = 48, rows = 27) => ({ cols, rows, min: new Array(cols * rows).fill(v), max: new Array(cols * rows).fill(v) });
/** The hardest photo there is: white squares beside black ones. */
const checker = () => {
  const g = flat(0);
  g.max = g.max.map((_, i) => ((Math.floor(i / 48 / 3) + Math.floor((i % 48) / 3)) % 2 ? 1 : 0));
  g.min = g.max;
  return g;
};
const FG = { dark: 0.96, light: 0.1 };

describe('reading over a photo', () => {
  const grids = { white: flat(1), black: flat(0), grey: flat(0.5), checker: checker(), ...Object.fromEntries(BUILTIN_BACKGROUNDS.map((b) => [b.id, builtinPhoto(b.id).grid])) };
  for (const mode of ['dark', 'light']) {
    for (const [name, grid] of Object.entries(grids)) {
      test(`${mode}: muted text is at least 4.5:1 everywhere on "${name}", even with the dim at zero`, () => {
        const scrim = scrimGrid(mode, grid, 0);
        const src = mode === 'light' ? grid.min : grid.max;
        let worst = 99;
        src.forEach((v, i) => {
          const seen = applyScrim(mode, v, scrim.alpha ? scrim.alpha[i] : scrim.even);
          worst = Math.min(worst, textContrast(FG[mode], PHOTO_TEXT.muted, seen));
        });
        expect(worst).toBeGreaterThanOrEqual(4.5);
      });
      test(`${mode}: the same on the glass over "${name}", at the clearest setting`, () => {
        const { glass } = solveLook({ mode, photo: true, dim: 0, clarity: 1, grid });
        expect(textContrast(FG[mode], PHOTO_TEXT.muted, glass.surface)).toBeGreaterThanOrEqual(4.5);
        expect(textContrast(FG[mode], PHOTO_TEXT.muted, glass.onThin)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  test('the dim only deepens where the photo is bright', () => {
    const g = flat(0.1);
    for (let y = 0; y < 8; y += 1) for (let x = 0; x < 10; x += 1) { g.max[y * 48 + x] = 1; }
    const { alpha } = scrimGrid('dark', g, 0.2);
    expect(alpha[0]).toBeGreaterThan(0.6);
    expect(alpha[26 * 48 + 47]).toBeCloseTo(0.2, 5);
  });

  test('a dark photo keeps exactly the dim the owner chose', () => {
    expect(scrimGrid('dark', flat(0.1), 0.21)).toMatchObject({ even: 0.21 });
  });

  test('a photo that could not be measured gets one safe dim', () => {
    const s = scrimGrid('dark', null, 0);
    expect(1 - s.even).toBeLessThanOrEqual(backdropLimit('dark') + 1e-6);
  });

  test('clarity makes the glass clearer, never solid', () => {
    const at = (clarity) => solveLook({ mode: 'dark', photo: true, dim: 0.2, clarity, grid: flat(0.2) }).glass.alpha;
    expect(at(1)).toBeLessThan(at(0.5));
    expect(at(0.5)).toBeLessThan(at(0));
    expect(at(1)).toBeLessThan(0.35);
  });
});

describe('theme colours over a photo', () => {
  test('coloured text is lifted just enough, and its hue is kept', () => {
    const look = solveLook({ mode: 'dark', photo: true, dim: 0.2, clarity: 0.5, grid: flat(1) });
    const plain = resolveColors({ mode: 'dark', paletteId: 'forest' });
    const lifted = resolveColors({ mode: 'dark', paletteId: 'forest' }, look);
    expect(lifted.primary).not.toBe(plain.primary);
    expect(readableOn(lifted.primary, look.glass.colorOn)).toBe(lifted.primary);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(lifted.primary.slice(i, i + 2), 16));
    expect(g).toBeGreaterThan(Math.max(r, b));
  });

  test('accent text, accent pills and solid buttons are readable in every palette, on the hardest photo', () => {
    for (const { id, mode } of BUILT_IN_PALETTES) {
      const look = solveLook({ mode, photo: true, dim: 0, clarity: 1, grid: checker() });
      const c = resolveColors({ mode, paletteId: id }, look);
      const g = Math.round(look.glass.colorOn * 255);
      const page = `rgb(${g}, ${g}, ${g})`;
      for (const k of ['primary', 'accent', 'success', 'warning', 'error', 'info']) {
        expect([id, k, contrastRatio(c[k], page) >= 4.49]).toEqual([id, k, true]);
      }
      expect([id, contrastRatio(c.primaryOnTint, page) >= 4.49]).toEqual([id, true]);
      expect([id, contrastRatio(c.onPrimary, c.primary) >= 4.5]).toEqual([id, true]);
    }
  });

  test('a white glass tint never becomes a grey card', () => {
    const c = resolveColors({ mode: 'dark', paletteId: 'forest', tokens: { surfaceTint: '#ffffff' } }, solveLook({ mode: 'dark', photo: false, dim: 0, clarity: 0.5, grid: null }));
    const red = c.surface[0] === '#' ? parseInt(c.surface.slice(1, 3), 16) : Number(/\d+/.exec(c.surface)[0]);
    expect(red).toBeLessThan(40);
  });
});

describe('web settings and this phone', () => {
  const record = normalizeRecord({ backgroundPhoto: 'builtin:lake', backgroundBlur: 5, backgroundDim: 21, glassClarity: 52 });
  test('the default is the same as the web', () => {
    expect(effectiveAppearance(record, normalizeDevice(null))).toEqual({ photo: 'builtin:lake', blur: 5, dim: 0.21, clarity: 0.52 });
  });
  test('off removes only the photo', () => {
    expect(effectiveAppearance(record, normalizeDevice({ source: 'off' }))).toEqual({ photo: null, blur: 5, dim: 0.21, clarity: 0.52 });
  });
  test('its own photo and one own level; the rest still follows the web', () => {
    expect(effectiveAppearance(record, normalizeDevice({ source: 'phone', photo: 'builtin:dunes', blur: 0 }))).toEqual({ photo: 'builtin:dunes', blur: 0, dim: 0.21, clarity: 0.52 });
  });
  test('damaged or foreign values fall back', () => {
    expect(normalizeRecord({ backgroundPhoto: 'https://evil/x.jpg', backgroundBlur: 'x', backgroundDim: 900 })).toMatchObject({ backgroundPhoto: APPEARANCE_DEFAULTS.backgroundPhoto, backgroundBlur: APPEARANCE_DEFAULTS.backgroundBlur, backgroundDim: 80 });
    expect(normalizeDevice({ source: 'phone' }).source).toBe('web');
    expect(normalizeDevice('nope')).toMatchObject({ source: 'web', blur: null });
  });
});
