/**
 * forge-overlay — pure geometry for Live: detector boxes on a screenshot and the
 * score chart. Port of the web controller (ui/src/ui/controllers/workspace-forge.ts
 * overlayItems / overlayGaps / changedLabels) so both show the same boxes.
 */

export const AREA_COLORS = {
  premium: '#f2c94c', depth: '#7aa2ff', motion: '#ff7eb6', spacing: '#5ee0c1', typography: '#b98cff',
  consistency: '#ffa94d', mobile: '#4fd1ff', media: '#9be15d', reference: '#ff8a80',
};

const TYPE_COLORS = {
  kit: '#ffb547', card: '#7aa2ff', heading: '#ff7eb6', button: '#f2c94c', link: '#4fd1ff', stat: '#9be15d', avatar: '#c9a0ff',
  image: '#5ee0c1', chart: '#ff8a80', icon: '#a5adb8', badge: '#ffd08a', input: '#7fe0ff', text: '#d7d2c6', item: '#b4c2ff',
};
const MAX_NESTED_LABELS = 10; // a phone-sized picture holds fewer tags than the web's 16

const rel = (e, slot) => (slot ? [e.b[0] - slot[0], e.b[1] - slot[1]] : [e.b[0], e.b[1]]);

/** before → after for components/elements that differ from the previous round's matching box. */
export function changedLabels(cur, prev) {
  const out = new Map();
  if (!prev?.elements || !cur?.elements) return out;
  for (const [stem, els] of Object.entries(cur.elements)) {
    const old = prev.elements[stem];
    if (!old?.length || !els?.length) continue;
    const used = new Set();
    for (const e of els) {
      const [rx, ry] = rel(e, cur.slots?.[stem]);
      let best = -1;
      let dist = Infinity;
      old.forEach((o, j) => {
        if (used.has(j) || o.t !== e.t || o.l !== e.l) return;
        const [ox, oy] = rel(o, prev.slots?.[stem]);
        const d = Math.abs(ox - rx) + Math.abs(oy - ry);
        if (d < dist) { dist = d; best = j; }
      });
      if (best < 0 || dist > 400) continue;
      used.add(best);
      const o = old[best];
      if (o.n !== e.n) out.set(e, `${o.n} → ${e.n}`);
      else if (Math.abs(o.b[2] - e.b[2]) > 4 || Math.abs(o.b[3] - e.b[3]) > 4) out.set(e, `${e.n.split(' ')[0]} ${o.b[2]}×${o.b[3]} → ${e.b[2]}×${e.b[3]}`);
    }
  }
  return out;
}

/** Boxes measured for this round, else the closest earlier one. */
export function boxesFor(snap, round, page, width) {
  const keys = Object.keys(snap?.boxes?.rounds || {}).map(Number).filter((n) => n <= round).sort((a, b) => b - a);
  for (const k of keys) {
    const b = snap.boxes.rounds[k]?.[page]?.[width];
    if (b?.slots && Object.keys(b.slots).length) return { round: k, ...b };
  }
  return null;
}

/** mode: sections | components | elements. Labels are placed greedily: sections, changes, components, big elements. */
export function overlayItems(set, mode, view, prev) {
  if (!set || mode === 'off') return [];
  const fs = Math.max(10, Math.round(view.w / (view.w > 600 ? 48 : 30)));
  const visible = (y, fixed) => view.full || fixed || y < view.h;
  const items = [];
  for (const [stem, [x, y, w, h, fixed]] of Object.entries(set.slots || {})) {
    if (visible(y, fixed)) items.push({ x, y, w, h, level: 0, color: fixed ? '#ff7eb6' : '#3dffc5', label: stem.replace(/^[a-z0-9_-]+?__/i, ''), fs });
  }
  if (mode !== 'sections') {
    const changes = changedLabels(set, prev);
    const els = Object.values(set.elements || {}).flat().filter((e) => e && Array.isArray(e.b)).sort((a, b) => a.b[1] - b.b[1]);
    for (const e of els) {
      if (e.l === 2 && mode !== 'elements') continue;
      const [x, y, w, h] = e.b;
      if (w < 2 || h < 2 || !visible(y)) continue;
      const change = changes.get(e);
      items.push({ x, y, w, h, level: e.l === 2 ? 2 : 1, t: e.t, color: TYPE_COLORS[e.t] || '#d7d2c6', label: change || e.n || e.k || e.t, changed: Boolean(change), fs: Math.round(fs * 0.84) });
    }
  }
  const rank = (it) => (it.level === 0 ? 0 : it.changed ? 1 : it.level === 1 ? 2 : 3);
  const order = [...items].sort((a, b) => rank(a) - rank(b) || (a.level === 0 ? a.y - b.y : b.w * b.h - a.w * a.h));
  const placed = [];
  let nested = 0;
  for (const it of order) {
    if (it.level > 0 && nested >= MAX_NESTED_LABELS) continue;
    const r = [it.x + 3, it.y + 2, it.label.length * it.fs * 0.6 + 8, it.fs + 6];
    const hit = placed.some((p) => r[0] < p[0] + p[2] && p[0] < r[0] + r[2] && r[1] < p[1] + p[3] && p[1] < r[1] + r[3]);
    if (hit || (it.level > 0 && !it.changed && r[2] > it.w + 40)) continue;
    placed.push(r);
    it.showLabel = true;
    if (it.level > 0) nested += 1;
  }
  return items;
}

/** px gaps between stacked elements that share a column (max 6). */
export function overlayGaps(items) {
  const els = items.filter((it) => it.level === 2 && ['heading', 'text', 'button', 'stat', 'badge', 'chart', 'image'].includes(it.t)).sort((a, b) => a.y - b.y);
  const out = [];
  for (let i = 0; i + 1 < els.length && out.length < 6; i += 1) {
    const a = els[i];
    const b = els[i + 1];
    const gap = Math.round(b.y - (a.y + a.h));
    const x0 = Math.max(a.x, b.x);
    const x1 = Math.min(a.x + a.w, b.x + b.w);
    if (gap >= 6 && gap <= 160 && x1 - x0 >= 20) out.push({ x: x0 + Math.min(28, (x1 - x0) / 2), y1: a.y + a.h, y2: b.y, px: gap });
  }
  return out;
}

/** Latest score, change since the round before, independent score, weakest area. Null before the first score. */
export function scoreFacts(snap) {
  const scored = (snap?.rounds || []).filter((r) => r.overall != null);
  const last = scored.at(-1);
  if (!last) return null;
  const before = scored.at(-2);
  const areas = Object.entries(last.areas || {}).filter(([, v]) => v != null).sort((a, b) => a[1] - b[1]);
  const ind = [...snap.rounds].reverse().find((r) => r.independent?.overall != null);
  return {
    latest: last.overall,
    round: last.round,
    delta: before ? Math.round((last.overall - before.overall) * 10) / 10 : 0,
    independent: ind ? ind.independent.overall : null,
    weakest: areas[0] ? { area: areas[0][0], score: areas[0][1] } : null,
  };
}

/** Everything the score chart draws, in pixels. Null when nothing has been scored. */
export function chartModel(snap, { width, height, hidden = new Set() }) {
  const rounds = (snap?.rounds || []).filter((r) => r.overall != null || r.independent?.overall != null);
  if (!rounds.length) return null;
  const pad = { l: 28, r: 12, t: 10, b: 20 };
  const areas = (snap.areas || []).filter((a) => rounds.some((r) => r.areas?.[a] != null));
  const shown = areas.filter((a) => !hidden.has(a));
  const vals = rounds.flatMap((r) => [r.overall, r.independent?.overall, ...shown.flatMap((a) => [r.areas?.[a], r.independent?.areas?.[a]])]).filter((v) => v != null);
  const lo = Math.max(0, Math.floor((Math.min(...vals) - 4) / 10) * 10);
  const hi = Math.min(100, Math.ceil((Math.max(...vals) + 3) / 10) * 10);
  const nums = snap.rounds.map((r) => r.round);
  const r0 = Math.min(...nums);
  const r1 = Math.max(...nums);
  const x = (r) => (r1 === r0 ? pad.l + (width - pad.l - pad.r) / 2 : pad.l + ((r - r0) / (r1 - r0)) * (width - pad.l - pad.r));
  const y = (v) => pad.t + (1 - (v - lo) / Math.max(1, hi - lo)) * (height - pad.t - pad.b);
  const path = (get) => {
    let d = '';
    let pen = false;
    for (const r of rounds) {
      const v = get(r);
      if (v == null) pen = false;
      else { d += `${pen ? 'L' : 'M'}${x(r.round).toFixed(1)},${y(v).toFixed(1)}`; pen = true; }
    }
    return d;
  };
  const step = hi - lo > 50 ? 20 : 10;
  const ticks = [];
  for (let v = lo; v <= hi; v += step) ticks.push({ v, y: y(v) });
  return {
    pad,
    areas,
    ticks,
    rounds: snap.rounds.map((r) => ({ round: r.round, x: x(r.round), best: r.round === snap.best?.round, rollback: r.decision === 'rollback' })),
    lines: shown.map((a) => ({ area: a, color: AREA_COLORS[a] || '#aaaaaa', d: path((r) => r.areas?.[a]), independent: path((r) => r.independent?.areas?.[a]) })),
    overall: path((r) => r.overall),
    independent: path((r) => r.independent?.overall),
    dots: rounds.flatMap((r) => [
      ...shown.filter((a) => r.areas?.[a] != null && rounds.length === 1).map((a) => ({ x: x(r.round), y: y(r.areas[a]), color: AREA_COLORS[a] || '#aaaaaa', r: 2.5 })),
      ...(r.independent?.overall != null ? [{ x: x(r.round), y: y(r.independent.overall), kind: 'independent', r: 3.5 }] : []),
      ...(r.overall != null ? [{ x: x(r.round), y: y(r.overall), kind: r.decision === 'rollback' ? 'rollback' : 'overall', r: r.round === snap.best?.round ? 5 : 3.5 }] : []),
    ]),
  };
}
