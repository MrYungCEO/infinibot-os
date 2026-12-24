/**
 * constellation-layout — where every agent sits on the Constellation view.
 * Pure geometry: each team (cluster) is a small system of rings; the team with
 * the default agent is in the middle and the others are packed around it,
 * stretched to the shape of the view.
 */
export const NODE = 30; // node radius in world units
export const RING_GAP = 84;
const NODE_GAP = 88; // arc length per node: room for its name underneath
const TEAM_PAD = 34;

/** Ring by ring: how many of `n` agents go on each (the first is the centre). */
export function rings(n) {
  if (n <= 0) return [];
  const out = [1];
  let left = n - 1;
  for (let r = 1; left > 0; r++) {
    const fit = Math.max(5, Math.floor((2 * Math.PI * r * RING_GAP) / NODE_GAP));
    const take = Math.min(left, fit);
    out.push(take);
    left -= take;
  }
  return out;
}

const teamRadius = (ringCounts) => (ringCounts.length - 1) * RING_GAP + NODE + TEAM_PAD;

/**
 * @param views  AgentView[] (buildRoster), already sorted: busiest first
 * @param aspect width / height of the screen area
 * @returns { nodes: [{id,x,y,team}], teams: [{key,label,x,y,r,rings}], box: {w,h} }
 */
export function layoutConstellation(views, aspect = 1) {
  const groups = new Map();
  for (const v of views) {
    const g = groups.get(v.cluster.key) || { key: v.cluster.key, label: v.cluster.label, views: [] };
    g.views.push(v);
    groups.set(g.key, g);
  }
  const teams = [...groups.values()].map((g) => {
    const lead = g.views.findIndex((v) => v.isDefault);
    const ordered = lead > 0 ? [g.views[lead], ...g.views.filter((_, i) => i !== lead)] : g.views;
    const counts = rings(ordered.length);
    return { key: g.key, label: g.label, views: ordered, counts, r: teamRadius(counts), home: lead >= 0 };
  }).sort((a, b) => Number(b.home) - Number(a.home) || b.views.length - a.views.length || a.label.localeCompare(b.label));

  // Pack: walk outwards on an ellipse shaped like the screen, take the first free spot.
  const stretch = Math.max(0.45, Math.min(2.2, aspect));
  const ex = Math.sqrt(stretch);
  const ey = 1 / ex;
  const placed = [];
  // Team names sit on top of their circle at up to 30 units; keep them apart too.
  const nameW = (t) => Math.min(320, String(t.label).length * 21);
  const free = (x, y, r, t) => placed.every((p) => Math.hypot(p.x - x, p.y - y) >= p.r + r + 8
    && (Math.abs(p.x - x) >= (nameW(p) + nameW(t)) / 2 + 12 || Math.abs(p.y - p.r - (y - r)) >= 40));
  for (const t of teams) {
    let spot = placed.length ? null : { x: 0, y: 0 };
    for (let d = 20; !spot; d += 20) {
      const steps = Math.max(12, Math.round(d / 16));
      for (let i = 0; i < steps && !spot; i++) {
        const a = (i / steps) * 2 * Math.PI - Math.PI / 2;
        const x = Math.cos(a) * d * ex;
        const y = Math.sin(a) * d * ey;
        if (free(x, y, t.r, t)) spot = { x, y };
      }
    }
    placed.push({ ...t, ...spot });
  }

  const nodes = [];
  placed.forEach((t, ti) => {
    let i = 0;
    t.counts.forEach((count, ring) => {
      for (let k = 0; k < count; k++, i++) {
        const a = (k / count) * 2 * Math.PI - Math.PI / 2 + ring * 0.4 + ti * 0.3;
        nodes.push({ id: t.views[i].id, team: t.key, x: t.x + Math.cos(a) * ring * RING_GAP, y: t.y + Math.sin(a) * ring * RING_GAP });
      }
    });
  });
  const x0 = Math.min(0, ...placed.map((t) => t.x - t.r));
  const y0 = Math.min(0, ...placed.map((t) => t.y - t.r));
  const x1 = Math.max(0, ...placed.map((t) => t.x + t.r));
  const y1 = Math.max(0, ...placed.map((t) => t.y + t.r));
  // Everything starts at (0, 0): the map is one plain box a view can be sized to.
  return {
    nodes: nodes.map((n) => ({ ...n, x: n.x - x0, y: n.y - y0 })),
    teams: placed.map((t) => ({ key: t.key, label: t.label, x: t.x - x0, y: t.y - y0, r: t.r, rings: t.counts.length - 1, count: t.views.length })),
    box: { w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) },
  };
}

export const MIN_SCALE = 0.22;
export const MAX_SCALE = 2.4;

/** Camera that shows the whole map: screen = world * k + (x, y). */
export function fitCamera(box, width, height, pad = 12) {
  const k = Math.max(MIN_SCALE, Math.min(1.25, (width - pad * 2) / box.w, (height - pad * 2) / box.h));
  return { k, x: width / 2 - (box.w / 2) * k, y: height / 2 - (box.h / 2) * k };
}

/** The same point stays under (cx, cy) while the scale changes. */
export function zoomAt(cam, k, cx, cy) {
  const nk = Math.max(MIN_SCALE, Math.min(MAX_SCALE, k));
  return { k: nk, x: cx - ((cx - cam.x) / cam.k) * nk, y: cy - ((cy - cam.y) / cam.k) * nk };
}
