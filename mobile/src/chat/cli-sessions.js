/**
 * CLI sessions in the mobile chat switcher — every session each coding CLI's
 * own /resume would list (gateway cli.resume.*). Pure helpers mirroring the
 * web chat's ui/src/ui/chat/cli-sessions.ts.
 */
import { CLI_BACKENDS, CLI_LABELS, folderName, normalizeBackend } from './cli-route';

export const EMPTY_SESSIONS = { sessions: [], total: 0, nextOffset: null, backends: [], projects: [] };

export function parseSessionRows(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const o of raw) {
    if (!o || typeof o !== 'object') continue;
    const backend = normalizeBackend(o.backend);
    if (!backend || typeof o.id !== 'string' || !o.id) continue;
    out.push({
      ...o,
      backend,
      title: typeof o.title === 'string' && o.title ? o.title : o.id.slice(0, 8),
      updatedAt: typeof o.updatedAt === 'number' ? o.updatedAt : 0,
      messageCount: typeof o.messageCount === 'number' ? o.messageCount : null,
      open: o.open === true,
    });
  }
  return out;
}

export function parseSessionsList(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  return {
    sessions: parseSessionRows(o.sessions),
    total: Number(o.total) || 0,
    nextOffset: typeof o.nextOffset === 'number' ? o.nextOffset : null,
    backends: Array.isArray(o.backends)
      ? o.backends.map((b) => ({ backend: normalizeBackend(b?.backend), total: Number(b?.total) || 0, open: Number(b?.open) || 0 })).filter((b) => b.backend)
      : [],
    projects: Array.isArray(o.projects) ? o.projects.filter((p) => typeof p?.cwd === 'string') : [],
  };
}

export function relativeTime(ms, now = Date.now()) {
  if (!ms) return '';
  const d = Math.max(0, now - ms);
  if (d < 45_000) return 'now';
  if (d < 3_600_000) return `${Math.round(d / 60_000)}m ago`;
  if (d < 86_400_000) return `${Math.round(d / 3_600_000)}h ago`;
  if (d < 7 * 86_400_000) return `${Math.round(d / 86_400_000)}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function filterSessions(rows, { backend = null, query = '', openOnly = false } = {}) {
  const words = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((s) => {
    if (backend && s.backend !== backend) return false;
    if (openOnly && !s.open) return false;
    if (!words.length) return true;
    const hay = `${s.id} ${s.title} ${s.firstPrompt || ''} ${s.lastPrompt || ''} ${s.cwd || ''} ${s.model || ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export function groupSessionsByBackend(rows) {
  return CLI_BACKENDS.map((backend) => ({ backend, label: CLI_LABELS[backend], sessions: rows.filter((r) => r.backend === backend) })).filter(
    (g) => g.sessions.length > 0,
  );
}

export function sessionSubtitle(s, now = Date.now()) {
  return [s.cwd ? folderName(s.cwd) : '', relativeTime(s.updatedAt, now), s.messageCount != null ? `${s.messageCount} msgs` : '', s.model || '']
    .filter(Boolean)
    .join(' · ');
}

export function openBadge(s) {
  if (!s.open) return null;
  if (s.status === 'busy' || s.openVia === 'chat-turn') return { text: 'Working', tone: 'busy' };
  return { text: 'Open', tone: 'open' };
}

export function mergeChangedSessions(rows, changed) {
  if (!changed.length) return rows;
  const byKey = new Map(rows.map((r) => [`${r.backend}:${r.id}`, r]));
  for (const c of changed) {
    const k = `${c.backend}:${c.id}`;
    byKey.set(k, byKey.has(k) ? { ...byKey.get(k), ...c } : c);
  }
  return [...byKey.values()].sort((a, b) => Number(b.open) - Number(a.open) || b.updatedAt - a.updatedAt);
}

export function boundThreadFor(s, knownKeys) {
  const known = new Set(knownKeys);
  for (const o of s.origins || []) if (o?.kind === 'chat' && known.has(o.sessionKey)) return o.sessionKey;
  return null;
}

export function parseLink(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const backend = normalizeBackend(raw.backend);
  return backend && typeof raw.id === 'string' && raw.id ? { backend, id: raw.id, cwd: typeof raw.cwd === 'string' ? raw.cwd : undefined } : null;
}

export function changeTouchesLink(link, changed) {
  return Boolean(link && changed.some((c) => c.backend === link.backend && c.id === link.id));
}
