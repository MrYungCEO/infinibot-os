/**
 * turn-identity — keep unchanged chat turns the SAME objects between builds.
 *
 * buildTurns() (session-sync.js) rebuilds every turn object from the raw
 * messages on every streamed token, so every memoized <ChatTurn> row in the
 * FlatList window (markdown, tool cards, panels) re-rendered ~20×/s while a
 * reply streamed — the stutter / dropped frames when scrolling during a
 * reply (owner bug 11-14). stabilizeTurns() hands back the previous object
 * for every turn whose content didn't change, and the previous ARRAY when
 * nothing changed at all, so only the streaming row re-renders.
 */

function sameShallow(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

/** Blocks: { kind, text } / { kind:'tool', tool:{…} } / { kind:'panel', panel, tool }. */
function sameBlock(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const va = a[k];
    const vb = b[k];
    if (va === vb) continue;
    if ((k === 'tool' || k === 'panel') && sameShallow(va, vb)) continue;
    return false;
  }
  return true;
}

function sameList(a, b, eq) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (!eq(a[i], b[i])) return false;
  return true;
}

export function sameTurn(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const va = a[k];
    const vb = b[k];
    if (va === vb) continue;
    if (k === 'blocks' && sameList(va, vb, sameBlock)) continue;
    if ((k === 'images' || k === 'files') && sameList(va, vb, (x, y) => x === y || sameShallow(x, y))) continue;
    return false;
  }
  return true;
}

/** `next` with every unchanged turn swapped for its `prev` object (matched by id). */
export function stabilizeTurns(prev, next) {
  if (!Array.isArray(prev) || prev.length === 0 || !Array.isArray(next)) return next;
  const byId = new Map();
  for (const t of prev) if (t && t.id != null) byId.set(t.id, t);
  let allSame = prev.length === next.length;
  const out = next.map((t, i) => {
    const old = t && t.id != null ? byId.get(t.id) : undefined;
    const keep = old && sameTurn(old, t) ? old : t;
    if (keep !== prev[i]) allSame = false;
    return keep;
  });
  return allSame ? prev : out;
}
