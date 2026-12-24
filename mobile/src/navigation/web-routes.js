/**
 * web-routes — which pages are core (native) and where every other page lives
 * in the web app. Pure; unit-tested in src/__tests__/web-routes.test.js.
 *
 *   isCoreEntry(entry)   true when a catalogue / deep-link entry is one of the
 *                        13 core pages (or an app control such as Connections)
 *   webPathForEntry(e)   the web page for a native screen that is not core
 *   coreOrWeb(entry)     the entry itself when core, else { webPath }; the
 *                        web's Agents pages (mesh, activity, reviews, issues …)
 *                        become a tab of the native Agents hub
 *   BROWSER_SECTIONS     the page picker of the in-app browser
 *
 * The native screens behind the non-core pages are still in the app (core
 * pages link into some of them); they just are not destinations any more.
 */

import { hubEntryForPath, hubEntryForScreen } from '../lib/agents/hub-tabs';

const CORE_TABS = new Set(['Chat', 'Agents', 'Board', 'Business', 'VoiceCall', 'More']);

const CORE_SCREENS = new Set([
  'AgentsScreen', 'InfiniCallScreen', 'MemoryScreen', 'KnowledgeGraphScreen', 'WorkspaceScreen',
  'FilesScreen', 'SecureFilesScreen', 'InboxScreen', 'ScheduleScreen', 'TerminalsScreen',
  // Content is one page with its own sub-pages.
  'ContentPagesScreen', 'ContentIntelScreen', 'GrowthScreen', 'CMOChatScreen', 'TrendsScreen',
  // Controls of the app itself, with no web equivalent (approval pushes, alerts, which gateway).
  'ApprovalsScreen', 'NotificationsCenterScreen', 'ConnectionsScreen',
]);

const enc = encodeURIComponent;

/** '/path' + the params that are plain values, minus the ones already used. */
function withParams(path, params, rename = {}, skip = []) {
  const parts = [];
  for (const [k, v] of Object.entries(params || {})) {
    if (skip.includes(k) || k.startsWith('_') || v == null || v === '' || typeof v === 'object') continue;
    parts.push(`${enc(rename[k] || k)}=${enc(v === true ? '1' : String(v))}`);
  }
  return parts.length ? `${path}${path.includes('?') ? '&' : '?'}${parts.join('&')}` : path;
}

/** Native screen → web page. A function gets the entry's params. */
const SCREEN_WEB = {
  GridScreen: '/grid',
  MeshGamificationScreen: '/mesh',
  FederationDirectoryScreen: '/federation',
  HardwareScreen: '/hardware',
  CampaignsScreen: '/campaigns',
  DisciplineScreen: '/discipline',
  CreditsScreen: '/credits',
  SettingsScreen: '/settings',
  CronScreen: '/schedule',
  WhiteboardScreen: '/whiteboard',
  ProductCatalogScreen: '/products',
  AgencyDailyScreen: '/agency-daily',
  AgencyOperationsScreen: '/agency-operations',
  AgencyTopologyScreen: '/agency-topology',
  ExecutiveCommandCenterScreen: '/ceo',
  OperationsCommandCenterScreen: '/ops',
  OpsAgentsScreen: '/ops',
  CoursesScreen: '/learn',
  ResourcesScreen: '/resources',
  GlassesScreen: '/voice',
  VideoScreen: '/voice',
  ReportsScreen: (p) => withParams('/reports', p, { reportId: 'report' }),
  PluginsScreen: (p) => withParams('/plugins', p, { pluginId: 'plugin' }, ['reason']),
  GoalsPhasesScreen: (p) => withParams('/autonomy', p),
  LearnScreen: (p) => withParams(p?.trackId ? `/learn/${enc(p.trackId)}` : '/learn', p, {}, ['trackId']),
  DocumentsScreen: (p) => withParams(p?.docId ? `/notes/${enc(p.docId)}` : '/notes', p, {}, ['docId']),
  VaultScreen: (p) => withParams('/vault', p, { section: 'view' }),
  CommsScreen: (p) =>
    p?.view === 'inbox'
      ? withParams('/comms', p, {}, ['view'])
      : withParams(p?.channel ? `/channels/${enc(p.channel)}` : '/channels', p, {}, ['channel']),
};

const BUSINESS_WEB = {
  Opportunities: '/opportunities',
  Decisions: '/decisions',
  Risks: '/risks',
  Commitments: '/commitments',
  People: '/people',
  Clients: '/clients',
  ProductRegistry: '/product-portfolio',
  Databases: '/databases',
  ExecutiveCommandCenter: '/ceo',
  OperationsCommandCenter: '/ops',
  OpsAgents: '/ops',
};

const KNOWLEDGE_WEB = {
  Notes: (p) => (p?.docId ? `/notes/${enc(p.docId)}` : withParams('/notes', p, { noteId: 'note' })),
  Ideas: (p) => withParams('/notes?view=ideas', p, { ideaId: 'idea' }),
  Research: () => '/research',
};

export function isCoreEntry(entry) {
  if (!entry) return false;
  if (entry.appUtility) return true;
  if (entry.tab) return CORE_TABS.has(entry.tab);
  if (entry.screen) return CORE_SCREENS.has(entry.screen);
  return false;
}

/** The web path for a native, non-core entry; null when there is none. */
export function webPathForEntry(entry) {
  if (!entry) return null;
  if (entry.originPath) return entry.originPath; // it came from a web link: open exactly that
  const p = entry.params || {};
  if (entry.screen === 'InfinitradeScreen') return withParams('/infinitrade', p);
  if (entry.webFallback) return withParams(entry.webFallback, p);
  if (entry.tab === 'Dashboard') return '/dashboard';
  if (entry.tab === 'Knowledge') {
    const f = KNOWLEDGE_WEB[p.screen];
    return f ? f(p.params) : null;
  }
  if (entry.businessScreen) return BUSINESS_WEB[entry.businessScreen] || null;
  const w = SCREEN_WEB[entry.screen];
  if (!w) return null;
  return typeof w === 'function' ? w(p) : withParams(w, p);
}

/**
 * The rule of the app: 13 core pages are native, everything else is the web
 * app in the in-app browser. An entry with no known web page stays native
 * rather than dying.
 */
export function coreOrWeb(entry) {
  if (!entry || entry.connect || entry.unknown || entry.pending) return entry;
  // The web's Agents section is one native page with tabs. A link that came
  // from the web is judged by its exact path, so ?view=office finds the office.
  const hub = entry.webPath || entry.originPath
    ? hubEntryForPath(entry.webPath || entry.originPath)
    : hubEntryForScreen(entry.screen, entry.params);
  if (hub) return hub;
  if (entry.webPath) return entry;
  // The old Knowledge tab is core pages now.
  if (entry.tab === 'Knowledge') {
    const scr = entry.params?.screen;
    if (!scr) return { screen: 'MemoryScreen', title: 'Memory' };
    if (scr === 'Workflows') return hubEntryForScreen('WorkflowsScreen', entry.params.params);
    if (scr === 'KnowledgeGraph') return { screen: 'KnowledgeGraphScreen', params: entry.params.params, title: 'Knowledge Graph' };
  }
  if (entry.screen === 'CronScreen') return { screen: 'ScheduleScreen', params: { view: 'recurring' }, title: 'Schedule' };
  if (entry.screen === 'AgentsScreen') return { tab: 'Agents', params: entry.params, title: 'Agents' };
  if (isCoreEntry(entry)) {
    if (!entry.originPath) return entry;
    const { originPath: _drop, ...core } = entry;
    return core;
  }
  const webPath = webPathForEntry(entry);
  return webPath ? { webPath, title: entry.title } : entry;
}

// ── The in-app browser's page picker ────────────────────────────────────────

const page = (title, path, icon, keywords) => ({ key: `web:${path}`, title, webPath: path, icon, ...(keywords ? { desc: keywords } : {}) });

/**
 * Every web page that is not a core page, grouped like the web sidebar
 * (ui/src/ui/navigation.ts TAB_GROUPS). Entries tagged `plugin` are dropped
 * once plugins.list is known: the plugin's own section replaces them.
 */
export const BROWSER_SECTIONS = [
  {
    title: 'Home',
    items: [
      page('Dashboard', '/dashboard', 'speedometer-outline', 'home overview'),
      page('Daily Review', '/daily-review', 'today-outline'),
      page('Learn', '/learn', 'school-outline', 'courses walkthroughs'),
      page('Plugins', '/plugins', 'extension-puzzle-outline', 'apps marketplace'),
    ],
  },
  {
    title: 'Work',
    items: [
      page('Documents', '/notes', 'document-text-outline', 'notes pages docs'),
      page('Ideas', '/notes?view=ideas', 'bulb-outline'),
      page('Research', '/research', 'search-outline'),
      page('Reports', '/reports', 'reader-outline', 'pdf'),
      page('Databases', '/databases', 'server-outline', 'notion tables'),
      page('Grid', '/grid', 'grid-outline', 'multi panel canvas'),
      page('Vault', '/vault', 'lock-closed-outline', 'community members courses'),
    ],
  },
  {
    title: 'Agents',
    items: [
      page('Agents (web)', '/agents', 'people-outline', 'roster drawer customize'),
      page('Agent Mesh', '/mesh', 'git-network-outline', 'live map'),
      page('Activity', '/activity', 'pulse-outline', 'running agents'),
      page('Workflows', '/workflows', 'git-merge-outline'),
      page('Autonomy & Goals', '/autonomy', 'rocket-outline', 'goals phases'),
      page('Reviews', '/reviews', 'shield-checkmark-outline', 'oversight verdicts'),
      page('Issues', '/issues', 'bug-outline'),
      page('Chief Dev Officer', '/cdo', 'construct-outline'),
      page('Launch Panel', '/launch-panel', 'megaphone-outline'),
      page('Sessions', '/sessions', 'layers-outline'),
    ],
  },
  {
    title: 'Business',
    items: [
      { ...page('Business Hub', '/hub', 'analytics-outline', 'leads pipeline revenue customers'), plugin: 'business-agency' },
      { ...page('People', '/people', 'people-outline'), plugin: 'business-agency' },
      { ...page('Leads', '/leads', 'magnet-outline'), plugin: 'business-agency' },
      { ...page('Funnels', '/funnels', 'funnel-outline'), plugin: 'business-agency' },
      { ...page('Clients', '/clients', 'business-outline', 'crm'), plugin: 'business-agency' },
      { ...page('Executive Command', '/ceo', 'ribbon-outline'), plugin: 'business-agency' },
    ],
  },
  {
    title: 'Computer',
    items: [
      page('Browser', '/browser', 'globe-outline'),
      page('Federation', '/federation', 'share-social-outline', 'devices nodes'),
      page('Hardware', '/hardware', 'hardware-chip-outline', 'gpu'),
      page('Repos & deploy', '/repos', 'git-branch-outline'),
    ],
  },
  {
    title: 'Settings',
    items: [
      page('Settings', '/settings', 'settings-outline'),
      page('Setup', '/setup', 'options-outline'),
      page('Channels', '/channels', 'chatbubbles-outline', 'telegram whatsapp slack discord'),
      page('Keys & Usage', '/apikeys', 'key-outline', 'api keys providers credits tokens'),
      page('MCP', '/mcp', 'link-outline'),
      page('Skills', '/skills', 'sparkles-outline'),
      page('Appearance', '/appearance', 'color-palette-outline', 'theme'),
      page('Team & Access', '/access', 'person-add-outline', 'users'),
      page('Profiles', '/profiles', 'person-circle-outline'),
      page('Backup & Transfer', '/backup-transfer', 'cloud-upload-outline'),
      page('Mobile', '/mobile', 'phone-portrait-outline', 'pairing qr'),
      page('Docs', '/docs', 'book-outline'),
      page('Logs', '/logs', 'list-outline'),
    ],
  },
];

/** Web versions of the core pages, at the end of the picker. */
export const CORE_WEB_SECTION = {
  title: 'Core pages, web version',
  items: [
    page('Chat (web)', '/webchat', 'chatbubble-ellipses-outline'),
    page('Projects & Tasks (web)', '/projects', 'checkbox-outline', 'kanban'),
    page('Memory (web)', '/memory', 'albums-outline'),
    page('App Builder (web)', '/workspace', 'code-slash-outline'),
    page('Infinitrade terminal', '/infinitrade', 'trending-up-outline', 'charts orders trading desk'),
    page('Schedule (web)', '/schedule', 'calendar-outline'),
    page('Content Studio (web)', '/content-pages', 'film-outline'),
  ],
};

/**
 * The picker's sections for a gateway.
 * @param pluginSections derivePluginSections() output, or null while unknown
 * @returns sections of { key, title, webPath, icon }, one entry per path
 */
export function browserSections(pluginSections) {
  const seen = new Set();
  const take = (items) => items.filter((it) => {
    const path = it.webPath || it.webFallback;
    if (!path || seen.has(path)) return false;
    seen.add(path);
    return true;
  }).map((it) => ({ key: `web:${it.webPath || it.webFallback}`, title: it.title, icon: it.icon, desc: it.desc, webPath: it.webPath || it.webFallback }));
  const out = [];
  for (const s of BROWSER_SECTIONS) {
    const items = take(pluginSections ? s.items.filter((it) => !it.plugin) : s.items);
    if (items.length) out.push({ title: s.title, items });
  }
  for (const s of pluginSections || []) {
    const items = take(s.items);
    if (items.length) out.push({ title: s.title, accent: s.accent, items });
  }
  const core = take(CORE_WEB_SECTION.items);
  if (core.length) out.push({ title: CORE_WEB_SECTION.title, items: core });
  return out;
}

/** The picker's name for a path ('/mesh?x=1' → 'Agent Mesh'), or null. */
export function titleForWebPath(path, sections) {
  const full = String(path || '');
  const bare = full.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  let best = null;
  for (const s of sections || []) {
    for (const it of s.items) {
      if (it.webPath === full) return it.title;
      const p = it.webPath.split('?')[0];
      if (it.webPath.includes('?')) continue;
      if (bare === p || bare.startsWith(`${p}/`)) {
        if (!best || p.length > best.len) best = { len: p.length, title: it.title };
      }
    }
  }
  return best?.title || null;
}

/**
 * What the user typed in the browser's address bar → a path on this InfiniBot.
 * Accepts '/mesh', 'mesh', 'https://<this gateway>/mesh?x=1'. Another site's
 * URL returns { external } so it opens in the phone's browser.
 */
export function resolveAddressInput(raw, origin) {
  const v = String(raw || '').trim();
  if (!v) return null;
  const m = /^(https?):\/\/([^/?#]+)([^#]*)/i.exec(v);
  if (m) {
    if (origin && `${m[1]}://${m[2]}`.toLowerCase() === String(origin).toLowerCase()) return { path: m[3] || '/' };
    return { external: v };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return null; // javascript:, data:, …
  if (v.startsWith('//')) return null;
  if (/^\/?[\w\-./~%]+(\?\S*)?$/.test(v)) return { path: v.startsWith('/') ? v : `/${v}` };
  return null;
}
