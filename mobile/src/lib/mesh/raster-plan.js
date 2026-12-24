// raster-plan.js — when the cached picture of the station must be redrawn.
//
// The station (thousands of vector shapes) is drawn once into a picture a
// little larger than the screen; panning and pinching only move that picture.
// It is redrawn when the camera has come to rest at another zoom (sharpness)
// or when the view runs out of picture.

/** Extra picture on each side, as a fraction of the view. */
export const OVERSCAN = 0.3;
/** At rest, redraw when less than this fraction of the view is left on a side. */
const REST_MARGIN = 0.08;

function viewRect(cam, size) {
  'worklet';
  return { x0: -cam.x / cam.k, y0: -cam.y / cam.k, x1: (size.w - cam.x) / cam.k, y1: (size.h - cam.y) / cam.k };
}

/** Does the picture cover the view (+ margin), ignoring space outside the drawn world? */
export function covers(raster, cam, size, drawn, margin = 0) {
  'worklet';
  if (!raster) return false;
  const v = viewRect(cam, size);
  const mx = ((v.x1 - v.x0) * margin);
  const my = ((v.y1 - v.y0) * margin);
  return Math.max(v.x0 - mx, drawn.minX) >= raster.x0 - 0.01 && Math.max(v.y0 - my, drawn.minY) >= raster.y0 - 0.01
    && Math.min(v.x1 + mx, drawn.maxX) <= raster.x1 + 0.01 && Math.min(v.y1 + my, drawn.maxY) <= raster.y1 + 0.01;
}

/** The picture for a camera: a world rect whose pixels line up with the screen's. */
export function rasterFor(cam, size, drawn, overscan = OVERSCAN) {
  const { k } = cam;
  const px = (v, o) => v * k + o;
  const l = Math.floor(Math.max(-size.w * overscan, px(drawn.minX, cam.x)));
  const t = Math.floor(Math.max(-size.h * overscan, px(drawn.minY, cam.y)));
  const r = Math.ceil(Math.min(size.w * (1 + overscan), px(drawn.maxX, cam.x)));
  const b = Math.ceil(Math.min(size.h * (1 + overscan), px(drawn.maxY, cam.y)));
  const w = Math.max(1, r - l);
  const h = Math.max(1, b - t);
  const x0 = (l - cam.x) / k;
  const y0 = (t - cam.y) / k;
  return { k, w, h, x0, y0, x1: x0 + w / k, y1: y0 + h / k };
}

/** Next picture, or `cur` when it still does. `rest`: the camera is not moving. */
export function planRaster(cur, cam, size, drawn, rest) {
  if (!cam || !size.w || !size.h) return cur;
  if (cur) {
    const sameZoom = Math.abs(cam.k / cur.k - 1) < 0.002;
    if (rest ? sameZoom && covers(cur, cam, size, drawn, REST_MARGIN) : covers(cur, cam, size, drawn)) return cur;
  }
  return rasterFor(cam, size, drawn);
}

/** Nudge (< 1 device px) that puts the picture's pixels on the screen's grid. */
export function snapToGrid(cam, raster, pixelRatio) {
  'worklet';
  if (!raster || Math.abs(cam.k / raster.k - 1) > 0.002) return { x: cam.x, y: cam.y };
  const sx = raster.x0 * cam.k;
  const sy = raster.y0 * cam.k;
  return { x: Math.round((cam.x + sx) * pixelRatio) / pixelRatio - sx, y: Math.round((cam.y + sy) * pixelRatio) / pixelRatio - sy };
}

/** Everything StationLayer paints: the playable box + the nebula, signs and trims. */
export function drawnBounds(bounds, centre) {
  return {
    minX: Math.min(bounds.minX - 160, centre.x - 1470),
    maxX: Math.max(bounds.maxX + 160, centre.x + 1470),
    minY: Math.min(bounds.minY - 160, centre.y - 820),
    maxY: Math.max(bounds.maxY + 160, centre.y + 820),
  };
}
