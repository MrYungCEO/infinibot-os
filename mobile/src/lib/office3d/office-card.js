/** Small pure helpers of the office sheets. Unit-tested. */

/**
 * The configured agent behind an occupant. A run's agentId is its own session
 * key ("agent:coder:subagent:…"), with the real owner in run.ownerAgentId.
 */
export function ownerOf(a) {
  if (!a) return null;
  const id = String((a.worker && a.run?.ownerAgentId) || a.agentId || a.id);
  return id.startsWith('agent:') ? id.split(':')[1] || id : id;
}

/** Full name of an occupant (tags in the scene are cut to fit). */
export const fullName = (a) => String((a?.worker && a.run?.label) || a?.name || 'Agent').replace(/\s+/g, ' ').trim();

export function elapsed(since, now = Date.now()) {
  const m = Math.floor(Math.max(0, now - Number(since)) / 60000);
  if (!Number.isFinite(m)) return '';
  return m < 1 ? 'just started' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** People list order: busy first, then pinned, then by name. */
export function sortPeople(list) {
  const busy = (a) => (a.phase?.phase && a.phase.phase !== 'idle' ? 0 : 1);
  return [...(list || [])].sort((a, b) => busy(a) - busy(b) || (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(a.name).localeCompare(String(b.name)));
}

/** The documents on an agent's card: theirs first (`tied` is the web dock's rule), then the latest. */
export function docsFor(nodes, tied, { mine = 6, recent = 4 } = {}) {
  const docs = (nodes || []).filter((n) => n?.kind === 'doc' && !n.deletedAt).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const own = docs.filter(tied).slice(0, mine);
  const ids = new Set(own.map((d) => d.id));
  return { mine: own, recent: docs.filter((d) => !ids.has(d.id)).slice(0, recent) };
}

/** Bars of a wall-screen series, 0..1. */
export function barsOf(series) {
  const v = (series?.values || []).filter((n) => Number.isFinite(n));
  const top = Math.max(0, ...v);
  return v.map((n) => (top > 0 ? Math.max(0, n) / top : 0));
}

export const FURNITURE_LABEL = (type) => String(type || '').replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
