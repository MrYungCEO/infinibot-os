/**
 * plugin-panel-model — pure helpers for PluginPanelBody (no React Native), so
 * they unit-test under node: kind detection, the own-plugin RPC rule, link
 * allowlist.
 */
export const s = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
export const arr = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);

export function isPluginKind(kind) {
  return /^[a-z0-9-]+\.[a-z0-9-]+$/i.test(String(kind || ''));
}

/** A button may only call its own plugin's RPCs. */
export function actionMethodAllowed(kind, method) {
  const plugin = String(kind || '').split('.')[0];
  const m = String(method || '');
  return Boolean(plugin) && m.startsWith(`${plugin}.`) && !m.startsWith('chat.panel.');
}

export function safeHref(u) {
  const v = s(u).trim();
  if (/^https?:\/\//i.test(v)) return v;
  if (v.startsWith('/') && !v.startsWith('//')) return v;
  return null;
}

