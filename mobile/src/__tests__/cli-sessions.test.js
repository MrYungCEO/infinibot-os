import { boundThreadFor, changeTouchesLink, filterSessions, groupSessionsByBackend, mergeChangedSessions, openBadge, parseLink, parseSessionsList, relativeTime, sessionSubtitle } from '../chat/cli-sessions';

const NOW = Date.parse('2026-11-03T12:00:00Z');
const rows = parseSessionsList({
  sessions: [
    { backend: 'claude', id: 'c1', title: 'Fix login', cwd: '/w/app', updatedAt: NOW - 3600000, messageCount: 4, model: 'opus' },
    { backend: 'codex', id: 'x1', title: 'Health', cwd: '/w/api', updatedAt: NOW - 60000, open: true, openVia: 'process' },
    { backend: 'nope', id: 'z' },
  ],
  backends: [{ backend: 'claude-code', total: 1, open: 0 }, { backend: 'codex', total: 1, open: 1 }],
  nextOffset: null,
}).sessions;

describe('mobile cli sessions', () => {
  it('parses, filters, groups', () => {
    expect(rows.map((r) => r.backend)).toEqual(['claude-code', 'codex']);
    expect(filterSessions(rows, { query: 'login' }).map((r) => r.id)).toEqual(['c1']);
    expect(filterSessions(rows, { openOnly: true }).map((r) => r.id)).toEqual(['x1']);
    expect(groupSessionsByBackend(rows).map((g) => g.label)).toEqual(['Claude Code', 'Codex']);
  });
  it('formats and merges', () => {
    expect(relativeTime(NOW - 120000, NOW)).toBe('2m ago');
    expect(sessionSubtitle(rows[0], NOW)).toBe('app · 1h ago · 4 msgs · opus');
    expect(openBadge(rows[1])).toEqual({ text: 'Open', tone: 'open' });
    const merged = mergeChangedSessions(rows, [{ ...rows[0], open: true, updatedAt: NOW }]);
    expect(merged[0].id).toBe('c1');
  });
  it('binds and reloads', () => {
    expect(boundThreadFor({ origins: [{ kind: 'chat', sessionKey: 'k' }] }, ['k'])).toBe('k');
    const link = parseLink({ backend: 'codex', id: 'x1' });
    expect(changeTouchesLink(link, [rows[1]])).toBe(true);
    expect(changeTouchesLink(link, [rows[0]])).toBe(false);
  });
});
