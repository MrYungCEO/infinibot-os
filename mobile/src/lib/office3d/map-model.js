/** Geometry of the office mini-map: office metres ↔ map points. Pure, unit-tested. */

/** Fit every room into `max` points; y on the map is z in the office. */
export function mapFrame(rooms, maxW, maxH = maxW, pad = 6) {
  if (!rooms?.length) return null;
  const x0 = Math.min(...rooms.map((r) => r.x));
  const z0 = Math.min(...rooms.map((r) => r.z));
  const w = Math.max(...rooms.map((r) => r.x + r.w)) - x0;
  const d = Math.max(...rooms.map((r) => r.z + r.d)) - z0;
  const k = Math.min((maxW - pad * 2) / w, (maxH - pad * 2) / d);
  return {
    k, w: w * k + pad * 2, h: d * k + pad * 2,
    toMap: (x, z) => ({ x: (x - x0) * k + pad, y: (z - z0) * k + pad }),
    toOffice: (x, y) => ({ x: (x - pad) / k + x0, z: (y - pad) / k + z0 }),
  };
}

export const clampTo = (f, p, m = 4) => ({ x: Math.max(m, Math.min(f.w - m, p.x)), y: Math.max(m, Math.min(f.h - m, p.y)) });

/** Walker yaw (three.js, 0 looks to −z) → clockwise degrees of an arrow that points up. */
export const headingDeg = (yaw) => (-yaw * 180) / Math.PI;

/** Next heading without spinning the long way round. */
export function nearestTurn(prev, next) {
  return prev + ((((next - prev) % 360) + 540) % 360) - 180;
}
