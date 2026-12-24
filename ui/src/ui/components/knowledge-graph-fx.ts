/**
 * Knowledge-graph FX overlay — renderer-agnostic animation layer drawn on a
 * transparent canvas over the 2D map or the 3D galaxy, from screen-space node
 * positions the host supplies (`screenOf`). Draws:
 *
 *   • the highlighted path between two nodes: a glowing gold→cyan ribbon that
 *     draws itself hop by hop, then particles flowing from start to end;
 *   • a spotlight (node + N-hop neighbourhood): breathing rings on the core
 *     and particles flowing out along its edges;
 *   • one-shot pulses (search hit, agent "focus") — expanding rings;
 *   • flow on the selected node's edges (particles both ways).
 *
 * Plus the minimap (all nodes in layout space, the spotlight bright, the
 * current view as a frame) and its hit-test. Pure canvas math — the only
 * per-frame cost is O(path + spotlight edges), independent of graph size.
 */

export interface FxPoint {
  x: number;
  y: number;
  r: number;
}

export interface FxState {
  path: string[] | null;
  pathStart: number;
  spot: { core: string[]; edges: Array<[string, string]>; start: number; labels?: string[] } | null;
  pulses: Array<{ id: string; start: number; color?: string }>;
  flow: Array<[string, string]>;
  /** Names drawn beside each path hop (so short hops stay readable). */
  pathLabels?: string[];
  /** Name tags for a small (filtered) graph: every node labelled, de-overlapped with leader lines. */
  tags?: { ids: string[]; labels: string[] } | null;
}

export const PATH_DRAW_MS = 1100;
export const PULSE_MS = 2400;

export function emptyFx(): FxState {
  return { path: null, pathStart: 0, spot: null, pulses: [], flow: [] };
}

/** Is anything on the overlay animating (the host keeps a rAF loop only while true)? */
export function fxActive(s: FxState): boolean {
  return !!(s.path?.length || s.spot || s.pulses.length || s.flow.length || s.tags?.ids.length);
}

const easeOut = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);

/** Point at fraction t (0..1) of a polyline's length. */
export function pointAlong(pts: ReadonlyArray<{ x: number; y: number }>, t: number): { x: number; y: number } {
  if (!pts.length) return { x: 0, y: 0 };
  if (pts.length === 1) return { x: pts[0].x, y: pts[0].y };
  const lens: number[] = [];
  let total = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    lens.push(l);
    total += l;
  }
  if (total <= 0) return { x: pts[0].x, y: pts[0].y };
  let d = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < lens.length; i++) {
    if (d <= lens[i] || i === lens.length - 1) {
      const f = lens[i] > 0 ? Math.min(1, d / lens[i]) : 0;
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * f, y: pts[i].y + (pts[i + 1].y - pts[i].y) * f };
    }
    d -= lens[i];
  }
  return { x: pts[pts.length - 1].x, y: pts[pts.length - 1].y };
}

/** The polyline prefix covering fraction t of its length (for the draw-on reveal). */
export function polylinePrefix(pts: ReadonlyArray<{ x: number; y: number }>, t: number): Array<{ x: number; y: number }> {
  if (pts.length < 2 || t >= 1) return pts.map((p) => ({ x: p.x, y: p.y }));
  const lens: number[] = [];
  let total = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    lens.push(l);
    total += l;
  }
  let d = Math.max(0, t) * total;
  const out = [{ x: pts[0].x, y: pts[0].y }];
  for (let i = 0; i < lens.length; i++) {
    if (d >= lens[i]) {
      out.push({ x: pts[i + 1].x, y: pts[i + 1].y });
      d -= lens[i];
      continue;
    }
    const f = lens[i] > 0 ? d / lens[i] : 0;
    out.push({ x: pts[i].x + (pts[i + 1].x - pts[i].x) * f, y: pts[i].y + (pts[i + 1].y - pts[i].y) * f });
    break;
  }
  return out;
}

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
};

const GOLD = "245,197,66";
const CYAN = "94,231,255";

function glowDot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rgb: string, a: number): void {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r * 3);
  g.addColorStop(0, `rgba(255,255,255,${a})`);
  g.addColorStop(0.25, `rgba(${rgb},${a * 0.9})`);
  g.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r * 3, 0, Math.PI * 2);
  ctx.fill();
}

function ring(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rgb: string, a: number, w = 2): void {
  ctx.strokeStyle = `rgba(${rgb},${a})`;
  ctx.lineWidth = w;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
}

/**
 * Draw one overlay frame. Returns true while something still moves (the host
 * schedules another frame), false once it is static.
 */
export function drawFx(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  now: number,
  s: FxState,
  screenOf: (id: string) => FxPoint | null,
  reduced: boolean,
): boolean {
  ctx.clearRect(0, 0, w, h);
  let moving = false;
  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  // ── Flow along the selected node's edges ──
  if (s.flow.length && !reduced) {
    moving = true;
    for (const [a, b] of s.flow.slice(0, 60)) {
      const pa = screenOf(a);
      const pb = screenOf(b);
      if (!pa || !pb) continue;
      const t = (now / 1800 + hash(a + b)) % 1;
      const p = pointAlong([pa, pb], t);
      glowDot(ctx, p.x, p.y, 1.6, CYAN, 0.75);
    }
  }

  // ── Spotlight ──
  if (s.spot) {
    const age = now - s.spot.start;
    for (const [a, b] of s.spot.edges.slice(0, 80)) {
      const pa = screenOf(a);
      const pb = screenOf(b);
      if (!pa || !pb) continue;
      ctx.strokeStyle = `rgba(${GOLD},${0.32 * easeOut(age / 500)})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
      if (!reduced) {
        const t = (now / 1300 + hash(b)) % 1;
        const p = pointAlong([pa, pb], t);
        glowDot(ctx, p.x, p.y, 2.8, GOLD, 0.95);
      }
    }
    for (const id of s.spot.core) {
      const p = screenOf(id);
      if (!p) continue;
      if (reduced) {
        ring(ctx, p.x, p.y, p.r + 9, GOLD, 0.8, 2.5);
        continue;
      }
      for (let k = 0; k < 2; k++) {
        const ph = ((now + k * 800) % 1600) / 1600;
        ring(ctx, p.x, p.y, p.r + 6 + ph * 26, GOLD, 0.75 * (1 - ph), 2.2);
      }
      ring(ctx, p.x, p.y, p.r + 5, GOLD, 0.9, 2);
    }
    if (!reduced) moving = true;
  }

  // ── Path ──
  if (s.path && s.path.length) {
    const pts = s.path.map((id) => screenOf(id)).filter((p): p is FxPoint => !!p);
    if (pts.length) {
      const prog = reduced ? 1 : easeOut((now - s.pathStart) / PATH_DRAW_MS);
      const shown = polylinePrefix(pts, prog);
      const a = pts[0];
      const z = pts[pts.length - 1];
      const grad = ctx.createLinearGradient(a.x, a.y, z.x, z.y);
      grad.addColorStop(0, `rgba(${GOLD},1)`);
      grad.addColorStop(1, `rgba(${CYAN},1)`);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const [lw, al] of [
        [14, 0.12],
        [7, 0.28],
        [2.6, 1],
      ] as const) {
        ctx.globalAlpha = al;
        ctx.strokeStyle = grad;
        ctx.lineWidth = lw;
        ctx.beginPath();
        shown.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      // Node halos light up as the ribbon reaches them.
      const reached = Math.max(1, Math.round(prog * (pts.length - 1)) + 1);
      pts.forEach((p, i) => {
        if (i >= reached) return;
        const rgb = i === 0 ? GOLD : i === pts.length - 1 ? CYAN : "255,236,179";
        ring(ctx, p.x, p.y, p.r + 6, rgb, 0.95, i === 0 || i === pts.length - 1 ? 3 : 2);
      });
      if (!reduced) {
        if (prog < 1) {
          const head = shown[shown.length - 1];
          glowDot(ctx, head.x, head.y, 4, "255,255,255", 1);
          moving = true;
        } else {
          const n = Math.min(10, 3 + pts.length * 2);
          for (let k = 0; k < n; k++) {
            const t = (now / 2600 + k / n) % 1;
            const p = pointAlong(pts, t);
            glowDot(ctx, p.x, p.y, 3.2, t < 0.5 ? GOLD : CYAN, 1);
          }
          // Endpoints breathe.
          const ph = (now % 1800) / 1800;
          ring(ctx, a.x, a.y, a.r + 8 + ph * 22, GOLD, 0.6 * (1 - ph), 2);
          ring(ctx, z.x, z.y, z.r + 8 + ((ph + 0.5) % 1) * 22, CYAN, 0.6 * (1 - ((ph + 0.5) % 1)), 2);
          moving = true;
        }
      }
    }
  }

  // ── Name tags for a small graph (all nodes, collision-free) ──
  if (s.tags?.ids.length && !s.path) {
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    const pts = s.tags.ids.map((id) => screenOf(id));
    const placed = placeTags(
      pts.map((p, i) => (p ? { x: p.x, y: p.y, r: p.r, w: ctx.measureText((s.tags!.labels[i] ?? "").slice(0, 26)).width + 14 } : null)),
      22,
    );
    placed.forEach((b, i) => {
      const p = pts[i];
      if (!b || !p) return;
      ctx.strokeStyle = "rgba(255,236,179,0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(b.x < p.x ? b.x + b.w : b.x, b.y + b.h / 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(8,9,12,0.88)";
      ctx.strokeStyle = "rgba(245,197,66,0.45)";
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(b.x, b.y, b.w, b.h, 7);
      else ctx.rect(b.x, b.y, b.w, b.h);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#f4efe2";
      ctx.fillText((s.tags!.labels[i] ?? "").slice(0, 26), b.x + 7, b.y + b.h / 2 + 0.5);
    });
    ctx.restore();
  }

  // ── Path hop labels (drawn last, normal blending, collision-free) ──
  if (s.path && s.pathLabels?.length) {
    const prog = reduced ? 1 : easeOut((now - s.pathStart) / PATH_DRAW_MS);
    const pts = s.path.map((id) => screenOf(id));
    const reached = Math.max(1, Math.round(prog * (s.path.length - 1)) + 1);
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    const texts = s.path.map((_, i) => `${i + 1}  ${(s.pathLabels![i] ?? "").slice(0, 28)}`);
    const boxes = placeTags(
      pts.map((p, i) => (p && i < reached ? { x: p.x, y: p.y, r: p.r + 6, w: ctx.measureText(texts[i]).width + 14 } : null)),
      20,
    );
    boxes.forEach((bx, i) => {
      const p = pts[i];
      if (!bx || !p) return;
      const edge = i === 0 ? GOLD : i === pts.length - 1 ? CYAN : "255,236,179";
      ctx.strokeStyle = `rgba(${edge},0.45)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(bx.x < p.x ? bx.x + bx.w : bx.x, bx.y + bx.h / 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(8,9,12,0.9)";
      ctx.strokeStyle = `rgba(${edge},0.6)`;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(bx.x, bx.y, bx.w, bx.h, 7);
      else ctx.rect(bx.x, bx.y, bx.w, bx.h);
      ctx.fill();
      ctx.stroke();
      const num = `${i + 1}`;
      ctx.fillStyle = `rgba(${edge},1)`;
      ctx.fillText(num, bx.x + 7, bx.y + bx.h / 2 + 0.5);
      ctx.fillStyle = "#f4efe2";
      ctx.fillText(texts[i].slice(num.length), bx.x + 7 + ctx.measureText(num).width, bx.y + bx.h / 2 + 0.5);
    });
    ctx.restore();
  }

  // ── Spotlight core name (always readable, wins over neighbour labels) ──
  if (s.spot?.labels?.length) {
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.font = "700 12px ui-sans-serif, system-ui, sans-serif";
    ctx.textBaseline = "middle";
    s.spot.core.forEach((id, i) => {
      const p = screenOf(id);
      const text = (s.spot!.labels![i] ?? "").slice(0, 32);
      if (!p || !text) return;
      const w = ctx.measureText(text).width + 16;
      const h = 22;
      const x = p.x - w / 2;
      const y = p.y - p.r - 14 - h;
      ctx.fillStyle = "rgba(8,9,12,0.92)";
      ctx.strokeStyle = `rgba(${GOLD},0.85)`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, 8);
      else ctx.rect(x, y, w, h);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#fff4d6";
      ctx.fillText(text, x + 8, y + h / 2 + 0.5);
    });
    ctx.restore();
  }

  // ── One-shot pulses ──
  const live: FxState["pulses"] = [];
  for (const pu of s.pulses) {
    const age = now - pu.start;
    if (age > PULSE_MS) continue;
    live.push(pu);
    const p = screenOf(pu.id);
    if (!p) continue;
    const rgb = pu.color ?? CYAN;
    if (reduced) {
      ring(ctx, p.x, p.y, p.r + 10, rgb, 0.9, 3);
      continue;
    }
    for (let k = 0; k < 3; k++) {
      const ph = (age / PULSE_MS) * 1.6 - k * 0.22;
      if (ph < 0 || ph > 1) continue;
      ring(ctx, p.x, p.y, p.r + 4 + ph * 46, rgb, 0.9 * (1 - ph), 3 - ph * 2);
    }
    glowDot(ctx, p.x, p.y, p.r * 0.5 + 2, rgb, 0.6 * (1 - age / PULSE_MS));
    moving = true;
  }
  s.pulses = live;
  ctx.restore();
  return moving;
}

// ── Minimap ─────────────────────────────────────────────────────────

export interface MiniNode {
  id: string;
  x?: number;
  y?: number;
  color: string;
}

export interface MiniTransform {
  sx: number;
  ox: number;
  oy: number;
}

/** Fit layout bounds into a w×h box (with padding). */
export function miniTransform(nodes: readonly MiniNode[], w: number, h: number, pad = 8): MiniTransform | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const n of nodes) {
    if (n.x == null || n.y == null || !Number.isFinite(n.x) || !Number.isFinite(n.y)) continue;
    if (n.x < x0) x0 = n.x;
    if (n.y < y0) y0 = n.y;
    if (n.x > x1) x1 = n.x;
    if (n.y > y1) y1 = n.y;
  }
  if (!Number.isFinite(x0)) return null;
  const bw = Math.max(1, x1 - x0);
  const bh = Math.max(1, y1 - y0);
  const sx = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh);
  return { sx, ox: pad + (w - pad * 2 - bw * sx) / 2 - x0 * sx, oy: pad + (h - pad * 2 - bh * sx) / 2 - y0 * sx };
}

export function drawMinimap(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  nodes: readonly MiniNode[],
  t: MiniTransform | null,
  hi: ReadonlySet<string> | null,
  view: { x0: number; y0: number; x1: number; y1: number } | null,
  focus: string | null,
): void {
  ctx.clearRect(0, 0, w, h);
  if (!t) return;
  const big: MiniNode[] = [];
  ctx.globalAlpha = hi ? 0.28 : 0.7;
  for (const n of nodes) {
    if (n.x == null || n.y == null) continue;
    if (hi?.has(n.id) || n.id === focus) {
      big.push(n);
      continue;
    }
    ctx.fillStyle = n.color;
    ctx.fillRect(n.x * t.sx + t.ox - 0.8, n.y * t.sx + t.oy - 0.8, 1.6, 1.6);
  }
  ctx.globalAlpha = 1;
  for (const n of big) {
    const x = n.x! * t.sx + t.ox;
    const y = n.y! * t.sx + t.oy;
    ctx.fillStyle = n.id === focus ? "#fff" : n.color;
    ctx.beginPath();
    ctx.arc(x, y, n.id === focus ? 3 : 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  if (view) {
    const x = view.x0 * t.sx + t.ox;
    const y = view.y0 * t.sx + t.oy;
    const vw = (view.x1 - view.x0) * t.sx;
    const vh = (view.y1 - view.y0) * t.sx;
    ctx.strokeStyle = "rgba(245,197,66,0.85)";
    ctx.lineWidth = 1.2;
    ctx.strokeRect(Math.max(1, x), Math.max(1, y), Math.min(w - 2, vw), Math.min(h - 2, vh));
  }
}

/** Nearest node to a minimap click (within `maxPx`), or null. */
export function minimapPick(nodes: readonly MiniNode[], t: MiniTransform | null, px: number, py: number, maxPx = 14): MiniNode | null {
  if (!t) return null;
  let best: MiniNode | null = null;
  let bd = maxPx * maxPx;
  for (const n of nodes) {
    if (n.x == null || n.y == null) continue;
    const dx = n.x * t.sx + t.ox - px;
    const dy = n.y * t.sx + t.oy - py;
    const d = dx * dx + dy * dy;
    if (d < bd) {
      bd = d;
      best = n;
    }
  }
  return best;
}

/** Layout-space point under a minimap click (for panning the 2D view). */
export function minimapToWorld(t: MiniTransform, px: number, py: number): { x: number; y: number } {
  return { x: (px - t.ox) / t.sx, y: (py - t.oy) / t.sx };
}

/**
 * Place one label box per node so no two boxes overlap each other or any
 * node disc: try 8 directions at growing distances, first free spot wins.
 */
export function placeTags(
  items: Array<{ x: number; y: number; r: number; w: number } | null>,
  h = 22,
): Array<{ x: number; y: number; w: number; h: number } | null> {
  const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];
  const discs = items.filter((it): it is { x: number; y: number; r: number; w: number } => !!it);
  const hitsDisc = (b: { x: number; y: number; w: number; h: number }) =>
    discs.some((d) => {
      const cx = Math.max(b.x, Math.min(d.x, b.x + b.w));
      const cy = Math.max(b.y, Math.min(d.y, b.y + b.h));
      return Math.hypot(cx - d.x, cy - d.y) < d.r + 2;
    });
  const hitsBox = (b: { x: number; y: number; w: number; h: number }) =>
    boxes.some((o) => b.x < o.x + o.w + 3 && b.x + b.w + 3 > o.x && b.y < o.y + o.h + 3 && b.y + b.h + 3 > o.y);
  const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]];
  return items.map((it) => {
    if (!it) return null;
    let best: { x: number; y: number; w: number; h: number } | null = null;
    for (let ring = 0; ring < 6 && !best; ring++) {
      for (const [dx, dy] of dirs) {
        const gap = it.r + 8 + ring * 20;
        const x = dx > 0 ? it.x + gap : dx < 0 ? it.x - gap - it.w : it.x - it.w / 2;
        const y = dy > 0 ? it.y + gap : dy < 0 ? it.y - gap - h : it.y - h / 2;
        const b = { x, y, w: it.w, h };
        if (!hitsBox(b) && !hitsDisc(b)) {
          best = b;
          break;
        }
      }
    }
    best ??= { x: it.x + it.r + 8, y: it.y - h / 2, w: it.w, h };
    boxes.push(best);
    return best;
  });
}
