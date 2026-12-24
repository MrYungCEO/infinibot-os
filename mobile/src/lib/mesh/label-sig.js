/**
 * Change signature for the native 3D mesh's RN label overlay (Mesh3DView):
 * the overlay re-renders only when this string changes.
 */

/** Cheap change signature of a label list (positions rounded to 0.5 px). */
export function anchorsSig(list) {
  let s = '';
  for (const a of list) {
    // Panels show a live elapsed clock: let them re-render once a second.
    if (a.kind === 'panel' && a.startedAt) s += `t${Math.floor(Date.now() / 1000)}`;
    s += `${a.kind}${a.id}@${Math.round(a.x * 2)},${Math.round(a.y * 2)},${Math.round((a.alpha ?? 1) * 40)},${Math.round((a.scale ?? 1) * 40)}|${a.state || ''}${a.activity || ''}${a.pinned ? 1 : 0}${a.name || ''}${a.task || a.sub || ''}${a.tool || ''}${a.progress ?? ''};`;
  }
  return s;
}
