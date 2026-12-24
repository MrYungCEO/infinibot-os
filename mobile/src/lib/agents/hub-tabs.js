/**
 * hub-tabs — the Agents hub's tabs and which links open them. Pure: used by
 * AgentsScreen and by navigation/web-routes.js.
 *
 * Mirrors the web's Agents section (ui/src/ui/navigation.ts): the first eight
 * are native; CDO and Launch Panel stay web pages and open in
 * the in-app browser.
 */
export const HUB_TABS = [
  { key: 'agents', label: 'Agents', icon: 'people-outline' },
  { key: 'mesh', label: 'Mesh map', icon: 'git-network-outline', gl: true },
  { key: 'office', label: 'Office', icon: 'business-outline', gl: true },
  { key: 'activity', label: 'Activity', icon: 'pulse-outline' },
  { key: 'workflows', label: 'Workflows', icon: 'git-merge-outline' },
  { key: 'autonomy', label: 'Autonomy', icon: 'rocket-outline' },
  { key: 'reviews', label: 'Reviews', icon: 'shield-checkmark-outline' },
  { key: 'issues', label: 'Issues', icon: 'bug-outline' },
];

export const HUB_BROWSER_PAGES = [
  { key: 'cdo', label: 'Chief Dev Officer', icon: 'construct-outline', webPath: '/cdo' },
  { key: 'launch-panel', label: 'Launch Panel', icon: 'megaphone-outline', webPath: '/launch-panel' },
];

export const AGENT_TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'performance', label: 'Performance' },
  { key: 'tools', label: 'Tools & Skills' },
  { key: 'memory', label: 'Memory' },
  { key: 'channels', label: 'Channels' },
  { key: 'settings', label: 'Settings' },
  { key: 'voice', label: 'Voice' },
  { key: 'logs', label: 'Logs' },
];

const TAB_KEYS = new Set(HUB_TABS.map((t) => t.key));
const GL_KEYS = new Set(HUB_TABS.filter((t) => t.gl).map((t) => t.key));
const AGENT_TAB_KEYS = new Set(AGENT_TABS.map((t) => t.key));

export const isHubTab = (key) => TAB_KEYS.has(key);
export const agentTabOr = (key, fallback = 'overview') => (AGENT_TAB_KEYS.has(key) ? key : fallback);

/**
 * Which tabs stay mounted. Light tabs are kept once visited; the 3D ones hold
 * a GL context, so they go when another hub tab is chosen (rotation and the
 * bottom tabs don't touch this).
 */
export function mountedTabs(prev, active) {
  const keep = prev.filter((k) => k === active || !GL_KEYS.has(k));
  return keep.includes(active) ? (keep.length === prev.length ? prev : keep) : [...keep, active];
}

/** What route params ask for: { tab, agentId, agentTab } with nulls when absent. */
export function hubTarget(params) {
  const p = params || {};
  const agentId = typeof p.agentId === 'string' && p.agentId ? p.agentId : typeof p.agent === 'string' && p.agent ? p.agent : null;
  let tab = isHubTab(p.tab) ? p.tab : null;
  // A bare drawer tab (?tab=settings&agentId=x) is the web's drawer link.
  const agentTab = AGENT_TAB_KEYS.has(p.agentTab) ? p.agentTab : agentId && AGENT_TAB_KEYS.has(p.tab) ? p.tab : null;
  if (agentId && !tab) tab = 'agents';
  return { tab, agentId, agentTab };
}

const SCREEN_TAB = {
  NeuralMeshScreen: 'mesh',
  OfficeScreen: 'office',
  ActivityScreen: 'activity',
  WorkflowsScreen: 'workflows',
  AutonomyScreen: 'autonomy',
  OversightScreen: 'reviews',
  IssuesScreen: 'issues',
};

const PATH_TAB = {
  '/agents': 'agents',
  '/mesh': 'mesh',
  '/office': 'office',
  '/activity': 'activity',
  '/workflows': 'workflows',
  '/autonomy': 'autonomy',
  '/reviews': 'reviews',
  '/oversight': 'reviews',
  '/issues': 'issues',
};

function queryOf(path) {
  const q = {};
  const s = String(path).split('#')[0];
  const i = s.indexOf('?');
  if (i < 0) return q;
  for (const part of s.slice(i + 1).split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const dec = (v) => { try { return decodeURIComponent(v.replace(/\+/g, ' ')); } catch { return v; } };
    const k = dec(eq < 0 ? part : part.slice(0, eq));
    if (k) q[k] = eq < 0 ? '' : dec(part.slice(eq + 1));
  }
  return q;
}

/** Sub-pages the native tab does not have: those links keep the web page. */
const WEB_ONLY_VIEWS = { autonomy: (p) => ['goals', 'phases', 'scheduled', 'jobs'].includes(String(p.view || '').toLowerCase()) };

function hubEntry(tab, params) {
  const p = { ...params };
  if (WEB_ONLY_VIEWS[tab]?.(p)) return null;
  if (tab === 'mesh' && String(p.view || '').toLowerCase() === 'office') {
    delete p.view;
    tab = 'office';
  }
  if (tab === 'reviews' && p.run && !p.runId) p.runId = p.run;
  delete p.run;
  const label = HUB_TABS.find((t) => t.key === tab).label;
  // The agents page itself has its own ?tab= (a drawer tab): leave it readable.
  if (tab === 'agents') {
    const t = hubTarget(p);
    return { tab: 'Agents', params: { ...p, tab: t.tab && t.tab !== 'agents' ? t.tab : 'agents', ...(t.agentTab ? { agentTab: t.agentTab } : {}) }, title: 'Agents' };
  }
  return { tab: 'Agents', params: { ...p, tab }, title: label };
}

/** The hub entry for a native screen name, or null when it is not a hub page. */
export function hubEntryForScreen(screen, params) {
  return SCREEN_TAB[screen] ? hubEntry(SCREEN_TAB[screen], params || {}) : null;
}

/** The hub entry for a web path ('/mesh?view=office'), or null. */
export function hubEntryForPath(path) {
  const bare = String(path || '').split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
  return PATH_TAB[bare] ? hubEntry(PATH_TAB[bare], queryOf(path)) : null;
}
