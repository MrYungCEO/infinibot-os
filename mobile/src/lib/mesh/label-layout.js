// label-layout.js — the Agent Mesh's counter-scaled HUD text (pure).
//   labelModel()   what to draw, anchored in the world (no camera). IsoLabels
//                  mounts it once and the *Scale / *Spot worklets below place it
//                  every frame on the UI thread, so labels move with the map
//                  instead of being laid out again when it stops.
//   layoutLabels() the same labels in screen px for one camera: tap targets.
// Web rules: hud.ts ZoneLabel scale
// clamp(1/k, 0.7, 2.2)·k; nameplates clamp(1/k, 0.32, 1.8)·k (active at
// k ≥ 0.5, resting at k ≥ 0.72); world-map-coder-builds.ts tags (5 full,
// then pills, max 12); review-mesh-layer.ts Auditor tag, "Screenshots · N"
// and the phone screenshot orbit (6 thumbs, k ≥ 0.32).
import { BACKEND_NAME, BUILD_COLOR, STATUS_COLOR } from '../../components/mesh/mesh-style';

export function clamp(v, a, b) {
  'worklet';
  return Math.max(a, Math.min(b, v));
}
export const textW = (s, size, spacing = 0, k = 0.6) => s.length * (size * k + spacing);
export const ellip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const seedOdd = (key) => {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return (h & 1) === 1;
};

// ── Sizes for a zoom (screen scale) ─────────────────────────────────────────
export function zoneScale(k) {
  'worklet';
  return clamp(1 / k, 0.7, 2.2) * k;
}
export function plateScale(k, resting) {
  'worklet';
  return clamp(1 / k, 0.32, 1.8) * k * (resting ? 0.8 : 1);
}
export function plateShown(k, resting) {
  'worklet';
  return resting ? k >= 0.72 : k >= 0.5;
}
export function tagScale(k) {
  'worklet';
  return clamp(0.62 + k * 0.35, 0.62, 0.92);
}
export function thumbScale(k) {
  'worklet';
  return clamp(k * 1.25, 0.55, 1.15);
}
export function auditorScale(k) {
  'worklet';
  return clamp(k * 1.3, 0.8, 1.1);
}
export const THUMB_MIN_K = 0.32;
export const TAG = { w: 212, h: 54, gap: 44 };
export const PILL = { w: 120, h: 22, gap: 14 };

// ── Places for a camera (screen px) ─────────────────────────────────────────
export function onView(sx, sy, w, h, m) {
  'worklet';
  return sx > -m && sy > -m && sx < w + m && sy < h + m;
}

/** Build tag / pill above an agent's head, kept inside the screen's sides. */
export function buildSpot(cam, p, box, w, h) {
  'worklet';
  const s = tagScale(cam.k);
  const sx = p.x * cam.k + cam.x;
  const sy = p.y * cam.k + cam.y;
  const headY = sy - (64 - 16) * cam.k;
  const bw = box.w * s;
  return { x: clamp(sx - bw / 2, 8, w - bw - 8), y: headY - (box.gap + box.h) * s, scale: s, sx, headY, on: onView(sx, sy, w, h, 120) };
}

/** Auditor tag (over the shield) and "Screenshots · N" button (under the feet). */
export function auditorSpot(cam, p, tagW, btnW, w, h) {
  'worklet';
  const s = auditorScale(cam.k);
  const sx = p.x * cam.k + cam.x;
  const sy = p.y * cam.k + cam.y;
  return {
    scale: s,
    tagX: clamp(sx - (tagW * s) / 2, 6, w - tagW * s - 6), tagY: sy - 84 * cam.k - 22 * s,
    btnX: clamp(sx - (btnW * s) / 2, 6, w - btnW * s - 6), btnY: sy + 26 * s * 0.5,
    on: onView(sx, sy, w, h, 200),
  };
}

export const auditorTagW = () => textW('Auditor · Reviewer', 11, 0.4) + 34;
export const shotsLabel = (n) => `Screenshots · ${n}`;
export const shotsBtnW = (n) => textW(shotsLabel(n), 10.5, 0.2) + 30;

const RESTING = new Set(['completed', 'failed', 'idle', undefined, null]);

/** Everything the label layer draws, anchored in world px. */
export function labelModel({ station, district, islands, agents, positions }) {
  const zones = [];
  const zone = (id, title, subtitle, p, alpha, accent, titleSize = 12) => zones.push({ id, title, subtitle, wx: p.x, wy: p.y, alpha, accent, titleSize });
  zone('hq', station.hq.title, station.hq.subtitle, station.hq, 0.9, null, 17);
  zone('exec', station.exec.label.title, station.exec.label.subtitle, station.exec.label, 0.6, null);
  const occupied = new Set([...positions.values()].map((v) => v.sectorId));
  for (const z of station.zones) zone(z.id, z.name, z.system, { x: z.top.x, y: z.top.y - 2 }, occupied.has(z.id) ? 0.55 : 0.25, z.accent);
  for (const r of district.rooms) zone(r.id, r.spec.title, r.spec.subtitle, { x: r.top.x, y: r.top.y - 2 }, occupied.has(r.id) ? 0.9 : 0.6, r.accent);
  for (const isl of islands) zone(`node:${isl.node.id}`, (isl.node.name || isl.node.id).toUpperCase(), `${isl.node.agentCount || 0} AGENTS · ${isl.node.status}`, isl.label, 0.85, null);

  const plates = [];
  const builds = [];
  for (const a of agents) {
    const p = positions.get(a.sessionKey);
    if (!p) continue;
    const resting = !!a.resting || RESTING.has(a.status);
    if (a.coderBackend && !resting) {
      const color = BUILD_COLOR[a.coderBackend] || BUILD_COLOR['claude-code'];
      const pct = Number(a.progress) > 0 ? `${Math.round(Math.min(100, Number(a.progress)))}%` : '';
      builds.push({
        key: a.sessionKey, wx: p.x, wy: p.y, color, pct, at: a.lastActivityAt || a.lastUpdateAt || 0,
        title: a.label || a.currentTask || a.agentId, pillTitle: a.label || a.agentId,
        sub: `${BACKEND_NAME[a.coderBackend] || 'Coder'} · ${a.activityLabel || a.lastActivity?.label || 'Building'}`,
        progress: Number(a.progress) || 0,
      });
      continue;
    }
    plates.push({
      key: a.sessionKey, resting, wx: p.x, wy: p.y + (resting ? -62 : 30 + (seedOdd(a.sessionKey) ? 19 : 0)),
      ax: p.x, ay: p.y,
      text: ellip(String(a.label || a.agentId || a.sessionKey).toUpperCase(), resting ? 12 : 14),
      color: STATUS_COLOR[a.status] || STATUS_COLOR.idle,
      progress: resting ? null : Math.max(0, Math.min(100, Number(a.progress) || 0)),
    });
  }
  // Newest activity first: 5 full tags, then compact pills (max 12).
  builds.sort((x, y) => y.at - x.at);
  return { zones, plates, builds };
}

/** Which builds get a tag and which a pill, among those near the screen. */
export function pickBuilds(builds, cam, size) {
  const near = builds.filter((b) => onView(b.wx * cam.k + cam.x, b.wy * cam.k + cam.y, size.w, size.h, 120));
  return { tags: near.slice(0, 5), pills: near.slice(5, 12), extra: Math.max(0, near.length - 12) };
}

/** World point the screenshot row hangs from, and its unscaled geometry. */
export function thumbRow(station, n) {
  return { x: station.exec.center.x, y: station.exec.center.y + station.exec.platform.height / 2 + 52, w: 92, h: 54, step: 100, total: n * 92 + (n - 1) * 8 };
}

/** The labels of one camera in screen px + their tap targets. */
export function layoutLabels({ cam, station, district, islands, agents, positions, auditor, screenshotCount, screenshots = [], size, model }) {
  const { k } = cam;
  const m = model || labelModel({ station, district, islands, agents, positions });
  const S = (x, y) => ({ x: x * k + cam.x, y: y * k + cam.y });
  const out = { zones: [], plates: [], tags: [], pills: [], extra: 0, hits: [], thumbs: [] };
  const zs = zoneScale(k);
  for (const z of m.zones) {
    const s = S(z.wx, z.wy);
    if (onView(s.x, s.y, size.w, size.h, 200)) out.zones.push({ ...z, x: s.x, y: s.y, scale: zs });
  }
  for (const p of m.plates) {
    const a = S(p.ax, p.ay);
    if (!plateShown(k, p.resting) || !onView(a.x, a.y, size.w, size.h, 120)) continue;
    out.plates.push({ ...p, ...S(p.wx, p.wy), scale: plateScale(k, p.resting) });
  }
  const { tags, pills, extra } = pickBuilds(m.builds, cam, size);
  out.extra = extra;
  const place = (list, box, into) => {
    for (const b of list) {
      const at = buildSpot(cam, { x: b.wx, y: b.wy }, box, size.w, size.h);
      const r = { x: at.x, y: at.y, w: box.w * at.scale, h: box.h * at.scale };
      into.push({ ...b, ...r, scale: at.scale });
      out.hits.push({ kind: 'agent', key: b.key, ...r });
    }
  };
  place(tags, TAG, out.tags);
  place(pills, PILL, out.pills);

  // Screenshot orbit (review-mesh-layer.ts, phone form): the latest 6 UI
  // screenshots in one row under the Executive Suite, hidden below zoom 0.32.
  if (k >= THUMB_MIN_K && screenshots.length) {
    const list = screenshots.slice(0, 6);
    const row = thumbRow(station, list.length);
    const sc = thumbScale(k);
    const base = S(row.x, row.y);
    list.forEach((shot, i) => {
      const r = { x: base.x + (i * row.step - row.total / 2) * sc, y: base.y, w: row.w * sc, h: row.h * sc };
      if (r.x > size.w || r.x + r.w < 0 || r.y > size.h || r.y + r.h < 0) return;
      out.thumbs.push({ key: shot.id || shot.path, ...r, scale: sc, shot });
      out.hits.push({ kind: 'thumb', shot, x: r.x, y: r.y, w: r.w, h: r.h + 16 * sc });
    });
  }

  if (auditor) {
    const tw = auditorTagW();
    const bw = shotsBtnW(screenshotCount);
    const a = auditorSpot(cam, auditor, tw, bw, size.w, size.h);
    if (a.on) {
      const tag = { x: a.tagX, y: a.tagY, w: tw * a.scale, h: 22 * a.scale, scale: a.scale };
      const btn = { x: a.btnX, y: a.btnY, w: bw * a.scale, h: 22 * a.scale, scale: a.scale, label: shotsLabel(screenshotCount) };
      out.auditor = { tag, btn };
      out.hits.push({ kind: 'auditor', ...tag }, { kind: 'screenshots', ...btn });
    }
  }
  return out;
}
