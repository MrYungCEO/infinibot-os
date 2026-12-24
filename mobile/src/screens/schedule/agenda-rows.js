/** The agenda as a flat list of fixed-height rows (pure). */
import { agendaDay } from './model';

export const H = { card: 0, earlier: 48, day: 38, item: 60, group: 52, gap: 46, now: 16, empty: 46 };

export function agendaRows(cal, from, to, { today, nowMin, open, card }) {
  const rows = [];
  const at = new Map();
  if (card) rows.push({ t: 'card', k: 'card' });
  rows.push({ t: 'earlier', k: 'earlier' });
  let gap = null;
  const flush = () => { if (gap) { rows.push({ t: 'gap', k: `g${gap.a}`, ...gap }); gap = null; } };
  for (let n = from; n <= to; n++) {
    const d = agendaDay(cal.day(n));
    const busy = d.own.length || d.routine.length || d.frequent.length;
    if (!busy && n !== today) {
      gap = gap ? { a: gap.a, b: n } : { a: n, b: n };
      continue;
    }
    flush();
    at.set(n, rows.length);
    rows.push({ t: 'day', k: `d${n}`, n });
    if (!d.own.length && n === today) rows.push({ t: 'empty', k: `e${n}`, n });
    let line = n === today;
    for (const i of d.own) {
      if (line && !i.allDay && !i.bar && i.a > nowMin) { rows.push({ t: 'now', k: 'now' }); line = false; }
      rows.push({ t: 'item', k: `${n}:${i.key}`, n, i });
    }
    if (line && d.own.some((i) => !i.allDay && !i.bar)) rows.push({ t: 'now', k: 'now' });
    for (const [kind, list] of [['routine', d.routine], ['frequent', d.frequent]]) {
      if (!list.length) continue;
      const key = `${kind}:${n}`;
      rows.push({ t: 'group', k: key, n, kind, list, open: open.has(key) });
      if (open.has(key)) for (const i of list) rows.push(kind === 'routine' ? { t: 'item', k: `${n}:${i.key}`, n, i, in: true } : { t: 'freq', k: `${n}:f${i.entry.id}`, n, f: i });
    }
  }
  flush();
  let y = 0;
  const offs = rows.map((r) => { const o = y; y += height(r, card); return o; });
  return { rows, at, offs };
}
export const height = (r, card) => (r.t === 'card' ? card : r.t === 'freq' ? H.item : H[r.t]);
