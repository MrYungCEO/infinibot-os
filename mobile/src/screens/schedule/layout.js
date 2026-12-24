/** Event geometry (pure): overlap columns, all-day lanes, month rows. */

/**
 * Timed items of one day → boxes. Items are { key, a, b, rank } with minutes
 * a < b on that day; a box is { item, a, b, col, cols } or, when more than
 * maxCols overlap, { cluster: [items], a, b, col, cols }. People's events
 * (rank 0) keep their own column; background jobs fold into the cluster first.
 */
export function layoutDay(items, { maxCols = 3, minMin = 25, fold = false } = {}) {
  const list = (fold ? foldJobs(items, minMin) : items)
    .map((i) => ({ item: i, a: Math.max(0, Math.min(i.a, 1440 - minMin)), b: 0 }))
    .map((x) => ({ ...x, b: Math.min(1440, Math.max(x.item.b, x.a + minMin)) }))
    .sort((x, y) => x.a - y.a || (x.item.rank || 0) - (y.item.rank || 0) || y.b - x.b || (x.item.key < y.item.key ? -1 : 1));
  const out = [];
  let group = [];
  let end = -1;
  const place = (arr) => {
    const ends = [];
    for (const x of arr) {
      let c = ends.findIndex((e) => e <= x.a);
      if (c < 0) c = ends.length;
      ends[c] = x.b;
      x.col = c;
    }
    return ends.length;
  };
  const flush = () => {
    if (!group.length) return;
    let cols = place(group);
    if (cols > maxCols) {
      // Keep the most personal, then the longest, in maxCols - 1 columns; fold the rest.
      const order = [...group].sort((x, y) => (x.item.rank || 0) - (y.item.rank || 0) || (y.b - y.a) - (x.b - x.a) || x.a - y.a);
      const kept = [];
      const rest = [];
      for (const x of order) {
        const peak = [x, ...kept].reduce((mx, p) => Math.max(mx, [x, ...kept].filter((q) => q.a <= p.a && q.b > p.a).length), 0);
        (peak <= maxCols - 1 ? kept : rest).push(x);
      }
      kept.sort((x, y) => x.a - y.a);
      const n = place(kept);
      cols = n + 1;
      for (const x of kept) out.push({ ...x, cols });
      rest.sort((x, y) => x.a - y.a);
      let cur = null;
      for (const x of rest) {
        if (cur && x.a < cur.b) {
          cur.cluster.push(x.item);
          cur.b = Math.max(cur.b, x.b);
        } else out.push((cur = { cluster: [x.item], a: x.a, b: x.b, col: n, cols }));
      }
    } else for (const x of group) out.push({ ...x, cols });
    group = [];
  };
  for (const x of list) {
    if (x.a >= end) flush();
    end = group.length ? Math.max(end, x.b) : x.b;
    group.push(x);
  }
  flush();
  return out.map((b) => {
    const c = (b.cluster || (b.item.cluster ? [b.item] : null))?.flatMap((i) => i.cluster || [i]);
    if (!c) return b;
    const box = { a: b.a, b: b.b, col: b.col, cols: b.cols };
    return c.length === 1 ? { item: c[0], ...box } : { cluster: c, ...box };
  });
}

/**
 * For columns too narrow to share: background items (rank 2+) that touch each
 * other become one { cluster } item, so they read as "3" and not as slivers.
 */
function foldJobs(items, minMin) {
  const out = items.filter((i) => (i.rank || 0) < 2);
  let cur = null;
  for (const i of items.filter((x) => (x.rank || 0) >= 2).sort((x, y) => x.a - y.a)) {
    const b = Math.max(i.b, i.a + minMin);
    if (cur && i.a < cur.b) { cur.cluster.push(i); cur.b = Math.max(cur.b, b); } else out.push((cur = { key: `f:${i.key}`, cluster: [i], a: i.a, b, rank: i.rank }));
  }
  return out.map((i) => (i.cluster?.length === 1 ? i.cluster[0] : i));
}

/** Multi-day items over `n` columns → lanes. Items have d0..d1 (inclusive day numbers). */
export function layoutLanes(items, from, n) {
  const ends = [];
  return items
    .filter((i) => i.d1 >= from && i.d0 < from + n)
    .sort((a, b) => a.d0 - b.d0 || b.d1 - b.d0 - (a.d1 - a.d0) || (a.rank || 0) - (b.rank || 0) || (a.key < b.key ? -1 : 1))
    .map((item) => {
      const a = Math.max(0, item.d0 - from);
      const b = Math.min(n - 1, item.d1 - from);
      let lane = ends.findIndex((e) => e < a);
      if (lane < 0) lane = ends.length;
      ends[lane] = b;
      return { item, a, b, lane, before: item.d0 < from, after: item.d1 >= from + n };
    });
}

/**
 * One month row: `slots` chips per day. Bars first, then the day's own chips,
 * then "+n". days[i] = { chips: [...] } already sorted.
 */
export function layoutMonthRow(bars, days, slots) {
  const used = days.map(() => new Set());
  const more = days.map(() => 0);
  const placed = [];
  const total = days.map((d, i) => d.chips.length + bars.filter((b) => b.a <= i && b.b >= i).length);
  const cap = total.map((t) => (t > slots ? slots - 1 : slots));
  for (const b of bars) {
    const fits = Array.from({ length: b.b - b.a + 1 }, (_, k) => b.a + k).every((i) => b.lane < cap[i]);
    for (let i = b.a; i <= b.b; i++) fits ? used[i].add(b.lane) : more[i]++;
    if (fits) placed.push({ ...b, slot: b.lane });
  }
  days.forEach((d, i) => {
    let s = 0;
    for (const item of d.chips) {
      while (used[i].has(s)) s++;
      if (s < cap[i]) { used[i].add(s); placed.push({ item, a: i, b: i, slot: s }); }
      else more[i]++;
    }
  });
  return { placed, more };
}

/** Nearest box under a tap, with a finger-sized margin. Boxes in px { x, y, w, h }. */
export function hitBox(boxes, x, y, slop = 10) {
  let best = null;
  let bestD = Infinity;
  for (const b of boxes) {
    const dx = Math.max(b.x - x, 0, x - (b.x + b.w));
    const dy = Math.max(b.y - y, 0, y - (b.y + b.h));
    const d = Math.hypot(dx, dy);
    if (d <= slop && d < bestD) { best = b; bestD = d; }
  }
  return best;
}
