/**
 * Pinned-agent circles on the phone's call screen (desktop orb parity, phase 4).
 * Pure: the same pinned list as the chat sidebar / desktop orb (agentContacts),
 * in the user's pinned order. Kept free of React for tests.
 */

export function initialsOf(name) {
  const words = String(name || '')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/[\s-]+/)
    .filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** agentContacts rows → circles ({ id, name, initials, avatarUrl, sessionKey, working }). */
export function pinnedRailItems(contacts, max = 8) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(contacts) ? contacts : []) {
    const id = String(r?.agentId || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = String(r.label || r.name || id).trim();
    const avatar = typeof r.avatarUrl === 'string' && /^https?:\/\//.test(r.avatarUrl) ? r.avatarUrl : null;
    out.push({ id, name, initials: initialsOf(name), avatarUrl: avatar, sessionKey: r.sessionKey || null, working: r.working === true, unread: Number(r.unread) || 0 });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * What a tap on a circle should do, given the current call:
 *   'start'  idle → switch target, then start listening
 *   'switch' in a call with someone else → end, switch, start
 *   'talk'   already the target → same as tapping the face
 */
export function railTapAction({ itemId, targetAgentId, inCall, cliMode }) {
  if (!cliMode && itemId === targetAgentId) return 'talk';
  return inCall ? 'switch' : 'start';
}
