/**
 * rich-model — pure helpers for rich chat replies on the phone. Detection is
 * the web's own code (ui/src/ui/chat/rich-refs.ts, compiled into
 * lib/chat/web-chat.generated.js); this file only adds what the native
 * renderer needs on top: absolute URLs, which URLs get the credential, and
 * the block list a reply renders.
 */
import {
  CHAT_FILE_PATH,
  extractRichRefs,
  extractSpawns,
  kindForName,
  pathFromChatFileUrl,
  prepareChatMarkdown,
  stripRichDirectives,
} from '../../lib/chat/web-chat.generated';

export { extractRichRefs, prepareChatMarkdown, stripRichDirectives, pathFromChatFileUrl, kindForName, CHAT_FILE_PATH };

/** `/api/chat/file?…` (gateway-relative) → `https://host/api/chat/file?…`. */
export function absoluteUrl(origin, url) {
  const u = String(url || '');
  if (!u) return u;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (!origin) return u;
  return `${String(origin).replace(/\/+$/, '')}${u.startsWith('/') ? '' : '/'}${u}`;
}

/** A URL on the gateway itself (its file / media routes) — the only place the credential is sent. */
export function isGatewayFileUrl(url, origin) {
  const u = String(url || '');
  if (u.startsWith('/')) return !u.startsWith('//');
  if (!origin) return false;
  try {
    return new URL(u).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

/** A chat-file route link (relative or absolute) → { path, line, kind, name } or null. */
export function chatFileTarget(href) {
  const hit = pathFromChatFileUrl(String(href || ''));
  if (!hit) return null;
  const name = hit.path.split(/[\\/]/).filter(Boolean).pop() || hit.path;
  return { ...hit, kind: kindForName(hit.path) || 'file', name };
}

/**
 * Markdown images the rich block shows itself (local files, the file route,
 * media URLs) — the markdown renderer skips these so nothing shows twice.
 */
export function richOwnsImage(src) {
  const s = String(src || '');
  if (!s) return false;
  if (chatFileTarget(s)) return true;
  if (/^(\/(?!\/)|~\/|file:\/\/)/i.test(s)) return true;
  try {
    return kindForName(new URL(s).pathname) === 'image';
  } catch {
    return false;
  }
}

/** Loopback / LAN / tailnet URLs: the gateway never unfurls them (mirrors rich-content.ts). */
export function isPrivateUrl(url) {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.ts.net') || h === '::1') return true;
    const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
    if (!m) return /^(fc|fd|fe80)/.test(h);
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a === 127 || a === 10 || a === 0 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  } catch {
    return false;
  }
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return String(url || '');
  }
}

/**
 * What one reply text renders under its markdown, in the web's order:
 * images (one gallery), video / audio / pdf / html, file chips, link cards,
 * source chips, quick replies. `mode: 'media'` (tool results) = media only.
 * `exclude` drops media the reply text already shows.
 */
export function richBlocks(text, { mode = 'full', streaming = false, choices = true, exclude = '' } = {}) {
  const full = mode === 'full';
  const refs = extractRichRefs(String(text || ''), { links: full, choices: full && choices });
  let media = refs.media;
  if (exclude) {
    const skip = new Set(extractRichRefs(exclude, { links: false, choices: false }).media.map((m) => m.path || m.url));
    media = media.filter((m) => !skip.has(m.path || m.url));
  }
  const blocks = [];
  const images = media.filter((m) => m.kind === 'image');
  if (images.length) blocks.push({ type: 'images', items: images });
  for (const m of media) {
    if (m.kind === 'video' || m.kind === 'audio' || m.kind === 'pdf' || m.kind === 'html') blocks.push({ type: m.kind, item: m });
  }
  const files = media.filter((m) => m.kind === 'file');
  if (files.length) blocks.push({ type: 'files', items: files });
  if (full && !streaming && refs.links.length) blocks.push({ type: 'links', urls: refs.links });
  if (full && !streaming && refs.sources.length) blocks.push({ type: 'sources', items: refs.sources });
  if (full && !streaming && refs.choices) blocks.push({ type: 'choices', spec: refs.choices });
  return blocks;
}

/** Quick-reply state per reply text (module level, like the web's usedChoices). */
const usedChoices = new Map();
export function choiceUsed(text) {
  return usedChoices.get(String(text || '')) || null;
}
export function markChoiceUsed(text, reply) {
  usedChoices.set(String(text || ''), reply);
}

/** A picked option is shown "on" after sending (multi answers are ", "-joined). */
export function choiceIsOn(used, picked, option) {
  if (used) return used === option || used.split(', ').includes(option);
  return picked.includes(option);
}

/** The sub-agent spawns of one assistant turn (its tool blocks) → the mesh card's nodes. */
export function turnSpawns(turn) {
  const tools = (turn?.blocks || [])
    .filter((b) => b.kind === 'tool' && b.tool)
    .map((b) => ({ name: b.tool.name, args: b.tool.args, result: b.tool.result }));
  return tools.length ? extractSpawns(tools) : [];
}
