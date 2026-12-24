// Shared alpha-stamping helper. Accepts a hex (`#abc` / `#aabbcc`), an
// `rgb(...)` / `rgba(...)` string, or `transparent` and returns an `rgba`
// string with the requested alpha. Used by glass surfaces and gradient
// overlays so every tint flows off the live theme primary instead of a
// hard-coded hex.

export function withAlpha(color, alpha) {
  if (!color || color === 'transparent') return `rgba(0,0,0,${alpha})`;
  if (typeof color !== 'string') return `rgba(255,255,255,${alpha})`;
  if (color.startsWith('#')) {
    let hex = color.slice(1);
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
    if (hex.length !== 6 && hex.length !== 8) return `rgba(255,255,255,${alpha})`;
    const num = parseInt(hex.slice(0, 6), 16);
    const r = (num >> 16) & 0xff;
    const g = (num >> 8) & 0xff;
    const b = num & 0xff;
    return `rgba(${r},${g},${b},${alpha})`;
  }
  const rgbMatch = color.match(/^rgba?\(([^)]+)\)$/);
  if (rgbMatch) {
    const parts = rgbMatch[1].split(',').map((p) => p.trim());
    const [r, g, b] = parts;
    return `rgba(${r},${g},${b},${alpha})`;
  }
  return color;
}

// A pane's light from above, with at most a breath of colour. The fill itself
// comes from the glass tokens; a colour or black floor here would turn it muddy.
export function glassGradient(tintHex, { top = 0.1 } = {}) {
  return [withAlpha(tintHex, Math.min(top, 0.1)), withAlpha(tintHex, 0.02), withAlpha(tintHex, 0)];
}

/** Bars across the top of a page. */
export function headerGradient() {
  return ['rgba(255,255,255,0.07)', 'rgba(255,255,255,0.04)', 'rgba(255,255,255,0.025)'];
}

// Inner-top highlight gradient (the "lift" effect).
export const innerTopHighlight = ['rgba(255,255,255,0.07)', 'rgba(255,255,255,0.00)'];

export default withAlpha;
