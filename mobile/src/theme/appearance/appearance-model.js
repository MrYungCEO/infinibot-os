/**
 * appearance-model — the maths behind the shared background photo and the
 * glass that sits on it. Pure functions, no React Native imports.
 *
 * Same idea as the web's glass-materials.ts, with one improvement a phone
 * needs: cards are narrow, so headings and labels often sit straight on the
 * photo. A single dim strong enough for the brightest spot would flatten the
 * whole picture. Instead the photo is measured in a grid and only the bright
 * areas are dimmed further (`scrimGrid`), so the rest keeps the owner's own
 * setting. The glass fill is then solved to be as clear as the result allows.
 */
import { ensureContrast } from '../../ui-kit/contrast';

export const APPEARANCE_DEFAULTS = Object.freeze({
  backgroundPhoto: null, backgroundBlur: 12, backgroundDim: 25, glassClarity: 60, photoId: null, updatedAt: 0,
});
const PHOTO_RE = /^(custom|builtin:[a-z0-9][a-z0-9-]{0,40})$/;

const clamp01 = (n) => (n < 0 ? 0 : n > 1 ? 1 : n);
function clampInt(v, min, max, fallback) {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n))) : fallback;
}

/** The gateway's `ui.appearance` record, cleaned (see APPEARANCE_CONTRACT.md). */
export function normalizeRecord(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    backgroundPhoto: typeof r.backgroundPhoto === 'string' && PHOTO_RE.test(r.backgroundPhoto) ? r.backgroundPhoto : null,
    backgroundBlur: clampInt(r.backgroundBlur, 0, 40, APPEARANCE_DEFAULTS.backgroundBlur),
    backgroundDim: clampInt(r.backgroundDim, 0, 80, APPEARANCE_DEFAULTS.backgroundDim),
    glassClarity: clampInt(r.glassClarity, 0, 100, APPEARANCE_DEFAULTS.glassClarity),
    photoId: typeof r.photoId === 'string' ? r.photoId : null,
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : 0,
  };
}

/** This phone's own choice. `web` (the default) follows the account. */
export function normalizeDevice(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const source = ['web', 'phone', 'off'].includes(d.source) ? d.source : 'web';
  const num = (v, max) => (typeof v === 'number' && Number.isFinite(v) ? clampInt(v, 0, max, 0) : null);
  const photo = typeof d.photo === 'string' && (d.photo === 'own' || PHOTO_RE.test(d.photo)) ? d.photo : null;
  return {
    source: source === 'phone' && !photo ? 'web' : source,
    photo,
    blur: num(d.blur, 40),
    dim: num(d.dim, 80),
    clarity: num(d.clarity, 100),
  };
}

/** What to show: the account's record with this phone's changes on top. */
export function effectiveAppearance(record, device) {
  const photo = device.source === 'off' ? null : device.source === 'phone' ? device.photo : record.backgroundPhoto;
  return {
    photo,
    blur: device.blur ?? record.backgroundBlur,
    dim: (device.dim ?? record.backgroundDim) / 100,
    clarity: (device.clarity ?? record.glassClarity) / 100,
  };
}

// ── contrast ────────────────────────────────────────────────────────────

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function ratio(a, b) {
  const x = lin(a);
  const y = lin(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** Contrast of text (grey `fg` at `alpha`) painted on a surface grey. */
export const textContrast = (fg, alpha, surface) => ratio(alpha * fg + (1 - alpha) * surface, surface);

/** Text strengths used over a photo (a little firmer than on a plain page). */
export const PHOTO_TEXT = { secondary: 0.86, muted: 0.8, dim: 0.8, tertiary: 0.66 };
const AA = 4.5;

const MATERIAL = {
  // dark: smoked clear glass. light: porcelain.
  dark: { fg: 0.96, fill: [28, 29, 33], target: 0.23, thin: [255, 255, 255, 0.05], clear: 0.28, frosted: 0.68 },
  light: { fg: 0.1, fill: [252, 252, 254], target: 0.9, thin: [255, 255, 255, 0.34], clear: 0.42, frosted: 0.84 },
};

/** The brightest (dark theme) or darkest (light theme) grey that keeps muted text at 4.5:1. */
export function backdropLimit(mode) {
  const light = mode === 'light';
  const fg = MATERIAL[light ? 'light' : 'dark'].fg;
  let ok = light ? 1 : 0;
  let bad = light ? 0 : 1;
  for (let i = 0; i < 22; i += 1) {
    const mid = (ok + bad) / 2;
    if (textContrast(fg, PHOTO_TEXT.muted, mid) >= AA + 0.12) ok = mid; else bad = mid;
  }
  // Coloured text (links, times, section labels) also sits straight on the
  // photo. Past this point it could only be readable by losing its hue.
  return light ? Math.max(ok, 0.74) : Math.min(ok, 0.3);
}

/** Extra alpha needed so a region whose worst grey is `v` respects the limit. */
function neededScrim(mode, v, limit) {
  if (mode === 'light') return v >= limit ? 0 : (limit - v) / (1 - v);
  return v <= limit ? 0 : 1 - limit / v;
}

const spread = (src, cols, rows, pick) => {
  const at = (x, y) => src[Math.max(0, Math.min(rows - 1, y)) * cols + Math.max(0, Math.min(cols - 1, x))];
  const out = new Array(cols * rows);
  for (let y = 0; y < rows; y += 1) for (let x = 0; x < cols; x += 1) {
    const n = [];
    for (let j = -1; j <= 1; j += 1) for (let i = -1; i <= 1; i += 1) n.push(at(x + i, y + j));
    out[y * cols + x] = pick(n);
  }
  return out;
};

/**
 * Dim per grid cell: never below the owner's own dim, and enough to keep text
 * readable. Grown two cells and then softened twice, so the edge between two
 * cells is smooth and never drops under what either of them needs.
 * Without a grid (a file we could not measure) one even, cautious value.
 */
export function scrimGrid(mode, grid, dim) {
  const limit = backdropLimit(mode);
  if (!grid) {
    const worst = mode === 'light' ? 0 : 1;
    return { even: Math.max(dim, neededScrim(mode, worst, limit)), worst: limit };
  }
  const src = mode === 'light' ? grid.min : grid.max;
  const need = src.map((v) => Math.max(dim, neededScrim(mode, v, limit)));
  if (need.every((v) => v - dim < 0.004)) {
    const w = src.map((v) => applyScrim(mode, v, dim));
    return { even: dim, worst: mode === 'light' ? Math.min(...w) : Math.max(...w) };
  }
  const grow = (a) => spread(a, grid.cols, grid.rows, (n) => Math.max(...n));
  const soft = (a) => spread(a, grid.cols, grid.rows, (n) => n.reduce((x, y) => x + y, 0) / 9);
  const alpha = soft(soft(grow(grow(grow(need)))));
  return { alpha, cols: grid.cols, rows: grid.rows, worst: limit };
}

export function applyScrim(mode, v, s) {
  return mode === 'light' ? v + (1 - v) * s : v * (1 - s);
}

/**
 * Glass for one appearance: fills per tier plus the worst surface greys text
 * can sit on. `worst` is the backdrop's worst grey after the dim; null = no
 * photo (the plain, dark or light, page).
 */
export function solveGlass(mode, clarity, worst) {
  const light = mode === 'light';
  const m = MATERIAL[light ? 'light' : 'dark'];
  const fill = m.fill[0] / 255;
  const over = (a, v) => a * fill + (1 - a) * v;
  const back = worst ?? (light ? 0.93 : 0.12);
  let a = m.frosted + (m.clear - m.frosted) * clamp01(clarity);
  const fine = (x) => (light ? over(x, back) >= m.target : over(x, back) <= m.target);
  while (!fine(a) && a < 0.96) a += 0.01;
  const tier = (x) => `rgba(${m.fill.join(',')},${Math.round(Math.min(0.97, x) * 1000) / 1000})`;
  const surface = over(a, back);
  const onThin = light ? surface : surface + (1 - surface) * m.thin[3];
  // Sheets float over live content (bright text, pictures), not only the photo.
  const thick = Math.max(light ? 0.86 : 0.74, a + 0.12);
  return {
    mode: light ? 'light' : 'dark',
    regular: tier(a),
    chrome: tier(light ? a : Math.max(0.4, a - 0.02)),
    thick: tier(thick),
    // The same over the dark veil behind a sheet, so it can be clearer.
    sheet: tier(light ? thick : Math.max(0.58, a + 0.04)),
    // No live blur behind it: a little denser, so detail does not compete with text.
    still: tier(a + (light ? 0.04 : 0.08)),
    solid: light ? '#fbfaf7' : '#161618',
    thin: `rgba(${m.thin.join(',')})`,
    alpha: a,
    surface,
    onThin,
    // The worst grey for coloured text: the bare photo, or the thin glass.
    // Without a photo: where the theme's own light pools are brightest.
    colorOn: light ? Math.min(onThin, worst ?? 1) : Math.max(onThin, worst ?? 0.23),
  };
}

/** Everything the palette and the surfaces need for one look. */
export function solveLook({ mode, photo, dim, clarity, grid }) {
  const light = mode === 'light' ? 'light' : 'dark';
  if (!photo) return { photo: false, scrim: null, glass: solveGlass(light, clarity, null) };
  const scrim = scrimGrid(light, grid, dim);
  return { photo: true, scrim, glass: solveGlass(light, clarity, scrim.worst) };
}

const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0');
/** `color` moved just far enough to read on grey `surface`; always a #rrggbb. */
export function readableOn(color, surface, min = AA) {
  const g = Math.round(surface * 255);
  const out = ensureContrast(color, `rgb(${g}, ${g}, ${g})`, min);
  const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(out);
  return m ? `#${hex2(+m[1])}${hex2(+m[2])}${hex2(+m[3])}` : out;
}
