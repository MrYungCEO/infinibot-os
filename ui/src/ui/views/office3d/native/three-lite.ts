/**
 * three, with tessellation capped — what furniture builders import in the
 * native bundle (build-office3d-native.mjs swaps the module). Same shapes and
 * proportions as the web office, a fraction of the triangles for phones.
 */
import * as T from "three";
export * from "three";

const cap = (v: number | undefined, d: number, max: number) => Math.min(max, Math.max(1, Math.round(v ?? d)));

export class BoxGeometry extends T.BoxGeometry {
  constructor(w?: number, h?: number, d?: number, ws?: number, hs?: number, ds?: number) {
    super(w, h, d, cap(ws, 1, 3), cap(hs, 1, 3), cap(ds, 1, 3));
  }
}
export class SphereGeometry extends T.SphereGeometry {
  constructor(r?: number, ws?: number, hs?: number, ps?: number, pl?: number, ts?: number, tl?: number) {
    const small = (r ?? 1) < 0.07;
    super(r, cap(ws, 32, small ? 6 : 10), cap(hs, 16, small ? 4 : 7), ps, pl, ts, tl);
  }
}
export class CylinderGeometry extends T.CylinderGeometry {
  constructor(rt?: number, rb?: number, h?: number, rs?: number, hs?: number, open?: boolean, ts?: number, tl?: number) {
    const r = Math.max(rt ?? 1, rb ?? 1);
    super(rt, rb, h, cap(rs, 32, r < 0.04 ? 5 : r < 0.15 ? 8 : 14), cap(hs, 1, 2), open, ts, tl);
  }
}
export class ConeGeometry extends T.ConeGeometry {
  constructor(r?: number, h?: number, rs?: number, hs?: number, open?: boolean, ts?: number, tl?: number) {
    super(r, h, cap(rs, 32, 8), cap(hs, 1, 2), open, ts, tl);
  }
}
export class CapsuleGeometry extends T.CapsuleGeometry {
  constructor(r?: number, l?: number, cs?: number, rs?: number) {
    super(r, l, cap(cs, 4, 2), cap(rs, 8, 7));
  }
}
export class TorusGeometry extends T.TorusGeometry {
  constructor(r?: number, t?: number, rs?: number, ts?: number, arc?: number) {
    super(r, t, cap(rs, 12, 4), cap(ts, 48, 14), arc);
  }
}
export class LatheGeometry extends T.LatheGeometry {
  constructor(p?: T.Vector2[], s?: number, ps?: number, pl?: number) {
    super(p, cap(s, 12, 12), ps, pl);
  }
}
export class CircleGeometry extends T.CircleGeometry {
  constructor(r?: number, s?: number, ts?: number, tl?: number) {
    super(r, cap(s, 32, 16), ts, tl);
  }
}
export class IcosahedronGeometry extends T.IcosahedronGeometry {
  constructor(r?: number, d?: number) {
    super(r, Math.min(1, d ?? 0));
  }
}
export class PlaneGeometry extends T.PlaneGeometry {
  constructor(w?: number, h?: number, ws?: number, hs?: number) {
    super(w, h, cap(ws, 1, 6), cap(hs, 1, 6));
  }
}
/** three/examples RoundedBoxGeometry stand-in: one bevel ring, plain box when the bevel is invisible. */
export class RoundedBoxGeometry extends BoxGeometry {
  constructor(w = 1, h = 1, d = 1, _segments = 2, radius = 0.1) {
    const r = Math.min(radius, w / 2, h / 2, d / 2);
    const plain = r < 0.015;
    super(w, h, d, plain ? 1 : 3, plain ? 1 : 3, plain ? 1 : 3);
    if (plain) return;
    const p = this.attributes.position as T.BufferAttribute;
    const n = this.attributes.normal as T.BufferAttribute;
    const snap = (v: number, half: number) => (Math.abs(v) > half * 0.5 ? v : Math.sign(v) * (half - r));
    for (let i = 0; i < p.count; i++) {
      const x = snap(p.getX(i), w / 2);
      const y = snap(p.getY(i), h / 2);
      const z = snap(p.getZ(i), d / 2);
      const cx = Math.max(r - w / 2, Math.min(w / 2 - r, x));
      const cy = Math.max(r - h / 2, Math.min(h / 2 - r, y));
      const cz = Math.max(r - d / 2, Math.min(d / 2 - r, z));
      let nx = x - cx;
      let ny = y - cy;
      let nz = z - cz;
      const l = Math.hypot(nx, ny, nz);
      if (l < 1e-6) continue;
      nx /= l; ny /= l; nz /= l;
      p.setXYZ(i, cx + nx * r, cy + ny * r, cz + nz * r);
      n.setXYZ(i, nx, ny, nz);
    }
  }
}
